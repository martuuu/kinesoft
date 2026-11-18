/**
 * [CF6-ARCH1..5] · CF6c W1 (SUP-ARCH): `archivePatientAccount(userId, opts?)` gana `opts` para que Plataforma archive la
 * cuenta del portal a pedido del titular (C-SUP10, literal) y para que la supresión (C-SUP4, S3) la archive antes de
 * ejecutar. El núcleo vive en `lib/patient-account-archive-internal.ts` (canal service, `server-only`); la action de
 * Plataforma (`archivePortalAccount`, `lib/platform-users.ts`) es de SUP-PLAT en W2.
 *
 * C-SUP10 (literal): «`archivePatientAccount(userId, opts?)` gana `opts`: `{ reason?: "portal_self" | "platform"; actorId?;
 * silent?; inTx? }`. Sin `opts` se comporta byte a byte como hoy. Con `reason: "platform"`:
 *   - acepta una cuenta ya deshabilitada (hoy la rechaza, `:117`): conserva su `disabledAt` y pone `disabledReason =
 *     'platform_account_archived'`;
 *   - los audits `patient.portal.unlink` llevan `actorId` = superadmin y `reason: "account_archived_platform"`;
 *   - el evento lleva `via: "platform"`;
 *   - el mail dice «Dimos de baja tu cuenta a tu pedido»; con `silent` no sale;
 *   - `PlatformAuditEvent` `platform.user.portal_archive { unlinked, devices }` en la misma tx.
 * Staff y superadmin siguen rechazados.»
 * P0C-10: NUNCA un audit de Plataforma con el paciente como actor. P0C-11: la cantidad de `pushSubscription.deleteMany` del
 * archivo no cambia (×1).
 *
 *   [CF6-ARCH1] `reason: "platform"` escribe todo lo de C-SUP10 (cuenta, domicilios, fichas con audit del superadmin,
 *               evento `via: "platform"`, PlatformAuditEvent en la misma tx, ban y el mail «Dimos de baja…»).
 *   [CF6-ARCH2] una cuenta ya deshabilitada se archiva conservando su `disabledAt`; con `silent` no sale el mail (el ban sí).
 *   [CF6-ARCH3] sin `opts` (y con `reason: "portal_self"` explícito) es lo de hoy: actor = la cuenta, `via: "portal_self"`,
 *               mail «Diste de baja tu cuenta» y ningún PlatformAuditEvent. (Los `[ARC-PORT*]` corren sin tocarlos.)
 *   [CF6-ARCH4] staff y superadmin rechazados también con `reason: "platform"`, sin tocar nada; el mal uso (sin actorId,
 *               el paciente como actor, un actor que no es superadmin, sin hook de audit) tira antes de escribir; si el
 *               hook de audit falla se revierte todo (misma tx).
 *   [CF6-ARCH5] `restorePortalAccount` devuelve una cuenta archivada por Plataforma (también la que estaba deshabilitada).
 *
 * Contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockean la sesión, Auth (GotrueFake), el
 * transporte de mail y el step-up de la 2FA de Plataforma (la dependencia, no la función bajo test).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  return {
    getSupabaseServerClient: () => ({
      auth: { getUser: async () => ({ data: { user: currentTestUser() }, error: null }) },
    }),
  };
});

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import type { PrismaClient } from "@prisma/client";
import {
  archivePatientAccount,
  portalArchivePlatformAudit,
  PORTAL_ACCOUNT_PLATFORM_DISABLED_REASON,
} from "@/lib/patient-account-archive-internal";
import { restorePortalAccount } from "@/lib/platform-users";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[CF6-ARCH] archivar la cuenta del portal desde Plataforma (C-SUP10)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let C: EphemeralTenant;
  let gotrue: GotrueFake;
  let superId: string;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    C = await createEphemeralTenant(db);
    superId = await profile({ admin: true });
  });

  afterAll(async () => {
    if (!db) return;
    for (const t of [A, B, C]) await t?.cleanup();
    if (users.length) {
      // Registros solo inserción (PlatformAuditEvent y UserSecurityEvent): la limpieza de TEST los saltea en réplica.
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "targetUserId" = ANY(${users}::text[]) OR "actorId" = ANY(${users}::text[])`,
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      await db.membership.deleteMany({ where: { userId: { in: users } } });
      // Cascada desde UserProfile (depth 2): el guard `pp_no_hard_delete` la deja pasar.
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db.$disconnect();
  });

  beforeEach(() => {
    gotrue = new GotrueFake();
    __setAuthAdminForTests(gotrue);
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    __rateLimitInternals.reset();
  });

  afterEach(() => {
    __setAuthAdminForTests(null);
    __setEmailTransportForTests(null);
    asAnonymous();
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  async function profile(o: { admin?: boolean } = {}): Promise<string> {
    const id = `cf6arch-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Lucía Portal", isPlatformAdmin: o.admin ?? false } });
    users.push(id);
    return id;
  }
  function seedAuth(id: string) {
    const now = new Date().toISOString();
    gotrue.users.set(id, {
      id,
      email: `${id}@test.local`,
      emailConfirmedAt: now,
      lastSignInAt: now,
      createdAt: now,
      bannedUntil: null,
      password: null,
      fullName: null,
    });
  }
  /** Cuenta del portal: perfil, 2 domicilios vivos (uno principal) + 1 quitado, 1 dispositivo push y fichas en A y B. */
  async function account(o: { tenants?: EphemeralTenant[] } = {}) {
    const userId = await profile();
    seedAuth(userId);
    await db.patientUserProfile.create({ data: { userId, firstName: "Lucía", lastName: "Portal" } });
    const primary = await db.patientUserAddress.create({ data: { userId, line: "Thames 1520", city: "CABA", provinceCode: "C", isPrimary: true } });
    const second = await db.patientUserAddress.create({ data: { userId, line: "Gorriti 300", city: "CABA", provinceCode: "C" } });
    const removed = await db.patientUserAddress.create({
      data: { userId, line: "Viejo 1", city: "CABA", provinceCode: "C", archivedAt: new Date(), archivedReason: "user" },
    });
    await db.pushSubscription.create({
      data: {
        userId,
        endpoint: `https://fcm.googleapis.com/fcm/send/cf6arch-${uniqueSuffix()}`,
        p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString("base64url"),
        auth: Buffer.alloc(16, 3).toString("base64url"),
      },
    });
    const patients: { tenant: EphemeralTenant; id: string }[] = [];
    for (const t of o.tenants ?? [A, B]) {
      const id = await addPatient(db, t);
      await db.patient.update({ where: { id }, data: { userId } });
      patients.push({ tenant: t, id });
    }
    return { userId, email: `${userId}@test.local`, addresses: { primary: primary.id, second: second.id, removed: removed.id }, patients };
  }
  /** Lo que C-SUP10 manda pasar desde Plataforma: superadmin como actor y el hook del PlatformAuditEvent. */
  function platformOpts(userId: string, extra: { silent?: boolean } = {}) {
    return {
      reason: "platform" as const,
      actorId: superId,
      inTx: portalArchivePlatformAudit({ userId: superId, email: null, homeTenantId: null }, userId),
      ...extra,
    };
  }
  /** Foto de todo lo que archivar toca, para afirmar «sin tocar nada». */
  async function snapshot(acc: Awaited<ReturnType<typeof account>>) {
    return {
      u: await user(acc.userId),
      pup: await db.patientUserProfile.findUnique({ where: { userId: acc.userId } }),
      addrs: await db.patientUserAddress.findMany({ where: { userId: acc.userId }, orderBy: { id: "asc" } }),
      pats: await Promise.all(acc.patients.map((p) => patient(p.id))),
      push: await db.pushSubscription.count({ where: { userId: acc.userId } }),
      sec: await db.userSecurityEvent.count({ where: { userId: acc.userId } }),
      plat: await db.platformAuditEvent.count({ where: { targetUserId: acc.userId } }),
      unlinkAudits: await db.auditEvent.count({ where: { entityId: { in: acc.patients.map((p) => p.id) }, action: "patient.portal.unlink" } }),
    };
  }
  const user = (id: string) => db.userProfile.findUniqueOrThrow({ where: { id } });
  const patient = (id: string) => db.patient.findUniqueOrThrow({ where: { id } });
  const unlinkAudits = (tenantId: string, entityId: string) =>
    db.auditEvent.findMany({ where: { tenantId, entityId, action: "patient.portal.unlink" } });
  const mailsTo = (email: string) => mail.sent.filter((m) => JSON.stringify(m.to).includes(email));

  // ── [CF6-ARCH1] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ARCH1] `reason: \"platform\"` escribe todo lo de C-SUP10, con el PlatformAuditEvent en la misma tx", async () => {
    const acc = await account();
    const r = await archivePatientAccount(acc.userId, platformOpts(acc.userId));
    expect(r).toEqual({ ok: true, data: { unlinked: 2 } });

    const u = await user(acc.userId);
    expect(u).toMatchObject({ archivedReason: "platform", disabledReason: "platform_account_archived" });
    expect(PORTAL_ACCOUNT_PLATFORM_DISABLED_REASON).toBe("platform_account_archived");
    expect(u.archivedAt).toBeInstanceOf(Date);
    expect(u.disabledAt).toEqual(u.archivedAt);
    expect((await db.patientUserProfile.findUniqueOrThrow({ where: { userId: acc.userId } })).archivedAt).toEqual(u.archivedAt);
    expect(await db.patientUserAddress.findUniqueOrThrow({ where: { id: acc.addresses.primary } })).toMatchObject({
      archivedReason: "account",
      isPrimary: true,
    });
    expect((await db.patientUserAddress.findUniqueOrThrow({ where: { id: acc.addresses.removed } })).archivedReason).toBe("user");

    // Fichas: desvinculadas con rastro; el audit del consultorio lleva al SUPERADMIN como actor (nunca al paciente).
    for (const { tenant, id } of acc.patients) {
      expect(await patient(id)).toMatchObject({ userId: null, portalUnlinkedUserId: acc.userId, archivedAt: null });
      const a = await unlinkAudits(tenant.tenantId, id);
      expect(a).toHaveLength(1);
      expect(a[0]!.actorId).toBe(superId);
      expect(a[0]!.payload).toEqual({ reason: "account_archived_platform", userId: acc.userId });
    }
    expect(await db.pushSubscription.count({ where: { userId: acc.userId } })).toBe(0);

    const ev = await db.userSecurityEvent.findMany({ where: { userId: acc.userId, kind: "portal.account.archive" } });
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toEqual({ via: "platform", unlinked: 2, devices: 1 });

    const plat = await db.platformAuditEvent.findMany({ where: { targetUserId: acc.userId } });
    expect(plat).toHaveLength(1);
    expect(plat[0]).toMatchObject({ action: "platform.user.portal_archive", actorId: superId, entity: "UserProfile", entityId: acc.userId });
    expect(plat[0]!.payload).toMatchObject({ unlinked: 2, devices: 1 });
    // P0C-10: ningún registro de Plataforma con el paciente como actor (actorEmail sería su foto, append-only).
    expect(await db.platformAuditEvent.count({ where: { actorId: acc.userId } })).toBe(0);
    // Que es la MISMA tx lo afirma [CF6-ARCH4]: si el hook tira, no queda nada.

    // Después del commit: ban y el mail «Dimos de baja tu cuenta a tu pedido» (sin PHI: ni consultorios ni fichas).
    expect(gotrue.users.get(acc.userId)?.bannedUntil).not.toBeNull();
    const sent = mailsTo(acc.email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain("Dimos de baja tu cuenta");
    expect(sent[0]!.subject).toContain("a tu pedido");
    expect(sent[0]!.text).toContain("Dimos de baja tu cuenta a tu pedido");
    expect(sent[0]!.text).not.toMatch(/Diste de baja/);
    expect(sent[0]).toMatchObject({ kind: "portal_account_archived", tenantId: null, entity: "UserProfile", entityId: acc.userId, actorId: superId });
    for (const t of [A, B]) expect(sent[0]!.text).not.toContain(t.tenantId);
  });

  // ── [CF6-ARCH2] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ARCH2] una cuenta ya deshabilitada se archiva conservando su `disabledAt`; con `silent` no sale el mail", async () => {
    const acc = await account();
    const disabledAt = new Date(Date.now() - 3 * 86_400_000);
    await db.userProfile.update({ where: { id: acc.userId }, data: { disabledAt, disabledReason: "platform" } });

    const r = await archivePatientAccount(acc.userId, platformOpts(acc.userId, { silent: true }));
    expect(r).toEqual({ ok: true, data: { unlinked: 2 } });
    const u = await user(acc.userId);
    expect(u.disabledAt).toEqual(disabledAt);
    expect(u).toMatchObject({ archivedReason: "platform", disabledReason: "platform_account_archived" });
    expect(u.archivedAt!.getTime()).toBeGreaterThan(disabledAt.getTime());
    expect(await db.platformAuditEvent.count({ where: { targetUserId: acc.userId, action: "platform.user.portal_archive" } })).toBe(1);
    // `silent`: sin mail; el ban sigue (corta el token y el ingreso con contraseña o Google).
    expect(mailsTo(acc.email)).toHaveLength(0);
    expect(gotrue.users.get(acc.userId)?.bannedUntil).not.toBeNull();

    // Desde el portal (sin opts) la cuenta deshabilitada sigue rechazada, como hoy (`:117`).
    const other = await account({ tenants: [] });
    await db.userProfile.update({ where: { id: other.userId }, data: { disabledAt, disabledReason: "platform" } });
    const before = await snapshot(other);
    const self = await archivePatientAccount(other.userId);
    expect(self.ok).toBe(false);
    expect(await snapshot(other)).toEqual(before);
  });

  // ── [CF6-ARCH3] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ARCH3] sin opts (y con `reason: \"portal_self\"`) es lo de hoy: actor = la cuenta y ningún registro de Plataforma", async () => {
    for (const call of [
      (u: string) => archivePatientAccount(u),
      (u: string) => archivePatientAccount(u, { reason: "portal_self" }),
    ]) {
      mail.sent.length = 0;
      const acc = await account();
      expect(await call(acc.userId)).toEqual({ ok: true, data: { unlinked: 2 } });
      expect(await user(acc.userId)).toMatchObject({ archivedReason: "portal_self", disabledReason: "portal_account_archived" });
      for (const { tenant, id } of acc.patients) {
        const a = await unlinkAudits(tenant.tenantId, id);
        expect(a).toHaveLength(1);
        expect(a[0]!.actorId).toBe(acc.userId);
        expect(a[0]!.payload).toEqual({ reason: "account_archived", userId: acc.userId });
      }
      const ev = await db.userSecurityEvent.findMany({ where: { userId: acc.userId, kind: "portal.account.archive" } });
      expect(ev.map((e) => e.payload)).toEqual([{ via: "portal_self", unlinked: 2, devices: 1 }]);
      expect(await db.platformAuditEvent.count({ where: { OR: [{ targetUserId: acc.userId }, { actorId: acc.userId }] } })).toBe(0);
      const sent = mailsTo(acc.email);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toMatch(/^Diste de baja tu cuenta de /);
      expect(sent[0]!).toMatchObject({ kind: "portal_account_archived", actorId: acc.userId });
    }
  });

  // ── [CF6-ARCH4] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ARCH4] staff y superadmin rechazados; el mal uso tira antes de escribir; si el audit falla, se revierte todo", async () => {
    // Staff (cualquier membresía) → rechazo con copy, sin tocar nada ni llamar a Auth.
    const staff = await account();
    await db.membership.create({ data: { userId: staff.userId, tenantId: C.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
    let before = await snapshot(staff);
    const rs = await archivePatientAccount(staff.userId, platformOpts(staff.userId));
    expect(rs.ok).toBe(false);
    if (!rs.ok) expect(rs.error).toMatch(/equipo/i);
    expect(await snapshot(staff)).toEqual(before);
    expect(gotrue.calls).toHaveLength(0);

    // Superadmin → rechazo.
    const admin = await profile({ admin: true });
    const ra = await archivePatientAccount(admin, {
      reason: "platform",
      actorId: superId,
      inTx: portalArchivePlatformAudit({ userId: superId, email: null, homeTenantId: null }, admin),
    });
    expect(ra.ok).toBe(false);
    expect((await user(admin)).archivedAt).toBeNull();

    // Mal uso del núcleo (error de programación, no copy): nada se escribe.
    const acc = await account();
    before = await snapshot(acc);
    const hook = portalArchivePlatformAudit({ userId: superId, email: null, homeTenantId: null }, acc.userId);
    const notAdmin = await profile();
    await expect(archivePatientAccount(acc.userId, { reason: "platform", inTx: hook })).rejects.toThrow(/actorId/);
    await expect(archivePatientAccount(acc.userId, { reason: "platform", actorId: acc.userId, inTx: hook })).rejects.toThrow(/actorId/);
    await expect(archivePatientAccount(acc.userId, { reason: "platform", actorId: superId })).rejects.toThrow(/inTx/);
    await expect(archivePatientAccount(acc.userId, { reason: "platform", actorId: notAdmin, inTx: hook })).rejects.toThrow(/superadmin/);
    await expect(archivePatientAccount(acc.userId, { reason: "portal_self", actorId: superId })).rejects.toThrow(/actorId/);
    expect(await snapshot(acc)).toEqual(before);

    // El hook del PlatformAuditEvent corre en la MISMA tx: si tira, no queda nada (ni Auth ni mail).
    await expect(
      archivePatientAccount(acc.userId, {
        reason: "platform",
        actorId: superId,
        inTx: async () => {
          throw new Error("audit roto");
        },
      })
    ).rejects.toThrow("audit roto");
    expect(await snapshot(acc)).toEqual(before);
    expect(gotrue.calls).toHaveLength(0);
    expect(mailsTo(acc.email)).toHaveLength(0);
  });

  // ── [CF6-ARCH5] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-ARCH5] `restorePortalAccount` devuelve una cuenta archivada por Plataforma (también la que estaba deshabilitada)", async () => {
    const acc = await account();
    await db.userProfile.update({ where: { id: acc.userId }, data: { disabledAt: new Date(), disabledReason: "platform" } });
    expect((await archivePatientAccount(acc.userId, platformOpts(acc.userId))).ok).toBe(true);
    asUser(superId);
    const r = await restorePortalAccount({ userId: acc.userId });
    expect(r).toEqual({ ok: true, data: { relinked: 2, skipped: 0 } });
    expect(await user(acc.userId)).toMatchObject({ archivedAt: null, archivedReason: null, disabledAt: null, disabledReason: null });
    expect((await db.patientUserProfile.findUniqueOrThrow({ where: { userId: acc.userId } })).archivedAt).toBeNull();
    expect(await db.patientUserAddress.findUniqueOrThrow({ where: { id: acc.addresses.primary } })).toMatchObject({
      archivedAt: null,
      archivedReason: null,
    });
    for (const { id } of acc.patients) expect((await patient(id)).userId).toBe(acc.userId);
    expect(gotrue.users.get(acc.userId)?.bannedUntil).toBeNull();
    const plat = await db.platformAuditEvent.findMany({ where: { targetUserId: acc.userId }, orderBy: { createdAt: "asc" } });
    expect(plat.map((p) => p.action)).toEqual(["platform.user.portal_archive", "platform.user.portal_restore"]);
  });
});

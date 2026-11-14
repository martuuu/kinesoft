/**
 * [ARC-PORT1..14] · BC4 «Archivados», cuenta del paciente, domicilios y DNI (C-ARC8, C-ARC5, C-ARC7, C-ARC11 último punto,
 * C-IMP1; D-ARC-12/14/15/17). Suite escrita en W1 por ARC-T para que la implemente ARC-PORT en W2
 * (`lib/patient-account-archive-internal.ts`*, `lib/patient-user-profile{,-internal,-types}.ts`, `lib/patients.ts`,
 * `lib/portal-auth-internal.ts`, `lib/platform-users.ts`, `lib/platform-users-read.ts`).
 *
 * NACEN `it.fails` (salvo [ARC-PORT0], el control de hoy): `archivePatientAccount` / `restorePatientAccount` no existen,
 * «Eliminar mi cuenta» solo abre un ticket (G3), `restoreMyAddress` no existe, el desvínculo al archivar una ficha no deja
 * rastro ni el userId en el audit, restaurar una ficha con un DNI vivo da 500 y el copy del DNI todavía dice «puede estar
 * en Archivados». El integrador de W2 los da vuelta (`it.fails` → `it`); nunca se borran. La razón de la falla es
 * «PENDIENTE: <símbolo>» o el expect del contrato, nunca un fixture (los fixtures corren con el owner).
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-PORT» en wip-20/bc4-handoffs.md):
 *   - `lib/patient-account-archive-internal.ts` (`server-only`, canal service, C-ARC8 literal):
 *       `archivePatientAccount(userId: string): Promise<ActionResult<{ unlinked: number }>>` (staff → `{ ok:false }`, sin
 *       tocar nada; después del commit banea en Auth, manda «Diste de baja tu cuenta» y no tira si Auth falla);
 *       `restorePatientAccount(userId: string): Promise<ActionResult<{ relinked: number; skipped: number }>>` (desbanea).
 *   - `requestAccountDeletion({ message })` (`lib/patient-user-profile.ts`, mismo nombre del contrato K-ACC) pasa a ser el
 *     self-service: archiva la cuenta de la sesión con `archivePatientAccount` (D-ARC-14), sin ticket.
 *   - `restoreMyAddress({ id })` en `lib/patient-user-profile.ts` (C-ARC8: solo `archivedReason IS NULL OR 'user'`).
 *   - `restorePortalAccount({ userId })` en `lib/platform-users.ts`: `requirePlatformAdmin("user.disable")` + step-up como
 *     `setPlatformUserDisabled`, llama a `restorePatientAccount` y audita `platform.user.portal_restore` (PlatformAuditEvent).
 *
 *   [ARC-PORT0]  control de hoy: el email de una cuenta deshabilitada no recibe código (C-PP1); lo que la cuenta archivada
 *                hereda. Nace `it`.
 *   [ARC-PORT1]  archivar la cuenta: UserProfile (archivedAt, `portal_self`, disabledAt, `portal_account_archived`),
 *                PatientUserProfile.archivedAt y `UserSecurityEvent{ kind: "portal.account.archive" }`, en una tx.
 *   [ARC-PORT2]  domicilios vivos → `archivedReason='account'` conservando `isPrimary`; el que ya había quitado el
 *                paciente queda como estaba.
 *   [ARC-PORT3]  cada ficha vinculada (en 2 consultorios) → `userId=NULL` + `portalUnlinkedUserId`/`portalUnlinkedAt` +
 *                audit `patient.portal.unlink { reason: "account_archived", userId }` por consultorio; la ficha clínica
 *                queda (no se archiva, Ley 26.529).
 *   [ARC-PORT4]  borra los dispositivos push de la cuenta (allowlist C-ARC6) y solo esos.
 *   [ARC-PORT5]  después del commit: ban en Auth (fake de GoTrue) y el mail «Diste de baja tu cuenta».
 *   [ARC-PORT6]  después, el OTP del portal responde «sin código» (`disabled`) para ese email.
 *   [ARC-PORT7]  una cuenta que también es del equipo → rechazo (D-ARC-15) sin tocar nada.
 *   [ARC-PORT8]  «Eliminar mi cuenta» desde el portal (`requestAccountDeletion`) archiva en el acto: sin ticket.
 *   [ARC-PORT9]  restaurar la cuenta: limpia todo lo de arriba en el mismo update (domicilios: solo `account`),
 *                re-vincula, limpia el rastro, audita `patient.portal.relink { userId }` y desbanea.
 *   [ARC-PORT10] restaurar saltea la ficha de un consultorio que ya tiene otra vinculada a esa cuenta y la ficha
 *                archivada: `{ relinked: 1, skipped: 2 }`.
 *   [ARC-PORT11] Plataforma: `restorePortalAccount` solo superadmin, audita `platform.user.portal_restore`;
 *                `setPlatformUserDisabled(false)` sobre una archivada → «Restaurala desde Cuentas archivadas.» (C-ARC11).
 *   [ARC-PORT12] domicilios: restaurar uno quitado por el paciente (si era el principal, baja al otro principal vivo en la
 *                misma tx); uno archivado con la cuenta (`account`) no se restaura desde Ajustes.
 *   [ARC-PORT13] archivar una ficha vinculada deja el rastro + audit con userId; restaurarla NO re-vincula (D-ARC-17) y,
 *                con otro paciente vivo con ese DNI, da el copy de C-ARC5 (nunca 500).
 *   [ARC-PORT14] copy nuevo de C-IMP1 al dar de alta un DNI vivo; uno que solo está archivado entra.
 *
 * Actions y helpers reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockean la
 * sesión (tests/helpers/actor.ts), Auth (`__setAuthAdminForTests` + GotrueFake), el transporte de mail y el step-up de
 * la 2FA de Plataforma (se reemplaza la dependencia, no la action bajo test).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";

// BC4 ZF1 (ZA-5): la baja lee el `access_token` de la sesión para revocar todas las sesiones por la API admin. Sin token
// este mock se comporta como el global de integration-setup (sin `getSession`: tira y cada lector cae a `getUser()`).
const sb = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  return {
    getSupabaseServerClient: () => ({
      auth: {
        getUser: async () => ({ data: { user: currentTestUser() }, error: null }),
        getSession: async () => {
          if (!sb.token) throw new Error("getSession no disponible en el mock");
          return { data: { session: { access_token: sb.token } }, error: null };
        },
      },
    }),
  };
});

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import type { PrismaClient } from "@prisma/client";
import { requestAccountDeletion } from "@/lib/patient-user-profile";
import { createPatient, setPatientArchived } from "@/lib/patients";
import { setPlatformUserDisabled } from "@/lib/platform-users";
import { resolvePortalCodeTarget } from "@/lib/portal-auth-internal";
import { ForbiddenError } from "@/lib/session";
import { ARCHIVE_COPY } from "@/lib/archive-types";
import type { ActionResult } from "@/lib/validation";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
/** C-IMP1 enmendado por BC4 (C-ARC5): sin «puede estar en Archivados». */
const DNI_TAKEN_COPY = "Ya existe un paciente con ese DNI en este consultorio.";

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchiveAccount = (userId: string) => Promise<ActionResult<{ unlinked: number }>>;
type RestoreAccount = (userId: string) => Promise<ActionResult<{ relinked: number; skipped: number }>>;
type RestorePortalAccount = (raw: { userId: string }) => Promise<ActionResult<{ relinked: number; skipped: number }>>;
type RestoreMyAddress = (raw: { id: string }) => Promise<ActionResult<unknown>>;

async function load(spec: string): Promise<Record<string, unknown>> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
}
async function need<F>(spec: string, name: string): Promise<F> {
  const f = (await load(spec))[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const INTERNAL = "@/lib/patient-account-archive-internal";
const archivePatientAccount: ArchiveAccount = async (u) => (await need<ArchiveAccount>(INTERNAL, "archivePatientAccount"))(u);
const restorePatientAccount: RestoreAccount = async (u) => (await need<RestoreAccount>(INTERNAL, "restorePatientAccount"))(u);
const restorePortalAccount: RestorePortalAccount = async (r) =>
  (await need<RestorePortalAccount>("@/lib/platform-users", "restorePortalAccount"))(r);
const restoreMyAddress: RestoreMyAddress = async (r) =>
  (await need<RestoreMyAddress>("@/lib/patient-user-profile", "restoreMyAddress"))(r);

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[ARC-PORT] cuenta del paciente, domicilios y DNI (C-ARC8)", () => {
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
      // Registros solo inserción (PlatformAuditEvent y UserSecurityEvent, triggers de M8): la limpieza de TEST los saltea
      // en modo réplica (como deleteTenantDeep).
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "targetUserId" = ANY(${users}::text[]) OR "actorId" = ANY(${users}::text[])`,
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      const threads = await db.supportThread.findMany({ where: { createdById: { in: users } }, select: { id: true } });
      if (threads.length) {
        const ids = threads.map((t) => t.id);
        await db.supportMessage.deleteMany({ where: { threadId: { in: ids } } });
        await db.supportThread.deleteMany({ where: { id: { in: ids } } });
      }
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
    const id = `arcport-${uniqueSuffix()}`;
    await db.userProfile.create({
      data: { id, email: `${id}@test.local`, fullName: "Lucía Portal", isPlatformAdmin: o.admin ?? false },
    });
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
  /** Cuenta del portal completa: perfil, 2 domicilios vivos (uno principal) + 1 quitado, push y fichas vinculadas. */
  async function account(o: { tenants?: EphemeralTenant[] } = {}) {
    const userId = await profile();
    seedAuth(userId);
    await db.patientUserProfile.create({ data: { userId, firstName: "Lucía", lastName: "Portal" } });
    const primary = await db.patientUserAddress.create({
      data: { userId, line: "Thames 1520", city: "CABA", provinceCode: "C", isPrimary: true },
    });
    const second = await db.patientUserAddress.create({
      data: { userId, line: "Gorriti 300", city: "CABA", provinceCode: "C" },
    });
    const removed = await db.patientUserAddress.create({
      data: { userId, line: "Viejo 1", city: "CABA", provinceCode: "C", archivedAt: new Date(), archivedReason: "user" },
    });
    await db.pushSubscription.create({
      data: {
        userId,
        endpoint: `https://fcm.googleapis.com/fcm/send/arcport-${uniqueSuffix()}`,
        // Claves con la forma del CHECK `PushSubscription_keys_check` (CF2): punto P-256 sin comprimir y 16 bytes.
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
  const user = (id: string) => db.userProfile.findUniqueOrThrow({ where: { id } });
  const pup = (userId: string) => db.patientUserProfile.findUniqueOrThrow({ where: { userId } });
  const address = (id: string) => db.patientUserAddress.findUniqueOrThrow({ where: { id } });
  const patient = (id: string) => db.patient.findUniqueOrThrow({ where: { id } });
  const audits = (tenantId: string, entityId: string, action: string) =>
    db.auditEvent.findMany({ where: { tenantId, entityId, action } });

  // ── control de hoy ──────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-PORT0] control: el email de una cuenta deshabilitada no recibe código del portal (C-PP1)", async () => {
    const u = await profile();
    await addPatient(db, A, { email: `${u}@test.local` });
    expect(await resolvePortalCodeTarget(`${u}@test.local`, { claim: null })).toEqual({ kind: "issue" });
    await db.userProfile.update({ where: { id: u }, data: { disabledAt: new Date() } });
    expect(await resolvePortalCodeTarget(`${u}@test.local`, { claim: null })).toEqual({ kind: "skip", reason: "disabled" });
  });

  // ── [ARC-PORT1..8] archivar la cuenta ───────────────────────────────────────────────────────────────────────────

  it("[ARC-PORT1] archivar la cuenta: UserProfile + PatientUserProfile + evento de seguridad", async () => {
    const acc = await account();
    const r = await archivePatientAccount(acc.userId);
    expect(r).toMatchObject({ ok: true, data: { unlinked: 2 } });
    const u = await user(acc.userId);
    expect(u).toMatchObject({ archivedReason: "portal_self", disabledReason: "portal_account_archived" });
    expect(u.archivedAt).toBeInstanceOf(Date);
    expect(u.disabledAt).toBeInstanceOf(Date);
    expect((await pup(acc.userId)).archivedAt).toBeInstanceOf(Date);
    const ev = await db.userSecurityEvent.findMany({ where: { userId: acc.userId, kind: "portal.account.archive" } });
    expect(ev).toHaveLength(1);
  });

  it("[ARC-PORT2] domicilios vivos → `account` conservando `isPrimary`; el quitado por el paciente queda igual", async () => {
    const acc = await account();
    const before = await address(acc.addresses.removed);
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    const p = await address(acc.addresses.primary);
    const s = await address(acc.addresses.second);
    expect(p).toMatchObject({ archivedReason: "account", isPrimary: true });
    expect(s).toMatchObject({ archivedReason: "account", isPrimary: false });
    expect(p.archivedAt).toBeInstanceOf(Date);
    expect(s.archivedAt).toBeInstanceOf(Date);
    expect(await address(acc.addresses.removed)).toEqual(before);
  });

  it("[ARC-PORT3] cada ficha vinculada se desvincula con rastro y audit con userId; la ficha clínica queda", async () => {
    const acc = await account();
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    for (const { tenant, id } of acc.patients) {
      const p = await patient(id);
      expect(p).toMatchObject({ userId: null, portalUnlinkedUserId: acc.userId, archivedAt: null });
      expect(p.portalUnlinkedAt).toBeInstanceOf(Date);
      const a = await audits(tenant.tenantId, id, "patient.portal.unlink");
      expect(a).toHaveLength(1);
      expect(a[0]!.payload).toEqual({ reason: "account_archived", userId: acc.userId });
    }
  });

  it("[ARC-PORT4] borra los dispositivos push de la cuenta y solo esos", async () => {
    const acc = await account();
    const other = await account({ tenants: [] });
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    expect(await db.pushSubscription.count({ where: { userId: acc.userId } })).toBe(0);
    expect(await db.pushSubscription.count({ where: { userId: other.userId } })).toBe(1);
  });

  it("[ARC-PORT5] después del commit: ban en Auth y el mail «Diste de baja tu cuenta»", async () => {
    const acc = await account();
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    expect(gotrue.users.get(acc.userId)?.bannedUntil).not.toBeNull();
    const sent = mail.sent.filter((m) => JSON.stringify(m.to).includes(acc.email));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/baja/i);
  });

  it("[ARC-PORT6] después de archivar, el OTP del portal no le emite código («sin código»)", async () => {
    const acc = await account();
    // Ficha con su email: hoy le emitiría código (la regla del link de siempre).
    await db.patient.update({ where: { id: acc.patients[0]!.id }, data: { email: acc.email } });
    expect(await resolvePortalCodeTarget(acc.email, { claim: null })).toEqual({ kind: "issue" });
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    expect(await resolvePortalCodeTarget(acc.email, { claim: null })).toEqual({ kind: "skip", reason: "disabled" });
  });

  it("[ARC-PORT7] una cuenta que también es del equipo → rechazo, sin tocar nada", async () => {
    const acc = await account();
    await db.membership.create({ data: { userId: acc.userId, tenantId: C.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
    const before = {
      u: await user(acc.userId),
      pats: await Promise.all(acc.patients.map((p) => patient(p.id))),
      push: await db.pushSubscription.count({ where: { userId: acc.userId } }),
    };
    const r = await archivePatientAccount(acc.userId);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/equipo|consultorio/i);
    expect(await user(acc.userId)).toEqual(before.u);
    expect(await Promise.all(acc.patients.map((p) => patient(p.id)))).toEqual(before.pats);
    expect(await db.pushSubscription.count({ where: { userId: acc.userId } })).toBe(before.push);
    expect(gotrue.calls).toHaveLength(0);
  });

  it("[ARC-PORT8] «Eliminar mi cuenta» desde el portal archiva en el acto, sin ticket", async () => {
    const acc = await account();
    asUser(acc.userId);
    const r = await requestAccountDeletion({ confirm: true, message: null });
    expect(r.ok).toBe(true);
    expect((await user(acc.userId)).archivedReason).toBe("portal_self");
    expect(await db.supportThread.count({ where: { createdById: acc.userId } })).toBe(0);
    expect((await patient(acc.patients[0]!.id)).userId).toBeNull();
  });

  it("[ARC-PORT8b] (ZA-5) la baja revoca las sesiones de todos los dispositivos por la API admin, sin tocar cookies", async () => {
    const acc = await account();
    asUser(acc.userId);
    sb.token = `jwt-${acc.userId}`;
    try {
      const r = await requestAccountDeletion({ confirm: true, message: null });
      expect(r).toEqual({ ok: true, data: { status: "archived" } });
    } finally {
      sb.token = null;
    }
    expect((await user(acc.userId)).archivedReason).toBe("portal_self");
    // Después del commit: el ban (updateUserById) y la revocación global con el token de ESA sesión.
    expect(gotrue.calls.filter((c) => c.method === "signOut")).toEqual([{ method: "signOut", args: [`jwt-${acc.userId}`, "global"] }]);
    // Sin token (fuera de un request) la baja igual se hace y no se intenta revocar.
    const acc2 = await account();
    asUser(acc2.userId);
    gotrue.calls.length = 0;
    expect((await requestAccountDeletion({ confirm: true, message: null })).ok).toBe(true);
    expect(gotrue.calls.some((c) => c.method === "signOut")).toBe(false);
  });

  // ── [ARC-PORT9..11] restaurar la cuenta ─────────────────────────────────────────────────────────────────────────

  it("[ARC-PORT9] restaurar: limpia la cuenta y los domicilios `account`, re-vincula, limpia el rastro y desbanea", async () => {
    const acc = await account();
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    const removedBefore = await address(acc.addresses.removed);
    const r = await restorePatientAccount(acc.userId);
    expect(r).toEqual({ ok: true, data: { relinked: 2, skipped: 0 } });
    expect(await user(acc.userId)).toMatchObject({ archivedAt: null, archivedReason: null, disabledAt: null, disabledReason: null });
    expect((await pup(acc.userId)).archivedAt).toBeNull();
    expect(await address(acc.addresses.primary)).toMatchObject({ archivedAt: null, archivedReason: null, isPrimary: true });
    expect(await address(acc.addresses.second)).toMatchObject({ archivedAt: null, archivedReason: null });
    expect(await address(acc.addresses.removed)).toEqual(removedBefore);
    for (const { tenant, id } of acc.patients) {
      expect(await patient(id)).toMatchObject({ userId: acc.userId, portalUnlinkedUserId: null, portalUnlinkedAt: null });
      const a = await audits(tenant.tenantId, id, "patient.portal.relink");
      expect(a).toHaveLength(1);
      expect(a[0]!.payload).toEqual({ userId: acc.userId });
    }
    expect(gotrue.users.get(acc.userId)?.bannedUntil).toBeNull();
  });

  it("[ARC-PORT10] restaurar saltea el consultorio con otra ficha vinculada y la ficha archivada", async () => {
    const acc = await account({ tenants: [A, B, C] });
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    const [inA, inB, inC] = acc.patients;
    // En B, mientras tanto, se vinculó OTRA ficha a la misma cuenta (owner: no depende de W2).
    const otherB = await addPatient(db, B);
    await db.patient.update({ where: { id: otherB }, data: { userId: acc.userId } });
    // En C, la ficha se archivó.
    await db.patient.update({ where: { id: inC!.id }, data: { archivedAt: new Date() } });
    const r = await restorePatientAccount(acc.userId);
    expect(r).toEqual({ ok: true, data: { relinked: 1, skipped: 2 } });
    expect((await patient(inA!.id)).userId).toBe(acc.userId);
    expect((await patient(inB!.id)).userId).toBeNull();
    expect((await patient(otherB)).userId).toBe(acc.userId);
    expect((await patient(inC!.id)).userId).toBeNull();
  });

  it("[ARC-PORT11] Plataforma: solo superadmin restaura y audita; habilitar una archivada → «Cuentas archivadas»", async () => {
    const acc = await account();
    expect((await archivePatientAccount(acc.userId)).ok).toBe(true);
    // Habilitar sin restaurar: rechazo con copy (nunca el 23514 de UserProfile_archived_check).
    asUser(superId);
    const en = await setPlatformUserDisabled({ userId: acc.userId, disabled: false });
    expect(en).toEqual({ ok: false, error: ARCHIVE_COPY.accountRestoreFirst });
    expect((await user(acc.userId)).archivedAt).toBeInstanceOf(Date);
    // Un OWNER de consultorio no es superadmin.
    asUser(A.userId);
    await expect(restorePortalAccount({ userId: acc.userId })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await user(acc.userId)).archivedAt).toBeInstanceOf(Date);
    asUser(superId);
    const r = await restorePortalAccount({ userId: acc.userId });
    expect(r).toEqual({ ok: true, data: { relinked: 2, skipped: 0 } });
    const ev = await db.platformAuditEvent.findMany({ where: { targetUserId: acc.userId, action: "platform.user.portal_restore" } });
    expect(ev).toHaveLength(1);
    expect(ev[0]!.actorId).toBe(superId);
  });

  // ── [ARC-PORT12] domicilios ─────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-PORT12] restaurar un domicilio quitado (baja al otro principal en la tx); uno `account` no", async () => {
    const acc = await account({ tenants: [] });
    // Un principal quitado por el paciente (fila vieja con `isPrimary`), con otro principal vivo.
    const oldPrimary = await db.patientUserAddress.create({
      data: { userId: acc.userId, line: "Principal viejo 9", city: "CABA", provinceCode: "C", isPrimary: false },
    });
    await db.$executeRaw`UPDATE "PatientUserAddress" SET "archivedAt" = now(), "archivedReason" = 'user', "isPrimary" = true
                         WHERE id = ${oldPrimary.id}`;
    asUser(acc.userId);
    const r = await restoreMyAddress({ id: oldPrimary.id });
    expect(r.ok).toBe(true);
    expect(await address(oldPrimary.id)).toMatchObject({ archivedAt: null, archivedReason: null, isPrimary: true });
    expect((await address(acc.addresses.primary)).isPrimary).toBe(false);
    expect(await db.patientUserAddress.count({ where: { userId: acc.userId, archivedAt: null, isPrimary: true } })).toBe(1);
    // Uno archivado con la cuenta vuelve solo con la cuenta.
    await db.patientUserAddress.update({
      where: { id: acc.addresses.second },
      data: { archivedAt: new Date(), archivedReason: "account" },
    });
    const no = await restoreMyAddress({ id: acc.addresses.second });
    expect(no.ok).toBe(false);
    expect((await address(acc.addresses.second)).archivedReason).toBe("account");
  });

  // ── [ARC-PORT13] [ARC-PORT14] ficha y DNI ───────────────────────────────────────────────────────────────────────

  it("[ARC-PORT13] archivar una ficha vinculada deja rastro + userId en el audit; restaurarla no re-vincula; con un DNI vivo → copy", async () => {
    const acc = await account({ tenants: [A] });
    const { id } = acc.patients[0]!;
    const dni = `3${String(Date.now()).slice(-7)}`;
    await db.patient.update({ where: { id }, data: { documentId: dni } });
    asUser(A.userId);
    expect((await setPatientArchived({ id, archived: true })).ok).toBe(true);
    const p = await patient(id);
    expect(p).toMatchObject({ userId: null, portalUnlinkedUserId: acc.userId });
    expect(p.portalUnlinkedAt).toBeInstanceOf(Date);
    const [a] = await audits(A.tenantId, id, "patient.portal.unlink");
    expect(a?.payload).toEqual({ reason: "archived", userId: acc.userId });

    // Restaurar la ficha NO re-vincula (D-ARC-17).
    expect((await setPatientArchived({ id, archived: false })).ok).toBe(true);
    expect((await patient(id)).userId).toBeNull();

    // Otra viva con el mismo DNI: restaurar → copy de C-ARC5, nunca 500.
    expect((await setPatientArchived({ id, archived: true })).ok).toBe(true);
    await addPatient(db, A, { documentId: dni });
    const r = await setPatientArchived({ id, archived: false });
    expect(r).toMatchObject({ ok: false, error: ARCHIVE_COPY.conflictPatientDni });
    expect((await patient(id)).archivedAt).toBeInstanceOf(Date);
  });

  it("[ARC-PORT14] C-IMP1: alta con un DNI vivo → copy nuevo; con uno solo archivado entra", async () => {
    const dni = `4${String(Date.now()).slice(-7)}`;
    await addPatient(db, A, { documentId: dni });
    asUser(A.userId);
    const r = await createPatient({ firstName: "Ana", lastName: `Choque ${uniqueSuffix()}`, documentId: dni });
    expect(r).toMatchObject({ ok: false, error: DNI_TAKEN_COPY });

    const dni2 = `5${String(Date.now()).slice(-7)}`;
    const archived = await addPatient(db, A, { documentId: dni2 });
    await db.patient.update({ where: { id: archived }, data: { archivedAt: new Date() } });
    const ok = await createPatient({ firstName: "Ana", lastName: `Libre ${uniqueSuffix()}`, documentId: dni2 });
    expect(ok.ok).toBe(true);
  });
});

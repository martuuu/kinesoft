/**
 * [ARC-TEAM1..10] · BC4 «Archivados», equipo (C-ARC11, C-ARC2, C-ARC5; D-ARC-9, §A-9; cierra HCR-ZF1-H1). Suite escrita en
 * W1 por ARC-T para que la implemente ARC-TEAM en W2 (`lib/team-internal.ts`, `lib/invitations.ts`, `lib/invitations-read.ts`,
 * `lib/invite-activation-internal.ts`, `lib/platform-team.ts`, `lib/platform-team-read.ts`, `lib/archived/membership.ts`) y,
 * para [ARC-TEAM10], ARC-PORT (`lib/platform-users.ts`), sobre el núcleo de ARC-K (`lib/archive.ts`).
 *
 * NACEN `it.fails`: hoy quitar un miembro BORRA la membresía (`removeMemberInTx` → `deleteMany`), el listado no conoce
 * `archivedAt`, la reinvitación choca con `Membership_archived_check` (23514: limpia `disabledAt` sin desarchivar), el área
 * `membership` de Archivados es un esqueleto y habilitar desde Plataforma no corta la custodia. El integrador de W2 los da
 * vuelta; nunca se borran.
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-TEAM / ARC-PORT / ARC-K»):
 *   - `archiveMember(membershipId: string): Promise<ActionResult<ArchiveDone>>` en `lib/invitations.ts` (mismo gate y guardas
 *     que `removeMember`, que delega hasta ZF1; núcleo `archiveMemberInTx` en `lib/team-internal.ts`);
 *   - `platformRemoveMember({ tenantId, membershipId })` archiva (misma firma de hoy);
 *   - `restoreArchived({ kind: "membership", id: membershipId })`: cupo (`checkSeatForJoinInTx`), rol de antes, sin
 *     «Co-titular» ni delegaciones, `endCustodyOfReturningAuthorInTx` si atiende;
 *   - audit `membership.archive` / `membership.restore`, solo ids/enums.
 *
 *   [ARC-TEAM1]  archivar: la fila QUEDA con `archivedAt`/`archivedByUserId` + `disabledAt`/`disabledById`/`disabledReason=MANUAL`
 *                + `grantCoOwner=false` (subir de plan no la reactiva: solo reactiva `PLAN_DOWNGRADE`).
 *   [ARC-TEAM2]  mismas guardas que quitar: el Titular principal no se archiva; quien no gestiona el equipo no archiva.
 *   [ARC-TEAM3]  el reparto de % del que se archiva se cierra (`effectiveTo`).
 *   [ARC-TEAM4]  el listado del equipo (consultorio y Plataforma) no lo trae.
 *   [ARC-TEAM5]  restaurar sin lugar → el copy del cupo, sin tocar nada.
 *   [ARC-TEAM6]  restaurar con lugar: rol de antes, sin «Co-titular» ni delegaciones, habilitada, limpia el archivo.
 *   [ARC-TEAM7]  restaurar a quien atiende corta la custodia de su HC (CUSTODY → `CUSTODY_ENDED`).
 *   [ARC-TEAM8]  la reinvitación reusa la fila y limpia `archivedAt`/`archivedByUserId` en el MISMO update (sin 23514).
 *   [ARC-TEAM9]  Plataforma quita = archiva (la fila queda) y `archiveMember` también (ZF1 sacó `removeMember`).
 *   [ARC-TEAM10] `setPlatformUserDisabled(false)` corta la custodia en cada consultorio donde atiende (HCR-ZF1-H1).
 *   Suma de ARC-TEAM (W2), nacen `it`:
 *   [ARC-TEAM10b] habilitar desde Plataforma NO corta la custodia donde la persona sigue archivada (ahí sigue «ida»).
 *   [ARC-TEAM11] sobre una archivada, «Reactivar» no la toca (copy, sin el 23514 de `Membership_archived_check`).
 *   [ARC-TEAM12] invitar el email de una archivada se permite (antes «ya es miembro»): la invitación reusa la fila.
 *   [ARC-TEAM13] Archivados lista y cuenta la archivada (nombre, rol de antes, quién la archivó; cuenta deshabilitada en
 *                Plataforma → bloqueada con motivo), una sentencia por página bajo el rol del canal.
 *
 * Actions reales contra Postgres en los 3 roles. Se mockean la sesión, `next/cache`, el step-up de Plataforma (se prueba en
 * two-factor.test.ts), GoTrue (`GotrueFake`) y el transporte de mail.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import type { PrismaClient } from "@prisma/client";
import { reactivateMember } from "@/lib/invitations";
import { listTeamMembersInTx } from "@/lib/invitations-read";
import { joinTenantInTx } from "@/lib/invite-activation-internal";
import { platformRemoveMember } from "@/lib/platform-team";
import { getTenantTeamForPlatform } from "@/lib/platform-team-read";
import { setPlatformUserDisabled } from "@/lib/platform-users";
import { createInvitationInTx, runTeamTx, type TeamActorCtx } from "@/lib/team-internal";
import { runWithRls } from "@/lib/rls";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { getArchivedSummary, listArchived, restoreArchived } from "@/lib/archive";
import type { ArchiveDone } from "@/lib/archive-types";
import type { ActionResult } from "@/lib/validation";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  addRevenueShare,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchiveMember = (membershipId: string) => Promise<ActionResult<ArchiveDone>>;

async function need<F>(spec: string, name: string): Promise<F> {
  let mod: Record<string, unknown>;
  try {
    mod = (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
  const f = mod[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const archiveMember: ArchiveMember = async (id) => (await need<ArchiveMember>("@/lib/invitations", "archiveMember"))(id);

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[ARC-TEAM] archivar y restaurar miembros del equipo (C-ARC11)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let gotrue: GotrueFake;
  let superadminId: string;
  let pat: string;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db, { plan: "PRO", saasPlan: "CLINICA" });
    pat = await addPatient(db, T);
    superadminId = `test-user-${uniqueSuffix()}`;
    users.push(superadminId);
    await db.userProfile.create({
      data: { id: superadminId, email: `${superadminId}@test.local`, fullName: "Súper ARC", isPlatformAdmin: true },
    });
  });

  afterAll(async () => {
    await T?.cleanup();
    if (db) {
      if (users.length) {
        await db.$transaction([
          db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
          db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "actorId" = ANY(${users})`,
        ]);
        await db.userProfile.deleteMany({ where: { id: { in: users } } });
      }
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    mail.sent = [];
    __setEmailTransportForTests(mail.transport);
    gotrue = new GotrueFake();
    __setAuthAdminForTests(gotrue);
  });
  afterEach(() => {
    __setEmailTransportForTests(null);
    __setAuthAdminForTests(null);
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  const membershipOf = (userId: string) =>
    db.membership.findUniqueOrThrow({ where: { userId_tenantId: { userId, tenantId: T.tenantId } } });
  async function pro(o: { coOwner?: boolean; grantSettings?: boolean } = {}) {
    const p = await addPractitioner(db, T, "PRACTITIONER");
    if (o.coOwner || o.grantSettings) {
      await db.membership.update({
        where: { userId_tenantId: { userId: p.userId, tenantId: T.tenantId } },
        data: { grantCoOwner: !!o.coOwner, grantSettings: !!o.grantSettings },
      });
    }
    return { ...p, membershipId: (await membershipOf(p.userId)).id };
  }
  /** Archivada como la deja `archiveMemberInTx` (por SQL del owner: no depende de W2). */
  async function archivedPro() {
    const p = await pro({ grantSettings: true });
    await db.membership.update({
      where: { id: p.membershipId },
      data: {
        disabledAt: new Date(),
        disabledById: T.userId,
        disabledReason: "MANUAL",
        archivedAt: new Date(),
        archivedByUserId: T.userId,
      },
    });
    return p;
  }
  /** CUSTODY viva: la HC de `author` (que se fue) la tiene `custodian`. */
  async function custody(authorPid: string, custodianPid: string) {
    const g = await db.clinicalAccessGrant.create({
      data: {
        tenantId: T.tenantId,
        patientId: pat,
        scope: "CUSTODY",
        authorPractitionerId: authorPid,
        granteePractitionerId: custodianPid,
        source: "CUSTODY_TRANSFER",
        createdByUserId: T.userId,
      },
      select: { id: true },
    });
    return g.id;
  }
  const grantRow = (id: string) => db.clinicalAccessGrant.findUniqueOrThrow({ where: { id } });

  // ── archivar ────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-TEAM1] archivar deja la fila con el rastro, deshabilitada MANUAL y sin «Co-titular»", async () => {
    const p = await pro({ coOwner: true });
    asUser(T.userId);
    const r = await archiveMember(p.membershipId);
    expect(r).toMatchObject({ ok: true, data: { kind: "membership", id: p.membershipId } });
    const m = await membershipOf(p.userId);
    expect(m).toMatchObject({ archivedByUserId: T.userId, disabledById: T.userId, disabledReason: "MANUAL", grantCoOwner: false });
    expect(m.archivedAt).toBeInstanceOf(Date);
    expect(m.disabledAt).toBeInstanceOf(Date);
    const audit = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, action: "membership.archive", entityId: p.membershipId } });
    expect(audit).toHaveLength(1);
  });

  it("[ARC-TEAM2] mismas guardas: el Titular principal no se archiva; la Secretaria sin gestión de equipo no archiva", async () => {
    const ownerMem = await membershipOf(T.userId);
    const p = await pro();
    const sec = await addStaff(db, T, "ASSISTANT");
    asUser(sec.userId);
    await expect(archiveMember(p.membershipId).then((x) => x.ok, () => false)).resolves.toBe(false);
    expect((await membershipOf(p.userId)).archivedAt).toBeNull();
    asUser(T.userId);
    expect((await archiveMember(ownerMem.id)).ok).toBe(false);
    expect((await membershipOf(T.userId)).archivedAt).toBeNull();
    // Y el archivar sí existe (la guarda es la razón del rechazo, no un símbolo que falta).
    expect((await archiveMember(p.membershipId)).ok).toBe(true);
  });

  it("[ARC-TEAM3] archivar cierra el reparto de % del profesional", async () => {
    const p = await pro();
    const share = await addRevenueShare(db, T, { giverPractitionerId: p.practitionerId, receiverPractitionerId: T.practitionerId, shareBps: 3000 });
    asUser(T.userId);
    expect((await archiveMember(p.membershipId)).ok).toBe(true);
    const s = await db.practitionerRevenueShare.findUniqueOrThrow({ where: { id: share } });
    expect(s.effectiveTo).toBeInstanceOf(Date);
  });

  it("[ARC-TEAM4] el listado del equipo (consultorio y Plataforma) no trae a la archivada", async () => {
    const p = await archivedPro();
    asUser(T.userId);
    const team = await runWithRls(T.tenantId, (tx) => listTeamMembersInTx(tx, T.tenantId, T.userId));
    expect(JSON.stringify(team)).not.toContain(p.userId);
    asUser(superadminId);
    const plat = await getTenantTeamForPlatform(T.tenantId);
    expect(JSON.stringify(plat!.members)).not.toContain(p.userId);
  });

  // ── restaurar ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-TEAM5] restaurar sin lugar → el copy del cupo, sin tocar nada", async () => {
    const p = await archivedPro();
    const before = await membershipOf(p.userId);
    // ARC-TEAM (W2): el cupo vigente es `maxUsersOverride`, que solo vale en Libre (PL-Z a3#1, `effectiveLimits`;
    // molde `ct-k2-co-owner`). `seatLimitOverride` es el legado de BO-D7 que ya nadie lee: con él no se llenaba nada.
    const live = await db.membership.count({ where: { tenantId: T.tenantId, disabledAt: null } });
    await db.tenant.update({ where: { id: T.tenantId }, data: { saasPlan: "LIBRE", maxUsersOverride: live } });
    try {
      asUser(T.userId);
      const r = await restoreArchived({ kind: "membership", id: p.membershipId });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/lugar|cupo|usuarios/i);
      expect(await membershipOf(p.userId)).toEqual(before);
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { saasPlan: "CLINICA", maxUsersOverride: null } });
    }
  });

  it("[ARC-TEAM6] restaurar con lugar: rol de antes, habilitada, sin «Co-titular» ni delegaciones, sin el archivo", async () => {
    const p = await archivedPro();
    asUser(T.userId);
    expect((await restoreArchived({ kind: "membership", id: p.membershipId })).ok).toBe(true);
    expect(await membershipOf(p.userId)).toMatchObject({
      role: "PRACTITIONER",
      archivedAt: null,
      archivedByUserId: null,
      disabledAt: null,
      disabledReason: null,
      grantCoOwner: false,
      grantSettings: false,
      grantBilling: false,
    });
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "membership.restore", entityId: p.membershipId } })).toBe(1);
  });

  it("[ARC-TEAM7] restaurar a quien atiende corta la custodia de su HC", async () => {
    const p = await archivedPro();
    const custodian = await pro();
    const g = await custody(p.practitionerId, custodian.practitionerId);
    asUser(T.userId);
    expect((await restoreArchived({ kind: "membership", id: p.membershipId })).ok).toBe(true);
    const row = await grantRow(g);
    expect(row.revokedAt).toBeInstanceOf(Date);
    expect(row.revokeReason).toBe("CUSTODY_ENDED");
  });

  it("[ARC-TEAM8] la reinvitación reusa la fila y limpia archivedAt/archivedByUserId en el MISMO update", async () => {
    const p = await archivedPro();
    const inv = await db.invitation.create({
      data: {
        tenantId: T.tenantId,
        email: `${p.userId}@test.local`,
        firstName: "Vuelve",
        lastName: "Archivada",
        role: "PRACTITIONER",
        token: `tok-${uniqueSuffix()}`,
        invitedById: T.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    await db.$transaction((tx) =>
      joinTenantInTx(tx, {
        invitation: { id: inv.id, tenantId: T.tenantId, role: "PRACTITIONER", specialty: null },
        userId: p.userId,
        email: `${p.userId}@test.local`,
        fullName: null,
        now: new Date(),
        via: "session",
        recordLegal: false,
      })
    );
    const m = await membershipOf(p.userId);
    expect(m.id).toBe(p.membershipId);
    expect(m).toMatchObject({ archivedAt: null, archivedByUserId: null, disabledAt: null });
  });

  // ── Plataforma ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-TEAM9] Plataforma quita = archiva (la fila queda) y `archiveMember` también (ZF1 sacó `removeMember`)", async () => {
    const a = await pro();
    asUser(superadminId);
    expect((await platformRemoveMember({ tenantId: T.tenantId, membershipId: a.membershipId })).ok).toBe(true);
    const ma = await db.membership.findUnique({ where: { id: a.membershipId } });
    expect(ma).not.toBeNull();
    expect(ma!.archivedAt).toBeInstanceOf(Date);
    expect(ma!.archivedByUserId).toBe(superadminId);

    const b = await pro();
    asUser(T.userId);
    expect((await archiveMember(b.membershipId)).ok).toBe(true);
    const mb = await db.membership.findUnique({ where: { id: b.membershipId } });
    expect(mb).not.toBeNull();
    expect(mb!.archivedAt).toBeInstanceOf(Date);
  });

  it("[ARC-TEAM10b] habilitar desde Plataforma no corta la custodia donde sigue archivada", async () => {
    const p = await archivedPro();
    const custodian = await pro();
    await db.userProfile.update({ where: { id: p.userId }, data: { disabledAt: new Date(), disabledReason: "Plataforma (test)" } });
    const g = await custody(p.practitionerId, custodian.practitionerId);
    asUser(superadminId);
    expect((await setPlatformUserDisabled({ userId: p.userId, disabled: false })).ok).toBe(true);
    expect((await db.userProfile.findUniqueOrThrow({ where: { id: p.userId } })).disabledAt).toBeNull();
    expect((await grantRow(g)).revokedAt).toBeNull();
  });

  it("[ARC-TEAM11] «Reactivar» sobre una archivada no la toca (copy, sin 23514)", async () => {
    const p = await archivedPro();
    const before = await membershipOf(p.userId);
    asUser(T.userId);
    const r = await reactivateMember(p.membershipId);
    expect(r).toEqual({ ok: false, error: "Miembro no encontrado." });
    expect(await membershipOf(p.userId)).toEqual(before);
  });

  it("[ARC-TEAM12] invitar el email de una archivada se permite (la aceptación reusa la fila, [ARC-TEAM8])", async () => {
    const p = await archivedPro();
    const ctx: TeamActorCtx = { via: "tenant", tenantId: T.tenantId, actorUserId: T.userId, actorRole: "OWNER", actorRef: null };
    const r = await runTeamTx(ctx, (tx) =>
      createInvitationInTx(tx, ctx, {
        email: `${p.userId}@test.local`,
        firstName: "Vuelve",
        lastName: "Invitada",
        role: "PRACTITIONER",
        specialty: null,
        rawToken: `raw-${uniqueSuffix()}`,
        now: new Date(),
      })
    );
    expect(r.ok).toBe(true);
    expect((await membershipOf(p.userId)).archivedAt).toBeInstanceOf(Date);
  });

  it("[ARC-TEAM13] Archivados lista y cuenta la archivada; la de cuenta deshabilitada sale bloqueada", async () => {
    const a = await archivedPro();
    const b = await archivedPro();
    await db.userProfile.update({ where: { id: b.userId }, data: { disabledAt: new Date(), disabledReason: "Plataforma (test)" } });
    asUser(T.userId);
    const sum = await getArchivedSummary();
    expect(sum.ok).toBe(true);
    if (sum.ok) expect(sum.data.kinds.find((k) => k.kind === "membership")?.count ?? 0).toBeGreaterThanOrEqual(2);
    const page = await listArchived({ kind: "membership" });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    const ra = page.data.rows.find((r) => r.id === a.membershipId)!;
    const rb = page.data.rows.find((r) => r.id === b.membershipId)!;
    expect(ra).toMatchObject({ kind: "membership", canRestore: true, blockedReason: null });
    expect(ra.subtitle).toContain(`${a.userId}@test.local`);
    expect(ra.archivedByName).not.toBeNull();
    expect(rb).toMatchObject({ canRestore: false });
    expect(rb.blockedReason).toMatch(/deshabilitada/);
    const r = await restoreArchived({ kind: "membership", id: b.membershipId });
    expect(r.ok).toBe(false);
    expect((await membershipOf(b.userId)).archivedAt).toBeInstanceOf(Date);
  });

  it("[ARC-TEAM10] habilitar desde Plataforma corta la custodia en cada consultorio donde atiende (HCR-ZF1-H1)", async () => {
    const p = await pro();
    const custodian = await pro();
    await db.userProfile.update({ where: { id: p.userId }, data: { disabledAt: new Date(), disabledReason: "Plataforma (test)" } });
    const g = await custody(p.practitionerId, custodian.practitionerId);
    const now = new Date().toISOString();
    gotrue.users.set(p.userId, {
      id: p.userId,
      email: `${p.userId}@test.local`,
      emailConfirmedAt: now,
      lastSignInAt: now,
      createdAt: now,
      bannedUntil: null,
      password: null,
      fullName: null,
    });
    asUser(superadminId);
    const r = await setPlatformUserDisabled({ userId: p.userId, disabled: false });
    expect(r.ok).toBe(true);
    expect((await db.userProfile.findUniqueOrThrow({ where: { id: p.userId } })).disabledAt).toBeNull();
    const row = await grantRow(g);
    expect(row.revokedAt).toBeInstanceOf(Date);
    expect(row.revokeReason).toBe("CUSTODY_ENDED");
  });
});

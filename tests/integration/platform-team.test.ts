/**
 * BO2-B · equipo de cualquier consultorio desde /plataforma (contrato C-BO8, plan §19.5).
 *
 * Símbolos REALES: los exports de `lib/platform-team.ts` (server actions del superadmin) y
 * `getTenantTeamForPlatform` (`lib/platform-team-read.ts`), sobre los núcleos compartidos de `lib/team-internal.ts`,
 * contra Postgres en los dos roles (`test:integration` y `:owner`). Se reemplazan solo la sesión (integration-setup),
 * el despacho del mail (`__setEmailTransportForTests`: el sink de EmailLog sigue corriendo) y GoTrue (fake).
 *
 * Arrancó como `it.fails("[BO2-B] …")` con `lib/platform-team.ts` inexistente (el superadmin no tenía cómo tocar el
 * equipo de otro consultorio sin ir a la base); quedó dado vuelta en los casos de abajo.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  platformChangeMemberRole,
  platformInviteTeamMember,
  platformReactivateMember,
  platformRemoveMember,
  platformResendInvitation,
  platformRestoreMember,
  platformRevokeInvitation,
  platformSendMemberPasswordReset,
  platformSuspendMember,
  platformTransferOwnership,
} from "@/lib/platform-team";
import { getTenantTeamForPlatform } from "@/lib/platform-team-read";
import { getExercise, updateOwnExercise } from "@/lib/exercises";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";
import { ForbiddenError } from "@/lib/session";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { tags } from "@/lib/cache-tags";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { asUser } from "@/tests/helpers/actor";
import { revalidateTagSpy } from "@/tests/helpers/integration-setup";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

// PL-Z (a2#4): con PLATFORM_MFA_ENFORCEMENT != enforce, las acciones `high` de Plataforma piden el step-up de la 2FA
// por usuario. Este archivo prueba otra cosa: el step-up se da por hecho (el corte real se prueba en
// tests/integration/two-factor.test.ts, «Plataforma»). Se reemplaza la dependencia, no la action bajo test.
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  /** [BO-Z] C4: el próximo envío falla (rebote): ahí el superadmin sí recibe la URL para copiar. */
  failNext: false,
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    if (mail.failNext) {
      mail.failNext = false;
      return { ok: false, transport: "resend", skipped: false, reason: "bounce" } as SendEmailResult;
    }
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[BO2-B] equipo de un consultorio desde /plataforma", () => {
  let db: PrismaClient;
  /**
   * Consultorio sobre el que actúa el superadmin (Clínica: 10 usuarios de cualquier tipo; los cupos se prueban en
   * seats.test.ts). PL-1d: la factory no espeja `plan`↔`saasPlan`, se pasan los dos.
   */
  let T: EphemeralTenant;
  /** Otro consultorio: su OWNER no puede usar las actions de Plataforma. */
  let O: EphemeralTenant;
  let superadminId: string;
  let gotrue: GotrueFake;
  const users: string[] = [];

  const PHI = { firstName: "Zulema-PHI", lastName: "Quintana-PHI", documentId: "DNI-PHI-99887766", notes: "Lumbalgia PHI" };

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db, { plan: "PRO", saasPlan: "CLINICA" });
    O = await createEphemeralTenant(db, { plan: "PRO", saasPlan: "CLINICA" });
    // Fixture de PHI en el consultorio: no tiene que aparecer en nada que devuelva Plataforma.
    await addPatient(db, T, { ...PHI, email: `phi-${uniqueSuffix()}@test.local` });
    superadminId = `test-user-${uniqueSuffix()}`;
    users.push(superadminId);
    // Superadmin SIN consultorio «casa» (el caso que motivó el actor de plataforma, §19.1).
    await db.userProfile.create({
      data: { id: superadminId, email: `${superadminId}@test.local`, fullName: "Súper Admin Nombre", isPlatformAdmin: true },
    });
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    if (db) {
      if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    mail.sent = [];
    __setEmailTransportForTests(mail.transport);
    gotrue = new GotrueFake();
    __setAuthAdminForTests(gotrue);
    revalidateTagSpy.mockClear();
    asUser(superadminId);
  });

  afterEach(() => {
    __setEmailTransportForTests(null);
    __setAuthAdminForTests(null);
  });

  const membershipOf = (t: EphemeralTenant, userId: string) =>
    db.membership.findUniqueOrThrow({ where: { userId_tenantId: { userId, tenantId: t.tenantId } } });

  /** Las dos filas de `auditPlatformInTx`: el `platform.*` en el log del consultorio y la fila global. */
  async function expectPlatformAudit(action: string, entityId: string) {
    const local = await db.auditEvent.findFirst({
      where: { tenantId: T.tenantId, action, entityId },
      orderBy: { createdAt: "desc" },
    });
    expect(local, `AuditEvent ${action}`).not.toBeNull();
    expect(local!.actorId).toBe(superadminId);
    const global = await db.platformAuditEvent.findFirst({
      where: { tenantId: T.tenantId, action, entityId },
      orderBy: { createdAt: "desc" },
    });
    expect(global, `PlatformAuditEvent ${action}`).not.toBeNull();
    expect(global!.actorId).toBe(superadminId);
    expect(global!.actorEmail).toBe(`${superadminId}@test.local`);
    return { local: local!, global: global! };
  }

  async function ownerCount(t: EphemeralTenant) {
    return db.membership.count({ where: { tenantId: t.tenantId, role: "OWNER" } });
  }

  it("un OWNER de otro consultorio (o cualquiera sin superadmin) recibe Forbidden en todo, sin escribir nada", async () => {
    const kine = await addPractitioner(db, T);
    const mem = await membershipOf(T, kine.userId);
    const inv = await db.invitation.create({
      data: {
        tenantId: T.tenantId,
        email: `fb-${uniqueSuffix()}@test.local`,
        firstName: "F",
        lastName: "B",
        token: `fb-${uniqueSuffix()}`,
        invitedById: T.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const before = { mem: await membershipOf(T, kine.userId), inv: await db.invitation.findUniqueOrThrow({ where: { id: inv.id } }) };
    for (const who of [O.userId, T.userId]) {
      asUser(who);
      const m = { tenantId: T.tenantId, membershipId: mem.id };
      const i = { tenantId: T.tenantId, invitationId: inv.id };
      await expect(getTenantTeamForPlatform(T.tenantId)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        platformInviteTeamMember({ tenantId: T.tenantId, email: `x-${uniqueSuffix()}@test.local`, firstName: "X", lastName: "Y" })
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformResendInvitation(i)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformRevokeInvitation(i)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformChangeMemberRole({ ...m, role: "ADMIN" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformTransferOwnership(m)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformSuspendMember(m)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformReactivateMember(m)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformRemoveMember(m)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(platformSendMemberPasswordReset(m)).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await membershipOf(T, kine.userId)).toEqual(before.mem);
    expect(await db.invitation.findUniqueOrThrow({ where: { id: inv.id } })).toEqual(before.inv);
    expect(mail.sent).toHaveLength(0);
  });

  it("lista miembros, invitaciones y cupos de cualquier consultorio, con lista cerrada de campos y sin PHI", async () => {
    const team = await getTenantTeamForPlatform(T.tenantId);
    expect(team).not.toBeNull();
    // CF6a RM-S (C-RM4): + `archived` (las membresías archivadas, para restaurarlas desde acá).
    expect(Object.keys(team!).sort()).toEqual(["archived", "invitations", "members", "seats", "tenantId"]);
    expect(team!.members.length).toBeGreaterThan(0);
    for (const m of team!.members) {
      expect(Object.keys(m).sort()).toEqual(
        // PL-3b: + «¿Atiende?», permisos delegados y turnero por profesional. CF3b (CT-K2): + «Co-titular».
        [
          "clinical",
          "disabledAt",
          "email",
          "fullName",
          "grantBilling",
          "grantCoOwner",
          "grantSettings",
          "hasAgenda",
          "joinedAt",
          "membershipId",
          "publicBookingEnabled",
          "role",
          "userId",
        ].sort()
      );
    }
    for (const i of team!.invitations) {
      expect(Object.keys(i).sort()).toEqual(
        ["email", "expiresAt", "firstName", "id", "invitedAt", "lastEmailStatus", "lastName", "lastSentAt", "role", "sendCount", "status"].sort()
      );
    }
    // PL-1d: cupos por tipo (C-PL3).
    expect(Object.keys(team!.seats).sort()).toEqual(["professional", "staff", "total"]);
    expect(Object.keys(team!.seats.total).sort()).toEqual(["full", "limit", "remaining", "used"]);
    expect(team!.seats.total.limit).toBe(10);
    const owner = team!.members.find((m) => m.userId === T.userId)!;
    expect(owner).toMatchObject({ role: "OWNER", hasAgenda: true, disabledAt: null, clinical: true });
    expect(typeof owner.publicBookingEnabled).toBe("boolean");
    const json = JSON.stringify(team);
    for (const v of Object.values(PHI)) expect(json).not.toContain(v);
    // Ningún token ni URL de invitación.
    expect(json).not.toMatch(/\/invite\//);
    expect(await getTenantTeamForPlatform("no-existe")).toBeNull();
  });

  it("invita en nombre del consultorio: mail a nombre del consultorio, URL para copiar, doble audit sin email", async () => {
    const email = `pt-inv-${uniqueSuffix()}@test.local`;
    const r = await platformInviteTeamMember({ tenantId: T.tenantId, email, firstName: "Ana", lastName: "Paz", role: "ASSISTANT" });
    if (!r.ok) throw new Error(r.error);
    // [BO-Z] C4: con el mail enviado, ni el superadmin recibe la URL (la credencial ya está en la casilla).
    expect(r.data.url).toBeNull();
    expect(r.data.emailSent).toBe(true);
    const row = await db.invitation.findUniqueOrThrow({ where: { id: r.data.id } });
    expect(row).toMatchObject({ tenantId: T.tenantId, email, role: "ASSISTANT", invitedById: superadminId, sendCount: 1 });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(email);
    expect(mail.sent[0].fromName).toBe(`Test ${T.slug.slice("test-".length)}`);
    // El invitado no conoce al superadmin: la invitación es del consultorio.
    expect(mail.sent[0].text).not.toContain("Súper Admin");
    const { local, global } = await expectPlatformAudit("platform.invitation.create", r.data.id);
    expect(JSON.stringify(global.payload)).not.toContain(email);
    expect(local.payload).toMatchObject({ role: "ASSISTANT" });
    // Ninguna fila `invitation.create` «del consultorio» a nombre del superadmin: es una acción de plataforma.
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, action: "invitation.create", entityId: r.data.id } })).toBe(0);
    const listed = await getTenantTeamForPlatform(T.tenantId);
    expect(listed!.invitations.find((i) => i.id === r.data.id)).toMatchObject({ status: "pending", sendCount: 1, lastEmailStatus: "sent" });
  });

  it("[BO-Z] C4: si el mail NO sale, el superadmin sí recibe la URL para copiar", async () => {
    mail.failNext = true;
    const r = await platformInviteTeamMember({
      tenantId: T.tenantId,
      email: `pt-fail-${uniqueSuffix()}@test.local`,
      firstName: "Bo",
      lastName: "Rebote",
      role: "ASSISTANT",
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.data.emailSent).toBe(false);
    expect(r.data.url).toMatch(/\/invite\//);
  });

  it("reenvía y anula una invitación de otro consultorio, con doble audit", async () => {
    const r = await platformInviteTeamMember({
      tenantId: T.tenantId,
      email: `pt-re-${uniqueSuffix()}@test.local`,
      firstName: "Re",
      lastName: "Envío",
      role: "BILLING",
    });
    if (!r.ok) throw new Error(r.error);
    __rateLimitInternals.reset();
    const again = await platformResendInvitation({ tenantId: T.tenantId, invitationId: r.data.id });
    expect(again.ok).toBe(true);
    expect((await db.invitation.findUniqueOrThrow({ where: { id: r.data.id } })).sendCount).toBe(2);
    await expectPlatformAudit("platform.invitation.resend", r.data.id);

    expect(await platformRevokeInvitation({ tenantId: T.tenantId, invitationId: r.data.id })).toEqual({ ok: true, data: undefined });
    const row = await db.invitation.findUniqueOrThrow({ where: { id: r.data.id } });
    expect(row.revokedAt).not.toBeNull();
    expect(row.revokedById).toBe(superadminId);
    await expectPlatformAudit("platform.invitation.revoke", r.data.id);
    // Otro consultorio en el input: no la encuentra (tenantId explícito en el where).
    expect((await platformRevokeInvitation({ tenantId: O.tenantId, invitationId: r.data.id })).ok).toBe(false);
  });

  it("cambia el rol (crea el profesional al pasar a clínico) y audita; el rol OWNER solo por transferencia", async () => {
    const kine = await addPractitioner(db, T);
    const mem = await membershipOf(T, kine.userId);
    expect(await platformChangeMemberRole({ tenantId: T.tenantId, membershipId: mem.id, role: "ADMIN" })).toEqual({ ok: true, data: undefined });
    expect((await membershipOf(T, kine.userId)).role).toBe("ADMIN");
    expect(revalidateTagSpy).toHaveBeenCalledWith(tags.practitioners(T.tenantId));
    const { local } = await expectPlatformAudit("platform.membership.role.change", mem.id);
    expect(local.payload).toMatchObject({ from: "PRACTITIONER", role: "ADMIN" });
    // OWNER no entra por acá (zod): se transfiere.
    const r = await platformChangeMemberRole({ tenantId: T.tenantId, membershipId: mem.id, role: "OWNER" });
    expect(r.ok).toBe(false);
    // Al dueño no se le cambia el rol sin transferir: el consultorio quedaría sin OWNER.
    const ownerMem = await membershipOf(T, T.userId);
    const d = await platformChangeMemberRole({ tenantId: T.tenantId, membershipId: ownerMem.id, role: "ADMIN" });
    expect(d.ok).toBe(false);
    expect(await ownerCount(T)).toBe(1);
    // Entradas con claves de más: inválidas (.strict()).
    expect((await platformChangeMemberRole({ tenantId: T.tenantId, membershipId: mem.id, role: "ADMIN", extra: 1 })).ok).toBe(false);
  });

  it("transfiere el OWNER: el anterior queda Profesional (atendía; §20.17), siempre exactamente un OWNER, doble audit", async () => {
    const X = await createEphemeralTenant(db, { plan: "PRO", saasPlan: "CLINICA" });
    try {
      const kine = await addPractitioner(db, X);
      const mem = await membershipOf(X, kine.userId);
      // A un suspendido no.
      await db.membership.update({ where: { id: mem.id }, data: { disabledAt: new Date() } });
      expect((await platformTransferOwnership({ tenantId: X.tenantId, membershipId: mem.id })).ok).toBe(false);
      await db.membership.update({ where: { id: mem.id }, data: { disabledAt: null } });

      expect(await platformTransferOwnership({ tenantId: X.tenantId, membershipId: mem.id })).toEqual({ ok: true, data: undefined });
      const roles = await db.membership.findMany({ where: { tenantId: X.tenantId }, select: { userId: true, role: true } });
      expect(roles.find((x) => x.userId === kine.userId)?.role).toBe("OWNER");
      expect(roles.find((x) => x.userId === X.userId)?.role).toBe("PRACTITIONER");
      expect(await ownerCount(X)).toBe(1);
      const local = await db.auditEvent.findFirst({ where: { tenantId: X.tenantId, action: "platform.membership.owner.transfer", entityId: mem.id } });
      const global = await db.platformAuditEvent.findFirst({ where: { tenantId: X.tenantId, action: "platform.membership.owner.transfer", entityId: mem.id } });
      expect(local?.payload).toMatchObject({ from: "PRACTITIONER", role: "OWNER", previousOwnersDemoted: 1 });
      expect(global).not.toBeNull();

      // Consultorio heredado con dos OWNER: transferir deja uno solo.
      await db.membership.update({ where: { userId_tenantId: { userId: X.userId, tenantId: X.tenantId } }, data: { role: "OWNER" } });
      expect(await ownerCount(X)).toBe(2);
      const third = await addPractitioner(db, X);
      const thirdMem = await membershipOf(X, third.userId);
      expect((await platformTransferOwnership({ tenantId: X.tenantId, membershipId: thirdMem.id })).ok).toBe(true);
      expect(await ownerCount(X)).toBe(1);
      expect((await membershipOf(X, third.userId)).role).toBe("OWNER");

      // No se quita ni se suspende al dueño.
      expect((await platformRemoveMember({ tenantId: X.tenantId, membershipId: thirdMem.id })).ok).toBe(false);
      expect((await platformSuspendMember({ tenantId: X.tenantId, membershipId: thirdMem.id })).ok).toBe(false);
      expect(await ownerCount(X)).toBe(1);
    } finally {
      await X.cleanup();
    }
  });

  it("suspende, reactiva y quita, con doble audit en cada paso", async () => {
    const sec = await addPractitioner(db, T, "ASSISTANT");
    const mem = await membershipOf(T, sec.userId);
    const s = await platformSuspendMember({ tenantId: T.tenantId, membershipId: mem.id });
    expect(s).toEqual({ ok: true, data: { futureBookings: 0 } });
    const after = await membershipOf(T, sec.userId);
    expect(after.disabledAt).not.toBeNull();
    expect(after.disabledById).toBe(superadminId);
    await expectPlatformAudit("platform.membership.suspend", mem.id);

    expect(await platformReactivateMember({ tenantId: T.tenantId, membershipId: mem.id })).toEqual({ ok: true, data: undefined });
    expect((await membershipOf(T, sec.userId)).disabledAt).toBeNull();
    await expectPlatformAudit("platform.membership.reactivate", mem.id);

    expect(await platformRemoveMember({ tenantId: T.tenantId, membershipId: mem.id })).toEqual({ ok: true, data: undefined });
    // BC4 (C-ARC11): Plataforma también ARCHIVA (la fila queda, con quién la archivó) y audita `.archive`.
    const archived = await db.membership.findUniqueOrThrow({ where: { id: mem.id } });
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.archivedByUserId).toBe(superadminId);
    await expectPlatformAudit("platform.membership.archive", mem.id);
  });

  it("quitar se frena con conteo si atiende pacientes (mismas reglas que Configuración)", async () => {
    const kine = await addPractitioner(db, T);
    await addPatient(db, T, { assignedPractitionerId: kine.practitionerId });
    const mem = await membershipOf(T, kine.userId);
    const r = await platformRemoveMember({ tenantId: T.tenantId, membershipId: mem.id });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("1 paciente asignado") });
    expect(await db.membership.count({ where: { id: mem.id } })).toBe(1);
  });

  it("manda el link de contraseña sin mostrárselo al superadmin; doble audit sin el link", async () => {
    const kine = await addPractitioner(db, T);
    const now = new Date().toISOString();
    gotrue.users.set(kine.userId, {
      id: kine.userId,
      email: `${kine.userId}@test.local`,
      emailConfirmedAt: now,
      lastSignInAt: now,
      createdAt: now,
      bannedUntil: null,
      password: "clave-vieja-1",
      fullName: null,
    });
    const mem = await membershipOf(T, kine.userId);
    const r = await platformSendMemberPasswordReset({ tenantId: T.tenantId, membershipId: mem.id });
    if (!r.ok) throw new Error(r.error);
    expect(r.data).toEqual({ emailSent: true, transport: "resend", emailStatus: "sent", emailReason: null });
    expect(JSON.stringify(r)).not.toMatch(/https?:\/\//);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].kind).toBe("admin_password_reset");
    const { global } = await expectPlatformAudit("platform.membership.password_reset.send", mem.id);
    expect(JSON.stringify(global.payload)).not.toMatch(/https?:\/\//);
  });

  it("consultorio inexistente → error, sin escribir", async () => {
    const r = await platformInviteTeamMember({ tenantId: "no-existe", email: `n-${uniqueSuffix()}@test.local`, firstName: "N", lastName: "E" });
    expect(r.ok).toBe(false);
    expect(mail.sent).toHaveLength(0);
  });

  /**
   * CF6a · RM-S · «Restaurar miembro» en Plataforma (`wip-20/cf6-design-a.md` §A.5, C-RM1..C-RM4; D-CF6-A22 gate
   * `team.manage`, A23 sin delegaciones ni «Co-titular»). Hasta CF6 el superadmin archivaba («Quitar») pero no podía
   * restaurar: la persona volvía solo si el consultorio la restauraba en Configuración o si se la reinvitaba. Corre
   * contra su propio consultorio `R` (los cupos se tocan con Libre + `maxUsersOverride` y no se mezclan con las
   * invitaciones que dejan los casos de arriba en `T`). [CF6-RM-S9] (autor de ejercicios recupera `canEdit`) lo escribió
   * el integrador de W2, con el código de EJP (C-EJP3/C-EJP5) ya en el árbol.
   */
  describe("[CF6-RM-S] restaurar un miembro archivado desde /plataforma", () => {
    let R: EphemeralTenant;

    beforeAll(async () => {
      R = await createEphemeralTenant(db, { plan: "PRO", saasPlan: "CLINICA" });
    });
    afterAll(async () => {
      await R?.cleanup();
    });

    const memberOf = (userId: string) =>
      db.membership.findUniqueOrThrow({ where: { userId_tenantId: { userId, tenantId: R.tenantId } } });

    /**
     * Archivada como la deja `archiveMemberInTx` (por SQL del owner), con delegaciones y «Co-titular» prendidos para
     * probar que restaurar NO los devuelve (A23). Archivó el superadmin: su nombre es el «por …» del listado.
     */
    async function archived(role: "PRACTITIONER" | "ASSISTANT" = "PRACTITIONER") {
      const p = await addPractitioner(db, R, role);
      const at = new Date(Date.now() - 60_000);
      await db.membership.update({
        where: { userId_tenantId: { userId: p.userId, tenantId: R.tenantId } },
        data: {
          clinical: role === "PRACTITIONER",
          grantSettings: true,
          grantBilling: role === "PRACTITIONER",
          grantCoOwner: role === "PRACTITIONER",
          disabledAt: at,
          disabledById: superadminId,
          disabledReason: "MANUAL",
          archivedAt: at,
          archivedByUserId: superadminId,
        },
      });
      const m = await memberOf(p.userId);
      return { ...p, membershipId: m.id, archivedAt: m.archivedAt!, email: `${p.userId}@test.local` };
    }

    /** Cupo justo: Libre con `maxUsersOverride` = lo que ya ocupa (miembros activos + invitaciones vigentes) + `extra`. */
    async function fillSeats(extra = 0) {
      const live = await db.membership.count({ where: { tenantId: R.tenantId, disabledAt: null } });
      const inv = await db.invitation.count({
        where: { tenantId: R.tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      });
      await db.tenant.update({ where: { id: R.tenantId }, data: { saasPlan: "LIBRE", maxUsersOverride: live + inv + extra } });
    }
    async function unfillSeats() {
      await db.tenant.update({ where: { id: R.tenantId }, data: { saasPlan: "CLINICA", maxUsersOverride: null } });
    }

    const restore = (a: { membershipId: string; archivedAt: Date }, o: { expectedArchivedAt?: string } = {}) =>
      platformRestoreMember({
        tenantId: R.tenantId,
        membershipId: a.membershipId,
        expectedArchivedAt: o.expectedArchivedAt ?? a.archivedAt.toISOString(),
      });

    async function archivedRow(membershipId: string) {
      const team = await getTenantTeamForPlatform(R.tenantId);
      return team!.archived?.find((x) => x.membershipId === membershipId);
    }

    it("[CF6-RM-S1] restaurar: vuelve habilitada con su rol, deja el audit de Plataforma (sin emails) y revalida", async () => {
      const a = await archived();
      expect(await archivedRow(a.membershipId)).toMatchObject({ canRestore: true, blockedReason: null, role: "PRACTITIONER" });
      revalidateTagSpy.mockClear();

      expect(await restore(a)).toEqual({ ok: true, data: undefined });

      const m = await memberOf(a.userId);
      expect(m).toMatchObject({
        role: "PRACTITIONER",
        archivedAt: null,
        archivedByUserId: null,
        disabledAt: null,
        disabledById: null,
        disabledReason: null,
      });
      const { local, global } = await (async () => {
        const l = await db.auditEvent.findFirst({
          where: { tenantId: R.tenantId, action: "platform.membership.restore", entityId: a.membershipId },
        });
        const g = await db.platformAuditEvent.findFirst({
          where: { tenantId: R.tenantId, action: "platform.membership.restore", entityId: a.membershipId },
        });
        return { local: l, global: g };
      })();
      expect(local?.actorId).toBe(superadminId);
      expect(global?.actorId).toBe(superadminId);
      // C-RM3: `{ via, userId, practitionerId? }`, más la referencia `platform` (`actorHomeTenantId`, y en la fila del
      // consultorio `platformEventId`) que agrega `auditPlatformInTx` a todo lo del superadmin. Ninguna otra clave.
      for (const p of [local!.payload, global!.payload] as Record<string, unknown>[]) {
        expect(p).toMatchObject({ via: "platform", userId: a.userId, practitionerId: a.practitionerId });
        expect(Object.keys(p).sort()).toEqual(["platform", "practitionerId", "userId", "via"]);
      }
      for (const p of [local!.payload, global!.payload]) expect(JSON.stringify(p)).not.toMatch(/@|Kine /);
      // Ninguna fila «del consultorio» (`membership.restore`) a nombre del superadmin: es una acción de plataforma.
      expect(await db.auditEvent.count({ where: { tenantId: R.tenantId, action: "membership.restore", entityId: a.membershipId } })).toBe(0);
      // C-RM2: agenda (selector de profesionales) y directorio, como reactivar desde Configuración.
      expect(revalidateTagSpy).toHaveBeenCalledWith(tags.practitioners(R.tenantId));
      expect(revalidateTagSpy).toHaveBeenCalledWith(tags.directory());
      // Sale de Archivados y vuelve a estar en el equipo.
      const team = await getTenantTeamForPlatform(R.tenantId);
      expect(team!.archived?.some((x) => x.membershipId === a.membershipId)).toBe(false);
      expect(team!.members.some((x) => x.membershipId === a.membershipId)).toBe(true);
      // Restaurar dos veces: ya no está archivada.
      const again = await restore(a);
      expect(again.ok).toBe(false);
    });

    it("[CF6-RM-S2] cuenta deshabilitada en la plataforma → copy de Plataforma, en el listado y en la action; nada cambia", async () => {
      const a = await archived("ASSISTANT");
      await db.userProfile.update({ where: { id: a.userId }, data: { disabledAt: new Date() } });
      const copy = "Su cuenta está deshabilitada en la plataforma. Habilitala en Usuarios y volvé a intentar.";
      expect(await archivedRow(a.membershipId)).toMatchObject({ canRestore: false, blockedReason: copy });
      const before = await memberOf(a.userId);
      expect(await restore(a)).toEqual({ ok: false, error: copy });
      expect(await memberOf(a.userId)).toEqual(before);
    });

    it("[CF6-RM-S3] cupo lleno de su tipo → el copy del cupo (el de Plataforma), en el listado y en la action; nada cambia", async () => {
      const a = await archived();
      await fillSeats();
      try {
        const row = await archivedRow(a.membershipId);
        expect(row?.canRestore).toBe(false);
        expect(row?.pendingInvitation).toBe(false);
        expect(row?.blockedReason).toMatch(/^El plan del consultorio tiene .* Cambiá el plan o el cupo a medida/);
        const before = await memberOf(a.userId);
        const r = await restore(a);
        expect(r).toEqual({ ok: false, error: row!.blockedReason });
        expect(await memberOf(a.userId)).toEqual(before);
      } finally {
        await unfillSeats();
      }
    });

    it("[CF6-RM-S4] su invitación pendiente no cuenta doble (el espejo coincide) y se anula al restaurar", async () => {
      const a = await archived();
      const inv = await db.invitation.create({
        data: {
          tenantId: R.tenantId,
          email: a.email,
          firstName: "Vuelve",
          lastName: "Invitada",
          role: "PRACTITIONER",
          token: `rm-${uniqueSuffix()}`,
          invitedById: R.userId,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      // El cupo queda justo CONTANDO su invitación: sin ella habría lugar para una persona.
      await fillSeats();
      try {
        expect(await archivedRow(a.membershipId)).toMatchObject({ canRestore: true, blockedReason: null, pendingInvitation: true });
        expect(await restore(a)).toEqual({ ok: true, data: undefined });
        const row = await db.invitation.findUniqueOrThrow({ where: { id: inv.id } });
        expect(row.revokedAt).toBeInstanceOf(Date);
        expect(row.revokedById).toBe(superadminId);
        expect((await memberOf(a.userId)).archivedAt).toBeNull();
      } finally {
        await unfillSeats();
      }
    });

    it("[CF6-RM-S5] CAS: con un `expectedArchivedAt` que no es el de la fila → «cambió mientras mirabas», sin tocar nada", async () => {
      const a = await archived();
      const before = await memberOf(a.userId);
      const stale = new Date(a.archivedAt.getTime() - 5_000).toISOString();
      const r = await restore(a, { expectedArchivedAt: stale });
      expect(r).toEqual({ ok: false, error: expect.stringContaining("cambió mientras mirabas") });
      expect(await memberOf(a.userId)).toEqual(before);
      // zod `.strict()`: sin `expectedArchivedAt`, con uno que no es fecha o con claves de más → inválido.
      expect((await platformRestoreMember({ tenantId: R.tenantId, membershipId: a.membershipId })).ok).toBe(false);
      expect((await restore(a, { expectedArchivedAt: "ayer" })).ok).toBe(false);
      expect(
        (
          await platformRestoreMember({
            tenantId: R.tenantId,
            membershipId: a.membershipId,
            expectedArchivedAt: a.archivedAt.toISOString(),
            role: "OWNER",
          })
        ).ok
      ).toBe(false);
      // Otro consultorio en el input: no la encuentra (`tenantId` explícito en el where).
      expect((await platformRestoreMember({ tenantId: O.tenantId, membershipId: a.membershipId, expectedArchivedAt: a.archivedAt.toISOString() })).ok).toBe(false);
      expect(await memberOf(a.userId)).toEqual(before);
    });

    it("[CF6-RM-S6] un OWNER de consultorio (o quien no es superadmin) recibe Forbidden, sin escribir", async () => {
      const a = await archived();
      const before = await memberOf(a.userId);
      for (const who of [O.userId, R.userId]) {
        asUser(who);
        await expect(restore(a)).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect(await memberOf(a.userId)).toEqual(before);
    });

    it("[CF6-RM-S7] `archived` con lista cerrada de claves, el «por …» y sin PHI ni tokens", async () => {
      await addPatient(db, R, { ...PHI, email: `phi-r-${uniqueSuffix()}@test.local` });
      const a = await archived("ASSISTANT");
      const team = await getTenantTeamForPlatform(R.tenantId);
      expect(team!.archived?.length).toBeGreaterThan(0);
      for (const row of team!.archived ?? []) {
        expect(Object.keys(row).sort()).toEqual(
          [
            "archivedAt",
            "archivedByName",
            "blockedReason",
            "canRestore",
            "clinical",
            "email",
            "fullName",
            "membershipId",
            "pendingInvitation",
            "role",
            "userId",
          ].sort()
        );
      }
      expect(team!.archived!.find((x) => x.membershipId === a.membershipId)).toEqual({
        membershipId: a.membershipId,
        userId: a.userId,
        fullName: expect.stringMatching(/^Kine /),
        email: a.email,
        role: "ASSISTANT",
        clinical: false,
        archivedAt: a.archivedAt,
        archivedByName: "Súper Admin Nombre",
        canRestore: true,
        blockedReason: null,
        pendingInvitation: false,
      });
      // El filtro de miembros (`archivedAt: null`) sigue: la archivada no está en el equipo.
      expect(team!.members.some((m) => m.membershipId === a.membershipId)).toBe(false);
      const json = JSON.stringify(team);
      for (const v of Object.values(PHI)) expect(json).not.toContain(v);
      expect(json).not.toMatch(/\/invite\//);
    });

    it("[CF6-RM-S8] vuelve sin delegaciones ni «Co-titular» (A23), con su agenda", async () => {
      const a = await archived();
      const before = await memberOf(a.userId);
      expect(before).toMatchObject({ grantSettings: true, grantBilling: true, grantCoOwner: true });
      expect(await restore(a)).toEqual({ ok: true, data: undefined });
      expect(await memberOf(a.userId)).toMatchObject({
        role: "PRACTITIONER",
        clinical: true,
        grantSettings: false,
        grantBilling: false,
        grantCoOwner: false,
        disabledAt: null,
      });
      const team = await getTenantTeamForPlatform(R.tenantId);
      expect(team!.members.find((m) => m.membershipId === a.membershipId)).toMatchObject({ hasAgenda: true, grantCoOwner: false });
    });

    /**
     * [CF6-RM-U5] W1-REV-5 (RM-S-H4): un choque de la base adentro de la tx de restaurar (23514 de una CHECK de M34, o un
     * 23505/P2002) sale con el MISMO copy que `restoreArchivedFor` del lado del consultorio (`mapRestoreConflict(e,
     * "membership")`), no como un 500; cualquier otro error se re-tira (no se disfraza de choque). El choque se provoca
     * de verdad: un trigger BEFORE UPDATE sobre la fila de ESTA prueba (WHEN NEW.id = …, así no toca a otras suites que
     * corren en paralelo) levanta el SQLSTATE real; la tx hace rollback y la fila queda archivada. Molde: imp-commit.
     */
    it("[CF6-RM-U5] un choque de la base al restaurar sale con el copy de Archivados (23514 / 23505); otro error se re-tira", async () => {
      const a = await archived("ASSISTANT");
      const fn = `rmu5_${uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase()}`.slice(0, 40);
      const probe = async (body: string, run: () => Promise<void>) => {
        await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} END $$`);
        await db.$executeRawUnsafe(
          `CREATE TRIGGER ${fn} BEFORE UPDATE ON "Membership" FOR EACH ROW WHEN (NEW."id" = '${a.membershipId}') EXECUTE FUNCTION ${fn}()`
        );
        try {
          await run();
        } finally {
          await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON "Membership"`);
          await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
        }
      };
      const before = await memberOf(a.userId);

      await probe(
        `RAISE EXCEPTION 'new row for relation "Membership" violates check constraint "Membership_archived_check"' USING ERRCODE = 'check_violation';`,
        async () => {
          expect(await restore(a)).toEqual({ ok: false, error: ARCHIVE_COPY.membershipRestoreFirst });
        }
      );
      expect(await memberOf(a.userId)).toEqual(before);

      await probe(`RAISE EXCEPTION 'duplicate key value violates unique constraint' USING ERRCODE = 'unique_violation';`, async () => {
        expect(await restore(a)).toEqual({ ok: false, error: ARCHIVE_COPY.conflictGeneric });
      });
      expect(await memberOf(a.userId)).toEqual(before);

      await probe(`RAISE EXCEPTION 'rmu5 boom';`, async () => {
        await expect(restore(a)).rejects.toThrow(/rmu5 boom/);
      });
      expect(await memberOf(a.userId)).toEqual(before);

      // Sin el trigger, la misma fila se restaura (la tx de arriba no dejó nada a medias).
      expect(await restore(a)).toEqual({ ok: true, data: undefined });
    });

    /**
     * [CF6-RM-S9] §A.8 (C-EJP3 + C-RM2): la autoría no se reasigna nunca (`createdById` intacto), así que un autor
     * archivado y restaurado desde Plataforma vuelve a administrar lo suyo SIN que nadie toque el ejercicio: `manages`
     * vuelve a true por la membresía. Mientras estuvo afuera lo administraba el Titular («del consultorio», D-CF6-A12);
     * al volver, el Titular queda otra vez en solo lectura sobre lo de esa persona (`notAuthor`). Símbolos reales de
     * `lib/exercises.ts` (`getExercise` / `updateOwnExercise`) con el `getActor()` real; fixtures por el owner.
     */
    it("[CF6-RM-S9] un autor de ejercicios restaurado desde Plataforma recupera `canEdit` sobre lo suyo; el Titular vuelve a solo lectura", async () => {
      const a = await archived();
      const mk = (audience: "TENANT" | "AUTHOR") =>
        db.exercise.create({
          data: {
            slug: `rm-s9-${uniqueSuffix()}`,
            name: `RM-S9 ${audience} ${uniqueSuffix()}`,
            tenantId: R.tenantId,
            createdById: a.userId,
            audience,
          },
        });
      const pub = await mk("TENANT");
      const priv = await mk("AUTHOR");

      // Afuera: lo administra el Titular (canEdit, sin motivo de solo lectura), también su «Solo yo».
      asUser(R.userId);
      for (const ex of [pub, priv]) {
        expect(await getExercise(ex.slug), ex.audience).toMatchObject({ canEdit: true, readOnlyReason: null, isMine: false });
      }

      asUser(superadminId);
      expect(await restore(a)).toEqual({ ok: true, data: undefined });

      // Vuelve: el autor recupera la edición de los dos (sin que el ejercicio cambie) y la usa de verdad.
      asUser(a.userId);
      for (const ex of [pub, priv]) {
        expect(await getExercise(ex.slug), ex.audience).toMatchObject({
          canEdit: true,
          readOnlyReason: null,
          isMine: true,
          audience: ex.audience,
        });
      }
      const d = (await getExercise(pub.slug))!;
      expect(await updateOwnExercise({ id: pub.id, expectedUpdatedAt: d.version, cues: "De vuelta" })).toMatchObject({ ok: true });
      expect(await db.exercise.findUniqueOrThrow({ where: { id: pub.id }, select: { cues: true, createdById: true } })).toEqual({
        cues: "De vuelta",
        createdById: a.userId,
      });

      // Y el Titular vuelve a solo lectura sobre lo de esa persona (el autor administra otra vez).
      asUser(R.userId);
      for (const ex of [pub, priv]) {
        expect(await getExercise(ex.slug), ex.audience).toMatchObject({
          canEdit: false,
          readOnlyReason: EXERCISE_AUDIENCE_COPY.notAuthor,
        });
      }
      const d2 = (await getExercise(pub.slug))!;
      expect(await updateOwnExercise({ id: pub.id, expectedUpdatedAt: d2.version, cues: "Titular" })).toEqual({
        ok: false,
        error: EXERCISE_AUDIENCE_COPY.notAuthor,
      });
      expect((await db.exercise.findUniqueOrThrow({ where: { id: pub.id } })).cues).toBe("De vuelta");
    });
  });
});

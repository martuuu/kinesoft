/**
 * [CF6-PORT1..3] · CF6c SUP-PORT (W2b) · C-SUP2 rama `PORTAL_SESSION`: «Eliminar mi cuenta» + «Además quiero que supriman
 * mis datos» desde el portal (`requestAccountErasure`, `lib/portal-erasure.ts`). Contrato literal
 * (`wip-20/cf6-design-sup-leg.md` §C.3, con P0C-7 / P0C-10 c / P0C-14):
 *
 *   «`requestAccountErasure` (portal) usa el `userId` de `getPortalUser()`. En una tx crea el hilo LEAD con origen PRIVACY
 *   (`createdById = U`, `leadEmail` = email de la cuenta) y el pedido `CONFIRMED`; después archiva la cuenta como
 *   "Eliminar mi cuenta". Al confirmar se escribe `UserSecurityEvent` `privacy.erasure.confirmed { via, requestId }`.»
 *
 *   [CF6-PORT1] el camino feliz: hilo LEAD/PRIVACY (asunto de P0C-14, `leadEmail` = `UserProfile.email` y NO el de la
 *               sesión), pedido CONFIRMED por PORTAL_SESSION con `openedByUserId` NULL, el evento de seguridad, la cuenta
 *               archivada como `portal_self` (ficha desvinculada, ban, mail «Diste de baja»), la sesión revocada en todos
 *               los dispositivos y CERO `PlatformAuditEvent` de la cuenta (P0C-10 c). El mensaje del hilo no lleva PHI.
 *   [CF6-PORT2] sin duplicar: con un pedido vivo de la cuenta (el del ticket de Plataforma) no crea otro; si estaba OPEN o
 *               AWAITING lo pasa a CONFIRMED / PORTAL_SESSION (INT-W2, W2-REV-1), si ya estaba CONFIRMED no lo toca, y la
 *               baja de la cuenta se hace igual; dos envíos simultáneos dejan UN pedido, UN hilo y UN evento.
 *   [CF6-PORT3] rechazos sin escribir nada: sin sesión, cuenta del equipo (Membership), superadmin, cuenta con un
 *               `Practitioner` sin membresía (C-SUP1 c) y un input con claves de más (zod `.strict()`).
 *
 * La action REAL contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Solo se mockea la sesión (la
 * cookie: `@/lib/supabase/server`, como `arc-port`), y se reemplazan Auth (GotrueFake) y el transporte de mail. Limpieza
 * con `tests/helpers/erasure-cleanup.ts` (P0C-7) vía `cleanupErasureFixture`.
 *
 * Nació `it.fails` (el módulo no existía: «PENDIENTE: …»); SUP-PORT lo dio vuelta en la misma sesión.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";

// La baja lee el `access_token` de la sesión para revocar todos los dispositivos (BC4 ZA-5). Sin token, `getSession` tira
// y la action sigue sin revocar (como el mock global de integration-setup).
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

import type { PrismaClient } from "@prisma/client";
import type { ActionResult } from "@/lib/validation";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { ERASURE_THREAD_SUBJECT } from "@/lib/patient-erasure-types";
import { PORTAL_ACCOUNT_COPY } from "@/lib/patient-user-profile-types";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { addLinkedPatient, addPortalAccount, cleanupErasureFixture } from "@/tests/helpers/erasure-fixture";

const RUN = process.env.INTEGRATION === "1";
const INBOX = "soporte-sup-port@test.local";

type ErasureOk = { status: "archived"; erasure: "requested" | "already" };
type RequestAccountErasure = (input: unknown) => Promise<ActionResult<ErasureOk>>;

/** El símbolo bajo test se carga en cada llamada: si el módulo no existe, la falla es «PENDIENTE» (la razón correcta). */
async function requestAccountErasure(input: unknown): Promise<ActionResult<ErasureOk>> {
  let mod: Record<string, unknown>;
  try {
    mod = (await import(/* @vite-ignore */ "@/lib/portal-erasure")) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: lib/portal-erasure.ts no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
  const f = mod.requestAccountErasure;
  if (typeof f !== "function") throw new Error("PENDIENTE: lib/portal-erasure.ts todavía no exporta requestAccountErasure");
  return (f as RequestAccountErasure)(input);
}

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[CF6-PORT] supresión pedida desde la sesión del portal (C-SUP2 PORTAL_SESSION)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let gotrue: GotrueFake;
  let prevInbox: string | undefined;
  const users: string[] = [];
  const threads: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
  });

  afterAll(async () => {
    if (!db) return;
    // Pedidos e hilos (réplica, por ids) → el consultorio → lo que quede de las cuentas. Los PlatformAuditEvent no hacen
    // falta: este camino no escribe ninguno (lo afirma [CF6-PORT1]).
    await cleanupErasureFixture(db, { userIds: users, threadIds: threads, tenants: A ? [A] : [] });
    await db.$disconnect();
  });

  beforeEach(() => {
    gotrue = new GotrueFake();
    __setAuthAdminForTests(gotrue);
    mail.sent.length = 0;
    __setEmailTransportForTests(mail.transport);
    prevInbox = process.env.PLATFORM_INBOX_EMAIL;
    process.env.PLATFORM_INBOX_EMAIL = INBOX;
  });

  afterEach(() => {
    __setAuthAdminForTests(null);
    __setEmailTransportForTests(null);
    if (prevInbox === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
    else process.env.PLATFORM_INBOX_EMAIL = prevInbox;
    sb.token = null;
    asAnonymous();
  });

  // ── fixtures (owner) ──────────────────────────────────────────────────────────────────────────────────────────────

  /** Cuenta del portal con una ficha vinculada en A. El email de la CUENTA (`<centinela>@test.local`) no es el de la
   * sesión de prueba (`<userId>@test.local`, `asUser`): así se ve de dónde sale `leadEmail`. */
  async function account(): Promise<{ userId: string; email: string; sentinel: string; patientId: string }> {
    const acc = await addPortalAccount(db);
    users.push(acc.userId);
    const patientId = await addLinkedPatient(db, A, { userId: acc.userId, sentinel: acc.sentinel });
    return { ...acc, patientId };
  }

  async function requestsOf(userId: string) {
    return db.patientErasureRequest.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  }
  async function threadsOf(userId: string) {
    return db.supportThread.findMany({ where: { createdById: userId }, include: { messages: true } });
  }
  async function securityEvents(userId: string, kind: string) {
    return db.userSecurityEvent.findMany({ where: { userId, kind } });
  }
  async function platformAudits(userId: string): Promise<number> {
    return db.platformAuditEvent.count({ where: { OR: [{ actorId: userId }, { targetUserId: userId }] } });
  }
  async function nothingWritten(userId: string): Promise<void> {
    expect(await requestsOf(userId)).toEqual([]);
    expect(await threadsOf(userId)).toEqual([]);
    expect(await securityEvents(userId, "privacy.erasure.confirmed")).toEqual([]);
    expect(await securityEvents(userId, "portal.account.archive")).toEqual([]);
    expect(await platformAudits(userId)).toBe(0);
    const u = await db.userProfile.findUniqueOrThrow({ where: { id: userId }, select: { archivedAt: true, disabledAt: true } });
    expect(u).toEqual({ archivedAt: null, disabledAt: null });
    expect(mail.sent).toEqual([]);
    expect(gotrue.calls).toEqual([]);
  }

  // ── [CF6-PORT1] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PORT1] crea el hilo LEAD/PRIVACY y el pedido CONFIRMED por la sesión, registra el evento y archiva la cuenta (sin PlatformAuditEvent)", async () => {
    const acc = await account();
    asUser(acc.userId);
    sb.token = `jwt-${acc.userId}`;
    const r = await requestAccountErasure({ confirm: true, message: null });
    expect(r).toEqual({ ok: true, data: { status: "archived", erasure: "requested" } });

    // El pedido: CONFIRMED por la sesión, sin superadmin, sin token ni envíos (M39 `_identity_check` / `_token_check`).
    const reqs = await requestsOf(acc.userId);
    expect(reqs).toHaveLength(1);
    const req = reqs[0]!;
    threads.push(req.threadId);
    expect(req).toMatchObject({
      status: "CONFIRMED",
      identityVia: "PORTAL_SESSION",
      openedByUserId: null,
      confirmTokenHash: null,
      confirmSends: 0,
      confirmAttempts: 0,
      executedAt: null,
      closedAt: null,
    });
    expect(req.confirmedAt).toBeInstanceOf(Date);

    // El hilo: SIEMPRE LEAD (P0C-7), origen PRIVACY, de la cuenta, con el email de la CUENTA (no el de la sesión).
    const ths = await threadsOf(acc.userId);
    expect(ths).toHaveLength(1);
    const th = ths[0]!;
    expect(th.id).toBe(req.threadId);
    expect(th).toMatchObject({
      kind: "LEAD",
      tenantId: null,
      source: "PRIVACY",
      status: "OPEN",
      createdById: acc.userId,
      leadEmail: acc.email,
      subject: ERASURE_THREAD_SUBJECT,
      leadPhone: null,
      leadClinicName: null,
    });
    expect(th.leadEmail).not.toBe(`${acc.userId}@test.local`);
    expect(th.leadName?.length ?? 0).toBeGreaterThan(0);
    // Un solo mensaje del titular, texto fijo: ni el centinela (nombre, DNI, teléfono) ni el email.
    expect(th.messages).toHaveLength(1);
    expect(th.messages[0]).toMatchObject({ authorKind: "LEAD", authorUserId: null, tenantId: null });
    expect(th.messages[0]!.body.toLowerCase()).not.toContain(acc.sentinel);
    expect(th.messages[0]!.body).not.toContain("@");

    // UserSecurityEvent literal de C-SUP2.
    const confirmed = await securityEvents(acc.userId, "privacy.erasure.confirmed");
    expect(confirmed.map((e) => e.payload)).toEqual([{ via: "PORTAL_SESSION", requestId: req.id }]);

    // P0C-10 (c): NINGÚN PlatformAuditEvent con el paciente como actor (ni sobre la cuenta: este camino no audita en
    // Plataforma; el archivado `portal_self` tampoco).
    expect(await platformAudits(acc.userId)).toBe(0);

    // Después: «Eliminar mi cuenta» de BC4 tal cual (portal_self), ficha desvinculada con rastro, ban y mail de baja.
    const u = await db.userProfile.findUniqueOrThrow({ where: { id: acc.userId } });
    expect(u.archivedReason).toBe("portal_self");
    expect(u.disabledReason).toBe("portal_account_archived");
    const p = await db.patient.findUniqueOrThrow({ where: { id: acc.patientId } });
    expect(p.userId).toBeNull();
    expect(p.portalUnlinkedUserId).toBe(acc.userId);
    expect((await securityEvents(acc.userId, "portal.account.archive")).map((e) => e.payload)).toEqual([
      { via: "portal_self", unlinked: 1, devices: 1 },
    ]);
    expect(gotrue.calls.some((c) => c.method === "updateUserById" && c.args[0] === acc.userId)).toBe(true);
    // Sesiones de todos los dispositivos revocadas con el token de ESTA sesión (BC4 ZA-5).
    expect(gotrue.calls.filter((c) => c.method === "signOut")).toEqual([{ method: "signOut", args: [`jwt-${acc.userId}`, "global"] }]);

    // Mails: la baja a la casilla de la CUENTA y el aviso a la bandeja de Plataforma (por el hilo, sin el mensaje).
    expect(mail.sent.map((m) => [m.kind, m.to]).sort()).toEqual(
      [
        ["lead_received", INBOX],
        ["portal_account_archived", acc.email],
      ].sort()
    );
    const inbox = mail.sent.find((m) => m.kind === "lead_received")!;
    expect(inbox).toMatchObject({ tenantId: null, entity: "SupportThread", entityId: th.id });

    // Con la cuenta archivada, un segundo envío no escribe nada. [CF6-INT3-PORT]: responde «already» (el pedido ya está
    // hecho), igual que el envío que pierde un doble clic: el server no distingue «después» de «al mismo tiempo». En prod
    // la sesión real ya se revocó con la baja (BC4 ZA-5), así que este caso solo aparece en la carrera.
    mail.sent.length = 0;
    const again = await requestAccountErasure({ confirm: true, message: null });
    expect(again).toEqual({ ok: true, data: { status: "archived", erasure: "already" } });
    expect(await requestsOf(acc.userId)).toHaveLength(1);
    expect(await threadsOf(acc.userId)).toHaveLength(1);
    expect(mail.sent).toEqual([]);
  });

  // ── [CF6-PORT2] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PORT2] sin duplicar: un pedido OPEN/AWAITING de Plataforma pasa a CONFIRMED por la sesión, uno CONFIRMED no se toca; dos envíos simultáneos dejan uno solo", async () => {
    // (a) Pedido vivo de la cuenta abierto por Plataforma (ticket de /contacto vinculado, todavía OPEN). INT-W2 (W2-REV-1,
    // refuerza SUP-PORT-D1): la sesión prueba la identidad, así que el pedido pasa a CONFIRMED / PORTAL_SESSION en la misma
    // tx (CAS) en vez de quedar OPEN con la cuenta ya archivada (Plataforma tendría que mandar el link a una cuenta dada
    // de baja). La identidad del pedido (hilo, `openedByUserId`) no cambia: el guard de M39 la congela.
    const acc = await account();
    const t = await db.supportThread.create({
      data: {
        kind: "LEAD",
        tenantId: null,
        subject: "Privacidad · Consulta de Titular",
        status: "OPEN",
        leadName: "Titular",
        leadEmail: acc.email,
        source: "PRIVACY",
      },
      select: { id: true },
    });
    threads.push(t.id);
    const superId = `test-user-sup-admin-${uniqueSuffix()}`;
    const live = await db.patientErasureRequest.create({
      data: { threadId: t.id, userId: acc.userId, status: "OPEN", openedByUserId: superId },
    });
    asUser(acc.userId);
    const r = await requestAccountErasure({ confirm: true });
    expect(r).toEqual({ ok: true, data: { status: "archived", erasure: "already" } });
    const reqs = await requestsOf(acc.userId);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({
      id: live.id,
      threadId: t.id,
      status: "CONFIRMED",
      identityVia: "PORTAL_SESSION",
      openedByUserId: superId,
      confirmTokenHash: null,
    });
    expect(reqs[0]!.confirmedAt).toBeInstanceOf(Date);
    expect(await threadsOf(acc.userId)).toEqual([]); // ningún hilo nuevo de la cuenta
    expect((await securityEvents(acc.userId, "privacy.erasure.confirmed")).map((e) => e.payload)).toEqual([
      { via: "PORTAL_SESSION", requestId: live.id },
    ]);
    expect(mail.sent.some((m) => m.kind === "lead_received")).toBe(false);
    // La baja de la cuenta se hace igual (es lo que la persona pidió en la hoja).
    expect((await db.userProfile.findUniqueOrThrow({ where: { id: acc.userId } })).archivedReason).toBe("portal_self");
    expect(await platformAudits(acc.userId)).toBe(0);

    // (a2) AWAITING (el link por mail ya salió): pasa a CONFIRMED y el token muere (M39 `_token_check`); el link viejo ya
    // no confirma nada porque el pedido dejó de estar AWAITING.
    const accW = await account();
    const tW = await db.supportThread.create({
      data: { kind: "LEAD", tenantId: null, subject: "Privacidad · Consulta", status: "OPEN", leadName: "Titular", leadEmail: accW.email, source: "PRIVACY" },
      select: { id: true },
    });
    threads.push(tW.id);
    const sentAt = new Date(Date.now() - 60_000);
    const awaiting = await db.patientErasureRequest.create({
      data: {
        threadId: tW.id,
        userId: accW.userId,
        status: "AWAITING",
        openedByUserId: superId,
        confirmTokenHash: "a".repeat(64),
        confirmSentAt: sentAt,
        confirmExpiresAt: new Date(sentAt.getTime() + 72 * 3600_000),
        confirmSends: 1,
      },
    });
    asUser(accW.userId);
    expect(await requestAccountErasure({ confirm: true })).toEqual({ ok: true, data: { status: "archived", erasure: "already" } });
    const rw = await requestsOf(accW.userId);
    expect(rw).toHaveLength(1);
    expect(rw[0]).toMatchObject({ id: awaiting.id, status: "CONFIRMED", identityVia: "PORTAL_SESSION", confirmTokenHash: null, confirmSends: 1 });
    expect((await securityEvents(accW.userId, "privacy.erasure.confirmed")).map((e) => e.payload)).toEqual([
      { via: "PORTAL_SESSION", requestId: awaiting.id },
    ]);

    // (a3) Ya CONFIRMED (por el link): no se toca (ni `identityVia` ni `confirmedAt`) y no se escribe otro evento.
    const accC = await account();
    const tC = await db.supportThread.create({
      data: { kind: "LEAD", tenantId: null, subject: "Privacidad · Consulta", status: "OPEN", leadName: "Titular", leadEmail: accC.email, source: "PRIVACY" },
      select: { id: true },
    });
    threads.push(tC.id);
    const confirmedAt = new Date(Date.now() - 3600_000);
    const conf = await db.patientErasureRequest.create({
      data: { threadId: tC.id, userId: accC.userId, status: "CONFIRMED", openedByUserId: superId, identityVia: "EMAIL_LINK", confirmedAt },
    });
    asUser(accC.userId);
    expect(await requestAccountErasure({ confirm: true })).toEqual({ ok: true, data: { status: "archived", erasure: "already" } });
    expect(await requestsOf(accC.userId)).toMatchObject([{ id: conf.id, status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmedAt }]);
    expect(await securityEvents(accC.userId, "privacy.erasure.confirmed")).toEqual([]);

    // (b) Doble envío simultáneo (doble clic / dos pestañas): el lock de la cuenta los ordena.
    const acc2 = await account();
    asUser(acc2.userId);
    mail.sent.length = 0;
    const [r1, r2] = await Promise.all([requestAccountErasure({ confirm: true }), requestAccountErasure({ confirm: true })]);
    for (const x of [r1, r2]) expect(x.ok).toBe(true);
    const kinds = [r1, r2].map((x) => (x.ok ? x.data.erasure : null)).sort();
    expect(kinds).toEqual(["already", "requested"]);
    const reqs2 = await requestsOf(acc2.userId);
    expect(reqs2).toHaveLength(1);
    threads.push(reqs2[0]!.threadId);
    expect(reqs2[0]!.status).toBe("CONFIRMED");
    expect(await threadsOf(acc2.userId)).toHaveLength(1);
    expect(await securityEvents(acc2.userId, "privacy.erasure.confirmed")).toHaveLength(1);
    expect(await securityEvents(acc2.userId, "portal.account.archive")).toHaveLength(1);
    expect(mail.sent.filter((m) => m.kind === "lead_received")).toHaveLength(1);
    expect(mail.sent.filter((m) => m.kind === "portal_account_archived")).toHaveLength(1);

    // (c) [CF6-INT3-PORT] El envío que llega DESPUÉS de que el otro archivó la cuenta (con la suite cargada pasaba a veces
    // dentro del Promise.all de (b): `getPortalUser` ya la ve `denied: "disabled"`): «already», no «Tu sesión venció», y sin
    // escribir nada (ni otro pedido, ni otro evento, ni otro mail).
    mail.sent.length = 0;
    expect(await requestAccountErasure({ confirm: true })).toEqual({ ok: true, data: { status: "archived", erasure: "already" } });
    expect(await requestsOf(acc2.userId)).toHaveLength(1);
    expect(await threadsOf(acc2.userId)).toHaveLength(1);
    expect(await securityEvents(acc2.userId, "privacy.erasure.confirmed")).toHaveLength(1);
    expect(mail.sent).toEqual([]);

    // (d) [CF6-INT3-PORT] Deshabilitada por Plataforma (sin archivar) con un pedido OPEN vivo: la sesión NO lo confirma.
    const accD = await account();
    const tD = await db.supportThread.create({
      data: { kind: "LEAD", tenantId: null, subject: "Privacidad · Consulta", status: "OPEN", leadName: "Titular", leadEmail: accD.email, source: "PRIVACY" },
      select: { id: true },
    });
    threads.push(tD.id);
    const openD = await db.patientErasureRequest.create({ data: { threadId: tD.id, userId: accD.userId, status: "OPEN", openedByUserId: superId } });
    await db.userProfile.update({ where: { id: accD.userId }, data: { disabledAt: new Date(), disabledReason: "platform" } });
    asUser(accD.userId);
    const rD = await requestAccountErasure({ confirm: true });
    expect(rD.ok).toBe(false);
    expect(await requestsOf(accD.userId)).toMatchObject([{ id: openD.id, status: "OPEN", identityVia: null, confirmedAt: null }]);
    expect(await securityEvents(accD.userId, "privacy.erasure.confirmed")).toEqual([]);
  });

  // ── [CF6-PORT3] ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PORT3] rechazos sin escribir: sin sesión, cuenta del equipo, superadmin, Practitioner sin membresía e input de más", async () => {
    // Sin sesión.
    const anon = await account();
    asAnonymous();
    const r0 = await requestAccountErasure({ confirm: true });
    expect(r0.ok).toBe(false);
    await nothingWritten(anon.userId);

    // Cuenta que también es del equipo (C-SUP1 b, D-ARC-15): rechazo con el copy de la hoja.
    const staff = await account();
    await db.membership.create({ data: { userId: staff.userId, tenantId: A.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
    asUser(staff.userId);
    expect(await requestAccountErasure({ confirm: true })).toEqual({ ok: false, error: PORTAL_ACCOUNT_COPY.staff });
    await nothingWritten(staff.userId);

    // Superadmin.
    const admin = await account();
    await db.userProfile.update({ where: { id: admin.userId }, data: { isPlatformAdmin: true } });
    asUser(admin.userId);
    expect(await requestAccountErasure({ confirm: true })).toEqual({ ok: false, error: PORTAL_ACCOUNT_COPY.staff });
    await nothingWritten(admin.userId);

    // C-SUP1 (c): un Practitioner sin Membership (el portal lo deja pasar como paciente; la supresión no).
    const pract = await account();
    await db.practitioner.create({ data: { tenantId: A.tenantId, userId: pract.userId } });
    asUser(pract.userId);
    expect(await requestAccountErasure({ confirm: true })).toEqual({ ok: false, error: PORTAL_ACCOUNT_COPY.staff });
    await nothingWritten(pract.userId);

    // zod `.strict()`: el `userId` nunca viene del cliente; sin la casilla tampoco.
    const plain = await account();
    asUser(plain.userId);
    const r1 = await requestAccountErasure({ confirm: true, userId: anon.userId });
    expect(r1.ok).toBe(false);
    const r2 = await requestAccountErasure({});
    expect(r2.ok).toBe(false);
    const r3 = await requestAccountErasure(null);
    expect(r3.ok).toBe(false);
    await nothingWritten(plain.userId);
    await nothingWritten(anon.userId);
  });
});

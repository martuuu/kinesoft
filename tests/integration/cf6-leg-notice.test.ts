/**
 * CF6c · LEG-NOTICE (W2b; §36 Anexo C §C.4, C-LEG3 / L4 / L5) · el aviso de 15 días de los legales nuevos.
 *
 * Símbolos REALES contra Postgres, en los 3 roles (app, owner y service):
 *  - `lib/platform-legal.ts` (la action "use server": barrera, zod y `LEGAL_NEXT` del repo);
 *  - `lib/legal-notice-internal.ts` (el núcleo que la action llama, con la versión anunciada POR PARÁMETRO: hoy
 *    `LEGAL_NEXT.status` es `draft` y la action se niega, que es lo correcto; no se toca `lib/legal.ts`);
 *  - `legNoticeCheck` de `scripts/lib/prod-precheck-core.ts` (`pre.LEG.notice`, la tercera capa de L5).
 * Solo se reemplazan la sesión de Supabase y `next/*` (integration-setup), el despacho del mail (`__setEmailTransportForTests`:
 * la validación del destinatario, el sink a `EmailLog` y el log siguen corriendo) y el step-up de la 2FA (la acción es
 * `high`; el corte del step-up se prueba en su suite).
 *
 * Contrato C-LEG3 (literal): «`sendLegalNoticeBatch`, clave `legal.notice`, high, 60 cada 10 min. Exige `status =
 * "announced"` y `version >= hoy(AR) + 15 días` en el primer envío. Destinatarios, una vez por persona: equipo (membresía
 * aceptada, sin suspender ni archivar, usuario habilitado, consultorio no dado de baja) y pacientes con cuenta
 * (`termsAcceptedAt` no nulo, cuenta habilitada, sin membresías). Por tanda de 40: reserva con `auditPlatformGlobalInTx`
 * `platform.legal.notice.sent` e `idempotencyKey`; con `inserted: false` se saltea. Después `sendEmail` con `kind:
 * "legal_update_notice"`, `entity: "LegalNotice"`, `entityId: "<versión>:<userId>"`. Devuelve `{ sent, failed, remaining }`.
 * Con `remaining = 0` escribe `platform.legal.notice.completed`. `retryLegalNoticeFailed` reenvía a los reservados sin
 * `EmailLog` en `sent`, con tope de 3. Plantilla sin PHI ni nombres de consultorios.»
 * INT-W3 (defaults reversibles de LEG-NOTICE-H2 / D3): el paciente es «sin membresías HABILITADAS» (`[CF6-LEG-N5]`) y el
 * `completed` exige además 0 fallidos pendientes de reintento (`[CF6-LEG-N4]`).
 *
 * La base es COMPARTIDA con las otras suites: el aviso le llega a toda cuenta habilitada del Docker. Por eso se afirma
 * sobre las cuentas de este archivo (las que tienen que estar y las que no) y sobre la unicidad, no sobre el total.
 * Cada caso usa SU versión (fechas que ninguna otra suite escribe) y la limpieza borra por versión, en modo réplica
 * (`PlatformAuditEvent` es solo inserción).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { retryLegalNoticeFailed, sendLegalNoticeBatch } from "@/lib/platform-legal";
import {
  LEGAL_NOTICE_BATCH,
  LEGAL_NOTICE_MAX_RETRIES,
  LEGAL_NOTICE_RETRY_AFTER_MIN,
  runLegalNoticeBatch,
  runLegalNoticeRetry,
  type LegalNoticeCoreResult,
} from "@/lib/legal-notice-internal";
import { LEGAL_NOTICE_SUBJECT_PREFIX, legalUpdateNoticeEmail } from "@/lib/email/templates-legal";
import { LEGAL_HISTORY, LEGAL_NEXT, LEGAL_NOTICE_MIN_DAYS, LEGAL_VERSION } from "@/lib/legal";
import { toARDateKey } from "@/lib/datetime-ar";
import { addDays } from "@/lib/availability/day";
import { legNoticeCheck } from "@/scripts/lib/prod-precheck-core";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { asUser } from "@/tests/helpers/actor";
import { inTx } from "@/tests/helpers/migration-sql";
import {
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

// La acción es `high`: sin `enforce`, `requirePlatformAdmin` pide el step-up de la 2FA por usuario. Este archivo prueba
// el aviso; el corte del step-up lo prueban tests/integration/platform-lifecycle.test.ts y las suites de 2FA.
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
/** Centinela: nombres de consultorios, de personas y datos del paciente que NUNCA pueden aparecer en un aviso. */
const PHI = "Zqxlegn";
const TODAY = toARDateKey(new Date());

/** Versiones de este archivo (la limpieza borra por estas). Ninguna otra suite escribe eventos de aviso. */
const V = {
  tabs: "2041-01-01",
  remaining: "2041-03-01",
  retry: "2041-04-01",
  recipients: "2041-05-01",
  phi: "2041-06-01",
  stale: "2041-07-01",
  d10: addDays(TODAY, 10),
  d14: addDays(TODAY, 14),
  d15: addDays(TODAY, LEGAL_NOTICE_MIN_DAYS),
  /** N8: una versión ya vigente (ayer en AR); el envío corre con `today` inyectado 15 días antes. */
  past: addDays(TODAY, -1) === LEGAL_HISTORY[0].version ? addDays(TODAY, -2) : addDays(TODAY, -1),
} as const;
const ALL_VERSIONS = Object.values(V);

const mail = {
  sent: [] as SendEmailInput[],
  failFor: new Set<string>(),
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    if (mail.failFor.has(i.to)) return { ok: false, transport: "resend", skipped: false, reason: "provider_error", status: 500 };
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

const announced = (version: string) => ({ version, status: "announced" as const });

describe.skipIf(!RUN)("[CF6-LEG-N] aviso de 15 días de los legales (C-LEG3)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant; // activo: el titular es equipo
  let B: EphemeralTenant; // activo: segundo consultorio de `multi`
  let C: EphemeralTenant; // dado de baja (CLOSED): su titular no recibe
  let S: string; // superadmin sin consultorio
  const actor = () => ({ userId: S, email: `${S}@test.local`, homeTenantId: null });
  /** Cuentas que tienen que recibir el aviso, con su audiencia. */
  const yes = new Map<string, "team" | "patient">();
  /** Cuentas que NO tienen que recibirlo, con el porqué (para el mensaje del expect). */
  const no = new Map<string, string>();
  const patientUsers: string[] = [];
  const bulk: string[] = [];
  const emailOf = (u: string) => `${u}@test.local`;

  async function cleanupNotices(): Promise<void> {
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent"
        WHERE (entity = 'LegalNotice' AND payload->>'version' = ANY(${ALL_VERSIONS}::text[]))
           OR "actorId" = ${S ?? "-"}`,
    ]);
    await db.$executeRaw`DELETE FROM "EmailLog"
      WHERE entity = 'LegalNotice' AND split_part("entityId", ':', 1) = ANY(${ALL_VERSIONS}::text[])`;
  }

  /** Paciente del portal SIN membresía (o con la que se le pase), con su perfil del portal. */
  async function portalUser(p: {
    terms: boolean;
    disabled?: boolean;
    archived?: boolean;
  }): Promise<string> {
    const id = `test-user-legn-pat-${uniqueSuffix()}`;
    const now = new Date();
    await db.userProfile.create({
      data: {
        id,
        email: emailOf(id),
        fullName: `${PHI} Paciente`,
        ...(p.disabled || p.archived ? { disabledAt: now } : {}),
        ...(p.archived ? { archivedAt: now, archivedReason: "portal_self" } : {}),
      },
    });
    await db.patientUserProfile.create({
      data: {
        userId: id,
        firstName: PHI,
        lastName: `${PHI}ez`,
        documentId: "30111222",
        phone: "+5491100000000",
        termsAcceptedAt: p.terms ? now : null,
        termsVersion: p.terms ? LEGAL_VERSION : null,
      },
    });
    patientUsers.push(id);
    return id;
  }

  beforeAll(async () => {
    db = ownerClient();
    S = `test-user-legn-sa-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: S, email: emailOf(S), fullName: `${PHI} Soporte`, isPlatformAdmin: true } });
    no.set(S, "superadmin sin membresía");
    await cleanupNotices();

    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    C = await createEphemeralTenant(db, { status: "CLOSED" });
    for (const t of [A, B, C]) {
      await db.tenant.update({ where: { id: t.tenantId }, data: { name: `${PHI} Consultorio ${t.slug}` } });
      await db.userProfile.update({ where: { id: t.userId }, data: { fullName: `${PHI} Titular` } });
    }
    yes.set(A.userId, "team");
    yes.set(B.userId, "team");
    no.set(C.userId, "su único consultorio está dado de baja");

    const invited = await addStaff(db, A, "ASSISTANT");
    await db.membership.update({ where: { id: invited.membershipId }, data: { acceptedAt: null } });
    no.set(invited.userId, "invitación sin aceptar");

    const suspended = await addStaff(db, A, "ASSISTANT");
    await db.membership.update({ where: { id: suspended.membershipId }, data: { disabledAt: new Date(), disabledReason: "MANUAL" } });
    no.set(suspended.userId, "membresía suspendida");

    const archived = await addStaff(db, A, "BILLING");
    await db.membership.update({
      where: { id: archived.membershipId },
      data: { disabledAt: new Date(), disabledReason: "MANUAL", archivedAt: new Date(), archivedByUserId: A.userId },
    });
    no.set(archived.userId, "membresía archivada");

    const disabledUser = await addStaff(db, A, "ASSISTANT");
    await db.userProfile.update({ where: { id: disabledUser.userId }, data: { disabledAt: new Date(), disabledReason: "test" } });
    no.set(disabledUser.userId, "usuario deshabilitado en Plataforma");

    const multi = await addStaff(db, A, "ADMIN");
    await db.membership.create({ data: { userId: multi.userId, tenantId: B.tenantId, role: "ASSISTANT", clinical: false, acceptedAt: new Date() } });
    yes.set(multi.userId, "team");

    // Pacientes del portal (sin membresías).
    yes.set(await portalUser({ terms: true }), "patient");
    no.set(await portalUser({ terms: false }), "paciente sin Términos aceptados");
    no.set(await portalUser({ terms: true, disabled: true }), "paciente con la cuenta deshabilitada");
    no.set(await portalUser({ terms: true, archived: true }), "paciente con la cuenta archivada");
    // Paciente que además es equipo: un solo aviso, el del equipo.
    const both = await portalUser({ terms: true });
    await db.membership.create({ data: { userId: both, tenantId: A.tenantId, role: "ASSISTANT", clinical: false, acceptedAt: new Date() } });
    yes.set(both, "team");
    // Paciente con una membresía suspendida: no es equipo habilitado. INT-W3 (LEG-NOTICE-H2, default reversible): recibe
    // el aviso de PACIENTE («sin membresías habilitadas»; el gate del portal igual le va a pedir la re-aceptación). Lo
    // mismo una invitación sin aceptar o una membresía archivada.
    const pausedStaff = await portalUser({ terms: true });
    await db.membership.create({
      data: { userId: pausedStaff, tenantId: A.tenantId, role: "ASSISTANT", clinical: false, acceptedAt: new Date(), disabledAt: new Date(), disabledReason: "MANUAL" },
    });
    yes.set(pausedStaff, "patient");
    const invitedPatient = await portalUser({ terms: true });
    await db.membership.create({ data: { userId: invitedPatient, tenantId: B.tenantId, role: "ASSISTANT", clinical: false, acceptedAt: null } });
    yes.set(invitedPatient, "patient");

    // Más de una tanda: 42 personas del equipo de A (deleteTenantDeep las borra con A).
    const s = uniqueSuffix();
    for (let i = 0; i < 42; i += 1) bulk.push(`test-user-legn-bulk-${s}-${String(i).padStart(2, "0")}`);
    await db.userProfile.createMany({ data: bulk.map((id) => ({ id, email: emailOf(id), fullName: `${PHI} Equipo` })) });
    await db.membership.createMany({
      data: bulk.map((userId) => ({ userId, tenantId: A.tenantId, role: "ASSISTANT" as const, clinical: false, acceptedAt: new Date() })),
    });
    for (const u of bulk) yes.set(u, "team");
  }, 120_000);

  afterAll(async () => {
    __setEmailTransportForTests(null);
    if (!db) return;
    await cleanupNotices();
    await A?.cleanup();
    await B?.cleanup();
    await C?.cleanup();
    await db.userProfile.deleteMany({ where: { id: { in: [...patientUsers, S] } } });
    await db.$disconnect();
  }, 120_000);

  beforeEach(() => {
    mail.sent.length = 0;
    mail.failFor.clear();
    __setEmailTransportForTests(mail.transport);
    __rateLimitInternals.reset();
    asUser(S);
  });
  afterEach(() => __setEmailTransportForTests(null));

  const run = (version: string, today?: string) =>
    runLegalNoticeBatch({ actor: actor(), next: announced(version), expectedVersion: version, today });
  const retry = (version: string) => runLegalNoticeRetry({ actor: actor(), next: announced(version), expectedVersion: version });

  function okData(r: LegalNoticeCoreResult) {
    if (!r.ok) throw new Error(`se esperaba ok y vino ${r.code}: ${r.error}`);
    return r.data;
  }

  /** Corre tandas hasta `remaining = 0`. */
  async function drain(version: string, today?: string) {
    const rounds: { sent: number; failed: number; remaining: number }[] = [];
    for (let i = 0; i < 50; i += 1) {
      const d = okData(await run(version, today));
      rounds.push(d);
      if (d.remaining === 0) return rounds;
    }
    throw new Error("el aviso no terminó en 50 tandas");
  }

  const mailsTo = (version: string, userId: string) => mail.sent.filter((m) => m.entityId === `${version}:${userId}`);

  async function reservations(version: string) {
    return db.platformAuditEvent.findMany({
      where: { action: "platform.legal.notice.sent", entity: "LegalNotice", payload: { path: ["version"], equals: version } },
      select: { targetUserId: true, idempotencyKey: true, entityId: true, actorId: true, payload: true, createdAt: true },
    });
  }
  async function completedEvents(version: string) {
    return db.platformAuditEvent.findMany({
      where: { action: "platform.legal.notice.completed", payload: { path: ["version"], equals: version } },
      select: { payload: true, createdAt: true, actorId: true, entityId: true },
    });
  }

  /** Las fechas de un evento se corren en modo réplica (`PlatformAuditEvent` es solo inserción): solo el Docker local. */
  async function backdate(where: { action: string; version: string; userIds: string[] }, minutes: number) {
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`UPDATE "PlatformAuditEvent" SET "createdAt" = "createdAt" - make_interval(mins => ${minutes}::int)
        WHERE action = ${where.action} AND payload->>'version' = ${where.version} AND "targetUserId" = ANY(${where.userIds}::text[])`,
    ]);
  }

  it("[CF6-LEG-N1] dos envíos y dos pestañas a la vez: un solo mail y una sola reserva por persona", async () => {
    const v = V.tabs;
    const [t1, t2] = await Promise.all([run(v), run(v)]);
    // Si las dos pestañas leen las MISMAS 40 personas, la que llega segunda espera el commit de la primera y ve
    // `inserted: false` en cada una (se saltea, sin mail); si lee después del commit, toma las 40 siguientes. Las dos
    // salidas son válidas: lo que se afirma es el mail por persona.
    for (const d of [okData(t1), okData(t2)]) expect(d.sent + d.failed).toBeLessThanOrEqual(LEGAL_NOTICE_BATCH);
    await drain(v);
    // Un tercer envío con el aviso completo no le vuelve a mandar a nadie (solo a una cuenta que otra suite haya creado
    // recién: la base es compartida, por eso no se afirma `sent: 0`).
    const before = mail.sent.length;
    okData(await run(v));
    for (const m of mail.sent.slice(before)) expect(yes.has(m.entityId!.split(":")[1]), m.entityId!).toBe(false);

    for (const [u] of yes) expect(mailsTo(v, u), u).toHaveLength(1);
    const res = await reservations(v);
    const users = res.map((r) => r.targetUserId);
    expect(new Set(users).size).toBe(users.length);
    // Todo mail del aviso tiene su reserva y viceversa (incluidas las cuentas de otras suites).
    const mailed = mail.sent.map((m) => m.entityId);
    expect(new Set(mailed).size).toBe(mailed.length);
    expect([...mailed].sort()).toEqual(res.map((r) => r.entityId).sort());
    for (const r of res) expect(r.idempotencyKey).toBe(`legal-notice:${v}:${r.targetUserId}`);
  }, 120_000);

  it("[CF6-LEG-N2] vigencia a 10 (o 14) días: se niega sin reservar ni mandar; a 15 se manda; después no se re-chequea", async () => {
    for (const v of [V.d10, V.d14]) {
      const r = await run(v);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe("too_soon");
        expect(r.error).toContain(`al menos ${LEGAL_NOTICE_MIN_DAYS} días`);
      }
      expect(await reservations(v)).toEqual([]);
    }
    expect(mail.sent).toEqual([]);

    // Borde: hoy + 15 se manda. La segunda tanda corre «un día después» (hoy inyectado + 1): ya no es el primer envío y
    // la regla no se re-chequea (si no, un aviso grande quedaría cortado a la mitad).
    const first = okData(await run(V.d15));
    expect(first.sent).toBe(LEGAL_NOTICE_BATCH);
    expect(first.remaining).toBeGreaterThan(0);
    const rounds = await drain(V.d15, addDays(TODAY, 1));
    expect(rounds.at(-1)?.remaining).toBe(0);
  }, 120_000);

  it("[CF6-LEG-N3] tandas de 40, `remaining` y `platform.legal.notice.completed` con `payload.version` en el primer nivel", async () => {
    const v = V.remaining;
    const first = okData(await run(v));
    expect(first).toMatchObject({ sent: LEGAL_NOTICE_BATCH, failed: 0 });
    expect(first.remaining).toBeGreaterThanOrEqual(yes.size - LEGAL_NOTICE_BATCH);
    expect(await completedEvents(v)).toEqual([]);

    const rounds = await drain(v);
    const total = first.sent + rounds.reduce((n, r) => n + r.sent, 0);
    // `>=`: otra suite puede sumar cuentas habilitadas entre tanda y tanda (base compartida).
    expect(total).toBeGreaterThanOrEqual(first.sent + first.remaining);
    expect(rounds.every((r) => r.sent <= LEGAL_NOTICE_BATCH)).toBe(true);
    for (const [u] of yes) expect(mailsTo(v, u), u).toHaveLength(1);

    const done = await completedEvents(v);
    expect(done).toHaveLength(1);
    // LEG-K-H2: `pre.LEG.notice` filtra por `payload->>'version'`.
    expect((done[0].payload as Record<string, unknown>).version).toBe(v);
    expect(done[0]).toMatchObject({ actorId: S, entityId: v });
    const lastReservation = Math.max(...(await reservations(v)).map((r) => r.createdAt.getTime()));
    expect(done[0].createdAt.getTime()).toBeGreaterThanOrEqual(lastReservation);

    // Otro envío con el aviso completo: ningún mail nuevo para estas cuentas, ni un segundo `completed`.
    const before = mail.sent.length;
    expect(okData(await run(v)).failed).toBe(0);
    for (const m of mail.sent.slice(before)) expect(yes.has(m.entityId!.split(":")[1]), m.entityId!).toBe(false);
    expect(await completedEvents(v)).toHaveLength(1);
  }, 120_000);

  it("[CF6-LEG-N4] reintento: solo los reservados sin `EmailLog` en `sent`, después de 10 min, con tope de 3 reenvíos", async () => {
    const v = V.retry;
    const [x, y] = [bulk[0], bulk[1]];
    // `y`: la reserva quedó escrita y el proceso murió antes del mail (se simula con la misma fila que escribe el núcleo).
    await db.platformAuditEvent.create({
      data: {
        actorId: S,
        actorEmail: emailOf(S),
        action: "platform.legal.notice.sent",
        entity: "LegalNotice",
        entityId: `${v}:${y}`,
        targetUserId: y,
        payload: { version: v, audience: "team", platform: { actorHomeTenantId: null } },
        idempotencyKey: `legal-notice:${v}:${y}`,
      },
    });
    mail.failFor.add(emailOf(x));
    const rounds = await drain(v);
    expect(rounds.reduce((n, r) => n + r.failed, 0)).toBe(1);
    // INT-W3 (LEG-NOTICE-D3): con `remaining = 0` pero `x` (falló) e `y` (sin mail) pendientes de reintento, el aviso NO
    // queda completo: si no, el reintento de días después le llegaría a `x` con menos de 15 días hasta la vigencia.
    expect(await completedEvents(v)).toEqual([]);
    expect(mailsTo(v, x)).toHaveLength(1);
    expect(mailsTo(v, y)).toHaveLength(0);
    const xLog = await db.emailLog.findMany({ where: { entity: "LegalNotice", entityId: `${v}:${x}` }, select: { status: true, kind: true } });
    expect(xLog).toEqual([{ status: "failed", kind: "legal_update_notice" }]);

    // Recién reservados: un reintento ya no los toca (podría haber otra pestaña mandándolos).
    expect(okData(await retry(v))).toEqual({ sent: 0, failed: 0, remaining: 2 });
    expect(mail.sent).toHaveLength(rounds.reduce((n, r) => n + r.sent + r.failed, 0));

    await backdate({ action: "platform.legal.notice.sent", version: v, userIds: [x, y] }, LEGAL_NOTICE_RETRY_AFTER_MIN + 1);
    expect(okData(await retry(v))).toEqual({ sent: 1, failed: 1, remaining: 1 });
    expect(mailsTo(v, y)).toHaveLength(1);
    expect(await completedEvents(v)).toEqual([]);
    expect(mailsTo(v, x)).toHaveLength(2);

    for (let i = 2; i <= LEGAL_NOTICE_MAX_RETRIES; i += 1) {
      await backdate({ action: "platform.legal.notice.retried", version: v, userIds: [x] }, LEGAL_NOTICE_RETRY_AFTER_MIN + 1);
      const r = okData(await retry(v));
      expect(r).toEqual({ sent: 0, failed: 1, remaining: i < LEGAL_NOTICE_MAX_RETRIES ? 1 : 0 });
    }
    // Tope: 1 envío + 3 reenvíos. Un cuarto reintento ya no lo intenta.
    await backdate({ action: "platform.legal.notice.retried", version: v, userIds: [x] }, LEGAL_NOTICE_RETRY_AFTER_MIN + 1);
    expect(okData(await retry(v))).toEqual({ sent: 0, failed: 0, remaining: 0 });
    expect(mailsTo(v, x)).toHaveLength(1 + LEGAL_NOTICE_MAX_RETRIES);
    // LEG-NOTICE-D3: con los reenvíos de `x` agotados ya no hay fallidos pendientes: el aviso queda completo. Lo escribe el
    // reintento; si otra suite sumó una cuenta en el medio (base compartida), lo escribe la tanda que la cubre.
    if ((await completedEvents(v)).length === 0) await drain(v);
    const done = await completedEvents(v);
    expect(done).toHaveLength(1);
    const lastTry = await db.platformAuditEvent.findFirst({
      where: { action: "platform.legal.notice.retried", targetUserId: x, payload: { path: ["version"], equals: v } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    // El `completed` es posterior a los reenvíos (los últimos se fecharon hacia atrás; su fecha real es anterior a ahora).
    expect(done[0].createdAt.getTime()).toBeGreaterThanOrEqual(lastTry!.createdAt.getTime());
    const retried = await db.platformAuditEvent.findMany({
      where: { action: "platform.legal.notice.retried", targetUserId: x, payload: { path: ["version"], equals: v } },
      select: { idempotencyKey: true },
    });
    expect(retried.map((r) => r.idempotencyKey).sort()).toEqual([1, 2, 3].map((n) => `legal-notice-retry:${v}:${x}:${n}`));
    // Nadie que ya recibió el aviso recibe otro.
    for (const [u] of yes) if (u !== x && u !== y) expect(mailsTo(v, u), u).toHaveLength(1);
  }, 120_000);

  it("[CF6-LEG-N5] destinatarios exactos: equipo habilitado y pacientes con cuenta, una vez por persona y con su audiencia", async () => {
    const v = V.recipients;
    await drain(v);
    const res = await reservations(v);
    const byUser = new Map(res.map((r) => [r.targetUserId, (r.payload as Record<string, unknown>).audience]));
    for (const [u, audience] of yes) {
      expect(mailsTo(v, u), u).toHaveLength(1);
      expect(mailsTo(v, u)[0].to).toBe(emailOf(u));
      expect(byUser.get(u), u).toBe(audience);
    }
    for (const [u, why] of no) {
      expect(mailsTo(v, u), `${u}: ${why}`).toHaveLength(0);
      expect(byUser.has(u), `${u}: ${why}`).toBe(false);
    }
    // La audiencia cambia la lista «Qué cambia»: el paciente lee lo de su cuenta; el equipo, lo del consultorio.
    const patient = [...yes].find(([, a]) => a === "patient")![0];
    expect(mailsTo(v, patient)[0].text).toContain("tu cuenta del portal de pacientes");
    expect(mailsTo(v, A.userId)[0].text).toContain("le avisamos al consultorio");
    expect(mailsTo(v, A.userId)[0].text).not.toContain("tu cuenta del portal de pacientes");
  }, 120_000);

  it("[CF6-LEG-N6] sin PHI ni nombres de consultorios: el mail, la reserva y el registro de envíos", async () => {
    const v = V.phi;
    await drain(v);
    const date = "1 de junio de 2041";
    const own = mail.sent.filter((m) => yes.has(m.entityId!.split(":")[1]));
    expect(own.length).toBe(yes.size);
    for (const m of own) {
      expect(m.kind).toBe("legal_update_notice");
      expect(m.entity).toBe("LegalNotice");
      expect(m.tenantId ?? null).toBeNull();
      expect(m.subject).toBe(`${LEGAL_NOTICE_SUBJECT_PREFIX} ${date}`);
      expect(m.subject).toBe(`Cambios en los Términos y la Política de privacidad desde el ${date}`);
      for (const body of [m.subject, m.html, m.text]) {
        expect(body).not.toContain(PHI);
        expect(body).not.toContain("30111222");
        expect(body).not.toContain(A.slug);
      }
      expect(m.text).toContain(
        "La próxima vez que ingreses después de esa fecha te vamos a pedir que los aceptes; si no estás de acuerdo podés dar de baja tu cuenta antes."
      );
      expect(m.text).toContain("Qué cambia");
      expect(m.html).toContain("/terminos/proxima");
      expect(m.html).toContain("/privacidad/proxima");
    }
    const res = await reservations(v);
    for (const r of res) {
      expect(JSON.stringify(r)).not.toContain(PHI);
      expect(Object.keys(r.payload as object).sort()).toEqual(["audience", "platform", "version"]);
      expect(r.actorId).toBe(S); // P0C-10 (c): el actor es el superadmin, nunca el paciente.
    }
    const done = await completedEvents(v);
    expect(Object.keys(done[0].payload as object).sort()).toEqual(["platform", "version"]);
    const logs = await db.emailLog.findMany({
      where: { entity: "LegalNotice", entityId: { in: [...yes.keys()].map((u) => `${v}:${u}`) } },
      select: { tenantId: true, kind: true, status: true, toMasked: true },
    });
    expect(logs).toHaveLength(yes.size);
    for (const l of logs) expect(l).toMatchObject({ tenantId: null, kind: "legal_update_notice", status: "sent" });

    // La plantilla no acepta nada del destinatario: campos trampa por un cast no aparecen.
    const trap = legalUpdateNoticeEmail({
      version: v,
      audience: "patient",
      termsUrl: "https://app.test/terminos/proxima",
      privacyUrl: "https://app.test/privacidad/proxima",
      ...({ tenantName: `${PHI} Consultorio`, fullName: `${PHI} Persona`, email: "x@y.z" } as object),
    } as Parameters<typeof legalUpdateNoticeEmail>[0]);
    for (const body of [trap.subject, trap.html, trap.text]) {
      expect(body).not.toContain(PHI);
      expect(body).not.toContain("x@y.z");
    }
  }, 120_000);

  it("[CF6-LEG-N7] la action REAL: barrera antes de leer, zod estricto y la versión del repo (hoy `draft`: se niega)", async () => {
    // Quien no es superadmin rebota en las dos, sin escribir nada.
    asUser(A.userId);
    await expect(sendLegalNoticeBatch({ version: "2026-12-31" })).rejects.toThrow();
    await expect(retryLegalNoticeFailed({ version: "2026-12-31" })).rejects.toThrow();

    asUser(S);
    expect(await sendLegalNoticeBatch({ version: "2026-12-31", extra: 1 })).toEqual({ ok: false, error: "Datos inválidos" });
    expect(await sendLegalNoticeBatch({ version: "31/12/2026" })).toEqual({ ok: false, error: "Datos inválidos" });
    expect(await sendLegalNoticeBatch(null)).toEqual({ ok: false, error: "Datos inválidos" });

    // `LEGAL_NEXT` del repo está en borrador: la action no manda (L2/L5) aunque la versión coincida.
    expect(LEGAL_NEXT?.status).toBe("draft");
    const send = await sendLegalNoticeBatch({ version: LEGAL_NEXT!.version });
    expect(send.ok).toBe(false);
    if (!send.ok) expect(send.error).toMatch(/anunciada/);
    const again = await retryLegalNoticeFailed({ version: LEGAL_NEXT!.version });
    expect(again.ok).toBe(false);

    // La versión que vio la pantalla no es la del repo (deploy entre medio): no se manda.
    const stale = await runLegalNoticeBatch({ actor: actor(), next: announced(V.stale), expectedVersion: "2041-07-02" });
    expect(stale).toMatchObject({ ok: false, code: "stale_version" });

    expect(mail.sent).toEqual([]);
    const rows = await db.platformAuditEvent.count({
      where: { entity: "LegalNotice", OR: [{ actorId: A.userId }, { payload: { path: ["version"], equals: LEGAL_NEXT!.version } }, { payload: { path: ["version"], equals: V.stale } }] },
    });
    expect(rows).toBe(0);
  }, 60_000);

  it("[CF6-LEG-N8] `pre.LEG.notice`: FAIL con el aviso recién completado; PASS después de completed + 15 días simulados (ROLLBACK)", async () => {
    const v = V.past;
    const sentOn = addDays(v, -LEGAL_NOTICE_MIN_DAYS);
    // El envío corre con «hoy» inyectado = vigencia − 15 (el primer envío lo admite: es el borde de C-LEG3).
    await drain(v, sentOn);
    expect(await completedEvents(v)).toHaveLength(1);
    const history = [
      { version: LEGAL_HISTORY[0].version, noticeCompletedOn: null },
      { version: v, noticeCompletedOn: sentOn },
    ];
    const out = await inTx(db, async (tx) => {
      // Tal como quedó: completado HOY (reloj real), así que la vigencia ya pasada está a menos de 15 días → FAIL.
      const now = await legNoticeCheck(tx, { version: v, history, next: null });
      // «15 días simulados»: el evento que escribió la action se fecha el día del envío inyectado (réplica, en ROLLBACK).
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
      await tx.$executeRaw`UPDATE "PlatformAuditEvent" SET "createdAt" = (${sentOn} || ' 15:00:00')::timestamp
        WHERE action = 'platform.legal.notice.completed' AND payload->>'version' = ${v}`;
      const later = await legNoticeCheck(tx, { version: v, history, next: null });
      return { now, later };
    });
    expect(out.now.status).toBe("FAIL");
    expect(out.now.detail).toContain(`se completó el ${TODAY}`);
    expect(out.later.status).toBe("PASS");
    expect(out.later.detail).toBe(
      `${v}: aviso completo el ${sentOn} (≥ ${LEGAL_NOTICE_MIN_DAYS} días antes de la vigencia) y hoy (AR) ${TODAY} ≥ ${v}`
    );
  }, 120_000);
});

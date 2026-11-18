/**
 * [CF6-PLAT1..9] · CF6c W2b (SUP-PLAT): las actions de Plataforma de la supresión a pedido (ADR-054) y «Archivar cuenta del
 * portal». Contratos de `wip-20/cf6-design-sup-leg.md`, copiados literal:
 *
 * C-SUP8 (literal): «`lib/platform-privacy.ts` (`"use server"`). Cada export llama a `requirePlatformAdmin(<clave>)`
 * primero, valida con zod `.strict()` y audita en la tx. No hace ningún `find*` sobre PHI.
 *   | `getPrivacyErasure(threadId)`, `getErasureScope({ requestId })` | `privacy.read` | low, 300/min |
 *   | `linkPrivacyTicketAccount({ threadId, email })`, `requestErasureConfirmation({ requestId })`,
 *     `closeErasureRequest({ requestId, reason })` | `privacy.manage` | medium, 30/10 min |
 *   | `executeErasure({ requestId, expectedScopeHash, confirmEmail })`, `retryErasureCleanup({ requestId })` |
 *     `privacy.erase` | high, 5/10 min |
 * `getErasureScope` devuelve nombres de consultorio, veredicto, códigos y conteos; nunca nombre ni DNI del paciente.
 * `executeErasure` exige además `confirmEmailMatches` (molde `platform-users.ts:329`).»
 *
 * C-SUP10 (literal): «`archivePortalAccount` (`lib/platform-users.ts`, clave `user.disable`, molde `restorePortalAccount
 * :283`). […] Con `reason: "platform"`: acepta una cuenta ya deshabilitada […]; los audits `patient.portal.unlink` llevan
 * `actorId` = superadmin y `reason: "account_archived_platform"`; el evento lleva `via: "platform"`; el mail dice «Dimos de
 * baja tu cuenta a tu pedido»; con `silent` no sale; `PlatformAuditEvent` `platform.user.portal_archive { unlinked, devices }`
 * en la misma tx. Staff y superadmin siguen rechazados.»
 *
 * Enmiendas: P0C-7 (link y lectura rechazan un hilo que no sea `kind = LEAD AND source = PRIVACY`), P0C-10 c (ningún
 * `auditPlatform*InTx` con el paciente como actor), C-SUP1 (b)-(c) (cuenta del equipo → CLOSED `staff_account`), C-SUP12
 * (`executeErasure` pasa `TENANT_RECORD_ERASURE_ENABLED`, hoy `false`) y W1-REV-9 (el DTO dice si la cuenta quedó archivada
 * por un intento que abortó).
 *
 *   [CF6-PLAT1] sin superadmin (paciente, anónimo) cada export tira ANTES de leer o validar: ni pedido, ni audit, ni Auth.
 *   [CF6-PLAT2] `executeErasure` / `retryErasureCleanup` sin re-verificación → `PlatformReauthRequiredError`, 0 cambios
 *               (la lectura `privacy.read` sí pasa con AAL2).
 *   [CF6-PLAT3] email tipeado distinto → 0 cambios (ni ban, ni archivado, ni audit); con el bueno (otra mayúscula y espacios)
 *               se ejecuta con el flag apagado (todas las fichas RETAINED, A con TERMS_PENDING); el 2.º clic devuelve el
 *               `result` guardado (`already`).
 *   [CF6-PLAT4] el circuito vincular → pedir confirmación → canje → ver alcance, con los audits; `getErasureScope` y
 *               `getPrivacyErasure` sin centinelas de nombre ni DNI (ni `patientId`).
 *   [CF6-PLAT5] cuenta del equipo → el pedido queda CLOSED `staff_account` al vincular; si pasa a ser del equipo después,
 *               confirmación y ejecución se niegan sin tocar nada y se cierra con `staff_account`.
 *   [CF6-PLAT6] `archivePortalAccount`: solo superadmin, audit `platform.user.portal_archive` en la misma tx, mail de baja; ni
 *               la propia ni una del equipo.
 *   [CF6-PLAT7] P0C-7: un hilo TENANT con origen PRIVACY o un LEAD de otro origen no se vincula ni se lee.
 *   [CF6-PLAT8] W1-REV-9: la ejecución que corta después del archivado de S3 lo dice en el DTO; el reintento con el alcance
 *               nuevo anda; «Reintentar limpieza» sella Auth sin reenviar el mail y queda en el registro.
 *   [CF6-PLAT9] vincular es idempotente para la misma cuenta y se niega para otra o para una cuenta con otro pedido vivo;
 *               cerrar un pedido ejecutado se niega.
 *
 * Símbolos reales de `lib/platform-privacy.ts` y `lib/platform-users.ts` (y del núcleo debajo). Se mockea solo la sesión
 * (setup de integración + `asUser`), el step-up de la 2FA por usuario (dependencia, molde `cf6-sup-archive`), el MFA de
 * Plataforma en [CF6-PLAT2] (`__setPlatformMfaForTests`), Auth (GotrueFake) y el transporte de mail. Corre en los 3 roles
 * (`test:integration`, `:owner`, `:service`).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { ForbiddenError, UnauthenticatedError } from "@/lib/session";
import { PlatformReauthRequiredError } from "@/lib/platform-actor";
import { __setPlatformMfaForTests } from "@/lib/platform-mfa";
import { PLATFORM_REAUTH_COOKIE } from "@/lib/platform-reauth";
import {
  closeErasureRequest,
  executeErasure,
  getErasureScope,
  getPrivacyErasure,
  linkPrivacyTicketAccount,
  requestErasureConfirmation,
  retryErasureCleanup,
} from "@/lib/platform-privacy";
import { archivePortalAccount } from "@/lib/platform-users";
import { redeemErasureConfirmation } from "@/lib/patient-erasure-confirm-internal";
import { TENANT_RECORD_ERASURE_ENABLED } from "@/lib/legal";
import { ERASURE_COPY } from "@/lib/patient-erasure-types";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { PlatformMfaFake } from "@/tests/helpers/platform-mfa-fake";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addLinkedPatient,
  addPortalAccount,
  cleanupErasureFixture,
  createErasureFixture,
  type ErasureFixture,
} from "@/tests/helpers/erasure-fixture";
import { createEphemeralTenant, ownerClient, sweepOrphanTestTenants, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const T_OUT = 180_000;

/** Registro a mano (no `vi.fn`: vitest 2.1.9 rompe con un fn que tira a través de un mock). */
const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[CF6-PLAT] Plataforma · supresión a pedido (C-SUP8) y archivar la cuenta del portal (C-SUP10)", () => {
  let db: PrismaClient;
  let gotrue: GotrueFake;
  let superId: string;
  const fixtures: ErasureFixture[] = [];
  const users: string[] = [];
  const threads: string[] = [];
  const tenants: EphemeralTenant[] = [];
  const prevInbox = process.env.PLATFORM_INBOX_EMAIL;

  beforeAll(async () => {
    // ZA-3: en Production no se suprime sin la bandeja de Plataforma (la constancia); acá se setea como en prod.
    process.env.PLATFORM_INBOX_EMAIL = "plataforma-cf6plat@test.local";
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    superId = `test-user-cf6plat-admin-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: superId, email: `${superId}@test.local`, fullName: "Soporte", isPlatformAdmin: true } });
  });

  afterAll(async () => {
    if (prevInbox === undefined) delete process.env.PLATFORM_INBOX_EMAIL;
    else process.env.PLATFORM_INBOX_EMAIL = prevInbox;
    if (!db) return;
    const all = [...fixtures.map((f) => f.userId), ...users, superId];
    // Registros solo inserción (PlatformAuditEvent): la limpieza de TEST los saltea en réplica.
    await db.$transaction([
      db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
      db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "targetUserId" = ANY(${all}::text[]) OR "actorId" = ANY(${all}::text[])`,
    ]);
    const reqIds = (
      await db.patientErasureRequest.findMany({ where: { userId: { in: all } }, select: { id: true } })
    ).map((r) => r.id);
    await db.emailLog.deleteMany({ where: { tenantId: null, entityId: { in: reqIds } } });
    await cleanupErasureFixture(db, {
      userIds: all,
      threadIds: [...fixtures.map((f) => f.threadId), ...threads],
      tenants: [...fixtures.flatMap((f) => f.tenants), ...tenants],
    });
    await db.$disconnect();
  }, T_OUT);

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
    delete process.env.PLATFORM_MFA_ENFORCEMENT;
    __setPlatformMfaForTests(null);
    cookies().delete(PLATFORM_REAUTH_COOKIE);
    asAnonymous();
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  async function fixture(o: { request?: "OPEN" | "CONFIRMED" | null } = {}): Promise<ErasureFixture> {
    const fx = await createErasureFixture(db, { archived: false, request: o.request ?? null });
    fixtures.push(fx);
    seedAuth(fx.userId, fx.email);
    return fx;
  }

  function seedAuth(id: string, email: string) {
    const now = new Date().toISOString();
    gotrue.users.set(id, {
      id,
      email,
      emailConfirmedAt: now,
      lastSignInAt: now,
      createdAt: now,
      bannedUntil: null,
      password: null,
      fullName: null,
    });
  }

  async function account(o: { archived?: boolean } = {}): Promise<{ userId: string; email: string; sentinel: string }> {
    const a = await addPortalAccount(db, { archived: o.archived ?? false });
    users.push(a.userId);
    return a;
  }

  async function tenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    return t;
  }

  async function privacyThread(email: string, o: { kind?: "LEAD" | "TENANT"; source?: "PRIVACY" | "LANDING"; tenantId?: string } = {}) {
    const kind = o.kind ?? "LEAD";
    const t = await db.supportThread.create({
      data:
        kind === "LEAD"
          ? { kind, source: o.source ?? "PRIVACY", subject: "Privacidad", leadName: "Titular", leadEmail: email }
          : { kind, source: o.source ?? "PRIVACY", subject: "Privacidad", tenantId: o.tenantId! },
      select: { id: true },
    });
    threads.push(t.id);
    return t.id;
  }

  /**
   * Los registros de Plataforma que escribe lo que se prueba acá (supresión y archivado de la cuenta). Se filtra por acción
   * porque otras suites de CF6c que corren en paralelo contra el mismo Docker (el aviso de los legales, LEG-NOTICE) escriben
   * registros por CADA cuenta del portal, también las de esta fixture: contar «todo lo de la cuenta» daría un rojo ajeno.
   */
  const OURS = { OR: [{ action: { startsWith: "platform.privacy." } }, { action: { startsWith: "platform.user." } }] };

  const privacyAudits = (userId: string) =>
    db.platformAuditEvent.findMany({
      where: { targetUserId: userId, action: { startsWith: "platform.privacy." } },
      select: { action: true, actorId: true, payload: true, entity: true, entityId: true },
      orderBy: { createdAt: "asc" },
    });

  /** Lo que cualquier intento de la ejecución tocaría: para afirmar «0 cambios». */
  async function snapshot(fx: ErasureFixture, requestId: string) {
    return {
      request: await db.patientErasureRequest.findUnique({
        where: { id: requestId },
        select: { status: true, result: true, executedAt: true, closedAt: true, authDeletedAt: true },
      }),
      profile: await db.userProfile.findUnique({ where: { id: fx.userId }, select: { archivedAt: true, disabledAt: true } }),
      patients: await db.patient.findMany({
        where: { id: { in: [fx.A.patientId, fx.B.patientId, fx.C.patientId] } },
        select: { id: true, userId: true, portalUnlinkedUserId: true },
        orderBy: { id: "asc" },
      }),
      platform: await db.platformAuditEvent.count({
        where: { targetUserId: fx.userId, ...OURS, NOT: { action: { in: ["platform.privacy.link", "platform.privacy.confirm_sent", "platform.privacy.scope_view"] } } },
      }),
      authCalls: gotrue.calls.filter((c) => c.method !== "getUser").length,
    };
  }

  /** El token del último mail de confirmación (lo que el titular «lee de su casilla»). */
  function tokenFromMail(): string {
    const m = [...mail.sent].reverse().find((x) => x.kind === "privacy_erasure_confirm");
    const t = /[?&](?:amp;)?t=([A-Za-z0-9_-]{43})/.exec(JSON.stringify(m ?? {}))?.[1];
    if (!t) throw new Error("no salió el mail de confirmación");
    return t;
  }

  /** Vincular + pedir confirmación + canjear: deja el pedido CONFIRMED por EMAIL_LINK (el camino real). */
  async function linkAndConfirm(fx: ErasureFixture): Promise<string> {
    asUser(superId);
    const link = await linkPrivacyTicketAccount({ threadId: fx.threadId, email: fx.email });
    if (!link.ok) throw new Error(`link: ${link.error}`);
    const sent = await requestErasureConfirmation({ requestId: link.data.requestId });
    if (!sent.ok) throw new Error(`confirm: ${sent.error}`);
    const r = await redeemErasureConfirmation({ requestId: link.data.requestId, token: tokenFromMail() });
    expect(r).toEqual({ confirmed: true });
    return link.data.requestId;
  }

  // ── [CF6-PLAT1] ─────────────────────────────────────────────────────────────────────────────────────────────────

  let main: ErasureFixture;
  let mainRequestId: string;

  it(
    "[CF6-PLAT1] sin superadmin, cada export tira antes de leer o validar (ni pedido, ni audit, ni Auth)",
    async () => {
      main = await fixture();
      const calls: Array<[string, () => Promise<unknown>]> = [
        ["getPrivacyErasure", () => getPrivacyErasure(main.threadId)],
        ["getErasureScope", () => getErasureScope({ requestId: "no-existe" })],
        ["linkPrivacyTicketAccount", () => linkPrivacyTicketAccount({ threadId: main.threadId, email: main.email })],
        ["requestErasureConfirmation", () => requestErasureConfirmation({ requestId: "no-existe" })],
        ["closeErasureRequest", () => closeErasureRequest({ requestId: "no-existe", reason: "withdrawn" })],
        ["executeErasure", () => executeErasure({ requestId: "no-existe", expectedScopeHash: "x", confirmEmail: main.email })],
        ["retryErasureCleanup", () => retryErasureCleanup({ requestId: "no-existe" })],
        ["archivePortalAccount", () => archivePortalAccount({ userId: main.userId })],
        // Basura: la barrera corre ANTES que zod (con un superadmin daría «Datos inválidos»; acá, ForbiddenError).
        ["linkPrivacyTicketAccount(basura)", () => linkPrivacyTicketAccount({ nope: 1 } as never)],
        ["executeErasure(basura)", () => executeErasure(42 as never)],
      ];
      // El mismo paciente (sesión del portal) y una sesión anónima.
      for (const [who, as, err] of [
        ["paciente", () => asUser(main.userId), ForbiddenError],
        ["anónimo", () => asAnonymous(), UnauthenticatedError],
      ] as const) {
        as();
        for (const [name, fn] of calls) await expect(fn(), `${who} · ${name}`).rejects.toBeInstanceOf(err);
      }
      expect(await db.patientErasureRequest.count({ where: { OR: [{ userId: main.userId }, { threadId: main.threadId }] } })).toBe(0);
      expect(await db.platformAuditEvent.count({ where: { targetUserId: main.userId, ...OURS } })).toBe(0);
      expect(await db.platformAuditEvent.count({ where: { actorId: main.userId } })).toBe(0);
      expect(gotrue.calls).toEqual([]);
      expect(mail.sent).toEqual([]);
      expect(await db.userProfile.findUnique({ where: { id: main.userId }, select: { archivedAt: true } })).toEqual({ archivedAt: null });
    },
    T_OUT
  );

  // ── [CF6-PLAT4] (el circuito, sobre la misma fixture) ───────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT4] vincular → confirmación → canje → alcance; sin centinelas de nombre ni DNI y con los audits del superadmin",
    async () => {
      const S = main.sentinels;
      asUser(superId);

      // Sin pedido todavía: la tarjeta muestra el ticket sin cuenta.
      const empty = await getPrivacyErasure(main.threadId);
      expect(empty).toMatchObject({ ok: true, data: { threadId: main.threadId, request: null, account: null, previousRequests: 0 } });

      // «Buscar la cuenta» con otra mayúscula y espacios: el link va siempre a la casilla de la CUENTA.
      const link = await linkPrivacyTicketAccount({ threadId: main.threadId, email: `  ${main.email.toUpperCase()} ` });
      expect(link).toMatchObject({ ok: true, data: { status: "OPEN", already: false, closeReason: null } });
      if (!link.ok) return;
      mainRequestId = link.data.requestId;
      const row = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: mainRequestId } });
      expect(row).toMatchObject({ threadId: main.threadId, userId: main.userId, status: "OPEN", openedByUserId: superId });

      const sent = await requestErasureConfirmation({ requestId: mainRequestId });
      expect(sent).toMatchObject({ ok: true, data: { sends: 1, mail: "sent" } });
      expect(mail.sent.map((m) => [m.kind, m.to])).toEqual([["privacy_erasure_confirm", main.email]]);

      const waiting = await getPrivacyErasure(main.threadId);
      expect(waiting).toMatchObject({
        ok: true,
        data: {
          request: { id: mainRequestId, status: "AWAITING", confirmSends: 1, identityVia: null, fromPortal: false },
          account: { userId: main.userId, email: main.email, archived: false, refusal: null },
          archivedAwaitingErasure: false,
          eraseRecords: TENANT_RECORD_ERASURE_ENABLED,
        },
      });

      expect(await redeemErasureConfirmation({ requestId: mainRequestId, token: tokenFromMail() })).toEqual({ confirmed: true });
      const confirmed = await getPrivacyErasure(main.threadId);
      expect(confirmed).toMatchObject({ ok: true, data: { request: { status: "CONFIRMED", identityVia: "EMAIL_LINK" } } });

      const scope = await getErasureScope({ requestId: mainRequestId });
      expect(scope.ok).toBe(true);
      if (!scope.ok) return;
      expect(scope.data.scopeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(scope.data.eraseRecords).toBe(TENANT_RECORD_ERASURE_ENABLED);
      const byTenant = new Map(scope.data.records.map((r) => [r.tenantId, r]));
      expect(byTenant.get(main.A.t.tenantId)).toMatchObject({ verdict: "RETAIN", reasons: ["TERMS_PENDING"] });
      expect(byTenant.get(main.B.t.tenantId)?.reasons).toContain("CLINICAL_NOTE");
      expect(byTenant.get(main.C.t.tenantId)?.reasons).toContain("BOOKING_PAID");
      for (const r of scope.data.records) {
        expect(Object.keys(r).sort()).toEqual(["bookings", "futureBookings", "reasons", "tenantId", "tenantName", "verdict"]);
        expect(r.tenantName.length).toBeGreaterThan(0);
      }
      // C-SUP8: nunca nombre, DNI, email ni ids de ficha.
      const scopeJson = JSON.stringify(scope);
      for (const s of [S.account, S.A, S.B, S.C, main.email, "Ana ", "Paz ", main.A.patientId, main.B.patientId, main.C.patientId]) {
        expect(scopeJson, s).not.toContain(s);
      }
      // La tarjeta: lo único de la cuenta es su email (la casilla del link); nada de la ficha ni del ticket.
      const cardJson = JSON.stringify(confirmed).split(main.email).join("");
      for (const s of [S.account, S.A, S.B, S.C, "Ana ", "Paz ", "Titular ", main.A.patientId]) expect(cardJson, s).not.toContain(s);

      // Audits: el superadmin como actor, sin email ni texto.
      const audits = await privacyAudits(main.userId);
      expect(audits.map((a) => a.action)).toEqual(["platform.privacy.link", "platform.privacy.confirm_sent", "platform.privacy.scope_view"]);
      for (const a of audits) {
        expect(a.actorId).toBe(superId);
        expect(a.entity).toBe("PatientErasureRequest");
        expect(a.entityId).toBe(mainRequestId);
        expect(JSON.stringify(a.payload)).not.toContain(S.account);
      }
      expect(audits[2].payload).toMatchObject({ records: 3, erase: 0, retain: 3 });
    },
    T_OUT
  );

  // ── [CF6-PLAT2] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT2] sin re-verificación reciente, executeErasure y retryErasureCleanup tiran PlatformReauthRequiredError (0 cambios)",
    async () => {
      process.env.PLATFORM_MFA_ENFORCEMENT = "enforce";
      __setPlatformMfaForTests(PlatformMfaFake.withVerifiedFactor("aal2"));
      asUser(superId);
      const scope = await getErasureScope({ requestId: mainRequestId }); // `privacy.read` es low: con AAL2 alcanza
      expect(scope.ok).toBe(true);
      if (!scope.ok) return;
      const before = await snapshot(main, mainRequestId);
      await expect(
        executeErasure({ requestId: mainRequestId, expectedScopeHash: scope.data.scopeHash, confirmEmail: main.email })
      ).rejects.toBeInstanceOf(PlatformReauthRequiredError);
      await expect(retryErasureCleanup({ requestId: mainRequestId })).rejects.toBeInstanceOf(PlatformReauthRequiredError);
      expect(await snapshot(main, mainRequestId)).toEqual(before);
      expect(before.request?.status).toBe("CONFIRMED");
      expect(gotrue.calls).toEqual([]);
      expect(mail.sent).toEqual([]);
    },
    T_OUT
  );

  // ── [CF6-PLAT3] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT3] email tipeado distinto → 0 cambios; con el de la cuenta se ejecuta con el flag (TERMS_PENDING) y el 2.º clic es `already`",
    async () => {
      asUser(superId);
      const scope = await getErasureScope({ requestId: mainRequestId });
      if (!scope.ok) throw new Error(scope.error);
      const before = await snapshot(main, mainRequestId);

      // (dos intentos: el cupo de `privacy.erase` es 5 cada 10 min y este caso hace 4 llamadas)
      for (const typed of [`otro.${main.email}`, `${main.email}x`]) {
        const r = await executeErasure({ requestId: mainRequestId, expectedScopeHash: scope.data.scopeHash, confirmEmail: typed });
        expect(r).toMatchObject({ ok: false, code: "email_mismatch", accountArchived: false, archivedNow: false });
      }
      expect(await snapshot(main, mainRequestId)).toEqual(before);
      expect(gotrue.calls).toEqual([]);

      const r = await executeErasure({
        requestId: mainRequestId,
        expectedScopeHash: scope.data.scopeHash,
        confirmEmail: `  ${main.email.toUpperCase()}  `,
      });
      expect(r).toMatchObject({ ok: true, data: { requestId: mainRequestId, already: false, authDeleted: true, noticeSent: true, constancySent: true } });
      if (!r.ok) return;
      // C-SUP12: con `TENANT_RECORD_ERASURE_ENABLED = false` no se borra ninguna ficha; A queda TERMS_PENDING.
      expect(TENANT_RECORD_ERASURE_ENABLED).toBe(false);
      expect(r.data.result.records.map((x) => x.outcome)).toEqual(["RETAINED", "RETAINED", "RETAINED"]);
      expect(r.data.result.records.find((x) => x.tenantId === main.A.t.tenantId)?.reasons).toEqual(["TERMS_PENDING"]);
      expect(await db.patient.count({ where: { id: { in: [main.A.patientId, main.B.patientId, main.C.patientId] }, userId: null } })).toBe(3);
      expect(await db.userProfile.count({ where: { id: main.userId } })).toBe(0);
      expect(await db.patientErasureRequest.findUniqueOrThrow({ where: { id: mainRequestId } })).toMatchObject({
        status: "EXECUTED",
        executedByUserId: superId,
      });
      const erase = await db.platformAuditEvent.findFirstOrThrow({ where: { action: "platform.privacy.erase", targetUserId: main.userId } });
      expect(erase.actorId).toBe(superId);
      expect(erase.payload).toMatchObject({ eraseRecords: false });
      // P0C-10 c: ningún registro de Plataforma con el paciente como actor.
      expect(await db.platformAuditEvent.count({ where: { actorId: main.userId } })).toBe(0);

      // 2.º clic (u otro superadmin): el `result` guardado, sin tocar nada ni mandar nada.
      mail.sent.length = 0;
      const again = await executeErasure({ requestId: mainRequestId, expectedScopeHash: scope.data.scopeHash, confirmEmail: "x@y.z" });
      expect(again).toMatchObject({ ok: true, data: { already: true, result: r.data.result } });
      expect(mail.sent).toEqual([]);

      // La tarjeta después: pedido ejecutado, sin cuenta, con el resultado.
      const card = await getPrivacyErasure(main.threadId);
      expect(card).toMatchObject({
        ok: true,
        data: { request: { status: "EXECUTED", authDeleted: true, noticeSent: true, constancySent: true, result: r.data.result }, account: null },
      });
    },
    T_OUT
  );

  // ── [CF6-PLAT5] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT5] cuenta del equipo → CLOSED `staff_account`; si pasa a ser del equipo después, se niega sin tocar nada y se cierra",
    async () => {
      const T = await tenant();
      // (a) Ya es del equipo al vincular: el pedido queda como constancia, cerrado `staff_account`.
      const staff = await account();
      await db.membership.create({ data: { userId: staff.userId, tenantId: T.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
      const th1 = await privacyThread(staff.email);
      asUser(superId);
      const l1 = await linkPrivacyTicketAccount({ threadId: th1, email: staff.email });
      expect(l1).toMatchObject({ ok: true, data: { status: "CLOSED", closeReason: "staff_account", refusal: "staff" } });
      if (!l1.ok) return;
      expect(await db.patientErasureRequest.findUniqueOrThrow({ where: { id: l1.data.requestId } })).toMatchObject({
        status: "CLOSED",
        closeReason: "staff_account",
        closedByUserId: superId,
        identityVia: null,
      });
      const card1 = await getPrivacyErasure(th1);
      expect(card1).toMatchObject({ ok: true, data: { request: { status: "CLOSED", closeReason: "staff_account" }, account: { refusal: "staff" } } });

      // Superadmin también es «equipo» (C-SUP1 b).
      const admin2 = await account();
      await db.userProfile.update({ where: { id: admin2.userId }, data: { isPlatformAdmin: true } });
      const thA = await privacyThread(admin2.email);
      expect(await linkPrivacyTicketAccount({ threadId: thA, email: admin2.email })).toMatchObject({
        ok: true,
        data: { status: "CLOSED", closeReason: "staff_account" },
      });

      // (b) Paciente al vincular; después lo suman a un equipo (Practitioner / Membership).
      const p = await account();
      seedAuth(p.userId, p.email);
      await addLinkedPatient(db, T, { userId: p.userId, sentinel: p.sentinel });
      const th2 = await privacyThread(p.email);
      const l2 = await linkPrivacyTicketAccount({ threadId: th2, email: p.email });
      expect(l2).toMatchObject({ ok: true, data: { status: "OPEN" } });
      if (!l2.ok) return;
      const reqId = l2.data.requestId;
      await db.membership.create({ data: { userId: p.userId, tenantId: T.tenantId, role: "ASSISTANT", acceptedAt: new Date() } });
      expect(await requestErasureConfirmation({ requestId: reqId })).toEqual({ ok: false, code: "staff", error: ERASURE_COPY.staff });
      expect(mail.sent).toEqual([]);
      // Confirmado a mano (como si el titular hubiera confirmado antes de sumarse al equipo).
      await db.patientErasureRequest.update({ where: { id: reqId }, data: { status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmedAt: new Date() } });
      asUser(superId);
      const sc = await getErasureScope({ requestId: reqId });
      expect(sc).toMatchObject({ ok: true, data: { refusal: "staff", records: [] } });
      const ex = await executeErasure({ requestId: reqId, expectedScopeHash: sc.ok ? sc.data.scopeHash : "", confirmEmail: p.email });
      expect(ex).toMatchObject({ ok: false, code: "refused", refusal: "staff", error: ERASURE_COPY.staff, accountArchived: false, archivedNow: false });
      expect(gotrue.calls.filter((c) => c.method === "updateUserById")).toEqual([]); // ni ban
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: p.userId }, select: { archivedAt: true } })).toEqual({ archivedAt: null });

      const closed = await closeErasureRequest({ requestId: reqId, reason: "staff_account" });
      expect(closed).toEqual({ ok: true, data: { changed: true, status: "CLOSED" } });
      const row = await db.patientErasureRequest.findUniqueOrThrow({ where: { id: reqId } });
      expect(row).toMatchObject({ status: "CLOSED", closeReason: "staff_account", closedByUserId: superId, identityVia: "EMAIL_LINK" });
      expect(row.confirmTokenHash).toBeNull();
      // Doble clic: no cambia nada.
      expect(await closeErasureRequest({ requestId: reqId, reason: "withdrawn" })).toEqual({ ok: true, data: { changed: false, status: "CLOSED" } });
      expect((await db.patientErasureRequest.findUniqueOrThrow({ where: { id: reqId } })).closeReason).toBe("staff_account");
      const closeAudit = await db.platformAuditEvent.findFirstOrThrow({ where: { action: "platform.privacy.close", entityId: reqId } });
      expect(closeAudit).toMatchObject({ actorId: superId, targetUserId: p.userId, payload: { reason: "staff_account", from: "CONFIRMED" } });
      // zod `.strict()`: un motivo fuera del CHECK o una clave de más no llegan a la base.
      expect(await closeErasureRequest({ requestId: reqId, reason: "porque sí" } as never)).toMatchObject({ ok: false, code: "invalid" });
      expect(await closeErasureRequest({ requestId: reqId, reason: "withdrawn", extra: 1 } as never)).toMatchObject({ ok: false, code: "invalid" });
    },
    T_OUT
  );

  // ── [CF6-PLAT6] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT6] archivePortalAccount: solo superadmin; archiva con motivo `platform`, audit en la misma tx y el mail de baja",
    async () => {
      const T = await tenant();
      const p = await account();
      seedAuth(p.userId, p.email);
      const pid = await addLinkedPatient(db, T, { userId: p.userId, sentinel: p.sentinel });

      asUser(p.userId);
      await expect(archivePortalAccount({ userId: p.userId })).rejects.toBeInstanceOf(ForbiddenError);
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: p.userId }, select: { archivedAt: true } })).toEqual({ archivedAt: null });

      asUser(superId);
      expect(await archivePortalAccount({ userId: p.userId, extra: true } as never)).toEqual({ ok: false, error: "Datos inválidos" });
      const r = await archivePortalAccount({ userId: p.userId });
      expect(r).toEqual({ ok: true, data: { unlinked: 1 } });
      const prof = await db.userProfile.findUniqueOrThrow({ where: { id: p.userId } });
      expect(prof).toMatchObject({ archivedReason: "platform", disabledReason: "platform_account_archived" });
      expect(prof.archivedAt).toBeInstanceOf(Date);
      expect(await db.patient.findUniqueOrThrow({ where: { id: pid }, select: { userId: true, portalUnlinkedUserId: true } })).toEqual({
        userId: null,
        portalUnlinkedUserId: p.userId,
      });
      const ev = await db.platformAuditEvent.findFirstOrThrow({ where: { action: "platform.user.portal_archive", targetUserId: p.userId } });
      expect(ev).toMatchObject({ actorId: superId, entityId: p.userId, payload: { unlinked: 1, devices: 1 } });
      expect(await db.platformAuditEvent.count({ where: { actorId: p.userId } })).toBe(0); // P0C-10 c
      expect(mail.sent.map((m) => [m.kind, m.to])).toEqual([["portal_account_archived", p.email]]);
      expect(JSON.stringify(mail.sent[0])).toContain("Dimos de baja tu cuenta a tu pedido");
      expect(gotrue.users.get(p.userId)?.bannedUntil).not.toBeNull();

      // Ni la propia ni una del equipo.
      expect(await archivePortalAccount({ userId: superId })).toMatchObject({ ok: false });
      const staff = await account();
      await db.membership.create({ data: { userId: staff.userId, tenantId: T.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
      expect(await archivePortalAccount({ userId: staff.userId })).toMatchObject({ ok: false });
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: staff.userId }, select: { archivedAt: true } })).toEqual({ archivedAt: null });
      expect(await db.platformAuditEvent.count({ where: { targetUserId: { in: [superId, staff.userId] }, action: "platform.user.portal_archive" } })).toBe(0);
    },
    T_OUT
  );

  // ── [CF6-PLAT7] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT7] P0C-7: un hilo TENANT con origen PRIVACY o un LEAD de otro origen no se vincula ni se lee",
    async () => {
      const T = await tenant();
      const p = await account();
      const thTenant = await privacyThread(p.email, { kind: "TENANT", tenantId: T.tenantId });
      const thLanding = await privacyThread(p.email, { source: "LANDING" });
      asUser(superId);
      for (const th of [thTenant, thLanding, "no-existe"]) {
        expect(await getPrivacyErasure(th), th).toMatchObject({ ok: false, code: th === "no-existe" ? "not_found" : "bad_thread" });
        expect(await linkPrivacyTicketAccount({ threadId: th, email: p.email }), th).toMatchObject({
          ok: false,
          code: th === "no-existe" ? "not_found" : "bad_thread",
        });
      }
      expect(await db.patientErasureRequest.count({ where: { userId: p.userId } })).toBe(0);
      expect(await db.platformAuditEvent.count({ where: { targetUserId: p.userId, ...OURS } })).toBe(0);

      // Sin cuenta con ese email: no se crea nada y la tarjeta ofrece la plantilla «escribile a tu consultorio».
      const th = await privacyThread("nadie@test.local");
      expect(await linkPrivacyTicketAccount({ threadId: th, email: `nadie-${uniqueSuffix()}@test.local` })).toMatchObject({
        ok: false,
        code: "no_account",
      });
      expect(await db.patientErasureRequest.count({ where: { threadId: th } })).toBe(0);
    },
    T_OUT
  );

  // ── [CF6-PLAT8] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT8] W1-REV-9: si la ejecución corta después del archivado de S3 el DTO lo dice; el reintento anda y «Reintentar limpieza» sella Auth",
    async () => {
      const fx = await fixture();
      const requestId = await linkAndConfirm(fx);
      asUser(superId);
      const scope = await getErasureScope({ requestId });
      if (!scope.ok) throw new Error(scope.error);

      // La 2.ª llamada a Auth es el ban de C-SUP6 (ZA-5: va después del archivado de S3, que hace la 1.ª): ahí el consultorio
      // A le carga una nota a la ficha (el alcance cambia).
      const orig = gotrue.updateUserById.bind(gotrue);
      let n = 0;
      gotrue.updateUserById = async (id, p) => {
        const out = await orig(id, p);
        n += 1;
        if (n === 2) await db.patient.update({ where: { id: fx.A.patientId }, data: { notes: "Dolor lumbar" } });
        return out;
      };
      const cut = await executeErasure({ requestId, expectedScopeHash: scope.data.scopeHash, confirmEmail: fx.email });
      expect(n).toBe(2);
      expect(cut).toMatchObject({ ok: false, code: "scope_changed", error: ERASURE_COPY.scopeChanged, accountArchived: true, archivedNow: true });
      expect(await db.userProfile.findUniqueOrThrow({ where: { id: fx.userId }, select: { archivedReason: true } })).toEqual({ archivedReason: "platform" });
      expect(await getPrivacyErasure(fx.threadId)).toMatchObject({
        ok: true,
        data: { request: { status: "CONFIRMED" }, account: { archived: true, archivedReason: "platform" }, archivedAwaitingErasure: true },
      });
      gotrue.updateUserById = orig;

      // Reintento con el alcance nuevo; el borrado en Auth falla → «Falta borrar el acceso».
      const scope2 = await getErasureScope({ requestId });
      if (!scope2.ok) throw new Error(scope2.error);
      expect(scope2.data.scopeHash).not.toBe(scope.data.scopeHash);
      expect(scope2.data.accountArchived).toBe(true);
      gotrue.failNext("error", "deleteUser");
      const done = await executeErasure({ requestId, expectedScopeHash: scope2.data.scopeHash, confirmEmail: fx.email });
      expect(done).toMatchObject({ ok: true, data: { already: false, authDeleted: false, noticeSent: true } });
      expect(await getPrivacyErasure(fx.threadId)).toMatchObject({
        ok: true,
        data: { request: { status: "EXECUTED", authDeleted: false }, archivedAwaitingErasure: false, account: null },
      });

      mail.sent.length = 0;
      const retry = await retryErasureCleanup({ requestId });
      expect(retry).toEqual({ ok: true, data: { authDeleted: true, noticeSent: true, constancySent: true } });
      expect(gotrue.users.has(fx.userId)).toBe(false);
      expect(mail.sent).toEqual([]); // no reenvía el mail de resultado ni la constancia
      expect((await db.patientErasureRequest.findUniqueOrThrow({ where: { id: requestId } })).authDeletedAt).toBeInstanceOf(Date);
      const ev = await db.platformAuditEvent.findFirstOrThrow({ where: { action: "platform.privacy.cleanup_retry", entityId: requestId } });
      expect(ev).toMatchObject({ actorId: superId, targetUserId: fx.userId, payload: { authDeleted: true } });

      // Un pedido que no está ejecutado no se «limpia».
      const p = await account();
      const th = await privacyThread(p.email);
      const l = await linkPrivacyTicketAccount({ threadId: th, email: p.email });
      if (!l.ok) throw new Error(l.error);
      expect(await retryErasureCleanup({ requestId: l.data.requestId })).toMatchObject({ ok: false, code: "not_executed" });
      expect(await retryErasureCleanup({ requestId: "no-existe" })).toMatchObject({ ok: false, code: "not_found" });
    },
    T_OUT
  );

  // ── [CF6-PLAT9] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it(
    "[CF6-PLAT9] vincular es idempotente para la misma cuenta; se niega para otra o si la cuenta tiene otro pedido vivo; ejecutado no se cierra",
    async () => {
      const p = await account();
      const q = await account();
      const th1 = await privacyThread(p.email);
      const th2 = await privacyThread(p.email);
      asUser(superId);
      const a = await linkPrivacyTicketAccount({ threadId: th1, email: p.email });
      expect(a).toMatchObject({ ok: true, data: { status: "OPEN", already: false } });
      if (!a.ok) return;
      expect(await linkPrivacyTicketAccount({ threadId: th1, email: p.email })).toEqual({
        ok: true,
        data: { requestId: a.data.requestId, status: "OPEN", already: true, closeReason: null, refusal: null },
      });
      expect(await linkPrivacyTicketAccount({ threadId: th1, email: q.email })).toMatchObject({ ok: false, code: "thread_busy" });
      expect(await linkPrivacyTicketAccount({ threadId: th2, email: p.email })).toMatchObject({
        ok: false,
        code: "account_busy",
        otherThreadId: th1,
      });
      expect(await db.patientErasureRequest.count({ where: { userId: { in: [p.userId, q.userId] } } })).toBe(1);
      expect(await db.platformAuditEvent.count({ where: { action: "platform.privacy.link", targetUserId: { in: [p.userId, q.userId] } } })).toBe(1);

      // Cerrado como duplicado, el ticket se puede volver a vincular (nace otro pedido; el cerrado queda como historia).
      expect(await closeErasureRequest({ requestId: a.data.requestId, reason: "duplicate" })).toEqual({ ok: true, data: { changed: true, status: "CLOSED" } });
      const again = await linkPrivacyTicketAccount({ threadId: th1, email: p.email });
      expect(again).toMatchObject({ ok: true, data: { status: "OPEN", already: false } });
      expect(await getPrivacyErasure(th1)).toMatchObject({ ok: true, data: { previousRequests: 1, request: { status: "OPEN" } } });

      // Un pedido ejecutado (el de [CF6-PLAT3]) no se cierra.
      expect(await closeErasureRequest({ requestId: mainRequestId, reason: "withdrawn" })).toMatchObject({ ok: false, code: "executed" });
      expect(await getErasureScope({ requestId: mainRequestId })).toMatchObject({ ok: false, code: "not_live" });
    },
    T_OUT
  );
});

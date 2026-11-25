/**
 * GA WA2 · W2a [GA-WA2-ACT] Las actions de WhatsApp con cuenta del consultorio y número propio (diseño
 * `wip-20/ga-wa2-design.md` §B: «Quién conecta», «Embedded Signup con coexistencia», «Consentimiento por defecto (B2)»,
 * D-WA2-4, D-WA2-5, D-WA2-10, D-WA2-13 y el remitente C-WA2-1 en el recordatorio manual).
 *
 * Símbolos REALES contra Postgres, en los dos roles: las actions de `lib/whatsapp-actions.ts` y
 * `lib/whatsapp-booking-actions.ts`, `requireStepUp`, el núcleo `lib/whatsapp/account-internal.ts`, la cola y
 * `lib/whatsapp/active-internal.ts`. Lo externo:
 *   - Meta: el simulador (`installFakeGraph`, solo la RED; nunca Meta real). El popup del Embedded Signup se «clickea»
 *     con `fakeGraphSignup` (con `coexistence: true` el FINISH no trae `phone_number_id`, hallazgo 2 del diseño).
 *   - La sesión de Supabase con `session_id`/`aal` (molde de wa-s1-account): la cookie del alta y el step-up se atan a
 *     la sesión.
 *
 * Matriz que fija:
 *   - consultorio: `account.owner` + step-up (Administración y Secretaría no; un profesional tampoco);
 *   - propio: el actor con `practitionerId`, no en sesión de soporte, con step-up (D-WA2-5); Administración sin
 *     profesional no tiene «propio»;
 *   - el Titular ve las cuentas de los profesionales (`…6789`) y desconecta una con step-up (D-WA2-4); un profesional
 *     no toca las llaves del consultorio ni la cuenta de otro;
 *   - `setWhatsAppConsentDefault`: Titular o co-titular, `accept: true` para prender, sellos + audit en la misma tx;
 *   - `updateWhatsAppAutoReply`: `validateAutoReply` en el server;
 *   - con `WHATSAPP_MODE=off`, copy off y nada escrito; los paneles nunca llevan token, PIN ni el número completo ajeno;
 *   - el recordatorio manual sale por el remitente resuelto (el número del profesional del turno si el consultorio no
 *     tiene uno vivo).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { cookies } from "next/headers";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";

const tok = vi.hoisted(() => ({ claims: null as null | { session_id: string; aal: string } }));
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = (): string | null => {
    const u = currentTestUser();
    if (!u || !tok.claims) return null;
    const payload = { sub: u.id, email: u.email, role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...tok.claims };
    return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.firma-que-verifica-gotrue`;
  };
  return {
    getSupabaseServerClient: () => ({
      auth: {
        getSession: async () => {
          const t = token();
          if (!t) throw new Error("sin getSession");
          return { data: { session: { access_token: t } }, error: null };
        },
        getUser: async () => ({ data: { user: currentTestUser() }, error: null }),
        getClaims: async () => ({ data: null, error: { message: "sin JWKS" } }),
      },
    }),
  };
});

import {
  startWhatsAppConnect,
  completeWhatsAppConnect,
  resumeWhatsAppSetup,
  disconnectWhatsApp,
  updateWhatsAppSettings,
  updateWhatsAppAutoReply,
  sendWhatsAppTest,
  setWhatsAppConsentDefault,
  getWhatsAppPanel,
  getMyWhatsAppPanel,
} from "@/lib/whatsapp-actions";
import { sendBookingReminderNow, getBookingWhatsAppPanel } from "@/lib/whatsapp-booking-actions";
import { tenantWhatsAppActiveFor, whatsAppActiveFor } from "@/lib/whatsapp/active-internal";
import { WA_SIGNUP_COOKIE } from "@/lib/whatsapp/crypto";
import { WA_CONSENT_DEFAULT_VERSION, WA_CONSENT_VERSION } from "@/lib/whatsapp/types";
import { WA_AUTO_REPLY_COPY } from "@/lib/whatsapp/copy";
import { WA_TEST_DAILY_LIMIT } from "@/lib/whatsapp/account-types";
import { setStepUpCookie, STEP_UP_COOKIE, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { StepUpRequiredError } from "@/lib/two-factor-step-up";
import { ACTIVE_TENANT_COOKIE } from "@/lib/active-tenant-cookie";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import {
  installFakeGraph,
  connectFakeWhatsApp,
  fakeGraphSignup,
  fakeGraphMessages,
  FAKE_WA_PHONES,
  type InstalledFakeGraph,
} from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
/** Forma de los tokens del fake (`FAKEWA-<24>`): nunca tienen que salir en un panel. */
const TOKEN_RE = /FAKEWA-[A-Za-z0-9_-]{8,}/;
const COEX = "whatsapp_business_app_onboarding";

/** Los claims de la cookie del alta (payload firmado, sin verificar: la firma la prueba wa-p3-crypto). */
function signupClaims(): Record<string, unknown> | null {
  const v = cookies().get(WA_SIGNUP_COOKIE)?.value;
  if (!v) return null;
  return JSON.parse(Buffer.from(v.split(".")[0], "base64url").toString("utf8")) as Record<string, unknown>;
}

function uniquePhone(): string {
  const n = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
  return `+54911${n}9${String(Math.floor(Math.random() * 9))}`;
}

describe.skipIf(!RUN)("[GA-WA2-ACT] actions de WhatsApp: consultorio y número propio", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let admin: string;
  let secretaria: string;
  let P: { userId: string; practitionerId: string };
  let P2: { userId: string; practitionerId: string };
  let CO: { userId: string; practitionerId: string };
  let fake: InstalledFakeGraph;
  let slot = 0;
  const sess = () => `sess-${uniqueSuffix()}`;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    admin = (await addStaff(db, T, "ADMIN", { grantSettings: true })).userId;
    secretaria = (await addStaff(db, T, "ASSISTANT", { grantSettings: true })).userId;
    P = await addPractitioner(db, T, "PRACTITIONER");
    P2 = await addPractitioner(db, T, "PRACTITIONER");
    CO = await addPractitioner(db, T, "PRACTITIONER");
    await db.membership.updateMany({ where: { tenantId: T.tenantId, userId: CO.userId }, data: { grantCoOwner: true } });
    await db.userProfile.updateMany({ where: { id: { in: [T.userId, admin, P.userId, P2.userId, CO.userId] } }, data: { twoFactorTotp: true } });
  });

  afterAll(async () => {
    await db?.userProfile.updateMany({
      where: { id: { in: [T?.userId, admin, P?.userId, P2?.userId, CO?.userId].filter(Boolean) as string[] } },
      data: { twoFactorTotp: false },
    });
    await T?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(async () => {
    __rateLimitInternals.reset();
    fake = installFakeGraph();
    tok.claims = { session_id: sess(), aal: "aal2" };
    for (const c of [WA_SIGNUP_COOKIE, STEP_UP_COOKIE, TWO_FACTOR_COOKIE, SUPPORT_COOKIE]) cookies().delete(c);
    cookies().set(ACTIVE_TENANT_COOKIE, T.tenantId);
    await db.whatsAppMessage.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppTemplate.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppCredential.deleteMany({ where: { tenantId: T.tenantId } });
    await db.whatsAppAccount.deleteMany({ where: { tenantId: T.tenantId } });
    await db.tenant.update({
      where: { id: T.tenantId },
      data: { waConsentDefault: false, waConsentDefaultAt: null, waConsentDefaultByUserId: null, waConsentDefaultVersion: null },
    });
  });

  afterEach(() => {
    fake.uninstall();
    usePassthroughUnstableCache();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const stepUp = (userId: string) => setStepUpCookie(userId, tok.claims!.session_id);
  const live = () => db.whatsAppAccount.findMany({ where: { tenantId: T.tenantId, status: { not: "DISCONNECTED" } } });

  /** Alta completa por las actions (start con step-up + popup del simulador + complete). */
  async function connectVia(userId: string, target: "clinic" | "practitioner", coexistence = false) {
    asUser(userId);
    stepUp(userId);
    const s = await startWhatsAppConnect({ target, coexistence });
    if (!s.ok) throw new Error(`startWhatsAppConnect: ${s.error}`);
    const signup = fakeGraphSignup({ coexistence });
    const r = await completeWhatsAppConnect({
      code: signup.code,
      wabaId: signup.wabaId,
      ...(coexistence ? {} : { phoneNumberId: signup.phoneNumberId }),
      nonce: s.data.nonce,
      target,
      coexistence,
    });
    return { start: s.data, signup, r };
  }

  // ── Consultorio ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT1] Consultorio: solo `account.owner` con step-up; la cookie lleva k=c; sin argumentos sigue siendo el consultorio.", async () => {
    asUser(T.userId);
    await expect(startWhatsAppConnect({ target: "clinic", coexistence: false })).rejects.toBeInstanceOf(StepUpRequiredError);
    expect(signupClaims()).toBeNull();
    stepUp(T.userId);
    const r = await startWhatsAppConnect({ target: "clinic", coexistence: false });
    expect(r).toMatchObject({ ok: true, data: { feature: null } });
    expect(signupClaims()).toMatchObject({ k: "c", p: null, f: 0 });
    cookies().delete(WA_SIGNUP_COOKIE);
    expect(await startWhatsAppConnect()).toMatchObject({ ok: true });
    expect(signupClaims()).toMatchObject({ k: "c", p: null, f: 0 });
    cookies().delete(WA_SIGNUP_COOKIE);

    // Administración (tenant.sensitive sin account.owner), la Secretaría y un profesional: no.
    for (const u of [admin, secretaria, P.userId]) {
      asUser(u);
      stepUp(u);
      expect(await startWhatsAppConnect({ target: "clinic", coexistence: false })).toEqual({ ok: false, error: expect.stringContaining("titular") });
      expect(await resumeWhatsAppSetup({ target: "clinic" })).toEqual({ ok: false, error: expect.stringContaining("titular") });
      expect(await disconnectWhatsApp({ target: "clinic" })).toEqual({ ok: false, error: expect.stringContaining("titular") });
    }
    expect(signupClaims()).toBeNull();

    const { r: done } = await connectVia(T.userId, "clinic");
    expect(done).toMatchObject({ ok: true, data: { status: "ACTIVE", done: true } });
    const [acc] = await live();
    expect(acc).toMatchObject({ practitionerId: null, coexistence: false });
  });

  // ── Propio ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT2] Propio: el profesional con step-up (k=p, su practitionerId); sin profesional o en soporte, no.", async () => {
    asUser(P.userId);
    await expect(startWhatsAppConnect({ target: "practitioner", coexistence: false })).rejects.toBeInstanceOf(StepUpRequiredError);
    stepUp(P.userId);
    expect(await startWhatsAppConnect({ target: "practitioner", coexistence: false })).toMatchObject({ ok: true });
    expect(signupClaims()).toMatchObject({ k: "p", p: P.practitionerId, f: 0, u: P.userId });
    cookies().delete(WA_SIGNUP_COOKIE);

    // Administración sin `Practitioner`: no tiene número propio.
    asUser(admin);
    stepUp(admin);
    expect(await startWhatsAppConnect({ target: "practitioner", coexistence: false })).toEqual({ ok: false, error: expect.stringContaining("profesional") });
    expect(await getMyWhatsAppPanel()).toBeNull();
    expect(signupClaims()).toBeNull();

    // Sesión de soporte: nunca conecta (ni el número del consultorio ni uno propio).
    const H = await createEphemeralTenant(db);
    // El superadmin entra a soporte con su 2FA y step-up (HF-3).
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true, twoFactorTotp: true } });
    try {
      asUser(H.userId);
      stepUp(H.userId);
      const started = await startSupport(T.tenantId, "Revisar WhatsApp (GA-WA2-ACT2)");
      if (!started.ok) throw new Error(started.error);
      for (const target of ["practitioner", "clinic"] as const) {
        expect(await startWhatsAppConnect({ target, coexistence: false })).toEqual({ ok: false, error: expect.stringContaining("soporte") });
      }
      expect(signupClaims()).toBeNull();
      const panel = await getWhatsAppPanel();
      expect(panel === null || (panel.canManage === false && panel.consentDefault?.canManage !== true)).toBe(true);
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: H.userId } });
      await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: false, twoFactorTotp: false } });
      await H.cleanup();
    }
  });

  it("[GA-WA2-ACT3] Propio de punta a punta: la cuenta queda del profesional, el consultorio intacto; Mi WhatsApp la muestra con `clinicHasActive`.", async () => {
    await connectFakeWhatsApp(db, T);
    const { r } = await connectVia(P.userId, "practitioner");
    expect(r).toMatchObject({ ok: true, data: { status: "ACTIVE", done: true } });
    const rows = await live();
    expect(rows.map((a) => a.practitionerId).sort()).toEqual([null, P.practitionerId].sort());

    asUser(P.userId);
    const mine = await getMyWhatsAppPanel();
    expect(mine).toMatchObject({ mode: "fake", clinicHasActive: true, canManage: true, testsLeftToday: WA_TEST_DAILY_LIMIT, account: { status: "ACTIVE" } });
    expect(mine!.account!.id).toBe(rows.find((a) => a.practitionerId === P.practitionerId)!.id);
    // P2 no ve el de P.
    asUser(P2.userId);
    expect(await getMyWhatsAppPanel()).toMatchObject({ account: null, clinicHasActive: true });

    // Completar un alta abierta como propia pidiendo el consultorio: la cookie no coincide → venció, nada escrito.
    asUser(P.userId);
    stepUp(P.userId);
    const s = await startWhatsAppConnect({ target: "practitioner", coexistence: false });
    if (!s.ok) throw new Error(s.error);
    const other = fakeGraphSignup();
    const cross = await completeWhatsAppConnect({ code: other.code, wabaId: other.wabaId, phoneNumberId: other.phoneNumberId, nonce: s.data.nonce, target: "clinic" });
    expect(cross).toEqual({ ok: false, error: expect.stringContaining("titular") });
    expect(await live()).toHaveLength(2);
  });

  it("[GA-WA2-ACT4] Coexistencia: sin `WHATSAPP_SIGNUP_FEATURE` se rechaza; con él, `featureType` por pedido y alta sin `phoneNumberId`.", async () => {
    vi.stubEnv("WHATSAPP_SIGNUP_FEATURE", "");
    asUser(T.userId);
    stepUp(T.userId);
    expect(await startWhatsAppConnect({ target: "clinic", coexistence: true })).toEqual({ ok: false, error: expect.stringContaining("app WhatsApp Business") });
    expect(signupClaims()).toBeNull();
    expect(await getWhatsAppPanel()).toMatchObject({ coexistenceAvailable: false });

    vi.stubEnv("WHATSAPP_SIGNUP_FEATURE", COEX);
    expect(await getWhatsAppPanel()).toMatchObject({ coexistenceAvailable: true });
    // Pedido sin coexistencia: alta clásica aunque el env la habilite (antes el env la imponía a todas).
    expect(await startWhatsAppConnect({ target: "clinic", coexistence: false })).toMatchObject({ ok: true, data: { feature: null } });
    cookies().delete(WA_SIGNUP_COOKIE);

    const { start, r } = await connectVia(P.userId, "practitioner", true);
    expect(start.feature).toBe(COEX);
    expect(r).toMatchObject({ ok: true, data: { status: "ACTIVE", done: true } });
    const [acc] = await live();
    expect(acc).toMatchObject({ practitionerId: P.practitionerId, coexistence: true, autoReplyText: false });
    asUser(P.userId);
    expect(await getMyWhatsAppPanel()).toMatchObject({ coexistenceAvailable: true, account: { status: "ACTIVE" } });
  });

  // ── D-WA2-4: el Titular y las cuentas de los profesionales ──────────────────────────────────────────────────

  it("[GA-WA2-ACT5] Un profesional no toca las llaves del consultorio ni la cuenta de otro (ajustes, prueba, respuesta, retomar, desconectar).", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    const p2 = await connectFakeWhatsApp(db, T, { practitionerId: P2.practitionerId });
    asUser(P.userId);
    stepUp(P.userId);
    expect(await updateWhatsAppSettings({ autoReminder: false })).toMatchObject({ ok: false });
    expect(await updateWhatsAppSettings({ autoReminder: false, target: "clinic" })).toMatchObject({ ok: false });
    expect(await sendWhatsAppTest({ phone: FAKE_WA_PHONES.ok })).toMatchObject({ ok: false });
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "Hola" })).toMatchObject({ ok: false });
    expect(await updateWhatsAppAutoReply({ accountId: clinic.accountId, autoReplyMessage: "Hola" })).toMatchObject({ ok: false });
    expect(await updateWhatsAppAutoReply({ accountId: p2.accountId, autoReplyMessage: "Hola" })).toMatchObject({ ok: false });
    expect(await disconnectWhatsApp({ accountId: p2.accountId })).toEqual({ ok: false, error: expect.stringContaining("titular") });
    expect(await disconnectWhatsApp({ accountId: clinic.accountId })).toEqual({ ok: false, error: expect.stringContaining("titular") });
    // Sin número propio: «Mi WhatsApp» no tiene nada que retomar, desconectar ni configurar.
    expect(await resumeWhatsAppSetup({ target: "practitioner" })).toMatchObject({ ok: false });
    expect(await disconnectWhatsApp({ target: "practitioner" })).toMatchObject({ ok: false });
    expect(await updateWhatsAppSettings({ autoReminder: false, target: "practitioner" })).toMatchObject({ ok: false });

    const after = await live();
    expect(after).toHaveLength(2);
    expect(after.every((a) => a.autoReminder === true && a.autoReplyMessage === null)).toBe(true);
    expect(fakeGraphMessages()).toEqual([]);
  });

  it("[GA-WA2-ACT6] El Titular ve los números de los profesionales (`…6789`, sin el completo) y desconecta uno con step-up; el consultorio queda.", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    const p = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId, coexistence: true });
    const row = await db.whatsAppAccount.findUniqueOrThrow({ where: { id: p.accountId } });

    asUser(T.userId);
    const panel = await getWhatsAppPanel();
    expect(panel!.practitionerAccounts).toHaveLength(1);
    const [r] = panel!.practitionerAccounts!;
    expect(r).toMatchObject({ accountId: p.accountId, practitionerId: P.practitionerId, status: "ACTIVE", coexistence: true, templatesTotal: expect.any(Number) });
    expect(r.practitionerName).toMatch(/\S/);
    expect(r.phoneLast4).toBe(row.displayPhone!.replace(/\D/g, "").slice(-4));
    expect(r.templatesApproved).toBe(r.templatesTotal);
    expect(JSON.stringify(panel)).not.toContain(row.displayPhone!);
    expect(JSON.stringify(panel)).not.toContain(row.phoneNumberId);

    // Administración: ve la pestaña, pero no las cuentas de los profesionales ni las desconecta.
    asUser(admin);
    stepUp(admin);
    expect((await getWhatsAppPanel())!.practitionerAccounts ?? []).toEqual([]);
    expect(await disconnectWhatsApp({ accountId: p.accountId })).toEqual({ ok: false, error: expect.stringContaining("titular") });

    asUser(T.userId);
    cookies().delete(STEP_UP_COOKIE);
    await expect(disconnectWhatsApp({ accountId: p.accountId })).rejects.toBeInstanceOf(StepUpRequiredError);
    stepUp(T.userId);
    expect(await disconnectWhatsApp({ accountId: p.accountId })).toEqual({ ok: true, data: { cancelledMessages: 0 } });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: p.accountId } })).status).toBe("DISCONNECTED");
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).status).toBe("ACTIVE");
    const audit = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, entityId: p.accountId, action: "whatsappAccount.disconnect" } });
    expect(audit).toMatchObject({ actorId: T.userId, payload: expect.objectContaining({ practitionerId: P.practitionerId }) });
    expect((await getWhatsAppPanel())!.practitionerAccounts).toEqual([]);
  });

  it("[GA-WA2-ACT7] El profesional opera su número: ajustes, prueba (tope por cuenta), retomar y desconectar con step-up.", async () => {
    await connectFakeWhatsApp(db, T);
    const p = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId });
    asUser(P.userId);
    expect(await updateWhatsAppSettings({ autoReminder: false, target: "practitioner" })).toEqual({ ok: true, data: undefined });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: p.accountId } })).autoReminder).toBe(false);
    expect((await db.whatsAppAccount.findFirstOrThrow({ where: { tenantId: T.tenantId, practitionerId: null, status: "ACTIVE" } })).autoReminder).toBe(true);

    const t = await sendWhatsAppTest({ phone: FAKE_WA_PHONES.ok, target: "practitioner" });
    expect(t).toMatchObject({ ok: true, data: { status: "SENT", testsLeftToday: WA_TEST_DAILY_LIMIT - 1 } });
    expect(await db.whatsAppMessage.count({ where: { tenantId: T.tenantId, accountId: p.accountId, kind: "TEST" } })).toBe(1);
    expect(await getMyWhatsAppPanel()).toMatchObject({ testsLeftToday: WA_TEST_DAILY_LIMIT - 1 });
    // El del consultorio tiene su propio cupo.
    asUser(T.userId);
    expect(await getWhatsAppPanel()).toMatchObject({ testsLeftToday: WA_TEST_DAILY_LIMIT });

    asUser(P.userId);
    await expect(resumeWhatsAppSetup({ target: "practitioner" })).rejects.toBeInstanceOf(StepUpRequiredError);
    await expect(disconnectWhatsApp({ target: "practitioner" })).rejects.toBeInstanceOf(StepUpRequiredError);
    stepUp(P.userId);
    expect(await resumeWhatsAppSetup({ target: "practitioner" })).toMatchObject({ ok: true, data: { status: "ACTIVE" } });
    expect(await disconnectWhatsApp({ target: "practitioner" })).toMatchObject({ ok: true });
    const rows = await live();
    expect(rows.map((a) => a.practitionerId)).toEqual([null]);
  });

  // ── Consentimiento por defecto (B2, D-WA2-10) ───────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT8] `setWhatsAppConsentDefault`: Titular o co-titular; prender exige la declaración; sellos y audit en la misma tx.", async () => {
    for (const u of [admin, secretaria, P.userId]) {
      asUser(u);
      expect(await setWhatsAppConsentDefault({ on: true, accept: true })).toMatchObject({ ok: false });
    }
    asUser(T.userId);
    expect(await setWhatsAppConsentDefault({ on: true, accept: false })).toEqual({ ok: false, error: expect.stringContaining("declaración") });
    expect(await setWhatsAppConsentDefault({ on: true })).toEqual({ ok: false, error: expect.stringContaining("declaración") });
    expect(await setWhatsAppConsentDefault({ on: true, accept: "si" } as never)).toMatchObject({ ok: false });
    let t = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId } });
    expect(t.waConsentDefault).toBe(false);

    const on = await setWhatsAppConsentDefault({ on: true, accept: true });
    expect(on).toMatchObject({ ok: true, data: { on: true, version: WA_CONSENT_DEFAULT_VERSION, canManage: true } });
    t = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId } });
    expect(t).toMatchObject({ waConsentDefault: true, waConsentDefaultByUserId: T.userId, waConsentDefaultVersion: WA_CONSENT_DEFAULT_VERSION });
    expect(t.waConsentDefaultAt).not.toBeNull();
    expect(await getWhatsAppPanel()).toMatchObject({ consentDefault: { on: true, version: WA_CONSENT_DEFAULT_VERSION, canManage: true } });

    // El co-titular lo apaga (sin declaración: apagar no la pide). Los sellos quedan como rastro.
    asUser(CO.userId);
    expect(await setWhatsAppConsentDefault({ on: false })).toMatchObject({ ok: true, data: { on: false } });
    t = await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId } });
    expect(t).toMatchObject({ waConsentDefault: false, waConsentDefaultByUserId: T.userId });

    const audits = await db.auditEvent.findMany({
      where: { tenantId: T.tenantId, action: "tenant.whatsapp_consent_default" },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((a) => [a.actorId, (a.payload as { on: boolean }).on])).toEqual([
      [T.userId, true],
      [CO.userId, false],
    ]);
    expect(audits[0].payload).toMatchObject({ version: WA_CONSENT_DEFAULT_VERSION });
    // Administración ve el estado pero no lo cambia.
    asUser(admin);
    expect(await getWhatsAppPanel()).toMatchObject({ consentDefault: { on: false, canManage: false } });
  });

  // ── Respuesta automática (D-WA2-13) ─────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT9] `updateWhatsAppAutoReply`: `validateAutoReply` en el server; consultorio con `tenant.sensitive`, propio el dueño.", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    const p = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId });
    asUser(admin);
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "Hola, escribinos a {email} o sacá turno en {turnero}." })).toEqual({
      ok: true,
      data: { autoReplyMessage: "Hola, escribinos a {email} o sacá turno en {turnero}." },
    });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).autoReplyMessage).toMatch(/^Hola/);
    expect(await updateWhatsAppAutoReply({ accountId: clinic.accountId, autoReplyMessage: "Te atiende {profesional}" })).toEqual({
      ok: false,
      error: WA_AUTO_REPLY_COPY.errors.unknown_var(["profesional"]),
    });
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "x".repeat(601) })).toEqual({ ok: false, error: WA_AUTO_REPLY_COPY.errors.too_long });
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "a\u0007b" })).toEqual({ ok: false, error: WA_AUTO_REPLY_COPY.errors.control });
    // Administración no toca el texto de la cuenta de un profesional.
    expect(await updateWhatsAppAutoReply({ accountId: p.accountId, autoReplyMessage: "Hola" })).toMatchObject({ ok: false });
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "   " })).toEqual({ ok: true, data: { autoReplyMessage: null } });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).autoReplyMessage).toBeNull();

    asUser(secretaria);
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "Hola" })).toMatchObject({ ok: false });

    asUser(P.userId);
    expect(await updateWhatsAppAutoReply({ accountId: p.accountId, autoReplyMessage: "Escribime a {telefono}" })).toMatchObject({ ok: true });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: p.accountId } })).autoReplyMessage).toBe("Escribime a {telefono}");
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).autoReplyMessage).toBeNull();
  });

  // ── Paneles sin secretos ────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT10] Los paneles nunca llevan token, PIN, ids de Meta ni el número completo de otra cuenta.", async () => {
    await connectVia(T.userId, "clinic");
    await connectVia(P.userId, "practitioner");
    const rows = await live();
    const clinicRow = rows.find((a) => a.practitionerId === null)!;
    const pRow = rows.find((a) => a.practitionerId === P.practitionerId)!;
    const creds = await db.whatsAppCredential.findMany({ where: { tenantId: T.tenantId } });
    expect(creds).toHaveLength(2);

    asUser(T.userId);
    const clinicPanel = await getWhatsAppPanel();
    asUser(P.userId);
    const mine = await getMyWhatsAppPanel();
    asUser(P2.userId);
    const other = await getMyWhatsAppPanel();
    const all = JSON.stringify({ clinicPanel, mine, other });
    expect(all).not.toMatch(TOKEN_RE);
    for (const c of creds) {
      expect(all).not.toContain(c.tokenBox);
      expect(all).not.toContain(c.pinBox);
    }
    for (const r of rows) expect(all).not.toContain(r.wabaId);
    // El Titular ve el número completo del consultorio, nunca el del profesional; el profesional, solo el suyo.
    expect(JSON.stringify(clinicPanel)).toContain(clinicRow.displayPhone!);
    expect(JSON.stringify(clinicPanel)).not.toContain(pRow.displayPhone!);
    expect(JSON.stringify(mine)).toContain(pRow.displayPhone!);
    expect(JSON.stringify(mine)).not.toContain(clinicRow.displayPhone!);
    expect(JSON.stringify(other)).not.toContain(pRow.displayPhone!);
    expect(JSON.stringify(other)).not.toContain(clinicRow.displayPhone!);
  });

  // ── Modo apagado ────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT11] Con WHATSAPP_MODE=off las actions nuevas y las por target rechazan con el copy y no escriben.", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    const p = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId });
    vi.stubEnv("WHATSAPP_MODE", "off");
    const offCopy = expect.stringContaining("todavía no están habilitados");
    asUser(T.userId);
    stepUp(T.userId);
    expect(await setWhatsAppConsentDefault({ on: true, accept: true })).toEqual({ ok: false, error: offCopy });
    expect(await updateWhatsAppAutoReply({ autoReplyMessage: "Hola" })).toEqual({ ok: false, error: offCopy });
    expect(await disconnectWhatsApp({ accountId: p.accountId })).toEqual({ ok: false, error: offCopy });
    asUser(P.userId);
    stepUp(P.userId);
    for (const r of [
      await startWhatsAppConnect({ target: "practitioner", coexistence: false }),
      await resumeWhatsAppSetup({ target: "practitioner" }),
      await disconnectWhatsApp({ target: "practitioner" }),
      await updateWhatsAppSettings({ autoReminder: false, target: "practitioner" }),
      await sendWhatsAppTest({ phone: FAKE_WA_PHONES.ok, target: "practitioner" }),
      await updateWhatsAppAutoReply({ accountId: p.accountId, autoReplyMessage: "Hola" }),
    ]) {
      expect(r).toEqual({ ok: false, error: offCopy });
    }
    expect(await getMyWhatsAppPanel()).toMatchObject({ mode: "off", clinicHasActive: false });
    expect(fake.calls).toEqual([]);
    expect(signupClaims()).toBeNull();
    const rows = await live();
    expect(rows.map((a) => a.id).sort()).toEqual([clinic.accountId, p.accountId].sort());
    expect(rows.every((a) => a.autoReminder && a.autoReplyMessage === null)).toBe(true);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId } })).waConsentDefault).toBe(false);
  });

  // ── Remitente resuelto (C-WA2-1) ────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACT12] Recordatorio manual y reglas «activo»: sale por el número del profesional del turno si el consultorio no tiene uno vivo.", async () => {
    const p = await connectFakeWhatsApp(db, T, { practitionerId: P.practitionerId });
    const phone = uniquePhone();
    const patientId = await addPatient(db, T, { firstName: "Martina", lastName: `Gómez ${uniqueSuffix()}`, phone });
    await db.patient.update({
      where: { id: patientId },
      data: { waConsent: "GRANTED", waConsentAt: new Date(), waConsentSource: "STAFF", waConsentVersion: WA_CONSENT_VERSION, waPhoneE164: phone },
    });
    const mk = async (practitionerId: string) => {
      slot += 1;
      return db.booking.create({
        data: {
          tenantId: T.tenantId,
          practitionerId,
          serviceId: T.serviceId,
          patientId,
          scheduledFor: new Date(Date.now() + 3 * DAY + slot * 3_600_000),
          durationMin: 45,
          status: "CONFIRMED",
          idempotencyKey: `test-${randomUUID()}`,
        },
      });
    };
    const bP = await mk(P.practitionerId);
    const bT = await mk(T.practitionerId);

    // Reglas «activo»: el consultorio tiene canal (alguna cuenta viva); por profesional, solo P.
    expect(await tenantWhatsAppActiveFor(T.tenantId, "channel", { logEvent: "test" })).toBe(true);
    expect(await whatsAppActiveFor(T.tenantId, P.practitionerId, "notices")).toBe(true);
    expect(await whatsAppActiveFor(T.tenantId, T.practitionerId, "channel")).toBe(false);
    expect(await whatsAppActiveFor(T.tenantId, null, "channel")).toBe(false);

    asUser(T.userId);
    expect(await getBookingWhatsAppPanel(bP.id)).toMatchObject({ channel: { state: "ready" } });
    expect(await getBookingWhatsAppPanel(bT.id)).toMatchObject({ channel: { state: "blocked" } });
    const r = await sendBookingReminderNow({ bookingId: bP.id, idempotencyKey: randomUUID() });
    expect(r).toMatchObject({ ok: true });
    const [msg] = await db.whatsAppMessage.findMany({ where: { tenantId: T.tenantId, bookingId: bP.id } });
    expect(msg.accountId).toBe(p.accountId);
    expect(await sendBookingReminderNow({ bookingId: bT.id, idempotencyKey: randomUUID() })).toMatchObject({ ok: false });

    // Con el consultorio vivo, manda el consultorio (sin segunda caída).
    const clinic = await connectFakeWhatsApp(db, T);
    const bP2 = await mk(P.practitionerId);
    expect(await sendBookingReminderNow({ bookingId: bP2.id, idempotencyKey: randomUUID() })).toMatchObject({ ok: true });
    const [msg2] = await db.whatsAppMessage.findMany({ where: { tenantId: T.tenantId, bookingId: bP2.id } });
    expect(msg2.accountId).toBe(clinic.accountId);

    // El documento compartido y el recordatorio usan el remitente resuelto, no el wrapper deprecado del consultorio.
    for (const f of ["lib/whatsapp/document-internal.ts", "lib/whatsapp-booking-actions.ts", "lib/whatsapp/active-internal.ts"]) {
      expect(readFileSync(f, "utf8")).not.toMatch(/getLiveAccountCached\(/);
    }
    expect(readFileSync("lib/whatsapp/document-internal.ts", "utf8")).toMatch(/pickWaSender\(accounts, doc\.note\.authorPractitionerId/);
  });
});

/**
 * GA WA2 · W1a [GA-WA2-ACC] Cuentas de WhatsApp por cuenta (no por tenant): consultorio + número propio de cada
 * profesional, alta con target y coexistencia (diseño `wip-20/ga-wa2-design.md` §B: hallazgos 1-2, C-WA2-1, «Quién
 * conecta», «Embedded Signup con coexistencia», D-WA2-2/3/5/6/14).
 *
 * Símbolos REALES contra Postgres (los dos roles): el núcleo `lib/whatsapp/account-internal.ts` (las actions de W2
 * todavía no existen: el alta propia se arma con la cookie firmada de verdad, `makeSignupState`, como la va a emitir
 * `startWhatsAppConnect({ target, coexistence })`). Lo externo:
 *   - Meta: el simulador (`installFakeGraph`, solo la RED). Lo que el simulador todavía no sabe hacer (un WABA con dos
 *     números, un segundo `code` para el MISMO WABA) se arma interceptando la respuesta de red, nunca la función bajo
 *     test. La coexistencia (`is_on_biz_app`) la suma WA2-FAKE en la W1b: esos casos van como `it.fails`.
 *   - La sesión de Supabase con `session_id`/`aal` (molde de wa-s1-account).
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { cookies } from "next/headers";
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
  completeSignup,
  disconnect,
  ensureTemplates,
  getLiveAccountCached,
  getLiveAccountsCached,
  loadAccountView,
  markAccountProblem,
  markAccountProblemFor,
  updateSettings,
  type WaAccountTarget,
} from "@/lib/whatsapp/account-internal";
import { WA_SIGNUP_COOKIE, makeSignupState, newSignupNonce, readSignupState, waSignupExp } from "@/lib/whatsapp/crypto";
import { TEMPLATE_SPECS } from "@/lib/whatsapp/templates";
import { WA_TEMPLATE_KEYS } from "@/lib/whatsapp/types";
import { openSecret, waCredentialAad } from "@/lib/secret-box";
import { ACTIVE_TENANT_COOKIE } from "@/lib/active-tenant-cookie";
import { logger } from "@/lib/logger";
import { ownerClient, createEphemeralTenant, addPractitioner, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { revalidateTagSpy, usePassthroughUnstableCache, useRealUnstableCache } from "@/tests/helpers/integration-setup";
import {
  installFakeGraph,
  connectFakeWhatsApp,
  fakeGraphSignup,
  fakeGraphWaba,
  type FakeWhatsAppAccount,
  type InstalledFakeGraph,
} from "@/tests/helpers/whatsapp-fake";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[GA-WA2-ACC] cuentas de WhatsApp por cuenta: consultorio y número propio", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  let P2: { userId: string; practitionerId: string };
  let fake: InstalledFakeGraph;
  const sess = () => `sess-${uniqueSuffix()}`;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    P = await addPractitioner(db, T);
    P2 = await addPractitioner(db, T);
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  beforeEach(async () => {
    fake = installFakeGraph();
    tok.claims = { session_id: sess(), aal: "aal2" };
    cookies().delete(WA_SIGNUP_COOKIE);
    cookies().set(ACTIVE_TENANT_COOKIE, T.tenantId);
    await db.whatsAppAccount.updateMany({
      where: { tenantId: T.tenantId, status: { not: "DISCONNECTED" } },
      data: { status: "DISCONNECTED", disconnectedAt: new Date(), disconnectedByUserId: "test-ga-wa2-acc" },
    });
    await db.membership.updateMany({ where: { tenantId: T.tenantId, userId: { in: [P.userId, P2.userId] } }, data: { disabledAt: null } });
    await db.notification.deleteMany({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT" } });
    for (const lvl of ["debug", "info", "warn", "error"] as const) vi.spyOn(logger, lvl).mockImplementation(() => undefined);
    revalidateTagSpy.mockClear();
  });

  afterEach(() => {
    fake.uninstall();
    usePassthroughUnstableCache();
    vi.restoreAllMocks();
  });

  const live = () => db.whatsAppAccount.findMany({ where: { tenantId: T.tenantId, status: { not: "DISCONNECTED" } } });
  const pracTarget = (p = P): WaAccountTarget => ({ kind: "practitioner", practitionerId: p.practitionerId });
  /**
   * Cuenta propia ya conectada. `connectFakeWhatsApp` todavía inserta con `practitionerId` NULL (WA2-FAKE lo amplía):
   * se crea ANTES que la del consultorio (parcial `…_tenant_clinic_live_key`) y se le estampa el profesional.
   */
  async function connectOwn(p: { practitionerId: string }, o: Parameters<typeof connectFakeWhatsApp>[2] = {}): Promise<FakeWhatsAppAccount> {
    const a = await connectFakeWhatsApp(db, T, o);
    await db.whatsAppAccount.update({ where: { id: a.accountId }, data: { practitionerId: p.practitionerId } });
    return a;
  }

  /** La cookie del alta tal como la va a emitir `startWhatsAppConnect({ target, coexistence })` (W2). */
  function openSignup(userId: string, target: WaAccountTarget, coexistence = false): string {
    asUser(userId);
    const nonce = newSignupNonce();
    const cookie = makeSignupState({ userId, sessionId: tok.claims!.session_id, tenantId: T.tenantId, nonce, exp: waSignupExp(), target, coexistence });
    cookies().set(WA_SIGNUP_COOKIE, cookie);
    return nonce;
  }

  /**
   * Intercepta la RED (no la función bajo test) para lo que el simulador no arma solo:
   *   - `codeToToken`: un `code` que canjea un token ya emitido (un segundo alta sobre el MISMO WABA: reconectar, o el
   *     profesional que elige en el popup el WABA del consultorio);
   *   - `phones`: reescribe la lista de `/{waba}/phone_numbers` (WABA con 0 o con 2 números).
   */
  function interceptNetwork(o: { codeToToken?: Record<string, string>; phones?: (list: unknown[]) => unknown[] }) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (o.codeToToken && url.includes("/oauth/access_token")) {
        const code = new URL(url).searchParams.get("code") ?? "";
        const t = o.codeToToken[code];
        if (t) return new Response(JSON.stringify({ access_token: t, token_type: "bearer" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const res = await realFetch(input, init);
      if (o.phones && url.includes("/phone_numbers")) {
        const j = (await res.json()) as { data: unknown[] };
        return new Response(JSON.stringify({ data: o.phones(j.data) }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return res;
    }) as typeof fetch;
    return () => void (globalThis.fetch = realFetch);
  }

  // ── Alta ──────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACC1] Alta clásica del número propio: cuenta con `practitionerId`, ACTIVE/DONE, PIN registrado; la del consultorio no se toca.", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    const s = fakeGraphSignup();
    const nonce = openSignup(P.userId, pracTarget());
    const r = await completeSignup({ actor: { userId: P.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, phoneNumberId: s.phoneNumberId, nonce, target: pracTarget() });
    expect(r).toMatchObject({ ok: true, outcome: { status: "ACTIVE", setupStep: "DONE", done: true } });
    if (!r.ok) return;
    const acc = await db.whatsAppAccount.findUniqueOrThrow({ where: { id: r.accountId } });
    expect(acc).toMatchObject({ practitionerId: P.practitionerId, coexistence: false, autoReplyText: true, wabaId: s.wabaId, phoneNumberId: s.phoneNumberId, connectedByUserId: P.userId });
    const cred = await db.whatsAppCredential.findFirstOrThrow({ where: { accountId: acc.id } });
    const pin = openSecret(cred.pinBox, waCredentialAad(acc.id, "pin"));
    expect(fakeGraphWaba(s.wabaId)!.phones[0]).toMatchObject({ registered: true, pin });
    // La del consultorio sigue viva y sin cambios (el reemplazo se acota al MISMO target).
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).toMatchObject({ status: "ACTIVE", practitionerId: null });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { tenantId: T.tenantId, entityId: acc.id, action: "whatsappAccount.connect" } });
    expect(audit.payload).toMatchObject({ target: "practitioner", practitionerId: P.practitionerId, coexistence: false });
    expect(JSON.stringify(audit.payload)).not.toContain(pin);
  });

  // WA2-FAKE (W1b) suma al simulador los números de coexistencia (`is_on_biz_app`, registrados de arranque, `/register`
  // → error). Hasta entonces `GET /{phone}` no trae `is_on_biz_app` y el paso REGISTERED no se puede verificar.
  it.fails("[GA-WA2-ACC2] Coexistencia: 0 llamadas a `/register`, REGISTERED verificado con `GET /{phone}`, `coexistence=true` y `autoReplyText=false`.", async () => {
    const s = fakeGraphSignup();
    const nonce = openSignup(T.userId, { kind: "clinic" }, true);
    const r = await completeSignup({ actor: { userId: T.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, nonce, coexistence: true });
    expect(fake.calls.filter((u) => u.includes("/register"))).toHaveLength(0);
    expect(fake.calls.some((u) => u.includes(`/${s.phoneNumberId}?`) && u.includes("is_on_biz_app"))).toBe(true);
    expect(r).toMatchObject({ ok: true, outcome: { status: "ACTIVE", setupStep: "DONE", done: true } });
    const [acc] = await live();
    expect(acc).toMatchObject({ coexistence: true, autoReplyText: false, practitionerId: null });
    // El PIN aleatorio se sella igual (pinBox NOT NULL) y no se usa.
    const cred = await db.whatsAppCredential.findFirstOrThrow({ where: { accountId: acc.id } });
    expect(openSecret(cred.pinBox, waCredentialAad(acc.id, "pin"))).toMatch(/^[0-9]{6}$/);
  });

  it("[GA-WA2-ACC3] Coexistencia con un número que Meta no muestra en la app: no llama a `/register`, queda en SUBSCRIBED con `coexistence_unverified` y sin aviso de problema.", async () => {
    const s = fakeGraphSignup();
    const nonce = openSignup(T.userId, { kind: "clinic" }, true);
    const r = await completeSignup({ actor: { userId: T.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, phoneNumberId: s.phoneNumberId, nonce, coexistence: true });
    expect(r).toMatchObject({ ok: true, outcome: { status: "SETUP", setupStep: "SUBSCRIBED", done: false, errorCode: "coexistence_unverified" } });
    expect(fake.calls.filter((u) => u.includes("/register"))).toHaveLength(0);
    expect(fake.calls.some((u) => u.includes("is_on_biz_app") && u.includes("platform_type"))).toBe(true);
    const [acc] = await live();
    expect(acc).toMatchObject({ coexistence: true, autoReplyText: false, status: "SETUP", setupStep: "SUBSCRIBED", lastErrorCode: "coexistence_unverified" });
    expect(await db.notification.count({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT" } })).toBe(0);
  });

  it("[GA-WA2-ACC4] FINISH sin `phone_number_id`: el server toma el único número del WABA.", async () => {
    const s = fakeGraphSignup();
    const nonce = openSignup(P.userId, pracTarget());
    const r = await completeSignup({ actor: { userId: P.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, phoneNumberId: null, nonce, target: pracTarget() });
    expect(r).toMatchObject({ ok: true, outcome: { done: true } });
    const [acc] = await live();
    expect(acc).toMatchObject({ practitionerId: P.practitionerId, phoneNumberId: s.phoneNumberId, displayPhone: s.displayPhone });
  });

  it("[GA-WA2-ACC5] FINISH sin número y el WABA con 2 números (o con 0) → `phone_not_in_waba`, nada escrito.", async () => {
    for (const shape of [(l: unknown[]) => [...l, { ...(l[0] as object), id: "29999999999999" }], () => []]) {
      const s = fakeGraphSignup();
      const restore = interceptNetwork({ phones: shape });
      try {
        const nonce = openSignup(P.userId, pracTarget());
        const r = await completeSignup({ actor: { userId: P.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, nonce, target: pracTarget() });
        expect(r).toEqual({ ok: false, error: "phone_not_in_waba" });
      } finally {
        restore();
      }
      expect(await live()).toHaveLength(0);
      expect(fakeGraphWaba(s.wabaId)!.subscribed).toBe(false);
    }
  });

  it("[GA-WA2-ACC6] Un profesional no puede conectar el número (ni el WABA) del consultorio → `in_use`; el consultorio sigue igual.", async () => {
    const clinic = await connectFakeWhatsApp(db, T);
    const restore = interceptNetwork({ codeToToken: { "FAKEWA-CODE-mismo-waba": clinic.token } });
    try {
      const nonce = openSignup(P.userId, pracTarget());
      const r = await completeSignup({ actor: { userId: P.userId, tenantId: T.tenantId }, code: "FAKEWA-CODE-mismo-waba", wabaId: clinic.wabaId, phoneNumberId: clinic.phoneNumberId, nonce, target: pracTarget() });
      expect(r).toEqual({ ok: false, error: "in_use" });
    } finally {
      restore();
    }
    const rows = await live();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: clinic.accountId, status: "ACTIVE", practitionerId: null });
    expect(await db.whatsAppAccount.count({ where: { tenantId: T.tenantId, practitionerId: P.practitionerId, connectedAt: { gte: new Date(Date.now() - 60_000) }, disconnectedByUserId: null } })).toBe(0);
  });

  it("[GA-WA2-ACC7] Reconectar el MISMO número propio (cuenta en REAUTH) reusa la fila y conserva el PIN; Meta acepta el registro.", async () => {
    const own = await connectOwn(P);
    await markAccountProblemFor({ accountId: own.accountId, tenantId: T.tenantId }, "auth", "auth:190");
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own.accountId } })).toMatchObject({ status: "REAUTH_REQUIRED" });
    const restore = interceptNetwork({ codeToToken: { "FAKEWA-CODE-reconectar": own.token } });
    try {
      const nonce = openSignup(P.userId, pracTarget());
      const r = await completeSignup({ actor: { userId: P.userId, tenantId: T.tenantId }, code: "FAKEWA-CODE-reconectar", wabaId: own.wabaId, phoneNumberId: own.phoneNumberId, nonce, target: pracTarget() });
      expect(r).toMatchObject({ ok: true, accountId: own.accountId });
    } finally {
      restore();
    }
    const acc = await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own.accountId } });
    expect(acc).toMatchObject({ practitionerId: P.practitionerId, setupStep: "DONE", lastErrorCode: null });
    const cred = await db.whatsAppCredential.findFirstOrThrow({ where: { accountId: own.accountId } });
    expect(openSecret(cred.pinBox, waCredentialAad(own.accountId, "pin"))).toBe(own.pin);
    expect(fakeGraphWaba(own.wabaId)!.phones[0]).toMatchObject({ registered: true, pin: own.pin });
  });

  it("[GA-WA2-ACC8] El reemplazo se acota al target: un profesional que conecta OTRO número desconecta solo su cuenta anterior.", async () => {
    const other = await connectOwn(P2);
    const mine = await connectOwn(P);
    const clinic = await connectFakeWhatsApp(db, T);
    const s = fakeGraphSignup();
    const nonce = openSignup(P.userId, pracTarget());
    const r = await completeSignup({ actor: { userId: P.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, phoneNumberId: s.phoneNumberId, nonce, target: pracTarget() });
    expect(r).toMatchObject({ ok: true, outcome: { done: true } });
    const byId = new Map((await db.whatsAppAccount.findMany({ where: { tenantId: T.tenantId, id: { in: [clinic.accountId, other.accountId, mine.accountId] } } })).map((a) => [a.id, a]));
    expect(byId.get(clinic.accountId)).toMatchObject({ status: "ACTIVE" });
    expect(byId.get(other.accountId)).toMatchObject({ status: "ACTIVE" });
    expect(byId.get(mine.accountId)).toMatchObject({ status: "DISCONNECTED", disconnectedByUserId: P.userId });
    const now = await live();
    expect(now.map((a) => a.practitionerId).sort()).toEqual([null, P.practitionerId, P2.practitionerId].sort());
  });

  // ── Desconectar ───────────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACC9] `disconnect({ accountId })` corta UNA cuenta (credencial, cola): las otras siguen; el wrapper por tenant corta solo la del consultorio.", async () => {
    const own = await connectOwn(P);
    const own2 = await connectOwn(P2);
    const clinic = await connectFakeWhatsApp(db, T);

    const d = await disconnect({ accountId: own.accountId, tenantId: T.tenantId, byUserId: P.userId });
    expect(d).toMatchObject({ ok: true, accountId: own.accountId });
    expect(await db.whatsAppCredential.count({ where: { accountId: own.accountId } })).toBe(0);
    expect(await db.whatsAppCredential.count({ where: { accountId: clinic.accountId } })).toBe(1);
    expect(fakeGraphWaba(own.wabaId)!.subscribed).toBe(false);
    expect(fakeGraphWaba(clinic.wabaId)!.subscribed).toBe(true);
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).toMatchObject({ status: "ACTIVE" });
    // Otro consultorio no puede desconectar una cuenta ajena pasando su id.
    expect(await disconnect({ accountId: clinic.accountId, tenantId: "otro-tenant", byUserId: P.userId })).toEqual({ ok: false, error: "not_found" });

    // Wrapper deprecado: la del consultorio, nunca la del profesional.
    expect(await disconnect({ tenantId: T.tenantId, byUserId: T.userId })).toMatchObject({ ok: true, accountId: clinic.accountId });
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own2.accountId } })).toMatchObject({ status: "ACTIVE" });
    expect(revalidateTagSpy).toHaveBeenCalled();
  });

  // ── Problemas de la cuenta (D-WA2-14) ─────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACC10] El problema avisa al dueño de la cuenta: la propia → al profesional (Mi WhatsApp); la del consultorio → titulares; 1 por día por cuenta.", async () => {
    const own = await connectOwn(P);
    const clinic = await connectFakeWhatsApp(db, T);

    expect(await markAccountProblemFor({ accountId: own.accountId, tenantId: T.tenantId }, "payment", "payment:131042")).toEqual({ marked: true, notified: true });
    let notes = await db.notification.findMany({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT" } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ userId: P.userId, link: "/configuracion?tab=mi-whatsapp" });
    expect(notes[0].body).toContain("tu cuenta");
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own.accountId } })).toMatchObject({ status: "ACTIVE" });
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own.accountId } })).paymentIssueAt).not.toBeNull();
    expect((await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).paymentIssueAt).toBeNull();

    // Segundo problema de la MISMA cuenta en el día: se marca, no se avisa de nuevo.
    expect(await markAccountProblemFor({ accountId: own.accountId, tenantId: T.tenantId }, "auth", "auth:190")).toEqual({ marked: true, notified: false });
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own.accountId } })).toMatchObject({ status: "REAUTH_REQUIRED" });

    // La del consultorio tiene su propio tope: avisa a los titulares (no al profesional).
    expect(await markAccountProblem(T.tenantId, "account", "account_update")).toEqual({ marked: true, notified: true });
    notes = await db.notification.findMany({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT", link: "/configuracion?tab=whatsapp" } });
    expect(notes.map((n) => n.userId)).toEqual([T.userId]);
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).toMatchObject({ lastErrorCode: "account_update", status: "ACTIVE" });
    expect(await markAccountProblemFor({ accountId: clinic.accountId, tenantId: T.tenantId }, "account", "account_update")).toEqual({ marked: true, notified: false });

    // Clases que no son de la cuenta, o una cuenta de otro consultorio: nada.
    expect(await markAccountProblemFor({ accountId: own.accountId, tenantId: T.tenantId }, "recipient", "recipient:131026")).toEqual({ marked: false, notified: false });
    expect(await markAccountProblemFor({ accountId: own.accountId, tenantId: "otro-tenant" }, "auth", "auth:190")).toEqual({ marked: false, notified: false });

    // Profesional deshabilitado: se marca la cuenta, sin aviso a nadie.
    await db.notification.deleteMany({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT" } });
    await db.membership.updateMany({ where: { tenantId: T.tenantId, userId: P.userId }, data: { disabledAt: new Date() } });
    expect(await markAccountProblemFor({ accountId: own.accountId, tenantId: T.tenantId }, "account", "account_update")).toEqual({ marked: true, notified: false });
    expect(await db.notification.count({ where: { tenantId: T.tenantId, kind: "WHATSAPP_ACCOUNT" } })).toBe(0);
  });

  // ── Plantillas nuevas ─────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACC11] `ensureTemplates(accountId)` da de alta en Meta y en la base solo las que faltan (idempotente).", async () => {
    const acc = await connectFakeWhatsApp(db, T, { templateStatus: "NOT_SUBMITTED" });
    // La cuenta conoce solo las 2 primeras (como una cuenta conectada antes de que existieran las demás).
    await db.whatsAppTemplate.deleteMany({ where: { accountId: acc.accountId, key: { notIn: WA_TEMPLATE_KEYS.slice(0, 2) } } });
    const r = await ensureTemplates(acc.accountId, { tenantId: T.tenantId });
    expect(r).toEqual({ ok: true, templates: WA_TEMPLATE_KEYS.length });
    const w = fakeGraphWaba(acc.wabaId)!;
    for (const k of WA_TEMPLATE_KEYS) expect(w.templates.filter((t) => t.name === TEMPLATE_SPECS[k].name)).toHaveLength(1);
    const creates = fake.calls.filter((u) => u.includes("/message_templates")).length;
    expect(await ensureTemplates(acc.accountId)).toEqual({ ok: true, templates: WA_TEMPLATE_KEYS.length });
    // La segunda vez solo lista: no crea nada.
    expect(fakeGraphWaba(acc.wabaId)!.templates.length).toBe(w.templates.length);
    expect(fake.calls.filter((u) => u.includes("/message_templates")).length).toBe(creates + 1);
    expect(await ensureTemplates(acc.accountId, { tenantId: "otro-tenant" })).toEqual({ ok: false, error: "not_found" });
  });

  // Las 2 de cancelación (D-WA2-7) las sumó WA2-K1 a `WA_TEMPLATE_KEYS` y `TEMPLATE_SPECS`.
  it("[GA-WA2-ACC12] `ensureTemplates` carga las 2 de cancelación en una cuenta conectada con las 5 de antes.", async () => {
    const acc = await connectFakeWhatsApp(db, T);
    await db.whatsAppTemplate.deleteMany({ where: { accountId: acc.accountId, key: { in: ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] } } });
    const r = await ensureTemplates(acc.accountId, { tenantId: T.tenantId });
    expect(r).toEqual({ ok: true, templates: 7 });
    const keys = (await db.whatsAppTemplate.findMany({ where: { accountId: acc.accountId }, select: { key: true } })).map((t) => t.key);
    expect(keys).toEqual(expect.arrayContaining(["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"]));
    const names = fakeGraphWaba(acc.wabaId)!.templates.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["cs_turno_cancelado_v1", "cs_turnos_cancelados_v1"]));
  });

  // ── Cookie del alta ───────────────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACC13] Cookie con otro target u otra modalidad → `expired`, sin canjear el code; un profesional ajeno tampoco pasa.", async () => {
    const s = fakeGraphSignup();
    const cases: { userId: string; opened: [WaAccountTarget, boolean]; asked: [WaAccountTarget, boolean] }[] = [
      { userId: T.userId, opened: [{ kind: "clinic" }, false], asked: [pracTarget(), false] },
      { userId: P.userId, opened: [pracTarget(), false], asked: [{ kind: "clinic" }, false] },
      { userId: P.userId, opened: [pracTarget(), false], asked: [pracTarget(P2), false] },
      { userId: P.userId, opened: [pracTarget(), true], asked: [pracTarget(), false] },
      { userId: T.userId, opened: [{ kind: "clinic" }, false], asked: [{ kind: "clinic" }, true] },
      // Cookie y target coinciden, pero el profesional es de OTRO usuario (D-WA2-4: el Titular no conecta por otro).
      { userId: T.userId, opened: [pracTarget(), false], asked: [pracTarget(), false] },
    ];
    for (const c of cases) {
      const nonce = openSignup(c.userId, c.opened[0], c.opened[1]);
      const r = await completeSignup({ actor: { userId: c.userId, tenantId: T.tenantId }, code: s.code, wabaId: s.wabaId, phoneNumberId: s.phoneNumberId, nonce, target: c.asked[0], coexistence: c.asked[1] });
      expect(r).toEqual({ ok: false, error: "expired" });
      expect(cookies().get(WA_SIGNUP_COOKIE)?.value || null).toBeNull();
    }
    expect(fake.calls.some((u) => u.includes("/oauth/access_token"))).toBe(false);
    expect(await live()).toHaveLength(0);

    // A nivel de la cookie: el motivo es `other_target`; una cookie de antes de WA2 (sin k/p/f) vale como consultorio.
    const base = { userId: "user_1", sessionId: "sess_1", tenantId: "ten_1" };
    const nonce = newSignupNonce();
    const own = makeSignupState({ ...base, nonce, exp: waSignupExp(), target: { kind: "practitioner", practitionerId: "prac_1" } });
    expect(readSignupState(own, { ...base, nonce })).toEqual({ error: "other_target" });
    expect(readSignupState(own, { ...base, nonce, target: { kind: "practitioner", practitionerId: "prac_1" } })).toMatchObject({ target: { kind: "practitioner", practitionerId: "prac_1" }, coexistence: false });
    const legacy = makeSignupState({ ...base, nonce, exp: waSignupExp() });
    expect(readSignupState(legacy, { ...base, nonce })).toMatchObject({ target: { kind: "clinic" }, coexistence: false });
  });

  // ── Cache por cuenta (C-WA2-1) ────────────────────────────────────────────────────────────────────────────────

  it("[GA-WA2-ACC14] `getLiveAccountsCached`: consultorio + por profesional, 0 sentencias en caliente; la membresía deshabilitada excluye la cuenta; las lecturas por target no mezclan cuentas.", async () => {
    const own = await connectOwn(P, { autoReminder: false });
    await db.whatsAppAccount.update({ where: { id: own.accountId }, data: { coexistence: true } });
    const clinic = await connectFakeWhatsApp(db, T);

    const cache = useRealUnstableCache();
    const a = await getLiveAccountsCached(T.tenantId);
    expect(a.clinic).toMatchObject({ id: clinic.accountId, practitionerId: null, coexistence: false });
    expect(a.byPractitioner[P.practitionerId]).toMatchObject({ id: own.accountId, practitionerId: P.practitionerId, coexistence: true, autoReminder: false, practitionerActive: true });
    expect(Object.keys(a.byPractitioner)).toEqual([P.practitionerId]);
    expect(cache.keyParts.some((k) => k.includes("whatsapp:live-accounts:v2"))).toBe(true);
    // En caliente no lee la base: un cambio por fuera del módulo (sin revalidar el tag) no se ve hasta que vence.
    await db.whatsAppAccount.update({ where: { id: own.accountId }, data: { autoReminder: true } });
    expect(await getLiveAccountsCached(T.tenantId)).toEqual(a);
    expect(await getLiveAccountCached(T.tenantId)).toEqual(a.clinic);
    await db.whatsAppAccount.update({ where: { id: own.accountId }, data: { autoReminder: false } });
    usePassthroughUnstableCache();

    // Membresía deshabilitada: la cuenta propia deja de ser remitente; la del consultorio sigue.
    await db.membership.updateMany({ where: { tenantId: T.tenantId, userId: P.userId }, data: { disabledAt: new Date() } });
    const b = await getLiveAccountsCached(T.tenantId);
    expect(b.byPractitioner).toEqual({});
    expect(b.clinic).toMatchObject({ id: clinic.accountId });

    // Las lecturas/escrituras por target no tocan la otra cuenta (antes `updateMany` por tenant las cambiaba todas).
    expect(await updateSettings({ tenantId: T.tenantId, patch: { autoReplyText: false } })).toEqual({ ok: true, changed: true });
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: own.accountId } })).toMatchObject({ autoReplyText: true });
    expect(await updateSettings({ tenantId: T.tenantId, accountId: own.accountId, patch: { autoReminder: true } })).toEqual({ ok: true, changed: true });
    expect(await db.whatsAppAccount.findUniqueOrThrow({ where: { id: clinic.accountId } })).toMatchObject({ autoReplyText: false, autoReminder: true });
    expect(await loadAccountView(T.tenantId)).toMatchObject({ id: clinic.accountId });
    expect(await loadAccountView(T.tenantId, pracTarget())).toMatchObject({ id: own.accountId });
    // P2 no tiene cuenta viva (a lo sumo la última desconectada de otro caso, que el panel muestra como «Desconectado»).
    expect([null, "DISCONNECTED"]).toContain((await loadAccountView(T.tenantId, pracTarget(P2)))?.status ?? null);
  });
});

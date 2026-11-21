/**
 * GA SET-3A · cambiar el email de acceso (C-SET15 pedido, C-SET16 token, C-SET17 confirmación con sesión, C-SET18 libro;
 * corte de TODAS las sesiones en el acto, M42b), contra Postgres en los dos roles (`kinesoft_app` y owner).
 *
 * Símbolos REALES: las actions de lib/account-security.ts y el núcleo de SET-3K. Se mockea solo lo externo: GoTrue (fake
 * `tests/helpers/gotrue-fake.ts`, [S20]/[S21]), las cookies y el despacho del mail (el sink de EmailLog corre). El
 * link sale del TEXTO del mail, como lo vería la persona.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
});

const SECRET = "integration-ga-set-3a-secret-not-a-real-key-0123456789";
const URL_PUB = "https://ga-set-3a.supabase.co";

type Store = { __jar?: Map<string, string> };
const h = vi.hoisted(() => ({
  fake: null as unknown as import("@/tests/helpers/gotrue-fake").GotrueFake,
  jar: null as unknown as import("@/tests/helpers/gotrue-fake").GotrueFakeJar,
  clock: { ms: Date.now() },
}));

vi.mock("next/headers", async () => {
  const { requestAsyncStorage } = await import("next/dist/client/components/request-async-storage.external");
  const fallback = new Map<string, string>();
  const jar = () => ((requestAsyncStorage.getStore() as Store | undefined)?.__jar ?? fallback) as Map<string, string>;
  return {
    cookies: () => ({
      get: (name: string) => (jar().has(name) ? { name, value: jar().get(name)! } : undefined),
      getAll: () => [...jar().entries()].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void jar().set(name, value),
      delete: (name: string) => void jar().delete(name),
      has: (name: string) => jar().has(name),
    }),
    headers: () => new Headers({ "x-request-id": "ga-set-3a", "user-agent": "vitest", "x-forwarded-for": "10.3.3.1" }),
  };
});

vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: () => h.fake.cookieClient(h.jar) }));

const over = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  const env = new Proxy(actual.env, {
    get: (t, k: string) => (k in over.values ? over.values[k] : (t as Record<string, unknown>)[k]),
  });
  return { ...actual, env };
});

import { randomUUID } from "node:crypto";
import { requestAsyncStorage } from "next/dist/client/components/request-async-storage.external";
import type { PrismaClient } from "@prisma/client";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __setPasswordCheckClientForTests } from "@/lib/identity/password-check";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/session-user";
import { makeTwoFactorProofValue, STEP_UP_COOKIE, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { ownerClient } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};
const mailsOf = (kind: string) => mail.sent.filter((m) => m.kind === kind);

/** Un request de Next: store propio (memos) y sus cookies; devuelve también cómo quedaron. */
async function inRequest<T>(fn: () => Promise<T>, cookies: Record<string, string> = {}): Promise<{ r: T; jar: Map<string, string> }> {
  const jar = new Map(Object.entries(cookies));
  const r = await requestAsyncStorage.run({ __jar: jar } as never, fn);
  return { r, jar };
}

const sidOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).session_id as string;
const iatOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).iat as number;

/** Corre el reloj del GoTrue falso (los `iat` son por segundo: el corte de «las otras» es el `iat` del token renovado). */
const advance = (s: number) => {
  h.clock.ms += s * 1000;
};

let db: PrismaClient;
const users: string[] = [];

/** Cuenta con perfil en Postgres y usuario en el GoTrue falso (mismo id). */
async function newUser(o: { password?: string | null; providers?: string[]; emailMethod?: boolean; totp?: boolean } = {}) {
  const id = randomUUID();
  const email = `${id.slice(0, 8)}@ga-set-3a.test`;
  await db.userProfile.create({
    data: { id, email, fullName: "Cuenta Prueba", twoFactorEmail: !!o.emailMethod, twoFactorTotp: !!o.totp },
  });
  users.push(id);
  const now = new Date().toISOString();
  h.fake.users.set(id, {
    id,
    email,
    emailConfirmedAt: now,
    lastSignInAt: null,
    createdAt: now,
    bannedUntil: null,
    password: o.password === undefined ? "Clave-1234" : o.password,
    fullName: null,
    ...(o.providers ? { providers: o.providers } : {}),
  });
  if (o.totp) h.fake.factors.set(id, [{ id: `f-${id.slice(0, 6)}`, factorType: "totp", status: "verified" }]);
  return { id, email };
}

/** Abre «esta» sesión (y la deja en la cookie del cliente). Con 2FA, `proof` = la prueba de sesión; `stepUp` = fresco. */
function signIn(userId: string, o: { proof?: boolean; stepUp?: boolean } = {}) {
  const s = h.fake.openSession(userId);
  h.jar = h.fake.newJar(s);
  const sid = sidOf(s.access_token);
  const cookies: Record<string, string> = {};
  if (o.proof) cookies[TWO_FACTOR_COOKIE] = makeTwoFactorProofValue("session", userId, sid);
  if (o.stepUp) cookies[STEP_UP_COOKIE] = makeTwoFactorProofValue("step_up", userId, sid);
  return { ...s, sid, cookies };
}

async function lastEvent(userId: string, kind: string) {
  return db.userSecurityEvent.findFirst({ where: { userId, kind }, orderBy: { createdAt: "desc" }, select: { payload: true } });
}

/** ¿Este token todavía entra a la app? (en un request propio, con el corte de M42b) */
async function tokenEnters(s: { access_token: string; refresh_token: string }): Promise<boolean> {
  const saved = h.jar;
  h.jar = h.fake.newJar(s);
  try {
    return (await inRequest(() => getSessionUser())).r !== null;
  } finally {
    h.jar = saved;
  }
}

function setupSuite() {
  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    __setAuthAdminForTests(null);
    __setPasswordCheckClientForTests(null);
    __setEmailTransportForTests(null);
    if (!db) return;
    if (users.length) {
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      await db.emailLog.deleteMany({ where: { entityId: { in: users } } });
      await db.patient.deleteMany({ where: { userId: { in: users } } });
      await db.userPreferences.deleteMany({ where: { userId: { in: users } } });
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db.$disconnect();
  });
  beforeEach(() => {
    over.values = { SUPABASE_JWT_SECRET: SECRET, NEXT_PUBLIC_SUPABASE_URL: URL_PUB, NEXT_PUBLIC_APP_URL: "https://app.ga-set-3a.test" };
    h.clock.ms = Date.now();
    h.fake = new GotrueFake({ jwtSecret: SECRET, jwtIssuer: `${URL_PUB}/auth/v1`, now: () => new Date(h.clock.ms) });
    h.jar = h.fake.newJar();
    __setAuthAdminForTests(h.fake);
    __setPasswordCheckClientForTests(() => h.fake.passwordCheckClient());
    __setEmailTransportForTests(mail.transport);
    __rateLimitInternals.reset();
    mail.sent.length = 0;
  });
}

import { cancelOwnEmailChange, confirmOwnEmailChange, getAccountSecurityOverview, requestOwnEmailChange, sendOwnPasswordSetupLink } from "@/lib/account-security";
import { ACCOUNT_COPY, EMAIL_CHANGE_CONFIRM_PATH } from "@/lib/account-security-types";
import { createEphemeralTenant, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

/** El token del link del último `email_change_confirm` (del texto del mail). */
function lastConfirmToken(): string {
  const m = [...mailsOf("email_change_confirm")].reverse()[0];
  const hit = m?.text.match(new RegExp(`${EMAIL_CHANGE_CONFIRM_PATH.replace(/\//g, "\\/")}\\?t=([A-Za-z0-9._%-]+)`));
  if (!hit) throw new Error("no hay mail de confirmación");
  return decodeURIComponent(hit[1]);
}

const masked = (e: string) => `${e[0]}***@${e.slice(e.lastIndexOf("@") + 1)}`;

describe.skipIf(!RUN)("[GA-SET-3A] cambiar el email de acceso (C-SET15, C-SET17)", () => {
  setupSuite();
  let T: EphemeralTenant | null = null;
  afterAll(async () => {
    await T?.cleanup();
  });

  it("[GA-SET-3A-7] pedido libre: link al nuevo, aviso al actual, evento sin `b`; nada cambia todavía", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const to = `nuevo-${u.id.slice(0, 6)}@otro.test`;
    const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), me.cookies);
    expect(r).toEqual({ ok: true, data: { sentTo: masked(to), expiresInS: 3600 } });
    expect(mailsOf("email_change_confirm").map((m) => m.to)).toEqual([to]);
    expect(mailsOf("email_change_requested").map((m) => m.to)).toEqual([u.email]);
    expect(mailsOf("email_change_blocked")).toHaveLength(0);
    // Al buzón viejo, el nuevo ENMASCARADO.
    expect(mailsOf("email_change_requested")[0].text).toContain(masked(to));
    expect(mailsOf("email_change_requested")[0].text).not.toContain(to);
    const ev = await lastEvent(u.id, "account.email_change_requested");
    expect(ev?.payload).toMatchObject({ to: masked(to) });
    expect((ev?.payload as Record<string, unknown>).b).toBeUndefined();
    expect(JSON.stringify(ev?.payload)).not.toContain(to);
    expect(h.fake.users.get(u.id)!.email).toBe(u.email);
    const ov = await inRequest(() => getAccountSecurityOverview(), me.cookies);
    expect(ov.r).toMatchObject({ ok: true, data: { email: u.email, canChangeEmail: true, pendingEmailChange: { toMasked: masked(to) } } });
  });

  it("[GA-SET-3A-8] email tomado: MISMA respuesta, sin token, mail de bloqueo al pedido y el mismo aviso al actual", async () => {
    const owner = await newUser();
    const u = await newUser();
    const me = signIn(u.id);
    const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: owner.email.toUpperCase(), currentPassword: "Clave-1234" }), me.cookies);
    expect(r).toEqual({ ok: true, data: { sentTo: masked(owner.email), expiresInS: 3600 } });
    expect(mailsOf("email_change_confirm")).toHaveLength(0);
    expect(mailsOf("email_change_blocked").map((m) => m.to)).toEqual([owner.email]);
    expect(mailsOf("email_change_requested").map((m) => m.to)).toEqual([u.email]);
    expect((await lastEvent(u.id, "account.email_change_requested"))?.payload).toMatchObject({ b: 1 });
    // También figura como pendiente (C-SET15.7).
    const ov = await inRequest(() => getAccountSecurityOverview(), me.cookies);
    expect(ov.r).toMatchObject({ ok: true, data: { pendingEmailChange: { toMasked: masked(owner.email) } } });
  });

  it("[GA-SET-3A-9] tope por buzón destino (3 por hora), aunque lo pidan cuentas distintas", async () => {
    const to = `buzon-${randomUUID().slice(0, 6)}@tercero.test`;
    const a = await newUser();
    const sa = signIn(a.id);
    for (let i = 0; i < 3; i++) {
      const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), sa.cookies);
      expect(r.ok).toBe(true);
    }
    const b = await newUser();
    const sb = signIn(b.id);
    const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), sb.cookies);
    expect(r.ok).toBe(false);
    expect(mailsOf("email_change_confirm")).toHaveLength(3);
  });

  it("[GA-SET-3A-10] confirmar con la sesión de OTRA cuenta: rechazo con el mensaje único y nada cambia", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const to = `nuevo-${u.id.slice(0, 6)}@otro.test`;
    await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), me.cookies);
    const token = lastConfirmToken();
    const intruder = await newUser();
    const si = signIn(intruder.id);
    const { r } = await inRequest(() => confirmOwnEmailChange({ token }), si.cookies);
    expect(r).toEqual({ ok: false, error: ACCOUNT_COPY.linkInvalid });
    expect(h.fake.users.get(u.id)!.email).toBe(u.email);
    expect(h.fake.users.get(intruder.id)!.email).toBe(intruder.email);
    expect(await tokenEnters(si)).toBe(true);
  });

  it("[GA-SET-3A-11/12] confirmar bien: Auth y perfil con el nuevo, evento, dos mails, TODAS las sesiones cortadas; el link no sirve dos veces", async () => {
    const u = await newUser();
    const other = h.fake.openSession(u.id);
    const me = signIn(u.id);
    const to = `nuevo-${u.id.slice(0, 6)}@otro.test`;
    await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), me.cookies);
    const token = lastConfirmToken();
    mail.sent.length = 0;
    const { r, jar } = await inRequest(() => confirmOwnEmailChange({ token }), { ...me.cookies, "sb-ga-auth-token": "x" });
    expect(r).toEqual({ ok: true, data: { redirectTo: "/login?reason=email_changed" } });
    expect(h.fake.users.get(u.id)!.email).toBe(to);
    expect((await db.userProfile.findUniqueOrThrow({ where: { id: u.id }, select: { email: true } })).email).toBe(to);
    expect((await lastEvent(u.id, "account.email_changed"))?.payload).toMatchObject({ from: masked(u.email), to: masked(to) });
    const changed = mailsOf("email_changed");
    expect(changed.map((m) => m.to).sort()).toEqual([to, u.email].sort());
    expect(changed.find((m) => m.to === u.email)!.text).toContain(masked(to));
    expect(changed.find((m) => m.to === u.email)!.text).not.toContain(to);
    expect(await tokenEnters(me)).toBe(false);
    expect(await tokenEnters(other)).toBe(false);
    expect(h.fake.sessionOfToken(me.access_token)).toBeNull();
    expect(jar.get("sb-ga-auth-token")).toBe("");
    // Vuelve a entrar con el nuevo y prueba el mismo link: muerto (la huella `f` ya no coincide).
    advance(3);
    const again = signIn(u.id);
    const second = await inRequest(() => confirmOwnEmailChange({ token }), again.cookies);
    expect(second.r).toEqual({ ok: false, error: ACCOUNT_COPY.linkInvalid });
    expect(h.fake.users.get(u.id)!.email).toBe(to);
  });

  it("[GA-SET-3A-13] un pedido nuevo invalida el anterior; cancelar también", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    await inRequest(() => requestOwnEmailChange({ newEmail: `uno-${u.id.slice(0, 6)}@otro.test`, currentPassword: "Clave-1234" }), me.cookies);
    const first = lastConfirmToken();
    const second = `dos-${u.id.slice(0, 6)}@otro.test`;
    await inRequest(() => requestOwnEmailChange({ newEmail: second, currentPassword: "Clave-1234" }), me.cookies);
    const secondToken = lastConfirmToken();
    expect((await inRequest(() => confirmOwnEmailChange({ token: first }), me.cookies)).r).toEqual({ ok: false, error: ACCOUNT_COPY.linkInvalid });
    expect((await inRequest(() => cancelOwnEmailChange(), me.cookies)).r).toEqual({ ok: true, data: { cancelled: true } });
    expect((await inRequest(() => cancelOwnEmailChange(), me.cookies)).r).toEqual({ ok: true, data: { cancelled: false } });
    expect((await inRequest(() => confirmOwnEmailChange({ token: secondToken }), me.cookies)).r).toEqual({ ok: false, error: ACCOUNT_COPY.linkInvalid });
    expect(h.fake.users.get(u.id)!.email).toBe(u.email);
  });

  it("[GA-SET-3A-14] el único del perfil choca (P2002, carrera): Auth vuelve al email viejo y responde el mensaje único", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const to = `carrera-${u.id.slice(0, 6)}@otro.test`;
    await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), me.cookies);
    const token = lastConfirmToken();
    // Otra cuenta toma ese email en el perfil JUSTO entre el chequeo de «libre» y la tx del perfil.
    const racer = randomUUID();
    const orig = h.fake.updateUserById.bind(h.fake);
    let raced = false;
    h.fake.updateUserById = (async (id: string, p: Parameters<typeof orig>[1]) => {
      if (!raced && p.email === to) {
        raced = true;
        await db.userProfile.create({ data: { id: racer, email: to, fullName: "Carrera" } });
        users.push(racer);
      }
      return orig(id, p);
    }) as typeof h.fake.updateUserById;
    const { r } = await inRequest(() => confirmOwnEmailChange({ token }), me.cookies);
    expect(r).toEqual({ ok: false, error: ACCOUNT_COPY.linkInvalid });
    expect(h.fake.users.get(u.id)!.email).toBe(u.email);
    expect((await db.userProfile.findUniqueOrThrow({ where: { id: u.id }, select: { email: true } })).email).toBe(u.email);
    expect((await lastEvent(u.id, "account.email_change_failed"))?.payload).toMatchObject({ reason: "taken" });
    expect(mailsOf("email_changed")).toHaveLength(0);
    expect(await tokenEnters(me)).toBe(true);
  });

  it("[GA-SET-3A-15] el email de un paciente con portal cuenta como tomado (staff ≠ paciente)", async () => {
    T = await createEphemeralTenant(db);
    const patientUser = await newUser();
    const portalEmail = `portal-${patientUser.id.slice(0, 6)}@paciente.test`;
    await db.patient.create({ data: { tenantId: T.tenantId, firstName: "Paz", lastName: "Portal", email: portalEmail, userId: patientUser.id } });
    const u = await newUser();
    const me = signIn(u.id);
    const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: portalEmail, currentPassword: "Clave-1234" }), me.cookies);
    expect(r).toEqual({ ok: true, data: { sentTo: masked(portalEmail), expiresInS: 3600 } });
    expect(mailsOf("email_change_confirm")).toHaveLength(0);
    expect(mailsOf("email_change_blocked").map((m) => m.to)).toEqual([portalEmail]);
    // Y la cuenta del paciente no cambia su email de acceso desde acá.
    const sp = signIn(patientUser.id);
    const own = await inRequest(() => requestOwnEmailChange({ newEmail: `x-${patientUser.id.slice(0, 6)}@otro.test`, currentPassword: "Clave-1234" }), sp.cookies);
    expect(own.r).toMatchObject({ ok: false });
  });

  it("[GA-SET-3A-16] cuenta con Google: no cambia el email; «crear contraseña» manda el link de recuperación a SU email", async () => {
    const u = await newUser({ password: null, providers: ["google"] });
    const me = signIn(u.id);
    const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: `x-${u.id.slice(0, 6)}@otro.test`, currentPassword: "lo-que-sea1" }), me.cookies);
    expect(r).toEqual({ ok: false, error: ACCOUNT_COPY.oauthEmail("google") });
    expect(mail.sent).toHaveLength(0);
    expect(await lastEvent(u.id, "account.email_change_requested")).toBeNull();
    const ov = await inRequest(() => getAccountSecurityOverview(), me.cookies);
    expect(ov.r).toMatchObject({ ok: true, data: { canChangeEmail: false, oauthProviders: ["google"] } });
    const link = await inRequest(() => sendOwnPasswordSetupLink(), me.cookies);
    expect(link.r).toEqual({ ok: true, data: { sentTo: masked(u.email) } });
    expect(mailsOf("password_reset").map((m) => m.to)).toEqual([u.email]);
  });
});

/**
 * GA C7 · fixer del cierre de la corrida 7 (SET): C7-QA-4, C7-ZA-1..5, C7-ZA-9, contra Postgres en los dos roles.
 * Mismo arnés que `ga-set-3a-email.test.ts` (GoTrue falso de `tests/helpers/gotrue-fake.ts`, cookies y mail mockeados;
 * las actions y el núcleo de SET-3K son los REALES).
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
  const email = `${id.slice(0, 8)}@ga-c7-zf.test`;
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


import { prismaService } from "@/lib/db";
import {
  changeOwnPassword,
  confirmOwnEmailChange,
  getAccountSecurityOverview,
  requestOwnEmailChange,
  signOutOtherSessions,
} from "@/lib/account-security";
import { updatePasswordWithRecoverySession } from "@/lib/auth";
import { RECOVERY_COOKIE, makeRecoveryCookieValue } from "@/lib/recovery-cookie";
import { resolveTwoFactorSession } from "@/lib/two-factor-step-up";
import { ACCOUNT_COPY, EMAIL_CHANGE_CONFIRM_PATH } from "@/lib/account-security-types";
import { createEphemeralTenant, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

function lastConfirmToken(): string {
  const m = [...mailsOf("email_change_confirm")].reverse()[0];
  const hit = m?.text.match(new RegExp(`${EMAIL_CHANGE_CONFIRM_PATH.replace(/\//g, "\\/")}\\?t=([A-Za-z0-9._%-]+)`));
  if (!hit) throw new Error("no hay mail de confirmación");
  return decodeURIComponent(hit[1]);
}

/** El corte de sesiones (la tx de `revokeSessionsInTx`) falla: toda `$transaction` del canal service tira. */
function failServiceTx() {
  return vi.spyOn(prismaService, "$transaction").mockImplementation((() => Promise.reject(new Error("db caída"))) as never);
}

describe.skipIf(!RUN)("[GA-C7-ZF] cierre de la corrida 7", () => {
  setupSuite();
  let T: EphemeralTenant | null = null;
  afterAll(async () => {
    await T?.cleanup();
  });

  it("[GA-C7-ZF-1] (ZA-2) si el sello del corte falla, «Cerrar las otras» NO dice «cerramos»: othersClosed false", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const spy = failServiceTx();
    try {
      const { r } = await inRequest(() => signOutOtherSessions(), me.cookies);
      expect(r).toEqual({ ok: true, data: { othersClosed: false, sessionKept: true } });
    } finally {
      spy.mockRestore();
    }
  });

  it("[GA-C7-ZF-2] (ZA-2) cambio de contraseña con el sello del corte caído: othersClosed false (la pantalla ofrece reintentar)", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const spy = failServiceTx();
    try {
      const { r } = await inRequest(() => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }), me.cookies);
      expect(r).toEqual({ ok: true, data: { sessionKept: true, othersClosed: false } });
    } finally {
      spy.mockRestore();
    }
  });

  it("[GA-C7-ZF-3] (ZA-1/QA-3) el resumen dice POR QUÉ no se puede cambiar el email: oauth, portal o unknown", async () => {
    const g = await newUser({ password: null, providers: ["google"] });
    const gs = signIn(g.id);
    const og = await inRequest(() => getAccountSecurityOverview(), gs.cookies);
    expect(og.r.ok && og.r.data).toMatchObject({ canChangeEmail: false, emailLocked: "oauth", oauthProviders: ["google"] });

    T = await createEphemeralTenant(db);
    const p = await newUser();
    await db.patient.create({ data: { tenantId: T.tenantId, firstName: "Paz", lastName: "Portal", email: p.email, userId: p.id } });
    const ps = signIn(p.id);
    const op = await inRequest(() => getAccountSecurityOverview(), ps.cookies);
    expect(op.r.ok && op.r.data).toMatchObject({ canChangeEmail: false, emailLocked: "portal" });

    const k = await newUser();
    const ks = signIn(k.id);
    const spy = vi.spyOn(h.fake, "getUser").mockResolvedValue({ ok: false, code: "network" } as never);
    try {
      const ok = await inRequest(() => getAccountSecurityOverview(), ks.cookies);
      expect(ok.r.ok && ok.r.data).toMatchObject({ canChangeEmail: false, emailLocked: "unknown" });
    } finally {
      spy.mockRestore();
    }
    const free = await inRequest(() => getAccountSecurityOverview(), ks.cookies);
    expect(free.r.ok && free.r.data).toMatchObject({ canChangeEmail: true, emailLocked: null });
  });

  it("[GA-C7-ZF-4] (QA-4) con 2FA: después de «Guardar contraseña» la sesión actual sigue verificada (no va a /verificar-acceso)", async () => {
    const u = await newUser({ emailMethod: true });
    advance(2);
    const me = signIn(u.id, { proof: true, stepUp: true });
    advance(5);
    const { r, jar } = await inRequest(() => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }), me.cookies);
    expect(r).toEqual({ ok: true, data: { sessionKept: true, othersClosed: true } });
    // El request siguiente, con la cookie renovada y las cookies que dejó la action: la 2FA sigue hecha.
    const next = await inRequest(() => resolveTwoFactorSession(), Object.fromEntries(jar));
    expect(next.r).not.toBeNull();
    expect(next.r!.state).not.toBe("required");
    expect(next.r!.sessionId).toBe(me.sid);
  });

  it("[GA-C7-ZF-5] (ZA-4) cambio de email: si GoTrue no revoca todas (dos intentos), el evento del corte dice othersClosed false", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const to = `nuevo-${u.id.slice(0, 6)}@otro.test`;
    await inRequest(() => requestOwnEmailChange({ newEmail: to, currentPassword: "Clave-1234" }), me.cookies);
    const token = lastConfirmToken();
    const spy = vi.spyOn(h.fake, "signOut").mockResolvedValue({ ok: false, code: "network" } as never);
    try {
      const { r } = await inRequest(() => confirmOwnEmailChange({ token }), me.cookies);
      expect(r).toEqual({ ok: true, data: { redirectTo: "/login?reason=email_changed" } });
      expect(spy).toHaveBeenCalledTimes(2);
      expect((await lastEvent(u.id, "account.sessions_revoked"))?.payload).toEqual({ scope: "global", via: "email_change", othersClosed: false });
    } finally {
      spy.mockRestore();
    }
    // Con GoTrue bien, una sola llamada y othersClosed true.
    const v = await newUser();
    const vs = signIn(v.id);
    await inRequest(() => requestOwnEmailChange({ newEmail: `n2-${v.id.slice(0, 6)}@otro.test`, currentPassword: "Clave-1234" }), vs.cookies);
    const ok = await inRequest(() => confirmOwnEmailChange({ token: lastConfirmToken() }), vs.cookies);
    expect(ok.r.ok).toBe(true);
    expect((await lastEvent(v.id, "account.sessions_revoked"))?.payload).toEqual({ scope: "global", via: "email_change", othersClosed: true });
  });

  it("[GA-C7-ZF-6] (ZA-5) la actividad muestra «Cerraste las otras sesiones» solo por el botón (no duplica el cambio de contraseña)", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    advance(2);
    await inRequest(() => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }), me.cookies);
    const cookies = { ...me.cookies };
    const a = await inRequest(() => getAccountSecurityOverview(), cookies);
    const kindsA = a.r.ok ? a.r.data.twoFactor.events.map((e) => e.kind) : [];
    expect(kindsA).toContain("account.password_changed");
    expect(kindsA).not.toContain("account.sessions_revoked");
    advance(2);
    await inRequest(() => signOutOtherSessions(), cookies);
    const b = await inRequest(() => getAccountSecurityOverview(), cookies);
    const kindsB = b.r.ok ? b.r.data.twoFactor.events.map((e) => e.kind) : [];
    expect(kindsB.filter((k) => k === "account.sessions_revoked")).toHaveLength(1);
  });

  it("[GA-C7-ZF-7] (ZA-9) el tope del pedido de email cuenta ANTES de la elegibilidad; el resumen tiene tope suave", async () => {
    const g = await newUser({ password: null, providers: ["google"] });
    const gs = signIn(g.id);
    const msgs: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { r } = await inRequest(() => requestOwnEmailChange({ newEmail: `x${i}@otro.test`, currentPassword: "x" }), gs.cookies);
      msgs.push(r.ok ? "ok" : r.error);
    }
    expect(msgs.slice(0, 3).every((m) => m === ACCOUNT_COPY.oauthEmail("google"))).toBe(true);
    expect(msgs[3]).not.toBe(ACCOUNT_COPY.oauthEmail("google"));

    const u = await newUser();
    const me = signIn(u.id);
    let last: { ok: boolean } = { ok: true };
    for (let i = 0; i < 31; i++) last = (await inRequest(() => getAccountSecurityOverview(), me.cookies)).r;
    expect(last.ok).toBe(false);
  });

  it("[GA-C7-ZF-8] (ZA-3) /reset por la rama [S28]: también revoca en GoTrue con el token de la sesión", async () => {
    const u = await newUser({ totp: true, emailMethod: true });
    const me = signIn(u.id, { proof: true, stepUp: true });
    const before = h.fake.calls.filter((c) => c.method === "signOut").length;
    const { r } = await inRequest(
      () => updatePasswordWithRecoverySession({ password: "Nueva-5678" }).catch((e: unknown) => ({ redirected: String((e as Error).message ?? e) })),
      { ...me.cookies, [RECOVERY_COOKIE]: makeRecoveryCookieValue(u.id) }
    );
    expect(h.fake.users.get(u.id)!.password).toBe("Nueva-5678");
    expect(r).toMatchObject({ redirected: expect.stringContaining("NEXT_REDIRECT") });
    expect(h.fake.calls.filter((c) => c.method === "signOut").length).toBe(before + 1);
    expect((await lastEvent(u.id, "account.sessions_revoked"))?.payload).toMatchObject({ scope: "global", othersClosed: true });
  });
});

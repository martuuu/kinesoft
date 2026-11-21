/**
 * GA SET-3A · `signOutOtherSessions` (C-SET19; enmienda del 21-nov: en el acto con M42b) y la sesión de las siete
 * actions (C-SET11: GoTrue la valida, sin la 2FA pendiente), contra Postgres en los dos roles.
 *
 * Símbolos REALES de lib/account-security.ts y del núcleo de SET-3K; GoTrue es el fake (`tests/helpers/gotrue-fake.ts`).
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

import {
  cancelOwnEmailChange,
  changeOwnPassword,
  confirmOwnEmailChange,
  getAccountSecurityOverview,
  requestOwnEmailChange,
  sendOwnPasswordSetupLink,
  signOutOtherSessions,
} from "@/lib/account-security";
import { ACCOUNT_COPY } from "@/lib/account-security-types";

describe.skipIf(!RUN)("[GA-SET-3A] sesiones (C-SET19 con el corte en el acto) y la sesión de toda action (C-SET11)", () => {
  setupSuite();

  it("[GA-SET-3A-17] «Cerrar sesión en los otros dispositivos»: evento, las otras afuera en el acto, esta sigue con su 2FA", async () => {
    const u = await newUser({ emailMethod: true });
    const other = h.fake.openSession(u.id);
    advance(5);
    const me = signIn(u.id, { proof: true });
    advance(5);
    const { r, jar } = await inRequest(() => signOutOtherSessions(), me.cookies);
    expect(r).toEqual({ ok: true, data: { othersClosed: true, sessionKept: true } });
    expect((await lastEvent(u.id, "account.sessions_revoked"))?.payload).toEqual({ scope: "others", via: "button", othersClosed: true });
    expect(await tokenEnters(other)).toBe(false);
    expect(h.fake.refresh(other.refresh_token)).toBeNull();
    // Esta: renovada con el mismo session_id; la prueba de 2FA (`kine_2fa`) sigue en la cookie y sigue valiendo.
    expect(sidOf(h.jar.session!.access_token)).toBe(me.sid);
    expect(await tokenEnters(h.jar.session!)).toBe(true);
    expect(jar.get(TWO_FACTOR_COOKIE)).toBe(me.cookies[TWO_FACTOR_COOKIE]);
    const ov = await inRequest(() => getAccountSecurityOverview(), me.cookies);
    expect(ov.r.ok).toBe(true);
    // Tope: 5 cada 10 minutos.
    for (let i = 0; i < 4; i++) await inRequest(() => signOutOtherSessions(), me.cookies);
    const capped = await inRequest(() => signOutOtherSessions(), me.cookies);
    expect(capped.r.ok).toBe(false);
  });

  it("[GA-SET-3A-18] ninguna action anda con una sesión que GoTrue ya no reconoce (ni con la 2FA pendiente)", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    // Cerrada en GoTrue desde otro lado: el JWT local sigue firmado y sin vencer.
    await h.fake.signOut(me.access_token, "local");
    const calls: Array<() => Promise<{ ok: boolean; error?: string }>> = [
      () => getAccountSecurityOverview(),
      () => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }),
      () => sendOwnPasswordSetupLink(),
      () => requestOwnEmailChange({ newEmail: `x-${u.id.slice(0, 6)}@otro.test`, currentPassword: "Clave-1234" }),
      () => cancelOwnEmailChange(),
      () => confirmOwnEmailChange({ token: "v1.x.y" }),
      () => signOutOtherSessions(),
    ];
    for (const call of calls) {
      const { r } = await inRequest(call, me.cookies);
      expect(r).toEqual({ ok: false, error: ACCOUNT_COPY.sessionExpired });
    }
    // Con la 2FA pendiente (método prendido, sin la prueba de esta sesión): lo mismo.
    const v = await newUser({ emailMethod: true });
    const vs = signIn(v.id);
    for (const call of calls) {
      const { r } = await inRequest(call, vs.cookies);
      expect(r).toEqual({ ok: false, error: ACCOUNT_COPY.sessionExpired });
    }
    expect(h.fake.users.get(u.id)!.password).toBe("Clave-1234");
    expect(h.fake.users.get(v.id)!.password).toBe("Clave-1234");
    expect(mail.sent).toHaveLength(0);
    expect(await lastEvent(u.id, "account.sessions_revoked")).toBeNull();
  });
});

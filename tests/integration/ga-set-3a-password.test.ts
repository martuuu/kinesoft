/**
 * GA SET-3A · cambiar la contraseña (C-SET14, C-SET14.9 `/reset`; enmienda del 21-nov: cierre de las otras sesiones EN
 * EL ACTO con M42b), contra Postgres en los dos roles (`kinesoft_app` y owner).
 *
 * Símbolos REALES: `changeOwnPassword` (lib/account-security.ts), `updatePasswordWithRecoverySession` (lib/auth.ts), el
 * núcleo de SET-3K y la sesión de la app (`getSessionUser` con el corte). Se mockea solo lo externo: GoTrue (el fake
 * `tests/helpers/gotrue-fake.ts`, JWT HS256 de verdad) detrás de `@/lib/supabase/server`, del puerto admin y del
 * cliente sin persistencia de `verifyCurrentPassword`; las cookies; el despacho del mail (el sink de EmailLog corre).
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

import { changeOwnPassword } from "@/lib/account-security";
import { updatePasswordWithRecoverySession } from "@/lib/auth";
import { RECOVERY_COOKIE, makeRecoveryCookieValue } from "@/lib/recovery-cookie";
import { classifyStepUpError } from "@/lib/two-factor-logic";
import { ACCOUNT_COPY } from "@/lib/account-security-types";

describe.skipIf(!RUN)("[GA-SET-3A] cambiar la contraseña (C-SET14, cierre en el acto)", () => {
  setupSuite();

  it("[GA-SET-3A-1] clave actual mal: no cambia, error de campo, sin evento ni mail", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const { r } = await inRequest(() => changeOwnPassword({ currentPassword: "otra-1234", newPassword: "Nueva-5678" }), me.cookies);
    expect(r).toEqual({ ok: false, error: ACCOUNT_COPY.wrongCurrentPassword, fieldErrors: { currentPassword: ["Incorrecta"] } });
    expect(h.fake.users.get(u.id)!.password).toBe("Clave-1234");
    expect(await lastEvent(u.id, "account.password_changed")).toBeNull();
    expect(mail.sent).toHaveLength(0);
    // Esta sesión sigue (la verificación no tocó la cookie ni el session_id).
    expect(await tokenEnters(me)).toBe(true);
  });

  it("[GA-SET-3A-2] clave bien: cambia, evento, mail, la OTRA sesión queda afuera en el acto y ESTA sigue (mismo session_id)", async () => {
    const u = await newUser();
    const other = h.fake.openSession(u.id);
    advance(5);
    const me = signIn(u.id);
    advance(5);
    const { r, jar } = await inRequest(() => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }), me.cookies);
    expect(r).toEqual({ ok: true, data: { sessionKept: true, othersClosed: true } });
    expect(h.fake.users.get(u.id)!.password).toBe("Nueva-5678");
    expect((await lastEvent(u.id, "account.password_changed"))?.payload).toEqual({ via: "session", othersClosed: true });
    expect((await lastEvent(u.id, "account.sessions_revoked"))?.payload).toMatchObject({ scope: "others", via: "password_change" });
    const sent = mailsOf("password_changed");
    expect(sent.map((m) => m.to)).toEqual([u.email]);
    expect(sent[0]).toMatchObject({ tenantId: null, entity: "UserProfile", entityId: u.id });
    expect(sent[0].text).toContain("La contraseña de tu cuenta se cambió el");
    expect(sent[0].text).not.toContain("Nueva-5678");
    // La otra: afuera ya (corte M42b) y sin poder renovar ([S23]).
    expect(await tokenEnters(other)).toBe(false);
    expect(h.fake.refresh(other.refresh_token)).toBeNull();
    // Esta: la cookie se renovó con el MISMO session_id y entra.
    expect(sidOf(h.jar.session!.access_token)).toBe(me.sid);
    expect(await tokenEnters(h.jar.session!)).toBe(true);
    expect(jar.get(TWO_FACTOR_COOKIE)).toBeUndefined();
  });

  it("[GA-SET-3A-3] tope por usuario contado ANTES de verificar: al sexto intento, ni la clave correcta pasa", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    for (let i = 0; i < 5; i++) {
      const { r } = await inRequest(() => changeOwnPassword({ currentPassword: `mal-${i}xx`, newPassword: "Nueva-5678" }), me.cookies);
      expect(r).toMatchObject({ ok: false, error: ACCOUNT_COPY.wrongCurrentPassword });
    }
    const { r } = await inRequest(() => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }), me.cookies);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).not.toBe(ACCOUNT_COPY.wrongCurrentPassword);
    expect(h.fake.users.get(u.id)!.password).toBe("Clave-1234");
  });

  it("[GA-SET-3A-4] con 2FA y sin código fresco: tira el digest de step-up y no gasta un intento de clave ni cambia nada", async () => {
    const u = await newUser({ emailMethod: true });
    const me = signIn(u.id, { proof: true });
    const before = h.fake.calls.filter((c) => c.method === "signInWithPassword").length;
    const err = await inRequest(() => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }), me.cookies).then(
      () => null,
      (e: unknown) => e
    );
    expect(classifyStepUpError(err)).toEqual({ kind: "step_up" });
    expect(h.fake.calls.filter((c) => c.method === "signInWithPassword").length).toBe(before);
    expect(h.fake.users.get(u.id)!.password).toBe("Clave-1234");
    // Con el código fresco de ESTA sesión, pasa.
    const ok = await inRequest(
      () => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }),
      { ...me.cookies, [STEP_UP_COOKIE]: makeTwoFactorProofValue("step_up", u.id, me.sid) }
    );
    expect(ok.r).toMatchObject({ ok: true, data: { sessionKept: true } });
    // Y la prueba de 2FA de esta sesión sigue valiendo (mismo session_id).
    expect(sidOf(h.jar.session!.access_token)).toBe(me.sid);
  });

  it("[GA-SET-3A-5] rama insufficient_aal [S28]: escribe por el puerto, corta TODAS (también esta) y borra las cookies", async () => {
    const u = await newUser({ totp: true, emailMethod: true });
    const other = h.fake.openSession(u.id);
    const me = signIn(u.id, { proof: true, stepUp: true });
    const { r, jar } = await inRequest(
      () => changeOwnPassword({ currentPassword: "Clave-1234", newPassword: "Nueva-5678" }),
      { ...me.cookies, "sb-ga-auth-token": "x" }
    );
    expect(r).toEqual({ ok: true, data: { sessionKept: false, othersClosed: true } });
    expect(h.fake.users.get(u.id)!.password).toBe("Nueva-5678");
    expect(h.fake.calls.some((c) => c.method === "updateUserById")).toBe(true);
    expect((await lastEvent(u.id, "account.password_changed"))?.payload).toEqual({ via: "admin", othersClosed: true });
    expect(await tokenEnters(me)).toBe(false);
    expect(await tokenEnters(other)).toBe(false);
    expect(jar.get("sb-ga-auth-token")).toBe("");
    expect(jar.has(TWO_FACTOR_COOKIE)).toBe(false);
    expect(jar.has(STEP_UP_COOKIE)).toBe(false);
    expect(mailsOf("password_changed").map((m) => m.to)).toEqual([u.email]);
  });

  it("[GA-SET-3A-6] /reset por el link de recuperación: también avisa, deja el evento y cierra las otras en el acto", async () => {
    const u = await newUser();
    const other = h.fake.openSession(u.id);
    advance(5);
    const me = signIn(u.id);
    advance(5);
    const { r, jar } = await inRequest(() => updatePasswordWithRecoverySession({ password: "Nueva-5678" }), {
      [RECOVERY_COOKIE]: makeRecoveryCookieValue(u.id),
    });
    expect(r).toEqual({ ok: true, data: undefined });
    expect(h.fake.users.get(u.id)!.password).toBe("Nueva-5678");
    expect(jar.has(RECOVERY_COOKIE)).toBe(false);
    expect((await lastEvent(u.id, "account.password_changed"))?.payload).toEqual({ via: "recovery", othersClosed: true });
    expect(mailsOf("password_changed").map((m) => m.to)).toEqual([u.email]);
    expect(await tokenEnters(other)).toBe(false);
    expect(sidOf(h.jar.session!.access_token)).toBe(me.sid);
    expect(await tokenEnters(h.jar.session!)).toBe(true);
  });

  it("[GA-SET-3A-6b] /reset en modo «change»: verifica la actual SIN tocar la sesión; con 2FA y sin código, manda a Seguridad", async () => {
    const u = await newUser();
    const me = signIn(u.id);
    const wrong = await inRequest(() => updatePasswordWithRecoverySession({ password: "Nueva-5678", currentPassword: "mala-1234" }));
    expect(wrong.r).toMatchObject({ ok: false, fieldErrors: { currentPassword: ["Incorrecta"] } });
    // La verificación no abrió una sesión nueva en la cookie (el bug de §0.5).
    expect(h.jar.session!.access_token).toBe(me.access_token);
    advance(2);
    const ok = await inRequest(() => updatePasswordWithRecoverySession({ password: "Nueva-5678", currentPassword: "Clave-1234" }));
    expect(ok.r).toEqual({ ok: true, data: undefined });
    expect((await lastEvent(u.id, "account.password_changed"))?.payload).toEqual({ via: "reset_form", othersClosed: true });
    expect(sidOf(h.jar.session!.access_token)).toBe(me.sid);

    const v = await newUser({ emailMethod: true });
    const vs = signIn(v.id, { proof: true });
    const gated = await inRequest(() => updatePasswordWithRecoverySession({ password: "Nueva-5678", currentPassword: "Clave-1234" }), vs.cookies);
    expect(gated.r).toMatchObject({ ok: false });
    expect(gated.r && !gated.r.ok ? gated.r.error : "").toMatch(/Seguridad de la cuenta/);
    expect(h.fake.users.get(v.id)!.password).toBe("Clave-1234");
  });
});

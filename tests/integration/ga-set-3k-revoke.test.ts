/**
 * GA SET-3K · corte de sesiones EN EL ACTO (M42b `UserProfile.sessionsValidAfter`; enmienda de Martin del 21-nov, manda
 * sobre C-SET19), contra Postgres en los dos roles.
 *
 * Símbolos REALES: `getSessionUser` / `getStrictSessionUser` / `getVerifiedSessionUser` (lib/session-user.ts) con la
 * verificación local de `lib/session-jwt.ts`, `getAccessSnapshot` / `tryGetActor` (lib/session.ts), el corte de
 * `lib/session-cutoff.ts` y los escritores `closeOtherSessions` / `closeAllSessions` (lib/account-security-internal.ts).
 * Se mockea solo lo externo: GoTrue (el fake `tests/helpers/gotrue-fake.ts`, que emite JWT HS256 de verdad con
 * `iat`/`session_id`) detrás de `@/lib/supabase/server`, las cookies y el ENV (secreto y URL del «proyecto»).
 *
 * Cada caso corre adentro de un store de `requestAsyncStorage` (= un request de Next): ahí viven las memos.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
});

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

const SECRET = "integration-ga-set-3k-secret-not-a-real-key-0123456789";
const URL_PUB = "https://ga-set-3k.supabase.co";

type Store = { __jar?: Map<string, string>; __sb?: unknown };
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
    headers: () => new Headers({ "x-request-id": "ga-set-3k", "user-agent": "vitest" }),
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
import { getAccessSnapshot, tryGetActor } from "@/lib/session";
import { getSessionUser, getStrictSessionUser, getVerifiedSessionUser } from "@/lib/session-user";
import { loginPathForMissingSession, wasSessionRevokedThisRequest } from "@/lib/session-cutoff";
import { closeAllSessions, closeOtherSessions } from "@/lib/account-security-internal";
import { makeTwoFactorProofValue, hasSessionProof, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { ownerClient, createEphemeralTenant, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const rec = (globalThis as unknown as { __kineQueryRecorder: { active: boolean; events: Array<{ query: string; client: string }> } })
  .__kineQueryRecorder;

/** Un request de Next: store propio (memos) y sus cookies. */
function inRequest<T>(fn: () => Promise<T>, cookies: Record<string, string> = {}): Promise<T> {
  const store: Store = { __jar: new Map(Object.entries(cookies)) };
  return requestAsyncStorage.run(store as never, fn);
}

async function counted<T>(fn: () => Promise<T>): Promise<{ result: T; profileReads: string[] }> {
  rec.events = [];
  rec.active = true;
  try {
    const result = await fn();
    return { result, profileReads: rec.events.map((e) => e.query).filter((q) => /"UserProfile"/.test(q)) };
  } finally {
    rec.active = false;
  }
}

const sidOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).session_id as string;
const iatOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).iat as number;

describe.skipIf(!RUN)("[GA-SET-3K-REV] corte de sesiones en el acto (M42b)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let userId: string;
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    userId = randomUUID();
    await db.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: "Ana Corte" } });
    users.push(userId);
    await db.practitioner.create({ data: { tenantId: A.tenantId, userId, specialty: "Test" } });
    await db.membership.create({ data: { userId, tenantId: A.tenantId, role: "PRACTITIONER", acceptedAt: new Date() } });
  });

  afterAll(async () => {
    __setAuthAdminForTests(null);
    if (!db) return;
    await A?.cleanup();
    if (users.length) {
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${users}::text[])`,
      ]);
      await db.practitioner.deleteMany({ where: { userId: { in: users } } });
      await db.membership.deleteMany({ where: { userId: { in: users } } });
      await db.userPreferences.deleteMany({ where: { userId: { in: users } } });
      await db.userProfile.deleteMany({ where: { id: { in: users } } });
    }
    await db.$disconnect();
  });

  beforeEach(async () => {
    over.values = { SUPABASE_JWT_SECRET: SECRET, NEXT_PUBLIC_SUPABASE_URL: URL_PUB };
    h.clock.ms = Date.now();
    h.fake = new GotrueFake({ jwtSecret: SECRET, jwtIssuer: `${URL_PUB}/auth/v1`, now: () => new Date(h.clock.ms) });
    h.fake.users.set(userId, {
      id: userId,
      email: `${userId}@test.local`,
      emailConfirmedAt: new Date().toISOString(),
      lastSignInAt: null,
      createdAt: new Date().toISOString(),
      bannedUntil: null,
      password: "Clave-1234",
      fullName: null,
    });
    h.jar = h.fake.newJar();
    __setAuthAdminForTests(h.fake);
    await db.userProfile.update({ where: { id: userId }, data: { sessionsValidAfter: null } });
  });

  const advance = (s: number) => {
    h.clock.ms += s * 1000;
  };

  it("[GA-SET-3K-REV1] un token con iat ANTERIOR al corte queda rechazado en el acto por todas las lecturas", async () => {
    const old = h.fake.openSession(userId);
    advance(10);
    await db.userProfile.update({ where: { id: userId }, data: { sessionsValidAfter: new Date((iatOf(old.access_token) + 5) * 1000) } });
    h.jar = h.fake.newJar(old);
    const r = await inRequest(async () => ({
      fast: await getSessionUser(),
      strict: await getStrictSessionUser(),
      verified: await getVerifiedSessionUser(),
      snapshot: await getAccessSnapshot(),
      actor: await tryGetActor(),
      revoked: wasSessionRevokedThisRequest(),
      login: loginPathForMissingSession("/agenda"),
    }));
    expect(r.fast).toBeNull();
    expect(r.strict).toBeNull();
    expect(r.verified).toBeNull();
    expect(r.snapshot).toBeNull();
    // Con `KINESOFT_ALLOW_DEMO_ACTOR=1` (.env.local, constante del módulo) «sin sesión» cae al actor demo de dev: lo que
    // se afirma es que NO es esta persona (molde de session-fast-path).
    expect(r.actor?.userId).not.toBe(userId);
    expect(r.revoked).toBe(true);
    expect(r.login).toBe("/login?reason=session_closed&next=%2Fagenda");
    // GoTrue lo sigue aceptando (sigue vivo allá): lo corta la app, no el `exp`.
    expect(h.fake.sessionOfToken(old.access_token)).not.toBeNull();
  });

  it("[GA-SET-3K-REV2] el token actual (iat ≥ corte, mismo segundo incluido) sigue entrando", async () => {
    const cur = h.fake.openSession(userId);
    await db.userProfile.update({ where: { id: userId }, data: { sessionsValidAfter: new Date(iatOf(cur.access_token) * 1000 + 999) } });
    h.jar = h.fake.newJar(cur);
    const r = await inRequest(async () => ({
      fast: await getSessionUser(),
      strict: await getStrictSessionUser(),
      actor: await tryGetActor(),
      revoked: wasSessionRevokedThisRequest(),
      login: loginPathForMissingSession(null),
    }));
    expect(r.fast?.id).toBe(userId);
    expect(r.strict?.id).toBe(userId);
    expect(r.actor?.userId).toBe(userId);
    expect(r.revoked).toBe(false);
    expect(r.login).toBe("/login");
  });

  it("[GA-SET-3K-REV3] sin corte (NULL, todas las cuentas de hoy) no se rechaza nada, ni un token viejo", async () => {
    const old = h.fake.openSession(userId);
    advance(1800);
    h.jar = h.fake.newJar(old);
    const r = await inRequest(async () => ({ fast: await getSessionUser(), actor: await tryGetActor() }));
    expect(r.fast?.id).toBe(userId);
    expect(r.actor?.userId).toBe(userId);
  });

  it("[GA-SET-3K-REV4] cerrar las otras: el otro dispositivo queda afuera en el acto y no renueva; ESTA sesión sigue con el mismo session_id y su 2FA", async () => {
    const other = h.fake.openSession(userId);
    advance(5);
    const cur = h.fake.openSession(userId);
    const sid = sidOf(cur.access_token);
    advance(5);
    h.jar = h.fake.newJar(cur);
    const proof = { [TWO_FACTOR_COOKIE]: makeTwoFactorProofValue("session", userId, sid) };
    const out = await inRequest(() => closeOtherSessions({ userId, via: "button" }), proof);
    expect(out).toMatchObject({ othersClosed: true, currentKept: true });
    // La cookie de esta sesión se renovó (token nuevo, MISMO session_id) y quedó del lado bueno del corte.
    expect(h.jar.session?.access_token).not.toBe(cur.access_token);
    expect(sidOf(h.jar.session!.access_token)).toBe(sid);
    const row = await db.userProfile.findUniqueOrThrow({ where: { id: userId }, select: { sessionsValidAfter: true } });
    expect(row.sessionsValidAfter?.getTime()).toBe(iatOf(h.jar.session!.access_token) * 1000);

    const mine = await inRequest(async () => ({ u: await getSessionUser(), actor: await tryGetActor(), proof: hasSessionProof(userId, sid) }), proof);
    expect(mine.u?.sessionId).toBe(sid);
    expect(mine.actor?.userId).toBe(userId);
    expect(mine.proof).toBe(true);

    // El otro: su access token sigue firmado y sin vencer, pero la app lo corta; y GoTrue ya no le renueva ([S23]).
    h.jar = h.fake.newJar(other);
    const theirs = await inRequest(async () => ({ u: await getSessionUser(), actor: await tryGetActor() }));
    expect(theirs.u).toBeNull();
    expect(theirs.actor?.userId).not.toBe(userId);
    expect(h.fake.refresh(other.refresh_token)).toBeNull();
    // También el token VIEJO de esta misma sesión (el de antes de renovar) quedó afuera.
    h.jar = h.fake.newJar(cur);
    expect(await inRequest(() => getSessionUser())).toBeNull();

    const ev = await db.userSecurityEvent.findFirst({
      where: { userId, kind: "account.sessions_revoked" },
      orderBy: { createdAt: "desc" },
      select: { payload: true },
    });
    expect(ev?.payload).toEqual({ scope: "others", via: "button", othersClosed: true });
  });

  it("[GA-SET-3K-REV5] cerrar todas: ni la sesión actual pasa (vuelve al login), y GoTrue revoca", async () => {
    // C7-ZA-10: el corte global sale del reloj de Postgres (`now()` + 1 s) y los `iat`, del reloj del fake. El reloj del
    // fake se fija al de la máquina JUSTO antes del caso (no en el `beforeEach`): con la suite lenta, el segundo que
    // pasaba entre los dos dejaba el «login nuevo» de abajo con un `iat` anterior al corte (flaky).
    h.clock.ms = Date.now();
    const cur = h.fake.openSession(userId);
    h.jar = h.fake.newJar(cur);
    const out = await inRequest(() => closeAllSessions({ userId, via: "password_change", accessToken: cur.access_token }));
    expect(out.revokedInAuth).toBe(true);
    expect(out.cutoff!.getTime()).toBeGreaterThan(iatOf(cur.access_token) * 1000);
    expect(await inRequest(() => getSessionUser())).toBeNull();
    expect(h.fake.sessionOfToken(cur.access_token)).toBeNull();
    // Volver a entrar (un login nuevo, segundos después) sí pasa.
    h.clock.ms = Date.now();
    advance(2);
    h.jar = h.fake.newJar(h.fake.openSession(userId));
    expect((await inRequest(() => getSessionUser()))?.id).toBe(userId);
  });

  it("[GA-SET-3K-REV6] costo: la foto de acceso trae el corte en su MISMA sentencia (0 lecturas nuevas por página/action)", async () => {
    h.jar = h.fake.newJar(h.fake.openSession(userId));
    const { result, profileReads } = await counted(() =>
      inRequest(async () => {
        const actor = await tryGetActor();
        // Lo que hacen después el layout, el idle y el step-up en el mismo request: reusan el corte cebado.
        await getSessionUser();
        await getStrictSessionUser();
        return actor;
      })
    );
    expect(result?.userId).toBe(userId);
    expect(profileReads).toHaveLength(1);
    expect(profileReads[0]).toMatch(/"sessionsValidAfter"/);
    expect(profileReads[0]).toMatch(/LEFT JOIN "Membership"/);
  });

  it("[GA-SET-3K-REV7] costo: sin la foto (portal, turnero) UNA lectura por PK por request, no por llamada", async () => {
    h.jar = h.fake.newJar(h.fake.openSession(userId));
    const { profileReads } = await counted(() =>
      inRequest(async () => {
        await getVerifiedSessionUser();
        await getVerifiedSessionUser();
        await getSessionUser();
      })
    );
    expect(profileReads).toHaveLength(1);
    expect(profileReads[0]).toMatch(/"sessionsValidAfter"/);
    expect(profileReads[0]).toMatch(/WHERE \("public"\."UserProfile"\."id" = \$1/);
  });
});

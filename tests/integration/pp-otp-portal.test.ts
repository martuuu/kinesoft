/**
 * PP-OTP (§33 PP-W2) · ingreso al portal con código de 6 dígitos: `requestPortalCode` / `verifyPortalCode`
 * (`lib/portal-auth.ts`, núcleo en `lib/portal-auth-internal.ts`), contratos C-PP1 y C-PP2 del plan §5.2 y M1 del
 * fixer de W1 (hallazgo 51).
 *
 * Qué se fija (cada uno arrancó como `it.fails("[PP-OTP<n>]")`; ver el reporte de la sesión):
 *  - C-PP1: nunca se le pide un código a GoTrue para staff, superadmin o deshabilitado; la respuesta es idéntica (cuerpo
 *    y tiempo) a la de un paciente y a la de un email sin cuenta, y el challenge queda con `issued = false`;
 *  - C-PP2: 3 por hora por email, 10 por IP, reenvío a los 60 s, lock por email (dos pedidos simultáneos no pasan el
 *    límite ni dejan dos vivos), 5 intentos, el reemplazado no sirve, 10 minutos, `safePortalNext`, único error;
 *  - M1: un challenge `issued = false` nunca llega a `verifyOtp` (el recovery pendiente de un profesional no abre sesión
 *    en el portal), y un email que pasa a ser staff entre el pedido y el canje sale con `signOut`;
 *  - los logs no llevan ni el código, ni el email, ni el `next`;
 *  - la purga diaria (B-4).
 *
 * Actions REALES contra Postgres (`prismaService`, la tabla es SERVICE_ONLY). Se reemplazan solo las fronteras: GoTrue
 * (`GotrueFake`, S13-S18), el cliente de cookies de Supabase (canje + `signOut`), el despacho del mail (validación, sink
 * de EmailLog y log siguen siendo los reales), `next/headers` (IP y cookies) y el piso de tiempo (0, salvo en el test
 * que lo mide).
 */
import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { requestPortalCode, requestPortalLink, verifyPortalCode } from "@/lib/portal-auth";
import {
  PORTAL_CODE_INVALID,
  PORTAL_CODE_SENT,
  __setPortalCodeFloorForTests,
  portalOtpEmailKey,
  portalOtpIpKey,
  runPortalOtpPurge,
} from "@/lib/portal-auth-internal";
import { __setAuthAdminForTests, __setAuthAdminOtpForTests } from "@/lib/identity/auth-admin";
import { __setOtpPortForTests, createOtpPort } from "@/lib/identity/otp-port";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { emailToHash } from "@/lib/email/log";
import { logger } from "@/lib/logger";
import { ACTIVE_TENANT_COOKIE } from "@/lib/active-tenant-cookie";
import { PORTAL_CLAIM_COOKIE, makePortalClaimCookie } from "@/lib/portal-claim-token";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

// IP y cookies de la request (el setup global los fija; acá cada test usa su propia IP para no sumar al límite de otro).
const req = vi.hoisted(() => ({ ip: "198.51.100.1", jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: () => ({
    get: (name: string) => (req.jar.has(name) ? { name, value: req.jar.get(name)! } : undefined),
    getAll: () => [...req.jar.entries()].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void req.jar.set(name, value),
    delete: (name: string) => void req.jar.delete(name),
    has: (name: string) => req.jar.has(name),
  }),
  headers: () => new Headers({ "x-forwarded-for": req.ip, "user-agent": "vitest" }),
}));

// Cliente de cookies de Supabase: el canje lo hace el fake (con su registro de sesiones) y `signOut` se cuenta a mano
// (vitest 2.1.9: nada de vi.fn que tire a través de un mock).
const sb = vi.hoisted(() => ({ gotrue: null as unknown, signOuts: [] as Array<{ scope?: string }>, signOutError: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: {
      verifyOtp: (p: unknown) => (sb.gotrue as GotrueFake).verifyOtp(p as Parameters<GotrueFake["verifyOtp"]>[0]),
      signOut: async (o?: { scope?: string }) => {
        sb.signOuts.push(o ?? {});
        return { error: sb.signOutError };
      },
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  }),
}));

const RUN = process.env.INTEGRATION === "1";

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true, transport: "resend", providerId: `re_${mail.sent.length}` };
  },
};

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

/** `verifyPortalCode` con el `redirect()` de Next desarmado: `{ redirect: "/portal…" }` o `{ result }`. */
async function verify(fields: { email: string; code: string; next?: string }) {
  try {
    const result = await verifyPortalCode(form(fields));
    return { result, redirect: null as string | null };
  } catch (err) {
    const d = (err as { digest?: unknown }).digest;
    if (typeof d === "string" && d.startsWith("NEXT_REDIRECT")) return { result: null, redirect: d.split(";")[2] };
    throw err;
  }
}

const SENT = { ok: true, data: { message: PORTAL_CODE_SENT, resendAfterSec: 60, ttlMinutes: 10 } };
const BAD = { result: { ok: false, error: PORTAL_CODE_INVALID }, redirect: null };

describe.skipIf(!RUN)("PP-OTP · ingreso al portal con código (C-PP1, C-PP2, M1)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let gotrue: GotrueFake;
  const emails = new Set<string>();
  const ips = new Set<string>();
  const profiles = new Set<string>();
  const authUsers = new Set<string>();
  let prevMode: string | undefined;

  const fresh = (tag: string) => {
    const e = `otp-${tag}-${uniqueSuffix()}@test.local`;
    emails.add(e);
    return e;
  };
  const newIp = () => {
    const ip = `198.51.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
    ips.add(ip);
    return ip;
  };
  const key = (email: string) => portalOtpEmailKey(email)!;
  const challenges = (email: string) =>
    db.portalOtpChallenge.findMany({ where: { emailKey: key(email) }, orderBy: { createdAt: "asc" } });
  /** Corre el reloj de los challenges de ese email `sec` segundos para atrás (reenvío, vencimiento), sin romper el CHECK. */
  const age = (email: string, sec: number) =>
    db.$executeRaw`UPDATE "PortalOtpChallenge" SET "createdAt" = "createdAt" - (${sec}::int * interval '1 second'),
      "expiresAt" = "expiresAt" - (${sec}::int * interval '1 second') WHERE "emailKey" = ${key(email)}`;
  const verifyCalls = () => gotrue.calls.filter((c) => c.method === "verifyOtp").length;
  const issueCalls = () => gotrue.calls.filter((c) => c.method === "generateEmailOtp").length;

  /** Perfil sin Membership (superadmin / deshabilitado / cuenta de paciente). */
  const profile = async (email: string, data: { isPlatformAdmin?: boolean; disabledAt?: Date } = {}) => {
    const id = `test-pp-otp-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email, ...data } });
    profiles.add(id);
    return id;
  };

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    prevMode = process.env.PORTAL_AUTH_MODE;
  });
  afterAll(async () => {
    const ids = [...profiles, ...authUsers];
    if (ids.length) await db?.patient.updateMany({ where: { userId: { in: ids } }, data: { userId: null } });
    await A?.cleanup();
    if (ids.length) await db?.userProfile.deleteMany({ where: { id: { in: ids } } });
    const keys = [...emails].map((e) => portalOtpEmailKey(e)!);
    const ipKeys = [...ips].map((ip) => portalOtpIpKey(ip)!);
    await db?.portalOtpChallenge.deleteMany({ where: { OR: [{ emailKey: { in: keys } }, { ipKey: { in: ipKeys } }] } });
    if (emails.size) await db?.emailLog.deleteMany({ where: { toHash: { in: [...emails].map(emailToHash) } } });
    if (prevMode === undefined) delete process.env.PORTAL_AUTH_MODE;
    else process.env.PORTAL_AUTH_MODE = prevMode;
    await db?.$disconnect();
  });
  beforeEach(() => {
    process.env.PORTAL_AUTH_MODE = "otp";
    __setPortalCodeFloorForTests(0);
    __rateLimitInternals.reset();
    req.ip = newIp();
    req.jar.clear();
    mail.sent.length = 0;
    sb.signOuts.length = 0;
    sb.signOutError = null;
    gotrue = new GotrueFake();
    sb.gotrue = gotrue;
    __setAuthAdminForTests(gotrue);
    __setAuthAdminOtpForTests(gotrue);
    // El puerto REAL (normaliza, corta a los 10 min, clasifica errores); solo el cliente de canje es el del mock.
    __setOtpPortForTests(createOtpPort({ client: () => gotrue.authClient() }));
    __setEmailTransportForTests(async (i) => mail.transport(i));
  });
  afterEach(() => {
    for (const id of gotrue.users.keys()) authUsers.add(id);
    __setAuthAdminForTests(null);
    __setAuthAdminOtpForTests(null);
    __setOtpPortForTests(null);
    __setEmailTransportForTests(null);
    __setPortalCodeFloorForTests(null);
    vi.restoreAllMocks();
  });

  // ── C-PP1: respuesta idéntica ─────────────────────────────────────────────────────────────────────────────────────

  it("[PP-OTP1] paciente, staff, superadmin, deshabilitado y sin cuenta → misma respuesta; código y mail solo al paciente", async () => {
    const pac = fresh("pac");
    await addPatient(db, A, { email: pac });
    // Los cuatro rechazados TIENEN ficha con su email: lo único que los frena es C-PP1.
    const staff = await addStaff(db, A, "ADMIN");
    const staffEmail = `${staff.userId}@test.local`;
    emails.add(staffEmail);
    await addPatient(db, A, { email: staffEmail });
    const admin = fresh("superadmin");
    await profile(admin, { isPlatformAdmin: true });
    await addPatient(db, A, { email: admin });
    const off = fresh("deshabilitado");
    await profile(off, { disabledAt: new Date() });
    await addPatient(db, A, { email: off });
    const nobody = fresh("nadie");

    const out = [];
    for (const e of [pac, staffEmail, admin, off, nobody]) out.push(await requestPortalCode(form({ email: e.toUpperCase() })));
    for (const r of out) expect(r).toEqual(SENT);

    expect(issueCalls()).toBe(1);
    expect(gotrue.calls.find((c) => c.method === "generateEmailOtp")?.args).toEqual([pac]);
    expect(mail.sent).toHaveLength(1);
    const m = mail.sent[0];
    expect(m.kind).toBe("portal_code");
    expect(m.to).toBe(pac);
    expect(m.entity).toBe("PortalOtpChallenge");
    const code = gotrue.lastOtp(pac)!;
    expect(m.text).toContain(code);
    expect(m.subject).not.toContain(code);

    const [p] = await challenges(pac);
    expect(p).toMatchObject({ issued: true, attempts: 0, consumedAt: null, supersededAt: null });
    expect(m.entityId).toBe(p.id);
    // 10 minutos con el reloj de la base (el CHECK admite hasta 15).
    expect(p.expiresAt.getTime() - p.createdAt.getTime()).toBe(10 * 60_000);
    for (const e of [staffEmail, admin, off, nobody]) {
      const rows = await challenges(e);
      expect(rows).toHaveLength(1);
      expect(rows[0].issued).toBe(false);
    }
    // Nunca el email en claro: solo HMAC hex de 64.
    expect(p.emailKey).toMatch(/^[0-9a-f]{64}$/);
    expect(p.emailKey).not.toContain(pac);
    expect(p.ipKey).toBe(portalOtpIpKey(req.ip));
    // El sink real dejó la fila de EmailLog del challenge.
    const log = await db.emailLog.findFirst({ where: { toHash: emailToHash(pac), kind: "portal_code" } });
    expect(log).toMatchObject({ status: "sent", entity: "PortalOtpChallenge", entityId: p.id, tenantId: null });
  });

  it("[PP-OTP2] el tiempo tampoco delata: con el piso real y un GoTrue de 450 ms, emitir y saltear tardan lo mismo", async () => {
    __setPortalCodeFloorForTests(null);
    // Latencia realista de GoTrue (emitir y canjear): sin el piso, el camino que emite tardaría ≥ 450 ms más.
    const GOTRUE_MS = 450;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    __setAuthAdminOtpForTests({
      generateEmailOtp: async (e: string) => {
        await sleep(GOTRUE_MS);
        return gotrue.generateEmailOtp(e);
      },
    });
    __setOtpPortForTests(
      createOtpPort({
        client: () => ({
          auth: {
            verifyOtp: async (p: { email: string; token: string; type: "email" }) => {
              await sleep(GOTRUE_MS);
              return gotrue.verifyOtp(p);
            },
          },
        }),
      })
    );
    const pac = fresh("pac-t");
    await addPatient(db, A, { email: pac });
    const staff = await addStaff(db, A, "ASSISTANT");
    const staffEmail = `${staff.userId}@test.local`;
    emails.add(staffEmail);
    await addPatient(db, A, { email: staffEmail });
    const nobody = fresh("nadie-t");
    const ms: number[] = [];
    for (const e of [pac, staffEmail, nobody]) {
      const t0 = Date.now();
      expect(await requestPortalCode(form({ email: e }))).toEqual(SENT);
      ms.push(Date.now() - t0);
    }
    expect(issueCalls()).toBe(1);
    // El piso corre en todos los caminos (determinista) y tapa la latencia de GoTrue (jitter ≤ 150 ms + ruido).
    expect(Math.min(...ms)).toBeGreaterThanOrEqual(880);
    expect(Math.max(...ms) - Math.min(...ms)).toBeLessThan(GOTRUE_MS - 100);
    // Y un verify fallido sin challenge emitido tarda lo mismo que uno que llega a GoTrue.
    const t1 = Date.now();
    expect(await verify({ email: nobody, code: "123456" })).toEqual(BAD);
    const tNo = Date.now() - t1;
    const t2 = Date.now();
    expect(await verify({ email: pac, code: gotrue.lastOtp(pac) === "000000" ? "111111" : "000000" })).toEqual(BAD);
    const tYes = Date.now() - t2;
    expect(verifyCalls()).toBe(1);
    expect(Math.min(tNo, tYes)).toBeGreaterThanOrEqual(880);
    expect(Math.abs(tNo - tYes)).toBeLessThan(GOTRUE_MS - 100);
  });

  // ── C-PP2: límites ────────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-OTP3] reenvío a los 60 s y 3 por hora por email: el frenado no escribe ni le mata el código vivo al paciente", async () => {
    const pac = fresh("pac-lim");
    await addPatient(db, A, { email: pac });
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    // Antes de los 60 s: misma respuesta, sin challenge nuevo ni código.
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(await challenges(pac)).toHaveLength(1);
    expect(issueCalls()).toBe(1);

    await age(pac, 61);
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    await age(pac, 61);
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    await age(pac, 61);
    // 4.º en la hora: frenado.
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(issueCalls()).toBe(3);
    expect(mail.sent).toHaveLength(3);
    const rows = await challenges(pac);
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.supersededAt === null && r.consumedAt === null).map((r) => r.id)).toEqual([rows[2].id]);
    // El 3.º sigue vivo y sirve.
    expect(await verify({ email: pac, code: gotrue.lastOtp(pac)! })).toEqual({ result: null, redirect: "/portal" });

    // Pasada la hora, vuelve a poder.
    await age(pac, 3600);
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(issueCalls()).toBe(4);
  });

  it("[PP-OTP4] 10 por hora por IP: el 11.º no emite aunque el email sea de un paciente; otra IP sí", async () => {
    for (let i = 0; i < 10; i++) expect(await requestPortalCode(form({ email: fresh(`ip${i}`) }))).toEqual(SENT);
    const pac = fresh("pac-ip");
    await addPatient(db, A, { email: pac });
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(await challenges(pac)).toHaveLength(0);
    expect(issueCalls()).toBe(0);
    expect(mail.sent).toHaveLength(0);
    const n = await db.portalOtpChallenge.count({ where: { ipKey: portalOtpIpKey(req.ip)! } });
    expect(n).toBe(10);

    req.ip = newIp();
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(issueCalls()).toBe(1);
  });

  it("[PP-OTP5] concurrencia (B-5): dos pedidos simultáneos no pasan el límite ni dejan dos vivos", async () => {
    const pac = fresh("pac-race");
    await addPatient(db, A, { email: pac });
    // Dos simultáneos de cero: uno solo escribe (el otro cae en el reenvío de 60 s, bajo el mismo lock).
    const [r1, r2] = await Promise.all([requestPortalCode(form({ email: pac })), requestPortalCode(form({ email: pac }))]);
    expect([r1, r2]).toEqual([SENT, SENT]);
    expect(await challenges(pac)).toHaveLength(1);

    // Con 2 en la hora (fuera de los 60 s), dos simultáneos: queda exactamente 3 (no 4) y uno solo vivo.
    await age(pac, 120);
    await requestPortalCode(form({ email: pac }));
    await age(pac, 120);
    const ip2 = newIp();
    req.ip = ip2;
    await Promise.all([requestPortalCode(form({ email: pac })), requestPortalCode(form({ email: pac }))]);
    const rows = await challenges(pac);
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.supersededAt === null && r.consumedAt === null)).toHaveLength(1);
    expect(issueCalls()).toBe(3);
  });

  // ── C-PP2: el canje ───────────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-OTP6] 5 intentos: con el 6.º ni el código bueno entra, y GoTrue no se vuelve a llamar", async () => {
    const pac = fresh("pac-5");
    await addPatient(db, A, { email: pac });
    await requestPortalCode(form({ email: pac }));
    const code = gotrue.lastOtp(pac)!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(await verify({ email: pac, code: wrong })).toEqual(BAD);
    expect(verifyCalls()).toBe(5);
    expect(await verify({ email: pac, code })).toEqual(BAD);
    expect(verifyCalls()).toBe(5);
    expect(gotrue.sessions).toHaveLength(0);
    const [c] = await challenges(pac);
    expect(c).toMatchObject({ attempts: 5, consumedAt: null });
  });

  it("[PP-OTP7] el challenge reemplazado no sirve: el código viejo da error y el intento cuenta contra el nuevo", async () => {
    const pac = fresh("pac-sup");
    await addPatient(db, A, { email: pac });
    // Cuenta ya confirmada: el 2.º código pisa al 1.º en GoTrue ([S16]); el caso de cuenta NUEVA es S16n (hallazgo 42).
    await gotrue.createUser({ email: pac, emailConfirm: true });
    await requestPortalCode(form({ email: pac }));
    const code1 = gotrue.lastOtp(pac)!;
    await age(pac, 61);
    await requestPortalCode(form({ email: pac }));
    const code2 = gotrue.lastOtp(pac)!;
    const [c1, c2] = await challenges(pac);
    expect(c1.supersededAt).not.toBeNull();
    expect(c2.supersededAt).toBeNull();

    if (code1 !== code2) expect(await verify({ email: pac, code: code1 })).toEqual(BAD);
    const after = await challenges(pac);
    expect(after[0].attempts).toBe(0);
    expect(after[1].attempts).toBe(code1 !== code2 ? 1 : 0);
    expect(await verify({ email: pac, code: code2 })).toEqual({ result: null, redirect: "/portal" });
  });

  it("[PP-OTP8] vencido a los 10 min: error sin llamar a GoTrue (el token de GoTrue dura 1 h)", async () => {
    const pac = fresh("pac-exp");
    await addPatient(db, A, { email: pac });
    await requestPortalCode(form({ email: pac }));
    const code = gotrue.lastOtp(pac)!;
    await age(pac, 10 * 60 + 1);
    expect(await verify({ email: pac, code })).toEqual(BAD);
    expect(verifyCalls()).toBe(0);
    expect(gotrue.sessions).toHaveLength(0);
  });

  it("[PP-OTP9] M1/S18: el recovery pendiente de un profesional no abre sesión en el portal (issued=false nunca llega a verifyOtp)", async () => {
    const staff = await addStaff(db, A, "OWNER");
    const staffEmail = `${staff.userId}@test.local`;
    emails.add(staffEmail);
    await addPatient(db, A, { email: staffEmail });
    await gotrue.createUser({ email: staffEmail, emailConfirm: true });
    // «Olvidé mi contraseña» del staff: GoTrue acepta ese código también con type "email" (S18).
    await gotrue.generateLink({ type: "recovery", email: staffEmail });
    const recovery = gotrue.lastOtp(staffEmail)!;

    // Sin ningún challenge: error, sin GoTrue.
    expect(await verify({ email: staffEmail, code: recovery })).toEqual(BAD);
    // Pide el código del portal: challenge issued=false (C-PP1). Canjear el recovery contra él: error, sin GoTrue.
    expect(await requestPortalCode(form({ email: staffEmail }))).toEqual(SENT);
    const [c] = await challenges(staffEmail);
    expect(c.issued).toBe(false);
    expect(await verify({ email: staffEmail, code: recovery })).toEqual(BAD);
    expect(verifyCalls()).toBe(0);
    expect(gotrue.sessions).toHaveLength(0);
    expect((await challenges(staffEmail))[0].attempts).toBe(0);
  });

  // Bajo del revisor de W2: si `signOut` devuelve error (supabase-js no tira), la sesión que GoTrue acaba de abrir quedaba
  // en las cookies `sb-*` de la respuesta: una cuenta staff salía del canje con la sesión puesta.
  it("[PP-OTP21] [PP-W2F14] signOut con error → se borran a mano las cookies sb-* (las demás no)", async () => {
    const pac = fresh("pac-staff-so");
    await addPatient(db, A, { email: pac });
    await requestPortalCode(form({ email: pac }));
    const code = gotrue.lastOtp(pac)!;
    const userId = [...gotrue.users.values()].find((u) => u.email === pac)!.id;
    await db.userProfile.create({ data: { id: userId, email: pac } });
    authUsers.add(userId);
    await db.membership.create({ data: { userId, tenantId: A.tenantId, role: "ASSISTANT", acceptedAt: new Date() } });
    sb.signOutError = { name: "AuthApiError", status: 500, message: "fake" };
    req.jar.set("sb-local-auth-token", "sesion");
    req.jar.set("sb-local-auth-token.0", "parte");
    req.jar.set("ks_ui", "tablet");

    expect(await verify({ email: pac, code })).toEqual(BAD);
    expect(sb.signOuts).toEqual([{ scope: "local" }]);
    expect([...req.jar.keys()].filter((k) => k.startsWith("sb-"))).toEqual([]);
    expect(req.jar.get("ks_ui")).toBe("tablet");
  });

  it("[PP-OTP10] M1: un email que pasa a ser staff entre el pedido y el canje → signOut local y error único", async () => {
    const pac = fresh("pac-staff");
    const patientId = await addPatient(db, A, { email: pac });
    await requestPortalCode(form({ email: pac }));
    const code = gotrue.lastOtp(pac)!;
    const userId = [...gotrue.users.values()].find((u) => u.email === pac)!.id;
    // Lo invitan como Secretaría (ASSISTANT) con el mismo email antes de que canjee.
    await db.userProfile.create({ data: { id: userId, email: pac } });
    authUsers.add(userId);
    await db.membership.create({ data: { userId, tenantId: A.tenantId, role: "ASSISTANT", acceptedAt: new Date() } });

    expect(await verify({ email: pac, code })).toEqual(BAD);
    expect(gotrue.sessions).toHaveLength(1); // GoTrue la abrió…
    expect(sb.signOuts).toEqual([{ scope: "local" }]); // …y la app la cerró.
    const p = await db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { userId: true } });
    expect(p.userId).toBeNull();
    expect((await challenges(pac))[0].consumedAt).not.toBeNull();
  });

  it("[PP-OTP11] ok: consume, crea el UserProfile, vincula la ficha, limpia el consultorio activo y redirige con safePortalNext", async () => {
    const cases: Array<[string | undefined, string]> = [
      ["https://evil.example/portal", "/portal"],
      ["//evil.example", "/portal"],
      ["/dashboard", "/portal"],
      ["/portal/../dashboard", "/portal"],
      [`/portal/c/${A.slug}/turnos`, `/portal/c/${A.slug}/turnos`],
      [undefined, "/portal"],
    ];
    for (const [next, want] of cases) {
      const pac = fresh("pac-ok");
      const patientId = await addPatient(db, A, { email: pac });
      req.jar.set(ACTIVE_TENANT_COOKIE, "otro-consultorio");
      await requestPortalCode(form({ email: pac }));
      const code = gotrue.lastOtp(pac)!;
      // Pegado con espacio, como lo deja el autocompletado.
      const r = await verify({ email: ` ${pac.toUpperCase()} `, code: `${code.slice(0, 3)} ${code.slice(3)}`, ...(next ? { next } : {}) });
      expect(r).toEqual({ result: null, redirect: want });
      const userId = gotrue.sessions.at(-1)!.userId;
      expect(await db.userProfile.findUnique({ where: { id: userId }, select: { email: true } })).toEqual({ email: pac });
      const p = await db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { userId: true } });
      expect(p.userId).toBe(userId);
      expect((await challenges(pac))[0]).toMatchObject({ attempts: 1 });
      expect((await challenges(pac))[0].consumedAt).not.toBeNull();
      expect(req.jar.get(ACTIVE_TENANT_COOKIE)).toBe("");
      // Un solo uso: el mismo código otra vez no entra.
      expect(await verify({ email: pac, code })).toEqual(BAD);
    }
    expect(sb.signOuts).toHaveLength(0);
  });

  it("[PP-OTP12] los logs no contienen el código, el email ni el next (pedido, canje ok y canje fallido)", async () => {
    const seen: string[] = [];
    for (const lvl of ["debug", "info", "warn", "error"] as const) {
      const orig = logger[lvl].bind(logger);
      vi.spyOn(logger, lvl).mockImplementation((...a: Parameters<typeof logger.info>) => {
        seen.push(JSON.stringify(a));
        return orig(...a);
      });
    }
    for (const lvl of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, lvl).mockImplementation((...a: unknown[]) => void seen.push(JSON.stringify(a)));
    }
    const pac = fresh("pac-log");
    await addPatient(db, A, { email: pac });
    const next = `/portal/c/${A.slug}/turnos?marca=zz-next-secreto`;
    await requestPortalCode(form({ email: pac }));
    const code = gotrue.lastOtp(pac)!;
    await verify({ email: pac, code: code === "000000" ? "111111" : "000000", next });
    expect(await verify({ email: pac, code, next })).toEqual({ result: null, redirect: next });
    const staff = await addStaff(db, A, "ADMIN");
    const staffEmail = `${staff.userId}@test.local`;
    emails.add(staffEmail);
    await requestPortalCode(form({ email: staffEmail }));
    await verify({ email: staffEmail, code: "123456", next });

    expect(seen.length).toBeGreaterThan(3);
    const all = seen.join("\n").toLowerCase();
    expect(all).not.toContain(code);
    expect(all).not.toContain(pac.toLowerCase());
    expect(all).not.toContain(staffEmail.toLowerCase());
    expect(all).not.toContain("zz-next-secreto");
  });

  // ── Flag, alcance, purga ──────────────────────────────────────────────────────────────────────────────────────────

  it("[PP-OTP13] PORTAL_AUTH_MODE=link (default): misma respuesta, sin challenge ni GoTrue; el canje da error", async () => {
    delete process.env.PORTAL_AUTH_MODE;
    const pac = fresh("pac-link");
    await addPatient(db, A, { email: pac });
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(await challenges(pac)).toHaveLength(0);
    expect(issueCalls()).toBe(0);
    expect(mail.sent).toHaveLength(0);
    expect(await verify({ email: pac, code: "123456" })).toEqual(BAD);
    expect(verifyCalls()).toBe(0);
  });

  it("[PP-OTP14] alcance: sin ficha no emite; con la cookie ks_claim válida del turnero sí; con una cuenta ya vinculada también", async () => {
    const nuevo = fresh("turnero-solo-cel");
    expect(await requestPortalCode(form({ email: nuevo }))).toEqual(SENT);
    expect(issueCalls()).toBe(0);
    await age(nuevo, 61);
    req.jar.set(PORTAL_CLAIM_COOKIE, "basura.firmada");
    await requestPortalCode(form({ email: nuevo }));
    expect(issueCalls()).toBe(0);
    await age(nuevo, 61);
    const patientId = await addPatient(db, A, {});
    req.jar.set(PORTAL_CLAIM_COOKIE, makePortalClaimCookie({ tenantId: A.tenantId, patientId, bookingId: "bk_test_1" }));
    await requestPortalCode(form({ email: nuevo }));
    expect(issueCalls()).toBe(1);
    expect(mail.sent.map((m) => m.to)).toEqual([nuevo]);

    // Cuenta vinculada cuya ficha ya no tiene ese email.
    req.jar.clear();
    const vinculado = fresh("vinculado");
    const uid = await profile(vinculado);
    await db.patient.create({
      data: { tenantId: A.tenantId, firstName: "V", lastName: "V", documentId: `DNI-${uniqueSuffix()}`, userId: uid, email: null },
    });
    await requestPortalCode(form({ email: vinculado }));
    expect(issueCalls()).toBe(2);
  });

  it("[PP-OTP15] GoTrue no emite → misma respuesta, challenge issued=false y nada que canjear", async () => {
    const pac = fresh("pac-fail");
    await addPatient(db, A, { email: pac });
    gotrue.failNext("rate_limited", "generateEmailOtp");
    expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
    expect(mail.sent).toHaveLength(0);
    const [c] = await challenges(pac);
    expect(c.issued).toBe(false);
    expect(await verify({ email: pac, code: "123456" })).toEqual(BAD);
    expect(verifyCalls()).toBe(0);
  });

  it("[PP-OTP16] C-PP1 también en el link: un superadmin o deshabilitado con ficha no recibe magic link", async () => {
    for (const data of [{ isPlatformAdmin: true }, { disabledAt: new Date() }]) {
      const e = fresh("link-blk");
      await profile(e, data);
      await addPatient(db, A, { email: e });
      expect(await requestPortalLink(form({ email: e }))).toMatchObject({ ok: true });
    }
    expect(gotrue.calls.filter((c) => c.method === "generateLink")).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
  });

  it("[PP-OTP18] H-ID-3: la cuenta pasa a superadmin o deshabilitada entre el pedido y el canje → signOut local y error único", async () => {
    for (const data of [{ isPlatformAdmin: true }, { disabledAt: new Date() }]) {
      sb.signOuts.length = 0;
      const pac = fresh("pac-deny");
      const patientId = await addPatient(db, A, { email: pac });
      await requestPortalCode(form({ email: pac }));
      const code = gotrue.lastOtp(pac)!;
      const userId = [...gotrue.users.values()].find((u) => u.email === pac)!.id;
      // El perfil existe con OTRO email (cambió de email en la app): solo el userId lo delata (`portalAccountDenial`).
      await db.userProfile.create({ data: { id: userId, email: `otro-${uniqueSuffix()}@test.local`, ...data } });
      authUsers.add(userId);
      expect(await verify({ email: pac, code })).toEqual(BAD);
      expect(sb.signOuts).toEqual([{ scope: "local" }]);
      expect((await db.patient.findUniqueOrThrow({ where: { id: patientId }, select: { userId: true } })).userId).toBeNull();
    }
  });

  it("[PP-OTP19] C-PP3 (H-CLAIM-2): con ks_claim del turnero, el canje reclama la ficha (mismo email → linked; sin email → pedido) y consume la cookie", async () => {
    const pubBooking = async (patientId: string, days: number) =>
      (
        await db.booking.create({
          data: {
            tenantId: A.tenantId,
            practitionerId: A.practitionerId,
            serviceId: A.serviceId,
            patientId,
            scheduledFor: new Date(Date.now() + days * 86_400_000),
            durationMin: 45,
            idempotencyKey: `pub:${A.tenantId}:${randomUUID()}`,
            status: "CONFIRMED",
          },
          select: { id: true },
        })
      ).id;
    const selfCreated = async (email: string | null) => {
      const patientId = (
        await db.patient.create({
          data: {
            tenantId: A.tenantId,
            firstName: "Turnero",
            lastName: "Online",
            documentId: `DNI-${uniqueSuffix()}`,
            email,
            selfCreatedAt: new Date(),
          },
          select: { id: true },
        })
      ).id;
      const bookingId = await pubBooking(patientId, 20 + Math.floor(Math.random() * 30));
      return { patientId, cookie: makePortalClaimCookie({ tenantId: A.tenantId, patientId, bookingId }) };
    };
    const signIn = async (email: string, cookie: string) => {
      req.jar.clear();
      req.jar.set(PORTAL_CLAIM_COOKIE, cookie);
      expect(await requestPortalCode(form({ email }))).toEqual(SENT);
      const r = await verify({ email, code: gotrue.lastOtp(email)! });
      expect(r).toEqual({ result: null, redirect: "/portal" });
      // Una prueba se usa una vez: la cookie queda vacía (consumida) vincule o no.
      expect(req.jar.get(PORTAL_CLAIM_COOKIE)).toBe("");
      return gotrue.sessions.at(-1)!.userId;
    };

    // Mismo email: vínculo directo por CAS.
    const mine = fresh("claim-mismo");
    const a = await selfCreated(mine);
    const uidA = await signIn(mine, a.cookie);
    expect((await db.patient.findUniqueOrThrow({ where: { id: a.patientId }, select: { userId: true } })).userId).toBe(uidA);

    // Ficha sin email (solo celular): nunca vínculo directo, queda el pedido al consultorio (M3, R1).
    const solo = fresh("claim-sin-email");
    const b = await selfCreated(null);
    const uidB = await signIn(solo, b.cookie);
    expect((await db.patient.findUniqueOrThrow({ where: { id: b.patientId }, select: { userId: true } })).userId).toBeNull();
    const reqs = await db.portalLinkRequest.findMany({ where: { tenantId: A.tenantId, patientId: b.patientId } });
    expect(reqs.map((r) => [r.userId, r.status])).toEqual([[uidB, "PENDING"]]);
    expect(sb.signOuts).toHaveLength(0);
  });

  // ── PP-ZF1 (cierre de PP): ZA-1 y ZA-2 de `wip-20/pp-z-findings.md` ─────────────────────────────────────────────

  it("[PP-ZF1-1h] ZA-1: con «Email OTP Length» 6 u 8, el código entra; 5 o 9 dígitos no gastan intento ni llaman a GoTrue", async () => {
    for (const otpLength of [6, 8] as const) {
      gotrue = new GotrueFake({ otpLength });
      sb.gotrue = gotrue;
      __setAuthAdminForTests(gotrue);
      __setAuthAdminOtpForTests(gotrue);
      __setOtpPortForTests(createOtpPort({ client: () => gotrue.authClient() }));
      req.jar.clear();
      req.ip = newIp();
      mail.sent.length = 0;
      const pac = fresh(`largo${otpLength}`);
      await addPatient(db, A, { email: pac });
      expect(await requestPortalCode(form({ email: pac }))).toEqual(SENT);
      const code = gotrue.lastOtp(pac)!;
      expect(code).toHaveLength(otpLength);
      // El mail salió (la validación de forma del mail admite 6 a 8).
      expect(mail.sent.map((m) => m.to)).toEqual([pac]);
      // Cortos o largos: el error único, sin GoTrue y SIN gastar uno de los 5 intentos.
      for (const bad of ["12345", "123456789"]) expect(await verify({ email: pac, code: bad })).toEqual(BAD);
      expect(verifyCalls()).toBe(0);
      expect((await challenges(pac))[0].attempts).toBe(0);
      expect(await verify({ email: pac, code })).toEqual({ result: null, redirect: "/portal" });
      expect(verifyCalls()).toBe(1);
      expect((await challenges(pac))[0]).toMatchObject({ attempts: 1 });
      expect((await challenges(pac))[0].consumedAt).not.toBeNull();
    }
  });

  it("[PP-ZF1-ZA2] ZA-2: la cookie ks_claim solo emite para el contacto de SU ficha (sin email o el mismo); otro email, camino normal", async () => {
    const cookieFor = async (email: string | null) => {
      const patientId = (
        await db.patient.create({
          data: { tenantId: A.tenantId, firstName: "T", lastName: "O", documentId: `DNI-${uniqueSuffix()}`, email, selfCreatedAt: new Date() },
          select: { id: true },
        })
      ).id;
      return makePortalClaimCookie({ tenantId: A.tenantId, patientId, bookingId: `bk_${uniqueSuffix()}` });
    };

    // Ficha con email de la persona; la cookie se usa para pedir códigos a una casilla ajena (sin ficha): NO se emite,
    // la respuesta es la misma y el challenge queda issued=false (nada que canjear).
    const suya = fresh("za2-suya");
    const ajena = fresh("za2-ajena");
    req.jar.set(PORTAL_CLAIM_COOKIE, await cookieFor(suya));
    expect(await requestPortalCode(form({ email: ajena }))).toEqual(SENT);
    expect(issueCalls()).toBe(0);
    expect(mail.sent).toHaveLength(0);
    expect((await challenges(ajena)).map((c) => c.issued)).toEqual([false]);
    // Con la misma cookie y SU email (otra capitalización): sí.
    expect(await requestPortalCode(form({ email: suya.toUpperCase() }))).toEqual(SENT);
    expect(issueCalls()).toBe(1);
    expect(mail.sent.map((m) => m.to)).toEqual([suya]);

    // Ficha sin email (solo celular, fila 70): la cookie sigue abriendo la puerta para el email que se tipee.
    req.jar.clear();
    req.ip = newIp();
    const nueva = fresh("za2-sin-email");
    req.jar.set(PORTAL_CLAIM_COOKIE, await cookieFor(null));
    expect(await requestPortalCode(form({ email: nueva }))).toEqual(SENT);
    expect(issueCalls()).toBe(2);

    // Cookie de una ficha con OTRO email, pero el pedido es de un paciente con ficha propia: camino normal (emite).
    req.jar.clear();
    req.ip = newIp();
    const conFicha = fresh("za2-con-ficha");
    await addPatient(db, A, { email: conFicha });
    req.jar.set(PORTAL_CLAIM_COOKIE, await cookieFor(fresh("za2-otra")));
    expect(await requestPortalCode(form({ email: conFicha }))).toEqual(SENT);
    expect(issueCalls()).toBe(3);
  });

  it("[PP-OTP17] purga diaria (B-4): borra lo de más de 2 días y deja lo reciente", async () => {
    const e = fresh("purga");
    const k = key(e);
    const ipk = portalOtpIpKey(req.ip)!;
    await db.$executeRaw`INSERT INTO "PortalOtpChallenge" ("id","emailKey","ipKey","issued","createdAt","expiresAt")
      VALUES (${`old-${uniqueSuffix()}`}, ${k}, ${ipk}, false, now() - interval '3 days', now() - interval '3 days' + interval '10 minutes'),
             (${`new-${uniqueSuffix()}`}, ${k}, ${ipk}, false, now() - interval '1 day', now() - interval '1 day' + interval '10 minutes')`;
    const r = await runPortalOtpPurge();
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    const left = await challenges(e);
    expect(left).toHaveLength(1);
    expect(left[0].id.startsWith("new-")).toBe(true);
  });
});

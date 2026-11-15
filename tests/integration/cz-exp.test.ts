/**
 * CZ W1 · CZ-EXP · `[CZ-EXP1..9]` — ZA-8 (BC2, decisión 4 de Martin del 15-nov): el export completo del consultorio
 * (`GET /api/consultorio/export`) pide la 2FA prendida y el código fresco (step-up, 10 min) de ESTA sesión.
 *
 * Por qué: desde BC2 el export es la única vía que trae TODA la historia clínica (de todos los autores, también para el
 * Titular sin agenda, que en la app no ve HC). Con la sesión abierta en una PC compartida, o con la contraseña y la 2FA
 * ya pasadas hace horas, un GET bajaba el consultorio entero. La custodia de HC ya pedía step-up; el export, no.
 *
 * Símbolos REALES: el route handler `GET`, `requireStepUp` (lee el flag de 2FA del perfil y la cookie `kine_stepup`
 * firmada contra el `session_id` del token) y la action nueva `confirmTenantExportStepUp`. Se mockea SOLO lo externo:
 * la sesión de Supabase (token con `aal`/`session_id`, molde `titularWith2FA` de hcr-grants) y las cookies
 * (integration-setup). El mock de `requireStepUp` de `tenant-export.test.ts` NO aplica acá (otro archivo).
 *
 * Efecto observable: el status, que el cuerpo no trae PHI, que no queda `tenant.export.started` (no se leyó nada) y que
 * el 403 del step-up no gasta el cupo de 3 por hora.
 *
 * Tres roles: `npm run test:integration -- cz-exp`, `:owner` (BYPASSRLS = prod) y `:service`.
 */
const tok = vi.hoisted(() => ({ claims: null as null | { session_id: string; aal: string } }));
vi.mock("@/lib/supabase/server", async () => {
  const { currentTestUser } = await import("@/tests/helpers/actor");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = (): string | null => {
    const u = currentTestUser();
    if (!u || !tok.claims) return null;
    const payload = {
      sub: u.id,
      email: u.email,
      role: "authenticated",
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...tok.claims,
    };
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

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { GET as exportTenant } from "@/app/api/consultorio/export/route";
import { confirmTenantExportStepUp } from "@/lib/tenant-export-stepup";
import { makeTwoFactorProofValue, setStepUpCookie, STEP_UP_COOKIE, TWO_FACTOR_COOKIE } from "@/lib/two-factor-cookie";
import { StepUpRequiredError, TwoFactorSetupRequiredError } from "@/lib/two-factor-step-up";
import { classifyStepUpError } from "@/lib/two-factor-logic";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const URL_ = "http://localhost/api/consultorio/export";
const PHI = /CZEXP-PHI/;

describe.skipIf(!RUN)("[CZ-EXP] export completo con 2FA y step-up (ZA-8 de BC2)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant; // activo
  let S: EphemeralTenant; // suspendido (BO-D4: el Titular igual exporta, ahora con el código)
  let H: EphemeralTenant; // casa del superadmin (soporte)

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db, { status: "SUSPENDED" });
    H = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    // PHI marcada: si un 403/401 la deja salir, el escaneo del cuerpo la ve.
    await addPatient(db, A, { firstName: `CZEXP-PHI-${uniqueSuffix()}` });
    await addPatient(db, S, { firstName: `CZEXP-PHI-${uniqueSuffix()}` });
  }, 60_000);

  afterAll(async () => {
    tok.claims = null;
    if (db) {
      for (const t of [A, S, H]) await t?.cleanup();
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  afterEach(async () => {
    tok.claims = null;
    cookies().delete(TWO_FACTOR_COOKIE);
    cookies().delete(STEP_UP_COOKIE);
    cookies().delete(SUPPORT_COOKIE);
    cookies().delete("kine_tenant");
    for (const t of [A, S, H]) {
      if (t) await db.userProfile.update({ where: { id: t.userId }, data: { twoFactorTotp: false, twoFactorEmail: false } });
    }
  });

  /** Molde `titularWith2FA` (hcr-grants:180-185): 2FA prendida, sesión AAL2 y, si `stepUp`, la cookie fresca. */
  async function with2FA(userId: string, opts: { totp: boolean; stepUp: boolean }) {
    await db.userProfile.update({ where: { id: userId }, data: { twoFactorTotp: opts.totp } });
    tok.claims = { session_id: `sess-${userId}`, aal: opts.totp ? "aal2" : "aal1" };
    if (opts.stepUp) setStepUpCookie(userId, `sess-${userId}`);
    asUser(userId);
  }

  const startedAudits = (tenantId: string) =>
    db.auditEvent.count({ where: { tenantId, action: "tenant.export.started" } });

  it("[CZ-EXP1] Titular con 2FA y código fresco de esta sesión → 200 y el archivo sale", async () => {
    await with2FA(A.userId, { totp: true, stepUp: true });
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment/);
    const text = await res.text();
    expect(text).toMatch(PHI); // es el export de verdad, con los datos
    expect(JSON.parse(text).manifest.tenant.id).toBe(A.tenantId);
  });

  it("[CZ-EXP2] Titular con 2FA SIN código fresco (pegar la URL directo) → 403, sin datos ni audit de inicio", async () => {
    const before = await startedAudits(A.tenantId);
    await with2FA(A.userId, { totp: true, stepUp: false });
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).not.toMatch(PHI);
    expect(await startedAudits(A.tenantId)).toBe(before);
  });

  it("[CZ-EXP3] Titular SIN 2FA → 403 (hay que configurarla primero), sin datos", async () => {
    const before = await startedAudits(A.tenantId);
    await with2FA(A.userId, { totp: false, stepUp: false });
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toMatch(PHI);
    expect(await startedAudits(A.tenantId)).toBe(before);
  });

  it("[CZ-EXP4] la cookie de step-up de OTRA sesión no vale (atada al session_id del token) → 403", async () => {
    await with2FA(A.userId, { totp: true, stepUp: false });
    setStepUpCookie(A.userId, "sess-otra-pc");
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toMatch(PHI);
  });

  // ZA de CZ: las otras dos formas de colar una cookie de step-up que [CZ-EXP4] no cubría. Por qué: la ruta es la barrera
  // real (pegar la URL), y `requireStepUp` decide con `verifySessionProof` (usuario + sesión + vencimiento + firma). Un
  // código pedido hace más de 10 min (la PC compartida que alguien dejó abierta) o la cookie de OTRA persona en el mismo
  // navegador no pueden abrir el export de toda la HC.
  it("[CZ-ZA3] cookie de step-up VENCIDA (> 10 min) o de OTRO usuario (misma sesión) → 403, sin datos ni audit", async () => {
    const before = await startedAudits(A.tenantId);
    await with2FA(A.userId, { totp: true, stepUp: false });
    // Vencida: emitida hace 11 min (TTL de 10 min).
    cookies().set(STEP_UP_COOKIE, makeTwoFactorProofValue("step_up", A.userId, `sess-${A.userId}`, Date.now() - 11 * 60_000));
    const stale = await exportTenant(new Request(URL_));
    expect(stale.status).toBe(403);
    expect(await stale.text()).not.toMatch(PHI);
    // De otro usuario (el Titular de S) firmada con el session_id de A: el uid no coincide.
    cookies().set(STEP_UP_COOKIE, makeTwoFactorProofValue("step_up", S.userId, `sess-${A.userId}`));
    const foreign = await exportTenant(new Request(URL_));
    expect(foreign.status).toBe(403);
    expect(await foreign.text()).not.toMatch(PHI);
    // La action del botón responde igual (pide el código, no deja pasar).
    await expect(confirmTenantExportStepUp()).rejects.toBeInstanceOf(StepUpRequiredError);
    expect(await startedAudits(A.tenantId)).toBe(before);
    // Control: con la cookie fresca de A, sí.
    setStepUpCookie(A.userId, `sess-${A.userId}`);
    const ok = await exportTenant(new Request(URL_));
    expect(ok.status).toBe(200);
    await ok.text();
  });

  it("[CZ-EXP5] la 2FA pendiente sigue cortando ANTES (401), aunque haya una cookie de step-up", async () => {
    await db.userProfile.update({ where: { id: A.userId }, data: { twoFactorTotp: true } });
    tok.claims = null; // sin token legible → 2FA pendiente (PL-Z a2#2)
    setStepUpCookie(A.userId, `sess-${A.userId}`);
    asUser(A.userId);
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(401);
    expect(await res.text()).not.toMatch(PHI);
  });

  it("[CZ-EXP6] el 403 del step-up no gasta el cupo de 3 por hora: después de 4 rechazos, con el código sale", async () => {
    await with2FA(A.userId, { totp: true, stepUp: false });
    for (let i = 0; i < 4; i++) expect((await exportTenant(new Request(URL_))).status).toBe(403);
    setStepUpCookie(A.userId, `sess-${A.userId}`);
    const ok = await exportTenant(new Request(URL_));
    expect(ok.status).toBe(200);
    await ok.text();
  });

  it("[CZ-EXP7] Titular de un consultorio SUSPENDIDO (sin Actor, /suspendido): sin código 403, con código 200", async () => {
    await with2FA(S.userId, { totp: true, stepUp: false });
    expect((await exportTenant(new Request(URL_))).status).toBe(403);
    setStepUpCookie(S.userId, `sess-${S.userId}`);
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(200);
    expect(JSON.parse(await res.text()).manifest.tenant.id).toBe(S.tenantId);
  });

  it("[CZ-EXP8] soporte sigue en 403 aunque el superadmin tenga su código fresco", async () => {
    await with2FA(H.userId, { totp: true, stepUp: true });
    const r = await startSupport(A.tenantId, "Ayuda con el export");
    expect(r.ok).toBe(true);
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toMatch(PHI);
  });

  it("[CZ-EXP9] la action del botón: con código fresco ok; sin código pide step-up; sin 2FA pide configurarla; sin sesión, error", async () => {
    await with2FA(A.userId, { totp: true, stepUp: true });
    expect(await confirmTenantExportStepUp()).toEqual({ ok: true, data: null });

    cookies().delete(STEP_UP_COOKIE);
    const stepUp = await confirmTenantExportStepUp().catch((e: unknown) => e);
    expect(stepUp).toBeInstanceOf(StepUpRequiredError);
    // Lo que lee el cliente (`useStepUpAction` / la variante en línea de /suspendido): el digest.
    expect(classifyStepUpError(stepUp)).toEqual({ kind: "step_up" });

    await with2FA(A.userId, { totp: false, stepUp: false });
    const setup = await confirmTenantExportStepUp().catch((e: unknown) => e);
    expect(setup).toBeInstanceOf(TwoFactorSetupRequiredError);
    expect(classifyStepUpError(setup)).toEqual({ kind: "setup" });

    // El Titular del suspendido también confirma (no hay Actor: la action no usa getActor).
    await with2FA(S.userId, { totp: true, stepUp: true });
    expect(await confirmTenantExportStepUp()).toEqual({ ok: true, data: null });

    asAnonymous();
    tok.claims = null;
    const anon = await confirmTenantExportStepUp();
    expect(anon.ok).toBe(false);
  });
});

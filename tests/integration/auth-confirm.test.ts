/**
 * IAM-2c · `/auth/confirm` resistente a escáneres (GET → `/auth/confirm/continuar` → POST).
 *
 * Bug que lo motiva: Outlook Safe Links (y otros escáneres) abren los links de los mails antes que la
 * persona. Con el GET que canjeaba el token (`verifyOtp`), el escáner lo gastaba y la persona llegaba a
 * «El link venció o ya se usó» con la cuenta ya verificada (o sin poder resetear).
 *
 * Se corren los handlers REALES (`GET`/`POST` del route) contra Postgres; solo se mockea la red de
 * Supabase (`verifyOtp`, con registro a mano) y cookies/headers de Next (integration-setup.ts).
 * Se afirma el efecto observable: el redirect, si se llamó o no a `verifyOtp`, la fila de UserProfile y la
 * cookie `ks_recovery` (AUDIT §5.20: solo en `recovery`, firmada, del mismo usuario).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import { RECOVERY_COOKIE, verifyRecoveryCookie } from "@/lib/recovery-cookie";
import { env } from "@/lib/env";
import { ACTIVE_TENANT_COOKIE } from "@/lib/active-tenant-cookie";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { PORTAL_CLAIM_COOKIE, makePortalClaimCookie } from "@/lib/portal-claim-token";

const sb = vi.hoisted(() => ({
  calls: [] as Array<{ type: string; token_hash: string }>,
  signOuts: 0,
  result: null as null | {
    user: { id: string; email: string; email_confirmed_at?: string; user_metadata?: Record<string, unknown> } | null;
    error: { message: string } | null;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: {
      verifyOtp: async (p: { type: string; token_hash: string }) => {
        sb.calls.push(p);
        const r = sb.result ?? { user: null, error: { message: "Token has expired or is invalid" } };
        return { data: { user: r.user, session: r.user ? {} : null }, error: r.error };
      },
      signOut: async () => {
        sb.signOuts += 1;
        return { error: null };
      },
    },
  }),
}));

import { GET, POST } from "@/app/auth/confirm/route";

const RUN = process.env.INTEGRATION === "1";
const ORIGIN = new URL(env.NEXT_PUBLIC_APP_URL).origin;
const HASH = "f".repeat(56);

const get = (q: string) => GET(new Request(`${ORIGIN}/auth/confirm?${q}`));
const post = (fields: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }) =>
  POST(
    new Request(`${ORIGIN}/auth/confirm`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
    })
  );
const location = (r: Response) => {
  const l = r.headers.get("location");
  if (!l) return null;
  const u = new URL(l, ORIGIN);
  return `${u.pathname}${u.search}`;
};

describe.skipIf(!RUN)("/auth/confirm · GET no consume, POST canjea", () => {
  let db: PrismaClient;
  const users: string[] = [];

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });
  beforeEach(() => {
    sb.calls = [];
    sb.signOuts = 0;
    sb.result = null;
    cookies().delete(RECOVERY_COOKIE);
  });

  const newUser = () => {
    const id = `test-user-confirm-${uniqueSuffix()}`;
    users.push(id);
    return { id, email: `${id}@test.local` };
  };

  it("[IAM-2c] el GET de /auth/confirm no consume el token: redirige a continuar sin llamar a verifyOtp", async () => {
    const r = await get(`token_hash=${HASH}&type=signup&next=/onboarding`);
    expect(sb.calls).toHaveLength(0);
    expect(r.status).toBe(303);
    expect(location(r)).toBe(`/auth/confirm/continuar?token_hash=${HASH}&type=signup&next=%2Fonboarding`);
    // El token viaja en la URL: ni cache intermedio ni Referer a otro sitio.
    expect(r.headers.get("cache-control")).toBe("no-store");
    // El no-referrer lo pone `next.config.mjs` ([PP-ZF4-1], hallazgo 150): la route ya no lo manda (salían dos valores).
    expect(r.headers.get("referrer-policy")).toBeNull();
  });

  it("GET con next ajeno: el next ya sale saneado hacia continuar", async () => {
    const r = await get(`token_hash=${HASH}&type=signup&next=${encodeURIComponent("//evil.com")}`);
    expect(location(r)).toBe(`/auth/confirm/continuar?token_hash=${HASH}&type=signup&next=%2Fdashboard`);
  });

  it("GET sin token o con type desconocido → /login?error=link_invalid, sin verifyOtp", async () => {
    for (const q of [`type=signup`, `token_hash=${HASH}&type=email_change`, ``]) {
      const r = await get(q);
      expect(location(r)).toBe("/login?error=link_invalid");
    }
    expect(sb.calls).toHaveLength(0);
  });

  it("[IAM-2c] un POST de otro origen se rechaza sin canjear el token", async () => {
    const r = await post({ token_hash: HASH, type: "recovery", next: "/reset" }, { origin: "https://evil.example" });
    expect(sb.calls).toHaveLength(0);
    expect(location(r)).toBe("/login?error=link_invalid");
    expect(cookies().get(RECOVERY_COOKIE)).toBeUndefined();
  });

  it("POST cross-site sin Origin (Sec-Fetch-Site) también se rechaza", async () => {
    const r = await post({ token_hash: HASH, type: "signup" }, { "sec-fetch-site": "cross-site" });
    expect(sb.calls).toHaveLength(0);
    expect(location(r)).toBe("/login?error=link_invalid");
  });

  it("POST propio de signup: verifyOtp, upsert del UserProfile, 303 a next, sin cookie de recovery", async () => {
    const u = newUser();
    sb.result = { user: { id: u.id, email: u.email.toUpperCase(), user_metadata: { full_name: "Ana Pérez" } }, error: null };
    const r = await post({ token_hash: HASH, type: "signup", next: "/onboarding" });
    expect(sb.calls).toEqual([{ type: "signup", token_hash: HASH }]);
    expect(r.status).toBe(303);
    expect(location(r)).toBe("/onboarding");
    const prof = await db.userProfile.findUnique({ where: { id: u.id } });
    expect(prof).toMatchObject({ email: u.email, fullName: "Ana Pérez" });
    expect(cookies().get(RECOVERY_COOKIE)).toBeUndefined();
  });

  it("POST de recovery: deja ks_recovery firmada para ESE usuario y va a /reset (AUDIT §5.20)", async () => {
    const u = newUser();
    sb.result = { user: { id: u.id, email: u.email }, error: null };
    const r = await post({ token_hash: HASH, type: "recovery", next: "/reset" });
    expect(location(r)).toBe("/reset");
    const c = cookies().get(RECOVERY_COOKIE)?.value;
    expect(verifyRecoveryCookie(c, u.id)).toBe(true);
    expect(verifyRecoveryCookie(c, "otro-usuario")).toBe(false);
  });

  it("POST con next ajeno (el form se puede adulterar): vuelve a sanearse en el POST", async () => {
    const u = newUser();
    sb.result = { user: { id: u.id, email: u.email }, error: null };
    const r = await post({ token_hash: HASH, type: "magiclink", next: "https://evil.com/x" });
    expect(location(r)).toBe("/dashboard");
  });

  it("POST con token vencido o ya usado → /login?error=link_invalid, sin perfil ni cookie", async () => {
    const r = await post({ token_hash: HASH, type: "recovery", next: "/reset" });
    expect(sb.calls).toHaveLength(1);
    // IAM-2d: el login recibe el tipo de link para ofrecer una sola salida («olvidé mi contraseña»).
    expect(location(r)).toBe("/login?error=link_invalid&link=recovery");
    expect(cookies().get(RECOVERY_COOKIE)).toBeUndefined();
  });

  it("[IAM-3c] magic link del portal (next=/portal): vincula la ficha del paciente y borra kine_tenant (decisión 6)", async () => {
    // Antes de IAM-3c el vínculo Patient.userId no ocurría nunca (solo con `?tenant=`, que nadie armaba) y el portal
    // andaba solo por el match de email: «staff ≠ paciente» (AUDIT §5.22) no tenía de dónde agarrarse.
    const t = await createEphemeralTenant(db);
    try {
      const u = newUser();
      const pid = await addPatient(db, t, { email: u.email });
      // Cookie de una sesión anterior (otro usuario en la misma compu): todo login arranca sin consultorio activo.
      cookies().set(ACTIVE_TENANT_COOKIE, t.tenantId);
      sb.result = { user: { id: u.id, email: u.email, email_confirmed_at: new Date().toISOString() }, error: null };
      const r = await post({ token_hash: HASH, type: "magiclink", next: "/portal" });
      expect(sb.calls).toEqual([{ type: "magiclink", token_hash: HASH }]);
      expect(location(r)).toBe("/portal");
      expect((await db.patient.findUniqueOrThrow({ where: { id: pid } })).userId).toBe(u.id);
      expect(await db.patientTenantLink.count({ where: { patientId: pid, tenantId: t.tenantId } })).toBe(1);
      expect(cookies().get(ACTIVE_TENANT_COOKIE)?.value ?? "").toBe("");
    } finally {
      // La ficha apunta al UserProfile: se borra el consultorio (y la ficha) antes que el perfil en afterAll.
      await t.cleanup();
    }
  });

  it("[ES4-P4.Z] email de OTRO UserProfile (P2002 en el upsert) → sesión cerrada y /login?error=oauth_failed, no 500", async () => {
    // Hallazgo S24v: el upsert por id choca con el único de email cuando otro perfil ya tiene ese email (cuenta
    // recreada en Supabase con id nuevo). Antes el POST tiraba y Next devolvía 500 con la sesión de GoTrue abierta.
    const owner = newUser();
    await db.userProfile.create({ data: { id: owner.id, email: owner.email } });
    const intruder = newUser();
    sb.result = { user: { id: intruder.id, email: owner.email, email_confirmed_at: new Date().toISOString() }, error: null };
    const r = await post({ token_hash: HASH, type: "magiclink", next: "/portal" });
    expect(r.status).toBe(303);
    expect(location(r)).toBe("/login?error=oauth_failed");
    expect(sb.signOuts).toBe(1);
    expect(await db.userProfile.findUnique({ where: { id: intruder.id } })).toBeNull();
    expect((await db.userProfile.findUniqueOrThrow({ where: { id: owner.id } })).email).toBe(owner.email);
    expect(cookies().get(RECOVERY_COOKIE)).toBeUndefined();
  });

  /** Ficha creada por el turnero (sin email: solo dejó el celular) con su turno, y la prueba `ks_claim` que deja el alta. */
  async function turneroPatient(t: EphemeralTenant) {
    const patient = await db.patient.create({
      data: { tenantId: t.tenantId, firstName: "Turnero", lastName: "Online", documentId: `DNI-${uniqueSuffix()}`, selfCreatedAt: new Date() },
      select: { id: true },
    });
    const booking = await db.booking.create({
      data: {
        tenantId: t.tenantId,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        patientId: patient.id,
        scheduledFor: new Date(Date.now() + 20 * 86_400_000),
        durationMin: 45,
        idempotencyKey: `pub:${t.tenantId}:${uniqueSuffix()}`,
        status: "CONFIRMED",
      },
      select: { id: true },
    });
    return { patientId: patient.id, cookie: makePortalClaimCookie({ tenantId: t.tenantId, patientId: patient.id, bookingId: booking.id }) };
  }

  it("[PP-INT-W2-2] H-CLAIM-1: magic link al portal con ks_claim → pedido de vínculo (R1) y la cookie se gasta; fuera del portal no se toca", async () => {
    // Con `PORTAL_AUTH_MODE=link` (default) /auth/confirm es EL ingreso del portal: sin este enganche, quien sacó turno
    // dejando solo el celular nunca llegaba a pedir el vínculo (la prueba del turnero se perdía).
    const t = await createEphemeralTenant(db);
    try {
      const u = newUser();
      const a = await turneroPatient(t);
      sb.result = { user: { id: u.id, email: u.email, email_confirmed_at: new Date().toISOString() }, error: null };

      // Destino del equipo (el staff en el mismo navegador): la prueba ni se usa ni se gasta.
      cookies().set(PORTAL_CLAIM_COOKIE, a.cookie);
      expect(location(await post({ token_hash: HASH, type: "magiclink", next: "/dashboard" }))).toBe("/dashboard");
      expect(cookies().get(PORTAL_CLAIM_COOKIE)?.value).toBe(a.cookie);
      expect(await db.portalLinkRequest.count({ where: { tenantId: t.tenantId } })).toBe(0);

      // Destino del portal: ficha sin email → nunca vínculo directo, queda el pedido al consultorio; la cookie, vacía.
      const r = await post({ token_hash: HASH, type: "magiclink", next: "/portal" });
      expect(location(r)).toBe("/portal");
      expect((await db.patient.findUniqueOrThrow({ where: { id: a.patientId } })).userId).toBeNull();
      const reqs = await db.portalLinkRequest.findMany({ where: { tenantId: t.tenantId, patientId: a.patientId } });
      expect(reqs.map((x) => [x.userId, x.status])).toEqual([[u.id, "PENDING"]]);
      expect(cookies().get(PORTAL_CLAIM_COOKIE)?.value ?? "").toBe("");
      expect(r.headers.getSetCookie().some((c) => c.startsWith(`${PORTAL_CLAIM_COOKIE}=;`))).toBe(true);
    } finally {
      await t.cleanup();
    }
  });

  it("POST con parámetros inválidos → link_invalid sin llamar a verifyOtp", async () => {
    const r = await post({ token_hash: "x y", type: "signup" });
    expect(sb.calls).toHaveLength(0);
    expect(location(r)).toBe("/login?error=link_invalid");
  });
});

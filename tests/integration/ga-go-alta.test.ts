/**
 * GA · GO-A1 (salida a prod, 26-nov; plan `…-nifty-flask.md` §14.3 «A1»): días de prueba del alta autogestionada.
 *
 * Bug: con el alta abierta (`SIGNUP_MODE=open`), un Titular que elige «No, organizo el consultorio» nacía en plan
 * Consultorio con los días de prueba de SU fila del catálogo, que son 0 (`PLAN_DEFAULTS.CONSULTORIO.trialDays = 0` y la
 * fila de la base igual hasta BIL). `initialSubscriptionFor` con 0 devuelve ACTIVE sin fin: un Consultorio gratis sin
 * fecha, mientras el paso del onboarding le prometía «la prueba del plan Consultorio».
 *
 * Decisión de Martin (26-nov): el alta AUTOGESTIONADA toma los días de la fila INDIVIDUAL del catálogo vigente (la que
 * edita Plataforma › Precios con M41 y la que promete el signup) para el plan que corresponda (Individual si atiende,
 * Consultorio si no). El alta desde Plataforma NO cambia: sin `trialDays` explícito usa los del plan elegido.
 *
 * Actions REALES contra Postgres (`saveOnboardingClinic`, `createTenantWithOwner`); solo se mockea el cliente de
 * Supabase (quién es el usuario), el puerto de Auth (fake de GoTrue) y el despacho del mail.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient, SaasPlan } from "@prisma/client";
import { saveOnboardingClinic } from "@/lib/onboarding";
import { createTenantWithOwner } from "@/lib/platform-provisioning";
import { initialSubscriptionFor } from "@/lib/platform-provisioning-schemas";
import { toARDateKey } from "@/lib/datetime-ar";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { __setAuthAdminForTests } from "@/lib/identity/auth-admin";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { GotrueFake } from "@/tests/helpers/gotrue-fake";
import { ownerClient, createEphemeralTenant, deleteTenantDeep, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const sb = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; email_confirmed_at: string | null; user_metadata: Record<string, unknown> },
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: sb.user }, error: null }) },
  }),
}));

const RUN = process.env.INTEGRATION === "1";

const mail = {
  sent: [] as SendEmailInput[],
  transport: async (i: SendEmailInput): Promise<SendEmailResult> => {
    mail.sent.push(i);
    return { ok: true as const, transport: "resend" as const, providerId: `re_${mail.sent.length}` };
  },
};

describe.skipIf(!RUN)("[GA-GO-ALTA] días de prueba del alta autogestionada", () => {
  let db: PrismaClient;
  let home: EphemeralTenant; // consultorio «casa» del superadmin (alta desde Plataforma)
  const createdTenants = new Set<string>();
  const extraUsers = new Set<string>();
  const prevMode = process.env.SIGNUP_MODE;
  let saved: { plan: SaasPlan; trialDays: number; isPublic: boolean; updatedById: string | null }[] = [];

  beforeAll(async () => {
    db = ownerClient();
    home = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: home.userId }, data: { isPlatformAdmin: true } });
    // El catálogo se fija a lo que hay hoy en prod (Individual 30, Consultorio 0) y se restaura al final.
    saved = await db.saasPlanConfig.findMany({
      where: { plan: { in: ["INDIVIDUAL", "CONSULTORIO"] } },
      select: { plan: true, trialDays: true, isPublic: true, updatedById: true },
    });
    for (const [plan, trialDays] of [["INDIVIDUAL", 30], ["CONSULTORIO", 0]] as const) {
      await db.saasPlanConfig.update({ where: { plan }, data: { trialDays, isPublic: true } });
    }
  });

  afterAll(async () => {
    if (!db) return;
    for (const s of saved) {
      await db.saasPlanConfig.update({
        where: { plan: s.plan },
        data: { trialDays: s.trialDays, isPublic: s.isPublic, updatedById: s.updatedById },
      });
    }
    for (const t of createdTenants) await deleteTenantDeep(db, t).catch(() => {});
    await home?.cleanup();
    const ids = [...extraUsers];
    if (ids.length) {
      await db.patient.updateMany({ where: { userId: { in: ids } }, data: { userId: null } });
      await db.userPreferences.deleteMany({ where: { userId: { in: ids } } });
      await db.userProfile.deleteMany({ where: { id: { in: ids }, practitioners: { none: {} }, memberships: { none: {} } } });
    }
    if (prevMode === undefined) delete process.env.SIGNUP_MODE;
    else process.env.SIGNUP_MODE = prevMode;
    await db.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    process.env.SIGNUP_MODE = "open";
    mail.sent.length = 0;
    __setAuthAdminForTests(new GotrueFake());
    __setEmailTransportForTests(mail.transport);
  });
  afterEach(() => {
    __setAuthAdminForTests(null);
    __setEmailTransportForTests(null);
  });

  /** Identidad nueva con el email verificado (como sale de /auth/confirm). */
  const newIdentity = () => {
    const id = `test-user-goalta-${uniqueSuffix()}`;
    extraUsers.add(id);
    sb.user = {
      id,
      email: `${id}@test.local`,
      email_confirmed_at: new Date(0).toISOString(),
      user_metadata: { full_name: "Lucía Ferrari" },
    };
    return id;
  };

  async function selfSignup(ownerClinical: boolean) {
    newIdentity();
    const now = new Date();
    const r = await saveOnboardingClinic({ acceptLegal: true, name: `GO Alta ${uniqueSuffix()}`, ownerClinical });
    if (!r.ok) throw new Error(r.error);
    createdTenants.add(r.data.tenantId);
    const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
    return { t, now };
  }

  it("[GA-GO-ALTA1] Titular que atiende → Individual en prueba, fin = +30 días (fila Individual)", async () => {
    const { t, now } = await selfSignup(true);
    const expected = initialSubscriptionFor("INDIVIDUAL", 30, now);
    expect(t).toMatchObject({ saasPlan: "INDIVIDUAL", plan: "FREE", subscriptionStatus: "TRIALING" });
    expect(t.trialEndsAt?.toISOString()).toBe(expected.trialEndsAt?.toISOString());
  });

  it("[GA-GO-ALTA2] Titular que no atiende → Consultorio en prueba, fin = +30 días (fila Consultorio en 0)", async () => {
    const { t, now } = await selfSignup(false);
    const expected = initialSubscriptionFor("CONSULTORIO", 30, now);
    expect(expected.subscriptionStatus).toBe("TRIALING");
    expect(t).toMatchObject({ saasPlan: "CONSULTORIO", plan: "STARTER", subscriptionStatus: "TRIALING" });
    expect(t.trialEndsAt?.toISOString()).toBe(expected.trialEndsAt?.toISOString());
  });

  it("[GA-GO-ALTA2] los días salen de la fila Individual del catálogo vigente (Plataforma › Precios), no de un 30 fijo", async () => {
    await db.saasPlanConfig.update({ where: { plan: "INDIVIDUAL" }, data: { trialDays: 12 } });
    try {
      const { t, now } = await selfSignup(false);
      expect(t).toMatchObject({ saasPlan: "CONSULTORIO", subscriptionStatus: "TRIALING" });
      expect(t.trialEndsAt?.toISOString()).toBe(initialSubscriptionFor("CONSULTORIO", 12, now).trialEndsAt?.toISOString());

      // Individual en 0 = sin prueba para nadie: se comporta como antes (ACTIVE sin fecha).
      await db.saasPlanConfig.update({ where: { plan: "INDIVIDUAL" }, data: { trialDays: 0 } });
      const z = await selfSignup(false);
      expect(z.t).toMatchObject({ saasPlan: "CONSULTORIO", subscriptionStatus: "ACTIVE", trialEndsAt: null });
    } finally {
      await db.saasPlanConfig.update({ where: { plan: "INDIVIDUAL" }, data: { trialDays: 30 } });
    }
  });

  it("[GA-GO-ALTA3] alta desde Plataforma sin cambios: Consultorio sin trialDays nace ACTIVE sin prueba", async () => {
    sb.user = { id: home.userId, email: `${home.userId}@test.local`, email_confirmed_at: new Date(0).toISOString(), user_metadata: {} };
    const s = uniqueSuffix();
    const base = {
      vertical: "KINESIOLOGY" as const,
      ownerFirstName: "Ana",
      ownerLastName: "Titular",
      ownerClinical: false,
      starterServices: false,
    };
    const r = await createTenantWithOwner({
      ...base,
      clinicName: `GO Plataforma ${s}`,
      plan: "CONSULTORIO",
      ownerEmail: `goalta-${s}@test.local`,
      idempotencyKey: randomUUID(),
    });
    if (!r.ok) throw new Error(JSON.stringify(r));
    createdTenants.add(r.data.tenantId);
    extraUsers.add(r.data.ownerUserId);
    const t = await db.tenant.findUniqueOrThrow({ where: { id: r.data.tenantId } });
    expect(t).toMatchObject({ saasPlan: "CONSULTORIO", subscriptionStatus: "ACTIVE", trialEndsAt: null });

    // Y con `trialDays` explícito manda el del Drawer (no la fila Individual).
    const s2 = uniqueSuffix();
    const now = new Date();
    const r2 = await createTenantWithOwner({
      ...base,
      clinicName: `GO Plataforma ${s2}`,
      plan: "CONSULTORIO",
      trialDays: 5,
      ownerEmail: `goalta-${s2}@test.local`,
      idempotencyKey: randomUUID(),
    });
    if (!r2.ok) throw new Error(JSON.stringify(r2));
    createdTenants.add(r2.data.tenantId);
    extraUsers.add(r2.data.ownerUserId);
    const t2 = await db.tenant.findUniqueOrThrow({ where: { id: r2.data.tenantId } });
    expect(t2.subscriptionStatus).toBe("TRIALING");
    expect(toARDateKey(t2.trialEndsAt!)).toBe(toARDateKey(initialSubscriptionFor("CONSULTORIO", 5, now).trialEndsAt!));
  });
});

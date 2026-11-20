/**
 * BO2-A · lógica pura del alta desde Plataforma: zod del Drawer, trial inicial y destino del link.
 * Corre en TZ=UTC y TZ=AR (`npm test` / `npm run test:tz-ar`): el fin del trial es fin del día AR en los dos.
 */
import { describe, it, expect } from "vitest";
import {
  CreateTenantWithOwnerInput,
  activationNextFor,
  addDaysToDateKey,
  initialSubscriptionFor,
} from "@/lib/platform-provisioning-schemas";
import { toARDateKey } from "@/lib/datetime-ar";

const base = {
  clinicName: "Centro Movare",
  vertical: "KINESIOLOGY",
  plan: "CLINICA",
  ownerEmail: "  Ana@Example.COM ",
  ownerFirstName: "Ana",
  ownerLastName: "Pérez",
  idempotencyKey: "6f1c1d1e-8a4b-4c5d-9e6f-0a1b2c3d4e5f",
};

describe("[BO2-A] CreateTenantWithOwnerInput", () => {
  it("normaliza el email, aplica defaults y deja el slug vacío como ausente", () => {
    const r = CreateTenantWithOwnerInput.parse({ ...base, slug: "  " });
    expect(r.ownerEmail).toBe("ana@example.com");
    expect(r.slug).toBeUndefined();
    expect(r.starterServices).toBe(true);
    expect(r.onboardingCompleted).toBe(true);
    expect(r.ownerClinical).toBe(true);
    expect(r.trialDays).toBeUndefined();
  });

  it("slug: minúsculas aceptadas, reservado e inválido con mensajes distintos", () => {
    expect(CreateTenantWithOwnerInput.parse({ ...base, slug: "Movare-Centro" }).slug).toBe("movare-centro");
    const reserved = CreateTenantWithOwnerInput.safeParse({ ...base, slug: "plataforma" });
    expect(reserved.success).toBe(false);
    expect(JSON.stringify(reserved.error?.flatten().fieldErrors.slug)).toMatch(/reservado/);
    const invalid = CreateTenantWithOwnerInput.safeParse({ ...base, slug: "-movare" });
    expect(JSON.stringify(invalid.error?.flatten().fieldErrors.slug)).toMatch(/inválido/);
  });

  it("strict: keys de más (status, seatLimitOverride) rebotan; idempotencyKey tiene que ser UUID", () => {
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, status: "SUSPENDED" }).success).toBe(false);
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, seatLimitOverride: 99 }).success).toBe(false);
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, idempotencyKey: "abc" }).success).toBe(false);
  });

  it("[PL-1a] plan: los 4 planes SaaS; los valores legados rebotan", () => {
    for (const plan of ["INDIVIDUAL", "CONSULTORIO", "CLINICA", "LIBRE"]) {
      expect(CreateTenantWithOwnerInput.safeParse({ ...base, plan }).success).toBe(true);
    }
    for (const plan of ["FREE", "STARTER", "PRO", "ENTERPRISE"]) {
      expect(CreateTenantWithOwnerInput.safeParse({ ...base, plan }).success).toBe(false);
    }
  });

  it("[PL-1a] ownerClinical: boolean (false = titular no clínico); otro tipo rebota", () => {
    expect(CreateTenantWithOwnerInput.parse({ ...base, ownerClinical: false }).ownerClinical).toBe(false);
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, ownerClinical: "no" }).success).toBe(false);
  });

  it("trialDays: entero entre 0 y 365", () => {
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, trialDays: 0 }).success).toBe(true);
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, trialDays: -1 }).success).toBe(false);
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, trialDays: 1.5 }).success).toBe(false);
    expect(CreateTenantWithOwnerInput.safeParse({ ...base, trialDays: 366 }).success).toBe(false);
  });
});

describe("[BO2-A] initialSubscriptionFor", () => {
  // 23:30 AR del 14-oct = 02:30 UTC del 15: el «hoy» es el 14 (AR), no el 15 (host UTC).
  const now = new Date("2026-10-15T02:30:00.000Z");

  it("[PL-1a] INDIVIDUAL sin override → 30 días (Martin, 21-nov): hoy cuenta como el primero, vence al final del 12-nov AR", () => {
    const s = initialSubscriptionFor("INDIVIDUAL", undefined, now);
    expect(s.subscriptionStatus).toBe("TRIALING");
    expect(s.trialDays).toBe(30);
    expect(s.trialEndsAt?.toISOString()).toBe("2026-11-13T02:59:59.999Z");
    expect(toARDateKey(s.trialEndsAt!)).toBe("2026-11-12");
  });

  it("planes sin trial en el catálogo → ACTIVE sin fecha; override 0 también", () => {
    for (const p of ["CONSULTORIO", "CLINICA", "LIBRE"] as const) {
      expect(initialSubscriptionFor(p, undefined, now)).toEqual({ trialDays: 0, subscriptionStatus: "ACTIVE", trialEndsAt: null });
    }
    expect(initialSubscriptionFor("INDIVIDUAL", 0, now)).toEqual({ trialDays: 0, subscriptionStatus: "ACTIVE", trialEndsAt: null });
  });

  it("override de 1 día → vence hoy a la noche (AR)", () => {
    const s = initialSubscriptionFor("LIBRE", 1, now);
    expect(toARDateKey(s.trialEndsAt!)).toBe("2026-10-14");
  });

  it("addDaysToDateKey cruza meses y años", () => {
    expect(addDaysToDateKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDateKey("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysToDateKey("2026-10-14", 0)).toBe("2026-10-14");
  });
});

describe("[BO2-A] activationNextFor", () => {
  it("sin contraseña → /reset; con cuenta → panel o stepper según el alta", () => {
    expect(activationNextFor({ needsPassword: true, onboardingCompleted: true })).toBe("/reset");
    expect(activationNextFor({ needsPassword: true, onboardingCompleted: false })).toBe("/reset");
    expect(activationNextFor({ needsPassword: false, onboardingCompleted: true })).toBe("/dashboard");
    expect(activationNextFor({ needsPassword: false, onboardingCompleted: false })).toBe("/onboarding");
  });

  // ZA M1: el titular que nace en esta alta nunca aceptó los Términos (el alta por email, el onboarding y las
  // invitaciones los piden; esta puerta no). Tras elegir la contraseña pasa por /aceptar-terminos y recién ahí al panel.
  // Cuentas que ya existían: igual que antes (decisión: no se les pide).
  it("[ZF1a] titular creado en esta alta → /reset → /aceptar-terminos → /dashboard; los existentes, igual", () => {
    const chain = (next: string) => {
      const u = new URL(next, "http://x");
      return { path: u.pathname, next: u.searchParams.get("next") };
    };
    for (const onboardingCompleted of [true, false]) {
      const first = chain(activationNextFor({ needsPassword: true, onboardingCompleted, createdNow: true }));
      expect(first).toEqual({ path: "/reset", next: "/aceptar-terminos?next=/dashboard" });
      expect(chain(first.next!)).toEqual({ path: "/aceptar-terminos", next: "/dashboard" });
    }
    expect(activationNextFor({ needsPassword: true, onboardingCompleted: true, createdNow: false })).toBe("/reset");
    expect(activationNextFor({ needsPassword: false, onboardingCompleted: true, createdNow: false })).toBe("/dashboard");
  });
});

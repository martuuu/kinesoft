/**
 * [GA-WEB-0E] Salas desde Consultorio (plan GA §2 decisión 8, §4, D-GA-14; decisión de Martin del 19-nov-2026).
 *
 * Contrato (literal del plan): «en `lib/tenant-modules.ts` el módulo `salas` sale de `CLINICA_UP` y pasa a regir desde
 * Consultorio en las dos verticales; `salaEspera` (llamado y pantalla TV) queda en Clínica (D-GA-14). Se ajustan con él
 * los rótulos públicos (`lib/saas-plans-public.ts`), el muro de módulo (`lib/module-wall.ts`), las invariantes de la
 * matriz en sus tests y los docs. Sin migración.»
 *
 * Son DOS módulos: `salas` = consultorios físicos (CRUD en Configuración › Sedes, sala por franja, «Por sala») y
 * `salaEspera` = la sala de espera en vivo (`/sala`, Recepción, «Llamar», avisos de llegada, pantalla TV). Solo se mueve
 * `salas`; lo que se fija acá es que un Consultorio tenga `salas` SIN `salaEspera`.
 *
 * Símbolos reales: la matriz (`lib/tenant-modules.ts`), el muro (`moduleWallFor`) y el catálogo público
 * (`toPublicPlans`). Se mockean la sesión (el muro la importa) y la base / `next/cache` (el catálogo los importa).
 */
import { describe, it, expect, vi } from "vitest";
import type { SaasPlan, TenantVertical } from "@prisma/client";
import type { Capability } from "@/lib/capabilities";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T>(fn: T) => fn };
});
vi.mock("@/lib/session", () => {
  class ForbiddenError extends Error {}
  class UnauthenticatedError extends Error {}
  return { ForbiddenError, UnauthenticatedError, tryGetActor: vi.fn(async () => null), getActor: vi.fn(async () => null) };
});
vi.mock("@/lib/db", () => ({ prismaService: { saasPlanConfig: { findMany: vi.fn(async () => []) } } }));
const cache = vi.hoisted(() => ({ keys: [] as string[][] }));
vi.mock("next/cache", () => ({
  unstable_cache: <T>(fn: T, keyParts?: string[]) => {
    cache.keys.push(keyParts ?? []);
    return fn;
  },
}));
vi.mock("@/lib/error-report", () => ({ reportError: vi.fn() }));

import {
  MODULE_DENIED_COPY,
  MODULE_REVOKED_COPY,
  PLAN_ORDER,
  isModuleOverridable,
  minimumPlanFor,
  moduleDeniedCopy,
  moduleStateRows,
  modulesFor,
  planUpsellCopy,
  roomsEnabled,
  waitingRoomEnabled,
  type TenantEntitlements,
  type TenantModule,
} from "@/lib/tenant-modules";
import { moduleWallFor } from "@/lib/module-wall";
import { MATRIX_KEY, MAX_FEATURE_BULLETS, toPublicPlans } from "@/lib/saas-plans-public";

const VERTICALS: TenantVertical[] = ["GENERAL", "KINESIOLOGY"];
const BUY: ReadonlySet<Capability> = new Set<Capability>(["account.billing"]);

const ent = (
  vertical: TenantVertical,
  plan: SaasPlan,
  over: Partial<Pick<TenantEntitlements, "moduleGrants" | "moduleRevokes">> = {}
): TenantEntitlements => ({ vertical, plan, publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [], ...over });

describe("[GA-WEB-0E] matriz: salas desde Consultorio, sala de espera desde Clínica", () => {
  it("[GA-WEB-0E-1] Consultorio (las dos verticales) tiene salas y NO sala de espera; Individual ninguno; Clínica y Libre los dos", () => {
    for (const v of VERTICALS) {
      const want: Record<SaasPlan, { salas: boolean; salaEspera: boolean }> = {
        INDIVIDUAL: { salas: false, salaEspera: false },
        CONSULTORIO: { salas: true, salaEspera: false },
        CLINICA: { salas: true, salaEspera: true },
        LIBRE: { salas: true, salaEspera: true },
      };
      for (const p of PLAN_ORDER) {
        const m = modulesFor(ent(v, p));
        expect(m.has("salas"), `${v}/${p} salas`).toBe(want[p].salas);
        expect(m.has("salaEspera"), `${v}/${p} salaEspera`).toBe(want[p].salaEspera);
        expect(roomsEnabled(ent(v, p)), `${v}/${p} roomsEnabled`).toBe(want[p].salas);
        expect(waitingRoomEnabled(ent(v, p)), `${v}/${p} waitingRoomEnabled`).toBe(want[p].salaEspera);
      }
    }
  });

  it("[GA-WEB-0E-2] minimumPlanFor: salas = CONSULTORIO y salaEspera = CLINICA en las dos verticales; la escalera sigue monótona", () => {
    for (const v of VERTICALS) {
      expect(minimumPlanFor("salas", v)).toBe("CONSULTORIO");
      expect(minimumPlanFor("salaEspera", v)).toBe("CLINICA");
      const sets = PLAN_ORDER.map((p) => modulesFor(ent(v, p)));
      for (let i = 1; i < sets.length; i++) for (const m of sets[i - 1]) expect(sets[i].has(m), `${v} ${m}`).toBe(true);
    }
  });

  it("[GA-WEB-0E-3] overrides de Plataforma sobre salas: se le saca a un Consultorio y se le da a un Individual", () => {
    for (const v of VERTICALS) {
      expect(isModuleOverridable("salas", v)).toBe(true);
      // Consultorio − salas: no hay salas, la sala de espera sigue sin estar y el muro manda a Soporte.
      const rev = ent(v, "CONSULTORIO", { moduleRevokes: ["salas"] });
      expect(roomsEnabled(rev)).toBe(false);
      expect(moduleDeniedCopy(rev, "salas")).toBe(MODULE_REVOKED_COPY);
      expect(moduleWallFor(rev, "salas", BUY)).toEqual({ disabled: true });
      expect(moduleStateRows(rev).find((r) => r.module === "salas")).toEqual({ module: "salas", state: "revoked", locked: false });
      // Individual + salas: aparece «a mano», sin arrastrar la sala de espera.
      const gr = ent(v, "INDIVIDUAL", { moduleGrants: ["salas"] });
      expect(roomsEnabled(gr)).toBe(true);
      expect(waitingRoomEnabled(gr)).toBe(false);
      expect(moduleStateRows(gr).find((r) => r.module === "salas")).toEqual({ module: "salas", state: "granted", locked: false });
      // Consultorio sin overrides: «Del plan».
      expect(moduleStateRows(ent(v, "CONSULTORIO")).find((r) => r.module === "salas")).toEqual({ module: "salas", state: "plan", locked: false });
    }
  });

  it("[GA-WEB-0E-4] muro y upsell nombran el plan mínimo de cada uno (salas → Consultorio; sala de espera → Clínica)", () => {
    for (const v of VERTICALS) {
      expect(moduleWallFor(ent(v, "INDIVIDUAL"), "salas", BUY)).toEqual({ plan: "CONSULTORIO", canBuy: true });
      expect(moduleWallFor(ent(v, "CONSULTORIO"), "salas", BUY)).toBe("ok");
      expect(moduleWallFor(ent(v, "CONSULTORIO"), "salaEspera", BUY)).toEqual({ plan: "CLINICA", canBuy: true });
      expect(moduleWallFor(ent(v, "INDIVIDUAL"), "salaEspera", new Set())).toEqual({ plan: "CLINICA", canBuy: false });
    }
    expect(MODULE_DENIED_COPY.salas).toBe(
      "Las salas vienen con los planes Consultorio, Clínica y Libre. El plan se cambia desde Plan y uso, en Configuración."
    );
    expect(planUpsellCopy("salas", false)).toBe(
      "Las salas vienen con los planes Consultorio, Clínica y Libre. Pedile al titular que amplíe el plan."
    );
    // La sala de espera no cambia.
    expect(MODULE_DENIED_COPY.salaEspera).toBe(
      "La sala de espera viene con los planes Clínica y Libre. El plan se cambia desde Plan y uso, en Configuración."
    );
  });
});

/** Filas de `SaasPlanConfig` como las siembra M8 (precios NULL). */
const ROWS = [
  { plan: "INDIVIDUAL", label: "Individual", priceCents: null, limits: { maxUsers: 1, maxProfessionals: 1, maxStaff: 1 }, trialDays: 14, isPublic: true, sortOrder: 1 },
  { plan: "CONSULTORIO", label: "Consultorio", priceCents: null, limits: { maxUsers: 5, maxProfessionals: null, maxStaff: null }, trialDays: 0, isPublic: true, sortOrder: 2 },
  { plan: "CLINICA", label: "Clínica", priceCents: null, limits: { maxUsers: 10, maxProfessionals: null, maxStaff: null }, trialDays: 0, isPublic: true, sortOrder: 3 },
  { plan: "LIBRE", label: "Libre", priceCents: null, limits: { maxUsers: null, maxProfessionals: null, maxStaff: null }, trialDays: 0, isPublic: true, sortOrder: 4 },
] as const;

describe("[GA-WEB-0E] bullets públicos de precios", () => {
  const SALAS = "Salas: organizá los turnos por consultorio físico";
  const ESPERA = "Sala de espera con llamado de pacientes";

  it("[GA-WEB-0E-5] «Salas» aparece desde Consultorio y «Sala de espera» desde Clínica, una sola vez cada uno y sin pasar el tope", () => {
    const plans = toPublicPlans(ROWS.map((r) => ({ ...r, limits: { ...r.limits } })));
    const of = (p: SaasPlan, v: TenantVertical) => plans.find((x) => x.plan === p)!.features.find((f) => f.vertical === v)!.bullets;
    for (const v of VERTICALS) {
      expect(of("INDIVIDUAL", v), v).not.toContain(SALAS);
      expect(of("INDIVIDUAL", v), v).not.toContain(ESPERA);
      expect(of("CONSULTORIO", v), v).toContain(SALAS);
      expect(of("CONSULTORIO", v), v).not.toContain(ESPERA);
      // Clínica hereda las salas («Todo lo del plan Consultorio») y suma solo la sala de espera.
      expect(of("CLINICA", v)[0], v).toBe("Todo lo del plan Consultorio");
      expect(of("CLINICA", v), v).not.toContain(SALAS);
      expect(of("CLINICA", v), v).toContain(ESPERA);
      for (const p of PLAN_ORDER) expect(of(p, v).length, `${p}/${v}`).toBeLessThanOrEqual(MAX_FEATURE_BULLETS);
    }
    // La tarjeta de Consultorio Kine: lo de Kine + salas + equipo, sin que el tope corte nada.
    expect(of("CONSULTORIO", "KINESIOLOGY")).toEqual([
      "Todo lo del plan Individual",
      "Plantillas de plan y ejercicios favoritos",
      "Catálogo de ejercicios incluido",
      SALAS,
      "Agenda compartida con tu equipo",
    ]);
  });
});

describe("[GA-WEB-0E] cache de /precios", () => {
  it("[GA-WEB-0E-9] la clave del Data Cache lleva la matriz: mover salas a Consultorio invalida el catálogo viejo", () => {
    // Sin esto, el texto de la función y el de los bullets no cambian y /precios sirve Consultorio sin «Salas» hasta el
    // `revalidate` (1 h) después del deploy.
    const key = cache.keys.find((k) => k[0] === "saas-plans:public");
    expect(key).toBeDefined();
    expect(key).toContain(MATRIX_KEY);
    const part = (plan: SaasPlan, v: TenantVertical) => MATRIX_KEY.split("|").find((x) => x.startsWith(`${plan}/${v}:`))!;
    for (const v of VERTICALS) {
      expect(part("CONSULTORIO", v).split(":")[1].split(","), v).toContain("salas");
      expect(part("CONSULTORIO", v).split(":")[1].split(","), v).not.toContain("salaEspera");
      expect(part("INDIVIDUAL", v).split(":")[1].split(","), v).not.toContain("salas");
    }
  });
});

// Control: el tipo `TenantModule` sigue incluyendo los dos (un rename rompería el contrato sin que nadie lo vea).
const _both: readonly TenantModule[] = ["salas", "salaEspera"];
void _both;

/**
 * `resolveCapabilities` / `assignableExerciseWhere` (Planes P0-Ck + EV0 C-EV9):
 * visibilidad del catálogo según los módulos del consultorio **y** no archivado.
 * Se afirma el fragmento where que reciben los write-paths (Diagnóstico,
 * plantillas, sesiones) con el `resolveCapabilities` real.
 *
 * EV0 (decisión de Martin, 07-oct) → PL-1a (C-PL1, §20.5.2): GENERAL = ninguno;
 * Kine Individual = solo ejercicios propios (no ve los globales `isBasic`); Kine
 * Consultorio/Clínica/Libre = propios + todo el catálogo global.
 *
 * CF6a · EJP-K (C-EJP2): «propios» depende del viewer (quinto argumento). Sin
 * viewer el default es CERRADO (`NO_VIEWER`): solo los «Todo el consultorio»
 * (`audience: "TENANT"`). Acá se afirma ese default con la firma de siempre y,
 * con `OWNER_VIEWER` (Titular/Co-titular), el fragmento de antes de CF6
 * (`{ tenantId }`). El detalle por viewer está en `cf6-ejp-k.test.ts`.
 */
import { describe, it, expect, vi } from "vitest";
import type { SaasPlan, TenantVertical } from "@prisma/client";

// `plan-gating` importa `getActor` (cookie/sesión, `react.cache`) solo para
// `gatingForActor`, que acá no se ejercita. Se mockea la sesión, nunca la
// función bajo test. CF6a · EJP-K: además importa `getMemberAccess` de
// `lib/authz`, que llama a `react.cache` al cargar (fuera de `react-server` no
// existe): se lo deja pasar tal cual.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T>(fn: T) => fn };
});
vi.mock("@/lib/session", () => ({
  getActor: vi.fn(() => {
    throw new Error("getActor no se usa en este test");
  }),
  ForbiddenError: class ForbiddenError extends Error {},
}));

import { assignableExerciseWhere, resolveCapabilities } from "@/lib/plan-gating";
import { modulesFor } from "@/lib/tenant-modules";
import {
  DISCIPLINES,
  DISCIPLINE_TAG_SLUGS,
  PLAN_KEY_PREFIX,
  PLAN_MAX_DURATION,
  PLAN_MAX_SESSIONS,
  PLAN_MIN_DURATION,
} from "@/lib/plans-constants";

const T = "tenant-1";
/** Sin viewer (default cerrado): los propios son solo los «Todo el consultorio». */
const OWN_DEFAULT = { tenantId: T, audience: "TENANT" };
/** Titular / Co-titular: todos los propios, el fragmento de antes de CF6. */
const OWNER_VIEWER = { userId: "user-owner", seesAll: true };
const PLANS: SaasPlan[] = ["INDIVIDUAL", "CONSULTORIO", "CLINICA", "LIBRE"];
const VERTICALS: TenantVertical[] = ["GENERAL", "KINESIOLOGY"];

describe("resolveCapabilities (C-EV9)", () => {
  it("vertical por defecto = KINESIOLOGY (firma C8 intacta: 2 args)", () => {
    for (const p of PLANS) {
      expect(resolveCapabilities(p, T)).toEqual(resolveCapabilities(p, T, "KINESIOLOGY"));
    }
  });

  it("[PL-1a] Kine Individual → catalogScope own: solo propios, sin globales (ni isBasic)", () => {
    for (const p of ["INDIVIDUAL"] as const) {
      const g = resolveCapabilities(p, T);
      expect(g.catalogScope).toBe("own");
      expect(g.visibility).toEqual(OWN_DEFAULT);
      expect(resolveCapabilities(p, T, "KINESIOLOGY", undefined, OWNER_VIEWER).visibility).toEqual({ tenantId: T });
      expect(g.hasFullCatalog).toBe(false);
      expect(JSON.stringify(g.visibility)).not.toContain("isBasic");
    }
  });

  it("[PL-1a] Kine Consultorio/Clínica/Libre → catalogScope full: propios + todo el global", () => {
    for (const p of ["CONSULTORIO", "CLINICA", "LIBRE"] as const) {
      const g = resolveCapabilities(p, T);
      expect(g.catalogScope).toBe("full");
      expect(g.visibility).toEqual({ OR: [OWN_DEFAULT, { tenantId: null }] });
      expect(resolveCapabilities(p, T, "KINESIOLOGY", undefined, OWNER_VIEWER).visibility).toEqual({
        OR: [{ tenantId: T }, { tenantId: null }],
      });
      expect(g.hasFullCatalog).toBe(true);
    }
  });

  it("GENERAL (cualquier plan) → catalogScope none: visibilidad vacía y todo apagado", () => {
    for (const p of PLANS) {
      const g = resolveCapabilities(p, T, "GENERAL");
      expect(g.catalogScope).toBe("none");
      expect(g.visibility).toEqual({ id: { in: [] } });
      expect([g.canCreate, g.canFavourite, g.canBuildTemplates, g.hasFullCatalog]).toEqual([
        false,
        false,
        false,
        false,
      ]);
    }
  });

  it("los flags salen de los módulos (matriz modulesFor), no de una lista de planes propia", () => {
    for (const vertical of VERTICALS) {
      for (const plan of PLANS) {
        const m = modulesFor({ vertical, plan, publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
        const g = resolveCapabilities(plan, T, vertical);
        expect(g.canCreate, `${vertical}/${plan}`).toBe(m.has("ejercicios"));
        expect(g.canFavourite, `${vertical}/${plan}`).toBe(m.has("favoritos"));
        expect(g.canBuildTemplates, `${vertical}/${plan}`).toBe(m.has("plantillas"));
        expect(g.hasFullCatalog, `${vertical}/${plan}`).toBe(m.has("ejerciciosGlobales"));
        expect(g.plan).toBe(plan);
      }
    }
  });

  it("[PL-1a] Kine: favoritos/plantillas desde Consultorio; catalogScope GENERAL none · Individual own · resto full", () => {
    expect(PLANS.map((p) => [p, resolveCapabilities(p, T).catalogScope])).toEqual([
      ["INDIVIDUAL", "own"],
      ["CONSULTORIO", "full"],
      ["CLINICA", "full"],
      ["LIBRE", "full"],
    ]);
    for (const p of PLANS) expect(resolveCapabilities(p, T, "GENERAL").catalogScope).toBe("none");
    expect(
      PLANS.map((p) => {
        const g = resolveCapabilities(p, T);
        return [p, g.canCreate, g.canFavourite, g.canBuildTemplates];
      })
    ).toEqual([
      ["INDIVIDUAL", true, false, false],
      ["CONSULTORIO", true, true, true],
      ["CLINICA", true, true, true],
      ["LIBRE", true, true, true],
    ]);
  });
});

describe("assignableExerciseWhere", () => {
  it("Kine Individual: solo propios, y siempre archivedAt null", () => {
    const gate = resolveCapabilities("INDIVIDUAL", T);
    expect(assignableExerciseWhere(gate)).toEqual({
      AND: [OWN_DEFAULT, { archivedAt: null }],
    });
  });

  it("Clínica: propios + todo el global, y siempre archivedAt null", () => {
    const gate = resolveCapabilities("CLINICA", T);
    expect(assignableExerciseWhere(gate)).toEqual({
      AND: [{ OR: [OWN_DEFAULT, { tenantId: null }] }, { archivedAt: null }],
    });
  });

  it("GENERAL: nada asignable", () => {
    const gate = resolveCapabilities("CLINICA", T, "GENERAL");
    expect(assignableExerciseWhere(gate)).toEqual({
      AND: [{ id: { in: [] } }, { archivedAt: null }],
    });
  });

  it("reusa el fragmento de visibilidad del gate tal cual (no lo recalcula)", () => {
    const gate = resolveCapabilities("CONSULTORIO", T);
    const w = assignableExerciseWhere(gate) as { AND: unknown[] };
    expect(w.AND[0]).toBe(gate.visibility);
  });
});

describe("plans-constants", () => {
  it("valores congelados (PD-04, C3)", () => {
    expect(PLAN_KEY_PREFIX).toBe("plan:");
    expect(PLAN_MAX_SESSIONS).toBe(60);
    expect(PLAN_MIN_DURATION).toBe(15);
    expect(PLAN_MAX_DURATION).toBe(240);
    expect([...DISCIPLINES]).toEqual(["KINESIOLOGY", "OSTEOPATHY"]);
    expect(DISCIPLINE_TAG_SLUGS).toEqual({ KINESIOLOGY: "kinesiologia", OSTEOPATHY: "osteopatia" });
  });

  it("una key de plan no se confunde con una reserva pública", () => {
    expect(`${PLAN_KEY_PREFIX}gen1:3`.startsWith("pub:")).toBe(false);
  });
});

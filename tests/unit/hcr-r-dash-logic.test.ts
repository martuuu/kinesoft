/**
 * BC2 · R-DASH (W2) · lógica pura de «Pacientes recientes» sin HC ajena (`lib/dashboard-logic.ts`): qué pacientes
 * necesitan el scope clínico y la proyección de la condición del caso (C-HCR2, C-HCR3). La integración con la matriz de
 * 15 actores está en `tests/integration/hcr-r-dash.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { recentCondFor, recentCondPatientIds } from "@/lib/dashboard-logic";
import { buildClinicalScope, emptyClinicalScope } from "@/lib/clinical-visibility-logic";
import type { ClinicalScopeRow } from "@/lib/clinical-visibility-types";

const base = { tenantId: "t", viewerUserId: "u-me", viewerPractitionerId: "me", canRead: true, modules: new Set<never>() };
const row = (patientId: string, o: Partial<ClinicalScopeRow> = {}): ClinicalScopeRow => ({
  patientId,
  assignedPractitionerId: null,
  authorGrantors: null,
  custodyGrantors: null,
  authorUserIds: null,
  noteIds: null,
  fileIds: null,
  teamProgramIds: null,
  readProgramIds: null,
  liveGrantScopes: null,
  ...o,
});

describe("[HCR-R-DASH-U] «Recientes»: condición del caso por autor", () => {
  it("recentCondPatientIds: solo filas `full` con condición, autor y paciente del caso", () => {
    const access = new Map([
      ["p1", "full"],
      ["p2", "basic"],
      ["p3", "full"],
      ["p4", "full"],
      ["p5", "full"],
    ]);
    const ids = recentCondPatientIds(
      [
        { id: "p1", cond: "Lumbalgia", condAuthorId: "a", condPatientId: "p1" },
        { id: "p2", cond: "Lumbalgia", condAuthorId: "a", condPatientId: "p2" }, // basic: sale sin condición igual
        { id: "p3", cond: "", condAuthorId: "a", condPatientId: "p3" }, // sin condición
        { id: "p4", cond: "Lumbalgia" }, // entrada vieja del cache: sin autor
        { id: "p5", cond: "Lumbalgia", condAuthorId: "a", condPatientId: null }, // caso sin paciente: solo su autor
      ],
      access
    );
    expect(ids).toEqual(["p1"]);
  });

  it("recentCondFor: autor, AUTHOR y CUSTODY ven; el resto (aunque sea `full`) no; sin autor o no lector, vacío", () => {
    const scope = buildClinicalScope(base, [
      row("p1", { authorGrantors: ["a"] }),
      row("p2", { custodyGrantors: ["d"] }),
      row("p3"),
    ]);
    expect(recentCondFor(scope, { id: "p1", cond: "X", condAuthorId: "me", condPatientId: "p1" })).toBe("X");
    expect(recentCondFor(scope, { id: "p1", cond: "X", condAuthorId: "a", condPatientId: "p1" })).toBe("X");
    expect(recentCondFor(scope, { id: "p2", cond: "X", condAuthorId: "d", condPatientId: "p2" })).toBe("X");
    // El grant AUTHOR es por paciente: el de p1 no abre el caso del mismo autor en p3.
    expect(recentCondFor(scope, { id: "p3", cond: "X", condAuthorId: "a", condPatientId: "p3" })).toBe("");
    // Paciente fuera del scope (no pedido): nada.
    expect(recentCondFor(scope, { id: "p9", cond: "X", condAuthorId: "a", condPatientId: "p9" })).toBe("");
    // Caso sin paciente: solo su autor.
    expect(recentCondFor(scope, { id: "p3", cond: "X", condAuthorId: "me", condPatientId: null })).toBe("X");
    expect(recentCondFor(scope, { id: "p3", cond: "X", condAuthorId: "a", condPatientId: null })).toBe("");
    // Entrada vieja del cache (sin autor): lado seguro.
    expect(recentCondFor(scope, { id: "p1", cond: "X" })).toBe("");
    // No lector (Secretaria, soporte…): vacío aunque la fila sea suya.
    const none = emptyClinicalScope({ ...base, canRead: false });
    expect(recentCondFor(none, { id: "p1", cond: "X", condAuthorId: "me", condPatientId: "p1" })).toBe("");
  });
});

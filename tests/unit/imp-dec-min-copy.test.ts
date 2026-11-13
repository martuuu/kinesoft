/**
 * DEC-MIN · decisión 5 de Martin (13-nov): el criterio «tocado» de Deshacer importación queda igual, pero en TODO lo
 * visible se dice «modificado» (UI de deshacer, motivos, reporte CSV, toasts). Los nombres internos de código
 * (`UNDO_RELATIONS`, comentarios de §B.8) no se cambian: no salen al usuario.
 *
 *   [DEC-MIN3] ningún texto visible del import (copy del módulo, de la pantalla de inicio y de la de confirmar/deshacer,
 *              motivos y reporte CSV) dice «tocó/tocado(s)/tocan»; el deshacer y los motivos dicen «modific…».
 *   [DEC-MIN4] el reporte CSV de una fila mantenida por edición o por cobertura dice «modificó».
 *
 * Que importar siga siendo solo Titular/co-titular (mismo punto 5) ya lo cubren [IMP-UP1]/[IMP-UP1b]
 * (tests/integration/imp-up.test.ts) y [IMP-U4-1] (tests/unit/imp-ui3-pacientes.test.tsx).
 */
import { describe, it, expect } from "vitest";
import * as importCopy from "@/lib/patient-import/copy";
import { IMPORT_KEPT_REASON_COPY, IMPORT_UNDO_COPY } from "@/lib/patient-import/copy";
import { buildImportReportCsv, type ImportReportRowInput } from "@/lib/patient-import/report";
import { SETUP_COPY } from "@/components/patients/import/setup/setup-copy";
import { COMMIT_COPY } from "@/components/patients/import/commit/commit-copy";

/** Junta todos los textos de un objeto de copy; las funciones se llaman con números chicos (1 y 3) para cubrir ambas formas. */
function texts(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (typeof v === "function") {
    for (const n of [1, 3]) {
      try {
        texts((v as (...a: unknown[]) => unknown)(n, n), out);
      } catch {
        /* una función que no es de copy (p. ej. un helper con otra firma) no aporta texto */
      }
    }
  } else if (Array.isArray(v)) v.forEach((x) => texts(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => texts(x, out));
  return out;
}

// Con `u` y lookarounds de letra: `\b` no ve la «ó» como letra y dejaba pasar «nadie tocó».
const TOCADO = /(?<!\p{L})toc(?:ó|o|ad[oa]s?|an|ar)(?!\p{L})/iu;

function row(over: Partial<ImportReportRowInput>): ImportReportRowInput {
  return {
    rowNumber: 2,
    externalId: "65f0c0ffee0000000000abcd",
    kind: "NEW",
    status: "KEPT",
    decision: null,
    conflict: null,
    warnings: [],
    keptReasons: [],
    fillFields: [],
    resultPatientId: "cm3patient000000000000001",
    ...over,
  } as ImportReportRowInput;
}

describe("[DEC-MIN] import: «modificado» en lo visible", () => {
  it("[DEC-MIN3] ningún texto visible dice «tocado»; deshacer y motivos dicen «modific…»", () => {
    const all = [...texts(importCopy), ...texts(SETUP_COPY), ...texts(COMMIT_COPY)];
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((t) => TOCADO.test(t))).toEqual([]);
    expect(IMPORT_UNDO_COPY.confirmBody).toMatch(/no se modificaron/);
    expect(COMMIT_COPY.undoneGeneric).toMatch(/no se modificaron/);
    expect(IMPORT_KEPT_REASON_COPY.edited).toBe("Se modificó después de importarlo");
    expect(IMPORT_KEPT_REASON_COPY.coverage_changed).toBe("Se modificó su obra social");
  });

  it("[DEC-MIN4] el reporte CSV de una fila mantenida por edición o cobertura dice «modificó», nunca «tocado»", () => {
    const csv = buildImportReportCsv([
      row({ keptReasons: ["edited"] }),
      row({ rowNumber: 3, keptReasons: ["coverage_changed", "booking"] }),
    ]);
    expect(csv).toContain("Se modificó después de importarlo");
    expect(csv).toContain("Se modificó su obra social");
    expect(csv).not.toMatch(TOCADO);
  });
});

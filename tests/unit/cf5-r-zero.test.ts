/**
 * CF5-R (§32, UX §2 «CF5-R») · Profesionales y Mi agenda quedan en cero para los dos ratchets del guardado
 * (`unguardedTransitions`, `primaryActionWithoutBusy`) y sin separadores de ruta («→» / «›» entre lugares).
 * Lista propia de la sesión (nadie edita una compartida).
 */
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";
import { findPathSeparators } from "./cf5-path-separators.test";

const PRACTITIONERS = "components/configuracion/panels/practitioners";

export const CF5_R_FILES = [
  ...readdirSync(PRACTITIONERS)
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => join(PRACTITIONERS, f)),
  "components/configuracion/panels/mi-agenda-panel.tsx",
  "components/configuracion/panels/mi-agenda-logic.ts",
];

describe("[CF5-R] ratchets en cero", () => {
  it("guardado: sin transitions sin guardia ni botones principales sin busy", () => {
    const off = saveOffenders(loadScanFiles(CF5_R_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });

  it("[CF5-R3] sin separadores de ruta", () => {
    const hits = CF5_R_FILES.flatMap((f) => findPathSeparators(f, readFileSync(f, "utf8")));
    expect(hits.map((h) => `${h.file}:${h.line} ${h.snippet}`)).toEqual([]);
  });
});

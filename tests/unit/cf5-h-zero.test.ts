/**
 * CF5-H (§32, CF5b A-W1) · historia clínica y Seguimiento quedan en cero para los dos ratchets del guardado
 * (`unguardedTransitions`, `primaryActionWithoutBusy`): toda escritura pasa por `useSaveAction` y cada botón principal
 * que se deshabilita mientras guarda lleva `busy`. Lista propia de la sesión: `components/seguimiento/**`,
 * `components/clinical-notes/**`, `components/fichas/**` y la vista de la HC del perfil.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";

const ROOT = process.cwd();

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(relative(ROOT, full).split(sep).join("/"));
  }
}

const H_FILES: string[] = ["components/patients/profile/views/evoluciones-view.tsx"];
for (const d of ["components/seguimiento", "components/clinical-notes", "components/fichas"]) walk(join(ROOT, d), H_FILES);

describe("[CF5-H4] ratchets del guardado en cero", () => {
  it("Seguimiento, fichas (tarjeta, formulario, anular, importar) y la HC del perfil", () => {
    expect(H_FILES.length).toBeGreaterThan(30);
    const off = saveOffenders(loadScanFiles(H_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

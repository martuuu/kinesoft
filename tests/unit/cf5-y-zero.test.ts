/**
 * [CF5-Y1] (§32, diseño UX §5) · los archivos de CF5-Y (Plataforma, superadmin) quedan en cero para los dos ratchets
 * del guardado (`unguardedTransitions`, `primaryActionWithoutBusy`): toda escritura pasa por `useSaveAction` y cada
 * botón principal que se apaga mientras guarda lleva `busy`. La lista se arma recorriendo las carpetas (Plataforma es
 * entera de Y), así un archivo nuevo entra solo.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(relative(process.cwd(), full).split(sep).join("/"));
  }
  return out;
}

export const CF5_Y_FILES = [
  ...walk(join(process.cwd(), "components/plataforma")),
  ...walk(join(process.cwd(), "app/(platform)")),
  ...walk(join(process.cwd(), "app/plataforma-mfa")),
];

describe("[CF5-Y1] ratchets del guardado en cero", () => {
  it("Plataforma: componentes, rutas y el 2FA del superadmin", () => {
    expect(CF5_Y_FILES.length).toBeGreaterThan(30);
    const off = saveOffenders(loadScanFiles(CF5_Y_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

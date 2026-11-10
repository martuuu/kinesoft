/**
 * CF5-T (§32, CF5b A-W1) · el drawer del turno (`components/agenda/booking-drawer/**`) queda en cero para los dos
 * ratchets del guardado (`unguardedTransitions`, `primaryActionWithoutBusy`): toda escritura pasa por `useSaveAction`
 * y cada botón principal que se deshabilita mientras guarda lleva `busy`.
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

const T_FILES: string[] = [];
walk(join(ROOT, "components/agenda/booking-drawer"), T_FILES);

describe("[CF5-T5] ratchets del guardado en cero", () => {
  it("components/agenda/booking-drawer/**", () => {
    expect(T_FILES.length).toBeGreaterThan(15);
    const off = saveOffenders(loadScanFiles(T_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

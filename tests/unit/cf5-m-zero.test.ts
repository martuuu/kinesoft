/**
 * CF5-M (§32, CF5b A-W1) · modal de alta, bloqueos y agenda: `components/agenda/**` (salvo `booking-drawer/**`, de CF5-T)
 * queda en cero para los dos ratchets del guardado (`unguardedTransitions`, `primaryActionWithoutBusy`). El alta del
 * turno corría `createBooking` en un `startTransition(async)` sin try: un throw (red caída, digest del server) llegaba
 * al error boundary de `(app)` y el modal se perdía con todo lo cargado. Ahora toda escritura pasa por `useSaveAction`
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

const M_FILES: string[] = [];
walk(join(ROOT, "components/agenda"), M_FILES);

describe("[CF5-M1] ratchets del guardado en cero", () => {
  it("components/agenda/** (salvo booking-drawer/**, de CF5-T) y lib/day-lock-form.ts", () => {
    const files = [...M_FILES.filter((f) => !f.startsWith("components/agenda/booking-drawer/")), "lib/day-lock-form.ts"];
    expect(files.length).toBeGreaterThan(30);
    expect(files).toContain("components/agenda/booking-modal/index.tsx");
    const off = saveOffenders(loadScanFiles(files));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

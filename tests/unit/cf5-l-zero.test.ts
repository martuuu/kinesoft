/**
 * CF5-L (§32, UX §2 W2 «CF5-L planes») · `components/planes/**` queda en cero para los dos ratchets del guardado
 * (`unguardedTransitions`, `primaryActionWithoutBusy`) y sin separadores de ruta («→» / «›» entre lugares).
 * Lista propia de la sesión (nadie edita una compartida).
 */
import { readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";
import { findPathSeparators } from "./cf5-path-separators.test";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

export const CF5_L_FILES = walk("components/planes");

describe("[CF5-L] ratchets en cero", () => {
  it("[CF5-L1] guardado: sin transitions sin guardia ni botones principales sin busy", () => {
    const off = saveOffenders(loadScanFiles(CF5_L_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });

  it("[CF5-L2] sin separadores de ruta", () => {
    const hits = CF5_L_FILES.flatMap((f) => findPathSeparators(f, readFileSync(f, "utf8")));
    expect(hits.map((h) => `${h.file}:${h.line} ${h.snippet}`)).toEqual([]);
  });
});

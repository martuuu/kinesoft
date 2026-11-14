// CF5 Z (revisor ZB2): fixes del cierre de CF5b.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLAN_CHANGE_HINT } from "@/lib/tenant-modules";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";

describe("[CF5-ZB2-1] PLAN_CHANGE_HINT literal (tenant-modules viaja en el first-load de (app))", () => {
  it("dice lo mismo que pathHintText(PATH_HINTS.plan)", () => {
    expect(PLAN_CHANGE_HINT).toBe(`El plan se cambia desde ${pathHintText(PATH_HINTS.plan)}.`);
  });
  it("lib/tenant-modules.ts no importa @/lib/path-hints", () => {
    const src = readFileSync("lib/tenant-modules.ts", "utf8");
    expect(src).not.toMatch(/from\s+["']@\/lib\/path-hints["']/);
  });
});

describe("[CF5-ZB2-2] cancelar un step-up propio es silencioso aunque no se pase stepUp", () => {
  it("el hook traduce STEP_UP_CANCELLED a null en las dos ramas", () => {
    const src = readFileSync("hooks/use-save-action.ts", "utf8");
    expect(src.match(/r\.error === STEP_UP_CANCELLED \? null : r/g)?.length).toBe(2);
  });
});

describe("[CF5-ZB2-3] plantillas: la recarga va adentro del guardado", () => {
  // BC4 W3 (ARC-U-CONF): «Borrar» se fue (C-ARC6); queda archivar/restaurar, una sola recarga adentro de save.run.
  it("archivar y restaurar recargan dentro de save.run", () => {
    const src = readFileSync("components/planes/templates/template-list.tsx", "utf8");
    expect(src).not.toMatch(/if \(out\.kind === "ok"\) await reload\(\)/);
    expect(src.match(/if \(r\.ok\) await reload\(\);/g)?.length).toBe(1);
  });
});

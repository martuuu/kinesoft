/**
 * CF5 · [CF5-MPX7] El diagnóstico de Mercado Pago (`scripts/diagnose-mp-connect.ts`) verifica contra el MP FALSO los
 * supuestos nuevos de CF5: reintegro total idempotente (S12), parcial (S13), búsqueda por `external_reference` solo del
 * vendedor (S14) y reapertura de una preferencia vencida (S15). S16 (scope `write`) es manual en sandbox.
 *
 * Por qué un test: los tests del cliente (`cf5-mpx-client`) corren contra el fake; si el fake supone algo que MP no hace,
 * dan verde y prod no. El script es lo que Martin corre en sandbox con los MISMOS pedidos: si deja de pasar contra el
 * fake, el contrato entre los dos se rompió y hay que mirarlo antes del sandbox. Corre el script de verdad (proceso
 * aparte, `tsx`), sin red, sin base y sin `.env*`: el modo fake lo pone el propio script.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../..");

describe("[CF5-MPX7] diagnose-mp-connect contra el MP falso", () => {
  it("[CF5-MPX7] S1-S15 pasan (S12-S15 nuevos) y S16 queda manual; sale con 0", () => {
    // Entorno mínimo y sin `MP_CONNECT_MODE` heredado (con `sandbox`/`live` el script NO corre contra el fake).
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", TZ: "UTC" };
    const out = execFileSync(resolve(ROOT, "node_modules/.bin/tsx"), ["--conditions=react-server", "scripts/diagnose-mp-connect.ts"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
      timeout: 90_000,
    });
    const line = (id: string) => out.split("\n").find((l) => new RegExp(`^.\\s+${id}\\s`).test(l)) ?? "";
    for (const id of ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10", "S11", "S12", "S13", "S14", "S15"]) {
      expect(line(id), `${id}\n${out}`).toMatch(/^✓/);
    }
    expect(line("S16")).toMatch(/^·/);
    expect(out).not.toMatch(/^✗/m);
    // Nunca tokens en la salida (el fake los emite con el prefijo FAKE-).
    expect(out).not.toMatch(/FAKE-(TG-)?\d{9}-/);
  }, 120_000);
});

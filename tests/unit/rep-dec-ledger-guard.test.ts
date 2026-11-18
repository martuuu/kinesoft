/**
 * [DEC-REP-G1..G2] · DEC (13-nov), sesión DEC-REP. Guard estático de la copia de la sentencia de Caja que usa Reportes
 * para sacar la plata de pacientes archivados (decisión 5; `lib/reports/money-ledger-internal.ts`).
 *
 * El riesgo de la copia es la deriva: si alguien cambia `collectedLedgerInTx` (`lib/caja-internal.ts`) y no la copia,
 * Reportes y Caja dejan de coincidir AUN SIN archivados, en silencio. Este guard compara los dos cuerpos, normalizados
 * (sin comentarios, sin espacios de más, sin las líneas del predicado `active(…)`): tienen que ser IGUALES. Si se pone
 * rojo, llevá el cambio de Caja a `reportCollectedLedgerInTx` (con el predicado en cada rama que toque un paciente).
 * La prueba con datos es `[DEC-REP1]` (`tests/integration/rep-dec-archived.test.ts`).
 * CF6b (PSM-$, P0-17): la rama de la seña del plan a mano (`manualPlanDepositCollectedItemsSql`) entra en las dos
 * sentencias; G1 sigue exigiendo cuerpos iguales y G2 cuenta 8 ramas con el predicado (`[CF6-PSM-$5]` con datos).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** El cuerpo de `export async function <name>(` hasta el `return { groups, plan: … };` que lo cierra. */
function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  expect(start, `no encontré ${name}`).toBeGreaterThanOrEqual(0);
  const endMarker = "return { groups, plan: { realized, pending } };";
  const end = src.indexOf(endMarker, start);
  expect(end, `no encontré el return de ${name}`).toBeGreaterThan(start);
  return src.slice(start, end + endMarker.length);
}

/** Sin comentarios (JS y SQL), sin las líneas del predicado de archivados, espacios colapsados, nombre neutro. */
function normalize(body: string, name: string): string {
  return body
    .replace(name, "LEDGER")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//") && !l.startsWith("--") && !l.includes("active(") && !l.startsWith("const active ="))
    .join(" ")
    .replace(/\s+/g, " ");
}

describe("[DEC-REP-G] la copia de Reportes = la sentencia de Caja + el predicado de archivados", () => {
  const caja = bodyOf(read("lib/caja-internal.ts"), "collectedLedgerInTx");
  const report = bodyOf(read("lib/reports/money-ledger-internal.ts"), "reportCollectedLedgerInTx");

  it("[DEC-REP-G1] mismo cuerpo, salvo las líneas `active(…)` (si Caja cambia, la copia cambia con ella)", () => {
    expect(normalize(report, "reportCollectedLedgerInTx")).toBe(normalize(caja, "collectedLedgerInTx"));
  });

  it("[DEC-REP-G2] el predicado está en las 8 ramas que tocan un paciente, y Caja no lo tiene", () => {
    const uses = report.split("\n").filter((l) => /AND \$\{active\(`[a-z_]+\."patientId"`\)\}/.test(l)).map((l) => l.trim());
    // Payment legado, OnlineCharge, cobro a mano, cargo por ausencia a mano (BC3 [AUS-$], `fm."patientId"` = el del
    // cargo), seña del plan a mano (CF6b [CF6-PSM-$5], `dm."patientId"` = el de la seña), arancel de OS, asignaciones del
    // plan, «por realizar».
    expect(uses).toHaveLength(8);
    expect(uses).toContain('AND ${active(`fm."patientId"`)}');
    expect(uses).toContain('AND ${active(`dm."patientId"`)}');
    expect(caja).not.toContain("archivedAt");
  });
});

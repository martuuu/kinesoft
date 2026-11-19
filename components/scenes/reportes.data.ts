/**
 * GA WEB-1 · Escenas II · datos FICTICIOS de la escena de Reportes (D-GA-8: montos de ejemplo dentro de una escena
 * decorativa, nunca una métrica ni una promesa de crecimiento). Plata en centavos enteros (AGENTS §4).
 *
 * Seis meses de ingresos del consultorio de la demo, hasta el mes de las escenas (noviembre de 2026). No están en
 * `lib/demo-data.ts` porque solo los usa esta escena; el total es la suma (lo afirma el test).
 * `key` es la clave de mes del reporte real (`AAAA-MM`): el rótulo de cada barra lo arma `seriesTick`.
 */
export const REPORTES_MONTHS: readonly { key: string; cents: number }[] = [
  { key: "2026-06", cents: 73_000_000 },
  { key: "2026-07", cents: 85_000_000 },
  { key: "2026-08", cents: 79_000_000 },
  { key: "2026-09", cents: 108_000_000 },
  { key: "2026-10", cents: 125_000_000 },
  { key: "2026-11", cents: 148_000_000 },
];

/** Alto de la barra más alta, en centésimas del gráfico (el diseño deja un aire arriba). */
const TOP = 96;

export function reportesSceneView() {
  const max = Math.max(...REPORTES_MONTHS.map((m) => m.cents));
  return {
    totalCents: REPORTES_MONTHS.reduce((n, m) => n + m.cents, 0),
    bars: REPORTES_MONTHS.map((m) => ({ ...m, height: Math.round((m.cents / max) * TOP * 10) / 10 })),
  };
}

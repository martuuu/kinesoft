import type { CollectedMethod } from "@/lib/caja-types";
import {
  DEMO_CASH_BY_METHOD,
  DEMO_CASH_COUNT,
  DEMO_CASH_ROWS,
  DEMO_CASH_TOTAL_CENTS,
  DEMO_DAY,
  demoInstant,
} from "@/lib/demo-data";
import { formatDateAR } from "@/lib/format";

/**
 * GA WEB-1 · Escenas II · la Caja del jueves de la demo, armada con los montos únicos de `lib/demo-data.ts` (D-GA-8:
 * montos de ejemplo dentro de una escena decorativa, nunca una métrica). Plata en centavos enteros (AGENTS §4).
 *
 * Acá no hay montos escritos: la fila de totales es la suma de las filas, y el test afirma que la caja cierra (lo
 * cobrado por medio de pago = lo cobrado por profesional = «Cobrado hoy»; lo que unos destinan = lo que otro recibe).
 */

export type CajaLine = { gross: number; given: number; received: number; net: number };
export type CajaSceneView = {
  /** «Jue 19 nov», con `formatDateAR` (hora de Argentina). */
  day: string;
  count: number;
  totalCents: number;
  /** De mayor a menor; `share` = su parte del medio más cobrado, de 0 a 100 (el largo de la barra). */
  methods: { method: CollectedMethod; cents: number; share: number }[];
  rows: (CajaLine & { id: string; name: string })[];
  total: CajaLine;
};

const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function cajaSceneView(): CajaSceneView {
  const rows = DEMO_CASH_ROWS.map((r) => ({
    id: r.practitionerId,
    name: r.practitionerName,
    gross: r.grossCents,
    given: r.givenCents,
    received: r.receivedCents,
    net: r.netCents,
  }));
  const sum = (k: keyof CajaLine) => rows.reduce((n, r) => n + r[k], 0);
  const top = Math.max(...DEMO_CASH_BY_METHOD.map((m) => m.cents));
  return {
    // Mediodía: lejos de la medianoche, el día no cambia con el huso del servidor.
    day: capitalize(formatDateAR(demoInstant(DEMO_DAY, "12:00"), "weekdayDayMonth").replace(",", "")),
    count: DEMO_CASH_COUNT,
    totalCents: DEMO_CASH_TOTAL_CENTS,
    methods: DEMO_CASH_BY_METHOD.map((m) => ({ method: m.method, cents: m.cents, share: Math.round((m.cents / top) * 1000) / 10 })),
    rows,
    total: { gross: sum("gross"), given: sum("given"), received: sum("received"), net: sum("net") },
  };
}

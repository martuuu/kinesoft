/**
 * BC1 · REP-U · lógica PURA de la página `/reportes` (copy, links, comparaciones, etiquetas de gráficos). Sin DB, sin
 * reloj, sin React: la testea `tests/unit/rep-u-logic.test.ts` en TZ=UTC y la usan la página (server) y las vistas.
 *
 * Por qué acá y no en `lib/reports/report-logic.ts`: ese archivo es la proyección compartida con el Excel (REP-K, dueño
 * el integrador); esto es solo presentación de la página. Si REP-R quiere el mismo `scopeLabel` en el encabezado del
 * .xlsx, puede importarlo de acá (es puro) o el integrador lo mueve a `lib/reports/` sin cambiar la firma.
 *
 * Nada de `toLocale*` con fechas: las claves AR ("YYYY-MM-DD" / "YYYY-MM") se formatean cortando el string, así no
 * depende del TZ del proceso (en Vercel, UTC) ni del ICU del navegador.
 */
import type { DayKey } from "@/lib/availability/types";
import { deltaPct, lateCancelSinceLabel } from "@/lib/reports/report-logic";
import { reportHref } from "@/lib/reports/report-period";
import {
  REPORTS_PATH,
  REPORT_PERIOD_KINDS,
  type ReportPeriod,
  type ReportFeeCounts,
  type ReportLateCancelCounts,
  type ReportLateCancels,
  type ReportPeriodKind,
  type ReportScope,
  type ReportSearchParams,
  type ReportSeriesGranularity,
} from "@/lib/reports/report-types";

export const REPORT_EXPORT_PATH = "/api/reportes/export";

export const REPORTS_COPY = {
  title: "Reportes",
  description: {
    teamMoney: "Cuánto entró, cómo vienen los turnos y los pacientes, y lo que falta cobrar.",
    teamNoMoney: "Cómo vienen los turnos y los pacientes, y qué falta cobrar (en cantidades).",
    practitioner: "Tu plata y lo que te deben, y abajo cómo viene el consultorio.",
  },
  download: "Descargar Excel",
  downloadHint: "Un archivo con una hoja por bloque, con el período y los filtros que estás viendo.",
  ownGroup: "Tus números",
  ownGroupHint: "Lo que cobraste y lo que te deben.",
  clinicGroup: "Consultorio",
  clinicGroupHint: "Cómo viene el consultorio en total, sin montos ni datos de colegas.",
  allTeam: "Todo el equipo",
  proLabel: "Profesional",
  see: "Ver",
  updating: "Actualizando…",
  today: { mes: "Este mes", trimestre: "Este trimestre", anio: "Este año", rango: "Hoy" } satisfies Record<ReportPeriodKind, string>,
  retry: "Reintentar",
  failed: {
    timeout: "Tardó demasiado en calcularse. Probá con un período más corto o reintentá en un rato.",
    error: "Algo falló al calcularlo. Reintentá en un rato; el resto del reporte no se ve afectado.",
  },
  receivablesNow: "Al día de hoy: no depende del período elegido.",
  noAmounts: "Tu rol ve cantidades, no montos.",
} as const;

export const REPORT_KIND_LABELS: Record<ReportPeriodKind, string> = {
  mes: "Mes",
  trimestre: "Trimestre",
  anio: "Año",
  rango: "Rango",
};

// ─── Encabezado ──────────────────────────────────────────────────────────────

export function reportDescription(scope: Pick<ReportScope, "view" | "money">): string {
  if (scope.view === "practitioner") return REPORTS_COPY.description.practitioner;
  return scope.money.kind === "tenant" ? REPORTS_COPY.description.teamMoney : REPORTS_COPY.description.teamNoMoney;
}

/**
 * De quién son los números (`ReportHeader.scopeLabel`, literal del contrato de REP-K y el mismo texto que el encabezado
 * del Excel de REP-R): «Todo el consultorio», «Todo el consultorio · Ana Pérez» (equipo con `?pro` validado) o «Tus
 * números». `proName` = el nombre del filtro ya validado (`scope.practitionerFilter`).
 */
export function reportScopeLabel(scope: Pick<ReportScope, "view" | "practitionerFilter">, proName: string | null): string {
  if (scope.view === "practitioner") return REPORTS_COPY.ownGroup;
  if (scope.practitionerFilter && proName) return `Todo el consultorio · ${proName}`;
  return "Todo el consultorio";
}

/**
 * Link del Excel con los MISMOS parámetros que la página (C-REP5: misma proyección). Se arma con `reportHref` para que
 * la ruta reciba la misma forma canónica; `pro` va el validado (un `?pro` ajeno no viaja ni al Excel).
 */
export function reportExportHref(params: ReportSearchParams, practitionerFilter: string | null): string {
  const page = reportHref({ ...params, pro: practitionerFilter });
  return REPORT_EXPORT_PATH + page.slice(REPORTS_PATH.length);
}

// ─── Período ─────────────────────────────────────────────────────────────────

/** «vs. octubre 2026», «vs. 3.er trimestre 2026», «vs. año 2025», «vs. 01/10/2026 – 10/10/2026». */
export function vsLabel(previousLabel: string): string {
  const first = previousLabel.charAt(0);
  const label = /\d/.test(first) ? previousLabel : first.toLowerCase() + previousLabel.slice(1);
  return `vs. ${label}`;
}

/** Aviso debajo del período: en curso (se compara contra el anterior completo, D-REP-K1) o rango recortado (D-REP-K2). */
export function periodNote(period: Pick<ReportPeriod, "isCurrent" | "clamped" | "kind">, previousLabel: string): string | null {
  if (period.clamped) return "El rango pasaba de 366 días: mostramos los últimos 366 hasta la fecha final.";
  if (period.isCurrent) {
    const prev = vsLabel(previousLabel).slice("vs. ".length);
    return period.kind === "rango"
      ? `Incluye hoy: los números siguen cambiando. Se compara con ${prev}.`
      : `En curso, hasta hoy. Se compara con ${prev} completo.`;
  }
  return null;
}

export type ReportKindTab = { kind: ReportPeriodKind; label: string; href: string; current: boolean };

/**
 * Pestañas Mes / Trimestre / Año / Rango. Cambiar de tipo conserva el ancla (el primer día del período que se mira):
 * de «Noviembre 2026» a Trimestre abre el 4.º trimestre 2026, no el de hoy. Rango arranca con los mismos días.
 */
export function reportKindTabs(period: Pick<ReportPeriod, "kind" | "fromKey" | "toKey">, pro: string | null): ReportKindTab[] {
  return REPORT_PERIOD_KINDS.map((kind) => ({
    kind,
    label: REPORT_KIND_LABELS[kind],
    current: kind === period.kind,
    href:
      kind === "rango"
        ? reportHref({ period: kind, date: null, from: period.fromKey, to: period.toKey, pro })
        : reportHref({ period: kind, date: period.fromKey, from: null, to: null, pro }),
  }));
}

export type ReportJumpOption = { value: DayKey; label: string };

const QUARTER_LABELS = ["1.er trimestre", "2.º trimestre", "3.er trimestre", "4.º trimestre"] as const;

/**
 * Opciones del selector de mes (los últimos 24), de trimestre (los últimos 12), del más nuevo al más viejo, y de año
 * (este y los 5 anteriores). El valor es el primer día del período (`fecha=YYYY-MM-01`), lo mismo que arma `reportHref`.
 * ZB-10: el mes era un `<input type="month">`, que Safari de escritorio no tiene (texto libre «2026-11») y que Chromium
 * muestra en el idioma del navegador («November 2026»); un select en rioplatense, como trimestre y año.
 */
export function reportJumpOptions(kind: "mes" | "trimestre" | "anio", todayKey: DayKey): ReportJumpOption[] {
  const year = Number(todayKey.slice(0, 4));
  if (kind === "mes") {
    const m0 = Number(todayKey.slice(5, 7)) - 1;
    return Array.from({ length: 24 }, (_, i) => {
      const abs = year * 12 + m0 - i;
      const y = Math.floor(abs / 12);
      const mi = abs - y * 12;
      const key = `${y}-${String(mi + 1).padStart(2, "0")}`;
      return { value: `${key}-01`, label: formatMonthKey(key, true) };
    });
  }
  if (kind === "anio") {
    return Array.from({ length: 6 }, (_, i) => ({ value: `${year - i}-01-01`, label: String(year - i) }));
  }
  const q = Math.floor((Number(todayKey.slice(5, 7)) - 1) / 3);
  const out: ReportJumpOption[] = [];
  for (let i = 0; i < 12; i++) {
    const abs = year * 4 + q - i;
    const y = Math.floor(abs / 4);
    const qi = abs - y * 4;
    out.push({ value: `${y}-${String(qi * 3 + 1).padStart(2, "0")}-01`, label: `${QUARTER_LABELS[qi]} ${y}` });
  }
  return out;
}

// ─── Números ─────────────────────────────────────────────────────────────────

const INT = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

/** Conteo con separador de miles («1.234»). */
export const formatCount = (n: number): string => INT.format(n);

/** «18%» o «—» sin base (nunca «0%» sobre 0, criterio de `pctOf`). */
export const formatPct = (n: number | null | undefined): string => (n == null ? "—" : `${n}%`);

/** "dd/mm/aaaa" de una clave AR, sin `toLocale*`. */
export const formatDayKey = (k: string): string => `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;

const MONTH_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;
const MONTH_LONG = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

/** «nov 2026» de "YYYY-MM" (filas de obra social, meses de un gráfico). */
export function formatMonthKey(k: string, long = false): string {
  const m = Number(k.slice(5, 7)) - 1;
  return `${(long ? MONTH_LONG : MONTH_SHORT)[m] ?? k} ${k.slice(0, 4)}`;
}

// ─── Comparación con el período anterior ─────────────────────────────────────

export type DeltaTone = "good" | "bad" | "neutral";
export type DeltaView = {
  dir: "up" | "down" | "flat" | "new";
  /** Lo que se ve al lado de la flecha: «+12%», «−3 puntos», «Igual», «Nuevo». */
  text: string;
  tone: DeltaTone;
  /** Frase completa para el lector de pantalla (la flecha y el color no son el único canal). */
  srText: string;
};

const MINUS = "−";

/**
 * Cambio contra el período anterior. `kind`:
 *   - `count`: % de cambio de un conteo o un monto (`deltaPct`; sin base → «Nuevo» si hoy hay algo).
 *   - `points`: diferencia en puntos de dos % (ausentismo, ocupación): «+3 puntos», no «+20%» de un 15%.
 * `better` = hacia dónde es bueno (el ausentismo mejora cuando baja). `null` = no hay nada que comparar (los dos en 0 o
 * algún % sin base): la UI no muestra nada en vez de un «0%» que no dice nada.
 */
export function deltaView(
  current: number | null,
  previous: number | null,
  opts: { kind: "count" | "points"; better: "up" | "down"; vs: string }
): DeltaView | null {
  if (current == null || previous == null) return null;
  if (opts.kind === "count" && current === 0 && previous === 0) return null;
  const diff = current - previous;
  if (diff === 0) return { dir: "flat", text: "Igual", tone: "neutral", srText: `Igual que en ${strip(opts.vs)}` };
  const tone: DeltaTone = (diff > 0) === (opts.better === "up") ? "good" : "bad";
  const dir = diff > 0 ? "up" : "down";
  if (opts.kind === "points") {
    const n = Math.abs(diff);
    const unit = n === 1 ? "punto" : "puntos";
    return {
      dir,
      text: `${diff > 0 ? "+" : MINUS}${n} ${unit}`,
      tone,
      srText: `${n} ${unit} ${diff > 0 ? "más" : "menos"} que en ${strip(opts.vs)}`,
    };
  }
  const pct = deltaPct(current, previous);
  // ZB-13: «15 · Nuevo vs. octubre» se leía como una etiqueta del tile; lo que pasa es que no hay base para comparar.
  if (pct == null) return { dir: "new", text: "Sin datos antes", tone: "neutral", srText: `Sin movimiento en ${strip(opts.vs)}` };
  const n = Math.abs(pct);
  // Un cambio real que redondea a 0% («+0%») confunde: se dice «Casi igual», sin flecha de color.
  if (n === 0) return { dir: "flat", text: "Casi igual", tone: "neutral", srText: `Casi igual que en ${strip(opts.vs)}` };
  return {
    dir,
    text: `${diff > 0 ? "+" : MINUS}${n}%`,
    tone,
    srText: `${n}% ${diff > 0 ? "más" : "menos"} que en ${strip(opts.vs)}`,
  };
}

const strip = (vs: string) => (vs.startsWith("vs. ") ? vs.slice(4) : vs);

// ─── Gráficos ────────────────────────────────────────────────────────────────

/** Rótulo corto de una barra: el número de día («13») o el mes («nov»). */
export function seriesTick(key: string, granularity: ReportSeriesGranularity): string {
  if (granularity === "day") return String(Number(key.slice(8, 10)));
  return MONTH_SHORT[Number(key.slice(5, 7)) - 1] ?? key;
}

/** Rótulo completo de una barra (aria-label): «13/11/2026» o «noviembre 2026». */
export function seriesFullLabel(key: string, granularity: ReportSeriesGranularity): string {
  return granularity === "day" ? formatDayKey(key) : formatMonthKey(key, true);
}

/**
 * Cada cuántas barras se escribe el rótulo de abajo: con 31 días a 390 px los 31 números se pisan. Hasta 12 barras
 * todas; si no, uno cada ~7 (día 1, 8, 15, 22, 29 en un mes).
 */
export function seriesTickEvery(n: number): number {
  if (n <= 12) return 1;
  if (n <= 31) return 7;
  return Math.ceil(n / 6);
}

/** Alto de cada barra en % del máximo (0 sin datos). Un valor > 0 nunca queda invisible: mínimo 2%. */
export function barHeights(values: readonly number[]): number[] {
  const max = Math.max(0, ...values);
  if (max <= 0) return values.map(() => 0);
  return values.map((v) => (v <= 0 ? 0 : Math.max(2, Math.round((v / max) * 100))));
}

/** Hasta `limit` filas y el resto agrupado («Otras»): una lista de 40 obras sociales no se lee en un celular. */
export function topWithRest<T>(rows: readonly T[], limit: number): { top: T[]; rest: T[] } {
  return { top: rows.slice(0, limit), rest: rows.slice(limit) };
}

// ─── BC3 · Reportes+ (REP+U, C-REP+): tardías y cargos por ausencia ──────────
// Solo presentación (la proyección es de `lib/reports/report-logic.ts`, REP+K). Lo testea `[REP+U*]`.

const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** «3 del paciente · 2 del consultorio» (UNKNOWN y STAFF son del consultorio, D-AUS-21); null sin tardías. */
export function lateCancelSplit(c: ReportLateCancelCounts): string | null {
  if (c.total <= 0) return null;
  return `${formatCount(c.byPatient)} del paciente · ${formatCount(c.byClinic)} del consultorio`;
}

export type LateCancelsView = {
  /** «—» sin rastro en el tramo (`coverage = none`): nunca un «0» que mentiría. */
  value: string;
  /** «Se registran desde dd/mm/aaaa» si el tramo no está completo; null con `full`. */
  since: string | null;
  split: string | null;
  /** Solo con los DOS tramos completos: comparar contra un anterior sin rastro sería un «+N» falso. */
  delta: DeltaView | null;
};

/** El tile de tardías de (b) según el handoff «REP+K → REP+U». */
export function lateCancelsView(l: ReportLateCancels, vs: string): LateCancelsView {
  const none = l.coverage === "none";
  return {
    value: none ? "—" : formatCount(l.current.total),
    since: l.coverage === "full" ? null : lateCancelSinceLabel(l.sinceKey),
    split: none ? null : lateCancelSplit(l.current),
    delta:
      l.coverage === "full" && l.previousCoverage === "full"
        ? deltaView(l.current.total, l.previous.total, { kind: "count", better: "down", vs })
        : null,
  };
}

/** «3 generados · 1 cobrado · 1 perdonado» (sin los que están en 0); null si no hubo ningún movimiento. */
export function feeCountsSentence(c: ReportFeeCounts): string | null {
  const parts: string[] = [];
  if (c.generated > 0) parts.push(plural(c.generated, "generado", "generados"));
  if (c.paid > 0) parts.push(plural(c.paid, "cobrado", "cobrados"));
  if (c.waived > 0) parts.push(plural(c.waived, "perdonado", "perdonados"));
  return parts.length ? parts.join(" · ") : null;
}

/** «1 cargo» / «3 cargos». */
export const feesLabel = (n: number): string => plural(n, "cargo", "cargos");

/** «4 cancelaciones tardías» (la frase de «Tus turnos» del Profesional). */
export const lateCancelsLabel = (n: number): string => plural(n, "cancelación tardía", "cancelaciones tardías");

export const REPORTS_PLUS_COPY = {
  feesTitle: "Cargos por ausencia",
  feesMoneyHint:
    "Lo cobrado ya está sumado arriba: a mano en «Cobrado en el consultorio» y por Mercado Pago en «Pagos online»; lo descontado de la seña ya había entrado como seña.",
  feesCountsHint: "Generados, cobrados y perdonados en el período.",
  feesPendingHint: "Los que el paciente todavía debe, por antigüedad del cargo; sin lo que ya cubrió la seña.",
  lateHint: "Canceladas con menos anticipación que el plazo de cada profesional.",
  noFeesPending: "No hay cargos pendientes.",
} as const;

/**
 * BC1 · Reportes base (C-REP, ADR-049) · CONTRATO DE TIPOS entre sesiones.
 *
 * REP-K (W1) los publica; los consumen REP-Q1/Q2/Q3 (loaders `lib/reports/*-internal.ts`, W2), REP-U (la página,
 * W3), REP-R (la ruta del Excel, W3) y REP-X (`xlsx-internal.ts`). Puro y client-safe: sin DB, sin `server-only`, sin
 * imports de runtime (solo `import type`), para que la barra de filtros (la única isla cliente) pueda importarlo sin
 * arrastrar nada al bundle.
 *
 * Convenciones que valen para todos los DTO:
 *   - Plata en centavos `Int` (`*Cents`). `null` en un monto = «este alcance no ve plata» (Secretaria, soporte): la UI
 *     muestra el conteo y nunca un «$ 0» que mentiría.
 *   - Días = `DayKey` "YYYY-MM-DD" AR; meses = "YYYY-MM" AR. Los instantes solo viajan en el período (`*Iso` en el wire).
 *   - Pacientes con nombre CORTO (`lib/patient-short-name.ts`, C-REP3) y teléfono SOLO en «para reactivar».
 *   - Ningún DTO lleva título, descripción ni notas de turno, ni nada de HC (C-REP3).
 */
import type { DayKey, Dow } from "@/lib/availability/types";
import type { CancelSource } from "@/lib/booking-close-logic";
import type { MethodTotal, SourceCents } from "@/lib/caja-types";
import type { Capability } from "@/lib/capabilities";
import type { RevenueScope } from "@/lib/dashboard-revenue";

export const REPORTS_PATH = "/reportes";

// ─── Período ─────────────────────────────────────────────────────────────────

export const REPORT_PERIOD_KINDS = ["mes", "trimestre", "anio", "rango"] as const;
export type ReportPeriodKind = (typeof REPORT_PERIOD_KINDS)[number];

/** Rango libre: como mucho un año bisiesto (diseño C-REP, «Rango ≤ 366 días»). */
export const REPORT_MAX_RANGE_DAYS = 366;

/** `?periodo=&fecha=&desde=&hasta=&pro=` ya validados (lo inválido queda `null`, nunca tira). */
export type ReportSearchParams = {
  period: ReportPeriodKind;
  /** Día ancla de mes/trimestre/año (`fecha=YYYY-MM` se lee como el día 1). */
  date: DayKey | null;
  /** Solo rango (inclusive). */
  from: DayKey | null;
  to: DayKey | null;
  /** `?pro=` crudo; `reportScopeFor` lo valida contra el equipo. */
  pro: string | null;
};

/** Un tramo de días AR: `[fromKey, toKey]` inclusive = `[start, end)` en instantes. */
export type ReportSpan = {
  fromKey: DayKey;
  toKey: DayKey;
  /** Medianoche AR de `fromKey`. */
  start: Date;
  /** Medianoche AR del día SIGUIENTE a `toKey` (semiabierto, como `dayWindow`). */
  end: Date;
  days: number;
};

export type ReportPeriod = ReportSpan & {
  /** El EFECTIVO: un rango incompleto cae a «mes». */
  kind: ReportPeriodKind;
  /** «Noviembre 2026», «1.er trimestre 2026», «Año 2026», «10/03/2026 – 19/03/2026». */
  label: string;
  /** Hoy (AR) cae adentro: el período está en curso y la UI lo aclara («hasta hoy»). */
  isCurrent: boolean;
  /** El rango pedido pasaba de 366 días y se recortó desde `hasta`. */
  clamped: boolean;
  /** Período anterior: mes/trimestre/año calendario previo; rango = los N días inmediatamente antes. */
  previous: ReportSpan;
  /** Links de las flechas (con `reportHref`). `navNext` null si el siguiente empieza después de hoy. */
  navPrev: ReportSearchParams;
  navNext: ReportSearchParams | null;
};

export type ReportSpanWire = Omit<ReportSpan, "start" | "end"> & { startIso: string; endIso: string };
export type ReportPeriodWire = Omit<ReportPeriod, "start" | "end" | "previous"> & {
  startIso: string;
  endIso: string;
  previous: ReportSpanWire;
};

// ─── Alcance (C-REP1) ────────────────────────────────────────────────────────

/** Lo que `reportScopeFor` necesita del Actor (sin importar `lib/session.ts`, que es server). */
export type ReportActorInput = {
  caps: ReadonlySet<Capability>;
  practitionerId: string | null;
  /** `!!actor.support`: un superadmin «como soporte» (BO2-E). */
  support: boolean;
};

/**
 * Layout de la página: `team` = vista de equipo (a)(b)(c)(d); `practitioner` = «Tus números» ((a) y (d) suyos) +
 * «Consultorio» ((b) y (c) agregados sin plata ni filas de colegas); `none` = no ve reportes (redirige).
 */
export type ReportView = "team" | "practitioner" | "none";

/**
 * Turnos y ausentismo (b), y la base de (c):
 *   - `team`: filas por profesional; `practitionerId` = el `?pro` validado (o null = todos).
 *   - `clinic`: el Profesional. Agregado del CONSULTORIO (sin filas de colegas) + el detalle de `practitionerId`.
 */
export type ReportOpsScope =
  | { kind: "team"; practitionerId: string | null }
  | { kind: "clinic"; practitionerId: string }
  | { kind: "none" };

/** Listas con pacientes (ranking de ausencias, «para reactivar»): equipo todas, Profesional las de SUS pacientes. */
export type ReportListScope =
  | { kind: "all"; practitionerId: string | null }
  | { kind: "own"; practitionerId: string }
  | { kind: "none" };

/** Por cobrar (d): con montos o solo conteos (Secretaria y soporte). */
export type ReportReceivablesScope =
  | { kind: "tenant"; practitionerId: string | null; amounts: boolean }
  | { kind: "own"; practitionerId: string; amounts: true }
  | { kind: "none" };

export type ReportScope = {
  view: ReportView;
  /** C-REP1: SIEMPRE `revenueScopeFor` tal cual. El `?pro` NO lo cambia: viaja en `practitionerFilter`. */
  money: RevenueScope;
  operations: ReportOpsScope;
  patientLists: ReportListScope;
  receivables: ReportReceivablesScope;
  /** `?pro` validado contra el equipo (solo vista de equipo). Los loaders lo aplican a TODOS los bloques. */
  practitionerFilter: string | null;
  /** Hay filas por profesional (vista de equipo). */
  byPractitioner: boolean;
  /** Puede bajar el Excel (C-REP5: soporte 403). */
  canExport: boolean;
  support: boolean;
};

// ─── Bloques ─────────────────────────────────────────────────────────────────

export const REPORT_BLOCKS = ["money", "bookings", "patients", "receivables"] as const;
export type ReportBlock = (typeof REPORT_BLOCKS)[number];

/** Título de cada bloque (decisión 11, literal) y nombre de su hoja del Excel. */
export const REPORT_BLOCK_TITLES: Record<ReportBlock, string> = {
  money: "Ingresos y caja",
  bookings: "Turnos y ausentismo",
  patients: "Pacientes",
  receivables: "Por cobrar y obras sociales",
};

/** Resultado de un loader de bloque: un `statement_timeout` (C-REP7) no tumba la página, rompe SU bloque. */
export type ReportBlockResult<T> = { ok: true; data: T } | { ok: false; reason: "timeout" | "error" };

/** Valor del período contra el anterior. `deltaPct` null = el anterior fue 0 (sin base). */
export type ReportComparison = { current: number; previous: number; delta: number; deltaPct: number | null };

/** Punto de una serie (gráfico de barras en divs y columna del Excel). `key` = DayKey o "YYYY-MM". */
export type ReportSeriesPoint = { key: string; value: number };
export type ReportSeriesGranularity = "day" | "month";

/** Encabezado de la página y del Excel. */
export type ReportHeader = {
  tenantName: string;
  period: ReportPeriodWire;
  view: ReportView;
  /** «Todo el consultorio», «Tus números», «Todo el consultorio · Ana P.»… (lo arma la UI con `scopeLabel`). */
  scopeLabel: string;
  generatedAtIso: string;
};

// (a) Ingresos y caja ─────────────────────────────────────────────────────────

/**
 * Las cuatro líneas del diseño: «Señas online / Pagos online / Cobrado en el consultorio / Obras sociales
 * (aranceles)». Σ líneas = Σ `collectedGroupsInTx` (C-REP2): las online salen de partir el `online` de Caja por
 * `OnlineCharge.kind` (DEPOSIT → señas; FULL → pagos), nunca de una suma paralela.
 */
export const REPORT_MONEY_LINES = ["onlineDeposits", "onlinePayments", "inClinic", "insurer"] as const;
export type ReportMoneyLine = (typeof REPORT_MONEY_LINES)[number];
export const REPORT_MONEY_LINE_LABELS: Record<ReportMoneyLine, string> = {
  onlineDeposits: "Señas online",
  onlinePayments: "Pagos online",
  inClinic: "Cobrado en el consultorio",
  insurer: "Obras sociales (aranceles)",
};

/**
 * DEC (13-nov, decisión 5 de Martin): la plata de pacientes archivados no está en Reportes, pero sí en Caja y en el
 * Inicio. Se avisa en el bloque (a) de la página y en el encabezado de su hoja del Excel, para que la diferencia con Caja
 * no parezca un error. Constante suelta (no en `REPORTS_COPY`) para no sumarla al bundle de la barra de filtros.
 */
export const REPORT_MONEY_ARCHIVED_NOTE = "No incluye lo cobrado a pacientes archivados (Caja sí lo cuenta).";

/** Fila por profesional: la liquidación de Caja (`settleRevenueShares` + `projectCajaForScope`) sin re-calcular. */
export type ReportMoneyPractitionerRow = {
  practitionerId: string;
  practitionerName: string;
  bySource: SourceCents;
  grossCents: number;
  /** Reparto (ADR-033): lo que dio y lo que recibió; `netCents` = lo suyo. */
  givenCents: number;
  receivedCents: number;
  netCents: number;
  count: number;
  /**
   * CF6a · RC-S (C-RC1, default B20): la columna «Cargos cobrados» de la tabla = lo cobrado de SUS cargos por ausencia en
   * el período, a mano + Mercado Pago (`feeCollectedCents` de su fila de `fees.byPractitioner`; lo cubierto por la seña
   * no es plata nueva y queda solo en el Excel). Es un DESGLOSE de `bySource` (ya está adentro de `grossCents`): no se
   * suma. El loader lo carga siempre (0 sin cargos); requerido desde INT-W2 (en W2 fue opcional por los fixtures).
   */
  feesCollectedCents: number;
};

export type ReportMoneyBlock = {
  scope: "tenant" | "own";
  lines: Record<ReportMoneyLine, number>;
  /** Total cobrado (Σ líneas) contra el período anterior. */
  total: ReportComparison;
  methods: MethodTotal[];
  /** `tenant`: todos (o el `?pro`); `own`: solo la del Profesional («lo que cobró + su parte del reparto»). */
  byPractitioner: ReportMoneyPractitionerRow[];
  series: ReportSeriesPoint[];
  granularity: ReportSeriesGranularity;
  /**
   * BC3 · Reportes+ (C-REP+ (a)): la plata de los cargos por ausencia del período, como DESGLOSE (ya está adentro de
   * las líneas: a mano en «Cobrado en el consultorio», MP en «Pagos online»; lo cubierto por la seña ya contó como seña).
   * Obligatorio desde el integrador W3 (REP+S lo carga siempre).
   */
  fees: ReportFeeMoney;
};

// (b) Turnos y ausentismo ─────────────────────────────────────────────────────

/** Conteos por resultado (espeja `bookingOutcome`; `cancelled` aparte, sin reservas `pub:` impagas nunca cobradas). */
export type ReportOutcomeCounts = { done: number; missed: number; upcoming: number; cancelled: number };
export type ReportOutcome = keyof ReportOutcomeCounts;

/** Lunes a domingo (0 = domingo, convención `toARDow`, va al final). */
export const REPORT_WEEKDAY_ORDER: readonly Dow[] = [1, 2, 3, 4, 5, 6, 0];
export const REPORT_WEEKDAY_LABELS: Record<Dow, string> = {
  0: "Domingo",
  1: "Lunes",
  2: "Martes",
  3: "Miércoles",
  4: "Jueves",
  5: "Viernes",
  6: "Sábado",
};

export type ReportWeekdayRow = {
  dow: Dow;
  counts: ReportOutcomeCounts;
  /** Ocupación (minutos con turno / minutos de franja, `agenda-month-load`); null = sin franjas ese día. */
  occupancyPct: number | null;
};

export type ReportBookingsPractitionerRow = {
  practitionerId: string;
  practitionerName: string;
  counts: ReportOutcomeCounts;
  absencePct: number | null;
  occupancyPct: number | null;
  /** BC3 · Reportes+ (C-REP+ (b)): tardías del período de este profesional (0 si no hubo). */
  lateCancels: ReportLateCancelCounts;
  /** BC3 · Reportes+: conteos de cargos del período (fila = `BookingFee.practitionerId`; 0 si no hubo). */
  fees: ReportFeeCounts;
};

export type ReportAbsenceRankingRow = {
  patientId: string;
  /** `shortPatientName` (C-REP3). */
  patientShortName: string;
  missed: number;
  /** Realizados + ausentes del período (la base del %). */
  attended: number;
};

export type ReportBookingsBlock = {
  totals: ReportOutcomeCounts;
  previousTotals: ReportOutcomeCounts;
  absencePct: number | null;
  previousAbsencePct: number | null;
  occupancyPct: number | null;
  byWeekday: ReportWeekdayRow[];
  /** Solo vista de equipo; `[]` en `clinic` (sin filas de colegas). */
  byPractitioner: ReportBookingsPractitionerRow[];
  /** `clinic`: el detalle del Profesional; null en equipo. */
  mine: ReportBookingsPractitionerRow | null;
  /** Top 20 con ≥ 2 ausencias; `[]` si `patientLists` es none. */
  absenceRanking: ReportAbsenceRankingRow[];
  series: ReportSeriesPoint[];
  granularity: ReportSeriesGranularity;
  /**
   * BC3 · Reportes+ (C-REP+ (b)): cancelaciones tardías + la leyenda «Se registran desde». Opcional SOLO porque el
   * bloque vacío por alcance (`operations = none`) no las trae; con operaciones siempre vienen.
   */
  lateCancels?: ReportLateCancels;
  /** BC3 · Reportes+: cargos generados / cobrados / perdonados del período, solo conteos (ausente solo con `operations = none`). */
  fees?: ReportFeeCounts;
};

// (c) Pacientes ───────────────────────────────────────────────────────────────

export type ReportReactivateRow = {
  patientId: string;
  patientShortName: string;
  /** El único lugar con teléfono (C-REP3). */
  phone: string;
  lastVisitKey: DayKey;
};

export type ReportCoverageRow = {
  /** null = particular (sin cobertura vigente). */
  insurerId: string | null;
  insurerName: string;
  count: number;
};

export type ReportPatientsBlock = {
  /** Nuevos por mes según C-IMP9 (sin importados ni archivados). */
  newByMonth: ReportSeriesPoint[];
  newTotal: ReportComparison;
  /** Con al menos un turno realizado en el período. */
  active: number;
  reactivateCount: number;
  /** D-REP-1: atendidos en los últimos 6 meses, sin turno futuro, con teléfono. `[]` si `patientLists` es none. */
  reactivate: ReportReactivateRow[];
  byCoverage: ReportCoverageRow[];
};

// (d) Por cobrar y obras sociales ─────────────────────────────────────────────

export const REPORT_AGING_BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
export type ReportAgingBucket = (typeof REPORT_AGING_BUCKETS)[number];
export const REPORT_AGING_LABELS: Record<ReportAgingBucket, string> = {
  "0-30": "Hasta 30 días",
  "31-60": "31 a 60 días",
  "61-90": "61 a 90 días",
  "90+": "Más de 90 días",
};
/** Copagos pendientes: como mucho 12 meses para atrás (diseño (d)). */
export const REPORT_AGING_MAX_DAYS = 365;

export type ReportAgingRow = { bucket: ReportAgingBucket; count: number; cents: number | null };

export type ReportInsurerPendingRow = {
  insurerId: string;
  insurerName: string;
  monthKey: string;
  sessions: number;
  /**
   * sesiones × `fixedFeeCents` (+ `copagoInsurerCents` desde 4B, `insurerPendingCents`); null sin montos o sin arancel
   * cargado.
   */
  cents: number | null;
  /** BC3 · 4B (C-4B/P4): Σ del copago que tomó la OS, ya incluido en `cents`; null sin montos. */
  copagoInsurerCents: number | null;
};

export type ReportReceivablesBlock = {
  /** false = Secretaria / soporte: todos los `cents` vienen null. */
  amounts: boolean;
  copagos: ReportAgingRow[];
  copagosTotal: { count: number; cents: number | null };
  insurer: ReportInsurerPendingRow[];
  insurerTotal: { sessions: number; cents: number | null };
  /** BC3 · Reportes+ (C-REP+ (d)): cargos por ausencia pendientes por antigüedad (siempre viene). */
  fees: ReportFeePending;
};

// ─── BC3 · Reportes+ (C-REP+, ADR-048): tardías y cargos por ausencia ────────
// Puro y client-safe como todo el archivo. Las constantes de texto van sueltas (no en un objeto) para que la barra de
// filtros no las arrastre al bundle si no las usa (`/reportes` ≤ 141 kB).

/** Fuentes de cierre que NO son una cancelación (C-REP+ (b)): candado/bloqueo, plan, archivo y reserva vencida. */
// INT-W1: `satisfies` ata los literales a `CancelSource` de AUS-K (`SYSTEM_CANCEL_SOURCES` / `FEE_CAPABLE_CANCEL_SOURCES`).
export const REPORT_LATE_CANCEL_EXCLUDED_SOURCES = ["BLOCK", "PLAN", "ARCHIVE", "HOLD_LAPSED"] as const satisfies readonly CancelSource[];
/** Fuentes del paciente (portal y link de gestión). Las demás que cuentan (STAFF, UNKNOWN) son del consultorio (D-AUS-21). */
export const REPORT_PATIENT_CANCEL_SOURCES = ["PATIENT_PORTAL", "PATIENT_LINK"] as const satisfies readonly CancelSource[];

/** Tardías: total y quién canceló (`byPatient + byClinic = total`). */
export type ReportLateCancelCounts = { total: number; byPatient: number; byClinic: number };

/**
 * Desde cuándo hay rastro de cierre (M33 no tiene backfill: «las tardías se cuentan desde el deploy»):
 *   - `full`: el período empieza el día del primer rastro o después: los números son completos;
 *   - `partial`: el período empieza antes: la UI muestra la leyenda «Se registran desde <fecha>»;
 *   - `none`: el período termina antes del primer rastro: la UI muestra «—» y la leyenda, nunca un «0» que mentiría.
 */
export type ReportLateCancelCoverage = "full" | "partial" | "none";

export type ReportLateCancels = {
  current: ReportLateCancelCounts;
  previous: ReportLateCancelCounts;
  /** Día AR del primer `cancelledAt` del consultorio; hoy si todavía no hay ninguno (D-AUS-20). */
  sinceKey: DayKey;
  coverage: ReportLateCancelCoverage;
  previousCoverage: ReportLateCancelCoverage;
};

export const REPORT_LATE_CANCELS_LABEL = "Cancelaciones tardías";

/** Eventos de un cargo en el período (C-REP+): generado (`createdAt`), cobrado (`paidAt`, hoy PAID), perdonado (`waivedAt`). */
export const REPORT_FEE_EVENTS = ["generated", "paid", "waived"] as const;
export type ReportFeeEvent = (typeof REPORT_FEE_EVENTS)[number];
export type ReportFeeCounts = Record<ReportFeeEvent, number>;
export const REPORT_FEE_EVENT_LABELS: Record<ReportFeeEvent, string> = {
  generated: "Cargos generados",
  paid: "Cargos cobrados",
  waived: "Cargos perdonados",
};

export type ReportFeeMoneyEntry = { count: number; cents: number };

/** Las cinco cifras de los cargos del período (conteo y centavos cada una). */
export const REPORT_FEE_MONEY_KEYS = ["generated", "collectedManual", "collectedOnline", "collectedDeposit", "waived"] as const;
export type ReportFeeMoneyKey = (typeof REPORT_FEE_MONEY_KEYS)[number];
export type ReportFeeMoneyEntries = Record<ReportFeeMoneyKey, ReportFeeMoneyEntry>;

/**
 * CF6a · RC-S (C-RC1): una fila del desglose de (a) por profesional. Fila = `BookingFee.practitionerId` (la instantánea
 * del cargo, C-AUS5); lo cobrado por Mercado Pago va a la fila de Caja del cobro (`onlineChargeRowSql`).
 */
export type ReportFeeMoneyPractitionerRow = ReportFeeMoneyEntries & {
  practitionerId: string;
  practitionerName: string;
};

/**
 * (a) Cargos del período en plata. `collectedManual` y `collectedOnline` son plata nueva (ya adentro de las líneas de
 * Caja); `collectedDeposit` es lo que se descontó de lo pagado de antemano (0 plata nueva, C-AUS5).
 *
 * CF6a · RC-S (C-RC1): las cinco cifras de arriba son Σ `byPractitioner` POR CONSTRUCCIÓN (`feeMoneyFromJson` /
 * `projectFeeMoney` las suman de las filas; nunca vienen de otra suma). `byPractitioner` ya viene proyectado al alcance
 * (C-RC3: el Profesional, solo su fila; con `?pro`, esa fila). El loader lo trae siempre; requerido desde INT-W2 (en W2
 * fue opcional por los fixtures de los render tests de REP-U/REP+U).
 */
export type ReportFeeMoney = ReportFeeMoneyEntries & {
  byPractitioner: ReportFeeMoneyPractitionerRow[];
};
export const REPORT_FEE_COLLECTED_LABELS = {
  collectedManual: "A mano",
  collectedOnline: "Por Mercado Pago",
  collectedDeposit: "Con la seña",
} as const;

/** (d) Cargos pendientes por antigüedad (los 4 tramos de los copagos); `cents` null = sin montos (Secretaria, soporte). */
export type ReportFeePending = {
  rows: ReportAgingRow[];
  total: { count: number; cents: number | null };
};
export const REPORT_FEE_PENDING_LABEL = "Cargos por ausencia pendientes";

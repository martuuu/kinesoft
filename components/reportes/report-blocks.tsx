import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClassName } from "@/components/ui/button";
import { IconArrowUp } from "@/components/ui/icons";
import { Skel } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { formatARS } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, PAYMENT_METHOD_UNKNOWN } from "@/lib/payment-method";
import { sharesOf, sumBy } from "@/lib/reports/report-logic";
import {
  REPORT_AGING_LABELS,
  REPORT_BLOCK_TITLES,
  REPORT_FEE_COLLECTED_LABELS,
  REPORT_FEE_PENDING_LABEL,
  REPORT_LATE_CANCELS_LABEL,
  REPORT_MONEY_LINES,
  REPORT_MONEY_ARCHIVED_NOTE,
  REPORT_MONEY_LINE_LABELS,
  REPORT_WEEKDAY_LABELS,
  type ReportBlock,
  type ReportBookingsBlock,
  type ReportBookingsPractitionerRow,
  type ReportFeeMoney,
  type ReportFeePending,
  type ReportLateCancelCoverage,
  type ReportMoneyBlock,
  type ReportPatientsBlock,
  type ReportReceivablesBlock,
  type ReportSeriesGranularity,
  type ReportSeriesPoint,
} from "@/lib/reports/report-types";
import {
  REPORTS_COPY,
  REPORTS_PLUS_COPY,
  barHeights,
  deltaView,
  feeCountsSentence,
  feesLabel,
  lateCancelsLabel,
  lateCancelsView,
  formatCount,
  formatDayKey,
  formatMonthKey,
  formatPct,
  seriesFullLabel,
  seriesTick,
  seriesTickEvery,
  topWithRest,
  type DeltaView,
} from "./report-view-logic";
import styles from "./reportes.module.css";

/**
 * BC1 · REP-U · las vistas de los cuatro bloques de `/reportes` (diseño `bc-design-rep.md` §Página, decisión 11).
 *
 * Server-safe y PURAS: reciben el DTO ya proyectado por el loader (`lib/reports/*-internal.ts` + `projectRowsForScope`)
 * y solo deciden cómo mostrarlo. No filtran plata ni filas: si un dato no tiene que verse, no llega (C-REP1). Sí
 * respetan las dos señales del DTO: `cents: null` = este rol no ve montos (se muestra el conteo, nunca «$ 0») y
 * `byPractitioner: []` / `mine` en la vista del Profesional (sin filas de colegas).
 *
 * Gráficos con divs (precedente `components/dashboard/sessions-chart.tsx`), sin librerías: la entrada es CSS y con
 * `prefers-reduced-motion` el estado final se ve completo. Cada barra lleva su `aria-label` con fecha y valor.
 *
 * No importan `lib/reports/*-internal` (guard `[REP-X-G]`): todo `components/**` cuenta como posible cliente.
 */

export type HeadingLevel = 2 | 3;
type BlockCtx = { level: HeadingLevel; vs: string };

const TITLE_TAG = { 2: "h2", 3: "h3" } as const;
const SUB_TAG = { 2: "h3", 3: "h4" } as const;

// ─── Piezas comunes ──────────────────────────────────────────────────────────

export function BlockShell({
  block,
  level,
  title,
  hint,
  children,
}: {
  block: ReportBlock;
  level: HeadingLevel;
  title?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  const T = TITLE_TAG[level];
  const id = `rep-${block}`;
  return (
    <section className={styles.block} aria-labelledby={id} data-block={block}>
      <header className={styles.blockHead}>
        <T id={id} className={styles.blockTitle}>
          {title ?? REPORT_BLOCK_TITLES[block]}
        </T>
        {hint ? <p className={styles.blockHint}>{hint}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** Un bloque que no se pudo calcular (`{ ok: false }`): el resto del reporte sigue (C-REP7). */
export function BlockFailed({
  block,
  level,
  reason,
  retryHref,
}: {
  block: ReportBlock;
  level: HeadingLevel;
  reason: "timeout" | "error";
  retryHref: string;
}) {
  return (
    <BlockShell block={block} level={level}>
      <div className={styles.failed} role="alert">
        <p>
          <strong>No pudimos armar «{REPORT_BLOCK_TITLES[block]}».</strong> {REPORTS_COPY.failed[reason]}
        </p>
        {/* `<a>` y no `<Link>`: la caché del router del cliente podría devolver el mismo bloque roto sin volver al server. */}
        <a href={retryHref} className={buttonClassName({ variant: "ghost", size: "sm" })}>
          {REPORTS_COPY.retry}
        </a>
      </div>
    </BlockShell>
  );
}

/** Esqueleto de un bloque mientras su `<Suspense>` espera: con el título real, así no salta el layout. */
export function BlockSkeleton({ block, level }: { block: ReportBlock; level: HeadingLevel }) {
  const T = TITLE_TAG[level];
  return (
    <section className={styles.block} aria-busy="true" data-block={block} data-skeleton="">
      <header className={styles.blockHead}>
        <T className={styles.blockTitle}>{REPORT_BLOCK_TITLES[block]}</T>
        <span className="k-sr-only" role="status">
          Cargando {REPORT_BLOCK_TITLES[block].toLowerCase()}…
        </span>
      </header>
      <div className={styles.tiles} aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className={styles.tile}>
            <Skel w="60%" h={12} />
            <Skel w="80%" h={24} />
          </div>
        ))}
      </div>
      <Skel h={120} r={10} />
    </section>
  );
}

export function Delta({ view, vs }: { view: DeltaView | null; vs: string }) {
  if (!view) return null;
  return (
    <span className={styles.delta} data-tone={view.tone} data-dir={view.dir}>
      <span className={styles.deltaValue} aria-hidden="true">
        {view.dir === "up" ? <IconArrowUp size={12} /> : null}
        {view.dir === "down" ? <IconArrowUp size={12} className={styles.arrowDown} /> : null}
        {view.text}
      </span>
      <span className={styles.deltaVs} aria-hidden="true">
        {vs}
      </span>
      <span className="k-sr-only">{view.srText}</span>
    </span>
  );
}

function Tile({
  label,
  value,
  hint,
  delta,
  vs,
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  /** Sin comparación (`null`: nada que comparar) no se pinta ni el `<dd>`. */
  delta?: DeltaView | null;
  vs?: string;
}) {
  return (
    <div className={styles.tile}>
      <dt className={styles.tileLabel}>{label}</dt>
      <dd className={styles.tileValue}>{value}</dd>
      {delta && vs ? (
        <dd>
          <Delta view={delta} vs={vs} />
        </dd>
      ) : null}
      {hint ? <dd className={styles.tileHint}>{hint}</dd> : null}
    </div>
  );
}

function Sub({ level, title, hint, children }: { level: HeadingLevel; title: string; hint?: ReactNode; children: ReactNode }) {
  const S = SUB_TAG[level];
  return (
    <div className={styles.sub}>
      <S className={styles.subTitle}>{title}</S>
      {children}
      {hint ? <p className={styles.subHint}>{hint}</p> : null}
    </div>
  );
}

/** Serie del período en columnas (por día hasta 62 días, si no por mes: `seriesGranularity`). */
export function SeriesBars({
  points,
  granularity,
  format,
  caption,
  variant,
}: {
  points: readonly ReportSeriesPoint[];
  granularity: ReportSeriesGranularity;
  format: (v: number) => string;
  caption: string;
  variant?: "lime";
}) {
  const heights = barHeights(points.map((p) => p.value));
  const every = seriesTickEvery(points.length);
  return (
    <figure className={styles.chart}>
      <figcaption className="k-sr-only">{caption}</figcaption>
      <div className={styles.bars}>
        {points.map((p, i) => (
          <div key={p.key} className={styles.barCol}>
            {heights[i] > 0 ? (
              <div
                className={styles.bar}
                data-variant={variant}
                role="img"
                aria-label={`${seriesFullLabel(p.key, granularity)}: ${format(p.value)}`}
                // ZB-12: el valor solo estaba en el `aria-label`; con el mouse se lee igual.
                title={`${seriesFullLabel(p.key, granularity)}: ${format(p.value)}`}
                style={{ height: `${heights[i]}%`, animationDelay: `${Math.min(i * 12, 360)}ms` }}
              />
            ) : null}
          </div>
        ))}
      </div>
      <div className={styles.ticks} aria-hidden="true">
        {points.map((p, i) => (
          <span key={p.key} className={styles.tick}>
            {i % every === 0 ? seriesTick(p.key, granularity) : ""}
          </span>
        ))}
      </div>
    </figure>
  );
}

type HBarRow = { key: string; name: ReactNode; value: string; meta?: string; share: number };

function HBars({ rows, variant, label }: { rows: readonly HBarRow[]; variant?: "warn"; label: string }) {
  return (
    <ul className={styles.hbars} aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} className={styles.hbar}>
          <span className={styles.hbarName}>{r.name}</span>
          <span className={styles.hbarValue}>
            {r.value}
            {r.meta ? <span className={styles.hbarMeta}>{r.meta}</span> : null}
          </span>
          <span className={styles.hbarTrack} aria-hidden="true">
            <span className={styles.hbarFill} data-variant={variant} style={{ width: `${r.share}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const seriesUnit = (g: ReportSeriesGranularity) => (g === "day" ? "Por día" : "Por mes");
const turnos = (n: number) => (n === 1 ? "1 turno" : `${formatCount(n)} turnos`);
const cobros = (n: number) => (n === 1 ? "1 cobro" : `${formatCount(n)} cobros`);
const methodLabel = (m: ReportMoneyBlock["methods"][number]["method"]) =>
  m === "UNKNOWN" ? PAYMENT_METHOD_UNKNOWN : PAYMENT_METHOD_LABEL[m];

// ─── (a) Ingresos y caja ─────────────────────────────────────────────────────

const LINE_CLASS = [styles.c0, styles.c1, styles.c2, styles.c3];

export function MoneyBlockView({ data, level, vs }: { data: ReportMoneyBlock } & BlockCtx) {
  const own = data.scope === "own";
  const total = data.total.current;
  const values = REPORT_MONEY_LINES.map((l) => data.lines[l]);
  const shares = sharesOf(values);
  const mine = own ? (data.byPractitioner[0] ?? null) : null;
  return (
    <BlockShell
      block="money"
      level={level}
      hint={own ? `Lo que cobraste vos, con tu parte del reparto. ${REPORT_MONEY_ARCHIVED_NOTE}` : REPORT_MONEY_ARCHIVED_NOTE}
    >
      <div className={styles.hero}>
        <p className={styles.heroLabel}>{own ? "Lo que cobraste" : "Total cobrado"}</p>
        <span className={styles.heroValue}>{formatARS(total)}</span>
        <Delta view={deltaView(total, data.total.previous, { kind: "count", better: "up", vs })} vs={vs} />
      </div>

      {total === 0 ? (
        <p className={styles.empty} role="status">
          No hay cobros registrados en este período.
        </p>
      ) : (
        <>
          <div className={styles.sub}>
            <div className={styles.stack} aria-hidden="true">
              {REPORT_MONEY_LINES.map((l, i) =>
                shares[i] > 0 ? (
                  <span key={l} className={cn(styles.stackPart, LINE_CLASS[i])} style={{ width: `${shares[i]}%` }} />
                ) : null
              )}
            </div>
            <ul className={styles.legend} aria-label="Cobrado por origen">
              {REPORT_MONEY_LINES.map((l, i) => (
                <li key={l} className={styles.legendRow}>
                  <span className={cn(styles.swatch, LINE_CLASS[i])} aria-hidden="true" />
                  <span>{REPORT_MONEY_LINE_LABELS[l]}</span>
                  <span className={styles.legendValue}>
                    {formatARS(values[i])}
                    <span className={styles.legendPct}>{shares[i]}%</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className={styles.split}>
            <Sub level={level} title={`Cobrado · ${seriesUnit(data.granularity).toLowerCase()}`}>
              <SeriesBars
                points={data.series}
                granularity={data.granularity}
                format={(v) => formatARS(v)}
                caption={`Cobrado ${seriesUnit(data.granularity).toLowerCase()}`}
              />
            </Sub>
            <Sub level={level} title="Por medio de pago" hint="Las obras sociales no tienen medio de pago: no suman acá.">
              {data.methods.length === 0 ? (
                <p className={styles.subHint}>Sin cobros con medio de pago en el período.</p>
              ) : (
                <ul className={styles.legend}>
                  {data.methods.map((m) => (
                    <li key={m.method} className={cn(styles.legendRow, styles.legendRowPlain)}>
                      <span>
                        {methodLabel(m.method)} <span className={styles.legendPct}>{cobros(m.count)}</span>
                      </span>
                      <span className={styles.legendValue}>{formatARS(m.cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Sub>
          </div>
        </>
      )}

      {data.fees ? <FeeMoneySub fees={data.fees} level={level} /> : null}

      {own && mine && (mine.givenCents > 0 || mine.receivedCents > 0) ? (
        <Sub level={level} title="Reparto">
          <dl className={styles.tiles}>
            <Tile label="Cobraste" value={formatARS(mine.grossCents)} />
            <Tile label="Destinás" value={formatARS(mine.givenCents)} />
            <Tile label="Recibís" value={formatARS(mine.receivedCents)} />
            <Tile label="Te queda" value={formatARS(mine.netCents)} />
          </dl>
        </Sub>
      ) : null}

      {!own && data.byPractitioner.length > 0 ? <MoneyTable rows={data.byPractitioner} level={level} /> : null}
    </BlockShell>
  );
}

/**
 * BC3 · REP+U (C-REP+ (a)): los cargos por ausencia del período en plata, como DESGLOSE. Lo cobrado ya está adentro de las
 * líneas (a mano y Mercado Pago) y lo descontado de la seña ya contó como seña: no se suma a ningún total. Solo llega a
 * quien ve plata (el bloque (a) no existe para la Secretaria, C-REP1) y, para el Profesional, ya viene con lo suyo.
 */
function FeeMoneySub({ fees, level }: { fees: ReportFeeMoney; level: HeadingLevel }) {
  const collected = [fees.collectedManual, fees.collectedOnline, fees.collectedDeposit];
  const collectedCents = sumBy(collected, (e) => e.cents);
  const collectedCount = sumBy(collected, (e) => e.count);
  if (fees.generated.count + collectedCount + fees.waived.count === 0) return null;
  const parts = (["collectedManual", "collectedOnline", "collectedDeposit"] as const).filter((k) => fees[k].count > 0);
  return (
    <Sub level={level} title={REPORTS_PLUS_COPY.feesTitle} hint={REPORTS_PLUS_COPY.feesMoneyHint}>
      <dl className={styles.tiles}>
        <Tile label="Generados" value={formatARS(fees.generated.cents)} hint={feesLabel(fees.generated.count)} />
        <Tile
          label="Cobrados"
          value={formatARS(collectedCents)}
          hint={
            collectedCount > 0
              ? parts.map((k) => `${REPORT_FEE_COLLECTED_LABELS[k]} ${formatARS(fees[k].cents)}`).join(" · ")
              : feesLabel(0)
          }
        />
        <Tile label="Perdonados" value={formatARS(fees.waived.cents)} hint={feesLabel(fees.waived.count)} />
      </dl>
    </Sub>
  );
}

const MONEY_TABLE_HINT = "Destina y recibe salen del reparto configurado en Caja.";
const MONEY_TABLE_FEES_LABEL = "Cargos cobrados";
// RC-U-D1: sin la aclaración, «Cargos cobrados» se lee como plata aparte y se suma a «Cobrado» dos veces.
const MONEY_TABLE_FEES_HINT = "Los cargos cobrados (a mano y por Mercado Pago) ya están dentro de «Cobrado».";

function MoneyTable({ rows, level }: { rows: ReportMoneyBlock["byPractitioner"]; level: HeadingLevel }) {
  // CF6a · RC-U (default B20): UNA columna «Cargos cobrados» = a mano + Mercado Pago de los cargos de esa fila (el loader
  // ya la trae en `feesCollectedCents`; lo cubierto por la seña y el desglose completo quedan en el Excel). Es desglose de
  // «Cobrado»: no entra a «Neto» ni a otro total. Mismo criterio que (b): sin cargos cobrados, sin columna.
  const showFees = rows.some((r) => r.feesCollectedCents > 0);
  const totals =
    rows.length > 1
      ? {
          gross: sumBy(rows, (r) => r.grossCents),
          given: sumBy(rows, (r) => r.givenCents),
          received: sumBy(rows, (r) => r.receivedCents),
          net: sumBy(rows, (r) => r.netCents),
          count: sumBy(rows, (r) => r.count),
          fees: sumBy(rows, (r) => r.feesCollectedCents),
        }
      : null;
  const cell = (cents: number, label: string, strong = false) => (
    <td className={cn(styles.num, strong && styles.strong)} data-label={label} data-zero={cents === 0 ? "" : undefined}>
      {formatARS(cents)}
    </td>
  );
  return (
    <Sub
      level={level}
      title="Por profesional"
      hint={showFees ? `${MONEY_TABLE_HINT} ${MONEY_TABLE_FEES_HINT}` : MONEY_TABLE_HINT}
    >
      <div className={cn(styles.tableWrap, styles.wrapStack)}>
        <table className={cn(styles.table, styles.stackable)}>
          <caption className="k-sr-only">Cobrado por profesional</caption>
          <thead>
            <tr>
              <th scope="col">Profesional</th>
              <th scope="col" className={styles.num}>Cobrado</th>
              <th scope="col" className={styles.num}>Destina</th>
              <th scope="col" className={styles.num}>Recibe</th>
              <th scope="col" className={styles.num}>Neto</th>
              <th scope="col" className={styles.num}>Cobros</th>
              {showFees ? <th scope="col" className={styles.num}>{MONEY_TABLE_FEES_LABEL}</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.practitionerId}>
                <th scope="row" className={styles.cellName}>{r.practitionerName}</th>
                {cell(r.grossCents, "Cobrado")}
                {cell(r.givenCents, "Destina")}
                {cell(r.receivedCents, "Recibe")}
                {cell(r.netCents, "Neto", true)}
                <td className={styles.num} data-label="Cobros" data-zero={r.count === 0 ? "" : undefined}>
                  {formatCount(r.count)}
                </td>
                {showFees ? cell(r.feesCollectedCents, MONEY_TABLE_FEES_LABEL) : null}
              </tr>
            ))}
          </tbody>
          {totals ? (
            <tfoot>
              <tr className={styles.totalsRow}>
                <th scope="row" className={styles.cellName}>Total</th>
                {cell(totals.gross, "Cobrado")}
                {cell(totals.given, "Destina")}
                {cell(totals.received, "Recibe")}
                {cell(totals.net, "Neto", true)}
                <td className={styles.num} data-label="Cobros">{formatCount(totals.count)}</td>
                {showFees ? cell(totals.fees, MONEY_TABLE_FEES_LABEL) : null}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </Sub>
  );
}

// ─── (b) Turnos y ausentismo ─────────────────────────────────────────────────

export function BookingsBlockView({
  data,
  level,
  vs,
  clinic,
}: { data: ReportBookingsBlock; clinic: boolean } & BlockCtx) {
  const t = data.totals;
  const p = data.previousTotals;
  const any = t.done + t.missed + t.upcoming + t.cancelled > 0;
  const lateView = data.lateCancels ? lateCancelsView(data.lateCancels, vs) : null;
  // C-REP+: el Profesional ve SOLO sus cargos (los de `mine`), nunca los del consultorio; el equipo, los del bloque.
  const feeSentence = clinic ? null : data.fees ? feeCountsSentence(data.fees) : null;
  const mineExtra = data.mine ? mineReportPlusSentence(data.mine, data.lateCancels?.coverage ?? null) : null;
  return (
    <BlockShell block="bookings" level={level} hint={clinic ? "Todo el consultorio." : undefined}>
      <dl className={styles.tiles}>
        <Tile
          label="Realizados"
          value={formatCount(t.done)}
          delta={deltaView(t.done, p.done, { kind: "count", better: "up", vs })}
          vs={vs}
        />
        <Tile
          label="Ausentes"
          value={formatCount(t.missed)}
          delta={deltaView(t.missed, p.missed, { kind: "count", better: "down", vs })}
          vs={vs}
        />
        <Tile
          label="Ausentismo"
          value={formatPct(data.absencePct)}
          hint="Ausentes sobre realizados + ausentes."
          delta={deltaView(data.absencePct, data.previousAbsencePct, { kind: "points", better: "down", vs })}
          vs={vs}
        />
        <Tile
          label="Ocupación"
          value={formatPct(data.occupancyPct)}
          hint={data.occupancyPct == null ? "Sin horarios de atención cargados." : "Tiempo con turnos sobre el horario de atención."}
        />
        <Tile label="Cancelados" value={formatCount(t.cancelled)} />
        {lateView ? (
          <Tile
            label={REPORT_LATE_CANCELS_LABEL}
            value={lateView.value}
            hint={[lateView.split, lateView.since].filter(Boolean).join(". ") || REPORTS_PLUS_COPY.lateHint}
            delta={lateView.delta}
            vs={vs}
          />
        ) : null}
        {t.upcoming > 0 ? <Tile label="Por venir" value={formatCount(t.upcoming)} /> : null}
      </dl>

      {data.mine ? (
        <Sub level={level} title="Tus turnos">
          <p className={styles.mine}>
            {mineSentence(data.mine)}
          </p>
          {mineExtra ? <p className={styles.mine}>{mineExtra}</p> : null}
        </Sub>
      ) : null}

      {feeSentence ? (
        <Sub level={level} title={REPORTS_PLUS_COPY.feesTitle} hint={REPORTS_PLUS_COPY.feesCountsHint}>
          <p className={styles.mine}>{feeSentence}</p>
        </Sub>
      ) : null}

      {!any ? (
        <p className={styles.empty} role="status">
          No hay turnos en este período.
        </p>
      ) : (
        <div className={styles.split}>
          <Sub level={level} title={`Realizados · ${seriesUnit(data.granularity).toLowerCase()}`}>
            <SeriesBars
              points={data.series}
              granularity={data.granularity}
              format={(v) => `${formatCount(v)} realizados`}
              caption={`Turnos realizados ${seriesUnit(data.granularity).toLowerCase()}`}
            />
          </Sub>
          {data.byWeekday.length > 0 ? <WeekdayTable rows={data.byWeekday} level={level} /> : null}
        </div>
      )}

      {data.byPractitioner.length > 0 ? (
        <BookingsByPractitioner rows={data.byPractitioner} level={level} lateCoverage={data.lateCancels?.coverage ?? null} />
      ) : null}

      {data.absenceRanking.length > 0 ? (
        <Sub
          level={level}
          title={clinic ? "Tus pacientes con más ausencias" : "Pacientes con más ausencias"}
          hint="Con 2 ausencias o más en el período."
        >
          <ul className={styles.people}>
            {data.absenceRanking.map((r) => (
              <li key={r.patientId} className={styles.person}>
                <Link href={`/pacientes/${r.patientId}`} className={styles.personName}>
                  {r.patientShortName}
                </Link>
                <span className={styles.personSide}>
                  {formatCount(r.missed)} ausencias <span className={styles.personMeta}>de {turnos(r.attended)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Sub>
      ) : null}
    </BlockShell>
  );
}

/** «12 realizados · 2 ausentes · 14% de ausentismo · 63% de ocupación». Puro (lo testea `[REP-U3]`). */
export function mineSentence(r: Pick<ReportBookingsPractitionerRow, "counts" | "absencePct" | "occupancyPct">): string {
  const parts = [`${formatCount(r.counts.done)} realizados`, `${formatCount(r.counts.missed)} ausentes`];
  if (r.absencePct != null) parts.push(`${r.absencePct}% de ausentismo`);
  if (r.occupancyPct != null) parts.push(`${r.occupancyPct}% de ocupación`);
  return parts.join(" · ");
}

/**
 * BC3 · REP+U: la segunda línea de «Tus turnos» del Profesional: sus tardías (si hay rastro en el período) y SUS cargos
 * («4 cancelaciones tardías · Cargos: 2 generados · 1 cobrado»). null si no hay nada que decir.
 */
export function mineReportPlusSentence(
  r: Pick<ReportBookingsPractitionerRow, "lateCancels" | "fees">,
  coverage: ReportLateCancelCoverage | null
): string | null {
  const parts: string[] = [];
  if (r.lateCancels && coverage && coverage !== "none") parts.push(lateCancelsLabel(r.lateCancels.total));
  const fees = r.fees ? feeCountsSentence(r.fees) : null;
  if (fees) parts.push(`Cargos por ausencia: ${fees}`);
  return parts.length ? parts.join(" · ") : null;
}

function WeekdayTable({ rows, level }: { rows: ReportBookingsBlock["byWeekday"]; level: HeadingLevel }) {
  return (
    <Sub level={level} title="Por día de la semana">
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="k-sr-only">Turnos por día de la semana</caption>
          <thead>
            <tr>
              <th scope="col">Día</th>
              <th scope="col" className={styles.num}>Realizados</th>
              <th scope="col" className={styles.num}>Ausentes</th>
              <th scope="col" className={styles.num}>Ocupación</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.dow}>
                <th scope="row" className={styles.cellName}>{REPORT_WEEKDAY_LABELS[r.dow]}</th>
                <td className={styles.num} data-label="Realizados" data-zero={r.counts.done === 0 ? "" : undefined}>
                  {formatCount(r.counts.done)}
                </td>
                <td className={styles.num} data-label="Ausentes" data-zero={r.counts.missed === 0 ? "" : undefined}>
                  {formatCount(r.counts.missed)}
                </td>
                <td className={styles.num} data-label="Ocupación">
                  {r.occupancyPct != null ? (
                    <span className={styles.inlineBar} aria-hidden="true">
                      <span style={{ width: `${Math.min(100, r.occupancyPct)}%` }} />
                    </span>
                  ) : null}
                  {formatPct(r.occupancyPct)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Sub>
  );
}

function BookingsByPractitioner({
  rows,
  level,
  lateCoverage,
}: {
  rows: ReportBookingsBlock["byPractitioner"];
  level: HeadingLevel;
  /** null = DTO sin tardías: sin columna. `none` = sin rastro en el período: «—». */
  lateCoverage: ReportLateCancelCoverage | null;
}) {
  // CF6a · RC-U (C-RC2): los cargos de cada profesional en CONTEOS («3 generados · 2 cobrados»), nunca montos: esta tabla
  // también la ve la Secretaria (C-RC3) y el DTO de (b) no trae centavos. La columna solo existe si alguien tuvo cargos
  // (un consultorio sin multa no ve una columna vacía); la fila sin cargos queda con la celda vacía, no «0 generados».
  const fees = rows.map((r) => feeCountsSentence(r.fees));
  const showFees = fees.some((s) => s != null);
  return (
    <Sub level={level} title="Por profesional">
      <div className={cn(styles.tableWrap, styles.wrapStack)}>
        <table className={cn(styles.table, styles.stackable)}>
          <caption className="k-sr-only">Turnos por profesional</caption>
          <thead>
            <tr>
              <th scope="col">Profesional</th>
              <th scope="col" className={styles.num}>Realizados</th>
              <th scope="col" className={styles.num}>Ausentes</th>
              <th scope="col" className={styles.num}>Ausentismo</th>
              <th scope="col" className={styles.num}>Ocupación</th>
              <th scope="col" className={styles.num}>Cancelados</th>
              {lateCoverage ? <th scope="col" className={styles.num}>Tardías</th> : null}
              {showFees ? <th scope="col" className={styles.num}>Cargos</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.practitionerId}>
                <th scope="row" className={styles.cellName}>{r.practitionerName}</th>
                <td className={styles.num} data-label="Realizados">{formatCount(r.counts.done)}</td>
                <td className={styles.num} data-label="Ausentes">{formatCount(r.counts.missed)}</td>
                <td className={styles.num} data-label="Ausentismo">{formatPct(r.absencePct)}</td>
                <td className={styles.num} data-label="Ocupación">{formatPct(r.occupancyPct)}</td>
                <td className={styles.num} data-label="Cancelados">{formatCount(r.counts.cancelled)}</td>
                {lateCoverage ? (
                  <td className={styles.num} data-label="Tardías">
                    {lateCoverage === "none" ? "—" : formatCount(r.lateCancels?.total ?? 0)}
                  </td>
                ) : null}
                {showFees ? (
                  // `num` = el rótulo de la tarjeta apilada a 390 px (`.stackable td.num::before`); `numWrap` porque
                  // «3 generados · 2 cobrados · 1 perdonado» con `nowrap` no entra junto al rótulo en un celular (ZB-9 d:
                  // clase y no estilo inline) y, vacía, esconde la celda apilada para que «Cargos» no quede solo (ZB-10).
                  <td className={cn(styles.num, styles.numWrap)} data-label="Cargos">
                    {fees[i] ?? ""}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Sub>
  );
}

// ─── (c) Pacientes ───────────────────────────────────────────────────────────

/** Filas de «para reactivar» que se ven sin abrir «Ver todos» (las demás quedan en un `<details>`, sin JS). */
export const REACTIVATE_VISIBLE = 8;
const COVERAGE_VISIBLE = 8;

export function PatientsBlockView({
  data,
  level,
  vs,
  clinic,
}: { data: ReportPatientsBlock; clinic: boolean } & BlockCtx) {
  const coverageTotal = sumBy(data.byCoverage, (r) => r.count);
  const { top, rest } = topWithRest(data.byCoverage, COVERAGE_VISIBLE);
  const coverageRows: HBarRow[] = top.map((r) => ({
    key: r.insurerId ?? "particular",
    name: r.insurerName,
    value: formatCount(r.count),
    share: coverageTotal ? Math.round((r.count / coverageTotal) * 100) : 0,
  }));
  if (rest.length > 0) {
    const n = sumBy(rest, (r) => r.count);
    coverageRows.push({
      key: "otras",
      name: `Otras (${rest.length})`,
      value: formatCount(n),
      share: coverageTotal ? Math.round((n / coverageTotal) * 100) : 0,
    });
  }
  const visible = data.reactivate.slice(0, REACTIVATE_VISIBLE);
  const hidden = data.reactivate.slice(REACTIVATE_VISIBLE);
  const capped = data.reactivateCount > data.reactivate.length && data.reactivate.length > 0;
  return (
    <BlockShell block="patients" level={level} hint={clinic ? "Todo el consultorio; la lista para reactivar es de tus pacientes." : undefined}>
      <dl className={styles.tiles}>
        <Tile
          label="Nuevos"
          value={formatCount(data.newTotal.current)}
          hint="Sin contar los importados."
          delta={deltaView(data.newTotal.current, data.newTotal.previous, { kind: "count", better: "up", vs })}
          vs={vs}
        />
        <Tile label="Atendidos" value={formatCount(data.active)} hint="Con al menos un turno realizado." />
        <Tile label="Para reactivar" value={formatCount(data.reactivateCount)} hint="Vinieron en los últimos 6 meses y no tienen turno." />
      </dl>

      {data.newByMonth.length > 1 || coverageRows.length > 0 ? (
        <div className={styles.split}>
          {data.newByMonth.length > 1 ? (
            <Sub level={level} title="Nuevos · por mes">
              <SeriesBars
                points={data.newByMonth}
                granularity="month"
                format={(v) => `${formatCount(v)} nuevos`}
                caption="Pacientes nuevos por mes"
                variant="lime"
              />
            </Sub>
          ) : null}
          {coverageRows.length > 0 ? (
            <Sub level={level} title="Atendidos por cobertura">
              <HBars rows={coverageRows} label="Pacientes atendidos por cobertura" />
            </Sub>
          ) : null}
        </div>
      ) : null}

      {data.reactivate.length > 0 ? (
        <Sub
          level={level}
          title={clinic ? "Tus pacientes para reactivar" : "Para reactivar"}
          hint={capped ? `Mostramos ${formatCount(data.reactivate.length)} de ${formatCount(data.reactivateCount)}.` : undefined}
        >
          <ReactivateList rows={visible} />
          {hidden.length > 0 ? (
            <details className={styles.more}>
              <summary>Ver {formatCount(hidden.length)} más</summary>
              <ReactivateList rows={hidden} />
            </details>
          ) : null}
        </Sub>
      ) : null}
    </BlockShell>
  );
}

function ReactivateList({ rows }: { rows: ReportPatientsBlock["reactivate"] }) {
  return (
    <ul className={styles.people}>
      {rows.map((r) => (
        <li key={r.patientId} className={styles.person}>
          <span>
            <Link href={`/pacientes/${r.patientId}`} className={styles.personName}>
              {r.patientShortName}
            </Link>
            <span className={cn(styles.personMeta, styles.block1)}>
              Última visita {formatDayKey(r.lastVisitKey)}
            </span>
          </span>
          {/* C-REP3: el único lugar del reporte con teléfono (para llamar), nunca en la URL. */}
          <a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`} className={styles.phone}>
            {r.phone}
          </a>
        </li>
      ))}
    </ul>
  );
}

// ─── (d) Por cobrar y obras sociales ─────────────────────────────────────────

export function ReceivablesBlockView({ data, level }: { data: ReportReceivablesBlock; level: HeadingLevel }) {
  const amounts = data.amounts;
  const weights = data.copagos.map((r) => (amounts ? (r.cents ?? 0) : r.count));
  const max = Math.max(0, ...weights);
  const agingRows: HBarRow[] = data.copagos.map((r, i) => ({
    key: r.bucket,
    name: REPORT_AGING_LABELS[r.bucket],
    value: amounts && r.cents != null ? formatARS(r.cents) : turnos(r.count),
    meta: amounts && r.cents != null ? turnos(r.count) : undefined,
    share: max ? Math.round((weights[i] / max) * 100) : 0,
  }));
  const hint = amounts ? REPORTS_COPY.receivablesNow : `${REPORTS_COPY.receivablesNow} ${REPORTS_COPY.noAmounts}`;
  // 4B (C-4B/P4): el copago que tomó la OS ya está adentro de `cents`; solo se aclara cuánto es (y solo con montos).
  const insurerCopago = amounts ? sumBy(data.insurer, (r) => r.copagoInsurerCents ?? 0) : 0;
  return (
    <BlockShell block="receivables" level={level} hint={hint}>
      <div className={styles.split}>
        <Sub level={level} title="Copagos pendientes" hint="De los últimos 12 meses, por antigüedad del turno.">
          <div className={styles.hero}>
            <span className={styles.heroValue}>
              {amounts && data.copagosTotal.cents != null ? formatARS(data.copagosTotal.cents) : turnos(data.copagosTotal.count)}
            </span>
            {amounts ? <span className={styles.tileHint}>en {turnos(data.copagosTotal.count)}</span> : null}
          </div>
          {data.copagosTotal.count === 0 ? (
            <p className={styles.empty}>No hay copagos pendientes.</p>
          ) : (
            <HBars rows={agingRows} variant="warn" label="Copagos pendientes por antigüedad" />
          )}
        </Sub>

        <Sub level={level} title="Obras sociales sin liquidar" hint={amounts ? "Sesiones por el arancel cargado de cada obra social." : undefined}>
          <div className={styles.hero}>
            <span className={styles.heroValue}>
              {amounts && data.insurerTotal.cents != null
                ? formatARS(data.insurerTotal.cents)
                : `${formatCount(data.insurerTotal.sessions)} sesiones`}
            </span>
            {amounts ? <span className={styles.tileHint}>en {formatCount(data.insurerTotal.sessions)} sesiones</span> : null}
          </div>
          {insurerCopago > 0 ? <p className={styles.subHint}>{insurerCopagoNote(insurerCopago)}</p> : null}
          {data.insurer.length === 0 ? (
            <p className={styles.empty}>No hay sesiones de obra social sin liquidar.</p>
          ) : (
            // ZB-14 (axe scrollable-region-focusable): a 390 la tabla scrollea y con teclado no se podía recorrer.
            <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Sesiones de obra social sin liquidar">
              <table className={styles.table}>
                <caption className="k-sr-only">Sesiones de obra social sin liquidar</caption>
                <thead>
                  <tr>
                    <th scope="col">Obra social</th>
                    <th scope="col" className={styles.num}>Mes</th>
                    <th scope="col" className={styles.num}>Sesiones</th>
                    {amounts ? <th scope="col" className={styles.num}>A liquidar</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {data.insurer.map((r) => (
                    <tr key={`${r.insurerId}-${r.monthKey}`}>
                      <th scope="row" className={styles.cellName}>{r.insurerName}</th>
                      <td className={styles.num} data-label="Mes">{formatMonthKey(r.monthKey)}</td>
                      <td className={styles.num} data-label="Sesiones">{formatCount(r.sessions)}</td>
                      {amounts ? (
                        <td className={styles.num} data-label="A liquidar" data-zero={r.cents == null ? "" : undefined}>
                          {r.cents == null ? "Sin arancel" : formatARS(r.cents)}
                          {r.cents != null && (r.copagoInsurerCents ?? 0) > 0 ? (
                            <span className={cn(styles.hbarMeta, styles.block1)}>{insurerCopagoNote(r.copagoInsurerCents ?? 0)}</span>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Sub>
      </div>

      {data.fees && data.fees.total.count > 0 ? <FeePendingSub fees={data.fees} amounts={amounts} level={level} /> : null}
    </BlockShell>
  );
}

const insurerCopagoNote = (cents: number) => `Incluye ${formatARS(cents)} de copagos a cargo de la obra social.`;

/** BC3 · REP+U (C-REP+ (d)): cargos por ausencia pendientes, en los mismos 4 tramos que los copagos. */
function FeePendingSub({ fees, amounts, level }: { fees: ReportFeePending; amounts: boolean; level: HeadingLevel }) {
  const withCents = amounts && fees.total.cents != null;
  const weights = fees.rows.map((r) => (withCents ? (r.cents ?? 0) : r.count));
  const max = Math.max(0, ...weights);
  const rows: HBarRow[] = fees.rows
    .filter((r) => r.count > 0)
    .map((r) => ({
      key: r.bucket,
      name: REPORT_AGING_LABELS[r.bucket],
      value: withCents && r.cents != null ? formatARS(r.cents) : feesLabel(r.count),
      meta: withCents && r.cents != null ? feesLabel(r.count) : undefined,
      share: max ? Math.round(((withCents ? (r.cents ?? 0) : r.count) / max) * 100) : 0,
    }));
  return (
    <Sub level={level} title={REPORT_FEE_PENDING_LABEL} hint={REPORTS_PLUS_COPY.feesPendingHint}>
      <div className={styles.hero}>
        <span className={styles.heroValue}>{withCents ? formatARS(fees.total.cents ?? 0) : feesLabel(fees.total.count)}</span>
        {withCents ? <span className={styles.tileHint}>en {feesLabel(fees.total.count)}</span> : null}
      </div>
      <HBars rows={rows} variant="warn" label={`${REPORT_FEE_PENDING_LABEL} por antigüedad`} />
    </Sub>
  );
}

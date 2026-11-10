"use client";

/**
 * CF2 (§29 D-CF2-7, brief A.4) — vista Mes de la agenda: por día, cuántos turnos tienen los profesionales elegidos y
 * el estado del día (bloqueado, en parte, sin atención). Sin candado accionable: el clic en un día lo abre en Día, y
 * ahí está el candado de siempre.
 *
 * CF5-MES (10-nov, D-CF5-MES1..11, cf5-design-mes §3-§4) — dos modos, recordados por usuario en `agendaPrefs.monthMode`:
 *   • «Turnos»: hasta 3 turnos por día («10:30 Martina G.», 2 en densidad compacta) y «+N más». El nombre corto lo arma
 *     el server (`shortPatientName`): el apellido completo nunca llega al cliente. Lo ve quien ve la Semana.
 *   • «Carga»: mapa de calor del % ocupado (minutos ocupados / disponibles), 5 niveles fijos con `--sky-100..500` y el
 *     «62 %» SIEMPRE escrito (el color nunca es el único canal); columna por semana ISO y total del mes.
 * La celda sigue siendo UN botón hacia el Día (un tab stop por día, roving tabindex con flechas); lo visual va
 * `aria-hidden` y el aria-label lo dice entero. En mobile (<768) tocar un día lo ELIGE y el detalle va en el panel de
 * abajo (`month-day-panel.tsx`); un turno de ese panel abre el Día con su drawer (`onPickDay(k, { open })`).
 *
 * Datos: `getAgendaMonthSummary` con `include` = el modo activo. La base (conteos y candados) viaja siempre, así base y
 * extra salen de la misma foto. Cache en el cliente (§3): `initial` del loader + hasta 3 respuestas, atadas a la
 * identidad de `initial` (un `router.refresh()` del padre trae uno nuevo y lo pedido acá se descarta solo, el patrón de
 * `live` en `agenda-client`); `pickMonthData` elige qué pintar. Cambiar de modo pide una vez y volver es instantáneo;
 * pasar el mouse o el foco por el modo inactivo lo precarga. Chips o «Ausentes» en Turnos re-piden con 250 ms de
 * debounce (mientras tanto, el `t` viejo filtrado y atenuado); en Carga no re-piden: `m` viaja por profesional.
 *
 * Realtime: `messagesTouchRange` sobre la grilla + un coalescer (uno en vuelo, uno pendiente) y `onResync`. Se re-pide
 * SOLO el modo activo y se descartan los extras de los otros (los mensajes no traen nombres ni duraciones: no hay delta
 * posible). Un `availability` también re-pide: el candado y lo disponible vienen en el mismo resumen. Un re-pedido en
 * vivo no muestra «cargando» ni error: queda lo que se ve hasta el próximo aviso.
 *
 * Bundle: TODO esto vive en el chunk lazy `month` (`next/dynamic` con SSR desde `agenda-client`; la action queda
 * registrada en el manifiesto, lección CF-RT). `agenda-client` no importa nada del Mes ([CF5-MES27]) y el chunk tiene
 * su ratchet ([CF5-MES-CHUNK]). Sin variables CSS inline nuevas: los modos y la columna semanal son clases.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { PractitionerBadge } from "../grid/practitioner-badge";
import { useRealtime } from "@/components/providers/realtime-provider";
import { getAgendaMonthDayList, getAgendaMonthSummary } from "@/lib/agenda-month";
import { updateAgendaViewPrefs } from "@/lib/preferences";
import { createRefetchCoalescer, messagesTouchRange, monthGridRange } from "@/lib/agenda-client-state";
import {
  MONTH_WEEKDAY_SHORT,
  monthGridFocusMove,
  monthGridModel,
  monthLabel,
  monthLoadGridModel,
  monthPractitionerCounts,
  monthSummaryMatches,
  monthTurnosGridModel,
  monthTurnosPerCell,
  pickMonthData,
  type MonthCellModel,
  type MonthDataPick,
  type MonthDataWant,
  type MonthGridModel,
  type MonthLoadCellModel,
  type MonthLoadTotal,
  type MonthTurnosCellModel,
  type MonthViewPractitioner,
  type MonthWeekLoad,
} from "@/lib/agenda-month-view-state";
import type { DayKey } from "@/lib/availability/types";
import type { AgendaMonthMode, AgendaMonthQueryInput, AgendaMonthSummary } from "@/lib/agenda-month-types";
import type { AgendaViewDensity } from "@/lib/preferences-constants";
import { MonthModeToggle } from "./month-mode-toggle";
import { MonthDayPanel } from "./month-day-panel";
import styles from "./month-view.module.css";

export type MonthViewProps = {
  /** Resumen que trajo el loader (`?view=month`); null o de otro rango/sede = se pide al montar. */
  initial: AgendaMonthSummary | null;
  /** Día ancla (`?date=`): define el mes. */
  anchorDayKey: DayKey;
  /** Hoy AR (anillo). */
  todayKey: DayKey;
  /** `[]` = «Todos». */
  selectedPractitionerIds: ReadonlyArray<string>;
  /** En el orden de los chips (iniciales del desglose). */
  practitioners: ReadonlyArray<MonthViewPractitioner>;
  /** Sede elegida (null = todas). Cambiarla re-pide. */
  locationId: string | null;
  /** «Ausentes» ocultos en Opciones de vista (`!visibility.showNoShow`). */
  hideNoShow: boolean;
  /** `agendaPrefs.agendaShowSaturday` / `agendaShowSunday`. */
  showSaturday: boolean;
  showSunday: boolean;
  /**
   * Clic en un día → abrirlo en Día. CF5-MES (D-CF5-MES8): `opts.open` = id del turno tocado en la lista del día
   * (panel de mobile), para abrir el Día con su drawer (`?open=`).
   */
  onPickDay: (dayKey: DayKey, opts?: { open?: string }) => void;
  /** Densidad de la agenda (`agendaPrefs.density`): compacta = 2 turnos por celda (D-CF5-MES2). */
  density?: AgendaViewDensity;
  /** Modo guardado (`agendaPrefs.monthMode`; ausente = «turnos», D-CF5-MES7). */
  initialMode?: AgendaMonthMode;
  /** Turnos por profesional en los días del mes (para los chips). Se llama cada vez que cambia el resumen. */
  onCounts?: (counts: Record<string, number>) => void;
};

const LOAD_ERROR = "No pudimos cargar el mes. Revisá la conexión y probá de nuevo.";
const MODE_SAVE_ERROR = "No se pudo guardar qué ver en el mes.";
/** Chips o «Ausentes» en Turnos: un clic tras otro arma UN pedido (cf5-design-mes §3). */
export const MONTH_REFETCH_DEBOUNCE_MS = 250;
/** Respuestas que se guardan además de `initial` (§3: «hasta 3»). */
export const MONTH_CACHE_MAX = 3;
/** Mismo corte que la Semana (`week-day-list.tsx`) y que el `@media` de `month-view.module.css`. */
const MOBILE_QUERY = "(max-width: 767px)";

/**
 * Último modo elegido en esta pestaña (cf5-design-mes §4: «variable > initialMode > turnos»). Hace falta porque
 * `agenda-client` NO se remonta al navegar dentro de /agenda (Next arma la key sin los search params): su
 * `prefs.monthMode` queda con el valor del primer render, y sin esto ir al Día y volver al Mes revertiría el toggle.
 * Solo se escribe desde un handler del cliente: en el server queda siempre `undefined` (nada se comparte entre pedidos).
 */
let lastMonthMode: AgendaMonthMode | undefined;

// ── Lógica pura de pedidos y cache (exportada para [CF5-MES44/45]: el render estático no corre effects) ────────────

/** Pedido de un modo para lo que se mira. «Turnos» manda la selección (ordenada) y los ausentes; «Carga», no. */
export function monthQueryFor(want: MonthDataWant, mode: AgendaMonthMode = want.mode): AgendaMonthQueryInput {
  const base = { from: want.from, to: want.to, locationId: want.locationId, include: mode };
  return mode === "turnos" ? { ...base, pros: [...new Set(want.pros)].sort(), noShow: want.ns } : base;
}

/**
 * ¿Hay que pedir? null = lo que hay alcanza (con un `initial` del modo guardado no se pide nada al montar, [CF5-MES45]).
 * Sin base del rango → ya. Extra exacto → nada (Carga lo es con cualquier selección: no re-pide por chips). Turnos con
 * un interino (`stale`, otra selección o ausentes) → con debounce, para que tres clics seguidos en chips sean un pedido.
 */
export function monthFetchPlan(
  pick: Pick<MonthDataPick, "exact" | "stale"> | null,
  want: MonthDataWant
): { query: AgendaMonthQueryInput; delayMs: number } | null {
  if (pick?.exact) return null;
  const delayMs = pick && want.mode === "turnos" && pick.stale ? MONTH_REFETCH_DEBOUNCE_MS : 0;
  return { query: monthQueryFor(want), delayMs };
}

/**
 * CF5-ZF5 (ZM-2): ¿el extra del modo que se mira falló? Con base presente, un pedido del modo que fallaba dejaba la
 * grilla en silencio (sin %, sin líneas) y con `aria-busy` para siempre: el `planKey` no cambiaba y no se re-pedía. La
 * falla se recuerda por el pedido (`JSON.stringify(query)`), así otro mes, sede, modo o selección no la heredan.
 */
export function monthExtraFailed(extraFailure: string | null, plan: { query: AgendaMonthQueryInput } | null): boolean {
  return !!plan && extraFailure !== null && extraFailure === JSON.stringify(plan.query);
}

/** `aria-busy` de la grilla: el extra viaja (sin interino). Si falló, NO: un busy perpetuo calla la grilla en NVDA/JAWS. */
export function monthGridBusy(pick: Pick<MonthDataPick, "exact" | "stale"> | null, extraFailed: boolean): boolean {
  return !!pick && !pick.exact && !pick.stale && !extraFailed;
}

/** Aviso de la falla del extra, SIN hooks (el render test invoca el `onClick` real de «Reintentar»). */
export function MonthExtraFailure({ mode, onRetry }: { mode: AgendaMonthMode; onRetry: () => void }) {
  return (
    <p className={styles.note} role="status" data-month-extra-failure={mode}>
      {mode === "carga" ? "No pudimos cargar la carga del mes." : "No pudimos cargar los turnos del mes."}{" "}
      <Button variant="ghost" size="sm" onClick={onRetry}>
        Reintentar
      </Button>
    </p>
  );
}

export type MonthCache = {
  /** El `initial` con el que se pidió todo lo de `list` (identidad). */
  base: AgendaMonthSummary | null;
  /** Un re-pedido en vivo descartó los extras viejos: los de `initial` ya no cuentan. */
  dropInitialExtras: boolean;
  /** Respuestas, de la más vieja a la más nueva según el ORDEN EN QUE SE PIDIERON (`seq`). */
  list: Array<{ seq: number; data: AgendaMonthSummary }>;
};

export const EMPTY_MONTH_CACHE: MonthCache = { base: null, dropInitialExtras: false, list: [] };

/**
 * Suma una respuesta. Ordena por `seq` (lo pedido después es más nuevo aunque llegue antes) y guarda las últimas
 * `MONTH_CACHE_MAX`. `live` (realtime / resync): la respuesta reemplaza todo y los extras de `initial` dejan de valer —
 * si no, volver al otro modo mostraría un `t`/`m` de antes del cambio como si fuera exacto.
 */
export function monthCacheAdd(
  cache: MonthCache,
  base: AgendaMonthSummary | null,
  seq: number,
  data: AgendaMonthSummary,
  opts: { live?: boolean } = {}
): MonthCache {
  const entry = { seq, data };
  if (cache.base !== base) return { base, dropInitialExtras: !!opts.live, list: [entry] };
  if (opts.live) return { base, dropInitialExtras: true, list: [entry] };
  const list = [...cache.list, entry].sort((a, b) => a.seq - b.seq).slice(-MONTH_CACHE_MAX);
  return { ...cache, list };
}

/** Candidatos para `pickMonthData`, del más viejo al más nuevo. Lo pedido con otro `initial` no cuenta. */
export function monthCandidates(cache: MonthCache, initial: AgendaMonthSummary | null): Array<AgendaMonthSummary | null> {
  if (cache.base !== initial) return [initial];
  const first = cache.dropInitialExtras && initial ? { ...initial, t: undefined, m: undefined } : initial;
  return [first, ...cache.list.map((e) => e.data)];
}

// ── Mobile ────────────────────────────────────────────────────────────────────────────────────────────────────────

function subscribeMobile(cb: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(MOBILE_QUERY);
  mq.addEventListener?.("change", cb);
  return () => mq.removeEventListener?.("change", cb);
}
const mobileSnapshot = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(MOBILE_QUERY).matches;
/** El server pinta desktop; el layout lo resuelve el CSS, el matchMedia solo cambia comportamiento y aria (§8.8). */
const desktopSnapshot = () => false;

// ── Celdas ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Glifo de candado NO interactivo (mismo dibujo que la tira, `week-strip.tsx`: allá es privado). */
function LockGlyph({ status }: { status: "locked" | "partial" }) {
  return (
    <span data-month-lock-glyph={status} className={styles.glyph} aria-hidden="true">
      <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        <rect x="5" y="11" width="14" height="10" rx="2.5" fill={status === "locked" ? "currentColor" : "none"} />
        {status === "partial" && <path d="M5 16h14v2.5A2.5 2.5 0 0 1 16.5 21h-9A2.5 2.5 0 0 1 5 18.5Z" fill="currentColor" />}
      </svg>
    </span>
  );
}

/**
 * ZB-10: glifo de «Sin atención» (círculo tachado). Antes solo bloqueado/parcial tenían glifo y, en mobile, la palabra
 * se oculta por ancho: el día sin atención quedaba marcado solo por el gris del fondo (canal cromático).
 */
function OffGlyph() {
  return (
    <span data-month-off-glyph="" className={styles.glyph} aria-hidden="true">
      <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M6 18 18 6" />
      </svg>
    </span>
  );
}

/** Celda de cualquier modo: la base de CF2 más, si ya llegaron, las líneas de «Turnos» o la carga. */
export type MonthAnyCell = MonthCellModel & { turnos?: MonthTurnosCellModel; load?: MonthLoadCellModel };

const LEVEL_CLASS = [styles.l0, styles.l1, styles.l2, styles.l3, styles.l4, styles.l5] as const;

function CountText({ count, className }: { count: number; className: string }) {
  return (
    <span className={className} data-month-count={count} aria-hidden="true">
      <strong>{count}</strong>
      <span className={styles.word}>{count === 1 ? " turno" : " turnos"}</span>
    </span>
  );
}

function MonthCell({
  cell,
  mode,
  onPickDay,
  tabIndex,
  pressed,
  mobile,
}: {
  cell: MonthAnyCell;
  mode: AgendaMonthMode | null;
  onPickDay: (k: DayKey) => void;
  tabIndex?: number;
  pressed?: boolean;
  mobile?: boolean;
}) {
  const { lock } = cell;
  const turnos = mode === "turnos" ? cell.turnos : undefined;
  const load = mode === "carga" ? cell.load : undefined;
  const level = load?.level ?? null;
  let aria = turnos?.ariaLabel ?? load?.ariaLabel ?? cell.ariaLabel;
  // En mobile tocar ELIGE el día (`aria-pressed`): «Ver el día» queda en el botón del panel.
  if (mobile) aria = aria.replace(/\. Ver el día$/, "");
  const className = [styles.cell, level !== null ? LEVEL_CLASS[level] : ""].filter(Boolean).join(" ");
  return (
    <button
      type="button"
      className={className}
      data-day-key={cell.key}
      data-day-status={lock.status}
      data-in-month={cell.inMonth ? "true" : "false"}
      data-today={cell.isToday ? "" : undefined}
      data-load-level={level ?? undefined}
      aria-current={cell.isToday ? "date" : undefined}
      aria-pressed={pressed}
      aria-label={aria}
      title={cell.title}
      tabIndex={tabIndex}
      onClick={() => onPickDay(cell.key)}
    >
      {/* Todo lo visual es aria-hidden: el aria-label del botón ya lo dice entero (cantidad, turnos, carga, estado). */}
      <span className={styles.top} aria-hidden="true">
        <span className={styles.num}>{cell.day}</span>
        {(lock.status === "locked" || lock.status === "partial") && <LockGlyph status={lock.status} />}
        {lock.status === "off" && <OffGlyph />}
        {mode === "turnos" && cell.count > 0 && <CountText count={cell.count} className={`${styles.count} ${styles.countTop}`} />}
        {load?.state === "load" && load.overLabel && (
          <span className={styles.over} data-month-over={load.over}>
            {load.overLabel}
          </span>
        )}
      </span>
      {load?.state === "load" && (
        <span className={styles.pct} data-month-pct aria-hidden="true">
          {load.pctLabel}
        </span>
      )}
      {mode !== "turnos" && cell.count > 0 && (
        <CountText count={cell.count} className={load ? `${styles.count} ${styles.loadCount}` : styles.count} />
      )}
      {lock.status === "locked" && (
        <span className={styles.state} aria-hidden="true">
          Bloqueado
        </span>
      )}
      {lock.status === "off" && (
        <span className={styles.state} aria-hidden="true">
          Sin atención
        </span>
      )}
      {load && load.state !== "load" && load.overLabel && (
        <span className={styles.state} data-month-over={load.over} aria-hidden="true">
          {load.overLabel}
        </span>
      )}
      {turnos ? (
        <TurnoLines turnos={turnos} />
      ) : (
        !load &&
        cell.perPractitioner.length > 0 && (
          // Sin el extra del modo (todavía viaja, o CF2 sin modo): el desglose de CF2 por iniciales.
          <span className={styles.people} aria-hidden="true">
            {cell.perPractitioner.map((p) => (
              <span key={p.id} className={styles.person}>
                <PractitionerBadge initials={p.initials} name={p.name} size={18} decorative />
                <span className={styles.personCount}>{p.count}</span>
              </span>
            ))}
          </span>
        )
      )}
      {mode === "turnos" && cell.count > 0 && (
        // Mobile: hasta 3 puntos en vez de las líneas (en 50 px no entra un nombre). El CSS los oculta en desktop.
        <span className={styles.dots} data-month-dots={Math.min(3, cell.count)} aria-hidden="true">
          {Array.from({ length: Math.min(3, cell.count) }, (_, i) => (
            <span key={i} className={styles.dot} />
          ))}
        </span>
      )}
    </button>
  );
}

function TurnoLines({ turnos }: { turnos: MonthTurnosCellModel }) {
  return (
    <span className={styles.lines} data-stale={turnos.stale ? "" : undefined} aria-hidden="true">
      {turnos.lines.map((l) => (
        <span
          key={l.key}
          className={styles.line}
          data-month-turno=""
          data-no-show={l.noShow ? "" : undefined}
          data-overbooked={l.overbooked ? "" : undefined}
        >
          <span className={styles.lineTime}>{l.time}</span>
          <span className={styles.lineName}>{l.name}</span>
          {/* ZM-4: el estado también a la vista (el aria-label del botón ya lo dice; esto va dentro del aria-hidden). */}
          {l.pending && (
            <span className={styles.lineFlag} data-month-flag="pending" title="Pendiente de pago">
              Pend.
            </span>
          )}
          {l.overbooked && (
            <span className={styles.lineFlag} data-month-flag="overbooked" title="Sobreturno">
              ▲
            </span>
          )}
          {l.initials && l.practitionerName && (
            <span className={styles.lineBadge}>
              <PractitionerBadge initials={l.initials} name={l.practitionerName} size={14} decorative />
            </span>
          )}
        </span>
      ))}
      {turnos.more > 0 && (
        <span className={styles.more} data-month-more={turnos.more}>
          +{turnos.more} más
        </span>
      )}
    </span>
  );
}

/** Columna lateral de Carga (`.withWeekSide`): «sem 46» / «62 % ocupado»; el lector oye la frase completa. */
function WeekSide({ week }: { week: MonthWeekLoad }) {
  return (
    <div className={styles.weekSide} data-month-week={week.week}>
      <span className={styles.weekSideNum} aria-hidden="true">
        {week.shortLabel}
      </span>
      <span className={styles.weekSidePct} aria-hidden="true">
        {week.label}
      </span>
      <span className="k-sr-only">{week.ariaLabel}</span>
    </div>
  );
}

/**
 * La grilla, SIN hooks (la prueba el render test recorriendo el árbol). Encabezado de días + una fila por semana.
 * `--month-cols` = columnas visibles (5-7, según sáb/dom en prefs). Con `weekSides` (Carga) suma la columna lateral por
 * CLASE (`.withWeekSide`), no por variable inline (allowlist de `design-tokens`).
 * Roving tabindex: con `focusKey`, solo ese día entra en el Tab; las flechas las maneja `onKeyDown` del padre.
 */
export function MonthGrid({
  model,
  monthKey,
  onPickDay,
  mode = null,
  weekSides,
  focusKey,
  selectedKey,
  mobile = false,
  busy = false,
  onKeyDown,
  onFocusDay,
}: {
  model: MonthGridModel & { weeks: MonthAnyCell[][] };
  monthKey: string;
  onPickDay: (dayKey: DayKey) => void;
  mode?: AgendaMonthMode | null;
  weekSides?: ReadonlyArray<MonthWeekLoad>;
  focusKey?: DayKey | null;
  /** Día elegido (mobile): `aria-pressed`. */
  selectedKey?: DayKey | null;
  mobile?: boolean;
  /** El extra del modo está viajando. */
  busy?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  onFocusDay?: (k: DayKey) => void;
}) {
  const cols = { ["--month-cols" as string]: model.columns.length } as CSSProperties;
  const side = weekSides && weekSides.length === model.weeks.length ? weekSides : null;
  return (
    <div
      className={side ? `${styles.grid} ${styles.withWeekSide}` : styles.grid}
      style={cols}
      role="group"
      aria-label={monthLabel(monthKey)}
      aria-busy={busy || undefined}
      data-month-grid
      data-month-grid-mode={mode ?? undefined}
      onKeyDown={onKeyDown}
      onFocus={
        onFocusDay
          ? (e) => {
              const k = (e.target as HTMLElement).getAttribute?.("data-day-key");
              if (k) onFocusDay(k);
            }
          : undefined
      }
    >
      <div className={styles.head} aria-hidden="true">
        {model.columns.map((d) => (
          <span key={d} className={styles.headDay}>
            {MONTH_WEEKDAY_SHORT[d]}
          </span>
        ))}
        {side && <span className={`${styles.headDay} ${styles.weekSideHead}`}>sem</span>}
      </div>
      {model.weeks.map((week, i) => (
        <div key={week[0]?.key ?? `w${i}`} className={styles.week}>
          {week.map((cell) => (
            <MonthCell
              key={cell.key}
              cell={cell}
              mode={mode}
              onPickDay={onPickDay}
              tabIndex={focusKey ? (cell.key === focusKey ? 0 : -1) : undefined}
              pressed={mobile ? cell.key === selectedKey : undefined}
              mobile={mobile}
            />
          ))}
          {side && <WeekSide week={side[i]} />}
        </div>
      ))}
    </div>
  );
}

/** Leyenda de Carga (en texto: el color nunca va solo) y el total del mes. */
export function MonthLoadLegend({ total }: { total: MonthLoadTotal | null }) {
  const levels = ["0 %", "1-20 %", "21-40 %", "41-60 %", "61-80 %", "81-100 %"];
  return (
    <div className={styles.legend} data-month-legend>
      <ul className={styles.legendList} aria-label="Referencias de la carga">
        {levels.map((label, i) => (
          <li key={label} className={styles.legendItem}>
            <span className={`${styles.swatch} ${LEVEL_CLASS[i]}`} aria-hidden="true" />
            {label}
          </li>
        ))}
        <li className={styles.legendItem}>
          <span className={`${styles.swatch} ${styles.swatchLocked}`} aria-hidden="true" />
          Bloqueado
        </li>
        <li className={styles.legendItem}>
          <span className={`${styles.swatch} ${styles.swatchOff}`} aria-hidden="true" />
          Sin atención
        </li>
      </ul>
      {total && (
        <p className={styles.total} data-month-total>
          {total.label}
        </p>
      )}
    </div>
  );
}

function MonthSkeleton({ columns }: { columns: number }) {
  const cols = { ["--month-cols" as string]: columns } as CSSProperties;
  return (
    <div className={styles.grid} style={cols} aria-busy="true" data-month-loading>
      <span className="k-skel-sr" role="status">
        Cargando el mes…
      </span>
      {Array.from({ length: 5 }, (_, w) => (
        <div key={w} className={styles.week} aria-hidden="true">
          {Array.from({ length: columns }, (_, d) => (
            <span key={d} className={`k-skel ${styles.skelCell}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** «Martes 3 de noviembre» desde el aria de la celda (todos arrancan con el día y «:»; ver `dayAriaHead`). */
const dayLabelOf = (cell: MonthCellModel) => cell.ariaLabel.split(":")[0];

export function MonthView(props: MonthViewProps) {
  const { initial, anchorDayKey, todayKey, selectedPractitionerIds, practitioners, locationId, hideNoShow } = props;
  const toast = useToast();
  const range = useMemo(() => monthGridRange(anchorDayKey), [anchorDayKey]);
  const rangeKey = `${range.from}|${range.to}|${locationId ?? ""}`;

  // ── Modo (optimista: sin toast de éxito, error + rollback; sin `router.refresh`, la vista ya cambió) ──────────────
  const [mode, setModeState] = useState<AgendaMonthMode>(() => lastMonthMode ?? props.initialMode ?? "turnos");
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  });
  const setMode = useCallback(
    (next: AgendaMonthMode) => {
      const prev = modeRef.current;
      if (next === prev) return;
      lastMonthMode = next;
      modeRef.current = next;
      setModeState(next);
      const rollback = () => {
        // Otro clic ya cambió el modo después: ese manda (y tiene su propio guardado).
        if (lastMonthMode !== next) return;
        lastMonthMode = prev;
        modeRef.current = prev;
        setModeState(prev);
        toast.error(MODE_SAVE_ERROR);
      };
      updateAgendaViewPrefs({ monthMode: next }).then((r) => (r.ok ? undefined : rollback()), rollback);
    },
    [toast]
  );

  const prosKey = [...new Set(selectedPractitionerIds)].sort().join(",");
  const want = useMemo<MonthDataWant>(
    () => ({ from: range.from, to: range.to, locationId, mode, pros: prosKey ? prosKey.split(",") : [], ns: !hideNoShow }),
    [range.from, range.to, locationId, mode, prosKey, hideNoShow]
  );

  // ── Cache ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const [cache, setCache] = useState<MonthCache>(EMPTY_MONTH_CACHE);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  /** ZM-2: el pedido del extra (no en vivo) que falló con base presente, como `JSON.stringify(query)`. */
  const [extraFailure, setExtraFailure] = useState<string | null>(null);
  const candidates = useMemo(() => monthCandidates(cache, initial), [cache, initial]);
  const pick = useMemo(() => pickMonthData(candidates, want), [candidates, want]);
  const summary = pick?.base ?? null;

  // Lo último, para los callbacks del canal (se registran una vez).
  const liveRef = useRef({ want, initial, hasSummary: summary != null, panelDay: anchorDayKey });
  useEffect(() => {
    liveRef.current = { ...liveRef.current, want, initial, hasSummary: summary != null };
  });
  const seq = useRef(0);
  // Precarga del modo inactivo (hover / foco del toggle), una vez por grilla y selección. Va antes de `request`: un
  // pedido en vivo la vacía (ZM-6).
  const prefetched = useRef(new Set<string>());

  const request = useCallback(async (query: AgendaMonthQueryInput, opts: { live?: boolean } = {}) => {
    const my = ++seq.current;
    const queryKey = JSON.stringify(query);
    // Se vuelve a intentar ese mismo extra (plan, «Reintentar» o precarga): el aviso de falla se va mientras viaja.
    if (!opts.live) setExtraFailure((f) => (f === queryKey ? null : f));
    const base = liveRef.current.initial;
    const key = `${query.from}|${query.to}|${query.locationId ?? ""}`;
    let res: Awaited<ReturnType<typeof getAgendaMonthSummary>> | null = null;
    try {
      res = await getAgendaMonthSummary(query);
    } catch {
      res = null;
    }
    // Mientras volaba, el usuario cambió de mes o de sede: esta respuesta ya no corresponde a la grilla.
    if (res && res.ok && monthSummaryMatches(res.data, liveRef.current.want)) {
      const data = res.data;
      // ZM-6: el pedido en vivo descarta los extras de los otros modos (`monthCacheAdd`): sin vaciar el registro, el
      // próximo hover no volvía a precargar y el cambio de modo dejaba de ser instantáneo después de cualquier aviso.
      if (opts.live) prefetched.current.clear();
      setCache((c) => monthCacheAdd(c, base, my, data, opts));
      setFailure(null);
      setExtraFailure((f) => (f === queryKey ? null : f));
      return;
    }
    // Un re-pedido en vivo que falla no tapa lo que se ve: el error solo se muestra si no hay nada que mostrar.
    if (!liveRef.current.hasSummary) setFailure({ key, message: res && !res.ok ? res.error : LOAD_ERROR });
    // ZM-2: con base presente, el extra del modo no llegó: se avisa y se deja reintentar (el `planKey` no cambia, así
    // que el effect no lo vuelve a pedir solo). Un re-pedido en vivo que falla sigue sin avisar.
    else if (!opts.live) setExtraFailure(queryKey);
  }, []);

  // Falta la base o el extra del modo → pedirlo (al montar, al cambiar de mes, sede, modo, chips o ausentes).
  // La clave es el plan entero (pedido + demora): el mismo pedido no se repite por un re-render, y si la respuesta no
  // lo vuelve exacto (o falla) la clave no cambia y no hay bucle; para eso está «Reintentar» o el próximo aviso.
  const plan = monthFetchPlan(pick, want);
  const planKey = plan ? JSON.stringify(plan) : null;
  useEffect(() => {
    if (!planKey) return;
    const p = JSON.parse(planKey) as NonNullable<ReturnType<typeof monthFetchPlan>>;
    const t = setTimeout(() => void request(p.query), p.delayMs);
    return () => clearTimeout(t);
  }, [planKey, request]);

  const prefetch = useCallback(
    (m: AgendaMonthMode) => {
      const w = { ...liveRef.current.want, mode: m };
      if (pickMonthData(candidates, w)?.exact) return;
      const q = monthQueryFor(w);
      const k = JSON.stringify(q);
      if (prefetched.current.has(k)) return;
      prefetched.current.add(k);
      void request(q);
    },
    [candidates, request]
  );

  // ── Realtime: solo el modo activo; el panel del día, si el lote lo toca ─────────────────────────────────────────
  const [panelRefresh, setPanelRefresh] = useState(0);
  const { subscribe, onResync } = useRealtime();
  useEffect(() => {
    const coalescer = createRefetchCoalescer(() => request(monthQueryFor(liveRef.current.want), { live: true }));
    const offBatch = subscribe((batch) => {
      const { want: w, panelDay } = liveRef.current;
      // `availability` (candado, bloqueos, franjas) cuenta como «toca»: el estado y lo disponible vienen en el resumen.
      if (messagesTouchRange(batch, { fromKey: w.from, toKey: w.to })) coalescer.request();
      if (messagesTouchRange(batch, { fromKey: panelDay, toKey: panelDay })) setPanelRefresh((n) => n + 1);
    });
    // Reconexión, pestaña que vuelve o polling: se pudieron perder mensajes → el mes (y el día) otra vez.
    const offResync = onResync(() => {
      coalescer.request();
      setPanelRefresh((n) => n + 1);
    });
    return () => {
      offBatch();
      offResync();
      coalescer.dispose();
    };
  }, [subscribe, onResync, request]);

  // ── Conteos de los chips: los del mes, en la sede elegida ───────────────────────────────────────────────────────
  const onCountsRef = useRef(props.onCounts);
  useEffect(() => {
    onCountsRef.current = props.onCounts;
  });
  const counts = useMemo(
    () => (summary ? monthPractitionerCounts(summary, { monthKey: range.monthKey, hideNoShow }) : null),
    [summary, range.monthKey, hideNoShow]
  );
  useEffect(() => {
    if (counts) onCountsRef.current?.(counts);
  }, [counts]);

  // ── Modelo de la grilla del modo ──────────────────────────────────────────────────────────────────────────────
  const perCell = monthTurnosPerCell(props.density);
  type MonthViewModel = {
    model: MonthGridModel & { weeks: MonthAnyCell[][] };
    weekSides: MonthWeekLoad[] | undefined;
    total: MonthLoadTotal | null;
  };
  const view = useMemo((): MonthViewModel | null => {
    if (!pick) return null;
    const s: AgendaMonthSummary = { ...pick.base, t: pick.t ?? undefined, m: pick.m ?? undefined };
    const ctx = {
      monthKey: range.monthKey,
      todayKey,
      selectedIds: selectedPractitionerIds,
      practitioners,
      hideNoShow,
      showSaturday: props.showSaturday,
      showSunday: props.showSunday,
    };
    const base = monthGridModel(s, ctx);
    if (mode === "carga" && pick.m) {
      const g = monthLoadGridModel(s, ctx);
      return {
        model: { columns: g.columns, weeks: g.weeks.map((w) => w.cells as MonthAnyCell[]), monthTotal: base.monthTotal },
        weekSides: g.weeks.map((w) => w.summary),
        total: g.total,
      };
    }
    if (mode === "turnos" && pick.t) {
      return { model: monthTurnosGridModel(s, { ...ctx, perCell, stale: pick.stale }), weekSides: undefined, total: null };
    }
    return { model: base, weekSides: undefined, total: null };
  }, [pick, mode, range.monthKey, todayKey, selectedPractitionerIds, practitioners, hideNoShow, props.showSaturday, props.showSunday, perCell]);

  // ── Mobile, día elegido y foco (roving tabindex) ────────────────────────────────────────────────────────────────
  const mobile = useSyncExternalStore(subscribeMobile, mobileSnapshot, desktopSnapshot);
  const [picked, setPicked] = useState<DayKey | null>(null);
  const [focused, setFocused] = useState<DayKey | null>(null);
  const cells = useMemo(() => (view ? view.model.weeks.flat() : []), [view]);
  const inGrid = (k: DayKey | null) => (k && cells.some((c) => c.key === k) ? k : null);
  // Default: el ancla (`?date=`); si su columna está oculta (domingo sin domingos), el primer día del mes visible.
  const fallbackDay = inGrid(anchorDayKey) ?? cells.find((c) => c.inMonth)?.key ?? cells[0]?.key ?? anchorDayKey;
  const panelDay = inGrid(picked) ?? fallbackDay;
  const focusKey = inGrid(focused) ?? panelDay;
  useEffect(() => {
    liveRef.current.panelDay = panelDay;
  }, [panelDay]);

  const onCell = useCallback(
    (k: DayKey) => {
      if (mobile) {
        setPicked(k);
        setFocused(k);
      } else props.onPickDay(k);
    },
    // `props.onPickDay` cambia en cada render del padre; el handler se arma igual de barato.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mobile, props.onPickDay]
  );

  const onGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = (e.target as HTMLElement).getAttribute?.("data-day-key");
    if (!view || !from) return;
    const next = monthGridFocusMove(view.model.weeks, from, e.key);
    if (next === null) return;
    e.preventDefault();
    setFocused(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-day-key="${next}"]`)?.focus();
  };

  const columns = 5 + (props.showSaturday ? 1 : 0) + (props.showSunday ? 1 : 0);
  const shownFailure = !summary && failure && failure.key === rangeKey ? failure : null;
  const panelCell = cells.find((c) => c.key === panelDay) ?? null;
  const extraFailed = monthExtraFailed(extraFailure, plan);
  const extraMissing = monthGridBusy(pick, extraFailed);

  return (
    <Card className={styles.card} data-month-view data-month-mode-active={mode} data-density={props.density === "compact" ? "compact" : undefined}>
      <div className={styles.bar}>
        <MonthModeToggle value={mode} onChange={setMode} onPrefetch={prefetch} />
        {mode === "carga" && <MonthLoadLegend total={view?.total ?? null} />}
      </div>
      {view ? (
        <>
          {view.model.monthTotal === 0 && (
            <p className={styles.note} role="status">
              No hay turnos en {monthLabel(range.monthKey)}
              {selectedPractitionerIds.length > 0 ? " para los profesionales elegidos" : ""}.
            </p>
          )}
          {extraFailed && plan && (
            <MonthExtraFailure
              mode={mode}
              onRetry={() => {
                setExtraFailure(null);
                void request(plan.query);
              }}
            />
          )}
          <MonthGrid
            model={view.model}
            monthKey={range.monthKey}
            onPickDay={onCell}
            mode={mode}
            weekSides={view.weekSides}
            focusKey={focusKey}
            selectedKey={panelDay}
            mobile={mobile}
            busy={extraMissing}
            onKeyDown={onGridKeyDown}
            onFocusDay={setFocused}
          />
          {panelCell && (
            <MonthDayPanel
              mode={mode}
              dayKey={panelCell.key}
              dayLabel={dayLabelOf(panelCell)}
              count={panelCell.count}
              turnos={panelCell.turnos ?? null}
              load={panelCell.load ?? null}
              weeks={view.weekSides ?? []}
              active={mobile}
              locationId={locationId}
              pros={want.pros}
              hideNoShow={hideNoShow}
              practitioners={practitioners}
              refreshKey={panelRefresh}
              loadList={getAgendaMonthDayList}
              onPickDay={props.onPickDay}
            />
          )}
        </>
      ) : shownFailure ? (
        <div className={styles.error} role="alert">
          <p>{shownFailure.message}</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setFailure(null);
              void request(monthQueryFor(want));
            }}
          >
            Reintentar
          </Button>
        </div>
      ) : (
        <MonthSkeleton columns={columns} />
      )}
    </Card>
  );
}

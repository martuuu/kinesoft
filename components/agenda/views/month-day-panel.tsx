"use client";

/**
 * CF5-MES (D-CF5-MES8, cf5-design-mes §4 «Mobile») — panel del día elegido debajo de la grilla del Mes, en celulares
 * (<768). En mobile la celda mide 44 px: no entran los turnos ni la carga detallada, así que tocar un día lo ELIGE
 * (`aria-pressed`) y el detalle va acá abajo, con una línea de estado `aria-live="polite"` (el lector oye el día nuevo
 * sin perder el foco de la grilla).
 *   • «Turnos»: al instante, los 3 que ya trae el resumen (`t`); después, la lista completa del día
 *     (`getAgendaMonthDayList`, ≤ 60 + «y N más»). Cada fila es un botón de 44 px que abre el Día CON el drawer del turno
 *     (`onPickDay(k, { open: id })`); los 3 previos no tienen id (el resumen no los manda), por eso no son botones.
 *   • «Carga»: % y horas del día, por profesional (de `m`), y la lista por semana (la columna lateral de desktop se
 *     oculta en mobile, y sin ella el resumen semanal no estaría en ningún lado).
 *
 * En desktop el panel existe en el HTML pero el CSS lo oculta y NO pide la lista (`active` = falso): el SSR pinta
 * desktop y el layout lo resuelve el CSS, así no hay salto de hidratación (cf5-design-mes §8 riesgo 8).
 *
 * La lista se pide SOLO para el día, la sede, la selección y los ausentes del momento (`listKey`): una respuesta de otro
 * día que llega tarde no se pinta. `refreshKey` la vuelve a pedir cuando el canal avisa que ese día cambió.
 *
 * CF5-ZF5 (ZM-1): `refreshKey` NO es parte de `listKey`. Antes sí, y cada aviso del canal (o un resync) dejaba la
 * lista sin dueño: los botones se desmontaban por el adelanto, el foco caía al body y la región entera (`aria-live`)
 * volvía a leer hasta 60 filas. Ahora la lista anterior se queda mientras llega la nueva (un re-pedido que falla
 * tampoco la tapa), y lo único vivo es UNA línea de estado («Martes 3 de noviembre: 12 turnos»).
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatWallTime } from "@/lib/availability/day";
import type { DayKey } from "@/lib/availability/types";
import {
  MONTH_TURNO_NO_SHOW,
  MONTH_TURNO_OVERBOOKED,
  MONTH_TURNO_PENDING,
  type AgendaMonthDayList,
  type AgendaMonthDayQueryInput,
  type AgendaMonthMode,
  type MonthDayTurno,
} from "@/lib/agenda-month-types";
import {
  formatMinutes,
  type MonthLoadCellModel,
  type MonthTurnosCellModel,
  type MonthViewPractitioner,
  type MonthWeekLoad,
} from "@/lib/agenda-month-view-state";
import type { ActionResult } from "@/lib/validation";
import styles from "./month-view.module.css";

export type MonthDayListLoader = (q: AgendaMonthDayQueryInput) => Promise<ActionResult<AgendaMonthDayList>>;

/** Fila de la lista completa, ya resuelta para pintar. */
export type MonthDayRow = {
  id: string;
  time: string;
  name: string;
  /** Iniciales del profesional (null si no está en la lista de chips). */
  initials: string | null;
  practitionerName: string | null;
  /** «Ausente», «Pendiente», «Sobreturno»: el estado en TEXTO, nunca solo en color. */
  tags: string[];
};

/** Tags de estado de un turno del Mes (mismo orden que el aria de la celda). */
export function monthTurnoTags(f: number): string[] {
  const out: string[] = [];
  if (f & MONTH_TURNO_NO_SHOW) out.push("Ausente");
  if (f & MONTH_TURNO_PENDING) out.push("Pendiente");
  if (f & MONTH_TURNO_OVERBOOKED) out.push("Sobreturno");
  return out;
}

/**
 * De la lista del server a filas. Se vuelve a filtrar por ausentes (como `monthTurnosCell`): si «Ausentes» se ocultó
 * mientras la lista viajaba, no aparece nadie que el filtro saca.
 */
export function monthDayRows(
  items: ReadonlyArray<MonthDayTurno>,
  p: ReadonlyArray<string>,
  practitioners: ReadonlyArray<MonthViewPractitioner>,
  hideNoShow: boolean
): MonthDayRow[] {
  const known = new Map(practitioners.map((x) => [x.id, x]));
  const rows: MonthDayRow[] = [];
  for (const [min, name, pi, f, id] of items) {
    if (hideNoShow && f & MONTH_TURNO_NO_SHOW) continue;
    const pro = known.get(p[pi] ?? "");
    rows.push({
      id,
      time: formatWallTime(min),
      name,
      initials: pro?.initials ?? null,
      practitionerName: pro?.name ?? null,
      tags: monthTurnoTags(f),
    });
  }
  return rows;
}

/** «10:30 Martina G. (Laura Pérez, ausente). Abrir el turno». */
function rowAria(r: MonthDayRow): string {
  const notes = [r.practitionerName, ...r.tags.map((t) => t.toLowerCase())].filter((x): x is string => !!x);
  return `${r.time} ${r.name}${notes.length ? ` (${notes.join(", ")})` : ""}. Abrir el turno`;
}

/**
 * Las filas de la lista completa, SIN hooks (el render test invoca el `onClick` real). Una fila = un botón de 44 px:
 * «10:30 · Martina G. · LP» y el estado en texto.
 */
export function MonthDayListRows({
  dayKey,
  rows,
  onPickDay,
}: {
  dayKey: DayKey;
  rows: ReadonlyArray<MonthDayRow>;
  onPickDay: (k: DayKey, opts?: { open?: string }) => void;
}) {
  return (
    <ul className={styles.panelList} data-month-day-list>
      {rows.map((r) => (
        <li key={r.id}>
          <button
            type="button"
            className={styles.panelRow}
            data-booking-id={r.id}
            aria-label={rowAria(r)}
            onClick={() => onPickDay(dayKey, { open: r.id })}
          >
            <span className={styles.panelTime}>{r.time}</span>
            <span aria-hidden="true">·</span>
            <span className={styles.panelName}>{r.name}</span>
            {r.initials && (
              <>
                <span aria-hidden="true">·</span>
                <span className={styles.panelPro}>{r.initials}</span>
              </>
            )}
            {r.tags.map((t) => (
              <span key={t} className={styles.panelTag}>
                {t}
              </span>
            ))}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Encabezado del panel, SIN hooks (el render test invoca el `onClick` real de «Ver el día»). */
export function MonthDayPanelHead({
  dayKey,
  dayLabel,
  onPickDay,
}: {
  dayKey: DayKey;
  dayLabel: string;
  onPickDay: (k: DayKey, opts?: { open?: string }) => void;
}) {
  return (
    <div className={styles.panelHead}>
      <h2 className={styles.panelTitle}>{dayLabel}</h2>
      <Button variant="ghost" size="sm" onClick={() => onPickDay(dayKey)}>
        Ver el día
      </Button>
    </div>
  );
}

export type MonthDayPanelProps = {
  mode: AgendaMonthMode;
  dayKey: DayKey;
  /** «Martes 3 de noviembre» / «Hoy, martes 3 de noviembre». */
  dayLabel: string;
  /** Cantidad de la celda (la misma de la grilla). */
  count: number;
  /** «Turnos»: el adelanto de la celda (hasta 3 líneas sin id); null mientras no llegó `t`. */
  turnos: MonthTurnosCellModel | null;
  /** «Carga»: la carga del día; null mientras no llegó `m`. */
  load: MonthLoadCellModel | null;
  /** «Carga»: el resumen por semana (la columna lateral de desktop, que en mobile se oculta). */
  weeks: ReadonlyArray<MonthWeekLoad>;
  /** true solo en mobile: recién ahí se pide la lista completa. */
  active: boolean;
  locationId: string | null;
  /** Selección (`[]` = Todos), deduplicada y ordenada. */
  pros: ReadonlyArray<string>;
  hideNoShow: boolean;
  practitioners: ReadonlyArray<MonthViewPractitioner>;
  /** Sube cuando el canal avisa que este día cambió: la lista se vuelve a pedir. */
  refreshKey: number;
  loadList: MonthDayListLoader;
  onPickDay: (k: DayKey, opts?: { open?: string }) => void;
};

const LIST_ERROR = "No pudimos cargar los turnos del día.";

/** Identidad de la lista del día: día, sede, selección y ausentes. SIN `refreshKey` (ZM-1). */
export function monthDayListKey(dayKey: DayKey, locationId: string | null, pros: ReadonlyArray<string>, hideNoShow: boolean): string {
  return `${dayKey}|${locationId ?? ""}|${pros.join(",")}|${hideNoShow ? 0 : 1}`;
}

type MonthDayListState = { key: string; data: AgendaMonthDayList } | { key: string; error: string };

/**
 * Qué queda tras una respuesta. Un re-pedido (misma `key`) que falla no tapa la lista que ya se veía: queda la anterior
 * hasta el próximo aviso (mismo criterio que el Mes, `month-view.tsx`). Otra `key` siempre reemplaza.
 */
export function monthDayListNext(prev: MonthDayListState | null, next: MonthDayListState): MonthDayListState {
  if ("error" in next && prev && prev.key === next.key && "data" in prev) return prev;
  return next;
}

/** La línea de estado viva del panel (la única `aria-live`). */
export function monthDayPanelStatus(dayLabel: string, count: number): string {
  return `${dayLabel}: ${count === 1 ? "1 turno" : `${count} turnos`}`;
}

export function MonthDayPanel(props: MonthDayPanelProps) {
  const { mode, dayKey, active, locationId, pros, hideNoShow, refreshKey, loadList } = props;
  const listKey = monthDayListKey(dayKey, locationId, pros, hideNoShow);
  const [list, setList] = useState<MonthDayListState | null>(null);
  const seq = useRef(0);
  const loadRef = useRef(loadList);
  useEffect(() => {
    loadRef.current = loadList;
  });

  useEffect(() => {
    if (!active || mode !== "turnos") return;
    const my = ++seq.current;
    loadRef
      .current({ dayKey, locationId, pros: [...pros], noShow: !hideNoShow })
      .then(
        (r): MonthDayListState => (r.ok ? { key: listKey, data: r.data } : { key: listKey, error: r.error }),
        (): MonthDayListState => ({ key: listKey, error: LIST_ERROR })
      )
      .then((next) => {
        // Otro día / otra selección pedidos mientras volaba: esta respuesta ya no corresponde.
        if (my === seq.current) setList((prev) => monthDayListNext(prev, next));
      });
    // `pros` entra por `listKey` (ya es un string estable): un array nuevo por render no re-pide. `refreshKey` re-pide
    // sin cambiar la identidad de la lista (ZM-1): mientras viaja, se ve la de antes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, mode, listKey, refreshKey]);

  // Mismo día y selección: se queda la lista anterior mientras llega la nueva (sin desmontar botones ni perder el foco).
  const current = list && list.key === listKey ? list : null;
  return (
    <section className={styles.panel} aria-label="Día elegido" data-month-day-panel={dayKey}>
      <p className="k-sr-only" aria-live="polite" data-month-day-status>
        {monthDayPanelStatus(props.dayLabel, props.count)}
      </p>
      <MonthDayPanelHead dayKey={dayKey} dayLabel={props.dayLabel} onPickDay={props.onPickDay} />
      {mode === "turnos" ? (
        <TurnosBody {...props} current={current} />
      ) : (
        <CargaBody load={props.load} weeks={props.weeks} count={props.count} />
      )}
    </section>
  );
}

function TurnosBody({
  dayKey,
  count,
  turnos,
  practitioners,
  hideNoShow,
  onPickDay,
  current,
}: MonthDayPanelProps & {
  current: MonthDayListState | null;
}) {
  if (count === 0) return <p className={styles.panelNote}>Sin turnos.</p>;
  if (current && "data" in current) {
    const rows = monthDayRows(current.data.items, current.data.p, practitioners, hideNoShow);
    return (
      <>
        <MonthDayListRows dayKey={dayKey} rows={rows} onPickDay={onPickDay} />
        {current.data.more > 0 && (
          <p className={styles.panelNote}>
            Y {current.data.more} más: los ves todos en el Día.
          </p>
        )}
      </>
    );
  }
  // Adelanto del resumen (sin ids: no abren el turno) mientras llega la lista completa, o si falló.
  const lines = turnos?.lines ?? [];
  return (
    <>
      {lines.length > 0 && (
        <ul className={styles.panelList} data-month-day-preview>
          {lines.map((l) => (
            <li key={l.key} className={styles.panelRow}>
              <span className={styles.panelTime}>{l.time}</span>
              <span aria-hidden="true">·</span>
              <span className={styles.panelName}>{l.name}</span>
              {l.initials && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className={styles.panelPro}>{l.initials}</span>
                </>
              )}
              {/* ZM-4: el estado en texto, igual que la lista completa (antes el adelanto no lo mostraba). */}
              {monthTurnoTags(
                (l.noShow ? MONTH_TURNO_NO_SHOW : 0) | (l.pending ? MONTH_TURNO_PENDING : 0) | (l.overbooked ? MONTH_TURNO_OVERBOOKED : 0)
              ).map((t) => (
                <span key={t} className={styles.panelTag}>
                  {t}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {current && "error" in current ? (
        <p className={styles.panelNote} role="status">
          {current.error}
        </p>
      ) : (
        <p className={styles.panelNote}>
          {count === 1 ? "1 turno" : `${count} turnos`}
          {lines.length < count ? ". Cargando la lista…" : ""}
        </p>
      )}
    </>
  );
}

function CargaBody({ load, weeks, count }: { load: MonthLoadCellModel | null; weeks: ReadonlyArray<MonthWeekLoad>; count: number }) {
  return (
    <>
      {load && load.state === "load" ? (
        <>
          <p className={styles.panelLoad}>
            <strong>{load.pctLabel} ocupado</strong> · {formatMinutes(load.busy)} de {formatMinutes(load.avail)}
            {count > 0 ? ` · ${count === 1 ? "1 turno" : `${count} turnos`}` : ""}
          </p>
          {load.overLabel && <p className={styles.panelNote}>{load.over === 1 ? "1 sobreturno" : `${load.over} sobreturnos`}</p>}
          {load.perPractitioner.length > 1 && (
            <ul className={styles.panelList} data-month-day-load>
              {load.perPractitioner.map((p) => (
                <li key={p.id} className={styles.panelLoadRow}>
                  <span className={styles.panelName}>{p.name}</span>
                  <span>
                    {p.pctLabel === null ? "sin horario" : `${p.pctLabel} · ${formatMinutes(p.busy)} de ${formatMinutes(p.avail)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : load ? (
        <p className={styles.panelNote}>
          {load.state === "locked" ? "Bloqueado" : load.state === "off" ? "Sin atención" : "Sin horario"}
          {load.overLabel ? ` · ${load.overLabel}` : ""}
        </p>
      ) : (
        <p className={styles.panelNote}>Cargando la carga del día…</p>
      )}
      {weeks.length > 0 && (
        <ul className={styles.panelWeeks} aria-label="Carga por semana" data-month-week-list>
          {weeks.map((w) => (
            <li key={w.week} className={styles.panelLoadRow} data-month-week={w.week}>
              {/* `aria-label` en un <li> no se lee en todos los lectores: lo visual va oculto y la frase, en texto. */}
              <span aria-hidden="true">{w.shortLabel}</span>
              <span aria-hidden="true">{w.label}</span>
              <span className="k-sr-only">{w.ariaLabel}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

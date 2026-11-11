"use client";

import { useState, type ReactNode } from "react";
import { Drawer } from "@/components/ui/drawer";
import { buttonClassName } from "@/components/ui/button";
import { IconChevL, IconChevR } from "@/components/ui/icons";
import { useUiTier } from "@/components/layout/ui-prefs-context";
import { instantAt } from "@/lib/availability/day";
import type { AggregatedDayLock, ViewSegment } from "@/lib/agenda-client-state";
import { ViewOptionsPanel, type ViewOptionsPanelProps } from "./view-options-panel";
import { bookingStatusTone } from "./grid/booking-card";
import { SEGMENT_LABEL, agendaDayLong, agendaMonthTitle, type AgendaModeState } from "./agenda-toolbar";
import styles from "./agenda-toolbar-sheets.module.css";

/**
 * [MB2-AG] Hojas del encabezado de la agenda (§33, C-MB2-SCR agenda, E3): selector de día (calendario), «Profesionales
 * (n)» (chips y favoritos) y «⋯» (vista, Por día / Por profesional, candado del día, filtros, opciones, .ics, leyenda).
 *
 * Por qué un módulo aparte que baja por `import()` (E10): /agenda estaba en 176,8/180 kB y nada de esto se ve al
 * cargar. El toolbar lo precarga en hover/foco del botón que abre cada hoja.
 *
 * Por qué `Drawer side="bottom"` en el celular y en tablet y el lateral en escritorio: la hoja deja ver de dónde vino
 * y el cierre queda al alcance del pulgar (C-MB2-NAV); con mouse, una hoja de 560 abajo del monitor queda lejos del
 * botón que la abrió. `useUiTier()` decide solo el comportamiento de la hoja (nunca el markup del server).
 *
 * Los cuerpos (`AgendaDaySheetBody`, `AgendaMoreSheetBody`) se exportan sin el Drawer para el render test.
 */

function useSheetSide(): "bottom" | "right" {
  return useUiTier() === "desktop" ? "right" : "bottom";
}

/** Hoja del selector de día. */
export function AgendaDaySheet({
  open,
  onClose,
  ...body
}: { open: boolean; onClose: () => void } & Parameters<typeof AgendaDaySheetBody>[0]) {
  const side = useSheetSide();
  return (
    <Drawer open={open} onClose={onClose} title="Elegir día" side={side} width={380}>
      <AgendaDaySheetBody {...body} />
    </Drawer>
  );
}

/** Hoja de «Profesionales (n)»: los chips (multi-selección + favoritos) que antes eran una fila de la barra. */
export function AgendaProsSheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const side = useSheetSide();
  return (
    <Drawer open={open} onClose={onClose} title={title} side={side} width={380}>
      <div className={styles.pros}>{children}</div>
    </Drawer>
  );
}

/** Hoja de «⋯» (solo < 768: en tablet y escritorio estos controles están en la 2.ª fila de la barra). */
export function AgendaMoreSheet({
  open,
  onClose,
  ...body
}: { open: boolean; onClose: () => void } & Parameters<typeof AgendaMoreSheetBody>[0]) {
  const side = useSheetSide();
  return (
    <Drawer open={open} onClose={onClose} title="Opciones de la agenda" side={side} width={380}>
      <AgendaMoreSheetBody {...body} />
    </Drawer>
  );
}

// ── Calendario ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Semanas del mes («YYYY-MM»), lunes primero; `null` = celda de otro mes. Aritmética de CALENDARIO sobre la clave (año,
 * mes, día) con `Date.UTC`: no hay instante ni reloj de por medio, así que la zona del host no cambia nada (el bug de
 * AGENTS §4 es leer `getDay()` de un instante en la zona del host).
 */
export function calendarMonthKeys(monthKey: string): (string | null)[][] {
  const [y, m] = monthKey.split("-").map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0 = domingo
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (firstDow + 6) % 7; // lunes primero
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${monthKey}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

const WEEKDAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];

function countWord(n: number): string {
  return n === 0 ? "sin turnos" : n === 1 ? "1 turno" : `${n} turnos`;
}

/**
 * Calendario del mes con el día elegido, hoy y la cantidad de turnos de los días que la agenda ya tiene cargados (la
 * semana del ancla): el resto no se pide al server solo para pintar un número (cada mes serían otra consulta).
 */
export function AgendaDaySheetBody({
  dayKey,
  todayKey,
  counts,
  dayLocks,
  onPick,
}: {
  dayKey: string;
  todayKey: string;
  counts: Readonly<Record<string, number>>;
  /**
   * [MB2-ZF1] (ZA-M2, D-CF2-6 / CF2-AG1) Candado de los días de la semana cargada (`weekLocks` de `agenda-client`). Sin
   * la tira de días (celular, tablet y escritorio de menos de 900 de alto) esta hoja es el único lugar donde se veía qué
   * día está bloqueado antes de entrar: se había perdido con MB2. Solo se muestra (rayado + candado + «, bloqueado» en
   * el nombre); el candado que se toca sigue junto al título de la vista.
   */
  dayLocks?: Readonly<Record<string, Pick<AggregatedDayLock, "status"> | undefined>>;
  onPick: (dayKey: string) => void;
}) {
  const [month, setMonth] = useState(dayKey.slice(0, 7));
  const weeks = calendarMonthKeys(month);
  return (
    <div className={styles.cal}>
      <div className={styles.calHead}>
        <button type="button" className={styles.calNav} aria-label="Mes anterior" onClick={() => setMonth((x) => shiftMonthKey(x, -1))}>
          <IconChevL size={18} />
        </button>
        <span className={styles.calTitle} aria-live="polite">
          {agendaMonthTitle(instantAt(`${month}-15`, 12 * 60))}
        </span>
        <button type="button" className={styles.calNav} aria-label="Mes siguiente" onClick={() => setMonth((x) => shiftMonthKey(x, 1))}>
          <IconChevR size={18} />
        </button>
      </div>
      {/* [MB2-W2 revisor B4] `table` y no `grid`: `grid` promete navegación con flechas que este calendario no tiene. */}
      <div className={styles.calGrid} role="table" aria-label="Días del mes">
        <div role="row" className={styles.calRow}>
          {WEEKDAYS.map((w) => (
            <span key={w} role="columnheader" className={styles.calDow}>
              {w}
            </span>
          ))}
        </div>
        {weeks.map((week, i) => (
          <div role="row" key={i} className={styles.calRow}>
            {week.map((k, j) => {
              if (!k) return <span key={j} role="cell" className={styles.calEmpty} />;
              const n = counts[k];
              const status = dayLocks?.[k]?.status;
              const lock = status === "locked" || status === "partial" ? status : null;
              const lockWord = lock === "locked" ? ", bloqueado" : lock === "partial" ? ", bloqueado en parte" : "";
              const label = `${agendaDayLong(instantAt(k, 12 * 60))}${k === todayKey ? " (hoy)" : ""}${lockWord}${n != null ? `, ${countWord(n)}` : ""}`;
              return (
                <span key={k} role="cell">
                  <button
                    type="button"
                    className={styles.calDay}
                    // `aria-current="date"` es «hoy»; el día elegido se anuncia como botón presionado.
                    aria-current={k === todayKey ? "date" : undefined}
                    aria-pressed={k === dayKey}
                    aria-label={label}
                    data-today={k === todayKey || undefined}
                    data-lock={lock ?? undefined}
                    onClick={() => onPick(k)}
                  >
                    <span className={styles.calNum}>
                      {Number(k.slice(8))}
                      {lock && <CalLockGlyph status={lock} />}
                    </span>
                    {n != null && <span className={styles.calCount}>{n === 0 ? "–" : n}</span>}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <p className={styles.note}>El número de abajo son los turnos de la semana que estás viendo.</p>
    </div>
  );
}

/** Candado chico (no interactivo) del día bloqueado: el mismo dibujo que el de la tira (`week-strip.tsx`). */
function CalLockGlyph({ status }: { status: "locked" | "partial" }) {
  return (
    <svg className={styles.calLock} width={10} height={10} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
      <rect x="5" y="11" width="14" height="10" rx="2.5" fill={status === "locked" ? "currentColor" : "none"} />
    </svg>
  );
}

// ── «⋯» ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Cuerpo de la hoja de «⋯» (G1 del gate 1b): arriba la vista (Día, Semana, Mes, Lista, Recepción), después «Por día /
 * Por profesional», bloquear el día (candado a 44, R-MB-13) y la leyenda de colores; en el medio, los filtros, las
 * opciones de vista y el .ics, que en el celular no tienen otro lugar.
 */
export function AgendaMoreSheetBody({
  segments,
  segment,
  onSegmentChange,
  modeState,
  dayLock,
  filters,
  viewOptions,
  exportFromKey,
  legend,
  onDone,
}: {
  segments: ReadonlyArray<ViewSegment>;
  segment: ViewSegment;
  onSegmentChange: (s: ViewSegment) => void;
  modeState: AgendaModeState | null;
  dayLock?: ReactNode;
  filters?: ReactNode;
  viewOptions?: ViewOptionsPanelProps;
  exportFromKey: string;
  legend?: ReactNode;
  onDone: () => void;
}) {
  const showMode = !!modeState && modeState.options.length > 1 && segment === "day";
  return (
    <div className={styles.more}>
      <section aria-labelledby="ag-more-vista">
        <h3 id="ag-more-vista" className={styles.eyebrow}>
          Vista
        </h3>
        {/* [MB2-ZF1] (ZA-B2) `group` + `aria-pressed`, como el segmentado `viewSeg` de la barra: `radiogroup` promete
            moverse con las flechas, y estas filas no lo hacen (cada una navega). */}
        <div role="group" aria-labelledby="ag-more-vista" className={styles.list}>
          {segments.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={segment === v}
              className={styles.row}
              onClick={() => {
                onDone();
                if (v !== segment) onSegmentChange(v);
              }}
            >
              <span className={styles.check} aria-hidden="true" />
              {SEGMENT_LABEL[v]}
            </button>
          ))}
        </div>
      </section>

      {showMode && modeState && (
        <section aria-labelledby="ag-more-modo">
          <h3 id="ag-more-modo" className={styles.eyebrow}>
            Cómo se ve el día
          </h3>
          <div role="group" aria-labelledby="ag-more-modo" className={styles.list}>
            {modeState.options.map((o) => (
              <button
                key={o.value}
                type="button"
                aria-pressed={modeState.mode === o.value}
                className={styles.row}
                onClick={() => {
                  onDone();
                  if (o.value !== modeState.mode) modeState.onChange(o.value);
                }}
              >
                <span className={styles.check} aria-hidden="true" />
                <span>
                  {o.label}
                  <span className={styles.hint}>{o.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {dayLock && (
        <section aria-labelledby="ag-more-dia">
          <h3 id="ag-more-dia" className={styles.eyebrow}>
            Bloquear el día
          </h3>
          {/* El candado abre su diálogo: la hoja se cierra en la captura para que no quede debajo. */}
          <div className={styles.lockRow} onClickCapture={onDone}>
            {dayLock}
          </div>
        </section>
      )}

      {/* Sede, sala y obra social: sin rótulo propio porque cada filtro trae el suyo y, con una sola sede, el de sede
          no dibuja nada (un «Filtros» vacío confundía, visto a 360). */}
      {filters && <div className={styles.filters}>{filters}</div>}

      {/* [MB2-ZF1] (ZB-M2) Densidad, franja, turnos y «Mostrar» con el estilo de la hoja (grupos blancos y filas de
          44, `variant="sheet"`); antes entraban como el menú de escritorio, sobre fondo gris y con checkboxes nativos. */}
      {viewOptions && (
        <section aria-label="Opciones de vista" className={styles.panel}>
          <ViewOptionsPanel {...viewOptions} variant="sheet" />
        </section>
      )}

      <a
        href={`/api/agenda/export?from=${exportFromKey}`}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonClassName({ variant: "ghost", className: styles.ics })}
      >
        Descargar la semana para tu calendario (.ics)
      </a>

      <section aria-labelledby="ag-more-colores">
        <h3 id="ag-more-colores" className={styles.eyebrow}>
          Colores
        </h3>
        <p className={styles.note}>La barra de color es el servicio; el fondo, el estado del turno.</p>
        {legend && <div className={styles.legend}>{legend}</div>}
        <StateLegend />
      </section>
    </div>
  );
}

/**
 * [MB2-ZF1] (ZB-M2) «Fondo = estado» de la leyenda. La nota decía que el fondo es el estado, pero la hoja solo mostraba
 * los servicios y «De plan / Sueltos»: no había con qué comparar una card verde o tachada. Los fondos salen de
 * `bookingStatusTone` (el mismo de la card del Día y de la línea de la Semana), así nunca se desincronizan; confirmado y
 * por confirmar comparten fondo en la card, así que van en una fila. Lo de recepción (En sala, Llamado, En atención) en
 * la card es una etiqueta y no el fondo: va aparte, con los colores de esa etiqueta (`--rc-*`, los de Recepción y /sala).
 * Filas de 44 (prototipo `design_source/mb2/agenda-390.html`, `legend()`).
 */
const STATE_ROWS: ReadonlyArray<{ label: string; status: "CONFIRMED" | "COMPLETED" | "NO_SHOW" | "CANCELLED" }> = [
  { label: "Confirmado o por confirmar", status: "CONFIRMED" },
  { label: "Atendido", status: "COMPLETED" },
  { label: "Ausente", status: "NO_SHOW" },
  { label: "Cancelado", status: "CANCELLED" },
];
const RECEPTION_ROWS: ReadonlyArray<{ label: string; tone: string }> = [
  { label: "En sala", tone: "insala" },
  { label: "Llamado", tone: "called" },
  { label: "En atención", tone: "attending" },
];

export function StateLegend() {
  return (
    <>
      <h4 className={styles.eyebrow}>Fondo = estado</h4>
      <ul className={styles.stateList}>
        {STATE_ROWS.map((r) => {
          const tone = bookingStatusTone(r.status, false);
          return (
            <li key={r.status} className={styles.stateRow}>
              <span className={styles.stateSwatch} style={{ background: tone.background, border: tone.border }} aria-hidden="true" />
              {r.label}
            </li>
          );
        })}
      </ul>
      <h4 className={styles.eyebrow}>Etiqueta = recepción</h4>
      <ul className={styles.stateList}>
        {RECEPTION_ROWS.map((r) => (
          <li key={r.tone} className={styles.stateRow}>
            <span className={styles.stateChip} data-tone={r.tone}>
              {r.label}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

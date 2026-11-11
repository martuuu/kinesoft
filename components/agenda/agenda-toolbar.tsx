"use client";

import { useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { m } from "framer-motion";
import { DUR, EASE_OUT } from "@/lib/motion";
import { Button, buttonClassName } from "@/components/ui/button";
import { IconChevL, IconChevR, IconClock, IconPlus } from "@/components/ui/icons";
import type { AgendaPlanScope, AgendaVisibility } from "@/lib/agenda-filters";
import type { AggregatedDayLock, ScopeHeading, ViewSegment } from "@/lib/agenda-client-state";
import { dayKeyOf, instantAt } from "@/lib/availability/day";
import type { AgendaMode, AgendaViewZoom } from "@/lib/preferences-constants";
import type { ModeOption } from "./mode-toggle";
import { ViewOptionsMenu } from "./view-options-menu";
import { AgendaScopeHeading } from "./agenda-scope-heading";
import styles from "./agenda-toolbar.module.css";

export type { AgendaView } from "@/lib/agenda-client-state";
export type AgendaDensity = "comfortable" | "compact";

export const SEGMENT_LABEL: Record<ViewSegment, string> = {
  day: "Día",
  week: "Semana",
  month: "Mes",
  list: "Lista",
  reception: "Recepción",
};

/** Estado del modo (Por día / Por profesional / Por sala) para el menú angosto y la hoja de «⋯» del celular. */
export type AgendaModeState = {
  mode: AgendaMode;
  options: ReadonlyArray<ModeOption>;
  onChange: (mode: AgendaMode) => void;
};

// [MB2-AG] E10: las tres hojas (día, profesionales, «⋯») solo se ven después de un toque: bajan por `import()` y no
// suman al first load de /agenda (estaba en 176,8/180). Cada una se monta la primera vez que se abre y queda montada
// para que el cierre anime (el `Drawer` necesita seguir en el árbol con `open=false`).
const AgendaDaySheet = dynamic(() => import("./agenda-toolbar-sheets").then((mod) => mod.AgendaDaySheet), { ssr: false });
const AgendaProsSheet = dynamic(() => import("./agenda-toolbar-sheets").then((mod) => mod.AgendaProsSheet), { ssr: false });
const AgendaMoreSheet = dynamic(() => import("./agenda-toolbar-sheets").then((mod) => mod.AgendaMoreSheet), { ssr: false });
const preloadSheets = () => void import("./agenda-toolbar-sheets").catch(() => {});

type Sheet = "day" | "pros" | "more";

/**
 * Encabezado de la agenda (B1.5b: sale de `agenda-client.tsx`).
 *
 * Contrato: presentacional. No toca el router ni localStorage: cada control avisa por callback y `agenda-client`
 * decide (navegar, persistir). Para sumar controles se agregan props opcionales acá y se cablean en `agenda-client`;
 * no se mete estado propio (salvo qué hoja está abierta).
 *
 * Historia que sigue valiendo: B4.3 (selector Día / Semana / Lista / Recepción, toggle Por día / Por profesional,
 * candado del día), AS-2g (franja en «Vista»), AS-2o (filtro de obra social y su aviso), PF1.1 (sin `motion.button`,
 * pastilla `m.span` con clase, «.ics» como link con look de botón), MB-1a (FAB «Nuevo turno» < 768), CF2 (título de
 * alcance y navegación ±1 mes en Mes).
 *
 * [MB2-AG] (§33, C-MB2-SCR agenda, C-MB2-T, C-MB2-D; enmiendas E3/E5/E7/E10). Antes eran hasta 4 filas de controles
 * más la tira de días: ~412 px a 360 antes del primer turno (R-MB-12) y ~290 px de cabecera a 1024/1366 (R-MB-03).
 * Ahora UN solo árbol que el CSS acomoda (el server no sabe el ancho: decidir el markup con JS haría saltar el primer
 * paint, ver `scripts/postcss-ui-tier.cjs`):
 * - **Celular (< 768), E3:** una sola fila: «Hoy», selector de día (fecha + cantidad de turnos; abre la hoja con el
 *   calendario), «Profesionales (n)» (hoja con los chips y favoritos) y «⋯» (hoja con la vista, Por día / Por
 *   profesional, el candado del día, filtros, opciones, .ics y la leyenda). El título queda solo para el lector de
 *   pantalla (un h1); sin flechas (swipe de día + calendario). La tira de días no se dibuja bajo 768.
 * - **Tablet y escritorio:** dos filas (≤ 120 px): título · «‹ Hoy ›» · fecha · «Nuevo turno» arriba; vista ·
 *   modo · «Profesionales (n)» · filtros · «Vista» · .ics · candado abajo. La vista y el modo pasan a menú (`<select>`
 *   nativo: cero JS, en el táctil abre el selector del sistema) cuando la barra es angosta: container query sobre el
 *   ancho del propio header, no del viewport, porque a 1024 con la barra lateral abierta quedan ~750 px y contraída
 *   ~950. Tablet (natural 768-1023 o forzado ≥ 1024) lleva los controles a 44 (`@media (--k-tablet)`, E7).
 * - Las flechas mueven de a un DÍA en las vistas de un día (sin la tira, ir al día siguiente era abrir el
 *   calendario); de a una semana en Semana y de a un mes en Mes, como antes.
 * - Chips de profesional: en la hoja de «Profesionales (n)». Solo en escritorio alto (≥ 1024 × 900, sin tablet
 *   forzado) siguen además en su fila, como la tira de días: ahí el alto sobra y filtrar es un clic.
 */
export function AgendaToolbar({
  anchor,
  segment,
  segments,
  onSegmentChange,
  hiddenLabel,
  onShowAll,
  onNavigateWeeks,
  onNavigateMonths,
  onNavigateDays,
  onToday,
  practitioners,
  practitionerFilterId,
  onPractitionerFilterChange,
  density,
  onDensityChange,
  visibility,
  onVisibilityChange,
  exportFromKey,
  onCreate,
  modeToggle,
  modeState,
  practitionerChips,
  practitionersCount,
  locationFilter,
  dayLock,
  live,
  legend,
  zoom,
  onZoomChange,
  planScope,
  onPlanScopeChange,
  insurerFilter,
  insurerHiddenLabel,
  scopeHeading,
  dayCount,
  dayCounts,
  todayKey,
  onPickDay,
  dayLocks,
  deskLink,
}: {
  anchor: Date;
  segment: ViewSegment;
  segments: ReadonlyArray<ViewSegment>;
  onSegmentChange: (s: ViewSegment) => void;
  hiddenLabel: string | null;
  onShowAll: () => void;
  onNavigateWeeks: (deltaWeeks: -1 | 1) => void;
  /** CF2 (A.4): ±1 mes en la vista Mes. Opcional: sin él, Mes navega con `onNavigateWeeks`. */
  onNavigateMonths?: (deltaMonths: -1 | 1) => void;
  /** [MB2-AG] ±1 día en las vistas de un día (Día, Lista, Recepción). Sin él, semanas (lo de antes). */
  onNavigateDays?: (deltaDays: -1 | 1) => void;
  onToday: () => void;
  practitioners: { id: string; name: string }[];
  practitionerFilterId: string | null;
  onPractitionerFilterChange: (practitionerId: string) => void;
  density: AgendaDensity;
  onDensityChange: (d: AgendaDensity) => void;
  visibility: AgendaVisibility;
  onVisibilityChange: (v: AgendaVisibility) => void;
  exportFromKey: string;
  onCreate: () => void;
  /** El segmentado `<ModeToggle>` (barra ancha). */
  modeToggle?: ReactNode;
  /** [MB2-AG] El mismo modo como datos: menú de la barra angosta y hoja de «⋯». */
  modeState?: AgendaModeState | null;
  /** Los `<PractitionerChips>`: van adentro de la hoja de «Profesionales (n)». */
  practitionerChips?: ReactNode;
  /** [MB2-AG] El «n» de «Profesionales (n)»: los que se ven (elegidos, o todos sin filtro). */
  practitionersCount?: number | null;
  locationFilter?: ReactNode;
  dayLock?: ReactNode;
  /** «En vivo» (SV09). */
  live?: ReactNode;
  /** [MB2-AG] Leyenda de colores para la hoja de «⋯» del celular (en tablet/escritorio va abajo de la grilla). */
  legend?: ReactNode;
  zoom?: AgendaViewZoom | null;
  onZoomChange?: (z: AgendaViewZoom) => void;
  /** S19b: alcance De plan / Sueltos (null = sin módulo planes). */
  planScope?: AgendaPlanScope | null;
  onPlanScopeChange?: (s: AgendaPlanScope) => void;
  insurerFilter?: ReactNode;
  insurerHiddenLabel?: string | null;
  /** CF2 (D-CF2-2): título de alcance; `null`/ausente = un solo profesional («Agenda»). */
  scopeHeading?: ScopeHeading | null;
  /** [MB2-AG] Turnos del día ancla (selector de día). null/ausente = sin conteo (Mes). */
  dayCount?: number | null;
  /** [MB2-AG] Turnos por día de lo que la agenda tiene cargado (el calendario de la hoja). */
  dayCounts?: Readonly<Record<string, number>>;
  todayKey?: string;
  /** [MB2-AG] Día elegido en el calendario. Sin él, el selector no abre nada. */
  onPickDay?: (dayKey: string) => void;
  /** [MB2-ZF1] (ZA-M2) Candado de cada día de la semana cargada, para marcarlo en el calendario del selector de día. */
  dayLocks?: Readonly<Record<string, Pick<AggregatedDayLock, "status"> | undefined>>;
  /**
   * [MB2-ZF1] (ZB-M5, hallazgos 22 y 50) «Abrir escritorio de Recepción» (link a /sala) en Recepción: al final de la 2.ª
   * fila, fuera de la fila de chips de la vista (ahí le quitaba el lugar a «Por cobrar · n · $ …», que quedaba cortado
   * en tablet). Bajo 768 no se muestra: «Sala» ya está en la barra inferior y el renglón propio bajaba la primera card.
   */
  deskLink?: boolean;
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  // Cuáles se abrieron alguna vez (quedan montadas para animar el cierre).
  const [mounted, setMounted] = useState<ReadonlySet<Sheet>>(() => new Set());
  const open = (s: Sheet) => {
    setMounted((prev) => (prev.has(s) ? prev : new Set(prev).add(s)));
    setSheet(s);
  };
  const close = () => setSheet(null);

  const month = segment === "month";
  const dayKey = dayKeyOf(anchor);
  const dateLong = month ? agendaMonthTitle(anchor) : agendaDayLong(anchor);
  const dateShort = month ? dateLong : agendaDayShort(anchor);
  const count = month ? null : (dayCount ?? null);
  const countText = count == null ? "" : count === 0 ? "sin turnos" : count === 1 ? "1 turno" : `${count} turnos`;
  const hasPros = !!practitionerChips;
  const prosLabel = practitionersCount != null ? `Profesionales (${practitionersCount})` : "Profesionales";
  const scoped = !!scopeHeading;
  const viewOptions = {
    density,
    setDensity: onDensityChange,
    visibility,
    setVisibility: onVisibilityChange,
    zoom,
    setZoom: onZoomChange,
    planScope,
    setPlanScope: onPlanScopeChange,
  };

  return (
    <header className={styles.header}>
      <div className={scoped ? `${styles.topRow} ${styles.topRowScoped}` : styles.topRow}>
        <div className={styles.titleBlock}>
          {scopeHeading ? (
            <AgendaScopeHeading heading={scopeHeading} />
          ) : (
            <h1 className={`k-display ${styles.title}`}>Agenda</h1>
          )}
        </div>
        <div className={styles.actions}>
          <AgendaNavGroup
            segment={segment}
            onNavigateWeeks={onNavigateWeeks}
            onNavigateMonths={onNavigateMonths}
            onNavigateDays={onNavigateDays}
            onToday={onToday}
          />

          <button
            type="button"
            data-agenda-day-picker
            className={styles.dateBtn}
            aria-haspopup="dialog"
            aria-expanded={sheet === "day"}
            aria-label={`${month ? "Elegir mes" : "Elegir día"}: ${dateLong}${countText ? `, ${countText}` : ""}`}
            onPointerEnter={preloadSheets}
            onFocus={preloadSheets}
            onClick={() => onPickDay && open("day")}
          >
            <span className={styles.dateShort} aria-hidden="true">
              {dateShort}
            </span>
            <span className={styles.dateLong} aria-hidden="true">
              {dateLong}
            </span>
            {count != null && (
              <span className={styles.dateCount} aria-hidden="true">
                {count}
              </span>
            )}
            <Chevron />
          </button>

          {live && <span className={styles.liveSlot}>{live}</span>}

          <span className={styles.grow} aria-hidden="true" />

          <Button variant="primary" onClick={onCreate} className={styles.createBtn} aria-label="Nuevo turno">
            <IconPlus size={14} /> Nuevo turno
          </Button>

          {/* MB-1a (C-MB3): < 768 «Nuevo turno» es el FAB (`.k-fab`, sobre la barra inferior; `main` le reserva la
              franja, R-MB-08) y el botón de arriba se oculta; ≥ 768 al revés. Abre el mismo modal (`onCreate`). */}
          <button type="button" onClick={onCreate} aria-label="Nuevo turno" title="Nuevo turno" className={`k-fab ${styles.fab}`}>
            <IconPlus size={24} />
          </button>

          {/* Corte de fila (tablet/escritorio): lo de abajo va en la 2.ª fila. */}
          <span className={styles.rowBreak} aria-hidden="true" />

          {/* Selector de vista: segmentado con la barra ancha, menú con la angosta. */}
          <div className={`k-glass ${styles.pillGroup} ${styles.viewSeg}`} role="group" aria-label="Vista de la agenda">
            {segments.map((v) => {
              const on = segment === v;
              return (
                <button key={v} type="button" aria-pressed={on} onClick={() => onSegmentChange(v)} className={styles.segBtn}>
                  {on && (
                    <m.span
                      layoutId="agenda-view-pill"
                      transition={{ duration: DUR.base, ease: EASE_OUT }}
                      className={styles.segPill}
                    />
                  )}
                  <span className={styles.segLabel}>{SEGMENT_LABEL[v]}</span>
                </button>
              );
            })}
          </div>
          <select
            className={`${styles.menuSelect} ${styles.viewSelect}`}
            aria-label="Vista de la agenda"
            value={segment}
            onChange={(e) => onSegmentChange(e.target.value as ViewSegment)}
          >
            {segments.map((v) => (
              <option key={v} value={v}>
                {SEGMENT_LABEL[v]}
              </option>
            ))}
          </select>

          {modeToggle && <span className={styles.modeSlot}>{modeToggle}</span>}
          {modeState && modeState.options.length > 1 && (
            <select
              className={`${styles.menuSelect} ${styles.modeSelect}`}
              aria-label="Modo de la agenda"
              value={modeState.mode}
              onChange={(e) => modeState.onChange(e.target.value as AgendaMode)}
            >
              {modeState.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          )}

          {hasPros && (
            <button
              type="button"
              data-agenda-pros
              className={styles.prosBtn}
              aria-haspopup="dialog"
              aria-expanded={sheet === "pros"}
              aria-label={prosLabel}
              onPointerEnter={preloadSheets}
              onFocus={preloadSheets}
              onClick={() => open("pros")}
            >
              <UsersGlyph />
              {/* A 360 la palabra no entra al lado de «Hoy», la fecha y «⋯»: queda el ícono y «(n)» (`.prosWord`). */}
              <span className={styles.prosLabel} aria-hidden="true">
                <span className={styles.prosWord}>Profesionales </span>
                {practitionersCount != null ? `(${practitionersCount})` : null}
              </span>
              <Chevron />
            </button>
          )}

          {!hasPros && practitioners.length > 1 && (
            <select
              value={practitionerFilterId ?? ""}
              onChange={(e) => onPractitionerFilterChange(e.target.value)}
              aria-label="Filtrar por profesional"
              className={`${styles.select} ${styles.filters}`}
            >
              <option value="">Todos los profesionales</option>
              {practitioners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          {(locationFilter || insurerFilter) && (
            <span className={styles.filters}>
              {locationFilter}
              {insurerFilter}
            </span>
          )}

          <div id="agenda-toolbar-more" className={styles.secondary}>
            <ViewOptionsMenu {...viewOptions} />
            <a
              href={`/api/agenda/export?from=${exportFromKey}`}
              target="_blank"
              rel="noopener noreferrer"
              title="Exportar la semana a tu calendario (.ics)"
              className={buttonClassName({ variant: "ghost", className: styles.icsLink })}
            >
              .ics
            </a>
          </div>

          <span className={styles.grow2} aria-hidden="true" />

          {dayLock && <span className={styles.lockSlot}>{dayLock}</span>}
          {deskLink && (
            <span className={styles.deskSlot}>
              <Link
                href="/sala"
                aria-label="Abrir escritorio de Recepción"
                title="Abrir escritorio de Recepción"
                className={buttonClassName({ variant: "ghost", className: styles.deskLink })}
              >
                <IconClock size={16} />
                <span className={styles.deskText} aria-hidden="true">
                  Escritorio de Recepción
                </span>
              </Link>
            </span>
          )}

          <button
            type="button"
            data-agenda-more
            className={styles.moreBtn}
            aria-haspopup="dialog"
            aria-expanded={sheet === "more"}
            aria-label="Más opciones de la agenda"
            onPointerEnter={preloadSheets}
            onFocus={preloadSheets}
            onClick={() => open("more")}
          >
            <span aria-hidden="true">⋯</span>
          </button>
        </div>
      </div>

      {/* Chips en línea solo en escritorio alto (`.chipsRow`, ≥ 1024 × 900, como la tira de días): ahí sobra alto y
          la Secretaria filtra con un clic. En el resto, el botón «Profesionales (n)» con la hoja. */}
      {hasPros && (
        <div className={styles.chipsRow}>
          <span className={styles.chipsLabel} aria-hidden="true">
            Profesionales
          </span>
          <div className={styles.chipsScroll}>{practitionerChips}</div>
        </div>
      )}

      {(hiddenLabel || insurerHiddenLabel) && (
        <div className={styles.notices}>
          {hiddenLabel && (
            <div role="status" className={styles.hidden}>
              <span>{hiddenLabel}</span>
              <button type="button" onClick={onShowAll} className={styles.linkBtn}>
                Mostrar todos
              </button>
            </div>
          )}
          {insurerHiddenLabel && (
            <div role="status" className={styles.hidden}>
              <span>{insurerHiddenLabel}</span>
            </div>
          )}
        </div>
      )}

      {mounted.has("day") && onPickDay && (
        <AgendaDaySheet
          open={sheet === "day"}
          onClose={close}
          dayKey={dayKey}
          todayKey={todayKey ?? dayKey}
          counts={dayCounts ?? {}}
          dayLocks={dayLocks}
          onPick={(k) => {
            close();
            if (k !== dayKey) onPickDay(k);
          }}
        />
      )}
      {mounted.has("pros") && hasPros && (
        <AgendaProsSheet open={sheet === "pros"} onClose={close} title={prosLabel}>
          {practitionerChips}
        </AgendaProsSheet>
      )}
      {mounted.has("more") && (
        <AgendaMoreSheet
          open={sheet === "more"}
          onClose={close}
          segments={segments}
          segment={segment}
          onSegmentChange={onSegmentChange}
          modeState={modeState ?? null}
          dayLock={dayLock}
          filters={locationFilter || insurerFilter ? <>{locationFilter}{insurerFilter}</> : null}
          viewOptions={viewOptions}
          exportFromKey={exportFromKey}
          legend={legend}
          onDone={close}
        />
      )}
    </header>
  );
}

function Chevron() {
  return (
    <svg className={styles.chev} width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function UsersGlyph() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

const AR = "America/Argentina/Buenos_Aires";

/** «martes 10 de noviembre» (zona AR, sin la coma de `weekday: long` + `day`). */
export function agendaDayLong(anchor: Date): string {
  const weekday = anchor.toLocaleDateString("es-AR", { weekday: "long", timeZone: AR });
  const rest = anchor.toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: AR });
  return `${weekday} ${rest}`;
}

/** «mar 10» para la fila del celular (a 360 entran «Hoy», la fecha, «Profesionales (n)» y «⋯»). */
export function agendaDayShort(anchor: Date): string {
  const weekday = anchor.toLocaleDateString("es-AR", { weekday: "short", timeZone: AR }).replace(/\.$/, "");
  const day = anchor.toLocaleDateString("es-AR", { day: "numeric", timeZone: AR });
  return `${weekday} ${day}`;
}

/**
 * Título del Mes («noviembre de 2026»). Del día 15 al mediodía AR del mes del ancla: lejos de cualquier borde de mes
 * en cualquier zona del host (en Vercel el host es UTC; el 31 a la noche AR ya es el 1 del mes siguiente en UTC).
 */
export function agendaMonthTitle(anchor: Date): string {
  const mid = instantAt(`${dayKeyOf(anchor).slice(0, 7)}-15`, 12 * 60);
  return mid.toLocaleDateString("es-AR", { month: "long", year: "numeric", timeZone: AR });
}

const DAY_SEGMENTS: ReadonlySet<ViewSegment> = new Set(["day", "list", "reception"]);

/**
 * Navegación ‹ Hoy ›. Sin hooks: se exporta para probar el click en el árbol real sin jsdom. En Mes son ±1 mes (CF2,
 * A.4); en Semana ±1 semana; [MB2-AG] en las vistas de un día ±1 día si viene `onNavigateDays` (sin la tira de días,
 * E5) y, si no, semanas como antes. < 768 las flechas no se ven (`.navArrow`): swipe de día y calendario.
 */
export function AgendaNavGroup({
  segment,
  onNavigateWeeks,
  onNavigateMonths,
  onNavigateDays,
  onToday,
}: {
  segment: ViewSegment;
  onNavigateWeeks: (deltaWeeks: -1 | 1) => void;
  onNavigateMonths?: (deltaMonths: -1 | 1) => void;
  onNavigateDays?: (deltaDays: -1 | 1) => void;
  onToday: () => void;
}) {
  const month = segment === "month";
  const dayNav = !month && DAY_SEGMENTS.has(segment) ? onNavigateDays : undefined;
  const nav = month && onNavigateMonths ? onNavigateMonths : (dayNav ?? onNavigateWeeks);
  const unit = month ? "Mes" : dayNav ? "Día" : "Semana";
  return (
    <div className={`k-glass ${styles.pillGroup} ${styles.navGroup}`}>
      <button type="button" onClick={() => nav(-1)} aria-label={`${unit} anterior`} className={`${styles.navBtn} ${styles.navArrow}`}>
        <IconChevL size={14} />
      </button>
      <button type="button" onClick={onToday} className={`${styles.navBtn} ${styles.navBtnText}`}>
        Hoy
      </button>
      <button type="button" onClick={() => nav(1)} aria-label={`${unit} siguiente`} className={`${styles.navBtn} ${styles.navArrow}`}>
        <IconChevR size={14} />
      </button>
    </div>
  );
}

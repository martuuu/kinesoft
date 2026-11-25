"use client";

/**
 * Selector de horarios disponibles del modal de turno (B5.2 MOD-slots).
 *
 * Contrato con `index.tsx` (B5.1, "Contratos de la ola B5" en bpre-waves):
 *   <SlotPicker practitionerId serviceId dayKey locationId? patientId?
 *               insurerId? durationMin? value onChange onDayChange? />
 *   • `practitionerId` = un profesional o "any" (cualquiera habilitado).
 *   • `dayKey` = día AR "YYYY-MM-DD" a mostrar. El navegador ‹ Hoy › lo mueve
 *     y avisa con `onDayChange`; sin `onDayChange` el picker navega solo
 *     (estado interno sincronizado con la prop).
 *   • `value` = ISO del instante elegido (null = nada); `onChange(iso, pid)`
 *     devuelve el instante y el profesional (con "any", el del slot elegido:
 *     index lo usa para fijar el profesional del turno).
 *   • `practitionerLabels?` (opcional, AGREGADO por B5.2 sobre el contrato):
 *     nombre por id para el modo "any" y el "Primer turno libre". La
 *     respuesta de `listAvailableSlots` no trae nombres (sin PHI, la ve
 *     BILLING); sin el mapa se muestra "Profesional".
 *
 * Datos: `listAvailableSlots` (B3.3) con debounce y cancelación por secuencia
 * (`createSequencer`): una respuesta vieja nunca pisa la del día visible.
 *
 * Qué se puede elegir (`chipView` en `lib/slot-picker-state.ts`): libres
 * (resaltados), cupo completo (como sobreturno, con aviso) y paciente
 * superpuesto (con aviso); NO pasados ni el duplicado exacto (el índice único
 * parcial lo rechaza siempre). Para cargar fuera de grilla o retroactivo queda
 * la entrada manual de `schedule-section.tsx`.
 *
 * CF-U2 (§28 decisiones 2 y 3): encabezado «Horarios cada N min» con el paso
 * que rige (`slotStepHeader`: el server lo resuelve por profesional, CF-D6);
 * chip «Atiende otro servicio» elegible como sobreturno; el «Primer turno
 * libre» puede caer fuera de la grilla (paso 30 y `firstFree` en 15) y se
 * muestra igual, con aviso si queda elegido (`offGridPickTime`).
 *
 * GA WA2 (BK-U2, `ga-wa2-design.md` §C «Días con libres»): la tira de días va en TODOS los anchos (el «‹ Hoy ›» del
 * escritorio se fue) y cada chip dice «6 libres» / «Lleno» / «—» con una sola consulta por ventana de 14 días
 * (`listAvailableDays`, solo con un profesional puntual: en «cualquiera» los chips no cuentan). En el escritorio ‹ ›
 * pasan de a 7. Si el día elegido no tiene libres, «Próximo día con horarios: jue 12/11 →» lo lleva al próximo con
 * un toque; NO salta solo (el staff puede querer ese día igual, como sobreturno o a mano). La hora manual quedó
 * plegada detrás de «¿Otro horario? Cargalo a mano» (D-BK-1, `schedule-section.tsx`): los textos de acá la nombran
 * así en vez de «la fecha y hora de abajo», que ya no está a la vista.
 *
 * Accesibilidad: cada grilla es un `radiogroup` con roving tabindex (←→↑↓,
 * Home/End saltan los no elegibles); el estado de carga se anuncia en una
 * región `aria-live`. Fechas: todo en DayKey AR y `slot.time` del server; el
 * cliente no recalcula horas con el huso del navegador.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { listAvailableDays, listAvailableSlots } from "@/lib/availability-actions";
import { ServicesHintPath } from "./service-section";
import styles from "./booking-modal.module.css";
import {
  availableDaysQuery,
  dayAvailabilityView,
  deskPageOf,
  inStrip,
  nextDayTarget,
  pageStrip,
  stripChips,
  stripFor,
  type StripState,
} from "./day-chips";
import { servicesFixHint, type ServicesHintViewer } from "./services-hint";
import type {
  AnySlots,
  AvailableDay,
  ListSlotsResult,
  PractitionerSlots,
  StaffSlot,
} from "@/lib/availability-actions-types";
import { AGENDA_RULES_COPY } from "@/lib/agenda-rules-config";
import {
  SLOT_QUERY_DEBOUNCE_MS,
  anyRows,
  chipView,
  createSequencer,
  dayStripArrowTarget,
  dayStripTabStop,
  firstFreeView,
  groupByHour,
  offGridPickTime,
  slotStepHeader,
  moveRoving,
  nextDayWithFreeLabel,
  OTHER_TIME_CTA,
  rovingEntry,
  sanitizeDuration,
  slotQueryKey,
  summarizeSlots,
  todayDayKey,
  type ChipTone,
} from "@/lib/slot-picker-state";

export type SlotPickerProps = {
  practitionerId: string | "any";
  serviceId: string | null;
  dayKey: string;
  locationId?: string | null;
  patientId?: string | null;
  insurerId?: string | null;
  durationMin?: number;
  value: string | null /*iso*/;
  onChange: (iso: string, practitionerId: string) => void;
  onDayChange?: (dayKey: string) => void;
  /** Ver cabecera: agregado opcional de B5.2. */
  practitionerLabels?: Record<string, string>;
  /** CF4-NAV: quién lee el aviso «No atiende este servicio» (adónde lo manda, `servicesFixHint`). */
  viewer?: ServicesHintViewer | null;
};

type Load<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; data: T }
  | { status: "error"; error: string };

const GENERIC_ERROR = "No pudimos cargar los horarios. Probá de nuevo.";
/** GA WA2 (BK-U2, D-BK-1): la hora manual ya no está a la vista; se la nombra por su botón. */
const OFF_GRID_HINT = `Para cargar fuera de grilla, tocá «${OTHER_TIME_CTA}».`;

/**
 * Pide `listAvailableSlots` con debounce. `query` null = no pedir (falta la
 * práctica). La key estable evita re-pedir por identidad de objetos.
 */
function useSlots<T extends ListSlotsResult>(
  query: Parameters<typeof listAvailableSlots>[0] | null,
  key: string
): { state: Load<T>; retry: () => void } {
  const [state, setState] = useState<Load<T>>({ status: "idle" });
  const [nonce, setNonce] = useState(0);
  const seq = useRef(createSequencer());
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    const q = queryRef.current;
    if (!q) {
      seq.current.cancel();
      setState({ status: "idle" });
      return;
    }
    const s = seq.current;
    const n = s.next();
    setState({ status: "loading" });
    const t = setTimeout(() => {
      listAvailableSlots(q)
        .then((res) => {
          if (!s.isCurrent(n)) return;
          setState(res.ok ? { status: "ok", data: res.data as T } : { status: "error", error: res.error || GENERIC_ERROR });
        })
        .catch(() => {
          if (s.isCurrent(n)) setState({ status: "error", error: GENERIC_ERROR });
        });
    }, SLOT_QUERY_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      s.cancel();
    };
  }, [key, nonce]);

  const retry = useCallback(() => setNonce((x) => x + 1), []);
  return { state, retry };
}

/**
 * GA WA2 (BK-U2): la tira de días con libres (`listAvailableDays`), mismo debounce y secuencia que `useSlots`. Si
 * falla, los chips quedan sin conteo (no se muestra error: la grilla del día tiene el suyo y es la que importa).
 */
function useDays(query: Parameters<typeof listAvailableDays>[0] | null, key: string): AvailableDay[] | null {
  const [days, setDays] = useState<AvailableDay[] | null>(null);
  const seq = useRef(createSequencer());
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    const q = queryRef.current;
    const s = seq.current;
    setDays(null);
    if (!q) {
      s.cancel();
      return;
    }
    const n = s.next();
    const t = setTimeout(() => {
      listAvailableDays(q)
        .then((res) => {
          if (s.isCurrent(n)) setDays(res.ok ? res.data : null);
        })
        .catch(() => {
          if (s.isCurrent(n)) setDays(null);
        });
    }, SLOT_QUERY_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      s.cancel();
    };
  }, [key]);
  return days;
}

export function SlotPicker(props: SlotPickerProps) {
  const {
    practitionerId,
    serviceId,
    locationId,
    patientId,
    insurerId,
    durationMin,
    value,
    onChange,
    onDayChange,
    practitionerLabels,
    viewer = null,
  } = props;

  // "Hoy" AR al montar (el modal vive minutos, no días).
  const today = useMemo(() => todayDayKey(new Date()), []);
  const [day, setDay] = useState(props.dayKey);
  useEffect(() => setDay(props.dayKey), [props.dayKey]);

  const goTo = (next: string) => {
    setDay(next);
    onDayChange?.(next);
  };

  // GA WA2 (BK-U2): ventana de la tira. Se recalcula solo si el día elegido cae afuera (una celda lejana, «Usar» el
  // primer libre de otro día) o en la otra mitad del escritorio; ‹ › la mueven sin tocar el día elegido.
  const [strip, setStrip] = useState<StripState>(() => stripFor(props.dayKey, today));
  useEffect(() => {
    setStrip((cur) => {
      if (!inStrip(cur.start, day)) return stripFor(day, today);
      const page = deskPageOf(cur.start, day);
      return page === cur.page ? cur : { ...cur, page };
    });
  }, [day, today]);

  const labelOf = useCallback(
    (pid: string) => practitionerLabels?.[pid] ?? "Profesional",
    [practitionerLabels]
  );

  const dur = sanitizeDuration(durationMin);
  const daysQuery = availableDaysQuery({ practitionerId, serviceId, start: strip.start, locationId, patientId, durationMin: dur });
  const days = useDays(
    daysQuery,
    daysQuery ? [daysQuery.practitionerId, daysQuery.serviceId, daysQuery.from, daysQuery.locationId ?? "", daysQuery.patientId ?? "", dur ?? ""].join("|") : "none"
  );
  const nextFree = nextDayTarget(days, day);

  const base = { serviceId, dayKey: day, locationId, patientId, insurerId, durationMin: dur };
  const mainKey = slotQueryKey({ practitionerId, ...base });
  const main = useSlots<ListSlotsResult>(
    serviceId
      ? {
          practitionerId,
          serviceId,
          dayKey: day,
          locationId: locationId ?? null,
          patientId: patientId ?? null,
          insurerId: insurerId ?? null,
          durationMin: dur,
        }
      : null,
    mainKey
  );

  // "any": grilla completa de un profesional a pedido ("Ver horarios").
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => setExpanded(null), [practitionerId, serviceId, day]);
  const expKey = expanded ? slotQueryKey({ practitionerId: expanded, ...base }) : "none";
  const exp = useSlots<PractitionerSlots>(
    practitionerId === "any" && expanded && serviceId
      ? {
          practitionerId: expanded,
          serviceId,
          dayKey: day,
          locationId: locationId ?? null,
          patientId: patientId ?? null,
          insurerId: insurerId ?? null,
          durationMin: dur,
        }
      : null,
    expKey
  );

  return (
    <div
      data-slot-picker=""
      style={{
        border: "1px solid rgba(15,30,51,0.08)",
        borderRadius: "var(--r-sm)",
        background: "rgba(255,255,255,0.7)",
        padding: 10,
        display: "grid",
        // GA WA2 · ZF3 (ZG-1): columna `minmax(0, 1fr)` y `min-width: 0`. Con la columna implícita (`auto`) el ancho
        // mínimo de la grilla era el de su contenido más ancho: la tira de días del celular (14 chips de 72 px sin
        // achicar, `flex: none`) medía ~1100 px, la grilla crecía a eso y arrastraba a todo el modal (pestañas
        // cortadas, «Nuevo paciente» afuera, horarios corridos a la derecha). Así la tira scrollea ADENTRO de su ancho.
        gridTemplateColumns: "minmax(0, 1fr)",
        minWidth: 0,
        gap: 8,
      }}
    >
      {/* GA WA2 (BK-U2): la tira de días en todos los anchos; en el escritorio, 7 a la vez con ‹ ›. */}
      <DayChips
        day={day}
        today={today}
        onGo={goTo}
        strip={strip}
        onPage={(dir) => setStrip((cur) => pageStrip(cur, dir))}
        days={days}
      />
      {nextFree && <NextDayLink day={nextFree} onGo={goTo} />}

      {!serviceId ? (
        <Muted>Elegí una práctica para ver los horarios disponibles.</Muted>
      ) : (
        <>
          <LiveStatus state={main.state} onRetry={main.retry} />
          {main.state.status === "ok" && <StepHeader data={main.state.data} />}
          {main.state.status === "ok" &&
            (main.state.data.mode === "practitioner" ? (
              <PractitionerGrid
                data={main.state.data}
                value={value}
                onPick={onChange}
                insurerAsked={!!insurerId}
                viewer={viewer}
              />
            ) : (
              <AnyView
                data={main.state.data}
                today={today}
                labelOf={labelOf}
                value={value}
                insurerAsked={!!insurerId}
                onPick={(iso, pid) => onChange(iso, pid)}
                onUseFirstFree={(iso, pid, dayKey) => {
                  if (dayKey !== day) goTo(dayKey);
                  onChange(iso, pid);
                }}
                expanded={expanded}
                onExpand={(pid) => setExpanded((cur) => (cur === pid ? null : pid))}
                expandedState={exp.state}
                onRetryExpanded={exp.retry}
                viewer={viewer}
              />
            ))}
        </>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Piezas
// ─────────────────────────────────────────────────────────────────────────────

const navBtn: React.CSSProperties = {
  border: "1px solid rgba(15,30,51,0.1)",
  background: "#fff",
  color: "var(--navy-700)",
  borderRadius: 999,
  minWidth: 30,
  height: 28,
  padding: "0 10px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};

/** GA WA2 (BK-U2): «Próximo día con horarios: jue 12/11 →». Un toque lleva a ese día; no salta solo. */
export function NextDayLink({ day, onGo }: { day: string; onGo: (d: string) => void }) {
  return (
    <div>
      <button type="button" className={styles.nextDay} onClick={() => onGo(day)}>
        {nextDayWithFreeLabel(day)}
      </button>
    </div>
  );
}

function Chevron({ dir }: { dir: 1 | -1 }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={dir === 1 ? "m9 6 6 6-6 6" : "m15 6-6 6 6 6"} />
    </svg>
  );
}

/**
 * MB2-BOOK (C-MB2-SCR) + GA WA2 (BK-U2): la tira de días, en todos los anchos. Radiogroup con roving tabindex como la
 * grilla de horarios: ←/→ mueven y eligen. Cada chip suma «6 libres» / «Lleno» / «—» si llegó `days`. En el escritorio
 * se ve la mitad `strip.page` de la ventana (CSS con `data-page` / `data-desk`) y ‹ › (`onPage`) pasan de a 7; en el
 * celular se ven los 14 con scroll y ‹ › no están. Sin `strip`, la ventana sale del día elegido (como en MB2).
 */
export function DayChips({
  day,
  today,
  onGo,
  strip,
  onPage,
  days = null,
}: {
  day: string;
  today: string;
  onGo: (d: string) => void;
  strip?: StripState;
  onPage?: (dir: 1 | -1) => void;
  days?: ReadonlyArray<AvailableDay> | null;
}) {
  const s = strip ?? stripFor(day, today);
  const chips = stripChips(s.start, today);
  const byKey = new Map((days ?? []).map((d) => [d.dayKey, d]));
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // GA WA2 · ZF2 (ZB-1): un solo chip tabbable, y visible (`dayStripTabStop`): el elegido, o el primero de la mitad a la
  // vista si se paginó con ‹ › sin elegir.
  const tabStop = dayStripTabStop(chips, day, s.page);
  // ←/→ que cruzan a la otra mitad del escritorio: el chip destino está en `display: none` hasta que el padre corre
  // la mitad (un render después de `onGo`), así que `.focus()` en el acto no hacía nada y el foco se perdía. Se anota el
  // día pendiente y el efecto lo enfoca cuando el chip ya se ve (se reintenta en cada render hasta lograrlo).
  const focusPending = useRef<string | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const want = focusPending.current;
    if (!want) return;
    const el = refs.current[chips.findIndex((c) => c.key === want)];
    // Si la persona ya se fue a otro lado (el foco no está en la tira ni perdido en el body), no se le roba.
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const lost = !active || active === document.body || !!groupRef.current?.contains(active);
    if (!el || !lost) {
      focusPending.current = null;
      return;
    }
    el.focus();
    if (typeof document !== "undefined" && document.activeElement === el) focusPending.current = null;
  });
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = dayStripArrowTarget(e.key, i, chips.length);
    if (next === null) return;
    e.preventDefault();
    focusPending.current = chips[next].key;
    refs.current[next]?.focus();
    onGo(chips[next].key);
  };
  return (
    <div className={styles.dayStrip}>
      {onPage && (
        <button type="button" className={styles.dayPage} onClick={() => onPage(-1)} aria-label="Semana anterior">
          <Chevron dir={-1} />
        </button>
      )}
      <div ref={groupRef} role="radiogroup" aria-label="Día" className={styles.dayChips} data-page={s.page}>
        {chips.map((c, i) => {
          const on = c.key === day;
          const avail = dayAvailabilityView(byKey.get(c.key));
          return (
            <button
              key={c.key}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={avail ? `${c.label}, ${avail.aria}` : c.label}
              tabIndex={i === tabStop ? 0 : -1}
              className={styles.dayChip}
              data-desk={c.desk}
              onClick={() => onGo(c.key)}
              onKeyDown={(e) => onKey(e, i)}
            >
              <span className={styles.dayChipTop} aria-hidden="true">
                {c.top}
              </span>
              <span className={styles.dayChipBottom} aria-hidden="true">
                {c.bottom}
              </span>
              {/* Siempre el renglón (vacío mientras carga): que los chips no cambien de alto al llegar el conteo. */}
              <span className={styles.dayChipFree} data-tone={avail?.tone ?? "none"} aria-hidden="true">
                {avail?.text ?? "\u00a0"}
              </span>
            </button>
          );
        })}
      </div>
      {onPage && (
        <button type="button" className={styles.dayPage} onClick={() => onPage(1)} aria-label="Semana siguiente">
          <Chevron dir={1} />
        </button>
      )}
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: "var(--navy-300)", lineHeight: 1.45 }}>{children}</div>;
}

function Warn({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 12,
        color: "var(--warn-fg)",
        background: "var(--warn-bg)",
        borderRadius: 8,
        padding: "6px 8px",
        lineHeight: 1.4,
      }}
    >
      {children}
    </div>
  );
}

/** CF-U2: «Horarios cada N min» (o «según cada profesional»). Exportado para el render test. */
export function StepHeader({ data }: { data: ListSlotsResult }) {
  const text = slotStepHeader(data);
  if (!text) return null;
  return <div style={{ fontSize: 11, fontWeight: 700, color: "var(--navy-500)", letterSpacing: 0.2 }}>{text}</div>;
}

function LiveStatus({ state, onRetry }: { state: Load<unknown>; onRetry: () => void }) {
  return (
    <div aria-live="polite" role="status">
      {state.status === "loading" && <Muted>Buscando horarios…</Muted>}
      {state.status === "error" && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--danger-fg)" }}>
          <span>{state.error}</span>
          <button type="button" style={{ ...navBtn, height: 24, fontSize: 12 }} onClick={onRetry}>
            Reintentar
          </button>
        </div>
      )}
    </div>
  );
}

/** Exportado para el render test (CF-U2). */
export function PractitionerGrid({
  data,
  value,
  onPick,
  insurerAsked,
  viewer = null,
}: {
  data: PractitionerSlots;
  value: string | null;
  onPick: (iso: string, practitionerId: string) => void;
  insurerAsked: boolean;
  /** CF4-NAV: ver `servicesFixHint` (sin visor, el texto de siempre sin link). */
  viewer?: ServicesHintViewer | null;
}) {
  const summary = summarizeSlots(data.slots);
  const lock = data.dayLockState;
  const offGrid = offGridPickTime(value, data);
  return (
    <div style={{ display: "grid", gap: 6 }}>
      {!data.serviceEnabled && (
        <Warn>
          No atiende este servicio — habilitalo en{" "}
          <ServicesHintPath hint={servicesFixHint(viewer, data.practitionerId)} />.
        </Warn>
      )}
      {insurerAsked && !data.acceptsInsurer && <Warn>Este profesional no atiende la cobertura del paciente.</Warn>}
      {data.slots.length === 0 ? (
        <Muted>
          {lock.status === "locked"
            ? `Día bloqueado${lock.detail ? `: ${lock.detail}` : ""}. ${OFF_GRID_HINT}`
            : `Sin horario de atención este día. ${OFF_GRID_HINT}`}
        </Muted>
      ) : (
        <>
          {lock.status === "partial" && (
            <Muted>Parte del día está bloqueada{lock.detail ? ` (${lock.detail})` : ""}.</Muted>
          )}
          <ChipGroup
            slots={data.slots}
            value={value}
            onPick={(iso) => onPick(iso, data.practitionerId)}
            label="Horarios del día"
            byHour
          />
          {offGrid && (
            <Muted>
              Elegiste las {offGrid}, fuera de la grilla de cada {data.stepMin} min: se valida al confirmar.
            </Muted>
          )}
          <Muted>
            {summary.free === 0
              ? "No quedan horarios libres este día."
              : `${summary.free} ${summary.free === 1 ? "horario libre" : "horarios libres"}`}
            {data.isFallbackSchedule ? " · horario heredado del consultorio" : ""}
          </Muted>
          <Legend
            showConflict={summary.conflict > 0}
            showFull={summary.full > 0}
            showOtherService={summary.otherService > 0}
          />
        </>
      )}
    </div>
  );
}

/** Exportado para el render test (CF-U2). */
export function AnyView({
  data,
  today,
  labelOf,
  value,
  insurerAsked,
  onPick,
  onUseFirstFree,
  expanded,
  onExpand,
  expandedState,
  onRetryExpanded,
  viewer = null,
}: {
  data: AnySlots;
  today: string;
  labelOf: (pid: string) => string;
  value: string | null;
  insurerAsked: boolean;
  onPick: (iso: string, pid: string) => void;
  onUseFirstFree: (iso: string, pid: string, dayKey: string) => void;
  expanded: string | null;
  onExpand: (pid: string) => void;
  expandedState: Load<PractitionerSlots>;
  onRetryExpanded: () => void;
  /** CF4-NAV: se pasa a la grilla expandida (aviso «No atiende este servicio»). */
  viewer?: ServicesHintViewer | null;
}) {
  const rows = anyRows(data, labelOf);
  const ff = firstFreeView(data, today, labelOf);
  // CF-U2: con pasos distintos el encabezado dice «según cada profesional»; cada fila muestra el suyo.
  const mixedSteps = new Set(rows.map((r) => r.stepMin)).size > 1;
  if (rows.length === 0) {
    return (
      <Muted>
        {insurerAsked
          ? "Ningún profesional ofrece esta práctica con la cobertura del paciente."
          : "Ningún profesional tiene habilitada esta práctica."}
      </Muted>
    );
  }
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {ff ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 8px",
            borderRadius: 8,
            background: "rgba(31,79,190,0.08)",
            fontSize: 12,
            color: "var(--sky-800)",
            fontWeight: 600,
          }}
        >
          <span style={{ flex: 1 }}>{ff.text}</span>
          <button
            type="button"
            style={{ ...navBtn, height: 24, fontSize: 12 }}
            aria-pressed={value === ff.iso}
            onClick={() => onUseFirstFree(ff.iso, ff.practitionerId, ff.dayKey)}
          >
            {value === ff.iso ? "Elegido" : "Usar"}
          </button>
        </div>
      ) : (
        <Muted>Nadie tiene un hueco libre en los próximos días.</Muted>
      )}

      {/* Lista (no radiogroup): cada fila puede abrir su propia grilla, que
          sí es un radiogroup, y los radiogroups no se anidan. */}
      <div style={{ display: "grid", gap: 4 }}>
        {rows.map((r) => {
          return (
            <div key={r.practitionerId} style={{ display: "grid", gap: 4 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32 }}>
                <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: "var(--navy-900)", minWidth: 0 }}>
                  {r.label}
                  {mixedSteps && (
                    <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 500, color: "var(--navy-500)" }}>
                      · cada {r.stepMin} min
                    </span>
                  )}
                  {r.isFirstFree && (
                    <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, color: "var(--sky-700)" }}>
                      · primer libre
                    </span>
                  )}
                </span>
                {r.firstSlot ? (
                  <FirstSlotChip slot={r.firstSlot} value={value} onPick={(iso) => onPick(iso, r.practitionerId)} />
                ) : (
                  <span style={{ fontSize: 12, color: "var(--navy-300)" }}>Sin horarios libres</span>
                )}
                <span style={{ fontSize: 11, color: "var(--navy-300)", minWidth: 56, textAlign: "right" }}>
                  {r.availableCount} {r.availableCount === 1 ? "libre" : "libres"}
                </span>
                <button
                  type="button"
                  style={{ ...navBtn, height: 24, fontSize: 12 }}
                  aria-expanded={expanded === r.practitionerId}
                  onClick={() => onExpand(r.practitionerId)}
                >
                  {expanded === r.practitionerId ? "Ocultar" : "Ver horarios"}
                </button>
              </div>
              {expanded === r.practitionerId && (
                <div style={{ paddingLeft: 8, borderLeft: "2px solid var(--sky-200)", display: "grid", gap: 6 }}>
                  <LiveStatus state={expandedState} onRetry={onRetryExpanded} />
                  {expandedState.status === "ok" && (
                    <PractitionerGrid
                      data={expandedState.data}
                      value={value}
                      onPick={onPick}
                      insurerAsked={insurerAsked}
                      viewer={viewer}
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Legend({
  showConflict,
  showFull,
  showOtherService = false,
}: {
  showConflict: boolean;
  showFull: boolean;
  showOtherService?: boolean;
}) {
  if (!showConflict && !showFull && !showOtherService) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 11, color: "var(--navy-500)" }}>
      {showFull && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Swatch tone="full" /> Cupo completo (sobreturno)
        </span>
      )}
      {showOtherService && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Swatch tone="full" /> {AGENDA_RULES_COPY.otherServiceLine} (sobreturno)
        </span>
      )}
      {showConflict && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Swatch tone="conflict" /> El paciente ya tiene un turno
        </span>
      )}
    </div>
  );
}

function Swatch({ tone }: { tone: ChipTone }) {
  const s = chipStyle(tone, false);
  return <span aria-hidden style={{ width: 12, height: 12, borderRadius: 4, ...s, padding: 0 }} />;
}

function chipStyle(tone: ChipTone, selected: boolean): React.CSSProperties {
  if (selected) {
    return { background: "var(--sky-700)", color: "#fff", border: "1px solid var(--sky-700)" };
  }
  switch (tone) {
    case "free":
      return { background: "#fff", color: "var(--sky-800)", border: "1px solid var(--sky-300)" };
    case "full":
      return { background: "var(--warn-bg)", color: "var(--warn-fg)", border: "1px solid var(--warn-border)" };
    case "conflict":
      // Borde punteado: canal no cromático para "el paciente ya tiene turno".
      return { background: "var(--warn-bg)", color: "var(--warn-fg)", border: "1px dashed var(--warn-fg)" };
    case "blocked":
      return {
        background: "rgba(15,30,51,0.04)",
        color: "var(--navy-200)",
        border: "1px solid transparent",
        textDecoration: "line-through",
      };
  }
}

/** Grilla de chips de un día (un radiogroup), opcionalmente por fila de hora. */
function ChipGroup({
  slots,
  value,
  onPick,
  label,
  byHour,
}: {
  slots: StaffSlot[];
  value: string | null;
  onPick: (iso: string) => void;
  label: string;
  byHour?: boolean;
}) {
  const views = slots.map(chipView);
  const selectable = views.map((v) => v.selectable);
  const selectedIndex = slots.findIndex((s) => s.iso === value);
  const entry = rovingEntry(selectable, selectedIndex);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      if (selectable[i]) onPick(slots[i].iso);
      return;
    }
    const next = moveRoving(selectable, i, e.key);
    if (next == null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    // Patrón radio: mover con flechas también selecciona.
    onPick(slots[next].iso);
  };

  const chip = (s: StaffSlot, i: number) => {
    const v = views[i];
    const selected = i === selectedIndex;
    const hint = v.hint ?? undefined;
    return (
      <button
        key={s.iso}
        ref={(el) => {
          refs.current[i] = el;
        }}
        type="button"
        role="radio"
        aria-checked={selected}
        aria-disabled={!v.selectable || undefined}
        aria-label={[s.time, v.occupancy ? `ocupación ${v.occupancy}` : null, v.hint].filter(Boolean).join(", ")}
        title={hint}
        tabIndex={i === entry ? 0 : -1}
        onClick={() => v.selectable && onPick(s.iso)}
        onKeyDown={(e) => onKey(e, i)}
        // MB2-BOOK: medidas en `.slotChip` (44 px en la grilla de 3 columnas del celular); acá solo el tono.
        className={styles.slotChip}
        style={{
          ...chipStyle(v.tone, selected),
          cursor: v.selectable ? "pointer" : "not-allowed",
        }}
      >
        {s.time}
        {v.occupancy && <span style={{ fontSize: 10, fontWeight: 500, opacity: 0.8 }}>{v.occupancy}</span>}
        {/* CF-U2: canal no cromático (mismo tono que el cupo completo): la nota en texto. ZB M8: corta; el texto
            completo va en `aria-label`/`title` (hint) y en la leyenda. aria-hidden para no leerla dos veces. */}
        {v.note && (
          <span aria-hidden style={{ fontSize: 10, fontWeight: 500 }}>
            {v.note}
          </span>
        )}
      </button>
    );
  };

  if (!byHour) {
    return (
      <div role="radiogroup" aria-label={label} className={styles.slotHour}>
        {slots.map(chip)}
      </div>
    );
  }
  let i = 0;
  // MB2-BOOK: `.slotGroup` = filas por hora con tope de 220 px en el escritorio (156 en el escritorio chico, C-MB2-D);
  // en el celular las filas se disuelven (`display: contents`) en una grilla pareja de 3 columnas sin tope.
  return (
    <div role="radiogroup" aria-label={label} className={styles.slotGroup}>
      {groupByHour(slots).map((g) => (
        <div key={g.hour} className={styles.slotHour}>
          {g.slots.map((s) => chip(s, i++))}
        </div>
      ))}
    </div>
  );
}

/** Primer hueco de un profesional en el modo "any": botón simple con
 *  `aria-pressed` (siempre elegible: `firstSlot` ya filtra libres sin
 *  conflicto del paciente). */
function FirstSlotChip({ slot, value, onPick }: { slot: StaffSlot; value: string | null; onPick: (iso: string) => void }) {
  const v = chipView(slot);
  const selected = slot.iso === value;
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Primer horario libre ${slot.time}${v.occupancy ? `, ocupación ${v.occupancy}` : ""}`}
      title={v.hint ?? undefined}
      onClick={() => v.selectable && onPick(slot.iso)}
      style={{
        ...chipStyle(v.tone, selected),
        borderRadius: 999,
        padding: "4px 9px",
        fontSize: 12,
        fontWeight: 600,
        fontVariantNumeric: "tabular-nums",
        cursor: "pointer",
      }}
    >
      {slot.time}
    </button>
  );
}

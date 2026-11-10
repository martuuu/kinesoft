"use client";

import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { localToARIso, toARMinutes } from "@/lib/datetime-ar";
import {
  buildSlots,
  slotLabel,
  slotOf,
  coveredSlots,
  roomNameOf,
  type BookingDTO,
} from "../agenda-utils";
import type { AgendaHighlight } from "@/lib/agenda-highlight";
import { BookingCard, WaitingPulseContext, type BookingCardSizing } from "../grid/booking-card";
import { animatedPulseIds } from "@/lib/agenda-client-state";
import { BLOCKED_STRIPES, LockIcon } from "../grid/unavailable-overlay";
import { denseOverflow, overflowButtonText, visibleSlotWindow } from "@/lib/agenda-slot-helpers";
import { normalizeSlotMinutes, type AgendaSlotMinutes } from "@/lib/tenant-settings-constants";
import viewStyles from "./views.module.css";

/** Iniciales por profesional (solo con más de uno en pantalla; ver `BookingCard`). */
export type PractitionerInitialsMap = Readonly<Record<string, { initials: string; name: string }>>;

/** SR: catálogo de salas → nombre. El caller lo pasa solo cuando la sala aporta (`showRoomOnCards`). */
export type RoomNameMap = Readonly<Record<string, { name: string }>>;

/** Sala de la card (SR-U5a): null sin catálogo o sin sala; una sala fuera del catálogo llega como "Sala archivada" (agenda-client, `withArchivedRooms`). */
function cardRoom(roomById: RoomNameMap | null, b: BookingDTO): { name: string } | null {
  const name = roomNameOf(roomById, b);
  return name ? { name } : null;
}

/**
 * Day timeline — one row per SLOT (60, 30 or 15 minutes: `Tenant.agendaSlotMinutes`, or the user's zoom if chosen),
 * cards laid out IN FLOW.
 *
 * Turnos are bucketed into the slot they start in and rendered in a wrapping
 * flex row, so the row grows to fit them instead of cards being absolutely
 * positioned by time (that positioning made cards from adjacent slots overlap
 * and bleed across the gridlines). At 30-minute granularity a 13:30 turno gets
 * its own labelled row instead of being folded into 13:00.
 *
 * Width: up to MAX_PER_ROW across, each capped at CARD_MAX so one or two
 * turnos don't stretch into unreadable banners; text truncates instead.
 *
 * B4.3: filas bloqueadas (candado / bloqueo de horario) con fondo rayado,
 * candado y motivo, igual que la vista Por profesional. Como el Día mezcla a
 * todos los profesionales visibles, una fila se raya solo si está bloqueada
 * para TODOS (`blockedRows` de `lib/agenda-client-state`); `dayLocked` raya el
 * día entero. El click en una fila rayada igual abre el alta: el modal avisa y
 * pide confirmarlo como sobreturno (decisión 1 de B-pre), como hacía antes.
 *
 * S19e (Planes, ES3): el chip y "Fuera de plan" son de la card (S19a). Acá,
 * con resaltado activo (servicio, plan o suelto) las cards que coinciden van
 * primero en la fila y el "+N más" dice cuántas resaltadas o "Fuera de plan"
 * esconde (`denseOverflow` de `grid/slot-cell`, compartido con Por
 * profesional): con 10+ turnos en una franja del gimnasio, lo resaltado no
 * puede quedar oculto. Sin resaltado el orden sigue siendo por hora.
 */
/**
 * [AS-2g] Alto mínimo de fila del Día por minutos de fila (plan §23.8).
 * [MB2-AG] E5 / C-MB2-D: 36 px por media hora en escritorio (antes 44): a 1366×625 se veían ~4 h y el contrato pide
 * ≥ 6 (≥ 5 a 1024×625). La fila de 15' baja a 20 (media fila de 30, con la hora de 10 px que entra). La de 60 queda en
 * 58 (ya es más densa que 2 × 36). En tablet el CSS lo sube a 44 (`.dayRow`, target táctil) y en el celular la hora
 * de la fila ya mide 44 (`.slotLabel`). Va como variable (`--day-row-min`) porque un `minHeight` inline no se pisa
 * desde una media query.
 */
const DAY_ROW_COMFORTABLE: Readonly<Record<AgendaSlotMinutes, number>> = { 60: 58, 30: 36, 15: 20 };
const DAY_ROW_COMPACT: Readonly<Record<AgendaSlotMinutes, number>> = { 60: 44, 30: 30, 15: 18 };
const MAX_PER_ROW = 5;
const CARD_MIN = 186;
/** [MB2-AG] R-MB-04: tope de la card que crece (antes 280 con base fija de 1/5: ~228 px a 1366 y nombres cortados). */
const CARD_MAX = 420;
const CARD_GAP = 8;
/** Cards shown per slot before the "+N" reveal (2 full rows). */
const COLLAPSED_LIMIT = MAX_PER_ROW * 2;
/**
 * [MB2-AG] R-MB-04: ancho FLUIDO. Antes base 1/5 del ancho sin crecer (`flexGrow: 0`): a 1366 cada card medía ~228 px
 * fijos, cortaba «Agustina Ferná…» y dejaba el 60 % de la fila vacío. Ahora arranca en 240, crece a repartir la fila
 * y se corta en 420 (un turno solo no se vuelve una franja ilegible de 1000 px); bajan de renglón cuando no entran.
 */
const timelineCardSizing: BookingCardSizing = {
  flexBasis: 240,
  flexGrow: 1,
  flexShrink: 1,
  minWidth: CARD_MIN,
  maxWidth: CARD_MAX,
};

export function TimelineView({
  bookings,
  dayKey,
  onCreate,
  onEdit,
  density,
  businessHours,
  highlight,
  practitionerById = null,
  now,
  blockedRows = null,
  dayLocked = null,
  roomById = null,
}: {
  bookings: BookingDTO[];
  // AR date key ("YYYY-MM-DD") of the day this timeline is showing. Used to
  // build the create-slot instant in AR wall-clock, so clicking an empty
  // slot opens the modal on the *viewed* day at the *viewed* time.
  dayKey: string;
  onCreate: (iso: string) => void;
  onEdit: (b: BookingDTO) => void;
  density: "comfortable" | "compact";
  businessHours: { start: number; end: number; slotMinutes: number };
  /** Resaltado de la leyenda (`lib/agenda-highlight.ts`): las cards que coinciden se levantan, el resto se atenúa. */
  highlight: AgendaHighlight | null;
  /** B4.3: iniciales en las cards (null = un solo profesional en pantalla). */
  practitionerById?: PractitionerInitialsMap | null;
  /** B4.3: reloj de la agenda (se refresca cada minuto). */
  now?: Date;
  /** B4.3: minuto de inicio de fila → motivo, para las filas bloqueadas para todos. */
  blockedRows?: ReadonlyMap<number, string | null> | null;
  /** B4.3: día entero bloqueado (motivo en `detail`). */
  dayLocked?: { detail: string | null } | null;
  /**
   * SR-U6: salas para la card ("· Consultorio 2"). null/ausente = sin sala en
   * las cards (consultorio sin salas, una sola sala o filtro de sala activo):
   * markup idéntico al de antes de SR.
   */
  roomById?: RoomNameMap | null;
}) {
  const { start, end } = businessHours;
  // [AS-2g] 60/30/15 (`normalizeSlotMinutes`, desconocido = 60). El caller ya resolvió la fila efectiva del usuario.
  const slotMinutes = normalizeSlotMinutes(businessHours.slotMinutes);
  const cardExtras = { practitionerById, now, roomById };
  // Sub-hour rows multiply the row count, so they get a shorter minimum height to keep the day scannable without
  // doubling (or quadrupling) the page length. Bajo 768 la hora de la fila (`.slotLabel`) ya lleva la fila a 44.
  const ROW_MIN = (density === "compact" ? DAY_ROW_COMPACT : DAY_ROW_COMFORTABLE)[slotMinutes];

  const { slots, bySlot, before, after, ongoing } = useMemo(() => {
    const slots = buildSlots(start, end, slotMinutes);
    const bySlot = new Map<number, BookingDTO[]>();
    const before: BookingDTO[] = [];
    const after: BookingDTO[] = [];
    /** slot → names of turnos that started earlier and still run through it. */
    const ongoing = new Map<number, string[]>();

    for (const b of bookings) {
      const mins = toARMinutes(b.scheduledFor);
      const { slot, outOfRange } = slotOf(mins, slots, slotMinutes);
      if (outOfRange === "before") before.push(b);
      else if (outOfRange === "after") after.push(b);
      else {
        const list = bySlot.get(slot);
        if (list) list.push(b);
        else bySlot.set(slot, [b]);
        // Mark the rows this turno keeps occupying, so they don't read as free.
        for (const s of coveredSlots(mins, b.durationMin, slots, slotMinutes)) {
          ongoing.set(s, [...(ongoing.get(s) ?? []), b.patientName]);
        }
      }
    }
    const byTime = (a: BookingDTO, z: BookingDTO) => a.scheduledFor.localeCompare(z.scheduledFor);
    for (const list of bySlot.values()) list.sort(byTime);
    before.sort(byTime);
    after.sort(byTime);
    return { slots, bySlot, before, after, ongoing };
  }, [bookings, start, end, slotMinutes]);

  // G3 (PF1.1): las filas vacías de los bordes (fuera de turnos ± 1 h) se pliegan. A 1366×768 la grilla de 08 a 22
  // con la mitad de abajo vacía ocupaba la mitad del alto útil. Un click las vuelve a mostrar (alta en franja vacía).
  const [showAllRows, setShowAllRows] = useState(false);
  const rowWindow = useMemo(
    () => visibleSlotWindow(slots, [...bySlot.keys(), ...ongoing.keys()], slotMinutes),
    [slots, bySlot, ongoing, slotMinutes]
  );
  // [HF-2a] D-HF5: de todo el día, solo los 12 que más esperan laten (el resto, punto fijo).
  const pulseIds = useMemo(() => animatedPulseIds(bookings, now ?? new Date()), [bookings, now]);
  const from = showAllRows ? 0 : rowWindow.from;
  const to = showAllRows ? slots.length - 1 : rowWindow.to;
  const foldButton = (a: number, b: number) => (
    <button
      type="button"
      onClick={() => setShowAllRows(true)}
      data-fold
      className={viewStyles.dayFold}
      style={{
        display: "block",
        width: "100%",
        padding: "6px 0 6px 56px",
        border: "none",
        borderTop: "1px solid rgba(15,30,51,0.07)",
        background: "transparent",
        textAlign: "left",
        fontSize: 11.5,
        fontWeight: 600,
        color: "var(--sky-700)",
        cursor: "pointer",
      }}
    >
      Ver {slotLabel(slots[a])}–{slotLabel(slots[b] + slotMinutes)} (sin turnos)
    </button>
  );

  return (
    <WaitingPulseContext.Provider value={pulseIds}>
    <Card style={{ padding: 14, height: "100%", display: "flex", flexDirection: "column" }}>
      <div className="k-scroll" style={{ flex: 1, overflowY: "auto" }}>
        {before.length > 0 && (
          <OutOfRangeRow label="Antes del horario" items={before} onEdit={onEdit} highlight={highlight} compact={density === "compact"} {...cardExtras} />
        )}

        {from > 0 && foldButton(0, from - 1)}

        {slots.map((slot, i) => {
          if (i < from || i > to) return null;
          const blocked = !!dayLocked || (blockedRows?.has(slot) ?? false);
          const prevBlocked = i > 0 && (!!dayLocked || (blockedRows?.has(slots[i - 1]) ?? false));
          return (
          <SlotRow
            key={slot}
            slot={slot}
            blocked={blocked}
            blockLabel={
              blocked && !prevBlocked
                ? (dayLocked ? dayLocked.detail : blockedRows?.get(slot) ?? null) || "Bloqueado"
                : null
            }
            {...cardExtras}
            items={bySlot.get(slot) ?? []}
            ongoingNames={ongoing.get(slot) ?? []}
            dayKey={dayKey}
            onCreate={onCreate}
            onEdit={onEdit}
            highlight={highlight}
            compact={density === "compact"}
            rowMin={ROW_MIN}
            slotMinutes={slotMinutes}
          />
          );
        })}

        {to < slots.length - 1 && foldButton(to + 1, slots.length - 1)}

        {after.length > 0 && (
          <OutOfRangeRow label="Después del horario" items={after} onEdit={onEdit} highlight={highlight} compact={density === "compact"} {...cardExtras} />
        )}
      </div>
    </Card>
    </WaitingPulseContext.Provider>
  );
}

function SlotRow({
  slot,
  items,
  ongoingNames,
  dayKey,
  onCreate,
  onEdit,
  highlight,
  compact,
  rowMin,
  slotMinutes,
  blocked = false,
  blockLabel = null,
  practitionerById = null,
  now,
  roomById = null,
}: {
  slot: number;
  items: BookingDTO[];
  ongoingNames: string[];
  dayKey: string;
  onCreate: (iso: string) => void;
  onEdit: (b: BookingDTO) => void;
  highlight: AgendaHighlight | null;
  compact: boolean;
  rowMin: number;
  slotMinutes: AgendaSlotMinutes;
  blocked?: boolean;
  /** Texto del motivo, solo en la primera fila de un tramo bloqueado. */
  blockLabel?: string | null;
  practitionerById?: PractitionerInitialsMap | null;
  now?: Date;
  roomById?: RoomNameMap | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const label = slotLabel(slot);
  const createIso = localToARIso(`${dayKey}T${label}`);
  const create = () => onCreate(createIso);

  const overflow = denseOverflow(items, COLLAPSED_LIMIT, expanded, highlight, now);
  const { shown, hidden } = overflow;
  const more = overflowButtonText(overflow, highlight != null, `a las ${label}`);
  // Sub-hour rows: the :30 label is muted so the hour still reads as the anchor. [AS-2g] A 15' la hora va en negrita
  // y las :15/:45 más tenues que la :30 (cuatro etiquetas iguales por hora saturaban la columna).
  // T3-Z (M7): la jerarquía se hace con token + peso + tamaño, no con alfas: rgba(…,0.2)/0.28 sobre blanco quedaban
  // ~1,6:1 y no se leían. Con filas de 30/15 la hora en punto es navy-500 600; la :30 navy-300 400; las :15/:45
  // navy-300 al 75 % y 10 px (siguen legibles, pero no compiten con la hora). Con filas de 60 no hay jerarquía que
  // marcar y la etiqueta queda como estaba (navy-300).
  const isHalfLabel = slotMinutes !== 60 && slot % 60 !== 0;
  const subHour = slotMinutes !== 60;
  const quarterLabel = isHalfLabel && slot % 30 !== 0;
  const labelColor = !isHalfLabel && subHour ? "var(--navy-500)" : "var(--navy-300)";
  const labelWeight = !isHalfLabel ? (subHour ? 600 : undefined) : 400;

  return (
    <div
      className={viewStyles.dayRow}
      style={{
        display: "flex",
        alignItems: "stretch",
        gap: 8,
        ["--day-row-min" as string]: `${rowMin}px`,
        borderTop: isHalfLabel ? "1px dashed rgba(15,30,51,0.05)" : "1px solid rgba(15,30,51,0.07)",
        padding: "5px 0",
        background: blocked ? BLOCKED_STRIPES : undefined,
      }}
      data-blocked={blocked || undefined}
      title={blocked ? `Bloqueado${blockLabel && blockLabel !== "Bloqueado" ? `: ${blockLabel}` : ""}` : undefined}
    >
      {/* The label itself creates at this slot — it used to be a dead strip. */}
      <button
        onClick={create}
        aria-label={`Nuevo turno ${label}`}
        className={`k-mono ${viewStyles.slotLabel}`}
        style={{
          width: 48,
          flexShrink: 0,
          alignSelf: "flex-start",
          paddingTop: 3,
          border: "none",
          background: "transparent",
          textAlign: "left",
          cursor: "pointer",
          fontSize: quarterLabel ? 10 : 11,
          fontWeight: labelWeight,
          color: labelColor,
          opacity: quarterLabel ? 0.75 : undefined,
        }}
      >
        {label}
      </button>

      {items.length === 0 ? (
        <button
          onClick={create}
          aria-label={`Nuevo turno ${label}`}
          style={{
            flex: 1,
            border: "none",
            background: "transparent",
            borderRadius: 10,
            cursor: "pointer",
            minHeight: rowMin - 10,
            display: "flex",
            alignItems: "center",
            paddingLeft: 4,
          }}
        >
          {blockLabel && <BlockedHint label={blockLabel} />}
          {ongoingNames.length > 0 && <OngoingHint names={ongoingNames} />}
        </button>
      ) : (
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexWrap: "wrap", gap: CARD_GAP, alignItems: "flex-start" }}>
          {blockLabel && <BlockedHint label={blockLabel} />}
          {shown.map((b) => (
            <BookingCard
              key={b.id}
              b={b}
              onEdit={onEdit}
              highlight={highlight}
              compact={compact}
              sizing={timelineCardSizing}
              className={viewStyles.dayCard}
              showEnd
              practitioner={practitionerById?.[b.practitionerId] ?? null}
              room={cardRoom(roomById, b)}
              now={now}
            />
          ))}

          {hidden > 0 && (
            <button
              onClick={() => setExpanded(true)}
              aria-label={more.ariaLabel}
              data-overflow-matches={overflow.hiddenMatches > 0 ? overflow.hiddenMatches : undefined}
              data-overflow-out-of-plan={overflow.hiddenOutOfPlan > 0 ? overflow.hiddenOutOfPlan : undefined}
              data-overflow-waiting={overflow.hiddenWaiting > 0 ? overflow.hiddenWaiting : undefined}
              style={{
                alignSelf: "center",
                border: "1px solid rgba(31,79,190,0.25)",
                background: "rgba(31,79,190,0.06)",
                color: "var(--sky-700)",
                borderRadius: 10,
                padding: "6px 12px",
                fontSize: 11.5,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {more.text}
            </button>
          )}
          {expanded && items.length > COLLAPSED_LIMIT && (
            <button
              onClick={() => setExpanded(false)}
              style={{
                alignSelf: "center",
                border: "none",
                background: "transparent",
                color: "var(--navy-400)",
                fontSize: 11.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Ver menos
            </button>
          )}

          {ongoingNames.length > 0 && <OngoingHint names={ongoingNames} />}

          {/* Leftover space still creates a turno here. Capped so it can't wrap
              into a full-width invisible strip under the cards. */}
          <button
            onClick={create}
            aria-label={`Nuevo turno ${label}`}
            className={viewStyles.slotFiller}
            style={{
              flex: `1 1 40px`,
              maxWidth: CARD_MAX,
              minHeight: 26,
              border: "none",
              background: "transparent",
              borderRadius: 10,
              cursor: "pointer",
            }}
          />
        </div>
      )}
    </div>
  );
}

/** Candado + motivo al inicio de un tramo bloqueado. */
function BlockedHint({ label }: { label: string }) {
  return (
    <span
      style={{
        alignSelf: "center",
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: 10.5,
        fontWeight: 600,
        color: "var(--navy-500)",
        background: "rgba(255,255,255,0.85)",
        borderRadius: 6,
        padding: "1px 6px",
        whiteSpace: "nowrap",
        maxWidth: 220,
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: "none",
      }}
    >
      <LockIcon locked size={10} />
      {label}
    </span>
  );
}

/** Turnos that started in an earlier slot and still run through this one. */
function OngoingHint({ names }: { names: string[] }) {
  const label =
    names.length === 1 ? `continúa ${names[0]}` : `continúan ${names.length} turnos`;
  return (
    <span
      title={names.join(" · ")}
      style={{
        alignSelf: "center",
        fontSize: 10.5,
        color: "var(--navy-300)",
        fontStyle: "italic",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        maxWidth: 200,
        pointerEvents: "none",
      }}
    >
      · {label}
    </span>
  );
}

/** Turnos outside the business-hours window get their own row so they neither
 *  disappear nor compete for a real slot's "+N" budget. */
function OutOfRangeRow({
  label,
  items,
  onEdit,
  highlight,
  compact,
  practitionerById = null,
  now,
  roomById = null,
}: {
  label: string;
  items: BookingDTO[];
  onEdit: (b: BookingDTO) => void;
  highlight: AgendaHighlight | null;
  compact: boolean;
  practitionerById?: PractitionerInitialsMap | null;
  now?: Date;
  roomById?: RoomNameMap | null;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "stretch",
        gap: 8,
        padding: "6px 0",
        borderTop: "1px solid rgba(15,30,51,0.07)",
        background: "var(--warn-bg)",
      }}
    >
      <span
        style={{
          width: 48,
          flexShrink: 0,
          paddingTop: 4,
          fontSize: 9.5,
          fontWeight: 700,
          lineHeight: 1.25,
          color: "var(--warn-fg)",
        }}
      >
        {label}
      </span>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexWrap: "wrap", gap: CARD_GAP }}>
        {items.map((b) => (
          <BookingCard
            key={b.id}
            b={b}
            onEdit={onEdit}
            highlight={highlight}
            compact={compact}
            sizing={timelineCardSizing}
            className={viewStyles.dayCard}
            showEnd
            practitioner={practitionerById?.[b.practitionerId] ?? null}
            room={cardRoom(roomById, b)}
            now={now}
          />
        ))}
      </div>
    </div>
  );
}

"use client";

import { createContext, useContext, type CSSProperties } from "react";
import { SERVICE_COLOR_FALLBACK } from "@/lib/service-colors";
import { PAYMENT_HOLD_LABEL, paymentHoldState } from "@/lib/agenda-filters";
import { receptionCardBadge, waitingPulse, type WaitingPulse } from "@/lib/agenda-client-state";
import { highlightState, type AgendaHighlight } from "@/lib/agenda-highlight";
import { isOutOfPlan, planChip } from "@/lib/plan-display";
import type { Discipline } from "@/lib/plans-constants";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import { fmtHour, type BookingDTO } from "../agenda-utils";
import { PractitionerBadge } from "./practitioner-badge";
import { MoneyBadge } from "./money-badge";
import { AgendaHideContext, HideCancelledHost, hideFor } from "./hide-cancelled";

// ─── Planes en la agenda (S19a, ES3 · V1-D18 · V2 de PLANES C13b) ────────────

/**
 * Lo que una tarjeta de turno muestra de Planes, en un solo lugar para que
 * Día/Por profesional (esta card), Lista, el modal de Semana y Recepción no
 * diverjan:
 *   - `chip`: solo disciplina, ordinal y total vivo de C9 (`Kine · 3/10`). El
 *     `title` del plan NO se copia (PHI, PD-11): aunque viniera en `b.plan`,
 *     de acá no sale.
 *   - `outOfPlan`: `isOutOfPlan` de `lib/plan-display.ts` (V2) tal cual; la
 *     regla (suelto, no cancelado, con paciente, plan ACTIVE vinculado de la
 *     misma disciplina) no se reimplementa acá.
 * Sin el módulo `planes` los campos C9 vienen neutros (`plan` null, `[]`) y
 * no se muestra nada; sin C9 (proyección completa, `undefined`) tampoco.
 */
export type BookingPlanMarks = {
  chip: { discipline: Discipline | null; ordinal: number; totalLive: number } | null;
  outOfPlan: boolean;
};

export function bookingPlanMarks(b: BookingDTO): BookingPlanMarks {
  const p = b.plan;
  return {
    chip: p ? { discipline: p.discipline, ordinal: p.ordinal, totalLive: p.totalLive } : null,
    outOfPlan: isOutOfPlan({
      programId: b.programId,
      status: b.status,
      hasPatient: b.patientId != null,
      serviceDiscipline: b.serviceDiscipline,
      patientActiveLinkedPlanDisciplines: b.patientActiveLinkedPlanDisciplines,
    }),
  };
}

/** Texto de los marks para tooltips / aria (canal de texto, no solo el chip). */
export function planMarksText(m: BookingPlanMarks): string | null {
  if (m.chip) return planChip(m.chip).ariaLabel;
  return m.outOfPlan ? "fuera de plan" : null;
}

/**
 * Conteo partido de una celda de Semana (plan §3.4: "En Semana, conteo
 * partido"). Solo cuenta lo que C9 dice: `programId` string = de plan, `null`
 * = suelto; `undefined` (sin C9) no se cuenta en ninguno. Sin ningún turno de
 * plan devuelve `null` y la celda queda como siempre (consultorio General,
 * paciente sin plan).
 *
 * Los cancelados no cuentan (P3.Z F3a), con la misma regla que la leyenda
 * (`countPlanScope`, `lib/agenda-filters.ts`): antes la celda decía "2 de
 * plan" y la leyenda "1" para la misma semana.
 */
export function planLooseSplit(
  bookings: readonly Pick<BookingDTO, "programId" | "status">[]
): { plan: number; loose: number } | null {
  let plan = 0;
  let loose = 0;
  for (const b of bookings) {
    if (b.status === "CANCELLED") continue;
    if (typeof b.programId === "string") plan += 1;
    else if (b.programId === null) loose += 1;
  }
  return plan > 0 ? { plan, loose } : null;
}

export function planLooseSplitText(s: { plan: number; loose: number }): string {
  const plan = `${s.plan} de plan`;
  return s.loose > 0 ? `${plan} · ${s.loose} ${s.loose === 1 ? "suelto" : "sueltos"}` : plan;
}

/**
 * "Fuera de plan" (V2): aviso en TEXTO (canal no cromático), borde punteado y
 * neutro para no competir con el fondo de estado ni con "Sobreturno". Es un
 * aviso, no un error: no bloquea nada.
 */
export function OutOfPlanTag({ style }: { style?: CSSProperties }) {
  return (
    <span data-badge="fuera-de-plan" style={{ ...miniBadge, ...outOfPlanStyle, ...style }}>
      Fuera de plan
    </span>
  );
}

const outOfPlanStyle: CSSProperties = {
  color: "var(--navy-700)",
  background: "transparent",
  border: "1px dashed rgba(15,30,51,0.4)",
  lineHeight: "12px",
};

/**
 * [TP-3e] Plata online del turno en la card (§25.10 «Agenda», TP-UI-D4): «Seña» / «Pagado MP», mini-badge con BORDE y
 * sin relleno (el fondo de la card sigue siendo el estado, AGENTS §5). [CF2-MU] El componente vive ahora en
 * `./money-badge.tsx` (CF2 A.2, D-CF2-3), que además pinta el tag del copago («Pagado · Efectivo» / «Por cobrar») para
 * quien puede cobrar ese turno (`MoneyViewerContext`). Se re-exporta desde acá para no tocar los imports de la Lista,
 * la Semana y los tests de TP-3e. Sin provider el markup es el de TP-3e, byte a byte
 * (`tests/unit/render/cf2-mu-agenda-money.test.tsx` [CF2-MU2]).
 */
export { MoneyBadge } from "./money-badge";

/**
 * WA-U2 (T6 §26.5, WA-D21): lo que el paciente respondió por WhatsApp al aviso de ESTE horario (cable `rp` →
 * `patientReply`; la regla «vigente / la última gana» vive en `patientReplyOf`, en el server). Mismo patrón que
 * `MoneyBadge`: borde y sin relleno, porque el fondo de la card es el ESTADO y la barra el servicio (AGENTS §5): un
 * «Confirmó» con relleno se confundiría con el estado Confirmado. Texto visible corto + nombre accesible completo con
 * `role="img"` (cuenta en el nombre del botón de la card).
 *
 * Los textos son los de `WA_REPLY_BADGE` (`lib/whatsapp/copy.ts`) COPIADOS a propósito: `/agenda` está en el tope de
 * bundle (172,1 / 172,1 kB) y el import del módulo de copy arrastraría todos sus mapas al first load. La paridad la fija
 * `tests/unit/render/wa-u2-agenda.test.tsx`: si alguien cambia el copy allá, ese test frena acá. Tupla y no objeto
 * (como `cardMoneyBadge`): las claves pesan. Sin `rp` en el cable → null y la card queda con los mismos nodos.
 */
export function cardReplyBadge(r: BookingDTO["patientReply"]): readonly [dataBadge: string, label: string, ariaLabel: string] | null {
  return r == "confirmed"
    ? ["wa-ok", "Confirmó", "El paciente confirmó el turno por WhatsApp"]
    : r == "cancel_requested"
      ? ["wa-no", "Pidió cancelar", "El paciente avisó por WhatsApp que no puede ir"]
      : null;
}

export function ReplyBadge({ b }: { b: BookingDTO }) {
  const m = cardReplyBadge(b.patientReply);
  return (
    m && (
      <span role="img" data-badge={m[0]} aria-label={m[2]} style={{ ...miniBadge, border: "1px solid", lineHeight: "12px" }}>
        {m[1]}
      </span>
    )
  );
}

/** Chip + aviso juntos (Lista, modal de Semana, Recepción). `null` si no hay nada. */
export function PlanMarks({ b, size = "xs" }: { b: BookingDTO; size?: "xs" | "sm" }) {
  const m = bookingPlanMarks(b);
  if (!m.chip && !m.outOfPlan) return null;
  return (
    <>
      {m.chip && <DisciplineChip {...m.chip} size={size} />}
      {m.outOfPlan && <OutOfPlanTag />}
    </>
  );
}

/**
 * Card de un turno en la grilla de la agenda (B1.5b: sale de
 * `views/timeline-view.tsx`).
 *
 * La usan la vista Día (`timeline-view`) y la vista por profesional
 * (`grid/slot-cell`); la vista Semana pinta un chip con el conteo por celda y
 * abre la lista en un modal.
 *
 * Código de color de la agenda (AGENTS §5): la barra lateral es el servicio, el
 * fondo es el estado y la opacidad es el filtro (leyenda de servicios).
 *
 * Contrato:
 * - `b`: el turno; `onEdit(b)` al click (abre el drawer).
 * - `highlight`: resaltado de la leyenda (`lib/agenda-highlight.ts`: servicio,
 *   plan o suelto); con valor, la card que coincide se levanta y el resto se
 *   atenúa; `null` = sin filtro.
 * - `compact`: densidad compacta (menos padding).
 * - `sizing`: cómo se acomoda en su contenedor flex (base / grow / shrink /
 *   min / max). El día usa `timelineCardSizing`; otra grilla (p. ej. una
 *   columna por profesional) pasa el suyo. Todo lo demás es fijo.
 * - `practitioner` (B4.3): iniciales del profesional; solo se pasa cuando hay
 *   más de un profesional en pantalla (`showPractitionerInitials`). Canal NO
 *   cromático (AGENTS §5): el color ya es del servicio y del estado.
 * - `now` (B4.3): reloj del caller (se refresca cada minuto) para "En sala 12′"
 *   y la reserva pública vencida. Sin él, `new Date()` al render (como antes).
 * - `room` (SR): sala del turno, "· Consultorio 2" en la segunda línea (aria
 *   "en Consultorio 2"). Solo texto, sin color nuevo (canal no cromático). El
 *   caller la pasa SOLO cuando aporta (`showRoomOnCards`: 2 o más salas, fuera
 *   de "Por sala" y sin filtro de sala); sin ella el markup es el de siempre.
 *
 * - `flash` (SV09): el turno acaba de cambiar por OTRA sesión (agenda en
 *   vivo). Pone `data-flash` + la clase `k-flash` (`app/globals.css`, SV03u):
 *   el fondo arranca en `--sky-100` y vuelve a su color en 600 ms. Es una
 *   animación CSS, no una transición: las animaciones pisan el `background`
 *   inline sin tocarlo, y por eso la card NO suma `background` a su
 *   `transition` (la transición re-animaría cada cambio de estado). Sin
 *   `flash` el markup es el de siempre. Si no viene por prop se lee de
 *   `BookingFlashContext`: así `AgendaClient` marca las cards sin pasar el
 *   flag por cada vista (Día, Por profesional, Por sala).
 *
 * Badges de B4.3 (todos con texto, no solo color): "Sobreturno"
 * (`isOverbooked`), recepción ("En sala 12′" / "Llamado" (SV09) / "En atención") y telemedicina
 * (ícono de cámara con `aria-label`). Planes (S19a): chip `Kine · 3/10` y
 * "Fuera de plan" (`bookingPlanMarks`, arriba). Con `clinicalHidden` (sin
 * `clinical.read`, o un turno de otro profesional que no te compartió su
 * historia clínica: BC2, C-HCR9) no se muestra título/descripción aunque
 * viniera algo, y no hay marca de «oculto»: la tarjeta se ve como un turno sin
 * detalle.
 */
/**
 * Ids de los turnos que cambiaron por otra sesión hace menos de `FLASH_MS`
 * (SV09). Lo provee `AgendaClient`; `null` (sin provider) = ninguno.
 */
export const BookingFlashContext = createContext<ReadonlySet<string> | null>(null);

/**
 * [HF-2a] Ids de los turnos cuyo punto «En sala» LATE (D-HF5: tope de 12, los de más espera; `animatedPulseIds`).
 * Lo provee cada vista con todos sus turnos (una celda no ve a las otras); `null` (sin provider) = todos laten.
 */
export const WaitingPulseContext = createContext<ReadonlySet<string> | null>(null);

/**
 * Colores del badge de recepción: los tokens `--rc-*` de la vista Recepción y
 * de /sala (SV03u, contraste AA probado en `design-tokens.test.ts`), así el
 * mismo estado se ve igual en las tres pantallas. [HF-2a] (H-LL2): «En sala»
 * y «En atención» eran literales sueltos (un gris y `--navy-700`) que no
 * coincidían con Recepción.
 */
const RECEPTION_BADGE_STYLE: Record<"en-sala" | "llamado" | "en-atencion", CSSProperties> = {
  "en-sala": { color: "var(--rc-insala-fg)", background: "var(--rc-insala-bg)" },
  llamado: { color: "var(--rc-called-fg)", background: "var(--rc-called-bg)" },
  "en-atencion": { color: "var(--rc-attending-fg)", background: "var(--rc-attending-bg)" },
};

/**
 * [HF-2a] Punto del latido «En sala» (D-LL1, `.k-wait-dot` de `app/globals.css`): lima con aro blanco; late con el
 * halo de `.k-live-dot` (transform/opacity) si está dentro del tope (`animated`), si no queda fijo. Con
 * `prefers-reduced-motion` siempre fijo. `size="sm"` = 6 px en línea (Semana, lista mobile); sin él, 8 px arriba a la
 * derecha del contenedor (que tiene que ser `.k-wait-host`, `position: relative`). El texto va en `aria-label`: el
 * color no es el único canal.
 */
export function WaitingDot({ pulse, animated, size }: { pulse: WaitingPulse; animated: boolean; size?: "sm" }) {
  return (
    <span
      className="k-live-dot k-wait-dot"
      role="img"
      aria-label={pulse.aria}
      title={pulse.aria}
      data-pulse={animated ? "true" : "false"}
      data-level={pulse.level}
      data-size={size}
    />
  );
}

/**
 * Atributos del contenedor de un turno que espera (card, línea de Semana, fila mobile): `data-waiting` lo lee el CSS
 * del «Borde que late» (Apariencia) y `data-pulse` el tope de animados. Sin espera, nada (markup de siempre).
 */
export function waitingHostProps(pulse: WaitingPulse | null, animated: boolean) {
  return pulse ? { "data-waiting": pulse.level, "data-pulse": animated ? "true" : "false" } : {};
}

/**
 * Fondo y borde de un turno según su ESTADO (AGENTS §5: el fondo es el estado). Lo comparten la card y las líneas
 * compactas de la Semana (G2, PF1.1) para que un «Ausente» se lea igual en todas las vistas. Colores de token
 * (C-PF5.2): antes eran rgba sueltos de la familia verde/roja/ámbar con alfas fuera del token.
 */
export function bookingStatusTone(
  status: BookingDTO["status"],
  expiredHold: boolean
): { background: string; border: string } {
  if (expiredHold) return { background: "rgba(15,30,51,0.03)", border: "1px dashed rgba(15,30,51,0.3)" };
  switch (status) {
    case "CANCELLED":
      return { background: "var(--danger-bg)", border: "1px solid var(--danger-border)" };
    case "NO_SHOW":
      return { background: "var(--warn-bg)", border: "1px solid var(--warn-border)" };
    case "COMPLETED":
      return { background: "var(--success-bg)", border: "1px solid var(--success-border)" };
    default:
      return { background: "rgba(255,255,255,0.85)", border: "1px solid rgba(31,79,190,0.12)" };
  }
}

export type BookingCardSizing = Pick<
  CSSProperties,
  "flexBasis" | "flexGrow" | "flexShrink" | "minWidth" | "maxWidth"
>;

export function BookingCard({
  b,
  onEdit,
  highlight,
  compact,
  sizing,
  practitioner = null,
  now,
  room = null,
  flash,
  showEnd = false,
  className,
}: {
  b: BookingDTO;
  onEdit: (b: BookingDTO) => void;
  highlight: AgendaHighlight | null;
  compact: boolean;
  sizing: BookingCardSizing;
  practitioner?: { initials: string; name: string } | null;
  now?: Date;
  room?: { name: string } | null;
  flash?: boolean;
  /** G3 (PF1.1): «08:00–08:45» en vez de «08:00». Solo el Día (cards en fila por franja); en columnas no entra. */
  showEnd?: boolean;
  /** MB-Z-F2: clase de la vista (el Día la usa para estirar la card al ancho bajo 768; el `sizing` es inline). */
  className?: string;
}) {
  const flashIds = useContext(BookingFlashContext);
  const pulseIds = useContext(WaitingPulseContext);
  const isFlashing = flash ?? flashIds?.has(b.id) ?? false;
  const date = new Date(b.scheduledFor);
  const clock = now ?? new Date();
  const isCancelled = b.status === "CANCELLED";
  const isDone = b.status === "COMPLETED";
  const isNoShow = b.status === "NO_SHOW";
  // Reserva pública impaga (A2b-S-ui): vencida a los 30 min → ya no retiene el
  // horario. Se ve lavada y con borde punteado (fondo = estado) y con el texto
  // explícito, para que la recepción sepa que puede dar ese horario.
  const hold = paymentHoldState(b, clock);
  const reception = receptionCardBadge(b, clock);
  // [HF-2a] Latido «Llegó»: solo en sala de espera y solo hoy AR (`waitingPulse`).
  const pulse = waitingPulse(b, clock);
  const pulseAnimated = pulse != null && (pulseIds == null || pulseIds.has(b.id));
  const isExpiredHold = hold === "vencida";
  const tone = bookingStatusTone(b.status, isExpiredHold);
  // G3 (VX0-b): la card dice el FIN («08:00–08:45»). Las cards van en fila por franja, no proporcionales a la
  // duración: sin el fin, un 08:45 de 15′ parecía simultáneo al 08:00 de 45′ de al lado.
  const end = new Date(date.getTime() + b.durationMin * 60_000);
  // [HF-HIDE] Cancelado y operable → la X «No mostrar» va superpuesta arriba a la derecha, en un contenedor que toma el
  // `sizing` y la clase de la vista; la card lo llena y deja lugar a la derecha para la X. Sin X, el markup de siempre.
  const hide = hideFor(useContext(AgendaHideContext), b);

  // Left bar = the service's colour (identity); state is conveyed by the
  // card's tint / opacity / strike-through.
  const barColor = b.serviceColor ?? SERVICE_COLOR_FALLBACK;
  // Legend "filter": lift the matching cards, dim the rest.
  const hl = highlightState(highlight, b);
  const isHighlighted = hl === "match";
  const dimmed = hl === "dimmed";
  // Card subtitle: the mini-diagnosis (title), falling back to the longer
  // description — whichever the kine filled. Never the service name.
  // Sin `clinical.read` (o, BC2, con un turno ajeno no compartido) el server ya manda null; el gate se repite acá
  // para que un DTO de otra proyección nunca filtre contenido clínico.
  const cardLabel = b.clinicalHidden ? null : b.title || b.description;
  // Planes (S19a): chip en la primera línea (junto al paciente) y "Fuera de
  // plan" en la segunda, con los otros badges de texto.
  const marks = bookingPlanMarks(b);
  const extras = [
    b.isOverbooked ? "sobreturno" : null,
    pulse ? pulse.aria : (reception?.label ?? null),
    b.isTelemedicine ? "telemedicina" : null,
    practitioner ? practitioner.name : null,
    room ? `en ${room.name}` : null,
    planMarksText(marks),
  ].filter(Boolean);

  const card = (
    <button
      type="button"
      onClick={() => onEdit(b)}
      className={[isFlashing ? "k-flash" : null, pulse ? "k-wait-host" : null, hide ? null : className].filter(Boolean).join(" ") || undefined}
      data-flash={isFlashing ? "true" : undefined}
      {...waitingHostProps(pulse, pulseAnimated)}
      title={`${fmtHour(date)} · ${b.durationMin} min · ${b.patientName}${hold ? ` · ${PAYMENT_HOLD_LABEL[hold]}` : ""}${extras.length ? ` · ${extras.join(" · ")}` : ""}${cardLabel ? ` · ${cardLabel}` : ""}`}
      style={{
        ...(hide ? null : sizing),
        // [HF-2a] Contenedor del punto (`.k-wait-dot`, absoluto) y del «Borde que late». Inline además de la clase:
        // el `position` inline gana a cualquier estilo de vista y no depende del orden del CSS. Solo con espera: sin
        // ella el markup es el de siempre.
        ...(pulse ? { position: "relative" as const } : null),
        borderRadius: 12,
        padding: hide ? (compact ? "6px 24px 6px 9px" : "8px 26px 8px 10px") : compact ? "6px 9px" : "8px 10px",
        background: tone.background,
        border: tone.border,
        boxShadow: isHighlighted ? "var(--shadow-card-lg)" : "0 2px 6px rgba(15,30,51,0.04)",
        color: "var(--navy-900)",
        display: "flex",
        alignItems: "center",
        gap: 8,
        opacity: isCancelled ? 0.6 : dimmed ? 0.55 : isDone || isExpiredHold ? 0.85 : 1,
        cursor: "pointer",
        textDecoration: isCancelled ? "line-through" : "none",
        textAlign: "left",
        overflow: "hidden",
        transform: isHighlighted ? "translateY(-2px)" : undefined,
        transition: "transform 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease",
      }}
    >
      {pulse && <WaitingDot pulse={pulse} animated={pulseAnimated} />}
      <div
        style={{
          width: 3,
          alignSelf: "stretch",
          minHeight: 26,
          borderRadius: 2,
          background: barColor,
          flexShrink: 0,
        }}
      />
      <div style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "nowrap" }}>
          <span
            className="k-mono"
            style={{ fontSize: 10, color: "var(--sky-700)", fontWeight: 600, flexShrink: 0 }}
          >
            {fmtHour(date)}
            {showEnd && <>–{fmtHour(end)}</>}
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {b.patientName}
          </span>
          {b.isTelemedicine && <VideoIcon />}
          {/* Chip del plan: no se encoge (el que cede es el nombre, con
              ellipsis). En "Por profesional" es una pill con borde y
              disciplina, distinta de la ocupación "2/3" de la celda (mono,
              sin borde). */}
          {marks.chip && <DisciplineChip {...marks.chip} size="xs" />}
          {practitioner && (
            <PractitionerBadge
              initials={practitioner.initials}
              name={practitioner.name}
              size={compact ? 18 : 20}
              style={{ marginLeft: "auto" }}
            />
          )}
        </div>
        <div
          style={{
            fontSize: 10,
            color: "var(--navy-500)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            display: "flex",
            gap: 4,
          }}
        >
          {/* Duration FIRST and unshrinkable: card height is no longer
              proportional to it, and putting it last let the ellipsis eat it. */}
          <span className="k-mono" style={{ flexShrink: 0 }}>{b.durationMin}′</span>
          {room && (
            <span
              data-room
              style={{ flexShrink: 1, minWidth: 0, maxWidth: "50%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              <span aria-hidden="true">· </span>
              <span style={visuallyHidden}>en </span>
              {room.name}
            </span>
          )}
          {b.isOverbooked && (
            <span data-badge="sobreturno" style={{ ...miniBadge, color: "var(--warn-fg)", background: "var(--warn-bg-strong)" }}>
              Sobreturno
            </span>
          )}
          {marks.outOfPlan && <OutOfPlanTag />}
          <MoneyBadge b={b} />
          <ReplyBadge b={b} />
          {reception && (
            <span
              data-badge={reception.kind}
              // [HF-2a] Espera larga (≥15′, D-HF4): los minutos en negrita más fuerte, sin cambiar de color (el ámbar
              // es «demorado»).
              style={{
                ...miniBadge,
                ...RECEPTION_BADGE_STYLE[reception.kind],
                ...(pulse?.level === "long" ? { fontWeight: 800 } : null),
              }}
            >
              {reception.label}
            </span>
          )}
          {hold && (
            <span
              style={{
                flexShrink: 0,
                fontWeight: 700,
                color: isExpiredHold ? "var(--navy-500)" : "var(--warn-fg)",
              }}
            >
              · {PAYMENT_HOLD_LABEL[hold]}
            </span>
          )}
          {cardLabel && (
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              · {cardLabel}
            </span>
          )}
        </div>
      </div>
    </button>
  );
  return hide ? (
    <HideCancelledHost b={b} hide={hide} className={className} style={sizing}>
      {card}
    </HideCancelledHost>
  ) : (
    card
  );
}

/** Texto solo para lectores de pantalla ("en Consultorio 2" en vez de "punto Consultorio 2"). */
const visuallyHidden: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

const miniBadge: CSSProperties = {
  flexShrink: 0,
  fontSize: 9,
  fontWeight: 700,
  letterSpacing: "0.02em",
  textTransform: "uppercase",
  borderRadius: 999,
  padding: "0 5px",
  lineHeight: "14px",
};

/** Cámara (telemedicina). Inline: `components/ui/icons.tsx` no tiene una. */
function VideoIcon() {
  return (
    <svg
      role="img"
      aria-label="Telemedicina"
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0, color: "var(--sky-700)" }}
    >
      <title>Telemedicina</title>
      <rect x="2" y="6" width="14" height="12" rx="2" />
      <path d="m16 10 6-3v10l-6-3" />
    </svg>
  );
}

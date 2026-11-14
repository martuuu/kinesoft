"use client";

import { PractitionerBadge } from "@/components/agenda/grid/practitioner-badge";
import { bookingPlanMarks } from "@/components/agenda/grid/booking-card";
import { MoneyBadge } from "@/components/agenda/grid/money-badge";
import { SERVICE_COLOR_FALLBACK } from "@/lib/service-colors";
import type { ReceptionAction } from "@/lib/reception-state";
import type { ReceptionDayEntry } from "@/lib/reception-view-state";
import { ARCHIVED_ROOM_LABEL, fmtHour, type BookingDTO } from "../agenda-utils";
import { ReceptionBadges, ReceptionStateTag } from "./reception-row";
import { FeeDueChip, type FeeDue } from "./fee-due-chip";
import { receptionRowPlan } from "./reception-next";
import { ReceptionMoreMenu, ReceptionPrimaryButton, type ReceptionStepContext } from "./reception-actions";

/**
 * [MB2-REC · C-MB2-T / R-MB-07] Card de Recepción para tablet (768-1023 y el modo tablet forzado) y celular: la misma
 * entry que la fila de la tabla, en dos líneas — hora · nombre · estado arriba, servicio · profesional · sala · cobro
 * abajo con el botón del próximo estado y el «⋯» (`receptionRowPlan`).
 *
 * Por qué una card propia y no la fila `<tr>` re-maquetada por CSS (lo que había hasta MB2): la fila traía los 3 o 4
 * botones de la tabla y en el celular el nombre quedaba en ~12 caracteres, con cards de ~150 px (R-MB-07); en tablet la
 * tabla no entraba (R-MB-01). Las dos copias (tabla y cards) se dibujan desde el server y el CSS elige una con el
 * plugin de tier: decidir por JS reordenaba la lista al hidratar (AS-0d) y el server no sabe el ancho.
 *
 * Color (AGENTS §5): la barra lateral es el servicio (`.rcp-card-bar`), el fondo es el estado (`data-state` en el CSS), el
 * profesional va con iniciales + nombre. Acá «Cobrar» SÍ es una acción de la card (no hay columna «Cobro»): primario
 * si no queda transición, si no «Cobrar ahora» en el menú (como /sala).
 */
export function ReceptionCard({
  entry,
  actions,
  practitioner,
  now,
  canOperate,
  operable: operableProp,
  pending,
  onAction,
  onOpen,
  room,
  collect,
  feeDue = null,
}: {
  entry: ReceptionDayEntry<BookingDTO>;
  actions: ReceptionAction[];
  practitioner: { name: string; initials: string } | null;
  now: Date;
  canOperate: boolean;
  operable?: boolean;
  pending: boolean;
  onAction: (b: BookingDTO, action: ReceptionAction) => void;
  onOpen: (b: BookingDTO) => void;
  /** Igual que en la fila: `undefined` = el consultorio no usa salas; `null` = sin sala (o archivada si hay `roomId`). */
  room?: { name: string } | null;
  collect?: { copago: boolean; owedCents: number | null; onCollect: (b: BookingDTO) => void };
  /** BC3 · AUS-U2: chip «Debe $X» (cargos por ausencia del paciente); solo para quien cobra. Igual que en la fila. */
  feeDue?: { due: FeeDue; onOpen: (() => void) | null } | null;
}) {
  const b = entry.row;
  const time = fmtHour(new Date(b.scheduledFor));
  const who = `${b.patientName}, ${time}`;
  const cancelled = entry.state === "cancelado";
  const operable = operableProp ?? b.canOperate !== false;
  const owes = collect != null && collect.owedCents != null && !cancelled;
  const steps = receptionRowPlan({ actions, operates: canOperate && operable && !cancelled, owes });
  const ctx: ReceptionStepContext = { b, who, now, owedCents: collect?.owedCents ?? null, onAction, onCollect: collect?.onCollect };
  const hasActions = steps.primary != null || steps.menu.length > 0;

  return (
    <article
      className="rcp-card"
      data-booking-id={b.id}
      data-state={entry.state}
      data-highlight={entry.highlight || undefined}
      data-actions={hasActions || undefined}
      aria-busy={pending || undefined}
      style={{ opacity: cancelled ? 0.55 : pending ? 0.75 : 1 }}
    >
      <span className="rcp-card-bar" aria-hidden="true" style={{ background: b.serviceColor ?? SERVICE_COLOR_FALLBACK }} />
      <span className="rcp-card-time k-mono">{time}</span>
      <span className="rcp-card-name">
        <button type="button" className="rcp-link" title={b.patientName} onClick={() => onOpen(b)} aria-label={`Abrir el turno de ${who}`}>
          <span className="rcp-link-t">{b.patientName}</span>
        </button>
        <ReceptionBadges b={b} guest={b.patientId == null} plan={bookingPlanMarks(b)} />
      </span>
      <span className="rcp-card-state">
        <ReceptionStateTag entry={entry} />
      </span>
      <span className="rcp-card-meta">
        {practitioner && <PractitionerBadge initials={practitioner.initials} name={practitioner.name} size={20} decorative />}
        <span className="rcp-ellipsis" title={practitioner ? `${b.serviceName} · ${practitioner.name}` : b.serviceName}>
          {practitioner ? `${b.serviceName} · ${practitioner.name}` : b.serviceName}
        </span>
        {room !== undefined && (
          <span className="rcp-card-room rcp-ellipsis" data-label="Sala" title={room?.name}>
            {room ? room.name : typeof b.roomId === "string" ? ARCHIVED_ROOM_LABEL : "Sin sala"}
          </span>
        )}
        {collect && <MoneyBadge b={b} copago={collect.copago} compact />}
        {collect && feeDue && <FeeDueChip className="rcp-fee" due={feeDue.due} patientName={b.patientName} onOpen={feeDue.onOpen} />}
      </span>
      {hasActions && (
        <span className="rcp-card-acts">
          <ReceptionPrimaryButton step={steps.primary} ctx={ctx} pending={pending} />
          <ReceptionMoreMenu plan={steps} ctx={ctx} pending={pending} />
        </span>
      )}
    </article>
  );
}

"use client";

import type { ReactNode } from "react";
import { IconActivity, IconBell, IconCheck, IconClock, IconUsers, IconX } from "@/components/ui/icons";
import { PractitionerBadge } from "@/components/agenda/grid/practitioner-badge";
import { bookingPlanMarks } from "@/components/agenda/grid/booking-card";
import { MoneyBadge } from "@/components/agenda/grid/money-badge";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import { formatARS } from "@/lib/format";
import { SERVICE_COLOR_FALLBACK } from "@/lib/service-colors";
import {
  RECEPTION_STATE_LABEL,
  type ReceptionAction,
  type ReceptionEntry,
  type ReceptionState,
} from "@/lib/reception-state";
import { stateTagText, waitText, type ReceptionDayEntry } from "@/lib/reception-view-state";
import { ARCHIVED_ROOM_LABEL, fmtHour, type BookingDTO } from "../agenda-utils";
import { receptionRowPlan } from "./reception-next";
import { FeeDueChip, type FeeDue } from "./fee-due-chip";
import { ReceptionMoreMenu, ReceptionPrimaryButton, type ReceptionStepContext } from "./reception-actions";

/**
 * Una fila del modo Recepción (B4.5). Es un `<tr>` de la tabla de
 * `ReceptionView`, que solo se ve en escritorio (≥ 1024 sin el modo tablet): en
 * tablet y celular la misma entry se dibuja como `ReceptionCard` (MB2-REC).
 *
 * [MB2-REC · C-MB2-D / D-MB2-10] Acciones = el botón del próximo estado + «⋯»
 * (`receptionRowPlan`), y bajo 1280 px Servicio, Profesional y Espera salen de
 * la tabla (CSS del módulo) y servicio · profesional pasan a la línea de abajo
 * del nombre (`.rcp-sub`): a 1024 la tabla medía 1038 px en 918 y Acciones
 * quedaba fuera de la vista (R-MB-01).
 *
 * Color nunca es el único canal (AGENTS §5): el estado lleva ícono + texto,
 * el profesional va con iniciales + nombre, y el servicio con su punto de
 * color + nombre escrito.
 *
 * SR: `room` decide la columna "Sala". `undefined` = la vista no la muestra
 * (consultorio sin salas: la fila es la de siempre); `null` = columna presente
 * y el turno sin sala ("—"); `{ name }` = la sala, como texto. Con `null` y un
 * `roomId` en el turno (sala fuera del catálogo), "Sala archivada" (SRZ B5).
 */

type StateStyle = { icon: ReactNode; bg: string; fg: string; border?: string };

// Fondo = estado, igual que en la grilla. Los estados que también son un
// BookingStatus (por llegar = confirmado, atendido = hecho, ausente,
// cancelado) usan la paleta única `--st-*` del `StatusTag` (P0-S04b), así
// "Ausente" es el mismo ámbar en Recepción, Lista, drawer y perfil. Los propios
// de Recepción (demorado, en sala, llamado, en atención) usan los tokens
// `--rc-*` de globals.css (SV10b): antes eran literales acá y /sala, la grilla
// y esta tabla tienen que pintar el mismo estado igual. El llamado es sky
// sólido con texto blanco para separarse a simple vista de En sala (lime
// pálido) y de Por llegar (sky pálido). El ausente conserva el borde punteado
// para no confundirse con "demorado" (mismo ámbar, distinto borde e ícono).
const STATE_STYLE: Record<ReceptionState, StateStyle> = {
  "por-llegar": { icon: <IconClock size={11} stroke={2.4} />, bg: "var(--st-confirmed-bg)", fg: "var(--st-confirmed-fg)" },
  demorado: { icon: <IconClock size={11} stroke={2.6} />, bg: "var(--rc-late-bg)", fg: "var(--rc-late-fg)", border: "1px solid var(--rc-late-border)" },
  "en-sala": { icon: <IconUsers size={11} stroke={2.4} />, bg: "var(--rc-insala-bg)", fg: "var(--rc-insala-fg)" },
  llamado: { icon: <IconBell size={11} stroke={2.4} />, bg: "var(--rc-called-bg)", fg: "var(--rc-called-fg)" },
  "en-atencion": { icon: <IconActivity size={11} stroke={2.4} />, bg: "var(--rc-attending-bg)", fg: "var(--rc-attending-fg)" },
  atendido: { icon: <IconCheck size={11} stroke={3} />, bg: "var(--st-completed-bg)", fg: "var(--st-completed-fg)" },
  ausente: { icon: <IconX size={11} stroke={2.6} />, bg: "var(--st-noshow-bg)", fg: "var(--st-noshow-fg)", border: "1px dashed var(--warn-border)" },
  cancelado: { icon: <IconX size={11} stroke={2.6} />, bg: "var(--st-cancelled-bg)", fg: "var(--st-cancelled-fg)" },
};

export function ReceptionStateTag({
  entry,
}: {
  // `calledMinutes` (SV10b): sin él el tag del llamado dice "Llamado" a secas.
  entry: Pick<ReceptionEntry<BookingDTO>, "state" | "waitingMinutes" | "lateMinutes" | "calledMinutes">;
}) {
  const s = STATE_STYLE[entry.state];
  return (
    <span
      className="rcp-tag"
      data-state={entry.state}
      title={RECEPTION_STATE_LABEL[entry.state]}
      style={{ background: s.bg, color: s.fg, border: s.border ?? "1px solid transparent" }}
    >
      <span aria-hidden>{s.icon}</span>
      {stateTagText(entry)}
    </span>
  );
}

export function ReceptionRow({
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
  /** Acciones a mostrar (ya filtradas por día con `visibleActions`). */
  actions: ReceptionAction[];
  practitioner: { name: string; initials: string } | null;
  now: Date;
  /** false → sin columna de acciones (la vista muestra el aviso de solo lectura). */
  canOperate: boolean;
  /** AS-0d: ¿el actor opera ESTA fila? (`receptionRowOperable`, misma regla que el server). Sin la prop, la del DTO. */
  operable?: boolean;
  /** Hay una action en vuelo para esta fila: botones deshabilitados. */
  pending: boolean;
  onAction: (b: BookingDTO, action: ReceptionAction) => void;
  onOpen: (b: BookingDTO) => void;
  room?: { name: string } | null;
  /**
   * [CF2-RC] Columna «Cobro». `undefined` = la vista no la muestra (sin viewer de cobro: la fila es la de antes de
   * CF2). `copago` = el viewer cobra esta fila y ve el tag del copago (si no, solo la plata online de `MoneyBadge`).
   * `owedCents` != null = debe y el viewer la cobra: botón «Cobrar» (abre el `CollectModal` de la vista).
   */
  collect?: { copago: boolean; owedCents: number | null; onCollect: (b: BookingDTO) => void };
  /**
   * BC3 · AUS-U2 (C-AUS9) · chip «Debe $X» del paciente (cargos por ausencia pendientes, de `getPatientFeeDues`). Va en
   * la columna «Cobro» (solo existe con `collect`): es plata que falta, separada del copago del turno. `onOpen` null =
   * se ve sin acción. null/ausente = no debe (o el viewer no cobra).
   */
  feeDue?: { due: FeeDue; onOpen: (() => void) | null } | null;
}) {
  const b = entry.row;
  const time = fmtHour(new Date(b.scheduledFor));
  const guest = b.patientId == null;
  const who = `${b.patientName}, ${time}`;
  const wait = waitText(b, entry.state, now, { today: !entry.offDay });
  const cancelled = entry.state === "cancelado";
  const plan = bookingPlanMarks(b);
  // SV10b: quién opera ESTA fila. `canOperate` del DTO (S07sb) = full ||
  // `agenda.operateAll`: el profesional en las suyas, la Secretaria/OWNER/ADMIN
  // en todas (SV-D2: la Secretaria llama en nombre del profesional). Sin el
  // campo (proyecciones viejas) se asume operable; el server decide igual.
  // AS-0d: la vista pasa `operable` con el turno propio sumado (el server lo acepta aunque el paciente sea basic).
  const operable = operableProp ?? b.canOperate !== false;
  // MB2-REC: el primario es la primera transición que avanza el turno (en sala → «Llamar»; llamado → «En atención»;
  // en atención → «Atendido»; por llegar → «Llegó»); «Ausente», «Deshacer» y las transiciones que saltean un paso
  // («En atención» sin llamar) van al «⋯». En la tabla el «Cobrar» sigue en la columna «Cobro» (`owes: false`).
  const steps = receptionRowPlan({ actions, operates: canOperate && operable && !cancelled, owes: false });
  const ctx: ReceptionStepContext = { b, who, now, owedCents: collect?.owedCents ?? null, onAction, onCollect: collect?.onCollect };
  // [CF2-ZF1] (ZB-7) «Cobrar» con la jerarquía de /sala (`deskPrimary`): es el PRIMARIO cuando es lo único que queda
  // por hacer en la fila (el atendido que debe, o quien cobra sin operar la fila); al lado de una transición primaria
  // («Llamar», «En atención») queda secundario, como el «Cobrar ahora» del menú ⋯ de /sala. Un solo primario por fila.
  const collectPrimary = steps.primary == null;

  return (
    <tr
      className="rcp-row"
      data-state={entry.state}
      data-highlight={entry.highlight || undefined}
      aria-busy={pending || undefined}
      style={{ opacity: cancelled ? 0.55 : pending ? 0.75 : 1 }}
    >
      <td data-label="Hora" className="rcp-time k-mono">
        {time}
      </td>
      <th scope="row" data-label="Paciente" className="rcp-patient">
        {/* MB2-REC: nombre y marcas en una línea flexible (el nombre corta con «…» y su `title`; las marcas no se
            achican); debajo, solo bajo 1280, servicio · profesional (las columnas de poco valor salen, C-MB2-D). */}
        <span className="rcp-pline">
          <button
            type="button"
            className="rcp-link"
            title={b.patientName}
            onClick={() => onOpen(b)}
            aria-label={`Abrir el turno de ${who}`}
          >
            <span className="rcp-link-t">{b.patientName}</span>
          </button>
          <ReceptionBadges b={b} guest={guest} plan={plan} />
        </span>
        <span className="rcp-sub">
          <span aria-hidden className="rcp-dot" style={{ background: b.serviceColor ?? SERVICE_COLOR_FALLBACK }} />
          <span className="rcp-ellipsis" title={practitioner ? `${b.serviceName} · ${practitioner.name}` : b.serviceName}>
            {practitioner ? `${b.serviceName} · ${practitioner.name}` : b.serviceName}
          </span>
        </span>
      </th>
      <td data-label="Servicio" className="rcp-c-svc">
        <span className="rcp-service">
          <span
            aria-hidden
            className="rcp-dot"
            style={{ background: b.serviceColor ?? SERVICE_COLOR_FALLBACK }}
          />
          <span className="rcp-ellipsis" title={b.serviceName}>{b.serviceName}</span>
        </span>
      </td>
      <td data-label="Profesional" className="rcp-c-pro">
        {practitioner ? (
          <span className="rcp-service">
            <PractitionerBadge initials={practitioner.initials} name={practitioner.name} size={24} decorative />
            <span className="rcp-ellipsis" title={practitioner.name}>{practitioner.name}</span>
          </span>
        ) : (
          <span style={{ color: "var(--navy-300)" }}>—</span>
        )}
      </td>
      {room !== undefined && (
        <td data-label="Sala">
          {room ? (
            <span className="rcp-ellipsis" title={room.name} style={{ display: "inline-block", maxWidth: 160, color: "var(--navy-700)", verticalAlign: "middle" }}>
              {room.name}
            </span>
          ) : typeof b.roomId === "string" ? (
            // SRZ B5: el turno tiene sala pero no está en el catálogo (archivada,
            // solo turnos pasados). "—" diría "sin sala", que es otra cosa.
            <span style={{ color: "var(--navy-500)" }}>{ARCHIVED_ROOM_LABEL}</span>
          ) : (
            <span style={{ color: "var(--navy-300)" }}>—</span>
          )}
        </td>
      )}
      <td data-label="Estado">
        <ReceptionStateTag entry={entry} />
      </td>
      <td data-label="Espera" className="k-mono rcp-wait rcp-c-wait">
        {wait ?? <span style={{ color: "var(--navy-300)" }}>—</span>}
      </td>
      {collect && (
        <td data-label="Cobro" className="rcp-cobro">
          {/* Vacío (sin plata online ni tag) = «—» por CSS (`.rcp-cobro-in:empty`): MoneyBadge no pinta nada. */}
          <span className="rcp-cobro-in">
            <MoneyBadge b={b} copago={collect.copago} />
            {feeDue && <FeeDueChip className="rcp-fee" due={feeDue.due} patientName={b.patientName} onOpen={feeDue.onOpen} />}
            {collect.owedCents != null && !cancelled && (
              <button
                type="button"
                className={collectPrimary ? "rcp-btn rcp-btn-primary" : "rcp-btn"}
                disabled={pending}
                onClick={() => collect.onCollect(b)}
                aria-label={`Cobrar ${formatARS(collect.owedCents)}: ${who}`}
              >
                Cobrar
              </button>
            )}
          </span>
        </td>
      )}
      {canOperate && (
      <td data-label="Acciones" className="rcp-actions-cell">
        {steps.primary || steps.menu.length > 0 ? (
          <div className="rcp-actions">
            <ReceptionPrimaryButton step={steps.primary} ctx={ctx} pending={pending} />
            <ReceptionMoreMenu plan={steps} ctx={ctx} pending={pending} />
            {/* PL-F1c quitó el «Cobrar» deshabilitado que había acá. [CF2-RC] El cobro volvió, de verdad, en la columna
                «Cobro» (no acá): cobrar no es una transición de recepción y lo decide `billing.collect*`, no
                `agenda.reception`; un viewer que cobra sin operar la fila igual tiene que poder cobrar. */}
          </div>
        ) : (
          <span style={{ color: "var(--navy-300)" }}>—</span>
        )}
      </td>
      )}
    </tr>
  );
}

/**
 * Invitado · Sobreturno · chip del plan · «Fuera de plan», al lado del nombre (fila y card). Planes (S19a): chip
 * `Kine · 3/10` (sin título, también para la Secretaria) o "Fuera de plan" con el pill de texto de la fila, punteado
 * para distinguirlo de Invitado/Sobreturno.
 */
export function ReceptionBadges({ b, guest, plan }: { b: BookingDTO; guest: boolean; plan: ReturnType<typeof bookingPlanMarks> }) {
  return (
    <>
      {guest && <span className="rcp-guest">Invitado</span>}
      {b.isOverbooked && <span className="rcp-guest">Sobreturno</span>}
      {plan.chip && <DisciplineChip {...plan.chip} size="xs" style={{ marginLeft: 6, verticalAlign: "middle", flexShrink: 0 }} />}
      {plan.outOfPlan && (
        <span className="rcp-guest" data-badge="fuera-de-plan" style={{ borderStyle: "dashed" }}>
          Fuera de plan
        </span>
      )}
    </>
  );
}

"use client";

/**
 * Prompts de confirmación que aparecen debajo del formulario del turno nuevo
 * (todos con `role="alert"` y el mismo `promptRef`, que `index.tsx` usa para
 * scrollearlos a la vista). Solo pintan: las acciones (re-llamar a
 * `createBooking`/`createBookingsBatch` con el flag de confirmación) las
 * resuelve `index.tsx`.
 *
 * - `BatchConflictPrompt`: preflight de Varias sesiones (sobreturnos / bloqueadas /
 *   fuera de horario / duplicados).
 * - `PatientOverlapPrompt`: el turno se cruza con otro del mismo paciente.
 * - `SamePatientPrompt`: el paciente ya tiene otro turno ese día (sin cruce).
 * - `ConflictPrompt`: el profesional ya tiene un turno → próximo libre o sobreturno.
 * - `BlockedPrompt` (B5.1): el horario cae sobre un bloqueo de agenda →
 *   "Cargar como sobreturno" (`allowBlocked`) / "Usar próximo libre" / "Volver".
 * - `OutOfHoursPrompt` (B5.1): fuera de la franja del profesional →
 *   "Cargar igual" (`allowOutOfHours`) / "Usar próximo libre" / "Volver".
 * - `RoomBusyPrompt` (SR-U5c): la sala está llena (profesionales a la vez) o
 *   bloqueada → "Agendar igual" (`allowRoomConflict`, NO es sobreturno,
 *   SR-D2) / "Elegir otra sala". Sin "próximo libre": el motor no busca sala.
 * - `IntervalCapPrompt` (T3e-2u1, C-AS3): el profesional llegó a su tope «N
 *   turnos cada X min» → "Usar próximo libre" / "Cargar como sobreturno"
 *   (`allowIntervalCap`, ES sobreturno, decisión 6) / "Volver".
 * - `OtherServicePrompt` (CF-U1, §28, CF-D4): el profesional ya atiende OTRO
 *   servicio a esa hora → "Cargar como sobreturno" (`allowOtherService`) /
 *   "Elegir otro horario". Va entre el cupo y el tope (`FORCE_PROMPT_ORDER`).
 *
 * Orden en que el server los devuelve (lib/bookings.ts#createBooking):
 * bloqueado > fuera de horario > superposición del paciente > mismo día >
 * cupo > sala (`FORCE_PROMPT_ORDER`, `roomBusy` último). Uno confirmado puede
 * destapar el siguiente; `index.tsx` acumula los flags en el payload guardado
 * (`withConfirmation`).
 */
import { useState, type CSSProperties, type MutableRefObject } from "react";
import { Button } from "@/components/ui/button";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import {
  BATCH_OTHER_SERVICE_LABEL,
  BATCH_ROOM_BUSY_DETAIL,
  BATCH_ROOM_BUSY_LABEL,
  batchCreatableCounts,
  batchIntervalCapForceLabel,
  batchIntervalCapLine,
  batchIntervalCappedCounts,
  batchRoomBusyCounts,
  intervalCapPromptCopy,
  otherServicePromptCopy,
  roomBusyCopy,
  type RoomBusyResult,
} from "@/lib/booking-modal-state";
import type { IntervalCapPromptData, OtherServicePromptData } from "@/lib/booking-force-flags";
import {
  countSessionStates,
  countsLine,
  describeSessionDate,
  sessionDateState,
} from "@/lib/sessions-mode-state";
import type {
  BatchConflictState,
  BlockedState,
  ConflictState,
  OutOfHoursState,
  PatientOverlapState,
  SamePatientState,
  CreatePayload,
} from "./types";

/** SR-U5c: sala llena o bloqueada (re-llamar con `allowRoomConflict`). */
export type RoomBusyState = RoomBusyResult & { payload: CreatePayload };
/** T3e-2u1: tope por intervalo lleno (re-llamar con `allowIntervalCap`). */
export type IntervalCapState = IntervalCapPromptData & { payload: CreatePayload };
/** CF-U1: el profesional atiende otro servicio a esa hora (re-llamar con `allowOtherService`). */
export type OtherServiceState = OtherServicePromptData & { payload: CreatePayload };

type PromptRef = MutableRefObject<HTMLDivElement | null>;

/**
 * CF5-M (§32): el botón del aviso que se clickeó dice «Creando…» al instante. Antes todos se deshabilitaban con el
 * mismo `pending` y ninguno decía nada: con la red lenta parecía que el click no había entrado. `index.tsx` corre cada
 * acción con su `key` de `useSaveAction` (`prompt:<acción>`) y pasa acá la que está en vuelo.
 *  - `confirm`: «Agendar igual» de los avisos del paciente; `next`: «Usar próximo libre»; `force`: sobreturno /
 *    cargar igual / agendar igual; `all` / `free`: las dos salidas del preflight de Varias sesiones.
 */
export const PROMPT_BUSY_KEYS = ["confirm", "next", "force", "all", "free"] as const;
export type PromptBusy = (typeof PROMPT_BUSY_KEYS)[number];

/**
 * PF1-Z-F1 (#1): a qué botón va el foco cuando aparece un aviso. El marcado con `data-prompt-primary` (la primaria
 * de cada aviso; en el de sala, la salida segura) y, si no hay, el primer botón habilitado. Solo habilitados: el
 * aviso puede pintarse con `pending` todavía en true; `index.tsx` reintenta cuando termina la transición.
 */
export function promptFocusTarget(root: Pick<ParentNode, "querySelector"> | null | undefined): HTMLElement | null {
  if (!root) return null;
  return (
    root.querySelector<HTMLElement>("[data-prompt-primary]:not(:disabled)") ??
    root.querySelector<HTMLElement>("button:not(:disabled)")
  );
}

/** "mar 09 mar 15:00" en hora AR (botón "Usar próximo libre" y listas). */
function fmtSlot(iso: string): string {
  return new Date(iso).toLocaleString("es-AR", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Argentina/Buenos_Aires",
  });
}

const WARN_BOX: CSSProperties = {
  padding: 14,
  borderRadius: 12,
  background: "var(--warn-bg)",
  border: "1px solid var(--warn-border)",
  display: "grid",
  gap: 10,
};
const WARN_GHOST: CSSProperties = { color: "var(--warn-fg)", borderColor: "var(--warn-border)" };

/** T3: fila del preflight con la fecha que pasa el tope por intervalo. */
const BATCH_INTERVAL_CAP_LABEL = "Tope completo";
const BATCH_INTERVAL_CAP_DETAIL = "Se omite salvo que la agendes igual (queda como sobreturno)";

export function BatchConflictPrompt({
  promptRef,
  batchConflict,
  pending,
  busy = null,
  onCreateAll,
  onCreateFreeOnly,
  onBack,
}: {
  promptRef: PromptRef;
  batchConflict: BatchConflictState;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  /** Crear todas: libres + sobreturnos + bloqueadas como sobreturno (`allowOverbooking: true`).
   *  `forceRoom` = agendar igual las fechas con la sala ocupada (`allowRoomConflict`, SR-D7).
   *  `forceCap` = «Agendar igual esas fechas» del tope por intervalo (`allowIntervalCap`, T3). */
  onCreateAll: (forceRoom: boolean, forceCap: boolean) => void;
  /** Crear solo las libres (`allowOverbooking: false`). */
  onCreateFreeOnly: (forceRoom: boolean, forceCap: boolean) => void;
  onBack: () => void;
}) {
  const plan = batchConflict.plan;
  // EV1-C1: en Clínica general (sin módulo `sesiones`) el batch son «turnos».
  const sesiones = useTenantModules().has("sesiones");
  const unit = sesiones ? "sesiones" : "turnos";
  // SR-D7: las fechas con la sala ocupada se OMITEN salvo que el usuario
  // marque agendarlas igual. Es un flag aparte del sobreturno (SR-D2), por
  // eso va como casilla y no se mezcla con "Crear todas". Sin salas
  // (`roomBusy` ausente en todas) no se dibuja nada nuevo.
  const [forceRoom, setForceRoom] = useState(false);
  // T3 (C-AS3): las fechas que pasan el tope por intervalo también se OMITEN
  // salvo «Agendar igual esas fechas» (entran como sobreturno, decisión 6).
  // Casilla propia: forzar la sala no fuerza el tope, ni al revés. Sin tope
  // (`intervalCapped` ausente en todas) no se dibuja nada nuevo.
  const [forceCap, setForceCap] = useState(false);
  const roomBusy = batchRoomBusyCounts(plan);
  const capped = batchIntervalCappedCounts(plan);
  const creatable = batchCreatableCounts(plan, forceRoom, forceCap);
  // Mismo vocabulario que el preview del modo Sesiones (B5.3,
  // `lib/sessions-mode-state`): estado principal por fecha (duplicado >
  // bloqueado > fuera de horario > sobreturno) y la línea de conteos.
  // B3.1: un bloqueo ya sube el status a "sobreturno" (cuenta en
  // `conflicted`); fuera de horario es solo aviso (decisión 2): esas fechas
  // cuentan como libres y se crean igual con cualquiera de los dos botones.
  const counts = countSessionStates(plan.dates);
  const line = countsLine(counts);
  const problems = plan.dates.filter(
    (d) => sessionDateState(d) !== "libre" || d.roomBusy === true || d.intervalCapped === true
  );
  return (
    <div ref={promptRef} role="alert" style={WARN_BOX}>
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>
        {problems.length} de {plan.requested} {unit} con aviso{line ? ` · ${line}` : ""}
      </div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        {creatable.freeOnly} se crean sin conflicto
        {counts["fuera-de-horario"] > 0 && " (incluye las fuera de horario: es solo un aviso)"}
        {plan.duplicates > 0 && ` · ${plan.duplicates} ya existen y no se pueden duplicar`}
        {roomBusy.total > 0 &&
          ` · ${roomBusy.total} con la sala ocupada${forceRoom ? "" : " (se omiten)"}`}
        {capped.total > 0 &&
          ` · ${batchIntervalCapLine(capped.total)}${forceCap ? " (van como sobreturno)" : " (se omiten)"}`}
        .
      </div>
      <div
        style={{
          fontSize: 11,
          color: "var(--navy-500)",
          maxHeight: 120,
          overflowY: "auto",
          display: "grid",
          gap: 2,
        }}
      >
        {problems.map((d) => {
          const desc = describeSessionDate(d);
          // Sala ocupada sola (fecha libre): es el estado de la fila. Con otro
          // aviso, va como aviso secundario.
          const roomOnly = d.roomBusy === true && desc.state === "libre";
          // T3: tope solo (fecha libre, sin sala ocupada) = estado de la fila;
          // con otro aviso, va como secundario.
          const capOnly = d.intervalCapped === true && desc.state === "libre" && !roomOnly;
          // CF-D4: la fecha que pisa otro servicio ya viene plegada en «sobreturno»; el detalle genérico («El cupo de
          // ese horario está completo») mentía el motivo. Con otro estado (bloqueada, etc.) va como secundario.
          const otherAsDetail = d.otherServiceBusy === true && desc.state === "sobreturno";
          const detail = otherAsDetail ? `${BATCH_OTHER_SERVICE_LABEL} a esa hora` : desc.detail;
          return (
            <div key={d.iso}>
              <span className="k-mono">{fmtSlot(d.iso)}</span> ·{" "}
              <strong>{capOnly ? BATCH_INTERVAL_CAP_LABEL : roomOnly ? BATCH_ROOM_BUSY_LABEL : desc.label}</strong>
              {capOnly
                ? ` — ${BATCH_INTERVAL_CAP_DETAIL}`
                : roomOnly
                  ? ` — ${BATCH_ROOM_BUSY_DETAIL}`
                  : detail
                    ? ` — ${detail}`
                    : ""}
              {desc.extra ? ` (${desc.extra.toLowerCase()})` : ""}
              {d.roomBusy === true && !roomOnly ? ` (${BATCH_ROOM_BUSY_LABEL.toLowerCase()})` : ""}
              {d.intervalCapped === true && !capOnly ? ` (${BATCH_INTERVAL_CAP_LABEL.toLowerCase()})` : ""}
              {d.otherServiceBusy === true && !otherAsDetail ? ` (${BATCH_OTHER_SERVICE_LABEL.toLowerCase()})` : ""}
            </div>
          );
        })}
      </div>
      {roomBusy.total > 0 && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, color: "var(--navy-700)" }}>
          <input
            type="checkbox"
            checked={forceRoom}
            disabled={pending}
            onChange={(e) => setForceRoom(e.target.checked)}
          />
          Agendar igual {roomBusy.total === 1 ? "la fecha" : `las ${roomBusy.total} fechas`} con la sala ocupada
        </label>
      )}
      {capped.total > 0 && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, color: "var(--navy-700)" }}>
          <input
            type="checkbox"
            checked={forceCap}
            disabled={pending}
            onChange={(e) => setForceCap(e.target.checked)}
          />
          {batchIntervalCapForceLabel(capped.total)} (quedan como sobreturno)
        </label>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {plan.conflicted > 0 ? (
          <>
            <Button
              type="button"
              variant="primary"
              data-prompt-primary="true"
              busy={busy === "all"}
              busyText="Creando…"
              disabled={pending}
              onClick={() => onCreateAll(forceRoom, forceCap)}
            >
              Crear todas ({creatable.all}, bloqueadas y sobreturnos como sobreturno)
            </Button>
            <Button
              type="button"
              variant="ghost"
              busy={busy === "free"}
              busyText="Creando…"
              disabled={pending || creatable.freeOnly === 0}
              onClick={() => onCreateFreeOnly(forceRoom, forceCap)}
              style={WARN_GHOST}
            >
              Crear solo las libres ({creatable.freeOnly})
            </Button>
          </>
        ) : (
          // Sin sobreturnos ni bloqueos (solo fuera de horario y/o
          // duplicados): las dos opciones crearían lo mismo → un solo botón.
          <Button
            type="button"
            variant="primary" data-prompt-primary="true"
            busy={busy === "free"}
            busyText="Creando…"
            disabled={pending || creatable.freeOnly === 0}
            onClick={() => onCreateFreeOnly(forceRoom, forceCap)}
          >
            Crear{" "}
            {creatable.freeOnly === 1
              ? sesiones ? "la sesión" : "el turno"
              : sesiones ? `las ${creatable.freeOnly} sesiones` : `los ${creatable.freeOnly} turnos`}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onBack} disabled={pending}>
          Volver atrás
        </Button>
      </div>
    </div>
  );
}

export function PatientOverlapPrompt({
  promptRef,
  patientOverlap,
  pending,
  busy = null,
  onConfirm,
  onCancel,
}: {
  promptRef: PromptRef;
  patientOverlap: PatientOverlapState;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      ref={promptRef}
      role="alert"
      style={{
        padding: 14,
        borderRadius: 12,
        background: "rgba(31,79,190,0.08)",
        border: "1px solid rgba(31,79,190,0.28)",
        display: "grid",
        gap: 10,
      }}
    >
      <div style={{ fontSize: 13, color: "var(--sky-700)", fontWeight: 700 }}>
        Se superpone con otro turno del paciente
      </div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        Ya tiene un turno a las{" "}
        {new Date(patientOverlap.existingISO).toLocaleString("es-AR", {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
          timeZone: "America/Argentina/Buenos_Aires",
        })}{" "}
        que se cruza con este horario. Puede ser intencional (dos servicios en
        paralelo). ¿Crear igual?
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Button busy={busy === "confirm"} busyText="Creando…" type="button" variant="primary" data-prompt-primary="true" onClick={onConfirm} disabled={pending}>
          Sí, crear superpuesto
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}

export function SamePatientPrompt({
  promptRef,
  samePatient,
  pending,
  busy = null,
  onConfirm,
  onCancel,
}: {
  promptRef: PromptRef;
  samePatient: SamePatientState;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      ref={promptRef}
      role="alert"
      style={{
        padding: 14,
        borderRadius: 12,
        background: "rgba(31,79,190,0.08)",
        border: "1px solid rgba(31,79,190,0.28)",
        display: "grid",
        gap: 10,
      }}
    >
      <div style={{ fontSize: 13, color: "var(--sky-700)", fontWeight: 700 }}>
        Este paciente ya tiene {samePatient.count === 1 ? "un turno" : `${samePatient.count} turnos`} hoy
      </div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        El primero es a las{" "}
        {new Date(samePatient.existingISO).toLocaleString("es-AR", {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
          timeZone: "America/Argentina/Buenos_Aires",
        })}
        . ¿Agregar otro turno para hoy?
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Button busy={busy === "confirm"} busyText="Creando…" type="button" variant="primary" data-prompt-primary="true" onClick={onConfirm} disabled={pending}>
          Sí, agregar otro turno
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}

export function ConflictPrompt({
  promptRef,
  conflict,
  pending,
  busy = null,
  onUseSuggestedSlot,
  onForceOverbooking,
  onBack,
}: {
  promptRef: PromptRef;
  conflict: ConflictState;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  /** Solo se ofrece si hay `nextFreeISO`. */
  onUseSuggestedSlot: () => void;
  onForceOverbooking: () => void;
  onBack: () => void;
}) {
  return (
    <div
      ref={promptRef}
      role="alert"
      style={{
        padding: 14,
        borderRadius: 12,
        background: "var(--warn-bg)",
        border: "1px solid var(--warn-border)",
        display: "grid",
        gap: 10,
      }}
    >
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>
        ⚠ {conflict.practitionerName} ya tiene un turno en ese horario
      </div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        {/* EV1-C1: neutral en las dos verticales (antes «kine»: en Clínica
            general el profesional no es kinesiólogo). */}
        Otros profesionales pueden tener turnos al mismo tiempo (varios en
        paralelo), pero el mismo profesional no puede atender dos pacientes en simultáneo.
        Tenés dos opciones:
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {conflict.nextFreeISO && (
          <Button busy={busy === "next"} busyText="Creando…"
            type="button"
            variant="primary" data-prompt-primary="true"
            onClick={onUseSuggestedSlot}
            disabled={pending}
          >
            Usar próximo libre ·{" "}
            {new Date(conflict.nextFreeISO).toLocaleString("es-AR", {
              weekday: "short",
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
              timeZone: "America/Argentina/Buenos_Aires",
            })}
          </Button>
        )}
        <Button busy={busy === "force"} busyText="Creando…"
          type="button"
          variant="ghost"
          onClick={onForceOverbooking}
          disabled={pending}
          style={{ color: "var(--warn-fg)", borderColor: "var(--warn-border)" }}
        >
          Forzar sobreturno
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={onBack}
          disabled={pending}
        >
          Volver atrás
        </Button>
      </div>
    </div>
  );
}

/** Turno sobre un bloqueo de agenda (TimeBlock). Forzado queda como sobreturno. */
export function BlockedPrompt({
  promptRef,
  blocked,
  pending,
  busy = null,
  onForce,
  onUseSuggestedSlot,
  onBack,
}: {
  promptRef: PromptRef;
  blocked: BlockedState;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  /** Re-llamar con `allowBlocked: true`. */
  onForce: () => void;
  /** Solo se ofrece si hay `nextFreeISO`. */
  onUseSuggestedSlot: () => void;
  onBack: () => void;
}) {
  return (
    <div ref={promptRef} role="alert" style={WARN_BOX}>
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>
        Este horario está bloqueado{blocked.reason ? `: ${blocked.reason}` : ""}
      </div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        La agenda de {blocked.practitionerName} está bloqueada en ese horario. Si lo cargás igual,
        queda marcado como sobreturno.
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {blocked.nextFreeISO && (
          <Button busy={busy === "next"} busyText="Creando…" type="button" variant="primary" data-prompt-primary="true" onClick={onUseSuggestedSlot} disabled={pending}>
            Usar próximo libre · {fmtSlot(blocked.nextFreeISO)}
          </Button>
        )}
        <Button busy={busy === "force"} busyText="Creando…" type="button" variant="ghost" onClick={onForce} disabled={pending} style={WARN_GHOST}>
          Cargar como sobreturno
        </Button>
        <Button type="button" variant="ghost" onClick={onBack} disabled={pending}>
          Volver
        </Button>
      </div>
    </div>
  );
}

/** Turno fuera de la franja del profesional (o un día que no atiende). Solo aviso. */
export function OutOfHoursPrompt({
  promptRef,
  outOfHours,
  pending,
  busy = null,
  onForce,
  onUseSuggestedSlot,
  onBack,
}: {
  promptRef: PromptRef;
  outOfHours: OutOfHoursState;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  /** Re-llamar con `allowOutOfHours: true`. */
  onForce: () => void;
  /** Solo se ofrece si hay `nextFreeISO`. */
  onUseSuggestedSlot: () => void;
  onBack: () => void;
}) {
  return (
    <div ref={promptRef} role="alert" style={WARN_BOX}>
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>
        Fuera del horario de {outOfHours.practitionerName}
      </div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        Ese día u horario no está en su agenda de atención. Podés cargarlo igual (por ejemplo, un
        turno acordado aparte) o usar el próximo horario libre.
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {outOfHours.nextFreeISO && (
          <Button busy={busy === "next"} busyText="Creando…" type="button" variant="primary" data-prompt-primary="true" onClick={onUseSuggestedSlot} disabled={pending}>
            Usar próximo libre · {fmtSlot(outOfHours.nextFreeISO)}
          </Button>
        )}
        <Button busy={busy === "force"} busyText="Creando…" type="button" variant="ghost" onClick={onForce} disabled={pending} style={WARN_GHOST}>
          Cargar igual
        </Button>
        <Button type="button" variant="ghost" onClick={onBack} disabled={pending}>
          Volver
        </Button>
      </div>
    </div>
  );
}

/**
 * B2 (revisión b de SR): "Elegir otra sala" desmonta el aviso, que tenía el
 * foco; sin esto caía al body del modal. Lo lleva al select "Sala" del form
 * (`TelemedicineSection`, `name="roomId"`). `Select` de `../controls` no expone
 * ref, así que se busca por nombre dentro del form. Sin select, no hace nada.
 */
export function focusRoomSelect(root: Pick<ParentNode, "querySelector"> | null | undefined): void {
  root?.querySelector<HTMLSelectElement>('select[name="roomId"]')?.focus();
}

/**
 * SR-U5c: la sala del turno está llena (profesionales a la vez, SR-D1) o
 * bloqueada (`TimeBlock.roomId`, §17.5). Forzar NO es sobreturno (SR-D2):
 * "Agendar igual" re-llama con `allowRoomConflict`. "Elegir otra sala" cierra
 * el aviso y deja el select "Sala" a mano.
 */
export function RoomBusyPrompt({
  promptRef,
  roomBusy,
  pending,
  busy = null,
  onForce,
  onBack,
}: {
  promptRef: PromptRef;
  roomBusy: RoomBusyResult;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  onForce: () => void;
  onBack: () => void;
}) {
  const copy = roomBusyCopy(roomBusy);
  return (
    <div ref={promptRef} role="alert" style={WARN_BOX}>
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>{copy.title}</div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>{copy.detail}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Button busy={busy === "force"} busyText="Creando…" type="button" variant="ghost" onClick={onForce} disabled={pending} style={WARN_GHOST}>
          {copy.confirmLabel}
        </Button>
        {/* PF1-Z-F1: sin primaria visual; el foco va a la salida segura (un Enter de más no agenda la sala llena). */}
        <Button type="button" variant="ghost" data-prompt-primary="true" onClick={onBack} disabled={pending}>
          {copy.backLabel}
        </Button>
      </div>
    </div>
  );
}

/**
 * T3e-2u1 (C-AS3, decisión 6): el profesional ya tiene `cap` turnos que
 * empiezan en ese intervalo. Titular literal de C-AS3 (sale de
 * `lib/booking-force-flags.ts`, el mismo del drawer). Forzar ES sobreturno:
 * "Cargar como sobreturno" re-llama con `allowIntervalCap`. Mismo patrón de
 * botones que `BlockedPrompt` (próximo libre primario si hay).
 */
export function IntervalCapPrompt({
  promptRef,
  intervalCap,
  pending,
  busy = null,
  onForce,
  onUseSuggestedSlot,
  onBack,
}: {
  promptRef: PromptRef;
  intervalCap: IntervalCapPromptData;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  /** Re-llamar con `allowIntervalCap: true`. */
  onForce: () => void;
  /** Solo se ofrece si hay `nextFreeISO`. */
  onUseSuggestedSlot: () => void;
  onBack: () => void;
}) {
  const copy = intervalCapPromptCopy(intervalCap);
  return (
    <div ref={promptRef} role="alert" style={WARN_BOX}>
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>{copy.title}</div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>{copy.detail}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {intervalCap.nextFreeISO && (
          <Button busy={busy === "next"} busyText="Creando…" type="button" variant="primary" data-prompt-primary="true" onClick={onUseSuggestedSlot} disabled={pending}>
            Usar próximo libre · {fmtSlot(intervalCap.nextFreeISO)}
          </Button>
        )}
        <Button busy={busy === "force"} busyText="Creando…" type="button" variant="ghost" onClick={onForce} disabled={pending} style={WARN_GHOST}>
          {copy.confirmLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onBack} disabled={pending}>
          Volver
        </Button>
      </div>
    </div>
  );
}

/**
 * CF-U1 (§28, decisiones 1 y 2, CF-D4): el profesional ya atiende OTRO servicio (de otro paciente) a esa hora y no
 * tiene «Atiende servicios distintos a la vez». El staff puede forzarlo: "Cargar como sobreturno" re-llama con
 * `allowOtherService` (queda sobreturno). Sin botón de próximo libre: el pedido fue mostrarlo como dato y que el
 * staff elija el horario a mano. El foco va a la salida segura (como el de sala): un Enter de más no carga el
 * sobreturno.
 */
export function OtherServicePrompt({
  promptRef,
  otherService,
  pending,
  busy = null,
  onForce,
  onBack,
}: {
  promptRef: PromptRef;
  otherService: OtherServicePromptData;
  pending: boolean;
  /** CF5-M: qué botón del aviso se clickeó (dice «Creando…»); `pending` deshabilita el resto. */
  busy?: PromptBusy | null;
  /** Re-llamar con `allowOtherService: true` (más los flags ya confirmados). */
  onForce: () => void;
  /** Cierra el aviso y deja el horario a mano. */
  onBack: () => void;
}) {
  const copy = otherServicePromptCopy(otherService);
  return (
    <div ref={promptRef} role="alert" style={WARN_BOX}>
      <div style={{ fontSize: 13, color: "var(--warn-fg)", fontWeight: 700 }}>{copy.title}</div>
      <div style={{ fontSize: 12, color: "var(--navy-700)", lineHeight: 1.45 }}>
        {copy.detail}
        {copy.nextFreeLine && (
          <>
            <br />
            {copy.nextFreeLine}
          </>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Button busy={busy === "force"} busyText="Creando…" type="button" variant="ghost" onClick={onForce} disabled={pending} style={WARN_GHOST}>
          {copy.confirmLabel}
        </Button>
        <Button type="button" variant="ghost" data-prompt-primary="true" onClick={onBack} disabled={pending}>
          {copy.backLabel}
        </Button>
      </div>
    </div>
  );
}

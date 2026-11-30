"use client";

import type { BookingStatus } from "@prisma/client";
import { Button } from "@/components/ui/button";
import { IconCheck } from "@/components/ui/icons";
import type { BookingClinicalNoteView } from "@/lib/clinical-notes-types";
import { formatARS } from "@/lib/format";
import { menuLabel } from "./styles";

/** Toast de éxito por estado (el resto cae en "Turno actualizado"). */
export const STATUS_TOAST: Partial<Record<BookingStatus, string>> = {
  CONFIRMED: "Turno confirmado",
  COMPLETED: "Turno marcado como realizado",
  NO_SHOW: "Turno marcado como ausente",
  CANCELLED: "Turno cancelado",
};

/**
 * S19c (C13, PQ-05): descripción del toast al dejar un turno de PLAN en
 * Ausente o Cancelado. El ausente ni consume la sesión ni se cobra: la sesión
 * queda "sin turno" para reprogramar (PLANES §C4). `null` = turno suelto u otro
 * estado (toast sin descripción, como antes).
 */
export function planStatusToastDescription(
  status: BookingStatus,
  plan: { isPlan: boolean; ordinal: number | null }
): string | null {
  if (!plan.isPlan || (status !== "NO_SHOW" && status !== "CANCELLED")) return null;
  const session = plan.ordinal != null ? `La sesión ${plan.ordinal}` : "La sesión";
  return `${session} queda sin turno para reprogramar.`;
}

/**
 * EV2-3b: ¿vale la pena pedir la evolución del turno (fila «Evolución» del drawer)? Espejo de UI: la barrera es
 * `getBookingClinicalNote`. Sin paciente (guest) no hay HC; sin `clinical.read` (Secretaria, Titular que no
 * atiende) el server devuelve null igual, así que no se gasta el viaje; sin el módulo `evoluciones` tampoco.
 * Vive acá y no en `./clinical-note-row` porque esa fila va en un chunk aparte.
 */
export function clinicalNoteRowEligible(input: {
  patientId: string | null;
  caps: ReadonlySet<string>;
  evolutionsModule: boolean;
}): boolean {
  return !!input.patientId && input.evolutionsModule && input.caps.has("clinical.read");
}

/**
 * EV2-3b: toast «Cargar evolución» al marcar Realizado (Atendido) solo si el server dice que el actor puede crear
 * la evolución de ESTE turno ahora (`canCreate` = escritura clínica con profesional + turno válido + sin raíz
 * viva). El drawer relee la vista DESPUÉS del cambio: un Ausente que pasa a Realizado no se podía cargar antes.
 */
export function offersNoteAfterStatus(status: BookingStatus, view: BookingClinicalNoteView | null): boolean {
  return status === "COMPLETED" && view?.canCreate === true;
}

/** EV2-3b: acción del toast de «Realizado» cuando el actor puede cargar la evolución del turno. */
export const NOTE_TOAST_ACTION_LABEL = "Cargar ficha";

/**
 * EV2-Z bajo: con acción el toast dura 10 s. Con el default de éxito se iba antes de que el profesional terminara de
 * leerlo y llegara al botón (y la acción es la puerta más corta a la evolución del turno).
 */
export const NOTE_TOAST_DURATION_MS = 10_000;

/**
 * EV2-Z bajo: «Archivar turno» deshabilitado si el turno tiene evolución (viva o anulada: el server lo rechaza con
 * `BOOKING_HAS_CLINICAL_NOTE_ERROR`, mismo sentido). BC4 (ARC-U-AG): era «…en vez de eliminarlo.».
 */
export const ARCHIVE_BLOCKED_BY_NOTE_HINT = "Tiene una ficha: cancelalo en vez de eliminarlo.";

/**
 * BC4 (ARC-U-AG, C-ARC10): copy de «Archivar turno» del drawer. Son los textos de `ARCHIVE_COPY` (`lib/archive-types`)
 * COPIADOS a propósito: ese módulo trae zod y los schemas de Archivados, y el drawer es un chunk de `/agenda` (179,4/180,
 * §G-5). La paridad la fija `[ARC-U-AG4]`. Sin [Deshacer] en `/agenda` (D-ARC-22, §H-12): se restaura desde
 * Configuración → Archivados.
 *
 * HF-ARC (29-nov, reporte de Martin en prod: «No encuentro, como admin/Secretaría, cómo eliminar un turno»): el
 * disparador, el título y el botón del confirm vuelven a decir «Eliminar» (es la palabra que se busca); el mensaje
 * sigue siendo el de Archivados (`ARCHIVE_COPY.confirmArchive`, `[ARC-U-AG4]`), que aclara que se restaura. Nada se
 * borra en duro: la action sigue siendo `archiveBooking` y Archivados sigue diciendo «archivar» / «restaurar».
 */
export const ARCHIVE_BOOKING_COPY = {
  confirmTitle: "¿Eliminar este turno?",
  confirmMessage: "Se mueve a Archivados, en Configuración. Lo podés restaurar.",
  confirmLabel: "Eliminar",
  success: "Movido a Archivados.",
  errorTitle: "No pudimos eliminar el turno",
  // BC4 ZB-1: archivar un turno que no estaba cancelado lo CANCELA (`lib/archived/booking.ts`: PENDING/CONFIRMED con el
  // aviso de cancelación al paciente; COMPLETED/NO_SHOW también pasan a CANCELLED) y restaurarlo lo devuelve cancelado.
  // El confirm de siempre («Lo podés restaurar») hacía creer que el turno volvía como estaba.
  confirmMessageLive:
    "Se cancela, con los mismos avisos que al cancelarlo. Se mueve a Archivados, en Configuración. Lo podés restaurar. Si lo restaurás, vuelve cancelado.",
  confirmMessageClosed:
    "Queda cancelado y se mueve a Archivados, en Configuración. Lo podés restaurar. Si lo restaurás, vuelve cancelado.",
  successLive: "Turno cancelado y movido a Archivados.",
} as const;

/**
 * BC4 ZB-1: qué dice el confirm y el toast de «Archivar» según el estado del turno, y si el [Deshacer] (solo el perfil
 * lo ofrece, D-ARC-22) deshace de verdad: con un turno que no estaba cancelado no deshace la cancelación ni el aviso que
 * ya le llegó al paciente, así que no se ofrece. Lo usan el drawer y Turnos del perfil.
 */
export function archiveBookingCopyFor(status: BookingStatus): { message: string; success: string; undoable: boolean } {
  if (status === "CANCELLED") {
    return { message: ARCHIVE_BOOKING_COPY.confirmMessage, success: ARCHIVE_BOOKING_COPY.success, undoable: true };
  }
  const live = status === "PENDING" || status === "CONFIRMED";
  return {
    message: live ? ARCHIVE_BOOKING_COPY.confirmMessageLive : ARCHIVE_BOOKING_COPY.confirmMessageClosed,
    success: ARCHIVE_BOOKING_COPY.successLive,
    undoable: false,
  };
}

/** ¿La vista del turno trae alguna evolución (viva o anulada)? `null` (sin acceso / no leída) = no se sabe → false. */
export function bookingHasClinicalNote(view: BookingClinicalNoteView | null): boolean {
  return !!view && (!!view.note || view.voided.length > 0);
}

/**
 * EV2-3b: toast de éxito del cambio de estado. `onCreateNote` llega solo si el server dijo que el actor puede
 * crear la evolución de este turno (`offersNoteAfterStatus` en `./clinical-note-row`); la acción abre el
 * editor (la barrera real es `createClinicalNote`). Sin `onCreateNote` es el toast de siempre.
 */
export function statusToastPayload(
  status: BookingStatus,
  opts: { description?: string | null; onCreateNote?: (() => void) | null } = {}
): {
  title: string;
  options?: { description?: string; duration?: number; action?: { label: string; onClick: () => void } };
} {
  const title = STATUS_TOAST[status] ?? "Turno actualizado";
  const options: { description?: string; duration?: number; action?: { label: string; onClick: () => void } } = {};
  if (opts.description) options.description = opts.description;
  if (status === "COMPLETED" && opts.onCreateNote) {
    options.action = { label: NOTE_TOAST_ACTION_LABEL, onClick: opts.onCreateNote };
    options.duration = NOTE_TOAST_DURATION_MS;
  }
  return Object.keys(options).length > 0 ? { title, options } : { title };
}

/** CF5-T: texto de «Eliminar turno» mientras archiva (BC4 lo pasó a «Archivando…»; HF-ARC lo volvió a «Eliminando…»). */
export const ARCHIVE_BUSY_TEXT = "Eliminando…";

/** CF5-T: texto del botón de estado que se clickeó mientras guarda (el resto queda apagado, sin texto nuevo). */
export const STATUS_BUSY_TEXT = "Guardando…";

/** HF-ARC: el rótulo del disparador (ver `ARCHIVE_BOOKING_COPY`). */
export const ARCHIVE_BOOKING_LABEL = "Eliminar turno";

/**
 * «Eliminar turno» (turno suelto; el de plan ofrece «Cancelalo»). BC4 (C-ARC10): pasó de «Eliminar turno» a «Archivar
 * turno» y HF-ARC lo volvió a «Eliminar turno» (Martin no lo encontraba); igual que desde BC4, el turno queda CANCELLED
 * y en Archivados (nada se borra en duro, C-ARC6). EV2-Z bajo: con una evolución (viva o anulada) el
 * server rechaza archivarlo (la HC nunca se esconde, D-ARC-2): se deshabilita con el porqué en vez de dejar apretar y
 * fallar. `blockedByNote` solo lo puede saber quien lee la fila «Evolución»; para la Secretaria queda habilitado y la
 * barrera sigue siendo el server (`BOOKING_ARCHIVE_CLINICAL_ERROR`).
 */
export function ArchiveBookingButton({
  onArchive,
  pending,
  busy = false,
  blockedByNote,
}: {
  onArchive: () => void;
  pending: boolean;
  /**
   * CF5-T: el archivado de ESTE botón está en vuelo (`save.isBusy("archive")`). Antes el botón solo se apagaba con el
   * `pending` compartido del drawer y se veía igual que «no se puede»: el usuario volvía a hacer clic.
   */
  busy?: boolean;
  blockedByNote: boolean;
}) {
  return (
    <div style={{ display: "grid", gap: 2, marginTop: 4, justifyItems: "start" }}>
      <button
        type="button"
        onClick={onArchive}
        disabled={pending || busy || blockedByNote}
        aria-busy={busy || undefined}
        aria-describedby={blockedByNote ? "booking-archive-hint" : undefined}
        style={{
          background: "transparent",
          border: "none",
          color: blockedByNote ? "var(--navy-300)" : "var(--danger-fg)",
          cursor: blockedByNote ? "not-allowed" : "pointer",
          fontSize: 12.5,
          fontWeight: 700,
          padding: 0,
        }}
      >
        {busy ? ARCHIVE_BUSY_TEXT : ARCHIVE_BOOKING_LABEL}
      </button>
      {blockedByNote && (
        <span id="booking-archive-hint" style={{ fontSize: 12, color: "var(--navy-500)" }}>
          {ARCHIVE_BLOCKED_BY_NOTE_HINT}
        </span>
      )}
    </div>
  );
}

/**
 * Grilla "Cambiar estado" (Realizado / Confirmar / Ausente / Cancelar, sin la del estado actual: G7).
 *
 * Contrato: solo presenta. `onSetStatus` es el `setStatus` del drawer, que lleva
 * el lock optimista (`expectedUpdatedAt`) y el re-chequeo de cupo / superposición
 * al reactivar. Quien la renderiza decide si se muestra: `canOperate`
 * (P0-S07u; antes `patientAccess !== "basic"`). La Secretaria con
 * `agenda.operateAll` la ve completa, Cancelar incluido; un PRACTITIONER en
 * básico no. Archivar NO está acá: su gate (C-ARC2) vive en `bookingDrawerAccess` (`./types`).
 *
 * S19c: `planSession` (turno de plan) suma la línea de ayuda de C13: Ausente y
 * Cancelar no consumen la sesión, que queda "sin turno" para reprogramar.
 */
export function StatusActions({
  pending,
  busyStatus = null,
  onSetStatus,
  planSession,
  current,
}: {
  pending: boolean;
  /**
   * CF5-T: el estado cuyo botón se clickeó y está guardando (`status:<S>` del `useSaveAction` del drawer). SOLO ese
   * botón dice «Guardando…» con `aria-busy`; los otros quedan apagados por `pending`. Antes los cuatro se apagaban
   * iguales y no se sabía qué se había tocado.
   */
  busyStatus?: BookingStatus | null;
  onSetStatus: (status: BookingStatus) => void;
  /** Turno de plan: `ordinal` de la sesión (null si la proyección no lo trae). */
  planSession?: { ordinal: number | null } | null;
  /** G7: estado actual del turno; su botón no se ofrece (era «Confirmar» primario sobre un turno ya confirmado). */
  current?: BookingStatus;
}) {
  const options = statusActionOptions(current);
  const primary = options.find((o) => o.primary);
  const rest = options.filter((o) => !o.primary);
  return (
    <div>
      <div style={menuLabel}>Cambiar estado</div>
      <div style={{ display: "grid", gap: 6 }}>
        {primary && (
          <Button
            variant="primary"
            onClick={() => onSetStatus(primary.status)}
            disabled={pending}
            busy={busyStatus === primary.status}
            busyText={STATUS_BUSY_TEXT}
            style={{ justifyContent: "center" }}
          >
            <IconCheck size={12} stroke={3} /> {primary.label}
          </Button>
        )}
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${rest.length}, minmax(0, 1fr))`, gap: 6 }}>
          {rest.map((o) => (
            <Button
              key={o.status}
              variant="ghost"
              onClick={() => onSetStatus(o.status)}
              disabled={pending}
              busy={busyStatus === o.status}
              busyText={STATUS_BUSY_TEXT}
              style={{
                justifyContent: "center",
                ...(o.status === "CANCELLED" ? { color: "var(--danger-fg)" } : null),
              }}
            >
              {o.label}
            </Button>
          ))}
        </div>
      </div>
      {planSession && (
        <div style={{ fontSize: 11.5, color: "var(--navy-500)", marginTop: 6 }}>
          Ausente o Cancelar turno no consumen la sesión:{" "}
          {planSession.ordinal != null ? `la sesión ${planSession.ordinal}` : "la sesión"} queda sin turno para
          reprogramar.
        </div>
      )}
    </div>
  );
}

/**
 * PF1-Z-F1 (#6): confirmación de «Cancelar turno» del drawer (antes un click lo cancelaba). Nombra paciente y fecha
 * en hora AR para que no haya duda de cuál; el «no» es «Volver» (dos «Cancelar» en el mismo diálogo confunden).
 * «Ausente» queda en un click: no se confunde con cerrar y es la marca de todos los días de la recepción (se corrige
 * desde el mismo menú).
 */
/**
 * TP-3k (§25.1 #2, decisión 2 del 19-oct): los reintegros se hacen DESDE Mercado Pago; la app no devuelve plata. Por
 * eso la confirmación de cancelar un turno con seña lo avisa ANTES (después lo repite el `notice` del server en el
 * toast). Literal de `depositRefundNotice` (`lib/online-charge-logic.ts`) y no un import: ese módulo arrastra la
 * decisión del turnero y el saneo del comprobante (ver `lib/booking-collect.ts`) y `/agenda` tiene 0,2 kB de margen.
 * El test `[TP-3k]` fija que los dos textos son iguales. `null` = sin seña (0, ausente o no entero).
 */
export function depositCancelWarning(onlineDepositCents: number | null | undefined): string | null {
  if (typeof onlineDepositCents !== "number" || !Number.isInteger(onlineDepositCents) || onlineDepositCents <= 0) {
    return null;
  }
  return `Este turno tiene una seña de ${formatARS(onlineDepositCents)}: si corresponde, reintegrala desde Mercado Pago.`;
}

export function cancelBookingConfirm(b: {
  patientName: string;
  scheduledFor: string;
  /** TP-3k: Σ de señas PAID del turno (cable `od` de la agenda); se omite si es 0. */
  onlineDepositCents?: number | null;
}): {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: "danger";
} {
  const when = new Date(b.scheduledFor).toLocaleString("es-AR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Argentina/Buenos_Aires",
  });
  return {
    title: `¿Cancelar el turno de ${b.patientName} del ${when}?`,
    message: [
      "El horario queda libre en la agenda. Si fue un error, lo podés reactivar desde «Cambiar estado».",
      depositCancelWarning(b.onlineDepositCents),
    ]
      .filter(Boolean)
      .join(" "),
    confirmLabel: "Cancelar turno",
    cancelLabel: "Volver",
    tone: "danger",
  };
}

export type StatusActionOption = { status: BookingStatus; label: string; primary: boolean };

/**
 * G7 (VX0-b): qué transiciones ofrece «Cambiar estado». Sin la del estado actual (no se «confirma» un turno
 * confirmado) y con UNA sola primaria: «Realizado», la siguiente lógica del día (antes convivían tres jerarquías:
 * Confirmar azul, Realizado lima y dos ghost). Un turno ya Realizado no tiene primaria: las otras quedan para corregir.
 */
export function statusActionOptions(current?: BookingStatus): StatusActionOption[] {
  const all: StatusActionOption[] = [
    { status: "COMPLETED", label: "Realizado", primary: true },
    { status: "CONFIRMED", label: "Confirmar", primary: false },
    { status: "NO_SHOW", label: "Ausente", primary: false },
    // PF1-Z-F1 (#6): «Cancelar» a secas se leía como «cerrar el drawer» y cancelaba el turno en un click.
    { status: "CANCELLED", label: "Cancelar turno", primary: false },
  ];
  return all.filter((o) => o.status !== current);
}

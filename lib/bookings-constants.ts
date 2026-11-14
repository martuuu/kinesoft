/**
 * Copy de los rechazos de los write-paths de turnos (S07c, ES2b P2.0).
 *
 * Por qué un archivo aparte: hasta S07c vivían como `const` privadas de
 * `lib/bookings.ts`, que es `"use server"` (solo puede exportar funciones
 * async). Con el core extraído a `lib/bookings-core.ts` (server-only) los
 * mismos textos los necesitan el wrapper (`updateBooking`, `createBooking`…),
 * el core y, en P2.1, los write-paths de Planes (S12, S11e) que llaman al core
 * y traducen su outcome. Una sola fuente: si cada uno copiaba el texto, el
 * mismo rechazo terminaba con dos redacciones distintas en la UI.
 *
 * Puro (sin `server-only`): son strings, no filtran nada y la UI podría
 * compararlos. Los textos son LITERALES de antes de S07c: los tests de paridad
 * (`bookings-*`, `authz-matrix`) afirman sobre ellos.
 */
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";

/**
 * Acceso básico = solo ver (decisión del dueño, 30-sep). Un PRACTITIONER sin
 * acceso completo al paciente VE el turno pero no lo modifica: ni estado,
 * reprogramación, borrado, cobros o notas, ni crea turnos para ese paciente.
 * Antes solo lo "reflejaba" la UI (y ni eso: el drawer mostraba Editar), y el
 * servidor aceptaba todo — un kine con acceso básico podía pisar las notas o
 * borrar el turno de un paciente ajeno.
 */
export const BASIC_ACCESS_ERROR =
  "Tenés acceso básico a este paciente: podés ver el turno pero no modificarlo. Pedile al profesional a cargo que te lo comparta.";

export const SAME_INSTANT_ERROR =
  "El paciente ya tiene un turno que arranca exactamente a esa hora. Movelo aunque sea unos minutos para poder cargarlo.";

/** Variante de `updateBooking` (reprogramar sobre un instante ocupado por el mismo paciente). */
export const UPDATE_SAME_INSTANT_ERROR =
  "El paciente ya tiene un turno que se superpone con ese horario: arranca exactamente a esa hora. Movelo aunque sea unos minutos.";

export const PATIENT_OVERLAP_ERROR = "El paciente ya tiene un turno que se superpone con ese horario.";

export const STALE_ERROR = "El turno cambió en otra sesión. Refrescá la agenda y reintentá.";

/**
 * Re-vínculo de paciente sin `clinical.read` (E1, PLANES §S07sb): mover un
 * turno de un paciente a otro arrastra su título, descripción y notas, que
 * pueden ser clínicos y que la Secretaria ni ve. Solo se permite si están
 * vacíos; si no, que lo cambie el profesional.
 */
export const CLINICAL_RELINK_ERROR = "Este turno tiene datos clínicos: pedile al profesional que lo cambie";

export const SERVICE_DISABLED_ERROR = (serviceName: string) =>
  `Este profesional no tiene habilitado el servicio «${serviceName}». Elegí otro profesional o habilitalo desde ${pathHintText(PATH_HINTS.profesionales)}.`;
export const BAD_LOCATION_ERROR = "Sede inválida o archivada. Elegí otra sede.";

// ─── Salas (corrida SR; copy del relevamiento UI y de §17.5) ───

/**
 * Sala elegida que no existe, es de otro consultorio, está archivada o no es
 * de la sede del turno (outcome `bad-room` del core). No se escribe nada.
 */
export const BAD_ROOM_ERROR = "Esa sala no está disponible en esa sede.";
/**
 * Sala llena: ya atienden ahí tantos profesionales como su capacidad (SR-D1).
 * Forzable con `allowRoomConflict`, que NO es sobreturno (SR-D2).
 */
export const ROOM_BUSY_ERROR = (roomName: string) =>
  `${roomName} ya está ocupado a esa hora. Elegí otra sala o asignalo igual.`;
/** Sala tapada por un bloqueo de sala (`TimeBlock.roomId`, §17.5). Mismo forzado que `ROOM_BUSY_ERROR`. */
export const ROOM_BLOCKED_ERROR = (roomName: string, reason: string | null) =>
  `${roomName} está bloqueado a esa hora${reason ? ` (${reason})` : ""}. Elegí otra sala o asignalo igual.`;
/**
 * Caso `conflict` del core al MOVER un turno (sin la sugerencia de "próximo
 * libre / sobreturno" del alta). P3.Z.0 (S22a → S27b): antes el literal estaba
 * copiado en `lib/bookings.ts` (updateBooking), `lib/sessions.ts`
 * (rescheduleSession) y `components/planes/plan-card.tsx`, que lo compara para
 * ofrecer "Mover igual": una copia que divergía rompía esa comparación.
 */
export const PRACTITIONER_CONFLICT_ERROR = "El profesional ya tiene un turno en ese horario.";
export const OUT_OF_HOURS_ERROR =
  "Ese horario está fuera del horario de atención del profesional. Podés elegir el próximo libre o cargarlo igual.";
export const BLOCKED_ERROR = (reason: string | null) =>
  `La agenda del profesional está bloqueada en ese horario${reason ? ` (${reason})` : ""}. Podés elegir el próximo libre o cargarlo igual como sobreturno.`;
/**
 * T3 (C-AS3, decisión 6): el intervalo AR del turno ya tiene `used` turnos del profesional (cualquier servicio) y
 * el tope es `cap`. Copy literal del contrato: «{Profesional} ya tiene {n} turnos entre las {HH:mm} y las {HH:mm}
 * (tope: {cap}).». Forzable con `allowIntervalCap` (queda sobreturno). Sin nombre (Seguimiento, que solo muestra
 * el texto del rechazo y no hace la lectura extra del profesional) dice «El profesional».
 */
export const INTERVAL_CAP_ERROR = (o: {
  practitionerName?: string | null;
  used: number;
  cap: number;
  fromTime: string;
  toTime: string;
}) =>
  `${o.practitionerName || "El profesional"} ya tiene ${o.used === 1 ? "1 turno" : `${o.used} turnos`} entre las ${o.fromTime} y las ${o.toTime} (tope: ${o.cap}).`;

const INTERVAL_CAP_ERROR_RE = / ya tiene \d+ turnos? entre las \d{2}:\d{2} y las \d{2}:\d{2} \(tope: \d+\)\.$/;

/**
 * ¿Este texto de rechazo es el del tope por intervalo (`INTERVAL_CAP_ERROR`)? Para los callers que solo reciben el
 * texto (Seguimiento: `rescheduleSession` devuelve `error`, sin el objeto del aviso) y tienen que ofrecer «Mover como
 * sobreturno» con `allowIntervalCap`, como `plan-card.tsx` compara `PRACTITIONER_CONFLICT_ERROR` para «Mover igual».
 * El texto lleva el nombre y los números, así que se reconoce por su forma y no por igualdad.
 */
export function isIntervalCapError(message: string | null | undefined): boolean {
  return typeof message === "string" && INTERVAL_CAP_ERROR_RE.test(message);
}

/**
 * CF (§28, CF-D4): el profesional ya atiende OTRO servicio en ese horario y no tiene servicios en paralelo
 * (`Practitioner.allowParallelServices = false`, M20). Mismo texto que el titular del aviso forzable
 * (`forcePromptHeadline` «otherService»): Lote y Planes solo reciben este texto y lo pliegan en «sobreturno».
 * Sin servicio (no se pudo leer el nombre) dice «otro servicio»; sin profesional, «El profesional».
 */
export const OTHER_SERVICE_ERROR = (o: { practitionerName?: string | null; serviceName?: string | null }) =>
  `${o.practitionerName || "El profesional"} está atendiendo ${
    o.serviceName ? `«${o.serviceName}»` : "otro servicio"
  } en ese horario.`;

// `.+` dentro de las comillas: el nombre del servicio lo escribe el consultorio y puede traer cualquier cosa.
const OTHER_SERVICE_ERROR_RE = / está atendiendo (?:«.+»|otro servicio) en ese horario\.$/;

/**
 * ¿Este rechazo es el de «otro servicio» (`OTHER_SERVICE_ERROR`)? Para los callers que solo reciben el texto
 * (Seguimiento / Planes), como `isIntervalCapError`: lleva nombres, así que se reconoce por la forma.
 */
export function isOtherServiceError(message: string | null | undefined): boolean {
  return typeof message === "string" && OTHER_SERVICE_ERROR_RE.test(message);
}

// ─── Planes · sincronía turno ↔ sesión (S12, C4; textos literales del plan) ───

/** Reactivar un turno de plan cuya sesión ya está realizada o archivada, o cuyo plan no está ACTIVE/PAUSED. */
export const PLAN_SESSION_NOT_PENDING_ERROR = (n: number) => `La sesión ${n} ya no está pendiente`;
/** P2002 del único parcial `Booking_session_active_key` (I2) al reactivar. */
export const PLAN_SESSION_TAKEN_ERROR = (n: number) => `La sesión ${n} ya tiene otro turno activo`;
export const PLAN_DELETE_ERROR = "Este turno es de un plan: cancelalo y la sesión queda sin turno";
/** P6: cancelar un turno de plan con cobro deja la plata sin sesión; se reprograma. */
export const PLAN_PAID_CANCEL_ERROR = "Tiene un cobro registrado: reprogramalo";
/**
 * I1: el turno de plan es del paciente del plan (la FK compuesta
 * `Booking_plan_patient_fkey` es la red). Copy de S12: el plan no lo fija.
 */
export const PLAN_PATIENT_CHANGE_ERROR =
  "Este turno es de un plan: no se puede cambiar el paciente. Sacalo del plan o cancelalo.";
/**
 * EV2-D23 (C-EV2-7): un turno con evolución (cualquier nota: viva, enmienda o anulada) no se borra en duro. La FK
 * RESTRICT de M9 (`ClinicalNote_bookingId_fkey`) lo frena igual, pero con un P2003 = 500: la evolución es historia
 * clínica del turno, así que se cancela.
 */
export const BOOKING_HAS_CLINICAL_NOTE_ERROR = "Este turno tiene una ficha: cancelalo en vez de archivarlo.";

// ─── BC4 · archivar un turno (C-ARC10, D-ARC-1/2; `archiveBooking`) ─────────────────────────────────────────────────
// «Eliminar turno» pasó a «Archivar turno» (nada se borra en duro). Las guardas son las del delete de antes: un turno con
// plata o con HC no se esconde en Archivados, se cancela. El cobro online y el cargo por ausencia siguen usando su copy
// de módulo (`ONLINE_COLLECT_COPY.deleteWithOnlineCharge`, `BOOKING_FEE_COPY.hasFeeDelete`).

/**
 * La Secretaria (sin `clinical.read`) opera el turno pero no ve la HC: no se le dice que hay una evolución, solo que
 * hay datos clínicos (molde de `CLINICAL_RELINK_ERROR`, EV2-Z a1).
 */
export const BOOKING_ARCHIVE_CLINICAL_ERROR = "Este turno tiene datos clínicos: cancelalo en vez de archivarlo.";
/** `Payment` AUTHORIZED / PAID / REFUNDED colgado del turno. */
export const BOOKING_ARCHIVE_PAYMENT_ERROR =
  "Este turno tiene un pago registrado. Cancelalo en vez de archivarlo para conservar el comprobante.";
/** H1: copago cobrado a mano o la OS confirmada. */
export const BOOKING_ARCHIVE_BILLING_ERROR = "Este turno tiene un cobro registrado (copago u OS): cancelalo en vez de archivarlo.";
/**
 * El `.ics` del PACIENTE de un turno archivado (`/booking/<id>/ics`): para el paciente un turno archivado es un turno
 * cancelado; «Archivados» es una pantalla del consultorio y no se nombra.
 */
export const BOOKING_ARCHIVED_PATIENT_ICS_COPY = "Este turno fue cancelado.";
/**
 * EV2 (brief §0 R1, C-EV2-7): la evolución es del paciente del turno. La FK compuesta
 * `ClinicalNote_booking_tenant_patient_fkey` (ON UPDATE NO ACTION) frena el re-vínculo con 23503 = 500; acá, mensaje.
 */
export const BOOKING_CLINICAL_NOTE_PATIENT_ERROR = "Este turno tiene una ficha: no se puede cambiar el paciente.";
/** Salir de COMPLETED con la sesión "tocada" (C4): la sesión queda realizada. */
export const SESSION_KEPT_DONE_NOTICE =
  "La sesión ya tenía un registro o una ficha: quedó realizada. Revisala en Seguimiento si hace falta.";

export const RECEPTION_FORBIDDEN_ERROR ="No tenés permiso para operar la recepción.";
export const RECEPTION_OTHER_PRACTITIONER_ERROR =
  "Solo podés marcar la recepción de tus turnos o de pacientes que tenés a cargo.";

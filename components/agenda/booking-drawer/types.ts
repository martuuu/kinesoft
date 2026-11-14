import type { BookingStatus, PaymentStatus } from "@prisma/client";
import type { ForceFlags, ForcePrompt } from "@/lib/booking-force-flags";
import { canOperateBooking, canWriteClinical, type Capability, type PatientAccessLevel } from "@/lib/capabilities";
import type { AgendaPlanFields } from "@/lib/bookings-types";
import type { PaymentMethod } from "@/lib/payment-method";

/**
 * Lo que el drawer necesita del turno. Es un subconjunto estructural de
 * `BookingDTO` (`../agenda-utils`): la agenda le pasa el DTO completo, así que en
 * runtime llegan también `serviceId` / `publicReservation` (los lee
 * `paymentHoldState`). Se mantiene propio para que el drawer no dependa de los
 * campos de las vistas.
 */
export type DrawerBooking = {
  id: string;
  scheduledFor: string;
  durationMin: number;
  status: BookingStatus;
  serviceName: string;
  serviceColor: string | null;
  practitionerId: string;
  patientId: string | null;
  patientName: string;
  patientCondition: string | null;
  obraSocial: string;
  copagoCents: number;
  /** Row version for optimistic concurrency (Booking.updatedAt, ISO). */
  updatedAt: string;
  notes: string | null;
  title: string | null;
  description: string | null;
  patientAccess: "full" | "basic" | "none";
  /** A2b-S-ui: para "Pendiente de pago" / "· vencida" (opcionales, ver agenda-utils). */
  paymentStatus?: PaymentStatus;
  createdAt?: string;
  /**
   * B5.7: campos de B2/B3 que el drawer muestra SI el DTO los trae (la agenda
   * los suma en B4.3). Todos opcionales: sin ellos el drawer se ve como antes.
   */
  isOverbooked?: boolean;
  /** Recepción: llegó / pasó a atención (ISO). */
  arrivedAt?: string | null;
  attendingAt?: string | null;
  /**
   * SV (M5): la recepción lo llamó (ISO). HF-2c: el drawer lo necesita para derivar «llamado» (Deshacer vuelve a
   * en sala, no borra la llegada) y para la fila «Llamado a las …». Sin el campo = no llamado (el DTO solo lo trae
   * cuando hay llamado, `compactCalledField`).
   */
  calledAt?: string | null;
  locationId?: string | null;
  /** Nombre de la sede; sin él, la sede no se muestra (el id solo no dice nada). */
  locationName?: string | null;
  /**
   * SR: sala del turno (`BookingDTO.roomId` expandido: null = sin sala;
   * undefined = la proyección no la trae → la fila solo aparece si la sede
   * tiene salas). El nombre se resuelve con el catálogo (`rooms` del drawer).
   */
  roomId?: string | null;
  isTelemedicine?: boolean;
  telemedicineUrl?: string | null;
  /**
   * El server no manda el texto (title/description/notas en null a propósito): sin `clinical.read`, sin `full` o, con
   * paciente, un turno de otro profesional que no le compartió su historia clínica a quien mira (BC2, C-HCR9).
   */
  clinicalHidden?: boolean;
  /**
   * P0-S07u (E1): permisos de la fila calculados en el server (S07sb,
   * `AgendaBookingRow`). Opcionales: sin ellos manda `bookingDrawerAccess`,
   * que falla cerrado.
   */
  canOperate?: boolean;
  clinicalWritable?: boolean;
  /**
   * T3d-1r (C-AS2): medio del cobro del copago (`BookingDTO.copagoPaymentMethod`, wire `pm`). La fila Copago lo
   * muestra («Pagado · Efectivo»); null = sin cobrar o cobrado sin medio («Sin informar»).
   */
  copagoPaymentMethod?: PaymentMethod | null;
  /**
   * Reserva del turnero público (ya llegaba en runtime, lo lee `paymentHoldState`). T3d-1r: una reserva pública PAID
   * sin medio manual es un cobro de Mercado Pago, que no se deshace a mano (C-AS2).
   */
  publicReservation?: boolean;
  /**
   * [TP-3c] Plata online del turno (C-TP10; cable `od`/`po` de la agenda, que los omite cuando son 0/false). Ausentes =
   * sin plata online: el drawer se ve como antes de T5 y la sección de plata no consulta al server.
   * - `onlineDepositCents`: Σ de las señas PAID (`Booking.onlineDepositCents`, la escribe solo el trigger de M18). El
   *   modal de cobro cobra lo que falta (copago − seña).
   * - `paidOnline`: un cobro FULL PAID: «Pagado por Mercado Pago», sin deshacer.
   */
  onlineDepositCents?: number;
  paidOnline?: boolean;
} & Partial<AgendaPlanFields>;
/*
 * C9 (Planes) opcional en el drawer (P3-C): `programId`, `sessionId`,
 * `pricedByPlan`, `plan`, `serviceDiscipline`, `patientActiveLinkedPlanDisciplines`.
 * La agenda le pasa el `BookingDTO` ya expandido (`expandPlanFields`), así que
 * con la proyección liviana `programId` es `string | null` (null = suelto) y
 * `undefined` solo significa "esta proyección no trae C9" (no adivinar: la
 * fila "Plan" de S19c no se muestra). La autorización de la OS nunca viene acá
 * (E2): la renovación la carga su diálogo.
 */

/** Qué muestra el drawer para un turno (ver `bookingDrawerAccess`). */
export type BookingDrawerAccess = {
  /** Reprogramar, Editar (duración / paciente), Cambiar estado y Cancelar. */
  canOperate: boolean;
  /** Título, descripción, "Usar como diagnóstico" y "Últimos turnos". */
  clinicalWritable: boolean;
  /** Notas: las clínicas con `clinicalWritable`; en un guest, las del staff. */
  notesWritable: boolean;
  /** «Archivar turno» (BC4, C-ARC2): `canOperate` y `canArchiveBooking` (ver abajo). */
  canArchive: boolean;
};

/**
 * BC4 (C-ARC2, turnos): ¿se ofrece «Archivar turno»? `agenda.operateAll` (Titular, Secretaria) cualquiera; si no, solo
 * los turnos del profesional del viewer con acceso full al paciente (un guest cuenta como full, como en el server).
 * Es el gate de `bookingArchivableInTx` (`lib/archived/booking.ts`): antes «Eliminar» era `full || guest` y un
 * profesional con un paciente compartido veía el botón en el turno de otro y rebotaba con BASIC_ACCESS_ERROR, y la
 * Secretaria no lo veía aunque el server ahora la deja (ARC-BK-H3). Sin `viewerPractitionerId` (no llegó el prop,
 * o Facturación sin agenda): falla cerrado. Puro: lo comparten el drawer y el perfil (Turnos).
 */
export function canArchiveBooking(
  b: { practitionerId: string; access: PatientAccessLevel },
  o: { operateAll: boolean; viewerPractitionerId: string | null | undefined }
): boolean {
  if (o.operateAll) return true;
  return !!o.viewerPractitionerId && o.viewerPractitionerId === b.practitionerId && b.access === "full";
}

/**
 * Gating del drawer (P0-S07u, Planes E1). Puro para testearlo sin montar nada;
 * la barrera real es el server (`applyBookingUpdateInTx`), esto solo evita
 * mostrar controles que van a rebotar o, peor, que escriben sobre datos que el
 * usuario no ve.
 *
 * - Operar = `canOperate` del server. Antes era `patientAccess !== "basic"` y la
 *   Secretaria (que ve a todos en `admin`, que la fila manda como "basic")
 *   perdía Reprogramar / Estado / Cancelar aunque tuviera `agenda.operateAll`.
 * - Clínico = `clinicalWritable` del server. Con los campos ocultos (null) el
 *   form arrancaba con título y descripción vacíos y "Usar como diagnóstico"
 *   mandaba esos vacíos a `setPatientDiagnosis`: **borraba** el diagnóstico.
 * - Notas: en un turno guest las carga el staff (administrativas, misma regla
 *   que `bookingFieldAccess` para `hasPatient: false`), así que siguen a
 *   `canOperate`; con paciente son clínicas y siguen a `clinicalWritable`.
 * - Archivar (BC4, era Eliminar) = `canOperate` y `canArchiveBooking` (C-ARC2): `agenda.operateAll`, o el turno del
 *   profesional del viewer con full (o guest). El cobro del copago no pasa por acá: lo decide
 *   `copagoCollectView` (billing-rows.tsx) con `canCollectCopago` (T3d-1r).
 *
 * Fallback sin los campos del server (proyección completa, o antes de S07sb):
 * operar solo con `full` o guest; clínico SOLO en un guest con `canWriteClinical`
 * (contado como `full`, igual que `hasFullAccess(actor, null)` en el server) y
 * nunca si la fila dice `clinicalHidden`. Con paciente, sin `clinicalWritable`
 * del server no se escribe (BC2, C-HCR9: `full` ya no es HC). Es decir, falla
 * cerrado: sin `agenda.operateAll` en el fallback la Secretaria sigue en solo
 * lectura.
 *
 * BC2: `clinicalHidden` (LEER) y `clinicalWritable` (ESCRIBIR) pueden diferir:
 * con el atajo AUTHOR del profesional del turno la fila llega con el texto y
 * `clinicalWritable: false` → las filas del drawer lo muestran (solo lectura) y
 * el form Editar no tiene esos campos (HCR-R-AG-H1).
 */
const NO_CAPS: ReadonlySet<Capability> = new Set();

export function bookingDrawerAccess(
  booking: Pick<
    DrawerBooking,
    "patientId" | "patientAccess" | "clinicalHidden" | "canOperate" | "clinicalWritable" | "practitionerId"
  >,
  caps: ReadonlySet<Capability>,
  /** BC4 (C-ARC2): `actor.practitionerId`, para «Archivar turno» en los turnos propios. Sin él, solo con operateAll. */
  viewerPractitionerId: string | null = null
): BookingDrawerAccess {
  const isGuest = !booking.patientId || booking.patientAccess === "none";
  const access = isGuest ? "full" : booking.patientAccess;
  // Fallback sin `agenda.operateAll` a propósito (falla cerrado): solo el
  // server sabe si el operateAll aplica a esta fila.
  const canOperate = booking.canOperate ?? canOperateBooking(NO_CAPS, access);
  // BC2 (C-HCR9, [HCR-UAG1]): con paciente el texto es HC del PROFESIONAL DEL TURNO y `full` es DATOS (C-HCR1), así que
  // `canWriteClinical(caps, "full")` abriría el texto de un turno ajeno: sin `clinicalWritable` del server, cerrado. El
  // guest no es HC (título/descripción del staff con `clinical.read`, igual que `bookingFieldAccess`): queda el fallback.
  const clinicalWritable =
    booking.clinicalWritable ?? (isGuest && !booking.clinicalHidden && canWriteClinical(caps, access));
  return {
    canOperate,
    clinicalWritable,
    notesWritable: clinicalWritable || (isGuest && canOperate),
    canArchive:
      canOperate &&
      canArchiveBooking(
        { practitionerId: booking.practitionerId, access },
        { operateAll: caps.has("agenda.operateAll"), viewerPractitionerId }
      ),
  };
}

/** Respuesta `conflict` de `updateBooking` (misma forma que el alta). */
export type ConflictInfo = { practitionerName: string; nextFreeISO: string | null };

/** Overrides explícitos que el usuario confirma (B5.7: suma `allowBlocked` /
 *  `allowOutOfHours`; la lógica de qué flag va con qué aviso vive en
 *  `lib/booking-force-flags.ts`). */
export type { ForceFlags, ForcePrompt };

/**
 * Aviso forzable abierto en un banner del drawer (reprogramar / editar):
 * `prompt` = qué mostrar; `sent` = flags que ya llevaba el intento que lo
 * produjo (se acumulan: forzar el bloqueo puede destapar el cupo lleno).
 */
export type BannerState = {
  prompt: ForcePrompt;
  sent: ForceFlags;
};

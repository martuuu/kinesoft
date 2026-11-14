import type { BookingStatus, PaymentStatus } from "@prisma/client";
import type { PaymentMethod } from "@/lib/payment-method";
import type { BatchSlotStatus } from "@/lib/booking-schedule";
import type { IntervalCapPromptData, OtherServicePromptData } from "@/lib/booking-force-flags";
import type { ReceptionAction, ReceptionState } from "@/lib/reception-state";
import type { Discipline } from "@/lib/plans-constants";
import type { LinkedPlanDiscipline } from "@/lib/plan-display";

export type BookingRow = {
  id: string;
  scheduledFor: Date;
  durationMin: number;
  status: BookingStatus;
  serviceId: string;
  serviceName: string;
  serviceColor: string | null;
  practitionerId: string;
  patientId: string | null;
  patientName: string;
  /**
   * Diagnosis chip surfaced on the agenda card. Null when there's no
   * patient (guest booking), no active program, OR when the actor only
   * has BASIC access to the patient (Sprint 16+ sharing model).
   */
  patientCondition: string | null;
  /**
   * Obra social shown on the agenda subtitle / billing column. Resolved
   * from the patient's active Coverage → Insurer name. "Particular" when
   * there's no coverage (or a guest booking with no patient row).
   */
  obraSocial: string;
  /**
   * Copago per session in cents. From the coverage's Insurer.copagoCents
   * when insured, or the service price (priceCents) for particular/guest
   * turnos (kine's rule). Always a number so the UI can format it.
   */
  copagoCents: number;
  notes: string | null;
  /** Per-turno mini-diagnosis title (agenda card). Null when unset. */
  title: string | null;
  /** Per-turno mini-diagnosis long description. Null when unset. */
  description: string | null;
  /**
   * Row version for optimistic concurrency — echoed back as
   * `expectedUpdatedAt` on mutations so the server rejects edits/deletes
   * made against a stale view (`Booking.updatedAt`).
   */
  updatedAt: Date;
  /**
   * Access tier the actor has on this booking's patient. `"basic"`
   * tells the agenda renderer to suppress diagnosis / hide the link to
   * the HC. Guest bookings (patientId === null) get `"none"`.
   *
   * Decisión S07sb (Planes E1): el nivel `admin` de PD-13 (Secretaria y
   * Facturación) viaja como `"basic"` y el tipo NO se amplía. Hay UI que
   * todavía decide con `!== "basic"` (link "Abrir historia clínica", etc.):
   * con `"admin"` en la unión, esa forma negativa le abriría la HC. Lo que
   * `admin` sí puede (operar turnos, ver cobertura y copago) no sale de acá:
   * sale de `canOperate` / `clinicalWritable` de `AgendaBookingRow` y de
   * `obraSocial`/`copagoCents`, que el server ya calcula con el nivel real.
   */
  patientAccess: "full" | "basic" | "none";
  /**
   * Cobro del turno + alta. Con los dos la agenda distingue la reserva pública
   * impaga ("Pendiente de pago") de la vencida a los 30 min ("Pendiente de pago
   * · vencida", `isHoldingCapacity` de lib/booking-capacity.ts).
   */
  paymentStatus: PaymentStatus;
  createdAt: Date;
  /**
   * Revisión A2: ¿la creó el turnero público? (`isPublicReservation`, por la
   * idempotencyKey — que no viaja al cliente). Solo esas vencen a los 30 min.
   */
  publicReservation: boolean;
};

/**
 * Avisos blandos del motor de disponibilidad (B3.1, decisiones 1 y 2 de
 * B-pre) en `createBooking` / `updateBooking`. Mismo patrón que `conflict`:
 * vienen con `ok: false` + `error` legible, y el caller re-llama con el flag
 * (`allowOutOfHours` / `allowBlocked`) si el usuario confirma. Un caller que
 * no conoce el campo muestra `error` y no puede forzar (ver handoff a B5).
 *
 * `nextFreeISO` = próximo hueco libre del profesional según el motor
 * (`nextFreeSlot`: franjas, bloqueos, cupo y el propio paciente), o null si no
 * hay en 14 días.
 */
export type BookingOutOfHoursPrompt = {
  practitionerName: string;
  nextFreeISO: string | null;
};

/** El horario cae sobre un bloqueo de agenda (TimeBlock). Forzado con
 *  `allowBlocked`, el turno queda como sobreturno (`isOverbooked`). */
export type BookingBlockedPrompt = {
  practitionerName: string;
  /** Motivo del bloqueo ("Feriado", "Congreso"…); null si no tiene. */
  reason: string | null;
  nextFreeISO: string | null;
};

/**
 * T3 (C-AS3): el intervalo AR del turno ya tiene `used` turnos del profesional y el tope es `cap` (aviso forzable
 * `intervalCap`, mismo patrón que `conflict`: `ok: false` + `error` legible; con `allowIntervalCap` el turno queda
 * `isOverbooked`). Forma única con `ForceableResult.intervalCap` (`lib/booking-force-flags.ts`).
 */
export type BookingIntervalCapPrompt = IntervalCapPromptData;

/**
 * CF (§28, CF-D4): el profesional ya atiende otro servicio en ese horario y no tiene servicios en paralelo. Aviso
 * forzable `otherService` (con `allowOtherService` el turno queda sobreturno). `serviceName` null = no se pudo leer
 * el nombre (copy «otro servicio»); `existingISO` = inicio del turno que ocupa; `nextFreeISO` como en `conflict`.
 * Forma única con `ForceableResult.otherService` (`lib/booking-force-flags.ts`).
 */
export type BookingOtherServicePrompt = OtherServicePromptData;

/**
 * T3 (C-AS3): aviso INFORMATIVO del 2.º turno del intervalo (`intervalCapState === "notice"`), en un resultado
 * `ok: true`: no bloquea ni pide confirmación. `time` = "HH:MM" AR del inicio del intervalo. Copy con
 * `intervalCapNoticeText` («Ya hay 1 turno de Ana a las 10:00.»).
 */
export type BookingIntervalCapNotice = {
  practitionerName: string;
  used: number;
  time: string;
  /** Fin del intervalo e intervalo (15/30/60): con 30 o 60 el aviso dice «entre las {time} y las {to}» (T3-Z M5). */
  to?: string;
  intervalMin?: number;
};

/** Una fecha del preview/resultado de `createBookingsBatch`. `outOfHours` y
 *  `blocked` son flags extra (no cambian el `status` ni los conteos; un
 *  bloqueo ya sube el status a "sobreturno"). */
export type BatchDateOutcome = {
  iso: string;
  status: BatchSlotStatus;
  outOfHours: boolean;
  blocked: boolean;
  /**
   * SR (SR-D7): la sala del turno está llena o bloqueada en esa fecha. Flag
   * extra como `blocked` (no cambia `status` ni los conteos de
   * `BatchSlotStatus`); sin `allowRoomConflict` la fecha se OMITE. Opcional
   * hasta que SR3a lo llene (ausente = false).
   */
  roomBusy?: boolean;
  /**
   * T3 (C-AS3): la fecha pasa el tope por intervalo del profesional. Flag extra como `roomBusy` (no cambia
   * `status` ni los conteos): sin `allowIntervalCap` la fecha se OMITE («{n} fechas superan el tope» +
   * «Agendar igual esas fechas»); con el flag entra como sobreturno. Ausente = false (lote de antes de T3d).
   */
  intervalCapped?: boolean;
  /**
   * CF (CF-D4): en esa fecha el profesional ya atiende otro servicio. INFORMATIVO: el lote lo pliega en
   * «sobreturno» (status sube a "sobreturno", se fuerza con `allowOverbooking`); el flag solo deja decir por qué.
   * Ausente = false.
   */
  otherServiceBusy?: true;
};

// ─────────────────────────────────────────────────────────────────────────────
// B4.1 AV-bookings-2 — proyección liviana de la agenda y recepción.
// Los zod (`AgendaBookingsQuery`, `ReceptionActionInput`) viven en
// `lib/bookings-schemas.ts` desde PF1-Z (D-PF5): este archivo lo importan los
// componentes de la agenda por sus tipos y constantes, y con el zod adentro
// arrastraba ~13 kB gz de zod al JS inicial de /agenda.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fila de `listAgendaBookings` (proyección LIVIANA, B4.1). Mismos campos que
 * `BookingRow` — así un componente que hoy recibe `BookingRow` la acepta — más
 * los de M-agenda. Diferencias de contenido con `listBookingsInRange`:
 *   - `patientCondition` siempre null: no se joinea programa → caso →
 *     diagnóstico por fila (era el cuello de botella con 5+ profesionales,
 *     hecho 6 de bpre-design). El chip de la card lo cubre `title` (el
 *     mini-diagnóstico por turno, auto-completado del paciente al crear).
 *   - Sin `clinical.read` (ASSISTANT, BILLING): `title`/`description` null y
 *     `notes` null salvo en turnos SIN paciente (la nota de un turno "guest" la
 *     carga el staff: es administrativa). `clinicalHidden` lo dice explícito
 *     para que la UI muestre "sin acceso" y no "vacío". Misma regla para leer y
 *     escribir: `bookingFieldAccess` (lib/booking-field-access.ts).
 *   - Obra social y copago: con acceso `full` y también con `admin` (PD-13: la
 *     Secretaria y Facturación ven cobertura y estado de cobro); con `basic`,
 *     "Particular" + precio del servicio.
 *   - Permisos de la fila (S07sb): `canOperate` y `clinicalWritable`,
 *     calculados en el server con los mismos predicados que los write-paths.
 *     Son la fuente para la UI (no deducirlos de `patientAccess`).
 */
export type AgendaBookingRow = BookingRow & {
  /**
   * Cuántas palabras ocupa el nombre de pila dentro de `patientName`, SOLO si es compuesto («María José»: 2) o vacío
   * (0). Ausente con un nombre de una palabra o en un invitado. Lo usa `shortPatientName` («María José G.», no «María J.»).
   */
  patientGivenWords?: number;
  /** Sobreturno (reemplaza el prefijo "[SOBRETURNO]" de notes, M-agenda). */
  isOverbooked: boolean;
  /** null = sede principal (contrato de M-agenda; el loader lo normaliza igual). */
  locationId: string | null;
  /**
   * Nombre de la sede para mostrar (drawer). Con `locationId` null es el de la
   * principal (null = principal); null solo si el tenant no tiene sedes o la
   * sede ya no existe.
   */
  locationName: string | null;
  /**
   * SR (M4): sala del turno; null = sin sala. El NOMBRE no viaja: el cliente lo
   * resuelve con el catálogo del bootstrap (`AgendaBootstrapProps.rooms`), así
   * `listAgendaBookings` no suma queries (techo de 16 statements). En el DTO
   * compacto (C9) se omite cuando es null (al expandir vuelve como null).
   * Requerida desde SR3a (`listAgendaBookings` la selecciona).
   */
  roomId: string | null;
  isTelemedicine: boolean;
  telemedicineUrl: string | null;
  /** Recepción (decisión 3): llegó a la sala / pasó a atención. */
  arrivedAt: Date | null;
  attendingAt: Date | null;
  /** SV (M5): la recepción llamó al paciente al box (estado «Llamado»). */
  calledAt: Date | null;
  /**
   * true = title/description ocultos (LEER). Sin `clinical.read`; o, con paciente (BC2, C-HCR9), si el turno no es del
   * actor ni de un profesional que le compartió su HC (AUTHOR) o del que es custodio (`bookingTextVisible`). Notas
   * según `bookingFieldAccess`.
   */
  clinicalHidden: boolean;
  /**
   * S07sb (E1): el actor puede crear/mover/cambiar estado/cancelar este turno
   * = `canOperateBooking(caps, access)` (full || `agenda.operateAll`). Guest:
   * `guestOperable` (`agenda.operateAll || clinical.read`; P0.Z H-b3: BILLING
   * no opera guests). NO incluye borrar ni los toggles de cobro: esos siguen
   * exigiendo full (o guest operable).
   */
  canOperate: boolean;
  /**
   * S07sb (E1): el actor ESCRIBE título y descripción. BC2 (C-HCR9, HCR-R-AG-H1): con paciente = el profesional del
   * turno o su custodio (`bookingTextWritable`); un AUTHOR hacia el actor LEE (`clinicalHidden: false`) pero no
   * escribe. Guest = `clinical.read`. Las notas: con paciente siguen a esto; en un guest siguen a `canOperate`.
   */
  clinicalWritable: boolean;
  /**
   * T3 (C-AS2): cómo pagó el copago (`Booking.copagoPaymentMethod`, M12); null = no cobrado o cobrado antes de
   * T3 («Sin informar»). Opcional hasta que T3c-1c lo proyecte en `listAgendaBookings` (cable `pm`, default null).
   */
  copagoPaymentMethod?: PaymentMethod | null;
  /**
   * T3 (plan §23.9): clave de la cobertura para el filtro por obra social: el id del `Insurer` del catálogo,
   * `"particular"`, o `null` si el actor no ve facturación (nunca matchea un filtro activo: se oculta y se
   * cuenta). Ausente = el server no la mandó (nunca se esconde). Opcional hasta T3e-2o.
   */
  insurerKey?: string | null;
  /**
   * T5 (C-TP10): Σ de las señas PAID del turno (`Booking.onlineDepositCents`, la escribe SOLO el trigger de M18).
   * Escalar en la misma sentencia de `listAgendaBookings` (0 sentencias). Cable `od`, omitido si es 0. Opcional para
   * los productores de filas que no lo proyectan (el cable lo normaliza a 0).
   */
  onlineDepositCents?: number;
  /**
   * T5 (C-TP10): el turno se pagó entero por un cobro online: PAID con medio `MERCADO_PAGO` y SIN quién cobró (el
   * webhook nuevo nunca lo lleva; un cobro a mano siempre, desde M12). Derivado de escalares de la misma sentencia.
   * Cable `po`, omitido si es false.
   */
  paidOnline?: boolean;
  /**
   * WA-S7 (T6 §26.5, WA-D21): lo que el paciente respondió por WhatsApp al aviso de ESTE horario (`patientReplyOf`),
   * calculado en el server con escalares de la misma sentencia (0 sentencias). Cable `rp` ("c" | "x"), omitido si es
   * null. Opcional para los productores de filas que no lo proyectan (ausente = sin respuesta).
   */
  patientReply?: PatientReply | null;
} & AgendaPlanFields;

/** WA-S7 (WA-D21): «Confirmó» / «Pidió cancelar». El badge de la agenda (WA-U2) sale de acá. */
export type PatientReply = "confirmed" | "cancel_requested";

/**
 * WA-S7 (§26.5, WA-D21/D22): la ÚNICA señal de respuesta del paciente que ve la agenda.
 *  - Solo vale si `patientReplyFor` = `scheduledFor`: el webhook guarda el horario al que respondió y NO mueve
 *    `updatedAt` (WA-D22); si después el turno se movió, la respuesta es de otro horario y no se muestra (el
 *    webhook ya la trata como `stale`). Comparación por milisegundo: las dos columnas son TIMESTAMP(3).
 *  - Si hay las dos marcas (confirmó y después pidió cancelar, o al revés) gana la más nueva; en un empate, «Pidió
 *    cancelar»: es lo que la Secretaría tiene que mirar, nunca se esconde detrás de un «Confirmó».
 *  - Sin `patientReplyFor` no hay respuesta (CHECK `Booking_patient_reply_check`).
 * Pura e isomórfica (este archivo es de tipos y constantes que importa el cliente): sin fechas del host ni zona horaria.
 */
export function patientReplyOf(b: {
  scheduledFor: Date;
  patientReplyFor: Date | null;
  patientConfirmedAt: Date | null;
  patientCancelRequestedAt: Date | null;
}): PatientReply | null {
  if (!b.patientReplyFor || b.patientReplyFor.getTime() !== b.scheduledFor.getTime()) return null;
  const ok = b.patientConfirmedAt?.getTime();
  const no = b.patientCancelRequestedAt?.getTime();
  if (no !== undefined && (ok === undefined || no >= ok)) return "cancel_requested";
  return ok !== undefined ? "confirmed" : null;
}

/**
 * Chip del plan en la agenda (C9 · V1-D18): disciplina, ordinal entre las
 * sesiones vivas y total vivo. `title` es null sin `clinical.read` o sin
 * acceso full al paciente (`planTitleFor`): el chip nunca muestra el título.
 */
export type AgendaPlanChip = {
  discipline: Discipline | null;
  ordinal: number;
  totalLive: number;
  title: string | null;
};

/**
 * C9 · Campos de agenda de Planes (P2-C1, contrato literal de PLANES.md §4).
 * Es el valor del `Map` que devuelve `loadAgendaPlanProjection`
 * (`lib/agenda-plan-projection-internal.ts`, S12p) por turno.
 *
 * - Salen de queries planas (S12p) y solo los trae la proyección LIVIANA
 *   (`listAgendaBookings`). La completa (`listBookingsInRange`) no los trae:
 *   `bookings-reception.test.ts:380` sigue verde sin cambios.
 * - **La autorización de la OS nunca va acá** (E2): ni código, ni sesiones
 *   autorizadas, ni vencimiento.
 * - `patientActiveLinkedPlanDisciplines`: R-LEGACY; `[]` = sin plan vinculado
 *   activo; `"NONE"` = plan vinculado sin disciplina (`activeLinkedPlanDisciplines`).
 *
 * En `AgendaBookingRow` son requeridos (C9): S12 cableó
 * `loadAgendaPlanProjection` en `listAgendaBookings` (P2-C1 los había dejado
 * `Partial<…>` hasta ese cableado).
 */
export type AgendaPlanFields = {
  programId: string | null;
  sessionId: string | null;
  pricedByPlan: boolean;
  plan: AgendaPlanChip | null;
  serviceDiscipline: Discipline | null;
  patientActiveLinkedPlanDisciplines: LinkedPlanDiscipline[];
};

/** Tope del rango de `listAgendaBookings` (una vista de mes + márgenes). */
export const AGENDA_BOOKINGS_MAX_DAYS = 62;

/**
 * T5 (§25.8): cambiar el paciente de un turno con cobros online. La FK compuesta `OnlineCharge_booking_tenant_patient_fkey`
 * (turno, tenant, paciente) lo frenaría con un 23503 (500): el cobro es del paciente de ESE turno y nunca se borra.
 * Mismo molde que `BOOKING_CLINICAL_NOTE_PATIENT_ERROR`.
 */
export const BOOKING_ONLINE_CHARGE_PATIENT_ERROR = "Este turno tiene un cobro online: no se puede cambiar el paciente.";
/**
 * BC3 4B (W1-REV-1, D-4B-4): confirmar con el toggle viejo un turno «A cargo de la OS» contaría solo el arancel (P4 =
 * arancel + el copago que tomó la OS). Se confirma con el monto (`setBookingInsurerPaidAmount`). Copy provisorio: lo pule ZB.
 */
export const INSURER_AMOUNT_REQUIRED_ERROR = "Confirmalo con el monto que pagó la obra social.";
/** Tope de profesionales en el filtro (la agenda multi-prof muestra ≤ ~12). */
export const AGENDA_BOOKINGS_MAX_PRACTITIONERS = 50;


export const RECEPTION_ACTIONS = ["llego", "llamar", "en-atencion", "atendido", "ausente", "deshacer"] as const satisfies ReadonlyArray<ReceptionAction>;


/**
 * Resultado OK de `markReceptionAction` (fechas en ISO para el cliente). La UI
 * parchea la fila con esto y usa `updatedAt` como el próximo
 * `expectedUpdatedAt` (sin refetch).
 */
export type ReceptionActionResult = {
  updatedAt: string;
  status: BookingStatus;
  arrivedAt: string | null;
  attendingAt: string | null;
  /** SV (M5): ISO del llamado o null. */
  calledAt: string | null;
  /** Estado de recepción resultante (`receptionState` con el reloj del server). */
  state: ReceptionState;
  /**
   * S12 (C4): aviso no bloqueante de la sincronía con la sesión del plan, p. ej.
   * "Deshacer Atendido" con evolución cargada (la sesión queda realizada).
   * Ausente / null = nada que avisar.
   */
  notice?: string | null;
};

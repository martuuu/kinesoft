/**
 * [PP · PUSH] Piezas PURAS de los avisos al PACIENTE (plan §33 §5.1 «Push al paciente», D-PP-16, D-PP-17, G2).
 *
 * Las usan el envío (`lib/patient-push-events-internal.ts`, server-only), las actions del portal (`lib/portal-push.ts`)
 * y la pantalla de Ajustes del portal (W4), así que no importan nada con red, env ni Prisma: solo `lib/datetime-ar.ts`,
 * `lib/portal-paths.ts` y la regla de día/hora del aviso al profesional (`bookingWhenAR`), todos puros.
 *
 * Qué viaja en el push y por qué (§5.1, literal): **nombre del consultorio + fecha y hora**. Nunca servicio,
 * profesional, plan, documento ni montos. La notificación se ve en la pantalla bloqueada y la lee cualquiera que tenga
 * el teléfono en la mano: «Rehabilitación de rodilla con la Lic. X» o «$ 45.000» son datos de salud o de plata del
 * paciente. Por eso las funciones de payload NI SIQUIERA reciben esos campos (un caller futuro no los puede colar por
 * descuido) y [PP-PUSH-U1] lo fija con campos trampa.
 */
import { bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import { toARDateKey, toARMinutes } from "@/lib/datetime-ar";
import { clinicBooking, clinicBookings, clinicDocuments, clinicPayments, hubHome } from "@/lib/portal-paths";

// ── Eventos ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Los seis avisos al paciente: los cuatro de §5.1 (recordatorio de 24 h, turno movido o cancelado POR EL CONSULTORIO,
 * documento compartido, pago acreditado) + el del mismo día de D-PP-17 (G2). Un cambio hecho por el propio paciente
 * (cancelar o reprogramar desde el portal) no le avisa a él: ya lo sabe y ya recibió el mail de K-MAIL.
 */
export const PATIENT_PUSH_EVENTS = [
  "reminder_24h",
  "same_day",
  "booking_moved",
  "booking_cancelled",
  "document_shared",
  "payment_credited",
] as const;
export type PatientPushEvent = (typeof PATIENT_PUSH_EVENTS)[number];

// ── Preferencias del paciente (G2: «el paciente lo apaga en Ajustes») ────────────────────────────────────────────

/**
 * Clave dentro de `UserPreferences.notificationPrefs` (JSONB por PERSONA, M25). El staff usa `push` (CF4,
 * `lib/notification-prefs.ts`); el paciente usa `patient`, otra rama del mismo objeto, para que ninguna de las dos
 * pantallas pise la otra. Una cuenta del portal no es staff (C-PP1), así que en la práctica una fila tiene una rama o
 * la otra; si una persona pasa a ser del equipo, el guardado del staff (`sanitizeNotificationPrefs`) descarta esta
 * rama, y está bien: ya no puede usar el portal.
 */
export const PATIENT_PREFS_KEY = "patient";

export type PatientNotificationPrefs = { dayReminder: boolean };

export const DEFAULT_PATIENT_NOTIFICATION_PREFS: Readonly<PatientNotificationPrefs> = Object.freeze({ dayReminder: true });

/**
 * TOTAL: cualquier cosa de la base (NULL, JSON viejo, roto a mano) da un objeto completo. Solo un `false` EXPLÍCITO
 * apaga: apagar es una decisión de la persona y un dato corrupto no la puede silenciar sin que lo sepa (mismo criterio
 * que `sanitizeNotificationPrefs` del staff). El aviso del mismo día lo prende el CONSULTORIO
 * (`Tenant.patientDayReminderHour`); esto es solo el «no, gracias» del paciente.
 */
export function patientNotificationPrefs(raw: unknown): PatientNotificationPrefs {
  const out: PatientNotificationPrefs = { ...DEFAULT_PATIENT_NOTIFICATION_PREFS };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const p = (raw as Record<string, unknown>)[PATIENT_PREFS_KEY];
  if (!p || typeof p !== "object" || Array.isArray(p)) return out;
  if ((p as Record<string, unknown>).dayReminder === false) out.dayReminder = false;
  return out;
}

// ── Hora y ventanas AR (G2) ──────────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/** Hora AR entera (0..23) de `now`. Con `toARMinutes` y no con `getHours()` del host: en Vercel el host es UTC. */
export function arHourOf(now: Date): number {
  return Math.floor(toARMinutes(now) / 60);
}

/**
 * G2: el aviso del mismo día sale en la PRIMERA corrida cuya hora AR es la del consultorio o posterior (6..11, el CHECK
 * de M27). Fuera de rango o NULL = apagado. El disparador es horario (GitHub Actions, D-PP-26).
 *
 * PP-W3F2 (M2 del revisor de W3): antes era `===`. GitHub atrasa los disparos programados (a veces más de una hora) y
 * los saltea con carga: una corrida de las 8 que caía a las 9:05 no avisaba a nadie ese día. Con `≤` la corrida
 * siguiente lo recupera; la idempotencia la sigue dando la marca por turno (`patientDayReminderSentAt`, reservada antes
 * de mandar), así que dos corridas no avisan dos veces. Efecto asumido (fila de Martin): un turno sacado HOY después de
 * la hora del aviso lo recibe en la próxima corrida.
 */
export function isDayReminderHourNow(hour: number | null | undefined, now: Date): boolean {
  if (typeof hour !== "number" || !Number.isInteger(hour) || hour < 6 || hour > 11) return false;
  return hour <= arHourOf(now);
}

/** Medianoche AR (-03:00 fijo desde 2009, sin DST) del día calendario `dayKey`. */
function arMidnight(dayKey: string): Date {
  return new Date(`${dayKey}T00:00:00.000-03:00`);
}

/**
 * Aviso del mismo día: los turnos de HOY (día AR de `now`) que todavía no empezaron, `[now, 24:00 AR)`. El que ya
 * pasó no se avisa (el cron se pudo atrasar).
 */
export function sameDayWindowAR(now: Date): { dayKey: string; dayStart: Date; from: Date; to: Date } {
  const dayKey = toARDateKey(now);
  const dayStart = arMidnight(dayKey);
  return { dayKey, dayStart, from: now, to: new Date(dayStart.getTime() + DAY_MS) };
}

/**
 * Recordatorio de 24 h: los turnos de MAÑANA (día AR siguiente al de `now`), `[00:00, 24:00)`. Sale del cron diario
 * (08:00 AR, `/api/cron/daily`): «24 h» es «el día anterior», como el recordatorio de WhatsApp. El día se saca con
 * `toARDateKey` y la aritmética va sobre la fecha calendario en UTC (sin DST).
 */
export function nextDayWindowAR(now: Date): { dayKey: string; from: Date; to: Date } {
  const [y, m, d] = toARDateKey(now).split("-").map(Number);
  const dayKey = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const from = arMidnight(dayKey);
  return { dayKey, from, to: new Date(from.getTime() + DAY_MS) };
}

/**
 * Defensa en profundidad de las marcas (H-RSC-2, opción (b) además de la (a) que ya aplicó INT-W2): una marca solo
 * cuenta si es de ESTE horario. Quien mueve un turno limpia las dos marcas en el mismo UPDATE (RSC y
 * `applyBookingUpdateInTx`), pero un writer futuro que no lo haga dejaría al turno movido sin aviso para siempre. Con
 * esto el cron vuelve a avisar igual:
 *  - mismo día: la marca vale si es de hoy (AR), o sea `sentAt >= dayStart`;
 *  - 24 h: la marca vale si se escribió como mucho 48 h antes del turno (el de 24 h sale entre 16 y 40 h antes).
 * El SQL del cron usa estas MISMAS constantes ([PP-PUSH-U4] las ata).
 */
export const REMINDER_24H_MARK_MAX_LEAD_MS = 48 * 3600_000;

export function reminderMarkIsCurrent(
  kind: "24h" | "same_day",
  sentAt: Date | null | undefined,
  scheduledFor: Date,
  now: Date,
): boolean {
  if (!sentAt) return false;
  if (kind === "same_day") return sentAt.getTime() >= sameDayWindowAR(now).dayStart.getTime();
  return sentAt.getTime() >= scheduledFor.getTime() - REMINDER_24H_MARK_MAX_LEAD_MS;
}

// ── Audiencia ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A quién le escribimos por MAIL cuando no hay push (decisión de PUSH, hallazgo para Martin): a la «audiencia digital»,
 * o sea el paciente con cuenta del portal vinculada o el turno que sacó el propio paciente en el turnero (`pub:`).
 * Por qué no a toda ficha con email: hasta PP el sistema nunca le escribió a un paciente cargado por el consultorio (el
 * único mail al paciente era el del turnero), y prender recordatorios para TODA la base de un consultorio vivo en el
 * deploy, sin que el consultorio lo elija, cambia lo que reciben sus pacientes de un día para el otro (y la cuota de
 * Resend). El push no necesita esta regla: solo existe para cuentas del portal que lo activaron.
 */
export function isDigitalAudience(b: { patientUserId: string | null; idempotencyKey: string }): boolean {
  return b.patientUserId !== null || b.idempotencyKey.startsWith("pub:");
}

// ── Payload (sin PHI) ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Lo que viaja al service worker: el `PushPayload` del staff (`title`, `body`, `url`, `tag`) + `icon` (logo del
 * consultorio, path del mismo origen) + `audience: "patient"` (el SW usa el portal como destino por defecto en vez del
 * panel del staff). Sin imports de `web-push-types` para que este módulo siga sin depender del sender.
 */
export type PatientPushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
  icon: string | null;
  audience: "patient";
};

/** Controles, saltos y separadores de línea → espacio; espacios colapsados (el nombre lo escribe el consultorio). */
function oneLine(s: string | null | undefined): string {
  return (s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
}

function clip(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Mismo techo que el título del push del staff (`clampPushPayload`: 80). */
const TITLE_MAX = 80;
/** Solo ids con forma de cuid/uuid entran a la URL o al tag: nunca texto de afuera. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Forma de slug de sede (minúsculas, dígitos y guiones): nunca se arma un path con otra cosa. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Ícono del aviso: el que pasa el envío (desde INT-W3, H-PWA-4, el ícono de la app del consultorio,
 * `/portal/c/<slug>/icons/icon-192.png?v=…`; antes el logo `/<slug>/logo?v=<ms>`, D-PP-15) solo si es un path del
 * MISMO origen; si no, `null` y el SW pone el ícono de la app. Nunca una URL absoluta: el navegador la bajaría desde la pantalla
 * bloqueada (un tercero sabría a qué consultorio va el paciente).
 */
export function patientPushIcon(logoPath: string | null | undefined): string | null {
  const v = (logoPath ?? "").trim();
  if (!v || v.length > 256) return null;
  if (!v.startsWith("/") || v.startsWith("//") || /[\\\u0000-\u001f\u007f\s]/.test(v)) return null;
  return v;
}

export type PatientPushInput = {
  event: PatientPushEvent;
  /** `Tenant.name`. Es el TÍTULO del aviso: «de quién es» sin abrir nada. */
  clinicName: string;
  /** `Tenant.slug`: arma el link al portal del consultorio (`lib/portal-paths.ts`). */
  slug: string;
  /**
   * Ícono del aviso (path relativo del mismo origen; el envío pasa el ícono PWA del consultorio activo, H-PWA-4);
   * `null` = ícono de la app. Se llama `logoPath` por compatibilidad con los tests de PUSH.
   */
  logoPath?: string | null;
  /** El turno (o el primero, si son varios). Solo id, fecha y hora. */
  booking?: { id: string; scheduledFor: Date; prevScheduledFor?: Date | null } | null;
  /** Cuántos turnos junta este aviso (dedupe por usuario + evento, D-PP-16). Default 1. */
  count?: number;
};

function linkFor(input: PatientPushInput, slug: string | null): string {
  if (!slug) return hubHome();
  const b = input.booking;
  const single = (input.count ?? 1) <= 1;
  switch (input.event) {
    case "reminder_24h":
    case "same_day":
    case "booking_moved":
      return single && b && ID_RE.test(b.id) ? clinicBooking(slug, b.id) : clinicBookings(slug);
    case "booking_cancelled":
      return clinicBookings(slug);
    case "document_shared":
      return clinicDocuments(slug);
    case "payment_credited":
      return clinicPayments(slug);
  }
}

/**
 * El aviso armado. Título = nombre del consultorio; cuerpo = qué pasó + fecha y hora AR. `tag` = dedupe en el
 * dispositivo (D-PP-16: «por usuario + evento»): el mismo evento del mismo turno reemplaza al anterior en vez de
 * apilar dos (reintento del cron, dos dispositivos de la misma persona que comparten el centro de notificaciones).
 */
export function patientPushPayload(input: PatientPushInput): PatientPushPayload {
  const clinic = clip(oneLine(input.clinicName), TITLE_MAX) || "Tu consultorio";
  const slug = SLUG_RE.test(input.slug) ? input.slug : null;
  const n = Math.max(1, Math.floor(input.count ?? 1));
  const b = input.booking ?? null;
  const w = b ? bookingWhenAR(b.scheduledFor) : null;
  const idPart = b && ID_RE.test(b.id) ? b.id : "x";
  let body: string;
  let tag: string;
  switch (input.event) {
    case "reminder_24h":
      // La FECHA y no «mañana» (mismo criterio que el asunto del mail de K-MAIL): el cron se puede atrasar.
      body = w
        ? n > 1
          ? `Recordatorio: el ${w.dayLabel} tenés ${n} turnos, el primero a las ${w.time}.`
          : `Recordatorio: tu turno es el ${w.dayLabel} a las ${w.time}.`
        : "Recordatorio: tenés un turno.";
      tag = `pp-r24-${w ? w.dayKey : "x"}`;
      break;
    case "same_day":
      body = w
        ? n > 1
          ? `Hoy tenés ${n} turnos, el primero a las ${w.time}.`
          : `Hoy te esperamos a las ${w.time}.`
        : "Hoy tenés un turno.";
      tag = `pp-day-${w ? w.dayKey : "x"}`;
      break;
    case "booking_moved": {
      if (n > 1) {
        body = `Se cambiaron ${n} turnos tuyos. Revisá los nuevos horarios.`;
      } else if (w) {
        const from = b?.prevScheduledFor ? bookingWhenAR(b.prevScheduledFor) : null;
        body = from
          ? `Tu turno del ${from.dayLabel} a las ${from.time} pasó al ${w.dayLabel} a las ${w.time}.`
          : `Tu turno pasó al ${w.dayLabel} a las ${w.time}.`;
      } else {
        body = "Se cambió el horario de tu turno.";
      }
      // El epoch del horario nuevo: dos movimientos seguidos son dos avisos; el reintento de UNO reemplaza al anterior.
      tag = `pp-mv-${idPart}-${b ? b.scheduledFor.getTime() : 0}`;
      break;
    }
    case "booking_cancelled":
      body =
        n > 1
          ? `Se cancelaron ${n} turnos tuyos.`
          : w
            ? `Se canceló tu turno del ${w.dayLabel} a las ${w.time}.`
            : "Se canceló un turno tuyo.";
      tag = `pp-cxl-${idPart}`;
      break;
    case "document_shared":
      // Nunca el nombre del documento (puede ser un informe con el diagnóstico).
      body = "Tenés un documento nuevo para ver.";
      tag = `pp-doc-${slug ?? "x"}`;
      break;
    case "payment_credited":
      // Nunca el monto ni «del plan»: plata y tratamiento son del paciente.
      body = w ? `Recibimos tu pago del turno del ${w.dayLabel} a las ${w.time}.` : "Recibimos tu pago.";
      tag = `pp-pay-${idPart}`;
      break;
  }
  return {
    title: clinic,
    body,
    url: linkFor({ ...input, count: n }, slug),
    tag: tag.slice(0, 64),
    icon: patientPushIcon(input.logoPath),
    audience: "patient",
  };
}

/** D-PP-16: un aviso por persona y evento (y día, para los recordatorios). Clave de agrupación del lote. */
export function patientPushDedupeKey(userId: string, event: PatientPushEvent, scheduledFor: Date | null): string {
  return `${userId}|${event}|${scheduledFor ? toARDateKey(scheduledFor) : "-"}`;
}

// ── Contrato de las actions del portal (`lib/portal-push.ts`) para la pantalla de Ajustes (W4) ──────────────────────

/**
 * Lo que la pantalla de Ajustes del portal necesita para «Avisos en este dispositivo» y «Aviso el mismo día»:
 *  - `vapidPublicKey`: la clave pública para `pushManager.subscribe` (null = push apagado en este entorno: la pantalla
 *    no ofrece activarlo y todo sale por mail);
 *  - `dayReminder`: la preferencia del paciente (default prendido; el consultorio decide si hay aviso y a qué hora).
 */
export type PortalPushSettings = { vapidPublicKey: string | null; dayReminder: boolean };

// ── Cambios de la agenda hechos por el consultorio ──────────────────────────────────────────────────────────────

/**
 * Forma mínima de un `BookingChangeRef` (`lib/booking-events-internal.ts`, server-only): copiada como tipo estructural
 * para que este módulo siga siendo puro; un ref real la cumple tal cual.
 */
export type PatientChangeRef = {
  bookingId: string;
  scheduledFor: Date;
  prev?: { scheduledFor: Date } | null;
  notify?: "created" | "cancelled" | "moved" | "arrived";
  /** INT-W3-H1: `false` = sin cuenta del portal ni reserva pública (nadie a quien avisar): no es candidato. */
  patientNotifiable?: boolean;
};

/**
 * Qué cambios de la agenda le avisan al paciente (puro, 0 sentencias): cancelado o movido DE HORARIO por alguien del
 * equipo (`by.userId` no nulo; `null` = lo hizo el paciente desde el portal o el turnero), turno que todavía no pasó.
 * Un cambio de profesional o de sala con el mismo horario no le cambia nada al paciente: no se avisa. Exportado para
 * que `afterBookingsCommitted` corte ANTES del `import()` (handoff H-PUSH-1): sin candidatos, ni el módulo se carga.
 */
export function patientChangeCandidates(
  refs: ReadonlyArray<PatientChangeRef>,
  by: { userId: string | null } | undefined,
  now: Date,
): Array<{ bookingId: string; kind: "cancelled" | "moved"; prevScheduledFor: Date | null }> {
  if (!by || by.userId === null) return [];
  const out: Array<{ bookingId: string; kind: "cancelled" | "moved"; prevScheduledFor: Date | null }> = [];
  const seen = new Set<string>();
  for (const r of refs) {
    if (seen.has(r.bookingId)) continue;
    // INT-W3-H1: solo `false` corta (quien armó el ref ya sabe que no hay a quién avisar); ausente = la lectura decide.
    if (r.patientNotifiable === false) continue;
    if (r.notify === "cancelled") {
      if (r.scheduledFor.getTime() <= now.getTime()) continue;
      out.push({ bookingId: r.bookingId, kind: "cancelled", prevScheduledFor: null });
      seen.add(r.bookingId);
    } else if (r.notify === "moved") {
      const prev = r.prev?.scheduledFor ?? null;
      if (!prev || prev.getTime() === r.scheduledFor.getTime()) continue;
      if (r.scheduledFor.getTime() <= now.getTime()) continue;
      out.push({ bookingId: r.bookingId, kind: "moved", prevScheduledFor: prev });
      seen.add(r.bookingId);
    }
  }
  return out;
}


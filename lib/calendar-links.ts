/**
 * C-CAL (§33 §1b, MB2 E6 · R9/R11): «Agregar al calendario» para un turno, en dos formatos.
 *
 *   - `buildBookingIcs(...)` → un `.ics` de UN evento (RFC 5545). Es lo que abre el Calendario de iPhone/Mac y el de
 *     Android/Outlook. Lo sirve una route con `text/calendar` (nunca un blob: en iOS Safari un `blob:` de calendario
 *     no abre el diálogo de «Agregar», se descarga a Archivos o no hace nada).
 *   - `googleCalendarUrl(...)` → el link de plantilla de Google Calendar (abre el evento prellenado, sin archivo).
 *
 * API ESTABLE: la usa el drawer del turno del staff (MB2-BOOK) y la reusa PP (detalle del turno en el portal, resultado
 * del turnero, mail de confirmación; rutas `/booking/<id>/ics`). Si hace falta algo nuevo, se agrega un campo opcional:
 * no se cambia el significado de los que hay.
 *
 * Puro y sin dependencias de server: corre en el cliente (el drawer arma el link de Google sin ir al server) y en la
 * route. Todo instante va en UTC `Z` (`toISOString`), así el `.ics` no depende del huso del host ni del de quien lo
 * abre; el único cálculo de pared AR (nombre del archivo, `?date=` de la agenda) sale de `lib/datetime-ar.ts`.
 *
 * Contratos de RFC 5545 que importan (y por qué):
 *   - UID estable `<bookingId>@kinesoft`, IGUAL al de `exportBookingsIcs` (`lib/bookings-export-internal.ts`): el turno
 *     bajado suelto y el de la agenda exportada son EL MISMO evento para el calendario (se actualiza, no se duplica).
 *     El sufijo es un identificador técnico (como las cookies `kine_*`): no se renombra con la marca.
 *   - SEQUENCE: el calendario reemplaza el evento guardado solo si el nuevo trae una SEQUENCE mayor (o igual con
 *     DTSTAMP posterior). El plan pide «cantidad de reprogramaciones», pero hoy NO hay un contador en `Booking` y MB2 no
 *     tiene migración: `icsSequenceFromVersion` la deriva de `updatedAt` (segundos desde el alta), que solo crece. Sube
 *     también con cambios que no son de horario (estado, notas): para el calendario eso es inocuo (un «es más nuevo»).
 *     Si PP suma el contador, lo pasa como `sequence` y nada más cambia.
 *   - CRLF en todas las líneas, plegado a 75 OCTETOS (no caracteres: «Ñ» son 2 bytes) sin partir un carácter UTF-8, y
 *     escape de TEXT (`\` primero, después `;` `,` y los saltos). El export de la agenda no pliega ni normaliza `\r`
 *     (un `\r` suelto en una nota rompía la línea): acá sí. La paridad de UID/horas/escape la fija
 *     `tests/unit/mb2-calendar-links.test.ts` [MB2-BOOK4] contra el export real.
 *   - METHOD:PUBLISH (no REQUEST): es un evento para guardar, no una invitación que pida respuesta.
 *
 * PHI: el título lo decide quien llama. Para el profesional, `staffBookingEvent` arma «<nombre corto> · <servicio>»
 * (`lib/patient-short-name.ts`) y NADA clínico (ni título, ni descripción, ni notas del turno): un calendario externo
 * (Google, iCloud) no es lugar para datos de salud. Para el paciente (PP) el título va sin nombre: «Turno en <Consultorio>».
 */
import { BRAND_NAME } from "@/lib/brand";
import { toARDateKey } from "@/lib/datetime-ar";
import { shortPatientName, type ShortNameSource } from "@/lib/patient-short-name";

/** Dominio técnico del UID (igual que `exportBookingsIcs`). */
const UID_DOMAIN = "kinesoft";

/** UID del evento de un turno: `<bookingId>@kinesoft`. */
export function bookingIcsUid(bookingId: string): string {
  return `${bookingId}@${UID_DOMAIN}`;
}

export type IcsStatus = "CONFIRMED" | "TENTATIVE" | "CANCELLED";

export type BookingIcsInput = {
  /** `bookingIcsUid(booking.id)`. */
  uid: string;
  /** Versión del evento (entero ≥ 0; se acota). Ver `icsSequenceFromVersion`. */
  sequence: number;
  start: Date;
  end: Date;
  /** SUMMARY. Sin PHI de más: lo arma quien llama (ver `staffBookingEvent`). */
  title: string;
  location?: string | null;
  description?: string | null;
  /** Solo http(s); cualquier otra cosa se omite (un `javascript:` en un calendario no tiene nada que hacer). */
  url?: string | null;
  /** Default CONFIRMED. Un turno cancelado se manda CANCELLED con el MISMO UID (el calendario lo tacha o lo borra). */
  status?: IcsStatus;
  /** DTSTAMP (cuándo se generó). Default: ahora. Los tests lo fijan. */
  stamp?: Date;
};

/** `Date` → `YYYYMMDDTHHMMSSZ` (UTC, sin milisegundos). Misma forma que `ics()` del export de la agenda. */
export function icsUtc(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/**
 * Escape de un valor TEXT (RFC 5545 §3.3.11): `\` → `\\` PRIMERO (si no, se re-escapan los que se agregan), `;` y `,`
 * con barra, y todo salto (CRLF, CR o LF) como `\n` literal.
 */
export function escapeIcsText(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

const encoder = new TextEncoder();
const octetsOf = (s: string) => encoder.encode(s).length;

/**
 * Plegado RFC 5545 §3.1: ninguna línea física pasa de 75 octetos; la continuación arranca con CRLF + un espacio (que
 * cuenta dentro de los 75 de esa línea). Se corta por code point (`for…of`), así nunca queda media «ñ» en cada lado.
 */
export function foldIcsLine(line: string): string {
  if (octetsOf(line) <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curOctets = 0;
  let limit = 75;
  for (const ch of line) {
    const n = octetsOf(ch);
    if (curOctets + n > limit) {
      out.push(cur);
      cur = "";
      curOctets = 0;
      limit = 74; // la línea de continuación lleva el espacio inicial
    }
    cur += ch;
    curOctets += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

function isHttpUrl(u: string): boolean {
  try {
    const p = new URL(u).protocol;
    return p === "https:" || p === "http:";
  } catch {
    return false;
  }
}

function assertValidRange(start: Date, end: Date): void {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new RangeError("Fecha inválida para el calendario");
  if (end.getTime() <= start.getTime()) throw new RangeError("El turno termina antes de empezar");
}

const INT32_MAX = 2147483647;

/** PRODID con la marca: solo ASCII imprimible y sin barras (no romper `-//Org//Producto//Idioma`). */
const PRODID = `PRODID:-//${BRAND_NAME.replace(/[^\x20-\x7E]|\//g, "")}//ES//ES`;

/** Un `.ics` de un solo evento. Lanza `RangeError` con fechas inválidas: nunca se sirve un archivo roto. */
export function buildBookingIcs(input: BookingIcsInput): string {
  assertValidRange(input.start, input.end);
  const sequence = Math.min(INT32_MAX, Math.max(0, Math.floor(Number.isFinite(input.sequence) ? input.sequence : 0)));
  const text = (name: string, v: string | null | undefined) => (v && v.trim() !== "" ? `${name}:${escapeIcsText(v)}` : null);
  const url = input.url && isHttpUrl(input.url) ? `URL:${input.url.replace(/[\r\n]/g, "")}` : null;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    PRODID,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `SEQUENCE:${sequence}`,
    `DTSTAMP:${icsUtc(input.stamp ?? new Date())}`,
    `DTSTART:${icsUtc(input.start)}`,
    `DTEND:${icsUtc(input.end)}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
    text("LOCATION", input.location),
    text("DESCRIPTION", input.description),
    url,
    `STATUS:${input.status ?? "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter((l): l is string => l !== null);
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

export type GoogleCalendarInput = {
  title: string;
  start: Date;
  end: Date;
  details?: string | null;
  location?: string | null;
};

/**
 * Link de plantilla de Google Calendar: `https://calendar.google.com/calendar/render?action=TEMPLATE&text=…&dates=
 * YYYYMMDDTHHMMSSZ/YYYYMMDDTHHMMSSZ&details=…&location=…`. Las fechas van en UTC `Z` (Google las muestra en el huso de
 * la cuenta) y con la barra literal, como en la documentación; el resto con `encodeURIComponent`.
 */
export function googleCalendarUrl(input: GoogleCalendarInput): string {
  assertValidRange(input.start, input.end);
  const parts = [
    "action=TEMPLATE",
    `text=${encodeURIComponent(input.title)}`,
    `dates=${icsUtc(input.start)}/${icsUtc(input.end)}`,
  ];
  if (input.details && input.details.trim() !== "") parts.push(`details=${encodeURIComponent(input.details)}`);
  if (input.location && input.location.trim() !== "") parts.push(`location=${encodeURIComponent(input.location)}`);
  return `https://calendar.google.com/calendar/render?${parts.join("&")}`;
}

/**
 * SEQUENCE derivada de la versión de la fila: segundos enteros entre `createdAt` y `updatedAt`. Solo crece (cada
 * escritura mueve `updatedAt` hacia adelante) y entra en int32 por 68 años. Ver la cabecera: es el reemplazo del
 * contador de reprogramaciones, que hoy no existe.
 */
export function icsSequenceFromVersion(createdAt: Date | string, updatedAt: Date | string): number {
  const diff = Math.floor((new Date(updatedAt).getTime() - new Date(createdAt).getTime()) / 1000);
  if (!Number.isFinite(diff) || diff < 0) return 0;
  return Math.min(INT32_MAX, diff);
}

/** `turno-YYYY-MM-DD.ics` con el día AR del turno (un 21:30 AR ya es el día siguiente en UTC). */
export function calendarFileName(start: Date | string): string {
  return `turno-${toARDateKey(start)}.ics`;
}

export type CalendarKind = "apple" | "google";

/**
 * Cuál ofrecer primero (R11: «el de la plataforma detectada primero»). Detección básica por `navigator.userAgent`:
 * iPhone/iPad/iPod y Mac → Apple (el `.ics` abre Calendario); el resto (Android, Windows, Linux, desconocido) → Google.
 * Un iPad «de escritorio» dice Macintosh: cae en Apple, que es lo correcto. Si se equivoca, la otra opción está al lado.
 */
export function preferredCalendar(userAgent: string | null | undefined): CalendarKind {
  return /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(userAgent ?? "") && !/Android/i.test(userAgent ?? "") ? "apple" : "google";
}

export type StaffBookingEventSource = {
  id: string;
  scheduledFor: Date | string;
  durationMin: number;
  serviceName: string;
  /** Profesional DEL TURNO (dato operativo, no clínico). */
  practitionerName?: string | null;
  /** Paciente (nombre unido + `patientGivenWords`) o el `guestName`; null = sin paciente. */
  patient: ShortNameSource | null;
  locationName?: string | null;
  locationAddress?: string | null;
  telemedicine?: boolean;
  /** Origen de la app (`https://…`), para el link a la agenda de ese día. Sin él no hay URL. */
  appUrl?: string | null;
};

export type StaffBookingEvent = {
  uid: string;
  title: string;
  start: Date;
  end: Date;
  location: string | null;
  description: string;
  url: string | null;
};

/**
 * El evento de un turno para el calendario del PROFESIONAL / la Secretaria: lo usan el drawer (link de Google) y la
 * route del `.ics`, así los dos dicen lo mismo. Título «María José G. · Kinesiología» (nombre corto, el mismo que la
 * Sala y la TV); descripción «<servicio> con <profesional>» + el link a la agenda. Nada de título, descripción ni notas
 * del turno (pueden ser clínicas).
 */
export function staffBookingEvent(src: StaffBookingEventSource): StaffBookingEvent {
  const start = new Date(src.scheduledFor);
  const end = new Date(start.getTime() + src.durationMin * 60_000);
  const who = src.patient ? shortPatientName(src.patient) : "";
  const title = who ? `${who} · ${src.serviceName}` : src.serviceName;
  const location = src.telemedicine
    ? "Telemedicina"
    : [src.locationName, src.locationAddress].map((s) => s?.trim()).filter(Boolean).join(", ") || null;
  const origin = src.appUrl ? src.appUrl.replace(/\/+$/, "") : null;
  const url = origin && isHttpUrl(origin) ? `${origin}/agenda?date=${toARDateKey(start)}` : null;
  const what = src.practitionerName ? `${src.serviceName} con ${src.practitionerName}` : src.serviceName;
  return {
    uid: bookingIcsUid(src.id),
    title,
    start,
    end,
    location,
    description: url ? `${what}\nVer en la agenda: ${url}` : what,
    url,
  };
}

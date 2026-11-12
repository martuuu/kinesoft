/**
 * [PP-UI-CLI] Lógica pura de las pantallas del consultorio en el portal (Inicio, Turnos, detalle, «Cambiar día y
 * horario»): fechas en palabras, agrupado por mes, rótulos de estado, el «Volver» del header y los accesos directos al
 * consultorio. Sin React, sin server: lo importan las pages (server) y las islas de cliente, y lo testea
 * `tests/unit/pp-ui-cli.test.ts`.
 *
 * Fechas: SIEMPRE día y hora de Argentina con `lib/datetime-ar.ts` (`toARDateKey`/`toARMinutes`/`toARDow`), nunca
 * `getDay`/`getHours`/`toLocale*` sin `timeZone`: en Vercel (UTC) un turno a las 22:30 AR es 01:30 del día siguiente y
 * el portal decía «mañana» por «hoy». Los nombres de mes y día van a mano (no `Intl`) para que el texto sea igual en el
 * server y en el cliente, y no dependa de los datos de locale del runtime.
 */
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import {
  clinicBooking,
  clinicBookings,
  clinicDocuments,
  clinicExercises,
  clinicHome,
  clinicPayments,
  clinicProfile,
  clinicTreatment,
} from "@/lib/portal-paths";
import type { SelfServiceBookingStatus } from "@/lib/portal-self-service-types";

const DAY_MS = 86_400_000;

export const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
export const WEEKDAYS_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;
export const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;
export const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;

const cap = (s: string) => s.charAt(0).toLocaleUpperCase("es-AR") + s.slice(1);

/** «9:00», «18:30» (sin cero adelante, como el prototipo), hora AR. */
export function arTime(at: Date | string): string {
  const m = toARMinutes(at);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/** Partes AR de un instante: año, mes (0-11), día, día de la semana. */
export function arParts(at: Date | string): { y: number; m: number; d: number; dow: number; key: string } {
  const key = toARDateKey(at);
  return { y: Number(key.slice(0, 4)), m: Number(key.slice(5, 7)) - 1, d: Number(key.slice(8, 10)), dow: toARDow(at), key };
}

/** «hoy» / «mañana» / null, respecto de `now` (día AR). */
function relativeDay(at: Date | string, now: Date): "hoy" | "mañana" | "ayer" | null {
  const key = toARDateKey(at);
  if (key === toARDateKey(now)) return "hoy";
  if (key === toARDateKey(new Date(now.getTime() + DAY_MS))) return "mañana";
  if (key === toARDateKey(new Date(now.getTime() - DAY_MS))) return "ayer";
  return null;
}

/**
 * Día del turno en grande (detalle y hero): «Hoy, martes 10», «Mañana, miércoles 11», «Jueves 12 de noviembre». Con
 * otro año que el de `now`, suma el año.
 */
export function bookingDayLabel(iso: string, now: Date): string {
  const p = arParts(iso);
  const rel = relativeDay(iso, now);
  if (rel === "hoy" || rel === "mañana") return `${cap(rel)}, ${WEEKDAYS[p.dow]} ${p.d}`;
  const year = p.y !== arParts(now).y ? ` de ${p.y}` : "";
  return `${cap(WEEKDAYS[p.dow])} ${p.d} de ${MONTHS[p.m]}${year}`;
}

/**
 * «Jueves 12 de noviembre» SIN «Hoy»/«Mañana»: para el título de los horarios de un día al cambiar el turno, donde
 * «Mañana, jueves 12» se confundía con la franja «Mañana» (de la mañana) que va justo abajo.
 */
export function bookingFullDay(iso: string, now: Date): string {
  const p = arParts(iso);
  const year = p.y !== arParts(now).y ? ` de ${p.y}` : "";
  return `${cap(WEEKDAYS[p.dow])} ${p.d} de ${MONTHS[p.m]}${year}`;
}

/** «Hoy, 18:00» / «Jueves 12 de noviembre, 10:30» (hero de Inicio, filas de «Después», confirmación). */
export function bookingWhenLabel(iso: string, now: Date): string {
  const rel = relativeDay(iso, now);
  if (rel === "hoy" || rel === "mañana") return `${cap(rel)}, ${arTime(iso)}`;
  return `${bookingDayLabel(iso, now)}, ${arTime(iso)}`;
}

/** «10:30 a 11:15». */
export function bookingTimeRange(iso: string, durationMin: number): string {
  const start = new Date(iso);
  const end = new Date(start.getTime() + Math.max(0, durationMin) * 60_000);
  return `${arTime(start)} a ${arTime(end)}`;
}

/** «Jue 12 nov» + «10:30» (cajas «Antes» / «Ahora» de la confirmación). */
export function bookingShortDay(iso: string): string {
  const p = arParts(iso);
  return `${cap(WEEKDAYS_SHORT[p.dow])} ${p.d} ${MONTHS_SHORT[p.m]}`;
}

/**
 * «en 8 horas» / «en 40 minutos» si el turno es dentro de las próximas 24 h; si no, null. Para el hero de Inicio y la
 * cabecera del detalle (prototipo «Tu próximo turno · en 8 horas»).
 */
export function untilLabel(iso: string, now: Date): string | null {
  const ms = new Date(iso).getTime() - now.getTime();
  if (ms <= 0 || ms > DAY_MS) return null;
  const min = Math.round(ms / 60_000);
  if (min < 60) return min <= 1 ? "en 1 minuto" : `en ${min} minutos`;
  const h = Math.round(min / 60);
  return h === 1 ? "en 1 hora" : `en ${h} horas`;
}

/** Caja de fecha de la lista («NOV / 12 / JUE»; hoy: «HOY»). */
export function dateTile(iso: string, now: Date): { top: string; day: string; weekday: string } {
  const p = arParts(iso);
  return {
    top: relativeDay(iso, now) === "hoy" ? "Hoy" : cap(MONTHS_SHORT[p.m]),
    day: String(p.d),
    weekday: WEEKDAYS_SHORT[p.dow],
  };
}

/** Agrupa por mes AR en el orden en que vienen («Noviembre», «Diciembre de 2027» si es de otro año). */
export function groupByMonth<T extends { scheduledForIso: string }>(rows: readonly T[], now: Date): { label: string; rows: T[] }[] {
  const out: { key: string; label: string; rows: T[] }[] = [];
  const thisYear = arParts(now).y;
  for (const r of rows) {
    const p = arParts(r.scheduledForIso);
    const key = `${p.y}-${p.m}`;
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: `${cap(MONTHS[p.m])}${p.y !== thisYear ? ` de ${p.y}` : ""}`, rows: [] };
      out.push(g);
    }
    g.rows.push(r);
  }
  return out.map(({ label, rows: list }) => ({ label, rows: list }));
}

export type StatusTone = "info" | "ok" | "warn" | "neutral";

/**
 * Rótulo de estado de un turno para el paciente. Un CONFIRMED/PENDING cuyo horario ya pasó (sin que el consultorio lo
 * cierre) es «Pasado»: decir «Realizado» afirmaría algo que el consultorio no marcó.
 */
export function bookingStatusTag(status: SelfServiceBookingStatus, iso: string, now: Date): { label: string; tone: StatusTone } {
  const past = new Date(iso).getTime() < now.getTime();
  switch (status) {
    case "CONFIRMED":
      return past ? { label: "Pasado", tone: "neutral" } : { label: "Confirmado", tone: "info" };
    case "PENDING":
      return past ? { label: "Pasado", tone: "neutral" } : { label: "A confirmar", tone: "warn" };
    case "CANCELLED":
      return { label: "Cancelado", tone: "neutral" };
    case "COMPLETED":
      return { label: "Realizado", tone: "neutral" };
    case "NO_SHOW":
      return { label: "Ausente", tone: "neutral" };
  }
}

/** «hasta 24 h antes» / «hasta el horario del turno» (mismo criterio que K-SELF). */
export function windowPhrase(minutes: number): string {
  if (minutes === 0) return "hasta el horario del turno";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const d = h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
  return `hasta ${d} antes`;
}

/**
 * Nota de plazos de Inicio (prototipo, consultorio sin turnos de plan): «Podés cambiar tu turno hasta 24 h antes y
 * cancelarlo hasta 48 h antes.». Con un plazo apagado (NULL, R10) solo el otro; con los dos apagados, null (Inicio no
 * promete nada: el detalle manda al consultorio).
 */
export function windowsNote(w: { cancelMinMinutes: number | null; rescheduleMinMinutes: number | null }): string | null {
  const r = w.rescheduleMinMinutes;
  const c = w.cancelMinMinutes;
  if (r == null && c == null) return null;
  if (r != null && c != null) return `Podés cambiar tu turno ${windowPhrase(r)} y cancelarlo ${windowPhrase(c)}.`;
  if (r != null) return `Podés cambiar tu turno ${windowPhrase(r)}.`;
  return `Podés cancelar tu turno ${windowPhrase(c!)}.`;
}

/** «Mañana» (antes de las 13) / «Tarde» (prototipo «Cambiar día y horario»). */
export function slotPeriod(time: string): "morning" | "afternoon" {
  const h = Number(time.split(":")[0]);
  return h < 13 ? "morning" : "afternoon";
}

/**
 * «‹ Turnos» del header en las pantallas empujadas del consultorio (el layout no sabe qué page pinta: lo decide el
 * pathname). Raíz de una pestaña → null (va la marca del consultorio). `turnos/<id>` → Turnos; `turnos/<id>/…` → el
 * turno; otra pestaña con un nivel más (documento, comprobante, ejercicio) → la raíz de esa sección. Sirve a UI-TRT y
 * UI-PAY sin tocar el layout.
 */
export function clinicBackTarget(
  slug: string,
  pathname: string | null | undefined,
  treatmentLabel: string,
): { href: string; label: string } | null {
  if (!pathname) return null;
  const base = clinicHome(slug);
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "");
  if (path !== base && !path.startsWith(`${base}/`)) return null;
  const segs = path.slice(base.length).split("/").filter(Boolean);
  if (segs.length <= 1) return null;
  const [first, second] = segs;
  if (first === "turnos") {
    if (segs.length === 2) return { href: clinicBookings(slug), label: "Turnos" };
    return { href: clinicBooking(slug, decodeURIComponent(second!)), label: "Turno" };
  }
  if (first === "documentos") return { href: clinicDocuments(slug), label: treatmentLabel };
  if (first === "ejercicios") return { href: clinicExercises(slug), label: treatmentLabel };
  if (first === "tratamiento") return { href: clinicTreatment(slug), label: treatmentLabel };
  if (first === "pagos" || first === "cuenta") return { href: clinicPayments(slug), label: "Pagos" };
  if (first === "perfil") return { href: clinicProfile(slug), label: "Perfil" };
  return { href: base, label: "Inicio" };
}

/** UUID v4 para la hoja (idempotencia del server). `crypto.randomUUID` no existe en Safari < 15.4 ni fuera de https. */
export function sheetUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

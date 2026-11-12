/**
 * [PP-UI-HUB] Fechas y textos del hub del portal (Inicio y Consultorios), puros y fuera de las pages para testearlos.
 *
 * Por qué acá y no `toLocale*` en la page: las pages del portal corren en Vercel (UTC) y el turno es de Argentina.
 * Todo pasa por `Intl.DateTimeFormat` con `timeZone` AR explícito y los «hoy / mañana» se comparan por la CLAVE de día AR
 * (`toARDateKey`), nunca con `getDate()`/`setHours()` del host (AGENTS §4: bug en Vercel a partir de las 21 AR).
 *
 * Copy del prototipo aprobado (`design_source/pp0/hub.html`):
 *   - saludo «Martes 10 de noviembre»;
 *   - baldosa del turno: «Hoy 10 mar» o «Nov 12 jue»;
 *   - «Próximo turno: hoy, 18:00» / «… mañana, 9:30» / «… lunes 16, 8:30»; más de una semana: «… 3 de diciembre, 8:30».
 */
import { toARDateKey } from "@/lib/datetime-ar";

const TZ = "America/Argentina/Buenos_Aires";

const fmtWeekdayLong = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, weekday: "long" });
const fmtWeekdayShort = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, weekday: "short" });
const fmtDay = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, day: "numeric" });
const fmtMonthLong = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, month: "long" });
const fmtMonthShort = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, month: "short" });
const fmtTime = new Intl.DateTimeFormat("es-AR", { timeZone: TZ, hour: "numeric", minute: "2-digit", hourCycle: "h23" });

// ICU de es-AR abrevia con punto («mar.», «nov.»): la baldosa del prototipo va sin punto.
const noDot = (s: string) => s.replace(/\.$/, "");
const cap = (s: string) => (s ? s[0].toLocaleUpperCase("es-AR") + s.slice(1) : s);

/** Días AR entre `now` y `when` (0 = hoy, 1 = mañana), por clave de día: inmune al TZ del host y al horario. */
export function arDayDiff(when: Date, now: Date): number {
  const [y1, m1, d1] = toARDateKey(now).split("-").map(Number);
  const [y2, m2, d2] = toARDateKey(when).split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/**
 * «18:00» / «9:30» (hora AR). Por partes y no `format()`: con `hourCycle: "h23"` el ICU de Node da «09:30» aunque se
 * pida `hour: "numeric"`, y el prototipo (y el resto del portal) escriben la hora sin el cero.
 */
export function arTime(when: Date): string {
  const parts = fmtTime.formatToParts(when);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

/** Saludo del Inicio: «Martes 10 de noviembre». */
export function hubGreetingDate(now: Date): string {
  return `${cap(fmtWeekdayLong.format(now))} ${fmtDay.format(now)} de ${fmtMonthLong.format(now)}`;
}

export type DateTile = { top: string; day: string; weekday: string; today: boolean };

/** Baldosa del turno (prototipo `.dtile`): arriba «Hoy» o el mes corto («Nov»), el número y el día corto («jue»). */
export function hubDateTile(when: Date, now: Date): DateTile {
  const today = arDayDiff(when, now) === 0;
  return {
    top: today ? "Hoy" : cap(noDot(fmtMonthShort.format(when))),
    day: fmtDay.format(when),
    weekday: noDot(fmtWeekdayShort.format(when)),
    today,
  };
}

/** «hoy, 18:00» / «mañana, 9:30» / «lunes 16, 8:30» / «3 de diciembre, 8:30». */
export function hubWhen(when: Date, now: Date): string {
  const diff = arDayDiff(when, now);
  const time = arTime(when);
  if (diff === 0) return `hoy, ${time}`;
  if (diff === 1) return `mañana, ${time}`;
  if (diff > 1 && diff < 7) return `${fmtWeekdayLong.format(when)} ${fmtDay.format(when)}, ${time}`;
  return `${fmtDay.format(when)} de ${fmtMonthLong.format(when)}, ${time}`;
}

/** Línea del próximo turno de un consultorio (tarjeta de Consultorios y fila del escritorio). */
export function hubNextLine(nextIso: string | null, now: Date): string {
  return nextIso ? `Próximo turno: ${hubWhen(new Date(nextIso), now)}` : "Sin turnos próximos";
}

/** Iniciales del avatar del header («Lucía Fernández» → «LF»; sin nombre, la inicial del email). */
export function viewerInitials(fullName: string | null | undefined, email: string | null | undefined): string {
  const words = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    const first = words[0][0] ?? "";
    const last = words.length > 1 ? (words[words.length - 1][0] ?? "") : "";
    return (first + last).toLocaleUpperCase("es-AR");
  }
  return (email ?? "").trim().slice(0, 1).toLocaleUpperCase("es-AR") || "·";
}

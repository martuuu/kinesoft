/**
 * [CF2 · T-SE] Mail «Nuevo turno online» al profesional del turno (plan §29, D-CF2-11; kind `booking_created_pro`).
 * Puro: datos → { subject, html, text }, sobre `compose` de `templates.ts` (mismo layout y marca que el resto).
 *
 * **Sin datos del paciente salvo «Juan P.».** El mail lo puede leer cualquiera con acceso al buzón y viaja por
 * proveedores de terceros: ni servicio (puede ser clínico: «rehabilitación de rodilla»), ni DNI, teléfono, mail o
 * notas. La firma NO los recibe, así un cambio futuro no los puede colar por descuido (mismo criterio que
 * `portalDocumentEmail` y `paymentLinkEmail`). Lo demás lo ve el profesional en la agenda, con su sesión.
 *
 * Quien lo manda (`lib/booking-pro-notify-internal.ts`) pasa `kind: "booking_created_pro"`, `entity: "Booking"` y
 * `fromName: tenantName`; `url` llega absoluta (la base de la app + `bookingAgendaUrl`).
 */
import type { RenderedEmail } from "@/lib/email/types";
import {
  EMAIL_COLORS,
  EMAIL_FONT,
  type EmailClinicBrand,
  type EmailPalette,
  clinicButton,
  clinicTextLink,
  compose,
  composeClinic,
  emailPaletteFor,
  escapeHtml,
  para,
  plain,
  safeHref,
  strong,
  telHref,
  whatsAppHref, // claim-ok: lib/clinic-site-settings-schemas.ts:13
} from "@/lib/email/templates";
import { bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import { PATH_HINTS, pathHintText, pathHintUrl } from "@/lib/path-hints";
import { googleCalendarUrl } from "@/lib/calendar-links";
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import { formatARS } from "@/lib/format";

/**
 * CF5-X (E5, UX §4): el pie nombraba «Configuración › Avisos» con flecha y sin link. Avisos no es el lugar del botón
 * (la agenda), así que va como botón secundario con su URL absoluta. La base sale del `url` del turno (ya absoluto:
 * la base de la app + `bookingAgendaUrl`), así la firma no cambia y quien manda el mail no tiene que pasar otra cosa.
 * `null` si el `url` no se puede leer (sin botón; el pie igual nombra el lugar).
 */
function avisosUrl(bookingUrl: string): string | null {
  try {
    const u = new URL(bookingUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return pathHintUrl(PATH_HINTS.avisos, u.origin);
  } catch {
    return null;
  }
}

/** «45 min», «1 h», «1 h 30 min». `null` si la duración no sirve (0, negativa, NaN): mejor sin línea que «NaN min». */
function durationLabel(min: number): string | null {
  if (!Number.isFinite(min) || min <= 0) return null;
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

export function bookingCreatedProEmail(p: {
  tenantName: string;
  /** Ya armado con `patientShortName` («Juan P.»). */
  patientShort: string;
  scheduledFor: Date;
  durationMin: number;
  /** Sede del turno; `null` = consultorio sin sedes (sin la línea). */
  locationName: string | null;
  url: string;
}): RenderedEmail {
  const tenant = plain(p.tenantName);
  const patient = plain(p.patientShort) || "Paciente";
  const location = plain(p.locationName);
  const duration = durationLabel(p.durationMin);
  const { dayLabel, time } = bookingWhenAR(p.scheduledFor);

  const lead = tenant
    ? `${patient} sacó un turno con vos desde el turnero online de ${tenant}.`
    : `${patient} sacó un turno con vos desde el turnero online.`;
  const leadHtml = tenant
    ? `${strong(patient)} sacó un turno con vos desde el turnero online de ${escapeHtml(tenant)}.`
    : `${strong(patient)} sacó un turno con vos desde el turnero online.`;
  const when = `Día y hora: ${dayLabel}, ${time} (hora de Argentina).`;
  const whenHtml = `Día y hora: ${strong(`${dayLabel}, ${time}`)} (hora de Argentina).`;
  const details = [duration ? `Duración: ${duration}.` : null, location ? `Sede: ${location}.` : null].filter(
    (l): l is string => l !== null,
  );

  const alertsUrl = avisosUrl(p.url);

  return compose({
    subject: `Nuevo turno online: ${dayLabel} ${time}`,
    preheader: `${patient} · ${dayLabel} ${time}`,
    context: tenant || null,
    title: "Nuevo turno online",
    paragraphs: [lead, when, ...details],
    htmlParagraphs: [leadHtml, whenHtml, ...details.map(escapeHtml)],
    ctas: [
      { label: "Ver en la agenda", url: p.url },
      ...(alertsUrl ? [{ label: "Configurar mis avisos", url: alertsUrl, variant: "secondary" as const }] : []),
    ],
    footer: [
      `Te llega porque prendiste los avisos en ${pathHintText(PATH_HINTS.avisos)}. Desde ahí los podés apagar.`,
      "Por privacidad, el mail no trae los datos del paciente: los ves en la agenda, con tu sesión.",
    ],
  });
}

// ── PP (§33, K-MAIL): mails AL PACIENTE con la marca del consultorio (D-PP-21) ──────────────────────────────────────
//
// Qué llevan y qué no (C-PP6, literal del brief de K-MAIL): fecha, hora, consultorio, profesional (nombre público), sede
// y dirección, y la plata del turno (seña, reintegro). NUNCA diagnóstico, motivo, notas, plan, documentos, DNI ni
// cobertura. Tampoco el SERVICIO: el prototipo (`design_source/pp0/mails.html`) lo mostraba en el cuerpo, pero el
// nombre de un servicio puede ser clínico («Rehabilitación de rodilla») y el mail lo lee cualquiera con acceso al buzón
// y viaja por proveedores de terceros; el aviso al profesional (arriba), el push (§5.1) y el `concept` del cobro (C-PP6)
// ya lo dejan afuera. Las firmas NO reciben esos datos: un cambio futuro no los puede colar por descuido.
//
// Copy en voseo, «reintegro» (nunca la otra palabra), «Mercado Pago» completo. Fechas en hora AR con
// `lib/datetime-ar.ts` (en Vercel el host es UTC: un turno de las 23:30 AR sería «viernes 02:30»). Montos con
// `formatARS`. Los links llegan ABSOLUTOS y ya validados contra el host canónico (`lib/booking-patient-notify-internal.ts`);
// acá igual pasan por `safeHref`.

const DOW_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const MONTHS = [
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

/** «jueves 12 de noviembre» en hora AR. Sin año: un turno se saca con semanas de anticipación, no con años. */
export function bookingDayLongAR(d: Date): string {
  const [, month, day] = toARDateKey(d).split("-").map(Number);
  return `${DOW_LONG[toARDow(d)]} ${day} de ${MONTHS[month - 1]}`;
}

/** «10:30» en hora AR. */
export function bookingTimeAR(d: Date): string {
  const m = toARMinutes(d);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Plazo del portal en palabras: 720 → «hasta 12 h antes», 90 → «hasta 1 h 30 min antes», 0 → «hasta el horario del
 * turno». Mismas palabras que la hoja del portal (`windowDuration` de `lib/portal-self-service-copy.ts`, K-SELF), así el
 * mail y la pantalla dicen lo mismo; acá va una copia chica para que la plantilla no dependa del módulo del portal.
 */
export function windowPhrase(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m === 0) return "hasta el horario del turno";
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const d = h === 0 ? `${rest} min` : rest === 0 ? `${h} h` : `${h} h ${rest} min`;
  return `hasta ${d} antes`;
}

/**
 * Datos del turno que puede llevar un mail al paciente (allow-list de C-PP6). `practitionerName` = nombre PÚBLICO del
 * profesional (el del turnero); `patientFirstName` = solo para el saludo («¡Listo, Lucía!»).
 */
export type PatientBookingMailBase = {
  clinic: EmailClinicBrand;
  patientFirstName?: string | null;
  practitionerName: string | null;
  scheduledFor: Date;
  durationMin: number;
  locationName: string | null;
  locationAddress: string | null;
};

/**
 * El evento de calendario del turno PARA EL PACIENTE (C-CAL, R9/R11): título «Turno en <Consultorio>» (sin servicio ni
 * nada clínico), lugar = sede y dirección, descripción = con quién. Lo usan el link de Google del mail y, para que el
 * `.ics` diga lo mismo, la route `/booking/<id>/ics` (UI-RSC; con `bookingIcsUid` y la SEQUENCE de C-CAL).
 */
export function patientBookingCalendarEvent(p: {
  clinicName: string;
  practitionerName: string | null;
  scheduledFor: Date;
  durationMin: number;
  locationName: string | null;
  locationAddress: string | null;
}): { title: string; start: Date; end: Date; location: string | null; description: string | null } {
  const start = new Date(p.scheduledFor);
  const minutes = Number.isFinite(p.durationMin) && p.durationMin > 0 ? Math.round(p.durationMin) : 30;
  const who = plain(p.practitionerName);
  return {
    title: `Turno en ${plain(p.clinicName)}`,
    start,
    end: new Date(start.getTime() + minutes * 60_000),
    location: [plain(p.locationName), plain(p.locationAddress)].filter(Boolean).join(", ") || null,
    description: who ? `Con ${who}` : null,
  };
}

function firstName(s: string | null | undefined): string {
  // Lo tipea el paciente en el turnero: el primer salto o control corta ahí (como `patientShortName`).
  const given = plain((s ?? "").split(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/)[0]).split(" ")[0] ?? "";
  return Array.from(given).slice(0, 40).join("");
}

function endTime(p: PatientBookingMailBase): Date {
  const minutes = Number.isFinite(p.durationMin) && p.durationMin > 0 ? Math.round(p.durationMin) : 0;
  return new Date(p.scheduledFor.getTime() + minutes * 60_000);
}

/** Link de Google Maps por la dirección (no es nuestro host: es una búsqueda pública, sin datos del paciente). */
function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** Contexto común: textos ya planos y la paleta. */
function ctx(p: PatientBookingMailBase) {
  const clinic = { ...p.clinic, address: plain(p.locationAddress) || plain(p.clinic.address) || null };
  const pal = emailPaletteFor(p.clinic.palette);
  const tenant = plain(p.clinic.name);
  const day = bookingDayLongAR(p.scheduledFor);
  const time = bookingTimeAR(p.scheduledFor);
  const end = endTime(p);
  const range = end.getTime() > p.scheduledFor.getTime() ? `${time} a ${bookingTimeAR(end)}` : time;
  const who = plain(p.practitionerName);
  const place = [plain(p.locationName), plain(p.locationAddress)].filter(Boolean).join(" · ");
  const address = plain(p.locationAddress);
  const wa = whatsAppHref(p.clinic.whatsappE164); // claim-ok: lib/clinic-site-settings-schemas.ts:13
  const tel = telHref(p.clinic.phone);
  return { clinic, pal, tenant, day, time, range, who, place, address, wa, tel };
}

type Row = { label: string; text: string; html?: string };

/** Tarjeta del turno (fondo `soft` de la paleta): día grande, horario y filas. Devuelve html + líneas de texto. */
function bookingCard(c: ReturnType<typeof ctx>, rows: Row[], opts: { range?: boolean } = {}): { html: string; text: string[] } {
  const { pal } = c;
  const F = EMAIL_FONT;
  const day = c.day.charAt(0).toUpperCase() + c.day.slice(1);
  const when = opts.range === false ? c.time : c.range;
  const rowHtml = rows
    .map(
      (r, i) =>
        `<tr><td style="padding:7px 0;width:110px;vertical-align:top;font-family:${F};font-size:15px;line-height:22px;color:${EMAIL_COLORS.muted};${i ? `border-top:1px solid ${pal.line};` : ""}">${escapeHtml(r.label)}</td><td style="padding:7px 0;vertical-align:top;font-family:${F};font-size:15px;line-height:22px;font-weight:600;color:${EMAIL_COLORS.ink};${i ? `border-top:1px solid ${pal.line};` : ""}">${r.html ?? escapeHtml(r.text)}</td></tr>`,
    )
    .join("");
  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${pal.soft}" style="margin:0 0 20px;background-color:${pal.soft};border-radius:14px;border-collapse:separate;">
  <tr><td style="padding:18px 20px 4px;font-family:${F};font-size:22px;line-height:28px;font-weight:700;letter-spacing:-0.02em;color:${EMAIL_COLORS.ink};">${escapeHtml(day)}</td></tr>
  <tr><td style="padding:0 20px ${rows.length ? 12 : 18}px;font-family:${F};font-size:16px;line-height:22px;font-weight:600;color:${EMAIL_COLORS.body};">${escapeHtml(when)} (hora de Argentina)</td></tr>
  ${rows.length ? `<tr><td style="padding:0 20px 14px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rowHtml}</table></td></tr>` : ""}
</table>`;
  const text = [`Día y hora: ${c.day}, ${when} (hora de Argentina).`, ...rows.map((r) => `${r.label}: ${r.text}.`)];
  return { html, text };
}

function placeRow(c: ReturnType<typeof ctx>): Row | null {
  if (!c.place) return null;
  const map = c.address ? safeHref(mapsUrl(c.address)) : "#";
  return {
    label: "Dónde",
    text: c.place,
    html: `${escapeHtml(c.place)}${map !== "#" ? `<br />${clinicTextLink(map, "Ver en el mapa", c.pal).replace("font-weight:600;", "font-weight:600;font-size:14px;")}` : ""}`,
  };
}

function baseRows(c: ReturnType<typeof ctx>): Row[] {
  return [c.who ? { label: "Profesional", text: c.who } : null, placeRow(c)].filter((r): r is Row => r !== null);
}

/** Párrafo chico (secundario) con la paleta neutra. `html` YA escapado. */
function small(html: string): string {
  return `<p style="margin:16px 0 0;font-family:${EMAIL_FONT};font-size:14px;line-height:22px;color:${EMAIL_COLORS.body};">${html}</p>`;
}

/** «WhatsApp · Teléfono» del consultorio para los casos que requieren hablar con él (E4). Vacío si no cargó ninguno. */
function contactLine(c: ReturnType<typeof ctx>): { html: string; text: string } | null {
  const parts: Array<{ html: string; text: string }> = [];
  if (c.wa) parts.push({ html: clinicTextLink(c.wa, "WhatsApp", c.pal), text: `WhatsApp: ${c.wa}` }); // claim-ok: lib/clinic-site-settings-schemas.ts:13
  if (c.tel) parts.push({ html: clinicTextLink(c.tel, `Llamar al ${plain(c.clinic.phone)}`, c.pal), text: `Teléfono: ${plain(c.clinic.phone)}` });
  if (parts.length === 0) return null;
  return { html: parts.map((x) => x.html).join(" &nbsp;·&nbsp; "), text: parts.map((x) => x.text).join(" · ") };
}

/** Google Calendar + .ics (R9/R11). En el mail van los dos como links de texto: en Android el `.ics` solo se descarga. */
function calendarLinks(p: PatientBookingMailBase, c: ReturnType<typeof ctx>, icsUrl: string | null, lead = ""): { html: string; text: string[] } | null {
  let google = "#";
  try {
    const ev = patientBookingCalendarEvent({
      clinicName: c.tenant,
      practitionerName: p.practitionerName,
      scheduledFor: p.scheduledFor,
      durationMin: p.durationMin,
      locationName: p.locationName,
      locationAddress: p.locationAddress,
    });
    // `googleCalendarUrl` llama `details` a lo que el `.ics` llama DESCRIPTION: mapeo explícito (pasar el evento entero
    // compilaba y perdía «Con <profesional>» en silencio).
    google = safeHref(googleCalendarUrl({ title: ev.title, start: ev.start, end: ev.end, location: ev.location, details: ev.description }));
  } catch {
    // Duración inválida o fecha rota: sin link de Google (mejor que un evento roto en el calendario).
  }
  const ics = icsUrl ? safeHref(icsUrl) : "#";
  const links: string[] = [];
  const text: string[] = [];
  if (google !== "#") {
    links.push(clinicTextLink(google, "Agregar a Google Calendar", c.pal)); // claim-ok: lib/calendar-links.ts:174
    text.push(`Agregar a Google Calendar: ${google}`); // claim-ok: lib/calendar-links.ts:174
  }
  if (ics !== "#") {
    links.push(clinicTextLink(ics, "Apple u Outlook (.ics)", c.pal));
    text.push(`Apple u Outlook (.ics): ${ics}`);
  }
  if (links.length === 0) return null;
  return {
    html: `<p style="margin:16px 0 0;font-family:${EMAIL_FONT};font-size:14px;line-height:24px;color:${EMAIL_COLORS.body};">${lead ? `${escapeHtml(lead)} ` : ""}${links.join(" &nbsp;·&nbsp; ")}</p>`,
    text: lead ? [lead, ...text] : text,
  };
}

/** Recuadro «Creá tu cuenta en el portal» (copy del plan §5.5 UI-TRN-BR / prototipo). */
function signupBox(url: string, pal: EmailPalette): { html: string; text: string[] } {
  const title = "Creá tu cuenta en el portal de pacientes";
  const body = "Podés seguir tus turnos, cancelarlos, modificar datos y tener un seguimiento con tu profesional.";
  return {
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;border:1px solid ${pal.line};border-radius:14px;border-collapse:separate;">
  <tr><td style="padding:18px 20px 4px;font-family:${EMAIL_FONT};font-size:17px;line-height:24px;font-weight:700;color:${EMAIL_COLORS.ink};">${escapeHtml(title)}</td></tr>
  <tr><td style="padding:0 20px 4px;font-family:${EMAIL_FONT};font-size:14px;line-height:22px;color:${EMAIL_COLORS.body};">${escapeHtml(body)}</td></tr>
  <tr><td style="padding:0 20px 18px;">${clinicButton(url, "Crear mi cuenta", pal, "secondary")}</td></tr>
</table>`,
    text: [`${title}. ${body}`, `Crear mi cuenta: ${safeHref(url)}`],
  };
}

const PERSONAL_LINK = "El link para ver o cambiar tu turno es personal: no lo reenvíes.";

/**
 * Confirmación del turno (R7, R9/R11, E4). `manageUrl` = link de gestión firmado (C-PP4, lo arma W2); `icsUrl` =
 * `/booking/<id>/ics?t=<token .ics>` con el token de SOLO LECTURA (PP-W1-FIX M5), nunca el de gestión: un calendario
 * suscripto o el visor del mail guardan esa URL (lo arma y lo verifica `buildPatientBookingMail`, que es la única
 * entrada a este template); `signupUrl` = CTA de cuenta (solo si el paciente todavía no tiene portal; con prueba de
 * reclamo va a `portalClaimEntry`, M4, que canjea el token por la cookie y lo saca de la URL);
 * `windows` = plazos del portal del consultorio (NULL = apagado, R10) y `refundOnCancel` = hay seña pagada que el
 * portal reintegra si cancela a tiempo (C-PP-M2). Un turno que el paciente no puede cancelar (de un tratamiento,
 * decisión 7) llega con `cancelMinMinutes: null`: el mail no le promete cancelar.
 */
export function patientBookingConfirmedEmail(
  p: PatientBookingMailBase & {
    manageUrl: string | null;
    icsUrl: string | null;
    signupUrl: string | null;
    deposit: { paidCents: number; remainingCents: number | null } | null;
    windows: { rescheduleMinMinutes: number | null; cancelMinMinutes: number | null; refundOnCancel: boolean } | null;
    /** BC3 (C-AUS10): líneas del aviso del profesional (`bookingPolicyNotice`, allow-list del builder). Reemplazan el párrafo de plazos. */
    policyLines?: readonly string[] | null;
  },
): RenderedEmail {
  const c = ctx(p);
  const name = firstName(p.patientFirstName);
  const rows = baseRows(c);
  if (p.deposit && Number.isFinite(p.deposit.paidCents) && p.deposit.paidCents > 0) {
    const paid = formatARS(p.deposit.paidCents);
    const rest = p.deposit.remainingCents;
    if (rest === 0) rows.push({ label: "Pago", text: `${paid} pagado` });
    else if (rest != null && rest > 0) rows.push({ label: "Seña", text: `${paid} pagada · faltan ${formatARS(rest)}` });
    else rows.push({ label: "Seña", text: `${paid} pagada` });
  }
  const card = bookingCard(c, rows);
  const resched = p.windows?.rescheduleMinMinutes ?? null;
  const cancel = p.windows?.cancelMinMinutes ?? null;
  const manage = p.manageUrl && safeHref(p.manageUrl) !== "#" ? p.manageUrl : null;

  // Plazos (D-PP-22): lo que el paciente puede hacer solo y hasta cuándo. Apagados → «escribile al consultorio» (E4).
  // BC3 (C-AUS10): con el aviso del profesional, sus líneas (plazo, seña y multa EFECTIVOS, copy único de
  // `bookingPolicyNotice`) REEMPLAZAN el párrafo de plazos: `lines[0]` ya es la línea de plazos, no se repite.
  const policyLines = (p.policyLines ?? []).filter((l) => typeof l === "string" && l.trim().length > 0);
  let policy: string;
  if (policyLines.length > 0) {
    policy = policyLines.join(" ");
  } else if (resched != null && cancel != null) {
    policy = `Podés cambiar el día y horario ${windowPhrase(resched)} y cancelar ${windowPhrase(cancel)}.`;
  } else if (resched != null) {
    policy = `Podés cambiar el día y horario ${windowPhrase(resched)}. Si no podés ir, avisale al consultorio.`;
  } else if (cancel != null) {
    policy = `Podés cancelar ${windowPhrase(cancel)}. Para cambiar el día y horario, escribile al consultorio.`;
  } else {
    policy = "Si necesitás cambiar o cancelar el turno, escribile al consultorio.";
  }
  if (cancel != null && p.windows?.refundOnCancel) policy += " Si cancelás a tiempo, te devolvemos la seña por Mercado Pago.";
  const contact = resched == null || cancel == null ? contactLine(c) : null;

  const cta = manage
    ? { label: resched != null && cancel != null ? "Cambiar o cancelar mi turno" : resched != null ? "Ver o cambiar mi turno" : "Ver mi turno", url: manage }
    : null;
  // R7: quien dejó solo el celular no tiene cuenta; el mail ES su acceso al turno.
  const keep = manage ? "Guardá este mail: con el botón podés ver tu turno cuando quieras, sin crear una cuenta." : null;
  const cal = calendarLinks(p, c, p.icsUrl);
  const signup = p.signupUrl && safeHref(p.signupUrl) !== "#" ? signupBox(p.signupUrl, c.pal) : null;

  const title = name ? `¡Listo, ${name}! Te esperamos` : "¡Listo! Te esperamos";
  const lead = `Tu turno en ${c.tenant} quedó confirmado.`;
  const leadHtml = `Tu turno en ${strong(c.tenant)} quedó confirmado.`;
  return composeClinic({
    clinic: c.clinic,
    subject: `Tu turno en ${c.tenant}: ${c.day}, ${c.time}`,
    preheader: `Te esperamos el ${c.day} a las ${c.time}.${manage ? " Desde este mail podés ver o cambiar tu turno." : ""}`,
    eyebrow: "Turno confirmado",
    title,
    paragraphs: [lead, ...card.text],
    bodyBlocksHtml: [para(leadHtml), card.html],
    ctas: cta ? [cta] : [],
    afterCta: [...(cal?.text ?? []), policy, ...(contact ? [contact.text] : []), ...(keep ? [keep] : []), ...(signup?.text ?? [])],
    afterCtaHtml: [
      ...(cal ? [cal.html] : []),
      small(escapeHtml(policy)),
      ...(contact ? [small(contact.html)] : []),
      ...(keep ? [small(escapeHtml(keep))] : []),
      ...(signup ? [signup.html] : []),
    ],
    footer: [`Recibiste este mail porque tenés un turno en ${c.tenant}.`, ...(manage ? [PERSONAL_LINK] : [])],
  });
}

/**
 * Turno reprogramado (C-PP-M3, R3): mismo turno con día y horario nuevos. El link de gestión anterior murió (el token
 * está atado a `scheduledFor`, C-PP4) y este mail trae el nuevo. El `.ics` (token de solo lectura nuevo, M5) usa el
 * mismo UID con SEQUENCE mayor (C-CAL):
 * el calendario de iPhone/Mac actualiza el evento; Google Calendar no (su link de plantilla crea uno nuevo), por eso
 * el aviso de borrar el anterior.
 */
export function patientBookingRescheduledEmail(
  p: PatientBookingMailBase & {
    by: "patient" | "clinic";
    previousScheduledFor: Date | null;
    manageUrl: string | null;
    icsUrl: string | null;
  },
): RenderedEmail {
  const c = ctx(p);
  const card = bookingCard(c, baseRows(c));
  const manage = p.manageUrl && safeHref(p.manageUrl) !== "#" ? p.manageUrl : null;
  const prev =
    p.previousScheduledFor && !Number.isNaN(p.previousScheduledFor.getTime())
      ? `Antes era el ${bookingDayLongAR(p.previousScheduledFor)} a las ${bookingTimeAR(p.previousScheduledFor)}.`
      : null;
  const byClinic = p.by === "clinic";
  const title = byClinic ? `${c.tenant} cambió tu turno` : "Cambiaste tu turno";
  const lead = byClinic ? `${c.tenant} cambió el día y horario de tu turno.` : "Listo, tu turno quedó en el día y horario nuevos.";
  const leadHtml = byClinic ? `${strong(c.tenant)} cambió el día y horario de tu turno.` : escapeHtml(lead);
  const oldLink = manage ? "El link que te mandamos antes ya no sirve: usá el de este mail." : null;
  const cal = calendarLinks(p, c, p.icsUrl, "Actualizá tu calendario:");
  const gcalNote = cal ? "Si lo habías agregado a Google Calendar, borrá el evento anterior." : null; // claim-ok: lib/calendar-links.ts:174
  const contact = byClinic ? contactLine(c) : null;
  const notOk = byClinic ? "Si el horario nuevo no te queda bien, escribile al consultorio." : null;
  return composeClinic({
    clinic: c.clinic,
    subject: byClinic ? `${c.tenant} cambió tu turno: ${c.day}, ${c.time}` : `Cambiaste tu turno en ${c.tenant}: ${c.day}, ${c.time}`,
    preheader: `Tu turno ahora es el ${c.day} a las ${c.time}.`,
    eyebrow: "Turno reprogramado",
    title,
    paragraphs: [lead, ...(prev ? [prev] : []), ...card.text],
    bodyBlocksHtml: [para(leadHtml), ...(prev ? [para(escapeHtml(prev))] : []), card.html],
    ctas: manage ? [{ label: "Ver mi turno", url: manage }] : [],
    afterCta: [...(oldLink ? [oldLink] : []), ...(cal?.text ?? []), ...(gcalNote ? [gcalNote] : []), ...(notOk ? [notOk] : []), ...(contact ? [contact.text] : [])],
    afterCtaHtml: [
      ...(oldLink ? [small(escapeHtml(oldLink))] : []),
      ...(cal ? [cal.html] : []),
      ...(gcalNote ? [small(escapeHtml(gcalNote))] : []),
      ...(notOk ? [small(escapeHtml(notOk))] : []),
      ...(contact ? [small(contact.html)] : []),
    ],
    footer: [`Recibiste este mail porque tenés un turno en ${c.tenant}.`, ...(manage ? [PERSONAL_LINK] : [])],
  });
}

/**
 * Turno cancelado (C-PP-M2 / R5), por el paciente (portal o link de gestión) o por el consultorio. `refund` lo manda
 * el server con el monto EXACTO: `requested` = el reintegro automático por Mercado Pago ya se pidió; `pending` = el
 * automático no salió (cuenta no activa, reintentos agotados) y lo resuelve el consultorio: no se promete plazo.
 */
export function patientBookingCancelledEmail(
  p: PatientBookingMailBase & {
    by: "patient" | "clinic";
    refund: { status: "requested" | "pending"; cents: number } | null;
    bookAgainUrl: string | null;
    /** BC3 (C-AUS4): lo que pierde por «Cancelar igual» (`BOOKING_FEE_COPY.patientPenaltyLines`, allow-list del builder). */
    penaltyLines?: readonly string[] | null;
  },
): RenderedEmail {
  const c = ctx(p);
  const card = bookingCard(c, c.who ? [{ label: "Profesional", text: c.who }] : [], { range: false });
  const byClinic = p.by === "clinic";
  const title = byClinic ? `${c.tenant} canceló tu turno` : "Cancelaste tu turno";
  const lead = byClinic
    ? `${c.tenant} canceló tu turno del ${c.day} a las ${c.time}.`
    : "Ya le avisamos al consultorio y el horario quedó libre.";
  const leadHtml = byClinic ? `${strong(c.tenant)} canceló tu turno del ${escapeHtml(`${c.day} a las ${c.time}`)}.` : escapeHtml(lead);

  const cents = p.refund && Number.isFinite(p.refund.cents) && p.refund.cents > 0 ? p.refund.cents : null;
  let refundText: string[] = [];
  let refundHtml: string | null = null;
  if (p.refund && cents != null) {
    const amount = formatARS(cents);
    if (p.refund.status === "requested") {
      const head = `Te devolvemos ${amount} por Mercado Pago`;
      const body = "Ya pedimos el reintegro, al mismo medio con el que pagaste. Según tu banco, puede tardar unos días hábiles en verse en tu tarjeta o cuenta.";
      refundText = [`${head}.`, body];
      refundHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.pal.soft}" style="margin:0 0 8px;background-color:${c.pal.soft};border-radius:14px;border-collapse:separate;"><tr><td style="padding:16px 20px;font-family:${EMAIL_FONT};"><p style="margin:0 0 6px;font-size:17px;line-height:24px;font-weight:700;color:${EMAIL_COLORS.ink};">${escapeHtml(head)}</p><p style="margin:0;font-size:14px;line-height:22px;color:${EMAIL_COLORS.body};">${escapeHtml(body)}</p></td></tr></table>`;
    } else {
      const t = `El consultorio te va a devolver ${amount}. Si tenés dudas sobre el reintegro, escribile.`;
      refundText = [t];
      refundHtml = para(escapeHtml(t));
    }
  }
  // BC3 (C-AUS4): la pérdida de la cancelación tardía (seña retenida y/o cargo), solo ids y centavos en el origen.
  const penalty = (p.penaltyLines ?? []).filter((l) => typeof l === "string" && l.trim().length > 0);
  const book = p.bookAgainUrl && safeHref(p.bookAgainUrl) !== "#" ? p.bookAgainUrl : null;
  const contact = contactLine(c);
  const notYou = byClinic ? "Si tenés dudas, escribile al consultorio." : "¿No fuiste vos? Escribile al consultorio.";
  return composeClinic({
    clinic: c.clinic,
    subject: byClinic ? `${c.tenant} canceló tu turno del ${c.day}` : `Cancelaste tu turno del ${c.day} en ${c.tenant}`,
    preheader: refundText[0] ?? penalty[0] ?? (byClinic ? `${c.tenant} canceló tu turno del ${c.day}.` : "El horario quedó libre."),
    eyebrow: "Turno cancelado",
    title,
    paragraphs: [lead, ...card.text, ...refundText, ...penalty],
    bodyBlocksHtml: [para(leadHtml), card.html, ...(refundHtml ? [refundHtml] : []), ...penalty.map((l) => para(escapeHtml(l)))],
    ctas: book ? [{ label: "Sacar otro turno", url: book }] : [],
    afterCta: [notYou, ...(contact ? [contact.text] : [])],
    afterCtaHtml: [small(escapeHtml(notYou)), ...(contact ? [small(contact.html)] : [])],
    footer: [`Recibiste este mail porque tenías un turno en ${c.tenant}.`],
  });
}

/**
 * Recordatorios (G2 / D-PP-17): `24h` sale del cron diario (08:00 AR) para los turnos del día siguiente; `same_day`,
 * del disparador horario a la hora que fijó el consultorio (`Tenant.patientDayReminderHour`). El asunto del de 24 h
 * lleva la FECHA y no «mañana»: el cron puede atrasarse y un «mañana» leído al otro día manda al paciente un día tarde.
 */
export function patientBookingReminderEmail(
  p: PatientBookingMailBase & { when: "24h" | "same_day"; manageUrl: string | null },
): RenderedEmail {
  const c = ctx(p);
  const card = bookingCard(c, baseRows(c));
  const manage = p.manageUrl && safeHref(p.manageUrl) !== "#" ? p.manageUrl : null;
  const sameDay = p.when === "same_day";
  const lead = `Te recordamos tu turno en ${c.tenant}.`;
  const leadHtml = `Te recordamos tu turno en ${strong(c.tenant)}.`;
  const cantGo = manage ? "Si no podés ir, avisale al consultorio desde el botón." : "Si no podés ir, avisale al consultorio.";
  const contact = contactLine(c);
  const off = sameDay ? "Si tenés cuenta en el portal de pacientes, podés apagar este aviso en Ajustes." : null;
  return composeClinic({
    clinic: c.clinic,
    subject: sameDay ? `Hoy tenés turno en ${c.tenant} a las ${c.time}` : `Recordatorio: tu turno en ${c.tenant}, ${c.day}, ${c.time}`,
    preheader: sameDay ? `Te esperamos hoy a las ${c.time}.` : `Te esperamos el ${c.day} a las ${c.time}.`,
    eyebrow: "Recordatorio",
    title: sameDay ? `Hoy te esperamos a las ${c.time}` : `Te esperamos el ${c.day}`,
    paragraphs: [lead, ...card.text],
    bodyBlocksHtml: [para(leadHtml), card.html],
    ctas: manage ? [{ label: "Ver mi turno", url: manage }] : [],
    afterCta: [cantGo, ...(contact ? [contact.text] : [])],
    afterCtaHtml: [small(escapeHtml(cantGo)), ...(contact ? [small(contact.html)] : [])],
    footer: [`Recibiste este recordatorio porque tenés un turno en ${c.tenant}.`, ...(off ? [off] : []), ...(manage ? [PERSONAL_LINK] : [])],
  });
}

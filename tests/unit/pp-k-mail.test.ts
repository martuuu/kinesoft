/**
 * [PP-KMAIL] Mails al paciente del portal (plan §33 §5.5 K-MAIL; D-PP-21, PP0-d, R3/R5/R7/R9/R11, E4, C-PP2, C-PP6).
 *
 * Qué se fija y por qué:
 *  - Marca del consultorio (decisión 4 de Martin): logo público si hay (si no, inicial en un cuadro con su paleta) y
 *    su nombre; el crédito «Turnos online con <marca>» va UNA vez, en texto chico, al pie. El mail del código lleva la
 *    marca de la PLATAFORMA (PP0-d: la identidad del paciente es una para todos los consultorios) y sin crédito.
 *  - C-PP2: el código nunca en el asunto ni en la vista previa (se ven en la notificación con la pantalla bloqueada).
 *  - C-PP6: sin PHI. El armado recibe un DTO por allow-list; acá se le pasan campos trampa (diagnóstico, notas, plan,
 *    DNI, servicio) por un cast, como haría un caller que le pasa la fila entera, y no tienen que aparecer.
 *  - Links: todo lo nuestro sale del host canónico (`NEXT_PUBLIC_APP_URL`, que el caller pasa como `appUrl`); un link
 *    de otro host se descarta. Afuera solo Google Calendar, Google Maps, `wa.me` y `tel:`.
 *  - Plata con `formatARS` y el monto EXACTO del reintegro que manda el server (R5); fechas en hora AR (correr con
 *    TZ=UTC: un turno de las 23:30 AR ya es el día siguiente en UTC).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND_NAME } from "@/lib/brand";
import { ALL_PALETTES } from "@/lib/brand-palettes";
import { formatARS } from "@/lib/format";
import {
  CLINIC_MAIL_CREDIT,
  EMAIL_PALETTES,
  composeClinic,
  emailPaletteFor,
  portalCodeEmail,
} from "@/lib/email/templates";
import {
  patientBookingCancelledEmail,
  patientBookingConfirmedEmail,
} from "@/lib/email/templates-bookings";
import {
  PATIENT_MAIL_KINDS,
  buildPatientBookingMail,
  buildPortalCodeMail,
  canonicalUrl,
  type PatientBookingMailDto,
  type PatientBookingMailEvent,
  type PatientMail,
} from "@/lib/booking-patient-notify-internal";
import { signBookingIcsToken, signBookingManageToken } from "@/lib/booking-manage-token";
import { findClaims } from "./public-claims.test";

const APP = "https://app.consultorio.test";
// jue 12/11/2026 10:30 AR = 13:30 UTC.
const AT = new Date("2026-11-12T13:30:00.000Z");

const DTO: PatientBookingMailDto = {
  tenantId: "t_1",
  bookingId: "b_1",
  to: "lucia@example.com",
  patientFirstName: "Lucía",
  clinic: {
    name: "Kinesio Palermo",
    logoUrl: `${APP}/kinesio-palermo/logo?v=1700000000000`,
    palette: "mint",
    whatsappE164: "+5491145678901",
    phone: "011 4567-8901",
    replyTo: "hola@kinesiopalermo.com.ar",
  },
  practitionerName: "Lic. Carolina Ríos",
  scheduledFor: AT,
  durationMin: 45,
  location: { name: "Sede Gorriti", address: "Gorriti 4870, Palermo, CABA" },
};

/** Lo que un caller descuidado podría pasarle (la fila entera): nada de esto puede salir en el mail. */
const TRAPS = {
  diagnosis: "TRAMPA_LUMBALGIA",
  notes: "TRAMPA_NOTA_CLINICA",
  serviceName: "TRAMPA_REHABILITACION_RODILLA",
  programName: "TRAMPA_PLAN_LCA",
  dni: "30111222",
  insurer: "TRAMPA_OSDE",
  patientLastName: "TRAMPA_APELLIDO",
  documentTitle: "TRAMPA_DOCUMENTO",
};
const DTO_WITH_TRAPS = { ...DTO, ...TRAPS, clinic: { ...DTO.clinic, notes: "TRAMPA_NOTA_CONSULTORIO" } } as unknown as PatientBookingMailDto;

const MANAGE = `${APP}/booking/b_1/gestionar?t=tok.abc`;
// PP-W1-FIX (M5): el `.ics` lleva su propio token de solo lectura, firmado de verdad (el armado lo verifica).
const ICS_TOKEN = signBookingIcsToken({
  bookingId: "b_1",
  patientId: "p_1",
  tenantId: "t_1",
  scheduledFor: AT,
  now: new Date("2026-11-10T12:00:00.000Z"),
});
const ICS = `${APP}/booking/b_1/ics?t=${ICS_TOKEN}`;

const EVENTS: Record<string, PatientBookingMailEvent> = {
  confirmed: {
    type: "confirmed",
    manageUrl: MANAGE,
    icsToken: ICS_TOKEN,
    signupUrl: `${APP}/portal`,
    deposit: { paidCents: 600_000, remainingCents: 650_000 },
    windows: { rescheduleMinMinutes: 720, cancelMinMinutes: 1440, refundOnCancel: true },
  },
  rescheduled: {
    type: "rescheduled",
    by: "patient",
    previousScheduledFor: new Date("2026-11-10T13:30:00.000Z"),
    manageUrl: `${APP}/booking/b_1/gestionar?t=tok.new`,
    icsToken: ICS_TOKEN,
  },
  cancelledRefund: { type: "cancelled", by: "patient", refund: { status: "requested", cents: 600_000 }, bookAgainUrl: `${APP}/turnos/kinesio-palermo` },
  cancelledPending: { type: "cancelled", by: "patient", refund: { status: "pending", cents: 600_000 }, bookAgainUrl: null },
  cancelledByClinic: { type: "cancelled", by: "clinic", refund: null, bookAgainUrl: `${APP}/turnos/kinesio-palermo` },
  reminder24h: { type: "reminder_24h", manageUrl: MANAGE },
  sameDay: { type: "same_day", manageUrl: null },
};

function build(evt: PatientBookingMailEvent, dto: PatientBookingMailDto = DTO): PatientMail {
  const m = buildPatientBookingMail(dto, evt, { appUrl: APP });
  if (!m) throw new Error("sin mail");
  return m;
}

function allMails(dto: PatientBookingMailDto = DTO): Array<[string, PatientMail]> {
  const code = buildPortalCodeMail({ to: "lucia@example.com", code: "482913" });
  if (!code) throw new Error("sin mail de código");
  return [...Object.entries(EVENTS).map(([k, e]) => [k, build(e, dto)] as [string, PatientMail]), ["code", code]];
}

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("[PP-KMAIL] mails al paciente con la marca del consultorio", () => {
  it("[PP-KMAIL1] confirmación con logo: <img> del host canónico + nombre; sin logo: inicial con la paleta", () => {
    const withLogo = build(EVENTS.confirmed);
    expect(withLogo.html).toContain(`<img src="${DTO.clinic.logoUrl}"`);
    expect(withLogo.html).toContain('alt="Kinesio Palermo"');
    expect(withLogo.html).toContain("Kinesio Palermo");
    const noLogo = build(EVENTS.confirmed, { ...DTO, clinic: { ...DTO.clinic, logoUrl: null } });
    expect(noLogo.html).not.toContain("<img");
    // Inicial «K» en el cuadro, con el verde 700 de la paleta mint (`app/globals.css`).
    expect(noLogo.html).toMatch(/background-color:#166e48;[^>]*>K</);
    // La paleta del consultorio pinta el botón; sin paleta, el celeste de siempre.
    expect(withLogo.html).toContain("#166e48");
    const sky = build(EVENTS.confirmed, { ...DTO, clinic: { ...DTO.clinic, palette: null } });
    expect(sky.html).not.toContain("#166e48");
    expect(sky.html).toContain("#1f4fbe");
  });

  it("[PP-KMAIL2] confirmación: gestionar, Google Calendar, .ics, «Guardá este link», WhatsApp y teléfono", () => {
    const m = build(EVENTS.confirmed);
    const links = hrefs(m.html);
    expect(links).toContain(MANAGE);
    expect(links).toContain(ICS);
    expect(links.some((h) => h.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE"))).toBe(true);
    expect(links).toContain("https://wa.me/5491145678901");
    expect(links).toContain("tel:01145678901");
    expect(m.html).toContain("Cambiar o cancelar mi turno");
    expect(m.html).toContain("Guardá este mail");
    expect(m.text).toContain("Guardá este mail");
    // Título del evento de calendario sin PHI (C-CAL): «Turno en <Consultorio>».
    const gcal = links.find((h) => h.startsWith("https://calendar.google.com/"))!;
    expect(decodeURIComponent(gcal)).toContain("text=Turno en Kinesio Palermo");
    expect(decodeURIComponent(gcal)).toContain("details=Con Lic. Carolina Ríos");
    expect(decodeURIComponent(gcal)).toContain("dates=20261112T133000Z/20261112T141500Z");
    // Fecha y horario en hora AR, seña con formatARS.
    expect(m.subject).toBe("Tu turno en Kinesio Palermo: jueves 12 de noviembre, 10:30");
    expect(m.html).toContain("10:30 a 11:15");
    expect(m.html).toContain(formatARS(600_000));
    expect(m.html).toContain(formatARS(650_000));
    expect(m.html).toContain("Lic. Carolina Ríos");
    expect(m.html).toContain("Gorriti 4870, Palermo, CABA");
    // Plazos (R10/D-PP-22) y la CTA de cuenta.
    expect(m.text).toContain("hasta 12 h antes");
    expect(m.text).toContain("hasta 24 h antes");
    expect(m.html).toContain("Crear mi cuenta");
    // Sobre del envío.
    expect(m).toMatchObject({
      kind: "booking_confirmed_patient",
      to: "lucia@example.com",
      tenantId: "t_1",
      entity: "Booking",
      entityId: "b_1",
      fromName: "Kinesio Palermo",
      replyTo: "hola@kinesiopalermo.com.ar",
    });
  });

  it("[PP-KMAIL3] plazos apagados: «escribile al consultorio» con WhatsApp; sin manage → sin botón de gestión", () => {
    const m = build({
      ...(EVENTS.confirmed as Extract<PatientBookingMailEvent, { type: "confirmed" }>),
      manageUrl: null,
      windows: { rescheduleMinMinutes: null, cancelMinMinutes: null, refundOnCancel: false },
    });
    expect(m.text).toContain("escribile al consultorio");
    expect(m.html).not.toContain("Cambiar o cancelar mi turno");
    expect(hrefs(m.html)).toContain("https://wa.me/5491145678901");
  });

  it("[PP-KMAIL17] plazo 0 = «hasta el horario del turno» (nunca «hasta 0 min antes»)", () => {
    const m = build({
      ...(EVENTS.confirmed as Extract<PatientBookingMailEvent, { type: "confirmed" }>),
      windows: { rescheduleMinMinutes: 0, cancelMinMinutes: 90, refundOnCancel: false },
    });
    expect(m.text).toContain("Podés cambiar el día y horario hasta el horario del turno y cancelar hasta 1 h 30 min antes.");
    expect(m.text).not.toContain("hasta 0 min");
    expect(m.text).not.toContain("te devolvemos la seña");
  });

  it("[PP-KMAIL4] reprogramado: horario nuevo, el anterior y el link viejo deja de servir (R3)", () => {
    const m = build(EVENTS.rescheduled);
    expect(m.kind).toBe("booking_rescheduled_patient");
    expect(m.subject).toContain("jueves 12 de noviembre, 10:30");
    expect(m.text).toContain("martes 10 de noviembre");
    expect(m.text).toContain("El link que te mandamos antes ya no sirve");
    expect(hrefs(m.html)).toContain(`${APP}/booking/b_1/gestionar?t=tok.new`);
    const byClinic = build({ ...(EVENTS.rescheduled as Extract<PatientBookingMailEvent, { type: "rescheduled" }>), by: "clinic" });
    expect(byClinic.subject).toContain("Kinesio Palermo cambió tu turno");
  });

  it("[PP-KMAIL5] cancelado: monto exacto del reintegro (R5), variante sin reintegro automático y por el consultorio", () => {
    const refund = build(EVENTS.cancelledRefund);
    expect(refund.kind).toBe("booking_cancelled_patient");
    expect(refund.subject).toBe("Cancelaste tu turno del jueves 12 de noviembre en Kinesio Palermo");
    expect(refund.html).toContain(`Te devolvemos ${formatARS(600_000)} por Mercado Pago`);
    expect(refund.text).toContain("reintegro");
    const pending = build(EVENTS.cancelledPending);
    expect(pending.text).toContain(`El consultorio te va a devolver ${formatARS(600_000)}`);
    expect(pending.text).not.toContain("Te devolvemos");
    const clinic = build(EVENTS.cancelledByClinic);
    expect(clinic.subject).toBe("Kinesio Palermo canceló tu turno del jueves 12 de noviembre");
    expect(clinic.html).toContain("Sacar otro turno");
    for (const [, x] of allMails()) expect(`${x.subject}${x.html}${x.text}`).not.toMatch(/reembols/i);
  });

  it("[PP-KMAIL6] recordatorios: 24 h y el del mismo día (G2)", () => {
    const r = build(EVENTS.reminder24h);
    expect(r.kind).toBe("booking_reminder_patient");
    expect(r.subject).toBe("Recordatorio: tu turno en Kinesio Palermo, jueves 12 de noviembre, 10:30");
    expect(hrefs(r.html)).toContain(MANAGE);
    const d = build(EVENTS.sameDay);
    expect(d.kind).toBe("booking_day_reminder_patient");
    expect(d.subject).toBe("Hoy tenés turno en Kinesio Palermo a las 10:30");
  });

  it("[PP-KMAIL7] hora AR aunque el host corra en UTC: 23:30 AR del jueves no es «viernes 02:30»", () => {
    const late = new Date("2026-11-13T02:30:00.000Z");
    const m = build(EVENTS.sameDay, { ...DTO, scheduledFor: late });
    expect(m.subject).toBe("Hoy tenés turno en Kinesio Palermo a las 23:30");
    const c = build(EVENTS.confirmed, { ...DTO, scheduledFor: late });
    expect(c.subject).toBe("Tu turno en Kinesio Palermo: jueves 12 de noviembre, 23:30");
  });

  it("[PP-KMAIL8] código del portal: sin dígitos en el asunto ni en la vista previa, marca de la plataforma, sin links", () => {
    const m = buildPortalCodeMail({ to: "lucia@example.com", code: "482913", challengeId: "ch_1" })!;
    expect(m.kind).toBe("portal_code");
    expect(m.subject).not.toMatch(/\d/);
    expect(m.text).toContain("482913");
    expect(m.html).toContain("482913");
    // La vista previa (primer div oculto) no lleva el código.
    const pre = m.html.match(/<div style="display:none;[^"]*">([^<]*)<\/div>/)?.[1] ?? "";
    expect(pre).not.toMatch(/\d{3}/);
    expect(hrefs(m.html)).toEqual([]);
    expect(m.html).toContain(BRAND_NAME.split(" ")[0]);
    expect(m.html).not.toContain(CLINIC_MAIL_CREDIT);
    expect(m).toMatchObject({ tenantId: null, entity: "PortalOtpChallenge", entityId: "ch_1", fromName: null });
    // Un código que no son 6 números no sale (nunca un mail con «undefined» o con basura).
    expect(buildPortalCodeMail({ to: "lucia@example.com", code: "12a" })).toBeNull();
    // Directo al template: el asunto nunca tiene dígitos.
    expect(portalCodeEmail({ code: "000000", minutes: 10 }).subject).not.toMatch(/\d/);
  });

  it("[PP-KMAIL9] sin PHI (C-PP6): ni campos trampa ni palabras clínicas en asunto, html o texto", () => {
    const FORBIDDEN = /diagn[oó]stic|motivo de consulta|evoluci[oó]n|historia cl[ií]nica|\bnotas?\b|\bplan(es)?\b|tratamiento|documento|\bDNI\b|obra social|cobertura|ficha/i;
    for (const [k, m] of allMails(DTO_WITH_TRAPS)) {
      const all = `${m.subject}\n${m.html}\n${m.text}`;
      for (const t of [...Object.values(TRAPS), "TRAMPA_NOTA_CONSULTORIO"]) expect(all, `${k}: ${t}`).not.toContain(t);
      expect(all, k).not.toMatch(FORBIDDEN);
      // El email del paciente no va en el cuerpo (es el destinatario, no un dato del mail).
      expect(all, k).not.toContain("lucia@example.com");
    }
  });

  it("[PP-KMAIL10] crédito una sola vez y al pie, solo en los del consultorio", () => {
    for (const [k, m] of allMails()) {
      if (k === "code") continue;
      expect(count(m.html, CLINIC_MAIL_CREDIT), k).toBe(1);
      expect(count(m.html, BRAND_NAME), k).toBe(1);
      // Después del último contenido: nada visible lo sigue salvo el cierre de las tablas.
      const tail = m.html.slice(m.html.indexOf(CLINIC_MAIL_CREDIT) + CLINIC_MAIL_CREDIT.length);
      expect(tail.replace(/<[^>]+>/g, "").trim(), k).toBe("");
      const lines = m.text.trimEnd().split("\n");
      expect(lines[lines.length - 1], k).toBe(CLINIC_MAIL_CREDIT);
      expect(count(m.text, BRAND_NAME), k).toBe(1);
      // Encabezado = el consultorio (primera línea del texto), no la plataforma.
      expect(lines[0], k).toBe("Kinesio Palermo");
    }
  });

  it("[PP-KMAIL11] links: lo nuestro solo del host canónico; un link de otro host se descarta", () => {
    const ALLOWED_OUT = [/^https:\/\/calendar\.google\.com\//, /^https:\/\/www\.google\.com\/maps\//, /^https:\/\/wa\.me\/\d+$/, /^tel:\+?\d+$/];
    for (const [k, m] of allMails()) {
      for (const h of hrefs(m.html)) {
        const ok = h.startsWith(`${APP}/`) || ALLOWED_OUT.some((re) => re.test(h));
        expect(ok, `${k}: ${h}`).toBe(true);
      }
      for (const u of m.text.match(/https?:\/\/\S+/g) ?? []) {
        const ok = u.startsWith(`${APP}/`) || ALLOWED_OUT.some((re) => re.test(u));
        expect(ok, `${k} (texto): ${u}`).toBe(true);
      }
    }
    const evil = build(
      { ...(EVENTS.confirmed as Extract<PatientBookingMailEvent, { type: "confirmed" }>), manageUrl: "https://evil.test/booking/b_1/gestionar?t=x", icsToken: "javascript:alert(1)", signupUrl: "http://app.consultorio.test.evil.test/portal" },
      { ...DTO, clinic: { ...DTO.clinic, logoUrl: "https://evil.test/logo.png" } },
    );
    const all = `${evil.html}\n${evil.text}`;
    expect(all).not.toContain("evil.test");
    expect(all).not.toContain("javascript:");
    expect(evil.html).not.toContain("<img");
  });

  it("[PP-KMAIL12] escape: nombre del consultorio con HTML y saltos no inyecta links ni cabeceras", () => {
    const m = build(EVENTS.confirmed, { ...DTO, clinic: { ...DTO.clinic, name: 'Kine <a href="https://x.test">Hacé clic</a>\nBcc: a@b.c' } });
    expect(m.html).not.toContain('<a href="https://x.test"');
    expect(m.subject).not.toMatch(/[\r\n<>]/);
    expect(m.fromName).not.toMatch(/[\r\n]/);
  });

  it("[PP-KMAIL13] sin destinatario válido no hay mail; los kinds son los del handoff a `EmailKind`", () => {
    expect(buildPatientBookingMail({ ...DTO, to: null }, EVENTS.confirmed, { appUrl: APP })).toBeNull();
    expect(buildPatientBookingMail({ ...DTO, to: "no-es-un-mail" }, EVENTS.confirmed, { appUrl: APP })).toBeNull();
    expect(buildPortalCodeMail({ to: "", code: "123456" })).toBeNull();
    expect([...PATIENT_MAIL_KINDS].sort()).toEqual(
      [
        "booking_cancelled_patient",
        "booking_confirmed_patient",
        "booking_day_reminder_patient",
        "booking_reminder_patient",
        "booking_rescheduled_patient",
        "portal_code",
      ].sort(),
    );
  });

  it("[PP-KMAIL14] paletas del mail = las de `app/globals.css` (los clientes de mail no leen variables CSS)", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    const tok = (block: string, name: string) => block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
    const root = css.slice(css.indexOf(":root"), css.indexOf("}", css.indexOf(":root")));
    for (const p of ALL_PALETTES) {
      const block = p === "sky" ? root : css.slice(css.indexOf(`[data-palette="${p}"]`), css.indexOf("}", css.indexOf(`[data-palette="${p}"]`)));
      const e = EMAIL_PALETTES[p];
      expect(e.brand, `${p} 700`).toBe(tok(block, "sky-700"));
      expect(e.brandSoft, `${p} 500`).toBe(tok(block, "sky-500"));
      expect(e.line, `${p} 200`).toBe(tok(block, "sky-200"));
      expect(e.soft, `${p} 50`).toBe(tok(block, "sky-50"));
    }
    expect(emailPaletteFor("desconocida")).toEqual(EMAIL_PALETTES.sky);
    expect(emailPaletteFor(null)).toEqual(EMAIL_PALETTES.sky);
  });

  it("[PP-KMAIL15] templates directos: con y sin logo, y `composeClinic` sin crédito si se pide", () => {
    const base = {
      clinic: { name: "Kinesio Palermo", logoUrl: null, palette: "tmp" },
      practitionerName: null,
      scheduledFor: AT,
      durationMin: 45,
      locationName: null,
      locationAddress: null,
      patientFirstName: null,
    };
    const c = patientBookingConfirmedEmail({ ...base, manageUrl: null, icsUrl: null, signupUrl: null, deposit: null, windows: null });
    expect(c.html).toContain("#1f5a80"); // 700 de la paleta de marca TMP
    expect(c.html).toContain("¡Listo! Te esperamos");
    const x = patientBookingCancelledEmail({ ...base, by: "clinic", refund: null, bookAgainUrl: null });
    expect(x.text).toContain("Kinesio Palermo canceló tu turno");
    const noCredit = composeClinic({
      clinic: base.clinic,
      subject: "s",
      preheader: "p",
      eyebrow: null,
      title: "t",
      paragraphs: ["a"],
      bodyBlocksHtml: ["<p>a</p>"],
      ctas: [],
      footer: [],
      credit: false,
    });
    expect(noCredit.html).not.toContain(CLINIC_MAIL_CREDIT);
  });

  it("[PP-KMAIL16] public-claims: lo nuevo nombra WhatsApp y Google Calendar solo con `// claim-ok:`", () => {
    const files = ["lib/email/templates.ts", "lib/email/templates-bookings.ts", "lib/booking-patient-notify-internal.ts"];
    // Los identificadores (`whatsAppHref`, `whatsappE164`) no son copy: se tapan antes del guard, que mira texto.
    const copyOnly = (src: string) => src.replace(/\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g, "id");
    const hits = files.flatMap((f) => findClaims(f, copyOnly(readFileSync(join(process.cwd(), f), "utf8"))));
    expect(hits, hits.join("\n")).toEqual([]);
    // Sin falso verde: los templates nuevos SÍ dicen WhatsApp y Google Calendar (con su evidencia).
    const src = readFileSync(join(process.cwd(), "lib/email/templates-bookings.ts"), "utf8");
    expect(src).toMatch(/WhatsApp.*claim-ok|claim-ok[^\n]*\n[^\n]*WhatsApp/);
    expect(src).toMatch(/Google Calendar/);
  });
});

/**
 * PP-W1-FIX (revisor de W1, M5 y B2; `pp-hallazgos.md` fila 54).
 *  - M5: el `.ics` del mail llevaba el token de GESTIÓN. Ahora el evento trae `icsToken` (el de solo lectura,
 *    `signBookingIcsToken`) y el armado arma el link él mismo y verifica que sea un token `.ics` de ESTE turno: si el
 *    caller le pasa el de gestión (o el de otro turno), el mail sale sin `.ics` en vez de regalar la gestión.
 *  - B2: `canonicalUrl` devolvía el string CRUDO aunque validara el `URL` parseado. `https://<host>\@evil.com/x` para
 *    WHATWG es `<host>/@evil.com/x` (pasa), pero un cliente de mail con otro parser lo lee como usuario `<host>\` en
 *    `evil.com`. Ahora devuelve `u.href` (lo que se validó es lo que sale).
 */
describe("[PP-W1-FIX] .ics del mail con token de solo lectura (M5) y URL canónica normalizada (B2)", () => {
  const IDS = { bookingId: "b_1", patientId: "p_1", tenantId: "t_1", scheduledFor: AT, now: new Date("2026-11-10T12:00:00.000Z") };

  it("[PP-W1F8] M5: el .ics sale con el token de solo lectura; el de gestión o el de otro turno → sin .ics", () => {
    const signIcs = signBookingIcsToken;
    const icsTok = signIcs(IDS);
    const manageTok = signBookingManageToken(IDS);
    const manageUrl = `${APP}/booking/b_1/gestionar?t=${manageTok}`;
    const confirmed = (icsToken: string | null) =>
      ({ type: "confirmed", manageUrl, icsToken, signupUrl: null, deposit: null, windows: null }) as unknown as PatientBookingMailEvent;
    const rescheduled = (icsToken: string | null) =>
      ({ type: "rescheduled", by: "patient", previousScheduledFor: null, manageUrl, icsToken }) as unknown as PatientBookingMailEvent;
    const icsLinks = (m: PatientMail) => [...hrefs(m.html), ...(m.text.match(/https?:\/\/\S+/g) ?? [])].filter((h) => h.includes("/ics"));

    for (const ev of [confirmed, rescheduled]) {
      const ok = build(ev(icsTok));
      expect(icsLinks(ok)).toContain(`${APP}/booking/b_1/ics?t=${icsTok}`);
      // El token de gestión nunca va en el .ics (sí en «Cambiar o cancelar mi turno», que es su lugar).
      expect(icsLinks(ok).some((h) => h.includes(manageTok))).toBe(false);
      // El caller se equivoca de token: el mail sale sin .ics.
      expect(icsLinks(build(ev(manageTok)))).toEqual([]);
      const other = signIcs({ ...IDS, bookingId: "b_2" });
      expect(icsLinks(build(ev(other)))).toEqual([]);
      expect(icsLinks(build(ev("no.es-un-token")))).toEqual([]);
      expect(icsLinks(build(ev(null)))).toEqual([]);
      // Una URL armada a mano (el campo viejo) se ignora: el link sale solo del token.
      const legacy = { ...(ev(null) as object), icsUrl: `${APP}/booking/b_1/ics?t=${manageTok}` } as unknown as PatientBookingMailEvent;
      expect(icsLinks(build(legacy))).toEqual([]);
    }
  });

  it("[PP-W1F9] B2: canonicalUrl devuelve la URL normalizada (`<host>\\@evil.com` no sale crudo)", () => {
    const sneaky = `${APP}\\@evil.com/x`;
    expect(canonicalUrl(sneaky, APP)).toBe(`${APP}/@evil.com/x`);
    expect(canonicalUrl(`  ${APP}/booking/b_1/gestionar?t=a b  `, APP)).toBe(`${APP}/booking/b_1/gestionar?t=a%20b`);
    expect(canonicalUrl("https://evil.com\\@app.consultorio.test/x", APP)).toBeNull();
    const m = build({ ...(EVENTS.confirmed as Extract<PatientBookingMailEvent, { type: "confirmed" }>), manageUrl: sneaky });
    expect(`${m.html}\n${m.text}`).not.toContain("\\@evil");
    expect(hrefs(m.html)).toContain(`${APP}/@evil.com/x`);
  });
});

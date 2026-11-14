import "server-only";
import type { EmailKind, RenderedEmail } from "@/lib/email/types";
import { bookingIcsLinkPath, isBookingIcsTokenFor } from "@/lib/booking-manage-token";
import { plain, portalCodeEmail, type EmailClinicBrand } from "@/lib/email/templates";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import {
  patientBookingCancelledEmail,
  patientBookingConfirmedEmail,
  patientBookingReminderEmail,
  patientBookingRescheduledEmail,
  type PatientBookingMailBase,
} from "@/lib/email/templates-bookings";

/**
 * [PP · K-MAIL] Armado de los mails AL PACIENTE (plan §33 §5.5; D-PP-21, PP0-d, R3/R5/R7/R9/R11, E4, C-PP2, C-PP6).
 *
 * Qué hace: dado un DTO del turno y un evento, devuelve el mail listo para `sendEmail` (destinatario, asunto, html,
 * texto y el sobre para EmailLog). Sin base ni red. Lo único que lee del entorno es la clave HMAC, para comprobar que
 * el token del `.ics` es el de solo lectura de ESTE turno (`isBookingIcsTokenFor`, PP-W1-FIX M5). `server-only`: es
 * del server (arma links con tokens) y nunca entra a un bundle del cliente.
 *
 * Qué NO hace (es de W2): leer el turno, decidir si corresponde mandar (preferencias, `patientDayReminderSentAt`, …),
 * firmar los tokens (`lib/booking-manage-token.ts`) ni armar las rutas (`lib/portal-paths.ts`; salvo la del `.ics`, ver
 * abajo), y mandar
 * (`sendEmail` + push). Las firmas y el handoff para CLAIM-TRN, CXL, RSC y PUSH están en `wip-20/pp-handoffs.md`
 * («PP-K-MAIL (W1) → W2»).
 *
 * Contratos que se cumplen ACÁ y no en cada caller:
 *  - **C-PP6 · allow-list.** El DTO se copia campo por campo a la firma del template: si un caller le pasa la fila
 *    entera (con diagnóstico, notas, servicio, DNI), nada de eso llega al mail. Lo fija [PP-KMAIL9] con campos trampa.
 *  - **Host canónico.** Todo link nuestro (gestión, `.ics`, cuenta, «Sacar otro turno», logo) tiene que ser del origen
 *    de `appUrl` (= `NEXT_PUBLIC_APP_URL`, que pasa el caller); uno de otro host o con otro esquema se DESCARTA (el
 *    mail sale sin ese botón) en vez de mandarlo. Un token de gestión en un link a otro dominio sería un acceso
 *    regalado. Lo fija [PP-KMAIL11]. Lo que sale es la URL NORMALIZADA (`URL#href`), no el texto que llegó ([PP-W1F9]).
 *  - **`.ics` de solo lectura (M5).** El evento trae el TOKEN (`icsToken`, de `signBookingIcsToken`), no la URL, y el
 *    link lo arma este módulo después de comprobar que es un token `.ics` de este turno. Con el de gestión (el error
 *    fácil: es el que el caller tiene a mano) el mail sale sin `.ics`: un calendario o el visor del mail guardan esa
 *    URL, y con el token de gestión se cancela o se reprograma el turno ([PP-W1F8]).
 *  - **Destinatario.** Sin email con forma de email no hay mail (`null`): mejor nada que un rebote que ensucie la
 *    reputación del dominio.
 *  - **Sin logs.** Este módulo no loguea: el email, el código y los tokens no salen de acá más que en el mail.
 */

/**
 * Kinds nuevos de EmailLog (H-KMAIL-1, ya aplicado en `lib/email/types.ts` → `EmailKind`). El `satisfies` ata las dos
 * listas: un kind que se sume acá sin sumarlo a `EmailKind` rompe `tsc` en vez de fallar en `sendEmail` en runtime.
 */
export const PATIENT_MAIL_KINDS = [
  "booking_confirmed_patient",
  "booking_rescheduled_patient",
  "booking_cancelled_patient",
  "booking_reminder_patient",
  "booking_day_reminder_patient",
  "portal_code",
] as const satisfies readonly EmailKind[];
export type PatientMailKind = (typeof PATIENT_MAIL_KINDS)[number];

/**
 * El mail armado = `SendEmailInput` (de `lib/email/types.ts`) con `kind` de esta lista. Se pasa tal cual a `sendEmail`.
 */
export type PatientMail = RenderedEmail & {
  kind: PatientMailKind;
  to: string;
  tenantId: string | null;
  entity: "Booking" | "PortalOtpChallenge" | null;
  entityId: string | null;
  /** «Kinesio Palermo» → «Kinesio Palermo vía <marca> <EMAIL_FROM>»; `null` en el del código (es de la plataforma). */
  fromName: string | null;
  /** Email público del consultorio para «Responder» (si lo cargó); `null` = el `EMAIL_REPLY_TO` de siempre. */
  replyTo: string | null;
};

/**
 * Lo que W2 lee del turno para cualquiera de los mails (allow-list de C-PP6; nada más entra al mail).
 *  - `to`: `Patient.email` (invitado del turnero) o el de la cuenta del portal; `null` = no se manda.
 *  - `patientFirstName`: solo el saludo; se usa la primera palabra.
 *  - `clinic.logoUrl`: ABSOLUTA, `/<slug>/logo?v=<logoUpdatedAt>` del host canónico, y solo si la route lo sirve
 *    (D-PP-15: consultorio activo con logo); si no, `null` (va la inicial con la paleta).
 *  - `clinic.palette`: `Tenant.palette`. `clinic.whatsappE164` / `clinic.phone`: los públicos del consultorio (los de la
 *    sede, `Tenant.siteWhatsapp` / `sitePhone` o los que use W2), E4. `clinic.replyTo`: su email público, opcional.
 *  - `practitionerName`: nombre PÚBLICO del profesional (el del turnero), nunca el del usuario.
 *  - `location`: la sede del turno (nombre y dirección); `null` = consultorio sin sedes.
 */
export type PatientBookingMailDto = {
  tenantId: string;
  bookingId: string;
  to: string | null;
  patientFirstName: string | null;
  clinic: {
    name: string;
    logoUrl: string | null;
    palette: string | null;
    whatsappE164: string | null;
    phone: string | null;
    replyTo?: string | null;
  };
  practitionerName: string | null;
  scheduledFor: Date;
  durationMin: number;
  location: { name: string | null; address: string | null } | null;
};

/**
 * Qué pasó. Las URLs son ABSOLUTAS (las arma W2 con `lib/portal-paths.ts`); se validan contra `appUrl`.
 *  - `confirmed`: `manageUrl` = `/booking/<id>/gestionar?t=<token C-PP4>`; `icsToken` = `signBookingIcsToken(...)`
 *    (OTRO token, de solo lectura, M5; el link lo arma este módulo); `signupUrl` = entrada del portal, SOLO si el
 *    paciente no tiene cuenta: `portalClaimEntry(<token de reclamo del mail>)` si lo hay (M4), si no `portalSignIn`;
 *    `deposit` = seña pagada y
 *    lo que falta (centavos, del server); `windows` = `Tenant.portal{Reschedule,Cancel}MinMinutes` (NULL = apagado) y
 *    `refundOnCancel` = cancelar a tiempo reintegra (C-PP-M2). Turno de tratamiento: `cancelMinMinutes: null`
 *    (decisión 7: no se cancela, se avisa).
 *  - `rescheduled`: `manageUrl`/`icsToken` firmados sobre el `scheduledFor` NUEVO (R3: los viejos murieron con el
 *    horario viejo).
 *  - `cancelled`: `refund` con el monto EXACTO que calculó el server (R5): `requested` = reintegro automático pedido;
 *    `pending` = lo resuelve el consultorio (cuenta no activa o reintentos agotados). `bookAgainUrl` = turnero.
 *  - `reminder_24h` / `same_day`: G2.
 */
export type PatientBookingMailEvent =
  | {
      type: "confirmed";
      manageUrl: string | null;
      icsToken: string | null;
      signupUrl: string | null;
      deposit: { paidCents: number; remainingCents: number | null } | null;
      windows: { rescheduleMinMinutes: number | null; cancelMinMinutes: number | null; refundOnCancel: boolean } | null;
      /**
       * BC3 (C-AUS10, AUS-P): el aviso de la política DEL PROFESIONAL del turno (plazo, seña y multa), tal cual lo arma
       * `bookingPolicyNotice(effective)` (copy único en `lib/booking-policy-logic.ts`). Opcional: sin él el mail dice lo de
       * siempre con `windows`. Pasa por allow-list (`patientMailPolicyLines`).
       */
      notice?: { lines: readonly string[] } | null;
    }
  | {
      type: "rescheduled";
      by: "patient" | "clinic";
      previousScheduledFor: Date | null;
      manageUrl: string | null;
      icsToken: string | null;
    }
  | {
      type: "cancelled";
      by: "patient" | "clinic";
      refund: { status: "requested" | "pending"; cents: number } | null;
      bookAgainUrl: string | null;
      /**
       * BC3 (C-AUS4, AUS-P): el paciente canceló TARDE con «Cancelar igual»: lo que pierde y el cargo, armados en el server
       * (`{ forfeitCents, feeOwedCents }` de la pérdida). Las líneas salen de `BOOKING_FEE_COPY.patientPenaltyLines`.
       */
      penalty?: { forfeitCents: number; feeOwedCents: number } | null;
    }
  | { type: "reminder_24h"; manageUrl: string | null }
  | { type: "same_day"; manageUrl: string | null };

const EMAIL_SHAPE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

function validEmail(s: string | null | undefined): string | null {
  const v = (s ?? "").trim();
  return v.length <= 254 && EMAIL_SHAPE.test(v) ? v : null;
}

/**
 * La URL si es http(s) y del MISMO origen que `appUrl`; si no, `null`. Compara `URL.origin` (esquema + host + puerto),
 * no un prefijo de texto: `https://app.x.com.evil.test` empieza igual que `https://app.x.com` y no es el mismo host.
 *
 * Devuelve `u.href` y no el string que llegó (B2 del revisor de W1): lo validado tiene que ser lo que sale. Con el
 * crudo, `https://<host>\@evil.com/x` pasaba (WHATWG lee la `\` como `/`: host = el nuestro) pero un cliente de mail
 * con otro parser lo abre como usuario `<host>\` en `evil.com`. `href` lo deja como `https://<host>/@evil.com/x`.
 */
export function canonicalUrl(url: string | null | undefined, appUrl: string): string | null {
  const v = (url ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    const base = new URL(appUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin === base.origin ? u.href : null;
  } catch {
    return null;
  }
}

/** Tope de líneas del aviso (C-AUS10 arma ≤ 4) y de largo de cada una: lo que pase de ahí no es el copy de la política. */
const POLICY_LINES_MAX = 6;
const POLICY_LINE_MAX_CHARS = 240;

/**
 * BC3 (C-AUS10): las líneas del aviso de la política que entran al mail, por allow-list: strings recortados, sin vacíos,
 * a lo sumo 6 de ≤ 240. `null` = no hay nada que pintar (el template dice lo de siempre con `windows`). El aviso lo arma
 * `bookingPolicyNotice` con la configuración (sin servicio, profesional ni diagnóstico); acá solo se acota.
 */
export function patientMailPolicyLines(notice: { lines: readonly unknown[] } | null | undefined): string[] | null {
  if (!notice || !Array.isArray(notice.lines)) return null;
  const lines = notice.lines
    .filter((l): l is string => typeof l === "string")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l.length <= POLICY_LINE_MAX_CHARS)
    .slice(0, POLICY_LINES_MAX);
  return lines.length > 0 ? lines : null;
}

/** Centavos saneados: entero > 0 o 0. */
const posCents = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0);

/**
 * BC3 (C-AUS4): las líneas de la pérdida de una cancelación tardía («Perdés la seña de $X» / «Se te cobra un cargo de $Y»),
 * con el copy único de `BOOKING_FEE_COPY.patientPenaltyLines`. `null` = sin pérdida.
 */
export function patientMailPenaltyLines(p: { forfeitCents: number; feeOwedCents: number } | null | undefined): string[] | null {
  if (!p) return null;
  const lines = BOOKING_FEE_COPY.patientPenaltyLines({ forfeitCents: posCents(p.forfeitCents), feeOwedCents: posCents(p.feeOwedCents) });
  return lines.length > 0 ? lines : null;
}

const KIND_BY_EVENT: Record<PatientBookingMailEvent["type"], PatientMailKind> = {
  confirmed: "booking_confirmed_patient",
  rescheduled: "booking_rescheduled_patient",
  cancelled: "booking_cancelled_patient",
  reminder_24h: "booking_reminder_patient",
  same_day: "booking_day_reminder_patient",
};

/** Arma el mail del turno para el paciente. `null` si no hay destinatario válido o el turno no tiene fecha válida. */
export function buildPatientBookingMail(
  dto: PatientBookingMailDto,
  event: PatientBookingMailEvent,
  opts: { appUrl: string },
): PatientMail | null {
  const to = validEmail(dto.to);
  if (!to) return null;
  const scheduledFor = new Date(dto.scheduledFor);
  if (Number.isNaN(scheduledFor.getTime())) return null;
  const url = (u: string | null | undefined) => canonicalUrl(u, opts.appUrl);
  // M5: el link del `.ics` sale SOLO de un token `.ics` de este turno; cualquier otro token → sin `.ics`.
  const icsUrl = (token: string | null | undefined): string | null => {
    if (!token || !isBookingIcsTokenFor(token, dto.bookingId)) return null;
    try {
      return url(new URL(bookingIcsLinkPath(dto.bookingId, token), opts.appUrl).href);
    } catch {
      return null;
    }
  };

  // Allow-list (C-PP6): campo por campo, nunca un spread del DTO.
  const clinic: EmailClinicBrand = {
    name: dto.clinic.name,
    logoUrl: url(dto.clinic.logoUrl),
    palette: dto.clinic.palette,
    whatsappE164: dto.clinic.whatsappE164,
    phone: dto.clinic.phone,
  };
  const base: PatientBookingMailBase = {
    clinic,
    patientFirstName: dto.patientFirstName,
    practitionerName: dto.practitionerName,
    scheduledFor,
    durationMin: dto.durationMin,
    locationName: dto.location?.name ?? null,
    locationAddress: dto.location?.address ?? null,
  };

  let rendered: RenderedEmail;
  switch (event.type) {
    case "confirmed": {
      // BC3 (C-AUS10): `policyLines` viaja en el objeto de parámetros (no literal) para que esto compile antes y después
      // del handoff «AUS-P (W2) → integrador W2» en `lib/email/templates-bookings.ts` (sin dueño en §E): hasta que el
      // template la lea, el mail dice lo de siempre con `windows` (`[AUS-P4b]`).
      const params = {
        ...base,
        manageUrl: url(event.manageUrl),
        icsUrl: icsUrl(event.icsToken),
        signupUrl: url(event.signupUrl),
        deposit: event.deposit ? { paidCents: event.deposit.paidCents, remainingCents: event.deposit.remainingCents } : null,
        windows: event.windows
          ? {
              rescheduleMinMinutes: event.windows.rescheduleMinMinutes,
              cancelMinMinutes: event.windows.cancelMinMinutes,
              refundOnCancel: event.windows.refundOnCancel,
            }
          : null,
        policyLines: patientMailPolicyLines(event.notice),
      };
      rendered = patientBookingConfirmedEmail(params);
      break;
    }
    case "rescheduled":
      rendered = patientBookingRescheduledEmail({
        ...base,
        by: event.by,
        previousScheduledFor: event.previousScheduledFor ? new Date(event.previousScheduledFor) : null,
        manageUrl: url(event.manageUrl),
        icsUrl: icsUrl(event.icsToken),
      });
      break;
    case "cancelled": {
      // BC3 (C-AUS4): `penaltyLines`, mismo molde que `policyLines` (handoff a `templates-bookings.ts`).
      const params = {
        ...base,
        by: event.by,
        refund: event.refund ? { status: event.refund.status, cents: event.refund.cents } : null,
        bookAgainUrl: url(event.bookAgainUrl),
        penaltyLines: patientMailPenaltyLines(event.penalty),
      };
      rendered = patientBookingCancelledEmail(params);
      break;
    }
    case "reminder_24h":
    case "same_day":
      rendered = patientBookingReminderEmail({
        ...base,
        when: event.type === "same_day" ? "same_day" : "24h",
        manageUrl: url(event.manageUrl),
      });
      break;
  }

  return {
    ...rendered,
    kind: KIND_BY_EVENT[event.type],
    to,
    tenantId: dto.tenantId,
    entity: "Booking",
    entityId: dto.bookingId,
    fromName: plain(dto.clinic.name) || null,
    replyTo: validEmail(dto.clinic.replyTo),
  };
}

/** Vida del código del portal (C-PP2 / D-PP-11: 10 min impuestos por la app). */
export const PORTAL_CODE_MINUTES = 10;

/**
 * Mail del código del portal (C-PP2, PP0-d): marca de la plataforma, sin links, el código nunca en el asunto. `code`
 * tiene que ser de 6 a 8 dígitos (el `email_otp` de GoTrue con «Email OTP Length» de 6 a 8, S13; PP-ZF1/ZA-1: 8 es lo
 * recomendado); otra cosa → `null` (nunca un mail con un código roto). `challengeId` = `PortalOtpChallenge.id` para EmailLog.
 */
export function buildPortalCodeMail(p: {
  to: string | null;
  code: string;
  minutes?: number;
  challengeId?: string | null;
}): PatientMail | null {
  const to = validEmail(p.to);
  if (!to || !/^\d{6,8}$/.test(p.code)) return null;
  return {
    ...portalCodeEmail({ code: p.code, minutes: p.minutes ?? PORTAL_CODE_MINUTES }),
    kind: "portal_code",
    to,
    tenantId: null,
    entity: "PortalOtpChallenge",
    entityId: p.challengeId ?? null,
    fromName: null,
    replyTo: null,
  };
}

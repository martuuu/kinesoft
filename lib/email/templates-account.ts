/**
 * Mails de la cuenta del usuario (PL-2a, C-PL6): código de verificación en dos pasos, aviso de cambios en la 2FA y
 * aviso de código de recuperación usado. PURAS (sin red, sin env, sin `server-only`), como `templates.ts`.
 *
 * Usan `compose` de `templates.ts` (exportado en la integración de PL-2), con el mismo layout que el resto. El mail
 * del código va SIN botón (`ctas: []`): no hay nada que clickear y un link que «verifica» con un clic sería
 * phishing-friendly.
 *
 * Seguridad del código (contrato de PL-2a, test en `tests/integration/two-factor.test.ts`):
 *  - el código va SOLO en el cuerpo (html y texto), nunca en el asunto ni en el preheader: el asunto se ve en la
 *    notificación del teléfono bloqueado y en los listados del proveedor;
 *  - `sendEmail` no guarda cuerpo ni asunto en `EmailLog` (solo kind, hash del destinatario y host del primer link) y
 *    este mail no tiene links: `linkHost` queda null.
 *
 * Copy en voseo, sin emojis, sin nombrar al proveedor.
 */
import { EMAIL_COLORS as C, EMAIL_MONO as MONO, compose, escapeHtml, formatExpiryAR, para } from "@/lib/email/templates";
import { BRAND_NAME } from "@/lib/brand";
import type { RenderedEmail } from "@/lib/email/types";

const NOT_YOU =
  "Si no fuiste vos, cambiá tu contraseña ya y avisale al titular de tu consultorio: alguien puede tener tu contraseña.";

export type TwoFactorCodePurpose = "login" | "step_up" | "enroll_email";

const PURPOSE_COPY: Record<TwoFactorCodePurpose, { subject: string; lead: string }> = {
  login: { subject: `Tu código para entrar a ${BRAND_NAME}`, lead: `Usá este código para terminar de entrar a ${BRAND_NAME}.` },
  step_up: {
    subject: `Tu código para confirmar un cambio en ${BRAND_NAME}`,
    lead: `Usá este código para confirmar el cambio que estás haciendo en ${BRAND_NAME}.`,
  },
  enroll_email: {
    subject: "Tu código para activar la verificación por email",
    lead: `Usá este código para activar la verificación en dos pasos por email en tu cuenta de ${BRAND_NAME}.`,
  },
};

/**
 * Código de 6 números. El código va SOLO en el cuerpo (ver cabecera). `minutes` = vida del código (10).
 * Se muestra partido «123 456» (se lee mejor y el campo de la app acepta el espacio).
 */
export function twoFactorCodeEmail(p: { code: string; purpose: TwoFactorCodePurpose; minutes: number }): RenderedEmail {
  const copy = PURPOSE_COPY[p.purpose];
  const digits = p.code.replace(/\D/g, "").slice(0, 6);
  const shown = `${digits.slice(0, 3)} ${digits.slice(3)}`;
  const validity = `Vence en ${p.minutes} minutos y sirve una sola vez.`;
  const footer = [
    "Te llegó este mail porque alguien pidió un código de verificación con tu cuenta.",
    `Nadie de ${BRAND_NAME} te va a pedir este código: no se lo pases a nadie.`,
    NOT_YOU,
  ];
  const codeBlock = `<p style="margin:8px 0 20px;padding:16px 20px;background-color:${C.panel};border:1px solid ${C.line};border-radius:10px;font-family:${MONO};font-size:32px;line-height:40px;font-weight:700;letter-spacing:0.2em;color:${C.ink};text-align:center;">${escapeHtml(shown)}</p>`;
  return compose({
    subject: copy.subject,
    preheader: validity,
    context: null,
    title: "Tu código de verificación",
    paragraphs: [copy.lead, `Código: ${shown}`, validity],
    bodyBlocksHtml: [para(escapeHtml(copy.lead)), codeBlock, para(escapeHtml(validity))],
    ctas: [],
    footer,
  });
}

export type TwoFactorChange =
  | "totp_enabled"
  | "totp_disabled"
  | "email_enabled"
  | "email_disabled"
  | "recovery_regenerated"
  | "reset_by_platform";

const CHANGE_COPY: Record<TwoFactorChange, { subject: string; lead: string }> = {
  totp_enabled: {
    subject: `Activaste la app de autenticación en ${BRAND_NAME}`,
    lead: "Se activó la verificación en dos pasos con app de autenticación en tu cuenta.",
  },
  totp_disabled: {
    subject: `Desactivaste la app de autenticación en ${BRAND_NAME}`,
    lead: "Se desactivó la verificación en dos pasos con app de autenticación en tu cuenta.",
  },
  email_enabled: {
    subject: `Activaste la verificación por email en ${BRAND_NAME}`,
    lead: "Se activó la verificación en dos pasos con código por email en tu cuenta.",
  },
  email_disabled: {
    subject: `Desactivaste la verificación por email en ${BRAND_NAME}`,
    lead: "Se desactivó la verificación en dos pasos con código por email en tu cuenta.",
  },
  recovery_regenerated: {
    subject: `Generaste códigos de recuperación nuevos en ${BRAND_NAME}`,
    lead: "Se generaron códigos de recuperación nuevos para tu cuenta. Los anteriores ya no sirven.",
  },
  reset_by_platform: {
    subject: `El equipo de ${BRAND_NAME} restableció tu verificación en dos pasos`,
    lead: `A pedido, el equipo de ${BRAND_NAME} desactivó la verificación en dos pasos de tu cuenta y borró tus códigos de recuperación. Para volver a activarla, entrá a Seguridad de la cuenta.`,
  },
};

/** Aviso de cambio en la 2FA (lo recibe el dueño de la cuenta; si no fue él, es la alarma). */
export function twoFactorChangedEmail(p: { change: TwoFactorChange; at: Date; securityUrl: string }): RenderedEmail {
  const copy = CHANGE_COPY[p.change];
  const when = `Fecha: ${formatExpiryAR(p.at)} (hora de Argentina).`;
  const footer = [`Te llegó este mail porque cambió la seguridad de tu cuenta de ${BRAND_NAME}.`, NOT_YOU];
  return compose({
    subject: copy.subject,
    preheader: copy.lead,
    context: null,
    title: "Cambió la seguridad de tu cuenta",
    paragraphs: [copy.lead, when],
    ctas: [{ label: "Ver la seguridad de mi cuenta", url: p.securityUrl }],
    footer,
  });
}

/** Aviso: se usó un código de recuperación (un uso; quedan `remaining`). */
export function recoveryCodeUsedEmail(p: { remaining: number; at: Date; securityUrl: string }): RenderedEmail {
  const lead = `Se usó uno de tus códigos de recuperación para entrar a tu cuenta de ${BRAND_NAME}.`;
  const left =
    p.remaining > 0
      ? `${p.remaining === 1 ? "Te queda 1 código" : `Te quedan ${p.remaining} códigos`}. Si te quedan pocos, generá códigos nuevos.`
      : "No te quedan códigos de recuperación: generá códigos nuevos desde Seguridad de la cuenta.";
  const when = `Fecha: ${formatExpiryAR(p.at)} (hora de Argentina).`;
  const footer = ["Te llegó este mail porque se usó un código de recuperación de tu cuenta.", NOT_YOU];
  return compose({
    subject: `Se usó un código de recuperación de tu cuenta de ${BRAND_NAME}`,
    preheader: lead,
    context: null,
    title: "Se usó un código de recuperación",
    paragraphs: [lead, left, when],
    ctas: [{ label: "Ver la seguridad de mi cuenta", url: p.securityUrl }],
    footer,
  });
}

// ── GA SET-3A · seguridad de la cuenta (C-SET20, Anexo C literal) ─────────────────────────────────────────────
//
// Sin datos de pacientes ni de ningún consultorio (`context: null`). El email NUEVO va siempre ENMASCARADO
// (`j***@dominio`, lo arma el caller con `maskEmail`): el mail al buzón viejo lo puede leer quien tenga ese buzón, y el
// email nuevo de la persona no es asunto suyo. Nunca la contraseña, nunca el token fuera del botón del mail de
// confirmación (que va solo al buzón nuevo).

const AR_TZ_ACCOUNT = "America/Argentina/Buenos_Aires";

/** «21 de noviembre de 2026» y «14:30» en hora argentina (el server corre en UTC en Vercel). */
function dateAndTimeAR(d: Date): { date: string; time: string } {
  return {
    date: d.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: AR_TZ_ACCOUNT }),
    time: d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: AR_TZ_ACCOUNT }),
  };
}

const ACCOUNT_FOOTER = `Te llegó este mail porque cambió la seguridad de tu cuenta de ${BRAND_NAME}.`;

/** `password_changed`: al email de la cuenta, por la pantalla o por el link de recuperación. Botón a `/forgot`. */
export function passwordChangedEmail(p: { at: Date; forgotUrl: string }): RenderedEmail {
  const { date, time } = dateAndTimeAR(p.at);
  const lead = `La contraseña de tu cuenta se cambió el ${date} a las ${time}.`;
  const body = "Si fuiste vos, no tenés que hacer nada. Si no fuiste vos, creá una contraseña nueva ahora y escribinos.";
  return compose({
    subject: "Cambiaste tu contraseña",
    preheader: lead,
    context: null,
    title: "Cambiaste tu contraseña",
    paragraphs: [lead, body],
    ctas: [{ label: "Crear una contraseña nueva", url: p.forgotUrl }],
    footer: [ACCOUNT_FOOTER],
  });
}

/** `email_change_confirm`: al email NUEVO, con el link (C-SET16). Sin la sesión de la cuenta el link no sirve. */
export function emailChangeConfirmEmail(p: { url: string }): RenderedEmail {
  const paragraphs = [
    `Pediste que este sea el email con el que entrás a ${BRAND_NAME}. Para confirmarlo, abrí este link con tu sesión iniciada. Vence en una hora.`,
    "Hasta que lo confirmes, seguís entrando con tu email de siempre.",
    "Si no lo pediste, no hagas nada: sin tu sesión, el link no sirve.",
  ];
  return compose({
    subject: "Confirmá tu email nuevo",
    preheader: "Abrí el link con tu sesión iniciada. Vence en una hora.",
    context: null,
    title: "Confirmá tu email nuevo",
    paragraphs,
    ctas: [{ label: "Confirmar el email", url: p.url }],
    footer: [`Te llegó este mail porque se pidió usar este email como acceso de una cuenta de ${BRAND_NAME}.`],
  });
}

/** `email_change_requested`: al email ACTUAL, en todo pedido (libre o tomado: el mismo texto, sin oráculo). */
export function emailChangeRequestedEmail(p: { toMasked: string; securityUrl: string }): RenderedEmail {
  const paragraphs = [
    `Alguien con tu contraseña pidió cambiar el email de acceso a ${p.toMasked}.`,
    "Si fuiste vos, confirmalo desde el mail que llegó a esa casilla.",
    "Si no fuiste vos, tu contraseña la tiene otra persona: cambiala ahora y cerrá las otras sesiones. El cambio no se hace si nadie lo confirma.",
  ];
  return compose({
    subject: "Pidieron cambiar el email de tu cuenta",
    preheader: "El cambio no se hace si nadie lo confirma.",
    context: null,
    title: "Pidieron cambiar el email de tu cuenta",
    paragraphs,
    ctas: [{ label: "Ir a Seguridad", url: p.securityUrl }],
    footer: [ACCOUNT_FOOTER],
  });
}

/** `email_change_blocked`: al email pedido que ya tiene cuenta. Sin botón y sin decir qué cuenta lo pidió. */
export function emailChangeBlockedEmail(): RenderedEmail {
  const lead = `Alguien pidió usar este email como acceso de otra cuenta de ${BRAND_NAME}. No cambió nada y no hace falta que hagas nada.`;
  return compose({
    subject: "Alguien quiso usar este email",
    preheader: "No cambió nada y no hace falta que hagas nada.",
    context: null,
    title: "Alguien quiso usar este email",
    paragraphs: [lead],
    ctas: [],
    footer: [`Te llegó este mail porque este email ya es el acceso de una cuenta de ${BRAND_NAME}.`],
  });
}

/**
 * `email_changed`: a los dos buzones, con dos textos. Al viejo, el nuevo ENMASCARADO y «Escribirnos» (`/contacto`); al
 * nuevo, «Entrar» (`/login`): se cerraron todas las sesiones.
 */
export function emailChangedEmail(
  p: { audience: "old"; toMasked: string; contactUrl: string } | { audience: "new"; loginUrl: string }
): RenderedEmail {
  if (p.audience === "old") {
    const lead = `Desde ahora se entra a tu cuenta con ${p.toMasked}. Si no fuiste vos, escribinos ya.`;
    return compose({
      subject: "Tu email de acceso cambió",
      preheader: lead,
      context: null,
      title: "Tu email de acceso cambió",
      paragraphs: [lead],
      ctas: [{ label: "Escribirnos", url: p.contactUrl }],
      footer: [ACCOUNT_FOOTER],
    });
  }
  const lead = `Desde ahora entrás a ${BRAND_NAME} con este email. Cerramos la sesión en todos tus dispositivos: volvé a entrar.`;
  return compose({
    subject: "Este es tu email de acceso",
    preheader: lead,
    context: null,
    title: "Este es tu email de acceso",
    paragraphs: [lead],
    ctas: [{ label: "Entrar", url: p.loginUrl }],
    footer: [ACCOUNT_FOOTER],
  });
}

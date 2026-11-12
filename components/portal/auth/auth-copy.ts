/**
 * PP-UI-AUTH (W4, plan §33 §5.1 «sin sesión», C-PP2, R8, D-PP-11/23): copy y reglas puras del ingreso al portal.
 *
 * SIN imports a propósito: lo importa la isla del formulario (`email-code-form.tsx`, techo de 4 kB gz) y cada import
 * de acá viaja al bundle del paciente. Lo que necesita `lib/*` (paths, fechas) vive en `auth-paths.ts` (server).
 *
 * Copy fijado por los contratos (no se cambia sin cambiar el contrato):
 *   - la espera del código NO dice «te mandamos»: la respuesta de `requestPortalCode` es la misma aunque no se mande
 *     nada (C-PP2, sin oráculo). El texto de la espera es el que devuelve el server (`PORTAL_CODE_SENT`).
 *   - el único error del canje es «Código incorrecto o vencido» (lo devuelve el server; acá solo para el render test).
 *   - R8: el staff que también es paciente usa OTRO email; la pista va en el ingreso y en la pantalla del código, UNA
 *     vez (PP-ZF1, ZB-16: en `/portal` la da el pie, así que la espera no la repite).
 */

export const PORTAL_AUTH_COPY = {
  heroTitle: "Tus turnos y tu tratamiento, en un solo lugar",
  // VX2-f (D-VX28): neutral por vertical (nada de «recuperación», «dolor» ni «evolución»: el ingreso no sabe el consultorio).
  heroLead:
    "Mirá y cambiá tus turnos, seguí tus ejercicios y pagá desde el celular, en todos los consultorios donde te atendés.",
  dividerWeb: "o con tu email",
  // D-PP-23: en la PWA instalada el código va primero y los botones sociales quedan abajo.
  dividerPwa: "o con tu cuenta de Google o Facebook",
  emailLabel: "Tu email",
  emailPlaceholder: "nombre@email.com",
  codeCta: "Ingresar con código",
  // PP-ZF1 (ZA-1): sin el número. El largo es el «Email OTP Length» de Supabase (6 a 8, recomendado 8) y la app no lo
  // conoce sin llamar a GoTrue.
  codeLead: "Te mandamos un código por email. No necesitás contraseña.",
  linkCta: "Mandame un link para entrar",
  linkLead: "Te mandamos un link para entrar. No necesitás contraseña.",
  preferLink: "Prefiero un link por email",
  sending: "Enviando…",
  waitTitle: "Revisá tu email",
  changeEmail: "Cambiar",
  codeLabel: "Código",
  verify: "Ingresar",
  verifying: "Ingresando…",
  resend: "Reenviar código",
  resendLink: "Reenviar el link",
  resent: "Si tu email puede usar el portal, te llega un código nuevo. El anterior ya no sirve.",
  linkResent: "Si tu email puede usar el portal, te llega un link nuevo.",
  invalid: "Código incorrecto o vencido",
  spam: "¿No te llega? Revisá Spam o Promociones.",
  spamSocial: "¿No te llega? Revisá Spam o Promociones. También podés ingresar con Google o Facebook.",
  staffHint: "Si trabajás en un consultorio, usá otro email para el portal de pacientes.",
  staffLogin: "Entrá al sistema del equipo",
  legalLead: "Al ingresar aceptás los",
} as const;

/** D-PP-11: reenvío a los 60 s (el server devuelve `resendAfterSec`; esto es el default si no llegó). */
export const PORTAL_RESEND_AFTER_SEC = 60;
/**
 * PP-ZF1 (ZA-1): el código mide de 6 a 8 dígitos según «Email OTP Length» de Supabase (8 es lo recomendado: con 6, el
 * canje directo contra GoTrue con la anon key saltea los 5 intentos de la app). Mismos números que
 * `PORTAL_OTP_MIN/MAX_LENGTH` de `lib/identity/otp-port.ts`; acá sin imports por el techo de 4 kB de la isla.
 */
export const PORTAL_CODE_MIN = 6;
export const PORTAL_CODE_MAX = 8;

/**
 * Lo que se tipeó o pegó → solo los dígitos, hasta 8. Tolera «482 913», «482-913» y el autocompletado del SMS/mail
 * con espacios (el server igual limpia espacios y guiones: esto es para pintar las celdas y habilitar «Ingresar»).
 */
export function portalCodeDigits(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, PORTAL_CODE_MAX);
}

/**
 * ¿Se canjea solo con este cambio? (PP-ZF1, ZA-1.) Con 6 a 8 dígitos posibles, llegar a 6 tipeando NO alcanza: puede
 * ser un código de 8 a medio tipear, y canjearlo gastaría uno de los 5 intentos. Se canjea solo:
 *  - al llegar a 8 (el máximo);
 *  - cuando el código llega DE UNA con 6 o más (pegado o el autocompletado de iOS/Android desde el mail), también
 *    encima de uno anterior después de un error.
 * Tipear de a uno o borrar no canjea: con 6 o 7, «Ingresar».
 */
export function portalCodeShouldSubmit(prev: string, next: string): boolean {
  if (next === prev || next.length < PORTAL_CODE_MIN) return false;
  if (next.length >= PORTAL_CODE_MAX) return true;
  const typedOne = next.length === prev.length + 1 && next.startsWith(prev);
  return !typedOne && !prev.startsWith(next);
}

/** «Reenviar código en 0:59» → «Reenviar código» cuando llega a 0. */
export function portalResendLabel(secondsLeft: number, base: string = PORTAL_AUTH_COPY.resend): string {
  if (secondsLeft <= 0) return base;
  const m = Math.floor(secondsLeft / 60);
  const s = String(secondsLeft % 60).padStart(2, "0");
  return `${base} en ${m}:${s}`;
}

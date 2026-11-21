/**
 * GA SET-3K (C-SET11, C-SET18, C-SET22) · tipos, constantes y copy de la seguridad de la cuenta. Puro y sin
 * `server-only`: lo importan las actions (`lib/account-security.ts`, SET-3A) y las pantallas (SET-3U1/3U2).
 * El núcleo es `lib/account-security-internal.ts`.
 */
import type { TwoFactorOverview } from "@/lib/two-factor-internal";

/** C-SET16: vida del link de cambio de email (y del pedido vivo del libro). */
export const EMAIL_CHANGE_TTL_S = 3600;
/** C-SET16: largo máximo aceptado del token (`?t=`). Más largo se rechaza sin parsear. */
export const EMAIL_CHANGE_TOKEN_MAX_LEN = 1024;
/** C-SET16: path de la página del link (`app/cuenta/email/confirmar/page.tsx`, SET-3U2). */
export const EMAIL_CHANGE_CONFIRM_PATH = "/cuenta/email/confirmar";

/** C-SET18: clases de evento de la cuenta (`UserSecurityEventKind`). */
export const ACCOUNT_EVENT = {
  passwordChanged: "account.password_changed",
  emailChangeRequested: "account.email_change_requested",
  emailChangeCancelled: "account.email_change_cancelled",
  emailChangeFailed: "account.email_change_failed",
  emailChanged: "account.email_changed",
  sessionsRevoked: "account.sessions_revoked",
} as const;
export type AccountEventKind = (typeof ACCOUNT_EVENT)[keyof typeof ACCOUNT_EVENT];

/** C-SET18: rótulos de «Cambios de seguridad» (`loadTwoFactorOverview` ya trae los eventos de todas las clases). */
export const ACCOUNT_EVENT_LABELS: Record<AccountEventKind, string> = {
  "account.password_changed": "Cambiaste tu contraseña",
  "account.email_change_requested": "Pediste cambiar tu email",
  "account.email_change_cancelled": "Cancelaste el cambio de email",
  "account.email_change_failed": "No se pudo cambiar tu email",
  "account.email_changed": "Cambió tu email de acceso",
  "account.sessions_revoked": "Cerraste las otras sesiones",
};

/** C-SET14.8/.9: por dónde cambió la contraseña (`admin` = el camino de [S28], que cierra todas las sesiones). */
export type PasswordChangeVia = "session" | "recovery" | "reset_form" | "admin";
/** M42b: quién pidió el corte de sesiones. */
export type SessionsRevokedVia = "button" | "password_change" | "email_change";

/** C-SET15/17: motivos internos de `account.email_change_failed` (van al evento, nunca a la pantalla). */
export type EmailChangeFailReason = "taken" | "auth_error" | "compensated" | "out_of_sync" | "stale";

/** C-SET22 (literal). */
export type AccountSecurityOverview = {
  email: string; // el propio, entero
  canChangeEmail: boolean; // false con Google / Facebook, portal o sin respuesta de Auth
  /**
   * C7-ZA-1 (amplía C-SET22): por qué `canChangeEmail` es false. `oauth` = entra con Google / Facebook; `portal` = la
   * cuenta es de un paciente con portal («escribinos»); `unknown` = Auth no respondió (reintentar). null = se puede.
   */
  emailLocked: "oauth" | "portal" | "unknown" | null;
  oauthProviders: string[]; // para el texto «Entrás con Google»
  pendingEmailChange: { toMasked: string; expiresAt: string } | null;
  twoFactor: TwoFactorOverview; // el de hoy (`lib/two-factor-internal.ts`)
  bypass: { active: boolean; until: string | null };
};

/**
 * `?reason=` del login (lista cerrada; el login lo pinta con un texto fijo, sin reflejar nada: SET-3U2).
 * `session_closed` lo arma `loginPathForMissingSession` (`lib/session-cutoff.ts`) cuando la sesión se cortó (M42b).
 */
export const LOGIN_REASON = {
  passwordChanged: "password_changed",
  emailChanged: "email_changed",
  sessionClosed: "session_closed",
} as const;
export type LoginReason = (typeof LOGIN_REASON)[keyof typeof LOGIN_REASON];

/** Texto de cada `reason` en el login (Anexo C; `session_closed` es de la enmienda del 21-nov). */
export const LOGIN_REASON_COPY: Record<LoginReason, string> = {
  password_changed: "Cambiaste tu contraseña. Entrá de nuevo.",
  email_changed: "Listo. Entrá con tu email nuevo.",
  session_closed: "Tu sesión se cerró desde otro dispositivo. Entrá de nuevo.",
};

/** Nombre visible de un proveedor de identidad (para «Entrás con Google…»). */
export function oauthProviderLabel(provider: string): string {
  if (provider === "google") return "Google";
  if (provider === "facebook") return "Facebook";
  if (provider === "apple") return "Apple";
  return "otra cuenta";
}

/** Copy de las actions y pantallas (Anexo C, literal). La enmienda del 21-nov saca «puede tardar hasta una hora». */
export const ACCOUNT_COPY = {
  sessionExpired: "Tu sesión venció. Volvé a entrar.",
  wrongCurrentPassword: "La contraseña actual no es correcta.",
  samePassword: "La contraseña nueva tiene que ser distinta de la actual.",
  sameEmail: "Ese ya es tu email.",
  linkInvalid: "El link venció o ya se usó. Pedí el cambio de nuevo desde Seguridad.",
  sessionsClosed: "Cerramos tu sesión en los otros dispositivos.",
  passwordChanged: "Listo, cambiaste tu contraseña. Cerramos tu sesión en los otros dispositivos.",
  generic: "No pudimos completar el cambio. Probá de nuevo en unos minutos.",
  oauthEmail: (provider: string) => `Entrás con ${oauthProviderLabel(provider)}: tu email de acceso es el de esa cuenta.`,
  /** Anexo C (portal) / C7-ZA-1: quien entra al portal como paciente no cambia el email de acceso desde la app. */
  portalEmail: "Con este email entrás al portal. Para cambiarlo, escribinos.",
  /** C7-ZA-1: Auth no respondió al armar la pestaña (no se sabe si se puede cambiar): se ofrece reintentar. */
  emailUnknown: "No pudimos ver tu cuenta. Probá de nuevo en un rato.",
} as const;

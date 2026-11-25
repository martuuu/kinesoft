/**
 * WA-S1 (T6, C-WA6/C-WA9, brief §26.5) · Tipos y copy de la conexión de WhatsApp, client-safe.
 *
 * Por qué un módulo aparte: `lib/whatsapp-actions.ts` es `"use server"` (solo exporta funciones async) y
 * `lib/whatsapp/account-internal.ts` es `server-only`; Configuración → WhatsApp (WA-U1) necesita los tipos de lo que
 * devuelven las actions y el copy de los errores del alta sin arrastrar nada de servidor al bundle.
 *
 * Nada de token, PIN ni ids de credencial acá: lo que cruza al cliente es `WaAccountView` (sin secretos, C-WA6).
 */
import { BRAND_NAME } from "@/lib/brand";
import type { WaAccountMode, WaAccountStatus, WaAccountView, WaMode, WaSetupStep } from "@/lib/whatsapp/types";

/**
 * Por qué no se pudo completar el alta (C-WA6):
 *   - `expired`: la cookie del alta venció o no es de esta sesión/consultorio/intento, o Meta rechazó el `code`
 *     (vive 30 s y es de un solo uso) → hay que volver a abrir la ventana de Meta;
 *   - `app_mismatch`: el token es de OTRA app de Meta (no de la nuestra);
 *   - `scopes`: el WABA elegido no está en los dos permisos (`whatsapp_business_management` y
 *     `whatsapp_business_messaging`): el consultorio destildó algo en la ventana de Meta;
 *   - `phone_not_in_waba`: el número que eligió no es de ese WABA;
 *   - `in_use`: ese número (o ese WABA) ya está conectado en otra cuenta viva de la plataforma (D-WA2-2: del mismo
 *     consultorio —el del consultorio y el de un profesional— o de otro);
 *   - `network`: Meta no respondió (red, timeout, 5xx). Se puede reintentar.
 */
export const WA_SIGNUP_ERRORS = ["expired", "app_mismatch", "scopes", "phone_not_in_waba", "in_use", "network"] as const;
export type WaSignupError = (typeof WA_SIGNUP_ERRORS)[number];

export const WA_SIGNUP_ERROR_COPY: Record<WaSignupError, string> = {
  expired: "La conexión con Meta venció. Volvé a tocar «Conectar WhatsApp» y completá la ventana de Meta de nuevo.",
  app_mismatch: `La autorización no es de ${BRAND_NAME}. Volvé a conectar desde este botón.`,
  scopes: "Faltan permisos sobre la cuenta de WhatsApp Business que elegiste. Volvé a conectar y dejá tildados todos los permisos.",
  phone_not_in_waba: "El número que elegiste no pertenece a esa cuenta de WhatsApp Business. Volvé a conectar y elegí el número de nuevo.",
  in_use: "Ese número de WhatsApp ya está conectado en otra cuenta (de este consultorio o de otro). Desconectalo allá o usá otro número.",
  network: "Meta no respondió. Probá de nuevo en unos minutos.",
};

/** Prueba de envío (WA-D28): tope por consultorio y por día AR. */
export const WA_TEST_DAILY_LIMIT = 5;

/** Lo que el cliente necesita para abrir el Embedded Signup (`startWhatsAppConnect`). Sin secretos. */
export type WaConnectStart = {
  mode: WaAccountMode;
  appId: string;
  configId: string;
  graphVersion: string;
  /** `extras.featureType` del Embedded Signup (coexistencia), o null. */
  feature: string | null;
  /** Solo con el simulador: la página del popup de Meta falso. */
  fakeDialogUrl?: string;
  /** Vuelve en `completeWhatsAppConnect`: ata el `code` a ESTE intento (cookie `kine_wa_signup`). */
  nonce: string;
};

/** Resultado de los pasos retomables (SUBSCRIBED → REGISTERED → TEMPLATES → DONE). */
export type WaSetupOutcome = {
  status: WaAccountStatus;
  setupStep: WaSetupStep;
  /** true = la cuenta quedó ACTIVE; false = falta retomar (`resumeWhatsAppSetup`). */
  done: boolean;
  /** Último error de Meta del paso que frenó (`clase:código`), nunca el mensaje de Meta. */
  errorCode: string | null;
};

export type WaSettingsInput = {
  autoBookingNotice?: boolean;
  autoReminder?: boolean;
  autoReplyText?: boolean;
};

/**
 * GA WA2 (D-WA2-13): texto propio de la respuesta automática de UNA cuenta. `null` o vacío = el de siempre; se valida con
 * `validateAutoReply` (`lib/whatsapp/auto-reply.ts`) en el cliente y de nuevo en el server. Aparte de `WaSettingsInput`
 * a propósito: el panel tipa los switches como `Record<keyof WaSettingsInput, boolean>` y un texto no es un switch.
 */
export type WaAutoReplyInput = { accountId: string; autoReplyMessage: string | null };

// ── GA WA2: cuenta del consultorio o del profesional ───────────────────────────────────────────────────────────

/**
 * A quién se conecta el número (D-WA2-1): `clinic` = Configuración › WhatsApp (Titular, `account.owner`);
 * `practitioner` = la pestaña personal «Mi WhatsApp» (`?tab=mi-whatsapp`), el profesional del actor. Va en la cookie del
 * alta (`k`: «c»|«p») y `readSignupState` exige que coincida con el del complete.
 */
export const WA_CONNECT_TARGETS = ["clinic", "practitioner"] as const;
export type WaConnectTarget = (typeof WA_CONNECT_TARGETS)[number];

/** Entrada de `startWhatsAppConnect` (§B «Embedded Signup con coexistencia»). */
export type WaConnectInput = { target: WaConnectTarget; coexistence: boolean };

/** Qué cuenta manda los avisos de un turno (C-WA2-1 `resolveWaSender`). */
export type WaSenderScope = "clinic" | "practitioner";

/** Una fila de «Números de los profesionales» que ve el Titular (D-WA2-4). Sin teléfono completo: `…6789`. */
export type WaPractitionerAccountRow = {
  accountId: string;
  practitionerId: string;
  practitionerName: string;
  status: WaAccountStatus;
  /** Últimos 4 dígitos del número, o null. */
  phoneLast4: string | null;
  coexistence: boolean;
  qualityRating: string | null;
  templatesApproved: number;
  templatesTotal: number;
  connectedAt: string;
};

/** Estado del consentimiento por defecto del consultorio (D-WA2-10, `Tenant.waConsentDefault*`). */
export type WaConsentDefaultView = {
  on: boolean;
  at: string | null;
  version: string | null;
  /** Prender/apagar: Titular o co-titular (`account.owner`). */
  canManage: boolean;
};

/** Configuración → WhatsApp (`getWhatsAppPanel`). `null` en la action = el actor no ve la pestaña. */
/**
 * GA WA2 (WA2-U-CLINIC): datos del consultorio para la vista previa de la respuesta automática (misma regla que
 * `loadReplyContext` de `reply-internal.ts`). `{telefono}` lo calcula el cliente con `contactForAutoReply`.
 */
export type WaAutoReplyPreview = {
  clinicName: string;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  turneroUrl: string | null;
};

export type WaPanel = {
  mode: WaMode;
  autoReplyPreview?: WaAutoReplyPreview | null;
  /** La cuenta viva, o la última desconectada (para «Desconectado el …»), o null (nunca se conectó). */
  account: WaAccountView | null;
  /** Conectar, retomar y desconectar: solo el Titular (`account.owner`), con step-up. */
  canManage: boolean;
  /** Switches y prueba: `tenant.sensitive`. */
  canConfigure: boolean;
  testsLeftToday: number;
  /**
   * GA WA2. Opcionales mientras W1a/W2 arman el panel (WA2-ACC y la UI en paralelo); Z los pasa a requeridos.
   * `coexistenceAvailable` = `WHATSAPP_SIGNUP_FEATURE` habilita ofrecer la coexistencia en la UI.
   */
  coexistenceAvailable?: boolean;
  consentDefault?: WaConsentDefaultView | null;
  practitionerAccounts?: WaPractitionerAccountRow[];
};

/** Pestaña «Mi WhatsApp» (`getMyWhatsAppPanel`). `null` en la action = el actor no tiene profesional propio. */
export type WaMyPanel = {
  mode: WaMode;
  autoReplyPreview?: WaAutoReplyPreview | null;
  account: WaAccountView | null;
  /** El consultorio tiene una cuenta ACTIVE en el modo vigente: la propia queda de respaldo (copy `clinicHasActive`). */
  clinicHasActive: boolean;
  coexistenceAvailable: boolean;
  /** Conectar/desconectar: no en sesión de soporte; con step-up (D-WA2-5). */
  canManage: boolean;
  testsLeftToday: number;
};

export type WaTestResult = { status: "SENT" | "FAILED"; errorCode: string | null; testsLeftToday: number };

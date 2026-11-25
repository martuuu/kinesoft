/**
 * CF2 (§29, T-U1; brief T.B/T.C) — lógica PURA de «Configuración › Mi agenda». Sin React, sin `next/*` y sin tocar
 * globales del navegador (lo que lee del navegador lo recibe por parámetro): la testea
 * `tests/unit/cf2-mi-agenda-logic.test.ts` y la usa `mi-agenda-panel.tsx` / `push-device-card.tsx`.
 *
 *   • Borrador del contacto dentro de la anticipación (D-CF2-9): repite las reglas de `planLeadContactWrite`
 *     (`lib/practitioner-self-settings-logic.ts`, la barrera real es el server) para que el error salga en el campo
 *     sin un round-trip, con el MISMO copy. Si el server pide el consentimiento igual (texto de versión vieja: el loader
 *     no manda la versión), la UI fuerza la casilla con `forceConsent`.
 *   • «Este dispositivo» (D-CF2-12): el estado se deriva de `pushSupportState` (`lib/web-push-types.ts`) + VAPID + si
 *     este navegador ya tiene suscripción. El permiso se pide SOLO dentro de `activateThisDevice`, que corre al tocar
 *     «Activar en este dispositivo»: pedirlo al abrir la pestaña es lo que hace que la gente lo bloquee para siempre
 *     (y Chrome castiga a los sitios que lo piden sin gesto).
 *   • CF3b PH-U1: copy y switch de «Tu foto» (`PHOTO_COPY`, `photoSwitchUiOf`); la reducción con canvas vive en
 *     `lib/photo-resize.ts` (test `tests/unit/ph-u1-photo-resize.test.ts`).
 */
import { parsePhone } from "@/lib/phone";
import { LEAD_CONTACT_PHONE_COPY, SELF_SETTINGS_COPY } from "@/lib/practitioner-self-settings-logic";
import { toARDateKey } from "@/lib/datetime-ar";
import {
  type PushDeviceView,
  type PushPermission,
  type PushSubscriptionInput,
  type PushSupportInput,
  type PushSupportState,
} from "@/lib/web-push-types";
import type { ConfiguracionMiAgendaData } from "@/lib/configuracion-page-loader";
import type { ActionResult } from "@/lib/validation";
import { turneroInviteText, whatsAppShareUrl } from "@/lib/booking-share";
// BC3 AUS-U3: plazos, seña y cargo por ausencia (ver la sección al final).
import { formatARS } from "@/lib/format";
import { windowDuration } from "@/lib/window-duration";
import { PORTAL_WINDOW_PRESET_HOURS, windowLabel, type SelectOption } from "@/lib/portal-settings-logic";
import { PAYMENT_LINK_COPY } from "@/lib/online-payments-copy";
import {
  DEFAULT_PAYMENT_POLICY,
  PERCENT_BPS_MAX,
  type BookingChargeKind,
  type BookingPaymentMode,
  type PaymentPolicyInput,
} from "@/lib/booking-payment-policy-types";
import {
  INHERIT_ALL_POLICY,
  POLICY_FIXED_MAX_CENTS,
  POLICY_FIXED_MIN_CENTS,
  PRACTITIONER_WINDOW_MAX_MINUTES,
  absenceFeeRuleValuesOf,
  sameAbsenceFeeRule,
  samePractitionerPolicy,
  type AbsenceFeeAmountKind,
  type AbsenceFeeRuleInput,
  type AbsenceFeeRuleValues,
  type AbsenceFeeRuleView,
  type InheritAbsenceFeeRuleInput,
  type PractitionerBookingPolicyInput,
  type PractitionerBookingPolicyValues,
  type PractitionerBookingPolicyView,
  type PractitionerDepositInput,
} from "@/lib/practitioner-booking-policy-types";
import { bookingPolicyNotice, effectiveBookingPolicy, percentLabel, type RawPractitionerPolicyRow } from "@/lib/booking-policy-logic";
import type { ClinicBookingPolicy } from "@/lib/booking-policy-types";
import type { ConfiguracionClinicBookingPolicy } from "@/lib/configuracion-page-loader";
import type { PlanPolicyRuleView } from "@/lib/plan-policy-types";
import { FICHA_LABEL } from "./practitioners/practitioner-panel-logic";

// GA SET-2F: `AVISOS_TAB_HREF` se fue con la línea «Avisos» del pie (C-SET7); el href sale de `configTabHref("avisos")`.

/**
 * CF4 ZF2 (ZB-7): baja a la sección del ancla (`#servicios`) una vez montado el panel. Sin `behavior: "smooth"`: el
 * salto es instantáneo, así no hay animación que respetar con `prefers-reduced-motion` (y el estado final es el mismo).
 * Devuelve si encontró la sección (para el test; el panel lo ignora). `byId` inyectado: lógica pura, sin `document`.
 */
export function scrollToHashSection(
  hash: string,
  byId: (id: string) => { scrollIntoView: (opts?: ScrollIntoViewOptions) => void } | null
): boolean {
  if (!hash.startsWith("#") || hash.length < 2) return false;
  let id: string;
  try {
    id = decodeURIComponent(hash.slice(1));
  } catch {
    return false; // «#%E0» mal formado: no es ninguna sección
  }
  const el = byId(id);
  if (!el) return false;
  el.scrollIntoView({ block: "start" });
  return true;
}

// GA SET-2F (C-SET7): los títulos de las cinco secciones son los de `FICHA_SECTIONS` (los mismos nombres y el mismo
// orden que las sub-pestañas de Configuración › Profesionales). Antes: «Servicios y precios», «Días y horarios»,
// «Vacaciones y días especiales», «Turnero online» y «Cancelaciones, seña y cargo por ausencia».
export const MI_AGENDA_COPY = {
  cardTurnero: FICHA_LABEL.turnero,
  turneroIntro:
    "Si aparecés en el turnero, tu link para sacar turno, si se ve tu precio y con cuánta anticipación te pueden reservar.",
  // CF3 (D-CF3-13): las secciones nuevas, en el orden de la pestaña.
  sectionServices: FICHA_LABEL.servicios,
  servicesIntro:
    "Los servicios que atendés, cuánto cobrás y cuáles se pueden reservar por el turnero. Si te falta uno, crealo con «Nuevo servicio».",
  // CF4 (§31.4 punto 3): foto y matrícula, al final de la pestaña.
  sectionProfile: "Tu perfil",
  profileIntro: "Tu foto y tu matrícula: son tuyas, no del consultorio, y valen en todos los consultorios donde atendés.",
  // CF4 PNU (D-CF4-5): lo que queda de la sección «Avisos» en «Mi agenda».
  // ZF2 (ZB-13): sin «ahora» (envejece).
  // Sin uso en la UI desde GA SET-2F (C-SET7 sacó la línea del pie); `avisosLink` lo ata a PATH_HINTS `cf5-r-practitioners`.
  avisosLine: "Los avisos de turnos por mail y al celular están en",
  // CF5-R (E5): el nombre de la pestaña, que es lo que el link abre (adentro de Configuración «Configuración ›» sobraba).
  avisosLink: "Avisos",
  sectionWeek: FICHA_LABEL.horarios,
  weekIntro: "Los días y horarios en que atendés cada semana, en cada sede.",
  sectionExceptions: FICHA_LABEL.excepciones,
  /** GA SET-2F: el índice de arriba (enlaces a las cinco secciones). */
  indexLabel: "Secciones de Mi agenda",
  exceptionsIntro: "Los días que no atendés o que atendés en otro horario: vacaciones, feriados, congresos.",
  catalogLoading: "Cargando las sedes del consultorio…",
  catalogError: "No pudimos cargar las sedes del consultorio.",
  // CF3 (D-CF3-12): link propio del turnero.
  linkTitle: "Tu link para sacar turno",
  linkHint: "Compartilo con tus pacientes: entran al turnero con vos ya elegido.",
  linkOffOwn: "Tu link todavía no funciona: prendé «Aparece en el turnero online».",
  linkOffTenant: "Tu link todavía no funciona: el consultorio tiene los turnos online apagados.",
  copy: "Copiar",
  copied: "Copiado",
  copyFailed: "No pudimos copiar. Seleccioná el link y copialo a mano.",
  shareWhatsApp: "Compartir por WhatsApp",
  // CF3 (D-CF3-3): precio visible.
  priceLabel: "Mostrar mi precio en el turnero",
  priceHintOn: "Los pacientes ven tu precio al elegir el servicio.",
  priceHintOff:
    "Tu precio no se muestra en el turnero ni en el sitio del consultorio. Si se cobra una seña online, el monto se ve al pagar.",
  // CF3 (D-CF3-5): WhatsApp para pacientes con obra social.
  insuredLabel: "Mostrar mi WhatsApp a pacientes con obra social para que consulten su cobertura",
  insuredHintOn:
    "Cuando un paciente con obra social saca turno con vos, el turnero le ofrece escribirte para consultar si atendés su cobertura.",
  insuredHintOff:
    "Los pacientes con obra social ven «Consultá tu cobertura con el consultorio» y el teléfono del consultorio.",
  insuredNeedsPhone: "Primero guardá tu celular con WhatsApp en «Si te piden un turno antes».",
  insuredAccept: "Aceptar y mostrar",
  cancel: "Cancelar",
  cardLeadContact: "Si te piden un turno antes",
  leadContactIntro:
    "Si tu anticipación no deja reservar un lugar libre de hoy, el turnero puede ofrecerle al paciente escribirte o " +
    "llamarte para coordinar. Nunca muestra tus horarios: solo tu nombre y los botones de WhatsApp y Llamar.",
  phoneLabel: "Tu celular con WhatsApp",
  phoneHint: "Con código de área, por ejemplo 11 2345 6789 o 351 512 3456.",
  showLabel: "Mostrar mi contacto en el turnero",
  // ZB-11: «Se muestra solo hoy…» no decía a quién ni cuándo; esto describe la regla real de `buildLeadContact`.
  showHintOn:
    "Tu celular aparece en el turnero solo cuando alguien busca turno para hoy dentro de tu anticipación mínima y " +
    "todavía tenés lugar.",
  showHintOff: "No se muestra. El número queda guardado para cuando lo vuelvas a prender.",
  consentLabel: "Lo acepto",
  save: "Guardar",
  saving: "Guardando…",
  saved: "Listo, quedó guardado.",
  network: "No pudimos guardar. Revisá la conexión y probá de nuevo.",
  emailLabel: "Avisarme por mail",
  emailHint: "Te llega un mail a la casilla de tu usuario con el día y la hora del turno.",
  pushLabel: "Avisarme con una notificación",
  deviceTitle: "Este dispositivo",
  activate: "Activar en este dispositivo",
  activating: "Activando…",
  deactivate: "Desactivar en este dispositivo",
  test: "Probar notificación",
  testSent: "Listo: te mandamos una notificación de prueba.",
  devicesTitle: "Dispositivos con avisos",
  devicesEmpty: "Todavía no activaste los avisos en ningún dispositivo.",
  devicesLoading: "Cargando dispositivos…",
  devicesError: "No pudimos cargar tus dispositivos.",
  retry: "Reintentar",
  remove: "Quitar",
  removeConfirmTitle: "¿Quitar este dispositivo?",
  // CF4 PNU: desde CF4 el dispositivo recibe todos los avisos de la persona, no solo los de turnos online.
  removeConfirmMessage: "Deja de recibir tus avisos. Lo podés volver a activar desde ese dispositivo.",
  // CF4 ZF2 (ZB-8): las claves VAPID son de la PLATAFORMA, no del consultorio («en este consultorio» mandaba al
  // Titular a buscar un ajuste que no existe).
  pushNoVapid: "Los avisos en el celular y la compu todavía no están disponibles.",
  pushChecking: "Revisando este dispositivo…",
  pushIos:
    // CF5-R (E5): un camino fuera de la app (el menú de Safari) va en prosa, no con «Compartir → Agregar a inicio».
    "En iPhone y iPad las notificaciones funcionan con la app instalada: tocá Compartir y después Agregar a inicio. Activalas desde la app",
  // CF4 PNU: sin «te siguen llegando por mail»: al Titular que no atiende no le llega ningún mail de turnos.
  pushUnsupported: "Este navegador no permite notificaciones.",
  pushDenied:
    "Las notificaciones de este sitio están bloqueadas en este navegador. Para activarlas, permitilas desde la " +
    "configuración del navegador (el candado junto a la dirección) y volvé a tocar «Activar».",
  pushReady: "Tocá «Activar» y aceptá el permiso que te pide el navegador.",
  pushActive: "Este dispositivo recibe tus avisos.",
  permissionDismissed: "No se activó: el navegador no recibió el permiso. Probá de nuevo y tocá «Permitir».",
  swTimeout: "Este dispositivo todavía no está listo para recibir avisos. Recargá la página y probá de nuevo.",
  subscribeFailed: "El navegador no pudo activar los avisos en este dispositivo. Probá de nuevo.",
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Contacto dentro de la anticipación
// ─────────────────────────────────────────────────────────────────────────────

export type LeadContactSaved = { contactWhatsapp: string | null; show: boolean; consentAt: string | null };
export type LeadContactDraft = { phone: string; show: boolean; accept: boolean };
export type LeadContactField = "contactWhatsapp" | "acceptConsent";
export type LeadContactErrors = Partial<Record<LeadContactField | "form", string>>;
export type LeadContactSaveInput = { contactWhatsapp: string | null; show: boolean; acceptConsent?: boolean };

export function leadContactSavedOf(d: ConfiguracionMiAgendaData): LeadContactSaved {
  return { contactWhatsapp: d.contactWhatsapp, show: d.showContactInLeadWindow, consentAt: d.contactConsentAt };
}

/**
 * GA WA2 · TEL-U-CFG (shim → `lib/phone`): el celular de contacto del profesional, con el mismo criterio que tenía
 * `normalizeArMobile` (`lib/phone-e164.ts`, deprecado) porque la columna tiene CHECK `^\+549…` (D-TEL-3: acá un número
 * del exterior NO sirve) y los mensajes de `LEAD_CONTACT_PHONE_COPY` van por motivo. Un `+`/`00` de otro país es
 * `not_ar` aunque no parsee: el mensaje útil es «tiene que ser de Argentina», no «revisá el número».
 */
function arMobileOf(
  raw: string | null | undefined
): { ok: true; e164: string } | { ok: false; reason: keyof typeof LEAD_CONTACT_PHONE_COPY } {
  const t = (raw ?? "").trim();
  const digits = t.replace(/\D/g, "");
  const plus = t.startsWith("+");
  const intl = plus || t.startsWith("00");
  if (intl && digits && !(plus ? digits : digits.slice(2)).startsWith("54")) return { ok: false, reason: "not_ar" };
  const r = parsePhone(t);
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.kind === "mobile") return { ok: true, e164: r.e164 };
  return { ok: false, reason: r.kind === "landline" ? "landline" : "not_ar" };
}

/**
 * `+5491123456789` → `+54 9 1123456789`: legible sin adivinar dónde termina el código de área (2, 3 o 4 dígitos), y
 * `arMobileOf` lo vuelve a leer como el mismo E.164 (abrir y guardar sin tocar no cambia nada).
 */
export function displayArMobile(e164: string | null): string {
  if (!e164) return "";
  return e164.startsWith("+549") && e164.length === 14 ? `+54 9 ${e164.slice(4)}` : e164;
}

export function leadContactDraftOf(saved: LeadContactSaved): LeadContactDraft {
  return { phone: displayArMobile(saved.contactWhatsapp), show: saved.show, accept: false };
}

/** El E.164 si el texto es un celular válido; null si está vacío; el texto tal cual si no (= distinto de lo guardado). */
function phoneValue(phone: string): string | null {
  const raw = phone.trim();
  if (!raw) return null;
  const n = arMobileOf(raw);
  return n.ok ? n.e164 : raw;
}

export function leadContactDirty(draft: LeadContactDraft, saved: LeadContactSaved): boolean {
  return phoneValue(draft.phone) !== saved.contactWhatsapp || draft.show !== saved.show;
}

/** Mismo criterio que `planLeadContactWrite`: prender, o seguir prendido con otro número, pide aceptar el texto. */
export function leadContactNeedsConsent(draft: LeadContactDraft, saved: LeadContactSaved, forceConsent = false): boolean {
  if (!draft.show) return false;
  if (forceConsent) return true;
  const stillValid = saved.show && saved.consentAt != null && saved.contactWhatsapp === phoneValue(draft.phone);
  return !stillValid;
}

export type LeadContactValidation = { ok: true; input: LeadContactSaveInput } | { ok: false; errors: LeadContactErrors };

export function validateLeadContactDraft(
  draft: LeadContactDraft,
  saved: LeadContactSaved,
  forceConsent = false
): LeadContactValidation {
  const raw = draft.phone.trim();
  let e164: string | null = null;
  if (raw) {
    const n = arMobileOf(raw);
    if (!n.ok) return { ok: false, errors: { contactWhatsapp: LEAD_CONTACT_PHONE_COPY[n.reason] } };
    e164 = n.e164;
  } else if (draft.show) {
    return { ok: false, errors: { contactWhatsapp: LEAD_CONTACT_PHONE_COPY.empty } };
  }
  const needs = leadContactNeedsConsent(draft, saved, forceConsent);
  if (needs && !draft.accept) return { ok: false, errors: { acceptConsent: SELF_SETTINGS_COPY.consentRequired } };
  return { ok: true, input: { contactWhatsapp: e164, show: draft.show, ...(needs ? { acceptConsent: true } : {}) } };
}

/** Errores de `setOwnLeadContact`: los de campo a su campo; el resto (soporte, sin profesional, modo lectura) arriba. */
export function leadFieldErrorsOf(r: { ok: false; error: string; fieldErrors?: Record<string, string[] | undefined> }): LeadContactErrors {
  const out: LeadContactErrors = {};
  for (const f of ["contactWhatsapp", "acceptConsent"] as const) {
    const msg = r.fieldErrors?.[f]?.[0];
    if (msg) out[f] = msg;
  }
  if (!out.contactWhatsapp && !out.acceptConsent) out.form = r.error;
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Push: «Este dispositivo»
// ─────────────────────────────────────────────────────────────────────────────

type WindowLike = {
  navigator?: { userAgent?: string; maxTouchPoints?: number; standalone?: boolean; serviceWorker?: unknown };
  matchMedia?: (q: string) => { matches: boolean };
  PushManager?: unknown;
  Notification?: { permission?: string };
};

/** Lo que `pushSupportState` necesita, leído de un `window` (el real en el cliente; uno falso en el test). */
export function readPushSupportInput(w: WindowLike): PushSupportInput {
  const nav = w.navigator ?? {};
  let standalone = nav.standalone === true;
  try {
    standalone = standalone || w.matchMedia?.("(display-mode: standalone)").matches === true;
  } catch {
    /* matchMedia raro: queda lo de navigator.standalone */
  }
  const perm = w.Notification?.permission;
  return {
    userAgent: nav.userAgent ?? "",
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standalone,
    hasServiceWorker: nav.serviceWorker != null,
    hasPushManager: w.PushManager != null,
    hasNotification: w.Notification != null,
    permission: perm === "default" || perm === "granted" || perm === "denied" ? (perm as PushPermission) : null,
  };
}

export type PushDeviceKind = "no-vapid" | "checking" | "needs-install-ios" | "unsupported" | "denied" | "ready" | "active";
export type PushDeviceUi = { kind: PushDeviceKind; message: string | null; canActivate: boolean; canDeactivate: boolean };

/**
 * `support` null = todavía no se leyó el navegador (SSR o antes del efecto). `subscribed` null = no se sabe. Con permiso
 * ya dado pero sin suscripción (la quitó desde otro dispositivo) se ofrece activar de nuevo: `requestPermission`
 * resuelve al toque sin diálogo.
 */
export function pushDeviceState(i: { vapid: boolean; support: PushSupportState | null; subscribed: boolean | null }): PushDeviceUi {
  const ui = (kind: PushDeviceKind, message: string | null, canActivate = false, canDeactivate = false): PushDeviceUi => ({
    kind,
    message,
    canActivate,
    canDeactivate,
  });
  if (!i.vapid) return ui("no-vapid", MI_AGENDA_COPY.pushNoVapid);
  if (i.support === null) return ui("checking", MI_AGENDA_COPY.pushChecking);
  if (i.support === "needs-install-ios") return ui("needs-install-ios", MI_AGENDA_COPY.pushIos);
  if (i.support === "unsupported") return ui("unsupported", MI_AGENDA_COPY.pushUnsupported);
  if (i.support === "denied") return ui("denied", MI_AGENDA_COPY.pushDenied);
  if (i.support === "granted" && i.subscribed === true) return ui("active", MI_AGENDA_COPY.pushActive, false, true);
  return ui("ready", MI_AGENDA_COPY.pushReady, true);
}

/** `applicationServerKey`: la clave pública VAPID (base64url sin relleno) como bytes. */
export function base64UrlToUint8Array(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const bin = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class TimeoutError extends Error {}

/** `p` o un `TimeoutError` a los `ms` (el timer se limpia si `p` llega antes). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError(`timeout ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/** `serviceWorker.ready` no tiene tope: sin SW registrado (dev, `NEXT_PUBLIC_PWA=off`) queda colgado para siempre. */
export const SW_READY_TIMEOUT_MS = 3000;

type SubscriptionLike = {
  toJSON(): { endpoint?: string | null; keys?: Record<string, string> | null };
  unsubscribe(): Promise<boolean>;
};
type PushManagerLike = {
  subscribe(o: { userVisibleOnly: boolean; applicationServerKey: Uint8Array<ArrayBuffer> }): Promise<SubscriptionLike>;
  getSubscription(): Promise<SubscriptionLike | null>;
};

export type ActivateDeps = {
  /** `Notification.requestPermission()`: se llama primero y solo acá (gesto del usuario). */
  requestPermission: () => Promise<string>;
  /** `navigator.serviceWorker.ready`. */
  serviceWorkerReady: () => Promise<{ pushManager: PushManagerLike }>;
  applicationServerKey: string;
  /** `savePushSubscription`. */
  save: (sub: PushSubscriptionInput) => Promise<ActionResult<{ deviceId: string }>>;
  readyTimeoutMs?: number;
};

export type ActivateOutcome =
  | { ok: true; deviceId: string }
  | { ok: false; reason: "denied" | "dismissed" | "sw-timeout" | "subscribe-failed" | "save-failed"; error: string };

function asInput(sub: SubscriptionLike): PushSubscriptionInput {
  const j = sub.toJSON();
  return { endpoint: j.endpoint ?? "", keys: { p256dh: j.keys?.p256dh ?? "", auth: j.keys?.auth ?? "" } };
}

/**
 * «Activar en este dispositivo»: permiso → SW listo (tope 3 s) → `subscribe` → `savePushSubscription`.
 * - `subscribe` con una suscripción previa de OTRA clave (se rotó VAPID) tira `InvalidStateError`: se da de baja la
 *   vieja (muerta: el push service la rechaza) y se reintenta una vez.
 * - Si el server rechaza el alta (navegador con un push service que no está en la lista), la suscripción del navegador
 *   se da de baja: si quedara, el navegador creería tener avisos que nunca le van a llegar.
 */
export async function activateThisDevice(d: ActivateDeps): Promise<ActivateOutcome> {
  let permission: string;
  try {
    permission = await d.requestPermission();
  } catch {
    permission = "default";
  }
  if (permission === "denied") return { ok: false, reason: "denied", error: MI_AGENDA_COPY.pushDenied };
  if (permission !== "granted") return { ok: false, reason: "dismissed", error: MI_AGENDA_COPY.permissionDismissed };

  let pm: PushManagerLike;
  try {
    pm = (await withTimeout(d.serviceWorkerReady(), d.readyTimeoutMs ?? SW_READY_TIMEOUT_MS)).pushManager;
  } catch {
    return { ok: false, reason: "sw-timeout", error: MI_AGENDA_COPY.swTimeout };
  }

  const opts = { userVisibleOnly: true, applicationServerKey: base64UrlToUint8Array(d.applicationServerKey) };
  let sub: SubscriptionLike;
  try {
    sub = await pm.subscribe(opts);
  } catch (err) {
    const stale = (err as { name?: unknown } | null)?.name === "InvalidStateError" ? await pm.getSubscription().catch(() => null) : null;
    if (!stale) return { ok: false, reason: "subscribe-failed", error: MI_AGENDA_COPY.subscribeFailed };
    try {
      await stale.unsubscribe();
      sub = await pm.subscribe(opts);
    } catch {
      return { ok: false, reason: "subscribe-failed", error: MI_AGENDA_COPY.subscribeFailed };
    }
  }

  let r: ActionResult<{ deviceId: string }>;
  try {
    r = await d.save(asInput(sub));
  } catch {
    r = { ok: false, error: MI_AGENDA_COPY.subscribeFailed };
  }
  if (!r.ok) {
    await sub.unsubscribe().catch(() => false);
    return { ok: false, reason: "save-failed", error: r.error };
  }
  return { ok: true, deviceId: r.data.deviceId };
}

/** `2026-11-01` → `01/11/2026` (día AR: `toARDateKey`, nunca el del host). */
function arDate(iso: string): string {
  const [y, m, d] = toARDateKey(iso).split("-");
  return `${d}/${m}/${y}`;
}

/** Una fila de «Dispositivos con avisos». */
export function deviceLine(d: PushDeviceView): { title: string; detail: string } {
  const name = d.label?.trim() || "Navegador";
  return {
    title: d.current ? `${name} (este dispositivo)` : name,
    detail: `Activado el ${arDate(d.createdAt)} · ${d.lastSuccessAt ? `Último aviso el ${arDate(d.lastSuccessAt)}` : "Todavía sin avisos"}`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CF3 (§30, D-CF3-12): link propio del turnero
// ─────────────────────────────────────────────────────────────────────────────

export type OwnBookingLink = {
  /** Absoluto si ya hay origin (después de montar); relativo en el SSR (el server no sabe el host). */
  url: string;
  /** El link lleva a un turnero que de verdad lo muestra: consultorio prendido Y switch propio prendido. */
  enabled: boolean;
  /** Qué falta, con el consultorio primero (con él apagado el switch propio ni se puede tocar). */
  reason: string | null;
};

export function ownBookingLinkOf(
  d: Pick<ConfiguracionMiAgendaData, "bookingUrl" | "ownPublicBookingEnabled" | "tenantPublicBookingEnabled">,
  origin: string | null
): OwnBookingLink {
  const url = origin ? `${origin.replace(/\/+$/, "")}${d.bookingUrl}` : d.bookingUrl;
  if (!d.tenantPublicBookingEnabled) return { url, enabled: false, reason: MI_AGENDA_COPY.linkOffTenant };
  if (!d.ownPublicBookingEnabled) return { url, enabled: false, reason: MI_AGENDA_COPY.linkOffOwn };
  return { url, enabled: true, reason: null };
}

/** «Compartir por WhatsApp» SIN destinatario (WhatsApp pide elegir el contacto), con el texto de `turneroInviteText`. */
export function ownBookingWhatsAppHref(clinicName: string, practitionerName: string, url: string): string {
  return whatsAppShareUrl(turneroInviteText({ clinicName, practitionerName, url }), null);
}

// ─────────────────────────────────────────────────────────────────────────────
// CF3 (§30, D-CF3-5): WhatsApp para pacientes con obra social
// ─────────────────────────────────────────────────────────────────────────────

export type InsuredContactUi = {
  /** Hay un celular válido GUARDADO (el server usa el de la base, no lo que esté escrito sin guardar). */
  canEnable: boolean;
  /** Sin consentimiento sellado: se pide la casilla antes de llamar. Con uno viejo (v1) lo pide el server. */
  needsConsentUpfront: boolean;
};

export function insuredContactUiOf(d: Pick<ConfiguracionMiAgendaData, "contactWhatsapp" | "contactConsentAt">): InsuredContactUi {
  const phone = d.contactWhatsapp ? arMobileOf(d.contactWhatsapp) : null;
  return { canEnable: !!phone && phone.ok, needsConsentUpfront: d.contactConsentAt == null };
}

/** Respuesta de `setOwnInsuredContact`: ¿pide la casilla? (consentimiento v1 o ninguno) y el error a mostrar. */
export function insuredErrorOf(r: { ok: false; error: string; fieldErrors?: Record<string, string[] | undefined> }): {
  needsConsent: boolean;
  error: string | null;
} {
  if (r.fieldErrors?.acceptConsent?.[0]) return { needsConsent: true, error: null };
  return { needsConsent: false, error: r.fieldErrors?.contactWhatsapp?.[0] ?? r.error };
}

// ─────────────────────────────────────────────────────────────────────────────
// CF3b PH-U1 (M24, contrato FOTO): «Tu foto»
// ─────────────────────────────────────────────────────────────────────────────

export const PHOTO_COPY = {
  section: "Tu foto",
  intro:
    "Es tu avatar en la app y, si lo prendés, la foto que ven los pacientes en el turnero y en el sitio del consultorio. " +
    "La foto es tuya: es la misma en todos tus consultorios.",
  note: "Usá una foto tuya de frente, con buena luz. Si es PNG sin fondo, queda sobre blanco con los colores del consultorio.",
  formats: "PNG, JPEG o WEBP. La achicamos a 512 × 512 antes de subirla.",
  upload: "Subir foto",
  change: "Cambiar foto",
  uploading: "Subiendo…",
  remove: "Quitar foto",
  removing: "Quitando…",
  removeTitle: "¿Quitar tu foto?",
  removeMessage:
    "Deja de verse en la app, en el turnero y en el sitio de todos tus consultorios. Podés subir otra cuando quieras.",
  uploaded: "Listo, tu foto quedó guardada.",
  removed: "Listo, quitamos tu foto.",
  publicLabel: "Mostrar mi foto en el turnero y en el sitio del consultorio",
  publicHintOn: "Los pacientes ven tu foto al elegir con quién sacar turno y en el sitio del consultorio.",
  publicHintOff: "Tu foto se ve solo adentro de la app.",
  publicNeedsPhoto: "Primero subí una foto.",
} as const;

export type PhotoSwitchUi = { on: boolean; disabled: boolean; hint: string };

/**
 * El switch «Mostrar mi foto…» (`Practitioner.showPhotoPublic`, por consultorio). Sin foto se ve APAGADO y deshabilitado
 * aunque el flag guardado esté prendido: el público no ve nada sin foto (contrato: «foto solo con showPhotoPublic &&
 * foto») y un switch prendido sin foto decía lo contrario. Al subir otra, vuelve a mostrar lo guardado.
 */
export function photoSwitchUiOf(i: { hasPhoto: boolean; showPublic: boolean; readOnly: boolean; pending: boolean }): PhotoSwitchUi {
  if (!i.hasPhoto) return { on: false, disabled: true, hint: PHOTO_COPY.publicNeedsPhoto };
  return {
    on: i.showPublic,
    disabled: i.readOnly || i.pending,
    hint: i.showPublic ? PHOTO_COPY.publicHintOn : PHOTO_COPY.publicHintOff,
  };
}

// ── BC3 AUS-U3: plazos, seña y cargo por ausencia (Configuración y «Mi agenda») ───────────────────────────────────────
//
// C-AUS1 / decisión 33: plazo para cancelar, plazo para reprogramar, seña y cargo por ausencia son DEL PROFESIONAL y heredan
// del consultorio. Esta lógica es solo del EDITOR (borrador ↔ input de las actions de AUS-CFG, que validan con los MISMOS
// zod); la herencia efectiva la resuelve `effectiveBookingPolicy` (AUS-POL) y la vista previa la usa tal cual, sin una
// segunda copia de la regla. La usan `practitioner-policy-editor.tsx` (plazos y seña) y `absence-fee-card.tsx` (cargo).
//   - Plazo: NULL = «Usar el del consultorio» (COALESCE). Un profesional no puede apagar un plazo que el consultorio tiene:
//     NULL siempre hereda (D-AUS-13); sí puede elegir 0 («hasta el horario del turno»).
//   - Seña: EN BLOQUE (D-AUS-14): «Usar la del consultorio» o una propia completa (modo, tipo y monto). Sin cobros online
//     (`clinicDeposit` null) no se edita y la guardada viaja tal cual (apagar MP no la borra).
//   - Cargo: nace APAGADO (D-AUS-22: sin fila no hay cargo). El monto viaja SIEMPRE, también apagado (CHECK de M33):
//     apagado sin monto escrito, el último válido (el propio, el del consultorio o $1).

export const BOOKING_POLICY_UI_COPY = {
  sectionTitle: FICHA_LABEL.cancelaciones,
  sectionIntroSelf:
    "Hasta cuándo te pueden cancelar o cambiar un turno desde la app, la seña que se cobra online y el cargo si el paciente no viene o cancela tarde. Lo que no cambies sale del consultorio.",
  sectionIntroClinic:
    "Cada profesional puede tener sus propios plazos, seña y cargo por ausencia. Lo que no personalice sale de lo del consultorio.",
  cancelLabel: "Cancelar desde la app",
  rescheduleLabel: "Cambiar día y horario desde la app",
  cancelHint: "Pasado ese plazo, cancelar cuenta como cancelación tardía.",
  rescheduleHint: "Pasado ese plazo, el paciente ya no puede cambiar el día y horario solo.",
  depositTitle: "Seña online",
  depositInheritPrefix: "Usar la del consultorio",
  depositOwn: "Propia",
  depositModeLabel: "Cobro",
  depositModeOff: "Sin seña online",
  // ZB-16: opciones cortas (a 390 el select las cortaba con «…»); la explicación va debajo como hint.
  depositModeOptional: "Opcional",
  depositModeRequired: "Obligatoria",
  depositModeOptionalHint: "El paciente elige pagar ahora o en el consultorio.",
  depositModeRequiredHint: "El turno se confirma solo si paga.",
  depositKindLabel: "Cuánto",
  depositKindCopago: "El valor del turno",
  depositKindFixed: "Una seña fija",
  depositKindPercent: "Un porcentaje del valor del turno",
  depositAccountHint: "La plata entra a la misma cuenta que hoy: la tuya o la del consultorio, según Mercado Pago del consultorio.",
  fixedMissing: "Poné el monto de la seña.",
  percentRange: "Poné un porcentaje de 0,01 a 100.",
  savePolicy: "Guardar plazos y seña",
  feeTitle: "Cargo por ausencia",
  feeClinicIntro:
    "Un cargo que se le cobra al paciente si no viene o cancela tarde. Quien marca «Ausente» o cancela tarde decide en el momento si se cobra.",
  feeClinicNote:
    "Los cambios rigen para los turnos que se den desde ahora. Si lo apagás, tampoco se cobra en los turnos que ya estaban dados.",
  feeInheritPrefix: "Usar el del consultorio",
  feeOwn: "Propio",
  feeActive: "Cobrar un cargo por ausencia",
  feeOnNoShow: "Si no viene (Ausente)",
  feeOnLateCancel: "Si cancela tarde",
  feeLateNeedsWindow: "Para cobrar por cancelación tardía hace falta un plazo para cancelar desde la app.",
  feeAmountLabel: "Monto",
  feeKindFixed: "Monto fijo",
  feeKindPercent: "Porcentaje del precio de la sesión",
  feeViaMp: "Mandar un link de pago de Mercado Pago",
  feeViaMpHint: "Le llega por mail y lo puede pagar desde el portal. Si no paga, queda por cobrar en Recepción.",
  feeDepositNote: "Si el paciente pagó una seña, se descuenta del cargo y se cobra solo la diferencia.",
  feeFixedMissing: "Poné el monto del cargo.",
  feePercentMissing: "Poné el porcentaje del cargo.",
  feeTriggersMissing: "Elegí si el cargo va por ausencia, por cancelación tardía o por las dos.",
  saveFee: "Guardar cargo",
  saveFeeInherit: "Usar el del consultorio",
  previewTitle: "Así lo ve el paciente",
  allInherited: "Todo como el consultorio",
  // Sin uso en la UI desde GA SET-2F (el resumen «Por profesional» ya no edita); quedan para los tests que afirman que
  // ya no aparecen (`ga-set-2f.test.tsx` [GA-SET-2F-5]).
  editPractitioner: "Personalizar",
  closePractitioner: "Cerrar",
  practitionersTitle: "Por profesional",
  practitionersEmpty: "Todavía no hay profesionales que atiendan.",
  noAccountSelf:
    "No tenés Mercado Pago conectado y el consultorio no presta su cuenta: el turnero va a reservar sin cobrar la seña.",
  noAccountOther:
    "No tiene Mercado Pago conectado y el consultorio no presta su cuenta: el turnero va a reservar sin cobrar la seña.",
} as const;

const UI = BOOKING_POLICY_UI_COPY;

/** «30» → 3000 bps, «12,5» → 1250, «0,01» → 1 (aritmética de strings; el rango lo valida quien llama). null = no se entiende. */
export function parsePercentBps(raw: string): number | null {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(raw);
  if (!m) return null;
  const dec = (m[2] ?? "").padEnd(2, "0");
  return parseInt(m[1], 10) * 100 + parseInt(dec, 10);
}

/** 3000 → «30», 1250 → «12,5», 1 → «0,01». */
export function formatPercentBps(bps: number | null): string {
  if (bps == null || !Number.isInteger(bps)) return "";
  const int = Math.floor(bps / 100);
  const dec = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return dec ? `${int},${dec}` : String(int);
}

const PAYMENT_LINK_AMOUNT_RANGE = PAYMENT_LINK_COPY.amountRange;
const pctOk = (bps: number | null): bps is number => bps != null && bps >= 1 && bps <= PERCENT_BPS_MAX;
const fixedOk = (c: number | null): c is number => c != null && c >= POLICY_FIXED_MIN_CENTS && c <= POLICY_FIXED_MAX_CENTS;

// ── Plazos ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Valor del `<option>` de «Usar el del consultorio» (NULL). */
export const INHERIT_OPTION = "";

/** «Usar el del consultorio (…)» + los presets del portal (+ el propio si no es preset: si no, guardar lo cambiaría). */
export function policyWindowOptions(clinicMinutes: number | null, own: number | null): SelectOption[] {
  const presets = PORTAL_WINDOW_PRESET_HOURS.map((h) => h * 60);
  const values = own != null && !presets.includes(own) ? [...presets, own].sort((a, b) => a - b) : presets;
  const inherited = clinicMinutes == null ? "sin plazo: no se cancela desde la app" : windowLabel(clinicMinutes);
  return [
    { value: INHERIT_OPTION, label: `Usar el del consultorio (${inherited})` },
    ...values.map((m) => ({ value: String(m), label: windowLabel(m) })),
  ];
}

export function policyWindowValue(own: number | null): string {
  return own == null ? INHERIT_OPTION : String(own);
}

export function policyWindowMinutes(v: string): number | null {
  if (v === INHERIT_OPTION) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= PRACTITIONER_WINDOW_MAX_MINUTES ? n : null;
}

// ── Seña (en bloque) ───────────────────────────────────────────────────────────────────────────────────────────────

export type DepositDraft = {
  inherit: boolean;
  mode: BookingPaymentMode;
  kind: BookingChargeKind;
  fixedCents: number | null;
  percentText: string;
};

/** Lo guardado → borrador. Heredada: el borrador arranca con la del consultorio (elegir «Propia» la parte de ahí). */
export function depositDraftOf(own: PractitionerDepositInput | null, clinic: PaymentPolicyInput | null): DepositDraft {
  if (own) {
    return { inherit: false, mode: own.mode, kind: own.kind, fixedCents: own.fixedCents, percentText: formatPercentBps(own.percentBps) };
  }
  const c = clinic;
  return {
    inherit: true,
    // Consultorio sin seña: «Propia» arranca en opcional, el modo que no le corta la reserva a nadie.
    mode: !c || c.mode === "OFF" ? "OPTIONAL" : c.mode,
    kind: c?.chargeKind ?? "COPAGO",
    fixedCents: c?.fixedCents ?? null,
    percentText: formatPercentBps(c?.percentBps ?? null),
  };
}

export type DepositDraftErrors = Partial<Record<"fixedCents" | "percentBps", string>>;

/** Errores de forma (los límites del zod de AUS-CFG). Heredada o sin seña: no valida el monto (no se usa). */
export function depositDraftErrors(d: DepositDraft): DepositDraftErrors {
  if (d.inherit || d.mode === "OFF") return {};
  if (d.kind === "FIXED" && !fixedOk(d.fixedCents)) {
    return { fixedCents: d.fixedCents == null ? UI.fixedMissing : PAYMENT_LINK_AMOUNT_RANGE };
  }
  if (d.kind === "PERCENT" && !pctOk(parsePercentBps(d.percentText))) return { percentBps: UI.percentRange };
  return {};
}

/**
 * Borrador → `deposit` de `setPractitionerBookingPolicy` (asume sin errores). Heredada → null. «Sin seña online» propia
 * (un profesional que no cobra aunque el consultorio sí) → OFF con el tipo «valor del turno» (el CHECK pide el monto
 * solo con su tipo).
 */
export function depositInputOf(d: DepositDraft): PractitionerDepositInput | null {
  if (d.inherit) return null;
  if (d.mode === "OFF") return { mode: "OFF", kind: "COPAGO", fixedCents: null, percentBps: null };
  return {
    mode: d.mode,
    kind: d.kind,
    fixedCents: d.kind === "FIXED" ? d.fixedCents : null,
    percentBps: d.kind === "PERCENT" ? parsePercentBps(d.percentText) : null,
  };
}

/** «Sin seña online» / «Obligatoria: $ 3.000» / «Opcional: 30 % del valor del turno» / «Obligatoria: el valor del turno». */
export function depositSummary(d: { mode: BookingPaymentMode; kind: BookingChargeKind; fixedCents: number | null; percentBps: number | null }): string {
  if (d.mode === "OFF") return UI.depositModeOff;
  const mode = d.mode === "REQUIRED" ? "Obligatoria" : "Opcional";
  const amount =
    d.kind === "FIXED" ? formatARS(d.fixedCents) : d.kind === "PERCENT" ? `${percentLabel(d.percentBps ?? 0)} del valor del turno` : "el valor del turno";
  return `${mode}: ${amount}`;
}

// ── Form de plazos y seña (UNA action) ─────────────────────────────────────────────────────────────────────────────

export type PolicyFormDraft = { cancel: string; reschedule: string; deposit: DepositDraft };

export function policyFormDraftOf(policy: PractitionerBookingPolicyView | null, clinicDeposit: PaymentPolicyInput | null): PolicyFormDraft {
  return {
    cancel: policyWindowValue(policy?.cancelMinMinutes ?? null),
    reschedule: policyWindowValue(policy?.rescheduleMinMinutes ?? null),
    deposit: depositDraftOf(policy?.deposit ?? null, clinicDeposit),
  };
}

type PolicyFormCtx = { policy: PractitionerBookingPolicyView | null; clinicDeposit: PaymentPolicyInput | null };

function policyFormValues(d: PolicyFormDraft, ctx: PolicyFormCtx): PractitionerBookingPolicyValues {
  return {
    cancelMinMinutes: policyWindowMinutes(d.cancel),
    rescheduleMinMinutes: policyWindowMinutes(d.reschedule),
    // Sin cobros online la seña no se edita: viaja la guardada (el form es ENTERO, null la borraría).
    deposit: ctx.clinicDeposit ? depositInputOf(d.deposit) : (ctx.policy?.deposit ?? null),
  };
}

/** Borrador → input de `setPractitionerBookingPolicy` (el form entero, con el lock optimista). */
export function policyFormInput(
  d: PolicyFormDraft,
  ctx: PolicyFormCtx & { practitionerId: string }
): { ok: true; input: PractitionerBookingPolicyInput } | { ok: false; errors: DepositDraftErrors } {
  if (ctx.clinicDeposit) {
    const errors = depositDraftErrors(d.deposit);
    if (Object.keys(errors).length > 0) return { ok: false, errors };
  }
  const v = policyFormValues(d, ctx);
  return {
    ok: true,
    input: {
      practitionerId: ctx.practitionerId,
      cancelMinMinutes: v.cancelMinMinutes,
      rescheduleMinMinutes: v.rescheduleMinMinutes,
      deposit: v.deposit,
      expectedUpdatedAt: ctx.policy?.updatedAt ?? null,
    },
  };
}

/** ¿Cambió algo? Un borrador con error cuenta como cambio (el botón dice por qué no guarda). */
export function policyFormDirty(d: PolicyFormDraft, ctx: PolicyFormCtx): boolean {
  if (ctx.clinicDeposit && Object.keys(depositDraftErrors(d.deposit)).length > 0) return true;
  const saved: PractitionerBookingPolicyValues = ctx.policy
    ? { cancelMinMinutes: ctx.policy.cancelMinMinutes, rescheduleMinMinutes: ctx.policy.rescheduleMinMinutes, deposit: ctx.policy.deposit }
    : INHERIT_ALL_POLICY;
  return !samePractitionerPolicy(policyFormValues(d, ctx), saved);
}

// ── Cargo por ausencia (versionado) ────────────────────────────────────────────────────────────────────────────────

export type FeeDraft = {
  inherit: boolean;
  active: boolean;
  amountKind: AbsenceFeeAmountKind;
  fixedCents: number | null;
  percentText: string;
  onNoShow: boolean;
  onLateCancel: boolean;
  chargeViaMp: boolean;
};

/**
 * Lo vigente → borrador. Del consultorio sin fila: apagado (D-AUS-22), por las dos causas y con link de MP si hay cobros
 * online. De un profesional sin propio: «Usar el del consultorio», con los valores del consultorio de base para «Propio».
 */
export function feeDraftOf(
  own: AbsenceFeeRuleView | null,
  o: { scope: "clinic" | "practitioner"; clinic: AbsenceFeeRuleView | null; mpEnabled: boolean }
): FeeDraft {
  const base = own ?? (o.scope === "practitioner" ? o.clinic : null);
  if (!base) {
    return {
      inherit: o.scope === "practitioner",
      active: false,
      amountKind: "FIXED",
      fixedCents: null,
      percentText: "",
      onNoShow: true,
      onLateCancel: true,
      chargeViaMp: o.mpEnabled,
    };
  }
  return {
    inherit: o.scope === "practitioner" && own == null,
    active: base.active,
    amountKind: base.amountKind,
    fixedCents: base.fixedCents,
    percentText: formatPercentBps(base.percentBps),
    onNoShow: base.onNoShow,
    onLateCancel: base.onLateCancel,
    chargeViaMp: base.chargeViaMp,
  };
}

export type FeeDraftErrors = Partial<Record<"fixedCents" | "percentBps" | "onNoShow", string>>;

export type FeeSave =
  | { kind: "none" }
  | { kind: "invalid"; errors: FeeDraftErrors }
  | { kind: "set"; input: AbsenceFeeRuleInput }
  | { kind: "inherit"; input: InheritAbsenceFeeRuleInput };

type FeeSaveCtx = { practitionerId: string | null; own: AbsenceFeeRuleView | null; clinic: AbsenceFeeRuleView | null };

/** El último monto válido (para guardar una versión APAGADA sin monto escrito: el CHECK lo pide igual). */
function fallbackAmount(ctx: FeeSaveCtx): Pick<AbsenceFeeRuleValues, "amountKind" | "fixedCents" | "percentBps"> {
  for (const r of [ctx.own, ctx.clinic]) {
    if (r && ((r.amountKind === "FIXED" && fixedOk(r.fixedCents)) || (r.amountKind === "PERCENT" && pctOk(r.percentBps)))) {
      return { amountKind: r.amountKind, fixedCents: r.fixedCents, percentBps: r.percentBps };
    }
  }
  return { amountKind: "FIXED", fixedCents: POLICY_FIXED_MIN_CENTS, percentBps: null };
}

/** Qué guardar con el borrador del cargo: nada, una versión nueva, «Usar el del consultorio» o el error a mostrar. */
export function feeSaveOf(d: FeeDraft, ctx: FeeSaveCtx): FeeSave {
  if (ctx.practitionerId !== null && d.inherit) {
    return ctx.own ? { kind: "inherit", input: { practitionerId: ctx.practitionerId, expectedOpenId: ctx.own.id } } : { kind: "none" };
  }
  // D-AUS-22: el consultorio sin fila y apagado = sin cargo; no hay nada que escribir.
  if (ctx.practitionerId === null && !ctx.own && !d.active) return { kind: "none" };
  const bps = parsePercentBps(d.percentText);
  const amountValid = d.amountKind === "FIXED" ? fixedOk(d.fixedCents) : pctOk(bps);
  let amount: Pick<AbsenceFeeRuleValues, "amountKind" | "fixedCents" | "percentBps">;
  if (amountValid) {
    amount = { amountKind: d.amountKind, fixedCents: d.amountKind === "FIXED" ? d.fixedCents : null, percentBps: d.amountKind === "PERCENT" ? bps : null };
  } else if (!d.active) {
    amount = fallbackAmount(ctx);
  } else {
    const errors: FeeDraftErrors =
      d.amountKind === "FIXED"
        ? { fixedCents: d.fixedCents == null ? UI.feeFixedMissing : PAYMENT_LINK_AMOUNT_RANGE }
        : { percentBps: d.percentText.trim() === "" ? UI.feePercentMissing : UI.percentRange };
    return { kind: "invalid", errors };
  }
  if (d.active && !d.onNoShow && !d.onLateCancel) return { kind: "invalid", errors: { onNoShow: UI.feeTriggersMissing } };
  const values: AbsenceFeeRuleValues = {
    active: d.active,
    ...amount,
    onNoShow: d.onNoShow,
    onLateCancel: d.onLateCancel,
    chargeViaMp: d.chargeViaMp,
  };
  if (ctx.own && sameAbsenceFeeRule(values, absenceFeeRuleValuesOf(ctx.own))) return { kind: "none" };
  return { kind: "set", input: { practitionerId: ctx.practitionerId, expectedOpenId: ctx.own?.id ?? null, ...values } };
}

/** «$ 5.000 si no viene o cancela con menos de 24 h» / «Sin cargo por ausencia». Sin servicio ni diagnóstico. */
export function feeRuleSummary(
  r: Pick<AbsenceFeeRuleValues, "active" | "amountKind" | "fixedCents" | "percentBps" | "onNoShow" | "onLateCancel"> | null,
  cancelMinMinutes: number | null
): string {
  if (!r || !r.active) return "Sin cargo por ausencia";
  const amount = r.amountKind === "FIXED" ? formatARS(r.fixedCents) : `${percentLabel(r.percentBps ?? 0)} del precio de la sesión`;
  const late = r.onLateCancel
    ? cancelMinMinutes != null
      ? cancelMinMinutes === 0
        ? "cancela después del horario del turno"
        : `cancela con menos de ${windowDuration(cancelMinMinutes)}`
      : null
    : null;
  if (r.onNoShow && late) return `${amount} si no viene o ${late}`;
  if (r.onNoShow) return `${amount} si no viene`;
  if (late) return `${amount} si ${late}`;
  return `${amount} si cancela tarde (sin plazo para cancelar no se aplica)`;
}

/** Resumen de la fila de un profesional en Configuración: lo que personalizó, o «Todo como el consultorio». */
export function practitionerPolicySummary(
  row: {
    policy: PractitionerBookingPolicyView | null;
    feeRule: AbsenceFeeRuleView | null;
    /** CF6b: la regla PROPIA de los planes (null/ausente = usa la del consultorio). Solo los dos kinds. */
    planRule?: Pick<PlanPolicyRuleView, "depositKind" | "feeKind"> | null;
  },
  depositEnabled: boolean
): string {
  const parts: string[] = [];
  const p = row.policy;
  if (p?.cancelMinMinutes != null) parts.push(`Cancelar: ${windowLabel(p.cancelMinMinutes).toLowerCase()}`);
  if (p?.rescheduleMinMinutes != null) parts.push(`Cambiar: ${windowLabel(p.rescheduleMinMinutes).toLowerCase()}`);
  if (depositEnabled && p?.deposit) parts.push("Seña propia");
  if (row.feeRule) parts.push(row.feeRule.active ? "Cargo propio" : "Sin cargo");
  // ZB-12 / PSM-U-CFG-H2 (CF6b ZF2): con regla de planes propia la fila decía «Todo como el consultorio».
  if (row.planRule) parts.push(row.planRule.depositKind === "NONE" && row.planRule.feeKind === "NONE" ? "Planes: sin seña ni multa" : "Planes: seña y multa propias");
  return parts.length ? parts.join(" · ") : UI.allInherited;
}

/** TP-D8: seña que cobra sin cuenta con la que cobrar → el turnero reserva sin cobrar, en silencio. Se avisa. */
export function depositAccountWarning(mode: BookingPaymentMode, ready: boolean | null, o: { self: boolean }): string | null {
  if (mode === "OFF" || ready !== false) return null;
  return o.self ? UI.noAccountSelf : UI.noAccountOther;
}

/**
 * C-AUS10: lo que va a ver el paciente con el BORRADOR (antes de guardar), con el resolver único (`effectiveBookingPolicy`)
 * y el copy único (`bookingPolicyNotice`). El cargo en % sale como «X % del precio de la sesión» (sin precio: §H-8).
 */
export function policyPreviewLines(i: {
  practitionerId: string;
  form: PolicyFormDraft;
  fee: FeeDraft;
  clinic: ConfiguracionClinicBookingPolicy;
}): string[] {
  const clinicDeposit = i.clinic.deposit ?? DEFAULT_PAYMENT_POLICY;
  const clinicFee = i.clinic.feeRule;
  const now = new Date();
  const clinic: ClinicBookingPolicy = {
    cancelMinMinutes: i.clinic.cancelMinMinutes,
    rescheduleMinMinutes: i.clinic.rescheduleMinMinutes,
    deposit: clinicDeposit,
    absenceFee: clinicFee && clinicFee.active ? { ...clinicFee, effectiveTo: null, scope: "clinic" } : null,
  };
  const deposit = i.clinic.deposit ? depositInputOf(i.form.deposit) : null;
  const bps = parsePercentBps(i.fee.percentText);
  const ownFee = !i.fee.inherit;
  const own: RawPractitionerPolicyRow = {
    practitionerId: i.practitionerId,
    cancelMinMinutes: policyWindowMinutes(i.form.cancel),
    rescheduleMinMinutes: policyWindowMinutes(i.form.reschedule),
    depositMode: deposit?.mode ?? null,
    depositKind: deposit?.kind ?? null,
    depositFixedCents: deposit?.fixedCents ?? null,
    depositPercentBps: deposit?.percentBps ?? null,
    ruleId: ownFee ? "draft" : null,
    rulePractitionerId: ownFee ? i.practitionerId : null,
    ruleActive: ownFee ? i.fee.active : null,
    ruleAmountKind: ownFee ? i.fee.amountKind : null,
    ruleFixedCents: ownFee && i.fee.amountKind === "FIXED" ? i.fee.fixedCents : null,
    rulePercentBps: ownFee && i.fee.amountKind === "PERCENT" ? bps : null,
    ruleOnNoShow: ownFee ? i.fee.onNoShow : null,
    ruleOnLateCancel: ownFee ? i.fee.onLateCancel : null,
    ruleChargeViaMp: ownFee ? i.fee.chargeViaMp : null,
    ruleEffectiveFrom: ownFee ? now : null,
    ruleEffectiveTo: null,
  };
  const eff = effectiveBookingPolicy(clinic, i.practitionerId, own);
  // Sin cobros online no hay seña que avisar (el turnero no cobra).
  return bookingPolicyNotice(i.clinic.deposit ? eff : { ...eff, deposit: DEFAULT_PAYMENT_POLICY }).lines;
}

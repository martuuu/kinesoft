/**
 * [WA-U1] + GA WA2 · WA2-U-CLINIC (W3a) · Lo puro de Configuración → WhatsApp: copy, estados, flujos de los botones con
 * sus dependencias inyectadas y la lógica del editor de la respuesta automática, de la tarjeta del consentimiento por
 * defecto y de la lista de números de los profesionales.
 *
 * Por qué un módulo aparte: el repo no tiene DOM en los tests (`renderToStaticMarkup`), así que lo que decide algo vive
 * acá y el test llama al MISMO código que el click. Y lo reusa la pestaña personal «Mi WhatsApp» (WA2-U-MINE) sin
 * arrastrar el panel del consultorio. `whatsapp-panel.tsx` re-exporta lo de T6 para que los imports viejos sigan.
 *
 * Client-safe: de las actions solo se importan TIPOS (`typeof startWhatsAppConnect`); nada de servidor viaja al bundle.
 */
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import type { RunStepUpAction, StepUpFailure } from "@/components/account/step-up-modal";
import type {
  disconnectWhatsApp,
  resumeWhatsAppSetup,
  setWhatsAppConsentDefault,
  startWhatsAppConnect,
  updateWhatsAppSettings,
} from "@/lib/whatsapp-actions";
import {
  AUTO_REPLY_MAX,
  AUTO_REPLY_VARS,
  contactForAutoReply,
  renderAutoReply,
  validateAutoReply,
  type AutoReplyContext,
  type AutoReplyValidation,
  type AutoReplyVar,
} from "@/lib/whatsapp/auto-reply";
import {
  WA_AUTO_REPLY_COPY,
  WA_COEXISTENCE_COPY,
  WA_CONSENT_DEFAULT_COPY,
  WA_COPY,
  WA_PRACTITIONER_ACCOUNT_COPY,
  waErrorLabel,
} from "@/lib/whatsapp/copy";
import type {
  WaConnectInput,
  WaConnectStart,
  WaPanel,
  WaPractitionerAccountRow,
  WaSettingsInput,
  WaSetupOutcome,
  WaTestResult,
} from "@/lib/whatsapp/account-types";
import type { WaAccountView } from "@/lib/whatsapp/types";
import type { ActionResult } from "@/lib/validation";
import type { WaSignupResult } from "./whatsapp-signup";

export function testsLeftCopy(left: number): string {
  if (left <= 0) return "Ya no te quedan pruebas por hoy.";
  return left === 1 ? "Te queda 1 prueba por hoy." : `Te quedan ${left} pruebas por hoy.`;
}

export const WA_U1_COPY = {
  connectTitle: "Conectá el WhatsApp del consultorio",
  connectBody:
    "Les mandamos a tus pacientes el aviso del turno agendado y el recordatorio del día anterior desde el número del consultorio, y ellos confirman o avisan que no pueden ir con un botón. Solo les escribimos a quienes aceptaron recibir avisos por WhatsApp.",
  connectHint:
    "Necesitás una cuenta de WhatsApp Business: en la ventana de Meta elegís la cuenta y el número. Te vamos a pedir el código de la verificación en dos pasos.",
  connectFakeHint: "Simulador local: la ventana es un Meta falso y no se conecta ningún número real.",
  connect: "Conectar",
  ownerOnly: "Solo el titular de la cuenta conecta o desconecta el WhatsApp del consultorio.",
  setupTitle: "Configuración en curso",
  setupBody: "La conexión con Meta quedó a mitad de camino. Retomala desde donde quedó: no hace falta volver a elegir el número.",
  resume: "Continuar configuración",
  reauthBody:
    "Meta dejó de aceptar el acceso al WhatsApp del consultorio: hasta que lo vuelvas a conectar no sale ningún aviso.",
  openMeta: "Abrir la ventana de Meta",
  openFake: "Abrir el simulador de Meta",
  cancelSignup: "Cancelar",
  starting: "Preparando la conexión…",
  loadingSdk: "Cargando la ventana de Meta…",
  ready: "Todo listo: abrí la ventana de Meta para elegir la cuenta y el número.",
  waiting: "Completá los pasos en la ventana de Meta. Cuando termines, la conexión sigue sola.",
  completing: "Conectando el número…",
  connected: "Conectamos el WhatsApp del consultorio.",
  connectedPartial: "El número quedó conectado, pero falta terminar la configuración.",
  cancelled: "Cancelaste la conexión en Meta: no se cambió nada.",
  noPhone: "Para terminar la conexión tenés que elegir un número de teléfono en la ventana de Meta.",
  sdkError:
    "No pudimos abrir la ventana de Meta. Revisá que el navegador no bloquee las ventanas emergentes ni el contenido de Facebook y probá de nuevo.",
  network: "No pudimos hablar con el servidor. Revisá la conexión y probá de nuevo.",
  loadError: "No pudimos cargar la configuración de WhatsApp. Probá de nuevo en unos minutos.",
  retry: "Reintentar",
  off: "Los avisos por WhatsApp todavía no están habilitados.",
  badgeFake: "Simulador",
  badgeSandbox: "Prueba",
  number: "Número",
  verifiedName: "Nombre verificado",
  quality: "Calidad",
  limit: "Límite de Meta",
  connectedSince: (date: string) => `Conectado desde el ${date}`,
  templatesTitle: "Plantillas de mensajes",
  templatesHint: "Meta revisa cada plantilla antes de que se pueda usar. Las aprobadas son las que salen.",
  rejectedReason: (r: string) => `Motivo de Meta: ${r}`,
  paymentTitle: "Medio de pago en Meta",
  // ZF3: no sabemos si el medio de pago está cargado (Meta solo avisa problemas): no se afirma «Cargado».
  paymentOk: "Meta no avisó problemas con el cobro. Si avisa alguno, lo vas a ver acá.",
  paymentIssue: (date: string) =>
    `Meta avisó un problema con el medio de pago el ${date}. Hasta que lo resuelvas, los avisos pueden no salir.`,
  openManager: "Abrir WhatsApp Manager",
  settingsTitle: "Avisos automáticos",
  bookingNotice: "Aviso de turno agendado",
  bookingNoticeHint: "Cuando se agenda o se reprograma un turno confirmado.",
  reminder: "Recordatorio del día anterior",
  reminderHint: "A las 18 h del día anterior, con los botones «Confirmo» y «No puedo ir».",
  autoReply: "Respuesta automática",
  autoReplyHint: "Si un paciente escribe, le contestamos con el contacto del consultorio (una vez por día).",
  testTitle: "Enviar un mensaje de prueba",
  testLabel: "Celular",
  testHint: "Te mandamos el mensaje de prueba de Meta a ese número.",
  testSend: "Enviar prueba",
  testSent: (left: number) => `Mandamos el mensaje de prueba. ${testsLeftCopy(left)}`,
  disconnectTitle: "¿Desconectar el WhatsApp del consultorio?",
  disconnected: (n: number) =>
    n === 0
      ? "Desconectamos el WhatsApp del consultorio"
      : `Desconectamos el WhatsApp del consultorio y cancelamos ${n} ${n === 1 ? "mensaje en cola" : "mensajes en cola"}`,
} as const;

/**
 * GA WA2 · WA2-U-CLINIC. Copy nuevo del panel (el compartido con otras pantallas vive en `lib/whatsapp/copy.ts`).
 * La opción de coexistencia la nombra el brief de la sesión, literal.
 */
export const WA2_PANEL_COPY = {
  coexistenceOption: "Usar el número que ya tengo en la app WhatsApp Business",
  coexistenceHint:
    "El número sigue funcionando en la app: los avisos salen desde ese mismo número y los mensajes de tus pacientes los seguís leyendo y respondiendo ahí, como siempre.",
  coexistenceDetails: `${WA_COEXISTENCE_COPY.autoReplyOffNote} No se copian tus contactos ni tus conversaciones anteriores.`,
  coexistenceBadge: WA_COEXISTENCE_COPY.badge,
  // Respuesta automática (D-WA2-13).
  autoReplyCustom: "Texto propio",
  autoReplyDefault: "Texto de siempre",
  autoReplyEdit: "Editar respuesta",
  autoReplyDrawerTitle: "Respuesta automática",
  autoReplyField: "Texto de la respuesta",
  autoReplyVarsLabel: "Insertar un dato",
  autoReplyInsert: (v: AutoReplyVar) => `Insertar {${v}}: ${WA_AUTO_REPLY_COPY.vars[v]}`,
  autoReplyCount: (n: number) => `${n} de ${AUTO_REPLY_MAX} caracteres`,
  autoReplyEmpty: "Vacía, sale el texto de siempre.",
  autoReplyRestore: "Volver al texto de siempre",
  autoReplySwitchOff:
    "La respuesta automática está apagada: este texto se usa cuando la prendas en «Avisos automáticos».",
  autoReplyNoClinicData: "La vista previa usa los datos de contacto que cargaste en el consultorio.",
  autoReplySaved: "Guardamos la respuesta automática.",
  autoReplyRestored: "Volvimos al texto de siempre.",
  autoReplyDirty: "Tenés cambios sin guardar en la respuesta automática. ¿Descartarlos?",
  save: "Guardar",
  cancel: "Cancelar",
  // Consentimiento por defecto (D-WA2-10).
  consentDeclarationTitle: "Declaración",
  consentTurnedOn: "Activamos los avisos por WhatsApp por defecto.",
  consentTurnedOff: "Desactivamos los avisos por WhatsApp por defecto.",
  // Números de los profesionales (D-WA2-4).
  practitionersHint:
    "Cada profesional conecta su número desde su pestaña «Mi WhatsApp». Si el consultorio no tiene un número activo, los avisos de sus turnos salen desde el suyo.",
  practitionerDisconnect: "Desconectar",
  practitionerDisconnectTitle: (name: string) => `¿Desconectar el número de ${name}?`,
  practitionerDisconnected: (name: string, n: number) =>
    n === 0
      ? `Desconectamos el número de ${name}`
      : `Desconectamos el número de ${name} y cancelamos ${n} ${n === 1 ? "mensaje en cola" : "mensajes en cola"}`,
  templatesCount: (approved: number, total: number) => `Plantillas ${approved}/${total}`,
  phoneMasked: (last4: string | null) => (last4 ? `•••• ${last4}` : "Sin número"),
} as const;

// El link al WhatsApp Manager (`WA_MANAGER_HREF`) sigue en el panel: `whatsapp-guard` solo deja hosts de Facebook ahí.

export type WaPanelState = "off" | "connect" | "setup" | "reauth" | "connected";

/** Qué pantalla toca (puro). Sin cuenta o desconectada = «Conectá…». */
export function waPanelState(p: Pick<WaPanel, "mode" | "account">): WaPanelState {
  if (p.mode === "off") return "off";
  const a = p.account;
  if (!a || a.status === "DISCONNECTED") return "connect";
  if (a.status === "SETUP") return "setup";
  if (a.status === "REAUTH_REQUIRED") return "reauth";
  return "connected";
}

const QUALITY_LABEL: Record<string, string> = { GREEN: "Alta", YELLOW: "Media", RED: "Baja" };

/** Calidad del número según Meta (`GREEN|YELLOW|RED`, o lo que mande Meta → «Sin calificar»). */
export function qualityLabel(q: string | null | undefined): string {
  return (q && QUALITY_LABEL[q.toUpperCase()]) || "Sin calificar";
}

/** `TIER_1K` → «Hasta 1.000 contactos por día»; `TIER_UNLIMITED` → «Sin límite»; otro valor → null (no se muestra). */
export function messagingLimitLabel(tier: string | null | undefined): string | null {
  if (!tier) return null;
  const t = tier.toUpperCase();
  if (t === "TIER_UNLIMITED" || t === "UNLIMITED") return "Sin límite";
  const m = /^TIER_(\d+)(K?)$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] ? 1000 : 1);
  return `Hasta ${n.toLocaleString("es-AR")} contactos por día`;
}

// ── Flujos (el botón llama exactamente esto) ─────────────────────────────────────────────────────────────────

/**
 * «Conectar» / «Volver a conectar»: la action corre dentro de `runStepUp` (2FA). GA WA2: lleva `target` (consultorio o
 * el número propio) y `coexistence`; la cookie del alta los guarda y el complete tiene que repetirlos.
 */
export function beginWhatsAppConnect(deps: {
  runStepUp: RunStepUpAction;
  start: typeof startWhatsAppConnect;
  input?: WaConnectInput;
}): Promise<ActionResult<WaConnectStart> | StepUpFailure> {
  const input = deps.input ?? { target: "clinic", coexistence: false };
  return deps.runStepUp(() => deps.start(input));
}

/** «Continuar configuración»: pasos retomables (SUBSCRIBED → REGISTERED → TEMPLATES → DONE), con step-up. */
export function resumeWhatsAppFlow(deps: {
  runStepUp: RunStepUpAction;
  resume: typeof resumeWhatsAppSetup;
}): Promise<ActionResult<WaSetupOutcome> | StepUpFailure> {
  return deps.runStepUp(() => deps.resume());
}

/**
 * Lo que dice el `useConfirm` de desconectar. Con coexistencia (D-WA2-6) se suma cómo cortarlo también en la app:
 * desconectar acá saca el número de la plataforma, pero la app WhatsApp Business lo sigue mostrando conectado.
 */
export function disconnectConfirmOptions(o: { title: string; message: string; coexistence?: boolean; confirmLabel?: string }): ConfirmOptions {
  return {
    title: o.title,
    message: o.coexistence ? `${o.message} ${WA_COEXISTENCE_COPY.disconnectNote}` : o.message,
    confirmLabel: o.confirmLabel ?? WA_COPY.disconnect,
    tone: "danger",
  };
}

/** «Desconectar WhatsApp»: `useConfirm` (AGENTS §5) y después la action con step-up. null = canceló la confirmación. */
export async function disconnectWhatsAppFlow(deps: {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  runStepUp: RunStepUpAction;
  disconnect: typeof disconnectWhatsApp;
  coexistence?: boolean;
}): Promise<ActionResult<{ cancelledMessages: number }> | StepUpFailure | null> {
  const ok = await deps.confirm(
    disconnectConfirmOptions({ title: WA_U1_COPY.disconnectTitle, message: WA_COPY.disconnectConfirm, coexistence: deps.coexistence })
  );
  if (!ok) return null;
  return deps.runStepUp(() => deps.disconnect());
}

/** Confirmación de desconectar el número de un profesional (D-WA2-4). */
export function practitionerDisconnectConfirm(row: Pick<WaPractitionerAccountRow, "practitionerName" | "coexistence">): ConfirmOptions {
  return disconnectConfirmOptions({
    title: WA2_PANEL_COPY.practitionerDisconnectTitle(row.practitionerName),
    message: WA_PRACTITIONER_ACCOUNT_COPY.ownerDisconnectConfirm,
    coexistence: row.coexistence,
    confirmLabel: WA2_PANEL_COPY.practitionerDisconnect,
  });
}

/**
 * El Titular desconecta el número de un profesional: `useConfirm` primero (CF5 H-E2E2-2: nunca adentro del `run`) y
 * después `disconnectWhatsApp({ accountId })` con step-up. null = canceló la confirmación.
 */
export async function disconnectPractitionerAccountFlow(deps: {
  row: Pick<WaPractitionerAccountRow, "accountId" | "practitionerName" | "coexistence">;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  runStepUp: RunStepUpAction;
  disconnect: typeof disconnectWhatsApp;
}): Promise<ActionResult<{ cancelledMessages: number }> | StepUpFailure | null> {
  if (!(await deps.confirm(practitionerDisconnectConfirm(deps.row)))) return null;
  return deps.runStepUp(() => deps.disconnect({ accountId: deps.row.accountId }));
}

/** Un switch: manda SOLO la clave tocada (la action rechaza un patch vacío). */
export function toggleWhatsAppSetting(
  update: typeof updateWhatsAppSettings,
  key: keyof WaSettingsInput,
  next: boolean
): Promise<ActionResult> {
  return update({ [key]: next });
}

/** Resultado de la prueba → texto a mostrar y si es error. */
export function testResultNotice(r: ActionResult<WaTestResult>): { tone: "ok" | "error"; text: string } {
  if (!r.ok) return { tone: "error", text: r.error };
  if (r.data.status === "SENT") return { tone: "ok", text: WA_U1_COPY.testSent(r.data.testsLeftToday) };
  return { tone: "error", text: `${waErrorLabel(r.data.errorCode) ?? "No se pudo enviar."} ${testsLeftCopy(r.data.testsLeftToday)}` };
}

/** Copy de cómo terminó la ventana de Meta. */
export function signupResultNotice(r: WaSignupResult, copy: { connected: string; connectedPartial: string } = WA_U1_COPY): { tone: "ok" | "error"; text: string } {
  if (r.kind === "done") return { tone: "ok", text: r.outcome.done ? copy.connected : copy.connectedPartial };
  if (r.kind === "cancelled") return { tone: "error", text: WA_U1_COPY.cancelled };
  if (r.kind === "no_phone") return { tone: "error", text: WA_U1_COPY.noPhone };
  return { tone: "error", text: r.error };
}

/**
 * ¿Se ofrece la coexistencia? Solo si el server la habilita (`coexistenceAvailable` = `WHATSAPP_SIGNUP_FEATURE`). Al
 * VOLVER a conectar una cuenta que estaba en coexistencia se repite la modalidad (si sigue habilitada): el número sigue
 * en la app, y conectarlo «nuevo» lo sacaría de ahí.
 */
export function reconnectCoexistence(account: Pick<WaAccountView, "coexistence"> | null, available: boolean): boolean {
  return available && account?.coexistence === true;
}

// ── Respuesta automática (D-WA2-13) ──────────────────────────────────────────────────────────────────────────

/**
 * Datos del consultorio para la vista previa: los mismos que usa el webhook al responder (`reply-internal.ts`
 * `loadReplyContext`). `phone`/`whatsapp` crudos: `{telefono}` se calcula con `contactForAutoReply` contra el número de
 * la cuenta, igual que en el server (nunca el mismo número). Lo trae `getWhatsAppPanel` (handoff a WA2-ACT/Z) o, mientras
 * tanto, nada: la vista previa sale con el nombre y sin contacto.
 */
export type WaAutoReplyPreview = {
  clinicName: string;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  turneroUrl: string | null;
};

/** El `autoReplyPreview` del panel (lo arma `readPanelTenant` de `lib/whatsapp-actions.ts`; null con el modo en off). */
export function panelAutoReplyPreview(panel: { autoReplyPreview?: WaAutoReplyPreview | null }): WaAutoReplyPreview | null {
  return panel.autoReplyPreview ?? null;
}

/** Contexto de `renderAutoReply` para la vista previa de UNA cuenta. */
export function autoReplyPreviewContext(
  data: WaAutoReplyPreview | null,
  account: Pick<WaAccountView, "displayPhone" | "verifiedName" | "coexistence">
): AutoReplyContext {
  return {
    clinicName: data?.clinicName?.trim() || account.verifiedName?.trim() || "tu consultorio",
    phone: data ? contactForAutoReply({ phone: data.phone, whatsapp: data.whatsapp }, { displayPhone: account.displayPhone }) : null,
    email: data?.email?.trim() || null,
    turneroUrl: data?.turneroUrl ?? null,
    coexistence: account.coexistence === true,
  };
}

/** Texto de un error de `validateAutoReply` (el mismo copy que devuelve la action). */
export function autoReplyErrorText(v: AutoReplyValidation): string | null {
  if (v.ok) return null;
  return v.error === "unknown_var" ? WA_AUTO_REPLY_COPY.errors.unknown_var(v.unknown ?? []) : WA_AUTO_REPLY_COPY.errors[v.error];
}

const normalizeDraft = (s: string | null | undefined) => (s ?? "").replace(/\r\n?/g, "\n").trim();

/**
 * Estado del borrador: conteo (code points, como el CHECK de M42c), validación, si cambió respecto de lo guardado y el
 * valor que viaja (`null` = el texto de siempre). `dirty` compara normalizado: un espacio al final no es un cambio.
 */
export function autoReplyDraftState(draft: string, saved: string | null | undefined) {
  const validation = validateAutoReply(draft);
  const count = [...normalizeDraft(draft)].length;
  return {
    count,
    over: count > AUTO_REPLY_MAX,
    validation,
    error: autoReplyErrorText(validation),
    dirty: normalizeDraft(draft) !== normalizeDraft(saved),
    value: validation.ok ? validation.value : null,
    canSave: validation.ok && normalizeDraft(draft) !== normalizeDraft(saved),
  };
}

/**
 * Inserta `{variable}` donde está el cursor (o reemplaza la selección). Devuelve el texto y dónde queda el cursor.
 * Suma un espacio antes si el carácter de la izquierda es una letra/dígito (así «escribinos{telefono}» no pasa).
 */
export function insertAutoReplyVar(text: string, selStart: number, selEnd: number, v: AutoReplyVar): { text: string; caret: number } {
  const len = text.length;
  const a = Math.max(0, Math.min(selStart, len));
  const b = Math.max(a, Math.min(selEnd, len));
  const before = text.slice(0, a);
  const sep = before.length > 0 && /[\p{L}\p{N}]$/u.test(before) ? " " : "";
  const token = `${sep}{${v}}`;
  return { text: before + token + text.slice(b), caret: a + token.length };
}

/** La vista previa: el borrador si valida; si no, lo guardado (no se muestra un texto que no se puede guardar). */
export function autoReplyPreviewText(draft: string, ctx: AutoReplyContext): string {
  const v = validateAutoReply(draft);
  return renderAutoReply(v.ok ? v.value : null, ctx);
}

export const AUTO_REPLY_VAR_LIST: readonly AutoReplyVar[] = AUTO_REPLY_VARS;

// ── Consentimiento por defecto (D-WA2-10) ────────────────────────────────────────────────────────────────────

/**
 * Lo que manda el botón de la tarjeta. Prender exige la casilla de la declaración tildada (la action lo vuelve a exigir:
 * `accept: true`); apagar no pide nada.
 */
export function consentDefaultRequest(next: boolean, accepted: boolean): { ok: true; input: Parameters<typeof setWhatsAppConsentDefault>[0] } | { ok: false; error: string } {
  if (!next) return { ok: true, input: { on: false } };
  if (!accepted) return { ok: false, error: WA_CONSENT_DEFAULT_COPY.acceptRequired };
  return { ok: true, input: { on: true, accept: true } };
}

// ── Números de los profesionales (D-WA2-4) ───────────────────────────────────────────────────────────────────

export function templatesTone(row: Pick<WaPractitionerAccountRow, "templatesApproved" | "templatesTotal">): "lime" | "soft" {
  return row.templatesTotal > 0 && row.templatesApproved >= row.templatesTotal ? "lime" : "soft";
}

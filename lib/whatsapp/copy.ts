/**
 * WA-P1 (T6, C-WA2) · Copy de la UI de WhatsApp (voseo rioplatense), client-safe. Un solo lugar para los textos que
 * comparten Configuración → WhatsApp, la sección del drawer del turno, la ficha del paciente y Plataforma.
 *
 * Los mapas son `Record<Unión, string>`: si M15 suma un valor y `types.ts` lo espeja, tsc obliga a darle etiqueta acá
 * (y `tests/unit/wa-p1-templates.test.ts` lo vuelve a chequear en runtime).
 *
 * Pendiente de Martin (C-WA9): el texto legal del consentimiento (`WA_CONSENT_TEXT`) lo revisa él antes del live.
 */
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
import type {
  WaAccountStatus,
  WaChannelBlockReason,
  WaErrorClass,
  WaMessageKind,
  WaMessageStatus,
  WaMessageTrigger,
  WaSetupStep,
  WaSkipReason,
  WaTemplateStatus,
} from "@/lib/whatsapp/types";

export const WA_ACCOUNT_STATUS_LABEL: Record<WaAccountStatus, string> = {
  SETUP: "Configurando",
  ACTIVE: "Conectado",
  REAUTH_REQUIRED: "Hay que volver a conectar",
  DISCONNECTED: "Desconectado",
};

export const WA_SETUP_STEP_LABEL: Record<WaSetupStep, string> = {
  TOKEN: "Autorizando la cuenta",
  SUBSCRIBED: "Recibiendo avisos de Meta",
  REGISTERED: "Número registrado",
  TEMPLATES: "Enviando las plantillas a revisión",
  DONE: "Listo",
};

export const WA_TEMPLATE_STATUS_LABEL: Record<WaTemplateStatus, string> = {
  NOT_SUBMITTED: "Sin enviar",
  PENDING: "En revisión de Meta",
  APPROVED: "Aprobada",
  REJECTED: "Rechazada",
  PAUSED: "Pausada por Meta",
  DISABLED: "Deshabilitada por Meta",
};

export const WA_MESSAGE_KIND_LABEL: Record<WaMessageKind, string> = {
  BOOKING_CREATED: "Turno agendado",
  BOOKING_MOVED: "Turno reprogramado",
  BOOKINGS_UPDATED: "Turnos actualizados",
  BOOKING_REMINDER: "Recordatorio",
  DOCUMENT_SHARED: "Documento",
  TEST: "Mensaje de prueba",
  REPLY: "Respuesta automática",
  BOOKING_CANCELLED: "Turno cancelado",
  BOOKINGS_CANCELLED: "Turnos cancelados",
};

export const WA_MESSAGE_TRIGGER_LABEL: Record<WaMessageTrigger, string> = {
  AUTO: "Automático",
  CRON: "Programado",
  MANUAL: "Enviado a mano",
  INBOUND: "Respuesta al paciente",
};

export const WA_MESSAGE_STATUS_LABEL: Record<WaMessageStatus, string> = {
  QUEUED: "En cola",
  SENDING: "Enviando",
  SENT: "Enviado",
  DELIVERED: "Entregado",
  READ: "Leído",
  FAILED: "No se pudo enviar",
  SKIPPED: "No se envió",
  CANCELLED: "Cancelado",
  EXPIRED: "Venció sin enviarse",
};

export const WA_CHANNEL_BLOCK_LABEL: Record<WaChannelBlockReason, string> = {
  // GA WA2 (D-WA2-1): el remitente puede ser el número del profesional del turno si el consultorio no tiene uno.
  no_account: "Ni el consultorio ni el profesional tienen WhatsApp conectado.",
  no_consent: "El paciente todavía no aceptó recibir avisos por WhatsApp.",
  revoked: "El paciente pidió no recibir avisos por WhatsApp.",
  invalid_phone: "El teléfono cargado no es un celular válido.",
  phone_changed: "El celular cambió desde que el paciente aceptó: hay que volver a pedirle el consentimiento.",
  template_pending: "La plantilla todavía no está aprobada por Meta.",
};

export const WA_SKIP_REASON_LABEL: Record<WaSkipReason, string> = {
  not_confirmed: "El turno no estaba confirmado.",
  no_patient: "El turno no tiene un paciente cargado.",
  no_consent: "El paciente no aceptó recibir avisos por WhatsApp.",
  revoked: "El paciente pidió no recibir avisos por WhatsApp.",
  invalid_phone: "El teléfono no es un celular válido.",
  phone_changed: "El celular cambió desde que el paciente aceptó.",
  too_soon: "Faltaba menos de una hora para el turno.",
  no_account: "No había un WhatsApp conectado (ni del consultorio ni del profesional).",
  template_pending: "La plantilla no estaba aprobada por Meta.",
  mode_changed: "Cambió el modo de WhatsApp del sistema.",
  document_changed: "El documento cambió o se dejó de compartir.",
  rescheduled: "El turno cambió de horario.",
  reactivated: "El turno se volvió a activar antes de enviar el aviso.",
};

/** Lo que ve el consultorio cuando falla un envío. Nunca el mensaje crudo de Meta. */
export const WA_ERROR_CLASS_LABEL: Record<WaErrorClass, string> = {
  retry: "WhatsApp no respondió. Se vuelve a intentar solo.",
  recipient: "No se le pudo entregar a ese número (puede que no tenga WhatsApp).",
  account: "Meta marcó un problema con la cuenta de WhatsApp del consultorio.",
  payment: "Falta cargar o actualizar el medio de pago en Meta.",
  template: `La plantilla no está disponible en Meta. Revisá su estado en ${pathHintText(PATH_HINTS.whatsapp)}.`,
  auth: "Hay que volver a conectar WhatsApp.",
};

/** Etiqueta del `errorCode` guardado (`clase:código`, `timeout`, `network`, `http:503`). */
export function waErrorLabel(errorCode: string | null | undefined): string | null {
  if (!errorCode) return null;
  const cls = errorCode.split(":")[0];
  if (cls in WA_ERROR_CLASS_LABEL) return WA_ERROR_CLASS_LABEL[cls as WaErrorClass];
  if (cls === "timeout" || cls === "network" || cls === "http") return WA_ERROR_CLASS_LABEL.retry;
  return "No se pudo enviar.";
}

/** Badge de la tarjeta del turno (WA-D21): texto + `aria-label`, nunca solo color. */
export const WA_REPLY_BADGE = {
  confirmed: { text: "Confirmó", ariaLabel: "El paciente confirmó el turno por WhatsApp" },
  cancelRequested: { text: "Pidió cancelar", ariaLabel: "El paciente avisó por WhatsApp que no puede ir" },
} as const;

/**
 * Copy compartido entre pantallas. ZF3 (revisor ZB): se borraron las claves que ninguna pantalla mostraba (`connect`,
 * `resume`, `sendTest`, `testLimit`, `switches`, `consentCheckboxSelf`: el panel de Configuración tiene su propio copy
 * en `WA_U1_COPY` y el portal en `WA_PORTAL_COPY`) y los botones dicen «Enviar», como el resto de la UI de WhatsApp.
 * «Enviar recordatorio por WhatsApp» deja claro que sale solo desde el número del consultorio, a diferencia de
 * «Compartir por WhatsApp» (el wa.me manual) que vive al lado en el drawer.
 */
export const WA_COPY = {
  sectionTitle: "WhatsApp",
  reconnect: "Volver a conectar",
  disconnect: "Desconectar WhatsApp",
  disconnectConfirm:
    "Se dejan de mandar avisos y se cancelan los mensajes en cola. El número sigue registrado en Meta y lo podés volver a conectar.",
  sendReminder: "Enviar recordatorio por WhatsApp",
  reminderCooldown: "Ya se mandó un recordatorio hace poco. Probá de nuevo en unos minutos.",
  historyTitle: "Historial de WhatsApp",
  historyEmpty: "Todavía no se mandó nada por WhatsApp para este turno.",
  staleReply: "El paciente respondió a un horario anterior.",
  dismissReply: "Descartar aviso",
  paymentChecklist: "Cargá un medio de pago en Meta: cada aviso entregado tiene un costo que cobra Meta, no nosotros.",
  consentCheckbox: "El paciente acepta recibir avisos de sus turnos por WhatsApp",
  shareByWhatsApp: "El paciente pidió recibirlo por WhatsApp",
  /** = `FAKE_META_TITLE` de `fake-graph-html.ts` (el E2E lo busca en el popup); lo fija `tests/unit/render/zf3-t6t7`. */
  simulatorTitle: "Simulador de Meta (solo desarrollo)",
} as const;

/**
 * Texto de consentimiento (versión `WA_CONSENT_VERSION` = `wa-2026-11-v2`, D-WA2-12). BORRADOR: lo revisa Martin
 * (C-WA9) antes de pasar a live; si cambia, sube la versión. Frente a la v1 suma «se cancelan» (el aviso de cancelación,
 * D-WA2-7) y «o del profesional que te atiende» (remitente por turno, D-WA2-1); la v1 sigue valiendo
 * (`isWaConsentVersionValid`). Copia literal en el turnero (`TURNERO_WA_CONSENT_TEXT` de
 * `components/booking/wizard/data-step.tsx`, paridad en `tests/unit/render/wa-u4-turnero.test.tsx`).
 */
export const WA_CONSENT_TEXT =
  "Vas a recibir por WhatsApp avisos de tus turnos (cuando se agendan, se reprograman, se cancelan y el día anterior) desde el número del consultorio o del profesional que te atiende. Los mensajes no incluyen datos de salud. Podés darte de baja cuando quieras respondiendo BAJA.";

/** Texto de la v1 (`wa-2026-10-v1`), para mostrar qué aceptó un paciente viejo. No se vuelve a ofrecer. */
export const WA_CONSENT_TEXT_V1 =
  "Vas a recibir por WhatsApp avisos de tus turnos (cuando se agendan, se reprograman y el día anterior) desde el número del consultorio. Los mensajes no incluyen datos de salud. Podés darte de baja cuando quieras respondiendo BAJA.";

/**
 * Declaración del consentimiento por defecto (D-WA2-10, versión `WA_CONSENT_DEFAULT_VERSION` = `wa-default-2026-11-v1`):
 * la acepta el Titular o un co-titular al prender «Avisos por WhatsApp activados por defecto». Literal del diseño
 * (§B «Consentimiento por defecto»); si cambia, sube la versión.
 */
export const WA_CONSENT_DEFAULT_DECLARATION =
  "Confirmo que el consultorio le informa a cada paciente, al cargarlo, que va a recibir avisos de sus turnos por WhatsApp y que puede darse de baja respondiendo BAJA.";

/** Tarjeta de Configuración › WhatsApp y pistas de la casilla pretildada (D-WA2-10/D-WA2-11). */
export const WA_CONSENT_DEFAULT_COPY = {
  title: "Avisos por WhatsApp activados por defecto",
  body: "Al cargar un paciente nuevo, la casilla de los avisos por WhatsApp aparece tildada con el texto a la vista. El paciente la puede destildar y darse de baja cuando quiera. No cambia nada de los pacientes que ya tenés cargados.",
  acceptLabel: "Acepto la declaración",
  turnOn: "Activar por defecto",
  turnOff: "Desactivar",
  onSince: (when: string) => `Activado el ${when}.`,
  acceptRequired: "Para activarlo tenés que aceptar la declaración.",
  /** «Editar paciente» con el estado NULL: no se pretilda (D-WA2-11), se avisa. Literal del diseño. */
  editHint: "El consultorio tiene los avisos activados por defecto: tildala si el paciente acepta",
  /** Una baja (REVOKED) nunca se pretilda: se explica por qué la casilla arranca destildada. */
  revokedNotPreset: "El paciente pidió no recibir avisos: la casilla no se tilda sola.",
} as const;

/** Coexistencia (D-WA2-6): el número sigue en la app WhatsApp Business. */
export const WA_COEXISTENCE_COPY = {
  optionLabel: "Seguir usando el número en la app WhatsApp Business",
  optionHint:
    "Los avisos salen por la API y vos seguís respondiendo desde la app. No se copian tus contactos ni tus conversaciones.",
  badge: "También en la app",
  /** Literal del diseño (§B «Embedded Signup con coexistencia»). */
  disconnectNote: "Para cortarlo también en la app: en WhatsApp Business entrá a Configuración, después a Cuenta y a Plataforma comercial.",
  autoReplyOffNote: "La respuesta automática arranca apagada: los mensajes los leés vos en la app.",
} as const;

/** Cuentas de profesionales (D-WA2-1/D-WA2-4) y la pestaña personal «Mi WhatsApp» (`?tab=mi-whatsapp`). */
export const WA_PRACTITIONER_ACCOUNT_COPY = {
  tabLabel: "Mi WhatsApp",
  title: "Tu número de WhatsApp",
  body: "Si el consultorio no tiene un número conectado, los avisos de tus turnos salen desde el tuyo.",
  /** Literal del diseño (§B «Quién conecta»): el consultorio tiene una cuenta ACTIVE. */
  clinicHasActive:
    "El consultorio tiene número propio: los avisos salen por ese número. El tuyo queda conectado como respaldo",
  clinicListTitle: "Números de los profesionales",
  clinicListEmpty: "Ningún profesional conectó su número.",
  ownerDisconnect: "Desconectar el número de este profesional",
  ownerDisconnectConfirm:
    "Se dejan de mandar avisos desde ese número y se cancelan sus mensajes en cola. El profesional lo puede volver a conectar.",
  scopeClinic: "Consultorio",
  scopePractitioner: "Profesional",
  fromAgendaLink: "Configurar mi WhatsApp",
} as const;

/** Respuesta automática editable (D-WA2-13). Las variables, en el orden de `AUTO_REPLY_VARS`. */
export const WA_AUTO_REPLY_COPY = {
  label: "Respuesta automática",
  hint: "Se manda cuando un paciente escribe al número, como máximo una vez por día. Dejala vacía para usar el texto de siempre.",
  vars: {
    consultorio: "Nombre del consultorio",
    telefono: "Teléfono de contacto (nunca este mismo número)",
    email: "Email de contacto",
    turnero: "Link para sacar turno",
  },
  errors: {
    too_long: "La respuesta puede tener hasta 600 caracteres.",
    control: "La respuesta tiene caracteres que WhatsApp no acepta.",
    unknown_var: (names: string[]) =>
      `No existe ${names.map((n) => `{${n}}`).join(", ")}. Podés usar {consultorio}, {telefono}, {email} y {turnero}.`,
  },
  preview: "Así la ve el paciente",
  restoreDefault: "Usar el texto de siempre",
} as const;

/**
 * Tipos del mail transaccional (IAM-0b, contrato C-IAM1: firmas congeladas).
 *
 * Puro y SIN `server-only` a propósito: lo importan los tests, las plantillas
 * (`templates.ts`, también pura) y la UI que muestre el estado de un envío
 * (EmailLog, IAM-4c). El envío en sí vive en `index.ts` (server-only).
 */

export type EmailKind =
  | "staff_invite"
  | "portal_invite"
  | "portal_magic_link"
  | "email_verification"
  | "password_reset"
  | "admin_password_reset"
  | "account_exists"
  | "welcome"
  // BO2 (back-office de Plataforma): los mails que manda el equipo de la plataforma, no un consultorio.
  | "tenant_activation" // alta asistida: el titular activa su acceso (BO2-A)
  | "platform_access_link" // Plataforma → Usuarios: link para activar o recuperar el acceso (BO2-C)
  | "support_access" // aviso al OWNER: soporte entró al consultorio (BO2-E, decisión 3)
  // BO5-A (cron): los manda un job, sin Actor.
  | "trial_reminder" // al OWNER: la prueba vence en 7/3/1 días o ya venció (BO-D1/2)
  | "platform_health_digest" // a los superadmins: resumen diario de /plataforma/salud
  // BO5-C (export): Plataforma solo PIDE el export; el titular lo descarga él.
  | "tenant_export_request" // al OWNER: «descargá el export de tus datos»
  // PL (plan §20.5, PL-1a deja los tipos; las plantillas son de PL-2). Ninguno lleva datos de pacientes.
  // 2FA (C-PL6, PL-2a): al propio usuario.
  | "two_factor_code" // código de verificación por email (login, step-up, alta del método)
  | "two_factor_changed" // aviso: se prendió/apagó un método o un superadmin reseteó la 2FA
  | "recovery_codes_used" // aviso: se usó un código de recuperación
  // Cobros (C-PL7..10, PL-2b/2c): al Titular y a quien tenga `account.billing`.
  | "billing_charge_created" // cargo nuevo del período
  | "billing_payment_received" // pago acreditado (MP o manual aprobado)
  | "billing_payment_rejected" // comprobante rechazado o pago de MP rechazado
  | "billing_past_due" // cuenta vencida (PAST_DUE)
  | "billing_price_change" // precio nuevo con vigencia (PL-D8)
  // Mensajes y leads (C-PL11, PL-2d).
  | "support_message_platform" // a PLATFORM_INBOX_EMAIL: mensaje nuevo de un consultorio
  | "support_reply_tenant" // al creador del hilo: Plataforma respondió
  | "lead_received" // a PLATFORM_INBOX_EMAIL: consulta nueva desde la landing
  | "lead_reply" // al lead: respuesta de Plataforma (sin respuesta automática, PL-D15)
  // FC-2d (T4, §24.5): al paciente con portal vinculado, «tenés un documento nuevo». SIN título ni contenido clínico:
  // el mail lo puede leer cualquiera con acceso al buzón; lo clínico se ve solo dentro del portal, con sesión.
  | "portal_document"
  // T4-Y (T5a, decisión de Martin 22-oct): al mismo paciente, «un documento que te compartieron ya no está porque fue
  // modificado; pedilo de nuevo». Sale cuando anular una ficha (raíz o enmienda) revoca su documento compartido. Mismas
  // reglas que `portal_document`: sin título, sin motivo de anulación, sin nada clínico.
  | "portal_document_revoked"
  // T5 (TP-2d, C-TP9): al paciente, el link de pago que generó el consultorio. SIN concepto ni datos clínicos (TP-D27):
  // el concepto lo escribe el staff a mano y puede ser clínico; el mail lo lee cualquiera con acceso al buzón.
  | "payment_link"
  // T6 (MPS-3c, C-MPS12): Mercado Pago de la suscripción, al Titular y a «Planes y pagos». Solo montos, fechas y plan.
  | "billing_debit_activated" // el débito automático quedó autorizado
  | "billing_debit_failed" // MP rechazó un débito del período
  | "billing_cancel_scheduled" // el consultorio pidió la baja (acceso hasta el fin del período)
  | "billing_cancelled" // la baja se aplicó: solo lectura
  | "billing_plan_change" // cambio de plan programado / aplicado / no aplicado / subida
  // HD-11 (PV): el titular canceló el débito automático desde Mercado Pago. Kind propio: antes se reusaba
  // `billing_debit_failed` sin fecha (decía «No pudimos debitar», falso) y `buildMail` lo descartaba.
  | "billing_debit_cancelled"
  // CF2 (§29, D-CF2-11): al profesional del turno, «Nuevo turno online» (si prendió el aviso por mail en Configuración ›
  // Mi agenda). Solo «Juan P.», día, hora, duración y sede: sin servicio (puede ser clínico), DNI, teléfono ni notas.
  | "booking_created_pro"
  // PP (§33, K-MAIL): al PACIENTE, con la marca del consultorio (D-PP-21). Sin PHI (C-PP6): fecha, hora, consultorio,
  // profesional (nombre público), sede y dirección; nunca servicio, diagnóstico, notas, plan ni documentos.
  | "booking_confirmed_patient" // turno confirmado: link de gestión, calendario, plazos (R7, R9/R11)
  | "booking_rescheduled_patient" // turno reprogramado: link nuevo, el viejo murió (R3)
  | "booking_cancelled_patient" // turno cancelado por el paciente o el consultorio, con el reintegro exacto (R5)
  | "booking_reminder_patient" // recordatorio de 24 h (cron diario, G2)
  | "booking_day_reminder_patient" // aviso del mismo día (cron horario, G2)
  // PP (C-PP2, PP0-d): código de 6 a 8 números del portal, con la marca de la plataforma. El código nunca va en el asunto.
  | "portal_code"
  // BC3 (C-AUS8, AUS-MAIL): al PACIENTE, el cargo por ausencia (con o sin link de MP). Sin PHI: horario del turno, tipo
  // del cargo y centavos; nunca servicio, profesional, diagnóstico ni nombre.
  | "booking_fee_patient"
  // BC4 (C-ARC8): al paciente, «Diste de baja tu cuenta». Sin consultorios ni fichas.
  | "portal_account_archived"
  // CF6c (C-SUP2/C-SUP6/C-SUP7, ADR-054): supresión a pedido del titular. Sin PHI: el link (credencial) va solo en el cuerpo;
  // el resultado nombra solo los consultorios que conservan; la constancia lleva ids y fecha. Plantillas: templates-privacy.ts.
  | "privacy_erasure_confirm" // a UserProfile.email (nunca al leadEmail): link de confirmación, 72 h, un uso
  | "privacy_erasure_done" // al paciente, a la dirección capturada antes de borrar la cuenta: qué se suprimió y qué se conserva
  | "privacy_erasure_platform" // a PLATFORM_INBOX_EMAIL: «Supresión ejecutada» con requestId, userId y fecha
  // CF6c (C-LEG3, P0C-12): aviso de 15 días de los legales nuevos a cada cuenta (staff y portal), `entity: "LegalNotice"`.
  // Sin datos de pacientes ni del consultorio: la versión, la fecha de vigencia y los links. Plantilla: templates-legal.ts.
  | "legal_update_notice"
  // GA SET-3A (C-SET20): seguridad de la cuenta, al propio usuario (`tenantId: null`, `entity: "UserProfile"`). Sin datos de
  // pacientes ni de ningún consultorio; el email nuevo va enmascarado en los mails al buzón viejo. Plantillas:
  // templates-account.ts.
  | "password_changed" // al email de la cuenta: cambió la contraseña (pantalla o link de recuperación)
  | "email_change_confirm" // al email NUEVO: el link para confirmar (con la sesión de la cuenta)
  | "email_change_requested" // al email ACTUAL: alguien pidió cambiarlo (libre o tomado, mismo texto)
  | "email_change_blocked" // al email pedido que ya tiene cuenta: «no cambió nada»
  | "email_changed"; // a los dos: el cambio se confirmó (dos textos)

/**
 * Por dónde salió (o no) un mail:
 *  - resend   Production (o el opt-in explícito de dev, ver `transport.ts`).
 *  - mailpit  dev con `EMAIL_TRANSPORT=mailpit`: buzón local, no sale de la máquina.
 *  - log      no sale: Preview, dev/test, Production sin configurar o Mailpit caído.
 *  - blocked  no sale y es un ERROR: Production con un link a localhost.
 */
export type EmailTransportName = "resend" | "mailpit" | "log" | "blocked";

export type RenderedEmail = { subject: string; html: string; text: string };

export type SendEmailInput = RenderedEmail & {
  kind: EmailKind;
  to: string;
  tenantId?: string | null; // para EmailLog (IAM-1)
  entity?: string | null; // p. ej. "Invitation"
  entityId?: string | null;
  fromName?: string | null; // «Consultorio X» → "Consultorio X vía {BRAND_NAME} <EMAIL_FROM>"
  replyTo?: string | null;
  actorId?: string | null;
};

/**
 * `reason` (cuando `ok: false`) es uno de `EmailNotSentReason` (`transport.ts`).
 * El contrato lo deja en `string` para que EmailLog lo guarde tal cual.
 * `skipped: true` = el ENTORNO decidió no mandar (log, Mailpit caído): no es un
 * rechazo del proveedor y no hay que mostrarlo como "falló el envío".
 */
export type SendEmailResult =
  | { ok: true; transport: EmailTransportName; providerId: string | null }
  | {
      ok: false;
      transport: EmailTransportName;
      skipped: boolean;
      reason: string;
      status?: number;
      /**
       * OPS-1a: el `name` del body de error de Resend (`validation_error`, `invalid_from_address`, …), solo cuando vino
       * y tiene forma de identificador. Antes se descartaba y en prod solo quedaba `provider_error` a secas, sin forma
       * de saber si era el dominio, la key o el remitente. Nunca el `message` (puede repetir el destinatario).
       */
      errorName?: string;
      /**
       * PP-W3F4 (M3 del revisor de W3): segundos del `Retry-After` de un 429 de Resend, solo si vino. Antes `dispatch` lo
       * descartaba y quien manda en lote (los avisos al paciente) no podía esperar lo que pide Resend antes de reintentar.
       */
      retryAfterSec?: number;
    };

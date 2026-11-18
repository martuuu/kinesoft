/**
 * CF6c · SUP-SCOPE (W1) · supresión a pedido del titular (ADR-054, Ley 25.326 art. 16; M39 `cf6_supresion`).
 * Tipos, constantes y el zod del `result` del pedido. Contratos: C-SUP1 (alcance y rechazos), C-SUP3 (lista cerrada «ficha
 * sin HC ni plata»), C-SUP4 paso 10 (centinelas del ticket), C-SUP12 (flag), S12 (`scopeHash`) y la forma de `result` de
 * §C.2, más las enmiendas P0C-8 y P0C-14 de `wip-20/cf6-design-sup-leg.md`.
 *
 * PURO y sin imports de servidor (solo zod): lo pueden importar la UI de Plataforma (SUP-UI), el portal (SUP-UI-PORT), las
 * plantillas de mail (SUP-TOK) y los módulos `-internal`. La lectura del alcance vive en `patient-erasure-scope-internal.ts`
 * y el hash en `patient-erasure-logic.ts` (usa `node:crypto`: la UI no lo importa).
 *
 * PHI: nada de lo que se define acá lleva nombre, DNI, email, teléfono ni domicilio del paciente. El `result` (zod
 * `.strict()`) acepta solo ids con forma de id, enums y conteos: una clave o un texto libre lo rechaza y revierte la tx.
 */
import { z } from "zod";

// ─── Estados del pedido (M39, CHECK `PatientErasureRequest_status_check` / `_identity_check` / `_closed_check`) ────────

export const ERASURE_STATUSES = ["OPEN", "AWAITING", "CONFIRMED", "EXECUTED", "CLOSED"] as const;
export type ErasureStatus = (typeof ERASURE_STATUSES)[number];
/** Los vivos: los que cuentan para los únicos parciales `_userId_live_key` / `_threadId_live_key`. */
export const ERASURE_LIVE_STATUSES = ["OPEN", "AWAITING", "CONFIRMED"] as const satisfies readonly ErasureStatus[];

export const ERASURE_IDENTITY_VIA = ["EMAIL_LINK", "PORTAL_SESSION"] as const;
export type ErasureIdentityVia = (typeof ERASURE_IDENTITY_VIA)[number];

/** Motivos de cierre (literal del CHECK `PatientErasureRequest_closed_check`). */
export const ERASURE_CLOSE_REASONS = [
  "not_confirmed",
  "expired",
  "staff_account",
  "withdrawn",
  "duplicate",
  "account_restored",
] as const;
export type ErasureCloseReason = (typeof ERASURE_CLOSE_REASONS)[number];

/**
 * C-SUP2 (constantes del link de confirmación, para SUP-TOK / SUP-PUB / SUP-PLAT). La base acota `confirmSends` a 0..3,
 * `confirmAttempts` a 0..10 y el vencimiento a ≤ 7 días (`_counters_check`, `_token_check`).
 */
export const ERASURE_CONFIRM_TTL_MS = 72 * 60 * 60_000;
export const ERASURE_CONFIRM_MAX_SENDS = 3;
export const ERASURE_CONFIRM_RESEND_COOLDOWN_MS = 60_000;
export const ERASURE_CONFIRM_MAX_ATTEMPTS = 10;

// ─── Ticket (P0C-14: los usan SUP-PORT al crear el hilo y SUP-ERASE al limpiarlo, C-SUP4 paso 10) ─────────────────────

/** Asunto del hilo LEAD con origen PRIVACY: el del pedido nacido en el portal y el que queda después de la limpieza. */
export const ERASURE_THREAD_SUBJECT = "Privacidad · Pedido de supresión";
/** `SupportThread.leadName` después de la limpieza (el CHECK de LEAD exige 1..120 caracteres). */
export const ERASURE_SENTINEL_LEAD_NAME = "Titular suprimido";
/** `SupportThread.leadEmail` después de la limpieza (3..254; `.invalid` es TLD reservado, RFC 2606: nunca entrega). */
export const ERASURE_SENTINEL_LEAD_EMAIL = "suprimido@privacidad.invalid";
/** Cuerpo de cada `SupportMessage` del hilo después de la limpieza. */
export const ERASURE_SENTINEL_MESSAGE = "[Mensaje suprimido a pedido del titular]";
/** Cuerpo de cada `SupportTicketNote` del hilo después de la limpieza. */
export const ERASURE_SENTINEL_NOTE = "[Nota suprimida]";
/**
 * Mensaje PLATFORM final que inserta SUP-ERASE en el hilo (C-SUP4 paso 10: «sin datos personales»). Default de SUP-SCOPE
 * (el contrato no fija el texto): solo dice qué pasó, sin conteos ni consultorios.
 */
export const ERASURE_FINAL_THREAD_MESSAGE = "Ejecutamos la supresión de datos pedida por el titular. Este pedido queda cerrado.";

// ─── C-SUP3 · lista cerrada ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Códigos de C-SUP3, en el orden de la tabla del contrato (es el orden canónico de `reasons`). Una ficha se BORRA solo si
 * ninguno aplica. `TERMS_PENDING` no es evidencia: lo agrega el clasificador cuando la ficha sería borrable y el flag de
 * C-SUP12 está apagado.
 */
export const ERASURE_REASONS = [
  "CLINICAL_NOTE",
  "DOCUMENT",
  "SUMMARY",
  "GRANT",
  "PROGRAM",
  "EVA",
  "FILE",
  "CASE",
  "LEGACY_TEXT",
  "EXERCISE_SHARE",
  "ATTENDED",
  "CHARGE",
  "FEE",
  "PAYMENT",
  "BOOKING_PAID",
  "INSURER",
  "TERMS_PENDING",
] as const;
export type ErasureReason = (typeof ERASURE_REASONS)[number];

/** Las 16 que salen de la base (todas menos el flag). */
export const ERASURE_EVIDENCE_REASONS = ERASURE_REASONS.filter(
  (r): r is Exclude<ErasureReason, "TERMS_PENDING"> => r !== "TERMS_PENDING"
);
export type ErasureEvidenceReason = Exclude<ErasureReason, "TERMS_PENDING">;

/** Categoría de C-SUP3 (para el motivo genérico del mail y de la tarjeta: Ley 26.529 / registros de cobro / flag). */
export const ERASURE_REASON_KIND: Record<ErasureReason, "HC" | "MONEY" | "FLAG"> = {
  CLINICAL_NOTE: "HC",
  DOCUMENT: "HC",
  SUMMARY: "HC",
  GRANT: "HC",
  PROGRAM: "HC",
  EVA: "HC",
  FILE: "HC",
  CASE: "HC",
  LEGACY_TEXT: "HC",
  EXERCISE_SHARE: "HC",
  ATTENDED: "HC",
  CHARGE: "MONEY",
  FEE: "MONEY",
  PAYMENT: "MONEY",
  BOOKING_PAID: "MONEY",
  INSURER: "MONEY",
  TERMS_PENDING: "FLAG",
};

/**
 * Etiqueta corta por código para la tarjeta de Plataforma (C-SUP11 «Ver alcance»). Sin datos del paciente.
 * CF6c ZF1 (ZB-10, W3-REV-6): los mismos 17 textos que `REASON_TEXT` de la tarjeta, con su vocabulario: «ficha» es el
 * paciente (el veredicto), así que la HC son «fichas clínicas», lo compartido son los «documentos» del portal y el texto
 * suelto vive en los «datos del paciente». Antes divergía de la tarjeta («Tiene fichas compartidas», «en la ficha»).
 */
export const ERASURE_REASON_LABEL: Record<ErasureReason, string> = {
  CLINICAL_NOTE: "Tiene fichas clínicas",
  DOCUMENT: "Tiene documentos compartidos con el paciente",
  SUMMARY: "Tiene un diagnóstico cargado",
  GRANT: "Su historia clínica se compartió con otro profesional",
  PROGRAM: "Tiene un plan de tratamiento",
  EVA: "Tiene registros de dolor (EVA)",
  FILE: "Tiene archivos en la historia clínica",
  CASE: "Tiene un caso clínico",
  LEGACY_TEXT: "Tiene notas o diagnóstico en los datos del paciente",
  EXERCISE_SHARE: "Tiene ejercicios compartidos",
  ATTENDED: "Tiene turnos atendidos o pasados sin cerrar",
  CHARGE: "Tiene cobros online",
  FEE: "Tiene cargos por ausencia",
  PAYMENT: "Tiene pagos registrados",
  BOOKING_PAID: "Tiene turnos cobrados",
  INSURER: "Tiene turnos facturados a la obra social",
  TERMS_PENDING: "No tiene historia clínica ni cobros, pero el borrado de fichas todavía no está habilitado",
};

/** Veredicto de la vista previa (el `result` lo guarda como `ERASED` / `RETAINED`). */
export type ErasureVerdict = "ERASE" | "RETAIN";
export type ErasureOutcome = "ERASED" | "RETAINED";

// ─── C-SUP1 · rechazos ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * - `not_found`: la cuenta no existe (C-SUP1 a).
 * - `staff`: superadmin o con cualquier `Membership` (C-SUP1 b; mismo criterio que `archivePatientAccount`).
 * - `staff_history`: tiene `Practitioner` o `SupportSession` (C-SUP1 c; las dos son RESTRICT hacia `UserProfile`).
 * SUP-PLAT cierra los dos últimos con `closeReason = 'staff_account'`.
 */
export type ErasureRefusal = "not_found" | "staff" | "staff_history";

export const ERASURE_COPY = {
  /** C-SUP1 (b) literal. */
  staff: "Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía.",
  /** C-SUP1 (c): mismo criterio que (b) para quien ve la tarjeta (default de SUP-SCOPE). */
  staffHistory: "Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía.",
  /** C-SUP1 (a) (default de SUP-SCOPE). */
  notFound: "No encontramos esa cuenta.",
  /** C-SUP1 (d) (default de SUP-SCOPE). */
  notConfirmed: "El titular todavía no confirmó el pedido.",
  /** C-SUP4 paso 7 literal. */
  scopeChanged: "El alcance cambió desde la vista previa: revisalo de nuevo.",
  /** C-SUP4 (23503, P0001, 40P01, 55P03) literal. */
  busy: "Hay actividad sobre esa cuenta en este momento. Probá de nuevo en un minuto.",
} as const;

export const ERASURE_REFUSAL_COPY: Record<ErasureRefusal, string> = {
  not_found: ERASURE_COPY.notFound,
  staff: ERASURE_COPY.staff,
  staff_history: ERASURE_COPY.staffHistory,
};

// ─── Alcance (vista previa y clasificación bajo lock) ───────────────────────────────────────────────────────────────

/** Una ficha en alcance. `patientId` es un id (no PHI); nunca nombre, DNI ni contacto. */
export type ErasureScopeRecord = {
  tenantId: string;
  /** Nombre del CONSULTORIO (C-SUP8: lo que ve Plataforma y lo que nombra el mail de C-SUP7). */
  tenantName: string;
  patientId: string;
  /** `LINKED` = `Patient.userId = U`; `UNLINKED` = rastro `portalUnlinkedUserId = U` con la ficha sin cuenta. */
  link: "LINKED" | "UNLINKED";
  verdict: ErasureVerdict;
  /** Códigos de C-SUP3 en el orden canónico de `ERASURE_REASONS`; `[]` ⇔ `ERASE`. */
  reasons: ErasureReason[];
  /** Turnos de la ficha (todos) y los que liberan cupo (PENDING / CONFIRMED con `scheduledFor >= now`). */
  bookings: number;
  futureBookings: number;
};

export type ErasureScope = {
  userId: string;
  /** Con rechazo, `records = []`: C-SUP1 no lee fichas de una cuenta que no se suprime. */
  refusal: ErasureRefusal | null;
  /** `UserProfile.archivedAt IS NOT NULL` (S3: si no lo está, la ejecución la archiva antes). No entra al hash. */
  accountArchived: boolean;
  /** C-SUP12: el flag con el que se clasificó (`TENANT_RECORD_ERASURE_ENABLED`). */
  eraseRecords: boolean;
  records: ErasureScopeRecord[];
  /** S12: sha256 hex del alcance canónico (`erasureScopeHash`). */
  scopeHash: string;
};

/** Lo que puede salir hacia la UI de Plataforma (C-SUP8): sin `patientId` ni el tipo de vínculo. */
export type PublicErasureScopeRecord = Omit<ErasureScopeRecord, "patientId" | "link">;
export type PublicErasureScope = Omit<ErasureScope, "records"> & { records: PublicErasureScopeRecord[] };

// ─── `result` del pedido (§C.2; zod `.strict()`) ────────────────────────────────────────────────────────────────────

/** Tope del CHECK `PatientErasureRequest_executed_check`: `octet_length(result::text) <= 16384`. */
export const ERASURE_RESULT_MAX_BYTES = 16_384;

const count = z.number().int().min(0).max(1_000_000);
/** Un id con forma de id (cuid / uuid / los de test): ningún texto libre entra al `result`. */
const idLike = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const erasureResultRecordSchema = z
  .object({
    tenantId: idLike,
    outcome: z.enum(["ERASED", "RETAINED"]),
    reasons: z.array(z.enum(ERASURE_REASONS)).max(ERASURE_REASONS.length),
    bookings: count,
    futureBookings: count,
  })
  .strict();

export const erasureResultSchema = z
  .object({
    v: z.literal(1),
    account: z.object({ addresses: count, devices: count, linkRequests: count }).strict(),
    records: z.array(erasureResultRecordSchema).max(100),
    scrubbed: z
      .object({ auditEvents: count, notifications: count, emailLogs: count, importRows: count, threads: count })
      .strict(),
  })
  .strict();

export type ErasureResultRecord = z.infer<typeof erasureResultRecordSchema>;
export type ErasureResult = z.infer<typeof erasureResultSchema>;

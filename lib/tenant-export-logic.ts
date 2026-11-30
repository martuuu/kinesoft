/**
 * Export completo del consultorio (BO5-C, plan §19.5; BO-D4 de §19.10): la parte PURA.
 *
 * Sin DB, sin `next/*`, sin `process.env`: la usan `lib/tenant-export-internal.ts` (server-only, las queries),
 * `app/api/consultorio/export/route.ts` y `lib/platform-export-request.ts`, y se testea en TZ=UTC y TZ=AR
 * (tests/unit/tenant-export-logic.test.ts).
 *
 * Qué decide este módulo:
 *  - **a qué consultorio** se le baja el export (`chooseExportTenant`): solo a uno donde la sesión es OWNER
 *    aceptado y habilitado, TAMBIÉN si está suspendido o dado de baja (BO-D4: la lectura nunca se bloquea y el
 *    titular se lleva sus datos). ADMIN no: el export completo es la vía más corta para sacar PHI en bloque y la
 *    decisión de llevársela es del titular. Soporte nunca (lo corta la ruta antes de llegar acá).
 *  - **qué columnas** salen de cada tabla (`EXPORT_FIELDS`): es una ALLOWLIST a propósito. Con un `select`
 *    explícito una columna nueva del schema no aparece sola en el archivo; hay que decidir que sale.
 *  - el nombre del archivo y la forma del JSON (`manifest` + `data`).
 *
 * Por qué JSON y no un ZIP de CSVs: no hay lib de zip en package.json y la regla de la ola es no sumar
 * dependencias. Un único JSON además conserva tipos (fechas ISO, montos en centavos, Json anidado) y no tiene el
 * problema de inyección de fórmulas de un CSV abierto en Excel (no hay celdas): por eso acá no hay `csvCell`.
 */
import type { Role } from "@prisma/client";
import { toARDateKey } from "@/lib/datetime-ar";
import { BRAND_NAME } from "@/lib/brand";
import { canExportTenantData } from "@/lib/capabilities";

/** Versión del formato. Se sube si cambia la forma de `data` (no por sumar una columna a la allowlist). */
export const TENANT_EXPORT_VERSION = 1;

/**
 * Filas por página (cursor por id). Cada página es una transacción corta propia: una sola tx para todo el
 * consultorio chocaba con el timeout default de Prisma (5 s) y retenía una conexión del pool todo el export.
 */
export const TENANT_EXPORT_PAGE_SIZE = 1000;

/** Meses de auditoría que entran (el log completo puede ser enorme y casi todo es ruido de lecturas). */
export const TENANT_EXPORT_AUDIT_MONTHS = 12;

/** 3 por hora por consultorio: un export legítimo se baja una vez; más es un script o una sesión robada. */
export const TENANT_EXPORT_RATE_LIMIT = { limit: 3, windowMs: 60 * 60_000 } as const;

/**
 * Columnas que salen por entidad. EXCLUIDAS a propósito (y por qué):
 *  - `Tenant.statusReason`, `seatLimitOverride`: notas y cupos internos de Plataforma.
 *  - `Practitioner.userId`, `Patient.userId` (cuenta del portal), `SupportSession.superadminId`: ids de la cuenta
 *    de Auth (Supabase), que no sirven fuera de la app («sin datos de Auth»). Del equipo sale nombre y email (de
 *    `UserProfile`). EXCEPCIÓN: `team.userId` sí sale, porque es lo único que permite saber quién es el `actorId`
 *    de cada fila de `auditEvents`; es un id opaco, no un secreto (nada de contraseñas, proveedores ni sesiones).
 *  - `Booking.idempotencyKey`, `TreatmentProgram.idempotencyKey`, `ClinicalNote.idempotencyKey`: claves internas de
 *    reintento.
 *  - `Payment.rawPayload`: respuesta cruda de Mercado Pago (datos del pagador y del medio de pago de MP).
 *  - T5 (TP-2g, C-TP11): de `OnlineCharge` no salen `publicToken` (el link sigue sirviendo para pagar: fuera de
 *    la app sería un link de cobro suelto), `rawPayload` (crudo de MP), `idempotencyKey`, `preferenceId` ni
 *    `checkoutUrl` (la preferencia viva de MP). De `MpAccount` no sale `webhookRef` (la llave opaca que identifica la
 *    cuenta en el webhook) ni `publicKey`, y `MpCredential` no se exporta NUNCA (tokens sellados, SERVICE_ONLY). La
 *    política del turnero (`BookingPaymentPolicy`) es configuración, no datos: queda afuera como el resto de Ajustes.
 *  - `PatientFile.storageKey`: la ruta en el bucket. Los binarios no viajan (ni URLs firmadas): solo metadatos.
 *  - T4 FC-2i (C-FC7): `PatientDocument.pdfStorageKey`, `Tenant.logoStorageKey` y `Practitioner.signatureStorageKey`,
 *    por lo mismo (rutas del bucket). Del documento compartido sale el `snapshot` (el contenido que vio el paciente) y
 *    los sha256 para verificar el PDF; no salen `sourceDigest` (huella interna de «desactualizada») ni
 *    `idempotencyKey`. `TenantDiagnosis.searchText` es derivado del título. `DiagnosisFavorite` no se exporta
 *    (preferencia por usuario, como `Favorite`), y el catálogo CIE-11 (`DiagnosisCode`) es global, no del consultorio.
 *  - `AuditEvent.ip/userAgent`, `SupportSession.ip/userAgent`: datos de red de cada persona, no del consultorio.
 *  - `Invitation` entera (tokens), `EmailLog`, `Notification`, `DismissedReminder`, `Favorite`, `UserPreferences`
 *    (preferencias de UI por usuario), `PatientTenantLink` (puede apuntar a pacientes cuyo consultorio «casa» es
 *    otro: sacaría ids ajenos), `TenantSlugAlias` y `PlatformAuditEvent` (de Plataforma).
 */
export const EXPORT_FIELDS = {
  tenant: [
    "id", "slug", "name", "legalName", "taxId", "timezone", "currency", "plan", "subscriptionStatus", "trialEndsAt",
    "vertical", "status", "statusChangedAt", "publicBookingEnabled", "sharedPatientView", "businessHoursStart",
    "businessHoursEnd", "agendaSlotMinutes", "phone", "whatsapp", "publicEmail", "onboardingCompletedAt",
    "createdAt", "updatedAt",
  ],
  locations: [
    "id", "name", "address", "addressLine2", "city", "province", "postalCode", "lat", "lng", "phone", "isPrimary",
    "active", "sortOrder", "createdAt", "updatedAt",
  ],
  rooms: ["id", "locationId", "name", "kind", "capacity", "active", "sortOrder", "createdAt", "updatedAt"],
  // BC4 M34 (C-ARC4 (e), ARC-FILE): el export completo trae TAMBIÉN lo archivado, con cuándo y quién lo archivó (en la
  // app lo archivado no se borra: sin estas columnas el archivo mostraba como vivo algo que el consultorio sacó de uso).
  // `archivedByUserId` y los `*UserId` de BC4 son ids opacos del equipo (cruzan con `team.userId`, como `actorId`).
  services: [
    "id", "practitionerId", "name", "durationMin", "priceCents", "description", "color", "maxConcurrent",
    "practiceId", "discipline", "archivedAt", "archivedByUserId",
  ],
  insurers: [
    "id", "name", "copagoCents", "fixedFeeCents", "isParticular", "active", "notes", "payerId", "createdAt",
    "updatedAt", "archivedAt", "archivedByUserId",
  ],
  payerPlans: ["id", "payerId", "name", "slug", "archivedAt", "createdAt", "updatedAt"],
  team: ["id", "userId", "role", "invitedAt", "acceptedAt", "disabledAt", "archivedAt", "archivedByUserId"],
  practitioners: ["id", "licenseNumber", "honorific", "specialty", "bio", "yearsExp", "createdAt"],
  practitionerSchedules: [
    "id", "practitionerId", "locationId", "roomId", "dow", "startMin", "endMin", "validFrom", "validUntil",
    "createdAt", "updatedAt",
  ],
  scheduleExceptions: [
    "id", "practitionerId", "date", "kind", "ranges", "reason", "createdById", "createdAt", "updatedAt",
    "archivedAt", "archivedByUserId",
  ],
  // BC4 M34: el bloqueo ya era soft (`deletedAt`); M34 suma quién lo quitó.
  timeBlocks: [
    "id", "practitionerId", "locationId", "roomId", "startsAt", "endsAt", "allDay", "reason", "groupId",
    "createdById", "createdAt", "updatedAt", "deletedAt", "deletedByUserId",
  ],
  practitionerServices: [
    "id", "practitionerId", "serviceId", "enabled", "durationMin", "visibility", "minLeadMinutes", "maxLeadDays",
    "concurrencyOverride", "maxConcurrent", "notifyOnBooking", "createdAt", "updatedAt",
  ],
  practitionerPayers: ["id", "practitionerId", "insurerId", "active", "createdAt"],
  practitionerSpecialties: ["id", "practitionerId", "specialtyId"],
  // CF2 P.3 (M21, D-CF2-18): reglas de reparto de %, vigentes y cerradas (el historial es lo que explica la caja de
  // meses pasados). Todas las columnas menos `tenantId` (implícito, como en el resto). `createdById`/`closedById` son
  // ids opacos del equipo (cruzan con `team.userId`, como `auditEvents.actorId`).
  practitionerRevenueShares: [
    "id", "giverPractitionerId", "receiverPractitionerId", "shareBps", "appliesManual", "appliesOnline",
    "appliesInsurer", "effectiveFrom", "effectiveTo", "createdById", "closedById", "createdAt",
  ],
  // BC1 M30 (IMP-PAT): sexo, contactos extra y el rastro del import (lote que la creó, origen externo con su id,
  // auto-asignación pendiente y «Import deshecho»). `importBatchId` es un id opaco: los lotes son staging con PHI que se
  // purga (`PatientImportBatch`/`PatientImportRow` no se exportan); el id alcanza para agrupar «vinieron juntos».
  patients: [
    // HF-PASS (M42e): `passport` (opcional, aparte del DNI) va junto a `documentId`.
    "id", "assignedPractitionerId", "firstName", "lastName", "email", "phone", "dateOfBirth", "documentId", "passport", "notes",
    "diagnosisTitle", "diagnosisNote", "archivedAt", "createdAt", "updatedAt",
    "sex", "otherPhones", "otherEmails", "importBatchId", "externalSource", "externalId", "autoAssignOnFirstBooking",
    "archivedReason",
    // BC4 M34 (C-ARC8): quién archivó la ficha y el rastro del desvínculo del portal (cuenta del paciente que se dio de
    // baja o ficha archivada). `portalUnlinkedUserId` es el id opaco de la cuenta que ESTABA vinculada: a diferencia de
    // `Patient.userId` (vínculo vivo, fuera a propósito), es historia de la ficha y sin él el export no explica por qué
    // una ficha con portal dejó de tenerlo. No es un secreto ni da acceso a nada (Pregunta abierta ARC-FILE-H3).
    "archivedByUserId", "portalUnlinkedUserId", "portalUnlinkedAt",
    // CF6d M40 (C-QF-NOTE6, ADR-055): la «Nota del consultorio» (interna, no clínica) con su sello: quién la editó por
    // última vez y cuándo (`officeNoteUpdatedByUserId` es un id opaco del equipo: cruza con `team.userId`). Es dato del
    // consultorio y sale en su export completo; NO sale en ningún otro export (CSV de pacientes, ICS, HC, documentos).
    "officeNote", "officeNoteUpdatedAt", "officeNoteUpdatedByUserId",
  ],
  coverages: [
    "id", "patientId", "insurer", "insurerId", "payerPlanId", "planName", "memberId", "copagoCents", "validUntil",
  ],
  emergencyContacts: ["id", "patientId", "name", "relation", "phone"],
  patientShares: ["id", "patientId", "practitionerId", "sharedById", "sharedAt"],
  patientChangeRequests: [
    "id", "patientId", "changes", "status", "decidedById", "decidedAt", "createdAt", "updatedAt",
  ],
  bookings: [
    "id", "patientId", "practitionerId", "serviceId", "locationId", "roomId", "programId", "sessionId", "seriesId",
    "scheduledFor", "durationMin", "status", "paymentStatus", "copagoCents", "copagoPaidAt", "insurerPaidAt",
    // T5 (TP-2g): medio y quién cobró (M12) y la seña online (M18): sin ellos el export no distingue lo cobrado en
    // efectivo de lo que entró por Mercado Pago.
    "copagoPaymentMethod", "copagoCollectedById", "onlineDepositCents",
    "pricedByPlan", "guestName", "guestEmail", "guestPhone", "title", "description", "notes", "isOverbooked",
    "arrivedAt", "calledAt", "attendingAt", "isTelemedicine", "telemedicineUrl", "createdAt", "updatedAt",
    // BC4 M34 (C-ARC10): el turno archivado sale (CANCELLED + `archivedAt`); en la app desaparece de todo lector.
    "archivedAt", "archivedByUserId",
  ],
  payments: [
    "id", "bookingId", "provider", "externalId", "status", "expectedAmountCents", "amountCents", "currency",
    "createdAt", "updatedAt",
  ],
  // T5 (C-TP11): cuentas de MP conectadas (sin `webhookRef` ni credenciales) y cobros online con su comprobante (sin
  // token, crudo ni preferencia). `connectedByUserId`/`createdByUserId`/… son ids opacos del equipo (cruzan con
  // `team.userId`, como `auditEvents.actorId`).
  mpAccounts: [
    "id", "practitionerId", "kind", "mpUserId", "mpNickname", "liveMode", "linksDelegated", "status",
    "connectedByUserId", "connectedAt", "reauthRequiredAt", "disconnectedAt", "disconnectedByUserId", "createdAt",
    "updatedAt",
  ],
  onlineCharges: [
    "id", "origin", "kind", "status", "mpAccountId", "practitionerId", "patientId", "bookingId", "amountCents",
    "currency", "copagoBasisCents", "concept", "expiresAt", "createdByUserId", "mpPaymentId", "mpStatus",
    "mpStatusDetail", "paymentMethodId", "paymentTypeId", "installments", "paidAmountCents", "approvedAt", "settledAt",
    "refundedAt", "cancelledAt", "cancelledByUserId", "cancelReason",
    // CF5 (M26): la imputación a otro turno (una vez). Sin ellas el export mostraba el cobro en el turno de ORIGEN
    // (cancelado) y no en el que pagó. `imputedByUserId` es un id opaco del equipo (cruza con `team.userId`).
    "imputedBookingId", "imputedKind", "imputedAt", "imputedByUserId",
    // PP M28 (H-MIG2-3): el plan de un pago del plan (`origin = LINK`, `kind = FREE`, sin turno).
    "programId",
    "createdAt", "updatedAt",
  ],
  // PP M28 (H-MIG2-3, Ley 25.326 portabilidad): a qué turnos del plan se asignó cada pago del plan, y su reversión
  // (`refunded` / `released`). Sin esto el export mostraba el pago del plan sin decir qué cubrió (el crédito sin asignar
  // se deriva: Σ pagos PAID del plan − Σ asignaciones vivas). Las 12 columnas menos `tenantId` (implícito, como en el
  // resto); los `*UserId` son ids opacos del equipo.
  onlineChargeAllocations: [
    "id", "chargeId", "programId", "patientId", "bookingId", "cents", "createdByUserId", "createdAt", "reversedAt",
    "reversedByUserId", "reverseReason",
    // CF6b M38 (P0-18, ADR-052): la segunda FUENTE de una asignación (la seña del plan cobrada a mano). Exactamente una de
    // `chargeId` / `depositId` (CHECK de M38): sin esta columna, una asignación de la seña salía con `chargeId` vacío y
    // sin decir de dónde vino la plata. La tabla `PlanDeposit` no se exporta, igual que `BookingFee` desde BC3 (P0B-H13).
    "depositId",
  ],
  clinicalCases: ["id", "authorId", "patientId", "selectedZones", "refinements", "notes", "createdAt"],
  // OJO (hallazgo 10 de T4): `diagnoses` es el resultado del ASISTENTE de diagnóstico (`Diagnosis`); los diagnósticos
  // propios del consultorio para las fichas son `tenantDiagnoses` (más abajo).
  diagnoses: ["id", "caseId", "conditionId", "matchScore", "confirmed", "rank"],
  treatmentPrograms: [
    "id", "patientId", "caseId", "title", "totalSessions", "frequency", "startDate", "status", "discipline",
    "practitionerId", "serviceId", "locationId", "templateId", "durationMin", "schedule", "pricingMode",
    "pricePerSessionCents", "totalPriceCents", "notes", "archivedAt", "createdAt", "updatedAt",
    // CF6b M38 (P0-18): la FOTO de la regla del plan (seña y multa) al crearlo; id opaco de `PlanPolicyRule` (la tabla no
    // se exporta, como `AbsenceFeeRule`). NULL = el plan no tiene seña ni multa del plan.
    "planRuleId",
  ],
  programAuthorizations: [
    "id", "programId", "code", "authorizedSessions", "startsOn", "expiresOn", "createdById", "createdAt",
    "supersededAt",
  ],
  sessions: [
    "id", "programId", "practitionerId", "index", "scheduledFor", "completedAt", "notes", "rpe", "paInPre",
    "paInPost", "title", "priceCents", "archivedAt", "updatedAt",
    // BC2 M32 (C-HCR6/C-HCR8): autor clínico de la sesión y la confirmación del suplente («Pendiente de confirmar»). Los
    // `*UserId` son ids opacos del equipo (cruzan con `team.userId`); confirmada con fecha y sin quién = el backfill (PA-2).
    "clinicalAuthorPractitionerId", "clinicalAuthorUserId", "clinicalAuthoredAt", "clinicalConfirmedAt",
    "clinicalConfirmedByUserId", "clinicalConfirmedByPractitionerId",
  ],
  sessionExercises: ["id", "sessionId", "exerciseId", "order", "sets", "reps", "status", "notes"],
  evaScores: ["id", "patientId", "sessionId", "takenAt", "value", "source", "note"],
  // EV2-1b (EV2-D22, C-EV2-7): la HC entera — raíces, enmiendas y ANULADAS (con su motivo), y todas las revisiones
  // (el contenido anterior de cada edición). Portabilidad: mismo criterio que AUDIT §5.50. `authorUserId` y
  // `voidedByUserId` son ids opacos del equipo (se cruzan con `team.userId`, igual que `auditEvents.actorId`).
  // Sin `idempotencyKey` (clave interna de reintento, ya en EXPORT_FORBIDDEN_FIELDS).
  // T4 FC-2i (C-FC7): + `bodyDoc` (formato del editor), `diagnoses` (snapshot congelado de la ficha),
  // `authorLicense` (matrícula con la que firmó) e `importSource` (ficha importada de Word: nombre y fecha del archivo).
  clinicalNotes: [
    "id", "patientId", "bookingId", "amendsNoteId", "kind", "title", "body", "bodyDoc", "diagnoses", "occurredAt",
    "authorUserId", "authorPractitionerId", "authorName", "authorLicense", "importSource", "revision", "voidedAt",
    "voidedByUserId", "voidReason", "createdAt", "updatedAt",
  ],
  clinicalNoteRevisions: [
    "id", "noteId", "revision", "kind", "title", "body", "bodyDoc", "diagnoses", "occurredAt", "savedAt", "createdAt",
  ],
  // T4 FC-2i (C-FC7): documentos compartidos con el paciente (vivos y revocados) y diagnósticos propios.
  patientDocuments: [
    "id", "patientId", "kind", "noteId", "noteRevision", "title", "occurredAt", "snapshot", "snapshotVersion",
    "snapshotSha256", "pdfSha256", "pdfSizeBytes", "sharedByUserId", "sharedByPractitionerId", "sharedAt",
    "revokedAt", "revokedByUserId", "revokeReason", "createdAt",
  ],
  tenantDiagnoses: ["id", "title", "code", "createdByUserId", "archivedAt", "createdAt", "updatedAt", "archivedByUserId"],
  planTemplates: [
    "id", "authorId", "name", "description", "totalSessions", "frequency", "exerciseIds", "discipline", "serviceId",
    "durationMin", "schedule", "pricingMode", "pricePerSessionCents", "totalPriceCents", "notes", "archivedAt",
    "createdAt", "updatedAt", "archivedByUserId",
  ],
  customExercises: [
    "id", "slug", "name", "description", "videoUrl", "difficulty", "defaultSets", "defaultReps", "durationSeconds",
    "instructions", "equipment", "muscleGroups", "cues", "kind", "isBasic", "archivedAt", "createdAt",
    // F1 (M31, EJ-EX-H2): peso/descanso por defecto y la versión del CAS. Las imágenes (`ExerciseImage`, filas y
    // bytes de Storage) NO se exportan todavía: van con F1b (decisión abierta en f1-hallazgos).
    "updatedAt", "defaultWeightGrams", "defaultRestSeconds", "archivedByUserId",
    // CF6a M37 (C-EJP11, ADR-053): autor y audiencia («Solo yo» = `AUTHOR`, «Todo el consultorio» = `TENANT`). El
    // export completo trae TODOS los propios, también los «Solo yo» de cada profesional (D-CF6-A21: el soporte de
    // Plataforma no los ve en la app; el Titular se lleva los datos del consultorio enteros, como la HC de BC2). Sin
    // estas columnas el archivo no decía de quién era un privado ni que lo era. `createdById` es un id opaco del
    // equipo (cruza con `team.userId`, como `auditEvents.actorId`).
    "createdById", "audience",
  ],
  customConditions: [
    "id", "cie10", "slug", "name", "summary", "contra", "severity", "recoveryWeeksMin", "recoveryWeeksMax",
    "mechanism", "redFlags", "createdAt", "updatedAt", "archivedAt", "archivedByUserId",
  ],
  // BC2 M32: + `authorPractitionerId` (el autor clínico del archivo; NULL = sin autor, solo este export lo trae, PA-13).
  // BC4 M34 (C-ARC9): + el archivo archivado (sus bytes siguen en el bucket; acá, como siempre, solo metadatos).
  patientFiles: [
    "id", "patientId", "uploaderId", "name", "mime", "sizeBytes", "category", "description", "createdAt",
    "authorPractitionerId", "archivedAt", "archivedByUserId",
  ],
  // BC2 M32 (C-HCR8, AUDIT §5.50 ampliado): el export completo trae TODA la HC, también la que en la app solo ve su
  // autor (decisión 7: «el Titular no ve HC ajena en la app; el export completo del consultorio la sigue incluyendo»),
  // más QUIÉN la puede ver: los permisos (vivos y revocados: se revocan, nunca se borran, C-HCR5) y los resúmenes por
  // autor («Mi diagnóstico» y notas del paciente). `Patient.notes/diagnosis*` siguen saliendo en `patients` (congeladas
  // desde M32). `createdByUserId`/`revokedByUserId` son ids opacos del equipo (cruzan con `team.userId`).
  clinicalAccessGrants: [
    "id", "patientId", "scope", "authorPractitionerId", "granteePractitionerId", "noteId", "fileId", "programId",
    "source", "createdByUserId", "createdAt", "revokedAt", "revokedByUserId", "revokeReason",
  ],
  patientClinicalSummaries: [
    "id", "patientId", "authorPractitionerId", "notes", "diagnosisTitle", "diagnosisNote", "source", "createdAt",
    "updatedAt",
  ],
  // BC2 (C-HCR8 «toda la HC», D-HCR-6: el ejercicio indicado es clínico del lado del equipo): las indicaciones de
  // ejercicios al paciente (PP M27 / F1 M31), vivas y revocadas. SIN `publicCode`: es el link público `/e/<code>` que
  // sigue abriendo la indicación sin sesión (fuera de la app sería un link suelto, como `publicToken`); sale solo la
  // fecha en que se emitió. `sharedByUserId`/`revokedByUserId`: ids opacos del equipo (cruzan con `team.userId`).
  patientExerciseShares: [
    "id", "patientId", "exerciseId", "sets", "reps", "durationSeconds", "frequency", "instructions", "weightGrams",
    "restSeconds", "sharedByUserId", "sharedAt", "revokedAt", "revokedByUserId", "publicCodeIssuedAt", "updatedAt",
  ],
  supportSessions: ["id", "scope", "reason", "startedAt", "endedAt", "endedReason"],
  auditEvents: ["id", "actorId", "action", "entity", "entityId", "payload", "createdAt"],
} as const satisfies Record<string, readonly string[]>;

export type ExportEntity = keyof typeof EXPORT_FIELDS;

/** Orden de salida: del consultorio hacia lo clínico (el archivo se lee de arriba abajo). */
export const EXPORT_ENTITIES = Object.keys(EXPORT_FIELDS) as ExportEntity[];

/** Columnas que NUNCA pueden entrar a la allowlist (la red del test unitario). */
export const EXPORT_FORBIDDEN_FIELDS = [
  "superadminId",
  "token",
  "priorTokens",
  "idempotencyKey",
  "rawPayload",
  "storageKey",
  "pdfStorageKey",
  "logoStorageKey",
  "signatureStorageKey",
  "ip",
  "userAgent",
  "statusReason",
  "seatLimitOverride",
  // T5 (C-TP11): token del link de pago, llave del webhook y los sobres de las credenciales de MP.
  "publicToken",
  // BC2: el link público de una indicación de ejercicios (`/e/<code>`, F1) abre sin sesión.
  "publicCode",
  "webhookRef",
  "accessTokenBox",
  "refreshTokenBox",
  "checkoutUrl",
] as const;

/** `{ campo: true }` para el `select` de Prisma, desde la allowlist. */
export function selectOf(entity: ExportEntity): Record<string, true> {
  return Object.fromEntries(EXPORT_FIELDS[entity].map((f) => [f, true]));
}

// ── A qué consultorio ───────────────────────────────────────────────────────────────────────────────────────────

export type ExportMembership = {
  tenantId: string;
  role: Role;
  /** CT-K1 (M23): «Co-titular» (`Membership.grantCoOwner`). Ausente = no (falla cerrado). */
  grantCoOwner?: boolean;
  acceptedAt: Date | null;
  disabledAt?: Date | null;
};

export type ExportTenantChoice =
  | { ok: true; tenantId: string }
  | { ok: false; status: 400 | 403; reason: "not_owner" | "choose_tenant" | "user_disabled" };

/**
 * Decide el consultorio del export. «Titular» acá es el principal (OWNER) o, desde CT-K1 (CF3b, contrato de Martin
 * del 05-nov: «sí exporta los datos, siempre es profesional»), el co-titular: `canExportTenantData`, el mismo
 * predicado que `account.export` de `capabilitiesForMember`. Hasta CT-K1 era `role === "OWNER"` suelto.
 * - `requestedTenantId` (`?tenant=` de la URL): tiene que ser uno donde la sesión es titular; si no, 403 (nunca se
 *   «cae» a otro: el usuario pidió ese).
 * - Sin pedido y con consultorio activo (hay Actor): ese, si ahí es titular; si es ADMIN/otro rol, 403.
 * - Sin Actor (p. ej. su único consultorio está suspendido o dado de baja: `getActor` no entra ahí): el único
 *   consultorio donde es titular; con varios, 400 (que elija con `?tenant=`).
 * Las membresías llegan crudas (`loadAccessMemberships`): incluyen las de consultorios bloqueados, que es justo
 * lo que BO-D4 necesita. Una membresía no aceptada o deshabilitada nunca cuenta.
 */
export function chooseExportTenant(p: {
  memberships: readonly ExportMembership[];
  userDisabled: boolean;
  activeTenantId: string | null;
  requestedTenantId: string | null;
}): ExportTenantChoice {
  if (p.userDisabled) return { ok: false, status: 403, reason: "user_disabled" };
  const owned = new Set(
    p.memberships.filter((m) => canExportTenantData(m) && m.acceptedAt && !m.disabledAt).map((m) => m.tenantId)
  );
  if (p.requestedTenantId) {
    return owned.has(p.requestedTenantId)
      ? { ok: true, tenantId: p.requestedTenantId }
      : { ok: false, status: 403, reason: "not_owner" };
  }
  if (p.activeTenantId) {
    return owned.has(p.activeTenantId)
      ? { ok: true, tenantId: p.activeTenantId }
      : { ok: false, status: 403, reason: "not_owner" };
  }
  if (owned.size === 1) return { ok: true, tenantId: [...owned][0] };
  if (owned.size === 0) return { ok: false, status: 403, reason: "not_owner" };
  return { ok: false, status: 400, reason: "choose_tenant" };
}

// ── Archivo ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `<marca>-<slug>-<YYYY-MM-DD AR>.json` (`consultorio-online-…`). El slug ya es [a-z0-9-]; se limpia igual (va a un
 * header). La marca se pasa a la misma forma ASCII (minúsculas, guiones) porque `filename="…"` no admite espacios
 * ni acentos sin el `filename*` de RFC 5987.
 */
const BRAND_FILE_PREFIX = BRAND_NAME.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function exportFilename(slug: string, now: Date): string {
  const safe = slug.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 60) || "consultorio";
  return `${BRAND_FILE_PREFIX}-${safe}-${toARDateKey(now)}.json`;
}

/**
 * Una fila a JSON. `JSON.stringify` ya pasa `Date` a ISO (UTC, con Z: el instante exacto, sin depender del TZ del
 * host). Los `@db.Date` (sin hora) también salen como ISO de medianoche UTC, que es lo que guarda Postgres.
 */
export function serializeRow(row: unknown): string {
  return JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

export type TenantExportManifest = {
  version: number;
  generatedAt: string;
  completedAt: string;
  tenant: { id: string; slug: string; name: string };
  counts: Record<ExportEntity, number>;
  /** Lo que NO trae el archivo, para quien lo abra sin leer la pantalla. */
  excludes: string[];
  auditSince: string;
};

export const EXPORT_EXCLUDES_COPY = [
  "Archivos adjuntos (PDF, imágenes): solo sus datos (nombre, tipo, tamaño, fecha). Los archivos se descargan desde la ficha de cada paciente.",
  "Contraseñas, tokens de invitación y datos de las cuentas de acceso.",
  "Respuestas crudas de Mercado Pago (los pagos sí están, con monto y estado).",
  "Credenciales de las cuentas de Mercado Pago conectadas y los links de pago activos (los cobros sí están, con su comprobante).",
  "Registro de auditoría de más de 12 meses.",
];

/**
 * Pedazos del JSON. El manifest va AL FINAL a propósito: los conteos son los de lo que efectivamente se escribió
 * (contar antes con `count()` podía no coincidir si alguien carga un turno mientras se arma el archivo), y un
 * archivo cortado a la mitad (timeout, red) queda como JSON inválido en vez de parecer completo.
 */
export const exportChunks = {
  open: () => `{"data":{`,
  entityOpen: (entity: ExportEntity, first: boolean) => `${first ? "" : ","}${JSON.stringify(entity)}:[`,
  row: (row: unknown, first: boolean) => `${first ? "" : ","}\n${serializeRow(row)}`,
  entityClose: () => `]`,
  close: (manifest: TenantExportManifest) => `},"manifest":${JSON.stringify(manifest)}}\n`,
};

/** Desde cuándo entra la auditoría (12 meses calendario hacia atrás; el borde exacto no importa). */
export function auditSince(now: Date): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - TENANT_EXPORT_AUDIT_MONTHS);
  return d;
}

// ── Mail de Plataforma: «pedí tu export» ────────────────────────────────────────────────────────────────────────

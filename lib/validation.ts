/**
 * Zod schemas shared by client forms and server actions.
 * Keeping them in one place avoids drift between the two layers.
 */
import { z } from "zod";
import { DISCIPLINES } from "@/lib/plans-constants";
import { CatalogId } from "@/lib/catalog-schemas";
import { LEGAL_ACCEPT_ERROR, legalAcceptedFromForm } from "@/lib/legal";
import { PATIENT_SEX_VALUES, type PatientSex } from "@/lib/patient-sex";
import { phoneKey } from "@/lib/phone";
import { phoneField, phonePatchField } from "@/lib/phone-schema";
import { PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY, isValidPassport, normalizePassport } from "@/lib/passport";

/**
 * Email de paciente normalizado (A2a-S08): trim + minúsculas ANTES de validar
 * y guardar. Hasta BC1 el índice único era `(tenantId, email)` case-sensitive y
 * "Juan@x.com" / "juan@x.com" entraban como dos fichas; M30 (C-IMP8) sacó el
 * único (familias), pero la forma canónica sigue importando: el auto-vínculo del
 * portal compara por email (PD-15, `sameEmail`). Las filas viejas se normalizan
 * con `scripts/normalize-patient-emails.ts`.
 */
const patientEmail = z.string().trim().toLowerCase().email("Email inválido");

/**
 * BC1 IMP-PAT (C-IMP1): el DNI se GUARDA en la forma de `patient_dni_norm(raw)` de M30 = sin nada que no sea
 * [0-9A-Za-z] y en mayúsculas («30.123.456» → «30123456», «aa-12» → «AA12»). Así el valor guardado, el único crudo
 * `(tenantId, documentId)` y el normalizado `Patient_tenantId_documentIdNorm_key` dicen lo mismo, y una ficha cargada
 * a mano choca con la que trae el import (que normaliza igual, `normalizeImportDni`).
 *
 * Es la MISMA expresión que `normalizeDocumentId` (lib/public-booking-types.ts, la del turnero) y que `patientDniNorm`
 * del import; `[IMP-PAT2]` lo fija contra la función SQL. Copia y no import a propósito: este archivo lo importan
 * formularios del cliente (landing, auth, turnero) y `public-booking-types` arrastra `public-wizard-state` →
 * `datetime-ar` al bundle de todos ellos. Devuelve `""` donde la SQL devuelve NULL (un DNI vacío no se guarda).
 */
export function normalizePatientDocumentId(raw: string): string {
  return raw.replace(/[^0-9a-zA-Z]/g, "").toUpperCase();
}

const DNI_MIN_COPY = "DNI requerido (mín. 4 caracteres)";

/** Sexo de la ficha (M30 `Patient_sex_check`). Tupla para `z.enum`, de la única fuente (`lib/patient-sex.ts`). */
const patientSex = z.enum(PATIENT_SEX_VALUES as unknown as [PatientSex, ...PatientSex[]], {
  errorMap: () => ({ message: "Elegí una opción de la lista" }),
});

/** M30 `Patient_other_contacts_check`: hasta 5 teléfonos y 5 emails EXTRA (el principal sigue en `phone`/`email`). */
export const PATIENT_OTHER_CONTACTS_MAX = 5;

/**
 * Un teléfono extra (GA WA2 · TEL-S1, «Adopción» fila 3): cualquier teléfono (celular, fijo o del exterior), siempre en
 * E.164 (`phoneField`, C-TEL-2). Antes solo el celular AR se normalizaba y el fijo o el del exterior quedaba como texto
 * tal cual (6..30): el mismo número entraba de dos formas. La celda vacía la saltea `otherContacts` antes de llegar acá.
 */
const otherPhone = phoneField() as unknown as z.ZodType<string, z.ZodTypeDef, string>;

/**
 * Lista de contactos extra. Las celdas vacías se ignoran (el formulario manda filas en blanco), los repetidos quedan una
 * vez (en el orden en que llegaron) y el tope se cuenta DESPUÉS de limpiar. Teléfonos: repetido = la misma `phoneKey`
 * (`lib/phone.ts`: el número nacional, sin mirar el 9), así «+54 9 11 2345-6789» y «011 15 2345-6789» no ocupan dos
 * lugares. Hasta TEL-S1 eran los últimos 8 dígitos (`phoneMatchKey` del import); con E.164 la clave exacta alcanza.
 * Una lista es reemplazo completo: si viaja, se valida entera (D-TEL-4: la UI no la manda si no se editó).
 */
const otherContacts = (item: z.ZodType<string, z.ZodTypeDef, string>, key: (v: string) => string, label: string) =>
  z
    .array(z.string().max(254))
    .max(20)
    .transform((list, ctx) => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const raw of list) {
        if (raw.trim() === "") continue;
        const r = item.safeParse(raw);
        if (!r.success) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.error.issues[0]?.message ?? `${label} inválido` });
          return z.NEVER;
        }
        const k = key(r.data);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(r.data);
      }
      if (out.length > PATIENT_OTHER_CONTACTS_MAX) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Hasta ${PATIENT_OTHER_CONTACTS_MAX} ${label}s más` });
        return z.NEVER;
      }
      return out;
    });

const patientOtherPhones = otherContacts(otherPhone, (v) => phoneKey(v) ?? v, "teléfono");
const patientOtherEmails = otherContacts(patientEmail, (v) => v, "email");

/**
 * Hotfix 29-nov (M42e, HF-PASS): pasaporte opcional, aparte del DNI. Forma guardada = `normalizePassport` (recortado y en
 * mayúsculas; vacío → NULL) y la regla del CHECK (`isValidPassport`, = `M42E_PASSPORT_RE`): un valor que la base rechazaría
 * vuelve como error del campo con la copy, nunca como un 23514. Sin único (a propósito: un duplicado no frena un alta).
 *   - `passportCreateField`: ausente o vacío = sin pasaporte (`undefined`, la columna nace NULL).
 *   - `passportPatchField`: `undefined` = no tocar (la UI no lo manda si no se editó, D-TEL-4); `""`/null = borrar (NULL).
 */
const passportValue = z
  .string()
  .max(PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY)
  .transform((v) => normalizePassport(v))
  .refine((v) => v === null || isValidPassport(v), PASSPORT_INVALID_COPY);
export const passportCreateField = passportValue.transform((v) => v ?? undefined).optional();
export const passportPatchField = passportValue.nullable().optional();

export const PatientCreate = z.object({
  firstName: z.string().trim().min(1, "Nombre requerido").max(80),
  lastName: z.string().trim().min(1, "Apellido requerido").max(80),
  email: patientEmail.optional().or(z.literal("").transform(() => undefined)),
  // GA WA2 · TEL-S1 (C-TEL-2, filas 1-2): cualquier teléfono, en E.164. Ausente = sin teléfono; `""` → null (igual
  // que antes: la ficha nace sin teléfono). Antes se guardaba el texto tal cual (6..30).
  phone: phoneField({ optional: true }).optional(),
  // DNI is required on creation (and unique per tenant). `PatientUpdate`
  // relaxes it back to optional via `.partial()` so editing an existing
  // patient never forces a re-entry. BC1 (C-IMP1): se guarda normalizado y el mínimo se mide DESPUÉS de normalizar
  // («1.2.3» son 3 caracteres de DNI, no 5).
  documentId: z.string().trim().max(20).transform(normalizePatientDocumentId).pipe(z.string().min(4, DNI_MIN_COPY)),
  passport: passportCreateField,
  dateOfBirth: z
    .string()
    .optional()
    .transform((v) => (v ? new Date(v) : undefined)),
  notes: z.string().max(4000).optional().or(z.literal("").transform(() => undefined)),
  // Patient-level "active diagnosis": a short title + a longer note that
  // auto-fill every new turno (Booking.title/.description). Set on the patient
  // and propagated at booking creation.
  diagnosisTitle: z.string().max(80).optional().or(z.literal("").transform(() => undefined)),
  diagnosisNote: z.string().max(2000).optional().or(z.literal("").transform(() => undefined)),
  // Optional coverage captured at creation time. `insurerId` resolves to a
  // tenant Insurer row (incl. "Particular"); `insurerName` is the free-form
  // fallback for "Otra". Both are stripped from the Patient row and used to
  // seed the primary Coverage. Not part of the `Patient` model — handled
  // explicitly in createPatient. `PatientUpdate` doesn't carry them: coverage
  // edits go through `setPatientCoverage`.
  insurerId: z.string().trim().optional().or(z.literal("").transform(() => undefined)),
  insurerName: z.string().trim().max(80).optional().or(z.literal("").transform(() => undefined)),
  // BC1 M30 (IMP-PAT): sexo y contactos extra. Datos administrativos (no clínicos): los carga también la recepción.
  sex: patientSex.optional().or(z.literal("").transform(() => undefined)),
  otherPhones: patientOtherPhones.optional(),
  otherEmails: patientOtherEmails.optional(),
});
export type PatientCreateInput = z.input<typeof PatientCreate>;

/**
 * Opciones del alta (`createPatient(raw, opts)`, Planes E1 / S07sp).
 * `assignTo` = el profesional del turno que se está agendando desde el modal.
 * Va aparte del formulario de la ficha porque no es un dato del paciente sino
 * de a cargo de quién queda. Sin `clinical.read` (Secretaria) es obligatorio:
 * si no, la ficha quedaba asignada a la Secretaria (full para ella, básico
 * para el kine). La pertenencia al tenant y el rol se validan en la tx.
 */
export const PatientCreateOptions = z
  .object({
    assignTo: z.string().trim().min(1).max(64).optional().or(z.literal("").transform(() => undefined)),
  })
  .strict();
export type PatientCreateOptionsInput = z.input<typeof PatientCreateOptions>;

/**
 * Campo opcional "vaciable" para la EDICIÓN (A2a-S08): `undefined` = no tocar,
 * `""`/solo espacios/`null` = borrar (→ null), valor = validar y guardar.
 * Antes el update reusaba `PatientCreate.partial()`, donde `""` → `undefined`:
 * vaciar el email o las notas en el drawer respondía OK y el valor quedaba.
 */
const clearable = <T extends z.ZodTypeAny>(inner: T) =>
  z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .pipe(inner.nullable())
    .nullable()
    .optional();

export const PatientUpdate = z.object({
  id: z.string().min(1),
  firstName: z.string().trim().min(1, "Nombre requerido").max(80).optional(),
  lastName: z.string().trim().min(1, "Apellido requerido").max(80).optional(),
  email: clearable(patientEmail),
  // GA WA2 · TEL-S1 (fila 4, D-TEL-4): `undefined` = no tocar (la UI no lo manda si no se editó: un crudo viejo que no
  // parsea no bloquea guardar otra cosa); `""`/null = borrar; un valor = E.164. Mismas reglas que el alta.
  phone: phonePatchField({ optional: true }).optional(),
  // DNI: es único por tenant y no se "vacía" desde la edición. `""` = no tocar
  // (fichas viejas o creadas por la reserva online pueden no tenerlo, y antes
  // el `min(4)` bloqueaba guardar cualquier otro cambio de esas fichas).
  // BC1 (C-IMP1): lo demás se guarda normalizado. Solo `""` es «no tocar»: «....» normaliza a vacío y se RECHAZA
  // (si cayera en «no tocar», el usuario creería que lo cambió).
  documentId: z
    .string()
    .trim()
    .max(20)
    .transform((v) => (v === "" ? undefined : normalizePatientDocumentId(v)))
    .pipe(z.string().min(4, DNI_MIN_COPY).optional())
    .optional(),
  // HF-PASS (M42e): `undefined` = no tocar; `""`/null = borrar; un valor se guarda recortado y en mayúsculas.
  passport: passportPatchField,
  // `<input type="date">` → `new Date("YYYY-MM-DD")` = medianoche UTC. Es la
  // excepción documentada de AUDIT §5.11: NO se ancla a AR (se lee siempre
  // con `.toISOString().slice(0, 10)`).
  dateOfBirth: z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v.trim() === "" ? null : new Date(v)))
    .refine((d) => d == null || !Number.isNaN(+d), "Fecha inválida"),
  // 4000, alineado con el portal del paciente (antes 2000 acá bloqueaba
  // guardar la ficha si las notas ya venían más largas).
  notes: clearable(z.string().max(4000)),
  diagnosisTitle: clearable(z.string().max(80)),
  diagnosisNote: clearable(z.string().max(2000)),
  // BC1 M30 (IMP-PAT): `undefined` = no tocar; `""`/null = borrar el sexo; las listas se REEMPLAZAN enteras (null o
  // `[]` = vaciar). Van también en la rama admin (`PatientAdminUpdate`): son datos administrativos, como el teléfono.
  sex: clearable(patientSex),
  otherPhones: patientOtherPhones.nullable().optional().transform((v) => (v === null ? [] : v)),
  otherEmails: patientOtherEmails.nullable().optional().transform((v) => (v === null ? [] : v)),
  // Optimistic lock: `Patient.updatedAt` que vio el formulario (ISO). Opcional
  // para callers viejos; el drawer del perfil siempre lo manda.
  expectedUpdatedAt: z.string().datetime().optional(),
});
export type PatientUpdateInput = z.input<typeof PatientUpdate>;

/**
 * T3c-1b (plan §23.5): claves clínicas de `PatientUpdate`. La rama `admin` de `updatePatient` (Secretaria, Admin y
 * Titular sin agenda, con `patients.editAdmin`) las rechaza enteras si llegan con cualquier valor, incluido `""`:
 * el drawer de edición de la rama full siempre las manda (`edit-patient-drawer.tsx:173-175`) y, con los campos
 * ocultos, un `""` borraría las notas del profesional (§23.2).
 */
export const PATIENT_CLINICAL_KEYS = ["notes", "diagnosisTitle", "diagnosisNote"] as const;

/**
 * T3c-1b (plan §23.5): lo que edita el nivel `admin` de la ficha. Lista CERRADA (`.strict()`): una clave de más
 * (clínica o cualquier otra, p. ej. `assignedPractitionerId`) es un rechazo, no algo que se ignora en silencio. Mismas
 * reglas de campo que `PatientUpdate` (vaciables, DNI que no se vacía, `dateOfBirth` como fecha de calendario).
 * BC1 (IMP-PAT): suma sexo y otros teléfonos/emails, que son datos administrativos como el teléfono.
 */
export const PatientAdminUpdate = PatientUpdate.pick({
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  documentId: true,
  // HF-PASS (M42e): administrativo como el DNI (lo carga la recepción).
  passport: true,
  dateOfBirth: true,
  sex: true,
  otherPhones: true,
  otherEmails: true,
  expectedUpdatedAt: true,
}).strict();
export type PatientAdminUpdateInput = z.input<typeof PatientAdminUpdate>;

// Input for `setPatientCoverage` (replace the patient's single active
// coverage). Either `insurerId` resolves to a tenant Insurer row, or
// `insurerName` is the free-form ("Otra") fallback; both optional so the
// caller can clear coverage by omitting them. String lengths are capped to
// keep free-form values sane. Copago precedence is resolved separately
// (see `resolveBookingCopagoCents`) and is intentionally not set here.
export const CoverageSet = z.object({
  patientId: z.string().min(1),
  insurerId: z.string().trim().max(60).optional().or(z.literal("").transform(() => undefined)),
  insurerName: z.string().trim().max(80).optional().or(z.literal("").transform(() => undefined)),
  planName: z.string().trim().max(80).optional().or(z.literal("").transform(() => undefined)),
  // B1 (catálogo): plan de la prestadora (`PayerPlan`) vinculada al Insurer.
  // Se valida contra el tenant en `setPatientCoverage` (la FK saltea RLS);
  // `planName` queda como cache de display (= nombre del plan si viene id).
  payerPlanId: z.string().trim().max(64).optional().or(z.literal("").transform(() => undefined)),
  memberId: z.string().trim().max(40).optional().or(z.literal("").transform(() => undefined)),
  // H2 (A2a-S08): si la OS CAMBIA, el copago propio del paciente
  // (`Coverage.copagoCents`) se borra solo con `resetCopago: true` (la UI lo
  // confirma con useConfirm). Sin el flag se conserva. Si la OS no cambia la
  // fila se actualiza en el lugar y el copago nunca se toca.
  resetCopago: z.boolean().optional(),
});
export type CoverageSetInput = z.input<typeof CoverageSet>;

// B3.1: rechaza un `scheduledFor` que no parsea. Antes un string roto llegaba
// como `Invalid Date` y explotaba recién en Prisma (o, ahora, en el motor de
// disponibilidad, que pasa el instante por `Intl`).
const isValidDate = (d: Date | undefined) => d === undefined || !Number.isNaN(d.getTime());

/**
 * Sede del turno (B3.1). Opcional: sin pasarla, el servidor usa la sede de la
 * franja del profesional en ese horario o la principal. Se valida contra el
 * tenant y activa al escribir (las FK saltean RLS).
 */
const bookingLocationId = z.string().trim().min(1).max(64).optional().or(z.literal("").transform(() => undefined));

/**
 * Sala del turno (corrida SR). TRES estados, a propósito distintos:
 *   - `undefined` (ausente) = la sala por defecto: la de la franja del
 *     profesional que contiene el turno (`defaultRoomFor`), o ninguna;
 *   - `null` = "Sin sala" EXPLÍCITO (el usuario la sacó; no se recalcula);
 *   - un id = esa sala; el server la valida contra el tenant, la sede final
 *     del turno y `active` (las FK saltean RLS) → si no, BAD_ROOM_ERROR.
 * El drawer manda `null` al elegir "Sin sala": colapsarlo a `undefined` (como
 * el `""` de `locationId`) haría que un turno movido recupere la sala que el
 * usuario le sacó.
 */
const bookingRoomId = z.string().trim().min(1).max(64).nullable().optional();

/**
 * Link de la videollamada (B3.1, decisión 9: URL por turno). Solo https: el
 * link se muestra como `<a href>` y un `javascript:` / `http:` no puede entrar.
 * Se guarda solo con `isTelemedicine: true` (sin el flag se ignora).
 */
const telemedicineUrl = z
  .string()
  .trim()
  .max(500)
  .url("Ingresá un link válido")
  .refine((u) => /^https:\/\//i.test(u), "El link tiene que empezar con https://");

export const BookingCreate = z.object({
  patientId: z.string().min(1).optional(),
  serviceId: z.string().min(1),
  practitionerId: z.string().min(1),
  scheduledFor: z
    .string()
    .min(1, "Fecha y hora requeridas")
    .transform((v) => new Date(v))
    .refine(isValidDate, "Fecha y hora inválidas"),
  // B3.1: sin default. Antes `.default(45)` pisaba la duración del servicio
  // cuando el caller no la mandaba; ahora el servidor usa la del profesional
  // para ese servicio (`PractitionerService.durationMin`) o la del servicio.
  durationMin: z.coerce.number().int().min(15).max(240).optional(),
  // Per-turno copago override in cents (defaults to the patient's resolved
  // copago when omitted). Null/undefined = compute on read.
  copagoCents: z.coerce.number().int().min(0).max(100_000_00).optional(),
  title: z.string().max(80).optional(),
  description: z.string().max(2000).optional(),
  notes: z.string().max(1000).optional().or(z.literal("").transform(() => undefined)),
  guestName: z.string().max(120).optional().or(z.literal("").transform(() => undefined)),
  guestEmail: z.string().email().optional().or(z.literal("").transform(() => undefined)),
  // GA WA2 · TEL-S1: el teléfono de un invitado también se guarda en E.164 (ninguna UI lo manda hoy; el turnero arma
  // el suyo en `lib/public-booking-internal.ts` con el ya normalizado por `PatientHCSchema`).
  guestPhone: phoneField({ optional: true }).optional(),
  locationId: bookingLocationId,
  roomId: bookingRoomId,
  isTelemedicine: z.boolean().optional(),
  telemedicineUrl: telemedicineUrl.optional().or(z.literal("").transform(() => undefined)),
});
export type BookingCreateInput = z.input<typeof BookingCreate>;

export const BookingUpdate = z.object({
  id: z.string().min(1),
  // Sprint 18: `patientId` is mutable so the BookingDrawer edit flow
  // can swap the patient of an existing booking. The server enforces tenant
  // scope + FULL access on the target patient before saving. A2a-S06: `""` no
  // longer means "clear to guest" — "Cambiar" in the drawer cleared the picker
  // and a save sent `""`, silently unlinking the patient (and hiding the turno
  // from their HC). Swapping requires picking one; absent = keep the current.
  patientId: z.string().min(1).optional(),
  scheduledFor: z
    .string()
    .optional()
    .transform((v) => (v ? new Date(v) : undefined))
    .refine(isValidDate, "Fecha y hora inválidas"),
  durationMin: z.coerce.number().int().min(15).max(240).optional(),
  // Revisión A2: sin "PENDING". Ningún caller de la UI lo manda, y por RPC
  // cualquier turno podía volver a PENDING/UNPAID: con paciente quedaba igual
  // que una reserva pública y dejaba de retener cupo a los 30 min. PENDING solo
  // lo escriben el alta de un guest y el turnero público.
  status: z.enum(["CONFIRMED", "CANCELLED", "NO_SHOW", "COMPLETED"]).optional(),
  notes: z.string().max(1000).optional(),
  title: z.string().max(80).optional(),
  description: z.string().max(2000).optional(),
  // B3.1: sede y telemedicina editables. Ausente = no se toca. `telemedicineUrl`
  // "" = borrar el link; `isTelemedicine: false` también lo borra.
  locationId: z.string().trim().min(1).max(64).optional(),
  // SR: ausente = la sala por defecto si cambia el horario o la sede (si no,
  // no se toca); null = "Sin sala"; id = esa sala (ver `bookingRoomId`).
  roomId: bookingRoomId,
  isTelemedicine: z.boolean().optional(),
  telemedicineUrl: telemedicineUrl.optional().or(z.literal("").transform(() => null)),
});
export type BookingUpdateInput = z.input<typeof BookingUpdate>;

/**
 * Multi-turno (`createBookingsBatch`, B3.1). Antes `count` se acotaba con
 * `Math.min(60, Math.max(1, Math.floor(count)))` sin validar: un `NaN` (input
 * vacío) pasaba el clamp como NaN y reventaba la expansión (hallazgo de B1.6).
 * `frequency` ausente = semanal, el comportamiento de siempre (paridad exacta
 * con la expansión vieja). `daysOfWeek` en 0=Lun … 6=Dom (convención del
 * batch, NO el 0=Dom de `getDay`).
 */
export const BookingBatchCreate = BookingCreate.extend({
  count: z.number({ invalid_type_error: "Cantidad inválida" }).int("Cantidad inválida").min(1).max(60),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  frequency: z.enum(["weekly", "biweekly", "monthly"]).default("weekly"),
});
export type BookingBatchCreateInput = z.input<typeof BookingBatchCreate>;

export const SessionNoteCreate = z.object({
  programId: z.string().min(1),
  index: z.coerce.number().int().min(1).max(64),
  scheduledFor: z
    .string()
    .min(1)
    .transform((v) => new Date(v)),
  notes: z.string().max(4000).optional().or(z.literal("").transform(() => undefined)),
  paInPre: z.coerce.number().int().min(0).max(10).optional(),
  paInPost: z.coerce.number().int().min(0).max(10).optional(),
  rpe: z.coerce.number().int().min(0).max(10).optional(),
});

/**
 * Meta clínica de una sesión (Seguimiento · A2a-S03). Semántica de 3 estados,
 * a diferencia de `SessionNoteCreate`: `undefined` = no tocar, `null` = vaciar,
 * valor = guardar. Antes las notas vacías viajaban como `undefined` y no se
 * podían borrar, y los números llegaban sin validar (EVA 37 entraba a la DB).
 */
const score0to10 = z.number().int().min(0, "Entre 0 y 10").max(10, "Entre 0 y 10").nullable().optional();
export const SessionMeta = z.object({
  notes: z
    .string()
    .max(4000)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v.trim() === "" ? null : v)),
  paInPre: score0to10,
  paInPost: score0to10,
  rpe: score0to10,
});
export type SessionMetaInput = z.input<typeof SessionMeta>;

export const SessionMetaUpdate = SessionMeta.extend({ sessionId: z.string().min(1) });
export type SessionMetaUpdateInput = z.input<typeof SessionMetaUpdate>;

/** Edición inline de un ejercicio dentro de la sesión (series/reps/nota/estado). */
export const SessionExerciseUpdate = z.object({
  sessionExerciseId: z.string().min(1),
  status: z.enum(["PENDING", "DONE", "SKIPPED", "PROGRESSED"]).optional(),
  sets: z.number().int().min(0).max(200).optional(),
  reps: z.number().int().min(0).max(200).optional(),
  notes: z.string().max(1000).optional(),
});

export const EvaScoreCreate = z.object({
  patientId: z.string().min(1),
  value: z.coerce.number().int().min(0).max(10),
  source: z.string().max(40).optional(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Planes de tratamiento (`lib/programs.ts`).
//
// S27a (ES3): se retiraron los schemas del alta y la edición legacy (sin
// callers: el alta y la edición van por el motor, `lib/plans-schemas.ts`).
// Historia que se conserva: el alta legacy parseaba `new Date("2026-10-06")` =
// medianoche UTC = 21:00 del 05/10 en AR (la sesión 1 caía el día anterior en
// Vercel), y la frecuencia `0` hacía `7 / 0 = Infinity` → 500 de Prisma.
// Queda el cambio de estado que todavía usan los sobrevivientes.
// ─────────────────────────────────────────────────────────────────────────────
export const ProgramStatusSet = z.object({
  id: z.string().min(1).max(64),
  status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"], {
    errorMap: () => ({ message: "Estado de plan inválido." }),
  }),
});
export type ProgramStatusSetInput = z.input<typeof ProgramStatusSet>;

// ─────────────────────────────────────────────────────────────────────────────
// Servicios del consultorio (`lib/services.ts`). Vivía adentro de la action;
// S13 (ES2b) lo trae acá para testear el parseo de `discipline` sin DB.
// ─────────────────────────────────────────────────────────────────────────────

export const ServiceInput = z.object({
  name: z.string().trim().min(1, "Nombre requerido").max(80),
  description: z.string().trim().max(500).optional().or(z.literal("")),
  color: z.string().max(9).optional().or(z.literal("")),
  durationMin: z.coerce.number().int().min(5).max(480).default(45),
  priceCents: z.coerce.number().int().min(0).max(100_000_000).default(0),
  practitionerId: z.string().optional().or(z.literal("")),
  // Cupos simultáneos por horario. Vacío → null = ilimitado (kinesiología).
  maxConcurrent: z
    .preprocess(
      (v) => (v === "" || v === undefined || v === null ? null : v),
      z.coerce.number().int().min(1, "Mínimo 1").max(50).nullable()
    )
    .optional(),
  // Práctica del catálogo global (opcional). "" = sin práctica. Se valida
  // contra la DB dentro de la tx de escritura (la FK saltea RLS).
  practiceId: z
    .union([CatalogId, z.literal(""), z.null()])
    .transform((v) => (v ? v : null))
    .optional(),
  // Planes M1 (D10) · S13: disciplina del servicio. "" (select vacío) o null =
  // sin disciplina; AUSENTE = no se toca (un update de precio no la borra, y la
  // UI de un consultorio sin `planes` no la manda). Un valor no nulo exige el
  // módulo `planes`: lo chequea la action, no el schema (depende del actor).
  discipline: z
    .preprocess((v) => (v === "" ? null : v), z.enum(DISCIPLINES).nullable())
    .optional(),
});
export type ServiceInputType = z.input<typeof ServiceInput>;

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string; fieldErrors?: Record<string, string[]> };

// ─────────────────────────────────────────────────────────────────────────────
// Exercise catalog authoring (platform superadmin / "Plataforma" panel).
// String enums are inlined (not z.nativeEnum) to keep this shared client/server
// file free of a runtime @prisma/client value import.
// ─────────────────────────────────────────────────────────────────────────────

/** Optional positive count: "" / null / undefined → undefined (omitted); the
 *  action stores NULL. Reps / series / tiempo are all optional (only `name` is
 *  required). */
const optionalCount = (max: number) =>
  z.preprocess(
    // "" / undefined → undefined (field omitted); null → null (explicit clear,
    // so an update can NULL a previously-set value); else coerce to number.
    (v) => (v === "" || v === undefined ? undefined : v === null ? null : Number(v)),
    z.number().int().min(1).max(max).nullable().optional(),
  );

export const ExerciseKindEnum = z.enum(["EXERCISE", "MANUAL_THERAPY"]);
export const TagKindEnum = z.enum([
  "ZONE", "SUBZONE", "SYMPTOM", "TRIGGER", "PHASE",
  "EQUIPMENT", "GOAL", "CHAIN", "MUSCLE_GROUP", "DISCIPLINE",
]);
export const ExerciseMediaTypeEnum = z.enum(["VIDEO", "IMAGE", "GIF", "YOUTUBE"]);

export const ExerciseAdminCreate = z.object({
  name: z.string().trim().min(1, "Nombre requerido").max(120),
  kind: ExerciseKindEnum.default("EXERCISE"),
  description: z.string().trim().max(2000).optional().or(z.literal("").transform(() => undefined)),
  difficulty: z
    .preprocess((v) => (v === "" || v == null ? 1 : Number(v)), z.number().int().min(1).max(5))
    .default(1),
  defaultSets: optionalCount(10),
  defaultReps: optionalCount(100),
  durationSeconds: optionalCount(3600),
  // EV1-D: sin `isBasic` («Común/Pro»). Desde EV0 no decide visibilidad
  // (`catalogScope` en lib/plan-gating.ts); la columna queda en la DB pero ya no
  // se escribe. zod descarta la clave si un cliente viejo la sigue mandando.
  instructions: z.string().trim().max(4000).optional().or(z.literal("").transform(() => undefined)),
  cues: z.string().trim().max(2000).optional().or(z.literal("").transform(() => undefined)),
  // Deprecados: se mantienen mientras el catálogo migra a tags; el editor usa tagSlugs.
  muscleGroups: z.string().trim().max(300).optional().or(z.literal("").transform(() => undefined)),
  equipment: z.string().trim().max(300).optional().or(z.literal("").transform(() => undefined)),
  // Slugs de tags a linkear (MUSCLE_GROUP / EQUIPMENT / DISCIPLINE / GOAL / ...).
  tagSlugs: z.array(z.string().min(1)).optional(),
});
export type ExerciseAdminCreateInput = z.input<typeof ExerciseAdminCreate>;

export const ExerciseAdminUpdate = ExerciseAdminCreate.partial().extend({
  id: z.string().min(1),
});
export type ExerciseAdminUpdateInput = z.input<typeof ExerciseAdminUpdate>;

export const TagAdminCreate = z.object({
  label: z.string().trim().min(1, "Etiqueta requerida").max(60),
  kind: TagKindEnum,
  parentSlug: z.string().trim().optional().or(z.literal("").transform(() => undefined)),
});
export type TagAdminCreateInput = z.input<typeof TagAdminCreate>;

export const ExerciseMediaCreate = z.object({
  exerciseId: z.string().min(1),
  type: ExerciseMediaTypeEnum,
  // Uploads: the action sets `url` to the storage key. YOUTUBE: client sends the
  // watch URL (host validated in the action).
  url: z.string().trim().max(1000).optional(),
  caption: z.string().trim().max(200).optional().or(z.literal("").transform(() => undefined)),
  order: z
    .preprocess((v) => (v == null || v === "" ? 0 : Number(v)), z.number().int().min(0))
    .default(0),
});
export type ExerciseMediaCreateInput = z.input<typeof ExerciseMediaCreate>;

export const ExerciseArticleUpsert = z.object({
  exerciseId: z.string().min(1),
  title: z.string().trim().max(160).optional().or(z.literal("").transform(() => undefined)),
  subtitle: z.string().trim().max(200).optional().or(z.literal("").transform(() => undefined)),
  focus: z.string().trim().max(200).optional().or(z.literal("").transform(() => undefined)),
  readingMinutes: optionalCount(120),
  bodyMarkdown: z.string().max(20000).optional().or(z.literal("").transform(() => undefined)),
  references: z.string().max(5000).optional().or(z.literal("").transform(() => undefined)),
});
export type ExerciseArticleUpsertInput = z.input<typeof ExerciseArticleUpsert>;

// ─────────────────────────────────────────────────────────────────────────────
// Signup verificado + stepper de alta (A3c-S-signup). El consultorio ya no se
// pide en el signup: se carga en /onboarding DESPUÉS de verificar el email.
// ─────────────────────────────────────────────────────────────────────────────

export const NewPassword = z
  .string()
  .min(8, "Mínimo 8 caracteres")
  .max(72)
  .regex(/[A-Za-z]/, "Incluí al menos una letra")
  .regex(/[0-9]/, "Incluí al menos un número");

export const SignupInput = z.object({
  fullName: z.string().trim().min(2, "Nombre completo requerido").max(80),
  email: z.string().trim().toLowerCase().email("Email inválido").max(120),
  password: NewPassword,
  /** Token CRUDO de `/invite/<token>`: signup de unión (no crea consultorio). */
  inviteToken: z.string().trim().max(200).optional().or(z.literal("")),
  /**
   * PV (§27, LG-S): la casilla «Acepto los Términos y la Política de privacidad». Opcional en el TIPO (la UI que la
   * manda llega en una ola posterior y tiene que compilar antes) pero OBLIGATORIA en runtime: ausente o con cualquier
   * valor que no sea un «sí» explícito (`legalAcceptedFromForm`: true / "on" / "true" / "1") el alta no crea nada.
   */
  acceptLegal: z.unknown().refine(legalAcceptedFromForm, LEGAL_ACCEPT_ERROR),
});
export type SignupInputType = z.input<typeof SignupInput> & { acceptLegal?: boolean | string };

export const ResetPasswordInput = z.object({
  password: NewPassword,
  /** Solo sin la cookie de recovery (cambio de clave desde una sesión común). */
  currentPassword: z.string().max(200).optional().or(z.literal("")),
});
export type ResetPasswordInputType = z.input<typeof ResetPasswordInput>;

export const OnboardingClinicInput = z.object({
  name: z.string().trim().min(2, "Nombre del consultorio requerido").max(80),
  // GA WA2 · TEL-S1 (filas 15-16): el teléfono (cualquiera) y el WhatsApp (celular) del consultorio en E.164. Antes se
  // guardaban como se tipearon (solo una regex de caracteres) y Configuración era la única puerta que normalizaba
  // `Tenant.whatsapp`. Vacío → null, como el `|| null` de `saveOnboardingClinic`.
  phone: phoneField({ optional: true }).optional(),
  whatsapp: phoneField({ mobileOnly: true, optional: true }).optional(),
  publicEmail: z.string().trim().toLowerCase().email("Email inválido").max(120).optional().or(z.literal("")),
  // EV0 (EV-O): tipo de consultorio (`TenantVertical`, inline como el resto).
  // Opcional: sin valor el alta nace KINESIOLOGY (default de la base) y una
  // re-entrada al paso no toca la vertical.
  vertical: z.enum(["GENERAL", "KINESIOLOGY"], { message: "Elegí el tipo de consultorio" }).optional(),
});
export type OnboardingClinicInputType = z.input<typeof OnboardingClinicInput>;

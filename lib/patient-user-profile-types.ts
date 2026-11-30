/**
 * PP-K-ACC (W1, plan §33 §5.1 «Perfil del hub»; D-PP-12/13/14/20, R6, G3): contrato de la CUENTA del paciente
 * (`PatientUserProfile` + `PatientUserAddress`, M27). Puro (zod + tipos): lo consumen las actions de ACC
 * (`lib/patient-user-profile{,-internal}.ts`, W2) y las páginas de Perfil del hub (UI-PERFIL, W4).
 *
 * Por qué los schemas copian los CHECK de M27 regla por regla (`prisma/migrations/20261111120000_pp_portal_paciente`):
 * un input que pasa zod NUNCA puede dar 23514 en el INSERT/UPDATE. Un 23514 adentro de la tx de ACC llega como
 * excepción (no como `ActionResult`) y el paciente vería «Algo salió mal» por un CP de 3 letras. Las diferencias con
 * la base son todas en el sentido seguro (zod más estricto) y están anotadas abajo. El test de paridad
 * (`tests/unit/pp-k-acc-profile.test.ts`) lee el SQL de M27 y falla si un rango se mueve sin tocar este archivo.
 *
 * Tres detalles de Postgres que el schema reproduce a propósito:
 *   - `char_length` cuenta PUNTOS DE CÓDIGO; `String#length` de JS cuenta unidades UTF-16 (un emoji = 2). Con `.min(3)`
 *     de zod, «𝒜𝒜» (2 puntos, 4 unidades) pasaría y la base lo rechazaría. Por eso los topes van con `sqlCharLength`.
 *   - `btrim(x)` sin segundo argumento recorta SOLO espacios. Acá se recorta con `trim()` de JS (todo blanco) y se guarda
 *     el valor recortado: entonces `btrim(guardado) = guardado` y el «no-blanco» de la base se cumple solo.
 *   - Postgres no guarda U+0000 en `text` (22021) ni surrogates sueltos: se rechazan antes. En los campos de una línea
 *     tampoco entran caracteres de control (un salto de línea en «Calle y número» no es un dato).
 *
 * C-PP6: los DTO son allow-list. Los mappers `to*DTO` copian clave por clave (nunca `...row`): `userId`, `archivedAt`,
 * `createdAt` y los términos no salen. Las claves permitidas están en `*_DTO_KEYS` y el test las compara con la salida.
 *
 * Identidad (C-PP1): ningún input lleva `userId`. ACC lo toma SIEMPRE de la sesión verificada (`getPortalUser`) y
 * escribe por el canal service (las dos tablas son SERVICE_ONLY), con `where: { id, userId }` en cada domicilio.
 */
import { z } from "zod";
import { isProvinceCode, provinceName } from "@/lib/ar-provinces";
import { toARDateKey } from "@/lib/datetime-ar";
import { phonePatchField } from "@/lib/phone-schema";
import { PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY, isValidPassport, normalizePassport } from "@/lib/passport";
import type { ProvinceCode } from "@/lib/directory-types";
import type { ActionResult } from "@/lib/validation";
import type { PortalPendingChangeField } from "@/lib/portal-pending-changes";

// ─── Texto con las reglas de los CHECK ─────────────────────────────────────────────────────────────────────────────

/** Largo como `char_length` de Postgres: puntos de código, no unidades UTF-16. */
export function sqlCharLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** U+0000 (22021 en `text`) o un surrogate suelto (no es UTF-8 válido). */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** Control en un campo de una línea (incluye saltos de línea y tabs). */
const CONTROL_SINGLE = /[\u0000-\u001F\u007F]/;
/** Control en un texto largo: se permiten salto de línea, retorno y tab. */
const CONTROL_MULTI = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const BAD_CHARS_COPY = "Tiene caracteres que no se pueden guardar.";

type TextRule = { min?: number; max: number; multiline?: boolean; label?: string };

function tooShort(min: number, label?: string): string {
  if (min <= 1) return label ? `Completá ${label}.` : "Completá este dato.";
  return `Tiene que tener al menos ${min} caracteres.`;
}

/**
 * Texto obligatorio: recortado, sin caracteres imposibles y con `min..max` en puntos de código (= `char_length`).
 * `min` por defecto 1 (= `btrim(x) <> ''`).
 */
export function checkedText({ min = 1, max, multiline = false, label }: TextRule) {
  const control = multiline ? CONTROL_MULTI : CONTROL_SINGLE;
  return z
    .string({ required_error: tooShort(min, label), invalid_type_error: tooShort(min, label) })
    .trim()
    .refine((s) => !UNSTORABLE.test(s) && !control.test(s), BAD_CHARS_COPY)
    .refine((s) => sqlCharLength(s) >= min, tooShort(min, label))
    .refine((s) => sqlCharLength(s) <= max, `Puede tener hasta ${max} caracteres.`);
}

/** «Vacío» de un form: `undefined`, `null` o solo blancos → `null` (la columna queda NULL). */
const blankToNull = (v: unknown) => (v == null || (typeof v === "string" && v.trim() === "") ? null : v);

/** Texto opcional: vacío = NULL; si hay valor, las reglas de `checkedText`. */
export function optionalCheckedText(rule: TextRule) {
  return z.preprocess(blankToNull, checkedText(rule).nullable());
}

// ─── Identificadores y slugs de entrada ────────────────────────────────────────────────────────────────────────────

/** Id opaco (cuid) de una fila: solo forma; la pertenencia la valida ACC con `where: { id, userId }`. */
export const AccountRowId = z.string().trim().min(1).max(64);

/**
 * D-PP-12 «switch por consultorio al guardar»: a qué consultorios mandar el pedido de cambio. Slugs, no ids: es lo que
 * la UI ya tiene (`/portal/c/<slug>`). ACC resuelve cada uno con `requirePortalPatient(slug)` (vínculo por userId) y
 * descarta en silencio los que no son del paciente: un slug ajeno nunca crea un pedido.
 */
export const PropagateToSlugs = z
  .array(z.string().trim().min(1).max(100))
  .max(20)
  .default([])
  .transform((xs) => Array.from(new Set(xs)));

/** CAS opcional del form (ISO de `updatedAt` que vio la pantalla). */
const ExpectedUpdatedAt = z.string().datetime().optional();

// ─── Perfil (datos personales) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * DNI o pasaporte de la cuenta. `PatientUserProfile_documentId_check`: `^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$`.
 * Se guarda NORMALIZADO como `normalizeDocumentId` del turnero (`lib/public-booking-types.ts`): sin puntos, espacios
 * ni guiones y en mayúsculas («34.567.890» = «34567890»), así la precarga del turnero y el match del consultorio ven
 * el mismo valor. Más estricto que la base: cualquier otro carácter es rechazo (no se borra en silencio una «ñ»).
 */
export const PROFILE_DOCUMENT_ID_RE = /^[0-9A-Z]{4,20}$/;
export function normalizeAccountDocumentId(raw: string): string {
  return raw.replace(/[.\s-]/g, "").toUpperCase();
}
const DocumentIdField = z
  .string({ required_error: "Completá tu DNI.", invalid_type_error: "Completá tu DNI." })
  .trim()
  .refine((s) => /^[0-9A-Za-z.\s-]*$/.test(s), "Usá solo números y letras.")
  .transform(normalizeAccountDocumentId)
  .refine((s) => s.length >= 4, "Completá tu DNI.")
  .refine((s) => PROFILE_DOCUMENT_ID_RE.test(s), "Revisá el DNI: puede tener hasta 20 números o letras.");

/**
 * Hotfix 29-nov (M42e, HF-PASS): pasaporte OPCIONAL de la cuenta, aparte del DNI (`PatientUserProfile_passport_check` =
 * `PASSPORT_RE`). Recortado y en mayúsculas (`normalizePassport`). `undefined` = no tocar (un llamador que no conoce el
 * campo no lo borra); `""`/null = borrar. Mismas reglas que `passportPatchField` de `lib/validation.ts`: copia y no import
 * a propósito, este archivo lo importan formularios del portal y `validation.ts` arrastra catálogo, planes y legales.
 */
export const PassportField = z
  .string()
  .max(PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY)
  .transform((v) => normalizePassport(v))
  .refine((v) => v === null || isValidPassport(v), PASSPORT_INVALID_COPY)
  .nullable()
  .optional();

/** `PatientUserProfile_dateOfBirth_check`: `>= 1900-01-01`. La app suma «no futura» (hoy en AR, no el día del host). */
export const DATE_OF_BIRTH_MIN = "1900-01-01";
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** «YYYY-MM-DD» que existe en el calendario (2026-02-30 no). */
export function isCalendarDate(s: string): boolean {
  if (!ISO_DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s;
}

/**
 * Fecha de nacimiento como fecha de calendario (`<input type="date">`, excepción de AGENTS §4: no se ancla a AR). Solo
 * «hoy» se calcula en AR, para que a las 22:30 del 10 el 11 todavía sea futuro.
 */
export const DateOfBirthField = z
  .string()
  .trim()
  .refine(isCalendarDate, "Revisá la fecha.")
  .refine((s) => s >= DATE_OF_BIRTH_MIN, "Revisá la fecha.")
  .refine((s) => s <= toARDateKey(new Date()), "La fecha no puede ser futura.");

/**
 * GA WA2 · TEL-S1 (C-TEL-2, «Adopción» filas 7-8): el teléfono de la cuenta se guarda en E.164 (`+5491123456789`, que
 * entra en `PatientUserProfile_phone_check` 6..30). Antes era texto libre de 6 a 30 y la propagación a los consultorios
 * llevaba el número como se tipeó.
 * D-TEL-4: `undefined` = no tocar. El form de «Datos personales» manda el resto entero pero el celular solo si se
 * editó: un crudo viejo que no parsea no bloquea cambiar el nombre. Vacío o null = «Cargá el teléfono.» (la cuenta lo
 * pide). Acá es «cualquier teléfono»: la incorporación exige celular (`phoneField({ mobileOnly: true })`) en su
 * action, antes de llamar a `updateMyProfile`.
 */
const PhoneField = phonePatchField();

/**
 * Datos personales de la cuenta (pantalla «Datos personales» del hub). Reemplazo completo: el form manda todo, salvo el
 * teléfono, que viaja solo si se editó (D-TEL-4, ver `PhoneField`).
 */
export const MyProfileInput = z
  .object({
    // `PatientUserProfile_names_check`: 1..80 no-blanco (la base los admite NULL; la cuenta los pide).
    firstName: checkedText({ max: 80, label: "tu nombre" }),
    lastName: checkedText({ max: 80, label: "tu apellido" }),
    documentId: DocumentIdField,
    passport: PassportField,
    dateOfBirth: z.preprocess(blankToNull, DateOfBirthField.nullable()),
    phone: PhoneField,
    propagateToSlugs: PropagateToSlugs,
    expectedUpdatedAt: ExpectedUpdatedAt,
  })
  .strict();
export type MyProfileInputRaw = z.input<typeof MyProfileInput>;
export type MyProfileInputT = z.output<typeof MyProfileInput>;

// ─── Datos de facturación (D-PP-14, R6) ────────────────────────────────────────────────────────────────────────────

/** R6 / D-PP-14: la leyenda de «Datos de facturación» (literal del gate). */
export const BILLING_DATA_LEGEND = "Los usa el consultorio si te hace una factura.";
/** Segunda línea del prototipo (`design_source/pp0/hub.html`). */
export const BILLING_DATA_PRIVACY = "No los compartimos con nadie más.";
/** D-PP-14: no se guardan tarjetas. Copy del prototipo, al pie de Perfil. */
export const NO_CARDS_NOTE =
  "Tus tarjetas no se guardan acá. Si pagás con tu cuenta de Mercado Pago, la recuerda Mercado Pago. Tus pagos y comprobantes están en cada consultorio, en Pagos.";

/** `PatientUserProfile_billingTaxCondition_check` (los 4, en el orden del select del prototipo). */
export const BILLING_TAX_CONDITIONS = ["CONSUMIDOR_FINAL", "MONOTRIBUTO", "RESPONSABLE_INSCRIPTO", "EXENTO"] as const;
export type BillingTaxCondition = (typeof BILLING_TAX_CONDITIONS)[number];
export const BILLING_TAX_CONDITION_LABELS: Record<BillingTaxCondition, string> = {
  CONSUMIDOR_FINAL: "Consumidor final",
  MONOTRIBUTO: "Monotributista",
  RESPONSABLE_INSCRIPTO: "Responsable inscripto",
  EXENTO: "Exento",
};

/** El segmentado del prototipo: «CUIT o CUIL» / «DNI». No se guarda: se deriva del largo (11 = CUIT, 7-8 = DNI). */
export const BILLING_TAX_ID_KINDS = ["CUIT", "DNI"] as const;
export type BillingTaxIdKind = (typeof BILLING_TAX_ID_KINDS)[number];
export const BILLING_TAX_ID_KIND_LABELS: Record<BillingTaxIdKind, string> = { CUIT: "CUIT o CUIL", DNI: "DNI" };

/** `PatientUserProfile_billingTaxId_check`: DNI de 7 u 8 dígitos o CUIT de 11, sin separadores (9 y 10 dan 23514). */
export const BILLING_TAX_ID_RE = /^([0-9]{7,8}|[0-9]{11})$/;

/** Saca los separadores habituales («27-34567890-4», «34.567.890»). Otro carácter queda y lo rechaza la regex. */
export function normalizeBillingTaxId(raw: string): string {
  return raw.replace(/[.\s/-]/g, "");
}

/**
 * Dígito verificador del CUIT/CUIL (módulo 11, pesos 5432765432). Si da 10 el CUIT no existe (AFIP cambia el prefijo a
 * 23/24/33/34 para evitarlo). Más estricto que la base a propósito: un CUIT con un dígito cambiado en una factura es un
 * error que el consultorio no puede detectar a ojo.
 */
export function isValidCuit(digits: string): boolean {
  if (!/^[0-9]{11}$/.test(digits)) return false;
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = w.reduce((acc, wi, i) => acc + wi * Number(digits[i]), 0);
  const mod = 11 - (sum % 11);
  const dv = mod === 11 ? 0 : mod;
  return dv !== 10 && dv === Number(digits[10]);
}

export function billingTaxIdKindOf(id: string | null | undefined): BillingTaxIdKind | null {
  if (!id) return null;
  if (/^[0-9]{11}$/.test(id)) return "CUIT";
  if (/^[0-9]{7,8}$/.test(id)) return "DNI";
  return null;
}

/** Para mostrar: «27-34567890-4» / «34.567.890». Lo guardado (sin separadores) es lo que viaja a la base. */
export function formatBillingTaxId(id: string | null | undefined): string {
  if (!id) return "";
  if (/^[0-9]{11}$/.test(id)) return `${id.slice(0, 2)}-${id.slice(2, 10)}-${id.slice(10)}`;
  if (/^[0-9]{7,8}$/.test(id)) return id.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return id;
}

/**
 * «Datos de facturación»: los tres juntos (la base los admite sueltos; un dato de facturación a medias no le sirve al
 * consultorio). Reglas de la app sobre la base:
 *   - el número tiene que ser del tipo elegido (11 con CUIT, 7-8 con DNI) y el CUIT con su verificador;
 *   - Monotributo, Responsable inscripto y Exento tienen CUIT por definición: con DNI solo Consumidor final.
 */
export const BillingDataInput = z
  .object({
    // `PatientUserProfile_billingName_check`: 1..120 no-blanco.
    billingName: checkedText({ max: 120, label: "el nombre o la razón social" }),
    billingTaxIdKind: z.enum(BILLING_TAX_ID_KINDS, { errorMap: () => ({ message: "Elegí CUIT o DNI." }) }),
    billingTaxId: z
      .string({ required_error: "Completá el número.", invalid_type_error: "Completá el número." })
      .trim()
      .transform(normalizeBillingTaxId)
      .refine((s) => s.length > 0, "Completá el número."),
    billingTaxCondition: z.enum(BILLING_TAX_CONDITIONS, {
      errorMap: () => ({ message: "Elegí la condición frente al IVA." }),
    }),
  })
  .strict()
  .superRefine((v, ctx) => {
    const issue = (message: string, path: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
    if (v.billingTaxIdKind === "CUIT") {
      if (!/^[0-9]{11}$/.test(v.billingTaxId)) return issue("El CUIT tiene 11 números.", "billingTaxId");
      if (!isValidCuit(v.billingTaxId)) return issue("Revisá el CUIT: el último número no coincide.", "billingTaxId");
    } else {
      if (!/^[0-9]{7,8}$/.test(v.billingTaxId)) return issue("El DNI tiene 7 u 8 números.", "billingTaxId");
      if (v.billingTaxCondition !== "CONSUMIDOR_FINAL") {
        return issue("Con esa condición frente al IVA va el CUIT.", "billingTaxIdKind");
      }
    }
  });
export type BillingDataInputRaw = z.input<typeof BillingDataInput>;
export type BillingDataInputT = z.output<typeof BillingDataInput>;

// ─── Domicilios (D-PP-13, D-PP-20) ─────────────────────────────────────────────────────────────────────────────────

/** D-PP-13: hasta 5 domicilios vivos por cuenta (los archivados no cuentan: «Quitar» libera el lugar). */
export const MAX_ACCOUNT_ADDRESSES = 5;
export const ADDRESSES_FOOT =
  "Podés guardar hasta 5. Tus consultorios ven solo el principal, y solo si aceptás compartirlo.";
/** D-PP-20: «Quitar» = archivar (el prototipo decía «Borrá»: nada se borra en forma definitiva). */
export const ADDRESSES_MAX_NOTE = "Ya tenés 5 domicilios, el máximo. Quitá uno para agregar otro.";
export const PRIMARY_ADDRESS_HINT = "Es el que pueden ver tus consultorios";
/** Pie de «Mandar el cambio a tus consultorios» (prototipo; D-PP-12: nombre y DNI no se propagan). */
export const PROPAGATION_FOOT =
  // HF-PASS (M42e): el pasaporte también viaja (no es único en la ficha y el consultorio lo aprueba); el DNI sigue sin viajar.
  "Se manda el celular, la fecha de nacimiento y el pasaporte. El nombre y el DNI no: si cambiaron, avisale al consultorio.";

/** `PatientUserAddress_postalCode_check` / `Patient_address_check`: `^[A-Za-z0-9]{4,8}$`. Se guarda en mayúsculas (CPA). */
export const POSTAL_CODE_RE = /^[A-Za-z0-9]{4,8}$/;
const PostalCodeField = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .refine((s) => POSTAL_CODE_RE.test(s), "Revisá el código postal: de 4 a 8 letras o números, sin espacios.")
    .nullable()
);

/** `provinceCode` de las 24 jurisdicciones (`AR_PROVINCE_CODES`, = `Location_provinceCode_check` de M11). */
export const ProvinceCodeField = z
  .string({ required_error: "Elegí la provincia.", invalid_type_error: "Elegí la provincia." })
  .refine(isProvinceCode, "Elegí la provincia.")
  .transform((s) => s as ProvinceCode);

/**
 * Campos del domicilio que comparten la cuenta (`PatientUserAddress`) y la ficha (`Patient.address*`): los mismos rangos
 * en los dos CHECK. Lo usa también `lib/portal-pending-changes.ts` (el domicilio que viaja a la ficha).
 */
export const AddressCoreShape = {
  line: checkedText({ min: 3, max: 120, label: "la calle y el número" }),
  unit: optionalCheckedText({ max: 40 }),
  city: checkedText({ min: 2, max: 80, label: "la localidad" }),
  provinceCode: ProvinceCodeField,
  postalCode: PostalCodeField,
};

/** Domicilio de la cuenta: lo de la ficha + etiqueta e indicaciones (esas dos no viajan al consultorio). */
export const AddressFields = z
  .object({
    ...AddressCoreShape,
    // `PatientUserAddress_label_check`: ≤ 40 no-blanco. «Casa», «Trabajo».
    label: optionalCheckedText({ max: 40 }),
    // `PatientUserAddress_notes_check`: ≤ 200 no-blanco. «Timbre, entre calles, referencias» (una línea en el form).
    notes: optionalCheckedText({ max: 200 }),
  })
  .strict();
export type AddressFieldsT = z.output<typeof AddressFields>;

export const AddAddressInput = AddressFields.extend({
  /** El switch «Domicilio principal». El primero de la cuenta es principal aunque llegue `false` (ver `planAddressMutation`). */
  isPrimary: z.boolean().default(false),
  propagateToSlugs: PropagateToSlugs,
}).strict();
export type AddAddressInputRaw = z.input<typeof AddAddressInput>;

export const UpdateAddressInput = AddressFields.extend({
  id: AccountRowId,
  isPrimary: z.boolean(),
  propagateToSlugs: PropagateToSlugs,
  expectedUpdatedAt: ExpectedUpdatedAt,
}).strict();
export type UpdateAddressInputRaw = z.input<typeof UpdateAddressInput>;

/** D-PP-20: «Quitar» = `archivedAt`, nunca DELETE (pp_no_hard_delete da P0001). */
export const ArchiveAddressInput = z.object({ id: AccountRowId, propagateToSlugs: PropagateToSlugs }).strict();
export type ArchiveAddressInputRaw = z.input<typeof ArchiveAddressInput>;

export const SetPrimaryAddressInput = z.object({ id: AccountRowId, propagateToSlugs: PropagateToSlugs }).strict();
export type SetPrimaryAddressInputRaw = z.input<typeof SetPrimaryAddressInput>;

/** Lo mínimo de un domicilio VIVO para decidir el principal (ACC lo lee con `archivedAt: null`). */
export type LiveAddressLite = { id: string; isPrimary: boolean; createdAt: Date | string };

export type AddressOp =
  | { kind: "add"; isPrimary: boolean }
  | { kind: "update"; id: string; isPrimary: boolean; coreChanged: boolean }
  | { kind: "setPrimary"; id: string }
  | { kind: "archive"; id: string };

/**
 * Plan del write. ACC lo ejecuta en UNA tx y en este orden (handoff de MIG: el único parcial
 * `PatientUserAddress_primary_key` es del principal VIVO; poner el nuevo antes de bajar el viejo da 23505):
 *   1. `demoteId`  → `isPrimary = false`;
 *   2. la operación (INSERT / UPDATE / `archivedAt = now()` + `isPrimary = false` si se archiva el principal);
 *   3. `promoteId` → `isPrimary = true` (solo al archivar el principal).
 * `primaryChanged` = el domicilio que ve el consultorio cambió (cuál es, o su contenido): ACC arma el pedido de cambio
 * para los `propagateToSlugs` solo en ese caso (D-PP-13).
 */
export type AddressPlan =
  | {
      ok: true;
      demoteId: string | null;
      promoteId: string | null;
      /** Para `add`: el nuevo queda principal. */
      newIsPrimary: boolean;
      primaryChanged: boolean;
    }
  | { ok: false; reason: "max" | "not_found" | "needs_primary" };

export const ADDRESS_PLAN_COPY: Record<Exclude<AddressPlan, { ok: true }>["reason"], string> = {
  max: ADDRESSES_MAX_NOTE,
  not_found: "Ese domicilio ya no está. Actualizá la página.",
  needs_primary: "Tiene que haber un domicilio principal. Elegí otro como principal antes de cambiar este.",
};

const createdMs = (a: LiveAddressLite) => +new Date(a.createdAt);

/**
 * D-PP-13 «hasta 5, uno principal», puro. Invariante: con al menos un domicilio vivo hay exactamente un principal.
 *   - el primero que se agrega es principal siempre;
 *   - un principal no se «des-marca» (hay que elegir otro): `needs_primary`;
 *   - al quitar el principal, sube el vivo más viejo (el orden en que el paciente los cargó); sin otro, queda ninguno.
 * `live` puede venir desordenado. Un id que no está en `live` (de otra cuenta, o archivado) es `not_found`.
 */
export function planAddressMutation(live: readonly LiveAddressLite[], op: AddressOp): AddressPlan {
  const primary = live.find((a) => a.isPrimary) ?? null;
  const none = { demoteId: null, promoteId: null, newIsPrimary: false, primaryChanged: false };

  if (op.kind === "add") {
    if (live.length >= MAX_ACCOUNT_ADDRESSES) return { ok: false, reason: "max" };
    if (!primary) return { ok: true, ...none, newIsPrimary: true, primaryChanged: true };
    if (op.isPrimary) return { ok: true, ...none, demoteId: primary.id, newIsPrimary: true, primaryChanged: true };
    return { ok: true, ...none };
  }

  const target = live.find((a) => a.id === op.id);
  if (!target) return { ok: false, reason: "not_found" };

  switch (op.kind) {
    case "update": {
      if (target.isPrimary && !op.isPrimary) return { ok: false, reason: "needs_primary" };
      if (!target.isPrimary && (op.isPrimary || !primary)) {
        return { ok: true, ...none, demoteId: primary?.id ?? null, promoteId: target.id, primaryChanged: true };
      }
      return { ok: true, ...none, primaryChanged: target.isPrimary && op.coreChanged };
    }
    case "setPrimary": {
      if (target.isPrimary) return { ok: true, ...none };
      return { ok: true, ...none, demoteId: primary?.id ?? null, promoteId: target.id, primaryChanged: true };
    }
    case "archive": {
      if (!target.isPrimary) return { ok: true, ...none };
      const next = live
        .filter((a) => a.id !== target.id)
        .sort((a, b) => createdMs(a) - createdMs(b) || a.id.localeCompare(b.id))[0];
      return { ok: true, ...none, promoteId: next?.id ?? null, primaryChanged: true };
    }
  }
}

/** ¿Cambió lo que ve el consultorio? (etiqueta e indicaciones no cuentan). */
export function addressCoreChanged(
  a: Pick<AddressFieldsT, "line" | "unit" | "city" | "provinceCode" | "postalCode">,
  b: Pick<AddressFieldsT, "line" | "unit" | "city" | "provinceCode" | "postalCode">
): boolean {
  return (
    a.line !== b.line ||
    (a.unit ?? null) !== (b.unit ?? null) ||
    a.city !== b.city ||
    a.provinceCode !== b.provinceCode ||
    (a.postalCode ?? null) !== (b.postalCode ?? null)
  );
}

// ─── «Eliminar mi cuenta» (BC4 C-ARC8; antes G3, D-PP-20) ──────────────────────────────────────────────────────────

/**
 * BC4 (ARC-PORT, D-ARC-14): «Eliminar mi cuenta» ARCHIVA la cuenta en el acto (`lib/patient-account-archive-internal.ts`)
 * y la restaura solo Plataforma, a pedido. Reemplaza el ticket de G3, que no tocaba nada. Ajustes sigue mostrando las
 * instrucciones públicas (las que pide Meta para el login con Facebook): `/privacidad#eliminar-cuenta` describe la baja
 * inmediata y la recuperación por soporte (ARC-U-PORT, W3).
 */
export const ACCOUNT_DELETION_INFO_HREF = "/privacidad#eliminar-cuenta";
export const RequestAccountDeletionInput = z
  .object({
    /** La casilla «Entiendo…» del prototipo: sin ella no se manda nada. */
    confirm: z.literal(true, { errorMap: () => ({ message: "Marcá la casilla para confirmar el pedido." }) }),
    /**
     * Opcional: por qué se va. Desde BC4 no viaja a ningún lado (no hay ticket) y nunca a un log: se valida y se
     * descarta, así la UI de PP no se rompe. ARC-U-PORT (W3) decide si el campo sigue.
     */
    message: optionalCheckedText({ max: 1000, multiline: true }),
  })
  .strict();
export type RequestAccountDeletionInputRaw = z.input<typeof RequestAccountDeletionInput>;

/** `UserProfile.archivedReason` (CHECK `UserProfile_archived_check` de M34): desde el portal o desde Plataforma. */
export const ACCOUNT_ARCHIVED_REASONS = ["portal_self", "platform"] as const;
export type AccountArchivedReason = (typeof ACCOUNT_ARCHIVED_REASONS)[number];
/** `PatientUserAddress.archivedReason` (CHECK de M34): lo quitó el paciente, o se fue con la cuenta. */
export const ADDRESS_ARCHIVED_REASONS = ["user", "account"] as const;
export type AddressArchivedReason = (typeof ADDRESS_ARCHIVED_REASONS)[number];

/** Copy de archivar / restaurar la cuenta (C-ARC8, D-ARC-15). Voseo, sin datos de la persona. */
export const PORTAL_ACCOUNT_COPY = {
  staff:
    "Esta cuenta también es del equipo de un consultorio: no se puede dar de baja desde el portal. Escribinos desde la página de privacidad.",
  notFound: "No encontramos la cuenta. Actualizá la página.",
  alreadyArchived: "Esta cuenta ya está dada de baja.",
  disabled: "Esta cuenta está deshabilitada. Escribinos desde la página de privacidad.",
  notArchived: "Esta cuenta no está archivada.",
  failed: "No pudimos completar el cambio. Probá de nuevo en un momento.",
  addressNotRestorable: "Ese domicilio se archivó junto con la cuenta: vuelve solo si se restaura la cuenta.",
} as const;

/** C-ARC8: restaurar un domicilio que quitó el paciente (solo `archivedReason IS NULL OR 'user'`). */
export const RestoreAddressInput = z.object({ id: AccountRowId, propagateToSlugs: PropagateToSlugs }).strict();
export type RestoreAddressInputRaw = z.input<typeof RestoreAddressInput>;

/** Fila de «Archivados» en Ajustes: el domicilio + cuándo se quitó (solo los que puede restaurar el paciente). */
export type MyArchivedAddressDTO = MyAddressDTO & { archivedAt: string };

// ─── DTO (C-PP6: allow-list) ───────────────────────────────────────────────────────────────────────────────────────

export const MY_PROFILE_DTO_KEYS = ["firstName", "lastName", "documentId", "passport", "dateOfBirth", "phone", "updatedAt"] as const;
export type MyProfileDTO = {
  firstName: string | null;
  lastName: string | null;
  documentId: string | null;
  /** HF-PASS (M42e): pasaporte opcional de la cuenta. Opcional en el tipo (fixtures viejos); `toMyProfileDTO` lo manda. */
  passport?: string | null;
  /** «YYYY-MM-DD» (fecha de calendario). */
  dateOfBirth: string | null;
  phone: string | null;
  /** ISO; el form lo devuelve como `expectedUpdatedAt`. null = la cuenta todavía no tiene perfil. */
  updatedAt: string | null;
};

export const MY_BILLING_DTO_KEYS = ["billingName", "billingTaxId", "billingTaxIdKind", "billingTaxCondition"] as const;
export type MyBillingDTO = {
  billingName: string | null;
  /** Sin separadores (lo guardado); la UI lo muestra con `formatBillingTaxId`. */
  billingTaxId: string | null;
  billingTaxIdKind: BillingTaxIdKind | null;
  billingTaxCondition: BillingTaxCondition | null;
};

export const MY_ADDRESS_DTO_KEYS = [
  "id",
  "label",
  "line",
  "unit",
  "city",
  "provinceCode",
  "provinceName",
  "postalCode",
  "notes",
  "isPrimary",
  "updatedAt",
] as const;
export type MyAddressDTO = {
  id: string;
  label: string | null;
  line: string;
  unit: string | null;
  city: string;
  provinceCode: ProvinceCode;
  provinceName: string;
  postalCode: string | null;
  notes: string | null;
  isPrimary: boolean;
  /** ISO (CAS de `updateAddress`). */
  updatedAt: string;
};

export const MY_ACCOUNT_DTO_KEYS = [
  "email",
  "signInProvider",
  "onboarded",
  "profile",
  "billing",
  "addresses",
  "canAddAddress",
  "clinics",
] as const;
export type MyAccountDTO = {
  /** El email de la sesión (no se edita desde el perfil: es la llave del login). */
  email: string;
  /** Tag «Ingresás con Google» del prototipo. `null` = no se sabe (no se inventa). */
  signInProvider: "email" | "google" | "facebook" | null;
  /** Incorporación hecha (nombre, DNI, teléfono y Términos). */
  onboarded: boolean;
  profile: MyProfileDTO;
  billing: MyBillingDTO;
  /** Solo los VIVOS, el principal primero y después por fecha de alta. */
  addresses: MyAddressDTO[];
  canAddAddress: boolean;
  /** Consultorios vinculados, para los switches «Mandar el cambio a…» (D-PP-12). Sin datos de la ficha. */
  clinics: { slug: string; name: string }[];
};

/** Fila de `PatientUserProfile` como la lee Prisma (puede traer más columnas: no salen). */
export type ProfileRowLike = {
  firstName: string | null;
  lastName: string | null;
  documentId: string | null;
  /** HF-PASS: opcional en el tipo (una fila leída sin la columna da `null`). */
  passport?: string | null;
  dateOfBirth: Date | null;
  phone: string | null;
  billingName: string | null;
  billingTaxId: string | null;
  billingTaxCondition: string | null;
  updatedAt: Date;
};

/** `@db.Date` llega como medianoche UTC: se lee con `toISOString().slice(0, 10)` (AUDIT §5.11). */
function dateOnly(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

export function toMyProfileDTO(row: ProfileRowLike | null): MyProfileDTO {
  return {
    firstName: row?.firstName ?? null,
    lastName: row?.lastName ?? null,
    documentId: row?.documentId ?? null,
    passport: row?.passport ?? null,
    dateOfBirth: dateOnly(row?.dateOfBirth ?? null),
    phone: row?.phone ?? null,
    updatedAt: row ? row.updatedAt.toISOString() : null,
  };
}

export function toMyBillingDTO(row: ProfileRowLike | null): MyBillingDTO {
  const cond = row?.billingTaxCondition ?? null;
  return {
    billingName: row?.billingName ?? null,
    billingTaxId: row?.billingTaxId ?? null,
    billingTaxIdKind: billingTaxIdKindOf(row?.billingTaxId),
    billingTaxCondition: (BILLING_TAX_CONDITIONS as readonly string[]).includes(cond ?? "")
      ? (cond as BillingTaxCondition)
      : null,
  };
}

/** Fila de `PatientUserAddress` (puede traer `userId`, `archivedAt`, `createdAt`: no salen). */
export type AddressRowLike = {
  id: string;
  label: string | null;
  line: string;
  unit: string | null;
  city: string;
  provinceCode: string;
  postalCode: string | null;
  notes: string | null;
  isPrimary: boolean;
  updatedAt: Date;
};

export function toMyAddressDTO(row: AddressRowLike): MyAddressDTO {
  return {
    id: row.id,
    label: row.label,
    line: row.line,
    unit: row.unit,
    city: row.city,
    // El CHECK garantiza uno de los 24; el cast no inventa nada.
    provinceCode: row.provinceCode as ProvinceCode,
    provinceName: provinceName(row.provinceCode) ?? row.provinceCode,
    postalCode: row.postalCode,
    notes: row.notes,
    isPrimary: row.isPrimary,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Orden de la lista: el principal primero, después por alta (el orden en que el paciente los cargó). */
export function sortAccountAddresses<T extends { isPrimary: boolean; createdAt: Date }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || +a.createdAt - +b.createdAt);
}

// ─── Firmas de las actions de ACC (W2; solo tipos) ─────────────────────────────────────────────────────────────────

/** Resultado de un guardado que puede mandar pedidos de cambio (D-PP-12): a quién se mandó y qué campos, sin valores. */
export type PropagationResult = {
  sentTo: { slug: string; name: string }[];
  fields: PortalPendingChangeField[];
};

/**
 * `lib/patient-user-profile.ts` ("use server", ACC): cada una `getPortalUser()` → zod → service con el userId de la
 * sesión. Un archivo "use server" exporta solo funciones async: ACC las declara como
 * `export async function getMyAccount(): ReturnType<GetMyAccountAction> { … }`.
 */
export type GetMyAccountAction = () => Promise<ActionResult<MyAccountDTO>>;
/** Datos personales + pedidos de cambio de celular y fecha de nacimiento (nunca nombre ni DNI) a `propagateToSlugs`. */
export type UpdateMyProfileAction = (input: MyProfileInputRaw) => Promise<ActionResult<PropagationResult>>;
export type AddAddressAction = (input: AddAddressInputRaw) => Promise<ActionResult<{ id: string } & PropagationResult>>;
export type UpdateAddressAction = (input: UpdateAddressInputRaw) => Promise<ActionResult<PropagationResult>>;
/** «Quitar» (D-PP-20). Si era el principal sube otro (`planAddressMutation`) y eso se propaga como cualquier cambio. */
export type ArchiveAddressAction = (
  input: ArchiveAddressInputRaw
) => Promise<ActionResult<{ newPrimaryId: string | null } & PropagationResult>>;
export type SetPrimaryAddressAction = (input: SetPrimaryAddressInputRaw) => Promise<ActionResult<PropagationResult>>;
/** No se propaga: los datos de facturación los lee el consultorio cuando factura (R6), no van a la ficha. */
export type UpdateBillingDataAction = (input: BillingDataInputRaw) => Promise<ActionResult<MyBillingDTO>>;
/**
 * BC4 (C-ARC8): archiva la cuenta de la sesión en el acto. Devuelve `requested` cuando la baja QUEDÓ HECHA (el nombre
 * viene del ticket de G3 y se conserva para no romper la UI de PP; `already_requested` ya no sale: una cuenta dada de
 * baja no tiene sesión). ARC-U-PORT (W3) cambia el copy de `requested` a «Diste de baja tu cuenta» (ARC-PORT-H2).
 */
export type RequestAccountDeletionAction = (
  input: RequestAccountDeletionInputRaw
) => Promise<ActionResult<{ status: "archived" }>>;

/** Para chequear en ACC con `satisfies` que el módulo cumple el contrato entero. */
export type PatientUserProfileActions = {
  getMyAccount: GetMyAccountAction;
  updateMyProfile: UpdateMyProfileAction;
  addAddress: AddAddressAction;
  updateAddress: UpdateAddressAction;
  archiveAddress: ArchiveAddressAction;
  setPrimaryAddress: SetPrimaryAddressAction;
  updateBillingData: UpdateBillingDataAction;
  requestAccountDeletion: RequestAccountDeletionAction;
};


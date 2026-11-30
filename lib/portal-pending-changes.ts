/**
 * P4-C (ES4, brief §3.5): forma de los cambios de datos que el paciente pide desde el portal (`PatientChangeRequest.changes`,
 * M1 `plans_booking_link`). Literal de PLANES §12:
 *   { phone?: string|null; email?: string|null;
 *     emergencyContact?: { name: string; relation?: string|null; phone: string } | null;
 *     coverage?: { insurerName: string; planName?: string|null; memberId?: string|null } }
 *
 * Puro (sin DB ni `server-only`): lo usan la action del portal que escribe la solicitud, la del consultorio que la aplica
 * (S24r) y la UI de los dos lados.
 *
 * - `.strict()` en la raíz Y en los objetos anidados: una clave extra (p. ej. `coverage.insurerId`, `dni`) es rechazo, no se
 *   descarta en silencio. Sin eso, el paciente podría colar campos que el consultorio después aplica sin verlos.
 * - Tope de bytes = espejo de `PatientChangeRequest_changes_check` (`octet_length(changes::text) <= 4096`): rechazar acá con
 *   un error de validación en vez de que el INSERT reviente con una violación de CHECK. Ojo: el texto de `jsonb` agrega un
 *   espacio después de `:` y `,`, así que es algo más largo que `JSON.stringify`; con los topes por campo de abajo (≈500
 *   caracteres en total, ≈3 KB aun si todo fueran escapes `\u00XX`) el tope de bytes no se alcanza, y queda como red por si
 *   un tope por campo se agranda.
 * - «Al menos una clave»: una solicitud vacía no tiene nada que revisar y solo ensucia la bandeja del consultorio.
 *
 * PP-K-ACC (W1, plan §33; D-PP-12 / D-PP-13): se suman `dateOfBirth` y `address`, AL FINAL del orden fijo (los pedidos
 * viejos se leen y auditan igual). Vienen del perfil de la CUENTA (`lib/patient-user-profile-types.ts`): el perfil es
 * precarga + pedidos de cambio opt-in por consultorio; DNI y nombre no se propagan (no hay clave para ellos y el
 * `.strict()` los rechaza). El domicilio que viaja es el principal, sin etiqueta ni indicaciones (eso es de la cuenta),
 * con las mismas reglas que `Patient_address_check` (M27): aprobarlo nunca da 23514. `address: null` = el paciente se
 * quedó sin domicilio principal y pide que se borre (el consultorio decide). La fecha no admite `null`: borrarla en la
 * cuenta no le borra un dato a la ficha.
 * - El tope de bytes se mira también con el texto de `jsonb` (`pendingChangesJsonbByteLength`): es el que mide el CHECK.
 *
 * HF-PASS (hotfix 29-nov, M42e): se suma `passport`, al final. A diferencia del DNI SÍ viaja como pedido: no es único en la
 * ficha (no hay choque posible con otra) y es un pedido que el consultorio ve y aprueba, igual que la fecha de nacimiento.
 * Sin `null` (como la fecha): borrarlo en la cuenta no le borra el dato a la ficha.
 */
import { z } from "zod";
import { provinceName } from "@/lib/ar-provinces";
import { AddressCoreShape, DateOfBirthField } from "@/lib/patient-user-profile-types";
import { phoneField, phonePatchField } from "@/lib/phone-schema";
import { PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY, isValidPassport, normalizePassport } from "@/lib/passport";
import type { ProvinceCode } from "@/lib/directory-types";

/** Espejo de `PatientChangeRequest_changes_check` (M1). */
export const PORTAL_PENDING_CHANGES_MAX_BYTES = 4096;

export const PORTAL_PENDING_CHANGE_FIELDS = [
  "phone",
  "email",
  "emergencyContact",
  "coverage",
  "dateOfBirth",
  "address",
  // HF-PASS (M42e, 29-nov): AL FINAL del orden fijo (los pedidos viejos se leen y auditan igual).
  "passport",
] as const;
export type PortalPendingChangeField = (typeof PORTAL_PENDING_CHANGE_FIELDS)[number];

/** Domicilio de la ficha (`Patient.address*` sin `addressUpdatedAt`, que lo pone quien aplica). */
export type PortalPendingAddressT = {
  line: string;
  unit?: string | null;
  city: string;
  provinceCode: ProvinceCode;
  postalCode?: string | null;
};

export type PortalPendingChangesT = {
  phone?: string | null;
  email?: string | null;
  emergencyContact?: { name: string; relation?: string | null; phone: string } | null;
  coverage?: { insurerName: string; planName?: string | null; memberId?: string | null };
  /** «YYYY-MM-DD», fecha de calendario (como `PatientUpdate.dateOfBirth`). */
  dateOfBirth?: string;
  address?: PortalPendingAddressT | null;
  /** HF-PASS (M42e): pasaporte nuevo, recortado y en mayúsculas. Sin `null`: borrarlo en la cuenta no se lo borra a la ficha. */
  passport?: string;
};

/**
 * HF-PASS (M42e): el pasaporte del pedido, con la regla del CHECK `Patient_passport_check` (aprobarlo nunca da 23514).
 * Normaliza también acá (un pedido guardado o armado a mano en minúsculas sale igual que el de la cuenta). Vacío = rechazo:
 * un pedido no borra el pasaporte de la ficha.
 */
const PassportChange = z
  .string()
  .max(PASSPORT_INPUT_MAX, PASSPORT_INVALID_COPY)
  .transform((v) => normalizePassport(v) ?? "")
  .refine(isValidPassport, PASSPORT_INVALID_COPY);

/** Texto obligatorio, recortado, no vacío y con tope (en caracteres). */
const req = (max: number) => z.string().trim().min(1).max(max);
/** Texto opcional: `null` borra el valor; un string vacío no es un valor (se manda `null`). */
const opt = (max: number) => req(max).nullable().optional();

/**
 * Teléfono GUARDADO: 6 a 30 caracteres (ES4-Z B2; antes alcanzaba con 1). Es la regla de LECTURA (D-TEL-2, lectura
 * tolerante): los pedidos de antes de GA WA2 tienen el número como se tipeó y siguen siendo pedidos válidos para el
 * consultorio (`parseStoredChanges`, la fusión de `upsertPendingChangeRequest`, «Mis datos»). Un E.164 también la pasa.
 */
const storedPhone = () => z.string().trim().min(6).max(30);

/**
 * GA WA2 · TEL-S1 (C-TEL-2, «Adopción» filas 9-10): lo que el paciente MANDA se guarda en E.164. Cualquier teléfono
 * (fijo, celular o del exterior). `phone: null` / `""` sigue siendo «borralo» y ausente, «no lo cambio».
 */
type PhoneRules = { phone: () => z.ZodTypeAny; emergencyPhone: () => z.ZodTypeAny };
const READ_RULES: PhoneRules = { phone: () => storedPhone().nullable().optional(), emergencyPhone: storedPhone };
const WRITE_RULES: PhoneRules = {
  phone: () => phonePatchField({ optional: true }).optional(),
  emergencyPhone: () => phoneField(),
};

const emergencyContact = (r: PhoneRules) =>
  z
    .object({
      name: req(80),
      relation: opt(40),
      phone: r.emergencyPhone(),
    })
    .strict();

const Coverage = z
  .object({
    insurerName: req(80),
    planName: opt(80),
    memberId: opt(40),
  })
  .strict();

/** Mismos campos y reglas que el domicilio de la cuenta, sin etiqueta ni indicaciones (= `Patient_address_check`). */
const Address = z.object(AddressCoreShape).strict();

/** Bytes UTF-8 de `JSON.stringify(value)` (contrato §3.5). */
export function pendingChangesByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "").length;
}

/** ¿Entra en el CHECK de la tabla? Exportado para testear el tope solo (los topes por campo no dejan llegar a 4097 B). */
export function fitsPendingChangesBudget(value: unknown): boolean {
  return pendingChangesByteLength(value) <= PORTAL_PENDING_CHANGES_MAX_BYTES;
}

/**
 * PP-K-ACC: bytes del texto de `jsonb` (`changes::text`, lo que mide `PatientChangeRequest_changes_check`). Postgres lo
 * imprime con un espacio después de cada `:` y `,` estructurales (`{"a": 1, "b": 2}`), así que es más largo que
 * `JSON.stringify`: un payload de 4096 B por JSON.stringify da 23514. Los escapes son los mismos que los de
 * JSON.stringify (control → `\u00XX`); el orden de las claves cambia pero el largo no.
 */
export function pendingChangesJsonbByteLength(value: unknown): number {
  const json = JSON.stringify(value);
  if (json === undefined) return 0;
  return new TextEncoder().encode(json).length + structuralSeparators(JSON.parse(json));
}

/** Cantidad de `:` y `,` estructurales de un valor ya pasado por JSON (sin `undefined`). */
function structuralSeparators(v: unknown): number {
  if (Array.isArray(v)) return Math.max(v.length - 1, 0) + v.reduce((n: number, x) => n + structuralSeparators(x), 0);
  if (v !== null && typeof v === "object") {
    const vals = Object.values(v as Record<string, unknown>);
    // n claves = n «:» + (n − 1) «,».
    return (vals.length > 0 ? 2 * vals.length - 1 : 0) + vals.reduce((n: number, x) => n + structuralSeparators(x), 0);
  }
  return 0;
}

// Input `unknown`: los campos del domicilio vienen de `AddressCoreShape` (preprocess: vacío → null), cuyo input zod tipa
// como `unknown`. El output (lo que se guarda y lo que leen los consumidores) es `PortalPendingChangesT`.
const pendingChangesSchema = (r: PhoneRules): z.ZodType<PortalPendingChangesT, z.ZodTypeDef, unknown> =>
  z
    .object({
      phone: r.phone(),
      email: z.string().trim().max(120).email().nullable().optional(),
      emergencyContact: emergencyContact(r).nullable().optional(),
      coverage: Coverage.optional(),
      dateOfBirth: DateOfBirthField.optional(),
      address: Address.nullable().optional(),
      passport: PassportChange.optional(),
    })
    .strict()
    .superRefine((v, ctx) => {
      const c = v as PortalPendingChangesT;
      if (changedFieldNames(c).length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "La solicitud no tiene ningún cambio." });
      }
      if (!fitsPendingChangesBudget(c) || pendingChangesJsonbByteLength(c) > PORTAL_PENDING_CHANGES_MAX_BYTES) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "La solicitud es demasiado grande." });
      }
    }) as unknown as z.ZodType<PortalPendingChangesT, z.ZodTypeDef, unknown>;

/**
 * El contrato de un pedido YA GUARDADO (lectura tolerante, D-TEL-2): lo usan quien lo lee, quien lo fusiona con uno
 * nuevo y quien lo aplica. Un pedido nuevo entra por `PortalPendingChangesInput`.
 */
export const PortalPendingChanges = pendingChangesSchema(READ_RULES);

/**
 * GA WA2 · TEL-S1: el pedido que MANDA el paciente (`requestPortalProfileChange`). Igual a `PortalPendingChanges` salvo
 * los teléfonos, que se validan con `phoneField` y salen en E.164; lo que produce siempre pasa `PortalPendingChanges`.
 */
export const PortalPendingChangesInput = pendingChangesSchema(WRITE_RULES);

/**
 * Nombres de los campos que la solicitud toca, en orden fijo y SIN valores: es lo que va al audit log y a la bandeja del
 * consultorio / `PortalProfileDTO.pending` (los valores son datos personales y no se copian a otros lados).
 * Una clave presente con `undefined` no cuenta (JSON la descarta al guardar).
 */
export function changedFieldNames(c: PortalPendingChangesT): PortalPendingChangeField[] {
  return PORTAL_PENDING_CHANGE_FIELDS.filter((k) => Object.prototype.hasOwnProperty.call(c, k) && c[k] !== undefined);
}

// ─── PP-K-ACC: de la cuenta a la ficha (D-PP-12 / D-PP-13) ──────────────────────────────────────────────────────────

/** Domicilio de la cuenta tal como lo lee ACC (puede traer id, etiqueta, indicaciones, principal: no viajan). */
type AccountAddressLike = {
  line: string;
  unit?: string | null;
  city: string;
  provinceCode: string;
  postalCode?: string | null;
  /** Se ignoran: son de la cuenta y nunca viajan a la ficha. Están para poder pasar la fila o el DTO tal cual. */
  id?: string;
  label?: string | null;
  notes?: string | null;
  isPrimary?: boolean;
};

/** El domicilio que viaja a la ficha: solo los 5 campos de `Patient.address*` (clave por clave, nunca `...row`). */
export function pendingAddressFromAccount(a: AccountAddressLike | null): PortalPendingAddressT | null {
  if (!a) return null;
  return {
    line: a.line,
    unit: a.unit ?? null,
    city: a.city,
    provinceCode: a.provinceCode as ProvinceCode,
    postalCode: a.postalCode ?? null,
  };
}

function sameAddress(a: PortalPendingAddressT | null, b: PortalPendingAddressT | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.line === b.line &&
    (a.unit ?? null) === (b.unit ?? null) &&
    a.city === b.city &&
    a.provinceCode === b.provinceCode &&
    (a.postalCode ?? null) === (b.postalCode ?? null)
  );
}

/**
 * Lo que la cuenta tiene para mandarle a un consultorio. A propósito NO hay nombre, apellido, DNI ni email: D-PP-12
 * (nombre y DNI no se propagan; el email es la llave del login y lo maneja el vínculo). `primaryAddress: undefined` = el
 * guardado no tocó domicilios.
 */
export type AccountPropagationSnapshot = {
  phone?: string | null;
  dateOfBirth?: string | null;
  /** HF-PASS: como el celular, solo viaja un valor nuevo (vaciarlo en la cuenta no se lo borra a la ficha). */
  passport?: string | null;
  primaryAddress?: AccountAddressLike | null;
};

/**
 * Pedido de cambio para los consultorios elegidos a partir del ANTES y el DESPUÉS de un guardado de la cuenta: solo lo
 * que cambió y tiene valor (vaciar el celular o la fecha en la cuenta no le borra el dato a la ficha). El domicilio
 * cuenta si cambió el principal o su contenido; etiqueta e indicaciones no. `null` = no hay nada que mandar (no se crea
 * un pedido vacío). Lo que devuelve siempre pasa `PortalPendingChanges` si los valores vinieron de los schemas de la
 * cuenta (mismas reglas).
 */
export function accountPropagationChanges(args: {
  before: AccountPropagationSnapshot;
  after: AccountPropagationSnapshot;
}): PortalPendingChangesT | null {
  const { before, after } = args;
  const out: PortalPendingChangesT = {};
  if (after.phone != null && after.phone !== (before.phone ?? null)) out.phone = after.phone;
  if (after.dateOfBirth != null && after.dateOfBirth !== (before.dateOfBirth ?? null)) out.dateOfBirth = after.dateOfBirth;
  if (after.primaryAddress !== undefined) {
    const prev = pendingAddressFromAccount(before.primaryAddress ?? null);
    const next = pendingAddressFromAccount(after.primaryAddress);
    if (!sameAddress(prev, next)) out.address = next;
  }
  // HF-PASS (M42e): el pasaporte, después del domicilio (orden fijo de `PORTAL_PENDING_CHANGE_FIELDS`).
  if (after.passport != null && after.passport !== (before.passport ?? null)) out.passport = after.passport;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Las 6 columnas `Patient.address*` para aplicar un pedido aprobado: se escriben o se limpian JUNTAS
 * (`Patient_address_check`, todo NULL o completo; handoff de MIG). `now` = el reloj de quien aplica.
 */
export function patientAddressColumns(
  a: PortalPendingAddressT | null,
  now: Date
): {
  addressLine: string | null;
  addressUnit: string | null;
  addressCity: string | null;
  addressProvinceCode: string | null;
  addressPostalCode: string | null;
  addressUpdatedAt: Date | null;
} {
  if (!a) {
    return {
      addressLine: null,
      addressUnit: null,
      addressCity: null,
      addressProvinceCode: null,
      addressPostalCode: null,
      addressUpdatedAt: null,
    };
  }
  return {
    addressLine: a.line,
    addressUnit: a.unit ?? null,
    addressCity: a.city,
    addressProvinceCode: a.provinceCode,
    addressPostalCode: a.postalCode ?? null,
    addressUpdatedAt: now,
  };
}

/** Una línea para la bandeja del consultorio y el perfil: «Thames 1520, 4.° A · Palermo, Santa Fe · C1414». */
export function pendingAddressText(a: PortalPendingAddressT): string {
  const street = a.unit ? `${a.line}, ${a.unit}` : a.line;
  const place = `${a.city}, ${provinceName(a.provinceCode) ?? a.provinceCode}`;
  return [street, place, a.postalCode].filter(Boolean).join(" · ");
}

/**
 * Al revés de `patientAddressColumns`: el domicilio actual de la ficha para el «antes → después» de la bandeja. `null`
 * si la ficha no tiene (el CHECK garantiza todo o nada; una fila a medias, imposible en la base, también da `null`).
 */
export function patientAddressFromColumns(p: {
  addressLine: string | null;
  addressUnit: string | null;
  addressCity: string | null;
  addressProvinceCode: string | null;
  addressPostalCode: string | null;
}): PortalPendingAddressT | null {
  if (!p.addressLine || !p.addressCity || !p.addressProvinceCode) return null;
  return {
    line: p.addressLine,
    unit: p.addressUnit,
    city: p.addressCity,
    provinceCode: p.addressProvinceCode as ProvinceCode,
    postalCode: p.addressPostalCode,
  };
}

/** «1989-03-14» → «14/03/1989» (fecha de calendario: sin `Date`, sin zona horaria). */
export function pendingDateOfBirthText(d: string): string {
  const [y, m, day] = d.split("-");
  return y && m && day ? `${day}/${m}/${y}` : d;
}

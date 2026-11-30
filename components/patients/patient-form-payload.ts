/**
 * T3d-1u (plan §23.5): payloads de los formularios de paciente («Nuevo paciente» y «Editar datos»), fuera de los
 * componentes para poder fijarlos con un unit test (AGENTS §3: lógica pura en un módulo testeable).
 *
 * Modo `admin` (Secretaria, Admin, Facturación: nivel `admin` de la ficha, sin `clinical.read`): el payload **no lleva**
 * `notes`, `diagnosisTitle` ni `diagnosisNote`, ni siquiera vacías. `updatePatient` rechaza el pedido ENTERO si llega
 * cualquier clave clínica con valor («Las notas y el diagnóstico los edita el profesional a cargo.», T3c-1b), así que
 * mandar `notes: ""` como hacía el formulario completo dejaba a la recepción sin poder guardar ni el teléfono.
 * `createPatient` las ignora sin `clinical.read`, pero se omiten igual: el alta de la recepción no las pide.
 */

import type { PatientSex } from "@/lib/patient-sex";
import { parsePhone } from "@/lib/phone";
import { samePassport } from "@/lib/passport";
import { CLINICAL_SUMMARY_MAX } from "@/lib/patient-clinical-summary-types";

/** Lo único que se lee del form: `FormData` en el navegador, un objeto simple en el test. */
export type FormLike = { get(name: string): FormDataEntryValue | null };

export type PatientFormMode = "full" | "admin";

/**
 * Claves clínicas del paciente: nunca salen en modo `admin` (mismo set que `PATIENT_CLINICAL_KEYS` del server).
 *
 * BC2 · U-PAT (M32, decisión 1 de Martin): en modo `full` estas tres claves son «Mi diagnóstico» y «Mis notas
 * generales» de QUIEN GUARDA: `createPatient` / `updatePatient` las escriben en SU `PatientClinicalSummary` (autor = el
 * profesional del que guarda; nunca `Patient.notes/diagnosis*`, congeladas, ni el resumen de otro autor). Por eso el
 * formulario las manda siempre las tres (vaciar = borrar lo propio; sin resumen previo, vaciar no crea una fila) y el
 * valor inicial de «Editar paciente» es el resumen propio que trae el core `full`, nunca el de otro profesional.
 */
export const CLINICAL_FORM_KEYS = ["notes", "diagnosisTitle", "diagnosisNote"] as const;

/**
 * BC2 · U-PAT · rótulos de los campos clínicos de «Nuevo paciente» y «Editar paciente» (modo `full`): son el resumen
 * PROPIO de quien guarda. El autocompletado del turno (C-HCR9) usa solo el resumen del profesional DEL TURNO.
 */
export const PATIENT_SUMMARY_FORM_COPY = {
  diagnosisKine: "Mi diagnóstico (opcional)",
  diagnosisGeneral: "Mi motivo de consulta (opcional)",
  notes: "Mis notas generales",
  privacy: "Es parte de tu historia clínica: lo ven vos y quien la reciba cuando la compartas.",
  autofillHint: "Autocompleta el título y la descripción de tus turnos nuevos con este paciente.",
} as const;

/** Copy de los topes del resumen propio (= CHECK `PatientClinicalSummary_text_check` de M32, PA-5). */
export const CLINICAL_SUMMARY_TOO_LONG = `Tu diagnóstico o tus notas son muy largos: hasta ${CLINICAL_SUMMARY_MAX.diagnosisTitle} caracteres el título, ${CLINICAL_SUMMARY_MAX.diagnosisNote} la descripción y ${CLINICAL_SUMMARY_MAX.notes} las notas generales.`;

/**
 * BC2 · U-PAT: el resumen propio topa en 80 / 2000 / 4000 (antes 200 / 4000 sin CHECK, en `Patient`). Se frena en el
 * cliente con la copy de arriba, antes de mandar: el server rechazaría el pedido ENTERO (zod) y se perdería el resto de
 * lo editado en un «Datos inválidos». Devuelve los `fieldErrors` por campo (vacío = ok). En modo `admin` no hay campos
 * clínicos: nunca hay error.
 */
export function clinicalSummaryFieldErrors(mode: PatientFormMode, fd: FormLike): Record<string, string[]> {
  if (mode !== "full") return {};
  const out: Record<string, string[]> = {};
  for (const key of CLINICAL_FORM_KEYS) {
    const max = CLINICAL_SUMMARY_MAX[key];
    // Sin `trim`: el zod del server (`PatientCreate`/`PatientUpdate`) mide el texto tal cual llega.
    if (str(fd, key).length > max) out[key] = [`Hasta ${max} caracteres.`];
  }
  return out;
}

const str = (fd: FormLike, k: string) => String(fd.get(k) ?? "");

function contactFields(fd: FormLike) {
  return {
    firstName: str(fd, "firstName"),
    lastName: str(fd, "lastName"),
    email: str(fd, "email"),
    phone: str(fd, "phone"),
    documentId: str(fd, "documentId"),
    dateOfBirth: str(fd, "dateOfBirth"),
    // BC1 M30 (IMP-UI4): «Sexo» viaja solo si el formulario tiene el campo. Ausente = no tocar (mismo criterio que el
    // email de abajo): en la edición `""` es BORRAR el sexo (`clearable`), así que un formulario sin el control no puede
    // mandar `""` por defecto. En el alta `""` es «sin dato» (el server lo pasa a `undefined`).
    // El cast es del tipo, no del dato: el `select` solo ofrece `""` y los valores de `PATIENT_SEX_VALUES`, y el server
    // revalida con `z.enum` (un valor de más es un rechazo, no un sexo inventado).
    ...(fd.get("sex") === null ? {} : { sex: str(fd, "sex") as PatientSex | "" }),
    // HF-PASS (M42e): «Pasaporte (opcional)», mismo criterio que «Sexo»: ausente = no tocar (un formulario sin el campo
    // no puede borrarlo con un `""` por defecto). En la edición `""` es BORRAR; en el alta, «sin pasaporte».
    ...(fd.get("passport") === null ? {} : { passport: str(fd, "passport") }),
  };
}

/**
 * BC1 M30 (IMP-UI4): «Otros teléfonos» y «Otros emails» (≤ 5 cada uno, `Patient_other_contacts_check`). No son inputs
 * con `name` (son chips con quitar/agregar), así que el formulario los pasa aparte. `undefined` = el formulario no los
 * muestra (no se tocan); una lista, aunque vacía, REEMPLAZA la guardada (vaciar = `[]`, `PatientUpdate`).
 */
export type PatientExtraContacts = { otherPhones: string[]; otherEmails: string[] };

function clinicalFields(fd: FormLike) {
  return {
    notes: str(fd, "notes"),
    diagnosisTitle: str(fd, "diagnosisTitle"),
    diagnosisNote: str(fd, "diagnosisNote"),
  };
}

/**
 * GA WA2 · TEL-U-PAT2 (D-TEL-4): ¿el teléfono del formulario es el MISMO que tenía la ficha al abrir? El `PhoneInput`
 * manda en su hidden el E.164 (o el crudo si no parsea), así que «no lo tocó» es: igual al crudo guardado (un viejo que
 * no parsea queda tal cual) o igual al E.164 que sale de parsearlo (un viejo «011 15 2345-6789» se ve normalizado pero
 * nadie lo cambió). Vacío y null son lo mismo. El interruptor Celular / Fijo cambia el E.164: eso sí es un cambio.
 */
export function samePhoneAsInitial(submitted: string, initial: string | null | undefined): boolean {
  const s = submitted.trim();
  const i = (initial ?? "").trim();
  if (s === i) return true;
  if (i === "") return false;
  const p = parsePhone(i);
  return p.ok && p.e164 === s;
}

/** Lo que tenía la ficha al abrir el formulario (para no mandar lo que no se tocó, D-TEL-4). */
export type PatientFormInitial = { phone?: string | null; passport?: string | null };

/**
 * Payload de `updatePatient`. `expectedUpdatedAt` sale solo si se conoce (el optimistic lock es opcional en el server):
 * desde T3e-2p la proyección `admin` también trae `updatedAt`.
 *
 * GA WA2 · TEL-U-PAT2 (D-TEL-4): con `initial.phone`, un teléfono igual al de la ficha NO viaja. El server lo valida con
 * `phonePatchField` (`undefined` = no tocar): sin esto, una ficha con un crudo viejo que no parsea («4321-5678», sin
 * código de área; hay filas así en prod, D-TEL-2 sin backfill) no dejaba guardar ni un cambio de nombre («Falta el código
 * de área»). Sin `initial` (llamadores viejos) el teléfono viaja siempre, como antes. HF-PASS: el pasaporte, igual
 * (`initial.passport`).
 */
export function patientUpdatePayload(
  mode: PatientFormMode,
  id: string,
  expectedUpdatedAt: string | null,
  fd: FormLike,
  initial?: PatientFormInitial
) {
  const contact = contactFields(fd);
  // T3-Z A1: un email que no viaja en el form (un control `disabled` o ausente no entra en el FormData) es «no tocar»,
  // no «vaciar»: con `""` el server lo lee como borrarlo. Nació con el email bloqueado de la recepción, que T3-Y
  // revirtió (decisión de Martin 19-oct); se queda porque «ausente = no tocar» sigue siendo lo correcto.
  const { email, phone, passport, ...rest } = contact;
  const keepPhone = initial !== undefined && "phone" in initial && samePhoneAsInitial(phone, initial.phone);
  // HF-PASS (M42e, D-TEL-4): el pasaporte que no se tocó no viaja (comparado ya normalizado: un viejo en minúsculas que
  // se ve igual no es un cambio). Sin `initial.passport`, viaja si el formulario tiene el campo.
  const keepPassport =
    passport === undefined || (initial !== undefined && "passport" in initial && samePassport(passport, initial.passport));
  return {
    id,
    ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
    ...rest,
    ...(keepPhone ? {} : { phone }),
    ...(keepPassport ? {} : { passport }),
    ...(fd.get("email") === null ? {} : { email }),
    ...(mode === "full" ? clinicalFields(fd) : {}),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * BC1 M30 (IMP-UI4): las listas de la EDICIÓN, aparte de `patientUpdatePayload` (que solo lee el FormData). `undefined` =
 * el formulario no las muestra → sin claves (no se tocan); una lista, aunque vacía, viaja y reemplaza la guardada.
 *
 * GA WA2 · TEL-U-PAT2 (D-TEL-4): con `initial`, «Otros teléfonos» viaja solo si la lista CAMBIÓ (otro orden también es
 * un cambio). El server valida cada uno con `phoneField`: un crudo viejo de la lista que no parsea rechazaba el pedido
 * entero aunque nadie hubiera tocado los teléfonos. Los emails viajan como siempre.
 */
export function patientExtrasPayload(
  extras: PatientExtraContacts | undefined,
  initial?: Pick<PatientExtraContacts, "otherPhones">
): Partial<PatientExtraContacts> {
  if (!extras) return {};
  const phonesSame = initial !== undefined && sameList(extras.otherPhones, initial.otherPhones);
  return {
    ...(phonesSame ? {} : { otherPhones: [...extras.otherPhones] }),
    otherEmails: [...extras.otherEmails],
  };
}

/** Cobertura elegida en el alta: "particular" | "ins:<id>" | "other" (+ el nombre libre). */
export function coverageCreateFields(coverage: string, otherInsurer: string) {
  return {
    insurerId: coverage.startsWith("ins:") ? coverage.slice(4) : undefined,
    insurerName: coverage === "other" ? otherInsurer.trim() || undefined : undefined,
  };
}

/** Payload de `createPatient` (primer argumento). En modo `admin` el profesional a cargo va en las opciones. */
export function patientCreatePayload(
  mode: PatientFormMode,
  fd: FormLike,
  coverage: string,
  otherInsurer: string,
  extras?: PatientExtraContacts
) {
  return {
    ...contactFields(fd),
    ...(mode === "full" ? clinicalFields(fd) : {}),
    ...coverageCreateFields(coverage, otherInsurer),
    // En el alta una lista vacía no aporta nada: se omite (el server la toma como «sin otros contactos» igual).
    ...(extras?.otherPhones.length ? { otherPhones: extras.otherPhones } : {}),
    ...(extras?.otherEmails.length ? { otherEmails: extras.otherEmails } : {}),
  };
}

/**
 * Qué alta ofrece /pacientes (mismo criterio que `createPatient`, que lee las capabilities del miembro):
 *  - `full`: con `clinical.read` (profesional), el formulario de siempre; la ficha queda a su cargo.
 *  - `admin`: sin `clinical.read` y con `agenda.operateAll` (Secretaria, Admin que no atiende): «Profesional a cargo»
 *    obligatorio (el server exige `assignTo`) y sin notas ni diagnóstico. Antes de T3d el botón se escondía y la
 *    recepción solo podía dar de alta desde el modal del turno.
 *  - `null`: Facturación (ni una ni otra) y el soporte de Plataforma (solo lectura).
 */
export function newPatientMode(caps: ReadonlySet<string>, opts: { support: boolean }): PatientFormMode | null {
  if (opts.support) return null;
  if (caps.has("clinical.read")) return "full";
  if (caps.has("agenda.operateAll")) return "admin";
  return null;
}

/**
 * Campo «Copago propio» de «Editar datos» (modo `admin`). Vacío = no se toca (no hay forma de borrarlo desde acá:
 * `setPatientDefaultCopago` solo fija un monto; volver al copago de la obra social es cambiar la cobertura). Un monto
 * igual al que ya tenía tampoco escribe (evita un audit `patient.copago.update` de más).
 */
export type CopagoFieldResult = { kind: "none" } | { kind: "set"; cents: number } | { kind: "invalid" };

/**
 * T3-Z B1: lee el `MoneyInput` (controlado en centavos, teclado decimal) que reemplazó al texto libre parseado con
 * `parseARS`. `invalid` = el texto que quedó tipeado no es un monto (el control avisa con `onInvalidChange`). Mismo
 * tope que el server (`setPatientDefaultCopago`: 0..100.000,00 en centavos).
 */
export function copagoFieldFromCents(cents: number | null, invalid: boolean, initialCents: number | null): CopagoFieldResult {
  if (invalid) return { kind: "invalid" };
  if (cents == null) return { kind: "none" };
  if (cents < 0 || cents > 100_000_00) return { kind: "invalid" };
  if (initialCents != null && cents === initialCents) return { kind: "none" };
  return { kind: "set", cents };
}

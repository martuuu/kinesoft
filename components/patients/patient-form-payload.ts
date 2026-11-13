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

/** Lo único que se lee del form: `FormData` en el navegador, un objeto simple en el test. */
export type FormLike = { get(name: string): FormDataEntryValue | null };

export type PatientFormMode = "full" | "admin";

/** Claves clínicas del paciente: nunca salen en modo `admin` (mismo set que `PATIENT_CLINICAL_KEYS` del server). */
export const CLINICAL_FORM_KEYS = ["notes", "diagnosisTitle", "diagnosisNote"] as const;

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
 * Payload de `updatePatient`. `expectedUpdatedAt` sale solo si se conoce (el optimistic lock es opcional en el server):
 * desde T3e-2p la proyección `admin` también trae `updatedAt`.
 */
export function patientUpdatePayload(
  mode: PatientFormMode,
  id: string,
  expectedUpdatedAt: string | null,
  fd: FormLike
) {
  const contact = contactFields(fd);
  // T3-Z A1: un email que no viaja en el form (un control `disabled` o ausente no entra en el FormData) es «no tocar»,
  // no «vaciar»: con `""` el server lo lee como borrarlo. Nació con el email bloqueado de la recepción, que T3-Y
  // revirtió (decisión de Martin 19-oct); se queda porque «ausente = no tocar» sigue siendo lo correcto.
  const { email, ...rest } = contact;
  return {
    id,
    ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
    ...rest,
    ...(fd.get("email") === null ? {} : { email }),
    ...(mode === "full" ? clinicalFields(fd) : {}),
  };
}

/**
 * BC1 M30 (IMP-UI4): las listas de la EDICIÓN, aparte de `patientUpdatePayload` (que solo lee el FormData). `undefined` =
 * el formulario no las muestra → sin claves (no se tocan); una lista, aunque vacía, viaja y reemplaza la guardada.
 */
export function patientExtrasPayload(extras: PatientExtraContacts | undefined): Partial<PatientExtraContacts> {
  return extras ? { otherPhones: [...extras.otherPhones], otherEmails: [...extras.otherEmails] } : {};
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

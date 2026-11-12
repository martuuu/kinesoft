/**
 * PP-STAFF2 (W3, plan §33 §5.5; D-PP-13): domicilio de la FICHA (`Patient.address*`, M27) del lado del consultorio.
 * Puro (zod + copy + helpers): lo usan `lib/patients.ts` ("use server": `setPatientAddress` y el alta) y los
 * formularios del perfil («Editar paciente», «Cargar paciente») y el hero.
 *
 * Mismas reglas que el domicilio de la cuenta del portal: `AddressCoreShape` de K-ACC, que copia
 * `Patient_address_check` regla por regla (línea 3..120, unidad ≤ 40, ciudad 2..80, una de las 24 provincias, CP
 * `[A-Za-z0-9]{4,8}`): un input que pasa zod nunca da 23514. Las 6 columnas van JUNTAS (todo NULL o todo completo):
 * por eso el input es `address: {…} | null` y nunca columnas sueltas, y la escritura sale de `patientAddressColumns`
 * (la misma función que aplica el pedido de cambio aprobado).
 */
import { z } from "zod";
import { AddressCoreShape } from "@/lib/patient-user-profile-types";
import type { PortalPendingAddressT } from "@/lib/portal-pending-changes";

/** El domicilio de la ficha (sin etiqueta ni indicaciones: eso es de la cuenta del paciente). */
export const PatientAddressFields = z.object(AddressCoreShape).strict();
export type PatientAddressRaw = z.input<typeof PatientAddressFields>;
export type PatientAddressT = z.output<typeof PatientAddressFields>;

const Id = z.string().trim().min(1).max(64);

/**
 * Cambiar el domicilio desde el perfil. `address: null` = borrarlo (las 6 columnas a NULL). `expectedUpdatedAt` es el
 * `Patient.updatedAt` que vio el formulario (mismo lock optimista que `updatePatient`): el drawer encadena los dos.
 */
export const SetPatientAddressInput = z
  .object({
    patientId: Id,
    address: PatientAddressFields.nullable(),
    expectedUpdatedAt: z.string().datetime().optional(),
  })
  .strict();
export type SetPatientAddressInputRaw = z.input<typeof SetPatientAddressInput>;

/** Alta: domicilio opcional (tercer argumento de `createPatient`). `undefined`/`null` = sin domicilio. */
export const CreatePatientAddressInput = PatientAddressFields.nullable().optional();

export const PATIENT_ADDRESS_COPY = {
  invalid: "Revisá el domicilio.",
  notFound: "Paciente no encontrado.",
  forbidden: "No tenés acceso completo a este paciente: solo podés verlo.",
  noEditAdmin: "Tu rol no edita los datos de los pacientes.",
  stale: "La ficha cambió en otra sesión mientras la editabas. Cerrá y volvé a abrir para ver los cambios.",
  failed: "No pudimos guardar el domicilio.",
  /** Datos guardados pero el domicilio no (el drawer encadena `updatePatient` → `setPatientAddress`). */
  savedWithoutAddress: "Guardamos los datos, pero no el domicilio: ",
  sectionTitle: "Domicilio (opcional)",
  sectionHint: "Calle, localidad y provincia van juntas. Dejá todo vacío si no lo tenés.",
} as const;

/** Nombres de los campos del form (los mismos en el alta y en la edición). */
export const ADDRESS_FORM_NAMES = {
  line: "addressLine",
  unit: "addressUnit",
  city: "addressCity",
  provinceCode: "addressProvinceCode",
  postalCode: "addressPostalCode",
} as const;

type FormLike = { get(name: string): FormDataEntryValue | null };

/**
 * El domicilio tal como vino del form. `null` = los cinco campos vacíos (no hay domicilio). Si hay ALGO cargado se
 * manda todo y zod decide: «calle sí, localidad no» vuelve con el error de la localidad (todo o nada, como el CHECK).
 */
export function addressFromForm(fd: FormLike): PatientAddressRaw | null {
  const read = (k: keyof typeof ADDRESS_FORM_NAMES) => {
    const v = fd.get(ADDRESS_FORM_NAMES[k]);
    return typeof v === "string" ? v : "";
  };
  const raw = {
    line: read("line"),
    unit: read("unit"),
    city: read("city"),
    provinceCode: read("provinceCode"),
    postalCode: read("postalCode"),
  };
  return Object.values(raw).every((v) => v.trim() === "") ? null : raw;
}

/**
 * Valida en el cliente con el MISMO schema del server (para frenar antes de escribir) y devuelve los errores con el
 * nombre del campo del form (`addressLine`, …), listos para `FormField.error`.
 */
export function validateAddressForm(
  raw: PatientAddressRaw | null
): { ok: true; value: PatientAddressT | null } | { ok: false; fieldErrors: Record<string, string[]> } {
  if (raw === null) return { ok: true, value: null };
  const parsed = PatientAddressFields.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, fieldErrors: addressFieldErrors(parsed.error.flatten().fieldErrors) };
}

/** `{ line: [...] }` (zod) → `{ addressLine: [...] }` (nombres del form). */
export function addressFieldErrors(fe: Partial<Record<string, string[] | undefined>>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, name] of Object.entries(ADDRESS_FORM_NAMES)) {
    const msgs = fe[k];
    if (msgs && msgs.length) out[name] = msgs;
  }
  return out;
}

export function samePatientAddress(a: PortalPendingAddressT | null, b: PortalPendingAddressT | null): boolean {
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
 * Tolerancia entre `Patient.addressUpdatedAt` y el `decidedAt` del pedido aprobado. Los dos salen del reloj de la app
 * en la MISMA tx (`decidePatientPortalRequest` → `applyPortalRequestInTx`), así que difieren en milisegundos; 60 s es
 * margen de sobra y a la vez mucho menos que el tiempo que tarda alguien en abrir «Editar paciente» y cambiarlo.
 */
export const ADDRESS_ORIGIN_TOLERANCE_MS = 60_000;

export type PatientAddressOrigin = { source: "portal"; approvedAt: string } | { source: "staff" };

/**
 * ¿De dónde salió el domicilio ACTUAL? «portal» solo si un pedido aprobado con `address` se aplicó en el mismo momento
 * en que se escribió por última vez (si después alguien lo editó desde el perfil, `addressUpdatedAt` se movió y deja de
 * ser «del portal»). Sin domicilio → null.
 */
export function patientAddressOrigin(args: {
  addressUpdatedAt: Date | null;
  approvedAddressRequests: { decidedAt: Date | null; changes: unknown }[];
}): PatientAddressOrigin | null {
  const at = args.addressUpdatedAt;
  if (!at) return null;
  for (const r of args.approvedAddressRequests) {
    if (!r.decidedAt) continue;
    const hasAddress = !!r.changes && typeof r.changes === "object" && "address" in (r.changes as object);
    if (hasAddress && Math.abs(+r.decidedAt - +at) <= ADDRESS_ORIGIN_TOLERANCE_MS) {
      return { source: "portal", approvedAt: r.decidedAt.toISOString() };
    }
  }
  return { source: "staff" };
}

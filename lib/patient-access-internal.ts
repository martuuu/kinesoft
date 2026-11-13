import "server-only";

import type { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/session";
import { patientAccessFor } from "@/lib/visibility";

// P0-Cs (Planes, ola P0.0): movido tal cual desde `lib/patients.ts` para que
// `lib/programs.ts` (y las actions de Planes que vienen) compartan el mismo
// gate sin duplicarlo. Vive en un `*-internal` server-only porque un archivo
// "use server" no puede exportar helpers que no sean actions (AUDIT §5.12).

/** Mensajes compartidos por los dos gates (los tests de visibility* y authz-matrix los comparan literal). */
const PATIENT_NOT_FOUND = "Paciente no encontrado.";
const NO_FULL_ACCESS = "No tenés acceso completo a este paciente.";
/**
 * `full` sin profesional: no debería pasar (`buildActor` exige profesional a un rol clínico y quien no atiende es
 * `admin`), pero la HC propia necesita un autor; sin él no hay «propio» (IAM-4a: nunca `null` como autor).
 */
const NO_CLINICAL_AUTHOR = "Solo un profesional que atiende puede escribir en la historia clínica.";

/**
 * Gate de DATOS del paciente (BC2, C-HCR1, ADR-046). A2b-S-vis (30-sep): acceso básico = solo ver; antes estas
 * actions solo chequeaban el tenant, así que un profesional no asignado ni compartido podía editar datos o archivar
 * pacientes ajenos desde la consola. Devuelve el mensaje de error, o `null` si puede seguir. Corre dentro del
 * `runWithRls` del caller (pasa su `tx`).
 *
 * Desde BC2 `full` = DATOS (contacto, cobertura, nacimiento, domicilio, turnos): este gate ya NO autoriza leer HC ni
 * HC ajena. Para escribir HC PROPIA va `clinicalWriteError`; para leer un registro clínico, `lib/clinical-visibility-*`
 * (C-HCR2/C-HCR3). El nombre se conserva por compatibilidad de los llamadores.
 */
export async function hcAccessError(
  actor: Actor,
  patientId: string,
  tx: Prisma.TransactionClient
): Promise<string | null> {
  const access = await patientAccessFor(actor, patientId, tx);
  if (access === "none") return PATIENT_NOT_FOUND;
  if (access !== "full") return NO_FULL_ACCESS;
  return null;
}

/**
 * Gate de ESCRITURA de HC PROPIA (BC2, C-HCR1): `full` sobre el paciente (DATOS) y un profesional propio que quede
 * como autor. Forma positiva (`=== "full"`), nunca `!== "basic"`: `admin` (Secretaria, Facturación, Titular sin
 * agenda, soporte) nunca escribe HC (PD-13, C-HCR10). `full` ya implica `clinical.read` (`memberTier` usa la misma
 * regla que `capabilitiesForMember`), así que no se relee la capacidad.
 *
 * NO autoriza tocar lo de OTRO autor (enmendar/anular una ficha ajena, editar el resumen de otro): eso es del autor o
 * su custodio (C-HCR5, EV2-D15, PA-4) y lo decide el resolver de la HC. Devuelve el mensaje de error o `null`.
 */
export async function clinicalWriteError(
  actor: Actor,
  patientId: string,
  tx: Prisma.TransactionClient
): Promise<string | null> {
  const access = await patientAccessFor(actor, patientId, tx);
  if (access === "none") return PATIENT_NOT_FOUND;
  if (access !== "full") return NO_FULL_ACCESS;
  if (!actor.practitionerId) return NO_CLINICAL_AUTHOR;
  return null;
}

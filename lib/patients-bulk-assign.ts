"use server";

/**
 * BC1 IMP-PAT (C-IMP7) · «Asignar a…» masivo desde Pacientes.
 *
 * Contrato (literal): «“Asignar a…” masivo desde Pacientes: ≤ 200 ids, `tenant.sensitive`, `patient.reassign` por
 * paciente.» Es la versión en lote de `assignPatientToPractitioner` (lib/patients.ts) y copia sus barreras:
 *  - quién: `tenant.sensitive` por MIEMBRO (`memberCapabilitiesForActor`), no por rol. Reasignar decide quién ve la HC
 *    completa (T3-Z M2); la Secretaria con «Configuración» no la tiene (corte de staff, C-AS1) y soporte tampoco
 *    (`memberCapabilitiesForActor` lo trata como la Secretaria, no con `SUPPORT_CAPS`);
 *  - a quién: un profesional reservable y no deshabilitado del consultorio (`bookablePractitionerWhere(...,
 *    { includeDisabledFilter: true })`, el mismo filtro que el alta), o `null` = «Consultorio común»;
 *  - todo-o-nada: un id ajeno o inexistente rechaza el lote entero sin escribir (como `bulkArchivePatients`): un
 *    cliente no puede colar ids de otro consultorio, y «se asignaron 37 de 40» sin decir cuáles no sirve;
 *  - en UNA tx: los pacientes `FOR UPDATE` ordenados por id (orden de locks de C-IMP5: nunca locks de agenda), la
 *    validación del profesional, el UPDATE y un audit por paciente que cambió, con el `from` leído bajo el lock.
 *
 * La auto-asignación al primer turno (`autoAssignOnFirstBooking`, solo importados en «Consultorio común») la apaga el
 * trigger `Patient_import_guard` cuando `assignedPractitionerId` cambia. El caso que el trigger no ve es «común → común»
 * (no hay cambio de columna): si el consultorio elige «Consultorio común» a propósito para un importado que esperaba su
 * primer turno, eso es dejarlo común como los de CF2 (C-IMP7: «los que el consultorio dejó comunes a propósito siguen
 * comunes»), así que acá se apaga explícito y se audita con `autoAssignOff: true`. Los que ya estaban con ese mismo
 * destino (y sin flag pendiente) no se tocan ni se auditan: repetir el pedido es un no-op.
 *
 * Sin push ni campana por paciente (mismo criterio que el commit del import, §B.7): un lote de 200 serían 200 avisos
 * «Te asignaron un paciente» al mismo profesional. Ver hallazgo IMP-PAT-2 (un aviso resumido es de W3/C).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { auditInTx } from "@/lib/audit";
import { withReadOnlyResult } from "@/lib/read-only-result";
import type { ActionResult } from "@/lib/validation";

/** Mismo copy que `assignPatientToPractitioner` (SENSITIVE_PATIENT_ACCESS_COPY de lib/patients.ts, no exportable). */
const NOT_SENSITIVE_COPY =
  "Solo el titular o el administrador o profesional con «Configuración» puede reasignar pacientes.";

/** Tope del lote: el mismo de `bulkArchivePatients` y de la selección de la lista. */
const BULK_ASSIGN_MAX = 200;

const BulkAssignInput = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(BULK_ASSIGN_MAX),
    practitionerId: z.string().min(1).max(64).nullable(),
  })
  .strict();

type LockedPatient = { id: string; assignedPractitionerId: string | null; autoAssignOnFirstBooking: boolean };

// BO3-F: el wrapper convierte el ReadOnlyModeError (modo lectura / soporte) en `{ ok:false, error }`.
export async function bulkAssignPatients(raw: {
  ids: string[];
  practitionerId: string | null;
}): Promise<ActionResult<{ updated: number }>> {
  return withReadOnlyResult(() => bulkAssignPatientsImpl(raw));
}

async function bulkAssignPatientsImpl(raw: unknown): Promise<ActionResult<{ updated: number }>> {
  const actor = await getActor();
  if (!(await memberCapabilitiesForActor(actor)).has("tenant.sensitive")) {
    return { ok: false, error: NOT_SENSITIVE_COPY };
  }
  const parsed = BulkAssignInput.safeParse(raw);
  if (!parsed.success) {
    const tooMany = parsed.error.issues.some((i) => i.code === "too_big" && i.path[0] === "ids");
    return {
      ok: false,
      error: tooMany ? `Demasiados pacientes a la vez (máx ${BULK_ASSIGN_MAX}).` : "Datos inválidos",
    };
  }
  const to = parsed.data.practitionerId;
  // Ordenados: el `FOR UPDATE` toma los locks en orden de id, igual que cualquier otro lote sobre Patient.
  const ids = Array.from(new Set(parsed.data.ids)).sort();
  const { tenantId } = actor;

  const res = await runWithRls(tenantId, async (tx) => {
    if (to) {
      const prac = await tx.practitioner.findFirst({
        where: { id: to, ...bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }) },
        select: { id: true },
      });
      if (!prac) return { ok: false as const, error: "Elegí un profesional activo del consultorio con acceso clínico." };
    }
    // `where tenantId` a mano: en prod la conexión es BYPASSRLS y es la única barrera.
    const locked = await tx.$queryRaw<LockedPatient[]>`
      SELECT "id", "assignedPractitionerId", "autoAssignOnFirstBooking" FROM "Patient"
      WHERE "tenantId" = ${tenantId} AND "id" = ANY(${ids}::text[])
      ORDER BY "id"
      FOR UPDATE`;
    if (locked.length !== ids.length) {
      return { ok: false as const, error: "Algunos pacientes no se encontraron. Recargá la lista." };
    }
    const changing = locked.filter(
      (p) => p.assignedPractitionerId !== to || (to === null && p.autoAssignOnFirstBooking)
    );
    if (changing.length === 0) return { ok: true as const, data: { updated: 0 } };
    // `autoAssignOnFirstBooking: false` explícito: cubre «común → común» (ver arriba); cuando el profesional cambia, el
    // trigger ya lo apaga igual. Nunca se PRENDE acá (solo el commit del import la prende).
    await tx.patient.updateMany({
      where: { id: { in: changing.map((p) => p.id) }, tenantId },
      data: { assignedPractitionerId: to, autoAssignOnFirstBooking: false },
    });
    // Un `patient.reassign` por paciente (contrato), uno por uno y no `createMany`: así cada fila lleva el
    // `supportSessionId` si lo hay (mismo criterio que `bulkArchivePatients`). Sin PHI: ids.
    for (const p of changing) {
      const autoAssignOff = to === null && p.assignedPractitionerId === null && p.autoAssignOnFirstBooking;
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId ?? undefined,
        action: "patient.reassign",
        entity: "Patient",
        entityId: p.id,
        payload: { from: p.assignedPractitionerId, to, bulk: true, ...(autoAssignOff ? { autoAssignOff: true } : {}) },
      });
    }
    return { ok: true as const, data: { updated: changing.length } };
  });
  if (!res.ok) return res;
  if (res.data.updated > 0) revalidatePath("/pacientes");
  return res;
}

"use server";

/**
 * PP-XS (W3, plan §33 §5.5; D-PP-19, D-PP-20): actions del staff para compartir ejercicios con el paciente FUERA del
 * plan (`PatientExerciseShare`, M27). Contrato de firmas, zod y DTO: `lib/exercise-share-types.ts` (K-ACC); el módulo
 * lo cumple con `satisfies PatientExerciseShareActions` al final.
 *
 * Cadena de cada action: `getActor()` → `writableError` (escrituras) → módulo `ejercicios` → zod → `runWithRls` con
 * `where: { tenantId }` a mano (en prod la conexión tiene BYPASSRLS: es la única barrera) → acceso `full` a la ficha
 * (`patientAccessFor`; D-PP-19: la Secretaria es `admin` y no comparte: la prescripción es clínica).
 *
 * Validaciones que la base repite (el guard de M27 es la red, no el primer control):
 *   - la ficha es de este consultorio y no está archivada (las FK compuestas saltean RLS bajo BYPASSRLS);
 *   - el ejercicio es `kind = EXERCISE`, sin archivar y VISIBLE para este consultorio según su catálogo
 *     (`assignableExerciseWhere(gatingForActor(tx))`): propio, o global solo con `ejerciciosGlobales`. Es más estricto
 *     que el guard (que acepta cualquier global): un Kine Individual no ve el catálogo global en la biblioteca y no
 *     debería poder compartirlo por id (misma regla que asignar a una sesión, S02d).
 *
 * Revocar: SQL crudo con `GREATEST(now, "sharedAt")` (ver `revokeExerciseShareInTx`); nunca DELETE (P0001, D-PP-20).
 * Revocar dos veces = error claro («ya no está compartido»), no un ok silencioso: el cajón tiene que refrescarse.
 *
 * Audit en la misma tx, con ids y sin la prescripción (dato clínico): `patient.exerciseShare.{share,update,revoke}`.
 */
import { revalidatePath } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError, type Actor } from "@/lib/session";
import { patientAccessFor } from "@/lib/visibility";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { readOnlyFailure } from "@/lib/read-only-result";
import { gatingForActor, assignableExerciseWhere } from "@/lib/plan-gating";
import { modulesFor, moduleDeniedCopy } from "@/lib/tenant-modules";
import type { ActionResult } from "@/lib/validation";
import {
  EXERCISE_SHARE_COPY,
  ListPatientExerciseSharesInput,
  RevokeExerciseShareInput,
  ShareExerciseInput,
  UpdateExerciseSharePrescriptionInput,
  canShareExercises,
  toStaffExerciseShareDTO,
  type ListPatientExerciseSharesInputRaw,
  type PatientExerciseShareActions,
  type RevokeExerciseShareInputRaw,
  type ShareExerciseInputRaw,
  type StaffExerciseShareDTO,
  type UpdateExerciseSharePrescriptionInputRaw,
} from "@/lib/exercise-share-types";
import {
  SHARE_ROW_SELECT,
  exerciseShareFailure,
  revokeExerciseShareInTx,
  sharedByNamesInTx,
  type ShareRow,
} from "@/lib/patient-exercise-shares-internal";

const COPY = {
  invalid: "Datos inválidos.",
  patientNotFound: "Paciente no encontrado.",
  patientArchived: "La ficha está archivada: restaurala para compartirle ejercicios.",
  forbidden: "No tenés acceso completo a este paciente.",
  shareNotFound: "No encontramos ese ejercicio compartido. Actualizá la página.",
  stale: "La indicación cambió mientras la editabas. Actualizá la página para ver la versión actual.",
} as const;

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

/** Sin el módulo `ejercicios` no se escribe (las lecturas devuelven vacío: regla de `lib/authz.ts`). */
function moduleError(actor: Actor): string | null {
  return modulesFor(actor.entitlements).has("ejercicios") ? null : moduleDeniedCopy(actor.entitlements, "ejercicios");
}

/** Acceso `full` + módulo (D-PP-19), dentro de la tx del caller. `null` = puede seguir. */
async function shareAccessError(actor: Actor, patientId: string, tx: Parameters<typeof patientAccessFor>[2]) {
  const accessLevel = await patientAccessFor(actor, patientId, tx);
  if (accessLevel === "none") return COPY.patientNotFound;
  if (!canShareExercises({ accessLevel, modules: modulesFor(actor.entitlements) })) return COPY.forbidden;
  return null;
}

/** Error inesperado: log sin el mensaje (puede traer valores de la prescripción) y copy genérico. */
function unexpected(e: unknown, op: string): Fail {
  const ro = readOnlyFailure(e);
  if (ro) return ro;
  const known = exerciseShareFailure(e);
  if (known) return fail(known);
  logger.error("patient.exerciseShare.failed", { op, error: e instanceof Error ? e.name : "unknown" });
  return fail(EXERCISE_SHARE_COPY.generic);
}

function revalidateProfile(patientId: string) {
  revalidatePath(`/pacientes/${patientId}`);
}

async function dtoInTx(
  tx: Parameters<typeof sharedByNamesInTx>[0],
  tenantId: string,
  row: ShareRow
): Promise<StaffExerciseShareDTO> {
  const names = await sharedByNamesInTx(tx, tenantId, [row.sharedByUserId]);
  return toStaffExerciseShareDTO(row, names.get(row.sharedByUserId) ?? null);
}

// ─── Compartir ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function shareExercise(input: ShareExerciseInputRaw): Promise<ActionResult<StaffExerciseShareDTO>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const denied = moduleError(actor);
  if (denied) return fail(denied);
  const parsed = ShareExerciseInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: COPY.invalid, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }
  const { patientId, exerciseId, prescription } = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const out = await runWithRls(tenantId, async (tx): Promise<ActionResult<StaffExerciseShareDTO>> => {
      const patient = await tx.patient.findFirst({
        where: { id: patientId, tenantId },
        select: { id: true, archivedAt: true },
      });
      if (!patient) return fail(COPY.patientNotFound);
      const accessErr = await shareAccessError(actor, patientId, tx);
      if (accessErr) return fail(accessErr);
      if (patient.archivedAt) return fail(COPY.patientArchived);

      // FK simple hacia Exercise (saltea RLS): el ejercicio se valida acá contra el catálogo VISIBLE del consultorio.
      const gate = await gatingForActor(tx);
      const exercise = await tx.exercise.findFirst({
        where: { AND: [{ id: exerciseId, kind: "EXERCISE" }, assignableExerciseWhere(gate)] },
        select: { id: true },
      });
      if (!exercise) return fail(EXERCISE_SHARE_COPY.notShareable);

      // El único vivo por (ficha, ejercicio) lo cuida la base (P2002 → «ya está compartido»): sin pre-chequeo que
      // abriría una carrera entre dos «Compartir» simultáneos.
      const created = await tx.patientExerciseShare.create({
        data: {
          tenantId,
          patientId,
          exerciseId,
          sets: prescription.sets,
          reps: prescription.reps,
          durationSeconds: prescription.durationSeconds,
          frequency: prescription.frequency ?? null,
          instructions: prescription.instructions ?? null,
          sharedByUserId: actor.userId,
        },
        select: SHARE_ROW_SELECT,
      });
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "patient.exerciseShare.share",
        entity: "PatientExerciseShare",
        entityId: created.id,
        payload: { patientId, exerciseId },
      });
      return { ok: true, data: await dtoInTx(tx, tenantId, created) };
    });
    if (out.ok) revalidateProfile(patientId);
    return out;
  } catch (e) {
    return unexpected(e, "share");
  }
}

// ─── Corregir la prescripción (CAS) ────────────────────────────────────────────────────────────────────────────────

export async function updateExerciseSharePrescription(
  input: UpdateExerciseSharePrescriptionInputRaw
): Promise<ActionResult<StaffExerciseShareDTO>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const denied = moduleError(actor);
  if (denied) return fail(denied);
  const parsed = UpdateExerciseSharePrescriptionInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: COPY.invalid, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }
  const { id, expectedUpdatedAt, prescription } = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const out = await runWithRls(
      tenantId,
      async (tx): Promise<ActionResult<StaffExerciseShareDTO> & { patientId?: string }> => {
        const current = await tx.patientExerciseShare.findFirst({
          where: { id, tenantId },
          select: { patientId: true, revokedAt: true },
        });
        if (!current) return fail(COPY.shareNotFound);
        const accessErr = await shareAccessError(actor, current.patientId, tx);
        if (accessErr) return fail(accessErr);
        if (current.revokedAt) return fail(EXERCISE_SHARE_COPY.alreadyRevoked);

        // CAS: `revokedAt: null` en el WHERE porque el trigger rechaza CUALQUIER UPDATE de uno revocado (también el
        // `@updatedAt` del engine); si alguien lo revocó entre la lectura y acá, count = 0 en vez de P0001.
        const cas = await tx.patientExerciseShare.updateMany({
          where: { id, tenantId, revokedAt: null, updatedAt: new Date(expectedUpdatedAt) },
          data: {
            sets: prescription.sets,
            reps: prescription.reps,
            durationSeconds: prescription.durationSeconds,
            frequency: prescription.frequency ?? null,
            instructions: prescription.instructions ?? null,
          },
        });
        const row = await tx.patientExerciseShare.findFirst({ where: { id, tenantId }, select: SHARE_ROW_SELECT });
        if (!row) return fail(COPY.shareNotFound);
        if (cas.count !== 1) return fail(row.revokedAt ? EXERCISE_SHARE_COPY.alreadyRevoked : COPY.stale);
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "patient.exerciseShare.update",
          entity: "PatientExerciseShare",
          entityId: id,
          payload: { patientId: row.patientId, exerciseId: row.exerciseId },
        });
        return { ok: true, data: await dtoInTx(tx, tenantId, row), patientId: row.patientId };
      }
    );
    if (out.ok) {
      if (out.patientId) revalidateProfile(out.patientId);
      return { ok: true, data: out.data };
    }
    return out;
  } catch (e) {
    return unexpected(e, "update");
  }
}

// ─── Revocar («Quitar») ────────────────────────────────────────────────────────────────────────────────────────────

export async function revokeExerciseShare(
  input: RevokeExerciseShareInputRaw
): Promise<ActionResult<{ revokedAt: string }>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const denied = moduleError(actor);
  if (denied) return fail(denied);
  const parsed = RevokeExerciseShareInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { id } = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const out = await runWithRls(
      tenantId,
      async (tx): Promise<ActionResult<{ revokedAt: string }> & { patientId?: string }> => {
        const current = await tx.patientExerciseShare.findFirst({
          where: { id, tenantId },
          select: { patientId: true, exerciseId: true, revokedAt: true },
        });
        if (!current) return fail(COPY.shareNotFound);
        const accessErr = await shareAccessError(actor, current.patientId, tx);
        if (accessErr) return fail(accessErr);
        if (current.revokedAt) return fail(EXERCISE_SHARE_COPY.alreadyRevoked);

        const revokedAt = await revokeExerciseShareInTx(tx, { tenantId, id, actorUserId: actor.userId });
        // Otro «Quitar» ganó entre la lectura y el UPDATE (el WHERE pide `revokedAt IS NULL`).
        if (!revokedAt) return fail(EXERCISE_SHARE_COPY.alreadyRevoked);
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "patient.exerciseShare.revoke",
          entity: "PatientExerciseShare",
          entityId: id,
          payload: { patientId: current.patientId, exerciseId: current.exerciseId },
        });
        return { ok: true, data: { revokedAt: revokedAt.toISOString() }, patientId: current.patientId };
      }
    );
    if (out.ok) {
      if (out.patientId) revalidateProfile(out.patientId);
      return { ok: true, data: out.data };
    }
    return out;
  } catch (e) {
    return unexpected(e, "revoke");
  }
}

// ─── Listar los de una ficha (cajón del perfil) ────────────────────────────────────────────────────────────────────

export async function listPatientExerciseShares(
  input: ListPatientExerciseSharesInputRaw
): Promise<ActionResult<StaffExerciseShareDTO[]>> {
  const actor = await getActor();
  const parsed = ListPatientExerciseSharesInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { patientId, includeRevoked } = parsed.data;
  const tenantId = actor.tenantId;
  // Lectura compartida del perfil: sin el módulo, vacío (no rompe el perfil de un consultorio General).
  if (!modulesFor(actor.entitlements).has("ejercicios")) return { ok: true, data: [] };

  return runWithRls(tenantId, async (tx): Promise<ActionResult<StaffExerciseShareDTO[]>> => {
    const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true } });
    if (!patient) return fail(COPY.patientNotFound);
    // Ver alcanza con `full` (la prescripción es clínica): mismo gate que compartir.
    const accessErr = await shareAccessError(actor, patientId, tx);
    if (accessErr) return fail(accessErr);

    const rows = await tx.patientExerciseShare.findMany({
      where: { tenantId, patientId, ...(includeRevoked ? {} : { revokedAt: null }) },
      orderBy: [{ sharedAt: "desc" }, { id: "desc" }],
      select: SHARE_ROW_SELECT,
    });
    const names = await sharedByNamesInTx(
      tx,
      tenantId,
      rows.map((r) => r.sharedByUserId)
    );
    return { ok: true, data: rows.map((r) => toStaffExerciseShareDTO(r, names.get(r.sharedByUserId) ?? null)) };
  });
}

// Contrato de K-ACC: si una firma se desvía, `tsc` falla acá. `void` para no exportar un valor que no es una action.
void ({
  shareExercise,
  updateExerciseSharePrescription,
  revokeExerciseShare,
  listPatientExerciseShares,
} satisfies PatientExerciseShareActions);

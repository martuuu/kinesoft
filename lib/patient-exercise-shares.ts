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
 *
 * F1 (EJ-XS, `wip-20/bc-design-f1.md` C-EJ5, C-EJ6, C-EJ9, C-EJ12):
 *   - Peso (`weightGrams`) y descanso (`restSeconds`) en compartir y corregir. Al compartir, si el input NO trae la
 *     clave, se precargan los defaults del ejercicio (`Exercise.defaultWeightGrams` / `defaultRestSeconds`); `null` o
 *     «» explícito = «sin peso» (el profesional lo sacó). Se guarda lo efectivo: el portal y el link muestran lo
 *     guardado, sin caer al default (si el ejercicio cambia su default después, la indicación ya dada no cambia).
 *   - Link público `/e/<code>`: `getOrCreateExerciseShareLink` (idempotente), `rotateExerciseShareLink` («Regenerar»)
 *     y `disableExerciseShareLink` («Desactivar»). Revocar el compartido lo limpia en el MISMO UPDATE
 *     (`revokeExerciseShareInTx`). Manejar el link NO mueve `updatedAt` (es el CAS de la indicación). Audit
 *     `patient.exerciseShare.link.{create,rotate,disable}` con ids: el código nunca va al audit ni a un log.
 *   - WhatsApp (`getExerciseShareWhatsApp`): asegura el link y arma `wa.me` con el celular de `getPatientShareContact`.
 *   Mismo gate que compartir para todo (acceso `full` + módulo, D-PP-19).
 *
 * BC2 · R-PAT (R41, D-HCR-6, PA-3, C-HCR2/C-HCR5): del lado del EQUIPO un ejercicio compartido es CLÍNICO y tiene
 * autor = quien lo compartió (`sharedByUserId` → su profesional en este consultorio; sin columna nueva, PA-3). `full`
 * pasa a ser DATOS (C-HCR1): ya no alcanza para ver la prescripción de otro profesional.
 *   - Listar: solo los que el resolver deja ver (los propios, los de un autor que le compartió su HC o del que es
 *     custodio): `exerciseShareVisibleWhere` (+1 sentencia, el scope).
 *   - Corregir, quitar y manejar el link: solo el AUTOR o su custodio (como enmendar/anular una ficha, PA-4); con el
 *     atajo AUTHOR solo se lee. Uno que no ve → «no lo encontramos» (no confirma que existe).
 *   - El PORTAL y el link público no cambian (C-HCR10, P3/P5).
 */
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError, type Actor } from "@/lib/session";
import { patientAccessFor } from "@/lib/visibility";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { readOnlyFailure } from "@/lib/read-only-result";
import { gatingForActor, assignableExerciseWhere } from "@/lib/plan-gating";
import { privateExerciseBlockersInTx } from "@/lib/exercise-audience-internal";
import { EXERCISE_AUDIENCE_COPY } from "@/lib/exercise-audience";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { clinicalVisible, exerciseShareVisibleWhere, isCustodianOf } from "@/lib/clinical-visibility-logic";
import { modulesFor, moduleDeniedCopy } from "@/lib/tenant-modules";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { getPatientShareContact } from "@/lib/booking-share-actions";
import type { ShareContact } from "@/lib/booking-share";
import { exerciseLinkUrl, exerciseWhatsAppUrl } from "@/lib/exercise-link-logic";
import { generateExerciseLinkCode } from "@/lib/exercise-link-code";
import type { ActionResult } from "@/lib/validation";
import {
  EXERCISE_SHARE_COPY,
  EXERCISE_SHARE_LINK_COPY,
  ExerciseShareLinkInput,
  ListPatientExerciseSharesInput,
  RevokeExerciseShareInput,
  ShareExerciseInput,
  UpdateExerciseSharePrescriptionInput,
  canShareExercises,
  toStaffExerciseShareDTO,
  type ExerciseShareLinkDTO,
  type ExerciseShareLinkInputRaw,
  type ListPatientExerciseSharesInputRaw,
  type PatientExerciseShareActions,
  type PatientExerciseShareLinkActions,
  type RevokeExerciseShareInputRaw,
  type ShareExerciseInputRaw,
  type StaffExerciseShareDTO,
  type UpdateExerciseSharePrescriptionInputRaw,
} from "@/lib/exercise-share-types";
import {
  SHARE_ROW_SELECT,
  clearExerciseShareCodeInTx,
  exerciseShareFailure,
  isShareCodeCollision,
  reshareCopyData,
  revokeExerciseShareInTx,
  setExerciseShareCodeInTx,
  sharedByNamesInTx,
  type ShareCodeRow,
  type ShareRow,
} from "@/lib/patient-exercise-shares-internal";

const COPY = {
  invalid: "Datos inválidos.",
  patientNotFound: "Paciente no encontrado.",
  patientArchived: "La ficha está archivada: restaurala para compartirle ejercicios.",
  forbidden: "No tenés acceso completo a este paciente.",
  shareNotFound: "No encontramos ese ejercicio compartido. Actualizá la página.",
  stale: "La indicación cambió mientras la editabas. Actualizá la página para ver la versión actual.",
  linkArchived: "Ese ejercicio está archivado: no se puede compartir por link.",
  notAuthor: "Solo quien lo compartió (o quien recibió su historia clínica) puede cambiarlo.",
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

/**
 * BC2 (D-HCR-6, C-HCR5): ¿quien llama puede CAMBIAR este compartido (corregir, quitar, link)? El autor (quien lo
 * compartió) o su custodio (C-HCR7). Uno que el resolver no deja ver → «no lo encontramos» (no se confirma que existe);
 * uno que ve por el atajo AUTHOR → solo lectura. +1 sentencia (el scope) y +1 solo si no es el autor (su profesional).
 * `null` = puede seguir. Va DESPUÉS de `shareAccessError` (datos `full` + módulo).
 */
async function shareWriteError(
  actor: Actor,
  share: { patientId: string; sharedByUserId: string },
  tx: Prisma.TransactionClient
): Promise<string | null> {
  const scope = await loadClinicalScope(tx, actor, [share.patientId]);
  if (!clinicalVisible(scope, { kind: "exerciseShare", patientId: share.patientId, sharedByUserId: share.sharedByUserId })) {
    return COPY.shareNotFound;
  }
  if (share.sharedByUserId === actor.userId) return null;
  const author = await tx.practitioner.findFirst({
    where: { tenantId: actor.tenantId, userId: share.sharedByUserId },
    select: { id: true },
  });
  return author && isCustodianOf(scope, share.patientId, author.id) ? null : COPY.notAuthor;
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

/**
 * ¿El input crudo trae la clave en `prescription`? zod normaliza «ausente» y «vacío» a `null`; para precargar el
 * default del ejercicio hace falta distinguir «no la mandó» de «la borró». `undefined` cuenta como ausente.
 */
function sent(input: unknown, key: "weightGrams" | "restSeconds"): boolean {
  const p = (input as { prescription?: unknown } | null)?.prescription;
  return p != null && typeof p === "object" && Object.prototype.hasOwnProperty.call(p, key) &&
    (p as Record<string, unknown>)[key] !== undefined;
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
        select: { id: true, defaultWeightGrams: true, defaultRestSeconds: true },
      });
      if (!exercise) return fail(EXERCISE_SHARE_COPY.notShareable);
      // C-EJ5: sin la clave en el input → el default del ejercicio (la UI ya lo precarga; esto cubre a quien no lo
      // mande). Con la clave, manda lo que vino, también `null` («sin peso»).
      const weightGrams = sent(input, "weightGrams") ? prescription.weightGrams : exercise.defaultWeightGrams;
      const restSeconds = sent(input, "restSeconds") ? prescription.restSeconds : exercise.defaultRestSeconds;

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
          weightGrams,
          restSeconds,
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
          select: { patientId: true, revokedAt: true, sharedByUserId: true },
        });
        if (!current) return fail(COPY.shareNotFound);
        const accessErr = await shareAccessError(actor, current.patientId, tx);
        if (accessErr) return fail(accessErr);
        const authorErr = await shareWriteError(actor, current, tx);
        if (authorErr) return fail(authorErr);
        if (current.revokedAt) return fail(EXERCISE_SHARE_COPY.alreadyRevoked);

        // CAS: `revokedAt: null` en el WHERE porque el trigger rechaza CUALQUIER UPDATE de uno revocado (también el
        // `@updatedAt` del engine); si alguien lo revocó entre la lectura y acá, count = 0 en vez de P0001.
        const cas = await tx.patientExerciseShare.updateMany({
          where: { id, tenantId, revokedAt: null, updatedAt: new Date(expectedUpdatedAt) },
          data: {
            sets: prescription.sets,
            reps: prescription.reps,
            durationSeconds: prescription.durationSeconds,
            weightGrams: prescription.weightGrams,
            restSeconds: prescription.restSeconds,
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
          select: { patientId: true, exerciseId: true, revokedAt: true, sharedByUserId: true },
        });
        if (!current) return fail(COPY.shareNotFound);
        const accessErr = await shareAccessError(actor, current.patientId, tx);
        if (accessErr) return fail(accessErr);
        const authorErr = await shareWriteError(actor, current, tx);
        if (authorErr) return fail(authorErr);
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

// ─── BC4 · Volver a compartir uno revocado (§A-2, «Compartidos antes») ────────────────────────────────────────────

/**
 * BC4 (§A-2): «Volver a compartir» = INSERT de una COPIA viva con la misma prescripción (`reshareCopyData`);
 * la revocada queda igual (el guard de M27 la congela). `id` = el compartido REVOCADO (lo lista
 * `listPatientExerciseShares({ includeRevoked: true })` en «Compartidos antes»).
 *
 * Mismo gate que `shareExercise` (`full` + módulo `ejercicios`, D-PP-19; ficha viva; ejercicio compartible HOY según el
 * catálogo visible: archivado o fuera del plan → `notShareable`; desde CF6a, «Solo yo» de otro → `privateOf(autor)` o
 * `privateOrphan`, C-EJP7). Además la prescripción vieja es clínica (D-HCR-6): solo
 * se copia la que el resolver deja ver; otra → «no lo encontramos» (no se confirma que existe). No exige ser el autor:
 * la copia es un compartido NUEVO de quien la hace (queda como autor), igual que si lo compartiera a mano.
 * Si ya hay uno vivo de ese ejercicio, el único `PatientExerciseShare_live_key` lo rechaza (`alreadyShared`), sin
 * pre-chequeo (misma carrera que `shareExercise`). Audit `patient.exerciseShare.share` con `fromShareId` (solo ids).
 */
export async function reshareExercise(input: RevokeExerciseShareInputRaw): Promise<ActionResult<StaffExerciseShareDTO>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const denied = moduleError(actor);
  if (denied) return fail(denied);
  // Mismo input que revocar (`{ id }` estricto): es el id del compartido revocado.
  const parsed = RevokeExerciseShareInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { id } = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const out = await runWithRls(
      tenantId,
      async (tx): Promise<ActionResult<StaffExerciseShareDTO> & { patientId?: string }> => {
        const old = await tx.patientExerciseShare.findFirst({ where: { id, tenantId }, select: SHARE_ROW_SELECT });
        if (!old) return fail(COPY.shareNotFound);
        const accessErr = await shareAccessError(actor, old.patientId, tx);
        if (accessErr) return fail(accessErr);
        const scope = await loadClinicalScope(tx, actor, [old.patientId]);
        if (!clinicalVisible(scope, { kind: "exerciseShare", patientId: old.patientId, sharedByUserId: old.sharedByUserId })) {
          return fail(COPY.shareNotFound);
        }
        // Uno vivo se corrige desde la lista; «Volver a compartir» es solo para los de «Compartidos antes».
        if (!old.revokedAt) return fail(EXERCISE_SHARE_COPY.alreadyShared);
        const patient = await tx.patient.findFirst({ where: { id: old.patientId, tenantId }, select: { archivedAt: true } });
        if (!patient) return fail(COPY.patientNotFound);
        if (patient.archivedAt) return fail(COPY.patientArchived);
        // Se valida HOY, no cuando se compartió: archivado o fuera del catálogo visible del plan SaaS → no se comparte.
        const gate = await gatingForActor(tx);
        const exercise = await tx.exercise.findFirst({
          where: { AND: [{ id: old.exerciseId, kind: "EXERCISE" }, assignableExerciseWhere(gate)] },
          select: { id: true },
        });
        if (!exercise) {
          // CF6a (C-EJP7, ADR-053): si no se encontró porque el autor lo pasó a «Solo yo», se dice de quién es, para que
          // se lo pidan. Acá SÍ se puede nombrar (D-CF6-A14): quien vuelve a compartir ya ve este compartido por relación
          // (C-EJP10), así que el ejercicio no es un id suelto y no hay oráculo. +1 sentencia solo en este rechazo (0 si
          // el viewer ve todo); nunca trae contenido del ejercicio. `addSessionExercise`, `substituteSessionExercise` y
          // `shareExercise` reciben un id suelto: conservan su copy genérico.
          const blocker = (await privateExerciseBlockersInTx(tx, tenantId, gate.viewer, [old.exerciseId])).get(
            old.exerciseId
          );
          if (blocker) {
            return fail(
              blocker.authorManages && blocker.authorName
                ? EXERCISE_AUDIENCE_COPY.privateOf(blocker.authorName)
                : EXERCISE_AUDIENCE_COPY.privateOrphan
            );
          }
          return fail(EXERCISE_SHARE_COPY.notShareable);
        }

        const created = await tx.patientExerciseShare.create({
          data: reshareCopyData(old, actor.userId),
          select: SHARE_ROW_SELECT,
        });
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "patient.exerciseShare.share",
          entity: "PatientExerciseShare",
          entityId: created.id,
          payload: { patientId: created.patientId, exerciseId: created.exerciseId, fromShareId: id },
        });
        return { ok: true, data: await dtoInTx(tx, tenantId, created), patientId: created.patientId };
      }
    );
    if (out.ok) {
      if (out.patientId) revalidateProfile(out.patientId);
      return { ok: true, data: out.data };
    }
    return out;
  } catch (e) {
    return unexpected(e, "reshare");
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
    // Ver pide `full` (DATOS) + módulo, mismo gate que compartir; y desde BC2 la prescripción es clínica del lado del
    // equipo (D-HCR-6): solo la que el resolver deja ver (propia, AUTHOR o custodia). +1 sentencia (el scope).
    const accessErr = await shareAccessError(actor, patientId, tx);
    if (accessErr) return fail(accessErr);
    const scope = await loadClinicalScope(tx, actor, [patientId]);

    const rows = await tx.patientExerciseShare.findMany({
      where: { AND: [{ tenantId, patientId, ...(includeRevoked ? {} : { revokedAt: null }) }, exerciseShareVisibleWhere(scope)] },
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

// ─── F1 · link público `/e/<code>` (C-EJ6) ─────────────────────────────────────────────────────────────────────────

/**
 * Tope por usuario para EMITIR códigos (alta, regenerar, WhatsApp): un cajón normal pide pocos; esto frena un script
 * que rote en loop (cada rotación es una fila de audit). Desactivar no emite y no cuenta.
 */
const LINK_RATE = { limit: 60, windowMs: 10 * 60_000 } as const;
/** Una colisión del único global es ≈ 0 con ~70 bits; 3 intentos sobran y no cuelgan el request si algo anda mal. */
const CODE_ATTEMPTS = 3;

const linkOf = (r: ShareCodeRow): ExerciseShareLinkDTO => ({
  code: r.publicCode,
  issuedAt: r.publicCodeIssuedAt.toISOString(),
});

type LinkOp = "create" | "rotate";
type LinkOk = { ok: true; data: ExerciseShareLinkDTO; patientId: string; exerciseId: string; exerciseName: string };
type LinkResult = LinkOk | Fail;

/**
 * Lectura común de las acciones del link: compartido de ESTE consultorio (`where: { tenantId }` a mano), gate de
 * compartir (acceso `full` + módulo, D-PP-19) y vivo. `null` en `fail` = puede seguir.
 */
async function liveShareForLinkInTx(actor: Actor, id: string, tx: Prisma.TransactionClient) {
  const current = await tx.patientExerciseShare.findFirst({
    where: { id, tenantId: actor.tenantId },
    select: {
      patientId: true,
      exerciseId: true,
      revokedAt: true,
      sharedByUserId: true,
      publicCode: true,
      publicCodeIssuedAt: true,
      exercise: { select: { name: true, archivedAt: true } },
      patient: { select: { archivedAt: true } },
    },
  });
  if (!current) return { fail: fail(COPY.shareNotFound), current: null } as const;
  const accessErr = await shareAccessError(actor, current.patientId, tx);
  if (accessErr) return { fail: fail(accessErr), current: null } as const;
  // BC2 (D-HCR-6): el link expone la prescripción al paciente: lo maneja el autor o su custodio (como «Compartir con el
  // paciente» una ficha, HCR-K-CAP-H2).
  const authorErr = await shareWriteError(actor, current, tx);
  if (authorErr) return { fail: fail(authorErr), current: null } as const;
  if (current.revokedAt) return { fail: fail(EXERCISE_SHARE_LINK_COPY.notLive), current: null } as const;
  return { fail: null, current } as const;
}

/**
 * Emite (o devuelve) el link de un compartido vivo, en una tx. `op = "create"`: idempotente, si ya hay uno vivo lo
 * devuelve sin escribir ni auditar. `op = "rotate"`: siempre uno nuevo; si no había, se audita como alta (el botón
 * «Regenerar» sin link vivo es un «crear»). Un ejercicio archivado o una ficha archivada no emiten (el link público no
 * mostraría el ejercicio; a la ficha archivada no se le comparte nada nuevo), pero uno que ya existe se devuelve igual
 * en `create` (el cajón lo muestra para poder desactivarlo).
 */
async function issueLinkInTx(
  actor: Actor,
  id: string,
  op: LinkOp,
  tx: Prisma.TransactionClient
): Promise<LinkResult> {
  const tenantId = actor.tenantId;
  const { fail: f, current } = await liveShareForLinkInTx(actor, id, tx);
  if (f) return f;
  const base = { patientId: current.patientId, exerciseId: current.exerciseId, exerciseName: current.exercise.name };
  if (op === "create" && current.publicCode && current.publicCodeIssuedAt) {
    return { ok: true, data: linkOf({ publicCode: current.publicCode, publicCodeIssuedAt: current.publicCodeIssuedAt }), ...base };
  }
  if (current.exercise.archivedAt) return fail(COPY.linkArchived);
  // Misma regla que compartir: a una ficha archivada no se le da nada nuevo (el link que ya tenía se puede desactivar).
  if (current.patient.archivedAt) return fail(COPY.patientArchived);

  const written = await setExerciseShareCodeInTx(tx, {
    tenantId,
    id,
    code: generateExerciseLinkCode(),
    onlyIfNone: op === "create",
  });
  if (!written) {
    // Perdió la carrera: otro alta ganó (devolver el suyo, sin otro audit) u otro «Quitar» lo revocó.
    const now = await tx.patientExerciseShare.findFirst({
      where: { id, tenantId },
      select: { revokedAt: true, publicCode: true, publicCodeIssuedAt: true },
    });
    if (!now) return fail(COPY.shareNotFound);
    if (now.revokedAt) return fail(EXERCISE_SHARE_LINK_COPY.notLive);
    if (op === "create" && now.publicCode && now.publicCodeIssuedAt) {
      return { ok: true, data: linkOf({ publicCode: now.publicCode, publicCodeIssuedAt: now.publicCodeIssuedAt }), ...base };
    }
    return fail(EXERCISE_SHARE_LINK_COPY.generic);
  }
  const action = op === "rotate" && current.publicCode ? "rotate" : "create";
  await auditInTx(tx, {
    tenantId,
    actorId: actor.userId,
    action: `patient.exerciseShare.link.${action}`,
    entity: "PatientExerciseShare",
    entityId: id,
    // Solo ids (C-EJ12): el código es el permiso de lectura del link, no va al audit.
    payload: { patientId: current.patientId, exerciseId: current.exerciseId },
  });
  return { ok: true, data: linkOf(written), ...base };
}

/** Gate común + tx con reintento ante colisión del código (la tx entera: el statement fallido la aborta). */
async function runLinkOp<T extends { ok: boolean }>(
  actor: Actor,
  op: string,
  body: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T | Fail> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runWithRls(actor.tenantId, body);
    } catch (e) {
      if (isShareCodeCollision(e) && attempt < CODE_ATTEMPTS) continue;
      if (isShareCodeCollision(e)) {
        logger.error("patient.exerciseShare.link.collision", { op, attempts: attempt });
        return fail(EXERCISE_SHARE_LINK_COPY.generic);
      }
      return unexpected(e, op);
    }
  }
}

/** getActor → solo lectura → módulo → zod; `Fail` o el actor y el id validados. */
async function linkPreamble(
  input: ExerciseShareLinkInputRaw,
  opts: { emits: boolean }
): Promise<{ actor: Actor; id: string } | Fail> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const denied = moduleError(actor);
  if (denied) return fail(denied);
  const parsed = ExerciseShareLinkInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  if (opts.emits) {
    const rl = await rateLimit(`exercise-share-link:user:${actor.userId}`, LINK_RATE);
    if (!rl.ok) return fail(rateLimitedMessage(rl.retryAfterMs));
  }
  return { actor, id: parsed.data.id };
}

const isFail = (x: { ok: boolean } | { actor: Actor }): x is Fail => "ok" in x && x.ok === false;

async function issueLink(input: ExerciseShareLinkInputRaw, op: LinkOp): Promise<ActionResult<ExerciseShareLinkDTO>> {
  const pre = await linkPreamble(input, { emits: true });
  if (isFail(pre)) return pre;
  const out = await runLinkOp(pre.actor, `link.${op}`, (tx) => issueLinkInTx(pre.actor, pre.id, op, tx));
  if (!out.ok) return out as Fail;
  const ok = out as LinkOk;
  revalidateProfile(ok.patientId);
  return { ok: true, data: ok.data };
}

/** «Copiar link», «Abrir»: devuelve el link vivo o lo crea. Idempotente (dos clics o dos pestañas → el mismo código). */
export async function getOrCreateExerciseShareLink(
  input: ExerciseShareLinkInputRaw
): Promise<ActionResult<ExerciseShareLinkDTO>> {
  return issueLink(input, "create");
}

/** «Regenerar»: código nuevo; el anterior deja de abrir en el acto. Sin link vivo, emite uno (audit `create`). */
export async function rotateExerciseShareLink(
  input: ExerciseShareLinkInputRaw
): Promise<ActionResult<ExerciseShareLinkDTO>> {
  return issueLink(input, "rotate");
}

/**
 * «Desactivar»: el link deja de abrir (código a NULL). Idempotente: sin link vivo responde ok sin otro audit (el cajón
 * puede tener el botón de antes). Un ejercicio archivado también se puede desactivar: sacar un link nunca se bloquea.
 */
export async function disableExerciseShareLink(
  input: ExerciseShareLinkInputRaw
): Promise<ActionResult<{ disabled: true }>> {
  const pre = await linkPreamble(input, { emits: false });
  if (isFail(pre)) return pre;
  const { actor, id } = pre;
  const out = await runLinkOp(actor, "link.disable", async (tx): Promise<
    { ok: true; patientId: string } | Fail
  > => {
    const { fail: f, current } = await liveShareForLinkInTx(actor, id, tx);
    if (f) return f;
    const cleared = await clearExerciseShareCodeInTx(tx, { tenantId: actor.tenantId, id });
    if (cleared) {
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "patient.exerciseShare.link.disable",
        entity: "PatientExerciseShare",
        entityId: id,
        payload: { patientId: current.patientId, exerciseId: current.exerciseId },
      });
    }
    return { ok: true, patientId: current.patientId };
  });
  if (!out.ok) return out as Fail;
  revalidateProfile((out as { patientId: string }).patientId);
  return { ok: true, data: { disabled: true } };
}

/**
 * C-EJ9 · «WhatsApp»: asegura el link (como «Copiar link»: idempotente) y arma `wa.me` con el texto literal
 * «Hola {nombre}, te comparto el ejercicio «{ejercicio}» de {consultorio}: {url}». El celular sale de
 * `getPatientShareContact` (E.164 normalizado; sin celular válido → `wa.me/?text=`, WhatsApp pide elegir el contacto).
 * Sin datos clínicos en el texto (ni la indicación ni el apellido): el chat no es la ficha y el link se reenvía.
 * Se arma en el server porque el nombre del paciente no viaja en el DTO del cajón y el celular no se baja con la lista.
 * `recipient` le dice a la UI si avisar «sin celular válido» (`shareNotice`).
 */
export async function getExerciseShareWhatsApp(
  input: ExerciseShareLinkInputRaw
): Promise<ActionResult<{ waUrl: string; link: ExerciseShareLinkDTO; recipient: ShareContact["status"] }>> {
  const pre = await linkPreamble(input, { emits: true });
  if (isFail(pre)) return pre;
  const { actor, id } = pre;
  const out = await runLinkOp(actor, "link.whatsapp", async (tx): Promise<
    (LinkOk & { firstName: string | null }) | Fail
  > => {
    const r = await issueLinkInTx(actor, id, "create", tx);
    if (!r.ok) return r;
    const p = await tx.patient.findFirst({
      where: { id: r.patientId, tenantId: actor.tenantId },
      select: { firstName: true },
    });
    return { ...r, firstName: p?.firstName ?? null };
  });
  if (!out.ok) return out as Fail;
  const ok = out as LinkOk & { firstName: string | null };
  const url = exerciseLinkUrl(env.NEXT_PUBLIC_APP_URL, ok.data.code);
  if (!url) return fail(EXERCISE_SHARE_LINK_COPY.generic);
  // Lectura aparte (su propia tx) a propósito: es la fuente única del celular normalizado del staff (C-EJ9). Su gate
  // (`full`/`admin`) es más amplio que el de acá, que ya exigió `full`.
  const contact = await getPatientShareContact(ok.patientId);
  const e164 = contact.status === "ok" ? contact.e164 : null;
  revalidateProfile(ok.patientId);
  return {
    ok: true,
    data: {
      waUrl: exerciseWhatsAppUrl({ firstName: ok.firstName, exerciseName: ok.exerciseName, clinicName: actor.tenantName, url, e164 }),
      link: ok.data,
      recipient: contact.status,
    },
  };
}

// Contrato de K-ACC: si una firma se desvía, `tsc` falla acá. `void` para no exportar un valor que no es una action.
void ({
  shareExercise,
  updateExerciseSharePrescription,
  revokeExerciseShare,
  listPatientExerciseShares,
} satisfies PatientExerciseShareActions);

// F1: el contrato de las acciones del link (EJ-K, `lib/exercise-share-types.ts`).
void ({
  getOrCreateExerciseShareLink,
  rotateExerciseShareLink,
  disableExerciseShareLink,
  getExerciseShareWhatsApp,
} satisfies PatientExerciseShareLinkActions);

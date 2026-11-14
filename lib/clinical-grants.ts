"use server";

/**
 * BC2 W1 · K-GRANT (ADR-046, M32; `wip-20/bc-design-hcr.md` C-HCR5..C-HCR7, D-HCR-2) · actions de los permisos de
 * historia clínica (`ClinicalAccessGrant`). Tipos, zod y copy: `lib/clinical-grants-types.ts`; núcleo server-only:
 * `lib/clinical-grants-internal.ts`.
 *
 * Cadena de cada action (AGENTS §4): `getActor()` → `writableError` (escrituras) → zod → `runWithRls` con
 * `where: { tenantId }` a mano (en prod la conexión tiene BYPASSRLS: es la única barrera) → reglas → escritura + audit
 * en la misma tx. Devuelven `ActionResult` (compatibles con `useSaveAction`); el único throw a propósito es el del
 * step-up de la 2FA en la custodia (`useSaveAction({ stepUp: true })` lo atrapa, pide el código y reintenta).
 *
 * Reglas (C-HCR5, literal): comparten solo el autor o su custodio; destinatario clínico, activo, del consultorio y
 * distinto del autor; nunca lo de otro autor; se revocan, nunca se borran; audit `hc.grant`/`hc.revoke` sin texto.
 * Además (W0-REV-3): un PLAN lo comparte el responsable del plan (o su custodio) y una CUSTODY solo se da sobre un
 * profesional que ya no atiende.
 *
 * Quien comparte tiene que poder leer HC (`clinical.read`: atiende; nunca la Secretaria, Facturación, el Titular sin
 * agenda ni soporte, C-HCR10) y tener profesional. La autoría manda, no el nivel de acceso a la ficha: el autor de una
 * evolución puede no ser el a cargo y el custodio no lo es nunca.
 *
 * Doble clic / dos pestañas: el único parcial de vivos de M32 decide; el 23505 aborta la tx y se reintenta UNA vez, que
 * ve al ganador y responde «ya estaba» (un vivo, nunca dos).
 */
import { revalidatePath } from "next/cache";
import type { NotificationKind, Prisma } from "@prisma/client";
import { auditInTx } from "@/lib/audit";
import { displayMemberName } from "@/lib/display-name";
import { capabilitiesForActor } from "@/lib/authz";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications-internal";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError, type Actor } from "@/lib/session";
import { readOnlyFailure } from "@/lib/read-only-result";
import { modulesFor, moduleDeniedCopy, type TenantModule } from "@/lib/tenant-modules";
import {
  requireStepUp,
  StepUpRequiredError,
  TwoFactorSetupRequiredError,
} from "@/lib/two-factor-step-up";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { clinicalWriteError } from "@/lib/patient-access-internal";
import type { ActionResult } from "@/lib/validation";
import {
  CLINICAL_GRANT_COPY as COPY,
  ConfirmSessionClinicalInput,
  ListPatientClinicalGrantsInput,
  RevokeAllClinicalGrantsInput,
  RevokeClinicalGrantInput,
  ShareAuthorRecordInput,
  ShareClinicalPlanInput,
  ShareClinicalRecordInput,
  TransferClinicalCustodyInput,
  canActAsAuthor,
  type ClinicalGrantDTO,
  type ClinicalGrantRevokeAllResult,
  type ClinicalGrantRevokeResult,
  type ClinicalGrantShareResult,
  type ClinicalGrantSource,
  type ConfirmSessionClinicalResult,
  type CustodyCandidatesView,
  type CustodyTransferResult,
  type PatientClinicalGrantsView,
} from "@/lib/clinical-grants-types";
import {
  activeCliniciansInTx,
  clinicalGrantFailure,
  createClinicalGrantInTx,
  custodyAuthorsInTx,
  custodyContentCountsInTx,
  custodyContentPatientsInTx,
  isLiveGrantCollision,
  planTeamInTx,
  revokeClinicalGrantsInTx,
} from "@/lib/clinical-grants-internal";

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
/** BC4 (ARC-FILE): compartir un archivo que está en Archivados. Local: el copy de K-GRANT vive en `clinical-grants-types`. */
const FILE_ARCHIVED = "Ese archivo está en Archivados: restauralo para compartirlo.";
type Tx = Prisma.TransactionClient;

/**
 * Error inesperado → copy. El step-up se re-tira (lo maneja `useSaveAction`); el modo lectura/soporte da su copy; un
 * error conocido de la base (P0001 del trigger, 23505, 23514, 23503) se mapea; el resto se loguea SOLO por nombre (el
 * mensaje de Postgres puede traer ids de otro consultorio) y responde el genérico.
 */
function unexpected(e: unknown, op: string): Fail {
  if (e instanceof StepUpRequiredError || e instanceof TwoFactorSetupRequiredError) throw e;
  const ro = readOnlyFailure(e);
  if (ro) return ro;
  const known = clinicalGrantFailure(e);
  if (known) return fail(known);
  logger.error("hc.grant.failed", { op, error: e instanceof Error ? e.name : "unknown" });
  return fail(COPY.generic);
}

/** Corre la tx; si choca con el único de vivos (doble clic), la repite UNA vez: la segunda ve al ganador. */
async function withLiveRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isLiveGrantCollision(e)) return fn();
    throw e;
  }
}

/** Escritor clínico: `clinical.read` (atiende) + profesional propio. `null` = puede seguir. */
async function clinicalActorError(actor: Actor, module?: TenantModule): Promise<string | null> {
  if (module && !modulesFor(actor.entitlements).has(module)) return moduleDeniedCopy(actor.entitlements, module);
  if (!actor.practitionerId) return COPY.notClinical;
  const caps = await capabilitiesForActor(actor);
  return caps.has("clinical.read") ? null : COPY.notClinical;
}

function revalidatePatient(patientId: string) {
  revalidatePath(`/pacientes/${patientId}`);
}

/**
 * Destinatarios válidos (C-HCR5): todos activos y clínicos del consultorio, ninguno el autor ni quien llama (ya lo ve).
 * Si UNO no vale, no se comparte con nadie (el selector manda la lista entera; un id ajeno no se distingue de uno
 * suspendido: no hay oráculo de ids entre consultorios).
 */
async function validGranteesInTx(
  tx: Tx,
  actor: Actor,
  authorId: string,
  rawIds: readonly string[]
): Promise<{ ok: true; ids: string[] } | Fail> {
  const ids = [...new Set(rawIds)];
  if (ids.includes(authorId) || (actor.practitionerId && ids.includes(actor.practitionerId))) {
    return fail(COPY.recipientSelf);
  }
  const ok = await activeCliniciansInTx(tx, actor.tenantId, ids);
  if (ok.length !== ids.length) return fail(COPY.recipientInvalid);
  return { ok: true, ids };
}

type GrantTarget = {
  patientId: string;
  scope: "AUTHOR" | "NOTE" | "FILE" | "PLAN";
  authorPractitionerId: string;
  noteId?: string | null;
  fileId?: string | null;
  programId?: string | null;
};

/**
 * Crea un grant por destinatario que no lo tenga vivo. Lee los vivos primero solo para responder «ya estaba» sin
 * error; la carrera la resuelve el único parcial (23505 → `withLiveRetry`).
 */
async function grantToEachInTx(
  tx: Tx,
  actor: Actor,
  target: GrantTarget,
  granteeIds: readonly string[],
  source: Exclude<ClinicalGrantSource, "PATIENT_SHARE">
): Promise<ClinicalGrantShareResult> {
  const live = await tx.clinicalAccessGrant.findMany({
    where: {
      tenantId: actor.tenantId,
      patientId: target.patientId,
      scope: target.scope,
      authorPractitionerId: target.authorPractitionerId,
      granteePractitionerId: { in: [...granteeIds] },
      noteId: target.noteId ?? null,
      fileId: target.fileId ?? null,
      programId: target.programId ?? null,
      revokedAt: null,
    },
    select: { id: true, granteePractitionerId: true },
  });
  const already = new Set(live.map((g) => g.granteePractitionerId));
  const grantIds = live.map((g) => g.id);
  let created = 0;
  for (const granteePractitionerId of granteeIds) {
    if (already.has(granteePractitionerId)) continue;
    const row = await createClinicalGrantInTx(tx, {
      tenantId: actor.tenantId,
      ...target,
      granteePractitionerId,
      source,
      actorUserId: actor.userId,
    });
    grantIds.push(row.id);
    created += 1;
  }
  return { created, alreadyShared: already.size, grantIds };
}

// ─── Compartir un registro («Compartida con…») ─────────────────────────────────────────────────────────────────────

/**
 * NOTE (una ficha: si llega una enmienda se comparte su RAÍZ, porque enmiendas, revisiones y documentos heredan de la
 * raíz, C-HCR2) o FILE (un archivo con autor). El autor del grant es el del REGISTRO, nunca quien llama: un custodio
 * comparte en nombre del que se fue.
 */
export async function shareClinicalRecord(input: unknown): Promise<ActionResult<ClinicalGrantShareResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const parsed = ShareClinicalRecordInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { kind, recordId, granteePractitionerIds } = parsed.data;
  const denied = await clinicalActorError(actor, kind === "NOTE" ? "evoluciones" : undefined);
  if (denied) return fail(denied);
  const tenantId = actor.tenantId;

  try {
    const out = await withLiveRetry(() =>
      runWithRls(tenantId, async (tx): Promise<ActionResult<ClinicalGrantShareResult> & { patientId?: string }> => {
        let target: GrantTarget;
        let archivedFile = false;
        if (kind === "NOTE") {
          const note = await tx.clinicalNote.findFirst({
            where: { id: recordId, tenantId },
            select: { id: true, patientId: true, amendsNoteId: true },
          });
          if (!note) return fail(COPY.recordNotFound);
          const rootId = note.amendsNoteId ?? note.id;
          const root = await tx.clinicalNote.findFirst({
            where: { id: rootId, tenantId, patientId: note.patientId },
            select: { id: true, patientId: true, authorPractitionerId: true, voidedAt: true, amendsNoteId: true },
          });
          if (!root || root.amendsNoteId) return fail(COPY.recordNotFound);
          if (root.voidedAt) return fail(COPY.noteNotShareable);
          if (!root.authorPractitionerId) return fail(COPY.noteNotShareable);
          target = { patientId: root.patientId, scope: "NOTE", authorPractitionerId: root.authorPractitionerId, noteId: root.id };
        } else {
          const file = await tx.patientFile.findFirst({
            where: { id: recordId, tenantId },
            select: { id: true, patientId: true, authorPractitionerId: true, archivedAt: true },
          });
          if (!file) return fail(COPY.recordNotFound);
          // PA-13: un archivo sin autor no es de nadie en la app (solo el export completo): nadie lo comparte.
          if (!file.authorPractitionerId) return fail(COPY.fileNotShareable);
          archivedFile = file.archivedAt !== null;
          target = { patientId: file.patientId, scope: "FILE", authorPractitionerId: file.authorPractitionerId, fileId: file.id };
        }
        const custody = await custodyAuthorsInTx(tx, actor, target.patientId);
        if (!canActAsAuthor(actor, target.authorPractitionerId, custody)) {
          return fail(COPY.notAuthor);
        }
        // BC4 (ARC-FILE, D-ARC-6, `[ARC-FILE8]`): un archivo archivado no se ve ni se descarga; compartirlo le daría al
        // destinatario un grant sobre algo invisible (y, por C-HCR1, `full` de DATOS del paciente por un registro que
        // nadie ve). Se restaura primero. Va DESPUÉS de la autoría: a un tercero no le dice que existe ni que está archivado.
        if (archivedFile) return fail(FILE_ARCHIVED);
        // ZA-4 (C-HCR1/C-HCR5): un grant vivo (también NOTE/FILE) da `full` de DATOS al destinatario. Sin acceso propio
        // al paciente (un autor de una ficha vieja, hoy sin turno ni grant) no le abre la ficha a un colega: mismo gate
        // que el atajo AUTHOR (INT-W2, HCR-R-PAT-H3), después de la autoría.
        const noAccess = await clinicalWriteError(actor, target.patientId, tx);
        if (noAccess) return fail(noAccess);
        const grantees = await validGranteesInTx(tx, actor, target.authorPractitionerId, granteePractitionerIds);
        if (!grantees.ok) return grantees;
        const data = await grantToEachInTx(tx, actor, target, grantees.ids, "MANUAL");
        return { ok: true, data, patientId: target.patientId };
      })
    );
    if (!out.ok) return out;
    if (out.patientId) revalidatePatient(out.patientId);
    return { ok: true, data: out.data };
  } catch (e) {
    return unexpected(e, "share.record");
  }
}

// ─── Atajo «Compartir mi HC con…» (AUTHOR) ─────────────────────────────────────────────────────────────────────────

/** Lo cargado y lo que venga del autor sobre ESE paciente (decisión 8). Autor = quien llama, o el que se fue (custodio). */
export async function shareAuthorClinicalRecord(input: unknown): Promise<ActionResult<ClinicalGrantShareResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const parsed = ShareAuthorRecordInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const denied = await clinicalActorError(actor);
  if (denied) return fail(denied);
  const { patientId, granteePractitionerIds } = parsed.data;
  const authorId = parsed.data.authorPractitionerId ?? actor.practitionerId!;
  const tenantId = actor.tenantId;

  try {
    const out = await withLiveRetry(() =>
      runWithRls(tenantId, async (tx): Promise<ActionResult<ClinicalGrantShareResult>> => {
        const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true } });
        if (!patient) return fail(COPY.patientNotFound);
        const custody = await custodyAuthorsInTx(tx, actor, patientId);
        if (!canActAsAuthor(actor, authorId, custody)) {
          return fail(COPY.notAuthor);
        }
        // C-HCR1 (INT-W2, HCR-R-PAT-H3): un grant vivo da `full` de DATOS al destinatario; sin acceso propio no se le
        // abre la ficha a un colega (mismo gate que `setPatientShares`). El custodio comparte en nombre del que se fue
        // (su CUSTODY ya le da `full`). Va después de la autoría para que «no es tuyo» siga siendo la respuesta a quien
        // pide en nombre de otro.
        const noAccess = await clinicalWriteError(actor, patientId, tx);
        if (noAccess) return fail(noAccess);
        const grantees = await validGranteesInTx(tx, actor, authorId, granteePractitionerIds);
        if (!grantees.ok) return grantees;
        const data = await grantToEachInTx(tx, actor, { patientId, scope: "AUTHOR", authorPractitionerId: authorId }, grantees.ids, "MANUAL");
        return { ok: true, data };
      })
    );
    if (out.ok) {
      revalidatePatient(patientId);
      await notifyNewAuthorGrantees(tenantId, actor, patientId, out.data);
    }
    return out;
  } catch (e) {
    return unexpected(e, "share.author");
  }
}

/**
 * U-PAT (W3, HCR-U-PAT-H2): el aviso «Te compartieron un paciente» que mandaba `setPatientShares` a cada destinatario
 * NUEVO (el que ya lo tenía vivo no se re-avisa; quien comparte nunca). `grantToEachInTx` empuja los nuevos DESPUÉS de
 * los vivos: los nuevos son `grantIds.slice(alreadyShared)`. Fuera de la tx y sin el nombre del paciente en `body`
 * (HCR-R-PAT-H11): el grant ya quedó; un fallo acá solo se loguea (ids), nunca cambia la respuesta.
 */
async function notifyNewAuthorGrantees(
  tenantId: string,
  actor: Actor,
  patientId: string,
  data: ClinicalGrantShareResult
): Promise<void> {
  const fresh = data.grantIds.slice(data.alreadyShared);
  if (fresh.length === 0) return;
  try {
    const rows = await runWithRls(tenantId, (tx) =>
      tx.clinicalAccessGrant.findMany({
        where: { tenantId, id: { in: fresh } },
        select: { grantee: { select: { userId: true } } },
      })
    );
    for (const r of rows) {
      if (!r.grantee.userId || r.grantee.userId === actor.userId) continue;
      await notify({
        tenantId,
        userId: r.grantee.userId,
        kind: "PATIENT_SHARED" as NotificationKind,
        title: "Te compartieron un paciente",
        link: `/pacientes/${patientId}`,
      });
    }
  } catch (e) {
    logger.warn("hc.grant.notify.failed", { tenantId, grants: fresh.length, error: e instanceof Error ? e.name : "unknown" });
  }
}

// ─── «Seguir el plan con…» (PLAN) ──────────────────────────────────────────────────────────────────────────────────

/**
 * C-HCR6 + W0-REV-3: el autor del grant es el RESPONSABLE del plan (o el a cargo si es legacy) y lo comparte él o su
 * custodio. Un miembro PLAN no re-comparte (no es el autor).
 */
export async function shareClinicalPlan(input: unknown): Promise<ActionResult<ClinicalGrantShareResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const parsed = ShareClinicalPlanInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const denied = await clinicalActorError(actor, "planes");
  if (denied) return fail(denied);
  const { programId, granteePractitionerIds } = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const out = await withLiveRetry(() =>
      runWithRls(tenantId, async (tx): Promise<ActionResult<ClinicalGrantShareResult> & { patientId?: string }> => {
        const plan = await planTeamInTx(tx, tenantId, programId);
        if (!plan) return fail(COPY.planNotFound);
        if (!plan.responsibleId) return fail(COPY.planForbidden);
        const custody = await custodyAuthorsInTx(tx, actor, plan.patientId);
        if (!canActAsAuthor(actor, plan.responsibleId, custody)) {
          return fail(COPY.planForbidden);
        }
        // ZA-4 (C-HCR1/C-HCR5): el PLAN también da `full` de DATOS al destinatario; sin acceso propio no se comparte.
        const noAccess = await clinicalWriteError(actor, plan.patientId, tx);
        if (noAccess) return fail(noAccess);
        const grantees = await validGranteesInTx(tx, actor, plan.responsibleId, granteePractitionerIds);
        if (!grantees.ok) return grantees;
        const data = await grantToEachInTx(
          tx,
          actor,
          { patientId: plan.patientId, scope: "PLAN", authorPractitionerId: plan.responsibleId, programId: plan.programId },
          grantees.ids,
          "MANUAL"
        );
        return { ok: true, data, patientId: plan.patientId };
      })
    );
    if (!out.ok) return out;
    if (out.patientId) revalidatePatient(out.patientId);
    return { ok: true, data: out.data };
  } catch (e) {
    return unexpected(e, "share.plan");
  }
}

// ─── Revocar ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Revoca UN permiso. Puede: el autor del grant o su custodio; en un PLAN también el responsable ACTUAL del plan (o su
 * custodio): si el plan cambió de manos, el nuevo responsable maneja quién lo sigue. Una CUSTODY solo la corta el
 * Titular (`account.manage` + 2FA, motivo `CUSTODY_ENDED`), como la da.
 */
export async function revokeClinicalGrant(input: unknown): Promise<ActionResult<ClinicalGrantRevokeResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const parsed = RevokeClinicalGrantInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { grantId } = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const g = await runWithRls(tenantId, (tx) =>
      tx.clinicalAccessGrant.findFirst({
        where: { id: grantId, tenantId },
        select: { id: true, patientId: true, scope: true, authorPractitionerId: true, programId: true, revokedAt: true },
      })
    );
    if (!g) return fail(COPY.grantNotFound);
    if (g.scope === "CUSTODY") {
      const caps = await capabilitiesForActor(actor);
      if (!caps.has("account.manage")) return fail(COPY.custodyForbidden);
      await requireStepUp(actor);
    } else {
      const denied = await clinicalActorError(actor);
      if (denied) return fail(denied);
    }

    const out = await runWithRls(tenantId, async (tx): Promise<ActionResult<ClinicalGrantRevokeResult>> => {
      if (g.scope !== "CUSTODY") {
        const custody = await custodyAuthorsInTx(tx, actor, g.patientId);
        const authors = [g.authorPractitionerId];
        if (g.scope === "PLAN" && g.programId) {
          const plan = await planTeamInTx(tx, tenantId, g.programId);
          if (plan?.responsibleId) authors.push(plan.responsibleId);
        }
        const allowed = authors.some((a) =>
          canActAsAuthor(actor, a, custody)
        );
        if (!allowed) return fail(COPY.revokeForbidden);
      }
      const [row] = await revokeClinicalGrantsInTx(tx, {
        tenantId,
        ids: [g.id],
        actorUserId: actor.userId,
        reason: g.scope === "CUSTODY" ? "CUSTODY_ENDED" : "MANUAL",
      });
      if (!row) return fail(COPY.alreadyRevoked);
      return { ok: true, data: { revokedAt: row.revokedAt.toISOString() } };
    });
    if (out.ok) revalidatePatient(g.patientId);
    return out;
  } catch (e) {
    return unexpected(e, "revoke");
  }
}

/**
 * «Revocar todo» (D-HCR-2) hacia UN profesional sobre UN paciente: corta el atajo AUTHOR y, con `includeRecords`,
 * también los NOTE/FILE del mismo autor. Sin `includeRecords` devuelve cuántos quedan vivos para que la UI ofrezca
 * revocarlos. Los PLAN no entran: seguir un plan se corta desde el plan. Idempotente (sin nada vivo = ceros).
 */
export async function revokeAllClinicalGrants(input: unknown): Promise<ActionResult<ClinicalGrantRevokeAllResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const parsed = RevokeAllClinicalGrantsInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const denied = await clinicalActorError(actor);
  if (denied) return fail(denied);
  const { patientId, granteePractitionerId, includeRecords } = parsed.data;
  const authorId = parsed.data.authorPractitionerId ?? actor.practitionerId!;
  const tenantId = actor.tenantId;

  try {
    const out = await runWithRls(tenantId, async (tx): Promise<ActionResult<ClinicalGrantRevokeAllResult>> => {
      const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true } });
      if (!patient) return fail(COPY.patientNotFound);
      const custody = await custodyAuthorsInTx(tx, actor, patientId);
      if (!canActAsAuthor(actor, authorId, custody)) {
        return fail(COPY.revokeForbidden);
      }
      const live = await tx.clinicalAccessGrant.findMany({
        where: {
          tenantId,
          patientId,
          authorPractitionerId: authorId,
          granteePractitionerId,
          scope: { in: ["AUTHOR", "NOTE", "FILE"] },
          revokedAt: null,
        },
        select: { id: true, scope: true },
      });
      const authorIds = live.filter((g) => g.scope === "AUTHOR").map((g) => g.id);
      const recordIds = live.filter((g) => g.scope !== "AUTHOR").map((g) => g.id);
      const revoked = await revokeClinicalGrantsInTx(tx, {
        tenantId,
        ids: includeRecords ? [...authorIds, ...recordIds] : authorIds,
        actorUserId: actor.userId,
        reason: "REVOKE_ALL",
      });
      const revokedAuthor = revoked.filter((r) => r.scope === "AUTHOR").length;
      const revokedRecords = revoked.length - revokedAuthor;
      return {
        ok: true,
        data: { revokedAuthor, revokedRecords, remainingRecords: includeRecords ? recordIds.length - revokedRecords : recordIds.length },
      };
    });
    if (out.ok) revalidatePatient(patientId);
    return out;
  } catch (e) {
    return unexpected(e, "revoke.all");
  }
}

// ─── Custodia (C-HCR7) ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * El Titular (`account.manage`: el principal y el co-titular; soporte nunca) con step-up de 2FA transfiere la HC de un
 * profesional que YA NO ATIENDE (membresía suspendida, sin aceptar, de rol no clínico o usuario deshabilitado) a uno
 * que atiende: un `CUSTODY` por paciente con HC de ese profesional. Una custodia viva hacia otro se revoca
 * (`SUPERSEDED`) en la misma tx; la que ya iba al mismo destino queda. Responde SOLO conteos (el Titular nunca ve
 * contenido). Audit: un `hc.grant` por paciente (como cualquier otro grant: aparece en la actividad de cada ficha) y un
 * `hc.revoke` por cada custodia reemplazada.
 */
export async function transferClinicalCustody(input: unknown): Promise<ActionResult<CustodyTransferResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const caps = await capabilitiesForActor(actor);
  if (!caps.has("account.manage")) return fail(COPY.custodyForbidden);
  const parsed = TransferClinicalCustodyInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { fromPractitionerId: fromId, toPractitionerId: toId } = parsed.data;
  if (fromId === toId) return fail(COPY.custodySame);
  // Después de los chequeos baratos y ANTES de leer o escribir nada clínico (molde `setMemberGrants`).
  await requireStepUp(actor);
  const tenantId = actor.tenantId;

  try {
    const out = await withLiveRetry(() =>
      runWithRls(tenantId, async (tx): Promise<ActionResult<CustodyTransferResult>> => {
        const from = await tx.practitioner.findFirst({ where: { id: fromId, tenantId }, select: { id: true } });
        if (!from) return fail(COPY.custodyFromNotFound);
        const stillActive = await tx.practitioner.count({
          where: { ...bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }), id: fromId },
        });
        if (stillActive > 0) return fail(COPY.custodyFromActive);
        const [to] = await activeCliniciansInTx(tx, tenantId, [toId]);
        if (!to) return fail(COPY.recipientInvalid);
        // W1-REV-1 (INT-W1, default seguro hasta que Martin decida): el Titular que atiende NO se nombra custodio a sí
        // mismo, porque eso le abriría el contenido de una HC ajena y la decisión 7 / C-HCR7 dicen que el Titular ve solo
        // conteos. Excepción: es el único profesional que atiende (no hay a quién más dársela y la HC quedaría huérfana).
        // IAM-4a: el profesional del actor por una variable local (null = Titular sin agenda: nunca es el destino).
        const actorPid = actor.practitionerId;
        if (actorPid != null && toId === actorPid) {
          const clinicians = await activeCliniciansInTx(tx, tenantId);
          if (clinicians.some((c) => c.practitionerId !== toId)) return fail(COPY.custodySelf);
        }

        const live = await tx.clinicalAccessGrant.findMany({
          where: { tenantId, scope: "CUSTODY", authorPractitionerId: fromId, revokedAt: null },
          select: { id: true, patientId: true, granteePractitionerId: true },
        });
        const content = await custodyContentPatientsInTx(tx, tenantId, fromId);
        const patients = [...new Set([...content, ...live.map((g) => g.patientId)])];
        if (patients.length === 0) return fail(COPY.custodyNothing);

        const keep = new Set(live.filter((g) => g.granteePractitionerId === toId).map((g) => g.patientId));
        const superseded = await revokeClinicalGrantsInTx(tx, {
          tenantId,
          ids: live.filter((g) => g.granteePractitionerId !== toId).map((g) => g.id),
          actorUserId: actor.userId,
          reason: "SUPERSEDED",
        });
        let created = 0;
        for (const patientId of patients) {
          if (keep.has(patientId)) continue;
          await createClinicalGrantInTx(tx, {
            tenantId,
            patientId,
            scope: "CUSTODY",
            authorPractitionerId: fromId,
            granteePractitionerId: toId,
            source: "CUSTODY_TRANSFER",
            actorUserId: actor.userId,
          });
          created += 1;
        }
        return { ok: true, data: { patients: patients.length, created, superseded: superseded.length } };
      })
    );
    if (out.ok) revalidatePath("/configuracion");
    return out;
  } catch (e) {
    return unexpected(e, "custody.transfer");
  }
}

/**
 * Pantalla del Titular (Configuración → Usuarios, U-CFG): profesionales que ya no atienden y tienen HC, con CONTEOS de
 * pacientes y de custodias vivas (y hacia quién). Nunca contenido ni pacientes. Lectura: sin step-up (los conteos no
 * son PHI); la transferencia sí lo pide.
 */
export async function listCustodyCandidates(): Promise<ActionResult<CustodyCandidatesView>> {
  const actor = await getActor();
  const caps = await capabilitiesForActor(actor);
  if (!caps.has("account.manage")) return fail(COPY.custodyForbidden);
  const tenantId = actor.tenantId;
  try {
    const data = await runWithRls(tenantId, async (tx): Promise<CustodyCandidatesView> => {
      const [all, recipients] = await Promise.all([
        tx.practitioner.findMany({
          where: { tenantId },
          select: { id: true, user: { select: { fullName: true } } },
          orderBy: { createdAt: "asc" },
        }),
        activeCliniciansInTx(tx, tenantId),
      ]);
      const active = new Set(recipients.map((r) => r.practitionerId));
      const departed = all.filter((p) => !active.has(p.id));
      const counts = await custodyContentCountsInTx(tx, tenantId, departed.map((p) => p.id));
      const withContent = departed.filter((p) => (counts.get(p.id) ?? 0) > 0);
      const custody = withContent.length
        ? await tx.clinicalAccessGrant.groupBy({
            by: ["authorPractitionerId", "granteePractitionerId"],
            where: { tenantId, scope: "CUSTODY", revokedAt: null, authorPractitionerId: { in: withContent.map((p) => p.id) } },
            _count: { _all: true },
          })
        : [];
      const nameOf = new Map(all.map((p) => [p.id, p.user.fullName]));
      return {
        candidates: withContent.map((p) => ({
          practitionerId: p.id,
          name: displayMemberName(p.user.fullName),
          patients: counts.get(p.id) ?? 0,
          custodians: custody
            .filter((c) => c.authorPractitionerId === p.id)
            .map((c) => ({
              practitionerId: c.granteePractitionerId,
              name: displayMemberName(nameOf.get(c.granteePractitionerId)),
              patients: c._count._all,
            })),
        })),
        recipients,
      };
    });
    return { ok: true, data };
  } catch (e) {
    return unexpected(e, "custody.list");
  }
}

// ─── Lista de lo compartido (para el selector de W3) ───────────────────────────────────────────────────────────────

/**
 * Permisos VIVOS sobre un paciente que quien mira maneja (autor = él o un autor del que es custodio; los PLAN de los
 * planes de los que es responsable), más los destinatarios posibles. Solo ids y nombres de profesionales: nunca
 * contenido. Sin permiso clínico → lista vacía (no es error: el selector no se muestra).
 */
export async function listPatientClinicalGrants(input: unknown): Promise<ActionResult<PatientClinicalGrantsView>> {
  const actor = await getActor();
  const parsed = ListPatientClinicalGrantsInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const { patientId } = parsed.data;
  if (await clinicalActorError(actor)) return { ok: true, data: { grants: [], recipients: [] } };
  const me = actor.practitionerId!;
  const tenantId = actor.tenantId;
  try {
    const data = await runWithRls(tenantId, async (tx): Promise<PatientClinicalGrantsView | null> => {
      const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true } });
      if (!patient) return null;
      const custody = await custodyAuthorsInTx(tx, actor, patientId);
      const authors = [me, ...custody];
      const [rows, recipients] = await Promise.all([
        tx.clinicalAccessGrant.findMany({
          where: {
            tenantId,
            patientId,
            revokedAt: null,
            scope: { in: ["AUTHOR", "NOTE", "FILE", "PLAN"] },
            OR: [
              { authorPractitionerId: { in: authors } },
              { scope: "PLAN", program: { tenantId, practitionerId: { in: authors } } },
            ],
          },
          select: {
            id: true,
            scope: true,
            source: true,
            authorPractitionerId: true,
            granteePractitionerId: true,
            noteId: true,
            fileId: true,
            programId: true,
            createdAt: true,
            grantee: { select: { user: { select: { fullName: true } } } },
          },
          orderBy: { createdAt: "asc" },
        }),
        activeCliniciansInTx(tx, tenantId),
      ]);
      const grants: ClinicalGrantDTO[] = rows.map((r) => ({
        id: r.id,
        scope: r.scope as ClinicalGrantDTO["scope"],
        source: r.source as ClinicalGrantDTO["source"],
        authorPractitionerId: r.authorPractitionerId,
        grantee: { practitionerId: r.granteePractitionerId, name: displayMemberName(r.grantee.user.fullName) },
        noteId: r.noteId,
        fileId: r.fileId,
        programId: r.programId,
        createdAt: r.createdAt.toISOString(),
      }));
      return { grants, recipients: recipients.filter((r) => r.practitionerId !== me) };
    });
    if (!data) return fail(COPY.patientNotFound);
    return { ok: true, data };
  } catch (e) {
    return unexpected(e, "list");
  }
}

// ─── Confirmar la sesión del suplente (C-HCR6) ─────────────────────────────────────────────────────────────────────

/**
 * La sesión que cargó un suplente queda «Pendiente de confirmar» hasta que la confirma el responsable o un miembro del
 * equipo (responsable ∪ PLAN ∪ custodio), nunca su propio autor (CHECK `Session_clinical_confirm_check`). SQL crudo
 * para NO mover `updatedAt`: confirmar no es editar la sesión y no tiene que dar «cambió mientras la editabas» a quien
 * la tiene abierta. Session no tiene `tenantId`: el consultorio se ata por el plan (y el trigger `session_clinical_guard`
 * lo repite). Audit `hc.confirm` (entity Session, solo ids).
 */
export async function confirmSessionClinical(input: unknown): Promise<ActionResult<ConfirmSessionClinicalResult>> {
  const actor = await getActor();
  const ro = writableError(actor);
  if (ro) return fail(ro);
  const parsed = ConfirmSessionClinicalInput.safeParse(input);
  if (!parsed.success) return fail(COPY.invalid);
  const denied = await clinicalActorError(actor, "planes");
  if (denied) return fail(denied);
  const { sessionId } = parsed.data;
  const me = actor.practitionerId!;
  const tenantId = actor.tenantId;

  try {
    const out = await runWithRls(
      tenantId,
      async (tx): Promise<ActionResult<ConfirmSessionClinicalResult> & { patientId?: string }> => {
        const s = await tx.session.findFirst({
          where: { id: sessionId, program: { tenantId } },
          select: { id: true, programId: true, clinicalAuthorPractitionerId: true, clinicalConfirmedAt: true },
        });
        if (!s) return fail(COPY.sessionNotFound);
        if (!s.clinicalAuthorPractitionerId || s.clinicalConfirmedAt) return fail(COPY.sessionNothingToConfirm);
        const plan = await planTeamInTx(tx, tenantId, s.programId);
        if (!plan || !plan.team.has(me)) return fail(COPY.sessionConfirmForbidden);
        if (s.clinicalAuthorPractitionerId === me) return fail(COPY.sessionSelfConfirm);
        const rows = await tx.$queryRaw<{ clinicalConfirmedAt: Date }[]>`
          UPDATE "Session"
             SET "clinicalConfirmedAt" = date_trunc('milliseconds', now() AT TIME ZONE 'UTC'),
                 "clinicalConfirmedByUserId" = ${actor.userId},
                 "clinicalConfirmedByPractitionerId" = ${me}
           WHERE "id" = ${s.id} AND "programId" = ${s.programId}
             AND "clinicalAuthorPractitionerId" IS NOT NULL AND "clinicalAuthorPractitionerId" <> ${me}
             AND "clinicalConfirmedAt" IS NULL
          RETURNING "clinicalConfirmedAt"`;
        // Otro miembro confirmó entre la lectura y el UPDATE.
        if (!rows[0]) return fail(COPY.sessionNothingToConfirm);
        await auditInTx(tx, {
          tenantId,
          actorId: actor.userId,
          action: "hc.confirm",
          entity: "Session",
          entityId: s.id,
          payload: { programId: s.programId, patientId: plan.patientId, authorPractitionerId: s.clinicalAuthorPractitionerId },
        });
        return { ok: true, data: { confirmedAt: rows[0].clinicalConfirmedAt.toISOString() }, patientId: plan.patientId };
      }
    );
    if (!out.ok) return out;
    if (out.patientId) revalidatePatient(out.patientId);
    // U-PLAN (W3, opcional; ZF1): el detalle de Seguimiento también muestra «Pendiente de confirmar». El id ya pasó
    // por zod y la sesión existe en este consultorio (si no, `out.ok` sería false).
    revalidatePath(`/seguimiento/${sessionId}`);
    return { ok: true, data: out.data };
  } catch (e) {
    return unexpected(e, "session.confirm");
  }
}

"use server";

/**
 * Insurer (Obras Sociales / Prepagas) — tenant-scoped CRUD.
 *
 * Each row stores the copago (what the patient pays per session) and the
 * fixed fee (what the insurer reimburses the practitioner). Lives under
 * `/configuracion` → Obras Sociales tab, surfaced in the patient/booking
 * coverage dropdown.
 *
 * Auth: every write requires `tenant.admin` («Configuración»). PRACTITIONER role can read
 * but not mutate — keeping the catalogue stable across the consultorio.
 */
import { withSupportWritable } from "@/lib/support-writable";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError, getActor } from "@/lib/session";
import { requireTenantAdmin } from "@/lib/authz";
import { findActivePayer } from "@/lib/catalog-validate";
import { enableInsurerForPractitioners } from "@/lib/agenda-defaults";
import { CatalogId, InsurerPayerLink, type AddFromCatalogResult } from "@/lib/catalog-schemas";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { tags, ttl } from "@/lib/cache-tags";
import type { ActionResult } from "@/lib/validation";
import type { InsurerRow } from "@/lib/insurers-types";
import { listInsurersInTx } from "@/lib/insurers-read";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import { archiveDbErrorOf, archiveStamp, auditArchiveInTx } from "@/lib/archive-internal";
import { archiveCheckCopy } from "@/lib/archive-logic";

// CF3 ZF2: sin «OWNER/ADMIN» (jerga en inglés): el gate es `tenant.admin`, que viene con «Configuración».
const ADMIN_MSG = "Solo quien tiene permiso de «Configuración» puede modificar el catálogo de obras sociales.";

/**
 * `unstable_cache` notes:
 *
 *   - It cannot wrap a function that reads `cookies()`/`headers()` —
 *     hence the `getActor()` call lives OUTSIDE the cached fetcher.
 *   - `keyParts` is the cache disambiguator; we include tenantId so each
 *     tenant has its own slice.
 *   - `tags` is the invalidation handle; we include the tenant prefix so
 *     `revalidateTag(tags.insurers(tenantId))` only invalidates this
 *     tenant. Other tenants stay warm.
 */
export async function listInsurers(opts: { onlyActive?: boolean } = {}): Promise<InsurerRow[]> {
  const actor = await getActor();
  const onlyActive = !!opts.onlyActive;
  const fetcher = unstable_cache(
    async (tenantId: string, active: boolean): Promise<InsurerRow[]> => {
      // PF2-d: la consulta y el mapeo viven en lib/insurers-read.ts (el loader de `/configuracion` la corre dentro de
      // su tx única); acá sigue su propia tx y el cache por tag de siempre.
      return runWithRls(tenantId, (tx) => listInsurersInTx(tx, tenantId, { onlyActive: active }));
    },
    ["insurers:list", actor.tenantId, String(onlyActive)],
    { tags: [tags.insurers(actor.tenantId)], revalidate: ttl.short }
  );
  return fetcher(actor.tenantId, onlyActive);
}

const InsurerInput = z.object({
  name: z.string().trim().min(1, "Nombre requerido").max(80),
  copagoCents: z.coerce.number().int().min(0).max(10_000_000),
  fixedFeeCents: z.coerce.number().int().min(0).max(10_000_000),
  active: z.boolean().optional().default(true),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  // Vínculo opcional al catálogo global; se valida contra la DB en la tx.
  payerId: InsurerPayerLink.optional(),
});

export async function createInsurer(...args: Parameters<typeof createInsurerImpl>): ReturnType<typeof createInsurerImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/insurers.ts#createInsurer", () => createInsurerImpl(...args)));
}

async function createInsurerImpl(
  raw: z.input<typeof InsurerInput>
): Promise<ActionResult<{ id: string }>> {
  const parsed = InsurerInput.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const actor = await requireTenantAdmin(ADMIN_MSG);
  try {
    const row = await runWithRls(actor.tenantId, async (tx) => {
      // La FK payerId saltea RLS: prestadora existente y no archivada, acá.
      if (parsed.data.payerId && !(await findActivePayer(tx, parsed.data.payerId))) {
        return null;
      }
      // BC4 (C-ARC5): desde M35 el único de nombre es PARCIAL (solo vivas): una archivada con ese nombre ya no frena el
      // alta y quedarían dos «OSDE». Se ofrece restaurarla. Si también hay una viva, el P2002 de abajo manda.
      const archivedTwin = await findArchivedTwinInTx(tx, actor.tenantId, parsed.data.name);
      if (archivedTwin) throw new ArchivedTwin(archivedTwin);
      const created = await tx.insurer.create({
        data: {
          tenantId: actor.tenantId,
          name: parsed.data.name,
          copagoCents: parsed.data.copagoCents,
          fixedFeeCents: parsed.data.fixedFeeCents,
          active: parsed.data.active ?? true,
          notes: parsed.data.notes || null,
          payerId: parsed.data.payerId ?? null,
        },
      });
      // B2.3 (decisión 7): la OS nueva la aceptan todos los profesionales
      // aceptados, en la misma tx. Solo si nace activa (= backfill (4)); una
      // inactiva recibe las filas al reactivarse (updateInsurer).
      if (created.active) {
        await enableInsurerForPractitioners(tx, { tenantId: actor.tenantId, insurerId: created.id });
      }
      // PL-A2 (§20.5.9): plata (el copago de la OS entra en lib/copago.ts) → audit en la
      // misma tx: el evento existe si y solo si la OS existe.
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "insurer.create",
        entity: "Insurer",
        entityId: created.id,
        payload: { name: created.name, ...(created.payerId ? { payerId: created.payerId } : {}) },
      });
      return created;
    });
    if (!row) return { ok: false, error: "Prestadora no encontrada en el catálogo." };
    revalidatePath("/configuracion");
    revalidateTag(tags.insurers(actor.tenantId));
    return { ok: true, data: { id: row.id } };
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof ArchivedTwin) return archivedTwinResult(e.insurerId);
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe una obra social con ese nombre." };
    }
    logger.error("insurer.create.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos crear la obra social." };
  }
}

export async function updateInsurer(...args: Parameters<typeof updateInsurerImpl>): ReturnType<typeof updateInsurerImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/insurers.ts#updateInsurer", () => updateInsurerImpl(...args)));
}

async function updateInsurerImpl(
  id: string,
  raw: Partial<z.input<typeof InsurerInput>>
): Promise<ActionResult> {
  const actor = await requireTenantAdmin(ADMIN_MSG);
  const owned = await runWithRls(actor.tenantId, (tx) => tx.insurer.findFirst({
    where: { id, tenantId: actor.tenantId },
    select: { id: true },
  }));
  if (!owned) return { ok: false, error: "Obra social no encontrada." };

  const parsed = InsurerInput.partial().safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  try {
    // "Antes", update y audit en la misma transacción: el antes/después
    // (A2b-S-cfg) describe exactamente lo que pisó este update, y (PL-A2,
    // §20.5.9) si la tx se revierte no queda un audit de algo que no pasó.
    await runWithRls(actor.tenantId, async (tx) => {
      const { isParticular, active: wasActive, archivedAt, ...before } = await tx.insurer.findFirstOrThrow({
        where: { id, tenantId: actor.tenantId },
        select: {
          name: true,
          copagoCents: true,
          fixedFeeCents: true,
          payerId: true,
          isParticular: true,
          active: true,
          archivedAt: true,
        },
      });
      // BC4 (C-ARC4): una archivada no se edita ni se activa (`Insurer_archived_check` lo frenaría con un 23514): primero
      // se restaura desde Archivados.
      if (archivedAt) throw new PayerNotFound(ARCHIVED_EDIT_MSG);
      // "Particular" es el pago de bolsillo: no es ninguna prestadora.
      if (isParticular && parsed.data.payerId) {
        throw new PayerNotFound("«Particular» no se vincula a una prestadora.");
      }
      // La FK payerId saltea RLS: prestadora existente y no archivada, acá.
      // Solo si CAMBIA: una prestadora archivada después de vincularla no
      // puede bloquear la edición del copago.
      if (
        parsed.data.payerId &&
        parsed.data.payerId !== before.payerId &&
        !(await findActivePayer(tx, parsed.data.payerId))
      ) {
        throw new PayerNotFound("Prestadora no encontrada en el catálogo.");
      }
      const { active: isActive, ...after } = await tx.insurer.update({
        where: { id },
        data: {
          ...parsed.data,
          notes: parsed.data.notes ? parsed.data.notes : parsed.data.notes === "" ? null : undefined,
        },
        select: { name: true, copagoCents: true, fixedFeeCents: true, payerId: true, active: true },
      });
      // B2.3: una OS que se REACTIVA vuelve a quedar aceptada por todos los
      // profesionales aceptados (como una nueva). Solo en la transición
      // inactiva → activa: idempotente, y no re-agrega en cada edición una
      // fila que un profesional haya quitado a propósito.
      if (!wasActive && isActive) {
        await enableInsurerForPractitioners(tx, { tenantId: actor.tenantId, insurerId: id });
      }
      const changes = auditDiff(before, after);
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "insurer.update",
        entity: "Insurer",
        entityId: id,
        // Solo nombre y montos, y solo si cambiaron: el copago de la OS entra en
        // la precedencia de lib/copago.ts de todos los turnos no cobrados sin
        // copago propio, así que "de cuánto a cuánto" tiene que quedar asentado.
        ...(changes ? { payload: changes } : {}),
      });
    });
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof PayerNotFound) return { ok: false, error: e.message };
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe una obra social con ese nombre." };
    }
    // BC4: si otro la archivó entre la lectura y el UPDATE que la activa, la CHECK de M34 da 23514 → copy, nunca 500.
    const dbErr = archiveDbErrorOf(e);
    const checkCopy = dbErr ? archiveCheckCopy(dbErr) : null;
    if (checkCopy) return { ok: false, error: checkCopy };
    logger.error("insurer.update.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos guardar la obra social." };
  }
  revalidatePath("/configuracion");
  revalidateTag(tags.insurers(actor.tenantId));
  return { ok: true, data: undefined };
}

/** Corta (y revierte) la tx de update cuando el `payerId` pedido no es utilizable. */
class PayerNotFound extends Error {}

type AuditDiff = { before: Record<string, unknown>; after: Record<string, unknown> } | null;

/** `{ before, after }` con solo los campos que cambiaron; null si ninguno. */
function auditDiff<T extends Record<string, unknown>>(before: T, after: T): AuditDiff {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(before)) {
    if (before[k] !== after[k]) {
      b[k] = before[k];
      a[k] = after[k];
    }
  }
  return Object.keys(b).length ? { before: b, after: a } : null;
}

// ─── BC4 · Archivar (ARC-SVC; C-ARC1/2/4/5/7, §A-8, D-ARC-8) ────────────────────────────────────────────────────────
//
// «En la app nada se borra en duro» (plan §34.8). Antes `deleteInsurer` desactivaba la que tenía pacientes y borraba
// en duro el resto. Ahora se ARCHIVA siempre: `archivedAt` + `active=false` en el MISMO UPDATE (`Insurer_archived_check`),
// así todos los pickers (que ya leen `active: true`) la dejan de ofrecer sin tocarse, y las coberturas viejas siguen
// resolviendo su nombre. «Particular» no se archiva. Las `active=false` de antes siguen como «Inactivas» (D-ARC-8, sin
// backfill). Se restaura desde Configuración › Archivados (`lib/archived/insurer.ts`; choque de nombre → C-ARC5).

/** Editar, activar o vincular una archivada (la UI no la muestra; un request armado o una pantalla vieja). */
const ARCHIVED_EDIT_MSG = "Esa obra social está en Archivados: restaurala para editarla.";

/** Corta la tx de un alta cuyo nombre coincide con una obra social ARCHIVADA (C-ARC5: «Ya existe en Archivados»). */
class ArchivedTwin extends Error {
  constructor(public insurerId: string) {
    super("archived-twin");
  }
}

/** La archivada con exactamente ese nombre (el mismo criterio que `Insurer_tenantId_name_live_key`), o null. */
async function findArchivedTwinInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  name: string
): Promise<string | null> {
  const row = await tx.insurer.findFirst({
    where: { tenantId, name, archivedAt: { not: null } },
    orderBy: { archivedAt: "desc" },
    select: { id: true },
  });
  return row?.id ?? null;
}

/**
 * C-ARC5: «Ya existe en Archivados: restaurala», con [Restaurar]. El id de la archivada viaja en
 * `fieldErrors.archivedInsurerId[0]` (es un id, no PHI; `ActionResult` no tiene otro canal) para que la UI llame
 * `restoreArchived({ kind: "insurer", id })` sin buscarla.
 */
function archivedTwinResult(insurerId: string): { ok: false; error: string; fieldErrors: Record<string, string[]> } {
  return {
    ok: false,
    error: `${ARCHIVE_COPY.insurerExistsArchived}.`,
    fieldErrors: { name: [`${ARCHIVE_COPY.insurerExistsArchived}.`], archivedInsurerId: [insurerId] },
  };
}

/**
 * Archiva la obra social (C-ARC1): `archiveStamp` + `active=false` + CAS (`archivedAt IS NULL`, nunca «Particular») +
 * audit `insurer.archive { count }` (pacientes con esa cobertura, un conteo) en la MISMA tx. Gate `requireTenantAdmin`
 * (C-ARC2). Sin `withSupportWritable`: soporte no restaura (ARC-K-H7), así que tampoco archiva por acá (ARC-SVC-H1).
 */
export async function archiveInsurer(id: string): Promise<ActionResult<ArchiveDone>> {
  return withReadOnlyResult(() => archiveInsurerImpl(id));
}

async function archiveInsurerImpl(id: string): Promise<ActionResult<ArchiveDone>> {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return { ok: false, error: "Datos inválidos" };
  let actor: Awaited<ReturnType<typeof requireTenantAdmin>>;
  try {
    actor = await requireTenantAdmin(ADMIN_MSG);
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
  let out: { kind: "ok"; archivedAt: Date } | { kind: "error"; error: string };
  try {
    out = await runWithRls(actor.tenantId, async (tx) => {
      const owned = await tx.insurer.findFirst({
        where: { id, tenantId: actor.tenantId },
        select: { isParticular: true, archivedAt: true, _count: { select: { coverages: true } } },
      });
      if (!owned) return { kind: "error" as const, error: "Obra social no encontrada." };
      // "Particular" es el pago de bolsillo que todo consultorio necesita (`Insurer_archived_check` tampoco la deja).
      if (owned.isParticular) return { kind: "error" as const, error: ARCHIVE_COPY.insurerParticular };
      if (owned.archivedAt) return { kind: "error" as const, error: ARCHIVE_COPY.alreadyArchived };
      const stamp = archiveStamp(actor);
      // CAS en la misma sentencia (la lectura no lockea): otro que la archivó en el medio → 0 filas, sin audit.
      const res = await tx.insurer.updateMany({
        where: { id, tenantId: actor.tenantId, archivedAt: null, isParticular: false },
        data: { ...stamp, active: false },
      });
      if (res.count !== 1) return { kind: "error" as const, error: ARCHIVE_COPY.alreadyArchived };
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "insurer",
        id,
        action: "archive",
        payload: { via: "config", count: owned._count.coverages },
      });
      return { kind: "ok" as const, archivedAt: stamp.archivedAt };
    });
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    logger.error("insurer.archive.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos archivar la obra social." };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  revalidatePath("/configuracion");
  revalidatePath("/agenda");
  revalidateTag(tags.insurers(actor.tenantId));
  return { ok: true, data: { kind: "insurer", id, archivedAt: out.archivedAt.toISOString() } };
}

/**
 * @deprecated BC4: usar `archiveInsurer`. Delega (nunca borra en duro ni «desactiva»: C-ARC6); sigue exportada hasta
 * ZF1 para las pantallas que todavía la llaman (Configuración, onboarding) y conserva su `withSupportWritable`.
 */
export async function deleteInsurer(...args: Parameters<typeof deleteInsurerImpl>): ReturnType<typeof deleteInsurerImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/insurers.ts#deleteInsurer", () => deleteInsurerImpl(...args)));
}

async function deleteInsurerImpl(id: string): Promise<ActionResult> {
  // El `ForbiddenError` era el contrato de esta action (se tiraba): se conserva.
  await requireTenantAdmin(ADMIN_MSG);
  const r = await archiveInsurerImpl(id);
  return r.ok ? { ok: true, data: undefined } : r;
}

/**
 * "Agregar del catálogo" (B1.4): crea una obra social del consultorio a partir
 * de una prestadora del catálogo global, con su nombre y `payerId`. Copago y
 * monto fijo nacen en 0: siguen siendo del Insurer (precedencia de
 * `lib/copago.ts` intacta) y la UI abre el editor para cargarlos.
 *
 * Si ya hay un Insurer VIVO con ese nombre (`Insurer_tenantId_name_live_key`, parcial desde M35) no se
 * pisa nada: devuelve `status: "exists"` y la UI ofrece vincularlo. Si solo hay uno archivado, «Ya existe en
 * Archivados: restaurala» (C-ARC5, BC4).
 */
export async function addInsurerFromCatalog(...args: Parameters<typeof addInsurerFromCatalogImpl>): ReturnType<typeof addInsurerFromCatalogImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/insurers.ts#addInsurerFromCatalog", () => addInsurerFromCatalogImpl(...args)));
}

async function addInsurerFromCatalogImpl(
  rawPayerId: string
): Promise<ActionResult<AddFromCatalogResult>> {
  const payerId = CatalogId.safeParse(rawPayerId);
  if (!payerId.success) return { ok: false, error: "Prestadora inválida." };
  const actor = await requireTenantAdmin(ADMIN_MSG);
  try {
    const r = await runWithRls(actor.tenantId, async (tx) => {
      // La FK payerId saltea RLS: prestadora existente y no archivada, acá.
      const payer = await findActivePayer(tx, payerId.data);
      if (!payer) return null;
      // BC4 (M35): el nombre es único solo entre las VIVAS. «Ya existe» = una viva (se ofrece vincularla); si solo hay
      // una archivada, se ofrece restaurarla (C-ARC5) en vez de crear una segunda con el mismo nombre.
      const existing = await tx.insurer.findFirst({
        where: { tenantId: actor.tenantId, name: payer.name, archivedAt: null },
        select: { id: true, payerId: true },
      });
      if (existing) {
        return { status: "exists" as const, insurerId: existing.id, linkedPayerId: existing.payerId };
      }
      const archivedTwin = await findArchivedTwinInTx(tx, actor.tenantId, payer.name);
      if (archivedTwin) throw new ArchivedTwin(archivedTwin);
      const row = await tx.insurer.create({
        data: { tenantId: actor.tenantId, name: payer.name, payerId: payer.id },
        select: { id: true, name: true },
      });
      // B2.3 (decisión 7): nace activa → la aceptan todos los profesionales
      // aceptados, en la misma tx (igual que createInsurer).
      await enableInsurerForPractitioners(tx, { tenantId: actor.tenantId, insurerId: row.id });
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "insurer.create",
        entity: "Insurer",
        entityId: row.id,
        payload: { name: row.name, payerId: payer.id, from: "catalog" },
      });
      return { status: "created" as const, insurerId: row.id, name: row.name };
    });
    if (!r) return { ok: false, error: "Prestadora no encontrada en el catálogo." };
    if (r.status === "exists") return { ok: true, data: r };
    revalidatePath("/configuracion");
    revalidateTag(tags.insurers(actor.tenantId));
    return { ok: true, data: { status: "created", insurerId: r.insurerId } };
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof ArchivedTwin) return archivedTwinResult(e.insurerId);
    // Carrera con otro alta del mismo nombre entre el findFirst y el create.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe una obra social con ese nombre." };
    }
    logger.error("insurer.addFromCatalog.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos agregar la obra social." };
  }
}

/**
 * Vincula (`payerId` = id) o desvincula (`null`) una obra social del
 * consultorio con una prestadora del catálogo. No toca nombre ni montos.
 * Varias OS del consultorio pueden apuntar a la misma prestadora (p. ej.
 * "OSDE 210" y "OSDE 310" con copagos distintos: el precio por plan es D).
 */
export async function linkInsurerToPayer(...args: Parameters<typeof linkInsurerToPayerImpl>): ReturnType<typeof linkInsurerToPayerImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/insurers.ts#linkInsurerToPayer", () => linkInsurerToPayerImpl(...args)));
}

async function linkInsurerToPayerImpl(
  insurerId: string,
  rawPayerId: string | null
): Promise<ActionResult> {
  const parsed = InsurerPayerLink.safeParse(rawPayerId);
  if (!parsed.success) return { ok: false, error: "Prestadora inválida." };
  const payerId = parsed.data;
  const actor = await requireTenantAdmin(ADMIN_MSG);
  const r = await runWithRls(actor.tenantId, async (tx) => {
    const owned = await tx.insurer.findFirst({
      where: { id: insurerId, tenantId: actor.tenantId },
      select: { id: true, payerId: true, isParticular: true, archivedAt: true },
    });
    if (!owned) return { ok: false as const, error: "Obra social no encontrada." };
    if (owned.archivedAt) return { ok: false as const, error: ARCHIVED_EDIT_MSG };
    // "Particular" es el pago de bolsillo: no es ninguna prestadora.
    if (owned.isParticular && payerId) {
      return { ok: false as const, error: "«Particular» no se vincula a una prestadora." };
    }
    if (payerId && !(await findActivePayer(tx, payerId))) {
      return { ok: false as const, error: "Prestadora no encontrada en el catálogo." };
    }
    await tx.insurer.update({ where: { id: owned.id }, data: { payerId } });
    if (owned.payerId !== payerId) {
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: payerId ? "insurer.linkPayer" : "insurer.unlinkPayer",
        entity: "Insurer",
        entityId: insurerId,
        payload: { before: { payerId: owned.payerId }, after: { payerId } },
      });
    }
    return { ok: true as const };
  });
  if (!r.ok) return r;
  revalidatePath("/configuracion");
  revalidateTag(tags.insurers(actor.tenantId));
  return { ok: true, data: undefined };
}

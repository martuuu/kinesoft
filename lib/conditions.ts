"use server";

/**
 * Custom condition catalog — tenant-scoped CRUD over `Condition` rows
 * with `tenantId != null` (Sprint 17).
 *
 * The schema shares the table with the global catalog; visibility is
 * decided per-row by `tenantId`. Custom conditions don't link into
 * anatomy / tag / matching-engine relations — they're a "manual
 * override" surfaced as a pickable diagnosis in the Diagnóstico door
 * (editor de planes, S23).
 *
 * Auth model:
 *   - Everything goes into the same consultorio pool (Sprint 17 brief: "TODO lo que crea se va a una sola base de
 *     datos para el Consultorio").
 *   - T3 (C-AS1, plan §23.2): crear / editar / borrar exige `tenant.sensitive` (Titular, o Administrador/a o
 *     Profesional con «Configuración»). Antes no había gate (solo el módulo): CUALQUIER miembro, Secretaria y
 *     Facturación incluidas, editaba el catálogo de diagnósticos que usan los planes. El único llamador es la pestaña
 *     «Diagnósticos» de Configuración; el editor de planes solo los lee. La lista sigue abierta (lectura compartida).
 *   - Global rows (tenantId == null) are read-only from the app.
 *   - EV0 (C-EV4): todo esto es del módulo `diagnostico` (un consultorio
 *     General no lo tiene). Las escrituras tiran `ForbiddenError` vía
 *     `requireModule`; la lista compartida (`listCustomConditions`, la usa la
 *     pestaña de Configuración) devuelve `[]` sin el módulo.
 *   - BC4 (ARC-CAT, C-ARC4 (c), C-ARC6): una custom ya no se borra, se ARCHIVA (`archiveCustomCondition`), aunque esté
 *     en uso: antes el delete solo andaba sin diagnósticos (Diagnosis RESTRICT) y en uso no había forma de sacarla del
 *     selector. Archivada = fuera de la lista, de los selectores, de la búsqueda y de las facetas; los diagnósticos ya
 *     guardados la siguen nombrando (la relación es por id). Se restaura desde Archivados (`lib/archived/condition.ts`).
 */
import { revalidatePath, revalidateTag } from "next/cache";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { getActor } from "@/lib/session";
import { requireModule, requireTenantSensitive } from "@/lib/authz";
import { modulesFor } from "@/lib/tenant-modules";
import { tags as cacheTags } from "@/lib/cache-tags";
import type { ActionResult } from "@/lib/validation";
import { archiveStamp, auditArchiveInTx } from "@/lib/archive-internal";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";

export type CustomConditionRow = {
  id: string;
  slug: string;
  name: string;
  cie10: string | null;
  summary: string | null;
  severity: "MILD" | "MODERATE" | "SEVERE" | null;
  redFlags: string | null;
  mechanism: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Módulo ANTES que el permiso (un consultorio General recibe el Forbidden del módulo con cualquier actor, como
 * siempre) y después `tenant.sensitive` (T3, C-AS1). Los dos tiran `ForbiddenError`, igual que el resto de
 * Configuración.
 */
async function requireConditionsWriter() {
  await requireModule("diagnostico");
  return requireTenantSensitive();
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);
}

const ConditionInput = z.object({
  name: z.string().trim().min(2, "Nombre requerido").max(120),
  cie10: z.string().trim().max(20).optional().or(z.literal("")),
  summary: z.string().trim().max(2000).optional().or(z.literal("")),
  severity: z.enum(["MILD", "MODERATE", "SEVERE"]).optional(),
  redFlags: z.string().trim().max(2000).optional().or(z.literal("")),
  mechanism: z.string().trim().max(200).optional().or(z.literal("")),
});

/**
 * List tenant-scoped custom conditions. Excludes global catalog rows —
 * those are shown alongside in the diagnostico screen via `loadCatalog`.
 */
export async function listCustomConditions(): Promise<CustomConditionRow[]> {
  const actor = await getActor();
  // Lectura compartida: sin el módulo, vacío (no rompe la pantalla).
  if (!modulesFor(actor.entitlements).has("diagnostico")) return [];
  const rows = await runWithRls(actor.tenantId, (tx) => tx.condition.findMany({
    // BC4: las archivadas viven en Archivados, no en la lista de Configuración.
    where: { tenantId: actor.tenantId, archivedAt: null },
    orderBy: { name: "asc" },
    select: {
      id: true,
      slug: true,
      name: true,
      cie10: true,
      summary: true,
      severity: true,
      redFlags: true,
      mechanism: true,
      createdById: true,
      createdAt: true,
      updatedAt: true,
    },
  }));
  return rows;
}

// EV1-E1 (readonly-residual-actions): el cuerpo va en `createCustomConditionImpl`; el wrapper convierte el ReadOnlyModeError
// (modo lectura / soporte) en `{ ok:false, error }` para que en prod Next no redacte el mensaje
// (lib/read-only-result.ts, mismo patrón que BO3-F).
export async function createCustomCondition(...args: Parameters<typeof createCustomConditionImpl>): ReturnType<typeof createCustomConditionImpl> {
  return withReadOnlyResult(() => createCustomConditionImpl(...args));
}

async function createCustomConditionImpl(
  raw: z.input<typeof ConditionInput>
): Promise<ActionResult<{ id: string; slug: string }>> {
  // Módulo antes que la validación: un consultorio sin `diagnostico` recibe
  // Forbidden con cualquier input.
  const actor = await requireConditionsWriter();
  const parsed = ConditionInput.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const data = parsed.data;
  // Slug uniqueness: append a short suffix derived from createdAt-ish
  // if there's a collision within the tenant. Slug stays globally
  // unique (Prisma constraint) by prefixing with the tenant id.
  const base = slugify(data.name) || "diagnostico";
  const slug = `t-${actor.tenantId.slice(-6)}-${base}-${Date.now().toString(36).slice(-4)}`;
  try {
    const row = await runWithRls(actor.tenantId, (tx) => tx.condition.create({
      data: {
        slug,
        name: data.name,
        cie10: data.cie10 || null,
        summary: data.summary || null,
        severity: data.severity ?? null,
        redFlags: data.redFlags || null,
        mechanism: data.mechanism || null,
        tenantId: actor.tenantId,
        createdById: actor.userId,
      },
      select: { id: true, slug: true },
    }));
    revalidatePath("/configuracion");
    revalidatePath("/diagnostico");
    revalidateTag(cacheTags.catalog());
    return { ok: true, data: row };
  } catch (e) {
    // EV1-E1: este catch tapaba el ReadOnlyModeError con el copy genérico; el del modo lectura/soporte va primero.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe un diagnóstico con un slug similar. Cambiale el nombre." };
    }
    return { ok: false, error: "No pudimos crear el diagnóstico." };
  }
}

// EV1-E1 (readonly-residual-actions): el cuerpo va en `updateCustomConditionImpl`; el wrapper convierte el ReadOnlyModeError
// (modo lectura / soporte) en `{ ok:false, error }` para que en prod Next no redacte el mensaje
// (lib/read-only-result.ts, mismo patrón que BO3-F).
export async function updateCustomCondition(...args: Parameters<typeof updateCustomConditionImpl>): ReturnType<typeof updateCustomConditionImpl> {
  return withReadOnlyResult(() => updateCustomConditionImpl(...args));
}

async function updateCustomConditionImpl(
  id: string,
  raw: Partial<z.input<typeof ConditionInput>>
): Promise<ActionResult> {
  const actor = await requireConditionsWriter();
  // BC4: una archivada no se edita (se restaura primero); para el que edita es «no encontrada».
  const owned = await runWithRls(actor.tenantId, (tx) => tx.condition.findFirst({
    where: { id, tenantId: actor.tenantId, archivedAt: null },
    select: { id: true },
  }));
  if (!owned) {
    return {
      ok: false,
      error: "Diagnóstico no encontrado o pertenece al catálogo global (no editable).",
    };
  }
  const parsed = ConditionInput.partial().safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const data = parsed.data;
  await runWithRls(actor.tenantId, (tx) => tx.condition.update({
    where: { id },
    data: {
      ...data,
      cie10: data.cie10 === "" ? null : data.cie10,
      summary: data.summary === "" ? null : data.summary,
      redFlags: data.redFlags === "" ? null : data.redFlags,
      mechanism: data.mechanism === "" ? null : data.mechanism,
    },
  }));
  revalidatePath("/configuracion");
  revalidatePath("/diagnostico");
  revalidateTag(cacheTags.catalog());
  return { ok: true, data: undefined };
}

const ConditionId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/**
 * BC4 (ARC-CAT, C-ARC1, C-ARC7): archiva una custom de ESTE consultorio, esté o no en uso. `requireConditionsWriter`
 * tira `ForbiddenError` (como el resto de las escrituras de este archivo). Un solo UPDATE con CAS sobre `archivedAt IS
 * NULL` + `archiveStamp` y el audit `condition.archive` (solo ids) en la misma tx.
 *
 * W0-REV-2: bajo `kinesoft_app` una Condition GLOBAL (tenantId NULL) la oculta la policy y el UPDATE afecta 0 filas SIN
 * error; con el owner, el `tenantId` del WHERE hace lo mismo. Por eso `count = 0` se re-lee y nunca se toma por éxito:
 * global, ajena o inexistente = «no encontrado»; ya archivada = «ya estaba».
 */
export async function archiveCustomCondition(id: string): Promise<ActionResult<ArchiveDone>> {
  return withReadOnlyResult(() => archiveCustomConditionImpl(id));
}

async function archiveCustomConditionImpl(id: string): Promise<ActionResult<ArchiveDone>> {
  const actor = await requireConditionsWriter();
  if (!ConditionId.safeParse(id).success) return { ok: false, error: ARCHIVE_COPY.invalid };
  const stamp = archiveStamp(actor);
  const out = await runWithRls(actor.tenantId, async (tx): Promise<ActionResult<ArchiveDone>> => {
    const res = await tx.condition.updateMany({
      where: { id, tenantId: actor.tenantId, archivedAt: null },
      data: stamp,
    });
    if (res.count !== 1) {
      const cur = await tx.condition.findFirst({ where: { id, tenantId: actor.tenantId }, select: { archivedAt: true } });
      return {
        ok: false,
        error: cur ? ARCHIVE_COPY.alreadyArchived : "Diagnóstico no encontrado o pertenece al catálogo global.",
      };
    }
    await auditArchiveInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      kind: "condition",
      id,
      action: "archive",
      payload: { via: "config" },
    });
    return { ok: true, data: { kind: "condition", id, archivedAt: stamp.archivedAt.toISOString() } };
  });
  if (out.ok) revalidateConditions();
  return out;
}

function revalidateConditions() {
  revalidatePath("/configuracion");
  revalidatePath("/diagnostico");
  revalidateTag(cacheTags.catalog());
}

/**
 * @deprecated BC4 (C-ARC6): delega en `archiveCustomCondition` (nunca borra; antes era un DELETE que solo andaba sin
 * diagnósticos). El export se va en ZF1 (`[ARC-G5]`).
 */
export async function deleteCustomCondition(id: string): Promise<ActionResult<ArchiveDone>> {
  return archiveCustomCondition(id);
}

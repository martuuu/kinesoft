/**
 * [ARC-CAT1..8] · BC4 «Archivados», catálogo propio: diagnósticos propios (`Condition` y `TenantDiagnosis`), plantillas de
 * plan y ejercicios propios (C-ARC1, C-ARC2, C-ARC4 (c), C-ARC5, C-ARC7). Suite escrita en W1 por ARC-T para que la
 * implemente ARC-CAT en W2 (`lib/conditions.ts`, `lib/diagnoses*.ts`, `lib/plan-templates.ts`, `lib/exercises.ts`,
 * `lib/configuracion-page-loader.ts`, `lib/archived/{condition,tenant-diagnosis,plan-template,own-exercise}.ts`) sobre el
 * núcleo de ARC-K (`lib/archive.ts`).
 *
 * NACEN `it.fails`: hoy `archiveCustomCondition` y `restoreOwnExercise` no existen, `deleteCustomCondition` y
 * `deletePlanTemplate` borran en duro, nadie estampa `archivedByUserId` y las áreas de Archivados son esqueletos de W1
 * («pendiente»). El integrador de W2 los da vuelta; nunca se borran.
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-CAT / ARC-K»):
 *   - `archiveCustomCondition(id: string): Promise<ActionResult<ArchiveDone>>` en `lib/conditions.ts`
 *     (`requireConditionsWriter`; se archiva AUNQUE tenga diagnósticos; `deleteCustomCondition` delega hasta ZF1);
 *   - `restoreOwnExercise(input: { id: string }): Promise<ActionResult<{ id: string }>>` en `lib/exercises.ts` (el gate
 *     de `archiveOwnExercise`);
 *   - `archiveTenantDiagnosis`, `setPlanTemplateArchived` y `archiveOwnExercise` (ya existen) suman `archivedByUserId`;
 *   - restaurar por `restoreArchived({ kind: "condition" | "tenantDiagnosis" | "planTemplate" | "ownExercise", id })`;
 *   - audit `condition.archive` / `.restore` (y los de cada tipo) solo con ids: nunca el nombre del diagnóstico.
 *
 *   [ARC-CAT1] Condition propia EN USO se archiva: la fila y el diagnóstico quedan; la lista de Configuración no la trae.
 *   [ARC-CAT2] Condition: restaurar (`requireConditionsWriter`); la Secretaria no restaura; restaurar limpia los dos campos.
 *   [ARC-CAT3] `deleteCustomCondition` (deprecado) archiva aunque no tenga diagnósticos: nunca borra.
 *   [ARC-CAT4] TenantDiagnosis: archivar estampa `archivedByUserId`; restaurar sin choque vuelve a la lista.
 *   [ARC-CAT5] TenantDiagnosis: restaurar con un vivo del mismo título → «Ya hay un diagnóstico propio activo con ese nombre.».
 *   [ARC-CAT6] Plantilla: «Eliminar» archiva (sin delete); archivar estampa quién; restaurar limpia los dos campos.
 *   [ARC-CAT7] Ejercicio propio: archivar estampa quién; `restoreOwnExercise` lo devuelve (y por Archivados también).
 *   [ARC-CAT8] Audit de archivar/restaurar una Condition: solo ids (sin el nombre del diagnóstico).
 *   [ARC-CAT9] (sumado por ARC-CAT en W2, C-ARC4 (c)) alta de plantilla con un servicio archivado → `serviceArchived`;
 *              editar una plantilla que YA lo tenía sigue andando (D-ARC-7: lo existente lo sigue usando).
 *
 * Actions reales contra Postgres en los 3 roles. Solo se mockean la sesión y `next/cache` (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { deleteCustomCondition, listCustomConditions } from "@/lib/conditions";
import { archiveTenantDiagnosis } from "@/lib/diagnoses";
import { createPlanTemplate, deletePlanTemplate, setPlanTemplateArchived, updatePlanTemplate } from "@/lib/plan-templates";
import { archiveOwnExercise } from "@/lib/exercises";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import type { ActionResult } from "@/lib/validation";
import { asUser } from "@/tests/helpers/actor";
import {
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const TENANT_DIAGNOSIS_CLASH = "Ya hay un diagnóstico propio activo con ese nombre."; // C-ARC5, literal

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchiveCustomCondition = (id: string) => Promise<ActionResult<ArchiveDone>>;
type RestoreOwnExercise = (input: { id: string }) => Promise<ActionResult<{ id: string }>>;

async function need<F>(spec: string, name: string): Promise<F> {
  let mod: Record<string, unknown>;
  try {
    mod = (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
  const f = mod[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const archiveCustomCondition: ArchiveCustomCondition = async (id) =>
  (await need<ArchiveCustomCondition>("@/lib/conditions", "archiveCustomCondition"))(id);
const restoreOwnExercise: RestoreOwnExercise = async (i) => (await need<RestoreOwnExercise>("@/lib/exercises", "restoreOwnExercise"))(i);

describe.skipIf(!RUN)("[ARC-CAT] catálogo propio archivado: diagnósticos, plantillas y ejercicios", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let kine: { userId: string; practitionerId: string };
  let secretary: { userId: string };

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    kine = await addPractitioner(db, T, "PRACTITIONER");
    secretary = await addStaff(db, T, "ASSISTANT");
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  async function condition(o: { inUse?: boolean; archived?: boolean } = {}) {
    const name = `ARCCAT-SENTINEL ${uniqueSuffix()}`;
    const c = await db.condition.create({
      data: {
        tenantId: T.tenantId,
        slug: `arccat-${uniqueSuffix()}`,
        name,
        createdById: T.userId,
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: T.userId } : {}),
      },
      select: { id: true },
    });
    let diagnosisId: string | null = null;
    if (o.inUse) {
      const cc = await db.clinicalCase.create({
        data: { tenantId: T.tenantId, authorId: T.practitionerId, selectedZones: [], refinements: {} },
        select: { id: true },
      });
      diagnosisId = (await db.diagnosis.create({ data: { caseId: cc.id, conditionId: c.id, matchScore: 0.9, rank: 1 }, select: { id: true } })).id;
    }
    return { id: c.id, name, diagnosisId };
  }
  async function tenantDiagnosis(title: string, o: { archived?: boolean; by?: string } = {}) {
    const d = await db.tenantDiagnosis.create({
      data: {
        tenantId: T.tenantId,
        title,
        searchText: title.toLowerCase(),
        createdByUserId: o.by ?? kine.userId,
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: o.by ?? kine.userId } : {}),
      },
      select: { id: true },
    });
    return d.id;
  }
  async function template(o: { archived?: boolean } = {}) {
    const t = await db.planTemplate.create({
      data: {
        tenantId: T.tenantId,
        authorId: kine.practitionerId,
        name: `Plantilla ${uniqueSuffix()}`,
        exerciseIds: [],
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: kine.userId } : {}),
      },
      select: { id: true },
    });
    return t.id;
  }
  async function ownExercise(o: { archived?: boolean } = {}) {
    const e = await db.exercise.create({
      data: {
        slug: `arccat-ex-${uniqueSuffix()}`,
        name: "Ejercicio propio",
        tenantId: T.tenantId,
        createdById: kine.userId,
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: kine.userId } : {}),
      },
      select: { id: true },
    });
    return e.id;
  }
  const condRow = (id: string) => db.condition.findUniqueOrThrow({ where: { id } });

  // ── Condition ───────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-CAT1] una Condition propia EN USO se archiva: la fila y el diagnóstico quedan; Configuración no la lista", async () => {
    const c = await condition({ inUse: true });
    asUser(T.userId);
    const r = await archiveCustomCondition(c.id);
    expect(r).toMatchObject({ ok: true, data: { kind: "condition", id: c.id } });
    const row = await condRow(c.id);
    expect(row.archivedAt).toBeInstanceOf(Date);
    expect(row.archivedByUserId).toBe(T.userId);
    // El diagnóstico del caso sigue apuntando a ella (no desaparece de la historia).
    expect(await db.diagnosis.findUniqueOrThrow({ where: { id: c.diagnosisId! } })).toMatchObject({ conditionId: c.id });
    expect((await listCustomConditions()).map((x) => x.id)).not.toContain(c.id);
  });

  it("[ARC-CAT2] restaurar una Condition: la Secretaria no; el Titular sí y limpia los dos campos", async () => {
    const c = await condition({ archived: true });
    asUser(secretary.userId);
    expect((await restoreArchived({ kind: "condition", id: c.id })).ok).toBe(false);
    expect((await condRow(c.id)).archivedAt).toBeInstanceOf(Date);
    asUser(T.userId);
    expect((await restoreArchived({ kind: "condition", id: c.id })).ok).toBe(true);
    expect(await condRow(c.id)).toMatchObject({ archivedAt: null, archivedByUserId: null });
    expect((await listCustomConditions()).map((x) => x.id)).toContain(c.id);
  });

  it("[ARC-CAT3] `deleteCustomCondition` (deprecado) archiva aunque no tenga diagnósticos: nunca borra", async () => {
    const c = await condition();
    asUser(T.userId);
    expect((await deleteCustomCondition(c.id)).ok).toBe(true);
    expect(await db.condition.count({ where: { id: c.id } })).toBe(1);
    expect((await condRow(c.id)).archivedAt).toBeInstanceOf(Date);
  });

  // ── TenantDiagnosis ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-CAT4] TenantDiagnosis: archivar estampa quién; restaurar sin choque lo devuelve", async () => {
    const id = await tenantDiagnosis(`Propio ${uniqueSuffix()}`);
    asUser(kine.userId);
    expect((await archiveTenantDiagnosis({ id })).ok).toBe(true);
    const row = await db.tenantDiagnosis.findUniqueOrThrow({ where: { id } });
    expect(row.archivedAt).toBeInstanceOf(Date);
    expect(row.archivedByUserId).toBe(kine.userId);
    expect((await restoreArchived({ kind: "tenantDiagnosis", id })).ok).toBe(true);
    expect(await db.tenantDiagnosis.findUniqueOrThrow({ where: { id } })).toMatchObject({ archivedAt: null, archivedByUserId: null });
  });

  it("[ARC-CAT5] TenantDiagnosis: restaurar con un vivo del mismo título → copy de C-ARC5, nunca 500", async () => {
    const title = `Duplicado ${uniqueSuffix()}`;
    const archived = await tenantDiagnosis(title, { archived: true });
    await tenantDiagnosis(title);
    asUser(kine.userId);
    expect(ARCHIVE_COPY.conflictTenantDiagnosis).toBe(TENANT_DIAGNOSIS_CLASH);
    expect(await restoreArchived({ kind: "tenantDiagnosis", id: archived })).toEqual({ ok: false, error: TENANT_DIAGNOSIS_CLASH });
    expect((await db.tenantDiagnosis.findUniqueOrThrow({ where: { id: archived } })).archivedAt).toBeInstanceOf(Date);
  });

  // ── Plantillas ──────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-CAT6] plantilla: «Eliminar» archiva (sin delete); archivar estampa quién; restaurar limpia los dos campos", async () => {
    const viaDelete = await template();
    asUser(kine.userId);
    expect((await deletePlanTemplate(viaDelete)).ok).toBe(true);
    const d = await db.planTemplate.findUnique({ where: { id: viaDelete } });
    expect(d).not.toBeNull();
    expect(d!.archivedAt).toBeInstanceOf(Date);
    expect(d!.archivedByUserId).toBe(kine.userId);

    const t = await template();
    expect((await setPlanTemplateArchived(t, true)).ok).toBe(true);
    expect((await db.planTemplate.findUniqueOrThrow({ where: { id: t } })).archivedByUserId).toBe(kine.userId);
    expect((await restoreArchived({ kind: "planTemplate", id: t })).ok).toBe(true);
    expect(await db.planTemplate.findUniqueOrThrow({ where: { id: t } })).toMatchObject({ archivedAt: null, archivedByUserId: null });
  });

  // ── Ejercicios propios ──────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-CAT7] ejercicio propio: archivar estampa quién; `restoreOwnExercise` y Archivados lo devuelven", async () => {
    const ex = await ownExercise();
    asUser(kine.userId);
    expect((await archiveOwnExercise({ id: ex })).ok).toBe(true);
    expect((await db.exercise.findUniqueOrThrow({ where: { id: ex } })).archivedByUserId).toBe(kine.userId);
    expect(await restoreOwnExercise({ id: ex })).toEqual({ ok: true, data: { id: ex } });
    expect(await db.exercise.findUniqueOrThrow({ where: { id: ex } })).toMatchObject({ archivedAt: null, archivedByUserId: null });

    const ex2 = await ownExercise({ archived: true });
    expect((await restoreArchived({ kind: "ownExercise", id: ex2 })).ok).toBe(true);
    expect((await db.exercise.findUniqueOrThrow({ where: { id: ex2 } })).archivedAt).toBeNull();
  });

  // ── Audit ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-CAT8] archivar y restaurar una Condition se audita solo con ids (sin el nombre del diagnóstico)", async () => {
    const c = await condition();
    asUser(T.userId);
    expect((await archiveCustomCondition(c.id)).ok).toBe(true);
    expect((await restoreArchived({ kind: "condition", id: c.id })).ok).toBe(true);
    const audits = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: c.id } });
    expect(audits.map((a) => a.action).sort()).toEqual(["condition.archive", "condition.restore"]);
    for (const a of audits) expect(JSON.stringify(a.payload ?? {})).not.toContain(c.name);
  });

  // ── Alta con servicio archivado (C-ARC4 (c)) ───────────────────────────────────────────────────────────────────

  it("[ARC-CAT9] alta de plantilla con un servicio archivado → serviceArchived; editar una que ya lo tenía sigue andando", async () => {
    asUser(T.userId);
    const made = await createPlanTemplate({ name: `Con servicio ${uniqueSuffix()}`, serviceId: T.serviceId, totalSessions: 4, exerciseIds: [] });
    expect(made.ok).toBe(true);
    const tplId = made.ok ? made.data.id : "";
    await db.service.update({ where: { id: T.serviceId }, data: { archivedAt: new Date(), archivedByUserId: T.userId } });
    try {
      expect(
        await createPlanTemplate({ name: `Nueva ${uniqueSuffix()}`, serviceId: T.serviceId, totalSessions: 4, exerciseIds: [] })
      ).toMatchObject({ ok: false, error: ARCHIVE_COPY.serviceArchived });
      expect((await updatePlanTemplate({ id: tplId, name: `Renombrada ${uniqueSuffix()}`, serviceId: T.serviceId })).ok).toBe(true);
    } finally {
      await db.service.update({ where: { id: T.serviceId }, data: { archivedAt: null, archivedByUserId: null } });
    }
  });
});

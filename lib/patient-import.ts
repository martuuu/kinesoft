"use server";

/**
 * BC1 · IMP-UP: «Importar pacientes», subida y vista previa (C-IMP2, C-IMP4; §B.1-B.6 de `wip-20/bc-design-imp.md`).
 * Confirmar es de IMP-COMMIT (`lib/patient-import-commit.ts`) y deshacer/reporte de IMP-UNDO.
 *
 * C-IMP2 (literal): «Importan solo `tenant.sensitive` (Titular y co-titular). Chequeo con
 * `memberCapabilitiesForActor(actor).has("tenant.sensitive")` y `!actor.support`, en TODA action, página y ruta de
 * importación (incluye ver la vista previa).» Por eso las LECTURAS de este archivo pasan por el mismo `importGate` que
 * las escrituras: la vista previa es PHI de miles de personas en bloque. `memberCapabilitiesForActor` y no
 * `capabilitiesForActor`: ahí el soporte trae `SUPPORT_CAPS` (con `tenant.sensitive`); acá vale como la Secretaria. El
 * soporte se corta ANTES con su propio copy, y `writableError` deja afuera al consultorio en solo lectura.
 *
 * Cada action: `getActor()` → gate → rate limit (tenant+usuario: subida 6/h, decisiones 120/min, §B.11) → zod →
 * `runWithRls` con `where: { tenantId }` a mano (en prod la conexión es BYPASSRLS). Las de un lote existente toman el
 * lote `FOR UPDATE` y exigen `expectedVersion` (dos pestañas: la segunda recibe «Alguien más cambió…»).
 *
 * Un lote abierto por consultorio: lo garantiza el único PARCIAL `PatientImportBatch_open_key` de M30; acá se mira
 * antes (copy claro) y un P2002 de la carrera vuelve con el mismo copy.
 *
 * Logs y audit: solo ids y conteos (nunca nombre, DNI ni contacto). El nombre del archivo tampoco (puede ser «Pérez.csv»).
 *
 * CF6d (QF-ACT, §37.9 Anexo D): la nota de cada fila (`setImportRowNote`, C-QF-IMP3), la pestaña «Ya importados» y la
 * lista de «Errores y advertencias» sin los avisos que son solo PREV_IMPORTED (C-QF-IMP2), lo que promete la barra de
 * confirmar (`summary.ready`, C-QF-IMP8) y el booleano «la ficha ya tiene nota del consultorio» (C-QF-NOTE8: el texto de
 * `Patient.officeNote` nunca sale por el import; tampoco el de `PatientImportRow.note` a un log ni a un audit).
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getActor, writableError, type Actor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { canImportPatients } from "@/lib/patient-import/access";
import { runWithRls } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { toARDateKey } from "@/lib/datetime-ar";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { IMPORT_ERROR_COPY, IMPORT_ROW_NOTE_COPY, IMPORT_TABS, type ImportTabKey } from "@/lib/patient-import/copy";
import { normalizeOfficeNote, OFFICE_NOTE_COPY, OFFICE_NOTE_RAW_MAX } from "@/lib/patient-office-note-logic";
import { readyCountsFrom, type ImportReadyCounts } from "@/lib/patient-import/ready-counts";
import { validateMapping } from "@/lib/patient-import/columns";
import { validateInsurerDecisionsInTx } from "@/lib/patient-import/payer-match-internal";
import {
  IMPORT_DECISIONS,
  IMPORT_FIELDS,
  IMPORT_LIMITS,
  PREV_IMPORTED_WARNING,
  type FillField,
  type ImportConflict,
  type ImportDecision,
  type ImportRowKind,
  type ImportRowStatus,
  type InsurerMap,
  type NormalizedRow,
} from "@/lib/patient-import/types";
import {
  DRAFT_PURGE_MS,
  STAGE_TX_OPTS,
  countUndecidedInTx,
  fromStoredSource,
  lockBatchInTx,
  readImportFile,
  readStoredCounts,
  readStoredInsurerMap,
  readStoredMapping,
  sha256Hex,
  stageImportRowsInTx,
  suggestedMapping,
  type LockedBatch,
  type StoredBatchCounts,
  type StoredRowData,
  type StoredSource,
} from "@/lib/patient-import-stage-internal";
import {
  ACCEPT_SUGGESTIONS,
  IMPORT_ALLOWED_DECISIONS,
  IMPORT_DECISIONS_MAX,
  IMPORT_PAGE_SIZE,
  isUnitWideDecision,
  type CreatePatientImportResult,
  type ImportBatchSummary,
  type ImportDecisionsInput,
  type ImportDecisionsResult,
  type ImportVersionResult,
  type ImportPreviewMatch,
  type ImportPreviewPage,
  type ImportPreviewRow,
  type ImportPreviewUnit,
} from "@/lib/patient-import-types";
import type { ActionResult } from "@/lib/validation";

// ── Gate y límites ──────────────────────────────────────────────────────────

const NOT_FOUND = "No encontramos esta importación. Puede que se haya descartado.";
const BAD_INPUT = "Datos inválidos.";
const ROW_GONE = "Alguna fila ya no está en la importación. Recargá la página.";
const DECISION_NOT_ALLOWED = "Esa decisión no corresponde a esa fila. Recargá la página.";

type Gate = { ok: true; actor: Actor } | { ok: false; error: string };

/** C-IMP2 en TODA action y lectura: soporte (copy propio) → `tenant.sensitive` → solo lectura. */
async function importGate(): Promise<Gate> {
  const actor = await getActor();
  if (actor.support) return { ok: false, error: IMPORT_ERROR_COPY.support };
  // IMP-UP-1 (INT-W3): `tenant.sensitive` + `account.export` = Titular o co-titular (`lib/patient-import/access.ts`).
  if (!canImportPatients(await memberCapabilitiesForActor(actor))) {
    return { ok: false, error: IMPORT_ERROR_COPY.forbidden };
  }
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  return { ok: true, actor };
}

/** §B.11 (tenant+usuario). La subida cuenta cada intento (también los rechazados por el archivo): es el costo caro. */
const LIMITS = {
  upload: { limit: 6, windowMs: 60 * 60 * 1000 },
  decide: { limit: 120, windowMs: 60 * 1000 },
} as const;

async function limited(kind: keyof typeof LIMITS, actor: Actor): Promise<string | null> {
  const r = await rateLimit(`pimport:${kind}:${actor.tenantId}:${actor.userId}`, LIMITS[kind]);
  return r.ok ? null : IMPORT_ERROR_COPY.rateLimited;
}

const BatchId = z.string().min(1).max(64);
const Version = z.number().int().min(0).max(1_000_000);
const OPEN_STATUSES = ["DRAFT", "COMMITTING", "UNDOING"];

type Checked = { ok: true; batch: LockedBatch; counts: StoredBatchCounts } | { ok: false; error: string };

/**
 * Lote tomado, en DRAFT (o también COMMITTING si `allowCommitting`) y con la versión que vio el cliente.
 * COMMITTING solo lo admiten las decisiones (filas NEEDS_REVIEW) y la asignación: es el pedido de IMP-COMMIT (handoff
 * «contrato de staging» 4) para destrabar un tramo sin descartar todo el lote.
 */
async function lockDraft(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batchId: string,
  expectedVersion: number,
  opts: { allowCommitting?: boolean } = {},
): Promise<Checked> {
  const batch = await lockBatchInTx(tx, tenantId, batchId);
  if (!batch) return { ok: false, error: NOT_FOUND };
  const open = batch.status === "DRAFT" || (opts.allowCommitting === true && batch.status === "COMMITTING");
  if (!open) return { ok: false, error: IMPORT_ERROR_COPY.closed };
  if (batch.version !== expectedVersion) return { ok: false, error: IMPORT_ERROR_COPY.stale };
  return { ok: true, batch, counts: readStoredCounts(batch.counts) };
}

const isOpenBatchRace = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

// ── Subida ──────────────────────────────────────────────────────────────────

/**
 * Sube el archivo (campo `file` del FormData), lo lee, clasifica y deja el lote en DRAFT con su staging. Nada se
 * escribe en `Patient`. Un error de archivo (tope, vacío, ilegible) o un lote abierto → nada escrito.
 */
export async function createPatientImport(formData: FormData): Promise<ActionResult<CreatePatientImportResult>> {
  return withReadOnlyResult(() => createPatientImportImpl(formData));
}

async function createPatientImportImpl(formData: FormData): Promise<ActionResult<CreatePatientImportResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("upload", actor);
  if (rl) return { ok: false, error: rl };

  const file = formData instanceof FormData ? formData.get("file") : null;
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: IMPORT_ERROR_COPY.emptyFile };
  // Antes de leer los bytes: el body de la action ya los trae, pero no los copiamos a un Uint8Array si sobran.
  if (file.size > IMPORT_LIMITS.maxBytes) return { ok: false, error: IMPORT_ERROR_COPY.fileTooBig };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const read = await readImportFile(bytes);
  if (!read.ok) return { ok: false, error: read.error };

  const { source, mapping } = suggestedMapping(read.sheet.header);
  const fileSha256 = sha256Hex(bytes);
  const batchId = randomUUID();
  const now = new Date();
  const today = toARDateKey(now);
  const fileName = (file.name || "").trim().slice(-200) || null;

  let res: { counts: StoredBatchCounts; ms: number } | { open: true };
  try {
    res = await runWithRls(
      actor.tenantId,
      async (tx) => {
        const open = await tx.patientImportBatch.findFirst({
          where: { tenantId: actor.tenantId, status: { in: OPEN_STATUSES } },
          select: { id: true },
        });
        if (open) return { open: true as const };
        // El lote primero: reclama el único parcial (otra subida concurrente espera acá y después da P2002).
        await tx.patientImportBatch.create({
          data: {
            id: batchId,
            tenantId: actor.tenantId,
            source,
            fileKind: read.kind,
            fileName,
            fileSha256,
            rowCount: read.sheet.rows.length,
            mapping: mapping as unknown as Prisma.InputJsonValue,
            createdById: actor.userId,
            purgeAfter: new Date(now.getTime() + DRAFT_PURGE_MS),
          },
        });
        const staged = await stageImportRowsInTx(tx, {
          tenantId: actor.tenantId,
          batchId,
          source,
          mapping,
          rawRows: read.sheet.rows,
          today,
          previousInsurerMap: null,
          replace: false,
        });
        // ZA-7 (cierre de BC1): todo update del lote lleva el tenant en el where (AGENTS §4), aunque la misma tx ya lo
        // haya leído con `(id, tenantId)`: en prod la conexión es BYPASSRLS y un refactor que mueva esa lectura volvería
        // esto un write cruzado. Guard `[ZA-7]` en tests/unit/imp-zf1.test.ts.
        await tx.patientImportBatch.update({
          where: { id: batchId, tenantId: actor.tenantId },
          data: {
            counts: staged.counts as unknown as Prisma.InputJsonValue,
            insurerMap: staged.insurerMap as unknown as Prisma.InputJsonValue,
          },
        });
        await auditInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: "patientImport.create",
          entity: "PatientImportBatch",
          entityId: batchId,
          payload: {
            source,
            fileKind: read.kind,
            rows: staged.counts.rows,
            units: staged.counts.units,
            byKind: staged.counts.byKind,
            needsMapping: staged.counts.needsMapping,
          },
        });
        return { counts: staged.counts, ms: staged.ms };
      },
      STAGE_TX_OPTS,
    );
  } catch (e) {
    if (isOpenBatchRace(e)) return { ok: false, error: IMPORT_ERROR_COPY.openBatch };
    throw e;
  }
  if ("open" in res) return { ok: false, error: IMPORT_ERROR_COPY.openBatch };
  logger.info("patientImport.create", {
    tenantId: actor.tenantId,
    batchId,
    fileKind: read.kind,
    rows: res.counts.rows,
    units: res.counts.units,
    conflicts: res.counts.byKind.CONFLICT,
    needsMapping: res.counts.needsMapping,
    stageMs: res.ms,
  });
  return { ok: true, data: { batchId, version: 0, needsMapping: res.counts.needsMapping } };
}

// ── Mapeo de columnas ───────────────────────────────────────────────────────

const MappingInput = z
  .object({
    header: z.array(z.string().max(IMPORT_LIMITS.maxCellChars)).max(IMPORT_LIMITS.maxColumns),
    fields: z.array(z.enum(IMPORT_FIELDS).nullable()).max(IMPORT_LIMITS.maxColumns),
  })
  .strict();

/**
 * Cambia el mapeo y RE-CLASIFICA todo desde `source` (las filas crudas guardadas). Las decisiones de conflictos se
 * reinician (las unidades pueden cambiar); las de obras sociales se conservan para las claves que siguen.
 */
export async function setImportMapping(
  batchId: string,
  mapping: unknown,
  expectedVersion: number,
): Promise<ActionResult<ImportVersionResult & { needsMapping: boolean }>> {
  return withReadOnlyResult(() => setImportMappingImpl(batchId, mapping, expectedVersion));
}

async function setImportMappingImpl(
  batchIdRaw: string,
  mappingRaw: unknown,
  versionRaw: number,
): Promise<ActionResult<ImportVersionResult & { needsMapping: boolean }>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("decide", actor);
  if (rl) return { ok: false, error: rl };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  const m = MappingInput.safeParse(mappingRaw);
  if (!id.success || !v.success || !m.success) return { ok: false, error: BAD_INPUT };
  const mapping = m.data;
  const errors = validateMapping(mapping);
  if (errors.length > 0) return { ok: false, error: errors[0].message };
  const today = toARDateKey(new Date());

  return runWithRls(
    actor.tenantId,
    async (tx): Promise<ActionResult<ImportVersionResult & { needsMapping: boolean }>> => {
      const c = await lockDraft(tx, actor.tenantId, id.data, v.data);
      if (!c.ok) return c;
      // INT-W1 ⏳3: `validateMapping` solo compara largos; el encabezado tiene que ser EL del archivo guardado (un
      // cliente viejo o adulterado no reordena columnas por debajo).
      const stored = readStoredMapping(c.batch.mapping);
      if (stored.header.length !== mapping.header.length || stored.header.some((h, i) => h !== mapping.header[i])) {
        return { ok: false, error: "El mapeo no coincide con las columnas del archivo. Recargá la página." };
      }
      const rows = await tx.patientImportRow.findMany({
        where: { batchId: id.data, tenantId: actor.tenantId },
        select: { rowNumber: true, source: true },
        orderBy: { rowNumber: "asc" },
      });
      if (rows.length === 0 || rows.some((r) => r.source === null)) return { ok: false, error: IMPORT_ERROR_COPY.closed };
      const staged = await stageImportRowsInTx(tx, {
        tenantId: actor.tenantId,
        batchId: id.data,
        source: c.batch.source === "drapp" ? "drapp" : "generic",
        mapping,
        rawRows: rows.map((r) => fromStoredSource(r.rowNumber, r.source as unknown as StoredSource)),
        today,
        previousInsurerMap: readStoredInsurerMap(c.batch.insurerMap),
        replace: true,
      });
      const version = c.batch.version + 1;
      await tx.patientImportBatch.update({
        where: { id: id.data, tenantId: actor.tenantId },
        data: {
          mapping: mapping as unknown as Prisma.InputJsonValue,
          counts: staged.counts as unknown as Prisma.InputJsonValue,
          insurerMap: staged.insurerMap as unknown as Prisma.InputJsonValue,
          version,
        },
      });
      logger.info("patientImport.mapping", {
        tenantId: actor.tenantId,
        batchId: id.data,
        rows: staged.counts.rows,
        units: staged.counts.units,
        stageMs: staged.ms,
      });
      return { ok: true, data: { version, needsMapping: staged.counts.needsMapping } };
    },
    STAGE_TX_OPTS,
  );
}

// ── Obras sociales ──────────────────────────────────────────────────────────

const InsurerDecisionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("LINK"), insurerId: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal("CREATE"), payerId: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal("TEXT") }).strict(),
  z.object({ action: z.literal("NONE") }).strict(),
]);
const InsurerMapInput = z
  .record(z.string().min(1).max(200), InsurerDecisionInput)
  .refine((r) => Object.keys(r).length <= 2000, "Demasiadas obras sociales.");

/** Decide qué hacer con cada obra social del archivo (las que no vienen, quedan como estaban). */
export async function setImportInsurerMap(
  batchId: string,
  decisions: InsurerMap,
  expectedVersion: number,
): Promise<ActionResult<ImportVersionResult>> {
  return withReadOnlyResult(() => setImportInsurerMapImpl(batchId, decisions, expectedVersion));
}

async function setImportInsurerMapImpl(
  batchIdRaw: string,
  decisionsRaw: unknown,
  versionRaw: number,
): Promise<ActionResult<ImportVersionResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("decide", actor);
  if (rl) return { ok: false, error: rl };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  const d = InsurerMapInput.safeParse(decisionsRaw);
  if (!id.success || !v.success || !d.success) return { ok: false, error: BAD_INPUT };

  return runWithRls(actor.tenantId, async (tx): Promise<ActionResult<ImportVersionResult>> => {
    const c = await lockDraft(tx, actor.tenantId, id.data, v.data);
    if (!c.ok) return c;
    const keys = new Set(c.counts.coverageGroups.map((g) => g.key));
    const err = await validateInsurerDecisionsInTx(tx, actor.tenantId, d.data as InsurerMap, keys);
    if (err) return { ok: false, error: err };
    const merged: InsurerMap = { ...readStoredInsurerMap(c.batch.insurerMap), ...(d.data as InsurerMap) };
    const version = c.batch.version + 1;
    await tx.patientImportBatch.update({
      where: { id: id.data, tenantId: actor.tenantId },
      data: { insurerMap: merged as unknown as Prisma.InputJsonValue, version },
    });
    return { ok: true, data: { version } };
  });
}

// ── Asignación (C-IMP7) ─────────────────────────────────────────────────────

/**
 * UN profesional para todos los pacientes nuevos, o NULL = «Consultorio común» (auto-asignación al primer turno, que
 * hace el trigger de M30). Mismo filtro que reasignar a mano (`bookablePractitionerWhere` sin deshabilitados);
 * IMP-COMMIT lo re-valida en cada tramo.
 */
export async function setImportAssignment(
  batchId: string,
  practitionerId: string | null,
  expectedVersion: number,
): Promise<ActionResult<ImportVersionResult>> {
  return withReadOnlyResult(() => setImportAssignmentImpl(batchId, practitionerId, expectedVersion));
}

async function setImportAssignmentImpl(
  batchIdRaw: string,
  practitionerRaw: unknown,
  versionRaw: number,
): Promise<ActionResult<ImportVersionResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("decide", actor);
  if (rl) return { ok: false, error: rl };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  const p = z.string().min(1).max(64).nullable().safeParse(practitionerRaw);
  if (!id.success || !v.success || !p.success) return { ok: false, error: BAD_INPUT };

  return runWithRls(actor.tenantId, async (tx): Promise<ActionResult<ImportVersionResult>> => {
    // En COMMITTING también: si el profesional elegido deja de atender a mitad, el tramo frena con
    // `practitionerUnavailable` y la salida es elegir otro (o «Consultorio común») y seguir (handoff IMP-COMMIT 4).
    const c = await lockDraft(tx, actor.tenantId, id.data, v.data, { allowCommitting: true });
    if (!c.ok) return c;
    if (p.data) {
      const prac = await tx.practitioner.findFirst({
        where: { id: p.data, ...bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
        select: { id: true },
      });
      if (!prac) return { ok: false, error: IMPORT_ERROR_COPY.practitionerUnavailable };
    }
    const version = c.batch.version + 1;
    await tx.patientImportBatch.update({ where: { id: id.data, tenantId: actor.tenantId }, data: { assignPractitionerId: p.data, version } });
    return { ok: true, data: { version } };
  });
}

// ── Decisiones (conflictos, «Separar», descartar) ───────────────────────────

const DecisionItems = z
  .array(
    z.object({ rowNumber: z.number().int().min(2).max(1_000_000), decision: z.enum(IMPORT_DECISIONS).nullable() }).strict(),
  )
  .min(1)
  .max(IMPORT_DECISIONS_MAX);
const DecisionsInput = z.union([z.literal(ACCEPT_SUGGESTIONS), DecisionItems]);

/** Lo que vale para una fila que el tramo frenó (handoff IMP-COMMIT 4): nunca «crear igual» con el DNI tomado. */
const NEEDS_REVIEW_DECISIONS: readonly ImportDecision[] = ["NO_DNI", "DISCARD", "SAME_PERSON"];

/**
 * Lote en COMMITTING: solo se deciden filas `NEEDS_REVIEW` (alguien cargó ese DNI o la ficha cambió mientras se
 * importaba). La decisión vale para las NEEDS_REVIEW de toda la unidad, las devuelve a `PENDING` para que el próximo
 * tramo las aplique y sube `version`. Lo ya aplicado no se toca: por eso una fila en otro estado se rechaza entera.
 */
async function decideNeedsReviewInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  batchId: string,
  tenantId: string,
  c: Extract<Checked, { ok: true }>,
  items: { rowNumber: number; decision: ImportDecision | null }[],
  now: Date,
): Promise<ActionResult<ImportDecisionsResult>> {
  const where = { batchId, tenantId };
  const wanted = new Map<number, ImportDecision | null>();
  for (const it of items) wanted.set(it.rowNumber, it.decision);
  const rows = await tx.patientImportRow.findMany({
    where: { ...where, rowNumber: { in: [...wanted.keys()] } },
    select: { rowNumber: true, unitKey: true, status: true, matchPatientId: true },
  });
  if (rows.length !== wanted.size) return { ok: false, error: ROW_GONE };
  const byDecision = new Map<ImportDecision, string[]>();
  for (const r of rows) {
    const decision = wanted.get(r.rowNumber) ?? null;
    if (r.status !== "NEEDS_REVIEW" || decision === null || !NEEDS_REVIEW_DECISIONS.includes(decision)) {
      return { ok: false, error: DECISION_NOT_ALLOWED };
    }
    if (decision === "SAME_PERSON" && !r.matchPatientId) return { ok: false, error: DECISION_NOT_ALLOWED };
    byDecision.set(decision, [...(byDecision.get(decision) ?? []), r.unitKey]);
  }
  for (const [decision, unitKeys] of byDecision) {
    await tx.patientImportRow.updateMany({
      where: { ...where, status: "NEEDS_REVIEW", unitKey: { in: unitKeys } },
      data: { decision, decidedById: userId, decidedAt: now, status: "PENDING" },
    });
  }
  const left = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(DISTINCT "unitKey")::int AS "n" FROM "PatientImportRow"
     WHERE "batchId" = ${batchId} AND "tenantId" = ${tenantId} AND "status" = 'NEEDS_REVIEW'`;
  const version = c.batch.version + 1;
  await tx.patientImportBatch.update({ where: { id: batchId, tenantId }, data: { version } });
  return { ok: true, data: { version, undecided: left[0]?.n ?? 0 } };
}

/**
 * Decisiones por fila con `expectedVersion`. `items = "ACCEPT_SUGGESTIONS"` copia la sugerencia a los conflictos sin
 * decidir (sin mandar miles de filas). Las decisiones de UNIDAD (conflictos contra la base, descartar) se aplican a
 * todas las filas de la unidad; las del conflicto del archivo y «Separar», a la fila.
 */
export async function setImportDecisions(
  batchId: string,
  items: ImportDecisionsInput,
  expectedVersion: number,
): Promise<ActionResult<ImportDecisionsResult>> {
  return withReadOnlyResult(() => setImportDecisionsImpl(batchId, items, expectedVersion));
}

async function setImportDecisionsImpl(
  batchIdRaw: string,
  itemsRaw: unknown,
  versionRaw: number,
): Promise<ActionResult<ImportDecisionsResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("decide", actor);
  if (rl) return { ok: false, error: rl };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  const parsed = DecisionsInput.safeParse(itemsRaw);
  if (!id.success || !v.success || !parsed.success) return { ok: false, error: BAD_INPUT };
  const now = new Date();

  return runWithRls(
    actor.tenantId,
    async (tx): Promise<ActionResult<ImportDecisionsResult>> => {
      const c = await lockDraft(tx, actor.tenantId, id.data, v.data, { allowCommitting: true });
      if (!c.ok) return c;
      if (c.counts.needsMapping) return { ok: false, error: IMPORT_ERROR_COPY.noNameColumn };
      const where = { batchId: id.data, tenantId: actor.tenantId };

      if (c.batch.status === "COMMITTING") {
        if (parsed.data === ACCEPT_SUGGESTIONS) return { ok: false, error: IMPORT_ERROR_COPY.closed };
        return decideNeedsReviewInTx(tx, actor.userId, id.data, actor.tenantId, c, parsed.data, now);
      }

      if (parsed.data === ACCEPT_SUGGESTIONS) {
        await tx.$executeRaw`
          UPDATE "PatientImportRow"
             SET "decision" = "data"->>'suggested', "decidedById" = ${actor.userId}, "decidedAt" = ${now}
           WHERE "batchId" = ${id.data} AND "tenantId" = ${actor.tenantId} AND "kind" = 'CONFLICT'
             AND "decision" IS NULL AND "data"->>'suggested' IS NOT NULL`;
      } else {
        // La última decisión de una fila gana (un «Aplicar a todos» seguido de una corrección en el mismo envío).
        const wanted = new Map<number, ImportDecision | null>();
        for (const it of parsed.data) wanted.set(it.rowNumber, it.decision);
        const rows = await tx.patientImportRow.findMany({
          where: { ...where, rowNumber: { in: [...wanted.keys()] } },
          select: { rowNumber: true, unitKey: true, kind: true, conflict: true },
        });
        if (rows.length !== wanted.size) return { ok: false, error: ROW_GONE };
        const byDecision = new Map<ImportDecision | null, { rowNumbers: number[]; unitKeys: string[] }>();
        for (const r of rows) {
          const kind = r.kind as ImportRowKind;
          const conflict = r.conflict as ImportConflict | null;
          const decision = wanted.get(r.rowNumber) ?? null;
          const allowed =
            kind === "CONFLICT" ? (conflict ? IMPORT_ALLOWED_DECISIONS.conflict[conflict] : []) : IMPORT_ALLOWED_DECISIONS.kind[kind];
          if (!allowed || (decision !== null && !allowed.includes(decision)) || kind === "ERROR") {
            return { ok: false, error: DECISION_NOT_ALLOWED };
          }
          // Borrar una decisión sigue el alcance de la que se pondría (en un unificado, «Separar» es por fila).
          const unitWide =
            decision !== null
              ? isUnitWideDecision(kind, conflict, decision)
              : kind === "CONFLICT"
                ? isUnitWideDecision(kind, conflict, "DISCARD")
                : kind !== "MERGED";
          const g = byDecision.get(decision) ?? { rowNumbers: [], unitKeys: [] };
          if (unitWide) g.unitKeys.push(r.unitKey);
          else g.rowNumbers.push(r.rowNumber);
          byDecision.set(decision, g);
        }
        for (const [decision, g] of byDecision) {
          await tx.patientImportRow.updateMany({
            where: { ...where, OR: [{ rowNumber: { in: g.rowNumbers } }, { unitKey: { in: g.unitKeys } }] },
            data: { decision, decidedById: decision ? actor.userId : null, decidedAt: decision ? now : null },
          });
        }
      }
      const undecided = await countUndecidedInTx(tx, actor.tenantId, id.data);
      const version = c.batch.version + 1;
      await tx.patientImportBatch.update({
        where: { id: id.data, tenantId: actor.tenantId },
        data: { counts: { ...c.counts, undecided } as unknown as Prisma.InputJsonValue, version },
      });
      return { ok: true, data: { version, undecided } };
    },
    STAGE_TX_OPTS,
  );
}

// ── Nota de la fila (CF6d, C-QF-IMP3) ───────────────────────────────────────

const RowNoteInput = z
  .object({
    rowNumber: z.number().int().min(2).max(1_000_000),
    // C-QF-IMP3: tope sobre el texto CRUDO (≤ 4000 unidades) antes de normalizar; el de 2000 code points lo pone
    // `normalizeOfficeNote` (= CHECK `PatientImportRow_note_check` de M40, así la base nunca rechaza con un 23514).
    note: z.string().max(OFFICE_NOTE_RAW_MAX).nullable(),
  })
  .strict();

/**
 * C-QF-IMP3 (literal): «`importGate` → `limited("decide")` → zod (`note` crudo ≤ 4000) → `normalizeOfficeNote` →
 * `lockDraft` (en COMMITTING, `closed`) → CAS de versión. Fila inexistente → `ROW_GONE`; `kind = ERROR` → «Esa fila no
 * se importa». Sin audit (es staging), sin texto en logs.»
 *
 * La nota es del STAGING: el commit (QF-COMMIT) la pasa a `Patient.officeNote` solo si la ficha no tenía. Por qué
 * COMMITTING cierra (a diferencia de las decisiones NEEDS_REVIEW): un tramo ya pudo haber aplicado la fila y una nota
 * cambiada a mitad quedaría en el staging sin llegar nunca a la ficha. `null`, `""` o solo espacios = sin nota. Una
 * fila de una unidad descartada admite nota (si la vuelven a incluir, la nota sigue); una ERROR no se importa nunca.
 * Ni log ni audit: el texto es libre (puede traer un teléfono o un diagnóstico) y la acción es tan frecuente como una
 * decisión; queda la versión del lote como rastro.
 */
export async function setImportRowNote(
  batchId: string,
  rowNumber: number,
  note: string | null,
  expectedVersion: number,
): Promise<ActionResult<ImportVersionResult>> {
  return withReadOnlyResult(() => setImportRowNoteImpl(batchId, rowNumber, note, expectedVersion));
}

async function setImportRowNoteImpl(
  batchIdRaw: string,
  rowNumberRaw: unknown,
  noteRaw: unknown,
  versionRaw: number,
): Promise<ActionResult<ImportVersionResult>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("decide", actor);
  if (rl) return { ok: false, error: rl };
  const id = BatchId.safeParse(batchIdRaw);
  const v = Version.safeParse(versionRaw);
  const input = RowNoteInput.safeParse({ rowNumber: rowNumberRaw, note: noteRaw });
  // ZB-7 de CF6d (W2-REV-7): una nota cruda de más de 4000 es «muy larga», no «datos inválidos»: el mismo copy que la nota
  // del perfil (`setPatientOfficeNote`, QF-PAT-D3). Solo si lo demás del input es válido (no tapa otro error).
  const rowOk = RowNoteInput.shape.rowNumber.safeParse(rowNumberRaw).success;
  if (id.success && v.success && rowOk && typeof noteRaw === "string" && noteRaw.length > OFFICE_NOTE_RAW_MAX) {
    return { ok: false, error: OFFICE_NOTE_COPY.tooLong };
  }
  if (!id.success || !v.success || !input.success) return { ok: false, error: BAD_INPUT };
  const normalized = normalizeOfficeNote(input.data.note);
  if (!normalized.ok) return { ok: false, error: normalized.error };
  const rowNumber = input.data.rowNumber;

  return runWithRls(actor.tenantId, async (tx): Promise<ActionResult<ImportVersionResult>> => {
    const c = await lockDraft(tx, actor.tenantId, id.data, v.data);
    if (!c.ok) return c;
    const where = { batchId: id.data, tenantId: actor.tenantId, rowNumber };
    const row = await tx.patientImportRow.findFirst({ where, select: { kind: true } });
    if (!row) return { ok: false, error: ROW_GONE };
    if (row.kind === "ERROR") return { ok: false, error: IMPORT_ROW_NOTE_COPY.errorRow };
    await tx.patientImportRow.updateMany({ where, data: { note: normalized.note } });
    const version = c.batch.version + 1;
    await tx.patientImportBatch.update({ where: { id: id.data, tenantId: actor.tenantId }, data: { version } });
    return { ok: true, data: { version } };
  });
}

// ── Descartar ───────────────────────────────────────────────────────────────

/**
 * Descarta un borrador (nada se guardó en Pacientes). Libera el «un lote abierto por consultorio»; el staging se
 * purga a las 48 h con el cron (§B.10). Un lote que ya empezó a confirmarse no se descarta.
 */
export async function discardPatientImport(batchId: string): Promise<ActionResult<{ status: "DISCARDED" }>> {
  return withReadOnlyResult(() => discardPatientImportImpl(batchId));
}

async function discardPatientImportImpl(batchIdRaw: string): Promise<ActionResult<{ status: "DISCARDED" }>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const rl = await limited("decide", actor);
  if (rl) return { ok: false, error: rl };
  const id = BatchId.safeParse(batchIdRaw);
  if (!id.success) return { ok: false, error: BAD_INPUT };

  return runWithRls(actor.tenantId, async (tx): Promise<ActionResult<{ status: "DISCARDED" }>> => {
    const batch = await lockBatchInTx(tx, actor.tenantId, id.data);
    if (!batch) return { ok: false, error: NOT_FOUND };
    if (batch.status !== "DRAFT") return { ok: false, error: IMPORT_ERROR_COPY.closed };
    await tx.patientImportBatch.update({
      where: { id: id.data, tenantId: actor.tenantId },
      data: { status: "DISCARDED", version: batch.version + 1 },
    });
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      action: "patientImport.discard",
      entity: "PatientImportBatch",
      entityId: id.data,
      payload: { rows: readStoredCounts(batch.counts).rows },
    });
    return { ok: true, data: { status: "DISCARDED" } };
  });
}

// ── Lecturas de la vista previa ─────────────────────────────────────────────

/** El lote abierto del consultorio (para que /pacientes/importar retome el borrador en vez de pedir otro archivo). */
export async function getOpenPatientImport(): Promise<ActionResult<{ batchId: string; status: string; version: number } | null>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const open = await runWithRls(actor.tenantId, (tx) =>
    tx.patientImportBatch.findFirst({
      where: { tenantId: actor.tenantId, status: { in: OPEN_STATUSES } },
      select: { id: true, status: true, version: true },
    }),
  );
  return { ok: true, data: open ? { batchId: open.id, status: open.status, version: open.version } : null };
}

const TAB_KINDS: Record<Exclude<ImportTabKey, "errors">, ImportRowKind[]> = {
  new: ["NEW"],
  merged: ["MERGED"],
  // SAME = «ya estaba, sin cambios»: va con los que ya estaban.
  fill: ["FILL", "SAME"],
  // CF6d (C-QF-IMP2): «Ya importados» no es una clase sino FILL/SAME con PREV_IMPORTED en la líder (`TAB_PREV`).
  imported: ["FILL", "SAME"],
  reactivate: ["REACTIVATE"],
  conflicts: ["CONFLICT"],
};

/**
 * CF6d (C-QF-IMP2): las dos pestañas que reparten FILL/SAME según el aviso PREV_IMPORTED de la LÍDER: «Completar
 * vacíos» solo las que NO lo traen (si no, un paciente «ya importado» saldría dos veces) y «Ya importados» las que sí.
 * Las demás pestañas no miran el aviso (la subida solo lo pone en FILL/SAME, C-QF-IMP1).
 */
const TAB_PREV: Partial<Record<Exclude<ImportTabKey, "errors">, boolean>> = { fill: false, imported: true };

/** ¿Una unidad con este `kind` y este aviso en la líder va en esta pestaña? (= `TAB_KINDS` + `TAB_PREV`, en JS). */
function inTab(tab: Exclude<ImportTabKey, "errors">, kind: string, prev: boolean): boolean {
  const wantsPrev = TAB_PREV[tab];
  return TAB_KINDS[tab].includes(kind as ImportRowKind) && (wantsPrev === undefined || prev === wantsPrev);
}

/** Filtro SQL de `TAB_PREV` sobre la líder (`'PREV_IMPORTED'` = `PREV_IMPORTED_WARNING`, como literal). */
function prevImportedSql(tab: Exclude<ImportTabKey, "errors">): Prisma.Sql {
  const prev = TAB_PREV[tab];
  if (prev === undefined) return Prisma.empty;
  return prev ? Prisma.sql`AND 'PREV_IMPORTED' = ANY("warnings")` : Prisma.sql`AND NOT ('PREV_IMPORTED' = ANY("warnings"))`;
}

/**
 * CF6d (C-QF-IMP2): «Errores y advertencias» = filas ERROR o con algún aviso que NO sea solo PREV_IMPORTED (=
 * `hasListedWarning`; el «ya importado» tiene su pestaña y no es un problema del archivo). Prisma no tiene `<@`: «no es
 * exactamente `{PREV_IMPORTED}`» equivale porque la subida nunca repite un código en `warnings`. Una fila «ya importada»
 * con otro aviso más (celda cortada, contactos de más) sigue listada; los `NEEDS_REVIEW_*` del tramo, también.
 */
const LISTED_ROWS_WHERE = {
  OR: [
    { kind: "ERROR" },
    { AND: [{ warnings: { isEmpty: false } }, { NOT: { warnings: { equals: [PREV_IMPORTED_WARNING as string] } } }] },
  ],
} satisfies Prisma.PatientImportRowWhereInput;

/** Resumen del lote: estado, mapeo, conteos por pestaña, obras sociales y opciones de asignación. */
export async function getPatientImportBatch(batchId: string): Promise<ActionResult<ImportBatchSummary>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const id = BatchId.safeParse(batchId);
  if (!id.success) return { ok: false, error: BAD_INPUT };
  const tenantId = actor.tenantId;

  return runWithRls(tenantId, async (tx): Promise<ActionResult<ImportBatchSummary>> => {
    const batch = await tx.patientImportBatch.findFirst({ where: { id: id.data, tenantId } });
    if (!batch) return { ok: false, error: NOT_FOUND };
    // BC1 (INT-W3, handoffs IMP-UI2b-1 e IMP-UI1-1): tres lecturas CONDICIONALES por estado (en cada estado corre a lo
    // sumo una): motivos de lo mantenido (UNDONE), unidades frenadas (COMMITTING) y ejemplos de columnas (needsMapping).
    const wantsSamples = readStoredCounts(batch.counts).needsMapping && batch.status === "DRAFT";
    // CF6d (C-QF-IMP8): la barra de confirmar solo existe en el borrador; en los demás estados no se consulta.
    const wantsReady = batch.status === "DRAFT";
    const [kinds, errors, practitioners, insurers, keptRows, reviewRows, sampleRows, readyRows] = await Promise.all([
      // CF6d (C-QF-IMP2): agrupado también por «la líder trae PREV_IMPORTED» (reparte FILL/SAME entre «Completar vacíos»
      // y «Ya importados») y, de esas, los lotes anteriores y la fecha del más reciente (`data.prevImport`, QF-STG) para
      // el banner: +0 sentencias. Los ids de lote se juntan en JS (distintos entre FILL y SAME).
      tx.$queryRaw<{ kind: string; prev: boolean; n: number; prevBatches: string[] | null; prevLast: string | null }[]>`
        SELECT "kind", ('PREV_IMPORTED' = ANY("warnings")) AS "prev", count(*)::int AS "n",
               array_agg(DISTINCT "data"->'prevImport'->>'batchId')
                 FILTER (WHERE 'PREV_IMPORTED' = ANY("warnings") AND "data"->'prevImport'->>'batchId' IS NOT NULL)
                 AS "prevBatches",
               max("data"->'prevImport'->>'committedAtIso') FILTER (WHERE 'PREV_IMPORTED' = ANY("warnings")) AS "prevLast"
          FROM "PatientImportRow"
         WHERE "batchId" = ${id.data} AND "tenantId" = ${tenantId} AND "unitKey" = 'u' || "rowNumber"
         GROUP BY 1, 2`,
      tx.patientImportRow.count({ where: { batchId: id.data, tenantId, ...LISTED_ROWS_WHERE } }),
      tx.practitioner.findMany({
        where: bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }),
        select: { id: true, user: { select: { fullName: true } } },
        orderBy: { createdAt: "asc" },
      }),
      tx.insurer.findMany({
        // BC4 (C-ARC4) + CF6d QF-UC-H1: una archivada no se ofrece para «Vincular» ni cuenta como viva en «Usar la
        // sugerida» (el server la rechaza en `validateInsurerDecisionsInTx` y, en «Aplicar a todas», el tramo entero).
        where: { tenantId, isParticular: false, archivedAt: null },
        select: { id: true, name: true, active: true },
        orderBy: { name: "asc" },
      }),
      batch.status === "UNDONE"
        ? tx.$queryRaw<{ reason: string; patients: number }[]>`
            SELECT r AS "reason", count(DISTINCT "resultPatientId")::int AS "patients"
              FROM "PatientImportRow" CROSS JOIN LATERAL unnest("keptReasons") AS r
             WHERE "batchId" = ${id.data} AND "tenantId" = ${tenantId} AND "resultPatientId" IS NOT NULL
             GROUP BY r ORDER BY 2 DESC, 1`
        : Promise.resolve([] as { reason: string; patients: number }[]),
      // CF6d (C-QF-IMP2): con «Ya importados», FILL/SAME viven en dos pestañas según el aviso de la LÍDER; sin mirarlo, un
      // «ya importado» que el usuario volvió a «Completar vacíos» y el tramo frenó mandaba a «Completar vacíos», donde no
      // está. Por eso `prev` sale de la líder de la unidad (la fila frenada puede no ser la líder).
      batch.status === "COMMITTING"
        ? tx.$queryRaw<{ kind: string; prev: boolean; n: number }[]>`
            SELECT r."kind", coalesce('PREV_IMPORTED' = ANY(l."warnings"), false) AS "prev",
                   count(DISTINCT r."unitKey")::int AS "n"
              FROM "PatientImportRow" r
              LEFT JOIN "PatientImportRow" l
                ON l."batchId" = r."batchId" AND l."tenantId" = r."tenantId" AND 'u' || l."rowNumber" = r."unitKey"
             WHERE r."batchId" = ${id.data} AND r."tenantId" = ${tenantId} AND r."status" = 'NEEDS_REVIEW'
             GROUP BY 1, 2`
        : Promise.resolve([] as { kind: string; prev: boolean; n: number }[]),
      wantsSamples
        ? tx.patientImportRow.findMany({
            where: { batchId: id.data, tenantId },
            select: { source: true },
            orderBy: { rowNumber: "asc" },
            take: MAPPING_SAMPLE_SCAN,
          })
        : Promise.resolve([] as { source: Prisma.JsonValue }[]),
      wantsReady ? readyShapesInTx(tx, tenantId, id.data) : Promise.resolve(null),
    ]);
    const tabCount = (tab: Exclude<ImportTabKey, "errors">) =>
      kinds.filter((k) => inTab(tab, k.kind, k.prev)).reduce((s, k) => s + k.n, 0);
    const tabCounts = Object.fromEntries(
      IMPORT_TABS.map((t) => [t.key, t.key === "errors" ? errors : tabCount(t.key)]),
    ) as Record<ImportTabKey, number>;
    const prevImported = prevImportedSummary(kinds, tabCounts.imported);
    const counts = readStoredCounts(batch.counts);
    const insurerMap = readStoredInsurerMap(batch.insurerMap);
    const { needsMapping, mappingErrors, coverageGroups, ...importCounts } = counts;
    const mapping = readStoredMapping(batch.mapping);
    // `counts.committed` / `counts.undo` los mezclan el commit y el deshacer; `readStoredCounts` no los tipa.
    const rawCounts = (batch.counts && typeof batch.counts === "object" && !Array.isArray(batch.counts) ? batch.counts : {}) as {
      committed?: { patientsCreated?: number };
      undo?: { archived?: number; kept?: number; restored?: number };
    };
    const reviewUnits = reviewRows.reduce((s, r) => s + r.n, 0);
    const reviewTab = (IMPORT_TABS.find(
      (t) =>
        t.key !== "errors" &&
        reviewRows.some((r) => inTab(t.key as Exclude<ImportTabKey, "errors">, r.kind, r.prev) && r.n > 0),
    )?.key ?? "errors") as ImportTabKey;
    return {
      ok: true,
      data: {
        id: batch.id,
        status: batch.status as ImportBatchSummary["status"],
        source: batch.source as ImportBatchSummary["source"],
        fileKind: batch.fileKind as ImportBatchSummary["fileKind"],
        fileName: batch.fileName,
        rowCount: batch.rowCount,
        version: batch.version,
        needsMapping,
        mapping,
        mappingErrors,
        counts: importCounts,
        tabCounts,
        coverageGroups: coverageGroups.map((g) => ({ ...g, decision: insurerMap[g.key] ?? g.suggestion })),
        assignPractitionerId: batch.assignPractitionerId,
        practitioners: practitioners.map((p) => ({ id: p.id, name: p.user?.fullName?.trim() || "Profesional" })),
        insurers,
        createdAtIso: batch.createdAt.toISOString(),
        purgeAfterIso: batch.purgeAfter.toISOString(),
        committedAtIso: batch.committedAt?.toISOString() ?? null,
        undoUntilIso: batch.undoUntil?.toISOString() ?? null,
        undoneAtIso: batch.undoneAt?.toISOString() ?? null,
        purgedAtIso: batch.purgedAt?.toISOString() ?? null,
        patientsCreated: rawCounts.committed?.patientsCreated ?? null,
        undoTotals: rawCounts.undo
          ? { archived: rawCounts.undo.archived ?? 0, kept: rawCounts.undo.kept ?? 0, restored: rawCounts.undo.restored ?? 0 }
          : null,
        keptByReason: keptRows,
        needsReview: reviewUnits > 0 ? { units: reviewUnits, tab: reviewTab } : null,
        mappingSamples: wantsSamples ? mappingSamplesFrom(mapping.header.length, sampleRows) : null,
        prevImported,
        ready: readyRows,
      },
    };
  });
}

/**
 * C-QF-IMP2: `summary.prevImported = { units, batches, lastCommittedAtIso }` (null si no hay). Solo cuentan las líderes
 * FILL/SAME (las de la pestaña); `committedAtIso` es ISO de `toISOString` (mismo largo y zona), así que `max` de texto en
 * SQL y la comparación de strings acá dan la fecha más reciente.
 */
function prevImportedSummary(
  kinds: { kind: string; prev: boolean; prevBatches: string[] | null; prevLast: string | null }[],
  units: number,
): ImportBatchSummary["prevImported"] {
  if (units === 0) return null;
  const batches = new Set<string>();
  let last = "";
  for (const k of kinds) {
    if (!k.prev || !TAB_KINDS.imported.includes(k.kind as ImportRowKind)) continue;
    for (const b of k.prevBatches ?? []) batches.add(b);
    if (k.prevLast && k.prevLast > last) last = k.prevLast;
  }
  // Sin `data.prevImport` (no debería pasar: la subida lo escribe junto con el aviso) no se inventa una fecha.
  if (!last) return null;
  return { units, batches: batches.size, lastCommittedAtIso: last };
}

/**
 * C-QF-IMP8: lo que la barra de confirmar promete, en el server y con las DECISIONES (la clasificación de la subida no
 * sabe de «No importar»: `readySummary` del cliente contaba a los descartados como nuevos). Una sentencia: agrupa las filas
 * por unidad (kind y conflicto de la líder, si la líder trae PREV_IMPORTED y cuántas filas hay con cada decisión) y
 * después las unidades iguales con su cantidad; llegan decenas de «formas» y `readyCountsFrom` (QF-K, mismas reglas que
 * `planUnit` del commit) las reduce. SQL = el del handoff «QF-K → W2». Solo filas PENDING (en DRAFT, todas).
 *
 * `noteFill` (QF-COMMIT-H1, SQL corregido por W2-REV-1): el commit escribe la nota de un SAME cuya ficha no tiene y lo
 * cuenta como «completó vacíos» (C-QF-IMP5), así que la barra mira lo mismo. Del JOIN a `Patient` sale solo el BOOLEANO
 * `p."officeNote" IS NULL` (C-QF-NOTE8: el texto no sale de la base). `p.id IS NOT NULL` porque sin ficha matcheada el
 * LEFT JOIN da NULL y «no tiene nota» sería TRUE; todas las columnas de la fila van con `r.` porque `"tenantId"` a secas
 * es ambiguo con `Patient` (42702).
 */
async function readyShapesInTx(tx: Prisma.TransactionClient, tenantId: string, batchId: string): Promise<ImportReadyCounts> {
  const rows = await tx.$queryRaw<
    {
      kind: string;
      conflict: string | null;
      prevImported: boolean;
      noteFill: boolean | null;
      none: number;
      keep: number;
      noDni: number;
      discard: number;
      samePerson: number;
      reactivate: number;
      create: number;
      split: number;
      units: number;
    }[]
  >`
    SELECT "kind", "conflict", "prevImported", "noteFill", "none", "keep", "noDni", "discard", "samePerson", "reactivate",
           "create", "split", count(*)::int AS "units"
      FROM (
        SELECT max(r."kind") FILTER (WHERE r."unitKey" = 'u' || r."rowNumber") AS "kind",
               max(r."conflict") FILTER (WHERE r."unitKey" = 'u' || r."rowNumber") AS "conflict",
               bool_or(r."unitKey" = 'u' || r."rowNumber" AND 'PREV_IMPORTED' = ANY(r."warnings")) AS "prevImported",
               bool_or(r."note" IS NOT NULL AND r."decision" IS NULL AND p.id IS NOT NULL AND p."officeNote" IS NULL) AS "noteFill",
               count(*) FILTER (WHERE r."decision" IS NULL)::int          AS "none",
               count(*) FILTER (WHERE r."decision" = 'KEEP')::int         AS "keep",
               count(*) FILTER (WHERE r."decision" = 'NO_DNI')::int       AS "noDni",
               count(*) FILTER (WHERE r."decision" = 'DISCARD')::int      AS "discard",
               count(*) FILTER (WHERE r."decision" = 'SAME_PERSON')::int  AS "samePerson",
               count(*) FILTER (WHERE r."decision" = 'REACTIVATE')::int   AS "reactivate",
               count(*) FILTER (WHERE r."decision" = 'CREATE')::int       AS "create",
               count(*) FILTER (WHERE r."decision" = 'SPLIT')::int        AS "split"
          FROM "PatientImportRow" r
          LEFT JOIN "Patient" p ON p.id = r."matchPatientId" AND p."tenantId" = r."tenantId"
         WHERE r."batchId" = ${batchId} AND r."tenantId" = ${tenantId} AND r."status" = 'PENDING'
         GROUP BY r."unitKey"
      ) u
     GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12`;
  return readyCountsFrom(
    rows.map((r) => ({
      kind: r.kind as ImportRowKind,
      conflict: r.conflict as ImportConflict | null,
      prevImported: r.prevImported === true,
      noteFill: r.noteFill === true,
      units: r.units,
      rows: {
        NONE: r.none,
        KEEP: r.keep,
        NO_DNI: r.noDni,
        DISCARD: r.discard,
        SAME_PERSON: r.samePerson,
        REACTIVATE: r.reactivate,
        CREATE: r.create,
        SPLIT: r.split,
      },
    })),
  );
}

/** Filas que se miran para juntar ejemplos (las primeras; una planilla con huecos igual da 3 por columna). */
const MAPPING_SAMPLE_SCAN = 30;
const MAPPING_SAMPLES_PER_COLUMN = 3;
const MAPPING_SAMPLE_MAX_CHARS = 40;

/** Hasta 3 celdas NO vacías por columna (alineadas al encabezado), cortadas a 40 caracteres (IMP-UI1-1). */
function mappingSamplesFrom(columns: number, rows: { source: Prisma.JsonValue }[]): string[][] {
  const out: string[][] = Array.from({ length: columns }, () => []);
  for (const r of rows) {
    const cells = (r.source as unknown as StoredSource | null)?.cells;
    if (!Array.isArray(cells)) continue;
    for (let c = 0; c < columns; c++) {
      const v = typeof cells[c] === "string" ? cells[c].trim() : "";
      if (v && out[c].length < MAPPING_SAMPLES_PER_COLUMN) out[c].push(v.slice(0, MAPPING_SAMPLE_MAX_CHARS));
    }
  }
  return out;
}

const ListInput = z
  .object({
    batchId: BatchId,
    tab: z.enum(IMPORT_TABS.map((t) => t.key) as [ImportTabKey, ...ImportTabKey[]]),
    page: z.number().int().min(1).max(10_000),
  })
  .strict();

type StagedRow = {
  rowNumber: number;
  unitKey: string;
  kind: string;
  conflict: string | null;
  decision: string | null;
  status: string;
  warnings: string[];
  matchPatientId: string | null;
  fillFields: string[];
  data: Prisma.JsonValue;
  note: string | null;
};

const STAGED_SELECT = {
  rowNumber: true,
  unitKey: true,
  kind: true,
  conflict: true,
  decision: true,
  status: true,
  warnings: true,
  matchPatientId: true,
  fillFields: true,
  data: true,
  // CF6d (C-QF-IMP3): la nota de la fila la ve quien importa (gate C-IMP2) para editarla; nunca a un log ni al reporte.
  note: true,
} as const;

function storedData(json: Prisma.JsonValue): StoredRowData | null {
  return json && typeof json === "object" && !Array.isArray(json) ? (json as unknown as StoredRowData) : null;
}

function toPreviewRow(r: StagedRow): ImportPreviewRow {
  const d = storedData(r.data);
  return {
    rowNumber: r.rowNumber,
    unitKey: r.unitKey,
    kind: r.kind as ImportRowKind,
    conflict: r.conflict as ImportConflict | null,
    decision: r.decision as ImportDecision | null,
    suggested: d?.suggested ?? null,
    status: r.status as ImportRowStatus,
    warnings: r.warnings as ImportPreviewRow["warnings"],
    isLead: r.unitKey === `u${r.rowNumber}`,
    data: d?.row ?? null,
    note: r.note,
  };
}

/** «Completar vacíos» campo por campo: el valor que se escribiría (la unidad unificada). */
function fillValues(fields: readonly string[], unit: NormalizedRow | null): { field: FillField; value: string }[] {
  if (!unit) return [];
  const cov = unit.coverages[0] ?? null;
  const v: Record<FillField, string | null | undefined> = {
    documentId: unit.documentId,
    dateOfBirth: unit.dateOfBirth,
    sex: unit.sex,
    phone: unit.phones[0]?.value,
    email: unit.emails[0],
    otherPhones: unit.phones.map((p) => p.value).join(", "),
    otherEmails: unit.emails.join(", "),
    coverage: cov?.insurerName,
    memberId: cov?.memberId,
    planName: cov?.planName,
    externalId: unit.externalId,
  };
  return fields
    .filter((f): f is FillField => Object.prototype.hasOwnProperty.call(v, f))
    .map((f) => ({ field: f, value: v[f] ?? "" }));
}

/** Una página (50) de una pestaña de la vista previa, armada en el server (§B.6). */
export async function listPatientImportRows(
  batchId: string,
  tab: ImportTabKey,
  page: number,
): Promise<ActionResult<ImportPreviewPage>> {
  const gate = await importGate();
  if (!gate.ok) return gate;
  const { actor } = gate;
  const parsed = ListInput.safeParse({ batchId, tab, page });
  if (!parsed.success) return { ok: false, error: BAD_INPUT };
  const { tab: t, page: p } = parsed.data;
  const bId = parsed.data.batchId;
  const tenantId = actor.tenantId;
  const where = { batchId: bId, tenantId };
  const skip = (p - 1) * IMPORT_PAGE_SIZE;

  return runWithRls(tenantId, async (tx): Promise<ActionResult<ImportPreviewPage>> => {
    const batch = await tx.patientImportBatch.findFirst({ where: { id: bId, tenantId }, select: { id: true } });
    if (!batch) return { ok: false, error: NOT_FOUND };

    if (t === "errors") {
      const errWhere = { ...where, ...LISTED_ROWS_WHERE };
      const [total, rows] = await Promise.all([
        tx.patientImportRow.count({ where: errWhere }),
        tx.patientImportRow.findMany({
          where: errWhere,
          select: STAGED_SELECT,
          orderBy: { rowNumber: "asc" },
          skip,
          take: IMPORT_PAGE_SIZE,
        }),
      ]);
      return {
        ok: true,
        data: { tab: t, page: p, total, pages: Math.max(1, Math.ceil(total / IMPORT_PAGE_SIZE)), rows: rows.map(toPreviewRow) },
      };
    }

    const kinds = TAB_KINDS[t];
    const prevSql = prevImportedSql(t);
    const [totalRows, leads] = await Promise.all([
      tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS "n" FROM "PatientImportRow"
         WHERE "batchId" = ${bId} AND "tenantId" = ${tenantId} AND "kind" = ANY(${kinds}::text[])
           AND "unitKey" = 'u' || "rowNumber" ${prevSql}`,
      tx.$queryRaw<{ unitKey: string }[]>`
        SELECT "unitKey" FROM "PatientImportRow"
         WHERE "batchId" = ${bId} AND "tenantId" = ${tenantId} AND "kind" = ANY(${kinds}::text[])
           AND "unitKey" = 'u' || "rowNumber" ${prevSql}
         ORDER BY "rowNumber" LIMIT ${IMPORT_PAGE_SIZE} OFFSET ${skip}`,
    ]);
    const total = totalRows[0]?.n ?? 0;
    const keys = leads.map((l) => l.unitKey);
    const rows = keys.length
      ? await tx.patientImportRow.findMany({
          where: { ...where, unitKey: { in: keys } },
          select: STAGED_SELECT,
          orderBy: { rowNumber: "asc" },
        })
      : [];
    const matchIds = [...new Set(rows.map((r) => r.matchPatientId).filter((x): x is string => !!x))];
    // CF6d (C-QF-NOTE8): SQL y no `findMany` para traer «ya tiene nota del consultorio» como BOOLEANO calculado en la
    // base: el texto de `Patient.officeNote` ni siquiera llega al proceso (un `select: { officeNote: true }` lo traería
    // y un refactor lo podría devolver). La revisión avisa «Ya tiene una nota del consultorio: la tuya no la reemplaza».
    const matches = matchIds.length
      ? await tx.$queryRaw<
          {
            id: string;
            firstName: string;
            lastName: string;
            documentId: string | null;
            dateOfBirth: Date | null;
            archivedAt: Date | null;
            archivedReason: string | null;
            hasOfficeNote: boolean;
          }[]
        >`
          SELECT "id", "firstName", "lastName", "documentId", "dateOfBirth", "archivedAt", "archivedReason",
                 ("officeNote" IS NOT NULL) AS "hasOfficeNote"
            FROM "Patient"
           WHERE "tenantId" = ${tenantId} AND "id" = ANY(${matchIds}::text[])`
      : [];
    const matchById = new Map<string, ImportPreviewMatch>(
      matches.map((m) => [
        m.id,
        {
          id: m.id,
          firstName: m.firstName,
          lastName: m.lastName,
          documentId: m.documentId,
          // `dateOfBirth` es medianoche UTC (excepción de AGENTS §4): la clave UTC es el día del calendario.
          dateOfBirth: m.dateOfBirth ? m.dateOfBirth.toISOString().slice(0, 10) : null,
          archived: m.archivedAt !== null,
          importUndone: m.archivedReason === "import_undo",
          hasOfficeNote: m.hasOfficeNote === true,
        },
      ]),
    );
    const byUnit = new Map<string, StagedRow[]>();
    for (const r of rows) byUnit.set(r.unitKey, [...(byUnit.get(r.unitKey) ?? []), r]);
    const units: ImportPreviewUnit[] = keys.map((key) => {
      const unitRows = byUnit.get(key) ?? [];
      const lead = unitRows.find((r) => r.unitKey === `u${r.rowNumber}`) ?? unitRows[0];
      const d = lead ? storedData(lead.data) : null;
      return {
        unitKey: key,
        kind: lead?.kind as ImportRowKind,
        conflict: (lead?.conflict ?? null) as ImportConflict | null,
        leadRowNumber: lead?.rowNumber ?? Number(key.slice(1)),
        unit: d?.unit ?? null,
        rows: unitRows.map(toPreviewRow),
        relatedUnitKey: d?.related ?? null,
        match: lead?.matchPatientId ? (matchById.get(lead.matchPatientId) ?? null) : null,
        fill: lead && (lead.kind === "FILL" || lead.kind === "REACTIVATE") ? fillValues(lead.fillFields, d?.unit ?? null) : [],
        // C-QF-IMP1: el lote confirmado anterior (lo escribe la subida en la líder; ausente en lotes previos a CF6d).
        prevImport: d?.prevImport ?? null,
      };
    });
    return {
      ok: true,
      data: { tab: t, page: p, total, pages: Math.max(1, Math.ceil(total / IMPORT_PAGE_SIZE)), units },
    };
  });
}

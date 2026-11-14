/**
 * BC4 W1 · ARC-K (`wip-20/bc-design-arc.md` C-ARC1, C-ARC5, C-ARC7) · núcleo de «Archivados» del lado del server: los
 * sellos de archivar/restaurar, el audit, el mapeo de choques, el keyset de la lista, el dispatcher estático `AREAS` y
 * los cuerpos de las tres actions de `lib/archive.ts` (acá, con el Actor ya resuelto, para poder medirlos y testearlos).
 *
 * Regla de C-ARC1: cada área escribe SOLO con `archiveStamp`/`restoreStamp`, audita con `auditArchiveInTx` en la MISMA
 * tx de la escritura y hace CAS (`updatedAt`, o `archivedAt IS NULL` / `= expectedArchivedAt`). Archivar nunca llama a
 * `storageRemove` (C-ARC9). Restaurar limpia `archivedAt` y `archivedByUserId` (y `archivedReason` donde exista) en el
 * MISMO UPDATE (las CHECK de M34 lo exigen en Membership, UserProfile y PatientUserAddress).
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { auditInTx } from "@/lib/audit";
import { capabilitiesForActor } from "@/lib/authz";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError, writableError, type Actor } from "@/lib/session";
import type { ActionResult } from "@/lib/validation";
import {
  ARCHIVE_AUDIT,
  ARCHIVE_COPY,
  ARCHIVE_PAGE_SIZE,
  ARCHIVED_PATIENTS_HREF,
  ArchiveAuditPayload,
  ArchiveRef,
  ListArchivedInput,
  type ArchiveArea,
  type ArchiveCtx,
  type ArchiveCursor,
  type ArchiveKind,
  type ArchiveRefOf,
  type ArchiveScope,
  type ArchivedPage,
  type ArchivedSummary,
  type RestoreConflictKind,
} from "@/lib/archive-types";
import {
  archiveAccessOf,
  archiveAuditAction,
  archiveCheckCopy,
  archivePageOf,
  archivedPatientsVisible,
  archiveScopeFor,
  archiveVisibleKinds,
  decodeArchiveCursor,
  restoreConflictCopy,
  type ArchiveAccess,
  type ArchiveDbError,
} from "@/lib/archive-logic";
import { bookingArea } from "@/lib/archived/booking";
import { patientFileArea } from "@/lib/archived/patient-file";
import { serviceArea } from "@/lib/archived/service";
import { insurerArea } from "@/lib/archived/insurer";
import { conditionArea } from "@/lib/archived/condition";
import { tenantDiagnosisArea } from "@/lib/archived/tenant-diagnosis";
import { planTemplateArea } from "@/lib/archived/plan-template";
import { ownExerciseArea } from "@/lib/archived/own-exercise";
import { scheduleExceptionArea } from "@/lib/archived/schedule-exception";
import { timeBlockArea } from "@/lib/archived/time-block";
import { membershipArea } from "@/lib/archived/membership";

// ─── Sellos (C-ARC1, literal) ───────────────────────────────────────────────────────────────────────────────────────

/** `{ archivedAt: new Date(), archivedByUserId: actor.userId }`. TimeBlock usa `deletedAt`/`deletedByUserId` (M34): ARC-AG los renombra. */
export function archiveStamp(actor: { userId: string }): { archivedAt: Date; archivedByUserId: string } {
  return { archivedAt: new Date(), archivedByUserId: actor.userId };
}

/** `{ archivedAt: null, archivedByUserId: null }`. Donde hay `archivedReason`, el área suma `archivedReason: null` en el mismo `data`. */
export function restoreStamp(): { archivedAt: null; archivedByUserId: null } {
  return { archivedAt: null, archivedByUserId: null };
}

// ─── Audit (C-ARC7) ─────────────────────────────────────────────────────────────────────────────────────────────────

export type ArchiveAuditParams = {
  tenantId: string;
  /** El usuario que archiva o restaura (staff, o el superadmin desde Plataforma). */
  actorId: string | null;
  kind: ArchiveKind;
  id: string;
  action: "archive" | "restore";
  payload?: ArchiveAuditPayload;
};

/**
 * `AuditEvent` `<entidad>.archive|restore` en la tx de la escritura (C-ARC7; el evento existe si y solo si el write
 * existe, como `auditInTx`). El payload pasa por `ArchiveAuditPayload` (`.strict()`): una clave que no es id, enum ni
 * conteo TIRA dentro de la tx (el write se revierte) en lugar de dejar PHI en el audit. `tenantId`/`actorId` van
 * explícitos (C-ARC1 lista `{ kind, id, action, payload? }`): el audit de Plataforma no tiene un Actor de consultorio.
 */
export async function auditArchiveInTx(tx: Prisma.TransactionClient, p: ArchiveAuditParams): Promise<void> {
  const payload = p.payload === undefined ? undefined : ArchiveAuditPayload.parse(p.payload);
  await auditInTx(tx, {
    tenantId: p.tenantId,
    actorId: p.actorId ?? undefined,
    action: archiveAuditAction(p.kind, p.action),
    entity: ARCHIVE_AUDIT[p.kind].entity,
    entityId: p.id,
    ...(payload && Object.keys(payload).length > 0 ? { payload } : {}),
  });
}

// ─── Errores de la base → copy (C-ARC5) ─────────────────────────────────────────────────────────────────────────────

/** El SQLSTATE dentro del texto de Prisma (molde `pgErrorCode` de `lib/patient-documents-internal.ts`). */
const SQLSTATE_RE = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"/;

/**
 * Lo que hace falta de un error de Prisma: SQLSTATE (crudo: `meta.code` del P2010; ORM: el código de Prisma o el SQLSTATE
 * dentro del mensaje), el texto (con `meta.message`, donde el 23505 crudo nombra el índice) y `meta.target`.
 */
export function archiveDbErrorOf(e: unknown): ArchiveDbError | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (e.meta ?? {}) as { code?: unknown; message?: unknown; target?: unknown };
    const inText = SQLSTATE_RE.exec(e.message);
    const code = (typeof meta.code === "string" ? meta.code : null) ?? inText?.[1] ?? inText?.[2] ?? e.code;
    const target = Array.isArray(meta.target) ? meta.target.map(String) : typeof meta.target === "string" ? meta.target : null;
    return { code, message: `${e.message} ${typeof meta.message === "string" ? meta.message : ""}`, target };
  }
  if (e instanceof Prisma.PrismaClientUnknownRequestError) {
    const m = SQLSTATE_RE.exec(e.message);
    return { code: m?.[1] ?? m?.[2] ?? null, message: e.message, target: null };
  }
  return null;
}

/**
 * C-ARC1: 23505/P2002 (por nombre de índice, por `meta.target`, o por el `kind` si llega sin target bajo `kinesoft_app`)
 * y los 23514 de las CHECK de M34 → copy. `null` = no es un choque conocido: el caller re-tira (y su catch genérico da
 * su copy; nunca se disfraza otro error de choque).
 */
export function mapRestoreConflict(e: unknown, kind: RestoreConflictKind): string | null {
  const d = archiveDbErrorOf(e);
  if (!d) return null;
  return restoreConflictCopy(d, kind) ?? archiveCheckCopy(d);
}

// ─── Keyset de la lista ─────────────────────────────────────────────────────────────────────────────────────────────

const SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,30}$/;

/**
 * Cola de la sentencia de `listInTx`: `[AND (<col>, id) < (cursor)] ORDER BY <col> DESC, id DESC LIMIT limit + 1`.
 * `alias` = el alias de la tabla en el FROM del área; `column` = `archivedAt` (TimeBlock: `deletedAt`). El área la pone
 * después de su WHERE (que ya filtra tenant, archivado y alcance). El ISO del cursor se castea a `timestamp(3)` (la
 * columna es sin zona y guarda UTC; el `Z` del ISO se ignora, que es lo correcto acá).
 */
export function archivePageSql(
  opts: { alias: string; column?: "archivedAt" | "deletedAt" },
  page: { cursor: ArchiveCursor | null; limit: number }
): Prisma.Sql {
  if (!SQL_IDENT.test(opts.alias)) throw new Error(`[archive] alias inválido: ${opts.alias}`);
  const col = Prisma.raw(`${opts.alias}."${opts.column ?? "archivedAt"}"`);
  const idCol = Prisma.raw(`${opts.alias}."id"`);
  const keyset = page.cursor
    ? Prisma.sql`AND (${col}, ${idCol}) < (${page.cursor.at}::timestamp(3), ${page.cursor.id})`
    : Prisma.empty;
  return Prisma.sql`${keyset} ORDER BY ${col} DESC, ${idCol} DESC LIMIT ${page.limit + 1}`;
}

// ─── Dispatcher estático (C-ARC1) ───────────────────────────────────────────────────────────────────────────────────

export const AREAS: { readonly [K in ArchiveKind]: ArchiveArea<K> } = {
  booking: bookingArea,
  patientFile: patientFileArea,
  service: serviceArea,
  insurer: insurerArea,
  condition: conditionArea,
  tenantDiagnosis: tenantDiagnosisArea,
  planTemplate: planTemplateArea,
  ownExercise: ownExerciseArea,
  scheduleException: scheduleExceptionArea,
  timeBlock: timeBlockArea,
  membership: membershipArea,
};

// ─── Contexto ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Acceso del actor (las capacidades salen de `actor.membership`: 0 sentencias; soporte = `SUPPORT_CAPS`). */
export async function archiveAccessFor(actor: Actor): Promise<ArchiveAccess> {
  return archiveAccessOf(actor, await capabilitiesForActor(actor));
}

export function archiveCtxFor(actor: Actor, access: ArchiveAccess, scope: ArchiveScope, now: Date = new Date()): ArchiveCtx {
  return {
    tenantId: actor.tenantId,
    userId: actor.userId,
    practitionerId: access.practitionerId,
    scope,
    caps: access.caps,
    principal: access.caps.has("account.owner"),
    support: access.support,
    now,
  };
}

// ─── Cuerpos de las actions ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * `getArchivedSummary`: UNA tx y UNA sentencia (C-ARC1): `SELECT '<kind>', (<countSql>)::int UNION ALL …` de los tipos
 * que el actor ve. Sin tipos visibles: 0 sentencias. El `kind` lo pone el núcleo (un área no puede contar como otra).
 */
export async function archivedSummaryFor(actor: Actor): Promise<ActionResult<ArchivedSummary>> {
  const access = await archiveAccessFor(actor);
  const kinds = archiveVisibleKinds(access);
  const patientsHref = archivedPatientsVisible(access) ? ARCHIVED_PATIENTS_HREF : null;
  if (kinds.length === 0) return { ok: true, data: { kinds: [], patientsHref } };
  const now = new Date();
  const parts = kinds.map((kind) => {
    const ctx = archiveCtxFor(actor, access, archiveScopeFor(kind, access)!, now);
    return Prisma.sql`SELECT ${kind}::text AS "kind", (${AREAS[kind].countSql(ctx)})::int AS "n"`;
  });
  const rows = await runWithRls(actor.tenantId, (tx) =>
    tx.$queryRaw<{ kind: string; n: number }[]>`${Prisma.join(parts, " UNION ALL ")}`
  );
  const byKind = new Map(rows.map((r) => [r.kind, Number(r.n)]));
  return { ok: true, data: { kinds: kinds.map((kind) => ({ kind, count: byKind.get(kind) ?? 0 })), patientsHref } };
}

/** `listArchived`: el gate del tipo ANTES de abrir la tx; UNA tx con la sentencia del área; 50 por página. */
export async function listArchivedFor(actor: Actor, input: unknown): Promise<ActionResult<ArchivedPage>> {
  const parsed = ListArchivedInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: ARCHIVE_COPY.invalid };
  const { kind, cursor: rawCursor } = parsed.data;
  const cursor = rawCursor ? decodeArchiveCursor(rawCursor) : null;
  if (rawCursor && !cursor) return { ok: false, error: ARCHIVE_COPY.invalid };
  const access = await archiveAccessFor(actor);
  const scope = archiveScopeFor(kind, access);
  if (!scope) return { ok: false, error: ARCHIVE_COPY.forbidden };
  const ctx = archiveCtxFor(actor, access, scope);
  const area = AREAS[kind] as ArchiveArea;
  const rows = await runWithRls(actor.tenantId, (tx) => area.listInTx(tx, ctx, { cursor, limit: ARCHIVE_PAGE_SIZE }));
  return { ok: true, data: archivePageOf(rows, ARCHIVE_PAGE_SIZE) };
}

/**
 * `restoreArchived`: zod → modo lectura/soporte (soporte mira, no restaura: C-ARC2) → el gate del TIPO (el mismo que
 * archivar, C-ARC2) → el `restore` del área, que re-chequea la fila en su tx. Un `ForbiddenError` del área o un choque
 * que se le escapó sin mapear salen como copy (nunca un 500 por un choque, C-ARC5); el resto se re-tira.
 */
export async function restoreArchivedFor(actor: Actor, ref: unknown): Promise<ActionResult<{ notice?: string }>> {
  const parsed = ArchiveRef.safeParse(ref);
  if (!parsed.success) return { ok: false, error: ARCHIVE_COPY.invalid };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const access = await archiveAccessFor(actor);
  const kind = parsed.data.kind;
  if (!archiveScopeFor(kind, access)) return { ok: false, error: ARCHIVE_COPY.forbidden };
  const area = AREAS[kind] as ArchiveArea;
  try {
    return await area.restore(actor, parsed.data as ArchiveRefOf<typeof kind>);
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: ARCHIVE_COPY.forbidden };
    const copy = mapRestoreConflict(e, kind);
    if (copy) return { ok: false, error: copy };
    throw e;
  }
}

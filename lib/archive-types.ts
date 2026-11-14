/**
 * BC4 W1 · ARC-K (M34 `bc_archivados` + M35 `bc_archivados_unicos`, ADR-050; `wip-20/bc-design-arc.md` §C C-ARC1/2/3/5/7)
 * · vocabulario, zod, DTO, copy y la interfaz de cada área de «Archivados» («en la app nada se borra en duro»).
 *
 * Client-safe (sin Prisma runtime, sin `server-only`, sin `next/*`): lo importan el núcleo (`lib/archive-internal.ts`,
 * `lib/archive.ts`), cada área (`lib/archived/<kind>.ts`, W2), los `archive*`/`restore*` de cada módulo y la UI de W3
 * (panel de Archivados, confirm, toast con [Deshacer]). Los permisos puros, el cursor y el formateo viven en
 * `lib/archive-logic.ts`.
 *
 * PHI (C-ARC7): ningún copy de acá nombra paciente, archivo, DNI, servicio ni diagnóstico. El payload del audit se valida
 * con `ArchiveAuditPayload` (`.strict()`: solo ids, enums, booleanos y conteos; una clave nueva es un cambio de ESTE archivo).
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type { Capability } from "@/lib/capabilities";
import type { Actor } from "@/lib/session";
import type { ActionResult } from "@/lib/validation";

// ─── Vocabulario (C-ARC1, literal) ──────────────────────────────────────────────────────────────────────────────────

export const ARCHIVE_KINDS = [
  "booking",
  "patientFile",
  "service",
  "insurer",
  "condition",
  "tenantDiagnosis",
  "planTemplate",
  "ownExercise",
  "scheduleException",
  "timeBlock",
  "membership",
] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];
export const ArchiveKindSchema = z.enum(ARCHIVE_KINDS);

export function isArchiveKind(v: unknown): v is ArchiveKind {
  return typeof v === "string" && (ARCHIVE_KINDS as readonly string[]).includes(v);
}

/**
 * Lo que se restaura además de los 11 tipos: la ficha del paciente (se restaura desde `/pacientes?filter=archived`,
 * `setPatientArchived` de `lib/patients.ts`, ARC-PORT). Solo para elegir el copy de un choque (`restoreConflictCopy`).
 */
export type RestoreConflictKind = ArchiveKind | "patient";

/**
 * Prefijo de la acción del audit (`<prefijo>.archive` / `<prefijo>.restore`, C-ARC7) y entidad (`AuditEvent.entity` =
 * modelo de Prisma). `ownExercise` audita como `exercise` (lo que ya escribe `archiveOwnExercise`).
 */
export const ARCHIVE_AUDIT: Readonly<Record<ArchiveKind, { prefix: string; entity: string }>> = {
  booking: { prefix: "booking", entity: "Booking" },
  patientFile: { prefix: "patientFile", entity: "PatientFile" },
  service: { prefix: "service", entity: "Service" },
  insurer: { prefix: "insurer", entity: "Insurer" },
  condition: { prefix: "condition", entity: "Condition" },
  tenantDiagnosis: { prefix: "tenantDiagnosis", entity: "TenantDiagnosis" },
  planTemplate: { prefix: "planTemplate", entity: "PlanTemplate" },
  ownExercise: { prefix: "exercise", entity: "Exercise" },
  scheduleException: { prefix: "scheduleException", entity: "ScheduleException" },
  timeBlock: { prefix: "timeBlock", entity: "TimeBlock" },
  membership: { prefix: "membership", entity: "Membership" },
};

/** Rótulo del chip de cada tipo en la pestaña (C-ARC3). «Diagnósticos personalizados» = Condition (panel Diagnósticos); «Diagnósticos propios» = TenantDiagnosis (Mis fichas). */
export const ARCHIVE_KIND_LABEL: Readonly<Record<ArchiveKind, string>> = {
  booking: "Turnos",
  patientFile: "Archivos",
  service: "Servicios",
  insurer: "Obras sociales",
  condition: "Diagnósticos personalizados",
  tenantDiagnosis: "Diagnósticos propios",
  planTemplate: "Plantillas",
  ownExercise: "Ejercicios propios",
  scheduleException: "Excepciones de horario",
  timeBlock: "Bloqueos",
  membership: "Equipo",
};

/** Página fija de la lista (C-ARC1: «50 por página»). */
export const ARCHIVE_PAGE_SIZE = 50 as const;

/** Link de «Pacientes» (D-ARC-18: Archivados no duplica el listado). */
export const ARCHIVED_PATIENTS_HREF = "/pacientes?filter=archived";

// ─── zod ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Ids de la app: cuid o los de los fixtures (`test-…`). Sin espacios: un nombre no pasa por un id. */
const IdString = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "id inválido");

/**
 * C-ARC1 (literal): `ArchiveRef { kind, id, expectedArchivedAt? }`. `expectedArchivedAt` = el `archivedAt` que vio la
 * pantalla (ISO con ms: las columnas son TIMESTAMP(3), el ISO vuelve exacto). Con él, restaurar es CAS sobre
 * `archivedAt = expectedArchivedAt`; sin él, sobre `archivedAt IS NOT NULL`.
 */
export const ArchiveRef = z
  .object({
    kind: ArchiveKindSchema,
    id: IdString,
    expectedArchivedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type ArchiveRef = z.infer<typeof ArchiveRef>;
export type ArchiveRefOf<K extends ArchiveKind> = ArchiveRef & { kind: K };

/** `listArchived({ kind, cursor })`: `cursor` = el `nextCursor` opaco de la página anterior (o nada = la primera). */
export const ListArchivedInput = z
  .object({
    kind: ArchiveKindSchema,
    cursor: z.string().max(200).nullish(),
  })
  .strict();
export type ListArchivedInput = z.input<typeof ListArchivedInput>;

/**
 * Payload del audit de archivar/restaurar (C-ARC7: `{ via?, reason?, cancelled?: boolean, futureBookings?: n }`) más lo
 * que necesitan las áreas sin salir de «ids, enums y conteos»:
 *  - `via`: por dónde entró (`config`/`self` = `SelfScopeVia`; `tenant`/`platform` = `TeamActorCtx.via`; `undo` = el
 *    [Deshacer] del toast; `bulk`/`group` = varios a la vez);
 *  - `reason`: enums de la base (`MANUAL` de Membership, `account`/`user` de PatientUserAddress, `portal_self`/`platform`
 *    de UserProfile, `import_undo` de Patient);
 *  - `cancelled`: el turno estaba vivo y se canceló al archivar (C-ARC10); `futureBookings`/`count`: conteos;
 *  - ids relacionados (`patientId`, `practitionerId`, `groupId`, `userId`): ids, nunca nombres.
 * `.strict()`: una clave que no está acá es un error de programación (tira en la tx, el write se revierte).
 */
export const ARCHIVE_AUDIT_VIAS = ["config", "self", "tenant", "platform", "undo", "bulk", "group"] as const;
export const ARCHIVE_AUDIT_REASONS = ["MANUAL", "account", "user", "portal_self", "platform", "import_undo"] as const;
export const ArchiveAuditPayload = z
  .object({
    via: z.enum(ARCHIVE_AUDIT_VIAS).optional(),
    reason: z.enum(ARCHIVE_AUDIT_REASONS).optional(),
    cancelled: z.boolean().optional(),
    futureBookings: z.number().int().min(0).optional(),
    count: z.number().int().min(0).optional(),
    patientId: IdString.optional(),
    practitionerId: IdString.optional(),
    groupId: IdString.optional(),
    userId: IdString.optional(),
  })
  .strict();
export type ArchiveAuditPayload = z.infer<typeof ArchiveAuditPayload>;

// ─── DTO (C-ARC1, literal) ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Una fila de la lista. `title`/`subtitle` los arma cada área con lo que su pantalla ya muestra a ESE actor (el turno:
 * fecha y hora, nunca el paciente si el actor no lo ve; el archivo: su nombre solo para autor/custodio). `archivedAt` es
 * ISO (para el CAS de restaurar se manda tal cual en `expectedArchivedAt`). `archivedByName` = `UserProfile.fullName` de
 * `archivedByUserId` (staff, no PHI) o null. `canRestore=false` ⇒ `blockedReason` con el porqué (C-ARC3: se muestra en
 * lugar del botón).
 */
export type ArchivedRow = {
  kind: ArchiveKind;
  id: string;
  title: string;
  subtitle: string | null;
  archivedAt: string;
  archivedByName: string | null;
  canRestore: boolean;
  blockedReason: string | null;
};

export type ArchivedPage = { rows: ArchivedRow[]; nextCursor: string | null };

/** `getArchivedSummary()`: solo los tipos que el actor ve (con 0 incluidos; la UI esconde los chips en 0). */
export type ArchivedSummary = {
  kinds: { kind: ArchiveKind; count: number }[];
  /** `/pacientes?filter=archived` si el consultorio tiene el módulo de pacientes; si no, null. */
  patientsHref: string | null;
};

/** Lo que devuelve un `archive*` para el toast con [Deshacer] (= `restoreArchived` con este ref). */
export type ArchiveDone = { kind: ArchiveKind; id: string; archivedAt: string };

// ─── Interfaz de un área (C-ARC1, literal) ──────────────────────────────────────────────────────────────────────────

/** C-ARC2: «all» = todos los del consultorio; «own» = los propios (qué es «propio» lo dice cada área, ver `archiveScopeFor`). */
export type ArchiveScope = "all" | "own";

/**
 * Contexto que el núcleo arma UNA vez por request, sin sentencias (las capacidades salen de `actor.membership`), y le
 * pasa a cada área ya con SU alcance. El área filtra con esto en SQL; el `restore` re-chequea el gate en su tx.
 */
export type ArchiveCtx = {
  tenantId: string;
  userId: string;
  /** IAM-4a: null para la Secretaria, Facturación y soporte. Nunca comparar `= null` en SQL («propio» de nadie). */
  practitionerId: string | null;
  scope: ArchiveScope;
  caps: ReadonlySet<Capability>;
  /** `account.owner` (Titular principal): Equipo ve/restaura la membresía del principal solo si es él (C-ARC2). */
  principal: boolean;
  support: boolean;
  now: Date;
};

/** Cursor de keyset (`archivedAt DESC, id DESC`); en la red viaja opaco (`encodeArchiveCursor`). */
export type ArchiveCursor = { at: string; id: string };

/**
 * Cada `lib/archived/<kind>.ts` exporta un `ArchiveArea<kind>`:
 *  - `countSql(ctx)`: un escalar `SELECT count(*) FROM … WHERE "tenantId" = ctx.tenantId AND <archivado> AND <alcance>`
 *    (sin `;`). El núcleo lo envuelve como `(SELECT '<kind>' AS kind, (<sql>)::int AS n)` y une los permitidos con
 *    `UNION ALL` en UNA sentencia (C-ARC1).
 *  - `listInTx(tx, ctx, { cursor, limit })`: UNA sentencia, `ORDER BY "archivedAt" DESC, id DESC`, keyset
 *    `("archivedAt", id) < (cursor.at, cursor.id)`, y **`LIMIT limit + 1`** (la fila de más dice si hay otra página; el
 *    núcleo la recorta y arma `nextCursor`). `archivePageSql` de `lib/archive-internal.ts` arma el keyset y el LIMIT.
 *  - `restore(actor, ref)`: su propia `runWithRls`; re-chequea el gate en la tx, escribe con `restoreStamp()` y CAS,
 *    audita con `auditArchiveInTx` en la misma tx y mapea choques con `mapRestoreConflict` (nunca un 500).
 */
export interface ArchiveArea<K extends ArchiveKind = ArchiveKind> {
  readonly kind: K;
  countSql(ctx: ArchiveCtx): Prisma.Sql;
  listInTx(
    tx: Prisma.TransactionClient,
    ctx: ArchiveCtx,
    page: { cursor: ArchiveCursor | null; limit: typeof ARCHIVE_PAGE_SIZE }
  ): Promise<ArchivedRow[]>;
  restore(actor: Actor, ref: ArchiveRefOf<K>): Promise<ActionResult<{ notice?: string }>>;
}

// ─── Copy (voseo; sin «→»: el ratchet `cf5-path-separators` está en 0) ──────────────────────────────────────────────

export const ARCHIVE_COPY = {
  /** Confirm de «Archivar» (brief BC4). El literal del brief traía «(Configuración → Archivados)»: va con la forma de `pathHintText`. */
  confirmArchive: "Se mueve a Archivados, en Configuración. Lo podés restaurar.",
  archiveAction: "Archivar",
  restoreAction: "Restaurar",
  /** D-ARC-22: toast con [Deshacer] fuera de `/agenda`. */
  archivedToast: "Movido a Archivados.",
  undo: "Deshacer",
  restored: "Restaurado.",
  tabLabel: "Archivados",
  patientsLink: "Pacientes archivados",
  loadMore: "Cargar más",
  empty: "No hay nada archivado.",
  /** C-ARC3 / §G-10: el Titular no ve archivos ajenos. */
  filesNote: "Los archivos de pacientes los ve y restaura solo quien los cargó (o quien quedó a cargo de su historia clínica).",

  invalid: "Datos inválidos.",
  forbidden: "No tenés permiso para ver o restaurar esto.",
  notFound: "No lo encontramos en Archivados. Puede que ya lo hayan restaurado.",
  stale: "Alguien lo cambió mientras mirabas. Volvé a abrir Archivados.",
  /** Esqueleto de W1: el área todavía no tiene su restaurar (lo implementa su dueño en W2). */
  pending: "Todavía no se puede restaurar esto desde Archivados.",
  generic: "No pudimos restaurarlo. Probá de nuevo en un rato.",
  alreadyArchived: "Ya estaba en Archivados.",

  // C-ARC4
  /** (c) Toda alta que use un servicio archivado. */
  serviceArchived: "Ese servicio está en Archivados: restauralo para volver a usarlo.",
  /** (d) Abrir por id un turno archivado (drawer, ICS, link). */
  bookingArchived: "Este turno está en Archivados.",
  /** (d) 23514 de `Booking_archived_check`: reactivar o marcar un turno archivado. */
  bookingRestoreFirst: "Restaurá el turno desde Archivados antes de reactivarlo.",
  /** 23514 de `Insurer_archived_check` (activar una archivada). */
  insurerRestoreFirst: "Restaurá la obra social desde Archivados antes de activarla.",
  /** 23514 de `Membership_archived_check` (habilitar sin desarchivar). */
  membershipRestoreFirst: "Restaurá a la persona desde Archivados antes de habilitarla.",
  /** C-ARC11: `setPlatformUserDisabled(false)` sobre una cuenta archivada. */
  accountRestoreFirst: "Restaurala desde Cuentas archivadas.",
  /** «Particular» no se archiva (D-ARC-8, `Insurer_archived_check`). */
  insurerParticular: "«Particular» no se puede archivar.",

  // C-ARC5 (literal)
  conflictPatientDni: "Hay otro paciente activo con ese DNI. Unificalos o cambiá el DNI antes de restaurar.",
  conflictInsurerName: "Ya hay una obra social activa con ese nombre. Renombrá una de las dos antes de restaurar.",
  conflictTenantDiagnosis: "Ya hay un diagnóstico propio activo con ese nombre.",
  conflictScheduleException: "Ya hay otra excepción ese día: editala.",
  expired: "Ya pasó: no hace falta restaurarlo.",
  /** Alta de una obra social cuyo nombre coincide con una archivada (C-ARC5), con [Restaurar]. */
  insurerExistsArchived: "Ya existe en Archivados: restaurala",
  /** Choque de un único en un tipo sin copy propio en C-ARC5 (no debería pasar: los otros tipos no tienen únicos parciales). */
  conflictGeneric: "Ya hay otro igual activo. Revisalo antes de restaurar.",
} as const;
export type ArchiveCopyKey = keyof typeof ARCHIVE_COPY;

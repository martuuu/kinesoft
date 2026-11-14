import "server-only";
/**
 * BC2 W1 · K-GRANT · núcleo server-only de los permisos de HC (`ClinicalAccessGrant`, M32). Las actions viven en
 * `lib/clinical-grants.ts` ("use server": solo exporta funciones async, AUDIT §5.12); tipos, zod, copy y lógica pura en
 * `lib/clinical-grants-types.ts`.
 *
 * Por qué cada pieza:
 *   - `createClinicalGrantInTx` / `revokeClinicalGrantsInTx` son las ÚNICAS escrituras de la tabla y auditan en la misma
 *     tx (`hc.grant` / `hc.revoke`, entity "Patient" como las evoluciones, payload SOLO con ids: C-HCR5 «sin texto»).
 *     Las exporta para que R-PAT (`setPatientShares` → atajo AUTHOR) y R-PLAN (traspaso de responsable → `PLAN_HANDOFF`,
 *     D-HCR-3) no escriban grants por su cuenta.
 *   - Revocar va en SQL crudo con `GREATEST(<now UTC de la base>, "createdAt")`: el CHECK de M32 exige
 *     `revokedAt >= createdAt` y `createdAt` lo pone Prisma con el reloj de la app (mismo molde que
 *     `revokeExerciseShareInTx`, M27). `revokedAt IS NULL` en el WHERE: el trigger congela lo revocado (P0001) y así
 *     una carrera da 0 filas en vez de un error. Nunca DELETE: el trigger lo rechaza también al owner.
 *   - `custodyAuthorsInTx`, `planTeamInTx`: el «autor o su custodio» de C-HCR5 y el equipo del plan de C-HCR6 resueltos
 *     en UNA sentencia cada uno. (El resolver de lecturas es `lib/clinical-visibility-*`, de K-SCOPE: si algún día
 *     expone el equipo del plan, el integrador puede apuntar `planTeamInTx` ahí; hoy son la misma regla escrita dos
 *     veces y lo anota HCR-K-GRANT-H1.)
 *   - `activeCliniciansInTx`: destinatario «clínico, activo, del consultorio» = `bookablePractitionerWhere` con
 *     `includeDisabledFilter` (membresía aceptada PRACTITIONER u OWNER clinical, sin suspender, usuario habilitado). Es
 *     MÁS estricto que el trigger (que no mira «activo», PA-8): la app es la que corta al suspendido.
 *   - `custodyContentPatientsInTx`: pacientes con HC del profesional que se fue (C-HCR7: un CUSTODY por paciente). La
 *     lista de fuentes es la de «Autor por tipo de registro» del diseño (§C).
 */
import { Prisma } from "@prisma/client";
import { auditInTx } from "@/lib/audit";
import { displayMemberName } from "@/lib/display-name";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import {
  clinicalGrantDbErrorCopy,
  planResponsibleOf,
  type ClinicalGrantPerson,
  type ClinicalGrantRevokeReason,
  type ClinicalGrantScope,
  type ClinicalGrantSource,
} from "@/lib/clinical-grants-types";

type Tx = Prisma.TransactionClient;

// ─── Errores de la base ────────────────────────────────────────────────────────────────────────────────────────────

/** SQLSTATE de un error de Postgres que atraviesa Prisma (mismo parseo que `lib/patient-exercise-shares-internal.ts`). */
function pgErrorCode(e: unknown): string | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (e.meta as { code?: unknown } | undefined)?.code;
    if (typeof meta === "string") return meta;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    const m = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"/.exec(e.message);
    return m?.[1] ?? m?.[2] ?? null;
  }
  return null;
}

/** ¿Es el único parcial de vivos (doble clic / otra pestaña)? El caller reintenta la tx una vez y ve al ganador. */
export function isLiveGrantCollision(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) {
    return false;
  }
  const prismaCode = e instanceof Prisma.PrismaClientKnownRequestError ? e.code : null;
  return prismaCode === "P2002" || pgErrorCode(e) === "23505";
}

/** Error conocido de la base → copy; `null` = desconocido (el caller da el genérico y loguea solo el nombre). */
export function clinicalGrantFailure(e: unknown): string | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) {
    return null;
  }
  const prismaCode = e instanceof Prisma.PrismaClientKnownRequestError ? e.code : null;
  const code = prismaCode === "P2002" ? "P2002" : (pgErrorCode(e) ?? prismaCode);
  return clinicalGrantDbErrorCopy({ code, message: e.message });
}

// ─── Quién puede actuar ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Autores de los que `practitionerId` es custodio VIVO sobre `patientId` (C-HCR7: la custodia es por paciente). Una
 * sentencia; `tenantId` a mano (BYPASSRLS en prod).
 */
export async function custodyAuthorsInTx(
  tx: Tx,
  actor: { tenantId: string; practitionerId: string | null },
  patientId: string
): Promise<Set<string>> {
  // IAM-4a: sin profesional (Secretaria, Facturación, soporte) no hay custodia; nunca `granteePractitionerId = null`.
  const me = actor.practitionerId;
  if (!me) return new Set();
  const rows = await tx.clinicalAccessGrant.findMany({
    where: {
      tenantId: actor.tenantId,
      patientId,
      scope: "CUSTODY",
      granteePractitionerId: me,
      revokedAt: null,
      // ZA-2 (C-HCR7): solo mientras el autor NO atiende (espejo de `custodyAuthorDepartedSql` del resolver).
      author: { NOT: bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
    },
    select: { authorPractitionerId: true },
  });
  return new Set(rows.map((r) => r.authorPractitionerId));
}

/** Profesionales que pueden RECIBIR un permiso (C-HCR5 + C-HCR10), con nombre visible. Una sentencia. */
export async function activeCliniciansInTx(
  tx: Tx,
  tenantId: string,
  ids?: readonly string[]
): Promise<ClinicalGrantPerson[]> {
  const rows = await tx.practitioner.findMany({
    where: {
      ...bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }),
      ...(ids ? { id: { in: [...ids] } } : {}),
    },
    select: { id: true, user: { select: { fullName: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({ practitionerId: r.id, name: displayMemberName(r.user.fullName) }));
}

export type PlanTeam = {
  programId: string;
  patientId: string;
  /** Responsable clínico (o el a cargo si el plan es legacy); null = legacy sin a cargo. */
  responsibleId: string | null;
  /** responsable ∪ grants PLAN vivos ∪ custodio del responsable (C-HCR6). */
  team: Set<string>;
};

/**
 * Plan + su equipo clínico (C-HCR6) en una sentencia. `null` = el plan no existe en este consultorio.
 * El custodio que cuenta es el del RESPONSABLE sobre el paciente del plan (la custodia es por paciente).
 */
export async function planTeamInTx(tx: Tx, tenantId: string, programId: string): Promise<PlanTeam | null> {
  const p = await tx.treatmentProgram.findFirst({
    where: { id: programId, tenantId },
    select: {
      id: true,
      patientId: true,
      practitionerId: true,
      patient: { select: { assignedPractitionerId: true } },
      grants: {
        where: { tenantId, scope: "PLAN", revokedAt: null },
        select: { granteePractitionerId: true },
      },
    },
  });
  if (!p) return null;
  const responsibleId = planResponsibleOf({
    programPractitionerId: p.practitionerId,
    patientAssignedPractitionerId: p.patient.assignedPractitionerId,
  });
  const team = new Set<string>(p.grants.map((g) => g.granteePractitionerId));
  if (responsibleId) {
    team.add(responsibleId);
    for (const c of await custodyAuthorsOfInTx(tx, tenantId, p.patientId, responsibleId)) team.add(c);
  }
  return { programId: p.id, patientId: p.patientId, responsibleId, team };
}

/** Custodios vivos de `authorId` sobre `patientId` (a lo sumo uno: único parcial `custody_live_key`). */
async function custodyAuthorsOfInTx(tx: Tx, tenantId: string, patientId: string, authorId: string): Promise<string[]> {
  const rows = await tx.clinicalAccessGrant.findMany({
    where: {
      tenantId,
      patientId,
      scope: "CUSTODY",
      authorPractitionerId: authorId,
      revokedAt: null,
      // ZA-2 (C-HCR7): solo mientras el autor NO atiende (espejo de `custodyAuthorDepartedSql` del resolver).
      author: { NOT: bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }) },
    },
    select: { granteePractitionerId: true },
  });
  return rows.map((r) => r.granteePractitionerId);
}

// ─── Escrituras (las únicas de la tabla) ───────────────────────────────────────────────────────────────────────────

export type NewClinicalGrant = {
  tenantId: string;
  patientId: string;
  scope: ClinicalGrantScope;
  authorPractitionerId: string;
  granteePractitionerId: string;
  noteId?: string | null;
  fileId?: string | null;
  programId?: string | null;
  source: Exclude<ClinicalGrantSource, "PATIENT_SHARE">;
  actorUserId: string;
};

/** Payload del audit: SOLO ids (C-HCR5 «sin texto»; ni nombres ni contenido). */
function grantAuditPayload(g: {
  id: string;
  scope: string;
  authorPractitionerId: string;
  granteePractitionerId: string;
  noteId: string | null;
  fileId: string | null;
  programId: string | null;
  source?: string;
}): Record<string, unknown> {
  return {
    grantId: g.id,
    scope: g.scope,
    authorPractitionerId: g.authorPractitionerId,
    granteePractitionerId: g.granteePractitionerId,
    ...(g.noteId ? { noteId: g.noteId } : {}),
    ...(g.fileId ? { fileId: g.fileId } : {}),
    ...(g.programId ? { programId: g.programId } : {}),
    ...(g.source ? { source: g.source } : {}),
  };
}

/**
 * Alta de UN grant + `hc.grant` en la misma tx. No pre-chequea el único de vivos (abriría una carrera): el 23505 lo
 * atrapa el caller (`isLiveGrantCollision`) y reintenta. Las reglas de negocio (autor/custodio, destinatario activo)
 * las valida el caller ANTES; el trigger es la red (destinatario que atiende, raíz viva del mismo autor, archivo del
 * mismo autor).
 */
export async function createClinicalGrantInTx(tx: Tx, g: NewClinicalGrant): Promise<{ id: string }> {
  const row = await tx.clinicalAccessGrant.create({
    data: {
      tenantId: g.tenantId,
      patientId: g.patientId,
      scope: g.scope,
      authorPractitionerId: g.authorPractitionerId,
      granteePractitionerId: g.granteePractitionerId,
      noteId: g.noteId ?? null,
      fileId: g.fileId ?? null,
      programId: g.programId ?? null,
      source: g.source,
      createdByUserId: g.actorUserId,
    },
    select: { id: true },
  });
  await auditInTx(tx, {
    tenantId: g.tenantId,
    actorId: g.actorUserId,
    action: "hc.grant",
    entity: "Patient",
    entityId: g.patientId,
    payload: grantAuditPayload({
      id: row.id,
      scope: g.scope,
      authorPractitionerId: g.authorPractitionerId,
      granteePractitionerId: g.granteePractitionerId,
      noteId: g.noteId ?? null,
      fileId: g.fileId ?? null,
      programId: g.programId ?? null,
      source: g.source,
    }),
  });
  return row;
}

export type RevokedGrantRow = {
  id: string;
  patientId: string;
  scope: string;
  authorPractitionerId: string;
  granteePractitionerId: string;
  noteId: string | null;
  fileId: string | null;
  programId: string | null;
  revokedAt: Date;
};

/**
 * Revoca los grants VIVOS con esos ids en este consultorio (una sentencia) y audita `hc.revoke` por cada uno. Devuelve
 * los que efectivamente revocó: un id ya revocado, ajeno o inexistente no vuelve (el caller distingue con su lectura).
 */
export async function revokeClinicalGrantsInTx(
  tx: Tx,
  args: { tenantId: string; ids: readonly string[]; actorUserId: string; reason: ClinicalGrantRevokeReason }
): Promise<RevokedGrantRow[]> {
  if (args.ids.length === 0) return [];
  const rows = await tx.$queryRaw<RevokedGrantRow[]>`
    UPDATE "ClinicalAccessGrant"
       SET "revokedAt" = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), "createdAt"),
           "revokedByUserId" = ${args.actorUserId},
           "revokeReason" = ${args.reason}
     WHERE "id" IN (${Prisma.join([...args.ids])}) AND "tenantId" = ${args.tenantId} AND "revokedAt" IS NULL
    RETURNING "id", "patientId", "scope", "authorPractitionerId", "granteePractitionerId", "noteId", "fileId",
              "programId", "revokedAt"`;
  for (const r of rows) {
    await auditInTx(tx, {
      tenantId: args.tenantId,
      actorId: args.actorUserId,
      action: "hc.revoke",
      entity: "Patient",
      entityId: r.patientId,
      payload: { ...grantAuditPayload(r), reason: args.reason },
    });
  }
  return rows;
}

// ─── Custodia (C-HCR7) ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * BC2 (ZA-2, C-HCR7 + decisión 7): la persona `userId` VUELVE a atender en `tenantId` (reactivar, pasar a un rol que
 * atiende, «¿Atiende?» = sí, aceptar una invitación nueva, subir de plan): su HC deja de ser «de alguien que se fue», así
 * que toda custodia viva sobre ella se revoca con `CUSTODY_ENDED` (un `hc.revoke` por paciente, en la tx del llamador).
 * Sin esto, el Titular suspendía al autor, se transfería su HC (excepción «único que atiende» de `custodySelf`) y lo
 * reactivaba: seguía leyendo la HC de un colega ACTIVO. El resolver además ignora una custodia cuyo autor está activo
 * (`custodyLiveSql`), por si una escritura futura reabre a alguien sin pasar por acá.
 * 1 sentencia si no tiene custodias (el caso de siempre); 2 + audit si tiene.
 */
export async function endCustodyOfReturningAuthorInTx(
  tx: Tx,
  args: { tenantId: string; userId: string; actorUserId: string }
): Promise<number> {
  const live = await tx.clinicalAccessGrant.findMany({
    where: { tenantId: args.tenantId, scope: "CUSTODY", revokedAt: null, author: { tenantId: args.tenantId, userId: args.userId } },
    select: { id: true },
  });
  const revoked = await revokeClinicalGrantsInTx(tx, {
    tenantId: args.tenantId,
    ids: live.map((g) => g.id),
    actorUserId: args.actorUserId,
    reason: "CUSTODY_ENDED",
  });
  return revoked.length;
}

/**
 * (autor, paciente) de todo lo clínico del consultorio, por la regla «Autor por tipo de registro» (§C del diseño):
 * raíces de evolución (las enmiendas heredan de la raíz), archivos, resúmenes, casos de diagnóstico, planes (responsable;
 * legacy = el a cargo), sesiones (autor clínico), campos de texto de turnos con paciente (C-HCR9) y ejercicios
 * compartidos (PA-3: `sharedByUserId` → su Practitioner en este consultorio). `tenantId` a mano en cada rama.
 */
function clinicalContentSql(tenantId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT n."authorPractitionerId" AS pid, n."patientId" AS "patientId" FROM "ClinicalNote" n
     WHERE n."tenantId" = ${tenantId} AND n."amendsNoteId" IS NULL
    UNION SELECT f."authorPractitionerId", f."patientId" FROM "PatientFile" f
     WHERE f."tenantId" = ${tenantId} AND f."authorPractitionerId" IS NOT NULL
    UNION SELECT s."authorPractitionerId", s."patientId" FROM "PatientClinicalSummary" s
     WHERE s."tenantId" = ${tenantId}
    UNION SELECT c."authorId", c."patientId" FROM "ClinicalCase" c
     WHERE c."tenantId" = ${tenantId} AND c."patientId" IS NOT NULL
    UNION SELECT COALESCE(tp."practitionerId", pt."assignedPractitionerId"), tp."patientId" FROM "TreatmentProgram" tp
      JOIN "Patient" pt ON pt."id" = tp."patientId" AND pt."tenantId" = tp."tenantId"
     WHERE tp."tenantId" = ${tenantId} AND COALESCE(tp."practitionerId", pt."assignedPractitionerId") IS NOT NULL
    UNION SELECT se."clinicalAuthorPractitionerId", tp."patientId" FROM "Session" se
      JOIN "TreatmentProgram" tp ON tp."id" = se."programId"
     WHERE tp."tenantId" = ${tenantId} AND se."clinicalAuthorPractitionerId" IS NOT NULL
    UNION SELECT b."practitionerId", b."patientId" FROM "Booking" b
     WHERE b."tenantId" = ${tenantId} AND b."patientId" IS NOT NULL
       AND (b."title" IS NOT NULL OR b."description" IS NOT NULL OR b."notes" IS NOT NULL)
    UNION SELECT pr."id", x."patientId" FROM "PatientExerciseShare" x
      JOIN "Practitioner" pr ON pr."tenantId" = x."tenantId" AND pr."userId" = x."sharedByUserId"
     WHERE x."tenantId" = ${tenantId}`;
}

/** Pacientes con HC de `authorId` (C-HCR7). Una sentencia. */
export async function custodyContentPatientsInTx(tx: Tx, tenantId: string, authorId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ patientId: string }[]>`
    SELECT DISTINCT c."patientId" FROM (${clinicalContentSql(tenantId)}) c
     WHERE c.pid = ${authorId} ORDER BY c."patientId"`;
  return rows.map((r) => r.patientId);
}

/** Conteo de pacientes con HC por autor, solo para `authorIds` (pantalla del Titular: conteos, nunca contenido). */
export async function custodyContentCountsInTx(
  tx: Tx,
  tenantId: string,
  authorIds: readonly string[]
): Promise<Map<string, number>> {
  if (authorIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ pid: string; n: number }[]>`
    SELECT c.pid, count(DISTINCT c."patientId")::int AS n FROM (${clinicalContentSql(tenantId)}) c
     WHERE c.pid IN (${Prisma.join([...authorIds])}) GROUP BY c.pid`;
  return new Map(rows.map((r) => [r.pid, r.n]));
}

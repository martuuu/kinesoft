/**
 * BC2 · HC por registro (M32, ADR-046) · sesión K-SCOPE (W1). La regla del registro (C-HCR2) y sus fragmentos Prisma
 * (C-HCR3), PUROS: sin DB, sin `server-only`, solo `import type` de Prisma. Los fragmentos SQL (`noteVisibleSql`…) viven
 * en `lib/clinical-visibility-internal.ts` (necesitan `Prisma.sql` en runtime) y un test de paridad ([HCR-P1]) los cruza
 * con estos sobre el mismo fixture.
 *
 * C-HCR2 (literal): «visible(R,V) ⇔ clinical.read(V) ∧ módulo ∧ V.practitionerId ≠ null ∧ (autor(R)=V ∨
 * CUSTODY(autor→V) ∨ AUTHOR(autor→V) ∨ grant del registro raíz → V ∨ (R es del plan ∧ V ∈ equipo)). Ni el rol ni
 * `sharedPatientView` suman nada. Enmiendas, revisiones y documentos heredan de la raíz.»
 *
 * Cómo se usa (los R-* de W2):
 *   1. `const scope = await loadClinicalScope(tx, actor, patientIds)` (1 sentencia, también para 50 pacientes);
 *   2. listas: `where: { AND: [<lo tuyo>, noteVisibleWhere(scope)] }` — SIEMPRE dentro de `AND`: los fragmentos traen
 *      su propio `AND`/`OR` y un spread pisaría el tuyo;
 *   3. proyecciones (texto de un turno, notas de una sesión): `clinicalVisible(scope, ref)` y `nullIfHidden` → el PHI se
 *      nulifica en el server (C-HCR3), nunca en el cliente.
 * Integridad ≠ proyección (C-HCR4): un chequeo que CUENTA («tiene evolución») no pasa por acá; cuenta todo y responde
 * con copy genérico.
 */
import type { Prisma } from "@prisma/client";
import type { TenantModule } from "@/lib/tenant-modules";
import type {
  ClinicalGrantScope,
  ClinicalRecordKind,
  ClinicalRecordRef,
  ClinicalScope,
  ClinicalScopeRow,
  VisibleSet,
} from "@/lib/clinical-visibility-types";

/**
 * El «∧ módulo» de C-HCR2, por tipo de registro. Solo donde el módulo es inequívoco y su lector YA lo exige hoy
 * (`clinicalNoteGateInTx` cierra todo sin `evoluciones`; `listPatientExerciseShares` devuelve vacío sin `ejercicios`):
 * así el resolver no le esconde nada a ningún lector que hoy lo muestra. El resto (`null`) lo gatea su lector con su
 * propio módulo (planes/sesiones/diagnostico), que varía según la pantalla (Seguimiento = `sesiones`, Planes = `planes`).
 */
export const CLINICAL_RECORD_MODULE: Readonly<Record<ClinicalRecordKind, TenantModule | null>> = {
  note: "evoluciones",
  file: null,
  summary: null,
  case: null,
  bookingText: null,
  planClinical: null,
  exerciseShare: "ejercicios",
  looseEva: null,
};

const GRANT_SCOPES: ReadonlySet<string> = new Set<ClinicalGrantScope>(["AUTHOR", "NOTE", "FILE", "PLAN", "CUSTODY"]);

type ScopeBase = Pick<ClinicalScope, "tenantId" | "viewerUserId" | "viewerPractitionerId" | "canRead" | "modules">;

/**
 * Normaliza la base: sin `clinical.read` o sin profesional no hay lector (C-HCR10: Secretaria, Facturación, Titular sin
 * agenda y soporte). `canRead` y `viewerPractitionerId` quedan atados: nunca uno sin el otro.
 */
function normalizeBase(base: ScopeBase): ScopeBase {
  const pid = typeof base.viewerPractitionerId === "string" && base.viewerPractitionerId.length > 0 ? base.viewerPractitionerId : null;
  const canRead = base.canRead && pid !== null;
  return { ...base, canRead, viewerPractitionerId: canRead ? pid : null };
}

/** Scope sin ningún paciente (no lector, o lista vacía). `loadClinicalScope` lo devuelve SIN ir a la base. */
export function emptyClinicalScope(base: ScopeBase): ClinicalScope {
  return { ...normalizeBase(base), patients: new Map() };
}

const set = (xs: readonly string[] | null | undefined): ReadonlySet<string> => new Set((xs ?? []).filter((x) => typeof x === "string" && x.length > 0));

/**
 * Arma el scope desde las filas de la sentencia única (pura: la testea el unit sin base). Un no lector queda vacío aunque
 * vengan filas (defensa: el internal ni siquiera consulta). `authors` siempre incluye al actor.
 */
export function buildClinicalScope(base: ScopeBase, rows: readonly ClinicalScopeRow[]): ClinicalScope {
  const b = normalizeBase(base);
  const patients = new Map<string, VisibleSet>();
  if (!b.canRead || b.viewerPractitionerId === null) return { ...b, patients };
  const me = b.viewerPractitionerId;
  for (const r of rows) {
    const authorGrantsFrom = set(r.authorGrantors);
    const custodyOf = set(r.custodyGrantors);
    const authors = new Set<string>([me, ...authorGrantsFrom, ...custodyOf]);
    const team = set(r.teamProgramIds);
    patients.set(r.patientId, {
      patientId: r.patientId,
      assignedPractitionerId: r.assignedPractitionerId ?? null,
      authors,
      custodyOf,
      authorGrantsFrom,
      authorUserIds: new Set<string>([b.viewerUserId, ...set(r.authorUserIds)]),
      noteIds: set(r.noteIds),
      fileIds: set(r.fileIds),
      teamProgramIds: team,
      readProgramIds: new Set<string>([...team, ...set(r.readProgramIds)]),
      liveGrantScopes: new Set((r.liveGrantScopes ?? []).filter((s): s is ClinicalGrantScope => GRANT_SCOPES.has(s))),
    });
  }
  return { ...b, patients };
}

/** ¿El tipo de registro se puede leer en este scope? (`clinical.read` ∧ profesional ∧ módulo). */
export function kindReadable(scope: ClinicalScope, kind: ClinicalRecordKind): boolean {
  if (!scope.canRead || scope.viewerPractitionerId === null) return false;
  const m = CLINICAL_RECORD_MODULE[kind];
  return m === null || scope.modules.has(m);
}

const has = (s: ReadonlySet<string>, v: string | null | undefined): boolean => typeof v === "string" && v.length > 0 && s.has(v);

/**
 * La regla del registro (C-HCR2), pura. `false` ante cualquier duda: paciente fuera del scope, autor nulo, módulo
 * apagado, actor no lector. Ni el rol ni `sharedPatientView` aparecen acá a propósito.
 */
export function clinicalVisible(scope: ClinicalScope, r: ClinicalRecordRef): boolean {
  if (!kindReadable(scope, r.kind)) return false;
  const me = scope.viewerPractitionerId!;
  if (r.kind === "case" && r.patientId === null) return r.authorPractitionerId === me; // caso sin asignar: solo su autor
  const vs = r.patientId === null ? undefined : scope.patients.get(r.patientId);
  if (!vs) return false;
  switch (r.kind) {
    case "note":
      return has(vs.authors, r.rootAuthorPractitionerId) || has(vs.noteIds, r.rootId);
    case "file":
      return has(vs.authors, r.authorPractitionerId) || has(vs.fileIds, r.fileId);
    case "summary":
    case "case":
      return has(vs.authors, r.authorPractitionerId);
    case "bookingText":
      return has(vs.authors, r.bookingPractitionerId);
    case "planClinical":
      return has(vs.readProgramIds, r.programId) || has(vs.authors, r.sessionAuthorPractitionerId);
    case "exerciseShare":
      return has(vs.authorUserIds, r.sharedByUserId);
    case "looseEva":
      return has(vs.authors, vs.assignedPractitionerId);
  }
}

/** Nulifica en el server lo que el scope no deja ver (C-HCR3: «el PHI se nulifica en el server»). */
export function nullIfHidden<T>(visible: boolean, value: T): T | null {
  return visible ? value : null;
}

/** ¿Soy equipo de ese plan? (C-HCR6: escribo lo clínico, confirmo al suplente, lo comparto). */
export function isPlanTeam(scope: ClinicalScope, patientId: string, programId: string): boolean {
  if (!scope.canRead) return false;
  return has(scope.patients.get(patientId)?.teamProgramIds ?? new Set(), programId);
}

/** ¿Soy custodio de ese autor sobre ese paciente? (C-HCR7: anular/enmendar lo ajeno, compartir lo de quien se fue.) */
export function isCustodianOf(scope: ClinicalScope, patientId: string, authorPractitionerId: string | null | undefined): boolean {
  if (!scope.canRead) return false;
  return has(scope.patients.get(patientId)?.custodyOf ?? new Set(), authorPractitionerId);
}

/** ¿Tengo algún grant vivo sobre el paciente? (C-HCR1: da `full` de DATOS; lo consume K-VIS si quiere el scope.) */
export function hasLiveGrant(scope: ClinicalScope, patientId: string): boolean {
  return (scope.patients.get(patientId)?.liveGrantScopes.size ?? 0) > 0;
}

/** El scope de una sesión de un plan (notas, rpe, dolor, EVA de la sesión, notas de ejercicio). */
export function sessionClinicalVisible(
  scope: ClinicalScope,
  s: { patientId: string; programId: string; clinicalAuthorPractitionerId?: string | null }
): boolean {
  return clinicalVisible(scope, { kind: "planClinical", patientId: s.patientId, programId: s.programId, sessionAuthorPractitionerId: s.clinicalAuthorPractitionerId });
}

/** Texto de un turno con paciente (C-HCR9: del profesional del turno ∪ AUTHOR/CUSTODY de él). */
export function bookingTextVisible(scope: ClinicalScope, b: { patientId: string; practitionerId: string | null }): boolean {
  return clinicalVisible(scope, { kind: "bookingText", patientId: b.patientId, bookingPractitionerId: b.practitionerId });
}

// ─── Fragmentos Prisma (C-HCR3). Cada uno se combina con `AND: [...]`, nunca con spread. ────────────────────────────

/** No matchea nada (Prisma 5 lo resuelve sin ir a la base). */
const NONE_ID = { id: { in: [] as string[] } };

/** Autores EXTRA (≠ yo) por paciente, para los pares (paciente, autor). Yo cuento en todos los pacientes del scope. */
function extraAuthorPairs(scope: ClinicalScope): Array<{ patientId: string; authors: string[] }> {
  const me = scope.viewerPractitionerId;
  const out: Array<{ patientId: string; authors: string[] }> = [];
  for (const vs of scope.patients.values()) {
    const extra = [...vs.authors].filter((a) => a !== me).sort();
    if (extra.length > 0) out.push({ patientId: vs.patientId, authors: extra });
  }
  return out;
}

const patientIdsOf = (scope: ClinicalScope): string[] => [...scope.patients.keys()].sort();
const unionIds = (scope: ClinicalScope, pick: (v: VisibleSet) => ReadonlySet<string>): string[] =>
  [...new Set([...scope.patients.values()].flatMap((v) => [...pick(v)]))].sort();

/**
 * Raíz visible (autor ∈ autores del paciente ∨ grant NOTE sobre ella). Para `PatientDocument` (siempre de una raíz) y
 * como pieza de `noteVisibleWhere`. Sin la parte de enmiendas: sobre una enmienda evalúa SU autor, no el de la raíz.
 */
export function noteRootVisibleWhere(scope: ClinicalScope): Prisma.ClinicalNoteWhereInput {
  if (!kindReadable(scope, "note") || scope.patients.size === 0) return NONE_ID;
  const or: Prisma.ClinicalNoteWhereInput[] = [{ authorPractitionerId: scope.viewerPractitionerId! }];
  for (const p of extraAuthorPairs(scope)) or.push({ patientId: p.patientId, authorPractitionerId: { in: p.authors } });
  const noteIds = unionIds(scope, (v) => v.noteIds);
  if (noteIds.length > 0) or.push({ id: { in: noteIds } });
  return { AND: [{ patientId: { in: patientIdsOf(scope) } }, { OR: or }] };
}

/** Raíz o enmienda visible: la enmienda hereda de su raíz (C-HCR2). */
export function noteVisibleWhere(scope: ClinicalScope): Prisma.ClinicalNoteWhereInput {
  if (!kindReadable(scope, "note") || scope.patients.size === 0) return NONE_ID;
  const root = noteRootVisibleWhere(scope);
  return {
    OR: [
      { AND: [{ amendsNoteId: null }, root] },
      { AND: [{ amendsNoteId: { not: null } }, { amends: { is: root } }] },
    ],
  };
}

/** Revisiones: heredan de su nota (que a su vez hereda de la raíz si es enmienda). */
export function noteRevisionVisibleWhere(scope: ClinicalScope): Prisma.ClinicalNoteRevisionWhereInput {
  if (!kindReadable(scope, "note") || scope.patients.size === 0) return NONE_ID;
  return { note: { is: noteVisibleWhere(scope) } };
}

/** Documentos compartidos al portal: heredan de su raíz. El PORTAL no pasa por acá (C-HCR10, §5.59). */
export function documentVisibleWhere(scope: ClinicalScope): Prisma.PatientDocumentWhereInput {
  if (!kindReadable(scope, "note") || scope.patients.size === 0) return NONE_ID;
  return { note: { is: noteRootVisibleWhere(scope) } };
}

/** Archivos: autor ∈ autores del paciente ∨ grant FILE. Autor NULL = nadie en la app (PA-13). */
export function fileVisibleWhere(scope: ClinicalScope): Prisma.PatientFileWhereInput {
  if (!kindReadable(scope, "file") || scope.patients.size === 0) return NONE_ID;
  const or: Prisma.PatientFileWhereInput[] = [{ authorPractitionerId: scope.viewerPractitionerId! }];
  for (const p of extraAuthorPairs(scope)) or.push({ patientId: p.patientId, authorPractitionerId: { in: p.authors } });
  const fileIds = unionIds(scope, (v) => v.fileIds);
  if (fileIds.length > 0) or.push({ id: { in: fileIds } });
  return { AND: [{ patientId: { in: patientIdsOf(scope) } }, { OR: or }] };
}

/** Resúmenes por autor («Mi diagnóstico»): solo por autor (no hay grant de registro sobre un resumen). */
export function summaryVisibleWhere(scope: ClinicalScope): Prisma.PatientClinicalSummaryWhereInput {
  if (!kindReadable(scope, "summary") || scope.patients.size === 0) return NONE_ID;
  const or: Prisma.PatientClinicalSummaryWhereInput[] = [{ authorPractitionerId: scope.viewerPractitionerId! }];
  for (const p of extraAuthorPairs(scope)) or.push({ patientId: p.patientId, authorPractitionerId: { in: p.authors } });
  return { AND: [{ patientId: { in: patientIdsOf(scope) } }, { OR: or }] };
}

/** Casos de Diagnóstico de pacientes del scope (`authorId`). Los casos SIN paciente son solo de su autor (fuera de acá). */
export function caseVisibleWhere(scope: ClinicalScope): Prisma.ClinicalCaseWhereInput {
  if (!kindReadable(scope, "case") || scope.patients.size === 0) return NONE_ID;
  const or: Prisma.ClinicalCaseWhereInput[] = [{ authorId: scope.viewerPractitionerId! }];
  for (const p of extraAuthorPairs(scope)) or.push({ patientId: p.patientId, authorId: { in: p.authors } });
  return { AND: [{ patientId: { in: patientIdsOf(scope) } }, { OR: or }] };
}

/** Ejercicios compartidos (D-HCR-6, lado del equipo): `sharedByUserId` ∈ usuarios de los autores visibles (PA-3). */
export function exerciseShareVisibleWhere(scope: ClinicalScope): Prisma.PatientExerciseShareWhereInput {
  if (!kindReadable(scope, "exerciseShare") || scope.patients.size === 0) return NONE_ID;
  const or: Prisma.PatientExerciseShareWhereInput[] = [{ sharedByUserId: scope.viewerUserId }];
  for (const vs of scope.patients.values()) {
    const extra = [...vs.authorUserIds].filter((u) => u !== scope.viewerUserId).sort();
    if (extra.length > 0) or.push({ patientId: vs.patientId, sharedByUserId: { in: extra } });
  }
  return { AND: [{ patientId: { in: patientIdsOf(scope) } }, { OR: or }] };
}

/**
 * Sesiones cuya parte CLÍNICA veo (notas, rpe, dolor, EVA, notas de ejercicio): plan que leo (equipo ∪ AUTHOR del
 * responsable) ∨ soy (o veo por AUTHOR/CUSTODY) al autor clínico de la sesión. Es para LISTAR lo clínico (la timeline);
 * la parte OPERATIVA de una sesión (fecha, índice, cuota) no se filtra con esto: se proyecta con `sessionClinicalVisible`.
 */
export function sessionClinicalVisibleWhere(scope: ClinicalScope): Prisma.SessionWhereInput {
  if (!kindReadable(scope, "planClinical") || scope.patients.size === 0) return NONE_ID;
  const or: Prisma.SessionWhereInput[] = [{ clinicalAuthorPractitionerId: scope.viewerPractitionerId! }];
  const programIds = unionIds(scope, (v) => v.readProgramIds);
  if (programIds.length > 0) or.push({ programId: { in: programIds } });
  for (const p of extraAuthorPairs(scope)) {
    or.push({ program: { is: { patientId: p.patientId } }, clinicalAuthorPractitionerId: { in: p.authors } });
  }
  return { AND: [{ program: { is: { patientId: { in: patientIdsOf(scope) } } } }, { OR: or }] };
}

/** Pares (paciente, autor) extra, en dos arrays paralelos: los usa el SQL (`unnest`) del internal. */
export function extraAuthorArrays(scope: ClinicalScope): { patientIds: string[]; authorIds: string[] } {
  const patientIds: string[] = [];
  const authorIds: string[] = [];
  for (const p of extraAuthorPairs(scope)) {
    for (const a of p.authors) {
      patientIds.push(p.patientId);
      authorIds.push(a);
    }
  }
  return { patientIds, authorIds };
}

/** Ids del scope que usan los fragmentos SQL (mismo orden y contenido que los Prisma: lo fija [HCR-P1]). */
export function scopeSqlInputs(scope: ClinicalScope): {
  patientIds: string[];
  noteIds: string[];
  fileIds: string[];
  readProgramIds: string[];
  pairs: { patientIds: string[]; authorIds: string[] };
} {
  return {
    patientIds: patientIdsOf(scope),
    noteIds: unionIds(scope, (v) => v.noteIds),
    fileIds: unionIds(scope, (v) => v.fileIds),
    readProgramIds: unionIds(scope, (v) => v.readProgramIds),
    pairs: extraAuthorArrays(scope),
  };
}

import "server-only";

/**
 * BC1 · IMP-COMMIT: «Confirmar importación» por tramos, dentro de la tx del caller (`runWithRls`, 20 s).
 *
 * C-IMP5 (literal): §B.7 de `wip-20/bc-design-imp.md` + «Orden de locks: `kinesoft:pimport:<tenant>` → filas Patient por
 * id. Nunca locks de agenda.» §B.7: «Confirmar por tramos: el cliente llama en loop `commitPatientImportChunk(batchId,
 * expectedVersion)`. Cada llamada = una tx `runWithRls` (timeout 20 s) que corta a 250 filas u 8 s; reanudable y
 * repetible. Las obras sociales se crean antes, una vez, en su tx (`ON CONFLICT (tenantId,name) DO NOTHING`). En cada tx:
 *   1. lock `kinesoft:pimport:<tenantId>`; 2. próximas unidades `PENDING`; 3. re-chequeo contra la base (DNI
 *   normalizado, externalId, archivado); 4. pacientes matcheados `FOR UPDATE` ordenados por id; 5. altas con
 *   `createManyAndReturn({ skipDuplicates })` con los `plannedPatientId` y `createdAt = updatedAt = T`; lo que la base
 *   saltea porque alguien cargó el mismo DNI → `NEEDS_REVIEW`; 6. coberturas; 7. completar solo vacíos: `UPDATE … SET
 *   f = $v WHERE f IS NULL`; un teléfono/email distinto va a «Otros»; `externalSource/Id` si están vacíos; 8. reactivar;
 *   9. staging `APPLIED` con `appliedAt = T` + audit.
 *   - Nunca escribe `notes`, `diagnosis*`, HC ni la asignación de existentes. Sin campana ni push por paciente.
 *     ⤷ Enmienda CF6d (C-QF-IMP5, literal): «Nunca escribe `notes`, `diagnosis*` ni HC; escribe `officeNote` **solo si
 *       está vacía**, desde `PatientImportRow.note`, con sello = (T, el que importa)». Ver «Nota del consultorio» abajo.
 *   - Asignación: el profesional elegido (validado con `bookablePractitionerWhere` en cada tramo) o `NULL` +
 *     `autoAssignOnFirstBooking = true`.
 *   - `COMMITTED` cuando no quedan `PENDING`/`NEEDS_REVIEW`; `undoUntil = committedAt + 7 días`.»
 * C-IMP7 (literal): «Al importar se elige UN profesional para todas las filas O «Consultorio común». La auto-asignación
 * al primer turno vale SOLO para importados que quedaron en «Consultorio común» (`autoAssignOnFirstBooking`); los que
 * el consultorio dejó comunes a propósito (CF2) siguen comunes. Lo hace el trigger `Booking_import_autoassign`; ninguna
 * sesión toca `lib/bookings.ts`.»
 *
 * Cómo se lee el staging (contrato con IMP-UP, `wip-20/bc1-handoffs.md` «IMP-COMMIT (W2) → IMP-UP»):
 *   - `data = { row, unit (solo líder), suggested, related (solo líder) }`. El tramo SUMA `appliedCoverage` (la huella de
 *     la cobertura que creó, o `null`) en la primera fila de cada paciente CREADO: la lee el deshacer.
 *   - Una unidad es lo que se decide junta; el tramo arma «destinos» (crear / completar / reactivar) por unidad:
 *     · NEW / MERGED sin decisión → un paciente con `unit` (si están todas sus filas) o con las filas que quedan
 *       unificadas de nuevo (si alguna se separó o se descartó).
 *     · «Separar» (SPLIT) → un paciente por fila, con su propio `plannedPatientId`. Si su DNI es el del grupo (los
 *       unificados por DNI), entra SIN DNI: dos fichas activas con el mismo DNI no pueden existir y «separar» dice
 *       «es otra persona» (decisión de sesión IMP-COMMIT-D1, igual que «crear el otro sin DNI» de C-IMP4).
 *     · Conflicto del archivo (DNI_NAME_FILE / DOB_FILE): las filas KEEP se unifican DE NUEVO desde su `row` (nunca
 *       `unit`, que suma contactos de las dos personas: INT-W1 ⏳1) y van contra la base como un FILL más (rec. de
 *       IMP-CLS); cada NO_DNI es un paciente sin DNI. Las que volvieron de una revisión (llevan `NEEDS_REVIEW_*`) eran
 *       el grupo KEEP: siguen juntas.
 *     · Conflicto contra la base: NO_DNI → alta sin DNI; SAME_PERSON → completar vacíos del matcheado (si está
 *       archivado, se reactiva y se completa: «Reactivar y completar vacíos»); REACTIVATE → ídem.
 *     · NODNI_DOUBT: CREATE → alta; SAME_PERSON contra la base → completar; SAME_PERSON contra OTRA unidad del archivo
 *       (`data.related`) → completar el paciente que esa unidad terminó siendo. Esas unidades van al FINAL (la otra
 *       tiene que estar aplicada antes).
 *     · FILL / SAME → completar; REACTIVATE → reactivar (pisa o completa según `reimportMode`, D-IMP-1; no reescribe
 *       `importBatchId`: INT-W1 ⏳6).
 *   - NEEDS_REVIEW deja `matchPatientId` = la ficha que frenó, `conflict` = `DNI_NAME_DB` (o `ARCHIVED` si la que frenó
 *     está archivada a mano) y suma `NEEDS_REVIEW_DUP_DNI` (alguien cargó ese DNI) o `NEEDS_REVIEW_CHANGED` (la ficha
 *     de la vista previa cambió). IMP-UP las devuelve a PENDING con NO_DNI / DISCARD / SAME_PERSON.
 *   - `version`: el tramo NO la sube (dos pestañas con la misma versión se serializan con el lock y siguen); sí al
 *     pasar a COMMITTED (es un cambio de estado).
 *
 * Carrera con un alta a mano (`createPatient`) del mismo DNI: el re-chequeo del paso 3 ve lo comiteado; lo que entra
 * DESPUÉS de ese SELECT y antes del INSERT lo frena el único parcial de M30 → `ON CONFLICT DO NOTHING` (sin destino:
 * TODOS los únicos, también los de expresión y parciales, son árbitros) lo saltea, y el id que no volvió de
 * `createManyAndReturn` pasa a NEEDS_REVIEW con la ficha que lo ocupó. Nunca un P2002 que tire el tramo entero.
 *
 * Orden de locks del tramo: advisory del import → lote `FOR UPDATE` → pacientes `FOR UPDATE` por id (de a ≤ 50
 * unidades: el corte de 8 s se mira entre bloques). Las actions de IMP-UP toman solo el lote; el deshacer y la purga,
 * el advisory primero: nadie toma en orden inverso.
 *
 * «Nota del consultorio» (CF6d, C-QF-IMP5 + C-QF-NOTE1; M40, ADR-055). Nota INTERNA y no clínica (`Patient.officeNote`):
 * el import es, con `setPatientOfficeNote`, el único que la escribe, y siempre junto con su sello.
 *   - Nota de cada destino = la primera no nula de SUS filas por `rowNumber` (`officeNoteForRows`): MERGED → la de menor
 *     número; SPLIT / NO_DNI / KEEP → cada destino tiene sus filas, así que cada una la suya. Las filas DISCARD y ERROR
 *     salen en `planUnit.skipped` y nunca llegan a un destino: no escriben.
 *   - Altas: en el mismo `createManyAndReturn`, con sello (T, el que importa).
 *   - Existentes (FILL, SAME, REACTIVATE, SAME_PERSON, KEEP contra la base y OVERWRITE): en el MISMO UPDATE de la ficha,
 *     `COALESCE("officeNote", $n)` y el sello con `CASE WHEN "officeNote" IS NULL` (en el SET de Postgres la columna es el
 *     valor VIEJO): aunque la foto bajo lock se equivocara, una nota con texto no se pisa. Una nota NULL con sello
 *     («Borrada por X») está vacía: se escribe y el sello pasa a ser el del import (CHECK `Patient_officeNote_stamp_check`).
 *   - Si la ficha ya tenía OTRA nota, queda la suya y las filas del destino que traían nota suman `NOTE_KEPT` (el aviso
 *     del reporte; QF-COMMIT-D1). Con el MISMO texto no hay nada que avisar.
 *   - Un SAME con nota para escribir hace UPDATE (mueve `updatedAt`, como las coberturas) y cuenta como «completó vacíos».
 *   - Audit `patient.officeNote.update {length, cleared:false, source:"import", batchId}` por ficha escrita (`length` en
 *     code points, como el CHECK), NUNCA el texto; `patient.import.fill` / `.reactivate` suman "officeNote" a `fields`.
 *
 * PHI: audit y logs solo con ids, nombres de CAMPO y conteos.
 */
import { Prisma } from "@prisma/client";
import { auditInTx } from "@/lib/audit";
import { matchKey } from "@/lib/catalog/normalize";
import { findActivePayer } from "@/lib/catalog-validate";
import { enableInsurerForPractitioners } from "@/lib/agenda-defaults";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { MAX_EXTRA_CONTACTS, namesCompatible, patientDniNorm } from "@/lib/patient-import/classify";
import { isNoCoverageName } from "@/lib/patient-import/insurers";
import { birthDateToUtc, nameKey, nameKeyTokens, phoneMatchKey } from "@/lib/patient-import/normalize";
import { reimportMode, undoUntilFor } from "@/lib/patient-import/undo-logic";
import { importRelationsOf, lockPatientImport } from "@/lib/patient-import-undo-internal";
import { readStoredCounts, readStoredInsurerMap, type StoredRowData } from "@/lib/patient-import-stage-internal";
import {
  COMMIT_CHUNK_BUDGET_MS,
  COMMIT_CHUNK_UNITS,
  type CommitChunkResult,
  type PrepareInsurersResult,
} from "@/lib/patient-import-commit-types";
import { NOTE_KEPT_WARNING } from "@/lib/patient-import/types";
import type {
  ExternalSource,
  FillField,
  ImportConflict,
  ImportCoverage,
  ImportDecision,
  ImportPhone,
  ImportRowKind,
  ImportRowStatus,
  InsurerMap,
  NormalizedRow,
} from "@/lib/patient-import/types";

type Tx = Prisma.TransactionClient;

/** Unidades por bloque dentro del tramo: entre bloques se mira el reloj (corte de 8 s). */
export const COMMIT_BLOCK_UNITS = 50;

const REVIEW_DUP = "NEEDS_REVIEW_DUP_DNI";
const REVIEW_CHANGED = "NEEDS_REVIEW_CHANGED";

// ── Staging ─────────────────────────────────────────────────────────────────

export type StagedRow = {
  rowNumber: number;
  unitKey: string;
  kind: ImportRowKind;
  conflict: ImportConflict | null;
  decision: ImportDecision | null;
  matchPatientId: string | null;
  plannedPatientId: string;
  warnings: string[];
  status: ImportRowStatus;
  data: StoredRowData | null;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `data` de la fila → `StoredRowData` (o null si no trae la fila normalizada: el tramo no crea con eso). */
export function readRowData(json: Prisma.JsonValue): StoredRowData | null {
  if (!isObj(json) || !isObj(json.row)) return null;
  const row = json.row as unknown as NormalizedRow;
  if (typeof row.firstName !== "string" || typeof row.lastName !== "string" || !Array.isArray(row.phones)) return null;
  return {
    row,
    unit: isObj(json.unit) ? (json.unit as unknown as NormalizedRow) : null,
    suggested: typeof json.suggested === "string" ? (json.suggested as ImportDecision) : null,
    related: typeof json.related === "string" ? json.related : null,
  };
}

// ── Planificación (pura) ────────────────────────────────────────────────────

/** Qué espera encontrar el tramo en la ficha matcheada (lo vio la vista previa; se re-chequea bajo lock). */
export type ExistingExpect = "active" | "undo_archived" | "any";

export type PlannedTarget =
  | {
      type: "create";
      rows: number[];
      patientId: string;
      data: NormalizedRow;
      /** Alta sin DNI (NO_DNI, «Separar» del mismo DNI). */
      dropDni: boolean;
      /** Grupo KEEP de un conflicto del archivo: todavía no se miró contra la base; un DNI ocupado se resuelve. */
      resolveDni: boolean;
    }
  | {
      type: "existing";
      rows: number[];
      patientId: string;
      data: NormalizedRow;
      expect: ExistingExpect;
      /** false cuando el consultorio dijo «es la misma persona» (el nombre ya se sabía distinto). */
      checkName: boolean;
      /** `reimport` = REACTIVATE de un «Import deshecho»: pisa o completa según `reimportMode` (D-IMP-1). */
      mode: "fill" | "reimport";
    }
  | { type: "related"; rows: number[]; relatedUnitKey: string; data: NormalizedRow }
  | { type: "review"; rows: number[]; matchPatientId: string | null; conflict: ImportConflict; warning: string | null };

export type UnitPlan = { skipped: number[]; targets: PlannedTarget[] };

const covKey = (c: ImportCoverage) => `${matchKey(c.insurerName)}|${c.planName ?? ""}|${c.memberId ?? ""}`;

/**
 * Re-unifica filas de una misma persona cuando la unidad ya no está entera (una fila se separó o se descartó) o es el
 * grupo KEEP de un conflicto del archivo. Mismas reglas que `buildData` de classify.ts (no exportado): el nombre de la
 * fila con más palabras; DNI, nacimiento y sexo de la primera que los tenga; contactos sumados sin repetir por clave
 * (principal + ≤ 5); coberturas sumadas (la primera se importa).
 */
export function mergeRows(rows: readonly NormalizedRow[]): NormalizedRow {
  const sorted = [...rows].sort((a, b) => a.rowNumber - b.rowNumber);
  let nameFrom = sorted[0];
  let nameSize = nameKeyTokens(nameFrom.firstName, nameFrom.lastName).length;
  for (const r of sorted) {
    const n = nameKeyTokens(r.firstName, r.lastName).length;
    if (n > nameSize) {
      nameFrom = r;
      nameSize = n;
    }
  }
  const phones: ImportPhone[] = [];
  const phoneSeen = new Set<string>();
  const emails: string[] = [];
  const coverages: ImportCoverage[] = [];
  const covSeen = new Set<string>();
  const warnings: NormalizedRow["warnings"] = [];
  for (const r of sorted) {
    for (const p of r.phones) {
      if (phoneSeen.has(p.key) || phones.length > MAX_EXTRA_CONTACTS) continue;
      phoneSeen.add(p.key);
      phones.push(p);
    }
    for (const e of r.emails) {
      const v = e.toLowerCase();
      if (emails.includes(v) || emails.length > MAX_EXTRA_CONTACTS) continue;
      emails.push(v);
    }
    for (const c of r.coverages) {
      const k = covKey(c);
      if (covSeen.has(k)) continue;
      covSeen.add(k);
      coverages.push(c);
    }
    for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
  }
  const firstOf = <T>(f: (r: NormalizedRow) => T | null): T | null => {
    for (const r of sorted) {
      const v = f(r);
      if (v !== null && v !== undefined) return v;
    }
    return null;
  };
  return {
    rowNumber: sorted[0].rowNumber,
    firstName: nameFrom.firstName,
    lastName: nameFrom.lastName,
    nameKey: nameFrom.nameKey || nameKey(nameFrom.firstName, nameFrom.lastName),
    documentId: firstOf((r) => patientDniNorm(r.documentId)),
    dateOfBirth: firstOf((r) => r.dateOfBirth),
    sex: firstOf((r) => r.sex),
    phones,
    emails,
    coverages,
    externalId: firstOf((r) => r.externalId),
    warnings,
  };
}

const reviewed = (r: StagedRow) => r.warnings.some((w) => w === REVIEW_DUP || w === REVIEW_CHANGED);

/**
 * C-QF-IMP5: la nota de un destino = la primera no nula de sus filas por `rowNumber` (MERGED: la de menor número;
 * SPLIT / NO_DNI / KEEP: cada destino lleva solo sus filas). `noteByRow` trae la nota de staging de cada fila (ya
 * normalizada por `setImportRowNote`; el CHECK de M40 en `PatientImportRow.note` es el mismo que el de `Patient`).
 */
export function officeNoteForRows(rows: readonly number[], noteByRow: ReadonlyMap<number, string | null>): string | null {
  for (const n of [...rows].sort((a, b) => a - b)) {
    const note = noteByRow.get(n) ?? null;
    if (note !== null) return note;
  }
  return null;
}

/** `length` del audit en code points (lo que cuenta el CHECK con `char_length`), nunca el texto. */
const noteLength = (note: string) => [...note].length;

/**
 * Destinos de UNA unidad a partir de TODAS sus filas (cualquier estado: la líder lleva `unit`/`related` aunque ya se
 * haya aplicado). Solo planifica las `PENDING`. Puro: el re-chequeo contra la base viene después.
 */
export function planUnit(unitRows: readonly StagedRow[]): UnitPlan {
  const all = [...unitRows].sort((a, b) => a.rowNumber - b.rowNumber);
  const lead = all[0];
  const live = all.filter((r) => r.status === "PENDING");
  const skipped = live.filter((r) => r.kind === "ERROR" || r.decision === "DISCARD").map((r) => r.rowNumber);
  const rest = live.filter((r) => r.kind !== "ERROR" && r.decision !== "DISCARD");
  const targets: PlannedTarget[] = [];
  if (rest.length === 0) return { skipped, targets };

  const kind = lead.kind;
  const conflict = lead.conflict;
  const fileConflict = kind === "CONFLICT" && (conflict === "DNI_NAME_FILE" || conflict === "DOB_FILE");
  const review = (rows: StagedRow[], warning: string | null = REVIEW_CHANGED) =>
    targets.push({
      type: "review",
      rows: rows.map((r) => r.rowNumber),
      matchPatientId: rows[0].matchPatientId,
      conflict: rows[0].conflict ?? "DNI_NAME_DB",
      warning,
    });
  // «Nunca crea con datos que no entiende» (handoff IMP-COMMIT → IMP-UP 0).
  if (rest.some((r) => r.data === null)) {
    review(rest);
    return { skipped, targets };
  }
  const rowOf = (r: StagedRow) => (r.data as StoredRowData).row;
  /** La unidad entera sin separar → la `unit` de la vista previa; si no, re-unificada desde las filas. */
  const groupData = (group: StagedRow[], allowUnit: boolean): NormalizedRow => {
    if (allowUnit && !fileConflict && group.length === all.length && lead.data?.unit) return lead.data.unit;
    return mergeRows(group.map(rowOf));
  };
  const nums = (g: StagedRow[]) => g.map((r) => r.rowNumber);

  const byDecision = new Map<ImportDecision | null, StagedRow[]>();
  for (const r of rest) byDecision.set(r.decision, [...(byDecision.get(r.decision) ?? []), r]);

  for (const [decision, g] of byDecision) {
    switch (decision) {
      case "SAME_PERSON": {
        const match = g.find((r) => r.matchPatientId)?.matchPatientId ?? null;
        const data = groupData(g, true);
        if (match) targets.push({ type: "existing", rows: nums(g), patientId: match, data, expect: "any", checkName: false, mode: "fill" });
        else if (lead.data?.related) targets.push({ type: "related", rows: nums(g), relatedUnitKey: lead.data.related, data });
        else review(g);
        break;
      }
      case "REACTIVATE": {
        const match = g[0].matchPatientId;
        if (!match) review(g);
        else
          targets.push({ type: "existing", rows: nums(g), patientId: match, data: groupData(g, true), expect: "any", checkName: false, mode: "fill" });
        break;
      }
      case "NO_DNI": {
        if (fileConflict) {
          // Cada NO_DNI del conflicto del archivo es OTRA persona; las que vuelven de revisión eran el grupo KEEP.
          const back = g.filter(reviewed);
          for (const r of g.filter((x) => !reviewed(x))) {
            targets.push({ type: "create", rows: [r.rowNumber], patientId: r.plannedPatientId, data: rowOf(r), dropDni: true, resolveDni: false });
          }
          if (back.length > 0) {
            targets.push({ type: "create", rows: nums(back), patientId: back[0].plannedPatientId, data: groupData(back, false), dropDni: true, resolveDni: false });
          }
        } else {
          targets.push({ type: "create", rows: nums(g), patientId: g[0].plannedPatientId, data: groupData(g, true), dropDni: true, resolveDni: false });
        }
        break;
      }
      case "CREATE":
        targets.push({ type: "create", rows: nums(g), patientId: g[0].plannedPatientId, data: groupData(g, true), dropDni: false, resolveDni: false });
        break;
      case "SPLIT": {
        // IMP-COMMIT-D1: separar una fila de un grupo unificado POR DNI la crea sin DNI (el DNI queda en el grupo).
        const others = all.filter((x) => x.decision !== "SPLIT" && x.data).map((x) => patientDniNorm(rowOf(x).documentId));
        for (const r of g) {
          const dni = patientDniNorm(rowOf(r).documentId);
          targets.push({
            type: "create",
            rows: [r.rowNumber],
            patientId: r.plannedPatientId,
            data: rowOf(r),
            dropDni: dni !== null && others.includes(dni),
            resolveDni: false,
          });
        }
        break;
      }
      case "KEEP":
        targets.push({ type: "create", rows: nums(g), patientId: g[0].plannedPatientId, data: groupData(g, false), dropDni: false, resolveDni: true });
        break;
      case null: {
        if (kind === "NEW" || kind === "MERGED") {
          targets.push({ type: "create", rows: nums(g), patientId: g[0].plannedPatientId, data: groupData(g, true), dropDni: false, resolveDni: false });
        } else if (kind === "FILL" || kind === "SAME" || kind === "REACTIVATE") {
          const match = g[0].matchPatientId;
          if (!match) review(g);
          else
            targets.push({
              type: "existing",
              rows: nums(g),
              patientId: match,
              data: groupData(g, true),
              expect: kind === "REACTIVATE" ? "undo_archived" : "active",
              checkName: true,
              mode: kind === "REACTIVATE" ? "reimport" : "fill",
            });
        } else review(g); // un conflicto sin decidir no debería llegar (lo frena el gate): ante la duda, a revisar
        break;
      }
      default:
        review(g); // DISCARD ya salió arriba; cualquier otra combinación no se aplica a ciegas
    }
  }
  return { skipped, targets };
}

// ── Coberturas ──────────────────────────────────────────────────────────────

export type ResolvedCoverage = { insurer: string; insurerId: string | null; planName: string | null; memberId: string | null };

/**
 * La primera cobertura del paciente según la decisión de su obra social (`insurerMap[matchKey]`; clave ausente =
 * «Dejar como texto»). NONE / «Particular» / «sin OS» → sin cobertura. Un LINK a una obra social que ya no existe
 * vuelve a texto (nunca una FK a otro consultorio: `insurers` son SOLO las del consultorio).
 */
export function resolveCoverage(
  c: ImportCoverage | undefined,
  map: InsurerMap,
  insurers: ReadonlyMap<string, { name: string }>,
): ResolvedCoverage | null {
  if (!c) return null;
  const name = c.insurerName.trim().replace(/\s+/g, " ");
  const key = matchKey(name);
  if (!key || isNoCoverageName(name)) return null;
  const d = map[key] ?? { action: "TEXT" as const };
  if (d.action === "NONE") return null;
  const base = { planName: c.planName ?? null, memberId: c.memberId ?? null };
  if (d.action === "LINK") {
    const ins = insurers.get(d.insurerId);
    if (ins) return { insurer: ins.name, insurerId: d.insurerId, ...base };
  }
  return { insurer: name.slice(0, 200), insurerId: null, ...base };
}

// ── Completar vacíos (pura, sobre la ficha tomada con lock) ──────────────────

export type LockedPatient = {
  id: string;
  firstName: string;
  lastName: string;
  documentId: string | null;
  dni: string | null;
  dateOfBirth: Date | null;
  sex: string | null;
  phone: string | null;
  email: string | null;
  otherPhones: string[];
  otherEmails: string[];
  archivedAt: Date | null;
  archivedReason: string | null;
  externalSource: string | null;
  externalId: string | null;
  userId: string | null;
  updatedAt: Date;
  /** CF6d (C-QF-IMP5): ¿la ficha ya tiene nota del consultorio? Se escribe solo si es NULL. */
  officeNote: string | null;
};

export type LockedCoverage = {
  id: string;
  insurer: string;
  insurerId: string | null;
  insurerName: string | null;
  isParticular: boolean;
  planName: string | null;
  memberId: string | null;
  copagoCents: number | null;
  payerPlanId: string | null;
  validUntil: Date | null;
};

export type FillPlan = {
  fields: FillField[];
  set: {
    documentId: string | null;
    dateOfBirth: Date | null;
    sex: string | null;
    phone: string | null;
    email: string | null;
    otherPhones: string[] | null;
    otherEmails: string[] | null;
    externalId: string | null;
  };
  coverage:
    | { op: "create"; cov: ResolvedCoverage }
    | { op: "replaceParticular"; coverageId: string; cov: ResolvedCoverage }
    | { op: "complete"; coverageId: string; memberId: string | null; planName: string | null }
    | null;
};

/** Contactos nuevos (por clave) → principal si está vacío, el resto a «Otros» hasta 5. Nunca saca ni reordena. */
function mergeContacts(
  principal: string | null,
  others: readonly string[],
  incoming: readonly string[],
  keyOf: (v: string) => string | null,
): { principal: string | null; others: string[] | null } {
  const have = new Set([principal, ...others].map((v) => (v ? keyOf(v) : null)).filter((k): k is string => !!k));
  const queue: string[] = [];
  for (const v of incoming) {
    const k = keyOf(v);
    if (!k || have.has(k)) continue;
    have.add(k);
    queue.push(v);
  }
  let p: string | null = null;
  if (!principal && queue.length > 0) p = queue.shift() as string;
  const next = [...others];
  while (queue.length > 0 && next.length < MAX_EXTRA_CONTACTS) next.push(queue.shift() as string);
  return { principal: p, others: next.length !== others.length ? next : null };
}

const emailKey = (v: string) => v.trim().toLowerCase() || null;
const phoneKey = (v: string) => phoneMatchKey(v);

const covEmpty = (c: LockedCoverage) =>
  c.planName === null && c.memberId === null && c.copagoCents === null && c.payerPlanId === null && c.validUntil === null;

/**
 * Qué escribir en una ficha existente SIN pisar nada (§B.7 paso 7, C-IMP4 «nunca pisa; solo completa vacíos»). El
 * UPDATE además lo hace con `COALESCE(campo, $v)`: aunque esta cuenta se equivocara, un campo con valor no cambia.
 *   - `dniFree` / `extFree`: el DNI / externalId del archivo no los tiene OTRA ficha (si no, completarlos rompería un
 *     único → se omiten; no es motivo para frenar el resto).
 *   - Cobertura: sin cobertura → se crea; con la «Particular» VACÍA (sin copago propio, plan, afiliado ni vigencia) →
 *     se reemplaza (la Particular es «sin obra social», IMP-CLS-2); con la MISMA obra social → afiliado y plan si
 *     faltan. Una Particular con copago propio es un dato del consultorio: no se toca.
 */
export function computeLiveFill(
  d: NormalizedRow,
  p: LockedPatient,
  cov: LockedCoverage | null,
  o: { dniFree: boolean; extFree: boolean; coverage: ResolvedCoverage | null },
): FillPlan {
  const fields: FillField[] = [];
  const dni = patientDniNorm(d.documentId);
  const documentId = dni && !p.dni && o.dniFree ? dni : null;
  if (documentId) fields.push("documentId");
  const dateOfBirth = d.dateOfBirth && !p.dateOfBirth ? birthDateToUtc(d.dateOfBirth) : null;
  if (dateOfBirth) fields.push("dateOfBirth");
  const sex = d.sex && !p.sex ? d.sex : null;
  if (sex) fields.push("sex");
  const ph = mergeContacts(p.phone, p.otherPhones, d.phones.map((x) => x.value), phoneKey);
  const em = mergeContacts(p.email, p.otherEmails, d.emails, emailKey);
  if (ph.principal) fields.push("phone");
  if (em.principal) fields.push("email");
  if (ph.others) fields.push("otherPhones");
  if (em.others) fields.push("otherEmails");

  let coverage: FillPlan["coverage"] = null;
  const c = o.coverage;
  if (c) {
    if (!cov) {
      coverage = { op: "create", cov: c };
      fields.push("coverage");
    } else if (cov.isParticular) {
      if (covEmpty(cov)) {
        coverage = { op: "replaceParticular", coverageId: cov.id, cov: c };
        fields.push("coverage");
      }
    } else if (
      (c.insurerId !== null && cov.insurerId === c.insurerId) ||
      matchKey(cov.insurerName ?? cov.insurer) === matchKey(c.insurer)
    ) {
      const memberId = c.memberId && !cov.memberId ? c.memberId : null;
      const planName = c.planName && !cov.planName ? c.planName : null;
      if (memberId) fields.push("memberId");
      if (planName) fields.push("planName");
      if (memberId || planName) coverage = { op: "complete", coverageId: cov.id, memberId, planName };
    }
  }
  const ext = d.externalId && d.externalId.length <= 64 ? d.externalId : null;
  const externalId = ext && !p.externalId && o.extFree ? ext : null;
  if (externalId) fields.push("externalId");

  const ORDER: FillField[] = ["documentId", "dateOfBirth", "sex", "phone", "email", "otherPhones", "otherEmails", "coverage", "memberId", "planName", "externalId"];
  return {
    fields: ORDER.filter((f) => fields.includes(f)),
    set: { documentId, dateOfBirth, sex, phone: ph.principal, email: em.principal, otherPhones: ph.others, otherEmails: em.others, externalId },
    coverage,
  };
}

/** La ficha que crea el import desde la unidad. `externalId` solo si es corto (uno de 500 caracteres no es un id). */
export function patientCreateData(
  d: NormalizedRow,
  o: { dropDni: boolean; extSource: ExternalSource },
): {
  firstName: string;
  lastName: string;
  documentId: string | null;
  dateOfBirth: Date | null;
  sex: string | null;
  phone: string | null;
  email: string | null;
  otherPhones: string[];
  otherEmails: string[];
  externalSource: string | null;
  externalId: string | null;
} {
  const ext = d.externalId && d.externalId.length <= 64 ? d.externalId : null;
  return {
    firstName: d.firstName,
    lastName: d.lastName,
    documentId: o.dropDni ? null : patientDniNorm(d.documentId),
    dateOfBirth: d.dateOfBirth ? birthDateToUtc(d.dateOfBirth) : null,
    sex: d.sex ?? null,
    phone: d.phones[0]?.value ?? null,
    email: d.emails[0] ?? null,
    otherPhones: d.phones.slice(1, 1 + MAX_EXTRA_CONTACTS).map((p) => p.value),
    otherEmails: d.emails.slice(1, 1 + MAX_EXTRA_CONTACTS),
    externalSource: ext ? o.extSource : null,
    externalId: ext,
  };
}

// ── Obras sociales: «Crear en tu catálogo» una vez, antes de los tramos ─────

/**
 * Resuelve las decisiones CREATE del lote: crea la `Insurer` del consultorio (nombre = `Payer.name`, vinculada) con
 * `ON CONFLICT DO NOTHING` (si ya existe una VIVA con ese nombre, la usa; BC4: el único es parcial de vivas) y reescribe la entrada a
 * `{ action: "LINK", insurerId }`. Una prestadora que se archivó en el medio → «Dejar como texto». NO sube `version`
 * (no es una decisión del usuario: es aplicar la que ya tomó). El caller ya tomó el lock del import y el lote.
 * La obra social nueva nace activa con copago 0 («copago $ 0: configurá el precio», §B.4) y la aceptan todos los
 * profesionales (decisión 7 de B2.3, como `addInsurerFromCatalog`).
 */
export async function prepareInsurersInTx(
  tx: Tx,
  o: { tenantId: string; batchId: string; actorId: string; insurerMap: InsurerMap },
): Promise<PrepareInsurersResult & { map: InsurerMap }> {
  const map: InsurerMap = { ...o.insurerMap };
  let created = 0;
  let linked = 0;
  for (const [key, d] of Object.entries(map)) {
    if (d.action !== "CREATE") continue;
    const payer = await findActivePayer(tx, d.payerId);
    if (!payer) {
      map[key] = { action: "TEXT" };
      continue;
    }
    const ins = await tx.insurer.createManyAndReturn({
      data: [{ tenantId: o.tenantId, name: payer.name, payerId: payer.id }],
      skipDuplicates: true,
      select: { id: true },
    });
    let insurerId: string | null = ins[0]?.id ?? null;
    if (insurerId) {
      created++;
      await enableInsurerForPractitioners(tx, { tenantId: o.tenantId, insurerId });
      await auditInTx(tx, {
        tenantId: o.tenantId,
        actorId: o.actorId,
        action: "insurer.create",
        entity: "Insurer",
        entityId: insurerId,
        payload: { name: payer.name, payerId: payer.id, from: "patientImport", batchId: o.batchId },
      });
    } else {
      // BC4 (W0-REV-3, [ARC-SVC10]): el ON CONFLICT lo frenó la VIVA (`Insurer_tenantId_name_live_key` es parcial desde
      // M35), así que el respaldo busca solo vivas: sin el filtro, con una archivada homónima podía vincular la archivada.
      // Si solo hay una archivada con ese nombre, el INSERT de arriba ya creó una viva nueva (no se reactiva sola).
      const existing = await tx.insurer.findFirst({
        where: { tenantId: o.tenantId, name: payer.name, archivedAt: null },
        select: { id: true },
      });
      insurerId = existing?.id ?? null;
      if (insurerId) linked++;
    }
    map[key] = insurerId ? { action: "LINK", insurerId } : { action: "TEXT" };
  }
  if (created + linked > 0 || Object.values(o.insurerMap).some((d) => d.action === "CREATE")) {
    await tx.$executeRaw`
      UPDATE "PatientImportBatch" SET "insurerMap" = ${JSON.stringify(map)}::jsonb
       WHERE "id" = ${o.batchId} AND "tenantId" = ${o.tenantId}`;
  }
  return { created, linked, map };
}

// ── El lote ─────────────────────────────────────────────────────────────────

type BatchRow = {
  id: string;
  status: string;
  source: string;
  version: number;
  insurerMap: Prisma.JsonValue;
  counts: Prisma.JsonValue;
  assignPractitionerId: string | null;
  undoUntil: Date | null;
  purgedAt: Date | null;
};

async function lockBatch(tx: Tx, tenantId: string, batchId: string): Promise<BatchRow | null> {
  const rows = await tx.$queryRaw<BatchRow[]>`
    SELECT "id", "status", "source", "version", "insurerMap", "counts", "assignPractitionerId", "undoUntil", "purgedAt"
      FROM "PatientImportBatch" WHERE "id" = ${batchId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  return rows[0] ?? null;
}

export type PrepareOutcome =
  | { kind: "not_found" }
  | { kind: "closed" }
  | { kind: "stale" }
  | { kind: "ok"; result: PrepareInsurersResult };

export async function prepareImportInsurersTxn(
  tx: Tx,
  o: { tenantId: string; batchId: string; expectedVersion: number; actorId: string },
): Promise<PrepareOutcome> {
  await lockPatientImport(tx, o.tenantId);
  const batch = await lockBatch(tx, o.tenantId, o.batchId);
  if (!batch) return { kind: "not_found" };
  if ((batch.status !== "DRAFT" && batch.status !== "COMMITTING") || batch.purgedAt) return { kind: "closed" };
  if (batch.version !== o.expectedVersion) return { kind: "stale" };
  const r = await prepareInsurersInTx(tx, {
    tenantId: o.tenantId,
    batchId: o.batchId,
    actorId: o.actorId,
    insurerMap: readStoredInsurerMap(batch.insurerMap),
  });
  return { kind: "ok", result: { created: r.created, linked: r.linked } };
}

// ── El tramo ────────────────────────────────────────────────────────────────

export type CommitChunkInput = {
  tenantId: string;
  batchId: string;
  expectedVersion: number;
  actorId: string;
  now: Date;
  /** Para los tests (cortes chicos); default §B.7. */
  maxUnits?: number;
  budgetMs?: number;
};

export type CommitChunkOutcome =
  | { kind: "not_found" }
  | { kind: "closed" }
  | { kind: "stale" }
  | { kind: "needs_mapping" }
  | { kind: "conflicts_pending"; undecided: number }
  | { kind: "practitioner_unavailable" }
  | { kind: "ok"; result: CommitChunkResult };

type Tally = CommitChunkResult["chunk"];

type DbPatientRow = LockedPatient;

type DniHit = { id: string; dni: string; archivedAt: Date | null; archivedReason: string | null; firstName: string; lastName: string };

type StagingWrites = {
  applied: { row: number; patientId: string }[];
  skipped: number[];
  review: { row: number; match: string | null; conflict: ImportConflict; warning: string | null }[];
  appliedCoverage: { row: number; cov: ResolvedCoverage | null }[];
  /** CF6d: filas aplicadas cuya nota no entró porque la ficha ya tenía otra (suman `NOTE_KEPT`). */
  noteKept: number[];
};

const tokens = (d: { firstName: string; lastName: string }) => nameKeyTokens(d.firstName, d.lastName);

async function countUnits(tx: Tx, o: { tenantId: string; batchId: string }) {
  const r = await tx.$queryRaw<{ pending: number; review: number; undecided: number }[]>`
    SELECT count(DISTINCT "unitKey") FILTER (WHERE "status" = 'PENDING')::int AS "pending",
           count(DISTINCT "unitKey") FILTER (WHERE "status" = 'NEEDS_REVIEW')::int AS "review",
           count(DISTINCT "unitKey") FILTER (WHERE "status" = 'PENDING' AND "kind" = 'CONFLICT' AND "decision" IS NULL)::int AS "undecided"
      FROM "PatientImportRow" WHERE "batchId" = ${o.batchId} AND "tenantId" = ${o.tenantId}`;
  return r[0] ?? { pending: 0, review: 0, undecided: 0 };
}


/**
 * Un tramo. Nunca tira por reglas de negocio (el caller las traduce a copy); sí por errores de la base (la tx se
 * revierte entera: el tramo es atómico y repetible).
 */
export async function commitPatientImportChunkInTx(tx: Tx, o: CommitChunkInput): Promise<CommitChunkOutcome> {
  const t0 = Date.now();
  const maxUnits = o.maxUnits ?? COMMIT_CHUNK_UNITS;
  const budgetMs = o.budgetMs ?? COMMIT_CHUNK_BUDGET_MS;
  const T = o.now;
  const tally: Tally = { created: 0, filled: 0, reactivated: 0, same: 0, skipped: 0, needsReview: 0 };

  // 1. Locks y estado.
  await lockPatientImport(tx, o.tenantId);
  const batch = await lockBatch(tx, o.tenantId, o.batchId);
  if (!batch) return { kind: "not_found" };
  if (batch.status === "COMMITTED") {
    // Replay del último tramo (red, doble clic, otra pestaña): no escribe nada.
    return {
      kind: "ok",
      result: { status: "COMMITTED", chunk: tally, pendingUnits: 0, needsReviewUnits: 0, undoUntilIso: batch.undoUntil?.toISOString() ?? null, ms: Date.now() - t0 },
    };
  }
  if ((batch.status !== "DRAFT" && batch.status !== "COMMITTING") || batch.purgedAt) return { kind: "closed" };
  if (batch.version !== o.expectedVersion) return { kind: "stale" };
  const counts = readStoredCounts(batch.counts);
  if (counts.needsMapping) return { kind: "needs_mapping" };
  const before = await countUnits(tx, o);
  if (before.undecided > 0) return { kind: "conflicts_pending", undecided: before.undecided };
  // C-IMP7: el profesional elegido se re-valida en CADA tramo (pudo dejar de atender a mitad). Antes de escribir nada.
  const assign = batch.assignPractitionerId;
  if (assign) {
    const ok = await tx.practitioner.findFirst({
      where: { id: assign, ...bookablePractitionerWhere(o.tenantId, { includeDisabledFilter: true }) },
      select: { id: true },
    });
    if (!ok) return { kind: "practitioner_unavailable" };
  }
  if (batch.status === "DRAFT") {
    await tx.$executeRaw`
      UPDATE "PatientImportBatch" SET "status" = 'COMMITTING', "updatedAt" = ${T}
       WHERE "id" = ${o.batchId} AND "tenantId" = ${o.tenantId}`;
  }
  let insurerMap = readStoredInsurerMap(batch.insurerMap);
  if (Object.values(insurerMap).some((d) => d.action === "CREATE")) {
    insurerMap = (await prepareInsurersInTx(tx, { tenantId: o.tenantId, batchId: o.batchId, actorId: o.actorId, insurerMap })).map;
  }
  const linkIds = [...new Set(Object.values(insurerMap).flatMap((d) => (d.action === "LINK" ? [d.insurerId] : [])))];
  const insurers = new Map(
    (linkIds.length
      ? // BC4: un LINK a una obra social que se archivó después de decidir vuelve a texto (como una que ya no existe).
        await tx.insurer.findMany({ where: { tenantId: o.tenantId, id: { in: linkIds }, archivedAt: null }, select: { id: true, name: true } })
      : []
    ).map((i) => [i.id, { name: i.name }]),
  );
  const extSource: ExternalSource = batch.source === "drapp" ? "drapp" : "csv";

  // 2. Próximas unidades PENDING. Las SAME_PERSON contra otra unidad del archivo, al final (la otra antes).
  const units = await tx.$queryRaw<{ unitKey: string; lead: number; deferred: boolean }[]>`
    SELECT "unitKey", min("rowNumber")::int AS "lead",
           bool_or("kind" = 'CONFLICT' AND "conflict" = 'NODNI_DOUBT' AND "decision" = 'SAME_PERSON'
                   AND "matchPatientId" IS NULL) AS "deferred"
      FROM "PatientImportRow"
     WHERE "batchId" = ${o.batchId} AND "tenantId" = ${o.tenantId} AND "status" = 'PENDING'
     GROUP BY "unitKey"
     ORDER BY 3, 2
     LIMIT ${maxUnits}`;

  const blocks: string[][] = [];
  for (const u of units) {
    const last = blocks[blocks.length - 1];
    const lastDeferred = last ? units.find((x) => x.unitKey === last[0])?.deferred : undefined;
    if (!last || last.length >= COMMIT_BLOCK_UNITS || lastDeferred !== u.deferred) blocks.push([u.unitKey]);
    else last.push(u.unitKey);
  }

  for (const keys of blocks) {
    if (Date.now() - t0 > budgetMs) break;
    await processBlock(tx, o, keys, { T, assign, extSource, insurerMap, insurers, tally });
  }

  // 3. Cierre del tramo.
  const after = await countUnits(tx, o);
  const byStatus = await tx.patientImportRow.groupBy({
    by: ["status"],
    where: { tenantId: o.tenantId, batchId: o.batchId },
    _count: { _all: true },
  });
  const rowsByStatus = Object.fromEntries(byStatus.map((g) => [g.status, g._count._all]));
  const ms = Date.now() - t0;
  const did = tally.created + tally.filled + tally.reactivated + tally.same + tally.skipped + tally.needsReview;
  if (did > 0) {
    await auditInTx(tx, {
      tenantId: o.tenantId,
      actorId: o.actorId,
      action: "patientImport.chunk",
      entity: "PatientImportBatch",
      entityId: o.batchId,
      payload: { ...tally, units: units.length, ms },
    });
  }
  let status: CommitChunkResult["status"] = "COMMITTING";
  let undoUntilIso: string | null = null;
  if (after.pending === 0 && after.review === 0) {
    status = "COMMITTED";
    const undoUntil = undoUntilFor(T);
    undoUntilIso = undoUntil.toISOString();
    const created = await tx.patient.count({ where: { tenantId: o.tenantId, importBatchId: o.batchId } });
    // La purga de un confirmado es al vencer `undoUntil` (§B.10): `purgeAfter` deja de ser el de borrador.
    await tx.$executeRaw`
      UPDATE "PatientImportBatch"
         SET "status" = 'COMMITTED', "committedAt" = ${T}, "committedById" = ${o.actorId}, "undoUntil" = ${undoUntil},
             "purgeAfter" = ${undoUntil}, "version" = "version" + 1, "updatedAt" = ${T},
             "counts" = "counts" || jsonb_build_object('byStatus', ${JSON.stringify(rowsByStatus)}::jsonb,
                                                     'committed', jsonb_build_object('patientsCreated', ${created}::int))
       WHERE "id" = ${o.batchId} AND "tenantId" = ${o.tenantId}`;
    await auditInTx(tx, {
      tenantId: o.tenantId,
      actorId: o.actorId,
      action: "patientImport.committed",
      entity: "PatientImportBatch",
      entityId: o.batchId,
      payload: { rows: rowsByStatus, patientsCreated: created, assign: assign ? "practitioner" : "common" },
    });
  } else if (did > 0) {
    // `counts` es del lote (lo escriben subida, decisiones y deshacer): se MEZCLA `byStatus`, nunca se pisa.
    await tx.$executeRaw`
      UPDATE "PatientImportBatch"
         SET "updatedAt" = ${T}, "counts" = "counts" || jsonb_build_object('byStatus', ${JSON.stringify(rowsByStatus)}::jsonb)
       WHERE "id" = ${o.batchId} AND "tenantId" = ${o.tenantId}`;
  }
  return {
    kind: "ok",
    result: { status, chunk: tally, pendingUnits: after.pending, needsReviewUnits: after.review, undoUntilIso, ms },
  };
}

type BlockCtx = {
  T: Date;
  assign: string | null;
  extSource: ExternalSource;
  insurerMap: InsurerMap;
  insurers: ReadonlyMap<string, { name: string }>;
  tally: Tally;
};

type ExistingTarget = Extract<PlannedTarget, { type: "existing" }>;
type CreateTarget = Extract<PlannedTarget, { type: "create" }>;

async function processBlock(tx: Tx, o: CommitChunkInput, unitKeys: string[], c: BlockCtx): Promise<void> {
  const raw = await tx.patientImportRow.findMany({
    where: { tenantId: o.tenantId, batchId: o.batchId, unitKey: { in: unitKeys } },
    select: {
      rowNumber: true,
      unitKey: true,
      kind: true,
      conflict: true,
      decision: true,
      matchPatientId: true,
      plannedPatientId: true,
      warnings: true,
      status: true,
      data: true,
      // CF6d (C-QF-IMP5): la nota de staging. Solo viaja de la fila a `Patient.officeNote`: nunca a audit ni a logs.
      note: true,
    },
    orderBy: { rowNumber: "asc" },
  });
  const noteByRow = new Map<number, string | null>();
  for (const r of raw) if (r.note !== null) noteByRow.set(r.rowNumber, r.note);
  const noteFor = (t: { rows: number[] }) => officeNoteForRows(t.rows, noteByRow);
  const byUnit = new Map<string, StagedRow[]>();
  for (const r of raw) {
    const s: StagedRow = {
      rowNumber: r.rowNumber,
      unitKey: r.unitKey,
      kind: r.kind as ImportRowKind,
      conflict: r.conflict as ImportConflict | null,
      decision: r.decision as ImportDecision | null,
      matchPatientId: r.matchPatientId,
      plannedPatientId: r.plannedPatientId,
      warnings: r.warnings,
      status: r.status as ImportRowStatus,
      data: readRowData(r.data),
    };
    byUnit.set(r.unitKey, [...(byUnit.get(r.unitKey) ?? []), s]);
  }

  const w: StagingWrites = { applied: [], skipped: [], review: [], appliedCoverage: [], noteKept: [] };
  const auditNote = (patientId: string, note: string) =>
    auditInTx(tx, {
      tenantId: o.tenantId,
      actorId: o.actorId,
      action: "patient.officeNote.update",
      entity: "Patient",
      entityId: patientId,
      payload: { length: noteLength(note), cleared: false, source: "import", batchId: o.batchId },
    });
  const creates: CreateTarget[] = [];
  const existing: ExistingTarget[] = [];
  for (const key of unitKeys) {
    const plan = planUnit(byUnit.get(key) ?? []);
    w.skipped.push(...plan.skipped);
    for (const t of plan.targets) {
      if (t.type === "create") creates.push(t);
      else if (t.type === "existing") existing.push(t);
      else if (t.type === "review") for (const row of t.rows) w.review.push({ row, match: t.matchPatientId, conflict: t.conflict, warning: t.warning });
      else {
        // SAME_PERSON contra otra unidad del archivo: el paciente que esa unidad terminó siendo (aplicada antes).
        const rel = await tx.patientImportRow.findFirst({
          where: { tenantId: o.tenantId, batchId: o.batchId, unitKey: t.relatedUnitKey, status: "APPLIED", resultPatientId: { not: null } },
          select: { resultPatientId: true },
        });
        if (rel?.resultPatientId) {
          existing.push({ type: "existing", rows: t.rows, patientId: rel.resultPatientId, data: t.data, expect: "any", checkName: false, mode: "fill" });
        } else for (const row of t.rows) w.review.push({ row, match: null, conflict: "NODNI_DOUBT", warning: REVIEW_CHANGED });
      }
    }
  }

  // 3. Re-chequeo contra la base de las altas: DNI normalizado (activos Y archivados: el único crudo los incluye) y
  //    externalId (único parcial que incluye archivados).
  const reviewRows = (t: { rows: number[] }, match: string | null, conflict: ImportConflict, warning: string | null) => {
    for (const row of t.rows) w.review.push({ row, match, conflict, warning });
  };
  const dnis = [...new Set(creates.filter((t) => !t.dropDni).map((t) => patientDniNorm(t.data.documentId)).filter((d): d is string => !!d))];
  const dniHits = new Map<string, DniHit[]>();
  if (dnis.length > 0) {
    const hits = await tx.$queryRaw<DniHit[]>`
      SELECT "id", patient_dni_norm("documentId") AS "dni", "archivedAt", "archivedReason", "firstName", "lastName"
        FROM "Patient" WHERE "tenantId" = ${o.tenantId} AND patient_dni_norm("documentId") = ANY(${dnis}::text[])
       ORDER BY ("archivedAt" IS NOT NULL), "id"`;
    for (const h of hits) dniHits.set(h.dni, [...(dniHits.get(h.dni) ?? []), h]);
  }
  const extIds = [
    ...new Set(
      [...creates, ...existing]
        .map((t) => t.data.externalId)
        .filter((x): x is string => !!x && x.length <= 64),
    ),
  ];
  const extTaken = new Map<string, string>();
  if (extIds.length > 0) {
    const hits = await tx.patient.findMany({
      where: { tenantId: o.tenantId, externalSource: c.extSource, externalId: { in: extIds } },
      select: { id: true, externalId: true },
    });
    for (const h of hits) if (h.externalId) extTaken.set(h.externalId, h.id);
  }

  const toCreate: CreateTarget[] = [];
  for (const t of creates) {
    const dni = t.dropDni ? null : patientDniNorm(t.data.documentId);
    const hits = dni ? (dniHits.get(dni) ?? []) : [];
    const hit = hits[0];
    if (hit) {
      const active = hit.archivedAt === null;
      if (t.resolveDni) {
        // Grupo KEEP: va contra la base como un FILL más (rec. IMP-CLS); un nombre incompatible o un archivado a mano
        // es un conflicto que decide el consultorio.
        if (active && namesCompatible(tokens(t.data), tokens(hit))) {
          existing.push({ type: "existing", rows: t.rows, patientId: hit.id, data: t.data, expect: "active", checkName: false, mode: "fill" });
        } else if (!active && hit.archivedReason === "import_undo") {
          existing.push({ type: "existing", rows: t.rows, patientId: hit.id, data: t.data, expect: "undo_archived", checkName: true, mode: "reimport" });
        } else reviewRows(t, hit.id, active ? "DNI_NAME_DB" : "ARCHIVED", null);
      } else if (active) reviewRows(t, hit.id, "DNI_NAME_DB", REVIEW_DUP);
      else reviewRows(t, hit.id, hit.archivedReason === "import_undo" ? "DNI_NAME_DB" : "ARCHIVED", REVIEW_CHANGED);
      continue;
    }
    const ext = t.data.externalId && t.data.externalId.length <= 64 ? t.data.externalId : null;
    const extHit = ext ? extTaken.get(ext) : undefined;
    if (extHit && extHit !== t.patientId) {
      reviewRows(t, extHit, "DNI_NAME_DB", REVIEW_CHANGED);
      continue;
    }
    toCreate.push(t);
  }

  // 4. Fichas existentes FOR UPDATE, ordenadas por id (C-IMP5). Una sola sentencia; los hechos que dependen de otras
  //    tablas (cobertura, relaciones) se leen DESPUÉS del lock.
  const existingIds = [...new Set(existing.map((t) => t.patientId))].sort();
  const locked = new Map<string, DbPatientRow>();
  if (existingIds.length > 0) {
    const rows = await tx.$queryRaw<DbPatientRow[]>`
      SELECT "id", "firstName", "lastName", "documentId", patient_dni_norm("documentId") AS "dni", "dateOfBirth", "sex",
             "phone", "email", "otherPhones", "otherEmails", "archivedAt", "archivedReason", "externalSource",
             "externalId", "userId", "updatedAt", "officeNote"
        FROM "Patient" WHERE "tenantId" = ${o.tenantId} AND "id" = ANY(${existingIds}::text[])
       ORDER BY "id" FOR UPDATE`;
    for (const r of rows) locked.set(r.id, { ...r, otherPhones: r.otherPhones ?? [], otherEmails: r.otherEmails ?? [] });
  }

  // 5. Altas. `createManyAndReturn` + `skipDuplicates` = INSERT … ON CONFLICT DO NOTHING RETURNING: lo que no vuelve lo
  //    frenó un único (alguien cargó el mismo DNI entre el re-chequeo y acá) → NEEDS_REVIEW con la ficha que lo ocupa.
  if (toCreate.length > 0) {
    const createdIds = new Set(
      (
        await tx.patient.createManyAndReturn({
          data: toCreate.map((t) => {
            // C-QF-IMP5: la nota nace con su sello (T, el que importa); sin nota, ni texto ni sello (CHECK de M40).
            const note = noteFor(t);
            return {
              id: t.patientId,
              tenantId: o.tenantId,
              ...patientCreateData(t.data, { dropDni: t.dropDni, extSource: c.extSource }),
              importBatchId: o.batchId,
              assignedPractitionerId: c.assign,
              autoAssignOnFirstBooking: c.assign === null,
              createdAt: c.T,
              updatedAt: c.T,
              officeNote: note,
              officeNoteUpdatedAt: note !== null ? c.T : null,
              officeNoteUpdatedByUserId: note !== null ? o.actorId : null,
            };
          }),
          skipDuplicates: true,
          select: { id: true },
        })
      ).map((p) => p.id),
    );
    const lost = toCreate.filter((t) => !createdIds.has(t.patientId));
    if (lost.length > 0) {
      const lostDnis = lost.map((t) => (t.dropDni ? null : patientDniNorm(t.data.documentId))).filter((d): d is string => !!d);
      const blockers = lostDnis.length
        ? await tx.$queryRaw<{ id: string; dni: string }[]>`
            SELECT "id", patient_dni_norm("documentId") AS "dni" FROM "Patient"
             WHERE "tenantId" = ${o.tenantId} AND patient_dni_norm("documentId") = ANY(${lostDnis}::text[])
             ORDER BY ("archivedAt" IS NOT NULL), "id"`
        : [];
      for (const t of lost) {
        const dni = t.dropDni ? null : patientDniNorm(t.data.documentId);
        const b = dni ? blockers.find((x) => x.dni === dni) : undefined;
        reviewRows(t, b?.id ?? null, "DNI_NAME_DB", b ? REVIEW_DUP : REVIEW_CHANGED);
      }
    }
    const made = toCreate.filter((t) => createdIds.has(t.patientId));
    // 6. Coberturas de las altas (una por paciente, la primera del archivo, §B.4).
    const covRows: Prisma.CoverageCreateManyInput[] = [];
    for (const t of made) {
      const cov = resolveCoverage(t.data.coverages[0], c.insurerMap, c.insurers);
      if (cov) covRows.push({ patientId: t.patientId, ...cov });
      for (const row of t.rows) w.applied.push({ row, patientId: t.patientId });
      w.appliedCoverage.push({ row: t.rows[0], cov });
    }
    if (covRows.length > 0) await tx.coverage.createMany({ data: covRows });
    c.tally.created += made.reduce((n, t) => n + t.rows.length, 0);
    // Una por ficha creada CON nota (las salteadas por `skipDuplicates` no se escribieron: sin audit).
    for (const t of made) {
      const note = noteFor(t);
      if (note !== null) await auditNote(t.patientId, note);
    }
  }

  // 7-8. Completar vacíos y reactivar, ficha por ficha (en orden de id). La foto bajo lock se actualiza después de
  //      cada una: dos unidades del archivo que completan la misma ficha no se pisan los «Otros».
  if (existing.length > 0) {
    const ids = [...locked.keys()];
    const covs = await tx.coverage.findMany({
      where: { patientId: { in: ids } },
      select: {
        id: true,
        patientId: true,
        insurer: true,
        insurerId: true,
        planName: true,
        memberId: true,
        copagoCents: true,
        payerPlanId: true,
        validUntil: true,
        insurerRef: { select: { name: true, isParticular: true } },
      },
      orderBy: { id: "desc" },
    });
    const covOf = new Map<string, LockedCoverage>();
    for (const cv of covs) {
      if (covOf.has(cv.patientId)) continue; // la más reciente por id (la regla de la ficha)
      covOf.set(cv.patientId, {
        id: cv.id,
        insurer: cv.insurer,
        insurerId: cv.insurerId,
        insurerName: cv.insurerRef?.name ?? null,
        isParticular: cv.insurerRef?.isParticular === true,
        planName: cv.planName,
        memberId: cv.memberId,
        copagoCents: cv.copagoCents,
        payerPlanId: cv.payerPlanId,
        validUntil: cv.validUntil,
      });
    }
    // DNI que se completarían / de fichas que se reactivan: ¿los tiene OTRA ficha? (el único crudo incluye archivados;
    // el normalizado, solo activos).
    const wantDnis = [
      ...new Set(
        existing
          .flatMap((t) => [patientDniNorm(t.data.documentId), locked.get(t.patientId)?.dni ?? null])
          .filter((d): d is string => !!d),
      ),
    ];
    const dniOwners = wantDnis.length
      ? await tx.$queryRaw<{ id: string; dni: string; active: boolean }[]>`
          SELECT "id", patient_dni_norm("documentId") AS "dni", ("archivedAt" IS NULL) AS "active" FROM "Patient"
           WHERE "tenantId" = ${o.tenantId} AND patient_dni_norm("documentId") = ANY(${wantDnis}::text[])`
      : [];
    const reimportIds = existing
      .filter((t) => t.mode === "reimport" && locked.get(t.patientId)?.archivedReason === "import_undo")
      .map((t) => t.patientId);
    // ZA-3: el mismo EXISTS que el deshacer, con el consultorio en cada tabla (antes una copia sin `tenantId`).
    const relations = await importRelationsOf(tx, o.tenantId, reimportIds);

    for (const t of [...existing].sort((a, b) => (a.patientId < b.patientId ? -1 : a.patientId > b.patientId ? 1 : 0))) {
      const p = locked.get(t.patientId);
      if (!p) {
        reviewRows(t, null, "DNI_NAME_DB", REVIEW_CHANGED); // la ficha se borró
        continue;
      }
      const archived = p.archivedAt !== null;
      if (t.expect === "active" && archived) {
        reviewRows(t, p.id, p.archivedReason === null ? "ARCHIVED" : "DNI_NAME_DB", REVIEW_CHANGED);
        continue;
      }
      if (t.expect === "undo_archived" && archived && p.archivedReason !== "import_undo") {
        reviewRows(t, p.id, "ARCHIVED", REVIEW_CHANGED); // alguien la archivó a mano: decide el consultorio
        continue;
      }
      if (t.checkName && !namesCompatible(tokens(t.data), tokens(p))) {
        reviewRows(t, p.id, "DNI_NAME_DB", REVIEW_CHANGED);
        continue;
      }
      // Reactivar con el DNI que hoy tiene OTRA ficha activa rompería el único parcial: a revisar.
      if (archived && p.dni && dniOwners.some((x) => x.dni === p.dni && x.active && x.id !== p.id)) {
        const b = dniOwners.find((x) => x.dni === p.dni && x.active && x.id !== p.id);
        reviewRows(t, b?.id ?? p.id, "DNI_NAME_DB", REVIEW_DUP);
        continue;
      }
      const fileDni = patientDniNorm(t.data.documentId);
      const dniFree = !fileDni || !dniOwners.some((x) => x.dni === fileDni && x.id !== p.id);
      const ext = t.data.externalId && t.data.externalId.length <= 64 ? t.data.externalId : null;
      const extFree = !ext || !extTaken.has(ext) || extTaken.get(ext) === p.id;
      const coverage = resolveCoverage(t.data.coverages[0], c.insurerMap, c.insurers);
      const mode =
        t.mode === "reimport" && archived
          ? reimportMode({
              archivedAt: p.archivedAt,
              archivedReason: p.archivedReason,
              updatedAt: p.updatedAt,
              userId: p.userId,
              relations: relations.get(p.id) ?? {},
            })
          : "FILL";
      const cov = covOf.get(p.id) ?? null;
      // C-QF-IMP5: la nota se escribe SOLO si la ficha no tiene (foto bajo lock; el UPDATE lo repite con COALESCE). Si ya
      // tiene OTRA, queda la suya y las filas que traían nota suman NOTE_KEPT. Con el mismo texto no hay nada que avisar.
      const incomingNote = noteFor(t);
      const noteWrite = incomingNote !== null && p.officeNote === null ? incomingNote : null;
      const keptRows = incomingNote !== null && p.officeNote !== null && p.officeNote !== incomingNote
        ? t.rows.filter((n) => noteByRow.has(n))
        : [];

      if (mode === "OVERWRITE") {
        // D-IMP-1: intacto desde el deshacer → los datos eran del propio import; se pisan con el archivo nuevo. La
        // cobertura sigue la regla de «completar» (la del import quedó; una nueva solo si no tiene).
        const next = patientCreateData(t.data, { dropDni: !dniFree, extSource: c.extSource });
        const changed: string[] = [];
        const cmp: [string, unknown, unknown][] = [
          ["firstName", p.firstName, next.firstName],
          ["lastName", p.lastName, next.lastName],
          ["documentId", p.documentId, dniFree ? next.documentId : p.documentId],
          ["dateOfBirth", p.dateOfBirth?.getTime() ?? null, next.dateOfBirth?.getTime() ?? null],
          ["sex", p.sex, next.sex],
          ["phone", p.phone, next.phone],
          ["email", p.email, next.email],
          ["otherPhones", p.otherPhones.join("|"), next.otherPhones.join("|")],
          ["otherEmails", p.otherEmails.join("|"), next.otherEmails.join("|")],
        ];
        for (const [f, a, b] of cmp) if (a !== b) changed.push(f);
        const docId = dniFree ? next.documentId : p.documentId;
        const extId = !p.externalId && extFree ? next.externalId : null;
        await tx.$executeRaw`
          UPDATE "Patient"
             SET "firstName" = ${next.firstName}, "lastName" = ${next.lastName}, "documentId" = ${docId},
                 "dateOfBirth" = ${next.dateOfBirth}, "sex" = ${next.sex}, "phone" = ${next.phone}, "email" = ${next.email},
                 "otherPhones" = ${next.otherPhones}::text[], "otherEmails" = ${next.otherEmails}::text[],
                 "externalSource" = CASE WHEN "externalId" IS NULL AND ${extId}::text IS NOT NULL THEN ${c.extSource}::text ELSE "externalSource" END,
                 "externalId" = COALESCE("externalId", ${extId}::text),
                 "officeNote" = COALESCE("officeNote", ${noteWrite}::text),
                 "officeNoteUpdatedAt" = CASE WHEN "officeNote" IS NULL AND ${noteWrite}::text IS NOT NULL THEN ${c.T}
                                              ELSE "officeNoteUpdatedAt" END,
                 "officeNoteUpdatedByUserId" = CASE WHEN "officeNote" IS NULL AND ${noteWrite}::text IS NOT NULL
                                                    THEN ${o.actorId}::text ELSE "officeNoteUpdatedByUserId" END,
                 "archivedAt" = NULL, "updatedAt" = ${c.T}
           WHERE "id" = ${p.id} AND "tenantId" = ${o.tenantId}`;
        if (extId) changed.push("externalId");
        if (!cov && coverage) {
          await tx.coverage.create({ data: { patientId: p.id, ...coverage } });
          changed.push("coverage");
        }
        // OVERWRITE pisa los DATOS del propio import, nunca la nota: la del consultorio queda (COALESCE, C-QF-IMP5).
        if (noteWrite !== null) changed.push("officeNote");
        Object.assign(p, { ...next, documentId: docId, dni: patientDniNorm(docId), archivedAt: null, archivedReason: null, updatedAt: c.T });
        if (extId) Object.assign(p, { externalId: extId, externalSource: c.extSource });
        if (noteWrite !== null) p.officeNote = noteWrite;
        await auditInTx(tx, {
          tenantId: o.tenantId,
          actorId: o.actorId,
          action: "patient.import.reactivate",
          entity: "Patient",
          entityId: p.id,
          payload: { batchId: o.batchId, mode: "OVERWRITE", fields: changed },
        });
        if (noteWrite !== null) await auditNote(p.id, noteWrite);
        c.tally.reactivated += t.rows.length;
        for (const row of t.rows) w.applied.push({ row, patientId: p.id });
        w.noteKept.push(...keptRows);
        continue;
      }

      const fill = computeLiveFill(t.data, p, cov, { dniFree, extFree, coverage });
      const reactivate = archived;
      // Un SAME con nota para escribir también hace UPDATE (y cuenta como «completó vacíos», abajo).
      if (fill.fields.some((f) => f !== "coverage" && f !== "memberId" && f !== "planName") || reactivate || noteWrite !== null) {
        const s = fill.set;
        // Nunca pisa: cada escalar con COALESCE (aunque la cuenta de arriba se equivocara, un campo con valor queda);
        // los «Otros» se calcularon bajo el lock agregando al final (nunca sacan ni reordenan).
        await tx.$executeRaw`
          UPDATE "Patient"
             SET "documentId" = COALESCE("documentId", ${s.documentId}::text),
                 "dateOfBirth" = COALESCE("dateOfBirth", ${s.dateOfBirth}),
                 "sex" = COALESCE("sex", ${s.sex}::text),
                 "phone" = COALESCE("phone", ${s.phone}::text),
                 "email" = COALESCE("email", ${s.email}::text),
                 "otherPhones" = COALESCE(${s.otherPhones}::text[], "otherPhones"),
                 "otherEmails" = COALESCE(${s.otherEmails}::text[], "otherEmails"),
                 "externalSource" = CASE WHEN "externalId" IS NULL AND ${s.externalId}::text IS NOT NULL THEN ${c.extSource}::text ELSE "externalSource" END,
                 "externalId" = COALESCE("externalId", ${s.externalId}::text),
                 "officeNote" = COALESCE("officeNote", ${noteWrite}::text),
                 "officeNoteUpdatedAt" = CASE WHEN "officeNote" IS NULL AND ${noteWrite}::text IS NOT NULL THEN ${c.T}
                                              ELSE "officeNoteUpdatedAt" END,
                 "officeNoteUpdatedByUserId" = CASE WHEN "officeNote" IS NULL AND ${noteWrite}::text IS NOT NULL
                                                    THEN ${o.actorId}::text ELSE "officeNoteUpdatedByUserId" END,
                 "archivedAt" = CASE WHEN ${reactivate} THEN NULL ELSE "archivedAt" END,
                 "updatedAt" = ${c.T}
           WHERE "id" = ${p.id} AND "tenantId" = ${o.tenantId}`;
      } else if (fill.coverage) {
        // Solo cobertura: la ficha igual cambió (su `updatedAt` lo dice; el deshacer de OTRO lote la ve «editada»).
        await tx.$executeRaw`UPDATE "Patient" SET "updatedAt" = ${c.T} WHERE "id" = ${p.id} AND "tenantId" = ${o.tenantId}`;
      }
      const fc = fill.coverage;
      if (fc?.op === "create") await tx.coverage.create({ data: { patientId: p.id, ...fc.cov } });
      else if (fc?.op === "replaceParticular") {
        await tx.coverage.updateMany({
          where: { id: fc.coverageId, patientId: p.id, copagoCents: null, planName: null, memberId: null, payerPlanId: null, validUntil: null },
          data: { insurer: fc.cov.insurer, insurerId: fc.cov.insurerId, planName: fc.cov.planName, memberId: fc.cov.memberId },
        });
      } else if (fc?.op === "complete") {
        await tx.$executeRaw`
          UPDATE "Coverage" SET "memberId" = COALESCE("memberId", ${fc.memberId}::text),
                                "planName" = COALESCE("planName", ${fc.planName}::text)
           WHERE "id" = ${fc.coverageId} AND "patientId" = ${p.id}`;
      }
      // Foto actualizada para la próxima unidad que toque esta ficha.
      const s = fill.set;
      Object.assign(p, {
        documentId: p.documentId ?? s.documentId,
        dni: p.dni ?? s.documentId,
        dateOfBirth: p.dateOfBirth ?? s.dateOfBirth,
        sex: p.sex ?? s.sex,
        phone: p.phone ?? s.phone,
        email: p.email ?? s.email,
        otherPhones: s.otherPhones ?? p.otherPhones,
        otherEmails: s.otherEmails ?? p.otherEmails,
        externalId: p.externalId ?? s.externalId,
        externalSource: p.externalId ? p.externalSource : s.externalId ? c.extSource : p.externalSource,
        archivedAt: null,
        archivedReason: null,
        updatedAt: fill.fields.length > 0 || reactivate || noteWrite !== null ? c.T : p.updatedAt,
        officeNote: p.officeNote ?? noteWrite,
      });
      const fields: string[] = noteWrite !== null ? [...fill.fields, "officeNote"] : fill.fields;
      if (fc?.op === "create" || fc?.op === "replaceParticular") {
        covOf.set(p.id, {
          id: fc.op === "replaceParticular" ? fc.coverageId : `new-${p.id}`,
          insurer: fc.cov.insurer,
          insurerId: fc.cov.insurerId,
          insurerName: fc.cov.insurerId ? fc.cov.insurer : null,
          isParticular: false,
          planName: fc.cov.planName,
          memberId: fc.cov.memberId,
          copagoCents: null,
          payerPlanId: null,
          validUntil: null,
        });
      }
      if (reactivate) {
        await auditInTx(tx, {
          tenantId: o.tenantId,
          actorId: o.actorId,
          action: "patient.import.reactivate",
          entity: "Patient",
          entityId: p.id,
          payload: { batchId: o.batchId, mode: "FILL", fields },
        });
        c.tally.reactivated += t.rows.length;
      } else if (fields.length > 0) {
        await auditInTx(tx, {
          tenantId: o.tenantId,
          actorId: o.actorId,
          action: "patient.import.fill",
          entity: "Patient",
          entityId: p.id,
          payload: { batchId: o.batchId, fields },
        });
        c.tally.filled += t.rows.length;
      } else c.tally.same += t.rows.length;
      if (noteWrite !== null) await auditNote(p.id, noteWrite);
      for (const row of t.rows) w.applied.push({ row, patientId: p.id });
      w.noteKept.push(...keptRows);
    }
  }

  // 9. Staging. Una sentencia por destino (`unnest`), no una por fila: 6k filas son 25 tramos, no 6k UPDATE.
  c.tally.skipped += w.skipped.length;
  c.tally.needsReview += w.review.length;
  if (w.applied.length > 0) {
    // CF6d: NOTE_KEPT va en la MISMA sentencia (+0): la fila aplicada cuya nota no entró porque la ficha ya tenía otra.
    const kept = new Set(w.noteKept);
    await tx.$executeRaw`
      UPDATE "PatientImportRow" r SET "status" = 'APPLIED', "appliedAt" = ${c.T}, "resultPatientId" = v.pid,
             "warnings" = CASE WHEN v.kept AND NOT (${NOTE_KEPT_WARNING}::text = ANY(r."warnings"))
                               THEN array_append(r."warnings", ${NOTE_KEPT_WARNING}::text) ELSE r."warnings" END
        FROM unnest(${w.applied.map((a) => a.row)}::int[], ${w.applied.map((a) => a.patientId)}::text[],
                    ${w.applied.map((a) => kept.has(a.row))}::boolean[]) AS v(n, pid, kept)
       WHERE r."batchId" = ${o.batchId} AND r."tenantId" = ${o.tenantId} AND r."rowNumber" = v.n AND r."status" = 'PENDING'`;
  }
  if (w.appliedCoverage.length > 0) {
    // La huella EXACTA de la cobertura que creó el alta (o `null`): el deshacer la compara (`importedCoverageFor`).
    const fp = w.appliedCoverage.map((a) =>
      JSON.stringify(
        a.cov
          ? { insurer: a.cov.insurer, insurerId: a.cov.insurerId, payerPlanId: null, planName: a.cov.planName, memberId: a.cov.memberId, copagoCents: null, validUntil: null }
          : null,
      ),
    );
    await tx.$executeRaw`
      UPDATE "PatientImportRow" r SET "data" = COALESCE(r."data", '{}'::jsonb) || jsonb_build_object('appliedCoverage', v.cov::jsonb)
        FROM unnest(${w.appliedCoverage.map((a) => a.row)}::int[], ${fp}::text[]) AS v(n, cov)
       WHERE r."batchId" = ${o.batchId} AND r."tenantId" = ${o.tenantId} AND r."rowNumber" = v.n`;
  }
  if (w.skipped.length > 0) {
    await tx.$executeRaw`
      UPDATE "PatientImportRow" SET "status" = 'SKIPPED'
       WHERE "batchId" = ${o.batchId} AND "tenantId" = ${o.tenantId} AND "rowNumber" = ANY(${w.skipped}::int[]) AND "status" = 'PENDING'`;
  }
  if (w.review.length > 0) {
    await tx.$executeRaw`
      UPDATE "PatientImportRow" r
         SET "status" = 'NEEDS_REVIEW', "matchPatientId" = v.m, "conflict" = v.c,
             "warnings" = CASE WHEN v.w IS NOT NULL AND NOT (v.w = ANY(r."warnings")) THEN array_append(r."warnings", v.w)
                               ELSE r."warnings" END
        FROM unnest(${w.review.map((x) => x.row)}::int[], ${w.review.map((x) => x.match)}::text[],
                    ${w.review.map((x) => x.conflict)}::text[], ${w.review.map((x) => x.warning)}::text[]) AS v(n, m, c, w)
       WHERE r."batchId" = ${o.batchId} AND r."tenantId" = ${o.tenantId} AND r."rowNumber" = v.n AND r."status" = 'PENDING'`;
  }
}

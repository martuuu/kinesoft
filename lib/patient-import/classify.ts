/**
 * BC1 · IMP-CLS: clasificación del import de pacientes (C-IMP4 literal, §B.5 de `wip-20/bc-design-imp.md`). PURO: sin
 * Prisma, sin reloj, sin `server-only` (lo usan la subida de IMP-UP y los tests; nada de esto llega al cliente).
 *
 * C-IMP4 (literal): «DNI repetido en el archivo: mismo DNI + nombre compatible (igual sin tildes/mayúsculas, o uno
 * contiene al otro) y sin nacimiento en conflicto → UN paciente con teléfonos/emails/coberturas sumados. El resto va a
 * la tabla de conflictos donde el consultorio elige: quedarse con uno, crear el otro sin DNI, o descartar. Sin DNI se
 * importan marcados «Falta DNI»; se deduplican por nombre + nacimiento o teléfono contra el archivo y la base; en la
 * duda → conflictos. Mismo DNI + mismo nombre → «Completar vacíos»: nunca pisa; solo completa vacíos; cada cambio
 * listado en la vista previa y auditado. Mismo DNI + otro nombre → conflicto. Compatible = conjuntos de tokens iguales
 * o contenidos con ≥ 2 tokens en el menor. Los ARCHIVADOS se miran siempre: nunca se crea un duplicado de un
 * archivado; se ofrece «Reactivar».»
 *
 * Entrada: las filas YA normalizadas (IMP-NORM, `normalizeImportPatient`) y una FOTO de los pacientes del consultorio
 * (incluye archivados, con `archivedReason`), que arma IMP-UP con una lectura bajo `runWithRls`. Salida: unidades (una
 * fila suelta o un grupo unificado) con su kind, conflicto, paciente de la base, campos a completar, sugerencias y el
 * id planificado del paciente nuevo. La confirmación (IMP-COMMIT) RE-CHEQUEA contra la base en cada tramo: esta foto
 * es la vista previa, no una garantía (§B.7 paso 3).
 *
 * Orden de las pasadas (y por qué):
 *   1. ERROR: fila sin nombre o sin apellido (`Patient.firstName/lastName` son obligatorios en `lib/validation.ts`).
 *   2. Grupos por DNI del archivo → MERGED o CONFLICT (DNI_NAME_FILE / DOB_FILE) con sugerencia por fila.
 *   3. Filas sin DNI, en orden de fila, contra las unidades que ya existen (incluidas las de DNI): la evidencia fuerte
 *      (misma clave de nombre + teléfono/email/nacimiento) suma la fila a esa unidad; la débil → NODNI_DOUBT.
 *   4. Cada unidad contra la base: externalId (también de archivados) → DNI normalizado → nombre + evidencia.
 * Los grupos de DNI van antes que las filas sin DNI para que una fila sin DNI pueda sumarse a un paciente con DNI del
 * mismo archivo («Ana Gómez» sin DNI y con el mismo celular que «Ana Gómez» con DNI es la misma persona).
 *
 * PHI: `unitKey` = `u<fila líder>` (nunca el DNI): queda en staging después de la purga de `source`/`data`.
 */
import { matchKey } from "@/lib/catalog/normalize";
import { normalizeDocumentId } from "@/lib/public-booking-types";
import { isNoCoverageName } from "./insurers";
import { nameKey, nameKeyTokens, phoneMatchKey } from "./normalize";
// Valor en runtime de `./types` (CF6d · QF-STG): no hay ciclo, `types.ts` solo re-exporta TIPOS de este archivo.
import { PREV_IMPORTED_WARNING, hasListedWarning } from "./types";
import type {
  ExternalSource,
  FillField,
  ImportConflict,
  ImportCounts,
  ImportCoverage,
  ImportDecision,
  ImportPhone,
  ImportRowKind,
  ImportUnit,
  ImportWarningCode,
  NormalizedRow,
} from "./types";

/** Extras por paciente (`Patient_other_contacts_check` de M30: ≤ 5 `otherPhones` y ≤ 5 `otherEmails`). */
export const MAX_EXTRA_CONTACTS = 5;

/**
 * Grupos de DNI de hasta este tamaño buscan el mayor subconjunto compatible probando todos (2^n). Más grande es un
 * DNI cargado como «00000000» en medio archivo: ahí alcanza un goloso desde la primera fila (es un conflicto igual).
 */
const EXACT_SUBSET_MAX = 12;

/** Lo que IMP-UP lee de cada `Patient` del consultorio (TODOS: activos y archivados). */
export type ExistingPatientSnapshot = {
  id: string;
  firstName: string;
  lastName: string;
  /** Tal cual en la base: se compara con `patientDniNorm` (= `patient_dni_norm` de M30). */
  documentId: string | null;
  /** `YYYY-MM-DD` o el `Date` de Prisma (medianoche UTC: la excepción `dateOfBirth`). */
  dateOfBirth: string | Date | null;
  sex: string | null;
  email: string | null;
  phone: string | null;
  otherPhones: string[];
  otherEmails: string[];
  /**
   * La cobertura vigente (la que mostraría la ficha). `isParticular` = la Insurer «Particular» (= sin obra social).
   * `empty` (IMP-COMMIT-2, INT-W3): sin plan, afiliado, copago propio, plan del catálogo ni vigencia: la ÚNICA Particular
   * que el tramo de confirmar reemplaza (`covEmpty` de `patient-import-commit-internal.ts`). Opcional: sin el dato se
   * mira solo plan y afiliado.
   */
  coverage: {
    insurerName: string;
    isParticular: boolean;
    planName: string | null;
    memberId: string | null;
    empty?: boolean;
  } | null;
  archivedAt: Date | string | null;
  archivedReason: string | null;
  externalSource: string | null;
  externalId: string | null;
  /**
   * CF6d · C-QF-IMP1 («Ya importado»): el lote CONFIRMADO más reciente (distinto del que se sube) que dejó una fila
   * `APPLIED` con este paciente como `resultPatientId`. Lo arma la foto de la subida (`loadExistingSnapshotInTx`, CTE
   * con un mapa `jsonb` por paciente; ver `existingSnapshotSql`, INT-W2-H1 / QF-STG2). Opcional: sin el dato (tests
   * viejos, fixtures) no hay «Ya importado».
   */
  prevImport?: PrevImport | null;
};

/** CF6d · C-QF-IMP1: el lote confirmado anterior de un paciente («Ya importado» el `committedAtIso`). */
export type PrevImport = { batchId: string; committedAtIso: string };

export type ClassifyOptions = {
  /** `Patient.externalSource` que va a escribir este lote: el externalId solo matchea dentro de la misma fuente. */
  externalSource: ExternalSource;
  /**
   * Generador del `plannedPatientId` (el id del paciente que el commit va a crear). Inyectable para el test y para
   * reanudar; se llama UNA vez por fila, en orden de fila. Default: id con forma de cuid (`c` + 24 [a-z0-9]), que es
   * lo que acepta el link opaco del reporte (`report.ts`).
   */
  newId?: () => string;
};

export type ClassifiedUnit = ImportUnit & {
  /** La fila de menor número: la que lleva `data` en staging y le da el `unitKey`. */
  leadRowNumber: number;
  /** El id del paciente que crearía esta unidad (= el de la fila líder). */
  plannedPatientId: string;
  /** Uno por fila: las filas que el consultorio separe («Crear sin DNI», «Separar») usan el suyo. */
  plannedPatientIds: Record<number, string>;
  /** Entra sin DNI: «Falta DNI». */
  missingDni: boolean;
  /** NODNI_DOUBT contra otra unidad del ARCHIVO (contra la base va en `matchPatientId`). */
  relatedUnitKey: string | null;
  /** Las filas normalizadas de la unidad, en orden de fila (para el staging y para «Separar»). */
  rowData: NormalizedRow[];
  /**
   * CF6d · C-QF-IMP1: solo en una unidad FILL o SAME cuyo paciente ya entró con OTRO lote confirmado (el más reciente).
   * Con esto la unidad lleva `PREV_IMPORTED` en sus avisos y «No importar» (DISCARD) precargado en todas sus filas.
   */
  prevImport: PrevImport | null;
};

/** Una fila de `PatientImportRow` lista para IMP-UP (sin `source`, que es la fila cruda). */
export type StagingRowDraft = {
  rowNumber: number;
  unitKey: string;
  externalId: string | null;
  kind: ImportRowKind;
  conflict: ImportConflict | null;
  matchPatientId: string | null;
  plannedPatientId: string;
  fillFields: FillField[];
  warnings: ImportWarningCode[];
  /** La fila normalizada propia. */
  data: NormalizedRow;
  /** La unidad unificada: solo en la fila líder (null en el resto). */
  unitData: NormalizedRow | null;
  /** Sugerencia para «Aceptar sugerencias» (no es una decisión: `decision` arranca NULL). */
  suggestedDecision: ImportDecision | null;
  /**
   * CF6d · C-QF-IMP1: decisión PRECARGADA por el sistema (`decidedById`/`decidedAt` quedan NULL: «lo propuso el
   * sistema»). Hoy solo `DISCARD` en todas las filas de una unidad «Ya importado»; null en el resto (arranca sin decidir).
   */
  decision: ImportDecision | null;
  /** CF6d · C-QF-IMP1: `data.prevImport` de la LÍDER (null en las demás filas y en las unidades que no son «Ya importado»). */
  prevImport: PrevImport | null;
};

export type ClassifyResult = {
  /** En orden de fila líder. */
  units: ClassifiedUnit[];
  /** Para `PatientImportBatch.counts` (`byKind` cuenta UNIDADES). */
  counts: ImportCounts;
  /** Lo mismo por FILA. */
  rowsByKind: Record<ImportRowKind, number>;
  conflicts: Record<ImportConflict, number>;
};

/** Mismo resultado que `patient_dni_norm(raw)` de M30 (C-IMP1: «toda consulta por DNI usa patient_dni_norm»). */
export function patientDniNorm(raw: string | null | undefined): string | null {
  return normalizeDocumentId(raw ?? "") || null;
}

/**
 * C-IMP4: «Compatible = conjuntos de tokens iguales o contenidos con ≥ 2 tokens en el menor». Tokens = palabras de
 * `nameKeyTokens` (sin tildes, mayúsculas ni «de/del/la/las/los/y»). «Juan» ⊂ «Juan Pérez» NO es compatible: con una
 * sola palabra en común el riesgo de juntar a dos personas es demasiado alto.
 */
export function namesCompatible(a: Iterable<string>, b: Iterable<string>): boolean {
  return compatibleSets(new Set(a), new Set(b));
}

function compatibleSets(a: Set<string>, b: Set<string>): boolean {
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  if (s.size === 0) return false;
  for (const t of s) if (!l.has(t)) return false;
  return s.size === l.size || s.size >= 2;
}

function equalSets(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

// ─── Trabajo interno ────────────────────────────────────────────────────────────────────────────────────────────────

type RowInfo = {
  row: NormalizedRow;
  tokens: Set<string>;
  nameKey: string;
  dni: string | null;
  phoneKeys: string[];
  emails: string[];
  dob: string | null;
};

type Work = {
  rows: RowInfo[];
  kind: ImportRowKind | null;
  conflict: ImportConflict | null;
  matchPatientId: string | null;
  related: Work | null;
  suggested: Record<number, ImportDecision> | null;
  fillFields: FillField[];
  /** Evidencia acumulada (para las filas sin DNI que vienen después). */
  phoneKeys: Set<string>;
  emails: Set<string>;
  dobs: Set<string>;
  data: NormalizedRow | null;
  extraWarnings: ImportWarningCode[];
  /** CF6d · C-QF-IMP1 (solo FILL/SAME, lo pone `resolveMatch`). */
  prevImport: PrevImport | null;
};

type ExInfo = {
  p: ExistingPatientSnapshot;
  order: number;
  tokens: Set<string>;
  dni: string | null;
  dob: string | null;
  phoneKeys: Set<string>;
  emails: Set<string>;
  archived: boolean;
};

function toInfo(row: NormalizedRow): RowInfo {
  return {
    row,
    tokens: new Set(nameKeyTokens(row.firstName, row.lastName)),
    nameKey: row.nameKey || nameKey(row.firstName, row.lastName),
    dni: patientDniNorm(row.documentId),
    phoneKeys: row.phones.map((p) => p.key),
    emails: row.emails.map((e) => e.toLowerCase()),
    dob: row.dateOfBirth,
  };
}

function newWork(rows: RowInfo[]): Work {
  const w: Work = {
    rows: [],
    kind: null,
    conflict: null,
    matchPatientId: null,
    related: null,
    suggested: null,
    fillFields: [],
    phoneKeys: new Set(),
    emails: new Set(),
    dobs: new Set(),
    data: null,
    extraWarnings: [],
    prevImport: null,
  };
  for (const r of rows) addRow(w, r);
  return w;
}

function addRow(w: Work, r: RowInfo): void {
  // Siempre en orden de fila: una fila sin DNI que se suma DESPUÉS puede ser anterior en el archivo, y la líder (unitKey,
  // `data`, desempates de buildData) es la de menor número.
  let at = w.rows.length;
  while (at > 0 && w.rows[at - 1].row.rowNumber > r.row.rowNumber) at -= 1;
  w.rows.splice(at, 0, r);
  for (const k of r.phoneKeys) w.phoneKeys.add(k);
  for (const e of r.emails) w.emails.add(e);
  if (r.dob) w.dobs.add(r.dob);
}

const evidenceKeys = (phoneKeys: Iterable<string>, emails: Iterable<string>, dob: string | null | Iterable<string>) => {
  const out: string[] = [];
  for (const k of phoneKeys) out.push(`p:${k}`);
  for (const e of emails) out.push(`e:${e}`);
  if (typeof dob === "string") out.push(`d:${dob}`);
  else if (dob) for (const d of dob) out.push(`d:${d}`);
  return out;
};

function pushIndex<T>(idx: Map<string, T[]>, key: string, v: T): void {
  const l = idx.get(key);
  if (!l) idx.set(key, [v]);
  else if (l[l.length - 1] !== v) l.push(v);
}

/** Relación de nombre de una fila con un conjunto de nombres: igual (alguno) > compatible (alguno) > nada. */
function nameRelation(tokens: Set<string>, others: Iterable<Set<string>>): "equal" | "compatible" | null {
  let rel: "compatible" | null = null;
  for (const o of others) {
    if (equalSets(tokens, o)) return "equal";
    if (!rel && compatibleSets(tokens, o)) rel = "compatible";
  }
  return rel;
}

/**
 * §B.5 sin DNI: «misma clave de nombre + mismo nacimiento, teléfono o email → MERGED/FILL; nombre compatible con esa
 * evidencia, o nombre igual sin más datos → NODNI_DOUBT». Dos ajustes, ambos hacia la duda (C-IMP4 «en la duda →
 * conflictos»): nombre igual + teléfono compartido pero nacimientos DISTINTOS (padre e hijo con el mismo nombre y el
 * celular de la casa) es duda, no unión; y nombre igual sin evidencia pero con nacimientos distintos son dos personas
 * (no hay duda que plantear).
 */
function evidenceVerdict(
  rel: "equal" | "compatible" | null,
  sharesEvidence: boolean,
  dobClash: boolean,
): "strong" | "doubt" | null {
  if (!rel) return null;
  if (rel === "equal" && sharesEvidence && !dobClash) return "strong";
  if (sharesEvidence) return "doubt";
  if (rel === "equal" && !dobClash) return "doubt";
  return null;
}

// ─── Unificación de datos ───────────────────────────────────────────────────────────────────────────────────────────

const covKey = (c: ImportCoverage) => `${matchKey(c.insurerName)}|${c.planName ?? ""}|${c.memberId ?? ""}`;

/**
 * Los datos del paciente que crearía / completaría la unidad: nombre de la fila con MÁS palabras (en un grupo
 * «contiene», «Ana López Gómez» le gana a «Ana Gómez»; empate → la primera fila); DNI, nacimiento y sexo de la primera
 * fila que los tenga; teléfonos/emails sumados sin repetir (por clave), principal + ≤ 5 extras (el resto → aviso
 * CONTACTS_OVERFLOW); coberturas sumadas: la primera se importa, las demás «solo se listan» (COVERAGE_EXTRA).
 */
function buildData(rows: RowInfo[]): { data: NormalizedRow; warnings: ImportWarningCode[] } {
  const lead = rows[0].row;
  let nameFrom = rows[0];
  for (const r of rows) if (r.tokens.size > nameFrom.tokens.size) nameFrom = r;
  const phones: ImportPhone[] = [];
  const phoneSeen = new Set<string>();
  const emails: string[] = [];
  const coverages: ImportCoverage[] = [];
  const covSeen = new Set<string>();
  const warnings: ImportWarningCode[] = [];
  let overflow = false;
  for (const { row } of rows) {
    for (const p of row.phones) {
      if (phoneSeen.has(p.key)) continue;
      phoneSeen.add(p.key);
      if (phones.length > MAX_EXTRA_CONTACTS) overflow = true;
      else phones.push(p);
    }
    for (const e of row.emails) {
      const v = e.toLowerCase();
      if (emails.includes(v)) continue;
      if (emails.length > MAX_EXTRA_CONTACTS) overflow = true;
      else emails.push(v);
    }
    for (const c of row.coverages) {
      const k = covKey(c);
      if (covSeen.has(k)) continue;
      covSeen.add(k);
      coverages.push(c);
    }
    for (const w of row.warnings) if (!warnings.includes(w)) warnings.push(w);
  }
  const extra: ImportWarningCode[] = [];
  if (overflow) extra.push("CONTACTS_OVERFLOW");
  if (coverages.length > 1) extra.push("COVERAGE_EXTRA");
  for (const w of extra) if (!warnings.includes(w)) warnings.push(w);
  const firstOf = <T>(f: (r: NormalizedRow) => T | null): T | null => {
    for (const { row } of rows) {
      const v = f(row);
      if (v !== null && v !== undefined) return v;
    }
    return null;
  };
  const data: NormalizedRow = {
    rowNumber: lead.rowNumber,
    firstName: nameFrom.row.firstName,
    lastName: nameFrom.row.lastName,
    nameKey: nameFrom.nameKey,
    documentId: firstOf((r) => patientDniNorm(r.documentId)),
    dateOfBirth: firstOf((r) => r.dateOfBirth),
    sex: firstOf((r) => r.sex),
    phones,
    emails,
    coverages,
    externalId: firstOf((r) => r.externalId),
    warnings,
  };
  return { data, warnings };
}

// ─── Contra la base: «Completar vacíos» ─────────────────────────────────────────────────────────────────────────────

/** Orden canónico (el de `IMPORT_FIELD_LABELS` de copy.ts): la vista previa y el audit listan en este orden. */
const FILL_ORDER: FillField[] = [
  "documentId",
  "dateOfBirth",
  "sex",
  "phone",
  "email",
  "otherPhones",
  "otherEmails",
  "coverage",
  "memberId",
  "planName",
  "externalId",
];

const ymdOf = (v: string | Date | null): string | null =>
  v === null ? null : typeof v === "string" ? v.slice(0, 10) || null : Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10); // dateOfBirth = medianoche UTC (excepción de AGENTS §4)

/**
 * Qué completaría la unidad en `p` SIN pisar nada (C-IMP4, §B.7 paso 7): un campo entra solo si en la base está vacío.
 * Un teléfono/email distinto del principal va a «Otros» si hay lugar (≤ 5). Cobertura: si no tiene (o tiene la
 * «Particular», que es la forma de decir «sin obra social») → «Obra social»; si tiene LA MISMA (por matchKey) sin
 * afiliado o sin plan → esos. Nunca el nombre. El externalId entra si falta: el commit lo escribe y reimportar
 * después lo encuentra por ahí (C-IMP6); listarlo es «cada cambio listado».
 */
function computeFill(d: NormalizedRow, ex: ExInfo): FillField[] {
  const p = ex.p;
  const out = new Set<FillField>();
  if (d.documentId && !ex.dni) out.add("documentId");
  if (d.dateOfBirth && !ex.dob) out.add("dateOfBirth");
  if (d.sex && !p.sex) out.add("sex");
  const newPhones = d.phones.filter((ph) => !ex.phoneKeys.has(ph.key));
  if (newPhones.length > 0) {
    if (!p.phone) out.add("phone");
    const rest = p.phone ? newPhones.length : newPhones.length - 1;
    if (rest > 0 && p.otherPhones.length < MAX_EXTRA_CONTACTS) out.add("otherPhones");
  }
  const newEmails = d.emails.filter((e) => !ex.emails.has(e));
  if (newEmails.length > 0) {
    if (!p.email) out.add("email");
    const rest = p.email ? newEmails.length : newEmails.length - 1;
    if (rest > 0 && p.otherEmails.length < MAX_EXTRA_CONTACTS) out.add("otherEmails");
  }
  const c = d.coverages[0];
  if (c && !isNoCoverageName(c.insurerName)) {
    // IMP-COMMIT-2 (INT-W3): la Particular se reemplaza solo si está VACÍA, igual que el tramo (un copago propio es un dato
    // del consultorio y no se pisa): la vista previa no promete «Obra social» cuando el commit la va a dejar.
    const particularEmpty = (cv: NonNullable<ExistingPatientSnapshot["coverage"]>) =>
      cv.empty ?? (cv.planName === null && cv.memberId === null);
    if (!p.coverage || (p.coverage.isParticular && particularEmpty(p.coverage))) out.add("coverage");
    else if (matchKey(p.coverage.insurerName) === matchKey(c.insurerName)) {
      if (c.memberId && !p.coverage.memberId) out.add("memberId");
      if (c.planName && !p.coverage.planName) out.add("planName");
    }
  }
  if (d.externalId && !p.externalId) out.add("externalId");
  return FILL_ORDER.filter((f) => out.has(f));
}

// ─── Grupo de DNI en el archivo ─────────────────────────────────────────────────────────────────────────────────────

const dobClashes = (a: string | null, b: string | null) => a !== null && b !== null && a !== b;

/**
 * El mayor subconjunto de filas mutuamente compatibles (nombre compatible y sin nacimiento en conflicto). Empate → el
 * que tiene la fila más chica (así la sugerencia es estable y favorece a la primera aparición). Devuelve índices.
 */
function bestSubset(rows: RowInfo[], ok: (i: number, j: number) => boolean): number[] {
  const n = rows.length;
  if (n > EXACT_SUBSET_MAX) {
    const chosen: number[] = [];
    for (let i = 0; i < n; i++) if (chosen.every((j) => ok(i, j))) chosen.push(i);
    return chosen;
  }
  let best = 0;
  let bestSize = 0;
  for (let mask = 1; mask < 1 << n; mask++) {
    const idx: number[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) idx.push(i);
    if (idx.length < bestSize) continue;
    let valid = true;
    for (let a = 0; a < idx.length && valid; a++) for (let b = a + 1; b < idx.length && valid; b++) valid = ok(idx[a], idx[b]);
    if (!valid) continue;
    if (idx.length > bestSize || prefersLower(mask, best, n)) {
      best = mask;
      bestSize = idx.length;
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (best & (1 << i)) out.push(i);
  return out;
}

/** ¿`a` contiene la fila más chica en la que `a` y `b` difieren? */
function prefersLower(a: number, b: number, n: number): boolean {
  for (let i = 0; i < n; i++) {
    const ia = (a >> i) & 1;
    const ib = (b >> i) & 1;
    if (ia !== ib) return ia === 1;
  }
  return false;
}

function classifyDniGroup(w: Work): void {
  const rows = w.rows;
  const nameOk = (i: number, j: number) => compatibleSets(rows[i].tokens, rows[j].tokens);
  const dobOk = (i: number, j: number) => !dobClashes(rows[i].dob, rows[j].dob);
  let anyName = false;
  let anyDob = false;
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      if (!nameOk(i, j)) anyName = true;
      if (!dobOk(i, j)) anyDob = true;
    }
  if (!anyName && !anyDob) return; // se unifica (MERGED o, contra la base, FILL/SAME/…)
  w.kind = "CONFLICT";
  w.conflict = anyName ? "DNI_NAME_FILE" : "DOB_FILE";
  const keep = new Set(bestSubset(rows, (i, j) => nameOk(i, j) && dobOk(i, j)));
  // Lo que no entra en el subconjunto se sugiere «Crear sin DNI» (no «Descartar»): no se pierde un paciente por una
  // sugerencia aceptada en bloque.
  w.suggested = Object.fromEntries(rows.map((r, i) => [r.row.rowNumber, keep.has(i) ? "KEEP" : "NO_DNI"]));
}

// ─── Clasificación ──────────────────────────────────────────────────────────────────────────────────────────────────

function defaultPlannedId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  let s = "c";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s;
}

const zeroKinds = (): Record<ImportRowKind, number> => ({
  NEW: 0,
  MERGED: 0,
  FILL: 0,
  SAME: 0,
  REACTIVATE: 0,
  CONFLICT: 0,
  ERROR: 0,
});

export function classifyImport(
  rows: readonly NormalizedRow[],
  existing: readonly ExistingPatientSnapshot[],
  opts: ClassifyOptions,
): ClassifyResult {
  const newId = opts.newId ?? defaultPlannedId;
  const sorted = [...rows].sort((a, b) => a.rowNumber - b.rowNumber);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].rowNumber === sorted[i - 1].rowNumber) throw new Error(`IMP-CLS: fila ${sorted[i].rowNumber} repetida`);
  const planned = new Map<number, string>();
  for (const r of sorted) planned.set(r.rowNumber, newId());

  const works: Work[] = [];
  const infos = sorted.map(toInfo);

  // 1. Sin nombre o sin apellido → ERROR (no entra en ninguna deduplicación).
  const valid: RowInfo[] = [];
  for (const info of infos) {
    if (!info.row.firstName || !info.row.lastName) {
      const w = newWork([info]);
      w.kind = "ERROR";
      if (!info.row.warnings.includes("NAME_MISSING")) w.extraWarnings.push("NAME_MISSING");
      works.push(w);
    } else valid.push(info);
  }

  // 2. Grupos por DNI (normalizado) del archivo.
  const byDni = new Map<string, RowInfo[]>();
  const noDni: RowInfo[] = [];
  for (const info of valid) {
    if (!info.dni) {
      noDni.push(info);
      continue;
    }
    const l = byDni.get(info.dni);
    if (l) l.push(info);
    else byDni.set(info.dni, [info]);
  }
  const fileIdx = new Map<string, Work[]>();
  const indexRow = (w: Work, r: RowInfo) => {
    for (const k of evidenceKeys(r.phoneKeys, r.emails, r.dob)) pushIndex(fileIdx, k, w);
    pushIndex(fileIdx, `n:${r.nameKey}`, w);
  };
  for (const group of byDni.values()) {
    const w = newWork(group);
    if (group.length > 1) classifyDniGroup(w);
    works.push(w);
    for (const r of group) indexRow(w, r);
  }

  // 3. Sin DNI, en orden de fila, contra lo que ya hay en el archivo.
  const leadOf = (w: Work) => w.rows[0].row.rowNumber;
  for (const r of noDni) {
    const cands = new Set<Work>();
    for (const k of evidenceKeys(r.phoneKeys, r.emails, r.dob)) for (const w of fileIdx.get(k) ?? []) cands.add(w);
    for (const w of fileIdx.get(`n:${r.nameKey}`) ?? []) cands.add(w);
    const strong: Work[] = [];
    const doubt: Work[] = [];
    for (const w of cands) {
      if (w.kind === "ERROR") continue;
      const rel = nameRelation(
        r.tokens,
        w.rows.map((x) => x.tokens),
      );
      const shares =
        r.phoneKeys.some((k) => w.phoneKeys.has(k)) || r.emails.some((e) => w.emails.has(e)) || (!!r.dob && w.dobs.has(r.dob));
      const clash = !!r.dob && w.dobs.size > 0 && !w.dobs.has(r.dob);
      let v = evidenceVerdict(rel, shares, clash);
      // Sumarse a una unidad que ya es un conflicto la volvería más confusa: queda como duda aparte.
      if (v === "strong" && w.kind === "CONFLICT") v = "doubt";
      if (v === "strong") strong.push(w);
      else if (v === "doubt") doubt.push(w);
    }
    if (strong.length === 1 && doubt.length === 0) {
      addRow(strong[0], r);
      indexRow(strong[0], r);
      continue;
    }
    const w = newWork([r]);
    if (strong.length + doubt.length > 0) {
      w.kind = "CONFLICT";
      w.conflict = "NODNI_DOUBT";
      w.related = [...strong, ...doubt].sort((a, b) => leadOf(a) - leadOf(b))[0];
      w.suggested = { [r.row.rowNumber]: "CREATE" };
    }
    works.push(w);
    indexRow(w, r);
  }

  // 4. Contra la base.
  const ex: ExInfo[] = existing.map((p, order) => ({
    p,
    order,
    tokens: new Set(nameKeyTokens(p.firstName, p.lastName)),
    dni: patientDniNorm(p.documentId),
    dob: ymdOf(p.dateOfBirth),
    phoneKeys: new Set([p.phone, ...p.otherPhones].map((v) => phoneMatchKey(v)).filter((k): k is string => !!k)),
    emails: new Set([p.email, ...p.otherEmails].filter((v): v is string => !!v).map((v) => v.trim().toLowerCase())),
    archived: p.archivedAt !== null && p.archivedAt !== undefined,
  }));
  const exByExt = new Map<string, ExInfo[]>();
  const exByDni = new Map<string, ExInfo[]>();
  const exIdx = new Map<string, ExInfo[]>();
  for (const e of ex) {
    if (e.p.externalId && e.p.externalSource === opts.externalSource) pushIndex(exByExt, e.p.externalId, e);
    if (e.dni) pushIndex(exByDni, e.dni, e);
    for (const k of evidenceKeys(e.phoneKeys, e.emails, e.dob)) pushIndex(exIdx, k, e);
    pushIndex(exIdx, `n:${setKeyOf(e.tokens)}`, e);
  }
  // Activo primero (el único parcial de M30 garantiza a lo sumo uno), después por orden de la foto.
  const preferActive = (l: ExInfo[]) => [...l].sort((a, b) => Number(a.archived) - Number(b.archived) || a.order - b.order);

  const conflictWith = (w: Work, code: ImportConflict, e: ExInfo, decision: ImportDecision) => {
    w.kind = "CONFLICT";
    w.conflict = code;
    w.matchPatientId = e.p.id;
    w.suggested = Object.fromEntries(w.rows.map((r) => [r.row.rowNumber, decision]));
  };
  const resolveMatch = (w: Work, e: ExInfo) => {
    if (!w.rows.some((r) => compatibleSets(r.tokens, e.tokens))) return conflictWith(w, "DNI_NAME_DB", e, "NO_DNI");
    if (e.archived && e.p.archivedReason !== "import_undo") return conflictWith(w, "ARCHIVED", e, "REACTIVATE");
    w.matchPatientId = e.p.id;
    w.fillFields = computeFill(w.data as NormalizedRow, e);
    w.kind = e.archived ? "REACTIVATE" : w.fillFields.length > 0 ? "FILL" : "SAME";
    // CF6d · C-QF-IMP1: «Ya importado» SOLO en FILL/SAME (la ficha está viva y la importó otro lote confirmado). Nunca
    // REACTIVATE (la ficha de un «Import deshecho» está archivada y su lote quedó UNDONE: volver a traerla es lo que el
    // consultorio quiere), ni CONFLICT (la decisión es del consultorio: precargar «No importar» la escondería), ni
    // NEW/MERGED (no hay ficha). Acá adentro solo se llega con la unidad ya resuelta contra UNA ficha (los conflictos
    // salen antes por `conflictWith`).
    if ((w.kind === "FILL" || w.kind === "SAME") && e.p.prevImport) {
      w.prevImport = e.p.prevImport;
      if (!w.extraWarnings.includes(PREV_IMPORTED_WARNING)) w.extraWarnings.push(PREV_IMPORTED_WARNING);
    }
  };

  for (const w of works) {
    if (w.kind === "ERROR") {
      w.data = w.rows[0].row;
      continue;
    }
    const built = buildData(w.rows);
    w.data = built.data;
    w.extraWarnings.push(...built.warnings.filter((x) => x === "CONTACTS_OVERFLOW" || x === "COVERAGE_EXTRA"));
    const dni = built.data.documentId;
    if (w.kind === "CONFLICT") {
      // Conflicto del archivo: se resuelve antes de mirar la base. El paciente de la base con ese DNI va como dato.
      if (dni && !w.matchPatientId) w.matchPatientId = preferActive(exByDni.get(dni) ?? [])[0]?.p.id ?? null;
      continue;
    }
    const extHits = new Set<ExInfo>();
    for (const r of w.rows) if (r.row.externalId) for (const e of exByExt.get(r.row.externalId) ?? []) extHits.add(e);
    const dniHits = dni ? preferActive(exByDni.get(dni) ?? []) : [];
    const dniActive = dniHits.find((e) => !e.archived) ?? null;
    if (extHits.size > 0) {
      const e = preferActive([...extHits])[0];
      // El id externo dice «esta ficha» y el DNI dice «otra ficha activa»: no se elige solo.
      if (dniActive && dniActive !== e) conflictWith(w, "DNI_NAME_DB", dniActive, "NO_DNI");
      else resolveMatch(w, e);
      continue;
    }
    if (dni) {
      if (dniActive) resolveMatch(w, dniActive);
      else if (dniHits.length > 0) {
        // Solo archivados con ese DNI: nunca un duplicado (el único crudo de DNI incluye archivados). Un «Import
        // deshecho» se reactiva; uno archivado a mano es una decisión del consultorio → conflicto ARCHIVED.
        resolveMatch(w, dniHits.find((e) => e.p.archivedReason === "import_undo") ?? dniHits[0]);
      }
      continue;
    }
    // Sin DNI: nombre + evidencia contra la base (activos y archivados).
    const cands = new Set<ExInfo>();
    for (const k of evidenceKeys(w.phoneKeys, w.emails, w.dobs)) for (const e of exIdx.get(k) ?? []) cands.add(e);
    for (const r of w.rows) for (const e of exIdx.get(`n:${r.nameKey}`) ?? []) cands.add(e);
    const strong: ExInfo[] = [];
    const doubt: ExInfo[] = [];
    for (const e of cands) {
      const rel = nameRelation(e.tokens, w.rows.map((r) => r.tokens));
      const shares =
        [...e.phoneKeys].some((k) => w.phoneKeys.has(k)) || [...e.emails].some((m) => w.emails.has(m)) || (!!e.dob && w.dobs.has(e.dob));
      const clash = !!e.dob && w.dobs.size > 0 && !w.dobs.has(e.dob);
      const v = evidenceVerdict(rel, shares, clash);
      if (v === "strong") strong.push(e);
      else if (v === "doubt") doubt.push(e);
    }
    if (strong.length === 1 && doubt.length === 0) resolveMatch(w, strong[0]);
    else if (strong.length + doubt.length > 0) {
      const e = [...strong, ...doubt].sort((a, b) => a.order - b.order)[0];
      conflictWith(w, "NODNI_DOUBT", e, "CREATE");
    }
  }

  // 5. Salida.
  works.sort((a, b) => leadOf(a) - leadOf(b));
  const keyOf = (w: Work) => `u${leadOf(w)}`;
  const units: ClassifiedUnit[] = works.map((w) => {
    const rowNumbers = w.rows.map((r) => r.row.rowNumber).sort((a, b) => a - b);
    const lead = rowNumbers[0];
    const kind: ImportRowKind = w.kind ?? (w.rows.length > 1 ? "MERGED" : "NEW");
    const warnings: ImportWarningCode[] = [];
    for (const r of w.rows) for (const x of r.row.warnings) if (!warnings.includes(x)) warnings.push(x);
    for (const x of w.extraWarnings) if (!warnings.includes(x)) warnings.push(x);
    const rowData = [...w.rows].sort((a, b) => a.row.rowNumber - b.row.rowNumber).map((r) => r.row);
    return {
      unitKey: keyOf(w),
      kind,
      rowNumbers,
      data: w.data,
      conflict: w.conflict,
      matchPatientId: w.matchPatientId,
      suggested: w.suggested,
      fillFields: w.fillFields,
      warnings,
      leadRowNumber: lead,
      plannedPatientId: planned.get(lead) as string,
      plannedPatientIds: Object.fromEntries(rowNumbers.map((n) => [n, planned.get(n) as string])),
      missingDni: kind !== "ERROR" && !w.data?.documentId,
      relatedUnitKey: w.related ? keyOf(w.related) : null,
      rowData,
      prevImport: (kind === "FILL" || kind === "SAME") && w.prevImport ? w.prevImport : null,
    };
  });

  const byKind = zeroKinds();
  const rowsByKind = zeroKinds();
  const conflicts: Record<ImportConflict, number> = {
    DNI_NAME_FILE: 0,
    DOB_FILE: 0,
    DNI_NAME_DB: 0,
    ARCHIVED: 0,
    NODNI_DOUBT: 0,
  };
  for (const u of units) {
    byKind[u.kind] += 1;
    rowsByKind[u.kind] += u.rowNumbers.length;
    if (u.conflict) conflicts[u.conflict] += 1;
  }
  const counts: ImportCounts = {
    rows: sorted.length,
    units: units.length,
    byKind,
    // C-QF-IMP1: «Ya importado» es informativo (tiene su pestaña): solo no suma (`hasListedWarning`, de QF-K).
    withWarnings: units.filter((u) => hasListedWarning(u.warnings)).length,
    noDni: units.filter((u) => u.missingDni).length,
    undecided: byKind.CONFLICT,
  };
  return { units, counts, rowsByKind, conflicts };
}

function setKeyOf(tokens: Set<string>): string {
  return [...tokens].sort().join(" ");
}

/**
 * Una `PatientImportRow` por fila del archivo (IMP-UP las inserta en lotes de 1.000). La líder lleva la unidad
 * unificada en `unitData` y los avisos de la unidad (CONTACTS_OVERFLOW, COVERAGE_EXTRA, PREV_IMPORTED); cada fila lleva
 * su propia fila normalizada en `data` (es lo que se crea si el consultorio la separa).
 *
 * CF6d · C-QF-IMP1: una unidad «Ya importado» sale con `decision = DISCARD` en TODAS sus filas (FILL/SAME: la decisión es
 * de la unidad entera, `isUnitWideDecision`) y `prevImport` en la líder. Un clic («Completar vacíos») la vuelve a null.
 */
export function stagingRowsFor(units: readonly ClassifiedUnit[]): StagingRowDraft[] {
  const out: StagingRowDraft[] = [];
  for (const u of units) {
    for (const d of u.rowData) {
      const isLead = d.rowNumber === u.leadRowNumber;
      out.push({
        rowNumber: d.rowNumber,
        unitKey: u.unitKey,
        externalId: d.externalId,
        kind: u.kind,
        conflict: u.conflict,
        matchPatientId: u.matchPatientId,
        plannedPatientId: u.plannedPatientIds[d.rowNumber],
        fillFields: u.fillFields,
        warnings: isLead ? u.warnings : [...d.warnings],
        data: d,
        unitData: isLead ? u.data : null,
        suggestedDecision: u.suggested?.[d.rowNumber] ?? null,
        decision: u.prevImport ? "DISCARD" : null,
        prevImport: isLead ? u.prevImport : null,
      });
    }
  }
  return out;
}

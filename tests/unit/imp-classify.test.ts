/**
 * BC1 · IMP-CLS: clasificación del import de pacientes (C-IMP4 literal, `bc-design-imp.md` §B.4-B.5) y generador
 * sintético que reproduce las estadísticas del archivo real (§E). SOLO datos sintéticos: el archivo real de `.docs/`
 * nunca se abre.
 *
 * Los conteos esperados salen de la VERDAD del generador (cómo plantó cada fila), no de correr el clasificador: si el
 * clasificador cambia de criterio, el test lo dice.
 */
import { describe, expect, it } from "vitest";
import { matchKey } from "@/lib/catalog/normalize";
import { normalizeImportPatient, nameKeyTokens } from "@/lib/patient-import/normalize";
import {
  classifyImport,
  namesCompatible,
  stagingRowsFor,
  type ClassifiedUnit,
  type ClassifyResult,
  type ExistingPatientSnapshot,
} from "@/lib/patient-import/classify";
import { groupImportCoverages, isNoCoverageName } from "@/lib/patient-import/insurers";
import type { NormalizedRow } from "@/lib/patient-import/types";
import {
  SYNTH_STATS,
  SYNTH_TODAY,
  generateSynthImport,
  toDrappCsv,
  type SynthDataset,
  type SynthRow,
} from "../fixtures/patient-import/synth";

// Un solo dataset por archivo (generarlo es lo caro); cada test lo lee, ninguno lo muta.
const DS: SynthDataset = generateSynthImport();
const DSX: SynthDataset = generateSynthImport({ existing: true });

const seqIds = () => {
  let n = 0;
  return () => `cplan${String(++n).padStart(6, "0")}`;
};
const run = (ds: SynthDataset): ClassifyResult =>
  classifyImport(ds.normalized, ds.existing, { externalSource: "drapp", newId: seqIds() });

function unitOfRow(res: ClassifyResult): Map<number, ClassifiedUnit> {
  const m = new Map<number, ClassifiedUnit>();
  for (const u of res.units) for (const r of u.rowNumbers) m.set(r, u);
  return m;
}

/** Fila normalizada a mano (tests chicos). */
function row(rowNumber: number, raw: Parameters<typeof normalizeImportPatient>[0]): NormalizedRow {
  return { ...normalizeImportPatient(raw, { today: SYNTH_TODAY }), rowNumber };
}

function existing(over: Partial<ExistingPatientSnapshot> & { id: string }): ExistingPatientSnapshot {
  return {
    firstName: "Ana",
    lastName: "López Gómez",
    documentId: null,
    dateOfBirth: null,
    sex: null,
    email: null,
    phone: null,
    otherPhones: [],
    otherEmails: [],
    coverage: null,
    archivedAt: null,
    archivedReason: null,
    externalSource: null,
    externalId: null,
    ...over,
  };
}

const classify = (rows: NormalizedRow[], ex: ExistingPatientSnapshot[] = []) =>
  classifyImport(rows, ex, { externalSource: "drapp", newId: seqIds() });

// ─── Generador: estadísticas de §E ──────────────────────────────────────────────────────────────────────────────────

function dniGroups(rows: SynthRow[]): SynthRow[][] {
  const by = new Map<string, SynthRow[]>();
  for (const r of rows) {
    const d = r.normalized.documentId;
    if (!d) continue;
    if (!by.has(d)) by.set(d, []);
    by.get(d)!.push(r);
  }
  return [...by.values()].filter((g) => g.length > 1);
}

const tokSet = (r: SynthRow) => new Set(nameKeyTokens(r.normalized.firstName, r.normalized.lastName));
const eqSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((t) => b.has(t));

/** Clase de nombre de un grupo, recalculada desde las celdas (no desde la etiqueta del generador). */
function nameClassOf(g: SynthRow[]): string {
  const sets = g.map(tokSet);
  const pairs: [number, number][] = [];
  for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) pairs.push([i, j]);
  const compatible = ([i, j]: [number, number]) => namesCompatibleLocal(sets[i], sets[j]);
  if (pairs.every(compatible)) return pairs.every(([i, j]) => eqSet(sets[i], sets[j])) ? "identical" : "contains";
  const [i, j] = pairs.find((p) => !compatible(p)) as [number, number];
  const lastI = new Set(nameKeyTokens(g[i].normalized.lastName));
  const lastJ = new Set(nameKeyTokens(g[j].normalized.lastName));
  if (eqSet(lastI, lastJ)) return "sameSurname";
  return [...sets[i]].some((t) => sets[j].has(t)) ? "partial" : "distinct";
}

/** C-IMP4 escrito acá a mano a propósito (el test no usa el símbolo bajo test para medir el generador). */
function namesCompatibleLocal(a: Set<string>, b: Set<string>): boolean {
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  if (s.size === 0 || ![...s].every((t) => l.has(t))) return false;
  return s.size === l.size || s.size >= 2;
}

function sharedRows(rows: SynthRow[], keysOf: (r: SynthRow) => string[]) {
  const owners = new Map<string, Set<string>>();
  for (const r of rows)
    for (const k of keysOf(r)) {
      if (!owners.has(k)) owners.set(k, new Set());
      owners.get(k)!.add(r.personId);
    }
  const count = rows.filter((r) => keysOf(r).some((k) => owners.get(k)!.size > 1)).length;
  const maxFamily = Math.max(...[...owners.values()].map((s) => s.size));
  return { count, maxFamily };
}

describe("IMP-CLS · generador sintético (§E)", () => {
  it("[IMP-CLS1] 6.231 filas; grupos de DNI repetido 2:513 / 3:72 / 4:14 / 5:4 (603 grupos, 1.318 filas); determinístico por semilla", () => {
    expect(DS.rows).toHaveLength(SYNTH_STATS.rows);
    const groups = dniGroups(DS.rows);
    const hist: Record<number, number> = {};
    for (const g of groups) hist[g.length] = (hist[g.length] ?? 0) + 1;
    expect(hist).toEqual(SYNTH_STATS.dniGroups);
    expect(groups).toHaveLength(SYNTH_STATS.dniGroupCount);
    expect(groups.reduce((a, g) => a + g.length, 0)).toBe(SYNTH_STATS.dniGroupRows);
    expect(DS.rows.map((r) => r.rowNumber)).toEqual(DS.rows.map((_, i) => i + 2));
    // Misma semilla → mismo archivo byte a byte; otra semilla → otro archivo con los mismos conteos.
    expect(toDrappCsv(generateSynthImport().rows)).toBe(toDrappCsv(DS.rows));
    const other = generateSynthImport({ seed: 7 });
    expect(toDrappCsv(other.rows)).not.toBe(toDrappCsv(DS.rows));
    expect(dniGroups(other.rows)).toHaveLength(SYNTH_STATS.dniGroupCount);
    // Prender la foto de la base no cambia el archivo.
    expect(toDrappCsv(DSX.rows)).toBe(toDrappCsv(DS.rows));
  });

  it("[IMP-CLS2] clases de nombre 353 idéntico / 103 contiene / 52 mismo apellido / 23 parcial / 72 distinto; 26 grupos con nacimiento en conflicto", () => {
    const classes: Record<string, number> = {};
    let dobConflicts = 0;
    for (const g of dniGroups(DS.rows)) {
      const c = nameClassOf(g);
      classes[c] = (classes[c] ?? 0) + 1;
      const dobs = new Set(g.map((r) => r.normalized.dateOfBirth).filter(Boolean));
      if (dobs.size > 1) dobConflicts += 1;
    }
    expect(classes).toEqual(SYNTH_STATS.nameClasses);
    expect(dobConflicts).toBe(SYNTH_STATS.dobConflictGroups);
  });

  it("[IMP-CLS3] 901 sin DNI (78 sin DNI ni contacto); 752 emails y 797 teléfonos compartidos entre personas distintas (familias ≤ 8); 93 con 2 teléfonos; 45 con 2-3 emails", () => {
    const noDni = DS.rows.filter((r) => !r.raw.identification);
    expect(noDni).toHaveLength(SYNTH_STATS.noDni);
    expect(noDni.filter((r) => !r.raw.phones && !r.raw.emails)).toHaveLength(SYNTH_STATS.noDniNoContact);
    const phones = sharedRows(DS.rows, (r) => r.normalized.phones.map((p) => p.key));
    const emails = sharedRows(DS.rows, (r) => r.normalized.emails);
    expect(phones.count).toBe(SYNTH_STATS.sharedPhoneRows);
    expect(emails.count).toBe(SYNTH_STATS.sharedEmailRows);
    expect(phones.maxFamily).toBe(SYNTH_STATS.maxFamily);
    expect(emails.maxFamily).toBe(SYNTH_STATS.maxFamily);
    expect(DS.rows.filter((r) => r.normalized.phones.length === 2)).toHaveLength(SYNTH_STATS.twoPhones);
    expect(DS.rows.filter((r) => r.normalized.phones.length > 2)).toHaveLength(0);
    expect(DS.rows.filter((r) => r.normalized.emails.length >= 2 && r.normalized.emails.length <= 3)).toHaveLength(
      SYNTH_STATS.multiEmails,
    );
  });

  it("[IMP-CLS4] formatos: DNI (8/7/6/9/10/11 dígitos, con puntos, alfanumérico), celulares en 3 formatos, 2.233 nacimientos ISO, 212 con sexo, 564 coberturas (204 escrituras; 222 con « - », 171 con «#»)", () => {
    const fmt: Record<string, number> = {};
    for (const r of DS.rows) if (r.dniFormat) fmt[r.dniFormat] = (fmt[r.dniFormat] ?? 0) + 1;
    expect(fmt).toEqual(SYNTH_STATS.dniFormats);
    const raw = (k: keyof SynthRow["raw"]) => DS.rows.map((r) => r.raw[k]);
    expect(raw("identification").filter((v) => /^\d{2}\.\d{3}\.\d{3}$/.test(v))).toHaveLength(3);
    // CUIT → los 8 del medio con aviso.
    const cuits = DS.rows.filter((r) => r.dniFormat === "d11");
    for (const r of cuits) {
      expect(r.normalized.documentId).toBe(r.raw.identification.slice(2, 10));
      expect(r.normalized.warnings).toContain("DNI_FROM_CUIT");
    }
    const ph = raw("phones").join(" | ");
    expect(ph).toMatch(/\+54 911 \d{8}/);
    expect(ph).toMatch(/\+54 9 11 \d{4} \d{4}/);
    expect(ph).toMatch(/\+54911\d{8}/);
    const mobiles = DS.rows.flatMap((r) => r.normalized.phones).filter((p) => p.e164);
    expect(mobiles.length).toBeGreaterThan(3000);
    for (const p of mobiles) expect(p.value).toMatch(/^\+549\d{10}$/);
    expect(raw("dob").filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v))).toHaveLength(SYNTH_STATS.isoDob);
    expect(DS.rows.filter((r) => r.normalized.dateOfBirth)).toHaveLength(SYNTH_STATS.isoDob);
    expect(DS.rows.filter((r) => r.normalized.sex)).toHaveLength(SYNTH_STATS.withSex);
    const cov = raw("financiers").filter(Boolean);
    expect(cov).toHaveLength(SYNTH_STATS.coverages);
    expect(cov.filter((v) => v.includes(" - "))).toHaveLength(SYNTH_STATS.coverageWithDash);
    expect(cov.filter((v) => v.includes("#"))).toHaveLength(SYNTH_STATS.coverageWithHash);
    const names = new Set(DS.rows.flatMap((r) => r.normalized.coverages.map((c) => c.insurerName)));
    expect(names.size).toBe(SYNTH_STATS.coverageSpellings);
    // Ningún dato de contacto real: solo dominios reservados para ejemplos.
    for (const e of DS.rows.flatMap((r) => r.normalized.emails)) expect(e).toMatch(/@example\.(com|org|net)$/);
  });
});

// ─── Clasificación ──────────────────────────────────────────────────────────────────────────────────────────────────

describe("IMP-CLS · clasificación (C-IMP4)", () => {
  it("[IMP-CLS5] el archivo sintético clasifica con los conteos esperados por bucket (unidades, filas, conflictos, sugerencias, «Falta DNI»)", () => {
    for (const ds of [DS, DSX]) {
      const res = run(ds);
      // Cada fila en exactamente una unidad.
      const all = res.units.flatMap((u) => u.rowNumbers).sort((a, b) => a - b);
      expect(all).toEqual(ds.rows.map((r) => r.rowNumber));
      const unitsByKind = Object.fromEntries(Object.keys(ds.expected.unitsByKind).map((k) => [k, 0]));
      const rowsByKind = { ...unitsByKind };
      const conflicts = Object.fromEntries(Object.keys(ds.expected.conflicts).map((k) => [k, 0]));
      const suggested: Record<string, number> = {};
      for (const u of res.units) {
        unitsByKind[u.kind] += 1;
        rowsByKind[u.kind] += u.rowNumbers.length;
        if (u.conflict) conflicts[u.conflict] += 1;
        for (const d of Object.values(u.suggested ?? {})) suggested[d] = (suggested[d] ?? 0) + 1;
      }
      expect(unitsByKind).toEqual(ds.expected.unitsByKind);
      expect(rowsByKind).toEqual(ds.expected.rowsByKind);
      expect(conflicts).toEqual(ds.expected.conflicts);
      expect(suggested).toEqual(ds.expected.suggested);
      expect(res.units.filter((u) => u.kind !== "ERROR" && u.missingDni)).toHaveLength(ds.expected.missingDniUnits);
      // Los conteos del resultado (los que van a PatientImportBatch.counts) dicen lo mismo.
      expect(res.counts.rows).toBe(SYNTH_STATS.rows);
      expect(res.counts.units).toBe(res.units.length);
      expect(res.counts.byKind).toEqual(ds.expected.unitsByKind);
      expect(res.rowsByKind).toEqual(ds.expected.rowsByKind);
      expect(res.counts.noDni).toBe(ds.expected.missingDniUnits);
      expect(res.counts.undecided).toBe(ds.expected.unitsByKind.CONFLICT);
    }
  });

  it("[IMP-CLS6] 6.231 filas clasifican en < 1 s (con 3.000+ pacientes en la base)", () => {
    expect(DSX.existing.length).toBeGreaterThan(3000);
    const t0 = performance.now();
    const res = classifyImport(DSX.normalized, DSX.existing, { externalSource: "drapp" });
    const ms = performance.now() - t0;
    expect(res.units.length).toBeGreaterThan(5000);
    expect(ms).toBeLessThan(1000);
  });

  it("[IMP-CLS7] unificado: suma teléfonos, emails y coberturas; nombre más completo; nacimiento de cualquier fila; > 5 extras y 2.ª cobertura avisan", () => {
    const rows = [
      row(2, { firstName: "Ana", lastName: "Gómez", documentId: "30.111.222", phones: "+54 9 11 2345 6789", coverage: "OSDE - 210 #123" }),
      row(5, {
        firstName: "ANA",
        lastName: "LÓPEZ GÓMEZ",
        documentId: "30111222",
        birthDate: "1980-04-02",
        phones: "11 3333 0001; 11 3333 0002",
        emails: "ana@example.com",
        coverage: "Swiss Medical",
      }),
      row(9, {
        firstName: "ana",
        lastName: "gomez",
        documentId: "30111222",
        phones: "11 3333 0003, 11 3333 0004 / 11 3333 0005, 11 3333 0006",
        emails: "ANA@example.com; ana2@example.com",
        externalId: "x9",
      }),
    ];
    const res = classify(rows);
    expect(res.units).toHaveLength(1);
    const u = res.units[0];
    expect(u.kind).toBe("MERGED");
    expect(u.rowNumbers).toEqual([2, 5, 9]);
    expect(u.leadRowNumber).toBe(2);
    expect(u.unitKey).toBe("u2");
    const d = u.data as NormalizedRow;
    expect(d.rowNumber).toBe(2);
    expect([d.firstName, d.lastName]).toEqual(["Ana", "López Gómez"]);
    expect(d.documentId).toBe("30111222");
    expect(d.dateOfBirth).toBe("1980-04-02");
    // 7 teléfonos distintos → principal + 5 extras; el 7.º se descarta con aviso.
    expect(d.phones.map((p) => p.value)).toEqual([
      "+5491123456789",
      "+5491133330001",
      "+5491133330002",
      "+5491133330003",
      "+5491133330004",
      "+5491133330005",
    ]);
    expect(d.emails).toEqual(["ana@example.com", "ana2@example.com"]);
    expect(d.coverages.map((c) => c.insurerName)).toEqual(["OSDE", "Swiss Medical"]);
    expect(u.warnings).toEqual(expect.arrayContaining(["CONTACTS_OVERFLOW", "COVERAGE_EXTRA"]));
    expect(u.conflict).toBeNull();
    expect(u.matchPatientId).toBeNull();
    expect(u.suggested).toBeNull();
    expect(u.missingDni).toBe(false);
  });

  it("[IMP-CLS8] mismo DNI en el archivo: nombre incompatible → DNI_NAME_FILE, nacimiento distinto → DOB_FILE; sugerencia = el mayor subconjunto compatible KEEP, el resto NO_DNI", () => {
    const res = run(DS);
    const byRow = unitOfRow(res);
    for (const g of DS.groups) {
      const u = byRow.get(g.rowNumbers[0]) as ClassifiedUnit;
      expect(u.rowNumbers).toEqual(g.rowNumbers);
      if (g.oddRowNumber === null) {
        expect(u.kind).toBe("MERGED");
        continue;
      }
      expect(u.kind).toBe("CONFLICT");
      expect(u.conflict).toBe(g.nameClass === "identical" || g.nameClass === "contains" ? "DOB_FILE" : "DNI_NAME_FILE");
      const expected = Object.fromEntries(g.rowNumbers.map((r) => [r, r === g.oddRowNumber ? "NO_DNI" : "KEEP"]));
      expect(u.suggested).toEqual(expected);
    }
    // Caso chico: 4 filas, 2 nombres compatibles + 2 distintas entre sí → KEEP las 2 compatibles.
    const small = classify([
      row(2, { firstName: "Juan", lastName: "Pérez", documentId: "20333444" }),
      row(3, { firstName: "Raúl", lastName: "Sosa", documentId: "20333444" }),
      row(4, { firstName: "Juan Carlos", lastName: "Pérez", documentId: "20.333.444" }),
      row(5, { firstName: "Pedro", lastName: "Vera", documentId: "20333444" }),
    ]);
    expect(small.units).toHaveLength(1);
    expect(small.units[0].suggested).toEqual({ 2: "KEEP", 3: "NO_DNI", 4: "KEEP", 5: "NO_DNI" });
    // «Juan» vs «Juan Pérez»: contenido pero con 1 palabra en el menor → NO compatible (C-IMP4).
    expect(namesCompatible(["juan"], ["juan", "perez"])).toBe(false);
    expect(namesCompatible(["juan", "perez"], ["juan", "carlos", "perez"])).toBe(true);
    expect(namesCompatible(["perez", "juan"], ["juan", "perez"])).toBe(true);
  });

  it("[IMP-CLS9] contra la base: mismo DNI y nombre → FILL solo de vacíos (lista de campos, nunca el nombre) o SAME si no hay nada que completar", () => {
    const res = run(DSX);
    const byRow = unitOfRow(res);
    const sc = DSX.scenario!;
    for (const r of sc.fill) {
      const u = byRow.get(r)!;
      expect(u.kind).toBe("FILL");
      expect(u.matchPatientId).toMatch(/^cexist/);
      expect(u.fillFields).toContain("phone");
      expect(u.fillFields).not.toContain("firstName");
    }
    for (const r of sc.same) expect(byRow.get(r)!.kind).toBe("SAME");
    for (const r of sc.noDniFill) {
      expect(byRow.get(r)!.kind).toBe("FILL");
      expect(byRow.get(r)!.fillFields).toContain("email");
    }
    // A mano: cada campo vacío se completa; un teléfono distinto va a «Otros»; Particular → «Obra social».
    const p = existing({
      id: "cdb1",
      documentId: "27.555.666",
      phone: "+5491100000001",
      email: "viejo@example.com",
      sex: "FEMALE",
      coverage: { insurerName: "Particular", isParticular: true, planName: null, memberId: null },
    });
    const one = classify(
      [
        row(2, {
          firstName: "ana",
          lastName: "lopez gomez",
          documentId: "27555666",
          birthDate: "02/03/1971",
          sex: "male",
          phones: "+54 9 11 0000-0001, +54 9 11 0000-0002",
          emails: "viejo@example.com",
          coverage: "OSDE - 310 #99",
          externalId: "abc",
        }),
      ],
      [p],
    ).units[0];
    expect(one.kind).toBe("FILL");
    expect(one.matchPatientId).toBe("cdb1");
    expect(one.fillFields).toEqual(["dateOfBirth", "otherPhones", "coverage", "externalId"]);
    // IMP-COMMIT-2 (INT-W3): una Particular con datos propios (copago, vigencia…) NO se reemplaza, igual que el tramo.
    const busy = classify(
      [row(2, { firstName: "ana", lastName: "lopez gomez", documentId: "27555666", coverage: "OSDE - 310 #99" })],
      [{ ...p, coverage: { ...p.coverage!, empty: false } }],
    ).units[0];
    expect(busy.fillFields).not.toContain("coverage");
    const withPlan = classify(
      [row(2, { firstName: "ana", lastName: "lopez gomez", documentId: "27555666", coverage: "OSDE - 310 #99" })],
      [{ ...p, coverage: { ...p.coverage!, planName: "Tarifa social" } }],
    ).units[0];
    expect(withPlan.fillFields).not.toContain("coverage");
    // Misma OS: completa afiliado y plan si faltan; nunca pisa el sexo ni el email cargados.
    const q = existing({
      id: "cdb2",
      documentId: "27555666",
      dateOfBirth: "1971-03-02",
      sex: "FEMALE",
      phone: "+5491100000001",
      otherPhones: ["+5491100000002"],
      email: "viejo@example.com",
      externalSource: "drapp",
      externalId: "abc",
      coverage: { insurerName: "O.S.D.E.", isParticular: false, planName: null, memberId: null },
    });
    const two = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666", coverage: "OSDE - 310 #99", externalId: "abc" })],
      [q],
    ).units[0];
    expect(two.kind).toBe("FILL");
    expect(two.fillFields).toEqual(["memberId", "planName"]);
    const three = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666", coverage: "OSDE - 310 #99", externalId: "abc" })],
      [{ ...q, coverage: { ...q.coverage!, planName: "310", memberId: "99" } }],
    ).units[0];
    expect(three.kind).toBe("SAME");
    expect(three.fillFields).toEqual([]);
    // «Otros» llenos (5): no se lista otherPhones.
    const full = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666", phones: "11 4444 0009", externalId: "abc" })],
      [{ ...q, otherPhones: ["1", "2", "3", "4", "5"].map((n) => `+54911000000${n}0`) }],
    ).units[0];
    expect(full.fillFields).not.toContain("otherPhones");
  });

  it("[IMP-CLS10] mismo DNI (normalizado) y otro nombre → conflicto DNI_NAME_DB con «Crear sin DNI» sugerido; nombre contenido (≥ 2 palabras) → FILL", () => {
    const res = run(DSX);
    const byRow = unitOfRow(res);
    for (const r of DSX.scenario!.nameDb) {
      const u = byRow.get(r)!;
      expect(u.kind).toBe("CONFLICT");
      expect(u.conflict).toBe("DNI_NAME_DB");
      expect(u.matchPatientId).toMatch(/^cexist/);
      expect(Object.values(u.suggested ?? {})).toEqual(["NO_DNI"]);
    }
    const db = [existing({ id: "cdb3", firstName: "María", lastName: "Gómez", documentId: "30-123-456" })];
    const other = classify([row(2, { firstName: "Raúl", lastName: "Gómez", documentId: "30123456" })], db).units[0];
    expect(other.kind).toBe("CONFLICT");
    expect(other.conflict).toBe("DNI_NAME_DB");
    expect(other.matchPatientId).toBe("cdb3");
    const contained = classify([row(2, { firstName: "MARIA LAURA", lastName: "GOMEZ", documentId: "30123456", phones: "11 2222 3333" })], db).units[0];
    expect(contained.kind).toBe("FILL");
    expect(contained.matchPatientId).toBe("cdb3");
  });

  it("[IMP-CLS11] archivados: nunca se crea un duplicado; «Import deshecho» por externalId o DNI → REACTIVATE; archivado a mano → conflicto ARCHIVED con «Reactivar» sugerido", () => {
    const res = run(DSX);
    const byRow = unitOfRow(res);
    for (const r of DSX.scenario!.reactivate) expect(byRow.get(r)!.kind).toBe("REACTIVATE");
    for (const r of DSX.scenario!.archivedManual) {
      const u = byRow.get(r)!;
      expect(u.kind).toBe("CONFLICT");
      expect(u.conflict).toBe("ARCHIVED");
      expect(Object.values(u.suggested ?? {})).toEqual(["REACTIVATE"]);
    }
    const AT = new Date("2026-10-01T15:00:00Z");
    const undone = existing({
      id: "cund",
      documentId: "40111222",
      archivedAt: AT,
      archivedReason: "import_undo",
      externalSource: "drapp",
      externalId: "ext-1",
    });
    // Por externalId aunque el DNI del archivo nuevo venga corregido.
    const byExt = classify([row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "40111223", externalId: "ext-1" })], [undone]).units[0];
    expect(byExt.kind).toBe("REACTIVATE");
    expect(byExt.matchPatientId).toBe("cund");
    // Por DNI (sin externalId).
    const byDni = classify([row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "40.111.222" })], [undone]).units[0];
    expect(byDni.kind).toBe("REACTIVATE");
    // Un archivado a mano y uno activo con el mismo DNI normalizado: manda el activo.
    const manual = existing({ id: "cman", documentId: "40111222", archivedAt: AT });
    const active = existing({ id: "cact", documentId: "40 111 222", phone: "+5491100000009" });
    const both = classify([row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "40111222" })], [manual, active]).units[0];
    expect(both.matchPatientId).toBe("cact");
    expect(["FILL", "SAME"]).toContain(both.kind);
    // externalId de una ficha ACTIVA: es la misma (reimportar sin deshacer), nunca NEW.
    const again = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", externalId: "ext-9" })],
      [existing({ id: "cext", externalSource: "drapp", externalId: "ext-9" })],
    ).units[0];
    expect(again.kind).toBe("SAME");
    expect(again.matchPatientId).toBe("cext");
    // Ningún REACTIVATE ni conflicto ARCHIVED en el archivo sin base; ningún NEW con DNI de un archivado.
    const archivedDni = new Set(
      DSX.existing.filter((e) => e.archivedAt && e.documentId).map((e) => e.documentId!.replace(/[^0-9A-Za-z]/g, "").toUpperCase()),
    );
    for (const u of res.units) if (u.kind === "NEW" && u.data?.documentId) expect(archivedDni.has(u.data.documentId)).toBe(false);
  });

  it("[IMP-CLS12] sin DNI: misma clave de nombre + teléfono → unificado (también con una fila con DNI); compatible + email, nombre igual sin datos o nacimientos distintos → NODNI_DOUBT; familias con el mismo teléfono y otro nombre → pacientes separados", () => {
    const res = run(DS);
    const byRow = unitOfRow(res);
    const p = DS.planted;
    for (const [a, b] of p.sameNamePhone) {
      expect(byRow.get(a)).toBe(byRow.get(b));
      expect(byRow.get(a)!.kind).toBe("MERGED");
      expect(byRow.get(a)!.missingDni).toBe(true);
    }
    for (const [dni, nodni] of p.intoDni) {
      const u = byRow.get(dni)!;
      expect(byRow.get(nodni)).toBe(u);
      expect(u.kind).toBe("MERGED");
      expect(u.missingDni).toBe(false);
    }
    for (const pairs of [p.compatibleEmail, p.sameNameBare, p.sameNameDobClash])
      for (const [a, b] of pairs) {
        expect(byRow.get(a)!.kind).toBe("NEW");
        const d = byRow.get(b)!;
        expect(d.kind).toBe("CONFLICT");
        expect(d.conflict).toBe("NODNI_DOUBT");
        expect(d.relatedUnitKey).toBe(byRow.get(a)!.unitKey);
        expect(d.suggested).toEqual({ [b]: "CREATE" });
      }
    // Familias: filas de personas distintas que comparten teléfono nunca quedan en la misma unidad.
    const byPhone = new Map<string, SynthRow[]>();
    for (const r of DS.rows)
      for (const ph of r.normalized.phones) {
        if (!byPhone.has(ph.key)) byPhone.set(ph.key, []);
        byPhone.get(ph.key)!.push(r);
      }
    let checked = 0;
    for (const rs of byPhone.values()) {
      if (new Set(rs.map((r) => r.personId)).size < 2) continue;
      for (let i = 0; i < rs.length; i++)
        for (let j = i + 1; j < rs.length; j++)
          if (rs[i].personId !== rs[j].personId) {
            expect(byRow.get(rs[i].rowNumber)).not.toBe(byRow.get(rs[j].rowNumber));
            checked += 1;
          }
    }
    expect(checked).toBeGreaterThan(500);
    // Contra la base, sin DNI: nombre compatible + mismo teléfono → duda con el paciente de la base.
    const db = [existing({ id: "cdb4", firstName: "Ana", lastName: "Gómez", phone: "+5491155550000" })];
    const doubt = classify([row(2, { firstName: "Ana", lastName: "López Gómez", phones: "11 5555 0000" })], db).units[0];
    expect(doubt.kind).toBe("CONFLICT");
    expect(doubt.conflict).toBe("NODNI_DOUBT");
    expect(doubt.matchPatientId).toBe("cdb4");
    // Mismo nombre + mismo email → FILL contra la base, aunque falte el DNI.
    const strong = classify(
      [row(2, { firstName: "Ana", lastName: "Gómez", emails: "ANA.G@example.com", phones: "11 5555 0001" })],
      [existing({ id: "cdb5", firstName: "Ana", lastName: "Gómez", email: "ana.g@example.com" })],
    ).units[0];
    expect(strong.kind).toBe("FILL");
    expect(strong.fillFields).toEqual(["phone"]);
    expect(strong.missingDni).toBe(true);
  });

  it("[IMP-CLS13] sin nombre → ERROR; plannedPatientId inyectable, uno por fila, el de la unidad = el de la fila líder; unitKey sin PHI; mismo input → mismo resultado", () => {
    const res = run(DS);
    const byRow = unitOfRow(res);
    for (const r of DS.planted.noName) {
      const u = byRow.get(r)!;
      expect(u.kind).toBe("ERROR");
      expect(u.rowNumbers).toEqual([r]);
      expect(u.warnings).toContain("NAME_MISSING");
    }
    const planned = res.units.flatMap((u) => Object.values(u.plannedPatientIds));
    expect(planned).toHaveLength(SYNTH_STATS.rows);
    expect(new Set(planned).size).toBe(SYNTH_STATS.rows);
    for (const u of res.units) {
      expect(u.plannedPatientId).toBe(u.plannedPatientIds[u.leadRowNumber]);
      expect(u.leadRowNumber).toBe(Math.min(...u.rowNumbers));
      expect(u.unitKey).toBe(`u${u.leadRowNumber}`);
    }
    // Ids en orden de fila con un generador inyectado: reproducible (reanudar el staging no cambia los ids).
    expect(byRow.get(2)!.plannedPatientIds[2]).toBe("cplan000001");
    expect(JSON.stringify(run(DS).units)).toBe(JSON.stringify(res.units));
    // Sin generador inyectado: ids con forma de cuid (el link del reporte solo acepta ids opacos).
    const def = classifyImport(DS.normalized.slice(0, 50), [], { externalSource: "drapp" });
    for (const u of def.units) expect(u.plannedPatientId).toMatch(/^c[a-z0-9]{24}$/);
    // Filas de staging: una por fila del archivo, `data` unificado solo en la líder.
    const staging = stagingRowsFor(res.units);
    expect(staging).toHaveLength(SYNTH_STATS.rows);
    const merged = res.units.find((u) => u.kind === "MERGED")!;
    const sr = staging.filter((s) => s.unitKey === merged.unitKey);
    expect(sr.map((s) => s.rowNumber)).toEqual(merged.rowNumbers);
    expect(sr[0].unitData).toEqual(merged.data);
    for (const s of sr.slice(1)) expect(s.unitData).toBeNull();
    for (const s of sr) {
      expect(s.kind).toBe("MERGED");
      expect(s.plannedPatientId).toBe(merged.plannedPatientIds[s.rowNumber]);
    }
  });

  it("[IMP-CLS14] obras sociales: se agrupan por matchKey y se sugiere Vincular (del consultorio), Crear vinculada (catálogo global por nombre o alias), Dejar como texto o sin cobertura (Particular / sin OS)", () => {
    const cov = DS.rows.flatMap((r) => r.normalized.coverages);
    const groups = groupImportCoverages(cov, {
      insurers: [
        { id: "ins-osde", name: "OSDE", active: true, isParticular: false, payerId: null },
        { id: "ins-part", name: "Particular", active: true, isParticular: true, payerId: null },
        { id: "ins-swiss", name: "Swiss Medical Group", active: true, isParticular: false, payerId: "pay-swiss" },
      ],
      payers: [
        { id: "pay-swiss", name: "Swiss Medical", matchKey: matchKey("Swiss Medical"), aliases: ["SMG"], archivedAt: null },
        { id: "pay-ioma", name: "Instituto de Obra Médico Asistencial", matchKey: matchKey("Instituto de Obra Médico Asistencial"), aliases: ["IOMA"], archivedAt: null },
        { id: "pay-old", name: "Galeno", matchKey: matchKey("Galeno"), aliases: [], archivedAt: new Date("2026-01-01") },
      ],
    });
    // Todas las coberturas quedan en algún grupo; las 204 escrituras colapsan por matchKey.
    expect(groups.reduce((a, g) => a + g.count, 0)).toBe(cov.length);
    expect(groups.length).toBeLessThan(SYNTH_STATS.coverageSpellings);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    const g = (name: string) => groups.find((x) => x.key === matchKey(name))!;
    const osde = g("OSDE");
    expect(osde.spellings.map((s) => s.name).sort()).toEqual(["O.S.D.E.", "OSDE", "OSDE S.A.", "Osde", "osde"].sort());
    expect(osde.suggestion).toEqual({ action: "LINK", insurerId: "ins-osde" });
    // Swiss: el del consultorio está vinculado al Payer global con esa matchKey → Vincular a ese.
    expect(g("Swiss Medical").suggestion).toEqual({ action: "LINK", insurerId: "ins-swiss" });
    // IOMA: por alias del catálogo global → «Crear en tu catálogo vinculada a X».
    expect(g("IOMA").suggestion).toEqual({ action: "CREATE", payerId: "pay-ioma" });
    // Galeno: el Payer está archivado → texto.
    expect(g("Galeno").suggestion).toEqual({ action: "TEXT" });
    expect(g("Mutual Sintética 001").suggestion).toEqual({ action: "TEXT" });
    expect(g("Particular").suggestion).toEqual({ action: "NONE" });
    expect(g("Sin obra social").suggestion).toEqual({ action: "NONE" });
    expect(g("Sin OS").suggestion).toEqual({ action: "NONE" });
    expect(isNoCoverageName("  sin O.S. ")).toBe(true);
    expect(isNoCoverageName("OSDE")).toBe(false);
    // Etiqueta = la escritura más frecuente; orden por cantidad.
    for (let i = 1; i < groups.length; i++) expect(groups[i - 1].count).toBeGreaterThanOrEqual(groups[i].count);
    expect(osde.spellings.map((s) => s.name)).toContain(osde.label);
  });
});

// ─── CF6d · QF-STG: «Ya importado» (C-QF-IMP1) ──────────────────────────────────────────────────────────────────────
//
// C-QF-IMP1 (literal): «Una unidad FILL o SAME cuyo paciente tiene una fila `APPLIED` en un lote `COMMITTED` distinto de
// este: aviso `PREV_IMPORTED` en la líder, `data.prevImport = { batchId, committedAtIso }` (el más reciente) y `DISCARD`
// precargado en todas sus filas con `decidedById`/`decidedAt` NULL («lo propuso el sistema»). Nunca REACTIVATE (el lote
// de un «Import deshecho» está UNDONE), CONFLICT, NEW ni MERGED. […] No suma a `counts.withWarnings`. Se recalcula en
// cada re-mapeo.» La foto (`prevImport` del snapshot) la arma la LATERAL de la subida; acá se prueba la parte pura.

describe("CF6D-STG · «Ya importado» en la clasificación (C-QF-IMP1)", () => {
  const PREV = { batchId: "impprev-1", committedAtIso: "2026-11-10T13:00:00.000Z" };
  const PREV_ROW = "PREV_IMPORTED";
  const stagingOf = (res: ClassifyResult, unitKey: string) => stagingRowsFor(res.units).filter((s) => s.unitKey === unitKey);

  it("[CF6D-STG1] FILL y SAME (también un unificado que matchea) → PREV_IMPORTED en la líder, prevImport y «No importar» precargado en todas sus filas; no suma a withWarnings; REACTIVATE, conflictos, NEW y MERGED nunca", () => {
    // FILL de dos filas (mismo DNI y nombre en el archivo → unificado → contra la base FILL).
    const p = existing({ id: "cprev1", documentId: "27555666", prevImport: PREV });
    const fill = classify(
      [
        row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666", phones: "11 2222 3333" }),
        row(3, { firstName: "Ana", lastName: "López Gómez", documentId: "27.555.666", emails: "ana@example.com" }),
      ],
      [p],
    );
    const fu = fill.units[0];
    expect(fu.kind).toBe("FILL");
    expect(fu.rowNumbers).toEqual([2, 3]);
    expect(fu.prevImport).toEqual(PREV);
    expect(fu.warnings).toEqual([PREV_ROW]);
    expect(fill.counts.withWarnings).toBe(0);
    const fs = stagingOf(fill, fu.unitKey);
    expect(fs.map((s) => s.decision)).toEqual(["DISCARD", "DISCARD"]);
    expect(fs.map((s) => s.prevImport)).toEqual([PREV, null]);
    expect(fs[0].warnings).toContain(PREV_ROW);
    expect(fs[1].warnings).not.toContain(PREV_ROW);
    // No es una sugerencia («Aceptar sugerencias» solo mira conflictos): es la decisión precargada.
    expect(fs.map((s) => s.suggestedDecision)).toEqual([null, null]);

    // SAME (nada para completar) por externalId.
    const same = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", externalId: "ext-9" })],
      [existing({ id: "cprev2", externalSource: "drapp", externalId: "ext-9", prevImport: PREV })],
    );
    expect(same.units[0].kind).toBe("SAME");
    expect(same.units[0].prevImport).toEqual(PREV);
    expect(stagingOf(same, "u2").map((s) => [s.decision, s.prevImport, s.warnings])).toEqual([["DISCARD", PREV, [PREV_ROW]]]);

    // Con otro aviso además: SÍ suma a withWarnings (el que se lista es el otro).
    const twoCov = classify(
      [
        row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666", coverage: "OSDE" }),
        row(3, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666", coverage: "Galeno" }),
      ],
      [p],
    );
    expect(twoCov.units[0].warnings).toEqual(expect.arrayContaining([PREV_ROW, "COVERAGE_EXTRA"]));
    expect(twoCov.counts.withWarnings).toBe(1);

    // Control: la misma ficha SIN lote anterior → sin aviso y sin decidir.
    const plain = classify([row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666" })], [existing({ id: "cprev3", documentId: "27555666" })]);
    expect(plain.units[0].kind).toBe("SAME");
    expect(plain.units[0].prevImport).toBeNull();
    expect(plain.units[0].warnings).not.toContain(PREV_ROW);
    expect(stagingOf(plain, "u2").map((s) => [s.decision, s.prevImport])).toEqual([[null, null]]);

    const AT = new Date("2026-11-11T15:00:00Z");
    const never = (res: ClassifyResult) => {
      for (const u of res.units) {
        expect(u.prevImport, u.unitKey).toBeNull();
        expect(u.warnings, u.unitKey).not.toContain(PREV_ROW);
      }
      for (const s of stagingRowsFor(res.units)) {
        expect(s.decision, `fila ${s.rowNumber}`).toBeNull();
        expect(s.prevImport).toBeNull();
      }
    };
    // REACTIVATE: «Import deshecho» (su lote quedó UNDONE). Aunque la foto trajera un lote, no se marca.
    const reac = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "40111222" })],
      [existing({ id: "cund", documentId: "40111222", archivedAt: AT, archivedReason: "import_undo", prevImport: PREV })],
    );
    expect(reac.units[0].kind).toBe("REACTIVATE");
    never(reac);
    // CONFLICT ARCHIVED (archivado a mano): la decisión es del consultorio.
    const arch = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "40111222" })],
      [existing({ id: "cman", documentId: "40111222", archivedAt: AT, prevImport: PREV })],
    );
    expect([arch.units[0].kind, arch.units[0].conflict]).toEqual(["CONFLICT", "ARCHIVED"]);
    never(arch);
    // CONFLICT DNI_NAME_DB (mismo DNI, otro nombre).
    const other = classify(
      [row(2, { firstName: "Raúl", lastName: "Gómez", documentId: "30123456" })],
      [existing({ id: "cdb3", firstName: "María", lastName: "Gómez", documentId: "30123456", prevImport: PREV })],
    );
    expect([other.units[0].kind, other.units[0].conflict]).toEqual(["CONFLICT", "DNI_NAME_DB"]);
    never(other);
    // CONFLICT NODNI_DOUBT (sin DNI, nombre igual sin más datos).
    const doubt = classify(
      [row(2, { firstName: "Ana", lastName: "López Gómez" })],
      [existing({ id: "cdoubt", prevImport: PREV })],
    );
    expect([doubt.units[0].kind, doubt.units[0].conflict]).toEqual(["CONFLICT", "NODNI_DOUBT"]);
    never(doubt);
    // CONFLICT del archivo (DNI_NAME_FILE) con una ficha «ya importada» de ese DNI en la base.
    const file = classify(
      [
        row(2, { firstName: "Ana", lastName: "López Gómez", documentId: "27555666" }),
        row(3, { firstName: "Pedro", lastName: "Ruiz", documentId: "27555666" }),
      ],
      [p],
    );
    expect([file.units[0].kind, file.units[0].conflict]).toEqual(["CONFLICT", "DNI_NAME_FILE"]);
    never(file);
    // NEW y MERGED: la ficha «ya importada» es OTRA persona (otro DNI).
    const fresh = classify(
      [
        row(2, { firstName: "Bruno", lastName: "Paz", documentId: "31111222" }),
        row(3, { firstName: "Caro", lastName: "Sosa", documentId: "32222333" }),
        row(4, { firstName: "Caro", lastName: "Sosa", documentId: "32.222.333" }),
      ],
      [p],
    );
    expect(fresh.units.map((u) => u.kind)).toEqual(["NEW", "MERGED"]);
    never(fresh);
  });
});

/**
 * BC2 · HC por registro (M32, ADR-046) · K-SCOPE (W1). Ratchet de LECTURAS CLÍNICAS (bc-design-hcr §F «Anti-false-green»).
 *
 * C-HCR3: toda lectura clínica pasa por `lib/clinical-visibility-*` (el resolver único). Este test cuenta los archivos de
 * `lib/**` y `app/**` que LEEN contenido clínico y NO importan el resolver (`-logic` o `-internal`; los tipos solos no
 * aplican nada), salvo la allowlist con motivo. El número solo BAJA:
 *   - subió (o apareció un archivo que no está en el baseline) → falla: una lectura clínica nueva sin el resolver;
 *   - bajó → pasa e imprime el conteo para regrabar el baseline. Lo regraba el INTEGRADOR de cada ola (no cada sesión: en
 *     paralelo se pisarían el JSON). K-SCOPE lo escribió en W1; los R-* de W2 lo bajan; el integrador de W2 lo deja en 0.
 *
 * Qué es «lee contenido clínico» (dos fuentes, a propósito):
 *   1. el ESCÁNER (sobre el código sin comentarios): `.<modelo clínico>.(find*|count|aggregate|groupBy)`,
 *      `FROM|JOIN "<tabla clínica>"`, `diagnosisTitle|diagnosisNote`, `rpe|paInPre|paInPost` y `patient: true` (trae
 *      Patient.notes/diagnosis*). Atrapa lecturas NUEVAS en archivos nuevos;
 *   2. las 59 lecturas relevadas en §0.1 (R1-R44, I1-I10, P1-P5): `notes`/`title`/`description` de Booking, Session,
 *      TreatmentProgram o Patient no se pueden distinguir estáticamente de los de Insurer o PlanTemplate, así que los
 *      archivos de §0.1 cuentan SIEMPRE (aunque el escáner no los vea) hasta que importen el resolver.
 * Las rutas/páginas que solo delegan en un `-internal` de la lista (`DELEGATES`) no cuentan: las cubre su `-internal`.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import baseline from "./hcr-clinical-read-ratchet.baseline.json";

const ROOT = process.cwd();

/** §0.1 (relevado el 13-nov sobre `1594162`; re-verificado en W1 sobre `192146c`). R = devuelve contenido; I = integridad; P = portal. */
type Read = { id: string; kind: "R" | "I" | "P"; files: readonly string[]; owner: string };
export const HCR_CLINICAL_READS: readonly Read[] = [
  { id: "R1", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-read.ts", "lib/clinical-notes-timeline-internal.ts"] },
  { id: "R2", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-timeline-internal.ts"] },
  { id: "R3", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-read.ts"] },
  { id: "R4", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-read.ts", "lib/clinical-notes-timeline-internal.ts"] },
  { id: "R5", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-read.ts", "lib/clinical-notes-timeline-internal.ts"] },
  { id: "R6", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-read.ts", "lib/patient-profile-loader.ts"] },
  { id: "R7", kind: "R", owner: "R-HC", files: ["lib/clinical-notes.ts"] },
  { id: "R8", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-print-internal.ts", "app/(app)/pacientes/[id]/imprimir/page.tsx"] },
  { id: "R9", kind: "R", owner: "R-HC", files: ["lib/clinical-notes-print-internal.ts"] },
  { id: "R10", kind: "R", owner: "R-EXP", files: ["lib/hc-export-internal.ts", "app/api/pacientes/[id]/fichas/[noteId]/[format]/route.ts"] },
  { id: "R11", kind: "R", owner: "R-EXP", files: ["lib/hc-export-internal.ts", "app/api/pacientes/[id]/historia-clinica/[format]/route.ts"] },
  { id: "R12", kind: "R", owner: "R-EXP", files: ["lib/patient-documents-internal.ts"] },
  { id: "R13", kind: "R", owner: "R-EXP", files: ["lib/patient-documents.ts"] },
  { id: "R14", kind: "R", owner: "R-EXP", files: ["lib/patient-documents-delivery-internal.ts"] },
  { id: "R15", kind: "R", owner: "R-EXP", files: ["lib/whatsapp/document-internal.ts"] },
  { id: "R16", kind: "R", owner: "R-EXP", files: ["lib/tenant-export-internal.ts", "lib/tenant-export-logic.ts"] },
  { id: "R17", kind: "R", owner: "R-FILE", files: ["lib/files.ts"] },
  { id: "R18", kind: "R", owner: "R-FILE", files: ["lib/files.ts"] },
  { id: "R19", kind: "R", owner: "R-FILE", files: ["lib/files.ts"] },
  { id: "R20", kind: "R", owner: "R-FILE", files: ["lib/files.ts"] },
  { id: "R21", kind: "R", owner: "R-PAT", files: ["lib/patients.ts"] },
  { id: "R22", kind: "R", owner: "R-PAT", files: ["lib/patients-profile-internal.ts", "lib/patients.ts", "lib/patient-profile-loader.ts"] },
  { id: "R23", kind: "R", owner: "R-PAT", files: ["lib/patients.ts"] },
  { id: "R24", kind: "R", owner: "R-PAT", files: ["lib/patients.ts"] },
  { id: "R25", kind: "R", owner: "R-AG", files: ["lib/bookings-core.ts", "lib/bookings.ts"] },
  { id: "R26", kind: "R", owner: "R-AG", files: ["lib/bookings.ts"] },
  { id: "R27", kind: "R", owner: "R-AG", files: ["lib/bookings.ts"] },
  { id: "R28", kind: "R", owner: "R-AG", files: ["lib/bookings.ts"] },
  { id: "R29", kind: "R", owner: "R-AG", files: ["lib/bookings.ts", "lib/bookings-core.ts"] },
  { id: "R30", kind: "R", owner: "R-AG", files: ["lib/bookings-export-internal.ts", "app/api/agenda/export/route.ts"] },
  { id: "R31", kind: "R", owner: "R-PAT", files: ["lib/patients-profile-internal.ts"] },
  { id: "R32", kind: "R", owner: "R-PLAN", files: ["lib/plans-read-internal.ts", "lib/plans-read.ts"] },
  { id: "R33", kind: "R", owner: "R-PLAN", files: ["lib/plans-read.ts", "lib/plans-read-internal.ts"] },
  { id: "R34", kind: "R", owner: "R-PLAN", files: ["lib/agenda-plan-projection-internal.ts"] },
  { id: "R35", kind: "R", owner: "R-PAT", files: ["lib/patient-profile-loader.ts"] },
  { id: "R36", kind: "R", owner: "R-SES", files: ["lib/sessions.ts"] },
  { id: "R37", kind: "R", owner: "R-SES", files: ["lib/sessions.ts"] },
  { id: "R38", kind: "R", owner: "R-SES", files: ["lib/sessions.ts", "lib/sessions-internal.ts"] },
  { id: "R39", kind: "R", owner: "R-DASH", files: ["lib/dashboard.ts"] },
  { id: "R40", kind: "R", owner: "R-DASH", files: ["lib/patients-list-internal.ts"] },
  { id: "R41", kind: "R", owner: "R-PAT", files: ["lib/patient-exercise-shares.ts"] },
  { id: "R42", kind: "R", owner: "R-PAT", files: ["lib/diagnosis.ts"] },
  { id: "R43", kind: "R", owner: "R-HC", files: ["lib/diagnoses.ts"] },
  { id: "R44", kind: "R", owner: "K-VIS + R-PAT", files: ["lib/visibility.ts", "lib/patients.ts"] },
  { id: "I1", kind: "I", owner: "R-AG", files: ["lib/bookings.ts"] },
  { id: "I2", kind: "I", owner: "R-AG", files: ["lib/bookings-core.ts"] },
  { id: "I3", kind: "I", owner: "R-SES", files: ["lib/sessions.ts"] },
  { id: "I4", kind: "I", owner: "R-SES", files: ["lib/sessions-internal.ts"] },
  { id: "I5", kind: "I", owner: "R-HC", files: ["lib/clinical-notes-timeline-internal.ts"] },
  { id: "I6", kind: "I", owner: "—", files: ["lib/patient-claim-footprint-internal.ts"] },
  { id: "I7", kind: "I", owner: "—", files: ["lib/patient-import-undo-internal.ts"] },
  { id: "I8", kind: "I", owner: "—", files: ["lib/exercises-admin.ts"] },
  { id: "I9", kind: "I", owner: "R-FILE", files: ["lib/files.ts"] },
  { id: "I10", kind: "I", owner: "R-PAT", files: ["lib/patient-exercise-shares-internal.ts"] },
  { id: "P1", kind: "P", owner: "—", files: ["lib/portal-documents-internal.ts"] },
  { id: "P2", kind: "P", owner: "—", files: ["lib/patient-push-events-internal.ts"] },
  { id: "P3", kind: "P", owner: "—", files: ["lib/portal-exercises-internal.ts"] },
  { id: "P4", kind: "P", owner: "—", files: ["lib/portal-clinic-shell-internal.ts"] },
  { id: "P5", kind: "P", owner: "—", files: ["lib/public-exercise-link-internal.ts"] },
];

/** No cuentan nunca, con su motivo (§F: P1-P5 portal; R16 export completo; I1-I10 integridad; R43 propias; import). */
export const HCR_READ_ALLOWLIST: Readonly<Record<string, string>> = {
  "lib/clinical-visibility-internal.ts": "el resolver mismo (C-HCR3)",
  "lib/clinical-visibility-logic.ts": "el resolver mismo (C-HCR3)",
  "lib/clinical-visibility-types.ts": "el resolver mismo (C-HCR3)",
  // INT-W1 (handoff K-GRANT/K-SCOPE): leen SOLO autoría e ids (raíz/archivo/autor por paciente), nunca contenido;
  // no importan el resolver a propósito porque no proyectan HC.
  "lib/clinical-grants.ts": "K-GRANT: autoría (id, paciente, autor, voidedAt, amendsNoteId) para decidir quién comparte (C-HCR4/C-HCR5); nunca contenido",
  "lib/clinical-grants-internal.ts": "K-GRANT: pares (autor, paciente) para la custodia y sus conteos (C-HCR7) y el equipo del plan; nunca contenido",
  "lib/tenant-export-internal.ts": "R16: el export completo del consultorio incluye TODA la HC (C-HCR8, AUDIT §5.50)",
  "lib/tenant-export-logic.ts": "R16: el export completo del consultorio incluye TODA la HC (C-HCR8, AUDIT §5.50)",
  "lib/portal-documents-internal.ts": "P1: el portal no cambia (C-HCR10, §5.59): lee solo lo compartido con el paciente",
  "lib/patient-push-events-internal.ts": "P2: el portal no cambia (C-HCR10)",
  "lib/portal-exercises-internal.ts": "P3: el portal no cambia (C-HCR10, D-HCR-6)",
  "lib/portal-clinic-shell-internal.ts": "P4: el portal no cambia (C-HCR10)",
  "lib/public-exercise-link-internal.ts": "P5: el link público no cambia (C-HCR10)",
  "lib/patient-claim-footprint-internal.ts": "I6: integridad, cuenta todo (C-HCR4)",
  "lib/patient-import-undo-internal.ts": "I7: integridad del deshacer de Importar, cuenta todo (C-HCR4)",
  "lib/exercises-admin.ts": "I8: integridad (¿el ejercicio está en uso?), cuenta todo (C-HCR4)",
  "lib/patient-exercise-shares-internal.ts": "I10: integridad (C-HCR4); la lectura de R41 está en patient-exercise-shares.ts",
  "lib/diagnoses.ts": "R43: el picker lee solo las fichas PROPIAS (authorUserId = actor)",
  "lib/validation.ts": "no lee la base: zod de entrada (largos de notes/diagnosis*)",
  "lib/clinical-notes-types.ts": "no lee la base: tipos del DTO",
  // R-HC (W2): «usar como diagnóstico activo» ya no escribe Patient.diagnosisTitle (congelado en M32); hace un upsert
  // del resumen PROPIO del autor que firma. No lee HC ajena (el `diagnosisTitle` que matchea el escáner es el dato que
  // escribe); lo cubre `[HCR-R-HC4]` de tests/integration/hcr-r-hc.test.ts.
  "lib/clinical-notes-write-internal.ts": "R-HC: escribe el resumen PROPIO del autor (PatientClinicalSummary, C-HCR2); no lee HC",
  // R-PAT (W2): tipos puros del resumen por autor (el escáner ve los nombres de campo `diagnosisTitle/Note`).
  "lib/patient-clinical-summary-types.ts": "no lee la base: tipos del resumen por autor («Mi diagnóstico», R-PAT)",
  // R-PAT (W2), R42: el picker devuelve nombre, «HC-xxxx» y «con plan activo» (operativo, C-HCR6) de pacientes con
  // `full` de DATOS; el alta desde Diagnóstico escribe el caso PROPIO (`clinicalWriteError`) y devuelve solo ids. No
  // proyecta HC; lo cubre `[HCR-R-PAT9]` de tests/integration/hcr-r-pat.test.ts.
  "lib/diagnosis.ts": "R42 (R-PAT): no devuelve HC (picker con datos operativos; alta del caso PROPIO, solo ids)",
  // INT-W2 (handoffs R-PLAN, R-SES y R-AG → integrador W2). Cada uno con su caso [HCR-R*] (W1-REV-4).
  "lib/agenda-plan-projection-internal.ts": "R34: solo el título del plan, OPERATIVO para los profesionales (D-HCR-5, planTitleFor); no lee notas del plan ni de la sesión ([HCR-R-PLAN5])",
  "lib/sessions-internal.ts": "I4 + escrituras de la sesión (cierre, «Cargar evolución»): cuenta todo (C-HCR4) y estampa el autor clínico (C-HCR6); no proyecta HC: el gate y la proyección viven en lib/sessions.ts, que importa el resolver ([HCR-I3], [HCR-R38])",
  // INT-W1 de CF6c (la suite unit entera lo vio; los revisores corrían por patrón): el alcance de la supresión (C-SUP3)
  // pregunta por EXISTS si la ficha tiene HC para CONSERVARLA, en todos los consultorios y por el canal service (sin Actor:
  // el resolver no aplica). Las notas y el diagnóstico de la ficha se leen como booleano en SQL (LEGACY_TEXT); el resultado
  // son códigos y conteos, nunca contenido ([CF6-SCOPE*], `publicErasureScope`).
  "lib/patient-erasure-scope-internal.ts": "CF6c C-SUP3: integridad de la supresión, cuenta todo (EXISTS y booleanos por ficha, canal service); devuelve solo códigos y conteos, nunca HC",
  "lib/bookings-core.ts": "R25/R29 (R-AG, BC2): lo alcanza el portal (portal-documents-guard [FC-1e]) y no puede importar lib/clinical-*. Lee el resumen del PROFESIONAL DEL TURNO solo para copiarlo en SU turno (C-HCR9; nunca se proyecta al actor) y un EXISTS de CUSTODY espejo de VisibleSet.custodyOf ([HCR-R-AG5] lo cruza con el resolver). Las proyecciones de texto de turnos las hace lib/bookings.ts con el resolver ([HCR-D1], [HCR-D1b], [HCR-R-AG4], [HCR-R-AG6b])",
};
/** Prefijos allowlisteados (Importar no lee HC: `lib/patient-import-commit-internal.ts:16`). */
const ALLOW_PREFIXES: readonly string[] = ["lib/patient-import"];

/** Rutas y páginas que solo DELEGAN en un `-internal` de §0.1 (las cubre ese archivo). */
export const DELEGATES: Readonly<Record<string, string>> = {
  "app/(app)/pacientes/[id]/imprimir/page.tsx": "lib/clinical-notes-print-internal.ts",
  "app/api/pacientes/[id]/fichas/[noteId]/[format]/route.ts": "lib/hc-export-internal.ts",
  "app/api/pacientes/[id]/historia-clinica/[format]/route.ts": "lib/hc-export-internal.ts",
  "app/api/agenda/export/route.ts": "lib/bookings-export-internal.ts",
  // R44: decide el acceso a los DATOS (C-HCR1) con PatientShare → grants; no devuelve contenido clínico. Si todavía lee
  // PatientShare lo atrapa el escáner (`patientShare.find*`).
  "lib/visibility.ts": "lib/patients.ts",
};

// ─── Escáner ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const CLINICAL_MODELS = "clinicalNote|clinicalNoteRevision|patientFile|patientDocument|patientClinicalSummary|clinicalCase|sessionExercise|evaScore|patientExerciseShare|patientShare";
const CLINICAL_TABLES = "ClinicalNote|ClinicalNoteRevision|PatientFile|PatientDocument|PatientClinicalSummary|SessionExercise|EvaScore|ClinicalCase|PatientExerciseShare|PatientShare";
export const HCR_READ_PATTERNS: Readonly<Record<string, RegExp>> = {
  model: new RegExp(`\\.(${CLINICAL_MODELS})\\.(find\\w*|count|aggregate|groupBy)\\b`, "g"),
  sql: new RegExp(`\\b(FROM|JOIN)\\s+(public\\.)?"(${CLINICAL_TABLES})"`, "g"),
  diagnosis: /\b(diagnosisTitle|diagnosisNote)\b/g,
  sessionClinical: /\b(rpe|paInPre|paInPost)\b/g,
  wholePatient: /\bpatient\s*:\s*true\b/g,
};
const IMPORTS_RESOLVER = /from\s+["']@\/lib\/clinical-visibility-(logic|internal)["']/;

/** Saca los comentarios (bloque y de línea; respeta `://` de una URL y las comillas antes de `//`). */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

export function scanClinicalReads(src: string): Record<string, number> {
  const code = stripComments(src);
  const hits: Record<string, number> = {};
  for (const [k, re] of Object.entries(HCR_READ_PATTERNS)) {
    const n = code.match(re)?.length ?? 0;
    if (n > 0) hits[k] = n;
  }
  return hits;
}

const allowed = (rel: string) => rel in HCR_READ_ALLOWLIST || ALLOW_PREFIXES.some((p) => rel.startsWith(p));

/** Archivos de §0.1 que cuentan siempre (R, sin allowlist ni delegación). */
export function knownReaders(): Set<string> {
  const out = new Set<string>();
  for (const r of HCR_CLINICAL_READS) {
    if (r.kind !== "R") continue;
    for (const f of r.files) if (!allowed(f) && !(f in DELEGATES)) out.add(f);
  }
  return out;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${e}`;
    const st = statSync(path.join(ROOT, rel));
    if (st.isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(rel);
  }
  return out;
}

export type Offender = { rel: string; hits: Record<string, number>; known: boolean };

/** Archivos que leen HC sin el resolver y sin allowlist (el número del ratchet). */
export function clinicalReadOffenders(files: ReadonlyArray<{ rel: string; text: string }>, known = knownReaders()): Offender[] {
  const out: Offender[] = [];
  for (const f of files) {
    if (allowed(f.rel) || IMPORTS_RESOLVER.test(f.text)) continue;
    const hits = scanClinicalReads(f.text);
    const isKnown = known.has(f.rel);
    if (isKnown || Object.keys(hits).length > 0) out.push({ rel: f.rel, hits, known: isKnown });
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

const treeFiles = () => [...walk("lib"), ...walk("app")].map((rel) => ({ rel, text: readFileSync(path.join(ROOT, rel), "utf8") }));

// ─── Tests ───────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[HCR-RAT1] escáner: self-test", () => {
  it("atrapa modelos, SQL, diagnóstico, columnas clínicas de la sesión y el paciente entero; ignora comentarios", () => {
    expect(scanClinicalReads(`await tx.clinicalNote.findMany({ where })`)).toEqual({ model: 1 });
    expect(scanClinicalReads(`await tx.patientShare.findUnique({})`)).toEqual({ model: 1 });
    expect(scanClinicalReads("tx.$queryRaw`SELECT 1 FROM \"PatientFile\" f JOIN public.\"ClinicalNote\" n ON true`")).toEqual({ sql: 2 });
    expect(scanClinicalReads(`select: { diagnosisTitle: true, rpe: true, paInPre: true }`)).toEqual({ diagnosis: 1, sessionClinical: 2 });
    expect(scanClinicalReads(`include: { patient: true }`)).toEqual({ wholePatient: 1 });
    expect(scanClinicalReads(`// tx.clinicalNote.findMany\n/* FROM "ClinicalNote" diagnosisTitle */ const url = "https://x"; // rpe`)).toEqual({});
    expect(scanClinicalReads(`const activeDiagnosisTitle = 1; tx.clinicalNote.create({})`)).toEqual({});
  });

  it("no cuenta lo que importa el resolver, lo allowlisteado ni lo que no lee; sí los archivos de §0.1 aunque no matcheen", () => {
    const files = [
      { rel: "lib/a.ts", text: `tx.clinicalNote.findMany()` },
      { rel: "lib/b.ts", text: `import { noteVisibleWhere } from "@/lib/clinical-visibility-logic";\ntx.clinicalNote.findMany()` },
      { rel: "lib/c.ts", text: `import type { ClinicalScope } from "@/lib/clinical-visibility-types";\ntx.patientFile.count()` },
      { rel: "lib/tenant-export-internal.ts", text: `tx.clinicalNote.findMany()` },
      { rel: "lib/patient-import-x.ts", text: `tx.clinicalNote.count()` },
      { rel: "lib/d.ts", text: `const notes = row.notes;` },
      { rel: "lib/dashboard.ts", text: `select: { title: true }` },
    ];
    expect(clinicalReadOffenders(files, new Set(["lib/dashboard.ts"])).map((o) => o.rel)).toEqual(["lib/a.ts", "lib/c.ts", "lib/dashboard.ts"]);
  });
});

describe("[HCR-RAT2] las 59 lecturas de §0.1 están cubiertas", () => {
  it("son 59 (44 R, 10 I, 5 P) y todos sus archivos existen (el relevamiento no quedó viejo)", () => {
    expect(HCR_CLINICAL_READS.filter((r) => r.kind === "R")).toHaveLength(44);
    expect(HCR_CLINICAL_READS.filter((r) => r.kind === "I")).toHaveLength(10);
    expect(HCR_CLINICAL_READS.filter((r) => r.kind === "P")).toHaveLength(5);
    expect(new Set(HCR_CLINICAL_READS.map((r) => r.id)).size).toBe(59);
    for (const r of HCR_CLINICAL_READS) for (const f of r.files) expect(existsSync(path.join(ROOT, f)), `${r.id}: ${f}`).toBe(true);
  });

  it("cada archivo de una lectura R cuenta, importa el resolver, delega o tiene allowlist con motivo; I y P van por allowlist o son además de una R", () => {
    const known = knownReaders();
    const rFiles = new Set(HCR_CLINICAL_READS.filter((r) => r.kind === "R").flatMap((r) => r.files));
    for (const r of HCR_CLINICAL_READS) {
      for (const f of r.files) {
        const covered = r.kind === "R" ? known.has(f) || allowed(f) || f in DELEGATES : allowed(f) || rFiles.has(f);
        expect(covered, `${r.id} ${f}`).toBe(true);
      }
    }
    for (const [d, target] of Object.entries(DELEGATES)) expect(known.has(target) || allowed(target), `${d} → ${target}`).toBe(true);
    for (const [f, why] of Object.entries(HCR_READ_ALLOWLIST)) {
      expect(why.length, f).toBeGreaterThan(10);
      expect(existsSync(path.join(ROOT, f)), f).toBe(true);
    }
  });
});

describe("[HCR-RAT3] lecturas clínicas sin el resolver ≤ baseline (solo baja)", () => {
  const offenders = clinicalReadOffenders(treeFiles());
  const report = offenders.map((o) => `${o.rel} ${o.known ? "[§0.1]" : ""} ${JSON.stringify(o.hits)}`).join("\n");

  it("ningún archivo nuevo fuera del baseline", () => {
    const fresh = offenders.map((o) => o.rel).filter((r) => !(baseline.files as string[]).includes(r));
    expect(fresh, `Lectura clínica nueva sin @/lib/clinical-visibility-*:\n${report}`).toEqual([]);
  });

  it("el conteo no sube", () => {
    const n = offenders.length;
    if (n < baseline.count) console.log(`[hcr-clinical-read-ratchet] bajó: ${baseline.count} → ${n} (regrabar el baseline)\n${report}`);
    expect(n, report).toBeLessThanOrEqual(baseline.count);
    expect(baseline.files).toHaveLength(baseline.count);
  });
});

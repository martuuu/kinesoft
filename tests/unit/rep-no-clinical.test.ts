/**
 * [REP-C1] C-REP3 «Sin HC» (BC1, ADR-049) como guard estático: `lib/reports/**` no lee `Booking.title`,
 * `description` ni `notes`, ni ClinicalNote, Diagnosis, Condition, ClinicalCase o plantillas/títulos de plan.
 *
 * Por qué estático y sobre TODO el árbol (no sobre una lista de archivos): el diseño promete que BC2 (HC por
 * registro) no tiene que tocar Reportes. Eso vale solo si ningún archivo de `lib/reports/` —incluidos los que se
 * sumen después— lee contenido clínico; un test de DTO (como `[REP-Q4]`) solo ve lo que hoy sale, no lo que se lee.
 *
 * Qué se mira (en el CÓDIGO, sin comentarios: los comentarios pueden nombrar lo prohibido para explicar por qué):
 *   - SQL crudo: los identificadores `"title"`, `"description"`, `"notes"` y las tablas clínicas entre comillas;
 *   - Prisma: `title: true` / `notes: { … }` en un select o where, el delegate (`tx.clinicalNote`, `db.diagnosis`…)
 *     y las relaciones clínicas incluidas (`clinicalNotes: true`, `diagnoses: { … }`);
 *   - JS: cualquier `.title`, `.description` o `.notes` (en Reportes no hay ninguno legítimo);
 *   - imports de los módulos clínicos.
 * El detector se prueba contra muestras plantadas (positivas y negativas) para que el guard no quede verde por un
 * regex que no matchea nada.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const REPORTS_DIR = join(ROOT, "lib", "reports");

const CLINICAL_TABLES = String.raw`(?:ClinicalNote\w*|ClinicalCase|Diagnosis\w*|TenantDiagnosis|Condition\w*|PlanTemplate)`;
const CLINICAL_DELEGATES = String.raw`(?:clinicalNote\w*|clinicalCase|diagnosis\w*|tenantDiagnosis|condition\w*|planTemplate)`;

const RULES: ReadonlyArray<{ id: string; re: RegExp }> = [
  { id: "sql-columna-hc", re: /"(?:title|description|notes)"/ },
  { id: "sql-tabla-clinica", re: new RegExp(String.raw`"${CLINICAL_TABLES}"`) },
  { id: "prisma-campo-hc", re: /\b(?:title|description|notes)\s*:\s*(?:true|\{)/ },
  { id: "prisma-delegate-clinico", re: new RegExp(String.raw`\.\s*${CLINICAL_DELEGATES}\s*\.\s*(?:find|count|aggregate|groupBy)`) },
  {
    id: "prisma-relacion-clinica",
    re: /\b(?:clinicalNotes?|clinicalCases?|clinicalCase|diagnos[ie]s|diagnosis|conditions?|planTemplate|template)\s*:\s*(?:true|\{)/,
  },
  { id: "js-propiedad-hc", re: /\.(?:title|description|notes)\b/ },
  { id: "import-clinico", re: /from\s+["']@\/lib\/(?:clinical|diagnos|condition|fichas|hc-|sessions\b|treatment)/ },
];

/** Saca comentarios de bloque y de línea (sin tocar `//` dentro de strings comunes, p. ej. URLs). */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n")
    .map((line) => {
      let inStr: string | null = null;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inStr) {
          if (c === "\\") i++;
          else if (c === inStr) inStr = null;
        } else if (c === '"' || c === "'" || c === "`") inStr = c;
        else if (c === "/" && line[i + 1] === "/") return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}

function clinicalViolations(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  code.split("\n").forEach((line, i) => {
    for (const r of RULES) if (r.re.test(line)) out.push(`${r.id} @${i + 1}: ${line.trim()}`);
  });
  return out;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("[REP-C1] lib/reports/** no lee campos clínicos (C-REP3)", () => {
  it("[REP-C1] el detector atrapa las muestras plantadas y no se queja de las sanas", () => {
    const bad = [
      'const r = await tx.$queryRaw`SELECT b."title" FROM "Booking" b`;',
      'Prisma.sql`SELECT b."notes" FROM "Booking" b`',
      'tx.booking.findMany({ select: { id: true, description: true } })',
      'tx.booking.findMany({ where: { notes: { contains: "x" } } })',
      "await tx.clinicalNote.findMany({})",
      "await db.diagnosis.count()",
      'Prisma.sql`JOIN "ClinicalNote" cn ON cn."patientId" = p."id"`',
      'Prisma.sql`JOIN "Condition" c ON true`',
      "tx.patient.findMany({ include: { clinicalNotes: true } })",
      "tx.treatmentProgram.findMany({ select: { title: true } })",
      "const name = row.title ?? row.notes;",
      'import { listNotes } from "@/lib/clinical-notes";',
    ];
    for (const s of bad) expect(clinicalViolations(s), s).not.toEqual([]);

    const ok = [
      "// El título del turno (`Booking.title`) no se lee: C-REP3.",
      "/* nunca b.\"notes\" ni tx.clinicalNote */ const x = 1;",
      'const url = "https://example.com//title";',
      "export const REPORT_BLOCK_TITLES = { money: \"Ingresos y caja\" };",
      'Prisma.sql`SELECT b."status", b."scheduledFor" FROM "Booking" b`',
      "tx.patient.findMany({ select: { firstName: true, lastName: true } })",
      "const label = REPORT_WEEKDAY_LABELS[dow];",
    ];
    for (const s of ok) expect(clinicalViolations(s), s).toEqual([]);
  });

  it("[REP-C1] ningún archivo de lib/reports/** lee título, descripción ni notas del turno, ni HC", () => {
    const files = walk(REPORTS_DIR);
    // Red: si el directorio se mudara, el guard no puede quedar verde sobre cero archivos.
    expect(files.length).toBeGreaterThanOrEqual(5);
    expect(files.map((f) => relative(REPORTS_DIR, f))).toEqual(expect.arrayContaining(["report-sql.ts", "bookings-internal.ts"]));
    const found = files.flatMap((f) => clinicalViolations(readFileSync(f, "utf8")).map((v) => `${relative(ROOT, f)} · ${v}`));
    expect(found).toEqual([]);
  });
});

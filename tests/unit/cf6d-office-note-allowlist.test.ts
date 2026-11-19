/**
 * [CF6D-LEAK1..6] CF6d W2 · QF-LEAK · guard estático de C-QF-NOTE8 (a) (plan §37.9, Anexo D · D.4). Literal:
 *
 *   «C-QF-NOTE8 · Barreras contra fugas: (a) test estático: `officeNote*` solo en `schema.prisma`, la migración,
 *   `prod-precheck-core.ts`, `lib/patient-office-note{,-internal}.ts`, `patients-profile-internal.ts`,
 *   `patient-import-commit-internal.ts`, `patient-import.ts` (solo el booleano «ya tiene nota»), `tenant-export-logic.ts` y
 *   la supresión; `officeNoteView` solo en los tipos, el loader y los 4 componentes del perfil; 0 `.patient.find*` sin
 *   `select` en `lib/portal-*` y `lib/reports/**`.»
 *
 * Por qué: la «Nota del consultorio» (`Patient.officeNote`, M40) es interna y no clínica; el paciente NO la ve nunca
 * (portal, mails, exports al paciente). Lo que la protege no es una policy (en prod la conexión tiene BYPASSRLS) sino que
 * ningún lector fuera de la lista la nombre. El riesgo concreto (D.6): la rama `full` del perfil trae TODAS las columnas
 * de `Patient`; un `.patient.find*` sin `select` en el portal o en Reportes, o un `patient: true` por relación, la
 * mandaría al browser sin que nadie la escriba a propósito. La prueba de punta a punta (centinela en la base y los
 * cargadores reales) es `tests/integration/cf6d-note-leak.test.ts` (C-QF-NOTE8 (b)).
 *
 *   [CF6D-LEAK0] las reglas se prueban contra fuentes sintéticas: cada una FALLA con la violación que dice atajar (sin esto
 *                el resto podría estar verde por un escáner que no mira nada; es el «rojo por la razón correcta»).
 *   [CF6D-LEAK1] `officeNote` / `officeNoteUpdatedAt` / `officeNoteUpdatedByUserId` (regex literal del contrato) en código
 *                (sin comentarios: un comentario que explica la regla no es una lectura) solo en la allowlist. Se exime
 *                SOLO el string exacto `"patient.officeNote.update"` (id de audit de C-QF-NOTE4, lo nombra W3 en
 *                `activity-view.tsx`): es un nombre, no la columna.
 *   [CF6D-LEAK2] en `lib/patient-import.ts` solo el booleano: toda mención es `"officeNote" IS [NOT] NULL` dentro de SQL
 *                (nunca el texto ni los sellos; QF-ACT-D4 y el handoff QF-COMMIT → INT-W2 `noteFill`).
 *   [CF6D-LEAK3] `officeNoteView` solo en los tipos, el loader (y su helper/action) y los 4 componentes del perfil.
 *   [CF6D-LEAK4] 0 `.patient.find*` sin `select` de primer nivel en `lib/portal-*`, `lib/portal.ts`, `lib/reports/**` y
 *                `components/portal/**` (estos dos últimos, más estrictos que el literal: hoy dan 0 y son lectores del
 *                portal). Tampoco `SELECT *` / `alias.*` en sus SQL.
 *   [CF6D-LEAK5] en todo `lib/`, `app/` y `components/`: 0 `patient: true` y 0 `patient: { include` (relación que trae
 *                todas las columnas de la ficha, nota incluida). Hoy es 0 (R37 de `lib/sessions.ts`).
 *   [CF6D-LEAK6] la allowlist no se pudre: cada archivo de código listado existe (salvo los componentes de W3, que se
 *                anotan) y los de la lista que tienen que nombrar la nota la nombran.
 *
 * Fuera del escaneo: `tests/**` («más sus tests»), `.docs/`, `node_modules`, `.next`. Los comentarios se sacan con el
 * scanner de TypeScript (hojas del AST, sin JSDoc), no con regex: los `//` dentro de SQL o de URLs no se confunden.
 * Ampliar la allowlist = decisión con motivo (la revisa el integrador), nunca para poner el gate en verde.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

const ROOT = join(__dirname, "..", "..");

/** Regex LITERAL de C-QF-NOTE8 (a). */
const NOTE_RE = /\bofficeNote(?:UpdatedAt|UpdatedByUserId)?\b/g;
const VIEW_RE = /\bofficeNoteView\b/g;
/** Lo único que `lib/patient-import.ts` puede decir de la nota: el booleano en SQL (alias opcional, `p."officeNote"`). */
const BOOL_RE = /(?:\b\w+\.)?"officeNote"\s+IS\s+(?:NOT\s+)?NULL\b/g;
/**
 * QF-LEAK-D5: el id de la acción de audit (C-QF-NOTE4) es un NOMBRE, no la columna: `activity-view.tsx` (W3) lo necesita
 * para la etiqueta «Nota del consultorio actualizada». Se exime SOLO ese string exacto (entre comillas).
 */
const AUDIT_ACTION_RE = /(["'`])patient\.officeNote\.update\1/g;

// ─── allowlists (rutas exactas, con `/`) ─────────────────────────────────────────────────────────────────────────

/** C-QF-NOTE8 (a): quién puede nombrar `officeNote*`. Motivo por fila. */
const NOTE_ALLOW: Record<string, string> = {
  "prisma/schema.prisma": "el modelo (M40)",
  "prisma/migrations/20261122120000_cf6d_nota_consultorio/migration.sql": "la migración M40",
  "scripts/lib/prod-precheck-core.ts": "gates pre/post.M40 (QF-MIG)",
  "lib/patient-office-note.ts": "la action `setPatientOfficeNote` (C-QF-NOTE3)",
  "lib/patient-office-note-internal.ts": "select, sello y vista del perfil (C-QF-NOTE2/3)",
  "lib/patients-profile-internal.ts": "el loader del perfil (C-QF-NOTE2)",
  "lib/patient-import-commit-internal.ts": "el commit del import, la otra escritura (C-QF-NOTE1, C-QF-IMP5)",
  "lib/patient-import.ts": "SOLO el booleano «ya tiene nota» ([CF6D-LEAK2])",
  "lib/tenant-export-logic.ts": "el export completo del consultorio (C-QF-NOTE6)",
  "lib/patient-erasure-internal.ts": "la supresión (C-QF-NOTE7: se va con la ficha)",
  "lib/patient-erasure-scope-internal.ts": "el alcance de la supresión (C-QF-NOTE7; [CF6D-SUP2] «Se borra»)",
};

/** `officeNoteView`: los tipos, el loader y los 4 componentes del perfil (los componentes los escribe QF-UP en W3). */
const VIEW_ALLOW: Record<string, string> = {
  "lib/patients-types.ts": "los tipos (`PatientOfficeNoteView`, `PatientCore*`)",
  "lib/patients-profile-internal.ts": "el loader (`patientCoreInTx`)",
  // QF-LEAK-D1: la action devuelve la vista nueva al Drawer del perfil (C-QF-NOTE3): es la misma vista, al mismo público.
  // (`officeNoteViewInTx` de `-internal.ts` no matchea `\bofficeNoteView\b`: no hace falta fila.)
  "lib/patient-office-note.ts": "la action devuelve la vista al Drawer del perfil (C-QF-NOTE3)",
  "components/patients/profile/office-note.tsx": "componente del perfil (W3, QF-UP)",
  "components/patients/profile/hero.tsx": "componente del perfil (W3, QF-UP)",
  "components/patients/patient-profile.tsx": "componente del perfil (W3, QF-UP)",
  "components/patients/patient-basic-view.tsx": "componente del perfil (W3, QF-UP)",
};

/** Los que W3 todavía no escribió: pueden faltar o no nombrar la vista (INT-W2 / INT-W3 lo cierran). */
const W3_PENDING = new Set([
  "components/patients/profile/office-note.tsx",
  "components/patients/profile/hero.tsx",
  "components/patients/patient-profile.tsx",
  "components/patients/patient-basic-view.tsx",
]);

/**
 * [CF6D-LEAK5] Relación `patient` entera por archivo (cantidad exacta). La única de hoy es previa a CF6d y no sale al
 * cable: `listBookingsInRange` trae la ficha completa al PROCESO (nota incluida desde M40) pero proyecta campo por campo
 * en `BookingRow` (sin spread). La integración la cubre con el centinela; pasarla a `select` es de una sesión de
 * `lib/bookings.ts` (serial), no de QF-LEAK (QF-LEAK-H1).
 */
const WHOLE_PATIENT_ALLOW: Record<string, number> = {
  "lib/bookings.ts": 1,
};

/** Archivos de la allowlist que, por contrato, TIENEN que nombrar la nota (una allowlist que no se usa se pudre). */
const NOTE_MUST: readonly string[] = [
  "prisma/schema.prisma",
  "prisma/migrations/20261122120000_cf6d_nota_consultorio/migration.sql",
  "scripts/lib/prod-precheck-core.ts",
  "lib/patient-office-note-internal.ts",
  "lib/patient-import-commit-internal.ts",
  "lib/tenant-export-logic.ts",
];

// ─── escaneo ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ROOTS = ["app", "lib", "components", "hooks", "scripts", "prisma"];
const TOP_FILES = ["middleware.ts", "instrumentation.ts", "sentry.edge.config.ts", "sentry.server.config.ts", "next.config.mjs"];
const EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx|sql|prisma)$/;

function walk(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (EXT.test(name)) acc.push(p);
  }
  return acc;
}

const rel = (abs: string) => relative(ROOT, abs).split(sep).join("/");

function sourceFiles(): string[] {
  const out = ROOTS.flatMap((r) => walk(join(ROOT, r)));
  for (const f of TOP_FILES) if (existsSync(join(ROOT, f))) out.push(join(ROOT, f));
  return out.map(rel).sort();
}

type Token = { line: number; text: string };

function isJsDoc(n: ts.Node): boolean {
  return n.kind >= ts.SyntaxKind.FirstJSDocNode && n.kind <= ts.SyntaxKind.LastJSDocNode;
}

/**
 * Las hojas del AST (tokens SIN trivia = sin comentarios), con su línea. Strings, templates y JSX quedan enteros: un
 * `"officeNote"` dentro de un `$queryRaw` es código. Para `.sql` / `.prisma` se sacan los comentarios de línea a mano.
 */
function codeTokens(path: string, src: string): Token[] {
  if (path.endsWith(".sql") || path.endsWith(".prisma")) {
    const marker = path.endsWith(".sql") ? "--" : "//";
    return src.split("\n").map((l, i) => {
      const at = l.indexOf(marker);
      return { line: i + 1, text: at >= 0 ? l.slice(0, at) : l };
    });
  }
  const kind = /\.(tsx|jsx)$/.test(path) ? ts.ScriptKind.TSX : /\.(js|mjs|cjs)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, kind);
  const out: Token[] = [];
  const visit = (n: ts.Node) => {
    if (isJsDoc(n)) return;
    const kids = n.getChildren(sf);
    if (kids.length === 0) {
      if (n.kind === ts.SyntaxKind.EndOfFileToken) return;
      const text = n.getText(sf);
      if (text) out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text });
      return;
    }
    kids.forEach(visit);
  };
  visit(sf);
  return out;
}

function matchesIn(tokens: Token[], re: RegExp): Array<{ line: number; hit: string; token: string }> {
  const out: Array<{ line: number; hit: string; token: string }> = [];
  for (const t of tokens) {
    // QF-LEAK-D5: el id de audit no es la columna (solo se exime ese string exacto).
    const text = t.text.replace(new RegExp(AUDIT_ACTION_RE.source, "g"), '"<audit-action>"');
    for (const m of text.matchAll(new RegExp(re.source, "g"))) out.push({ line: t.line, hit: m[0], token: t.text });
  }
  return out;
}

/** [CF6D-LEAK2]: menciones de `officeNote*` que NO son el booleano en SQL. */
function nonBooleanNoteMentions(tokens: Token[]): Array<{ line: number; hit: string }> {
  const out: Array<{ line: number; hit: string }> = [];
  for (const t of tokens) {
    const all = [...t.text.matchAll(new RegExp(NOTE_RE.source, "g"))].length;
    if (all === 0) continue;
    const bool = [...t.text.matchAll(new RegExp(BOOL_RE.source, "g"))].length;
    if (all !== bool) out.push({ line: t.line, hit: t.text.slice(0, 160) });
  }
  return out;
}

const FIND_RE = /^find(?:First|Unique|Many)(?:OrThrow)?$/;
/**
 * [CF6D-ZF1-6] ZA-3 de CF6d: una escritura de la ficha también DEVUELVE la fila entera si no lleva `select` (Prisma
 * devuelve todas las columnas escalares, la nota incluida). Cuenta solo si el resultado se usa: una sentencia suelta
 * (`await tx.patient.update(…);`) o un `void` lo descartan.
 */
const WRITE_RE = /^(?:update|create|upsert)$/;

/** ¿El resultado de la llamada se descarta? (`x(…);`, `await x(…);`, `void x(…)`, con o sin paréntesis). */
function resultDiscarded(n: ts.Node): boolean {
  let p = n.parent;
  while (p && (ts.isAwaitExpression(p) || ts.isParenthesizedExpression(p))) p = p.parent;
  return !!p && (ts.isExpressionStatement(p) || ts.isVoidExpression(p));
}

function propName(p: ts.ObjectLiteralElementLike): string | null {
  if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name) {
    if (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) return p.name.text;
  }
  return null;
}

/**
 * [CF6D-LEAK4]: `.patient.find*(…)` (y, desde ZA-3, `.patient.update|create|upsert(…)` cuyo resultado se usa) cuyo
 * primer argumento no es un objeto literal con `select` de primer nivel. Un argumento que no es literal (variable,
 * spread) tampoco se puede verificar: cuenta como violación.
 */
function patientFindsWithoutSelect(path: string, src: string): Array<{ line: number; call: string }> {
  const kind = /\.(tsx|jsx)$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, kind);
  const out: Array<{ line: number; call: string }> = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      const target = n.expression.expression;
      const reads = FIND_RE.test(method) || (WRITE_RE.test(method) && !resultDiscarded(n));
      if (reads && ts.isPropertyAccessExpression(target) && target.name.text === "patient") {
        const arg = n.arguments[0];
        const ok =
          arg !== undefined &&
          ts.isObjectLiteralExpression(arg) &&
          arg.properties.some((p) => propName(p) === "select") &&
          !arg.properties.some((p) => ts.isSpreadAssignment(p));
        if (!ok) {
          out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, call: n.getText(sf).slice(0, 120) });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** [CF6D-LEAK4] (SQL): `SELECT *` o `alias.*` en código (strings y templates incluidos). */
const STAR_RE = /\bSELECT\s+\*|(?:^|[\s,(])"?[A-Za-z_][A-Za-z0-9_]*"?\.\*(?=[\s,)]|$)/;
/** [CF6D-LEAK5]: la relación entera (`patient: true`) o con `include` (todas las columnas + relaciones). */
const WHOLE_PATIENT_RE = /\bpatient\s*:\s*(?:true\b|\{\s*include\b)/;

function code(path: string): Token[] {
  return codeTokens(path, readFileSync(join(ROOT, path), "utf8"));
}

/** Los tokens de un archivo unidos con espacio (para reglas multi-token como `patient: { include`). */
const joined = (tokens: Token[]) => tokens.map((t) => t.text).join(" ");

const isPortalOrReports = (f: string) =>
  /^lib\/portal-[^/]+\.(ts|tsx)$/.test(f) ||
  f === "lib/portal.ts" ||
  /^lib\/reports\/.+\.(ts|tsx)$/.test(f) ||
  /^components\/portal\/.+\.(ts|tsx)$/.test(f) ||
  // [CF6D-ZF1-6] ZA-3 de CF6d: lo demás que llega al paciente o sale de la app. El turnero público (canal service, sin
  // Actor), las rutas del portal, los mails y WhatsApp, y los exports (`lib/*-export*`).
  /^lib\/public-booking[^/]*\.(ts|tsx)$/.test(f) ||
  /^app\/\((?:portal|booking|sede)\)\/.+\.(ts|tsx)$/.test(f) ||
  /^app\/api\/portal\/.+\.(ts|tsx)$/.test(f) ||
  /^lib\/(?:email|whatsapp)\/.+\.(ts|tsx)$/.test(f) ||
  /^lib\/[^/]*-export[^/]*\.(ts|tsx)$/.test(f);

/**
 * [CF6D-ZF1-6] ZA-3 de CF6d (W2-REV-3): ratchet EXACTO de lecturas de la ficha sin `select` en esas superficies. Las de
 * hoy son previas a CF6d y no sacan la nota: el turnero público (`include` de la cobertura) proyecta campo por campo lo
 * que devuelve (lo cubre `[CF6D-LEAK-B*]` con el centinela). Pasarlas a `select` baja la cuenta (sacar la fila); subirla
 * o sumar un archivo, nunca para poner el gate en verde.
 */
const LEAK4_ALLOW: Record<string, number> = {
  "lib/public-booking-internal.ts": 3,
  // El export COMPLETO del consultorio (C-QF-NOTE6: lleva las 3 columnas a propósito, el Titular se lleva sus datos). Tiene
  // `select` (`selectOf("patients")`, la lista de `tenant-export-logic.ts`) pero con `...a` (el cursor del lote), que el
  // escáner no puede verificar.
  "lib/tenant-export-internal.ts": 1,
};

// ─── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6D-LEAK] C-QF-NOTE8 (a) · la «Nota del consultorio» solo donde el contrato dice", () => {
  const files = sourceFiles();

  it("[CF6D-LEAK0] las reglas atajan lo que dicen (fuentes sintéticas, rojo por la razón correcta)", () => {
    // LEAK1: un lector cualquiera que nombra la columna; el comentario solo, no.
    const leaky = `export async function x(tx) { return tx.patient.findFirst({ where: { id }, select: { officeNote: true } }); }`;
    expect(matchesIn(codeTokens("lib/portal-x.ts", leaky), NOTE_RE).map((m) => m.hit)).toEqual(["officeNote"]);
    const commented = `/** \`Patient.officeNote\` no sale */\n// officeNoteUpdatedAt\nconst y = "ok"; // officeNote`;
    expect(matchesIn(codeTokens("lib/portal-x.ts", commented), NOTE_RE)).toEqual([]);
    // los sellos también, y un string SQL es código (no comentario), con `//` adentro.
    const sql = "const q = Prisma.sql`SELECT p.\"officeNoteUpdatedByUserId\" -- x\n FROM \"Patient\" p // http://a`;";
    expect(matchesIn(codeTokens("lib/x.ts", sql), NOTE_RE).map((m) => m.hit)).toEqual(["officeNoteUpdatedByUserId"]);
    // el prefijo de otro identificador no cuenta (`officeNoteViewInTx`, `hasOfficeNote`).
    expect(matchesIn(codeTokens("lib/x.ts", "officeNoteViewInTx(); hasOfficeNote; officeNoteStampLabel()"), NOTE_RE)).toEqual([]);
    expect(matchesIn(codeTokens("lib/x.ts", "officeNoteViewInTx(); const officeNoteView = 1;"), VIEW_RE).map((m) => m.line)).toEqual([1]);
    // QF-LEAK-D5: el id de audit exacto no cuenta; uno parecido (u otra cosa en el mismo string) sí.
    const audit = 'const L = { "patient.officeNote.update": "Nota del consultorio actualizada" };';
    expect(matchesIn(codeTokens("components/activity-view.tsx", audit), NOTE_RE)).toEqual([]);
    const near = 'const a = "patient.officeNote.read"; const b = `patient.officeNote.update ${p.officeNote}`;';
    expect(matchesIn(codeTokens("components/x.tsx", near), NOTE_RE).map((m) => m.hit)).toEqual(["officeNote", "officeNote", "officeNote"]);

    // LEAK2: el booleano pasa; el texto (aunque sea en el mismo SQL) no.
    const okBool = 'const r = sql`SELECT ("officeNote" IS NOT NULL) AS "hasOfficeNote", bool_or(p."officeNote" IS NULL) AS "noteFill"`;';
    expect(nonBooleanNoteMentions(codeTokens("lib/patient-import.ts", okBool))).toEqual([]);
    const textToo = 'const r = sql`SELECT ("officeNote" IS NOT NULL) AS "has", p."officeNote" AS "text"`;';
    expect(nonBooleanNoteMentions(codeTokens("lib/patient-import.ts", textToo))).toHaveLength(1);
    expect(nonBooleanNoteMentions(codeTokens("lib/patient-import.ts", "select: { officeNote: true }"))).toHaveLength(1);

    // LEAK4: sin `select`, con variable o con spread → violación; con `select` → ok (aunque el `select` anidado no cuenta).
    const finds = [
      "prisma.patient.findFirst({ where: { tenantId, userId } });",
      "tx.patient.findMany(args);",
      "prismaService.patient.findUniqueOrThrow({ ...base, select: { id: true } });",
      "db.patient.findMany({ where: { x: { select: 1 } }, include: { tenant: true } });",
      "prisma.patient.findFirst({ where: { id }, select: { firstName: true } });",
      "prisma.booking.findMany({ where: {} });",
    ].join("\n");
    expect(patientFindsWithoutSelect("lib/portal-x.ts", finds).map((f) => f.line)).toEqual([1, 2, 3, 4]);
    // [CF6D-ZF1-6] ZA-3: una escritura cuyo resultado se USA devuelve la fila entera; descartada (sentencia suelta, `void`)
    // o con `select`, no.
    const writes = [
      "const p = await tx.patient.update({ where: { id }, data });",
      "return prisma.patient.create({ data });",
      "await tx.patient.update({ where: { id }, data });",
      "void tx.patient.upsert({ where: { id }, create, update });",
      "const q = await tx.patient.update({ where: { id }, data, select: { id: true } });",
      "send((await db.patient.upsert({ where: { id }, create, update })).firstName);",
      "tx.patient.create({ data });",
    ].join("\n");
    expect(patientFindsWithoutSelect("lib/public-booking-x.ts", writes).map((f) => f.line)).toEqual([1, 2, 6]);
    // El alcance de ZA-3: el turnero, las rutas del portal, mails, WhatsApp y los exports entran; el perfil del staff no.
    for (const f of [
      "lib/public-booking-internal.ts",
      "app/(portal)/portal/page.tsx",
      "app/api/portal/x/route.ts",
      "lib/email/templates-bookings.ts",
      "lib/whatsapp/copy.ts",
      "lib/patients-export-internal.ts",
    ]) {
      expect(isPortalOrReports(f), f).toBe(true);
    }
    expect(isPortalOrReports("lib/patients-profile-internal.ts")).toBe(false);
    expect(STAR_RE.test('sql`SELECT p.* FROM "Patient" p`')).toBe(true);
    expect(STAR_RE.test("sql`SELECT * FROM x`")).toBe(true);
    expect(STAR_RE.test('sql`SELECT count(*)::int AS n, p."firstName" FROM "Patient" p`')).toBe(false);

    // LEAK5: relación entera.
    expect(WHOLE_PATIENT_RE.test(joined(codeTokens("lib/x.ts", "include: { patient: true }")))).toBe(true);
    expect(WHOLE_PATIENT_RE.test(joined(codeTokens("lib/x.ts", "select: { patient: {\n include: { tenant: true } } }")))).toBe(true);
    expect(WHOLE_PATIENT_RE.test(joined(codeTokens("lib/x.ts", "select: { patient: { select: { firstName: true } } }")))).toBe(false);
    expect(WHOLE_PATIENT_RE.test(joined(codeTokens("lib/x.ts", "// antes `patient: true` traía todo\nconst a = 1;")))).toBe(false);
  });

  it("[CF6D-LEAK1] `officeNote*` (regex del contrato) solo en la allowlist de C-QF-NOTE8 (a)", () => {
    const offenders: string[] = [];
    const seen = new Set<string>();
    for (const f of files) {
      const raw = readFileSync(join(ROOT, f), "utf8");
      if (!/officeNote/.test(raw)) continue;
      const hits = matchesIn(codeTokens(f, raw), NOTE_RE);
      if (hits.length === 0) continue;
      seen.add(f);
      if (!(f in NOTE_ALLOW)) offenders.push(...hits.map((h) => `${f}:${h.line} ${h.hit}`));
    }
    expect(offenders, "officeNote* fuera de la allowlist (C-QF-NOTE8 (a)): sacalo o sumá la fila con motivo").toEqual([]);
    // Anti-false-green: el escáner encontró la nota donde tiene que estar.
    for (const f of NOTE_MUST) expect(seen.has(f), `${f} tendría que nombrar la nota`).toBe(true);
  });

  it("[CF6D-LEAK2] en `lib/patient-import.ts` solo el booleano «ya tiene nota» (nunca el texto ni los sellos)", () => {
    const f = "lib/patient-import.ts";
    const tokens = code(f);
    expect(nonBooleanNoteMentions(tokens), `${f}: solo \`"officeNote" IS [NOT] NULL\` en SQL`).toEqual([]);
    // El booleano existe (QF-ACT, `hasOfficeNote` de la vista previa): si desaparece, la fila de la allowlist sobra.
    expect(matchesIn(tokens, BOOL_RE).length).toBeGreaterThan(0);
  });

  it("[CF6D-LEAK3] `officeNoteView` solo en los tipos, el loader y los 4 componentes del perfil", () => {
    const offenders: string[] = [];
    const seen = new Set<string>();
    for (const f of files) {
      const raw = readFileSync(join(ROOT, f), "utf8");
      if (!/officeNoteView/.test(raw)) continue;
      const hits = matchesIn(codeTokens(f, raw), VIEW_RE);
      if (hits.length === 0) continue;
      seen.add(f);
      if (!(f in VIEW_ALLOW)) offenders.push(...hits.map((h) => `${f}:${h.line}`));
    }
    expect(offenders, "officeNoteView fuera de los tipos, el loader y el perfil").toEqual([]);
    expect(seen.has("lib/patients-types.ts")).toBe(true);
    expect(seen.has("lib/patients-profile-internal.ts")).toBe(true);
  });

  it("[CF6D-LEAK4] 0 `.patient.find*` sin `select` (ni `SELECT *` / `alias.*`) en el portal y en Reportes", () => {
    const scoped = files.filter(isPortalOrReports);
    // Anti-false-green: el glob agarra el portal y Reportes (si se mueven, el test no puede quedar mirando nada).
    expect(scoped).toContain("lib/portal-profile-internal.ts");
    expect(scoped).toContain("lib/reports/patients-internal.ts");
    expect(scoped).toContain("components/portal/clinic/home-data.ts");
    // [CF6D-ZF1-6] ZA-3: y lo que se sumó (el turnero, los mails y los exports).
    expect(scoped).toContain("lib/public-booking-internal.ts");
    expect(scoped).toContain("lib/patients-export-internal.ts");
    expect(scoped.some((f) => f.startsWith("lib/email/"))).toBe(true);
    const offenders: string[] = [];
    const found: Record<string, number> = {};
    let finds = 0;
    for (const f of scoped) {
      const raw = readFileSync(join(ROOT, f), "utf8");
      finds += (raw.match(/\.patient\.find/g) ?? []).length;
      const hits = patientFindsWithoutSelect(f, raw);
      if (hits.length > 0) found[f] = hits.length;
      if (!(f in LEAK4_ALLOW)) for (const v of hits) offenders.push(`${f}:${v.line} ${v.call}`);
      for (const t of codeTokens(f, raw)) if (STAR_RE.test(t.text)) offenders.push(`${f}:${t.line} SELECT */alias.* ${t.text.slice(0, 80)}`);
    }
    expect(finds).toBeGreaterThan(0); // hay lecturas de la ficha en el portal: la regla mira algo real
    expect(offenders, "lectura de la ficha sin `select` (traería officeNote): C-QF-NOTE8 (a)").toEqual([]);
    // Ratchet exacto: uno de más, uno nuevo o uno que se arregló (bajá la fila) rompen.
    expect(found).toEqual(LEAK4_ALLOW);
  });

  it("[CF6D-LEAK5] `patient: true` / `patient: { include` en lib, app y components: ratchet exacto (la ficha entera)", () => {
    const found: Record<string, number> = {};
    for (const f of files) {
      if (!/^(lib|app|components)\//.test(f) || !/\.(ts|tsx)$/.test(f)) continue;
      const raw = readFileSync(join(ROOT, f), "utf8");
      if (!/patient\s*:/.test(raw)) continue;
      const n = (joined(codeTokens(f, raw)).match(new RegExp(WHOLE_PATIENT_RE.source, "g")) ?? []).length;
      if (n > 0) found[f] = n;
    }
    // Uno nuevo, uno de más o uno que ya no está rompen el test (bajar la cuenta = sacar la fila; subirla, nunca).
    expect(found).toEqual(WHOLE_PATIENT_ALLOW);
  });

  it("[CF6D-LEAK6] la allowlist no se pudre: lo listado existe (salvo los componentes de W3, anotados para INT-W2)", () => {
    const missing = [...Object.keys(NOTE_ALLOW), ...Object.keys(VIEW_ALLOW), ...Object.keys(WHOLE_PATIENT_ALLOW)]
      .filter((f) => !W3_PENDING.has(f))
      .filter((f) => !existsSync(join(ROOT, f)));
    expect(missing).toEqual([]);
    // Los 4 componentes del perfil pueden faltar o no nombrar todavía `officeNoteView` hasta W3 (QF-UP): no rompen W2.
  });
});

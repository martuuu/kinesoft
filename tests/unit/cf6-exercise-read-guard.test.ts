/**
 * [CF6-EJP-G] CF6a W1 · EJP-G · guard estático de C-EJP12 (ADR-053, M37 `cf6_ejercicios_autor`): un ejercicio «Solo
 * yo» (`Exercise.audience = 'AUTHOR'`) no se filtra por una lectura nueva que se saltee la visibilidad por usuario.
 * Molde: `tests/unit/arc-no-hard-delete.test.ts`. Escanea `lib/` y `app/` SIN comentarios (un comentario que explica la
 * regla no es una violación; los strings y templates se respetan).
 *   1. Toda lectura `.exercise.(find*|count|aggregate|groupBy)(` o `FROM|JOIN "Exercise"` lleva `gate.visibility` o
 *      `assignableExerciseWhere(` en su argumento, o está en la allowlist exacta `(archivo, n, motivo)`. Ratchet: una
 *      lectura nueva sin gate, una de más o una fila que ya no existe rompen el test.
 *   2. Lista congelada de archivos que leen `exercise:` por relación (`exercise: true` / `exercise: { select|include`).
 *      Uno nuevo falla: C-EJP10 dice que las lecturas por relación NO filtran por audiencia (lo ya usado se sigue
 *      viendo), así que cada archivo nuevo es una decisión que se revisa, no un default.
 *   3. `resolveCapabilities(` fuera de `lib/plan-gating.ts` solo en `lib/plans-engine-internal.ts`, con
 *      `exerciseViewerOf(` en la llamada (sin viewer cae a `NO_VIEWER`, el default cerrado de C-EJP1: el autor no vería
 *      su propio «Solo yo» al crear el plan).
 *   4. Todo `unstable_cache` de `lib/exercises.ts` que use `gate.visibility` lleva `gate.viewerKey` en la clave (sin eso
 *      dos usuarios comparten slot y el segundo recibe la lista del primero, privados incluidos). Desde INT-W1
 *      (W1-REV-2) también `assignableExerciseWhere(` y en todo lib/ y app/ ([CF6-EJP-G4b], diagnosis:catalog).
 *   5. `createdById` no se escribe en ningún `update`/`updateMany` de `exercise` (la autoría no se reasigna: C-EJP5).
 * Nació en W1 con 3 y 4 como `it.fails`; INT-W2 los dio vuelta (EJP-TPL pasa el viewer en plans-engine-internal, EJP-EX
 * suma `gate.viewerKey` a las dos claves). Regrabar la allowlist es del integrador, cada fila con su motivo.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");

function walk(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) acc.push(p);
  }
  return acc;
}

/** Saca comentarios respetando strings ('…', "…" hasta fin de línea) y templates (con `${…}` anidados). Igual a ARC-G. */
function stripComments(src: string): string {
  let out = "";
  let mode: "code" | "sq" | "dq" | "tpl" | "line" | "block" = "code";
  const tplBraces: number[] = [];
  let braces = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const d = src[i + 1];
    if (mode === "line") {
      if (c === "\n") {
        mode = "code";
        out += c;
      }
      continue;
    }
    if (mode === "block") {
      if (c === "*" && d === "/") {
        mode = "code";
        i++;
      } else if (c === "\n") out += c;
      continue;
    }
    if (mode === "sq" || mode === "dq") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "\n" || (mode === "sq" ? c === "'" : c === '"')) mode = "code";
      continue;
    }
    if (mode === "tpl") {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i++;
      } else if (c === "`") mode = "code";
      else if (c === "$" && d === "{") {
        out += d;
        i++;
        braces++;
        tplBraces.push(braces);
        mode = "code";
      }
      continue;
    }
    if (c === "/" && d === "/") {
      mode = "line";
      i++;
      continue;
    }
    if (c === "/" && d === "*") {
      mode = "block";
      i++;
      continue;
    }
    out += c;
    if (c === "\\") {
      out += d ?? "";
      i++;
    } else if (c === "'") mode = "sq";
    else if (c === '"') mode = "dq";
    else if (c === "`") mode = "tpl";
    else if (c === "{") braces++;
    else if (c === "}") {
      if (tplBraces.length > 0 && tplBraces[tplBraces.length - 1] === braces) {
        tplBraces.pop();
        mode = "tpl";
      }
      braces--;
    }
  }
  return out;
}

const OPEN: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

/**
 * Índice del cierre que balancea `src[open]` (`(`, `{` o `[`), saltando strings y templates (un `)` dentro de un string
 * no cierra; un `${…}` dentro de un template sí se recorre, porque puede llevar la llamada). -1 si no cierra.
 */
function matchClose(src: string, open: number): number {
  const stack: string[] = [OPEN[src[open]]];
  const tpl: number[] = [];
  for (let i = open + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') {
      for (i++; i < src.length && src[i] !== c && src[i] !== "\n"; i++) if (src[i] === "\\") i++;
      continue;
    }
    if (c === "`" || (c === "}" && tpl.length && tpl[tpl.length - 1] === stack.length)) {
      if (c === "}") {
        tpl.pop();
        stack.pop();
      }
      // Dentro del template hasta el cierre o el próximo `${`.
      for (i++; i < src.length; i++) {
        if (src[i] === "\\") i++;
        else if (src[i] === "`") break;
        else if (src[i] === "$" && src[i + 1] === "{") {
          i++;
          stack.push("}");
          tpl.push(stack.length);
          break;
        }
      }
      continue;
    }
    if (OPEN[c]) stack.push(OPEN[c]);
    else if (c === ")" || c === "}" || c === "]") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** Texto entre los paréntesis de la llamada cuyo `(` está en `open`. */
function argOf(src: string, open: number): string {
  const end = matchClose(src, open);
  return end < 0 ? src.slice(open + 1) : src.slice(open + 1, end);
}

const SOURCES = [...walk(join(ROOT, "lib")), ...walk(join(ROOT, "app"))].map((f) => ({
  rel: relative(ROOT, f).split("\\").join("/"),
  src: stripComments(readFileSync(f, "utf8")),
}));
const sourceOf = (rel: string) => {
  const f = SOURCES.find((s) => s.rel === rel);
  if (!f) throw new Error(`${rel}: no existe`);
  return f.src;
};

// ── Punto 1 ───────────────────────────────────────────────────────────────────────────────────────────────────────

const READ_RE = /\.\s*exercise\s*\.\s*(find\w*|count|aggregate|groupBy)\s*\(/g;
const SQL_RE = /\b(?:FROM|JOIN)\s+"Exercise"/gi;
const GATED_RE = /\bgate\.visibility\b|\bassignableExerciseWhere\s*\(/;

type Read = { kind: "prisma" | "sql"; gated: boolean; arg: string };

/** Lecturas de Exercise de un fuente sin comentarios. El SQL crudo nunca lleva el gate de Prisma: va siempre a la allowlist. */
function exerciseReads(src: string): Read[] {
  const out: Read[] = [];
  for (const m of src.matchAll(READ_RE)) {
    const arg = argOf(src, m.index! + m[0].length - 1);
    out.push({ kind: "prisma", gated: GATED_RE.test(arg), arg });
  }
  for (const m of src.matchAll(SQL_RE)) out.push({ kind: "sql", gated: false, arg: m[0] });
  return out;
}

/** `archivo|kind` → cantidad de lecturas SIN gate. */
function ungatedSites(): Map<string, number> {
  const sites = new Map<string, number>();
  for (const f of SOURCES) {
    for (const r of exerciseReads(f.src)) {
      if (r.gated) continue;
      const k = `${f.rel}|${r.kind}`;
      sites.set(k, (sites.get(k) ?? 0) + 1);
    }
  }
  return sites;
}

type Row = { file: string; kind: "prisma" | "sql"; n: number; reason: string };

/**
 * Estado del 17-nov (INT-W2, árbol de W2 integrado). Cada fila dice POR QUÉ esa lectura no filtra por audiencia. INT-W2
 * sumó la de C-EJP8 (`lib/plan-exercise-refs-internal.ts`: los ids que YA estaban en la plantilla se aceptan aunque el
 * actor no los vea) y regrabó los motivos de imágenes, Archivados y biblioteca con lo que hace W2. Lo que agregue W3 lo
 * regraba su integrador.
 */
const ALLOWLIST: readonly Row[] = [
  {
    file: "lib/exercises.ts",
    kind: "prisma",
    n: 7,
    reason:
      "listExercises (`where` armado arriba con gate.visibility); getExercise relee la versión del propio que ya encontró " +
      "getExerciseCached con gate.visibility; slug único (solo id); updateOwnExercise y archiveOwnExercise (lectura previa, " +
      "CAS fallido, versión nueva, slug): escrituras con ownExerciseGateError; archiveOwnExercise lee ANTES del UPDATE y " +
      "decide visibilidad + veredicto (C-EJP5)",
  },
  {
    file: "lib/exercise-images.ts",
    kind: "prisma",
    n: 2,
    reason: "fotos del ejercicio propio: escrituras con ownExerciseGateError y exerciseManageVerdict en la tx (C-EJP5, EJP-IMG)",
  },
  {
    file: "lib/archived/own-exercise.ts",
    kind: "prisma",
    n: 1,
    reason:
      "restore de Archivados: lectura previa en la tx (visibilidad con canSeeExercise + exerciseManageVerdict, C-EJP9) y " +
      "después el CAS",
  },
  {
    file: "lib/archived/own-exercise.ts",
    kind: "sql",
    n: 2,
    reason: "pestaña Archivados (count y lista): solo id, nombre y quién archivó; desde W2 filtra createdById en `own` (C-EJP9)",
  },
  {
    file: "lib/exercise-audience-internal.ts",
    kind: "sql",
    n: 1,
    reason:
      "privateExerciseBlockersInTx (C-EJP4, EJP-K): ids `AUTHOR` que el viewer NO ve, para nombrar al autor en el " +
      "rechazo de «Volver a compartir»; devuelve id y autor, nunca contenido del ejercicio",
  },
  {
    file: "lib/plan-exercise-refs-internal.ts",
    kind: "prisma",
    n: 1,
    reason:
      "C-EJP8 (EJP-TPL): liveTenantExerciseIdsInTx, solo ids del consultorio sin archivar; la llaman los ids que YA " +
      "estaban en la plantilla (existingExerciseIds, leídos de la fila) y los privados ajenos que ya marcó " +
      "privateExerciseBlockersInTx; nunca nombre ni contenido",
  },
  {
    file: "lib/tenant-export-internal.ts",
    kind: "prisma",
    n: 1,
    reason: "export completo del consultorio: trae todos los propios, privados incluidos (C-EJP11)",
  },
  {
    file: "lib/exercises-admin.ts",
    kind: "prisma",
    n: 7,
    reason: "Plataforma (superadmin, prismaService): catálogo global, `tenantId: null`; un global nunca es privado (CHECK de M37)",
  },
  {
    file: "lib/exercise-media.ts",
    kind: "prisma",
    n: 2,
    reason: "Plataforma (superadmin, prismaService): media del catálogo global",
  },
];

const key = (r: Pick<Row, "file" | "kind">) => `${r.file}|${r.kind}`;

// ── Punto 2 ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** `exercise: true` o `exercise: { select|include …` (también anidado: `exercises: { include: { exercise: true } }`). */
const RELATION_RE = /(?<![\w$.])exercise\s*:\s*(?:true\b|\{\s*(?:select|include)\b)/;

/**
 * Archivos que leen el ejercicio por relación (C-EJP10: NO filtran por audiencia; lo ya usado se sigue viendo en
 * sesión, compartidos, portal y `/e/<code>`). Residual sin cubrir (lo mira ZA con grep): el valor en una constante
 * (`exercise: EX_SELECT`) y el `include` armado en una variable.
 */
const RELATION_FILES: readonly string[] = [
  "lib/diagnosis-internal.ts",
  "lib/diagnosis.ts",
  "lib/exercise-images.ts",
  "lib/exercise-media.ts",
  "lib/patient-exercise-shares-internal.ts",
  "lib/patient-exercise-shares.ts",
  "lib/patients-types.ts",
  "lib/portal-exercises-internal.ts",
  "lib/public-exercise-link-internal.ts",
  "lib/sessions.ts",
];

// ── Punto 3 ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Llamadas a `resolveCapabilities(` (no su declaración) con su argumento. */
function capabilityCalls(src: string): string[] {
  return [...src.matchAll(/(?<!function\s*)\bresolveCapabilities\s*\(/g)].map((m) => argOf(src, m.index! + m[0].length - 1));
}

// ── Punto 4 ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Argumentos de nivel superior de una llamada (separa por comas fuera de paréntesis, llaves, corchetes y strings). */
function topLevelArgs(arg: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < arg.length; i++) {
    const c = arg[i];
    if (OPEN[c] || c === "'" || c === '"' || c === "`") {
      if (c === "'" || c === '"' || c === "`") {
        // Un template de nivel superior se salta hasta su cierre (alcanza para separar argumentos).
        for (i++; i < arg.length && arg[i] !== c; i++) if (arg[i] === "\\") i++;
      } else {
        const end = matchClose(arg, i);
        i = end < 0 ? arg.length : end;
      }
    } else if (c === ",") {
      parts.push(arg.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = arg.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

type Cache = { fetcherUsesVisibility: boolean; keyArg: string; keyHasViewer: boolean; tagsHaveExercises: boolean };

/** Cada `unstable_cache(` de un fuente: si el fetcher usa `gate.visibility` y si la clave lleva `gate.viewerKey`. */
function cacheSites(src: string): Cache[] {
  return [...src.matchAll(/\bunstable_cache\s*\(/g)].map((m) => {
    const [fetcher = "", keyArg = "", optsArg = ""] = topLevelArgs(argOf(src, m.index! + m[0].length - 1));
    // La clave puede llevar el viewer directo o por una constante (`const gateKey = JSON.stringify({ …, v: gate.viewerKey })`).
    const viaConst = [...keyArg.matchAll(/\b([A-Za-z_]\w*)\b/g)].some(([, id]) => {
      const decl = new RegExp(`\\b(?:const|let)\\s+${id}\\b[^=]*=`).exec(src);
      if (!decl) return false;
      const rest = src.slice(decl.index + decl[0].length);
      const stmtEnd = rest.search(/;\s*\n/);
      return /\bgate\.viewerKey\b/.test(stmtEnd < 0 ? rest : rest.slice(0, stmtEnd));
    });
    return {
      // INT-W1 (W1-REV-2): `assignableExerciseWhere(` también depende del viewer desde M37 (diagnosis:catalog).
      fetcherUsesVisibility: /\bgate\.visibility\b|\bassignableExerciseWhere\s*\(/.test(fetcher),
      keyArg,
      keyHasViewer: /\bgate\.viewerKey\b/.test(keyArg) || viaConst,
      // ZF1 de CF6a (ZA-1): el tag que vacían las escrituras de un propio (alta, edición/audiencia, archivar, restaurar,
      // imágenes): `exercises(tenantId)`, o `exerciseFacets(tenantId)` para las facetas (se vacía en los mismos lugares
      // salvo imágenes, que no cambian facetas).
      tagsHaveExercises: /\bcacheTags\.(?:exercises|exerciseFacets)\s*\(/.test(optsArg),
    };
  });
}

// ── Punto 5 ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Inicio de cada declaración de nivel superior (función, const, let): los límites del «cuerpo que rodea» una llamada. */
function topLevelStarts(src: string): number[] {
  return [...src.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\b|const\b|let\b)/gm)].map((m) => m.index!);
}

/** Rangos `[desde, hasta)` de los valores `where:` / `select:` / `include:` (lecturas y filtros, no escrituras). */
function readOnlyRanges(body: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of body.matchAll(/\b(?:where|select|include)\s*:\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const end = matchClose(body, open);
    out.push([open, end < 0 ? body.length : end]);
  }
  return out;
}

/**
 * Escrituras de `createdById` en el cuerpo de nivel superior que contiene cada `.exercise.update(` / `.updateMany(`:
 * una clave `createdById:` fuera de un `where`/`select`/`include` (cubre `data: { … }` y el objeto que se copia a `data`
 * en otra línea, como el `next` de updateOwnExercise), una asignación `x.createdById =` o `x["createdById"] =`.
 * Residual sin cubrir (lo mira ZA con grep): un helper de OTRA función que arme el `data`.
 */
function createdByIdWrites(rel: string, src: string): string[] {
  const out: string[] = [];
  const starts = topLevelStarts(src);
  for (const m of src.matchAll(/\.\s*exercise\s*\.\s*(update|updateMany)\s*\(/g)) {
    const at = m.index!;
    const from = starts.filter((s) => s <= at).pop() ?? 0;
    const to = starts.find((s) => s > at) ?? src.length;
    const body = src.slice(from, to);
    const ranges = readOnlyRanges(body);
    const inRead = (i: number) => ranges.some(([a, b]) => i > a && i < b);
    for (const k of body.matchAll(/(?<![\w$.])createdById\s*:/g)) {
      if (!inRead(k.index!)) out.push(`${rel}: clave createdById en ${m[1]}`);
    }
    for (const k of body.matchAll(/(?:\.\s*createdById|\[\s*["'`]createdById["'`]\s*\])\s*=(?!=)/g)) {
      out.push(`${rel}: asignación «${k[0].trim()}» en ${m[1]}`);
    }
  }
  return out;
}

describe("[CF6-EJP-G] C-EJP12: ninguna lectura de Exercise se saltea la visibilidad por usuario", () => {
  it("[CF6-EJP-G0] los escáneres ven lo que tienen que ver y saltan comentarios y strings", () => {
    const src = stripComments(
      [
        "// tx.exercise.findMany({})",
        "/* await tx.exercise.count({}) */",
        "const a = 'image/*'; await tx.exercise",
        "  .findFirst({ where: { AND: [{ id }, gate.visibility] }, select: { name: true } });",
        "await prisma.exercise.count({ where: { tenantId, note: ')' } });",
        "await tx.exercise.findMany({ where: { AND: [{ id: { in: ids } }, assignableExerciseWhere(gate)] } });",
        "await tx.$queryRaw`SELECT 1 FROM \"Exercise\" e JOIN \"ExerciseImage\" i ON true WHERE x = ${f(1)}`;",
        "await tx.exerciseImage.findMany({});",
      ].join("\n"),
    );
    expect(exerciseReads(src).map((r) => `${r.kind}:${r.gated}`)).toEqual([
      "prisma:true",
      "prisma:false",
      "prisma:true",
      "sql:false",
    ]);
    expect(RELATION_RE.test("include: { exercise: true }")).toBe(true);
    expect(RELATION_RE.test("select: {\n  exercise: {\n    select: { name: true } } }")).toBe(true);
    expect(RELATION_RE.test("where: { exercise: { tenantId: null } }")).toBe(false);
    expect(RELATION_RE.test("id: `exercise:${e.id}`")).toBe(false);
    expect(capabilityCalls("export function resolveCapabilities(a) {}\nconst g = resolveCapabilities(p, t, v, o, exerciseViewerOf(actor, m));")).toEqual([
      "p, t, v, o, exerciseViewerOf(actor, m)",
    ]);
    expect(
      cacheSites(
        [
          "const gateKey = JSON.stringify({ p: t, v: gate.viewerKey });",
          "const a = unstable_cache(async () => f({ where: gate.visibility }), [\"x\", gateKey], { revalidate: 1 });",
          "const b = unstable_cache(async (s) => f({ where: { AND: [gate.visibility, { s }] } }), [\"y\", s], {});",
        ].join("\n"),
      ).map((c) => `${c.fetcherUsesVisibility}:${c.keyHasViewer}`),
    ).toEqual(["true:true", "true:false"]);
    expect(
      createdByIdWrites(
        "x.ts",
        [
          "export async function upd() {",
          "  const cur = await tx.exercise.findFirst({ where: { id, createdById: uid }, select: { createdById: true } });",
          "  const next = { name, createdById: other };",
          "  data.createdById = uid;",
          "  if (cur.createdById === uid) {}",
          "  await tx.exercise.updateMany({ where: { id, createdById: uid }, data });",
          "}",
          "export async function crear() { await tx.exercise.create({ data: { createdById: uid } }); }",
        ].join("\n"),
      ),
    ).toEqual(["x.ts: clave createdById en updateMany", "x.ts: asignación «.createdById =» en updateMany"]);
  });

  it("[CF6-EJP-G1] toda lectura de Exercise lleva gate.visibility / assignableExerciseWhere o está en la allowlist (ratchet)", () => {
    for (const r of ALLOWLIST) {
      expect(r.reason.length, `${key(r)}: sin motivo`).toBeGreaterThan(0);
      expect(r.n, `${key(r)}: n`).toBeGreaterThan(0);
    }
    const allowed = new Map(ALLOWLIST.map((r) => [key(r), r]));
    expect(allowed.size, "filas repetidas en la allowlist").toBe(ALLOWLIST.length);
    const found = ungatedSites();
    const unexpected = [...found].filter(([k, n]) => allowed.get(k)?.n !== n);
    expect(unexpected.map(([k, n]) => `${k} ×${n} (allowlist ×${allowed.get(k)?.n ?? 0})`)).toEqual([]);
    const stale = ALLOWLIST.filter((r) => !found.has(key(r)));
    expect(stale.map(key)).toEqual([]);
    // El escáner no está ciego: hoy hay lecturas con gate en la biblioteca, la búsqueda, favoritos, sesiones y planes.
    const gated = SOURCES.flatMap((f) => exerciseReads(f.src).filter((r) => r.gated).map(() => f.rel));
    expect([...new Set(gated)]).toEqual(
      expect.arrayContaining([
        "lib/exercises.ts",
        "lib/search.ts",
        "lib/favourites.ts",
        "lib/sessions.ts",
        "lib/plan-templates.ts",
        "lib/patient-exercise-shares.ts",
        "lib/plans-engine-internal.ts",
        "lib/diagnosis-internal.ts",
      ]),
    );
  });

  it("[CF6-EJP-G2] los archivos que leen `exercise:` por relación son exactamente la lista congelada", () => {
    const found = SOURCES.filter((f) => RELATION_RE.test(f.src)).map((f) => f.rel).sort();
    expect(found).toEqual([...RELATION_FILES].sort());
  });

  it("[CF6-EJP-G3a] resolveCapabilities( fuera de lib/plan-gating.ts solo en lib/plans-engine-internal.ts", () => {
    const callers = SOURCES.filter((f) => f.rel !== "lib/plan-gating.ts" && capabilityCalls(f.src).length > 0).map((f) => f.rel);
    expect(callers).toEqual(["lib/plans-engine-internal.ts"]);
  });

  // C-EJP8: `resolveCapabilities(…, exerciseViewerOf(actor, actor.membership))` (EJP-TPL, W2). Nació `it.fails` en W1;
  // lo dio vuelta INT-W2.
  it("[CF6-EJP-G3] la llamada de plans-engine-internal pasa exerciseViewerOf( (sin viewer = default cerrado)", () => {
    const calls = capabilityCalls(sourceOf("lib/plans-engine-internal.ts"));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((a) => !/\bexerciseViewerOf\s*\(/.test(a))).toEqual([]);
  });

  it("[CF6-EJP-G4a] el escáner encuentra los unstable_cache de lib/exercises.ts que usan gate.visibility", () => {
    const sites = cacheSites(sourceOf("lib/exercises.ts")).filter((c) => c.fetcherUsesVisibility);
    // getExerciseCached (detalle por slug) y loadFilterFacets (facetas): C-EJP6.
    expect(sites.length).toBeGreaterThanOrEqual(2);
    for (const c of sites) expect(c.keyArg, "clave sin parsear").toMatch(/^\[/);
  });

  // C-EJP6: las claves de getExerciseCached y loadFilterFacets llevan `gate.viewerKey` (EJP-EX, W2). Nació `it.fails` en
  // W1; lo dio vuelta INT-W2.
  it("[CF6-EJP-G4] todo unstable_cache de lib/exercises.ts con gate.visibility lleva gate.viewerKey en la clave", () => {
    const bad = cacheSites(sourceOf("lib/exercises.ts")).filter((c) => c.fetcherUsesVisibility && !c.keyHasViewer);
    expect(bad.map((c) => c.keyArg)).toEqual([]);
  });

  // INT-W1 (W1-REV-2): el punto 4 para el resto de lib/ y app/ (lib/exercises.ts es de G4). Hoy el
  // único otro es `diagnosis:catalog` (lib/diagnosis.ts), que ya lleva `gate.viewerKey`.
  it("[CF6-EJP-G4b] todo unstable_cache fuera de lib/exercises.ts con gate.visibility o assignableExerciseWhere( lleva gate.viewerKey", () => {
    const sites = SOURCES.filter((f) => f.rel !== "lib/exercises.ts").flatMap((f) =>
      cacheSites(f.src)
        .filter((c) => c.fetcherUsesVisibility)
        .map((c) => ({ rel: f.rel, ...c })),
    );
    // El escáner no está ciego: encuentra el catálogo del diagnóstico.
    expect(sites.map((s) => s.rel)).toContain("lib/diagnosis.ts");
    expect(sites.filter((s) => !s.keyHasViewer).map((s) => `${s.rel}: ${s.keyArg}`)).toEqual([]);
  });

  // ZF1 de CF6a (ZA-1 = W2-REV-4): la clave por viewer separa slots pero NO vacía el que otro viewer ya llenó. Si el
  // autor pasa un propio a «Solo yo» o lo archiva, el slot `u:<B>` le seguía sirviendo a B nombre, instrucciones y cues
  // hasta el TTL: `diagnosis:catalog` tenía solo `[catalog, anatomy]`. Todo cache cuyo fetcher depende de la visibilidad
  // de ejercicios tiene que llevar el tag que vacían las escrituras del propio. La prueba de comportamiento es
  // `[CF6-ZF1-1]` (tests/integration/cf6-ejp-ex.test.ts).
  it("[CF6-ZF1-2] todo unstable_cache con gate.visibility o assignableExerciseWhere( lleva cacheTags.exercises( en sus tags", () => {
    const sites = SOURCES.flatMap((f) =>
      cacheSites(f.src)
        .filter((c) => c.fetcherUsesVisibility)
        .map((c) => ({ rel: f.rel, ...c })),
    );
    // El escáner no está ciego: detalle y facetas de la biblioteca y el catálogo del diagnóstico.
    expect(sites.map((s) => s.rel)).toEqual(expect.arrayContaining(["lib/exercises.ts", "lib/diagnosis.ts"]));
    expect(sites.length).toBeGreaterThanOrEqual(3);
    expect(sites.filter((s) => !s.tagsHaveExercises).map((s) => `${s.rel}: ${s.keyArg}`)).toEqual([]);
    // El escáner lee el tercer argumento (las opciones), no el fetcher ni la clave.
    expect(
      cacheSites(
        [
          "const a = unstable_cache(async () => f({ where: gate.visibility }), [\"x\"], { tags: [cacheTags.exercises(t)] });",
          "const b = unstable_cache(async () => f({ where: assignableExerciseWhere(gate) }), [\"exercises\"], { tags: [cacheTags.catalog()] });",
        ].join("\n"),
      ).map((c) => c.tagsHaveExercises),
    ).toEqual([true, false]);
  });

  it("[CF6-EJP-G5] createdById no se escribe en ningún update/updateMany de exercise", () => {
    const writers = SOURCES.filter((f) => /\.\s*exercise\s*\.\s*(?:update|updateMany)\s*\(/.test(f.src));
    // El escáner no está ciego: hoy editan Exercise la biblioteca, Archivados y Plataforma.
    expect(writers.map((f) => f.rel)).toEqual(
      expect.arrayContaining(["lib/archived/own-exercise.ts", "lib/exercises-admin.ts", "lib/exercises.ts"]),
    );
    expect(writers.flatMap((f) => createdByIdWrites(f.rel, f.src))).toEqual([]);
  });
});

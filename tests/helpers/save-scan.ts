/**
 * CF5-A (§32, diseño UX §1e) · scanner de los dos ratchets del guardado. Solo bajan: el conteo del árbol se compara
 * con `tests/unit/cf5-save-ratchets.baseline.json` y cada sesión de CF5b deja SUS archivos en cero con
 * `saveOffenders(archivos)` en su propio `tests/unit/cf5-<x>-zero.test.ts` (así nadie edita una lista compartida).
 *
 * Por qué existen:
 * - `unguardedTransitions`: en el cliente corre el React canary que trae Next (18.3.0-canary). Un throw adentro de
 *   `start(async () => …)` NO es silencioso: React lo convierte en un thenable rechazado, `useThenable` lo tira
 *   durante el render y el error boundary de `(app)` muestra «Algo salió mal» (se pierde el formulario sin guardar).
 *   Se cuenta todo `start*(async` sin un `try` en las líneas siguientes. El arreglo es `useSaveAction`
 *   (`hooks/use-save-action.ts`), que corre la action adentro de `runSave` (no tira nunca).
 * - `primaryActionWithoutBusy`: un botón principal deshabilitado mientras guarda pero sin `busy` se ve igual que «no
 *   se puede» (opacidad 0,5, sin texto ni `aria-busy`): el usuario cree que no tocó nada y vuelve a hacer clic.
 *
 * Escapes (con el porqué después de los dos puntos, como `claim-ok`):
 * - `// save-ok: <motivo>` en la línea del `start*(async` o en las 2 de arriba (p. ej. una lectura que no escribe, o un
 *   cuerpo que ya atrapa todo en una función aparte).
 * - `// busy-ok: <motivo>` (o `{/* busy-ok: … *\/}`) en las 2 líneas de arriba del `<Button` o dentro del tag.
 *
 * Es texto, no un AST: alcanza para un ratchet que solo tiene que no subir. Los falsos positivos se marcan con el
 * escape; los falsos negativos (un `try` que no envuelve el await) no los ve nadie: por eso la regla de AGENTS §5 es
 * «toda escritura del cliente pasa por `useSaveAction`», no «poné un try».
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export type ScanFile = { rel: string; text: string };
export type SaveOffender = { rel: string; line: number; kind: "unguardedTransition" | "primaryActionWithoutBusy"; snippet: string };

const ROOT = process.cwd();
const DIRS = ["app", "components"];
const EXT = /\.tsx?$/;

function walk(dir: string, out: string[]) {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
}

/** Todo `app/**` y `components/**` (.ts/.tsx). */
export function loadSaveScanFiles(root: string = ROOT): ScanFile[] {
  const paths: string[] = [];
  for (const d of DIRS) walk(join(root, d), paths);
  return paths.map((p) => ({ rel: relative(root, p).split(sep).join("/"), text: readFileSync(p, "utf8") }));
}

/** Archivos puntuales (rutas relativas al repo), para los `cf5-<x>-zero` de cada sesión. */
export function loadScanFiles(rels: readonly string[], root: string = ROOT): ScanFile[] {
  return rels.map((rel) => ({ rel, text: readFileSync(join(root, rel), "utf8") }));
}

// ── unguardedTransitions ────────────────────────────────────────────────────────────────────────────────────────

/** `start(async`, `startTransition(async`, `startSave(async`… (cualquier `start*` de un `useTransition`). */
const START_ASYNC = /\bstart[A-Za-z0-9_]*\(\s*async\b/g;
/** Cuántas líneas DESPUÉS de la del `start*(async` se busca el `try` (diseño §0: «en las 2 líneas siguientes»). */
const TRY_WINDOW = 2;
const TRY = /\btry\s*\{/;

export function unguardedTransitionOffenders(files: readonly ScanFile[]): SaveOffender[] {
  const out: SaveOffender[] = [];
  for (const f of files) {
    const lines = f.text.split("\n");
    lines.forEach((line, i) => {
      START_ASYNC.lastIndex = 0;
      const hits = line.match(START_ASYNC)?.length ?? 0;
      if (hits === 0) return;
      const escaped = lines.slice(Math.max(0, i - 2), i + 1).some((l) => l.includes("save-ok:"));
      if (escaped) return;
      // El `try` tiene que estar DESPUÉS del `start*(async` (mismo renglón tras el match, o las 2 siguientes).
      const sameLineRest = line.slice(line.search(/\bstart[A-Za-z0-9_]*\(\s*async\b/));
      const guarded = TRY.test(sameLineRest) || lines.slice(i + 1, i + 1 + TRY_WINDOW).some((l) => TRY.test(l));
      if (guarded) return;
      for (let h = 0; h < hits; h++) out.push({ rel: f.rel, line: i + 1, kind: "unguardedTransition", snippet: line.trim() });
    });
  }
  return out;
}

export function unguardedTransitions(files: readonly ScanFile[]): number {
  return unguardedTransitionOffenders(files).length;
}

// ── primaryActionWithoutBusy ────────────────────────────────────────────────────────────────────────────────────

/**
 * Lee un tag `<Button …>` desde `start` (índice del `<`) hasta su `>` de cierre, contando llaves (un `>` adentro de
 * `{a > b}` o de `() => …` no cierra) y saltando strings. Devuelve el texto del tag o null si no cierra.
 */
export function readJsxOpenTag(text: string, start: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    // Comentarios (`{/* no se puede */}`, `// …` dentro de un handler): un apóstrofo ahí no abre un string.
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "/" && depth > 0) {
      const end = text.indexOf("\n", i);
      if (end < 0) return null;
      i = end;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      // Fuera de llaves, en JSX solo hay atributos con comillas dobles/simples; adentro, strings JS.
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/** El valor de `attr={…}` (con llaves balanceadas) o `attr="…"`, o undefined si el tag no lo tiene. */
export function jsxAttr(tag: string, attr: string): string | undefined {
  const re = new RegExp(`(?:^|[\\s{])${attr.replace(/[-]/g, "\\-")}=`, "g");
  const m = re.exec(tag);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  const c = tag[i];
  if (c === '"' || c === "'") {
    const end = tag.indexOf(c, i + 1);
    return end < 0 ? undefined : tag.slice(i + 1, end);
  }
  if (c !== "{") return undefined;
  let depth = 0;
  const from = i;
  for (; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}" && --depth === 0) return tag.slice(from + 1, i);
  }
  return undefined;
}

/** Flags que significan «está guardando/enviando» (no «no se puede»: `!dirty`, `!valid`, `!canEdit` no cuentan). */
const PENDING_FLAG = /pending|saving|busy|submitting/i;
const PRIMARY_VARIANT = /["'](primary|lime|dark)["']/;
const BUTTON_OPEN = /<Button(?=[\s>/])/g;

/** El tag sin el contenido de sus `{…}` (para buscar atributos booleanos cortos sin confundirlos con expresiones). */
function stripBraces(tag: string): string {
  let depth = 0;
  let out = "";
  for (const c of tag) {
    if (c === "{") depth++;
    if (depth === 0) out += c;
    if (c === "}") depth = Math.max(0, depth - 1);
  }
  return out;
}

function isPrimaryOrSubmit(tag: string): boolean {
  const type = jsxAttr(tag, "type");
  if (type !== undefined && /submit/.test(type)) return true;
  const variant = jsxAttr(tag, "variant");
  if (variant === undefined) return true; // sin variant = primary (default de `Button`)
  // `variant="lime"` → el valor viene sin comillas; `variant={x ? "primary" : "ghost"}` → con comillas.
  return /^(primary|lime|dark)$/.test(variant) || PRIMARY_VARIANT.test(variant);
}

export function primaryActionWithoutBusyOffenders(files: readonly ScanFile[]): SaveOffender[] {
  const out: SaveOffender[] = [];
  for (const f of files) {
    if (!f.rel.endsWith(".tsx")) continue;
    const text = f.text;
    BUTTON_OPEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = BUTTON_OPEN.exec(text))) {
      const tag = readJsxOpenTag(text, m.index);
      if (!tag) continue;
      const disabled = jsxAttr(tag, "disabled");
      if (disabled === undefined || !PENDING_FLAG.test(disabled)) continue;
      if (!isPrimaryOrSubmit(tag)) continue;
      if (jsxAttr(tag, "busy") !== undefined || jsxAttr(tag, "aria-busy") !== undefined) continue;
      if (/\s(aria-)?busy(?=[\s/>])/.test(stripBraces(tag))) continue; // `<Button busy …>` (booleano corto)
      const lineNo = text.slice(0, m.index).split("\n").length;
      const lines = text.split("\n");
      const above = lines.slice(Math.max(0, lineNo - 3), lineNo - 1);
      if (tag.includes("busy-ok:") || above.some((l) => l.includes("busy-ok:"))) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "primaryActionWithoutBusy", snippet: tag.split("\n")[0].trim() });
    }
  }
  return out;
}

export function primaryActionWithoutBusy(files: readonly ScanFile[]): number {
  return primaryActionWithoutBusyOffenders(files).length;
}

/** Todo lo que los dos ratchets marcan en esos archivos (vacío = la sesión dejó sus archivos en cero). */
export function saveOffenders(files: readonly ScanFile[]): SaveOffender[] {
  return [...unguardedTransitionOffenders(files), ...primaryActionWithoutBusyOffenders(files)];
}

/** Para el mensaje de un test: una línea por caso, `archivo:línea · tipo · fragmento`. */
export function formatOffenders(list: readonly SaveOffender[]): string {
  return list.map((o) => `${o.rel}:${o.line} · ${o.kind} · ${o.snippet}`).join("\n");
}

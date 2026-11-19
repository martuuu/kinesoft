/**
 * GA · LOAD-RT (§38, relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §2 y §4.7) · escáneres de los siete
 * ratchets del estado de carga. Solo bajan: el conteo del árbol se compara con `tests/unit/ga-load-ratchets.baseline.json`
 * y cada sesión de adopción (W2) deja SUS archivos en cero con `loadOffenders(loadScanFiles([...]))`.
 *
 * Por qué existen: el guardado ya está resuelto (CF5: 0/0), pero casi todo lo que NO es guardar no da señal y la app
 * parece colgada (relevamiento §0). CF5 `primaryActionWithoutBusy` solo miraba `<Button>` primario/lime/dark/submit
 * (`save-scan.ts`): no veía secundarios, `<button>` crudos ni navegaciones. Estos siete cubren ese punto ciego.
 *
 * 1. `actionWithoutBusy`: `<Button>`/`<button>` de CUALQUIER variante que hace trabajo y está deshabilitado por un flag de
 *    «en vuelo» (o llama `.run(` en su `onClick`, o su `onClick` es un handler NOMBRADO local que escribe: `save.run`,
 *    `runStepUp`/`runPlatform`, o una action importada de un módulo `"use server"`) sin `busy`/`aria-busy`. El caso del
 *    handler nombrado cuenta aunque el botón no esté deshabilitado (`<Button variant="ghost" onClick={handleSave}>`): es
 *    el que más se escapaba (revisor de la corrida 3, B2). Más preciso que la heurística del relevamiento
 *    (~20 falsos positivos en 2.b): NO cuenta los acompañantes («Cancelar», «Cerrar», «Volver», «Descartar» local) cuyo
 *    handler no dispara trabajo: deshabilitarlos mientras el otro guarda es «no se puede», y está bien que se vean así.
 * 2. `rawRouterNav`: `router.push(`/`router.replace(` fuera de `hooks/use-navigate.ts` (que pone la transición y la señal
 *    global), y también el destructurado `const { push } = useRouter()` (o `{ replace: go }`) seguido de `push(`. Sin
 *    comentarios: un `router.push` en un JSDoc no navega.
 * 3. `navAfterSave`: `router.push|replace` que corre DESPUÉS de una escritura del mismo flujo (`.run(`, `runStepUp(`,
 *    `runPlatform(`, `await <action>(`) visible en su alcance: el «Guardando…» se apaga antes de que llegue la página.
 *    El arreglo es `navigateTo` de `useSaveAction` (§4.4). Cuenta también en (2): son reglas distintas.
 * 4. `serverFormWithoutPending`: `<form action={fn}>` con server action (archivo server, o action importada de un
 *    módulo `"use server"`) cuyo cuerpo no monta un componente con `useFormStatus` (el conjunto se calcula del árbol:
 *    `AuthSubmit`, y el `SubmitButton` de W1 en cuanto exista). Un form con `method=` es nativo (POST a una ruta) y lo
 *    cubre el script global de navegación: no cuenta acá.
 * 5. `nativeGetForm`: `<form>` GET nativo (`method="get"`, o sin `method` con `action` texto, o sin `action` ni
 *    `onSubmit`): recarga el documento entero.
 * 6. `downloadWithoutBusy`: `<a|Link|ButtonLink … download>` o con `href` a `/api/…export|reporte|.csv|.xlsx|.ics`, y
 *    `window.open(`/`location.assign(`/`location.href =` a `/api/…`. El arreglo es `DownloadButton` (§4.5).
 * 7. `pageWithoutLoading`: `page.tsx` de `(app)`, `(platform)`, portal, `cuenta` y `onboarding` sin `loading.tsx` propio
 *    ni heredado CON FORMA. Heredado sin forma = el `loading.tsx` más cercano está arriba de un segmento dinámico
 *    (`[id]`, `[slug]`…): el detalle muestra el esqueleto de la lista (relevamiento §3).
 *
 * Escape único (con el porqué después de los dos puntos, como `save-ok`/`busy-ok`): `// load-ok: <motivo>` (o
 * `{/* load-ok: … *\/}` en JSX) en la línea del caso o en la INMEDIATA de arriba (o dentro del tag JSX). Solo una: con
 * dos, un escape podía eximir también al caso de abajo del que lo llevaba (revisor de la corrida 3, B2). Para (7) va en
 * las primeras 15 líneas del `page.tsx` (p. ej. «load-ok: notFound() en el stream da React #310, AUDIT:3491»).
 *
 * Es texto, no un AST: alcanza para un ratchet que solo tiene que no subir. Los falsos positivos se marcan con el escape.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { jsxAttr, readJsxOpenTag, type ScanFile } from "./save-scan";

export type { ScanFile } from "./save-scan";

export type LoadKind =
  | "actionWithoutBusy"
  | "rawRouterNav"
  | "navAfterSave"
  | "serverFormWithoutPending"
  | "nativeGetForm"
  | "downloadWithoutBusy"
  | "pageWithoutLoading";

export const LOAD_KINDS: readonly LoadKind[] = [
  "actionWithoutBusy",
  "rawRouterNav",
  "navAfterSave",
  "serverFormWithoutPending",
  "nativeGetForm",
  "downloadWithoutBusy",
  "pageWithoutLoading",
];

export type LoadOffender = { rel: string; line: number; kind: LoadKind; snippet: string };

const ROOT = process.cwd();
const DIRS = ["app", "components", "hooks"];
const EXT = /\.tsx?$/;
const ESCAPE = "load-ok:";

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

/** Todo `app/**`, `components/**` y `hooks/**` (.ts/.tsx). */
export function loadLoadScanFiles(root: string = ROOT): ScanFile[] {
  const paths: string[] = [];
  for (const d of DIRS) walk(join(root, d), paths);
  return paths.map((p) => ({ rel: relative(root, p).split(sep).join("/"), text: readFileSync(p, "utf8") }));
}

/** Archivos puntuales (rutas relativas al repo), para los `ga-load-<x>-zero` de cada sesión de adopción. */
export function loadScanFiles(rels: readonly string[], root: string = ROOT): ScanFile[] {
  return rels.map((rel) => ({ rel, text: readFileSync(join(root, rel), "utf8") }));
}

// ── utilidades ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * El texto con los comentarios (`// …`, `/* … *\/`) cambiados por espacios, conservando largo y saltos de línea (los
 * índices y números de línea siguen valiendo contra el original). Respeta strings y template literals; una `//` dentro
 * de un string (`"https://…"`) no es comentario. Las regex literales no se distinguen (no hay casos que importen).
 */
export function maskComments(text: string): string {
  const out = text.split("");
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote || (c === "\n" && quote !== "`")) quote = null;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      // `://` de una URL en texto JSX (fuera de comillas) no es comentario.
      if (i > 0 && text[i - 1] === ":") continue;
      let j = i;
      while (j < text.length && text[j] !== "\n") out[j++] = " ";
      i = j - 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (let j = i; j < stop; j++) if (text[j] !== "\n") out[j] = " ";
      i = stop - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      // Un apóstrofo en texto JSX («it's») abriría un string falso: solo cuenta si cierra en la misma línea.
      if (c !== "`") {
        const nl = text.indexOf("\n", i + 1);
        const close = text.indexOf(c, i + 1);
        if (close < 0 || (nl >= 0 && close > nl)) continue;
      }
      quote = c;
    }
  }
  return out.join("");
}

function lineOf(text: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** ¿Hay `load-ok:` en la línea `lineNo` (1-based), en la inmediata de arriba o dentro de `extra` (el tag)? */
function escaped(lines: readonly string[], lineNo: number, extra = ""): boolean {
  if (extra.includes(ESCAPE)) return true;
  return lines.slice(Math.max(0, lineNo - 2), lineNo).some((l) => l.includes(ESCAPE));
}

/** El tag sin el contenido de sus `{…}` (para atributos booleanos cortos: `<Button busy>`). */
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

function hasBoolAttr(tag: string, attr: string): boolean {
  return new RegExp(`\\s${attr}(?=[\\s/>])`).test(stripBraces(tag));
}

function hasAttr(tag: string, attr: string): boolean {
  return jsxAttr(tag, attr) !== undefined || hasBoolAttr(tag, attr);
}

/** ¿El atributo es texto (`a="…"`, `a={"…"}`, ``a={`…`}``)? `jsxAttr` devuelve el valor sin comillas y no lo distingue. */
function attrIsText(tag: string, attr: string): boolean {
  return new RegExp(`(?:^|[\\s{])${attr}=(?:["']|\\{\\s*["'\`])`).test(tag);
}

function isClientFile(text: string): boolean {
  return /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(text);
}

function isServerActionModule(text: string): boolean {
  return /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use server["']/.test(text);
}

/** Desde `start` (índice de una `{`), el bloque balanceado hasta su `}` (o hasta `max` caracteres). */
function balancedBlock(text: string, start: number, max = 6000): string {
  let depth = 0;
  for (let i = start; i < text.length && i < start + max; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start, start + max);
}

// ── 1 · actionWithoutBusy ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Flags de «en vuelo» (no de «no se puede»: `!dirty`, `!valid`, `readOnly` solos no cuentan). Más amplio que el de CF5
 * (`pending|saving|busy|submitting`): el relevamiento encontró `committing`, `sending`, `uploading`, `inviting`,
 * `revoking`… en botones de acción. `isBusy(` matchea por `busy`.
 */
export const LOAD_PENDING_FLAG =
  /pending|saving|busy|submitting|committing|sending|uploading|loading|inviting|confirming|deleting|removing|revoking|creating|working|navigating|processing|exporting|importing|generating|connecting|refreshing|retrying|sharing|unsharing|archiving|restoring/i;

const BUTTON_OPEN = /<(Button|button)(?=[\s>/])/g;
/**
 * Un `run` de los hooks de guardado (`save.run(`, `saver.run(`, `photoSave.run(`, `undo.run(`, `o.run(` de los helpers
 * que reciben el hook, `api.run(` de la Sala). No `it.run()` de la barra del editor de HC (formato local).
 */
const SAVE_RUN = /\b(?:\w*(?:save|Save|undo)\w*|o|api|current)\s*\.run\(/;
/** Lo que dispara trabajo en un handler: un `run` de los hooks, un `await`, una transición, un `fetch`, una action. */
const WORK = new RegExp(SAVE_RUN.source + "|" + /\brun[A-Z]\w*\(|\bawait\s+(?!(?:confirm|ask)\w*\(|import\(|\(?\s*confirm)|\bstart[A-Za-z0-9_]*\(|\bfetch\(|\.then\(|\b\w+Action\(|\bmutate\(/.source);
/** Nombre de handler de un acompañante (`requestClose`, `onCollectCancel`, `openCreate`): abrir o cerrar no es trabajo. */
const COMPANION_NAME = /close|cancel|dismiss|goBack|onBack|hide|reset|discard|revert|open|toggle|expand|collapse/i;
/** Vocabulario de un acompañante en el handler o en la etiqueta visible («Cancelar», «Cerrar», «Descartar»…). */
const COMPANION = /\b(on)?(close|cancel|dismiss|back|hide|exit|reset|discard|revert)\w*|set\w*Open\(\s*false\s*\)|cancelar|cerrar|volver|atrás|descartar|seguir editando/i;

/** El cuerpo de un handler local `const name = …` / `function name(…)` (para ver si dispara trabajo), o null. */
function localHandlerBody(text: string, name: string): string | null {
  const re = new RegExp(`(?:const|let|function)\\s+${name.replace(/[$]/g, "\\$")}\\b`);
  const m = re.exec(text);
  if (!m) return null;
  const from = m.index;
  const brace = text.indexOf("{", from);
  const semi = text.indexOf(";\n", from);
  // `const go = () => save.run(…);` (cuerpo de expresión, sin llaves antes del `;`).
  if (semi >= 0 && (brace < 0 || semi < brace)) return text.slice(from, semi);
  if (brace < 0) return null;
  return text.slice(from, brace) + balancedBlock(text, brace);
}

/** El texto entre el `>` del tag y su `</Button>`/`</button>` (la etiqueta visible o su expresión). */
function buttonLabel(text: string, tagEnd: number, el: string): string {
  const close = text.indexOf(`</${el}>`, tagEnd);
  return close < 0 ? "" : text.slice(tagEnd, Math.min(close, tagEnd + 400));
}

/** Palabras que siguen a un `(` sin ser llamadas a funciones. */
const NOT_CALL = /^(async|function|if|for|while|switch|catch|return|typeof|await|new|super|import)$/;
/** Métodos de objetos que no son trabajo (DOM, colecciones, strings, toasts, portapapeles). */
const LOCAL_MEMBER = /^(click|focus|select|blur|preventDefault|stopPropagation|scrollIntoView|current|map|filter|find|some|every|includes|trim|slice|split|join|push|concat|toString|has|get|set|delete|add|info|success|warning|error|log|writeText|replace|toLowerCase|toUpperCase|startsWith|endsWith|indexOf|keys|values|entries|from|assign|stringify|parse|max|min|round|floor|ceil|now)$/;

function callNames(expr: string): string[] {
  const out: string[] = [];
  const re = /([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr))) if (!NOT_CALL.test(m[1])) out.push(m[1].replace(/\?/g, ""));
  return out;
}

/**
 * ¿El handler dispara trabajo? Sí: `.run(`, `await`, transición, `fetch`, una action importada de un módulo de actions,
 * un callback del padre (`onSave`, `p.onConfirm`). No: setters de estado (`setOpen(true)`, `setDialog({…})` = abrir un
 * diálogo, que después tiene su propio botón con `busy`), `ref.current.click()`, toasts, portapapeles, utilidades, y los
 * de cierre (`onClose`, `cancel`, `discard` local). Resuelve handlers locales (`const onX = …`) hasta 2 niveles.
 */
function handlerWorks(expr: string, text: string, imports: Map<string, string>, depth: number): boolean {
  if (WORK.test(expr)) return true;
  const bare = /^\s*(?:void\s+)?([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*$/.exec(expr)?.[1];
  const names = bare ? [bare.replace(/\?/g, "")] : callNames(expr);
  for (const n of names) {
    const parts = n.split(".");
    const last = parts[parts.length - 1];
    if (parts.length > 1) {
      if (/^set[A-Z]/.test(last) || COMPANION_NAME.test(last) || LOCAL_MEMBER.test(last)) continue;
      // `p.onSave(x)`, `flow.onConfirm` = callback del padre; el resto (`toast.info`, `ref.current.click`) es local.
      if (/^on[A-Z]/.test(last)) return true;
      continue;
    }
    // Primero el handler local (`confirmCancel` puede cancelar un TURNO: el nombre solo no alcanza).
    const body = localHandlerBody(text, n);
    if (body !== null) {
      if (depth < 2 && handlerWorks(body.slice(body.search(/=>|\{/)), text, imports, depth + 1)) return true;
      continue;
    }
    if (/^set[A-Z]/.test(n) || COMPANION_NAME.test(n)) continue;
    const spec = imports.get(n);
    if (spec !== undefined) {
      if (/action|server|api|portal|platform/i.test(spec)) return true;
      continue; // utilidad importada (`formatARS`, `cn`…)
    }
    // Ni local ni importado: viene por props (`onRemove`, `onConfirm`) → trabajo, salvo vocabulario de cierre.
    if (/^on[A-Z]|^handle[A-Z]/.test(n)) return true;
  }
  return false;
}

/** ¿El botón dispara trabajo? submit, o un `onClick` que trabaja (`handlerWorks`) y no es de cierre. */
function doesWork(tag: string, text: string, label: string, imports: Map<string, string>): boolean {
  const type = jsxAttr(tag, "type");
  const onClick = jsxAttr(tag, "onClick");
  if (onClick === undefined) {
    // Sin onClick: un `<button>`/`Button` sin `type` dentro de un form es submit. Con `type="button"` no hace nada solo.
    if (type !== undefined && !/submit/.test(type)) return false;
    return !COMPANION.test(label);
  }
  if (type !== undefined && /submit/.test(type)) return true;
  if (WORK.test(onClick)) return true;
  if (COMPANION.test(label.replace(/\{[^}]*\}/g, " "))) {
    // «Cancelar»/«Cerrar»/«Volver»: solo trabaja si el propio handler (o el local que llama) escribe; un callback del
    // padre como `onDone()` después de cerrar no cuenta. «Sí, cancelar el turno» con `save.run` sí cuenta.
    const bare = /^\s*(?:\([^)]*\)\s*=>\s*)?(?:void\s+)?([A-Za-z_$][\w$]*)/.exec(onClick)?.[1];
    const body = bare ? localHandlerBody(text, bare) : null;
    return WORK.test(onClick) || (body !== null && WORK.test(body));
  }
  return handlerWorks(onClick.replace(/^\s*\([^)]*\)\s*=>\s*/, ""), text, imports, 0);
}

/** Una escritura dentro del cuerpo de un handler: `run` de los hooks, `runStepUp`/`runPlatform`/`runSave…`. */
const HANDLER_WRITE = new RegExp(SAVE_RUN.source + "|" + /\brun(?:StepUp|Platform|Save)\w*\(/.source);

/**
 * ¿El `onClick` es un handler NOMBRADO local que escribe? `onClick={handleSave}`, `onClick={() => handleSave(x)}` o
 * `onClick={() => void handleSave()}`, con `handleSave` declarado en el archivo y cuyo cuerpo (o el de un handler local
 * que llama, un nivel más) hace `save.run(`/`runStepUp(`… o llama a una action importada de un módulo `"use server"`.
 * Más estricto que `handlerWorks` a propósito: acá el botón NO está deshabilitado por un flag en vuelo, y un `fetch`, un
 * `start…(` o un callback del padre no alcanzan para decir que escribe.
 */
function namedHandlerWrites(
  onClick: string,
  text: string,
  imports: Map<string, string>,
  isServerImport: (spec: string) => boolean,
  depth = 0
): boolean {
  const name =
    /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(onClick)?.[1] ??
    /^\s*(?:async\s*)?\([^)]*\)\s*=>\s*(?:void\s+|await\s+)?([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*;?\s*$/.exec(onClick)?.[1];
  if (!name) return false;
  const body = localHandlerBody(text, name);
  if (body === null) return false;
  const inner = body.slice(Math.max(0, body.search(/=>|\{/)));
  if (HANDLER_WRITE.test(inner)) return true;
  for (const n of callNames(inner)) {
    if (n.includes(".") || n === name) continue;
    const spec = imports.get(n);
    if (spec !== undefined) {
      if (isServerImport(spec)) return true;
      continue;
    }
    if (depth < 1 && localHandlerBody(text, n) !== null && namedHandlerWrites(n, text, imports, isServerImport, depth + 1)) return true;
  }
  return false;
}

export function actionWithoutBusyOffenders(
  files: readonly ScanFile[],
  opts: { read?: ModuleReader; root?: string } = {}
): LoadOffender[] {
  const read = opts.read ?? defaultReader(files, opts.root ?? ROOT);
  const out: LoadOffender[] = [];
  for (const f of files) {
    if (!f.rel.endsWith(".tsx")) continue;
    const raw = f.text;
    const text = maskComments(raw);
    const lines = raw.split("\n");
    const imports = importsOf(raw);
    const serverCache = new Map<string, boolean>();
    const isServerImport = (spec: string) => {
      if (!serverCache.has(spec)) {
        const mod = resolveModule(spec, f.rel, read);
        serverCache.set(spec, mod !== null && isServerActionModule(mod));
      }
      return serverCache.get(spec)!;
    };
    BUTTON_OPEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = BUTTON_OPEN.exec(text))) {
      const tag = readJsxOpenTag(text, m.index);
      if (!tag) continue;
      if (hasAttr(tag, "busy") || hasAttr(tag, "aria-busy")) continue;
      const disabled = jsxAttr(tag, "disabled") ?? jsxAttr(tag, "aria-disabled");
      const byPending = disabled !== undefined && LOAD_PENDING_FLAG.test(disabled);
      const onClick = jsxAttr(tag, "onClick") ?? "";
      const runsInline = SAVE_RUN.test(onClick);
      const namedWrite = !byPending && !runsInline && onClick !== "" && namedHandlerWrites(onClick, text, imports, isServerImport);
      if (!byPending && !runsInline && !namedWrite) continue;
      const label = buttonLabel(text, m.index + tag.length, m[1]);
      if (!runsInline && !namedWrite && !doesWork(tag, text, label, imports)) continue;
      const lineNo = lineOf(text, m.index);
      if (escaped(lines, lineNo, raw.slice(m.index, m.index + tag.length))) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "actionWithoutBusy", snippet: tag.split("\n")[0].trim() });
    }
  }
  return out;
}

// ── 2 · rawRouterNav ────────────────────────────────────────────────────────────────────────────────────────────────

/** El único dueño legítimo de `router.push|replace` (W1, LOAD-NAV): pone la transición y avisa al script global. */
export const NAV_HOOK_FILES: readonly string[] = ["hooks/use-navigate.ts", "hooks/use-navigate.tsx"];
const ROUTER_NAV_STRICT = /\b[A-Za-z_$]*[rR]outer\.(push|replace)\(/g;
/** `const { push, replace: go } = useRouter()` (también `let`): los nombres locales de push/replace. */
const ROUTER_DESTRUCTURE = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*useRouter\s*\(\s*\)/g;

function destructuredRouterNames(text: string): string[] {
  const names: string[] = [];
  ROUTER_DESTRUCTURE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ROUTER_DESTRUCTURE.exec(text))) {
    for (const part of m[1].split(",")) {
      const [key, alias] = part.split(":").map((s) => s.trim());
      if (key === "push" || key === "replace") names.push(alias || key);
    }
  }
  return names;
}

/** Índices de cada `router.push|replace(` y de cada llamada al `push`/`replace` destructurado de `useRouter()`. */
function routerNavHits(text: string): number[] {
  const out: number[] = [];
  ROUTER_NAV_STRICT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ROUTER_NAV_STRICT.exec(text))) out.push(m.index);
  for (const name of destructuredRouterNames(text)) {
    // Llamada suelta (`push(x)`), no un método (`arr.push(x)`) ni una declaración (`function push(`).
    const call = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\s*\\(`, "g");
    let c: RegExpExecArray | null;
    while ((c = call.exec(text))) {
      if (/\bfunction\s*$/.test(text.slice(Math.max(0, c.index - 12), c.index))) continue;
      out.push(c.index);
    }
  }
  return out.sort((a, b) => a - b);
}

export function rawRouterNavOffenders(files: readonly ScanFile[]): LoadOffender[] {
  const out: LoadOffender[] = [];
  for (const f of files) {
    if (NAV_HOOK_FILES.includes(f.rel)) continue;
    const text = maskComments(f.text);
    const lines = f.text.split("\n");
    for (const idx of routerNavHits(text)) {
      const lineNo = lineOf(text, idx);
      if (escaped(lines, lineNo)) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "rawRouterNav", snippet: lines[lineNo - 1].trim() });
    }
  }
  return out;
}

// ── 3 · navAfterSave ────────────────────────────────────────────────────────────────────────────────────────────────

/** Una escritura del flujo: `run` de los hooks, `runStepUp`/`runPlatform`, o `await` de una action (no un confirm). */
const WRITE = new RegExp(SAVE_RUN.source + "|" + /\brun(?:StepUp|Platform|Save)\w*\(|\bawait\s+(?!confirm|import\b|new\b|Promise\b|sleep\b|wait\b)[A-Za-z_$][\w$.]*\(/.source, "i");
/** Cuántas líneas hacia atrás se mira (alcanza para el `.then` de `new-patient-drawer`; no cruza a otro componente). */
const NAV_AFTER_SAVE_WINDOW = 30;

/**
 * El código que se ve ANTES de `index` en su alcance: se recorre hacia atrás saltando los bloques `{…}` ya cerrados
 * (closures hermanas: un `await` adentro de otro handler no cuenta) y subiendo por los bloques que lo encierran (el
 * `.run(` de afuera de un `.then((o) => { … })` sí cuenta). Corta a `NAV_AFTER_SAVE_WINDOW` líneas.
 */
export function visibleBefore(text: string, index: number, maxLines = NAV_AFTER_SAVE_WINDOW): string {
  let depth = 0;
  let lines = 0;
  const keep: string[] = [];
  for (let i = index - 1; i >= 0; i--) {
    const c = text[i];
    // Solo cuentan las líneas visibles: un closure hermano largo (saltado) no agota la ventana.
    if (c === "\n" && depth === 0 && ++lines > maxLines) break;
    if (c === "}") {
      depth++;
      continue;
    }
    if (c === "{") {
      if (depth > 0) {
        depth--;
        continue;
      }
      // Salimos de un bloque que nos encierra: se sigue mirando afuera.
      keep.push(c);
      continue;
    }
    if (depth === 0) keep.push(c);
  }
  return keep.reverse().join("");
}

export function navAfterSaveOffenders(files: readonly ScanFile[]): LoadOffender[] {
  const out: LoadOffender[] = [];
  for (const f of files) {
    if (NAV_HOOK_FILES.includes(f.rel)) continue;
    const text = maskComments(f.text);
    const lines = f.text.split("\n");
    for (const idx of routerNavHits(text)) {
      if (!WRITE.test(visibleBefore(text, idx))) continue;
      const lineNo = lineOf(text, idx);
      if (escaped(lines, lineNo)) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "navAfterSave", snippet: lines[lineNo - 1].trim() });
    }
  }
  return out;
}

// ── 4 · serverFormWithoutPending · 5 · nativeGetForm ────────────────────────────────────────────────────────────────

const FORM_OPEN = /<form(?=[\s>/])/g;

/** Componentes exportados por archivos que usan `useFormStatus` (`AuthSubmit`, el futuro `SubmitButton`…). */
export function pendingAwareComponents(files: readonly ScanFile[]): Set<string> {
  const names = new Set<string>();
  for (const f of files) {
    if (!/\buseFormStatus\b/.test(maskComments(f.text))) continue;
    const re = /export\s+(?:default\s+)?(?:async\s+)?(?:function|const)\s+([A-Z][\w$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(f.text))) names.add(m[1]);
    // Re-exports del tipo `export { AuthSubmit as SubmitButton }`.
    const re2 = /export\s*\{([^}]*)\}/g;
    while ((m = re2.exec(f.text))) for (const part of m[1].split(",")) {
      const alias = part.trim().split(/\s+as\s+/).pop();
      if (alias && /^[A-Z]/.test(alias)) names.add(alias);
    }
  }
  return names;
}

/** `local → especificador` de los imports con nombre/default del archivo. */
function importsOf(text: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /import\s+(?!type\b)([^;]*?)\s+from\s+["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const [, clause, spec] = m;
    const named = /\{([^}]*)\}/.exec(clause)?.[1];
    if (named) for (const part of named.split(",")) {
      const p = part.trim().replace(/^type\s+/, "");
      if (!p) continue;
      const local = p.split(/\s+as\s+/).pop()!.trim();
      map.set(local, spec);
    }
    const def = /^\s*([A-Za-z_$][\w$]*)/.exec(clause.replace(/\{[^}]*\}/, ""))?.[1];
    if (def) map.set(def, spec);
  }
  return map;
}

export type ModuleReader = (rel: string) => string | null;

function resolveModule(spec: string, fromRel: string, read: ModuleReader): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = spec.slice(2);
  else if (spec.startsWith(".")) base = join(dirname(fromRel), spec).split(sep).join("/");
  else return null;
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    const t = read(cand);
    if (t !== null) return t;
  }
  return null;
}

function defaultReader(files: readonly ScanFile[], root: string): ModuleReader {
  const byRel = new Map(files.map((f) => [f.rel, f.text]));
  return (rel) => {
    if (byRel.has(rel)) return byRel.get(rel)!;
    if (!EXT.test(rel)) return null;
    try {
      return readFileSync(join(root, rel), "utf8");
    } catch {
      return null;
    }
  };
}

/** El cuerpo del form (desde su tag hasta el `</form>` que le corresponde), para buscar el botón con pending. */
function formBody(text: string, start: number): string {
  let depth = 0;
  const re = /<form(?=[\s>/])|<\/form>/g;
  re.lastIndex = start;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0] === "</form>") {
      if (--depth === 0) return text.slice(start, m.index);
    } else depth++;
  }
  return text.slice(start, start + 4000);
}

export function serverFormWithoutPendingOffenders(
  files: readonly ScanFile[],
  opts: { read?: ModuleReader; root?: string } = {}
): LoadOffender[] {
  const read = opts.read ?? defaultReader(files, opts.root ?? ROOT);
  const aware = pendingAwareComponents(files);
  const out: LoadOffender[] = [];
  for (const f of files) {
    if (!f.rel.endsWith(".tsx")) continue;
    const text = maskComments(f.text);
    if (!/<form(?=[\s>/])/.test(text)) continue;
    const lines = f.text.split("\n");
    const client = isClientFile(f.text);
    const fileAware = /\buseFormStatus\b/.test(text);
    const imports = client ? importsOf(f.text) : null;
    FORM_OPEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FORM_OPEN.exec(text))) {
      const tag = readJsxOpenTag(text, m.index);
      if (!tag) continue;
      if (hasAttr(tag, "method")) continue; // nativo (POST/GET a una ruta)
      const action = jsxAttr(tag, "action");
      if (action === undefined || attrIsText(tag, "action") || !/^\s*[A-Za-z_$]/.test(action)) continue; // sin action, texto o template = no es función
      if (/^\s*[A-Za-z_$][\w$]*\s*\?/.test(action) && /["'`]/.test(action)) continue; // ternario de URLs
      if (client) {
        // En un client component solo es server action si viene importada de un módulo "use server" (un `submit` local
        // pasa por `useSaveAction`/`useLightSave` y lo mira el ratchet 1).
        const head = /^\s*([A-Za-z_$][\w$]*)/.exec(action)![1];
        const spec = imports!.get(head);
        if (!spec) continue;
        const mod = resolveModule(spec, f.rel, read);
        if (mod === null || !isServerActionModule(mod)) continue;
      }
      if (fileAware) continue;
      const body = formBody(text, m.index);
      if ([...aware].some((n) => new RegExp(`<${n}(?=[\\s>/])`).test(body))) continue;
      const lineNo = lineOf(text, m.index);
      if (escaped(lines, lineNo, f.text.slice(m.index, m.index + tag.length))) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "serverFormWithoutPending", snippet: tag.split("\n")[0].trim() });
    }
  }
  return out;
}

export function nativeGetFormOffenders(files: readonly ScanFile[]): LoadOffender[] {
  const out: LoadOffender[] = [];
  for (const f of files) {
    if (!f.rel.endsWith(".tsx")) continue;
    const text = maskComments(f.text);
    const lines = f.text.split("\n");
    FORM_OPEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FORM_OPEN.exec(text))) {
      const tag = readJsxOpenTag(text, m.index);
      if (!tag) continue;
      const method = jsxAttr(tag, "method");
      const action = jsxAttr(tag, "action");
      const onSubmit = hasAttr(tag, "onSubmit");
      let get: boolean;
      if (method !== undefined) get = /^\s*["'`]?get["'`]?\s*$/i.test(method);
      else if (onSubmit) get = false;
      // Sin `method`: GET nativo si la action es texto/template (una URL) o si no hay action ni `onSubmit` (se manda a la
      // misma URL). Una action identificador/llamada es una función (server action o handler del cliente).
      else get = action === undefined || attrIsText(tag, "action");
      if (!get) continue;
      const lineNo = lineOf(text, m.index);
      if (escaped(lines, lineNo, f.text.slice(m.index, m.index + tag.length))) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "nativeGetForm", snippet: tag.split("\n")[0].trim() });
    }
  }
  return out;
}

// ── 6 · downloadWithoutBusy ─────────────────────────────────────────────────────────────────────────────────────────

const LINK_OPEN = /<(a|Link|ButtonLink|PathHintLink)(?=[\s>/])/g;
/** Una ruta que baja un archivo: `/api/…export|reporte|download`, o una extensión de archivo. */
export const DOWNLOAD_HREF = /\/api\/[^"'`\s]*?(?:export|reporte|download|descargar)|\.(?:csv|xlsx|ics|pdf)\b/i;
const IMPERATIVE_NAV = /\bwindow\.open\(|\blocation\.assign\(|\blocation\.href\s*=(?!=)/g;

export function downloadWithoutBusyOffenders(files: readonly ScanFile[]): LoadOffender[] {
  const out: LoadOffender[] = [];
  for (const f of files) {
    const text = maskComments(f.text);
    const lines = f.text.split("\n");
    if (f.rel.endsWith(".tsx")) {
      LINK_OPEN.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LINK_OPEN.exec(text))) {
        const tag = readJsxOpenTag(text, m.index);
        if (!tag) continue;
        const href = jsxAttr(tag, "href") ?? "";
        if (!hasAttr(tag, "download") && !DOWNLOAD_HREF.test(href) && !/Export\w*Href\(|export\w*Href\(/i.test(href)) continue;
        const lineNo = lineOf(text, m.index);
        if (escaped(lines, lineNo, f.text.slice(m.index, m.index + tag.length))) continue;
        out.push({ rel: f.rel, line: lineNo, kind: "downloadWithoutBusy", snippet: tag.split("\n")[0].trim() });
      }
    }
    IMPERATIVE_NAV.lastIndex = 0;
    let n: RegExpExecArray | null;
    while ((n = IMPERATIVE_NAV.exec(text))) {
      const lineNo = lineOf(text, n.index);
      const rest = text.slice(n.index, text.indexOf("\n", n.index) < 0 ? text.length : text.indexOf("\n", n.index));
      if (!/\/api\//.test(rest)) continue;
      if (escaped(lines, lineNo)) continue;
      out.push({ rel: f.rel, line: lineNo, kind: "downloadWithoutBusy", snippet: lines[lineNo - 1].trim() });
    }
  }
  return out;
}

// ── 7 · pageWithoutLoading ──────────────────────────────────────────────────────────────────────────────────────────

/** Las áreas con shell propio donde una navegación sin esqueleto deja la pantalla vieja congelada (§4.7). */
export const LOADING_SCOPES: readonly string[] = [
  "app/(app)/",
  "app/(platform)/",
  "app/(portal)/portal/",
  "app/cuenta/",
  "app/onboarding/",
];

/**
 * Por cada `page.tsx` de las áreas: busca el `loading.tsx` más cercano subiendo directorios. Sin ninguno → offender.
 * Heredado cruzando un segmento dinámico (`[id]`, `[...rest]`; los grupos `(x)` son transparentes) → offender: el
 * detalle muestra el esqueleto de la lista. Trabaja sobre la lista de archivos (testeable sin disco).
 */
export function pageWithoutLoadingOffenders(files: readonly ScanFile[]): LoadOffender[] {
  // Los catch-all (`[...rest]`, `[[...x]]`) son el 404 del área (`notFound()`): un `loading.tsx` ahí rompe el status
  // (en el portal un `notFound` en el stream responde 200, AUDIT:3601 fila 153). No cuentan.
  const isCatchAll = (dir: string) => /\/\[\[?\.\.\.[^/]*\]\]?$/.test(dir);
  const loadings = new Set(files.filter((f) => f.rel.endsWith("/loading.tsx")).map((f) => dirname(f.rel)));
  const out: LoadOffender[] = [];
  for (const f of files) {
    if (!f.rel.endsWith("/page.tsx")) continue;
    if (!LOADING_SCOPES.some((s) => f.rel.startsWith(s))) continue;
    const lines = f.text.split("\n");
    if (lines.slice(0, 15).some((l) => l.includes(ESCAPE))) continue;
    const pageDir = dirname(f.rel);
    if (isCatchAll(pageDir)) continue;
    let dir = pageDir;
    let found: string | null = null;
    while (dir && dir !== "." && dir !== "/") {
      if (loadings.has(dir)) {
        found = dir;
        break;
      }
      if (dir === "app") break;
      dir = dirname(dir);
    }
    let why: string | null = null;
    if (found === null) why = "sin loading.tsx";
    else if (found !== pageDir) {
      const between = pageDir.slice(found.length + 1).split("/");
      const dyn = between.find((seg) => /^\[.*\]$/.test(seg));
      if (dyn) why = `hereda ${found}/loading.tsx cruzando ${dyn}`;
    }
    if (why) out.push({ rel: f.rel, line: 1, kind: "pageWithoutLoading", snippet: why });
  }
  return out;
}

// ── agregados ──────────────────────────────────────────────────────────────────────────────────────────────────────

export function loadOffendersByKind(files: readonly ScanFile[], opts: { read?: ModuleReader; root?: string } = {}): Record<LoadKind, LoadOffender[]> {
  return {
    actionWithoutBusy: actionWithoutBusyOffenders(files, opts),
    rawRouterNav: rawRouterNavOffenders(files),
    navAfterSave: navAfterSaveOffenders(files),
    serverFormWithoutPending: serverFormWithoutPendingOffenders(files, opts),
    nativeGetForm: nativeGetFormOffenders(files),
    downloadWithoutBusy: downloadWithoutBusyOffenders(files),
    pageWithoutLoading: pageWithoutLoadingOffenders(files),
  };
}

/** Todo lo que los siete marcan en esos archivos (vacío = la sesión dejó sus archivos en cero). */
export function loadOffenders(files: readonly ScanFile[], opts: { read?: ModuleReader; root?: string } = {}): LoadOffender[] {
  return Object.values(loadOffendersByKind(files, opts)).flat();
}

/** Para el mensaje de un test: una línea por caso, `archivo:línea · tipo · fragmento`. */
export function formatLoadOffenders(list: readonly LoadOffender[]): string {
  return list.map((o) => `${o.rel}:${o.line} · ${o.kind} · ${o.snippet}`).join("\n");
}

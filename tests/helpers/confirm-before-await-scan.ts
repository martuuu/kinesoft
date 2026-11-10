/**
 * CF5-ZF6 (revisión final FR-1..FR-3, = H-E2E2-2) · scanner del ratchet «confirmar ANTES del guardado».
 *
 * El bug: en el React canary que trae Next 14.2 (`18.3.0-canary`), `startTransition` con callback async entrelaza los
 * `setState` de la parte SINCRÓNICA del callback con la action (`entangleAsyncAction`): se pintan recién cuando la
 * action termina. Si en esa parte se abre un diálogo (`useConfirm`, un modal) y la action ESPERA su respuesta, el
 * diálogo no aparece nunca y el botón queda en «Guardando…»/«Desconectando…» para siempre. `<form action={fn}>` entra
 * por el mismo camino (`startHostTransition`). Un `setState` DESPUÉS del primer `await` corre fuera del scope y se
 * pinta: por eso los avisos de sobreturno (`retryWithForce`) y el step-up, que preguntan después de un `await`, andan.
 *
 * Qué se mira (AST de TypeScript, no texto):
 * - La `fn` de `x.run(…)`, `runPlanWrite(…)`, `runRaw(…)`, `runCreate(…)` y `start*(…)` (`startTransition`): el primer
 *   argumento que es (o resuelve a) una función. `useLightSave().run(key, body)` cae en el mismo caso (`body`).
 * - El handler ASYNC de `<form action={…}>` y de `formAction={…}`.
 * - Su prefijo sincrónico: todo lo que se evalúa antes del primer `await`, incluido el operando de ese `await`
 *   (`await confirm(x)` llama a `confirm` en el acto). Las funciones anidadas no se recorren (no corren ahí).
 * - Ofende: llamar a `confirm`/`ask`/`open` (o `algo.confirm(`; nombres exactos: `confirmPaymentHolds` es una helper que pregunta DESPUÉS de su primer `await`), o PASARLOS como argumento
 *   (posicional o en un objeto: `{ confirm }`) a una helper cuyo propio prefijo sincrónico los llama. La helper se
 *   resuelve en el mismo archivo o por su import (`@/…` o relativo); si no se puede resolver, se cuenta (falla
 *   cerrado). `confirm: async () => true` no es un diálogo: es lo que se pasa cuando ya se confirmó antes.
 *
 * Es el barrido de la revisión final (`wip-20/cf5-final-review.md`, 248 `fn` + 24 form actions) hecho ratchet.
 * Limitación conocida: el prefijo se corta en el primer `await` en orden de fuente, aunque esté en una rama que no
 * corre (`if (x) await y; confirm()` no se ve). No hay ningún caso así hoy.
 */
import ts from "typescript";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize, relative, sep } from "node:path";

export type ConfirmOffender = { rel: string; line: number; site: string; call: string };

/** Lector de archivos por ruta relativa al repo (`null` = no existe). El test lo cambia por un overlay en memoria. */
export type FileReader = (rel: string) => string | null;

const ROOT = process.cwd();
const DIRS = ["app", "components", "hooks"];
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
    else if (EXT.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
}

/** Todo el cliente posible: `app/**`, `components/**`, `hooks/**`. */
export function confirmScanFiles(root: string = ROOT): string[] {
  const paths: string[] = [];
  for (const d of DIRS) walk(join(root, d), paths);
  return paths.map((p) => relative(root, p).split(sep).join("/"));
}

export function diskReader(root: string = ROOT): FileReader {
  return (rel) => {
    const p = join(root, rel);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };
}

/** Un reader que pisa algunos archivos con texto en memoria (mutaciones y fixtures del test). */
export function overlayReader(base: FileReader, overlay: Record<string, string>): FileReader {
  return (rel) => (rel in overlay ? overlay[rel] : base(rel));
}

// ── AST ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type FnNode = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;
type Located = { fn: FnNode; sf: ts.SourceFile; rel: string };

const isFnExpr = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(n) || ts.isFunctionExpression(n);
const isAnyFn = (n: ts.Node): boolean =>
  isFnExpr(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n);
const isAsync = (fn: FnNode) => !!fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);

/** Nombres que abren un diálogo por sí mismos. */
const DIALOG_NAME = /^(confirm|ask|open)$/;
/** Callees que corren su callback adentro de una transition. */
const RUN_PROP = /^run$/;
const RUN_IDENT = /^(runPlanWrite|runRaw|runCreate|start[A-Z]\w*|startTransition|start)$/;

const sfCache = new Map<string, ts.SourceFile | null>();

function parse(rel: string, read: FileReader, cacheable: boolean): ts.SourceFile | null {
  if (cacheable && sfCache.has(rel)) return sfCache.get(rel)!;
  const text = read(rel);
  const sf =
    text === null
      ? null
      : ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  if (cacheable) sfCache.set(rel, sf);
  return sf;
}

/** `@/x/y` o `./y` → la ruta relativa al repo del archivo (.ts, .tsx, /index.ts, /index.tsx). */
function resolveModule(fromRel: string, spec: string, read: FileReader): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = spec.slice(2);
  else if (spec.startsWith(".")) base = normalize(join(dirname(fromRel), spec)).split(sep).join("/");
  else return null;
  for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base]) {
    if (EXT.test(cand) && read(cand) !== null) return cand;
  }
  return null;
}

/** La función declarada con ese nombre en el nivel de arriba del archivo (o en cualquier scope, si `deep`). */
function findLocalFunction(sf: ts.SourceFile, name: string, near?: ts.Node): FnNode | null {
  let found: FnNode | null = null;
  // Primero los scopes que encierran a `near` (un `const submit = async…` adentro del componente), después todo.
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isFunctionDeclaration(n) && n.name?.text === name && n.body) found = n;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) {
      let init: ts.Expression = n.initializer;
      // `useCallback(async () => …, [])`
      if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === "useCallback" && init.arguments[0]) {
        init = init.arguments[0];
      }
      if (isFnExpr(init)) found = init;
    }
    ts.forEachChild(n, visit);
  };
  if (near) {
    for (let p: ts.Node | undefined = near.parent; p && !found; p = p.parent) {
      if (ts.isBlock(p) || ts.isSourceFile(p)) p.statements.forEach((s) => visit(s));
    }
  }
  if (!found) visit(sf);
  return found;
}

/** Resuelve el callee de una llamada a la función que corre (mismo archivo o import nombrado). */
function resolveCallee(callee: ts.Expression, loc: { sf: ts.SourceFile; rel: string }, read: FileReader, isOverlay: (rel: string) => boolean): Located | null {
  if (!ts.isIdentifier(callee)) return null;
  const name = callee.text;
  const local = findLocalFunction(loc.sf, name, callee);
  if (local) return { fn: local, sf: loc.sf, rel: loc.rel };
  for (const st of loc.sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue;
    const el = st.importClause.namedBindings.elements.find((e) => e.name.text === name);
    if (!el) continue;
    const spec = (st.moduleSpecifier as ts.StringLiteral).text;
    const target = resolveModule(loc.rel, spec, read);
    if (!target) return null;
    const tsf = parse(target, read, !isOverlay(target));
    if (!tsf) return null;
    const fn = findLocalFunction(tsf, el.propertyName?.text ?? name);
    return fn ? { fn, sf: tsf, rel: target } : null;
  }
  return null;
}

/** Las llamadas que se evalúan antes del primer `await` del cuerpo (incluido el operando de ese `await`). */
function syncPrefixCalls(fn: FnNode): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  let stopped = false;
  const visit = (n: ts.Node) => {
    if (stopped) return;
    if (n !== fn && isAnyFn(n)) return;
    if (ts.isAwaitExpression(n)) {
      visit(n.expression);
      stopped = true;
      return;
    }
    if (ts.isForOfStatement(n) && n.awaitModifier) {
      visit(n.expression);
      stopped = true;
      return;
    }
    if (ts.isCallExpression(n)) {
      // Los argumentos se evalúan antes que la llamada.
      visit(n.expression);
      n.arguments.forEach(visit);
      if (!stopped) calls.push(n);
      return;
    }
    ts.forEachChild(n, visit);
  };
  if (fn.body) visit(fn.body);
  return calls;
}

function calleeName(e: ts.Expression): { name: string; text: string; window: boolean } | null {
  if (ts.isIdentifier(e)) return { name: e.text, text: e.text, window: false };
  if (ts.isPropertyAccessExpression(e)) {
    const obj = e.expression;
    return { name: e.name.text, text: e.getText(), window: ts.isIdentifier(obj) && (obj.text === "window" || obj.text === "globalThis") };
  }
  return null;
}

/** ¿Este valor es un diálogo? (un nombre de diálogo o uno de los alias heredados de la helper que llama). */
function isDialogValue(e: ts.Expression, aliases: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(e)) return DIALOG_NAME.test(e.text) || aliases.has(e.text);
  if (ts.isPropertyAccessExpression(e)) return aliases.has(e.getText()) || (DIALOG_NAME.test(e.name.text) && !/^(window|globalThis)$/.test(e.expression.getText()));
  return false;
}

/** Los alias del diálogo adentro de la helper: el parámetro posicional, `deps.confirm` o `{ confirm }` desestructurado. */
function aliasesInHelper(fn: FnNode, argIndex: number, prop: string | null): Set<string> {
  const out = new Set<string>();
  const p = fn.parameters[argIndex];
  if (!p) return out;
  if (prop === null) {
    if (ts.isIdentifier(p.name)) out.add(p.name.text);
    return out;
  }
  if (ts.isIdentifier(p.name)) out.add(`${p.name.text}.${prop}`);
  else if (ts.isObjectBindingPattern(p.name)) {
    for (const el of p.name.elements) {
      const key = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : null;
      if (key === prop && ts.isIdentifier(el.name)) out.add(el.name.text);
    }
  }
  return out;
}

type Ctx = { read: FileReader; isOverlay: (rel: string) => boolean };

/** El primer diálogo que abre el prefijo sincrónico de `loc.fn` (o `null`). Recursivo por las helpers, hasta 4 niveles. */
function firstDialogInPrefix(loc: Located, aliases: ReadonlySet<string>, ctx: Ctx, depth: number): string | null {
  for (const call of syncPrefixCalls(loc.fn)) {
    const c = calleeName(call.expression);
    if (c && !c.window && (DIALOG_NAME.test(c.name) || aliases.has(c.text))) {
      // `open` pelado puede ser otra cosa (p. ej. `window.open`): solo cuenta como diálogo si NO es del navegador.
      return c.text;
    }
    // ¿Pasa un diálogo como argumento?
    const passes: Array<{ index: number; prop: string | null; text: string }> = [];
    call.arguments.forEach((a, index) => {
      if (isDialogValue(a, aliases)) passes.push({ index, prop: null, text: a.getText() });
      else if (ts.isObjectLiteralExpression(a)) {
        for (const pr of a.properties) {
          if (ts.isShorthandPropertyAssignment(pr) && isDialogValue(pr.name, aliases)) {
            passes.push({ index, prop: pr.name.text, text: pr.name.text });
          } else if (ts.isPropertyAssignment(pr) && ts.isIdentifier(pr.name) && isDialogValue(pr.initializer, aliases)) {
            passes.push({ index, prop: pr.name.text, text: `${pr.name.text}: ${pr.initializer.getText()}` });
          }
        }
      }
    });
    if (passes.length === 0) continue;
    const target = resolveCallee(call.expression, loc, ctx.read, ctx.isOverlay);
    const where = call.expression.getText();
    if (!target || depth >= 4) return `${where}(${passes[0].text}) [helper sin resolver]`;
    for (const ps of passes) {
      const inner = firstDialogInPrefix(target, aliasesInHelper(target.fn, ps.index, ps.prop), ctx, depth + 1);
      if (inner) return `${where}(${ps.text}) → ${inner}`;
    }
  }
  return null;
}

function lineOf(sf: ts.SourceFile, n: ts.Node) {
  return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
}

/** `action` solo es form action en un `<form>` (otros componentes usan `action` como prop propia, p. ej. el toast). */
function isFormTag(attr: ts.JsxAttribute): boolean {
  const el = attr.parent?.parent;
  return !!el && (ts.isJsxOpeningElement(el) || ts.isJsxSelfClosingElement(el)) && el.tagName.getText() === "form";
}

/** El handler de un atributo JSX `action`/`formAction` (función inline o identificador local). */
function formHandler(attr: ts.JsxAttribute, sf: ts.SourceFile): FnNode | null {
  const init = attr.initializer;
  if (!init || !ts.isJsxExpression(init) || !init.expression) return null;
  const e = init.expression;
  if (isFnExpr(e)) return e;
  if (ts.isIdentifier(e)) return findLocalFunction(sf, e.text, attr);
  return null;
}

/**
 * Los ofensores de `rels` (rutas relativas al repo). `overlay` pisa el texto de algunos archivos (mutaciones del
 * test); los que no están en el overlay se leen del disco.
 */
export function confirmBeforeAwaitOffenders(rels: readonly string[], overlay: Record<string, string> = {}, root: string = ROOT): ConfirmOffender[] {
  return scanConfirmBeforeAwait(rels, overlay, root).offenders;
}

/** Igual, con cuántos sitios se miraron (el test afirma que el barrido no quedó vacío por un cambio de API). */
export function scanConfirmBeforeAwait(
  rels: readonly string[],
  overlay: Record<string, string> = {},
  root: string = ROOT
): { offenders: ConfirmOffender[]; runSites: number; formSites: number } {
  const read = overlayReader(diskReader(root), overlay);
  const isOverlay = (rel: string) => rel in overlay;
  const ctx: Ctx = { read, isOverlay };
  const out: ConfirmOffender[] = [];
  let runSites = 0;
  let formSites = 0;
  for (const rel of rels) {
    const sf = parse(rel, read, !isOverlay(rel));
    if (!sf) continue;
    const check = (fn: FnNode | null, site: ts.Node, label: string, requireAsync: boolean) => {
      if (!fn || (requireAsync && !isAsync(fn))) return;
      const hit = firstDialogInPrefix({ fn, sf, rel }, new Set(), ctx, 0);
      if (hit) out.push({ rel, line: lineOf(sf, site), site: label, call: hit });
    };
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const c = calleeName(n.expression);
        const isRun = c && ((ts.isPropertyAccessExpression(n.expression) && RUN_PROP.test(c.name)) || (ts.isIdentifier(n.expression) && RUN_IDENT.test(c.name)));
        if (isRun) {
          for (const a of n.arguments) {
            const fn = isFnExpr(a) ? a : ts.isIdentifier(a) ? findLocalFunction(sf, a.text, n) : null;
            if (fn) {
              runSites++;
              check(fn, n, `${c!.text}(…)`, false);
              break;
            }
          }
        }
      }
      if (ts.isJsxAttribute(n) && ts.isIdentifier(n.name) && (n.name.text === "formAction" || (n.name.text === "action" && isFormTag(n)))) {
        const h = formHandler(n, sf);
        if (h) formSites++;
        check(h, n, `${n.name.text}={…}`, true);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { offenders: out, runSites, formSites };
}

export function formatConfirmOffenders(list: readonly ConfirmOffender[]): string {
  return list.map((o) => `${o.rel}:${o.line} ${o.site} abre ${o.call} antes del primer await`).join("\n");
}

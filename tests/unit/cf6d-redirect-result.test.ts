/**
 * CF6d QF-PORT (C-QF-PORT, §37.1 ítem 6b) · el «error de 1 segundo» al confirmar el alta del portal.
 *
 * La causa (verificada en `node_modules/next/dist/client/components/router-reducer/reducers/server-action-reducer.js`,
 * Next 14.2.35): cuando una server action llama a `redirect()`, el cliente RESUELVE la llamada con `undefined`
 * (`resolve(actionResult)` sin resultado) y recién después aplica la navegación. Los forms leían `r.ok` → TypeError →
 * `useLightSave` lo tomaba como algo tirado y mostraba «Algo falló al guardar» (`role="alert"`) hasta que la página nueva
 * se pintaba. El comentario de `onboarding-form.tsx` («NEXT_REDIRECT re-tirado por el hook») era falso: desde el cliente
 * no se tira nada.
 *
 *   [CF6D-PORT6]    el helper de resultado: `undefined` = «navegando», sin ningún mensaje de error.
 *   [CF6D-PORT-R1]  el analizador del ratchet, probado con fuentes sintéticas (sin esto el ratchet podía dar un verde
 *                   falso).
 *   [CF6D-PORT-R2]  ratchet sobre el árbol: todo export de un archivo `"use server"` cuyo cuerpo llama a `redirect(` y
 *                   que devuelve un objeto declara `| undefined` (o `| void`) en su tipo de retorno. Así TypeScript obliga
 *                   a cada llamador a chequear el `undefined` antes de leer `.ok` / `.error`.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { redirectResultView } from "@/components/portal/auth/redirect-result";

const ROOT = process.cwd();

// ── [CF6D-PORT6] ─────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6D-PORT6] resultado de una action que redirige", () => {
  it("undefined (la action llamó a redirect) = navegando, sin mensaje; un rechazo sigue mostrando su error", () => {
    const FIELDS = ["firstName", "acceptLegal"] as const;
    expect(redirectResultView(undefined, FIELDS)).toEqual({ navigating: true, fields: {}, general: null });
    expect(redirectResultView(undefined, [])).toEqual({ navigating: true, fields: {}, general: null });
    // Un rechazo con error de campo: el del campo, sin el general (no se repite el mismo aviso dos veces).
    expect(
      redirectResultView({ ok: false, error: "Revisá los datos.", fieldErrors: { acceptLegal: ["Aceptá los Términos."] } }, FIELDS)
    ).toEqual({ navigating: false, fields: { acceptLegal: "Aceptá los Términos." }, general: null });
    // Un campo que el form no pinta no se pierde: sale como error general.
    expect(redirectResultView({ ok: false, error: "No pudimos guardar.", fieldErrors: { otro: ["x"] } }, FIELDS)).toEqual({
      navigating: false,
      fields: {},
      general: "No pudimos guardar.",
    });
    expect(redirectResultView({ ok: false, error: "Código incorrecto o vencido" }, [])).toEqual({
      navigating: false,
      fields: {},
      general: "Código incorrecto o vencido",
    });
  });
});

// ── Analizador del ratchet ───────────────────────────────────────────────────────────────────────────────────────────

type Offender = { file: string; name: string; line: number; declared: string };
type Scan = { redirecting: string[]; offenders: Offender[] };

function isUseServer(sf: ts.SourceFile): boolean {
  const first = sf.statements[0];
  return !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use server";
}

/** ¿El cuerpo llama a `redirect(` / `permanentRedirect(`? Cuenta también adentro de callbacks (una tx que redirige propaga igual). */
function callsRedirect(body: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^(redirect|permanentRedirect)$/.test(n.expression.text)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return found;
}

/** ¿La función devuelve algo (un `return <expr>` propio, sin contar las funciones anidadas)? */
function returnsValue(fn: ts.FunctionLikeDeclaration): boolean {
  if (!fn.body) return false;
  if (!ts.isBlock(fn.body)) return true; // arrow con cuerpo expresión
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (n !== fn && ts.isFunctionLike(n)) return;
    if (ts.isReturnStatement(n) && n.expression && n.expression.kind !== ts.SyntaxKind.VoidExpression) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(fn.body, visit);
  return found;
}

/** `Promise<A | undefined>` / `Promise<A | void>` / `A | undefined` (sin async): la unión nombra `undefined` o `void`. */
function declaresUndefined(type: ts.TypeNode | undefined): boolean {
  if (!type) return false;
  let t: ts.TypeNode = type;
  while (ts.isParenthesizedTypeNode(t)) t = t.type;
  if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && t.typeName.text === "Promise" && t.typeArguments?.length === 1) {
    t = t.typeArguments[0]!;
    while (ts.isParenthesizedTypeNode(t)) t = t.type;
  }
  const isUndef = (n: ts.TypeNode) =>
    n.kind === ts.SyntaxKind.UndefinedKeyword ||
    n.kind === ts.SyntaxKind.VoidKeyword ||
    (ts.isLiteralTypeNode(n) && n.literal.kind === ts.SyntaxKind.UndefinedKeyword);
  if (isUndef(t)) return true;
  return ts.isUnionTypeNode(t) && t.types.some(isUndef);
}

function exportedFunctions(sf: ts.SourceFile): Array<{ name: string; fn: ts.FunctionLikeDeclaration }> {
  const out: Array<{ name: string; fn: ts.FunctionLikeDeclaration }> = [];
  for (const st of sf.statements) {
    const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isFunctionDeclaration(st) && st.name) out.push({ name: st.name.text, fn: st });
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isIdentifier(d.name)) {
          out.push({ name: d.name.text, fn: init });
        }
      }
    }
  }
  return out;
}

function scan(files: Array<{ rel: string; text: string }>): Scan {
  const res: Scan = { redirecting: [], offenders: [] };
  for (const { rel, text } of files) {
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    if (!isUseServer(sf)) continue;
    for (const { name, fn } of exportedFunctions(sf)) {
      if (!fn.body || !callsRedirect(fn.body)) continue;
      res.redirecting.push(`${rel}#${name}`);
      if (!returnsValue(fn)) continue;
      if (declaresUndefined(fn.type)) continue;
      res.offenders.push({
        file: rel,
        name,
        line: sf.getLineAndCharacterOfPosition(fn.getStart(sf)).line + 1,
        declared: fn.type ? fn.type.getText(sf) : "(sin tipo declarado)",
      });
    }
  }
  return res;
}

function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e.startsWith(".")) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e) && !/\.d\.ts$/.test(e)) out.push(p);
  }
}

function treeFiles(): Array<{ rel: string; text: string }> {
  const abs: string[] = [];
  for (const d of ["app", "components", "lib", "hooks"]) walk(join(ROOT, d), abs);
  return abs.map((p) => ({ rel: relative(ROOT, p), text: readFileSync(p, "utf8") }));
}

// ── [CF6D-PORT-R1] ───────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6D-PORT-R1] analizador (fuentes sintéticas)", () => {
  const f = (rel: string, body: string) => ({ rel, text: `"use server";\nimport { redirect } from "next/navigation";\n${body}` });

  it("cuenta solo los exports de un \"use server\" que redirigen Y devuelven algo sin declarar | undefined / | void", () => {
    const files = [
      f("a.ts", `export async function a(): Promise<R> { if (x) return { ok: false }; redirect("/x"); }`), // cuenta
      f("b.ts", `export async function b(): Promise<R | undefined> { if (x) return { ok: false }; redirect("/x"); }`),
      f("c.ts", `export async function c(): Promise<R | void> { if (x) return { ok: false }; redirect("/x"); }`),
      f("d.ts", `export async function d(): Promise<void> { if (x) return; redirect("/x"); }`), // no devuelve objeto
      f("e.ts", `export async function e(): Promise<R> { return { ok: true }; }`), // no redirige
      f("g.ts", `export const g = async (p: S): Promise<S> => { if (p) return p; redirect("/x"); };`), // cuenta (arrow)
      f("h.ts", `export async function h() { if (x) return { ok: false }; redirect("/x"); }`), // cuenta: sin tipo
      f("i.ts", `export async function i(): Promise<R | undefined> { await tx(async () => { redirect("/y"); }); return r; }`),
      f("j.ts", `export async function j(): Promise<R> { await tx(async () => { redirect("/y"); }); return r; }`), // cuenta (anidado)
      f("k.ts", `export async function k(): Promise<void> { const m = () => { return 1; }; redirect("/x"); }`), // return anidado no cuenta
      { rel: "l.ts", text: `import { redirect } from "next/navigation";\nexport async function l(): Promise<R> { if (x) return r; redirect("/x"); }` }, // sin directiva
      f("m.ts", `async function m(): Promise<R> { if (x) return r; redirect("/x"); }`), // no exportada
      f("n.ts", `export async function n(): Promise<(R | undefined)> { if (x) return r; permanentRedirect("/x"); }`),
    ];
    const r = scan(files);
    expect(r.offenders.map((o) => `${o.file}#${o.name}`)).toEqual(["a.ts#a", "g.ts#g", "h.ts#h", "j.ts#j"]);
    expect(r.offenders.find((o) => o.name === "h")?.declared).toBe("(sin tipo declarado)");
    expect(r.redirecting).toEqual(["a.ts#a", "b.ts#b", "c.ts#c", "d.ts#d", "g.ts#g", "h.ts#h", "i.ts#i", "j.ts#j", "k.ts#k", "n.ts#n"]);
  });
});

// ── [CF6D-PORT-R2] ───────────────────────────────────────────────────────────────────────────────────────────────────

describe("[CF6D-PORT-R2] ratchet sobre el árbol", () => {
  it("toda action que redirige y devuelve un objeto declara | undefined (o | void)", () => {
    const r = scan(treeFiles());
    // Anti verde falso: las 3 del alta del portal (y las demás del barrido) tienen que aparecer como «redirigen».
    for (const k of [
      "app/(portal)/portal/incorporacion/actions.ts#completePortalOnboarding",
      "app/(portal)/portal/incorporacion/actions.ts#acceptPortalLegalUpdate",
      "lib/portal-auth.ts#verifyPortalCode",
    ]) {
      expect(r.redirecting, k).toContain(k);
    }
    expect(r.redirecting.length).toBeGreaterThanOrEqual(8);
    const msg = r.offenders.map((o) => `${o.file}:${o.line} ${o.name}: ${o.declared}`).join("\n");
    expect(r.offenders, `Declarar «Promise<Resultado | undefined>»: en el cliente la action resuelve undefined al redirigir.\n${msg}`).toEqual([]);
  });
});

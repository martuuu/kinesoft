/**
 * GA SET-3K · guards estáticos de la seguridad de la cuenta (sin comentarios: una explicación del porqué no cuenta).
 *
 * - `[GA-SET-3K-2]` C-SET12.5: `signInWithPassword(` aparece solo en el login, en la activación de una invitación y en
 *   la verificación de la contraseña actual. Cualquier otro uso abre una sesión NUEVA con el cliente de cookies (pisa
 *   `sb-*`, cambia el `session_id` y deja sin valor `kine_2fa` / `kine_stepup`: el hallazgo de §0.5).
 *   `lib/auth.ts` queda como EXCEPCIÓN TEMPORAL hasta SET-3A (C-SET12.4: `updatePasswordWithRecoverySession` pasa a
 *   `verifyCurrentPassword`); 3A la saca de la lista y este test la custodia.
 * - `[GA-SET-3K-9]` C-SET21: fuera de `scripts/`, `updateUserById(` con la clave `email` aparece solo en
 *   `lib/account-security-internal.ts` (y la firma del puerto).
 * - `[GA-SET-3K-REV-G]` M42b: `getSessionUser({ deferCutoff: true })` (identidad SIN el corte de sesiones) solo en
 *   `lib/session.ts`, que aplica el corte con su propia sentencia.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function walk(dir: string, out: string[]): void {
  for (const f of readdirSync(dir)) {
    if (f === "node_modules" || f.startsWith(".")) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|cts|js|mjs)$/.test(f)) out.push(p);
  }
}

function hits(dirs: string[], re: RegExp): string[] {
  const files: string[] = [];
  for (const d of dirs) walk(join(ROOT, d), files);
  return files
    .map((f) => relative(ROOT, f).split("\\").join("/"))
    .filter((rel) => re.test(stripComments(readFileSync(join(ROOT, rel), "utf8"))))
    .sort();
}

describe("[GA-SET-3K-2] signInWithPassword( solo en login, activación y password-check", () => {
  it("lista exacta", () => {
    expect(hits(["app", "lib", "components"], /signInWithPassword\(/)).toEqual([
      "app/api/auth/sign-in/route.ts",
      "app/invite/[token]/activate-action.ts",
      // EXCEPCIÓN TEMPORAL: SET-3A la saca (C-SET12.4).
      "lib/auth.ts",
      "lib/identity/password-check.ts",
    ]);
  });
});

describe("[GA-SET-3K-9] updateUserById con email solo en el núcleo", () => {
  // `updateUserById(<id>, { …email… })` en la misma llamada (hasta el cierre del objeto).
  const RE = /updateUserById\([^)]*?\{[^}]*\bemail\s*[:,}]/;
  it("fuera de scripts/: solo lib/account-security-internal.ts", () => {
    expect(hits(["app", "lib", "components"], RE)).toEqual(["lib/account-security-internal.ts"]);
  });
  it("el detector distingue email de emailConfirm y de comentarios", () => {
    expect(RE.test("a.updateUserById(id, { email: to })")).toBe(true);
    expect(RE.test("a.updateUserById(u, { email })")).toBe(true);
    expect(RE.test("a.updateUserById(id, { password: p, emailConfirm: true })")).toBe(false);
    expect(RE.test(stripComments("// updateUserById(id, { email: x })"))).toBe(false);
  });
});

describe("[GA-SET-3K-REV-G] la identidad sin el corte de sesiones solo en lib/session.ts", () => {
  it("deferCutoff solo en lib/session.ts (y su definición)", () => {
    expect(hits(["app", "lib", "components"], /deferCutoff\s*:\s*true/)).toEqual(["lib/session.ts"]);
  });
});

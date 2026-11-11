import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
/** [MB2-ZA] C-MB2-TIER: breakpoints crudos, matchMedia y CSS de tier en strings JS solo bajan (medido sobre bb07cf6). */
// [MB2-ZF2] recontado sobre el árbol de ZF (10-nov): `week-day-list.tsx` bajó a 0 `matchMedia(` (ZB-M1, ZF1); el resto
// igual que en bb07cf6 (/sala sigue con su CSS en strings: migrarlo es Bloque C, C1).
const ROOT = process.cwd();
function walk(d: string, out: string[], ext: RegExp) { for (const n of readdirSync(d)) { const f = join(d, n); statSync(f).isDirectory() ? walk(f, out, ext) : ext.test(n) && out.push(f); } }
function count(re: RegExp, ext: RegExp, skipComments = false): Record<string, number> {
  const files: string[] = []; for (const d of ["app", "components", "lib", "hooks"]) walk(join(ROOT, d), files, ext);
  const r: Record<string, number> = {};
  for (const f of files) {
    let t = readFileSync(f, "utf8");
    if (skipComments) t = t.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    const n = (t.match(re) ?? []).length; if (n) r[relative(ROOT, f).split(sep).join("/")] = n;
  }
  return r;
}
const RAW_BP = { "app/globals.css": 2, "components/agenda/booking-modal/booking-modal.module.css": 1, "components/agenda/reception/reception-fit.ts": 1, "components/agenda/reception/reception.module.css": 1, "components/auth/auth-shell.module.css": 2, "components/biblioteca/biblioteca.module.css": 1, "components/directory/directory.module.css": 1, "components/landing/contact.module.css": 1, "components/landing/features.module.css": 1, "components/landing/pricing.module.css": 3, "components/landing/site-header.module.css": 2, "components/landing/specialty.module.css": 1, "components/layout/ui-prefs-context.tsx": 1 };
const MATCH_MEDIA = { "components/agenda/reception/reception-fit.ts": 1, "components/agenda/views/month-view.tsx": 2, "components/configuracion/panels/mi-agenda-logic.ts": 1, "components/fichas/hc-editor-field-logic.ts": 1, "components/layout/ui-prefs-context.tsx": 3, "components/layout/ui-tier-suggest.tsx": 1, "components/patients/profile/views/evoluciones-view.tsx": 4, "lib/pwa-install-core.ts": 2, "lib/web-push-types.ts": 1 };
const JS_WIDTH_MEDIA = { "components/agenda/reception/reception-view.tsx": 2, "components/configuracion/panels/practitioners/payers-editor.tsx": 1, "components/configuracion/panels/practitioners/services-editor.tsx": 2, "components/sala/desk/desk-css.ts": 4, "components/sala/desk/desk-flow.tsx": 3, "components/sala/desk/desk-list.tsx": 2, "components/sala/sala-css.ts": 3, "lib/email/templates.ts": 1 };
function ratchet(now: Record<string, number>, base: Record<string, number>) {
  for (const [f, n] of Object.entries(now)) expect(n, `${f}: ${n} > ${base[f] ?? 0}`).toBeLessThanOrEqual(base[f] ?? 0);
}
describe("[MB2-ZA] ratchets de tier", () => {
  it("breakpoints crudos 1023/1024 (usar @media (--k-…))", () => ratchet(count(/\((?:max|min)-width:\s*10(?:23|24)(?:\.\d+)?px\)/g, /\.(tsx?|css|mjs)$/), RAW_BP));
  it("matchMedia( nuevos (usar useUiTier)", () => ratchet(count(/\bmatchMedia\s*(?:\?\.)?\s*\(/g, /\.(tsx?|css|mjs)$/), MATCH_MEDIA));
  it("@media por ancho en strings JS (pasar a .module.css)", () => ratchet(count(/@media[^{`]*\((?:max|min)-width\s*:/g, /\.tsx?$/, true), JS_WIDTH_MEDIA));
  it("ningún @media (--k-…) en JS: el plugin no lo ve y nunca matchea", () => expect(count(/@media[^{`]*\(--k-(?:tablet|tablet-down|desktop)\)/g, /\.tsx?$/, true)).toEqual({}));
});

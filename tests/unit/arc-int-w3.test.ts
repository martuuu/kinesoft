import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * BC4 INT-W3 · guards estáticos de lo que aplicó el integrador de W3.
 *
 * [ARC-INT3-1] W3-REV-1: `lib/archive-types.ts` arma los schemas de zod al cargarse; importar `ARCHIVE_COPY` de ahí en
 * runtime mete zod entero en el chunk del cliente (en `/onboarding` rompía el tope de 160 kB). La UI toma el copy de
 * `lib/archive-copy.ts` (sin imports) y de `archive-types` solo tipos. Excepción: el panel de Archivados, que es un
 * chunk diferido (`next/dynamic`) y además usa `ARCHIVE_KIND_LABEL` / `archivedByLine`.
 * [ARC-INT3-2] la pestaña Archivados se arma en la página (`access.archives`): sin esto no la ve nadie (ARC-U-CFG-H1).
 * [ARC-INT3-3] el detalle de usuario de Plataforma lee el archivo de la cuenta (ARC-U-PLAT-H1).
 */
const ROOT = join(__dirname, "../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const DEFERRED_OK = new Set([
  "components/configuracion/panels/archivados-panel.tsx",
  "components/configuracion/panels/archivados-logic.ts",
]);

describe("[ARC-INT3] BC4 W3 integración", () => {
  it("[ARC-INT3-1] la UI no importa lib/archive-types en runtime (zod fuera de los chunks del cliente)", () => {
    const offenders: string[] = [];
    for (const abs of walk(join(ROOT, "components"))) {
      const rel = relative(ROOT, abs);
      if (DEFERRED_OK.has(rel)) continue;
      const src = readFileSync(abs, "utf8");
      // Un `import { … } from "@/lib/archive-types"` que no sea `import type`.
      const re = /import\s+(?!type\b)[^;]*?from\s+["']@\/lib\/archive-types["']/g;
      if (re.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
    expect(read("lib/archive-copy.ts")).not.toMatch(/^import\s/m);
  });

  it("[ARC-INT3-2] /configuracion arma access.archives con canSeeArchives(archiveAccessOf(actor, caps))", () => {
    const src = read("app/(app)/configuracion/page.tsx");
    expect(src).toContain('import { archiveAccessOf, canSeeArchives } from "@/lib/archive-logic";');
    expect(src).toContain("archives: canSeeArchives(archiveAccessOf(actor, caps))");
  });

  it("[ARC-INT3-3] /plataforma/usuarios/[id] lee getPlatformAccountArchive y lo pasa al detalle", () => {
    const page = read("app/(platform)/plataforma/usuarios/[id]/page.tsx");
    expect(page).toContain("getPlatformAccountArchive(params.id)");
    expect(page).toContain("archive={archive}");
    expect(read("components/plataforma/users/user-detail.tsx")).toContain("<UserActions user={user} actorId={actorId} archive={archive} />");
  });
});

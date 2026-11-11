import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * [PP-INT-W1-5] Ratchet de URLs del portal armadas a mano (hallazgo #21 de PP, K-NAV en W1).
 *
 * Por qué: `lib/portal-paths.ts` es la ÚNICA fuente de URLs del portal (ADR-045: el día que cada consultorio pase a su
 * subdominio se reescribe ese módulo, no se cazan template strings por todo el repo). Cuando se escribió quedaban
 * 26 archivos armando `"/portal…"` en código (el ~35 de K-NAV contaba también los comentarios). No se migran de golpe (son de W2-W4 y de superficies vivas): cada sesión
 * que toca uno lo pasa a `portal-paths` y lo saca de `KNOWN`. Este número solo BAJA; un archivo nuevo que arme
 * `/portal…` a mano es un error (pedí el helper que falte a K-NAV/INT en vez de sumarlo acá).
 *
 * Qué cuenta (en el código sin comentarios de `app/`, `components/`, `lib/`, `hooks/` y `middleware.ts`):
 *  - un literal que EMPIEZA con `/portal` («"/portal/c/…"», «'/portal'», «`/portal/c/${slug}`»);
 *  - un `/portal` pegado a una interpolación de template («`${appUrl}/portal/…`»): mismo armado a mano con origen.
 * Seguido de `/`, `?`, `#` o el cierre del literal: «/portalX» no es el portal.
 * No cuenta `lib/portal-paths.ts` (es la fuente) ni los tests.
 */

/** Medido por el integrador de W1 (11-nov, sobre 87ac7f6 + W1): 26. INT de W2: 25 (ACC migró `lib/portal-profile.ts`). Solo baja. */
const MAX_FILES = 25;

/** Los que hoy arman `/portal…` a mano. Al migrar uno: sacarlo de acá y bajar `MAX_FILES`. */
const KNOWN = [
  "app/(portal)/portal/c/[slug]/cuenta/page.tsx",
  "app/(portal)/portal/c/[slug]/documentos/[id]/page.tsx",
  "app/(portal)/portal/c/[slug]/documentos/[id]/pdf/route.ts",
  "app/(portal)/portal/c/[slug]/documentos/page.tsx",
  "app/(portal)/portal/c/[slug]/ejercicios/page.tsx",
  "app/(portal)/portal/c/[slug]/page.tsx",
  "app/(portal)/portal/layout.tsx",
  "app/(portal)/portal/me/page.tsx",
  "app/(portal)/portal/page.tsx",
  "app/(portal)/portal/vincular/page.tsx",
  "app/robots.ts",
  "components/booking/booking-result.tsx",
  "components/booking/public-booking-wizard.tsx",
  "components/portal/portal-tabs.tsx",
  "lib/clinical-notes.ts",
  "lib/patient-documents-delivery-internal.ts",
  "lib/patient-documents.ts",
  "lib/patients.ts",
  "lib/portal-auth-internal.ts",
  "lib/portal-link-internal.ts",
  "lib/portal-vincular-copy.ts",
  "lib/portal-vincular.ts",
  "lib/portal-whatsapp-consent.ts",
  "lib/portal.ts",
  "lib/safe-next.ts",
];

const ROOT = process.cwd();
const ROOTS = ["app", "components", "lib", "hooks"];
const FILES = ["middleware.ts"];
const SOURCE = "lib/portal-paths.ts";
const EXT = /\.(ts|tsx|js|mjs)$/;

function walk(dir: string): string[] {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  for (const name of readdirSync(abs)) {
    const p = join(abs, name);
    if (statSync(p).isDirectory()) out.push(...walk(relative(ROOT, p)));
    else if (EXT.test(name)) out.push(relative(ROOT, p));
  }
  return out;
}

/**
 * Saca comentarios conservando las líneas. `//` solo cuenta al principio o después de un blanco (así `https://…` en
 * un string queda) y el bloque solo después de blanco, `{` o `(` (no un glob `image/*`). Mismo criterio que
 * `cf5-path-separators`: un `/portal` citado en un comentario («ver /portal/me») no es una URL armada.
 */
function stripComments(src: string): string {
  return src
    .replace(/(^|[\s{(])\/\*[\s\S]*?\*\//g, (m, pre: string) => pre + m.slice(pre.length).replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/.*$/gm, (_m, pre: string) => pre);
}

// Literal que arranca con /portal, o /portal pegado al cierre de una interpolación `${…}`.
const HAND_BUILT = /(?:["'`]|\})\/portal(?=[/?#"'`]|$)/m;

export function buildsPortalUrlByHand(src: string): boolean {
  return HAND_BUILT.test(stripComments(src));
}

function offenders(): string[] {
  const files = [...ROOTS.flatMap(walk), ...FILES.filter((f) => existsSync(join(ROOT, f)))];
  return [...new Set(files)]
    .filter((f) => f !== SOURCE)
    .filter((f) => buildsPortalUrlByHand(readFileSync(join(ROOT, f), "utf8")))
    .sort();
}

describe("[PP-INT-W1-5] URLs del portal: solo desde lib/portal-paths.ts (ratchet)", () => {
  it("el detector ve lo que tiene que ver (sin falso verde)", () => {
    expect(buildsPortalUrlByHand(`redirect("/portal/me")`)).toBe(true);
    expect(buildsPortalUrlByHand("const u = `/portal/c/${slug}/turnos`;")).toBe(true);
    expect(buildsPortalUrlByHand("const u = `${appUrl}/portal`;")).toBe(true);
    expect(buildsPortalUrlByHand(`revalidatePath('/portal')`)).toBe(true);
    // Comentarios, otros paths y la palabra suelta no cuentan.
    expect(buildsPortalUrlByHand(`// ver "/portal/me"\nconst x = 1;`)).toBe(false);
    expect(buildsPortalUrlByHand(`/* "/portal/c/x" */ const x = 1;`)).toBe(false);
    expect(buildsPortalUrlByHand(`const a = "/portales"; const b = "portal";`)).toBe(false);
    // La fuente sí los arma (si esto da false, el detector se rompió y todo lo demás pasaría en vacío).
    expect(buildsPortalUrlByHand(readFileSync(join(ROOT, SOURCE), "utf8"))).toBe(true);
  });

  it("ningún archivo NUEVO arma URLs `/portal…` a mano", () => {
    const fresh = offenders().filter((f) => !KNOWN.includes(f));
    expect(fresh, `Usá lib/portal-paths.ts (o pedí el helper) en:\n${fresh.join("\n")}`).toEqual([]);
  });

  it("el techo solo baja: si migraste un archivo, sacalo de KNOWN y bajá MAX_FILES", () => {
    const now = offenders();
    const migrated = KNOWN.filter((f) => !now.includes(f));
    expect(migrated, `Ya no arman /portal a mano (sacalos de KNOWN):\n${migrated.join("\n")}`).toEqual([]);
    expect(KNOWN.length).toBe(MAX_FILES);
    expect(now.length).toBeLessThanOrEqual(MAX_FILES);
  });
});

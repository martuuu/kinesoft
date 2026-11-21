/**
 * GA SET (C-SET6): «un solo hogar por opción», como test. El control que CAMBIA una opción de la tabla §2.4 del diseño
 * (`wip-20/ga-set-design.md`) lleva `data-set-home="<id>"` en su contenedor, y cada id aparece EXACTAMENTE una vez en
 * `components/**` (fuente, sin comentarios). Un enlace o un estado de solo lectura que la nombra desde otro lado lleva
 * `data-set-link="<id>"`.
 *
 * Lo crea SET-1 (sesión 1-A); cada sesión de SET-2 afirma lo suyo en su test, primero como `it.fails`:
 *   expect(homesOf("contacto")).toEqual(["components/configuracion/panels/clinic-contact-card.tsx:42"]);
 *
 * Devuelve `archivo:línea` (rutas relativas a la raíz del repo, con `/`). Lee el disco en cada llamada: un test que
 * escribe un fixture no tiene que invalidar nada.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const SCAN = ["components"];
const EXT = /\.(ts|tsx)$/;

function walk(dir: string, out: string[]): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      walk(p, out);
    } else if (EXT.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * Saca comentarios conservando los saltos de línea (los números de línea siguen valiendo). Mismo criterio que el
 * ratchet de separadores (`tests/unit/cf5-path-separators.test.ts`): el `//` cuenta solo al principio o después de
 * un blanco (no rompe `https://`), y el bloque, después de blanco, `{` o `(` (también `{/* … *\/}` de JSX).
 */
export function stripComments(src: string): string {
  return src
    .replace(/(^|[\s{(])\/\*[\s\S]*?\*\//g, (m, pre: string) => pre + m.slice(pre.length).replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/.*$/gm, (_m, pre: string) => pre);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Dónde aparece `attr="<id>"` (o `attr={"<id>"}`), como `archivo:línea`. */
export function markersOf(attr: "data-set-home" | "data-set-link", id: string, roots: readonly string[] = SCAN): string[] {
  const re = new RegExp(`\\b${attr}=(?:"${escapeRe(id)}"|\\{"${escapeRe(id)}"\\})`, "g");
  const hits: string[] = [];
  for (const root of roots) {
    for (const file of walk(join(ROOT, root), [])) {
      const code = stripComments(readFileSync(file, "utf8"));
      if (!code.includes(attr)) continue;
      const rel = relative(ROOT, file).split(sep).join("/");
      for (const m of code.matchAll(re)) {
        const line = code.slice(0, m.index).split("\n").length;
        hits.push(`${rel}:${line}`);
      }
    }
  }
  return hits.sort();
}

/** El hogar de una opción (tiene que ser exactamente uno). */
export function homesOf(id: string): string[] {
  return markersOf("data-set-home", id);
}

/** Los enlaces o estados de solo lectura que la nombran desde otro lado. */
export function linksOf(id: string): string[] {
  return markersOf("data-set-link", id);
}

/** Todos los ids con hogar o enlace en `components/**` (para un test que recorra la tabla §2.4 entera). */
export function allSetMarkerIds(): { homes: string[]; links: string[] } {
  const homes = new Set<string>();
  const links = new Set<string>();
  const re = /\bdata-set-(home|link)=(?:"([^"]+)"|\{"([^"]+)"\})/g;
  for (const root of SCAN) {
    for (const file of walk(join(ROOT, root), [])) {
      const code = stripComments(readFileSync(file, "utf8"));
      for (const m of code.matchAll(re)) (m[1] === "home" ? homes : links).add(m[2] ?? m[3]);
    }
  }
  return { homes: [...homes].sort(), links: [...links].sort() };
}

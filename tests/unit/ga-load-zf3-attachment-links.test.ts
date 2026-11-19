/**
 * [GA-LOAD-ZF3-1] Los links a una ruta que responde `Content-Disposition: attachment` FUERA de `app/api/` llevan
 * `data-nav-ignore` (`NAV_IGNORE_ATTR` de `lib/nav-progress-script.ts`).
 *
 * Por qué: el script de la barra de navegación (LOAD-K) prende con el clic y apaga cuando cambia la URL. Una descarga
 * no cambia la URL (el navegador baja el archivo y se queda en la página), así que la barra quedaba prendida hasta el
 * tope de 20 s. Las descargas por `/api/` ya las ignora el script por prefijo; estas tres no están bajo `/api/` (revisor
 * de la corrida 3, M1): el `.ics` del turno en la agenda, el `.ics` del paciente (`/booking/<id>/ics`, portal y
 * turnero) y el PDF de un documento del portal.
 *
 * Por qué un atributo en el link y no un prefijo en el script: las tres rutas no comparten prefijo, y por debajo de
 * esos mismos prefijos hay páginas de verdad (`/agenda/turno/<id>`, `/booking/<id>`, `/portal/c/<slug>/documentos/<id>`)
 * cuya navegación SÍ tiene que mostrar la barra. Un sufijo (`/ics`, `/pdf`, `/calendario`) acoplaría el script en
 * línea a nombres de rutas de la app y fallaría en silencio con la próxima. El atributo es declarativo en el link y
 * este test cierra el hueco desde el lado de las rutas: descubre solas las `route.ts` con `attachment`, y cualquier
 * link nuevo que apunte a una de ellas sin el atributo falla acá.
 *
 * El link usa el atributo literal (`data-nav-ignore=""`) y no importa la constante: importar `lib/nav-progress-script`
 * en un client component metería el string entero del script en el chunk (`/agenda` está en 179,9 de 180 kB).
 * El test sí la importa y afirma que el literal es el mismo.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NAV_IGNORE_ATTR } from "@/lib/nav-progress-script";
import { maskComments } from "@/tests/helpers/load-scan";
import { jsxAttr, readJsxOpenTag } from "@/tests/helpers/save-scan";

const ROOT = process.cwd();

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(relative(ROOT, full).split(sep).join("/"));
  }
}

type AttachmentRoute = { file: string; pattern: RegExp; marker: string; path: string };

/** `app/(portal)/portal/c/[slug]/documentos/[id]/pdf/route.ts` → `/portal/c/[slug]/documentos/[id]/pdf`. */
function routePath(file: string): string {
  return (
    "/" +
    file
      .replace(/^app\//, "")
      .replace(/\/route\.tsx?$/, "")
      .split("/")
      .filter((seg) => !/^\(.*\)$/.test(seg))
      .join("/")
  );
}

/**
 * La ruta como regex sobre el TEXTO de un href: un segmento dinámico matchea un `${…}` de template o un literal. Vale
 * absoluto (`https://…/booking/x/ics`) o relativo, y con query o hash.
 */
function routePattern(path: string): RegExp {
  const dyn = "(?:\\$\\{[^}]*\\}|[^/\"'`?#\\s{}]+)";
  const body = path
    .split("/")
    .filter(Boolean)
    .map((seg) => (/^\[.*\]$/.test(seg) ? dyn : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`/${body}(?=[?#"'\`]|$)`);
}

function attachmentRoutes(files: ReadonlyArray<{ rel: string; text: string }>): AttachmentRoute[] {
  const out: AttachmentRoute[] = [];
  for (const f of files) {
    if (!/\/route\.tsx?$/.test(f.rel) || f.rel.startsWith("app/api/")) continue;
    if (!/attachment/i.test(maskComments(f.text))) continue;
    const path = routePath(f.rel);
    const statics = path.split("/").filter((s) => s && !/^\[.*\]$/.test(s));
    out.push({ file: f.rel, path, pattern: routePattern(path), marker: statics[statics.length - 1].toLowerCase() });
  }
  return out;
}

/** Partes de los identificadores de una expresión: `clinicDocumentPdf` → clinic, document, pdf; `ics_url` → ics, url. */
function identParts(expr: string): string[] {
  const out: string[] = [];
  for (const id of expr.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, " ").match(/[A-Za-z_$][\w$]*/g) ?? []) {
    for (const p of id.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_$]+/)) if (p) out.push(p.toLowerCase());
  }
  return out;
}

/** El inicializador de `const name = …` (hasta `;` o fin de línea), para resolver `href={ics}` a su template. */
function localInit(text: string, name: string): string {
  const m = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}\\s*=\\s*([^;\\n]*)`).exec(text);
  return m ? m[1] : "";
}

const LINK_OPEN = /<(a|Link|ButtonLink)(?=[\s>/])/g;

type AttachmentLink = { rel: string; line: number; route: string; ignored: boolean; href: string };

/** Cada `<a|Link|ButtonLink>` cuyo href apunta (por texto o por nombre) a una de las rutas `attachment`. */
function attachmentLinks(
  files: ReadonlyArray<{ rel: string; text: string }>,
  routes: readonly AttachmentRoute[]
): AttachmentLink[] {
  const out: AttachmentLink[] = [];
  for (const f of files) {
    if (!f.rel.endsWith(".tsx")) continue;
    const text = maskComments(f.text);
    LINK_OPEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LINK_OPEN.exec(text))) {
      const tag = readJsxOpenTag(text, m.index);
      if (!tag) continue;
      const href = jsxAttr(tag, "href");
      if (href === undefined) continue;
      // `/api/…` ya lo ignora el script por prefijo.
      if (/^\s*["'`]?\/api\//.test(href)) continue;
      const bare = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(href)?.[1];
      const expr = bare ? `${href} ${localInit(text, bare)}` : href;
      const parts = identParts(expr);
      const hit = routes.find((r) => r.pattern.test(expr) || parts.includes(r.marker));
      if (!hit) continue;
      const ignored = new RegExp(`\\s${NAV_IGNORE_ATTR}(?=[\\s=/>])`).test(tag);
      out.push({ rel: f.rel, line: text.slice(0, m.index).split("\n").length, route: hit.path, ignored, href: href.trim() });
    }
  }
  return out;
}

function repoFiles(): Array<{ rel: string; text: string }> {
  const rels: string[] = [];
  for (const d of ["app", "components"]) walk(join(ROOT, d), rels);
  return rels.filter((r) => /\.tsx?$/.test(r)).map((rel) => ({ rel, text: readFileSync(join(ROOT, rel), "utf8") }));
}

describe("[GA-LOAD-ZF3-1] links a rutas que responden attachment fuera de /api llevan data-nav-ignore", () => {
  const files = repoFiles();
  const routes = attachmentRoutes(files);
  const links = attachmentLinks(files, routes);

  it("[GA-LOAD-ZF3-1] descubre las rutas attachment de fuera de /api (el guard no pasa en vacío)", () => {
    expect(routes.map((r) => r.path).sort()).toEqual(
      expect.arrayContaining(["/agenda/turno/[id]/calendario", "/booking/[id]/ics", "/portal/c/[slug]/documentos/[id]/pdf"])
    );
    expect(routes.every((r) => !r.file.startsWith("app/api/"))).toBe(true);
  });

  it("[GA-LOAD-ZF3-1] encuentra los cuatro links conocidos", () => {
    const at = links.map((l) => l.rel);
    expect(at).toEqual(
      expect.arrayContaining([
        "components/agenda/booking-drawer/calendar-actions.tsx",
        "components/portal/clinic/booking-blocks.tsx",
        "components/booking/result-extras.tsx",
        "app/(portal)/portal/c/[slug]/documentos/[id]/page.tsx",
      ])
    );
  });

  it("[GA-LOAD-ZF3-1] todos llevan el escape (si no, la barra queda prendida 20 s después de bajar el archivo)", () => {
    const missing = links.filter((l) => !l.ignored).map((l) => `${l.rel}:${l.line} → ${l.route} (href={${l.href}})`);
    expect(missing, `Sin ${NAV_IGNORE_ATTR}:\n${missing.join("\n")}`).toEqual([]);
  });

  it("[GA-LOAD-ZF3-1] el detector: por template, por nombre, por const local; no /api, ni otras rutas (anti-false-green)", () => {
    const synthRoutes = attachmentRoutes([
      { rel: "app/(app)/agenda/turno/[id]/calendario/route.ts", text: `headers: { "Content-Disposition": "attachment" }` },
      { rel: "app/(booking)/booking/[id]/ics/route.ts", text: `"Content-Disposition": \`attachment; filename="x"\`` },
      { rel: "app/(app)/agenda/turno/[id]/otra/route.ts", text: `// attachment en un comentario no cuenta\nreturn json(x);` },
      { rel: "app/api/x/export/route.ts", text: `"attachment"` },
    ]);
    expect(synthRoutes.map((r) => [r.path, r.marker])).toEqual([
      ["/agenda/turno/[id]/calendario", "calendario"],
      ["/booking/[id]/ics", "ics"],
    ]);
    const tsx = (rel: string, text: string) => ({ rel, text });
    const found = attachmentLinks(
      [
        tsx("a.tsx", "<a href={`/agenda/turno/${id}/calendario`}>.ics</a>"),
        tsx("b.tsx", `<a href={icsUrl} data-nav-ignore="">.ics</a>`),
        tsx("c.tsx", ["const ics = `/agenda/turno/${encodeURIComponent(b.id)}/calendario`;", "<a href={ics}>Apple</a>"].join("\n")),
        tsx("d.tsx", `<Link href={bookingIcs(id, t)}>x</Link>`),
        tsx("e.tsx", `<a href="https://app.test/booking/abc/ics?t=1">x</a>`),
        // − páginas bajo los mismos prefijos, /api, nombres que solo contienen el marcador, .ts
        tsx("f.tsx", "<a href={`/agenda/turno/${id}`}>Turno</a><Link href={`/booking/${id}`}>Gestionar</Link>"),
        tsx("g.tsx", "<a href={`/api/agenda/export?ics=1`}>x</a>"),
        tsx("h.tsx", `<a href={physicsUrl}>x</a><a href={statistics}>y</a>`),
        tsx("i.ts", "<a href={`/booking/${id}/ics`}>x</a>"),
      ],
      synthRoutes
    );
    expect(found.map((l) => [l.rel, l.ignored])).toEqual([
      ["a.tsx", false],
      ["b.tsx", true],
      ["c.tsx", false],
      ["d.tsx", false],
      ["e.tsx", false],
    ]);
  });
});

/**
 * [CF3-SDR] Slugs reservados = rutas de primer nivel REALES de la app (§30, D-CF3-10; Anexo R «Sede digital»).
 *
 * Por qué: la sede digital vive en `/<slug>` (`app/(sede)/[slug]/`). Next resuelve primero los segmentos estáticos, así
 * que un consultorio con slug `caja` tendría su sede tapada por `/caja` (la caja del día) sin que nadie lo note. Hasta
 * CF3 la lista `RESERVED_SLUGS` se mantenía a mano y le faltaban 21 (caja, cobros, pagar, consultorios, contacto, los
 * archivos de metadata…). Este test la deriva del árbol `app/` (carpetas, entrando a los route groups `(x)`, más los
 * archivos de metadata y los de `public/`) y exige que cada segmento sea un slug inválido: reservado, o que no pase
 * `SLUG_RE` (p. ej. `tv`, `sw`: menos de 3 letras).
 *
 * Excepciones (no son segmentos que puedan chocar):
 *   - `[slug]` y cualquier `[x]` / `[...x]`: dinámicos, son justamente la sede.
 *   - `_*`: carpetas privadas de Next (no generan ruta).
 *   - `@x` (slots paralelos) y `(x)` (route groups): no son segmento de URL; a los grupos se entra.
 *   - Archivos especiales de Next (layout, page, error, not-found, template, loading, default, route, global-error) y
 *     `globals.css`: no generan una ruta propia.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { RESERVED_SLUGS, SLUG_RE, autoSlugBase, isValidSlug, slugify } from "@/lib/onboarding-logic";

const ROOT = process.cwd();
const APP = join(ROOT, "app");
const PUBLIC = join(ROOT, "public");

/** Archivos de `app/` que NO generan una URL propia (convenciones de Next). */
const NEXT_SPECIAL_FILES = new Set([
  "layout",
  "page",
  "error",
  "global-error",
  "not-found",
  "template",
  "loading",
  "default",
  "route",
  "globals",
  "middleware",
  "instrumentation",
]);

const isDir = (p: string) => statSync(p).isDirectory();
const stripExt = (name: string) => name.replace(/\.[^.]+$/, "");

/** Segmentos de primer nivel bajo `dir`, entrando a los route groups `(x)`. `dynamic` junta los `[x]` (excluidos a propósito). */
function topLevelSegments(dir: string): { segments: Set<string>; dynamic: string[] } {
  const segments = new Set<string>();
  const dynamic: string[] = [];
  if (!existsSync(dir)) return { segments, dynamic };
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (isDir(p)) {
      if (/^\(.+\)$/.test(name)) {
        const inner = topLevelSegments(p);
        inner.segments.forEach((s) => segments.add(s));
        dynamic.push(...inner.dynamic);
      } else if (name.startsWith("[")) dynamic.push(name);
      else if (name.startsWith("_") || name.startsWith("@")) continue;
      else segments.add(name);
    } else {
      // Metadata routes (`robots.ts` → /robots.txt, `icon.svg` → /icon.svg, `favicon.ico`…): la URL lleva el nombre.
      const base = stripExt(name);
      if (!NEXT_SPECIAL_FILES.has(base)) segments.add(base);
    }
  }
  return { segments, dynamic };
}

/** `public/offline.html` → `offline`; `public/icons/` → `icons`. */
function publicSegments(): Set<string> {
  if (!existsSync(PUBLIC)) return new Set();
  return new Set(readdirSync(PUBLIC).filter((n) => !n.startsWith(".")).map((n) => (isDir(join(PUBLIC, n)) ? n : stripExt(n))));
}

describe("[CF3-SDR] RESERVED_SLUGS cubre las rutas de primer nivel de app/ y public/", () => {
  const { segments } = topLevelSegments(APP);
  const all = [...new Set([...segments, ...publicSegments()])].sort();

  it("sanidad: la derivación encuentra rutas reales, entra a los grupos y ve la metadata (no pasa en vacío)", () => {
    // Directas, dentro de un grupo y metadata: si alguna desaparece, la derivación dejó de mirar ese caso.
    for (const s of ["onboarding", "agenda", "caja", "login", "pagar", "terminos", "tv", "robots", "sitemap", "favicon", "icon"])
      expect(all, s).toContain(s);
    expect(all).toContain("offline"); // public/offline.html
    expect(all.length).toBeGreaterThan(40);
    // Ni grupos, ni archivos especiales, ni dinámicos se cuelan como segmento.
    for (const s of ["(app)", "layout", "page", "not-found", "globals", "[slug]"]) expect(all).not.toContain(s);
  });

  it("sanidad: no baja a segundo nivel (`app/icons/[name]` no es segmento) y sí ve `c` dentro de `(booking)`", () => {
    expect(all).toContain("c");
    expect(all).not.toContain("[name]");
  });

  it("todo segmento de primer nivel es un slug inválido (reservado o fuera de SLUG_RE)", () => {
    const free = all.filter((s) => isValidSlug(s));
    expect(free, `segmentos que un consultorio podría tomar como slug: ${free.join(", ")}`).toEqual([]);
  });

  // GA · SLUG-UX (20-nov): `slugify` ya no esquiva la reserva (el alta la avisa y sugiere); el que no cae en ella es el
  // camino automático, `autoSlugBase` / `pickFreeSlug` (Plataforma, script).
  it("los 21 de CF3 (Anexo R) están reservados y el slug automático no cae en ellos", () => {
    const CF3 = [
      "caja", "cobros", "planes", "sala", "pagar", "profesionales", "consultorios", "privacidad", "terminos", "contacto",
      "mantenimiento", "plataforma-mfa", "icons", "apple-icon", "opengraph-image", "icon", "favicon", "manifest",
      "robots", "sitemap", "offline",
    ];
    for (const s of CF3) {
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect(isValidSlug(autoSlugBase(s)), `autoSlugBase(${s})`).toBe(true);
    }
  });

  // [GA-WEB-0A-1] Plan «GA» §5.2: las páginas públicas del sitio de la marca (`/funcionalidades`, `/precios`, `/seguridad`,
  // `/para/<tipo>`, `/ayuda`) se reservan en WEB-0 A, ANTES de que existan sus carpetas. La derivación de arriba solo ve lo
  // que ya está en `app/`: sin este caso, un alta entre hoy y el deploy de las páginas podría tomar uno de estos slugs. Los
  // cinco tienen forma de slug (pasan `SLUG_RE`), así que lo único que los frena es la reserva. En prod los chequea
  // `pre.WEB.reservedSlugs` (`tests/unit/ga-web0a-precheck.test.ts`).
  it("[GA-WEB-0A-1] los cinco slugs de las páginas públicas de GA están reservados aunque sus rutas todavía no existan", () => {
    for (const s of ["funcionalidades", "precios", "seguridad", "ayuda", "para"]) {
      expect(SLUG_RE.test(s), s).toBe(true);
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect(isValidSlug(s), s).toBe(false);
      expect(isValidSlug(autoSlugBase(s)), `autoSlugBase(${s})`).toBe(true);
    }
    // La reserva es exacta: los que empiezan igual siguen libres (`para-consultorio` es lo que devuelve
    // `autoSlugBase("Para")` desde [GA-SEO-02]/SLUG-UX; antes `slugify`, y antes de eso `para-kine`).
    for (const s of ["paraiso-kine", "para-kine", "para-consultorio", "precioso", "ayudarte", "seguridad-vial", "funcionalidades-kine"])
      expect(isValidSlug(s), s).toBe(true);
    expect(autoSlugBase("Para")).toBe("para-consultorio");
    expect(slugify("Para")).toBe("para");
  });

  // [GA-SEO-01] Plan «GA» §5.7 (SEO-0): los slugs de primer nivel que va a usar el SEO (comparativas, contenido, casos,
  // landings por disciplina y por intención) se reservan YA, igual que [GA-WEB-0A-1]: sus carpetas no existen y un alta
  // en el medio tomaría el slug. Varios son nombres plausibles de consultorio («Kinesiología», «Turnos», «Osteopatía»):
  // el alta no se rompe: avisa y sugiere (SLUG-UX); el automático les agrega `-consultorio` (`-kine` hasta [GA-SEO-02]) y `pickFreeSlug` numera
  // después (`kinesiologia-consultorio-2`). En prod los
  // chequea `pre.WEB.reservedSlugs` ([GA-WEB-0A-5]).
  const SEO_SLUGS = [
    "alternativas", "comparar", "blog", "guias", "recursos", "novedades", "demo",
    "clientes", "casos", "kinesiologia", "osteopatia", "turnos", "turnero", "soporte",
  ];
  it("[GA-SEO-01] los catorce slugs del SEO están reservados aunque sus rutas todavía no existan", () => {
    for (const s of SEO_SLUGS) {
      expect(SLUG_RE.test(s), s).toBe(true);
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect(isValidSlug(s), s).toBe(false);
      expect(isValidSlug(autoSlugBase(s)), `autoSlugBase(${s})`).toBe(true);
    }
  });

  it("[GA-SEO-01] un consultorio que se llama como uno de ellos: el alta lo ve reservado y el automático le suma `-consultorio`; la reserva es exacta", () => {
    expect(slugify("KINESIOLOGIA")).toBe("kinesiologia");
    expect(autoSlugBase("KINESIOLOGIA")).toBe("kinesiologia-consultorio");
    expect(autoSlugBase("Turnero")).toBe("turnero-consultorio");
    // Con más palabras no choca: la reserva no es por prefijo.
    expect(slugify("Kinesiología Integral")).toBe("kinesiologia-integral");
    expect(slugify("Osteopatía del Sur")).toBe("osteopatia-del-sur");
    expect(slugify("Turnos Kine Palermo")).toBe("turnos-kine-palermo");
    for (const s of ["kinesiologia-integral", "osteopatia-sur", "blogkine", "demos", "casos-clinicos", "soporte-vital"])
      expect(isValidSlug(s), s).toBe(true);
  });

  // [GA-SEO-02] Decisión de Martin del 20-nov (plan «GA» §2c): el sufijo para un nombre que cae en un slug reservado pasa
  // de `-kine` a `-consultorio`, porque «Osteopatía» → `osteopatia-kine` le queda mal a un osteópata. Solo cambia el
  // slug que se propone en un alta nueva: el guardado de un consultorio existente no se recalcula. Enmienda del mismo
  // día (SLUG-UX): el sufijo ya no es automático en el alta (es una sugerencia, `[GA-SLUG-UX3]`); lo conserva solo el
  // camino sin persona que elija, `autoSlugBase`.
  it("[GA-SEO-02] el sufijo de un slug reservado es `-consultorio`, el resultado es válido, cabe en 40 y nunca es otro reservado", () => {
    const cases: Array<[string, string]> = [
      ["Osteopatía", "osteopatia-consultorio"],
      ["Kinesiología", "kinesiologia-consultorio"],
      ["Turnos", "turnos-consultorio"],
      ["Demo", "demo-consultorio"],
    ];
    for (const [name, slug] of cases) {
      expect(autoSlugBase(name), name).toBe(slug);
      expect(isValidSlug(slug), slug).toBe(true);
    }
    // Un nombre largo no reservado no lleva sufijo: se recorta a 40 sin guion colgando (36 hasta SLUG-UX).
    const long = slugify("Centro de Kinesiología y Osteopatía Integral del Sur de Buenos Aires");
    expect(long).toBe("centro-de-kinesiologia-y-osteopatia-inte");
    expect(isValidSlug(long)).toBe(true);
    // Todo reservado con forma de slug, pasado por `autoSlugBase`, da un slug válido (≤ 40, `SLUG_RE`) que no es reservado.
    for (const r of RESERVED_SLUGS) {
      const s = autoSlugBase(r);
      expect(s.length, r).toBeLessThanOrEqual(40);
      expect(isValidSlug(s), `autoSlugBase(${r}) = ${s}`).toBe(true);
      expect(s.endsWith("-kine"), r).toBe(false);
    }
    // `elegir-consultorio` es el único reservado que termina en el sufijo: su base (`elegir`) no es reservada, así que
    // ningún nombre lo produce por el sufijo. Si alguien reserva `elegir` (u otra base así), esto lo frena.
    for (const r of RESERVED_SLUGS) {
      if (!r.endsWith("-consultorio")) continue;
      expect(RESERVED_SLUGS.has(r.slice(0, -"-consultorio".length)), r).toBe(false);
    }
    // Los cortos siguen cayendo a «consultorio» (no reservado; sí lo es «consultorios»).
    expect(slugify("Tu")).toBe("consultorio");
    expect(isValidSlug("consultorio")).toBe(true);
  });

  // [GA-SIT-RSV1] Plan «GA» §5.3 (SIT, C-SIT19; C6-H2 de wip-20/ga-c6-design.md): `/v/<token>` es la ruta de la vista previa
  // del Sitio con link privado. Se reserva YA aunque los links `/v/` se difieran (recorte de Martin del 21-nov): un alta
  // nueva no puede tomar `v` (SLUG_RE pide 3..40), pero un ALIAS o un slug viejo sí (`SITE_SLUG_RE` de la sede acepta 1
  // carácter), y el portal, la PWA y los avisos miran `RESERVED_SLUGS`. En prod lo chequea `pre.SIT.reservedSlugs`
  // (lista literal `SIT_NEW_RESERVED_SLUGS`, `tests/unit/ga-c6-precheck.test.ts`).
  it("[GA-SIT-RSV1] `v` (vista previa del Sitio) está reservado aunque su ruta todavía no exista; la reserva es exacta", () => {
    expect(RESERVED_SLUGS.has("v")).toBe(true);
    expect(isValidSlug("v")).toBe(false);
    for (const s of ["vida-kine", "vkine", "v-salud", "vital"]) expect(isValidSlug(s), s).toBe(true);
  });

  it("slugs de sede que se parecen a una ruta siguen siendo válidos (la reserva es exacta, no por prefijo)", () => {
    for (const s of ["tvsalud", "salamanca-kine", "cajal-kine", "planeta-salud", "contactokine", "iconica"]) {
      expect(SLUG_RE.test(s), s).toBe(true);
      expect(isValidSlug(s), s).toBe(true);
    }
  });
});

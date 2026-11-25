import { describe, it, expect, vi } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
// CF3 (SD-U): el sitemap suma las sedes prendidas (lectura de la base); acá sin sedes (las fija cf3-sede-sitemap).
vi.mock("@/lib/clinic-site-internal", () => ({ listEnabledSiteSlugs: async () => [] }));
// GA SIT-WEB: `/consultorios` entra al sitemap solo con ≥ `SHOWCASE_INDEX_MIN` consultorios listados (Q-4). Por
// defecto la lista vacía; `[GA-SIT-WEB-SM*]` la llena.
const showcase = vi.hoisted(() => ({ entries: [] as unknown[] }));
vi.mock("@/lib/clinic-showcase-internal", () => ({
  getClinicShowcase: async () => ({ version: 1, builtAt: "", entries: showcase.entries }),
}));
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { env } from "@/lib/env";
import { MODULE_SLUGS, SEGMENT_SLUGS, findMarketingRoute, sitemapEntries } from "@/lib/marketing/routes";

/**
 * [BO1-D] robots.txt y sitemap.xml (AUDIT `sin-sitemap-robots`). Se llama a las funciones reales de
 * `app/robots.ts` / `app/sitemap.ts` (las que Next sirve como /robots.txt y /sitemap.xml).
 */
const BASE = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");

/**
 * [CF3-SDR] Matcher de robots.txt con la semántica de Google (RFC 9309 + `$`/`*`): gana la regla más larga que matchea;
 * empate → allow. Se evalúa el path real en vez de buscar strings en la lista, porque desde CF3 las reglas son exactas
 * (`/tv$`, `/tv/`, `/tv?`) y lo que importa es qué URL queda bloqueada, no cómo está escrita la regla.
 */
function ruleRe(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}
function isAllowed(path: string, allow: string[], disallow: string[]): boolean {
  const best = (rules: string[]) =>
    Math.max(-1, ...rules.filter((r) => r !== "" && ruleRe(r).test(path)).map((r) => r.length));
  return best(allow) >= best(disallow);
}

describe("robots", () => {
  const r = robots();
  const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
  const star = rules.find((x) => x.userAgent === "*")!;
  const allow = ([] as string[]).concat(star.allow ?? []);
  const disallow = ([] as string[]).concat(star.disallow ?? []);
  const allowed = (p: string) => isAllowed(p, allow, disallow);

  it("permite la landing y el turnero público", () => {
    expect(allow).toEqual(expect.arrayContaining(["/", "/c/"]));
    for (const p of ["/", "/c/movare/booking", "/c/movare/booking?pro=abc"]) expect(allowed(p), p).toBe(true);
  });

  it.each([
    "/plataforma",
    "/api/",
    "/portal",
    "/dashboard",
    "/agenda",
    "/pacientes",
    "/sala",
    "/configuracion",
    "/planes",
    "/diagnostico",
    "/reportes",
    "/invite/",
    "/auth/",
    "/onboarding",
    "/reset",
    "/booking/",
    "/elegir-consultorio",
  ])("bloquea %s", (p) => {
    expect(allowed(p), p).toBe(false);
  });

  it("no bloquea por accidente la landing, el login ni el turnero", () => {
    for (const p of ["/", "/login", "/c/"]) {
      expect(disallow).not.toContain(p);
      expect(allowed(p), p).toBe(true);
    }
  });

  // [TP-3i] §25.2 hallazgo 14: el link de pago lleva un token en la URL (como `/invite/` y `/booking/`); la página
  // además lleva `noindex`. `/cobros` (TP-3g) es un segmento nuevo de la app.
  it("[TP-3i] bloquea /pagar/ y /cobros", () => {
    expect(allowed("/pagar/tok123")).toBe(false);
    expect(allowed("/cobros")).toBe(false);
  });

  // [TP-3i] La lista de la app se mantenía a mano («si se agrega un segmento nuevo, sumarlo acá»): ahora se afirma
  // contra el árbol real de `app/(app)/*`, así un segmento nuevo que nadie sume al disallow rompe acá.
  it("[TP-3i] todo segmento de app/(app)/* está bloqueado (exacto, subrutas y con query)", () => {
    const dir = join(process.cwd(), "app", "(app)");
    const segments = readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory() && !f.startsWith("("));
    expect(segments.length).toBeGreaterThan(5);
    for (const seg of [...segments, "cobros"])
      for (const p of [`/${seg}`, `/${seg}/x`, `/${seg}?d=2026-11-04`]) expect(allowed(p), p).toBe(false);
  });

  // [TV-1c] Las pantallas de sala (`/tv`) muestran nombres de pacientes con una cookie de dispositivo: un buscador no
  // tiene nada que hacer ahí (la página además lleva `noindex`).
  it("[TV-1c] bloquea /tv", () => {
    expect(allowed("/tv")).toBe(false);
  });

  // [CF3-SDR] §30 D-CF3-10: la sede digital vive en `/<slug>`. Con el disallow por prefijo, `/tv` bloqueaba `/tvsalud`
  // y `/sala` bloqueaba `/salamanca-kine`: la sede de esos consultorios nunca se indexaba. Las reglas pasan a exactas.
  it("[CF3-SDR] /tv y /tv/x bloqueados; las sedes que empiezan igual que una ruta, permitidas", () => {
    for (const p of ["/tv", "/tv/", "/tv/vincular", "/tv?x=1", "/sala", "/sala/1", "/cuenta", "/cuenta/seguridad",
      "/cuenta-desactivada", "/plataforma", "/plataforma/consultorios", "/plataforma-mfa/verificar", "/reset", "/portal/me"])
      expect(allowed(p), p).toBe(false);
    for (const p of ["/tvsalud", "/salamanca-kine", "/agendas-kine", "/cajal-kine", "/portales-del-sur", "/reseteo",
      "/planeta-salud", "/cuentas-claras", "/tmp", "/movare"])
      expect(allowed(p), p).toBe(true);
  });

  it("[CF3-SDR] el matcher del test hace lo que dice (sin falso verde)", () => {
    expect(isAllowed("/tvsalud", ["/"], ["/tv"])).toBe(false); // prefijo pelado: el bug de antes
    expect(isAllowed("/tvsalud", ["/"], ["/tv$", "/tv/"])).toBe(true);
    expect(isAllowed("/tv", ["/"], ["/tv$"])).toBe(false);
    expect(isAllowed("/c/x", ["/", "/c/"], ["/c"])).toBe(true); // más larga gana
    expect(isAllowed("/a.b", ["/"], ["/a*b$"])).toBe(false);
  });

  it("apunta al sitemap absoluto del dominio de la app", () => {
    expect(r.sitemap).toBe(`${BASE}/sitemap.xml`);
  });
});

// ─── GA SEO-1 (plan «GA» §5.7, corrida 5) ─────────────────────────────────────────────────────────────────────────

const APP = join(process.cwd(), "app");

/** Rutas con `page.tsx` del árbol real, sin los grupos `(x)`; los segmentos dinámicos quedan como `[x]`. */
function pageRoutes(dir = APP, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name.startsWith("_") || name.startsWith("@")) continue;
      out.push(...pageRoutes(p, name.startsWith("(") ? prefix : `${prefix}/${name}`));
    } else if (name === "page.tsx") out.push(prefix || "/");
  }
  return out;
}

/** ¿El path tiene página? `[x]` matchea un segmento cualquiera. */
function hasPage(path: string, routes: string[]): boolean {
  const segs = path === "/" ? [] : path.split("/").slice(1);
  return routes.some((r) => {
    const rs = r === "/" ? [] : r.split("/").slice(1);
    // La sede `/[slug]` no cuenta: matchea cualquier primer segmento y no es una página fija del sitio.
    if (r === "/[slug]") return false;
    return rs.length === segs.length && rs.every((x, i) => /^\[[^.\]]+\]$/.test(x) || x === segs[i]);
  });
}

/** Segmentos de primer nivel de la URL: los directorios de `app/` y de sus grupos (sin `_privados` ni `@slots`). */
function firstLevelSegments(dir = APP): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!statSync(join(dir, name)).isDirectory() || name.startsWith("_") || name.startsWith("@")) continue;
    if (name.startsWith("(")) out.push(...firstLevelSegments(join(dir, name)));
    else out.push(name);
  }
  return out;
}

type SegmentClass =
  | { kind: "indexable" }
  /** Privado (sesión, token o app) o de estado: robots lo bloquea exacto, en subrutas y con consulta… */
  | { kind: "privado" | "estado" }
  /** …o solo sus subrutas (`/booking/<id>`): el segmento pelado no tiene página y el disallow termina en `/`. */
  | { kind: "privado"; subOnly: true }
  /** …salvo que `noDisallow` diga por qué no (la página se cuida con `noindex` o no es una página). */
  | { kind: "privado" | "estado"; noDisallow: string };

/**
 * [GA-SEO-1-3] Clasificación de TODO segmento de primer nivel de `app/`. Un segmento nuevo sin clasificar rompe acá:
 * quien lo suma decide si se indexa (y entra al registro o al sitemap por su lado), si es privado o si es de estado
 * (y va al disallow de `app/robots.ts`). Los de `app/(app)/*` los cubre además el test de TP-3i de arriba.
 */
const SEGMENTS: Record<string, SegmentClass> = {
  // Indexables: sitio de la marca, legales, acceso, turnero, directorio y sedes.
  funcionalidades: { kind: "indexable" },
  para: { kind: "indexable" },
  precios: { kind: "indexable" },
  seguridad: { kind: "indexable" },
  // GA WA2 LEGC-K: condiciones de contratación (precios, baja y arrepentimiento).
  condiciones: { kind: "indexable" },
  // Hoy `noindex` por metadata (esqueleto hasta AYU), pero robots no la bloquea: el buscador tiene que leer ese noindex.
  ayuda: { kind: "indexable" },
  contacto: { kind: "indexable" },
  terminos: { kind: "indexable" },
  privacidad: { kind: "indexable" },
  login: { kind: "indexable" },
  signup: { kind: "indexable" },
  c: { kind: "indexable" },
  consultorios: { kind: "indexable" },
  profesionales: { kind: "indexable" },
  "[slug]": { kind: "indexable" },
  // Privados: app (los de `app/(app)/*`), Plataforma, portal, pantallas de sala, tokens y pasos detrás de sesión.
  ...Object.fromEntries(
    readdirSync(join(APP, "(app)"))
      .filter((f) => statSync(join(APP, "(app)", f)).isDirectory() && !f.startsWith("("))
      .map((f) => [f, { kind: "privado" } as SegmentClass])
  ),
  plataforma: { kind: "privado" },
  "plataforma-mfa": { kind: "privado" },
  portal: { kind: "privado" },
  tv: { kind: "privado" },
  api: { kind: "privado", subOnly: true },
  auth: { kind: "privado", subOnly: true },
  invite: { kind: "privado", subOnly: true },
  booking: { kind: "privado", subOnly: true },
  pagar: { kind: "privado", subOnly: true },
  onboarding: { kind: "privado" },
  "elegir-consultorio": { kind: "privado" },
  cuenta: { kind: "privado" },
  reset: { kind: "privado" },
  forgot: { kind: "privado" },
  e: {
    kind: "privado",
    noDisallow:
      "link de ejercicios (C-EJ6): `noindex, nofollow` + X-Robots-Tag; sin Disallow a propósito, el crawler de la vista previa tiene que leer la página",
  },
  icons: {
    kind: "privado",
    noDisallow: "íconos del manifiesto (route handler, no una página): bloquearlos no saca nada del índice",
  },
  // De estado: pantallas a las que se llega por un bloqueo o un paso obligatorio; nada que buscar.
  mantenimiento: { kind: "estado" },
  suspendido: { kind: "estado" },
  "cuenta-desactivada": { kind: "estado" },
  "sin-acceso": { kind: "estado" },
  "verificar-acceso": { kind: "estado" },
  "aceptar-terminos": { kind: "estado" },
};

describe("[GA-SEO-1] sitemap desde el registro de rutas", () => {
  it("[GA-SEO-1-1] el sitemap es `sitemapEntries()` (orden, prioridad y frecuencia), absoluto y sin consultas", async () => {
    const entries = await sitemap();
    // Con la lista de `/consultorios` vacía, esa entrada no va (ver `[GA-SIT-WEB-SM1]`).
    const expected = sitemapEntries().filter((e) => e.path !== "/consultorios");
    expect(entries.map((e) => e.url)).toEqual(expected.map((e) => (e.path === "/" ? `${BASE}/` : `${BASE}${e.path}`)));
    entries.forEach((e, i) => {
      expect(e.priority, e.url).toBe(expected[i].priority);
      expect(e.changeFrequency, e.url).toBe(expected[i].changeFrequency);
      expect(e.url, e.url).not.toMatch(/[?#]/);
    });
  });

  it("[GA-SIT-WEB-SM1] /consultorios entra al sitemap recién con 3 consultorios listados; con 2, no", async () => {
    try {
      showcase.entries = [{}, {}];
      expect((await sitemap()).map((e) => new URL(e.url).pathname)).not.toContain("/consultorios");
      showcase.entries = [{}, {}, {}];
      const paths = (await sitemap()).map((e) => new URL(e.url).pathname);
      expect(paths).toContain("/consultorios");
      // En el lugar del registro (orden de `sitemapEntries()`).
      expect(paths.slice(0, sitemapEntries().length)).toEqual(sitemapEntries().map((e) => e.path));
    } finally {
      showcase.entries = [];
    }
  });

  it("[GA-SEO-1-1] entran las páginas de WEB-2 y los fijos de siempre; ayuda, consultorios y onboarding no", async () => {
    const paths = (await sitemap()).map((e) => new URL(e.url).pathname);
    for (const p of [
      "/",
      "/funcionalidades",
      ...MODULE_SLUGS.map((m) => `/funcionalidades/${m}`),
      ...SEGMENT_SLUGS.map((t) => `/para/${t}`),
      "/precios",
      "/seguridad",
      "/contacto",
      "/terminos",
      "/privacidad",
      "/condiciones",
      "/login",
      "/signup",
    ])
      expect(paths, p).toContain(p);
    for (const p of ["/ayuda", "/consultorios", "/onboarding", "/para"]) expect(paths, p).not.toContain(p);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("[GA-SEO-1-1] cada URL del sitemap tiene su page.tsx en app/ (nada de 404) y es indexable en el registro", async () => {
    const routes = pageRoutes();
    expect(hasPage("/funcionalidades/agenda", routes)).toBe(true); // sin falso verde: la dinámica matchea
    expect(hasPage("/consultorios-x", routes)).toBe(false); // (`/consultorios` ya existe desde SIT-WEB) y lo que no existe, no (la sede `/[slug]` no cuenta)
    expect(hasPage("/funcionalidades/agenda/x", routes)).toBe(false);
    for (const e of await sitemap()) {
      const path = new URL(e.url).pathname;
      expect(hasPage(path, routes), path).toBe(true);
      expect(findMarketingRoute(path)?.indexable, path).toBe(true);
    }
  });

  it("[GA-SEO-1-2] robots no bloquea ninguna URL del sitemap", async () => {
    const r = robots();
    const star = (Array.isArray(r.rules) ? r.rules : [r.rules]).find((x) => x.userAgent === "*")!;
    const allow = ([] as string[]).concat(star.allow ?? []);
    const disallow = ([] as string[]).concat(star.disallow ?? []);
    for (const e of await sitemap()) {
      const path = new URL(e.url).pathname;
      expect(isAllowed(path, allow, disallow), path).toBe(true);
    }
  });
});

describe("[GA-SEO-1-3] todo segmento de primer nivel de app/ está clasificado y robots lo respeta", () => {
  const r = robots();
  const star = (Array.isArray(r.rules) ? r.rules : [r.rules]).find((x) => x.userAgent === "*")!;
  const allow = ([] as string[]).concat(star.allow ?? []);
  const disallow = ([] as string[]).concat(star.disallow ?? []);
  const segments = firstLevelSegments();

  it("sin segmentos sin clasificar ni clasificaciones de segmentos que ya no existen", () => {
    expect(segments.length).toBeGreaterThan(30);
    expect(segments.filter((s) => !(s in SEGMENTS)), "segmento nuevo: clasificalo acá (y en robots si no se indexa)").toEqual([]);
    expect(Object.keys(SEGMENTS).filter((s) => !segments.includes(s)), "ya no existe: sacalo").toEqual([]);
  });

  it("privados y de estado: bloqueados exacto, en subrutas y con consulta (salvo `noDisallow` con motivo)", () => {
    for (const seg of segments) {
      const c = SEGMENTS[seg];
      if (!c || c.kind === "indexable" || "noDisallow" in c) continue;
      const paths = "subOnly" in c ? [`/${seg}/x`, `/${seg}/x?a=1`] : [`/${seg}`, `/${seg}/x`, `/${seg}?a=1`];
      for (const p of paths) expect(isAllowed(p, allow, disallow), p).toBe(false);
    }
    // Las de estado que sumó SEO-1, explícitas.
    for (const p of ["/mantenimiento", "/suspendido", "/verificar-acceso", "/aceptar-terminos", "/forgot"])
      expect(isAllowed(p, allow, disallow), p).toBe(false);
  });

  it("indexables y las excepciones: robots no las bloquea", () => {
    for (const seg of segments) {
      const c = SEGMENTS[seg];
      if (!c || (c.kind !== "indexable" && !("noDisallow" in c))) continue;
      const p = seg === "[slug]" ? "/movare" : seg === "c" ? "/c/movare/booking" : `/${seg}`;
      expect(isAllowed(p, allow, disallow), p).toBe(true);
    }
  });

  it("los disallow exactos no tapan sedes que empiezan igual (/suspendidos-kine, /mantenimiento-fisico)", () => {
    for (const p of ["/suspendidos-kine", "/mantenimiento-fisico", "/forgotten", "/verificar", "/aceptar"])
      expect(isAllowed(p, allow, disallow), p).toBe(true);
  });
});

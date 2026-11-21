/**
 * [PP-UIK] Primitivas del portal del paciente solo CSS (`components/portal/ui/*`, plan §33 §5.1, E12, PP0-a/b/g).
 *
 * Por qué existe: el portal es superficie pública (C-F7) con techo de 125 kB y no puede usar framer, `lib/motion`,
 * Drawer, Modal, Toast ni confirm del workspace (lo cuida `public-surface-imports`). Estas primitivas reemplazan eso con
 * CSS puro + `<dialog>` nativo, y este archivo fija lo que el prototipo aprobado (`design_source/pp0/`) prometió:
 * - SSR de cada primitiva (las pages de W4 son server components; un throw en el render rompe la ruta entera);
 * - la barra: flotante + oculta al scrollear por defecto (PP0-a), ajustable por prop; riel lateral por container query
 *   (PP0-g); indicador por `transform`;
 * - la hoja: `<dialog>` con `aria-labelledby` al título, cierre al tocar el fondo y Escape (nativo), isla ≤ 2 kB gz;
 * - el CSS: ninguna transición/animación de estado > 240 ms, y todas apagadas con `prefers-reduced-motion` dejando el
 *   estado final completo (la barra nunca queda oculta, la entrada de página no deja opacidad 0);
 * - sin colores literales en los módulos (tokens de `app/globals.css`; la paleta del consultorio llega por
 *   `data-palette`).
 *
 * Los componentes se importan con `import()` dentro de cada test: así el archivo carga aunque el módulo todavía no
 * exista (tests primero, `it.fails`).
 */
import { describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const nav = vi.hoisted(() => ({ pathname: "/portal/c/tmp/turnos/abc" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(""),
}));

const ROOT = process.cwd();
const UI_DIR = join(ROOT, "components/portal/ui");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const cssOf = (name: string) => strip(readFileSync(join(UI_DIR, name), "utf8"));
const moduleCssFiles = () => (existsSync(UI_DIR) ? readdirSync(UI_DIR).filter((f) => f.endsWith(".module.css")) : []);

// ── Parser mínimo de CSS: reglas con su contexto de at-rules (sin @keyframes). Alcanza para módulos escritos a mano. ──
type Rule = { selectors: string[]; body: string; ctx: string[] };
function parseRules(css: string, ctx: string[] = [], out: Rule[] = []): Rule[] {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    const inner = css.slice(open + 1, j - 1);
    if (prelude.startsWith("@keyframes")) {
      // los keyframes no son reglas: su duración la pone el `animation` que los usa
    } else if (prelude.startsWith("@")) {
      parseRules(inner, [...ctx, prelude.replace(/\s+/g, " ")], out);
    } else {
      out.push({
        selectors: prelude.split(",").map((s) => s.replace(/\s+/g, " ").trim()),
        body: inner,
        ctx,
      });
    }
    i = j;
  }
  return out;
}
/** Apertura del `<a>` con ese href (next/link pone `href` al final: no se asume orden de atributos). */
const anchorTag = (html: string, href: string) =>
  Array.from(html.matchAll(/<a\b[^>]*>/g), (m) => m[0]).find((t) => t.includes(`href="${href}"`)) ?? "";
const REDUCED = "@media (prefers-reduced-motion: reduce)";
const inReduced = (r: Rule) => r.ctx.includes(REDUCED);
/** Duraciones (ms) de las declaraciones de transición/animación del cuerpo. */
function motionDecls(body: string): { prop: string; value: string; ms: number[] }[] {
  const out: { prop: string; value: string; ms: number[] }[] = [];
  for (const m of body.matchAll(/(?:^|;|\s)(transition(?:-duration)?|animation(?:-duration)?)\s*:\s*([^;]+)/g)) {
    const value = m[2].trim();
    const ms = Array.from(
      value.matchAll(/(?<![\w-])(\d*\.?\d+)(ms|s)\b/g),
      (t) => Number(t[1]) * (t[2] === "s" ? 1000 : 1),
    );
    out.push({ prop: m[1], value, ms });
  }
  return out;
}

describe("[PP-UIK] SSR de las primitivas", () => {
  it("[PP-UIK1] PortalTabBar: nav con aria-label, links de 5 pestañas, la activa por pathname con aria-current, flotante y oculta al scrollear por defecto", async () => {
    const { PortalTabBar } = await import("@/components/portal/ui/tab-bar");
    const items = [
      {
        key: "inicio",
        href: "/portal/c/tmp",
        label: "Inicio",
        icon: h("svg", { "data-i": "inicio" }),
      },
      {
        key: "turnos",
        href: "/portal/c/tmp/turnos",
        label: "Turnos",
        icon: h("svg", null),
        badge: 2,
        badgeLabel: "2 pendientes",
      },
      {
        key: "tratamiento",
        href: "/portal/c/tmp/tratamiento",
        label: "Tratamiento",
        icon: h("svg", null),
      },
      {
        key: "pagos",
        href: "/portal/c/tmp/pagos",
        label: "Pagos",
        icon: h("svg", null),
      },
      {
        key: "perfil",
        href: "/portal/c/tmp/perfil",
        label: "Mis datos",
        icon: h("svg", null),
      },
    ];
    nav.pathname = "/portal/c/tmp/turnos/abc";
    const html = renderToStaticMarkup(h(PortalTabBar, { items, label: "Secciones del consultorio" }));
    expect(html).toMatch(/^<nav[^>]*aria-label="Secciones del consultorio"/);
    expect(html).toContain('data-variant="floating"');
    expect(html).toContain("data-autohide");
    expect(html).toContain('data-n="5"');
    expect(html.match(/<a /g)?.length).toBe(5);
    // La más larga que matchea gana: «Inicio» (/portal/c/tmp) es prefijo de todo y no puede quedar activa.
    expect(anchorTag(html, "/portal/c/tmp/turnos")).toContain('aria-current="page"');
    expect(html.match(/aria-current="page"/g)?.length).toBe(1);
    expect(html).toContain('data-i="1"');
    expect(html).toContain("2 pendientes");
    // Fija y sin ocultar, por preferencia del paciente (Ajustes).
    const fixed = renderToStaticMarkup(
      h(PortalTabBar, {
        items,
        label: "Secciones",
        variant: "fixed",
        autoHide: false,
        activeKey: "perfil",
      }),
    );
    expect(fixed).toContain('data-variant="fixed"');
    expect(fixed).not.toContain("data-autohide");
    expect(anchorTag(fixed, "/portal/c/tmp/perfil")).toContain('aria-current="page"');
  });

  it("[PP-UIK2] activeTabKey (pura): prefijo más largo por segmento, sin las externas y sin falsos prefijos", async () => {
    const { activeTabKey } = await import("@/components/portal/ui/tab-bar-logic");
    const items = [
      { key: "inicio", href: "/portal/c/tmp" },
      { key: "turnos", href: "/portal/c/tmp/turnos" },
      { key: "reservar", href: "/c/tmp/booking", external: true },
    ];
    expect(activeTabKey(items, "/portal/c/tmp")).toBe("inicio");
    expect(activeTabKey(items, "/portal/c/tmp/")).toBe("inicio");
    expect(activeTabKey(items, "/portal/c/tmp/turnos/x/y")).toBe("turnos");
    // PP-W1-FIX (B3): un segmento desconocido no es ninguna pestaña (antes «Inicio» por prefijo); igual que portal-nav.
    expect(activeTabKey(items, "/portal/c/tmp/turnosviejos")).toBeNull();
    expect(activeTabKey(items, "/c/tmp/booking")).toBeNull();
    expect(activeTabKey(items, "/portal/c/otro")).toBeNull();
    expect(activeTabKey(items, null)).toBeNull();
  });

  it("[PP-UIK3] PortalSheet: <dialog> cerrado en SSR, aria-labelledby al título, describedby a la descripción, botón Cerrar de 44", async () => {
    const { PortalSheet } = await import("@/components/portal/ui/sheet");
    const html = renderToStaticMarkup(
      h(
        PortalSheet,
        {
          open: false,
          onClose: () => {},
          title: "Avisar que no puedo ir",
          description: "Le avisamos al consultorio.",
        },
        h("p", null, "cuerpo"),
      ),
    );
    expect(html).toMatch(/^<dialog/);
    expect(html).not.toMatch(/<dialog[^>]*\sopen/);
    const labelled = html.match(/aria-labelledby="([^"]+)"/)![1];
    expect(html).toContain(`id="${labelled}"`);
    expect(html).toMatch(new RegExp(`<h2[^>]*id="${labelled}"[^>]*>Avisar que no puedo ir</h2>`));
    const described = html.match(/aria-describedby="([^"]+)"/)![1];
    expect(html).toMatch(new RegExp(`id="${described}"[^>]*>Le avisamos al consultorio.<`));
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-label="Cerrar"/);
    expect(html).toContain("cuerpo");
    // Sin descripción no queda un describedby colgando.
    const bare = renderToStaticMarkup(h(PortalSheet, { open: false, onClose: () => {}, title: "T" }));
    expect(bare).not.toContain("aria-describedby");
  });

  it("[PP-UIK4] PortalSheetButton: botón disparador + hoja cerrada (para usar desde una page server)", async () => {
    const { PortalSheetButton } = await import("@/components/portal/ui/sheet-button");
    const html = renderToStaticMarkup(
      h(PortalSheetButton, { label: "Cancelar turno", title: "¿Cancelás el turno?" }, h("form", null)),
    );
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-haspopup="dialog"[^>]*>Cancelar turno<\/button>/);
    expect(html).toContain("<dialog");
  });

  it("[PP-UIK5] List y ListRow: link con chevron, botón de form, fila estática; tono peligro; sin onClick en server", async () => {
    const { PortalList, PortalListRow } = await import("@/components/portal/ui/list");
    const html = renderToStaticMarkup(
      h(PortalList, {
        title: "Tus datos",
        footer: "Los usa el consultorio si te hace una factura.",
        children: [
          h(PortalListRow, {
            key: "a",
            href: "/portal/c/tmp/perfil/datos",
            title: "Datos de facturación",
            subtitle: "DNI 30.123.456",
            icon: h("svg", null),
          }),
          h(PortalListRow, {
            key: "b",
            type: "submit",
            title: "Cerrar sesión",
            tone: "danger",
          }),
          h(PortalListRow, {
            key: "c",
            title: "Teléfono",
            trailing: "11 5555-5555",
          }),
        ],
      }),
    );
    expect(html).toMatch(/<h2[^>]*>Tus datos<\/h2>/);
    expect(html).toMatch(/<ul[^>]*role="list"/);
    expect(html.match(/<li/g)?.length).toBe(3);
    expect(anchorTag(html, "/portal/c/tmp/perfil/datos")).not.toBe("");
    expect(html).toContain("data-chevron");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*data-tone="danger"/);
    expect(html).toContain("11 5555-5555");
    expect(html).toContain("Los usa el consultorio si te hace una factura.");
  });

  it("[PP-UIK6] Skeleton y SkeletonList: aria-hidden, role=status con texto para lector de pantalla", async () => {
    const { PortalSkeleton, PortalSkeletonList } = await import("@/components/portal/ui/skeleton");
    const one = renderToStaticMarkup(h(PortalSkeleton, { width: "60%", height: 14 }));
    expect(one).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(one).toContain("width:60%");
    expect(one).toContain("height:14px");
    const list = renderToStaticMarkup(h(PortalSkeletonList, { rows: 4, withIcon: true }));
    expect(list).toMatch(/role="status"/);
    expect(list).toContain("Cargando…");
    expect(list.match(/data-sk-row/g)?.length).toBe(4);
  });

  it("[PP-UIK7] PortalHeader: volver con chevron (44 px), slot de marca tocable (PP0-b), título y acciones", async () => {
    const { PortalHeader, PortalHeaderBrand } = await import("@/components/portal/ui/header");
    const html = renderToStaticMarkup(
      h(PortalHeader, {
        back: { href: "/portal/c/tmp/turnos" },
        title: "Detalle del turno",
        actions: h("a", { href: "/x" }, "Ayuda"),
      }),
    );
    expect(html).toMatch(/^<header/);
    expect(html).toMatch(/<a[^>]*href="\/portal\/c\/tmp\/turnos"[^>]*>.*<svg[^>]*aria-hidden="true".*Volver/);
    expect(html).toContain("Detalle del turno");
    expect(html).toContain("Ayuda");
    const brand = renderToStaticMarkup(
      h(PortalHeader, {
        brand: h(PortalHeaderBrand, {
          name: "Kinesio Centro",
          href: "/portal",
          switchLabel: "Cambiar de consultorio",
        }),
      }),
    );
    expect(anchorTag(brand, "/portal")).toContain('aria-label="Kinesio Centro · Cambiar de consultorio"');
    // Sin href es solo la marca, sin chevron de cambio.
    const fixedBrand = renderToStaticMarkup(h(PortalHeaderBrand, { name: "Kinesio Centro" }));
    expect(fixedBrand).not.toContain("<a");
    expect(fixedBrand).toContain("Kinesio Centro");
  });

  it("[PP-UIK8] PortalShell: data-palette del consultorio, contenido antes de la barra (sticky abajo) y PageEnter para template.tsx", async () => {
    const { PortalShell } = await import("@/components/portal/ui/shell");
    const { PageEnter, pressClass } = await import("@/components/portal/ui/page-enter");
    const html = renderToStaticMarkup(
      h(PortalShell, {
        palette: "mint",
        nav: h("nav", { id: "tabs" }),
        header: h("header", { id: "hdr" }),
        children: h("p", { id: "body" }, "x"),
      }),
    );
    expect(html).toContain('data-palette="mint"');
    expect(html.indexOf('id="hdr"')).toBeLessThan(html.indexOf('id="body"'));
    expect(html.indexOf('id="body"')).toBeLessThan(html.indexOf('id="tabs"'));
    expect(html).toMatch(/<main/);
    const sinPaleta = renderToStaticMarkup(h(PortalShell, { children: "x" }));
    expect(sinPaleta).not.toContain("data-palette");
    expect(renderToStaticMarkup(h(PageEnter, null, "hola"))).toMatch(/^<div[^>]*>hola<\/div>$/);
    expect(typeof pressClass).toBe("string");
  });
});

describe("[PP-UIK] CSS de las primitivas (motion, reduced motion, tokens, container query)", () => {
  it("[PP-UIK9] ninguna transición ni animación de estado pasa de 240 ms (el shimmer del skeleton es la única excepción, en bucle)", () => {
    const files = moduleCssFiles();
    expect(files.length).toBeGreaterThanOrEqual(5);
    const over: string[] = [];
    const loops: string[] = [];
    for (const f of files) {
      for (const r of parseRules(cssOf(f))) {
        for (const d of motionDecls(r.body)) {
          if (/\binfinite\b/.test(d.value)) {
            loops.push(`${f} ${r.selectors.join(",")}`);
            continue;
          }
          if (d.ms.some((ms) => ms > 240)) over.push(`${f} ${r.selectors.join(",")} → ${d.prop}: ${d.value}`);
        }
      }
    }
    expect(over).toEqual([]);
    expect(loops.every((l) => l.startsWith("skeleton.module.css"))).toBe(true);
  });

  it("[PP-UIK10] con prefers-reduced-motion todo lo que se mueve queda en 0 (mismo selector, transition/animation none)", () => {
    const missing: string[] = [];
    expect(moduleCssFiles().length).toBeGreaterThanOrEqual(5);
    for (const f of moduleCssFiles()) {
      const rules = parseRules(cssOf(f));
      const reduced = rules.filter(inReduced);
      const offFor = (sel: string, kind: "transition" | "animation") =>
        reduced.some((r) => r.selectors.includes(sel) && new RegExp(`${kind}\\s*:\\s*none`).test(r.body));
      for (const r of rules.filter((x) => !inReduced(x) && !x.ctx.some((c) => c.startsWith("@starting-style")))) {
        for (const d of motionDecls(r.body)) {
          if (d.ms.every((ms) => ms === 0)) continue;
          const kind = d.prop.startsWith("transition") ? "transition" : "animation";
          for (const sel of r.selectors) if (!offFor(sel, kind)) missing.push(`${f} ${sel} (${kind})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("[PP-UIK11] estado final completo con reduced motion: la barra nunca queda oculta y la entrada no deja opacidad 0", () => {
    const tab = parseRules(cssOf("tab-bar.module.css"));
    const hiddenOff = tab.filter(inReduced).find((r) => r.selectors.some((s) => s.includes("[data-hidden]")));
    expect(hiddenOff?.body).toMatch(/transform\s*:\s*none/);
    expect(hiddenOff?.body).toMatch(/opacity\s*:\s*1/);
    // La entrada usa `backwards` (no `both`/`forwards`): terminada la animación no queda un transform aplicado que
    // convierta al wrapper en containing block de los `position: fixed` de la page, y sin animación (reduced) el
    // elemento está en su estilo normal (opacidad 1, sin desplazamiento).
    const page = parseRules(cssOf("page-enter.module.css")).find(
      (r) => r.selectors.includes(".enter") && !inReduced(r),
    );
    expect(page?.body).toMatch(/animation\s*:[^;]*160ms[^;]*backwards/);
    expect(page?.body).not.toMatch(/opacity\s*:\s*0/);
    const kf = cssOf("page-enter.module.css").match(/@keyframes\s+\w+\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(kf).toMatch(/opacity:\s*0/);
    expect(kf).toMatch(/translateY\(6px\)/);
  });

  it("[PP-UIK12] tiempos del plan: indicador 180 ms por transform, hoja 220 ms con @starting-style, :active scale(.98)", () => {
    const tab = cssOf("tab-bar.module.css");
    const ind = parseRules(tab).find((r) => r.selectors.includes(".indicator") && r.ctx.length === 0);
    expect(ind?.body).toMatch(/transition\s*:\s*transform 180ms/);
    const sheet = cssOf("sheet.module.css");
    expect(parseRules(sheet).find((r) => r.selectors.includes(".sheet[open]") && r.ctx.length === 0)?.body).toMatch(
      /transform 220ms/,
    );
    expect(sheet).toMatch(/@starting-style\s*\{\s*\.sheet\[open\]\s*\{\s*transform:\s*translateY\(100%\)/);
    expect(sheet).toMatch(/\.sheet::backdrop/);
    const press = parseRules(cssOf("page-enter.module.css")).find((r) => r.selectors.includes(".press:active"));
    expect(press?.body).toMatch(/transform\s*:\s*scale\(0?\.98\)/);
  });

  it("[PP-UIK13] escritorio por container query (PP0-g), no por @media de ancho; targets de 44 y safe-area", () => {
    const tab = cssOf("tab-bar.module.css");
    expect(tab).toMatch(/@container \(min-width: 900px\)/);
    expect(tab).not.toMatch(/@media[^{]*width/);
    expect(cssOf("shell.module.css")).toMatch(/container-type:\s*inline-size/);
    expect(tab).toMatch(/var\(--safe-bottom\)/);
    expect(cssOf("header.module.css")).toMatch(/var\(--safe-top\)/);
    const link = parseRules(tab).find((r) => r.selectors.includes(".link") && r.ctx.length === 0);
    expect(link?.body).toMatch(/min-height:\s*44px/);
    for (const f of ["header.module.css", "sheet.module.css"]) expect(cssOf(f), f).toMatch(/44px/);
  });

  it("[PP-UIK14] sin colores literales: solo tokens (la paleta del consultorio viene por data-palette)", () => {
    const literals: string[] = [];
    expect(moduleCssFiles().length).toBeGreaterThanOrEqual(5);
    for (const f of moduleCssFiles()) {
      for (const m of cssOf(f).matchAll(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(?:white|black)(?![\w-])/gi))
        literals.push(`${f}: ${m[0]}`);
    }
    expect(literals).toEqual([]);
  });

  it("[PP-UIK15] los .tsx de components/portal/ui no traen estilos inline con color ni importan primitivas del workspace", () => {
    const tsx = existsSync(UI_DIR) ? readdirSync(UI_DIR).filter((f) => /\.tsx?$/.test(f)) : [];
    expect(tsx.length).toBeGreaterThanOrEqual(7);
    for (const f of tsx) {
      const src = readFileSync(join(UI_DIR, f), "utf8");
      expect(src, f).not.toMatch(/#[0-9a-f]{6}\b|rgba\(/i);
      expect(src, f).not.toMatch(/from\s+["']@\/components\/ui\//);
      expect(src, f).not.toMatch(/from\s+["']@\/lib\/motion/);
    }
  });
});

describe("[PP-UIK] peso de las islas", () => {
  /** Bundle real con esbuild (minificado, react y next afuera: ya están en el chunk compartido del framework). */
  async function islandGzip(entry: string): Promise<number> {
    const { build } = await import("esbuild");
    const res = await build({
      entryPoints: [join(ROOT, entry)],
      bundle: true,
      minify: true,
      write: false,
      format: "esm",
      outdir: "/tmp/pp-ui-k-island",
      platform: "browser",
      jsx: "automatic",
      loader: { ".css": "local-css" },
      external: ["react", "react/*", "react-dom", "next", "next/*"],
      alias: { "@": ROOT },
      logLevel: "silent",
    });
    const js = res.outputFiles.find((o) => o.path.endsWith(".js"))!;
    return gzipSync(Buffer.from(js.contents)).length;
  }

  it("[PP-UIK16] la hoja (<dialog>) pesa ≤ 2 kB gz; la barra con su autohide ≤ 3 kB gz", async () => {
    const sheet = await islandGzip("components/portal/ui/sheet.tsx");
    const tabs = await islandGzip("components/portal/ui/tab-bar.tsx");
    console.log(`[PP-UIK16] sheet ${sheet} B gz · tab-bar ${tabs} B gz`);
    expect(sheet).toBeLessThanOrEqual(2048);
    expect(tabs).toBeLessThanOrEqual(3072);
  });
});

/**
 * PP-W1-FIX (revisor de W1, B3): la barra marcaba la activa por «prefijo más largo» de los hrefs y `portal-nav` por
 * segmento con alias (`documentos`/`ejercicios` → Tratamiento, `cuenta` → Pagos, `/portal/me` → Perfil). En esas
 * rutas la barra marcaba «Inicio» y el server (o cualquier otro consumidor de `portalActiveTab`) decía otra cosa.
 * Ahora la barra deriva la activa de `portalActiveTab`: las dos lógicas coinciden en los 22 casos de K-NAV.
 */
describe("[PP-W1-FIX] la barra marca la misma pestaña que portalActiveTab (B3)", () => {
  // Los 22 pathnames de [PP-KNAV8] (`tests/unit/pp-k-nav.test.ts`).
  const CASES = [
    "/portal",
    "/portal/",
    "/portal?c=sur",
    "/portal/consultorios",
    "/portal/perfil/domicilios/a1",
    "/portal/me",
    "/portal/ajustes",
    "/portal/vincular",
    "/portal/bienvenida",
    "/portal/c",
    "/portal/c/sur",
    "/portal/c/sur/turnos/bk1/reprogramar",
    "/portal/c/sur/tratamiento",
    "/portal/c/sur/documentos/d1",
    "/portal/c/sur/ejercicios",
    "/portal/c/sur/pagos/plan",
    "/portal/c/sur/cuenta",
    "/portal/c/sur/perfil",
    "/portal/c/sur/manifest.webmanifest",
    "/portal/c/sur/constructor",
    "/dashboard",
    "/booking/bk1/gestionar",
  ];

  it("[PP-W1F11] paridad en los 22 casos, con la barra del hub y la del consultorio «sur»", async () => {
    const { activeTabKey } = await import("@/components/portal/ui/tab-bar-logic");
    const { portalActiveTab, portalClinicNav, portalHubNav } = await import("@/lib/portal-nav");
    expect(CASES).toHaveLength(22);
    const hub = portalHubNav().map((t) => ({ key: t.key, href: t.href }));
    const clinic = [
      ...portalClinicNav("sur", new Set(), {
        hasPlan: false,
        hasSharedExercises: false,
      }).tabs.map((t) => ({ key: t.key, href: t.href })),
      // «Sacar turno» sale al turnero: nunca activa.
      { key: "reservar", href: "/c/sur/booking", external: true },
    ];
    for (const path of CASES) {
      const r = portalActiveTab(path);
      const expHub = r && r.context === "hub" ? r.tab : null;
      const expClinic = r && r.context === "clinic" && r.slug === "sur" ? r.tab : null;
      expect(activeTabKey(hub, path), `hub ${path}`).toBe(expHub);
      expect(activeTabKey(clinic, path), `clinic ${path}`).toBe(expClinic);
    }
    // Otro consultorio con la barra de «sur»: nada activo.
    expect(activeTabKey(clinic, "/portal/c/otro/turnos")).toBeNull();
  });

  it("[PP-W1F11b] PortalTabBar sin activeKey marca la de portalActiveTab (documentos → Tratamiento)", async () => {
    nav.pathname = "/portal/c/sur/documentos/d1";
    try {
      const { PortalTabBar } = await import("@/components/portal/ui/tab-bar");
      const { portalClinicNav } = await import("@/lib/portal-nav");
      const items = portalClinicNav("sur", new Set(), {
        hasPlan: false,
        hasSharedExercises: false,
      }).tabs.map((t) => ({
        key: t.key,
        href: t.href,
        label: t.label,
        icon: null,
      }));
      const html = renderToStaticMarkup(h(PortalTabBar, { items, label: "Secciones" }));
      expect(html.match(/aria-current="page"/g)?.length).toBe(1);
      expect(anchorTag(html, "/portal/c/sur/tratamiento")).toContain('aria-current="page"');
    } finally {
      nav.pathname = "/portal/c/tmp/turnos/abc";
    }
  });
});

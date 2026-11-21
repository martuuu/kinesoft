/**
 * [GA-SET-1B-*] La barra nueva de Configuración (C-SET5, D-SET-1, D-SET-6): `ConfigNav`, `ConfigShell`,
 * `ConfigTabHeader`, `ScopeTag`, el esqueleto y el CSS de «entrar y volver». Símbolos reales con el registro real
 * (`CONFIG_TAB_GROUPS`, `CONFIG_TAB_LABEL`, `CONFIG_TAB_DESC`) y la visibilidad real (`visibleConfigTabs`); render por
 * SSR sin jsdom (como el resto de `tests/unit/render`) y el CSS Module leído como texto. Lo que depende del layout vivo
 * (scroll, tap, foco) lo mide la verificación en Chrome y WebKit y el E2E de 1-E1.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfigNav, ConfigShell, ConfigTabHeader } from "@/components/configuracion/config-nav";
import {
  activeConfigGroupId,
  initialConfigView,
  isConfigGroupOpen,
  navGroupsFor,
  navScrollTopFor,
  type ConfigNavGroupDef,
} from "@/components/configuracion/config-nav-logic";
import { ScopeTag, CONFIG_SCOPE_LABEL } from "@/components/configuracion/scope-tag";
import { ACTIVE_CONFIG_TAB_SELECTORS } from "@/components/configuracion/config-tab-nav";
import { visibleConfigTabs, type ConfigTabAccess } from "@/components/configuracion/controls";
import ConfiguracionLoading from "@/app/(app)/configuracion/loading";
import { CONFIG_TAB_DESC, CONFIG_TAB_GROUPS, CONFIG_TAB_KEYS, CONFIG_TAB_LABEL, type ConfigTabKey } from "@/lib/path-hints";
import { modulesFor } from "@/lib/tenant-modules";

const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] })
);
const ROOT = join(__dirname, "..", "..", "..");
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const CSS = src("components/configuracion/configuracion.module.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** Cuerpo de cada bloque `@media (<query>)` (llaves balanceadas), concatenados. */
function mediaBody(css: string, query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf(`@media (${query})`, from);
    if (at < 0) break;
    const open = css.indexOf("{", at);
    let depth = 0;
    let i = open;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) break;
    }
    out.push(css.slice(open + 1, i));
    from = i;
  }
  return out.join("\n");
}
const DESKTOP = CSS.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, "");
const MOBILE = mediaBody(CSS, "max-width: 767px");
const TABLET = mediaBody(CSS, "--k-tablet-down");
/** Declaraciones de un selector (todas las reglas cuyo selector lo incluye en la lista). */
function decls(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, "gm");
  return Array.from(css.matchAll(re), (m) => m[1]).join("\n");
}

const OWNER: ConfigTabAccess = {
  tenantAdmin: true,
  billing: true,
  team: true,
  canExport: true,
  sensitive: true,
  directory: true,
  fichas: true,
  miPerfil: true,
  miAgenda: true,
  avisos: true,
  onlinePayments: true,
  myMp: true,
  whatsapp: true,
  archives: true,
  supportAccess: true,
};
const PRO: ConfigTabAccess = { tenantAdmin: false, billing: false, team: false, canExport: false, fichas: true, miPerfil: true, miAgenda: true, avisos: true, archives: true, supportAccess: true };

const nav = (access: ConfigTabAccess, tab: ConfigTabKey) =>
  renderToStaticMarkup(
    <ConfigNav
      groups={CONFIG_TAB_GROUPS}
      visible={visibleConfigTabs(access, KINE)}
      labels={CONFIG_TAB_LABEL}
      descriptions={CONFIG_TAB_DESC}
      tab={tab}
      onSelect={() => {}}
      onAppearance={() => {}}
    />
  );
const tabKeys = (html: string) => Array.from(html.matchAll(/data-config-tab="([^"]+)"/g), (m) => m[1] as ConfigTabKey);
const groupIds = (html: string) => Array.from(html.matchAll(/data-config-group="([^"]+)"/g), (m) => m[1]);
/** El `<div data-config-group="id" …>` de apertura con sus atributos. */
const groupTag = (html: string, id: string) => html.match(new RegExp(`<div[^>]*data-config-group="${id}"[^>]*>`))?.[0] ?? "";

describe("[GA-SET-1B-1] navegación, no tablist", () => {
  const html = nav(OWNER, "general");

  it("`<nav>` con su nombre accesible y `data-config-nav`; ningún `role=\"tab\"`, `tablist` ni `aria-selected`", () => {
    expect(html).toMatch(/^<nav[^>]*aria-label="Secciones de Configuración"[^>]*data-config-nav=""/);
    expect(html).not.toMatch(/role="tab"|role="tablist"|aria-selected/);
    expect(html).not.toContain("<select");
  });

  it("cada pestaña es un `<button type=\"button\">` dentro de un `<li>`, una vez, en el orden del registro", () => {
    const visible = visibleConfigTabs(OWNER, KINE);
    expect(tabKeys(html)).toEqual(CONFIG_TAB_KEYS.filter((k) => visible.includes(k)));
    for (const k of tabKeys(html)) {
      expect(html).toMatch(new RegExp(`<li><button type="button"[^>]*data-config-tab="${k}"`));
      expect(html).toContain(`>${CONFIG_TAB_LABEL[k]}</span>`);
    }
  });

  it("la descripción de cada fila va por `aria-describedby` (no entra en el nombre accesible) y no tiene «›»", () => {
    expect(html).toMatch(/data-config-tab="mi-perfil"[^>]*aria-describedby="cfg-d-mi-perfil"/);
    expect(html).toMatch(/<span id="cfg-d-mi-perfil"[^>]*aria-hidden="true">Tu foto/);
    expect(html).not.toMatch(/[›→]/);
  });
});

describe("[GA-SET-1B-2] la activa lleva `aria-current=\"page\"`, y solo ella", () => {
  it("una sola, en la pestaña activa", () => {
    for (const tab of ["general", "politica", "soporte", "mi-perfil"] as const) {
      const html = nav(OWNER, tab);
      expect(html.match(/aria-current=/g)?.length).toBe(1);
      expect(html).toMatch(new RegExp(`data-config-tab="${tab}"[^>]*aria-current="page"`));
    }
  });
});

describe("[GA-SET-1B-3] un grupo sin pestañas visibles no se dibuja", () => {
  it("Titular con todo prendido: las 8 secciones, Ayuda al final y el separador antes", () => {
    const html = nav(OWNER, "general");
    expect(groupIds(html)).toEqual(["cuenta", "consultorio", "agenda-turnos", "cobros", "equipo", "suscripcion", "datos", "ayuda"]);
    expect(html).toMatch(/<hr[^>]*\/?><div[^>]*data-config-group="ayuda"/);
    expect(html.match(/<hr/g)?.length).toBe(1);
  });

  it("Profesional sin delegaciones: Mi cuenta, Consultorio (Diagnósticos), Datos y Ayuda; nada más", () => {
    const html = nav(PRO, "mi-agenda");
    expect(groupIds(html)).toEqual(["cuenta", "consultorio", "datos", "ayuda"]);
    expect(tabKeys(html)).toEqual(["mi-perfil", "seguridad", "avisos", "mi-agenda", "diagnosticos", "archivados", "exportar", "soporte", "accesos-soporte"]);
  });

  it("el conteo de cada grupo es el de sus pestañas visibles (sin la entrada «Apariencia»)", () => {
    const html = nav(PRO, "mi-agenda");
    expect(html).toMatch(/aria-controls="cfg-g-cuenta"[^>]*>Mi cuenta <span[^>]*>4<\/span>/);
    expect(html).toMatch(/aria-controls="cfg-g-consultorio"[^>]*>Consultorio <span[^>]*>1<\/span>/);
  });

  it("navGroupsFor: filtra, no deja grupos vacíos y manda los fijos al final", () => {
    const groups: ConfigNavGroupDef[] = [
      { id: "z", label: "Z", pinned: true, tabs: ["soporte"] },
      { id: "a", label: "A", tabs: ["mi-perfil", "avisos"] },
      { id: "b", label: "B", tabs: ["general"] },
    ];
    expect(navGroupsFor(groups, ["avisos", "soporte"])).toEqual([
      { id: "a", label: "A", hint: "", pinned: false, tabs: ["avisos"] },
      { id: "z", label: "Z", hint: "", pinned: true, tabs: ["soporte"] },
    ]);
  });
});

describe("[GA-SET-1B-4] el grupo activo arranca abierto; los demás, cerrados", () => {
  it("data-open/data-current y aria-expanded/aria-controls coinciden con el `<ul>`", () => {
    const html = nav(OWNER, "politica");
    expect(groupTag(html, "cobros")).toMatch(/data-open="1"/);
    expect(groupTag(html, "cobros")).toMatch(/data-current="1"/);
    for (const id of ["cuenta", "consultorio", "agenda-turnos", "equipo", "suscripcion", "datos", "ayuda"]) {
      expect(groupTag(html, id)).toMatch(/data-open="0"/);
      expect(groupTag(html, id)).toMatch(/data-current="0"/);
      expect(html).toMatch(new RegExp(`aria-expanded="false" aria-controls="cfg-g-${id}"`));
      expect(html).toContain(`<ul id="cfg-g-${id}"`);
    }
    expect(html).toMatch(/aria-expanded="true" aria-controls="cfg-g-cobros"/);
  });

  it("isConfigGroupOpen: lo tocado manda; sin tocar, solo el activo; abrir uno no cierra los otros", () => {
    expect(isConfigGroupOpen({}, "cobros", "cobros")).toBe(true);
    expect(isConfigGroupOpen({}, "equipo", "cobros")).toBe(false);
    expect(isConfigGroupOpen({ equipo: true }, "equipo", "cobros")).toBe(true);
    expect(isConfigGroupOpen({ equipo: true }, "cobros", "cobros")).toBe(true);
    expect(isConfigGroupOpen({ cobros: false }, "cobros", "cobros")).toBe(false);
    const shown = navGroupsFor(CONFIG_TAB_GROUPS, CONFIG_TAB_KEYS);
    expect(activeConfigGroupId(shown, "accesos-soporte")).toBe("ayuda");
  });
});

describe("[GA-SET-1B-5] «Apariencia» es una entrada, no una pestaña", () => {
  const html = nav(OWNER, "general");

  it("dentro de Mi cuenta, al final, sin `data-config-tab` ni `aria-current`", () => {
    const cuenta = html.slice(html.indexOf('<ul id="cfg-g-cuenta"'), html.indexOf("</ul>", html.indexOf('<ul id="cfg-g-cuenta"')));
    expect(cuenta).toMatch(/<li><button type="button"[^>]*data-config-launcher="apariencia"[^>]*>(?:(?!<\/button>).)*Apariencia/);
    expect(cuenta.lastIndexOf("data-config-launcher")).toBeGreaterThan(cuenta.lastIndexOf("data-config-tab"));
    const launcher = html.match(/<button[^>]*data-config-launcher="apariencia"[^>]*>/)?.[0] ?? "";
    expect(launcher).not.toMatch(/data-config-tab|aria-current/);
    expect(html.match(/data-config-launcher/g)?.length).toBe(1);
  });

  it("sin Mi cuenta (sesión de soporte) no hay entrada; sin `onAppearance` (fuera del shell), tampoco", () => {
    const support = renderToStaticMarkup(
      <ConfigNav groups={CONFIG_TAB_GROUPS} visible={["general", "soporte"]} labels={CONFIG_TAB_LABEL} tab="general" onSelect={() => {}} onAppearance={() => {}} />
    );
    expect(support).not.toContain("data-config-launcher");
    const noShell = renderToStaticMarkup(
      <ConfigNav groups={CONFIG_TAB_GROUPS} visible={["mi-perfil", "soporte"]} labels={CONFIG_TAB_LABEL} tab="mi-perfil" onSelect={() => {}} />
    );
    expect(noShell).not.toContain("data-config-launcher");
    expect(noShell).toContain('data-config-tab="mi-perfil"');
  });
});

describe("[GA-SET-1B-6] encabezado, contenedor y esqueleto con la forma nueva", () => {
  it("ConfigTabHeader: «‹ Configuración» (`data-config-back`), miga con el separador como ícono, `<h2>` y descripción", () => {
    const html = renderToStaticMarkup(
      <ConfigTabHeader section="Cobros" title={CONFIG_TAB_LABEL.politica} description={CONFIG_TAB_DESC.politica} onBack={() => {}} />
    );
    expect(html).toMatch(/<button type="button"[^>]*data-config-back=""[^>]*><span aria-hidden="true"[^>]*><svg[\s\S]*?<\/span>Configuración<\/button>/);
    expect(html).toMatch(/<p[^>]*>Configuración <span aria-hidden="true"[^>]*><svg[\s\S]*?<\/span> Cobros<\/p>/);
    expect(html).toMatch(/<h2[^>]*>Cancelaciones, seña y ausencias<\/h2>/);
    expect(html).not.toMatch(/[›→]/);
  });

  it("ConfigShell lleva `data-view`: la barra como hija directa de la grilla y el contenido al lado", () => {
    const html = renderToStaticMarkup(
      <ConfigShell view="home" nav={<nav data-probe />}>
        <p>panel</p>
      </ConfigShell>
    );
    expect(html).toMatch(
      /^<div class="[^"]*layout[^"]*" data-config-layout="" data-view="home" data-entered="1"><nav data-probe="true"><\/nav><section class="[^"]*content[^"]*" data-config-content=""><p>panel<\/p><\/section><\/div>$/
    );
  });

  it("el esqueleto es la barra agrupada + el panel, no la fila de píldoras", () => {
    const html = renderToStaticMarkup(<ConfiguracionLoading />);
    expect(html).toContain('aria-label="Cargando la configuración"');
    expect(html).toMatch(/class="[^"]*layout[^"]*" data-view="home" data-config-skeleton=""/);
    expect(html).toMatch(/class="k-glass [^"]*cfgNav/);
    expect(html).toMatch(/class="[^"]*content/);
    expect(html.match(/class="[^"]*cfgGroup(?![A-Za-z])/g)?.length).toBe(7);
    // SkelTabs = fila de píldoras de 32 px con radio 999: la forma de la barra vieja.
    expect(html).not.toMatch(/height:32px;border-radius:999px/);
  });

  it("ACTIVE_CONFIG_TAB_SELECTORS (C-SET5.9): la activa de la barra y, si está escondida, «‹ Configuración»", () => {
    expect(ACTIVE_CONFIG_TAB_SELECTORS).toEqual(['[data-config-tab][aria-current="page"]', "[data-config-back]"]);
  });

  it("initialConfigView: `tab` con `?tab=`, `home` sin él", () => {
    expect(initialConfigView("politica")).toBe("tab");
    expect(initialConfigView(["soporte"])).toBe("tab");
    expect(initialConfigView(undefined)).toBe("home");
    expect(initialConfigView("")).toBe("home");
    expect(initialConfigView(null)).toBe("home");
  });

  it("navScrollTopFor: solo mueve el scroll de la barra cuando la activa no se ve entera", () => {
    expect(navScrollTopFor({ top: 100, height: 36 }, { scrollTop: 0, clientHeight: 600 })).toBeNull();
    expect(navScrollTopFor({ top: 800, height: 36 }, { scrollTop: 0, clientHeight: 600 })).toBe(244);
    expect(navScrollTopFor({ top: 20, height: 36 }, { scrollTop: 300, clientHeight: 600 })).toBe(12);
    expect(navScrollTopFor({ top: 4, height: 36 }, { scrollTop: 300, clientHeight: 600 })).toBe(0);
  });

  it("ScopeTag (D-SET-6): los cinco alcances con el texto del Anexo C, sobre `Tag`", () => {
    expect(Object.values(CONFIG_SCOPE_LABEL)).toEqual([
      "Del consultorio",
      "Por profesional",
      "Tuyo, en todos tus consultorios",
      "Tuyo, en este consultorio",
      "En este dispositivo",
    ]);
    expect(renderToStaticMarkup(<ScopeTag scope="tuyo" />)).toBe('<span class="k-tag k-tag-lime">Tuyo, en todos tus consultorios</span>');
    expect(renderToStaticMarkup(<ScopeTag scope="dispositivo" />)).toMatch(/^<span class="k-tag k-tag-soft" style="border:1px solid var\(--navy-200\)">En este dispositivo<\/span>$/);
  });
});

describe("[GA-SET-1B-7] CSS: compu en dos columnas; celular «entrar y volver» solo por CSS", () => {
  it("compu: barra de 268 px pegada arriba con scroll propio; contenido de 880 como máximo; 220 en tablet", () => {
    expect(decls(DESKTOP, ".layout")).toMatch(/grid-template-columns:\s*268px minmax\(0, 1fr\)/);
    expect(decls(DESKTOP, ".cfgNav")).toMatch(/position:\s*sticky/);
    expect(decls(DESKTOP, ".cfgNav")).toMatch(/overflow-y:\s*auto/);
    expect(decls(DESKTOP, ".content")).toMatch(/max-width:\s*880px/);
    expect(decls(TABLET, ".layout")).toMatch(/grid-template-columns:\s*220px minmax\(0, 1fr\)/);
    // En compu la lista de un grupo cerrado no se ve y el botón de volver no existe.
    expect(decls(DESKTOP, ".cfgGroupList")).toMatch(/display:\s*none/);
    expect(decls(DESKTOP, '.cfgGroup[data-open="1"] .cfgGroupList')).toMatch(/display:\s*grid/);
    expect(decls(DESKTOP, ".back")).toMatch(/display:\s*none/);
  });

  it("[GA-C7-ZF-12] (QA-6) recién llegado a la lista del celular, ninguna pestaña aparece marcada", () => {
    expect(decls(MOBILE, '.layout[data-entered="0"] .cfgItem[aria-current="page"]:not(:focus-visible)')).toMatch(/box-shadow:\s*none/);
    const html = renderToStaticMarkup(
      <ConfigShell view="home" entered={false} nav={<nav />}>
        <p>panel</p>
      </ConfigShell>
    );
    expect(html).toContain('data-entered="0"');
    const client = readFileSync("components/configuracion/configuracion-client.tsx", "utf8");
    expect(client).toMatch(/entered=\{entered\}/);
  });

  it("< 768: `home` esconde el panel, `tab` esconde la lista; filas de 56 px con descripción; «‹ Configuración» visible", () => {
    expect(MOBILE).toMatch(/\.layout\[data-view="home"\] \.content,\s*\.layout\[data-view="tab"\] \.cfgNav\s*\{\s*display:\s*none/);
    expect(decls(MOBILE, ".layout")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(decls(MOBILE, ".layout .cfgItem")).toMatch(/min-height:\s*56px/);
    expect(decls(MOBILE, ".layout .cfgItemDesc")).toMatch(/display:\s*block/);
    expect(decls(MOBILE, ".layout .cfgGroupList")).toMatch(/display:\s*block/);
    expect(decls(MOBILE, ".layout .back")).toMatch(/display:\s*inline-flex/);
    expect(decls(MOBILE, ".layout .cfgGroupBtn")).toMatch(/display:\s*none/);
  });

  it("ningún `matchMedia` ni `@media` en el JS de la barra (ratchet mb2-tier-ratchets)", () => {
    for (const f of ["components/configuracion/config-nav.tsx", "components/configuracion/config-nav-logic.ts", "components/configuracion/scope-tag.tsx", "app/(app)/configuracion/loading.tsx"]) {
      const code = src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/matchMedia|@media|innerWidth/);
    }
  });

  it("con movimiento reducido, sin transición en la flecha del grupo", () => {
    expect(decls(mediaBody(CSS, "prefers-reduced-motion: reduce"), ".cfgChev")).toMatch(/transition:\s*none/);
  });

  it("la píldora y el `select` viejos no quedan en el CSS", () => {
    expect(CSS).not.toMatch(/\.tabsWrap|\.sectionPicker|\.sectionSelect/);
  });
});

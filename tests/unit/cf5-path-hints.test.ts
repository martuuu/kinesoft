import { describe, it, expect, vi } from "vitest";
import { existsSync, readFileSync, readdirSync } from "fs";
import { join } from "path";

/**
 * CF5-B (E5, UX §1f): los lugares de la app como datos (`lib/path-hints.ts`).
 *
 * [CF5-B1] cada `href` de `PATH_HINTS` apunta a algo que existe: una pestaña de Configuración que la barra conoce, con
 *          el MISMO rótulo que se lee en la barra, y su ancla en el panel dueño; o una ruta con su `page.tsx`.
 * [CF5-B2] `pathHintText` / `pathHintUrl` / `pathHintFor` (+ `configTabTarget` / `configTabLocation` que usan el link
 *          y `ConfiguracionClient`).
 */
// `controls` arrastra módulos con `cache` de React (solo existe en el build server); mismo mock que cf4-nav.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import {
  CONFIG_TAB_KEYS,
  CONFIG_TAB_LABEL,
  LEGACY_PATH_HINT_KEYS,
  PATH_HINTS,
  configTabHref,
  configTabLocation,
  configTabTarget,
  isConfigTabKey,
  pathHintFor,
  pathHintText,
  pathHintUrl,
  type PathHint,
  type PathHintKey,
} from "@/lib/path-hints";
import { CONFIG_TABS, parseConfigTab } from "@/components/configuracion/controls";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const PANELS = "components/configuracion/panels";

/**
 * Dónde vive cada ancla y cómo se reconoce. Un `id` del DOM (`id="servicios"` del `Section` de Mi agenda) o, en
 * Profesionales, el hash que la pestaña interpreta para elegir su sub-pestaña (CF5-R, `subTabFromHash`).
 */
const ANCHORS: Record<string, { file: string; test: (src: string, hash: string) => boolean; owner: string }> = {
  "profesionales#horarios": { file: `${PANELS}/practitioners/practitioner-panel.tsx`, test: readsSubTabHash, owner: "CF5-R" },
  "profesionales#excepciones": { file: `${PANELS}/practitioners/practitioner-panel.tsx`, test: readsSubTabHash, owner: "CF5-R" },
  "mi-agenda#servicios": { file: `${PANELS}/mi-agenda-panel.tsx`, test: hasId, owner: "CF5-R" },
  "mi-agenda#horarios": { file: `${PANELS}/mi-agenda-panel.tsx`, test: hasId, owner: "CF5-R" },
  "mi-agenda#excepciones": { file: `${PANELS}/mi-agenda-panel.tsx`, test: hasId, owner: "CF5-R" },
  // GA SET-1 (§2.6): las anclas de las pestañas nuevas, cada una en su archivo dueño de esta ola.
  "mi-perfil#matricula": { file: `${PANELS}/mi-perfil-panel.tsx`, test: hasId, owner: "CF6d (QF-PRF)" },
  "mi-perfil#firma": { file: `${PANELS}/fichas-panel.tsx`, test: hasId, owner: "GA SET-1D1" },
  "avisos#sala": { file: `${PANELS}/general-panel.tsx`, test: hasId, owner: "GA SET-1D1 (pasa a avisos-panel en 2-A)" },
  "general#contacto": { file: `${PANELS}/general-panel.tsx`, test: hasId, owner: "GA SET-1D1 (la tarjeta, 2-S/2-G)" },
  "general#marca": { file: `${PANELS}/general-panel.tsx`, test: hasId, owner: "GA SET-1D1" },
  "diagnosticos#propios": { file: `${PANELS}/fichas-panel.tsx`, test: hasId, owner: "GA SET-1D1" },
  "turnero#funciones": { file: `${PANELS}/general-panel.tsx`, test: hasId, owner: "CF5-G / GA SET-1D1" },
  "politica#plazos": { file: `${PANELS}/portal-settings-card.tsx`, test: hasId, owner: "GA SET-1D1" },
  "politica#por-profesional": { file: `${PANELS}/portal-settings-card.tsx`, test: hasId, owner: "GA SET-1D1" },
  "exportar#respaldo": { file: `${PANELS}/fichas-panel.tsx`, test: hasId, owner: "GA SET-1D1" },
};
/**
 * Todavía no existen: los pone su sesión dueña y el integrador da vuelta el `it.fails`. GA SET-1: `#contacto` llega con
 * la tarjeta del contacto (C-SET8, 2-S monta `ClinicContactCard` y 2-G la compone en «Datos del consultorio»).
 */
const PENDING = new Set<string>(["general#contacto"]);

/**
 * GA SET-1: claves viejas que todavía usan emisores de SET-2 (`LEGACY_PATH_HINT_KEYS`). Su `href` ya es el lugar nuevo,
 * así que la clave no dice adónde va; se fija el destino.
 */
const LEGACY_TARGET: Record<string, { tab: string; hash: string | null }> = {
  "general#funciones": { tab: "turnero", hash: "funciones" },
  "soporte#accesos": { tab: "accesos-soporte", hash: null },
};

function hasId(src: string, hash: string): boolean {
  return new RegExp(`\\bid=(?:"${hash}"|\\{"${hash}"\\})`).test(src);
}
function readsSubTabHash(src: string, hash: string): boolean {
  return /\bsubTabFromHash\b/.test(src) && src.includes(`"${hash}"`);
}

/** ¿Hay una página para esta ruta? Los grupos `(app)`, `(platform)`… no suman segmento. */
function routeExists(pathname: string): boolean {
  const segs = pathname.split("/").filter(Boolean);
  const walk = (dir: string, rest: string[]): boolean => {
    if (rest.length === 0) return existsSync(join(dir, "page.tsx"));
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      if (!name.isDirectory()) continue;
      if (name.name === rest[0] && walk(join(dir, name.name), rest.slice(1))) return true;
      if (/^\(.+\)$/.test(name.name) && walk(join(dir, name.name), rest)) return true;
    }
    return false;
  };
  return walk(join(ROOT, "app"), segs);
}

const entries = Object.entries(PATH_HINTS) as [PathHintKey, PathHint][];

describe("[CF5-B1] cada href de PATH_HINTS apunta a algo que existe", () => {
  it("la lista de pestañas de la barra ES la de lib (mismo orden; `parseConfigTab` igual que antes)", () => {
    expect(CONFIG_TABS).toEqual([...CONFIG_TAB_KEYS]);
    expect(parseConfigTab("mi-agenda")).toBe("mi-agenda");
    expect(parseConfigTab("nada")).toBe("general");
    expect(parseConfigTab(["avisos", "x"])).toBe("avisos");
  });

  it("hay un hint por pestaña, con el rótulo que se lee en la barra", () => {
    // GA SET-1: la barra (`ConfigNav`) lee `CONFIG_TAB_LABEL` directo; que el botón diga ese texto lo fija
    // `render/ga-set-nav.test.tsx` (1-B).
    for (const t of CONFIG_TAB_KEYS) {
      const h = PATH_HINTS[t];
      expect(h.label).toBe(CONFIG_TAB_LABEL[t]);
      expect(h.within).toBe("Configuración");
      expect(h.href).toBe(`/configuracion?tab=${t}`);
    }
  });

  it("los de Configuración abren una pestaña conocida, y `/configuracion` tiene página", () => {
    expect(routeExists("/configuracion")).toBe(true);
    for (const [key, h] of entries) {
      if (!h.href?.startsWith("/configuracion")) continue;
      const target = configTabTarget(h.href);
      expect(target, key).not.toBeNull();
      expect(CONFIG_TABS, key).toContain(target!.tab);
      // La clave dice adónde va: `<tab>` o `<tab>#<hash>` (salvo las viejas de GA SET-1, con su destino fijo).
      if (LEGACY_PATH_HINT_KEYS.includes(key)) expect(target, key).toEqual(LEGACY_TARGET[key]);
      else expect(key).toBe(target!.hash ? `${target!.tab}#${target!.hash}` : target!.tab);
    }
  });

  it("los de fuera de Configuración tienen su página", () => {
    for (const [key, h] of entries) {
      if (!h.href || h.href.startsWith("/configuracion")) continue;
      expect(routeExists(new URL(h.href, "http://x").pathname), key).toBe(true);
    }
  });

  it("toda sección con ancla sabe dónde está su ancla (no hay hashes sin dueño)", () => {
    const hashed = entries
      .filter(([k, h]) => !LEGACY_PATH_HINT_KEYS.includes(k) && configTabTarget(h.href)?.hash)
      .map(([k]) => k);
    expect(Object.keys(LEGACY_TARGET).sort()).toEqual([...LEGACY_PATH_HINT_KEYS].sort());
    expect(hashed.sort()).toEqual(Object.keys(ANCHORS).sort());
  });

  for (const [key, a] of Object.entries(ANCHORS)) {
    const hash = key.split("#")[1];
    const check = () => expect(a.test(read(a.file), hash)).toBe(true);
    if (PENDING.has(key)) {
      // Al dar vuelta (lo pone su sesión), sacalo de PENDING.
      it.fails(`[CF5-B1] ancla pendiente: #${hash} en ${a.file} (la pone ${a.owner})`, check);
    } else {
      it(`ancla #${hash} existe en ${a.file}`, check);
    }
  }
});

describe("[CF5-B2] pathHintText / pathHintUrl / pathHintFor", () => {
  it("pathHintText: el lugar sin separadores", () => {
    expect(pathHintText(PATH_HINTS.profesionales)).toBe("Profesionales, en Configuración");
    expect(pathHintText(PATH_HINTS["plan"])).toBe("Plan y uso, en Configuración");
    expect(pathHintText(PATH_HINTS["sala/pantallas"])).toBe("Pantallas, en Sala de espera");
    expect(pathHintText(PATH_HINTS["plataforma/mensajes"])).toBe("Tickets, en Plataforma");
    expect(pathHintText({ label: "Agenda" })).toBe("Agenda");
    for (const [key, h] of entries) expect(pathHintText(h), key).not.toMatch(/[→›]/);
  });

  it("pathHintUrl: absoluta, con o sin barra final en la base; null sin href", () => {
    expect(pathHintUrl(PATH_HINTS.facturacion as PathHint & { href: string }, "https://app.example.com")).toBe(
      "https://app.example.com/configuracion?tab=facturacion"
    );
    expect(pathHintUrl(PATH_HINTS["mi-agenda#servicios"], "https://app.example.com/")).toBe(
      "https://app.example.com/configuracion?tab=mi-agenda#servicios"
    );
    expect(pathHintUrl({ label: "X", href: null }, "https://app.example.com")).toBeNull();
  });

  it("pathHintFor: solo `true` deja el link (falla cerrado) y no toca el original", () => {
    const h = PATH_HINTS.usuarios;
    expect(pathHintFor(h, true)).toEqual(h);
    expect(pathHintFor(h, false)).toEqual({ ...h, href: null });
    expect(pathHintFor(h, undefined).href).toBeNull();
    expect(pathHintFor(h, null).href).toBeNull();
    expect(h.href).toBe("/configuracion?tab=usuarios");
    expect(Object.isFrozen(PATH_HINTS)).toBe(true);
  });

  it("configTabHref / isConfigTabKey", () => {
    expect(configTabHref("general")).toBe("/configuracion?tab=general");
    expect(configTabHref("soporte", "accesos")).toBe("/configuracion?tab=soporte#accesos");
    expect(isConfigTabKey("avisos")).toBe(true);
    expect(isConfigTabKey("nada")).toBe(false);
    expect(isConfigTabKey(null)).toBe(false);
  });

  it("configTabTarget: pestaña y hash; sin `tab` = General; otra ruta o pestaña desconocida = null", () => {
    expect(configTabTarget("/configuracion?tab=profesionales#horarios")).toEqual({ tab: "profesionales", hash: "horarios" });
    expect(configTabTarget("/configuracion")).toEqual({ tab: "general", hash: null });
    expect(configTabTarget("/configuracion?tab=nada")).toBeNull();
    // GA SET-1 (C-SET2.4): con alias, la pestaña nueva.
    expect(configTabTarget("/configuracion?tab=soporte#accesos")).toEqual({ tab: "accesos-soporte", hash: null });
    expect(configTabTarget("/sala")).toBeNull();
    expect(configTabTarget(null)).toBeNull();
  });

  it("configTabLocation: siempre con `tab` (GA SET-1, §2.5), se va `mp`, el hash es el del destino o ninguno, conserva el resto", () => {
    const base = "https://app.example.com/configuracion?tab=plan&mp=ok&nuevo=x#servicios";
    expect(configTabLocation(base, "profesionales", "horarios")).toBe(
      "https://app.example.com/configuracion?tab=profesionales&nuevo=x#horarios"
    );
    expect(configTabLocation(base, "general")).toBe("https://app.example.com/configuracion?tab=general&nuevo=x");
    expect(configTabLocation(base, "avisos", null)).toBe("https://app.example.com/configuracion?tab=avisos&nuevo=x");
  });
});

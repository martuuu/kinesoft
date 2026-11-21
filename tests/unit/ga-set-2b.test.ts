/**
 * GA SET-2B (corrida 7, ola 2; D-SET-5, fila 2-B de §6.3 de `wip-20/ga-set-design.md`): el buscador «¿Dónde cambio…?».
 *
 * [GA-SET-2B-1] cada entrada del índice apunta a una opción de §2.4 cuyo marcador `data-set-home` existe una sola vez
 *               (`tests/helpers/single-home.ts`), y a una pestaña real del registro.
 * [GA-SET-2B-2] filtro por rol: lo que el lector no ve no se ofrece y se le dice por qué (el rol, no atender, o una
 *               función apagada).
 * [GA-SET-2B-3] sin resultados, menos de dos letras, tildes y mayúsculas.
 * [GA-SET-2B-4] el índice no está en el JS inicial: ningún import estático desde el cliente de Configuración lo alcanza,
 *               y el buscador lo pide con `import()` literal.
 * [GA-SET-2B-5] teclado: flechas con vuelta.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONFIG_SEARCH_ENTRIES, runConfigSearch } from "@/components/configuracion/config-search-index";
import {
  CONFIG_SEARCH_COPY,
  hiddenReasonText,
  nextActiveIndex,
  normalizeSearchText,
  searchConfig,
  type ConfigSearchContext,
  type ConfigSearchFlag,
  type ConfigSearchTarget,
} from "@/components/configuracion/config-search-logic";
import { CONFIG_TAB_KEYS, CONFIG_TAB_LABEL, configTabGroupOf, type ConfigTabKey } from "@/lib/path-hints";
import { homesOf, stripComments } from "../helpers/single-home";
import { abs, rel, resolveLocal } from "../helpers/import-graph";
import {
  AYUDA,
  CUENTA_ATIENDE,
  CUENTA_BASE,
  CUENTA_OPERA,
  DEL_CONSULTORIO,
} from "../helpers/feature-map";

/** Los ids de la tabla §2.4 del diseño, literal (29 filas; las de dos ids van separadas). */
const SET_HOME_IDS = [
  "matricula.persona",
  "matricula.impresa",
  "firma",
  "turnero.propio",
  "turnero.profesional",
  "turnero.consultorio",
  "plazos",
  "aviso-dia",
  "sena",
  "cargo",
  "planes.cobro",
  "planes.regla",
  "politica.profesional",
  "servicios.profesional",
  "horarios.profesional",
  "servicios.consultorio",
  "paleta.app",
  "paleta.publica",
  "vista-semanal",
  "avisos.sala",
  "contacto",
  "descripcion",
  "logo",
  "hc.visibilidad",
  "hc.custodia",
  "diagnosticos.propios",
  "respaldo",
  "accesos-soporte",
  "dos-pasos",
  "password",
  "email-acceso",
  "sesiones",
] as const;

/**
 * Ratchet: opciones del índice cuyo marcador `data-set-home` todavía no puso nadie (al cerrar 2-B, 21-nov). Solo puede
 * achicarse: cuando la sesión dueña pone el marcador, este test falla pidiendo sacarla de acá, y desde ahí rige el
 * «exactamente uno». Nunca se agrega una para pasar el gate.
 */
const PENDING_HOMES: readonly string[] = [
  // `servicios.profesional`, `horarios.profesional` y `accesos-soporte` salieron en la integración de la ola 2.
  "servicios.consultorio", // `services-panel.tsx` (sin dueño en SET-2)
  "paleta.app", // `tweaks-panel.tsx` (sin dueño en SET-2)
  "vista-semanal", // ídem
];

const OPTIONS = CONFIG_SEARCH_ENTRIES.filter((e) => e.home !== undefined);

function whereOf(t: ConfigSearchTarget): string {
  return t.kind === "appearance" ? CONFIG_SEARCH_COPY.appearanceWhere : `${configTabGroupOf(t.tab).label} · ${CONFIG_TAB_LABEL[t.tab]}`;
}
function ctx(visible: readonly ConfigTabKey[], flags: readonly ConfigSearchFlag[]): ConfigSearchContext {
  return { visible, flags };
}
const search = (q: string, c: ConfigSearchContext) => searchConfig(CONFIG_SEARCH_ENTRIES, q, c, whereOf);
const firstHit = (q: string, c: ConfigSearchContext) => {
  const r = search(q, c);
  return r.kind === "hits" ? r.hits[0].entry : null;
};

// Perfiles (Anexo A, con Kinesiología y todo prendido), desde las listas de `tests/helpers/feature-map.ts`.
const ALL_FLAGS: ConfigSearchFlag[] = ["tenantAdmin", "sensitive", "custody", "clinical", "evoluciones", "onlinePayments", "appearance"];
const TITULAR = ctx([...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "plan", "facturacion", "archivados", "exportar", ...AYUDA], ALL_FLAGS);
const TITULAR_SIN_COBROS = ctx(
  TITULAR.visible.filter((t) => t !== "cobros-online" && t !== "mercado-pago"),
  ALL_FLAGS.filter((f) => f !== "onlinePayments")
);
const PROFESIONAL = ctx([...CUENTA_ATIENDE, "diagnosticos", "archivados", "exportar", ...AYUDA], ["clinical", "evoluciones", "appearance"]);
const SECRETARIA = ctx([...CUENTA_OPERA, "archivados", ...AYUDA], ["appearance"]);
const FACTURACION = ctx([...CUENTA_BASE, ...AYUDA], ["appearance"]);

describe("[GA-SET-2B-1] cada entrada apunta a un hogar de §2.4 que existe y a una pestaña real", () => {
  it("toda opción lleva un id de la tabla §2.4", () => {
    for (const e of OPTIONS) expect(SET_HOME_IDS, e.key).toContain(e.home);
  });

  it("el marcador `data-set-home` de cada opción está exactamente una vez en `components/**`", () => {
    const ids = [...new Set(OPTIONS.map((e) => e.home as string))];
    for (const id of ids) {
      const homes = homesOf(id);
      if (PENDING_HOMES.includes(id)) continue;
      expect(homes, `homesOf("${id}")`).toHaveLength(1);
    }
  });

  it("ratchet: las pendientes siguen sin marcador (si ya lo tienen, sacalas de PENDING_HOMES)", () => {
    for (const id of PENDING_HOMES) {
      expect(SET_HOME_IDS as readonly string[], id).toContain(id);
      expect(homesOf(id), `«${id}» ya tiene hogar: sacala de PENDING_HOMES`).toEqual([]);
    }
  });

  // SET-3U: la pestaña «Seguridad» existe y las cuatro opciones ya se listan, apuntando a ella.
  it("las cuatro de Seguridad se listan y llevan a la pestaña `seguridad` (SET-3)", () => {
    expect((CONFIG_TAB_KEYS as readonly string[]).includes("seguridad")).toBe(true);
    for (const id of ["dos-pasos", "password", "email-acceso", "sesiones"]) {
      expect(OPTIONS.map((e) => e.home), id).toContain(id);
      const e = OPTIONS.find((o) => o.home === id)!;
      expect(e.target, id).toMatchObject({ kind: "tab", tab: "seguridad" });
    }
  });

  it("cada destino es una pestaña del registro (o Apariencia) y cada clave es única", () => {
    const keys = CONFIG_SEARCH_ENTRIES.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of CONFIG_SEARCH_ENTRIES) {
      if (e.target.kind === "tab") expect(CONFIG_TAB_KEYS as readonly string[], e.key).toContain(e.target.tab);
    }
  });

  it("cada pestaña del registro tiene su entrada con el rótulo de la barra", () => {
    for (const t of CONFIG_TAB_KEYS) {
      const e = CONFIG_SEARCH_ENTRIES.find((x) => x.target.kind === "tab" && x.target.tab === t && !x.home);
      expect(e?.label, t).toBe(CONFIG_TAB_LABEL[t]);
    }
  });

  it("sin «›» ni «→» en el copy del índice (ratchet `cf5-path-separators`)", () => {
    for (const e of CONFIG_SEARCH_ENTRIES) expect(`${e.label} ${e.keywords ?? ""}`, e.key).not.toMatch(/[›→]/);
  });
});

describe("[GA-SET-2B-2] filtro por rol", () => {
  it("el Titular encuentra la seña y va a su ancla", () => {
    expect(firstHit("seña", TITULAR)?.target).toEqual({ kind: "tab", tab: "politica", hash: "sena" });
  });

  it("la Secretaría que busca la seña lee que es del titular, sin link", () => {
    expect(search("seña online", SECRETARIA)).toEqual({ kind: "hidden", reason: "role" });
    expect(hiddenReasonText("role")).toBe("Eso lo maneja el titular o un administrador: con tu rol no lo ves.");
  });

  it("el Titular con los cobros online apagados lee que la función no está prendida (no «con tu rol»)", () => {
    expect(search("seña online", TITULAR_SIN_COBROS)).toEqual({ kind: "hidden", reason: "off" });
  });

  it("el Profesional encuentra su matrícula; la Secretaría lee que es de quien atiende", () => {
    expect(firstHit("matricula", PROFESIONAL)?.target).toEqual({ kind: "tab", tab: "mi-perfil", hash: "matricula" });
    expect(search("matrícula", SECRETARIA)).toEqual({ kind: "hidden", reason: "clinical" });
  });

  it("el Profesional que busca el logo lee que es del titular", () => {
    expect(search("logo", PROFESIONAL)).toEqual({ kind: "hidden", reason: "role" });
    expect(firstHit("logo", TITULAR)?.target).toEqual({ kind: "tab", tab: "general", hash: "marca" });
  });

  it("los avisos de la sala llegan a la Secretaría (D-SET-11)", () => {
    expect(firstHit("sala de espera", SECRETARIA)?.target).toEqual({ kind: "tab", tab: "avisos", hash: "sala" });
  });

  it("los horarios: el Profesional va a los suyos y el Titular ve las dos puertas", () => {
    const pro = search("horarios", PROFESIONAL);
    expect(pro.kind).toBe("hits");
    if (pro.kind === "hits") {
      for (const h of pro.hits) expect(h.entry.target.kind === "tab" && PROFESIONAL.visible.includes(h.entry.target.tab)).toBe(true);
      expect(pro.hits[0].entry.target).toEqual({ kind: "tab", tab: "mi-agenda", hash: "horarios" });
    }
    const tit = search("horarios", TITULAR);
    const targets = tit.kind === "hits" ? tit.hits.map((h) => h.entry.target) : [];
    expect(targets).toContainEqual({ kind: "tab", tab: "mi-agenda", hash: "horarios" });
    expect(targets).toContainEqual({ kind: "tab", tab: "profesionales", hash: "horarios" });
  });

  it("ningún resultado ofrecido es de una pestaña que el lector no ve (falla cerrado)", () => {
    for (const c of [TITULAR, PROFESIONAL, SECRETARIA, FACTURACION]) {
      for (const q of ["turnero", "horario", "seña", "cargo", "plan", "datos", "matricula", "soporte", "historia"]) {
        const r = search(q, c);
        if (r.kind !== "hits") continue;
        for (const h of r.hits) if (h.entry.target.kind === "tab") expect(c.visible, `${q}: ${h.entry.key}`).toContain(h.entry.target.tab);
      }
    }
  });

  it("la custodia de la HC pide poder transferirla", () => {
    const sinCustodia = ctx(TITULAR.visible, ALL_FLAGS.filter((f) => f !== "custody"));
    expect(search("custodia", sinCustodia)).toEqual({ kind: "hidden", reason: "role" });
    expect(firstHit("custodia", TITULAR)?.home).toBe("hc.custodia");
  });

  it("sin panel de Apariencia, sus opciones no existen", () => {
    const sinPanel = ctx(TITULAR.visible, ALL_FLAGS.filter((f) => f !== "appearance"));
    expect(firstHit("paleta", TITULAR)?.target).toEqual({ kind: "appearance" });
    const r = search("paleta", sinPanel);
    if (r.kind === "hits") expect(r.hits.map((h) => h.entry.target.kind)).not.toContain("appearance");
  });
});

describe("[GA-SET-2B-3] sin resultados y normalización", () => {
  it("menos de dos letras no busca", () => {
    expect(search("", TITULAR)).toEqual({ kind: "idle" });
    expect(search(" s ", TITULAR)).toEqual({ kind: "idle" });
  });

  it("una palabra que no está en ningún lado: «No encontramos…»", () => {
    expect(search("zzzqx", TITULAR)).toEqual({ kind: "none" });
    expect(CONFIG_SEARCH_COPY.none).toBe("No encontramos esa opción. Probá con otra palabra.");
  });

  it("tildes y mayúsculas no importan; varias palabras tienen que estar todas", () => {
    expect(normalizeSearchText("Seña  Día, E-mail")).toBe("sena dia e mail");
    expect(firstHit("SENA", TITULAR)?.key).toBe(firstHit("seña", TITULAR)?.key);
    expect(firstHit("obras sociales", TITULAR)?.target).toEqual({ kind: "tab", tab: "obras-sociales" });
    expect(search("logo zzzqx", TITULAR)).toEqual({ kind: "none" });
  });

  it("como mucho 8 resultados", () => {
    const r = search("de", TITULAR);
    expect(r.kind === "hits" ? r.hits.length : 0).toBeLessThanOrEqual(8);
  });
});

/** Specifiers de import ESTÁTICOS de valor (sin `import type`, sin `import()`), sin comentarios. */
function staticSpecs(file: string): string[] {
  const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) if (!m[2]) out.push(m[4]);
  for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}
function staticClosure(entry: string): Set<string> {
  const seen = new Set<string>([abs(entry)]);
  const queue = [abs(entry)];
  while (queue.length) {
    const f = queue.shift()!;
    for (const s of staticSpecs(f)) {
      const local = resolveLocal(s, f);
      if (local && !seen.has(local)) {
        seen.add(local);
        queue.push(local);
      }
    }
  }
  return new Set([...seen].map(rel));
}

describe("[GA-SET-2B-4] el índice no está en el JS inicial de /configuracion", () => {
  it("ningún import estático desde la página ni desde el cliente llega a `config-search-index`", () => {
    for (const entry of ["app/(app)/configuracion/page.tsx", "components/configuracion/configuracion-client.tsx"]) {
      const c = staticClosure(entry);
      expect(c.has("components/configuracion/config-search.tsx"), `${entry} monta el buscador`).toBe(true);
      expect(c.has("components/configuracion/config-search-index.ts"), entry).toBe(false);
      expect(c.has("components/configuracion/config-search-logic.ts"), entry).toBe(false);
    }
  });

  it("el buscador lo pide con `import()` literal (un chunk aparte, sin `next/dynamic`)", () => {
    const src = stripComments(readFileSync("components/configuracion/config-search.tsx", "utf8"));
    expect(src).toMatch(/\bimport\("\.\/config-search-index"\)\.then\(/);
    // Y el campo no importa VALORES de la lógica (la dejaría entera en el chunk inicial): solo tipos.
    expect(staticSpecs(abs("components/configuracion/config-search.tsx"))).not.toContain("./config-search-logic");
    expect(src).not.toMatch(/next\/dynamic/);
    expect(src).not.toMatch(/matchMedia/);
  });
});

describe("[GA-SET-2B-3b] lo que pinta el popup", () => {
  it("`runConfigSearch` arma resultados con «Sección · Pestaña» y la frase de cada caso", () => {
    const hits = runConfigSearch("logo", TITULAR);
    expect(hits.hits[0]?.where).toBe("Consultorio · Datos del consultorio");
    expect(hits.message).toMatch(/^\d+ opci(ón|ones)$/);
    expect(runConfigSearch("logo", PROFESIONAL)).toEqual({ hits: [], message: CONFIG_SEARCH_COPY.hiddenRole });
    expect(runConfigSearch("zzzqx", TITULAR)).toEqual({ hits: [], message: CONFIG_SEARCH_COPY.none });
    expect(runConfigSearch("l", TITULAR)).toEqual({ hits: [], message: "" });
  });
});

describe("[GA-SET-2B-5] teclado", () => {
  it("flechas con vuelta; sin opciones, ninguna activa", () => {
    expect(nextActiveIndex(-1, "ArrowDown", 3)).toBe(0);
    expect(nextActiveIndex(2, "ArrowDown", 3)).toBe(0);
    expect(nextActiveIndex(0, "ArrowUp", 3)).toBe(2);
    expect(nextActiveIndex(-1, "ArrowUp", 3)).toBe(2);
    expect(nextActiveIndex(1, "ArrowUp", 3)).toBe(0);
    expect(nextActiveIndex(0, "ArrowDown", 0)).toBe(-1);
  });
});

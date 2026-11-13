import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * [DEC-SEL] Guard del aire de selects y búsquedas (decisión 8 de Martin, 13-nov).
 *
 * POR QUÉ: Martin mandó una captura de un `<select>` con el chevron a pocos px del borde derecho. La causa era que
 * cada pantalla dibujaba su select a su manera: `select.k-input` con el chevron a 16 px, la barra de la agenda a
 * 10 px con otro SVG, el portal con dos gradientes, y ~40 selects con `style` inline que dejaban la flecha NATIVA del
 * navegador (Chrome la pega a ~4 px del borde e ignora el padding). Ahora hay UNA regla en `app/globals.css` para todo
 * `<select>` de una línea (`appearance: none` + el chevron de `select.k-input` + padding derecho), con `!important`
 * porque la mayoría de esos selects traen `padding`/`background` inline y un inline sin `!important` le gana a
 * cualquier hoja. Este guard impide volver atrás:
 *
 *  1. la regla compartida existe, con el chevron a 16 px (14 en controles chicos, letra ≤ 13 px) y padding ≥ 36 px;
 *  2. ninguna otra hoja vuelve a dibujar un chevron propio en un select ni lo deja a < 12 px del borde;
 *  3. nadie le devuelve la flecha nativa a un select (`appearance: auto|menulist`) ni le gana a la regla con
 *     `!important` en el padding derecho / la posición del fondo;
 *  4. los íconos de acción a la derecha de un campo (`.k-input-action`, la ✕ nativa de `type="search"`) quedan a
 *     ≥ 14 px del borde.
 */

const ROOT = process.cwd();
const DIRS = ["app", "components"];
const GLOBALS = join("app", "globals.css");

function walk(dir: string, out: string[], ext: RegExp) {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out, ext);
    else if (ext.test(name)) out.push(full);
  }
}

function files(ext: RegExp) {
  const out: string[] = [];
  for (const d of DIRS) walk(join(ROOT, d), out, ext);
  return out.map((f) => ({ rel: relative(ROOT, f).split(sep).join("/"), text: readFileSync(f, "utf8") }));
}

type Rule = { selector: string; body: string; line: number };

/** Parser mínimo de reglas CSS (sin comentarios; entra en @media/@container porque toma el bloque más interno). */
function rules(css: string): Rule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const out: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const selector = m[1].trim();
    if (selector.startsWith("@")) continue;
    out.push({ selector, body: m[2], line: clean.slice(0, m.index + m[0].length - m[2].length).split("\n").length });
  }
  return out;
}

/** ¿El selector apunta a un `<select>`? (`select` como tipo, no `user-select` ni `.select` de clase). */
const targetsSelect = (sel: string) => /(^|[\s,>+~(])select(?![\w-])/.test(sel);

const decl = (body: string, prop: string) => {
  const m = body.match(new RegExp(`(?:^|;|\\s)${prop.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : null;
};

const globals = readFileSync(join(ROOT, GLOBALS), "utf8");
const globalRules = rules(globals);
const shared = globalRules.find((r) => r.selector.replace(/\s+/g, "") === "select:not([multiple]):not([size])");

describe("[DEC-SEL] selects y búsquedas con aire a la derecha", () => {
  it("[DEC-SEL1] globals.css tiene la regla compartida de todo select de una línea, con el chevron de select.k-input", () => {
    expect(shared, "falta `select:not([multiple]):not([size]) { … }` en app/globals.css").toBeTruthy();
    const b = shared!.body;
    expect(decl(b, "appearance")).toBe("none !important");
    expect(decl(b, "-webkit-appearance")).toBe("none !important");
    expect(decl(b, "background-image")).toBe("var(--k-select-chevron) !important");
    expect(decl(b, "background-repeat")).toBe("no-repeat !important");
    expect(decl(b, "background-position")).toBe("right var(--k-select-chevron-gap) center !important");
    expect(decl(b, "padding-right")).toBe("var(--k-select-pad-end) !important");
    // El chevron es el SVG de 12×8 que ya usaba `select.k-input` (mismo trazo en toda la app).
    const chevron = decl(b, "--k-select-chevron") ?? "";
    expect(chevron).toContain("data:image/svg+xml");
    expect(chevron).toContain("M1 1.5 6 6.5l5-5");
    expect(decl(b, "background-size")).toBe("12px 8px !important");
  });

  it("[DEC-SEL2] chevron a 16 px (14 en controles chicos) y padding derecho ≥ 36 px", () => {
    const b = shared!.body;
    // clamp(MIN, calc(2em - K), MAX): letra ≥ 14 px → 16; letra ≤ 13 px (controles ≤ 36 de alto) → 14.
    const gap = decl(b, "--k-select-chevron-gap") ?? "";
    const g = gap.match(/^clamp\((\d+)px,\s*calc\(2em - (\d+)px\),\s*(\d+)px\)$/);
    expect(g, `--k-select-chevron-gap inesperado: ${gap}`).toBeTruthy();
    const [min, k, max] = [Number(g![1]), Number(g![2]), Number(g![3])];
    expect(min).toBe(14);
    expect(max).toBe(16);
    expect(2 * 14 - k).toBeGreaterThanOrEqual(16); // letra de 14 px ya va a 16
    expect(2 * 13 - k).toBeLessThanOrEqual(14); // letra de 13 px va a 14
    const pad = decl(b, "--k-select-pad-end") ?? "";
    const p = pad.match(/^calc\(var\(--k-select-chevron-gap\) \+ (\d+)px\)$/);
    expect(p, `--k-select-pad-end inesperado: ${pad}`).toBeTruthy();
    // chevron (12) + aire hasta el texto: el mínimo (gap 14) tiene que dar ≥ 36.
    expect(min + Number(p![1])).toBeGreaterThanOrEqual(36);
    expect(min + Number(p![1]) - 12 - min).toBeGreaterThanOrEqual(10); // ≥ 10 px entre el texto y el chevron
  });

  const sheets = [...files(/\.css$/), ...files(/-css\.ts$/)];

  it("[DEC-SEL3] ninguna hoja vuelve a dibujar un chevron propio en un select ni le gana a la regla compartida", () => {
    const bad: string[] = [];
    for (const f of sheets) {
      for (const r of rules(f.text)) {
        if (f.rel === GLOBALS && r === shared) continue;
        if (f.rel === GLOBALS && r.selector.replace(/\s+/g, "") === "select:not([multiple]):not([size])") continue;
        const isSelect = targetsSelect(r.selector);
        const app = decl(r.body, "appearance") ?? decl(r.body, "-webkit-appearance");
        if (isSelect && app && /auto|menulist/.test(app)) bad.push(`${f.rel}:${r.line} ${r.selector} → appearance ${app}`);
        if (isSelect && /background-image\s*:/.test(r.body) && !/background-image\s*:\s*none/.test(r.body))
          bad.push(`${f.rel}:${r.line} ${r.selector} → chevron propio (usar el de globals.css)`);
        for (const p of ["padding-right", "padding-inline-end", "background-position", "background", "padding"]) {
          const v = decl(r.body, p);
          if (isSelect && v && /!important/.test(v)) bad.push(`${f.rel}:${r.line} ${r.selector} → ${p} con !important`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("[DEC-SEL4] ningún fondo «a la derecha» (chevron/ícono) queda a < 12 px del borde, en ninguna hoja", () => {
    const bad: string[] = [];
    for (const f of sheets) {
      const clean = f.text.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of clean.matchAll(/background(?:-position)?\s*:[^;]*?\bright\s+(\d+(?:\.\d+)?)px/g)) {
        if (Number(m[1]) < 12) bad.push(`${f.rel}: right ${m[1]}px`);
      }
      for (const m of clean.matchAll(/background(?:-position)?\s*:[^;]*?calc\(100%\s*-\s*(\d+(?:\.\d+)?)px\)/g)) {
        if (Number(m[1]) < 12) bad.push(`${f.rel}: calc(100% - ${m[1]}px)`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("[DEC-SEL5] ningún <select> recupera la flecha nativa por style inline", () => {
    const bad: string[] = [];
    for (const f of files(/\.tsx$/)) {
      for (const m of f.text.matchAll(/<select\b[\s\S]*?>/g)) {
        if (/appearance\s*:\s*["'](auto|menulist)/i.test(m[0])) bad.push(`${f.rel}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("[DEC-SEL6] la acción a la derecha de .k-input (ojo de contraseña) deja el ícono a ≥ 14 px del borde", () => {
    const action = globalRules.find((r) => r.selector === ".k-input-action");
    expect(action).toBeTruthy();
    const right = Number((decl(action!.body, "right") ?? "").replace("px", ""));
    const width = Number((decl(action!.body, "width") ?? "").replace("px", ""));
    const icon = globalRules.find((r) => r.selector === ".k-input-action svg");
    const iconW = Number((decl(icon!.body, "width") ?? "").replace("px", ""));
    expect(right + (width - iconW) / 2).toBeGreaterThanOrEqual(14);
    // y el texto no lo pisa: padding derecho del campo ≥ hasta donde llega el botón.
    const wrap = globalRules.find((r) => r.selector === ".k-input-wrap .k-input");
    const padR = Number((decl(wrap!.body, "padding-right") ?? "").replace("px", ""));
    expect(padR).toBeGreaterThanOrEqual(right + width);
  });

  it("[DEC-SEL7] la ✕ nativa de los campos type=search se separa del borde", () => {
    const cancel = globalRules.find((r) => r.selector.includes('input[type="search"]::-webkit-search-cancel-button'));
    expect(cancel, "falta la regla de la ✕ nativa en globals.css").toBeTruthy();
    expect(Number((decl(cancel!.body, "margin-inline-end") ?? "0").replace("px", ""))).toBeGreaterThanOrEqual(4);
  });
});

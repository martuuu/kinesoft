import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * [CF5-B3] Ratchet de separadores de ruta (E5, UX §4): «Configuración → Profesionales» pasa a «habilitalo en
 * [Profesionales] de Configuración» con `PathHintLink` / `pathHintText` / `pathHintUrl` (`lib/path-hints.ts`). Las
 * sesiones de CF5b convierten archivo por archivo; este número solo baja y CF5-Z lo deja en 0.
 *
 * Qué cuenta: un «→» o «›» ENTRE DOS PALABRAS donde la de la derecha arranca con mayúscula o «, en el código (sin
 * comentarios) de `app/`, `components/`, `lib/` y `hooks/`. Es la forma de un camino («Sala de espera → Pantallas»,
 * «Profesionales › Horarios», también partido en dos líneas de JSX).
 *
 * Qué NO cuenta (el «Keep» de UX §4), casi todo por la forma y no por lista:
 *  - flechas de «ir» al final de un texto («Consultanos →», «Ver todos →», «¿Otro día? →»): a la derecha no hay palabra;
 *  - chevrons sueltos (paginación, slot picker, `<span>›</span>` de los breadcrumbs ya linkeados);
 *  - antes → después con valores interpolados (`{a} → {b}`, `${from} → ${to}`, `{" → "}`), fechas y rangos (dígitos);
 *  - «A→Z» / «Z→A» (una letra a cada lado), y lo que está en `ALLOW` con su porqué.
 */

/** Medido el 10-nov (CF5-B) sobre `eccd10e`. Solo baja: la sesión que convierte copy lo baja en su handoff. */
const MAX = 49; // CF5b A-W1: 70 → 49 (M 6, G 7, R 7, U 1). A-W2 (X, Y, L, S, F) lo baja a 0.

/**
 * Excepciones que tienen la forma de un camino y no lo son. `file` + un pedazo literal del texto (no una línea: que
 * mover código no la rompa). Cada una con su porqué.
 */
const ALLOW: { file: string; text: string; why: string }[] = [
  {
    file: "components/plataforma/tenants/tenant-edit-drawer.tsx",
    text: "cargo vencido → Pago pendiente; al día → Activa",
    why: "transición de estado (antes → después), no un camino",
  },
];

const ROOTS = ["app", "components", "lib", "hooks"];
const EXT = /\.(ts|tsx)$/;

/**
 * Saca comentarios sin romper strings con `//` (URLs: `https://` tiene «:» antes) ni globs (`image/*`): el `//` de
 * línea cuenta solo al principio o después de espacio, y el bloque `/* … *\/` solo después de espacio, `{` o al
 * principio. Los saltos de línea se conservan (los números de línea del reporte siguen valiendo).
 */
export function stripComments(src: string): string {
  return src
    .replace(/(^|[\s{(])\/\*[\s\S]*?\*\//g, (m, pre: string) => pre + m.slice(pre.length).replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/.*$/gm, (_m, pre: string) => pre);
}

// Izquierda: termina en letra (o «»» de una cita, o «)»). Derecha: blancos (también salto de línea) y mayúscula o «.
const SEP = /(?<=[\p{L}»)])[ \t]*[→›](?=\s*[«\p{Lu}])/gu;
const ONE_LETTER_EACH_SIDE = /(?<![\p{L}])\p{Lu}[→›]\p{Lu}(?![\p{L}])/u;

export type SeparatorHit = { file: string; line: number; snippet: string };

export function findPathSeparators(file: string, src: string): SeparatorHit[] {
  const code = stripComments(src);
  const allow = ALLOW.filter((a) => a.file === file);
  const hits: SeparatorHit[] = [];
  for (const m of code.matchAll(SEP)) {
    const i = m.index ?? 0;
    const around = code.slice(Math.max(0, i - 2), i + m[0].length + 2);
    if (ONE_LETTER_EACH_SIDE.test(around)) continue;
    const lineStart = code.lastIndexOf("\n", i) + 1;
    const lineEnd = code.indexOf("\n", i);
    const lineText = code.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim();
    if (allow.some((a) => lineText.includes(a.text))) continue;
    hits.push({ file, line: code.slice(0, i).split("\n").length, snippet: lineText.slice(0, 140) });
  }
  return hits;
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.test(name)) out.push(p);
  }
}

function scanRepo(): SeparatorHit[] {
  const cwd = process.cwd();
  const files: string[] = [];
  for (const r of ROOTS) walk(join(cwd, r), files);
  return files.flatMap((f) => findPathSeparators(relative(cwd, f).split("\\").join("/"), readFileSync(f, "utf8")));
}

describe("[CF5-B3] separadores de ruta: el escáner", () => {
  const hits = (src: string) => findPathSeparators("x.tsx", src).length;

  it("cuenta caminos, también partidos en dos líneas de JSX y encadenados", () => {
    expect(hits(`const a = "habilitalo en Configuración → Profesionales.";`)).toBe(1);
    expect(hits(`const a = "Movelas en Profesionales › Horarios.";`)).toBe(1);
    expect(hits(`<p>prendido (Configuración →\n   Profesionales)</p>`)).toBe(1);
    expect(hits(`"Configuración → Soporte → Accesos de soporte"`)).toBe(2);
    expect(hits(`"Revisá Tweaks → «Vista semanal»"`)).toBe(1);
  });

  it("no cuenta flechas de «ir», chevrons, antes → después, fechas ni A→Z", () => {
    expect(hits(`<span>Consultanos →</span>`)).toBe(0);
    expect(hits(`<button>\n  Siguiente →\n</button>`)).toBe(0);
    expect(hits(`¿Otro día? <span aria-hidden="true">→</span> Recepción`)).toBe(0);
    expect(hits(`<span aria-hidden="true">›</span>`)).toBe(0);
    expect(hits("const t = `${from.dayLabel} ${from.time} → ${to}`;")).toBe(0);
    expect(hits(`{SAAS_PLAN_LABEL[preview.from]} → {SAAS_PLAN_LABEL[preview.to]}`)).toBe(0);
    expect(hits(`{" → "}`)).toBe(0);
    expect(hits(`"10/11 → 14/11"`)).toBe(0);
    expect(hits(`{ value: "lastName.asc", label: "Apellido A→Z" }`)).toBe(0);
  });

  it("no cuenta comentarios (de línea, de bloque, de JSX) y no se come URLs ni globs", () => {
    expect(hits(`// Configuración → Profesionales`)).toBe(0);
    expect(hits(`const x = 1; // Plataforma → Usuarios`)).toBe(0);
    expect(hits(`/**\n * Configuración › Mi agenda\n */`)).toBe(0);
    expect(hits(`{/* Profesionales → Horarios */}`)).toBe(0);
    expect(hits(`const u = "https://x.com"; const a = "Configuración → General";`)).toBe(1);
    expect(hits(`const accept = "image/*"; const a = "Configuración → General"; /* fin */`)).toBe(1);
  });

  it("ALLOW solo vale para su archivo", () => {
    const t = `hint="(cargo vencido → Pago pendiente; al día → Activa)"`;
    expect(findPathSeparators("components/plataforma/tenants/tenant-edit-drawer.tsx", t)).toHaveLength(0);
    expect(findPathSeparators("otro.tsx", t)).toHaveLength(2);
  });
});

describe("[CF5-B3] separadores de ruta: el repo", () => {
  it(`no hay más de ${MAX} (solo baja; CF5-Z lo deja en 0)`, () => {
    const found = scanRepo();
    const report = found.map((h) => `${h.file}:${h.line}  ${h.snippet}`).join("\n");
    expect(found.length, `Separadores de ruta (${found.length} > MAX ${MAX}). Pasalos a PathHintLink / pathHintText:\n${report}`).toBeLessThanOrEqual(MAX);
  });
});

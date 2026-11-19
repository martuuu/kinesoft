/**
 * [CF4-PRO1] Guard estático de vocabulario: «Profesional», no «Kinesiólogo», como etiqueta de persona (decisión de
 * Martin del 09-nov, plan §31.4). En el consultorio también atienden osteópatas (y en Clínica general nadie es
 * kinesiólogo), así que toda pantalla que nombra a la persona dice «Profesional». Antes la etiqueta dependía de la
 * vertical en ~8 lugares armados a mano (rol, columna de Pacientes, hero, drawer, Obras sociales, Seguimiento,
 * turnero) y cada uno la decidía por su cuenta: un guard evita que el próximo copy la vuelva a escribir.
 *
 * Se mira el CÓDIGO sin comentarios de `components/` y `lib/` (los comentarios cuentan la historia: «antes decía
 * Kinesiólogo/a»). Quedan afuera, por decisión, «Kinesiología» como vertical o disciplina, el grupo de diagnósticos de
 * fichas y el «Lic.» del saludo: la regex solo agarra la PERSONA (kinesiólogo/a/os/as) y el «Kine» suelto como rótulo.
 *
 * Allowlist EXACTA (archivo + fragmento + motivo). Si se barre la línea, la entrada sobra y el test lo dice.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { roleLabel } from "@/lib/role-label";

const ROOT = process.cwd();
const SCAN_ROOTS = ["components", "lib"];
const EXTS = [".ts", ".tsx"];

/** «kinesiólogo/a/os/as» (con o sin tilde) y «Kine» suelto como rótulo de texto (entre comillas o en JSX), o «al kine». */
const PERSON_PATTERNS: RegExp[] = [/[Kk]inesi[oó]log(?:o|a|os|as)\b/g, /(?<=["'`>]\s*)Kine(?=\s*["'`<·])/g, /\bal kine\b/gi];

const ALLOWLIST: { file: string; fragment: string; reason: string }[] = [
  {
    file: "components/landing/specialty.tsx",
    fragment: "Enfoque exclusivo para kinesiólogos y osteópatas",
    reason: "Landing: describe a quién apunta el producto, no rotula a una persona del consultorio (§31.4: la landing no cambia).",
  },
  {
    file: "components/landing/specialty.tsx",
    fragment: '<span className={s.disc}>Kine</span>',
    reason: "Landing: chip de disciplina (Kine/Osteo), no la persona.",
  },
  {
    file: "lib/plan-display.ts",
    fragment: 'KINESIOLOGY: "Kine"',
    reason: "Rótulo corto de la DISCIPLINA del plan (Kine · 3/10), no de la persona (§31.4: la disciplina no cambia).",
  },
  // GA SEO-K (plan «GA» §5.7): la página `/para/kinesiologia` tiene que ganar la búsqueda REAL «software para
  // kinesiólogos»; como en la landing, nombra a quién apunta el producto, no rotula a una persona del consultorio.
  {
    file: "lib/marketing/routes.ts",
    fragment: 'title: "Software para kinesiólogos"',
    reason: "SEO: <title> de /para/kinesiologia = la búsqueda real que la página apunta a ganar (§5.7), no un rótulo de persona.",
  },
  {
    file: "lib/seo/keywords.ts",
    fragment: 'primary: "software para kinesiólogos"',
    reason: "SEO: intención de búsqueda principal de /para/kinesiologia (insumo de copy, §5.7), no un rótulo de persona.",
  },
  {
    file: "lib/seo/keywords.ts",
    fragment: '"agenda online para kinesiólogos"',
    reason: "SEO: búsqueda relacionada real de /para/kinesiologia (la cita el brief de SEO-K), no un rótulo de persona.",
  },
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (EXTS.some((e) => name.endsWith(e)) && !name.endsWith(".d.ts")) out.push(abs);
  }
}

/**
 * Comentarios en blanco conservando saltos de línea. Heurística suficiente para un guard de palabras: `/* … *\/` (también
 * el `{/* … *\/}` de JSX) y `// …` cuando no viene después de `:` (así «https://…» dentro de un string no se corta).
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/.*$/gm, (_m, pre: string) => pre);
}

type Hit = { file: string; line: number; text: string };

function scan(): Hit[] {
  const files: string[] = [];
  for (const r of SCAN_ROOTS) walk(join(ROOT, r), files);
  const hits: Hit[] = [];
  for (const abs of files) {
    const file = relative(ROOT, abs).split(sep).join("/");
    const lines = stripComments(readFileSync(abs, "utf8")).split("\n");
    lines.forEach((text, i) => {
      if (PERSON_PATTERNS.some((re) => text.match(re))) hits.push({ file, line: i + 1, text: text.trim() });
    });
  }
  return hits;
}

const allowed = (h: Hit) => ALLOWLIST.some((a) => a.file === h.file && h.text.includes(a.fragment));

describe("[CF4-PRO1] «Profesional» como etiqueta de persona", () => {
  const hits = scan();

  it("ningún «Kinesiólogo/a» ni «Kine» suelto como rótulo de persona en components/ y lib/ (fuera de la allowlist)", () => {
    expect(hits.filter((h) => !allowed(h)).map((h) => `${h.file}:${h.line}  ${h.text}`)).toEqual([]);
  });

  it("cada entrada de la allowlist sigue haciendo falta (si se barrió la línea, se borra la entrada)", () => {
    const stale = ALLOWLIST.filter((a) => !hits.some((h) => h.file === a.file && h.text.includes(a.fragment)));
    expect(stale.map((a) => `${a.file}: ${a.fragment}`)).toEqual([]);
  });

  it("el rol PRACTITIONER es «Profesional» en todas las verticales y sin vertical", () => {
    expect(roleLabel("PRACTITIONER", "KINESIOLOGY")).toBe("Profesional");
    expect(roleLabel("PRACTITIONER", "GENERAL")).toBe("Profesional");
    expect(roleLabel("PRACTITIONER")).toBe("Profesional");
    expect(roleLabel("PRACTITIONER", null)).toBe("Profesional");
  });

  it("el guard detecta las formas que reemplazó CF4 (anti-false-green)", () => {
    const probe = ['return "Kinesiólogo/a";', "Anotaciones del kinesiólogo", '{ payee: "al kine" }', 'return isKine ? "Kine" : "x";'];
    for (const p of probe) expect(PERSON_PATTERNS.some((re) => p.match(re)), p).toBe(true);
    expect(PERSON_PATTERNS.some((re) => 'label: "Kinesiología"'.match(re))).toBe(false);
    expect(stripComments('// «Kinesiólogo» en un comentario\nconst u = "https://x"; // kinesiólogo')).not.toMatch(/kinesi/i);
  });
});

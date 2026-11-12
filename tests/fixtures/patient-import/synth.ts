/**
 * Generador SINTÉTICO y determinístico de un export de drapp para «Importar pacientes» (BC1, IMP-CLS).
 *
 * Por qué existe: el archivo real del consultorio (`.docs/*.csv`) tiene PHI y NUNCA se abre en un test (brief BC1).
 * Lo que sí sabemos de él son sus ESTADÍSTICAS (`bc-design-imp.md` §E), medidas una vez: este generador las reproduce
 * EXACTAS con nombres, DNI, teléfonos y emails inventados, así la clasificación se prueba contra la forma real del
 * problema (grupos de DNI repetido, familias que comparten contacto, coberturas mal tipeadas) sin un solo dato real.
 *
 * Cómo:
 *   - PRNG `mulberry32(seed)`: misma semilla → mismo archivo, byte a byte (los conteos de los tests no pueden flaquear).
 *   - Cada fila se planifica con su «verdad»: a qué persona pertenece (`personId`), en qué grupo de DNI cae y qué
 *     clasificación DEBE recibir. `expected` se arma desde esa verdad, NO corriendo el clasificador (si no, el test
 *     se compararía consigo mismo).
 *   - La vista normalizada sale de `normalizeImportPatient` (IMP-NORM) sobre las celdas crudas: así el generador
 *     también es un test de integración barato entre normalizar y clasificar.
 *   - Un registro de nombres garantiza que dos personas DISTINTAS nunca tengan nombres «compatibles» (C-IMP4) salvo
 *     cuando el escenario lo planta a propósito; si no, una coincidencia al azar de «Ana Gómez» ⊂ «Ana López Gómez» con
 *     un teléfono de familia cambiaría los conteos según la semilla.
 *   - Lo que hace falta para clasificar contra la base (`existing`) usa OTRO stream del PRNG: prender la opción no cambia
 *     ni una fila del archivo.
 *
 * `rowNumber` = fila física del archivo (1 = encabezado), como `RawRow.rowNumber` de `types.ts`.
 */
import { nameKeyTokens, normalizeImportPatient } from "@/lib/patient-import/normalize";
import type { ImportConflict, ImportDecision, ImportRowKind, NormalizedRow } from "@/lib/patient-import/types";
import type { ExistingPatientSnapshot } from "@/lib/patient-import/classify";

/** Hoy fijo para normalizar (rango de nacimiento): el test no depende del reloj. */
export const SYNTH_TODAY = "2026-11-12";

/** §E de `bc-design-imp.md`, literal. */
export const SYNTH_STATS = {
  rows: 6231,
  dniGroups: { 2: 513, 3: 72, 4: 14, 5: 4 } as Record<number, number>,
  dniGroupCount: 603,
  dniGroupRows: 1318,
  nameClasses: { identical: 353, contains: 103, sameSurname: 52, partial: 23, distinct: 72 },
  dobConflictGroups: 26,
  noDni: 901,
  noDniNoContact: 78,
  sharedEmailRows: 752,
  sharedPhoneRows: 797,
  maxFamily: 8,
  twoPhones: 93,
  multiEmails: 45,
  coverages: 564,
  coverageSpellings: 204,
  coverageWithDash: 222,
  coverageWithHash: 171,
  isoDob: 2233,
  withSex: 212,
  dniFormats: { d8: 4904, d7: 398, d6: 6, d9: 7, d10: 4, d11: 6, dotted: 3, alnum: 2 },
} as const;

export type NameClass = keyof typeof SYNTH_STATS.nameClasses;
type DniFormat = keyof typeof SYNTH_STATS.dniFormats;

/** Columnas del export de drapp (el mapeo ignora las 4 últimas). */
export const DRAPP_HEADER = [
  "firstName",
  "lastName",
  "identification",
  "dob",
  "gender",
  "phones",
  "emails",
  "financiers",
  "id",
  "country",
  "createdAt",
  "createdBy",
  "teamID",
] as const;
export type DrappRaw = Record<(typeof DRAPP_HEADER)[number], string>;

export type SynthRow = {
  rowNumber: number;
  raw: DrappRaw;
  normalized: NormalizedRow;
  /** Verdad: la persona real detrás de la fila (dos filas de la misma persona comparten id). */
  personId: string;
  dniFormat: DniFormat | null;
};

export type SynthGroup = {
  rowNumbers: number[];
  nameClass: NameClass;
  dobConflict: boolean;
  /** La fila «distinta» (nombre incompatible o nacimiento en conflicto); null si el grupo se unifica. */
  oddRowNumber: number | null;
};

export type SynthPlanted = {
  /** Sin DNI, mismo nombre + mismo teléfono → MERGED. */
  sameNamePhone: [number, number][];
  /** Sin DNI, nombre compatible (3 ⊃ 2 palabras) + mismo email → NODNI_DOUBT. */
  compatibleEmail: [number, number][];
  /** Sin DNI ni contacto, mismo nombre → NODNI_DOUBT. */
  sameNameBare: [number, number][];
  /** [fila con DNI, fila sin DNI] mismo nombre + teléfono → la sin DNI se suma a la unidad con DNI. */
  intoDni: [number, number][];
  /** Sin DNI, mismo nombre + teléfono pero nacimientos distintos (padre e hijo) → NODNI_DOUBT. */
  sameNameDobClash: [number, number][];
  /** Filas sin nombre → ERROR. */
  noName: number[];
};

export type SynthExpected = {
  unitsByKind: Record<ImportRowKind, number>;
  rowsByKind: Record<ImportRowKind, number>;
  conflicts: Record<ImportConflict, number>;
  /** Sugerencias por fila de las unidades en conflicto. */
  suggested: Partial<Record<ImportDecision, number>>;
  /** Unidades (no ERROR) que entran sin DNI. */
  missingDniUnits: number;
};

export type SynthExistingScenario = {
  fill: number[];
  same: number[];
  nameDb: number[];
  reactivate: number[];
  archivedManual: number[];
  noDniFill: number[];
};

export type SynthDataset = {
  seed: number;
  rows: SynthRow[];
  normalized: NormalizedRow[];
  groups: SynthGroup[];
  planted: SynthPlanted;
  existing: ExistingPatientSnapshot[];
  scenario: SynthExistingScenario | null;
  expected: SynthExpected;
};

export type SynthOptions = {
  seed?: number;
  /** Arma una foto de la base que dispara FILL/SAME/REACTIVATE/conflictos sobre filas elegidas, + pacientes ajenos. */
  existing?: boolean | { unrelated?: number };
};

// ─── PRNG ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type Rnd = () => number;

function mulberry32(seed: number): Rnd {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rnd: Rnd, lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
const pick = <T>(rnd: Rnd, xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
function shuffle<T>(rnd: Rnd, xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}
const repeat = <T>(v: T, n: number): T[] => Array.from({ length: n }, () => v);

// ─── Pools (inventados / comunes; ningún dato de pacientes reales) ──────────────────────────────────────────────────

const FIRST = (
  "Ana María Lucía Sofía Valentina Camila Julieta Martina Florencia Agustina Carolina Paula Laura Gabriela Natalia " +
  "Silvia Mónica Patricia Claudia Graciela Marta Susana Beatriz Elena Inés Rocío Belén Micaela Antonella Victoria " +
  "Romina Daniela Andrea Verónica Lorena Noelia Mariana Cecilia Alejandra Rosa Josefina Catalina Milagros Abril " +
  "Delfina Pilar Guadalupe Juana Olga Norma Juan José Carlos Jorge Luis Miguel Martín Diego Pablo Andrés Javier " +
  "Sergio Ricardo Roberto Daniel Alejandro Fernando Gustavo Marcelo Eduardo Raúl Ramón Hugo Oscar Rubén Mario Héctor " +
  "Alberto Nicolás Matías Lucas Santiago Tomás Joaquín Facundo Gonzalo Ezequiel Federico Leandro Maximiliano Franco " +
  "Bruno Agustín Emiliano Ignacio Rodrigo Cristian Damián Hernán Esteban"
).split(" ");

const SURNAMES = (
  "Gómez Pérez Fernández González Rodríguez López Martínez Sánchez Díaz Álvarez Romero Sosa Torres Ruiz Ramírez " +
  "Flores Benítez Acosta Medina Herrera Suárez Aguirre Giménez Gutiérrez Pereyra Rojas Molina Castro Ortiz Silva " +
  "Núñez Luna Juárez Cabrera Ríos Ferreyra Godoy Morales Domínguez Moreno Peralta Vega Carrizo Quiroga Castillo " +
  "Ledesma Muñoz Ojeda Ponce Vera Vázquez Villalba Cardozo Navarro Coronel Cáceres Ramos Arias Figueroa Correa Cruz " +
  "Páez Biondi Toledo Bravo Méndez Ibáñez Ortega Campos Valdez Maldonado Paz Chávez Rivero Lucero Mansilla Miranda " +
  "Escobar Ayala Barrios Bustos Ávila Blanco Robles Olivera Mendoza Soria Varela Rivas Guzmán Ferrari Rossi Russo " +
  "Bianchi Romano Colombo Ricci Marino Greco Gallo Conti Costa Mancini Lombardi Moretti Barbieri Fontana Santoro " +
  "Mariani Rinaldi Caruso Galli Martini Leone Longo Gentile Villa Serra Pellegrini Palumbo Sanna Farina Rizzi Monti " +
  "Cattaneo Morelli Amato Silvestri Mazza Testa Grassi Parisi Bellini Carbone Gatti Benedetti Fabbri Vitale Guerra " +
  "Messina Sala Ferri Neri Orlando Cirillo Basile Piras Bassi Fiore Riva Donati Sartori Coppola Cozzi Pace " +
  "Valentini Marchetti Sorrentino Battaglia Fumagalli Ferraro Esposito Giordano Rizzo Lombardo Moreira Acuña Aráoz " +
  "Arce Avalos Bazán Brizuela Cano Cejas Chaves Córdoba Duarte Escudero Farías Frías Funes Galván Gauna Gil Guerrero " +
  "Heredia Jara Lescano Lozano Maidana Montenegro Ocampo Oviedo Palacios Quintana Reynoso Roldán Salas Salinas " +
  "Sandoval Santillán Sotelo Tapia Vargas Vallejos Villarreal Zalazar Zárate Zapata"
).split(" ");

const COVERAGE_BASE: string[][] = [
  ["OSDE", "O.S.D.E.", "Osde", "OSDE S.A.", "osde"],
  ["Swiss Medical", "SWISS MEDICAL", "Swiss Medical S.A.", "swiss medical"],
  ["Galeno", "GALENO", "Galeno Argentina"],
  ["IOMA", "I.O.M.A.", "Ioma"],
  ["PAMI", "Pami", "P.A.M.I."],
  ["OSECAC", "Osecac", "O.S.E.C.A.C.", "Obra Social de Empleados de Comercio"],
  ["Medifé", "Medife", "MEDIFE"],
  ["Sancor Salud", "SANCOR SALUD", "Sancor"],
  ["OMINT", "Omint", "OMINT S.A."],
  ["Accord Salud", "ACCORD SALUD", "Accord"],
  ["Unión Personal", "Union Personal", "UNION PERSONAL"],
  ["OSPRERA", "Osprera", "O.S.P.R.E.R.A."],
  ["OSPLAD", "Osplad"],
  ["IOSFA", "Iosfa", "I.O.S.F.A."],
  ["Federada Salud", "FEDERADA SALUD", "Federada"],
  ["Prevención Salud", "Prevencion Salud", "PREVENCION SALUD"],
  ["Avalian", "AVALIAN"],
  ["Hospital Italiano", "HOSPITAL ITALIANO"],
  ["Hospital Británico", "Hospital Britanico"],
  ["Jerárquicos Salud", "Jerarquicos Salud", "JERARQUICOS SALUD"],
  ["OSPE", "Ospe"],
  ["OSDEPYM", "Osdepym"],
  ["OSPATCA"],
  ["OSPACA"],
  ["OSPEDYC"],
  ["OSPIP"],
  ["OSMATA", "Osmata"],
  ["OSUTHGRA"],
  ["OSPJN"],
  ["OSFATUN"],
  ["IOSPER"],
  ["IAPOS"],
  ["APROSS", "Apross"],
  ["OSEP"],
  ["DOSEP"],
  ["SEMPRE"],
  ["IPROSS"],
  ["Medicus", "MEDICUS"],
  ["Cemic", "CEMIC"],
  ["Docthos"],
  ["OSSEG"],
  ["OSFE"],
  ["Particular", "PARTICULAR", "particular"],
  ["Sin obra social", "Sin OS", "sin obra social"],
];
/** Spellings que significan «sin cobertura»: nunca llevan plan ni afiliado. */
const NO_COVERAGE_SPELLINGS = new Set(COVERAGE_BASE.slice(-2).flat());

function coverageSpellings(): string[] {
  const out = COVERAGE_BASE.flat();
  for (let i = 1; out.length < SYNTH_STATS.coverageSpellings; i++) out.push(`Mutual Sintética ${String(i).padStart(3, "0")}`);
  if (new Set(out).size !== out.length) throw new Error("synth: spellings de cobertura repetidos");
  return out;
}

const PLAN_NAMES = ["210", "310", "410", "Plan A", "PMO", "Oro", "Azul", "SMG20", "Clásico", "Bronce"];

const stripAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

// ─── Registro de nombres ────────────────────────────────────────────────────────────────────────────────────────────

type Name = { first: string; last: string; s1: string; s2: string | null };

const setKey = (tokens: readonly string[]) => [...new Set(tokens)].sort().join(" ");

/**
 * Invariantes (C-IMP4: «compatible» = mismo conjunto de palabras, o uno contenido en el otro con ≥ 2 palabras en el
 * menor): todo nombre «de persona» tiene 3 palabras y su conjunto es único; un nombre de 2 palabras (variante «contiene»)
 * solo existe si ningún OTRO nombre de 3 palabras lo contiene, y después de registrarlo ningún nombre nuevo puede
 * contenerlo. Con eso, dos personas distintas nunca son compatibles salvo lo plantado.
 */
class NameRegistry {
  private full = new Set<string>();
  private sub2 = new Map<string, number>();
  private pairs2 = new Set<string>();
  constructor(private rnd: Rnd) {}

  private subsets(t: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) out.push(setKey([t[i], t[j]]));
    return out;
  }

  private tryRegister3(first: string, s1: string, s2: string): Name | null {
    const t = nameKeyTokens(first, s1, s2);
    if (new Set(t).size !== 3) return null;
    const k = setKey(t);
    if (this.full.has(k)) return null;
    const subs = this.subsets(t);
    if (subs.some((s) => this.pairs2.has(s))) return null;
    this.full.add(k);
    for (const s of subs) this.sub2.set(s, (this.sub2.get(s) ?? 0) + 1);
    return { first, last: `${s1} ${s2}`, s1, s2 };
  }

  person3(avoid?: Set<string>): Name {
    for (;;) {
      const f = pick(this.rnd, FIRST);
      const s1 = pick(this.rnd, SURNAMES);
      const s2 = pick(this.rnd, SURNAMES);
      if (s1 === s2) continue;
      if (avoid && nameKeyTokens(f, s1, s2).some((t) => avoid.has(t))) continue;
      const n = this.tryRegister3(f, s1, s2);
      if (n) return n;
    }
  }

  /** «Ana Gómez» de «Ana López Gómez». null si otro nombre ya contiene ese par. */
  variant2(n: Name): Name | null {
    for (const s of shuffle(this.rnd, [n.s1, n.s2 as string])) {
      const k = setKey(nameKeyTokens(n.first, s));
      if (this.sub2.get(k) === 1 && !this.pairs2.has(k) && !this.full.has(k)) {
        this.pairs2.add(k);
        this.full.add(k);
        return { first: n.first, last: s, s1: s, s2: null };
      }
    }
    return null;
  }

  sameSurname(n: Name): Name {
    for (;;) {
      const f = pick(this.rnd, FIRST);
      if (f === n.first) continue;
      const r = this.tryRegister3(f, n.s1, n.s2 as string);
      if (r) return r;
    }
  }

  partial(n: Name): Name {
    for (;;) {
      const s = pick(this.rnd, SURNAMES);
      if (s === n.s1 || s === n.s2) continue;
      const r = this.tryRegister3(n.first, n.s1, s);
      if (r) return r;
    }
  }

  distinct(n: Name): Name {
    return this.person3(new Set(nameKeyTokens(n.first, n.last)));
  }
}

// ─── Valores únicos ─────────────────────────────────────────────────────────────────────────────────────────────────

type Phone = { kind: "m"; nsn: string } | { kind: "l"; raw: string };

class Uniq {
  private used = new Set<string>();
  private emailN = 0;
  constructor(private rnd: Rnd) {}

  private digits(n: number, firstLo = 1, firstHi = 9): string {
    let s = String(int(this.rnd, firstLo, firstHi));
    while (s.length < n) s += String(int(this.rnd, 0, 9));
    return s;
  }

  dni(n: number): string {
    for (;;) {
      const v = n === 8 ? this.digits(8, 1, 4) : this.digits(n);
      if (!this.used.has(`dni:${v}`)) {
        this.used.add(`dni:${v}`);
        return v;
      }
    }
  }

  alnumDni(): string {
    for (;;) {
      const v = `${pick(this.rnd, ["AB", "PA", "XK"])}${this.digits(6)}`;
      if (!this.used.has(`dni:${v}`)) {
        this.used.add(`dni:${v}`);
        return v;
      }
    }
  }

  mobile(): Phone {
    for (;;) {
      const area = this.rnd() < 0.8 ? "11" : pick(this.rnd, ["351", "221", "341", "261"]);
      const nsn = area + this.digits(10 - area.length, 2, 9);
      const key = nsn.slice(-8);
      if (!this.used.has(`ph:${key}`)) {
        this.used.add(`ph:${key}`);
        return { kind: "m", nsn };
      }
    }
  }

  landline(): Phone {
    for (;;) {
      const a = this.digits(3, 2, 9);
      const b = this.digits(4, 0, 9);
      const key = `4${a}${b}`;
      if (!this.used.has(`ph:${key}`)) {
        this.used.add(`ph:${key}`);
        return { kind: "l", raw: `011 4${a}-${b}` };
      }
    }
  }

  email(name: Name, family = false): string {
    this.emailN += 1;
    const local = stripAccents(family ? `familia.${name.s1}` : `${name.first}.${name.s1}`).toLowerCase();
    return `${local}${this.emailN}@${pick(this.rnd, ["example.com", "example.org", "example.net"])}`;
  }

  extId(): string {
    for (;;) {
      let v = "";
      for (let i = 0; i < 24; i++) v += "0123456789abcdef"[int(this.rnd, 0, 15)];
      if (!this.used.has(`ext:${v}`)) {
        this.used.add(`ext:${v}`);
        return v;
      }
    }
  }

  dob(): string {
    const y = int(this.rnd, 1930, 2020);
    const m = int(this.rnd, 1, 12);
    const d = int(this.rnd, 1, 28);
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
}

// ─── Plan de filas ──────────────────────────────────────────────────────────────────────────────────────────────────

type NameStyle = "plain" | "upper" | "lower" | "noaccent";

type Role =
  | "group"
  | "single"
  | "error"
  | "bare"
  | "A"
  | "B"
  | "C"
  | "D-dni"
  | "D-nodni"
  | "E"
  | "nodni";

type Plan = {
  pid: string;
  role: Role;
  name: Name | null;
  style: NameStyle;
  dniFormat: DniFormat | null;
  dniRaw: string;
  dob: string | null;
  sex: "female" | "male" | null;
  phones: Phone[];
  emails: string[];
  coverage: string | null;
  extId: string;
  /** Plantada: no la tocan familias, extras, ajuste de nacimientos ni sexo. */
  locked: boolean;
  group: number | null;
  odd: boolean;
};

function renderName(part: string, style: NameStyle): string {
  if (style === "upper") return part.toLocaleUpperCase("es");
  if (style === "lower") return part.toLocaleLowerCase("es");
  if (style === "noaccent") return stripAccents(part);
  return part;
}

function renderPhone(rnd: Rnd, p: Phone): string {
  if (p.kind === "l") return p.raw;
  const area = p.nsn.startsWith("11") ? "11" : p.nsn.slice(0, 3);
  const local = p.nsn.slice(area.length);
  const f = int(rnd, 0, 2);
  // Los tres formatos del archivo real (§E): `+54 911 …`, `+54 9 11 …`, `+549…`.
  if (f === 0) return `+54 9${area} ${local}`;
  if (f === 1) return `+54 9 ${area} ${local.slice(0, local.length - 4)} ${local.slice(-4)}`;
  return `+549${area}${local}`;
}

function dotted(d8: string): string {
  return `${d8.slice(0, 2)}.${d8.slice(2, 5)}.${d8.slice(5)}`;
}

/** Filas cuyo teléfono/email lo usa otra PERSONA (verdad por `pid`). */
function sharedRowCount(plans: Plan[], field: "phones" | "emails"): number {
  const owners = new Map<string, Set<string>>();
  const keyOf = (v: Phone | string) =>
    typeof v === "string" ? v : v.kind === "m" ? v.nsn.slice(-8) : v.raw.replace(/\D/g, "").slice(-8);
  for (const p of plans)
    for (const v of p[field] as (Phone | string)[]) {
      const k = keyOf(v);
      if (!owners.has(k)) owners.set(k, new Set());
      owners.get(k)!.add(p.pid);
    }
  return plans.filter((p) => (p[field] as (Phone | string)[]).some((v) => owners.get(keyOf(v))!.size > 1)).length;
}

export function generateSynthImport(opts: SynthOptions = {}): SynthDataset {
  const seed = opts.seed ?? 20261112;
  const rnd = mulberry32(seed);
  const reg = new NameRegistry(rnd);
  const uq = new Uniq(rnd);
  let pidN = 0;
  const newPid = () => `p${++pidN}`;
  const plans: Plan[] = [];
  const base = (over: Partial<Plan> & { pid: string; role: Role }): Plan => ({
    name: null,
    style: "plain",
    dniFormat: null,
    dniRaw: "",
    dob: null,
    sex: null,
    phones: [],
    emails: [],
    coverage: null,
    extId: uq.extId(),
    locked: true,
    group: null,
    odd: false,
    ...over,
  });

  // 1. Grupos de DNI repetido (todas las filas con DNI de 8 dígitos; 3 de ellas con puntos, ver abajo).
  const sizes = shuffle(rnd, [
    ...repeat(2, SYNTH_STATS.dniGroups[2]),
    ...repeat(3, SYNTH_STATS.dniGroups[3]),
    ...repeat(4, SYNTH_STATS.dniGroups[4]),
    ...repeat(5, SYNTH_STATS.dniGroups[5]),
  ]);
  const nc = SYNTH_STATS.nameClasses;
  // Los 26 nacimientos en conflicto: 18 en idénticos, 4 en «contiene», 4 en incompatibles (2 + 1 + 1).
  const DOB_CLASH: Record<NameClass, number> = { identical: 18, contains: 4, sameSurname: 2, partial: 1, distinct: 1 };
  const classes: { cls: NameClass; clash: boolean }[] = shuffle(
    rnd,
    (Object.keys(nc) as NameClass[]).flatMap((cls) => [
      ...repeat({ cls, clash: true }, DOB_CLASH[cls]),
      ...repeat({ cls, clash: false }, nc[cls] - DOB_CLASH[cls]),
    ]),
  );
  const groupMeta: { cls: NameClass; clash: boolean; mergeable: boolean }[] = [];
  for (let g = 0; g < sizes.length; g++) {
    const n = sizes[g];
    const { cls, clash } = classes[g];
    const incompatible = cls === "sameSurname" || cls === "partial" || cls === "distinct";
    let person = reg.person3();
    let variant: Name | null = null;
    if (cls === "contains") {
      while (!(variant = reg.variant2(person))) person = reg.person3();
    }
    const odd: Name | null =
      cls === "sameSurname"
        ? reg.sameSurname(person)
        : cls === "partial"
          ? reg.partial(person)
          : cls === "distinct"
            ? reg.distinct(person)
            : null;
    const pid = newPid();
    const oddPid = incompatible ? newPid() : pid;
    const dni = uq.dni(8);
    const d1 = clash || rnd() < 0.45 ? uq.dob() : null;
    let d2 = clash ? uq.dob() : null;
    while (d2 !== null && d2 === d1) d2 = uq.dob();
    const personPhone = rnd() < 0.6 ? uq.mobile() : null;
    const personEmail = rnd() < 0.5 ? uq.email(person) : null;
    groupMeta.push({ cls, clash, mergeable: !incompatible && !clash });
    for (let k = 0; k < n; k++) {
      const isOdd = (incompatible || clash) && k === n - 1;
      let name: Name = person;
      if (cls === "contains") name = k === 0 ? person : k === 1 ? (variant as Name) : rnd() < 0.5 ? person : (variant as Name);
      if (isOdd && odd) name = odd;
      const style: NameStyle =
        cls === "identical" && k > 0 ? pick(rnd, ["plain", "upper", "lower", "noaccent"] as const) : "plain";
      // Otra persona (odd incompatible): su propio contacto o ninguno, así no cuenta como «contacto compartido».
      const own = isOdd && incompatible;
      const phones: Phone[] = own
        ? rnd() < 0.5
          ? [uq.mobile()]
          : []
        : personPhone && rnd() < 0.8
          ? [rnd() < 0.1 ? uq.mobile() : personPhone]
          : [];
      const emails: string[] = own ? [] : personEmail && rnd() < 0.8 ? [personEmail] : [];
      const dob = clash ? (isOdd ? d2 : d1) : isOdd ? null : d1 && rnd() < 0.8 ? d1 : null;
      plans.push(
        base({
          pid: isOdd ? oddPid : pid,
          role: "group",
          name,
          style,
          dniFormat: "d8",
          dniRaw: dni,
          dob,
          phones,
          emails,
          group: g,
          odd: isOdd,
        }),
      );
    }
  }

  // 2. Filas sueltas con DNI. Los formatos raros (7, 6, 9, 10, 11 dígitos, alfanumérico) van acá: una fila = un
  //    formato, así los conteos por fila de §E salen exactos.
  const f = SYNTH_STATS.dniFormats;
  const singleCount = SYNTH_STATS.rows - SYNTH_STATS.noDni - SYNTH_STATS.dniGroupRows; // 4012
  const singleFormats: DniFormat[] = shuffle(rnd, [
    ...repeat<DniFormat>("d7", f.d7),
    ...repeat<DniFormat>("d6", f.d6),
    ...repeat<DniFormat>("d9", f.d9),
    ...repeat<DniFormat>("d10", f.d10),
    ...repeat<DniFormat>("d11", f.d11),
    ...repeat<DniFormat>("alnum", f.alnum),
  ]);
  while (singleFormats.length < singleCount) singleFormats.push("d8");
  shuffle(rnd, singleFormats);
  const N_ERROR = 3;
  const N_INTO_DNI = 10;
  let errorsLeft = N_ERROR;
  let intoDniLeft = N_INTO_DNI;
  const intoDniSingles: Plan[] = [];
  for (const fmt of singleFormats) {
    let dniRaw: string;
    if (fmt === "d8") dniRaw = uq.dni(8);
    else if (fmt === "d7") dniRaw = uq.dni(7);
    else if (fmt === "d6") dniRaw = uq.dni(6);
    else if (fmt === "d9") dniRaw = uq.dni(9);
    else if (fmt === "d10") dniRaw = uq.dni(10);
    else if (fmt === "d11") dniRaw = `${pick(rnd, ["20", "23", "27"])}${uq.dni(8)}${int(rnd, 0, 9)}`;
    else dniRaw = uq.alnumDni();
    if (fmt === "d8" && errorsLeft > 0) {
      errorsLeft -= 1;
      plans.push(base({ pid: newPid(), role: "error", dniFormat: fmt, dniRaw }));
      continue;
    }
    const name = reg.person3();
    if (fmt === "d8" && intoDniLeft > 0) {
      intoDniLeft -= 1;
      const p = base({ pid: newPid(), role: "D-dni", name, dniFormat: fmt, dniRaw, phones: [uq.mobile()] });
      plans.push(p);
      intoDniSingles.push(p);
      continue;
    }
    plans.push(
      base({
        pid: newPid(),
        role: "single",
        name,
        dniFormat: fmt,
        dniRaw,
        dob: rnd() < 0.35 ? uq.dob() : null,
        phones: rnd() < 0.6 ? [rnd() < 0.03 ? uq.landline() : uq.mobile()] : [],
        emails: rnd() < 0.5 ? [uq.email(name)] : [],
        locked: false,
      }),
    );
  }

  // 3. Sin DNI (901): lo plantado + el resto con al menos un contacto.
  const planted: { [K in keyof SynthPlanted]: Plan[][] } = {
    sameNamePhone: [],
    compatibleEmail: [],
    sameNameBare: [],
    intoDni: [],
    sameNameDobClash: [],
    noName: [],
  };
  const N_BARE_PAIRS = 6;
  const N_A = 20;
  const N_B = 8;
  const N_E = 4;
  for (let i = 0; i < N_BARE_PAIRS; i++) {
    const name = reg.person3();
    const pid = newPid();
    planted.sameNameBare.push([base({ pid, role: "C", name }), base({ pid, role: "C", name, style: "upper" })]);
  }
  for (let i = 0; i < SYNTH_STATS.noDniNoContact - 2 * N_BARE_PAIRS; i++) plans.push(base({ pid: newPid(), role: "bare", name: reg.person3() }));
  for (let i = 0; i < N_A; i++) {
    const name = reg.person3();
    const pid = newPid();
    const phone = uq.mobile();
    planted.sameNamePhone.push([
      base({ pid, role: "A", name, phones: [phone], dob: rnd() < 0.5 ? uq.dob() : null }),
      base({ pid, role: "A", name, phones: [phone], style: "lower", emails: rnd() < 0.5 ? [uq.email(name)] : [] }),
    ]);
  }
  for (let i = 0; i < N_B; i++) {
    let name = reg.person3();
    let v: Name | null;
    while (!(v = reg.variant2(name))) name = reg.person3();
    const pid = newPid();
    const email = uq.email(name);
    planted.compatibleEmail.push([
      base({ pid, role: "B", name, emails: [email] }),
      base({ pid, role: "B", name: v, emails: [email] }),
    ]);
  }
  for (const single of intoDniSingles) {
    planted.intoDni.push([
      single,
      base({ pid: single.pid, role: "D-nodni", name: single.name, style: "upper", phones: [single.phones[0]] }),
    ]);
  }
  for (let i = 0; i < N_E; i++) {
    const name = reg.person3();
    const phone = uq.mobile();
    const d1 = uq.dob();
    let d2 = uq.dob();
    while (d2 === d1) d2 = uq.dob();
    planted.sameNameDobClash.push([
      base({ pid: newPid(), role: "E", name, phones: [phone], dob: d1 }),
      base({ pid: newPid(), role: "E", name, phones: [phone], dob: d2 }),
    ]);
  }
  for (const k of ["sameNameBare", "sameNamePhone", "compatibleEmail", "sameNameDobClash"] as const)
    for (const pair of planted[k]) plans.push(...pair);
  for (const [, nodni] of planted.intoDni) plans.push(nodni);
  const noDniSoFar = plans.filter((p) => !p.dniRaw && p.role !== "error").length;
  for (let i = noDniSoFar; i < SYNTH_STATS.noDni; i++) {
    const name = reg.person3();
    let phones: Phone[] = rnd() < 0.65 ? [uq.mobile()] : [];
    const emails = rnd() < 0.55 ? [uq.email(name)] : [];
    if (phones.length === 0 && emails.length === 0) phones = [uq.mobile()];
    plans.push(
      base({ pid: newPid(), role: "nodni", name, phones, emails, dob: rnd() < 0.35 ? uq.dob() : null, locked: false }),
    );
  }
  if (plans.length !== SYNTH_STATS.rows) throw new Error(`synth: ${plans.length} filas`);

  // 4. Familias que comparten teléfono / email (personas distintas, grupos de 2 a 8).
  const free = () => plans.filter((p) => !p.locked);
  const buildFamilies = (field: "phones" | "emails", target: number) => {
    const candidates = shuffle(rnd, free());
    let remaining = target - sharedRowCount(plans, field);
    let first = true;
    let at = 0;
    while (remaining > 0) {
      let size: number;
      if (first) size = SYNTH_STATS.maxFamily;
      else if (remaining <= SYNTH_STATS.maxFamily) size = remaining;
      else {
        size = pick(rnd, [2, 2, 2, 3, 3, 4, 5, 6]);
        if (remaining - size === 1) size += 1;
      }
      first = false;
      const members = candidates.slice(at, at + size);
      at += size;
      if (field === "phones") {
        const ph = uq.mobile();
        for (const m of members) m.phones = [ph];
      } else {
        const em = uq.email(members[0].name as Name, true);
        for (const m of members) m.emails = [em];
      }
      remaining -= size;
    }
  };
  buildFamilies("phones", SYNTH_STATS.sharedPhoneRows);
  buildFamilies("emails", SYNTH_STATS.sharedEmailRows);

  // 5. Segundo teléfono (93) y 2-3 emails (45) en la misma celda; ninguna otra fila tiene más de uno.
  for (const p of shuffle(rnd, free().filter((x) => x.phones.length === 1)).slice(0, SYNTH_STATS.twoPhones))
    p.phones.push(uq.mobile());
  shuffle(rnd, free().filter((x) => x.emails.length === 1))
    .slice(0, SYNTH_STATS.multiEmails)
    .forEach((p, i) => {
      p.emails.push(uq.email(p.name as Name));
      if (i < 15) p.emails.push(uq.email(p.name as Name));
    });

  // 6. Nacimientos exactos (2.233) ajustando solo filas libres; sexo (212) en filas libres.
  let dobCount = plans.filter((p) => p.dob).length;
  const freeRows = shuffle(rnd, free());
  for (const p of freeRows) {
    if (dobCount === SYNTH_STATS.isoDob) break;
    if (dobCount < SYNTH_STATS.isoDob && !p.dob) {
      p.dob = uq.dob();
      dobCount += 1;
    } else if (dobCount > SYNTH_STATS.isoDob && p.dob) {
      p.dob = null;
      dobCount -= 1;
    }
  }
  for (const p of shuffle(rnd, free()).slice(0, SYNTH_STATS.withSex)) p.sex = rnd() < 0.55 ? "female" : "male";

  // 7. Coberturas: 564 filas, las 204 escrituras usadas al menos una vez; formatos exactos (« - » 222, «#» 171).
  const spellings = coverageSpellings();
  const covRows = shuffle(
    rnd,
    plans.filter((p) => p.role !== "error" && p.role !== "bare" && p.role !== "C"),
  ).slice(0, SYNTH_STATS.coverages);
  const covNames = [...spellings];
  const common = spellings.slice(0, 20);
  while (covNames.length < SYNTH_STATS.coverages) covNames.push(pick(rnd, common));
  shuffle(rnd, covNames);
  const BOTH = 100;
  const formats: ("both" | "dash" | "hash" | "plain")[] = shuffle(rnd, [
    ...repeat<"both">("both", BOTH),
    ...repeat<"dash">("dash", SYNTH_STATS.coverageWithDash - BOTH),
    ...repeat<"hash">("hash", SYNTH_STATS.coverageWithHash - BOTH),
    ...repeat<"plain">(
      "plain",
      SYNTH_STATS.coverages - BOTH - (SYNTH_STATS.coverageWithDash - BOTH) - (SYNTH_STATS.coverageWithHash - BOTH),
    ),
  ]);
  // «Particular»/«Sin OS» nunca con plan ni afiliado: se le cambia el formato con una fila «plain» común.
  for (let i = 0; i < covNames.length; i++) {
    if (!NO_COVERAGE_SPELLINGS.has(covNames[i]) || formats[i] === "plain") continue;
    const j = formats.findIndex((fm, idx) => fm === "plain" && !NO_COVERAGE_SPELLINGS.has(covNames[idx]));
    [formats[i], formats[j]] = [formats[j], formats[i]];
  }
  covRows.forEach((p, i) => {
    const nm = covNames[i];
    const member = () => {
      const d = String(int(rnd, 10_000_000, 999_999_999));
      return rnd() < 0.3 ? `${d.slice(0, 4)} ${d.slice(4)}` : d;
    };
    const fm = formats[i];
    p.coverage =
      fm === "both"
        ? `${nm} - ${pick(rnd, PLAN_NAMES)} #${member()}`
        : fm === "dash"
          ? `${nm} - ${pick(rnd, PLAN_NAMES)}`
          : fm === "hash"
            ? `${nm} #${member()}`
            : nm;
  });

  // 8. DNI con puntos: 3 filas de grupos distintos.
  const dottedGroups = new Set<number>();
  for (const p of shuffle(rnd, plans.filter((x) => x.role === "group"))) {
    if (dottedGroups.size === f.dotted) break;
    if (dottedGroups.has(p.group as number)) continue;
    dottedGroups.add(p.group as number);
    p.dniRaw = dotted(p.dniRaw);
    p.dniFormat = "dotted";
  }

  // 9. Orden del archivo: al azar, pero la fila «distinta» de un grupo nunca es la primera (la sugerencia KEEP del
  //    mayor subconjunto compatible desempata por la fila más chica: así el esperado es determinístico).
  shuffle(rnd, plans);
  const firstIdx = new Map<number, number>();
  plans.forEach((p, i) => {
    if (p.group !== null && !firstIdx.has(p.group)) firstIdx.set(p.group, i);
  });
  for (const [g, i] of firstIdx) {
    if (!plans[i].odd) continue;
    const j = plans.findIndex((p, idx) => idx > i && p.group === g);
    [plans[i], plans[j]] = [plans[j], plans[i]];
  }

  // 10. Celdas crudas + normalización real (IMP-NORM).
  const rows: SynthRow[] = plans.map((p, i) => {
    const rowNumber = i + 2;
    const raw: DrappRaw = {
      firstName: p.name ? renderName(p.name.first, p.style) : "",
      lastName: p.name ? renderName(p.name.last, p.style) : "",
      identification: p.dniRaw,
      dob: p.dob ?? "",
      gender: p.sex ?? "",
      phones: p.phones.map((ph) => renderPhone(rnd, ph)).join(rnd() < 0.8 ? ", " : " / "),
      emails: p.emails.map((e, k) => (k === 0 && rnd() < 0.2 ? e[0].toUpperCase() + e.slice(1) : e)).join(", "),
      financiers: p.coverage ?? "",
      id: p.extId,
      country: "AR",
      createdAt: new Date(Date.UTC(2023, 0, 1) + i * 3_600_000).toISOString(),
      createdBy: "synthetic",
      teamID: "synthetic-team",
    };
    const normalized: NormalizedRow = {
      ...normalizeImportPatient(
        {
          firstName: raw.firstName,
          lastName: raw.lastName,
          documentId: raw.identification,
          birthDate: raw.dob,
          sex: raw.gender,
          phones: raw.phones,
          emails: raw.emails,
          coverage: raw.financiers,
          externalId: raw.id,
        },
        { today: SYNTH_TODAY },
      ),
      rowNumber,
    };
    return { rowNumber, raw, normalized, personId: p.pid, dniFormat: p.dniFormat };
  });
  const rowOf = new Map(plans.map((p, i) => [p, i + 2]));
  const rn = (p: Plan) => rowOf.get(p) as number;

  const groupRows = new Map<number, number[]>();
  plans.forEach((p, i) => {
    if (p.group === null) return;
    if (!groupRows.has(p.group)) groupRows.set(p.group, []);
    groupRows.get(p.group)!.push(i + 2);
  });
  const groups: SynthGroup[] = groupMeta.map((m, g) => {
    const rs = groupRows.get(g) as number[];
    const oddRow = rs.find((r) => plans[r - 2].odd) ?? null;
    return { rowNumbers: rs, nameClass: m.cls, dobConflict: m.clash, oddRowNumber: oddRow };
  });
  const pairRows = (ps: Plan[][]) => ps.map(([a, b]) => [rn(a), rn(b)].sort((x, y) => x - y) as [number, number]);
  const plantedOut: SynthPlanted = {
    sameNamePhone: pairRows(planted.sameNamePhone),
    compatibleEmail: pairRows(planted.compatibleEmail),
    sameNameBare: pairRows(planted.sameNameBare),
    intoDni: planted.intoDni.map(([a, b]) => [rn(a), rn(b)]),
    sameNameDobClash: pairRows(planted.sameNameDobClash),
    noName: plans.filter((p) => p.role === "error").map(rn),
  };

  // 11. Lo esperado, desde la verdad del plan.
  const zeroKinds = (): Record<ImportRowKind, number> => ({
    NEW: 0,
    MERGED: 0,
    FILL: 0,
    SAME: 0,
    REACTIVATE: 0,
    CONFLICT: 0,
    ERROR: 0,
  });
  const unitsByKind = zeroKinds();
  const rowsByKind = zeroKinds();
  const conflicts: Record<ImportConflict, number> = {
    DNI_NAME_FILE: 0,
    DOB_FILE: 0,
    DNI_NAME_DB: 0,
    ARCHIVED: 0,
    NODNI_DOUBT: 0,
  };
  const suggested: Partial<Record<ImportDecision, number>> = {};
  const sug = (d: ImportDecision, n: number) => (suggested[d] = (suggested[d] ?? 0) + n);
  const add = (k: ImportRowKind, units: number, rowsN: number) => {
    unitsByKind[k] += units;
    rowsByKind[k] += rowsN;
  };
  for (const g of groups) {
    const n = g.rowNumbers.length;
    const meta = groupMeta[groups.indexOf(g)];
    if (meta.mergeable) add("MERGED", 1, n);
    else {
      add("CONFLICT", 1, n);
      conflicts[g.nameClass === "identical" || g.nameClass === "contains" ? "DOB_FILE" : "DNI_NAME_FILE"] += 1;
      sug("KEEP", n - 1);
      sug("NO_DNI", 1);
    }
  }
  add("ERROR", N_ERROR, N_ERROR);
  add("MERGED", N_INTO_DNI + N_A, 2 * (N_INTO_DNI + N_A));
  const doubts = N_B + N_BARE_PAIRS + N_E;
  add("CONFLICT", doubts, doubts);
  conflicts.NODNI_DOUBT += doubts;
  sug("CREATE", doubts);
  const accounted = Object.values(rowsByKind).reduce((a, b) => a + b, 0);
  add("NEW", SYNTH_STATS.rows - accounted, SYNTH_STATS.rows - accounted);
  const missingDniUnits = N_A + 2 * N_B + 2 * N_BARE_PAIRS + 2 * N_E + plans.filter((p) => p.role === "bare" || p.role === "nodni").length;

  const expected: SynthExpected = { unitsByKind, rowsByKind, conflicts, suggested, missingDniUnits };
  const ds: SynthDataset = {
    seed,
    rows,
    normalized: rows.map((r) => r.normalized),
    groups,
    planted: plantedOut,
    existing: [],
    scenario: null,
    expected,
  };
  if (opts.existing) addExisting(ds, plans, reg, typeof opts.existing === "object" ? opts.existing : {});
  return ds;
}

// ─── Foto de la base (opcional) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Elige filas sueltas «NEW» y les arma un paciente existente que las lleve a cada caso de C-IMP4, + `unrelated`
 * pacientes ajenos (para el presupuesto de < 1 s con base cargada). Stream propio del PRNG y valores únicos de un
 * `Uniq` nuevo con prefijos distintos: no cambia el archivo.
 */
function addExisting(ds: SynthDataset, plans: Plan[], reg: NameRegistry, o: { unrelated?: number }): void {
  const rnd = mulberry32(ds.seed ^ 0x5bd1e995);
  // `reg` es el MISMO registro del archivo (sigue con su stream; las filas ya están armadas, así que no las cambia): los
  // nombres nuevos tampoco pueden ser compatibles con los del archivo.
  const uq = new Uniq(rnd);
  const byRow = new Map(ds.rows.map((r) => [r.rowNumber, r]));
  // Los DNI y teléfonos del archivo, para que los ajenos no choquen.
  const fileDni = new Set(ds.rows.map((r) => r.normalized.documentId).filter(Boolean) as string[]);
  const filePhone = new Set(ds.rows.flatMap((r) => r.normalized.phones.map((p) => p.key)));
  const singles = shuffle(
    rnd,
    plans.map((p, i) => ({ p, row: i + 2 })).filter(({ p }) => p.role === "single"),
  );
  const take = (n: number, ok: (r: SynthRow) => boolean): number[] => {
    const out: number[] = [];
    while (out.length < n) {
      const c = singles.shift();
      if (!c) throw new Error("synth: faltan filas para la foto de la base");
      if (ok(byRow.get(c.row) as SynthRow)) out.push(c.row);
    }
    return out;
  };
  const scenario: SynthExistingScenario = {
    fill: take(40, (r) => r.normalized.phones.length > 0 && r.dniFormat === "d8"),
    same: take(25, () => true),
    nameDb: take(15, () => true),
    reactivate: take(12, () => true),
    archivedManual: take(10, () => true),
    noDniFill: shuffle(
      rnd,
      plans
        .map((p, i) => ({ p, row: i + 2 }))
        .filter(({ p }) => p.role === "nodni" && p.phones.length > 0 && p.emails.length > 0)
        .map((x) => x.row),
    ).slice(0, 8),
  };
  let idN = 0;
  const id = () => `cexist${String(++idN).padStart(6, "0")}`;
  const ARCHIVED_AT = new Date("2026-10-01T15:00:00.000Z");
  const snap = (r: SynthRow, over: Partial<ExistingPatientSnapshot>): ExistingPatientSnapshot => {
    const n = r.normalized;
    const cov = n.coverages[0];
    return {
      id: id(),
      firstName: n.firstName,
      lastName: n.lastName,
      documentId: n.documentId,
      dateOfBirth: n.dateOfBirth,
      sex: n.sex,
      email: n.emails[0] ?? null,
      phone: n.phones[0]?.value ?? null,
      otherPhones: n.phones.slice(1).map((p) => p.value),
      otherEmails: n.emails.slice(1),
      coverage: cov ? { insurerName: cov.insurerName, isParticular: false, planName: cov.planName, memberId: cov.memberId } : null,
      archivedAt: null,
      archivedReason: null,
      externalSource: "drapp",
      externalId: n.externalId,
      ...over,
    };
  };
  const existing: ExistingPatientSnapshot[] = [];
  for (const row of scenario.fill) {
    const r = byRow.get(row) as SynthRow;
    // DNI guardado CON puntos y nombre en mayúsculas: el match va por `patient_dni_norm` y sin mayúsculas.
    existing.push(
      snap(r, {
        firstName: r.normalized.firstName.toUpperCase(),
        documentId: dotted(r.normalized.documentId as string),
        phone: null,
        otherPhones: [],
        email: null,
        otherEmails: [],
        externalSource: null,
        externalId: null,
      }),
    );
  }
  for (const row of scenario.same) existing.push(snap(byRow.get(row) as SynthRow, {}));
  for (const row of scenario.nameDb) {
    const nm = reg.person3();
    existing.push(
      snap(byRow.get(row) as SynthRow, {
        firstName: nm.first,
        lastName: nm.last,
        externalSource: null,
        externalId: null,
        email: null,
        phone: null,
        otherEmails: [],
        otherPhones: [],
      }),
    );
  }
  for (const row of scenario.reactivate)
    existing.push(snap(byRow.get(row) as SynthRow, { archivedAt: ARCHIVED_AT, archivedReason: "import_undo" }));
  for (const row of scenario.archivedManual)
    existing.push(
      snap(byRow.get(row) as SynthRow, {
        archivedAt: ARCHIVED_AT,
        archivedReason: null,
        externalSource: null,
        externalId: null,
      }),
    );
  for (const row of scenario.noDniFill)
    existing.push(
      snap(byRow.get(row) as SynthRow, { email: null, otherEmails: [], externalSource: null, externalId: null }),
    );
  const unrelated = o.unrelated ?? 3000;
  for (let i = 0; i < unrelated; i++) {
    const nm = reg.person3();
    let dni = uq.dni(8);
    while (fileDni.has(dni)) dni = uq.dni(8);
    let ph = uq.mobile();
    while (ph.kind === "m" && filePhone.has(ph.nsn.slice(-8))) ph = uq.mobile();
    const archived = i % 10 === 0;
    existing.push({
      id: id(),
      firstName: nm.first,
      lastName: nm.last,
      documentId: rnd() < 0.85 ? dni : null,
      dateOfBirth: rnd() < 0.4 ? uq.dob() : null,
      sex: null,
      email: rnd() < 0.5 ? `ajeno${i}@example.org` : null,
      phone: ph.kind === "m" ? `+549${ph.nsn}` : null,
      otherPhones: [],
      otherEmails: [],
      coverage: null,
      archivedAt: archived ? ARCHIVED_AT : null,
      archivedReason: archived && i % 20 === 0 ? "import_undo" : null,
      externalSource: archived && i % 20 === 0 ? "drapp" : null,
      externalId: archived && i % 20 === 0 ? uq.extId() : null,
    });
  }
  shuffle(rnd, existing);

  // Esperado con base: cada fila elegida deja de ser NEW.
  const e = ds.expected;
  const move = (k: ImportRowKind, n: number) => {
    e.unitsByKind.NEW -= n;
    e.rowsByKind.NEW -= n;
    e.unitsByKind[k] += n;
    e.rowsByKind[k] += n;
  };
  move("FILL", scenario.fill.length + scenario.noDniFill.length);
  move("SAME", scenario.same.length);
  move("REACTIVATE", scenario.reactivate.length);
  move("CONFLICT", scenario.nameDb.length + scenario.archivedManual.length);
  e.conflicts.DNI_NAME_DB += scenario.nameDb.length;
  e.conflicts.ARCHIVED += scenario.archivedManual.length;
  e.suggested.NO_DNI = (e.suggested.NO_DNI ?? 0) + scenario.nameDb.length;
  e.suggested.REACTIVATE = (e.suggested.REACTIVATE ?? 0) + scenario.archivedManual.length;
  ds.existing = existing;
  ds.scenario = scenario;
}

// ─── CSV ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** El archivo como lo exporta drapp (UTF-8, coma), para IMP-MAP / IMP-UP / E2E. */
export function toDrappCsv(rows: readonly SynthRow[]): string {
  const lines = [DRAPP_HEADER.join(",")];
  for (const r of rows) lines.push(DRAPP_HEADER.map((h) => csvCell(r.raw[h])).join(","));
  return lines.join("\n") + "\n";
}

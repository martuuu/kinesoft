/**
 * BC1 · IMP-CLS: obras sociales del archivo de import (§B.4 de `wip-20/bc-design-imp.md`). PURO: recibe los catálogos
 * (las `Insurer` del consultorio y los `Payer` globales) como input; la lectura de la base es de IMP-UP.
 *
 * Por qué agrupar: el export real trae ~204 escrituras de obra social para muchas menos entidades («OSDE», «O.S.D.E.»,
 * «Osde S.A.»). El consultorio decide UNA vez por entidad, no por escritura ni por paciente. La clave es la misma
 * `matchKey` del catálogo global (`lib/catalog/normalize.ts`), así «vincular» y «crear vinculada» usan exactamente el
 * mismo criterio que la búsqueda del catálogo y que `Payer.matchKey @unique`.
 *
 * Sugerencias (el consultorio puede cambiar cada una en la vista previa; la decisión va a `PatientImportBatch.insurerMap`):
 *   1. «Particular» / «sin OS» (o la Insurer `isParticular` del consultorio) → NONE: el paciente queda sin cobertura.
 *   2. Una Insurer del consultorio con la misma matchKey → LINK («Vincular»). Si hay varias, la activa primero.
 *   3. Un Payer global (no archivado) por nombre o alias: si el consultorio ya tiene una Insurer vinculada a ese Payer
 *      → LINK a esa; si no → CREATE («Crear en tu catálogo vinculada a X»; el copy avisa «copago $ 0»).
 *   4. Si no → TEXT («Dejar como texto», el default de §B.4: `insurerId` NULL, rige Particular).
 * Nunca se crea nada solo: CREATE es una sugerencia que el consultorio acepta.
 */
import { matchKey } from "@/lib/catalog/normalize";
import type { ImportCoverage, InsurerDecision } from "./types";

/** Lo que hace falta de `Insurer` (del consultorio). */
export type TenantInsurerRef = {
  id: string;
  name: string;
  active: boolean;
  isParticular: boolean;
  payerId: string | null;
};

/** Lo que hace falta de `Payer` (catálogo global). `matchKey` ya persistida; los alias se normalizan acá. */
export type PayerRef = {
  id: string;
  name: string;
  matchKey: string;
  aliases: string[];
  archivedAt?: Date | string | null;
};

export type CoverageCatalogs = { insurers: readonly TenantInsurerRef[]; payers: readonly PayerRef[] };

export type CoverageGroup = {
  /** `matchKey` de la obra social: la clave de `insurerMap`. */
  key: string;
  /** La escritura más frecuente (desempate: la primera que apareció). */
  label: string;
  /** Escrituras del archivo con su cantidad, de la más a la menos frecuente. */
  spellings: { name: string; count: number }[];
  /** Coberturas (filas) del grupo. */
  count: number;
  suggestion: InsurerDecision;
  /** Para el copy: «Vincular a <nombre>» / «Crear vinculada a <nombre>». null para TEXT/NONE. */
  targetName: string | null;
};

/**
 * Claves (ya pasadas por `matchKey`) que significan «sin cobertura». `matchKey` saca puntos y mayúsculas («Sin O.S.»
 * → «sin os»), pero NO el prefijo «obra social» en el medio («sin obra social» queda entero).
 */
const NO_COVERAGE_KEYS = new Set([
  "particular",
  "particulares",
  "sin os",
  "sin obra social",
  "sin cobertura",
  "no tiene",
  "no posee",
  "ninguna",
  "ninguno",
  "privado",
  "privada",
]);

/** «Particular» / «sin OS» y variantes → el paciente queda sin cobertura (§B.4). */
export function isNoCoverageName(name: string): boolean {
  return NO_COVERAGE_KEYS.has(matchKey(name));
}

function suggest(
  key: string,
  catalogs: CoverageCatalogs,
  payerByKey: Map<string, PayerRef>,
): { suggestion: InsurerDecision; targetName: string | null } {
  if (NO_COVERAGE_KEYS.has(key)) return { suggestion: { action: "NONE" }, targetName: null };
  // La activa primero: una Insurer dada de baja con el mismo nombre no debería ganarle a una activa.
  const sameKey = catalogs.insurers
    .filter((i) => matchKey(i.name) === key)
    .sort((a, b) => Number(b.active) - Number(a.active));
  if (sameKey.length > 0) {
    const ins = sameKey[0];
    if (ins.isParticular) return { suggestion: { action: "NONE" }, targetName: null };
    return { suggestion: { action: "LINK", insurerId: ins.id }, targetName: ins.name };
  }
  const payer = payerByKey.get(key);
  if (payer) {
    const linked = catalogs.insurers
      .filter((i) => i.payerId === payer.id && !i.isParticular)
      .sort((a, b) => Number(b.active) - Number(a.active))[0];
    if (linked) return { suggestion: { action: "LINK", insurerId: linked.id }, targetName: linked.name };
    return { suggestion: { action: "CREATE", payerId: payer.id }, targetName: payer.name };
  }
  return { suggestion: { action: "TEXT" }, targetName: null };
}

/**
 * Agrupa las coberturas del archivo por `matchKey` y sugiere qué hacer con cada grupo. Recibe UNA entrada por
 * cobertura (típicamente la primera de cada unidad, la que se importa; las demás «solo se listan»). Las de nombre que
 * no deja clave (todo signos) se ignoran: no hay entidad que vincular.
 */
export function groupImportCoverages(
  coverages: Iterable<Pick<ImportCoverage, "insurerName">>,
  catalogs: CoverageCatalogs,
): CoverageGroup[] {
  const payerByKey = new Map<string, PayerRef>();
  for (const p of catalogs.payers) {
    if (p.archivedAt) continue;
    // El nombre manda sobre un alias de otro Payer (el alias es más débil).
    const keys = [p.matchKey || matchKey(p.name), ...p.aliases.map(matchKey)];
    keys.forEach((k, i) => {
      if (!k) return;
      if (i === 0 || !payerByKey.has(k)) payerByKey.set(k, p);
    });
  }
  const byKey = new Map<string, { order: number; count: number; spellings: Map<string, { count: number; order: number }> }>();
  let order = 0;
  for (const c of coverages) {
    const name = c.insurerName.trim().replace(/\s+/g, " ");
    const key = matchKey(name);
    if (!key) continue;
    let g = byKey.get(key);
    if (!g) byKey.set(key, (g = { order: order++, count: 0, spellings: new Map() }));
    g.count += 1;
    const s = g.spellings.get(name);
    if (s) s.count += 1;
    else g.spellings.set(name, { count: 1, order: order++ });
  }
  const out: (CoverageGroup & { order: number })[] = [];
  for (const [key, g] of byKey) {
    const spellings = [...g.spellings.entries()]
      .sort((a, b) => b[1].count - a[1].count || a[1].order - b[1].order)
      .map(([name, s]) => ({ name, count: s.count }));
    out.push({ key, label: spellings[0].name, spellings, count: g.count, order: g.order, ...suggest(key, catalogs, payerByKey) });
  }
  return out.sort((a, b) => b.count - a.count || a.order - b.order).map(({ order: _o, ...g }) => g);
}

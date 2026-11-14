import "server-only";

/**
 * BC1 · IMP-UP: obras sociales del import contra la base (§B.4 de `wip-20/bc-design-imp.md`). La agrupación y la
 * sugerencia son PURAS (`insurers.ts`, IMP-CLS); acá van las lecturas (Insurer del consultorio por `matchKey`, Payer
 * global por nombre/alias) y la validación de lo que manda el cliente en `setImportInsurerMap`.
 *
 * - Insurer: `where: { tenantId }` a mano (en prod la conexión es BYPASSRLS: es la única barrera).
 * - Payer: catálogo global (RLS de solo lectura `payer_read`); se leen los no archivados con su `matchKey` y alias (el
 *   catálogo tiene cientos de filas, no miles: una lectura por subida).
 * - Nunca se crea nada acá: «Crear en tu catálogo» lo hace IMP-COMMIT una vez, antes de los tramos.
 */
import type { Prisma } from "@prisma/client";
import { groupImportCoverages, type CoverageCatalogs, type CoverageGroup } from "./insurers";
import type { ClassifiedUnit, InsurerDecision, InsurerMap } from "./types";

type Tx = Prisma.TransactionClient;

export async function loadCoverageCatalogsInTx(tx: Tx, tenantId: string): Promise<CoverageCatalogs> {
  const [insurers, payers] = await Promise.all([
    // BC4 (C-ARC4): las obras sociales archivadas no se sugieren ni se ofrecen para «Vincular» (las inactivas de antes sí,
    // como hasta ahora: la UI las marca).
    tx.insurer.findMany({
      where: { tenantId, archivedAt: null },
      select: { id: true, name: true, active: true, isParticular: true, payerId: true },
      orderBy: { name: "asc" },
    }),
    tx.payer.findMany({
      where: { archivedAt: null },
      select: { id: true, name: true, matchKey: true, aliases: true, archivedAt: true },
    }),
  ]);
  return { insurers, payers };
}

/**
 * Grupos de obras sociales del lote: la PRIMERA cobertura de cada unidad no-ERROR (las demás «solo se listan»,
 * §B.4). Unidades en conflicto también cuentan: la decisión del grupo vale para cuando el conflicto se resuelva.
 */
export function coverageGroupsFor(units: readonly ClassifiedUnit[], catalogs: CoverageCatalogs): CoverageGroup[] {
  const firsts = [];
  for (const u of units) {
    if (u.kind === "ERROR") continue;
    const c = u.data?.coverages[0];
    if (c) firsts.push(c);
  }
  return groupImportCoverages(firsts, catalogs);
}

/**
 * Mapa por defecto = la sugerencia de cada grupo, conservando lo que el consultorio ya había decidido para una clave
 * que sigue en el archivo (cambiar el mapeo de columnas no le borra las decisiones de obras sociales).
 */
export function mergeInsurerMap(groups: readonly CoverageGroup[], previous: InsurerMap | null): InsurerMap {
  const out: InsurerMap = {};
  for (const g of groups) out[g.key] = previous?.[g.key] ?? g.suggestion;
  return out;
}

const INVALID = "Alguna de las obras sociales elegidas ya no existe. Recargá la página.";

/**
 * Valida las decisiones que manda el cliente: la clave tiene que ser un grupo del lote; «Vincular» a una Insurer DEL
 * CONSULTORIO que no sea la Particular (eso es NONE); «Crear» desde un Payer global no archivado. Devuelve el copy del
 * error o null. Las FK saltean RLS: por eso se valida a mano antes de guardar.
 */
export async function validateInsurerDecisionsInTx(
  tx: Tx,
  tenantId: string,
  decisions: InsurerMap,
  groupKeys: ReadonlySet<string>,
): Promise<string | null> {
  const linkIds = new Set<string>();
  const payerIds = new Set<string>();
  for (const [key, d] of Object.entries(decisions) as [string, InsurerDecision][]) {
    if (!groupKeys.has(key)) return INVALID;
    if (d.action === "LINK") linkIds.add(d.insurerId);
    else if (d.action === "CREATE") payerIds.add(d.payerId);
  }
  if (linkIds.size > 0) {
    const n = await tx.insurer.count({ where: { tenantId, id: { in: [...linkIds] }, isParticular: false, archivedAt: null } });
    if (n !== linkIds.size) return INVALID;
  }
  if (payerIds.size > 0) {
    const n = await tx.payer.count({ where: { id: { in: [...payerIds] }, archivedAt: null } });
    if (n !== payerIds.size) return INVALID;
  }
  return null;
}

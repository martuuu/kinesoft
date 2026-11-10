import type { ReceptionAction, ReceptionState } from "@/lib/reception-state";
import { filterEntries, type ReceptionFilter } from "@/lib/reception-view-state";

/**
 * [MB2-REC · C-MB2-T / C-MB2-D / D-MB2-10] «Próximo estado + ⋯» de Recepción: un solo botón lleno por turno y el resto en
 * un menú, en la tabla de escritorio y en las cards (tablet y celular).
 *
 * Por qué: con los 3 o 4 botones por fila (Llegó · Ausente, o Llamar · En atención · Atendido · Deshacer) la columna
 * Acciones medía ~300 px y a 1024 la tabla (1038 px) no entraba en su contenedor (918): Acciones quedaba fuera de la
 * vista detrás de un scroll horizontal (R-MB-01). En el celular los mismos botones dejaban el nombre en ~12 caracteres
 * (R-MB-07). /sala ya trabaja así (`deskPrimary` / `deskMenuItems`): la Secretaria ve el mismo gesto en las dos.
 *
 * Pura (para el test). La regla del primario es la de siempre (`primaryAction` de la fila: la primera transición que
 * avanza el turno; «Ausente» y «Deshacer» nunca son primarios). Lo nuevo: qué va al menú y en qué orden.
 */
export type ReceptionStep = { kind: "action"; action: ReceptionAction } | { kind: "collect" };

export type ReceptionRowPlan = {
  /** El botón lleno de la fila/card; null = solo «⋯» (o nada). */
  primary: ReceptionStep | null;
  /** El resto, en el orden del menú: otras transiciones, Cobrar, Ausente, Deshacer. */
  menu: ReceptionStep[];
};

const isAdvance = (a: ReceptionAction) => a !== "deshacer" && a !== "ausente";

/**
 * - `actions`: las de `visibleActions` (ya sin Llegó/Llamar/En atención fuera de hoy).
 * - `operates`: la vista opera (`canOperate`), el actor opera ESTA fila (`receptionRowOperable`) y no está cancelada.
 * - `owes`: el viewer cobra esta fila y debe ([CF2-RC]; la tabla pasa `false` porque su «Cobrar» vive en la columna
 *   «Cobro», CF2-ZF1).
 *
 * «Cobrar» es primario solo cuando no queda ninguna transición (el atendido que debe, o quien cobra sin operar la fila):
 * misma jerarquía que /sala (`deskPrimary`) y que la columna «Cobro» de la tabla (`collectPrimary`, CF2-ZF1).
 */
export function receptionRowPlan({
  actions,
  operates,
  owes,
}: {
  actions: ReadonlyArray<ReceptionAction>;
  operates: boolean;
  owes: boolean;
}): ReceptionRowPlan {
  const ops = operates ? actions : [];
  const advance = ops.find(isAdvance);
  const primary: ReceptionStep | null = advance ? { kind: "action", action: advance } : owes ? { kind: "collect" } : null;
  const menu: ReceptionStep[] = ops.filter((a) => isAdvance(a) && a !== advance).map((action) => ({ kind: "action", action }));
  if (owes && primary?.kind !== "collect") menu.push({ kind: "collect" });
  if (ops.includes("ausente")) menu.push({ kind: "action", action: "ausente" });
  if (ops.includes("deshacer")) menu.push({ kind: "action", action: "deshacer" });
  return { primary, menu };
}

/**
 * Filtro de la vista. Los de `RECEPTION_FILTERS` (lib, compartidos con /sala), «Por cobrar» (CF2-RC) y «Demorados»:
 * en tablet y celular los KPIs dejan de ser una franja aparte y pasan a ser los chips que filtran (C-MB2-T: «KPIs en
 * una línea que además filtran»). «Demorados» era el único KPI sin chip: el demorado está adentro de «Por llegar», pero
 * la Secretaria lo busca solo, para llamarlo por teléfono.
 */
export type ReceptionViewFilter = ReceptionFilter | "por-cobrar" | "demorados";

/** Pura: las entries que muestra la vista con `filter`. `owes` decide «Por cobrar» (sin él, «Por cobrar» = «Todos»). */
export function receptionViewEntries<T extends { state: ReceptionState }>(
  entries: ReadonlyArray<T>,
  filter: ReceptionViewFilter,
  owes: ((e: T) => boolean) | null
): T[] {
  if (filter === "por-cobrar") return owes ? entries.filter(owes) : [...entries];
  if (filter === "demorados") return entries.filter((e) => e.state === "demorado");
  return filterEntries(entries, filter);
}

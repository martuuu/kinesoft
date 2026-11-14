/**
 * BC4 W3 · ARC-U-CFG (`wip-20/bc-design-arc.md` C-ARC3, C-ARC5; D-ARC-18) · lógica PURA de la pestaña «Archivados» de
 * Configuración: qué chips se ven, cómo se acumulan las páginas, qué pasa con una fila al restaurarla y el copy propio
 * del panel. Sin React ni Next: lo usa `archivados-panel.tsx` y lo fija `tests/unit/arc-u-cfg-logic.test.ts`.
 *
 * Por qué aparte del panel: el panel es un chunk diferido (`next/dynamic`, +0 en el JS inicial de /configuracion) que
 * carga sus datos al abrir; los render tests no tienen DOM para clickear «Cargar más» o [Restaurar], así que las
 * transiciones de estado (página nueva, fila restaurada, contador que baja, chip que desaparece) viven acá y se testean
 * como funciones.
 *
 * El copy de la vista (rótulos, choques de C-ARC5, «Archivado el 10/11 por Ana») sale de `lib/archive-types.ts` y
 * `lib/archive-logic.ts` (ARC-K): acá solo lo que es del panel (estado de carga, modo lectura, soporte).
 */
import {
  ARCHIVE_COPY,
  ARCHIVE_KIND_LABEL,
  type ArchiveKind,
  type ArchivedPage,
  type ArchivedRow,
  type ArchivedSummary,
} from "@/lib/archive-types";
import { archivedByLine } from "@/lib/archive-logic";
import type { ToastSpec } from "@/lib/save-action-core";

export const ARCHIVADOS_COPY = {
  title: "Archivados",
  /** Voseo, sin «→». Explica qué es la pestaña y que nada se perdió (C-ARC6: en la app nada se borra en duro). */
  lead: "Lo que se archiva no se borra: queda acá y lo podés restaurar cuando quieras.",
  loading: "Cargando Archivados…",
  loadingList: "Cargando…",
  loadFailed: "No pudimos cargar Archivados. Probá de nuevo en un rato.",
  retry: "Reintentar",
  restoring: "Restaurando…",
  loadingMore: "Cargando…",
  /** PL-3a: modo lectura del consultorio (el server lo rechaza igual con `writableError`). */
  readOnly: "El consultorio está en modo lectura: podés mirar lo archivado, pero no restaurarlo.",
  /** C-ARC2: soporte solo mira (`withSupportWritable` como el resto). */
  support: "Como soporte, podés mirar lo archivado, pero no restaurarlo.",
  chipsLabel: "Tipo de archivado",
  /** El tipo elegido quedó sin filas (alguien restauró todo mientras mirabas). */
  emptyKind: "No queda nada archivado de este tipo.",
} as const;

/**
 * BC4 ZB-9: restaurar a alguien del Equipo le devuelve el acceso y ocupa un lugar del plan con un clic: es el único tipo
 * que pasa por confirm (el resto no abre nada y el choque queda debajo de su fila, ARC-U-CFG-H4). Nombre visible del
 * miembro (la fila ya lo muestra), nunca el email.
 */
export function restoreMemberConfirm(name: string) {
  return {
    title: `¿Restaurar a ${name}?`,
    message: "Vuelve a entrar al consultorio con su rol de antes, sin «Co-titular» ni delegaciones, y ocupa un lugar del plan.",
    confirmLabel: "Restaurar",
  };
}

/** BC4 ZB-4: id de la tarjeta de la lista, para llevarla a la vista al elegir un chip en mobile. */
export const ARCHIVADOS_LIST_ID = "archivados-lista";

/**
 * BC4 ZB-4: a 390 px los chips ocupan varias filas y la lista queda debajo del pliegue (y de la barra inferior): al
 * elegir un chip, en pantallas angostas (< 640, el corte de `archivados.module.css`) se baja hasta la lista. Sin
 * `matchMedia` (ratchet `[MB2-ZA]`: el tier es para tablet/escritorio, no este corte) y salto instantáneo: sin
 * animación no hay nada que respetar de `prefers-reduced-motion`.
 */
export function scrollListIntoViewOnNarrow(): void {
  if (typeof window === "undefined" || window.innerWidth >= 640) return;
  requestAnimationFrame(() => document.getElementById(ARCHIVADOS_LIST_ID)?.scrollIntoView({ block: "start" }));
}

export type ArchivadosChip = { kind: ArchiveKind; label: string; count: number };

/** C-ARC3: un chip por tipo que el actor ve, con contador; los de 0 no se muestran. Orden: el del server (`ARCHIVE_KINDS`). */
export function archivadosChips(summary: ArchivedSummary | null): ArchivadosChip[] {
  if (!summary) return [];
  return summary.kinds
    .filter((k) => k.count > 0)
    .map((k) => ({ kind: k.kind, label: ARCHIVE_KIND_LABEL[k.kind], count: k.count }));
}

/** El chip elegido: el que ya estaba si sigue visible; si no, el primero (o ninguno si no queda nada archivado). */
export function selectedArchivadosKind(chips: readonly ArchivadosChip[], current: ArchiveKind | null): ArchiveKind | null {
  if (current && chips.some((c) => c.kind === current)) return current;
  return chips[0]?.kind ?? null;
}

/** Lo que el panel tiene cargado de un tipo. `loaded=false` = todavía no se pidió la primera página. */
export type ArchivadosList = { rows: ArchivedRow[]; nextCursor: string | null; loaded: boolean };

export const EMPTY_ARCHIVADOS_LIST: ArchivadosList = { rows: [], nextCursor: null, loaded: false };

/**
 * Suma una página («Cargar más»). Sin duplicados por id: si alguien archivó algo entre una página y la siguiente, el
 * keyset (`archivedAt DESC, id DESC`) no lo repite, pero un doble clic que se coló o un reintento sí podría.
 */
export function appendArchivedPage(list: ArchivadosList, page: ArchivedPage): ArchivadosList {
  const seen = new Set(list.rows.map((r) => r.id));
  const fresh = page.rows.filter((r) => !seen.has(r.id));
  return { rows: [...list.rows, ...fresh], nextCursor: page.nextCursor, loaded: true };
}

/**
 * Restaurado: la fila sale de la lista y el contador de su chip baja (sin volver a pedir el resumen: +0 sentencias).
 * El chip que llega a 0 desaparece solo (`archivadosChips`). El cursor queda como estaba: apunta a la última fila
 * cargada, que no cambió (salvo que fuera ésta, y el keyset igual sigue siendo válido: es estrictamente menor).
 */
export function afterRestore(
  summary: ArchivedSummary,
  list: ArchivadosList,
  kind: ArchiveKind,
  id: string
): { summary: ArchivedSummary; list: ArchivadosList } {
  const had = list.rows.some((r) => r.id === id);
  return had ? { summary: decrementArchivedCount(summary, kind), list: dropArchivedRow(list, id) } : { summary, list };
}

/** El contador del chip baja uno (nunca bajo 0). Para `setState` funcional: no depende de la lista. */
export function decrementArchivedCount(summary: ArchivedSummary, kind: ArchiveKind): ArchivedSummary {
  return { ...summary, kinds: summary.kinds.map((k) => (k.kind === kind ? { ...k, count: Math.max(0, k.count - 1) } : k)) };
}

/** La fila sale de la lista cargada (el cursor no cambia). */
export function dropArchivedRow(list: ArchivadosList, id: string): ArchivadosList {
  return list.rows.some((r) => r.id === id) ? { ...list, rows: list.rows.filter((r) => r.id !== id) } : list;
}

/** La fila como se pinta: título, subtítulo, «Archivado el 10/11 por Ana» y [Restaurar] o el motivo del bloqueo. */
export type ArchivadosRowView = {
  key: string;
  title: string;
  subtitle: string | null;
  byLine: string;
  /** `restore` = botón; `blocked` = el porqué en lugar del botón (C-ARC3); `none` = solo lectura (soporte, modo lectura). */
  action: { type: "restore" } | { type: "blocked"; reason: string } | { type: "none" };
};

export function archivadosRowView(row: ArchivedRow, opts: { canWrite: boolean; now?: Date }): ArchivadosRowView {
  const byLine = archivedByLine(row.archivedAt, row.archivedByName, opts.now);
  const action: ArchivadosRowView["action"] = !row.canRestore
    ? { type: "blocked", reason: row.blockedReason?.trim() || ARCHIVE_COPY.forbidden }
    : opts.canWrite
      ? { type: "restore" }
      : { type: "none" };
  return { key: `${row.kind}:${row.id}`, title: row.title, subtitle: row.subtitle, byLine, action };
}

/** La `key` de `useSaveAction` de un [Restaurar] (un botón por fila dice «Restaurando…», no todos). */
export function restoreSaveKey(kind: ArchiveKind, id: string): string {
  return `restore:${kind}:${id}`;
}

/** El ref que manda [Restaurar]: CAS sobre el `archivedAt` que vio la pantalla (C-ARC1). */
export function restoreRefOf(row: Pick<ArchivedRow, "kind" | "id" | "archivedAt">) {
  return { kind: row.kind, id: row.id, expectedArchivedAt: row.archivedAt };
}

/**
 * Toast de éxito. Un área puede devolver `notice` (bloqueos: «Hay N turnos en ese horario: siguen como están.»): va de
 * descripción, sin perderse. Los choques de C-ARC5 NO pasan por acá: vienen como `{ ok:false, error }` y se pintan en la
 * fila.
 */
export function restoredToast(notice: string | null | undefined): ToastSpec {
  const n = notice?.trim();
  return n ? { title: ARCHIVE_COPY.restored, description: n } : ARCHIVE_COPY.restored;
}

/**
 * Qué hace el panel con un `{ ok:false, error }` de [Restaurar]:
 *  - `drop`: ya no está en Archivados (otro lo restauró): la fila sale y el contador baja, con el copy en un toast;
 *  - `reload`: alguien la cambió mientras mirabas (CAS sobre `archivedAt`): se vuelve a pedir el resumen y la lista
 *    (2 sentencias, las mismas que al abrir) y el copy va en un toast;
 *  - `inline`: todo lo demás (los choques de C-ARC5, «Ya pasó», sin permiso, sin lugar en el equipo): el copy queda
 *    debajo de la fila, que sigue ahí para que el lector haga lo que el copy le pide y vuelva a probar.
 */
export function restoreErrorEffect(error: string): "drop" | "reload" | "inline" {
  if (error === ARCHIVE_COPY.notFound) return "drop";
  if (error === ARCHIVE_COPY.stale) return "reload";
  return "inline";
}

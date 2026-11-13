/**
 * BC1 · IMP-UI2b: lógica PURA de la página de un lote de «Importar pacientes» (`/pacientes/importar/<id>`): qué
 * pestaña abrir, qué bloquea «Importar», el progreso y los dos loops por tramos (confirmar y deshacer).
 *
 * Por qué los loops viven acá y no en el componente: son la parte que puede salir mal en silencio (un tramo que no
 * avanza y el botón queda «Importando…» para siempre, un NEEDS_REVIEW que se saltea, un error que se traga). Puros, con
 * las actions inyectadas, se prueban con dobles del server sin montar React ni mockear la función bajo test
 * (`tests/unit/imp-ui2b-commit.test.tsx`). El componente solo los conecta con `useSaveAction`.
 *
 * Contratos que siguen (handoff «IMP-COMMIT (W2) → IMP-UI2», literal):
 *   1. Antes del primer tramo, `prepareImportInsurers(batchId, version)` (no cambia `version`).
 *   2. Loop `commitPatientImportChunk(batchId, version)` mientras `status === "COMMITTING" && pendingUnits > 0`. Con
 *      `pendingUnits === 0 && needsReviewUnits > 0`: frenar y mostrar las NEEDS_REVIEW. `COMMITTED` = listo.
 *   3. Errores = `ActionResult.error` con el copy de `IMPORT_ERROR_COPY` (se muestran tal cual).
 * Deshacer (`lib/patient-import-undo.ts`): loop hasta `done: true`.
 */
import { IMPORT_ERROR_COPY, IMPORT_TABS, IMPORT_CONFLICT_PENDING, type ImportTabKey } from "@/lib/patient-import/copy";
import type { CommitChunkResult, PrepareInsurersResult } from "@/lib/patient-import-commit-types";
import type { ImportBatchSummary } from "@/lib/patient-import-types";
import type { ImportBatchStatus, InsurerDecision } from "@/lib/patient-import/types";
import type { ActionResult } from "@/lib/validation";
import { COMMIT_COPY } from "./commit-copy";

// ── Campos del lote que el DTO todavía no trae (handoff IMP-UI2b → integrador) ─────────────────────────────────────

/**
 * Lo que la página necesita de un lote confirmado/deshecho y que `ImportBatchSummary` (de IMP-UP) no expone hoy.
 * Se leen como OPCIONALES: mientras el integrador no los sume a `getPatientImportBatch` la página funciona igual
 * (sin la fecha de «hasta cuándo», sin el desglose de motivos) y el server sigue siendo la barrera (la ventana de 7
 * días la valida `undoPatientImportChunk`).
 */
export type ImportLifecycleFields = {
  committedAtIso: string | null;
  undoUntilIso: string | null;
  undoneAtIso: string | null;
  purgedAtIso: string | null;
  /** `counts.committed.patientsCreated` (lo escribe el último tramo). */
  patientsCreated: number | null;
  /** `counts.undo` (lo escribe el cierre del deshacer). */
  undoTotals: { archived: number; kept: number; restored: number } | null;
  /** Pacientes que se mantuvieron al deshacer, por motivo (`keptReasons`). */
  keptByReason: { reason: string; patients: number }[];
  /** COMMITTING: unidades frenadas que esperan una decisión y la pestaña donde se ven. */
  needsReview: { units: number; tab: ImportTabKey } | null;
};
export type ImportSummaryView = ImportBatchSummary & Partial<ImportLifecycleFields>;

// ── Parámetros de la URL ────────────────────────────────────────────────────────────────────────────────────────────

const TAB_KEYS = new Set<string>(IMPORT_TABS.map((t) => t.key));

/** `?tab=` y `?page=` de la vista previa; cualquier otra cosa (un link viejo, basura) se ignora. */
export function parsePreviewParams(sp: { tab?: string | string[]; page?: string | string[] }): {
  tab: ImportTabKey | null;
  page: number;
} {
  const tabRaw = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab;
  const pageRaw = Array.isArray(sp.page) ? sp.page[0] : sp.page;
  const tab = tabRaw && TAB_KEYS.has(tabRaw) ? (tabRaw as ImportTabKey) : null;
  const n = pageRaw && /^\d{1,5}$/.test(pageRaw) ? Number(pageRaw) : 1;
  return { tab, page: n >= 1 ? n : 1 };
}

/** URL de la página del lote (con pestaña opcional). Solo el id opaco: sin PHI en la URL. */
export function batchHref(batchId: string, tab?: ImportTabKey | null): string {
  const base = `/pacientes/importar/${encodeURIComponent(batchId)}`;
  return tab ? `${base}?tab=${tab}` : base;
}

/**
 * La pestaña que se abre sin `?tab=`: lo que hay que decidir primero.
 * - COMMITTING: la de los casos frenados (NEEDS_REVIEW). Mientras el DTO no la traiga (handoff), «Errores y
 *   advertencias»: casi todo lo que el tramo frena lleva el aviso «alguien cargó ese DNI» o «el paciente cambió», y las
 *   filas con aviso se listan ahí.
 * - Borrador: «Conflictos» si queda alguno sin decidir; si no, la primera con algo.
 */
export function defaultPreviewTab(s: Pick<ImportSummaryView, "status" | "tabCounts" | "counts" | "needsReview">): ImportTabKey {
  if (s.status === "COMMITTING") {
    if (s.needsReview && s.needsReview.units > 0) return s.needsReview.tab;
    if (s.needsReview === undefined && s.tabCounts.errors > 0) return "errors";
  }
  if (s.counts.undecided > 0 && s.tabCounts.conflicts > 0) return "conflicts";
  return IMPORT_TABS.find((t) => s.tabCounts[t.key] > 0)?.key ?? "new";
}

// ── Qué bloquea «Importar» ──────────────────────────────────────────────────────────────────────────────────────────

export type ConfirmBlocker = { reason: string; tab: ImportTabKey | null } | null;

/**
 * C-IMP4 / §B.6: «Un conflicto sin decidir bloquea confirmar.» El server también lo rechaza (`conflictsPending`); acá
 * se dice ANTES, con el motivo y el atajo a la pestaña, en vez de dejar tocar el botón para leer el error.
 */
export function confirmBlocker(s: Pick<ImportSummaryView, "status" | "needsMapping" | "counts">): ConfirmBlocker {
  if (s.status !== "DRAFT") return null;
  if (s.needsMapping) return { reason: IMPORT_ERROR_COPY.noNameColumn, tab: null };
  if (s.counts.undecided > 0) return { reason: IMPORT_CONFLICT_PENDING(s.counts.undecided), tab: "conflicts" };
  return null;
}

/**
 * Lo que la vista previa promete (UNIDADES): nuevos (incluye unificados), completan vacíos, se reactivan y conflictos
 * decididos. ZB-5: sin los conflictos la barra prometía «5.186 nuevos» y la importación terminaba con 5.556 (los
 * conflictos decididos como «Crear» / «Sin DNI» / «Mantener» también crean). El DTO no trae el conteo por decisión, así
 * que se nombran como «conflictos decididos» y no se suman a «nuevos» (algunos son «No importar»).
 */
export function readySummary(byKind: ImportSummaryView["counts"]["byKind"]): {
  created: number;
  filled: number;
  reactivated: number;
  conflicts: number;
} {
  return { created: byKind.NEW + byKind.MERGED, filled: byKind.FILL, reactivated: byKind.REACTIVATE, conflicts: byKind.CONFLICT };
}

// ── Progreso ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Avance del confirmar en UNIDADES (lo que el tramo devuelve como `pendingUnits`). El total es el del lote
 * (`counts.units`): las de error y las descartadas también pasan por un tramo (quedan SKIPPED), así que el número
 * llega a total. Absoluto, no acumulado: al retomar después de recargar arranca donde quedó.
 */
export function commitProgress(totalUnits: number, last: Pick<CommitChunkResult, "pendingUnits" | "needsReviewUnits"> | null): {
  done: number;
  total: number;
  pct: number | null;
} {
  const total = Math.max(0, totalUnits);
  if (!last) return { done: 0, total, pct: null };
  const done = Math.min(total, Math.max(0, total - last.pendingUnits - last.needsReviewUnits));
  return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 100 };
}

// ── Ventana del deshacer ────────────────────────────────────────────────────────────────────────────────────────────

export type UndoWindow = { kind: "open"; daysLeft: number } | { kind: "expired" } | { kind: "unknown" };

/**
 * C-IMP6: 7 días. Sin `undoUntil` en el DTO todavía (handoff), `unknown`: el botón se muestra y el server decide (su
 * copy «Pasaron los 7 días…» llega como error). Días redondeados hacia arriba: con 30 horas por delante quedan «2 días».
 */
export function undoWindow(undoUntilIso: string | null | undefined, now: Date): UndoWindow {
  if (!undoUntilIso) return { kind: "unknown" };
  const until = new Date(undoUntilIso).getTime();
  if (Number.isNaN(until)) return { kind: "unknown" };
  const ms = until - now.getTime();
  if (ms <= 0) return { kind: "expired" };
  return { kind: "open", daysLeft: Math.ceil(ms / 86_400_000) };
}

// ── Obras sociales ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Valor de un `<option>` ↔ decisión. Los ids son opacos (cuid): no llevan «:». */
export function insurerOptionValue(d: InsurerDecision): string {
  switch (d.action) {
    case "LINK":
      return `link:${d.insurerId}`;
    case "CREATE":
      return `create:${d.payerId}`;
    case "TEXT":
      return "text";
    case "NONE":
      return "none";
  }
}

export function parseInsurerOption(v: string): InsurerDecision | null {
  if (v === "text") return { action: "TEXT" };
  if (v === "none") return { action: "NONE" };
  const [kind, id] = v.split(":", 2);
  if (!id) return null;
  if (kind === "link") return { action: "LINK", insurerId: id };
  if (kind === "create") return { action: "CREATE", payerId: id };
  return null;
}

export function insurerTally(decisions: InsurerDecision[]): { link: number; create: number; text: number; none: number } {
  const t = { link: 0, create: 0, text: 0, none: 0 };
  for (const d of decisions) {
    if (d.action === "LINK") t.link++;
    else if (d.action === "CREATE") t.create++;
    else if (d.action === "TEXT") t.text++;
    else t.none++;
  }
  return t;
}

// ── Loop de confirmar ───────────────────────────────────────────────────────────────────────────────────────────────

export type CommitLoopDeps = {
  batchId: string;
  version: number;
  /** El lote está en borrador: hay que crear las obras sociales antes del primer tramo. */
  fromDraft: boolean;
  prepare: (batchId: string, version: number) => Promise<ActionResult<PrepareInsurersResult>>;
  chunk: (batchId: string, version: number) => Promise<ActionResult<CommitChunkResult>>;
  onChunk?: (r: CommitChunkResult) => void;
  /** El componente se desmontó (se fue de la página): cortar entre tramos; se retoma con «Retomar». */
  cancelled?: () => boolean;
  /** Tope de vueltas (10.000 filas / 250 = 40 tramos; el tope es 10×). */
  maxChunks?: number;
};

export type CommitLoopOutcome =
  | { kind: "committed"; undoUntilIso: string | null; insurersCreated: number }
  | { kind: "review"; needsReviewUnits: number; insurersCreated: number }
  | { kind: "paused"; insurersCreated: number }
  | { kind: "error"; error: string; insurersCreated: number };

const MAX_CHUNKS = 400;
/** Tramos seguidos sin procesar nada y sin bajar `pendingUnits` antes de declarar que no avanza. */
const STALL_LIMIT = 3;

const chunkDid = (c: CommitChunkResult["chunk"]) => c.created + c.filled + c.reactivated + c.same + c.skipped + c.needsReview;

export async function runCommitLoop(d: CommitLoopDeps): Promise<CommitLoopOutcome> {
  let insurersCreated = 0;
  if (d.fromDraft) {
    const p = await d.prepare(d.batchId, d.version);
    if (!p.ok) return { kind: "error", error: p.error, insurersCreated };
    insurersCreated = p.data.created;
  }
  let lastPending = Number.POSITIVE_INFINITY;
  let stalled = 0;
  const max = d.maxChunks ?? MAX_CHUNKS;
  for (let i = 0; i < max; i++) {
    if (d.cancelled?.()) return { kind: "paused", insurersCreated };
    const r = await d.chunk(d.batchId, d.version);
    if (!r.ok) return { kind: "error", error: r.error, insurersCreated };
    const res = r.data;
    d.onChunk?.(res);
    if (res.status === "COMMITTED") return { kind: "committed", undoUntilIso: res.undoUntilIso, insurersCreated };
    if (res.pendingUnits === 0) {
      // `needsReviewUnits === 0` con COMMITTING no debería pasar (el tramo cierra el lote): se trata como frenado
      // para que la página recargue y muestre el estado real en vez de llamar en vacío.
      return { kind: "review", needsReviewUnits: res.needsReviewUnits, insurersCreated };
    }
    stalled = chunkDid(res.chunk) === 0 && res.pendingUnits >= lastPending ? stalled + 1 : 0;
    if (stalled >= STALL_LIMIT) return { kind: "error", error: COMMIT_COPY.stalled, insurersCreated };
    lastPending = res.pendingUnits;
  }
  return { kind: "error", error: COMMIT_COPY.stalled, insurersCreated };
}

// ── Loop de deshacer ────────────────────────────────────────────────────────────────────────────────────────────────

export type UndoChunkData = { done: false; archived: number; kept: number } | { done: true; archived: number; kept: number; restored: number };

export type UndoLoopDeps = {
  batchId: string;
  undo: (batchId: string) => Promise<ActionResult<UndoChunkData>>;
  /** Pacientes revisados hasta ahora en esta corrida (archivados + mantenidos de los tramos). */
  onProgress?: (reviewed: number) => void;
  cancelled?: () => boolean;
  /** 10.000 pacientes / 500 por tramo = 20 tramos + el cierre; el tope es 10×. */
  maxChunks?: number;
};

export type UndoLoopOutcome =
  | { kind: "done"; archived: number; kept: number; restored: number }
  | { kind: "paused" }
  | { kind: "error"; error: string };

export async function runUndoLoop(d: UndoLoopDeps): Promise<UndoLoopOutcome> {
  let reviewed = 0;
  let idle = 0;
  const max = d.maxChunks ?? 220;
  for (let i = 0; i < max; i++) {
    if (d.cancelled?.()) return { kind: "paused" };
    const r = await d.undo(d.batchId);
    if (!r.ok) return { kind: "error", error: r.error };
    if (r.data.done) return { kind: "done", archived: r.data.archived, kept: r.data.kept, restored: r.data.restored };
    const n = r.data.archived + r.data.kept;
    reviewed += n;
    d.onProgress?.(reviewed);
    // El tramo que no revisa a nadie es el que deja todo listo para el cierre (la próxima llamada devuelve `done`);
    // varios seguidos = no avanza.
    idle = n === 0 ? idle + 1 : 0;
    if (idle >= STALL_LIMIT) return { kind: "error", error: COMMIT_COPY.stalled };
  }
  return { kind: "error", error: COMMIT_COPY.stalled };
}

// ── Estado → qué panel ──────────────────────────────────────────────────────────────────────────────────────────────

/** Estados en los que la vista previa (de IMP-UI2a) se muestra: hasta que se descarta, siempre hay filas que ver. */
export function showsPreview(status: ImportBatchStatus): boolean {
  return status !== "DISCARDED";
}

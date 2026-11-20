/**
 * BC1 · IMP-UI2b · la página de un lote de «Importar pacientes» (`/pacientes/importar/<id>`): confirmar por tramos,
 * deshacer, y los paneles por estado.
 *
 * Qué se prueba y cómo:
 * - Los dos loops (`runCommitLoop`, `runUndoLoop`) son el símbolo real: se les inyectan dobles del SERVER (las actions,
 *   que no son lo que está bajo test) que devuelven la forma literal de `CommitChunkResult` / del deshacer. Se afirma
 *   lo observable: cuántas veces se llamó a cada action, con qué versión, y qué resultado sale.
 * - Las reglas de la página (qué bloquea «Importar», qué pestaña abre, el progreso, la ventana de 7 días) son puras.
 * - Render (`renderToStaticMarkup`, como `tests/unit/render/*`): los componentes reales con las actions mockeadas
 *   (el módulo "use server" arrastra Prisma) y `next/navigation` de mentira.
 * - Ratchets de CF5 sobre los archivos de esta sesión: confirmar antes del primer await y ningún botón principal sin
 *   `busy`.
 * Solo datos sintéticos (nombres de obra social y de profesional inventados; ningún paciente).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/patient-import", () => ({
  setImportAssignment: vi.fn(),
  setImportInsurerMap: vi.fn(),
  discardPatientImport: vi.fn(),
  setImportDecisions: vi.fn(),
}));
vi.mock("@/lib/patient-import-commit", () => ({ prepareImportInsurers: vi.fn(), commitPatientImportChunk: vi.fn() }));
vi.mock("@/lib/patient-import-undo", () => ({ undoPatientImportChunk: vi.fn() }));

import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ImportCommitProvider } from "@/components/patients/import/commit/commit-provider";
import { ConfirmBar } from "@/components/patients/import/commit/confirm-bar";
import { AssignmentStep } from "@/components/patients/import/commit/assignment-step";
import { InsurerStep } from "@/components/patients/import/commit/insurer-step";
import { CommittedPanels, UndonePanel, UndoingPanel } from "@/components/patients/import/commit/batch-panels";
import {
  batchHref,
  commitProgress,
  confirmBlocker,
  defaultPreviewTab,
  insurerOptionValue,
  parseInsurerOption,
  parsePreviewParams,
  readySummary,
  runCommitLoop,
  runUndoLoop,
  undoWindow,
  type ImportSummaryView,
  type UndoChunkData,
} from "@/components/patients/import/commit/commit-logic";
import { COMMIT_COPY } from "@/components/patients/import/commit/commit-copy";
import type { CommitChunkResult } from "@/lib/patient-import-commit-types";
import type { ImportCoverageGroupView } from "@/lib/patient-import-types";
import { IMPORT_CONFLICT_PENDING, IMPORT_ERROR_COPY, IMPORT_INSURER_COPY, IMPORT_UNDO_COPY } from "@/lib/patient-import/copy";
import type { ActionResult } from "@/lib/validation";
import { loadScanFiles, saveOffenders, formatOffenders } from "@/tests/helpers/save-scan";
import { confirmBeforeAwaitOffenders, formatConfirmOffenders } from "@/tests/helpers/confirm-before-await-scan";

// ── Dobles del server ───────────────────────────────────────────────────────────────────────────────────────────────

const ZERO = { created: 0, filled: 0, reactivated: 0, same: 0, skipped: 0, needsReview: 0 };
const chunkResult = (o: Partial<CommitChunkResult> & { did?: number }): CommitChunkResult => ({
  status: "COMMITTING",
  chunk: { ...ZERO, created: o.did ?? 0 },
  pendingUnits: 0,
  needsReviewUnits: 0,
  undoUntilIso: null,
  ms: 10,
  ...o,
});

function scripted<T>(results: ActionResult<T>[]) {
  const calls: unknown[][] = [];
  const fn = async (...args: unknown[]) => {
    calls.push(args);
    const r = results[Math.min(calls.length - 1, results.length - 1)];
    return r;
  };
  return { fn, calls };
}

function summary(over: Partial<ImportSummaryView> = {}): ImportSummaryView {
  return {
    id: "cbatch000000000000000001",
    status: "DRAFT",
    source: "drapp",
    fileKind: "csv",
    fileName: "export.csv",
    rowCount: 6231,
    version: 3,
    needsMapping: false,
    mapping: { header: [], fields: [] },
    mappingErrors: [],
    counts: {
      rows: 6231,
      units: 5486,
      byKind: { NEW: 4000, MERGED: 500, FILL: 300, SAME: 40, REACTIVATE: 6, CONFLICT: 600, ERROR: 40 },
      withWarnings: 120,
      noDni: 900,
      undecided: 0,
    },
    tabCounts: { new: 4000, merged: 500, fill: 340, imported: 0, reactivate: 6, conflicts: 600, errors: 160 },
    coverageGroups: [],
    assignPractitionerId: null,
    practitioners: [
      { id: "cprac1", name: "Lic. Prueba Uno" },
      { id: "cprac2", name: "Lic. Prueba Dos" },
    ],
    insurers: [{ id: "cins1", name: "Obra Social Demo", active: true }],
    createdAtIso: "2026-11-13T13:00:00.000Z",
    purgeAfterIso: "2026-11-15T13:00:00.000Z",
    ...over,
  };
}

const wrap = (node: ReactNode, version = 3) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <ImportCommitProvider batchId="cbatch000000000000000001" version={version}>
          {node}
        </ImportCommitProvider>
      </ConfirmProvider>
    </ToastProvider>,
  );

// ── Loop de confirmar ───────────────────────────────────────────────────────────────────────────────────────────────

describe("[IMP-U2b-1] confirmar por tramos (runCommitLoop, contrato «IMP-COMMIT (W2) → IMP-UI2»)", () => {
  it("desde borrador: obras sociales UNA vez, después tramos con la MISMA versión hasta COMMITTED", async () => {
    const prepare = scripted([{ ok: true, data: { created: 2, linked: 5 } }]);
    const chunk = scripted<CommitChunkResult>([
      { ok: true, data: chunkResult({ did: 250, pendingUnits: 500 }) },
      { ok: true, data: chunkResult({ did: 250, pendingUnits: 250 }) },
      { ok: true, data: chunkResult({ status: "COMMITTED", did: 250, undoUntilIso: "2026-11-20T13:00:00.000Z" }) },
    ]);
    const seen: number[] = [];
    const out = await runCommitLoop({
      batchId: "b1",
      version: 7,
      fromDraft: true,
      prepare: prepare.fn as never,
      chunk: chunk.fn as never,
      onChunk: (r) => seen.push(r.pendingUnits),
    });
    expect(out).toEqual({ kind: "committed", undoUntilIso: "2026-11-20T13:00:00.000Z", insurersCreated: 2 });
    expect(prepare.calls).toEqual([["b1", 7]]);
    expect(chunk.calls).toEqual([["b1", 7], ["b1", 7], ["b1", 7]]);
    expect(seen).toEqual([500, 250, 0]);
  });

  it("al retomar (COMMITTING) NO vuelve a preparar obras sociales", async () => {
    const prepare = scripted([{ ok: true, data: { created: 0, linked: 0 } }]);
    const chunk = scripted<CommitChunkResult>([{ ok: true, data: chunkResult({ status: "COMMITTED", did: 3 }) }]);
    const out = await runCommitLoop({ batchId: "b1", version: 9, fromDraft: false, prepare: prepare.fn as never, chunk: chunk.fn as never });
    expect(out.kind).toBe("committed");
    expect(prepare.calls).toHaveLength(0);
  });

  it("frena en NEEDS_REVIEW (pendientes 0, frenados > 0) sin volver a llamar", async () => {
    const chunk = scripted<CommitChunkResult>([
      { ok: true, data: chunkResult({ did: 250, pendingUnits: 10 }) },
      { ok: true, data: chunkResult({ did: 8, pendingUnits: 0, needsReviewUnits: 2 }) },
      { ok: true, data: chunkResult({ status: "COMMITTED" }) },
    ]);
    const out = await runCommitLoop({ batchId: "b1", version: 1, fromDraft: false, prepare: vi.fn() as never, chunk: chunk.fn as never });
    expect(out).toEqual({ kind: "review", needsReviewUnits: 2, insurersCreated: 0 });
    expect(chunk.calls).toHaveLength(2);
  });

  it("un error del server vuelve tal cual (su copy) y corta el loop", async () => {
    const prepare = scripted([{ ok: false, error: IMPORT_ERROR_COPY.stale }]);
    const chunk = scripted<CommitChunkResult>([{ ok: true, data: chunkResult({}) }]);
    expect(
      await runCommitLoop({ batchId: "b1", version: 1, fromDraft: true, prepare: prepare.fn as never, chunk: chunk.fn as never }),
    ).toEqual({ kind: "error", error: IMPORT_ERROR_COPY.stale, insurersCreated: 0 });
    expect(chunk.calls).toHaveLength(0);

    const chunk2 = scripted<CommitChunkResult>([
      { ok: true, data: chunkResult({ did: 250, pendingUnits: 100 }) },
      { ok: false, error: IMPORT_ERROR_COPY.practitionerUnavailable },
    ]);
    const out = await runCommitLoop({ batchId: "b1", version: 1, fromDraft: false, prepare: vi.fn() as never, chunk: chunk2.fn as never });
    expect(out).toEqual({ kind: "error", error: IMPORT_ERROR_COPY.practitionerUnavailable, insurersCreated: 0 });
  });

  it("un tramo que no avanza (nada procesado, pendientes igual) corta a la 3.ª vez en vez de girar para siempre", async () => {
    const chunk = scripted<CommitChunkResult>([
      { ok: true, data: chunkResult({ did: 10, pendingUnits: 40 }) },
      { ok: true, data: chunkResult({ did: 0, pendingUnits: 40 }) },
    ]);
    const out = await runCommitLoop({ batchId: "b1", version: 1, fromDraft: false, prepare: vi.fn() as never, chunk: chunk.fn as never });
    expect(out).toEqual({ kind: "error", error: COMMIT_COPY.stalled, insurersCreated: 0 });
    expect(chunk.calls).toHaveLength(4);
  });

  it("si el usuario se fue de la página, corta entre tramos (se retoma con «Retomar»)", async () => {
    let left = false;
    const chunk = scripted<CommitChunkResult>([{ ok: true, data: chunkResult({ did: 250, pendingUnits: 1000 }) }]);
    const out = await runCommitLoop({
      batchId: "b1",
      version: 1,
      fromDraft: false,
      prepare: vi.fn() as never,
      chunk: chunk.fn as never,
      onChunk: () => {
        left = true;
      },
      cancelled: () => left,
    });
    expect(out).toEqual({ kind: "paused", insurersCreated: 0 });
    expect(chunk.calls).toHaveLength(1);
  });
});

// ── Loop de deshacer ────────────────────────────────────────────────────────────────────────────────────────────────

describe("[IMP-U2b-2] deshacer por tramos (runUndoLoop)", () => {
  it("llama hasta `done: true`, cuenta los revisados y devuelve los totales del lote", async () => {
    const undo = scripted<UndoChunkData>([
      { ok: true, data: { done: false, archived: 480, kept: 20 } },
      { ok: true, data: { done: false, archived: 90, kept: 3 } },
      { ok: true, data: { done: false, archived: 0, kept: 0 } },
      { ok: true, data: { done: true, archived: 570, kept: 23, restored: 0 } },
    ]);
    const progress: number[] = [];
    const out = await runUndoLoop({ batchId: "b1", undo: undo.fn as never, onProgress: (n) => progress.push(n) });
    expect(out).toEqual({ kind: "done", archived: 570, kept: 23, restored: 0 });
    expect(undo.calls).toEqual([["b1"], ["b1"], ["b1"], ["b1"]]);
    expect(progress).toEqual([500, 593, 593]);
  });

  it("el copy de la ventana vencida llega tal cual", async () => {
    const undo = scripted<UndoChunkData>([{ ok: false, error: IMPORT_UNDO_COPY.windowExpired }]);
    expect(await runUndoLoop({ batchId: "b1", undo: undo.fn as never })).toEqual({ kind: "error", error: IMPORT_UNDO_COPY.windowExpired });
  });

  it("tramos vacíos seguidos = no avanza (corta)", async () => {
    const undo = scripted<UndoChunkData>([{ ok: true, data: { done: false, archived: 0, kept: 0 } }]);
    expect(await runUndoLoop({ batchId: "b1", undo: undo.fn as never })).toEqual({ kind: "error", error: COMMIT_COPY.stalled });
    expect(undo.calls).toHaveLength(3);
  });
});

// ── Reglas de la página ─────────────────────────────────────────────────────────────────────────────────────────────

describe("[IMP-U2b-3] qué bloquea «Importar», qué pestaña abre, progreso y ventana", () => {
  it("C-IMP4: un conflicto sin decidir bloquea, con el motivo y el atajo; el mapeo incompleto también", () => {
    expect(confirmBlocker(summary())).toBeNull();
    expect(confirmBlocker(summary({ counts: { ...summary().counts, undecided: 3 } }))).toEqual({
      reason: IMPORT_CONFLICT_PENDING(3),
      tab: "conflicts",
    });
    expect(confirmBlocker(summary({ needsMapping: true }))).toEqual({ reason: IMPORT_ERROR_COPY.noNameColumn, tab: null });
    // A mitad no hay bloqueo de la barra: «Retomar» siempre se puede (el server frena lo que corresponda).
    expect(confirmBlocker(summary({ status: "COMMITTING", counts: { ...summary().counts, undecided: 3 } }))).toBeNull();
  });

  it("pestaña por defecto: conflictos sin decidir → «Conflictos»; frenados → su pestaña; si no, la primera con algo", () => {
    expect(defaultPreviewTab(summary({ counts: { ...summary().counts, undecided: 2 } }))).toBe("conflicts");
    expect(defaultPreviewTab(summary())).toBe("new");
    expect(defaultPreviewTab(summary({ tabCounts: { new: 0, merged: 0, fill: 3, imported: 0, reactivate: 0, conflicts: 0, errors: 0 } }))).toBe("fill");
    expect(defaultPreviewTab(summary({ status: "COMMITTING", needsReview: { units: 2, tab: "fill" } }))).toBe("fill");
    // Sin el campo en el DTO (handoff pendiente): «Errores y advertencias», donde se listan los avisos de NEEDS_REVIEW.
    expect(defaultPreviewTab(summary({ status: "COMMITTING" }))).toBe("errors");
  });

  it("parámetros de la URL: solo pestañas conocidas y páginas enteras ≥ 1; la URL lleva solo el id del lote", () => {
    expect(parsePreviewParams({ tab: "conflicts", page: "3" })).toEqual({ tab: "conflicts", page: 3 });
    expect(parsePreviewParams({ tab: "<script>", page: "-1" })).toEqual({ tab: null, page: 1 });
    expect(parsePreviewParams({ tab: ["fill", "new"], page: "0" })).toEqual({ tab: "fill", page: 1 });
    expect(batchHref("cbatch1", "errors")).toBe("/pacientes/importar/cbatch1?tab=errors");
  });

  it("progreso en unidades, absoluto (al retomar arranca donde quedó)", () => {
    expect(commitProgress(1000, null)).toEqual({ done: 0, total: 1000, pct: null });
    expect(commitProgress(1000, { pendingUnits: 750, needsReviewUnits: 0 })).toEqual({ done: 250, total: 1000, pct: 25 });
    expect(commitProgress(1000, { pendingUnits: 0, needsReviewUnits: 4 })).toEqual({ done: 996, total: 1000, pct: 100 });
    expect(readySummary(summary().counts.byKind)).toEqual({ created: 4500, filled: 300, reactivated: 6, conflicts: 600 });
  });

  it("ventana del deshacer (C-IMP6, 7 días)", () => {
    const now = new Date("2026-11-13T12:00:00.000Z");
    expect(undoWindow("2026-11-20T12:00:00.000Z", now)).toEqual({ kind: "open", daysLeft: 7 });
    expect(undoWindow("2026-11-14T18:00:00.000Z", now)).toEqual({ kind: "open", daysLeft: 2 });
    expect(undoWindow("2026-11-13T11:59:59.000Z", now)).toEqual({ kind: "expired" });
    expect(undoWindow(undefined, now)).toEqual({ kind: "unknown" });
  });

  it("opciones de obra social: ida y vuelta exacta", () => {
    for (const d of [
      { action: "LINK", insurerId: "cins1" },
      { action: "CREATE", payerId: "cpay1" },
      { action: "TEXT" },
      { action: "NONE" },
    ] as const) {
      expect(parseInsurerOption(insurerOptionValue(d))).toEqual(d);
    }
    expect(parseInsurerOption("link:")).toBeNull();
    expect(parseInsurerOption("otra:x")).toBeNull();
  });
});

// ── Render ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[IMP-U2b-4] barra de «Importar»", () => {
  it("bloqueada: dice el motivo, linkea a «Conflictos» y el botón no se puede tocar", () => {
    const html = wrap(
      <ConfirmBar
        status="DRAFT"
        blocker={{ reason: IMPORT_CONFLICT_PENDING(2), tab: "conflicts" }}
        totalUnits={10}
        ready={{ created: 8, filled: 1, reactivated: 0, conflicts: 0 }}
        needsReviewUnits={null}
      />,
    );
    expect(html).toContain("Faltan decidir 2 conflictos.");
    expect(html).toContain('href="/pacientes/importar/cbatch000000000000000001?tab=conflicts"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Importar pacientes<\/button>/);
    expect(html).toContain('data-state="blocked"');
  });

  it("lista: resumen con separador de miles y la ventana de 7 días", () => {
    const html = wrap(
      <ConfirmBar status="DRAFT" blocker={null} totalUnits={5486} ready={{ created: 4500, filled: 300, reactivated: 1, conflicts: 0 }} needsReviewUnits={null} />,
    );
    expect(html).toContain("4.500 nuevos · 300 completan vacíos · 1 se reactiva");
    expect(html).toContain("Podés deshacerla durante 7 días.");
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });

  it("a mitad: «Retomar importación»; con frenados, lo dice", () => {
    const resume = wrap(<ConfirmBar status="COMMITTING" blocker={null} totalUnits={10} ready={{ created: 1, filled: 0, reactivated: 0, conflicts: 0 }} needsReviewUnits={null} />);
    expect(resume).toContain("Retomar importación");
    expect(resume).toContain(COMMIT_COPY.resumeBody);
    const review = wrap(<ConfirmBar status="COMMITTING" blocker={null} totalUnits={10} ready={{ created: 1, filled: 0, reactivated: 0, conflicts: 0 }} needsReviewUnits={3} />);
    expect(review).toContain(COMMIT_COPY.needsReviewTitle);
    expect(review).toContain("3 pacientes cambiaron mientras importabas");
  });
});

describe("[IMP-U2b-5] asignación y obras sociales", () => {
  it("C-IMP7: «Consultorio común» marcado cuando no hay profesional, con la explicación del primer turno", () => {
    const html = wrap(<AssignmentStep version={3} assignPractitionerId={null} practitioners={summary().practitioners} />);
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(2);
    expect(radios[0]).toContain("checked");
    expect(radios[1]).not.toContain("checked");
    expect(html).toContain("Consultorio común");
    expect(html).toContain("primer turno");
    expect(html).toContain("A los pacientes que ya estaban no les cambiamos la asignación.");
  });

  it("con un profesional elegido: su radio marcado y su nombre en el select", () => {
    const html = wrap(<AssignmentStep version={3} assignPractitionerId="cprac2" practitioners={summary().practitioners} />);
    expect(html).toContain("Los pacientes nuevos quedan asignados a Lic. Prueba Dos.");
    expect(html).toMatch(/<option value="cprac2" selected="">Lic\. Prueba Dos<\/option>/);
  });

  it("§B.4: por grupo, Vincular / Crear vinculada (con aviso de copago $ 0) / Dejar como texto / Particular", () => {
    const groups: ImportCoverageGroupView[] = [
      {
        key: "osde",
        label: "OSDE",
        spellings: [
          { name: "OSDE", count: 30 },
          { name: "O.S.D.E.", count: 4 },
        ],
        count: 34,
        suggestion: { action: "CREATE", payerId: "cpay1" },
        targetName: "OSDE",
        decision: { action: "CREATE", payerId: "cpay1" },
      },
      {
        key: "obra social demo",
        label: "Obra Social Demo",
        spellings: [{ name: "Obra Social Demo", count: 3 }],
        count: 3,
        suggestion: { action: "LINK", insurerId: "cins1" },
        targetName: "Obra Social Demo",
        decision: { action: "TEXT" },
      },
    ];
    const html = wrap(<InsurerStep version={3} groups={groups} insurers={summary().insurers} />);
    expect(html).toContain(IMPORT_INSURER_COPY.createLinked("OSDE"));
    expect(html).toMatch(/<option value="create:cpay1" selected="">/);
    expect(html).toContain("copago $ 0");
    expect(html).toContain("También escrita: «O.S.D.E.»");
    expect(html).toMatch(/<option value="text" selected="">Dejar como texto<\/option>/);
    expect(html).toContain(IMPORT_INSURER_COPY.keepTextHint);
    expect(html).toContain("Vincular: Obra Social Demo");
    expect(html).toContain(IMPORT_INSURER_COPY.particular);
    // Sin sugerencia CREATE no se ofrece «Crear» (no hay a qué vincularla).
    expect(html.match(/value="create:/g)).toHaveLength(1);
    expect(html).toContain("2 obras sociales en el archivo · 1 para crear · 1 como texto");
  });

  it("muchas obras sociales: se ven las primeras 6 y «Ver N más»", () => {
    const groups: ImportCoverageGroupView[] = Array.from({ length: 9 }, (_, i) => ({
      key: `os ${i}`,
      label: `OS ${i}`,
      spellings: [{ name: `OS ${i}`, count: 1 }],
      count: 1,
      suggestion: { action: "TEXT" },
      targetName: null,
      decision: { action: "TEXT" },
    }));
    const html = wrap(<InsurerStep version={3} groups={groups} insurers={[]} />);
    expect(html.match(/<li/g)).toHaveLength(6);
    expect(html).toContain("Ver 3 obras sociales más");
  });
});

describe("[IMP-U2b-6] paneles por estado", () => {
  it("confirmada: reporte con el botón de descarga, atajos con los filtros de Pacientes y deshacer con la ventana", () => {
    const s = summary({
      status: "COMMITTED",
      counts: { ...summary().counts, byStatus: { APPLIED: 6000, SKIPPED: 40 } },
      committedAtIso: "2026-11-13T13:30:00.000Z",
      undoUntilIso: "2026-11-20T13:30:00.000Z",
      patientsCreated: 4480,
    });
    const html = wrap(<CommittedPanels summary={s} now={new Date("2026-11-13T14:00:00.000Z")} />);
    // [GA-LOAD-PAC2-2] era `<a download>` (el clic no mostraba nada hasta que llegaba el CSV); ahora `DownloadButton`:
    // un `<button>` que baja con fetch + blob y dice «Preparando…» mientras tanto.
    expect(html).toMatch(/<button class="k-btn k-btn-ghost [^"]*" type="button">.*Descargar reporte<\/button>/);
    expect(html).not.toMatch(/<a [^>]*download/);
    expect(html).toContain('href="/pacientes?origen=importados"');
    expect(html).toContain('href="/pacientes?dni=falta"');
    expect(html).toContain('href="/pacientes?asignado=comun"');
    expect(html).toContain("4.480");
    expect(html).toContain("Podés deshacerla durante 7 días más.");
    expect(html).toContain("Deshacer importación");
    // Hora AR (13:30 UTC = 10:30 AR), nunca la del host.
    expect(html).toContain("10:30");
  });

  it("confirmada con la ventana vencida: sin botón; con un profesional: sin atajo de «Consultorio común»", () => {
    const s = summary({ status: "COMMITTED", assignPractitionerId: "cprac1", undoUntilIso: "2026-11-01T00:00:00.000Z" });
    const html = wrap(<CommittedPanels summary={s} now={new Date("2026-11-13T14:00:00.000Z")} />);
    expect(html).toContain(IMPORT_UNDO_COPY.windowExpired);
    expect(html).not.toContain("Deshacer importación");
    expect(html).not.toContain("asignado=comun");
    expect(html).toContain("Los pacientes nuevos quedan asignados a Lic. Prueba Uno.");
  });

  it("deshecha: totales, quiénes se mantuvieron con el motivo y lo que no se revierte", () => {
    const s = summary({
      status: "UNDONE",
      undoTotals: { archived: 570, kept: 23, restored: 0 },
      keptByReason: [
        { reason: "booking", patients: 20 },
        { reason: "edited", patients: 3 },
      ],
    });
    const html = wrap(<UndonePanel summary={s} />);
    expect(html).toContain("570");
    expect(html).toContain("Tiene turnos: 20 pacientes");
    expect(html).toContain("Se modificó después de importarlo: 3 pacientes");
    expect(html).toContain(IMPORT_UNDO_COPY.fillsNotReverted);
    expect(html).toContain('href="/pacientes?filter=archived&amp;origen=importados"');
  });

  it("deshaciendo a mitad: «Retomar el deshacer»", () => {
    const html = wrap(<UndoingPanel />);
    expect(html).toContain(COMMIT_COPY.undoResumeCta);
    expect(html).toContain(COMMIT_COPY.undoResumeBody);
  });

  it("[ZB-20] títulos: el panel no repite el h1 ni es el texto del botón; el detalle por fila va adentro del panel", () => {
    const committed = wrap(
      <CommittedPanels
        summary={summary({ status: "COMMITTED", undoUntilIso: "2026-11-20T13:30:00.000Z" })}
        now={new Date("2026-11-13T14:00:00.000Z")}
        detailHref="/pacientes/importar/cbatch000000000000000001?tab=new"
      />,
    );
    expect(committed).toContain(`>${COMMIT_COPY.committedPanelTitle}</h2>`);
    expect(committed).not.toContain(`>${COMMIT_COPY.committedToast}</h2>`);
    expect(committed).toContain(`>${COMMIT_COPY.seeDetail}</a>`);
    const undoing = wrap(<UndoingPanel />);
    expect(undoing).toContain(`>${COMMIT_COPY.undoResumeTitle}</h2>`);
    expect(undoing).not.toContain(`>${COMMIT_COPY.undoResumeCta}</h2>`);
  });
});

describe("[ZA-1b] deshacer con OTRA importación abierta en el consultorio", () => {
  const s = () => summary({ status: "COMMITTED", undoUntilIso: "2026-11-20T13:30:00.000Z" });
  const now = new Date("2026-11-13T14:00:00.000Z");

  it("sin otro lote abierto: el botón de deshacer, sin aviso", () => {
    const html = wrap(<CommittedPanels summary={s()} now={now} otherOpenBatchId={null} />);
    expect(html).toContain("Deshacer importación");
    expect(html).not.toContain(COMMIT_COPY.undoOtherOpen);
  });

  it("con otro lote abierto: el motivo y el atajo a ese lote en vez del botón (el server lo rechazaría)", () => {
    const html = wrap(<CommittedPanels summary={s()} now={now} otherOpenBatchId="cbatchOTRO00000000000002" />);
    expect(html).toContain(COMMIT_COPY.undoOtherOpen);
    expect(html).toContain('href="/pacientes/importar/cbatchOTRO00000000000002"');
    expect(html).toContain(COMMIT_COPY.undoOtherOpenCta);
    expect(html).not.toContain("Deshacer importación");
  });

  it("la página lee el lote abierto solo para una confirmada y compara contra su propio id", () => {
    const src = readFileSync("app/(app)/pacientes/importar/[batchId]/page.tsx", "utf8");
    expect(src).toMatch(/status === "COMMITTED" \? await getOpenPatientImport\(\) : null/);
    expect(src).toMatch(/openRes\.data\.batchId !== summary\.id/);
  });
});

describe("[ZB-5] lo que promete la barra cierra con lo que se importa", () => {
  it("la línea suma los conflictos decididos y el progreso va en porcentaje", () => {
    const r = readySummary(summary().counts.byKind);
    expect(COMMIT_COPY.readyLine(r.created, r.filled, r.reactivated, r.conflicts)).toBe(
      "4.500 nuevos · 300 completan vacíos · 6 se reactivan · 600 conflictos decididos",
    );
    expect(COMMIT_COPY.commitProgress(1250, 5000)).toBe("Importando… 25 %");
    expect(COMMIT_COPY.commitProgress(0, 0)).toBe("Importando… 100 %");
  });
});

describe("[IMP-U2b-7] ratchets de CF5 en los archivos de la sesión", () => {
  const FILES = [
    "app/(app)/pacientes/importar/[batchId]/page.tsx",
    "components/patients/import/commit/commit-provider.tsx",
    "components/patients/import/commit/assignment-step.tsx",
    "components/patients/import/commit/insurer-step.tsx",
    "components/patients/import/commit/confirm-bar.tsx",
    "components/patients/import/commit/undo-control.tsx",
    "components/patients/import/commit/discard-button.tsx",
    "components/patients/import/commit/batch-panels.tsx",
  ];
  it("ningún diálogo antes del primer await de una transition (confirmar ANTES de save.run)", () => {
    expect(formatConfirmOffenders(confirmBeforeAwaitOffenders(FILES))).toBe("");
  });
  it("el ratchet ve el cuelgue si alguien mete el diálogo del deshacer adentro de save.run (mutación en memoria)", () => {
    const rel = "components/patients/import/commit/undo-control.tsx";
    const text = readFileSync(rel, "utf8");
    const from = "    await save.run<UndoLoopOutcome>(\n      async () => {\n";
    expect(text.split(from).length - 1).toBe(1);
    const mutated = text.replace(from, `${from}        await confirm({ title: "x" });\n`);
    expect(confirmBeforeAwaitOffenders([rel], { [rel]: mutated })).toHaveLength(1);
  });
  it("ninguna transition sin try y ningún botón principal sin busy", () => {
    const off = saveOffenders(loadScanFiles(FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

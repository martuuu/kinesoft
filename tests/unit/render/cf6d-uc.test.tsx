/**
 * CF6d · QF-UC (W3) · la barra de «Importar» y «Aplicar a todas» en el paso de obras sociales de
 * `/pacientes/importar/<id>` (contratos C-QF-IMP8 y C-QF-IMP10 del §37.9 del plan, literal).
 *
 * Qué se prueba y cómo (mismo molde que `tests/unit/imp-ui2b-commit.test.tsx`):
 * - `readyBarCounts`, `bulkInsurerMaps` y `runBulkInsurerApply` son el símbolo real (puros, en `commit-logic.ts`); al
 *   loop se le inyecta un doble del SERVER (`setImportInsurerMap`, que no es lo que está bajo test) y se afirma lo
 *   observable: cuántos llamados, con qué mapa y con qué versión.
 * - Render (`renderToStaticMarkup`, entorno node sin jsdom): la barra y el paso reales con las actions mockeadas (el
 *   módulo "use server" arrastra Prisma). No hay clics en esta capa: el orden «confirmar → un llamado por tramo» lo fija
 *   el loop puro + el scanner de CF5 (`confirmBeforeAwaitOffenders`) sobre `insurer-step.tsx`; el clic de verdad lo hace
 *   la E2E de W4 (QF-E2E-A, `[CF6D-E2E*]`).
 * Solo datos sintéticos (nombres de obra social inventados; ningún paciente).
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
import { InsurerStep } from "@/components/patients/import/commit/insurer-step";
import {
  IMPORT_INSURER_MAP_MAX,
  bulkInsurerMaps,
  readyBarCounts,
  runBulkInsurerApply,
  staleSuggestionCount,
  type ImportSummaryView,
} from "@/components/patients/import/commit/commit-logic";
import { COMMIT_COPY } from "@/components/patients/import/commit/commit-copy";
import type { ImportCoverageGroupView } from "@/lib/patient-import-types";
import type { ImportReadyCounts } from "@/lib/patient-import/ready-counts";
import type { InsurerDecision, InsurerMap } from "@/lib/patient-import/types";
import { IMPORT_INSURER_COPY } from "@/lib/patient-import/copy";
import type { ActionResult } from "@/lib/validation";
import { confirmBeforeAwaitOffenders, formatConfirmOffenders } from "@/tests/helpers/confirm-before-await-scan";
import { loadScanFiles, saveOffenders, formatOffenders } from "@/tests/helpers/save-scan";

const BATCH = "cbatch000000000000000001";

const READY = (o: Partial<ImportReadyCounts> = {}): ImportReadyCounts => ({
  created: 0,
  filled: 0,
  same: 0,
  reactivated: 0,
  conflicts: 0,
  notImported: 0,
  prevImportedSkipped: 0,
  ...o,
});

function summary(over: Partial<ImportSummaryView> = {}): ImportSummaryView {
  return {
    id: BATCH,
    status: "DRAFT",
    source: "drapp",
    fileKind: "csv",
    fileName: "export.csv",
    rowCount: 12,
    version: 3,
    needsMapping: false,
    mapping: { header: [], fields: [] },
    mappingErrors: [],
    counts: {
      rows: 12,
      units: 10,
      // La CLASIFICACIÓN de la subida: 5 NEW. Tres de ellos se marcaron «No importar» (eso no lo sabe `byKind`).
      byKind: { NEW: 5, MERGED: 0, FILL: 2, SAME: 1, REACTIVATE: 0, CONFLICT: 0, ERROR: 2 },
      withWarnings: 0,
      noDni: 0,
      undecided: 0,
    },
    tabCounts: { new: 5, merged: 0, fill: 1, imported: 2, reactivate: 0, conflicts: 0, errors: 2 },
    coverageGroups: [],
    assignPractitionerId: null,
    practitioners: [],
    insurers: [{ id: "cins1", name: "Obra Social Demo", active: true }],
    createdAtIso: "2026-11-18T13:00:00.000Z",
    purgeAfterIso: "2026-11-20T13:00:00.000Z",
    ...over,
  };
}

const wrap = (node: ReactNode, version = 3) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <ImportCommitProvider batchId={BATCH} version={version}>
          {node}
        </ImportCommitProvider>
      </ConfirmProvider>
    </ToastProvider>,
  );

const group = (key: string, suggestion: InsurerDecision, decision: InsurerDecision = suggestion, label = key): ImportCoverageGroupView => ({
  key,
  label,
  spellings: [{ name: label, count: 1 }],
  count: 1,
  suggestion,
  targetName: suggestion.action === "LINK" || suggestion.action === "CREATE" ? label : null,
  decision,
});

// ── [CF6D-UC1] barra de confirmar (C-QF-IMP8) ───────────────────────────────────────────────────────────────────────

describe("[CF6D-UC1] la barra de «Importar» cuenta con `summary.ready`: «No importar» y «Ya importados» no son nuevos", () => {
  it("con `summary.ready` (server, DRAFT) la barra usa SUS conteos, no la clasificación (`byKind` diría 5 nuevos)", () => {
    const ready = READY({ created: 2, filled: 2, notImported: 3, prevImportedSkipped: 2 });
    expect(readyBarCounts(summary({ ready }))).toEqual(ready);
  });

  it("render: «2 nuevos», y los 3 «No importar» + 2 «Ya importados» descartados salen como «5 no se importan»", () => {
    const html = wrap(
      <ConfirmBar
        status="DRAFT"
        blocker={null}
        totalUnits={10}
        ready={readyBarCounts(summary({ ready: READY({ created: 2, filled: 2, notImported: 3, prevImportedSkipped: 2 }) }))}
        needsReviewUnits={null}
      />,
    );
    expect(html).toContain("2 nuevos · 2 completan vacíos · 5 no se importan");
    expect(html).not.toContain("5 nuevos");
  });

  it("singular y nada para importar: «1 no se importa»; sin nada vivo lo dice («No hay pacientes para importar»)", () => {
    expect(COMMIT_COPY.readyLine(1, 0, 0, 0, 1)).toBe("1 nuevo · 1 no se importa");
    expect(COMMIT_COPY.readyLine(0, 0, 0, 0, 4)).toBe("No hay pacientes para importar: 4 no se importan.");
    expect(COMMIT_COPY.readyLine(0, 0, 0, 0, 0)).toBe("No hay pacientes para importar.");
    // Los «sin cambios» (SAME) no se nombran, igual que en el resultado («Qué se importó» no tiene esa cifra).
    const html = wrap(
      <ConfirmBar status="DRAFT" blocker={null} totalUnits={1} ready={READY({ same: 1 })} needsReviewUnits={null} />,
    );
    expect(html).toContain("No hay pacientes para importar.");
  });

  it("fuera de borrador (`ready: null`) no promete nada; un DTO armado a mano sin `ready` cae a la clasificación", () => {
    expect(readyBarCounts(summary({ status: "COMMITTING", ready: null }))).toEqual(READY());
    // Respaldo (`lib/patient-import-types.ts`: «sin él, la barra sigue con `readySummary`»): NEW + MERGED, FILL, …
    expect(readyBarCounts(summary())).toEqual(READY({ created: 5, filled: 2, reactivated: 0, conflicts: 0 }));
  });

  // INT-W3 lo dio vuelta al aplicar el handoff «QF-UC → INT-W3» (W3-REV-2): con `readySummary(summary.counts.byKind)` la
  // barra contaba a los «No importar» y a los «Ya importados» como nuevos.
  it("[CF6D-UC1] la página le pasa a la barra `readyBarCounts(summary)` (no la clasificación de la subida)", () => {
    const src = readFileSync("app/(app)/pacientes/importar/[batchId]/page.tsx", "utf8");
    expect(src).toMatch(/ready=\{readyBarCounts\(summary\)\}/);
    expect(src).not.toMatch(/readySummary\(/);
  });
});

// ── [CF6D-UC2] bulkInsurerMaps (C-QF-IMP10) ─────────────────────────────────────────────────────────────────────────

describe("[CF6D-UC2] `bulkInsurerMaps(groups, modo, liveInsurerIds)`: sugerida / texto / particular, en tramos", () => {
  const groups = [
    group("galeno", { action: "LINK", insurerId: "cins1" }, { action: "TEXT" }, "Galeno"),
    group("osde", { action: "CREATE", payerId: "cpay1" }, { action: "NONE" }, "OSDE"),
    group("vieja", { action: "LINK", insurerId: "cinsArchivada" }, { action: "LINK", insurerId: "cinsArchivada" }, "Vieja OS"),
    group("rara", { action: "TEXT" }, { action: "NONE" }, "Rara"),
    group("particular", { action: "NONE" }, { action: "TEXT" }, "Particular"),
  ];
  const live = ["cins1", "cins2"];

  it("«Usar la sugerida» = `g.suggestion`; un LINK a una obra social que ya no está viva pasa a TEXT", () => {
    expect(bulkInsurerMaps(groups, "suggested", live)).toEqual([
      {
        galeno: { action: "LINK", insurerId: "cins1" },
        osde: { action: "CREATE", payerId: "cpay1" },
        vieja: { action: "TEXT" },
        rara: { action: "TEXT" },
        particular: { action: "NONE" },
      },
    ]);
    expect(staleSuggestionCount(groups, live)).toBe(1);
    // Un Set sirve igual que un array.
    expect(bulkInsurerMaps(groups, "suggested", new Set(live))[0].vieja).toEqual({ action: "TEXT" });
  });

  it("«Dejar como texto» y «Particular (sin obra social)» = la misma decisión para todas", () => {
    const text = bulkInsurerMaps(groups, "text", live);
    expect(text).toHaveLength(1);
    expect(Object.values(text[0])).toEqual(groups.map(() => ({ action: "TEXT" })));
    const none = bulkInsurerMaps(groups, "none", live);
    expect(Object.keys(none[0])).toEqual(groups.map((g) => g.key));
    expect(new Set(Object.values(none[0]).map((d) => d.action))).toEqual(new Set(["NONE"]));
  });

  it(`tramos de ≤ IMPORT_INSURER_MAP_MAX (${2000}): 4.500 grupos = 2.000 + 2.000 + 500, sin repetir ni perder ninguno`, () => {
    expect(IMPORT_INSURER_MAP_MAX).toBe(2000);
    const many = Array.from({ length: 4500 }, (_, i) => group(`os ${i}`, { action: "TEXT" }));
    const maps = bulkInsurerMaps(many, "none", []);
    expect(maps.map((m) => Object.keys(m).length)).toEqual([2000, 2000, 500]);
    const keys = maps.flatMap((m) => Object.keys(m));
    expect(new Set(keys).size).toBe(4500);
    expect(bulkInsurerMaps([], "text", [])).toEqual([]);
    expect(bulkInsurerMaps(many.slice(0, 2000), "text", []).length).toBe(1);
  });

  it("el tope es el mismo que valida el server (`setImportInsurerMap`, todo o nada)", () => {
    const src = readFileSync("lib/patient-import.ts", "utf8");
    expect(src).toContain(`Object.keys(r).length <= ${IMPORT_INSURER_MAP_MAX}`);
  });
});

// ── [CF6D-UC3] «Aplicar a todas»: un llamado por tramo, con confirmación ───────────────────────────────────────────

function fakeServer(fail?: { at: number; error: string }) {
  const calls: { batchId: string; map: InsurerMap; version: number }[] = [];
  let v = 3;
  const send = async (batchId: string, map: InsurerMap, version: number): Promise<ActionResult<{ version: number }>> => {
    calls.push({ batchId, map, version });
    if (fail && calls.length === fail.at) return { ok: false, error: fail.error };
    if (version !== v) return { ok: false, error: "Alguien más cambió esta importación." };
    v += 1;
    return { ok: true, data: { version: v } };
  };
  return { calls, send };
}

describe("[CF6D-UC3] «Aplicar a todas»: UN llamado a `setImportInsurerMap` por tramo, con la versión del provider", () => {
  it("5 grupos = UN llamado con el mapa entero; la versión nueva queda en el provider", async () => {
    const server = fakeServer();
    let version = 3;
    const maps = bulkInsurerMaps(
      ["a", "b", "c", "d", "e"].map((k) => group(k, { action: "TEXT" })),
      "none",
      [],
    );
    const out = await runBulkInsurerApply({
      batchId: BATCH,
      maps,
      version: () => version,
      setVersion: (n) => (version = n),
      send: server.send,
    });
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).toEqual({ batchId: BATCH, map: maps[0], version: 3 });
    expect(version).toBe(4);
    expect(out).toEqual({ ok: true, data: { calls: 1, groups: 5 } });
  });

  it("4.500 grupos = 3 llamados encadenados (cada uno con la versión que devolvió el anterior)", async () => {
    const server = fakeServer();
    let version = 3;
    const maps = bulkInsurerMaps(
      Array.from({ length: 4500 }, (_, i) => group(`os ${i}`, { action: "TEXT" })),
      "text",
      [],
    );
    const out = await runBulkInsurerApply({ batchId: BATCH, maps, version: () => version, setVersion: (n) => (version = n), send: server.send });
    expect(server.calls.map((c) => c.version)).toEqual([3, 4, 5]);
    expect(version).toBe(6);
    expect(out).toEqual({ ok: true, data: { calls: 3, groups: 4500 } });
  });

  it("un error del server corta en ese tramo y vuelve tal cual (lo anterior ya quedó guardado)", async () => {
    const server = fakeServer({ at: 2, error: "Esa obra social ya no está disponible." });
    let version = 3;
    const maps = bulkInsurerMaps(
      Array.from({ length: 4001 }, (_, i) => group(`os ${i}`, { action: "TEXT" })),
      "text",
      [],
    );
    const out = await runBulkInsurerApply({ batchId: BATCH, maps, version: () => version, setVersion: (n) => (version = n), send: server.send });
    expect(server.calls).toHaveLength(2);
    expect(version).toBe(4);
    expect(out).toEqual({ ok: false, error: "Esa obra social ya no está disponible." });
  });

  it("sin grupos no llama", async () => {
    const server = fakeServer();
    const out = await runBulkInsurerApply({ batchId: BATCH, maps: [], version: () => 3, setVersion: () => {}, send: server.send });
    expect(server.calls).toHaveLength(0);
    expect(out).toEqual({ ok: true, data: { calls: 0, groups: 0 } });
  });

  it("render: encabezado «Aplicar a todas» con las 3 opciones; su nombre no choca con `getByLabel(/^galeno$/i)`", () => {
    const groups = [
      group("galeno", { action: "LINK", insurerId: "cins1" }, { action: "LINK", insurerId: "cins1" }, "Galeno"),
      group("osde", { action: "CREATE", payerId: "cpay1" }, { action: "CREATE", payerId: "cpay1" }, "OSDE"),
    ];
    const html = wrap(<InsurerStep version={3} groups={groups} insurers={[{ id: "cins1", name: "Galeno", active: true }]} />);
    const head = html.match(/<div[^>]*role="group"[^>]*aria-labelledby="([^"]+)"[^>]*>([\s\S]*?)<\/div>/);
    expect(head).not.toBeNull();
    const [, labelId, inner] = head!;
    expect(html).toContain(`id="${labelId}">${COMMIT_COPY.bulkLabel}</span>`);
    const buttons = [...inner.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
    expect(buttons).toEqual([COMMIT_COPY.bulkSuggested, IMPORT_INSURER_COPY.keepText, IMPORT_INSURER_COPY.particular]);
    expect(buttons).toEqual(["Usar la sugerida", "Dejar como texto", "Particular (sin obra social)"]);
    // `getByLabel(/^galeno$/i)` del e2e [IMP-E2E-1]: UN solo nombre accesible «Galeno» (el <label> del select).
    const labels = [...html.matchAll(/<label[^>]*>([^<]*)<\/label>/g)].map((m) => m[1]);
    expect(labels.filter((t) => /^galeno$/i.test(t))).toHaveLength(1);
    expect(COMMIT_COPY.bulkLabel).not.toMatch(/^galeno$/i);
    expect(html).not.toMatch(/aria-label="Galeno"/i);
  });

  it("render: con una sola obra social no hay «Aplicar a todas»", () => {
    const html = wrap(<InsurerStep version={3} groups={[group("galeno", { action: "TEXT" }, { action: "TEXT" }, "Galeno")]} insurers={[]} />);
    expect(html).not.toContain(COMMIT_COPY.bulkLabel);
    expect(html).not.toContain(COMMIT_COPY.bulkSuggested);
  });

  it("confirmación: dice cuántas y qué opción; la sugerida avisa las que quedan como texto", () => {
    expect(COMMIT_COPY.bulkConfirmTitle).toBe("¿Aplicar a todas las obras sociales?");
    expect(COMMIT_COPY.bulkConfirmBody("text", 12, 0)).toBe(
      "Las 12 obras sociales del archivo quedan en «Dejar como texto». Después podés cambiar cualquiera.",
    );
    expect(COMMIT_COPY.bulkConfirmBody("none", 1, 0)).toBe(
      "La obra social del archivo queda en «Particular (sin obra social)». Después podés cambiar cualquiera.",
    );
    expect(COMMIT_COPY.bulkConfirmBody("suggested", 3, 1)).toBe(
      "Las 3 obras sociales del archivo vuelven a la opción sugerida. 1 apuntaba a una obra social que ya no está en tu " +
        "catálogo: queda como texto. Después podés cambiar cualquiera.",
    );
  });

  it("insurer-step: `useConfirm` ANTES de `save.run`, el loop puro con `setImportInsurerMap` y cada botón con `busy`", () => {
    const rel = "components/patients/import/commit/insurer-step.tsx";
    expect(formatConfirmOffenders(confirmBeforeAwaitOffenders([rel]))).toBe("");
    const src = readFileSync(rel, "utf8");
    const body = src.slice(src.indexOf("async function applyAll"));
    const iConfirm = body.indexOf("await confirm(");
    const iRun = body.indexOf("await save.run(");
    expect(iConfirm).toBeGreaterThan(0);
    expect(iRun).toBeGreaterThan(iConfirm);
    expect(body.slice(iConfirm, iRun)).toMatch(/if \(!ok\) return;/);
    expect(body).toMatch(/runBulkInsurerApply\(\{[\s\S]*send: setImportInsurerMap/);
    expect(body).toMatch(/version: currentVersion/);
    const off = saveOffenders(loadScanFiles([rel, "components/patients/import/commit/confirm-bar.tsx"]));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

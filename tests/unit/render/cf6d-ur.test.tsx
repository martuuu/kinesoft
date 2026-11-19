/**
 * CF6d · QF-UR · revisión de «Importar pacientes»: pestaña y banner de «Ya importados» (C-QF-IMP2), «No importar»
 * visible en la fila (C-QF-IMP9) y la nota por paciente (C-QF-IMP3 desde la UI, con el aviso de C-QF-NOTE8).
 *
 * Símbolos REALES: `ImportReview` (server-safe con su isla cliente), `ReviewSaveProvider` / `useReviewSave` (el
 * guardado compartido que lleva la versión del lote), `RowNoteDrawer` y la lógica pura de `review-logic.ts`. Se mockea
 * solo la red: `next/navigation` (router) y las dos server actions del import (un "use server" que arrastra Prisma).
 *
 * El clic no se puede simular sin DOM (render tests en node): la cadena «tocar → action con la versión → refresh» se
 * prueba llamando al MISMO `saveNote` que usa el botón, desde un componente sonda adentro del provider. La E2E de W4
 * (QF-E2E-A) hace el clic de verdad.
 *
 * Datos 100 % sintéticos.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const net = vi.hoisted(() => ({
  refresh: vi.fn(),
  setImportRowNote: vi.fn(async (_b: string, _r: number, _n: string | null, v: number) => ({
    ok: true as const,
    data: { version: v + 1 },
  })),
  setImportDecisions: vi.fn(async () => ({ ok: true as const, data: { version: 1, undecided: 0 } })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: net.refresh, replace: vi.fn() }) }));
// El renderer del server (Fizz) tira en `startTransition`; acá se llama `saveNote` DESPUÉS del render (como un clic).
// Se reemplaza solo `useTransition` (framework) por uno que corre el callback: `useSaveAction` y `runSave` son los reales.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useTransition = () => [false, (fn: () => unknown) => void fn()] as const;
  return { ...actual, default: { ...actual, useTransition }, useTransition };
});
vi.mock("@/lib/patient-import", () => ({
  setImportDecisions: net.setImportDecisions,
  setImportRowNote: net.setImportRowNote,
}));

import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ImportReview } from "@/components/patients/import/review/import-review";
import { ReviewSaveProvider, useReviewSave } from "@/components/patients/import/review/review-actions";
import { RowNoteDrawer } from "@/components/patients/import/review/row-note-drawer";
import {
  REVIEW_COPY,
  canNoteRow,
  isPrevImportedUnit,
  rowNoteCounter,
  toggleItems,
} from "@/components/patients/import/review/review-logic";
import type { ImportBatchSummary, ImportPreviewPage, ImportPreviewRow, ImportPreviewUnit } from "@/lib/patient-import-types";
import { IMPORT_DISCARD_COPY, IMPORT_ROW_NOTE_COPY, type ImportTabKey } from "@/lib/patient-import/copy";
import { OFFICE_NOTE_COPY } from "@/lib/patient-office-note-logic";
import type { ImportConflict, ImportRowKind, NormalizedRow } from "@/lib/patient-import/types";

const BATCH = "cbatch000000000000000000077";
const MATCH_HAS_NOTE = IMPORT_ROW_NOTE_COPY.matchHasNote;

function data(row: number, over: Partial<NormalizedRow> = {}): NormalizedRow {
  return {
    rowNumber: row,
    firstName: "Ana",
    lastName: "Pérez",
    nameKey: "ana perez",
    documentId: "30111222",
    dateOfBirth: "1990-03-07",
    sex: null,
    phones: [],
    emails: [],
    coverages: [],
    externalId: null,
    warnings: [],
    ...over,
  };
}

function row(n: number, over: Partial<ImportPreviewRow> = {}): ImportPreviewRow {
  return {
    rowNumber: n,
    unitKey: `u${n}`,
    kind: "NEW",
    conflict: null,
    decision: null,
    suggested: null,
    status: "PENDING",
    warnings: [],
    isLead: true,
    data: data(n),
    note: null,
    ...over,
  };
}

function unit(
  lead: number,
  kind: ImportRowKind,
  opts: {
    conflict?: ImportConflict | null;
    rows?: ImportPreviewRow[];
    match?: ImportPreviewUnit["match"];
    prevImport?: ImportPreviewUnit["prevImport"];
  } = {},
): ImportPreviewUnit {
  const conflict = opts.conflict ?? null;
  const rows = (opts.rows ?? [row(lead)]).map((r) => ({ ...r, kind, conflict, unitKey: `u${lead}`, isLead: r.rowNumber === lead }));
  return {
    unitKey: `u${lead}`,
    kind,
    conflict,
    leadRowNumber: lead,
    unit: rows[0]?.data ?? null,
    rows,
    relatedUnitKey: null,
    match: opts.match ?? null,
    fill: [],
    prevImport: opts.prevImport ?? null,
  };
}

const MATCH = {
  id: "cpat0000000000000000000077",
  firstName: "Ana",
  lastName: "Pérez",
  documentId: "30111222",
  dateOfBirth: "1990-03-07",
  archived: false,
  importUndone: false,
  hasOfficeNote: false,
};

function summary(over: Partial<ImportBatchSummary> = {}): ImportBatchSummary {
  return {
    id: BATCH,
    status: "DRAFT",
    source: "generic",
    fileKind: "csv",
    fileName: null,
    rowCount: 10,
    version: 3,
    needsMapping: false,
    mapping: { header: [], fields: [] },
    mappingErrors: [],
    counts: {
      rows: 10,
      units: 8,
      byKind: { NEW: 3, MERGED: 1, FILL: 2, SAME: 1, REACTIVATE: 0, CONFLICT: 1, ERROR: 0 },
      withWarnings: 0,
      noDni: 0,
      undecided: 0,
    },
    tabCounts: { new: 3, merged: 1, fill: 1, imported: 2, reactivate: 0, conflicts: 1, errors: 0 },
    coverageGroups: [],
    assignPractitionerId: null,
    practitioners: [],
    insurers: [],
    createdAtIso: "2026-11-18T12:00:00.000Z",
    purgeAfterIso: "2026-11-20T12:00:00.000Z",
    prevImported: null,
    ...over,
  };
}

const page = (tab: Exclude<ImportTabKey, "errors">, units: ImportPreviewUnit[]): ImportPreviewPage => ({
  tab,
  page: 1,
  pages: 1,
  total: units.length,
  units,
});

function render(rows: ImportPreviewPage, o: { summary?: Partial<ImportBatchSummary>; editable?: boolean } = {}): string {
  return renderToStaticMarkup(
    <ToastProvider>
      <ImportReview
        batchId={BATCH}
        summary={summary(o.summary)}
        tab={rows.tab}
        page={rows.page}
        rows={rows}
        editable={o.editable ?? true}
      />
    </ToastProvider>,
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, "");
const buttons = (html: string) => (html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []).map((b) => text(b));
/** La `<tr>` de la fila `n` del archivo (no el detalle de la unidad). */
function rowHtml(html: string, n: number): string {
  const m = new RegExp(`<tr[^>]*data-row="${n}"[^>]*>[\\s\\S]*?</tr>`).exec(html);
  expect(m, `fila ${n}`).not.toBeNull();
  return m![0];
}

// Una unidad «ya importada» como la deja la subida (QF-STG): aviso en la líder, DISCARD precargado en todas las filas.
const prevUnit = (lead: number, kind: "FILL" | "SAME" = "FILL") =>
  unit(lead, kind, {
    match: MATCH,
    prevImport: { batchId: "cbatchprev0000000000000001", committedAtIso: "2026-11-10T02:30:00.000Z" },
    rows: [row(lead, { decision: "DISCARD", warnings: ["PREV_IMPORTED"] })],
  });

describe("[CF6D-UR1] «Ya importados»: pestaña, banner y vuelta atrás", () => {
  it("[CF6D-UR1] pestaña con su conteo y banner del borrador con la fecha de Argentina", () => {
    const html = render(page("imported", [prevUnit(4), prevUnit(5, "SAME")]), {
      summary: { prevImported: { units: 2, batches: 1, lastCommittedAtIso: "2026-11-10T02:30:00.000Z" } },
    });
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/pacientes\/importar\/cbatch0+77\?tab=imported"[^>]*>Ya importados<span[^>]*>2<\/span>/);
    // 02:30 UTC del 10 = 23:30 del 9 en Argentina: el banner dice el 09 (el host de Vercel es UTC).
    expect(text(html)).toContain(
      "2 pacientes de este archivo ya se importaron (el 09/11/2026). No se importan de nuevo salvo que elijas «Completar vacíos».",
    );
    // Cada unidad: pastilla «No se importa» y la vuelta atrás es «Completar vacíos» (no «Volver a incluir»), en su fila.
    for (const n of [4, 5]) {
      const tr = rowHtml(html, n);
      expect(text(tr)).toContain(IMPORT_DISCARD_COPY.pill);
      expect(buttons(tr)).toContain(IMPORT_DISCARD_COPY.undoPrevImported);
    }
    expect(buttons(html)).not.toContain(IMPORT_DISCARD_COPY.undo);
    expect(isPrevImportedUnit(prevUnit(4))).toBe(true);
    expect(isPrevImportedUnit(unit(4, "FILL", { match: MATCH }))).toBe(false);
  });

  it("[CF6D-UR1] «Completar vacíos» manda null en TODAS las filas de la unidad (vuelve a FILL/SAME)", () => {
    expect(toggleItems([4, 7, 9], "DISCARD", true)).toEqual([
      { rowNumber: 4, decision: null },
      { rowNumber: 7, decision: null },
      { rowNumber: 9, decision: null },
    ]);
    expect(toggleItems([4], "DISCARD", false)).toEqual([{ rowNumber: 4, decision: "DISCARD" }]);
  });

  it("[CF6D-UR1] banner solo en borrador y con unidades; singular para 1", () => {
    const one = render(page("new", [unit(1, "NEW")]), {
      summary: { prevImported: { units: 1, batches: 1, lastCommittedAtIso: "2026-11-12T15:00:00.000Z" } },
    });
    expect(text(one)).toContain("1 paciente de este archivo ya se importó (el 12/11/2026).");
    const committed = render(page("new", [unit(1, "NEW")]), {
      summary: { status: "COMMITTED", prevImported: { units: 2, batches: 1, lastCommittedAtIso: "2026-11-12T15:00:00.000Z" } },
    });
    expect(committed).not.toContain("ya se importaron");
    expect(render(page("new", [unit(1, "NEW")]))).not.toContain("ya se import");
  });

  it("[CF6D-UR1] «No importar» en la fila de cada paciente (también los que tienen detalle) y «Volver a incluir» si no es ya importado", () => {
    const fill = unit(6, "FILL", { match: MATCH });
    const fillOff = unit(7, "FILL", { match: MATCH, rows: [row(7, { decision: "DISCARD" })] });
    const merged = unit(1, "MERGED", { rows: [row(1), row(2, { isLead: false })] });
    const html = render(page("fill", [fill, fillOff, merged]));
    expect(buttons(rowHtml(html, 6))).toContain("No importar");
    expect(text(rowHtml(html, 7))).toContain(IMPORT_DISCARD_COPY.pill);
    expect(buttons(rowHtml(html, 7))).toContain(IMPORT_DISCARD_COPY.undo);
    // Unificado: «No importar» es de la unidad (en la líder); la otra fila solo «Separar».
    expect(buttons(rowHtml(html, 1))).toContain("No importar");
    expect(buttons(rowHtml(html, 2))).not.toContain("No importar");
    expect(buttons(rowHtml(html, 2))).toContain("Separar");
    expect(buttons(html).filter((b) => b === "No importar")).toHaveLength(2);
  });
});

describe("[CF6D-UR2] nota por paciente", () => {
  it("[CF6D-UR2] «Nota» en la líder, en cada fila separada y en cada fila de un conflicto del archivo", () => {
    const merged = unit(1, "MERGED", { rows: [row(1), row(2, { isLead: false, decision: "SPLIT" }), row(3, { isLead: false })] });
    const fileConflict = unit(5, "CONFLICT", {
      conflict: "DNI_NAME_FILE",
      rows: [row(5, { suggested: "KEEP" }), row(6, { isLead: false, suggested: "NO_DNI" })],
    });
    const dbConflict = unit(8, "CONFLICT", { conflict: "DNI_NAME_DB", match: MATCH, rows: [row(8), row(9, { isLead: false })] });
    const html = render(page("merged", [merged, fileConflict, dbConflict]));
    for (const n of [1, 2, 5, 6, 8]) expect(buttons(rowHtml(html, n)), `fila ${n}`).toContain("Nota");
    for (const n of [3, 9]) expect(buttons(rowHtml(html, n)), `fila ${n}`).not.toContain("Nota");
  });

  it("[CF6D-UR2] nunca en ERROR, ni confirmando, ni en solo lectura; «Con nota» se ve igual", () => {
    const err = unit(11, "ERROR", { rows: [row(11, { kind: "ERROR" })] });
    expect(canNoteRow(err, err.rows[0], "draft")).toBe(false);
    const withNote = unit(12, "NEW", { rows: [row(12, { note: "Llamar antes" })] });
    expect(canNoteRow(withNote, withNote.rows[0], "draft")).toBe(true);
    expect(canNoteRow(withNote, withNote.rows[0], "review")).toBe(false);
    expect(canNoteRow(withNote, withNote.rows[0], "readonly")).toBe(false);
    // Una fila no líder de un unificado que trae nota (la separaron y la volvieron a unificar) se puede editar o borrar.
    const m = unit(1, "MERGED", { rows: [row(1), row(2, { isLead: false, note: "Viene de la fila 2" })] });
    expect(canNoteRow(m, m.rows[1], "draft")).toBe(true);

    const draft = render(page("new", [withNote]));
    expect(text(rowHtml(draft, 12))).toContain("Con nota");
    expect(buttons(rowHtml(draft, 12))).toContain("Nota");
    // El texto de la nota no se pinta en la tabla (solo en el Drawer).
    expect(draft).not.toContain("Llamar antes");

    const ro = render(page("new", [withNote]), { editable: false });
    expect(text(rowHtml(ro, 12))).toContain("Con nota");
    expect(buttons(ro)).toEqual([]);
    const committing = render(page("new", [withNote]), { summary: { status: "COMMITTING" } });
    expect(buttons(committing)).not.toContain("Nota");

    const errors: ImportPreviewPage = { tab: "errors", page: 1, pages: 1, total: 1, rows: [row(13, { kind: "ERROR", warnings: ["NAME_MISSING"] })] };
    expect(buttons(render(errors))).toEqual([]);
  });

  it("[CF6D-UR2] contador de 2.000 sobre el texto normalizado (code points), con el hint literal", () => {
    expect(rowNoteCounter("Llamar\r\n\r\n\r\n\r\nantes  ")).toEqual({ count: 13, over: false, label: "13 / 2.000" });
    expect(rowNoteCounter("😀".repeat(2000))).toEqual({ count: 2000, over: false, label: "2.000 / 2.000" });
    expect(rowNoteCounter("x".repeat(2001)).over).toBe(true);
    // Un texto crudo de más de 4.000 (W2-REV-7) también se frena en el cliente con el copy de «muy larga».
    expect(rowNoteCounter(" ".repeat(4001) + "x").over).toBe(true);

    const open = (initialNote: string | null) =>
      renderToStaticMarkup(
        <ToastProvider>
          <ConfirmProvider>
            <RowNoteDrawer
              open
              rowNumber={7}
              initialNote={initialNote}
              matchHasNote={false}
              busy={false}
              saving={false}
              onSave={async () => ({ kind: "ok", data: null })}
              onClose={() => {}}
            />
          </ConfirmProvider>
        </ToastProvider>,
      );
    const html = open("Llamar\n\nantes");
    expect(text(html)).toContain(OFFICE_NOTE_COPY.title);
    expect(text(html)).toContain(OFFICE_NOTE_COPY.hint);
    expect(text(html)).toContain("13 / 2.000");
    expect(html).toContain("<textarea");
    expect(html).toContain("fila 7");
    const over = open("x".repeat(2001));
    expect(text(over)).toContain(OFFICE_NOTE_COPY.tooLong);
    expect(over).toMatch(/<button[^>]*disabled[^>]*>Guardar<\/button>/);
    // Sin cambios no se guarda (el dirty-guard y el botón miran lo mismo).
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Guardar<\/button>/);
  });

  it("[CF6D-UR2] guarda por el provider compartido con la versión del lote, la que devuelve el server la siguiente vez, y refresca", async () => {
    let ctx: ReturnType<typeof useReviewSave> | null = null;
    function Probe() {
      ctx = useReviewSave();
      return null;
    }
    renderToStaticMarkup(
      <ToastProvider>
        <ReviewSaveProvider batchId={BATCH} version={3}>
          <Probe />
        </ReviewSaveProvider>
      </ToastProvider>,
    );
    expect(ctx).not.toBeNull();
    const first = await ctx!.saveNote(5, "Llamar antes", false);
    expect(first.kind).toBe("ok");
    expect(net.setImportRowNote).toHaveBeenLastCalledWith(BATCH, 5, "Llamar antes", 3);
    expect(net.refresh).toHaveBeenCalledTimes(1);
    const second = await ctx!.saveNote(6, "", true);
    expect(second.kind).toBe("ok");
    expect(net.setImportRowNote).toHaveBeenLastCalledWith(BATCH, 6, "", 4);
  });
});

describe("[CF6D-UR3] la ficha ya tiene «Nota del consultorio»", () => {
  it("[CF6D-UR3] el Drawer avisa que la nota del archivo no reemplaza la de la ficha", () => {
    const open = (matchHasNote: boolean) =>
      renderToStaticMarkup(
        <ToastProvider>
          <ConfirmProvider>
            <RowNoteDrawer
              open
              rowNumber={4}
              initialNote={null}
              matchHasNote={matchHasNote}
              busy={false}
              saving={false}
              onSave={async () => ({ kind: "ok", data: null })}
              onClose={() => {}}
            />
          </ConfirmProvider>
        </ToastProvider>,
      );
    expect(text(open(true))).toContain(MATCH_HAS_NOTE);
    expect(text(open(false))).not.toContain(MATCH_HAS_NOTE);
  });

  it("[CF6D-UR3] en la unidad, el aviso sale cuando hay nota en el archivo y la ficha ya tiene la suya", () => {
    const hasNote = { ...MATCH, hasOfficeNote: true };
    const withRowNote = unit(4, "FILL", { match: hasNote, rows: [row(4, { note: "Del archivo" })] });
    const noRowNote = unit(5, "FILL", { match: hasNote });
    const fichaSinNota = unit(6, "FILL", { match: MATCH, rows: [row(6, { note: "Del archivo" })] });
    expect(text(render(page("fill", [withRowNote])))).toContain(MATCH_HAS_NOTE);
    expect(text(render(page("fill", [noRowNote])))).not.toContain(MATCH_HAS_NOTE);
    expect(text(render(page("fill", [fichaSinNota])))).not.toContain(MATCH_HAS_NOTE);
    // Una fila separada crea otra ficha: la nota de la ficha de la base no le aplica.
    const merged = unit(7, "MERGED", {
      match: hasNote,
      rows: [row(7), row(8, { isLead: false, decision: "SPLIT", note: "Otra persona" })],
    });
    expect(text(render(page("merged", [merged])))).not.toContain(MATCH_HAS_NOTE);
  });
});

describe("[CF6D-UR4] ZB-1 (W3-REV-9): nota en una unidad en «No importar»", () => {
  const open = (discarded: boolean, prevImported = false) =>
    renderToStaticMarkup(
      <ToastProvider>
        <ConfirmProvider>
          <RowNoteDrawer
            open
            rowNumber={4}
            initialNote={null}
            matchHasNote={true}
            discarded={discarded}
            prevImported={prevImported}
            busy={false}
            saving={false}
            onSave={async () => ({ kind: "ok", data: null })}
            onClose={() => {}}
          />
        </ConfirmProvider>
      </ToastProvider>,
    );

  it("[CF6D-UR4] el Drawer no promete «queda en su ficha» y avisa (con la vuelta atrás que corresponde)", () => {
    const off = text(open(true));
    expect(off).toContain("Paciente de la fila 4 del archivo.");
    expect(off).not.toContain("Al importar, la nota queda en su ficha.");
    expect(off).toContain("Este paciente está en «No importar»: la nota llega a su ficha solo si lo volvés a incluir.");
    // El aviso de «la ficha ya tiene nota» no aplica: la fila no se escribe.
    expect(off).not.toContain(MATCH_HAS_NOTE);
    expect(open(true)).toMatch(/<p[^>]*role="note"[^>]*>Este paciente está en «No importar»/);
    const prev = text(open(true, true));
    expect(prev).toContain("Este paciente ya se importó antes: la nota llega a su ficha solo si elegís «Completar vacíos».");
    const on = text(open(false));
    expect(on).toContain("Paciente de la fila 4 del archivo. Al importar, la nota queda en su ficha.");
    expect(on).not.toContain("«No importar»: la nota");
  });

  it("[CF6D-UR4] la tabla le pasa «No importar» y «Ya importado» al botón «Nota»; una unidad incluida no", () => {
    const fill = unit(6, "FILL", { match: MATCH });
    const fillOff = unit(7, "FILL", { match: MATCH, rows: [row(7, { decision: "DISCARD" })] });
    const html = render(page("fill", [fill, fillOff, prevUnit(9)]));
    expect(rowHtml(html, 6)).not.toContain("data-note-discarded");
    expect(rowHtml(html, 7)).toMatch(/data-note-discarded=""/);
    expect(rowHtml(html, 9)).toMatch(/data-note-discarded="prev"/);
  });

  it("[CF6D-UR4] ZB-2: el Drawer de la fila pregunta con el mismo texto que el del perfil y los toasts van sin punto", () => {
    expect(REVIEW_COPY.noteDirty).toBe("Tenés cambios en la nota sin guardar. Si cerrás, se pierden.");
    expect(REVIEW_COPY.noteSaved).toBe("Nota guardada");
    expect(REVIEW_COPY.noteCleared).toBe("Nota borrada");
  });
});

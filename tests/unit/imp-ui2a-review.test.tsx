/**
 * BC1 · IMP-UI2a · vista previa de «Importar pacientes» (`components/patients/import/review/**`).
 *
 * Se renderiza el componente REAL (`ImportReview`, server-safe, con su isla cliente) con `renderToStaticMarkup`, como
 * el resto de los render tests. Se mockea solo lo que es red o framework: `next/navigation` (router) y la server action
 * `setImportDecisions` (un "use server" que arrastra Prisma). La lógica de qué decisiones se ofrecen se contrasta con
 * la MISMA tabla que valida el server (`IMPORT_ALLOWED_DECISIONS` / `isUnitWideDecision`), no con una copia.
 *
 * Datos 100 % sintéticos (nunca los archivos de `.docs/`).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/patient-import", () => ({
  setImportDecisions: vi.fn(async () => ({ ok: true, data: { version: 1, undecided: 0 } })),
  // CF6d (QF-UR): la nota de la fila va por el mismo provider (`saveNote`).
  setImportRowNote: vi.fn(async () => ({ ok: true, data: { version: 1 } })),
}));

import { ToastProvider } from "@/components/ui/toast";
import { ImportReview } from "@/components/patients/import/review/import-review";
import {
  formatImportDob,
  isUnitUndecided,
  reviewHref,
  reviewMode,
  rowResultLabel,
  unitControls,
  unitDecisionItems,
} from "@/components/patients/import/review/review-logic";
import {
  IMPORT_ALLOWED_DECISIONS,
  isUnitWideDecision,
  type ImportBatchSummary,
  type ImportPreviewPage,
  type ImportPreviewRow,
  type ImportPreviewUnit,
} from "@/lib/patient-import-types";
import { IMPORT_RESULT_COPY, type ImportTabKey } from "@/lib/patient-import/copy";
import type { ImportConflict, ImportRowKind, NormalizedRow } from "@/lib/patient-import/types";

const BATCH = "cbatch000000000000000000001";

// El tramo de confirmar escribe `NEEDS_REVIEW_DUP_DNI` en `PatientImportRow.warnings` (`ImportWarningCopyKey`, INT-W3).
const NR_DUP: ImportPreviewRow["warnings"][number] = "NEEDS_REVIEW_DUP_DNI";

function data(row: number, over: Partial<NormalizedRow> = {}): NormalizedRow {
  return {
    rowNumber: row,
    firstName: "Ana",
    lastName: "Pérez",
    nameKey: "ana perez",
    documentId: "30111222",
    dateOfBirth: "1990-03-07",
    sex: null,
    phones: [{ value: "+5491123456789", key: "23456789", e164: true }],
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
    fill?: ImportPreviewUnit["fill"];
    related?: string | null;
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
    relatedUnitKey: opts.related ?? null,
    match: opts.match ?? null,
    fill: opts.fill ?? [],
  };
}

const MATCH = {
  id: "cpat0000000000000000000001",
  firstName: "Ana María",
  lastName: "Pérez",
  documentId: "30111222",
  dateOfBirth: "1990-03-07",
  archived: false,
  importUndone: false,
};

function summary(over: Partial<ImportBatchSummary> = {}): ImportBatchSummary {
  return {
    id: BATCH,
    status: "DRAFT",
    source: "drapp",
    fileKind: "csv",
    fileName: null,
    rowCount: 12,
    version: 3,
    needsMapping: false,
    mapping: { header: [], fields: [] },
    mappingErrors: [],
    counts: {
      rows: 12,
      units: 10,
      byKind: { NEW: 4, MERGED: 1, FILL: 1, SAME: 0, REACTIVATE: 1, CONFLICT: 2, ERROR: 1 },
      withWarnings: 1,
      noDni: 1,
      undecided: 2,
    },
    tabCounts: { new: 4, merged: 1, fill: 1, imported: 0, reactivate: 1, conflicts: 2, errors: 2 },
    coverageGroups: [],
    assignPractitionerId: null,
    practitioners: [],
    insurers: [],
    createdAtIso: "2026-11-13T12:00:00.000Z",
    purgeAfterIso: "2026-11-15T12:00:00.000Z",
    ...over,
  };
}

function unitsPage(tab: Exclude<ImportTabKey, "errors">, units: ImportPreviewUnit[], total = units.length): ImportPreviewPage {
  return { tab, page: 1, pages: Math.max(1, Math.ceil(total / 50)), total, units };
}

function render(
  rows: ImportPreviewPage,
  o: { summary?: Partial<ImportBatchSummary>; editable?: boolean } = {},
): string {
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

const buttons = (html: string) => (html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []).map((b) => b.replace(/<[^>]+>/g, ""));

describe("[IMP-U1] modo, links y fechas", () => {
  it("[IMP-U1] el modo sale del estado del lote y del permiso", () => {
    expect(reviewMode("DRAFT", true)).toBe("draft");
    expect(reviewMode("COMMITTING", true)).toBe("review");
    expect(reviewMode("COMMITTED", true)).toBe("readonly");
    expect(reviewMode("UNDONE", true)).toBe("readonly");
    expect(reviewMode("DRAFT", false)).toBe("readonly");
    expect(reviewMode("COMMITTING", false)).toBe("readonly");
  });

  it("[IMP-U1] el link lleva solo el id opaco, la pestaña y la página (sin PHI)", () => {
    expect(reviewHref(BATCH, "conflicts")).toBe(`/pacientes/importar/${BATCH}?tab=conflicts`);
    expect(reviewHref(BATCH, "fill", 3)).toBe(`/pacientes/importar/${BATCH}?tab=fill&page=3`);
    expect(reviewHref(BATCH, "new", 1)).toBe(`/pacientes/importar/${BATCH}?tab=new`);
  });

  it("[IMP-U1] nacimiento por texto (día de calendario, no depende del huso)", () => {
    expect(formatImportDob("1990-03-07")).toBe("07/03/1990");
    expect(formatImportDob(null)).toBeNull();
    expect(formatImportDob("07/03/1990")).toBeNull();
  });
});

describe("[IMP-U2] qué decisiones se ofrecen (= las que acepta el server)", () => {
  const conflicts: ImportConflict[] = ["DNI_NAME_FILE", "DOB_FILE", "DNI_NAME_DB", "ARCHIVED", "NODNI_DOUBT"];

  it("[IMP-U2] en borrador, cada opción es válida para el server y va con el alcance que el server le da", () => {
    for (const c of conflicts) {
      const u = unit(5, "CONFLICT", { conflict: c, match: MATCH, related: "u9", rows: [row(5), row(6, { isLead: false })] });
      const ctl = unitControls(u, "draft");
      const allowed = IMPORT_ALLOWED_DECISIONS.conflict[c];
      for (const d of ctl.unit) {
        expect(allowed, `${c} ${d}`).toContain(d);
        expect(isUnitWideDecision("CONFLICT", c, d), `${c} ${d}`).toBe(true);
      }
      for (const d of ctl.row(u.rows[0])) {
        expect(allowed, `${c} ${d}`).toContain(d);
        expect(isUnitWideDecision("CONFLICT", c, d), `${c} ${d}`).toBe(false);
      }
      expect(ctl.unit.length + ctl.row(u.rows[0]).length, c).toBe(allowed.length);
    }
    const merged = unit(1, "MERGED", { rows: [row(1), row(2, { isLead: false })] });
    expect(unitControls(merged, "draft").unit).toEqual(["DISCARD"]);
    expect(unitControls(merged, "draft").row(merged.rows[1])).toEqual(["SPLIT"]);
    for (const k of ["NEW", "FILL", "SAME", "REACTIVATE"] as const) {
      expect(unitControls(unit(1, k), "draft").unit).toEqual(["DISCARD"]);
    }
  });

  it("[IMP-U2] «Es la misma persona» solo con contra quién: la ficha de la base o la otra fila del archivo", () => {
    expect(unitControls(unit(4, "CONFLICT", { conflict: "NODNI_DOUBT" }), "draft").unit).toEqual(["CREATE", "DISCARD"]);
    expect(unitControls(unit(4, "CONFLICT", { conflict: "NODNI_DOUBT", related: "u2" }), "draft").unit).toContain("SAME_PERSON");
  });

  it("[IMP-U2] un unificado descartado entero no ofrece «Separar»", () => {
    const u = unit(1, "MERGED", {
      rows: [row(1, { decision: "DISCARD" }), row(2, { decision: "DISCARD", isLead: false })],
    });
    expect(unitControls(u, "draft").row(u.rows[1])).toEqual([]);
  });

  it("[IMP-U2] confirmando: solo filas NEEDS_REVIEW, con Crear sin DNI / Es la misma persona / No importar", () => {
    const blocked = unit(7, "NEW", { rows: [row(7, { status: "NEEDS_REVIEW", warnings: [NR_DUP] })], match: MATCH });
    expect(unitControls(blocked, "review").unit).toEqual(["NO_DNI", "SAME_PERSON", "DISCARD"]);
    // Ficha borrada: el commit deja matchPatientId NULL y el server rechaza SAME_PERSON.
    expect(unitControls({ ...blocked, match: null }, "review").unit).toEqual(["NO_DNI", "DISCARD"]);
    expect(unitControls(unit(8, "NEW", { rows: [row(8, { status: "APPLIED" })] }), "review").unit).toEqual([]);
    // Solo se mandan las filas NEEDS_REVIEW (el server rechaza la decisión entera si viene otra).
    const mixed = unit(9, "MERGED", {
      rows: [row(9, { status: "APPLIED" }), row(10, { status: "NEEDS_REVIEW", isLead: false })],
    });
    expect(unitDecisionItems(mixed, "DISCARD", "review")).toEqual([{ rowNumber: 10, decision: "DISCARD" }]);
    expect(unitDecisionItems(mixed, null, "draft").map((i) => i.rowNumber)).toEqual([9, 10]);
  });

  it("[IMP-U2] solo lectura: nada para decidir", () => {
    const u = unit(5, "CONFLICT", { conflict: "DNI_NAME_DB", match: MATCH });
    expect(unitControls(u, "readonly").unit).toEqual([]);
    expect(unitControls(u, "readonly").row(u.rows[0])).toEqual([]);
  });

  it("[IMP-U2] «Sin decidir»: conflicto con alguna fila sin decisión; confirmando, lo que quedó para revisar", () => {
    expect(isUnitUndecided(unit(5, "CONFLICT", { conflict: "DNI_NAME_DB" }), "draft")).toBe(true);
    expect(
      isUnitUndecided(unit(5, "CONFLICT", { conflict: "DNI_NAME_DB", rows: [row(5, { decision: "NO_DNI" })] }), "draft"),
    ).toBe(false);
    expect(isUnitUndecided(unit(1, "NEW"), "draft")).toBe(false);
    expect(isUnitUndecided(unit(1, "NEW", { rows: [row(1, { status: "NEEDS_REVIEW" })] }), "review")).toBe(true);
  });
});

describe("[IMP-U3] render del borrador", () => {
  it("[IMP-U3] pestañas por URL con contadores; la activa con aria-current; Conflictos avisa lo pendiente", () => {
    const html = render(unitsPage("new", [unit(1, "NEW")]));
    for (const label of ["Nuevos", "Unificados", "Completar vacíos", "Reactivar", "Conflictos", "Errores y advertencias"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain(`href="/pacientes/importar/${BATCH}?tab=conflicts"`);
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*>Nuevos/);
    expect(html).toContain("Faltan decidir 2 conflictos.");
  });

  // CF6d (C-QF-IMP9): la decisión DISCARD se llama «No importar» (era «Descartar»).
  it("[IMP-U3] fila nueva: nombre, DNI, nacimiento, teléfono y «No importar»; sin DNI dice «Falta DNI»", () => {
    const html = render(
      unitsPage("new", [unit(1, "NEW"), unit(2, "NEW", { rows: [row(2, { data: data(2, { documentId: null, phones: [] }) })] })]),
    );
    expect(html).toContain("Ana Pérez");
    expect(html).toContain("30111222");
    expect(html).toContain("07/03/1990");
    expect(html).toContain("+5491123456789");
    expect(html).toContain("Falta DNI");
    expect(buttons(html).filter((b) => b === "No importar")).toHaveLength(2);
  });

  it("[IMP-U3] conflictos: «Aceptar sugerencias», opciones por fila con la sugerida marcada y «Sin decidir»", () => {
    const fileConflict = unit(3, "CONFLICT", {
      conflict: "DNI_NAME_FILE",
      rows: [row(3, { suggested: "KEEP" }), row(4, { suggested: "NO_DNI", isLead: false, data: data(4, { firstName: "Bruno" }) })],
    });
    const dbConflict = unit(5, "CONFLICT", { conflict: "DNI_NAME_DB", match: MATCH, rows: [row(5, { suggested: "NO_DNI" })] });
    const html = render(unitsPage("conflicts", [fileConflict, dbConflict]));
    const b = buttons(html);
    expect(b).toContain("Aceptar sugerencias");
    expect(b.filter((x) => x.startsWith("Quedarme con este"))).toHaveLength(2);
    expect(b).toContain("Quedarme con esteSugerido");
    expect(b).toContain("Crear sin DNISugerido");
    expect(b).toContain("Es la misma persona");
    expect(html).toContain("Mismo DNI, otra persona");
    expect(html).toContain("El DNI ya es de otro paciente");
    expect(html).toContain("Ya está en el consultorio:");
    expect(html).toContain("Ana María Pérez");
    expect(html.match(/data-undecided=""/g)).toHaveLength(2);
    expect(html).toContain("Sin decidir");
  });

  it("[IMP-U3] decisión tomada: la opción queda marcada y la unidad deja de estar «sin decidir»", () => {
    const decided = unit(5, "CONFLICT", { conflict: "ARCHIVED", match: { ...MATCH, archived: true }, rows: [row(5, { decision: "REACTIVATE" })] });
    const html = render(unitsPage("conflicts", [decided]), { summary: { counts: { ...summary().counts, undecided: 0 } } });
    expect(html).not.toContain("data-undecided");
    expect(html).toMatch(/aria-pressed="true"[^>]*>Reactivar y completar vacíos/);
    expect(html).toContain("Archivado");
    expect(html).toContain("No quedan conflictos por decidir.");
    expect(buttons(html)).not.toContain("Aceptar sugerencias");
  });

  it("[IMP-U3] Completar vacíos campo por campo y unificados con «Separar» por fila", () => {
    const fill = unit(6, "FILL", {
      match: MATCH,
      fill: [
        { field: "phone", value: "+5491123456789" },
        { field: "coverage", value: "OSDE" },
      ],
    });
    let html = render(unitsPage("fill", [fill]));
    expect(html).toContain("Teléfono");
    expect(html).toContain("Obra social");
    expect(html).toContain("OSDE");
    expect(html).toContain("vacío");
    expect(html).toContain("Nunca pisamos un dato cargado.");

    const merged = unit(1, "MERGED", { rows: [row(1), row(2, { isLead: false, decision: "SPLIT" })] });
    html = render(unitsPage("merged", [merged]));
    const b = buttons(html);
    expect(b).toContain("Separar");
    expect(b).toContain("Volver a unificar");
    expect(b).toContain("No importar");
    expect(html).toContain("Se crea un solo paciente con estas 2 filas.");
  });

  it("[IMP-U3] Errores y advertencias: qué no se importa y por qué, sin botones", () => {
    const page: ImportPreviewPage = {
      tab: "errors",
      page: 1,
      pages: 1,
      total: 2,
      rows: [
        row(11, { kind: "ERROR", warnings: ["NAME_MISSING"], data: data(11, { firstName: "", lastName: "" }) }),
        row(12, { warnings: ["DNI_FROM_CUIT"] }),
      ],
    };
    const html = render(page);
    expect(html).toContain("No se importa");
    expect(html).toContain("Falta el nombre o el apellido");
    expect(html).toContain("Se importa con aviso");
    expect(html).toContain("parecía un CUIT");
    expect(html).toContain("Fila 11");
    expect(buttons(html)).toEqual([]);
  });

  it("[IMP-U3] pestaña vacía y paginación de a 50 por URL", () => {
    expect(render(unitsPage("reactivate", []))).toContain("No hay filas en esta pestaña.");
    const p: ImportPreviewPage = { tab: "new", page: 2, pages: 3, total: 120, units: [unit(51, "NEW")] };
    const html = render(p);
    expect(html).toContain(`href="/pacientes/importar/${BATCH}?tab=new&amp;page=3"`);
    expect(html).toContain(`href="/pacientes/importar/${BATCH}?tab=new"`);
    expect(html).toContain("Página 2 de 3");
  });
});

describe("[IMP-U4] solo lectura", () => {
  it("[IMP-U4] editable=false: ningún botón de decisión, pero se ve qué se decidió y qué falta", () => {
    const html = render(
      unitsPage("conflicts", [
        unit(5, "CONFLICT", { conflict: "DNI_NAME_DB", match: MATCH }),
        unit(7, "CONFLICT", { conflict: "NODNI_DOUBT", rows: [row(7, { decision: "CREATE" })] }),
      ]),
      { editable: false },
    );
    expect(buttons(html)).toEqual([]);
    expect(html).toContain("Sin decidir");
    expect(html).toContain("Es otra persona: crear");
  });

  it("[IMP-U4] lote confirmado: cada fila dice qué pasó (mismo copy que el reporte)", () => {
    const html = render(
      unitsPage("new", [
        unit(1, "NEW", { rows: [row(1, { status: "APPLIED" })] }),
        unit(2, "NEW", { rows: [row(2, { status: "SKIPPED", decision: "DISCARD" })] }),
      ]),
      { summary: { status: "COMMITTED" } },
    );
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(IMPORT_RESULT_COPY.created);
    expect(html).toContain(IMPORT_RESULT_COPY.discarded);
    expect(html).not.toContain("Se importa<");
  });
});

describe("[IMP-U5] confirmando con filas para revisar", () => {
  it("[IMP-U5] aviso arriba, la unidad frenada con sus 3 opciones y el resto con su resultado", () => {
    const blocked = unit(7, "NEW", {
      rows: [row(7, { status: "NEEDS_REVIEW", warnings: [NR_DUP] })],
      match: MATCH,
    });
    const done = unit(8, "NEW", { rows: [row(8, { status: "APPLIED" })] });
    const html = render(unitsPage("new", [blocked, done]), {
      summary: { status: "COMMITTING", counts: { ...summary().counts, undecided: 0, byStatus: { NEEDS_REVIEW: 1 } } },
    });
    expect(html).toContain("Hay 1 paciente para revisar");
    // INT-W3 (IMP-UI2b-3): con `needsReview` (al día) manda sobre `counts.byStatus` (lo reescribe solo el tramo).
    const fresh = render(unitsPage("new", [done]), {
      summary: {
        status: "COMMITTING",
        counts: { ...summary().counts, undecided: 0, byStatus: { NEEDS_REVIEW: 1 } },
        needsReview: null,
      },
    });
    expect(fresh).not.toContain("para revisar:");
    expect(html).toContain("alguien cargó un paciente con el mismo DNI");
    const b = buttons(html);
    expect(b).toEqual(["Crear sin DNI", "Es la misma persona", "No importar"]);
    expect(html).toContain(IMPORT_RESULT_COPY.needsReview);
    expect(html).toContain(IMPORT_RESULT_COPY.created);
    // En COMMITTING no hay «Aceptar sugerencias» (el server lo rechaza).
    expect(render(unitsPage("conflicts", []), { summary: { status: "COMMITTING" } })).not.toContain("Aceptar sugerencias");
  });
});

describe("[IMP-U6] resultado por fila", () => {
  it("[IMP-U6] estado + clase + decisión → el texto del reporte", () => {
    const r = (status: ImportPreviewRow["status"], kind: ImportRowKind, decision: ImportPreviewRow["decision"] = null) =>
      rowResultLabel({ status, kind, decision });
    expect(r("APPLIED", "NEW")).toBe(IMPORT_RESULT_COPY.created);
    expect(r("APPLIED", "MERGED")).toBe(IMPORT_RESULT_COPY.createdMerged);
    expect(r("APPLIED", "MERGED", "SPLIT")).toBe(IMPORT_RESULT_COPY.createdSplit);
    expect(r("APPLIED", "CONFLICT", "NO_DNI")).toBe(IMPORT_RESULT_COPY.createdNoDni);
    expect(r("APPLIED", "FILL")).toBe(IMPORT_RESULT_COPY.filled);
    expect(r("APPLIED", "SAME")).toBe(IMPORT_RESULT_COPY.same);
    expect(r("APPLIED", "REACTIVATE")).toBe(IMPORT_RESULT_COPY.reactivated);
    expect(r("SKIPPED", "ERROR")).toBe(IMPORT_RESULT_COPY.error);
    expect(r("SKIPPED", "NEW", "DISCARD")).toBe(IMPORT_RESULT_COPY.discarded);
    expect(r("UNDONE", "NEW")).toBe(IMPORT_RESULT_COPY.undone);
    expect(r("KEPT", "NEW")).toBe(IMPORT_RESULT_COPY.kept);
    expect(r("PENDING", "NEW")).toBe(IMPORT_RESULT_COPY.pending);
  });
});

describe("[IMP-U7] sin PHI en URLs", () => {
  it("[IMP-U7] ningún href lleva nombre, DNI ni teléfono", () => {
    const html = render(
      unitsPage("conflicts", [unit(5, "CONFLICT", { conflict: "DNI_NAME_DB", match: MATCH })], 120),
    );
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    expect(hrefs.length).toBeGreaterThan(6);
    for (const h of hrefs) {
      expect(h).toMatch(/^\/pacientes\/importar\/[a-z0-9]+\?tab=[a-z]+(&page=\d+)?$/);
      expect(h).not.toMatch(/30111222|P%C3%A9rez|Ana|5491/);
    }
  });
});

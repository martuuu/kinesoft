import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

/**
 * [IMP-U1-*] BC1 · IMP-UI1: entrada de «Importar pacientes» (`/pacientes/importar`, plan §34.4 «Importar: flujo» 1-3,
 * C-IMP2). Render sin jsdom de la PÁGINA REAL y de sus componentes; se mockea solo la frontera: la sesión (`getActor`,
 * `writableError`), las caps del miembro y las server actions de `lib/patient-import` (referencias RPC en prod; su
 * gate y su efecto los cubre `tests/integration/imp-up*.test.ts` con la función real). Lo que se afirma es el HTML.
 *
 * IDs `[IMP-U1-<n>]` (no `[IMP-U<n>]` a secas: IMP-UI2/UI3/UI4 numeran en paralelo en la misma ola).
 */
const state = vi.hoisted(() => ({
  actor: { tenantId: "t1", userId: "u1", support: null as null | { id: string } },
  // INT-W3 (IMP-UP-1): Titular/co-titular = `tenant.sensitive` + `account.export`.
  caps: new Set<string>(["tenant.sensitive", "account.export"]),
  readOnly: null as string | null,
  open: { ok: true, data: null } as { ok: true; data: { batchId: string; status: string; version: number } | null } | { ok: false; error: string },
  summary: null as unknown,
  calls: [] as string[],
}));

vi.mock("@/lib/session", () => ({
  getActor: async () => state.actor,
  writableError: () => state.readOnly,
}));
vi.mock("@/lib/authz", () => ({
  memberCapabilitiesForActor: async () => state.caps,
}));
vi.mock("@/lib/patient-import", () => ({
  getOpenPatientImport: async () => {
    state.calls.push("getOpenPatientImport");
    return state.open;
  },
  getPatientImportBatch: async (id: string) => {
    state.calls.push(`getPatientImportBatch:${id}`);
    return state.summary ? { ok: true, data: state.summary } : { ok: false, error: "x" };
  },
  createPatientImport: vi.fn(),
  setImportMapping: vi.fn(),
  discardPatientImport: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes/importar",
  useSearchParams: () => new URLSearchParams(""),
}));

import ImportarPacientesPage from "@/app/(app)/pacientes/importar/page";
import ImportarPacientesLoading from "@/app/(app)/pacientes/importar/loading";
import { MappingStep } from "@/components/patients/import/setup/mapping-step";
import { openImportView } from "@/components/patients/import/setup/open-import-card";
import {
  IMPORT_FILE_ACCEPT,
  columnSamples,
  columnTitle,
  fieldFromSelect,
  formatFileSize,
  mappingOptions,
  mappingState,
  precheckImportFile,
} from "@/components/patients/import/setup/setup-logic";
import { SETUP_COPY } from "@/components/patients/import/setup/setup-copy";
import { IMPORT_COPY, IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import { validateMapping } from "@/lib/patient-import/columns";
import type { ImportBatchSummary } from "@/lib/patient-import-types";
import type { ImportField } from "@/lib/patient-import/types";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";

const BATCH = "0f9c2b6e-4a7d-4f7e-9d65-2b1f0e8a1c33";

function wrap(node: ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>,
  );
}

async function renderPage() {
  return wrap(await ImportarPacientesPage());
}

/** Texto visible sin etiquetas (para buscar frases sin depender del markup). */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function summary(o: Partial<ImportBatchSummary> = {}): ImportBatchSummary {
  const header = o.mapping?.header ?? ["Col A", "Col B", "Documento"];
  return {
    id: BATCH,
    status: "DRAFT",
    source: "generic",
    fileKind: "csv",
    fileName: "pacientes.csv",
    rowCount: 6231,
    version: 3,
    needsMapping: false,
    mapping: { header, fields: header.map(() => null) },
    mappingErrors: [],
    counts: { rows: 6231, units: 5800, byKind: { NEW: 1, MERGED: 0, FILL: 0, SAME: 0, REACTIVATE: 0, CONFLICT: 0, ERROR: 0 }, withWarnings: 0, noDni: 0, undecided: 0 },
    tabCounts: { new: 1, merged: 0, fill: 0, imported: 0, reactivate: 0, conflicts: 0, errors: 0 },
    coverageGroups: [],
    assignPractitionerId: null,
    practitioners: [],
    insurers: [],
    // 02:30 UTC del 13-nov = 23:30 AR del 12-nov: la fecha visible tiene que ser la de Argentina.
    createdAtIso: "2026-11-13T02:30:00.000Z",
    purgeAfterIso: "2026-11-15T02:30:00.000Z",
    ...o,
  };
}

beforeEach(() => {
  state.actor = { tenantId: "t1", userId: "u1", support: null };
  state.caps = new Set(["tenant.sensitive", "account.export"]);
  state.readOnly = null;
  state.open = { ok: true, data: null };
  state.summary = null;
  state.calls = [];
});

describe("[IMP-U1-1] chequeo previo del archivo (mismo copy que el server)", () => {
  it("CSV y XLSX pasan; otra extensión, vacío o > 4 MB no", () => {
    expect(precheckImportFile({ name: "Pacientes.CSV", size: 10 })).toBeNull();
    expect(precheckImportFile({ name: "export.xlsx", size: 4 * 1024 * 1024 })).toBeNull();
    expect(precheckImportFile({ name: "viejo.xls", size: 10 })).toBe(IMPORT_ERROR_COPY.unreadable);
    expect(precheckImportFile({ name: "lista.pdf", size: 10 })).toBe(IMPORT_ERROR_COPY.unreadable);
    expect(precheckImportFile({ name: "a.csv", size: 0 })).toBe(IMPORT_ERROR_COPY.emptyFile);
    expect(precheckImportFile(null)).toBe(IMPORT_ERROR_COPY.emptyFile);
    expect(precheckImportFile({ name: "a.csv", size: 4 * 1024 * 1024 + 1 })).toBe(IMPORT_ERROR_COPY.fileTooBig);
    expect(IMPORT_FILE_ACCEPT).toContain(".csv");
    expect(IMPORT_FILE_ACCEPT).toContain(".xlsx");
  });

  it("tamaño legible con coma decimal", () => {
    expect(formatFileSize(1536 * 1024)).toBe("1,5 MB");
    expect(formatFileSize(840 * 1024)).toBe("840 KB");
    expect(formatFileSize(10)).toBe("1 KB");
  });
});

describe("[IMP-U1-2] estado del paso de columnas = `validateMapping` del server", () => {
  const header = ["Nombre", "Apellido", "Tel 1", "Tel 2", "DNI", "Doc"];
  const m = (fields: (ImportField | null)[]) => ({ header, fields });

  it("sin nombre ni apellido: no está listo y nombra los dos obligatorios", () => {
    const s = mappingState(m([null, null, "phones", "phones", "documentId", null]));
    expect(s.ready).toBe(false);
    expect(s.missingRequired).toEqual(["Nombre", "Apellido"]);
    expect(SETUP_COPY.mappingRequiredMissing(s.missingRequired)).toBe("Falta elegir: Nombre y Apellido.");
  });

  it("un campo de una sola columna repetido marca las DOS columnas; teléfonos en dos columnas vale", () => {
    const fields: (ImportField | null)[] = ["firstName", "lastName", "phones", "phones", "documentId", "documentId"];
    const s = mappingState(m(fields));
    expect(s.ready).toBe(false);
    expect([...s.columnErrors.keys()]).toEqual([4, 5]);
    expect(s.columnErrors.get(4)).toBe(validateMapping(m(fields))[0].message);
    expect(s.columnErrors.has(2)).toBe(false);
  });

  it("listo exactamente cuando el server no tiene errores", () => {
    const fields: (ImportField | null)[] = ["firstName", "lastName", "phones", null, "documentId", null];
    expect(mappingState(m(fields)).ready).toBe(true);
    expect(validateMapping(m(fields))).toEqual([]);
  });

  // CF6d (C-QF-IMP9): la opción de ignorar una columna es «Ignorar columna»; «No importar» es la decisión de una fila.
  it("opciones: «Ignorar columna» primero, obligatorios marcados; valor desconocido = ignorar", () => {
    const opts = mappingOptions(IMPORT_COPY.mappingIgnore);
    expect(opts[0]).toEqual({ value: "", label: "Ignorar columna" });
    expect(opts.find((o) => o.value === "firstName")?.label).toBe("Nombre (obligatorio)");
    expect(opts.find((o) => o.value === "coverage")?.label).toBe("Obra social");
    expect(fieldFromSelect("documentId")).toBe("documentId");
    expect(fieldFromSelect("notes")).toBeNull();
    expect(fieldFromSelect("")).toBeNull();
  });

  it("ejemplos: hasta 3, sin vacíos y cortos; columna sin encabezado = «Columna N»", () => {
    const samples = [["  Ana ", "", "Juan", "Pedro", "Luis"], ["x".repeat(60)]];
    expect(columnSamples(samples, 0)).toEqual(["Ana", "Juan", "Pedro"]);
    expect(columnSamples(samples, 1)[0]).toHaveLength(40);
    expect(columnSamples(null, 0)).toEqual([]);
    expect(columnSamples(samples, 7)).toEqual([]);
    expect(columnTitle("  ", 2)).toBe("Columna 3");
  });
});

describe("[IMP-U1-3] gate de la página (C-IMP2): soporte, sin `tenant.sensitive` y solo lectura no ven la subida", () => {
  it("soporte: su copy y ni siquiera se lee el lote abierto", async () => {
    state.actor = { tenantId: "t1", userId: "u1", support: { id: "s1" } };
    const html = await renderPage();
    expect(text(html)).toContain(IMPORT_ERROR_COPY.support);
    expect(html).toContain("data-import-no-access");
    expect(html).not.toContain('type="file"');
    expect(state.calls).toEqual([]);
  });

  it("sin `tenant.sensitive` (Secretaria, Profesional): «Solo el titular o un co-titular…»", async () => {
    state.caps = new Set(["patients.read", "agenda.operateAll"]);
    const html = await renderPage();
    expect(text(html)).toContain(IMPORT_ERROR_COPY.forbidden);
    expect(html).not.toContain('type="file"');
    expect(html).toContain('href="/pacientes"');
    expect(state.calls).toEqual([]);
  });

  it("INT-W3 (IMP-UP-1): `tenant.sensitive` sin `account.export` (Administrador/a o Profesional con «Configuración») tampoco", async () => {
    state.caps = new Set(["tenant.sensitive", "patients.read"]);
    const html = await renderPage();
    expect(text(html)).toContain(IMPORT_ERROR_COPY.forbidden);
    expect(html).not.toContain('type="file"');
    expect(state.calls).toEqual([]);
  });

  it("consultorio en solo lectura: el copy del modo", async () => {
    state.readOnly = "Tu consultorio está en modo lectura.";
    const html = await renderPage();
    expect(text(html)).toContain("Tu consultorio está en modo lectura.");
    expect(html).not.toContain('type="file"');
  });

  it("si la action igual rechaza (carrera de permisos), se muestra su error y no la subida", async () => {
    state.open = { ok: false, error: IMPORT_ERROR_COPY.forbidden };
    const html = await renderPage();
    expect(text(html)).toContain(IMPORT_ERROR_COPY.forbidden);
    expect(html).not.toContain('type="file"');
  });

  it("titular sin importación abierta: explicación + zona de subida accesible", async () => {
    const html = await renderPage();
    const t = text(html);
    expect(t).toContain(IMPORT_COPY.pageTitle);
    for (const item of SETUP_COPY.how) expect(t).toContain(item.title);
    expect(t).toContain("Completar vacíos");
    expect(t).toContain("7 días");
    expect(html).toMatch(/<input[^>]*type="file"[^>]*>/);
    const input = html.match(/<input[^>]*type="file"[^>]*>/)![0];
    expect(input).toContain(`accept="${esc(IMPORT_FILE_ACCEPT)}"`);
    expect(input).toContain(`aria-label="${SETUP_COPY.dropLabel}"`);
    expect(input).toMatch(/aria-describedby="[^"]+"/);
    // El input tiene su label visible (cara de botón) apuntando a él.
    const id = input.match(/id="([^"]+)"/)![1];
    expect(html).toContain(`for="${id}"`);
    expect(t).toContain(IMPORT_COPY.uploadCta);
    expect(t).toContain(IMPORT_COPY.uploadHint);
    expect(t).toContain(SETUP_COPY.dropTitle);
    expect(state.calls).toEqual(["getOpenPatientImport"]);
  });
});

describe("[IMP-U1-4] importación abierta en borrador: «Retomar» y «Descartar»", () => {
  it("tarjeta con el estado, filas y fechas en hora AR; Retomar lleva a la vista previa por id", async () => {
    state.open = { ok: true, data: { batchId: BATCH, status: "DRAFT", version: 3 } };
    state.summary = summary();
    const html = await renderPage();
    const t = text(html);
    expect(t).toContain(SETUP_COPY.openDraftTitle);
    expect(t).toContain("Borrador");
    expect(t).toContain("6.231 filas");
    expect(t).toContain("pacientes.csv");
    // 23:30 AR del jueves 12 (no el viernes 13 de UTC).
    expect(t).toMatch(/Subido el jueves, 12 de noviembre/);
    expect(t).toContain("23:30");
    expect(t).toMatch(/se borra sola el sábado, 14 de noviembre/);
    expect(html).toContain(`href="/pacientes/importar/${BATCH}"`);
    expect(t).toContain(SETUP_COPY.resume);
    expect(t).toContain(SETUP_COPY.discard);
    expect(html).not.toContain('type="file"');
    expect(state.calls).toEqual(["getOpenPatientImport", `getPatientImportBatch:${BATCH}`]);
  });

  it("si el resumen no se pudo leer, «Retomar» igual (la vista previa muestra el error)", async () => {
    state.open = { ok: true, data: { batchId: BATCH, status: "DRAFT", version: 0 } };
    state.summary = null;
    const html = await renderPage();
    expect(html).toContain(`href="/pacientes/importar/${BATCH}"`);
    expect(text(html)).toContain(SETUP_COPY.openDraftTitle);
  });
});

describe("[IMP-U1-5] COMMITTING y UNDOING se retoman (IMP-UNDO-3) y no se descartan", () => {
  it.each([
    ["COMMITTING", SETUP_COPY.openCommittingTitle, "Importando"],
    ["UNDOING", SETUP_COPY.openUndoingTitle, "Deshaciendo"],
  ])("%s", async (status, title, label) => {
    state.open = { ok: true, data: { batchId: BATCH, status, version: 9 } };
    state.summary = summary({ status: status as ImportBatchSummary["status"] });
    const html = await renderPage();
    const t = text(html);
    expect(t).toContain(title);
    expect(t).toContain(label);
    expect(html).toContain(`href="/pacientes/importar/${BATCH}"`);
    expect(t).not.toContain(SETUP_COPY.discard);
    expect(t).not.toContain("se borra sola");
    expect(openImportView({ status, summary: null }).canDiscard).toBe(false);
  });
});

describe("[IMP-U1-6] borrador que pide columnas: el paso va en la página, sin «Retomar»", () => {
  it("un select por columna con lo guardado, faltantes nombrados y el botón apagado", async () => {
    state.open = { ok: true, data: { batchId: BATCH, status: "DRAFT", version: 3 } };
    state.summary = summary({
      needsMapping: true,
      mapping: { header: ["Col A", "", "Documento"], fields: [null, null, "documentId"] },
      mappingErrors: [{ code: "MISSING_FIRST_NAME", field: "firstName", message: "Elegí la columna del nombre." }],
    });
    const html = await renderPage();
    const t = text(html);
    expect(t).toContain(SETUP_COPY.openMappingTitle);
    expect(t).toContain(IMPORT_COPY.mappingTitle);
    expect(t).toContain("Columna 2");
    expect((html.match(/<select/g) ?? []).length).toBe(3);
    // El tercero arranca en DNI (lo guardado); los otros en «Ignorar columna».
    const selects = html.split("<select").slice(1);
    expect(selects[2]).toMatch(/<option value="documentId" selected="">DNI<\/option>/);
    expect(selects[0]).toMatch(/<option value="" selected="">Ignorar columna<\/option>/);
    expect(t).toContain("Falta elegir: Nombre y Apellido.");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>Guardar columnas y revisar<\/button>/);
    expect(html).not.toContain(`href="/pacientes/importar/${BATCH}"`);
    expect(t).toContain(SETUP_COPY.discard);
  });

  it("columna repetida: el error va en esa columna (aria-invalid + mensaje) y el resto queda limpio", () => {
    const html = wrap(
      <MappingStep
        batchId={BATCH}
        version={1}
        header={["Nombre", "Apellido", "DNI", "Documento"]}
        fields={["firstName", "lastName", "documentId", "documentId"]}
      />,
    );
    expect((html.match(/aria-invalid="true"/g) ?? []).length).toBe(2);
    expect(text(html)).toContain("«DNI» está en 2 columnas: elegí una sola.");
    expect(text(html)).not.toContain("Falta elegir");
  });

  it("listo: el botón se habilita; teléfonos en dos columnas avisa que se puede", () => {
    const html = wrap(
      <MappingStep
        batchId={BATCH}
        version={1}
        header={["Nombre", "Apellido", "Tel", "Cel"]}
        fields={["firstName", "lastName", "phones", "phones"]}
      />,
    );
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Guardar columnas y revisar<\/button>/);
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(text(html)).toContain(SETUP_COPY.mappingMulti);
    expect(text(html)).toContain(SETUP_COPY.mappingReady);
  });
});

describe("[IMP-U1-7] ejemplos por columna solo si llegan, y como mucho 3", () => {
  it("con `samples`: hasta 3 por columna, asociados al select", () => {
    const html = wrap(
      <MappingStep
        batchId={BATCH}
        version={1}
        header={["Nombre", "Apellido"]}
        fields={["firstName", "lastName"]}
        samples={[["Ana", "Juan", "Pedro", "Luis"], []]}
      />,
    );
    expect(text(html)).toContain("Ana · Juan · Pedro");
    expect(text(html)).not.toContain("Luis");
    const sel = html.split("<select")[1];
    expect(sel).toMatch(/aria-describedby="[^"]*-samples"/);
  });

  it("sin `samples` no hay bloque de ejemplos", () => {
    const html = wrap(<MappingStep batchId={BATCH} version={1} header={["Nombre"]} fields={["firstName"]} />);
    expect(text(html)).not.toContain(SETUP_COPY.mappingSamples);
  });
});

describe("[IMP-U1-8] reglas del repo en el fuente", () => {
  const src = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
  const DIR = "components/patients/import/setup/";
  const files = [
    "app/(app)/pacientes/importar/page.tsx",
    `${DIR}upload-panel.tsx`,
    `${DIR}mapping-step.tsx`,
    `${DIR}discard-import-button.tsx`,
    `${DIR}open-import-card.tsx`,
  ];

  it("«Descartar» confirma con useConfirm ANTES de save.run; nada de window.confirm/alert", () => {
    const d = src(`${DIR}discard-import-button.tsx`);
    expect(d.indexOf("await confirm(")).toBeGreaterThan(0);
    expect(d.indexOf("await confirm(")).toBeLessThan(d.indexOf("save.run("));
    for (const f of files) expect(src(f)).not.toMatch(/window\.(confirm|alert)\(|\balert\(/);
  });

  it("escrituras por useSaveAction; las URLs solo llevan el id del lote", () => {
    for (const f of [`${DIR}upload-panel.tsx`, `${DIR}mapping-step.tsx`, `${DIR}discard-import-button.tsx`]) {
      expect(src(f)).toContain("useSaveAction(");
    }
    // Toda URL armada (template con `${…}`) interpola SOLO el id del lote: nunca un nombre, DNI ni nombre de archivo.
    const urls = files.flatMap((f) => src(f).match(/`\/pacientes\/importar\/\$\{[^`]*`/g) ?? []);
    expect(urls.length).toBeGreaterThanOrEqual(3);
    for (const u of urls) expect(u).toMatch(/^`\/pacientes\/importar\/\$\{(open\.|out\.data\.)?batchId\}`$/);
  });

  it("el esqueleto se anuncia y no tiene texto de datos", () => {
    const html = renderToStaticMarkup(<ImportarPacientesLoading />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Cargando la importación de pacientes");
  });
});

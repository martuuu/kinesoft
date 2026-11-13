import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

/**
 * BC1 IMP-UI3 (W3) · Pacientes: lo que el import suma a la lista.
 *
 *  - [IMP-U1] marcas de la fila: «Falta DNI» (sin `documentId`, decisión 4 de Martin / C-IMP4) e «Import deshecho»
 *    (`archivedReason = 'import_undo'`, C-IMP6), con `Tag`, sin anidar interactivos en el link del nombre.
 *  - [IMP-U2] «Filtros avanzados»: «Falta DNI», «Consultorio común», «Importados» con los valores literales de la URL
 *    (`DIRECTORY_IMPORT_FILTER_VALUES`), marcados según la vista y contados en el contador del botón.
 *  - [IMP-U3] barra masiva: «Asignar a…» solo si la página pasa los destinos (`tenant.sensitive`, sin soporte) y fuera
 *    de «Archivados»; copy de la confirmación y del toast.
 *  - [IMP-U4] la página: botón «Importar pacientes» con el mismo gate y los tres filtros cableados a `listPatients`.
 *
 * SSR sin jsdom (como el resto de `tests/unit/render`): se mockean el router y las server actions; nunca los
 * componentes ni las funciones puras bajo test.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patients", () => ({ setPatientArchived: vi.fn(), bulkArchivePatients: vi.fn() }));
vi.mock("@/lib/patients-bulk-assign", () => ({ bulkAssignPatients: vi.fn() }));

import { PatientsList, patientRowFlags } from "@/components/patients/patients-list";
import { AdvancedPatientFilters } from "@/components/patients/advanced-filters";
import {
  BulkActionBar,
  BulkSelectProvider,
  bulkAssignConfirm,
  bulkAssignToast,
  BULK_ASSIGN_COMMON,
} from "@/components/patients/bulk-select";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { modulesFor } from "@/lib/tenant-modules";
import { DIRECTORY_IMPORT_FILTER_VALUES } from "@/lib/patients-list-logic";
import { IMPORT_BADGES } from "@/lib/patient-import/copy";
import type { PatientRow } from "@/lib/patients-types";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const ROOT = join(__dirname, "..", "..");
const PAGE_SRC = readFileSync(join(ROOT, "app/(app)/pacientes/page.tsx"), "utf8");
const CSS = readFileSync(join(ROOT, "components/patients/patients-directory.module.css"), "utf8");

function wrap(node: ReactNode, selected?: string[]) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={Array.from(KINE)} vertical="KINESIOLOGY">
          <BulkSelectProvider initialSelected={selected}>{node}</BulkSelectProvider>
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>,
  );
}

type Row = PatientRow & { archivedReason?: string | null };
function row(over: Partial<Row> = {}): Row {
  return {
    id: "p1",
    firstName: "Juana",
    lastName: "Pérez",
    email: null,
    phone: "1155550000",
    documentId: "30111222",
    dateOfBirth: null,
    notes: null,
    createdAt: new Date("2026-01-01T12:00:00Z"),
    activeProgramTitle: null,
    sessionsTotal: 0,
    sessionsDone: 0,
    activePlans: [],
    lastVisit: null,
    upcomingAt: null,
    obraSocial: "Particular",
    access: "full",
    assignedPractitionerId: null,
    practitionerIds: [],
    activity: "inactive",
    imported: false,
    ...over,
  };
}

/** Pares (abre, cierra) de interactivos anidados: un `<span>` (Tag) adentro del link del nombre no cuenta. */
function nestedInteractive(html: string): string[] {
  const found: string[] = [];
  const stack: string[] = [];
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    const [, close, name, attrs] = m;
    const interactive = (name === "a" && /\shref=/.test(attrs)) || name === "button" || name === "select" || name === "input";
    if (close) {
      if (stack[stack.length - 1] === name) stack.pop();
      continue;
    }
    if (interactive && stack.length > 0) found.push(`${stack.join(">")}>${name}`);
    if (name === "a" && /\shref=/.test(attrs)) stack.push(name);
  }
  return found;
}

describe("[IMP-U1] marcas de la fila", () => {
  it("[IMP-U1-1] sin DNI → «Falta DNI»; el aviso dice «se importó» solo si el import la creó", () => {
    expect(patientRowFlags(row({ documentId: null, imported: true }))).toEqual([
      { key: "missingDni", label: IMPORT_BADGES.missingDni, tone: "sky", hint: IMPORT_BADGES.missingDniHint },
    ]);
    const manual = patientRowFlags(row({ documentId: "" }));
    expect(manual.map((f) => f.label)).toEqual(["Falta DNI"]);
    expect(manual[0].hint).not.toMatch(/import/i);
    expect(patientRowFlags(row())).toEqual([]);
  });

  it("[IMP-U1-2] `archivedReason = 'import_undo'` → «Import deshecho»; otro motivo o ninguno, nada", () => {
    expect(patientRowFlags(row({ archivedReason: "import_undo" })).map((f) => f.label)).toEqual(["Import deshecho"]);
    expect(patientRowFlags(row({ archivedReason: null }))).toEqual([]);
    expect(patientRowFlags(row({ archivedReason: "otro" }))).toEqual([]);
    expect(patientRowFlags(row({ documentId: null, archivedReason: "import_undo" })).map((f) => f.key)).toEqual([
      "importUndone",
      "missingDni",
    ]);
  });

  it("[IMP-U1-3] la lista pinta las marcas con `Tag` en la línea del DNI, también en la fila básica", () => {
    const html = wrap(
      <PatientsList
        rows={[
          row({ id: "a", documentId: null, imported: true }),
          row({ id: "b", archivedReason: "import_undo" }),
          row({ id: "c" }),
          row({ id: "d", access: "basic", documentId: null, phone: null }),
        ]}
        archived={false}
        practitionerNames={{}}
      />,
    );
    expect(html.match(/class="k-tag k-tag-sky">Falta DNI</g)).toHaveLength(2);
    expect(html.match(/>Import deshecho</g)).toHaveLength(1);
    expect(html).toContain(`title="${IMPORT_BADGES.missingDniHint}"`);
    // La fila con DNI sigue con su línea de siempre (sin la variante con marcas).
    expect(html).toContain(">DNI 30111222</div>");
    expect(nestedInteractive(html)).toEqual([]);
  });
});

/** El `<input type="checkbox">` con ese `name` (React ordena los atributos a su manera: `checked` va antes de `value`). */
function checkbox(html: string, name: string): string {
  const m = html.match(new RegExp(`<input type="checkbox" name="${name}"[^>]*/>`));
  expect(m, `no hay casilla ${name}`).not.toBeNull();
  return m![0];
}

describe("[IMP-U2] filtros del import en «Filtros avanzados»", () => {
  it("[IMP-U2-1] tres casillas con el nombre y el valor literales de la URL, sin marcar por default", () => {
    const html = wrap(<AdvancedPatientFilters conditions={[]} preservedParams={{}} current={{ ageMin: "20" }} clinicalRead />);
    for (const [name, value] of Object.entries(DIRECTORY_IMPORT_FILTER_VALUES)) {
      const input = checkbox(html, name);
      expect(input).toContain(`value="${value}"`);
      expect(input).not.toContain("checked");
    }
    expect(html).toContain(">Falta DNI<");
    expect(html).toContain(">Consultorio común<");
    expect(html).toContain(">Importados<");
    expect(html).toContain("Mostrar solo");
  });

  it("[IMP-U2-2] [ZB-8] solo filtros del import: el panel queda cerrado, se ven como chips y el contador los suma", () => {
    const closed = wrap(
      <AdvancedPatientFilters conditions={[]} preservedParams={{}} current={{ missingDni: true, importedOnly: true }} clinicalRead />,
    );
    // ZB-8: a 390 el formulario abierto empujaba la lista ~1.000 px; cerrado, los chips dicen por qué está acotada.
    expect(closed).toMatch(/aria-expanded="false"/);
    expect(closed).not.toContain('name="dni"');
    expect(closed).toMatch(/data-testid="import-flag-chips"[\s\S]*>Falta DNI<[\s\S]*>Importados</);
    expect(closed).not.toMatch(/data-testid="import-flag-chips"[\s\S]*>Consultorio común</);
    expect(closed).toMatch(/Filtros avanzados<span[^>]*>2<\/span>/);

    // Con un filtro del formulario también prendido abre como siempre, con las casillas del import marcadas.
    const html = wrap(
      <AdvancedPatientFilters
        conditions={[]}
        preservedParams={{}}
        current={{ ageMin: "20", missingDni: true, importedOnly: true }}
        clinicalRead
      />,
    );
    expect(html).toMatch(/aria-expanded="true"/);
    expect(html).not.toContain('data-testid="import-flag-chips"');
    expect(checkbox(html, "dni")).toContain('checked=""');
    expect(checkbox(html, "origen")).toContain('checked=""');
    expect(checkbox(html, "asignado")).not.toContain("checked");
    // Contador del botón: 3 activos.
    expect(html).toMatch(/Filtros avanzados<span[^>]*>3<\/span>/);
  });

  it("[IMP-U2-3] la casilla no hereda el 44 px de los campos (la píldora sí llega a 44 en tablet y celular)", () => {
    expect(CSS).toMatch(/\.flagChip input\s*\{[^}]*min-height:\s*0/);
    expect(CSS).toMatch(/@media \(--k-tablet-down\)\s*\{[\s\S]*?\.flagChip\s*\{\s*min-height:\s*44px/);
    expect(CSS).toMatch(/prefers-reduced-motion: reduce[\s\S]*?\.flagChip\s*\{\s*transition:\s*none/);
  });
});

describe("[IMP-U3] «Asignar a…» en la barra masiva", () => {
  const targets = [
    { id: "pr-ana", name: "Ana López" },
    { id: "pr-beto", name: "Beto Ruiz" },
  ];

  it("[IMP-U3-1] con destinos y selección: el botón está; sin destinos o en «Archivados», no", () => {
    const withAssign = wrap(<BulkActionBar assignTo={targets} />, ["p1", "p2"]);
    expect(withAssign).toMatch(/aria-haspopup="menu"[^>]*>Asignar a…/);
    expect(wrap(<BulkActionBar />, ["p1"])).not.toContain("Asignar a…");
    expect(wrap(<BulkActionBar archivedView assignTo={targets} />, ["p1"])).not.toContain("Asignar a…");
    // Sin selección no hay barra (como antes).
    expect(wrap(<BulkActionBar assignTo={targets} />)).toBe("");
  });

  it("[IMP-U3-2] la confirmación nombra cuántos y a quién; «Consultorio común» explica que dejan de auto-asignarse", () => {
    const one = bulkAssignConfirm(1, { id: "pr-ana", name: "Ana López" });
    expect(one.title).toBe("¿Asignar 1 paciente a Ana López?");
    expect(one.confirmLabel).toBe("Asignar");
    const many = bulkAssignConfirm(12, BULK_ASSIGN_COMMON);
    expect(many.title).toBe("¿Pasar 12 pacientes a «Consultorio común»?");
    expect(many.message).toMatch(/sin profesional a cargo/);
    expect(many.message).toMatch(/primer turno/);
    expect(BULK_ASSIGN_COMMON.id).toBeNull();
  });

  it("[IMP-U3-3] toast con lo que cambió de verdad (el server no cuenta los que ya estaban así)", () => {
    expect(bulkAssignToast(0, { id: "pr-ana", name: "Ana López" })).toBe("Ya estaban asignados así");
    expect(bulkAssignToast(1, { id: "pr-ana", name: "Ana López" })).toBe("1 paciente asignado a Ana López");
    expect(bulkAssignToast(7, { id: "pr-ana", name: "Ana López" })).toBe("7 pacientes asignados a Ana López");
    expect(bulkAssignToast(1, BULK_ASSIGN_COMMON)).toBe("1 paciente pasó a «Consultorio común»");
    expect(bulkAssignToast(3, BULK_ASSIGN_COMMON)).toBe("3 pacientes pasaron a «Consultorio común»");
  });

  it("[IMP-U3-4] confirma ANTES de `save.run` y usa `bulkAssignPatients` (ratchet CF5-ZF6 en el archivo real)", () => {
    const src = readFileSync(join(ROOT, "components/patients/bulk-select.tsx"), "utf8");
    const confirmAt = src.indexOf("await confirm(bulkAssignConfirm(");
    const runAt = src.indexOf("save.run(() => bulkAssignPatients(");
    expect(confirmAt).toBeGreaterThan(0);
    expect(runAt).toBeGreaterThan(confirmAt);
    expect(src).not.toMatch(/window\.(confirm|alert)/);
  });
});

describe("[IMP-U4] la página de Pacientes", () => {
  it("[IMP-U4-1] «Importar pacientes» (link secundario a /pacientes/importar) solo para Titular/co-titular (IMP-UP-1) y sin soporte", () => {
    expect(PAGE_SRC).toMatch(/const canSensitive = caps\.has\("tenant\.sensitive"\) && !actor\.support;/);
    // INT-W3 (IMP-UP-1): el botón usa el MISMO predicado que las actions (`canImportPatients`: + `account.export`).
    expect(PAGE_SRC).toMatch(/const canImport = canSensitive && canImportPatients\(caps\);/);
    // BC1 ZG: `\s+` entre props, porque el link pasó a varias líneas al sumarle `directory.headerTap` (44 px táctil).
    expect(PAGE_SRC).toMatch(/\{canImport && \(\s*<ButtonLink\s+href="\/pacientes\/importar"\s+variant="ghost"/);
    expect(PAGE_SRC).toContain("Importar pacientes");
  });

  it("[IMP-U4-2] los tres filtros salen de `parseDirectoryImportFilters` y llegan a `listPatients`, al estado arrastrado y al vacío", () => {
    expect(PAGE_SRC).toContain("parseDirectoryImportFilters(searchParams)");
    expect(PAGE_SRC).toMatch(/listPatients\(\{[\s\S]*?\.\.\.importFilters,[\s\S]*?\}\)/);
    expect(PAGE_SRC).toMatch(/dni: importFilters\.missingDni \? DIRECTORY_IMPORT_FILTER_VALUES\.dni : undefined/);
    expect(PAGE_SRC).toMatch(/filtered=\{Boolean\([^)]*importFilterOn/);
  });

  it("[IMP-U4-3] la barra recibe los destinos solo con el gate y fuera de «Archivados»", () => {
    expect(PAGE_SRC).toMatch(/assignTo=\{filter === "archived" \? undefined : assignTargets\}/);
    expect(PAGE_SRC).toMatch(/const assignTargets = canSensitive/);
  });
});

import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffendersByKind, loadScanFiles, LOAD_KINDS } from "../helpers/load-scan";

const FILES = [
  "app/(app)/pacientes/page.tsx",
  // Para `pageWithoutLoading`: el escáner busca el esqueleto en la lista que recibe.
  "app/(app)/pacientes/loading.tsx",
  "components/patients/bulk-select.tsx",
  "components/patients/advanced-filters.tsx",
  "components/patients/insurer-filter-select.tsx",
  "components/patients/patient-row-actions.tsx",
  "components/patients/new-patient-drawer.tsx",
];

describe("[GA-LOAD-PAC1-1] Pacientes sin huecos de carga", () => {
  it("los siete contadores en cero en los archivos de LOAD-PAC1", () => {
    const by = loadOffendersByKind(loadScanFiles(FILES));
    const all = LOAD_KINDS.flatMap((k) => by[k]);
    expect(all, formatLoadOffenders(all)).toEqual([]);
  });
});

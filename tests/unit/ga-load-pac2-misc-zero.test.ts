/**
 * GA · LOAD-PAC2 + LOAD-MISC (§38, ola W2 del bloque LOAD, corrida 5; relevamiento
 * `.docs/plannings-claude/ga-load0-relevamiento.md` §6) · el import de pacientes (mapear, subir, descartar, reporte),
 * compartir ejercicios, evoluciones, Caja (filtro), la descarga de Reportes, las fichas (respaldo y formulario), el
 * escritorio de la sala y el aviso de ventanas del portal quedan en CERO en los siete ratchets del estado de carga.
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const PAC2 = [
  "components/patients/import/setup/mapping-step.tsx",
  "components/patients/import/setup/upload-panel.tsx",
  "components/patients/import/commit/discard-button.tsx",
  "components/patients/import/commit/batch-panels.tsx",
  "components/patients/profile/exercise-share-ways.tsx",
  "components/patients/profile/views/evoluciones-view.tsx",
] as const;

const MISC = [
  "components/caja/caja-view.tsx",
  "app/(app)/reportes/page.tsx",
  // El escáner de `pageWithoutLoading` busca el esqueleto en la lista: sin este, la página contaría «sin loading.tsx».
  "app/(app)/reportes/loading.tsx",
  "components/fichas/backup-setup.tsx",
  "components/fichas/ficha-form.tsx",
  "components/sala/desk/desk-actions.tsx",
  "components/dashboard/portal-windows-notice.tsx",
] as const;

describe("[GA-LOAD-PAC2-1] import, compartir ejercicios y evoluciones sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(PAC2));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

describe("[GA-LOAD-MISC1] caja, reportes, fichas, sala y aviso del portal sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(MISC));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

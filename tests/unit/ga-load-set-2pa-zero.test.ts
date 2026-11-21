/**
 * GA SET-2PA (corrida 7, ola 2; C-SET10.5) · los archivos de «Mi perfil, diagnósticos y respaldo» (2-P) y de «Avisos y
 * menú Vista» (2-A) quedan en CERO en los siete ratchets del estado de carga. Antes había dos casos en `fichas-panel`
 * (renombrar y reintentar sin `busy`) y uno en `push-device-card` (§0.7 del diseño).
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "components/configuracion/panels/mi-perfil-panel.tsx",
  "components/configuracion/panels/license-section.tsx",
  "components/configuracion/panels/fichas-panel.tsx",
  "components/configuracion/panels/export-panel.tsx",
  "components/configuracion/panels/diagnosticos-panel.tsx",
  "components/configuracion/panels/avisos-panel.tsx",
  "components/configuracion/panels/push-device-card.tsx",
  "components/agenda/view-options-panel.tsx",
] as const;

describe("[GA-SET-2PA-LOAD] Mi perfil, Diagnósticos, Respaldo, Avisos y el menú Vista sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

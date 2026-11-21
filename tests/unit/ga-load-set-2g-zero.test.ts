/**
 * GA SET-2GE (corrida 7, ola 2; C-SET10.5 y §0.7 del diseño) · «Datos, horarios y turnero» y «Equipo y ayuda»: los
 * archivos de esta sesión quedan en CERO en los siete ratchets del estado de carga (`tests/helpers/load-scan.ts`). Son
 * los paneles que componen Datos del consultorio, Horarios y reglas, Turnero y portal y Acceso a la historia clínica
 * (`general-panel`), y los de Usuarios y permisos, la custodia, Mensajes con soporte y Accesos de soporte.
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "components/configuracion/panels/general-panel.tsx",
  "components/configuracion/panels/users-panel.tsx",
  "components/configuracion/panels/custody-transfer-card.tsx",
  "components/configuracion/panels/support-messages-panel.tsx",
  "components/configuracion/panels/support-access-panel.tsx",
] as const;

describe("[GA-SET-2G-LOAD] General, Usuarios, custodia y soporte sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

/**
 * GA SET-2L (corrida 7, ola 2; C-SET10.5 y §0.7 del diseño) · «Carga en lo que nadie más toca»: los archivos de
 * Configuración que ninguna otra mudanza de SET-2 abre quedan en CERO en los siete ratchets del estado de carga. Antes
 * había 10 casos: 4 en `insurers-panel`, 2 en `rooms-section` y uno en `payer-picker`, `plan-change-drawer` y
 * `whatsapp-panel` (`actionWithoutBusy`: el botón de una acción sin `busy`), más un `rawRouterNav` en
 * `billing-subscription-section` (navegar con el router pelado, sin la barra de navegación).
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "components/configuracion/panels/insurers-panel.tsx",
  "components/configuracion/panels/rooms-section.tsx",
  "components/configuracion/catalog/payer-picker.tsx",
  "components/configuracion/panels/plan-change-drawer.tsx",
  "components/configuracion/panels/billing-subscription-section.tsx",
  "components/configuracion/panels/whatsapp-panel.tsx",
  "components/configuracion/panels/plan-usage-panel.tsx",
] as const;

describe("[GA-SET-2L-LOAD] Obras sociales, Salas, Plan y uso, Facturación y WhatsApp sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

describe("[GA-SET-2L-1] Plan y uso: sin la fila «Turnos online», con el enlace al hogar `turnero.consultorio`", () => {
  it("el panel enlaza a `turnero#funciones` y ya no usa la clave vieja ni muestra el estado", async () => {
    const { readFileSync } = await import("node:fs");
    const { linksOf, stripComments } = await import("../helpers/single-home");
    const code = stripComments(readFileSync("components/configuracion/panels/plan-usage-panel.tsx", "utf8"));
    expect(code).not.toContain('PATH_HINTS["general#funciones"]');
    expect(code).toContain('PATH_HINTS["turnero#funciones"]');
    expect(code).not.toMatch(/"Activos"|"Apagados"|publicBookingEnabled/);
    expect(linksOf("turnero.consultorio").some((l) => l.startsWith("components/configuracion/panels/plan-usage-panel.tsx:"))).toBe(true);
  });
});

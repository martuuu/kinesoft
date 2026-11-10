/**
 * [CF5-U] Ratchets del guardado en cero para los archivos de CF5-U (equipo, pagos y plan; diseño UX §1e/§2): ningún
 * `start*(async` sin `try` (un throw ahí tira la pantalla a «Algo salió mal» en el React canary de Next) y ningún botón
 * principal deshabilitado mientras guarda sin `busy`. Lista propia de la sesión: nadie edita una compartida.
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";

const P = "components/configuracion/panels/";
export const CF5_U_FILES = [
  "users-panel.tsx",
  "users-co-owner-logic.ts",
  "billing-panel.tsx",
  "billing-subscription-section.tsx",
  "plan-change-drawer.tsx",
  "plan-tab.tsx",
  "plan-usage-panel.tsx",
  "receipt-upload-drawer.tsx",
  "my-mp-panel.tsx",
  "clinic-mp-account-card.tsx",
  "online-payments-panel.tsx",
  "whatsapp-panel.tsx",
  "whatsapp-signup.ts",
  "users-actions-logic.ts",
  "use-tracked-confirm.ts",
].map((f) => P + f);

describe("[CF5-U4] ratchets del guardado en cero", () => {
  it("equipo, facturación, plan, Mercado Pago, cobros online y WhatsApp", () => {
    const off = saveOffenders(loadScanFiles(CF5_U_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

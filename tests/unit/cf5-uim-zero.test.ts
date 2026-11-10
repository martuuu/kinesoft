/**
 * [CF5-UIM] Ratchets del guardado en cero para los archivos de UIM (brief CF5, E3; diseño UX §1e): ningún
 * `start*(async` sin `try` (un throw ahí tira la pantalla a «Algo salió mal» en el React canary de Next) y ningún botón
 * principal deshabilitado mientras guarda sin `busy`. Cada sesión deja SUS archivos en cero con su propio test, así nadie
 * edita una lista compartida (`tests/helpers/save-scan.ts`).
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "@/tests/helpers/save-scan";

const UIM_FILES = [
  "components/payments/impute-charge-drawer.tsx",
  "components/payments/use-refund-charge.tsx",
  "components/payments/patient-links-list.tsx",
  "components/payments/booking-money-section.tsx",
  "components/patients/profile/views/facturacion-view.tsx",
  "components/cobros/cobros-client.tsx",
  "components/cobros/cobros-row.tsx",
] as const;

describe("[CF5-UIM] ratchets del guardado", () => {
  it("[CF5-UIM-Z] los archivos de UIM quedan en cero (unguardedTransitions + primaryActionWithoutBusy)", () => {
    const off = saveOffenders(loadScanFiles(UIM_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

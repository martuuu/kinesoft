/**
 * CF5-UIB (§32, E3) · los archivos de UIB quedan en cero para los dos ratchets del guardado (`unguardedTransitions`,
 * `primaryActionWithoutBusy`): toda escritura pasa por `useSaveAction` y cada botón principal que se deshabilita
 * mientras guarda lleva `busy`. Lista propia de la sesión (nadie edita una compartida).
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";

const UIB_FILES = [
  "components/agenda/booking-modal/block-mode.tsx",
  "components/agenda/day-lock/day-lock-dialog.tsx",
  "components/configuracion/panels/practitioners/exceptions-editor.tsx",
  "components/schedule/payment-holds-warning.tsx",
];

describe("[CF5-UIB9] ratchets del guardado en cero", () => {
  it("block-mode, candado del día, excepciones y el aviso de reservas en pasarela", () => {
    const off = saveOffenders(loadScanFiles(UIB_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

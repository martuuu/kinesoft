/**
 * CF5-V (§32, diseño UX §2 «CF5-V») · los archivos de marca, sitio, fichas, avisos y soporte de Configuración quedan
 * en cero para los dos ratchets del guardado (`unguardedTransitions`, `primaryActionWithoutBusy`): toda escritura pasa
 * por `useSaveAction` y cada botón principal que se deshabilita mientras guarda lleva `busy`. Lista propia de la
 * sesión (nadie edita una compartida).
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";

const P = "components/configuracion/panels/";
const CF5_V_FILES = [
  "practice-asset-field.tsx",
  "fichas-panel.tsx",
  "fichas-settings-copy.ts",
  "fichas-settings-logic.ts",
  "mis-fichas-logic.ts",
  "license-section.tsx",
  "photo-section.tsx",
  "site-panel.tsx",
  "directory-panel.tsx",
  "avisos-panel.tsx",
  "avisos-logic.ts",
  "push-device-card.tsx",
  "support-messages-panel.tsx",
  "support-access-panel.tsx",
  "support-draft-logic.ts",
].map((f) => P + f);

describe("[CF5-V3] ratchets del guardado en cero", () => {
  it("logo, fichas, matrícula, foto, sitio, directorio, avisos y soporte", () => {
    const off = saveOffenders(loadScanFiles(CF5_V_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

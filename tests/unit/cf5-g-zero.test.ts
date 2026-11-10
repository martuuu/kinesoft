/**
 * [CF5-G4] (§32, diseño UX §5) · los archivos de CF5-G (Configuración: General y los catálogos) quedan en cero para los
 * dos ratchets del guardado (`unguardedTransitions`, `primaryActionWithoutBusy`): toda escritura pasa por
 * `useSaveAction` y cada botón principal que se apaga mientras guarda lleva `busy`. Lista propia de la sesión (nadie
 * edita una compartida).
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";

export const CF5_G_FILES = [
  "components/configuracion/panels/general-panel.tsx",
  "components/configuracion/panels/insurers-panel.tsx",
  "components/configuracion/panels/services-panel.tsx",
  "components/configuracion/panels/diagnosticos-panel.tsx",
  "components/configuracion/panels/locations-panel.tsx",
  "components/configuracion/panels/rooms-section.tsx",
  "components/configuracion/panels/export-panel.tsx",
  "components/configuracion/panels/catalog-save-copy.ts",
];

describe("[CF5-G4] ratchets del guardado en cero", () => {
  it("General, obras sociales, servicios, diagnósticos, sedes, salas y exportar", () => {
    const off = saveOffenders(loadScanFiles(CF5_G_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });

  it("ningún `useTransition` quedó en esos archivos (todo pasa por el hook)", () => {
    // Se mira el uso (`useTransition()`) y el import, no la palabra: los comentarios la nombran para explicar el cambio.
    for (const f of loadScanFiles(CF5_G_FILES)) {
      expect(f.text, f.rel).not.toMatch(/\buseTransition\(/);
      expect(f.text, f.rel).not.toMatch(/import\s*\{[^}]*\buseTransition\b[^}]*\}\s*from\s*"react"/);
    }
  });
});

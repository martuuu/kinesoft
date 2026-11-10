/**
 * [CF5-ZF2] Ratchets del guardado en cero para los archivos que tocó ZF2 (brief CF5, E3; diseño UX §1e): ningún
 * `start*(async` sin `try` y ningún botón principal deshabilitado mientras guarda sin `busy`. Lista propia de la sesión
 * (nadie edita una compartida). Los de UIM y UIB siguen en sus propios tests.
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "@/tests/helpers/save-scan";

const ZF2_FILES = [
  "components/ui/drawer.tsx",
  "hooks/use-save-action.ts",
  "components/ui/path-hint-link.tsx",
  "components/configuracion/config-tab-nav.tsx",
  "components/configuracion/configuracion-client.tsx",
] as const;

describe("[CF5-ZF2] ratchets del guardado", () => {
  it("[CF5-ZF2-Z] drawer, hook del guardado y navegación de Configuración quedan en cero", () => {
    const off = saveOffenders(loadScanFiles(ZF2_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

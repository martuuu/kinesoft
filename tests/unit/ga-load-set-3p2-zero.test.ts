/**
 * GA SET-3P (corrida 7, ola 3; C-SET24 y §0.7 del diseño) · «Mis datos en <consultorio>» sin deuda de carga: la page del
 * consultorio, el contacto y `profile-change-form.tsx` quedan en CERO en los siete ratchets del estado de carga. El caso
 * que había era uno (`actionWithoutBusy`): el `Submit` del form de «Pedir un cambio de datos» se deshabilitaba con
 * `aria-disabled` mientras la action volaba, sin `busy` (sin la A4 ni `aria-busy`). El archivo está huérfano desde PP-W4
 * (`cf6d-orphans`), pero el ratchet lo cuenta igual: se arregla en vez de escaparlo.
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "app/(portal)/portal/c/[slug]/perfil/page.tsx",
  "components/portal/profile/clinic-contact.tsx",
  "components/portal/profile-change-form.tsx",
  // 3-P1: las dos pantallas del hub que se juntan en «Mi cuenta».
  "app/(portal)/portal/(hub)/perfil/page.tsx",
  "app/(portal)/portal/(hub)/ajustes/page.tsx",
  // Los `loading.tsx` que heredan (el escáner arma el conjunto con los archivos de la lista).
  "app/(portal)/portal/(hub)/loading.tsx",
  "app/(portal)/portal/c/[slug]/loading.tsx",
] as const;

describe("[GA-SET-3P2-LOAD] Mis datos (consultorio) y Mi cuenta (hub) sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

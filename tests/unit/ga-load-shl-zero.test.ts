/**
 * GA · LOAD-SHL (§38, ola W2 del bloque LOAD; relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §6) · las
 * piezas del shell (barra superior, seguridad de la cuenta, paleta, campana y mini calendario) quedan en CERO en los
 * siete ratchets del estado de carga. Viajan en todas las rutas del workspace: un botón sin `busy` o un `router.push`
 * crudo acá se nota en toda la app.
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "components/account/security-settings.tsx",
  "components/account/two-factor-challenge.tsx",
  "components/account/verify-access-form.tsx",
  "components/global/command-palette.tsx",
  "components/dashboard/notifications-bell.tsx",
  "components/dashboard/mini-calendar.tsx",
] as const;

describe("[GA-LOAD-SHL1] piezas del shell sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

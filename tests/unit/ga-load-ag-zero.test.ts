/**
 * GA · LOAD-AG (§38, ola W2 del bloque LOAD; relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §2 y §6) ·
 * la agenda queda en CERO en los siete ratchets del estado de carga. Es la pantalla crítica de la Secretaría: las
 * flechas de semana, la vista y los filtros (`go()`) eran `router.push` sin transición y la grilla quedaba congelada
 * sin señal hasta que el server respondía (§2.a).
 */
import { describe, expect, it } from "vitest";
import { formatLoadOffenders, loadOffenders, loadScanFiles } from "../helpers/load-scan";

const FILES = [
  "components/agenda/agenda-client.tsx",
  "components/agenda/booking-drawer/index.tsx",
  "components/agenda/booking-modal/multi-section.tsx",
  "components/agenda/booking-drawer/collect-form.tsx",
  "components/agenda/occupancy/occupancy-view.tsx",
  "components/sala/desk/reception-desk.tsx",
] as const;

describe("[GA-LOAD-AG1] agenda sin deuda de carga", () => {
  it("los siete contadores están en cero", () => {
    const list = loadOffenders(loadScanFiles(FILES));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});

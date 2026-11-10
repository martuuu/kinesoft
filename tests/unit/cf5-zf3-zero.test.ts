/**
 * [CF5-ZF3] Ratchets del guardado en cero para los archivos del Inicio que tocó ZF3 (revisor ZB, ZB-3/5/10/11): ningún
 * `start*(async` sin `try` (un throw ahí tira Inicio a «Algo salió mal» en el React canary de Next) y ningún botón
 * principal deshabilitado mientras guarda sin `busy`. Mismo molde que `cf5-uim-zero.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { formatOffenders, loadScanFiles, saveOffenders } from "@/tests/helpers/save-scan";

const ZF3_FILES = [
  "components/dashboard/cash-today-card.tsx",
  "components/dashboard/mini-calendar.tsx",
  "components/dashboard/notifications-bell.tsx",
  "components/dashboard/notifications-panel.tsx",
  "components/dashboard/pin-kpi-button.tsx",
  "components/dashboard/pin-kpi-modal.tsx",
  "components/dashboard/recent-patient-menu.tsx",
  "components/dashboard/recent-patients.tsx",
  "components/dashboard/revenue-card.tsx",
  "components/dashboard/sessions-chart.tsx",
  "components/screens/dashboard-screen.tsx",
  "components/global/settings-modal.tsx",
  "components/global/profile-menu.tsx",
] as const;

describe("[CF5-ZF3] ratchets del guardado", () => {
  it("[CF5-ZF3-Z] los archivos del Inicio quedan en cero (unguardedTransitions + primaryActionWithoutBusy)", () => {
    const off = saveOffenders(loadScanFiles(ZF3_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

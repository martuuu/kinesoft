/**
 * [AUS-ZF2-*] BC3 · Z · ZF2 (fixer de UI): lo que ZB / ZA / AUS-PERF le pasaron a la UI y no tiene un test propio en
 * otra suite. Puro + render estático (el repo no tiene DOM en vitest). `[AUS-ZF2-1]` vive en `aus-u4.test.tsx` (sección
 * del cargo) y `[AUS-ZF2-6]` en `aus-4bu-ui.test.tsx` (modal de la OS).
 *
 *  - [AUS-ZF2-2] ZB-5 / ZB-20: Recepción «Por cobrar» cuenta los cargos por ausencia (una vez por paciente).
 *  - [AUS-ZF2-3] ZB-5: /sala «Por cobrar» (panel y carril) con los cargos; nunca «$ 0».
 *  - [AUS-ZF2-4] ZB-4 / ZB-22: después de «Cancelar igual», qué quedó y dónde pagar (portal) o quién avisa (invitado).
 *  - [AUS-ZF2-5] AUS-U2-H1: `useOptionalConfirm` sin provider = null (sin try/catch ni eslint-disable en el chip).
 *  - [AUS-ZF2-7] AUS-PERF-1/2: /planes sin `booking-insurer-paid-logic`; Configuración con `windowDuration` aparte.
 *  - [AUS-ZF2-8] ZB-15 / ZB-16: copy de Reportes y opciones cortas de la seña.
 * Fechas con offset AR explícito: no dependen de la TZ del host.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import {
  receptionOwedSummary,
  receptionOwes,
  receptionOwesAny,
  sectionFeeDebtCents,
} from "@/components/agenda/reception/reception-collect";
import type { FeeDueMap } from "@/components/agenda/reception/fee-due-chip";
import { FEE_CASH_KIND, cashFeeOnly, cashRowCents, cashWithFees } from "@/components/sala/desk/desk-fee-cash";
import { cashEntries, deskEntries, deskViewer } from "@/lib/reception-desk-state";
import { GO_TO_PAYMENTS, manageTexts } from "@/components/portal/clinic/booking-manage-texts";
import { SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import type { CancelDecision } from "@/lib/portal-self-service-types";
import { ConfirmProvider, useOptionalConfirm } from "@/components/ui/confirm-dialog";
import { REPORTS_PLUS_COPY } from "@/components/reportes/report-view-logic";
import { BOOKING_POLICY_UI_COPY } from "@/components/configuracion/panels/mi-agenda-logic";
import { formatARS } from "@/lib/format";
import { feeRowTitle } from "@/components/portal/payments/payments-logic";

const ROOT = join(__dirname, "..", "..", "..");
const DAY = "2026-11-14";
const at = (h: string) => new Date(`${DAY}T${h}:00-03:00`).toISOString();
const NOW = new Date(`${DAY}T10:42:00-03:00`);

function dto(id: string, over: Partial<BookingDTO> = {}): BookingDTO {
  return {
    id,
    scheduledFor: at("09:00"),
    durationMin: 45,
    status: "CONFIRMED",
    serviceId: "s",
    serviceName: "Kinesiología",
    serviceColor: "#3d74b5",
    practitionerId: "p1",
    patientId: `pat-${id}`,
    patientName: `Paciente ${id}`,
    patientCondition: null,
    obraSocial: "Particular",
    copagoCents: 600_000,
    updatedAt: at("08:00"),
    notes: null,
    title: null,
    description: null,
    patientAccess: "full",
    arrivedAt: null,
    attendingAt: null,
    calledAt: null,
    paymentStatus: "UNPAID",
    ...over,
  } as BookingDTO;
}

const SECRETARIA = { all: true, practitionerId: null };

describe("[AUS-ZF2-2] Recepción: «Por cobrar» cuenta los cargos por ausencia (ZB-5 / AUS-E2E-H3)", () => {
  // «a» debe copago; «aus» es un Ausente sin copago que debe un cargo de $ 5.000; «aus2» es el mismo paciente con otro
  // turno del día (el cargo suma UNA vez); «nada» no debe.
  const rows = [
    dto("a", { status: "COMPLETED" }),
    dto("aus", { status: "NO_SHOW", patientId: "pat-x" }),
    dto("aus2", { status: "NO_SHOW", patientId: "pat-x", scheduledFor: at("09:45") }),
    dto("nada", { status: "COMPLETED", paymentStatus: "PAID", copagoPaymentMethod: "CASH" }),
  ];
  const dues: FeeDueMap = new Map([["pat-x", { owedCents: 500_000, count: 1 }]]);

  it("sin deudas, igual que antes de BC3; con deudas, la fila del cargo entra y suma una vez por paciente", () => {
    expect(receptionOwedSummary(SECRETARIA, rows)).toEqual({ count: 1, cents: 600_000 });
    expect(receptionOwedSummary(SECRETARIA, rows, dues)).toEqual({ count: 3, cents: 600_000 + 500_000 });
    expect(rows.map((r) => receptionOwesAny(SECRETARIA, r, dues))).toEqual([true, true, true, false]);
    // El copago sigue con su criterio (el Ausente no debe copago).
    expect(receptionOwes(SECRETARIA, rows[1])).toBe(false);
    // Sin cobro: nada (las deudas ni se piden).
    expect(receptionOwedSummary(null, rows, dues)).toEqual({ count: 0, cents: 0 });
    expect(receptionOwesAny(null, rows[1], dues)).toBe(false);
  });

  it("ZB-20: la cabecera de la sección plegada suma lo que deben sus pacientes (una vez por paciente)", () => {
    expect(sectionFeeDebtCents(rows, dues)).toBe(500_000);
    expect(sectionFeeDebtCents(rows, new Map())).toBe(0);
    expect(sectionFeeDebtCents([dto("g", { patientId: null })], dues)).toBe(0);
  });
});

describe("[AUS-ZF2-3] /sala: «Por cobrar» del panel y del carril con los cargos (ZB-5)", () => {
  const viewer = deskViewer(null, ["agenda.reception", "agenda.operateAll", "billing.collect"]);
  const rows = [
    dto("a", { status: "COMPLETED" }),
    dto("aus", { status: "NO_SHOW", patientId: "pat-x", scheduledFor: at("08:00") }),
    dto("cancel", { status: "CANCELLED", patientId: "pat-y", scheduledFor: at("08:30") }),
  ];
  const es = deskEntries(rows, NOW, viewer);
  const dues: FeeDueMap = new Map([
    ["pat-x", { owedCents: 500_000, count: 1 }],
    ["pat-y", { owedCents: 200_000, count: 1 }],
  ]);

  it("sin deudas = `cashEntries` de siempre; con deudas, el Ausente entra (en orden) y suma; el cancelado no", () => {
    expect(cashWithFees(es, viewer, new Map())).toEqual(cashEntries(es, viewer));
    const c = cashWithFees(es, viewer, dues);
    expect(c.entries.map((e) => e.row.id)).toEqual(["aus", "a"]);
    expect(c.totalCents).toBe(600_000 + 500_000);
    // Quien no cobra: como antes.
    const pro = deskViewer("p1", ["agenda.reception"]);
    expect(cashWithFees(deskEntries(rows, NOW, pro), pro, dues).entries).toEqual([]);
  });

  it("el monto de la fila nunca es «$ 0»: la del cargo dice lo que debe y su rótulo; la acción es el chip", () => {
    expect(cashRowCents(rows[0], dues)).toBe(600_000);
    expect(cashRowCents(rows[1], dues)).toBe(500_000);
    expect(cashFeeOnly(rows[1], dues)).toBe(true);
    expect(cashFeeOnly(rows[0], dues)).toBe(false);
    expect(FEE_CASH_KIND).toBe("Cargo por ausencia");
  });

  it("las dos caras usan el mismo helper y el chip en táctil mide 44 px (ZB-21)", () => {
    for (const f of ["components/sala/desk/desk-list.tsx", "components/sala/desk/desk-flow.tsx"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, f).toMatch(/cashWithFees\(/);
      expect(src, f).toContain("@media (pointer: coarse) { button.dl-fee { min-height: 44px; } }");
    }
  });
});

describe("[AUS-ZF2-4] portal: después de «Cancelar igual» (ZB-4 / ZB-22, AUS-UP-H4)", () => {
  const forfeit = (feeOwedCents: number, forfeitCents = 300_000): CancelDecision =>
    ({
      mode: "forfeit",
      forfeitCents,
      feeCents: forfeitCents + feeOwedCents,
      feeOwedCents,
      lines: [`Perdés la seña de ${formatARS(forfeitCents)}.`, ...(feeOwedCents > 0 ? [`Se te cobra un cargo de ${formatARS(feeOwedCents)}.`] : [])],
      confirmLabel: "Cancelar igual",
    }) as unknown as CancelDecision;

  it("con cuenta: dice el cargo que quedó y lleva a Pagos", () => {
    const t = manageTexts(forfeit(200_000), "Consultorio", { paymentsHref: "/portal/c/x/pagos" });
    // Sin el «Cancelaste el turno…» (lo dice el bloque del cancelado de la page): lo que sigue de la copy única.
    const full = SELF_SERVICE_COPY.cancelled.forfeit({ forfeitCents: 300_000, feeOwedCents: 200_000 }, true);
    expect(full.startsWith(SELF_SERVICE_COPY.cancelled.noMoney)).toBe(true);
    expect(t.cancelledForfeit).toBe(full.slice(SELF_SERVICE_COPY.cancelled.noMoney.length).trim());
    expect(t.cancelledForfeit).toContain(formatARS(200_000));
    expect(t.cancelledForfeit).not.toContain("Cancelaste");
    expect(t.paymentsHref).toBe("/portal/c/x/pagos");
    expect(t.goToPayments).toBe(GO_TO_PAYMENTS);
    expect(t.cancelBody).not.toContain(SELF_SERVICE_COPY.forfeitSheet.guestPay);
  });

  it("invitado: sin Pagos; la hoja y el resultado le dicen que el consultorio le avisa cómo pagar", () => {
    const t = manageTexts(forfeit(200_000), "Consultorio");
    expect(SELF_SERVICE_COPY.cancelled.forfeit({ forfeitCents: 300_000, feeOwedCents: 200_000 }, false)).toContain(t.cancelledForfeit!);
    expect(t.cancelledForfeit).toContain(formatARS(200_000));
    expect(t.paymentsHref).toBeNull();
    expect(t.cancelBody).toContain(SELF_SERVICE_COPY.forfeitSheet.guestPay);
  });

  it("solo seña (sin cargo): «La seña … no se devuelve», sin link a Pagos; fuera de `forfeit`, nada nuevo", () => {
    const t = manageTexts(forfeit(0), "Consultorio", { paymentsHref: "/portal/c/x/pagos" });
    expect(t.cancelledForfeit).toContain(formatARS(300_000));
    expect(t.paymentsHref).toBeNull();
    const plain = manageTexts({ mode: "cancel" } as unknown as CancelDecision, "Consultorio", { paymentsHref: "/p" });
    expect(plain.cancelledForfeit).toBeNull();
    expect(plain.paymentsHref).toBeNull();
  });
});

describe("[AUS-ZF2-5] `useOptionalConfirm` (AUS-U2-H1 / W3-REV-14)", () => {
  function Probe() {
    const c = useOptionalConfirm();
    return <span>{c ? "con" : "sin"}</span>;
  }
  it("sin provider devuelve null (Recepción y /sala sueltas contestan «No cobrar»); con provider, la función", () => {
    expect(renderToStaticMarkup(<Probe />)).toBe("<span>sin</span>");
    expect(renderToStaticMarkup(
      <ConfirmProvider>
        <Probe />
      </ConfirmProvider>
    )).toContain("<span>con</span>");
    const chip = readFileSync(join(ROOT, "components/agenda/reception/fee-due-chip.tsx"), "utf8");
    expect(chip).toContain("useOptionalConfirm()");
    expect(chip).not.toMatch(/rules-of-hooks/);
  });
});

describe("[AUS-ZF2-7] bundle: los arreglos de AUS-PERF-1/2 no vuelven", () => {
  it("/planes no importa `booking-insurer-paid-logic`; Configuración toma `windowDuration` de su archivo aparte", () => {
    const groups = readFileSync(join(ROOT, "components/planes/plan-booking-groups.ts"), "utf8");
    expect(groups).not.toMatch(/from "@\/lib\/booking-insurer-paid-logic"/);
    for (const f of ["components/configuracion/panels/absence-fee-card.tsx", "components/configuracion/panels/mi-agenda-logic.ts"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, f).toContain('import { windowDuration } from "@/lib/window-duration";');
      expect(src, f).not.toMatch(/windowDuration[^;]*from "@\/lib\/portal-self-service-copy"/);
    }
  });
});

describe("[AUS-ZF2-8] copy (ZB-15 / ZB-16)", () => {
  it("Reportes: la tardía es «con menos anticipación» y los pendientes aclaran la seña; seña con opciones cortas", () => {
    expect(REPORTS_PLUS_COPY.lateHint).toBe("Canceladas con menos anticipación que el plazo de cada profesional.");
    expect(REPORTS_PLUS_COPY.feesPendingHint).toMatch(/sin lo que ya cubrió la seña\.$/);
    expect(BOOKING_POLICY_UI_COPY.depositModeOptional).toBe("Opcional");
    expect(BOOKING_POLICY_UI_COPY.depositModeRequired).toBe("Obligatoria");
    expect(BOOKING_POLICY_UI_COPY.depositModeOptionalHint).toMatch(/elige pagar ahora/);
  });
});

describe("[AUS-ZF2-11] portal › Pagos: el título de la fila del cargo es el turno (ZB-14)", () => {
  it("«Turno del …» arriba (el tipo va abajo); un concepto con otra forma queda tal cual", () => {
    expect(feeRowTitle("Cargo por ausencia del turno del lun 9/11 10:30")).toBe("Turno del lun 9/11 10:30");
    expect(feeRowTitle("Otra cosa")).toBe("Otra cosa");
  });
});

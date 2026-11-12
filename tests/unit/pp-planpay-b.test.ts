/**
 * [PP-PLANPAY-b U] Reparto del pago del plan (P5 del gate, diseño `pp-design-planpay.md` §10.5) en la liquidación PURA de
 * la caja (`settleRevenueShares` / `projectCajaForScope` / `cashTodayFrom`, `lib/caja-logic.ts`). Sin base: los grupos
 * los arma la SQL (`collectedLedgerInTx`), que prueba `tests/integration/pp-planpay-b.test.ts`.
 *
 *   U1  cuenta del responsable A, sesiones de A y de B: caja una vez en A; B recibe «A transferir»; % de quien atendió.
 *   U2  cuenta del consultorio: fila «Consultorio», sin «A transferir» de A (P5-b); la regla de B sobre lo suyo.
 *   U3  el pago del plan no se reparte por la fuente `online` aunque el grupo traiga regla (cinturón de P5).
 *   U4  proyecciones: `desk` conserva el pago del plan que se liquida; `own` solo la fila del actor.
 *   U5  sin pagos del plan la salida es la de siempre (sin campos nuevos: los `toEqual` de CF2 no cambian).
 *   U6  identidad: Σ caja de pagos del plan = Σ realizado + (por realizar al cierre − al inicio); Σ neto = Σ bruto.
 */
import { describe, expect, it } from "vitest";
import { cashTodayFrom, projectCajaForScope, settleRevenueShares } from "@/lib/caja-logic";
import { CAJA_CLINIC_ROW_ID, type CollectedGroup, type PlanLedger, type PlanRealizedGroup } from "@/lib/caja-types";

const A = { id: "pr_a", name: "Ana A." };
const B = { id: "pr_b", name: "Beto B." };
const C = { id: "pr_c", name: "Caro C." };
const DAY = "2026-11-10";

function cash(who: { id: string; name: string }, cents: number, o: Partial<CollectedGroup> = {}): CollectedGroup {
  return {
    practitionerId: who.id,
    practitionerName: who.name,
    source: "online",
    method: "MERCADO_PAGO",
    dayKey: DAY,
    amountCents: cents,
    count: 1,
    ruleId: null,
    receiverPractitionerId: null,
    receiverName: null,
    shareBps: null,
    appliesManual: null,
    appliesOnline: null,
    appliesInsurer: null,
    ...o,
  };
}

function realized(
  who: { id: string; name: string },
  account: { id: string; name: string },
  cents: number,
  rule?: { to: { id: string; name: string }; bps: number }
): PlanRealizedGroup {
  return {
    practitionerId: who.id,
    practitionerName: who.name,
    accountRowId: account.id,
    accountRowName: account.name,
    dayKey: DAY,
    amountCents: cents,
    count: 1,
    ruleId: rule ? `rule_${who.id}` : null,
    receiverPractitionerId: rule?.to.id ?? null,
    receiverName: rule?.to.name ?? null,
    shareBps: rule?.bps ?? null,
    appliesOnline: rule ? true : null,
  };
}

const rowOf = (r: ReturnType<typeof settleRevenueShares>, id: string) => r.rows.find((x) => x.practitionerId === id)!;

describe("[PP-PLANPAY-b U] reparto del pago del plan (P5)", () => {
  it("[PP-PLANPAY-b U1] cuenta de A: caja una vez en A; B recibe lo suyo («A transferir»); A destina su % solo de lo que atendió", () => {
    const plan: PlanLedger = {
      realized: [realized(A, A, 100_000, { to: B, bps: 1000 }), realized(B, A, 100_000)],
      pending: [{ accountRowId: A.id, accountRowName: A.name, startCents: 0, endCents: 200_000 }],
    };
    const r = settleRevenueShares([cash(A, 400_000, { planPayment: true })], [], plan);
    const a = rowOf(r, A.id);
    const b = rowOf(r, B.id);
    expect(a).toMatchObject({ gross: 400_000, bySource: { online: 400_000 }, given: 110_000, net: 290_000 });
    expect(a).toMatchObject({ planCollectedCents: 400_000, planRealizedCents: 100_000, planPendingCents: 200_000 });
    expect(a.planPendingStartCents).toBeUndefined(); // 0 = ausente
    expect(a.givenTo).toEqual([
      {
        practitionerId: B.id,
        practitionerName: B.name,
        cents: 110_000,
        bySource: { manual: 0, online: 10_000, insurer: 0 },
        plan: { cents: 100_000, account: "practitioner" },
      },
    ]);
    expect(b).toMatchObject({ gross: 0, received: 110_000, net: 110_000, planRealizedCents: 100_000 });
    expect(b.receivedFrom).toEqual([
      { practitionerId: A.id, practitionerName: A.name, cents: 110_000, bySource: { manual: 0, online: 10_000, insurer: 0 }, plan: { cents: 100_000, account: "practitioner" } },
    ]);
    expect(r.totals).toMatchObject({ gross: 400_000, net: 400_000, planCollectedCents: 400_000, planRealizedCents: 200_000, planPendingCents: 200_000 });
  });

  it("[PP-PLANPAY-b U2] cuenta del consultorio: fila «Consultorio», sin «A transferir» entre profesionales; B destina su % (P5-e)", () => {
    const clinic = { id: CAJA_CLINIC_ROW_ID, name: "Consultorio" };
    const plan: PlanLedger = {
      realized: [realized(B, clinic, 100_000, { to: C, bps: 2000 })],
      pending: [{ accountRowId: clinic.id, accountRowName: clinic.name, startCents: 0, endCents: 300_000 }],
    };
    const r = settleRevenueShares([cash(clinic, 400_000, { planPayment: true })], [{ practitionerId: A.id, practitionerName: A.name }], plan);
    const k = rowOf(r, CAJA_CLINIC_ROW_ID);
    expect(k).toMatchObject({ practitionerName: "Consultorio", gross: 400_000, given: 100_000, net: 300_000, planPendingCents: 300_000 });
    expect(k.givenTo).toEqual([
      { practitionerId: B.id, practitionerName: B.name, cents: 100_000, bySource: { manual: 0, online: 0, insurer: 0 }, plan: { cents: 100_000, account: "clinic" } },
    ]);
    // El responsable (A) no cobró ni transfiere nada.
    expect(rowOf(r, A.id)).toMatchObject({ gross: 0, given: 0, received: 0, net: 0 });
    const b = rowOf(r, B.id);
    expect(b).toMatchObject({ received: 100_000, given: 20_000, net: 80_000 });
    expect(b.receivedFrom[0].plan).toEqual({ cents: 100_000, account: "clinic" });
    expect(rowOf(r, C.id)).toMatchObject({ received: 20_000, net: 20_000 });
    expect(r.totals.net).toBe(r.totals.gross);
  });

  it("[PP-PLANPAY-b U3] un pago del plan NO se reparte por la fuente online aunque el grupo traiga la regla de A", () => {
    const g = cash(A, 400_000, { planPayment: true, ruleId: "r1", receiverPractitionerId: B.id, receiverName: B.name, shareBps: 5000, appliesOnline: true });
    const r = settleRevenueShares([g, cash(A, 100_000, { ruleId: "r1", receiverPractitionerId: B.id, receiverName: B.name, shareBps: 5000, appliesOnline: true })]);
    // Solo el cobro de turno (100.000) se reparte: 50 %.
    expect(rowOf(r, A.id)).toMatchObject({ gross: 500_000, given: 50_000, planCollectedCents: 400_000 });
    expect(rowOf(r, B.id)).toMatchObject({ received: 50_000 });
  });

  it("[PP-PLANPAY-b U4] desk conserva lo que se liquida del plan; own deja solo la fila del actor (sin el bruto de A)", () => {
    const plan: PlanLedger = { realized: [realized(B, A, 100_000)], pending: [] };
    const all = settleRevenueShares([cash(A, 400_000, { planPayment: true })], [], plan);
    const desk = projectCajaForScope(all, { kind: "desk" });
    expect(rowOf(desk, A.id)).toMatchObject({ given: 100_000, net: 300_000 });
    expect(rowOf(desk, B.id)).toMatchObject({ received: 100_000, net: 100_000 });
    const own = projectCajaForScope(all, { kind: "own", practitionerId: B.id });
    expect(own.rows.map((x) => x.practitionerId)).toEqual([B.id]);
    expect(own.totals).toMatchObject({ gross: 0, received: 100_000, planRealizedCents: 100_000 });
    expect(own.totals.planCollectedCents).toBeUndefined();
    // «Cobrado hoy» del Inicio (desk): la misma liquidación.
    const today = cashTodayFrom([cash(A, 400_000, { planPayment: true })], new Date("2026-11-10T15:00:00Z"), plan);
    expect(today.totalCents).toBe(400_000);
    expect(today.rows.find((x) => x.practitionerId === A.id)).toMatchObject({ grossCents: 400_000, givenCents: 100_000, netCents: 300_000 });
    expect(today.rows.find((x) => x.practitionerId === B.id)).toMatchObject({ receivedCents: 100_000, netCents: 100_000 });
  });

  it("[PP-PLANPAY-b U5] sin pagos del plan: misma salida que antes, sin campos nuevos", () => {
    const g = cash(A, 100_000, { ruleId: "r1", receiverPractitionerId: B.id, receiverName: B.name, shareBps: 2000, appliesOnline: true });
    const r = settleRevenueShares([g]);
    expect(rowOf(r, A.id)).toEqual({
      practitionerId: A.id,
      practitionerName: A.name,
      bySource: { manual: 0, online: 100_000, insurer: 0 },
      gross: 100_000,
      count: 1,
      countBySource: { manual: 0, online: 1, insurer: 0 },
      given: 20_000,
      givenTo: [{ practitionerId: B.id, practitionerName: B.name, cents: 20_000, bySource: { manual: 0, online: 20_000, insurer: 0 } }],
      received: 0,
      receivedFrom: [],
      net: 80_000,
    });
    expect(Object.keys(r.totals).sort()).toEqual(["bySource", "count", "given", "gross", "net", "received"]);
  });

  it("[PP-PLANPAY-b U6] identidad del período: caja del plan = realizado + Δ por realizar; Σ neto = Σ bruto", () => {
    const plan: PlanLedger = {
      // Del pago de este período (A) y de uno anterior (cuenta del consultorio).
      realized: [realized(B, A, 150_000), realized(A, A, 50_000), realized(C, { id: CAJA_CLINIC_ROW_ID, name: "Consultorio" }, 80_000)],
      pending: [
        { accountRowId: A.id, accountRowName: A.name, startCents: 0, endCents: 100_000 },
        { accountRowId: CAJA_CLINIC_ROW_ID, accountRowName: "Consultorio", startCents: 80_000, endCents: 0 },
      ],
    };
    const r = settleRevenueShares([cash(A, 300_000, { planPayment: true }), cash(B, 70_000)], [], plan);
    const t = r.totals;
    expect(t.planCollectedCents).toBe(300_000);
    expect(t.planCollectedCents).toBe((t.planRealizedCents ?? 0) + (t.planPendingCents ?? 0) - (t.planPendingStartCents ?? 0));
    expect(t.net).toBe(t.gross);
  });
});

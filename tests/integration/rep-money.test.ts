/**
 * [REP-P] Reportes · bloque (a) «Ingresos y caja» (BC1 · W2, sesión REP-Q1; diseño `bc-design-rep.md` (a), C-REP2 y C-REP7).
 * Corre en los 3 roles (`test:integration` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS, como prod; `:service`) y con
 * TZ=UTC.
 *
 * Símbolos REALES: `loadReportMoneyBlock` (`lib/reports/money-internal.ts`) contra el fixture a mano de la Caja
 * (`tests/helpers/caja-fixture.ts`, montos literales calculados a mano); la paridad, contra `collectedGroupsInTx`
 * (`lib/caja-internal.ts`) y `getRevenue` → `revenueAmountsInTx` (`lib/dashboard.ts`, el widget de Ingresos). El alcance
 * sale de `reportScopeFor` con las caps reales del miembro. Se mockean solo la sesión de Supabase y `next/cache` (setup)
 * y se cuenta con el query counter (`@/lib/db` instrumentado, nada más).
 *
 *   [REP-P1] Consultorio: Σ líneas = Σ `collectedGroupsInTx` = `revenueAmountsInTx` (por fuente); señas / pagos online
 *            partidos por el tipo del cobro (literales); reparto, medios y serie de Caja tal cual; el anterior.
 *   [REP-P2] Por profesional: el `?pro` de la Titular y el alcance `own` del Profesional dan lo mismo, y = Ingresos de
 *            ese profesional (`getRevenue` como él) = sus grupos de Caja.
 *   [REP-P3] Alcance y presupuesto: el Profesional solo ve lo suyo (ningún monto de colegas en el payload); Secretaria,
 *            soporte y caps vacías → `null` sin consultar nada; `?pro` ajeno se ignora; 1 tx y ≤ 4 sentencias.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import type { PrismaClient } from "@prisma/client";
import { measure } from "@/tests/helpers/query-counter";
import { getRevenue } from "@/lib/dashboard";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { SUPPORT_CAPS, type Capability } from "@/lib/capabilities";
import { methodBreakdown } from "@/lib/caja-logic";
import type { CajaRosterEntry, CollectedGroup } from "@/lib/caja-types";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import type { ReportMoneyBlock, ReportPeriod, ReportScope } from "@/lib/reports/report-types";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { seedCajaFixture, type CajaFixture, type CajaFixtureWho } from "@/tests/helpers/caja-fixture";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { addStaff, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const NOW = ar("2026-10-20T18:00:00");
const MONTH = "2026-10";

/** Literales del fixture (a mano): las dos señas DEPOSIT del junior ($1.500 + $1.000) y el resto de su online. */
const DEPOSITS_CENTS = 150_000 + 100_000;
/** Link FREE $999,99 + FULL $2.500 + `Payment` legado $3.000 (el reintegrado y el impago no suman). */
const PAYMENTS_CENTS = 99_999 + 250_000 + 300_000;

function numbersIn(v: unknown, out = new Set<number>()): Set<number> {
  if (typeof v === "number") out.add(v);
  else if (Array.isArray(v)) for (const x of v) numbersIn(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) numbersIn(x, out);
  return out;
}

const sumOf = (gs: readonly CollectedGroup[], s?: CollectedGroup["source"]) =>
  gs.filter((g) => !s || g.source === s).reduce((a, g) => a + g.amountCents, 0);
const linesSum = (b: ReportMoneyBlock) => b.lines.onlineDeposits + b.lines.onlinePayments + b.lines.inClinic + b.lines.insurer;

describe.skipIf(!RUN)("[REP-P] Reportes · bloque (a) Ingresos y caja", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let fx: CajaFixture;
  let secretaria: { userId: string };
  let facturacion: { userId: string };
  let monthPeriod: ReportPeriod;
  let dayPeriod: ReportPeriod;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    fx = await seedCajaFixture(T, { now: NOW, db });
    // El otro consultorio tiene LA MISMA caja: cualquier fuga se ve como el doble.
    await seedCajaFixture(O, { now: NOW, db });
    secretaria = await addStaff(db, T, "ASSISTANT");
    facturacion = await addStaff(db, T, "BILLING");
    monthPeriod = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, fx.dayKey);
    // Rango de un día (D): el anterior es Y, que en el fixture tiene cobros (el mes anterior está vacío).
    dayPeriod = reportPeriodFor({ period: "rango", date: null, from: fx.dayKey, to: fx.dayKey, pro: null }, fx.dayKey);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    asAnonymous();
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  const teamIds = () => Object.values(fx.practitioners).map((p) => p.practitionerId);
  const roster = (): CajaRosterEntry[] =>
    Object.values(fx.practitioners).map((p) => ({ practitionerId: p.practitionerId, practitionerName: p.name }));

  async function scopeOf(userId: string, pro: string | null = null): Promise<ReportScope> {
    asUser(userId);
    const actor = await getActor();
    const caps: ReadonlySet<Capability> = await memberCapabilitiesForActor(actor);
    return reportScopeFor({ caps, practitionerId: actor.practitionerId, support: !!actor.support }, { requestedPro: pro, teamPractitionerIds: teamIds() });
  }

  async function money(scope: ReportScope, period: ReportPeriod = monthPeriod): Promise<ReportMoneyBlock | null> {
    const r = await loadReportMoneyBlock({ tenantId: T.tenantId, scope, period, roster: roster() });
    if (r === null) return null;
    if (!r.ok) throw new Error(`bloque roto: ${r.reason}`);
    return r.data;
  }

  function cajaGroups(range: { start: Date; end: Date }) {
    return runWithRls(T.tenantId, (tx) => collectedGroupsInTx(tx, T.tenantId, range, { includeInsurer: true }));
  }

  async function revenueAs(userId: string) {
    asUser(userId);
    const rev = await getRevenue("month");
    if (!rev.ok) throw new Error(rev.error);
    return rev.data;
  }

  it("[REP-P1] consultorio: Σ líneas = Σ collectedGroupsInTx = revenueAmountsInTx; señas/pagos por tipo; Caja tal cual", async () => {
    const groups = await cajaGroups(monthPeriod);
    const rev = await revenueAs(T.userId);
    const exp = fx.expected.month[MONTH];
    for (const who of [T.userId, facturacion.userId]) {
      const scope = await scopeOf(who);
      expect(scope.money.kind).toBe("tenant");
      const b = (await money(scope))!;
      expect(b.scope).toBe("tenant");
      // Líneas: la partición del online es literal; consultorio y OS = Caja = Ingresos.
      expect(b.lines).toEqual({
        onlineDeposits: DEPOSITS_CENTS,
        onlinePayments: PAYMENTS_CENTS,
        inClinic: exp.revenue.manualCents,
        insurer: exp.revenue.insurerCents,
      });
      expect(b.lines.onlineDeposits + b.lines.onlinePayments).toBe(exp.revenue.onlineCents);
      // C-REP2: Σ(a) = collectedGroupsInTx = revenueAmountsInTx, fuente por fuente.
      expect({ manual: b.lines.inClinic, online: b.lines.onlineDeposits + b.lines.onlinePayments, insurer: b.lines.insurer }).toEqual({
        manual: sumOf(groups, "manual"),
        online: sumOf(groups, "online"),
        insurer: sumOf(groups, "insurer"),
      });
      expect([b.lines.inClinic, b.lines.onlineDeposits + b.lines.onlinePayments, b.lines.insurer]).toEqual([
        rev.manualCents,
        rev.mpCents,
        rev.insurerCents,
      ]);
      expect(b.total.current).toBe(linesSum(b));
      expect(b.total.current).toBe(sumOf(groups));
      // El mes anterior (septiembre) no tiene cobros.
      expect(b.total).toMatchObject({ previous: 0, delta: b.total.current, deltaPct: null });
      // Reparto de Caja tal cual: filas = liquidación a mano del fixture (+ el roster en $0), Σ neto = Σ bruto.
      const byId = new Map(b.byPractitioner.map((r) => [r.practitionerId, r]));
      for (const r of exp.tenant.rows) {
        expect(byId.get(r.practitionerId)).toMatchObject({
          bySource: r.bySource,
          grossCents: r.gross,
          givenCents: r.given,
          receivedCents: r.received,
          netCents: r.net,
          count: r.count,
        });
      }
      expect(b.byPractitioner.reduce((a, r) => a + r.grossCents, 0)).toBe(b.total.current);
      expect(b.byPractitioner.reduce((a, r) => a + r.netCents, 0)).toBe(b.total.current);
      // Medios = `methodBreakdown` de Caja (y = el literal del fixture).
      expect(b.methods).toEqual(methodBreakdown(groups));
      // (El fixture no trae medios del Mes: `/caja` los muestra solo en Día.) Lo online entra por Mercado Pago.
      expect(b.methods.find((x) => x.method === "MERCADO_PAGO")?.cents).toBe(DEPOSITS_CENTS + PAYMENTS_CENTS);
      // Serie por día (31 ≤ 62): Y y D con su plata, el resto en 0, Σ = total.
      expect(b.granularity).toBe("day");
      expect(b.series).toHaveLength(31);
      expect(b.series.reduce((a, p) => a + p.value, 0)).toBe(b.total.current);
      expect(b.series.find((p) => p.key === fx.dayKey)!.value).toBe(fx.expected.day[fx.dayKey].tenant.totals.gross);
      expect(b.series.find((p) => p.key === fx.prevDayKey)!.value).toBe(fx.expected.day[fx.prevDayKey].tenant.totals.gross);
    }
    // Anterior de igual largo: el rango de un día (D) se compara contra Y.
    const d = (await money(await scopeOf(T.userId), dayPeriod))!;
    expect(d.total).toMatchObject({
      current: fx.expected.day[fx.dayKey].tenant.totals.gross,
      previous: fx.expected.day[fx.prevDayKey].tenant.totals.gross,
    });
    expect(d.lines.onlineDeposits).toBe(DEPOSITS_CENTS);
    expect(d.total.current).toBe(sumOf(await cajaGroups(dayPeriod)));
  });

  it("[REP-P2] por profesional: ?pro de la Titular = alcance own = Ingresos del profesional = sus grupos de Caja", async () => {
    const groups = await cajaGroups(monthPeriod);
    for (const who of ["junior", "other", "principal"] as const satisfies readonly CajaFixtureWho[]) {
      const p = fx.practitioners[who];
      const mine = groups.filter((g) => g.practitionerId === p.practitionerId);
      const filtered = (await money(await scopeOf(T.userId, p.practitionerId)))!;
      expect([who, filtered.scope]).toEqual([who, "tenant"]);
      expect([who, filtered.lines.inClinic, filtered.lines.onlineDeposits + filtered.lines.onlinePayments, filtered.lines.insurer]).toEqual([
        who,
        sumOf(mine, "manual"),
        sumOf(mine, "online"),
        sumOf(mine, "insurer"),
      ]);
      expect([who, filtered.total.current]).toEqual([who, sumOf(mine)]);
      expect(filtered.byPractitioner.map((r) => r.practitionerId)).toEqual([p.practitionerId]);
      expect(filtered.methods).toEqual(methodBreakdown(mine));
      expect(filtered.series.reduce((a, s) => a + s.value, 0)).toBe(filtered.total.current);
      if (who === "principal") continue; // es la Titular: su Ingresos es el del consultorio

      // El Profesional (own) ve exactamente lo mismo que la Titular filtrando por él, y = su widget de Ingresos.
      const scope = await scopeOf(p.userId);
      expect(scope.money).toEqual({ kind: "own", practitionerId: p.practitionerId });
      const own = (await money(scope))!;
      expect(own.scope).toBe("own");
      expect({ ...own, scope: "tenant" }).toEqual(filtered);
      const rev = await revenueAs(p.userId);
      expect([who, own.lines.inClinic, own.lines.onlineDeposits + own.lines.onlinePayments, own.lines.insurer]).toEqual([
        who,
        rev.manualCents,
        rev.mpCents,
        rev.insurerCents,
      ]);
    }
    // Literales: las señas y los pagos online son todos del junior (la carga es inmutable aunque el turno pase a C).
    const j = (await money(await scopeOf(fx.practitioners.junior.userId)))!;
    expect([j.lines.onlineDeposits, j.lines.onlinePayments]).toEqual([DEPOSITS_CENTS, PAYMENTS_CENTS]);
    const jRow = fx.expected.month[MONTH].tenant.rows.find((r) => r.practitionerId === fx.practitioners.junior.practitionerId)!;
    expect(j.byPractitioner).toEqual([
      expect.objectContaining({ practitionerId: jRow.practitionerId, grossCents: jRow.gross, givenCents: jRow.given, netCents: jRow.net }),
    ]);
    const c = (await money(await scopeOf(fx.practitioners.other.userId)))!;
    expect([c.lines.onlineDeposits, c.lines.onlinePayments]).toEqual([0, 0]);
  });

  it("[REP-P3] alcance: el Profesional solo lo suyo; Secretaria, soporte y caps vacías → null sin consultar; ≤ 4 sentencias", async () => {
    const tenant = (await money(await scopeOf(T.userId)))!;
    const P = tenant.byPractitioner.find((r) => r.practitionerId === fx.practitioners.principal.practitionerId)!;
    expect(P.grossCents).toBeGreaterThan(0);

    // Profesional: ninguna fila ni monto de colegas en lo que viaja (el bruto y el neto de la Titular no aparecen).
    const j = (await money(await scopeOf(fx.practitioners.junior.userId)))!;
    expect(j.byPractitioner.map((r) => r.practitionerId)).toEqual([fx.practitioners.junior.practitionerId]);
    const nums = numbersIn(j);
    expect([nums.has(P.grossCents), nums.has(P.netCents), nums.has(tenant.total.current)]).toEqual([false, false, false]);

    // Sin plata: Secretaria, soporte, caps vacías → null, sin abrir transacción.
    const none: ReportScope[] = [
      await scopeOf(secretaria.userId),
      reportScopeFor({ caps: SUPPORT_CAPS, practitionerId: null, support: true }, { requestedPro: null, teamPractitionerIds: teamIds() }),
      reportScopeFor({ caps: new Set(), practitionerId: null, support: false }, { requestedPro: null, teamPractitionerIds: teamIds() }),
    ];
    for (const scope of none) {
      expect(scope.money.kind).toBe("none");
      const { result, m } = await measure(() => loadReportMoneyBlock({ tenantId: T.tenantId, scope, period: monthPeriod }));
      expect(result).toBeNull();
      expect([m.transactions, m.statements]).toEqual([0, 0]);
    }

    // `?pro` de otro consultorio (o tipeado) no abre nada: es el consultorio entero.
    const foreign = (await money(await scopeOf(T.userId, O.practitionerId)))!;
    expect(foreign.total.current).toBe(tenant.total.current);

    // Presupuesto (C-REP7): 1 tx y ≤ 4 sentencias (timeout + período + anterior + señas), en equipo y en own.
    for (const scope of [await scopeOf(T.userId), await scopeOf(T.userId, fx.practitioners.junior.practitionerId), await scopeOf(fx.practitioners.junior.userId)]) {
      const { result, m } = await measure(() => loadReportMoneyBlock({ tenantId: T.tenantId, scope, period: monthPeriod, roster: roster() }));
      expect(result).toMatchObject({ ok: true });
      expect(m.transactions).toBe(1);
      expect(m.statements).toBeLessThanOrEqual(4);
    }
  });
});

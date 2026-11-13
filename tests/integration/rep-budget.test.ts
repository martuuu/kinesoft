/**
 * [REP-B1] · BC1 Reportes · presupuesto (C-REP7: «≤ 5 tx por página, ≤ 4 sentencias por bloque, `SET LOCAL
 * statement_timeout = '5s'`, sin `unstable_cache`»). Sesión REP-T (W3). Corre en los 3 roles (`test:integration` =
 * `kinesoft_app` con RLS; `:owner` = BYPASSRLS, como prod; `:service`) y con TZ=UTC.
 *
 * Precedente: `pf2-dashboard-budget.test.ts`. Se mide con `tests/helpers/query-counter.ts` (los clientes de `@/lib/db`
 * con un listener de `query`; NADA del código bajo test se reemplaza).
 *
 * Qué es «la página» acá: la página `/reportes` es de REP-U (W3, en paralelo) y arma su carga en el server component;
 * no hay un loader exportado que se pueda llamar desde un test. `reportPage()` de abajo encadena LO MISMO que dejó
 * escrito INT-W2 para W3 (`bc1-handoffs.md` «Para W3 · Reportes»): `getActor` → caps → `listPractitioners()` (los ids
 * del equipo para `?pro` y el `roster` de los nombres, REP-Q2-2) → `parseReportSearchParams` → `reportPeriodFor` →
 * `reportScopeFor` → los CUATRO `load*Block` en paralelo. Si la página agrega una lectura con tx propia, el gate la
 * tiene que sumar acá (o el E2E de REP-U la ve).
 *
 * Presupuesto por bloque: «≤ 4 sentencias» se cumple TAL CUAL en (a), (c) y (d) (`SET LOCAL` + 3). El (b) reusa el motor
 * de disponibilidad (`loadAvailabilityInputs(rangesOnly)`, las mismas 6-7 sentencias del Mes) y su techo total es 11
 * (10 con `roster`, `[REP-Q5]`): REP-Q2-2 (decisión abierta, default de W2) lo lee como «lo PROPIO del bloque ≤ 4 + el
 * motor tal cual». Acá eso se mide sin suponer el número del motor: se cuenta el motor solo, con los mismos parámetros, y
 * se exige (b) − motor ≤ 4.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { listPractitioners } from "@/lib/bookings";
import { displayMemberName } from "@/lib/display-name";
import { toARDateKey } from "@/lib/datetime-ar";
import { runWithRls } from "@/lib/rls";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { parseReportSearchParams, reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportPatientsBlock } from "@/lib/reports/patients-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import type { ReportPeriod, ReportScope } from "@/lib/reports/report-types";
import type { CajaRosterEntry } from "@/lib/caja-types";
import { measure } from "@/tests/helpers/query-counter";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import {
  addInsurer,
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const NOW = ar("2026-10-20T18:00:00");

/** C-REP7. */
const MAX_PAGE_TX = 5;
const MAX_BLOCK_STATEMENTS = 4;

describe.skipIf(!RUN)("[REP-B1] Reportes · ≤ 5 tx por página y ≤ 4 sentencias por bloque (C-REP7)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  let desk: string;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    pro = await addPractitioner(db, T, "PRACTITIONER");
    desk = (await addStaff(db, T, "ASSISTANT")).userId;
    // Un poco de todo para que ninguna sentencia salga en vacío: cobros, ausencias, por cobrar, OS sin liquidar y una
    // franja semanal (el motor del bloque (b) lee plantillas).
    const loc = (await db.location.create({ data: { tenantId: T.tenantId, name: "Sede", isPrimary: true }, select: { id: true } })).id;
    const insurerId = await addInsurer(db, T, { name: `OS Budget ${uniqueSuffix()}`, fixedFeeCents: 3000 });
    for (const [i, pid] of [T.practitionerId, pro.practitionerId].entries()) {
      const patientId = await addPatient(db, T, { phone: `11555000${i}` });
      await db.coverage.create({ data: { patientId, insurer: "OS Budget", insurerId } });
      const day = (d: number, h = 10) => ar(`2026-10-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00`);
      const mk = (at: Date, data: Record<string, unknown>) =>
        db.booking.create({
          data: {
            tenantId: T.tenantId,
            patientId,
            practitionerId: pid,
            serviceId: T.serviceId,
            scheduledFor: at,
            durationMin: 45,
            idempotencyKey: randomUUID(),
            status: "COMPLETED",
            ...data,
          },
        });
      await mk(day(5 + i), { copagoCents: 2000, paymentStatus: "PAID", copagoPaidAt: day(5 + i, 11), copagoPaymentMethod: "CASH", copagoCollectedById: T.userId });
      await mk(day(7 + i), { status: "NO_SHOW" });
      await mk(day(9 + i), { status: "NO_SHOW" });
      await mk(day(12 + i), { copagoCents: 1500 });
      await mk(day(14 + i), {});
      await db.practitionerSchedule.create({
        data: { tenantId: T.tenantId, practitionerId: pid, locationId: loc, dow: 1, startMin: 9 * 60, endMin: 13 * 60 },
      });
    }
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    usePassthroughUnstableCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    asAnonymous();
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  /** La carga de `/reportes` (ver cabecera), con el `listPractitioners` en frío (cache en pass-through). */
  async function reportPage(sp: Record<string, string> = {}) {
    const actor = await getActor();
    const caps = await memberCapabilitiesForActor(actor);
    const team = await listPractitioners();
    const roster: CajaRosterEntry[] = team.map((p) => ({ practitionerId: p.id, practitionerName: displayMemberName(p.user?.fullName) }));
    const params = parseReportSearchParams(sp);
    const period = reportPeriodFor(params, toARDateKey(new Date()));
    const scope = reportScopeFor(
      { caps, practitionerId: actor.practitionerId, support: !!actor.support },
      { requestedPro: params.pro, teamPractitionerIds: team.map((p) => p.id) }
    );
    const base = { tenantId: actor.tenantId, scope, period };
    const [money, bookings, patients, receivables] = await Promise.all([
      loadReportMoneyBlock({ ...base, roster }),
      loadReportBookingsBlock({ ...base, now: new Date(), roster }),
      loadReportPatientsBlock({ ...base, now: new Date() }),
      loadReportReceivablesBlock({ tenantId: actor.tenantId, scope, now: new Date() }),
    ]);
    return { scope, period, roster, money, bookings, patients, receivables };
  }

  const people = () =>
    [
      ["Titular (plata del consultorio)", T.userId, {}],
      ["Titular con ?pro", T.userId, { pro: pro.practitionerId }],
      ["Titular, año", T.userId, { periodo: "anio", fecha: "2026-01" }],
      ["Profesional (own + consultorio)", pro.userId, {}],
      ["Secretaria (sin plata)", desk, {}],
    ] as const;

  it("[REP-B1] la página ≤ 5 tx en frío y cada bloque ≤ 4 sentencias (el (b): lo propio, sin el motor)", async () => {
    for (const [label, userId, sp] of people()) {
      asUser(userId);
      const { result, m } = await measure(() => reportPage(sp));
      // Todos los bloques que el alcance ve, sanos (un `{ ok: false }` haría pasar el presupuesto de mentira).
      for (const [name, r] of Object.entries({ money: result.money, bookings: result.bookings, patients: result.patients, receivables: result.receivables })) {
        if (r !== null) expect([label, name, r.ok]).toEqual([label, name, true]);
      }
      expect(m.transactions, `${label}: ${m.transactions} tx / ${m.statements} sentencias`).toBeLessThanOrEqual(MAX_PAGE_TX);

      // Bloque por bloque, cada uno solo (una tx cada uno, o ninguna si el alcance no lo ve).
      const { scope, period, roster } = result;
      const base = { tenantId: T.tenantId, scope, period };
      const one = async (name: string, fn: () => Promise<unknown>) => {
        const r = await measure(fn);
        if (r.result !== null) expect([label, name, r.m.transactions]).toEqual([label, name, 1]);
        else expect([label, name, r.m.transactions, r.m.statements]).toEqual([label, name, 0, 0]);
        return r.m;
      };
      const money = await one("money", () => loadReportMoneyBlock({ ...base, roster }));
      const patients = await one("patients", () => loadReportPatientsBlock({ ...base, now: new Date() }));
      const receivables = await one("receivables", () => loadReportReceivablesBlock({ tenantId: T.tenantId, scope, now: new Date() }));
      for (const [name, mm] of [["money", money], ["patients", patients], ["receivables", receivables]] as const) {
        expect([label, name, mm.statements <= MAX_BLOCK_STATEMENTS], `${label} ${name}: ${mm.statements}`).toEqual([label, name, true]);
      }
      const bookings = await one("bookings", () => loadReportBookingsBlock({ ...base, now: new Date(), roster }));
      const motor = await motorStatements(scope, period);
      expect(
        [label, bookings.statements - motor <= MAX_BLOCK_STATEMENTS],
        `${label} bookings: ${bookings.statements} sentencias, ${motor} del motor`
      ).toEqual([label, true]);
    }
  });

  /** Sentencias del motor de disponibilidad con los parámetros que usa el bloque (b) (`rangesOnly`, `?pro`). */
  async function motorStatements(scope: ReportScope, period: ReportPeriod): Promise<number> {
    const sqlPro = scope.operations.kind === "team" ? scope.operations.practitionerId : null;
    if (scope.operations.kind === "none") return 0;
    const { m } = await measure(() =>
      runWithRls(T.tenantId, (tx) =>
        loadAvailabilityInputs(tx, {
          tenantId: T.tenantId,
          from: period.fromKey,
          to: period.toKey,
          rangesOnly: true,
          ...(sqlPro ? { practitionerIds: [sqlPro] } : {}),
        })
      )
    );
    return m.statements;
  }
});

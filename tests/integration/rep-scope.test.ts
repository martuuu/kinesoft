/**
 * [REP-S1..S8] · BC1 Reportes · matriz de alcance (C-REP1, decisión 12 de Martin; diseño `bc-design-rep.md` «Alcance»).
 * Sesión REP-T (W3). Corre en los 3 roles (`test:integration` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS, como
 * prod; `:service`) y con TZ=UTC.
 *
 * Símbolos REALES de punta a punta, como los va a encadenar la página y la ruta del Excel: `getActor()` (sesión
 * mockeada, membresía real) → `memberCapabilitiesForActor` → `reportScopeFor` (con los ids del equipo leídos con
 * `bookablePractitionerWhere`, lo que carga el caller) → los CUATRO loaders (`lib/reports/*-internal.ts`) con sus
 * transacciones. Se mockean solo la sesión de Supabase y `next/cache` (setup) y el reloj (`Date`). El soporte entra por
 * `SUPPORT_CAPS` + `support: true`, como lo arma `getActor` para una sesión de soporte (BO2-E): fabricar la cookie de
 * soporte no agrega nada a lo que se mide acá (el flag es lo que lee `reportScopeFor`).
 *
 * Fixture (octubre 2026, ahora = 20/10 18:00 AR): Titular A, co-titular C (Profesional + `grantCoOwner`, M23),
 * Profesional B, Admin, Facturación y Secretaria. Plata con montos distintos por persona (A $3.000, B $2.222,22,
 * C $999,99) para que cualquier fuga se vea como un número, y una regla de reparto A → B (10 % de copagos) para que la
 * SQL de Caja en `own` le traiga a B también los grupos de A (el bloque los usa para «lo que recibe» y no los muestra); por cobrar A $1.111,11 y B $777,77; dos ausencias por
 * paciente (ranking) y teléfono en todos (para reactivar). Otro consultorio O con plata propia para el `?pro` ajeno.
 *
 *   [REP-S1] Titular: vista de equipo, plata del consultorio con filas de A, B y C, listas de todos, montos.
 *   [REP-S2] Co-titular: lo mismo que la Titular (decisión 12: «Titular, co-titular y Facturación ven todo»).
 *   [REP-S3] Admin: lo mismo que la Titular.
 *   [REP-S4] Facturación: lo mismo que la Titular.
 *   [REP-S5] Profesional: «Tus números» (su plata, su por cobrar) + «Consultorio» (agregados sin filas de colegas); ni
 *            un id ni un monto de colegas en lo que viaja; sus listas solo con sus pacientes.
 *   [REP-S6] Secretaria: sin plata (null sin consultar); por cobrar SOLO conteos (todos los centavos null); listas sí.
 *   [REP-S7] Soporte: sin plata, sin listas (ningún teléfono ni paciente), por cobrar en conteos y sin Excel.
 *   [REP-S8] `?pro`: el de otro consultorio se ignora (Titular y Profesional); el de un colega no le abre nada al
 *            Profesional; el de un profesional del equipo filtra los cuatro bloques de la vista de equipo.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { SUPPORT_CAPS, type Capability } from "@/lib/capabilities";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportPatientsBlock } from "@/lib/reports/patients-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import type {
  ReportBlockResult,
  ReportBookingsBlock,
  ReportMoneyBlock,
  ReportPatientsBlock,
  ReportPeriod,
  ReportReceivablesBlock,
  ReportScope,
} from "@/lib/reports/report-types";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addPractitioner,
  addRevenueShare,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const NOW = ar("2026-10-20T18:00:00");

/** Plata cobrada en octubre por persona (copagos a mano, en centavos). Distintos entre sí y con todo lo demás. */
const PAID = { A: 300_000, B: 222_222, C: 99_999 } as const;
/** Copagos pendientes (COMPLETED sin cobrar, override del turno). */
const OWED = { A: 111_111, B: 77_777 } as const;
const TENANT_TOTAL = PAID.A + PAID.B + PAID.C;
/** Regla A → B 10 % sobre copagos (a mano): 10 % de $3.000. */
const SHARE_A_TO_B = 30_000;
/** Plata del otro consultorio: si aparece, hubo fuga. */
const FOREIGN_PAID = 555_555;

type Blocks = {
  money: ReportMoneyBlock | null;
  bookings: ReportBookingsBlock;
  patients: ReportPatientsBlock | null;
  receivables: ReportReceivablesBlock | null;
};

function numbersIn(v: unknown, out = new Set<number>()): Set<number> {
  if (typeof v === "number") out.add(v);
  else if (Array.isArray(v)) for (const x of v) numbersIn(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) numbersIn(x, out);
  return out;
}

function unwrap<T>(name: string, r: ReportBlockResult<T> | null): T | null {
  if (r === null) return null;
  if (!r.ok) throw new Error(`bloque ${name} roto: ${r.reason}`);
  return r.data;
}

describe.skipIf(!RUN)("[REP-S] Reportes · matriz de alcance (C-REP1)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let period: ReportPeriod;
  let teamIds: string[];
  const who = {} as Record<"A" | "B" | "C", { userId: string; practitionerId: string }>;
  const staff = {} as Record<"admin" | "billing" | "desk", string>;
  const patients = {} as Record<"pa" | "pb" | "pc", string>;
  const phones = {} as Record<"pa" | "pb" | "pc", string>;

  async function patient(t: EphemeralTenant, key: "pa" | "pb" | "pc" | null): Promise<string> {
    const phone = `11${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    const p = await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: "Paciente",
        lastName: `Alcance ${uniqueSuffix()}`,
        documentId: `DNI-${uniqueSuffix()}`,
        phone,
        createdAt: ar("2026-06-01T10:00:00"),
        assignedPractitionerId: null,
      },
    });
    if (key) {
      patients[key] = p.id;
      phones[key] = phone;
    }
    return p.id;
  }

  async function booking(
    t: EphemeralTenant,
    o: { pid: string; patientId: string; at: string; status: "COMPLETED" | "NO_SHOW"; copago?: number; paid?: boolean }
  ) {
    const at = ar(o.at);
    await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId,
        practitionerId: o.pid,
        serviceId: t.serviceId,
        scheduledFor: at,
        durationMin: 45,
        status: o.status,
        idempotencyKey: randomUUID(),
        copagoCents: o.copago ?? null,
        ...(o.paid
          ? {
              paymentStatus: "PAID" as const,
              copagoPaidAt: new Date(at.getTime() + 3_600_000),
              copagoPaymentMethod: "CASH" as const,
              copagoCollectedById: t.userId,
            }
          : {}),
      },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    who.A = { userId: T.userId, practitionerId: T.practitionerId };
    who.B = await addPractitioner(db, T, "PRACTITIONER");
    who.C = await addPractitioner(db, T, "PRACTITIONER");
    // Co-titular (CF3b, M23): Profesional + `grantCoOwner` (como `addCoOwner` de authz-matrix).
    await db.membership.update({
      where: { userId_tenantId: { userId: who.C.userId, tenantId: T.tenantId } },
      data: { grantCoOwner: true },
    });
    // Admin de hoy (§20.17, `grantsOnEnterRole`): no atiende, con «Configuración» y «Planes y pagos».
    staff.admin = (await addStaff(db, T, "ADMIN", { grantSettings: true, grantBilling: true })).userId;
    staff.billing = (await addStaff(db, T, "BILLING")).userId;
    staff.desk = (await addStaff(db, T, "ASSISTANT")).userId;

    // Regla A → B 10 % sobre copagos: con ella la SQL de Caja en `own` le trae a B también los grupos de A (para calcular
    // lo que recibe); el bloque tiene que mostrarle lo recibido ($300 = 10 % de $3.000) y NUNCA el bruto de A.
    await addRevenueShare(db, T, {
      giverPractitionerId: who.A.practitionerId,
      receiverPractitionerId: who.B.practitionerId,
      shareBps: 1000,
      appliesManual: true,
      appliesOnline: false,
      appliesInsurer: false,
      effectiveFrom: ar("2026-09-01T00:00:00"),
    });

    const pa = await patient(T, "pa");
    const pb = await patient(T, "pb");
    const pc = await patient(T, "pc");
    // A: cobrado, dos ausencias (ranking), un copago pendiente.
    await booking(T, { pid: who.A.practitionerId, patientId: pa, at: "2026-10-05T10:00:00", status: "COMPLETED", copago: PAID.A, paid: true });
    await booking(T, { pid: who.A.practitionerId, patientId: pa, at: "2026-10-06T10:00:00", status: "NO_SHOW" });
    await booking(T, { pid: who.A.practitionerId, patientId: pa, at: "2026-10-07T10:00:00", status: "NO_SHOW" });
    await booking(T, { pid: who.A.practitionerId, patientId: pa, at: "2026-10-08T10:00:00", status: "COMPLETED", copago: OWED.A });
    // B: ídem con sus montos.
    await booking(T, { pid: who.B.practitionerId, patientId: pb, at: "2026-10-09T10:00:00", status: "COMPLETED", copago: PAID.B, paid: true });
    await booking(T, { pid: who.B.practitionerId, patientId: pb, at: "2026-10-12T10:00:00", status: "NO_SHOW" });
    await booking(T, { pid: who.B.practitionerId, patientId: pb, at: "2026-10-13T10:00:00", status: "NO_SHOW" });
    await booking(T, { pid: who.B.practitionerId, patientId: pb, at: "2026-10-14T10:00:00", status: "COMPLETED", copago: OWED.B });
    // C (co-titular): un cobro.
    await booking(T, { pid: who.C.practitionerId, patientId: pc, at: "2026-10-15T10:00:00", status: "COMPLETED", copago: PAID.C, paid: true });
    // Otro consultorio con plata y ausencias propias.
    const po = await patient(O, null);
    await booking(O, { pid: O.practitionerId, patientId: po, at: "2026-10-05T11:00:00", status: "COMPLETED", copago: FOREIGN_PAID, paid: true });

    // Lo que carga el caller (página / ruta del Excel) para validar `?pro`: los reservables del consultorio.
    teamIds = (
      await db.practitioner.findMany({ where: bookablePractitionerWhere(T.tenantId, { includeDisabledFilter: true }), select: { id: true } })
    ).map((p) => p.id);
    period = reportPeriodFor({ period: "mes", date: null, from: null, to: null, pro: null }, "2026-10-20");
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

  async function scopeOf(userId: string, pro: string | null = null): Promise<ReportScope> {
    asUser(userId);
    const actor = await getActor();
    const caps: ReadonlySet<Capability> = await memberCapabilitiesForActor(actor);
    return reportScopeFor({ caps, practitionerId: actor.practitionerId, support: !!actor.support }, { requestedPro: pro, teamPractitionerIds: teamIds });
  }

  const supportScope = () =>
    reportScopeFor({ caps: SUPPORT_CAPS, practitionerId: null, support: true }, { requestedPro: null, teamPractitionerIds: teamIds });

  async function blocksFor(scope: ReportScope): Promise<Blocks> {
    const base = { tenantId: T.tenantId, scope, period };
    const [money, bookings, patientsB, receivables] = await Promise.all([
      loadReportMoneyBlock(base),
      loadReportBookingsBlock({ ...base, now: NOW }),
      loadReportPatientsBlock({ ...base, now: NOW }),
      loadReportReceivablesBlock({ tenantId: T.tenantId, scope, now: NOW }),
    ]);
    return {
      money: unwrap("money", money),
      bookings: unwrap("bookings", bookings)!,
      patients: unwrap("patients", patientsB),
      receivables: unwrap("receivables", receivables),
    };
  }

  /** Lo que ve una persona con la vista de equipo y plata del consultorio (S1-S4 dan EXACTAMENTE esto). */
  function expectTeamWithMoney(label: string, scope: ReportScope, b: Blocks) {
    expect([label, scope.view, scope.money.kind, scope.canExport, scope.byPractitioner]).toEqual([label, "team", "tenant", true, true]);
    const m = b.money!;
    expect([label, m.scope, m.total.current, m.lines.inClinic]).toEqual([label, "tenant", TENANT_TOTAL, TENANT_TOTAL]);
    const gross = Object.fromEntries(m.byPractitioner.map((r) => [r.practitionerId, r.grossCents]));
    expect([label, gross[who.A.practitionerId], gross[who.B.practitionerId], gross[who.C.practitionerId]]).toEqual([
      label,
      PAID.A,
      PAID.B,
      PAID.C,
    ]);
    // Operación por profesional: filas de los tres; el ranking con los dos pacientes de dos ausencias.
    expect([label, b.bookings.byPractitioner.map((r) => r.practitionerId).sort()]).toEqual([
      label,
      [who.A.practitionerId, who.B.practitionerId, who.C.practitionerId].sort(),
    ]);
    expect([label, b.bookings.mine]).toEqual([label, null]);
    expect([label, b.bookings.totals]).toEqual([label, { done: 5, missed: 4, upcoming: 0, cancelled: 0 }]);
    expect([label, b.bookings.absenceRanking.map((r) => r.patientId).sort()]).toEqual([label, [patients.pa, patients.pb].sort()]);
    // Para reactivar: los tres (atendidos, sin turno futuro, con teléfono).
    expect([label, b.patients!.reactivate.map((r) => r.patientId).sort()]).toEqual([
      label,
      [patients.pa, patients.pb, patients.pc].sort(),
    ]);
    // Por cobrar con montos.
    expect([label, b.receivables!.amounts, b.receivables!.copagosTotal]).toEqual([label, true, { count: 2, cents: OWED.A + OWED.B }]);
    // Nunca la plata del otro consultorio.
    expect([label, numbersIn(b).has(FOREIGN_PAID)]).toEqual([label, false]);
  }

  it("[REP-S1] Titular: vista de equipo con la plata del consultorio, filas por profesional, listas y montos", async () => {
    const scope = await scopeOf(who.A.userId);
    expectTeamWithMoney("Titular", scope, await blocksFor(scope));
  });

  it("[REP-S2] Co-titular: igual que la Titular (plata del consultorio aunque es un Profesional)", async () => {
    const scope = await scopeOf(who.C.userId);
    expect(scope.money.kind).toBe("tenant");
    expectTeamWithMoney("Co-titular", scope, await blocksFor(scope));
  });

  it("[REP-S3] Admin: igual que la Titular", async () => {
    const scope = await scopeOf(staff.admin);
    expectTeamWithMoney("Admin", scope, await blocksFor(scope));
  });

  it("[REP-S4] Facturación: igual que la Titular", async () => {
    const scope = await scopeOf(staff.billing);
    expectTeamWithMoney("Facturación", scope, await blocksFor(scope));
  });

  it("[REP-S5] Profesional: su plata y su por cobrar + el consultorio sin plata ni filas de colegas", async () => {
    const scope = await scopeOf(who.B.userId);
    expect([scope.view, scope.money, scope.practitionerFilter, scope.canExport, scope.byPractitioner]).toEqual([
      "practitioner",
      { kind: "own", practitionerId: who.B.practitionerId },
      null,
      true,
      false,
    ]);
    const b = await blocksFor(scope);
    // «Tus números»: solo lo suyo.
    expect([b.money!.scope, b.money!.total.current, b.money!.byPractitioner.map((r) => r.practitionerId)]).toEqual([
      "own",
      PAID.B,
      [who.B.practitionerId],
    ]);
    expect(b.money!.byPractitioner[0]).toMatchObject({ grossCents: PAID.B, receivedCents: SHARE_A_TO_B, netCents: PAID.B + SHARE_A_TO_B });
    expect(b.receivables!.copagosTotal).toEqual({ count: 1, cents: OWED.B });
    // «Consultorio»: agregados del consultorio entero (= los de la Titular), sin filas de colegas, con su detalle.
    const titular = await blocksFor(await scopeOf(who.A.userId));
    expect(b.bookings.totals).toEqual(titular.bookings.totals);
    expect(b.bookings.byWeekday).toEqual(titular.bookings.byWeekday);
    expect(b.bookings.byPractitioner).toEqual([]);
    expect(b.bookings.mine).toMatchObject({ practitionerId: who.B.practitionerId, counts: { done: 2, missed: 2 } });
    expect(b.patients!.active).toBe(titular.patients!.active);
    // Sus listas: solo pacientes con turnos con él.
    expect(b.bookings.absenceRanking.map((r) => r.patientId)).toEqual([patients.pb]);
    expect(b.patients!.reactivate.map((r) => r.patientId)).toEqual([patients.pb]);
    // Ni un id ni un monto de colegas en NADA de lo que viaja.
    const json = JSON.stringify(b);
    for (const id of [who.A.practitionerId, who.C.practitionerId, patients.pa, patients.pc, phones.pa, phones.pc]) {
      expect(json.includes(id), id).toBe(false);
    }
    const nums = numbersIn(b);
    for (const cents of [PAID.A, PAID.C, OWED.A, TENANT_TOTAL, OWED.A + OWED.B, FOREIGN_PAID]) {
      expect(nums.has(cents), String(cents)).toBe(false);
    }
  });

  it("[REP-S6] Secretaria: sin plata (null sin consultar), por cobrar solo conteos, listas del equipo", async () => {
    const scope = await scopeOf(staff.desk);
    expect([scope.view, scope.money.kind, scope.receivables, scope.canExport]).toEqual([
      "team",
      "none",
      { kind: "tenant", practitionerId: null, amounts: false },
      true,
    ]);
    const b = await blocksFor(scope);
    expect(b.money).toBeNull();
    // Por cobrar: los mismos conteos que la Titular, TODOS los centavos null.
    expect(b.receivables!.amounts).toBe(false);
    expect(b.receivables!.copagosTotal).toEqual({ count: 2, cents: null });
    expect(b.receivables!.copagos.every((r) => r.cents === null)).toBe(true);
    expect(b.receivables!.insurerTotal.cents).toBeNull();
    // Operación y listas: como el equipo («todo menos plata»).
    expect(b.bookings.byPractitioner).toHaveLength(3);
    expect(b.patients!.reactivate).toHaveLength(3);
    // Ningún monto en lo que viaja.
    const nums = numbersIn(b);
    for (const cents of [PAID.A, PAID.B, PAID.C, OWED.A, OWED.B, TENANT_TOTAL, OWED.A + OWED.B]) {
      expect(nums.has(cents), String(cents)).toBe(false);
    }
  });

  it("[REP-S7] Soporte: sin plata, sin listas ni teléfonos, por cobrar en conteos, sin Excel", async () => {
    const scope = supportScope();
    expect([scope.money.kind, scope.patientLists.kind, scope.canExport, scope.support]).toEqual(["none", "none", false, true]);
    const b = await blocksFor(scope);
    expect(b.money).toBeNull();
    expect(b.bookings.absenceRanking).toEqual([]);
    expect(b.patients!.reactivate).toEqual([]);
    // El total de «para reactivar» sí (es un conteo), sin leer nombre ni teléfono.
    expect(b.patients!.reactivateCount).toBe(3);
    expect(b.receivables).toMatchObject({ amounts: false, copagosTotal: { count: 2, cents: null } });
    const json = JSON.stringify(b);
    for (const v of [...Object.values(patients), ...Object.values(phones)]) expect(json.includes(v), v).toBe(false);
    const nums = numbersIn(b);
    for (const cents of [PAID.A, PAID.B, OWED.A, OWED.B, TENANT_TOTAL]) expect(nums.has(cents), String(cents)).toBe(false);
  });

  it("[REP-S8] ?pro: ajeno se ignora; el de un colega no le abre nada al Profesional; el del equipo filtra los 4 bloques", async () => {
    // Titular con el `?pro` de otro consultorio: es el consultorio entero.
    const foreignT = await scopeOf(who.A.userId, O.practitionerId);
    expect(foreignT.practitionerFilter).toBeNull();
    expectTeamWithMoney("Titular ?pro ajeno", foreignT, await blocksFor(foreignT));

    // Profesional con el `?pro` de otro consultorio o de un colega: sigue siendo lo suyo, idéntico a sin `?pro`.
    const own = await blocksFor(await scopeOf(who.B.userId));
    for (const pro of [O.practitionerId, who.A.practitionerId]) {
      const s = await scopeOf(who.B.userId, pro);
      expect([pro, s.view, s.practitionerFilter, s.money]).toEqual([pro, "practitioner", null, { kind: "own", practitionerId: who.B.practitionerId }]);
      expect(await blocksFor(s)).toEqual(own);
    }

    // Titular con `?pro` = B: los cuatro bloques son de B.
    const filtered = await scopeOf(who.A.userId, who.B.practitionerId);
    expect([filtered.view, filtered.practitionerFilter, filtered.money.kind]).toEqual(["team", who.B.practitionerId, "tenant"]);
    const b = await blocksFor(filtered);
    expect([b.money!.total.current, b.money!.byPractitioner.map((r) => r.practitionerId)]).toEqual([PAID.B, [who.B.practitionerId]]);
    expect(b.bookings.byPractitioner.map((r) => r.practitionerId)).toEqual([who.B.practitionerId]);
    expect(b.bookings.totals).toEqual({ done: 2, missed: 2, upcoming: 0, cancelled: 0 });
    expect(b.bookings.absenceRanking.map((r) => r.patientId)).toEqual([patients.pb]);
    expect(b.patients!.reactivate.map((r) => r.patientId)).toEqual([patients.pb]);
    expect(b.receivables!.copagosTotal).toEqual({ count: 1, cents: OWED.B });
  });
});

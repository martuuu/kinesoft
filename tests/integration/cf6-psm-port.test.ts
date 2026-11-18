/**
 * [CF6-PSM-PORT1..6] CF6b · PSM-T (W1) → PSM-PORT (W2c: `lib/portal-account-internal.ts`, `lib/portal-payments-internal.ts`,
 * `lib/portal-payments-page-internal.ts`, `lib/portal-bookings-internal.ts`, `lib/portal-account-types.ts`,
 * `components/portal/clinic/home-data.ts`) · el portal del paciente con la seña y la multa del plan (ADR-052). Diseño:
 * `wip-20/cf6-design-psm.md` §B.3 C-PSM5, C-PSM13, C-PSM14 (literales abajo), §B.6 y enmiendas P0-15 / B.0 (P0B-H20).
 *
 * C-PSM13 (literal): «Inicio: «Tenés que pagar la seña de tu plan: $X.» Va en fila aparte y no se suma a «Te falta pagar».
 * Pagos: fila «Seña del plan», con «Pagar la seña» o «Se paga en el consultorio». Los cargos de turnos de plan salen una sola
 * vez, en «Cargos». En el detalle de un turno de plan, el aviso de política es el del plan: «Si no venís o avisás con menos de
 * 24 h, se cobra un cargo de $X, que se suma a lo que debés del plan.» Nunca la seña ni la multa por turno. El concepto, el
 * mail, `/pagar`, el portal y los audits no llevan título del plan, servicio, profesional ni diagnóstico.»
 * C-PSM5 (extracto): «El portal ofrece «Pagar la seña» con MP prendido, cuenta ACTIVE, política de cobros distinta de OFF y
 * `chargeViaMp` de la foto, sin mirar `planPaymentMode`.»
 * C-PSM14 (extracto): los lectores de cargos del portal (`portal-account-internal.ts:252`, `portal-payments-internal.ts:917`)
 * pasan a LEFT JOIN a las dos reglas con `COALESCE(r."chargeViaMp", pr."chargeViaMp", false)`.
 *
 *   [CF6-PSM-PORT1] el cargo de un turno de plan sale en «Cargos» del portal (PENDING, concepto sin PHI) y se paga por
 *                   «Pagar» (`createPortalFeePaymentInTx` acepta).
 *   [CF6-PSM-PORT2] Inicio: la seña pendiente va aparte (`depositDueCents` de `loadClinicHomeExtras`) y no cambia «Te falta
 *                   pagar» (`dueCents`).
 *   [CF6-PSM-PORT3] Pagos: la oferta de la seña según las compuertas: con MP, cuenta ACTIVE, política ≠ OFF y `chargeViaMp`
 *                   → online; con la política OFF → en el consultorio.
 *   [CF6-PSM-PORT4] el detalle de un turno de plan con foto muestra el aviso DEL PLAN (literal) y no el de la seña o la multa
 *                   por turno.
 *   [CF6-PSM-PORT5] el cargo de plan sale UNA vez: una fila en «Cargos», `feesOwedCents` y «Debe» de Inicio lo cuentan una vez.
 *   [CF6-PSM-PORT6] un turno o un cargo de plan de OTRO paciente no se ve ni se paga. GUARDA (`it`): verde hoy.
 *
 * API que la suite fija para PSM-PORT (handoff PSM-T → PSM-PORT; la UI la consume PSM-U-PORT):
 *   - `ClinicHomeExtras.depositDueCents: number` (centavos del server; 0 = nada que mostrar);
 *   - `PortalPaymentsPageDTO.offers[programId].deposit: { amountCents: number; pay: "online" | "clinic" } | null`.
 * Sesión del paciente real (`requirePortalPatient` con `asUser`), lecturas reales; datos por el owner. `PSM_T_SHOW=1` corre
 * los `it.fails` como `it` para leer el motivo.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }) };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { formatARS } from "@/lib/format";
import { loadClinicHomeExtras } from "@/components/portal/clinic/home-data";
import { getPortalPayments, createPortalFeePaymentInTx } from "@/lib/portal-payments-internal";
import { getPortalPaymentsPage } from "@/lib/portal-payments-page-internal";
import { getPortalBookingDetail } from "@/lib/portal-bookings-internal";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, setPaymentPolicy } from "@/tests/helpers/mp-connect-fake";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const itFails = process.env.PSM_T_SHOW === "1" ? it : it.fails;
const T_OUT = 180_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const FEE = 5_000_00; // multa FIJA del plan (el aviso del detalle queda literal)
const SENA = 20_000_00;
const PLAN_NOTICE = `Si no venís o avisás con menos de 24 h, se cobra un cargo de ${formatARS(FEE)}, que se suma a lo que debés del plan.`;

describe.skipIf(!RUN)("[CF6-PSM-PORT] el portal con la seña y la multa del plan (C-PSM5 / C-PSM13 / C-PSM14)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let slug = "";
  let me = "";
  let mePatient = "";
  let otherPatient = "";
  let clinicRule = "";
  let seq = 0;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    slug = (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { slug: true } })).slug;
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    me = `test-pid-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: me, email: `${me}@test.local` } });
    mePatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId, email: `${me}@test.local` });
    await db.patient.update({ where: { id: mePatient }, data: { userId: me } });
    otherPatient = await addPatient(db, T, { assignedPractitionerId: T.practitionerId });
    await connectFakeAccount(db, T, { practitionerId: T.practitionerId });
    clinicRule = `psmt-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, NULL, 'PERCENT', NULL, 2000, 'FIXED', $3, NULL, true, true, true, '2026-01-01 00:00:00'::timestamp, $4)`,
      clinicRule,
      T.tenantId,
      FEE,
      T.userId
    );
    // Seña POR TURNO prendida en el consultorio (BC3/M18): un turno de plan nunca la muestra (C-PSM7 / C-PSM13).
    await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 3_000_00 });
  }, T_OUT);
  afterAll(async () => {
    asAnonymous();
    if (db) {
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: me } }).catch(() => {});
      await db.$disconnect();
    }
  }, T_OUT);
  beforeEach(() => asAnonymous());

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Plan 10 × $10.000 con la foto, del paciente `patientId`, con un turno (pasado o futuro). */
  async function planWithBooking(o: { patientId?: string; inMs: number }) {
    seq += 1;
    const patientId = o.patientId ?? mePatient;
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId, patientId, title: `Plan Lumbalgia ${uniqueSuffix()}`, totalSessions: 10, frequency: 1, startDate: new Date(),
        discipline: "KINESIOLOGY", practitionerId: T.practitionerId, serviceId: T.serviceId, pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA, planRuleId: clinicRule,
      },
      select: { id: true, title: true },
    });
    const when = new Date(Date.now() + o.inMs + seq * 60_000);
    let sessionId = "";
    for (let i = 1; i <= 10; i++) {
      const s = await addPlanSession(db, p.id, { index: i, practitionerId: T.practitionerId, scheduledFor: new Date(when.getTime() + (i - 1) * 7 * DAY), priceCents: CUOTA });
      if (i === 1) sessionId = s;
    }
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId, patientId, practitionerId: T.practitionerId, serviceId: T.serviceId, scheduledFor: when, durationMin: 45,
        status: "CONFIRMED", copagoCents: CUOTA, pricedByPlan: true, programId: p.id, sessionId, idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    return { programId: p.id, title: p.title, patientId, bookingId: b.id };
  }
  /** Turno de plan ausente con su cargo PENDING (la fila de C-PSM9: `planRuleId`, `ruleId` NULL). */
  async function planFee(patientId = mePatient) {
    const f = await planWithBooking({ patientId, inMs: -2 * DAY });
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, f.bookingId, T.userId);
    const feeId = `psmt-fee-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', NULL, $6, $7, 0, 'PENDING', 'STAFF', $8, $9, ${NOW_SQL})`,
      feeId, T.tenantId, f.bookingId, patientId, T.practitionerId, clinicRule, FEE, `fee:${randomUUID()}`, T.userId
    );
    return { ...f, feeId };
  }
  async function pendingDeposit(p: { programId: string; patientId: string }) {
    const id = `psmt-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
      id, T.tenantId, p.programId, p.patientId, T.practitionerId, clinicRule, SENA, `plandep:${p.programId}`, T.userId
    );
    return id;
  }

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  itFails("[CF6-PSM-PORT1] el cargo de un turno de plan sale en «Cargos» (PENDING, sin PHI) y se paga por «Pagar»", async () => {
    const f = await planFee();
    asUser(me);
    const dto = await getPortalPayments(slug);
    expect(dto).not.toBeNull(); // la sesión del paciente resuelve (si no, el resto pasaría en vacío)
    const row = dto?.fees?.find((x) => x.feeId === f.feeId);
    expect(row).toMatchObject({ feeId: f.feeId, kind: "NO_SHOW", status: "PENDING" });
    const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
    expect(row?.title).not.toContain(f.title);
    expect(row?.title).not.toContain(svc.name);
    const pay = await runWithRls(T.tenantId, (tx) =>
      createPortalFeePaymentInTx(tx, { tenantId: T.tenantId, patientId: mePatient, feeId: f.feeId, uuid: randomUUID(), userId: me, now: new Date() })
    );
    expect(pay).toMatchObject({ ok: true });
  }, T_OUT);

  itFails("[CF6-PSM-PORT2] Inicio: la seña pendiente va aparte (`depositDueCents`) y no cambia «Te falta pagar»", async () => {
    const p = await planWithBooking({ inMs: 5 * DAY });
    asUser(me);
    const before = await loadClinicHomeExtras(slug, { plan: true });
    await pendingDeposit(p);
    const after = (await loadClinicHomeExtras(slug, { plan: true })) as typeof before & { depositDueCents?: number };
    expect(after.depositDueCents).toBe(SENA);
    expect(after.dueCents).toBe(before.dueCents);
  }, T_OUT);

  itFails("[CF6-PSM-PORT3] Pagos: «Pagar la seña» con MP, cuenta ACTIVE, política ≠ OFF y `chargeViaMp`; con política OFF, en el consultorio", async () => {
    const p = await planWithBooking({ inMs: 6 * DAY });
    await pendingDeposit(p);
    asUser(me);
    type Offer = { deposit?: { amountCents: number; pay: "online" | "clinic" } | null };
    const open = await getPortalPaymentsPage(slug);
    expect(open).not.toBeNull();
    expect((open?.offers[p.programId] as Offer | undefined)?.deposit).toEqual({ amountCents: SENA, pay: "online" });
    await setPaymentPolicy(db, T.tenantId, { mode: "OFF" });
    try {
      const closed = await getPortalPaymentsPage(slug);
      expect((closed?.offers[p.programId] as Offer | undefined)?.deposit).toEqual({ amountCents: SENA, pay: "clinic" });
    } finally {
      await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 3_000_00 });
    }
  }, T_OUT);

  itFails("[CF6-PSM-PORT4] el detalle de un turno de plan muestra el aviso del plan (literal), nunca la seña ni la multa por turno", async () => {
    const f = await planWithBooking({ inMs: 5 * DAY });
    asUser(me);
    const d = await getPortalBookingDetail(slug, f.bookingId);
    expect(d?.booking.policyNotice).toEqual([PLAN_NOTICE]);
    expect(JSON.stringify(d?.booking.policyNotice)).not.toMatch(/seña/i);
  }, T_OUT);

  itFails("[CF6-PSM-PORT5] el cargo de plan sale una sola vez: una fila en «Cargos», `feesOwedCents` y «Debe» de Inicio lo cuentan una vez", async () => {
    asUser(me);
    const baseFees = (await getPortalPayments(slug))?.feesOwedCents ?? 0;
    const baseHome = (await loadClinicHomeExtras(slug, { plan: true })).feeDueCents;
    const f = await planFee();
    const dto = await getPortalPayments(slug);
    expect(dto).not.toBeNull();
    expect(dto?.fees?.filter((x) => x.feeId === f.feeId)).toHaveLength(1);
    expect(dto?.payable.some((x) => x.bookingId === f.bookingId)).toBe(false);
    expect(dto?.feesOwedCents).toBe(baseFees + FEE);
    expect((await loadClinicHomeExtras(slug, { plan: true })).feeDueCents).toBe(baseHome + FEE);
  }, T_OUT);

  it("[CF6-PSM-PORT6] un turno o un cargo de plan de otro paciente no se ve ni se paga. GUARDA", async () => {
    const theirs = await planFee(otherPatient);
    asUser(me);
    expect(await getPortalPayments(slug)).not.toBeNull(); // la sesión resuelve: el null de abajo es por ser ajeno
    expect(await getPortalBookingDetail(slug, theirs.bookingId)).toBeNull();
    expect((await getPortalPayments(slug))?.fees?.some((x) => x.feeId === theirs.feeId)).toBe(false);
    const pay = await runWithRls(T.tenantId, (tx) =>
      createPortalFeePaymentInTx(tx, { tenantId: T.tenantId, patientId: mePatient, feeId: theirs.feeId, uuid: randomUUID(), userId: me, now: new Date() })
    );
    expect(pay).toMatchObject({ ok: false, reason: "not-found" });
  }, T_OUT);
});

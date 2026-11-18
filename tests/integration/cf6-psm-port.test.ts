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
 *   [CF6-PSM-PORT7] (PSM-PORT) «Pagar la seña» desde el portal: sin seña la oferta no trae la clave; con la política OFF el
 *                   POST rechaza con `sena-policy-off` («Se paga en el consultorio») y 0 filas; con MP crea UN pago del plan
 *                   por min(seña, falta pagar) con concepto «Seña del plan» (sin título), key de la hoja y audit sin PHI; el
 *                   replay de la hoja da el mismo; un plan ajeno es `sena-not-found`.
 *   [CF6-PSM-PORT8] (PSM-PORT) el aviso del detalle: un turno de plan SIN foto no muestra ningún aviso (ni el de la seña por
 *                   turno del consultorio); con multa PERCENT el monto va en pesos (`feeQuoteCents`, W1-REV-3); sin cuota
 *                   (monto 0) no se promete un cargo.
 *
 * API que la suite fija para PSM-PORT (handoff PSM-T → PSM-PORT; la UI la consume PSM-U-PORT):
 *   - `ClinicHomeExtras.depositDueCents: number` (centavos del server; 0 = nada que mostrar);
 *   - `PortalPaymentsPageDTO.offers[programId].deposit: { amountCents: number; pay: "online" | "clinic" } | null`.
 * Sesión del paciente real (`requirePortalPatient` con `asUser`), lecturas reales; datos por el owner. PORT1..5 los dio
 * vuelta PSM-PORT (CF6b W2c) sin tocar aserciones; PORT7 (nuevo) cubre lo que el contrato pide y la suite de W1 no miraba.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }) };
});

import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { formatARS } from "@/lib/format";
import { loadClinicHomeExtras } from "@/components/portal/clinic/home-data";
import { getPortalPayments, createPortalFeePaymentInTx } from "@/lib/portal-payments-internal";
import { getPortalPaymentsPage, portalPayErrorMessage, startPortalPlanDepositPayment } from "@/lib/portal-payments-page-internal";
import { PLAN_DEPOSIT_CHARGE_CONCEPT, PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { getPortalBookingDetail } from "@/lib/portal-bookings-internal";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, setPaymentPolicy } from "@/tests/helpers/mp-connect-fake";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import { addPatient, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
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
  const prevMpMode = process.env.MP_CONNECT_MODE;

  beforeAll(async () => {
    // PSM-PORT (W2c): Mercado Pago prendido en modo fake, como el resto de las suites de cobros del portal (`pp-ui-pay`,
    // `aus-p`). Sin esto `mpConnectMode()` da `off` y PORT1 («Pagar» un cargo) y PORT3 («Pagar la seña» online) caían por
    // `off` y no por el contrato (PSM-PORT-H1: la suite de W1 nunca llegaba a esa aserción).
    process.env.MP_CONNECT_MODE = "fake";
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
    if (prevMpMode === undefined) delete process.env.MP_CONNECT_MODE;
    else process.env.MP_CONNECT_MODE = prevMpMode;
    if (db) {
      await T?.cleanup();
      await db.userProfile.deleteMany({ where: { id: me } }).catch(() => {});
      await db.$disconnect();
    }
  }, T_OUT);
  beforeEach(() => asAnonymous());

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Plan 10 × $10.000 con la foto, del paciente `patientId`, con un turno (pasado o futuro). */
  async function planWithBooking(o: { patientId?: string; inMs: number; ruleId?: string | null; firstSessionPrice?: number }) {
    seq += 1;
    const patientId = o.patientId ?? mePatient;
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: T.tenantId, patientId, title: `Plan Lumbalgia ${uniqueSuffix()}`, totalSessions: 10, frequency: 1, startDate: new Date(),
        discipline: "KINESIOLOGY", practitionerId: T.practitionerId, serviceId: T.serviceId, pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA, planRuleId: o.ruleId === undefined ? clinicRule : o.ruleId,
      },
      select: { id: true, title: true },
    });
    const when = new Date(Date.now() + o.inMs + seq * 60_000);
    let sessionId = "";
    for (let i = 1; i <= 10; i++) {
      const priceCents = i === 1 && o.firstSessionPrice !== undefined ? o.firstSessionPrice : CUOTA;
      const s = await addPlanSession(db, p.id, { index: i, practitionerId: T.practitionerId, scheduledFor: new Date(when.getTime() + (i - 1) * 7 * DAY), priceCents });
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

  it("[CF6-PSM-PORT1] el cargo de un turno de plan sale en «Cargos» (PENDING, sin PHI) y se paga por «Pagar»", async () => {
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

  it("[CF6-PSM-PORT2] Inicio: la seña pendiente va aparte (`depositDueCents`) y no cambia «Te falta pagar»", async () => {
    const p = await planWithBooking({ inMs: 5 * DAY });
    asUser(me);
    const before = await loadClinicHomeExtras(slug, { plan: true });
    await pendingDeposit(p);
    const after = (await loadClinicHomeExtras(slug, { plan: true })) as typeof before & { depositDueCents?: number };
    expect(after.depositDueCents).toBe(SENA);
    expect(after.dueCents).toBe(before.dueCents);
  }, T_OUT);

  it("[CF6-PSM-PORT3] Pagos: «Pagar la seña» con MP, cuenta ACTIVE, política ≠ OFF y `chargeViaMp`; con política OFF, en el consultorio", async () => {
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

  it("[CF6-PSM-ZF1-11] ZB-14: con un pago del plan en proceso, la fila de la seña dice `in-flight` (no «en el consultorio»)", async () => {
    const p = await planWithBooking({ inMs: 7 * DAY });
    await pendingDeposit(p);
    const acc = await db.mpAccount.findFirstOrThrow({ where: { tenantId: T.tenantId, status: "ACTIVE" }, select: { id: true } });
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "programId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${`psmt-oc-${uniqueSuffix()}`}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'FREE'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${acc.id}, ${T.practitionerId}, ${p.patientId}, ${p.programId}, ${SENA}, 'ARS', 'Pago del plan',
        ${randomBytes(16).toString("base64url")}, ${T.userId}, now() AT TIME ZONE 'UTC' + interval '7 days',
        ${`plan:${p.programId}:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await db.$executeRaw`UPDATE "OnlineCharge" SET status = 'AUTHORIZED'::"OnlineChargeStatus", "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE "tenantId" = ${T.tenantId} AND "programId" = ${p.programId}`;
    asUser(me);
    const page = await getPortalPaymentsPage(slug);
    type Offer = { deposit?: { amountCents: number; pay: string } | null };
    expect((page?.offers[p.programId] as Offer | undefined)?.deposit).toEqual({ amountCents: SENA, pay: "in-flight" });
  }, T_OUT);

  it("[CF6-PSM-PORT4] el detalle de un turno de plan muestra el aviso del plan (literal), nunca la seña ni la multa por turno", async () => {
    const f = await planWithBooking({ inMs: 5 * DAY });
    asUser(me);
    const d = await getPortalBookingDetail(slug, f.bookingId);
    expect(d?.booking.policyNotice).toEqual([PLAN_NOTICE]);
    expect(JSON.stringify(d?.booking.policyNotice)).not.toMatch(/seña/i);
  }, T_OUT);

  it("[CF6-PSM-PORT5] el cargo de plan sale una sola vez: una fila en «Cargos», `feesOwedCents` y «Debe» de Inicio lo cuentan una vez", async () => {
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

  it("[CF6-PSM-PORT7] «Pagar la seña»: oferta sin clave sin seña; política OFF → `sena-policy-off` y 0 filas; con MP, UN pago del plan «Seña del plan» sin PHI, replay y plan ajeno", async () => {
    __rateLimitInternals.reset();
    const p = await planWithBooking({ inMs: 7 * DAY });
    asUser(me);
    // Sin seña: la oferta tiene la forma de siempre (sin la clave `deposit`).
    const before = await getPortalPaymentsPage(slug);
    expect(before?.offers[p.programId]).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(before!.offers[p.programId], "deposit")).toBe(false);
    await pendingDeposit(p);
    const charges = () => db.onlineCharge.findMany({ where: { tenantId: T.tenantId, programId: p.programId } });

    await setPaymentPolicy(db, T.tenantId, { mode: "OFF" });
    try {
      const off = await startPortalPlanDepositPayment(slug, { programId: p.programId, sheetUuid: randomUUID() });
      expect(off).toEqual({ ok: false, code: "sena-policy-off" });
      // ZB-15 (cierre Z, ZF1): el paciente lee una oración, no el rótulo suelto de la fila (`[CF6-PSM-ZF1-4]`).
      expect(portalPayErrorMessage("sena-policy-off")).toBe("La seña de este plan se paga en el consultorio.");
      expect(await charges()).toHaveLength(0);
    } finally {
      await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "FIXED", fixedCents: 3_000_00 });
    }

    const fake = installFakeMp({ reset: false });
    try {
      const uuid = randomUUID();
      const r = await startPortalPlanDepositPayment(slug, { programId: p.programId, sheetUuid: uuid });
      expect(r.ok).toBe(true);
      const rows = await charges();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        origin: "LINK",
        kind: "FREE",
        status: "ACTIVE",
        bookingId: null,
        feeId: null,
        patientId: mePatient,
        amountCents: SENA, // min(seña $20.000, falta pagar $100.000)
        concept: PLAN_DEPOSIT_CHARGE_CONCEPT,
        idempotencyKey: `portal:plan:${p.programId}:${uuid}`,
        createdByUserId: me,
      });
      const audits = await db.auditEvent.findMany({
        where: { tenantId: T.tenantId, entityId: rows[0]!.id, action: ONLINE_PAYMENTS_AUDIT.paymentLinkCreate },
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]!.payload).toMatchObject({ via: "portal", purpose: "deposit", amountCents: SENA, programId: p.programId });
      const svc = await db.service.findUniqueOrThrow({ where: { id: T.serviceId }, select: { name: true } });
      const payload = JSON.stringify(audits[0]!.payload);
      expect(payload).not.toContain(p.title);
      expect(payload).not.toContain(svc.name);
      expect(payload).not.toContain("concept");
      // Replay de la MISMA hoja: el mismo cobro, sin otra fila ni otro audit.
      expect(await startPortalPlanDepositPayment(slug, { programId: p.programId, sheetUuid: uuid })).toEqual(r);
      expect(await charges()).toHaveLength(1);
      // Plan de otra ficha: igual que uno inexistente.
      const theirs = await planWithBooking({ patientId: otherPatient, inMs: 8 * DAY });
      await pendingDeposit(theirs);
      expect(await startPortalPlanDepositPayment(slug, { programId: theirs.programId, sheetUuid: randomUUID() })).toEqual({
        ok: false,
        code: "sena-not-found",
      });
      expect(await db.onlineCharge.count({ where: { tenantId: T.tenantId, programId: theirs.programId } })).toBe(0);
    } finally {
      fake.uninstall();
    }
  }, T_OUT);

  it("[CF6-PSM-PORT8] aviso del detalle: plan sin foto → ninguno; multa PERCENT → en pesos; sin cuota → sin aviso", async () => {
    asUser(me);
    // Sin foto (plan de antes de M38): ni el aviso del plan ni el de la seña por turno del consultorio (C-PSM7 / C-PSM13).
    const old = await planWithBooking({ inMs: 9 * DAY, ruleId: null });
    expect((await getPortalBookingDetail(slug, old.bookingId))?.booking.policyNotice).toBeNull();

    const pct = `psmt-rule-pct-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, $3, 'NONE', NULL, NULL, 'PERCENT', NULL, 2500, true, true, false, '2026-01-01 00:00:00'::timestamp, '2026-01-02 00:00:00'::timestamp, $4)`,
      pct,
      T.tenantId,
      T.practitionerId,
      T.userId
    );
    // 25 % de la cuota de $10.000 = $2.500 (`planFeeAmountCents`, el mismo monto que cobraría el cierre).
    const withPct = await planWithBooking({ inMs: 10 * DAY, ruleId: pct });
    expect((await getPortalBookingDetail(slug, withPct.bookingId))?.booking.policyNotice).toEqual([
      `Si no venís o avisás con menos de 24 h, se cobra un cargo de ${formatARS(2_500_00)}, que se suma a lo que debés del plan.`,
    ]);
    // Cuota $0 (sesión de cortesía): el 25 % da 0 → no se promete un cargo que nunca se cobraría (W1-REV-3).
    const free = await planWithBooking({ inMs: 11 * DAY, ruleId: pct, firstSessionPrice: 0 });
    expect((await getPortalBookingDetail(slug, free.bookingId))?.booking.policyNotice).toBeNull();
  }, T_OUT);
});

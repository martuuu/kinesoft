import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { uniqueSuffix } from "../../helpers/tenant-factory";
import { addPlanSession } from "../../helpers/plan-factory";
import { arAt, arDay, type AusTenant } from "./aus";

/**
 * CF6b · W4 (sesión PSM-E2E) · piezas de `tests/e2e/cf6-psm.spec.ts` (`[CF6-PSM-E2E*]`): la seña y la multa PROPIAS del
 * plan (M38, ADR-052) contra el server de la suite (GoTrue falso, Mercado Pago FALSO del mismo proceso, Docker local).
 * NUNCA prod, nunca seeds: consultorios PROPIOS de `createAusTenant` (`support/aus.ts`, plan Clínica con Secretaria),
 * borrados en el `finally` de cada test (si la corrida se corta, `sweepOrphanTestTenants` los barre a los 30').
 * `deleteTenantDeep` ya borra `PlanDeposit`, `BookingFee` y `PlanPolicyRule` en réplica (sus guards rechazan DELETE).
 *
 * Las precondiciones (una versión de la regla del plan, un plan viejo sin foto, un plan con su seña PENDING como la deja
 * el alta de C-PSM3) van directo a la base local: son el «estado anterior» del escenario. Lo que se prueba (configurar la
 * regla, crear el plan con la línea, cobrar / anular / perdonar la seña, el Ausente con la pregunta, «Aplicar la regla
 * vigente», el portal y «Pagar la seña») va SIEMPRE por la UI, y cada paso que escribe se afirma en la fila.
 */

/** Montos de la corrida (centavos). */
export const PSM_CENTS = {
  /** Cuota por sesión de los planes. */
  cuota: 1_000_000, // $ 10.000
  /** Multa fija del plan por ausente. */
  fee: 500_000, // $ 5.000
  /** Multa nueva para el rechazo `rule-changed` de C-PSM16. */
  feeNew: 700_000, // $ 7.000
} as const;

export type PlanRuleInput = {
  practitionerId?: string | null;
  depositKind: "NONE" | "FIXED" | "PERCENT";
  depositFixedCents?: number;
  depositPercentBps?: number;
  feeKind: "NONE" | "FIXED" | "PERCENT";
  feeFixedCents?: number;
  feePercentBps?: number;
  feeOnNoShow?: boolean;
  feeOnLateCancel?: boolean;
  chargeViaMp?: boolean;
};

/**
 * Versión VIGENTE de la regla de los planes (del consultorio si `practitionerId` es null), desde hace una hora. Cierra la
 * abierta del mismo alcance antes (el trigger `plan_policy_rule_guard` solo deja cerrar una vigente; nunca se borra), como
 * `setPlanPolicyRule`. Con la multa apagada los motivos van en false (CHECK `PlanPolicyRule_fee_check`).
 */
export async function seedPlanPolicyRule(db: PrismaClient, fx: AusTenant, r: PlanRuleInput): Promise<string> {
  const now = new Date();
  const from = new Date(now.getTime() - 3_600_000);
  const practitionerId = r.practitionerId ?? null;
  await db.planPolicyRule.updateMany({
    where: { tenantId: fx.tenantId, practitionerId, effectiveTo: null },
    data: { effectiveTo: now, closedByUserId: fx.owner.id },
  });
  const feeOn = r.feeKind !== "NONE";
  const row = await db.planPolicyRule.create({
    data: {
      tenantId: fx.tenantId,
      practitionerId,
      depositKind: r.depositKind,
      depositFixedCents: r.depositKind === "FIXED" ? (r.depositFixedCents ?? null) : null,
      depositPercentBps: r.depositKind === "PERCENT" ? (r.depositPercentBps ?? null) : null,
      feeKind: r.feeKind,
      feeFixedCents: r.feeKind === "FIXED" ? (r.feeFixedCents ?? null) : null,
      feePercentBps: r.feeKind === "PERCENT" ? (r.feePercentBps ?? null) : null,
      feeOnNoShow: feeOn ? (r.feeOnNoShow ?? true) : false,
      feeOnLateCancel: feeOn ? (r.feeOnLateCancel ?? false) : false,
      chargeViaMp: r.chargeViaMp ?? false,
      // La primera versión arranca una hora atrás; la que reemplaza a otra, en el instante del cierre (period_check).
      effectiveFrom: (await db.planPolicyRule.count({ where: { tenantId: fx.tenantId, practitionerId } })) > 0 ? now : from,
      createdByUserId: fx.owner.id,
    },
    select: { id: true },
  });
  return row.id;
}

export type SeededPlan = { programId: string; bookingIds: string[]; at: Date[]; depositId: string | null };

/**
 * Plan PER_SESSION de `sessions` × `cuota` del Titular (responsable), con turno en cada sesión: los primeros `past` ayer
 * (09:00, 10:00… AR) y el resto en los días siguientes a las 10:00 AR. `planRuleId` = la foto (null = plan viejo, sin
 * regla). `depositCents` = la seña PENDING como la deja el alta (C-PSM3; idempotencyKey `plandep:<programId>`).
 */
export async function seedPlan(
  db: PrismaClient,
  fx: AusTenant,
  o: {
    patientId: string;
    title: string;
    sessions: number;
    past?: number;
    /** Hora AR del primer turno de ayer (default 9): dos planes del mismo profesional no se pisan en la agenda. */
    pastHour?: number;
    /** Hora AR de los turnos futuros (default 10). */
    futureHour?: number;
    planRuleId: string | null;
    depositCents?: number;
  }
): Promise<SeededPlan> {
  const cuota = PSM_CENTS.cuota;
  const p = await db.treatmentProgram.create({
    data: {
      tenantId: fx.tenantId,
      patientId: o.patientId,
      practitionerId: fx.practitionerId,
      serviceId: fx.serviceA.id,
      discipline: "KINESIOLOGY",
      title: o.title,
      totalSessions: o.sessions,
      frequency: 1,
      startDate: new Date(),
      pricingMode: "PER_SESSION",
      pricePerSessionCents: cuota,
      planRuleId: o.planRuleId,
    },
    select: { id: true },
  });
  const past = o.past ?? 0;
  const bookingIds: string[] = [];
  const at: Date[] = [];
  for (let i = 1; i <= o.sessions; i++) {
    const when = i <= past ? arAt(arDay(-1), (o.pastHour ?? 9) + i - 1) : arAt(arDay(i - past), o.futureHour ?? 10);
    const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: fx.practitionerId, scheduledFor: when, priceCents: cuota });
    const b = await db.booking.create({
      data: {
        tenantId: fx.tenantId,
        patientId: o.patientId,
        practitionerId: fx.practitionerId,
        serviceId: fx.serviceA.id,
        locationId: fx.locationId,
        scheduledFor: when,
        durationMin: 60,
        status: "CONFIRMED",
        copagoCents: cuota,
        pricedByPlan: true,
        programId: p.id,
        sessionId,
        idempotencyKey: `e2e-psm-${randomUUID()}`,
      },
      select: { id: true },
    });
    bookingIds.push(b.id);
    at.push(when);
  }
  let depositId: string | null = null;
  if (o.depositCents != null) {
    if (!o.planRuleId) throw new Error("seedPlan: una seña necesita la foto del plan");
    depositId = `e2e-psm-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() AT TIME ZONE 'UTC')`,
      depositId,
      fx.tenantId,
      p.id,
      o.patientId,
      fx.practitionerId,
      o.planRuleId,
      o.depositCents,
      `plandep:${p.id}`,
      fx.owner.id
    );
  }
  return { programId: p.id, bookingIds, at, depositId };
}

/**
 * Cargo NO_SHOW PENDING de un turno de plan ya cerrado (molde de `seedFee` de `support/cf6.ts`, con `planRuleId` y
 * `ruleId` NULL como lo deja PSM-FEE): el turno pasa a NO_SHOW en la base y el cargo nace PENDING.
 */
export async function seedPlanFee(
  db: PrismaClient,
  fx: AusTenant,
  o: { bookingId: string; patientId: string; planRuleId: string; cents: number }
): Promise<string> {
  await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, o.bookingId);
  const id = `e2e-psm-fee-${uniqueSuffix()}`;
  await db.$executeRawUnsafe(
    `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "planRuleId", "amountCents",
       "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, 0, 'PENDING', 'STAFF', $8, $9, now() AT TIME ZONE 'UTC')`,
    id,
    fx.tenantId,
    o.bookingId,
    o.patientId,
    fx.practitionerId,
    o.planRuleId,
    o.cents,
    `fee:${randomUUID()}`,
    fx.owner.id
  );
  return id;
}

/** La seña del plan (la viva o la última) tal cual quedó en la base. */
export async function depositOf(db: PrismaClient, programId: string) {
  return db.planDeposit.findFirst({
    where: { programId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      amountCents: true,
      paidVia: true,
      paymentMethod: true,
      collectedById: true,
      paidChargeId: true,
      waiveReason: true,
      planRuleId: true,
    },
  });
}

/** Plata de cada turno del plan, en orden de fecha. */
export async function planBookingsMoney(db: PrismaClient, programId: string) {
  return db.booking.findMany({
    where: { programId },
    orderBy: { scheduledFor: "asc" },
    select: { id: true, scheduledFor: true, paymentStatus: true, onlineDepositCents: true, copagoCents: true, status: true },
  });
}

/**
 * Perfil del paciente › «Planes» → la card del plan desplegada (el cuerpo con el saldo y el panel «Pagos del plan» solo
 * existe desplegado). Con `index` elige entre varias cards (orden de la pestaña).
 */
export async function openPlanCard(page: Page, patientId: string, index = 0): Promise<Locator> {
  await page.goto(`/pacientes/${patientId}`);
  await page.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: /^Planes/ }).click();
  const card = page.getByTestId("plan-card").nth(index);
  await expect(card).toBeVisible();
  const toggle = card.locator("header button[aria-expanded]");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // El panel es diferido (`dynamic()` + lectura): hasta que no carga, «Cargando…».
  await expect(card.getByTestId("plan-payments-panel")).toBeVisible({ timeout: 20_000 });
  return card;
}

/** «$ 1.234,56» → 123456 (montos leídos de la UI; mismo molde que `centsOf` de `support/pp-e2e-b.ts`). */
export function centsOfText(text: string): number {
  const [ent, dec = ""] = text.replace(/[^\d,]/g, "").split(",");
  return Number(ent || "0") * 100 + Number((dec + "00").slice(0, 2));
}

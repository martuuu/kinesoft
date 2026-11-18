/**
 * CF6b W4 · PSM-PERF (`wip-20/cf6-design-psm.md` §B.0.5, C-PSM15, P0-16; INT-W3 «Para W4 · Performance»; W3-REV-8).
 *
 * C-PSM15 (literal): «Configuración: +0 (la regla del plan entra como tercer `json_agg` de `loadBookingPolicyConfigInTx`).
 * Cerrar un turno de plan con cargo posible: +2 (lock y hechos; la regla viene en los hechos). Alta de plan: +1 (regla), y
 * +1 más si nace la seña. `/agenda`: 0 bytes en el first load (`[AUS-U1-8]` sigue verde). Los rótulos «Pagado con el plan»
 * y «Parte paga con el plan $X» los arma el server en lecturas diferidas.»
 *
 * Qué fija, con el query-counter de las suites de perf (sentencias sin BEGIN/COMMIT, sin el `set_config` de RLS ni el ping
 * del pool) y los símbolos REALES con `getActor()` real (solo se mockean la cookie, `next/cache`, el rate-limit y la red de
 * Mercado Pago, que atiende el fake de T5):
 *
 *   [CF6-PSM-PERF1] Configuración +0: `loadConfiguracionPage` cuesta lo mismo (sentencias y tx) para el Titular y para un
 *     Profesional con y sin reglas del plan (la del consultorio y una propia). El techo absoluto lo sigue fijando
 *     `pf2-config-budget` ([PF2-d], sin moverse).
 *   [CF6-PSM-PERF2] cerrar un turno de plan con cargo posible ≤ +2 frente a un turno suelto con multa por turno (BC3), en
 *     las dos vueltas: la pregunta (`feePrompt`, 0 filas) y «Cobrar» (escribe el cargo). Misma cantidad de tx.
 *   [CF6-PSM-PERF3] toggleBilling (marcar a mano, `setBookingCopagoPaid`) +0: un turno de plan con foto y la seña PENDING
 *     cuesta lo mismo que uno de un plan sin foto (C-PSM14 es la MISMA sentencia), ≤ 11 + 1 (`as1c-cobros`, `[CF6-PSM-BK4]`).
 *   [CF6-PSM-PERF4] alta de plan (10 sesiones con turno) con regla y seña: 1 tx, `createPlanInTx` ≤ 60; la seña cuesta +1
 *     dentro de la tx frente a la misma alta sin precio (foto sin seña). Se informa el número.
 *   [CF6-PSM-PERF5] la seña a mano: cobrar (3 turnos → 2 asignaciones), anular y perdonar con el techo medido.
 *   [CF6-PSM-PERF6] el webhook de un pago del plan con la seña PENDING: lo que suma liquidar la seña (PAID ONLINE) frente al
 *     mismo pago en un plan sin seña, con el techo medido.
 *   [CF6-PSM-PERF7] W3-REV-8: abrir «Pagos del plan» de un plan sin foto dispara además `getPlanPolicyForPlan`: +1 action =
 *     +1 tx y +1 sentencia de datos sobre `getActor` + capacidades. El panel cuesta lo mismo sin foto y con foto sin seña;
 *     con la seña PENDING, +3 (PSM-PAYR-D2).
 *   [CF6-PSM-PERF8] la lectura diferida del cargo al abrir un turno de plan ausente (`getBookingFees`, la que `FeeSection`
 *     pide desde INT-W3 también para turnos de plan): 1 tx y no más que la de un turno suelto.
 *
 * Bytes (`/agenda` 0 en el first load) los cuida `[AUS-U1-8]` (`tests/unit/aus-u1-booking-close.test.ts`, regex `NEW` con
 * los módulos de PSM) y el build de ZG (`npm run perf:bundle`).
 *
 * Fixtures chicos y propios (consultorios PRO efímeros): el costo en sentencias de estos caminos no depende del volumen.
 *
 *   PERF_OUT_DIR=<scratchpad> npm run test:perf -- cf6-psm
 *
 * Con `PERF_OUT_DIR` escribe `<PERF_OUT_DIR>/cf6-psm.json` (filas `psm.*`, sin referencia versionada: `compare.ts` las
 * informa como nuevas). Sin `PERF_OUT_DIR` solo imprime la tabla: no ensucia el árbol.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true, remaining: 99, retryAfterMs: 0 }),
  rateLimitedMessage: () => "Demasiados intentos.",
}));

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { isPoolPing, measure, type Measurement, type QueryEvent } from "@/tests/helpers/query-counter";
import { POST } from "@/app/api/webhooks/mercadopago/route";
import { setBookingCopagoPaid, setBookingStatus } from "@/lib/bookings";
import type { ForceFlags } from "@/lib/booking-force-flags";
import { getBookingFees } from "@/lib/booking-fees";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { createPlan, previewPlan } from "@/lib/plans";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { collectPlanDeposit, uncollectPlanDeposit, waivePlanDeposit } from "@/lib/plan-deposits";
import { createPlanPaymentLink } from "@/lib/plan-payments";
import { getPlanPaymentPanel } from "@/lib/plan-payments-staff";
import { getPlanPolicyForPlan } from "@/lib/plan-policy";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { connectFakeAccount, installFakeMp, payFake, resetFakeMp, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.PERF_IT === "1";
const OUT_DIR = process.env.PERF_OUT_DIR;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const CUOTA = 10_000_00;
const SENA = 20_000_00; // 20 % de 10 × $10.000
const SENA15 = 15_000_00;
const LOOSE_FEE = 5_000_00;
const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };

/**
 * Techos. Los «medidos» son lo que dio HEAD 0008c8e (CF6b W3 + INT-W3, Docker local, rol app) en la primera corrida de
 * PSM-PERF: subir uno es una decisión con su motivo, no un ajuste para pasar. El desglose de cada uno está en
 * `wip-20/cf6b-hallazgos.md` § PSM-PERF.
 */
const BUDGET = {
  /**
   * C-PSM15: cerrar un turno de plan con cargo posible, sobre el cierre con cargo de un turno suelto (BC3). Medido el
   * 21-nov: el de plan cuesta 1 MENOS en las dos vueltas (pregunta 9 vs 10, «Cobrar» 19 vs 20): la regla del plan viene
   * en los hechos y la multa por turno se lee aparte. El techo queda en el +2 del contrato.
   */
  closePlanExtra: 2,
  /**
   * `as1c-cobros` `BASELINE_MARK_STATEMENTS` (11) + 1 (FOR UPDATE de T3-Z B3) = `[CF6-PSM-BK4]` `MARK_BUDGET`. Medido el
   * 21-nov: 8 en los tres (plan con foto y seña PENDING, plan sin foto, suelto).
   */
  markPaid: 12,
  /**
   * `plans.perf` `BUDGET.createPlanInTx` (§5 de PLANES; C-CZP4 «sigue en 60»; B.0.5: medido 36 en CF6a con 20 filas).
   * Medido el 21-nov con 10 sesiones con turno: 34 con regla y seña, 33 con regla sin seña, 33 sin foto.
   * CF6d QF-LK (ZA-2): +1 en toda alta (la primitiva del archivo son 2 sentencias): 37 con 20 filas; con 10, 35 / 34 / 34.
   */
  createPlanInTx: 60,
  createPlanTx: 1,
  /** C-PSM15: +1 si nace la seña (la regla se lee siempre, también sin precio). */
  createPlanDepositExtra: 1,
  /**
   * `[CF6-PSM-DEP12]` (medido el 20-nov por PSM-DEP, con `getActor`): cobrar 20, anular 17, perdonar 9. Se re-miden acá
   * con el árbol de W3 y quedan como techo los mismos: lo medido el 21-nov da igual (ver la fila `psm.deposit.*`).
   */
  depositCollect: 20,
  depositUncollect: 17,
  depositWaive: 9,
  /**
   * El webhook de un pago del plan con la seña PENDING, sobre el MISMO pago en un plan sin seña: liquidar la seña en la
   * misma tx (`settlePlanDepositForPlanChargeInTx`: la seña ya viene tomada por `lockPlanMoneyInTx`, así que es el
   * UPDATE … RETURNING a PAID(ONLINE) más su `auditInTx`). Medido el 21-nov: 23 sin seña, 25 con la seña; 5 tx los dos.
   */
  webhookDepositExtra: 2,
  /**
   * PSM-PAYR-D2: el panel con la seña PENDING lee la fila de la seña (+1: `updatedAt` del CAS, medio, motivo) y, para lo
   * pedido y `collectBlocked`, sesiones y turnos (+2) con la fórmula del link. Sin seña cuesta lo mismo que antes. Medido el
   * 21-nov: 8 sin foto, 8 con foto sin seña, 11 con la seña PENDING (2 turnos).
   */
  panelPendingDepositExtra: 3,
  /** W3-REV-8: `getPlanPolicyForPlan` = 1 tx y 1 sentencia sobre `getActor` + `capabilitiesForActor` (P0-14). */
  policyForPlanData: 1,
} as const;

type Row = { scenario: string; statements: number; transactions: number; dbMs: number; wallMs: number; inTx?: number[]; note?: string };
type FeeDecision = { decision: "charge" | "skip"; quoteCents: number };
const withFee = (fee: FeeDecision) => ({ fee }) as unknown as ForceFlags;
const v = (d: Date) => d.toISOString();

function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) => {
    switch (r.defaultResolution) {
      case "move":
        return { index: r.index, kind: "move", at: r.suggestion };
      case "adopt":
        return { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt };
      default:
        return { index: r.index, kind: r.defaultResolution };
    }
  });
}

/** Eventos de la última `measure()` (el recorder global los conserva hasta la próxima medición; ver `plans.perf`). */
function lastEvents(): QueryEvent[] {
  return (globalThis as unknown as { __kineQueryRecorder?: { events: QueryEvent[] } }).__kineQueryRecorder?.events ?? [];
}
const isTxMark = (q: string) => /^(BEGIN|COMMIT|ROLLBACK)\b/i.test(q.trim());
const isGuc = (q: string) => /set_config\('app\.current_tenant_id'/.test(q) || isPoolPing(q);
/** Sentencias dentro de cada tx (BEGIN..COMMIT), en orden. Válido para un flujo secuencial (las escrituras medidas). */
function inTxBreakdown(): number[] {
  const out: number[] = [];
  let cur: number | null = null;
  for (const e of lastEvents()) {
    const q = e.query.trim();
    if (/^BEGIN\b/i.test(q)) cur = 0;
    else if (/^(COMMIT|ROLLBACK)\b/i.test(q)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else if (!isTxMark(q) && !isGuc(q) && cur !== null) cur++;
  }
  return out;
}

describe.skipIf(!RUN)("[CF6-PSM-PERF] seña y multa del plan: sentencias (C-PSM15, B.0.5)", () => {
  let db: PrismaClient;
  /** K: el consultorio de la multa (regla del plan del consultorio + multa por turno), sin Mercado Pago. */
  let K: EphemeralTenant;
  let pro2: { userId: string; practitionerId: string };
  let clinicRule: string;
  let rule15: string;
  const rows: Row[] = [];
  let seq = 0;
  let weekSeq = 40;

  function record(scenario: string, m: Measurement, extra: Partial<Row> = {}): Row {
    const row: Row = { scenario, statements: m.statements, transactions: m.transactions, dbMs: m.dbMs, wallMs: m.wallMs, ...extra };
    rows.push(row);
    return row;
  }
  /** Warm-up + 1 medición, para lecturas (los conteos son deterministas; el wall-clock es informativo). */
  async function warmMeasure<T>(fn: () => Promise<T>) {
    await fn();
    return measure(fn);
  }

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  type RuleOpts = {
    tenant?: EphemeralTenant;
    practitionerId?: string | null;
    deposit?: { kind: "PERCENT"; bps: number } | { kind: "FIXED"; cents: number } | null;
    fee?: { kind: "PERCENT"; bps: number } | { kind: "FIXED"; cents: number } | null;
    chargeViaMp?: boolean;
    closed?: boolean;
  };
  /** Una versión de `PlanPolicyRule` por el owner (vigente salvo `closed`). Multa por ausente y tardía si está prendida. */
  async function rule(o: RuleOpts): Promise<string> {
    const t = o.tenant ?? K;
    const id = `psmperf-rule-${uniqueSuffix()}`;
    const dep = o.deposit ?? null;
    const fee = o.fee ?? null;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom",
         "effectiveTo", "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, '2026-01-01 00:00:00'::timestamp, $12::timestamp, $13)`,
      id,
      t.tenantId,
      o.practitionerId ?? null,
      dep ? dep.kind : "NONE",
      dep?.kind === "FIXED" ? dep.cents : null,
      dep?.kind === "PERCENT" ? dep.bps : null,
      fee ? fee.kind : "NONE",
      fee?.kind === "FIXED" ? fee.cents : null,
      fee?.kind === "PERCENT" ? fee.bps : null,
      fee != null,
      o.chargeViaMp ?? false,
      o.closed ? "2026-02-01 00:00:00" : null,
      t.userId
    );
    return id;
  }

  type Plan = { programId: string; patientId: string; bookingIds: string[] };
  /**
   * Plan PER_SESSION de 10 × $10.000 con la foto `planRuleId` (o NULL) y `bookings` turnos CONFIRMED: el primero a
   * `firstInMs` de ahora (pasado = se puede marcar Ausente) y el resto futuros.
   */
  async function plan(o: { tenant?: EphemeralTenant; planRuleId: string | null; bookings?: number; firstInMs?: number }): Promise<Plan> {
    const t = o.tenant ?? K;
    const patientId = await addPatient(db, t, { firstName: "Ana", lastName: "Pérez" });
    const p = await db.treatmentProgram.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        title: `Plan PSM-PERF ${uniqueSuffix()}`,
        totalSessions: 10,
        frequency: 1,
        startDate: new Date(),
        discipline: "KINESIOLOGY",
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        pricingMode: "PER_SESSION",
        pricePerSessionCents: CUOTA,
        planRuleId: o.planRuleId,
      },
      select: { id: true },
    });
    const bookingIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      seq += 1;
      const when = i === 1 && o.firstInMs != null ? new Date(Date.now() + o.firstInMs + seq * 60_000) : new Date(Date.now() + (i + 1) * DAY + seq * 60_000);
      const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: t.practitionerId, scheduledFor: when, priceCents: CUOTA });
      if (i > (o.bookings ?? 0)) continue;
      const b = await db.booking.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          practitionerId: t.practitionerId,
          serviceId: t.serviceId,
          scheduledFor: when,
          durationMin: 45,
          status: "CONFIRMED",
          copagoCents: CUOTA,
          pricedByPlan: true,
          programId: p.id,
          sessionId,
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
      bookingIds.push(b.id);
    }
    return { programId: p.id, patientId, bookingIds };
  }
  /** Un turno suelto CONFIRMED con paciente, a `inMs` de ahora (pasado por defecto: se puede marcar Ausente). */
  async function looseBooking(inMs = -2 * HOUR): Promise<string> {
    seq += 1;
    const patientId = await addPatient(db, K, { firstName: "Ana", lastName: "Pérez" });
    const b = await db.booking.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        practitionerId: K.practitionerId,
        serviceId: K.serviceId,
        scheduledFor: new Date(Date.now() + inMs + seq * 60_000),
        durationMin: 45,
        status: "CONFIRMED",
        copagoCents: CUOTA,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    return b.id;
  }
  /** La seña PENDING del plan (como la deja el alta de C-PSM3). */
  async function deposit(p: Plan, o: { tenant?: EphemeralTenant; planRuleId: string; amount: number }): Promise<string> {
    const t = o.tenant ?? K;
    const id = `psmperf-dep-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
      id,
      t.tenantId,
      p.programId,
      p.patientId,
      t.practitionerId,
      o.planRuleId,
      o.amount,
      `plandep:${p.programId}`,
      t.userId
    );
    return id;
  }
  const bookingRow = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const depVersion = async (id: string) => (await db.planDeposit.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    pro2 = await addPractitioner(db, K);
    await db.practitionerService.create({
      data: { tenantId: K.tenantId, practitionerId: pro2.practitionerId, serviceId: K.serviceId, enabled: true },
    });
    // Consultorio: seña 20 % y multa 100 % de la sesión (sin MP: el cierre no arma link, igual que la multa por turno).
    clinicRule = await rule({ deposit: { kind: "PERCENT", bps: 2000 }, fee: { kind: "PERCENT", bps: 10_000 } });
    // pro2: regla propia apagada (manda en bloque, D-CF6-B3): sus planes nacen sin foto.
    await rule({ practitionerId: pro2.practitionerId });
    // La foto de los planes de la seña a mano (= `[CF6-PSM-DEP12]`): versión cerrada, seña fija $15.000.
    rule15 = await rule({ deposit: { kind: "FIXED", cents: SENA15 }, fee: { kind: "FIXED", cents: LOOSE_FEE }, closed: true });
    // Multa POR TURNO del consultorio (BC3): la del turno suelto de la comparación; no rige en un turno de plan (D-CF6-B8).
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', $3, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $4)`,
      `psmperf-afr-${uniqueSuffix()}`,
      K.tenantId,
      LOOSE_FEE,
      K.userId
    );
  }, 600_000);

  afterAll(async () => {
    asAnonymous();
    console.table(
      rows.map((r) => ({ escenario: r.scenario, st: r.statements, tx: r.transactions, inTx: r.inTx?.join("+") ?? "", dbMs: r.dbMs, wallMs: r.wallMs, nota: r.note ?? "" }))
    );
    if (OUT_DIR) {
      mkdirSync(OUT_DIR, { recursive: true });
      writeFileSync(
        join(OUT_DIR, "cf6-psm.json"),
        JSON.stringify({ measuredAt: new Date().toISOString(), role: process.env.PERF_ROLE ?? "app", rows: rows.map((r) => ({ ...r, runs: 1 })) }, null, 2) + "\n"
      );
    }
    await K?.cleanup();
    await db?.$disconnect();
  }, 600_000);

  // ── [CF6-PSM-PERF1] Configuración +0 ──────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PERF1] Configuración +0: el loader cuesta lo mismo con y sin reglas del plan (Titular y Profesional)", async () => {
    const C = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    try {
      const P = await addPractitioner(db, C);
      const load = async (userId: string) => {
        asUser(userId);
        const actor = await getActor();
        const caps = await capabilitiesForActor(actor);
        return (await warmMeasure(() => loadConfiguracionPage(actor, caps))).m;
      };
      const titBefore = await load(C.userId);
      const proBefore = await load(P.userId);
      // La del consultorio y una propia del Profesional (las dos vigentes) + una versión cerrada de cada una.
      await rule({ tenant: C, deposit: { kind: "PERCENT", bps: 1000 }, fee: { kind: "FIXED", cents: 1_000_00 }, closed: true });
      await rule({ tenant: C, deposit: { kind: "PERCENT", bps: 2000 }, fee: { kind: "PERCENT", bps: 10_000 } });
      await rule({ tenant: C, practitionerId: P.practitionerId, fee: { kind: "FIXED", cents: 5_000_00 }, closed: true });
      await rule({ tenant: C, practitionerId: P.practitionerId, fee: { kind: "FIXED", cents: 3_000_00 } });
      expect(await db.planPolicyRule.count({ where: { tenantId: C.tenantId } })).toBe(4);
      const titAfter = await load(C.userId);
      const proAfter = await load(P.userId);
      record("psm.configuracion.titular", titAfter, { note: `sin reglas del plan: ${titBefore.statements} st / ${titBefore.transactions} tx` });
      record("psm.configuracion.pro", proAfter, { note: `sin reglas del plan: ${proBefore.statements} st / ${proBefore.transactions} tx` });
      expect(titAfter.statements).toBe(titBefore.statements);
      expect(titAfter.transactions).toBe(titBefore.transactions);
      expect(proAfter.statements).toBe(proBefore.statements);
      expect(proAfter.transactions).toBe(proBefore.transactions);
    } finally {
      asAnonymous();
      await C.cleanup();
    }
  });

  // ── [CF6-PSM-PERF2] cerrar un turno de plan con cargo posible ─────────────────────────────────────────────────────

  it("[CF6-PSM-PERF2] Ausente en un turno de plan con foto: pregunta y «Cobrar» ≤ +2 sobre un turno suelto con multa", async () => {
    asUser(K.userId);
    // Warm-up de los dos caminos (la primera action del proceso paga carga de módulos y cachés del actor).
    const wl = await looseBooking();
    await setBookingStatus(wl, "NO_SHOW", v((await bookingRow(wl)).updatedAt));
    const wp = await plan({ planRuleId: clinicRule, bookings: 1, firstInMs: -2 * HOUR });
    await setBookingStatus(wp.bookingIds[0], "NO_SHOW", v((await bookingRow(wp.bookingIds[0])).updatedAt));

    // Turno suelto: la pregunta (0 filas) y «Cobrar» con la multa por turno ($5.000).
    const lid = await looseBooking();
    const l0 = await bookingRow(lid);
    const lAsk = await measure(() => setBookingStatus(lid, "NO_SHOW", v(l0.updatedAt)));
    expect(lAsk.result).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: LOOSE_FEE } });
    const lCharge = await measure(() => setBookingStatus(lid, "NO_SHOW", v(l0.updatedAt), withFee({ decision: "charge", quoteCents: LOOSE_FEE })));
    expect(lCharge.result).toMatchObject({ ok: true });

    // Turno de plan con foto: la pregunta (100 % de la cuota) y «Cobrar».
    const p = await plan({ planRuleId: clinicRule, bookings: 1, firstInMs: -2 * HOUR });
    const pid = p.bookingIds[0];
    const p0 = await bookingRow(pid);
    const pAsk = await measure(() => setBookingStatus(pid, "NO_SHOW", v(p0.updatedAt)));
    expect(pAsk.result).toMatchObject({ ok: false, feePrompt: { kind: "NO_SHOW", quoteCents: CUOTA, prepaidCents: 0 } });
    const pCharge = await measure(() => setBookingStatus(pid, "NO_SHOW", v(p0.updatedAt), withFee({ decision: "charge", quoteCents: CUOTA })));
    expect(pCharge.result).toMatchObject({ ok: true });

    // Turno de plan SIN foto (planes de antes de CF6b): no pregunta; el cierre de siempre.
    const old = await plan({ planRuleId: null, bookings: 1, firstInMs: -2 * HOUR });
    const o0 = await bookingRow(old.bookingIds[0]);
    const oClose = await measure(() => setBookingStatus(old.bookingIds[0], "NO_SHOW", v(o0.updatedAt)));
    expect(oClose.result).toMatchObject({ ok: true });
    expect(oClose.result).not.toHaveProperty("feePrompt");
    asAnonymous();

    record("psm.close.loose.ask", lAsk.m, { note: "multa por turno (BC3), pregunta sin escribir" });
    record("psm.close.loose.charge", lCharge.m, { note: "«Cobrar»: escribe el cargo" });
    record("psm.close.plan.ask", pAsk.m, { note: `+${pAsk.m.statements - lAsk.m.statements} sobre el suelto` });
    record("psm.close.plan.charge", pCharge.m, { note: `+${pCharge.m.statements - lCharge.m.statements} sobre el suelto` });
    record("psm.close.plan.noSnapshot", oClose.m, { note: "plan sin foto: sin pregunta" });

    // Efecto observable: un cargo en cada uno; el de plan con la foto y sin `ruleId`.
    expect(await db.bookingFee.findMany({ where: { bookingId: lid }, select: { planRuleId: true, amountCents: true } })).toEqual([
      { planRuleId: null, amountCents: LOOSE_FEE },
    ]);
    expect(await db.bookingFee.findMany({ where: { bookingId: pid }, select: { planRuleId: true, ruleId: true, amountCents: true } })).toEqual([
      { planRuleId: clinicRule, ruleId: null, amountCents: CUOTA },
    ]);

    expect(pAsk.m.statements - lAsk.m.statements).toBeLessThanOrEqual(BUDGET.closePlanExtra);
    expect(pCharge.m.statements - lCharge.m.statements).toBeLessThanOrEqual(BUDGET.closePlanExtra);
    expect(pAsk.m.transactions).toBe(lAsk.m.transactions);
    expect(pCharge.m.transactions).toBe(lCharge.m.transactions);
    console.info(
      `[CF6-PSM-PERF2] cierre: suelto ${lAsk.m.statements}/${lCharge.m.statements} · plan ${pAsk.m.statements}/${pCharge.m.statements} · plan sin foto ${oClose.m.statements} (pregunta/cobrar)`
    );
  });

  // ── [CF6-PSM-PERF3] toggleBilling +0 ──────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PERF3] marcar a mano un turno de plan con foto y seña PENDING = uno de un plan sin foto (+0), ≤ 12", async () => {
    asUser(K.userId);
    const warm = await plan({ planRuleId: null, bookings: 1 });
    await setBookingCopagoPaid(warm.bookingIds[0], { paid: true, method: "CASH" }, v((await bookingRow(warm.bookingIds[0])).updatedAt));

    const withSnap = await plan({ planRuleId: clinicRule, bookings: 1 });
    await deposit(withSnap, { planRuleId: clinicRule, amount: SENA });
    const old = await plan({ planRuleId: null, bookings: 1 });
    const lid = await looseBooking(2 * DAY);
    const mark = async (id: string) => measure(async () => setBookingCopagoPaid(id, { paid: true, method: "CASH" }, v((await bookingRow(id)).updatedAt)));
    // `bookingRow` dentro de `measure` va por el owner (otro cliente, no contado): mide solo la action.
    const a = await mark(withSnap.bookingIds[0]);
    const b = await mark(old.bookingIds[0]);
    const c = await mark(lid);
    asAnonymous();
    for (const x of [a, b, c]) expect(x.result).toMatchObject({ ok: true });
    record("psm.markPaid.planWithDeposit", a.m, { note: "foto + seña PENDING (no es crédito)" });
    record("psm.markPaid.planNoSnapshot", b.m);
    record("psm.markPaid.loose", c.m, { note: "informativo" });
    expect((await bookingRow(withSnap.bookingIds[0])).paymentStatus).toBe("PAID");
    expect(a.m.statements).toBe(b.m.statements);
    expect(a.m.transactions).toBe(b.m.transactions);
    expect(a.m.statements).toBeLessThanOrEqual(BUDGET.markPaid);
    expect(a.m.transactions).toBe(1);
  });

  // ── [CF6-PSM-PERF4] alta de plan con regla y seña ─────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PERF4] alta con regla y seña (10 sesiones con turno): 1 tx, ≤ 60 adentro; la seña +1 frente a sin precio", async () => {
    asUser(K.userId);
    const newPlan = async (o: { practitionerId?: string; priced: boolean }) => {
      const patientId = await addPatient(db, K, { firstName: "Ana", lastName: "Pérez" });
      weekSeq += 12;
      const start = new Date(Date.UTC(2031, 0, 6) + weekSeq * 7 * DAY);
      const input: PlanCreateInput = {
        idempotencyKey: randomUUID(),
        patientId,
        discipline: "KINESIOLOGY",
        practitionerId: o.practitionerId ?? K.practitionerId,
        serviceId: K.serviceId,
        locationId: null,
        schedule: LUN_10,
        startDayKey: start.toISOString().slice(0, 10),
        totalSessions: 10,
        pricing: o.priced ? { mode: "PER_SESSION", pricePerSessionCents: CUOTA } : null,
        rows: [],
        stateToken: "x",
      };
      const pv = await previewPlan(input);
      if (!pv.ok) throw new Error(`preview: ${pv.error}`);
      const r = await measure(() => createPlan({ ...input, stateToken: pv.preview.stateToken, rows: acceptDefaults(pv.preview) }));
      const inTx = inTxBreakdown();
      if (!r.result.ok || !("programId" in r.result)) throw new Error(`createPlan: ${JSON.stringify(r.result)}`);
      return { programId: r.result.programId, m: r.m, inTx };
    };
    await newPlan({ priced: true }); // warm-up
    const withDep = await newPlan({ priced: true });
    const noDep = await newPlan({ priced: false });
    const noRule = await newPlan({ practitionerId: pro2.practitionerId, priced: true });
    asAnonymous();
    record("psm.createPlan.ruleAndDeposit", withDep.m, { inTx: withDep.inTx, note: "10 sesiones con turno; foto + seña PENDING" });
    record("psm.createPlan.ruleNoDeposit", noDep.m, { inTx: noDep.inTx, note: "sin precio: foto sin seña" });
    record("psm.createPlan.noRule", noRule.m, { inTx: noRule.inTx, note: "regla propia apagada: sin foto (otro responsable: el aviso post-commit suma afuera)" });

    // Efecto observable: foto y seña de $20.000 en el primero; foto sin seña en el segundo; nada en el tercero.
    const prog = (id: string) => db.treatmentProgram.findUniqueOrThrow({ where: { id }, select: { planRuleId: true } });
    expect(await prog(withDep.programId)).toEqual({ planRuleId: clinicRule });
    expect(await db.planDeposit.findMany({ where: { programId: withDep.programId }, select: { status: true, amountCents: true } })).toEqual([
      { status: "PENDING", amountCents: SENA },
    ]);
    expect(await prog(noDep.programId)).toEqual({ planRuleId: clinicRule });
    expect(await db.planDeposit.count({ where: { programId: noDep.programId } })).toBe(0);
    expect(await prog(noRule.programId)).toEqual({ planRuleId: null });
    expect(await db.booking.count({ where: { programId: withDep.programId, status: { not: "CANCELLED" } } })).toBe(10);

    expect(withDep.m.transactions).toBe(BUDGET.createPlanTx);
    expect(withDep.inTx).toHaveLength(1);
    expect(withDep.inTx[0]).toBeLessThanOrEqual(BUDGET.createPlanInTx);
    expect(withDep.inTx[0] - noDep.inTx[0]).toBe(BUDGET.createPlanDepositExtra);
    console.info(
      `[CF6-PSM-PERF4] createPlanInTx: regla + seña ${withDep.inTx[0]} · regla sin seña ${noDep.inTx[0]} · sin foto ${noRule.inTx[0]} (total con getActor y post-commit: ${withDep.m.statements})`
    );
  });

  // ── [CF6-PSM-PERF5] la seña a mano ────────────────────────────────────────────────────────────────────────────────

  it("[CF6-PSM-PERF5] cobrar (3 turnos), anular y perdonar la seña con el techo medido", async () => {
    asUser(K.userId);
    // Warm-up del camino completo en otro plan.
    const wp = await plan({ planRuleId: rule15, bookings: 3 });
    const wd = await deposit(wp, { planRuleId: rule15, amount: SENA15 });
    await collectPlanDeposit({ depositId: wd, method: "CASH", expectedUpdatedAt: await depVersion(wd) });
    await uncollectPlanDeposit({ depositId: wd, expectedUpdatedAt: await depVersion(wd) });
    await waivePlanDeposit({ depositId: wd, expectedUpdatedAt: await depVersion(wd) });

    const p = await plan({ planRuleId: rule15, bookings: 3 });
    const d = await deposit(p, { planRuleId: rule15, amount: SENA15 });
    const v0 = await depVersion(d);
    const c = await measure(() => collectPlanDeposit({ depositId: d, method: "CASH", expectedUpdatedAt: v0 }));
    expect(c.result).toMatchObject({ ok: true, data: { coveredBookings: 2, markedPaid: 1 } });
    const v1 = await depVersion(d);
    const u = await measure(() => uncollectPlanDeposit({ depositId: d, expectedUpdatedAt: v1 }));
    expect(u.result).toMatchObject({ ok: true, data: { unmarked: 1 } });
    const v2 = await depVersion(d);
    const w = await measure(() => waivePlanDeposit({ depositId: d, expectedUpdatedAt: v2 }));
    expect(w.result).toMatchObject({ ok: true });
    asAnonymous();
    expect(await db.planDeposit.findUniqueOrThrow({ where: { id: d }, select: { status: true } })).toEqual({ status: "WAIVED" });

    record("psm.deposit.collect", c.m, { note: "seña $15.000, 3 turnos → 2 asignaciones, 1 PAID" });
    record("psm.deposit.uncollect", u.m, { note: "2 asignaciones, 1 turno a desmarcar" });
    record("psm.deposit.waive", w.m);
    for (const x of [c, u, w]) expect(x.m.transactions).toBe(1);
    expect(c.m.statements).toBeLessThanOrEqual(BUDGET.depositCollect);
    expect(u.m.statements).toBeLessThanOrEqual(BUDGET.depositUncollect);
    expect(w.m.statements).toBeLessThanOrEqual(BUDGET.depositWaive);
    console.info(`[CF6-PSM-PERF5] seña: cobrar ${c.m.statements} · anular ${u.m.statements} · perdonar ${w.m.statements}`);
  });

  // ── [CF6-PSM-PERF8] la lectura diferida del cargo de un turno de plan ─────────────────────────────────────────────

  it("[CF6-PSM-PERF8] `getBookingFees` de un turno de plan ausente: 1 tx, lo mismo que la de un turno suelto", async () => {
    // Con cargo (los cobra el drawer) y sin cargo (ofrece «Generar cargo»), en los dos.
    const closeSql = (id: string) => db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = $2 WHERE id = $1`, id, K.userId);
    asUser(K.userId);
    const lWith = await looseBooking();
    const l0 = await bookingRow(lWith);
    expect(await setBookingStatus(lWith, "NO_SHOW", v(l0.updatedAt), withFee({ decision: "charge", quoteCents: LOOSE_FEE }))).toMatchObject({ ok: true });
    const pWith = await plan({ planRuleId: clinicRule, bookings: 1, firstInMs: -2 * HOUR });
    const p0 = await bookingRow(pWith.bookingIds[0]);
    expect(await setBookingStatus(pWith.bookingIds[0], "NO_SHOW", v(p0.updatedAt), withFee({ decision: "charge", quoteCents: CUOTA }))).toMatchObject({ ok: true });
    const lGen = await looseBooking();
    await closeSql(lGen);
    const pGen = await plan({ planRuleId: clinicRule, bookings: 1, firstInMs: -2 * HOUR });
    await closeSql(pGen.bookingIds[0]);

    const lw = await warmMeasure(() => getBookingFees(lWith));
    const pw = await warmMeasure(() => getBookingFees(pWith.bookingIds[0]));
    const lg = await warmMeasure(() => getBookingFees(lGen));
    const pg = await warmMeasure(() => getBookingFees(pGen.bookingIds[0]));
    const gate = await measure(async () => capabilitiesForActor(await getActor()));
    asAnonymous();

    expect(pw.result).toMatchObject({ ok: true, data: { fees: [{ amountCents: CUOTA }] } });
    expect(pg.result).toMatchObject({ ok: true, data: { fees: [], generate: { kind: "NO_SHOW", quoteCents: CUOTA, scope: "plan" } } });
    expect(lg.result).toMatchObject({ ok: true, data: { generate: { quoteCents: LOOSE_FEE } } });
    record("psm.feeRead.loose.withFee", lw.m, { note: `getActor + capacidades = ${gate.m.statements}` });
    record("psm.feeRead.plan.withFee", pw.m, { note: "PSM-U-AG-H1: +1 action diferida al abrir un turno de plan ausente" });
    record("psm.feeRead.loose.generate", lg.m);
    record("psm.feeRead.plan.generate", pg.m);
    // Medido el 21-nov: con cargo 3 = 3; «Generar cargo» 3 en el plan y 4 en el suelto (la regla del plan viene en los
    // hechos, C-PSM15; la multa por turno se lee aparte). El plan no paga más que el suelto.
    expect(pw.m.statements).toBe(lw.m.statements);
    expect(pg.m.statements).toBeLessThanOrEqual(lg.m.statements);
    for (const x of [lw, pw, lg, pg]) expect(x.m.transactions - gate.m.transactions).toBe(1);
  });

  // ── [CF6-PSM-PERF6] y [CF6-PSM-PERF7]: Mercado Pago (fake) y el panel del plan ────────────────────────────────────

  describe("con Mercado Pago (fake de T5)", () => {
    let W: EphemeralTenant;
    let wRule: string;
    let fake: InstalledFakeMp | null = null;

    beforeAll(async () => {
      resetFakeMp();
      W = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
      await connectFakeAccount(db, W, {});
      fake = installFakeMp({ webhook: POST, reset: false });
      wRule = await rule({ tenant: W, deposit: { kind: "PERCENT", bps: 2000 }, fee: { kind: "PERCENT", bps: 10_000 }, chargeViaMp: true });
    }, 600_000);
    afterAll(async () => {
      asAnonymous();
      fake?.uninstall();
      fake = null;
      await W?.cleanup();
    }, 600_000);

    async function planLink(programId: string) {
      const r = await createPlanPaymentLink({ programId, idempotencyKey: randomUUID() });
      if (!r.ok) throw new Error(`createPlanPaymentLink: ${r.error}`);
      return db.onlineCharge.findUniqueOrThrow({ where: { id: r.data.chargeId } });
    }

    it("[CF6-PSM-PERF6] webhook de un pago del plan con la seña PENDING: liquidarla suma lo medido sobre el mismo pago sin seña", async () => {
      asUser(W.userId);
      // Warm-up: un pago del plan sin seña (credencial, módulos y cachés del webhook).
      const warm = await plan({ tenant: W, planRuleId: null });
      await payFake((await planLink(warm.programId)).preferenceId!, "approved");

      const ctl = await plan({ tenant: W, planRuleId: null });
      const ctlLink = await planLink(ctl.programId);
      const withDep = await plan({ tenant: W, planRuleId: wRule });
      const d = await deposit(withDep, { tenant: W, planRuleId: wRule, amount: SENA });
      const depLink = await planLink(withDep.programId);
      asAnonymous();

      const a = await measure(() => payFake(ctlLink.preferenceId!, "approved"));
      const b = await measure(() => payFake(depLink.preferenceId!, "approved"));
      expect(a.result.webhookStatus).toBe(200);
      expect(b.result.webhookStatus).toBe(200);
      // Efecto observable: los dos cobros PAID y la seña PAID(ONLINE) con el cobro que la saldó.
      expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: ctlLink.id } })).status).toBe("PAID");
      expect((await db.onlineCharge.findUniqueOrThrow({ where: { id: depLink.id } })).status).toBe("PAID");
      expect(await db.planDeposit.findUniqueOrThrow({ where: { id: d }, select: { status: true, paidVia: true, paidChargeId: true } })).toEqual({
        status: "PAID",
        paidVia: "ONLINE",
        paidChargeId: depLink.id,
      });

      record("psm.webhook.planPay.noDeposit", a.m, { note: "control: pago del plan sin seña" });
      record("psm.webhook.planPay.withDeposit", b.m, { note: `+${b.m.statements - a.m.statements}: la seña PENDING pasa a PAID(ONLINE)` });
      expect(b.m.transactions).toBe(a.m.transactions);
      expect(b.m.statements - a.m.statements).toBeLessThanOrEqual(BUDGET.webhookDepositExtra);
      console.info(`[CF6-PSM-PERF6] webhook: sin seña ${a.m.statements} st / ${a.m.transactions} tx · con seña ${b.m.statements} / ${b.m.transactions}`);
    });

    it("[CF6-PSM-PERF7] W3-REV-8: el panel cuesta lo mismo con o sin seña; un plan sin foto suma `getPlanPolicyForPlan` (+1 tx, +1 sentencia)", async () => {
      const noSnap = await plan({ tenant: W, planRuleId: null, bookings: 2 });
      const snapNoDep = await plan({ tenant: W, planRuleId: wRule, bookings: 2 });
      const withDep = await plan({ tenant: W, planRuleId: wRule, bookings: 2 });
      await deposit(withDep, { tenant: W, planRuleId: wRule, amount: SENA });
      asUser(W.userId);
      const panelNoSnap = await warmMeasure(() => getPlanPaymentPanel({ programId: noSnap.programId }));
      const panelSnap = await warmMeasure(() => getPlanPaymentPanel({ programId: snapNoDep.programId }));
      const panelDep = await warmMeasure(() => getPlanPaymentPanel({ programId: withDep.programId }));
      const policy = await warmMeasure(() => getPlanPolicyForPlan({ practitionerId: W.practitionerId }));
      const gate = await measure(async () => capabilitiesForActor(await getActor()));
      asAnonymous();

      expect(panelNoSnap.result).toMatchObject({ ok: true });
      expect(panelDep.result).toMatchObject({ ok: true, data: { deposit: { status: "PENDING", amountCents: SENA } } });
      expect(policy.result).toMatchObject({ ok: true, data: { snapshotId: wRule, hasFee: true } });

      record("psm.panel.noSnapshot", panelNoSnap.m, { note: "+ getPlanPolicyForPlan (fila siguiente) al montar" });
      record("psm.panel.snapshotNoDeposit", panelSnap.m, { note: "foto sin seña: como antes" });
      record("psm.panel.withDeposit", panelDep.m, { note: "PSM-PAYR-D2: seña PENDING +3 (fila, sesiones y turnos)" });
      record("psm.panel.policyForPlan", policy.m, { note: `W3-REV-8; getActor + capacidades = ${gate.m.statements} st / ${gate.m.transactions} tx` });

      expect(panelSnap.m.statements).toBe(panelNoSnap.m.statements);
      expect(panelDep.m.statements - panelNoSnap.m.statements).toBe(BUDGET.panelPendingDepositExtra);
      expect(panelDep.m.transactions).toBe(panelNoSnap.m.transactions);
      // W3-REV-8 en números: abrir el panel de un plan sin foto (todos los de antes de CF6b) = panel + la regla vigente.
      const openNoSnap = { statements: panelNoSnap.m.statements + policy.m.statements, transactions: panelNoSnap.m.transactions + policy.m.transactions };
      rows.push({ scenario: "psm.panel.open.noSnapshot", ...openNoSnap, dbMs: 0, wallMs: 0, note: "W3-REV-8: 2 actions (panel + getPlanPolicyForPlan)" });
      expect(openNoSnap.transactions).toBe(panelNoSnap.m.transactions + 1);
      expect(policy.m.statements - gate.m.statements).toBe(BUDGET.policyForPlanData);
      expect(policy.m.transactions - gate.m.transactions).toBe(1);
      console.info(
        `[CF6-PSM-PERF7] panel ${panelNoSnap.m.statements} st / ${panelNoSnap.m.transactions} tx (con seña ${panelDep.m.statements}) · getPlanPolicyForPlan ${policy.m.statements} / ${policy.m.transactions}`
      );
    });
  });
});

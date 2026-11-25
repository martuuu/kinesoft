/**
 * M38 `20261120120000_cf6_plan_sena_multa` · tanda CF6b, ola W0, sesión PSM-MIG (20-nov). Contrato: §B.2 de
 * `wip-20/cf6-design-psm.md` (SQL LITERAL, el párrafo de `schema.prisma` y los «Gates de precheck de M38»), las enmiendas
 * P0-1..P0-5 de §B.0 y los tests de §B.6. ADR-052 (enmienda ADR-044 y ADR-048).
 * Seña y multa PROPIAS del plan: la regla del plan versionada (PlanPolicyRule), la foto en el plan (TreatmentProgram.
 * planRuleId), la seña (PlanDeposit), la segunda fuente de la asignación (OnlineChargeAllocation.depositId, `chargeId`
 * nullable) y el cargo de un turno de plan (BookingFee.planRuleId, `ruleId` nullable); 2 guards nuevos y 3 funciones
 * reemplazadas (M28/M33 LITERAL + ramas nuevas).
 *
 * Qué se prueba (molde cf6-gd-mig / cf6-ejp-mig / aus-mig / pp-mig2; corre igual en `test:integration`, `:owner` y `:service`,
 * y adentro de cada caso de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con
 * `asApp` —RLS aplicado— y como `kinesoft_service` —el canal del webhook—). SQL crudo con columnas explícitas: el test prueba
 * la BASE, no el schema de Prisma (salvo [CF6-MIG38-2], que mira además el cliente generado).
 *   [CF6-MIG38-1] El archivo: aditivo (fuera de los comentarios: sin DROP de objetos, sin UPDATE / DELETE de datos, sin GRANT,
 *                 sin SET NOT NULL ni NOT VALID; los ÚNICOS DROP son los 2 «DROP NOT NULL» de la relajación expand), BEGIN +
 *                 lock_timeout + el LOCK de las 3 tablas como primera sentencia + COMMIT, posterior a M37, en PENDING con su
 *                 sha256; las 3 funciones reemplazadas = el cuerpo de M28/M33 del repo LÍNEA POR LÍNEA salvo las líneas
 *                 que M38 cambia a propósito (lista exacta), y el md5 de esos cuerpos viejos = M38_REPLACED_MD5.
 *   [CF6-MIG38-2] Objetos con su definición exacta (columnas, CHECK, FK, índices con su WHERE, triggers, funciones con md5,
 *                 INVOKER y search_path) y el cliente de Prisma generado con los modelos y campos de §B.2.
 *   [CF6-MIG38-3] Las 2 tablas: CHECK y parciales de PlanPolicyRule (una vigente por consultorio y por profesional), su guard
 *                 (solo se cierra; DELETE / TRUNCATE rechazados), la FK compuesta del profesional; RLS ENABLE + FORCE con la
 *                 policy de tenant, DEFAULT PRIVILEGES para kinesoft_app / kinesoft_service (`collectRolesChecks` en PASS) y
 *                 0 GRANT a la Data API; `kinesoft_app` no ve ni escribe filas de otro consultorio.
 *   [CF6-MIG38-4] Cargo de un turno de PLAN: sin foto, con otra regla, con lo pagado de antemano, con el motivo apagado, con una
 *                 regla sin multa, con la regla por turno o naciendo PAID → P0001; con las dos reglas → 23514. Con la foto y
 *                 el motivo prendido queda PENDING con `planRuleId` y `ruleId` NULL.
 *   [CF6-MIG38-5] Turno SUELTO: el guard acepta y rechaza lo mismo que M33; con `planRuleId` → 23514 (con las dos) o P0001
 *                 (solo la del plan); `planRuleId` inmutable.
 *   [CF6-MIG38-6] Asignación con `depositId`: rechazada con seña PENDING, saldada por MP, de otro plan, sin fuente, con las
 *                 dos fuentes (23514), si supera la seña o la cuota; aceptada, `Booking.onlineDepositCents` sube por el
 *                 trigger (y baja al revertir); `depositId` inmutable; la fuente `chargeId` de M28 sigue igual.
 *   [CF6-MIG38-7] La seña: nace PENDING y solo para un plan con ESA foto con seña, con precio, sin archivar, de ese paciente y
 *                 responsable; CHECK de monto y clave; una viva por plan; transiciones válidas e inválidas; no sale de
 *                 PAID(MANUAL) con asignaciones vivas; el reintegro conserva el rastro; DELETE / TRUNCATE rechazados.
 *   [CF6-MIG38-8] depositDrift = 0 ANTES (la función de M28 re-creada en ROLLBACK) y DESPUÉS con datos de M28 (seña directa
 *                 pagada y pago del plan asignado): sin señas del plan la fórmula de M38 da EXACTAMENTE lo de M28; con una
 *                 seña a mano asignada suma su tercer término.
 *   [CF6-MIG38-9] Precheck: `--post` con todos los `post.M38.*` en PASS y su detalle exacto (y los gates de M28/M33 que M38
 *                 cambia, P0-3); `--pre` con `evaluateApplied` no tira y sus gates caen con M38 puesta; con M38 DESHECHA en
 *                 ROLLBACK los `pre.M38.*` dan PASS; `activity` y `planBookingDeposits` cuentan con fixtures; los `post.M38.*`
 *                 caen con su rotura.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`). Datos sintéticos, solo ids y centavos.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, constraintDefs, inTx, rlsState, TENANT_QUAL } from "@/tests/helpers/migration-sql";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import {
  collectRolesChecks,
  depositDriftCheck,
  EXPECTED_MD5,
  M38_CHECK_DEFS,
  M38_FK_DEFS,
  M38_INDEX_DEFS,
  M38_PROCS,
  M38_REPLACED_MD5,
  M38_TABLE_COLUMN_SHAPE,
  M38_TRIGGER_DEFS,
  m38AbsentCheck,
  m38ActivityCheck,
  m38ChecksCheck,
  m38FkTargetsCheck,
  m38IndexesCheck,
  m38Md5Check,
  m38NotNullCheck,
  m38PlanBookingDeposits,
  m38PlanBookingDepositsCheck,
  m38ReplacedMd5Check,
  m38SourcesCheck,
  m38TriggersCheck,
  migrationName,
  PENDING_MIGRATIONS,
  runProdPrecheck,
  withReadOnlyTx,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M38_NAME = "20261120120000_cf6_plan_sena_multa";
const M37_NAME = "20261119120000_cf6_ejercicios_autor";
const M28_NAME = "20261111130000_pp_cobro_plan";
const M33_NAME = "20261115120000_bc_cargos_ausencia";
const readSql = (name: string) => readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const PRECHECK = { mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
const NOW = `(now() AT TIME ZONE 'UTC')`;

/** El CREATE FUNCTION completo (con su `$$ … $$;`) de `name` en un migration.sql, y el cuerpo entre los `$$`. */
function fnBlock(sql: string, name: string): { block: string; body: string } {
  const m = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION ${name}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`).exec(sql);
  if (!m) throw new Error(`no está ${name} en el migration.sql`);
  return { block: m[0], body: m[1] };
}
/** Las líneas (sin blancos a los costados) de `oldBody` que NO aparecen, en orden, en `newBody` (subsecuencia golosa). */
function droppedLines(oldBody: string, newBody: string): string[] {
  const o = oldBody.split("\n").map((l) => l.trim()).filter(Boolean);
  const n = newBody.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  let j = 0;
  for (const l of o) {
    let k = j;
    while (k < n.length && n[k] !== l) k++;
    if (k < n.length) j = k + 1;
    else out.push(l);
  }
  return out;
}

/** Mensajes de los guards (el texto es contrato: PSM-K1 / PSM-DEP los mapean a copy). */
const ERR = {
  feeBooking: /no está cerrado con ese motivo o no es de ese profesional/,
  feeRule: /no es del consultorio ni de ese profesional/,
  feeBorn: /nace PENDING o PAID por lo pagado de antemano/,
  feePlan: /el cargo de un turno de plan usa la regla del plan, no aplica lo pagado de antemano y nace PENDING/,
  feePlanRule: /no es la del plan del turno o no cobra ese motivo/,
  feeImmutable: /BookingFee .*: identidad, monto y regla inmutables/,
  depBorn: /PlanDeposit .*: nace PENDING/,
  depPlan: /no tiene esa regla con seña, no tiene precio, está archivado o no es de ese paciente y profesional/,
  depImmutable: /PlanDeposit .*: identidad, monto y regla inmutables/,
  depOnlyWithStatus: /PlanDeposit .*: el cobro y el perdón cambian solo con el estado/,
  depTransition: /PlanDeposit .*: transición .* no permitida/,
  depLiveAllocs: /tiene asignaciones vivas; se revierten antes de anular el cobro/,
  depKeepTrail: /el rastro del cobro no se borra al reintegrar/,
  depNoDelete: /PlanDeposit no se borra nunca \(se perdona\)/,
  ruleNoDelete: /PlanPolicyRule no se borra nunca \(se cierra\)/,
  ruleOnlyClose: /PlanPolicyRule .*: solo se cierra una versión vigente/,
  allocDeposit: /no es una seña cobrada a mano de este plan y paciente/,
  allocCharge: /no es un pago PAID de este plan y paciente/,
  allocOverBooking: /más de lo que le falta cobrar al turno/,
  allocOverSource: /asignaría \d+ de un cobro de \d+/,
  allocIdentity: /OnlineChargeAllocation .*identidad y monto inmutables/,
  allocNoDelete: /OnlineChargeAllocation no se borra nunca/,
} as const;
/** «P0001:<nombre>» con el primer mensaje que matchea, o el SQLSTATE (u OK). */
function label(r: { code: string; message: string }): string {
  if (r.code !== "P0001") return r.code;
  const hit = (Object.keys(ERR) as (keyof typeof ERR)[]).find((k) => ERR[k].test(r.message));
  return `P0001:${hit ?? r.message.slice(0, 120)}`;
}

describe.skipIf(!RUN)("[CF6-MIG38] M38: seña y multa propias del plan (PlanPolicyRule, PlanDeposit, segunda fuente y cargo de plan)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let k2: { userId: string; practitionerId: string }; // segundo profesional de A
  let pA: string; // paciente de A
  let pA2: string; // otro paciente de A
  let pB: string; // paciente de B
  let accountId: string; // cuenta MP del consultorio A

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    k2 = await addPractitioner(db, A);
    pA = await addPatient(db, A);
    pA2 = await addPatient(db, A);
    pB = await addPatient(db, B);
    accountId = `psmm-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${accountId}, ${A.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, false, 'ACTIVE'::"MpAccountStatus", 'test-user',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  }, 60_000);
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }
  const run = (tx: Tx, sql: string, ...params: unknown[]) => attempt(tx, () => tx.$executeRawUnsafe(sql, ...params));

  type RuleOpts = {
    tenantId?: string;
    practitionerId?: string | null;
    depositKind?: "NONE" | "FIXED" | "PERCENT";
    depositFixed?: number | null;
    depositPct?: number | null;
    feeKind?: "NONE" | "FIXED" | "PERCENT";
    feeFixed?: number | null;
    feePct?: number | null;
    onNoShow?: boolean;
    onLate?: boolean;
    /** true = versión ya cerrada (vale como foto; no choca con los únicos de vigentes). */
    closed?: boolean;
  };
  /** Una versión de la regla del plan, con columnas explícitas. Por defecto: seña FIXED $2.000 y multa FIXED $5.000 por ausente. */
  function ruleSql(o: RuleOpts = {}): { id: string; sql: string; params: unknown[] } {
    const id = `psmm-rule-${uniqueSuffix()}`;
    const dk = o.depositKind ?? "FIXED";
    const fk = o.feeKind ?? "FIXED";
    const off = fk === "NONE";
    return {
      id,
      sql: `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
              "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom",
              "effectiveTo", "createdByUserId")
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true, '2026-01-01 00:00:00'::timestamp, $12::timestamp, 'staff-user')`,
      params: [
        id,
        o.tenantId ?? A.tenantId,
        o.practitionerId ?? null,
        dk,
        o.depositFixed !== undefined ? o.depositFixed : dk === "FIXED" ? 200_000 : null,
        o.depositPct !== undefined ? o.depositPct : dk === "PERCENT" ? 2000 : null,
        fk,
        o.feeFixed !== undefined ? o.feeFixed : fk === "FIXED" ? 500_000 : null,
        o.feePct !== undefined ? o.feePct : fk === "PERCENT" ? 10_000 : null,
        o.onNoShow ?? !off,
        o.onLate ?? false,
        o.closed ? "2026-02-01 00:00:00" : null,
      ],
    };
  }
  async function rule(tx: Tx, o: RuleOpts = {}): Promise<string> {
    const r = ruleSql({ closed: true, ...o });
    await tx.$executeRawUnsafe(r.sql, ...r.params);
    return r.id;
  }

  /** Plan PER_SESSION de $10.000 por sesión de `pA` con responsable el titular de A; `planRuleId` = la foto (o NULL). */
  async function program(
    tx: Tx,
    o: { planRuleId?: string | null; patientId?: string; practitionerId?: string | null; priced?: boolean; archived?: boolean; tenant?: EphemeralTenant } = {}
  ): Promise<string> {
    const t = o.tenant ?? A;
    const id = `psmm-tp-${uniqueSuffix()}`;
    const priced = o.priced ?? true;
    await tx.$executeRawUnsafe(
      `INSERT INTO "TreatmentProgram" (id, "tenantId", "patientId", title, "startDate", "practitionerId", "pricingMode",
         "pricePerSessionCents", "archivedAt", "planRuleId")
       VALUES ($1, $2, $3, 'Plan PSM-MIG', now(), $4, $5::"ProgramPricingMode", $6, $7, $8)`,
      id,
      t.tenantId,
      o.patientId ?? (t === A ? pA : pB),
      o.practitionerId === undefined ? t.practitionerId : o.practitionerId,
      priced ? "PER_SESSION" : null,
      priced ? 1_000_000 : null,
      o.archived ? new Date() : null,
      o.planRuleId ?? null
    );
    return id;
  }

  let seq = 0;
  /** Turno (del plan o suelto) CONFIRMED e impago, cuota $10.000; `close` lo cierra por UPDATE (el rastro lo estampa la base). */
  async function booking(
    tx: Tx,
    o: { programId?: string | null; patientId?: string; practitionerId?: string; copagoCents?: number; close?: "NO_SHOW" | "CANCELLED" } = {}
  ): Promise<string> {
    const n = ++seq;
    const when = new Date(Date.now() + 6 * 86_400_000 + n * 60_000);
    // Un turno de plan lleva su sesión (Booking_plan_link_check, M1), con la cuota del plan.
    let sessionId: string | null = null;
    if (o.programId) {
      sessionId = `psmm-ss-${uniqueSuffix()}`;
      await tx.$executeRawUnsafe(
        `INSERT INTO "Session" (id, "programId", "practitionerId", index, "scheduledFor", "priceCents") VALUES ($1, $2, $3, $4, $5, 1000000)`,
        sessionId,
        o.programId,
        o.practitionerId ?? A.practitionerId,
        n,
        when
      );
    }
    const b = await tx.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId: o.patientId ?? pA,
        practitionerId: o.practitionerId ?? A.practitionerId,
        serviceId: A.serviceId,
        scheduledFor: when,
        durationMin: 45,
        status: "CONFIRMED",
        paymentStatus: "UNPAID",
        copagoCents: o.copagoCents ?? 1_000_000,
        programId: o.programId ?? null,
        sessionId,
        idempotencyKey: `psmm-${randomUUID()}`,
      },
      select: { id: true },
    });
    if (o.close) await tx.$executeRawUnsafe(`UPDATE "Booking" SET status = $2::"BookingStatus" WHERE id = $1`, b.id, o.close);
    return b.id;
  }

  /** La regla por turno (AbsenceFeeRule) del consultorio o de un profesional, cerrada (vale para el guard de M33). */
  async function absenceRule(tx: Tx, practitionerId: string | null = null): Promise<string> {
    const id = `psmm-afr-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, $3, true, 'FIXED', 500000, NULL, true, true, true, '2026-01-01', '2026-02-01', 'staff-user')`,
      id,
      A.tenantId,
      practitionerId
    );
    return id;
  }

  type FeeOpts = {
    bookingId: string;
    ruleId?: string | null;
    planRuleId?: string | null;
    patientId?: string;
    practitionerId?: string;
    kind?: "NO_SHOW" | "LATE_CANCEL";
    amount?: number;
    deposit?: number;
    status?: string;
    paidVia?: string | null;
  };
  /** El cargo con columnas explícitas (como lo va a escribir PSM-FEE: `ruleId` o `planRuleId`). */
  async function fee(tx: Tx, o: FeeOpts): Promise<{ id: string; r: { code: string; message: string } }> {
    const id = `psmm-fee-${uniqueSuffix()}`;
    const r = await run(
      tx,
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId",
         "amountCents", "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "paidAt", "paidVia", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'STAFF', $12, 'staff-user',
               CASE WHEN $13::text IS NULL THEN NULL ELSE ${NOW} END, $13, ${NOW})`,
      id,
      A.tenantId,
      o.bookingId,
      o.patientId ?? pA,
      o.practitionerId ?? A.practitionerId,
      o.kind ?? "NO_SHOW",
      o.ruleId ?? null,
      o.planRuleId ?? null,
      o.amount ?? 500_000,
      o.deposit ?? 0,
      o.status ?? "PENDING",
      `fee:${randomUUID()}`,
      o.paidVia ?? null
    );
    return { id, r };
  }

  /** La seña del plan, como la va a escribir PSM-PLAN (PENDING, clave `plandep:<programId>`). */
  async function deposit(
    tx: Tx,
    o: { programId: string; planRuleId: string; patientId?: string; practitionerId?: string; amount?: number; status?: string; tenantId?: string; idem?: string }
  ): Promise<{ id: string; r: { code: string; message: string } }> {
    const id = `psmm-dep-${uniqueSuffix()}`;
    const r = await run(
      tx,
      `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents", status,
         "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'staff-user', ${NOW})`,
      id,
      o.tenantId ?? A.tenantId,
      o.programId,
      o.patientId ?? pA,
      o.practitionerId ?? A.practitionerId,
      o.planRuleId,
      o.amount ?? 200_000,
      o.status ?? "PENDING",
      o.idem ?? `plandep:${o.programId}:${randomUUID().slice(0, 8)}`
    );
    return { id, r };
  }
  const setDep = (tx: Tx, id: string, set: string) => run(tx, `UPDATE "PlanDeposit" SET ${set}, "updatedAt" = ${NOW} WHERE id = $1`, id);
  const DEP_PAY_MANUAL = `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = 'staff-user'`;
  const DEP_PAY_ONLINE = `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'ONLINE', "paidChargeId" = 'oc-sin-fk'`;
  const DEP_UNPAY = `status = 'PENDING', "paidAt" = NULL, "paidVia" = NULL, "paymentMethod" = NULL, "collectedById" = NULL`;
  const depWaive = (reason: string) => `status = 'WAIVED', "waivedAt" = ${NOW}, "waivedByUserId" = 'staff-user', "waiveReason" = '${reason}'`;
  /** Plan con foto y su seña ya cobrada a mano (fixture de las asignaciones). */
  async function paidDeposit(tx: Tx, o: { planRuleId: string; amount?: number; patientId?: string }) {
    const programId = await program(tx, { planRuleId: o.planRuleId, patientId: o.patientId });
    const d = await deposit(tx, { programId, planRuleId: o.planRuleId, amount: o.amount, patientId: o.patientId });
    expect(d.r.code, d.r.message).toBe("OK");
    expect((await setDep(tx, d.id, DEP_PAY_MANUAL)).code).toBe("OK");
    return { programId, depositId: d.id };
  }

  /** Pago del plan de M28 (LINK FREE con programId), PAID. */
  async function paidPlanCharge(tx: Tx, programId: string, amount = 3_000_000): Promise<string> {
    const id = `psmm-oc-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "programId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, 'LINK', 'FREE', 'ACTIVE', $3, $4, $5, $6, $7, 'ARS', 'Saldo del plan', $8, 'staff-user',
               ${NOW} + interval '1 day', $9, ${NOW}, ${NOW})`,
      id,
      A.tenantId,
      accountId,
      A.practitionerId,
      pA,
      programId,
      amount,
      randomBytes(16).toString("base64url"),
      `plan:${randomUUID()}`
    );
    await payCharge(tx, id);
    return id;
  }
  /** Seña directa de un turno (TURNERO DEPOSIT), o link de seña (LINK DEPOSIT) del equipo. */
  async function bookingDepositCharge(tx: Tx, bookingId: string, o: { amount?: number; paid?: boolean } = {}): Promise<string> {
    const id = `psmm-oc-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, 'LINK', 'DEPOSIT', 'ACTIVE', $3, $4, $5, $6, $7, 'ARS', 'Seña', $8, 'staff-user', ${NOW} + interval '1 day',
               $9, ${NOW}, ${NOW})`,
      id,
      A.tenantId,
      accountId,
      A.practitionerId,
      pA,
      bookingId,
      o.amount ?? 300_000,
      randomBytes(16).toString("base64url"),
      `link:${randomUUID()}`
    );
    if (o.paid) await payCharge(tx, id);
    return id;
  }
  function payCharge(tx: Tx, id: string) {
    return tx.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW},
         "settledAt" = ${NOW}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "updatedAt" = ${NOW}
        WHERE id = $1`,
      id,
      String(Math.floor(Math.random() * 1e9))
    );
  }

  /** La asignación con la fuente que toque (`chargeId` de M28 o `depositId` de M38). */
  async function allocate(
    tx: Tx,
    o: { programId: string; bookingId: string; cents: number; chargeId?: string | null; depositId?: string | null; patientId?: string }
  ): Promise<{ id: string; r: { code: string; message: string } }> {
    const id = `psmm-al-${uniqueSuffix()}`;
    const r = await run(
      tx,
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "chargeId", "depositId", "programId", "patientId", "bookingId", cents,
         "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'staff-user')`,
      id,
      A.tenantId,
      o.chargeId ?? null,
      o.depositId ?? null,
      o.programId,
      o.patientId ?? pA,
      o.bookingId,
      o.cents
    );
    return { id, r };
  }
  const onlineDeposit = async (tx: Tx, bookingId: string) =>
    (
      await tx.$queryRawUnsafe<{ d: number; f: number }[]>(
        `SELECT "onlineDepositCents"::int AS d, booking_online_deposit_total("tenantId", id)::int AS f FROM "Booking" WHERE id = $1`,
        bookingId
      )
    )[0];

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-1] aditiva (los únicos DROP son los 2 DROP NOT NULL), en una tx con lock_timeout y el LOCK de las 3 tablas primero; posterior a M37; sha256 en PENDING", () => {
    const raw = readSql(M38_NAME);
    expect(raw.startsWith("-- M38 · cf6_plan_sena_multa (CF6b · PSM, ola W0, sesión PSM-MIG; SOLA, encabeza W0). ADR-052; enmienda ADR-044 y ADR-048.\n")).toBe(
      true
    );
    // Fuera de los comentarios (la cabecera dice «Sin DROP de objetos» y nombra `migrate dev`: es el porqué).
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(
      /^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';\s*LOCK TABLE "TreatmentProgram", "BookingFee", "OnlineChargeAllocation" IN ACCESS EXCLUSIVE MODE;/
    );
    expect(sql).toMatch(/COMMIT;\s*$/);
    expect(sql.match(/LOCK TABLE/g)).toHaveLength(1);
    // Los ÚNICOS DROP: la relajación expand aprobada (B.2).
    expect(sql.match(/\bDROP\b/g)).toHaveLength(2);
    expect(sql.match(/ALTER COLUMN "chargeId" DROP NOT NULL|ALTER COLUMN "ruleId" DROP NOT NULL/g)).toHaveLength(2);
    expect(sql).not.toMatch(/DROP (TABLE|COLUMN|FUNCTION|TRIGGER|INDEX|CONSTRAINT|POLICY)/i);
    // Sin UPDATE ni DELETE de datos: «UPDATE» solo aparece en los triggers («BEFORE UPDATE OR DELETE», «ON UPDATE NO ACTION»,
    // «FOR UPDATE») y en los TG_OP de los guards; nunca «UPDATE "Tabla" SET» ni «DELETE FROM».
    expect(sql).not.toMatch(/UPDATE\s+"?\w+"?\s+SET|DELETE\s+FROM|TRUNCATE\s+"|\bGRANT\b|SET NOT NULL|NOT VALID|\bVALIDATE\b/i);
    // Lo que crea: 2 tablas, 2 funciones nuevas + 3 reemplazadas, 4 triggers, 2 policies.
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(2);
    expect(sql.match(/CREATE FUNCTION/g)).toHaveLength(2);
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(3);
    expect(sql.match(/CREATE TRIGGER/g)).toHaveLength(4);
    expect(sql.match(/CREATE POLICY/g)).toHaveLength(2);
    // La cabecera del porqué (DRIFT ACEPTADO y el procedimiento del 40P01 / 55P03).
    for (const s of [
      "-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3):",
      "`migrate resolve --rolled-back 20261120120000_cf6_plan_sena_multa`",
      "Va ANTES del deploy.",
    ]) {
      expect(raw, s).toContain(s);
    }
    // Después de M37 y tercera de las pendientes de CF6, con el sha256 = el checksum del Docker.
    expect(M38_NAME > M37_NAME).toBe(true);
    expect(PENDING_MIGRATIONS.map((m) => m.key).slice(0, 3)).toEqual(["M36", "M37", "M38"]);
    expect(PENDING_MIGRATIONS[2]).toEqual({ key: "M38", name: M38_NAME, sha256: sha(M38_NAME) });
    expect(sha(M38_NAME)).toBe("ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95");
  });

  it("[CF6-MIG38-1] las 3 funciones reemplazadas = M28/M33 del repo línea por línea + las ramas nuevas; solo cambian las líneas previstas", () => {
    const m38 = readSql(M38_NAME);
    const old = {
      booking_online_deposit_total: fnBlock(readSql(M28_NAME), "booking_online_deposit_total").body,
      online_charge_allocation_guard: fnBlock(readSql(M28_NAME), "online_charge_allocation_guard").body,
      booking_fee_guard: fnBlock(readSql(M33_NAME), "booking_fee_guard").body,
    };
    // El cuerpo viejo del repo es el de prod: su md5 = el que exige `pre.M38.md5` (P0-2).
    expect(Object.fromEntries(Object.entries(old).map(([k, b]) => [k, md5(b)]))).toEqual(M38_REPLACED_MD5);
    // El cuerpo nuevo del archivo = el md5 que la base reporta (EXPECTED_MD5, medido en el Docker).
    for (const p of M38_PROCS) expect(md5(fnBlock(m38, p).body), p).toBe(EXPECTED_MD5[p]);
    // Lo que se perdió del cuerpo viejo: solo lo que M38 cambia a propósito (el resto está, en orden).
    expect(droppedLines(old.booking_online_deposit_total, fnBlock(m38, "booking_online_deposit_total").body)).toEqual([]);
    expect(droppedLines(old.online_charge_allocation_guard, fnBlock(m38, "online_charge_allocation_guard").body)).toEqual([
      "-- Después el cobro: pago del plan PAID de este consultorio, plan y paciente.",
      "-- Nunca más de lo que se cobró (el crédito derivado no puede ser negativo).",
      `IF (NEW."id", NEW."tenantId", NEW."chargeId", NEW."programId", NEW."patientId", NEW."bookingId", NEW."cents",`,
      `(OLD."id", OLD."tenantId", OLD."chargeId", OLD."programId", OLD."patientId", OLD."bookingId", OLD."cents",`,
    ]);
    expect(droppedLines(old.booking_fee_guard, fnBlock(m38, "booking_fee_guard").body)).toEqual([
      `IF NOT FOUND OR b."practitionerId" <> NEW."practitionerId" OR b."programId" IS NOT NULL`,
      `RAISE EXCEPTION 'BookingFee %: el turno % no está cerrado con ese motivo, es de un plan o no es de ese profesional; INSERT rechazado', NEW."id", NEW."bookingId";`,
      `IF (NEW."id", NEW."tenantId", NEW."bookingId", NEW."patientId", NEW."practitionerId", NEW."kind", NEW."ruleId",`,
      `(OLD."id", OLD."tenantId", OLD."bookingId", OLD."patientId", OLD."practitionerId", OLD."kind", OLD."ruleId",`,
    ]);
    // El primer RAISE conserva «no está cerrado con ese motivo» (lo mapea `bookingFeeDbError` → stale).
    expect(fnBlock(m38, "booking_fee_guard").body).toContain("no está cerrado con ese motivo o no es de ese profesional");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-2] Objetos
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-2] columnas, CHECK, FK, índices, triggers y funciones con su definición exacta; el cliente de Prisma los conoce", async () => {
    for (const t of ["PlanPolicyRule", "PlanDeposit"] as const) {
      const want = Object.fromEntries(Object.entries(M38_TABLE_COLUMN_SHAPE[t]).map(([c, s]) => [c, s.replace(/ -$/, "")]));
      expect(await columns(db, t), t).toEqual(want);
    }
    expect(await columns(db, "TreatmentProgram", ["planRuleId"])).toEqual({ planRuleId: "text YES" });
    expect(await columns(db, "BookingFee", ["ruleId", "planRuleId"])).toEqual({ ruleId: "text YES", planRuleId: "text YES" });
    expect(await columns(db, "OnlineChargeAllocation", ["chargeId", "depositId"])).toEqual({ chargeId: "text YES", depositId: "text YES" });
    const prec = await db.$queryRaw<{ p: number }[]>`
      SELECT datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('PlanPolicyRule', 'PlanDeposit') AND data_type LIKE 'timestamp%'`;
    expect(prec).toHaveLength(3 + 4);
    expect(prec.every((x) => x.p === 3)).toBe(true);

    // CHECK y FK: las 2 tablas nuevas completas + las de M38 sobre tablas viejas, por nombre; todo convalidado.
    const checks = await constraintDefs(db, ["PlanPolicyRule", "PlanDeposit"], "c");
    const fks = await constraintDefs(db, ["PlanPolicyRule", "PlanDeposit"], "f");
    const onOld = await db.$queryRaw<{ n: string; t: string; def: string; v: boolean }[]>`
      SELECT conname AS n, contype::text AS t, pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
       WHERE conname IN ('BookingFee_rule_source_check', 'OnlineChargeAllocation_source_check', 'TreatmentProgram_planRule_tenant_fkey',
                         'OnlineChargeAllocation_depositId_fkey', 'OnlineChargeAllocation_deposit_tenant_patient_fkey',
                         'BookingFee_planRule_tenant_fkey')`;
    expect(onOld.every((x) => x.v)).toBe(true);
    expect({ ...checks, ...Object.fromEntries(onOld.filter((x) => x.t === "c").map((x) => [x.n, x.def])) }).toEqual(M38_CHECK_DEFS);
    expect({ ...fks, ...Object.fromEntries(onOld.filter((x) => x.t === "f").map((x) => [x.n, x.def])) }).toEqual(M38_FK_DEFS);
    expect(Object.keys(M38_CHECK_DEFS)).toHaveLength(3 + 4 + 2);
    expect(Object.keys(M38_FK_DEFS)).toHaveLength(2 + 1 + 6 + 2 + 1);
    const unvalidated = await db.$queryRaw<{ n: string }[]>`
      SELECT conname AS n FROM pg_constraint WHERE NOT convalidated AND conrelid IN ('"PlanPolicyRule"'::regclass, '"PlanDeposit"'::regclass)`;
    expect(unvalidated).toEqual([]);

    const idx = await db.$queryRaw<{ n: string; def: string; v: boolean }[]>`
      SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE i.indrelid IN ('"PlanPolicyRule"'::regclass, '"PlanDeposit"'::regclass)
          OR c.relname IN ('TreatmentProgram_planRuleId_idx', 'BookingFee_planRuleId_idx', 'OnlineChargeAllocation_depositId_idx')`;
    expect(idx.every((x) => x.v)).toBe(true);
    expect(Object.fromEntries(idx.map((x) => [x.n, x.def]))).toEqual(M38_INDEX_DEFS);
    expect(Object.values(M38_INDEX_DEFS).filter((d) => d.includes(" WHERE "))).toHaveLength(8);

    const trg = await db.$queryRaw<{ n: string; def: string; en: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def, tgenabled::text AS en FROM pg_trigger
       WHERE NOT tgisinternal AND tgrelid IN ('"PlanPolicyRule"'::regclass, '"PlanDeposit"'::regclass)`;
    expect(Object.fromEntries(trg.map((t) => [t.n, `${t.en} ${t.def}`]))).toEqual(
      Object.fromEntries(Object.entries(M38_TRIGGER_DEFS).map(([n, def]) => [n, `O ${def}`]))
    );
    // Los triggers de las tablas viejas no cambian (M28: 3 en la asignación; M33: 2 en BookingFee; TreatmentProgram: 0).
    const oldTrg = await db.$queryRaw<{ t: string; n: string }[]>`
      SELECT c.relname AS t, tgname AS n FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
       WHERE NOT tgisinternal AND c.relname IN ('OnlineChargeAllocation', 'BookingFee', 'TreatmentProgram') ORDER BY 1, 2`;
    expect(oldTrg.map((x) => `${x.t}.${x.n}`)).toEqual([
      "BookingFee.BookingFee_guard",
      "BookingFee.BookingFee_no_truncate",
      "OnlineChargeAllocation.OnlineChargeAllocation_guard",
      "OnlineChargeAllocation.OnlineChargeAllocation_no_truncate",
      "OnlineChargeAllocation.OnlineChargeAllocation_sync_booking",
    ]);

    const fns = await db.$queryRaw<{ n: string; secdef: boolean; cfg: string | null; md5: string; vol: string }[]>`
      SELECT proname AS n, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg, md5(prosrc) AS md5, provolatile::text AS vol
        FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY(${[...M38_PROCS]}) ORDER BY 1`;
    expect(fns.map((f) => f.n)).toEqual([...M38_PROCS].sort());
    for (const f of fns) {
      expect(f.secdef, f.n).toBe(false);
      expect(f.cfg, f.n).toBe("search_path=pg_catalog, public");
      expect(f.md5, f.n).toBe(EXPECTED_MD5[f.n as (typeof M38_PROCS)[number]]);
    }
    expect(fns.find((f) => f.n === "booking_online_deposit_total")?.vol).toBe("s");
    // Los md5 medidos en el Docker (= los previstos en B.0.2 del anexo).
    expect(Object.fromEntries(fns.map((f) => [f.n, f.md5]))).toEqual({
      booking_fee_guard: "f38062009eaf6729dc0684decee14797",
      booking_online_deposit_total: "8b9297672e94bed0481d9f1f6b78f223",
      online_charge_allocation_guard: "ae228c88c85287b377099c5bdb7623e1",
      plan_deposit_guard: "03f7c1e27fbd864583909526e97a2188",
      plan_policy_rule_guard: "6387cd30090fe7242bd4eead1da5e529",
    });

    // schema.prisma (§B.2 «schema.prisma (PSM-MIG)»): el cliente generado conoce los modelos y los campos.
    const model = (n: string) => Prisma.dmmf.datamodel.models.find((m) => m.name === n);
    const field = (m: string, f: string) => model(m)?.fields.find((x) => x.name === f);
    expect(model("PlanPolicyRule")?.fields.filter((f) => f.kind !== "object").map((f) => f.name)).toEqual(
      Object.keys(M38_TABLE_COLUMN_SHAPE.PlanPolicyRule)
    );
    expect(model("PlanDeposit")?.fields.filter((f) => f.kind !== "object").map((f) => f.name)).toEqual(
      Object.keys(M38_TABLE_COLUMN_SHAPE.PlanDeposit)
    );
    expect(field("PlanDeposit", "status")?.default).toBe("PENDING");
    expect(field("PlanDeposit", "paymentMethod")?.type).toBe("BookingPaymentMethod");
    expect(field("TreatmentProgram", "planRuleId")).toMatchObject({ type: "String", isRequired: false });
    expect(field("TreatmentProgram", "planRule")).toMatchObject({ type: "PlanPolicyRule", relationFromFields: ["planRuleId", "tenantId"] });
    expect(field("BookingFee", "ruleId")).toMatchObject({ isRequired: false });
    expect(field("BookingFee", "rule")).toMatchObject({ type: "AbsenceFeeRule", isRequired: false });
    expect(field("BookingFee", "planRuleId")).toMatchObject({ type: "String", isRequired: false });
    expect(field("OnlineChargeAllocation", "chargeId")).toMatchObject({ isRequired: false });
    expect(field("OnlineChargeAllocation", "charge")).toMatchObject({ type: "OnlineCharge", isRequired: false });
    expect(field("OnlineChargeAllocation", "depositId")).toMatchObject({ type: "String", isRequired: false });
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    expect(schema).toContain("// CF6 M38 (`cf6_plan_sena_multa`, 20-nov, ADR-052): DRIFT ACEPTADO");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-3] Las 2 tablas: CHECK, parciales, guard de la regla, RLS y privilegios
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-3] PlanPolicyRule: CHECK de seña / multa / período, una vigente por consultorio y por profesional, solo se cierra, FK compuesta · 3 roles", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const ins = async (o: RuleOpts, closed = false) => {
          const r = ruleSql({ closed, ...o });
          return { id: r.id, code: (await run(tx, r.sql, ...r.params)).code };
        };
        const clinic = await ins({});
        const own = await ins({ practitionerId: A.practitionerId });
        const res = {
          clinic: clinic.code,
          own: own.code,
          secondClinicOpen: (await ins({})).code,
          secondOwnOpen: (await ins({ practitionerId: A.practitionerId })).code,
          k2Open: (await ins({ practitionerId: k2.practitionerId })).code,
          closedClinic: (await ins({}, true)).code,
          // «Apagar» es una versión con NONE en las dos: válida (cerrada acá; abierta chocaría con la vigente).
          noneNone: (await ins({ depositKind: "NONE", feeKind: "NONE" }, true)).code,
          depositFixedTooLow: (await ins({ depositFixed: 99 }, true)).code,
          depositFixedWithPct: (await ins({ depositPct: 100 }, true)).code,
          depositPctTooHigh: (await ins({ depositKind: "PERCENT", depositPct: 10_001 }, true)).code,
          depositNoneWithAmount: (await ins({ depositKind: "NONE", depositFixed: 100_000 }, true)).code,
          depositBadKind: (await ins({ depositKind: "COPAGO" as "NONE" }, true)).code,
          feeFixedNoMotive: (await ins({ onNoShow: false, onLate: false }, true)).code,
          feeNoneWithMotive: (await ins({ feeKind: "NONE", onNoShow: true }, true)).code,
          feePctOk: (await ins({ feeKind: "PERCENT", feePct: 10_000, onLate: true }, true)).code,
          feePctZero: (await ins({ feeKind: "PERCENT", feePct: 0 }, true)).code,
          feeFixedTooHigh: (await ins({ feeFixed: 100_000_001 }, true)).code,
          otherTenantPractitioner: (await ins({ practitionerId: B.practitionerId }, true)).code,
        };
        // El guard: cerrar la vigente pasa; volver a tocarla, reabrirla o cambiar un valor → 23514; DELETE → P0001.
        const set = (id: string, s: string) => run(tx, `UPDATE "PlanPolicyRule" SET ${s} WHERE id = $1`, id);
        const guard = {
          changeOpen: label(await set(own.id, `"feeFixedCents" = 600000`)),
          close: (await set(own.id, `"effectiveTo" = ${NOW}, "closedByUserId" = 'staff-user'`)).code,
          reopen: label(await set(own.id, `"effectiveTo" = NULL`)),
          touchClosed: label(await set(own.id, `"closedByUserId" = 'otra-persona'`)),
          reopenAfterClose: (await ins({ practitionerId: A.practitionerId })).code,
          del: label(await run(tx, `DELETE FROM "PlanPolicyRule" WHERE id = $1`, clinic.id)),
          // CASCADE: sin él, las FK de TreatmentProgram / BookingFee / PlanDeposit frenan el TRUNCATE antes que el trigger (0A000).
          truncate: label(await run(tx, `TRUNCATE "PlanPolicyRule" CASCADE`)),
        };
        return { res, guard };
      });
      expect(out.res, mode).toEqual({
        clinic: "OK",
        own: "OK",
        secondClinicOpen: "23505",
        secondOwnOpen: "23505",
        k2Open: "OK",
        closedClinic: "OK",
        noneNone: "OK",
        depositFixedTooLow: "23514",
        depositFixedWithPct: "23514",
        depositPctTooHigh: "23514",
        depositNoneWithAmount: "23514",
        depositBadKind: "23514",
        feeFixedNoMotive: "23514",
        feeNoneWithMotive: "23514",
        feePctOk: "OK",
        feePctZero: "23514",
        feeFixedTooHigh: "23514",
        otherTenantPractitioner: "23503",
      });
      expect(out.guard, mode).toEqual({
        changeOpen: "23514",
        close: "OK",
        reopen: "23514",
        touchClosed: "23514",
        reopenAfterClose: "OK",
        del: "P0001:ruleNoDelete",
        // TRUNCATE: el owner llega al guard; la app y el service no tienen el privilegio (DEFAULT PRIVILEGES sin TRUNCATE).
        truncate: mode === "owner" ? "P0001:ruleNoDelete" : "42501",
      });
    }
  });

  it("[CF6-MIG38-3] RLS ENABLE + FORCE con la policy de tenant; DEFAULT PRIVILEGES para los 2 roles; 0 GRANT a la Data API; collectRolesChecks en PASS", async () => {
    const rls = await rlsState(db, ["PlanPolicyRule", "PlanDeposit"]);
    expect([...rls.rel].sort((a, b) => a.relname.localeCompare(b.relname))).toEqual([
      { relname: "PlanDeposit", rls: true, force: true },
      { relname: "PlanPolicyRule", rls: true, force: true },
    ]);
    expect([...rls.pol].sort((a, b) => a.tablename.localeCompare(b.tablename))).toEqual([
      { tablename: "PlanDeposit", policyname: "PlanDeposit_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
      { tablename: "PlanPolicyRule", policyname: "PlanPolicyRule_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
    ]);
    expect(rls.grants).toEqual([]);
    const priv = await db.$queryRaw<{ x: string }[]>`
      SELECT r.rolname || ':' || t || ':' ||
             has_table_privilege(r.oid, to_regclass('public.' || quote_ident(t)), 'SELECT,INSERT,UPDATE,DELETE')::text || ':' ||
             has_table_privilege(r.oid, to_regclass('public.' || quote_ident(t)), 'TRUNCATE')::text AS x
        FROM pg_roles r CROSS JOIN unnest(ARRAY['PlanPolicyRule', 'PlanDeposit']) AS t
       WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1`;
    expect(priv.map((p) => p.x)).toEqual([
      "kinesoft_app:PlanDeposit:true:false",
      "kinesoft_app:PlanPolicyRule:true:false",
      "kinesoft_service:PlanDeposit:true:false",
      "kinesoft_service:PlanPolicyRule:true:false",
    ]);
    // Los chequeos de `--roles` (GRANTs sobre todas las tablas, default privileges, RLS de toda tabla con tenantId) incluyen
    // las 2 nuevas.
    const roles = await withReadOnlyTx(db, (tx) => collectRolesChecks(tx));
    for (const id of ["roles.kinesoft_app.tables", "roles.kinesoft_service.tables", "roles.kinesoft_app.defaults", "roles.kinesoft_service.defaults", "roles.rls"]) {
      expect(roles.find((r) => r.id === id), id).toMatchObject({ status: "PASS" });
    }
  });

  it("[CF6-MIG38-3] kinesoft_app no ve ni escribe reglas ni señas de otro consultorio; sin GUC no ve nada; el service ve todo", async () => {
    const out = await inTx(db, async (tx) => {
      // Fixtures como owner: una regla y una seña en A y en B.
      const rA = await rule(tx);
      const rB = await rule(tx, { tenantId: B.tenantId });
      const tpA = await program(tx, { planRuleId: rA });
      const tpB = await program(tx, { tenant: B, planRuleId: rB });
      const dA = await deposit(tx, { programId: tpA, planRuleId: rA });
      const dB = await deposit(tx, { tenantId: B.tenantId, programId: tpB, planRuleId: rB, patientId: pB, practitionerId: B.practitionerId });
      expect([dA.r.code, dB.r.code]).toEqual(["OK", "OK"]);
      const see = async () => {
        const [x] = await tx.$queryRawUnsafe<{ r: string[] | null; d: string[] | null }[]>(
          `SELECT (SELECT array_agg(id ORDER BY id) FROM "PlanPolicyRule" WHERE id = ANY($1::text[])) AS r,
                  (SELECT array_agg(id ORDER BY id) FROM "PlanDeposit" WHERE id = ANY($2::text[])) AS d`,
          [rA, rB],
          [dA.id, dB.id]
        );
        return { r: x.r ?? [], d: x.d ?? [] };
      };
      await tx.$executeRawUnsafe(`SAVEPOINT psmm_rls`);
      await asApp(tx, A.tenantId);
      const app = await see();
      const rb = ruleSql({ tenantId: B.tenantId, closed: true });
      const writeB = label(await run(tx, rb.sql, ...rb.params));
      const updB = await tx.$executeRawUnsafe(`UPDATE "PlanDeposit" SET "updatedAt" = ${NOW} WHERE id = $1`, dB.id);
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT psmm_rls`);
      await tx.$executeRawUnsafe(`SAVEPOINT psmm_rls2`);
      await asApp(tx, null);
      const noGuc = await see();
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT psmm_rls2`);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
      const service = await see();
      return { app, writeB, updB, noGuc, service, ids: { rA, rB, dA: dA.id, dB: dB.id } };
    });
    expect(out.app).toEqual({ r: [out.ids.rA], d: [out.ids.dA] });
    expect(out.writeB).toBe("42501");
    expect(out.updB).toBe(0);
    expect(out.noGuc).toEqual({ r: [], d: [] });
    expect(out.service).toEqual({ r: [out.ids.rA, out.ids.rB].sort(), d: [out.ids.dA, out.ids.dB].sort() });
  });

  it("[CF6-MIG38-3] deleteTenantDeep limpia un consultorio con reglas del plan, fotos, señas cobradas, asignaciones de la seña y cargos de plan (comiteados)", async () => {
    const C = await createEphemeralTenant(db);
    let cleaned = false;
    try {
      const pc = await addPatient(db, C);
      const ruleId = `psmm-rule-${uniqueSuffix()}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "feeKind", "feeFixedCents",
           "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom")
         VALUES ($1, $2, $3, 'FIXED', 200000, 'FIXED', 500000, true, false, true, ${NOW})`,
        ruleId,
        C.tenantId,
        C.practitionerId
      );
      const programId = `psmm-tp-${uniqueSuffix()}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "TreatmentProgram" (id, "tenantId", "patientId", title, "startDate", "practitionerId", "pricingMode", "pricePerSessionCents", "planRuleId")
         VALUES ($1, $2, $3, 'Plan PSM-MIG', now(), $4, 'PER_SESSION', 1000000, $5)`,
        programId,
        C.tenantId,
        pc,
        C.practitionerId,
        ruleId
      );
      const depositId = `psmm-dep-${uniqueSuffix()}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents", "idempotencyKey", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 200000, $7, ${NOW})`,
        depositId,
        C.tenantId,
        programId,
        pc,
        C.practitionerId,
        ruleId,
        `plandep:${programId}`
      );
      await db.$executeRawUnsafe(
        `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = 'u',
           "updatedAt" = ${NOW} WHERE id = $1`,
        depositId
      );
      const mkBooking = async (i: number) => {
        const sessionId = `psmm-ss-${uniqueSuffix()}`;
        const when = new Date(Date.now() + (8 + i) * 86_400_000);
        await db.$executeRawUnsafe(
          `INSERT INTO "Session" (id, "programId", "practitionerId", index, "scheduledFor", "priceCents") VALUES ($1, $2, $3, $4, $5, 1000000)`,
          sessionId,
          programId,
          C.practitionerId,
          i,
          when
        );
        return (
          await db.booking.create({
            data: {
              tenantId: C.tenantId,
              patientId: pc,
              practitionerId: C.practitionerId,
              serviceId: C.serviceId,
              scheduledFor: when,
              durationMin: 45,
              status: "CONFIRMED",
              paymentStatus: "UNPAID",
              copagoCents: 1_000_000,
              programId,
              sessionId,
              idempotencyKey: `psmm-${randomUUID()}`,
            },
            select: { id: true },
          })
        ).id;
      };
      const b1 = await mkBooking(1);
      const b2 = await mkBooking(2);
      await db.$executeRawUnsafe(
        `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents)
         VALUES ($1, $2, $3, $4, $5, $6, 200000)`,
        `psmm-al-${uniqueSuffix()}`,
        C.tenantId,
        depositId,
        programId,
        pc,
        b1
      );
      await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, b2);
      await db.$executeRawUnsafe(
        `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "planRuleId", "amountCents", origin,
           "idempotencyKey", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, 500000, 'STAFF', $7, ${NOW})`,
        `psmm-fee-${uniqueSuffix()}`,
        C.tenantId,
        b2,
        pc,
        C.practitionerId,
        ruleId,
        `fee:${randomUUID()}`
      );
      await C.cleanup();
      cleaned = true;
      const [left] = await db.$queryRawUnsafe<{ n: number }[]>(
        `SELECT ((SELECT count(*) FROM "PlanPolicyRule" WHERE "tenantId" = $1) + (SELECT count(*) FROM "PlanDeposit" WHERE "tenantId" = $1)
               + (SELECT count(*) FROM "OnlineChargeAllocation" WHERE "tenantId" = $1) + (SELECT count(*) FROM "BookingFee" WHERE "tenantId" = $1)
               + (SELECT count(*) FROM "TreatmentProgram" WHERE "tenantId" = $1) + (SELECT count(*) FROM "Tenant" WHERE id = $1))::int AS n`,
        C.tenantId
      );
      expect(left.n).toBe(0);
    } finally {
      if (!cleaned) await C.cleanup().catch(() => undefined);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-4] El cargo de un turno de PLAN
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-4] turno de plan: sin foto, otra regla, lo pagado de antemano, motivo apagado o regla por turno → P0001; con la foto queda PENDING con planRuleId · 3 roles", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const R = await rule(tx); // seña + multa FIXED por ausente (tarde apagado)
        const R2 = await rule(tx);
        const Rnone = await rule(tx, { feeKind: "NONE" }); // solo seña
        const tp = await program(tx, { planRuleId: R });
        const tpNoPhoto = await program(tx);
        const tpNone = await program(tx, { planRuleId: Rnone });
        const ns = () => booking(tx, { programId: tp, close: "NO_SHOW" });
        const b = { ok: await ns(), otherRule: await ns(), applied: await ns(), afr: await ns(), both: await ns(), paidDeposit: await ns() };
        const noPhoto = await booking(tx, { programId: tpNoPhoto, close: "NO_SHOW" });
        const late = await booking(tx, { programId: tp, close: "CANCELLED" });
        const none = await booking(tx, { programId: tpNone, close: "NO_SHOW" });
        const live = await booking(tx, { programId: tp });
        const afr = await absenceRule(tx);
        await as(tx, mode);
        const c = async (o: FeeOpts) => label((await fee(tx, o)).r);
        const ok = await fee(tx, { bookingId: b.ok, planRuleId: R });
        const res = {
          ok: ok.r.code,
          secondLive: await c({ bookingId: b.ok, planRuleId: R }),
          noPhoto: await c({ bookingId: noPhoto, planRuleId: R }),
          otherRule: await c({ bookingId: b.otherRule, planRuleId: R2 }),
          depositApplied: await c({ bookingId: b.applied, planRuleId: R, deposit: 100_000 }),
          motiveOff: await c({ bookingId: late, planRuleId: R, kind: "LATE_CANCEL" }),
          ruleWithoutFee: await c({ bookingId: none, planRuleId: Rnone }),
          perBookingRule: await c({ bookingId: b.afr, ruleId: afr }),
          bothRules: await c({ bookingId: b.both, ruleId: afr, planRuleId: R }),
          bornPaidDeposit: await c({ bookingId: b.paidDeposit, planRuleId: R, status: "PAID", paidVia: "DEPOSIT", deposit: 500_000 }),
          notClosed: await c({ bookingId: live, planRuleId: R }),
        };
        const [row] = await tx.$queryRawUnsafe<{ s: string; r: string | null; p: string | null; d: number }[]>(
          `SELECT status AS s, "ruleId" AS r, "planRuleId" AS p, "depositAppliedCents" AS d FROM "BookingFee" WHERE id = $1`,
          ok.id
        );
        // Cobrarlo y perdonarlo valen como un cargo de M33 (transiciones sin cambios); el plan del cargo es inmutable.
        const upd = (s: string) => run(tx, `UPDATE "BookingFee" SET ${s}, "updatedAt" = ${NOW} WHERE id = $1`, ok.id);
        const life = {
          changePlanRule: label(await upd(`"planRuleId" = '${R2}'`)),
          pay: (await upd(`status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = 'staff-user'`)).code,
          unpay: (await upd(`status = 'PENDING', "paidAt" = NULL, "paidVia" = NULL, "paymentMethod" = NULL, "collectedById" = NULL`)).code,
          waive: (await upd(`status = 'WAIVED', "waivedAt" = ${NOW}, "waivedByUserId" = 'staff-user', "waiveReason" = 'reactivated'`)).code,
        };
        return { res, row, life, R };
      });
      expect(out.res, mode).toEqual({
        ok: "OK",
        secondLive: "23505",
        noPhoto: "P0001:feePlanRule",
        otherRule: "P0001:feePlanRule",
        depositApplied: "P0001:feePlan",
        motiveOff: "P0001:feePlanRule",
        ruleWithoutFee: "P0001:feePlanRule",
        perBookingRule: "P0001:feePlan",
        bothRules: "23514",
        bornPaidDeposit: "P0001:feePlan",
        notClosed: "P0001:feeBooking",
      });
      expect(out.row, mode).toEqual({ s: "PENDING", r: null, p: out.R, d: 0 });
      expect(out.life, mode).toEqual({ changePlanRule: "P0001:feeImmutable", pay: "OK", unpay: "OK", waive: "OK" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-5] El cargo de un turno SUELTO (lo de M33)
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-5] turno suelto: acepta y rechaza lo mismo que M33; con planRuleId → 23514 o P0001; planRuleId inmutable · 3 roles", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const R = await rule(tx);
        const afr = await absenceRule(tx);
        const afrK2 = await absenceRule(tx, k2.practitionerId);
        const ns = () => booking(tx, { close: "NO_SHOW" });
        const b = { ok: await ns(), plus: await ns(), only: await ns(), k2: await ns(), dep: await ns(), deposit: await ns() };
        const live = await booking(tx);
        const nsK2 = await booking(tx, { practitionerId: k2.practitionerId, close: "NO_SHOW" });
        await as(tx, mode);
        const c = async (o: FeeOpts) => label((await fee(tx, o)).r);
        const ok = await fee(tx, { bookingId: b.ok, ruleId: afr });
        return {
          ok: ok.r.code,
          withPlanRuleToo: await c({ bookingId: b.plus, ruleId: afr, planRuleId: R }),
          onlyPlanRule: await c({ bookingId: b.only, planRuleId: R }),
          noRule: await c({ bookingId: b.only }),
          k2RuleOnA: await c({ bookingId: b.k2, ruleId: afrK2 }),
          k2RuleOnK2: await c({ bookingId: nsK2, ruleId: afrK2, practitionerId: k2.practitionerId }),
          notClosed: await c({ bookingId: live, ruleId: afr }),
          bornPaidDeposit: await c({ bookingId: b.deposit, ruleId: afr, status: "PAID", paidVia: "DEPOSIT", deposit: 500_000 }),
          bornPaidManual: await c({ bookingId: b.dep, ruleId: afr, status: "PAID", paidVia: "MANUAL" }),
          addPlanRule: label(await run(tx, `UPDATE "BookingFee" SET "planRuleId" = $2 WHERE id = $1`, ok.id, R)),
        };
      });
      expect(out, mode).toEqual({
        ok: "OK",
        withPlanRuleToo: "23514",
        onlyPlanRule: "P0001:feeRule",
        noRule: "P0001:feeRule",
        k2RuleOnA: "P0001:feeRule",
        k2RuleOnK2: "OK",
        notClosed: "P0001:feeBooking",
        bornPaidDeposit: "OK",
        bornPaidManual: "P0001:feeBorn",
        addPlanRule: "P0001:feeImmutable",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-6] La asignación con la seña como fuente
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-6] asignación con depositId: PENDING, por MP, de otro plan, sin fuente, dos fuentes o de más → rechazo; aceptada mueve onlineDepositCents · 3 roles", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const R = await rule(tx); // seña FIXED $2.000
        const tp = await program(tx, { planRuleId: R });
        const d = await deposit(tx, { programId: tp, planRuleId: R, amount: 300_000 });
        const b1 = await booking(tx, { programId: tp });
        const b2 = await booking(tx, { programId: tp, copagoCents: 100_000 });
        const b3 = await booking(tx, { programId: tp });
        // Otro plan con su seña cobrada a mano; otro con la seña saldada por MP.
        const other = await paidDeposit(tx, { planRuleId: R });
        const tpOnline = await program(tx, { planRuleId: R });
        const dOnline = await deposit(tx, { programId: tpOnline, planRuleId: R });
        await setDep(tx, dOnline.id, DEP_PAY_ONLINE);
        const bOnline = await booking(tx, { programId: tpOnline });
        const charge = await paidPlanCharge(tx, tp);
        await as(tx, mode);
        const al = async (o: Parameters<typeof allocate>[1]) => label((await allocate(tx, o)).r);
        const res: Record<string, string> = {};
        res.pending = await al({ programId: tp, bookingId: b1, cents: 100_000, depositId: d.id });
        res.payManual = (await setDep(tx, d.id, DEP_PAY_MANUAL)).code;
        res.online = await al({ programId: tpOnline, bookingId: bOnline, cents: 100_000, depositId: dOnline.id });
        res.otherPlan = await al({ programId: tp, bookingId: b1, cents: 100_000, depositId: other.depositId });
        res.noSource = await al({ programId: tp, bookingId: b1, cents: 100_000 });
        res.twoSources = await al({ programId: tp, bookingId: b1, cents: 100_000, depositId: d.id, chargeId: charge });
        res.overDeposit = await al({ programId: tp, bookingId: b1, cents: 300_001, depositId: d.id });
        res.overBooking = await al({ programId: tp, bookingId: b2, cents: 100_001, depositId: d.id });
        const before = await onlineDeposit(tx, b1);
        const ok1 = await allocate(tx, { programId: tp, bookingId: b1, cents: 250_000, depositId: d.id });
        res.ok1 = ok1.r.code;
        const after1 = await onlineDeposit(tx, b1);
        res.ok2 = await al({ programId: tp, bookingId: b2, cents: 50_000, depositId: d.id });
        res.exhausted = await al({ programId: tp, bookingId: b3, cents: 1, depositId: d.id });
        // La fuente de M28 sigue igual en el mismo turno (cuota $10.000: 2.500 de la seña + 7.500 del pago del plan).
        res.charge = await al({ programId: tp, bookingId: b1, cents: 750_000, chargeId: charge });
        res.chargeOverBooking = await al({ programId: tp, bookingId: b1, cents: 1, chargeId: charge });
        const after2 = await onlineDeposit(tx, b1);
        res.changeSource = label(await run(tx, `UPDATE "OnlineChargeAllocation" SET "depositId" = $2 WHERE id = $1`, ok1.id, other.depositId));
        res.dropSource = label(await run(tx, `UPDATE "OnlineChargeAllocation" SET "depositId" = NULL WHERE id = $1`, ok1.id));
        res.reverse = (
          await run(tx, `UPDATE "OnlineChargeAllocation" SET "reversedAt" = ${NOW}, "reverseReason" = 'refunded' WHERE id = $1`, ok1.id)
        ).code;
        const afterReverse = await onlineDeposit(tx, b1);
        res.del = label(await run(tx, `DELETE FROM "OnlineChargeAllocation" WHERE id = $1`, ok1.id));
        return { res, before, after1, after2, afterReverse };
      });
      expect(out.res, mode).toEqual({
        pending: "P0001:allocDeposit",
        payManual: "OK",
        online: "P0001:allocDeposit",
        otherPlan: "P0001:allocDeposit",
        noSource: "P0001:allocDeposit",
        twoSources: "23514",
        overDeposit: "P0001:allocOverSource",
        overBooking: "P0001:allocOverBooking",
        ok1: "OK",
        ok2: "OK",
        exhausted: "P0001:allocOverSource",
        charge: "OK",
        chargeOverBooking: "P0001:allocOverBooking",
        changeSource: "P0001:allocIdentity",
        dropSource: "P0001:allocIdentity",
        reverse: "OK",
        del: "P0001:allocNoDelete",
      });
      expect(out.before, mode).toEqual({ d: 0, f: 0 });
      expect(out.after1, mode).toEqual({ d: 250_000, f: 250_000 });
      expect(out.after2, mode).toEqual({ d: 1_000_000, f: 1_000_000 });
      expect(out.afterReverse, mode).toEqual({ d: 750_000, f: 750_000 });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-7] La seña del plan
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-7] la seña: nace PENDING para un plan con ESA foto con seña, con precio, sin archivar, de ese paciente y responsable; CHECK; una viva · 3 roles", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const R = await rule(tx);
        const R2 = await rule(tx);
        const Rnone = await rule(tx, { depositKind: "NONE" });
        const tp = await program(tx, { planRuleId: R });
        const tpNoPhoto = await program(tx);
        const tpNone = await program(tx, { planRuleId: Rnone });
        const tpNoPrice = await program(tx, { planRuleId: R, priced: false });
        const tpArchived = await program(tx, { planRuleId: R, archived: true });
        const tpOtherPatient = await program(tx, { planRuleId: R, patientId: pA2 });
        const tpWaived = await program(tx, { planRuleId: R });
        const tpB = await program(tx, { tenant: B, planRuleId: await rule(tx, { tenantId: B.tenantId }) });
        await as(tx, mode);
        const c = async (o: Parameters<typeof deposit>[1]) => label((await deposit(tx, o)).r);
        const idem = `plandep:${tp}`;
        const first = await deposit(tx, { programId: tp, planRuleId: R, idem });
        const w = await deposit(tx, { programId: tpWaived, planRuleId: R });
        return {
          ok: first.r.code,
          secondLive: await c({ programId: tp, planRuleId: R }),
          sameKey: await c({ programId: tpWaived, planRuleId: R, idem }),
          bornPaid: await c({ programId: tp, planRuleId: R, status: "PAID" }),
          noPhoto: await c({ programId: tpNoPhoto, planRuleId: R }),
          otherRule: await c({ programId: tp, planRuleId: R2 }),
          ruleWithoutDeposit: await c({ programId: tpNone, planRuleId: Rnone }),
          noPrice: await c({ programId: tpNoPrice, planRuleId: R }),
          archived: await c({ programId: tpArchived, planRuleId: R }),
          otherPatient: await c({ programId: tpOtherPatient, planRuleId: R, patientId: pA }),
          otherPractitioner: await c({ programId: tp, planRuleId: R, practitionerId: k2.practitionerId }),
          otherTenantProgram: await c({ programId: tpB, planRuleId: R }),
          amountTooLow: await c({ programId: tpWaived, planRuleId: R, amount: 99 }),
          shortKey: await c({ programId: tpWaived, planRuleId: R, idem: "corta" }),
          waiveThenNew: [(await setDep(tx, w.id, depWaive("manual"))).code, await c({ programId: tpWaived, planRuleId: R })].join(" "),
        };
      });
      expect(out, mode).toEqual({
        ok: "OK",
        secondLive: "23505",
        sameKey: "23505",
        bornPaid: "P0001:depBorn",
        noPhoto: "P0001:depPlan",
        otherRule: "P0001:depPlan",
        ruleWithoutDeposit: "P0001:depPlan",
        noPrice: "P0001:depPlan",
        archived: "P0001:depPlan",
        otherPatient: "P0001:depPlan",
        otherPractitioner: "P0001:depPlan",
        // La app no ve el plan de B (RLS): el guard no lo encuentra igual; owner y service tampoco (otro consultorio).
        otherTenantProgram: "P0001:depPlan",
        amountTooLow: "23514",
        shortKey: "23514",
        waiveThenNew: "OK OK",
      });
    }
  });

  it("[CF6-MIG38-7] la seña: transiciones; no sale de PAID(MANUAL) con asignaciones vivas; el reintegro conserva el rastro; inmutable; DELETE / TRUNCATE · 3 roles", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const R = await rule(tx);
        const mk = async () => {
          const programId = await program(tx, { planRuleId: R });
          const d = await deposit(tx, { programId, planRuleId: R, amount: 300_000 });
          expect(d.r.code).toBe("OK");
          return { programId, id: d.id };
        };
        const m = await mk(); // a mano: cobrar → asignar → no se anula → revertir → se anula
        const o = await mk(); // por MP: PAID(ONLINE) → reintegro
        const p = await mk(); // perdonar
        const bm = await booking(tx, { programId: m.programId });
        await as(tx, mode);
        const s = (id: string, set: string) => setDep(tx, id, set).then(label);
        const res: Record<string, string> = {};
        res.payWithoutMethod = await s(m.id, `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'MANUAL'`);
        res.touchWithoutStatus = await s(m.id, `"collectedById" = 'staff-user'`);
        res.payManual = await s(m.id, DEP_PAY_MANUAL);
        res.changeAmount = await s(m.id, `"amountCents" = 400000`);
        res.changePlanRule = await s(m.id, `"planRuleId" = 'otra'`);
        res.changePaidAt = await s(m.id, `"paidAt" = ${NOW} - interval '1 day'`);
        const al = await allocate(tx, { programId: m.programId, bookingId: bm, cents: 100_000, depositId: m.id });
        res.alloc = al.r.code;
        res.unpayWithLiveAlloc = await s(m.id, DEP_UNPAY);
        res.reverseAlloc = (
          await run(tx, `UPDATE "OnlineChargeAllocation" SET "reversedAt" = ${NOW}, "reverseReason" = 'refunded' WHERE id = $1`, al.id)
        ).code;
        res.unpay = await s(m.id, DEP_UNPAY);
        res.waiveManualPaid = [await s(m.id, DEP_PAY_MANUAL), await s(m.id, depWaive("manual"))].join(" ");
        res.payOnline = await s(o.id, DEP_PAY_ONLINE);
        res.onlineToPending = await s(o.id, DEP_UNPAY);
        res.refundClearingTrail = await s(o.id, `${depWaive("refunded")}, "paidChargeId" = 'otro-cobro'`);
        res.refund = await s(o.id, depWaive("refunded"));
        res.waive = await s(p.id, depWaive("manual"));
        res.waivedToPending = await s(p.id, `status = 'PENDING', "waivedAt" = NULL, "waivedByUserId" = NULL, "waiveReason" = NULL`);
        res.planClosed = [await s((await mk()).id, depWaive("plan_closed"))].join("");
        res.pendingRefunded = await s((await mk()).id, depWaive("refunded"));
        res.del = label(await run(tx, `DELETE FROM "PlanDeposit" WHERE id = $1`, p.id));
        // CASCADE: sin él, la FK de la asignación frena el TRUNCATE antes que el trigger (0A000).
        res.truncate = label(await run(tx, `TRUNCATE "PlanDeposit" CASCADE`));
        const [trail] = await tx.$queryRawUnsafe<{ v: string | null; c: string | null; w: string | null }[]>(
          `SELECT "paidVia" AS v, "paidChargeId" AS c, "waiveReason" AS w FROM "PlanDeposit" WHERE id = $1`,
          o.id
        );
        return { res, trail };
      });
      expect(out.res, mode).toEqual({
        payWithoutMethod: "23514",
        touchWithoutStatus: "P0001:depOnlyWithStatus",
        payManual: "OK",
        changeAmount: "P0001:depImmutable",
        changePlanRule: "P0001:depImmutable",
        changePaidAt: "P0001:depOnlyWithStatus",
        alloc: "OK",
        unpayWithLiveAlloc: "P0001:depLiveAllocs",
        reverseAlloc: "OK",
        unpay: "OK",
        waiveManualPaid: "OK P0001:depTransition",
        payOnline: "OK",
        onlineToPending: "P0001:depTransition",
        refundClearingTrail: "P0001:depKeepTrail",
        refund: "OK",
        waive: "OK",
        waivedToPending: "P0001:depTransition",
        planClosed: "OK",
        // Un PENDING no se «reintegra» (solo un PAID por MP): la base lo rechaza en la transición.
        pendingRefunded: "P0001:depTransition",
        del: "P0001:depNoDelete",
        truncate: mode === "owner" ? "P0001:depNoDelete" : "42501",
      });
      expect(out.trail, mode).toEqual({ v: "ONLINE", c: "oc-sin-fk", w: "refunded" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-8] depositDrift antes y después
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-8] depositDrift = 0 antes (función de M28 en ROLLBACK) y después con datos de M28; sin señas del plan da lo de M28; con seña a mano suma su término", async () => {
    const out = await inTx(db, async (tx) => {
      // Datos de M28: un turno suelto con su seña directa pagada, un turno de plan cubierto en parte por un pago del plan.
      const loose = await booking(tx);
      await bookingDepositCharge(tx, loose, { amount: 300_000, paid: true });
      const tp = await program(tx);
      const bp = await booking(tx, { programId: tp });
      const charge = await paidPlanCharge(tx, tp);
      expect((await allocate(tx, { programId: tp, bookingId: bp, cents: 400_000, chargeId: charge })).r.code).toBe("OK");
      /** La fórmula de M28 (2 términos), escrita a mano: lo que daba antes de M38. */
      const m28Formula = async (id: string) =>
        (
          await tx.$queryRawUnsafe<{ n: number }[]>(
            `SELECT (COALESCE((SELECT sum(c."amountCents") FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId"
                       AND ((c."bookingId" = b.id AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = b.id)
                       AND COALESCE(c."imputedKind", c."kind") = 'DEPOSIT' AND c.status = 'PAID'), 0)
                   + COALESCE((SELECT sum(a.cents) FROM "OnlineChargeAllocation" a JOIN "OnlineCharge" c ON c.id = a."chargeId"
                       AND c."tenantId" = a."tenantId" WHERE a."tenantId" = b."tenantId" AND a."bookingId" = b.id AND a."reversedAt" IS NULL
                       AND c.status = 'PAID'), 0))::int AS n FROM "Booking" b WHERE b.id = $1`,
            id
          )
        )[0].n;
      const after = {
        drift: await depositDriftCheck(tx),
        loose: { ...(await onlineDeposit(tx, loose)), m28: await m28Formula(loose) },
        plan: { ...(await onlineDeposit(tx, bp)), m28: await m28Formula(bp) },
      };
      // Con una seña del plan a mano asignada, el tercer término (y la fórmula de M28 ya no la ve).
      const R = await rule(tx);
      const withDep = await paidDeposit(tx, { planRuleId: R, amount: 200_000 });
      const bd = await booking(tx, { programId: withDep.programId });
      expect((await allocate(tx, { programId: withDep.programId, bookingId: bd, cents: 200_000, depositId: withDep.depositId })).r.code).toBe("OK");
      const third = { ...(await onlineDeposit(tx, bd)), m28: await m28Formula(bd), drift: await depositDriftCheck(tx) };
      // ANTES: la función de M28 tal cual está en su migration.sql, re-creada en esta tx (sin señas del plan asignadas ni
      // filas con depositId en el universo que mira, el drift tiene que dar 0 igual). Se revierte la asignación de la seña.
      await tx.$executeRawUnsafe(
        `UPDATE "OnlineChargeAllocation" SET "reversedAt" = ${NOW}, "reverseReason" = 'refunded' WHERE "depositId" = $1`,
        withDep.depositId
      );
      await tx.$executeRawUnsafe(fnBlock(readSql(M28_NAME), "booking_online_deposit_total").block.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"));
      const [m] = await tx.$queryRawUnsafe<{ m: string }[]>(
        `SELECT md5(prosrc) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'booking_online_deposit_total'`
      );
      const before = { md5: m.m, drift: await depositDriftCheck(tx), loose: await onlineDeposit(tx, loose), plan: await onlineDeposit(tx, bp) };
      return { after, third, before };
    });
    expect(out.after.drift).toEqual({ status: "PASS", detail: "0 turnos con drift" });
    expect(out.after.loose).toEqual({ d: 300_000, f: 300_000, m28: 300_000 });
    expect(out.after.plan).toEqual({ d: 400_000, f: 400_000, m28: 400_000 });
    expect(out.third).toEqual({ d: 200_000, f: 200_000, m28: 0, drift: { status: "PASS", detail: "0 turnos con drift" } });
    expect(out.before.md5).toBe(M38_REPLACED_MD5.booking_online_deposit_total);
    expect(out.before.drift).toEqual({ status: "PASS", detail: "0 turnos con drift" });
    expect(out.before.loose).toEqual({ d: 300_000, f: 300_000 });
    expect(out.before.plan).toEqual({ d: 400_000, f: 400_000 });
    // El ROLLBACK devolvió la función de M38.
    const [live] = await db.$queryRaw<{ m: string }[]>`
      SELECT md5(prosrc) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'booking_online_deposit_total'`;
    expect(live.m).toBe(EXPECTED_MD5.booking_online_deposit_total);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG38-9] Precheck
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG38-9] --post: los post.M38.* en PASS con su detalle exacto, y los gates de M28/M33 que M38 cambia (P0-3) en PASS", async () => {
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const by = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    expect(post.rows.filter((r) => r.group === "M38").map((r) => r.id).sort()).toEqual([
      "post.M38.checks",
      "post.M38.columns",
      "post.M38.depositDrift",
      "post.M38.fks",
      "post.M38.indexes",
      "post.M38.md5",
      "post.M38.objects",
      "post.M38.rls",
      "post.M38.sources",
      "post.M38.triggers",
      "post.md5.plan_deposit_guard",
      "post.md5.plan_policy_rule_guard",
    ]);
    for (const r of post.rows.filter((x) => x.group === "M38")) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    expect(by["post.M38.objects"].detail).toBe("los 10 objetos existen");
    expect(by["post.M38.columns"].detail).toBe(
      "tipos, nulabilidad y DEFAULT como el SQL de M38 (BookingFee.ruleId y OnlineChargeAllocation.chargeId relajadas a NULL)"
    );
    expect(by["post.M38.checks"].detail).toBe("9 CHECK validados · definiciones = las del SQL de M38 · las 2 tablas con sus 7 CHECK y ninguno de más");
    expect(by["post.M38.fks"].detail).toBe("12 FK validados · definiciones = las del SQL de M38");
    expect(by["post.M38.indexes"].detail).toBe("19 índices válidos y exactos; 8 únicos; 8 parciales (drift aceptado)");
    expect(by["post.M38.triggers"].detail).toBe("PlanPolicyRule_guard, PlanPolicyRule_no_truncate, PlanDeposit_guard, PlanDeposit_no_truncate");
    expect(by["post.M38.rls"].detail).toBe("2 tablas con ENABLE + FORCE; 2 policies exactas");
    expect(by["post.M38.md5"].detail).toBe(
      "md5 = 6387cd30090fe7242bd4eead1da5e529 · md5 = 03f7c1e27fbd864583909526e97a2188 · md5 = f38062009eaf6729dc0684decee14797 · " +
        "md5 = 8b9297672e94bed0481d9f1f6b78f223 · md5 = ae228c88c85287b377099c5bdb7623e1 · md5 = f2e373694617d993bb31824a7f1f3b72 · " +
        "md5 = e5e6d1b006f420cbf53121e995bc0806 · md5 = ce09ea3b6d9dede7cbd65be4cf2b5551 · md5 = 1e85d39d65ea4c14a4bde6feaa93e82e · " +
        "INVOKER con search_path fijo: plan_policy_rule_guard, plan_deposit_guard, booking_fee_guard, booking_online_deposit_total, online_charge_allocation_guard"
    );
    expect(by["post.M38.depositDrift"].detail).toBe("0 turnos con drift");
    expect(by["post.M38.sources"].detail).toMatch(
      /^0 filas fuera de «exactamente una» · \d+ cargos con la regla del plan · \d+ asignaciones de una seña · \d+ planes con foto · \d+ reglas del plan · \d+ señas/
    );
    // P0-3: los gates de M28/M33 que M38 hacía caer, en PASS con la forma acumulada.
    for (const id of ["post.M28.columns", "post.M28.functions", "post.M33.columns", "post.M33.checks", "post.M33.indexes", "post.M33.functions"]) {
      expect(by[id]?.status, `${id}: ${by[id]?.detail}`).toBe("PASS");
    }
    expect(by["post.M28.columns"].title).toMatch(/las 13 de la tabla \(con M38\)$/);
    expect(by["post.M33.checks"].detail).toMatch(/las 3 tablas con sus 12 CHECK y ninguno de más \(\+1 de M38 en BookingFee\)$/);
    expect(post.failed).toBe(false);
  });

  it("[CF6-MIG38-9] --pre: M38 «ya aplicada» saltea sus gates; forzado (evaluateApplied) ninguna consulta tira y los que miran «antes» caen", async () => {
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    const by = Object.fromEntries(pre.rows.map((r) => [r.id, r]));
    const gates = [
      "pre.M38.absent",
      "pre.M38.activity",
      "pre.M38.depositDrift",
      "pre.M38.fkTargets",
      "pre.M38.lastMigration",
      "pre.M38.md5",
      "pre.M38.notNull",
      "pre.M38.planBookingDeposits",
    ];
    expect(pre.rows.filter((r) => r.group === "M38").map((r) => r.id).sort()).toEqual([...gates, "pre.state.M38"].sort());
    expect(by["pre.state.M38"]).toMatchObject({ status: "WARN" });
    for (const id of gates) expect(by[id], id).toMatchObject({ status: "SKIP", detail: "M38 ya aplicada" });
    // P0-4: la actividad mira también las 5 tablas que M38 toma o referencia (y, desde CF6c W0, SupportThread al final: P0C-3).
    expect(by["pre.activity.locks"].title).toMatch(/TreatmentProgram, BookingFee, OnlineChargeAllocation, Practitioner, Tenant, SupportThread, Location, SaasPlanConfig, UserProfile, WhatsAppAccount, WhatsAppMessage\)$/);

    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    expect(f["pre.M38.absent"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M38.absent"].detail).toMatch(/^ya existen .*tabla PlanDeposit, tabla PlanPolicyRule/);
    expect(f["pre.M38.md5"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M38.md5"].detail).toContain(`booking_fee_guard(): md5 ${EXPECTED_MD5.booking_fee_guard} (≠ ${M38_REPLACED_MD5.booking_fee_guard})`);
    expect(f["pre.M38.notNull"]).toEqual(
      expect.objectContaining({ status: "FAIL", detail: expect.stringMatching(/BookingFee\.ruleId, OnlineChargeAllocation\.chargeId/) })
    );
    // P0-1: en el Docker la última es la última pendiente de CF6 (≠ M37, que es lo que espera M38 si M36/M37 ya están en prod).
    const lastLocal = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M38.lastMigration"]).toMatchObject({
      status: "FAIL",
      detail: `última = ${lastLocal} (≠ ${M37_NAME}): prod no está donde el runbook supone`,
    });
    expect(f["pre.M38.depositDrift"]).toMatchObject({ status: "PASS", detail: "0 turnos con drift" });
    expect(f["pre.M38.fkTargets"]).toMatchObject({
      status: "PASS",
      detail: "TreatmentProgram_id_tenantId_key, TreatmentProgram_id_patientId_key, Practitioner_id_tenantId_key únicos y válidos",
    });
    expect(["PASS", "WARN"]).toContain(f["pre.M38.activity"].status);
    expect(f["pre.M38.planBookingDeposits"].status).toBe("PASS");
  });

  it("[CF6-MIG38-9] con M38 DESHECHA en ROLLBACK los pre.M38.* dan PASS; con M38 puesta caen nombrando lo que existe", async () => {
    const out = await inTx(db, async (tx) => {
      const withM38 = {
        absent: await m38AbsentCheck(tx),
        md5: await m38ReplacedMd5Check(tx),
        notNull: await m38NotNullCheck(tx),
      };
      // Deshacer M38 (orden hijo → padre): columnas y CHECK de tablas viejas, tablas nuevas, funciones nuevas, las 3
      // reemplazadas de vuelta a su cuerpo de M28/M33 (del repo) y los NOT NULL.
      for (const s of [
        `ALTER TABLE "OnlineChargeAllocation" DROP CONSTRAINT "OnlineChargeAllocation_source_check", DROP COLUMN "depositId"`,
        `ALTER TABLE "BookingFee" DROP CONSTRAINT "BookingFee_rule_source_check", DROP COLUMN "planRuleId"`,
        `ALTER TABLE "TreatmentProgram" DROP COLUMN "planRuleId"`,
        `DROP TABLE "PlanDeposit"`,
        `DROP TABLE "PlanPolicyRule"`,
        `DROP FUNCTION plan_deposit_guard()`,
        `DROP FUNCTION plan_policy_rule_guard()`,
        fnBlock(readSql(M28_NAME), "booking_online_deposit_total").block.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
        fnBlock(readSql(M28_NAME), "online_charge_allocation_guard").block.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
        fnBlock(readSql(M33_NAME), "booking_fee_guard").block.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
        `ALTER TABLE "BookingFee" ALTER COLUMN "ruleId" SET NOT NULL`,
        `ALTER TABLE "OnlineChargeAllocation" ALTER COLUMN "chargeId" SET NOT NULL`,
      ]) {
        await tx.$executeRawUnsafe(s);
      }
      const undone = {
        absent: await m38AbsentCheck(tx),
        md5: await m38ReplacedMd5Check(tx),
        notNull: await m38NotNullCheck(tx),
        fkTargets: await m38FkTargetsCheck(tx),
        drift: await depositDriftCheck(tx),
      };
      // Un objeto de M38 creado a mano (un parcial con su nombre sobre una tabla vieja) hace caer `absent`.
      await tx.$executeRawUnsafe(`CREATE INDEX "BookingFee_planRuleId_idx" ON "BookingFee"("bookingId")`);
      const manual = await m38AbsentCheck(tx);
      return { withM38, undone, manual };
    });
    expect(out.withM38.absent.status).toBe("FAIL");
    expect(out.withM38.absent.detail).toBe(
      "ya existen (alguien los creó a mano o la migración quedó a medias): tabla PlanDeposit, tabla PlanPolicyRule, columna BookingFee.planRuleId, " +
        "columna OnlineChargeAllocation.depositId, columna TreatmentProgram.planRuleId, función plan_deposit_guard, función plan_policy_rule_guard; " +
        "además: CHECK BookingFee_rule_source_check, CHECK OnlineChargeAllocation_source_check, índice BookingFee_planRuleId_idx, " +
        "índice OnlineChargeAllocation_depositId_idx, índice TreatmentProgram_planRuleId_idx"
    );
    expect(out.withM38.md5.status).toBe("FAIL");
    expect(out.withM38.notNull).toEqual({
      status: "FAIL",
      detail: "no son NOT NULL (¿alguien las relajó a mano?): BookingFee.ruleId, OnlineChargeAllocation.chargeId",
    });
    expect(out.undone).toEqual({
      absent: { status: "PASS", detail: "ninguno de los 12 objetos existe todavía" },
      md5: {
        status: "PASS",
        detail: "booking_fee_guard, booking_online_deposit_total, online_charge_allocation_guard con el md5 de M28/M33 (lo que el CREATE OR REPLACE de M38 supone como base)",
      },
      notNull: { status: "PASS", detail: "BookingFee.ruleId y OnlineChargeAllocation.chargeId son NOT NULL" },
      fkTargets: {
        status: "PASS",
        detail: "TreatmentProgram_id_tenantId_key, TreatmentProgram_id_patientId_key, Practitioner_id_tenantId_key únicos y válidos",
      },
      drift: { status: "PASS", detail: "0 turnos con drift" },
    });
    expect(out.manual).toEqual({
      status: "FAIL",
      detail: "ya existen (alguien los creó a mano o la migración quedó a medias): índice BookingFee_planRuleId_idx",
    });
    // El ROLLBACK devolvió M38 entera.
    const [n] = await db.$queryRaw<{ t: string | null; m: string }[]>`
      SELECT to_regclass('public."PlanDeposit"')::text AS t,
             (SELECT md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'booking_fee_guard') AS m`;
    expect(n).toEqual({ t: `"PlanDeposit"`, m: EXPECTED_MD5.booking_fee_guard });
  });

  it("[CF6-MIG38-9] activity y planBookingDeposits cuentan con fixtures (solo números); los post.M38.* caen con su rotura (ROLLBACK)", async () => {
    const out = await inTx(db, async (tx) => {
      const base = { activity: await m38ActivityCheck(tx), deps: await m38PlanBookingDeposits(tx) };
      // Un link del plan ACTIVE (un webhook en vuelo) → WARN.
      const tp = await program(tx);
      await tx.$executeRawUnsafe(
        `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "programId",
           "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
         VALUES ($1, $2, 'LINK', 'FREE', 'ACTIVE', $3, $4, $5, $6, 100000, 'ARS', 'Saldo del plan', $7, 'staff-user',
                 ${NOW} + interval '1 day', $8, ${NOW}, ${NOW})`,
        `psmm-oc-${uniqueSuffix()}`,
        A.tenantId,
        accountId,
        A.practitionerId,
        pA,
        tp,
        randomBytes(16).toString("base64url"),
        `plan:${randomUUID()}`
      );
      // Un turno de plan con seña por turno pagada y otro con un link de seña vivo (lo que no se migra, C-PSM7).
      const bPaid = await booking(tx, { programId: tp });
      await bookingDepositCharge(tx, bPaid, { paid: true });
      const bLive = await booking(tx, { programId: tp });
      await bookingDepositCharge(tx, bLive);
      const withFixtures = {
        activity: await m38ActivityCheck(tx),
        deps: await m38PlanBookingDeposits(tx),
        depsRow: await m38PlanBookingDepositsCheck(tx),
      };
      // Roturas de los post (cada una en su SAVEPOINT).
      const res: Record<string, { status: string; detail: string }> = {};
      const breakWith = async (name: string, check: (t: Tx) => Promise<{ status: string; detail: string }>, ...ddl: string[]) => {
        await tx.$executeRawUnsafe(`SAVEPOINT psmm_post`);
        for (const s of ddl) await tx.$executeRawUnsafe(s);
        res[name] = await check(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT psmm_post`);
      };
      await breakWith("extraCheck", m38ChecksCheck, `ALTER TABLE "PlanDeposit" ADD CONSTRAINT "PlanDeposit_extra_check" CHECK ("amountCents" > 0)`);
      await breakWith("extraIndex", m38IndexesCheck, `CREATE INDEX "PlanDeposit_extra_idx" ON "PlanDeposit"("status")`);
      await breakWith(
        "partialChanged",
        m38IndexesCheck,
        `DROP INDEX "BookingFee_planRuleId_idx"`,
        `CREATE INDEX "BookingFee_planRuleId_idx" ON "BookingFee"("planRuleId")`
      );
      await breakWith("triggerDisabled", m38TriggersCheck, `ALTER TABLE "PlanDeposit" DISABLE TRIGGER "PlanDeposit_guard"`);
      await breakWith("md5Changed", m38Md5Check, `CREATE OR REPLACE FUNCTION plan_policy_rule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$ BEGIN RETURN NEW; END; $$`);
      await breakWith(
        "sourceViolated",
        m38SourcesCheck,
        `ALTER TABLE "OnlineChargeAllocation" DROP CONSTRAINT "OnlineChargeAllocation_source_check"`,
        `ALTER TABLE "OnlineChargeAllocation" DISABLE TRIGGER "OnlineChargeAllocation_guard"`,
        `ALTER TABLE "OnlineChargeAllocation" DISABLE TRIGGER "OnlineChargeAllocation_sync_booking"`,
        `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "programId", "patientId", "bookingId", cents)
           VALUES ('psmm-al-roto', '${A.tenantId}', '${tp}', '${pA}', '${bPaid}', 1)`
      );
      return { base, withFixtures, res };
    });
    expect(["PASS", "WARN"]).toContain(out.base.activity.status);
    expect(out.withFixtures.activity.status).toBe("WARN");
    expect(out.withFixtures.activity.detail).toMatch(/^\d+ links del plan ACTIVE · \d+ AUTHORIZED: un webhook durante el deploy puede dar 40P01/);
    expect(out.withFixtures.deps).toEqual({
      paidBookings: out.base.deps.paidBookings + 1,
      paidTenants: Math.max(out.base.deps.paidTenants, 1),
      liveLinks: out.base.deps.liveLinks + 1,
      liveTenants: Math.max(out.base.deps.liveTenants, 1),
    });
    expect(out.withFixtures.depsRow.status).toBe("PASS");
    expect(out.withFixtures.depsRow.detail).toMatch(/^\d+ turnos de plan con seña por turno pagada \(\d+ consultorios\) · \d+ links de seña vivos/);
    expect(out.res.extraCheck).toEqual({ status: "FAIL", detail: "8 CHECK validados (se esperaban 7)" });
    expect(out.res.extraIndex).toEqual({ status: "FAIL", detail: "índices de más en las tablas nuevas: PlanDeposit_extra_idx" });
    expect(out.res.partialChanged).toEqual({ status: "FAIL", detail: "con otra definición: BookingFee_planRuleId_idx" });
    expect(out.res.triggerDisabled).toEqual({ status: "FAIL", detail: "faltan, deshabilitados o distintos: PlanDeposit_guard" });
    expect(out.res.md5Changed.status).toBe("FAIL");
    expect(out.res.md5Changed.detail).toMatch(/^md5 = \w+ \(se esperaba 6387cd30090fe7242bd4eead1da5e529\)/);
    expect(out.res.sourceViolated).toEqual({
      status: "FAIL",
      detail: "1 asignaciones sin exactamente una fuente (¿el CHECK quedó NOT VALID o deshabilitado?)",
    });
  });
});

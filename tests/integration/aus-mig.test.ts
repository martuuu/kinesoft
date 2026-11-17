/**
 * M33 `20261115120000_bc_cargos_ausencia` · Bloque C, BC3 («Cargos por ausencia» + 4B de F2), ola W0, sesión AUS-MIG. ADR-048.
 * Diseño: `wip-20/bc-design-aus.md` §B (SQL literal), §B.2 (precheck), §F (tests) y contratos C-AUS1/2/5/6/7/8 y C-4B.
 *
 * Qué se prueba (molde hcr-mig / cf5-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada caso de
 * escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS aplicado— y
 * como `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma.
 *   [AUS-MIG1]  CHECK del rastro de cierre y de 4B (por INSERT: el trigger es solo de UPDATE): fuente fuera de la lista,
 *               rastro con otro estado, hora sin fuente, quién sin hora, marca de la OS sin monto o sin paciente, monto
 *               pagado por la OS sin confirmar → 23514; las formas válidas entran.
 *   [AUS-MIG2]  Booking_close_stamp estampa: CANCELLED (hora de la BASE con clock_timestamp, fuente y quién del MISMO
 *               UPDATE), NO_SHOW (hora + quién), CANCELLED → NO_SHOW limpia la cancelación; reactivar limpia todo.
 *   [AUS-MIG3]  Congela el rastro: sin transición de estado, tocar hora/fuente/quién (solos o junto al mismo estado) no
 *               cambia nada; en la transición la hora la pone la base aunque el UPDATE traiga otra.
 *   [AUS-MIG4]  Un UPDATE «viejo» (sin fuente) → 'UNKNOWN'; el UPDATE de otra columna no dispara (WHEN); los DOS triggers
 *               de Booking conviven (Booking_import_autoassign sigue asignando).
 *   [AUS-MIG5]  AbsenceFeeRule: CHECKs de monto/disparadores/período; una vigente por consultorio y por profesional (23505);
 *               solo se cierra (cambiar, reabrir o tocar una cerrada → 23514); DELETE → P0001; TRUNCATE → P0001 (owner)
 *               o 42501 (app/service sin el privilegio); FK compuesta del profesional de otro consultorio → 23503.
 *   [AUS-MIG6]  BookingFee al INSERT: turno no cerrado con ese motivo, de plan, de otro profesional, de otro paciente, regla
 *               de otro profesional → P0001 (desde CF6b M38 el de plan cae por su rama propia: «usa la regla del plan»;
 *               el turno de plan CON foto lo prueba [CF6-MIG38-4] en cf6-psm-mig.test.ts); nace PENDING o PAID por lo pagado de antemano (otro → P0001); CHECKs de monto,
 *               clave, estado y forma del cobro → 23514; un vivo por turno (23505), un perdonado no cuenta.
 *   [AUS-MIG7]  BookingFee: transiciones válidas (cobrar a mano/MP, anular el cobro, perdonar, reintegro) e inválidas
 *               (→ P0001), monto/regla/identidad inmutables, el cobro no cambia sin el estado, perdonar un pendiente no
 *               inventa un cobro (W0-REV-1), perdonar algo cobrado conserva el rastro
 *               del cobro; DELETE / TRUNCATE → P0001.
 *   [AUS-MIG8]  OnlineCharge."feeId": la forma (con turno, plan o imputación → 23514), el guard al INSERT (cargo no
 *               pendiente, de otro paciente o profesional, monto de más → P0001), feeId inmutable (P0001) y un link vivo
 *               por cargo (23505).
 *   [AUS-MIG9]  Guard «fee-applied»: lo pagado de antemano de un turno cuyo cargo vivo lo consume no se imputa a otro
 *               turno (P0001); con el cargo perdonado, o sin consumir seña, se imputa. El cuerpo es el de M28 LITERAL + feeId.
 *   [AUS-MIG10] Backfill 4B (el SQL REAL de M33, en ROLLBACK): una fila por rama del audit de 3A y el total = lo que dice
 *               el precheck (`m33F2DeferredExpected`), sin mover "updatedAt".
 *   [AUS-MIG11] RLS de las 3 tablas nuevas (kinesoft_app): otro consultorio no ve ni escribe; sin GUC no ve nada; WITH
 *               CHECK; el canal service ve todo. CHECKs de PractitionerBookingPolicy (plazos, seña todo o nada).
 *   [AUS-MIG12] Objetos con su definición exacta: columnas, CHECKs, FKs (compuestas), índices (parciales), funciones (INVOKER
 *               + search_path + md5), triggers (Booking: exactamente 2), RLS + FORCE + policy, GRANTs.
 *   [AUS-MIG13] Precheck de prod: `--post` da PASS en cada `post.M33.*` estructural; `post.M33.f2Backfill` queda en SKIP con
 *               el sello `BACKFILL_SEAL` (de un solo uso, A.0 hallazgo 3 de CF6) y su función, en ROLLBACK, puede dar FAIL.
 *               El `--pre` exige M33 aplicada (`pre.state.M33` + `pre.M33.present`); el `--pre` forzado y los `pre.M33.*`
 *               (absent, md5, bookingTriggers, liveHolds, f2Deferred, closedRows…) se podaron en CF6a Paso 0 (C-P0-2/C-P0-4).
 *   [AUS-MIG14] `deleteTenantDeep` limpia un consultorio con reglas, cargos (que no se borran nunca), políticas y links de cargo.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`), salvo [AUS-MIG14]. Datos sintéticos, solo ids y centavos.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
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
import { createPlan } from "@/tests/helpers/plan-factory";
import {
  BACKFILL_SEAL,
  EXPECTED_MD5,
  M33_CHECK_DEFS,
  M33_FK_DEFS,
  M33_INDEX_DEFS,
  M33_TRIGGER_DEFS,
  M38_CHECK_DEFS,
  M38_FK_DEFS,
  M38_INDEX_DEFS,
  m33F2BackfillCheck,
  migrationName,
  m33F2DeferredExpected,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Exec = Pick<Tx, "$executeRawUnsafe" | "$queryRawUnsafe">;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const MIGRATION_NAME = "20261115120000_bc_cargos_ausencia";
const MIGRATION = path.join(MIGRATIONS_DIR, MIGRATION_NAME, "migration.sql");
const M28_MIGRATION = path.join(MIGRATIONS_DIR, "20261111130000_pp_cobro_plan", "migration.sql");
/**
 * md5(prosrc) de `online_charge_guard()` de M28 (el que M33 reemplazó). Era `M28_MD5` del precheck, que se podó en CF6a
 * Paso 0 junto con `pre.M33.md5` (M33 ya está en prod): queda literal acá para seguir probando que M33 = M28 + feeId.
 */
const M28_ONLINE_CHARGE_GUARD_MD5 = "ddcd83cd52ae33d928347750557def83";

/** El backfill 4B tal cual está en el archivo (sin comentarios): B0 (tabla temporal) y el UPDATE de Booking. */
const SQL_NO_COMMENTS = RUN ? readFileSync(MIGRATION, "utf8").replace(/--[^\n]*/g, "") : "";
const B0 = SQL_NO_COMMENTS.match(/CREATE TEMP TABLE m33_f2_defer[\s\S]*?;/g);
const B1 = SQL_NO_COMMENTS.match(/UPDATE "Booking" b[\s\S]*?;/g);

/** Mensajes de los guards (el texto es contrato: AUS-FEE / AUS-MP los mapean a copy). */
const FEE_NEVER_DELETED = /BookingFee no se borra nunca \(se perdona\)/;
const FEE_BORN = /nace PENDING o PAID por lo pagado de antemano/;
// CF6b M38 (PSM-MIG, P0-5): el primer RAISE pierde «, es de un plan» (el turno de plan tiene su rama, FEE_PLAN); sigue
// diciendo «no está cerrado con ese motivo», que es lo que mapea `bookingFeeDbError`.
const FEE_BOOKING = /no está cerrado con ese motivo o no es de ese profesional/;
/** M38: un turno de plan sin la regla del plan (o con lo pagado de antemano aplicado, o naciendo PAID). */
const FEE_PLAN = /el cargo de un turno de plan usa la regla del plan, no aplica lo pagado de antemano y nace PENDING/;
const FEE_RULE = /no es del consultorio ni de ese profesional/;
const FEE_IMMUTABLE = /identidad, monto y regla inmutables/;
const FEE_ONLY_WITH_STATUS = /el cobro y el perdón cambian solo con el estado/;
const FEE_TRANSITION = /transición .* no permitida/;
const FEE_KEEP_TRAIL = /el rastro del cobro no se borra al perdonar/;
const FEE_WAIVE_NO_PAYMENT = /perdonar un cargo pendiente no registra un cobro/;
const RULE_NEVER_DELETED = /AbsenceFeeRule no se borra nunca \(se cierra\)/;
const RULE_ONLY_CLOSE = /solo se cierra una versión vigente/;
const OC_FEE = /el cargo .* no está pendiente, no es de este paciente y profesional, o el monto supera lo que se debe/;
const OC_IMMUTABLE = /identidad y monto inmutables/;
const OC_FEE_APPLIED = /retenido por un cargo por ausencia \(fee-applied\)/;

const NOW = `(now() AT TIME ZONE 'UTC')`;

describe.skipIf(!RUN)("M33 bc_cargos_ausencia", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let k2: { userId: string; practitionerId: string }; // segundo profesional de A
  let pA: string; // paciente de A
  let pA2: string; // otro paciente de A
  let pB: string; // paciente de B
  let accountId: string; // cuenta MP del consultorio A (sirve para cualquier profesional)
  let planBookingId: string; // turno de un plan de A, NO_SHOW (nunca genera cargo, E9)
  let planA: string; // plan de pA (responsable: el profesional de la factory), sin sesiones

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    k2 = await addPractitioner(db, A);
    pA = await addPatient(db, A);
    pA2 = await addPatient(db, A);
    pB = await addPatient(db, B);
    accountId = await insertAccount(db, A.tenantId);
    planBookingId = (await createPlan(db, A, { patientId: pA2, sessions: 1, bookings: 1, bookingStatus: "NO_SHOW" })).bookingIds[0];
    planA = (await createPlan(db, A, { patientId: pA, sessions: 0 })).programId;
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }

  async function insertAccount(x: Exec, tenantId: string): Promise<string> {
    const id = `ausm-acc-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
         status, "connectedByUserId", "connectedAt", "updatedAt")
       VALUES ($1, $2, NULL, 'CLINIC'::"MpAccountKind", '123456789', false, $3, false, 'ACTIVE'::"MpAccountStatus", 'test-user',
               ${NOW}, ${NOW})`,
      id,
      tenantId,
      randomBytes(16).toString("base64url")
    );
    return id;
  }

  let slot = 0;
  type BookingOpts = {
    tenantId?: string;
    patientId?: string | null;
    practitionerId?: string;
    serviceId?: string;
    status?: string;
    copagoCents?: number | null;
    insurerPaidAt?: Date | null;
    extraCols?: string;
    extraVals?: string;
  };
  /** Turno por INSERT directo (un minuto distinto por llamada: el único (tenant, paciente, instante) no choca). */
  async function insertBooking(x: Exec, o: BookingOpts = {}): Promise<string> {
    const id = `ausm-bk-${uniqueSuffix()}`;
    slot += 1;
    const t = o.tenantId === B?.tenantId ? B : A;
    await x.$executeRawUnsafe(
      `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status,
         "idempotencyKey", "copagoCents", "insurerPaidAt", "updatedAt"${o.extraCols ? `, ${o.extraCols}` : ""})
       VALUES ($1, $2, $3, $4, $5, ${NOW} + make_interval(days => 5, mins => $6::int), 45, $7::"BookingStatus", $8, $9, $10,
               ${NOW}${o.extraVals ? `, ${o.extraVals}` : ""})`,
      id,
      t.tenantId,
      o.patientId === undefined ? (t === B ? pB : pA) : o.patientId,
      o.practitionerId ?? t.practitionerId,
      o.serviceId ?? t.serviceId,
      slot,
      o.status ?? "CONFIRMED",
      `ausm-${randomUUID()}`,
      o.copagoCents === undefined ? null : o.copagoCents,
      o.insurerPaidAt ?? null
    );
    return id;
  }

  type Trail = {
    status: string;
    cancelledAt: Date | null;
    cancelledByUserId: string | null;
    cancelSource: string | null;
    noShowAt: Date | null;
    noShowByUserId: string | null;
    updatedAt: Date;
  };
  const trail = async (x: Exec, id: string): Promise<Trail> =>
    (
      await x.$queryRawUnsafe<Trail[]>(
        `SELECT status::text AS status, "cancelledAt", "cancelledByUserId", "cancelSource", "noShowAt", "noShowByUserId", "updatedAt"
           FROM "Booking" WHERE id = $1`,
        id
      )
    )[0];
  const setBooking = (x: Exec, id: string, set: string, ...params: unknown[]) =>
    attempt(x as Tx, () => x.$executeRawUnsafe(`UPDATE "Booking" SET ${set} WHERE id = $1`, id, ...params));

  type RuleOpts = {
    tenantId?: string;
    practitionerId?: string | null;
    active?: boolean;
    kind?: "FIXED" | "PERCENT";
    fixed?: number | null;
    pct?: number | null;
    onNoShow?: boolean;
    onLate?: boolean;
    from?: string;
    to?: string | null;
  };
  async function insertRule(x: Exec, o: RuleOpts = {}): Promise<string> {
    const id = `ausm-rule-${uniqueSuffix()}`;
    const kind = o.kind ?? "FIXED";
    await x.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10::timestamp, $11::timestamp, 'staff-user')`,
      id,
      o.tenantId ?? A.tenantId,
      o.practitionerId === undefined ? null : o.practitionerId,
      o.active ?? true,
      kind,
      o.fixed !== undefined ? o.fixed : kind === "FIXED" ? 500_000 : null,
      o.pct !== undefined ? o.pct : kind === "PERCENT" ? 5000 : null,
      o.onNoShow ?? true,
      o.onLate ?? true,
      o.from ?? "2026-01-01 00:00:00",
      o.to ?? null
    );
    return id;
  }

  type FeeOpts = {
    bookingId: string;
    ruleId: string;
    tenantId?: string;
    patientId?: string;
    practitionerId?: string;
    kind?: "NO_SHOW" | "LATE_CANCEL";
    amount?: number;
    deposit?: number;
    status?: string;
    paidVia?: string | null;
    origin?: string;
    idem?: string;
    method?: string | null;
    collectedBy?: string | null;
  };
  async function insertFee(x: Exec, o: FeeOpts): Promise<string> {
    const id = `ausm-fee-${uniqueSuffix()}`;
    const paidVia = o.paidVia ?? null;
    await x.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "paidAt", "paidVia", "paymentMethod",
         "collectedById", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'staff-user', CASE WHEN $13::text IS NULL THEN NULL ELSE ${NOW} END,
               $13, $14::"BookingPaymentMethod", $15, ${NOW})`,
      id,
      o.tenantId ?? A.tenantId,
      o.bookingId,
      o.patientId ?? pA,
      o.practitionerId ?? A.practitionerId,
      o.kind ?? "NO_SHOW",
      o.ruleId,
      o.amount ?? 500_000,
      o.deposit ?? 0,
      o.status ?? "PENDING",
      o.origin ?? "STAFF",
      o.idem ?? `fee:${randomUUID()}`,
      paidVia,
      o.method ?? null,
      o.collectedBy ?? null
    );
    return id;
  }
  const setFee = (x: Exec, id: string, set: string) =>
    attempt(x as Tx, () => x.$executeRawUnsafe(`UPDATE "BookingFee" SET ${set}, "updatedAt" = ${NOW} WHERE id = $1`, id));
  const PAY_MANUAL = `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = 'staff-user'`;
  const UNPAY = `status = 'PENDING', "paidAt" = NULL, "paidVia" = NULL, "paymentMethod" = NULL, "collectedById" = NULL`;
  const waive = (reason: string) => `status = 'WAIVED', "waivedAt" = ${NOW}, "waivedByUserId" = 'staff-user', "waiveReason" = '${reason}'`;

  /** La regla vigente del consultorio (una sola por el único parcial): la de la tx si ya hay, si no una nueva. */
  async function clinicRule(x: Exec, tenantId = A.tenantId): Promise<string> {
    const [r] = await x.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id FROM "AbsenceFeeRule" WHERE "tenantId" = $1 AND "practitionerId" IS NULL AND "effectiveTo" IS NULL`,
      tenantId
    );
    return r?.id ?? insertRule(x, { tenantId });
  }
  /** Un turno cerrado + la regla del consultorio (el par mínimo para un cargo). */
  async function closedWithRule(x: Exec, status: "NO_SHOW" | "CANCELLED" = "NO_SHOW", o: BookingOpts = {}) {
    const bookingId = await insertBooking(x, o);
    await x.$executeRawUnsafe(`UPDATE "Booking" SET status = $2::"BookingStatus" WHERE id = $1`, bookingId, status);
    return { bookingId, ruleId: await clinicRule(x, o.tenantId) };
  }

  type ChargeOpts = {
    bookingId?: string | null;
    kind?: "FULL" | "DEPOSIT" | "FREE";
    amount?: number;
    patientId?: string;
    practitionerId?: string;
    feeId?: string | null;
    programId?: string | null;
  };
  /** Cobro como lo crea la app (LINK, ACTIVE, sin preferencia). */
  async function insertCharge(x: Exec, o: ChargeOpts = {}): Promise<string> {
    const id = `ausm-oc-${uniqueSuffix()}`;
    const bookingId = o.bookingId ?? null;
    await x.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
         "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt",
         "feeId", "programId")
       VALUES ($1, $2, 'LINK', $3::"OnlineChargeKind", 'ACTIVE', $4, $5, $6, $7, $8, 'ARS', 'Cargo por ausencia', $9, 'staff-user',
               ${NOW} + interval '7 days', $10, ${NOW}, ${NOW}, $11, $12)`,
      id,
      A.tenantId,
      o.kind ?? (bookingId ? "DEPOSIT" : "FREE"),
      accountId,
      o.practitionerId ?? A.practitionerId,
      o.patientId ?? pA,
      bookingId,
      o.amount ?? 100_000,
      randomBytes(16).toString("base64url"),
      `link:${randomUUID()}`,
      o.feeId ?? null,
      o.programId ?? null
    );
    return id;
  }
  const payCharge = (x: Exec, id: string) =>
    x.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOW},
         "settledAt" = ${NOW}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
         "mpStatus" = 'approved', "updatedAt" = ${NOW} WHERE id = $1`,
      id,
      String(Math.floor(Math.random() * 1e9))
    );
  const impute = (x: Exec, chargeId: string, targetBookingId: string) =>
    attempt(x as Tx, () =>
      x.$executeRawUnsafe(
        `UPDATE "OnlineCharge" SET "imputedBookingId" = $1, "imputedKind" = 'DEPOSIT', "imputedAt" = ${NOW},
           "imputedByUserId" = 'staff-user', "updatedAt" = ${NOW} WHERE id = $2`,
        targetBookingId,
        chargeId
      )
    );

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG1] CHECKs del rastro y de 4B
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG1] CHECK del rastro de cierre y de 4B: las formas inválidas → 23514; las válidas entran", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (o: BookingOpts) => (await attempt(tx, () => insertBooking(tx, o))).code;
        const trailCols = `"cancelledAt", "cancelledByUserId", "cancelSource", "noShowAt", "noShowByUserId"`;
        const t = (status: string, vals: string) => c({ status, extraCols: trailCols, extraVals: vals });
        const insurerCols = `"copagoInsurerAt", "copagoInsurerById", "copagoInsurerCents", "insurerPaidCents"`;
        const i = (vals: string, o: BookingOpts = {}) => c({ ...o, extraCols: insurerCols, extraVals: vals });
        return {
          cancelledOk: await t("CANCELLED", `${NOW}, 'u1', 'STAFF', NULL, NULL`),
          cancelledLegacy: await t("CANCELLED", `NULL, NULL, NULL, NULL, NULL`), // los de antes de M33: sin rastro
          noShowOk: await t("NO_SHOW", `NULL, NULL, NULL, ${NOW}, 'u1'`),
          badSource: await t("CANCELLED", `${NOW}, NULL, 'PORTAL', NULL, NULL`),
          trailOnConfirmed: await t("CONFIRMED", `${NOW}, NULL, 'STAFF', NULL, NULL`),
          sourceOnly: await t("CANCELLED", `NULL, NULL, 'STAFF', NULL, NULL`),
          whoWithoutTime: await t("CANCELLED", `NULL, 'u1', NULL, NULL, NULL`),
          timeWithoutSource: await t("CANCELLED", `${NOW}, NULL, NULL, NULL, NULL`),
          noShowOnCancelled: await t("CANCELLED", `${NOW}, NULL, 'STAFF', ${NOW}, NULL`),
          noShowWhoWithoutTime: await t("NO_SHOW", `NULL, NULL, NULL, NULL, 'u1'`),
          insurerOk: await i(`${NOW}, 'u1', 150000, NULL`, { copagoCents: 0 }),
          insurerPaidOk: await i(`${NOW}, NULL, 0, 90000`, { copagoCents: 0, insurerPaidAt: new Date() }),
          insurerNoCents: await i(`${NOW}, 'u1', NULL, NULL`),
          insurerCentsNoMark: await i(`NULL, NULL, 1000, NULL`),
          insurerWhoNoMark: await i(`NULL, 'u1', NULL, NULL`),
          insurerTooMuch: await i(`${NOW}, NULL, 100000001, NULL`),
          insurerNegative: await i(`${NOW}, NULL, -1, NULL`),
          insurerGuest: await i(`${NOW}, NULL, 1000, NULL`, { patientId: null }),
          paidCentsUnconfirmed: await i(`NULL, NULL, NULL, 1000`),
          paidCentsNegative: await i(`NULL, NULL, NULL, -1`, { insurerPaidAt: new Date() }),
        };
      });
      expect(out, mode).toEqual({
        cancelledOk: "OK",
        cancelledLegacy: "OK",
        noShowOk: "OK",
        badSource: "23514",
        trailOnConfirmed: "23514",
        sourceOnly: "23514",
        whoWithoutTime: "23514",
        timeWithoutSource: "23514",
        noShowOnCancelled: "23514",
        noShowWhoWithoutTime: "23514",
        insurerOk: "OK",
        insurerPaidOk: "OK",
        insurerNoCents: "23514",
        insurerCentsNoMark: "23514",
        insurerWhoNoMark: "23514",
        insurerTooMuch: "23514",
        insurerNegative: "23514",
        insurerGuest: "23514",
        paidCentsUnconfirmed: "23514",
        paidCentsNegative: "23514",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG2] El trigger estampa y limpia
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG2] Booking_close_stamp: estampa CANCELLED y NO_SHOW con la hora de la base; reactivar limpia", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const b1 = await insertBooking(tx);
        const b2 = await insertBooking(tx);
        const [{ txStart }] = await tx.$queryRawUnsafe<{ txStart: Date }[]>(`SELECT ${NOW} AS "txStart"`);
        // clock_timestamp (no now()): la hora es la del UPDATE, no la del inicio de la tx.
        await tx.$executeRawUnsafe(`SELECT pg_sleep(0.25)`);
        await as(tx, mode);
        const cancel = await setBooking(tx, b1, `status = 'CANCELLED', "cancelSource" = 'STAFF', "cancelledByUserId" = 'u-staff'`);
        const afterCancel = await trail(tx, b1);
        const noShow = await setBooking(tx, b2, `status = 'NO_SHOW', "noShowByUserId" = 'u-sec'`);
        const afterNoShow = await trail(tx, b2);
        // CANCELLED → NO_SHOW: la cancelación se limpia y se estampa el ausente.
        const swap = await setBooking(tx, b1, `status = 'NO_SHOW', "noShowByUserId" = 'u-k'`);
        const afterSwap = await trail(tx, b1);
        // Reactivar: todo el rastro vuelve a NULL (aunque el UPDATE intente dejar algo).
        const react1 = await setBooking(tx, b1, `status = 'CONFIRMED', "noShowByUserId" = 'u-k'`);
        const afterReact1 = await trail(tx, b1);
        const react2 = await setBooking(tx, b2, `status = 'COMPLETED'`);
        const afterReact2 = await trail(tx, b2);
        const [{ db: dbNow }] = await tx.$queryRawUnsafe<{ db: Date }[]>(`SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS db`);
        return { txStart, dbNow, cancel, afterCancel, noShow, afterNoShow, swap, afterSwap, react1, afterReact1, react2, afterReact2 };
      });
      expect([out.cancel.code, out.noShow.code, out.swap.code, out.react1.code, out.react2.code], mode).toEqual(["OK", "OK", "OK", "OK", "OK"]);
      expect(out.afterCancel, mode).toMatchObject({ status: "CANCELLED", cancelSource: "STAFF", cancelledByUserId: "u-staff", noShowAt: null });
      expect(out.afterCancel.cancelledAt!.getTime() - out.txStart.getTime(), mode).toBeGreaterThanOrEqual(200);
      expect(out.afterCancel.cancelledAt!.getTime(), mode).toBeLessThanOrEqual(out.dbNow.getTime());
      expect(out.afterCancel.cancelledAt!.getTime() % 1, mode).toBe(0);
      expect(out.afterNoShow, mode).toMatchObject({ status: "NO_SHOW", noShowByUserId: "u-sec", cancelledAt: null, cancelSource: null });
      expect(out.afterNoShow.noShowAt, mode).toBeInstanceOf(Date);
      expect(out.afterSwap, mode).toMatchObject({
        status: "NO_SHOW",
        cancelledAt: null,
        cancelledByUserId: null,
        cancelSource: null,
        noShowByUserId: "u-k",
      });
      expect(out.afterSwap.noShowAt, mode).toBeInstanceOf(Date);
      for (const r of [out.afterReact1, out.afterReact2]) {
        expect(r, mode).toMatchObject({ cancelledAt: null, cancelledByUserId: null, cancelSource: null, noShowAt: null, noShowByUserId: null });
      }
      expect([out.afterReact1.status, out.afterReact2.status], mode).toEqual(["CONFIRMED", "COMPLETED"]);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG3] Congela el rastro
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG3] sin transición el rastro no se mueve (ni a mano); en la transición la hora la pone la base", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const b = await insertBooking(tx);
        const live = await insertBooking(tx);
        await as(tx, mode);
        await setBooking(tx, b, `status = 'CANCELLED', "cancelSource" = 'PATIENT_PORTAL'`);
        const before = await trail(tx, b);
        const r = {
          touchTime: await setBooking(tx, b, `"cancelledAt" = '2020-01-01 00:00:00'`),
          touchSource: await setBooking(tx, b, `"cancelSource" = 'BLOCK', "cancelledByUserId" = 'intruder'`),
          sameStatus: await setBooking(tx, b, `status = 'CANCELLED', "cancelSource" = 'STAFF', "noShowAt" = ${NOW}`),
          // En un turno vivo, escribir rastro sin transición: el trigger lo restaura (NULL) y el CHECK queda satisfecho.
          liveTouch: await setBooking(tx, live, `"cancelledAt" = ${NOW}, "cancelSource" = 'STAFF', "noShowByUserId" = 'x'`),
        };
        const after = await trail(tx, b);
        const liveAfter = await trail(tx, live);
        // En la transición, una hora que trae el UPDATE se ignora.
        await setBooking(tx, live, `status = 'NO_SHOW', "noShowAt" = '2020-01-01 00:00:00'`);
        const forged = await trail(tx, live);
        return { before, r, after, liveAfter, forged };
      });
      expect(Object.values(out.r).map((x) => x.code), mode).toEqual(["OK", "OK", "OK", "OK"]);
      expect(out.after, mode).toEqual(out.before);
      expect(out.liveAfter, mode).toMatchObject({ status: "CONFIRMED", cancelledAt: null, cancelSource: null, noShowByUserId: null });
      expect(out.forged.noShowAt!.getUTCFullYear(), mode).toBeGreaterThanOrEqual(2026);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG4] Código viejo, WHEN y los dos triggers de Booking
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG4] UPDATE viejo sin fuente → UNKNOWN; otra columna no dispara; Booking_import_autoassign sigue andando", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const b = await insertBooking(tx);
        const guest = await insertBooking(tx, { patientId: null });
        // Paciente «importado» sin a cargo que pide auto-asignación (M30): el primer turno lo asigna.
        const imported = await addPatientRaw(tx);
        await as(tx, mode);
        const old = await setBooking(tx, b, `status = 'CANCELLED', "updatedAt" = ${NOW}`);
        const afterOld = await trail(tx, b);
        const notes = await setBooking(tx, b, `notes = 'nota'`);
        const afterNotes = await trail(tx, b);
        const assign = await setBooking(tx, guest, `"patientId" = $2`, imported);
        const [p] = await tx.$queryRawUnsafe<{ a: string | null }[]>(`SELECT "assignedPractitionerId" AS a FROM "Patient" WHERE id = $1`, imported);
        return { old, afterOld, notes, afterNotes, assign, assigned: p.a };
      });
      expect([out.old.code, out.notes.code, out.assign.code], mode).toEqual(["OK", "OK", "OK"]);
      expect(out.afterOld, mode).toMatchObject({ status: "CANCELLED", cancelSource: "UNKNOWN", cancelledByUserId: null });
      expect(out.afterOld.cancelledAt, mode).toBeInstanceOf(Date);
      expect(out.afterNotes, mode).toEqual(out.afterOld);
      expect(out.assigned, mode).toBe(A.practitionerId);
    }
  });
  /** Paciente con la marca de auto-asignación de M30 (importado, sin a cargo). */
  async function addPatientRaw(x: Exec): Promise<string> {
    const batch = `ausm-batch-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientImportBatch" (id, "tenantId", status, source, "fileKind", "fileSha256", "rowCount", "createdById",
         "updatedAt", "purgeAfter")
       VALUES ($1, $2, 'COMMITTED', 'generic', 'csv', $3, 1, 'test-user', ${NOW}, ${NOW} + interval '7 days')`,
      batch,
      A.tenantId,
      "0".repeat(64)
    );
    const id = `ausm-pat-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "importBatchId", "autoAssignOnFirstBooking", "updatedAt")
       VALUES ($1, $2, 'P', 'Importado', $3, true, ${NOW})`,
      id,
      A.tenantId,
      batch
    );
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG5] AbsenceFeeRule
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG5] AbsenceFeeRule: CHECKs, una vigente, solo se cierra, nunca se borra, FK compuesta", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (o: RuleOpts) => (await attempt(tx, () => insertRule(tx, o))).code;
        const clinic = await insertRule(tx);
        const own = await insertRule(tx, { practitionerId: k2.practitionerId, kind: "PERCENT" });
        const r = {
          secondClinic: await c({}),
          secondOwn: await c({ practitionerId: k2.practitionerId }),
          otherPractitionerOk: await c({ practitionerId: A.practitionerId }),
          closedHistoryOk: await c({ from: "2025-01-01 00:00:00", to: "2025-06-01 00:00:00" }),
          offWithoutTriggersOk: await c({ practitionerId: A.practitionerId, active: false, onNoShow: false, onLate: false, to: "2026-02-01 00:00:00" }),
          activeWithoutTriggers: await c({ from: "2024-01-01 00:00:00", to: "2024-02-01 00:00:00", onNoShow: false, onLate: false }),
          fixedTooLow: await c({ fixed: 99, to: "2024-02-01 00:00:00" }),
          fixedWithPct: await c({ pct: 100, to: "2024-02-01 00:00:00" }),
          pctWithFixed: await c({ kind: "PERCENT", fixed: 1000, to: "2024-02-01 00:00:00" }),
          pctTooHigh: await c({ kind: "PERCENT", pct: 10001, to: "2024-02-01 00:00:00" }),
          badKind: (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "amountKind" = 'OTHER' WHERE id = $1`, clinic))).code,
          periodBackwards: await c({ from: "2024-02-01 00:00:00", to: "2024-01-01 00:00:00" }),
          otherTenantPractitioner: await c({ practitionerId: B.practitionerId }),
          change: (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "fixedCents" = 1000 WHERE id = $1`, clinic))).code,
          close: (await attempt(tx, () =>
            tx.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "effectiveTo" = ${NOW}, "closedByUserId" = 'staff-user' WHERE id = $1`, own)
          )).code,
          reopen: (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "effectiveTo" = NULL WHERE id = $1`, own))).code,
          touchClosed: (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "closedByUserId" = 'x' WHERE id = $1`, own))).code,
          newOwnAfterClose: await c({ practitionerId: k2.practitionerId }),
          del: await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "AbsenceFeeRule" WHERE id = $1`, clinic)),
          // CASCADE: sin él, la FK de BookingFee frena el TRUNCATE antes que el trigger (0A000).
          truncate: await attempt(tx, () => tx.$executeRawUnsafe(`TRUNCATE "AbsenceFeeRule" CASCADE`)),
        };
        return r;
      });
      expect({ ...out, del: out.del.code, truncate: out.truncate.code }, mode).toEqual({
        secondClinic: "23505",
        secondOwn: "23505",
        otherPractitionerOk: "OK",
        closedHistoryOk: "OK",
        offWithoutTriggersOk: "OK",
        activeWithoutTriggers: "23514",
        fixedTooLow: "23514",
        fixedWithPct: "23514",
        pctWithFixed: "23514",
        pctTooHigh: "23514",
        badKind: "23514", // el guard (23514) o el CHECK: los dos rechazan
        periodBackwards: "23514",
        otherTenantPractitioner: "23503",
        change: "23514",
        close: "OK",
        reopen: "23514",
        touchClosed: "23514",
        newOwnAfterClose: "OK",
        del: "P0001",
        truncate: mode === "owner" ? "P0001" : "42501",
      });
      expect(out.del.message, mode).toMatch(RULE_NEVER_DELETED);
      if (mode === "owner") expect(out.truncate.message).toMatch(/no se borra nunca/);
    }
    const msg = await inTx(db, async (tx) => {
      const id = await insertRule(tx);
      return (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "onNoShow" = false WHERE id = $1`, id))).message;
    });
    expect(msg).toMatch(RULE_ONLY_CLOSE);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG6] BookingFee al INSERT
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG6] BookingFee INSERT: turno, plan, profesional, paciente y regla validados; forma; un vivo por turno", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const { bookingId: ns, ruleId } = await closedWithRule(tx, "NO_SHOW");
        const cx = await insertBooking(tx);
        await tx.$executeRawUnsafe(`UPDATE "Booking" SET status = 'CANCELLED' WHERE id = $1`, cx);
        const live = await insertBooking(tx);
        const nsK2 = await insertBooking(tx, { practitionerId: k2.practitionerId });
        await tx.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, nsK2);
        const k2Rule = await insertRule(tx, { practitionerId: k2.practitionerId });
        const fresh = async () => {
          const b = await insertBooking(tx);
          await tx.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, b);
          return b;
        };
        const b1 = await fresh();
        const b2 = await fresh();
        const b3 = await fresh();
        const b4 = await fresh();
        await as(tx, mode);
        const c = async (o: FeeOpts) => {
          const r = await attempt(tx, () => insertFee(tx, o));
          return r.code === "P0001" ? `P0001 ${[FEE_BOOKING, FEE_RULE, FEE_BORN, FEE_PLAN].findIndex((re) => re.test(r.message))}` : r.code;
        };
        return {
          ok: await c({ bookingId: ns, ruleId }),
          secondLive: await c({ bookingId: ns, ruleId }),
          lateOnCancelled: await c({ bookingId: cx, ruleId, kind: "LATE_CANCEL", origin: "PATIENT_PORTAL" }),
          noShowOnCancelled: await c({ bookingId: b1, ruleId, kind: "LATE_CANCEL" }),
          liveBooking: await c({ bookingId: live, ruleId }),
          planBooking: await c({ bookingId: planBookingId, ruleId, patientId: pA2 }),
          otherPractitioner: await c({ bookingId: nsK2, ruleId, practitionerId: A.practitionerId }),
          otherPatient: await c({ bookingId: b2, ruleId, patientId: pA2 }),
          k2RuleOnA: await c({ bookingId: b2, ruleId: k2Rule }),
          k2RuleOnK2: await c({ bookingId: nsK2, ruleId: k2Rule, practitionerId: k2.practitionerId }),
          bornWaived: await c({ bookingId: b3, ruleId, status: "WAIVED" }),
          bornPaidManual: await c({ bookingId: b3, ruleId, status: "PAID", paidVia: "MANUAL", method: "CASH", collectedBy: "u" }),
          bornPaidDepositShort: await c({ bookingId: b3, ruleId, status: "PAID", paidVia: "DEPOSIT", deposit: 1000 }),
          bornPaidDepositOk: await c({ bookingId: b3, ruleId, status: "PAID", paidVia: "DEPOSIT", amount: 300_000, deposit: 300_000 }),
          pendingFullyCovered: await c({ bookingId: b4, ruleId, deposit: 500_000 }),
          amountTooLow: await c({ bookingId: b4, ruleId, amount: 99 }),
          depositOverAmount: await c({ bookingId: b4, ruleId, amount: 1000, deposit: 2000 }),
          badKind: await c({ bookingId: b4, ruleId, kind: "OTHER" as "NO_SHOW" }),
          badOrigin: await c({ bookingId: b4, ruleId, origin: "WEBHOOK" }),
          shortKey: await c({ bookingId: b4, ruleId, idem: "short" }),
        };
      });
      expect(out, mode).toEqual({
        ok: "OK",
        secondLive: "23505",
        lateOnCancelled: "OK",
        noShowOnCancelled: "P0001 0",
        liveBooking: "P0001 0",
        // [AUS-MIG6] con M38: sigue rechazado (el plan no tiene foto y el cargo trae la regla por turno), ahora por la rama
        // del plan («usa la regla del plan»).
        planBooking: "P0001 3",
        otherPractitioner: "P0001 0",
        otherPatient: "P0001 0",
        k2RuleOnA: "P0001 1",
        k2RuleOnK2: "OK",
        bornWaived: "P0001 2",
        bornPaidManual: "P0001 2",
        bornPaidDepositShort: "23514",
        bornPaidDepositOk: "OK",
        pendingFullyCovered: "23514",
        amountTooLow: "23514",
        depositOverAmount: "23514",
        badKind: "23514",
        badOrigin: "23514",
        shortKey: "23514",
      });
    }
    // Un perdonado no cuenta como vivo: «Generar cargo» puede volver a crearlo.
    const regen = await inTx(db, async (tx) => {
      const { bookingId, ruleId } = await closedWithRule(tx);
      const f = await insertFee(tx, { bookingId, ruleId });
      await setFee(tx, f, waive("manual"));
      return (await attempt(tx, () => insertFee(tx, { bookingId, ruleId, origin: "STAFF_LATER" }))).code;
    });
    expect(regen).toBe("OK");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG7] BookingFee: transiciones e inmutables
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG7] BookingFee: transiciones válidas e inválidas, inmutables, rastro del cobro, nunca se borra", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const mk = async (o: Partial<FeeOpts> = {}) => {
          const { bookingId, ruleId } = await closedWithRule(tx);
          return insertFee(tx, { bookingId, ruleId, ...o });
        };
        const f1 = await mk();
        const f2 = await mk();
        const f3 = await mk({ status: "PAID", paidVia: "DEPOSIT", amount: 200_000, deposit: 200_000 });
        const f4 = await mk();
        const f5 = await mk();
        const f6 = await mk({ deposit: 100_000 });
        await as(tx, mode);
        const code = async (id: string, set: string, re?: RegExp) => {
          const r = await setFee(tx, id, set);
          return re && r.code === "P0001" ? (re.test(r.message) ? "P0001 ✓" : `P0001 ✗ ${r.message}`) : r.code;
        };
        return {
          collect: await code(f1, PAY_MANUAL),
          collectedToWaived: await code(f1, waive("manual"), FEE_TRANSITION),
          uncollect: await code(f1, UNPAY),
          recollect: await code(f1, PAY_MANUAL),
          changeMethodOnly: await code(f1, `"paymentMethod" = 'CARD'`, FEE_ONLY_WITH_STATUS),
          amount: await code(f2, `"amountCents" = 1000`, FEE_IMMUTABLE),
          deposit: await code(f2, `"depositAppliedCents" = 10`, FEE_IMMUTABLE),
          rule: await code(f2, `"origin" = 'STAFF_LATER'`, FEE_IMMUTABLE),
          waivePending: await code(f2, waive("manual")),
          waivedBack: await code(f2, UNPAY.replace("status = 'PENDING'", "status = 'PENDING', \"waivedAt\" = NULL, \"waivedByUserId\" = NULL, \"waiveReason\" = NULL"), FEE_TRANSITION),
          waiveDepositReactivated: await code(f3, waive("reactivated")),
          waiveRefundedPending: await code(f4, waive("refunded"), FEE_TRANSITION),
          payOnline: await code(f4, `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'ONLINE', "paidChargeId" = 'oc-x'`),
          refundOnline: await code(f4, waive("refunded")),
          payDeposit: await code(f5, `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'DEPOSIT'`, FEE_TRANSITION),
          payOnlineNoCharge: await code(f5, `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'ONLINE'`),
          waiveWipesTrail: await code(f6, `status = 'PAID', "paidAt" = ${NOW}, "paidVia" = 'ONLINE', "paidChargeId" = 'oc-y'`),
          wipe: await code(f6, `${waive("refunded")}, "paidChargeId" = NULL`, FEE_KEEP_TRAIL),
          del: await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "BookingFee" WHERE id = $1`, f2)),
          truncate: await attempt(tx, () => tx.$executeRawUnsafe(`TRUNCATE "BookingFee" CASCADE`)),
        };
      });
      expect({ ...out, del: out.del.code, truncate: out.truncate.code }, mode).toEqual({
        collect: "OK",
        collectedToWaived: "P0001 ✓", // cobrado a mano: primero «Anular cobro»
        uncollect: "OK",
        recollect: "OK",
        changeMethodOnly: "P0001 ✓",
        amount: "P0001 ✓",
        deposit: "P0001 ✓",
        rule: "P0001 ✓",
        waivePending: "OK",
        waivedBack: "P0001 ✓",
        waiveDepositReactivated: "OK",
        waiveRefundedPending: "P0001 ✓",
        payOnline: "OK",
        refundOnline: "OK",
        payDeposit: "P0001 ✓", // DEPOSIT solo al nacer
        payOnlineNoCharge: "23514", // ONLINE exige el cobro que lo pagó
        waiveWipesTrail: "OK",
        wipe: "P0001 ✓",
        del: "P0001",
        truncate: mode === "owner" ? "P0001" : "42501",
      });
      expect(out.del.message, mode).toMatch(FEE_NEVER_DELETED);
      if (mode === "owner") expect(out.truncate.message).toMatch(/no se borra nunca/);
    }
  });

  // W0-REV-1: los CHECK permiten el rastro del cobro en WAIVED (lo exige el reintegro); el guard impide inventarlo al perdonar.
  it("[AUS-MIG7] perdonar un PENDING no inventa un rastro de cobro (MANUAL ni ONLINE) → P0001; perdonar limpio sí", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const mk = async () => {
          const { bookingId, ruleId } = await closedWithRule(tx);
          return insertFee(tx, { bookingId, ruleId });
        };
        const f1 = await mk();
        const f2 = await mk();
        const f3 = await mk();
        await as(tx, mode);
        const code = async (id: string, set: string, re?: RegExp) => {
          const r = await setFee(tx, id, set);
          return re && r.code === "P0001" ? (re.test(r.message) ? "P0001 ✓" : `P0001 ✗ ${r.message}`) : r.code;
        };
        return {
          waiveInventsManual: await code(
            f1,
            `${waive("manual")}, "paidAt" = ${NOW}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = 'x'`,
            FEE_WAIVE_NO_PAYMENT
          ),
          waiveInventsOnline: await code(
            f2,
            `${waive("manual")}, "paidAt" = ${NOW}, "paidVia" = 'ONLINE', "paidChargeId" = 'oc-forged'`,
            FEE_WAIVE_NO_PAYMENT
          ),
          waiveClean: await code(f3, waive("manual")),
        };
      });
      expect(out, mode).toEqual({ waiveInventsManual: "P0001 ✓", waiveInventsOnline: "P0001 ✓", waiveClean: "OK" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG8] OnlineCharge.feeId
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG8] OnlineCharge.feeId: forma, guard al INSERT, inmutable y un link vivo por cargo", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const { bookingId, ruleId } = await closedWithRule(tx);
        const fee = await insertFee(tx, { bookingId, ruleId, amount: 300_000, deposit: 100_000 });
        const k2b = await closedWithRule(tx, "NO_SHOW", { practitionerId: k2.practitionerId });
        const k2Fee = await insertFee(tx, { bookingId: k2b.bookingId, ruleId, practitionerId: k2.practitionerId });
        const waivedB = await closedWithRule(tx);
        const waivedFee = await insertFee(tx, { bookingId: waivedB.bookingId, ruleId });
        await setFee(tx, waivedFee, waive("manual"));
        // Un cargo pagado por su link: el link nunca se imputa a un turno (CHECK de forma).
        const paidB = await closedWithRule(tx);
        const paidFee = await insertFee(tx, { bookingId: paidB.bookingId, ruleId });
        const paidLink = await insertCharge(tx, { feeId: paidFee });
        await payCharge(tx, paidLink);
        const liveBooking = await insertBooking(tx);
        await as(tx, mode);
        const c = async (o: ChargeOpts, re?: RegExp) => {
          const r = await attempt(tx, () => insertCharge(tx, o));
          return re && r.code === "P0001" ? (re.test(r.message) ? "P0001 ✓" : `P0001 ✗ ${r.message}`) : r.code;
        };
        const ok = await insertCharge(tx, { feeId: fee, amount: 200_000 });
        return {
          secondLive: await c({ feeId: fee, amount: 200_000 }),
          withBooking: await c({ feeId: fee, bookingId: liveBooking, kind: "DEPOSIT" }),
          withPlan: await c({ feeId: fee, programId: planA }),
          imputeLink: (await impute(tx, paidLink, liveBooking)).code,
          overOwed: await c({ feeId: fee, amount: 200_001 }, OC_FEE),
          otherPractitioner: await c({ feeId: k2Fee }, OC_FEE),
          otherPatient: await c({ feeId: fee, patientId: pA2 }),
          waived: await c({ feeId: waivedFee }, OC_FEE),
          changeFee: (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "OnlineCharge" SET "feeId" = $2 WHERE id = $1`, ok, k2Fee))).message,
          dropFee: (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "OnlineCharge" SET "feeId" = NULL WHERE id = $1`, ok))).message,
          cancelThenNew: await (async () => {
            await tx.$executeRawUnsafe(
              `UPDATE "OnlineCharge" SET status = 'CANCELLED', "cancelledAt" = ${NOW}, "cancelledByUserId" = 'u', "cancelReason" = 'manual' WHERE id = $1`,
              ok
            );
            return c({ feeId: fee, amount: 200_000 });
          })(),
        };
      });
      expect({ ...out, changeFee: OC_IMMUTABLE.test(out.changeFee), dropFee: OC_IMMUTABLE.test(out.dropFee) }, mode).toEqual({
        secondLive: "23505",
        withBooking: "23514",
        withPlan: "23514",
        imputeLink: "23514",
        overOwed: "P0001 ✓",
        otherPractitioner: "P0001 ✓",
        otherPatient: "P0001", // el guard llega antes que la FK compuesta
        waived: "P0001 ✓",
        changeFee: true,
        dropFee: true,
        cancelThenNew: "OK",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG9] fee-applied + cuerpo literal de M28
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG9] fee-applied: lo retenido por un cargo vivo no se imputa; perdonado o sin seña sí", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const run = async (o: { deposit: number; waived?: boolean; noFee?: boolean }) => {
          const src = await insertBooking(tx);
          const dst = await insertBooking(tx);
          const charge = await insertCharge(tx, { bookingId: src, kind: "DEPOSIT", amount: 100_000 });
          await payCharge(tx, charge);
          await tx.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW', "noShowByUserId" = 'u' WHERE id = $1`, src);
          if (!o.noFee) {
            const rule = await clinicRule(tx);
            const fee = await insertFee(tx, { bookingId: src, ruleId: rule, amount: 300_000, deposit: o.deposit });
            if (o.waived) await setFee(tx, fee, waive("manual"));
          }
          await as(tx, mode);
          const r = await impute(tx, charge, dst);
          if (mode !== "owner") await tx.$executeRawUnsafe(`RESET ROLE`);
          return r.code === "P0001" ? (OC_FEE_APPLIED.test(r.message) ? "fee-applied" : r.message) : r.code;
        };
        return {
          held: await run({ deposit: 100_000 }),
          waived: await run({ deposit: 100_000, waived: true }),
          noDeposit: await run({ deposit: 0 }),
          noFee: await run({ deposit: 0, noFee: true }),
        };
      });
      expect(out, mode).toEqual({ held: "fee-applied", waived: "OK", noDeposit: "OK", noFee: "OK" });
    }
  });

  it("[AUS-MIG9] online_charge_guard = el cuerpo de M28 LITERAL + feeId (identidad, INSERT y fee-applied); md5 del Docker", async () => {
    const fn = (sql: string) => {
      const m = /CREATE OR REPLACE FUNCTION online_charge_guard\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(sql);
      if (!m) throw new Error("sin online_charge_guard en el archivo");
      return m[1];
    };
    const m28 = fn(readFileSync(M28_MIGRATION, "utf8"));
    const m33 = fn(readFileSync(MIGRATION, "utf8"));
    // Sacando lo que suma M33, queda EXACTAMENTE el de M28 (y su md5 = el que exigía `pre.M33.md5` antes del push).
    const stripped = m33
      .replace(/    -- M33 \(C-AUS8\)[\s\S]*?\n    END IF;\n(?=    RETURN NEW;\n  END IF;\n\n  -- TG_OP = 'UPDATE')/, "")
      .replace(" M33: \"feeId\" igual.", "")
      .replace(/, NEW\."programId", NEW\."feeId"\)/, ', NEW."programId")')
      .replace(/, OLD\."programId", OLD\."feeId"\) THEN/, ', OLD."programId") THEN')
      .replace(/      -- M33 \(C-AUS2, «fee-applied»\)[\s\S]*?fee-applied\)[^\n]*\n      END IF;\n/, "");
    expect(stripped).toBe(m28);
    const { createHash } = await import("node:crypto");
    expect(createHash("md5").update(m28).digest("hex")).toBe(M28_ONLINE_CHARGE_GUARD_MD5);
    const [live] = await db.$queryRaw<{ md5: string; src: string }[]>`
      SELECT md5(prosrc) AS md5, prosrc AS src FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'online_charge_guard'`;
    expect(live.src).toBe(m33);
    expect(live.md5).toBe(EXPECTED_MD5.online_charge_guard);
    expect(live.md5).not.toBe(M28_ONLINE_CHARGE_GUARD_MD5);
    // Sin FOR SHARE/UPDATE en el guard (con RLS exigiría policy de UPDATE: cabecera de M18).
    expect(live.src.replace(/--[^\n]*/g, "")).not.toMatch(/FOR (SHARE|UPDATE)/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG10] Backfill 4B desde el audit de 3A
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG10] backfill 4B (SQL REAL de M33 en ROLLBACK): una fila por rama y total = el del precheck", async () => {
    expect(B0).toHaveLength(1);
    expect(B1).toHaveLength(1);
    const out = await inTx(db, async (tx) => {
      // Borra los marcados (de otros tests no hay comiteados) para re-ejecutar el UPDATE como el día del deploy.
      await tx.$executeRawUnsafe(
        `UPDATE "Booking" SET "copagoInsurerAt" = NULL, "copagoInsurerById" = NULL, "copagoInsurerCents" = NULL WHERE "copagoInsurerAt" IS NOT NULL`
      );
      const audit = async (bookingId: string, action: string, at: string, payload: unknown, tenantId = A.tenantId) =>
        tx.$executeRawUnsafe(
          `INSERT INTO "AuditEvent" (id, "tenantId", "actorId", action, entity, "entityId", payload, "createdAt")
           VALUES ($1, $2, 'u-cobra', $3, 'Booking', $4, $5::jsonb, $6::timestamp)`,
          `ausm-ae-${uniqueSuffix()}`,
          tenantId,
          action,
          bookingId,
          JSON.stringify(payload),
          at
        );
      const D = "booking.copago.insurer_defer";
      const U = "booking.copago.insurer_undefer";
      const pay = (from: unknown) => ({ idempotencyKey: randomUUID(), overrideCents: 0, fromCents: from, resolvedCents: 0, toCents: 0 });
      const mk = (o: BookingOpts = {}) => insertBooking(tx, { copagoCents: 0, ...o });
      const b = {
        deferred: await mk(),
        undone: await mk(),
        redone: await mk(),
        copagoBack: await mk({ copagoCents: 150_000 }),
        insurerPaid: await mk({ insurerPaidAt: new Date("2026-11-01T12:00:00Z") }),
        textCents: await mk(),
        hugeCents: await mk(),
        guest: await mk({ patientId: null }),
        otherTenantAudit: await mk(),
        single: await mk(),
      };
      await audit(b.deferred, D, "2026-11-10 10:00:00", pay(150_000));
      await audit(b.undone, D, "2026-11-10 10:00:00", pay(150_000));
      await audit(b.undone, U, "2026-11-10 11:00:00", pay(0));
      await audit(b.redone, D, "2026-11-10 10:00:00", pay(100_000));
      await audit(b.redone, U, "2026-11-10 11:00:00", pay(0));
      await audit(b.redone, D, "2026-11-10 12:00:00", pay(120_000));
      await audit(b.copagoBack, D, "2026-11-10 10:00:00", pay(150_000));
      await audit(b.insurerPaid, D, "2026-11-10 10:00:00", pay(150_000));
      await audit(b.textCents, D, "2026-11-10 10:00:00", pay("150000"));
      await audit(b.hugeCents, D, "2026-11-10 10:00:00", pay(1_000_000_000));
      await tx.$executeRawUnsafe(`UPDATE "Booking" SET "patientId" = NULL WHERE id = $1`, b.guest);
      await audit(b.guest, D, "2026-11-10 10:00:00", pay(150_000));
      await audit(b.otherTenantAudit, D, "2026-11-10 10:00:00", pay(150_000), B.tenantId);
      await audit(b.single, D, "2026-11-09 09:30:00", pay(90_000));
      const expected = await m33F2DeferredExpected(tx);
      const updBefore = await tx.$queryRawUnsafe<{ id: string; u: Date }[]>(`SELECT id, "updatedAt" AS u FROM "Booking" WHERE id = ANY($1::text[])`, Object.values(b));
      await tx.$executeRawUnsafe(B0![0]);
      const updated = await tx.$executeRawUnsafe(B1![0]);
      const rows = await tx.$queryRawUnsafe<{ id: string; at: Date | null; by: string | null; cents: number | null; u: Date }[]>(
        `SELECT id, "copagoInsurerAt" AS at, "copagoInsurerById" AS by, "copagoInsurerCents" AS cents, "updatedAt" AS u
           FROM "Booking" WHERE id = ANY($1::text[])`,
        Object.values(b)
      );
      const [{ n }] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "Booking" WHERE "copagoInsurerAt" IS NOT NULL`);
      const check = await m33F2BackfillCheck(tx, { f2Deferred: expected, cutoff: new Date("2099-01-01T00:00:00Z") });
      return { b, expected, updated, rows, n, updBefore, check };
    });
    const by = Object.fromEntries(out.rows.map((r) => [r.id, r]));
    const marked = (k: keyof typeof out.b) => by[out.b[k]].cents;
    expect({
      deferred: marked("deferred"),
      undone: marked("undone"),
      redone: marked("redone"),
      copagoBack: marked("copagoBack"),
      insurerPaid: marked("insurerPaid"),
      textCents: marked("textCents"),
      hugeCents: marked("hugeCents"),
      guest: marked("guest"),
      otherTenantAudit: marked("otherTenantAudit"),
      single: marked("single"),
    }).toEqual({
      deferred: 150_000,
      undone: null,
      redone: 120_000,
      copagoBack: null,
      insurerPaid: null,
      textCents: null,
      hugeCents: null,
      guest: null,
      otherTenantAudit: null,
      single: 90_000,
    });
    expect(by[out.b.deferred]).toMatchObject({ at: new Date("2026-11-10T10:00:00Z"), by: "u-cobra" });
    expect(by[out.b.redone].at).toEqual(new Date("2026-11-10T12:00:00Z"));
    // El total que escribe el UPDATE = el que anuncia el precheck (en el Docker: los de este test).
    expect(out.updated).toBe(out.expected);
    expect(out.n).toBe(out.expected);
    expect(out.expected).toBeGreaterThanOrEqual(3);
    // Sin mover "updatedAt" (no es una edición del staff: no debe dar «stale»).
    const before = Object.fromEntries(out.updBefore.map((r) => [r.id, r.u.getTime()]));
    for (const r of out.rows) expect(r.u.getTime(), r.id).toBe(before[r.id]);
    expect(out.check.status, out.check.detail).toBe("PASS");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG11] RLS + PractitionerBookingPolicy
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG11] RLS de las 3 tablas (app: solo su consultorio, sin GUC nada; service todo) y CHECKs de la política", async () => {
    const out = await inTx(db, async (tx) => {
      const { bookingId, ruleId } = await closedWithRule(tx);
      const fee = await insertFee(tx, { bookingId, ruleId });
      const bRule = await insertRule(tx, { tenantId: B.tenantId });
      await tx.$executeRawUnsafe(
        `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "cancelMinMinutes", "updatedAt") VALUES ($1, $2, 1440, ${NOW})`,
        B.practitionerId,
        B.tenantId
      );
      const count = async () =>
        (
          await tx.$queryRawUnsafe<{ f: number; r: number; p: number }[]>(
            `SELECT (SELECT count(*)::int FROM "BookingFee" WHERE id = $1) AS f,
                    (SELECT count(*)::int FROM "AbsenceFeeRule" WHERE id IN ($2, $3)) AS r,
                    (SELECT count(*)::int FROM "PractitionerBookingPolicy" WHERE "practitionerId" = $4) AS p`,
            fee,
            ruleId,
            bRule,
            B.practitionerId
          )
        )[0];
      await tx.$executeRawUnsafe(`SAVEPOINT s_b`);
      await asApp(tx, B.tenantId);
      const asB = await count();
      const bWaive = await tx.$executeRawUnsafe(`UPDATE "BookingFee" SET ${waive("manual")}, "updatedAt" = ${NOW} WHERE id = $1`, fee);
      const bDelete = await tx.$executeRawUnsafe(`DELETE FROM "BookingFee" WHERE id = $1`, fee); // 0 filas: ni llega al guard
      const bInsertA = await attempt(tx, () => insertRule(tx, { from: "2020-01-01 00:00:00", to: "2020-02-01 00:00:00" })); // tenantId = A
      const bPolicyA = await attempt(tx, () =>
        tx.$executeRawUnsafe(
          `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "updatedAt") VALUES ($1, $2, ${NOW})`,
          A.practitionerId,
          A.tenantId
        )
      );
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT s_b`);
      await tx.$executeRawUnsafe(`SAVEPOINT s_none`);
      await asApp(tx, null);
      const none = await count();
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT s_none`);
      await tx.$executeRawUnsafe(`SAVEPOINT s_a`);
      await asApp(tx, A.tenantId);
      const asA = await count();
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT s_a`);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
      const svc = await count();
      return { asB, bWaive, bDelete, bInsertA: bInsertA.code, bPolicyA: bPolicyA.code, none, asA, svc };
    });
    expect(out).toEqual({
      asB: { f: 0, r: 1, p: 1 },
      bWaive: 0, // no ve el cargo de A
      bDelete: 0,
      bInsertA: "42501", // WITH CHECK de la policy
      bPolicyA: "42501",
      none: { f: 0, r: 0, p: 0 },
      asA: { f: 1, r: 1, p: 0 },
      svc: { f: 1, r: 2, p: 1 },
    });

    for (const mode of MODES) {
      const pol = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (pid: string, cols: string, vals: string, tenantId = A.tenantId) =>
          (
            await attempt(tx, () =>
              tx.$executeRawUnsafe(
                `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "updatedAt"${cols ? `, ${cols}` : ""})
                 VALUES ($1, $2, ${NOW}${vals ? `, ${vals}` : ""})`,
                pid,
                tenantId
              )
            )
          ).code;
        return {
          inheritAll: await c(A.practitionerId, "", ""),
          second: await c(A.practitionerId, "", ""),
          windowsOk: await c(k2.practitionerId, `"cancelMinMinutes", "rescheduleMinMinutes", "depositMode", "depositKind", "depositFixedCents"`, `0, 20160, 'REQUIRED', 'FIXED', 100`),
          windowTooBig: await c(B.practitionerId, `"cancelMinMinutes"`, `20161`, B.tenantId),
          otherTenantPractitioner: await c(B.practitionerId, "", "", A.tenantId),
        };
      });
      expect(pol, mode).toEqual({
        inheritAll: "OK",
        second: "23505",
        windowsOk: "OK",
        windowTooBig: mode === "kinesoft_app" ? "42501" : "23514",
        otherTenantPractitioner: "23503",
      });
      const dep = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (vals: string) =>
          (
            await attempt(tx, () =>
              tx.$executeRawUnsafe(
                `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "updatedAt", "depositMode", "depositKind",
                   "depositFixedCents", "depositPercentBps") VALUES ($1, $2, ${NOW}, ${vals})`,
                A.practitionerId,
                A.tenantId
              )
            )
          ).code;
        return {
          modeOnly: await c(`'OFF', NULL, NULL, NULL`),
          copago: await c(`'OPTIONAL', 'COPAGO', NULL, NULL`),
          copagoWithFixed: await c(`'OPTIONAL', 'COPAGO', 1000, NULL`),
          fixedLow: await c(`'REQUIRED', 'FIXED', 99, NULL`),
          pctOk: await c(`'REQUIRED', 'PERCENT', NULL, 10000`),
          pctAndFixed: await c(`'REQUIRED', 'PERCENT', 1000, 5000`),
          kindWithoutMode: await c(`NULL, 'COPAGO', NULL, NULL`),
          badMode: await c(`'ALWAYS', 'COPAGO', NULL, NULL`),
        };
      });
      // Cada caso es una fila del MISMO profesional: los OK que siguen al primero chocan con el PK (23505).
      expect(dep, mode).toEqual({
        modeOnly: "23514",
        copago: "OK",
        copagoWithFixed: "23514",
        fixedLow: "23514",
        pctOk: "23505",
        pctAndFixed: "23514",
        kindWithoutMode: "23514",
        badMode: "23514",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG12] Objetos con su definición exacta
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG12] columnas, CHECKs, FKs, índices, funciones, triggers, RLS y GRANTs con su definición exacta", async () => {
    // CF6b M38 (PSM-MIG, P0-5): BookingFee gana `planRuleId` (y `ruleId` pasa a NULL), un CHECK, una FK y un parcial. La
    // expectativa es «lo de M33 + lo de M38 si está aplicada» (lista acumulada, como las de M36); el detalle de M38 lo fija
    // cf6-psm-mig.test.ts.
    const [m38Row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM _prisma_migrations
       WHERE migration_name = ${migrationName("M38")} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const m38 = m38Row.n > 0;
    expect(
      await columns(db, "Booking", [
        "cancelledAt",
        "cancelledByUserId",
        "cancelSource",
        "noShowAt",
        "noShowByUserId",
        "copagoInsurerAt",
        "copagoInsurerById",
        "copagoInsurerCents",
        "insurerPaidCents",
      ])
    ).toEqual({
      cancelledAt: "timestamp YES",
      cancelledByUserId: "text YES",
      cancelSource: "text YES",
      noShowAt: "timestamp YES",
      noShowByUserId: "text YES",
      copagoInsurerAt: "timestamp YES",
      copagoInsurerById: "text YES",
      copagoInsurerCents: "int4 YES",
      insurerPaidCents: "int4 YES",
    });
    expect(await columns(db, "OnlineCharge", ["feeId"])).toEqual({ feeId: "text YES" });
    expect(await columns(db, "PractitionerBookingPolicy")).toEqual({
      practitionerId: "text NO",
      tenantId: "text NO",
      cancelMinMinutes: "int4 YES",
      rescheduleMinMinutes: "int4 YES",
      depositMode: "text YES",
      depositKind: "text YES",
      depositFixedCents: "int4 YES",
      depositPercentBps: "int4 YES",
      updatedByUserId: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      updatedAt: "timestamp NO",
    });
    expect(await columns(db, "AbsenceFeeRule")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      practitionerId: "text YES",
      active: "bool NO",
      amountKind: "text NO",
      fixedCents: "int4 YES",
      percentBps: "int4 YES",
      onNoShow: "bool NO",
      onLateCancel: "bool NO",
      chargeViaMp: "bool NO",
      effectiveFrom: "timestamp NO",
      effectiveTo: "timestamp YES",
      createdByUserId: "text YES",
      closedByUserId: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
    });
    expect(await columns(db, "BookingFee")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      bookingId: "text NO",
      patientId: "text NO",
      practitionerId: "text NO",
      kind: "text NO",
      ...(m38 ? { ruleId: "text YES", planRuleId: "text YES" } : { ruleId: "text NO" }),
      amountCents: "int4 NO",
      depositAppliedCents: "int4 NO 0",
      status: "text NO 'PENDING'::text",
      origin: "text NO",
      idempotencyKey: "text NO",
      createdByUserId: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      paidAt: "timestamp YES",
      paidVia: "text YES",
      paymentMethod: "BookingPaymentMethod YES",
      collectedById: "text YES",
      paidChargeId: "text YES",
      waivedAt: "timestamp YES",
      waivedByUserId: "text YES",
      waiveReason: "text YES",
      updatedAt: "timestamp NO",
    });
    const prec = await db.$queryRaw<{ n: string; p: number }[]>`
      SELECT table_name || '.' || column_name AS n, datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type LIKE 'timestamp%'
         AND (table_name IN ('PractitionerBookingPolicy', 'AbsenceFeeRule', 'BookingFee')
              OR (table_name || '.' || column_name) IN ('Booking.cancelledAt', 'Booking.noShowAt', 'Booking.copagoInsurerAt'))`;
    expect(prec.every((x) => x.p === 3)).toBe(true);
    expect(prec).toHaveLength(2 + 3 + 4 + 3);
    // Las 10 columnas nuevas de Booking/OnlineCharge sin DEFAULT (ADD COLUMN solo catálogo, sin valor «missing»).
    const missing = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_attribute
       WHERE attrelid IN ('"Booking"'::regclass, '"OnlineCharge"'::regclass) AND (atthasmissing OR atthasdef)
         AND attname IN ('cancelledAt', 'cancelledByUserId', 'cancelSource', 'noShowAt', 'noShowByUserId', 'copagoInsurerAt',
                         'copagoInsurerById', 'copagoInsurerCents', 'insurerPaidCents', 'feeId')`;
    expect(missing[0].n).toBe(0);

    const tables = ["PractitionerBookingPolicy", "AbsenceFeeRule", "BookingFee"];
    const checks = {
      ...(await constraintDefs(db, tables, "c")),
      ...Object.fromEntries(
        (
          await db.$queryRaw<{ n: string; def: string }[]>`
            SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
             WHERE contype = 'c' AND conname IN ('Booking_close_trail_check', 'Booking_copago_insurer_check',
                                                 'Booking_insurer_paid_cents_check', 'OnlineCharge_fee_shape_check')`
        ).map((x) => [x.n, x.def])
      ),
    };
    expect(checks).toEqual({
      ...M33_CHECK_DEFS,
      ...(m38 ? { BookingFee_rule_source_check: M38_CHECK_DEFS.BookingFee_rule_source_check } : {}),
    });
    expect(Object.keys(M33_CHECK_DEFS)).toHaveLength(4 + 2 + 3 + 6);
    const fks = {
      ...(await constraintDefs(db, tables, "f")),
      ...Object.fromEntries(
        (
          await db.$queryRaw<{ n: string; def: string }[]>`
            SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
             WHERE contype = 'f' AND conname IN ('OnlineCharge_feeId_fkey', 'OnlineCharge_fee_tenant_patient_fkey')`
        ).map((x) => [x.n, x.def])
      ),
    };
    expect(fks).toEqual({
      ...M33_FK_DEFS,
      ...(m38 ? { BookingFee_planRule_tenant_fkey: M38_FK_DEFS.BookingFee_planRule_tenant_fkey } : {}),
    });
    expect(fks.BookingFee_booking_tenant_patient_fkey).toBe(
      `FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`
    );
    const unvalidated = await db.$queryRaw<{ n: string }[]>`
      SELECT conname AS n FROM pg_constraint WHERE NOT convalidated AND conname = ANY(${[...Object.keys(M33_CHECK_DEFS), ...Object.keys(M33_FK_DEFS)]})`;
    expect(unvalidated).toEqual([]);

    const idx = await db.$queryRaw<{ n: string; def: string; v: boolean }[]>`
      SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE i.indrelid IN ('"PractitionerBookingPolicy"'::regclass, '"AbsenceFeeRule"'::regclass, '"BookingFee"'::regclass)
          OR c.relname IN ('Booking_tenantId_cancelledAt_idx', 'Booking_tenantId_copagoInsurerAt_idx', 'OnlineCharge_feeId_idx',
                           'OnlineCharge_feeId_live_link_key')`;
    expect(idx.every((x) => x.v)).toBe(true);
    expect(Object.fromEntries(idx.map((x) => [x.n, x.def]))).toEqual({
      ...M33_INDEX_DEFS,
      ...(m38 ? { BookingFee_planRuleId_idx: M38_INDEX_DEFS.BookingFee_planRuleId_idx } : {}),
    });
    expect(Object.values(M33_INDEX_DEFS).filter((d) => d.includes(" WHERE "))).toHaveLength(9);

    const fns = await db.$queryRaw<{ n: string; secdef: boolean; cfg: string | null; md5: string }[]>`
      SELECT proname AS n, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg, md5(prosrc) AS md5 FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('booking_close_stamp', 'absence_fee_rule_guard', 'booking_fee_guard', 'online_charge_guard') ORDER BY 1`;
    expect(fns.map((f) => ({ n: f.n, secdef: f.secdef, cfg: f.cfg }))).toEqual(
      ["absence_fee_rule_guard", "booking_close_stamp", "booking_fee_guard", "online_charge_guard"].map((n) => ({
        n,
        secdef: false,
        cfg: "search_path=pg_catalog, public",
      }))
    );
    expect(Object.fromEntries(fns.map((f) => [f.n, f.md5]))).toEqual({
      absence_fee_rule_guard: EXPECTED_MD5.absence_fee_rule_guard,
      booking_close_stamp: EXPECTED_MD5.booking_close_stamp,
      booking_fee_guard: EXPECTED_MD5.booking_fee_guard,
      online_charge_guard: EXPECTED_MD5.online_charge_guard,
    });

    const trg = await db.$queryRaw<{ n: string; def: string; en: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def, tgenabled::text AS en FROM pg_trigger
       WHERE NOT tgisinternal AND tgrelid IN ('"AbsenceFeeRule"'::regclass, '"BookingFee"'::regclass)
          OR (NOT tgisinternal AND tgrelid = '"Booking"'::regclass AND tgname = 'Booking_close_stamp') ORDER BY 1`;
    expect(Object.fromEntries(trg.map((t) => [t.n, `${t.en} ${t.def}`]))).toEqual(
      Object.fromEntries(Object.entries(M33_TRIGGER_DEFS).map(([n, def]) => [n, `O ${def}`]))
    );
    expect(M33_TRIGGER_DEFS.Booking_close_stamp).toMatch(/ BEFORE UPDATE OF status, "cancelledAt", .* WHEN \(/);
    // Booking tiene EXACTAMENTE los dos triggers de M30 + M33 (§G-2; ZA los revisa juntos) más el tercero de M33b y el cuarto de M36 (CZ, el
    // §H-1 de este diseño: rechaza turnos para un «Import deshecho»; lo fija cz-mig.test.ts). Los de OnlineCharge siguen 3.
    const bookingTriggers = await db.$queryRaw<{ n: string }[]>`
      SELECT tgname AS n FROM pg_trigger WHERE tgrelid = '"Booking"'::regclass AND NOT tgisinternal ORDER BY 1`;
    expect(bookingTriggers.map((t) => t.n)).toEqual([
      "Booking_close_stamp",
      "Booking_import_autoassign",
      "Booking_reject_import_undone",
      // CF6a M36 (C-GD5): reabrir un turno cerrado de un «Import deshecho» (lo fija cf6-gd-mig.test.ts).
      "Booking_reject_import_undone_reopen",
    ]);
    const ocTriggers = await db.$queryRaw<{ n: string }[]>`
      SELECT tgname AS n FROM pg_trigger WHERE tgrelid = '"OnlineCharge"'::regclass AND NOT tgisinternal ORDER BY 1`;
    expect(ocTriggers.map((t) => t.n)).toEqual(["OnlineCharge_guard", "OnlineCharge_no_truncate", "OnlineCharge_sync_booking"]);

    const rls = await rlsState(db, tables);
    expect(rls.rel).toEqual(
      ["AbsenceFeeRule", "BookingFee", "PractitionerBookingPolicy"].map((relname) => ({ relname, rls: true, force: true }))
    );
    expect(rls.pol).toEqual(
      ["AbsenceFeeRule", "BookingFee", "PractitionerBookingPolicy"].map((t) => ({
        tablename: t,
        policyname: `${t}_tenant_isolation`,
        cmd: "ALL",
        qual: TENANT_QUAL,
        with_check: TENANT_QUAL,
      }))
    );
    expect(rls.grants).toEqual([]);
    // Sin GRANT en el SQL: los 4 privilegios llegan por DEFAULT PRIVILEGES. La barrera contra el DELETE es el trigger.
    const priv = await db.$queryRaw<{ r: string; t: string; ok: boolean }[]>`
      SELECT r.rolname AS r, t AS t, has_table_privilege(r.oid, format('%I', t), 'SELECT,INSERT,UPDATE,DELETE') AS ok
        FROM pg_roles r CROSS JOIN unnest(${tables}::text[]) AS t
       WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1, 2`;
    expect(priv.every((p) => p.ok)).toBe(true);
    expect(priv).toHaveLength(6);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG13] Precheck de prod
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG13] --post de M33 en PASS (f2Backfill en SKIP con el sello); el --pre exige M33 aplicada", async () => {
    const opts = { db, migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const post = await runProdPrecheck({ ...opts, mode: "post" });
    const m33 = post.rows.filter((r) => r.group === "M33" && r.id.startsWith("post.M33."));
    expect(m33.map((r) => r.id).sort()).toEqual([
      "post.M33.bookingTriggers",
      "post.M33.checks",
      "post.M33.closeTrail",
      "post.M33.columns",
      "post.M33.depositDrift",
      "post.M33.f2Backfill",
      "post.M33.fks",
      "post.M33.functions",
      "post.M33.indexes",
      "post.M33.objects",
      "post.M33.rls",
      "post.M33.triggers",
    ]);
    // `post.M33.f2Backfill` compara contra lo que existía al aplicar M33: con prod viva derivaría y daría FAIL falso, así que
    // desde CF6a Paso 0 es SKIP con el sello (C-P0-3). Su función sigue probada en ROLLBACK (el caso de abajo).
    for (const r of m33) {
      if (r.id === "post.M33.f2Backfill") expect(r, r.detail).toMatchObject({ status: "SKIP", detail: BACKFILL_SEAL });
      else expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    }
    expect(post.rows.find((r) => r.id === "post.md5.online_charge_guard")).toMatchObject({ status: "PASS", group: "M33" });

    // Desde CF6a Paso 0 M33 está en APPLIED: el --pre la exige aplicada con su checksum y sus objetos. El `--pre` forzado
    // (`pre.M33.absent` / `md5` / `bookingTriggers` / `targets` / `liveHolds` / `f2Deferred` / `closedRows`) se borró con
    // esos gates (C-P0-4).
    const pre = await runProdPrecheck({ ...opts, mode: "pre" });
    expect(pre.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const pre33 = pre.rows.filter((r) => r.group === "M33");
    expect(pre33.map((r) => r.id).sort()).toEqual(["pre.M33.present", "pre.state.M33"]);
    for (const r of pre33) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    // Los constraints, índices y el trigger de M33 (los que miraba el ramal de `pre.M33.absent`, podado): existen en el Docker.
    const objs = await db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
       UNION ALL SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[])
       UNION ALL SELECT tgname FROM pg_trigger WHERE tgname = 'Booking_close_stamp' ORDER BY 1`,
      ["Booking_close_trail_check", "Booking_copago_insurer_check", "Booking_insurer_paid_cents_check", "OnlineCharge_fee_shape_check", "OnlineCharge_feeId_fkey", "OnlineCharge_fee_tenant_patient_fkey"],
      ["Booking_tenantId_cancelledAt_idx", "Booking_tenantId_copagoInsurerAt_idx", "OnlineCharge_feeId_idx", "OnlineCharge_feeId_live_link_key"]
    );
    expect(objs).toHaveLength(11);
  });

  it("[AUS-MIG13] post.M33.f2Backfill y closeTrail pueden dar FAIL (marca sin audit, conteo distinto, rastro suelto)", async () => {
    const out = await inTx(db, async (tx) => {
      const b = await insertBooking(tx, { copagoCents: 0 });
      // Una marca de 4B que NO sale del audit de 3A (escrita a mano): el post la nombra.
      await tx.$executeRawUnsafe(
        `UPDATE "Booking" SET "copagoInsurerAt" = '2026-11-01 10:00:00', "copagoInsurerCents" = 1000 WHERE id = $1`,
        b
      );
      const orphan = await m33F2BackfillCheck(tx, { f2Deferred: null, cutoff: new Date("2099-01-01T00:00:00Z") });
      await tx.$executeRawUnsafe(`UPDATE "Booking" SET "copagoInsurerAt" = NULL, "copagoInsurerCents" = NULL WHERE id = $1`, b);
      const wrongCount = await m33F2BackfillCheck(tx, { f2Deferred: 999_999, cutoff: new Date("2099-01-01T00:00:00Z") });
      return { b, orphan, wrongCount };
    });
    expect(out.orphan.status).toBe("FAIL");
    expect(out.orphan.detail).toContain(out.b);
    expect(out.wrongCount.status).toBe("FAIL");
    expect(out.wrongCount.detail).toMatch(/≠ 999999 del --pre/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [AUS-MIG14] deleteTenantDeep
  // ═══════════════════════════════════════════════════════════════════
  it("[AUS-MIG14] tenant-factory limpia un consultorio con reglas, cargos (modo réplica), políticas y links de cargo", async () => {
    const D = await createEphemeralTenant(db);
    const pD = await addPatient(db, D);
    const acc = await insertAccount(db, D.tenantId);
    const bk = `ausm-bkD-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status,
         "idempotencyKey", "updatedAt") VALUES ($1, $2, $3, $4, $5, ${NOW} + interval '3 days', 45, 'CONFIRMED', $6, ${NOW})`,
      bk,
      D.tenantId,
      pD,
      D.practitionerId,
      D.serviceId,
      `ausm-${randomUUID()}`
    );
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, bk);
    const rule = await insertRule(db, { tenantId: D.tenantId });
    await insertRule(db, { tenantId: D.tenantId, practitionerId: D.practitionerId });
    const fee = await insertFee(db, { tenantId: D.tenantId, bookingId: bk, ruleId: rule, patientId: pD, practitionerId: D.practitionerId });
    await db.$executeRawUnsafe(
      `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "cancelMinMinutes", "updatedAt") VALUES ($1, $2, 60, ${NOW})`,
      D.practitionerId,
      D.tenantId
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "amountCents",
         currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "updatedAt", "feeId")
       VALUES ($1, $2, 'LINK', 'FREE', 'ACTIVE', $3, $4, $5, 100000, 'ARS', 'Cargo por ausencia', $6, 'u', ${NOW} + interval '7 days',
               $7, ${NOW}, $8)`,
      `ausm-ocD-${uniqueSuffix()}`,
      D.tenantId,
      acc,
      D.practitionerId,
      pD,
      randomBytes(16).toString("base64url"),
      `fee:${fee}:auto`,
      fee
    );
    await D.cleanup();
    const left = await db.$queryRaw<{ t: string; n: number }[]>`
      SELECT 'fee' AS t, count(*)::int AS n FROM "BookingFee" WHERE "tenantId" = ${D.tenantId}
      UNION ALL SELECT 'rule', count(*)::int FROM "AbsenceFeeRule" WHERE "tenantId" = ${D.tenantId}
      UNION ALL SELECT 'policy', count(*)::int FROM "PractitionerBookingPolicy" WHERE "tenantId" = ${D.tenantId}
      UNION ALL SELECT 'charge', count(*)::int FROM "OnlineCharge" WHERE "tenantId" = ${D.tenantId}
      UNION ALL SELECT 'tenant', count(*)::int FROM "Tenant" WHERE id = ${D.tenantId}`;
    expect(Object.fromEntries(left.map((r) => [r.t, r.n]))).toEqual({ fee: 0, rule: 0, policy: 0, charge: 0, tenant: 0 });
  });
});

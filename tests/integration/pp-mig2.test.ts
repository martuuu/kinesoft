/**
 * M28 `20261111130000_pp_cobro_plan` · tanda PP (portal del paciente, plan §33b / §5.4), ola PP-W0b, sesión MIG2.
 * Diseño: `wip-20/pp-design-planpay.md` §7 + enmiendas del gate P1-P7 (§10, mandan; P5 = la asignación cubre turnos de
 * CUALQUIER profesional del plan).
 *
 * Qué se prueba (molde cf5-mig / pp-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de los
 * casos de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS
 * aplicado— y como `kinesoft_service` —el canal del webhook—). SQL crudo con columnas explícitas: el test prueba la BASE,
 * no el schema de Prisma.
 *   [PP-MIG2-1] Objetos: columnas nuevas (planPaymentMode con DEFAULT solo de catálogo: atthasmissing), CHECKs y FKs
 *               con su definición exacta, índices (los 2 parciales con su WHERE), los 3 triggers nuevos, las 6
 *               funciones INVOKER con search_path fijo, RLS (ENABLE + FORCE + policy de tenant) y 0 GRANT a anon. Desde
 *               CF6b M38 (P0-5) la asignación es «lo de M28 + lo de M38 si está aplicada»: `chargeId` nullable,
 *               `depositId`, el CHECK de fuente, 2 FK a la seña y su parcial (el detalle lo fija cf6-psm-mig.test.ts).
 *   [PP-MIG2-2] Modos de cobro: CHECK de planPaymentMode (default PER_BOOKING, sin fila = lo de hoy) y de paymentMode
 *               (NULL = hereda), con sus bordes.
 *   [PP-MIG2-3] OnlineCharge."programId": CHECK de forma (LINK + FREE + sin turno + sin imputación), guard (plan de otro
 *               paciente, de otro profesional, archivado, de otro consultorio; programId inmutable), FKs compuestas que
 *               no cruzan consultorio ni paciente, y el único parcial de un link vivo por plan.
 *   [PP-MIG2-4] OnlineChargeAllocation: CHECK de centavos y de reversión con sus bordes.
 *   [PP-MIG2-5] Guard de la asignación: nace viva; cobro PAID de ESE plan y paciente; turno vivo e impago del plan, de
 *               CUALQUIER profesional (P5); nunca más de lo que le falta al turno ni de lo que se cobró; identidad
 *               inmutable; se revierte una vez; DELETE y TRUNCATE → P0001 en los 3 roles; FKs compuestas al turno y al
 *               plan que no cruzan consultorios.
 *   [PP-MIG2-6] Trigger de onlineDepositCents: asignación a un turno, reversión, seña + asignación (recalcular la seña no
 *               borra lo asignado), el pago del plan que sale de PAID, el crédito sin turno (derivado, no toca turnos)
 *               y SIN doble conteo frente al cobro directo del turno (FULL o seña). En los 3 roles.
 *   [PP-MIG2-7] RLS de OnlineChargeAllocation (kinesoft_app): otro consultorio no ve, no modifica ni inserta; sin GUC
 *               no ve nada; el canal service ve todo.
 *   [PP-MIG2-8] Filas viejas intactas: el código viejo inserta cobros, políticas y planes sin las columnas nuevas; ningún
 *               turno de la base cambia su onlineDepositCents con la fórmula nueva (depositDrift = 0).
 *   [PP-MIG2-9] Borrar un turno con una asignación (viva o revertida) da P2003/23503 «OnlineChargeAllocation_…» (lo que
 *               `deleteBooking` tiene que sumar a su EXISTS, F13).
 *   [PP-MIG2-11] Carreras con DOS conexiones (M-1 de la revisión): el guard toma turno y cobro FOR UPDATE antes de sumar,
 *               así que dos asignaciones simultáneas del mismo cobro a turnos distintos, o al mismo turno, se
 *               serializan: la segunda espera y después pasa o da P0001 de tope; nunca hay drift de onlineDepositCents.
 *               Es lo único que se comitea en este archivo (lo borra el afterAll en modo réplica).
 *   ([PP-MIG2-10] `--pre`/`--post` de M28 viven en `tests/integration/inf-prod-precheck.test.ts`.)
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`): OnlineCharge y la asignación no se borran nunca (guards) y
 * un error aborta la tx. Consultorios, profesionales, pacientes y la cuenta de MP se crean comiteados y se van con
 * `cleanup`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asApp,
  attempt,
  codeOf,
  columns,
  constraintDefs,
  indexNames,
  inTx,
  partialIndexes,
  rlsState,
  TENANT_QUAL,
} from "@/tests/helpers/migration-sql";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { M38_CHECK_DEFS, M38_FK_DEFS, M38_INDEX_DEFS, migrationName } from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
type BookingStatus = "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";
type PayStatus = "UNPAID" | "PAID" | "FAILED";
type ChargeStatus = "ACTIVE" | "AUTHORIZED" | "PAID" | "REFUNDED" | "EXPIRED" | "CANCELLED";

/** Mensajes de los guards (el texto es contrato: PLANPAY-a los mapea). */
const GUARD = {
  chargePlan: /el plan .* no es de este paciente y profesional, o está archivado/,
  chargeIdentity: /identidad y monto inmutables/,
  born: /nace viva/,
  notPlanPayment: /no es un pago PAID de este plan y paciente/,
  notPlanBooking: /no es un turno vivo e impago del plan/,
  overBooking: /más de lo que le falta cobrar al turno/,
  overCharge: /asignaría \d+ de un cobro de/,
  identity: /OnlineChargeAllocation .*identidad y monto inmutables/,
  reversedOnce: /la reversión ya se registró/,
  noDelete: /OnlineChargeAllocation no se borra nunca/,
};

const ALLOC_COLUMNS = [
  "id",
  "tenantId",
  "chargeId",
  "programId",
  "patientId",
  "bookingId",
  "cents",
  "createdByUserId",
  "createdAt",
  "reversedAt",
  "reversedByUserId",
  "reverseReason",
];
const M28_PROCS = [
  "booking_online_deposit_total",
  "booking_resync_online_deposit",
  "online_charge_allocation_guard",
  "online_charge_allocation_sync_booking",
  "online_charge_guard",
  "online_charge_sync_booking",
];

describe.skipIf(!RUN)("M28 pp_cobro_plan", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  /** Segundo profesional de A: atiende turnos del plan del responsable (P5). */
  let otherPractitionerId: string;
  let patientId: string;
  let otherPatientId: string;
  let patientB: string;
  /** Cuenta del consultorio A (practitionerId NULL): vale para cualquier profesional (guard de INSERT de M18). */
  let accountId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    otherPractitionerId = (await addPractitioner(db, A)).practitionerId;
    patientId = await addPatient(db, A);
    otherPatientId = await addPatient(db, A);
    patientB = await addPatient(db, B);
    accountId = `ppm2-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${accountId}, ${A.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, false, 'ACTIVE'::"MpAccountStatus", 'test-user',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  });
  afterAll(async () => {
    // [PP-MIG2-11] comitea asignaciones (la carrera necesita dos conexiones): su guard rechaza DELETE, así que se borran
    // en modo réplica LOCAL a esta tx (solo Docker; el mismo recurso que tenant-factory usa con OnlineCharge, H-MIG2-1).
    if (A) {
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "OnlineChargeAllocation" WHERE "tenantId" = ${A.tenantId}`,
      ]);
    }
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  // ─── fixtures dentro de la tx (se van con el ROLLBACK) ───────────────────────────────────────────────────────

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }

  /** Plan PER_SESSION de $ 10.000 (P4: el pago total vale también por sesión). */
  async function program(
    tx: Tx,
    o: { tenant?: EphemeralTenant; patientId?: string; practitionerId?: string | null; archived?: boolean; paymentMode?: string | null } = {}
  ): Promise<string> {
    const t = o.tenant ?? A;
    const id = `ppm2-tp-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "TreatmentProgram" (id, "tenantId", "patientId", title, "startDate", "practitionerId", "pricingMode",
         "pricePerSessionCents", "archivedAt")
       VALUES ($1, $2, $3, 'Plan PP-MIG2', now(), $4, 'PER_SESSION'::"ProgramPricingMode", 1000000, $5)`,
      id,
      t.tenantId,
      o.patientId ?? (t === A ? patientId : patientB),
      o.practitionerId === undefined ? t.practitionerId : o.practitionerId,
      o.archived ? new Date() : null
    );
    return id;
  }

  let seq = 0;
  /** Turno del plan (con su Session) o suelto (programId null). Cuota de $ 10.000 por defecto. */
  async function booking(
    tx: Tx,
    o: {
      programId?: string | null;
      tenant?: EphemeralTenant;
      patientId?: string;
      practitionerId?: string;
      status?: BookingStatus;
      paymentStatus?: PayStatus;
      copagoCents?: number | null;
    } = {}
  ): Promise<string> {
    const t = o.tenant ?? A;
    const practitionerId = o.practitionerId ?? t.practitionerId;
    const n = ++seq;
    const when = new Date(Date.now() + 5 * 86_400_000 + n * 60_000);
    let sessionId: string | null = null;
    if (o.programId) {
      sessionId = `ppm2-ss-${uniqueSuffix()}`;
      await tx.$executeRawUnsafe(
        `INSERT INTO "Session" (id, "programId", "practitionerId", index, "scheduledFor", "priceCents")
         VALUES ($1, $2, $3, $4, $5, 1000000)`,
        sessionId,
        o.programId,
        practitionerId,
        n,
        when
      );
    }
    const b = await tx.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId ?? (t === A ? patientId : patientB),
        practitionerId,
        serviceId: t.serviceId,
        scheduledFor: when,
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        paymentStatus: o.paymentStatus ?? "UNPAID",
        copagoCents: o.copagoCents === undefined ? 1000000 : o.copagoCents,
        programId: o.programId ?? null,
        sessionId,
        idempotencyKey: `ppm2-${randomUUID()}`,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro como lo crea la app (ACTIVE). Pago del plan = LINK + FREE + programId, sin turno. */
  async function charge(
    tx: Tx,
    o: {
      programId?: string | null;
      bookingId?: string | null;
      kind?: "FULL" | "DEPOSIT" | "FREE";
      origin?: "TURNERO" | "LINK";
      amountCents?: number;
      practitionerId?: string;
      patientId?: string;
    }
  ): Promise<string> {
    const id = `ppm2-oc-${uniqueSuffix()}`;
    const origin = o.origin ?? "LINK";
    const link = origin === "LINK";
    const kind = o.kind ?? (o.bookingId ? "DEPOSIT" : "FREE");
    await tx.$executeRawUnsafe(
      `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
         "bookingId", "programId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt",
         "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, $3::"OnlineChargeOrigin", $4::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus", $5, $6, $7,
         $8, $9, $10, 'ARS', $11, $12, $13, (now() AT TIME ZONE 'UTC') + interval '1 day', $14,
         now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`,
      id,
      A.tenantId,
      origin,
      kind,
      accountId,
      o.practitionerId ?? A.practitionerId,
      o.patientId ?? patientId,
      o.bookingId ?? null,
      o.programId ?? null,
      o.amountCents ?? 3000000,
      link ? (o.programId ? "Saldo del plan" : "Sesión") : null,
      link ? randomBytes(16).toString("base64url") : null,
      link ? "test-user" : null,
      `${o.programId ? "plan" : origin.toLowerCase()}:${randomUUID()}`
    );
    return id;
  }

  /** Lleva el cobro a `to` con los campos que pide cada estado (molde `moveTo` de tpm-m18 / cf5-mig). */
  function moveTo(tx: Tx, id: string, to: ChargeStatus) {
    const now = `(now() AT TIME ZONE 'UTC')`;
    const receipt = `"mpPaymentId" = COALESCE("mpPaymentId", '${Math.floor(Math.random() * 1e9)}'),
      "paidAmountCents" = COALESCE("paidAmountCents", "amountCents"), "approvedAt" = COALESCE("approvedAt", ${now}),
      "settledAt" = COALESCE("settledAt", ${now}), "paymentMethodId" = COALESCE("paymentMethodId", 'account_money'),
      "paymentTypeId" = COALESCE("paymentTypeId", 'account_money'), "installments" = COALESCE("installments", 1)`;
    const extra =
      to === "PAID"
        ? `, ${receipt}, "mpStatus" = 'approved'`
        : to === "REFUNDED"
          ? `, ${receipt}, "mpStatus" = 'refunded', "refundedAt" = ${now}`
          : to === "CANCELLED"
            ? `, "cancelledAt" = COALESCE("cancelledAt", ${now}), "cancelReason" = COALESCE("cancelReason", 'manual')`
            : "";
    return tx.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET status = $1::"OnlineChargeStatus", "updatedAt" = ${now}${extra} WHERE id = $2`,
      to,
      id
    );
  }

  async function paidCharge(tx: Tx, o: Parameters<typeof charge>[1]): Promise<string> {
    const id = await charge(tx, o);
    await moveTo(tx, id, "PAID");
    return id;
  }

  /** La asignación como la va a escribir PLANPAY-a (webhook / applyPlanCreditInTx). */
  async function allocate(
    tx: Tx,
    o: { chargeId: string; programId: string; bookingId: string; cents: number; tenantId?: string; patientId?: string; reversed?: boolean }
  ): Promise<string> {
    const id = `ppm2-al-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "chargeId", "programId", "patientId", "bookingId", cents,
         "createdByUserId", "reversedAt", "reverseReason")
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9)`,
      id,
      o.tenantId ?? A.tenantId,
      o.chargeId,
      o.programId,
      o.patientId ?? patientId,
      o.bookingId,
      o.cents,
      o.reversed ? new Date() : null,
      o.reversed ? "released" : null
    );
    return id;
  }

  function reverse(tx: Tx, id: string, reason: string | null = "released", by: string | null = "staff-user") {
    return tx.$executeRawUnsafe(
      `UPDATE "OnlineChargeAllocation" SET "reversedAt" = now() AT TIME ZONE 'UTC', "reversedByUserId" = $2, "reverseReason" = $3
        WHERE id = $1`,
      id,
      by,
      reason
    );
  }

  const money = async (tx: Tx, bookingId: string) =>
    (
      await tx.$queryRaw<{ dep: number; upd: Date }[]>`
        SELECT "onlineDepositCents" AS dep, "updatedAt" AS upd FROM "Booking" WHERE id = ${bookingId}`
    )[0];

  /** [E-2] Crédito del plan DERIVADO: Σ pagos del plan PAID − Σ asignaciones vivas. */
  const credit = async (tx: Tx, programId: string) =>
    (
      await tx.$queryRaw<{ n: number }[]>`
        SELECT (COALESCE((SELECT sum("amountCents") FROM "OnlineCharge" WHERE "programId" = ${programId} AND status = 'PAID'), 0)
              - COALESCE((SELECT sum(a.cents) FROM "OnlineChargeAllocation" a JOIN "OnlineCharge" c ON c.id = a."chargeId"
                           WHERE a."programId" = ${programId} AND a."reversedAt" IS NULL AND c.status = 'PAID'), 0))::int AS n`
    )[0].n;

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-1] Objetos
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG2-1] columnas, CHECKs, FKs, índices, triggers, funciones y RLS con su definición exacta", async () => {
    // CF6b M38 (PSM-MIG, P0-5): la segunda fuente de la asignación (la seña del plan a mano). Lista acumulada, como M36.
    const [m38Row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM _prisma_migrations
       WHERE migration_name = ${migrationName("M38")} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const m38 = m38Row.n > 0;
    expect(await columns(db, "BookingPaymentPolicy", ["planPaymentMode"])).toEqual({ planPaymentMode: "text NO 'PER_BOOKING'::text" });
    expect(await columns(db, "TreatmentProgram", ["paymentMode"])).toEqual({ paymentMode: "text YES" });
    expect(await columns(db, "OnlineCharge", ["programId"])).toEqual({ programId: "text YES" });
    expect(await columns(db, "OnlineChargeAllocation")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      ...(m38 ? { chargeId: "text YES", depositId: "text YES" } : { chargeId: "text NO" }),
      programId: "text NO",
      patientId: "text NO",
      bookingId: "text NO",
      cents: "int4 NO",
      createdByUserId: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      reversedAt: "timestamp YES",
      reversedByUserId: "text YES",
      reverseReason: "text YES",
    });
    const prec = await db.$queryRaw<{ c: string; p: number }[]>`
      SELECT column_name AS c, datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'OnlineChargeAllocation' AND data_type LIKE 'timestamp%' ORDER BY 1`;
    expect(prec).toEqual([
      { c: "createdAt", p: 3 },
      { c: "reversedAt", p: 3 },
    ]);
    // DEFAULT constante en una tabla existente = solo catálogo (PG ≥ 11): atthasmissing, sin reescribir la tabla.
    const [miss] = await db.$queryRaw<{ m: boolean }[]>`
      SELECT atthasmissing AS m FROM pg_attribute
       WHERE attrelid = to_regclass('public."BookingPaymentPolicy"') AND attname = 'planPaymentMode'`;
    expect(miss.m).toBe(true);

    const checks = await constraintDefs(db, ["BookingPaymentPolicy", "TreatmentProgram", "OnlineCharge", "OnlineChargeAllocation"], "c");
    expect(checks.BookingPaymentPolicy_planPaymentMode_check).toBe(
      `CHECK (("planPaymentMode" = ANY (ARRAY['PER_BOOKING'::text, 'TOTAL'::text, 'BOTH'::text])))`
    );
    expect(checks.TreatmentProgram_paymentMode_check).toBe(
      `CHECK ((("paymentMode" IS NULL) OR ("paymentMode" = ANY (ARRAY['PER_BOOKING'::text, 'TOTAL'::text, 'BOTH'::text]))))`
    );
    expect(checks.OnlineCharge_program_shape_check).toBe(
      `CHECK ((("programId" IS NULL) OR ((origin = 'LINK'::"OnlineChargeOrigin") AND (kind = 'FREE'::"OnlineChargeKind") AND ` +
        `("bookingId" IS NULL) AND ("imputedBookingId" IS NULL))))`
    );
    expect(checks.OnlineChargeAllocation_cents_check).toBe(`CHECK (((cents >= 1) AND (cents <= 100000000)))`);
    expect(checks.OnlineChargeAllocation_reverse_check).toBe(
      `CHECK (COALESCE(((("reversedAt" IS NULL) AND ("reversedByUserId" IS NULL) AND ("reverseReason" IS NULL)) OR ` +
        `(("reversedAt" IS NOT NULL) AND ("reverseReason" = ANY (ARRAY['refunded'::text, 'released'::text])))), false))`
    );
    const allocChecks = Object.keys(checks).filter((k) => k.startsWith("OnlineChargeAllocation_"));
    expect(allocChecks.sort()).toEqual([
      "OnlineChargeAllocation_cents_check",
      "OnlineChargeAllocation_reverse_check",
      ...(m38 ? ["OnlineChargeAllocation_source_check"] : []),
    ]);
    if (m38) expect(checks.OnlineChargeAllocation_source_check).toBe(M38_CHECK_DEFS.OnlineChargeAllocation_source_check);

    const fks = await constraintDefs(db, ["OnlineCharge", "OnlineChargeAllocation"], "f");
    expect(fks.OnlineCharge_programId_fkey).toBe(`FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`);
    expect(fks.OnlineCharge_program_tenant_fkey).toBe(
      `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`
    );
    expect(fks.OnlineCharge_program_patient_fkey).toBe(
      `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`
    );
    const allocFks = Object.fromEntries(Object.entries(fks).filter(([k]) => k.startsWith("OnlineChargeAllocation_")));
    expect(allocFks).toEqual({
      OnlineChargeAllocation_bookingId_fkey: `FOREIGN KEY ("bookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`,
      OnlineChargeAllocation_booking_tenant_patient_fkey:
        `FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`,
      OnlineChargeAllocation_chargeId_fkey: `FOREIGN KEY ("chargeId") REFERENCES "OnlineCharge"(id) ON DELETE RESTRICT`,
      OnlineChargeAllocation_programId_fkey: `FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"(id) ON DELETE RESTRICT`,
      OnlineChargeAllocation_program_patient_fkey:
        `FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"(id, "patientId") ON DELETE RESTRICT`,
      OnlineChargeAllocation_program_tenant_fkey:
        `FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"(id, "tenantId") ON DELETE RESTRICT`,
      OnlineChargeAllocation_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE RESTRICT`,
      ...(m38
        ? {
            OnlineChargeAllocation_depositId_fkey: M38_FK_DEFS.OnlineChargeAllocation_depositId_fkey,
            OnlineChargeAllocation_deposit_tenant_patient_fkey: M38_FK_DEFS.OnlineChargeAllocation_deposit_tenant_patient_fkey,
          }
        : {}),
    });
    const conv = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_constraint
       WHERE NOT convalidated AND conrelid IN (to_regclass('public."OnlineCharge"'), to_regclass('public."OnlineChargeAllocation"'),
         to_regclass('public."BookingPaymentPolicy"'), to_regclass('public."TreatmentProgram"'))`;
    expect(conv[0].n).toBe(0);

    const partial = await partialIndexes(db, ["OnlineCharge", "OnlineChargeAllocation"]);
    expect(partial.OnlineCharge_programId_idx).toBe(`("programId") WHERE ("programId" IS NOT NULL)`);
    expect(partial.OnlineCharge_programId_live_link_key).toBe(
      `("programId") WHERE (("programId" IS NOT NULL) AND (status = ANY (ARRAY['ACTIVE'::"OnlineChargeStatus", 'AUTHORIZED'::"OnlineChargeStatus"])))`
    );
    const [uniq] = await db.$queryRaw<{ u: boolean }[]>`
      SELECT i.indisunique AS u FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'OnlineCharge_programId_live_link_key'`;
    expect(uniq.u).toBe(true);
    expect(await indexNames(db, ["OnlineChargeAllocation"])).toEqual(
      [
        "OnlineChargeAllocation_bookingId_idx",
        "OnlineChargeAllocation_chargeId_idx",
        "OnlineChargeAllocation_pkey",
        "OnlineChargeAllocation_programId_idx",
        "OnlineChargeAllocation_tenantId_createdAt_idx",
        ...(m38 ? ["OnlineChargeAllocation_depositId_idx"] : []),
      ].sort()
    );
    if (m38) {
      expect((await partialIndexes(db, ["OnlineChargeAllocation"])).OnlineChargeAllocation_depositId_idx).toBe(
        `("depositId") WHERE ("depositId" IS NOT NULL)`
      );
      expect(M38_INDEX_DEFS.OnlineChargeAllocation_depositId_idx).toContain(`USING btree ("depositId") WHERE ("depositId" IS NOT NULL)`);
    }

    const trg = await db.$queryRaw<{ t: string; def: string }[]>`
      SELECT tgname AS t, pg_get_triggerdef(oid) AS def FROM pg_trigger
       WHERE tgrelid IN (to_regclass('public."OnlineChargeAllocation"'), to_regclass('public."OnlineCharge"')) AND NOT tgisinternal
       ORDER BY tgname`;
    expect(trg).toEqual([
      {
        t: "OnlineChargeAllocation_guard",
        def: `CREATE TRIGGER "OnlineChargeAllocation_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."OnlineChargeAllocation" FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_guard()`,
      },
      {
        t: "OnlineChargeAllocation_no_truncate",
        def: `CREATE TRIGGER "OnlineChargeAllocation_no_truncate" BEFORE TRUNCATE ON public."OnlineChargeAllocation" FOR EACH STATEMENT EXECUTE FUNCTION online_charge_allocation_guard()`,
      },
      {
        t: "OnlineChargeAllocation_sync_booking",
        def: `CREATE TRIGGER "OnlineChargeAllocation_sync_booking" AFTER INSERT OR UPDATE OF "reversedAt" ON public."OnlineChargeAllocation" FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_sync_booking()`,
      },
      // Los de OnlineCharge (M18/M26) no cambian.
      {
        t: "OnlineCharge_guard",
        def: `CREATE TRIGGER "OnlineCharge_guard" BEFORE INSERT OR DELETE OR UPDATE ON public."OnlineCharge" FOR EACH ROW EXECUTE FUNCTION online_charge_guard()`,
      },
      {
        t: "OnlineCharge_no_truncate",
        def: `CREATE TRIGGER "OnlineCharge_no_truncate" BEFORE TRUNCATE ON public."OnlineCharge" FOR EACH STATEMENT EXECUTE FUNCTION online_charge_guard()`,
      },
      {
        t: "OnlineCharge_sync_booking",
        def: `CREATE TRIGGER "OnlineCharge_sync_booking" AFTER UPDATE OF status, "imputedBookingId" ON public."OnlineCharge" FOR EACH ROW EXECUTE FUNCTION online_charge_sync_booking()`,
      },
    ]);

    const procs = await db.$queryRaw<{ n: string; secdef: boolean; cfg: string | null; vol: string }[]>`
      SELECT proname AS n, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg, provolatile::text AS vol FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname = ANY(${M28_PROCS}) ORDER BY 1`;
    expect(procs.map((p) => p.n)).toEqual([...M28_PROCS].sort());
    for (const p of procs) {
      expect(p.secdef, p.n).toBe(false);
      expect(p.cfg, p.n).toBe("search_path=pg_catalog, public");
    }
    expect(procs.find((p) => p.n === "booking_online_deposit_total")?.vol).toBe("s");

    const rls = await rlsState(db, ["OnlineChargeAllocation"]);
    expect(rls.rel).toEqual([{ relname: "OnlineChargeAllocation", rls: true, force: true }]);
    expect(rls.pol).toEqual([
      { tablename: "OnlineChargeAllocation", policyname: "OnlineChargeAllocation_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
    ]);
    expect(rls.grants).toEqual([]);
    // DEFAULT PRIVILEGES: los dos roles de la app la leen y escriben (sin GRANT en la migración, como M18).
    const priv = await db.$queryRaw<{ r: string; ok: boolean }[]>`
      SELECT r.rolname AS r, has_table_privilege(r.oid, to_regclass('public."OnlineChargeAllocation"'), 'SELECT,INSERT,UPDATE') AS ok
        FROM pg_roles r WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1`;
    expect(priv).toEqual([
      { r: "kinesoft_app", ok: true },
      { r: "kinesoft_service", ok: true },
    ]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-2] Modos de cobro
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of MODES) {
    it(`[PP-MIG2-2] planPaymentMode (default PER_BOOKING) y paymentMode (NULL = hereda) con sus bordes · ${mode}`, async () => {
      const out = await inTx(db, async (tx) => {
        const tp = await program(tx);
        await tx.$executeRawUnsafe(`DELETE FROM "BookingPaymentPolicy" WHERE "tenantId" = $1`, A.tenantId);
        await as(tx, mode);
        // El código viejo inserta la política sin la columna nueva: queda PER_BOOKING (lo de hoy).
        await tx.$executeRawUnsafe(`INSERT INTO "BookingPaymentPolicy" ("tenantId", "updatedAt") VALUES ($1, now())`, A.tenantId);
        const [def] = await tx.$queryRawUnsafe<{ m: string }[]>(
          `SELECT "planPaymentMode" AS m FROM "BookingPaymentPolicy" WHERE "tenantId" = $1`,
          A.tenantId
        );
        const setPolicy = (v: string | null) =>
          attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "BookingPaymentPolicy" SET "planPaymentMode" = $2 WHERE "tenantId" = $1`, A.tenantId, v));
        const setPlan = (v: string | null) =>
          attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "TreatmentProgram" SET "paymentMode" = $2 WHERE id = $1`, tp, v));
        return {
          def: def.m,
          policy: [await setPolicy("TOTAL"), await setPolicy("BOTH"), await setPolicy("PER_BOOKING"), await setPolicy("total"), await setPolicy("OTRO"), await setPolicy(null)].map((r) => r.code),
          plan: [await setPlan("TOTAL"), await setPlan("BOTH"), await setPlan("PER_BOOKING"), await setPlan(null), await setPlan(""), await setPlan("both")].map((r) => r.code),
        };
      });
      expect(out.def).toBe("PER_BOOKING");
      expect(out.policy).toEqual(["OK", "OK", "OK", "23514", "23514", "23502"]);
      expect(out.plan).toEqual(["OK", "OK", "OK", "OK", "23514", "23514"]);
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-3] OnlineCharge."programId"
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of MODES) {
    it(`[PP-MIG2-3] forma, guard y un link vivo por plan · ${mode}`, async () => {
      const out = await inTx(db, async (tx) => {
        const tp = await program(tx);
        const tpOtherPatient = await program(tx, { patientId: otherPatientId });
        const tpOtherPractitioner = await program(tx, { practitionerId: otherPractitionerId });
        const tpNoResponsible = await program(tx, { practitionerId: null });
        const tpArchived = await program(tx, { archived: true });
        const bk = await booking(tx, { programId: tp });
        const freeLink = await charge(tx, {});
        const imputeTarget = await booking(tx);
        await as(tx, mode);
        const r = {
          ok: await attempt(tx, () => charge(tx, { programId: tp })),
          // CHECK de forma: con plan, solo LINK + FREE + sin turno.
          full: await attempt(tx, () => charge(tx, { programId: tp, bookingId: bk, kind: "FULL" })),
          deposit: await attempt(tx, () => charge(tx, { programId: tp, bookingId: bk, kind: "DEPOSIT" })),
          turnero: await attempt(tx, () => charge(tx, { programId: tp, bookingId: bk, kind: "FULL", origin: "TURNERO" })),
          // Guard: el plan es de ESE paciente, su responsable es el profesional del cobro y no está archivado.
          otherPatient: await attempt(tx, () => charge(tx, { programId: tpOtherPatient })),
          otherPractitioner: await attempt(tx, () => charge(tx, { programId: tpOtherPractitioner })),
          noResponsible: await attempt(tx, () => charge(tx, { programId: tpNoResponsible })),
          archived: await attempt(tx, () => charge(tx, { programId: tpArchived })),
          // Identidad: un link libre no se convierte en pago del plan, ni al revés.
          setProgram: await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "OnlineCharge" SET "programId" = $2 WHERE id = $1`, freeLink, tp)),
        };
        // Un link vivo por plan: el primero quedó ACTIVE → el segundo choca (23505).
        const second = await attempt(tx, () => charge(tx, { programId: tp }));
        const [live] = await tx.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id FROM "OnlineCharge" WHERE "programId" = $1 AND status = 'ACTIVE'`,
          tp
        );
        const clearProgram = await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "OnlineCharge" SET "programId" = NULL WHERE id = $1`, live.id));
        // AUTHORIZED también es vivo; anulado o PAID libera el lugar (un pago tardío nunca choca).
        await moveTo(tx, live.id, "AUTHORIZED");
        const whileAuthorized = await attempt(tx, () => charge(tx, { programId: tp }));
        await moveTo(tx, live.id, "PAID");
        const afterPaid = await attempt(tx, () => charge(tx, { programId: tp }));
        const [l2] = await tx.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id FROM "OnlineCharge" WHERE "programId" = $1 AND status = 'ACTIVE'`,
          tp
        );
        await moveTo(tx, l2.id, "CANCELLED");
        const afterCancel = await attempt(tx, () => charge(tx, { programId: tp }));
        // Un pago del plan se ASIGNA, no se imputa (D-CF5-4): el guard deja pasar la imputación (origen sin turno) y el
        // CHECK de forma la frena.
        const impute = await attempt(tx, () =>
          tx.$executeRawUnsafe(
            `UPDATE "OnlineCharge" SET "imputedBookingId" = $2, "imputedKind" = 'DEPOSIT', "imputedAt" = now() AT TIME ZONE 'UTC',
               "imputedByUserId" = 'test-user' WHERE id = $1`,
            live.id,
            imputeTarget
          )
        );
        return { r, second, clearProgram, whileAuthorized, afterPaid, afterCancel, impute };
      });
      expect(out.r.ok.code).toBe("OK");
      for (const k of ["full", "deposit", "turnero"] as const) {
        expect(out.r[k].code, k).toBe("23514");
        expect(out.r[k].message, k).toMatch(/OnlineCharge_program_shape_check/);
      }
      for (const k of ["otherPatient", "otherPractitioner", "noResponsible", "archived"] as const) {
        expect(out.r[k].code, k).toBe("P0001");
        expect(out.r[k].message, k).toMatch(GUARD.chargePlan);
      }
      expect(out.r.setProgram.code).toBe("P0001");
      expect(out.r.setProgram.message).toMatch(GUARD.chargeIdentity);
      // Como kinesoft_app, Prisma no trae el detalle del 23505 («Message: N/A»): alcanza el código (el único parcial
      // es el único índice único que esta fila puede violar; el nombre lo fija [PP-MIG2-1]).
      expect(out.second.code).toBe("23505");
      expect(out.clearProgram.code).toBe("P0001");
      expect(out.whileAuthorized.code).toBe("23505");
      expect(out.afterPaid.code).toBe("OK");
      expect(out.afterCancel.code).toBe("OK");
      expect(out.impute.code).toBe("23514");
      expect(out.impute.message).toMatch(/OnlineCharge_program_shape_check/);
    });
  }

  it("[PP-MIG2-3] las FK compuestas del cobro no cruzan paciente ni consultorio (guard apagado: 23503)", async () => {
    const out = await inTx(db, async (tx) => {
      const tpOtherPatient = await program(tx, { patientId: otherPatientId });
      const tpB = await program(tx, { tenant: B });
      // La FK es el respaldo si el guard se pisara: se prueba con el guard apagado SOLO en esta tx (ROLLBACK lo vuelve
      // a prender). DISABLE TRIGGER exige ser dueño: corre como owner.
      await tx.$executeRawUnsafe(`ALTER TABLE "OnlineCharge" DISABLE TRIGGER "OnlineCharge_guard"`);
      return {
        patient: await attempt(tx, () => charge(tx, { programId: tpOtherPatient })),
        tenant: await attempt(tx, () => charge(tx, { programId: tpB })),
      };
    });
    expect(out.patient.code).toBe("23503");
    expect(out.patient.message).toMatch(/OnlineCharge_program_patient_fkey/);
    expect(out.tenant.code).toBe("23503");
    expect(out.tenant.message).toMatch(/OnlineCharge_program_(tenant|patient)_fkey/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-4] CHECKs de la asignación
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG2-4] centavos 1..100.000.000 y reversión (fecha + motivo refunded|released) con sus bordes", async () => {
    const out = await inTx(db, async (tx) => {
      const tp = await program(tx);
      const bk = await booking(tx, { programId: tp });
      const bkTop = await booking(tx, { programId: tp });
      const pay = await paidCharge(tx, { programId: tp });
      const payTop = await paidCharge(tx, { programId: tp });
      const zero = await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 0 }));
      const negative = await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: -1 }));
      const one = await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 1 }));
      // El techo del CHECK, con el guard apagado (el guard frena antes por el monto del cobro y del turno), sobre otro
      // turno y otro cobro para no tocar los topes de `bk` / `pay`.
      await tx.$executeRawUnsafe(`ALTER TABLE "OnlineChargeAllocation" DISABLE TRIGGER "OnlineChargeAllocation_guard"`);
      const top = await attempt(tx, () => allocate(tx, { chargeId: payTop, programId: tp, bookingId: bkTop, cents: 100_000_000 }));
      const over = await attempt(tx, () => allocate(tx, { chargeId: payTop, programId: tp, bookingId: bkTop, cents: 100_000_001 }));
      await tx.$executeRawUnsafe(`ALTER TABLE "OnlineChargeAllocation" ENABLE TRIGGER "OnlineChargeAllocation_guard"`);
      const a1 = await allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 5 });
      const a2 = await allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 5 });
      const a3 = await allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 5 });
      return {
        zero,
        negative,
        one,
        top,
        over,
        noReason: await attempt(tx, () => reverse(tx, a1, null)),
        otherReason: await attempt(tx, () => reverse(tx, a1, "cancelled")),
        whoWithoutWhen: await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE "OnlineChargeAllocation" SET "reversedByUserId" = 'x' WHERE id = $1`, a1)
        ),
        released: await attempt(tx, () => reverse(tx, a1, "released")),
        refundedByWebhook: await attempt(tx, () => reverse(tx, a2, "refunded", null)),
        live: a3,
      };
    });
    expect(out.zero.code).toBe("23514");
    expect(out.zero.message).toMatch(/OnlineChargeAllocation_cents_check/);
    expect(out.negative.code).toBe("23514");
    expect(out.one.code).toBe("OK");
    expect(out.top.code).toBe("OK");
    expect(out.over.code).toBe("23514");
    for (const k of ["noReason", "otherReason", "whoWithoutWhen"] as const) {
      expect(out[k].code, k).toBe("23514");
      expect(out[k].message, k).toMatch(/OnlineChargeAllocation_reverse_check/);
    }
    expect(out.released.code).toBe("OK");
    expect(out.refundedByWebhook.code).toBe("OK");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-5] Guard de la asignación
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of MODES) {
    it(`[PP-MIG2-5] guard: cobro, turno de cualquier profesional del plan (P5), topes, identidad, reversión y sin DELETE · ${mode}`, async () => {
      const out = await inTx(db, async (tx) => {
        const tp = await program(tx);
        const tpOther = await program(tx);
        const bk = await booking(tx, { programId: tp });
        const bkOtherPro = await booking(tx, { programId: tp, practitionerId: otherPractitionerId });
        const bkLoose = await booking(tx);
        const bkOtherPlan = await booking(tx, { programId: tpOther });
        const bkPaid = await booking(tx, { programId: tp, paymentStatus: "PAID" });
        const bkFailed = await booking(tx, { programId: tp, paymentStatus: "FAILED" });
        const bkCancelled = await booking(tx, { programId: tp, status: "CANCELLED" });
        const bkNoShow = await booking(tx, { programId: tp, status: "NO_SHOW" });
        const bkCompleted = await booking(tx, { programId: tp, status: "COMPLETED" });
        const bkNoCopago = await booking(tx, { programId: tp, copagoCents: null });
        const bkDeposit = await booking(tx, { programId: tp });
        const dep = await paidCharge(tx, { bookingId: bkDeposit, kind: "DEPOSIT", amountCents: 300000 });
        const pay = await paidCharge(tx, { programId: tp, amountCents: 3000000 });
        const payOther = await paidCharge(tx, { programId: tpOther, amountCents: 3000000 });
        await moveTo(tx, payOther, "REFUNDED");
        const small = await paidCharge(tx, { programId: tpOther, amountCents: 100000 });
        // El link vivo del plan va último (un solo ACTIVE/AUTHORIZED por plan).
        const active = await charge(tx, { programId: tpOther, amountCents: 3000000 });
        const bkOther2 = await booking(tx, { programId: tpOther });
        await as(tx, mode);
        const ins = (o: Partial<Parameters<typeof allocate>[1]> & { bookingId: string }) =>
          attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, cents: 100000, ...o }));
        const r = {
          ok: await ins({ bookingId: bk }),
          otherPractitioner: await ins({ bookingId: bkOtherPro }),
          completed: await ins({ bookingId: bkCompleted }),
          failed: await ins({ bookingId: bkFailed }),
          born: await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 1, reversed: true })),
          activeCharge: await ins({ chargeId: active, programId: tpOther, bookingId: bkOther2 }),
          refundedCharge: await ins({ chargeId: payOther, programId: tpOther, bookingId: bkOther2 }),
          chargeOfOtherPlan: await ins({ programId: tpOther, bookingId: bkOther2 }),
          loose: await ins({ bookingId: bkLoose }),
          otherPlanBooking: await ins({ bookingId: bkOtherPlan }),
          paid: await ins({ bookingId: bkPaid }),
          cancelled: await ins({ bookingId: bkCancelled }),
          noShow: await ins({ bookingId: bkNoShow }),
          noCopago: await ins({ bookingId: bkNoCopago }),
          // Tope por turno: cuota 1.000.000, seña 300.000 → entran 700.000 y ni un centavo más.
          depositExact: await ins({ bookingId: bkDeposit, cents: 700000 }),
          depositOver: await ins({ bookingId: bkDeposit, cents: 1 }),
          bookingOver: await ins({ bookingId: bkCompleted, cents: 900001 }),
          // Tope por cobro: 100.000 del cobro chico.
          chargeExact: await ins({ chargeId: small, programId: tpOther, bookingId: bkOther2, cents: 100000 }),
          chargeOver: await ins({ chargeId: small, programId: tpOther, bookingId: bkOther2, cents: 1 }),
        };
        const [a] = await tx.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id FROM "OnlineChargeAllocation" WHERE "bookingId" = $1`,
          bk
        );
        const u = {
          cents: await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "OnlineChargeAllocation" SET cents = cents + 1 WHERE id = $1`, a.id)),
          booking: await attempt(tx, () =>
            tx.$executeRawUnsafe(`UPDATE "OnlineChargeAllocation" SET "bookingId" = $2 WHERE id = $1`, a.id, bkOtherPro)
          ),
          charge: await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "OnlineChargeAllocation" SET "chargeId" = $2 WHERE id = $1`, a.id, dep)),
          createdAt: await attempt(tx, () =>
            tx.$executeRawUnsafe(`UPDATE "OnlineChargeAllocation" SET "createdAt" = "createdAt" - interval '1 day' WHERE id = $1`, a.id)
          ),
          deleteLive: await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "OnlineChargeAllocation" WHERE id = $1`, a.id)),
          reverse: await attempt(tx, () => reverse(tx, a.id, "released")),
          reverseAgain: await attempt(tx, () => reverse(tx, a.id, "refunded")),
          unreverse: await attempt(tx, () =>
            tx.$executeRawUnsafe(
              `UPDATE "OnlineChargeAllocation" SET "reversedAt" = NULL, "reversedByUserId" = NULL, "reverseReason" = NULL WHERE id = $1`,
              a.id
            )
          ),
          deleteReversed: await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "OnlineChargeAllocation" WHERE id = $1`, a.id)),
          // Liberada al crédito, el mismo turno se puede volver a cubrir (una fila nueva: la vieja queda de rastro).
          reallocate: await ins({ bookingId: bk }),
        };
        const n = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM "OnlineChargeAllocation" WHERE "programId" = ANY($1::text[])`,
          [tp, tpOther]
        );
        return { r, u, rows: n[0].n };
      });
      for (const k of ["ok", "otherPractitioner", "completed", "failed", "depositExact", "chargeExact"] as const) {
        expect(out.r[k].code, `${k}: ${out.r[k].message}`).toBe("OK");
      }
      expect(out.r.born.message).toMatch(GUARD.born);
      for (const k of ["activeCharge", "refundedCharge", "chargeOfOtherPlan"] as const) {
        expect(out.r[k].code, k).toBe("P0001");
        expect(out.r[k].message, k).toMatch(GUARD.notPlanPayment);
      }
      for (const k of ["loose", "otherPlanBooking", "paid", "cancelled", "noShow"] as const) {
        expect(out.r[k].code, k).toBe("P0001");
        expect(out.r[k].message, k).toMatch(GUARD.notPlanBooking);
      }
      for (const k of ["noCopago", "depositOver", "bookingOver"] as const) {
        expect(out.r[k].code, k).toBe("P0001");
        expect(out.r[k].message, k).toMatch(GUARD.overBooking);
      }
      expect(out.r.chargeOver.code).toBe("P0001");
      expect(out.r.chargeOver.message).toMatch(GUARD.overCharge);
      for (const k of ["cents", "booking", "charge", "createdAt"] as const) {
        expect(out.u[k].code, k).toBe("P0001");
        expect(out.u[k].message, k).toMatch(GUARD.identity);
      }
      for (const k of ["deleteLive", "deleteReversed"] as const) {
        expect(out.u[k].code, k).toBe("P0001");
        expect(out.u[k].message, k).toMatch(GUARD.noDelete);
      }
      expect(out.u.reverse.code).toBe("OK");
      for (const k of ["reverseAgain", "unreverse"] as const) {
        expect(out.u[k].code, k).toBe("P0001");
        expect(out.u[k].message, k).toMatch(GUARD.reversedOnce);
      }
      expect(out.u.reallocate.code).toBe("OK");
      // ok, otro profesional, realizado, FAILED, seña exacta, cobro exacto + la nueva = 7 (las rechazadas no quedan).
      expect(out.rows).toBe(7);
    });
  }

  it("[PP-MIG2-5] TRUNCATE rechazado; las FK compuestas al turno y al plan no cruzan consultorio ni paciente (guard apagado: 23503)", async () => {
    const out = await inTx(db, async (tx) => {
      const tp = await program(tx);
      const bkB = await booking(tx, { programId: await program(tx, { tenant: B }), tenant: B });
      const bkOtherPatient = await booking(tx, { programId: await program(tx, { patientId: otherPatientId }), patientId: otherPatientId });
      const pay = await paidCharge(tx, { programId: tp });
      const truncate = await attempt(tx, () => tx.$executeRawUnsafe(`TRUNCATE "OnlineChargeAllocation"`));
      const guardedB = await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bkB, cents: 1 }));
      await tx.$executeRawUnsafe(`ALTER TABLE "OnlineChargeAllocation" DISABLE TRIGGER "OnlineChargeAllocation_guard"`);
      return {
        truncate,
        guardedB,
        bookingOtherTenant: await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bkB, cents: 1 })),
        bookingOtherPatient: await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bkOtherPatient, cents: 1 })),
        planOtherTenant: await attempt(tx, () =>
          allocate(tx, { chargeId: pay, programId: tp, bookingId: bkB, cents: 1, tenantId: B.tenantId, patientId: patientB })
        ),
        planOtherPatient: await attempt(tx, () =>
          allocate(tx, { chargeId: pay, programId: tp, bookingId: bkOtherPatient, cents: 1, patientId: otherPatientId })
        ),
      };
    });
    expect(out.truncate.code).toBe("P0001");
    expect(out.truncate.message).toMatch(GUARD.noDelete);
    expect(out.guardedB.code).toBe("P0001");
    expect(out.guardedB.message).toMatch(GUARD.notPlanBooking);
    expect(out.bookingOtherTenant.code).toBe("23503");
    expect(out.bookingOtherTenant.message).toMatch(/OnlineChargeAllocation_booking_tenant_patient_fkey/);
    expect(out.bookingOtherPatient.code).toBe("23503");
    expect(out.bookingOtherPatient.message).toMatch(/OnlineChargeAllocation_(booking_tenant_patient|program_patient)_fkey/);
    expect(out.planOtherTenant.code).toBe("23503");
    expect(out.planOtherTenant.message).toMatch(/OnlineChargeAllocation_program_(tenant|patient)_fkey/);
    expect(out.planOtherPatient.code).toBe("23503");
    expect(out.planOtherPatient.message).toMatch(/OnlineChargeAllocation_program_patient_fkey/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-6] Trigger de onlineDepositCents
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of MODES) {
    it(`[PP-MIG2-6] asignar, revertir, seña + asignación, pago que sale de PAID y crédito sin turno, sin doble conteo · ${mode}`, async () => {
      const out = await inTx(db, async (tx) => {
        const tp = await program(tx);
        const b1 = await booking(tx, { programId: tp });
        const b2 = await booking(tx, { programId: tp, practitionerId: otherPractitionerId });
        const b3 = await booking(tx, { programId: tp });
        const bFull = await booking(tx, { programId: tp });
        const untouched = await booking(tx, { programId: tp });
        const seña = await paidCharge(tx, { bookingId: b2, kind: "DEPOSIT", amountCents: 300000, practitionerId: otherPractitionerId });
        const full = await charge(tx, { bookingId: bFull, kind: "FULL", amountCents: 1000000 });
        await as(tx, mode);
        const s: Record<string, number> = {};
        const before = await money(tx, b1);
        // Crédito sin turno: el pago del plan acreditado sin asignar no toca ningún turno ([E-2]: no hay fila).
        const pay = await paidCharge(tx, { programId: tp, amountCents: 3000000 });
        s.untouchedAfterPay = (await money(tx, untouched)).dep;
        s.creditAfterPay = await credit(tx, tp);
        // Asignar a un turno: suma como una seña y mueve updatedAt (quien cobra con la versión vieja recibe «stale»).
        const a1 = await allocate(tx, { chargeId: pay, programId: tp, bookingId: b1, cents: 1000000 });
        const after1 = await money(tx, b1);
        s.b1 = after1.dep;
        s.b1Moved = after1.upd.getTime() > before.upd.getTime() ? 1 : 0;
        // Seña + asignación (P5: turno de otro profesional del plan): 300.000 + 700.000.
        await allocate(tx, { chargeId: pay, programId: tp, bookingId: b2, cents: 700000 });
        s.b2 = (await money(tx, b2)).dep;
        // Recalcular la seña (se reintegra) NO borra lo asignado (con la suma de M26 lo habría hecho).
        await moveTo(tx, seña, "REFUNDED");
        s.b2AfterSeñaRefund = (await money(tx, b2)).dep;
        // Cobro directo del turno: un FULL pagado deja el turno PAID (la app hace mark-paid) y NO suma acá; la
        // asignación ya no entra (no hay doble conteo).
        await moveTo(tx, full, "PAID");
        s.bFullAfterFull = (await money(tx, bFull)).dep;
        await tx.$executeRawUnsafe(`UPDATE "Booking" SET "paymentStatus" = 'PAID' WHERE id = $1`, bFull);
        const dup = await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bFull, cents: 1000000 }));
        s.dupRejected = dup.code === "P0001" ? 1 : 0;
        s.bFull = (await money(tx, bFull)).dep;
        s.credit = await credit(tx, tp);
        // Revertir: vuelve al crédito y el turno baja.
        await reverse(tx, a1, "released");
        s.b1AfterRelease = (await money(tx, b1)).dep;
        s.creditAfterRelease = await credit(tx, tp);
        await allocate(tx, { chargeId: pay, programId: tp, bookingId: b3, cents: 500000 });
        // El pago del plan sale de PAID (reintegro / contracargo) con asignaciones vivas: el trigger del cobro recalcula
        // sus turnos (la verdad de la plata es el estado del cobro), aunque todavía no se revirtieron.
        await moveTo(tx, pay, "REFUNDED");
        s.b2AfterPayRefund = (await money(tx, b2)).dep;
        s.b3AfterPayRefund = (await money(tx, b3)).dep;
        s.creditAfterPayRefund = await credit(tx, tp);
        const drift = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM "Booking" WHERE "programId" = $1
              AND "onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total("tenantId", id)`,
          tp
        );
        s.drift = drift[0].n;
        return s;
      });
      expect(out).toEqual({
        untouchedAfterPay: 0,
        creditAfterPay: 3000000,
        b1: 1000000,
        b1Moved: 1,
        b2: 1000000,
        b2AfterSeñaRefund: 700000,
        bFullAfterFull: 0,
        dupRejected: 1,
        bFull: 0,
        credit: 1300000,
        b1AfterRelease: 0,
        creditAfterRelease: 2300000,
        b2AfterPayRefund: 0,
        b3AfterPayRefund: 0,
        creditAfterPayRefund: 0,
        drift: 0,
      });
    });
  }

  it("[PP-MIG2-6] sin asignaciones, booking_online_deposit_total = la fórmula de M26 (señas efectivas, imputadas incluidas)", async () => {
    const out = await inTx(db, async (tx) => {
      const src = await booking(tx, { status: "CANCELLED" });
      const dst = await booking(tx);
      const other = await booking(tx);
      const s1 = await paidCharge(tx, { bookingId: src, kind: "DEPOSIT", amountCents: 200000 });
      await paidCharge(tx, { bookingId: other, kind: "DEPOSIT", amountCents: 150000 });
      await paidCharge(tx, { bookingId: other, kind: "FULL", amountCents: 1000000 });
      await tx.$executeRawUnsafe(
        `UPDATE "OnlineCharge" SET "imputedBookingId" = $2, "imputedKind" = 'DEPOSIT', "imputedAt" = now() AT TIME ZONE 'UTC',
           "imputedByUserId" = 'test-user' WHERE id = $1`,
        s1,
        dst
      );
      return tx.$queryRawUnsafe<{ id: string; dep: number; m26: number; m28: number }[]>(
        `SELECT b.id, b."onlineDepositCents" AS dep,
                COALESCE((SELECT sum(c."amountCents") FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId"
                   AND ((c."bookingId" = b.id AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = b.id)
                   AND COALESCE(c."imputedKind", c.kind) = 'DEPOSIT' AND c.status = 'PAID'), 0)::int AS m26,
                booking_online_deposit_total(b."tenantId", b.id) AS m28
           FROM "Booking" b WHERE b.id = ANY($1::text[]) ORDER BY b.id`,
        [src, dst, other]
      );
    });
    for (const r of out) {
      expect(r.m28, r.id).toBe(r.m26);
      expect(r.dep, r.id).toBe(r.m26);
    }
    expect(out.map((r) => r.m28).sort((a, b) => a - b)).toEqual([0, 150000, 200000]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-7] RLS de OnlineChargeAllocation
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG2-7] kinesoft_app: otro consultorio no ve, no modifica ni inserta; sin GUC no ve nada; service ve todo", async () => {
    const out = await inTx(db, async (tx) => {
      const tp = await program(tx);
      const bk = await booking(tx, { programId: tp });
      const pay = await paidCharge(tx, { programId: tp });
      const id = await allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 1000 });
      const count = () =>
        tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "OnlineChargeAllocation" WHERE id = $1`, id).then((r) => r[0].n);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
      const service = await count();
      await tx.$executeRawUnsafe(`RESET ROLE`);
      await asApp(tx, A.tenantId);
      const own = await count();
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${B.tenantId}, true)`;
      const other = await count();
      const upd = await tx.$executeRawUnsafe(
        `UPDATE "OnlineChargeAllocation" SET "reversedAt" = now(), "reverseReason" = 'released' WHERE id = $1`,
        id
      );
      const insB = await attempt(tx, () => allocate(tx, { chargeId: pay, programId: tp, bookingId: bk, cents: 1 }));
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', '', true)`;
      const none = await count();
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${A.tenantId}, true)`;
      const stillLive = await tx.$queryRawUnsafe<{ r: Date | null }[]>(
        `SELECT "reversedAt" AS r FROM "OnlineChargeAllocation" WHERE id = $1`,
        id
      );
      return { service, own, other, upd, insB, none, stillLive: stillLive[0].r };
    });
    expect(out.service).toBe(1);
    expect(out.own).toBe(1);
    expect(out.other).toBe(0);
    expect(out.upd).toBe(0);
    // El guard corre antes del WITH CHECK y, con el GUC de B, no ve el turno de A (lo lee primero, orden del webhook):
    // P0001 (RLS + guard aíslan).
    expect(out.insB.code).toBe("P0001");
    expect(out.insB.message).toMatch(GUARD.notPlanBooking);
    expect(out.none).toBe(0);
    expect(out.stillLive).toBeNull();
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-8] Filas viejas intactas
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of ["owner", "kinesoft_app"] as const) {
    it(`[PP-MIG2-8] el código viejo escribe sin las columnas nuevas y ningún turno cambia su onlineDepositCents · ${mode}`, async () => {
      const out = await inTx(db, async (tx) => {
        const bk = await booking(tx);
        await as(tx, mode);
        // INSERT del código de prod previo (lib/payment-links-internal.ts): sin "programId".
        const id = `ppm2-old-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
             "bookingId", "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey",
             "createdAt", "updatedAt")
           VALUES ($1, $2, 'LINK', 'DEPOSIT', 'ACTIVE', $3, $4, $5, $6, 200000, 'ARS', 'Sesión', $7, 'test-user',
             (now() AT TIME ZONE 'UTC') + interval '1 day', $8, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`,
          id,
          A.tenantId,
          accountId,
          A.practitionerId,
          patientId,
          bk,
          randomBytes(16).toString("base64url"),
          `link:${randomUUID()}`
        );
        await moveTo(tx, id, "PAID");
        const tp = `ppm2-tp-old-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "TreatmentProgram" (id, "tenantId", "patientId", title, "startDate") VALUES ($1, $2, $3, 'Viejo', now())`,
          tp,
          A.tenantId,
          patientId
        );
        const [c] = await tx.$queryRawUnsafe<{ p: string | null }[]>(`SELECT "programId" AS p FROM "OnlineCharge" WHERE id = $1`, id);
        const [p] = await tx.$queryRawUnsafe<{ m: string | null }[]>(`SELECT "paymentMode" AS m FROM "TreatmentProgram" WHERE id = $1`, tp);
        const [b] = await tx.$queryRawUnsafe<{ d: number }[]>(`SELECT "onlineDepositCents" AS d FROM "Booking" WHERE id = $1`, bk);
        return { programId: c.p, paymentMode: p.m, dep: b.d };
      });
      expect(out).toEqual({ programId: null, paymentMode: null, dep: 200000 });
    });
  }

  it("[PP-MIG2-8] en toda la base: onlineDepositCents = booking_online_deposit_total y las filas existentes con las columnas nuevas en NULL / default", async () => {
    const [r] = await db.$queryRaw<{ drift: number; planCharges: number; plansWithMode: number; policiesNotDefault: number; allocations: number }[]>`
      SELECT (SELECT count(*) FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total(b."tenantId", b.id))::int AS drift,
             (SELECT count(*) FROM "OnlineCharge" WHERE "programId" IS NOT NULL)::int AS "planCharges",
             (SELECT count(*) FROM "TreatmentProgram" WHERE "paymentMode" IS NOT NULL)::int AS "plansWithMode",
             (SELECT count(*) FROM "BookingPaymentPolicy" WHERE "planPaymentMode" <> 'PER_BOOKING')::int AS "policiesNotDefault",
             (SELECT count(*) FROM "OnlineChargeAllocation")::int AS allocations`;
    expect(r).toEqual({ drift: 0, planCharges: 0, plansWithMode: 0, policiesNotDefault: 0, allocations: 0 });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-9] Borrar un turno con asignación
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG2-9] borrar un turno con una asignación (viva o revertida) da 23503 «OnlineChargeAllocation_…» (F13: deleteBooking)", async () => {
    const out = await inTx(db, async (tx) => {
      const tp = await program(tx);
      const live = await booking(tx, { programId: tp });
      const released = await booking(tx, { programId: tp });
      const pay = await paidCharge(tx, { programId: tp });
      await allocate(tx, { chargeId: pay, programId: tp, bookingId: live, cents: 1000 });
      const a = await allocate(tx, { chargeId: pay, programId: tp, bookingId: released, cents: 1000 });
      await reverse(tx, a, "released");
      return {
        live: await attempt(tx, () => tx.booking.delete({ where: { id: live } })),
        released: await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "Booking" WHERE id = $1`, released)),
        plan: await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "TreatmentProgram" WHERE id = $1`, tp)),
      };
    });
    expect(out.live.code).toMatch(/^(P2003|23503)$/);
    expect(out.live.message).toMatch(/OnlineChargeAllocation_/);
    expect(out.released.code).toBe("23503");
    expect(out.released.message).toMatch(/OnlineChargeAllocation_/);
    expect(out.plan.code).toBe("23503");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2-11] Carreras con dos conexiones (M-1)
  // ═══════════════════════════════════════════════════════════════════
  type Alloc = Parameters<typeof allocate>[1];
  type Outcome = { code: string; message: string; ms: number };

  /** Dos tx en conexiones distintas: la 1 asigna y retiene sus locks `holdMs`; la 2 arranca `delayMs` después. */
  // Dos clientes de UNA conexión cada uno, reusados por todas las carreras: abrir dos pools nuevos por carrera agotaba
  // las conexiones del Docker compartido («Can't reach database server»).
  let racers: [PrismaClient, PrismaClient] | null = null;
  const oneConnection = () => {
    const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "";
    return new PrismaClient({ datasources: { db: { url: `${url}${url.includes("?") ? "&" : "?"}connection_limit=1` } } });
  };
  afterAll(async () => {
    if (racers) await Promise.all(racers.map((c) => c.$disconnect()));
  });

  async function race(mode: Mode, first: Alloc, second: Alloc): Promise<[Outcome, Outcome]> {
    racers ??= [oneConnection(), oneConnection()];
    const [c1, c2] = racers;
    {
      await Promise.all([c1.$queryRaw`SELECT 1`, c2.$queryRaw`SELECT 1`]); // conexiones ya abiertas: la demora es la del lock
      const run = async (c: PrismaClient, a: Alloc, delayMs: number, holdMs: number): Promise<Outcome> => {
        await new Promise((r) => setTimeout(r, delayMs));
        const t0 = Date.now();
        try {
          await c.$transaction(
            async (tx) => {
              await as(tx, mode);
              await allocate(tx, a);
              if (holdMs) await tx.$queryRawUnsafe(`SELECT 1 AS x FROM pg_sleep(${holdMs / 1000})`);
            },
            { timeout: 20_000 }
          );
          return { code: "OK", message: "", ms: Date.now() - t0 };
        } catch (e) {
          return { ...codeOf(e), ms: Date.now() - t0 };
        }
      };
      return await Promise.all([run(c1, first, 0, 800), run(c2, second, 250, 0)]);
    }
  }

  /** Fixture COMITEADO (la otra conexión lo tiene que ver): plan, 2 turnos y un pago del plan PAID de `amount`. */
  async function committedPlan(amount: number) {
    const tx = db as unknown as Tx;
    const tp = await program(tx);
    const b1 = await booking(tx, { programId: tp });
    const b2 = await booking(tx, { programId: tp });
    const pay = await paidCharge(tx, { programId: tp, amountCents: amount });
    return { tp, b1, b2, pay };
  }

  const committedState = async (bookingIds: string[], chargeId: string) => {
    const [r] = await db.$queryRawUnsafe<{ n: number; drift: number; deps: number[] }[]>(
      `SELECT (SELECT count(*) FROM "OnlineChargeAllocation" WHERE "chargeId" = $2 AND "reversedAt" IS NULL)::int AS n,
              (SELECT count(*) FROM "Booking" b WHERE b.id = ANY($1::text[])
                  AND b."onlineDepositCents" IS DISTINCT FROM booking_online_deposit_total(b."tenantId", b.id))::int AS drift,
              (SELECT array_agg("onlineDepositCents" ORDER BY id) FROM "Booking" WHERE id = ANY($1::text[])) AS deps`,
      bookingIds,
      chargeId
    );
    return r;
  };

  for (const mode of MODES) {
    it(`[PP-MIG2-11] mismo cobro, turnos distintos: la segunda espera el cobro y da P0001 de tope del cobro · ${mode}`, async () => {
      const f = await committedPlan(1000000);
      const [r1, r2] = await race(
        mode,
        { chargeId: f.pay, programId: f.tp, bookingId: f.b1, cents: 700000 },
        { chargeId: f.pay, programId: f.tp, bookingId: f.b2, cents: 700000 }
      );
      expect(r1.code, r1.message).toBe("OK");
      expect(r2.code, r2.message).toBe("P0001");
      expect(r2.message).toMatch(GUARD.overCharge);
      // Esperó el FOR UPDATE del cobro (sin él, las dos sumaban 0 usado y entraban las dos: 1.400.000 de 1.000.000).
      expect(r2.ms).toBeGreaterThan(300);
      const st = await committedState([f.b1, f.b2], f.pay);
      expect(st.n).toBe(1);
      expect(st.drift).toBe(0);
    });

    it(`[PP-MIG2-11] mismo turno: entra lo que cabe, la segunda espera el turno y nunca hay drift · ${mode}`, async () => {
      // Caben las dos (400.000 + 400.000 ≤ 1.000.000): la segunda ve la primera al sumar y el total queda bien.
      const f = await committedPlan(3000000);
      const [a1, a2] = await race(
        mode,
        { chargeId: f.pay, programId: f.tp, bookingId: f.b1, cents: 400000 },
        { chargeId: f.pay, programId: f.tp, bookingId: f.b1, cents: 400000 }
      );
      expect([a1.code, a2.code]).toEqual(["OK", "OK"]);
      expect(a2.ms).toBeGreaterThan(300);
      const s1 = await committedState([f.b1], f.pay);
      expect(s1).toMatchObject({ n: 2, drift: 0, deps: [800000] });
      // No caben las dos (600.000 + 600.000 > 1.000.000): la segunda da P0001 de tope del turno.
      const [b1, b2] = await race(
        mode,
        { chargeId: f.pay, programId: f.tp, bookingId: f.b2, cents: 600000 },
        { chargeId: f.pay, programId: f.tp, bookingId: f.b2, cents: 600000 }
      );
      expect(b1.code, b1.message).toBe("OK");
      expect(b2.code, b2.message).toBe("P0001");
      expect(b2.message).toMatch(GUARD.overBooking);
      const s2 = await committedState([f.b1, f.b2], f.pay);
      expect(s2.n).toBe(3);
      expect(s2.drift).toBe(0);
      expect([...s2.deps].sort((x, y) => x - y)).toEqual([600000, 800000]);
    });
  }
});

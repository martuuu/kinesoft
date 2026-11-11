/**
 * M26 `20261110120000_cf5_cobros_imputacion` · CF5 (10-nov), sesión MIG (MON-W0, sola). Diseño: `cf5-design-mon.md` §2.
 *
 * Qué se prueba (molde cf4-mig / tpm-m18; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada
 * caso de [CF5-MIG2]/[CF5-MIG3] se repite como owner —lo que corre en prod con BYPASSRLS— y como `kinesoft_app` con
 * `asApp` —RLS aplicado—). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma.
 *   [CF5-MIG1] Formas: las 4 columnas imputed*, el CHECK de imputación y el de anulación (definición exacta), las 2 FK
 *              (simple + compuesta con tenant y paciente), el índice parcial, el trigger `AFTER UPDATE OF status,
 *              "imputedBookingId"` y las 2 funciones INVOKER con search_path fijo.
 *   [CF5-MIG2] El guard rechaza: imputar un cobro que no está PAID, cambiar el estado en el mismo UPDATE, un destino de
 *              otro profesional, un destino CANCELLED, un origen vivo y una segunda imputación (ni cambiarla ni
 *              borrarla). Un cobro nace sin imputar. El CHECK frena una imputación a medias o con efecto FREE.
 *   [CF5-MIG3] Trigger de la seña: una seña imputada sale del origen y llega al destino; un FULL imputado parcial
 *              (DEPOSIT) suma al destino; un FULL exacto no toca la seña del destino; reintegrar el cobro imputado la
 *              descuenta del destino; sin imputación da lo mismo que la fórmula de M18 sobre el mismo fixture.
 *   [CF5-MIG4] El CHECK de anulación acepta `slot_blocked` y sigue rechazando cualquier otro motivo.
 *   [CF5-MIG5] Un destino de OTRO paciente: el guard lo frena primero (P0001) y, sin el guard, la FK compuesta da 23503;
 *              borrar el turno destino de una imputación falla con P2003 `OnlineCharge_…`, el caso que ya maneja
 *              `deleteBooking` (lib/bookings.ts, «has-online-charge»).
 *   ([CF5-MIG6] `--pre`/`--post` de M26 viven en `tests/integration/inf-prod-precheck.test.ts`.)
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`): OnlineCharge no se borra nunca (guard) y un error aborta
 * la tx. La cuenta de MP, el segundo profesional y los pacientes se crean comiteados y se van con `cleanup`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, constraintDefs, inTx, partialIndexes } from "@/tests/helpers/migration-sql";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app";
const MODES: readonly Mode[] = ["owner", "kinesoft_app"];
type BookingStatus = "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";
type ChargeStatus = "ACTIVE" | "AUTHORIZED" | "PAID" | "REFUNDED" | "EXPIRED" | "CANCELLED";

/** Mensajes del guard de M26 (el texto es contrato: la app los mapea a copy en IMP). */
const GUARD = {
  notPaid: /solo se imputa un cobro pagado y sin cambiarle el estado/,
  target: /no es un turno vivo del mismo profesional y paciente/,
  sourceLive: /el turno de origen sigue vivo/,
  once: /la imputación ya se registró/,
  insert: /nace ACTIVE, sin preferencia, anulación, reintegro ni imputación/,
};

describe.skipIf(!RUN)("M26 cf5_cobros_imputacion", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  /** Otro profesional del mismo consultorio (destino «de otro profesional»). */
  let otherPractitionerId: string;
  /** Paciente de los cobros y un segundo paciente (destino «de otro paciente»). */
  let patientId: string;
  let otherPatientId: string;
  /** Cuenta del consultorio (practitionerId NULL): sirve para los dos profesionales (guard de INSERT de M18). */
  let accountId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    otherPractitionerId = (await addPractitioner(db, A)).practitionerId;
    patientId = await addPatient(db, A);
    otherPatientId = await addPatient(db, A);
    accountId = `cf5mig-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${accountId}, ${A.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, false, 'ACTIVE'::"MpAccountStatus", 'test-user',
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  });
  afterAll(async () => {
    await A?.cleanup();
    await db.$disconnect();
  });

  // ─── fixtures dentro de la tx (se van con el ROLLBACK) ───────────────────────────────────────────────────────

  let bookingSeq = 0;
  async function booking(
    tx: Tx,
    o: { status?: BookingStatus; practitionerId?: string; patientId?: string } = {}
  ): Promise<string> {
    const b = await tx.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId: o.patientId ?? patientId,
        practitionerId: o.practitionerId ?? A.practitionerId,
        serviceId: A.serviceId,
        // Un minuto distinto por llamada: dos turnos en el mismo milisegundo chocaban con el único (tenant, paciente, instante).
        scheduledFor: new Date(Date.now() + 3 * 86_400_000 + ++bookingSeq * 60_000),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: `cf5mig-${randomUUID()}`,
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro como lo crea la app (ACTIVE, sin preferencia). LINK por defecto: varios por turno si no están vivos a la vez. */
  async function charge(
    tx: Tx,
    o: { bookingId: string | null; kind?: "FULL" | "DEPOSIT" | "FREE"; amountCents?: number; origin?: "TURNERO" | "LINK"; practitionerId?: string }
  ): Promise<string> {
    const id = `cf5mig-oc-${uniqueSuffix()}`;
    const origin = o.origin ?? "LINK";
    const link = origin === "LINK";
    await tx.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${id}, ${A.tenantId}, ${origin}::"OnlineChargeOrigin", ${o.kind ?? (o.bookingId ? "DEPOSIT" : "FREE")}::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${accountId}, ${o.practitionerId ?? A.practitionerId}, ${patientId}, ${o.bookingId},
        ${o.amountCents ?? 2000}, 'ARS', ${link ? "Sesión" : null}, ${link ? randomBytes(16).toString("base64url") : null},
        ${link ? "test-user" : null}, (now() AT TIME ZONE 'UTC') + interval '1 day',
        ${`${origin.toLowerCase()}:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    return id;
  }

  /** Lleva el cobro a `to` con los campos que pide cada estado (molde `moveTo` de tpm-m18). */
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

  /** Cobro PAID sobre `bookingId` (o libre con null). */
  async function paidCharge(tx: Tx, o: Parameters<typeof charge>[1]): Promise<string> {
    const id = await charge(tx, o);
    await moveTo(tx, id, "PAID");
    return id;
  }

  /** La imputación como la va a escribir IMP (una sola sentencia, sin tocar el estado). */
  function impute(tx: Tx, chargeId: string, targetBookingId: string | null, kind: "FULL" | "DEPOSIT" | "FREE" | null = "DEPOSIT") {
    return tx.$executeRawUnsafe(
      `UPDATE "OnlineCharge" SET "imputedBookingId" = $1, "imputedKind" = $2::"OnlineChargeKind",
         "imputedAt" = CASE WHEN $1::text IS NULL THEN NULL ELSE now() AT TIME ZONE 'UTC' END,
         "imputedByUserId" = CASE WHEN $1::text IS NULL THEN NULL ELSE 'test-user' END,
         "updatedAt" = now() AT TIME ZONE 'UTC'
       WHERE id = $3`,
      targetBookingId,
      kind,
      chargeId
    );
  }

  const money = async (tx: Tx, bookingId: string) =>
    (
      await tx.$queryRaw<{ dep: number; upd: Date }[]>`
        SELECT "onlineDepositCents" AS dep, "updatedAt" AS upd FROM "Booking" WHERE id = ${bookingId}`
    )[0];

  /** La fórmula de M18 (sin imputación): suma de señas PAID con ese bookingId. */
  const m18Deposit = async (tx: Tx, bookingId: string) =>
    (
      await tx.$queryRaw<{ n: number }[]>`
        SELECT COALESCE(sum("amountCents"), 0)::int AS n FROM "OnlineCharge"
         WHERE "tenantId" = ${A.tenantId} AND "bookingId" = ${bookingId} AND kind = 'DEPOSIT' AND status = 'PAID'`
    )[0].n;

  /** Owner = prod (BYPASSRLS); kinesoft_app = la app con RLS. El fixture lo arma el owner, el write a probar va en `mode`. */
  async function as(tx: Tx, mode: Mode) {
    if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CF5-MIG1] Formas
  // ═══════════════════════════════════════════════════════════════════
  it("[CF5-MIG1] columnas imputed*, CHECKs, FKs e índice parcial con su definición exacta", async () => {
    expect(await columns(db, "OnlineCharge", ["imputedBookingId", "imputedKind", "imputedAt", "imputedByUserId"])).toEqual({
      imputedBookingId: "text YES",
      imputedKind: "OnlineChargeKind YES",
      imputedAt: "timestamp YES",
      imputedByUserId: "text YES",
    });
    const [prec] = await db.$queryRaw<{ p: number }[]>`
      SELECT datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'OnlineCharge' AND column_name = 'imputedAt'`;
    expect(prec.p).toBe(3);

    const checks = await constraintDefs(db, ["OnlineCharge"], "c");
    expect(checks.OnlineCharge_imputation_check).toBe(
      `CHECK (COALESCE(((("imputedBookingId" IS NULL) AND ("imputedKind" IS NULL) AND ("imputedAt" IS NULL) AND ("imputedByUserId" IS NULL)) OR ` +
        `(("imputedBookingId" IS NOT NULL) AND ("imputedKind" = ANY (ARRAY['FULL'::"OnlineChargeKind", 'DEPOSIT'::"OnlineChargeKind"])) AND ` +
        `("imputedAt" IS NOT NULL) AND ("imputedByUserId" IS NOT NULL) AND (status = ANY (ARRAY['PAID'::"OnlineChargeStatus", 'REFUNDED'::"OnlineChargeStatus"])) AND ` +
        `("imputedBookingId" IS DISTINCT FROM "bookingId"))), false))`
    );
    expect(checks.OnlineCharge_cancel_check).toBe(
      `CHECK (COALESCE(((("cancelledAt" IS NULL) AND ("cancelledByUserId" IS NULL) AND ("cancelReason" IS NULL) AND (status <> 'CANCELLED'::"OnlineChargeStatus")) OR ` +
        `(("cancelledAt" IS NOT NULL) AND ("cancelReason" = ANY (ARRAY['manual'::text, 'collected'::text, 'preference_failed'::text, ` +
        `'account_disconnected'::text, 'booking_cancelled'::text, 'slot_blocked'::text])))), false))`
    );
    const conv = await db.$queryRaw<{ conname: string; v: boolean }[]>`
      SELECT conname, convalidated AS v FROM pg_constraint
       WHERE conname IN ('OnlineCharge_imputation_check', 'OnlineCharge_cancel_check',
                         'OnlineCharge_imputedBookingId_fkey', 'OnlineCharge_imputed_booking_tenant_patient_fkey')
       ORDER BY conname`;
    expect(conv.every((c) => c.v)).toBe(true);
    expect(conv).toHaveLength(4);

    const fks = await constraintDefs(db, ["OnlineCharge"], "f");
    expect(fks.OnlineCharge_imputedBookingId_fkey).toBe(`FOREIGN KEY ("imputedBookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`);
    expect(fks.OnlineCharge_imputed_booking_tenant_patient_fkey).toBe(
      `FOREIGN KEY ("imputedBookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`
    );
    // Las de M18 siguen iguales (el par de "bookingId").
    expect(fks.OnlineCharge_bookingId_fkey).toBe(`FOREIGN KEY ("bookingId") REFERENCES "Booking"(id) ON DELETE RESTRICT`);
    expect(fks.OnlineCharge_booking_tenant_patient_fkey).toBe(
      `FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"(id, "tenantId", "patientId") ON DELETE RESTRICT`
    );

    const idx = await partialIndexes(db, ["OnlineCharge"]);
    expect(idx.OnlineCharge_imputedBookingId_idx).toBe(`("imputedBookingId") WHERE ("imputedBookingId" IS NOT NULL)`);
  });

  it("[CF5-MIG1] trigger AFTER UPDATE OF status, \"imputedBookingId\"; funciones INVOKER con search_path fijo", async () => {
    const trg = await db.$queryRaw<{ tgname: string; def: string }[]>`
      SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger
       WHERE NOT tgisinternal AND tgrelid = '"OnlineCharge"'::regclass ORDER BY tgname`;
    expect(trg.map((t) => t.tgname)).toEqual(["OnlineCharge_guard", "OnlineCharge_no_truncate", "OnlineCharge_sync_booking"]);
    const def = Object.fromEntries(trg.map((t) => [t.tgname, t.def]));
    expect(def.OnlineCharge_sync_booking).toBe(
      `CREATE TRIGGER "OnlineCharge_sync_booking" AFTER UPDATE OF status, "imputedBookingId" ON public."OnlineCharge" ` +
        `FOR EACH ROW EXECUTE FUNCTION online_charge_sync_booking()`
    );
    expect(def.OnlineCharge_guard).toMatch(
      /BEFORE INSERT OR DELETE OR UPDATE ON public\."OnlineCharge" FOR EACH ROW EXECUTE FUNCTION online_charge_guard\(\)/
    );
    const fns = await db.$queryRaw<{ proname: string; cfg: string[] | null; secdef: boolean; src: string }[]>`
      SELECT proname, proconfig AS cfg, prosecdef AS secdef, prosrc AS src FROM pg_proc
       WHERE proname IN ('online_charge_guard', 'online_charge_sync_booking') ORDER BY proname`;
    expect(fns.map(({ proname, cfg, secdef }) => ({ proname, cfg, secdef }))).toEqual([
      { proname: "online_charge_guard", cfg: ["search_path=pg_catalog, public"], secdef: false },
      { proname: "online_charge_sync_booking", cfg: ["search_path=pg_catalog, public"], secdef: false },
    ]);
    // Sin FOR SHARE/UPDATE en el guard (con RLS exigiría policy de UPDATE en MpAccount: cabecera de M18).
    expect(fns[0].src.replace(/--[^\n]*/g, "")).not.toMatch(/FOR (SHARE|UPDATE)/);
    // PP M28: la escritura de la seña pasó a booking_resync_online_deposit() (una sola fórmula para señas y asignaciones
    // del plan); online_charge_sync_booking() la llama y es ahí donde vive el clock_timestamp().
    expect(fns[1].src).toMatch(/booking_resync_online_deposit\(/);
    const [resync] = await db.$queryRaw<{ src: string }[]>`SELECT prosrc AS src FROM pg_proc WHERE proname = 'booking_resync_online_deposit'`;
    expect(resync.src).toMatch(/clock_timestamp\(\)/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF5-MIG2] Guard de imputación
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of MODES) {
    it(`[CF5-MIG2] (${mode}) el guard rechaza lo que no es una imputación válida y deja pasar la válida, una vez`, async () => {
      const r = await inTx(db, async (tx) => {
        const src = await booking(tx, { status: "CANCELLED" });
        const live = await booking(tx, { status: "CONFIRMED" });
        const target = await booking(tx, { status: "CONFIRMED" });
        const target2 = await booking(tx, { status: "COMPLETED" });
        const cancelledTarget = await booking(tx, { status: "CANCELLED" });
        const otherProTarget = await booking(tx, { status: "CONFIRMED", practitionerId: otherPractitionerId });
        // Un link vivo por turno (único parcial de M18): el ACTIVE va como turnero y los links se crean de a uno.
        const active = await charge(tx, { bookingId: src, kind: "FULL", origin: "TURNERO" });
        const refunded = await charge(tx, { bookingId: src, kind: "DEPOSIT" });
        await moveTo(tx, refunded, "PAID");
        await moveTo(tx, refunded, "REFUNDED");
        const paid = await paidCharge(tx, { bookingId: src, kind: "FULL", amountCents: 5000 });
        const paidLive = await paidCharge(tx, { bookingId: live, kind: "DEPOSIT" });
        const free = await paidCharge(tx, { bookingId: null, kind: "FREE", amountCents: 1500 });
        await as(tx, mode);

        const out: Record<string, { code: string; message: string }> = {};
        // Solo un cobro PAID (ni ACTIVE ni REFUNDED: el CHECK permite REFUNDED, el guard no).
        out.active = await attempt(tx, () => impute(tx, active, target));
        out.refunded = await attempt(tx, () => impute(tx, refunded, target));
        // Imputar y reintegrar en el mismo UPDATE: no (el reintegro va en su propio paso, después).
        out.sameUpdateStatus = await attempt(
          tx,
          () => tx.$executeRawUnsafe(
            `UPDATE "OnlineCharge" SET status = 'REFUNDED', "mpStatus" = 'refunded', "refundedAt" = now() AT TIME ZONE 'UTC',
               "imputedBookingId" = $1, "imputedKind" = 'DEPOSIT', "imputedAt" = now() AT TIME ZONE 'UTC', "imputedByUserId" = 'test-user'
             WHERE id = $2`,
            target,
            paid
          )
        );
        // Destino: mismo profesional (D-CF5-3) y vivo (CONFIRMED/COMPLETED).
        out.otherPro = await attempt(tx, () => impute(tx, paid, otherProTarget));
        out.cancelledTarget = await attempt(tx, () => impute(tx, paid, cancelledTarget));
        // Origen vivo: el pago de un turno vigente no se mueve.
        out.sourceLive = await attempt(tx, () => impute(tx, paidLive, target));
        // La válida (FULL parcial → DEPOSIT) y un link libre sin turno (origen NULL).
        out.ok = await attempt(tx, () => impute(tx, paid, target, "DEPOSIT"));
        out.freeOk = await attempt(tx, () => impute(tx, free, target2, "FULL"));
        // Una vez: ni a otro turno, ni cambiar el efecto, ni des-imputar.
        out.again = await attempt(tx, () => impute(tx, paid, target2, "DEPOSIT"));
        out.kindChange = await attempt(tx, () => impute(tx, paid, target, "FULL"));
        out.clear = await attempt(tx, () => impute(tx, paid, null, null));
        // Reintegrar DESPUÉS de imputar sí (PAID → REFUNDED sin tocar la imputación; el CHECK admite REFUNDED).
        out.refundAfter = await attempt(tx, () => moveTo(tx, paid, "REFUNDED"));
        // INSERT ya imputado: rechazado (nace sin imputar).
        out.insertImputed = await attempt(
          tx,
          () => tx.$executeRaw`
            INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
              "amountCents", "expiresAt", "idempotencyKey", "imputedBookingId", "imputedKind", "imputedAt", "imputedByUserId", "updatedAt")
            VALUES (${`cf5mig-oc-${uniqueSuffix()}`}, ${A.tenantId}, 'TURNERO', 'DEPOSIT', 'ACTIVE', ${accountId}, ${A.practitionerId},
              ${patientId}, ${src}, 1000, (now() AT TIME ZONE 'UTC') + interval '1 day', ${`turnero:${randomUUID()}`},
              ${target}, 'DEPOSIT', now() AT TIME ZONE 'UTC', 'test-user', now() AT TIME ZONE 'UTC')`
        );
        const [row] = await tx.$queryRaw<{ ib: string; ik: string; st: string }[]>`
          SELECT "imputedBookingId" AS ib, "imputedKind"::text AS ik, status::text AS st FROM "OnlineCharge" WHERE id = ${paid}`;
        return { out, row, target };
      });
      const { out } = r;
      for (const k of ["active", "refunded", "sameUpdateStatus"] as const) {
        expect(out[k].code, k).toBe("P0001");
        expect(out[k].message, k).toMatch(GUARD.notPaid);
      }
      for (const k of ["otherPro", "cancelledTarget"] as const) {
        expect(out[k].code, k).toBe("P0001");
        expect(out[k].message, k).toMatch(GUARD.target);
      }
      expect(out.sourceLive.code).toBe("P0001");
      expect(out.sourceLive.message).toMatch(GUARD.sourceLive);
      expect(out.ok.code).toBe("OK");
      expect(out.freeOk.code).toBe("OK");
      for (const k of ["again", "kindChange", "clear"] as const) {
        expect(out[k].code, k).toBe("P0001");
        expect(out[k].message, k).toMatch(GUARD.once);
      }
      expect(out.refundAfter.code).toBe("OK");
      expect(out.insertImputed.code).toBe("P0001");
      expect(out.insertImputed.message).toMatch(GUARD.insert);
      expect(r.row).toEqual({ ib: r.target, ik: "DEPOSIT", st: "REFUNDED" });
    });

    it(`[CF5-MIG2] (${mode}) el CHECK de imputación frena una imputación a medias o con efecto FREE (23514)`, async () => {
      const out = await inTx(db, async (tx) => {
        const src = await booking(tx, { status: "NO_SHOW" });
        const target = await booking(tx);
        const paid = await paidCharge(tx, { bookingId: src, kind: "DEPOSIT" });
        await as(tx, mode);
        return {
          noKind: await attempt(tx, () =>
            tx.$executeRaw`UPDATE "OnlineCharge" SET "imputedBookingId" = ${target}, "imputedAt" = now() AT TIME ZONE 'UTC',
              "imputedByUserId" = 'test-user' WHERE id = ${paid}`
          ),
          noUser: await attempt(tx, () =>
            tx.$executeRaw`UPDATE "OnlineCharge" SET "imputedBookingId" = ${target}, "imputedKind" = 'FULL',
              "imputedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${paid}`
          ),
          free: await attempt(tx, () => impute(tx, paid, target, "FREE")),
          // Un cobro sin imputar no puede llevar restos de una (imputedAt suelto).
          stray: await attempt(tx, () => tx.$executeRaw`UPDATE "OnlineCharge" SET "imputedAt" = now() AT TIME ZONE 'UTC' WHERE id = ${paid}`),
          ok: await attempt(tx, () => impute(tx, paid, target, "FULL")),
        };
      });
      for (const k of ["noKind", "noUser", "free", "stray"] as const) {
        expect(out[k].code, k).toBe("23514");
        expect(out[k].message, k).toMatch(/OnlineCharge_imputation_check/);
      }
      expect(out.ok.code).toBe("OK");
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CF5-MIG3] Trigger de la seña (turno y efecto EFECTIVOS)
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of MODES) {
    it(`[CF5-MIG3] (${mode}) seña imputada: sale del origen y llega al destino; reintegrarla la descuenta del destino`, async () => {
      const r = await inTx(db, async (tx) => {
        const src = await booking(tx, { status: "CANCELLED" });
        const target = await booking(tx);
        const sena = await paidCharge(tx, { bookingId: src, kind: "DEPOSIT", amountCents: 2000, origin: "TURNERO" });
        const before = { src: await money(tx, src), target: await money(tx, target) };
        await as(tx, mode);
        await impute(tx, sena, target, "DEPOSIT");
        const after = { src: await money(tx, src), target: await money(tx, target) };
        await moveTo(tx, sena, "REFUNDED");
        const refunded = { src: await money(tx, src), target: await money(tx, target) };
        return { before, after, refunded };
      });
      expect([r.before.src.dep, r.before.target.dep]).toEqual([2000, 0]);
      expect([r.after.src.dep, r.after.target.dep]).toEqual([0, 2000]);
      // Los dos turnos cambian de versión (el lock optimista del drawer ve el cambio).
      expect(r.after.target.upd.getTime()).toBeGreaterThan(r.before.target.upd.getTime());
      expect(r.after.src.upd.getTime()).toBeGreaterThan(r.before.src.upd.getTime());
      expect([r.refunded.src.dep, r.refunded.target.dep]).toEqual([0, 0]);
    });

    it(`[CF5-MIG3] (${mode}) FULL parcial (DEPOSIT) suma a la seña del destino; FULL exacto no la toca`, async () => {
      const r = await inTx(db, async (tx) => {
        const src = await booking(tx, { status: "NO_SHOW" });
        const target = await booking(tx);
        // El destino ya tiene su propia seña del turnero.
        await paidCharge(tx, { bookingId: target, kind: "DEPOSIT", amountCents: 1000, origin: "TURNERO" });
        const fullPartial = await paidCharge(tx, { bookingId: src, kind: "FULL", amountCents: 3000 });
        const fullExact = await paidCharge(tx, { bookingId: src, kind: "FULL", amountCents: 5000 });
        const senaAsFull = await paidCharge(tx, { bookingId: src, kind: "DEPOSIT", amountCents: 700 });
        const target2 = await booking(tx, { status: "COMPLETED" });
        const target3 = await booking(tx);
        const start = { src: await money(tx, src), target: await money(tx, target), target2: await money(tx, target2) };
        await as(tx, mode);
        await impute(tx, fullPartial, target, "DEPOSIT");
        const partial = await money(tx, target);
        await impute(tx, fullExact, target2, "FULL");
        const exact = await money(tx, target2);
        // Una seña imputada como FULL (cubre exacto lo que faltaba): sale del origen y NO suma en el destino.
        await impute(tx, senaAsFull, target3, "FULL");
        return { start, partial, exact, srcEnd: await money(tx, src), target3: await money(tx, target3) };
      });
      expect(r.start.target.dep).toBe(1000);
      expect(r.start.src.dep).toBe(700);
      expect(r.partial.dep).toBe(4000);
      expect(r.exact).toEqual(r.start.target2); // ni la seña ni la versión
      expect(r.srcEnd.dep).toBe(0);
      expect(r.target3.dep).toBe(0);
    });

    it(`[CF5-MIG3] (${mode}) sin imputación, onlineDepositCents = la fórmula de M18 paso a paso`, async () => {
      const r = await inTx(db, async (tx) => {
        const b = await booking(tx);
        await as(tx, mode);
        const steps: [string, number, number][] = [];
        const snap = async (label: string) => steps.push([label, (await money(tx, b)).dep, await m18Deposit(tx, b)]);
        const s1 = await charge(tx, { bookingId: b, kind: "DEPOSIT", amountCents: 1000, origin: "TURNERO" });
        await moveTo(tx, s1, "PAID");
        await snap("seña turnero PAID");
        const s2 = await paidCharge(tx, { bookingId: b, kind: "DEPOSIT", amountCents: 700 });
        await snap("seña link PAID");
        await paidCharge(tx, { bookingId: b, kind: "FULL", amountCents: 3000 });
        await snap("FULL PAID");
        const expired = await charge(tx, { bookingId: b, kind: "DEPOSIT", amountCents: 900 });
        await moveTo(tx, expired, "EXPIRED");
        await snap("seña EXPIRED");
        await moveTo(tx, s2, "REFUNDED");
        await snap("seña link REFUNDED");
        // Un link libre (sin turno) PAID no escribe ningún turno ni tira.
        await paidCharge(tx, { bookingId: null, kind: "FREE", amountCents: 1500 });
        await snap("libre PAID");
        return steps;
      });
      for (const [label, got, m18] of r) expect(got, label).toBe(m18);
      expect(r.map(([, got]) => got)).toEqual([1000, 1700, 1700, 1700, 1000, 1000]);
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CF5-MIG4] Motivo de anulación slot_blocked
  // ═══════════════════════════════════════════════════════════════════
  it("[CF5-MIG4] el CHECK de anulación acepta slot_blocked (como owner y como kinesoft_app) y rechaza otros motivos", async () => {
    const out = await inTx(db, async (tx) => {
      const b = await booking(tx, { status: "PENDING" });
      const c1 = await charge(tx, { bookingId: b, kind: "DEPOSIT", origin: "TURNERO" });
      const b2 = await booking(tx, { status: "PENDING" });
      const c2 = await charge(tx, { bookingId: b2, kind: "DEPOSIT", origin: "TURNERO" });
      const cancel = (id: string, reason: string) =>
        tx.$executeRaw`UPDATE "OnlineCharge" SET status = 'CANCELLED', "cancelledAt" = now() AT TIME ZONE 'UTC', "cancelReason" = ${reason}
          WHERE id = ${id}`;
      const bad = await attempt(tx, () => cancel(c1, "blocked"));
      const owner = await attempt(tx, () => cancel(c1, "slot_blocked"));
      await asApp(tx, A.tenantId);
      const app = await attempt(tx, () => cancel(c2, "slot_blocked"));
      return { bad, owner, app };
    });
    expect(out.bad.code).toBe("23514");
    expect(out.bad.message).toMatch(/OnlineCharge_cancel_check/);
    expect(out.owner.code).toBe("OK");
    expect(out.app.code).toBe("OK");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF5-MIG5] FK compuesta y borrado del destino
  // ═══════════════════════════════════════════════════════════════════
  it("[CF5-MIG5] destino de otro paciente: el guard lo frena (P0001); sin el guard, la FK compuesta da 23503", async () => {
    const out = await inTx(db, async (tx) => {
      const src = await booking(tx, { status: "CANCELLED" });
      const otherPatientTarget = await booking(tx, { patientId: otherPatientId });
      const paid = await paidCharge(tx, { bookingId: src, kind: "FULL" });
      const guarded = await attempt(tx, () => impute(tx, paid, otherPatientTarget, "DEPOSIT"));
      // La FK es el respaldo si el guard se pisara (o lo saltea un modo réplica mal usado): se prueba con el guard
      // apagado SOLO en esta tx (ROLLBACK lo vuelve a prender). DISABLE TRIGGER exige ser dueño: corre como owner.
      await tx.$executeRawUnsafe(`ALTER TABLE "OnlineCharge" DISABLE TRIGGER "OnlineCharge_guard"`);
      const fk = await attempt(tx, () => impute(tx, paid, otherPatientTarget, "DEPOSIT"));
      return { guarded, fk };
    });
    expect(out.guarded.code).toBe("P0001");
    expect(out.guarded.message).toMatch(GUARD.target);
    expect(out.fk.code).toBe("23503");
    expect(out.fk.message).toMatch(/OnlineCharge_imputed_booking_tenant_patient_fkey/);
  });

  it("[CF5-MIG5] borrar el turno destino de una imputación da P2003 «OnlineCharge_…» (lo que maneja deleteBooking)", async () => {
    const err = await inTx(db, async (tx) => {
      const src = await booking(tx, { status: "CANCELLED" });
      const target = await booking(tx);
      const paid = await paidCharge(tx, { bookingId: src, kind: "DEPOSIT" });
      await impute(tx, paid, target, "DEPOSIT");
      await tx.$executeRawUnsafe(`SAVEPOINT cf5mig_del`);
      try {
        await tx.booking.delete({ where: { id: target } });
        return null;
      } catch (e) {
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT cf5mig_del`);
        return e;
      }
    });
    expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    const e = err as Prisma.PrismaClientKnownRequestError;
    expect(e.code).toBe("P2003");
    // El mismo predicado que `deleteBooking` (lib/bookings.ts, rama «has-online-charge»).
    expect(String((e.meta as { field_name?: unknown } | undefined)?.field_name ?? e.message)).toContain("OnlineCharge_");
  });

  it("[CF5-MIG5] deleteTenantDeep se lleva un cobro imputado COMITEADO (el teardown de la suite sigue andando)", async () => {
    const B = await createEphemeralTenant(db);
    let cleaned = false;
    try {
      const pB = await addPatient(db, B);
      const acc = `cf5mig-acc-${uniqueSuffix()}`;
      await db.$executeRaw`
        INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
          status, "connectedByUserId", "connectedAt", "updatedAt")
        VALUES (${acc}, ${B.tenantId}, NULL, 'CLINIC'::"MpAccountKind", '123456789', false, ${randomBytes(16).toString("base64url")},
          false, 'ACTIVE'::"MpAccountStatus", 'test-user', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
      const mk = (status: BookingStatus) =>
        db.booking.create({
          data: {
            tenantId: B.tenantId, patientId: pB, practitionerId: B.practitionerId, serviceId: B.serviceId, status,
            scheduledFor: new Date(Date.now() + 86_400_000), durationMin: 45, idempotencyKey: `cf5mig-${randomUUID()}`,
          },
          select: { id: true },
        });
      const src = (await mk("CANCELLED")).id;
      const target = (await mk("CONFIRMED")).id;
      const id = `cf5mig-oc-${uniqueSuffix()}`;
      await db.$executeRaw`
        INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
          "amountCents", "expiresAt", "idempotencyKey", "updatedAt")
        VALUES (${id}, ${B.tenantId}, 'TURNERO', 'DEPOSIT', 'ACTIVE', ${acc}, ${B.practitionerId}, ${pB}, ${src}, 1000,
          (now() AT TIME ZONE 'UTC') + interval '1 day', ${`turnero:${randomUUID()}`}, now() AT TIME ZONE 'UTC')`;
      await db.$executeRaw`
        UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = '777', "paidAmountCents" = 1000, "mpStatus" = 'approved',
          "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC' WHERE id = ${id}`;
      await db.$executeRaw`
        UPDATE "OnlineCharge" SET "imputedBookingId" = ${target}, "imputedKind" = 'DEPOSIT', "imputedAt" = now() AT TIME ZONE 'UTC',
          "imputedByUserId" = 'test-user' WHERE id = ${id}`;
      const [dep] = await db.$queryRaw<{ dep: number }[]>`SELECT "onlineDepositCents" AS dep FROM "Booking" WHERE id = ${target}`;
      expect(dep.dep).toBe(1000);
      await B.cleanup();
      cleaned = true;
      const [left] = await db.$queryRaw<{ oc: number; b: number }[]>`
        SELECT (SELECT count(*)::int FROM "OnlineCharge" WHERE "tenantId" = ${B.tenantId}) AS oc,
               (SELECT count(*)::int FROM "Booking" WHERE "tenantId" = ${B.tenantId}) AS b`;
      expect(left).toEqual({ oc: 0, b: 0 });
    } finally {
      if (!cleaned) await B.cleanup().catch(() => undefined);
    }
  });
});

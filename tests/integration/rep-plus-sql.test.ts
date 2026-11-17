/**
 * [REP+1k] [REP+2k] [REP+3k] [REP+4k] · BC3 Reportes+ (C-REP+, ADR-048) · fragmentos SQL de REP+K
 * (`lib/reports/report-fees-sql.ts`) contra la base real con M33, en los 3 roles (owner = prod BYPASSRLS, `kinesoft_app`
 * con el GUC = RLS, `kinesoft_service`). Los IDs `[REP+nk]` son la parte de REP+K de `[REP+n]` (§F); los loaders, la
 * paridad y el presupuesto de la página son de AUS-T / REP+S (W3).
 *   [REP+1k] Tardías: excluye BLOCK / PLAN / ARCHIVE / HOLD_LAPSED, sin rastro (antes de M33) y no cancelados; UNKNOWN
 *            cuenta y es del consultorio; el borde exacto del plazo es «a tiempo»; `ref` = `patientCancelRequestedAt`
 *            solo si `patientReplyFor = scheduledFor` (E13).
 *   [REP+2k] Leyenda: día AR del primer `cancelledAt` DEL consultorio (otro consultorio no la mueve), NULL sin rastro.
 *   [REP+3k] Plazo efectivo ACTUAL por profesional: el override del profesional gana; NULL hereda del consultorio; sin
 *            ninguno no hay tardías; el override solo prende el plazo aunque el consultorio esté en NULL (D-AUS-13).
 *   [REP+4k] Cargos: eventos (b) por profesional, plata (a) en la columna json (a mano neto de la seña, MP por la fila de
 *            Caja, con seña, perdonados), pendientes (d) por día AR de `createdAt`; archivados fuera; `?pro`. Desde CF6a
 *            (C-RC1) la columna json es un array por profesional (las filas por varios profesionales y la fila de MP
 *            distinta de la del cargo: `cf6-rc.test.ts`).
 * Todo en txs con ROLLBACK (`inTx`): fixtures por SQL crudo como owner y la LECTURA en el rol de la vuelta. Solo ids y
 * centavos.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, inTx } from "@/tests/helpers/migration-sql";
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
  reportCancelByPatientSql,
  reportCancelTrailSinceKeySql,
  reportFeeEventsSql,
  reportFeeMoneyJsonSql,
  reportFeePendingSql,
  reportLateCancelSql,
} from "@/lib/reports/report-fees-sql";
import { feeAgingRows, feeMoneyFromJson } from "@/lib/reports/report-logic";
import type { DayKey } from "@/lib/availability/types";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const HOUR = 3_600_000;
const MIN = 60_000;
const DAY = 24 * HOUR;

describe.skipIf(!RUN)("REP+K · fragmentos SQL de Reportes+", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let k2: string; // segundo profesional de A (con override de plazo)
  let pA: string;
  let pArch: string; // paciente de A que se archiva dentro de la tx
  let pB: string;
  let base: number; // instante base (futuro, redondo) para los turnos

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    k2 = (await addPractitioner(db, A)).practitionerId;
    pA = await addPatient(db, A);
    pArch = await addPatient(db, A);
    pB = await addPatient(db, B);
    base = Math.floor(Date.now() / HOUR) * HOUR + 30 * DAY;
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  async function as(tx: Tx, mode: Mode, tenantId: string) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }

  let slot = 0;
  type Bk = {
    tenant?: EphemeralTenant;
    patientId?: string;
    practitionerId?: string;
    status?: string;
    /** Minutos antes del turno en que se canceló (null = sin rastro, como antes de M33). */
    cancelledBeforeMin?: number | null;
    source?: string | null;
    /** Minutos antes del turno del aviso del paciente; `replySame` = `patientReplyFor` es ESE horario. */
    requestBeforeMin?: number;
    replySame?: boolean;
    cancelledAtIso?: string;
  };
  /** Turno por INSERT directo: el trigger del rastro es solo de UPDATE (W0-REV-3), así el instante se elige. */
  async function insertBooking(x: Tx, o: Bk = {}): Promise<string> {
    const t = o.tenant ?? A;
    const id = `repk-bk-${uniqueSuffix()}`;
    slot += 1;
    const sched = base + slot * 7 * MIN;
    const status = o.status ?? "CANCELLED";
    const cancelledAt =
      o.cancelledAtIso ??
      (status === "CANCELLED" && o.cancelledBeforeMin != null ? new Date(sched - o.cancelledBeforeMin * MIN).toISOString() : null);
    const source = cancelledAt ? (o.source ?? "STAFF") : null;
    const reqAt = o.requestBeforeMin != null ? new Date(sched - o.requestBeforeMin * MIN).toISOString() : null;
    const replyFor = reqAt ? new Date(o.replySame === false ? sched - 3 * DAY : sched).toISOString() : null;
    const noShowAt = status === "NO_SHOW" ? new Date(sched).toISOString() : null;
    await x.$executeRawUnsafe(
      `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status,
         "idempotencyKey", "updatedAt", "cancelledAt", "cancelSource", "patientCancelRequestedAt", "patientReplyFor", "noShowAt")
       VALUES ($1, $2, $3, $4, $5, ($6::timestamptz AT TIME ZONE 'UTC'), 45, $7::"BookingStatus", $8, now(),
               ($9::timestamptz AT TIME ZONE 'UTC'), $10, ($11::timestamptz AT TIME ZONE 'UTC'), ($12::timestamptz AT TIME ZONE 'UTC'),
               ($13::timestamptz AT TIME ZONE 'UTC'))`,
      id,
      t.tenantId,
      o.patientId ?? (t === B ? pB : pA),
      o.practitionerId ?? t.practitionerId,
      t.serviceId,
      new Date(sched).toISOString(),
      status,
      `repk-${randomUUID()}`,
      cancelledAt,
      source,
      reqAt,
      replyFor,
      noShowAt
    );
    return id;
  }

  async function lateOf(tx: Tx, ids: Record<string, string>) {
    const rows = await tx.$queryRaw<{ id: string; late: boolean; byPatient: boolean }[]>`
      SELECT b.id, ${reportLateCancelSql("b")} AS late, ${reportCancelByPatientSql("b")} AS "byPatient"
        FROM "Booking" b WHERE b."tenantId" = ${A.tenantId} AND b.id = ANY(${Object.values(ids)}::text[])`;
    const byId = new Map(rows.map((r) => [r.id, r]));
    return Object.fromEntries(
      Object.entries(ids).map(([k, id]) => [k, { late: byId.get(id)?.late, byPatient: byId.get(id)?.byPatient }])
    );
  }

  const setWindows = async (tx: Tx, clinic: number | null, k2Override: number | null) => {
    await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "portalCancelMinMinutes" = $2 WHERE id = $1`, A.tenantId, clinic);
    if (k2Override != null)
      await tx.$executeRawUnsafe(
        `INSERT INTO "PractitionerBookingPolicy" ("practitionerId", "tenantId", "cancelMinMinutes", "updatedAt")
         VALUES ($1, $2, $3, now())`,
        k2,
        A.tenantId,
        k2Override
      );
  };

  it("[REP+1k] tardías: fuentes excluidas, sin rastro, UNKNOWN del consultorio, borde exacto a tiempo y aviso del mismo horario", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await setWindows(tx, 24 * 60, null);
        const ids = {
          staffLate: await insertBooking(tx, { cancelledBeforeMin: 120 }),
          staffOnTime: await insertBooking(tx, { cancelledBeforeMin: 48 * 60 }),
          border: await insertBooking(tx, { cancelledBeforeMin: 24 * 60 }), // borde exacto = a tiempo
          justLate: await insertBooking(tx, { cancelledBeforeMin: 24 * 60 - 1 }),
          afterStart: await insertBooking(tx, { cancelledBeforeMin: -30 }), // cancelado después de empezar = tarde
          block: await insertBooking(tx, { cancelledBeforeMin: 60, source: "BLOCK" }),
          plan: await insertBooking(tx, { cancelledBeforeMin: 60, source: "PLAN" }),
          archive: await insertBooking(tx, { cancelledBeforeMin: 60, source: "ARCHIVE" }),
          lapsed: await insertBooking(tx, { cancelledBeforeMin: 60, source: "HOLD_LAPSED" }),
          unknown: await insertBooking(tx, { cancelledBeforeMin: 60, source: "UNKNOWN" }),
          portal: await insertBooking(tx, { cancelledBeforeMin: 60, source: "PATIENT_PORTAL" }),
          link: await insertBooking(tx, { cancelledBeforeMin: 60, source: "PATIENT_LINK" }),
          legacy: await insertBooking(tx, { cancelledBeforeMin: null }), // CANCELLED de antes de M33: sin rastro
          confirmed: await insertBooking(tx, { status: "CONFIRMED" }),
          noShow: await insertBooking(tx, { status: "NO_SHOW" }),
          // Avisó a tiempo (48 h) por ESE horario y el staff lo canceló tarde: cuenta el aviso → a tiempo.
          warnedSame: await insertBooking(tx, { cancelledBeforeMin: 60, requestBeforeMin: 48 * 60, replySame: true }),
          // El aviso era de OTRO horario (uno viejo, antes de reprogramar): cuenta `cancelledAt` → tarde.
          warnedOther: await insertBooking(tx, { cancelledBeforeMin: 60, requestBeforeMin: 48 * 60, replySame: false }),
        };
        await as(tx, mode, A.tenantId);
        return lateOf(tx, ids);
      });
      const late = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.late]));
      expect(late, mode).toEqual({
        staffLate: true,
        staffOnTime: false,
        border: false,
        justLate: true,
        afterStart: true,
        block: false,
        plan: false,
        archive: false,
        lapsed: false,
        unknown: true,
        portal: true,
        link: true,
        legacy: false,
        confirmed: false,
        noShow: false,
        warnedSame: false,
        warnedOther: true,
      });
      expect(
        [out.staffLate, out.unknown, out.portal, out.link, out.confirmed].map((v) => v.byPatient),
        mode
      ).toEqual([false, false, true, true, false]);
    }
  });

  it("[REP+3k] plazo efectivo ACTUAL por profesional: override gana, NULL hereda, sin plazo no hay tardías", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        // Consultorio 24 h; k2 con override de 2 h.
        await setWindows(tx, 24 * 60, 120);
        const ids = {
          mainAt3h: await insertBooking(tx, { cancelledBeforeMin: 180 }), // 3 h < 24 h → tarde
          k2At3h: await insertBooking(tx, { practitionerId: k2, cancelledBeforeMin: 180 }), // 3 h ≥ 2 h → a tiempo
          k2At1h: await insertBooking(tx, { practitionerId: k2, cancelledBeforeMin: 60 }), // tarde
        };
        await as(tx, mode, A.tenantId);
        const first = await lateOf(tx, ids);
        // Se mide contra el plazo de HOY (C-REP+): cambiar la configuración cambia el reporte, sin tocar los turnos.
        if (mode !== "owner") await tx.$executeRawUnsafe(`RESET ROLE`);
        await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "portalCancelMinMinutes" = NULL WHERE id = $1`, A.tenantId);
        await as(tx, mode, A.tenantId);
        const clinicOff = await lateOf(tx, ids); // el consultorio sin plazo; k2 sigue con el suyo (COALESCE, D-AUS-13)
        if (mode !== "owner") await tx.$executeRawUnsafe(`RESET ROLE`);
        await tx.$executeRawUnsafe(`UPDATE "PractitionerBookingPolicy" SET "cancelMinMinutes" = NULL WHERE "practitionerId" = $1`, k2);
        await as(tx, mode, A.tenantId);
        const allOff = await lateOf(tx, ids);
        const pick = (r: Record<string, { late?: boolean }>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.late]));
        return { first: pick(first), clinicOff: pick(clinicOff), allOff: pick(allOff) };
      });
      expect(out, mode).toEqual({
        first: { mainAt3h: true, k2At3h: false, k2At1h: true },
        clinicOff: { mainAt3h: false, k2At3h: false, k2At1h: true },
        allOff: { mainAt3h: false, k2At3h: false, k2At1h: false },
      });
    }
  });

  it("[REP+2k] leyenda: día AR del primer cancelledAt del consultorio (otro consultorio no la mueve); NULL sin rastro", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const since = async () => {
          const [r] = await tx.$queryRaw<{ since: string | null }[]>`SELECT ${reportCancelTrailSinceKeySql(A.tenantId)} AS since`;
          return r.since;
        };
        await as(tx, mode, A.tenantId);
        const empty = await since();
        if (mode !== "owner") await tx.$executeRawUnsafe(`RESET ROLE`);
        // 01:30 UTC del 16-nov = 22:30 AR del 15-nov: la clave es AR.
        await insertBooking(tx, { cancelledAtIso: "2026-11-16T01:30:00.000Z" });
        await insertBooking(tx, { cancelledAtIso: "2026-11-18T15:00:00.000Z" });
        await insertBooking(tx, { cancelledAtIso: "2026-11-17T15:00:00.000Z", status: "CANCELLED", source: "BLOCK" });
        await insertBooking(tx, { tenant: B, cancelledAtIso: "2026-11-02T12:00:00.000Z" }); // de B: no cuenta
        await as(tx, mode, A.tenantId);
        return { empty, since: await since() };
      });
      // Otros tests del Docker pueden tener rastro en A? No: A es efímero y todo va en ROLLBACK.
      expect(out, mode).toEqual({ empty: null, since: "2026-11-15" });
    }
  });

  it("[REP+4k] cargos: eventos (b), plata (a) en json, pendientes (d); archivados fuera; ?pro", async () => {
    const now = Date.now();
    const range = { tenantId: A.tenantId, start: new Date(now - DAY), end: new Date(now + DAY) };
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await tx.$executeRawUnsafe(`UPDATE "Patient" SET "archivedAt" = now() WHERE id = $1`, pArch);
        const [{ id: ruleId }] = await tx.$queryRawUnsafe<{ id: string }[]>(
          `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "onNoShow",
             "onLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
           VALUES ($1, $2, NULL, true, 'FIXED', 500000, true, true, true, '2026-01-01', 'staff-user') RETURNING id`,
          `repk-rule-${uniqueSuffix()}`,
          A.tenantId
        );
        const [{ id: accountId }] = await tx.$queryRawUnsafe<{ id: string }[]>(
          `INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
             status, "connectedByUserId", "connectedAt", "updatedAt")
           VALUES ($1, $2, NULL, 'CLINIC'::"MpAccountKind", '123456789', false, $3, false, 'ACTIVE'::"MpAccountStatus", 'test-user',
                   now(), now()) RETURNING id`,
          `repk-acc-${uniqueSuffix()}`,
          A.tenantId,
          randomBytes(16).toString("base64url")
        );
        type Fee = { practitionerId?: string; patientId?: string; amount: number; deposit?: number; status?: string; createdAgoDays?: number };
        const fee = async (o: Fee) => {
          const bookingId = await insertBooking(tx, { status: "NO_SHOW", practitionerId: o.practitionerId, patientId: o.patientId });
          const id = `repk-fee-${uniqueSuffix()}`;
          const paidDeposit = o.status === "PAID";
          await tx.$executeRawUnsafe(
            `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
               "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "createdAt", "paidAt", "paidVia", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, $8, $9, 'STAFF', $10, 'staff-user',
                     (now() AT TIME ZONE 'UTC') - make_interval(days => $11::int),
                     CASE WHEN $12 THEN (now() AT TIME ZONE 'UTC') END, CASE WHEN $12 THEN 'DEPOSIT' END, now())`,
            id,
            A.tenantId,
            bookingId,
            o.patientId ?? pA,
            o.practitionerId ?? A.practitionerId,
            ruleId,
            o.amount,
            o.deposit ?? 0,
            o.status ?? "PENDING",
            `fee:${randomUUID()}`,
            o.createdAgoDays ?? 0,
            paidDeposit
          );
          return id;
        };
        const upd = (id: string, set: string) =>
          tx.$executeRawUnsafe(`UPDATE "BookingFee" SET ${set}, "updatedAt" = now() WHERE id = $1`, id);
        const NOWU = `(now() AT TIME ZONE 'UTC')`;

        // f1: pendiente con seña parcial (debe 4.000).
        await fee({ amount: 500_000, deposit: 100_000 });
        // f2: cobrado a mano, con 500 de seña → plata nueva 2.500.
        const f2 = await fee({ amount: 300_000, deposit: 50_000 });
        await upd(f2, `status = 'PAID', "paidAt" = ${NOWU}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH', "collectedById" = 'staff-user'`);
        // f3: cubierto entero por lo pagado (nace PAID DEPOSIT).
        await fee({ amount: 200_000, deposit: 200_000, status: "PAID" });
        // f4: perdonado.
        const f4 = await fee({ amount: 100_000 });
        await upd(f4, `status = 'WAIVED', "waivedAt" = ${NOWU}, "waivedByUserId" = 'staff-user', "waiveReason" = 'manual'`);
        // f5: de k2, pendiente de hace 40 días (fuera del período; tramo 31-60).
        await fee({ practitionerId: k2, amount: 150_000, createdAgoDays: 40 });
        // f6: de un paciente archivado → fuera de todo.
        await fee({ patientId: pArch, amount: 900_000 });
        // f7: pagado por MP (link con feeId) → la rama online.
        const f7 = await fee({ amount: 250_000 });
        const chargeId = `repk-oc-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId",
             "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt", "feeId")
           VALUES ($1, $2, 'LINK', 'FREE', 'ACTIVE', $3, $4, $5, 250000, 'ARS', 'Cargo por ausencia', $6, 'staff-user',
                   now() + interval '7 days', $7, now(), now(), $8)`,
          chargeId,
          A.tenantId,
          accountId,
          A.practitionerId,
          pA,
          randomBytes(16).toString("base64url"),
          `fee:${f7}:auto`,
          f7
        );
        await tx.$executeRawUnsafe(
          `UPDATE "OnlineCharge" SET status = 'PAID', "mpPaymentId" = $2, "paidAmountCents" = "amountCents", "approvedAt" = ${NOWU},
             "settledAt" = ${NOWU}, "paymentMethodId" = 'account_money', "paymentTypeId" = 'account_money', installments = 1,
             "mpStatus" = 'approved', "updatedAt" = now() WHERE id = $1`,
          chargeId,
          String(Math.floor(Math.random() * 1e9))
        );
        await upd(f7, `status = 'PAID', "paidAt" = ${NOWU}, "paidVia" = 'ONLINE', "paidChargeId" = '${chargeId}'`);

        await as(tx, mode, A.tenantId);
        const events = async (practitionerId: string | null) =>
          (
            await tx.$queryRaw<{ pid: string; event: string; n: number }[]>`
              SELECT ev.pid, ev.event, ev.n FROM (${reportFeeEventsSql({ ...range, practitionerId })}) ev ORDER BY ev.pid, ev.event`
          ).map((r) => `${r.pid === k2 ? "k2" : "main"}:${r.event}:${r.n}`);
        const money = async (practitionerId: string | null) => {
          const [r] = await tx.$queryRaw<{ fees: unknown }[]>`SELECT ${reportFeeMoneyJsonSql({ ...range, practitionerId })} AS fees`;
          return feeMoneyFromJson(r.fees);
        };
        const pending = async (practitionerId: string | null) =>
          tx.$queryRaw<{ dayKey: string; n: number; cents: bigint }[]>(
            reportFeePendingSql({ tenantId: A.tenantId, practitionerId, from: new Date(now - 365 * DAY), to: new Date(now + DAY) })
          );
        return {
          eventsAll: await events(null),
          eventsK2: await events(k2),
          moneyAll: await money(null),
          moneyK2: await money(k2),
          pendingAll: await pending(null),
          pendingK2: await pending(k2),
          // B no ve nada de A (tenant a mano en cada tabla).
          eventsB: (await tx.$queryRaw<unknown[]>`SELECT * FROM (${reportFeeEventsSql({ ...range, tenantId: B.tenantId, practitionerId: null })}) ev`).length,
        };
      });
      expect(out.eventsAll, mode).toEqual(["main:generated:5", "main:paid:3", "main:waived:1"]);
      expect(out.eventsK2, mode).toEqual([]); // f5 nació hace 40 días
      expect(out.eventsB, mode).toBe(0);
      const mainEntries = {
        generated: { count: 5, cents: 1_350_000 }, // f1 + f2 + f3 + f4 + f7 (sin f5 ni el archivado)
        collectedManual: { count: 1, cents: 250_000 }, // 3.000 − 500 de seña
        collectedOnline: { count: 1, cents: 250_000 },
        collectedDeposit: { count: 2, cents: 250_000 }, // f2 (500) + f3 (2.000)
        waived: { count: 1, cents: 100_000 },
      };
      // CF6a · C-RC1: la columna es un array por profesional; todo es del profesional principal (el cobro MP también:
      // `onlineChargeRowSql` = su `practitionerId`), así que hay UNA fila y el total es esa fila. k2 no tiene nada en el
      // período (f5 nació hace 40 días): no aparece, aunque tenga un cargo pendiente.
      expect(out.moneyAll, mode).toEqual({
        ...mainEntries,
        byPractitioner: [{ practitionerId: A.practitionerId, practitionerName: expect.any(String), ...mainEntries }],
      });
      const zero = { count: 0, cents: 0 };
      expect(out.moneyK2, mode).toEqual({
        generated: zero,
        collectedManual: zero,
        collectedOnline: zero,
        collectedDeposit: zero,
        waived: zero,
        byPractitioner: [],
      });
      const todayKey = new Date(now - 3 * HOUR).toISOString().slice(0, 10) as DayKey;
      const scope = { kind: "tenant", practitionerId: null, amounts: true } as const;
      const all = feeAgingRows(out.pendingAll, todayKey, scope);
      expect(all.total, mode).toEqual({ count: 2, cents: 400_000 + 150_000 }); // f1 (4.000) + f5 (1.500)
      expect(all.rows.map((r) => [r.bucket, r.count, r.cents]), mode).toEqual([
        ["0-30", 1, 400_000],
        ["31-60", 1, 150_000],
        ["61-90", 0, 0],
        ["90+", 0, 0],
      ]);
      expect(feeAgingRows(out.pendingK2, todayKey, scope).total, mode).toEqual({ count: 1, cents: 150_000 });
    }
  });
});

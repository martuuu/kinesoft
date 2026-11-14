/**
 * [ARC-BK1..12] · BC4 «Archivados», turnos (C-ARC10, C-ARC4 (c)(d), C-ARC5, C-ARC7, D-ARC-1/2). Suite escrita en W1 por
 * ARC-T para que la implemente ARC-BK en W2 (`lib/bookings.ts`, `lib/bookings-core.ts`, `lib/archived/booking.ts`) sobre el
 * núcleo de ARC-K (`lib/archive.ts` → `restoreArchived`, `lib/archive-internal.ts`).
 *
 * NACEN `it.fails`: hoy `archiveBooking` no existe (`deleteBooking` borra en duro), `restoreArchived` tampoco, reactivar un
 * archivado revienta con el 23514 de `Booking_archived_check` (500) y el alta acepta un servicio archivado. El integrador
 * de W2 los da vuelta (`it.fails` → `it`); nunca se borran. La razón de la falla es siempre «PENDIENTE: <símbolo>» o el
 * expect del contrato, nunca un fixture: los fixtures corren con el owner y no dependen de nada nuevo.
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-BK / ARC-K» en wip-20/bc4-handoffs.md):
 *   - `archiveBooking(id: string, expectedUpdatedAt?: string): Promise<ActionResult>` en `lib/bookings.ts` (mismos
 *     argumentos que `deleteBooking`, que delega y queda `@deprecated` hasta ZF1);
 *   - `restoreArchived(ref: { kind: "booking"; id: string; expectedArchivedAt?: string }): Promise<ActionResult<{ notice?: string }>>`
 *     en `lib/archive.ts` (C-ARC1);
 *   - audit `booking.archive` / `booking.restore` (entity `Booking`, entityId = turno), payload solo ids/enums/booleanos.
 *
 *   [ARC-BK1]  archivar un vivo: CANCELLED + `cancelSource=ARCHIVE` + `cancelledByUserId` + `archivedAt`/`archivedByUserId` en
 *              el MISMO update; el ref post-commit lleva `notify: "cancelled"` (push «Se canceló un turno tuyo»).
 *   [ARC-BK2]  archivar uno ya cancelado: solo el rastro de archivado (no cambia la fuente ni el que canceló) y sin push.
 *   [ARC-BK3]  las 6 guardas del delete (plan, evolución, cobro online, cargo, pago, copago u OS) → rechazo sin tocar nada.
 *   [ARC-BK4]  stale: `expectedUpdatedAt` viejo → STALE_ERROR, sin tocar nada.
 *   [ARC-BK5]  restaurar: limpia `archivedAt` y `archivedByUserId` en el mismo UPDATE y queda CANCELLED; audit `booking.restore`.
 *   [ARC-BK6]  reactivar un archivado (setBookingStatus CONFIRMED) → copy «Restaurá el turno desde Archivados…», nunca 500.
 *   [ARC-BK7]  permisos: la Secretaria archiva; un profesional sin acceso completo al paciente no (y no lo ve en la lista).
 *   [ARC-BK8]  nunca `feePrompt` ni cargo (C-AUS3), aunque haya multa y sea tarde.
 *   [ARC-BK9]  `cancelSource=ARCHIVE` no es tardía en Reportes (`reportLateCancelSql` = false).
 *   [ARC-BK10] sentencias: `archiveBooking` estable entre llamadas (el +0 contra el `deleteBooking` de antes de BC4 lo fija
 *              `[ARC-PERF2]`; ZF1 sacó el `deleteBooking` que delegaba).
 *   [ARC-BK11] alta con un servicio archivado → rechazo (`ARCHIVE_COPY.serviceArchived`), sin turno.
 *   [ARC-BK12] audit sin PHI y archivar nunca borra ni audita `booking.delete` (la fila queda archivada).
 *
 * Sumados por ARC-BK (W2), C-ARC4 (d) «toda escritura sobre un archivado se rechaza / abrir por id → en Archivados»:
 *   [ARC-BK-W1]  editar notas, Recepción («Llegó»), cobrar el copago y reintentar el alta con la misma clave sobre un
 *                archivado → copy, sin escribir (ningún 500 por `Booking_archived_check`).
 *   [ARC-BK-ICS1] el `.ics` del staff de un archivado → 404 «Este turno está en Archivados.»; el del paciente (token del
 *                mail) → 404 «Este turno fue cancelado.» (para el paciente no existe «Archivados»); uno inexistente,
 *                el 404 de siempre.
 *
 * Cobertura en base de [ARC-VIS] (handoff «ARC-VIS (W1) → ARC-T»; la capa 1 de ARC-VIS no tiene base). NACEN `it`:
 * `lib/booking-visibility.ts` ya excluye archivados desde W1, así que tienen que pasar hoy y custodian que W2 no lo rompa.
 *   [ARC-BK-VIS1] la agenda (`listAgendaBookings` con cancelados, `listBookingsInRange`) no trae un archivado; el mismo
 *                 turno cancelado SIN `archivedAt` sí (control).
 *   [ARC-BK-VIS2] Reportes (`reportBookingBaseSql`) no cuenta el archivado y sí el cancelado de control (D-ARC-23).
 *   [ARC-BK-VIS3] el vínculo «turno conmigo» (`patientsLinkedToPractitioner`) sigue pudiendo usar `Booking_hcr_mine_idx`
 *                 con el predicado nuevo (EXPLAIN con `enable_seqscan = off`: si el planner no puede probar la
 *                 implicación del parcial, cae a otro índice o a seq scan y el test lo ve).
 *
 * Actions reales contra Postgres en los 3 roles (`test:integration`, `:owner`, `:service`). Se mockean la sesión, `next/cache`
 * (integration-setup), el cliente de `@/lib/db` (query-counter, solo escucha) y se espía `afterBookingsCommitted` (el
 * efecto externo post-commit; corre el real).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

const events = vi.hoisted(() => ({ refs: [] as unknown[][] }));
vi.mock("@/lib/booking-events-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-events-internal")>();
  return {
    ...actual,
    afterBookingsCommitted: async (...args: Parameters<typeof actual.afterBookingsCommitted>) => {
      events.refs.push([...args[1]]);
      return actual.afterBookingsCommitted(...args);
    },
  };
});

import { randomBytes, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  createBooking,
  listAgendaBookings,
  listBookingsInRange,
  markReceptionAction,
  setBookingCopagoPaid,
  setBookingStatus,
  updateBooking,
} from "@/lib/bookings";
import { BOOKING_ARCHIVED_PATIENT_ICS_COPY, STALE_ERROR } from "@/lib/bookings-constants";
import { signBookingIcsToken } from "@/lib/booking-manage-token";
import { reportLateCancelSql } from "@/lib/reports/report-fees-sql";
import { reportBookingBaseSql } from "@/lib/reports/report-sql";
import { runWithRls } from "@/lib/rls";
import type { ActionResult } from "@/lib/validation";
import { listArchived, restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import { measure } from "@/tests/helpers/query-counter";
import { createPlan } from "@/tests/helpers/plan-factory";
import { asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  addService,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
/** Lo que el payload del audit NUNCA lleva (C-ARC7). */
const PHI = { firstName: "Zulema-ARCBK", lastName: "Quintana-ARCBK", documentId: "DNI-ARCBK-30111222" };

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchiveBooking = (id: string, expectedUpdatedAt?: string) => Promise<ActionResult<ArchiveDone>>;

async function load(spec: string): Promise<Record<string, unknown>> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
}
async function need<F>(spec: string, name: string): Promise<F> {
  const f = (await load(spec))[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const archiveBooking: ArchiveBooking = async (...a) => (await need<ArchiveBooking>("@/lib/bookings", "archiveBooking"))(...a);
/** Ids de `listArchived` (acepta `ActionResult<{ rows }>`, `{ rows }` o el array: la forma la fija ARC-K). */
function idsOf(res: unknown): string[] {
  let x = res as { ok?: boolean; data?: unknown; rows?: unknown } | unknown[];
  if (!Array.isArray(x) && x && typeof x === "object" && "ok" in x) {
    if (!x.ok) throw new Error(`listArchived rechazó: ${JSON.stringify(x)}`);
    x = x.data as typeof x;
  }
  const rows = Array.isArray(x) ? x : ((x as { rows?: unknown[] })?.rows ?? []);
  return (rows as { id: string }[]).map((r) => r.id);
}

describe.skipIf(!RUN)("[ARC-BK] archivar y restaurar turnos (C-ARC10)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pat: string;
  let secretary: { userId: string; practitionerId: string };
  let stranger: { userId: string; practitionerId: string };
  let acc: string;
  let slot = 0;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db);
    pat = await addPatient(db, T, PHI);
    secretary = await addPractitioner(db, T, "ASSISTANT");
    // Profesional sin relación con el paciente (ni a cargo, ni turno, ni grant): acceso básico.
    stranger = await addPractitioner(db, T, "PRACTITIONER");
    acc = `arcbk-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, ${T.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  });

  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  async function seed(o: { inMs?: number; status?: "CONFIRMED" | "CANCELLED" | "PENDING"; serviceId?: string } = {}) {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: pat,
        practitionerId: T.practitionerId,
        serviceId: o.serviceId ?? T.serviceId,
        scheduledFor: new Date(Date.now() + (o.inMs ?? 3 * DAY) + slot * 2 * HOUR),
        durationMin: 45,
        status: o.status ?? "CONFIRMED",
        idempotencyKey: randomUUID(),
      },
    });
  }
  /** Archivado como lo deja `archiveBookingInTx` (por SQL: no depende de W2). */
  async function seedArchived() {
    const b = await seed();
    await db.$executeRawUnsafe(
      `UPDATE "Booking" SET status = 'CANCELLED', "cancelSource" = 'ARCHIVE', "cancelledByUserId" = $2,
         "archivedAt" = ${NOW_SQL}, "archivedByUserId" = $2 WHERE id = $1`,
      b.id,
      T.userId
    );
    return db.booking.findUniqueOrThrow({ where: { id: b.id } });
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const v = (d: Date) => d.toISOString();
  const audits = (entityId: string, action: string) => db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId, action } });
  async function snapshot(id: string) {
    const b = await row(id);
    return { status: b.status, archivedAt: b.archivedAt, updatedAt: +b.updatedAt, cancelSource: b.cancelSource };
  }

  // ── [ARC-BK1] [ARC-BK2] archivar ────────────────────────────────────────────────────────────────────────────────

  it("[ARC-BK1] archivar un vivo → CANCELLED + ARCHIVE + rastro en el MISMO update, y push «cancelado»", async () => {
    const b = await seed();
    asUser(T.userId);
    events.refs = [];
    const r = await archiveBooking(b.id, v(b.updatedAt));
    expect(r).toMatchObject({ ok: true, data: { kind: "booking", id: b.id } });
    const after = await row(b.id);
    expect(after).toMatchObject({
      status: "CANCELLED",
      cancelSource: "ARCHIVE",
      cancelledByUserId: T.userId,
      archivedByUserId: T.userId,
    });
    expect(after.archivedAt).toBeInstanceOf(Date);
    expect(after.cancelledAt).toBeInstanceOf(Date); // lo estampa el trigger de cierre (M33)
    const refs = events.refs.flat() as { bookingId: string; notify?: string }[];
    expect(refs.find((x) => x.bookingId === b.id)).toMatchObject({ notify: "cancelled" });
    expect(await audits(b.id, "booking.archive")).toHaveLength(1);
    // Sigue existiendo (nada se borra en duro) y aparece en Archivados.
    expect(idsOf(await listArchived({ kind: "booking" }))).toContain(b.id);
  });

  it("[ARC-BK2] archivar uno ya cancelado: solo el rastro de archivado, sin cambiar la fuente y sin push", async () => {
    const b = await seed();
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'CANCELLED', "cancelSource" = 'STAFF' WHERE id = $1`, b.id);
    const before = await row(b.id);
    asUser(T.userId);
    events.refs = [];
    const r = await archiveBooking(b.id, v(before.updatedAt));
    expect(r.ok).toBe(true);
    const after = await row(b.id);
    expect(after).toMatchObject({ status: "CANCELLED", cancelSource: "STAFF", archivedByUserId: T.userId });
    expect(after.archivedAt).toBeInstanceOf(Date);
    expect(+after.cancelledAt!).toBe(+before.cancelledAt!);
    const refs = events.refs.flat() as { bookingId: string; notify?: string }[];
    expect(refs.filter((x) => x.bookingId === b.id && x.notify)).toEqual([]);
  });

  // ── [ARC-BK3] las 6 guardas ─────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-BK3] las 6 guardas del delete (plan, evolución, cobro online, cargo, pago, copago u OS) → rechazo sin tocar nada", async () => {
    asUser(T.userId);
    const guarded: { why: string; id: string }[] = [];
    // plan
    const plan = await createPlan(db, T, { patientId: pat, sessions: 1, bookings: 1 });
    guarded.push({ why: "plan", id: plan.bookingIds[0]! });
    // evolución
    const withNote = await seed({ inMs: -2 * HOUR });
    await db.$executeRaw`
      INSERT INTO "ClinicalNote" (id, "tenantId", "patientId", "bookingId", body, "occurredAt", "authorUserId",
                                  "authorPractitionerId", "authorName", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${`arcbk-note-${uniqueSuffix()}`}, ${T.tenantId}, ${pat}, ${withNote.id}, 'Evolución de prueba',
              ${withNote.scheduledFor}, ${T.userId}, ${T.practitionerId}, 'Kine Test', ${randomUUID()},
              now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    guarded.push({ why: "evolución", id: withNote.id });
    // cobro online
    const withCharge = await seed();
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${`arcbk-oc-${uniqueSuffix()}`}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${acc}, ${T.practitionerId}, ${pat}, ${withCharge.id}, 100000, 'ARS', 'Seña',
        ${randomBytes(16).toString("base64url")}, ${T.userId}, (now() AT TIME ZONE 'UTC') + interval '1 day',
        ${`arcbk:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    guarded.push({ why: "cobro online", id: withCharge.id });
    // cargo por ausencia (BC3)
    const withFee = await seed({ inMs: -2 * HOUR });
    await db.$executeRawUnsafe(`UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, withFee.id);
    const ruleId = `arcbk-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, false, 'FIXED', 100000, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, '2026-01-02 00:00:00'::timestamp, $3)`,
      ruleId,
      T.tenantId,
      T.userId
    );
    await db.$executeRawUnsafe(
      `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "amountCents",
         "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, 100000, 0, 'PENDING', 'STAFF', $7, $8, ${NOW_SQL})`,
      `arcbk-fee-${uniqueSuffix()}`,
      T.tenantId,
      withFee.id,
      pat,
      T.practitionerId,
      ruleId,
      `fee:${randomUUID()}`,
      T.userId
    );
    guarded.push({ why: "cargo", id: withFee.id });
    // pago (Payment PAID)
    const withPayment = await seed();
    await db.payment.create({ data: { bookingId: withPayment.id, status: "PAID", amountCents: 5000 } });
    guarded.push({ why: "pago", id: withPayment.id });
    // copago a mano / OS cobrada
    const withCopago = await seed();
    await db.booking.update({ where: { id: withCopago.id }, data: { paymentStatus: "PAID" } });
    guarded.push({ why: "copago", id: withCopago.id });
    const withInsurer = await seed();
    await db.booking.update({ where: { id: withInsurer.id }, data: { insurerPaidAt: new Date() } });
    guarded.push({ why: "OS", id: withInsurer.id });

    for (const g of guarded) {
      const before = await snapshot(g.id);
      const r = await archiveBooking(g.id);
      expect(r.ok, g.why).toBe(false);
      expect(await snapshot(g.id), g.why).toEqual(before);
      expect(await audits(g.id, "booking.archive"), g.why).toHaveLength(0);
    }
    // El pago sigue (archivar nunca hace `payment.delete`).
    expect(await db.payment.count({ where: { bookingId: withPayment.id } })).toBe(1);
  });

  it("[ARC-BK4] stale: con un `expectedUpdatedAt` viejo → STALE_ERROR y no toca nada", async () => {
    const b = await seed();
    const old = v(b.updatedAt);
    await db.booking.update({ where: { id: b.id }, data: { notes: "editado en otra sesión" } });
    const before = await snapshot(b.id);
    asUser(T.userId);
    const r = await archiveBooking(b.id, old);
    expect(r).toEqual({ ok: false, error: STALE_ERROR });
    expect(await snapshot(b.id)).toEqual(before);
  });

  // ── [ARC-BK5] [ARC-BK6] restaurar y reactivar ───────────────────────────────────────────────────────────────────

  it("[ARC-BK5] restaurar: limpia archivedAt y archivedByUserId en el MISMO update y queda CANCELLED", async () => {
    const b = await seedArchived();
    asUser(T.userId);
    const r = await restoreArchived({ kind: "booking", id: b.id, expectedArchivedAt: v(b.archivedAt!) });
    expect(r.ok).toBe(true);
    const after = await row(b.id);
    expect(after).toMatchObject({ status: "CANCELLED", cancelSource: "ARCHIVE", archivedAt: null, archivedByUserId: null });
    expect(await audits(b.id, "booking.restore")).toHaveLength(1);
    // CAS: restaurar de nuevo (ya no está archivado) → rechazo legible, no 500.
    const again = await restoreArchived({ kind: "booking", id: b.id, expectedArchivedAt: v(b.archivedAt!) });
    expect(again.ok).toBe(false);
  });

  it("[ARC-BK6] reactivar un archivado → «Restaurá el turno desde Archivados antes de reactivarlo», nunca 500", async () => {
    const b = await seedArchived();
    asUser(T.userId);
    const r = await setBookingStatus(b.id, "CONFIRMED", v(b.updatedAt));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(ARCHIVE_COPY.bookingRestoreFirst); // C-ARC4 (d)
    expect(await row(b.id)).toMatchObject({ status: "CANCELLED" });
    expect((await row(b.id)).archivedAt).toBeInstanceOf(Date);
  });

  // ── [ARC-BK7] permisos ──────────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-BK7] la Secretaria archiva; un profesional sin acceso completo no (ni lo ve en Archivados)", async () => {
    const b1 = await seed();
    asUser(secretary.userId);
    expect((await archiveBooking(b1.id)).ok).toBe(true);
    expect((await row(b1.id)).archivedByUserId).toBe(secretary.userId);

    const b2 = await seed();
    const before = await snapshot(b2.id);
    asUser(stranger.userId);
    const r = await archiveBooking(b2.id);
    expect(r.ok).toBe(false);
    expect(await snapshot(b2.id)).toEqual(before);
    // El archivado por la Secretaria (de otro profesional y paciente ajeno) no le aparece ni se lo deja restaurar.
    expect(idsOf(await listArchived({ kind: "booking" }))).not.toContain(b1.id);
    expect((await restoreArchived({ kind: "booking", id: b1.id })).ok).toBe(false);
    expect((await row(b1.id)).archivedAt).toBeInstanceOf(Date);
  });

  // ── [ARC-BK8] [ARC-BK9] sin cargo y sin tardía ──────────────────────────────────────────────────────────────────

  it("[ARC-BK8] nunca `feePrompt` ni cargo, aunque haya multa por tardía y el turno sea en 2 h", async () => {
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    const ruleId = `arcbk-late-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "AbsenceFeeRule" (id, "tenantId", "practitionerId", active, "amountKind", "fixedCents", "percentBps",
         "onNoShow", "onLateCancel", "chargeViaMp", "effectiveFrom", "effectiveTo", "createdByUserId")
       VALUES ($1, $2, NULL, true, 'FIXED', 500000, NULL, true, true, false, '2026-01-01 00:00:00'::timestamp, NULL, $3)`,
      ruleId,
      T.tenantId,
      T.userId
    );
    try {
      const b = await seed({ inMs: 2 * HOUR });
      asUser(T.userId);
      const r = await archiveBooking(b.id, v(b.updatedAt));
      expect(r).toMatchObject({ ok: true, data: { kind: "booking", id: b.id } });
      expect(r).not.toHaveProperty("feePrompt");
      expect(await db.bookingFee.count({ where: { tenantId: T.tenantId, bookingId: b.id } })).toBe(0);
      expect(await row(b.id)).toMatchObject({ status: "CANCELLED", cancelSource: "ARCHIVE" });
    } finally {
      await db.$executeRawUnsafe(`UPDATE "AbsenceFeeRule" SET "effectiveTo" = ${NOW_SQL} WHERE id = $1`, ruleId);
      await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: null } });
    }
  });

  it("[ARC-BK9] un turno archivado a 2 h no es «tardía» en Reportes (fuente ARCHIVE excluida)", async () => {
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 24 * 60 } });
    try {
      const b = await seed({ inMs: 2 * HOUR });
      asUser(T.userId);
      expect((await archiveBooking(b.id)).ok).toBe(true);
      const [{ late }] = await runWithRls(T.tenantId, (tx) =>
        tx.$queryRaw<{ late: boolean }[]>(
          Prisma.sql`SELECT ${reportLateCancelSql("b")} AS late FROM "Booking" b WHERE b."tenantId" = ${T.tenantId} AND b.id = ${b.id}`
        )
      );
      expect(late).toBe(false);
    } finally {
      await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: null } });
    }
  });

  // ── [ARC-BK10] presupuesto ──────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-BK10] `archiveBooking` gasta las mismas sentencias en cada llamada (+0; el pre-BC4 lo fija [ARC-PERF2])", async () => {
    asUser(T.userId);
    // Control: otro archivar sobre un vivo sin nada colgado (ZF1 sacó el `deleteBooking` deprecado).
    const ctl = await seed();
    const m0 = await measure(() => archiveBooking(ctl.id, v(ctl.updatedAt)));
    expect(m0.result.ok).toBe(true);
    const b = await seed();
    const m1 = await measure(() => archiveBooking(b.id, v(b.updatedAt)));
    expect(m1.result.ok).toBe(true);
    expect(m1.m.statements).toBeLessThanOrEqual(m0.m.statements);
  });

  // ── [ARC-BK11] alta con servicio archivado ──────────────────────────────────────────────────────────────────────

  it("[ARC-BK11] dar un turno con un servicio archivado → rechazo, sin turno", async () => {
    const svc = await addService(db, T, { name: `Servicio archivado ${uniqueSuffix()}` });
    await db.service.update({ where: { id: svc }, data: { archivedAt: new Date(), archivedByUserId: T.userId } });
    asUser(T.userId);
    const before = await db.booking.count({ where: { tenantId: T.tenantId, serviceId: svc } });
    const when = new Date(Date.now() + 9 * DAY);
    when.setUTCHours(13, 0, 0, 0);
    const r = await createBooking({
      patientId: pat,
      serviceId: svc,
      practitionerId: T.practitionerId,
      scheduledFor: when.toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(ARCHIVE_COPY.serviceArchived);
    expect(await db.booking.count({ where: { tenantId: T.tenantId, serviceId: svc } })).toBe(before);
  });

  // ── [ARC-BK12] audit sin PHI y archivar nunca borra ─────────────────────────────────────────────────────────────

  it("[ARC-BK12] el audit solo lleva ids/enums y archivar (con versión) no borra ni audita `booking.delete`", async () => {
    const b = await seed();
    asUser(T.userId);
    expect((await archiveBooking(b.id)).ok).toBe(true);
    const [a] = await audits(b.id, "booking.archive");
    const payload = JSON.stringify(a?.payload ?? {});
    for (const s of Object.values(PHI)) expect(payload).not.toContain(s);
    expect(payload).not.toMatch(/Consulta/); // nombre del servicio

    const viaDelete = await seed();
    const r = await archiveBooking(viaDelete.id, v(viaDelete.updatedAt));
    expect(r.ok).toBe(true);
    expect(await db.booking.count({ where: { id: viaDelete.id } })).toBe(1);
    expect((await row(viaDelete.id)).archivedAt).toBeInstanceOf(Date);
    expect(await audits(viaDelete.id, "booking.delete")).toHaveLength(0);
  });
  // ── [ARC-BK-W1] [ARC-BK-ICS1] escrituras y lecturas por id de un archivado (C-ARC4 (d)) ─────────────────────────

  it("[ARC-BK-W1] notas, Recepción, copago y el reintento del alta sobre un archivado → copy, sin escribir", async () => {
    const b = await seedArchived();
    const before = await snapshot(b.id);
    asUser(T.userId);
    const notes = await updateBooking({ id: b.id, notes: "nota nueva", expectedUpdatedAt: v(b.updatedAt) });
    expect(notes).toMatchObject({ ok: false, error: ARCHIVE_COPY.bookingArchived });
    const llego = await markReceptionAction(b.id, "llego", v(b.updatedAt));
    expect(llego).toMatchObject({ ok: false, error: ARCHIVE_COPY.bookingArchived });
    const paid = await setBookingCopagoPaid(b.id, { paid: true, method: "CASH" }, v(b.updatedAt));
    expect(paid).toEqual({ ok: false, error: ARCHIVE_COPY.bookingArchived });
    // El mismo modal que lo creó reintenta con su clave: la rama `update` del upsert lo reactivaría (23514).
    const again = await createBooking({
      patientId: pat,
      serviceId: T.serviceId,
      practitionerId: T.practitionerId,
      scheduledFor: b.scheduledFor.toISOString(),
      durationMin: 45,
      idempotencyKey: b.idempotencyKey,
      // Los avisos forzables (franja, cupo) van antes de la tx que escribe: se pasan para llegar al upsert.
      allowOutOfHours: true,
      allowOverbooking: true,
      allowSamePatientDay: true,
      allowPatientOverlap: true,
      allowBlocked: true,
    });
    expect(again).toMatchObject({ ok: false, error: ARCHIVE_COPY.bookingArchived });
    expect(await snapshot(b.id)).toEqual(before);
    expect((await row(b.id)).notes).toBeNull();
  });

  it("[ARC-BK-ICS1] `.ics` de un archivado: staff «en Archivados», paciente «fue cancelado»; inexistente, 404 de siempre", async () => {
    const b = await seedArchived();
    asUser(T.userId);
    const staff = await import("@/app/(app)/agenda/turno/[id]/calendario/route");
    const s1 = await staff.GET(new Request(`http://app.test/agenda/turno/${b.id}/calendario`), { params: { id: b.id } });
    expect(s1.status).toBe(404);
    expect(await s1.text()).toBe(ARCHIVE_COPY.bookingArchived);
    const s2 = await staff.GET(new Request(`http://app.test/agenda/turno/nope/calendario`), { params: { id: "nope-arcbk" } });
    expect(s2.status).toBe(404);
    expect(await s2.text()).toBe("Not found");

    const patient = await import("@/app/(booking)/booking/[id]/ics/route");
    const t = signBookingIcsToken({ bookingId: b.id, patientId: pat, tenantId: T.tenantId, scheduledFor: b.scheduledFor, now: new Date() });
    const p1 = await patient.GET(new Request(`http://app.test/booking/${b.id}/ics?t=${encodeURIComponent(t)}`), { params: { id: b.id } });
    expect(p1.status).toBe(404);
    const body = await p1.text();
    expect(body).toBe(BOOKING_ARCHIVED_PATIENT_ICS_COPY);
    expect(body).not.toMatch(/Archivad/);
  });

  // ── [ARC-BK-VIS*] cobertura en base del predicado de ARC-VIS (nacen `it`) ─────────────────────────────────────

  /** Par archivado + cancelado de control, en una ventana propia (lejos de los demás fixtures). */
  async function visPair() {
    const archived = await seedArchived();
    const control = await seed({ status: "CANCELLED" });
    const times = [archived.scheduledFor, control.scheduledFor].map((d) => +d);
    return { archived, control, from: new Date(Math.min(...times) - HOUR), to: new Date(Math.max(...times) + 2 * HOUR) };
  }

  it("[ARC-BK-VIS1] la agenda no trae un turno archivado; el cancelado sin archivar sí (control)", async () => {
    const p = await visPair();
    asUser(T.userId);
    const agenda = (await listAgendaBookings({ from: p.from, to: p.to, includeCancelled: true })).map((b) => b.id);
    expect(agenda).toContain(p.control.id);
    expect(agenda).not.toContain(p.archived.id);
    const range = (await listBookingsInRange({ from: p.from, to: p.to })).map((b) => b.id);
    expect(range).toContain(p.control.id);
    expect(range).not.toContain(p.archived.id);
  });

  it("[ARC-BK-VIS2] Reportes (`reportBookingBaseSql`) no cuenta el archivado; sí el cancelado de control", async () => {
    const p = await visPair();
    const rows = await runWithRls(T.tenantId, (tx) =>
      tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT b.id FROM "Booking" b
                    WHERE b."tenantId" = ${T.tenantId} AND b.id IN (${p.archived.id}, ${p.control.id})
                      AND ${reportBookingBaseSql("b", new Date())}`
      )
    );
    expect(rows.map((r) => r.id)).toEqual([p.control.id]);
  });

  it("[ARC-BK-VIS3] el vínculo «turno conmigo» usa el mismo índice con y sin el predicado de archivado (EXPLAIN)", async () => {
    // Mismo SQL que `patientsLinkedToPractitioner` (`lib/visibility.ts`, rama de turnos), con el helper real. El control
    // es el mismo fragmento sin `AND "b"."archivedAt" IS NULL` (lo que había antes de BC4): el plan no tiene que cambiar
    // de índice. Con datos chicos el planner elige `Booking_tenantId_practitionerId…` en vez de `Booking_hcr_mine_idx`
    // (costo, no imposibilidad); que use el parcial con volumen lo mide ARC-PERF con el fixture de 50k.
    const { notLapsedPublicHoldSql } = await import("@/lib/booking-visibility");
    const now = new Date();
    const vis = notLapsedPublicHoldSql(now, "b");
    const legacyStrings = vis.strings.map((x) => x.replace(/\s*AND "?b"?\."archivedAt" IS NULL/, ""));
    const legacy = Prisma.sql(
      Object.assign([...legacyStrings], { raw: legacyStrings }) as unknown as TemplateStringsArray,
      ...vis.values
    );
    expect(legacy.sql).not.toContain("archivedAt");
    const indexesOf = async (frag: Prisma.Sql) => {
      const plan = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
        return tx.$queryRaw<{ "QUERY PLAN": string }[]>(
          Prisma.sql`EXPLAIN SELECT b."patientId" FROM "Booking" b
                      WHERE b."tenantId" = ${T.tenantId} AND b."practitionerId" = ${T.practitionerId}
                        AND b."patientId" IS NOT NULL AND b."patientId" = ANY(${[pat]}::text[])
                        AND b."status" <> 'CANCELLED'
                        AND ${frag}`
        );
      });
      // ARC-BK (W2): «Index Scan using X» y también «Bitmap Index Scan on X» (con más filas en la base del Docker el
      // planner pasa a bitmap y el regex viejo, solo «using», no veía ningún índice: falso rojo en :owner/:service).
      return plan.map((r) => r["QUERY PLAN"]).join("\n").match(/(?:using|Index Scan on) "?[A-Za-z0-9_]+"?/g) ?? [];
    };
    const withArchive = await indexesOf(vis);
    expect(withArchive.length).toBeGreaterThan(0);
    expect(withArchive).toEqual(await indexesOf(legacy));
  });
});

/**
 * CF6c · SUP-SCOPE (W1) · alcance de la supresión a pedido (ADR-054). Contratos C-SUP1 (alcance y rechazos), C-SUP3 (lista
 * cerrada, con P0C-8), C-SUP8 (sin nombre ni DNI), C-SUP12 (flag) y S12 (`scopeHash`) de `wip-20/cf6-design-sup-leg.md`.
 * Símbolo real: `readErasureScope` / `getErasureScopeInTx` de `lib/patient-erasure-scope-internal.ts` (canal service). Los
 * fixtures van con el owner (`tests/helpers/erasure-fixture.ts`), con FKs, CHECKs y guards vivos.
 *
 *   [CF6-SCOPE1..16] una ficha por cada fila de C-SUP3 (en el orden de la tabla) → RETAIN con su código, con el flag prendido
 *                    y apagado (un documento compartido arrastra su evolución).
 *   [CF6-SCOPE17]    atención presunta (D-CF6-C3): un turno pasado sin cerrar, o uno con marca de recepción → ATTENDED.
 *   [CF6-SCOPE18]    la fixture de tres consultorios: A (turno futuro, cancelado, ausente sin cargo, cobertura, contacto,
 *                    Payment UNPAID en 0, WhatsApp, pedido de cambio y de vínculo, import, audits, campanas y mails) → ERASE
 *                    con sus conteos; B → CLINICAL_NOTE + LEGACY_TEXT + ATTENDED; C → BOOKING_PAID. Sin PHI en la salida.
 *   [CF6-SCOPE19]    `eraseRecords: false` → A sale RETAIN [TERMS_PENDING] (C-SUP12) y el hash cambia.
 *   [CF6-SCOPE20]    cuenta con una Membership ARCHIVADA → `refusal: "staff"` sin leer fichas; superadmin → staff;
 *                    Practitioner / SupportSession sin membresía → staff_history; inexistente → not_found.
 *   [CF6-SCOPE21]    el hash es estable entre lecturas y ante archivar la cuenta (S3), y cambia al cargar una evolución en A;
 *                    con `forUpdate` las fichas quedan tomadas (otra tx con NOWAIT → 55P03) y el hash es el mismo.
 *   [CF6-SCOPE22]    fuera del alcance: una ficha con el mismo DNI y email sin vincular, y una ficha con el rastro de U que
 *                    hoy está vinculada a OTRA cuenta (SUP-SCOPE-H1).
 *   [CF6-SCOPE23]    P0C-8: plan CANCELLED con seña PENDING → [PROGRAM]; seña PAID a mano asignada (chargeId NULL) →
 *                    [PROGRAM, CHARGE] (+ BOOKING_PAID: el trigger de M38 suma la seña al turno); cargo de turno de plan (`planRuleId`) → [PROGRAM, FEE].
 *
 * Corre en los 3 roles (`test:integration`, `:owner`, `:service`): `prismaService` es el owner en los dos primeros y
 * `kinesoft_service` en el tercero.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { getErasureScopeInTx, readErasureScope } from "@/lib/patient-erasure-scope-internal";
import { ERASURE_EVIDENCE_REASONS, type ErasureEvidenceReason, type ErasureScope } from "@/lib/patient-erasure-types";
import {
  addBookingFee,
  addDepositAllocation,
  addLinkedPatient,
  addPlanDeposit,
  addPlanWithBookings,
  addPortalAccount,
  addSentinelBooking,
  cleanupErasureFixture,
  createErasureFixture,
  evidenceCtx,
  planRule,
  seedErasureEvidence,
  type ErasureFixture,
  type EvidenceCtx,
} from "@/tests/helpers/erasure-fixture";
import { createEphemeralTenant, ownerClient, sweepOrphanTestTenants, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const T_OUT = 120_000;

describe.skipIf(!RUN)("CF6c SUP-SCOPE · alcance de la supresión", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let ctx: EvidenceCtx;
  let fx: ErasureFixture;
  const tenants: EphemeralTenant[] = [];
  const userIds: string[] = [];

  /** Cuenta nueva con UNA ficha vinculada en T. */
  async function accountWithPatient(t: EphemeralTenant = T) {
    const acc = await addPortalAccount(db);
    userIds.push(acc.userId);
    const patientId = await addLinkedPatient(db, t, { userId: acc.userId, sentinel: acc.sentinel });
    return { ...acc, patientId };
  }
  const scope = (userId: string, eraseRecords = true) => readErasureScope(userId, { eraseRecords });
  /** Sin PHI (C-SUP8): ningún centinela de nombre, DNI, email o teléfono en lo que devuelve. */
  const noPhi = (s: ErasureScope, sentinels: readonly string[]) => {
    const json = JSON.stringify(s).toLowerCase();
    for (const x of sentinels) expect(json).not.toContain(x.toLowerCase());
  };

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db).catch(() => 0);
    T = await createEphemeralTenant(db);
    tenants.push(T);
    ctx = evidenceCtx(T);
    fx = await createErasureFixture(db);
  }, T_OUT);

  afterAll(async () => {
    await fx?.cleanup();
    await cleanupErasureFixture(db, { userIds, tenants });
    await db?.$disconnect();
  }, T_OUT);

  // ── [CF6-SCOPE1..16] una ficha por fila de C-SUP3 ──────────────────────────────────────────────────────────────

  ERASURE_EVIDENCE_REASONS.forEach((code: ErasureEvidenceReason, i) => {
    it(`[CF6-SCOPE${i + 1}] ${code}: la ficha se conserva con su código (flag prendido y apagado)`, async () => {
      const acc = await accountWithPatient();
      const expected = await seedErasureEvidence(db, ctx, acc.patientId, code);
      expect(expected).toContain(code);
      for (const eraseRecords of [true, false]) {
        const s = await scope(acc.userId, eraseRecords);
        expect(s.refusal).toBeNull();
        expect(s.records).toHaveLength(1);
        expect(s.records[0]).toMatchObject({ tenantId: T.tenantId, patientId: acc.patientId, verdict: "RETAIN", reasons: expected });
        noPhi(s, [acc.sentinel]);
      }
    });
  });

  it("[CF6-SCOPE17] atención presunta: turno pasado sin cerrar o con marca de recepción → ATTENDED", async () => {
    const pastPending = await accountWithPatient();
    await addSentinelBooking(db, T, pastPending.patientId, { sentinel: "x", status: "PENDING", days: -1 });
    const arrived = await accountWithPatient();
    await addSentinelBooking(db, T, arrived.patientId, { sentinel: "x", status: "CONFIRMED", days: 2, data: { arrivedAt: new Date() } });
    const attending = await accountWithPatient();
    await addSentinelBooking(db, T, attending.patientId, { sentinel: "x", status: "CONFIRMED", days: 2, data: { attendingAt: new Date() } });
    for (const a of [pastPending, arrived, attending]) {
      const s = await scope(a.userId);
      expect(s.records.map((r) => [r.verdict, r.reasons])).toEqual([["RETAIN", ["ATTENDED"]]]);
    }
    // Control: el mismo turno futuro sin marcas no conserva.
    const control = await accountWithPatient();
    await addSentinelBooking(db, T, control.patientId, { sentinel: "x", status: "PENDING", days: 1 });
    expect((await scope(control.userId)).records.map((r) => r.verdict)).toEqual(["ERASE"]);
  });

  // ── [CF6-SCOPE18..19] la fixture de tres consultorios ──────────────────────────────────────────────────────────

  it("[CF6-SCOPE18] A borrable con todo lo que no conserva; B con HC; C con plata; sin PHI", async () => {
    const s = await scope(fx.userId);
    expect(s.refusal).toBeNull();
    expect(s.accountArchived).toBe(false);
    const byTenant = new Map(s.records.map((r) => [r.tenantId, r]));
    expect(s.records).toHaveLength(3);
    expect(byTenant.get(fx.A.t.tenantId)).toMatchObject({
      patientId: fx.A.patientId,
      link: "LINKED",
      verdict: "ERASE",
      reasons: [],
      bookings: 3,
      futureBookings: 1,
    });
    expect(byTenant.get(fx.B.t.tenantId)).toMatchObject({
      patientId: fx.B.patientId,
      verdict: "RETAIN",
      reasons: ["CLINICAL_NOTE", "LEGACY_TEXT", "ATTENDED"],
      bookings: 1,
      futureBookings: 0,
    });
    expect(byTenant.get(fx.C.t.tenantId)).toMatchObject({
      patientId: fx.C.patientId,
      verdict: "RETAIN",
      reasons: ["BOOKING_PAID"],
      bookings: 1,
      futureBookings: 1,
    });
    const names = await db.tenant.findMany({ where: { id: { in: fx.tenants.map((t) => t.tenantId) } }, select: { id: true, name: true } });
    for (const t of names) expect(byTenant.get(t.id)?.tenantName).toBe(t.name);
    expect(s.scopeHash).toMatch(/^[0-9a-f]{64}$/);
    noPhi(s, [fx.sentinels.account, fx.sentinels.A, fx.sentinels.B, fx.sentinels.C, fx.email]);
  });

  it("[CF6-SCOPE19] con `eraseRecords: false` la borrable sale RETAIN [TERMS_PENDING] y el hash cambia", async () => {
    const on = await scope(fx.userId, true);
    const off = await scope(fx.userId, false);
    expect(off.eraseRecords).toBe(false);
    expect(off.records.find((r) => r.tenantId === fx.A.t.tenantId)).toMatchObject({ verdict: "RETAIN", reasons: ["TERMS_PENDING"] });
    // Las conservadas por ley no suman el flag.
    expect(off.records.find((r) => r.tenantId === fx.C.t.tenantId)?.reasons).toEqual(["BOOKING_PAID"]);
    expect(off.scopeHash).not.toBe(on.scopeHash);
  });

  // ── [CF6-SCOPE20] rechazos ─────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-SCOPE20] cuenta del equipo (membresía archivada, superadmin, profesional, soporte) o inexistente → rechazo sin fichas", async () => {
    const member = await accountWithPatient();
    await db.membership.create({
      data: { userId: member.userId, tenantId: T.tenantId, role: "ASSISTANT", clinical: false, acceptedAt: new Date(), disabledAt: new Date(), archivedAt: new Date(), archivedByUserId: T.userId },
    });
    const m = await scope(member.userId);
    expect(m).toMatchObject({ refusal: "staff", records: [] });

    const admin = await accountWithPatient();
    await db.userProfile.update({ where: { id: admin.userId }, data: { isPlatformAdmin: true } });
    expect(await scope(admin.userId)).toMatchObject({ refusal: "staff", records: [] });

    const other = await createEphemeralTenant(db);
    tenants.push(other);
    const prac = await accountWithPatient();
    await db.practitioner.create({ data: { tenantId: other.tenantId, userId: prac.userId, specialty: "Test" } });
    expect(await scope(prac.userId)).toMatchObject({ refusal: "staff_history", records: [] });

    const support = await accountWithPatient();
    await db.supportSession.create({
      data: { tenantId: other.tenantId, superadminId: support.userId, reason: "Prueba de soporte", endedAt: new Date() },
    });
    expect(await scope(support.userId)).toMatchObject({ refusal: "staff_history", records: [] });

    const ghost = await scope("test-user-sup-no-existe");
    expect(ghost).toMatchObject({ refusal: "not_found", records: [], accountArchived: false });
  });

  // ── [CF6-SCOPE21] scopeHash y forUpdate ────────────────────────────────────────────────────────────────────────

  it("[CF6-SCOPE21] el hash es estable, ignora el archivado de la cuenta y cambia con una evolución; forUpdate toma las fichas", async () => {
    const a = await accountWithPatient();
    // Segunda ficha en otro consultorio (el único `Patient_tenantId_userId_key` admite una por consultorio y cuenta).
    const t2 = await createEphemeralTenant(db);
    tenants.push(t2);
    await addLinkedPatient(db, t2, { userId: a.userId, sentinel: a.sentinel });
    await addSentinelBooking(db, T, a.patientId, { sentinel: "x", status: "CONFIRMED", days: 6 });

    const h1 = (await scope(a.userId)).scopeHash;
    expect((await scope(a.userId)).scopeHash).toBe(h1);

    // S3: archivar la cuenta pasa cada ficha a UNLINKED (rastro) y no cambia el hash.
    const at = new Date();
    await db.userProfile.update({
      where: { id: a.userId },
      data: { archivedAt: at, archivedReason: "portal_self", disabledAt: at, disabledReason: "portal_account_archived" },
    });
    await db.$executeRaw`UPDATE "Patient" SET "portalUnlinkedUserId" = "userId", "portalUnlinkedAt" = ${at}, "userId" = NULL
                          WHERE "userId" = ${a.userId}`;
    const archived = await scope(a.userId);
    expect(archived.accountArchived).toBe(true);
    expect(archived.records.map((r) => r.link)).toEqual(["UNLINKED", "UNLINKED"]);
    expect(archived.scopeHash).toBe(h1);

    // forUpdate: misma clasificación y las dos fichas tomadas hasta el fin de la tx.
    let lockedHash = "";
    let nowaitCode: string | null = null;
    await prismaService.$transaction(async (tx) => {
      const s = await getErasureScopeInTx(tx, a.userId, { eraseRecords: true, forUpdate: true });
      lockedHash = s.scopeHash;
      const other = ownerClient();
      try {
        await other.$transaction(async (o) => {
          await o.$queryRaw`SELECT id FROM "Patient" WHERE id = ${a.patientId} FOR UPDATE NOWAIT`;
        });
      } catch (e) {
        nowaitCode = String((e as { meta?: { code?: string } }).meta?.code ?? (e as Error).message);
      } finally {
        await other.$disconnect();
      }
    });
    expect(lockedHash).toBe(h1);
    expect(nowaitCode).toMatch(/55P03|could not obtain lock/);

    // Una evolución en la borrable cambia el veredicto y el hash.
    await seedErasureEvidence(db, ctx, a.patientId, "CLINICAL_NOTE");
    const after = await scope(a.userId);
    expect(after.records.find((r) => r.patientId === a.patientId)).toMatchObject({ verdict: "RETAIN", reasons: ["CLINICAL_NOTE"] });
    expect(after.scopeHash).not.toBe(h1);
  });

  // ── [CF6-SCOPE22] fuera del alcance ────────────────────────────────────────────────────────────────────────────

  it("[CF6-SCOPE22] ni el homónimo sin vincular ni la ficha que hoy es de otra cuenta entran al alcance", async () => {
    const a = await accountWithPatient();
    const linked = await db.patient.findUniqueOrThrow({ where: { id: a.patientId }, select: { documentId: true, email: true } });
    const t2 = await createEphemeralTenant(db);
    tenants.push(t2);
    // Mismo DNI y email, sin vincular (otro consultorio): S1, nunca por DNI ni por email.
    const twin = await db.patient.create({
      data: { tenantId: t2.tenantId, firstName: "Ana", lastName: "Paz", documentId: linked.documentId, email: linked.email },
      select: { id: true },
    });
    // Rastro de U, pero hoy vinculada a la cuenta V (`linkPatientCas` no limpia el rastro).
    const v = await addPortalAccount(db);
    userIds.push(v.userId);
    const t3 = await createEphemeralTenant(db);
    tenants.push(t3);
    const relinked = await db.patient.create({
      data: { tenantId: t3.tenantId, firstName: "Ana", lastName: "Paz", userId: v.userId, portalUnlinkedUserId: a.userId, portalUnlinkedAt: new Date() },
      select: { id: true },
    });
    const s = await scope(a.userId);
    expect(s.records.map((r) => r.patientId)).toEqual([a.patientId]);
    expect(JSON.stringify(s)).not.toContain(twin.id);
    expect(JSON.stringify(s)).not.toContain(relinked.id);
    // Y para V, su ficha es suya.
    expect((await scope(v.userId)).records.map((r) => [r.patientId, r.link])).toEqual([[relinked.id, "LINKED"]]);
  });

  // ── [CF6-SCOPE23] P0C-8 (M38) ──────────────────────────────────────────────────────────────────────────────────

  it("[CF6-SCOPE23] seña PENDING de un plan cancelado → PROGRAM; seña PAID a mano asignada → PROGRAM + CHARGE; cargo de turno de plan → PROGRAM + FEE", async () => {
    // (1) Plan CANCELLED con la seña PENDING.
    const one = await accountWithPatient();
    const p1 = await addPlanWithBookings(db, ctx, one.patientId, { withRule: true });
    await addPlanDeposit(db, ctx, { programId: p1.programId, patientId: one.patientId });
    await db.treatmentProgram.update({ where: { id: p1.programId }, data: { status: "CANCELLED" } });
    expect((await scope(one.userId)).records.map((r) => r.reasons)).toEqual([["PROGRAM"]]);

    // (2) Seña cobrada a mano y asignada a un turno del plan: la asignación tiene `chargeId` NULL (sin JOIN a OnlineCharge).
    const two = await accountWithPatient();
    const p2 = await addPlanWithBookings(db, ctx, two.patientId, { withRule: true, bookings: [{ status: "CONFIRMED", days: 3 }] });
    const dep = await addPlanDeposit(db, ctx, { programId: p2.programId, patientId: two.patientId }, { paid: true });
    await addDepositAllocation(db, ctx, { depositId: dep, programId: p2.programId, patientId: two.patientId, bookingId: p2.bookingIds[0] });
    const alloc = await db.onlineChargeAllocation.findFirstOrThrow({ where: { depositId: dep }, select: { chargeId: true } });
    expect(alloc.chargeId).toBeNull();
    // El trigger de M38 `booking_online_deposit_total()` suma la asignación al turno (`onlineDepositCents`): ese turno
    // queda pagado con la seña, así que además sale BOOKING_PAID (la enmienda P0C-8 (d) decía solo PROGRAM + CHARGE).
    const paidBooking = await db.booking.findUniqueOrThrow({ where: { id: p2.bookingIds[0] }, select: { onlineDepositCents: true } });
    expect(paidBooking.onlineDepositCents).toBeGreaterThan(0);
    expect((await scope(two.userId)).records.map((r) => r.reasons)).toEqual([["PROGRAM", "CHARGE", "BOOKING_PAID"]]);
    // CHARGE sale de la asignación misma (por su `patientId`, sin JOIN a OnlineCharge): no hay ningún OnlineCharge.
    expect(await db.onlineCharge.count({ where: { patientId: two.patientId } })).toBe(0);

    // (3) Ausente en un turno del plan con el cargo de la regla del plan (`planRuleId`, `ruleId` NULL).
    const three = await accountWithPatient();
    const p3 = await addPlanWithBookings(db, ctx, three.patientId, { withRule: true, bookings: [{ status: "NO_SHOW", days: -2 }] });
    await addBookingFee(db, ctx, { bookingId: p3.bookingIds[0], patientId: three.patientId, planRuleId: await planRule(db, ctx) });
    expect((await scope(three.userId)).records.map((r) => r.reasons)).toEqual([["PROGRAM", "FEE"]]);
  });
});

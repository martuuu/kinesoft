/**
 * BC3 W1 · AUS-4BK · [AUS-4B*] la 4B de F2 contra Postgres (M33): la marca «A cargo de la OS» de 3A
 * (`setBookingCopagoPayer`) y «Confirmar la OS con cuánto pagó» (`setBookingInsurerPaidAmount`,
 * `getInsurerPaidProposal`, en `lib/booking-insurer-defer.ts` sobre `lib/booking-insurer-paid.ts`). C-4B y D-4B-1..9.
 *
 *   [AUS-4B1] Pasar a la OS escribe la marca (cuándo, quién, el copago que regía) en el mismo UPDATE que el copago 0.
 *   [AUS-4B2] Confirmar con monto: gate `billing.manage`, sugerido = arancel + copago que tomó la OS, escribe
 *             `insurerPaidAt` + `insurerPaidCents`; stale, replay, ya confirmada, invitado, otro consultorio, inválidos.
 *   [AUS-4B3] Diferencia tildada → `copagoCents = D` en la misma tx; vuelve a «Por cobrar» y se cobra con el «Cobrar»
 *             de siempre. Recalculada con el turno bloqueado: distinta → `differenceChanged`; link vivo → `online`.
 *   [AUS-4B4] Destildada → nada más que la confirmación.
 *   [AUS-4B5] Desconfirmar limpia los dos campos — `it.fails` hasta W2 (AUS-BK, `toggleBilling` en `lib/bookings.ts`).
 *   [AUS-4B6] Caja e Ingresos cuentan `insurerPaidCents` — `it.fails` hasta W2 (AUS-$, fragmento único).
 *   [AUS-4B8] Volver al paciente antes del pago de la OS limpia la marca; después la conserva (D-4B-9).
 *   ([AUS-4B7], «Pendiente de la OS» en Reportes (d), es de REP+S en W3.)
 *
 * Símbolos reales; se mockean solo la sesión y `next/cache` (integration-setup). Corre en los 3 roles:
 * `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getInsurerPaidProposal, setBookingCopagoPayer, setBookingInsurerPaidAmount } from "@/lib/booking-insurer-defer";
import { COPAGO_PAYER_COPY } from "@/lib/booking-insurer-defer-logic";
import { INSURER_PAID_COPY, insurerDifferenceOffer } from "@/lib/booking-insurer-paid-logic";
import { setBookingCopagoPaid, setBookingInsurerPaid } from "@/lib/bookings";
import { COLLECT_COPY } from "@/lib/booking-collect";
import { STALE_ERROR } from "@/lib/bookings-constants";
import { copagoOwedCents } from "@/lib/copago-owed";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import { getRevenue } from "@/lib/dashboard";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { runWithRls } from "@/lib/rls";
import type { CollectedGroup } from "@/lib/caja-types";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import { asUser } from "@/tests/helpers/actor";
import { createPlan } from "@/tests/helpers/plan-factory";
import { realtimeFake, revalidatePathSpy } from "@/tests/helpers/integration-setup";
import {
  addInsurer,
  addPatient,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const COPAGO = 6_000_00;
const FEE = 12_000_00;
const INSURER = { to: "insurer" } as const;
const v = (d: Date | string) => new Date(d).toISOString();
const key = () => randomUUID();

describe.skipIf(!RUN)("[AUS-4B] 4B de F2: marca «A cargo de la OS» y confirmar con monto (server)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let pat: string;
  let secretaria: { userId: string };
  let facturacion: { userId: string };
  let acc: string;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    const insurerId = await addInsurer(db, T, { name: `OSDE ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: FEE });
    pat = await addPatient(db, T);
    await db.coverage.create({ data: { patientId: pat, insurer: "OSDE", insurerId } });
    secretaria = await addStaff(db, T, "ASSISTANT");
    facturacion = await addStaff(db, T, "BILLING");
    acc = `aus4b-acc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "MpAccount" (id, "tenantId", "practitionerId", kind, "mpUserId", "liveMode", "webhookRef", "linksDelegated",
        status, "connectedByUserId", "connectedAt", "updatedAt")
      VALUES (${acc}, ${T.tenantId}, ${T.practitionerId}, 'PRACTITIONER'::"MpAccountKind", '123456789', false,
        ${randomBytes(16).toString("base64url")}, true, 'ACTIVE'::"MpAccountStatus", ${T.userId},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  type SeedOpts = { tenant?: EphemeralTenant; patientId?: string | null; copagoCents?: number | null; status?: "COMPLETED" | "CANCELLED" };
  /** Turno suelto atendido hace 2 h (sembrado con el owner client). */
  async function seed(o: SeedOpts = {}) {
    const t = o.tenant ?? T;
    const patientId = o.patientId === undefined ? (t === T ? pat : null) : o.patientId;
    return db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        guestName: patientId === null ? "Invitada" : undefined,
        practitionerId: t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() - 2 * 3_600_000),
        durationMin: 45,
        status: o.status ?? "COMPLETED",
        paymentStatus: "UNPAID",
        copagoCents: o.copagoCents === undefined ? null : o.copagoCents,
        idempotencyKey: randomUUID(),
      },
    });
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  const audits = (id: string) =>
    db.auditEvent.findMany({ where: { entityId: id, action: { startsWith: "booking." } }, orderBy: { createdAt: "asc" }, select: { action: true, actorId: true, payload: true } });
  const snapshot = async (id: string) => {
    const r = await row(id);
    return {
      copagoCents: r.copagoCents,
      updatedAt: +r.updatedAt,
      insurerPaidAt: r.insurerPaidAt,
      insurerPaidCents: r.insurerPaidCents,
      copagoInsurerAt: r.copagoInsurerAt,
      audits: (await audits(id)).length,
    };
  };
  /** Pasado a la OS por la Secretaría (3A), devuelve la fila fresca. */
  async function deferred(o: SeedOpts = {}) {
    const b = await seed(o);
    asUser(secretaria.userId);
    const r = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key());
    if (!r.ok) throw new Error(r.error);
    return row(b.id);
  }
  const NO_DIFF = (paidCents: number) => ({ paidCents, collectDifferenceCents: null });

  // ── [AUS-4B1] / [AUS-4B8] ─────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-4B1] pasar a la OS escribe la marca con el copago que regía (escalera u override propio) y quién", async () => {
    const b = await seed();
    asUser(secretaria.userId);
    const r = await setBookingCopagoPayer(b.id, INSURER, v(b.updatedAt), key());
    expect(r).toMatchObject({ ok: true, data: { copagoCents: 0, copagoInsurerCents: COPAGO, replayed: false } });
    const after = await row(b.id);
    expect(after).toMatchObject({ copagoCents: 0, copagoInsurerById: secretaria.userId, copagoInsurerCents: COPAGO, insurerPaidAt: null, insurerPaidCents: null });
    expect(after.copagoInsurerAt).toBeInstanceOf(Date);
    expect(Math.abs(+after.copagoInsurerAt! - Date.now())).toBeLessThan(60_000);
    // El audit de 3A no cambia de forma (el backfill de M33 y la sugerencia lo leen).
    expect((await audits(b.id))[0].payload).toMatchObject({ fromCents: COPAGO, toCents: 0 });

    const own = await seed({ copagoCents: 4_321_00 });
    expect(await setBookingCopagoPayer(own.id, INSURER, v(own.updatedAt), key())).toMatchObject({ ok: true });
    expect(await row(own.id)).toMatchObject({ copagoCents: 0, copagoInsurerCents: 4_321_00 });
  });

  it("[AUS-4B8] volver al paciente ANTES del pago de la OS limpia la marca", async () => {
    const d = await deferred();
    asUser(secretaria.userId);
    const r = await setBookingCopagoPayer(d.id, { to: "patient", amountCents: 3_000_00 }, v(d.updatedAt), key());
    expect(r).toMatchObject({ ok: true, data: { copagoCents: 3_000_00, copagoInsurerCents: null } });
    expect(await row(d.id)).toMatchObject({ copagoCents: 3_000_00, copagoInsurerAt: null, copagoInsurerById: null, copagoInsurerCents: null });
  });

  it("[AUS-4B8] volver al paciente DESPUÉS del pago de la OS conserva la marca (D-4B-9) y sugiere la diferencia", async () => {
    const d = await deferred();
    asUser(T.userId);
    const os = await setBookingInsurerPaidAmount(d.id, NO_DIFF(FEE + 1_000_00), v(d.updatedAt), key());
    if (!os.ok) throw new Error(os.error);
    const before = await row(d.id);
    asUser(secretaria.userId);
    // P4: esperado FEE + COPAGO, pagó FEE + 1.000 → la diferencia sugerida es COPAGO − 1.000.
    const { getCopagoPayerSuggestion } = await import("@/lib/booking-insurer-defer");
    expect(await getCopagoPayerSuggestion(d.id)).toEqual({ ok: true, data: { suggestedCents: COPAGO - 1_000_00 } });
    const r = await setBookingCopagoPayer(d.id, { to: "patient", amountCents: 5_000_00 }, os.data.updatedAt, key());
    expect(r).toMatchObject({ ok: true, data: { copagoCents: 5_000_00, copagoInsurerCents: COPAGO } });
    const after = await row(d.id);
    expect(after).toMatchObject({ copagoCents: 5_000_00, copagoInsurerCents: COPAGO, copagoInsurerById: secretaria.userId, insurerPaidCents: FEE + 1_000_00 });
    expect(+after.copagoInsurerAt!).toBe(+before.copagoInsurerAt!);
  });

  // ── [AUS-4B2] ─────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-4B2] la propuesta: arancel + copago que tomó la OS (P4); sin marca solo el arancel; gate billing.manage", async () => {
    const d = await deferred();
    asUser(facturacion.userId);
    const p = await getInsurerPaidProposal(d.id);
    expect(p).toMatchObject({ ok: true, data: { feeCents: FEE, copagoInsurerCents: COPAGO, expectedCents: FEE + COPAGO, alreadyConfirmed: false } });
    if (!p.ok) return;
    // El modal calcula la diferencia con la MISMA función que el server.
    expect(insurerDifferenceOffer(p.data, FEE)).toMatchObject({ differenceCents: COPAGO, offer: true, checked: true });

    const plain = await seed();
    expect(await getInsurerPaidProposal(plain.id)).toMatchObject({ ok: true, data: { expectedCents: FEE, copagoInsurerCents: null } });
    asUser(secretaria.userId);
    expect(await getInsurerPaidProposal(d.id)).toEqual({ ok: false, error: COLLECT_COPY.insurerOnly });
    const foreign = await seed({ tenant: O });
    asUser(T.userId);
    expect(await getInsurerPaidProposal(foreign.id)).toEqual({ ok: false, error: "Turno no encontrado." });
  });

  it("[AUS-4B2] confirmar con monto (Facturación): fecha + monto, copago intacto, audit sin PHI, updatedAt nuevo", async () => {
    const d = await deferred();
    asUser(facturacion.userId);
    revalidatePathSpy.mockClear();
    const k = key();
    const r = await setBookingInsurerPaidAmount(d.id, NO_DIFF(FEE + COPAGO), v(d.updatedAt), k);
    expect(r).toMatchObject({ ok: true, data: { insurerPaidCents: FEE + COPAGO, copagoCents: 0, differenceCents: 0, replayed: false } });
    if (!r.ok) return;
    const after = await row(d.id);
    expect(after).toMatchObject({ insurerPaidCents: FEE + COPAGO, copagoCents: 0, paymentStatus: "UNPAID", copagoPaidAt: null, copagoInsurerCents: COPAGO });
    expect(after.insurerPaidAt?.toISOString()).toBe(r.data.insurerPaidAt);
    expect(r.data.updatedAt).toBe(after.updatedAt.toISOString());
    expect(+after.updatedAt).toBeGreaterThan(+d.updatedAt);
    const a = (await audits(d.id)).at(-1)!;
    expect(a).toMatchObject({ action: "booking.insurer_paid", actorId: facturacion.userId });
    expect(a.payload).toEqual({
      idempotencyKey: k,
      paidCents: FEE + COPAGO,
      feeCents: FEE,
      copagoInsurerCents: COPAGO,
      expectedCents: FEE + COPAGO,
      differenceCents: 0,
      collectedDifferenceCents: 0,
    });
    expect(revalidatePathSpy).toHaveBeenCalledWith(`/pacientes/${pat}`);
  });

  it("[AUS-4B2] la OS rechazó ($0): se confirma con 0 (no con el arancel)", async () => {
    const b = await seed();
    asUser(T.userId);
    expect(await setBookingInsurerPaidAmount(b.id, NO_DIFF(0), v(b.updatedAt), key())).toMatchObject({ ok: true, data: { insurerPaidCents: 0 } });
    expect(await row(b.id)).toMatchObject({ insurerPaidCents: 0 });
  });

  it("[AUS-4B2] versión vieja → stale; misma clave → replay sin escribir; ya confirmada → alreadyConfirmed", async () => {
    const b = await seed();
    await db.booking.update({ where: { id: b.id }, data: { notes: "otra pestaña" } });
    const before = await snapshot(b.id);
    asUser(T.userId);
    expect(await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(b.updatedAt), key())).toEqual({ ok: false, error: STALE_ERROR, code: "stale" });
    expect(await snapshot(b.id)).toEqual(before);

    const fresh = await row(b.id);
    const k = key();
    const first = await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(fresh.updatedAt), k);
    expect(first).toMatchObject({ ok: true, data: { replayed: false } });
    const mid = await snapshot(b.id);
    const again = await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(fresh.updatedAt), k);
    expect(again).toMatchObject({ ok: true, data: { replayed: true, insurerPaidCents: FEE } });
    if (first.ok && again.ok) expect(again.data.updatedAt).toBe(first.data.updatedAt);
    expect(await snapshot(b.id)).toEqual(mid);
    const now = await row(b.id);
    expect(await setBookingInsurerPaidAmount(b.id, NO_DIFF(1), v(now.updatedAt), key())).toEqual({
      ok: false,
      error: INSURER_PAID_COPY.blocks.alreadyConfirmed,
      code: "alreadyConfirmed",
    });
    expect(await snapshot(b.id)).toEqual(mid);
  });

  it("[AUS-4B2] doble envío en paralelo con la misma clave: un write y un audit (el lock los serializa)", async () => {
    const b = await seed();
    asUser(T.userId);
    const k = key();
    const [x, y] = await Promise.all([
      setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(b.updatedAt), k),
      setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(b.updatedAt), k),
    ]);
    expect([x.ok, y.ok]).toEqual([true, true]);
    if (!x.ok || !y.ok) return;
    expect([x.data.replayed, y.data.replayed].sort()).toEqual([false, true]);
    expect((await audits(b.id)).filter((e) => e.action === "booking.insurer_paid")).toHaveLength(1);
  });

  it("[AUS-4B2] Secretaría → insurerOnly; invitado → noPatient; otro consultorio → no encontrado; inválidos → invalid", async () => {
    const b = await seed();
    const before = await snapshot(b.id);
    asUser(secretaria.userId);
    expect(await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(b.updatedAt), key())).toEqual({ ok: false, error: COLLECT_COPY.insurerOnly, code: "forbidden" });
    asUser(T.userId);
    for (const bad of [{ paidCents: -1, collectDifferenceCents: null }, { paidCents: 1.5, collectDifferenceCents: null }, { paidCents: 100 }]) {
      expect(await setBookingInsurerPaidAmount(b.id, bad as never, v(b.updatedAt), key())).toEqual({ ok: false, error: INSURER_PAID_COPY.amountInvalid, code: "invalid" });
    }
    expect(await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(b.updatedAt), "no-uuid")).toMatchObject({ code: "invalid" });
    expect(await snapshot(b.id)).toEqual(before);

    const guest = await seed({ patientId: null });
    expect(await setBookingInsurerPaidAmount(guest.id, NO_DIFF(FEE), v(guest.updatedAt), key())).toMatchObject({ ok: false, code: "noPatient" });
    expect(await row(guest.id)).toMatchObject({ insurerPaidAt: null, insurerPaidCents: null });

    const foreign = await seed({ tenant: O });
    expect(await setBookingInsurerPaidAmount(foreign.id, NO_DIFF(FEE), v(foreign.updatedAt), key())).toEqual({ ok: false, error: "Turno no encontrado.", code: "notFound" });
    expect(await row(foreign.id)).toMatchObject({ insurerPaidAt: null, insurerPaidCents: null });
  });

  // ── [AUS-4B3] / [AUS-4B4] ─────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-4B3] pagó menos con la diferencia tildada → copago D en la misma tx → «Por cobrar» D → cobro a mano D", async () => {
    const d = await deferred();
    const D = COPAGO; // pagó solo el arancel
    asUser(T.userId);
    const r = await setBookingInsurerPaidAmount(d.id, { paidCents: FEE, collectDifferenceCents: D }, v(d.updatedAt), key());
    expect(r).toMatchObject({ ok: true, data: { insurerPaidCents: FEE, copagoCents: D, differenceCents: D } });
    if (!r.ok) return;
    const owed = await row(d.id);
    expect(owed).toMatchObject({ copagoCents: D, paymentStatus: "UNPAID", insurerPaidCents: FEE, copagoInsurerCents: COPAGO });
    expect(copagoOwedCents({ ...owed, arrivedAt: null } as unknown as BookingDTO)).toBe(D);
    const a = (await audits(d.id)).at(-1)!;
    expect(a.payload).toMatchObject({ paidCents: FEE, expectedCents: FEE + COPAGO, differenceCents: D, collectedDifferenceCents: D, copagoFromCents: 0, copagoToCents: D });

    asUser(secretaria.userId);
    const paid = await setBookingCopagoPaid(d.id, { paid: true, method: "CASH" }, r.data.updatedAt);
    expect(paid).toMatchObject({ ok: true });
    expect(await row(d.id)).toMatchObject({ paymentStatus: "PAID", copagoCents: D, copagoPaymentMethod: "CASH" });
  });

  it("[AUS-4B4] destildada: solo la confirmación, el copago sigue en $0 (a cargo de la OS)", async () => {
    const d = await deferred();
    asUser(T.userId);
    expect(await setBookingInsurerPaidAmount(d.id, NO_DIFF(FEE), v(d.updatedAt), key())).toMatchObject({ ok: true, data: { copagoCents: 0, differenceCents: 0 } });
    expect(await row(d.id)).toMatchObject({ copagoCents: 0, insurerPaidCents: FEE, paymentStatus: "UNPAID" });
  });

  it("[AUS-4B3] diferencia distinta de la del server → differenceChanged; sin marca → notMarked; link vivo → online (sin escribir)", async () => {
    const d = await deferred();
    asUser(T.userId);
    const before = await snapshot(d.id);
    expect(await setBookingInsurerPaidAmount(d.id, { paidCents: FEE, collectDifferenceCents: COPAGO - 1 }, v(d.updatedAt), key())).toEqual({
      ok: false,
      error: INSURER_PAID_COPY.blocks.differenceChanged,
      code: "differenceChanged",
    });
    expect(await snapshot(d.id)).toEqual(before);

    const plain = await seed({ copagoCents: 0 });
    expect(await setBookingInsurerPaidAmount(plain.id, { paidCents: 1_000_00, collectDifferenceCents: FEE - 1_000_00 }, v(plain.updatedAt), key())).toMatchObject({
      ok: false,
      code: "notMarked",
    });
    expect(await row(plain.id)).toMatchObject({ insurerPaidAt: null, copagoCents: 0 });

    const linked = await deferred();
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, concept, "publicToken", "createdByUserId", "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${`aus4b-oc-${uniqueSuffix()}`}, ${T.tenantId}, 'LINK'::"OnlineChargeOrigin", 'FULL'::"OnlineChargeKind",
        'ACTIVE'::"OnlineChargeStatus", ${acc}, ${T.practitionerId}, ${pat}, ${linked.id}, ${COPAGO}, 'ARS', 'Sesión',
        ${randomBytes(16).toString("base64url")}, ${T.userId}, (now() AT TIME ZONE 'UTC') + interval '1 day', ${`aus4b:${randomUUID()}`},
        now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    const fresh = await row(linked.id);
    asUser(T.userId);
    expect(await setBookingInsurerPaidAmount(linked.id, { paidCents: FEE, collectDifferenceCents: COPAGO }, v(fresh.updatedAt), key())).toEqual({
      ok: false,
      error: COPAGO_PAYER_COPY.blocks.online,
      code: "online",
    });
    expect(await row(linked.id)).toMatchObject({ insurerPaidAt: null, copagoCents: 0 });
    // Sin la diferencia, la OS se confirma igual (la diferencia se cobra por fuera).
    expect(await setBookingInsurerPaidAmount(linked.id, NO_DIFF(FEE), v(fresh.updatedAt), key())).toMatchObject({ ok: true });
  });

  // ── CZ-T (INT-W1-H4): mutaciones de control sobre `lib/booking-insurer-paid.ts` que sobrevivían a la suite ─────────
  // Cada caso nombra la mutación que mata (evidencia en `wip-20/cz-hallazgos.md` «## CZ-T»). Lo que no se puede observar
  // con el lock tomado (el CAS por `updatedAt`, `insurerPaidAt: null` y las precondiciones del reverso en el
  // `updateMany`) queda anotado como defensa equivalente, no como caso.

  it("[CZ-T8] turno archivado → `archived`, sin escribir (mata sacar el chequeo de BC4 ZA-2)", async () => {
    const b = await seed({ status: "CANCELLED" });
    // Booking_archived_check: archivado ⇒ CANCELLED. Por SQL: el camino de archivar se prueba en ARC-*.
    await db.$executeRaw`UPDATE "Booking" SET "archivedAt" = (now() AT TIME ZONE 'UTC'), "archivedByUserId" = ${T.userId} WHERE id = ${b.id}`;
    const fresh = await row(b.id);
    const before = await snapshot(b.id);
    asUser(T.userId);
    expect(await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE), v(fresh.updatedAt), key())).toMatchObject({ ok: false, code: "archived" });
    expect(await snapshot(b.id)).toEqual(before);
  });

  it("[CZ-T9] desconfirmar y reconfirmar SIN tilde por el total recorta la diferencia vieja a $0 (mata sacar el trim de ZA-2)", async () => {
    const d = await deferred();
    asUser(T.userId);
    const first = await setBookingInsurerPaidAmount(d.id, { paidCents: FEE, collectDifferenceCents: COPAGO }, v(d.updatedAt), key());
    if (!first.ok) throw new Error(first.error);
    const off = await setBookingInsurerPaid(d.id, false, first.data.updatedAt);
    if (!off.ok) throw new Error(off.error);
    const mid = await row(d.id);
    expect(mid).toMatchObject({ copagoCents: COPAGO, insurerPaidAt: null });
    const again = await setBookingInsurerPaidAmount(d.id, NO_DIFF(FEE + COPAGO), v(mid.updatedAt), key());
    expect(again).toMatchObject({ ok: true, data: { copagoCents: 0, differenceCents: 0 } });
    expect(await row(d.id)).toMatchObject({ copagoCents: 0, insurerPaidCents: FEE + COPAGO });
    expect((await audits(d.id)).at(-1)!.payload).toMatchObject({ copagoFromCents: COPAGO, copagoToCents: 0 });
  });

  it("[CZ-T10] arancel: la cobertura MÁS NUEVA, nunca «Particular» ni la OS de otro consultorio (mata el orden y los filtros de `resolvedInsurerFeeCents`)", async () => {
    const W = await createEphemeralTenant(db);
    try {
      const older = await addInsurer(db, W, { name: `Vieja ${uniqueSuffix()}`, fixedFeeCents: 3_000_00 });
      const newer = await addInsurer(db, W, { name: `Nueva ${uniqueSuffix()}`, fixedFeeCents: FEE });
      const p1 = await addPatient(db, W);
      await db.coverage.create({ data: { patientId: p1, insurer: "Vieja", insurerId: older } });
      await db.coverage.create({ data: { patientId: p1, insurer: "Nueva", insurerId: newer } });
      // Dato corrupto: la cobertura apunta a una OS del catálogo de OTRO consultorio (la FK saltea RLS). Cuenta 0.
      const foreignIns = await addInsurer(db, O, { name: `Ajena ${uniqueSuffix()}`, fixedFeeCents: 9_999_00 });
      const p2 = await addPatient(db, W);
      await db.coverage.create({ data: { patientId: p2, insurer: "Ajena", insurerId: foreignIns } });
      // «Particular» con arancel cargado: no es OS, cuenta 0 (como Caja).
      const part = await db.insurer.findFirstOrThrow({ where: { tenantId: W.tenantId, isParticular: true }, select: { id: true } });
      await db.insurer.update({ where: { id: part.id }, data: { fixedFeeCents: 5_000_00 } });
      const p3 = await addPatient(db, W);
      await db.coverage.create({ data: { patientId: p3, insurer: "Particular", insurerId: part.id } });

      asUser(W.userId);
      const fee = async (patientId: string) => {
        const b = await seed({ tenant: W, patientId });
        const r = await getInsurerPaidProposal(b.id);
        if (!r.ok) throw new Error(r.error);
        return r.data.feeCents;
      };
      expect({ newest: await fee(p1), foreign: await fee(p2), particular: await fee(p3) }).toEqual({ newest: FEE, foreign: 0, particular: 0 });
    } finally {
      await W.cleanup();
    }
  });

  it("[CZ-T11] diferencia tildada sobre un turno de plan, con Payment legado o con el copago en la escalera → su bloqueo, sin escribir", async () => {
    const expectBlock = async (id: string, code: string) => {
      // `deferred()` deja la sesión en la Secretaría: confirmar es del Titular (billing.manage).
      asUser(T.userId);
      const fresh = await row(id);
      const before = await snapshot(id);
      expect(await setBookingInsurerPaidAmount(id, { paidCents: FEE, collectDifferenceCents: COPAGO }, v(fresh.updatedAt), key())).toMatchObject({ ok: false, code });
      expect(await snapshot(id)).toEqual(before);
    };
    // Mata `plan: false` en `factsOf` (sin él, el `updateMany` no encuentra la fila y responde `stale`). 3A no deja pasar
    // a la OS un turno de plan: la marca va por SQL (como un dato anterior a la regla).
    const plan = await createPlan(db, T, { patientId: pat, sessions: 1, bookings: 1, bookingStatus: "COMPLETED" });
    const planId = plan.bookingIds[0];
    await db.$executeRaw`
      UPDATE "Booking" SET "copagoCents" = 0, "copagoInsurerAt" = (now() AT TIME ZONE 'UTC'), "copagoInsurerById" = ${secretaria.userId},
        "copagoInsurerCents" = ${COPAGO} WHERE id = ${planId}`;
    await expectBlock(planId, "plan");
    // Mata `legacyPayment: false` en `bookingMoneyInTx`.
    const legacy = await deferred();
    await db.payment.create({ data: { bookingId: legacy.id, status: "PAID", amountCents: COPAGO } });
    await expectBlock(legacy.id, "legacyPayment");
    // Mata `?? 0` en vez de `?? -1`: con el override en NULL no se adivina el copago (falla cerrado).
    const ladder = await deferred();
    await db.$executeRaw`UPDATE "Booking" SET "copagoCents" = NULL WHERE id = ${ladder.id}`;
    await expectBlock(ladder.id, "notDeferred");
  });

  it("[CZ-T12] el replay de una confirmación CON diferencia devuelve esa diferencia (mata `differenceCents: 0` en el replay)", async () => {
    const d = await deferred();
    asUser(T.userId);
    const k = key();
    const first = await setBookingInsurerPaidAmount(d.id, { paidCents: FEE, collectDifferenceCents: COPAGO }, v(d.updatedAt), k);
    expect(first).toMatchObject({ ok: true, data: { differenceCents: COPAGO, replayed: false } });
    const again = await setBookingInsurerPaidAmount(d.id, { paidCents: FEE, collectDifferenceCents: COPAGO }, v(d.updatedAt), k);
    expect(again).toMatchObject({ ok: true, data: { differenceCents: COPAGO, copagoCents: COPAGO, replayed: true } });
  });

  it("[CZ-T13] confirmar avisa a la agenda y a /sala una vez, después del commit; el replay no (mata sacar `afterBookingsCommitted`)", async () => {
    const d = await deferred();
    asUser(T.userId);
    realtimeFake.reset();
    const k = key();
    const r = await setBookingInsurerPaidAmount(d.id, NO_DIFF(FEE), v(d.updatedAt), k);
    expect(r).toMatchObject({ ok: true });
    expect(realtimeFake.calls).toHaveLength(1);
    expect(realtimeFake.calls[0]).toMatchObject({ tenantId: T.tenantId });
    expect(realtimeFake.calls[0].refs).toEqual([expect.objectContaining({ bookingId: d.id, practitionerId: T.practitionerId, kind: "booking" })]);
    realtimeFake.reset();
    expect(await setBookingInsurerPaidAmount(d.id, NO_DIFF(FEE), v(d.updatedAt), k)).toMatchObject({ ok: true, data: { replayed: true } });
    expect(realtimeFake.calls).toHaveLength(0);
  });

  it("[CZ-T14] cobro online IMPUTADO a este turno desde otro (M26) → `online`, sin escribir (mata mirar solo `bookingId`)", async () => {
    // El turno efectivo de un cobro es COALESCE(imputedBookingId, bookingId): un pago fuera de término imputado acá es
    // plata de MP sobre ESTE turno aunque el `bookingId` sea el turno cancelado de origen. Molde de `cf5-bk` (PAID →
    // origen cancelado → imputación una vez).
    const d = await deferred();
    const source = await seed({ copagoCents: COPAGO });
    const id = `cz-t14-oc-${uniqueSuffix()}`;
    await db.$executeRaw`
      INSERT INTO "OnlineCharge" (id, "tenantId", origin, kind, status, "mpAccountId", "practitionerId", "patientId", "bookingId",
        "amountCents", currency, "expiresAt", "idempotencyKey", "createdAt", "updatedAt")
      VALUES (${id}, ${T.tenantId}, 'TURNERO'::"OnlineChargeOrigin", 'DEPOSIT'::"OnlineChargeKind", 'ACTIVE'::"OnlineChargeStatus",
        ${acc}, ${T.practitionerId}, ${pat}, ${source.id}, ${1_000_00}, 'ARS',
        (now() AT TIME ZONE 'UTC') + interval '1 day', ${`cz-t14:${randomUUID()}`}, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')`;
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET status = 'PAID'::"OnlineChargeStatus", "mpStatus" = 'approved', "mpPaymentId" = ${String(Date.now() % 1e12)},
        "paidAmountCents" = "amountCents", "approvedAt" = now() AT TIME ZONE 'UTC', "settledAt" = now() AT TIME ZONE 'UTC',
        "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
    await db.booking.update({ where: { id: source.id }, data: { status: "CANCELLED" } });
    await db.$executeRaw`
      UPDATE "OnlineCharge" SET "imputedBookingId" = ${d.id}, "imputedKind" = 'DEPOSIT'::"OnlineChargeKind",
        "imputedAt" = now() AT TIME ZONE 'UTC', "imputedByUserId" = ${T.userId}, "updatedAt" = now() AT TIME ZONE 'UTC'
      WHERE id = ${id}`;
    const tryDiff = async () => {
      asUser(T.userId);
      const fresh = await row(d.id);
      const before = await snapshot(d.id);
      expect(await setBookingInsurerPaidAmount(d.id, { paidCents: FEE, collectDifferenceCents: COPAGO }, v(fresh.updatedAt), key())).toMatchObject({
        ok: false,
        code: "online",
      });
      expect(await snapshot(d.id)).toEqual(before);
    };
    // 1) Con los datos coherentes, el trigger de M26 ya volcó la seña imputada a `onlineDepositCents` y eso bloquea.
    expect((await row(d.id)).onlineDepositCents).toBe(1_000_00);
    await tryDiff();
    // 2) Segunda barrera: con el denormalizado desincronizado (drift), la sentencia de `bookingMoneyInTx` igual ve el
    // cobro por `imputedBookingId`. Sin el `OR c."imputedBookingId"`, el server le cobraría la diferencia al paciente.
    await db.$executeRaw`UPDATE "Booking" SET "onlineDepositCents" = 0 WHERE id = ${d.id}`;
    expect((await row(d.id)).onlineDepositCents).toBe(0);
    await tryDiff();
  });

  // ── [AUS-4B5] / [AUS-4B6]: dueños en W2 ───────────────────────────────────────────────────────────────────────────

  // AUS-BK (W2): `toggleBilling` lado OS con `paid=false` tiene que limpiar también `insurerPaidCents` (D-4B-6). Hoy
  // escribe solo `insurerPaidAt: null` y el CHECK `Booking_insurer_paid_cents_check` lo rechaza (23514).
  it("[AUS-4B5] desconfirmar limpia la fecha y el monto (lib/bookings.ts, W2)", async () => {
    const b = await seed();
    asUser(T.userId);
    const r = await setBookingInsurerPaidAmount(b.id, NO_DIFF(FEE - 1_000_00), v(b.updatedAt), key());
    if (!r.ok) throw new Error(r.error);
    expect(await setBookingInsurerPaid(b.id, false, r.data.updatedAt)).toMatchObject({ ok: true });
    expect(await row(b.id)).toMatchObject({ insurerPaidAt: null, insurerPaidCents: null });
  });

  const sumOf = (gs: readonly CollectedGroup[], s: CollectedGroup["source"]) => gs.filter((g) => g.source === s).reduce((a, g) => a + g.amountCents, 0);

  // AUS-$ (W2): la rama OS de Caja / Ingresos / Reportes cuenta `COALESCE("insurerPaidCents", <arancel>)` con un
  // fragmento único (`lib/caja-collected-sql.ts`). Hoy cuentan el arancel resuelto al leer.
  it("[AUS-4B6] Caja e Ingresos cuentan lo que pagó la OS, no el arancel (W2)", async () => {
    const W = await createEphemeralTenant(db);
    try {
      const ins = await addInsurer(db, W, { name: `OS ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: FEE });
      const p = await addPatient(db, W);
      await db.coverage.create({ data: { patientId: p, insurer: "OS", insurerId: ins } });
      const b = await seed({ tenant: W, patientId: p });
      asUser(W.userId);
      const r = await setBookingInsurerPaidAmount(b.id, NO_DIFF(9_000_00), v(b.updatedAt), key());
      if (!r.ok) throw new Error(r.error);
      const range = revenuePeriod("month", new Date());
      const gs = await runWithRls(W.tenantId, (tx) => collectedGroupsInTx(tx, W.tenantId, range, { includeInsurer: true }));
      const rev = await getRevenue("month");
      if (!rev.ok) throw new Error(rev.error);
      expect({ caja: sumOf(gs, "insurer"), ingresos: rev.data.insurerCents }).toEqual({ caja: 9_000_00, ingresos: 9_000_00 });
    } finally {
      await W.cleanup();
    }
  });
});

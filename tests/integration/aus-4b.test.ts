/**
 * [AUS-4B1..8] · BC3, 4B de F2 (C-4B con los defaults P1-P4 / D-4B-1..9), suite escrita en W1 por AUS-T. La implementan
 * AUS-4BK (W1: «pasar a la OS» con la marca y «Confirmar con monto», `lib/booking-insurer-defer.ts` +
 * `lib/booking-insurer-paid{,-logic}.ts`), AUS-BK (W2: desconfirmar en `toggleBilling` limpia `insurerPaidCents`), AUS-$
 * (W2: Caja / Ingresos / Reportes cuentan `COALESCE(insurerPaidCents, arancel resuelto)` con un fragmento único) y
 * REP+S (W3: (d) «Pendiente de la OS» suma `copagoInsurerCents`).
 *
 * Los de AUS-4BK ([AUS-4B1..4], [AUS-4B8]) nacieron `it.fails` y ya pasan con el código de AUS-4BK del árbol de W1
 * (14-nov): quedan `it` (si AUS-4BK cambia la firma, se ponen rojos con «[AUS-4BK pendiente]»). Siguen `it.fails`:
 * [AUS-4B5] (hoy desconfirmar choca con `Booking_insurer_paid_cents_check`, 23514: AUS-BK, W2), [AUS-4B6] (Caja cuenta
 * el arancel: AUS-$, W2), [AUS-4B7] ((d) sin `copagoInsurerCents`: REP+S, W3) y [AUS-4B9] (INT-W1, W1-REV-1: el toggle
 * viejo confirma un turno con la marca sin monto: AUS-BK, W2). Sus integradores los dan vuelta; nunca
 * se borran.
 *
 * Firmas: `setBookingCopagoPayer(id, { to }, expected, key)` (3A, existente) y `setBookingInsurerPaidAmount(id,
 * { paidCents, collectDifferenceCents }, expected, key)` (AUS-4BK, en `lib/booking-insurer-defer.ts`). Esta última se
 * toma del módulo por nombre (sin import con nombre) para que la suite compile aunque la firma todavía se esté moviendo.
 *
 * Actions reales contra Postgres en los 3 roles; se mockean la sesión de Supabase y `next/cache` (integration-setup).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import * as insurerDefer from "@/lib/booking-insurer-defer";
import { setBookingInsurerPaid } from "@/lib/bookings";
import { runWithRls } from "@/lib/rls";
import { collectedGroupsInTx } from "@/lib/caja-internal";
import type { CollectedGroup } from "@/lib/caja-types";
import { getRevenue } from "@/lib/dashboard";
import { revenuePeriod } from "@/lib/dashboard-revenue";
import { reportCollectedGroupsInTx } from "@/lib/reports/money-ledger-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import { asUser } from "@/tests/helpers/actor";
import { addInsurer, addPatient, addStaff, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const COPAGO = 6_000_00;
const FEE = 12_000_00;
const v = (d: Date | string) => new Date(d).toISOString();
const key = () => randomUUID();

type Result = { ok: boolean; error?: string; data?: Record<string, unknown> };
type PaidAmountInput = { paidCents: number; collectDifferenceCents: number | null };
/** `setBookingInsurerPaidAmount` por nombre: si AUS-4BK la renombra, el caso falla con este mensaje (no con un tsc rojo). */
function confirmWithAmount(id: string, input: PaidAmountInput, expected: string, k: string): Promise<Result> {
  const fn = (insurerDefer as Record<string, unknown>).setBookingInsurerPaidAmount;
  if (typeof fn !== "function") throw new Error("[AUS-4BK pendiente] lib/booking-insurer-defer.ts no exporta setBookingInsurerPaidAmount");
  return (fn as (...a: unknown[]) => Promise<Result>)(id, input, expected, k);
}

describe.skipIf(!RUN)("[AUS-4B] la obra social: marca al pasarle el copago, confirmar con monto y la diferencia (C-4B)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pat: string;
  let secretaria: { userId: string };
  let facturacion: { userId: string };

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    const insurerId = await addInsurer(db, T, { name: `OSDE ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: FEE });
    pat = await addPatient(db, T);
    await db.coverage.create({ data: { patientId: pat, insurer: "OSDE", insurerId } });
    secretaria = await addStaff(db, T, "ASSISTANT");
    facturacion = await addStaff(db, T, "BILLING");
  });
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

  let slot = 0;
  /** Turno suelto atendido hace unas horas, impago, sin copago propio (sembrado sin gates). */
  async function seed() {
    slot += 1;
    return db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId: pat,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() - 2 * 3_600_000 - slot * 60_000),
        durationMin: 45,
        status: "COMPLETED",
        paymentStatus: "UNPAID",
        idempotencyKey: randomUUID(),
      },
    });
  }
  const row = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
  /** «Lo paga la obra social» como la Secretaria (P1: quien cobra). */
  async function toInsurer(id: string) {
    asUser(secretaria.userId);
    const r = await insurerDefer.setBookingCopagoPayer(id, { to: "insurer" }, v((await row(id)).updatedAt), key());
    expect(r).toMatchObject({ ok: true });
    return row(id);
  }
  /** «Confirmar con monto» como Facturación (`billing.manage`, D-4B-5). */
  async function confirm(id: string, input: PaidAmountInput) {
    asUser(facturacion.userId);
    const r = await confirmWithAmount(id, input, v((await row(id)).updatedAt), key());
    expect(r).toMatchObject({ ok: true });
    return row(id);
  }
  const month = () => revenuePeriod("month", new Date());
  const insurerSum = (gs: readonly CollectedGroup[]) => gs.filter((g) => g.source === "insurer").reduce((a, g) => a + g.amountCents, 0);

  // ── casos ───────────────────────────────────────────────────────────────────────────────────────────────────────

  it("[AUS-4B1] pasar a la OS escribe además la marca: cuándo, quién y el copago que regía", async () => {
    const b = await seed();
    const after = await toInsurer(b.id);
    expect(after.copagoCents).toBe(0);
    expect(after).toMatchObject({ copagoInsurerById: secretaria.userId, copagoInsurerCents: COPAGO, insurerPaidAt: null, insurerPaidCents: null });
    expect(after.copagoInsurerAt).toBeInstanceOf(Date);
  });

  it("[AUS-4B2] confirmar con monto (sugerido = arancel + copago que tomó la OS) escribe `insurerPaidAt` + `insurerPaidCents`", async () => {
    const b = await seed();
    await toInsurer(b.id);
    const after = await confirm(b.id, { paidCents: FEE + COPAGO, collectDifferenceCents: null });
    expect(after.insurerPaidAt).toBeInstanceOf(Date);
    expect(after).toMatchObject({ insurerPaidCents: FEE + COPAGO, copagoCents: 0, paymentStatus: "UNPAID", copagoInsurerCents: COPAGO });
  });

  it("[AUS-4B3] la OS pagó menos y la diferencia va tildada → `copagoCents = D` en la misma tx (vuelve a «Por cobrar»)", async () => {
    const b = await seed();
    await toInsurer(b.id);
    const after = await confirm(b.id, { paidCents: FEE, collectDifferenceCents: COPAGO });
    expect(after).toMatchObject({ insurerPaidCents: FEE, copagoCents: COPAGO, paymentStatus: "UNPAID" });
  });

  it("[AUS-4B4] la diferencia destildada → confirma con el monto y no toca el copago", async () => {
    const b = await seed();
    await toInsurer(b.id);
    const after = await confirm(b.id, { paidCents: FEE, collectDifferenceCents: null });
    expect(after).toMatchObject({ insurerPaidCents: FEE, copagoCents: 0 });
  });

  it.fails("[AUS-4B5] desconfirmar la OS limpia `insurerPaidAt` y `insurerPaidCents` (D-4B-6); la marca de 4B queda", async () => {
    const b = await seed();
    await toInsurer(b.id);
    const confirmed = await confirm(b.id, { paidCents: FEE, collectDifferenceCents: null });
    asUser(facturacion.userId);
    const r = await setBookingInsurerPaid(b.id, false, v(confirmed.updatedAt));
    expect(r).toMatchObject({ ok: true });
    const after = await row(b.id);
    expect(after).toMatchObject({ insurerPaidAt: null, insurerPaidCents: null, copagoInsurerCents: COPAGO });
  });

  it.fails("[AUS-4B6] Caja, Ingresos y Reportes cuentan lo que pagó la OS (`insurerPaidCents`), no el arancel", async () => {
    const w = await createEphemeralTenant(db);
    try {
      const insurerId = await addInsurer(db, w, { name: `OS ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: FEE });
      const p = await addPatient(db, w);
      await db.coverage.create({ data: { patientId: p, insurer: "OS", insurerId } });
      // Confirmada con monto: la OS pagó $7.000 (el arancel es $12.000). Fixture por SQL (la action se prueba arriba).
      const b = await db.booking.create({
        data: {
          tenantId: w.tenantId,
          patientId: p,
          practitionerId: w.practitionerId,
          serviceId: w.serviceId,
          scheduledFor: new Date(Date.now() - 3 * 3_600_000),
          durationMin: 45,
          status: "COMPLETED",
          copagoCents: 0,
          idempotencyKey: randomUUID(),
        },
      });
      await db.$executeRawUnsafe(
        `UPDATE "Booking" SET "copagoInsurerAt" = (now() AT TIME ZONE 'UTC'), "copagoInsurerById" = $2, "copagoInsurerCents" = $3,
           "insurerPaidAt" = (now() AT TIME ZONE 'UTC'), "insurerPaidCents" = $4 WHERE id = $1`,
        b.id,
        w.userId,
        COPAGO,
        7_000_00
      );
      const caja = await runWithRls(w.tenantId, (tx) => collectedGroupsInTx(tx, w.tenantId, month(), { includeInsurer: true }));
      expect(insurerSum(caja)).toBe(7_000_00);
      asUser(w.userId);
      const rev = await getRevenue("month");
      if (!rev.ok) throw new Error(rev.error);
      expect(rev.data.insurerCents).toBe(7_000_00);
      const rep = await runWithRls(w.tenantId, (tx) => reportCollectedGroupsInTx(tx, w.tenantId, month(), { includeInsurer: true }));
      expect(insurerSum(rep)).toBe(7_000_00);
    } finally {
      await w.cleanup();
    }
  });

  it.fails("[AUS-4B7] (d) «Pendiente de la OS» suma el copago que tomó la OS (`copagoInsurerCents`) al arancel", async () => {
    const w = await createEphemeralTenant(db);
    try {
      const insurerId = await addInsurer(db, w, { name: `OS ${uniqueSuffix()}`, copagoCents: COPAGO, fixedFeeCents: FEE });
      const p = await addPatient(db, w);
      await db.coverage.create({ data: { patientId: p, insurer: "OS", insurerId } });
      const b = await db.booking.create({
        data: {
          tenantId: w.tenantId,
          patientId: p,
          practitionerId: w.practitionerId,
          serviceId: w.serviceId,
          scheduledFor: new Date(Date.now() - 3 * 3_600_000),
          durationMin: 45,
          status: "COMPLETED",
          copagoCents: 0,
          idempotencyKey: randomUUID(),
        },
      });
      await db.$executeRawUnsafe(
        `UPDATE "Booking" SET "copagoInsurerAt" = (now() AT TIME ZONE 'UTC'), "copagoInsurerById" = $2, "copagoInsurerCents" = $3 WHERE id = $1`,
        b.id,
        w.userId,
        COPAGO
      );
      const r = await loadReportReceivablesBlock({
        tenantId: w.tenantId,
        scope: { receivables: { kind: "tenant", practitionerId: null, amounts: true } },
        now: new Date(),
      });
      if (r === null || !r.ok) throw new Error(`bloque (d): ${r === null ? "null" : r.reason}`);
      expect(r.data.insurerTotal).toEqual({ sessions: 1, cents: FEE + COPAGO });
      expect(r.data.insurer).toMatchObject([{ sessions: 1, cents: FEE + COPAGO, copagoInsurerCents: COPAGO }]);
    } finally {
      await w.cleanup();
    }
  });

  it("[AUS-4B8] volver al paciente ANTES del pago de la OS limpia la marca; DESPUÉS la conserva (D-4B-9)", async () => {
    // Antes: OS sin confirmar → «Cobrar al paciente $X» limpia la marca.
    const b = await seed();
    const marked = await toInsurer(b.id);
    expect(marked.copagoInsurerCents).toBe(COPAGO);
    asUser(secretaria.userId);
    const back = await insurerDefer.setBookingCopagoPayer(b.id, { to: "patient", amountCents: COPAGO }, v(marked.updatedAt), key());
    expect(back).toMatchObject({ ok: true });
    expect(await row(b.id)).toMatchObject({ copagoCents: COPAGO, copagoInsurerAt: null, copagoInsurerById: null, copagoInsurerCents: null });

    // Después: OS confirmada con monto → volver al paciente conserva la marca (historia de lo que tomó la OS).
    const c = await seed();
    await toInsurer(c.id);
    const confirmed = await confirm(c.id, { paidCents: FEE, collectDifferenceCents: null });
    asUser(secretaria.userId);
    const back2 = await insurerDefer.setBookingCopagoPayer(c.id, { to: "patient", amountCents: 2_000_00 }, v(confirmed.updatedAt), key());
    expect(back2).toMatchObject({ ok: true });
    expect(await row(c.id)).toMatchObject({ copagoCents: 2_000_00, copagoInsurerCents: COPAGO, insurerPaidCents: FEE });
  });

  // INT-W1 (W1-REV-1): el toggle viejo confirma la OS sin monto → `insurerPaidCents` NULL → C-4B cuenta solo el arancel y
  // se pierde el copago que tomó la OS (P4). AUS-BK (W2, dueño de `lib/bookings.ts`) rechaza `toggle.paid` cuando la fila
  // tiene la marca (`copagoInsurerAt`), con +0 sentencias (la columna entra en el select de `toggleBilling`, 11/12); la
  // UI de W3 (AUS-U4/AUS-4BU) lleva esos turnos al modal «Confirmar con monto». Hoy el toggle confirma: `it.fails`.
  it.fails("[AUS-4B9] el toggle viejo NO confirma la OS de un turno con la marca de 4B (pide el monto); sin marca sigue igual (D-4B-8)", async () => {
    // Control: sin marca, el toggle viejo confirma como siempre (lo confirmado así cuenta el arancel resuelto, D-4B-8).
    const plain = await seed();
    asUser(facturacion.userId);
    const ok = await setBookingInsurerPaid(plain.id, true, v(plain.updatedAt));
    expect(ok).toMatchObject({ ok: true });

    // Con la marca: rechazo legible, sin escribir.
    const b = await seed();
    const marked = await toInsurer(b.id);
    asUser(facturacion.userId);
    const r = await setBookingInsurerPaid(b.id, true, v(marked.updatedAt));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/monto/i);
    expect(await row(b.id)).toMatchObject({ insurerPaidAt: null, insurerPaidCents: null, copagoInsurerCents: COPAGO });
  });
});

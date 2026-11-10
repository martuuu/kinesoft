/**
 * CF5 · [CF5-RD] Lecturas de cobros online con imputación y acciones por persona (MON-W2, diseño `cf5-design-mon.md`
 * §3.2 «Reads (RD)», D-CF5-6/7, F3/F4).
 *
 * - [CF5-RD1] El drawer muestra la imputación en los DOS sentidos: el turno de ORIGEN (cancelado) sigue listando el
 *   cobro que se fue («out», con el turno destino) y el DESTINO lista el que llegó («in», con el de origen). Antes de
 *   RD el drawer filtraba por `bookingId` y el destino no veía el pago que lo cubre. Ficha del paciente y /cobros lo
 *   muestran «out» (no hay turno desde el que mirar). Un FULL imputado no se marca duplicado de otro FULL del origen.
 * - [CF5-RD2] Acciones por persona (D-CF5-6 imputar = quien cobra ese turno, D-CF5-7 reintegrar = el dueño de la
 *   cuenta): profesional dueño, otro profesional, Secretaría, Titular con la cuenta del consultorio, co-titular y
 *   soporte. El server de ACT vuelve a correr las mismas reglas bajo lock; esto fija lo que ve cada uno.
 * - [CF5-RD3] Sentencias medidas: +2 por lectura como máximo (las dos relaciones nuevas `booking` e `imputedBooking`).
 *
 * Actions reales contra Postgres; se mockea la sesión de Supabase, `next/cache` (integration-setup) y los clientes de
 * `@/lib/db` solo para CONTARLOS (query-counter: no reemplaza nada del código bajo test). Tres roles:
 * `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS, como prod) y `:service`.
 *
 * La imputación se siembra con el owner con el MISMO UPDATE que hace IMP (el guard de M26 la valida: PAID que sigue
 * PAID, origen cancelado, destino vivo del mismo profesional y paciente).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { getBookingOnlineCharges, listOnlineCharges, listPatientOnlineCharges } from "@/lib/online-charges-read";
import { cobroRowView } from "@/lib/cobros-view";
import { bookingWhenLabel } from "@/lib/online-payments-copy";
import type { OnlineChargeView } from "@/lib/online-payments-types";
import { SUPPORT_COOKIE, makeSupportCookieValue } from "@/lib/support-session-internal";
import { measure } from "@/tests/helpers/query-counter";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { connectFakeAccount } from "@/tests/helpers/mp-connect-fake";

const RUN = process.env.INTEGRATION === "1";
const NO_ACCESS = "No tenés permiso para ver los cobros online.";

describe.skipIf(!RUN)("[CF5-RD] lecturas de cobros con imputación y acciones por persona", () => {
  let db: PrismaClient;
  let S: EphemeralTenant;
  let kine: { userId: string; practitionerId: string };
  let kine2: { userId: string; practitionerId: string };
  let coOwner: { userId: string; practitionerId: string };
  let assistant: { userId: string };
  let superadmin: string;
  let pat: string;
  /** Turno del profesional cancelado: su pago FULL se imputó al destino. */
  let source: string;
  /** Turno vivo del profesional que cubre el pago imputado. */
  let target: string;
  /** Turno cancelado del profesional con un pago FULL todavía sin imputar (imputable). */
  let loose: string;
  /** Turno cancelado del Titular con un pago FULL a la cuenta del CONSULTORIO. */
  let clinicBooking: string;
  const ids = { imputed: "", free: "", clinic: "" };
  const sourceWhen = new Date("2026-11-03T13:00:00.000Z"); // mar 03/11 10:00 AR
  const targetWhen = new Date("2026-11-17T02:30:00.000Z"); // lun 16/11 23:30 AR (en UTC ya es martes)

  async function booking(practitionerId: string, scheduledFor: Date, status: "CONFIRMED" | "CANCELLED" = "CONFIRMED") {
    const b = await db.booking.create({
      data: {
        tenantId: S.tenantId,
        patientId: pat,
        practitionerId,
        serviceId: S.serviceId,
        scheduledFor,
        durationMin: 45,
        status,
        paymentStatus: "UNPAID",
        copagoCents: 20_000_00,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    return b.id;
  }

  /** Cobro FULL pagado (nace ACTIVE y pasa a PAID: el guard de M18 no deja nacer pagado). */
  async function paidCharge(o: { practitionerId: string; accountId: string; bookingId: string | null; origin?: "TURNERO" | "LINK" }) {
    const origin = o.origin ?? "TURNERO";
    const c = await db.onlineCharge.create({
      data: {
        tenantId: S.tenantId,
        origin,
        kind: o.bookingId ? "FULL" : "FREE",
        mpAccountId: o.accountId,
        practitionerId: o.practitionerId,
        patientId: pat,
        bookingId: o.bookingId,
        amountCents: 20_000_00,
        concept: origin === "LINK" ? "Sesión" : null,
        publicToken: origin === "LINK" ? randomBytes(16).toString("base64url") : null,
        createdByUserId: origin === "LINK" ? S.userId : null,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
        idempotencyKey: `${origin === "LINK" ? "link" : "turnero"}:${randomUUID()}`,
        rawPayload: { attempts: [] },
      },
      select: { id: true },
    });
    const mpPaymentId = String(Date.now()).slice(-9) + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
    await db.onlineCharge.update({
      where: { id: c.id },
      data: {
        status: "PAID",
        mpPaymentId,
        mpStatus: "approved",
        mpStatusDetail: "accredited",
        paymentMethodId: "visa",
        paymentTypeId: "credit_card",
        installments: 1,
        paidAmountCents: 20_000_00,
        approvedAt: new Date(),
        settledAt: new Date(),
        rawPayload: { attempts: [{ id: mpPaymentId, status: "approved" }] },
      },
    });
    return c.id;
  }

  beforeAll(async () => {
    db = ownerClient();
    S = await createEphemeralTenant(db);
    kine = await addPractitioner(db, S, "PRACTITIONER");
    kine2 = await addPractitioner(db, S, "PRACTITIONER");
    coOwner = await addPractitioner(db, S, "PRACTITIONER");
    await db.membership.updateMany({ where: { tenantId: S.tenantId, userId: coOwner.userId }, data: { grantCoOwner: true } });
    assistant = await addStaff(db, S, "ASSISTANT");
    pat = await addPatient(db, S);
    superadmin = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: superadmin, email: `${superadmin}@test.local`, fullName: "Super RD", isPlatformAdmin: true } });

    const kineAccount = (await connectFakeAccount(db, S, { seller: 2, practitionerId: kine.practitionerId })).accountId;
    const clinicAccount = (await connectFakeAccount(db, S, { seller: 1, kind: "CLINIC" })).accountId;

    // Pago FULL del turnero en un turno que después se canceló, imputado entero a otro turno del mismo profesional.
    source = await booking(kine.practitionerId, sourceWhen);
    ids.imputed = await paidCharge({ practitionerId: kine.practitionerId, accountId: kineAccount, bookingId: source });
    await db.booking.update({ where: { id: source }, data: { status: "CANCELLED" } });
    target = await booking(kine.practitionerId, targetWhen);
    await db.onlineCharge.update({
      where: { id: ids.imputed },
      data: { imputedBookingId: target, imputedKind: "FULL", imputedAt: new Date(), imputedByUserId: kine.userId },
    });

    loose = await booking(kine.practitionerId, new Date("2026-11-05T13:00:00.000Z"));
    ids.free = await paidCharge({ practitionerId: kine.practitionerId, accountId: kineAccount, bookingId: loose });
    await db.booking.update({ where: { id: loose }, data: { status: "CANCELLED" } });

    clinicBooking = await booking(S.practitionerId, new Date("2026-11-06T13:00:00.000Z"));
    ids.clinic = await paidCharge({ practitionerId: S.practitionerId, accountId: clinicAccount, bookingId: clinicBooking });
    await db.booking.update({ where: { id: clinicBooking }, data: { status: "CANCELLED" } });
  });

  afterAll(async () => {
    if (db && superadmin) await db.supportSession.deleteMany({ where: { superadminId: superadmin } });
    await S?.cleanup();
    if (db && superadmin) await db.userProfile.deleteMany({ where: { id: superadmin } });
    await db?.$disconnect();
  });

  const byId = (rows: OnlineChargeView[], id: string) => rows.find((r) => r.id === id);

  it("[CF5-RD1] drawer: el origen muestra el pago que se fue («out») y el destino el que llegó («in»); ficha y /cobros lo dicen «out»", async () => {
    asUser(assistant.userId);
    const dst = await getBookingOnlineCharges({ bookingId: target });
    expect(dst.ok).toBe(true);
    if (!dst.ok) return;
    const inView = byId(dst.data, ids.imputed);
    expect(inView).toBeTruthy();
    expect(inView!.imputation).toEqual({
      direction: "in",
      fromBookingId: source,
      fromLabel: `Turno del ${bookingWhenLabel(sourceWhen)}`,
      kind: "FULL",
    });
    // Imputado → ya no se vuelve a imputar; el destino es su turno efectivo y no hay otro FULL: no es «duplicado».
    expect(inView!.actions?.impute).toBe(false);
    expect(inView!.notices).not.toContain("duplicate");

    const src = await getBookingOnlineCharges({ bookingId: source });
    expect(src.ok).toBe(true);
    if (!src.ok) return;
    const out = byId(src.data, ids.imputed);
    expect(out?.imputation).toEqual({ direction: "out", bookingId: target, whenLabel: bookingWhenLabel(targetWhen), kind: "FULL" });
    // TZ=UTC: el 16/11 23:30 AR ya es 17/11 en UTC; la etiqueta tiene que decir el día argentino.
    expect(out!.imputation && out!.imputation.direction === "out" && out!.imputation.whenLabel).toMatch(/16\/11/);

    // El destino NO arrastra los cobros del origen que no se imputaron (ni viceversa).
    expect(dst.data.map((c) => c.id)).toEqual([ids.imputed]);
    expect(src.data.map((c) => c.id)).toEqual([ids.imputed]);

    const pat1 = await listPatientOnlineCharges({ patientId: pat });
    expect(pat1.ok && byId(pat1.data, ids.imputed)?.imputation).toMatchObject({ direction: "out", bookingId: target });

    const list = await listOnlineCharges({});
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    const row = cobroRowView(byId(list.data.rows, ids.imputed)!);
    expect(row.imputationLabel).toBe(`Imputado al turno del ${bookingWhenLabel(targetWhen)}`);
    expect(cobroRowView(byId(list.data.rows, ids.free)!).imputationLabel).toBeNull();
    const json = JSON.stringify(list);
    expect(json).not.toMatch(/rawPayload|idempotencyKey|imputedByUserId|attempts/);
  });

  it("[CF5-RD2] acciones por persona: dueño de la cuenta, otro profesional, Secretaría, Titular con la cuenta del consultorio, co-titular y soporte", async () => {
    // Profesional dueño de la cuenta: imputa y reintegra sin step-up (es su Mercado Pago).
    asUser(kine.userId);
    const mine = await getBookingOnlineCharges({ bookingId: loose });
    expect(mine.ok && byId(mine.data, ids.free)?.actions).toEqual({ impute: true, refund: { kind: "allowed", stepUp: false }, refundPending: false });
    expect(cobroRowView(byId((mine.ok && mine.data) || [], ids.free)!).moneyActions).toEqual({
      impute: true,
      refund: "allowed",
      refundStepUp: false,
      refundHint: null,
      refundPending: false,
    });
    // El imputado: ya no se imputa, pero el dueño lo puede reintegrar (el turno destino vuelve a quedar por cobrar).
    const mineImputed = await getBookingOnlineCharges({ bookingId: target });
    expect(mineImputed.ok && byId(mineImputed.data, ids.imputed)?.actions).toEqual({
      impute: false,
      refund: { kind: "allowed", stepUp: false },
      refundPending: false,
    });
    // No ve el cobro del Titular (collectOwn): ni en el drawer ni en /cobros.
    expect(await getBookingOnlineCharges({ bookingId: clinicBooking })).toEqual({ ok: false, error: NO_ACCESS });

    // Otro profesional: no ve los cobros ajenos (collectOwn de OTRO profesional) → nada que imputar ni reintegrar.
    asUser(kine2.userId);
    expect(await getBookingOnlineCharges({ bookingId: loose })).toEqual({ ok: false, error: NO_ACCESS });
    const other = await listOnlineCharges({});
    expect(other.ok && other.data.rows).toEqual([]);

    // Secretaría: imputa (cobra para todos, D-CF5-6) pero no reintegra plata de una cuenta ajena (owner-only).
    asUser(assistant.userId);
    const sec = await listOnlineCharges({});
    expect(sec.ok).toBe(true);
    if (!sec.ok) return;
    expect(byId(sec.data.rows, ids.free)?.actions).toEqual({ impute: true, refund: { kind: "owner-only", owner: "practitioner" }, refundPending: false });
    expect(byId(sec.data.rows, ids.clinic)?.actions).toEqual({ impute: true, refund: { kind: "owner-only", owner: "clinic-owner" }, refundPending: false });
    const secRow = cobroRowView(byId(sec.data.rows, ids.free)!);
    expect(secRow.moneyActions.refund).toBe("owner-only");
    expect(secRow.moneyActions.refundHint).toMatch(/^Lo reintegra .+ desde Cobros o desde su Mercado Pago\.$/);
    expect(cobroRowView(byId(sec.data.rows, ids.clinic)!).moneyActions.refundHint).toBe(
      "Lo reintegra el Titular desde Cobros (con la verificación en dos pasos) o desde Mercado Pago."
    );

    // Titular: la cuenta del consultorio la reintegra él con step-up; la del profesional, solo el profesional.
    asUser(S.userId);
    const own = await listOnlineCharges({});
    expect(own.ok).toBe(true);
    if (!own.ok) return;
    expect(byId(own.data.rows, ids.clinic)?.actions).toEqual({ impute: true, refund: { kind: "allowed", stepUp: true }, refundPending: false });
    expect(cobroRowView(byId(own.data.rows, ids.clinic)!).moneyActions).toMatchObject({ refund: "allowed", refundStepUp: true, refundHint: null });
    expect(byId(own.data.rows, ids.free)?.actions?.refund).toEqual({ kind: "owner-only", owner: "practitioner" });

    // Co-titular: todo lo del Titular salvo la titularidad (`account.owner`): la cuenta del consultorio la reintegra el Titular.
    asUser(coOwner.userId);
    const co = await listOnlineCharges({});
    expect(co.ok && byId(co.data.rows, ids.clinic)?.actions).toEqual({
      impute: true,
      refund: { kind: "owner-only", owner: "clinic-owner" },
      refundPending: false,
    });

    // Soporte: no ve plata del consultorio (sin billing.*), ni el drawer ni /cobros.
    const session = await db.supportSession.create({ data: { tenantId: S.tenantId, superadminId: superadmin, reason: "CF5-RD: soporte y cobros" } });
    try {
      asUser(superadmin);
      cookies().set(SUPPORT_COOKIE, makeSupportCookieValue(session.id, superadmin));
      expect(await getBookingOnlineCharges({ bookingId: target })).toEqual({ ok: false, error: NO_ACCESS });
      expect(await listOnlineCharges({})).toEqual({ ok: false, error: NO_ACCESS });
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.update({ where: { id: session.id }, data: { endedAt: new Date(), endedReason: "test" } });
    }
  });

  it("[CF5-RD3] sentencias: drawer, ficha del paciente y /cobros suman a lo sumo 2 (las relaciones booking e imputedBooking)", async () => {
    asUser(assistant.userId);
    await getBookingOnlineCharges({ bookingId: source }); // calentamiento: la 1.ª tx del cliente suma la de conexión

    // Lo que agrega RD son las lecturas por relación del turno del cobro (`booking`, por bookingId) y del destino
    // (`imputedBooking`, por imputedBookingId): Prisma 5 sin relationJoins resuelve cada relación con UN SELECT
    // (`"Booking"."id" IN (…)` con las claves de toda la página), no uno por fila. `mpAccount{practitionerId}` viaja en
    // la sentencia de MpAccount que ya estaba (0). El drawer propio (`findFirst` del turno) va por `"id" = $1`, no IN.
    const relationReads = (qs: string[]) => qs.filter((q) => /FROM "public"\."Booking" WHERE "public"\."Booking"\."id" IN/.test(q)).length;
    const counted = async (fn: () => Promise<{ ok: boolean }>) => {
      const { result, m } = await measure(fn);
      expect(result.ok).toBe(true);
      const qs = recorderQueries();
      return { statements: m.statements, transactions: m.transactions, relationReads: relationReads(qs) };
    };

    // Medido el 10-nov contra el Docker local en los 3 roles (app con RLS, owner, service), sobre el turno de ORIGEN
    // (que antes de CF5 ya listaba el cobro, así el «antes» es comparable):
    //   antes de RD:  drawer 6 · ficha 6 · /cobros 6   (actor + turno|paciente|— + cobros + MpAccount + Practitioner +
    //                 UserProfile; /cobros suma el resumen en vez del turno)
    //   después:      drawer 8 · ficha 8 · /cobros 8   (+ Booking por bookingId + Booking por imputedBookingId)
    // Una tx por lectura (runWithRls), sin cambios.
    const drawer = await counted(() => getBookingOnlineCharges({ bookingId: source }));
    const profile = await counted(() => listPatientOnlineCharges({ patientId: pat }));
    const cobros = await counted(() => listOnlineCharges({}));
    for (const [name, c] of [["drawer", drawer], ["ficha", profile], ["/cobros", cobros]] as const) {
      expect({ name, ...c }).toEqual({ name, statements: 8, transactions: 1, relationReads: 2 });
      // El techo del contrato: +2 sobre lo de antes de CF5.
      expect(c.statements - c.relationReads).toBe(6);
    }
  });
});

/** Las sentencias de la última `measure` (el recorder global del query-counter queda con ellas hasta la próxima). */
function recorderQueries(): string[] {
  const rec = (globalThis as unknown as { __kineQueryRecorder: { events: { query: string }[] } }).__kineQueryRecorder;
  return rec.events.map((e) => e.query);
}

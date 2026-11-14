"use server";

/**
 * [TP-2h] Lecturas de cobros online para el staff (T5, contrato C-TP9 del plan §25): drawer del turno
 * (`getBookingOnlineCharges`), `/cobros` (`listOnlineCharges`) y Facturación del paciente (`listPatientOnlineCharges`).
 *
 * Patrón de siempre: `getActor()` → zod → `where: { tenantId }` A MANO en cada query (en prod la conexión tiene
 * BYPASSRLS: es la única barrera; `OnlineCharge` tiene RLS por consultorio en local) → `runWithRls`, una tx por lectura.
 *
 * Quién ve: el mismo criterio que quien COBRA (`canCollectCopago`, C-AS1): Secretaria, Admin, Facturación y Titular con
 * `billing.collect` ven todo; el profesional con `billing.collectOwn` solo los cobros imputados a él. Soporte no tiene
 * `billing.*` (BO2-E/T3): no ve plata de un consultorio ajeno. Un turno o paciente de otro consultorio da «no
 * encontrado», nunca una lista vacía «ok» (no se confirma que el id existe).
 *
 * El DTO lo arma `chargeViewOf` (lib/online-charges-view.ts, puro): sin `rawPayload`, `idempotencyKey`, preferencia ni
 * credencial; la URL del link solo para quien puede anularlo o reenviarlo.
 *
 * CF5 (RD, M26): un cobro PAID sin turno vivo se IMPUTA a otro turno del mismo paciente y profesional. El drawer lo
 * muestra en los DOS turnos: en el de origen (cancelado) como «Imputado al turno del …» y en el destino como «Viene del
 * turno del …» (por eso el filtro es `bookingId` OR el turno efectivo, no solo `bookingId`). Cada fila trae además qué
 * puede hacer ESE viewer: imputar (D-CF5-6: quien cobra ese turno, `canCollectCopago` con el profesional del cobro, nunca
 * soporte) y reintegrar (D-CF5-7: `refundPermission`, el dueño de la cuenta de Mercado Pago). La UI pinta los botones
 * con esto; las actions (ACT) vuelven a correr las mismas reglas bajo lock.
 *
 * Sentencias (medidas en `[CF5-RD3]`, con el getActor): 8 en el drawer, 8 en la ficha, 8 en /cobros. Antes de CF5 eran
 * 6/6/6: las +2 son las relaciones nuevas `booking` e `imputedBooking`, que Prisma 5 resuelve con UN `SELECT … IN (…)`
 * cada una para toda la página (no por fila). `mpAccount.practitionerId` viaja en la sentencia de MpAccount de antes.
 * Se descartó traer los turnos con un JOIN crudo: perdería el `select` tipado que impide que se filtre `rawPayload`.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { effectiveChargeTarget } from "@/lib/online-charge-logic";
import { refundPermission } from "@/lib/online-charge-imputation-logic";
import { planConsumedChargeIdsInTx } from "@/lib/plan-payments-internal";
import { effectiveBookingWhere } from "@/lib/online-charge-effective-sql";
import { getActor, type Actor } from "@/lib/session";
import { runWithRls, type DbClient } from "@/lib/rls";
import { capabilitiesForActor } from "@/lib/authz";
import { canCollectCopago, type Capability } from "@/lib/capabilities";
import { displayMemberName } from "@/lib/display-name";
import { env } from "@/lib/env";
import { CHARGE_STATUSES, type ListOnlineChargesResult, type OnlineChargeView } from "@/lib/online-payments-types";
import {
  chargeFlagsOf,
  chargePeriodRange,
  chargeViewOf,
  decodeChargesCursor,
  duplicatePaidIds,
  encodeChargesCursor,
  isChargePeriod,
  ONLINE_CHARGES_PAGE_SIZE,
  type OnlineChargeRow,
} from "@/lib/online-charges-view";
import type { ActionResult } from "@/lib/validation";

const NO_ACCESS = "No tenés permiso para ver los cobros online.";
const BOOKING_NOT_FOUND = "No encontramos el turno.";
const PATIENT_NOT_FOUND = "No encontramos al paciente.";
const BAD_FILTER = "Filtro inválido.";

const Id = z.string().trim().min(1).max(64);
const BookingInput = z.object({ bookingId: Id });
const PatientInput = z.object({ patientId: Id });
const ListInput = z.object({
  origin: z.enum(["TURNERO", "LINK"]).optional(),
  // «live» = lo que todavía se puede pagar (ACTIVE + AUTHORIZED), el filtro por default de /cobros (TP-3g).
  status: z.enum([...CHARGE_STATUSES, "live"]).optional(),
  period: z.string().trim().refine(isChargePeriod).optional(),
  practitionerId: Id.optional(),
  cursor: z.string().max(200).optional(),
});

/**
 * El `select` exacto: nada de `rawPayload` entero (solo sus banderas), `idempotencyKey` (se lee solo para
 * `chargeSourceOf` y no sale), preferencia ni credencial.
 */
const CHARGE_SELECT = {
  id: true,
  origin: true,
  kind: true,
  status: true,
  practitionerId: true,
  bookingId: true,
  amountCents: true,
  concept: true,
  publicToken: true,
  createdAt: true,
  expiresAt: true,
  mpPaymentId: true,
  mpStatus: true,
  mpStatusDetail: true,
  paymentMethodId: true,
  paymentTypeId: true,
  installments: true,
  paidAmountCents: true,
  approvedAt: true,
  refundedAt: true,
  cancelledAt: true,
  rawPayload: true,
  // CF5 (M26): la imputación, el motivo de anulación (slot_blocked) y los turnos de origen y destino (para «Imputado al
  // turno del …» / «Viene del turno del …» y para saber si el origen está muerto y no se cobró a mano: imputable).
  imputedBookingId: true,
  imputedKind: true,
  imputedAt: true,
  cancelReason: true,
  // PP (PAY): `chargeSourceOf` reduce la key a «desde el portal» y `programId` a «Pago del plan»; ninguno de los dos
  // llega al DTO (C-TP9).
  idempotencyKey: true,
  programId: true,
  // BC3 (M33): el link de un cargo por ausencia (columna del cobro, +0 sentencias): no se ofrece imputar. El concepto del
  // link ya viene sin PHI (`bookingFeeConcept`: fecha y hora del turno, nada de servicio ni profesional, C-AUS8).
  feeId: true,
  booking: {
    select: { status: true, scheduledFor: true, paymentStatus: true, copagoPaymentMethod: true, copagoCollectedById: true },
  },
  imputedBooking: { select: { scheduledFor: true } },
  // `practitionerId` de la cuenta: quién es el dueño de la plata (D-CF5-7, reintegra solo él).
  mpAccount: { select: { kind: true, practitionerId: true } },
  practitioner: { select: { user: { select: { fullName: true } } } },
} satisfies Prisma.OnlineChargeSelect;

type ChargeRecord = Prisma.OnlineChargeGetPayload<{ select: typeof CHARGE_SELECT }>;

function rowOf(c: ChargeRecord): OnlineChargeRow {
  return {
    id: c.id,
    origin: c.origin,
    kind: c.kind,
    status: c.status,
    practitionerId: c.practitionerId,
    bookingId: c.bookingId,
    amountCents: c.amountCents,
    concept: c.concept,
    publicToken: c.publicToken,
    createdAt: c.createdAt,
    expiresAt: c.expiresAt,
    mpPaymentId: c.mpPaymentId,
    mpStatus: c.mpStatus,
    mpStatusDetail: c.mpStatusDetail,
    paymentMethodId: c.paymentMethodId,
    paymentTypeId: c.paymentTypeId,
    installments: c.installments,
    paidAmountCents: c.paidAmountCents,
    approvedAt: c.approvedAt,
    refundedAt: c.refundedAt,
    cancelledAt: c.cancelledAt,
    accountKind: c.mpAccount.kind,
    practitionerName: displayMemberName(c.practitioner.user.fullName) || null,
    // `rawPayload` muere acá: solo pasan las banderas reducidas (`chargeFlagsOf`). Con `mpPaymentId`, `refundedCents` es
    // el reintegro de ESTE pago (F4) y no el del duplicado reintegrado solo (otro pago).
    flags: chargeFlagsOf(c.rawPayload, { mpPaymentId: c.mpPaymentId }),
    imputedBookingId: c.imputedBookingId,
    // La columna es el enum `OnlineChargeKind`, pero el CHECK de M26 la cierra a FULL | DEPOSIT (nunca FREE).
    imputedKind: c.imputedKind === "FULL" || c.imputedKind === "DEPOSIT" ? c.imputedKind : null,
    cancelReason: c.cancelReason,
    idempotencyKey: c.idempotencyKey,
    programId: c.programId,
    feeId: c.feeId,
    booking: c.booking
      ? {
          status: c.booking.status,
          scheduledFor: c.booking.scheduledFor,
          paymentStatus: c.booking.paymentStatus,
          copagoPaymentMethod: c.booking.copagoPaymentMethod,
          copagoCollectedById: c.booking.copagoCollectedById,
        }
      : null,
    imputedBooking: c.imputedBooking ? { scheduledFor: c.imputedBooking.scheduledFor } : null,
  };
}

/** URL de la app leída en cada llamada (los tests la cambian en caliente; `env` se congela al importar). */
function appUrl(): string {
  return process.env.NEXT_PUBLIC_APP_URL?.trim() || env.NEXT_PUBLIC_APP_URL;
}

/**
 * Alcance del viewer: todo el consultorio (`billing.collect`), solo lo suyo (`billing.collectOwn` con profesional
 * propio) o nada. Un actor sin profesional nunca tiene «lo suyo» (mismo cuidado que `canCollectCopago`).
 */
function scopeOf(caps: ReadonlySet<Capability>, actor: Actor): { all: true } | { all: false; practitionerId: string } | null {
  if (caps.has("billing.collect")) return { all: true };
  // IAM-4a: alias chequeado no-null (un actor sin profesional no tiene «lo suyo»).
  const own = actor.practitionerId;
  if (caps.has("billing.collectOwn") && own) return { all: false, practitionerId: own };
  return null;
}

/** El permiso de reintegro del viewer para un cobro (D-CF5-7): lo usan la vista y el prefiltro de `planConsumedInTx`. */
function refundOf(r: Pick<ChargeRecord, "practitionerId" | "mpAccount">, caps: ReadonlySet<Capability>, actor: Actor) {
  // IAM-4a: alias del profesional del viewer (null = no tiene agenda). `refundPermission` lo chequea no-null antes de
  // compararlo con el dueño de la cuenta, igual que `canCollectCopago`.
  const me = actor.practitionerId;
  return refundPermission({
    support: Boolean(actor.support),
    caps,
    actorPractitionerId: me,
    chargePractitionerId: r.practitionerId,
    account: { kind: r.mpAccount.kind, practitionerId: r.mpAccount.practitionerId },
  });
}

/**
 * [PP-STAFF3] Hallazgo 107: qué pagos del plan de la página NO se pueden reintegrar (`plan-consumed`), para pintar
 * «Reintegrar» deshabilitado y explicado antes de la verificación en dos pasos. Solo mira los PAID con `programId` que
 * el viewer podría reintegrar: sin ninguno, 0 sentencias (los techos de `[CF5-RD3]` no se mueven); con alguno, 2.
 */
async function planConsumedInTx(tx: DbClient, tenantId: string, rows: readonly ChargeRecord[], caps: ReadonlySet<Capability>, actor: Actor) {
  const ids = rows.filter((c) => c.programId && c.status === "PAID" && refundOf(c, caps, actor) !== null).map((c) => c.id);
  return ids.length === 0 ? new Set<string>() : planConsumedChargeIdsInTx(tx, tenantId, ids, new Date());
}

/**
 * `perspectiveBookingId`: el turno del drawer. Si es el DESTINO de una imputación, el cobro sale «in» («Viene del turno
 * del …»); desde la ficha y /cobros no hay turno desde el que mirar y sale «out».
 */
function viewsOf(
  rows: ChargeRecord[],
  caps: ReadonlySet<Capability>,
  actor: Actor,
  perspectiveBookingId: string | null = null,
  planConsumed: ReadonlySet<string> = new Set()
): OnlineChargeView[] {
  const parsed = rows.map(rowOf);
  // «Duplicado» por el turno y el efecto EFECTIVOS (M26): un FULL imputado ya no compite con otro FULL del turno de
  // origen (se fue a cubrir otro turno), y uno imputado como parcial (`imputedKind` DEPOSIT) no es un pago total.
  const dupes = duplicatePaidIds(
    parsed.map((r) => {
      const eff = effectiveChargeTarget({
        bookingId: r.bookingId,
        kind: r.kind,
        imputedBookingId: r.imputedBookingId ?? null,
        imputedKind: r.imputedKind ?? null,
      });
      return { id: r.id, status: r.status, approvedAt: r.approvedAt, bookingId: eff.bookingId, kind: eff.kind };
    })
  );
  const url = appUrl();
  const recordOf = new Map(rows.map((c) => [c.id, c] as const));
  return parsed.map((r) => {
    // Soporte nunca gestiona (y además no llega: no tiene billing.*). Anular/reenviar = cobrar ese turno (C-TP9);
    // imputar, lo mismo (D-CF5-6: quien cobra para el profesional del cobro).
    const collects = !actor.support && canCollectCopago(caps, actor.practitionerId, r.practitionerId);
    return chargeViewOf(r, {
      appUrl: url,
      canManage: collects,
      siblingPaid: dupes.has(r.id),
      canImpute: collects,
      // IAM-4a: `refundPermission` chequea el profesional del viewer no-null antes de compararlo con el dueño de la cuenta.
      refund: refundOf(recordOf.get(r.id)!, caps, actor),
      perspectiveBookingId,
      planConsumed: planConsumed.has(r.id),
    });
  });
}

export async function getBookingOnlineCharges(raw: { bookingId: string }): Promise<ActionResult<OnlineChargeView[]>> {
  const actor = await getActor();
  const parsed = BookingInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: BOOKING_NOT_FOUND };
  const { bookingId } = parsed.data;
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);
  if (!scopeOf(caps, actor)) return { ok: false, error: NO_ACCESS };

  const res = await runWithRls(tenantId, async (tx: DbClient) => {
    const booking = await tx.booking.findFirst({ where: { id: bookingId, tenantId }, select: { practitionerId: true } });
    if (!booking) return { ok: false as const, error: BOOKING_NOT_FOUND };
    if (!canCollectCopago(caps, actor.practitionerId, booking.practitionerId)) return { ok: false as const, error: NO_ACCESS };
    // Los dos sentidos de la imputación (M26): lo que tiene este turno como `bookingId` (también lo que se fue imputado a
    // otro: el origen sigue mostrándolo, con «Imputado al turno del …») y lo imputado A este turno (turno efectivo).
    // `bookingId` solo dejaba al destino sin ver el pago que lo cubre. Ambas ramas usan índice (bookingId y el parcial
    // de imputedBookingId).
    const rows = await tx.onlineCharge.findMany({
      where: { tenantId, OR: [{ bookingId }, effectiveBookingWhere(bookingId)] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: CHARGE_SELECT,
      // Un turno junta a lo sumo un cobro del turnero y unos pocos links (uno vivo a la vez): el techo es defensivo.
      take: 50,
    });
    return { ok: true as const, rows, planConsumed: await planConsumedInTx(tx, tenantId, rows, caps, actor) };
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, data: viewsOf(res.rows, caps, actor, bookingId, res.planConsumed) };
}

export async function listPatientOnlineCharges(raw: { patientId: string }): Promise<ActionResult<OnlineChargeView[]>> {
  const actor = await getActor();
  const parsed = PatientInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: PATIENT_NOT_FOUND };
  const { patientId } = parsed.data;
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);
  const scope = scopeOf(caps, actor);
  if (!scope) return { ok: false, error: NO_ACCESS };

  const res = await runWithRls(tenantId, async (tx: DbClient) => {
    // Archivado incluido: sus cobros siguen siendo plata del consultorio (Facturación los muestra igual).
    const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true } });
    if (!patient) return { ok: false as const, error: PATIENT_NOT_FOUND };
    const rows = await tx.onlineCharge.findMany({
      where: { tenantId, patientId, ...(scope.all ? {} : { practitionerId: scope.practitionerId }) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: CHARGE_SELECT,
      take: 200,
    });
    return { ok: true as const, rows, planConsumed: await planConsumedInTx(tx, tenantId, rows, caps, actor) };
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, data: viewsOf(res.rows, caps, actor, null, res.planConsumed) };
}

type SummaryRow = { paidCents: number; liveCount: number; liveCents: number };

export async function listOnlineCharges(raw: {
  origin?: "TURNERO" | "LINK";
  status?: string;
  period?: string;
  practitionerId?: string;
  cursor?: string;
}): Promise<ActionResult<ListOnlineChargesResult>> {
  const actor = await getActor();
  const parsed = ListInput.safeParse(raw ?? {});
  if (!parsed.success) return { ok: false, error: BAD_FILTER };
  const f = parsed.data;
  const cursor = f.cursor ? decodeChargesCursor(f.cursor) : null;
  if (f.cursor && !cursor) return { ok: false, error: BAD_FILTER };
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);
  const scope = scopeOf(caps, actor);
  if (!scope) return { ok: false, error: NO_ACCESS };
  // `collectOwn` con el filtro de OTRO profesional: no se le muestra nada ajeno (y no se le dice si existe).
  if (!scope.all && f.practitionerId && f.practitionerId !== scope.practitionerId) {
    return { ok: true, data: { rows: [], nextCursor: null, summary: { paidCents: 0, liveCount: 0, liveCents: 0 } } };
  }
  const practitionerId = scope.all ? (f.practitionerId ?? null) : scope.practitionerId;
  const range = f.period && isChargePeriod(f.period) ? chargePeriodRange(f.period, new Date()) : null;

  // Base del filtro SIN estado: el resumen (cobrado / por cobrar) es del período, profesional y origen elegidos, no
  // del estado (filtrar «Vencidos» no puede dejar el «Cobrado» en $ 0).
  const base: Prisma.OnlineChargeWhereInput = {
    tenantId,
    ...(f.origin ? { origin: f.origin } : {}),
    ...(practitionerId ? { practitionerId } : {}),
    ...(range ? { createdAt: { gte: range.from, ...(range.to ? { lt: range.to } : {}) } } : {}),
  };
  const statusWhere: Prisma.OnlineChargeWhereInput =
    f.status === "live" ? { status: { in: ["ACTIVE", "AUTHORIZED"] } } : f.status ? { status: f.status } : {};
  const cursorWhere: Prisma.OnlineChargeWhereInput = cursor
    ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }
    : {};

  const { rows, summary, planConsumed } = await runWithRls(tenantId, async (tx: DbClient) => {
    const rows = await tx.onlineCharge.findMany({
      where: { AND: [base, statusWhere, cursorWhere] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: CHARGE_SELECT,
      take: ONLINE_CHARGES_PAGE_SIZE + 1,
    });
    // Una sola sentencia para los tres números (FILTER), con los mismos filtros que la página salvo estado y cursor.
    // `createdAt` es TIMESTAMP sin zona guardado en UTC: el parámetro va como timestamptz → UTC (molde de
    // lib/dashboard.ts), así el borde del mes AR no depende de la TimeZone de la sesión.
    const from = range?.from ?? null;
    const to = range?.to ?? null;
    const [s] = await tx.$queryRaw<SummaryRow[]>`
      SELECT
        COALESCE(SUM(c."amountCents") FILTER (WHERE c."status" = 'PAID'), 0)::int AS "paidCents",
        COUNT(*) FILTER (WHERE c."status" IN ('ACTIVE', 'AUTHORIZED'))::int AS "liveCount",
        COALESCE(SUM(c."amountCents") FILTER (WHERE c."status" IN ('ACTIVE', 'AUTHORIZED')), 0)::int AS "liveCents"
      FROM "OnlineCharge" c
      WHERE c."tenantId" = ${tenantId}
        AND (${f.origin ?? null}::text IS NULL OR c."origin"::text = ${f.origin ?? null}::text)
        AND (${practitionerId}::text IS NULL OR c."practitionerId" = ${practitionerId}::text)
        AND (${from}::timestamptz IS NULL OR c."createdAt" >= (${from}::timestamptz AT TIME ZONE 'UTC'))
        AND (${to}::timestamptz IS NULL OR c."createdAt" < (${to}::timestamptz AT TIME ZONE 'UTC'))`;
    const planConsumed = await planConsumedInTx(tx, tenantId, rows.slice(0, ONLINE_CHARGES_PAGE_SIZE), caps, actor);
    return { rows, summary: s ?? { paidCents: 0, liveCount: 0, liveCents: 0 }, planConsumed };
  });

  const more = rows.length > ONLINE_CHARGES_PAGE_SIZE;
  const page = more ? rows.slice(0, ONLINE_CHARGES_PAGE_SIZE) : rows;
  const last = page[page.length - 1];
  return {
    ok: true,
    data: {
      rows: viewsOf(page, caps, actor, null, planConsumed),
      nextCursor: more && last ? encodeChargesCursor(last) : null,
      summary: { paidCents: summary.paidCents, liveCount: summary.liveCount, liveCents: summary.liveCents },
    },
  };
}

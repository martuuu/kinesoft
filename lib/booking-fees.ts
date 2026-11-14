"use server";

/**
 * BC3 W2 · AUS-FEE · acciones del CARGO POR AUSENCIA (C-AUS5/7/8/9; `wip-20/bc-design-aus.md`). El cuerpo vive en
 * `lib/booking-fees-internal.ts` (server-only); acá solo el contrato de una action (AGENTS.md §4): `getActor()` → zod →
 * `runWithRls(tenantId, …)` con `tenantId` a mano adentro → errores de la base mapeados a copy (`bookingFeeWriteErrorOf`)
 * → lo de red (preferencia de MP, vencer las viejas, mail) DESPUÉS del commit (`afterFeeCommitted`). `"use server"`: solo
 * exporta funciones async; el modo lectura / soporte vuelve como `{ ok: false, error }` (`withReadOnlyResult`).
 *
 * Fallas: `{ ok: false, error, code }` con `code` de `BookingFeeErrorCode` (la UI de W3 decide por el código: `stale` →
 * recargar, `quoteChanged` → mostrar la cotización nueva que viene en `quote`).
 */
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { capabilitiesForActor } from "@/lib/authz";
import { withReadOnlyResult } from "@/lib/read-only-result";
import {
  BOOKING_FEE_COPY,
  FeeCollectInputSchema,
  FeeGenerateInputSchema,
  FeeResendInputSchema,
  FeeTransitionInputSchema,
  PatientFeeDuesInputSchema,
  type BookingFeeErrorCode,
  type BookingFeeStatus,
  type PatientFeeDue,
} from "@/lib/booking-fees-types";
import {
  afterFeeCommitted,
  bookingFeeWriteErrorOf,
  bookingFeesInTx,
  collectFeeInTx,
  feeScopeOf,
  generateBookingFeeInTx,
  patientFeeDuesInTx,
  patientFeesToCollectInTx,
  resendFeeLinkInTx,
  uncollectFeeInTx,
  waiveFeeInTx,
  type BookingFeeView,
  type BookingFeesData,
  type FeeActor,
  type FeeAfterCommit,
  type FeeGenerateQuote,
  type FeeTransitionOutcome,
} from "@/lib/booking-fees-internal";

type FeeFail = { ok: false; error: string; code: BookingFeeErrorCode; quote?: FeeGenerateQuote };
type FeeResult<T> = { ok: true; data: T } | FeeFail;

const fail = (code: BookingFeeErrorCode, error?: string): FeeFail => ({ ok: false, code, error: error ?? (BOOKING_FEE_COPY[code] as string) });

const feeActorOf = (a: { userId: string; tenantId: string; practitionerId: string | null }): FeeActor => ({
  userId: a.userId,
  tenantId: a.tenantId,
  practitionerId: a.practitionerId,
});

/** Corre la escritura; un error de M33 (o un `BookingFeeWriteError`) vuelve como falla con copy, el resto se re-tira. */
async function writing<T>(fn: () => Promise<FeeResult<T>>): Promise<FeeResult<T> | { ok: false; error: string }> {
  return withReadOnlyResult(async () => {
    try {
      return await fn();
    } catch (e) {
      const mapped = bookingFeeWriteErrorOf(e);
      if (mapped) return fail(mapped.code, mapped.error);
      throw e;
    }
  });
}

type FeeState = { feeId: string; status: BookingFeeStatus; updatedAt: string };

async function transition(
  raw: unknown,
  schema: typeof FeeCollectInputSchema | typeof FeeTransitionInputSchema,
  run: (tx: Parameters<Parameters<typeof runWithRls>[1]>[0], actor: FeeActor, input: never, now: Date) => Promise<FeeTransitionOutcome>
): Promise<FeeResult<FeeState> | { ok: false; error: string }> {
  const actor = await getActor();
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail("invalid");
  return writing(async () => {
    const r = await runWithRls(actor.tenantId, (tx) => run(tx, feeActorOf(actor), parsed.data as never, new Date()));
    if (r.kind === "error") return fail(r.code, r.error);
    await afterFeeCommitted(r.after);
    return { ok: true, data: { feeId: r.fee.id, status: r.fee.status, updatedAt: r.fee.updatedAt.toISOString() } };
  });
}

/** «Cobrar» a mano con medio (C-AS2 / C-AUS5). `expectedUpdatedAt` = `BookingFee.updatedAt` que vio la recepción. */
export async function collectBookingFee(raw: { feeId: string; method: string; expectedUpdatedAt: string }) {
  return transition(raw, FeeCollectInputSchema, collectFeeInTx);
}

/** «Anular cobro» (E11): PAID(MANUAL) → PENDING. */
export async function uncollectBookingFee(raw: { feeId: string; expectedUpdatedAt: string }) {
  return transition(raw, FeeTransitionInputSchema, uncollectFeeInTx);
}

/** «Perdonar» (C-AUS7): el profesional del cargo o el Titular. */
export async function waiveBookingFee(raw: { feeId: string; expectedUpdatedAt: string }) {
  return transition(raw, FeeTransitionInputSchema, waiveFeeInTx);
}

/** «Generar cargo» (STAFF_LATER, ≤ 30 días del cierre). Con `quoteChanged` vuelve la cotización nueva en `quote`. */
export async function generateBookingFee(raw: {
  bookingId: string;
  quoteCents: number;
  idempotencyKey: string;
}): Promise<FeeResult<{ feeId: string; replay: boolean; status: BookingFeeStatus; owedCents: number }> | { ok: false; error: string }> {
  const actor = await getActor();
  const parsed = FeeGenerateInputSchema.safeParse(raw);
  if (!parsed.success) return fail("invalid");
  return writing(async () => {
    const r = await runWithRls(actor.tenantId, (tx) => generateBookingFeeInTx(tx, feeActorOf(actor), parsed.data, new Date()));
    if (r.kind === "error") return { ...fail(r.code, r.error), ...(r.quote ? { quote: r.quote } : {}) };
    await afterFeeCommitted(r.after);
    return { ok: true, data: { feeId: r.fee.id, replay: r.kind === "replay", status: r.fee.status, owedCents: r.fee.owedCents } };
  });
}

/** «Reenviar link» (D-AUS-16): anula el vivo, crea `fee:<feeId>:<uuid>` y manda el mail con el link nuevo. */
export async function resendBookingFeeLink(raw: {
  feeId: string;
  idempotencyKey: string;
}): Promise<FeeResult<{ chargeId: string; replay: boolean; expiresAt: string | null }> | { ok: false; error: string }> {
  const actor = await getActor();
  const parsed = FeeResendInputSchema.safeParse(raw);
  if (!parsed.success) return fail("invalid");
  return writing(async () => {
    const r = await runWithRls(actor.tenantId, (tx) => resendFeeLinkInTx(tx, feeActorOf(actor), parsed.data, new Date()));
    if (r.kind === "error") return fail(r.code, r.error);
    const after: FeeAfterCommit = r.after;
    await afterFeeCommitted(after);
    return { ok: true, data: { chargeId: r.chargeId, replay: r.replay, expiresAt: r.expiresAt?.toISOString() ?? null } };
  });
}

/**
 * Chip «Debe $X» de Recepción y Sala (C-AUS9): lo que debe cada paciente pedido (≤ 200) en UNA sentencia. Quien cobra
 * todo (`billing.collect`) ve todos los cargos; el profesional (`collectOwn`) solo los suyos; sin permiso de cobro, nada.
 */
export async function getPatientFeeDues(patientIds: string[]): Promise<FeeResult<PatientFeeDue[]>> {
  const actor = await getActor();
  const parsed = PatientFeeDuesInputSchema.safeParse(patientIds);
  if (!parsed.success) return fail("invalid");
  const scope = feeScopeOf(await capabilitiesForActor(actor), actor.practitionerId);
  if (scope === undefined || parsed.data.length === 0) return { ok: true, data: [] };
  const data = await runWithRls(actor.tenantId, (tx) => patientFeeDuesInTx(tx, actor.tenantId, parsed.data, scope));
  return { ok: true, data };
}

/** Sección del cargo del drawer (diferida): los cargos del turno y, si se puede, la cotización para «Generar cargo». */
export async function getBookingFees(bookingId: string): Promise<FeeResult<BookingFeesData>> {
  const actor = await getActor();
  if (typeof bookingId !== "string" || bookingId.length < 1 || bookingId.length > 64) return fail("invalid");
  const caps = await capabilitiesForActor(actor);
  const r = await runWithRls(actor.tenantId, (tx) => bookingFeesInTx(tx, feeActorOf(actor), caps, bookingId, new Date()));
  if (r.kind === "error") return fail(r.code, r.error);
  return { ok: true, data: r.data };
}

/** Modal de cobro desde el chip (diferido): los cargos PENDING del paciente que el actor puede cobrar (≤ 10). */
export async function getPatientFeesToCollect(patientId: string): Promise<FeeResult<{ fees: BookingFeeView[] }>> {
  const actor = await getActor();
  if (typeof patientId !== "string" || patientId.length < 1 || patientId.length > 64) return fail("invalid");
  const caps = await capabilitiesForActor(actor);
  const fees = await runWithRls(actor.tenantId, (tx) => patientFeesToCollectInTx(tx, feeActorOf(actor), caps, patientId));
  return { ok: true, data: { fees } };
}

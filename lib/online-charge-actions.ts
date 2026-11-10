"use server";

/**
 * [CF5-K] STUB de las actions de imputar y reintegrar cobros online (CF5, `cf5-design-mon.md` §3.2). Las firmas son el
 * contrato EXACTO; el cuerpo lo escribe ACT en W3 (getActor → zod → withReadOnlyResult → canCollectCopago con el
 * profesional del cobro → [reintegro: refundPermission; cuenta del consultorio → requireStepUp ANTES de la tx] →
 * runWithRls → post-commit: vencer preferencias, afterBookingsCommitted, revalidatePath).
 *
 * Por qué un stub que no hace nada en vez de no crear el archivo: la UI (UIM) y los internos (IMP, MPW) se escriben en
 * paralelo contra estas firmas. Mientras tanto el endpoint existe (Next expone todo export de un `"use server"`
 * alcanzable), pero no lee ni escribe nada: devuelve «No disponible» sin tocar sesión ni base. Los argumentos no se
 * usan a propósito.
 */
import type {
  ImputationTargetsView,
  ImputeActionResult,
  ImputeOnlineChargeInput,
  RefundOnlineChargeInput,
  RefundOnlineChargeResult,
} from "@/lib/online-charge-actions-types";
import type { ActionResult } from "@/lib/validation";

const UNAVAILABLE = "No disponible";

export async function listImputationTargets(raw: { chargeId: string }): Promise<ActionResult<ImputationTargetsView>> {
  void raw;
  return { ok: false, error: UNAVAILABLE };
}

export async function imputeOnlineCharge(raw: ImputeOnlineChargeInput): Promise<ImputeActionResult> {
  void raw;
  return { ok: false, error: UNAVAILABLE };
}

export async function refundOnlineCharge(raw: RefundOnlineChargeInput): Promise<ActionResult<RefundOnlineChargeResult>> {
  void raw;
  return { ok: false, error: UNAVAILABLE };
}

import "server-only";
import { ForbiddenError } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { capabilitiesForActor, requireTenantSensitive } from "@/lib/authz";
import { mpConnectMode } from "@/lib/env";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { loadAccountViews, mpAccountViewOf } from "@/lib/mp-connect/accounts-internal";
import { DEFAULT_PAYMENT_POLICY, type PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import type { OnlinePaymentsSettingsView } from "@/lib/mp-connect-types";
import { asPlanPaymentMode } from "@/lib/plan-payment-logic";

/**
 * Lectura del panel «Cobros online» (T5, contrato C-TP4/C-TP5). CF4 MPR (cf4-design §C.e): vivía en
 * `lib/booking-payment-policy.ts` y además se re-exportaba desde `lib/mp-connect-actions.ts`, los dos `"use server"`:
 * dos endpoints POST que ningún cliente llamaba (el loader de /configuracion arma la misma vista en su tx; lo fija
 * `pf2-config-budget`). Acá es server-only: la usan los tests de integración como lectura de referencia.
 *
 * `POLICY_SELECT` / `policyOf` se comparten con `savePaymentPolicy` (misma forma de la política en lectura y escritura).
 */
export const POLICY_SELECT = {
  mode: true,
  chargeKind: true,
  fixedCents: true,
  percentBps: true,
  useClinicAccount: true,
  cancellationNote: true,
  updatedAt: true,
  // [PP-STAFF1] (M28): «Cobro de planes». No entra en `policyOf` (no es parte de C-TP5): va suelto en la vista.
  planPaymentMode: true,
} as const;

export function policyOf(row: PaymentPolicyInput): PaymentPolicyInput {
  return {
    mode: row.mode,
    chargeKind: row.chargeKind,
    fixedCents: row.fixedCents,
    percentBps: row.percentBps,
    useClinicAccount: row.useClinicAccount,
    cancellationNote: row.cancellationNote,
  };
}

/**
 * Lo que necesita el panel «Cobros online» (`tenant.sensitive`). `null` = sin el permiso: la pestaña no existe para
 * ese actor (no es un error que mostrar). Soporte la ve (tiene `tenant.sensitive`) pero no maneja la cuenta.
 */
export async function getOnlinePaymentsSettings(): Promise<OnlinePaymentsSettingsView | null> {
  let actor;
  try {
    actor = await requireTenantSensitive();
  } catch (e) {
    if (e instanceof ForbiddenError) return null;
    throw e;
  }
  const tenantId = actor.tenantId;
  const caps = await capabilitiesForActor(actor);
  const mode = mpConnectMode();

  const { row, practitioners, particular } = await runWithRls(tenantId, async (tx) => {
    const row = await tx.bookingPaymentPolicy.findUnique({ where: { tenantId }, select: POLICY_SELECT });
    const practitioners = await tx.practitioner.findMany({
      where: bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }),
      orderBy: { createdAt: "asc" },
      select: { id: true, user: { select: { fullName: true } } },
    });
    // TP-ZF3 (A1): el precio de Particular para el aviso «Particular está en $ 0». Mismo orden que `listInsurersInTx`
    // (lo que usa la página): si hubiera dos filas Particular, las dos lecturas eligen la misma.
    const particular = await tx.insurer.findFirst({
      where: { tenantId, isParticular: true },
      orderBy: [{ active: "desc" }, { name: "asc" }],
      select: { copagoCents: true },
    });
    return { row, practitioners, particular };
  });
  const views = await loadAccountViews({ tenantId, practitionerIds: practitioners.map((p) => p.id), includeClinic: true });

  const rows = practitioners.map((p) => {
    const v = views.byPractitioner.get(p.id) ?? null;
    return {
      practitionerId: p.id,
      name: p.user.fullName?.trim() || "Profesional",
      status: v ? v.status : ("NONE" as const),
      linksDelegated: v ? v.status !== "DISCONNECTED" && v.linksDelegated : false,
    };
  });

  return {
    policy: row ? policyOf(row) : DEFAULT_PAYMENT_POLICY,
    policyUpdatedAt: row ? row.updatedAt.toISOString() : null,
    planPaymentMode: (row ? asPlanPaymentMode(row.planPaymentMode) : null) ?? "PER_BOOKING",
    connectMode: mode,
    publicBookingEnabled: actor.entitlements.publicBookingEnabled,
    clinicAccount: mpAccountViewOf(views.clinic, mode),
    canManageClinicAccount: !actor.support && caps.has("account.owner"),
    practitioners: rows,
    withoutMpCount: rows.filter((r) => r.status !== "ACTIVE").length,
    particularCopagoCents: particular ? particular.copagoCents : null,
  };
}

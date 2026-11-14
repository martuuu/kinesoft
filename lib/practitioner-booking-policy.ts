"use server";

/**
 * BC3 W1 · AUS-CFG (C-AUS1, decisión 33; D-AUS-5/13/14/15; M33) · action de los PLAZOS y la SEÑA por profesional.
 *
 * - `setPractitionerBookingPolicy(raw)`: el form entero del profesional: plazo para cancelar, plazo para reprogramar y
 *   seña (en bloque). `null` en cada uno = «Usar la del consultorio» (`Tenant.portal*MinMinutes` / `BookingPaymentPolicy`);
 *   la cuenta (`useClinicAccount`) y la nota de cancelación son siempre del consultorio y no viajan. La resolución
 *   (`COALESCE`, la seña en bloque) es de `effectiveBookingPolicy` (AUS-POL); acá solo se guarda la fila.
 *
 * Gate (D-AUS-15): el propio profesional (desde «Mi agenda», por `actor.practitionerId`, sin query) o `tenant.sensitive`
 * (el Titular o quien tenga «Configuración» salvo Secretaria y Facturación, para cualquier profesional desde
 * Configuración). Soporte: tx de solo lectura → `withReadOnlyResult` con su copy. `writableError` antes de leer.
 *
 * Patrón: `getActor()` → zod (espejo de los CHECK de M33: un input que pasa no es un 23514) → `tenantId` a mano →
 * `runWithRls`, con `FOR UPDATE` + CAS por `updatedAt` y el audit `practitioner_booking_policy.update` en la MISMA tx
 * (solo id del profesional, minutos, modo/tipo, centavos y bps: C-AUS8). Mismo contenido = sin write ni audit.
 */
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { logger } from "@/lib/logger";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import {
  practitionerOfTenantInTx,
  writePractitionerBookingPolicyInTx,
  type PolicyWriteOutcome,
} from "@/lib/absence-fee-rules-internal";
import {
  BOOKING_POLICY_CONFIG_COPY as COPY,
  PractitionerBookingPolicySchema,
} from "@/lib/practitioner-booking-policy-types";
import type { ActionResult } from "@/lib/validation";

export async function setPractitionerBookingPolicy(
  ...args: Parameters<typeof setPractitionerBookingPolicyImpl>
): ReturnType<typeof setPractitionerBookingPolicyImpl> {
  return withReadOnlyResult(() => setPractitionerBookingPolicyImpl(...args));
}

async function setPractitionerBookingPolicyImpl(raw: unknown): Promise<ActionResult<{ updatedAt: string | null }>> {
  const actor = await getActor();
  const parsed = PractitionerBookingPolicySchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".") || "form";
      (fieldErrors[key] ??= []).push(issue.message);
    }
    // El mensaje de zod por default («Number must be…») no le dice nada a nadie: los que son nuestros (refine) sí.
    const custom = parsed.error.issues.find((i) => i.code === "custom")?.message;
    return { ok: false, error: custom ?? COPY.invalidPolicy, fieldErrors };
  }
  const { practitionerId, expectedUpdatedAt, cancelMinMinutes, rescheduleMinMinutes, deposit } = parsed.data;
  if (!isActorPractitioner(actor, practitionerId)) {
    const caps = await capabilitiesForActor(actor);
    if (!caps.has("tenant.sensitive")) return { ok: false, error: COPY.forbiddenPractitioner };
  }
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const tenantId = actor.tenantId;

  let res: PolicyWriteOutcome | { kind: "notFound" };
  try {
    res = await runWithRls<PolicyWriteOutcome | { kind: "notFound" }>(tenantId, async (tx) => {
      if (!(await practitionerOfTenantInTx(tx, tenantId, practitionerId))) return { kind: "notFound" };
      return writePractitionerBookingPolicyInTx(tx, {
        tenantId,
        actorUserId: actor.userId,
        practitionerId,
        expectedUpdatedAt,
        values: { cancelMinMinutes, rescheduleMinMinutes, deposit },
      });
    });
  } catch (e) {
    const roFail = readOnlyFailure(e);
    if (roFail) return roFail;
    // Dos «primer guardado» a la vez: el PK (`practitionerId`) deja pasar uno; el otro recarga.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false, error: COPY.conflict };
    logger.error("practitionerBookingPolicy.set.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: COPY.saveFailed };
  }
  switch (res.kind) {
    case "notFound":
      return { ok: false, error: COPY.notFound };
    case "stale":
      return { ok: false, error: COPY.conflict };
    case "same":
      return { ok: true, data: { updatedAt: res.updatedAt?.toISOString() ?? null } };
    case "changed":
      // El turnero, el portal y el link de gestión leen la política en cada request (sin cache por tenant): alcanza con
      // la pantalla del staff que la muestra.
      revalidatePath("/configuracion");
      return { ok: true, data: { updatedAt: res.updatedAt?.toISOString() ?? null } };
  }
}

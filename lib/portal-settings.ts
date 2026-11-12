"use server";

/**
 * [PP-STAFF1] Configuración del portal del paciente (plan §33: R10/E9, G2, C-PP-M5 «Configuración»; §5.5 W3).
 *
 * - `savePortalSettings`: plazos de autogestión del portal (`Tenant.portalCancelMinMinutes` /
 *   `portalRescheduleMinMinutes`, minutos, NULL = apagado) y la hora del aviso del mismo día
 *   (`Tenant.patientDayReminderHour`, 6..11 AR, NULL = apagado). Vive en Configuración › General, al lado del switch
 *   «Turnos online».
 * - `savePlanPaymentMode`: `BookingPaymentPolicy.planPaymentMode` (PER_BOOKING | TOTAL | BOTH), en «Cobros online».
 *
 * Permiso: `tenant.sensitive`, el mismo del turnero (`setPublicBookingEnabled`) y de la política de cobro
 * (`savePaymentPolicy`). Los plazos deciden si un paciente cancela solo y se lleva el reintegro de la seña: es plata y
 * agenda, no algo operativo de la Secretaria. Soporte la ve pero no escribe (sin `withSupportWritable`: la tx va en solo
 * lectura y `withReadOnlyResult` lo devuelve con copy, como `savePaymentPolicy`).
 *
 * Patrón (AGENTS §4): Actor → zod espejo de los CHECK (M27 / M28; un input que pasa no es un 23514) → `tenantId` a mano
 * (en prod la conexión tiene BYPASSRLS) → `runWithRls`, con audit en la MISMA tx (el evento existe si y solo si el cambio
 * existe). Mismo valor = ni write ni audit. `FOR UPDATE` para que el `from` del audit sea el que realmente se pisó.
 */
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { auditInTx } from "@/lib/audit";
import { writableError } from "@/lib/session";
import { requireTenantSensitive } from "@/lib/authz";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { DEFAULT_PAYMENT_POLICY } from "@/lib/booking-payment-policy-types";
import { asPlanPaymentMode, type PlanPaymentMode } from "@/lib/plan-payment-logic";
import {
  PlanPaymentModeSchema,
  PortalSettingsSchema,
  samePortalSettings,
  type PortalSettingsView,
} from "@/lib/portal-settings-logic";
import type { ActionResult } from "@/lib/validation";

const FORBIDDEN =
  "Solo el titular o quien tenga «Configuración» (no la Secretaría ni Facturación) configura el portal del paciente.";
const INVALID = "Revisá los plazos del portal.";
const INVALID_MODE = "Elegí cómo se cobran los planes.";
const STALE_POLICY = "Otra persona cambió los cobros online mientras los editabas. Recargá la página y revisá antes de guardar.";

export async function savePortalSettings(
  ...args: Parameters<typeof savePortalSettingsImpl>
): ReturnType<typeof savePortalSettingsImpl> {
  return withReadOnlyResult(() => savePortalSettingsImpl(...args));
}

async function savePortalSettingsImpl(input: PortalSettingsView): Promise<ActionResult> {
  const actor = await requireTenantSensitive(FORBIDDEN);
  const parsed = PortalSettingsSchema.safeParse(input ?? {});
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed.error.flatten().fieldErrors)) if (v) fieldErrors[k] = [INVALID];
    return { ok: false, error: INVALID, fieldErrors };
  }
  // Antes de leer: sin esto, un guardado sin cambios le diría «guardado» a soporte o a un consultorio en solo lectura.
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const to: PortalSettingsView = parsed.data;
  const tenantId = actor.tenantId;

  const changed = await runWithRls(tenantId, async (tx) => {
    const [prev] = await tx.$queryRaw<
      { portalCancelMinMinutes: number | null; portalRescheduleMinMinutes: number | null; patientDayReminderHour: number | null }[]
    >`SELECT "portalCancelMinMinutes", "portalRescheduleMinMinutes", "patientDayReminderHour"
        FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
    if (!prev) return false;
    const from: PortalSettingsView = {
      cancelMinMinutes: prev.portalCancelMinMinutes,
      rescheduleMinMinutes: prev.portalRescheduleMinMinutes,
      dayReminderHour: prev.patientDayReminderHour,
    };
    if (samePortalSettings(from, to)) return false;
    // PP-W3F10 (B2 del revisor de W3): SQL crudo para NO mover `Tenant.updatedAt` (mismo molde que `savePlanPaymentMode`
    // con la política). Ese `updatedAt` es la versión del formulario de Configuración › General (la `key` que lo
    // remonta y su lock optimista): con `tx.tenant.update` el `@updatedAt` de Prisma lo movía, y guardar esta tarjeta
    // —que vive al lado— remontaba General y le borraba a quien estaba tipeando, o le daba «otra persona cambió».
    // Valores ya validados por el zod espejo de los CHECK de M27; el último que guarda gana y queda en el audit.
    await tx.$executeRaw`
      UPDATE "Tenant"
         SET "portalCancelMinMinutes" = ${to.cancelMinMinutes},
             "portalRescheduleMinMinutes" = ${to.rescheduleMinMinutes},
             "patientDayReminderHour" = ${to.dayReminderHour}
       WHERE "id" = ${tenantId}`;
    await auditInTx(tx, {
      tenantId,
      actorId: actor.userId,
      action: "tenant.portal_settings",
      entity: "Tenant",
      entityId: tenantId,
      payload: { from, to },
    });
    return true;
  });
  if (changed) {
    // El portal lee los plazos y la hora en cada request (`loadPortalClinicContext`, sin cache por tenant) y el cron
    // horario también: alcanza con las rutas del staff que los muestran (Configuración y el aviso de R10 en Inicio).
    revalidatePath("/configuracion");
    revalidatePath("/dashboard");
  }
  return { ok: true, data: undefined };
}

/**
 * Modo de cobro de los planes en el portal (C-PP-M5). Columna suelta de `BookingPaymentPolicy`, fuera del form de la
 * política (`savePaymentPolicy`), a propósito:
 *  - `PaymentPolicyInput` es el contrato C-TP5 que también consume la lógica del turnero (`decideOnlineCharge`); sumarle
 *    un campo que el turnero no usa lo obligaría a viajar por todos lados.
 *  - El UPDATE es SQL crudo y NO mueve `updatedAt`: ese `updatedAt` es el optimistic lock del form de la política; si
 *    lo moviera, guardar el modo de planes le daría «otra persona cambió la política» al que tiene ese form abierto.
 *    El modo es un valor absoluto: el último que guarda gana (como el switch del turnero), y queda en el audit.
 *  - Sin fila de política (= OFF, M18) y con un modo distinto del default se crea la fila con los defaults de M18 y se
 *    devuelve `created: true`: el panel recarga para que el form de la política tome el `updatedAt` nuevo.
 */
export async function savePlanPaymentMode(
  ...args: Parameters<typeof savePlanPaymentModeImpl>
): ReturnType<typeof savePlanPaymentModeImpl> {
  return withReadOnlyResult(() => savePlanPaymentModeImpl(...args));
}

async function savePlanPaymentModeImpl(mode: PlanPaymentMode): Promise<ActionResult<{ created: boolean }>> {
  const actor = await requireTenantSensitive(
    "Solo el titular o quien tenga «Configuración» (no la Secretaría ni Facturación) configura los cobros online."
  );
  const parsed = PlanPaymentModeSchema.safeParse(mode);
  if (!parsed.success) return { ok: false, error: INVALID_MODE };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  const to = parsed.data;
  const tenantId = actor.tenantId;

  try {
    const r = await runWithRls(tenantId, async (tx) => {
      const [prev] = await tx.$queryRaw<{ planPaymentMode: string }[]>`
        SELECT "planPaymentMode" FROM "BookingPaymentPolicy" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
      // Sin fila = el default de la columna (PER_BOOKING). Un valor fuera del CHECK no puede existir; si existiera, se
      // pisa (es lo que se quiere arreglar).
      const from: PlanPaymentMode = prev ? asPlanPaymentMode(prev.planPaymentMode) ?? "PER_BOOKING" : "PER_BOOKING";
      if (prev && prev.planPaymentMode === to) return { changed: false, created: false };
      if (!prev && to === "PER_BOOKING") return { changed: false, created: false };
      if (prev) {
        await tx.$executeRaw`
          UPDATE "BookingPaymentPolicy" SET "planPaymentMode" = ${to} WHERE "tenantId" = ${tenantId}`;
      } else {
        await tx.bookingPaymentPolicy.create({
          data: { tenantId, ...DEFAULT_PAYMENT_POLICY, planPaymentMode: to, updatedByUserId: actor.userId },
          select: { tenantId: true },
        });
      }
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: "bookingPaymentPolicy.planPaymentMode",
        entity: "BookingPaymentPolicy",
        entityId: tenantId,
        payload: { from, to },
      });
      return { changed: true, created: !prev };
    });
    if (r.changed) {
      revalidatePath("/configuracion");
      // El portal lee el modo en cada request (`loadPortalClinicContext`): nada más que revalidar.
    }
    return { ok: true, data: { created: r.created } };
  } catch (err) {
    // Dos «primer guardado» a la vez: el PK de `tenantId` deja pasar uno; el otro (o un `savePaymentPolicy` que creó la
    // fila en el medio) recarga y vuelve a elegir.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { ok: false, error: STALE_POLICY };
    throw err;
  }
}

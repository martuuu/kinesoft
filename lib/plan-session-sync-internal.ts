import "server-only";
import type { Prisma } from "@prisma/client";

/**
 * I3 · write-through de la fecha planificada de la sesión del plan: con el turno activo movido (o reactivado),
 * `Session.scheduledFor` = el horario del turno. Es la ÚNICA regla: la usan `syncPlanSessionAfterBookingWriteInTx`
 * (`lib/bookings-core.ts`, staff) y la reprogramación del portal (`lib/portal-booking-reschedule-internal.ts`, PP RSC).
 *
 * Por qué vive en un módulo aparte (INT de PP-W2): RSC importaba `syncPlanSessionAfterBookingWriteInTx` de
 * `bookings-core`, y eso metía en el grafo del portal a `bookings-core` → `sessions-internal` → `bookings-constants`,
 * que nombran el modelo de notas (las evoluciones del EV2): `portal-documents-guard` [FC-1e] quedaba rojo. Reprogramar
 * no cambia el estado del turno (CONFIRMED → CONFIRMED), así que de `syncPlanSessionAfterBookingWriteInTx` solo corre
 * esta rama: completar / reabrir la sesión (lo que toca HC) nunca se alcanza desde el portal. Este módulo no importa
 * nada del dominio clínico a propósito.
 *
 * `where { id, program: { tenantId } }`: la sesión no tiene `tenantId` propio; se filtra por el del plan (en prod la
 * conexión es BYPASSRLS y el WHERE es la única barrera).
 */
export async function writeThroughPlanSessionInTx(
  tx: Prisma.TransactionClient,
  o: { tenantId: string; sessionId: string; at: Date }
): Promise<void> {
  await tx.session.updateMany({
    where: { id: o.sessionId, program: { tenantId: o.tenantId } },
    data: { scheduledFor: o.at },
  });
}

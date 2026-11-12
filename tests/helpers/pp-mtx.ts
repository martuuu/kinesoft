/**
 * [PP-MTX] Helpers de la matriz C-PP5 (`tests/integration/portal-authz-matrix.test.ts`, bloque «[PP-MTX]»).
 *
 * Por qué una foto ancha y no la fila «esperada»: C-PP5 dice «⛔ = rechaza **y** las filas quedan intactas». Un bug de
 * autorización escribe donde no debe (otro turno, otro cobro, el domicilio de otra cuenta, un pedido de vínculo), no
 * en la fila que el test mira. La foto cubre todo lo que el portal puede escribir, acotada a los consultorios y las
 * cuentas del test: la base es compartida con otras sesiones (E2E, otros archivos), así que nada global.
 *
 * Se lee con el cliente OWNER (BYPASSRLS): la foto tiene que ver todo, también lo que RLS le escondería al rol de la
 * app. Las columnas van enteras (con `updatedAt`) donde la fila es chica; en las tablas con payload grande, solo lo que
 * delata una escritura (id + updatedAt / revokedAt).
 */
import type { PrismaClient } from "@prisma/client";

export type PpMtxScope = { tenantIds: string[]; userIds: string[] };

/** Serializa lo que viaja: datos y props (las funciones y símbolos no viajan; los ciclos se cortan). */
export function ppMtxSerialize(v: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(v, (_k, x) => {
    if (typeof x === "function" || typeof x === "symbol") return undefined;
    if (typeof x === "bigint") return x.toString();
    if (x && typeof x === "object") {
      if (seen.has(x)) return undefined;
      seen.add(x);
    }
    return x;
  });
}

/** Todo lo que el portal (paciente, invitado o reclamo) podría escribir en los consultorios y las cuentas del test. */
export async function ppMtxState(db: PrismaClient, s: PpMtxScope): Promise<string> {
  const tenantId = { in: s.tenantIds };
  const userId = { in: s.userIds };
  const byId = { id: "asc" } as const;
  const [
    bookings,
    sessions,
    programs,
    charges,
    allocations,
    audits,
    patients,
    tenantLinks,
    changeRequests,
    linkRequests,
    notifications,
    notes,
    documents,
    shares,
    profiles,
    addresses,
    pushes,
    prefs,
    threads,
  ] = await Promise.all([
    db.booking.findMany({ where: { tenantId }, orderBy: byId }),
    db.session.findMany({ where: { program: { tenantId } }, orderBy: byId }),
    db.treatmentProgram.findMany({ where: { tenantId }, orderBy: byId }),
    db.onlineCharge.findMany({ where: { tenantId }, orderBy: byId }),
    db.onlineChargeAllocation.findMany({ where: { tenantId }, orderBy: byId }),
    db.auditEvent.findMany({ where: { tenantId }, select: { id: true, action: true, entityId: true }, orderBy: byId }),
    db.patient.findMany({ where: { tenantId }, orderBy: byId }),
    db.patientTenantLink.findMany({ where: { tenantId }, orderBy: byId }),
    db.patientChangeRequest.findMany({ where: { tenantId }, orderBy: byId }),
    db.portalLinkRequest.findMany({ where: { tenantId }, orderBy: byId }),
    db.notification.findMany({ where: { tenantId }, select: { id: true, readAt: true }, orderBy: byId }),
    db.clinicalNote.findMany({ where: { tenantId }, select: { id: true, updatedAt: true }, orderBy: byId }),
    db.patientDocument.findMany({ where: { tenantId }, select: { id: true, revokedAt: true }, orderBy: byId }),
    db.patientExerciseShare.findMany({ where: { tenantId }, orderBy: byId }),
    db.patientUserProfile.findMany({ where: { userId }, orderBy: { userId: "asc" } }),
    db.patientUserAddress.findMany({ where: { userId }, orderBy: byId }),
    db.pushSubscription.findMany({ where: { userId }, orderBy: byId }),
    db.userPreferences.findMany({ where: { userId }, orderBy: { userId: "asc" } }),
    db.supportThread.findMany({ where: { createdById: userId }, select: { id: true, status: true }, orderBy: byId }),
  ]);
  return ppMtxSerialize({
    bookings,
    sessions,
    programs,
    charges,
    allocations,
    audits,
    patients,
    tenantLinks,
    changeRequests,
    linkRequests,
    notifications,
    notes,
    documents,
    shares,
    profiles,
    addresses,
    pushes,
    prefs,
    threads,
  });
}

/** Todas las claves de un valor (recursivo), para las allow-lists. */
export function ppMtxKeys(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => ppMtxKeys(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      ppMtxKeys(x, out);
    }
  }
  return out;
}

/**
 * Los `PortalAccountDTO` (estado de cuenta) que aparezcan en cualquier parte de una respuesta: un objeto con `plans` y
 * `looseBookings` (la forma del DTO; la pestaña Pagos lo lleva en `payments.account`). Así la allow-list se aplica a
 * cada respuesta que lo traiga, no solo a `getPortalAccount`.
 */
export function ppMtxAccountDtos(v: unknown, out: unknown[] = [], seen = new WeakSet<object>()): unknown[] {
  if (!v || typeof v !== "object") return out;
  if (seen.has(v)) return out;
  seen.add(v);
  if (Array.isArray(v)) {
    for (const x of v) ppMtxAccountDtos(x, out, seen);
    return out;
  }
  const o = v as Record<string, unknown>;
  if ("plans" in o && "looseBookings" in o) out.push(o);
  for (const x of Object.values(o)) ppMtxAccountDtos(x, out, seen);
  return out;
}

/**
 * BC4 W2 · ARC-BK (`wip-20/bc-design-arc.md` C-ARC1, C-ARC2, C-ARC4 (d), C-ARC7, C-ARC10; D-ARC-1/2) · el área «booking»
 * de Archivados y el cuerpo de archivar un turno.
 *
 * «Eliminar turno» pasó a «Archivar turno» (nada se borra en duro, C-ARC6). `archiveBookingInTx` es el cuerpo de
 * `archiveBooking` (lib/bookings.ts, `"use server"`): la MISMA lectura y las MISMAS guardas que el `deleteBooking` de
 * antes (plan, evolución, cobro online, cargo por ausencia, pago, copago u OS), sin `payment.delete` ni `booking.delete`:
 * un UPDATE con CAS por `updatedAt` que, si el turno estaba vivo, lo cancela con `cancelSource='ARCHIVE'` y en el MISMO
 * UPDATE lo archiva (`Booking_archived_check`: archivado ⇒ CANCELLED; el trigger de cierre de M33 estampa
 * `cancelledAt`). Un Payment UNPAID/FAILED huérfano (checkout abandonado) queda colgado del turno: antes se borraba solo
 * para poder borrar el turno (FK RESTRICT); ahora el turno no se borra y el Payment no molesta.
 *
 * Sentencias (C-ARC10, [ARC-BK10]): ≤ las del delete. La lectura es UNA (`FOR UPDATE`, con el Payment por JOIN; el
 * `findFirst` con la relación eran dos), sin `payment.delete`, y el `delete` de Prisma pasa a un `updateMany` (1). El
 * gate de C-ARC2 sale de las capacidades del Actor (0 sentencias): con `agenda.operateAll` (Titular, Admin,
 * Secretaria) ni siquiera se mira el acceso al paciente.
 *
 * Gate (C-ARC2, el mismo que ver y restaurar en Archivados): `agenda.operateAll` todos; si no, los turnos del
 * profesional del actor con acceso full al paciente (`hasFullAccess`, el gate del delete). Que ver/restaurar y archivar
 * sean el mismo gate es lo que deja andar el [Deshacer] del toast: quien archiva siempre puede restaurar. Antes la
 * Secretaria no podía borrar (sin full, PD-13) y un profesional borraba turnos de colegas con full; ahora es al revés.
 *
 * PHI (C-ARC7): el audit lleva solo `{ cancelled }`. La lista (`listInTx`) muestra paciente y servicio, que es lo que
 * la agenda ya le muestra a ESE actor (con «all» = `agenda.viewAll`; con «own» = sus propios turnos).
 *
 * Carreras: ya no hay DELETE que una FK RESTRICT frene. La lectura `FOR UPDATE` espera a una evolución, un cobro o un
 * cargo que se está insertando (su FK toma el turno `FOR KEY SHARE`) y el EXISTS lo ve. Al revés (archivar primero) la
 * inserción queda colgada de un turno archivado: no se pierde nada, solo queda fuera de la agenda hasta restaurarlo
 * (ARC-BK-H1 en bc4-hallazgos).
 */
import "server-only";
import { revalidatePath } from "next/cache";
import { Prisma, type BookingStatus } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { formatDateAR } from "@/lib/format";
import { isActorPractitioner } from "@/lib/practitioner-scope";
import { bookingLinksInTx, hasFullAccess } from "@/lib/bookings-core";
import { closeTrailPatch } from "@/lib/booking-close-logic";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { ONLINE_COLLECT_COPY } from "@/lib/online-payments-copy";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import {
  BASIC_ACCESS_ERROR,
  BOOKING_ARCHIVE_BILLING_ERROR,
  BOOKING_ARCHIVE_CLINICAL_ERROR,
  BOOKING_ARCHIVE_PAYMENT_ERROR,
  BOOKING_HAS_CLINICAL_NOTE_ERROR,
  PLAN_DELETE_ERROR,
  STALE_ERROR,
} from "@/lib/bookings-constants";
import { ARCHIVE_COPY, type ArchiveArea, type ArchiveScope, type ArchivedRow } from "@/lib/archive-types";
import { archiveScopeFor } from "@/lib/archive-logic";
import type { Actor } from "@/lib/session";

/**
 * `lib/archive-internal.ts` se carga con `import()` y no estático: el núcleo importa ESTE archivo (su dispatcher
 * `AREAS`), y `lib/bookings.ts` también (para `archiveBookingInTx`). Con un import estático de vuelta, cuando este
 * módulo es el primero en cargarse (archivar desde la agenda) el núcleo se evaluaría a mitad de camino y `AREAS`
 * leería `bookingArea` antes de que exista (TDZ). Con `import()` no hay ciclo de carga; el módulo queda en caché.
 */
const core = () => import("@/lib/archive-internal");

type Tx = Prisma.TransactionClient;

/**
 * C-ARC2 por fila (0 sentencias con «all»; con «own», `hasFullAccess` como el delete). `scope` viene de
 * `archiveScopeFor("booking", …)`: null = el rol no opera turnos de nadie (Facturación).
 */
async function bookingArchivableInTx(
  tx: Tx,
  actor: Actor,
  scope: ArchiveScope | null,
  row: { practitionerId: string; patientId: string | null }
): Promise<boolean> {
  if (scope === "all") return true;
  if (scope !== "own" || !isActorPractitioner(actor, row.practitionerId)) return false;
  return hasFullAccess(actor, row.patientId, tx);
}

/**
 * El gate de C-ARC2 para archivar, leído FUERA de la tx (0 sentencias: las capacidades salen de `actor.membership`):
 * el alcance y si el actor ve HC (`clinical.read`, para no contarle a la Secretaria que el turno tiene evolución).
 */
export async function bookingArchiveGateFor(actor: Actor): Promise<{ scope: ArchiveScope | null; clinical: boolean }> {
  const access = await (await core()).archiveAccessFor(actor);
  return { scope: archiveScopeFor("booking", access), clinical: access.caps.has("clinical.read") };
}

/** Lo que `archiveBooking` hace después del commit (revalidar y el ref de realtime/push). */
export type ArchiveBookingOutcome =
  | { kind: "ok"; patientId: string | null; ref: BookingChangeRef; archivedAt: Date }
  | { kind: "error"; error: string };

/**
 * C-ARC10: el cuerpo de archivar (sin `payment.delete`). El caller abre la tx (`runWithRls`) y hace lo post-commit.
 * `scope` = `archiveScopeFor("booking", await archiveAccessFor(actor))`, leído fuera de la tx (0 sentencias).
 */
export async function archiveBookingInTx(
  tx: Tx,
  actor: Actor,
  input: { id: string; expectedUpdatedAt?: string; scope: ArchiveScope | null; clinical: boolean }
): Promise<ArchiveBookingOutcome> {
  const { id, expectedUpdatedAt } = input;
  // La fila `FOR UPDATE` (una sola sentencia, con el Payment por LEFT JOIN: el `findFirst` del delete eran dos). El lock
  // es lo que reemplaza a la FK RESTRICT del DELETE en la carrera de EV2-Z a3 / T5 / BC3: una evolución, un cobro online
  // o un cargo que se está insertando tiene el turno `FOR KEY SHARE` (su FK), así que esta lectura espera su commit y el
  // EXISTS de abajo (otra sentencia, foto nueva en READ COMMITTED) lo ve → rechazo legible. Al revés (archivar primero),
  // la inserción espera este commit y queda colgada de un turno archivado: no se pierde nada (bc4-hallazgos ARC-BK-H1).
  // En una tx de solo lectura (soporte, modo lectura) el `FOR UPDATE` da 25006 → `ReadOnlyModeError` (runWithRls).
  const [row] = await tx.$queryRaw<
    {
      id: string;
      patientId: string | null;
      updatedAt: Date;
      paymentStatus: string;
      insurerPaidAt: Date | null;
      payStatus: string | null;
      practitionerId: string;
      scheduledFor: Date;
      programId: string | null;
      roomId: string | null;
      status: BookingStatus;
      archivedAt: Date | null;
    }[]
  >`
    SELECT b.id, b."patientId", b."updatedAt", b."paymentStatus"::text AS "paymentStatus", b."insurerPaidAt",
           pay.status::text AS "payStatus", b."practitionerId", b."scheduledFor", b."programId", b."roomId",
           b.status::text AS "status", b."archivedAt"
      FROM "Booking" b
      LEFT JOIN "Payment" pay ON pay."bookingId" = b.id
     WHERE b.id = ${id} AND b."tenantId" = ${actor.tenantId}
       FOR UPDATE OF b`;
  if (!row) return { kind: "error", error: "Turno no encontrado." };
  if (expectedUpdatedAt && +row.updatedAt !== +new Date(expectedUpdatedAt)) return { kind: "error", error: STALE_ERROR };
  if (!(await bookingArchivableInTx(tx, actor, input.scope, row))) return { kind: "error", error: BASIC_ACCESS_ERROR };
  // Después del gate (quien no opera el turno no se entera de nada más).
  if (row.archivedAt) return { kind: "error", error: ARCHIVE_COPY.alreadyArchived };
  // S12 (C4, I7): un turno de plan es historia de la sesión: se cancela y la sesión queda «sin turno».
  if (row.programId) return { kind: "error", error: PLAN_DELETE_ERROR };
  // Las guardas del delete (EV2-D23, T5 C-TP10, CF5 BK M26, PP M28, BC3 C-AUS9), en UNA sentencia (`bookingLinksInTx`). Ya
  // no las exige una FK (no hay DELETE): las exige D-ARC-2 («plata y HC nunca se esconden»). Solo con paciente: un
  // guest no puede tener evolución, cobro online ni cargo.
  if (row.patientId) {
    const links = await bookingLinksInTx(tx, actor.tenantId, id);
    if (links.note) return { kind: "error", error: input.clinical ? BOOKING_HAS_CLINICAL_NOTE_ERROR : BOOKING_ARCHIVE_CLINICAL_ERROR };
    if (links.charge) return { kind: "error", error: ONLINE_COLLECT_COPY.deleteWithOnlineCharge };
    if (links.fee) return { kind: "error", error: BOOKING_FEE_COPY.hasFeeDelete };
  }
  const pay = row.payStatus;
  if (pay === "AUTHORIZED" || pay === "PAID" || pay === "REFUNDED") {
    return { kind: "error", error: BOOKING_ARCHIVE_PAYMENT_ERROR };
  }
  // H1: copago cobrado a mano (sin Payment) u OS confirmada.
  if (
    row.paymentStatus === "PAID" ||
    row.paymentStatus === "AUTHORIZED" ||
    row.paymentStatus === "REFUNDED" ||
    row.insurerPaidAt != null
  ) {
    return { kind: "error", error: BOOKING_ARCHIVE_BILLING_ERROR };
  }
  const { archiveStamp, auditArchiveInTx } = await core();
  const live = row.status !== "CANCELLED";
  const stamp = archiveStamp({ userId: actor.userId });
  const to: BookingStatus = "CANCELLED";
  // MISMO UPDATE (C-ARC10): vivo → CANCELLED + ARCHIVE + quién canceló, y siempre el rastro de archivado. Uno ya
  // cancelado conserva su fuente y quién lo canceló (el trigger de cierre no toca un CANCELLED → CANCELLED). Nunca
  // genera cargo (C-AUS3): ARCHIVE es fuente del sistema y este camino no pasa por el paso del cargo.
  // CAS por `updatedAt` (otra edición en el medio → stale) y `archivedAt IS NULL` (dos archivar a la vez → uno solo).
  const res = await tx.booking.updateMany({
    where: { id, tenantId: actor.tenantId, updatedAt: row.updatedAt, archivedAt: null },
    data: {
      ...(live
        ? { status: to, ...closeTrailPatch({ from: row.status, to, path: "archive", byUserId: actor.userId ?? null }) }
        : {}),
      ...stamp,
    },
  });
  if (res.count !== 1) return { kind: "error", error: STALE_ERROR };
  // C-ARC7: en la tx de la escritura; solo `cancelled` (booleano). Reemplaza al `booking.delete` de PL-A.
  await auditArchiveInTx(tx, {
    tenantId: actor.tenantId,
    actorId: actor.userId ?? null,
    kind: "booking",
    id,
    action: "archive",
    payload: { cancelled: live },
  });
  const ref: BookingChangeRef = {
    bookingId: row.id,
    practitionerId: row.practitionerId,
    scheduledFor: row.scheduledFor,
    kind: "booking",
    roomId: row.roomId,
    ...(row.status === "PENDING" || row.status === "CONFIRMED" ? { notify: "cancelled" as const } : {}),
  };
  return { kind: "ok", patientId: row.patientId, ref, archivedAt: stamp.archivedAt };
}

// ─── Área de Archivados (C-ARC1) ────────────────────────────────────────────────────────────────────────────────────

/** Alcance «own» = los turnos del profesional del actor (el núcleo nunca da «own» sin agenda). */
function scopeSql(ctx: { scope: ArchiveScope; practitionerId: string | null }): Prisma.Sql {
  return ctx.scope === "all" ? Prisma.empty : Prisma.sql`AND b."practitionerId" = ${ctx.practitionerId}`;
}

type ListRow = {
  id: string;
  archivedAt: Date;
  scheduledFor: Date;
  patientFirst: string | null;
  patientLast: string | null;
  guestName: string | null;
  serviceName: string | null;
  byName: string | null;
};

export const bookingArea: ArchiveArea<"booking"> = {
  kind: "booking",

  countSql: (ctx) =>
    Prisma.sql`SELECT count(*) FROM "Booking" b
                WHERE b."tenantId" = ${ctx.tenantId} AND b."archivedAt" IS NOT NULL ${scopeSql(ctx)}`,

  // UNA sentencia (C-ARC1). Sin índice nuevo (D-ARC-21): `Booking_tenantId_scheduledFor_idx` + el filtro; ARC-PERF lo mide.
  async listInTx(tx, ctx, page) {
    const { archivePageSql } = await core();
    const rows = await tx.$queryRaw<ListRow[]>`
      SELECT b.id, b."archivedAt", b."scheduledFor", p."firstName" AS "patientFirst", p."lastName" AS "patientLast",
             b."guestName", s.name AS "serviceName", u."fullName" AS "byName"
        FROM "Booking" b
        LEFT JOIN "Patient" p ON p.id = b."patientId" AND p."tenantId" = b."tenantId"
        LEFT JOIN "Service" s ON s.id = b."serviceId" AND s."tenantId" = b."tenantId"
        LEFT JOIN "UserProfile" u ON u.id = b."archivedByUserId"
       WHERE b."tenantId" = ${ctx.tenantId} AND b."archivedAt" IS NOT NULL ${scopeSql(ctx)}
       ${archivePageSql({ alias: "b" }, page)}`;
    return rows.map((r): ArchivedRow => {
      const who = r.patientFirst != null ? `${r.patientFirst} ${r.patientLast ?? ""}`.trim() : r.guestName?.trim() || null;
      const subtitle = [who, r.serviceName].filter((x): x is string => !!x).join(" · ") || null;
      return {
        kind: "booking",
        id: r.id,
        title: `Turno del ${formatDateAR(r.scheduledFor, "compact")}`,
        subtitle,
        archivedAt: r.archivedAt.toISOString(),
        archivedByName: r.byName,
        // D-ARC-1: restaurar deja el turno CANCELLED; nada lo bloquea (reactivarlo después pasa por sus chequeos).
        canRestore: true,
        blockedReason: null,
      };
    });
  },

  /**
   * C-ARC10: CAS sobre `archivedAt` (`= expectedArchivedAt`, o `IS NOT NULL`), limpia `archivedAt` y `archivedByUserId`
   * en el MISMO UPDATE y el turno queda CANCELLED (con su fuente: ARCHIVE si se canceló al archivar). Re-chequea el gate
   * por fila (el núcleo solo miró el tipo). Sin `notify`: restaurar no le avisa a nadie; el ref solo refresca la agenda.
   */
  async restore(actor, ref) {
    const { archiveAccessFor, auditArchiveInTx, restoreStamp } = await core();
    const scope = archiveScopeFor("booking", await archiveAccessFor(actor));
    const out = await runWithRls(actor.tenantId, async (tx) => {
      const row = await tx.booking.findFirst({
        where: { id: ref.id, tenantId: actor.tenantId, archivedAt: { not: null } },
        select: { id: true, patientId: true, practitionerId: true, scheduledFor: true, roomId: true, archivedAt: true },
      });
      if (!row) return { kind: "error" as const, error: ARCHIVE_COPY.notFound };
      if (!(await bookingArchivableInTx(tx, actor, scope, row))) return { kind: "error" as const, error: ARCHIVE_COPY.forbidden };
      if (ref.expectedArchivedAt && +row.archivedAt! !== +new Date(ref.expectedArchivedAt)) {
        return { kind: "error" as const, error: ARCHIVE_COPY.stale };
      }
      const res = await tx.booking.updateMany({
        where: { id: row.id, tenantId: actor.tenantId, archivedAt: row.archivedAt },
        data: restoreStamp(),
      });
      if (res.count !== 1) return { kind: "error" as const, error: ARCHIVE_COPY.stale };
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId ?? null,
        kind: "booking",
        id: row.id,
        action: "restore",
      });
      const changed: BookingChangeRef = {
        bookingId: row.id,
        practitionerId: row.practitionerId,
        scheduledFor: row.scheduledFor,
        kind: "booking",
        roomId: row.roomId,
      };
      return { kind: "ok" as const, patientId: row.patientId, ref: changed };
    });
    if (out.kind === "error") return { ok: false, error: out.error };
    revalidatePath("/agenda");
    if (out.patientId) revalidatePath(`/pacientes/${out.patientId}`);
    await afterBookingsCommitted(actor.tenantId, [out.ref], {
      by: { userId: actor.userId ?? null, practitionerId: actor.practitionerId ?? null },
    });
    // ZB-2: el aviso dice que vuelve CANCELLED (el panel lo pinta como descripción del toast).
    return { ok: true, data: { notice: ARCHIVE_COPY.bookingRestoredCancelled } };
  },
};

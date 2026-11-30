import "server-only";

/**
 * [HF-HIDE] Cuerpo de `hideCancelledBookingFromAgenda` (`lib/agenda-hide-actions.ts`, el `"use server"`). Va aparte y se
 * carga con `import()` desde la action para que importar la action NO arrastre `lib/session` / `lib/bookings-core` (React
 * `cache`, Prisma): el chunk de la X (`hide-cancelled-run.tsx`) entra al grafo del server de /agenda con SSR (así la
 * action queda en el manifiesto, lección CF-RT) y los render tests de la agenda resuelven todos los `next/dynamic`.
 * La regla y el porqué de cada paso están en la cabecera de la action.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { auditInTx } from "@/lib/audit";
import { bookingGateInTx, lazyCapsInTx } from "@/lib/bookings-core";
import { afterBookingsCommitted } from "@/lib/booking-events-internal";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { BASIC_ACCESS_ERROR, STALE_ERROR } from "@/lib/bookings-constants";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import { isHiddenFromAgenda } from "@/lib/agenda-hidden";
import type { ActionResult } from "@/lib/validation";

const HideInput = z
  .object({
    bookingId: z.string().trim().min(1).max(64),
    expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/** Copy de los rechazos (los lee la X de la agenda tal cual, por `useSaveAction`). */
const NOT_FOUND = "No encontramos ese turno.";
const NOT_CANCELLED = "Solo se puede ocultar de la agenda un turno cancelado.";

export type HideCancelledResult = ActionResult<{ updatedAt: string; alreadyHidden: boolean }>;

export async function hideCancelledBookingImpl(raw: unknown): Promise<HideCancelledResult> {
  return withReadOnlyResult(() => hideImpl(raw));
}

async function hideImpl(raw: unknown): Promise<ActionResult<{ updatedAt: string; alreadyHidden: boolean }>> {
  const actor = await getActor();
  const parsed = HideInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Datos inválidos" };
  const { bookingId, expectedUpdatedAt } = parsed.data;
  const tenantId = actor.tenantId;

  const outcome = await runWithRls(tenantId, async (tx) => {
    const before = await tx.booking.findFirst({
      where: { id: bookingId, tenantId },
      select: {
        id: true,
        patientId: true,
        practitionerId: true,
        scheduledFor: true,
        roomId: true,
        status: true,
        updatedAt: true,
        archivedAt: true,
        cancelledAt: true,
        agendaHiddenAt: true,
      },
    });
    if (!before) return { kind: "error" as const, error: NOT_FOUND };
    // El gate ANTES de decir nada del estado: quien no opera el turno no se entera de si estaba cancelado u oculto.
    const gate = await bookingGateInTx(tx, actor, before.patientId, lazyCapsInTx(tx, actor), false);
    if (!gate.canOperate) return { kind: "error" as const, error: BASIC_ACCESS_ERROR };
    // Un archivado ya no está en la agenda (`bookingVisibleWhere`); escribirle algo lo tocaría en Archivados.
    if (before.archivedAt) return { kind: "error" as const, error: ARCHIVE_COPY.bookingArchived };
    if (before.status !== "CANCELLED") return { kind: "error" as const, error: NOT_CANCELLED };
    if (isHiddenFromAgenda(before)) {
      return { kind: "ok" as const, updatedAt: before.updatedAt, alreadyHidden: true, ref: null };
    }
    if (expectedUpdatedAt && +before.updatedAt !== +new Date(expectedUpdatedAt)) {
      return { kind: "error" as const, error: STALE_ERROR };
    }
    // CAS sobre la versión leída y el estado: una reactivación (o un archivado) que entra en el medio deja 0 filas →
    // «cambió en otra sesión», nunca un turno vivo escondido.
    const rows = await tx.$queryRaw<{ updatedAt: Date }[]>`
      UPDATE "Booking"
         SET "agendaHiddenAt" = date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC'),
             "agendaHiddenByUserId" = ${actor.userId},
             "updatedAt" = date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${bookingId} AND "tenantId" = ${tenantId} AND "status" = 'CANCELLED' AND "archivedAt" IS NULL
         AND "updatedAt" = ${before.updatedAt}
       RETURNING "updatedAt"`;
    if (rows.length === 0) return { kind: "error" as const, error: STALE_ERROR };
    await auditInTx(tx, {
      tenantId,
      actorId: actor.userId ?? undefined,
      action: "booking.agenda_hidden",
      entity: "Booking",
      entityId: bookingId,
    });
    return {
      kind: "ok" as const,
      updatedAt: rows[0].updatedAt,
      alreadyHidden: false,
      ref: {
        bookingId,
        practitionerId: before.practitionerId,
        scheduledFor: before.scheduledFor,
        roomId: before.roomId,
      },
    };
  });

  if (outcome.kind === "error") return { ok: false, error: outcome.error };
  if (outcome.ref) {
    revalidatePath("/agenda");
    // Las otras agendas abiertas re-piden la semana (realtime) y el turno sale de la suya también. Sin `by` ni `notify`:
    // no es un cambio que se le avise a nadie (ni push al profesional, ni WhatsApp/mail al paciente).
    await afterBookingsCommitted(tenantId, [outcome.ref]);
  }
  return { ok: true, data: { updatedAt: outcome.updatedAt.toISOString(), alreadyHidden: outcome.alreadyHidden } };
}

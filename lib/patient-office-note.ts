"use server";

/**
 * CF6d · QF-PAT (C-QF-NOTE1/3/4, ADR-055): la única action que escribe la «Nota del consultorio» desde el perfil
 * (`Patient.officeNote`). La otra escritura es el commit del import (C-QF-IMP5), que solo la llena si está vacía.
 *
 * Decisiones de Martin (18-nov) que esto custodia:
 *  - Nota INTERNA y NO clínica: la edita todo el que abre el perfil (`full`, `admin` y `basic`; Secretaria incluida y
 *    SIN `patients.editAdmin`, que es el permiso de los DATOS administrativos, no de esta nota). Soporte la ve y no la
 *    edita: se corta ANTES de todo con su copy («Soporte solo puede ver la nota.»), no con el genérico del modo lectura.
 *  - Cada edición estampa el último editor («Editada por <nombre> · dd/mm»); borrar CONSERVA el sello («Borrada por…»).
 *  - El audit nunca lleva el texto: `{ length, cleared, source: "profile" }` (C-QF-NOTE4). Los logs tampoco (ni el
 *    `message` de un error de Prisma: el DETAIL de un 23514 trae la fila).
 *
 * Molde: `setPatientAddress` (lib/patients.ts), con dos diferencias a propósito:
 *  - El CAS es sobre `officeNoteUpdatedAt` (C-QF-NOTE3), no sobre `Patient.updatedAt`: los datos del paciente (teléfono,
 *    domicilio, una cobertura del import) mueven `updatedAt` y no tienen por qué invalidar una nota abierta; y al revés,
 *    dos personas que editan la nota a la vez se tienen que enterar aunque nadie haya tocado los datos.
 *  - Guardar SÍ mueve `Patient.updatedAt` (Prisma lo estampa en el UPDATE): es una edición de la ficha, y así el deshacer
 *    de un import ve «modificada» una ficha cuya nota alguien editó después y la conserva (C-QF-IMP6).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError } from "@/lib/session";
import { patientAccessFor } from "@/lib/visibility";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import type { ActionResult } from "@/lib/validation";
import type { PatientOfficeNoteView, SetPatientOfficeNoteInputRaw } from "@/lib/patients-types";
import { OFFICE_NOTE_COPY, OFFICE_NOTE_RAW_MAX, normalizeOfficeNote } from "@/lib/patient-office-note-logic";
import {
  OFFICE_NOTE_ACTION_COPY,
  OFFICE_NOTE_SELECT,
  officeNoteLength,
  officeNoteViewInTx,
} from "@/lib/patient-office-note-internal";

/** 30 por minuto por persona y consultorio (C-QF-NOTE3): editar una nota es manual; más es un script. */
const NOTE_RATE_LIMIT = { limit: 30, windowMs: 60_000 } as const;

const SetPatientOfficeNoteInput = z
  .object({
    patientId: z.string().min(1).max(64),
    // Texto CRUDO (C-QF-IMP3: ≤ 4000 antes de normalizar). El tope real (2000 code points) lo pone `normalizeOfficeNote`.
    note: z.string().max(OFFICE_NOTE_RAW_MAX).nullable(),
    // ISO exacto de `officeNoteUpdatedAt` (`PatientOfficeNoteView.stamp`); `null` = la ficha no tenía sello.
    expectedStamp: z.string().datetime().nullable(),
  })
  .strict();

type SetOfficeNoteResult = ActionResult<{ officeNoteView: PatientOfficeNoteView | null }>;

export async function setPatientOfficeNote(raw: SetPatientOfficeNoteInputRaw): Promise<SetOfficeNoteResult> {
  return withReadOnlyResult(() => setPatientOfficeNoteImpl(raw));
}

async function setPatientOfficeNoteImpl(raw: SetPatientOfficeNoteInputRaw): Promise<SetOfficeNoteResult> {
  const actor = await getActor();
  // C-QF-NOTE3, en este orden: soporte primero con su copy (su sesión entra con nivel `admin` y vería el botón).
  if (actor.support) return { ok: false, error: OFFICE_NOTE_COPY.supportReadOnly };
  const ro = writableError(actor);
  if (ro) return { ok: false, error: ro };
  // Sin `userId` no hay sello posible (`Patient_officeNote_stamp_check`: fecha y autor juntos).
  if (!actor.userId) return { ok: false, error: OFFICE_NOTE_ACTION_COPY.forbidden };
  const rl = await rateLimit(`pnote:${actor.tenantId}:${actor.userId}`, NOTE_RATE_LIMIT);
  if (!rl.ok) return { ok: false, error: rateLimitedMessage(rl.retryAfterMs) };

  const parsed = SetPatientOfficeNoteInput.safeParse(raw);
  if (!parsed.success) {
    // Un texto pegado de más de 4000 unidades es «muy larga», no «Datos inválidos»: el usuario tiene que saber qué hacer.
    const noteTooBig = parsed.error.issues.some((i) => i.path[0] === "note" && i.code === "too_big");
    return { ok: false, error: noteTooBig ? OFFICE_NOTE_COPY.tooLong : OFFICE_NOTE_ACTION_COPY.invalid };
  }
  const normalized = normalizeOfficeNote(parsed.data.note);
  if (!normalized.ok) return { ok: false, error: normalized.error };
  const note = normalized.note;
  const { patientId } = parsed.data;
  const expected = parsed.data.expectedStamp === null ? null : new Date(parsed.data.expectedStamp);
  const userId = actor.userId;

  type Outcome =
    | { kind: "error"; error: string }
    | { kind: "unchanged" | "ok"; view: PatientOfficeNoteView | null };
  let out: Outcome;
  try {
    out = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
      const before = await tx.patient.findFirst({
        where: { id: patientId, tenantId: actor.tenantId },
        select: OFFICE_NOTE_SELECT,
      });
      if (!before) return { kind: "error", error: OFFICE_NOTE_ACTION_COPY.notFound };
      // Full, admin y basic editan (decisión de Martin); sin `patients.editAdmin`. Solo «none» queda afuera.
      if ((await patientAccessFor(actor, patientId, tx)) === "none") {
        return { kind: "error", error: OFFICE_NOTE_ACTION_COPY.forbidden };
      }
      // Mismo texto = ok sin escribir: no mueve el sello (el «Editada por» sigue siendo de quien la escribió) ni
      // `updatedAt`, y un doble clic o un «Guardar» sin cambios no cuenta como edición.
      if (before.officeNote === note) {
        return { kind: "unchanged", view: await officeNoteViewInTx(tx, actor.tenantId, before) };
      }
      // El sello nuevo SIEMPRE es posterior al leído: dos ediciones en el mismo milisegundo (o un reloj de otra
      // instancia atrasado) darían el mismo `stamp` y el CAS de la siguiente pasaría contra una versión que no vio.
      const now = new Date();
      const stampAt =
        before.officeNoteUpdatedAt && +now <= +before.officeNoteUpdatedAt
          ? new Date(+before.officeNoteUpdatedAt + 1)
          : now;
      const res = await tx.patient.updateMany({
        where: { id: patientId, tenantId: actor.tenantId, officeNoteUpdatedAt: expected },
        data: { officeNote: note, officeNoteUpdatedAt: stampAt, officeNoteUpdatedByUserId: userId },
      });
      if (res.count === 0) return { kind: "error", error: OFFICE_NOTE_COPY.stale };
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: userId,
        action: "patient.officeNote.update",
        entity: "Patient",
        entityId: patientId,
        payload: { length: officeNoteLength(note), cleared: note === null, source: "profile" },
      });
      const view = await officeNoteViewInTx(tx, actor.tenantId, {
        officeNote: note,
        officeNoteUpdatedAt: stampAt,
        officeNoteUpdatedByUserId: userId,
      });
      return { kind: "ok", view };
    });
  } catch (e) {
    const failure = readOnlyFailure(e);
    if (failure) return failure;
    // Solo el nombre y el código: el `message` de Prisma puede traer la fila (con la nota) en el DETAIL de un 23514.
    logger.error("patient.officeNote.failed", {
      err: e instanceof Error ? e.name : "unknown",
      code: (e as { code?: unknown } | null)?.code ?? null,
    });
    return { ok: false, error: OFFICE_NOTE_ACTION_COPY.failed };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  if (out.kind === "ok") revalidatePath(`/pacientes/${patientId}`);
  return { ok: true, data: { officeNoteView: out.view } };
}

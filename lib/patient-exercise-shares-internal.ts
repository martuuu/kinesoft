import "server-only";
/**
 * PP-XS (W3, plan §33 §5.5; D-PP-19, D-PP-20): piezas server-only de los EJERCICIOS COMPARTIDOS con el paciente fuera
 * del plan (`PatientExerciseShare`, M27). Las actions viven en `lib/patient-exercise-shares.ts` ("use server" solo
 * exporta funciones async: AUDIT §5.12) y el loader del portal en `lib/portal-exercises-internal.ts`.
 *
 * Por qué cada pieza (handoff de MIG, literal en `lib/exercise-share-types.ts`):
 *   - `SHARE_ROW_SELECT`: `select` explícito con la forma de `ExerciseShareRowLike`; nunca `include` (no viajan
 *     `videoUrl` crudo ni columnas que el DTO no expone).
 *   - `revokeExerciseShareInTx`: SQL crudo. El trigger rechaza CUALQUIER UPDATE de uno revocado y el CHECK exige
 *     `revokedAt >= sharedAt`. Prisma pone `sharedAt` con el reloj de la app; si la revocación usara `now()` pelado de la
 *     base, con relojes corridos podía quedar antes → 23514. Por eso `GREATEST(<now de la base>, "sharedAt")`. El
 *     «now de la base» va como `now() AT TIME ZONE 'UTC'` truncado a ms: las columnas son `timestamp` sin zona escritas
 *     en UTC por Prisma, y comparar `now()` (timestamptz) contra `"sharedAt"` (timestamp) haría depender el resultado
 *     del TimeZone de la sesión (molde de `clinical_note_guard`, M9, y del BUMP de `lib/booking-copago-internal.ts`).
 *   - `exerciseShareFailure`: un RAISE del trigger en una query de modelo no trae código Prisma propio (llega Unknown, o
 *     Known con `meta.code`); el texto se mapea a copy con `exerciseShareDbErrorCopy` y nunca se muestra crudo.
 */
import { Prisma } from "@prisma/client";
import { displayMemberName } from "@/lib/display-name";
import { exerciseShareDbErrorCopy } from "@/lib/exercise-share-types";

/** Lo que leen las actions del staff: `ExerciseShareRowLike` + los ids que deciden permisos (no salen en el DTO). */
export const SHARE_ROW_SELECT = {
  id: true,
  tenantId: true,
  patientId: true,
  exerciseId: true,
  sets: true,
  reps: true,
  durationSeconds: true,
  frequency: true,
  instructions: true,
  sharedByUserId: true,
  sharedAt: true,
  revokedAt: true,
  updatedAt: true,
  exercise: {
    select: {
      name: true,
      archivedAt: true,
      defaultSets: true,
      defaultReps: true,
      durationSeconds: true,
      instructions: true,
    },
  },
} satisfies Prisma.PatientExerciseShareSelect;

export type ShareRow = Prisma.PatientExerciseShareGetPayload<{ select: typeof SHARE_ROW_SELECT }>;

/**
 * «Quitar» = revocar, una sola vez (D-PP-20). Devuelve el `revokedAt` escrito, o `null` si no había uno VIVO con ese
 * id en este consultorio (ya revocado, inexistente o ajeno: el caller distingue con una lectura). `updatedAt` se mueve
 * al mismo instante: es la última escritura de la fila (después queda congelada por el trigger).
 */
export async function revokeExerciseShareInTx(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; id: string; actorUserId: string }
): Promise<Date | null> {
  const rows = await tx.$queryRaw<{ revokedAt: Date }[]>`
    UPDATE "PatientExerciseShare"
       SET "revokedAt" = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), "sharedAt"),
           "revokedByUserId" = ${args.actorUserId},
           "updatedAt" = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), "sharedAt")
     WHERE "id" = ${args.id} AND "tenantId" = ${args.tenantId} AND "revokedAt" IS NULL
    RETURNING "revokedAt"`;
  return rows[0]?.revokedAt ?? null;
}

/**
 * Nombre visible de quien compartió: solo si sigue siendo miembro de ESTE consultorio (C-PP6: no se resuelve el nombre
 * de alguien de otro tenant). Una sentencia por lista. Nunca el email (`no-email-as-name`).
 */
export async function sharedByNamesInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userIds: readonly string[]
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const members = await tx.membership.findMany({
    where: { tenantId, userId: { in: ids } },
    select: { userId: true, user: { select: { fullName: true } } },
  });
  return new Map(members.map((m) => [m.userId, displayMemberName(m.user.fullName)]));
}

/** SQLSTATE de un error de Postgres que atraviesa Prisma (mismo parseo que `lib/clinical-notes.ts`). */
function pgErrorCode(e: unknown): string | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (e.meta as { code?: unknown } | undefined)?.code;
    if (typeof meta === "string") return meta;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    const m = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"/.exec(e.message);
    return m?.[1] ?? m?.[2] ?? null;
  }
  return null;
}

/**
 * Error de la base de esta tabla → copy para el staff, o `null` si no es uno conocido (el caller lo re-tira o da el
 * genérico). El P2002 del único vivo llega como Known con `code`; el P0001 del trigger, con el texto en el mensaje.
 */
export function exerciseShareFailure(e: unknown): string | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) {
    return null;
  }
  const prismaCode = e instanceof Prisma.PrismaClientKnownRequestError ? e.code : null;
  const code = prismaCode === "P2002" ? "P2002" : (pgErrorCode(e) ?? prismaCode);
  return exerciseShareDbErrorCopy({ code, message: e.message });
}

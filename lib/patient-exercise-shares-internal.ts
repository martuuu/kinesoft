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
  weightGrams: true,
  restSeconds: true,
  frequency: true,
  instructions: true,
  sharedByUserId: true,
  sharedAt: true,
  revokedAt: true,
  updatedAt: true,
  publicCode: true,
  publicCodeIssuedAt: true,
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
 * BC4 · §A-2 (anexo de Archivados, opción a; sin migración): «Volver a compartir» un compartido REVOCADO = INSERT de una
 * COPIA viva con la MISMA prescripción. La revocada no se toca: el guard de M27 la congela (P0001 a cualquier UPDATE) y
 * es el rastro de lo que el paciente vio y cuándo dejó de verlo. La copia nace sin link público (`publicCode` null: el
 * link viejo murió con la revocación, C-EJ6) y con autor = quien la vuelve a compartir (`sharedByUserId`, D-HCR-6).
 * Se copia lo GUARDADO, sin recaer en los defaults del ejercicio (C-EJ5: la indicación ya dada no cambia).
 */
export function reshareCopyData(
  row: Pick<
    ShareRow,
    | "tenantId"
    | "patientId"
    | "exerciseId"
    | "sets"
    | "reps"
    | "durationSeconds"
    | "weightGrams"
    | "restSeconds"
    | "frequency"
    | "instructions"
  >,
  actorUserId: string
): Prisma.PatientExerciseShareUncheckedCreateInput {
  return {
    tenantId: row.tenantId,
    patientId: row.patientId,
    exerciseId: row.exerciseId,
    sets: row.sets,
    reps: row.reps,
    durationSeconds: row.durationSeconds,
    weightGrams: row.weightGrams,
    restSeconds: row.restSeconds,
    frequency: row.frequency,
    instructions: row.instructions,
    sharedByUserId: actorUserId,
  };
}

/**
 * «Quitar» = revocar, una sola vez (D-PP-20). Devuelve el `revokedAt` escrito, o `null` si no había uno VIVO con ese
 * id en este consultorio (ya revocado, inexistente o ajeno: el caller distingue con una lectura). `updatedAt` se mueve
 * al mismo instante: es la última escritura de la fila (después queda congelada por el trigger).
 *
 * F1 (C-EJ6, EJ-MIG-H1): el link público muere en ESTE mismo UPDATE. Después el guard de M27 congela la fila revocada
 * (P0001 a cualquier cambio) y la base no exige «revocado ⇒ sin código»: si no se limpiara acá, el código quedaría
 * guardado para siempre y la única barrera sería el resolver público (que igual pide `revokedAt IS NULL`).
 */
export async function revokeExerciseShareInTx(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; id: string; actorUserId: string }
): Promise<Date | null> {
  const rows = await tx.$queryRaw<{ revokedAt: Date }[]>`
    UPDATE "PatientExerciseShare"
       SET "revokedAt" = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), "sharedAt"),
           "revokedByUserId" = ${args.actorUserId},
           "updatedAt" = GREATEST(date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), "sharedAt"),
           "publicCode" = NULL,
           "publicCodeIssuedAt" = NULL
     WHERE "id" = ${args.id} AND "tenantId" = ${args.tenantId} AND "revokedAt" IS NULL
    RETURNING "revokedAt"`;
  return rows[0]?.revokedAt ?? null;
}

// ─── F1 (EJ-XS, C-EJ6) · link público `/e/<code>` ─────────────────────────────────────────────────────────────────

/** Lo que el link escribe y devuelve: el código vivo y cuándo se emitió (`timestamp` sin zona, en UTC como el resto). */
export type ShareCodeRow = { publicCode: string; publicCodeIssuedAt: Date };

/**
 * Emite `code` como link vivo del compartido. SQL crudo y SIN tocar `updatedAt` a propósito: `updatedAt` es el CAS de
 * la prescripción (`updateExerciseSharePrescription`); si copiar o regenerar el link lo moviera (como haría el
 * `@updatedAt` de `updateMany`), el cajón abierto daría «La indicación cambió…» al guardar justo después de tocar
 * «Copiar link». El link no es parte de la indicación.
 *
 * `onlyIfNone`: alta idempotente (`getOrCreate`). Con `"publicCode" IS NULL` en el WHERE, dos altas simultáneas se
 * ordenan por el lock de fila: la segunda re-evalúa el WHERE después del COMMIT de la primera (READ COMMITTED), no
 * escribe y el caller re-lee el código ganador. Sin `onlyIfNone` = «Regenerar»: pisa el anterior, que deja de existir
 * en el acto (el resolver busca por igualdad y el viejo ya no está en ninguna fila).
 *
 * `revokedAt IS NULL` siempre: el guard de M27 rechazaría el UPDATE de uno revocado (P0001); así da 0 filas y el caller
 * responde «ya no está compartido». La emisión usa el reloj de la base, como la revocación (mismo molde UTC).
 * `null` = no escribió (revocado, ajeno, inexistente o —con `onlyIfNone`— ya tenía uno).
 */
export async function setExerciseShareCodeInTx(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; id: string; code: string; onlyIfNone: boolean }
): Promise<ShareCodeRow | null> {
  // ZA-3 (C-EJ6 «nunca se loguea el código»): con BYPASSRLS (owner = prod) el 23505 trae el DETAIL
  // `Key ("publicCode")=(<código>) already exists.` y Prisma (`log: ["error"]`, `lib/db.ts`) lo imprime por consola:
  // sería el link VIVO de OTRO compartido en los logs (medido en [EJ-XS4] con owner). Se pregunta antes y se reintenta
  // sin que falle ninguna sentencia. En prod (BYPASSRLS) el EXISTS ve todos los consultorios; bajo `kinesoft_app` solo el
  // propio, y una colisión con otro consultorio cae al 23505 de abajo, cuyo mensaje bajo ese rol es «N/A». Una carrera
  // entre el EXISTS y el UPDATE (dos emisiones del MISMO código de ~70 bits a la vez) también cae ahí: respaldo.
  const taken = await tx.$queryRaw<{ t: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM "PatientExerciseShare" WHERE "publicCode" = ${args.code}) AS t`;
  if (taken[0]?.t) throw new ShareCodeCollisionError();
  try {
    return await writeShareCode(tx, args);
  } catch (e) {
    // Este UPDATE solo cambia `publicCode`: un 23505 acá es SIEMPRE el único global del código (el único vivo por
    // ficha y ejercicio mira columnas que no se tocan). Se marca por tipo y no por el texto del error (bajo
    // `kinesoft_app` Prisma no siempre trae el nombre del índice) ni se re-tira el original (su DETAIL trae el código).
    if (isUniqueViolation(e)) throw new ShareCodeCollisionError();
    throw e;
  }
}

/** Colisión del código del link: el caller reintenta la tx entera con otro (el statement fallido la abortó). */
export class ShareCodeCollisionError extends Error {
  constructor() {
    super("PatientExerciseShare.publicCode collision");
    this.name = "ShareCodeCollisionError";
  }
}

function isUniqueViolation(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError)) {
    return false;
  }
  const prismaCode = e instanceof Prisma.PrismaClientKnownRequestError ? e.code : null;
  return prismaCode === "P2002" || pgErrorCode(e) === "23505";
}

async function writeShareCode(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; id: string; code: string; onlyIfNone: boolean }
): Promise<ShareCodeRow | null> {
  const rows = args.onlyIfNone
    ? await tx.$queryRaw<ShareCodeRow[]>`
        UPDATE "PatientExerciseShare"
           SET "publicCode" = ${args.code},
               "publicCodeIssuedAt" = date_trunc('milliseconds', now() AT TIME ZONE 'UTC')
         WHERE "id" = ${args.id} AND "tenantId" = ${args.tenantId} AND "revokedAt" IS NULL AND "publicCode" IS NULL
        RETURNING "publicCode", "publicCodeIssuedAt"`
    : await tx.$queryRaw<ShareCodeRow[]>`
        UPDATE "PatientExerciseShare"
           SET "publicCode" = ${args.code},
               "publicCodeIssuedAt" = date_trunc('milliseconds', now() AT TIME ZONE 'UTC')
         WHERE "id" = ${args.id} AND "tenantId" = ${args.tenantId} AND "revokedAt" IS NULL
        RETURNING "publicCode", "publicCodeIssuedAt"`;
  return rows[0] ?? null;
}

/**
 * «Desactivar» el link: código y fecha a NULL juntos (CHECK `PatientExerciseShare_public_code_check`), sin tocar
 * `updatedAt` (ver `setExerciseShareCodeInTx`). `true` = había uno vivo y se apagó; `false` = no había nada que apagar
 * (o el compartido ya no está vivo: el caller lo distingue con su lectura previa).
 */
export async function clearExerciseShareCodeInTx(
  tx: Prisma.TransactionClient,
  args: { tenantId: string; id: string }
): Promise<boolean> {
  const n = await tx.$executeRaw`
    UPDATE "PatientExerciseShare"
       SET "publicCode" = NULL, "publicCodeIssuedAt" = NULL
     WHERE "id" = ${args.id} AND "tenantId" = ${args.tenantId} AND "revokedAt" IS NULL AND "publicCode" IS NOT NULL`;
  return n === 1;
}

/**
 * ¿Falló por una colisión del código? Con ~70 bits es ≈ 0, pero si pasa, el statement abortó la tx entera (Postgres no
 * deja seguir sin SAVEPOINT): el caller reintenta la tx completa con otro código.
 */
export function isShareCodeCollision(e: unknown): boolean {
  return e instanceof ShareCodeCollisionError;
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

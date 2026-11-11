/**
 * PP-K-ACC (W1, plan §33 §5.1/§5.5; D-PP-19, D-PP-20): contrato de los EJERCICIOS COMPARTIDOS con el paciente fuera del
 * plan (`PatientExerciseShare`, M27). Puro (zod + tipos + mappers): lo consumen las actions de XS
 * (`lib/patient-exercise-shares{,-internal}.ts`, W3), el cajón «Compartir ejercicio» del perfil (STAFF2) y la sección
 * del portal (UI-TRT, W4).
 *
 * D-PP-19: comparte quien tiene acceso `full` a la ficha y el consultorio tiene el módulo `ejercicios` (no hace falta
 * `planes`: es justamente lo de fuera del plan). En el portal la sección aparece si hay compartidos vivos.
 *
 * La prescripción copia `PatientExerciseShare_prescription_check` y `_text_check` regla por regla: un input que pasa
 * zod nunca da 23514 (el test de paridad lee el SQL de M27). Todo opcional: un ejercicio puede ser solo «miralo».
 *
 * Contrato de la base (handoff de MIG, literal; el texto del P0001 es contrato y `exerciseShareDbErrorCopy` lo mapea):
 *   - INSERT con un ejercicio de otro consultorio, `MANUAL_THERAPY` o archivado → P0001 «…no es un ejercicio vivo del
 *     catálogo global ni de este consultorio…»; INSERT ya revocado → «…nace vivo…».
 *   - un vivo por (ficha, ejercicio): 23505 en `PatientExerciseShare_live_key`; re-compartir uno revocado = INSERT nuevo.
 *   - identidad inmutable (consultorio, ficha, ejercicio, `sharedByUserId`, `sharedAt`) → «…identidad inmutable…».
 *   - CUALQUIER UPDATE de uno revocado (también el `@updatedAt` de Prisma) → «…ya está revocado…»: nunca `update` sobre
 *     uno revocado; editar la prescripción va con `updateMany({ where: { id, tenantId, revokedAt: null } })`.
 *   - «Quitar» = revocar, una vez. DELETE → P0001 «…no se borra en forma definitiva…» (D-PP-20).
 *   - `revokedAt >= sharedAt` (CHECK). Prisma pone `sharedAt` con el reloj del server de la app (`@default(now())` lo
 *     resuelve el engine) y la revocación va con el de la base: con relojes corridos, `now()` podría quedar antes. Por eso
 *     XS revoca con SQL y `GREATEST(now(), "sharedAt")` (ver `RevokeExerciseShareAction`).
 */
import { z } from "zod";
import { AccountRowId, optionalCheckedText } from "@/lib/patient-user-profile-types";
import type { PatientAccessLevel } from "@/lib/capabilities";
import type { TenantModule } from "@/lib/tenant-modules";
import type { ActionResult } from "@/lib/validation";

// ─── Permiso (D-PP-19) ─────────────────────────────────────────────────────────────────────────────────────────────

/** Staff: acceso `full` a la ficha (`patientAccessFor`) y módulo `ejercicios` del consultorio. */
export function canShareExercises(args: { accessLevel: PatientAccessLevel; modules: ReadonlySet<TenantModule> }): boolean {
  return args.accessLevel === "full" && args.modules.has("ejercicios");
}

/**
 * Portal: la sección de compartidos se ve con el módulo `ejercicios` y al menos uno vivo. Distinto de la sección
 * «ejercicios» del plan (`planes` ∧ `ejercicios`, `lib/portal-nav.ts`): K-NAV / UI-TRT deciden dónde se pintan.
 */
export function portalSharedExercisesVisible(args: { modules: ReadonlySet<TenantModule>; liveCount: number }): boolean {
  return args.modules.has("ejercicios") && args.liveCount > 0;
}

// ─── Prescripción (= CHECK de M27) ─────────────────────────────────────────────────────────────────────────────────

/** Topes de `PatientExerciseShare_prescription_check` / `_text_check` (los del picker de sesiones). */
export const EXERCISE_SHARE_LIMITS = {
  sets: { min: 1, max: 20 },
  reps: { min: 1, max: 200 },
  durationSeconds: { min: 1, max: 3600 },
  frequencyMax: 80,
  instructionsMax: 1000,
} as const;

/** Entero opcional de un form: `""`/`null`/`undefined` → `null` (NULL en la base); «12» → 12. */
function optionalCount(min: number, max: number, what: string) {
  return z.preprocess(
    (v) => (v == null || (typeof v === "string" && v.trim() === "") ? null : typeof v === "string" ? Number(v.trim()) : v),
    z
      .number({ invalid_type_error: `Revisá ${what}.` })
      .int(`Revisá ${what}: tiene que ser un número entero.`)
      .min(min, `${cap(what)}: de ${min} a ${max}.`)
      .max(max, `${cap(what)}: de ${min} a ${max}.`)
      .nullable()
  );
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const ExerciseSharePrescription = z
  .object({
    sets: optionalCount(EXERCISE_SHARE_LIMITS.sets.min, EXERCISE_SHARE_LIMITS.sets.max, "las series"),
    reps: optionalCount(EXERCISE_SHARE_LIMITS.reps.min, EXERCISE_SHARE_LIMITS.reps.max, "las repeticiones"),
    durationSeconds: optionalCount(
      EXERCISE_SHARE_LIMITS.durationSeconds.min,
      EXERCISE_SHARE_LIMITS.durationSeconds.max,
      "los segundos"
    ),
    /** «3 veces por semana», «todos los días». ≤ 80, una línea. */
    frequency: optionalCheckedText({ max: EXERCISE_SHARE_LIMITS.frequencyMax }),
    /** Indicación del profesional para el paciente. ≤ 1000, con saltos de línea. */
    instructions: optionalCheckedText({ max: EXERCISE_SHARE_LIMITS.instructionsMax, multiline: true }),
  })
  .strict();
export type ExerciseSharePrescriptionRaw = z.input<typeof ExerciseSharePrescription>;
export type ExerciseSharePrescriptionT = z.output<typeof ExerciseSharePrescription>;

// ─── Inputs de las actions de XS ───────────────────────────────────────────────────────────────────────────────────

const Id = AccountRowId;

/** Compartir. `patientId` y `exerciseId` se validan contra el tenant en la tx (las FK saltean RLS; AGENTS §4). */
export const ShareExerciseInput = z
  .object({
    patientId: Id,
    exerciseId: Id,
    prescription: ExerciseSharePrescription.default({}),
  })
  .strict();
export type ShareExerciseInputRaw = z.input<typeof ShareExerciseInput>;

/** Corregir la prescripción de uno VIVO (CAS con `updatedAt`). */
export const UpdateExerciseSharePrescriptionInput = z
  .object({
    id: Id,
    expectedUpdatedAt: z.string().datetime(),
    prescription: ExerciseSharePrescription,
  })
  .strict();
export type UpdateExerciseSharePrescriptionInputRaw = z.input<typeof UpdateExerciseSharePrescriptionInput>;

/** «Quitar» = revocar (D-PP-20). Sin CAS: revocar gana sobre una edición en curso (es idempotente). */
export const RevokeExerciseShareInput = z.object({ id: Id }).strict();
export type RevokeExerciseShareInputRaw = z.input<typeof RevokeExerciseShareInput>;

/** Lista de la ficha (cajón del perfil). Los revocados solo si se piden (historial). */
export const ListPatientExerciseSharesInput = z
  .object({ patientId: Id, includeRevoked: z.boolean().default(false) })
  .strict();
export type ListPatientExerciseSharesInputRaw = z.input<typeof ListPatientExerciseSharesInput>;

// ─── DTO (C-PP6: allow-list) ───────────────────────────────────────────────────────────────────────────────────────

/** Prescripción tal como se guarda (sin resolver contra los defaults del ejercicio). */
export type ExerciseSharePrescriptionDTO = {
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
};

export const STAFF_EXERCISE_SHARE_DTO_KEYS = [
  "id",
  "exerciseId",
  "exerciseName",
  "exerciseArchived",
  "prescription",
  "sharedAt",
  "sharedByName",
  "revokedAt",
  "updatedAt",
] as const;
/** Fila del cajón del perfil (staff). */
export type StaffExerciseShareDTO = {
  id: string;
  exerciseId: string;
  exerciseName: string;
  /** El ejercicio se archivó después de compartirlo: el portal ya no lo muestra (ver `toPortalSharedExerciseDTO`). */
  exerciseArchived: boolean;
  prescription: ExerciseSharePrescriptionDTO;
  /** ISO. */
  sharedAt: string;
  /** Nombre visible de quien compartió (lo resuelve XS); null si ya no es del equipo. */
  sharedByName: string | null;
  /** ISO; null = vivo. */
  revokedAt: string | null;
  /** ISO; CAS de `updateExerciseSharePrescription`. */
  updatedAt: string;
};

export const PORTAL_SHARED_EXERCISE_DTO_KEYS = [
  "id",
  "name",
  "sets",
  "reps",
  "durationSeconds",
  "frequency",
  "instructions",
  "media",
  "sharedAt",
] as const;
/**
 * Lo que ve el paciente: solo lo necesario para hacerlo en su casa. Nada de quién lo compartió, ids de la ficha o del
 * ejercicio, ni revocados. Series, repeticiones y tiempo caen a los del catálogo si el profesional no los fijó.
 */
export type PortalSharedExerciseDTO = {
  id: string;
  name: string;
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  frequency: string | null;
  /** La del profesional; si no dejó, la del catálogo. */
  instructions: string | null;
  /** Mismo formato que `PortalExerciseDTO.media` (`lib/portal-exercises-types.ts`); la URL la firma el loader. */
  media: { kind: "image" | "video" | "youtube"; url: string } | null;
  /** ISO. */
  sharedAt: string;
};

/** Fila como la lee XS (puede traer `tenantId`, `patientId`, `sharedByUserId`, `revokedByUserId`: no salen). */
export type ExerciseShareRowLike = {
  id: string;
  exerciseId: string;
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
  sharedAt: Date;
  revokedAt: Date | null;
  updatedAt: Date;
  exercise: {
    name: string;
    archivedAt: Date | null;
    defaultSets: number | null;
    defaultReps: number | null;
    durationSeconds: number | null;
    instructions: string | null;
  };
};

function prescriptionOf(row: ExerciseShareRowLike): ExerciseSharePrescriptionDTO {
  return {
    sets: row.sets,
    reps: row.reps,
    durationSeconds: row.durationSeconds,
    frequency: row.frequency,
    instructions: row.instructions,
  };
}

export function toStaffExerciseShareDTO(row: ExerciseShareRowLike, sharedByName: string | null): StaffExerciseShareDTO {
  return {
    id: row.id,
    exerciseId: row.exerciseId,
    exerciseName: row.exercise.name,
    exerciseArchived: row.exercise.archivedAt != null,
    prescription: prescriptionOf(row),
    sharedAt: row.sharedAt.toISOString(),
    sharedByName,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * `null` = no se muestra en el portal: revocado, o el ejercicio se archivó después de compartirlo (el guard de M27 no
 * toma lock sobre el ejercicio a propósito; «el portal no muestra archivados» es la otra mitad de esa decisión).
 */
export function toPortalSharedExerciseDTO(
  row: ExerciseShareRowLike,
  media: PortalSharedExerciseDTO["media"]
): PortalSharedExerciseDTO | null {
  if (row.revokedAt || row.exercise.archivedAt) return null;
  return {
    id: row.id,
    name: row.exercise.name,
    sets: row.sets ?? row.exercise.defaultSets,
    reps: row.reps ?? row.exercise.defaultReps,
    durationSeconds: row.durationSeconds ?? row.exercise.durationSeconds,
    frequency: row.frequency,
    instructions: row.instructions ?? row.exercise.instructions,
    media,
    sharedAt: row.sharedAt.toISOString(),
  };
}

// ─── Errores de la base → copy ─────────────────────────────────────────────────────────────────────────────────────

export const EXERCISE_SHARE_COPY = {
  alreadyShared: "Ese ejercicio ya está compartido con este paciente. Podés cambiar la indicación desde la lista.",
  notShareable: "Ese ejercicio no se puede compartir: es una maniobra, está archivado o no es de este consultorio.",
  alreadyRevoked: "Ese ejercicio ya no está compartido. Actualizá la página.",
  outOfRange: "Revisá la indicación: hay un valor fuera de rango.",
  generic: "No pudimos guardar el cambio. Probá de nuevo en un momento.",
} as const;

/**
 * Error de Postgres (atravesando Prisma) → copy para el staff. `code` puede venir como SQLSTATE (`23505`, `P0001`,
 * `23514`) o como código de Prisma (`P2002` del único vivo). El texto crudo del P0001 nunca se muestra. `null` = no es
 * un error conocido de esta tabla (el caller lo trata como inesperado).
 */
export function exerciseShareDbErrorCopy(e: { code?: string | null; message?: string | null }): string | null {
  const code = e.code ?? "";
  const msg = e.message ?? "";
  if (code === "23505" || code === "P2002" || /PatientExerciseShare_live_key/.test(msg)) return EXERCISE_SHARE_COPY.alreadyShared;
  if (/no es un ejercicio vivo del catálogo global ni de este consultorio/.test(msg)) return EXERCISE_SHARE_COPY.notShareable;
  if (/ya está revocado/.test(msg)) return EXERCISE_SHARE_COPY.alreadyRevoked;
  if (code === "23514") return EXERCISE_SHARE_COPY.outOfRange;
  if (/nace vivo|identidad inmutable|no se borra en forma definitiva/.test(msg)) return EXERCISE_SHARE_COPY.generic;
  return null;
}

// ─── Firmas de XS (W3; solo tipos) ─────────────────────────────────────────────────────────────────────────────────

/**
 * `lib/patient-exercise-shares.ts` ("use server", XS). Cada una: `getActor()` → zod → `canShareExercises` (acceso
 * `full` + módulo) → `where: { tenantId }` a mano → `runWithRls`. Paciente y ejercicio validados contra el tenant antes
 * de escribir (el ejercicio: global o del tenant, `kind = EXERCISE`, sin archivar; el guard lo repite).
 */
export type ShareExerciseAction = (input: ShareExerciseInputRaw) => Promise<ActionResult<StaffExerciseShareDTO>>;
/** `updateMany({ where: { id, tenantId, revokedAt: null, updatedAt: expected } })`; count 0 → «se modificó / ya no está». */
export type UpdateExerciseSharePrescriptionAction = (
  input: UpdateExerciseSharePrescriptionInputRaw
) => Promise<ActionResult<StaffExerciseShareDTO>>;
/**
 * Revoca con SQL (reloj de la base, sin pasar por el `@updatedAt` del engine):
 *   UPDATE "PatientExerciseShare" SET "revokedAt" = GREATEST(now(), "sharedAt"), "revokedByUserId" = $actor,
 *     "updatedAt" = GREATEST(now(), "sharedAt") WHERE id = $id AND "tenantId" = $tenant AND "revokedAt" IS NULL
 * count 0 = ya estaba revocado (idempotente: responde ok con el estado actual) o no es de este consultorio (error).
 */
export type RevokeExerciseShareAction = (input: RevokeExerciseShareInputRaw) => Promise<ActionResult<{ revokedAt: string }>>;
/** Ver la lista alcanza con acceso `full` (la prescripción es clínica); sin el módulo, lista vacía. */
export type ListPatientExerciseSharesAction = (
  input: ListPatientExerciseSharesInputRaw
) => Promise<ActionResult<StaffExerciseShareDTO[]>>;

/**
 * Loader del portal (server-only, NO action: como `loadPortalExercises`, una action sería otro POST que devuelve PHI).
 * Lo llama la página después de `requirePortalPatient(slug)`, con el par del ref; solo vivos y no archivados, el más
 * nuevo primero.
 */
export type LoadPortalSharedExercises = (ref: { tenantId: string; patientId: string }) => Promise<PortalSharedExerciseDTO[]>;

/** Para chequear en XS con `satisfies` que el módulo cumple el contrato. */
export type PatientExerciseShareActions = {
  shareExercise: ShareExerciseAction;
  updateExerciseSharePrescription: UpdateExerciseSharePrescriptionAction;
  revokeExerciseShare: RevokeExerciseShareAction;
  listPatientExerciseShares: ListPatientExerciseSharesAction;
};


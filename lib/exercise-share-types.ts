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
 *
 * F1 EJ-K (M31, C-EJ5..C-EJ7): peso (`weightGrams`) y descanso (`restSeconds`) en la prescripción y en los DTO; link
 * público `/e/<code>` (`publicCode`, `ExerciseShareLinkDTO`, inputs de sus tres acciones) y el DTO público
 * `ExercisePublicView` (allow-list literal de C-EJ7). El portal suma `gallery` (imágenes 4:5 del ejercicio propio).
 */
import { z } from "zod";
import { AccountRowId, optionalCheckedText } from "@/lib/patient-user-profile-types";
import type { PatientAccessLevel } from "@/lib/capabilities";
import type { TenantModule } from "@/lib/tenant-modules";
import type { ActionResult } from "@/lib/validation";
import { toGalleryImage, type GalleryImage } from "@/lib/exercise-images-types";
import { toARDateKey } from "@/lib/datetime-ar";
import { DEFAULT_PALETTE, isAppPalette, type AppPalette } from "@/lib/brand-palettes";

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
  /** F1 (M31 `PatientExerciseShare_f1_prescription_check` = `Exercise_f1_defaults_check`): gramos y segundos. */
  weightGrams: { min: 1, max: 300_000 },
  restSeconds: { min: 1, max: 900 },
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

/**
 * F1 (C-EJ5): peso y descanso como campos sueltos, para que EJ-EX los reuse en los defaults del ejercicio propio
 * (`Exercise.defaultWeightGrams` / `defaultRestSeconds`, mismo rango por CHECK de M31).
 */
export const WeightGramsField = optionalIntWithCopy(
  EXERCISE_SHARE_LIMITS.weightGrams.min,
  EXERCISE_SHARE_LIMITS.weightGrams.max,
  "Revisá el peso: hasta 300 kg."
);
export const RestSecondsField = optionalIntWithCopy(
  EXERCISE_SHARE_LIMITS.restSeconds.min,
  EXERCISE_SHARE_LIMITS.restSeconds.max,
  "Revisá el descanso: hasta 15 minutos."
);

/**
 * Como `optionalCount` pero con UN mensaje: el valor llega en gramos/segundos desde la UI (que muestra kg y
 * min/s), así que «de 1 a 300000» no le diría nada a quien lo cargó.
 */
function optionalIntWithCopy(min: number, max: number, copy: string) {
  return z.preprocess(
    (v) => (v == null || (typeof v === "string" && v.trim() === "") ? null : typeof v === "string" ? Number(v.trim()) : v),
    z.number({ invalid_type_error: copy }).int(copy).min(min, copy).max(max, copy).nullable()
  );
}

export const ExerciseSharePrescription = z
  .object({
    sets: optionalCount(EXERCISE_SHARE_LIMITS.sets.min, EXERCISE_SHARE_LIMITS.sets.max, "las series"),
    reps: optionalCount(EXERCISE_SHARE_LIMITS.reps.min, EXERCISE_SHARE_LIMITS.reps.max, "las repeticiones"),
    durationSeconds: optionalCount(
      EXERCISE_SHARE_LIMITS.durationSeconds.min,
      EXERCISE_SHARE_LIMITS.durationSeconds.max,
      "los segundos"
    ),
    /**
     * F1 (C-EJ5): peso en GRAMOS (la UI lo carga en kg con paso 0,5 y lo convierte con `parseKg` de
     * `lib/exercise-link-logic.ts`; acá rige solo el rango del CHECK, como en el resto de la prescripción).
     */
    weightGrams: WeightGramsField,
    /** F1 (C-EJ5): descanso entre series, en segundos (1..900 = 15 min). */
    restSeconds: RestSecondsField,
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
  /** F1 (C-EJ5): gramos; la UI muestra `formatWeight` («2,5 kg»). */
  weightGrams: number | null;
  /** F1 (C-EJ5): segundos; la UI muestra `formatRest` («60 s», «1 min 30 s»). */
  restSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
};
export const EXERCISE_SHARE_PRESCRIPTION_KEYS = [
  "sets",
  "reps",
  "durationSeconds",
  "weightGrams",
  "restSeconds",
  "frequency",
  "instructions",
] as const;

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
  "publicLink",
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
  /**
   * F1 (C-EJ6): link público vivo (`/e/<code>`), o null si no se generó o se desactivó. Lo ve solo el staff con acceso
   * `full` (el mismo gate que compartir); la URL absoluta la arma la UI con `exerciseLinkUrl`. Revocado → siempre null.
   */
  publicLink: ExerciseShareLinkDTO | null;
};

/** F1 (C-EJ6): el link público de un compartido vivo. */
export type ExerciseShareLinkDTO = {
  /** 12 caracteres base58 (`isValidExerciseCode`). */
  code: string;
  /** ISO: cuándo se generó o se regeneró por última vez. */
  issuedAt: string;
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
  "weightGrams",
  "restSeconds",
  "gallery",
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
  /** F1 (C-EJ5): sin fallback al default del ejercicio: el default se PRECARGA al compartir y lo guardado manda. */
  weightGrams: number | null;
  restSeconds: number | null;
  /**
   * F1 (C-EJ1, C-EJ11): imágenes 4:5 del ejercicio propio, firmadas a 600 s por id (C-EJ4); `[]` = sin galería. Con
   * galería, `media` queda para el video (YouTube) que va como bloque aparte debajo.
   */
  gallery: GalleryImage[];
};

/** Fila como la lee XS (puede traer `tenantId`, `patientId`, `sharedByUserId`, `revokedByUserId`: no salen). */
export type ExerciseShareRowLike = {
  id: string;
  exerciseId: string;
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  weightGrams: number | null;
  restSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
  sharedAt: Date;
  revokedAt: Date | null;
  updatedAt: Date;
  /** F1 (M31): `publicCode` y `publicCodeIssuedAt` van juntos (CHECK `PatientExerciseShare_public_code_check`). */
  publicCode: string | null;
  publicCodeIssuedAt: Date | null;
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
    weightGrams: row.weightGrams,
    restSeconds: row.restSeconds,
    frequency: row.frequency,
    instructions: row.instructions,
  };
}

/** Revocado → null aunque la fila conserve el código (defensa de EJ-MIG-H1: la base no lo exige). */
function publicLinkOf(row: ExerciseShareRowLike): ExerciseShareLinkDTO | null {
  if (row.revokedAt || !row.publicCode || !row.publicCodeIssuedAt) return null;
  return { code: row.publicCode, issuedAt: row.publicCodeIssuedAt.toISOString() };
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
    publicLink: publicLinkOf(row),
  };
}

/**
 * `null` = no se muestra en el portal: revocado, o el ejercicio se archivó después de compartirlo (el guard de M27 no
 * toma lock sobre el ejercicio a propósito; «el portal no muestra archivados» es la otra mitad de esa decisión).
 */
export function toPortalSharedExerciseDTO(
  row: ExerciseShareRowLike,
  media: PortalSharedExerciseDTO["media"],
  gallery: readonly GalleryImage[] = []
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
    weightGrams: row.weightGrams,
    restSeconds: row.restSeconds,
    // Copia campo a campo: un `GalleryImage` «ancho» (con id o clave) no viaja al portal.
    gallery: gallery.map(toGalleryImage),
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

// ─── F1: link público `/e/<code>` (C-EJ6, C-EJ7) ───────────────────────────────────────────────────────────────────

/**
 * Las tres acciones del link van por id del compartido (vivo): `getOrCreateExerciseShareLink` (idempotente: si ya hay
 * uno vivo lo devuelve), `rotateExerciseShareLink` («Regenerar»: el anterior muere en el acto) y
 * `disableExerciseShareLink` («Desactivar» → NULL). Mismo gate que compartir (acceso `full` + módulo, D-PP-19).
 */
export const ExerciseShareLinkInput = z.object({ id: Id }).strict();
export type ExerciseShareLinkInputRaw = z.input<typeof ExerciseShareLinkInput>;

export type GetOrCreateExerciseShareLinkAction = (input: ExerciseShareLinkInputRaw) => Promise<ActionResult<ExerciseShareLinkDTO>>;
export type RotateExerciseShareLinkAction = (input: ExerciseShareLinkInputRaw) => Promise<ActionResult<ExerciseShareLinkDTO>>;
export type DisableExerciseShareLinkAction = (input: ExerciseShareLinkInputRaw) => Promise<ActionResult<{ disabled: true }>>;
/**
 * F1 (C-EJ9): asegura el link (idempotente) y arma `wa.me` con el texto literal de C-EJ9. `recipient` es el estado del
 * celular de la ficha (`ShareContact["status"]` de `lib/booking-share.ts`): fuera de «ok» la UI muestra el aviso de
 * `shareNotice` y `waUrl` abre WhatsApp sin destinatario.
 */
export type GetExerciseShareWhatsAppAction = (
  input: ExerciseShareLinkInputRaw
) => Promise<ActionResult<{ waUrl: string; link: ExerciseShareLinkDTO; recipient: "ok" | "invalid" | "hidden" }>>;

export const EXERCISE_SHARE_LINK_COPY = {
  /** El compartido se revocó (o no es de este consultorio): no hay link que dar. */
  notLive: "Ese ejercicio ya no está compartido. Actualizá la página.",
  generic: "No pudimos preparar el link. Probá de nuevo en un momento.",
  /** Aviso del cajón al compartir (D-EJ-5, §G): el link lo abre cualquiera que lo tenga. */
  warning:
    "Cualquiera que tenga el link puede ver el ejercicio y la indicación, sin iniciar sesión. No escribas datos personales en la indicación.",
  /** §G: la vista previa de WhatsApp queda en el chat aunque desactives el link. */
  previewStays: "Si desactivás el link, deja de abrirse, pero la vista previa que ya se mandó por WhatsApp queda en el chat.",
} as const;

/** Prescripción del link público: la del compartido, con series/reps/tiempo del catálogo si no se fijaron (= portal). */
export type ExercisePublicPrescription = {
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  weightGrams: number | null;
  restSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
};

export const EXERCISE_PUBLIC_VIEW_KEYS = [
  "clinicName",
  "palette",
  "exerciseName",
  "gallery",
  "youtubeEmbed",
  "exerciseInstructions",
  "prescription",
  "sharedOn",
] as const;
export const EXERCISE_PUBLIC_GALLERY_KEYS = ["url", "width", "height", "caption"] as const;

/**
 * C-EJ7 (allow-list LITERAL): lo único que ve quien abre `/e/<code>` (sin login). **Nunca**: nombre o ids del
 * paciente, profesional, `tenantId`, `shareId`, `exerciseId` ni claves de Storage (D-EJ-6: solo el consultorio).
 */
export type ExercisePublicView = {
  clinicName: string;
  /**
   * DEC-PUB (decisión 6 de Martin, 13-nov; enmienda de C-EJ7): los colores del consultorio (`Tenant.palette`, CF3b
   * ADR-038), SOLO la key validada contra `ALL_PALETTES` (desconocida o vacía → `sky`, como la sede). No es dato
   * personal: es lo mismo que pinta su sede pública y su turnero.
   */
  palette: AppPalette;
  exerciseName: string;
  /** Firmadas a 600 s por id de imagen (C-EJ4). */
  gallery: { url: string; width: number; height: number; caption: string | null }[];
  /** URL de embed de YouTube (`youtubeEmbedUrl`), o null. */
  youtubeEmbed: string | null;
  /** Instrucciones del catálogo (las del ejercicio, no las del profesional). */
  exerciseInstructions: string | null;
  prescription: ExercisePublicPrescription;
  /** Día del compartido en Argentina, `YYYY-MM-DD` (`toARDateKey`): sin hora. */
  sharedOn: string;
};

/** Fila «ancha» como la lee EJ-PUB por el canal service: lo que no está en la allow-list se descarta acá. */
export type ExercisePublicRowLike = {
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  weightGrams: number | null;
  restSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
  sharedAt: Date;
  exercise: {
    name: string;
    instructions: string | null;
    defaultSets: number | null;
    defaultReps: number | null;
    durationSeconds: number | null;
  };
  /** `palette` opcional: una fila sin ella (o con un valor viejo/desconocido) sale con la de siempre. */
  tenant: { name: string; palette?: string | null };
};

/** `Tenant.palette` → la key que puede salir en el link (allow-list `ALL_PALETTES`); lo demás → `sky` (= la sede). */
export function exerciseLinkPalette(raw: unknown): AppPalette {
  return isAppPalette(raw) ? raw : DEFAULT_PALETTE;
}

/** Arma el DTO público campo a campo (C-EJ7). `sharedOn` se calcula en AR (un compartido a las 22 h AR no es «mañana»). */
export function toExercisePublicView(
  row: ExercisePublicRowLike,
  extras: { gallery: readonly { url: string; width: number; height: number; caption: string | null }[]; youtubeEmbed: string | null }
): ExercisePublicView {
  return {
    clinicName: row.tenant.name,
    palette: exerciseLinkPalette(row.tenant.palette),
    exerciseName: row.exercise.name,
    gallery: extras.gallery.map((g) => ({ url: g.url, width: g.width, height: g.height, caption: g.caption })),
    youtubeEmbed: extras.youtubeEmbed,
    exerciseInstructions: row.exercise.instructions,
    prescription: {
      sets: row.sets ?? row.exercise.defaultSets,
      reps: row.reps ?? row.exercise.defaultReps,
      durationSeconds: row.durationSeconds ?? row.exercise.durationSeconds,
      weightGrams: row.weightGrams,
      restSeconds: row.restSeconds,
      frequency: row.frequency,
      instructions: row.instructions,
    },
    sharedOn: toARDateKey(row.sharedAt),
  };
}

// W1-REV: el resolver (EJ-PUB) devuelve `ExercisePublicView | null`: un solo `null` para todo caso negativo (C-EJ6,
// sin oráculo). Se sacó el `ExercisePublicLinkResult { kind }` que nadie usaba, para que no haya dos formas del contrato.

export const EXERCISE_PUBLIC_COPY = {
  unavailable: "Este ejercicio ya no está disponible",
  unavailableDetail: "Si lo necesitás, pedile a tu consultorio que te lo vuelva a compartir.",
} as const;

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
 *     "updatedAt" = GREATEST(now(), "sharedAt"), "publicCode" = NULL, "publicCodeIssuedAt" = NULL
 *     WHERE id = $id AND "tenantId" = $tenant AND "revokedAt" IS NULL
 * F1 (C-EJ6, EJ-MIG-H1): limpiar el código va en el MISMO UPDATE; después el guard de M27 congela la fila.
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

/** F1 (C-EJ6): las acciones del link, aparte para que el `satisfies` de arriba no cambie. */
export type PatientExerciseShareLinkActions = {
  getOrCreateExerciseShareLink: GetOrCreateExerciseShareLinkAction;
  rotateExerciseShareLink: RotateExerciseShareLinkAction;
  disableExerciseShareLink: DisableExerciseShareLinkAction;
  getExerciseShareWhatsApp: GetExerciseShareWhatsAppAction;
};


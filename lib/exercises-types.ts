import type { ExerciseKind, Role, TagKind } from "@prisma/client";
import type { ExerciseAudience } from "@/lib/exercise-audience";
import { DISCIPLINE_TAG_SLUGS } from "@/lib/plans-constants";
import { parseYouTubeUrl } from "@/lib/youtube";

export type ExerciseRow = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  difficulty: number;
  // Series/reps/tiempo son opcionales (un ejercicio puede ser solo lectura o
  // por tiempo). null = no aplica; el consumidor decide fallback/omisión.
  defaultSets: number | null;
  defaultReps: number | null;
  durationSeconds: number | null;
  equipment: string | null;
  muscleGroups: string | null;
  cues: string | null;
  instructions: string | null;
  videoUrl: string | null;
  kind: ExerciseKind;
  isPrivate: boolean;
  isBasic: boolean;
  isFavourite: boolean;
  conditionsCount: number;
  conditions: { slug: string; name: string; relation: string }[];
  /**
   * F1 (EJ-EX, §A.5): cuántas imágenes 4:5 tiene (solo los propios: `ExerciseImage`; un global da 0). Alimenta la
   * insignia «N fotos» de la grilla (D-F1: las portadas en la grilla quedaron para F1b; firmar N URLs por tarjeta en
   * una lista de hasta 1000 filas era caro y no hacía falta para elegir).
   */
  imageCount: number;
  /** F1: defaults de un propio (C-EJ5); se precargan al compartir. null = sin valor. */
  defaultWeightGrams: number | null;
  defaultRestSeconds: number | null;
  /**
   * CF6a · C-EJP6 (ADR-053): audiencia del propio (`"TENANT"` en un global, que no tiene), si lo creó el actor y el
   * nombre del autor de un «Solo yo» AJENO (solo lo ven Titular y Co-titular; `null` en el resto, sin sentencia de
   * más). OPCIONALES SOLO durante W1 (EJP-K): los llena `listExercises` en W2 (EJP-EX) y el fixture de
   * `tests/unit/render/biblioteca.test.tsx` los suma; INT-W2 les saca el `?` (handoff «EJP-K → INT-W2»). Así W1 cierra
   * con `tsc` en 0 sin tocar archivos ajenos.
   */
  audience?: ExerciseAudience;
  isMine?: boolean;
  authorName?: string | null;
};

// ─── F1 · REQ3 mínimo (EJ-EX, §A.5): editar y archivar los propios ─────────────────────────────────────────────────

/**
 * C-EJ3 / D-EJ-1: quién edita y archiva un ejercicio PROPIO (y sus imágenes): Titular (OWNER) o Profesional
 * (PRACTITIONER, que incluye al co-titular: `grantCoOwner` solo existe sobre PRACTITIONER, CHECK de M23). Afuera la
 * Secretaria (ASSISTANT), Facturación (BILLING) y el Administrador/a (ADMIN, que desde §20.17 no atiende: la biblioteca
 * es una superficie clínica). `null` = soporte de Plataforma o actor demo (sin membresía): falla cerrado.
 * Pura y apta para cliente: la usa la UI para mostrar «Editar» y EJ-IMG para el mismo gate de las imágenes.
 */
export function canEditOwnExercises(m: { role: Role; grantCoOwner?: boolean } | null | undefined): boolean {
  if (!m) return false;
  return m.role === "OWNER" || m.role === "PRACTITIONER";
}

/** C-EJ5: rangos de los defaults del propio = CHECK `Exercise_f1_defaults_check` de M31 (23514 si no). */
export const EXERCISE_DEFAULT_WEIGHT_GRAMS_MAX = 300_000;
export const EXERCISE_DEFAULT_REST_SECONDS_MAX = 900;

/**
 * C-EJ1: el video de un propio es SOLO YouTube y se guarda en forma canónica (`https://www.youtube.com/watch?v=<id>`),
 * nunca el texto que pegó el profesional: el portal y el link público arman el iframe desde ese id (`youtubeId` de
 * lib/exercise-media-internal.ts lee esta forma) y un texto libre no tiene que llegar a un `src`. El parser es el de
 * las Pantallas (`parseYouTubeUrl`, lib/youtube.ts): estricto con el host y el esquema. Solo un VIDEO (o un vivo ya
 * grabado, que también es un id de 11): una lista o el vivo de un canal no son «el video del ejercicio».
 * `""`/`null`/solo espacios = sin video (en la edición, borra el que había).
 */
export type ExerciseVideoResult = { ok: true; url: string | null } | { ok: false; error: string };

export const EXERCISE_VIDEO_COPY = {
  notVideo: "Pegá el link de un video de YouTube (no de una lista ni de un canal).",
} as const;

export function normalizeExerciseVideoUrl(raw: string | null | undefined): ExerciseVideoResult {
  if (raw == null || (typeof raw === "string" && raw.trim() === "")) return { ok: true, url: null };
  const parsed = parseYouTubeUrl(raw);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.media.kind !== "VIDEO" && parsed.media.kind !== "LIVE") return { ok: false, error: EXERCISE_VIDEO_COPY.notVideo };
  return { ok: true, url: `https://www.youtube.com/watch?v=${parsed.media.ref}` };
}

/**
 * Entrada de `updateOwnExercise` (parche: un campo AUSENTE no se toca; `null` o `""` en uno opcional lo borra).
 * `expectedUpdatedAt` = `version` de la lectura (`getExercise`): CAS sobre `Exercise.updatedAt` (M31).
 * `tagSlugs` presente = el conjunto COMPLETO de etiquetas elegidas (reemplaza; se le suman las automáticas del texto
 * de grupo muscular / equipamiento, como en el alta). Ausente = las etiquetas quedan (y si cambió ese texto, se suman
 * las automáticas nuevas). El nombre se edita pero el `slug` NO cambia: es la URL del detalle y puede estar en links.
 * `kind` no se edita (movería el ejercicio entre Biblioteca y Terapia manual).
 */
export type UpdateOwnExerciseInput = {
  id: string;
  expectedUpdatedAt: string;
  name?: string;
  description?: string | null;
  difficulty?: number;
  defaultSets?: number | null;
  defaultReps?: number | null;
  equipment?: string | null;
  muscleGroups?: string | null;
  cues?: string | null;
  instructions?: string | null;
  videoUrl?: string | null;
  defaultWeightGrams?: number | null;
  defaultRestSeconds?: number | null;
  tagSlugs?: string[];
  /**
   * CF6a · C-EJP5: cambiar la audiencia (solo el autor, o Titular/Co-titular si el autor ya no administra: C-EJP3).
   * Entra a `data` y a `fields` del audit. `"AUTHOR"` con `createdById` NULL se rechaza con
   * `EXERCISE_AUDIENCE_COPY.noAuthor` (y el 23514 de `Exercise_audience_check` se mapea a ese copy). `createdById`
   * nunca se edita.
   */
  audience?: ExerciseAudience;
};

export type ArchiveOwnExerciseInput = { id: string };

/** Respuesta de editar: `version` es el nuevo token del CAS (para encadenar otra edición sin recargar). */
export type UpdateOwnExerciseResult = { id: string; slug: string; version: string };

export const EXERCISE_EDIT_COPY = {
  invalid: "Revisá los datos del ejercicio.",
  forbidden: "Solo el Titular o un profesional pueden editar los ejercicios del consultorio.",
  notFound: "No encontramos ese ejercicio. Solo se pueden editar los ejercicios propios del consultorio.",
  archived: "Ese ejercicio está archivado. Actualizá la página.",
  alreadyArchived: "Ese ejercicio ya estaba archivado. Actualizá la página.",
  stale: "Alguien cambió este ejercicio mientras lo editabas. Actualizá la página para ver la versión actual.",
  outOfRange: "Revisá el peso y el descanso: hay un valor fuera de rango.",
  generic: "No pudimos guardar el ejercicio. Probá de nuevo en un momento.",
} as const;

export type ExerciseFilters = {
  q?: string;
  difficulty?: number;
  muscleGroup?: string;
  equipment?: string;
  conditionSlug?: string;
  /** When true, restrict to exercises the actor has favourited. */
  favouritesOnly?: boolean;
  /** When true, restrict to exercises this tenant created. CF6a (C-EJP13): la píldora «Del consultorio». */
  privateOnly?: boolean;
  /**
   * CF6a · C-EJP6 / D-CF6-A19: la píldora «Mis ejercicios» = los propios que creó el actor (`createdById = userId`,
   * siempre AND con `gate.visibility`). Sin usuario (soporte) no devuelve nada.
   */
  mineOnly?: boolean;
  /** Filter by kind. When omitted, returns EXERCISE only (the default
   * library). Pass `MANUAL_THERAPY` for the maniobras page, or `"all"`
   * for the unified picker used in session modals. */
  kind?: ExerciseKind | "all";
  /** Planes P2 (S13x): slug de un tag `DISCIPLINE` (`kinesiologia` /
   * `osteopatia`, ver `DISCIPLINE_TAG_SLUGS`). Devuelve los ejercicios con ese
   * tag **o** sin ninguno de los dos (los genéricos sirven para ambas
   * disciplinas). Un slug que no es un tag DISCIPLINE existente no filtra. */
  disciplineSlug?: string;
};

/**
 * Kinds de tag que un consultorio puede crear en la tabla GLOBAL `Tag` (S13x):
 * los que usa la UI de la biblioteca (`ensureTag` → GOAL, auto-tags de
 * `createExercise` → MUSCLE_GROUP / EQUIPMENT). Afuera quedan DISCIPLINE (lo
 * curan M1 / Plataforma: filtra la biblioteca de todos) y los de diagnóstico
 * (ZONE, SYMPTOM, …), que alimentan el wizard de todos los consultorios.
 */
export const TENANT_CREATABLE_TAG_KINDS = ["GOAL", "MUSCLE_GROUP", "EQUIPMENT"] as const satisfies readonly TagKind[];

/**
 * Slugs reservados: los de los tags DISCIPLINE del catálogo global. Si un
 * consultorio creara "Kinesiología" como GOAL antes de M1, el INSERT del tag de
 * disciplina chocaba con el slug; y si ya existe, el upsert sin update lo
 * vincularía como disciplina desde un campo de texto libre.
 */
export function isReservedTagSlug(slug: string): boolean {
  return (Object.values(DISCIPLINE_TAG_SLUGS) as string[]).includes(slug);
}

export type FilterFacets = {
  muscleGroups: string[];
  equipment: string[];
  difficulties: number[];
  conditions: { slug: string; name: string }[];
};

import "server-only";
/**
 * ES4 S24e · «Ejercicios» del portal: lectura de los ejercicios del plan del paciente, por allowlist.
 *
 * Por qué así (brief ES4 §4 S24e y §6):
 *   - Canal `prismaService` (BYPASSRLS, sin Actor): la ÚNICA barrera es el par `tenantId` + `patientId` que viene de
 *     `requirePortalPatient` (vínculo por userId). Toda query lleva los dos; nunca un id que mande el cliente.
 *   - Plan mostrado = el mismo que el resto del portal (ES4-D5): el ACTIVE más reciente por `startDate`, con
 *     `createdAt` e `id` de desempate. Además sin archivar: un plan archivado no es «tu plan».
 *   - Solo sesiones vivas (`archivedAt: null`: archivar una sesión no renumera, pero la sesión ya no es parte del plan)
 *     y solo `kind = EXERCISE`: las maniobras (`MANUAL_THERAPY`) las hace el profesional, no son tarea para la casa, y
 *     su nombre describe el tratamiento.
 *   - `select` explícito, nunca `include`: no viajan `Session.notes`, `SessionExercise.notes` (notas del kine),
 *     `TreatmentProgram.notes`, precios ni el `videoUrl` crudo (puede ser cualquier link que pegó el profesional).
 *   - Media (ES4-D6):
 *       · ejercicio GLOBAL (Plataforma) → su primera media firmada por `signExerciseMedia(id, { ttlSeconds: 600 })`
 *         (10 min: la página es `force-dynamic`, cada visita firma de nuevo; una URL que se filtra vence rápido);
 *       · ejercicio PROPIO del consultorio → no tiene media subida (la carga es de Plataforma y `signExerciseMedia`
 *         solo firma globales): solo su `videoUrl` si es YouTube, como embed nocookie;
 *       · cualquier otra cosa (otro link, ejercicio de un tercer consultorio, firma fallida) → `null`.
 *     La firma NO decide si el paciente puede ver el ejercicio (lo dice el propio `signExerciseMedia`): lo decide este
 *     módulo, que solo resuelve media de ejercicios que están en una sesión viva del plan mostrado.
 *   - F1 (EJ-PORT, C-EJ1/C-EJ4/C-EJ11): cada ejercicio trae su GALERÍA completa (`gallery`) y `media` pasa a ser
 *     solo el VIDEO, que va como bloque aparte debajo de la galería (la misma regla que fijó EJ-K para
 *     `PortalSharedExerciseDTO`):
 *       · propio → todas sus `ExerciseImage` por `position`, firmadas con la superficie `portal` (600 s) por el
 *         firmador de EJ-IMG (`listSignedExerciseImagesByExercise`: una lectura por request, `where: { tenantId }` a
 *         mano y prefijo de la clave re-chequeado); video = su YouTube, como antes;
 *       · global → todas sus `ExerciseMedia` de imagen (IMAGE/GIF) por orden (ya sin `take: 1`); video = el primer
 *         VIDEO/YOUTUBE por orden y, sin ninguno (o con la firma caída), el YouTube de la ficha.
 *     Los compartidos suman peso y descanso de la prescripción (C-EJ5). Sin cambios de permisos (C-PP5).
 */
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { signExerciseMedia, youtubeId } from "@/lib/exercise-media-internal";
import type { PortalExerciseDTO, PortalExercisesDTO } from "@/lib/portal-exercises-types";
import type { ExerciseMediaType, Prisma } from "@prisma/client";
import { toPortalSharedExerciseDTO, type PortalSharedExerciseDTO } from "@/lib/exercise-share-types";
import { EXERCISE_IMAGE_SIGN_TTL, toGalleryImage, type GalleryImage } from "@/lib/exercise-images-types";
import { listSignedExerciseImagesByExercise } from "@/lib/exercise-images-internal";
import { getTenantModulesById } from "@/lib/tenant-entitlements-internal";
import type { TenantModule } from "@/lib/tenant-modules";
import { PORTAL_PROGRAM_ORDER, PORTAL_PROGRAM_WHERE } from "@/lib/plan-predicates";
import { planSessionOrdinals } from "@/lib/plan-display";

/** El par que sale de `requirePortalPatient` (PortalPatientRef). */
export type PortalExercisesScope = { tenantId: string; patientId: string };

/** TTL de las URLs firmadas del portal (brief §4 S24e; = `EXERCISE_IMAGE_SIGN_TTL.portal` de F1, C-EJ4). */
export const PORTAL_MEDIA_TTL_SECONDS = EXERCISE_IMAGE_SIGN_TTL.portal;

type PortalMedia = PortalExerciseDTO["media"];

/**
 * F1: el 4:5 nominal del marco de la galería, para las imágenes GLOBALES (`ExerciseMedia` no guarda medidas). Las de
 * un propio llevan las de su fila. Solo reservan el lugar (sin salto de layout al cargar).
 */
export const PORTAL_NOMINAL_GALLERY_SIZE = { width: 1080, height: 1350 } as const;

/** Tope de media global leída por ejercicio: el catálogo de Plataforma no tiene CHECK de cantidad, el portal sí. */
const GLOBAL_MEDIA_MAX = 20;

/** Lo mínimo del ejercicio para decidir la media. `videoUrl` se lee acá y no sale nunca en el DTO. */
type ExerciseMediaInput = {
  id: string;
  tenantId: string | null;
  videoUrl: string | null;
  media: { id: string; type: ExerciseMediaType; caption: string | null }[];
};

/** Galerías de los PROPIOS de este consultorio, por id de ejercicio (lo arma `ownGalleries`). */
type OwnGalleries = ReadonlyMap<string, GalleryImage[]>;

/** Galería + video (`media`) de UN ejercicio: lo que se resuelve y firma una vez por request. */
type ExerciseVisuals = { media: PortalMedia; gallery: GalleryImage[] };
const NO_VISUALS: ExerciseVisuals = { media: null, gallery: [] };

const EXERCISE_SELECT = {
  id: true,
  name: true,
  durationSeconds: true,
  instructions: true,
  videoUrl: true,
  tenantId: true,
  // F1: TODA la media por orden (antes `take: 1`): las imágenes arman la galería y el primer video va aparte.
  media: {
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    take: GLOBAL_MEDIA_MAX,
    select: { id: true, type: true, caption: true },
  },
} satisfies Prisma.ExerciseSelect;

/** Plan que ve el paciente (ES4-D5). Una sola fuente para el listado y para la resolución de media. */
function currentProgramArgs(scope: PortalExercisesScope) {
  return {
    // ES4-Z (B4): el MISMO plan que «Tu plan» (`PORTAL_PROGRAM_WHERE`: ACTIVE, vivo y vinculado) y el mismo orden.
    where: { AND: [{ patientId: scope.patientId, tenantId: scope.tenantId }, PORTAL_PROGRAM_WHERE] },
    orderBy: PORTAL_PROGRAM_ORDER,
  } satisfies Prisma.TreatmentProgramFindFirstArgs;
}

/** Los ids de YouTube son `[A-Za-z0-9_-]`: cualquier otra cosa no se interpola en la URL del iframe. */
const YT_ID = /^[A-Za-z0-9_-]{6,32}$/;

function youtubeEmbed(url: string | null): PortalMedia {
  if (!url) return null;
  const id = youtubeId(url);
  return id && YT_ID.test(id) ? { kind: "youtube", url: `https://www.youtube-nocookie.com/embed/${id}` } : null;
}

const KIND_OF: Record<ExerciseMediaType, "image" | "video" | "youtube"> = {
  IMAGE: "image",
  GIF: "image",
  VIDEO: "video",
  YOUTUBE: "youtube",
};

/**
 * Galerías de los ejercicios PROPIOS de este consultorio que aparecen en la respuesta, en UNA lectura (C-EJ4: el
 * firmador de EJ-IMG con `where: { tenantId }` a mano, clave sacada de la fila y prefijo re-chequeado; superficie
 * `portal` = 600 s). Los ids de ejercicios salen de la query del caller (sesiones vivas del plan o compartidos vivos),
 * nunca del cliente. Una firma caída saca esa imagen y deja las demás (mejor una galería corta que ninguna).
 * `toGalleryImage` copia campo a campo: el id y la posición de la imagen no viajan al portal.
 */
async function ownGalleries(
  tenantId: string,
  exercises: readonly { id: string; tenantId: string | null }[],
): Promise<OwnGalleries> {
  const ids = exercises.filter((e) => e.tenantId === tenantId).map((e) => e.id);
  if (ids.length === 0) return new Map();
  const byExercise = await listSignedExerciseImagesByExercise(tenantId, ids, "portal");
  return new Map([...byExercise].map(([id, imgs]) => [id, imgs.map(toGalleryImage)]));
}

/**
 * Galería y video (`media`) de un ejercicio que YA se sabe visible para el paciente (lo decide la query del caller).
 *   - Global: cada media se firma una vez (`signExerciseMedia`, que exige ejercicio global), en paralelo; las IMAGE/GIF
 *     arman la galería en orden; el primer VIDEO/YOUTUBE es el video y, sin ninguno (o con su firma caída), el YouTube
 *     de la ficha. Una imagen con la firma caída sale de la galería y deja las demás.
 *   - Propio de este consultorio: galería = sus `ExerciseImage`; video = su YouTube (como antes de F1).
 *   - Propio de un TERCER consultorio en una sesión de este (no debería existir: el picker valida el tenant): nada.
 * Antes de F1 `media` era «la primera media por orden» (podía ser una imagen). Ahora las imágenes son la galería y
 * `media` es solo el video: así no se pinta dos veces la misma imagen (miniatura y galería) y la regla es la misma que
 * la del compartido (`toPortalSharedExerciseDTO`, EJ-K).
 */
async function visualsFor(ex: ExerciseMediaInput, tenantId: string, own: OwnGalleries): Promise<ExerciseVisuals> {
  if (ex.tenantId === null) {
    const signed = await Promise.all(
      ex.media.map(async (m) => ({ m, url: await signExerciseMedia(m.id, { ttlSeconds: PORTAL_MEDIA_TTL_SECONDS }) })),
    );
    const gallery: GalleryImage[] = [];
    let media: PortalMedia = null;
    for (const { m, url } of signed) {
      if (!url) continue;
      const kind = KIND_OF[m.type];
      if (kind === "image") gallery.push({ url, ...PORTAL_NOMINAL_GALLERY_SIZE, caption: m.caption });
      else if (!media) media = { kind, url };
    }
    return { media: media ?? youtubeEmbed(ex.videoUrl), gallery };
  }
  if (ex.tenantId !== tenantId) return NO_VISUALS;
  return { media: youtubeEmbed(ex.videoUrl), gallery: own.get(ex.id) ?? [] };
}

/** Solo el video (`resolvePortalExerciseMedia`): un propio no necesita sus imágenes para eso. */
async function mediaFor(ex: ExerciseMediaInput, tenantId: string): Promise<PortalMedia> {
  return (await visualsFor(ex, tenantId, new Map())).media;
}

/**
 * Ejercicios del plan del paciente, agrupados por sesión viva (orden por `index`, ejercicios por `order`).
 * `null` si no hay plan ACTIVE o si ninguna sesión viva tiene ejercicios (la página muestra el vacío).
 * NO mira módulos: el gate (`planes` ∧ `ejercicios`) lo hace `lib/portal-exercises.ts` antes de llamar.
 */
export async function loadPortalExercises(scope: PortalExercisesScope): Promise<PortalExercisesDTO> {
  const program = await prisma.treatmentProgram.findFirst({
    ...currentProgramArgs(scope),
    select: {
      title: true,
      sessions: {
        where: { archivedAt: null },
        orderBy: { index: "asc" },
        select: {
          id: true,
          index: true,
          scheduledFor: true,
          archivedAt: true,
          exercises: {
            where: { exercise: { kind: "EXERCISE" } },
            orderBy: { order: "asc" },
            select: { sets: true, reps: true, exercise: { select: EXERCISE_SELECT } },
          },
        },
      },
    },
  });
  if (!program) return null;

  // El mismo ejercicio suele repetirse en todas las sesiones: se resuelve (y se firma) una vez por request.
  const own = await ownGalleries(scope.tenantId, program.sessions.flatMap((s) => s.exercises.map((se) => se.exercise)));
  const mediaCache = new Map<string, Promise<ExerciseVisuals>>();
  const mediaOnce = (ex: ExerciseMediaInput) => {
    let p = mediaCache.get(ex.id);
    if (!p) {
      p = visualsFor(ex, scope.tenantId, own);
      mediaCache.set(ex.id, p);
    }
    return p;
  };

  // ES4-Z (b3): «Sesión n de N» con el MISMO ordinal por fecha que «Tu plan» (M13, `planSessionOrdinals`). El `index`
  // es fijo y no se renumera: mostrarlo daba «Sesión 4» acá y «Sesión 3 de 10» en el inicio para la misma sesión.
  const ordinals = planSessionOrdinals(program.sessions);
  const totalSessions = ordinals.size;
  const sessions = await Promise.all(
    program.sessions
      .filter((s) => s.exercises.length > 0)
      .sort((a, b) => (ordinals.get(a.id) ?? a.index) - (ordinals.get(b.id) ?? b.index))
      .map(async (s) => ({
        index: s.index,
        ordinal: ordinals.get(s.id) ?? s.index,
        date: s.scheduledFor.toISOString(),
        exercises: await Promise.all(
          s.exercises.map(async (se): Promise<PortalExerciseDTO> => {
            const v = await mediaOnce(se.exercise);
            // Peso y descanso del plan quedan para F1b (D-EJ-8): `SessionExercise` no los tiene.
            return {
              name: se.exercise.name,
              sets: se.sets,
              reps: se.reps,
              durationSeconds: se.exercise.durationSeconds,
              instructions: se.exercise.instructions,
              media: v.media,
              gallery: v.gallery,
            };
          }),
        ),
      })),
  );
  if (sessions.length === 0) return null;
  return { programTitle: program.title, totalSessions, sessions };
}

/**
 * Media de UN ejercicio, solo si está en una sesión viva del plan que ve el paciente (como `kind = EXERCISE`).
 * Fuera de eso → `null`: un ejercicio del catálogo, de otro plan o de otro paciente no se firma por el portal.
 * Es la misma regla que aplica `loadPortalExercises` (que ya filtra por la query); expuesta para el test y para un
 * futuro visor que pida la media de a una.
 */
export async function resolvePortalExerciseMedia(scope: PortalExercisesScope, exerciseId: string): Promise<PortalMedia> {
  if (typeof exerciseId !== "string" || exerciseId.length === 0) return null;
  const program = await prisma.treatmentProgram.findFirst({ ...currentProgramArgs(scope), select: { id: true } });
  if (!program) return null;
  const row = await prisma.sessionExercise.findFirst({
    where: {
      exerciseId,
      exercise: { kind: "EXERCISE" },
      session: { programId: program.id, archivedAt: null, program: { tenantId: scope.tenantId, patientId: scope.patientId } },
    },
    select: { exercise: { select: EXERCISE_SELECT } },
  });
  return row ? mediaFor(row.exercise, scope.tenantId) : null;
}

// ─── PP-XS (W3, D-PP-19): ejercicios COMPARTIDOS fuera del plan ────────────────────────────────────────────────────

/** Tope de filas por ficha: un listado del portal, no un historial (los revocados no cuentan). */
const PORTAL_SHARED_MAX = 100;

/**
 * Ejercicios que el profesional compartió con el paciente fuera del plan (`PatientExerciseShare`, M27), el más nuevo
 * primero. Mismo canal y misma barrera que `loadPortalExercises`: `prismaService` con el par `tenantId` + `patientId`
 * de `requirePortalPatient`, nunca un id del cliente.
 *
 *   - Gate propio (D-PP-19): solo con el módulo `ejercicios`, y NO pide `planes` (es justamente lo de fuera del plan).
 *     Se chequea acá y no solo en la página porque un consultorio que pierde el módulo no tiene que seguir mostrando
 *     lo compartido antes. `ref.modules` (el de `PortalPatientRef`) evita la lectura del tenant; sin él, se lee.
 *   - Solo vivos (`revokedAt: null`) y con el ejercicio sin archivar y `kind = EXERCISE`: el guard de M27 no toma lock
 *     sobre el ejercicio, así que «el portal no muestra archivados» es la otra mitad (ver `toPortalSharedExerciseDTO`,
 *     que repite el filtro). Una maniobra no puede estar compartida (guard), el filtro de `kind` es defensa.
 *   - DTO por allow-list (`PORTAL_SHARED_EXERCISE_DTO_KEYS`, C-PP6): sin quién compartió, sin ids de ficha ni de
 *     ejercicio. Media con la misma regla y el mismo TTL que los del plan (`mediaFor`), una firma por ejercicio.
 *   - `[]` = la sección no se muestra (`portalSharedExercisesVisible`).
 */
export async function loadPortalSharedExercises(ref: {
  tenantId: string;
  patientId: string;
  modules?: ReadonlySet<TenantModule>;
}): Promise<PortalSharedExerciseDTO[]> {
  const modules = ref.modules ?? (await getTenantModulesById(ref.tenantId));
  if (!modules.has("ejercicios")) return [];
  const rows = await prisma.patientExerciseShare.findMany({
    where: {
      tenantId: ref.tenantId,
      patientId: ref.patientId,
      revokedAt: null,
      exercise: { archivedAt: null, kind: "EXERCISE" },
    },
    orderBy: [{ sharedAt: "desc" }, { id: "desc" }],
    take: PORTAL_SHARED_MAX,
    select: {
      id: true,
      exerciseId: true,
      sets: true,
      reps: true,
      durationSeconds: true,
      frequency: true,
      instructions: true,
      // F1 (C-EJ5): peso y descanso de la prescripción.
      weightGrams: true,
      restSeconds: true,
      // Los pide `ExerciseShareRowLike` (EJ-K); el mapper del portal NO los copia (el código del link no sale al portal).
      publicCode: true,
      publicCodeIssuedAt: true,
      sharedAt: true,
      revokedAt: true,
      updatedAt: true,
      exercise: {
        select: {
          ...EXERCISE_SELECT,
          archivedAt: true,
          defaultSets: true,
          defaultReps: true,
        },
      },
    },
  });
  const own = await ownGalleries(ref.tenantId, rows.map((r) => r.exercise));
  const mediaCache = new Map<string, Promise<ExerciseVisuals>>();
  const out = await Promise.all(
    rows.map(async (r) => {
      let visuals = mediaCache.get(r.exercise.id);
      if (!visuals) {
        visuals = visualsFor(r.exercise, ref.tenantId, own);
        mediaCache.set(r.exercise.id, visuals);
      }
      const v = await visuals;
      // Peso y descanso los copia el mapper tal como se guardaron (sin caer a los defaults: se precargan al compartir).
      return toPortalSharedExerciseDTO(r, v.media, v.gallery);
    }),
  );
  return out.filter((x): x is PortalSharedExerciseDTO => x !== null);
}

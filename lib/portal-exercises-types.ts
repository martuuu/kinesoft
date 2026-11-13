/**
 * P4-C (ES4, brief §3.5): DTO de «Ejercicios» del portal (sección gateada por `planes` ∧ `ejercicios`, ver
 * `lib/portal-nav.ts`). Tipos puros. Solo lo que el paciente necesita para hacer el ejercicio en su casa: nada de notas
 * del profesional ni datos del plan más allá del título.
 */
import type { GalleryImage } from "@/lib/exercise-images-types";

export type PortalExerciseDTO = {
  name: string;
  sets: number;
  reps: number;
  durationSeconds: number | null;
  instructions: string | null;
  /**
   * F1 (EJ-PORT, C-EJ11): el VIDEO del ejercicio, que va como bloque aparte debajo de la galería: el primer VIDEO o
   * YOUTUBE subido del global, o el YouTube de la ficha (nocookie). Desde F1 nunca es `image` (las imágenes van en
   * `gallery`); el tipo conserva `image` para no romper a los consumidores de antes. Misma regla que
   * `PortalSharedExerciseDTO.media` (EJ-K: «con galería, `media` queda para el video»).
   */
  media: { kind: "image" | "video" | "youtube"; url: string } | null;
  /**
   * F1 (EJ-PORT): TODAS las imágenes del ejercicio en orden, firmadas a 600 s (C-EJ4). `[]` = sin galería.
   *   - Propio (`ExerciseImage`): por `position`, con las medidas reales de la fila.
   *   - Global (`ExerciseMedia` IMAGE/GIF): por `order`; la tabla no guarda medidas → el 4:5 nominal del marco
   *     (`PORTAL_NOMINAL_GALLERY_SIZE`), que solo reserva el lugar.
   */
  gallery: GalleryImage[];
};

/** `null` = no hay plan activo con ejercicios (la página muestra el vacío, no un error). */
export type PortalExercisesDTO = {
  programTitle: string;
  /** Sesiones vivas del plan (la N de «Sesión n de N»), tengan o no ejercicios. */
  totalSessions: number;
  sessions: {
    index: number;
    /** Ordinal por fecha entre las sesiones vivas (M13): el mismo número que «Tu plan». */
    ordinal: number;
    /** ISO 8601. */ date: string;
    exercises: PortalExerciseDTO[];
  }[];
} | null;

/**
 * S24e: lo que necesita la página `/portal/c/[slug]/ejercicios` (resultado de `getPortalExercisesView`). Agregado al
 * contrato de P4-C (no cambia los dos tipos de arriba).
 *   - `signedOut`: sin sesión verificada → la página ofrece entrar;
 *   - `notFound`: sin ficha vinculada en ese consultorio, staff, o el consultorio no tiene `planes` ∧ `ejercicios` →
 *     404. `movedSlug` = slug vigente si el slug es un alias viejo y el paciente SÍ está vinculado allá (308);
 *   - `ok`: `data` puede ser `null` (sin plan activo con ejercicios) → vacío, no error.
 */
export type PortalExercisesView =
  | { kind: "signedOut" }
  | { kind: "notFound"; movedSlug: string | null }
  | {
      kind: "ok";
      tenantName: string;
      vertical: import("@prisma/client").TenantVertical;
      /** ES4 P4.Z (handoff S24d): secciones de la ficha, para montar `<PortalTabs>` sin otra lectura. */
      sections: import("@/lib/portal-nav").PortalSection[];
      data: PortalExercisesDTO;
      /**
       * PP-XS (W3, D-PP-19): compartidos fuera del plan (`loadPortalSharedExercises`). Opcional hasta que el dueño de
       * `lib/portal-exercises.ts` lo llene (handoff H-XS-1); `[]`/ausente = no se pinta la sección.
       */
      shared?: import("@/lib/exercise-share-types").PortalSharedExerciseDTO[];
    };

/**
 * PP-XS (W3, D-PP-19): ejercicios compartidos FUERA del plan (`loadPortalSharedExercises` en
 * `lib/portal-exercises-internal.ts`). El contrato vive en `lib/exercise-share-types.ts` (K-ACC); se re-exporta acá
 * para que la página de «Ejercicios» del portal importe los dos DTO de un solo lugar. `[]` = no se muestra la sección.
 */
export type { PortalSharedExerciseDTO } from "@/lib/exercise-share-types";

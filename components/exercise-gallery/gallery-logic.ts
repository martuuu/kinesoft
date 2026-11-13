/**
 * F1 EJ-GAL · lógica pura de la galería (sin React ni DOM: la cubre `tests/unit/ej-gal-gallery.test.tsx`).
 *
 * Por qué no se usan `galleryAlt` / `gallerySlideLabel` de `lib/exercise-images-types.ts` (EJ-K), que dicen lo mismo:
 * ese módulo también define los esquemas zod de las actions a nivel de módulo, y un import de VALOR desde la galería
 * metería zod entero (~13 kB gz) en el portal y en el link público, donde C-EJ10 da ≤ 2 kB gz. De ese módulo la galería
 * importa solo el TIPO `GalleryImage`. Las reglas son las mismas (C-EJ11) y el test las fija igual que las de EJ-K.
 */

/**
 * C-EJ11: `alt` = el explícito, si no el epígrafe, si no «{ejercicio}, paso n» (n desde 1). El epígrafe ya llega
 * normalizado (zod de EJ-K colapsa espacios y guarda null en vez de vacío); acá alcanza con `trim` para no gastar bytes
 * de la isla en repetir esa normalización.
 */
export const altFor = (img: { caption?: string | null; alt?: string | null }, exerciseName: string, index: number) =>
  img.alt?.trim() || img.caption?.trim() || `${exerciseName}, paso ${index + 1}`;

/** C-EJ11: `aria-label` de cada slide, la píldora visible y el anuncio del lector de pantalla. */
export const stepLabel = (index: number, total: number) => `Paso ${index + 1} de ${total}`;

/**
 * DEC-GAL (decisión 6, ZF2-H2): ¿la flecha `dir` (−1 anterior, +1 siguiente) está apagada estando en el paso `at` de
 * `total`? En la primera foto «anterior» y en la última «siguiente» no hay a dónde ir: se atenúan con `aria-disabled`
 * (ver gallery.tsx). Una sola regla para la tira y el lightbox; la fija [DEC-GAL1].
 */
export const arrowOff = (at: number, dir: number, total: number) => at + dir < 0 || at + dir >= total;

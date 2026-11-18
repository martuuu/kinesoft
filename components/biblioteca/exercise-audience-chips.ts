/**
 * CF6a · EJP-U2 (C-EJP13, ADR-053; D-CF6-A18 y A19): piezas PURAS de la biblioteca de ejercicios y de maniobras.
 *
 * Sin "use client" ni `server-only` a propósito: las usan la grilla (`biblioteca-client.tsx`, cliente) y el detalle
 * (`app/(app)/biblioteca/[slug]/page.tsx`, Server Component) con la MISMA regla, y una función exportada desde un
 * archivo "use client" no se puede llamar desde el server (sería una referencia de cliente).
 */
import { EXERCISE_AUDIENCE_LABEL, type ExerciseAudience } from "@/lib/exercise-audience";

/**
 * Autor de un «Solo yo» ajeno que ya no tiene membresía en el consultorio (`authorName` null). Mismo texto que
 * `PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR` de `lib/plan-templates-types.ts` (lo fija `[CF6-EJP-U2-1]`): no se importa de
 * ahí porque ese módulo trae zod y los tipos de planes, y acá solo hace falta el texto.
 */
export const EXERCISE_PRIVATE_ORPHAN_AUTHOR = "alguien que ya no está";

export type ExerciseOwnershipChip = {
  key: "catalog" | "mine" | "clinic" | "audience" | "author";
  label: string;
  tone: "soft" | "sky";
  outline: boolean;
};

/** Lo que los chips necesitan de la fila (`ExerciseRow` de la lista o el resultado de `getExercise`). */
export type ExerciseOwnershipInput = {
  isPrivate: boolean;
  isMine: boolean;
  audience: ExerciseAudience;
  authorName: string | null;
};

/**
 * C-EJP13 · chips de la tarjeta (y del detalle):
 *   - global de Plataforma → «Catálogo» (no tiene audiencia; M37 le prohíbe `AUTHOR`);
 *   - propio creado por el viewer → «Mío», más «Solo yo» si es `AUTHOR`;
 *   - propio de otro (o sin autor) y de todo el consultorio → «Del consultorio»;
 *   - «Solo yo» de otro → UN solo chip «Creado por <nombre>». Un `AUTHOR` ajeno solo llega a Titular y Co-titular
 *     (C-EJP2); `authorName` null = el autor ya no tiene membresía (huérfano).
 * CF6d · ZB-4 de CF6a (decisión de Martin del 18-nov, reemplaza EJP-U2-D1): antes el ajeno llevaba «Del consultorio» +
 * «Privado de X». Dos chips para una sola idea, y «Del consultorio» chocaba con que justamente NO es para todo el
 * consultorio; «privado» sonaba a que el Titular no debía verlo. Las plantillas y los errores para quien NO lo ve
 * (`privateOf`, C-EJP8 / C-EJP14) siguen diciendo «Privado de X»: ahí sí es lo que no se puede abrir.
 */
export function exerciseOwnershipChips(ex: ExerciseOwnershipInput): ExerciseOwnershipChip[] {
  if (!ex.isPrivate) return [{ key: "catalog", label: "Catálogo", tone: "soft", outline: false }];
  if (ex.isMine) {
    const mine: ExerciseOwnershipChip[] = [{ key: "mine", label: "Mío", tone: "sky", outline: false }];
    if (ex.audience === "AUTHOR") mine.push({ key: "audience", label: EXERCISE_AUDIENCE_LABEL.AUTHOR, tone: "sky", outline: true });
    return mine;
  }
  if (ex.audience === "AUTHOR") {
    const author = ex.authorName?.trim() || EXERCISE_PRIVATE_ORPHAN_AUTHOR;
    return [{ key: "author", label: `Creado por ${author}`, tone: "soft", outline: true }];
  }
  return [{ key: "clinic", label: "Del consultorio", tone: "soft", outline: true }];
}

/** Filtros de la URL de /biblioteca y /terapia-manual (los mismos nombres que leen las dos páginas). */
export type BibliotecaActiveFilters = {
  q?: string;
  difficulty?: number;
  muscleGroup?: string;
  equipment?: string;
  conditionSlug?: string;
  favouritesOnly?: boolean;
  /** «Del consultorio» (`?priv=1`): todos los propios que el viewer ve. */
  privateOnly?: boolean;
  /** CF6a · D-CF6-A19, «Mis ejercicios» / «Mis maniobras» (`?mine=1`): los propios que creó el viewer. */
  mineOnly?: boolean;
};

/** Query string de los filtros activos (sin `?`). Puro para testear qué llega a la URL. */
export function bibliotecaSearch(f: BibliotecaActiveFilters): string {
  const sp = new URLSearchParams();
  if (f.q) sp.set("q", f.q);
  if (f.difficulty != null) sp.set("difficulty", String(f.difficulty));
  if (f.muscleGroup) sp.set("muscle", f.muscleGroup);
  if (f.equipment) sp.set("equipment", f.equipment);
  if (f.conditionSlug) sp.set("condition", f.conditionSlug);
  if (f.favouritesOnly) sp.set("favs", "1");
  if (f.mineOnly) sp.set("mine", "1");
  if (f.privateOnly) sp.set("priv", "1");
  return sp.toString();
}

/** Lo que las dos páginas leen de la URL (`?mine=1`, `?priv=1`, …). */
export type BibliotecaSearchParams = {
  q?: string;
  difficulty?: string;
  muscle?: string;
  equipment?: string;
  condition?: string;
  favs?: string;
  priv?: string;
  mine?: string;
};

/** Inverso de `bibliotecaSearch`: los filtros que las páginas pasan a `listExercises` y al cliente. */
export function bibliotecaFiltersFrom(sp: BibliotecaSearchParams): BibliotecaActiveFilters {
  return {
    q: sp.q,
    difficulty: sp.difficulty ? Number(sp.difficulty) : undefined,
    muscleGroup: sp.muscle,
    equipment: sp.equipment,
    conditionSlug: sp.condition,
    favouritesOnly: sp.favs === "1",
    privateOnly: sp.priv === "1",
    mineOnly: sp.mine === "1",
  };
}

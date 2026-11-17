import { canCreateOwnExercises, listAllTags, listExercises, loadFilterFacets } from "@/lib/exercises";
import { gatingForActor } from "@/lib/plan-gating";
import { getActor } from "@/lib/session";
import { BibliotecaClient } from "@/components/biblioteca/biblioteca-client";
import { moduleWall } from "@/lib/module-wall";
import { clinicalSurfaceAllowed } from "@/lib/clinical-wall";
import { bibliotecaFiltersFrom, type BibliotecaSearchParams } from "@/components/biblioteca/exercise-audience-chips";

export const metadata = { title: "Biblioteca" };
export const dynamic = "force-dynamic";

// CF6a · EJP-U2: los parámetros (`?mine=1` = «Mis ejercicios», `?priv=1` = «Del consultorio») y su lectura viven en
// `exercise-audience-chips.ts`, compartidos con /terapia-manual y con el cliente que los escribe (`bibliotecaSearch`).
type SP = BibliotecaSearchParams;

export default async function BibliotecaPage({ searchParams }: { searchParams: SP }) {
  // VX-Z (B1): el layout y la página se renderizan EN PARALELO; sin el módulo, el layout muestra el muro o redirige,
  // pero la página igual corría sus queries (y `assertModule` tiraba). Mismo veredicto que el layout (actor cacheado).
  if ((await moduleWall("ejercicios")) !== "ok") return null;
  // CF-NAV: mismo veredicto que el layout (sin `clinical.read` → /dashboard), antes de cualquier query.
  if (!(await clinicalSurfaceAllowed())) return null;
  const filters = bibliotecaFiltersFrom(searchParams);
  const [items, facets, tags, gate, actor, canCreateOwn] = await Promise.all([
    listExercises(filters),
    loadFilterFacets(),
    listAllTags(),
    gatingForActor(),
    getActor(),
    // DEC-MIN (decisión 3): mismo gate de rol que el alta en el server; la Secretaria no ve «Nuevo ejercicio».
    canCreateOwnExercises(),
  ]);
  return (
    <BibliotecaClient
      items={items}
      facets={facets}
      active={filters}
      tags={tags}
      capabilities={{
        plan: gate.plan,
        canFavourite: gate.canFavourite,
        hasFullCatalog: gate.hasFullCatalog,
        canCreateOwn,
        // D-CF6-A19: «Mis ejercicios» solo para quien puede ser autor (0 sentencias: el viewer ya viene en el gate).
        canAuthor: gate.viewer.userId !== null,
      }}
      // Superadmins edit catalog items in place (same drawer as Plataforma).
      isPlatformAdmin={actor.isPlatformAdmin}
    />
  );
}

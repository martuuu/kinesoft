import { getTenantTeamForPlatform } from "@/lib/platform-team-read";
import { loadTenantDetail } from "@/components/plataforma/tenants/load-detail";
import { PlatformTeamPanel } from "@/components/plataforma/team/team-panel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Equipo · Consultorio · Plataforma" };

/**
 * /plataforma/consultorios/[id]/equipo (BO3-C). Pestaña «Equipo» del detalle: se renderiza dentro del layout con
 * pestañas de `[id]` (BO3-B). Las dos lecturas re-chequean superadmin por su cuenta (`requirePlatformAdmin`) y
 * devuelven null para un id inexistente → 404. El detalle se lee solo por la vertical (que `roleLabel` recibe;
 * desde CF4 el profesional es «Profesional» en todas), que el DTO del equipo no trae; va por `loadTenantDetail` (React `cache`), así reusa
 * la lectura que ya hizo el layout de `[id]` en el mismo request en vez de repetir la query.
 */
export default async function PlataformaConsultorioEquipoPage({ params }: { params: { id: string } }) {
  const [team, detail] = await Promise.all([getTenantTeamForPlatform(params.id), loadTenantDetail(params.id)]);
  // [GA LOAD-SKL] Sin `notFound()` acá: el 404 lo da `[id]/layout.tsx` con la misma condición (id mal formado o
  // consultorio inexistente; sin superadmin, `requirePlatformAdmin` tira). Ese layout NO queda fuera de un Suspense: lo
  // envuelven `consultorios/loading.tsx` y `plataforma/loading.tsx`, así que un id inválido responde su 404 dentro del
  // stream, como ya pasaba antes de `[id]/loading.tsx`. Lo que no se suma es un segundo `notFound()` bajo el Suspense
  // nuevo de `[id]/loading.tsx` (el patrón de React #310, AUDIT EJP-E2E-H1): `null` deja que mande el del layout.
  if (!team || !detail) return null;
  return <PlatformTeamPanel team={team} vertical={detail.vertical} />;
}

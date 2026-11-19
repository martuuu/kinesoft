import { loadTenantDetail } from "@/components/plataforma/tenants/load-detail";
import { getTenantTeamForPlatform } from "@/lib/platform-team-read";
import { TenantSummaryView } from "@/components/plataforma/tenants/tenant-detail";

export const dynamic = "force-dynamic";
export const metadata = { title: "Consultorio · Plataforma" };

/**
 * /plataforma/consultorios/[id] — pestaña «Resumen» (BO3-B; antes, EV0 · EV-P3, era la página entera). El header y
 * las pestañas los pone `layout.tsx`. El cupo usado sale de `getTenantTeamForPlatform` (BO2-B): solo se toman los
 * `seats`; los miembros los muestra la pestaña Equipo.
 */
export default async function PlataformaConsultorioPage({ params }: { params: { id: string } }) {
  const [detail, team] = await Promise.all([loadTenantDetail(params.id), getTenantTeamForPlatform(params.id)]);
  // [GA LOAD-SKL] Sin `notFound()` acá: el 404 lo da `[id]/layout.tsx` con la misma condición (id mal formado o
  // consultorio inexistente; sin superadmin, `requirePlatformAdmin` tira). Ese layout NO queda fuera de un Suspense: lo
  // envuelven `consultorios/loading.tsx` y `plataforma/loading.tsx`, así que un id inválido responde su 404 dentro del
  // stream, como ya pasaba antes de `[id]/loading.tsx`. Lo que no se suma es un segundo `notFound()` bajo el Suspense
  // nuevo de `[id]/loading.tsx` (el patrón de React #310, AUDIT EJP-E2E-H1): `null` deja que mande el del layout.
  if (!detail) return null;
  return <TenantSummaryView detail={detail} seats={team?.seats ?? null} />;
}

import { getPlatformTenantActivity } from "@/lib/platform-tenants-read";
import { TenantActivityView } from "@/components/plataforma/tenants/tenant-activity";

export const dynamic = "force-dynamic";
export const metadata = { title: "Actividad · Consultorio · Plataforma" };

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * /plataforma/consultorios/[id]/actividad — eventos `platform.*` del consultorio, paginados con `?cursor=` (BO3-B).
 * `getPlatformTenantActivity` re-chequea superadmin y descarta un cursor ajeno o mal formado (arranca de cero).
 */
export default async function ConsultorioActividadPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: SearchParams;
}) {
  const raw = searchParams.cursor;
  const cursor = (Array.isArray(raw) ? raw[0] : raw) ?? null;
  const page = await getPlatformTenantActivity(params.id, cursor);
  // [GA LOAD-SKL] Sin `notFound()` acá: el 404 lo da `[id]/layout.tsx` con la misma condición (id mal formado o
  // consultorio inexistente; sin superadmin, `requirePlatformAdmin` tira). Ese layout NO queda fuera de un Suspense: lo
  // envuelven `consultorios/loading.tsx` y `plataforma/loading.tsx`, así que un id inválido responde su 404 dentro del
  // stream, como ya pasaba antes de `[id]/loading.tsx`. Lo que no se suma es un segundo `notFound()` bajo el Suspense
  // nuevo de `[id]/loading.tsx` (el patrón de React #310, AUDIT EJP-E2E-H1): `null` deja que mande el del layout.
  if (!page) return null;
  return <TenantActivityView tenantId={params.id} page={page} fromStart={!cursor} />;
}

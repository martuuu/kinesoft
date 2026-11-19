import { loadTenantDetail } from "@/components/plataforma/tenants/load-detail";
import { TenantLifecyclePanel } from "@/components/plataforma/tenants/tenant-lifecycle";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ciclo de vida · Consultorio · Plataforma" };

/** /plataforma/consultorios/[id]/ciclo-de-vida — suspender, dar de baja, reactivar, slug y fin del alta (BO3-B). */
export default async function ConsultorioCicloDeVidaPage({ params }: { params: { id: string } }) {
  const detail = await loadTenantDetail(params.id);
  // [GA LOAD-SKL] Sin `notFound()` acá: el 404 lo da `[id]/layout.tsx` con la misma condición (id mal formado o
  // consultorio inexistente; sin superadmin, `requirePlatformAdmin` tira). Ese layout NO queda fuera de un Suspense: lo
  // envuelven `consultorios/loading.tsx` y `plataforma/loading.tsx`, así que un id inválido responde su 404 dentro del
  // stream, como ya pasaba antes de `[id]/loading.tsx`. Lo que no se suma es un segundo `notFound()` bajo el Suspense
  // nuevo de `[id]/loading.tsx` (el patrón de React #310, AUDIT EJP-E2E-H1): `null` deja que mande el del layout.
  if (!detail) return null;
  return <TenantLifecyclePanel detail={detail} />;
}

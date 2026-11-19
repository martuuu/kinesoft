import { PageSkeleton, Skel, SkelHeader, SkelRows, SkelTabs } from "@/components/ui/skeleton";

/**
 * [GA LOAD-SKL] Esqueleto de la pestaña de una disciplina de Planes. `planes/loading.tsx` es una grilla de tarjetas;
 * la pestaña es encabezado, pestañas por disciplina, el filtro «Sesiones sin turno» con el buscador y la lista de planes
 * (filas). Al cambiar de disciplina (`[discipline]` cambia) este esqueleto reemplaza solo la página: el layout queda.
 *
 * Seguro con loading: la página ya no tira `notFound()` en el stream (renderiza `WorkspaceNotFound`, como el detalle
 * de la biblioteca) y el redirect por módulo o `clinical.read` lo hace `planes/layout.tsx`, fuera de este Suspense.
 * `[GA-LOAD-SKL1]`.
 */
export default function PlanesDisciplinaLoading() {
  return (
    <PageSkeleton label="Cargando los planes">
      <SkelHeader actions={1} titleW={160} />
      <SkelTabs count={2} />
      <div aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Skel w={210} h={32} r={999} />
        <Skel w={260} h={44} r={10} style={{ maxWidth: "100%" }} />
      </div>
      <SkelRows rows={7} toolbar={false} />
    </PageSkeleton>
  );
}

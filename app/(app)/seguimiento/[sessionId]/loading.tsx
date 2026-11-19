import { PageSkeleton, Skel, SkelCard } from "@/components/ui/skeleton";

/**
 * [GA LOAD-SKL] Esqueleto del detalle de una sesión (la pantalla más pesada de Seguimiento). `seguimiento/loading.tsx`
 * es la lista; el detalle es la ruta (Seguimiento › paciente › sesión) y la grilla de `SessionDetail`: el riel con las
 * sesiones del plan, el centro y las anotaciones (una columna en angosto, como su container query).
 *
 * Seguro con loading: la página ya no tira `notFound()` en el stream (renderiza `WorkspaceNotFound`, como el detalle
 * de la biblioteca) y el redirect por módulo o `clinical.read` lo hace `seguimiento/layout.tsx`, fuera de este
 * Suspense. `[GA-LOAD-SKL1]`.
 */
export default function SesionLoading() {
  return (
    <PageSkeleton label="Cargando la sesión">
      <div aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Skel w={80} h={11} />
        <Skel w={120} h={11} />
        <Skel w={90} h={11} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))", gap: 14, alignItems: "start" }}>
        <SkelCard pad={14}>
          <Skel w="70%" h={14} />
          <Skel w={90} h={20} r={999} />
          {Array.from({ length: 6 }, (_, i) => (
            <Skel key={i} h={34} r={10} />
          ))}
        </SkelCard>
        <SkelCard pad={20}>
          <Skel w={220} h={22} style={{ maxWidth: "100%" }} />
          <Skel w={180} h={12} />
          <Skel h={120} r={12} />
          <Skel w="80%" h={12} />
          <Skel w="60%" h={12} />
          <Skel w={132} h={36} r={999} />
        </SkelCard>
        <SkelCard pad={16}>
          <Skel w={140} h={14} />
          <Skel h={90} r={10} />
          <Skel w="70%" h={12} />
        </SkelCard>
      </div>
    </PageSkeleton>
  );
}

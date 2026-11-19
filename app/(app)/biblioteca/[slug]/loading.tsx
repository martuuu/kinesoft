import { PageSkeleton, Skel, SkelCard, SkelHeader } from "@/components/ui/skeleton";

/**
 * [GA LOAD-SKL] Esqueleto del detalle de un ejercicio. Propio y no el de `biblioteca/loading.tsx` (grilla de tarjetas):
 * al abrir un ejercicio se veía la grilla de la lista y después la ficha, con salto. Misma columna de 820 px que la
 * página: «← volver», encabezado con los chips, las fotos 4:5 y las secciones de texto.
 *
 * Seguro con loading: la página NO tira `notFound()` (renderiza `WorkspaceNotFound`, CF6a ZF2 / EJP-E2E-H1) y sus
 * cortes por módulo o `clinical.read` devuelven `null` (el muro o el redirect los pone el layout, fuera de este
 * Suspense). `[GA-LOAD-SKL1]`.
 */
export default function EjercicioLoading() {
  return (
    // GA TRX-A: la raíz es este `<div>` de ancho máximo, no el `PageSkeleton`; lleva `data-skeleton` para la transición
    // de ruta y la barra de navegación.
    <div data-skeleton="" style={{ maxWidth: 820, margin: "0 auto", width: "100%" }}>
      <PageSkeleton label="Cargando el ejercicio">
        <Skel w={140} h={13} />
        <SkelHeader actions={1} titleW={260} />
        <div aria-hidden="true" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <Skel w={84} h={24} r={999} />
          <Skel w={72} h={24} r={999} />
          <Skel w={96} h={24} r={999} />
        </div>
        <div aria-hidden="true" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 10 }}>
          <Skel h="auto" r={12} style={{ aspectRatio: "4 / 5" }} />
          <Skel h="auto" r={12} style={{ aspectRatio: "4 / 5" }} />
          <Skel h="auto" r={12} style={{ aspectRatio: "4 / 5" }} />
        </div>
        <SkelCard pad={20}>
          <Skel w={160} h={16} />
          <Skel w="92%" h={12} />
          <Skel w="86%" h={12} />
          <Skel w="64%" h={12} />
        </SkelCard>
        <SkelCard pad={20}>
          <Skel w={140} h={16} />
          <Skel w="88%" h={12} />
          <Skel w="70%" h={12} />
        </SkelCard>
      </PageSkeleton>
    </div>
  );
}

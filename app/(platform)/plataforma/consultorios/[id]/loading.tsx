import { PageSkeleton, Skel, SkelCard } from "@/components/ui/skeleton";

/**
 * [GA LOAD-SKL] Esqueleto de las pestañas del detalle de un consultorio (Resumen, Suscripción, Equipo, Ciclo de vida,
 * Actividad, Facturación). Vive DENTRO de `[id]/layout.tsx`: el header con el estado y las pestañas ya está pintado y
 * al cambiar de pestaña solo se reemplaza el contenido. Antes se heredaba `consultorios/loading.tsx` (la LISTA) y al
 * entrar a un consultorio se veían filas y después el detalle. Forma: tarjetas de secciones con pares rótulo · valor.
 *
 * Seguro con loading: el 404 de un id inexistente lo da el layout, que queda fuera de ESTE Suspense pero no de todos
 * (lo envuelven `consultorios/loading.tsx` y `plataforma/loading.tsx`): un id inválido responde dentro del stream, como
 * ya pasaba antes de este esqueleto. Las páginas ya no tiran `notFound()` (devuelven `null` con las mismas
 * condiciones), así no se suma uno bajo este Suspense. `[GA-LOAD-SKL1]`.
 */
export default function ConsultorioLoading() {
  return (
    <PageSkeleton label="Cargando el consultorio">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: 14 }}>
        {[5, 4, 4, 3].map((n, c) => (
          <SkelCard key={c} pad={18}>
            <Skel w={170} h={16} />
            {Array.from({ length: n }, (_, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                <Skel w={110} h={11} />
                <Skel w={`${40 - (i % 3) * 8}%`} h={12} />
              </div>
            ))}
          </SkelCard>
        ))}
      </div>
    </PageSkeleton>
  );
}

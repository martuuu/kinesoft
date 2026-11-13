import { PageSkeleton, SkelCard, SkelHeader, SkelRows, Skel } from "@/components/ui/skeleton";

/**
 * Esqueleto de la vista previa de un lote (BC1 · IMP-UI2b): encabezado, el paso de asignación y la tabla. Mismo molde
 * que `/pacientes` (PF-0c): la página arma 50 filas en el server y tarda lo que tarda la consulta.
 */
export default function ImportBatchLoading() {
  return (
    <PageSkeleton label="Cargando la importación">
      <SkelHeader actions={1} titleW={260} />
      <SkelCard>
        <Skel w={200} h={18} />
        <div style={{ height: 12 }} />
        <Skel h={56} r={12} />
      </SkelCard>
      <SkelRows rows={8} avatar={false} />
    </PageSkeleton>
  );
}

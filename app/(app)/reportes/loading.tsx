import { PageSkeleton, SkelCard, SkelCards, SkelHeader, Skel } from "@/components/ui/skeleton";

/**
 * BC1 · REP-U · esqueleto de /reportes (molde de [PF-0c]): encabezado con «Descargar Excel», la barra de período y los
 * bloques. Server-safe y sin datos. Una vez montada la página, cada bloque tiene su propio esqueleto en su `<Suspense>`
 * (`BlockSkeleton`): este solo cubre el primer click, hasta que llega el encabezado.
 */
export default function ReportesLoading() {
  return (
    <PageSkeleton label="Cargando los reportes">
      <SkelHeader actions={1} titleW={160} />
      <SkelCard pad={14}>
        <Skel w="min(420px, 100%)" h={34} r={999} />
        <Skel w="min(320px, 80%)" h={38} />
      </SkelCard>
      <SkelCards count={3} min={160} h={84} />
      <SkelCard>
        <Skel w={160} h={18} />
        <Skel h={120} r={10} />
      </SkelCard>
    </PageSkeleton>
  );
}

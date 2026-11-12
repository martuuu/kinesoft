import { PortalSkeleton, PortalSkeletonList } from "@/components/portal/ui/skeleton";

/**
 * [PP-UI-TRT] Esqueleto de «Tratamiento»: título, la tarjeta del plan y una lista (ejercicios / documentos). Dentro del
 * layout (marca y barra ya pintadas). Server, sin JS; `PortalSkeletonList` anuncia «Cargando…» una sola vez.
 */
export default function TreatmentLoading() {
  return (
    <div style={{ display: "grid", gap: 18, paddingTop: 8 }} data-loading="tratamiento">
      <PortalSkeleton width="50%" height={30} />
      <PortalSkeleton width="100%" height={180} shape="block" />
      <PortalSkeletonList rows={3} withIcon label="Cargando tu tratamiento…" />
    </div>
  );
}

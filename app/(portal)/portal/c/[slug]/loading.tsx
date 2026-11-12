import { PortalSkeleton, PortalSkeletonList } from "@/components/portal/ui/skeleton";

/**
 * [PP-UI-CLI] Esqueleto del consultorio (prototipo «Inicio · Cargando»): título, la tarjeta grande del próximo turno y
 * una lista. Lo heredan las pantallas del consultorio que no traen el suyo. Va DENTRO del layout (marca y barra ya
 * pintadas): solo el contenido espera. Server, sin JS; `PortalSkeletonList` anuncia «Cargando…» una sola vez.
 */
export default function ClinicLoading() {
  return (
    <div style={{ display: "grid", gap: 18, paddingTop: 8 }}>
      <PortalSkeleton width="55%" height={30} />
      <PortalSkeleton width="100%" height={200} shape="block" />
      <PortalSkeletonList rows={3} label="Cargando tu consultorio…" />
    </div>
  );
}

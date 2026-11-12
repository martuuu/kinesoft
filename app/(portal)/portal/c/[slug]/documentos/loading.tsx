import { PortalSkeleton, PortalSkeletonList } from "@/components/portal/ui/skeleton";

/** [PP-UI-TRT] Esqueleto de «Documentos». Server, sin JS. */
export default function DocumentsLoading() {
  return (
    <div style={{ display: "grid", gap: 18, paddingTop: 8 }}>
      <PortalSkeleton width="45%" height={30} />
      <PortalSkeletonList rows={3} withIcon label="Cargando tus documentos…" />
    </div>
  );
}

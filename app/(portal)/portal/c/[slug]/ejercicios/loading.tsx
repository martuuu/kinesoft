import { PortalSkeleton, PortalSkeletonList } from "@/components/portal/ui/skeleton";

/** [PP-UI-TRT] Esqueleto de «Ejercicios» (por sesión). Server, sin JS. */
export default function ExercisesLoading() {
  return (
    <div style={{ display: "grid", gap: 18, paddingTop: 8 }}>
      <PortalSkeleton width="45%" height={30} />
      <PortalSkeletonList rows={4} withIcon label="Cargando tus ejercicios…" />
    </div>
  );
}

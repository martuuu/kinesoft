import { PortalSkeleton } from "@/components/portal/ui/skeleton";

/** [PP-UI-TRT] Esqueleto del detalle de un ejercicio: la media, el nombre y las indicaciones. Server, sin JS. */
export default function ExerciseLoading() {
  return (
    <div role="status" aria-live="polite" style={{ display: "grid", gap: 16, paddingTop: 8, maxWidth: 720 }}>
      <span className="k-sr-only">Cargando el ejercicio…</span>
      <PortalSkeleton width="100%" height={220} shape="block" />
      <PortalSkeleton width="60%" height={28} />
      <PortalSkeleton width="45%" height={34} shape="pill" />
      <PortalSkeleton width="100%" height={120} shape="block" />
    </div>
  );
}

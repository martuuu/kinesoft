import { PortalAuthFrame } from "@/components/portal/auth/auth-frame";
import { PageSkeleton, Skel, SkelCard } from "@/components/ui/skeleton";

/**
 * [GA LOAD-SKL] Esqueleto de `/portal/vincular?t=<token>` (la invitación del consultorio). La página arma su propio
 * marco (`PortalAuthFrame` sin la marca de la plataforma: la invitación lleva la del consultorio, que todavía no se
 * conoce) y una columna de 440 px: marca, título, lo que trae el portal, la bajada y el botón.
 *
 * Seguro con loading: la página no tira `notFound()` ni `redirect()` (todos sus estados se RENDERIZAN: vencida, sin
 * sesión, denegada, otro email, lista, ya vinculada); vincular es un POST aparte. `[GA-LOAD-SKL1]`.
 */
export default function VincularLoading() {
  return (
    <PortalAuthFrame platformBrand={false}>
      <PageSkeleton label="Cargando la invitación">
        <div aria-hidden="true" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <Skel w={56} h={56} r={16} />
          <Skel w={150} h={12} />
          <Skel w={260} h={26} style={{ maxWidth: "100%" }} />
        </div>
        <SkelCard pad={16}>
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Skel w={28} h={28} r={8} style={{ flexShrink: 0 }} />
              <Skel w={`${70 - i * 8}%`} h={12} />
            </div>
          ))}
        </SkelCard>
        <Skel w="80%" h={12} style={{ alignSelf: "center" }} />
        <Skel h={48} r={999} />
        <Skel h={48} r={999} />
      </PageSkeleton>
    </PortalAuthFrame>
  );
}

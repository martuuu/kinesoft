import { PageHeader } from "@/components/ui/page-header";
import { listSiteGrantsToReview } from "@/lib/platform-site-grants";
import { loadShowcaseAdmin } from "@/components/plataforma/sites/load-showcase";
import { ShowcaseAdminList, SitesReviewList } from "@/components/plataforma/sites/sites-lists";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sitios · Plataforma" };

/**
 * /plataforma/sitios — GA · SIT-UP (corrida 6, W2b; diseño §4.9 y §4.10). Dos listas: «Para revisar» (los
 * otorgamientos del Sitio que piden una mirada: bonificaciones que hoy no cuentan y cortesías por vencer) y
 * «Consultorios listados» en `/consultorios`, con ocultar y mostrar. Los demos del Sitio quedaron diferidos (recortes de
 * Martin del 21-nov): no hay sección de demos.
 *
 * El guard de superadmin está en el layout del grupo; cada lectura vuelve a llamar a `requirePlatformAdmin` (el layout
 * es UX, no la barrera). Otorgar, poner fecha y revocar viven en la tarjeta «Sitio web» de la pestaña Suscripción de
 * cada consultorio: acá se linkea.
 */
export default async function PlataformaSitiosPage() {
  const [review, showcase] = await Promise.all([listSiteGrantsToReview(), loadShowcaseAdmin()]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <PageHeader
        eyebrow="Plataforma"
        title="Sitios"
        description="El Sitio de los consultorios y la página pública de consultorios. Para otorgar, poner una fecha de fin o revocar el Sitio, entrá al consultorio: la tarjeta «Sitio web» está en su pestaña Suscripción."
      />
      <SitesReviewList items={review.ok ? review.data : []} error={review.ok ? null : review.error} />
      <ShowcaseAdminList rows={showcase.rows} truncated={showcase.truncated} />
    </div>
  );
}

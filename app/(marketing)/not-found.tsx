import type { Metadata } from "next";
import { SkeletonPage } from "@/components/marketing/skeleton";

export const metadata: Metadata = {
  // Mismo título que el 404 del root y el de la sede.
  title: "Página no encontrada",
  robots: { index: false, follow: false },
};

/**
 * GA WEB-0 B · 404 del sitio de la marca: el `notFound()` de una página del grupo (`/funcionalidades/<x>`,
 * `/para/<x>` fuera de la lista, en dev o si alguna vez se prende `dynamicParams`).
 *
 * ESTÁTICO a propósito (sin sesión, cookies ni headers; lo vigila `[GA-WEB-0B-4]`): las páginas son `force-static` y el
 * 404 del root lee la cookie de sesión → «static to dynamic at runtime» → 500 en `next start` (DIR-Z-F1, mismo molde que
 * `app/(sede)/[slug]/not-found.tsx`).
 *
 * Ojo: con `dynamicParams = false`, en producción Next 14.2 responde un param no generado ANTES de renderizar la página
 * (`NoFallbackError` en `base-server`) y pinta el 404 del root (`/_not-found`, dinámico: ahí leer la cookie no rompe).
 * Este 404 es el de los `notFound()` que lleguen a correr adentro del grupo.
 */
export default function MarketingNotFound() {
  return (
    <SkeletonPage
      eyebrow="Error 404"
      title="No encontramos esta página"
      lead="Puede que el link esté mal copiado o que la página ya no exista."
      links={[{ href: "/", label: "Ir al inicio" }]}
    />
  );
}

import type { Metadata } from "next";
import { SkeletonPage } from "@/components/marketing/skeleton";
import { BRAND_NAME } from "@/lib/brand";

/**
 * GA WEB-0 B · `/precios` (plan «GA» §5.2). Esqueleto: título y un párrafo provisorio verdadero, SIN montos (los precios
 * salen del catálogo de Plataforma y la tabla, con anual y oferta lanzamiento, la arma WEB-2 «Precios»).
 *
 * `noindex` mientras el contenido sea provisorio: lo saca WEB-3 junto con sumar la URL al sitemap (SEO-1).
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Precios",
  robots: { index: false },
};

export default function PreciosPage() {
  return (
    <SkeletonPage
      title="Precios"
      lead={`Estamos preparando esta página con los planes de ${BRAND_NAME} y lo que incluye cada uno. Mientras tanto, si querés saber algo, escribinos.`}
      links={[
        { href: "/contacto", label: "Escribinos" },
        { href: "/", label: "Ir al inicio" },
      ]}
    />
  );
}

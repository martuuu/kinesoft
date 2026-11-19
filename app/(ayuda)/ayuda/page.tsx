import type { Metadata } from "next";
import { SkeletonPage } from "@/components/marketing/skeleton";
import { BRAND_NAME } from "@/lib/brand";

/**
 * GA WEB-0 B · `/ayuda` (plan «GA» §5.2 y §6.2). Esqueleto: título y un párrafo provisorio verdadero; la ayuda real
 * (buscador, preguntas frecuentes y manual por rol, con sus artículos indexables) la arma el bloque AYU.
 *
 * `noindex` mientras el contenido sea provisorio: lo saca AYU / WEB-3 junto con sumar la URL al sitemap (SEO-1).
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Ayuda",
  robots: { index: false },
};

export default function AyudaPage() {
  return (
    <SkeletonPage
      title="Ayuda"
      lead={`Estamos armando la ayuda de ${BRAND_NAME}, con preguntas frecuentes y guías. Mientras tanto, si tenés una duda, escribinos.`}
      links={[
        { href: "/contacto", label: "Escribinos" },
        { href: "/", label: "Ir al inicio" },
      ]}
    />
  );
}

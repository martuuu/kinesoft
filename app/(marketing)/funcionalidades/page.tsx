import type { Metadata } from "next";
import { SkeletonPage } from "@/components/marketing/skeleton";
import { BRAND_NAME } from "@/lib/brand";

/**
 * GA WEB-0 B · `/funcionalidades` (plan «GA» §5.2 y §5.7). Esqueleto: título y un párrafo provisorio verdadero; el
 * contenido (índice de módulos con sus escenas) lo escribe WEB-2 «Funcionalidades».
 *
 * `noindex` mientras el contenido sea provisorio (un buscador no tiene que guardar «Estamos preparando…»): lo saca WEB-3
 * cuando haya contenido real, junto con sumar la URL al sitemap (SEO-1).
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Funcionalidades",
  robots: { index: false },
};

export default function FuncionalidadesPage() {
  return (
    <SkeletonPage
      title="Funcionalidades"
      lead={`Estamos preparando esta página con el detalle de cada parte de ${BRAND_NAME}. Mientras tanto, si querés saber algo, escribinos.`}
      links={[
        { href: "/contacto", label: "Escribinos" },
        { href: "/", label: "Ir al inicio" },
      ]}
    />
  );
}

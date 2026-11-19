import type { Metadata } from "next";
import { SkeletonPage } from "@/components/marketing/skeleton";

/**
 * GA WEB-0 B · `/seguridad` (plan «GA» §5.2). Esqueleto: título y un párrafo provisorio verdadero que manda a la Política
 * de privacidad, que es donde hoy está dicho (el contenido de la página, solo con lo que afirman la Política y
 * `.docs/SECURITY.md`, lo escribe WEB-2 «Seguridad y tipos»).
 *
 * `noindex` mientras el contenido sea provisorio: lo saca WEB-3 junto con sumar la URL al sitemap (SEO-1).
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Seguridad y datos",
  robots: { index: false },
};

export default function SeguridadPage() {
  return (
    <SkeletonPage
      title="Seguridad y datos"
      lead="Estamos preparando esta página con el detalle de cómo se guardan y se protegen los datos del consultorio y de sus pacientes. Mientras tanto, la Política de privacidad lo explica."
      links={[
        { href: "/privacidad", label: "Leer la Política de privacidad" },
        { href: "/contacto", label: "Escribinos" },
      ]}
    />
  );
}

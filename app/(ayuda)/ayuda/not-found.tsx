import type { Metadata } from "next";
import { SkeletonPage } from "@/components/marketing/skeleton";

export const metadata: Metadata = {
  // Mismo título que el 404 del root y el de la sede.
  title: "Página no encontrada",
  robots: { index: false, follow: false },
};

/**
 * GA WEB-0 B · 404 de la ayuda: el `notFound()` de un artículo que no existe (lo usan las páginas de AYU).
 *
 * ESTÁTICO a propósito (sin sesión, cookies ni headers; lo vigila `[GA-WEB-0B-4]`): las páginas de la ayuda son
 * `force-static` y el 404 del root lee la cookie de sesión → 500 en `next start` (DIR-Z-F1, molde de
 * `app/(sede)/[slug]/not-found.tsx`). Con `dynamicParams = false`, un param no generado lo responde el 404 del root antes
 * de llegar acá (ver `app/(marketing)/not-found.tsx`).
 */
export default function AyudaNotFound() {
  return (
    <SkeletonPage
      eyebrow="Error 404"
      title="No encontramos esta página"
      lead="Puede que el link esté mal copiado o que la página ya no exista."
      links={[
        { href: "/ayuda", label: "Ir a la ayuda" },
        { href: "/", label: "Ir al inicio" },
      ]}
    />
  );
}

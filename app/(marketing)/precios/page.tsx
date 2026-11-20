import type { Metadata } from "next";
import { PRECIOS_PATH } from "@/lib/marketing/routes";
import { marketingPageMetadata } from "@/lib/seo/metadata";
import { PreciosContent } from "./precios-content";

/**
 * [GA WEB-2 PRE] `/precios` (plan «GA» §5.2). El contenido vive en `precios-content.tsx`; acá queda la configuración de
 * la ruta.
 *
 * - **Estática con ISR de 1 h**, como la home (`app/page.tsx`): no lee cookies, headers ni `searchParams`. El catálogo
 *   de precios trae su propio cache con tag (lo revalida Plataforma al editar un precio); la hora es la red, y es lo
 *   que tarda en verse un cambio de flag o el vencimiento de una oferta con fecha. `force-static` por lo mismo que la
 *   home (DIR-Z): sin él, el 404 del root, que lee la cookie de sesión, vuelve dinámica a la ruta.
 * - **Metadata** desde el registro único (`lib/marketing/routes.ts` → `marketingPageMetadata`): título, descripción,
 *   canónica absoluta, OG y Twitter.
 * - Indexable desde SEO-1 (corrida 5): en el sitemap y con `indexable` prendido en el registro; sin `robots` propio
 *   (`[GA-LOAD-ZF4-6]` cruza los dos lugares).
 */
export const revalidate = 3600;
export const dynamic = "force-static";

export const metadata: Metadata = {
  ...marketingPageMetadata(PRECIOS_PATH),
};

export default function PreciosPage() {
  return <PreciosContent />;
}

import type { Metadata } from "next";
import { Reveal } from "@/components/marketing/reveal";
import { ClientsPage } from "@/components/marketing/clients/clients-page";
import { getClinicShowcase } from "@/lib/clinic-showcase-internal";
import { showcaseIndexable, type ClinicShowcase } from "@/lib/clinic-showcase-logic";
import { CONSULTORIOS_PATH, breadcrumbTrail, findMarketingRoute } from "@/lib/marketing/routes";
import { breadcrumbJsonLd, itemListJsonLd, jsonLdHtml } from "@/lib/seo/jsonld";
import { marketingPageMetadata, siteOrigin } from "@/lib/seo/metadata";

/**
 * GA · SIT-WEB (corrida 6, W2b; `wip-20/ga-c6-design.md` §4.10, C-SIT17, C-SIT20) · `/consultorios`: la lista de los
 * consultorios que prendieron el permiso propio (`TenantSite.showcaseListed`). El contenido es
 * `components/marketing/clients/clients-page.tsx`; acá queda la configuración de la ruta.
 *
 * - **Estática con ISR de 600 s** (el TTL del snapshot `clinic-showcase:v1`, que además se revalida por tag al prender,
 *   apagar u ocultar). `force-static` como el resto del grupo: no lee cookies, headers ni `searchParams` (el buscador
 *   filtra en el cliente).
 * - **Indexación (Q-4, decisión de Martin del 21-nov):** visible y en el menú desde el día 1, pero `noindex` mientras
 *   haya menos de `SHOWCASE_INDEX_MIN` (3) consultorios listados (`showcaseIndexable`). Va como `noindex` a
 *   `marketingPageMetadata` y NO como un `robots` propio: el registro (`indexable`) dice si la ruta se puede indexar y
 *   la página solo lo apaga con la lista corta. Si el registro la tuviera apagada, manda el registro.
 * - **Base caída** (en el build o en una regeneración): se sirve la página vacía y con `noindex`, y se loguea. Una
 *   lista vacía por 10 min es mejor que tirar el `next build` o un 500 (mismo criterio que `app/sitemap.ts`).
 * - **JSON-LD:** migas siempre; `ItemList` solo cuando la página es indexable (una lista de 1 o 2 no se publica).
 */
export const revalidate = 600;
export const dynamic = "force-static";

const EMPTY: ClinicShowcase = { version: 1, builtAt: "", entries: [] };

async function loadShowcase(): Promise<ClinicShowcase> {
  try {
    return await getClinicShowcase();
  } catch (err) {
    console.error("[consultorios] no se pudo leer la lista; se sirve vacía", err);
    return EMPTY;
  }
}

/** Indexable = el registro lo permite Y hay al menos `SHOWCASE_INDEX_MIN` consultorios. */
function indexable(sc: ClinicShowcase): boolean {
  return (findMarketingRoute(CONSULTORIOS_PATH)?.indexable ?? false) && showcaseIndexable(sc);
}

export async function generateMetadata(): Promise<Metadata> {
  const sc = await loadShowcase();
  return marketingPageMetadata(CONSULTORIOS_PATH, { noindex: !indexable(sc) });
}

export default async function ConsultoriosPage() {
  const sc = await loadShowcase();
  const origin = siteOrigin();
  const list = indexable(sc)
    ? itemListJsonLd(
        sc.entries.map((e) => ({ name: e.name, path: e.siteUrl ?? e.bookingUrl ?? CONSULTORIOS_PATH })),
        origin,
        "Consultorios"
      )
    : null;
  const jsonLd = jsonLdHtml(breadcrumbJsonLd(breadcrumbTrail(CONSULTORIOS_PATH), origin), list);
  return (
    <>
      <ClientsPage entries={sc.entries} host={new URL(origin).host} />
      {jsonLd ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} /> : null}
      <Reveal />
    </>
  );
}

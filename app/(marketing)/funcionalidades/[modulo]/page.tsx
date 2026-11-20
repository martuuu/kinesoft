import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ModulePage } from "@/components/marketing/features/module-page";
import { env, mpConnectMode } from "@/lib/env";
import { breadcrumbTrail, isModuleSlug, moduleStaticParams, modulePath } from "@/lib/marketing/routes";
import { moduloView, type FeatureFlags } from "@/lib/marketing/modulos";
import { breadcrumbJsonLd, faqPageJsonLd, jsonLdHtml } from "@/lib/seo/jsonld";
import { marketingPageMetadata, siteOrigin } from "@/lib/seo/metadata";

/**
 * GA WEB-2 «Funcionalidades» · `/funcionalidades/<modulo>` (plan «GA» §5.2 y §5.7, mapa del SEO): una página estática
 * por módulo. El contenido (titular, descripción larga, bloques, planes, preguntas) vive en `lib/marketing/modulos.ts`,
 * que es el ÚNICO lugar donde está la descripción larga de cada módulo (§5.7: sin párrafos repetidos entre URLs).
 *
 * - Los ocho slugs salen del registro (`moduleStaticParams`); `dynamicParams = false`: otro slug es 404 sin renderizar
 *   nada (en prod lo responde Next antes de la página).
 * - `force-static`: los flags del deploy se leen al generar el estático (ver `../page.tsx`).
 * - Indexables desde SEO-1 (corrida 5): sin `robots` propio, manda `indexable` del registro (`[GA-LOAD-ZF4-6]`). Solo
 *   un slug que no existe devuelve `noindex` (es el 404).
 * - Datos estructurados: migas (`BreadcrumbList`) y preguntas (`FAQPage`) con los constructores de `lib/seo/jsonld.ts`,
 *   desde el mismo contenido que se ve (las preguntas del JSON-LD son las de la página, con los flags aplicados).
 * - GA4: la vista del módulo (`feature_view`, `location: "pagina"`) la manda sola el script al entrar a la ruta; los
 *   CTA y las preguntas llevan sus `data-ga-*` en el marcado.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

type Props = { params: { modulo: string } };

export function generateStaticParams(): Props["params"][] {
  return moduleStaticParams();
}

export function generateMetadata({ params }: Props): Metadata {
  if (!isModuleSlug(params.modulo)) return { title: "Página no encontrada", robots: { index: false, follow: true } };
  return {
    ...marketingPageMetadata(modulePath(params.modulo)),
  };
}

export default function ModuloPage({ params }: Props) {
  // Con `dynamicParams = false` no llega en prod; en dev (`next dev` renderiza igual) pinta el 404 estático del grupo.
  if (!isModuleSlug(params.modulo)) notFound();
  const flags: FeatureFlags = {
    onlinePayments: mpConnectMode() !== "off",
    tvDisplay: env.REALTIME_DRIVER === "supabase",
  };
  const m = moduloView(params.modulo, flags);
  const jsonLd = jsonLdHtml(breadcrumbJsonLd(breadcrumbTrail(m.path), siteOrigin()), faqPageJsonLd(m.faqs));
  return (
    <>
      {jsonLd ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} /> : null}
      <ModulePage m={m} flags={flags} />
    </>
  );
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Reveal } from "@/components/marketing/reveal";
import { SegmentPage } from "@/components/marketing/segments/segment-page";
import { env, mpConnectMode } from "@/lib/env";
import type { FeatureFlags } from "@/lib/marketing/modulos";
import { breadcrumbTrail, isSegmentSlug, segmentPath, segmentStaticParams } from "@/lib/marketing/routes";
import { segmentContent } from "@/lib/marketing/segmentos";
import { breadcrumbJsonLd, faqPageJsonLd, jsonLdHtml } from "@/lib/seo/jsonld";
import { marketingPageMetadata, siteOrigin } from "@/lib/seo/metadata";

/**
 * GA WEB-2 SEG · `/para/<tipo>` (plan «GA» §5.2 y §5.7, mapa del SEO): una página estática por tipo de profesional o de
 * consultorio (profesionales independientes, consultorios, clínicas, kinesiología y osteopatía). `/para` sola no
 * existe (404).
 *
 * - Los cinco slugs salen del registro (`segmentStaticParams`); `dynamicParams = false`: otro slug es 404 sin
 *   renderizar nada.
 * - El contenido es `lib/marketing/segmentos.ts` y la página, `components/marketing/segments/segment-page.tsx`.
 *   `<title>`, descripción, canónica y OG salen del registro por `marketingPageMetadata`.
 * - Indexables desde SEO-1 (corrida 5): están en el sitemap y con `indexable` prendido en el registro; la página no
 *   escribe su propio `robots` (`[GA-LOAD-ZF4-6]` cruza las dos cosas). Solo un slug que no existe devuelve `noindex`.
 * - JSON-LD: las preguntas de la página (las mismas que se leen, sin agregar ninguna) y las migas.
 * - `Reveal` es la isla de las entradas al hacer scroll (`data-rv` y las escenas). Se monta acá porque el layout del
 *   grupo todavía no la monta; si el integrador la sube al layout, de acá se saca.
 * - Flags del deploy (`mpConnectMode()`, `REALTIME_DRIVER`), leídos al generar el estático como en `/funcionalidades`:
 *   con `REALTIME_DRIVER` apagado ningún segmento nombra la pantalla de TV (`lib/marketing/segmentos.ts`).
 * - `segment_view` de la página lo manda el script de GA4 al entrar; los links a otro segmento llevan el suyo.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

type Props = { params: { tipo: string } };

export function generateStaticParams(): Props["params"][] {
  return segmentStaticParams();
}

export function generateMetadata({ params }: Props): Metadata {
  if (!isSegmentSlug(params.tipo)) return { title: "Página no encontrada", robots: { index: false } };
  return { ...marketingPageMetadata(segmentPath(params.tipo)) };
}

export default function ParaTipoPage({ params }: Props) {
  // Con `dynamicParams = false` no llega en prod; en dev (`next dev` renderiza igual) pinta el 404 estático del grupo.
  if (!isSegmentSlug(params.tipo)) notFound();
  const slug = params.tipo;
  const flags: FeatureFlags = {
    onlinePayments: mpConnectMode() !== "off",
    tvDisplay: env.REALTIME_DRIVER === "supabase",
  };
  const jsonLd = jsonLdHtml(
    faqPageJsonLd(segmentContent(slug, flags).faqs),
    breadcrumbJsonLd(breadcrumbTrail(segmentPath(slug)), siteOrigin())
  );
  return (
    <>
      <SegmentPage slug={slug} flags={flags} />
      {jsonLd ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} /> : null}
      <Reveal />
    </>
  );
}

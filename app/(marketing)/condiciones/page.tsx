import type { Metadata } from "next";
import { ConditionsPage } from "@/components/marketing/conditions/conditions-page";
import { buildConditions } from "@/components/marketing/conditions/content";
import { Reveal } from "@/components/marketing/reveal";
import { toARDateKey } from "@/lib/datetime-ar";
import { saasBillingMode } from "@/lib/env";
import { LEGAL_ENTITY } from "@/lib/legal";
import { CONDICIONES_PATH, breadcrumbTrail } from "@/lib/marketing/routes";
import { defaultPublicPlans, getPublicPlanCatalog } from "@/lib/saas-plans-public";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { breadcrumbJsonLd, jsonLdHtml } from "@/lib/seo/jsonld";
import { marketingPageMetadata, siteOrigin } from "@/lib/seo/metadata";

/**
 * GA WA2 LEGC-K (decisión 7 de Martin, 24-nov) · `/condiciones`: precios finales, prueba gratis, pago anual, oferta
 * lanzamiento, cómo se cancela la suscripción y el derecho de arrepentimiento, con los botones «Botón de
 * arrepentimiento» y «Darme de baja». El texto lo revisa el abogado (`// LEG-ABOGADO:` en `content.ts`; preguntas
 * A19-A21 de `.docs/LEGALES-ABOGADO.md`).
 *
 * Estática con ISR de 1 h, como `/precios`: precios y oferta salen de `getPublicPlanCatalog` / `getPublicOffer` (cache
 * con el tag `saas-plans`, que Plataforma revalida al editar un precio; nunca tiran). `today` es la fecha de Argentina
 * del render: decide si la oferta lanzamiento rige; el borde lo cubre el cron que revalida la cara pública (C-OFE9).
 * El modo de cobro es env del server leído en el build (como los flags de `/precios`): no saca a la página de ISR.
 * Metadata e `indexable` desde el registro (`lib/marketing/routes.ts`), sin `robots` propio (`[GA-LOAD-ZF4-6]`).
 */
export const revalidate = 3600;
export const dynamic = "force-static";

export const metadata: Metadata = {
  ...marketingPageMetadata(CONDICIONES_PATH),
};

export default async function CondicionesPage() {
  const [catalog, publicOffer] = await Promise.all([getPublicPlanCatalog(), getPublicOffer()]);
  // Base caída → los planes sin precio («Consultá»): la tabla queda vacía y el texto lo dice.
  const plans = catalog.length > 0 ? catalog : defaultPublicPlans();
  const model = buildConditions({
    plans,
    offer: publicOffer.offer,
    stage: publicOffer.stage,
    today: toARDateKey(new Date()),
    billingMode: saasBillingMode(),
    entity: LEGAL_ENTITY,
  });
  const jsonLd = jsonLdHtml(breadcrumbJsonLd(breadcrumbTrail(CONDICIONES_PATH), siteOrigin()));
  return (
    <>
      <ConditionsPage model={model} />
      {jsonLd ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} /> : null}
      <Reveal />
    </>
  );
}

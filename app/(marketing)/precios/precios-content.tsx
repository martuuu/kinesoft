import { defaultPublicPlans, getPublicPlanCatalog } from "@/lib/saas-plans-public";
import { toARDateKey } from "@/lib/datetime-ar";
import { env, mpConnectMode, saasBillingMode, saasBillingTransferInfo } from "@/lib/env";
import type { PricingStage } from "@/lib/marketing/offer";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { PageEnter } from "@/components/marketing/page-enter";
import { Reveal } from "@/components/marketing/reveal";
import {
  OfferBand,
  PRICING_SCOPE_CLASS,
  PlanCompare,
  PricingClosing,
  PricingFaq,
  PricingSection,
  SiteTiers,
  buildCompare,
  buildPricing,
  pricingFaqItems,
  type PricingFlags,
} from "@/components/marketing/pricing";

/**
 * [GA WEB-2 PRE] El contenido de `/precios` (plan «GA» §5.2, §2b, §2c y §5.9). Diseño aprobado: `brand-kit/prototipos/
 * lab-4-sistema/landing-paginas.html`, vista `/precios`: los planes con el interruptor «Pagar mensual», la oferta
 * lanzamiento, el Sitio en tres niveles, la comparación, las preguntas y el cierre.
 *
 * Está aparte de `page.tsx` porque es `async` (espera al catálogo) y la página se deja como función común: así un
 * render test la monta sin esperar, y este componente se puede esperar y afirmar por separado.
 *
 * - **Precios de lista:** `getPublicPlanCatalog()`, que trae su cache con el tag `saas-plans` (Plataforma lo revalida
 *   al editar un precio) y nunca tira: sin base, `[]` y la página queda con el contacto.
 * - **Oferta, descuento y etapa** [GA OFE-WEB, C-OFE1/C-OFE4]: `getPublicOffer()` (fila `'default'` de
 *   `SaasOfferConfig`, mismo tag `saas-plans` que el catálogo), en paralelo con los precios. Nunca tira: base caída →
 *   respaldo «lista», el render de antes de M41. `today` es la fecha de Argentina del render: decide si la oferta
 *   lanzamiento rige (C-OFE9); el cron revalida el día del borde y si no, el ISR de la página se entera en una hora.
 * - **Flags** (`onlinePayments`, `tvDisplay`, modo de cobro): env del server leído en el build y en cada regeneración,
 *   igual que la home (HD-18): no son APIs dinámicas y no sacan a la página de ISR. Con el flag apagado la página no
 *   nombra esa función.
 * - **Sin JS propio:** todo es server component. Las dos islas son las del sistema (`PageEnter`, la entrada de página
 *   en navegación interna; `Reveal`, la aparición al hacer scroll): si el layout del grupo pasa a montarlas, se sacan
 *   de acá. `PageEnter` es además el ámbito del interruptor (`PRICING_SCOPE_CLASS`), y sus hijos directos son las
 *   secciones, como pide su contrato.
 *
 * [GA-5-ZF A1 → GA OFE-WEB] La etapa la decide Plataforma › Precios («Mostrar pago anual y oferta», M41 la siembra
 * apagada). La prop `stage` queda SOLO para los tests (monta «anual» sin sembrar la base); la página no la pasa.
 */
export async function PreciosContent({ stage: stageForTest }: { stage?: PricingStage } = {}) {
  const [catalog, publicOffer] = await Promise.all([getPublicPlanCatalog(), getPublicOffer()]);
  // Base caída → los cuatro planes sin precio, no un «Libre» suelto (WEB-HOME-R2, `defaultPublicPlans`).
  const plans = catalog.length > 0 ? catalog : defaultPublicPlans();
  const offer = publicOffer.offer;
  const stage: PricingStage = stageForTest ?? publicOffer.stage;
  const today = toARDateKey(new Date());
  const flags: PricingFlags = {
    onlinePayments: mpConnectMode() !== "off",
    tvDisplay: env.REALTIME_DRIVER === "supabase",
  };
  const model = buildPricing(plans, offer, flags, today, stage);
  const faq = pricingFaqItems({
    stage: model.stage,
    discountPct: model.discountPct,
    offerOn: model.offerOn,
    maxSeats: model.maxSeats,
    billingMode: saasBillingMode(),
    // Solo el booleano: el alias o CBU no se imprime en una página pública.
    hasTransfer: saasBillingTransferInfo() !== null,
  });

  return (
    <PageEnter className={PRICING_SCOPE_CLASS}>
      <PricingSection plans={plans} variant="full" offer={offer} flags={flags} today={today} stage={stage} />
      <OfferBand model={model} offer={offer} />
      <SiteTiers model={model} />
      <PlanCompare compare={buildCompare(plans, offer, flags, today, stage)} />
      <PricingFaq items={faq} />
      <PricingClosing />
      <Reveal />
    </PageEnter>
  );
}

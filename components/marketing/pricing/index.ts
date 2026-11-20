/**
 * [GA WEB-2 PRE · plan «GA» §5.2] Precios del sitio de la marca. Lo que importan las páginas:
 *   - la home: `<PricingSection variant="teaser" plans={…} />` (se basta sola: trae su interruptor y su ámbito);
 *   - `/precios`: `PricingSection` `full` + los bloques, todo dentro de un elemento con `PRICING_SCOPE_CLASS` para que
 *     la comparación siga al interruptor «Pagar mensual».
 * SEO-1 puede tomar `pricingFaqItems` para el `FAQPage`.
 */
export {
  ANNUAL_ONLY_CLASS,
  MONTHLY_ONLY_CLASS,
  PRICING_SCOPE_CLASS,
  PricingSection,
  type PricingSectionProps,
  type PricingVariant,
} from "./pricing-section";
export { OfferBand, PlanCompare, PricingClosing, PricingFaq, SiteTiers, offerValidity } from "./blocks";
export { pricingFaqItems, type PricingFaqInput, type PricingFaqItem } from "./faq";
export {
  NO_PRICING_FLAGS,
  SITE_PRO_HREF,
  buildCompare,
  buildPricing,
  type CompareCell,
  type CompareGroup,
  type CompareModel,
  type CompareRow,
  type PlanPrice,
  type PlanRow,
  type PricingFlags,
  type PricingModel,
} from "./model";

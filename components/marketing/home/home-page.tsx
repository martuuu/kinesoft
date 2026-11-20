import type { PublicPlan } from "@/lib/saas-plans-public";
import { PRICING_STAGE, type MarketingOffer, type PricingStage } from "@/lib/marketing/offer";
import type { FaqItem } from "@/components/landing/faq";
import { LandingContact } from "@/components/landing/contact";
import { PageEnter } from "@/components/marketing/page-enter";
import { PricingSection, buildPricing } from "@/components/marketing/pricing";
import { Reveal } from "@/components/marketing/reveal";
import { Closing } from "@/components/marketing/segments/kit";
import { HOME_CLOSING, type HomeFlags } from "./content";
import { Day } from "./day";
import { DayScrollLoader } from "./day-scroll-loader";
import { HomeFaq } from "./faq";
import { Facts, Hero } from "./hero";
import { Importar } from "./importar";
import { Modules } from "./modules";
import { Offer } from "./offer";
import { Roles } from "./roles";
import { Security, Steps } from "./security";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME (plan «GA» §5.2) · El contenido de la home (`/`), en el orden de la narrativa del plan y del diseño
 * aprobado (`brand-kit/prototipos/lab-4-sistema/landing-home.html`, `NOTAS.md`):
 *
 *   hero Sky con Ondas y la agenda viva → hechos (Navy) → «Un día en tu consultorio» (Navy · Claro · Sky · App · Navy)
 *   → para cada rol (Claro) → módulos (Navy) → importar (Claro) → sitio web y oferta (LIMA, el único bloque lima) →
 *   seguridad (Navy, Trama) → precios (Claro) → cómo empezás (Sky, Cadena) → preguntas (App) → contacto (Claro) →
 *   cierre (Sky, Bruma).
 *
 * Qué se reusa de la ola A, sin tocarlo: `PricingSection` en su variante `teaser` (los precios, el interruptor «Pagar
 * mensual» y la leyenda del sitio bonificado), `Closing` y los patrones de `segments/`, `SceneSlot` y los íconos de
 * `features/`, las escenas de `components/scenes/` y el registro de `lib/marketing/`.
 *
 * Superficie pública (C-F3 / C-F7): todo es server component. Las islas son las que ya existían: `PageEnter` (la
 * entrada de página en navegación interna; sus hijas directas son las secciones, como pide su contrato), `Reveal` (la
 * aparición al hacer scroll) y el formulario de contacto. El menú del celular es del shell. Roles, módulos, precios y
 * preguntas se manejan con radios, un checkbox y `<details>` nativos: sin JS se ve y se usa todo.
 *
 * El formulario de contacto (C-VX-L) sigue en la home, antes del cierre: el prototipo no lo traía, pero `/signup`
 * enlaza a `/#contacto` y es la entrada de leads que hoy está en producción. `startedAt` es el del render (anti-bot).
 */
export type HomePageProps = {
  /** `getPublicPlanCatalog()`. `[]` (la base no respondió en el build) → sin planes, queda el contacto. */
  plans: readonly PublicPlan[];
  /** HD-18: cobros online con Mercado Pago y pantalla de TV, según el deploy. */
  flags: HomeFlags;
  /** Oferta y descuento (`lib/marketing/offer.ts` hasta M41). */
  offer: MarketingOffer;
  /** Fecha de Argentina (`YYYY-MM-DD`): solo importa cuando la oferta tenga fechas. */
  today: string;
  /** `faqItems()`: la misma lista que arma el `FAQPage`. */
  faq: readonly FaqItem[];
  /** Instante del render, para el anti-bot del formulario (C-VX-L). */
  startedAt: number;
  /** [GA-5-ZF A1] Etapa de precios (`PRICING_STAGE` por default): el teaser y el bloque del sitio la siguen. */
  stage?: PricingStage;
};

export function HomeContent({ plans, flags, offer, today, faq, startedAt, stage = PRICING_STAGE }: HomePageProps) {
  const model = buildPricing(plans, offer, flags, today, stage);
  return (
    <PageEnter className={s.page}>
      <Hero />
      <Facts flags={flags} />
      <Day flags={flags} />
      <Roles flags={flags} />
      <Modules flags={flags} />
      <Importar />
      <Offer model={model} offer={offer} />
      <Security />
      <PricingSection variant="teaser" plans={plans} offer={offer} flags={flags} today={today} stage={stage} />
      <Steps />
      <HomeFaq items={faq} />
      <LandingContact startedAt={startedAt} />
      <Closing title={HOME_CLOSING.title} lead={HOME_CLOSING.lead} />
      <Reveal />
      <DayScrollLoader />
    </PageEnter>
  );
}

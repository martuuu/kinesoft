/**
 * [GA WEB-2 PRE · plan «GA» §5.2] Preguntas de `/precios` («Sobre precios y pagos»). Puro: lo pinta `PricingFaq` y lo
 * puede leer SEO-1 para el `FAQPage` (`faqPageJsonLd` de `lib/seo/jsonld.ts` toma `{ q, a }`).
 *
 * Qué se dejó afuera del prototipo (LAB-4) y por qué:
 *   - «¿Necesito tarjeta para probar?» y «¿Qué pasa cuando termina la prueba?»: la prueba igual en todos los planes
 *     llega con BIL; hasta entonces el sitio no promete días de prueba (brief de la corrida 5).
 *   - «¿Cómo pago?» sale solo con `SAAS_BILLING_MODE` ≠ `off` y su respuesta sigue al modo, igual que la pregunta de
 *     la landing (D-VX17, `components/landing/faq.tsx`): con `off`, que es prod hoy, todavía no se cobra.
 *
 * `id` es el identificador corto que viaja a GA4 en `faq_open` (`data-ga-faq`): un token, nunca el texto de la pregunta.
 */
import type { SaasBillingMode } from "@/lib/env";
import type { PricingStage } from "@/lib/marketing/offer";
import { NBSP, seatsWord } from "./model";

export type PricingFaqItem = { id: string; q: string; a: string };

export type PricingFaqInput = {
  /**
   * [GA-5-ZF A1] Etapa de precios (`PricingModel.stage`). En `"lista"` no se habla del pago anual ni del Sitio
   * bonificado: todavía no se pueden contratar. Obligatoria a propósito: quien arma las preguntas no se la olvida.
   */
  stage: PricingStage;
  /** Descuento anual en puntos (0 = sin descuento: la pregunta del pago anual no lo nombra). */
  discountPct: number;
  /** Rige la oferta lanzamiento (el Sitio bonificado). */
  offerOn: boolean;
  /** Cupo del plan más grande que se contrata solo; `null` si el catálogo no lo trae. */
  maxSeats: number | null;
  billingMode: SaasBillingMode;
  /** Hay datos de transferencia cargados (`SAAS_BILLING_TRANSFER_INFO`): si no, la respuesta no la ofrece. */
  hasTransfer: boolean;
};

export function pricingFaqItems({ stage, discountPct, offerOn, maxSeats, billingMode, hasTransfer }: PricingFaqInput): PricingFaqItem[] {
  const items: PricingFaqItem[] = [];
  if (stage === "anual") {
    items.push({
      id: "pago-anual",
      q: "¿Cómo funciona el pago anual?",
      a:
        discountPct > 0
          ? `Pagás los doce meses en un solo pago, con ${discountPct}${NBSP}% de descuento sobre el precio mensual. El precio grande de cada plan es ese total dividido por doce.`
          : "Pagás los doce meses en un solo pago. El precio grande de cada plan es ese total dividido por doce.",
    });
  }
  if (stage === "anual" && offerOn) {
    items.push({
      id: "sitio-bonificado",
      q: "¿Qué pasa con el Sitio bonificado si dejo de pagar?",
      a: "El Sitio bonificado se mantiene mientras tu suscripción esté paga. Si la cancelás, tu página vuelve al nivel Base: conservás tu link, tu turnero y tus datos.",
    });
  }
  items.push(
    {
      id: "cambiar-plan",
      q: "¿Puedo cambiar de plan?",
      a: "Sí, desde Configuración. Si subís de plan, el cambio es inmediato y pagás la diferencia proporcional. Si bajás, rige desde el período siguiente y elegís quiénes dejan de tener acceso. Nadie se borra.",
    },
    {
      id: "impuestos",
      q: "¿Los precios incluyen impuestos?",
      a: "Sí. Son precios finales, en pesos argentinos.",
    }
  );
  if (billingMode === "manual") {
    items.push({
      id: "como-pago",
      q: "¿Cómo pago?",
      a: "Con un pago manual: pagás por transferencia u otro medio e informás el pago con su comprobante desde la pestaña Facturación de la Configuración.",
    });
  } else if (billingMode === "mp") {
    items.push({
      id: "como-pago",
      q: "¿Cómo pago?",
      // Es la suscripción del consultorio (T6), con los mismos textos de la landing. // claim-ok: lib/saas-billing-mp.ts:185
      a: hasTransfer
        ? "Desde la pestaña Facturación de la Configuración elegís cómo pagás: débito automático o Mercado Pago cada mes, o transferencia informando el comprobante." // claim-ok: lib/saas-billing-mp.ts:185
        : "Desde la pestaña Facturación de la Configuración elegís cómo pagás: débito automático o Mercado Pago cada mes.", // claim-ok: lib/saas-billing-mp.ts:185
    });
  }
  items.push({
    id: "plan-libre",
    q: maxSeats !== null ? `¿Y si somos más de ${seatsWord(maxSeats)}?` : "¿Y si necesitamos otra cosa?",
    a: "Para eso está el plan Libre: armamos los usuarios y los cupos a medida. Escribinos y lo vemos.",
  });
  return items;
}

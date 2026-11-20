/**
 * [GA WEB-2 PRE · plan «GA» §5.9 OFE] Oferta y descuento de la cara pública: los valores que todavía no viven en la
 * base y la cuenta del precio anual.
 *
 * Por qué existe: §2c del plan pide que el porcentaje del descuento anual, las fechas de la oferta lanzamiento y el
 * precio del Sitio se editen desde Plataforma › Precios. Eso llega con M41 (`ga_planes_oferta`), que va después del
 * push único de CF6. Desde la corrida 6 (OFE, C-OFE1) la oferta vigente es la fila `'default'` de `SaasOfferConfig`,
 * que lee `getPublicOffer()` (`lib/saas-offer-public.ts`). Lo de acá (`OFFER_DEFAULTS`, `PRICING_STAGE` y
 * `FALLBACK_PUBLIC_OFFER`) queda SOLO como respaldo de cuando la base no responde, y este archivo sigue siendo el dueño
 * de la cuenta del anual (C-OFE10): `/precios`, la home, la vista previa de Plataforma, la app y BIL usan estas funciones.
 *
 * Reglas:
 *   - Puro: sin `next/*`, sin env, sin Prisma en runtime (solo `import type`). Lo importan páginas de servidor y tests.
 *   - Plata en centavos enteros (AGENTS §4). El porcentaje es un entero de puntos (10 = 10 %): la cuenta es toda con
 *     enteros, sin pasar por decimales (`0.9 * precio` en coma flotante da 26909.999… con algunos precios).
 *   - Es copy público (`tests/unit/public-claims.test.ts` recorre `lib/marketing`): acá no va ninguna frase de venta.
 */
import type { SaasPlan } from "@prisma/client";

export type LaunchOffer = {
  /** Prendida o apagada (interruptor de Plataforma desde M41). */
  enabled: boolean;
  /** Primer día en que rige, `YYYY-MM-DD` en hora de Argentina, inclusive. `null` = ya rige. */
  startsOn: string | null;
  /** Último día en que rige, `YYYY-MM-DD` en hora de Argentina, inclusive. `null` = sin fecha de fin publicada. */
  endsOn: string | null;
  /** Planes en los que, pagando el año al empezar, el nivel «Sitio» va bonificado. */
  plans: readonly SaasPlan[];
};

export type MarketingOffer = {
  /** Descuento por pagar el año adelantado, en puntos porcentuales enteros (0 a 100). */
  annualDiscountPct: number;
  /** Precio del nivel «Sitio» del sitio del consultorio, por única vez, en centavos. */
  sitePriceCents: number;
  launch: LaunchOffer;
};

/**
 * Decisiones 2, 4 y 5 de GA (19-nov), §2c (20-nov) y Martin del 21-nov: 15 % pagando el año (antes 10), Sitio a $ 149.000 por única vez y oferta
 * lanzamiento prendida en Consultorio y Clínica. Sin fechas: Martin todavía no las fijó (D-GA-4), así que no se publica
 * ninguna vigencia.
 */
export const OFFER_DEFAULTS: MarketingOffer = Object.freeze({
  annualDiscountPct: 15,
  sitePriceCents: 14_900_000,
  launch: Object.freeze({
    enabled: true,
    startsOn: null,
    endsOn: null,
    plans: Object.freeze(["CONSULTORIO", "CLINICA"] as const),
  }),
});

/**
 * [GA-5-ZF A1] Etapa de la cara pública de precios. Default del orquestador de la corrida 5 (Martin puede cambiarlo).
 *
 * Por qué existe: el revisor de la corrida 5 (A1) marcó que `/precios`, la home y el JSON-LD publicaban el pago anual
 * con descuento, la oferta lanzamiento y los niveles del sitio con «tres estilos» y editor, y nada de eso existe todavía
 * en el producto: el cobro del año llega con BIL (M43) y el Sitio con niveles con SIT (M42). Publicar un precio que no
 * se puede pagar es publicidad engañosa.
 *   - `"lista"` (hoy): precios de lista mensuales en grande, sin interruptor «Pagar mensual», sin oferta ni Sitio
 *     bonificado, sin «Pago anual» en la comparativa ni en las preguntas. El sitio se presenta como Base (incluido: la
 *     página pública `/<slug>` con turnero, que ya existe) y «Sitio» / «Sitio PRO» como «Consultanos» por contacto.
 *   - `"anual"`: la presentación de §2b/§2c (equivalente anual en grande, interruptor, oferta lanzamiento, Sitio a
 *     precio fijo), tal cual la armó la sesión WEB-2 PRE.
 *
 * Se pasa a `"anual"` cuando BIL cobre el año y SIT habilite el Sitio. Las páginas reciben la etapa por prop (con este
 * valor de default), así los tests ejercitan las dos sin mockear nada.
 */
export type PricingStage = "lista" | "anual";

/**
 * [GA OFE · C-OFE1/C-OFE4] Ya no decide la etapa: la decide `SaasOfferConfig.annualPublic` (interruptor de Plataforma ›
 * Precios, M41 lo siembra apagado). Queda como el default de parámetro de los builders (para los tests) y como la etapa
 * del respaldo. Es «lista» a propósito: ante la duda no se publica un precio anual que todavía no se puede cobrar.
 */
export const PRICING_STAGE: PricingStage = "lista";

/**
 * [GA OFE · C-OFE5] Lo que publica la cara pública cuando la base no responde (base caída en el build o en la
 * regeneración ISR, fila ausente o que no valida). Siempre etapa «lista»: el render es el de antes de M41.
 */
export const FALLBACK_PUBLIC_OFFER: Readonly<{ offer: MarketingOffer; stage: PricingStage }> = Object.freeze({
  offer: OFFER_DEFAULTS,
  stage: PRICING_STAGE,
});

/**
 * La oferta tal como rige en una etapa: en `"lista"` no hay descuento anual ni oferta lanzamiento (no se puede pagar el
 * año todavía). En `"anual"`, la oferta sin cambios.
 */
export function offerForStage(offer: MarketingOffer, stage: PricingStage): MarketingOffer {
  if (stage === "anual") return offer;
  return { ...offer, annualDiscountPct: 0, launch: { ...offer.launch, enabled: false } };
}

const MONTHS_PER_YEAR = 12;

function assertCents(name: string, cents: number): void {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError(`[marketing/offer] ${name} tiene que ser un entero de centavos ≥ 0: ${cents}`);
}

function assertPct(pct: number): void {
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw new RangeError(`[marketing/offer] el descuento tiene que ser un entero entre 0 y 100: ${pct}`);
}

/** División entera redondeando al más cercano, la mitad hacia arriba. Solo enteros ≥ 0. */
function divRoundHalfUp(n: number, d: number): number {
  const shifted = n + Math.floor(d / 2);
  return (shifted - (shifted % d)) / d;
}

/** División entera hacia arriba. Solo enteros ≥ 0. */
function divCeil(n: number, d: number): number {
  const shifted = n + d - 1;
  return (shifted - (shifted % d)) / d;
}

/**
 * Total del año pagando adelantado, en centavos: doce meses de lista menos el descuento.
 *
 * Redondeo: al centavo más cercano, la mitad hacia arriba. Con los precios de lista en pesos enteros y un descuento
 * entero la cuenta da exacta y el redondeo no actúa ($ 29.900 × 12 × 90 / 100 = $ 322.920); queda escrito para un
 * precio con centavos, donde `lista × 12 × (100 − descuento)` puede no ser múltiplo de 100.
 */
export function annualTotalCents(listCents: number, discountPct: number = OFFER_DEFAULTS.annualDiscountPct): number {
  assertCents("el precio de lista", listCents);
  assertPct(discountPct);
  return divRoundHalfUp(listCents * MONTHS_PER_YEAR * (100 - discountPct), 100);
}

/**
 * Mensual equivalente pagando el año, en centavos: el total del año dividido por doce. Es el número grande de
 * `/precios` (§2b: «en grande el precio mensual equivalente pagando el año»).
 *
 * Redondeo: hacia ARRIBA al centavo. Si el total no es múltiplo de doce, el equivalente publicado por doce tiene que
 * dar igual o más que lo que se cobra, nunca menos: un precio grande que promete un centavo menos de lo que sale es
 * publicidad engañosa, uno que promete un centavo más no. Con los precios de hoy la división es exacta.
 */
export function annualMonthlyEquivalentCents(listCents: number, discountPct: number = OFFER_DEFAULTS.annualDiscountPct): number {
  return divCeil(annualTotalCents(listCents, discountPct), MONTHS_PER_YEAR);
}

/** Lo que se deja de pagar en el año frente a doce meses de lista, en centavos. */
export function annualSavingsCents(listCents: number, discountPct: number = OFFER_DEFAULTS.annualDiscountPct): number {
  return listCents * MONTHS_PER_YEAR - annualTotalCents(listCents, discountPct);
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * ¿Rige la oferta lanzamiento ese día? `today` es la fecha de Argentina como `YYYY-MM-DD` (`toARDateKey` de
 * `lib/datetime-ar.ts`): comparar strings con ese formato es comparar fechas, sin armar un `Date` en la zona del host.
 * Sin `today` solo se mira el interruptor (sirve mientras no haya fechas cargadas).
 */
export function isLaunchOfferOn(offer: MarketingOffer, today?: string): boolean {
  const { enabled, startsOn, endsOn, plans } = offer.launch;
  if (!enabled || plans.length === 0) return false;
  if (today === undefined) return startsOn === null && endsOn === null;
  if (!YMD.test(today)) throw new RangeError(`[marketing/offer] fecha inválida: ${today}`);
  if (startsOn !== null && today < startsOn) return false;
  if (endsOn !== null && today > endsOn) return false;
  return true;
}

/** ¿En ese plan el Sitio va bonificado pagando el año? (Individual no entra: D-GA-2.) */
export function siteBonusApplies(offer: MarketingOffer, plan: SaasPlan, today?: string): boolean {
  return isLaunchOfferOn(offer, today) && offer.launch.plans.includes(plan);
}

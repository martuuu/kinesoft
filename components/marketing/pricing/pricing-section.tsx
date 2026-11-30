import Link from "next/link";
import type { PublicPlan } from "@/lib/saas-plans-public";
import { gaAttrs } from "@/lib/analytics/events";
import { PRECIOS_PATH } from "@/lib/marketing/routes";
import { OFFER_DEFAULTS, PRICING_STAGE, type MarketingOffer, type PricingStage } from "@/lib/marketing/offer";
import { contactHref } from "@/lib/support-contact";
import { cx } from "@/components/marketing/kit/parts";
import { RISE_DOT, rise, riseLine, rv } from "@/components/marketing/motion";
import { HEADER_ON_CLARO } from "@/components/marketing/shell";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { NBSP, NO_PRICING_FLAGS, buildPricing, type PlanRow, type PricingFlags, type PricingModel } from "./model";
import s from "./pricing.module.css";

/**
 * [GA WEB-2 PRE · plan «GA» §5.2, §2b y §2c] Precios del sitio de la marca: el encabezado con el interruptor «Pagar
 * mensual» y un renglón por plan. Diseño aprobado: `brand-kit/prototipos/lab-4-sistema` (`landing-paginas.html`
 * `/precios` y la sección de precios de `landing-home.html`; `_fuente/kit.css` «Precios»).
 *
 * Dos variantes del mismo bloque:
 *   - `full`: la primera pantalla de `/precios`. Trae el `<h1>`, deja el aire del encabezado flotante y avisa que abre
 *     sobre fondo claro (`HEADER_ON_CLARO`).
 *   - `teaser`: la sección de la home (`<section id="precios">` con `<h2>`), con el link a la comparación completa.
 *
 * Regla de presentación (decisiones de Martin, §2b y §2c, literal): «en grande el precio mensual equivalente pagando el
 * año, y debajo el precio regular»; «el precio regular no se tacha: va más chico»; el interruptor «Pagar mensual»
 * «muestra los precios de lista y saca el Sitio bonificado», «con la leyenda debajo de que pagando el año el sitio web
 * va bonificado». Los precios no ruedan al cambiar (NOTAS de LAB-4: un número que cuenta parece sin definir).
 *
 * Cero JS propio. Server component; el interruptor es un `<input type="checkbox" role="switch">` y los dos modos
 * conviven en el HTML: el CSS muestra uno con `:has()` (`pricing.module.css`, «Modos»). Sin JS funciona igual; en un
 * navegador sin `:has()` queda el modo anual y el interruptor se esconde.
 *
 * GA4 (`lib/analytics/events.ts`), sin JS propio tampoco: son atributos que lee el script en línea.
 *   - `pricing_toggle`: va en los DOS rótulos del interruptor (se ve uno por vez), cada uno con el período al que
 *     lleva. No va en el `<input>` porque un atributo no puede seguir al estado: diría «mensual» también al volver. El
 *     clic en el rótulo dispara además el clic sintético del input, que no lleva atributo: sale un evento, no dos. El
 *     cambio con la barra espaciadora no se mide (queda sub-contado, nunca mal contado).
 *   - `select_plan`: en el link de cada plan, dos por plan (uno por modo) para que lleve el período a la vista.
 *
 * Lo que NO dice, a propósito: días de prueba (llegan con BIL; hasta entonces no se prometen) y ningún precio tachado.
 * Sin precio cargado en Plataforma (`priceCents` null, que es prod hoy) el renglón dice «Consultá».
 *
 * Ámbito del interruptor (`PRICING_SCOPE_CLASS`): quien monte más bloques que dependen del modo (la comparación de
 * `/precios`) envuelve todo en un elemento con esa clase; `PricingSection` también la lleva, así que sola (la home)
 * funciona sin envoltorio.
 *
 * Una diferencia con el prototipo: cada plan suma su link «Creá tu cuenta» debajo del precio (el diseño solo tenía
 * «Escribinos» en Libre). Sin él la página de precios no tenía por dónde elegir un plan ni qué medir con `select_plan`.
 * [GA-5-ZF M2] El alta (`/signup`) todavía no toma el plan elegido: todas las cuentas nacen igual y el plan se cambia
 * después desde Configuración. Por eso el link es el mismo en todos los planes y la nota debajo de los planes lo
 * aclara (`SIGNUP_PLAN_NOTE`), en vez de sugerir que la cuenta se crea con ese plan. [GA-5-ZF M3] Va como `<a>` plano (navegación dura, barrera 4 de GA4).
 *
 * [GA-5-ZF A1] Etapa (`stage`, default `PRICING_STAGE` de `lib/marketing/offer.ts`): en `"lista"` (hoy, sin cobro del
 * año) el renglón muestra el precio de lista en grande, sin interruptor, sin total del año y sin línea del Sitio; todo
 * lo de arriba sobre el anual rige solo en `"anual"`.
 */

export type PricingVariant = "full" | "teaser";

export type PricingSectionProps = {
  /** `getPublicPlanCatalog()`. `[]` (la base no respondió en el build) → sin planes, solo el contacto. */
  plans: readonly PublicPlan[];
  variant: PricingVariant;
  /** Oferta y descuento; default, los de código (`lib/marketing/offer.ts`) hasta M41. */
  offer?: MarketingOffer;
  flags?: PricingFlags;
  /** Fecha de Argentina (`YYYY-MM-DD`): solo hace falta si la oferta tiene fechas. */
  today?: string;
  /** [GA-5-ZF A1] Etapa de la presentación; default `PRICING_STAGE`. */
  stage?: PricingStage;
  /** `location` de los eventos de GA4 (un token). Default: `precios` en la página, `home_precios` en la home. */
  gaLocation?: string;
};

/** Clase del ámbito del interruptor: ver `scopeClassName` en la cabecera. */
export const PRICING_SCOPE_CLASS: string = s.scope;
/** Se ve solo pagando el año (el modo por defecto). */
export const ANNUAL_ONLY_CLASS: string = s.mAnio;
/** Se ve solo con «Pagar mensual» prendido. */
export const MONTHLY_ONLY_CLASS: string = s.mMes;

const SWITCH_ID = "precios-pagar-mensual";
/**
 * [HF-WEB1] Nombre accesible del interruptor: fijo, porque es la acción que prende (apagado = pago anual, el modo por
 * defecto). El estado lo anuncia el `checked` nativo del checkbox con `role="switch"` (sin JS no hay `aria-checked`
 * que pueda seguirlo; el nativo sí). Prod, 29-nov: el rótulo visible también decía «Pagar mensual» en los dos modos y,
 * con el interruptor en el año, parecía que el mensual estaba elegido. Ahora el rótulo visible dice el modo actual.
 */
const SWITCH_LABEL = "Pagar mensual";
/** [HF-WEB1] Rótulo visible con el interruptor apagado (se ve el equivalente pagando el año). */
export const SWITCH_ANNUAL_TEXT = "Pago anualizado";
/** [HF-WEB1] Rótulo visible con «Pagar mensual» prendido (precios de lista, mes a mes). */
export const SWITCH_MONTHLY_TEXT = "Pago mensual";


/** Tope de puntos «uno por persona»: más de esto ya no se cuenta de un vistazo (y Libre va con «+»). */
const MAX_DOTS = 12;

function Seats({ row, fallback }: { row: PlanRow; fallback: number }) {
  const n = Math.min(row.seats ?? fallback, MAX_DOTS);
  return (
    <span className={cx(s.pp, row.seats === null && s.ppMore)} aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

function SiteLine({ row, model }: { row: PlanRow; model: PricingModel }) {
  // [GA-5-ZF A1] En «lista» el Sitio no tiene precio publicado (se consulta): el renglón del plan no lo nombra.
  if (model.stage === "lista") return null;
  const once = <>Sitio web: {model.sitePrice} por única vez</>;
  if (!row.siteBonus) return <span className={cx(s.gift, s.giftOff)}>{once}</span>;
  return (
    <>
      <span className={cx(s.gift, s.mAnio)}>+ Sitio web bonificado</span>
      <span className={cx(s.gift, s.giftOff, s.mMes)}>{once}</span>
    </>
  );
}

/** [GA-5-ZF M2] Aclaración debajo de los planes: el alta no toma el plan elegido (todas nacen igual). */
export const SIGNUP_PLAN_NOTE = "La cuenta se crea igual desde cualquier plan; el plan lo cambiás después, desde Configuración.";

function SignupLinks({ row, titleId, model, location }: { row: PlanRow; titleId: string; model: PricingModel; location: string }) {
  // `aria-describedby`: los links dicen lo mismo en los tres planes; el lector los distingue por el nombre del plan.
  // `<a>` y no `next/link` (GA-5-ZF M3): al alta se entra con navegación dura (barrera 4 de GA4).
  const common = { href: SIGNUP_CTA.href, "aria-describedby": titleId };
  if (!row.gaPlan) {
    return (
      <a {...common} className={cx(s.tlink, s.cta)}>
        {SIGNUP_CTA.label}
      </a>
    );
  }
  if (!model.hasPrices || model.stage === "lista") {
    // Sin interruptor (sin precios, o en la etapa «lista»): un solo link, sin período.
    return (
      <a {...common} className={cx(s.tlink, s.cta)} {...gaAttrs("select_plan", { plan: row.gaPlan, location })}>
        {SIGNUP_CTA.label}
      </a>
    );
  }
  return (
    <>
      <a
        {...common}
        className={cx(s.tlink, s.cta, s.mAnio)}
        {...gaAttrs("select_plan", { plan: row.gaPlan, period: "anual", location })}
      >
        {SIGNUP_CTA.label}
      </a>
      <a
        {...common}
        className={cx(s.tlink, s.cta, s.mMes)}
        {...gaAttrs("select_plan", { plan: row.gaPlan, period: "mensual", location })}
      >
        {SIGNUP_CTA.label}
      </a>
    </>
  );
}

function PlanPriceCell({ row, titleId, model, location }: { row: PlanRow; titleId: string; model: PricingModel; location: string }) {
  const p = row.price;
  if (p.kind === "custom") {
    return (
      <div className={s.price}>
        <span className={cx(s.n, s.nTxt)}>A medida</span>
        <span className={s.per}>Se consulta</span>
        <a
          className={cx(s.tlink, s.cta)}
          href={contactHref("plan-libre", row.plan)}
          aria-describedby={titleId}
          {...gaAttrs("cta_click", { cta: "contacto", location })}
        >
          Escribinos
        </a>
      </div>
    );
  }
  if (p.kind === "ask") {
    return (
      <div className={s.price}>
        <span className={cx(s.n, s.nTxt)}>Consultá</span>
        <a
          className={cx(s.tlink, s.cta)}
          href={contactHref("precio", row.plan)}
          aria-describedby={titleId}
          {...gaAttrs("cta_click", { cta: "contacto", location })}
        >
          Pedinos el precio
        </a>
        <SiteLine row={row} model={model} />
        <SignupLinks row={row} titleId={titleId} model={model} location={location} />
      </div>
    );
  }
  if (model.stage === "lista") {
    // [GA-5-ZF A1] Precio de lista en grande; nada del pago anual.
    return (
      <div className={s.price}>
        <span className={s.n}>{p.list}</span>
        <span className={s.per}>por mes</span>
        <span className={s.sub}>Se paga mes a mes</span>
        <SignupLinks row={row} titleId={titleId} model={model} location={location} />
      </div>
    );
  }
  return (
    <div className={s.price}>
      <span className={cx(s.n, s.mAnio)}>{p.equivalent}</span>
      <span className={cx(s.n, s.mMes)}>{p.list}</span>
      <span className={s.per}>por mes</span>
      <span className={cx(s.sub, s.mAnio)}>Pagando el año: {p.annualTotal} en un pago</span>
      {/* El precio regular va más chico y SIN tachar (decisión de Martin, §2c). Sin descuento no hay regular que mostrar. */}
      {p.discounted ? <span className={cx(s.sub, s.mAnio)}>Precio regular: {p.list} por mes</span> : null}
      <span className={cx(s.sub, s.mMes)}>Se paga mes a mes</span>
      {p.discounted ? <span className={cx(s.sub, s.mMes)}>Pagando el año: {p.equivalent} por mes</span> : null}
      <SiteLine row={row} model={model} />
      <SignupLinks row={row} titleId={titleId} model={model} location={location} />
    </div>
  );
}

function PlanRowItem({ row, i, model, location }: { row: PlanRow; i: number; model: PricingModel; location: string }) {
  const titleId = `plan-${row.plan.toLowerCase()}`;
  return (
    // [GA WEB-PUL 9] «A medida» no es un monto: en el celular su renglón lee título → descripción → precio (`.rowWord`).
    <li {...rv({ i, className: cx(s.row, s.hov, row.price.kind === "custom" && s.rowWord) })} data-plan={row.plan}>
      <div className={s.hn}>
        <h3 id={titleId}>{row.label}</h3>
        <Seats row={row} fallback={model.maxSeats ?? 10} />
      </div>
      <p className={s.who}>
        <b>{row.chip}</b>
        {row.who}
      </p>
      <PlanPriceCell row={row} titleId={titleId} model={model} location={location} />
    </li>
  );
}

export function PricingSection({
  plans,
  variant,
  offer = OFFER_DEFAULTS,
  flags = NO_PRICING_FLAGS,
  today,
  gaLocation,
  stage = PRICING_STAGE,
}: PricingSectionProps) {
  const model = buildPricing(plans, offer, flags, today, stage);
  const annual = model.stage === "anual";
  const full = variant === "full";
  const location = gaLocation ?? (full ? "precios" : "home_precios");
  const Title = full ? "h1" : "h2";
  const hasRows = model.rows.length > 0;

  return (
    <section
      id={full ? undefined : "precios"}
      aria-labelledby="precios-title"
      className={cx(s.scope, s.section, full ? s.full : s.teaser)}
      data-tone="claro"
      {...(full ? HEADER_ON_CLARO : {})}
    >
      <div className={s.w}>
        <div className={s.hd}>
          <div className={s.hdTitle}>
            {full ? <p className={s.kick}>Planes y precios</p> : null}
            <Title id="precios-title" {...rise({ className: s.title })}>
              <span {...riseLine(0)}>
                <span>
                  Precios
                  <i className={cx(s.fin, RISE_DOT)} aria-hidden="true" />
                </span>
              </span>
            </Title>
          </div>

          {hasRows && annual ? (
            <div {...rv({ fade: true, className: s.ctl })}>
              {model.hasPrices ? (
                <div className={s.sw}>
                  <input id={SWITCH_ID} className={s.bill} type="checkbox" role="switch" aria-label={SWITCH_LABEL} />
                  <span className={s.swTrack} aria-hidden="true" />
                  <label htmlFor={SWITCH_ID} className={cx(s.swLabel, s.mAnio)} {...gaAttrs("pricing_toggle", { period: "mensual", location })}>
                    {SWITCH_ANNUAL_TEXT}
                  </label>
                  <label htmlFor={SWITCH_ID} className={cx(s.swLabel, s.mMes)} {...gaAttrs("pricing_toggle", { period: "anual", location })}>
                    {SWITCH_MONTHLY_TEXT}
                  </label>
                </div>
              ) : null}
              <p>
                {/* La leyenda del interruptor (§2c): el sitio bonificado se lee en los dos modos; en mensual recuerda lo
                    que se pierde. GA WA2 · ZF3 (ZG-4): en anual iba «Pagando el año tenés 15 % de descuento.» y, abajo,
                    «Pagando el año, el sitio web va bonificado en …»: dos frases seguidas con el mismo arranque. En anual
                    va UNA frase con las dos cosas; en mensual, la de lista y la del sitio (no se repite el arranque). */}
                {model.discountPct > 0 ? (
                  <>
                    <span className={s.mAnio}>
                      Pagando el año tenés {model.discountPct}
                      {NBSP}% de descuento
                      {model.offerOn ? <> y, en {model.bonusPlans}, el sitio web bonificado.</> : "."}
                    </span>
                    <span className={s.mMes}>
                      Precios de lista, mes a mes.
                      {model.offerOn ? <> Pagando el año, el sitio web va bonificado en {model.bonusPlans}.</> : null}
                    </span>
                  </>
                ) : model.offerOn ? (
                  <>Pagando el año, el sitio web va bonificado en {model.bonusPlans}.</>
                ) : null}
              </p>
            </div>
          ) : null}
        </div>

        {!hasRows ? <p className={s.empty}>Escribinos y te pasamos los precios.</p> : null}

        <ul className={s.rows} role="list">
          {model.rows.map((row, i) => (
            <PlanRowItem key={row.plan} row={row} i={i} model={model} location={location} />
          ))}
          <PlanRowItem row={model.custom} i={model.rows.length} model={model} location={location} />
        </ul>

        {hasRows ? (
          <div className={s.legal}>
            <p>Precios finales en pesos argentinos.</p>
            <p>{SIGNUP_PLAN_NOTE}</p>
            {model.offerOn ? (
              <p className={s.mAnio}>
                Oferta lanzamiento: el Sitio va bonificado pagando el año al empezar, en {model.bonusPlans}, y se mantiene
                mientras la suscripción esté paga.
              </p>
            ) : null}
          </div>
        ) : null}

        {!full ? (
          <p {...rv({ className: s.more })}>
            <Link className={s.tlink} href={PRECIOS_PATH} {...gaAttrs("cta_click", { cta: "ver_precios", location })}>
              Comparar los planes en detalle
            </Link>
          </p>
        ) : null}
      </div>
    </section>
  );
}

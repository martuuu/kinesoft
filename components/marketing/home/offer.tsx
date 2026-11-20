import { SiteScene } from "@/components/scenes/site";
import { gaAttrs } from "@/lib/analytics/events";
import { formatARS } from "@/lib/format";
import type { MarketingOffer } from "@/lib/marketing/offer";
import { PRECIOS_PATH } from "@/lib/marketing/routes";
import { SITE_PRO_HREF, offerValidity, type PricingModel } from "@/components/marketing/pricing";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { rv } from "@/components/marketing/motion";
import { HOME_OFFER } from "./content";
import { Cta, Ghost, Titular, cx, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «Tu sitio web y la oferta lanzamiento»: EL bloque lima de la página (uno solo por página, brief de
 * la corrida 5). Diseño: `<section class="offer">` de `landing-home.html`.
 *
 * **De dónde sale cada valor:** el precio del Sitio, los planes con la bonificación y si la oferta rige vienen del
 * mismo `PricingModel` que pinta los precios (`buildPricing` sobre `lib/marketing/offer.ts`, defaults en código hasta
 * M41). Acá no hay ningún monto escrito: si Plataforma cambia el precio o apaga la oferta, este bloque cambia con
 * `/precios`.
 *
 * Diferencias con el prototipo, a propósito:
 *  - Mostraba «$ 149.000» tachado sobre el «$ 0». Martin decidió que el precio regular no se tacha (§2c): va al lado,
 *    más chico, como en `/precios`.
 *  - Sin «Vigencia» mientras la oferta no tenga fechas (D-GA-4) y sin el link a «condiciones» (la página no existe):
 *    eran pendientes del prototipo, no diseño.
 *  - «Ver ejemplos de sitio» no tiene a dónde llevar hasta SIT: el segundo botón es «Creá tu cuenta».
 *  - Sin días de prueba (brief).
 *  - La escena es el sitio en su nivel Base (`SiteScene`, la que existe): la del prototipo dibujaba el nivel Sitio.
 * Con la oferta apagada (o fuera de fecha) el bloque cuenta el sitio y sus tres niveles, sin la bonificación.
 *
 * [GA-5-ZF A1] En la etapa «lista» (`model.stage`, default `PRICING_STAGE`; el Sitio con niveles llega con SIT/M42) el
 * bloque cuenta el Base, que existe hoy, y «Sitio» / «Sitio PRO» van como «Consultanos» por contacto: sin precio, sin
 * «tres estilos» y sin bonificación (la oferta ya viene apagada en el modelo).
 */
export function Offer({ model, offer }: { model: PricingModel; offer: MarketingOffer }) {
  const c = HOME_OFFER;
  const on = model.offerOn;
  const validity = on ? offerValidity(offer) : null;
  const lv = c.levels;
  const lista = model.stage === "lista";
  return (
    <section className={cx(s.sx, s.offer, tone("lima"))} id="oferta" aria-labelledby="oferta-titulo">
      <div className={s.w}>
        <div className={s.offerG}>
          <div className={s.offerMain}>
            <p className={cx(s.mono, s.pillK)}>{on ? c.tag : c.tagOff}</p>
            <Titular id="oferta-titulo" lines={on ? c.headline : c.headlineOff} className={s.offerTitle} />
            <div className={s.offerB}>
              {on ? (
                <p {...rv({ fade: true, className: s.offerN })}>
                  <b>{formatARS(0)}</b>
                  <span>Precio regular: {model.sitePrice} por única vez</span>
                </p>
              ) : null}
              <p className={s.offerText}>
                {lista ? (
                  c.leadLista
                ) : on ? (
                  <>
                    En los planes {model.bonusPlans}, pagando el año al empezar. El Sitio es la página de tu consultorio,
                    con turnos, servicios, profesionales y contacto: vale {model.sitePrice} por única vez y con la oferta
                    queda bonificado mientras tu suscripción esté paga.
                  </>
                ) : (
                  <>
                    Cada consultorio tiene su página, con el acceso a su turnero. El nivel Sitio la completa con
                    servicios, profesionales y contacto: vale {model.sitePrice} por única vez.
                  </>
                )}
              </p>
            </div>
            <div className={cx(s.ctas, s.offerCtas)}>
              <Cta href={PRECIOS_PATH} ink cta="ver_precios" location="home_oferta">
                {c.pricing}
              </Cta>
              <Ghost href={SIGNUP_CTA.href} cta="probar_gratis" location="home_oferta">
                {SIGNUP_CTA.label}
              </Ghost>
            </div>
          </div>
          <div {...rv({ className: s.offerSite })} aria-hidden="true">
            <SiteScene />
          </div>
        </div>
        <ul {...rv({ className: s.lvls })}>
          <li>
            <h3>
              {lv.base.name} <span>{lv.base.price}</span>
            </h3>
            <p>{lv.base.text}</p>
          </li>
          <li>
            <h3>
              {lv.sitio.name} <span>{lista ? c.consult : `${model.sitePrice} por única vez`}</span>
            </h3>
            {lista ? (
              <p>
                {lv.sitio.textLista}{" "}
                <a className={s.tlink} href={SITE_PRO_HREF} {...gaAttrs("cta_click", { cta: "contacto", location: "home_sitio" })}>
                  {lv.pro.ctaLista}
                </a>
              </p>
            ) : (
              <p>{lv.sitio.text}</p>
            )}
          </li>
          <li>
            <h3>
              {lv.pro.name} <span>{lista ? c.consult : lv.pro.price}</span>
            </h3>
            <p>
              {lista ? lv.pro.textLista : lv.pro.text}{" "}
              <a className={s.tlink} href={SITE_PRO_HREF} {...gaAttrs("cta_click", { cta: "contacto", location: "home_sitio_pro" })}>
                {lista ? lv.pro.ctaLista : lv.pro.cta}
              </a>
            </p>
          </li>
        </ul>
        {validity ? <p className={s.offerLegal}>Oferta válida {validity}.</p> : null}
      </div>
    </section>
  );
}

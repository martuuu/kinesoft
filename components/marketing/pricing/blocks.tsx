import { Fragment } from "react";
import Link from "next/link";
import { GA_FAQ_ATTR, gaAttrs, gaParamAttr } from "@/lib/analytics/events";
import { formatARS } from "@/lib/format";
import type { MarketingOffer } from "@/lib/marketing/offer";
import { cx } from "@/components/marketing/kit/parts";
import { RISE_DOT, rise, riseLine } from "@/components/marketing/motion";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import type { PricingFaqItem } from "./faq";
import { ArrowMark, CheckMark, PlusMark } from "./icons";
import { SITE_CONSULT_LABEL, SITE_PRO_HREF, type CompareCell, type CompareModel, type PricingModel } from "./model";
import b from "./blocks.module.css";
import p from "./pricing.module.css";

/**
 * [GA WEB-2 PRE · plan «GA» §5.2] Los bloques de `/precios` que van debajo de los renglones de plan
 * (`pricing-section.tsx`): la oferta lanzamiento, el Sitio en tres niveles, la comparación, las preguntas y el cierre.
 * Diseño aprobado: `brand-kit/prototipos/lab-4-sistema/landing-paginas.html`, vista `/precios`.
 *
 * Todos son server components sin estado y sin JS propio (C-F7). Lo que cambia sin JS es CSS:
 *   - la comparación en el celular muestra un plan por vez con radios (`blocks.module.css`);
 *   - la celda «Nivel Sitio» sigue al interruptor «Pagar mensual» con las clases de modo de `pricing.module.css`, así
 *     que estos bloques tienen que vivir dentro del mismo ámbito que el interruptor (`PRICING_SCOPE_CLASS`).
 *
 * Diferencias con el prototipo, a propósito:
 *   - La oferta mostraba «$ 149.000» tachado junto al «$ 0». Martin decidió que el precio regular no se tacha (§2c): va
 *     al lado, más chico, como en los planes.
 *   - Sin «Vigencia» mientras la oferta no tenga fechas (D-GA-4): era un pendiente del prototipo, no diseño.
 *   - El cierre no promete días de prueba (llegan con BIL) y no lleva la Bruma ni el logo que se dibuja: ese cierre es
 *     común a todas las páginas y todavía no existe como pieza compartida; cuando exista, reemplaza a `PricingClosing`.
 */


/** `location` de GA4 de los bloques de la página (un token). */
const LOCATION = "precios";

// ─── Oferta lanzamiento ──────────────────────────────────────────────────────────────────────────────────────────────

const dmy = (ymd: string) => ymd.split("-").reverse().join("/");

/** «del 01/12/2026 al 31/01/2027», «hasta el …», «desde el …» o `null` si la oferta no tiene fechas. */
export function offerValidity(offer: MarketingOffer): string | null {
  const { startsOn, endsOn } = offer.launch;
  if (startsOn && endsOn) return `del ${dmy(startsOn)} al ${dmy(endsOn)}`;
  if (endsOn) return `hasta el ${dmy(endsOn)}`;
  if (startsOn) return `desde el ${dmy(startsOn)}`;
  return null;
}

export function OfferBand({ model, offer }: { model: PricingModel; offer: MarketingOffer }) {
  if (!model.offerOn) return null;
  const validity = offerValidity(offer);
  return (
    <section id="oferta" aria-labelledby="oferta-title" className={cx(b.sec, b.offer)}>
      <div className={cx(b.w, b.of)}>
        <div>
          <p className={cx(b.mono, b.ofTag)}>Oferta lanzamiento</p>
          <h2 id="oferta-title" className={b.ofTitle}>
            Pagando el año, tu sitio web va bonificado
            <i className={b.fin} aria-hidden="true" />
          </h2>
          <p className={b.ofN}>
            <b>{formatARS(0)}</b>
            <span>Precio regular: {model.sitePrice} por única vez</span>
          </p>
        </div>
        <ul className={b.ofC} role="list">
          <li>
            <CheckMark />
            <span>
              <b>Para quién:</b> planes {model.bonusPlans}, pagando el año al empezar.
            </span>
          </li>
          <li>
            <CheckMark />
            <span>
              <b>Qué incluye:</b> el nivel Sitio, que vale {model.sitePrice} por única vez.
            </span>
          </li>
          <li>
            <CheckMark />
            <span>
              <b>Hasta cuándo lo tenés:</b> mientras tu suscripción esté paga.
            </span>
          </li>
          <li>
            <CheckMark />
            <span>
              <b>Si cancelás:</b> tu página vuelve al nivel Base. Conservás tu link, tu turnero y todos tus datos.
            </span>
          </li>
          {validity ? (
            <li>
              <CheckMark />
              <span>
                <b>Vigencia:</b> {validity}.
              </span>
            </li>
          ) : null}
        </ul>
      </div>
    </section>
  );
}

// ─── El Sitio, en tres niveles ───────────────────────────────────────────────────────────────────────────────────────

/**
 * [GA-5-ZF A1] En la etapa «lista» el Sitio con niveles todavía no existe (llega con SIT, M42): se cuenta el Base, que
 * es lo que hay hoy (la página pública `/<slug>` con su turnero), y «Sitio» / «Sitio PRO» se consultan, sin precio, sin
 * «tres estilos» y sin el editor de Configuración.
 */
function SiteTiersLista() {
  const consult = (location: string) => (
    <a className={b.tlink} href={SITE_PRO_HREF} {...gaAttrs("cta_click", { cta: "contacto", location })}>
      Escribinos
    </a>
  );
  return (
    <section id="sitio-web" aria-labelledby="sitio-web-title" className={cx(b.sec, b.claro)} data-tone="claro">
      <div className={b.w}>
        <div className={b.secHd}>
          <p className={cx(b.mono, b.kick)}>Sitio web</p>
          <h2 id="sitio-web-title" className={b.d3}>
            La página de tu consultorio
          </h2>
        </div>
        <ul className={b.tri} role="list">
          <li>
            <p className={b.mono}>Incluido en todos los planes</p>
            <h3>Base</h3>
            <p>La página pública de tu consultorio, con tu link y el acceso para sacar turno.</p>
          </li>
          <li>
            <p className={b.mono}>{SITE_CONSULT_LABEL}</p>
            <h3>Sitio</h3>
            <p>Más secciones para la página de tu consultorio, armadas con vos. {consult("precios_sitio")}</p>
          </li>
          <li>
            <p className={b.mono}>{SITE_CONSULT_LABEL}</p>
            <h3>Sitio PRO</h3>
            <p>Dominio propio y un tema hecho para tu consultorio. {consult("precios_sitio_pro")}</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

export function SiteTiers({ model }: { model: PricingModel }) {
  if (model.stage === "lista") return <SiteTiersLista />;
  return (
    <section id="sitio-web" aria-labelledby="sitio-web-title" className={cx(b.sec, b.claro)} data-tone="claro">
      <div className={b.w}>
        <div className={b.secHd}>
          <p className={cx(b.mono, b.kick)}>Sitio web</p>
          <h2 id="sitio-web-title" className={b.d3}>
            Tu página, en tres niveles
          </h2>
        </div>
        <ul className={b.tri} role="list">
          <li>
            <p className={b.mono}>Incluido en todos los planes</p>
            <h3>Base</h3>
            <p>Tu logo, tu nombre, una frase y los accesos para sacar turno y para ingresar.</p>
          </li>
          <li>
            <p className={b.mono}>{model.sitePrice} por única vez</p>
            <h3>Sitio</h3>
            <p>
              Una página completa: turnos, servicios, profesionales, horarios, sedes, obras sociales y contacto, con un
              diseño prolijo y tus colores. La editás desde Configuración.
            </p>
          </li>
          <li>
            <p className={b.mono}>A presupuesto</p>
            <h3>Sitio PRO</h3>
            <p>
              Dominio propio, un tema hecho para tu consultorio y desarrollo a medida.{" "}
              <a className={b.tlink} href={SITE_PRO_HREF} {...gaAttrs("cta_click", { cta: "contacto", location: "precios_sitio_pro" })}>
                Pedí tu presupuesto
              </a>
            </p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// ─── Comparación ─────────────────────────────────────────────────────────────────────────────────────────────────────

function Cell({ cell }: { cell: CompareCell }) {
  switch (cell.kind) {
    case "yes":
      return (
        <td>
          <CheckMark />
          <span className="k-sr-only">Incluido</span>
        </td>
      );
    case "no":
      return (
        <td>
          <span className={b.no} aria-hidden="true">
            —
          </span>
          <span className="k-sr-only">No incluido</span>
        </td>
      );
    case "bonus":
      return (
        <td>
          <small className={p.mAnio}>
            <b>Bonificado</b> pagando el año
          </small>
          <small className={p.mMes}>{cell.text}</small>
        </td>
      );
    default:
      return (
        <td>
          <small>{cell.text}</small>
        </td>
      );
  }
}

/** Plan que abre elegido en el celular: el del medio del diseño. */
const DEFAULT_TAB = "CONSULTORIO";

export function PlanCompare({ compare }: { compare: CompareModel }) {
  const { columns, groups } = compare;
  // Sin planes que comparar (el catálogo vino vacío y queda solo el plan a medida) no hay tabla.
  if (columns.length < 2) return null;
  const picked = Math.max(
    0,
    columns.findIndex((c) => c.plan === DEFAULT_TAB)
  );
  return (
    <section id="comparacion" aria-labelledby="comparacion-title" className={cx(b.sec, b.app)} data-tone="app">
      <div className={b.w}>
        <div className={b.secHd}>
          <p className={cx(b.mono, b.kick)}>Comparación</p>
          <h2 id="comparacion-title" className={b.d3}>
            Qué incluye cada plan
          </h2>
          <p className={b.lead}>
            Todos los planes traen el núcleo completo. Cambian la cantidad de usuarios y lo que suma el trabajo en equipo.
          </p>
        </div>
        <div className={b.cmpW}>
          {/* Solo existe en el celular (CSS): elige qué columna de plan se ve. */}
          <div className={b.cmpTabs} role="radiogroup" aria-label="Plan que se muestra">
            {columns.map((c, i) => (
              <label key={c.plan} className={b.tab}>
                <input type="radio" name="precios-comparar" className={b[`cp${i + 1}`]} defaultChecked={i === picked} />
                {c.label}
              </label>
            ))}
          </div>
          <div className={b.cmpScroll}>
            <table className={b.cmp}>
              <caption className="k-sr-only">Qué incluye cada plan</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="k-sr-only">Función</span>
                  </th>
                  {columns.map((c) => (
                    <th key={c.plan} scope="col">
                      {c.label}
                      <small>{c.seats}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <Fragment key={g.title}>
                    <tr className={b.g}>
                      <th colSpan={columns.length + 1} scope="colgroup">
                        {g.title}
                      </th>
                    </tr>
                    {g.rows.map((row) => (
                      <tr key={row.label}>
                        <th scope="row">{row.label}</th>
                        {row.cells.map((cell, i) => (
                          <Cell key={columns[i].plan} cell={cell} />
                        ))}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── Preguntas ───────────────────────────────────────────────────────────────────────────────────────────────────────

export function PricingFaq({ items }: { items: readonly PricingFaqItem[] }) {
  return (
    <section id="preguntas" aria-labelledby="preguntas-title" className={cx(b.sec, b.claro)} data-tone="claro">
      <div className={b.w}>
        <div className={b.grp}>
          <div className={b.grpH}>
            <p className={b.mono}>Preguntas</p>
            <h2 id="preguntas-title" className={b.d3}>
              Sobre precios y pagos
            </h2>
            <p>
              ¿Otra duda?{" "}
              <Link className={b.tlink} href="/contacto" {...gaAttrs("cta_click", { cta: "contacto", location: "precios_preguntas" })}>
                Escribinos
              </Link>
              .
            </p>
          </div>
          <div className={b.faq}>
            {items.map((it, i) => {
              // La primera abre desplegada (diseño). Un `<details open>` dispara `toggle` al montarse: si llevara el
              // atributo de GA4, cada visita contaría una apertura que nadie hizo. Las demás se miden al abrirlas.
              const ga = i === 0 ? {} : { [GA_FAQ_ATTR]: it.id, [gaParamAttr("location")]: LOCATION };
              return (
                <details key={it.id} open={i === 0} {...ga}>
                  <summary>
                    {it.q}
                    <i aria-hidden="true">
                      <PlusMark />
                    </i>
                  </summary>
                  <p>{it.a}</p>
                </details>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── Cierre ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function PricingClosing() {
  return (
    <section id="cierre" aria-labelledby="cierre-title" className={b.end}>
      <div className={cx(b.w, b.endIn)}>
        <h2 id="cierre-title" {...rise({ className: b.endTitle })}>
          <span {...riseLine(0)}>
            <span>
              Empezá hoy
              <i className={cx(b.fin, RISE_DOT)} aria-hidden="true" />
            </span>
          </span>
        </h2>
        <div className={b.endB}>
          <p className={b.lead}>Creá tu cuenta y cambiá de plan cuando lo necesites, desde Configuración.</p>
          <div className={b.endBtns}>
            {/* `<a>` y no `next/link` (GA-5-ZF M3): al alta se entra con navegación dura (barrera 4 de GA4). */}
            <a className={b.btn} href={SIGNUP_CTA.href} {...gaAttrs("cta_click", { cta: "probar_gratis", location: "precios_cierre" })}>
              {SIGNUP_CTA.label}
              <i aria-hidden="true">
                <ArrowMark />
              </i>
            </a>
            <Link className={b.btnG} href="/contacto" {...gaAttrs("cta_click", { cta: "contacto", location: "precios_cierre" })}>
              Escribinos
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

import Link from "next/link";
import { GA_FAQ_ATTR, gaAttrs, gaParamAttr } from "@/lib/analytics/events";
import { AYUDA_PATH } from "@/lib/marketing/routes";
import type { FaqItem } from "@/components/landing/faq";
import { PlusIcon } from "@/components/marketing/kit/parts";
import { rv } from "@/components/marketing/motion";
import { HOME_FAQ } from "./content";
import { Kicker, Titular, cx, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «Lo que más nos preguntan». Diseño: `<section id="preguntas">` de `landing-home.html`.
 *
 * - **Una sola fuente:** las preguntas llegan por props desde `faqItems()` (`components/landing/faq.tsx`), la misma
 *   lista con la que la página arma el `FAQPage` del JSON-LD. Lo que lee Google es lo que se ve.
 * - `<details>` nativo: abre y cierra sin JS y con teclado.
 * - **GA4 (`faq_open`):** `data-ga-faq` lleva el `id` corto de la pregunta, nunca su texto. La primera abre desplegada
 *   (diseño) y NO lleva el atributo: un `<details open>` dispara `toggle` al montarse y cada visita contaría una
 *   apertura que nadie hizo (mismo criterio que `PricingFaq`).
 */

/** `location` de GA4 de este bloque (un token). */
const LOCATION = "home_preguntas";

export function HomeFaq({ items }: { items: readonly FaqItem[] }) {
  const c = HOME_FAQ;
  return (
    <section className={cx(s.sx, s.sec, tone("app"))} id="preguntas" aria-labelledby="preguntas-titulo">
      <div className={cx(s.w, s.qa)}>
        <div className={s.qaHd}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="preguntas-titulo" lines={c.headline} className={s.qaTitle} />
          <p {...rv({ className: s.body })}>
            ¿Tenés otra duda?{" "}
            {/* El formulario está en esta misma página, dos pantallas más abajo. */}
            <a className={s.tlink} href="#contacto" {...gaAttrs("cta_click", { cta: "contacto", location: LOCATION })}>
              Escribinos
            </a>{" "}
            o entrá al{" "}
            <Link className={s.tlink} href={AYUDA_PATH}>
              centro de ayuda
            </Link>
            .
          </p>
        </div>
        <div className={s.faq}>
          {items.map((it, i) => {
            const ga = i === 0 ? {} : { [GA_FAQ_ATTR]: it.id, [gaParamAttr("location")]: LOCATION };
            return (
              <details key={it.id} open={i === 0} {...ga}>
                <summary>
                  {it.q}
                  <i aria-hidden="true">
                    <PlusIcon />
                  </i>
                </summary>
                <p>{it.a}</p>
              </details>
            );
          })}
        </div>
      </div>
    </section>
  );
}

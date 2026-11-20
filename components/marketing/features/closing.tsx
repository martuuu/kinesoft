import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { PRECIOS_PATH } from "@/lib/marketing/routes";
import { FEATURES_CLOSING_COPY } from "@/lib/marketing/modulos";
import { rv } from "../motion";
import { Cta, GhostCta, Titular, cx } from "./parts";
import { Bruma } from "./patterns";
import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · cierre común de las dos páginas: Sky con Bruma, el Sello C y el CTA del alta
 * (`<section class="end">` de `_fuente/paginas.mjs`).
 *
 * Diferencias con el prototipo:
 *  - Decía «Probalo 14 días gratis · En todos los planes y sin tarjeta». Hasta BIL la prueba no es de 14 días en todos
 *    los planes (brief de la corrida 5, [GA-4B-ZF-5]): el CTA es «Creá tu cuenta» (`SIGNUP_CTA`), sin días.
 *  - El logo que se dibuja (animación A1) necesita `@property --a` en `globals.css`, que es de otro dueño: acá el sello
 *    va quieto y entra con el resto (handoff en el informe de la sesión).
 */
export function FeaturesClosing() {
  return (
    <section className={cx(s.end, s.sky)} id="cierre" aria-labelledby="cierre-titulo">
      <Bruma />
      <div className={cx(s.endIn, s.w)}>
        <span {...rv({ fade: true, className: s.endLogo })} aria-hidden="true">
          <svg viewBox="0.6 0 48 48" fill="none" focusable="false">
            <path className={s.endLogoC} d="M30.88 14.17 A12 12 0 1 0 30.88 33.83" />
            <circle className={s.endLogoDot} cx="36" cy="24" r="4.4" />
          </svg>
        </span>
        <Titular id="cierre-titulo" lines={FEATURES_CLOSING_COPY.headline} className={s.d2} />
        <div {...rv({ className: s.endB })}>
          <p className={s.lead}>{FEATURES_CLOSING_COPY.lead}</p>
          <Cta href={SIGNUP_CTA.href} cta="probar_gratis" location="cierre">
            {SIGNUP_CTA.label}
          </Cta>
          <GhostCta href={PRECIOS_PATH} cta="ver_precios" location="cierre">
            {FEATURES_CLOSING_COPY.pricing}
          </GhostCta>
        </div>
      </div>
    </section>
  );
}

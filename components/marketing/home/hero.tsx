import { AgendaScene } from "@/components/scenes/agenda";
import { cajaSceneView } from "@/components/scenes/caja.data";
import { PushToast } from "@/components/scenes/notification";
import { Pattern, PatternClip } from "@/components/marketing/kit/patterns";
import { SIGNUP_CTA } from "@/components/marketing/site-header";
import { rv } from "@/components/marketing/motion";
import { formatARS } from "@/lib/format";
import { PRECIOS_PATH } from "@/lib/marketing/routes";
import { HOME_HERO, homeFacts, type HomeFlags } from "./content";
import { Cta, Ghost, Kicker, Titular, cx, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · hero: Sky con Ondas de la C, el titular 1 (§2c) y la agenda viva. Diseño: `<section class="hero">` y
 * `<section class="facts">` de `landing-home.html`.
 *
 * GA WEB-Z VIS (diferencia con el prototipo, a propósito): allá la agenda salía por el borde derecho y colgaba 210 px
 * sobre la franja de hechos, y los dos recortes tapaban turnos. En el render real eso se leía roto, así que la banda
 * Sky contiene la agenda entera, la agenda entra en su columna (dos profesionales en el celular) y los recortes se
 * apoyan en sus bordes sin tapar un dato (`home.module.css`, «Hero»).
 *
 * - La agenda es la escena real (`AgendaScene`, con las constantes del producto) y corre sola al montar (`run="load"`):
 *   es CSS, no espera a la isla. El titular no usa `now`: es el LCP y la isla lo deja quieto si se llega de afuera.
 * - Los dos recortes (el aviso de la reserva y «Cobrado hoy») son de adorno: van en un contenedor
 *   `aria-hidden`. El monto y la cantidad salen de la Caja de la demo (`cajaSceneView`, D-GA-8): no hay cifras
 *   escritas a mano y el recorte dice lo mismo que la escena de la Caja de más abajo.
 * - Diferencia con el prototipo: decía «Probá 14 días gratis · Sin tarjeta · En todos los planes». Hasta BIL el sitio
 *   no promete días de prueba (brief de la corrida 5): el CTA es «Creá tu cuenta».
 */

/** `inert` como atributo crudo: React 18 no lo conoce y con `true` lo descarta (ver `components/scenes/kit-b.tsx`). */
const INERT: Record<string, string> = { inert: "" };

function HeroCash() {
  const v = cajaSceneView();
  return (
    <div className={cx(s.frag, s.fragCash)}>
      <small>Cobrado hoy</small>
      <strong>{formatARS(v.totalCents)}</strong>
      <span>{v.count} cobros · caja al día</span>
    </div>
  );
}

export function Hero() {
  const c = HOME_HERO;
  return (
    <section className={cx(s.sx, s.hero, tone("sky"))} aria-labelledby="home-titulo">
      <PatternClip tone="sky">
        <Pattern spec={{ kind: "ondas", fx: 0.85, fy: 0.37, k: 1.25 }} width={1600} height={700} uid="hero-d" only="desktop" />
        <Pattern spec={{ kind: "ondas", fx: 1.04, fy: 0.47, k: 1.35 }} width={800} height={1500} uid="hero-m" only="mobile" />
      </PatternClip>
      <div className={cx(s.w, s.heroIn)}>
        <Kicker>{c.kicker}</Kicker>
        <Titular as="h1" id="home-titulo" lines={c.headline} className={cx(s.d1, s.heroTitle)} />
        <div className={s.heroRow}>
          <div {...rv({ i: 4, className: s.heroCopy })}>
            <p className={s.lead}>{c.lead}</p>
            <div className={s.ctas}>
              <Cta href={SIGNUP_CTA.href} cta="probar_gratis" location="hero">
                {SIGNUP_CTA.label}
              </Cta>
              <Ghost href={PRECIOS_PATH} cta="ver_precios" location="hero">
                {c.pricing}
              </Ghost>
            </div>
            <p className={cx(s.mono, s.note)}>{c.note}</p>
          </div>
          <div {...rv({ className: s.board })}>
            <AgendaScene run="load" className={s.boardAgenda} />
            <div className={s.frags} aria-hidden="true" {...INERT}>
              <div className={cx(s.frag, s.fragPush)}>
                <PushToast />
              </div>
              <HeroCash />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** La franja de hechos, sobre Navy: lo que se puede afirmar sin cifras. */
export function Facts({ flags }: { flags: HomeFlags }) {
  return (
    <section className={cx(s.sx, s.facts, tone("navy"))} aria-label="En pocas palabras">
      <ul {...rv({ className: cx(s.w, s.factsList) })}>
        {homeFacts(flags).map((f) => (
          <li key={f.title}>
            <b>{f.title}</b>
            <span>{f.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

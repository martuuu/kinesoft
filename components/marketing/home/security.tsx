import Link from "next/link";
import { SEGURIDAD_PATH } from "@/lib/marketing/routes";
import { Pattern, PatternClip } from "@/components/marketing/kit/patterns";
import { rv } from "@/components/marketing/motion";
import { HOME_SECURITY, HOME_STEPS } from "./content";
import { Kicker, Titular, cx, nn, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «Seguridad y datos»: seis hechos que enlazan a `/seguridad`, sobre Navy con la Trama de puntos muy
 * baja (textura, no figura). Diseño: `<section class="sgd">` de `landing-home.html`.
 *
 * La Trama es la de `kit/patterns.tsx`. Su opacidad y la máscara que la funde hacia el texto van en un envoltorio
 * propio (`.sgdPat`) y no sobre la clase del patrón: pisar una clase de otro módulo de CSS depende del orden en que el
 * bundler los emite ([GA-WEB-1A-12]).
 */
export function Security() {
  const c = HOME_SECURITY;
  return (
    <section className={cx(s.sx, s.sec, tone("navy"))} id="seguridad" aria-labelledby="seguridad-titulo">
      <div className={s.sgdPat} data-enter="off">
        <PatternClip tone="navy">
          <Pattern spec={{ kind: "trama", cx: 0.03, cy: 1.03, R: 0.64, dens: 22 }} width={1600} height={1100} uid="sgd-d" only="desktop" />
          <Pattern spec={{ kind: "trama", cx: 0.98, cy: 0.1, R: 0.5, dens: 20 }} width={800} height={1060} uid="sgd-m" only="mobile" />
        </PatternClip>
      </div>
      <div className={cx(s.w, s.sgdG)}>
        <div className={s.sgdHd}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="seguridad-titulo" lines={c.headline} className={s.sgdTitle} />
          <p {...rv({ className: s.lead })}>{c.lead}</p>
          <p {...rv()}>
            <Link className={s.tlink} href={SEGURIDAD_PATH}>
              {c.more}
            </Link>
          </p>
        </div>
        <ol className={s.sgdRows}>
          {c.rows.map((r, i) => (
            <li key={r.title} {...rv({ i })}>
              <span className={s.sgdN} aria-hidden="true">
                {nn(i)}
              </span>
              <h3>{r.title}</h3>
              <p>{r.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/**
 * «Cómo empezás»: tres pasos sobre Sky, con la Cadena de trazos como banda al pie. Diseño: `<section class="how">`.
 * Sin días de prueba en el primer paso (brief de la corrida 5).
 */
export function Steps() {
  const c = HOME_STEPS;
  return (
    <section className={cx(s.sx, s.sec, s.how, tone("sky"))} id="empezar" aria-labelledby="empezar-titulo">
      <div className={s.howPat} data-enter="off">
        <PatternClip tone="sky">
          <Pattern spec={{ kind: "cadena", y: 0.78, k: 1.5, ecos: 7, rot: -5 }} width={1600} height={460} uid="how" />
        </PatternClip>
      </div>
      <div className={s.w}>
        <div className={s.secHd}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="empezar-titulo" lines={c.headline} className={s.d2} />
        </div>
        <ol className={s.steps}>
          {c.steps.map((st, i) => (
            <li key={st.title} {...rv({ i })}>
              <span className={s.stepN} aria-hidden="true">
                {i + 1}
              </span>
              <h3>{st.title}</h3>
              <p>{st.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

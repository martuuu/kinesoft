import { ImportarScene, PlanillaScene } from "@/components/scenes/importar";
import { play, rv } from "@/components/marketing/motion";
import { HOME_IMPORT } from "./content";
import { Kicker, Titular, cx, nn, tone } from "./parts";
import s from "./home.module.css";

/**
 * GA WEB-2 HOME · «¿Venís de otro sistema o de una planilla?»: importar pacientes en tres pasos, con la planilla y la
 * revisión como escenas. Diseño: `<section id="importar">` de `landing-home.html`.
 *
 * Las dos escenas cuentan un solo recorrido (la planilla → el mapeo → la revisión): comparten reloj en un contenedor
 * con `play()`, que arranca al entrar en pantalla.
 */
export function Importar() {
  const c = HOME_IMPORT;
  return (
    <section className={cx(s.sx, s.sec, tone("claro"))} id="importar" aria-labelledby="importar-titulo">
      <div className={cx(s.w, s.imp)}>
        <div className={s.impTxt}>
          <Kicker>{c.kicker}</Kicker>
          <Titular id="importar-titulo" lines={c.headline} className={s.impTitle} />
          <p {...rv({ className: s.lead })}>{c.lead}</p>
          <ol {...rv({ className: s.impSteps })}>
            {c.steps.map((st, i) => (
              <li key={st.title}>
                <span className={s.impN} aria-hidden="true">
                  {nn(i)}
                </span>
                <span>
                  <b>{st.title}</b> {st.text}
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div {...play({ className: s.impSc })} aria-hidden="true">
          <PlanillaScene soft className={s.impSheet} />
          <ImportarScene soft run="off" className={s.impReview} />
        </div>
      </div>
    </section>
  );
}

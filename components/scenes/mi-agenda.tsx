import "server-only";
import { formatARS } from "@/lib/format";
import { Avatar, Scene, cx, kit, type SceneProps } from "./kit-b";
import { miAgendaSceneView } from "./mi-agenda.data";
import s from "./mi-agenda.module.css";

/**
 * GA WEB-1c · Escenas III · «Mi agenda» de un profesional (Configuración › Mi agenda, CF2): sus días y horarios, sus
 * servicios con su precio y el interruptor «Mostrar mi precio en el turnero». Lo que cuenta: cada profesional arma
 * su agenda sin pedirle nada al consultorio. Ver en `mi-agenda.data.ts` por qué no es la lista del día del diseño.
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve `--p`.
 * Movimiento: aparecen los servicios y se prende el interruptor.
 */
const STEP = [s.step1, s.step2, s.step3];

export function MiAgendaScene({ className, run, soft }: SceneProps) {
  const v = miAgendaSceneView();
  return (
    <Scene name="mi-agenda" run={run} soft={soft} className={cx(s.root, className)}>
      <div className={kit.top}>
        <Avatar initials={v.pro.initials} color={v.pro.color} />
        <b className={kit.topTitle}>{v.tab}</b>
        <span className={kit.when}>{v.pro.name}</span>
      </div>

      <div className={cx(kit.pad, s.body)}>
        <section className={s.section}>
          <b className={s.h2}>{v.weekTitle}</b>
          <div className={s.week}>
            {v.week.map((d) => (
              <span key={d.day} className={s.dayChip}>
                <b>{d.day}</b>
                <em>{d.from}</em>
                <em>{d.until}</em>
              </span>
            ))}
          </div>
        </section>

        <section className={s.section}>
          <b className={s.h2}>{v.servicesTitle}</b>
          {v.services.map((sv, i) => (
            <div key={sv.id} className={cx(s.service, STEP[i % STEP.length])}>
              <i className={s.bar} style={{ background: sv.color }} />
              <span className={s.serviceName}>
                <b>{sv.name}</b>
                <em>{sv.durationMin} min</em>
              </span>
              <b className={kit.amount}>{formatARS(sv.priceCents)}</b>
            </div>
          ))}
        </section>

        <section className={s.section}>
          <b className={s.h2}>{v.turneroTitle}</b>
          <div className={s.switchRow}>
            <span className={s.switchText}>
              <b>{v.priceSwitch}</b>
              <em>{v.priceHint}</em>
            </span>
            <span className={s.switch}>
              <i className={s.knob} />
            </span>
          </div>
        </section>
      </div>
    </Scene>
  );
}

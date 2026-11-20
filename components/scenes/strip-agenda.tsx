import "server-only";
import { Avatar, Check, Scene, cx, type SceneProps } from "./kit-b";
import { stripAgendaSceneView } from "./strip-agenda.data";
import s from "./strip-agenda.module.css";

/**
 * GA WEB-1c · Escenas III · la tira del día: la jornada del jueves acostada, una fila por profesional, para el hero o
 * una banda angosta. Variante horizontal de `stripAgenda()` de `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs`
 * (el diseño la dibujaba como lista de un solo profesional; la banda pide el día entero en poco alto).
 *
 * Colores como la agenda (AGENTS §5): la barra es el servicio y el fondo es el estado; el «Hecho» lleva además el
 * tilde (el color nunca es el único canal). El profesional va por iniciales.
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve `--p`.
 * Movimiento: los turnos aparecen hora por hora y al final la línea de «ahora».
 */
const HOUR = [s.h0, s.h1, s.h2, s.h3, s.h4];

export function StripAgendaScene({ className, run, soft }: SceneProps) {
  const v = stripAgendaSceneView();
  return (
    <Scene name="strip-agenda" run={run} soft={soft} className={cx(s.root, className)}>
      {/* INT-5 (corrida 5): la fecha va en su propio renglón. En la columna del avatar (40u) «Jue 19 nov» no entraba y,
          sin cortar, pisaba la marca «08:00» de la pista. */}
      <span className={s.when}>{v.when}</span>
      <div className={s.axis}>
        <span />
        <div className={s.track}>
          {v.hours.map((h) => (
            <span key={h.label} className={s.hour} style={{ left: `${h.left}%` }}>
              {h.label}
            </span>
          ))}
        </div>
      </div>
      {v.rows.map((r) => (
        <div key={r.id} className={s.row}>
          <Avatar initials={r.initials} color={r.color} />
          <div className={s.track}>
            {r.blocks.map((b) => (
              <span
                key={b.id}
                className={cx(s.block, HOUR[b.hour] ?? HOUR[HOUR.length - 1])}
                data-status={b.status}
                style={{ left: `${b.left}%`, width: `${b.width}%` }}
              >
                <i className={s.bar} style={{ background: b.color }} />
                {b.status === "COMPLETED" ? <Check /> : null}
                <b className={s.name}>{b.name}</b>
              </span>
            ))}
          </div>
        </div>
      ))}
      <div className={s.nowRow}>
        <span />
        <div className={s.track}>
          <span className={s.now} style={{ left: `${v.now.left}%` }}>
            {v.now.label}
          </span>
        </div>
      </div>
    </Scene>
  );
}

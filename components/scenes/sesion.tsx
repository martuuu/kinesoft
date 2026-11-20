import "server-only";
import { Check, Scene, Tag, cx, kit, type SceneProps } from "./kit-b";
import { SESION_COPIED, sesionSceneView } from "./sesion.data";
import s from "./sesion.module.css";

/**
 * GA WEB-1c · Escenas III · una sesión del plan: los ejercicios y la maniobra que se hicieron, marcados de a uno, y las
 * anotaciones del profesional con el RPE. Reconstruye `sesion()` de `brand-kit/prototipos/lab-4-sistema/_fuente/
 * scenes.mjs` con lo que muestra Seguimiento › sesión (`components/seguimiento/session-detail.tsx`).
 *
 * Diferencias con el diseño, a favor del producto: el diseño ponía «Maniobra» / «Ejercicio» como pastilla y la app
 * muestra el grupo muscular debajo del nombre, series y reps como números y el botón «Hecho»; el encabezado dice
 * «Realizada», no «Hecho» (es el tag de la sesión, no del turno).
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve `--p`.
 */
const STEP = [s.step1, s.step2, s.step3, s.step4];

export function SesionScene({ className, run, soft }: SceneProps) {
  const v = sesionSceneView();
  return (
    <Scene name="sesion" run={run} soft={soft} className={cx(kit.pad, s.root, className)}>
      <div className={s.head}>
        <div className={s.headMain}>
          <b className={s.title}>{v.heading}</b>
          <em className={s.when}>{v.when}</em>
        </div>
        <Tag tone="done" check>
          {SESION_COPIED.done}
        </Tag>
      </div>

      <div className={s.list}>
        <b className={s.h2}>{SESION_COPIED.exercisesTitle}</b>
        {v.rows.map((r, i) => (
          <div key={r.order} className={s.row}>
            <span className={s.order}>{r.order}</span>
            <div className={s.name}>
              <b>{r.name}</b>
              <em>{r.muscleGroups}</em>
            </div>
            <span className={s.num}>
              <b>{r.sets}</b>
              <em>{SESION_COPIED.sets}</em>
            </span>
            <span className={s.num}>
              <b>{r.reps}</b>
              <em>{SESION_COPIED.reps}</em>
            </span>
            <span className={cx(s.status, STEP[i % STEP.length])}>
              <Check />
              {SESION_COPIED.exerciseDone}
            </span>
          </div>
        ))}
      </div>

      <div className={s.notes}>
        <b className={s.h2}>{SESION_COPIED.notesTitle}</b>
        <div className={s.notesBody}>
          <span className={s.rpe}>
            <em>{SESION_COPIED.rpe}</em>
            <b>{v.rpe}</b>
          </span>
          <span className={s.lines}>
            <i />
            <i />
            <i />
          </span>
        </div>
      </div>
    </Scene>
  );
}

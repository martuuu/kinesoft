import "server-only";
import { formatARS } from "@/lib/format";
import { Eyebrow, Scene, Tag, cx, kit, type SceneProps } from "./kit-b";
import { planSceneView } from "./plan.data";
import s from "./plan.module.css";

/**
 * GA WEB-1c · Escenas III · el plan de tratamiento: las sesiones (hechas, la próxima y las que faltan) y los pagos del
 * plan con la seña del plan (CF6b). Reconstruye `plan()` de `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs`
 * sobre el kit de las escenas (`kit-b.tsx`), con el mismo contrato: server, `aria-hidden` + `inert`, sin `href`, sin
 * hex, medidas en `--sc-u` y `run` decide quién mueve `--p`.
 *
 * El diseño traía tres figuras de ejercicios en el plan: acá no van, porque los ejercicios tienen su escena
 * (`ejercicios.tsx`, con las fotos 4:5 de F1) y el plan cuenta otra cosa: el avance y la plata.
 *
 * Movimiento: las sesiones hechas se van marcando de a una y al final aparece la seña pagada.
 */
const FILL = [s.f1, s.f2, s.f3, s.f4, s.f5];

/** `deposit={false}` (INT-5): sin la seña del plan pagada online (deploy con los cobros online apagados). */
export function PlanScene({ className, run, soft, deposit = true }: SceneProps & { deposit?: boolean }) {
  const v = planSceneView();
  let done = 0;
  return (
    <Scene name="plan" run={run} soft={soft} className={cx(kit.pad, s.root, className)}>
      <div className={s.head}>
        <div className={s.headMain}>
          <Eyebrow>{v.eyebrow}</Eyebrow>
          <b className={s.title}>{v.title}</b>
          <em className={s.sub}>{v.sub}</em>
        </div>
        <Tag tone="confirmed">{v.chip}</Tag>
      </div>

      <div className={s.dots}>
        {v.dots.map((d, i) => (
          <i key={i} className={cx(s.dot, d === "done" && s.done, d === "done" && FILL[done++ % FILL.length], d === "next" && s.next)} />
        ))}
      </div>
      <div className={s.meta}>
        <span>{v.progress}</span>
        <span>{v.next}</span>
      </div>

      <div className={s.money}>
        <Eyebrow>{v.paymentsTitle}</Eyebrow>
        <div className={s.totals}>
          {v.totals.map((t) => (
            <div key={t.label} className={s.total}>
              <span className={s.totalLabel}>{t.label}</span>
              <b className={s.totalAmount}>{formatARS(t.cents)}</b>
            </div>
          ))}
        </div>
        {deposit ? (
          <Tag tone="paid" check className={s.deposit}>
            {v.deposit}
          </Tag>
        ) : null}
      </div>
    </Scene>
  );
}

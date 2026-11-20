import "server-only";
import { Scene, Tag, cx, kit, type SceneProps, type TagTone } from "./kit-b";
import { semanaSceneView } from "./semana.data";
import s from "./semana.module.css";

/**
 * GA WEB-1c · Escenas III · la agenda de la semana, compacta: cinco días con los turnos de los tres profesionales
 * (un carril cada uno) y el pie con cuántos hay de cada estado. Reconstruye `semana()` de
 * `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs` con los turnos del elenco en su hora real (el diseño los
 * apilaba a mano) y los colores de AGENTS §5: la barra es el servicio y el fondo es el estado.
 *
 * Los bloques no llevan texto: a este tamaño el nombre no se lee, y el pie dice en palabras lo que el color sugiere
 * (el color nunca es el único canal).
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve `--p`.
 * Movimiento: la semana se llena de lunes a viernes.
 */
const TONE: Record<string, TagTone | "noshow"> = { CONFIRMED: "confirmed", PENDING: "pending", COMPLETED: "done", NO_SHOW: "noshow" };
const FILL = [s.d1, s.d2, s.d3, s.d4, s.d5];

export function SemanaScene({ className, run, soft }: SceneProps) {
  const v = semanaSceneView();
  return (
    <Scene name="semana" run={run} soft={soft} className={cx(s.root, className)}>
      <div className={kit.top}>
        <b className={kit.topTitle}>{v.title}</b>
        <span className={kit.seg}>
          {v.tabs.map((t) => (
            <span key={t.label} className={cx(kit.segItem, t.on && kit.segOn)}>
              {t.label}
            </span>
          ))}
        </span>
        <span className={kit.when}>{v.when}</span>
      </div>

      <div className={s.grid}>
        {v.days.map((d, i) => (
          <div key={d.key} className={s.day}>
            <span className={cx(s.dayHead, d.today && s.today)}>{d.label}</span>
            <div className={cx(s.col, FILL[i])}>
              {d.blocks.map((b) => (
                <span
                  key={b.id}
                  className={s.block}
                  data-status={b.status}
                  style={{
                    top: `${b.top}%`,
                    height: `${b.height}%`,
                    left: `${b.left}%`,
                    width: `${b.width}%`,
                  }}
                >
                  <i className={s.bar} style={{ background: b.color }} />
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className={s.foot}>
        {v.totals.map((t) =>
          TONE[t.status] === "noshow" ? (
            <span key={t.status} className={cx(kit.tag, s.noshow)}>
              {t.label} {t.count}
            </span>
          ) : (
            <Tag key={t.status} tone={TONE[t.status] as TagTone} check={t.status === "COMPLETED"}>
              {t.label} {t.count}
            </Tag>
          )
        )}
      </div>
    </Scene>
  );
}

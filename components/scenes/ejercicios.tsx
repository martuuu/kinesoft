import "server-only";
import { Monogram, Scene, cx, kit, type SceneProps } from "./kit-b";
import { ejerciciosSceneView } from "./ejercicios.data";
import s from "./ejercicios.module.css";

/**
 * GA WEB-1c · Escenas III · un ejercicio compartido por link (F1, `/e/<code>`): lo que abre el paciente desde
 * WhatsApp. Reconstruye `ejercicios()` de `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs` con la página real
 * (`components/exercise-link/view.tsx`): link, consultorio, nombre, las fotos 4:5 (en miniatura) y «Cuánto hacer».
 *
 * Las fotos son MARCOS vacíos con la proporción 4:5 de F1 (`isExerciseImageAspectOk`) y un pictograma neutro: la cara
 * pública no muestra fotos de personas (ni de ejemplo). El diseño traía figuritas de palitos por ejercicio; F1 cambió
 * eso por fotos del profesional, y la escena dibuja lo que hay hoy.
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve
 * `--p`. Movimiento: entran las miniaturas una por una y aparecen las fichitas de la dosis.
 */
const STEP = [s.step1, s.step2, s.step3];
const THUMB = [s.thumb1, s.thumb2, s.thumb3];

/** Pictograma de «foto» (marco con montaña y sol), el mismo trazo de los íconos de la app. */
function PhotoGlyph() {
  return (
    <svg className={s.glyph} viewBox="0 0 24 24" focusable="false">
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="m4.5 17 5-5 4 4 2.5-2.5 3.5 3.5" />
    </svg>
  );
}

export function EjerciciosScene({ className, run, soft }: SceneProps) {
  const v = ejerciciosSceneView();
  return (
    <Scene name="ejercicios" run={run} soft={soft} className={cx(kit.pad, s.root, className)}>
      <div className={s.link}>{v.url}</div>
      <div className={s.clinic}>
        <Monogram initials={v.clinic.initials} />
        <span className={s.clinicName}>{v.clinic.name}</span>
      </div>
      <div className={s.head}>
        <span className={s.eyebrow}>{v.eyebrow}</span>
        <b className={s.name}>{v.name}</b>
      </div>

      {/* [GA WEB-PUL 2] Las fotos del ejercicio como tres miniaturas 4:5 en fila, como el prototipo (`.exs`): la foto
          entera al 80 % del ancho hacía la escena casi del alto de la ventana en `/para/kinesiologia`. */}
      <div className={s.gallery}>
        {Array.from({ length: Math.min(v.photos, 3) }, (_, i) => (
          <div key={i} className={cx(s.photo, THUMB[i])}>
            <PhotoGlyph />
          </div>
        ))}
      </div>

      <div className={s.block}>
        <span className={s.h2}>{v.doseTitle}</span>
        <div className={s.tiles}>
          {v.dose.map((d, i) => (
            <div key={d.key} className={cx(s.tile, STEP[i % STEP.length])}>
              <span className={s.tileLabel}>{d.label}</span>
              <b className={s.tileValue}>{d.value}</b>
            </div>
          ))}
        </div>
        {v.frequency.value ? (
          <div className={s.freq}>
            <span className={s.freqLabel}>{v.frequency.label}</span>
            <span>{v.frequency.value}</span>
          </div>
        ) : null}
      </div>
      <span className={s.shared}>{v.shared}</span>
    </Scene>
  );
}

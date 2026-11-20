import "server-only";
import { Monogram, Scene, cx, kit, type SceneProps } from "./kit-b";
import { ejerciciosSceneView } from "./ejercicios.data";
import s from "./ejercicios.module.css";

/**
 * GA WEB-1c · Escenas III · un ejercicio compartido por link (F1, `/e/<code>`): lo que abre el paciente desde
 * WhatsApp. Reconstruye `ejercicios()` de `brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs` con la página real
 * (`components/exercise-link/view.tsx`): link, consultorio, nombre, la galería de fotos 4:5 y «Cuánto hacer».
 *
 * Las fotos son MARCOS vacíos con la proporción 4:5 de F1 (`isExerciseImageAspectOk`) y un pictograma neutro: la cara
 * pública no muestra fotos de personas (ni de ejemplo). El diseño traía figuritas de palitos por ejercicio; F1 cambió
 * eso por fotos del profesional, y la escena dibuja lo que hay hoy.
 *
 * Contrato (`kit-b.tsx`): server, `aria-hidden` + `inert`, sin `href`, sin hex, medidas en `--sc-u`, `run` mueve
 * `--p`. Movimiento: entra la foto, asoma la siguiente y aparecen las fichitas de la dosis.
 */
const STEP = [s.step1, s.step2, s.step3];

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

      {/* Carrusel como el de la página: la foto entera y la siguiente asomando; un punto por foto. */}
      <div className={s.gallery}>
        <div className={cx(s.photo, s.main)}>
          <PhotoGlyph />
        </div>
        {v.photos > 1 ? (
          <div className={cx(s.photo, s.peek)}>
            <PhotoGlyph />
          </div>
        ) : null}
      </div>
      <div className={s.pager}>
        {Array.from({ length: v.photos }, (_, i) => (
          <i key={i} className={cx(s.page, i === 0 && s.pageOn)} />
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

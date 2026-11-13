/**
 * F1 EJ-UL · vista del link público `/e/<code>` (§A.4, C-EJ6, C-EJ7, C-EJ10, C-EJ11). Server component: la monta
 * `app/(booking)/e/[code]/page.tsx` con el DTO cerrado `ExercisePublicView` y `not-found.tsx` con el aviso único.
 *
 * Superficie pública (C-EJ10): sin framer, `lib/motion*`, Drawer, Modal ni Toast (lo afirma `public-surface-imports`
 * desde `app/(booking)/`). El JS que suma es la galería (≤ 2 kB gz, EJ-GAL) y el botón «Imprimir»; el resto es HTML.
 *
 * Orden del contenido (brief de EJ-UL): consultorio arriba → nombre del ejercicio → galería → video (bloque aparte,
 * DEBAJO de la galería, C-EJ11) → prescripción (series, repeticiones, duración, peso, descanso, frecuencia) →
 * indicaciones del consultorio → «Cómo se hace» del catálogo → «Compartido el …».
 *
 * Qué NO se muestra (C-EJ7 / D-EJ-6): ni el paciente ni el profesional: el DTO no los trae, y la marca de arriba es la
 * del consultorio (monograma + nombre; sin logo).
 *
 * Colores del consultorio (DEC-PUB, decisión 6 de Martin; EJ-UL-H4): `data-palette` en la raíz con la key validada del
 * DTO (`paletteAttr`: sky o desconocida → sin atributo, `:root` ya es sky), igual que la sede `/<slug>` y el turnero.
 * `[data-palette]` de globals.css reasigna --sky-*, --lime-* y --bg-panel; la vista solo usa esos tokens para el color
 * de marca (navy y estados no cambian). AA medido por paleta en `[DEC-PUB]` (`tests/unit/ej-ul-link.test.tsx`). El 404
 * va sin paleta: no sabe de qué consultorio era (y no puede delatarlo).
 *
 * Movimiento solo CSS: la hoja entra con `k-enter` (global, ya apagado con reduced motion) y las fichitas de la dosis
 * con un escalonado corto bajo `prefers-reduced-motion: no-preference`; sin animación el estado final es el natural.
 * Impresión (`@media print` de `view.module.css`): una hoja, fotos en grilla de hasta dos filas, sin botones ni pie,
 * y el link del video en texto en lugar del iframe.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND_NAME } from "@/lib/brand";
import { paletteAttr, type AppPalette } from "@/lib/brand-palettes";
import { clinicInitials } from "@/lib/portal-branding";
import type { ExercisePublicView } from "@/lib/exercise-share-types";
import { EXERCISE_PUBLIC_COPY } from "@/lib/exercise-share-types";
import { ExerciseGallery } from "@/components/exercise-gallery/gallery";
import { instructionSteps } from "@/components/portal/treatment/treatment-format";
import { KineLogo } from "@/components/ui/kine-logo";
import { LegalLinks } from "@/components/legal/legal-links";
import { PrintButton } from "./print-button";
import {
  EXERCISE_LINK_COPY as COPY,
  exerciseLinkDose,
  frequencyLabel,
  printColumns,
  sharedOnLabel,
  youtubeWatchUrl,
} from "./view-logic";
import s from "./view.module.css";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Marco de la página: consultorio arriba (o el logo de la app en el 404, que no sabe de qué consultorio era). */
export function ExerciseLinkFrame({
  clinicName,
  palette = null,
  children,
}: {
  clinicName: string | null;
  /** Key ya validada del DTO (`ExercisePublicView.palette`); null en el 404. */
  palette?: AppPalette | null;
  children: ReactNode;
}) {
  const initials = clinicName ? clinicInitials(clinicName) : "";
  return (
    <div className={s.page} data-palette={paletteAttr(palette)}>
      <header className={s.top}>
        {clinicName ? (
          <div className={s.brand}>
            {initials ? (
              <span className={s.mono} aria-hidden="true">
                {initials}
              </span>
            ) : null}
            {/* Un `<p>`: la única h1 es el nombre del ejercicio (o el aviso del 404). */}
            <p className={s.clinic}>{clinicName}</p>
          </div>
        ) : (
          <KineLogo size={32} />
        )}
      </header>
      <main id="main" className={s.main}>
        {children}
      </main>
      <footer className={s.foot}>
        {/* Crédito en texto chico, como el turnero (PP decisión 4): la marca de la página es la del consultorio. */}
        <span>
          {COPY.credit}{" "}
          <Link href="/" prefetch={false} className="k-link" aria-label={`${BRAND_NAME}, inicio`}>
            {BRAND_NAME}
          </Link>
        </span>
        <LegalLinks block />
      </footer>
    </div>
  );
}

export function ExerciseLinkView({ view }: { view: ExercisePublicView }) {
  const dose = exerciseLinkDose(view.prescription);
  const frequency = frequencyLabel(view.prescription.frequency);
  const indications = view.prescription.instructions?.trim() || null;
  const steps = instructionSteps(view.exerciseInstructions);
  const watch = youtubeWatchUrl(view.youtubeEmbed);
  const shared = sharedOnLabel(view.sharedOn);
  const n = view.gallery.length;

  return (
    <ExerciseLinkFrame clinicName={view.clinicName} palette={view.palette}>
      <article className={cx(s.sheet, "k-enter")} aria-labelledby="ej-link-title">
        <header className={s.head}>
          <p className={s.eyebrow}>{COPY.eyebrow}</p>
          <h1 id="ej-link-title" className={cx("k-display", s.title)}>
            {view.exerciseName}
          </h1>
        </header>

        {n > 0 ? (
          // Ancho completo de la hoja (sangra el padding): los vecinos del carrusel asoman hasta el borde. Sin
          // `overflow: hidden` acá (cortaría la sombra de las fotos, ver el handoff de EJ-GAL).
          <div className={s.gallery} data-cols={printColumns(n)}>
            <ExerciseGallery images={view.gallery} exerciseName={view.exerciseName} />
          </div>
        ) : null}

        {view.youtubeEmbed ? (
          <section className={s.block} aria-labelledby="ej-link-video">
            <h2 id="ej-link-video" className={s.h2}>
              {COPY.videoHeading}
            </h2>
            <div className={s.video}>
              {/* Mismos atributos que el portal (`ExerciseMediaView`): nocookie, sin autoplay. El Referrer es el global
                  (C-EJ6: con `no-referrer` YouTube responde «Error 153»). */}
              <iframe
                src={view.youtubeEmbed}
                title={COPY.videoTitle(view.exerciseName)}
                loading="lazy"
                referrerPolicy="strict-origin-when-cross-origin"
                allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>
            {watch ? (
              <p className={s.printOnly}>
                {COPY.videoPrintLead} {watch}
              </p>
            ) : null}
          </section>
        ) : null}

        {dose.length > 0 || frequency ? (
          <section className={s.block} aria-labelledby="ej-link-dose">
            <h2 id="ej-link-dose" className={s.h2}>
              {COPY.doseHeading}
            </h2>
            {dose.length > 0 ? (
              <dl className={s.tiles}>
                {dose.map((d) => (
                  <div key={d.key} className={s.tile} data-dose={d.key}>
                    <dt className={s.tileLabel}>{d.label}</dt>
                    <dd className={s.tileValue}>{d.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {frequency ? (
              <p className={s.freq}>
                <span className={s.freqLabel}>{COPY.frequency}</span>
                <span>{frequency}</span>
              </p>
            ) : null}
          </section>
        ) : null}

        {indications ? (
          <section className={cx(s.block, s.note)} aria-labelledby="ej-link-ind">
            <h2 id="ej-link-ind" className={s.h2}>
              {COPY.instructionsHeading}
            </h2>
            {/* Texto libre del profesional: se respetan sus renglones (`pre-line`), sin interpretar nada. */}
            <p className={s.pre}>{indications}</p>
          </section>
        ) : null}

        {steps.length > 0 ? (
          <section className={s.block} aria-labelledby="ej-link-how">
            <h2 id="ej-link-how" className={s.h2}>
              {COPY.howToHeading}
            </h2>
            {steps.length === 1 ? (
              <p className={s.text}>{steps[0]}</p>
            ) : (
              <ol className={s.steps}>
                {steps.map((t, i) => (
                  <li key={i} className={s.step}>
                    <span className={s.stepNum} aria-hidden="true">
                      {i + 1}
                    </span>
                    <span>{t}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        ) : null}

        <footer className={s.meta}>
          {shared ? <p className={s.shared}>{COPY.sharedOn(shared)}</p> : <span />}
          <PrintButton className={cx("k-btn", "k-btn-ghost", "k-btn-sm", s.print)} label={COPY.print} />
        </footer>
      </article>
    </ExerciseLinkFrame>
  );
}

/**
 * El aviso ÚNICO de C-EJ6 (desconocido, mal formado, revocado, archivado, sin módulo, suspendido o rate limit): sin
 * consultorio, sin ejercicio, sin nada que distinga un caso de otro. Lo monta `app/(booking)/e/[code]/not-found.tsx`.
 */
export function ExerciseLinkUnavailable() {
  return (
    <ExerciseLinkFrame clinicName={null}>
      <div className={cx(s.sheet, s.sheetNarrow, "k-enter")}>
        <div className={s.goneIcon} aria-hidden="true">
          <svg viewBox="0 0 24 24" width="28" height="28">
            <path
              d="M3 9.5V14M21 9.5V14M6 7v10M18 7v10M9 12h6M4 4l16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <h1 className={cx("k-display", s.goneTitle)}>{EXERCISE_PUBLIC_COPY.unavailable}</h1>
        <p className={s.goneLead}>{EXERCISE_PUBLIC_COPY.unavailableDetail}</p>
      </div>
    </ExerciseLinkFrame>
  );
}

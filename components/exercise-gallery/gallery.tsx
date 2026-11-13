"use client";

/**
 * F1 EJ-GAL · `ExerciseGallery`: las fotos 4:5 de un ejercicio (§A.2, C-EJ10, C-EJ11). Una sola galería para el staff
 * (biblioteca), el portal del paciente y el link público `/e/<code>`.
 *
 * Por qué solo CSS para el movimiento: el portal y el link son superficies públicas (C-F7) sin framer, `lib/motion*`,
 * Drawer, Modal ni Toast (`public-surface-imports`), y la galería suma ≤ 2 kB gz (C-EJ10; lo mide [EJ-GAL4]). Todo lo
 * que se mueve está en `gallery.module.css` bajo `prefers-reduced-motion: no-preference`:
 * - el carrusel es scroll nativo con `scroll-snap` (swipe, trackpad, rueda y teclado sin una línea de JS);
 * - los costados se achican y se apagan con `animation-timeline: view(inline)` (mejora progresiva, bajo `@supports`);
 * - la galería y el lightbox entran con `@starting-style`; el `<dialog>` y su `::backdrop` hacen fade;
 * - el zoom del lightbox es el pinch nativo del navegador (no se toca `touch-action`).
 * Con reduced motion: sin transforms, sin scroll suave, estado final completo (C-EJ11).
 *
 * Usable sin JS ([EJ-GAL2]): cada foto es un `<a href={url}>` que abre la imagen (zoom nativo), los puntos son anclas a
 * los slides y la píldora «Paso n de N» de cada foto es estática (siempre correcta). La isla solo suma: punto activo
 * (IntersectionObserver sobre una franja central del track), flechas en escritorio (nacen `hidden` hasta hidratar; en
 * los extremos se apagan con `aria-disabled`, DEC-GAL), flechas del teclado en el track, el anuncio `aria-live` y el lightbox con `showModal()`.
 *
 * La isla nunca fuerza el scroll suave: `scrollTo` sin `behavior` usa el `scroll-behavior` del CSS, que es suave
 * solo con `no-preference`. Para posicionar el lightbox al abrir se usa `"instant"` (no tiene que verse el viaje).
 *
 * El video (YouTube) NO va acá: es un bloque aparte debajo de la galería (C-EJ11), lo pone cada superficie.
 * De `lib/exercise-images-types` se importa solo el TIPO (ese módulo trae zod; ver `gallery-logic.ts`).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { GalleryImage } from "@/lib/exercise-images-types";
import { GalleryDots } from "./gallery-dots";
import { altFor, arrowOff, stepLabel } from "./gallery-logic";
import s from "./gallery.module.css";

export type ExerciseGalleryProps = {
  /** En el orden del profesional (`position`). URLs firmadas (C-EJ4); sin ids ni claves de Storage (C-EJ7). */
  images: GalleryImage[];
  /** Nombre del ejercicio: nombre de la región, del lightbox y `alt` de las fotos sin epígrafe. */
  exerciseName: string;
  /** Epígrafe visible debajo de cada foto en la tira (default true). El lightbox lo muestra siempre. */
  showCaptions?: boolean;
  className?: string;
};

/** Íconos de trazo (flechas y cerrar): un solo componente para que la isla no repita los atributos del SVG. */
const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function ExerciseGallery({ images, exerciseName, showCaptions = true, className }: ExerciseGalleryProps) {
  const uid = useId();
  const track = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const lbTrack = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState(0);
  /** Slide del lightbox a la vista: al cerrar, la tira queda en esa misma foto. Estado y no ref (DEC-GAL): las flechas
   *  del lightbox se apagan en los extremos y tienen que re-renderizar. `onScroll` lo redondea: mismo valor = sin render. */
  const [lbAt, setLbAt] = useState(0);
  const [ready, setReady] = useState(false);
  const [live, setLive] = useState("");
  const n = images.length;
  const multi = n > 1;
  const idFor = (i: number) => `${uid}s${i}`;

  useEffect(() => {
    setReady(true);
    // ZB-3 (W2-REV-7): Safari y Firefox imprimen en blanco las `loading="lazy"` que nunca entraron a la vista (Cmd+P).
    // `beforeprint` es síncrono: alcanza con pasarlas a `eager` (el botón «Imprimir» además espera el decode). Van todas
    // las del documento (se imprime todo igual) y no solo las de esta galería: menos bytes en la isla (≤ 2 kB, C-EJ10).
    const eager = () => document.querySelectorAll("img").forEach((i) => (i.loading = "eager"));
    addEventListener("beforeprint", eager);
    const t = track.current;
    if (!t || !multi) return () => removeEventListener("beforeprint", eager);
    const slides = Array.from(t.children);
    let cur = 0;
    // Raíz = una franja del 2 % en el centro del track: el activo es el slide que la cruza. Con threshold sobre el
    // track entero, en escritorio (varios slides a la vista) los vecinos también pasaban el umbral.
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const i = slides.indexOf(e.target);
          if (e.isIntersecting && i !== cur) {
            cur = i;
            setActive(i);
            setLive(stepLabel(i, n));
          }
        }
      },
      { root: t, rootMargin: "0px -49% 0px -49%", threshold: 0 },
    );
    slides.forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      removeEventListener("beforeprint", eager);
    };
  }, [multi, n]);

  /** Centra el slide i en la tira (el CSS decide si es suave). */
  const go = (i: number) => {
    const t = track.current;
    const el = t?.children[Math.max(0, Math.min(n - 1, i))] as HTMLElement | undefined;
    if (t && el) t.scrollTo({ left: el.offsetLeft - (t.clientWidth - el.offsetWidth) / 2 });
  };

  const onTrackKey = (e: KeyboardEvent) => {
    const to = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  };

  /** Abre el lightbox en la foto i. Sin `showModal` (navegador viejo) sigue el link: abre la imagen. */
  const open = (e: MouseEvent, i: number) => {
    const d = dialog.current;
    if (!d?.showModal) return;
    e.preventDefault();
    d.showModal();
    setLbAt(i);
    const t = lbTrack.current;
    if (!t) return;
    t.scrollTo({ left: i * t.clientWidth, behavior: "instant" });
    // Foco en la tira del lightbox (no en «Cerrar», que `showModal` enfoca primero): así las flechas del teclado
    // pasan de paso con el scroll nativo, que respeta el snap (y el scroll suave solo con no-preference).
    t.focus();
  };

  if (n === 0) return null;

  /** Flechas «anterior/siguiente»: solo con mouse/trackpad (CSS) y solo después de hidratar (nacen `hidden`).
   *  DEC-GAL-D1: en el extremo (`arrowOff`) quedan en su lugar, atenuadas, con `aria-disabled` y fuera del Tab
   *  (`tabIndex -1`), y el click no hace nada. No `disabled` nativo: un botón enfocado que pasa a `disabled` suelta el
   *  foco al <body>; con `aria-disabled` el foco se queda y el lector dice «no disponible». No se ocultan: la flecha
   *  apagada dice dónde termina el recorrido y el layout no salta. Mismo criterio en la tira (`at` = activo) y en el
   *  lightbox (`at` = slide a la vista). */
  const arrows = (step: (dir: number) => void, at: number) =>
    [-1, 1].map((dir) => {
      const off = arrowOff(at, dir, n);
      return (
        <button
          key={dir}
          type="button"
          className={`${s.arrow} ${dir < 0 ? s.prev : s.next}`}
          aria-label={dir < 0 ? "Paso anterior" : "Paso siguiente"}
          aria-disabled={off}
          tabIndex={off ? -1 : undefined}
          hidden={!ready}
          onClick={() => off || step(dir)}
        >
          <Icon d={dir < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
        </button>
      );
    });

  const lightbox = (
    <dialog
      ref={dialog}
      className={s.lightbox}
      aria-label={exerciseName}
      onClose={() => multi && lbAt !== active && go(lbAt)}
      // Tocar fuera de la foto, del epígrafe o de un botón cierra (el dialog ocupa toda la pantalla: no hay velo libre).
      onClick={(e) => !(e.target as Element).closest("img,figcaption,button") && dialog.current?.close()}
    >
      <button type="button" className={s.close} aria-label="Cerrar" onClick={() => dialog.current?.close()}>
        <Icon d="M6 6l12 12M18 6L6 18" />
      </button>
      <ul
        ref={lbTrack}
        className={s.lbTrack}
        tabIndex={0}
        aria-label="Pasos"
        // Slides de ancho = el de la tira, sin gap: el índice a la vista es scroll / ancho (solo hay scroll con el dialog
        // abierto, así que el ancho nunca es 0). `go` acota el índice al cerrar.
        onScroll={(e) => setLbAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
      >
        {images.map((img, i) => (
          <li key={i} className={s.lbSlide}>
            <figure className={s.lbFigure}>
              {/* eslint-disable-next-line @next/next/no-img-element -- URL firmada de Storage (10 min en portal/link): next/image la cachearía */}
              <img data-lb="" className={s.lbImg} src={img.url} width={img.width} height={img.height} alt={altFor(img, exerciseName, i)} loading="lazy" decoding="async" />
              {multi || img.caption ? (
                <figcaption className={s.lbCaption}>
                  {multi ? <span className={s.lbStep}>{stepLabel(i, n)}</span> : null}
                  {img.caption}
                </figcaption>
              ) : null}
            </figure>
          </li>
        ))}
      </ul>
      {/* En el lightbox las flechas pasan de a una pantalla (el snap la deja centrada); en los extremos se apagan. */}
      {multi ? arrows((d) => lbTrack.current?.scrollBy({ left: d * lbTrack.current.clientWidth }), lbAt) : null}
    </dialog>
  );

  const figure = (img: GalleryImage, i: number) => (
    <figure className={s.figure}>
      {/* ZB-17: roving tabindex. Tab entra solo a la foto activa (las de los costados quedan cortadas por la máscara); se
          pasa de paso con las flechas del track. Sin JS `active` = 0 y todo sigue alcanzable por los puntos. */}
      <a className={s.media} href={img.url} tabIndex={multi && i !== active ? -1 : undefined} onClick={(e) => open(e, i)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- URL firmada de Storage (10 min en portal/link): next/image la cachearía */}
        <img className={s.img} src={img.url} width={img.width} height={img.height} alt={altFor(img, exerciseName, i)} loading={i === 0 ? "eager" : "lazy"} decoding="async" />
        {multi ? (
          <span className={s.pill} aria-hidden="true">
            {stepLabel(i, n)}
          </span>
        ) : null}
      </a>
      {showCaptions && img.caption ? <figcaption className={s.caption}>{img.caption}</figcaption> : null}
    </figure>
  );

  // Una sola foto no es un carrusel: sin región «carrusel», puntos, flechas ni «Paso 1 de 1» (no hay pasos que recorrer).
  return (
    <section
      className={[s.root, multi ? "" : s.single, className].join(" ")}
      role={multi ? "region" : undefined}
      aria-roledescription={multi ? "carrusel" : undefined}
      aria-label={multi ? `Fotos de ${exerciseName}` : undefined}
    >
      {multi ? (
        <>
          {/* `div` y no `ul`/`li` (W1-REV): un `<li role="group">` dentro de un `<ul>` rompe la semántica de lista (axe
              «list»); el patrón de carrusel de APG usa slides `role="group"` con nombre, y el track enfocable necesita
              un rol que admita `aria-label`. */}
          <div ref={track} className={s.track} role="group" tabIndex={0} aria-label="Pasos" onKeyDown={onTrackKey}>
            {images.map((img, i) => (
              <div key={i} id={idFor(i)} className={s.slide} role="group" aria-label={stepLabel(i, n)}>
                {figure(img, i)}
              </div>
            ))}
          </div>
          {arrows((d) => go(active + d), active)}
          <GalleryDots count={n} active={active} idFor={idFor} onPick={go} />
          <p className={s.srOnly} aria-live="polite">
            {live}
          </p>
        </>
      ) : (
        figure(images[0], 0)
      )}
      {lightbox}
    </section>
  );
}

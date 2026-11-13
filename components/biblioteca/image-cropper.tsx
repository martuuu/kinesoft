"use client";

/**
 * F1 EJ-UI (W2; `wip-20/bc-design-f1.md` §A.1, C-EJ2, D-EJ-2) — recorte 4:5 INLINE dentro del Drawer del ejercicio
 * (no un modal encima del Drawer: dos capas de foco atrapado y dos Esc se pelean, y en el celular el modal tapaba la
 * bandeja de fotos que se está armando).
 *
 * Cómo funciona:
 *   - El marco es un 4:5 por `aspect-ratio`; adentro, el `<img>` a su tamaño natural con `transform-origin: 0 0` y el
 *     `translate + scale` de `previewTransform` (lib/exercise-image-crop.ts). Es la MISMA cuenta (`cropRect`) que usa
 *     el canvas de `prepareExerciseImage` al subir: lo que se ve en el marco es exactamente lo que se sube.
 *   - Arrastre con pointer events (un dedo o el mouse) → `panBy`; pellizco con dos dedos → `zoomTo` con el punto medio
 *     de los dedos como ancla; rueda del mouse → `zoomTo` anclado en el cursor. `touch-action: none` SOLO en el marco:
 *     afuera el Drawer sigue scrolleando con el dedo.
 *   - Slider de zoom con − / + a los lados, y teclado en el marco (enfocable): flechas mueven, `+`/`−` acercan y
 *     alejan, `0` vuelve a centrar (`cropKeyAction`). «Centrar» hace lo mismo con un botón.
 *   - El estado vive en el padre (`ImageManager`, uno por foto de la bandeja): el componente es controlado. Se lee del
 *     ref `latest` en cada movimiento porque entre dos renders pueden llegar varios `pointermove`.
 *
 * Movimiento: mientras se arrastra no hay transición (la foto va pegada al dedo); con el slider, las teclas o
 * «Centrar» hay una transición corta. La guía de tercios aparece mientras se toca. Todo bajo
 * `prefers-reduced-motion: no-preference` en el CSS: con reduced motion la foto salta directo a su lugar.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  INITIAL_CROP,
  maxZoomFor,
  panBy,
  previewTransform,
  zoomTo,
  type CropState,
  type ImageSize,
} from "@/lib/exercise-image-crop";
import { cropKeyAction, CROP_ZOOM_STEP, zoomPercent } from "./image-queue";
import styles from "./image-cropper.module.css";

export const CROPPER_COPY = {
  frameLabel: (name: string) => `Recorte de «${name}»`,
  help: "Arrastrá la foto para encuadrarla. Con el teclado: flechas para mover, + y − para acercar o alejar, 0 para centrar.",
  hintTouch: "Arrastrá para encuadrar · pellizcá para acercar",
  hintMouse: "Arrastrá para encuadrar · rueda o + / − para acercar",
  zoom: "Zoom",
  zoomIn: "Acercar",
  zoomOut: "Alejar",
  center: "Centrar",
} as const;

/** Ancho del marco hasta que el ResizeObserver mide el real (el CSS lo topea en 300 px). */
const FALLBACK_FRAME_PX = 300;

type Pt = { x: number; y: number };

/** Riel del slider: acento hasta el valor, gris después. */
export function sliderTrack(pct: number): string {
  const p = Math.max(0, Math.min(100, pct)).toFixed(1);
  return `linear-gradient(to right, var(--sky-700) 0 ${p}%, var(--navy-100) ${p}% 100%)`;
}

export function ImageCropper({
  src,
  size,
  state,
  onChange,
  name,
  disabled = false,
}: {
  /** `blob:` de la foto elegida (lo crea y lo libera `ImageManager`). */
  src: string;
  /** Tamaño natural (ya decodificado: el padre lo necesita para saber si da para 480×600). */
  size: ImageSize;
  state: CropState;
  onChange: (next: CropState) => void;
  /** Nombre del archivo, para el nombre accesible del marco. */
  name: string;
  disabled?: boolean;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [frameW, setFrameW] = useState(FALLBACK_FRAME_PX);
  const [active, setActive] = useState(false);
  const helpId = useId();
  const sliderId = useId();

  // El último estado y ancho, para los handlers de puntero (varios eventos entre dos renders).
  const latest = useRef({ state, frameW, onChange, size, disabled });
  latest.current = { state, frameW, onChange, size, disabled };

  const pointers = useRef(new Map<number, Pt>());
  const pinch = useRef<{ dist: number; zoom: number; mid: Pt } | null>(null);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setFrameW(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Rueda: listener nativo NO pasivo (el `onWheel` de React es pasivo y no deja frenar el scroll del Drawer).
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const l = latest.current;
      if (l.disabled) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.0015);
      l.onChange(
        zoomTo(l.size, l.state, l.state.zoom * factor, {
          fx: (e.clientX - r.left) / Math.max(1, r.width),
          fy: (e.clientY - r.top) / Math.max(1, r.height),
        })
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const midAndDist = (): { mid: Pt; dist: number } | null => {
    const pts = Array.from(pointers.current.values());
    if (pts.length < 2) return null;
    const [a, b] = pts;
    return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const md = midAndDist();
    pinch.current = md ? { dist: md.dist, zoom: latest.current.state.zoom, mid: md.mid } : null;
    setActive(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const l = latest.current;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      l.onChange(panBy(l.size, l.state, e.clientX - prev.x, e.clientY - prev.y, l.frameW));
      return;
    }
    const md = midAndDist();
    const p = pinch.current;
    const el = frameRef.current;
    if (!md || !p || !el || p.dist <= 0) return;
    const r = el.getBoundingClientRect();
    // Pellizco: zoom anclado en el punto medio de los dedos y, además, el desplazamiento del punto medio (con dos
    // dedos también se puede arrastrar).
    let next = zoomTo(l.size, l.state, p.zoom * (md.dist / p.dist), {
      fx: (md.mid.x - r.left) / Math.max(1, r.width),
      fy: (md.mid.y - r.top) / Math.max(1, r.height),
    });
    next = panBy(l.size, next, md.mid.x - p.mid.x, md.mid.y - p.mid.y, l.frameW);
    pinch.current = { ...p, mid: md.mid };
    l.onChange(next);
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    const md = midAndDist();
    pinch.current = md ? { dist: md.dist, zoom: latest.current.state.zoom, mid: md.mid } : null;
    if (pointers.current.size === 0) setActive(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || e.altKey || e.ctrlKey || e.metaKey) return;
    const action = cropKeyAction(e.key, e.shiftKey);
    if (!action) return;
    e.preventDefault();
    if (action.type === "pan") onChange(panBy(size, state, action.dx, action.dy, frameW));
    else if (action.type === "zoom") onChange(zoomTo(size, state, state.zoom + action.delta));
    else onChange(INITIAL_CROP);
  };

  const setZoom = useCallback((z: number) => onChange(zoomTo(size, state, z)), [onChange, size, state]);

  const t = previewTransform(size, state, frameW);
  const maxZoom = maxZoomFor(size);
  const canZoom = maxZoom > 1.001;
  const centered = state.zoom === INITIAL_CROP.zoom && state.cx === INITIAL_CROP.cx && state.cy === INITIAL_CROP.cy;

  return (
    <div className={styles.root} data-image-cropper>
      <div
        ref={frameRef}
        className={styles.frame}
        role="group"
        aria-roledescription="recorte"
        aria-label={CROPPER_COPY.frameLabel(name)}
        aria-describedby={helpId}
        tabIndex={disabled ? -1 : 0}
        data-active={active ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onLostPointerCapture={endPointer}
        onKeyDown={onKeyDown}
      >
        {/* `key={src}`: al cambiar de foto el <img> se monta de nuevo y entra con su fundido (CSS). */}
        {/* eslint-disable-next-line @next/next/no-img-element -- `blob:` local: next/image no lo optimiza ni lo necesita */}
        <img
          key={src}
          src={src}
          alt=""
          draggable={false}
          className={styles.image}
          width={size.width}
          height={size.height}
          style={{
            width: size.width,
            height: size.height,
            transform: `translate3d(${t.x}px, ${t.y}px, 0) scale(${t.scale})`,
          }}
        />
        <span className={styles.thirds} aria-hidden="true" />
        <span className={styles.corners} aria-hidden="true" />
      </div>
      <p id={helpId} className="k-sr-only">
        {CROPPER_COPY.help}
      </p>
      <p className={styles.hint} aria-hidden="true">
        <span className={styles.hintTouch}>{CROPPER_COPY.hintTouch}</span>
        <span className={styles.hintMouse}>{CROPPER_COPY.hintMouse}</span>
      </p>

      <div className={styles.controls}>
        <button
          type="button"
          className={styles.zoomBtn}
          onClick={() => setZoom(state.zoom - CROP_ZOOM_STEP * 2)}
          disabled={disabled || !canZoom || state.zoom <= 1.001}
          aria-label={CROPPER_COPY.zoomOut}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M5 12h14" />
          </svg>
        </button>
        <label htmlFor={sliderId} className="k-sr-only">
          {CROPPER_COPY.zoom}
        </label>
        <input
          id={sliderId}
          type="range"
          className={styles.slider}
          min={1}
          max={Math.max(1, maxZoom)}
          step={0.01}
          value={state.zoom}
          disabled={disabled || !canZoom}
          aria-valuetext={zoomPercent(state.zoom)}
          onChange={(e) => setZoom(Number(e.target.value))}
          // El tramo recorrido del riel en el color de acento (el `accent-color` nativo no pinta el riel en Safari).
          // Inline y con tokens: una variable local en el CSS no pasaría el guard de tokens (design-tokens.test.ts).
          style={{ backgroundImage: sliderTrack(canZoom ? ((state.zoom - 1) / (maxZoom - 1)) * 100 : 0) }}
        />
        <button
          type="button"
          className={styles.zoomBtn}
          onClick={() => setZoom(state.zoom + CROP_ZOOM_STEP * 2)}
          disabled={disabled || !canZoom || state.zoom >= maxZoom - 0.001}
          aria-label={CROPPER_COPY.zoomIn}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M5 12h14M12 5v14" />
          </svg>
        </button>
        <button type="button" className={styles.center} onClick={() => onChange(INITIAL_CROP)} disabled={disabled || centered}>
          {CROPPER_COPY.center}
        </button>
      </div>
    </div>
  );
}

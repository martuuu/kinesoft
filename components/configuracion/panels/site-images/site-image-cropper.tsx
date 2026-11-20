"use client";

/**
 * GA SIT-UI: el recortador de una foto del sitio (hoy solo el lateral de Base «Partida», 1:1). Va en un `Drawer` con
 * dirty-guard: elegida la foto, cerrar sin subir pide confirmación (se pierde el encuadre).
 *
 * El encuadre es la matemática pura de `lib/site-image-crop.ts`: arrastrar mueve el centro (`panSiteCrop`), el slider
 * cambia el zoom hasta el que deja el recorte en el mínimo del tipo (`siteMaxZoom`), y las flechas del teclado mueven
 * de a 16 px (el marco es enfocable: WCAG 2.1.1). Lo que se ve en el marco es lo que se sube.
 *
 * «Usar esta imagen» arma las dos variantes en el navegador y llama a `onUpload` (lo hace `BaseSideImage` con
 * `useSaveAction`): el botón queda en «Subiendo…» desde el mismo clic.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Drawer } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { IconAlert } from "@/components/ui/icons";
import {
  SITE_CROP_INITIAL,
  clampSiteCrop,
  panSiteCrop,
  siteCropAspect,
  siteMaxZoom,
  sitePreviewTransform,
  type CropState,
  type ImageSize,
} from "@/lib/site-image-crop";
import type { SiteImageKind } from "@/lib/site-image-logic";
import styles from "./site-images.module.css";

export const SITE_CROPPER_COPY = {
  title: "Recortar la imagen",
  hint: "Arrastrá la imagen para encuadrarla y usá el zoom para acercarla. Se ve tal cual en tu página.",
  zoom: "Zoom",
  frame: "Encuadre de la imagen. Movelo con las flechas del teclado.",
  use: "Usar esta imagen",
  busy: "Subiendo…",
  cancel: "Cancelar",
  dirty: "Si cerrás ahora, la imagen no se sube.",
} as const;

const KEY_STEP = 16;

export function SiteImageCropper({
  kind,
  file,
  busy,
  error,
  onCancel,
  onUpload,
}: {
  kind: SiteImageKind;
  /** null = cerrado. */
  file: File | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onUpload: (state: CropState) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [size, setSize] = useState<ImageSize | null>(null);
  const [crop, setCrop] = useState<CropState>(SITE_CROP_INITIAL);
  const [frameW, setFrameW] = useState(320);
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);

  useEffect(() => {
    if (!file) {
      setSrc(null);
      setSize(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setSrc(url);
    setSize(null);
    setCrop(SITE_CROP_INITIAL);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const el = frameRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setFrameW(el.clientWidth || 320));
    ro.observe(el);
    setFrameW(el.clientWidth || 320);
    return () => ro.disconnect();
  }, [src]);

  const aspect = siteCropAspect(kind);
  const maxZoom = size ? siteMaxZoom(kind, size) : 1;
  const t = size ? sitePreviewTransform(kind, size, crop, frameW) : null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (busy || !size) return;
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !size) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    drag.current = { ...d, x: e.clientX, y: e.clientY };
    setCrop((c) => panSiteCrop(kind, size, c, dx, dy, frameW));
  };
  const endDrag = () => {
    drag.current = null;
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!size || busy) return;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [KEY_STEP, 0],
      ArrowRight: [-KEY_STEP, 0],
      ArrowUp: [0, KEY_STEP],
      ArrowDown: [0, -KEY_STEP],
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    setCrop((c) => panSiteCrop(kind, size, c, m[0], m[1], frameW));
  };

  return (
    <Drawer open={file !== null} onClose={onCancel} title={SITE_CROPPER_COPY.title} dirty={file !== null && !busy} dirtyMessage={SITE_CROPPER_COPY.dirty}>
      <div className={styles.cropper}>
        <p className={styles.hint}>{SITE_CROPPER_COPY.hint}</p>
        <div
          ref={frameRef}
          className={styles.frame}
          style={{ aspectRatio: String(aspect) }}
          role="group"
          aria-label={SITE_CROPPER_COPY.frame}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onKeyDown}
          data-testid="site-crop-frame"
        >
          {src && (
            // eslint-disable-next-line @next/next/no-img-element -- blob: local del recorte, sin optimizador.
            <img
              src={src}
              alt=""
              draggable={false}
              className={styles.frameImg}
              onLoad={(e) => {
                const img = e.currentTarget;
                const s = { width: img.naturalWidth, height: img.naturalHeight };
                setSize(s);
                setCrop((c) => clampSiteCrop(kind, s, c));
              }}
              style={
                t && size
                  ? { width: size.width * t.scale, height: size.height * t.scale, transform: `translate(${t.x}px, ${t.y}px)` }
                  : { opacity: 0 }
              }
            />
          )}
        </div>
        <label className={styles.zoomRow}>
          <span>{SITE_CROPPER_COPY.zoom}</span>
          <input
            type="range"
            min={1}
            max={maxZoom}
            step={0.01}
            value={crop.zoom}
            disabled={!size || busy || maxZoom <= 1}
            onChange={(e) => size && setCrop((c) => clampSiteCrop(kind, size, { ...c, zoom: Number(e.target.value) }))}
          />
        </label>
        {error && (
          <div role="alert" className={styles.error}>
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        )}
        <div className={styles.actions}>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            {SITE_CROPPER_COPY.cancel}
          </Button>
          <Button type="button" variant="primary" onClick={() => onUpload(crop)} disabled={!size} busy={busy} busyText={SITE_CROPPER_COPY.busy}>
            {SITE_CROPPER_COPY.use}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

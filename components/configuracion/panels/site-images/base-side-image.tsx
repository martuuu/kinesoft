"use client";

/**
 * GA SIT-UI (SIT-D §1.3, §6.5; C-SIT15): la imagen lateral de Base «Partida». Es la única foto que se sube hoy
 * (`SITE_IMAGE_KINDS_ENABLED = ["BASE_SIDE"]`, recorte del 21-nov: portada y galería son de los estilos diferidos).
 *
 * - Se guarda al subirla, fuera de la barra de «Guardar» del panel, y no ensucia el formulario (SIT-D §6.4).
 * - Elegir el archivo valida tipo, peso y medida mínima ANTES de abrir el recortador (`siteImagePickError`): una foto de
 *   800 px no llega a subir 2 MB para que el server la rebote.
 * - Quitarla pide confirmación (`useConfirm`); la página vuelve a mostrar el color del consultorio.
 * - Aviso del logo (decisión literal de Martin): con imagen, siempre se recuerda que el logo va encima y conviene PNG
 *   transparente; si el logo es JPG (`logoBoxed`), se explica que va en un recuadro blanco y dónde cambiarlo.
 *
 * Las dos llamadas pasan por `useSaveAction` (busy desde el clic, sin doble envío, el error al toast con su título).
 */
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { IconAlert } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { removeSiteImage, uploadSiteImage } from "@/lib/clinic-site-images";
import type { SiteImageDTO } from "@/lib/clinic-site-images-internal";
import { checkCropInput } from "@/lib/exercise-image-crop";
import { SITE_CROP_ACCEPT, SITE_CROP_COPY, canCropSite, prepareSiteImage, type CropState, type ImageSize } from "@/lib/site-image-crop";
import { SiteImageCropper } from "./site-image-cropper";
import styles from "./site-images.module.css";

export const BASE_SIDE_COPY = {
  title: "Imagen al costado",
  empty: "Todavía no subiste una imagen. Mientras tanto se ve el color de tu consultorio.",
  requirements:
    "JPG, PNG o WebP. Tiene que medir al menos 1200 × 1200 px; la recortás cuadrada acá mismo. El nombre y el logo van encima: elegí una foto tranquila, sin texto y sin pacientes.",
  logoNote: "Sobre la imagen, el logo tiene que tener fondo transparente (PNG). Con fondo blanco se ve como un recuadro.",
  logoJpg:
    "Tu logo es un JPG: no tiene transparencia, así que lo mostramos dentro de un recuadro blanco. Subí un PNG con fondo transparente en General.",
  upload: "Subir imagen",
  change: "Cambiar imagen",
  remove: "Quitar",
  removing: "Quitando…",
  uploaded: "Imagen guardada",
  removed: "Imagen quitada",
  removeTitle: "¿Quitar la imagen?",
  removeMessage: "Tu página vuelve a mostrar el color del consultorio. Podés subir otra cuando quieras.",
  alt: "Imagen al costado de tu página",
} as const;

/** Error a mostrar al elegir el archivo (tipo, peso o medida), o null si se puede recortar. */
export function siteImagePickError(file: { type: string; size: number; name?: string }, size: ImageSize | null): string | null {
  const c = checkCropInput(file);
  if (!c.ok) return c.error;
  if (!size || !(size.width >= 1 && size.height >= 1)) return SITE_CROP_COPY.unreadable;
  return canCropSite("BASE_SIDE", size) ? null : SITE_CROP_COPY.tooSmall("BASE_SIDE");
}

function readSize(file: File): Promise<ImageSize | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

export function BaseSideImage({
  image,
  logoBoxed,
  hasLogo,
  disabled,
  onChange,
}: {
  image: SiteImageDTO | null;
  /** El logo es JPG: sobre la imagen va en un recuadro blanco. */
  logoBoxed: boolean;
  hasLogo: boolean;
  disabled?: boolean;
  onChange: (image: SiteImageDTO | null) => void;
}) {
  const confirm = useConfirm();
  const save = useSaveAction({ errorTitle: "No se guardó la imagen" });
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [cropError, setCropError] = useState<string | null>(null);

  const pick = async (f: File | undefined) => {
    if (inputRef.current) inputRef.current.value = "";
    if (!f) return;
    setPickError(null);
    setCropError(null);
    const first = siteImagePickError(f, { width: 1, height: 1 });
    // Tipo o peso: no hace falta abrir la imagen.
    if (first && first !== SITE_CROP_COPY.tooSmall("BASE_SIDE")) return setPickError(first);
    const err = siteImagePickError(f, await readSize(f));
    if (err) return setPickError(err);
    setFile(f);
  };

  const upload = async (crop: CropState) => {
    if (!file) return;
    setCropError(null);
    const out = await save.run(
      async () => {
        const prepared = await prepareSiteImage(file, "BASE_SIDE", crop);
        if (!prepared.ok) return { ok: false as const, error: prepared.error };
        const fd = new FormData();
        fd.set("kind", "BASE_SIDE");
        fd.set("large", prepared.large);
        fd.set("small", prepared.small);
        return uploadSiteImage(fd);
      },
      { key: "side-upload", errorTo: "none", success: BASE_SIDE_COPY.uploaded }
    );
    if (out.kind === "ok") {
      setFile(null);
      onChange(out.data);
    } else if (out.kind === "rejected" || out.kind === "thrown") {
      setCropError(out.error);
    }
  };

  const remove = async () => {
    if (!image) return;
    const ok = await confirm({
      title: BASE_SIDE_COPY.removeTitle,
      message: BASE_SIDE_COPY.removeMessage,
      confirmLabel: BASE_SIDE_COPY.remove,
      tone: "danger",
    });
    if (!ok) return;
    const out = await save.run(() => removeSiteImage({ imageId: image.id }), { key: "side-remove", success: BASE_SIDE_COPY.removed });
    if (out.kind === "ok") onChange(null);
  };

  const busy = save.busy;
  return (
    <div className={styles.side} data-testid="base-side-image">
      <div className={styles.sideTitle}>{BASE_SIDE_COPY.title}</div>
      <div className={styles.sideRow}>
        <div className={styles.thumb} aria-hidden={image?.previewUrl ? undefined : true}>
          {image?.previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- URL firmada de 60 s del bucket privado.
            <img src={image.previewUrl} alt={BASE_SIDE_COPY.alt} width={96} height={96} />
          ) : (
            <span className={styles.thumbEmpty} />
          )}
        </div>
        <div className={styles.sideText}>
          <p className={styles.hint}>{image ? BASE_SIDE_COPY.requirements : BASE_SIDE_COPY.empty}</p>
          {!image && <p className={styles.hint}>{BASE_SIDE_COPY.requirements}</p>}
          <div className={styles.actionsLeft}>
            <Button
              type="button"
              variant={image ? "ghost" : "primary"}
              size="sm"
              onClick={() => inputRef.current?.click()}
              disabled={disabled || busy}
              busy={save.isBusy("side-upload")}
              busyText="Subiendo…"
            >
              {image ? BASE_SIDE_COPY.change : BASE_SIDE_COPY.upload}
            </Button>
            {image && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void remove()}
                disabled={disabled || (busy && !save.isBusy("side-remove"))}
                busy={save.isBusy("side-remove")}
                busyText={BASE_SIDE_COPY.removing}
              >
                {BASE_SIDE_COPY.remove}
              </Button>
            )}
          </div>
          <input
            ref={inputRef}
            type="file"
            accept={SITE_CROP_ACCEPT}
            hidden
            onChange={(e) => void pick(e.target.files?.[0])}
            data-testid="base-side-input"
          />
        </div>
      </div>
      {pickError && (
        <div role="alert" className={styles.error}>
          <IconAlert size={16} />
          <span>{pickError}</span>
        </div>
      )}
      {image && hasLogo && (
        <div role="note" className={styles.note} data-testid="base-side-logo-note">
          <IconAlert size={16} />
          <span>{logoBoxed ? BASE_SIDE_COPY.logoJpg : BASE_SIDE_COPY.logoNote}</span>
        </div>
      )}
      <SiteImageCropper
        kind="BASE_SIDE"
        file={file}
        busy={save.isBusy("side-upload")}
        error={cropError}
        onCancel={() => {
          setFile(null);
          setCropError(null);
        }}
        onUpload={(c) => void upload(c)}
      />
    </div>
  );
}

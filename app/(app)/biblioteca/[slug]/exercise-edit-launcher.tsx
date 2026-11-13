"use client";

/**
 * F1 EJ-UE · el botón «Editar» del detalle de un ejercicio propio y el Drawer del editor.
 *
 * Isla chiquita a propósito: el editor (formulario, etiquetas, actions y el cargador de fotos con su recorte en canvas)
 * baja con `next/dynamic` recién al abrirlo, y se precarga en hover/foco del botón para que el clic no espere red
 * (mismo patrón que «Nuevo ejercicio» en la biblioteca, C-PF2). La página solo monta esto con `canEdit` (C-EJ3).
 *
 * `openOnLoad`: el alta ofrece «Agregar fotos» y navega acá con `?editar=fotos`; el editor se abre solo y el parámetro
 * se saca de la barra con `history.replaceState` (sin navegación ni otro render del server) para que un F5 o el
 * «Atrás» no lo vuelvan a abrir.
 */
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { TagOption } from "@/components/ui/tag-combobox";
import type { ExerciseEditorExercise } from "@/components/biblioteca/exercise-editor-drawer";
import type { ExerciseImageDTO } from "@/lib/exercise-images-types";
import s from "./exercise-detail.module.css";

const loadEditor = () => import("@/components/biblioteca/exercise-editor-drawer");
const ExerciseEditorDrawer = dynamic(() => loadEditor().then((m) => m.ExerciseEditorDrawer), { ssr: false });
const preload = {
  onPointerEnter: () => void loadEditor(),
  onFocus: () => void loadEditor(),
};

export function ExerciseEditLauncher({
  exercise,
  images,
  tagSuggestions,
  openOnLoad = false,
  variant = "button",
  cta = true,
}: {
  exercise: ExerciseEditorExercise;
  images: ExerciseImageDTO[];
  tagSuggestions: TagOption[];
  openOnLoad?: boolean;
  /** `"photos"` = la invitación a sumar fotos de un propio que todavía no tiene (abre el mismo editor). */
  variant?: "button" | "photos";
  /**
   * W2-REV: con `variant="photos"`, si se pinta la invitación. La página monta esta isla SIEMPRE (con `cta` = «no tiene
   * fotos») y no la saca cuando llega la primera: cada `addExerciseImage` revalida el detalle y, si la invitación se
   * desmontaba, se llevaba puesto el Drawer abierto desde ella con la cola de subida a medio camino (y la bandeja).
   */
  cta?: boolean;
}) {
  const [open, setOpen] = useState(openOnLoad);

  useEffect(() => {
    if (!openOnLoad) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("editar");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      // Sin History API (no pasa en los navegadores soportados): el parámetro queda y no rompe nada.
    }
  }, [openOnLoad]);

  return (
    <>
      {variant === "photos" ? (
        cta ? (
          <div className={s.photosCta}>
            <div className={s.photosFan} aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <div className={s.photosText}>
              <p className={s.photosTitle}>Sumale fotos paso a paso</p>
              <p className={s.photosHint}>
                Verticales (4:5), hasta 10. Tus pacientes las ven como carrusel en el portal y en el link que les
                compartas.
              </p>
            </div>
            <Button type="button" variant="primary" size="sm" onClick={() => setOpen(true)} {...preload}>
              Agregar fotos
            </Button>
          </div>
        ) : null
      ) : (
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} {...preload}>
          {exercise.kind === "MANUAL_THERAPY" ? "Editar maniobra" : "Editar ejercicio"}
        </Button>
      )}
      {open && (
        <ExerciseEditorDrawer
          exercise={exercise}
          images={images}
          tagSuggestions={tagSuggestions}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

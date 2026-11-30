"use client";

/**
 * HF-TRN: al cancelar desde «Tu turno», la isla de cancelar (abajo, junto a los botones) cierra la hoja y la página se
 * re-renderiza como cancelada: la tarjeta «Turno cancelado» aparece ARRIBA, fuera de la pantalla a 390 px, y abajo no
 * quedaba nada (el aviso de la isla se va con el turno cerrado). Esto la trae a la vista cuando se monta. `nearest`: si
 * ya se ve (una carga normal de un turno cancelado), no mueve nada. Sin animación (`reducedMotion`: el estado final es
 * el mismo).
 */
import { useEffect } from "react";

export function StatusReveal({ targetId }: { targetId: string }) {
  useEffect(() => {
    document.getElementById(targetId)?.scrollIntoView({ block: "nearest" });
  }, [targetId]);
  return null;
}

"use client";

/**
 * F1 EJ-UL · «Imprimir» del link público `/e/<code>` (§A.4 «abrir e imprimir», D-EJ-10: sin QR, se imprime la página).
 *
 * Isla mínima (un botón): la página es server y superficie pública (C-EJ10), sin framer ni primitivas de overlay.
 * Nace `hidden` y aparece al hidratar: sin JS el botón no haría nada, y el menú del navegador imprime igual con el CSS
 * de impresión de la vista. En la hoja impresa no sale (`@media print` de `view.module.css`).
 */
import { useEffect, useState } from "react";

/**
 * ZB-3 (W2-REV-7): Safari y Firefox imprimen en blanco las `loading="lazy"` que no se vieron (las fotos de los costados
 * del carrusel). Antes de imprimir se pasan a `eager` y se espera su decode, con tope de 3 s para no colgar el botón si
 * una URL firmada venció (el `catch` de `allSettled` la deja pasar). Chromium ya las carga solo: ahí no cambia nada.
 */
async function printWhenReady() {
  const imgs = Array.from(document.querySelectorAll<HTMLImageElement>("main img"));
  imgs.forEach((i) => (i.loading = "eager"));
  await Promise.race([Promise.allSettled(imgs.map((i) => i.decode())), new Promise((ok) => setTimeout(ok, 3000))]);
  window.print();
}

/**
 * ZA-7: «Imprimir» del cajón del staff abre `/e/<code>?imprimir=1` con `noopener` (no puede llamar a `print()` en otra
 * pestaña): la página imprime sola cuando terminó de cargar. El parámetro se saca de la URL antes, así recargar o
 * volver atrás no vuelve a abrir el diálogo. La página no lee el parámetro (sigue siendo la misma respuesta, C-EJ6).
 */
function autoPrintRequested(): boolean {
  const q = new URLSearchParams(location.search);
  if (q.get("imprimir") !== "1") return false;
  history.replaceState(history.state, "", location.pathname);
  return true;
}

export function PrintButton({ className, label }: { className?: string; label: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
    if (!autoPrintRequested()) return;
    const go = () => void printWhenReady();
    if (document.readyState === "complete") go();
    else addEventListener("load", go, { once: true });
    return () => removeEventListener("load", go);
  }, []);
  return (
    <button type="button" className={className} hidden={!ready} onClick={() => void printWhenReady()}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path
          d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {label}
    </button>
  );
}

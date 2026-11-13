"use client";

/**
 * F1 EJ-UL · «Imprimir» del link público `/e/<code>` (§A.4 «abrir e imprimir», D-EJ-10: sin QR, se imprime la página).
 *
 * Isla mínima (un botón): la página es server y superficie pública (C-EJ10), sin framer ni primitivas de overlay.
 * Nace `hidden` y aparece al hidratar: sin JS el botón no haría nada, y el menú del navegador imprime igual con el CSS
 * de impresión de la vista. En la hoja impresa no sale (`@media print` de `view.module.css`).
 */
import { useEffect, useState } from "react";

export function PrintButton({ className, label }: { className?: string; label: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <button type="button" className={className} hidden={!ready} onClick={() => window.print()}>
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

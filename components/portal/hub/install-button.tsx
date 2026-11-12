"use client";

/**
 * [PP-UI-HUB] «Instalar» de la tarjeta del Inicio (D-PP-16). Isla mínima: el botón y nada más en el first load; la guía
 * de MB2 (`InstallGuide`: pestañas, pasos, ilustraciones) y su hoja bajan con `import()` recién al tocar (brief W4:
 * «la guía de instalación se carga con `import()` diferido»; portal ≤ 125 kB).
 *
 * Por qué no `next/dynamic`: suma el loader de Next y un chunk que se pide al hidratar con `ssr: false`; acá el chunk
 * se pide solo si la persona toca. Si la red falla, el botón queda como estaba (vuelve a intentar al tocar de nuevo).
 */
import { useState, type ComponentType } from "react";
import type { HubInstallSheetProps } from "./install-sheet";

export function HubInstallButton({ appName, className }: { appName: string; className?: string }) {
  const [Sheet, setSheet] = useState<ComponentType<HubInstallSheetProps> | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const show = () => {
    if (Sheet) {
      setOpen(true);
      return;
    }
    if (loading) return;
    setLoading(true);
    import("./install-sheet").then(
      (m) => {
        setSheet(() => m.HubInstallSheet);
        setOpen(true);
        setLoading(false);
      },
      () => setLoading(false)
    );
  };

  return (
    <>
      <button type="button" className={className} onClick={show} aria-haspopup="dialog" aria-busy={loading || undefined}>
        Instalar
      </button>
      {Sheet ? <Sheet open={open} onClose={() => setOpen(false)} appName={appName} /> : null}
    </>
  );
}

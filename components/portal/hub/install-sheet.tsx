"use client";

/**
 * [PP-UI-HUB] Contenedor de la guía de instalación de MB2 en el portal: `PortalSheet` (`<dialog>` nativo) en vez del
 * Drawer/Modal del workspace (prohibidos en superficies públicas; `InstallGuide` ya viene sin contenedor para esto,
 * C-MB2-INSTALL). Lo baja `install-button.tsx` con `import()` recién al tocar «Instalar».
 *
 * Lo que guarda el dispositivo es la MISMA regla de MB2 (`writeInstallGuideState`): «Ahora no» / «Ya la instalé»
 * dejan la marca y la hoja se cierra. Sin aviso flotante (no hay Toast en el portal): la tarjeta sigue en el Inicio
 * y, con la app instalada, desaparece sola (CSS `display-mode: standalone`).
 *
 * `appName` (H-PWA-7): con un solo consultorio la instalación es la DEL CONSULTORIO (D-PP-16) y la app se llama como
 * él; el título de la hoja lo dice. La guía también lo recibe (prop opcional `appName`, H-PERFIL-5 del integrador de
 * W4): hoy solo arma el título propio de la guía, que acá va oculto (`showTitle={false}`), así que no cambia nada visible;
 * es para que un cambio futuro de la guía no vuelva a decir `BRAND_NAME` dentro de la hoja de un consultorio.
 */
import { useState } from "react";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { InstallGuide } from "@/components/pwa/install-guide";
import { promptInstall, useCanPromptInstall } from "@/components/pwa/install-prompt";
import { detectInstallPlatform, safeLocalStorage, writeInstallGuideState } from "@/lib/pwa-install";

export type HubInstallSheetProps = { open: boolean; onClose: () => void; appName: string };

export function HubInstallSheet({ open, onClose, appName }: HubInstallSheetProps) {
  const canPrompt = useCanPromptInstall();
  const [installing, setInstalling] = useState(false);
  // Se leen una vez: la hoja se monta solo en el cliente (la baja un `import()` al tocar).
  const [env] = useState(() => ({
    detected: detectInstallPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    host: window.location.host,
  }));

  const choose = (choice: "later" | "installed") => {
    writeInstallGuideState(safeLocalStorage(), choice);
    onClose();
  };

  const install = async () => {
    setInstalling(true);
    // Solo el dispositivo (sin server): no pasa por `useLightSave`. `promptInstall` no tira.
    const outcome = await promptInstall();
    setInstalling(false);
    if (outcome === "accepted") choose("installed");
    // `dismissed`: la guía sigue abierta y, sin prompt (es de un solo uso), muestra los pasos del menú del navegador.
  };

  return (
    <PortalSheet open={open} onClose={onClose} title={`Instalá ${appName}`} dismissible={!installing}>
      <InstallGuide
        detected={env.detected}
        canPrompt={canPrompt}
        installing={installing}
        onInstall={() => void install()}
        onLater={() => choose("later")}
        onDone={() => choose("installed")}
        showTitle={false}
        host={env.host}
        appName={appName}
      />
    </PortalSheet>
  );
}

"use client";

/**
 * [MB2-PWA · C-MB2-INSTALL] Contenedor de la guía en el workspace: hoja inferior (`Drawer side="bottom"`) bajo 768 y
 * `Modal` desde 768, con `InstallGuide` adentro. Lo baja el launcher con `import()` recién al abrir: Drawer/Modal ya
 * están en el shell, pero la guía (pasos, ilustraciones) no tiene por qué estar en el first load de todas las rutas.
 *
 * Por qué el contenedor no vive en `install-guide.tsx`: la guía la reusa el portal (PP), superficie pública sin
 * framer ni primitivas de overlay (guard `mb2-install-guide-public`). Este archivo es solo del staff.
 *
 * El ancho se decide al abrir (`innerWidth`), no con un `matchMedia` nuevo (ratchet de C-MB2-TIER): girar el teléfono
 * con la guía abierta no cambia de contenedor, que es lo esperable para algo que dura unos segundos.
 */
import { useState } from "react";
import { Drawer } from "@/components/ui/drawer";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import { INSTALL_COPY, detectInstallPlatform, safeLocalStorage, writeInstallGuideState } from "@/lib/pwa-install";
import { InstallGuide } from "./install-guide";
import { applyInstallGuideChoice, type InstallGuideChoice } from "./install-guide-choice";
import { promptInstall, useCanPromptInstall } from "./install-prompt";

/** Mismo corte que el resto del chrome del celular (barra inferior, hojas): < 768 hoja, ≥ 768 modal. */
const WIDE_MIN_PX = 768;

export function InstallGuideSheet({
  open,
  onClose,
  autoOpened = false,
}: {
  open: boolean;
  onClose: () => void;
  /** [MB2-ZF2] ZB-B2: se abrió sola → el foco va al panel de pasos (`InstallGuide.focusPanel`), no a la X. */
  autoOpened?: boolean;
}) {
  const toast = useToast();
  const canPrompt = useCanPromptInstall();
  const [installing, setInstalling] = useState(false);
  // Se leen una vez por montaje: el sheet se monta recién en el cliente (ssr: false en el launcher).
  const [env] = useState(() => ({
    wide: window.innerWidth >= WIDE_MIN_PX,
    detected: detectInstallPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    host: window.location.host,
  }));

  const choose = (choice: InstallGuideChoice) =>
    applyInstallGuideChoice(choice, { storage: safeLocalStorage(), close: onClose, toast: (m) => toast.success(m), wide: env.wide });

  const install = async () => {
    setInstalling(true);
    // Escribe solo en el dispositivo (sin server): no pasa por `useSaveAction`. `promptInstall` no tira.
    const outcome = await promptInstall();
    setInstalling(false);
    if (outcome === "accepted") {
      writeInstallGuideState(safeLocalStorage(), "installed");
      onClose();
      toast.success(INSTALL_COPY.toastInstalled);
    }
    // `dismissed`: la guía sigue abierta y, sin prompt (es de un solo uso), muestra los pasos del menú del navegador.
  };

  const guide = (
    <InstallGuide
      detected={env.detected}
      canPrompt={canPrompt}
      installing={installing}
      onInstall={() => void install()}
      onLater={() => choose("later")}
      onDone={() => choose("installed")}
      showTitle={false}
      host={env.host}
      focusPanel={autoOpened}
    />
  );

  return env.wide ? (
    <Modal open={open} onClose={onClose} title={INSTALL_COPY.title} width={680}>
      {guide}
    </Modal>
  ) : (
    <Drawer open={open} onClose={onClose} title={INSTALL_COPY.title} side="bottom">
      {guide}
    </Drawer>
  );
}

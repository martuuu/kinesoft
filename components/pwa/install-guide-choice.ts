/**
 * [MB2-PWA · C-MB2-INSTALL] Qué pasa al tocar «Ahora no» o «Ya la instalé»: queda escrito en el dispositivo (la guía
 * no vuelve a abrirse sola), se cierra y un aviso dice dónde reencontrarla.
 *
 * Aparte del contenedor (`install-guide-sheet.tsx`, que trae Drawer/Modal/Toast) para que el test lo corra sin montar
 * framer, y para que PP use la misma regla con su propio aviso.
 */
import { INSTALL_COPY, writeInstallGuideState, type StorageLike } from "@/lib/pwa-install";

export type InstallGuideChoice = "later" | "installed";

export function applyInstallGuideChoice(
  choice: InstallGuideChoice,
  deps: {
    storage: StorageLike | null;
    close: () => void;
    toast: (message: string) => void;
    /** ≥ 768: no hay «Más» (barra inferior), la guía queda en Configuración. */
    wide: boolean;
  }
): void {
  writeInstallGuideState(deps.storage, choice);
  deps.close();
  deps.toast(
    choice === "installed" ? INSTALL_COPY.toastDone : deps.wide ? INSTALL_COPY.toastLaterDesk : INSTALL_COPY.toastLaterPhone
  );
}

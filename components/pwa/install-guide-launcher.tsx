"use client";

/**
 * [MB2-PWA · C-MB2-INSTALL] Abre la guía de instalación: sola, una vez por dispositivo al primer ingreso, o a pedido
 * desde «Instalar la app» (`InstallEntry` en «Más», el menú de cuenta y Configuración › Avisos, vía
 * `openInstallGuide()`). El AppShell lo monta una vez en todo el workspace, con `next/dynamic` y `ssr: false` (no pinta
 * nada en el server y así sale del first load de todas las rutas: E10).
 *
 * Bundle (E10): baja apenas hidrata en TODAS las rutas del equipo (ya no en su first load), así que igual solo trae el
 * oyente del evento y un chequeo barato (`lib/pwa-install-core`, nunca `lib/pwa-install`: ver el porqué en el core). El reloj de
 * la apertura automática (`install-auto-show.ts`) baja en un idle solo si la guía todavía puede abrirse sola; el
 * contenedor y la guía (`install-guide-sheet.tsx`: Drawer/Modal + pasos + ilustraciones) bajan con `next/dynamic`
 * recién al abrir, y se quedan montados después de la primera vez para que la salida anime.
 *
 * Cuándo se abre sola (D-MB2-6): ver `install-auto-show.ts` (3 s quieto, una vez por dispositivo, nunca instalada, en
 * soporte, con un Drawer abierto ni fuera del host canónico).
 */
import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { isStandalone, readInstallGuideState, safeLocalStorage } from "@/lib/pwa-install-core";
import { OPEN_INSTALL_GUIDE_EVENT, clearInstallGuideRequest, takeInstallGuideRequest } from "./install-guide-events";

// El pedido vive en `install-guide-events.ts` desde que el AppShell monta este launcher con `next/dynamic` (E10): se
// re-exporta para quien ya lo importaba de acá.
export { OPEN_INSTALL_GUIDE_EVENT, openInstallGuide } from "./install-guide-events";

const InstallGuideSheet = dynamic(() => import("./install-guide-sheet").then((m) => m.InstallGuideSheet), { ssr: false });

export function InstallGuideLauncher() {
  // `mounted`: el sheet baja la primera vez que se abre y queda montado, así el cierre anima (AnimatePresence).
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  // [MB2-ZF2] ZB-B2: abierta sola (reloj de `install-auto-show`) o a pedido. Sola, el foco va al panel y no a la X.
  const [auto, setAuto] = useState(false);
  const show = useCallback(() => {
    clearInstallGuideRequest();
    setAuto(false);
    setMounted(true);
    setOpen(true);
  }, []);
  const showAuto = useCallback(() => {
    clearInstallGuideRequest();
    setAuto(true);
    setMounted(true);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    window.addEventListener(OPEN_INSTALL_GUIDE_EVENT, show);
    // Un «Instalar la app» tocado antes de que bajara este chunk (ver install-guide-events.ts): se atiende ahora.
    if (takeInstallGuideRequest()) show();
    // Apertura automática: el reloj y las reglas bajan en un idle y SOLO si todavía puede abrirse (dispositivo sin
    // marca y pestaña común). En el 99 % de los ingresos (ya vista o app instalada) no se pide ni ese chunk.
    let alive = true;
    let stopAuto = () => {};
    let idle: number | null = null;
    if (readInstallGuideState(safeLocalStorage()) === null && !isStandalone(window)) {
      const load = () =>
        void import("./install-auto-show").then(
          (m) => {
            if (alive) stopAuto = m.scheduleInstallGuideAutoShow(m.browserAutoShowEnv(), showAuto);
          },
          () => {} // sin red: no hay apertura automática esta vez; la entrada «Instalar la app» sigue andando
        );
      const ric = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback : null;
      idle = ric ? ric(load, { timeout: 4000 }) : window.setTimeout(load, 1500);
    }
    return () => {
      alive = false;
      window.removeEventListener(OPEN_INSTALL_GUIDE_EVENT, show);
      if (idle !== null) {
        if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle);
        window.clearTimeout(idle);
      }
      stopAuto();
    };
  }, [show, showAuto]);

  return mounted ? <InstallGuideSheet open={open} onClose={close} autoOpened={auto} /> : null;
}

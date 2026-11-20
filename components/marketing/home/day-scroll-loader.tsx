"use client";

import { useEffect } from "react";

/**
 * GA WEB-HOME-R · Carga diferida de la isla de «Un día en tu consultorio» (`day-scroll.tsx`). Esto es lo único que
 * entra al JS inicial de `/` (unos cientos de bytes): el motor llega en su propio chunk con un `import()` cuando el
 * navegador está libre (`requestIdleCallback`; Safari no lo tiene y va con un `setTimeout`). Hasta entonces, y si nunca
 * llega, la sección se ve apilada y entera: el CSS de la tira solo aplica con la clase que pone la isla en el `<html>`.
 */
export function DayScrollLoader() {
  useEffect(() => {
    let stop: (() => void) | undefined;
    let dead = false;
    const go = () =>
      import("./day-scroll").then((m) => {
        const day = document.querySelector<HTMLElement>("[data-day]");
        if (!dead && day) stop = m.mountDayScroll(day);
      });
    // Safari no tiene `requestIdleCallback`: ahí va un `setTimeout`. Se lee como opcional (los tipos lo dan por hecho).
    const w = window as Partial<Pick<Window, "requestIdleCallback" | "cancelIdleCallback">>;
    const ric = w.requestIdleCallback?.bind(window);
    const id = ric ? ric(go, { timeout: 1500 }) : window.setTimeout(go, 300);
    return () => {
      dead = true;
      if (ric) w.cancelIdleCallback?.(id);
      else window.clearTimeout(id);
      stop?.();
    };
  }, []);
  return null;
}

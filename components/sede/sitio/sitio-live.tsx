"use client";
/**
 * GA SIT-R0 (SIT-D §4.3, D-SIT-20, C-SIT6) · la ÚNICA isla del Sitio (≤ 1 kB gz, sin dependencias; `[GA-SIT-R04]`).
 * La página se sirve cacheada (ISR, 10 min), así que dos cosas no pueden venir del server:
 *   1. «Hoy» en los horarios: marca con `data-today` la fila `[data-site-dow]` del día de ARGENTINA (`Intl` con zona
 *      explícita; el reloj del host es UTC en Vercel). Sin JS no hay «hoy»: nada falso.
 *   2. El «Sacar turno» fijo del celular (`[data-site-dock]`) se esconde mientras el del encabezado
 *      (`[data-site-hero-ctas]`) está en pantalla o más abajo. Sin JS (o sin IntersectionObserver) queda siempre visible.
 * Contrato por atributos (no por clases de CSS module, que la isla no conoce): ver `parts/parts.module.css`.
 */
import { useEffect } from "react";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function SitioLive() {
  useEffect(() => {
    const today = DAYS.indexOf(new Intl.DateTimeFormat("en-US", { timeZone: "America/Argentina/Buenos_Aires", weekday: "short" }).format(new Date()));
    document.querySelectorAll<HTMLElement>("[data-site-dow]").forEach((el) => el.toggleAttribute("data-today", Number(el.dataset.siteDow) === today));
    const dock = document.querySelector<HTMLElement>("[data-site-dock]");
    const ctas = document.querySelector("[data-site-hero-ctas]");
    if (!dock || !ctas || !("IntersectionObserver" in window)) return;
    dock.setAttribute("data-js", "");
    const io = new IntersectionObserver(([e]) => dock.toggleAttribute("data-on", !e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(ctas);
    return () => {
      io.disconnect();
      dock.removeAttribute("data-js");
    };
  }, []);
  return null;
}

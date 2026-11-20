"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * GA WEB-0 D (plan «GA» §5.2) · La isla de movimiento de la landing: el único JS de las entradas al hacer scroll.
 *
 * Qué hace: mira con UN IntersectionObserver todo lo que lleva `data-rv` (piezas que aparecen) o `data-play`
 * (escenas) y lo marca una vez con `data-inview`. El CSS hace el resto (`motion.module.css` y el módulo de cada
 * escena). No renderiza nada y no envuelve a nadie: los componentes siguen siendo de servidor.
 *
 * Contrato:
 *  - **`html[data-motion]` lo pone esta isla**, y recién cuando ya vio qué hay en pantalla. Todo estado oculto vive
 *    bajo ese atributo: sin JS, si este chunk no carga o sin IntersectionObserver, el atributo no existe y la página
 *    se ve entera en su estado final.
 *  - **Carga desde afuera (Google, link directo):** lo que ya estaba a la vista se marca `data-inview="0"` ANTES de
 *    poner `data-motion`, así nunca se esconde: no hay parpadeo al hidratar y el LCP no cambia. Solo anima lo que
 *    todavía no se vio.
 *  - **Navegación interna:** `data-motion` ya está puesto, la página nueva nace con sus piezas ocultas y entran con
 *    `data-inview=""` (también las de la primera pantalla).
 *  - **Movimiento reducido:** no hace falta mirarlo acá (ni `matchMedia`, que está en ratchet desde MB2): las reglas
 *    que esconden están dentro de `prefers-reduced-motion: no-preference`.
 *
 * Dónde se monta: una vez por página pública, en el layout, el template o la página. Depende de la ruta
 * (`usePathname`) para volver a buscar piezas después de cada navegación aunque viva en un layout, que no se remonta.
 *
 * **Piezas que nacen tarde (WEB-HOME-R).** Lo oculto es «tiene `data-rv` y todavía no tiene `data-inview`». Si React
 * reemplaza un nodo ya marcado (un Fast Refresh en dev, un refresh del árbol de servidor), el nodo nuevo nace sin la
 * marca y, como el efecto solo corre al cambiar la ruta, nadie lo miraba: quedaba oculto para siempre. Es lo que vio
 * Martin («bajé y subí y desapareció el título»): con el dev compartido recibiendo cambios, el `<h1>` se recreó y quedó
 * con sus renglones bajo la máscara. Un `MutationObserver` mira los nodos agregados (antes de pintar) y a esas piezas
 * las marca `"0"` si ya están a la vista o por encima, o las observa si están más abajo. Una pieza marcada no vuelve a
 * esconderse nunca: ninguna regla oculta algo que tenga `data-inview`.
 *
 * Una pieza entra cuando asoma por encima de la franja de abajo de la ventana: el 12 % de su alto (igual que el
 * prototipo), **con tope de 110 px** (`STRIP_MAX`, GA WEB-Z VIS). Lo último de una página tiene que poder subir hasta
 * ahí, y eso lo garantiza el pie del sitio, que no lleva `data-rv` y mide más de 110. Con el 12 % a secas no alcanzaba
 * en una ventana muy alta: una captura de página entera (o un robot que agranda la ventana al alto del documento en
 * vez de scrollear) dejaba una franja de casi 2000 px, y el cierre de la home quedaba adentro, en su estado oculto: el
 * título, el párrafo y los botones estaban en el DOM y no se veían.
 */

/** Tope de la franja de abajo, en px (el 12 % de una ventana de 916 de alto). */
const STRIP_MAX = 110;

/** Lo que la isla observa y todavía no marcó. */
const TARGETS = "[data-rv]:not([data-inview]),[data-play]:not([data-inview])";

/**
 * Empieza a mirar las piezas del documento y devuelve cómo dejar de mirar. Está aparte del componente para poder
 * ejecutarla en un test con un DOM falso (`tests/unit/ga-web0d-scenes.test.ts`): la capa unit no tiene navegador.
 */
export function watchReveal(): (() => void) | undefined {
  // Sin observador no se pone `data-motion`: queda el estado final.
  if (!("IntersectionObserver" in window)) return undefined;
  const html = document.documentElement;
  // Primera vez en este documento = alguien llegó de afuera; después, navegación interna.
  let boot = !html.hasAttribute("data-motion");

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const r = e.boundingClientRect;
        // En el arranque cuenta toda la ventana (lo que se ve, se ve); después, la franja que deja el 12 % de abajo.
        if (boot ? r.top < window.innerHeight && r.bottom > 0 : e.isIntersecting) {
          e.target.setAttribute("data-inview", boot ? "0" : "");
          io.unobserve(e.target);
        }
      }
      // El primer aviso trae TODAS las piezas juntas: recién ahí se puede esconder el resto sin parpadeo.
      if (boot) {
        boot = false;
        html.setAttribute("data-motion", "");
      }
    },
    { rootMargin: `0px 0px -${Math.min(Math.round(window.innerHeight * 0.12), STRIP_MAX)}px 0px` }
  );
  // `late`: piezas que aparecen DESPUÉS del arranque (React reemplazó un nodo). Ver la cabecera.
  const scan = (late?: boolean) =>
    document.querySelectorAll(TARGETS).forEach((el) => {
      if (late && el.getBoundingClientRect().top < window.innerHeight) el.setAttribute("data-inview", "0");
      else io.observe(el);
    });
  scan();
  const mo =
    typeof MutationObserver == "function"
      ? new MutationObserver((rs) => rs.some((r) => r.addedNodes.length) && scan(true))
      : null;
  mo?.observe(document.body, { childList: true, subtree: true });
  return () => {
    io.disconnect();
    mo?.disconnect();
  };
}

export function Reveal() {
  const path = usePathname();
  // La ruta es la dependencia: después de cada navegación hay piezas nuevas que buscar.
  useEffect(() => watchReveal(), [path]);
  return null;
}

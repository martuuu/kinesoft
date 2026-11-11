/**
 * MB2-NAV (C-MB2-NAV): controlador de «Ocultar al scrollear» de la barra inferior. Lo baja `bottom-nav.tsx` con
 * `import()` SOLO en el celular, con la opción prendida (`ks_ui` `hide=1`, el default) y sin reduced motion: la barra
 * está en el first load de todas las rutas del equipo y /agenda no tiene margen (E10: 175-177 de 180 kB).
 *
 * Imperativo y no un hook con estado de React: un `setState` por evento de scroll re-renderizaría la barra decenas de
 * veces por segundo. El estado vive acá y lo único que se toca es `html[data-k-bnav-hidden]`, que leen el CSS de la
 * barra (`bottom-nav.module.css`) y el de FAB y toaster (globals.css, PRIM), así los tres se mueven en el mismo frame.
 *
 * - `scroll` en CAPTURA sobre `document`: `scroll` no burbujea, pero la captura lo ve en cualquier scroller. La
 *   agenda, Recepción y la sala scrollean adentro de un contenedor, no la página: un listener en `window` no se
 *   enteraba. Cada scroller lleva su última posición (WeakMap), así dos scrollers no se mezclan los deltas.
 * - Se ignora el scroll de diálogos, drawers, hojas, menús y listas desplegables (y todo mientras haya un Drawer
 *   abierto, `data-k-drawer-open`): tapan la barra y scrollear un formulario no es «quiero más pantalla».
 * - [MB2-ZF1] (ZB-M1) Ignora el scroll que hace la app (`html[data-k-auto-scroll]`, `scrollIntoViewQuietly`).
 * - Vuelve con foco DENTRO de la barra (E4: no con cualquier `focusin`, que en un formulario la mostraría a cada campo),
 *   con `show()` (cambio de ruta, teclado que se cierra; lo llama la barra) y al desmontarse.
 * - Nunca `aria-hidden` ni `inert`: oculta sigue en el árbol de accesibilidad y el Tab la trae (focusin).
 */
import { AUTOHIDE_INITIAL, AUTO_SCROLL_ATTR, autohideStep, type AutohideState } from "@/lib/bottom-nav-autohide";

export const BNAV_HIDDEN_ATTR = "data-k-bnav-hidden";

/**
 * Lo que no cuenta como «scroll de la página»: diálogos (Drawer, Modal, hoja), menús y listas desplegables. El panel
 * del Drawer es `role="dialog"`; `.k-overlay-panel` cubre los paneles sin rol.
 */
const OVERLAY_SELECTOR = '[role="dialog"], [aria-modal="true"], .k-overlay-panel, [role="menu"], [role="listbox"]';

type RootLike = Pick<Element, "setAttribute" | "removeAttribute" | "hasAttribute">;
type ScrollerLike = {
  scrollTop: number;
  scrollLeft: number;
  clientHeight: number;
  scrollHeight: number;
  closest?: (selector: string) => unknown;
};

export type AutohideEnv = {
  doc: Pick<Document, "addEventListener" | "removeEventListener"> & {
    documentElement: RootLike;
    scrollingElement: ScrollerLike | null;
  };
  win: { innerHeight: number };
  /** La `<nav>` de la barra: su `focusin` la trae. */
  nav: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Se pregunta en cada evento (el usuario puede prender «reducir movimiento» con la página abierta). */
  reducedMotion: () => boolean;
};

export type AutohideController = {
  /** Mostrar ya y reiniciar la cuenta (cambio de ruta, teclado que se cierra). */
  show(): void;
  /** Sacar los listeners y dejar la barra visible. */
  dispose(): void;
};

export function attachBottomNavAutohide(env: AutohideEnv): AutohideController {
  const { doc, win, nav } = env;
  const root = doc.documentElement;
  let state: AutohideState = AUTOHIDE_INITIAL;
  const last = new WeakMap<object, { x: number; y: number }>();
  const page = doc.scrollingElement;
  // La página arranca con su posición conocida: el primer evento ya trae un delta real (en un scroller interno el
  // primer evento solo registra la posición: se pierde ese delta, unos pocos px).
  if (page) last.set(page, { x: page.scrollLeft, y: page.scrollTop });

  const apply = (next: AutohideState) => {
    if (next === state) return;
    const was = state.hidden;
    state = next;
    if (next.hidden === was) return;
    if (next.hidden) root.setAttribute(BNAV_HIDDEN_ATTR, "");
    else root.removeAttribute(BNAV_HIDDEN_ATTR);
  };
  const show = () => {
    state = AUTOHIDE_INITIAL;
    root.removeAttribute(BNAV_HIDDEN_ATTR);
  };

  const onScroll = (ev: Event) => {
    if (root.hasAttribute("data-k-drawer-open")) return;
    const t = ev.target as unknown;
    const isPage = !t || t === doc || t === root || (page !== null && t === page);
    const el: ScrollerLike | null = isPage ? page : (t as ScrollerLike);
    if (!el || typeof el.scrollTop !== "number") return;
    if (!isPage && el.closest?.(OVERLAY_SELECTOR)) return;
    const prev = last.get(el);
    const pos = { x: el.scrollLeft, y: el.scrollTop };
    last.set(el, pos);
    if (!prev) return;
    // [MB2-ZF1] (ZB-M1) Scroll de la app (`scrollIntoViewQuietly`): la posición queda anotada (el próximo delta del
    // usuario sale de acá) pero no oculta ni muestra.
    if (root.hasAttribute(AUTO_SCROLL_ATTR)) return;
    apply(
      autohideStep(
        state,
        {
          y: pos.y,
          dy: pos.y - prev.y,
          dx: pos.x - prev.x,
          viewportHeight: isPage ? win.innerHeight : el.clientHeight,
          scrollHeight: el.scrollHeight,
        },
        { reducedMotion: env.reducedMotion() }
      )
    );
  };

  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  nav.addEventListener("focusin", show);
  return {
    show,
    dispose() {
      doc.removeEventListener("scroll", onScroll, { capture: true });
      nav.removeEventListener("focusin", show);
      show();
    },
  };
}

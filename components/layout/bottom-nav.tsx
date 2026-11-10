"use client";

/**
 * Barra de navegación inferior del workspace (MB-0c, C-MB1; MB2-NAV, C-MB2-NAV con las enmiendas E2/E4).
 *
 * Dos ejes por dispositivo (cookie `ks_ui`, Apariencia; D-MB2-1 enmendada, default **flotante + oculta al scrollear**):
 * - Estilo (`html[data-k-bnav="fixed" | "floating"]`, lo pone el bootScript de TIER antes de pintar): *fija* = la de
 *   MB-0c, borde de pantalla; *flotante* = píldora de 60 px. Lo decide el CSS por el atributo, no el markup: el server
 *   pinta lo mismo en los dos y no hay salto al hidratar. Lo que hizo descartar la flotante en MB-D1 (tapaba la última
 *   fila y el pie de los Drawers) lo resuelve PRIM: `--k-bottom-nav-h` cubre toda la franja y los Drawers (z ≥ 45) la tapan.
 * - «Ocultar al scrollear» (`html[data-k-bnav-autohide]`): el controlador `bottom-nav-autohide.ts` baja con `import()`
 *   solo en el celular, con la opción prendida y sin reduced motion (con reduced motion nunca se oculta). Al ocultarse
 *   pone `html[data-k-bnav-hidden]` (la barra, el FAB y el toast se deslizan juntos; la variable NO cambia). Vuelve con
 *   foco dentro de la barra, en cada cambio de ruta y al cerrarse el teclado (acá abajo).
 *
 * Se renderiza siempre y decide el CSS (`bottom-nav.module.css`: visible solo bajo 768 px, el mismo corte que
 * `.desktopOnly`). Los destinos salen de `bottomNavFor` (`lib/nav.ts`, única fuente del nav); el activo, del mismo
 * `activeNavHref` del sidebar.
 *
 * «Más» abre el `MobileNavDrawer` (hoja inferior, `Drawer side="bottom"`): baja con `next/dynamic` recién al primer
 * toque (precarga en hover/foco/toque), así en escritorio nunca se descarga (C-PF2).
 *
 * Teclado virtual: en iOS una barra `position: fixed` salta sobre el teclado y tapa el campo. Con un campo enfocado y
 * el viewport visual por debajo del 75 % del alto, la barra se oculta (`hidden`, sin animación) y el `<html>` lleva
 * `data-k-keyboard` (globals.css saca el FAB, que también tapaba el campo; E4).
 */
import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { IconMenu } from "@/components/ui/icons";
import { bottomNavFor } from "@/lib/nav";
import { UI_DEFAULTS } from "@/lib/ui-tier";
import type { Capability } from "@/lib/capabilities";
import { useTenantModules } from "./tenant-modules-context";
import { usePrefersReducedMotion, useUiPrefsOptional, useUiTier } from "./ui-prefs-context";
import type { AutohideController } from "./bottom-nav-autohide";
import { NAV_ICONS, activeNavHref, useCapSet, useOnlinePayments } from "./sidebar";
import styles from "./bottom-nav.module.css";

const loadDrawer = () => import("./mobile-nav-drawer");
// El autohide (reducer + listeners) no va al first load: lo baja el efecto de abajo solo cuando aplica.
const loadAutohide = () => import("./bottom-nav-autohide");
const preloadDrawer = () => void loadDrawer();

const MobileNavDrawer = dynamic(() => loadDrawer().then((m) => m.MobileNavDrawer), {
  ssr: false,
  // El Drawer es una capa fija: mientras llega no hay nada que reservar (CLS 0).
  loading: () => null,
});

/** Lo mínimo de un `Element` que hace falta para decidir si abre teclado (testeable sin DOM). */
type FocusLike = { tagName: string; type?: string; isContentEditable?: boolean } | null | undefined;

/** Tipos de `<input>` que NO abren el teclado virtual (se tocan, no se escriben). */
const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image", "hidden"]);

/** ¿El elemento enfocado abre el teclado en pantalla? */
export function isEditableTarget(el: FocusLike): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((el.type ?? "text").toLowerCase());
  return false;
}

/**
 * ¿Está el teclado virtual abierto? Hace falta el campo enfocado: el viewport visual también se achica con el zoom de
 * pellizco, y ahí la barra no tiene que desaparecer. 0,75 = umbral de C-MB1 (un teclado de celular ocupa ~40 % del
 * alto; la barra de direcciones de Safari al colapsar mueve ~10 %).
 */
export function isVirtualKeyboardOpen(p: { editable: boolean; viewportHeight: number; innerHeight: number }): boolean {
  return p.editable && p.innerHeight > 0 && p.viewportHeight < 0.75 * p.innerHeight;
}

type AttrTarget = { setAttribute(name: string, value: string): void; removeAttribute(name: string): void };

/** `html[data-k-keyboard]` mientras el teclado virtual está abierto (lo lee globals.css: FAB fuera y franja en 0). */
export function applyKeyboardMark(root: AttrTarget, open: boolean): void {
  if (open) root.setAttribute("data-k-keyboard", "");
  else root.removeAttribute("data-k-keyboard");
}

function useVirtualKeyboardOpen(initial: boolean): boolean {
  const [open, setOpen] = useState(initial);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () =>
      setOpen(
        isVirtualKeyboardOpen({
          editable: isEditableTarget(document.activeElement as HTMLElement | null),
          viewportHeight: vv.height,
          innerHeight: window.innerHeight,
        })
      );
    // `resize` del viewport visual = el teclado entró o salió; focusin/focusout = cambió el campo (en Android el
    // viewport puede no cambiar de alto si el navegador redimensiona el layout entero).
    vv.addEventListener("resize", update);
    window.addEventListener("focusin", update);
    window.addEventListener("focusout", update);
    return () => {
      vv.removeEventListener("resize", update);
      window.removeEventListener("focusin", update);
      window.removeEventListener("focusout", update);
    };
  }, []);
  return open;
}

export function BottomNav({
  caps,
  isPlatformAdmin,
  onOpenAppearance,
  userName,
  defaultMoreOpen = false,
  defaultKeyboardOpen = false,
}: {
  caps: readonly Capability[];
  isPlatformAdmin: boolean;
  onOpenAppearance?: () => void;
  /** Nombre del usuario para el encabezado de «Más» (`actor.practitionerName`); sin él, la hoja va sin encabezado. */
  userName?: string;
  /** Solo para el test de render (sin jsdom no hay click). */
  defaultMoreOpen?: boolean;
  /** Solo para el test de render (sin jsdom no hay visualViewport). */
  defaultKeyboardOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultMoreOpen);
  // Una vez abierto queda montado: así el Drawer anima la salida y el segundo toque no vuelve a pedir el chunk.
  const [mounted, setMounted] = useState(defaultMoreOpen);
  const keyboardOpen = useVirtualKeyboardOpen(defaultKeyboardOpen);
  const pathname = usePathname();
  const search = useSearchParams();
  const { list: modules } = useTenantModules();
  const capSet = useCapSet(caps);
  const onlinePayments = useOnlinePayments();
  const entries = useMemo(() => bottomNavFor(modules, capSet, { onlinePayments }), [modules, capSet, onlinePayments]);
  const active = activeNavHref(
    entries.flatMap((e) => (e.kind === "link" ? [e.href] : [])),
    pathname,
    search
  );

  // «Ocultar al scrollear»: solo en el teléfono (en tablet y escritorio la barra no se ve; `useUiTier` es comportamiento,
  // no markup), con la opción prendida y sin reduced motion. Sin `UiPrefsProvider` (render tests sueltos), los defaults.
  // Reduced motion por la media query nativa y no por framer: la barra no es animación de framer y el import la sumaba
  // al ratchet de importadores (C-F3.7).
  const prefs = useUiPrefsOptional()?.prefs ?? UI_DEFAULTS;
  const tier = useUiTier();
  const reduceMotion = usePrefersReducedMotion();
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const navRef = useRef<HTMLElement | null>(null);
  const ctrlRef = useRef<AutohideController | null>(null);
  const autohide = prefs.hide && tier === "phone" && !reduceMotion;
  useEffect(() => {
    if (!autohide) return;
    let ctrl: AutohideController | null = null;
    let cancelled = false;
    void loadAutohide()
      .then((m) => {
        if (cancelled || !navRef.current) return;
        ctrl = m.attachBottomNavAutohide({
          doc: document,
          win: window,
          nav: navRef.current,
          reducedMotion: () => reduceRef.current,
        });
        ctrlRef.current = ctrl;
      })
      .catch(() => {
        /* sin el chunk (red caída): la barra queda fija, que es el estado seguro */
      });
    return () => {
      cancelled = true;
      ctrl?.dispose();
      ctrlRef.current = null;
    };
  }, [autohide]);

  // Navegar (también con atrás/adelante) cierra el menú y trae la barra.
  useEffect(() => {
    setOpen(false);
    ctrlRef.current?.show();
  }, [pathname]);

  // Teclado: `data-k-keyboard` en el `<html>` mientras esté abierto; al cerrarse, la barra vuelve visible (si se había
  // ocultado al scrollear mientras se escribía, volver del teclado sin barra desorienta).
  useEffect(() => {
    applyKeyboardMark(document.documentElement, keyboardOpen);
    if (!keyboardOpen) ctrlRef.current?.show();
  }, [keyboardOpen]);
  useEffect(() => () => applyKeyboardMark(document.documentElement, false), []);

  return (
    <>
      <nav
        ref={navRef}
        aria-label="Navegación principal"
        className={`k-glass-strong ${styles.bar}`}
        data-k-bottom-nav
        hidden={keyboardOpen || undefined}
      >
        {entries.map((e) => {
          if (e.kind === "more") {
            return (
              <button
                key="more"
                type="button"
                className={styles.item}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => {
                  setMounted(true);
                  setOpen(true);
                }}
                onPointerEnter={preloadDrawer}
                onTouchStart={preloadDrawer}
                onFocus={preloadDrawer}
              >
                <span className={styles.icon}>
                  <IconMenu size={24} />
                </span>
                <span className={styles.label}>{e.label}</span>
              </button>
            );
          }
          const on = active === e.href;
          const I = NAV_ICONS[e.icon];
          return (
            <Link
              key={e.href}
              href={e.href}
              aria-current={on ? "page" : undefined}
              className={on ? `${styles.item} ${styles.itemOn}` : styles.item}
            >
              {/* El activo no va solo por color (AA): la pastilla detrás del ícono es un canal de forma. */}
              <span className={styles.icon}>
                <I size={24} />
              </span>
              <span className={styles.label}>{e.label}</span>
            </Link>
          );
        })}
      </nav>
      {mounted && (
        <MobileNavDrawer
          open={open}
          onClose={() => setOpen(false)}
          isPlatformAdmin={isPlatformAdmin}
          caps={caps}
          onOpenAppearance={onOpenAppearance}
          userName={userName}
        />
      )}
    </>
  );
}

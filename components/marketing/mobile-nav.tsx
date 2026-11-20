"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import s from "./site-header.module.css";

/**
 * GA WEB-1 «Shell» (plan «GA» §5.2; diseño `brand-kit/prototipos/lab-4-sistema`, `_fuente/parts.mjs` `header` + `ISLAND`)
 * · La ÚNICA isla del shell del sitio de la marca: la barra del encabezado y el menú del celular (< 900 px).
 *
 * Por qué es isla y no `<details>` + CSS (lo que pedía el contrato «si alcanza»): no alcanza, por tres cosas que solo se
 * saben en el cliente.
 *   1. `aria-current`: el layout es estático y compartido por todas las páginas del grupo; un server component no conoce
 *      la ruta. Sale de `usePathname()` (ya viaja en el runtime del App Router: no suma peso).
 *   2. La navegación entre páginas del grupo es blanda (`next/link`; la entrada de TRX-W corre «solo en navegación
 *      interna», §5.6): el layout NO se remonta, así que un `<details>` abierto seguiría abierto encima de la página
 *      nueva. El menú se cierra cuando cambia la ruta.
 *   3. El encabezado se cierra en una píldora al bajar (`data-stuck`). `animation-timeline: scroll()` no está en Firefox
 *      ni en Safari < 26; un listener pasivo sí está en todos.
 * El JS propio es este archivo solo (medido en el informe de la sesión). Sin framer, toast, modal, drawer ni
 * `lib/motion*` (C-F7), y sin `matchMedia` (ratchet): el corte a escritorio se lee de `innerWidth` en `resize`, y solo
 * con el menú abierto.
 *
 * Sin JS (o antes de hidratar): el encabezado es `position: absolute` (sube con la página: nunca queda texto blanco
 * flotando sobre una sección clara) y el botón del menú no abre; todo lo del menú está también en el pie y el CTA queda
 * a la vista. `data-live` lo pone el primer efecto y recién ahí pasa a `fixed`.
 *
 * Accesibilidad: patrón disclosure (`aria-expanded` + `aria-controls`). Escape cierra y devuelve el foco al botón; si el
 * foco sale del encabezado y del menú (Tab después del último link), se cierra: sin eso el foco seguiría por la página
 * tapada. Cerrado, el menú es `visibility: hidden` (fuera del orden de tabulación y del lector).
 */

export type ShellNavItem = { href: string; label: string };

type Props = {
  /** El logo con su link al inicio: llega renderizado desde el servidor (no entra al bundle de la isla). */
  logo: ReactNode;
  /** Items del registro (`lib/marketing/routes.ts`), ya resueltos en el servidor: el registro no viaja al cliente. */
  items: readonly ShellNavItem[];
  login: ShellNavItem;
  signup: ShellNavItem & { shortLabel: string };
};

/** Desde cuántos px de scroll el encabezado se cierra en la píldora (prototipo: `scrollY > 40`). */
const STUCK_AFTER_PX = 40;
/** Corte del menú del celular: el mismo `899px` del CSS. */
const DESKTOP_MIN_PX = 900;
const MENU_ID = "mk-menu";

/** `/funcionalidades/agenda` marca «Funcionalidades»; `/para/…` no marca nada. Exige el separador (`/ayudas` ≠ `/ayuda`). */
function isCurrent(pathname: string | null, href: string): boolean {
  return pathname != null && (pathname === href || pathname.startsWith(`${href}/`));
}

const ARROW = (
  <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M2 8h11M9 3.5 13.5 8 9 12.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function HeaderBar({ logo, items, login, signup }: Props) {
  const pathname = usePathname();
  // null = todavía no hidrató (encabezado `absolute`, ver arriba).
  const [stuck, setStuck] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // `setStuck` con el mismo valor no re-renderiza: el listener solo cuesta cuando se cruza el umbral.
    const onScroll = () => setStuck(window.scrollY > STUCK_AFTER_PX);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Navegación blanda: el layout sigue montado, el menú no puede quedar abierto sobre la página nueva.
  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const prevOverflow = root.style.overflow;
    // El menú tapa toda la pantalla: sin esto, arrastrar sobre él mueve la página de atrás.
    root.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as Node | null;
      if (t && !headerRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    // Girar el celular o agrandar la ventana: a ≥ 900 el CSS ya esconde el menú; si quedara «abierto» el scroll
    // seguiría trabado.
    const onResize = () => {
      if (window.innerWidth >= DESKTOP_MIN_PX) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("resize", onResize);
    return () => {
      root.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const close = () => setOpen(false);
  const current = (href: string) => (isCurrent(pathname, href) ? ("page" as const) : undefined);

  return (
    <>
      <header
        ref={headerRef}
        className={s.header}
        data-live={stuck !== null ? "" : undefined}
        data-stuck={stuck ? "" : undefined}
        data-open={open ? "" : undefined}
      >
        <div className={s.inner}>
          {logo}
          <nav className={s.nav} aria-label="Principal">
            <ul className={s.navList} role="list">
              {items.map((it) => (
                <li key={it.href}>
                  <Link href={it.href} aria-current={current(it.href)}>
                    {it.label}
                  </Link>
                </li>
              ))}
              <li className={s.navLogin}>
                {/* `<a>` plano a propósito: §5.8 barrera 4, salir del embudo hacia la app es navegación dura. */}
                <a href={login.href}>{login.label}</a>
              </li>
            </ul>
          </nav>
          {/* `<a>` plano (GA-5-ZF M3): al alta se entra con navegación dura, §5.8 barrera 4 (como «Ingresar»). */}
          <a href={signup.href} className={s.cta}>
            <span className={s.ctaFull}>{signup.label}</span>
            <span className={s.ctaShort}>{signup.shortLabel}</span>
          </a>
          <button
            ref={toggleRef}
            type="button"
            className={s.toggle}
            aria-expanded={open}
            aria-controls={MENU_ID}
            aria-label={open ? "Cerrar menú" : "Abrir menú"}
            onClick={() => setOpen((v) => !v)}
          >
            <i />
            <i />
          </button>
        </div>
      </header>
      <nav ref={menuRef} className={s.menu} id={MENU_ID} aria-label="Menú" data-open={open ? "" : undefined}>
        <ul className={s.menuList} role="list">
          {items.map((it) => (
            <li key={it.href}>
              <Link href={it.href} aria-current={current(it.href)} onClick={close}>
                {it.label}
              </Link>
            </li>
          ))}
          <li>
            <a href={login.href}>{login.label}</a>
          </li>
        </ul>
        <a href={signup.href} className={s.menuCta} onClick={close}>
          {signup.label} <i>{ARROW}</i>
        </a>
      </nav>
    </>
  );
}

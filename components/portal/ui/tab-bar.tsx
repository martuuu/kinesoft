"use client";

/**
 * [PP-UIK] Barra de pestañas del portal del paciente (plan §33 §5.1, PP0-a, PP0-g; prototipo `design_source/pp0/`).
 *
 * Por qué así:
 * - **Solo CSS + una isla mínima.** El portal es superficie pública (≤ 125 kB, sin framer ni las primitivas del
 *   workspace). El JS de acá hace dos cosas: marcar la pestaña activa por `usePathname` (la barra vive en el layout del
 *   consultorio, que no conoce la ruta: si la pasara la page, el indicador no podría deslizarse entre pestañas porque
 *   la barra se volvería a montar) y ocultarla al scrollear. El indicador se mueve por `transform` en CSS.
 * - **Oculta al scrollear por defecto (PP0-a)**, ajustable por el paciente en Ajustes: el layout lee la preferencia y
 *   la pasa por `variant` / `autoHide`. El estado «oculta» es un atributo (`data-hidden`) que se pone directo en el
 *   nodo: sin `useState`, un scroll no re-renderiza nada. Con foco adentro (teclado), con reduced motion y en
 *   escritorio el CSS la muestra igual.
 * - **Escritorio = riel lateral por container query (PP0-g)**: mismo markup; necesita estar dentro de `PortalShell`
 *   (que es el contenedor). `railHeader` / `railFooter` solo se ven en el riel.
 * - El indicador se posiciona por `data-n` / `data-i` (CSS estático, sin variables CSS locales: `design-tokens` exige
 *   que toda variable CSS usada esté definida en `app/globals.css`).
 *
 * Uso (W4, `app/(portal)/portal/c/[slug]/layout.tsx`):
 *   <PortalShell palette={tenant.palette} header={…} nav={
 *     <PortalTabBar label="Secciones del consultorio" items={[{ key: "inicio", href: …, label: "Inicio", icon: <IconHome/> }, …]}
 *       variant={prefs.bar} autoHide={prefs.autoHide} railHeader={<PortalHeaderBrand … />} />
 *   }>{children}</PortalShell>
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { activeTabKey } from "./tab-bar-logic";
import s from "./tab-bar.module.css";

export type PortalTabBarItem = {
  key: string;
  href: string;
  label: string;
  /** Ícono de 24 px que hereda `currentColor` (lo pone W4; acá no se elige set de íconos). */
  icon: ReactNode;
  /** Número del globito (p. ej. pagos pendientes). 0 o ausente = sin globito. */
  badge?: number;
  /** Texto para lector de pantalla del globito («2 pagos pendientes»); sin él se lee solo el número. */
  badgeLabel?: string;
  /** Sale del portal (p. ej. al turnero): nunca queda activa. */
  external?: boolean;
};

export type PortalTabBarProps = {
  items: readonly PortalTabBarItem[];
  /** `aria-label` del `<nav>`. */
  label: string;
  /** Fuerza la activa; si no, sale del pathname (prefijo más largo). */
  activeKey?: string | null;
  /** Preferencia del paciente (Ajustes): «floating» (default, PP0-a) o «fixed» (pegada abajo, ancho completo). */
  variant?: "floating" | "fixed";
  /** Ocultar al scrollear hacia abajo (default true, PP0-a). */
  autoHide?: boolean;
  /** Arriba del riel en escritorio (logo + nombre del consultorio). */
  railHeader?: ReactNode;
  /** Abajo del riel en escritorio (p. ej. «Cambiar de consultorio»). */
  railFooter?: ReactNode;
};

/** Menos que esto no cuenta como «scrolleó» (el rebote de iOS y el trackpad mandan deltas chicos). */
const MIN_DELTA = 6;
/** Arriba de todo la barra siempre se ve. */
const TOP_ZONE = 56;

export function PortalTabBar({
  items,
  label,
  activeKey,
  variant = "floating",
  autoHide = true,
  railHeader,
  railFooter,
}: PortalTabBarProps) {
  const pathname = usePathname();
  const ref = useRef<HTMLElement>(null);
  const active = activeKey !== undefined ? activeKey : activeTabKey(items, pathname);
  const index = items.findIndex((t) => t.key === active);

  useEffect(() => {
    const nav = ref.current;
    if (!nav || !autoHide) return;
    // Cambió la ruta: la barra vuelve a verse (si no, la page nueva arranca sin navegación visible).
    nav.removeAttribute("data-hidden");
    let last = window.scrollY;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const y = window.scrollY;
        const atBottom = window.innerHeight + y >= document.documentElement.scrollHeight - 4;
        if (y < TOP_ZONE || atBottom) {
          nav.removeAttribute("data-hidden");
          last = y;
          return;
        }
        if (Math.abs(y - last) < MIN_DELTA) return;
        nav.toggleAttribute("data-hidden", y > last);
        last = y;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      nav.removeAttribute("data-hidden");
    };
  }, [autoHide, pathname]);

  return (
    <nav
      ref={ref}
      aria-label={label}
      className={s.bar}
      data-variant={variant}
      data-autohide={autoHide ? "" : undefined}
    >
      {railHeader ? <div className={s.railHeader}>{railHeader}</div> : null}
      <div className={s.tabs} data-n={items.length}>
        <span className={s.indicator} data-i={index >= 0 ? index : undefined} aria-hidden="true" />
        {items.map((t) => {
          const on = t.key === active;
          return (
            <Link key={t.key} href={t.href} className={s.link} aria-current={on ? "page" : undefined}>
              <span className={s.icon} aria-hidden="true">
                {t.icon}
              </span>
              <span className={s.label}>{t.label}</span>
              {t.badge ? (
                <span className={s.badge}>
                  <span aria-hidden="true">{t.badge > 99 ? "99+" : t.badge}</span>
                  <span className="k-sr-only">{t.badgeLabel ?? String(t.badge)}</span>
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>
      {railFooter ? <div className={s.railFooter}>{railFooter}</div> : null}
    </nav>
  );
}

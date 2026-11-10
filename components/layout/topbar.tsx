"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { IconChevD, IconSearch } from "@/components/ui/icons";
import { NotificationsBell } from "@/components/dashboard/notifications-bell";
import { USER_NO_NAME } from "@/lib/display-name";
import type { Capability } from "@/lib/capabilities";
import { useTenantModules } from "./tenant-modules-context";
import { TenantSwitcher } from "./tenant-switcher";
import { TopbarAccountMenu } from "./topbar-account-menu";
import { ShellBrandMark } from "./shell-brand-mark";
import { useTenantBrand } from "./tenant-brand-context";
import { openCommandPalette, preloadCommandPalette } from "./command-palette-launcher";
import { activeNavHref, CONFIG_HREF, PLATFORM_HREF, shellNavItems, useCapSet, useOnlinePayments } from "./sidebar";
import styles from "./shell.module.css";

/**
 * EV0 (EV-S): misma fuente que el sidebar (`navFor` de `lib/nav.ts` vía
 * `shellNavItems`), con los mismos filtros de módulo, capability y
 * `tenant.admin` para Configuración. Acá Configuración se muestra como
 * "Config" (pill corta) y Plataforma, que antes no estaba en el topbar,
 * aparece para el admin de plataforma: con el chrome "topbar" no tenía
 * forma de llegar.
 *
 * PL-F1c (H3 del barrido de UI muerta): el buscador era un `<div>` sin handler, la campana un ícono inerte y el
 * avatar decía «Lucía Méndez» (prototipo) para todos. Ahora: el buscador abre ⌘K (el mismo evento que dispara el
 * buscador del dashboard), la campana es `NotificationsBell` (la real) y el avatar es el usuario de la sesión con
 * su menú de cuenta (`TopbarAccountMenu`: Apariencia, Ayuda y soporte, turnero propio, Seguridad, Cambiar de
 * consultorio, Cerrar sesión).
 *
 * MB2-CHROME (C-MB2-D, zb-M7 / AUDIT `pv zb-M7 topbar-1366`): a 1366 y 1024 las pastillas se partían en dos líneas y la
 * barra pasaba de 94 a 135 px. Ahora van en una línea y lo que no entra se muda a «Más ▾» (`topbarFit`, medido con un
 * ResizeObserver: el ancho real depende de la fuente, de los módulos y del rol). Debajo de 1280 el logo del consultorio
 * va en su caja de 40×40 (hallazgo 1 de MB2), el buscador queda en el ícono y el selector se angosta (CSS).
 */

/**
 * Cuántas pastillas entran en `available` px: todas si entran; si no, las primeras que entran dejando lugar a «Más»
 * (`moreWidth`). Mismo orden que el sidebar: lo que se muda a «Más» es lo menos usado (el final de `lib/nav.ts`).
 */
export function topbarFit(widths: readonly number[], available: number, gap: number, moreWidth: number): number {
  const total = widths.reduce((sum, w, i) => sum + w + (i > 0 ? gap : 0), 0);
  if (total <= available) return widths.length;
  let used = moreWidth;
  let n = 0;
  for (const w of widths) {
    const next = used + gap + w;
    if (next > available) break;
    used = next;
    n++;
  }
  return n;
}

/** Gap del nav (= `.topNav` / `.topNavWrap`) y ancho de reserva de «Más» antes de poder medirlo. */
const TOP_GAP = 4;
const MORE_FALLBACK_W = 84;

// En el server no hay layout: `useEffect` (no corre) en lugar del aviso de `useLayoutEffect`.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function TopBar({
  caps = [],
  isPlatformAdmin = false,
  userName = USER_NO_NAME,
  onOpenAppearance,
  ownPublicBooking = null,
}: {
  /** PL-F: switch del turnero propio en el menú de cuenta (null = no atiende). */
  ownPublicBooking?: { practitionerId: string; enabled: boolean; myMp?: boolean } | null;
  caps?: readonly Capability[];
  isPlatformAdmin?: boolean;
  /** `actor.practitionerName` (pasa por `displayUserName`: nunca el email, decisión 19). */
  userName?: string;
  onOpenAppearance?: () => void;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { list: modules, has } = useTenantModules();
  const { logoUrl } = useTenantBrand();
  const capSet = useCapSet(caps);
  const onlinePayments = useOnlinePayments();
  const links = useMemo(() => {
    const items = shellNavItems(modules, capSet, onlinePayments).map((it) => ({
      href: it.href,
      label: it.href === CONFIG_HREF ? "Config" : it.label,
    }));
    if (isPlatformAdmin) items.push({ href: PLATFORM_HREF, label: "Plataforma" });
    return items;
  }, [modules, capSet, onlinePayments, isPlatformAdmin]);
  const active = activeNavHref(
    links.map((it) => it.href),
    pathname,
    search
  );

  // ── Pastillas que entran (C-MB2-D) ──
  // Server y primer render: todas (el HTML no depende del ancho; `.topNav` recorta, nunca hay dos filas). Antes de
  // pintar se mide y lo que sobra pasa a «Más».
  const [fit, setFit] = useState(links.length);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const linksKey = links.map((l) => l.href).join("|");
  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    const nav = navRef.current;
    if (!wrap || !nav) return;
    const available = wrap.clientWidth;
    // Oculto (otro chrome, tablet, teléfono): no hay nada que medir; se mide al volver a verse (el RO avisa).
    if (available === 0) return;
    const widths = Array.from(nav.querySelectorAll<HTMLElement>("[data-top-link]"), (a) => a.getBoundingClientRect().width);
    const moreW = moreRef.current?.getBoundingClientRect().width || MORE_FALLBACK_W;
    setFit(topbarFit(widths, available, TOP_GAP, moreW));
  }, []);
  useIsoLayoutEffect(() => {
    setFit(links.length);
    measure();
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(wrap);
    // La fuente web cambia el ancho de las pastillas al cargar.
    void document.fonts?.ready.then(measure, () => {});
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `linksKey` resume `links`
  }, [linksKey, measure]);
  const visible = Math.min(fit, links.length);
  const overflow = links.slice(visible);
  const overflowActive = overflow.some((l) => l.href === active);

  return (
    <header className={`k-glass ${styles.topbar}`}>
      {/* PV BR-a: sin logo del consultorio, solo la baldosa. El wordmark nuevo es ~2× el anterior y esta barra ya lleva
          hasta ~9 pastillas, el buscador (260) y el selector de consultorio (220): con el texto, la nav se apretaba en
          anchos de notebook. MB2-BRAND (D-MB2-8): con logo, el del consultorio en su caja de 160×32 (es lo que
          identifica en qué consultorio se está; el selector ya no lo repite). MB2-CHROME: < 1280, la caja de 40×40. */}
      {logoUrl ? (
        <>
          <span className={styles.topBrandWide}>
            <ShellBrandMark kineSize={30} kineMarkOnly />
          </span>
          <span className={styles.topBrandMark}>
            <ShellBrandMark collapsed kineSize={30} kineMarkOnly />
          </span>
        </>
      ) : (
        <ShellBrandMark kineSize={30} kineMarkOnly />
      )}
      <div ref={wrapRef} className={styles.topNavWrap}>
        <nav ref={navRef} className={styles.topNav}>
          {links.map((it, i) => {
            const on = active === it.href;
            const hidden = i >= visible;
            return (
              <Link
                key={it.href}
                href={it.href}
                data-top-link
                aria-current={on ? "page" : undefined}
                aria-hidden={hidden || undefined}
                tabIndex={hidden ? -1 : undefined}
                className={[styles.topLink, on && styles.topLinkOn, hidden && styles.topLinkHidden].filter(Boolean).join(" ")}
              >
                {it.label}
              </Link>
            );
          })}
        </nav>
        <TopMore items={overflow} active={active} activeInside={overflowActive} buttonRef={moreRef} />
      </div>
      <button
        type="button"
        // El mismo ⌘K que escucha `CommandPaletteLauncher` (lo hace igual el buscador del dashboard). PF1.0-a: el
        // panel se baja al abrir; hover/foco lo precargan.
        onClick={openCommandPalette}
        onPointerEnter={preloadCommandPalette}
        onFocus={preloadCommandPalette}
        aria-label="Abrir búsqueda rápida"
        className={`k-glass ${styles.topSearch}`}
      >
        <IconSearch size={15} />
        <span className={styles.topSearchText}>
          {has("sesiones") ? "Buscar paciente, ejercicio…" : "Buscar paciente…"}
          <span style={{ flex: 1 }} />
          <span className="k-mono" style={{ fontSize: 10, fontWeight: 700, color: "var(--navy-500)" }}>
            ⌘K
          </span>
        </span>
      </button>
      <div className={styles.topRight}>
        {/* IAM-3b: con 2+ consultorios, el selector también en el chrome de barra superior. */}
        <div className={styles.topSwitcher}>
          <TenantSwitcher />
        </div>
        <NotificationsBell />
        <TopbarAccountMenu name={userName} onOpenAppearance={onOpenAppearance} ownPublicBooking={ownPublicBooking} />
      </div>
    </header>
  );
}

/**
 * «Más ▾» del topbar: las secciones que no entran en la fila. Siempre en el HTML (oculto con `hidden` mientras todo
 * entra) para poder medir su ancho. Lista de links (no `role="menu"`: son navegación, se recorren con Tab); cierra con
 * Escape (devuelve el foco al botón), con un clic afuera y al elegir.
 */
function TopMore({
  items,
  active,
  activeInside,
  buttonRef,
}: {
  items: readonly { href: string; label: string }[];
  active: string | null;
  activeInside: boolean;
  buttonRef: React.MutableRefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const empty = items.length === 0;
  useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, buttonRef]);
  return (
    <div ref={wrapRef} className={styles.topMoreWrap}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        hidden={empty}
        onClick={() => setOpen((v) => !v)}
        className={activeInside ? `${styles.topMore} ${styles.topMoreOn}` : styles.topMore}
      >
        Más
        <IconChevD size={14} />
      </button>
      {open && !empty && (
        <div className={styles.topMorePanel} aria-label="Más secciones" role="group">
          {items.map((it) => {
            const on = active === it.href;
            return (
              <Link
                key={it.href}
                href={it.href}
                aria-current={on ? "page" : undefined}
                className={on ? `${styles.topMoreItem} ${styles.topMoreItemOn}` : styles.topMoreItem}
                onClick={() => setOpen(false)}
              >
                {it.label}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

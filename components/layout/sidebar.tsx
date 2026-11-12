"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { m } from "framer-motion";
import { createPortal } from "react-dom";
import { DUR, EASE_OUT } from "@/lib/motion";
import {
  IconHome,
  IconCal,
  IconUsers,
  IconClock,
  IconHeart,
  IconActivity,
  IconDumbbell,
  IconChart,
  IconSettings,
  IconLogout,
  IconBookmark,
  IconPalette,
  IconPlans,
  IconTag,
  IconMenu,
} from "@/components/ui/icons";
import { IconWallet } from "@/components/ui/icon-wallet";
import { IconReport } from "@/components/ui/icon-report";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { navFit, navFor, type NavIconKey, type NavItem } from "@/lib/nav";
import type { Capability } from "@/lib/capabilities";
import type { TenantModule } from "@/lib/tenant-modules";
import { useTenantModules } from "./tenant-modules-context";
import { TenantSwitcher } from "./tenant-switcher";
import { ShellBrandMark } from "./shell-brand-mark";
import { useTenantBrand } from "./tenant-brand-context";
import { useUiTier } from "./ui-prefs-context";
import styles from "./shell.module.css";

/**
 * EV0 (EV-S): el sidebar ya no tiene lista propia. Renderiza
 * `navFor(modules, caps)` de `lib/nav.ts` (única fuente, compartida con el
 * topbar y los atajos ⌘K): antes de EV0 la lista estaba copiada acá y un
 * consultorio General veía Diagnóstico/Seguimiento/Ejercicios sin poder
 * usarlos. Esconder es UX; la barrera es `assertModule` (el layout del segmento usa `moduleWall`, VX2-b2).
 */
export const NAV_ICONS: Record<NavIconKey, ComponentType<{ size?: number }>> = {
  home: IconHome,
  calendar: IconCal,
  users: IconUsers,
  clock: IconClock,
  heart: IconHeart,
  activity: IconActivity,
  dumbbell: IconDumbbell,
  chart: IconChart,
  settings: IconSettings,
  plans: IconPlans,
  bookmark: IconBookmark,
  tag: IconTag,
  wallet: IconWallet,
  report: IconReport,
};

export const CONFIG_HREF = "/configuracion";
export const PLATFORM_HREF = "/plataforma";

/**
 * MB2-CHROME (E5): rótulo del riel de tablet (10,5 px en 60 px de ancho). «Sala de espera» usa el `shortLabel` de la
 * barra inferior; «Configuración» no entra en una línea y va «Config», como en la barra superior. El resto entra (o
 * parte en dos líneas: «Terapia / Manual»). Sin corto, el riel muestra el rótulo de siempre.
 */
export function railShortLabel(it: Pick<NavItem, "href" | "label" | "shortLabel">): string | null {
  if (it.href === CONFIG_HREF) return "Config";
  return it.shortLabel && it.shortLabel !== it.label ? it.shortLabel : null;
}

/**
 * Entradas del nav para el actor: módulos del tenant + capabilities del rol.
 * Es `navFor` pelado: Configuración es de todo miembro desde CF4-NAV (`memberOnly` en
 * `lib/nav.ts`; abre en la pestaña personal de cada uno), así que no hace falta un filtro
 * propio acá. Se mantiene el nombre porque lo comparten
 * sidebar, topbar y los tests de render.
 */
export function shellNavItems(
  modules: ReadonlySet<TenantModule>,
  caps: ReadonlySet<Capability>,
  onlinePayments = false
): NavItem[] {
  return navFor(modules, caps, { onlinePayments });
}

/**
 * CF2 (P-NAV): ¿cobros online prendidos (`MP_CONNECT_MODE` ≠ off)? Lo calcula el layout `(app)` y lo monta el AppShell;
 * lo leen sidebar, topbar, barra inferior y el Drawer «Más» (que arma `SidebarBody`) para esconder «Cobros»
 * (`onlinePaymentsOnly`). Contexto y no prop: el Drawer recibe `caps` del BottomNav y habría que agregarle otra prop
 * a toda la cadena por un booleano. Default `false` = falla cerrado (render sueltos sin AppShell: sin «Cobros»).
 * Reemplaza a `shellNavCaps`, que sacaba `billing.collect` de las caps del shell y con eso escondía «Caja».
 */
const OnlinePaymentsContext = createContext(false);
export const OnlinePaymentsProvider = OnlinePaymentsContext.Provider;
export function useOnlinePayments(): boolean {
  return useContext(OnlinePaymentsContext);
}

/**
 * Set estable de capabilities: el layout re-renderiza en cada navegación y el
 * array llega nuevo; la clave evita rearmar el nav por identidad.
 */
export function useCapSet(caps: readonly Capability[]): ReadonlySet<Capability> {
  const key = caps.join(",");
  return useMemo(() => new Set<Capability>(key ? (key.split(",") as Capability[]) : []), [key]);
}

/**
 * Qué entrada del nav está activa: la más específica que matchea.
 *
 * Una entrada matchea si el pathname empieza con su path y la URL actual trae
 * todos los query params de su href. Entre las que matchean gana la que exige
 * más params. Así un href con query (`/agenda?view=X`) ilumina solo esa
 * entrada y no también "Agenda", que matchea por prefijo. La Sala de espera
 * vive en `/sala` desde SV11a.
 */
export function activeNavHref(
  hrefs: readonly string[],
  pathname: string | null,
  search: Pick<URLSearchParams, "get"> | null
): string | null {
  if (!pathname) return null;
  let best: { href: string; score: number } | null = null;
  for (const href of hrefs) {
    const [path, query = ""] = href.split("?");
    if (pathname !== path && !pathname.startsWith(`${path}/`)) continue;
    const want = new URLSearchParams(query);
    let ok = true;
    let n = 0;
    want.forEach((v, k) => {
      n++;
      if (search?.get(k) !== v) ok = false;
    });
    if (!ok) continue;
    if (!best || n > best.score) best = { href, score: n };
  }
  return best?.href ?? null;
}

/**
 * [MB2-ZF1] (ZB-A1, hallazgo 9) «Más» del riel de tablet. El riel es de alto completo y a 1024×625 (el navegador de un
 * monitor de recepción) la Titular de Kinesiología tiene 10 secciones + Configuración, ⌘K, campana y avatar: «Caja»
 * quedaba cortada y «Cobros» fuera de la pantalla, sin scroll visible ni otra forma de llegar. Ahora lo que no entra
 * por alto se muda a «Más» (la misma hoja que «Más» del celular, con esas secciones).
 *
 * Se decide MIDIENDO en el cliente: cuánto entra depende del alto de la ventana, de la fuente, del rol y de los
 * módulos, y el server no sabe nada de eso. El HTML del server sale con todas las secciones y sin «Más» (en escritorio
 * no cambia nada); en tablet, antes de pintar, se miden y las que sobran llevan `.railCut` (ocultas solo en el riel).
 *
 * Para medir, `data-rail-measure` en la lista vuelve a mostrar las cortadas un instante (lectura síncrona: no llega a
 * pintarse) y se toman sus altos reales («Terapia Manual» va en dos líneas y mide más). La lista es `flex: 1` con base 0:
 * su alto no depende de cuántos ítems tiene adentro, así que esconder unos no cambia lo disponible y no oscila.
 */
export const RAIL_MEASURE_ATTR = "data-rail-measure";

/** Lo mínimo de la `<nav>` del riel para medir (testeable con un objeto, sin DOM). */
export type RailNavLike = {
  clientHeight: number;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelectorAll(selector: string): ArrayLike<{ offsetHeight: number }>;
};

/**
 * Cuántas secciones entran en el riel (`null` = todas, sin «Más»). `gap` = el `row-gap` de la lista. «Más» es un ítem de
 * una línea: mide lo que el más bajo de la lista.
 */
export function measureRailFit(nav: RailNavLike, gap: number): number | null {
  const available = nav.clientHeight;
  // Oculto (escritorio, celular): no hay nada que medir.
  if (available <= 0) return null;
  nav.setAttribute(RAIL_MEASURE_ATTR, "");
  let sizes: number[];
  try {
    sizes = Array.from(nav.querySelectorAll("[data-rail-item]"), (el) => el.offsetHeight);
  } finally {
    nav.removeAttribute(RAIL_MEASURE_ATTR);
  }
  if (sizes.length === 0) return null;
  const n = navFit(sizes, available, gap, Math.min(...sizes));
  return n >= sizes.length ? null : n;
}

// En el server no hay layout: `useEffect` (no corre) en lugar del aviso de `useLayoutEffect` (mismo molde que topbar.tsx).
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// La hoja de «Más» es la del celular (`mobile-nav-drawer.tsx`): baja recién al primer toque, como desde la barra
// inferior (C-PF2: en escritorio nunca se descarga). Mismo chunk que el de la barra.
const loadRailMore = () => import("./mobile-nav-drawer");
const preloadRailMore = () => void loadRailMore().catch(() => {});
const RailMoreSheet = dynamic(() => loadRailMore().then((m) => m.MobileNavDrawer), { ssr: false, loading: () => null });

/**
 * Tooltip propio del sidebar contraído (S3 de VX0-b): antes era el `title` del navegador, que no aparece con el
 * teclado y tarda ~1 s con el mouse. Sale por portal con `position: fixed` (la lista del nav tiene `overflow-y: auto` y
 * recortaba cualquier hijo absoluto). Es solo visual: el nombre accesible lo da el `aria-label` del ítem. Escape lo
 * cierra sin mover el foco (WCAG 1.4.13).
 */
type Tip = { label: string; top: number; left: number };
type TipHandlers = {
  onPointerEnter?: (e: PointerEvent<Element>) => void;
  onPointerLeave?: () => void;
  onFocus?: (e: FocusEvent<Element>) => void;
  onBlur?: () => void;
};

function useNavTooltip(enabled: boolean) {
  const [tip, setTip] = useState<Tip | null>(null);
  const hide = useCallback(() => setTip(null), []);
  useEffect(() => {
    if (!tip) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTip(null);
    };
    // Al scrollear la página el ítem se mueve y el tooltip fijo quedaría colgado.
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
    };
  }, [tip, hide]);
  const bind = useCallback(
    (label: string): TipHandlers => {
      if (!enabled) return {};
      const show = (el: Element) => {
        const r = el.getBoundingClientRect();
        setTip({ label, top: r.top + r.height / 2, left: r.right + 12 });
      };
      return {
        onPointerEnter: (e: PointerEvent<Element>) => show(e.currentTarget),
        onPointerLeave: hide,
        // Solo con foco de teclado: el foco que deja un clic no tiene que dejar el cartel puesto.
        onFocus: (e: FocusEvent<Element>) => {
          if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget);
        },
        onBlur: hide,
      };
    },
    [enabled, hide]
  );
  const node =
    tip && typeof document !== "undefined"
      ? createPortal(
          <div role="tooltip" className={styles.tooltip} style={{ top: tip.top, left: tip.left }}>
            {tip.label}
          </div>,
          document.body
        )
      : null;
  return { bind, node, hide };
}

type SidebarProps = {
  collapsed?: boolean;
  isPlatformAdmin?: boolean;
  /**
   * PL-F1c: abre el panel «Apariencia» (ex Tweaks). Antes era un engranaje flotante fijo abajo a la derecha que
   * tapaba el pie de los Drawers (zIndex 100 > 45); ahora vive acá, en el pie. Sin handler (tests), no se muestra.
   */
  onOpenAppearance?: () => void;
  /** PF1.0-a (C-PF2): precarga el chunk de Apariencia al pasar el mouse o llegar con Tab, antes del clic. */
  onPreloadAppearance?: () => void;
  /** Capabilities del rol (array: llega de un Server Component). Sin caps, falla cerrado. */
  caps?: readonly Capability[];
  /**
   * [CF-F] Campana debajo del consultorio activo. Con la Apariencia «Barra lateral» existía solo en el dashboard (AUDIT
   * bell-sin-barra-superior): los avisos no se veían en agenda ni pacientes. La pasa el AppShell al `<aside>` de
   * escritorio (no el Drawer móvil, que también arma `SidebarBody`: serían dos campanas y dos pollers con el `<aside>`
   * oculto montado). Llega por prop y no se importa acá: la campana trae las server actions de notificaciones y el
   * sidebar se renderiza suelto en varios tests del shell.
   */
  bell?: ReactNode;
  /**
   * MB2-CHROME (C-MB2-T): avatar con el menú de cuenta al pie del riel de tablet (lo arma el AppShell con
   * `TopbarAccountMenu`, el mismo de la barra superior y la móvil). En escritorio no se ve: ahí están Apariencia y
   * Cerrar sesión en el pie.
   */
  account?: ReactNode;
  /**
   * MB2-CHROME: botón ⌘K del riel (lo arma el AppShell, que ya importa el lanzador; por prop y no importado acá por lo
   * mismo que la campana: el sidebar se renderiza suelto en tests y el lanzador arrastra el chunk de ⌘K).
   */
  search?: ReactNode;
  /** [MB2-ZF1] Nombre del usuario para el encabezado de la hoja «Más» del riel (como la del celular). */
  userName?: string;
};

/**
 * Sidebar de escritorio. PF1.0-a: el contenido vive en `SidebarBody`, que también arma el Drawer del menú móvil
 * (`mobile-nav-drawer.tsx`): una sola lista para los dos. Bajo 768 px este `<aside>` se esconde por CSS
 * (`.desktopOnly` en `shell.module.css`, que le pone el AppShell) y manda la barra móvil.
 */
export function Sidebar({
  collapsed = false,
  isPlatformAdmin = false,
  caps = [],
  onOpenAppearance,
  onPreloadAppearance,
  className,
  bell,
  account,
  search,
  userName,
}: SidebarProps & { className?: string }) {
  const w = collapsed ? 64 : 232;
  return (
    <aside
      className={["k-glass", styles.sidebar, className].filter(Boolean).join(" ")}
      aria-label="Navegación principal"
      // El ancho queda inline a propósito: lo cambia Apariencia («Barra lateral contraída») y lo afirma el test.
      style={{ width: w, padding: collapsed ? 8 : 18 }}
    >
      <SidebarBody
        collapsed={collapsed}
        isPlatformAdmin={isPlatformAdmin}
        caps={caps}
        onOpenAppearance={onOpenAppearance}
        onPreloadAppearance={onPreloadAppearance}
        bell={bell}
        railMore
        userName={userName}
      />
      {/* MB2-CHROME: ⌘K, campana y cuenta, solo en el riel de tablet (abajo). Fuera del `SidebarBody`, que en escritorio
          lleva la campana arriba. [MB2-ZF1] (ZA-M3, WCAG 2.4.3 / 1.3.2): la campana del riel va ACÁ, entre ⌘K y el
          avatar, en el orden del DOM; antes era la de arriba bajada con `order:` y el Tab pasaba por ella antes que por
          las secciones. Son dos instancias (escritorio y riel), pero solo pide la visible (`createBellGate`). */}
      {search && <div className={`${styles.railOnly} ${styles.railSearch}`}>{search}</div>}
      {bell && <div className={`${styles.railOnly} ${styles.railBell}`}>{bell}</div>}
      {account && <div className={`${styles.railOnly} ${styles.railAccount}`}>{account}</div>}
    </aside>
  );
}

export function SidebarBody({
  collapsed = false,
  isPlatformAdmin = false,
  caps = [],
  onOpenAppearance,
  onPreloadAppearance,
  onNavigate,
  animatedPill = true,
  footerExtra,
  bell,
  railMore = false,
  userName,
}: SidebarProps & {
  /** [MB2-ZF1] (ZB-A1) Medir el alto en el riel de tablet y mudar a «Más» lo que no entra. Solo el `<aside>`. */
  railMore?: boolean;
  /** Drawer móvil: cerrar al tocar un destino. */
  onNavigate?: () => void;
  /**
   * La pastilla del activo se desliza entre ítems con `layoutId` (framer, `m` dentro de `LazyMotion`). En el Drawer
   * va quieta: el `<aside>` de escritorio sigue montado (solo oculto por CSS) y dos `layoutId` iguales se animarían
   * entre sí.
   */
  animatedPill?: boolean;
  /**
   * MB-Z-F3 (B2): ítems extra del pie, antes de Apariencia y Cerrar sesión (el Drawer móvil pone «Mi perfil
   * público»). Antes iban después del `SidebarBody` y quedaban debajo de «Cerrar sesión».
   */
  footerExtra?: ReactNode;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { list: modules } = useTenantModules();
  const capSet = useCapSet(caps);
  const onlinePayments = useOnlinePayments();
  const { logoUrl } = useTenantBrand();
  const items = useMemo(() => shellNavItems(modules, capSet, onlinePayments), [modules, capSet, onlinePayments]);
  // Configuración va al pie (junto a Plataforma y Cerrar sesión), como antes de EV0.
  const main = items.filter((it) => it.href !== CONFIG_HREF);
  const config = items.find((it) => it.href === CONFIG_HREF) ?? null;
  // Plataforma: UNA entrada a /plataforma (índice de EV-P3) que no sale de
  // `lib/nav.ts` porque depende de `actor.isPlatformAdmin`, no del tenant.
  // Activa en cualquier subruta (ejercicios, catálogo, consultorios).
  const active = activeNavHref(
    [...items.map((it) => it.href), ...(isPlatformAdmin ? [PLATFORM_HREF] : [])],
    pathname,
    search
  );
  const { bind, node: tooltip, hide } = useNavTooltip(collapsed);
  const itemClass = (extra?: string) =>
    [styles.navItem, collapsed ? styles.navItemCollapsed : styles.navItemExpanded, extra].filter(Boolean).join(" ");
  const go = () => {
    hide();
    onNavigate?.();
  };
  const appearanceTip = bind("Apariencia");

  // ── [MB2-ZF1] (ZB-A1) Lo que entra en el riel. `useUiTier` es comportamiento (cuándo medir), no markup: el server y el
  // primer render pintan todo, y la medición corre antes de pintar.
  const tier = useUiTier();
  const navRef = useRef<HTMLElement | null>(null);
  const [railFit, setRailFit] = useState<number | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreMounted, setMoreMounted] = useState(false);
  const mainKey = main.map((it) => it.href).join("|");
  const measureRail = useRef(() => {});
  measureRail.current = () => {
    const nav = navRef.current;
    if (!nav) return;
    setRailFit(measureRailFit(nav, parseFloat(getComputedStyle(nav).rowGap) || 0));
  };
  useIsoLayoutEffect(() => {
    setRailFit(null);
    if (!railMore || tier !== "tablet") return;
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => measureRail.current();
    measure();
    // La fuente web cambia el alto de los rótulos de dos líneas al cargar.
    void document.fonts?.ready.then(measure, () => {});
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [railMore, tier, mainKey]);
  // Navegar (también desde la hoja) la cierra.
  useEffect(() => setMoreOpen(false), [pathname]);
  const shown = railFit ?? main.length;
  const cut = main.slice(shown);
  const moreOn = cut.some((it) => it.href === active);

  return (
    <>
      <div className={collapsed ? `${styles.brand} ${styles.brandCollapsed}` : styles.brand}>
        {/* MB2-BRAND (D-MB2-8): con logo del consultorio va el suyo (caja de 160×32; 40×40 contraído) y no el de la
            plataforma. Sin logo, `KineLogo` como antes. PV BR-a: 24 y no 26 expandido. El wordmark de dos palabras
            (BRAND_NAME) es ~2× el anterior y a 26 llenaba justo los ~184 px útiles del sidebar de 232; a 24 queda
            margen (wordmark al 60 % del lado). Colapsado, solo la baldosa. */}
        {/* MB2-CHROME: expandido en Apariencia pero en el riel de tablet (el server no sabe si es tablet: el CSS
            decide). Con logo del consultorio va UNA sola imagen y el riel la mete en la caja de 40×40 por CSS
            (`.brandFit`: sin el nombre al lado); sin logo, la baldosa de la plataforma aparte (sin imagen). */}
        {collapsed ? (
          <ShellBrandMark collapsed kineSize={32} kineMarkOnly />
        ) : logoUrl ? (
          <span className={styles.brandFit}>
            <ShellBrandMark kineSize={24} />
          </span>
        ) : (
          <>
            <span className={styles.brandWide}>
              <ShellBrandMark kineSize={24} />
            </span>
            <span className={styles.brandRail}>
              <ShellBrandMark collapsed kineSize={32} kineMarkOnly />
            </span>
          </>
        )}
      </div>
      {/* IAM-3b (decisión 6: un usuario, varios consultorios): debajo del logo, el consultorio activo. Con 2+ es el
          selector (también colapsado, con las iniciales); con 1, solo el nombre; sin provider, nada. Las opciones
          llegan por `TenantChoiceProvider` (AppShell), no por props. */}
      <div className={styles.switcherSlot}>
        <TenantSwitcher collapsed={collapsed} />
      </div>
      {/* [MB2-ZF1] (ZA-M3) En el riel esta campana se esconde (`railHide`) y se ve la del pie (`Sidebar`). */}
      {bell && (
        <div className={[styles.bellSlot, collapsed && styles.bellSlotCollapsed, styles.railHide].filter(Boolean).join(" ")}>
          {bell}
        </div>
      )}
      <nav ref={navRef} aria-label="Secciones" className={styles.navList} style={{ alignItems: collapsed ? "center" : "stretch" }}>
        {main.map((it, i) => {
          const on = active === it.href;
          const I = NAV_ICONS[it.icon];
          return (
            <Link
              key={it.href}
              href={it.href}
              data-rail-item={railMore || undefined}
              aria-current={on ? "page" : undefined}
              aria-label={collapsed ? it.label : undefined}
              className={[itemClass(on ? styles.navItemOn : undefined), i >= shown && styles.railCut].filter(Boolean).join(" ")}
              onClick={go}
              {...bind(it.label)}
            >
              {/* Pastilla compartida del activo: se desliza entre ítems al cambiar de ruta (`layoutId`). Va detrás
                  del ícono y el texto. Las clases (no `style`) evitan el *style mismatch* de hidratación (S5). */}
              {on &&
                (animatedPill ? (
                  <m.span
                    layoutId="sidebar-active"
                    transition={{ duration: DUR.base, ease: EASE_OUT }}
                    className={styles.activePill}
                  />
                ) : (
                  <span className={styles.activePill} />
                ))}
              <span className={styles.navItemInner}>
                <I size={18} />
                <NavLabel label={it.label} short={railShortLabel(it)} />
              </span>
            </Link>
          );
        })}
        {/* [MB2-ZF1] (ZB-A1) «Más» del riel: solo existe después de medir en tablet (nunca en el HTML del server) y solo
            se ve en el riel (`railOnly`). Activo si la pantalla actual es una de las que se mudaron. */}
        {railMore && cut.length > 0 && (
          <button
            type="button"
            data-rail-more
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            className={`${styles.navButton} ${itemClass(moreOn ? styles.navItemOn : undefined)} ${styles.railOnly}`}
            onClick={() => {
              hide();
              setMoreMounted(true);
              setMoreOpen(true);
            }}
            onPointerEnter={preloadRailMore}
            onPointerDown={preloadRailMore}
            onFocus={preloadRailMore}
          >
            {moreOn && <span className={styles.activePill} />}
            <span className={styles.navItemInner}>
              <IconMenu size={18} />
              <NavLabel label="Más" />
            </span>
          </button>
        )}
      </nav>
      {moreMounted && (
        <RailMoreSheet
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          // Plataforma ya está en el pie del riel: la hoja no la repite.
          isPlatformAdmin={false}
          caps={caps}
          onOpenAppearance={onOpenAppearance}
          userName={userName}
          sections={cut}
        />
      )}
      <div className={styles.footer} style={{ alignItems: collapsed ? "center" : "stretch" }}>
        {isPlatformAdmin && (
          <Link
            href={PLATFORM_HREF}
            aria-current={active === PLATFORM_HREF ? "page" : undefined}
            aria-label={collapsed ? "Plataforma" : undefined}
            className={itemClass(active === PLATFORM_HREF ? styles.navItemFooterOn : undefined)}
            onClick={go}
            {...bind("Plataforma")}
          >
            <IconBookmark size={18} />
            <NavLabel label="Plataforma" />
          </Link>
        )}
        {config && (
          <FooterLink
            href={config.href}
            label={config.label}
            Icon={NAV_ICONS[config.icon]}
            on={active === config.href}
            className={itemClass(active === config.href ? styles.navItemFooterOn : undefined)}
            collapsed={collapsed}
            onClick={go}
            tip={bind(config.label)}
          />
        )}
        {footerExtra}
        {onOpenAppearance && (
          <button
            type="button"
            onClick={() => {
              hide();
              onOpenAppearance();
            }}
            aria-label="Apariencia"
            // MB2-CHROME: en el riel de tablet Apariencia está en el menú de cuenta (avatar del pie).
            className={`${styles.navButton} ${itemClass(styles.railHide)}`}
            {...appearanceTip}
            onPointerEnter={(e) => {
              onPreloadAppearance?.();
              appearanceTip.onPointerEnter?.(e);
            }}
            onFocus={(e) => {
              onPreloadAppearance?.();
              appearanceTip.onFocus?.(e);
            }}
          >
            <IconPalette size={18} />
            <NavLabel label="Apariencia" />
          </button>
        )}
        <form
          action="/api/auth/sign-out"
          method="post"
          className={styles.railHide}
          style={{ width: "100%", display: "flex", justifyContent: "center" }}
        >
          <button
            type="submit"
            aria-label="Cerrar sesión"
            className={`${styles.navButton} ${itemClass(styles.navItemMuted)}`}
            {...bind("Cerrar sesión")}
          >
            <IconLogout size={18} />
            <NavLabel label="Cerrar sesión" />
          </button>
        </form>
      </div>
      {tooltip}
    </>
  );
}

function FooterLink({
  href,
  label,
  Icon,
  on,
  collapsed,
  className,
  onClick,
  tip,
}: {
  href: string;
  label: string;
  Icon: ComponentType<{ size?: number }>;
  on: boolean;
  collapsed: boolean;
  className: string;
  onClick: () => void;
  tip: TipHandlers;
}) {
  return (
    <Link
      href={href}
      aria-current={on ? "page" : undefined}
      aria-label={collapsed ? label : undefined}
      className={className}
      onClick={onClick}
      {...tip}
    >
      <Icon size={18} />
      <NavLabel label={label} short={href === CONFIG_HREF ? "Config" : null} />
    </Link>
  );
}

/**
 * MB2-CHROME: rótulo del ítem. Siempre en el HTML (el CSS lo esconde en escritorio contraído y lo pone bajo el ícono
 * en el riel de tablet). Con `short`, el riel muestra el corto y esconde el largo.
 */
function NavLabel({ label, short = null }: { label: string; short?: string | null }) {
  return (
    <>
      <span className={short ? `${styles.navLabel} ${styles.navLabelLong}` : styles.navLabel}>{label}</span>
      {short && <span className={styles.navShort}>{short}</span>}
    </>
  );
}

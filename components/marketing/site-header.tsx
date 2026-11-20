import Link from "next/link";
import { BRAND_NAME } from "@/lib/brand";
import { directoryMode } from "@/lib/directory-mode";
import {
  AYUDA_PATH,
  CONSULTORIOS_PATH,
  FUNCIONALIDADES_PATH,
  PRECIOS_PATH,
  SEGURIDAD_PATH,
  marketingRoute,
  type MarketingPath,
} from "@/lib/marketing/routes";
import { HeaderBar, type ShellNavItem } from "./mobile-nav";
import s from "./site-header.module.css";

/**
 * GA WEB-1 «Shell» (plan «GA» §5.2) · Encabezado del sitio de la marca. Diseño aprobado: `brand-kit/prototipos/
 * lab-4-sistema` (`_fuente/parts.mjs` `header`, `_fuente/kit.css` `.hd`): transparente sobre la primera pantalla y, al
 * bajar, cerrado en una píldora navy.
 *
 * Server component: resuelve los items contra el registro (`lib/marketing/routes.ts`) y dibuja el logo; lo que necesita
 * el cliente (ruta actual, scroll, menú) vive en la isla `HeaderBar` (`mobile-nav.tsx`), que recibe los items ya
 * resueltos para que el registro entero (títulos y descripciones de 25 rutas) no viaje al bundle.
 *
 * Diferencias a propósito con el prototipo:
 *   - **Sin `backdrop-filter`** (D-VX9): la píldora del prototipo era navy al 92 % con blur; acá es navy sólido.
 *   - El header viejo (`components/landing/site-header.tsx`) leía los días de prueba del catálogo; este layout es
 *     estático y compartido, así que el CTA lleva el texto de la decisión 3 de GA (14 días en todos los planes).
 */

/** Orden del menú (brief de WEB-1 = prototipo). Los rótulos salen del registro: acá solo el orden. */
export const HEADER_NAV_PATHS: readonly MarketingPath[] = [
  FUNCIONALIDADES_PATH,
  PRECIOS_PATH,
  SEGURIDAD_PATH,
  CONSULTORIOS_PATH,
  AYUDA_PATH,
];

/**
 * Rutas del registro que todavía NO tienen página: el menú y el pie no las listan (un link del encabezado a un 404 es
 * peor que un item menos). `[GA-WEB-1S-3]` cruza esta lista con el árbol de `app/`: el día que una página exista, el
 * test se pone rojo y pide sacarla de acá (y el item aparece solo, en su lugar del orden).
 *
 * GA · SIT-WEB (corrida 6, W2b; C6-H11, `[GA-SIT-WEB5]`): `/consultorios` salió de la lista el mismo día que nació su
 * página (`app/(marketing)/consultorios/page.tsx`); va en el menú y en el pie desde el día 1 (Q-4). La lista queda
 * vacía hasta la próxima ruta registrada sin página.
 */
export const NAV_PENDING_PATHS: readonly MarketingPath[] = [];

export const isNavLive = (path: MarketingPath): boolean => !NAV_PENDING_PATHS.includes(path);

/** Item de menú o de pie a partir del registro (tira si el path no está registrado: rompe el build, no publica vacío). */
export function navItem(path: MarketingPath, text: "label" | "title" = "label"): ShellNavItem {
  const r = marketingRoute(path);
  return { href: r.path, label: r[text] };
}

/**
 * DIR-3a (C-DIR2/C-DIR5), traído del header viejo de la landing por INT-5 (corrida 5): «Buscá un profesional» →
 * `/profesionales`, SOLO con `DIRECTORY_MODE=public`. En `preview` las rutas viven pero sin link (DIR-D22); en `off`
 * dan 404. No está en el registro de rutas (`lib/marketing/routes.ts`): es del directorio y depende del modo, no de
 * GA. Va al final del menú (antes de «Ingresar») y en la columna «Producto» del pie, como en el header y el pie viejos.
 */
export function directoryNavItems(): ShellNavItem[] {
  return directoryMode() === "public" ? [{ href: "/profesionales", label: "Buscá un profesional" }] : [];
}

/** Los items del encabezado y del menú del celular, en orden y sin los pendientes. */
export function headerNavItems(): ShellNavItem[] {
  return [...HEADER_NAV_PATHS.filter(isNavLive).map((p) => navItem(p)), ...directoryNavItems()];
}

/**
 * CTA del alta (lo usan el encabezado, el menú y las páginas de WEB-2). Es copy fijo en un layout estático.
 *
 * GA · 4b-ZF (M5 del revisor, [GA-4B-ZF-5]): decía «Probá 14 días gratis» por la decisión 3 de GA (§38.2, prueba de 14
 * días en todos los planes), pero eso llega con BIL: hasta entonces los días salen del catálogo y no son 14 en todos
 * los planes (hay planes sin prueba), y un número fijo acá promete algo que el alta no da. Sin número ni «gratis» (la
 * versión corta tampoco): el mismo «Creá tu cuenta» que el header viejo usaba sin prueba (`[VX-Z]` de landing). Cuando
 * BIL deje la prueba igual en todos, vuelve el número, leído del catálogo.
 */
export const SIGNUP_CTA = { href: "/signup", label: "Creá tu cuenta", shortLabel: "Crear cuenta" } as const;

/**
 * [GA-5-ZF M3] ¿Ese link sale del sitio de la marca hacia el alta o la app? Entonces va como `<a>` plano y no como
 * `next/link`: §5.8 barrera 4 de GA4 (la navegación dura descarga el script de medición; una blanda lo dejaría vivo
 * dentro de `/signup` → `/onboarding`). Lo usan los botones de las páginas públicas que reciben el `href` por prop.
 */
export function isHardNavHref(href: string): boolean {
  const path = href.split(/[?#]/)[0];
  return path === SIGNUP_CTA.href || path === "/login";
}

/**
 * Sello C en negativo (baldosa blanca, C sky, punto lima 500): el del encabezado en el diseño, legible sobre Sky, sobre
 * Navy y sobre la píldora. `KineLogo` (`components/ui/kine-logo.tsx`) solo tiene la baldosa con degradé; la geometría de
 * acá es la suya, sin tocar (baldosa de radio 14/48, glifo al 80 %, viewBox corrido 0,6). Handoff: si `KineLogo` suma la
 * variante negativa, esto pasa a usarla.
 */
function HeaderLogo() {
  const [lead, ...rest] = BRAND_NAME.split(" ");
  const tail = rest.join(" ");
  return (
    <Link href="/" className={s.logo} aria-label={`${BRAND_NAME}, inicio`}>
      <span className={s.logoTile} aria-hidden="true">
        <svg viewBox="0.6 0 48 48" fill="none" focusable="false">
          <path className={s.logoC} d="M30.88 14.17 A12 12 0 1 0 30.88 33.83" />
          <circle className={s.logoDot} cx="36" cy="24" r="4.4" />
        </svg>
      </span>
      {/* El `aria-label` del link ya dice la marca: el wordmark es decorativo para el lector (y a < 375 px se esconde). */}
      <span className={s.logoWord} aria-hidden="true">
        <b>{lead}</b>
        {tail ? (
          <>
            {" "}
            <em>{tail}</em>
          </>
        ) : null}
      </span>
    </Link>
  );
}

export function SiteHeader() {
  return (
    <HeaderBar logo={<HeaderLogo />} items={headerNavItems()} login={navItem("/login")} signup={SIGNUP_CTA} />
  );
}

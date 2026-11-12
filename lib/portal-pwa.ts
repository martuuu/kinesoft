import { BRAND_NAME, BRAND_SHORT_NAME } from "./brand";
import { DEFAULT_PALETTE, isAppPalette, type AppPalette } from "./brand-palettes";
import { tenantInitials } from "./person-initials";
import { clinicHome, clinicPwaIcon, clinicPwaScope, hubHome, hubPwaScope } from "./portal-paths";

/**
 * PP-PWA (plan §33 §5.1 «PWA por consultorio», D-PP-16, §1b R2): manifests del portal del paciente.
 *
 * - **Consultorio** (`/portal/c/<slug>/manifest.webmanifest`): nombre, colores de la paleta e íconos del consultorio
 *   (logo o iniciales, `app/(portal)/portal/c/[slug]/icons/[name]/route.tsx`). **Hub** (`/portal/manifest.webmanifest`):
 *   la marca de la plataforma. Cuál ofrece cada layout lo decide `portalInstallTarget` (D-PP-16: una sola instalación).
 * - `id` = `clinicPwaScope(slug)` / `hubPwaScope()` (con barra final, literal del plan): distinto por consultorio y
 *   distinto del `"/"` del staff (`app/manifest.ts`), así el SO las trata como apps separadas.
 * - **`scope` SIN barra final** (`/portal/c/<slug>`, `/portal`), a propósito y distinto del literal del plan: Next
 *   redirige `/portal/c/<slug>/` → `/portal/c/<slug>` (308, sin `trailingSlash`), así que el inicio real del consultorio
 *   es la ruta sin barra, y `"/portal/c/x"` NO empieza con `"/portal/c/x/"`. Con scope con barra: (a) el `start_url`
 *   queda fuera del scope y el navegador DESCARTA el scope (spec: cae al directorio del start_url, `/portal/c/`, que
 *   abarca a todos los consultorios; en el hub caería a `/`, el del staff); (b) el inicio se abriría con la barra de
 *   «fuera de la app». El costo: el scope de `ab` también abarca `/portal/c/abc…` (prefijo de texto). Es inocuo: un
 *   link a otro consultorio se abriría dentro de esta ventana, y con 2+ consultorios se instala el hub (D-PP-16).
 * - Colores como hex: un manifest no acepta variables CSS ni degradés. `theme_color` = `--sky-700` de la paleta y
 *   `background_color` = el tono medio de su `--bg-app` (`app/globals.css`), mismo criterio que `app/manifest.ts`.
 * - Sin PHI: nombre y paleta del consultorio son públicos (sede y turnero). Nada del paciente.
 *
 * Puro y sin I/O (lo importan las rutas y los tests).
 */

/** `theme_color` / `background_color` por paleta. Fuente: `app/globals.css` (`[data-palette]`, --sky-700 y --bg-app). */
export const PORTAL_PWA_COLORS: Record<AppPalette, { theme: string; background: string }> = {
  sky: { theme: "#1F4FBE", background: "#E5EEF8" },
  mint: { theme: "#166E48", background: "#DDF1E6" },
  coral: { theme: "#7C3618", background: "#FAE2CE" },
  violet: { theme: "#2E1A7C", background: "#DCD3F4" },
  tmp: { theme: "#1F5A80", background: "#DFEFF1" },
};

export function portalPwaColors(palette: string | null | undefined): { theme: string; background: string } {
  return PORTAL_PWA_COLORS[isAppPalette(palette) ? palette : DEFAULT_PALETTE];
}

/** Nombres que sirve la ruta de íconos del consultorio (mismo trío que `app/icons/[name]` del staff). */
export const PORTAL_PWA_ICONS = {
  "icon-192.png": { size: 192, maskable: false },
  "icon-512.png": { size: 512, maskable: false },
  "maskable-512.png": { size: 512, maskable: true },
} as const;
export type PortalPwaIconName = keyof typeof PORTAL_PWA_ICONS;

export function isPortalPwaIconName(name: string): name is PortalPwaIconName {
  return Object.prototype.hasOwnProperty.call(PORTAL_PWA_ICONS, name);
}

/**
 * Sube cuando cambia el DIBUJO de los íconos (no los datos): rompe el cache de un año del navegador, el CDN y el SO.
 * Mismo papel que el `?v=2` de `app/manifest.ts`.
 */
const ICON_DESIGN = "1";

/** Lo que define el dibujo de los íconos de un consultorio. */
export type ClinicPwaBrand = {
  slug: string;
  name: string;
  palette: AppPalette;
  /** ms de `logoUpdatedAt` si el consultorio tiene logo; null = iniciales. */
  logoVersion: string | null;
};

/**
 * Marca PWA de una fila de `Tenant` (sin decidir si está activo: eso es del caller, con `publicSurfacesOpenFor`). Una
 * sola regla de `logoVersion` para la ruta de íconos (`loadClinicPwaBrand`) y para el ícono del push al paciente
 * (`lib/patient-push-events-internal.ts`, H-PWA-4): si divergieran, el aviso pediría una versión que la ruta redirige.
 */
export function clinicPwaBrandOf(t: {
  slug: string;
  name: string;
  palette: string | null;
  logoStorageKey: string | null;
  logoUpdatedAt: Date | null;
}): ClinicPwaBrand {
  return {
    slug: t.slug,
    name: t.name,
    palette: isAppPalette(t.palette) ? t.palette : DEFAULT_PALETTE,
    logoVersion: t.logoStorageKey && t.logoUpdatedAt ? String(t.logoUpdatedAt.getTime()) : null,
  };
}

/** FNV-1a 32 en base 36: corto, estable y suficiente para una clave de cache (no es seguridad). */
function fnv36(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * `?v=` de los íconos: cambia si cambia el logo, la paleta o las iniciales (el nombre), o el dibujo. La ruta solo
 * dibuja con el `v` vigente (el resto → 308), así cada versión es UNA clave de CDN cacheable por un año.
 */
export function clinicPwaIconVersion(b: Pick<ClinicPwaBrand, "name" | "palette" | "logoVersion">): string {
  return fnv36(`${ICON_DESIGN}|${b.palette}|${b.logoVersion ?? "-"}|${tenantInitials(b.name)}`);
}

/** Path de un ícono del consultorio, dentro de su scope (sale de `clinicPwaIcon` de portal-paths, H-PWA-5). */
export function clinicPwaIconPath(slug: string, name: PortalPwaIconName): string {
  return clinicPwaIcon(slug, name);
}

export function clinicPwaIconUrl(slug: string, name: PortalPwaIconName, version: string): string {
  return `${clinicPwaIconPath(slug, name)}?v=${encodeURIComponent(version)}`;
}

type ManifestIcon = { src: string; sizes: string; type: "image/png"; purpose: "any" | "maskable" };

export type PortalWebManifest = {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: "es-AR";
  dir: "ltr";
  start_url: string;
  scope: string;
  display: "standalone";
  orientation: "any";
  background_color: string;
  theme_color: string;
  categories: string[];
  icons: ManifestIcon[];
};

function iconsFrom(src: (name: PortalPwaIconName) => string): ManifestIcon[] {
  return (Object.keys(PORTAL_PWA_ICONS) as PortalPwaIconName[]).map((name) => {
    const { size, maskable } = PORTAL_PWA_ICONS[name];
    return { src: src(name), sizes: `${size}x${size}`, type: "image/png", purpose: maskable ? "maskable" : "any" };
  });
}

/**
 * `short_name` ≤ 12 (lo que el SO muestra debajo del ícono y corta). Nombre corto del consultorio: entero si entra; si
 * no, la primera palabra si entra; si no, cortado con «…» (11 + 1).
 */
export function pwaShortName(name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  if ([...n].length <= 12) return n;
  const first = n.split(" ")[0] ?? n;
  if ([...first].length <= 12) return first;
  return `${[...n].slice(0, 11).join("")}…`;
}

export function buildClinicPortalManifest(b: ClinicPwaBrand): PortalWebManifest {
  const colors = portalPwaColors(b.palette);
  const v = clinicPwaIconVersion(b);
  const name = b.name.trim() || BRAND_NAME;
  return {
    id: clinicPwaScope(b.slug),
    name,
    short_name: pwaShortName(name),
    description: `Tus turnos y tu tratamiento en ${name}.`,
    lang: "es-AR",
    dir: "ltr",
    start_url: clinicHome(b.slug),
    scope: clinicHome(b.slug),
    display: "standalone",
    orientation: "any",
    background_color: colors.background,
    theme_color: colors.theme,
    categories: ["medical", "health"],
    icons: iconsFrom((n) => clinicPwaIconUrl(b.slug, n, v)),
  };
}

/** Íconos de la plataforma: los mismos PNG del staff (`app/icons/[name]/route.tsx`, versión `?v=2`). */
const PLATFORM_ICON_VERSION = "2";

export function buildHubPortalManifest(): PortalWebManifest {
  const colors = portalPwaColors(DEFAULT_PALETTE);
  return {
    id: hubPwaScope(),
    name: `Mis turnos · ${BRAND_NAME}`,
    short_name: pwaShortName(BRAND_SHORT_NAME),
    description: "Tus turnos, pagos y tratamientos en todos tus consultorios.",
    lang: "es-AR",
    dir: "ltr",
    start_url: hubHome(),
    scope: hubHome(),
    display: "standalone",
    orientation: "any",
    background_color: colors.background,
    theme_color: colors.theme,
    categories: ["medical", "health"],
    icons: iconsFrom((n) => `/icons/${n}?v=${PLATFORM_ICON_VERSION}`),
  };
}

export const WEB_MANIFEST_CONTENT_TYPE = "application/manifest+json; charset=utf-8";

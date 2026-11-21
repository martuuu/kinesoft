/**
 * GA SET-3 (3-T, D-SET-14, C-SET10.4): destino de «Seguridad de la cuenta» en los dos menús de cuenta del equipo (barra
 * superior, `topbar-account-menu-panel.tsx`, y barra lateral del Inicio, `components/global/profile-menu.tsx`). Desde
 * SET-3 la pantalla vive como pestaña de Mi cuenta en Configuración; `/cuenta/seguridad` sigue para quien no tiene
 * consultorio (superadmin), para el «Activarla» del step-up y para la sesión de soporte (D-SET-27, la pestaña no existe
 * para ella: el cliente de Configuración la manda ahí).
 *
 * Módulo propio y sin imports a propósito (mismo molde que `my-profile-href.ts`): los menús viajan en el first load de
 * todas las rutas del equipo y `lib/path-hints.ts` sumaría a /agenda. `tests/unit/render/ga-set-3u1.test.tsx` fija que
 * sea `configTabHref("seguridad")`.
 */
export const SECURITY_TAB_HREF = "/configuracion?tab=seguridad";

/**
 * D-SET-27: «Seguridad de la cuenta» de los menús lleva a `?tab=seguridad`, pero la sesión de soporte no tiene esa
 * pestaña (no es su cuenta del consultorio, y el chrome no sabe si es soporte, QF-PRF-D2). En vez de caer en su inicial
 * sin explicación, el cliente de Configuración la manda a `/cuenta/seguridad`, donde sí cambia sus credenciales.
 * `null` = quedarse. Puro (lo llama el `useLayoutEffect` de montaje de `configuracion-client.tsx`).
 */
export function securityFallbackHref(href: string, visible: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  return url.searchParams.get("tab") === "seguridad" && !visible.includes("seguridad") ? "/cuenta/seguridad" : null;
}

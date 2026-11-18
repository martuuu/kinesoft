/**
 * CF6d QF-PRF (C-QF-PRF): «Mi perfil» del menú de cuenta (`topbar-account-menu-panel.tsx`) y del «Más» de la PWA
 * (`mobile-nav-drawer.tsx`). Módulo propio y sin imports a propósito: los dos son chunks diferidos, y si el valor
 * viviera en `topbar-account-menu.tsx` (first load de todas las rutas del equipo) sumaría a /agenda, que está en
 * 179,9 de 180 kB. `tests/unit/render/cf6d-prf.test.tsx` fija que sea `configTabHref("mi-perfil")`.
 */
export const MY_PROFILE_HREF = "/configuracion?tab=mi-perfil";

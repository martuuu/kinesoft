/**
 * Destinos que comparten el shell de `(app)` y el menú de perfil del dashboard.
 *
 * PF1.0-a: `SUPPORT_HELP_HREF` vivía solo en `components/global/profile-menu.tsx` y el menú de cuenta del topbar
 * (`topbar-account-menu.tsx`) lo importaba de ahí: eso metía en el shell el módulo entero del menú de perfil, que trae
 * `lib/preferences-constants.ts` (zod + textos de KPIs) y el panel de Apariencia. Este módulo no importa nada.
 * `tests/unit/shell-zod-free.test.ts` afirma que los dos valores son el mismo mientras `profile-menu` tenga su copia.
 */
export const SUPPORT_HELP_HREF = "/configuracion?tab=soporte";

/**
 * CF4-NAV (§31.4, «no puedo crear un servicio»): «Mi agenda» en el menú de perfil y en el de cuenta del topbar, para
 * quien atiende (tiene ficha propia en el consultorio activo). Es su configuración completa (servicios y precios,
 * horarios, turnero, avisos); antes solo se llegaba por «Ayuda y soporte» y de ahí cambiando de pestaña.
 */
export const MY_AGENDA_HREF = "/configuracion?tab=mi-agenda";

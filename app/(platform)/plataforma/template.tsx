/**
 * Entrada de página de Plataforma (GA TRX-A). Mismo mecanismo que `app/(app)/template.tsx`: `.k-route` de
 * `app/globals.css` funde los hijos directos (el esqueleto de `loading.tsx` con 80 ms de espera y 260 ms; la página
 * real, 160 ms), solo opacidad y nada con `prefers-reduced-motion`. Server component, cero JS.
 *
 * Va en `plataforma/` y no en `(platform)/`: la key del template es el segmento hijo, así cambia entre Consultorios,
 * Usuarios, Precios… El shell (`PlatformShell`, con su nav y la banda de 2FA) vive en `(platform)/layout.tsx` y no se
 * remonta. Sin `height: 100%` (a diferencia del workspace): `.k-plat-main` no estira a sus hijos.
 *
 * Límite conocido: los layouts de `consultorios/[id]` y `catalogo` envuelven su `{children}` en un `<div>`; entrar a
 * la sección se funde, pero pasar entre sus pestañas no (sus páginas no son hijas directas de `.k-route`).
 */
export default function PlatformTemplate({ children }: { children: React.ReactNode }) {
  return <div className="k-route">{children}</div>;
}

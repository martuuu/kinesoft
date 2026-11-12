/**
 * 404 del portal del paciente (integrador de W4, fila «UI-TRT #1» de `pp-handoffs.md`).
 *
 * El bug que lo motivó: en el build de producción un `notFound()` dentro de `/portal/**` (un turno o una clave de
 * ejercicio que no son de la cuenta, un slug que no existe) respondía con `app/global-error.tsx` («Algo salió mal ·
 * Reintentar») en vez de un 404: sin `not-found.tsx` en el portal, Next subía hasta el 404 RAÍZ (`app/not-found.tsx`,
 * que lee la sesión del EQUIPO y pinta el `AuthShell` del staff) y ese render bajo el árbol del portal terminaba en el
 * boundary global. No se filtraba nada (la pantalla era genérica), pero un 404 legítimo se veía como error.
 *
 * Este archivo atrapa los `notFound()` de los hijos del layout raíz del portal: el del layout del consultorio (slug
 * desconocido, sin ficha, consultorio suspendido: el MISMO 404 para todo, no se revela si el consultorio existe) y los
 * del hub. Va con la marca de la plataforma (`PortalAuthFrame`), sin datos de nadie y sin JS. Los `notFound()` de una
 * page DENTRO de un consultorio los atrapa `c/[slug]/not-found.tsx`, que queda dentro de la marca del consultorio.
 */
import Link from "next/link";
import { PortalAuthFrame } from "@/components/portal/auth/auth-frame";
import { IconLock } from "@/components/portal/auth/auth-icons";
import s from "@/components/portal/auth/auth.module.css";
import { hubHome } from "@/lib/portal-paths";
import { PORTAL_NOT_FOUND_COPY } from "@/components/portal/portal-not-found-copy";

export const metadata = { title: "Página no encontrada", robots: { index: false, follow: false } };

// Copy en `components/portal/portal-not-found-copy.ts` (lo comparten los dos 404 y el test; Next no deja exportar otra
// cosa que lo suyo de un archivo especial de ruta).

export default function PortalNotFound() {
  return (
    <PortalAuthFrame>
      <div className={s.stack} data-portal-not-found="hub">
        <div className={s.empty}>
          <div className={s.emptyIco}>
            <IconLock />
          </div>
          <h1 className={s.waitTitle} style={{ fontSize: 24 }}>
            {PORTAL_NOT_FOUND_COPY.title}
          </h1>
          <p>{PORTAL_NOT_FOUND_COPY.text}</p>
        </div>
        <Link href={hubHome()} className={`${s.btn} ${s.primary}`}>
          {PORTAL_NOT_FOUND_COPY.hubCta}
        </Link>
      </div>
    </PortalAuthFrame>
  );
}

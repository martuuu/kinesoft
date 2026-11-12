/**
 * 404 DENTRO de un consultorio (integrador de W4, fila «UI-TRT #1»): un `notFound()` de una page de `/portal/c/<slug>/**`
 * (turno, ejercicio, documento o comprobante que no son de esta ficha) queda dentro del marco del consultorio (su marca,
 * su barra: el layout cargó bien) en vez de subir al 404 raíz del staff, que en el build de producción terminaba en
 * `app/global-error.tsx` con 200. Mismo texto para todo (no se dice si el recurso existe y es de otro).
 *
 * El `notFound()` del LAYOUT del consultorio (slug desconocido o sin ficha) no llega acá: lo atrapa
 * `app/(portal)/portal/not-found.tsx`, con la marca de la plataforma. Sin JS: un `not-found.tsx` no recibe `params`, así
 * que el slug del CTA sale de `x-pathname` (middleware).
 */
import Link from "next/link";
import { headers } from "next/headers";
import { clinicHome, clinicPathParts, hubHome } from "@/lib/portal-paths";
import { PORTAL_NOT_FOUND_COPY } from "@/components/portal/portal-not-found-copy";
import c from "@/components/portal/clinic/clinic.module.css";

export const metadata = { title: "Página no encontrada", robots: { index: false, follow: false } };

export default function ClinicNotFound() {
  const slug = clinicPathParts(headers().get("x-pathname"))?.slug ?? null;
  const home = slug ? clinicHome(slug) : hubHome();
  return (
    <div className={c.page} data-portal-not-found="clinic">
      <div className={c.card}>
        <div className={c.empty}>
          <h1 className={c.title}>{PORTAL_NOT_FOUND_COPY.title}</h1>
          <p>{PORTAL_NOT_FOUND_COPY.text}</p>
          <Link href={home} className={c.btn} data-variant="primary">
            {slug ? PORTAL_NOT_FOUND_COPY.clinicCta : PORTAL_NOT_FOUND_COPY.hubCta}
          </Link>
        </div>
      </div>
    </div>
  );
}

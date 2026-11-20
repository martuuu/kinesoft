/**
 * GA SIT-R0 · los dos botones de turno del sitio: «Sacar turno» (turnero `/c/<slug>/booking`) e «Ingresar» (portal del
 * paciente en el contexto del consultorio). Con el turnero cerrado no se pinta ninguno (`online.bookingOpen`, calculado
 * antes del recorte del DTO): un botón a un turnero cerrado es una promesa falsa. El estilo lo pone quien los usa
 * (`className`, normalmente `buttonClassName(...)` de la primitiva): las piezas no imponen un look.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import type { ClinicSite, ClinicSitePractitioner } from "@/lib/clinic-site-types";
import { SEDE_COPY, SITE_COPY, firstNameOf, siteLoginHref } from "../sede-copy";

type CtaProps = { site: Pick<ClinicSite, "bookingUrl" | "online" | "slug">; className?: string; children?: ReactNode };

export function BookCta({ site, className, children }: CtaProps) {
  if (!site.online.bookingOpen) return null;
  return (
    <Link href={site.bookingUrl} prefetch={false} className={className}>
      {children ?? SEDE_COPY.book}
    </Link>
  );
}

export function LoginCta({ site, className, children }: CtaProps) {
  if (!site.online.bookingOpen) return null;
  return (
    <Link href={siteLoginHref(site.slug)} prefetch={false} className={className}>
      {children ?? SITE_COPY.login}
    </Link>
  );
}

/** «Sacar turno con Julieta» (`?pro=`); el aria-label lleva el nombre completo. */
export function BookWithCta({ practitioner, className, children }: { practitioner: Pick<ClinicSitePractitioner, "name" | "bookingUrl">; className?: string; children?: ReactNode }) {
  return (
    <Link href={practitioner.bookingUrl} prefetch={false} className={className} aria-label={`${SEDE_COPY.book} con ${practitioner.name}`}>
      {SITE_COPY.bookWith(firstNameOf(practitioner.name))}
      {children}
    </Link>
  );
}

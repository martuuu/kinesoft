"use client";

/**
 * [PP-UI-CLI] Header del consultorio. El layout no se vuelve a renderizar al navegar entre pantallas (App Router) y no
 * sabe qué page pinta: el «‹ Turnos» de las pantallas empujadas (detalle, «Cambiar día y horario», un documento, un
 * comprobante) sale del pathname con `clinicBackTarget` (puro, testeado). En la raíz de cada pestaña va la marca del
 * consultorio, que abre el cambio de consultorio (PP0-b). A la derecha, el avatar lleva al Perfil del consultorio.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { PortalHeader } from "@/components/portal/ui/header";
import { clinicProfile } from "@/lib/portal-paths";
import { clinicBackTarget } from "./clinic-format";
import s from "./clinic.module.css";

export function ClinicHeader({
  slug,
  brand,
  initials,
  treatmentLabel,
}: {
  slug: string;
  /** La marca con el cambio de consultorio (`ClinicSwitcher variant="header"`), armada en el server. */
  brand: ReactNode;
  initials: string;
  treatmentLabel: string;
}) {
  const pathname = usePathname();
  const back = clinicBackTarget(slug, pathname, treatmentLabel);
  const avatar = (
    <Link href={clinicProfile(slug)} className={s.avatar} aria-label="Mis datos">
      <span aria-hidden="true">{initials}</span>
    </Link>
  );
  return back ? <PortalHeader back={back} actions={avatar} /> : <PortalHeader brand={brand} actions={avatar} />;
}

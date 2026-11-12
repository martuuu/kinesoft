/**
 * [PP-UI-RSC] Marco de la gestión del invitado: `.k-app` (fuente y color base; el grupo del turnero no tiene layout que
 * lo ponga), la paleta del consultorio (`data-palette`), el header compacto del portal con SU marca (logo o iniciales +
 * nombre, nunca el logo de la plataforma) o «‹ Tu turno» en una pantalla empujada, y el crédito de la plataforma en
 * texto chico al pie (como el resto del turnero, decisión 4 de Martin; el prototipo `#gestionar` lo lleva).
 *
 * Server component, superficie pública: solo primitivas del portal y del turnero (`public-surface-imports`).
 */
import type { ReactNode } from "react";
import { PortalHeader, PortalHeaderBrand } from "@/components/portal/ui/header";
import { ClinicLogo } from "@/components/portal/clinic/clinic-brand";
import { PlatformCredit } from "@/components/booking/platform-credit";
import s from "./manage.module.css";

export type GuestFrameClinic = { name: string; palette: string | null; logoUrl: string | null };

export function GuestFrame({
  clinic,
  back,
  children,
}: {
  /** null = no se sabe de qué consultorio es (link inválido sin cookie): sin marca ni paleta. */
  clinic: GuestFrameClinic | null;
  back?: { href: string; label: string };
  children: ReactNode;
}) {
  const brand = clinic ? (
    <PortalHeaderBrand name={clinic.name} logo={<ClinicLogo name={clinic.name} logoUrl={clinic.logoUrl} palette={clinic.palette} />} />
  ) : null;
  return (
    <div className="k-app">
      <div className={s.frame} data-palette={clinic?.palette || undefined} data-guest-manage="">
        {back || brand ? <PortalHeader back={back} brand={back ? undefined : brand ?? undefined} brandOnDesktop /> : null}
        <main id="main" className={s.main}>
          {children}
        </main>
        <footer className={s.foot}>
          <PlatformCredit />
        </footer>
      </div>
    </div>
  );
}

"use client";

/**
 * [PP-UI-CLI] PP0-b: tocar el nombre del consultorio arriba abre el cambio de consultorio.
 *  - Con 2 o más consultorios vinculados: hoja «Tus consultorios» (prototipo `sh-switch`) con cada uno, su marca y su
 *    próximo turno; el actual marcado y sin link (navegar a sí mismo dejaría la hoja abierta). Al pie, «Ver todos mis
 *    turnos» al hub.
 *  - Con uno solo: link directo al hub (no hay a qué cambiar; el hub es donde se ven los consultorios y el perfil).
 * Dos caras: `header` (marca con chevron, mobile) y `rail` («Cambiar de consultorio» al pie del riel, escritorio).
 *
 * Los subtítulos llegan ya armados del server (`subtitle`): calcular «Hoy, 18:00» acá con el reloj del cliente podía no
 * coincidir con el HTML del server cerca de la medianoche (error de hidratación).
 */
import Link from "next/link";
import { PortalSheetButton } from "@/components/portal/ui/sheet-button";
import { ChevronDown } from "@/components/portal/ui/icons";
import { clinicHome, hubHome } from "@/lib/portal-paths";
import { ClinicLogo } from "./clinic-brand";
import { IconCheck, IconSwap } from "./icons";
import s from "./clinic.module.css";

export type ClinicSwitchEntry = {
  slug: string;
  name: string;
  palette: string;
  logoUrl: string | null;
  /** «Próximo turno: jueves 12 de noviembre, 10:30» / «Sin turnos próximos». */
  subtitle: string;
};

export const CLINIC_SWITCH_COPY = {
  title: "Tus consultorios",
  change: "Cambiar de consultorio",
  allBookings: "Ver todos mis turnos",
  here: "Estás acá",
} as const;

function SwitchList({ current, clinics }: { current: string; clinics: readonly ClinicSwitchEntry[] }) {
  return (
    <ul className={s.switchList}>
      {clinics.map((c) => {
        const here = c.slug === current;
        const inner = (
          <>
            <ClinicLogo name={c.name} logoUrl={c.logoUrl} palette={c.palette} size={40} />
            <span>
              <span className={s.switchRowTitle}>{c.name}</span>
              <span className={s.switchRowSub}>{here ? `${CLINIC_SWITCH_COPY.here} · ${c.subtitle}` : c.subtitle}</span>
            </span>
            {here ? <IconCheck /> : null}
          </>
        );
        return (
          <li key={c.slug}>
            {here ? (
              <div className={s.switchRow} aria-current="page">
                {inner}
              </div>
            ) : (
              <Link className={s.switchRow} href={clinicHome(c.slug)}>
                {inner}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ClinicSwitcher({
  current,
  clinics,
  variant,
}: {
  current: { slug: string; name: string; logoUrl: string | null };
  clinics: readonly ClinicSwitchEntry[];
  variant: "header" | "rail";
}) {
  const many = clinics.length > 1;
  const label =
    variant === "header" ? (
      <>
        <ClinicLogo name={current.name} logoUrl={current.logoUrl} />
        <span className={s.switchName}>{current.name}</span>
        <ChevronDown className={s.switchChev} />
      </>
    ) : (
      <>
        <IconSwap />
        {CLINIC_SWITCH_COPY.change}
      </>
    );
  const cls = variant === "header" ? s.switchBtn : s.railSwitch;
  if (!many) {
    return (
      <Link href={hubHome()} className={cls} aria-label={variant === "header" ? `${current.name} · ${CLINIC_SWITCH_COPY.change}` : undefined}>
        {label}
      </Link>
    );
  }
  return (
    <PortalSheetButton
      label={label}
      buttonClassName={cls}
      buttonAriaLabel={variant === "header" ? `${current.name} · ${CLINIC_SWITCH_COPY.change}` : undefined}
      title={CLINIC_SWITCH_COPY.title}
      footer={
        <Link href={hubHome()} className={`${s.btn} ${s.block}`} data-variant="outline">
          {CLINIC_SWITCH_COPY.allBookings}
        </Link>
      }
    >
      <SwitchList current={current.slug} clinics={clinics} />
    </PortalSheetButton>
  );
}

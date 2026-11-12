/**
 * [PP-UI-CLI] Marca del consultorio dentro del portal (header, riel y hoja «Tus consultorios»): SOLO su logo y su nombre
 * (§5.1, sin el crédito de la plataforma). El logo es `ClinicMark` de UI-TRN-BR: iniciales debajo hasta que el `<img>`
 * carga, y sin ícono roto si `/<slug>/logo` da 404 (H-ID-1).
 *
 * `palette` pinta las iniciales con el color de ESE consultorio aunque se muestre dentro de otro (la hoja lista todos).
 */
import { ClinicMark } from "@/components/booking/clinic-mark";
import s from "./clinic.module.css";

export function ClinicLogo({
  name,
  logoUrl,
  size = 34,
  palette,
}: {
  name: string;
  logoUrl: string | null;
  size?: 34 | 40;
  palette?: string | null;
}) {
  return (
    <span data-palette={palette || undefined} style={{ display: "inline-flex", alignItems: "center", position: "relative" }}>
      <ClinicMark name={name} logoUrl={logoUrl} size={size} monoClassName={size === 40 ? `${s.mono} ${s.monoLg}` : s.mono} />
    </span>
  );
}

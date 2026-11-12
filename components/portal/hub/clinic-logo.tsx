/**
 * [PP-UI-HUB] Logo de un consultorio en el hub: las iniciales sobre la paleta DEL CONSULTORIO y el logo encima.
 *
 * Server component y sin JS (a diferencia de `ClinicMark` del turnero, que es cliente porque solo conoce el slug y tiene
 * que esconder un `<img>` roto): acá `logoUrl` sale del DTO de `loadPortalHubContext`, que solo lo arma para un
 * consultorio activo con logo (D-PP-15, y la ruta `/<slug>/logo` ya sirve a todo consultorio activo, H-ID-1). Igual las
 * iniciales quedan DEBAJO del `<img>` (fondo): si la imagen falla, se ven ellas y no un ícono roto.
 *
 * `data-palette` en el propio elemento: el hub tiene la marca de la plataforma, pero cada consultorio se reconoce por
 * su color (el `--sky-*` de su paleta pinta las iniciales).
 */
import { clinicBrand } from "@/lib/portal-branding";
import s from "./hub.module.css";

export function HubClinicLogo({
  name,
  logoUrl,
  palette,
  size,
}: {
  name: string;
  logoUrl: string | null;
  palette: string;
  size: number;
}) {
  const brand = clinicBrand({ name, palette, logoUrl });
  return (
    <span
      className={s.logo}
      data-palette={brand.palette}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
    >
      {brand.initials}
      {brand.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- ruta propia con 308 a la versión vigente; next/image no suma
        <img src={brand.logoUrl} alt="" width={size} height={size} loading="lazy" decoding="async" />
      ) : null}
    </span>
  );
}

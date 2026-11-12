import { Icon, VX, type IconProps } from "./icons";

/**
 * BC1 C-REP6: «Reportes» del nav. Hoja con barras, mismo trazo VX que Caja/Cobros. Propio y no `IconChart`: ese es el de
 * Seguimiento desde PF1.0-a, y el guard S3 (pf1-shell) exige un ícono distinto por sección.
 * En su propio módulo por lo mismo que `icon-wallet.tsx` ([CF2-ZF4]): solo lo usa el shell del equipo.
 */
export const IconReport = (p: IconProps) => (
  <Icon {...VX} {...p}>
    <path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z" />
    <path d="M14 3v5h5" />
    <path d="M9 17v-3M12 17v-5M15 17v-2" />
  </Icon>
);

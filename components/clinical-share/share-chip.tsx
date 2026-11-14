/**
 * BC2 W3 · U-VIS · chip compacto «Solo yo» / «Compartida con 2». Sin hooks ni dependencias (solo `./logic`, que es
 * puro): puede ir estático en una lista o en el encabezado de una ficha sin sumar al bundle inicial. Los nombres van
 * en `title` y en texto solo para lectores de pantalla (nunca contenido clínico: solo nombres de profesionales).
 *
 * Mostralo solo a quien comparte (autor o custodio): para el resto `listPatientClinicalGrants` no trae permisos y el
 * chip diría «Solo yo» de un registro ajeno.
 */
import { joinNames, shareChipLabel } from "./logic";
import type { ClinicalShareChipProps } from "./types";

export function ClinicalShareChip({ grantees, subject = "NOTE", size = "sm" }: ClinicalShareChipProps) {
  const label = shareChipLabel(grantees.length, subject);
  const shared = grantees.length > 0;
  const full = shared ? `${label.replace(/ \d+$/, "")} ${joinNames(grantees.map((g) => g.name))}` : label;
  return (
    <span
      className={shared ? "k-tag k-tag-sky" : "k-tag k-tag-soft"}
      title={full}
      style={{
        border: shared ? undefined : "1px solid var(--navy-200)",
        fontSize: size === "sm" ? 11 : 12.5,
        whiteSpace: "nowrap",
      }}
    >
      {/* El número solo no dice nada a un lector de pantalla: lee los nombres. */}
      <span aria-hidden="true">{label}</span>
      <span className="k-sr-only">{full}</span>
    </span>
  );
}

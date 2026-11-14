/**
 * BC2 W3 · U-VIS · estado de con quién se comparte un registro. Sin hooks ni dependencias (solo `./logic`, que es
 * puro): puede ir estático en una lista o en el encabezado de una ficha sin sumar al bundle inicial.
 *
 * ZB-6 (BC2): el chip queda solo para «Solo yo». Compartido, dice con quién en texto («Compartida con Ana López y Beto
 * Ruiz»): «Compartida con 2» no lo decía y los nombres vivían en `title`, que en touch no existe. Solo nombres de
 * profesionales, nunca contenido clínico.
 *
 * Mostralo solo a quien comparte (autor o custodio): para el resto `listPatientClinicalGrants` no trae permisos y el
 * chip diría «Solo yo» de un registro ajeno.
 */
import { joinNames, shareChipLabel, sharedWithNamesLabel } from "./logic";
import type { ClinicalShareChipProps } from "./types";

export function ClinicalShareChip({ grantees, subject = "NOTE", size = "sm" }: ClinicalShareChipProps) {
  if (grantees.length === 0) {
    return (
      <span
        className="k-tag k-tag-soft"
        style={{ border: "1px solid var(--navy-200)", fontSize: size === "sm" ? 11 : 12.5, whiteSpace: "nowrap" }}
      >
        {shareChipLabel(0, subject)}
      </span>
    );
  }
  const names = grantees.map((g) => g.name);
  const label = sharedWithNamesLabel(names, subject);
  // Con «y N más» la lista completa queda en `title` (escritorio) y para lectores de pantalla.
  const full = `${label.replace(/ con .*$/, "")} con ${joinNames(names)}`;
  return (
    <span
      data-share-state="shared"
      title={full !== label ? full : undefined}
      style={{ fontSize: size === "sm" ? 12 : 12.5, color: "var(--navy-700)", minWidth: 0, overflowWrap: "anywhere" }}
    >
      {full !== label ? (
        <>
          <span aria-hidden="true">{label}</span>
          <span className="k-sr-only">{full}</span>
        </>
      ) : (
        label
      )}
    </span>
  );
}

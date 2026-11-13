/**
 * BC1 · quién importa pacientes (C-IMP2 + IMP-UP-1). PURO: lo usan las actions, las páginas, la ruta del reporte y el
 * botón de `/pacientes`, para que el corte sea UNO solo.
 *
 * Por qué `tenant.sensitive` **y** `account.export` (IMP-UP-1, aplicado por default en INT-W3, revertible): la decisión
 * 24 de Martin dice «importan solo Titular y co-titular», pero desde T3 (C-AS1) `tenant.sensitive` también llega por
 * «Configuración» al Administrador/a y al Profesional. Importar miles de fichas es el espejo de exportarlas, así que se
 * usa el mismo predicado que el export completo del consultorio (`account.export` = Titular o co-titular,
 * `canExportTenantData`). Revertir = volver a `caps.has("tenant.sensitive")` acá y dar vuelta `[IMP-UP1b]`.
 *
 * Las caps tienen que ser las del MIEMBRO (`memberCapabilitiesForActor`), y el soporte se corta antes con su copy.
 */
import type { Capability } from "@/lib/capabilities";

export const IMPORT_REQUIRED_CAPS = ["tenant.sensitive", "account.export"] as const satisfies readonly Capability[];

export function canImportPatients(caps: ReadonlySet<Capability>): boolean {
  return IMPORT_REQUIRED_CAPS.every((c) => caps.has(c));
}

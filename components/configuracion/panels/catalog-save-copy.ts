/**
 * CF5-G (§32, diseño UX §1d) · el copy de los toasts de los catálogos de Configuración (obras sociales, servicios,
 * diagnósticos, sedes y salas) y del guardado de General. Antes el Modal/Drawer se cerraba sin decir nada: el
 * usuario no sabía si había guardado o si había cancelado. Regla §1d: Drawer o Modal que se cierra → toast; borrar →
 * toast. Lo que se edita en línea (General) dice «Guardado ✓» en el botón, sin toast.
 *
 * Puro (sin React): lo prueban `[CF5-G2]` y lo importan los paneles.
 */

export const CATALOG_SAVE_COPY = {
  insurerCreated: "Obra social creada",
  insurerSaved: "Obra social guardada",
  insurerDeleted: "Obra social eliminada",
  /** `deleteInsurer` la desactiva en vez de borrarla cuando tiene pacientes (sus coberturas siguen apuntándole). */
  insurerDeactivated: "Obra social desactivada",
  insurerDeactivatedHint: "Tiene pacientes asociados: queda inactiva y deja de aparecer en el selector de cobertura.",
  serviceCreated: "Servicio creado",
  serviceSaved: "Servicio guardado",
  serviceDeleted: "Servicio eliminado",
  conditionCreated: "Diagnóstico creado",
  conditionSaved: "Diagnóstico guardado",
  conditionDeleted: "Diagnóstico eliminado",
} as const;

/** Toast de la baja de una obra social: el server decide borrar o desactivar según tenga pacientes. */
export function insurerDeleteToast(patientsCount: number): string | { title: string; description: string } {
  return patientsCount > 0
    ? { title: CATALOG_SAVE_COPY.insurerDeactivated, description: CATALOG_SAVE_COPY.insurerDeactivatedHint }
    : CATALOG_SAVE_COPY.insurerDeleted;
}

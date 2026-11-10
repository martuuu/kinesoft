/**
 * CF5-R (§32, UX §2 «CF5-R»; handoff 3 de CF5-B) · lógica pura de la ficha del profesional en Configuración ›
 * Profesionales. Vive aparte de `practitioner-panel.tsx` para testearla sin React.
 *
 * `subTabFromHash`: los links «Horarios de Profesionales» / «Excepciones de Profesionales» (`PATH_HINTS`, CF5-B) llevan
 * a `/configuracion?tab=profesionales#horarios|#excepciones`. Esta pestaña no tiene secciones con `id` (cada
 * sub-pestaña monta su editor solo cuando está elegida), así que el hash elige la SUB-PESTAÑA inicial. Antes el link
 * abría siempre «Horarios» y quien venía por una excepción tenía que encontrar la sub-pestaña.
 *
 * Solo las sub-pestañas que el lector tiene a la vista (`available`): «Reparto» sin `tenant.sensitive` o
 * «Especialidades» sin directorio no existen para él, y un hash viejo o inventado no puede abrir una vacía. Sin match →
 * `null` (queda la de siempre, «Horarios»).
 */
export function subTabFromHash<K extends string>(hash: string | null | undefined, available: readonly K[]): K | null {
  if (!hash) return null;
  let key = hash.replace(/^#/, "").trim();
  try {
    key = decodeURIComponent(key);
  } catch {
    // Un `%` suelto: se compara tal cual (no matchea ninguna clave).
  }
  key = key.toLowerCase();
  return (available as readonly string[]).includes(key) ? (key as K) : null;
}

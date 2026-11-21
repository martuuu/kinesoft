/**
 * CF5-R (§32, UX §2 «CF5-R»; handoff 3 de CF5-B) · lógica pura de la ficha del profesional en Configuración ›
 * Profesionales. Vive aparte de `practitioner-panel.tsx` para testearla sin React.
 *
 * GA SET-2F (C-SET7, «La ficha del profesional, igual por las dos puertas»): la ficha de un profesional se abre por dos
 * puertas, Configuración › Profesionales (el de otro, con «Configuración») y Mi agenda (el propio). Antes cada una tenía
 * sus nombres y su orden («Horarios · Excepciones · Servicios» con el turnero suelto arriba de las sub-pestañas en una,
 * «Servicios y precios · Días y horarios · Vacaciones y días especiales · Turnero online · Cancelaciones, seña y cargo
 * por ausencia» en la otra) y quien pasaba de una a la otra no reconocía la misma ficha. `FICHA_SECTIONS` es la ÚNICA
 * lista de lo común: las sub-pestañas de Profesionales y el índice + los títulos de Mi agenda salen de acá.
 */

/** Lo común a las dos puertas, en el orden de C-SET7. La clave es también el `#` (y el `id` de la sección en Mi agenda). */
export const FICHA_SECTIONS = [
  { key: "servicios", label: "Servicios" },
  { key: "horarios", label: "Horarios" },
  { key: "excepciones", label: "Excepciones" },
  { key: "turnero", label: "Turnero" },
  { key: "cancelaciones", label: "Cancelaciones y cobros" },
] as const;

/** Lo que solo tiene Profesionales, después de lo común (C-SET7). */
export const PRACTITIONER_ONLY_SECTIONS = [
  { key: "coberturas", label: "Coberturas" },
  { key: "especialidades", label: "Especialidades" },
  { key: "reparto", label: "Reparto" },
] as const;

export type FichaSectionKey = (typeof FICHA_SECTIONS)[number]["key"];
export type PractitionerSubTab = FichaSectionKey | (typeof PRACTITIONER_ONLY_SECTIONS)[number]["key"];

/** Todas las sub-pestañas de Profesionales en orden (antes de filtrar por lo que el lector tiene). */
export const PRACTITIONER_SUB_TABS: ReadonlyArray<{ key: PractitionerSubTab; label: string }> = [
  ...FICHA_SECTIONS,
  ...PRACTITIONER_ONLY_SECTIONS,
];

export const FICHA_LABEL = Object.fromEntries(PRACTITIONER_SUB_TABS.map((s) => [s.key, s.label])) as Record<
  PractitionerSubTab,
  string
>;

/** Copy de la ficha que no es de un editor (voseo; el nombre es el del profesional elegido). */
export const FICHA_COPY = {
  policyIntroOther: (name: string) =>
    `Hasta cuándo le pueden cancelar o cambiar un turno a ${name} desde la app, la seña que se cobra online, el cargo si el paciente no viene o cancela tarde, y la seña y la multa de sus planes. Lo que no se cambie sale del consultorio.`,
  policyNotListed: (name: string) =>
    `${name} todavía no figura entre los profesionales que atienden. Recargá la página para verlo.`,
  /** Resumen «Por profesional» de Cancelaciones, seña y ausencias (no edita: cada fila lleva a la ficha). */
  summaryIntro:
    "Quién tiene plazos, seña, cargo o reglas de planes propios. Se cambian en la ficha de cada uno, en Profesionales.",
  summaryLink: (name: string) => `Ficha de ${name}`,
} as const;

/**
 * Separador entre la sub-pestaña y el profesional en el `#`: `#cancelaciones:<practitionerId>`. Lo arma el resumen
 * «Por profesional» de Cancelaciones, seña y ausencias (un enlace por fila a la ficha de esa persona). `:` es válido en un
 * fragmento y no aparece en las claves de las sub-pestañas.
 */
const PERSON_SEP = ":";

/** El `#` (sin el `#`) que abre la sub-pestaña `sub`, y si se pasa, la ficha de ese profesional. */
export function fichaHash(sub: PractitionerSubTab, practitionerId?: string | null): string {
  return practitionerId ? `${sub}${PERSON_SEP}${encodeURIComponent(practitionerId)}` : sub;
}

/**
 * `subTabFromHash`: los links «Horarios de Profesionales» / «Excepciones de Profesionales» (`PATH_HINTS`, CF5-B) llevan
 * a `/configuracion?tab=profesionales#horarios|#excepciones`. Esta pestaña no tiene secciones con `id` propias de cada
 * opción (cada sub-pestaña monta su editor solo cuando está elegida), así que el hash elige la SUB-PESTAÑA inicial. Antes
 * el link abría siempre «Horarios» y quien venía por una excepción tenía que encontrar la sub-pestaña. GA SET-2F suma
 * `#turnero` y `#cancelaciones` (siguen andando `#horarios`, `#excepciones`, `#servicios`).
 *
 * Solo las sub-pestañas que el lector tiene a la vista (`available`): «Reparto» o «Cancelaciones y cobros» sin
 * `tenant.sensitive`, o «Especialidades» sin directorio, no existen para él, y un hash viejo o inventado no puede abrir
 * una vacía. Sin match → `null` (queda la primera, «Servicios»).
 */
export function subTabFromHash<K extends string>(hash: string | null | undefined, available: readonly K[]): K | null {
  return fichaTargetFromHash(hash, available).sub;
}

/**
 * GA SET-2F: el `#` completo → sub-pestaña y profesional. `#cancelaciones:pr_1` elige «Cancelaciones y cobros» de
 * `pr_1`; el profesional solo si está en `practitionerIds` (la lista que el lector ve: falla cerrado, un id ajeno o
 * inventado no elige nada y queda el primero). Sin `practitionerIds` no se elige profesional.
 */
export function fichaTargetFromHash<K extends string>(
  hash: string | null | undefined,
  available: readonly K[],
  practitionerIds: readonly string[] = []
): { sub: K | null; practitionerId: string | null } {
  if (!hash) return { sub: null, practitionerId: null };
  let raw = hash.replace(/^#/, "").trim();
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Un `%` suelto: se compara tal cual (no matchea ninguna clave).
  }
  const at = raw.indexOf(PERSON_SEP);
  const key = (at === -1 ? raw : raw.slice(0, at)).toLowerCase();
  const person = at === -1 ? "" : raw.slice(at + 1);
  const sub = (available as readonly string[]).includes(key) ? (key as K) : null;
  const practitionerId = sub && person && practitionerIds.includes(person) ? person : null;
  return { sub, practitionerId };
}

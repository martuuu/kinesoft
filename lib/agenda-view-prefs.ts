/**
 * [GA-LOAD-BX] Lo de `agendaPrefs` que la agenda necesita EN EL CLIENTE: el default y el toggle de favoritos. Puro.
 *
 * Por qué un módulo aparte: `/agenda` estaba en 179,9/180 kB gz y el bloque LOAD le suma ~0,2. `agenda-client` era el
 * único import de VALOR de `lib/preferences-constants` en el first load, y webpack no separa un módulo por export: el
 * tree-shaking de exports es global al build (no por ruta), así que con él viajaban también `sanitizeCatalogPrefs`,
 * los defaults del catálogo de Plataforma y `DEFAULT_PREFERENCES`, que usan otras pantallas (~0,8 kB gz, medido con
 * el `--explain /agenda` del build aislado). Este archivo no importa valores de nadie, así que pesa solo lo suyo.
 *
 * `lib/preferences-constants` re-exporta todo esto: el resto de los imports (server, sala, tests) no cambia. Los
 * tipos siguen viviendo allá (`import type` se borra al compilar y no arrastra el módulo). El guard
 * `[GA-LOAD-BX1]` (`tests/unit/ga-load-bx-agenda-first-load.test.ts`) frena que la agenda vuelva a importarlo.
 */
import type { AgendaViewPrefs } from "@/lib/preferences-constants";

/** Tope de favoritos guardados (un consultorio grande ronda los 10-15). */
export const AGENDA_MAX_FAVORITES = 50;

export const DEFAULT_AGENDA_VIEW_PREFS: AgendaViewPrefs = {
  mode: "day",
  zoom: 30,
  density: "comfortable",
  favoritePractitionerIds: [],
  locationId: null,
  arrivalAlert: "visual",
  callAlert: "visual",
  salaGroupBy: "practitioner",
  receptionLayout: "board",
};

/** Marca/desmarca un profesional como favorito (puro; el nuevo va al final). */
export function toggleFavoritePractitioner(ids: ReadonlyArray<string>, practitionerId: string): string[] {
  return ids.includes(practitionerId)
    ? ids.filter((id) => id !== practitionerId)
    : [...ids, practitionerId].slice(0, AGENDA_MAX_FAVORITES);
}

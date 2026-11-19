/**
 * GA · 4b-ZF (M3 del revisor, [GA-4B-ZF-4]): copy de los errores de `GET /api/pacientes/export`, compartido por la ruta
 * (cuerpo del 429/403) y por los dos «Exportar CSV» de /pacientes (`DownloadButton` con `statusMessages`).
 *
 * Por qué hace falta: desde LOAD-PAC1 el CSV baja con `DownloadButton`, que traduce el status con el mapa de las FICHAS
 * (`downloadErrorMessage`). Ahí el 403 es el copy de notas clínicas («no tenés acceso a esta nota») y el 429 muestra el
 * cuerpo de la ruta, que decía «Too many requests». Sin módulo de server: lo importan la ruta y componentes cliente.
 */
export const PATIENTS_EXPORT_COPY = {
  rateLimited: "Hiciste muchas descargas seguidas. Probá de nuevo en un minuto.",
  forbidden: "Tu usuario no puede exportar pacientes.",
} as const;

/** Status → mensaje que pisa al de las fichas en el `DownloadButton` del export de pacientes. */
export const PATIENTS_EXPORT_STATUS_MESSAGES: Partial<Record<number, string>> = {
  403: PATIENTS_EXPORT_COPY.forbidden,
  429: PATIENTS_EXPORT_COPY.rateLimited,
};

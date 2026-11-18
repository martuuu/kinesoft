/**
 * CF6c LEG-TXT (§36 Anexo C, L1): el texto VIGENTE de los legales. Las páginas `/terminos` y `/privacidad` importan de
 * acá y no de un archivo de versión, así el cambio de versión es un solo diff chico y revisable.
 *
 * Hoy rige la versión 1 (`LEGAL_VERSION = "2026-10-31"`): el texto v1 NO se toca (`[CF6-LEG-TXT1]` fija el HTML de las
 * dos páginas). El v2 vive en `components/legal/next/*` y solo se ve en la vista previa de Plataforma y, con
 * `LEGAL_NEXT.status = "announced"`, en `/terminos/proxima` y `/privacidad/proxima`.
 *
 * Push B (vigencia, C-LEG7): estas dos líneas pasan a
 *   export { PrivacidadNextContent as PrivacidadContent } from "./next/privacidad-content";
 *   export { TerminosNextContent as TerminosContent } from "./next/terminos-content";
 * junto con `LEGAL_VERSION`/`LEGAL_VERSION_LABEL`/`LEGAL_NEXT`/`LEGAL_HISTORY` de `lib/legal.ts`. Las versiones viejas
 * quedan en el repo sin ruta pública (D-CF6-C17).
 */
export { PrivacidadContent } from "./privacidad-content";
export { TerminosContent } from "./terminos-content";

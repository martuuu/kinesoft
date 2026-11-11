/**
 * [MB2-ZF2] fila 55 (revisor B7 de W3) · clave del `localStorage` de la sugerencia «¿Probás el diseño tablet?»
 * (`components/layout/ui-tier-suggest.tsx`). Vive en un módulo sin React para que la importe Node: los E2E de MB2
 * (`tests/e2e/support/mb2.ts`) la marcan como vista antes de cargar la página, porque la sugerencia se abre sola y
 * tapa lo que se mide. Antes el spec copiaba el string: si cambiaba acá, la sugerencia aparecía en los specs `@desk`
 * sin que nada fallara por la causa real. `tests/unit/mb2-zf2-pwa.test.ts` fija que el componente use esta misma.
 */
export const TIER_SUGGEST_KEY = "kinesoft:ui-tier-suggest";

/**
 * CF6c LEG-PUB (§36 Anexo C, C-LEG2 / C-LEG5; LEG-GATE-H3): las rutas públicas de la versión que viene y la decisión
 * «¿se publica?», en un módulo LIVIANO y sin JSX.
 *
 * Por qué aparte: lo importa `LegalAcceptCheckbox` (bundle del alta, la invitación, el onboarding y `/aceptar-terminos`),
 * así que no puede arrastrar el texto del v2. Solo suma `lib/legal` (que la casilla ya importaba) y `legalDateLong`
 * de `./next/legal-next` (puro, sin JSX, solo `import type`): la fecha sale igual que en el cartel del v2 y en el aviso
 * del portal (`portalLegalWindowNotice`), una sola fuente. `[CF6-LEG-P3]` vigila los imports.
 *
 * Las funciones reciben `LEGAL_NEXT` por parámetro (default: la constante): así el test simula `announced` sin tocar
 * `lib/legal.ts`, que sigue en `draft` hasta el push A (C-LEG6).
 */
import { legalDateLong } from "@/components/legal/next/legal-next";
import { LEGAL_NEXT } from "@/lib/legal";

/**
 * `/terminos/proxima` y `/privacidad/proxima` (C-LEG2). Fuera de `app/sitemap.ts` a propósito (P0C-13, noindex).
 * Literales y no `${TERMS_PATH}/proxima`: esbuild/terser no descartan un template con identificadores aunque nadie lo
 * use, y la casilla solo necesita el de Términos. `[CF6-LEG-P3]` afirma que coinciden con `TERMS_PATH` / `PRIVACY_PATH`
 * y con los archivos de las páginas.
 */
export const TERMS_NEXT_PATH = "/terminos/proxima";
export const PRIVACY_NEXT_PATH = "/privacidad/proxima";

type LegalNextValue = typeof LEGAL_NEXT;

/**
 * La versión que viene, solo si es pública (`announced`). Con `draft` (vista previa de Plataforma, nada más) o `null`
 * (después del push B) devuelve `null` y las páginas `/proxima` dan `notFound()`: nunca un borrador público.
 */
export function announcedLegalNext(next: LegalNextValue = LEGAL_NEXT): NonNullable<LegalNextValue> | null {
  return next && next.status === "announced" ? next : null;
}

/**
 * C-LEG5: el aviso de la casilla de aceptación («El <fecha> entra en vigencia una versión nueva: leela acá»), solo en
 * la ventana de aviso. Con `draft` no hay link (la página daría 404).
 */
export function legalAcceptWindowNotice(
  next: LegalNextValue = LEGAL_NEXT
): { date: string; href: typeof TERMS_NEXT_PATH } | null {
  const n = announcedLegalNext(next);
  return n ? { date: legalDateLong(n.version), href: TERMS_NEXT_PATH } : null;
}

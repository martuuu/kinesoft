/**
 * [GA · GA4-K] Disparar un evento de GA4 desde una isla cliente (plan «GA» §5.8): el buscador de la ayuda
 * (`help_search` con la cantidad de resultados), el interruptor de precios si cambia el período sin un clic propio, los
 * pasos del onboarding.
 *
 * Es un pasamanos al script en línea (`window.__kGa.track`, `lib/analytics/inline-script.ts`), que es quien decide:
 * sin consentimiento, fuera de la lista blanca de rutas o sin `GaMount` montado no sale nada; un parámetro fuera de la
 * tabla de `lib/analytics/events.ts` o con un valor que no cumple su regla se descarta. Por eso acá no hay validación
 * propia ni import de valores: solo tipos (el módulo suma unos bytes a la isla, no la tabla ni el registro de rutas).
 * `page_view` y `scroll_depth` no se aceptan (los manda el script).
 *
 * Para un CTA de una página de servidor no hace falta: van los atributos `data-ga-*` (`gaAttrs` de `events.ts`).
 */
import type { GaEventParams, GaPublicEventName } from "@/lib/analytics/events";

type KGa = { track(name: string, params: Record<string, unknown>): boolean };

/** Devuelve `true` si el evento salió (con consentimiento, en una ruta permitida y con un nombre válido). */
export function track<E extends GaPublicEventName>(event: E, params?: GaEventParams<E>): boolean {
  if (typeof window === "undefined") return false;
  const k = (window as unknown as { __kGa?: KGa }).__kGa;
  if (!k || typeof k.track !== "function") return false;
  try {
    return k.track(event, (params ?? {}) as Record<string, unknown>) === true;
  } catch {
    // La medición nunca rompe la pantalla.
    return false;
  }
}

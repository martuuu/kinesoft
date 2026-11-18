/**
 * CF6d QF-PORT (C-QF-PORT, §37.1 ítem 6b) · cómo lee un form el resultado de una server action que, si sale bien,
 * llama a `redirect()`.
 *
 * El bug («error de 1 segundo» al confirmar el alta del portal): en Next 14 (14.2.35, `server-action-reducer.js`) una
 * action que redirige RESUELVE en el cliente con `undefined` y la navegación se aplica después. Los forms leían `r.ok`
 * → TypeError → `useLightSave` lo tomaba como algo tirado y pintaba «Algo falló al guardar» (`role="alert"`) hasta que
 * la página nueva aparecía. No era un NEXT_REDIRECT re-tirado: desde el cliente no se tira nada.
 *
 * Regla: `undefined` = «navegando»: sin ningún mensaje, y el form deja el botón apagado hasta que cambie la ruta (el
 * componente se desmonta con la página nueva). Las actions que redirigen declaran `Promise<Resultado | undefined>`
 * (ratchet `tests/unit/cf6d-redirect-result.test.ts`), así TypeScript obliga a pasar por acá antes de leer `.ok`.
 *
 * Puro y sin imports de runtime (el tipo se borra al compilar): lo usan las islas livianas del portal, con presupuesto
 * (`email-code-form` ≤ 4 kB gz, `[PP-UI-AUTH7]`).
 */
import type { ActionResult } from "@/lib/validation";

/** Lo que resuelve en el cliente una action que redirige al salir bien. */
export type RedirectingResult<T = never> = ActionResult<T> | undefined;

export type ResultView<F extends string> = {
  /** La action redirigió: Next está navegando. Sin mensaje; el botón queda apagado. */
  navigating: boolean;
  /** El primer error de cada campo que el form pinta. */
  fields: Partial<Record<F, string>>;
  /** El error general: solo si ningún campo del form tiene el suyo (no se repite el mismo aviso dos veces). */
  general: string | null;
};

export function redirectResultView<F extends string>(r: RedirectingResult<unknown>, fields: readonly F[]): ResultView<F> {
  if (r === undefined) return { navigating: true, fields: {}, general: null };
  if (r.ok) return { navigating: false, fields: {}, general: null };
  const out: Partial<Record<F, string>> = {};
  for (const k of fields) {
    const m = r.fieldErrors?.[k]?.[0];
    if (m) out[k] = m;
  }
  return { navigating: false, fields: out, general: Object.keys(out).length ? null : r.error };
}

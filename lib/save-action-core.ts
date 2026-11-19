/**
 * CF5-A (§32, diseño UX §1a) · núcleo PURO del guardado del cliente. Lo usa `hooks/use-save-action.ts`; acá vive toda
 * la lógica para poder probarla sin React (vitest corre React 18.3.1 estable con `renderToStaticMarkup`, donde una
 * transition async no lleva `isPending`: lo async se prueba acá y el estado del botón, con Playwright).
 *
 * El bug que lo motivó (verificado en `react-dom` canary de Next 14.2, diseño §0): un throw adentro de
 * `startTransition(async () => …)` no se pierde, se convierte en un thenable rechazado que `useThenable` tira durante
 * el render. El error boundary de `(app)` muestra «Algo salió mal» y se pierde el formulario sin guardar. Un «Guardar»
 * sin red (o con la action redactada a un `digest` en prod) tiraba la pantalla entera. Por eso:
 * - `runSave` **nunca tira** (salvo el control de flujo de Next, que tiene que llegar a su boundary): todo throw se
 *   clasifica (`classifyThrown`), se muestra con un copy legible y se reporta UNA vez con kind `"action"`;
 * - el doble clic no llama dos veces a la action: la compuerta (`SaveGate`) se toma de forma SINCRÓNICA en el clic,
 *   antes del primer `await`; el segundo `run` vuelve `skipped` sin llamar a `fn`.
 *
 * Sin imports de React ni de Next: lo puede importar cualquier módulo.
 */
import { READ_ONLY_MESSAGE, SUPPORT_READ_ONLY_MESSAGE } from "./tenant-access";

export type SaveFailure = { ok: false; error: string; fieldErrors?: Record<string, string[]> };
/** `ActionResult<T>` (`lib/validation.ts`) ∪ `StepUpFailure` (`components/account/step-up-modal.tsx`). */
export type Saveable<T> = { ok: true; data: T } | SaveFailure;
export type SaveOutcome<T> =
  | { kind: "ok"; data: T }
  | { kind: "rejected"; error: string; fieldErrors?: Record<string, string[]> }
  | { kind: "thrown"; error: string }
  | { kind: "cancelled" }
  | { kind: "skipped" };
export type ToastSpec =
  | string
  | { title: string; description?: string; action?: { label: string; onClick(): void }; id?: string; duration?: number };
export type SaveOptions<T> = {
  /** Qué botón dice «Guardando…» (default `"save"`). */
  key?: string;
  /** Omitido = sin toast. Función: se arma con lo que devolvió la action (null = sin toast). */
  success?: ToastSpec | ((data: T) => ToastSpec | null);
  /** Dónde va el error. `"none"` = el caller lo maneja con el `SaveOutcome` (force, conflictos). Default `"toast"`. */
  errorTo?: "inline" | "toast" | "both" | "none";
  /** Título del toast de error (default «No se guardó»). */
  errorTitle?: string;
  /** Envolver `fn` con el step-up de la 2FA (`useStepUpAction`) antes de clasificar errores. */
  stepUp?: boolean;
  /**
   * [GA · LOAD-NAV] Adónde ir después de guardar bien (null = quedarse). El hook navega ADENTRO de la misma transición
   * (`fx.navigate`), así el botón sigue en «Guardando…» hasta que se pinta la página nueva; antes, el
   * `.then(router.push)` apagaba el botón y la pantalla quedaba quieta hasta el commit. Con error, cancelado u omitido no
   * navega.
   */
  navigateTo?: (data: T) => NavTarget | null;
};

/** Adónde navegar: un href, o con `replace` (no suma entrada al historial) / `scroll: false` (no sube al tope). */
export type NavTarget = string | { href: string; replace?: boolean; scroll?: boolean };

export const DEFAULT_SAVE_KEY = "save";

export const SAVE_COPY = {
  /** `TypeError` del fetch de la action (sin red, VPN que corta, el server no responde). */
  network: "No pudimos conectar. Revisá la conexión y probá de nuevo.",
  /** Error redactado por Next en prod (solo llega el `digest`) o un bug del cliente: no hay nada mejor que decir. */
  digest: "Algo falló al guardar. Probá de nuevo en un momento.",
  /** Título del toast de error por defecto. */
  errorTitle: "No se guardó",
  /** Título de la red global (`write-rejection-net.tsx`) para lo que se escapa del hook (decisión 4 de Martin). */
  netTitle: "No pudimos completar la acción",
} as const;

// ── Clasificación de lo que se tiró ─────────────────────────────────────────────────────────────────────────────

/**
 * Errores de control de flujo de Next (`redirect()` / `notFound()` llamados desde el cliente): NO son fallas, tienen
 * que llegar a su boundary para navegar. Next 14.2 los marca con `digest` = `NEXT_REDIRECT;…` / `NEXT_NOT_FOUND`
 * (`next/dist/client/components/{redirect,not-found}.js`). Un `redirect()` de la server action NO tira en el cliente:
 * llega por el header y lo resuelve el router.
 */
export function isNextControlFlowError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const d = (err as { digest?: unknown }).digest;
  return typeof d === "string" && (d.startsWith("NEXT_REDIRECT") || d === "NEXT_NOT_FOUND");
}

/**
 * Falla de red del fetch de la server action. Chrome: «Failed to fetch»; Safari: «Load failed»; Firefox: «NetworkError
 * when attempting to fetch resource.». Se mira el mensaje, no solo `TypeError`: un `TypeError` de un bug del cliente
 * («x is undefined») no es la red.
 */
export function isNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const m = (err as { message?: unknown }).message;
  return typeof m === "string" && /failed to fetch|load failed|networkerror/i.test(m);
}

export function isReadOnlyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const r = err as { name?: unknown; message?: unknown };
  return r.name === "ReadOnlyModeError" || r.message === READ_ONLY_MESSAGE || r.message === SUPPORT_READ_ONLY_MESSAGE;
}

function hasDigest(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const d = (err as { digest?: unknown }).digest;
  return typeof d === "string" && d.length > 0;
}

export type ThrownClass = { kind: "rethrow" } | { kind: "message"; message: string };

export type ClassifyContext = {
  /**
   * Copy para un error REDACTADO (`digest`, sin mensaje real) según dónde está el usuario: con el consultorio en solo
   * lectura real es casi seguro el `ReadOnlyModeError` (es lo que hacía `ReadOnlyWriteGuard`); en soporte, el de
   * soporte. null/omitido = el genérico. Lo provee la red (`write-rejection-net.tsx`) por contexto.
   */
  redactedMessage?: (err: unknown) => string | null;
};

/**
 * Qué decirle al usuario por algo que la action TIRÓ (en vez de devolver `{ ok:false }`). Orden:
 * 1. control de flujo de Next → re-tirar;
 * 2. modo lectura (dev: llega el `ReadOnlyModeError` con su mensaje) → `READ_ONLY_MESSAGE` (o el de soporte, si es ese);
 * 3. red → «No pudimos conectar…»;
 * 4. redactado (`digest`) → el del contexto, o «Algo falló al guardar…»;
 * 5. cualquier otra cosa (bug del cliente) → el genérico. Nunca se muestra `err.message` crudo: puede ser inglés,
 *    técnico o traer datos.
 */
export function classifyThrown(err: unknown, ctx: ClassifyContext = {}): ThrownClass {
  if (isNextControlFlowError(err)) return { kind: "rethrow" };
  if (isReadOnlyError(err)) {
    const m = (err as { message?: unknown }).message;
    return { kind: "message", message: m === SUPPORT_READ_ONLY_MESSAGE ? SUPPORT_READ_ONLY_MESSAGE : READ_ONLY_MESSAGE };
  }
  if (isNetworkError(err)) return { kind: "message", message: SAVE_COPY.network };
  if (hasDigest(err)) return { kind: "message", message: ctx.redactedMessage?.(err) ?? SAVE_COPY.digest };
  return { kind: "message", message: SAVE_COPY.digest };
}

// ── Compuerta y corrida ─────────────────────────────────────────────────────────────────────────────────────────

/** Una por hook (`useRef`). `inFlight` se toma y se suelta en `runSave`. */
export type SaveGate = { inFlight: boolean };
export function createSaveGate(): SaveGate {
  return { inFlight: false };
}

type ToastOpts = { description?: string; action?: { label: string; onClick(): void }; id?: string; duration?: number };

/** Lo que `runSave` le hace al mundo. El hook lo arma con `useToast`, sus `useState` y `reportClientError`. */
export type SaveEffects = {
  toast: { success(title: string, opts?: ToastOpts): unknown; error(title: string, opts?: ToastOpts): unknown };
  /** Error inline (y `fieldErrors`). Se llama con null al arrancar para limpiar el error anterior. */
  setInline(error: string | null, fieldErrors?: Record<string, string[]>): void;
  /** Telemetría (`reportClientError(err, { kind: "action" })`). Una vez por throw. */
  report(err: unknown): void;
  /** Recién guardado (para el «Guardado ✓» de `SaveButton`). */
  onSaved?(key: string): void;
  /** `navigateTo` (LOAD-NAV): el hook pone `navigateWith(router, to)` de `hooks/use-navigate.ts`. */
  navigate?(to: NavTarget): void;
} & ClassifyContext;

export function toToastArgs(spec: ToastSpec): [string, ToastOpts | undefined] {
  if (typeof spec === "string") return [spec, undefined];
  const { title, ...opts } = spec;
  return [title, Object.keys(opts).length ? opts : undefined];
}

function showError(error: string, fieldErrors: Record<string, string[]> | undefined, o: SaveOptions<unknown>, fx: SaveEffects, key: string) {
  const to = o.errorTo ?? "toast";
  if (to === "none") return;
  // `fieldErrors` se dejan aunque el error vaya al toast: son por campo y el formulario los pinta al lado de cada uno.
  if (to === "inline" || to === "both") fx.setInline(error, fieldErrors);
  else fx.setInline(null, fieldErrors);
  if (to === "toast" || to === "both") {
    // `id` por botón: dos rechazos seguidos del mismo «Guardar» reemplazan el toast, no lo apilan.
    fx.toast.error(o.errorTitle ?? SAVE_COPY.errorTitle, { description: error, id: `save-error:${key}` });
  }
}

/**
 * Corre UNA escritura. Sincrónico hasta tomar la compuerta (no es `async`): dos llamadas en el mismo tick → la segunda
 * vuelve `skipped` sin llamar a `fn`.
 *
 * `fn` devuelve el `ActionResult` de la action, o `null` si el usuario canceló a mitad de camino (un confirm adentro):
 * sin feedback. Un `undefined` (action que no devuelve nada) cuenta como ok.
 *
 * La promesa se rechaza SOLO con el control de flujo de Next (`isNextControlFlowError`).
 */
export function runSave<T>(
  gate: SaveGate,
  fn: () => Promise<Saveable<T> | null>,
  options: SaveOptions<T>,
  fx: SaveEffects
): Promise<SaveOutcome<T>> {
  if (gate.inFlight) return Promise.resolve({ kind: "skipped" });
  gate.inFlight = true;
  const key = options.key ?? DEFAULT_SAVE_KEY;
  const o = options as SaveOptions<unknown>;
  const report = (err: unknown) => {
    try {
      fx.report(err);
    } catch {
      // Reportar nunca puede cambiar lo que ve el usuario.
    }
  };
  const run = async (): Promise<SaveOutcome<T>> => {
    fx.setInline(null);
    let res: Saveable<T> | null | undefined;
    try {
      res = await fn();
    } catch (err) {
      const c = classifyThrown(err, fx);
      if (c.kind === "rethrow") throw err;
      report(err);
      showError(c.message, undefined, o, fx, key);
      return { kind: "thrown", error: c.message };
    }
    if (res === null) return { kind: "cancelled" };
    if (res && typeof res === "object" && res.ok === false) {
      showError(res.error, res.fieldErrors, o, fx, key);
      return res.fieldErrors
        ? { kind: "rejected", error: res.error, fieldErrors: res.fieldErrors }
        : { kind: "rejected", error: res.error };
    }
    const data = (res && typeof res === "object" ? (res as { data: T }).data : undefined) as T;
    // Ya se guardó: un bug al armar el toast no puede convertir el éxito en «Algo salió mal» ni en un error.
    try {
      fx.onSaved?.(key);
      const spec = typeof options.success === "function" ? options.success(data) : options.success;
      if (spec) {
        const [title, opts] = toToastArgs(spec);
        fx.toast.success(title, opts);
      }
    } catch (err) {
      report(err);
    }
    // Después del toast (sobrevive a la navegación), con la compuerta todavía tomada y adentro de la transición del
    // hook: desde acá hasta que se pinta la página nueva, el `isPending` del hook mantiene el botón en «Guardando…».
    // Aparte del toast: si armarlo falló, se navega igual (ya se guardó).
    try {
      const to = options.navigateTo?.(data);
      if (to) fx.navigate?.(to);
    } catch (err) {
      report(err);
    }
    return { kind: "ok", data };
  };
  return run().finally(() => {
    gate.inFlight = false;
  });
}

"use client";

/**
 * CF5-A (§32, diseño UX §1a/§1d) · el hook único de TODA escritura del cliente (AGENTS §5). La lógica vive en
 * `lib/save-action-core.ts` (pura, con tests); acá solo se conecta con React.
 *
 *     const save = useSaveAction();
 *     <Button busy={save.isBusy("basics")} busyText="Guardando…"
 *       onClick={() => save.run(() => updateTenantBasics(input), { key: "basics", success: "Datos guardados" })}>
 *       Guardar
 *     </Button>
 *     {save.error && <p role="alert">{save.error}</p>}
 *
 * Qué garantiza:
 * - **Al instante:** el botón de esa `key` pasa a «Guardando…» en el mismo clic (`setActiveKey` sincrónico, antes del
 *   `startTransition`). Antes había pantallas que esperaban la respuesta para mostrar algo.
 * - **Sin doble clic:** la compuerta es un `useRef` que se toma de forma sincrónica; un segundo `run` mientras hay uno
 *   en vuelo vuelve `{ kind: "skipped" }` sin llamar a `fn`.
 * - **Nunca «Algo salió mal»:** en el React canary de Next un throw adentro de una transition con callback async
 *   llega al error boundary (diseño §0). `runSave` no tira nunca (salvo `redirect`/`notFound` de Next): clasifica, muestra y reporta con kind
 *   `action`.
 * - `busy = isPending || activeKey !== null`. Los `setState` después de un `await` no son parte de la transition (se
 *   pintan enseguida), pero `isPending` sigue hasta que se pinta el árbol revalidado: la `key` se guarda también en un
 *   ref (`runKey`), que se lee aunque el `setState` de la clave quede retenido por una transition de afuera (form action) para que el botón correcto siga diciendo «Guardando…» hasta ahí.
 * - `stepUp: true`: `fn` se envuelve con `useStepUpAction()` ANTES de clasificar (el step-up llega como throw con
 *   `digest` y, sin esto, se mostraría «Algo falló al guardar»).
 * - `fn` devuelve `null` = el usuario canceló a mitad de camino (un confirm adentro): sin feedback.
 * - `navigateTo: (data) => href | null` (GA · LOAD-NAV, relevamiento LOAD-0 §4.4): navega ADENTRO de la transición
 *   (`navigateWith` de `hooks/use-navigate.ts`, que también prende la barra global), así `isBusy(key)` sigue en
 *   «Guardando…» hasta que se pinta la página nueva. Reemplaza el `.then((o) => o.kind === "ok" && router.push(…))`.
 *
 * Reglas de feedback (diseño §1d, las aplica el que llama):
 * - Drawer o Modal que se cierra al guardar → `success` (toast). Lo cierra el caller con `outcome.kind === "ok"`.
 * - Editor en línea que queda abierto → `SaveButton` con `justSaved(key)` («Guardado ✓»), SIN toast.
 * - Toggles optimistas, switches, reordenar/arrastrar → SIN toast de éxito; solo error + volver atrás.
 * - Eliminar / archivar / en lote → toast. `action` (deshacer) solo donde ya existe (recepción): no se inventan.
 * - Alta que navega a lo nuevo → toast igual (sobrevive a la navegación).
 * - Re-render después de guardar: cada mutación nombra DÓNDE aparece el valor nuevo: (a) props después de la
 *   revalidación; (b) una copia en estado sincronizada con su prop; (c) un `onChanged` que recarga; (d) parche
 *   optimista + `updatedAt` del server. Un `useState(initialX)` sin ninguna de esas es un bug.
 * - Force (turnos): `run(…, { errorTo: "none" })` y se maneja el `SaveOutcome`. El reintento va DESPUÉS de que `run`
 *   resuelve (o como un solo `run` alrededor de `retryWithForce`): un `run` adentro de otro vuelve `skipped`.
 * - `type="submit"`: el `onSubmit` chequea `save.busy || !dirty` (Enter no respeta `aria-disabled`).
 *
 * `errorTo` default `"toast"`: si la pantalla no pinta `save.error`, el error igual se ve. Los formularios con error
 * inline pasan `errorTo: "inline"` (por llamada o en `defaults`). `fieldErrors` se cargan siempre que no sea `"none"`.
 *
 * Requiere `ToastProvider` (lo monta `UIProviders`). Fuera de la red de `(app)` el copy de un error redactado es el
 * genérico.
 *
 * REGLA (CF5-E2E2, H-E2E2-2): nada que abra UI con `setState` (`useConfirm`, un modal) ANTES del primer `await` adentro
 * de `fn`: corre dentro de un `startTransition` con callback async y ese `setState` queda retenido hasta que la
 * transition termina, que a su vez espera la respuesta del diálogo → se cuelga. Confirmá ANTES de `save.run`. Lo vigila
 * `tests/unit/cf5-confirm-before-await.test.ts` (CF5-ZF6), también para las `<form action>` async.
 */
import { useCallback, useRef, useState, useTransition } from "react";
import { useToast } from "@/components/ui/toast";
import { STEP_UP_CANCELLED, useStepUpAction, type RunStepUpAction } from "@/components/account/step-up-modal";
import { redactedMessageFor, useWriteNetMode } from "@/components/layout/write-rejection-net";
import { ACTION_CLIENT_ERROR_KIND, reportClientError } from "@/lib/client-error-report";
import { navigateWith, useOptionalRouter } from "@/hooks/use-navigate";
import {
  DEFAULT_SAVE_KEY,
  createSaveGate,
  runSave,
  type SaveEffects,
  type SaveOptions,
  type SaveOutcome,
  type Saveable,
} from "@/lib/save-action-core";

export type { NavTarget, SaveOptions, SaveOutcome, Saveable, ToastSpec } from "@/lib/save-action-core";

export type SaveDefaults = Pick<SaveOptions<unknown>, "errorTo" | "errorTitle" | "stepUp">;

export type SaveAction = {
  run<T>(fn: () => Promise<Saveable<T> | null>, options?: SaveOptions<T>): Promise<SaveOutcome<T>>;
  /** Hay un guardado en vuelo (o su árbol revalidado todavía no se pintó). */
  busy: boolean;
  /** ¿Este botón dice «Guardando…»? Sin `key` = el default (`"save"`). */
  isBusy(key?: string): boolean;
  /** ¿Este botón se acaba de guardar y no se volvió a editar? (para «Guardado ✓»). */
  justSaved(key?: string): boolean;
  /** El usuario volvió a editar: se va el «Guardado ✓» de esa `key` (sin `key` = de todas). */
  markEdited(key?: string): void;
  error: string | null;
  fieldErrors: Record<string, string[]> | undefined;
  clearError(): void;
};

/**
 * CF5-ZF2 (ZB-9): envuelve `fn` con el step-up. Si el usuario CANCELA el modal de la verificación en dos pasos, el
 * provider devuelve `{ ok:false, error: STEP_UP_CANCELLED }` y salía el toast «No se hizo … · Cancelaste la
 * verificación…» como si fuera un error; cancelar a mitad de camino es sin feedback (diseño §1a), así que se traduce a
 * `null` (= `cancelled` en `runSave`). El resto de los fallos del step-up (falta configurar la 2FA, la cookie no quedó)
 * sí se muestran. Exportada para el test.
 */
export function withStepUp<T>(stepUp: RunStepUpAction, fn: () => Promise<Saveable<T> | null>): () => Promise<Saveable<T> | null> {
  return async () => {
    const r: Saveable<T> | null = await stepUp(fn);
    return r && r.ok === false && r.error === STEP_UP_CANCELLED ? null : r;
  };
}

export function useSaveAction(defaults?: SaveDefaults): SaveAction {
  const toast = useToast();
  const runStepUp = useStepUpAction();
  const netMode = useWriteNetMode();
  const router = useOptionalRouter();
  const [isPending, startTransition] = useTransition();
  const gate = useRef(createSaveGate());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // CF5-E2E2 (H-E2E2-1): la clave de la corrida en un ref y no en estado. Llamado desde un `<form action={…}>` (form
  // action de React = transition), un `setState` de `run` queda entrelazado con la transition async y no se pinta hasta
  // que la action termina: `isPending` ya era true pero `isBusy(key)` daba false (botón apagado sin «Guardando…»).
  const runKey = useRef<string | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | undefined>(undefined);

  // Los valores que `run` lee van en un ref: así `run` es estable (se puede pasar a hijos memoizados) y no lee un
  // `defaults` viejo.
  const live = useRef({ toast, runStepUp, netMode, defaults, router });
  live.current = { toast, runStepUp, netMode, defaults, router };

  const run = useCallback(<T,>(fn: () => Promise<Saveable<T> | null>, options?: SaveOptions<T>): Promise<SaveOutcome<T>> => {
    // Compuerta sincrónica: el segundo clic no marca nada ni llama a `fn`.
    if (gate.current.inFlight) return Promise.resolve({ kind: "skipped" });
    const { toast: t, runStepUp: stepUp, netMode: mode, defaults: d, router: rt } = live.current;
    const o: SaveOptions<T> = { ...d, ...options };
    const key = o.key ?? DEFAULT_SAVE_KEY;
    setActiveKey(key);
    runKey.current = key;
    setSavedKey((k) => (k === key ? null : k));
    // CF5 FR-6: `runSave` también limpia (`fx.setInline(null)`), pero adentro de la transition: ese `setState` queda
    // retenido hasta que la action termina y el error inline del intento anterior (y sus `fieldErrors`) seguía
    // pintado al lado de «Guardando…». Acá, antes de `startTransition`, se pinta en el mismo clic.
    if (o.errorTo !== "none") {
      setError(null);
      setFieldErrors(undefined);
    }
    // CF5 Z (ZB2-2): un flujo que corre su propio step-up (Mercado Pago del consultorio, WhatsApp) devuelve el mismo
    // «Cancelaste la verificación…»: también es cancelar, sin aviso rojo (decisión 55), aunque no pase `stepUp`.
    const call = o.stepUp
      ? withStepUp(stepUp, fn)
      : async () => {
          const r = await fn();
          return r && r.ok === false && r.error === STEP_UP_CANCELLED ? null : r;
        };
    const fx: SaveEffects = {
      toast: t,
      setInline: (msg, fe) => {
        setError(msg);
        setFieldErrors(fe);
      },
      report: (err) => reportClientError(err, { kind: ACTION_CLIENT_ERROR_KIND }),
      onSaved: (k) => setSavedKey(k),
      // Sin router (render test sin App Router) no hay adónde navegar: en la app siempre hay.
      navigate: (to) => rt && navigateWith(rt, to),
      redactedMessage: (err) =>
        redactedMessageFor(mode, typeof window === "undefined" ? "" : window.location.pathname, err),
    };
    return new Promise<SaveOutcome<T>>((resolve) => {
      // `startTransition` llama al callback en el acto y `runSave` toma la compuerta antes de su primer `await`: un
      // segundo clic en el mismo tick ya ve `inFlight`. La action corre adentro de la transition (diseño §1a), así
      // `isPending` cubre también el render del árbol revalidado.
      startTransition(async () => {
        try {
          resolve(await runSave(gate.current, call, o, fx));
        } finally {
          setActiveKey(null);
        }
        // Si `outcome` se rechazó es un `redirect()`/`notFound()` de Next: el throw sigue hasta su boundary (que
        // navega) y esta promesa no se resuelve nunca; el componente se desmonta con la navegación.
      });
    });
  }, []);

  const isBusy = useCallback(
    (key: string = DEFAULT_SAVE_KEY) => activeKey === key || (isPending && activeKey === null && runKey.current === key),
    [activeKey, isPending]
  );
  const justSaved = useCallback((key: string = DEFAULT_SAVE_KEY) => savedKey === key, [savedKey]);
  const markEdited = useCallback((key?: string) => {
    setSavedKey((k) => (key === undefined || k === key ? null : k));
  }, []);
  const clearError = useCallback(() => {
    setError(null);
    setFieldErrors(undefined);
  }, []);

  return {
    run,
    busy: isPending || activeKey !== null,
    isBusy,
    justSaved,
    markEdited,
    error,
    fieldErrors,
    clearError,
  };
}

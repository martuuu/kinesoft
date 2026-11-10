"use client";

/**
 * CF5-A (§32, diseño UX §1c) · red global de escrituras que se escapan del hook. Reemplaza a `ReadOnlyWriteGuard`
 * (que queda como wrapper, ver `read-only-write-guard.tsx`) y la monta SIEMPRE `app/(app)/layout.tsx` con
 * `mode = soporte ? "off" : soloLectura ? "read-only" : "normal"` (decisión 4 de Martin: también en modo normal).
 *
 * Qué atrapa: solo lo que llega como `unhandledrejection`, o sea un `void action()` / `.then()` sin `catch`. Lo que
 * corre adentro de `useSaveAction` NO llega acá (`runSave` lo atrapa y lo muestra), así que no hay doble Toast. Y lo
 * que tira adentro de una transition async sin try tampoco llega: React lo maneja y lo manda al error boundary (diseño
 * §0); eso lo arregla adoptar el hook, no esta red.
 *
 * - `normal`: un error redactado (`digest`), un `ReadOnlyModeError` o una falla de red → Toast «No pudimos completar la
 *   acción» con el copy de `classifyThrown`, `id: "action-failure"` (cinco clics sin red = un Toast, no cinco) y
 *   reporte a telemetría con kind `action` (sin esto, el error quedaba solo en la consola del navegador).
 * - `read-only`: lo de antes (BO-Z B10): «No se guardó» + `READ_ONLY_MESSAGE`; sin reporte (es el rechazo esperado).
 *   La falla de red sí dice que es la red: con el consultorio en lectura un «Failed to fetch» no es el modo lectura.
 * - `off` (soporte): sin listener. La banda de soporte tiene su red con su copy (dos juntas = dos Toasts por rechazo).
 *
 * Los matchers, el copy y el listener viven en `write-rejection-listener.tsx` (CF5-ZF4: carga diferida).
 *
 * Además provee el modo por contexto: `useSaveAction` lo usa para el copy de un error REDACTADO (en lectura real es
 * casi seguro el modo lectura; en soporte, el de soporte o el de Configuración). Por eso envuelve al shell: el hook
 * se puede usar en cualquier lado de `(app)`. Fuera del provider (portal, Plataforma) = `normal` sin red.
 */
import { createContext, useContext, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { supportRejectionMessage } from "@/components/layout/support-banner";

export type WriteNetMode = "off" | "read-only" | "normal";

type ListenerComponent = ComponentType<{ mode: WriteNetMode }>;

/**
 * CF5-ZF4 (ZB-4): el listener (matchers, copy, reporte) baja aparte después de hidratar. Con el listener estático acá,
 * `lib/save-action-core.ts` entraba al first-load de todo `(app)` y `/agenda` pasó su presupuesto (180,5/180 kB gz).
 * Porqué y qué se pierde (nada visible: antes de hidratar no hubo clic que rechace) en `write-rejection-listener.tsx`.
 *
 * `import()` en un efecto con `catch` y NO `next/dynamic`: si el chunk no baja (red caída, o un deploy nuevo cambió
 * los hashes con la pestaña abierta), `next/dynamic` tira `ChunkLoadError` al render y TODO `(app)` cae en «Algo salió
 * mal» por una red de errores que es opcional. Acá, sin el chunk, simplemente no hay red (lo de antes de CF5-A).
 */
function useLazyListener(enabled: boolean): ListenerComponent | null {
  const [Listener, setListener] = useState<ListenerComponent | null>(null);
  useEffect(() => {
    if (!enabled || Listener) return;
    let alive = true;
    import("@/components/layout/write-rejection-listener")
      .then((m) => {
        if (alive) setListener(() => m.WriteRejectionListener);
      })
      .catch(() => {
        // Sin listener = sin red global; nunca rompe el shell.
      });
    return () => {
      alive = false;
    };
  }, [enabled, Listener]);
  return enabled ? Listener : null;
}

/**
 * Copy de un error redactado (`digest`) según el modo, para `classifyThrown` en el hook. null = el genérico.
 * En soporte (`off`) es el mismo criterio que la banda (`supportRejectionMessage`: en /configuracion el soporte sí
 * escribe, así que un redactado ahí es un error de verdad).
 */
export function redactedMessageFor(mode: WriteNetMode | null, pathname: string, err: unknown): string | null {
  if (mode === "read-only") return READ_ONLY_MESSAGE;
  if (mode === "off") return supportRejectionMessage(pathname, err);
  return null;
}

const NetModeContext = createContext<WriteNetMode | null>(null);

/** El modo de la red de `(app)`; null = fuera del provider. */
export function useWriteNetMode(): WriteNetMode | null {
  return useContext(NetModeContext);
}

export function WriteRejectionNet({ mode, children }: { mode: WriteNetMode; children?: ReactNode }) {
  // En soporte (`off`) ni se baja: la banda de soporte tiene su propia red.
  const Listener = useLazyListener(mode !== "off");
  return (
    <NetModeContext.Provider value={mode}>
      {Listener && <Listener mode={mode} />}
      {children}
    </NetModeContext.Provider>
  );
}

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
 * Además provee el modo por contexto: `useSaveAction` lo usa para el copy de un error REDACTADO (en lectura real es
 * casi seguro el modo lectura; en soporte, el de soporte o el de Configuración). Por eso envuelve al shell: el hook
 * se puede usar en cualquier lado de `(app)`. Fuera del provider (portal, Plataforma) = `normal` sin red.
 */
import { createContext, useCallback, useContext, type ReactNode } from "react";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { SAVE_COPY, classifyThrown, isNetworkError, isNextControlFlowError, isReadOnlyError } from "@/lib/save-action-core";
import { ACTION_CLIENT_ERROR_KIND, reportClientError } from "@/lib/client-error-report";
import { isWriteRejection, useWriteRejectionToast } from "@/hooks/use-write-rejection-toast";
import { supportRejectionMessage } from "@/components/layout/support-banner";

export type WriteNetMode = "off" | "read-only" | "normal";

/** Dedupe del Toast de la red (diseño §1c). */
export const NET_TOAST_ID = "action-failure";
export const NET_READ_ONLY_TITLE = "No se guardó";

/** ¿La red se ocupa de este rechazo no atrapado? Nunca del control de flujo de Next (`redirect`/`notFound`). */
export function netMatches(mode: WriteNetMode, reason: unknown): boolean {
  if (mode === "off") return false;
  if (isNextControlFlowError(reason)) return false;
  return isWriteRejection(reason, [READ_ONLY_MESSAGE]) || isNetworkError(reason);
}

export function netTitle(mode: WriteNetMode): string {
  return mode === "read-only" ? NET_READ_ONLY_TITLE : SAVE_COPY.netTitle;
}

export function netDescription(mode: WriteNetMode, reason: unknown): string {
  if (isNetworkError(reason)) return SAVE_COPY.network;
  if (mode === "read-only") return READ_ONLY_MESSAGE;
  const c = classifyThrown(reason);
  return c.kind === "message" ? c.message : SAVE_COPY.digest;
}

/** Solo en `normal` y si no es el rechazo esperado del modo lectura (eso no es una falla para investigar). */
export function netShouldReport(mode: WriteNetMode, reason: unknown): boolean {
  return mode === "normal" && !isReadOnlyError(reason);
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

const report = (reason: unknown) => reportClientError(reason, { kind: ACTION_CLIENT_ERROR_KIND });

export function WriteRejectionNet({ mode, children }: { mode: WriteNetMode; children?: ReactNode }) {
  const matches = useCallback((reason: unknown) => netMatches(mode, reason), [mode]);
  const description = useCallback((reason: unknown) => netDescription(mode, reason), [mode]);
  const onMatch = useCallback((reason: unknown) => {
    if (netShouldReport(mode, reason)) report(reason);
  }, [mode]);
  useWriteRejectionToast({
    enabled: mode !== "off",
    matches,
    description,
    title: netTitle(mode),
    toastId: NET_TOAST_ID,
    onMatch,
  });
  return <NetModeContext.Provider value={mode}>{children}</NetModeContext.Provider>;
}

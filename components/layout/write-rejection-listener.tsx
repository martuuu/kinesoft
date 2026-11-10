"use client";

/**
 * CF5-ZF4 (ZB-4) · el LISTENER de la red global de escrituras (`write-rejection-net.tsx`), separado del provider.
 *
 * Por qué está aparte: la red la monta SIEMPRE `app/(app)/layout.tsx`, y con el listener adentro arrastraba
 * `lib/save-action-core.ts` (clasificador + copy, ~1,1 kB gz) al first-load de TODO `(app)`: `/agenda` pasó de 179,1 a
 * 180,5 kB contra un presupuesto de 180. El listener solo sirve para un rechazo que llega DESPUÉS de hidratar (un
 * `void action()` sin catch que el usuario disparó), así que el provider lo carga con un `import()` en un efecto, con
 * `catch` (por qué no `next/dynamic`: ver `useLazyListener`). El provider se queda con lo que necesita `useSaveAction` en el render (modo + `redactedMessageFor`).
 *
 * Qué atrapa y con qué copy: ver la cabecera de `write-rejection-net.tsx`. Las funciones puras quedan exportadas
 * para `tests/unit/cf5-save-core.test.ts`.
 */
import { useCallback } from "react";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { SAVE_COPY, classifyThrown, isNetworkError, isNextControlFlowError, isReadOnlyError } from "@/lib/save-action-core";
import { ACTION_CLIENT_ERROR_KIND, reportClientError } from "@/lib/client-error-report";
import { isWriteRejection, useWriteRejectionToast } from "@/hooks/use-write-rejection-toast";
import type { WriteNetMode } from "@/components/layout/write-rejection-net";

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

const report = (reason: unknown) => reportClientError(reason, { kind: ACTION_CLIENT_ERROR_KIND });

export function WriteRejectionListener({ mode }: { mode: WriteNetMode }) {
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
  return null;
}

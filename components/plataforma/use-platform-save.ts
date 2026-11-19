"use client";

/**
 * CF5-Y (§32, diseño UX §1a) · `useSaveAction` para Plataforma. Las acciones de riesgo `high` del superadmin NO usan
 * el `stepUp` del hook: pasan por `usePlatformAction()` (`reauth-modal.tsx`), que ya compone la re-verificación TOTP
 * de Plataforma con el step-up de la 2FA por usuario (`composePlatformRun`). Pedirle al hook `stepUp: true` además
 * envolvería dos veces el mismo step-up; por eso este hook envuelve `fn` con `runPlatform` y deja `stepUp` apagado.
 *
 *     const save = usePlatformSave();
 *     save.run(() => suspendPlatformTenant(input), { key: "suspend", success: "Consultorio suspendido" });
 *
 * Cancelar el modal de re-verificación (o el del step-up) vuelve `{ ok:false, error: «Cancelaste la verificación…» }`;
 * igual que `withStepUp` (CF5-ZF2, ZB-9) se traduce a `null` = `cancelled`: cancelar a mitad de camino es sin feedback.
 *
 * `navigateTo` (GA · LOAD-NAV) pasa tal cual a `useSaveAction`: navega adentro de su transición, después de la
 * re-verificación y solo si la acción salió bien.
 *
 * Fuera de `PlatformReauthProvider` (un render test, un componente reusado) `usePlatformAction` cae en su fallback sin
 * modal, con las mismas traducciones: no rompe.
 */
import { useCallback } from "react";
import { useSaveAction, type SaveAction, type SaveDefaults, type SaveOptions, type SaveOutcome, type Saveable } from "@/hooks/use-save-action";
import { REAUTH_CANCELLED, usePlatformAction, type RunPlatformAction } from "@/components/plataforma/reauth-modal";
import { STEP_UP_CANCELLED } from "@/components/account/step-up-modal";

/** Pura sobre sus argumentos; exportada para el test. */
export function withPlatformRun<T>(runPlatform: RunPlatformAction, fn: () => Promise<Saveable<T> | null>): () => Promise<Saveable<T> | null> {
  return async () => {
    const r = await runPlatform(fn);
    if (r && r.ok === false && (r.error === REAUTH_CANCELLED || r.error === STEP_UP_CANCELLED)) return null;
    return r as Saveable<T> | null;
  };
}

export function usePlatformSave(defaults?: Omit<SaveDefaults, "stepUp">): SaveAction {
  const save = useSaveAction(defaults);
  const runPlatform = usePlatformAction();
  const { run: baseRun } = save;
  const run = useCallback(
    <T,>(fn: () => Promise<Saveable<T> | null>, options?: Omit<SaveOptions<T>, "stepUp">): Promise<SaveOutcome<T>> =>
      baseRun(withPlatformRun(runPlatform, fn), options),
    [baseRun, runPlatform]
  );
  return { ...save, run };
}

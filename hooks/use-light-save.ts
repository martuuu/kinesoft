"use client";

/**
 * CF5-F (§32, diseño UX §2 «CF5-F») · el guardado de las superficies LIVIANAS: turnero público, portal del paciente,
 * `/invite`, onboarding y las pantallas de login/alta. Hace lo mismo que `useSaveAction` en lo que importa (un throw
 * nunca llega al error boundary, el botón tocado dice que está trabajando, sin doble envío), pero sin sus imports.
 *
 * Por qué no `useSaveAction` acá: el hook trae `step-up-modal` (con `Modal` → framer-motion), la red global
 * (`write-rejection-net`, `support-banner` → `toast`) y `lib/tenant-access`. Las superficies públicas tienen prohibido
 * `toast`/`modal`/framer (guard `tests/unit/public-surface-imports.test.ts`, C-F3.5) y presupuestos chicos (turnero
 * ≤135 kB, portal ≤125, onboarding ≤160; `scripts/bundle-baseline.json`). Tampoco hay step-up ni modo lectura del
 * consultorio en ninguna de ellas: lo que sumaba el hook no aplica.
 *
 * El bug que lo motivó es el mismo de CF5-A (diseño §0): en el React canary que trae Next, un throw adentro de
 * una transition con callback async se tira durante el render y el boundary muestra «Algo salió mal» (en el turnero, el paciente
 * pierde el formulario de reserva). Sin imports de la app: el copy repite el de `SAVE_COPY` y el test
 * `[CF5-F2]` fija que no se separen.
 *
 * CF5-ZF5 (hallazgo 62): vivía en `components/screens/light-save.ts`; es un hook y lo usan onboarding, portal, turnero
 * e `/invite`, así que va con los demás en `hooks/`. Sigue sin importar `use-save-action` ([CF5-F3]).
 */
import { useCallback, useRef, useState, useTransition } from "react";

/** = `SAVE_COPY.network` / `SAVE_COPY.digest` de `lib/save-action-core.ts` (el test `[CF5-F2]` lo afirma). */
export const LIGHT_SAVE_COPY = {
  network: "No pudimos conectar. Revisá la conexión y probá de nuevo.",
  digest: "Algo falló al guardar. Probá de nuevo en un momento.",
} as const;

/**
 * Qué decir por algo que la action TIRÓ (en vez de devolver `{ ok:false }`). `null` = control de flujo de Next
 * (`redirect()`/`notFound()` llamados desde el cliente): se re-tira para que su boundary navegue. Nunca el
 * `err.message` crudo (puede ser inglés, técnico o traer datos). Pura: exportada para el test.
 */
export function lightThrownMessage(err: unknown): string | null {
  if (err && typeof err === "object") {
    const d = (err as { digest?: unknown }).digest;
    if (typeof d === "string" && (d.startsWith("NEXT_REDIRECT") || d === "NEXT_NOT_FOUND")) return null;
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && /failed to fetch|load failed|networkerror/i.test(m)) return LIGHT_SAVE_COPY.network;
  }
  return LIGHT_SAVE_COPY.digest;
}

export type LightSave = {
  /**
   * Corre `body` adentro de una transition con try/catch. Un segundo `run` mientras hay uno en vuelo no hace nada
   * (compuerta sincrónica: el doble clic no manda dos veces). Lo que `body` tira queda en `thrown`.
   */
  run(key: string, body: () => Promise<void>): void;
  /** Hay algo en vuelo (o la navegación/revalidación que disparó todavía no se pintó). */
  busy: boolean;
  /** ¿Este botón está trabajando? */
  isBusy(key: string): boolean;
  /** El copy de lo que se tiró en el último `run` (null si nada). Cada `run` lo limpia. */
  thrown: string | null;
  clearThrown(): void;
};

export function useLightSave(): LightSave {
  const [isPending, startTransition] = useTransition();
  const gate = useRef(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [thrown, setThrown] = useState<string | null>(null);

  const run = useCallback((key: string, body: () => Promise<void>) => {
    if (gate.current) return;
    gate.current = true;
    setActiveKey(key);
    setLastKey(key);
    setThrown(null);
    startTransition(async () => {
      try {
        await body();
      } catch (err) {
        const msg = lightThrownMessage(err);
        if (msg === null) throw err;
        setThrown(msg);
      } finally {
        gate.current = false;
        setActiveKey(null);
      }
    });
  }, []);

  const busy = isPending || activeKey !== null;
  const isBusy = useCallback(
    (key: string) => (activeKey ?? (isPending ? lastKey : null)) === key,
    [activeKey, isPending, lastKey]
  );
  const clearThrown = useCallback(() => setThrown(null), []);
  return { run, busy, isBusy, thrown, clearThrown };
}

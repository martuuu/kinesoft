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
 *
 * GA · LOAD-NAV (relevamiento LOAD-0 §4.4, la misma opción que `navigateTo` de `useSaveAction`): `body` recibe
 * `navigateTo(href)`. Lo que pide se hace DESPUÉS de que `body` termina bien y adentro de la transición (`navigateWith`
 * de `hooks/use-navigate.ts`, que también prende la barra global): `isBusy(key)` sigue hasta que se pinta la página
 * nueva. Si `body` tira, no navega.
 *
 *     save.run("send", async (navigateTo) => {
 *       const r = await sendCode(email);
 *       if (!r.ok) return setError(r.error);
 *       navigateTo("/portal");
 *     });
 */
import { useCallback, useRef, useState, useTransition } from "react";
import { navigateWith, useOptionalRouter, type NavTarget } from "@/hooks/use-navigate";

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

/**
 * CF5 FR-4 (= H-E2E2-1 portado): qué botón dice que está trabajando. `activeKey` es estado y, si `run` se llamó desde un
 * `<form action={…}>` (una transition de React), su `setState` queda retenido hasta que la action termina; mientras
 * tanto `isPending` ya es true y la clave sale del ref (`lastKey`). Pura: exportada para el test `[CF5-ZF6-…]`.
 */
export function lightBusyKey(activeKey: string | null, isPending: boolean, lastKey: string | null): string | null {
  return activeKey ?? (isPending ? lastKey : null);
}

/** `body` de `run`: `navigateTo` anota adónde ir si termina bien (la última llamada gana). */
export type LightBody = (navigateTo: (to: NavTarget) => void) => Promise<void>;

/** Corre `body` y, si terminó sin tirar, navega a lo que pidió. Lo que tira sigue de largo. Pura: para el test. */
export async function runLightBody(body: LightBody, navigate: (to: NavTarget) => void): Promise<void> {
  const pick: { to?: NavTarget } = {};
  await body((to) => {
    pick.to = to;
  });
  if (pick.to) navigate(pick.to);
}

export type LightSave = {
  /**
   * Corre `body` adentro de una transition con try/catch. Un segundo `run` mientras hay uno en vuelo no hace nada
   * (compuerta sincrónica: el doble clic no manda dos veces). Lo que `body` tira queda en `thrown`.
   */
  run(key: string, body: LightBody): void;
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
  const router = useOptionalRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const gate = useRef(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // CF5 FR-4 (= H-E2E2-1, como `runKey` en `use-save-action.ts`): la última clave en un ref y no en estado. Desde un
  // `<form action>` (el «Invitar» del alta, `step-team.tsx`) el `setState` quedaba retenido por la transition del form:
  // `busy` daba true pero `isBusy("invite")` false → botón apagado sin «Invitando…».
  const lastKey = useRef<string | null>(null);
  const [thrown, setThrown] = useState<string | null>(null);

  const run = useCallback((key: string, body: LightBody) => {
    if (gate.current) return;
    gate.current = true;
    setActiveKey(key);
    lastKey.current = key;
    setThrown(null);
    startTransition(async () => {
      try {
        await runLightBody(body, (to) => routerRef.current && navigateWith(routerRef.current, to));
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
    (key: string) => lightBusyKey(activeKey, isPending, lastKey.current) === key,
    [activeKey, isPending]
  );
  const clearThrown = useCallback(() => setThrown(null), []);
  return { run, busy, isBusy, thrown, clearThrown };
}

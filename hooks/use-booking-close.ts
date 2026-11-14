"use client";

/**
 * BC3 (C-AUS3, AUS-U1) · la pregunta del cargo por ausencia del lado del staff: «¿Cobrar cargo por ausencia de $X?»
 * [Cobrar] [No cobrar], con la línea de la seña. La usan el drawer, Turnos del paciente, el menú de Inicio y (AUS-U2)
 * Recepción y Sala.
 *
 * Cómo va (molde `retryWithForce`, `components/agenda/booking-drawer/force-outcome.ts`):
 * 1. Se manda el cambio SIN `fee`. Si corresponde preguntar, el server devuelve `{ ok: false, feePrompt }` sin escribir
 *    (0 filas, el `updatedAt` sigue valiendo).
 * 2. El diálogo se abre DESPUÉS de que `save.run` (o la transition) volvió: nunca adentro de la transition (la regla
 *    CF5-ZF6 de `hooks/use-save-action.ts`: un `setState` antes del primer `await` queda retenido y el diálogo no sale).
 * 3. Se reenvía la MISMA acción con `{ ...forceFlags, fee: { decision, quoteCents: feePrompt.quoteCents } }`.
 *    Cerrar el diálogo (Esc, fondo, «No cobrar») = `skip` (E7 / D-AUS-9). Si vuelve OTRO `feePrompt` (la multa cambió),
 *    se pregunta de nuevo; si vuelve con la MISMA multa ya contestada, es error (`FEE_PROMPT_COPY.loop`), sin loop.
 *
 * Peso: `/agenda` está en 179,4 / 180 kB. Este módulo solo trae `react`, `useConfirm` (ya está en todas las rutas con
 * sesión) y el copy liviano; los tipos de `lib/booking-fees-types` son `import type` (zod no entra). Lo importan
 * chunks diferidos (drawer, Recepción, Turnos, menú de Inicio), nunca el first load de la agenda (`[AUS-U1-8]`).
 */
import { useCallback, useMemo } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { feePromptConfirm } from "@/components/agenda/booking-drawer/fee-prompt-copy";
import type { ForceFlags } from "@/lib/booking-force-flags";
import type { FeeDecision, FeePrompt } from "@/lib/booking-fees-types";

export type { FeeDecision, FeePrompt };

/** Tope de vueltas de la pregunta en `closeWithFee` (la multa no cambia más de un par de veces mientras se contesta). */
export const MAX_FEE_PROMPTS = 3;

/** La respuesta al diálogo: `true` = «Cobrar»; `false` (incluye cerrar) = «No cobrar». */
export function feeDecisionOf(prompt: Pick<FeePrompt, "quoteCents">, charge: boolean): FeeDecision {
  return { decision: charge ? "charge" : "skip", quoteCents: prompt.quoteCents };
}

/** Pregunta con un `confirm` cualquiera (el de `useConfirm` en el hook; uno falso en los tests). */
export async function askFeeWith(
  confirm: (opts: ReturnType<typeof feePromptConfirm>) => Promise<boolean>,
  prompt: FeePrompt
): Promise<FeeDecision> {
  return feeDecisionOf(prompt, await confirm(feePromptConfirm(prompt)));
}

/** El `feePrompt` de un resultado de acción (`{ ok: false, feePrompt }`), o null. */
export function feePromptOf(r: unknown): FeePrompt | null {
  if (!r || typeof r !== "object") return null;
  const o = r as { ok?: unknown; feePrompt?: FeePrompt | null };
  return o.ok === false && o.feePrompt ? o.feePrompt : null;
}

/**
 * ¿Hay que preguntar? El `feePrompt` del resultado, salvo que ya se haya contestado esa MISMA multa (`sent`): eso es
 * un loop y el que llama lo muestra como `FEE_PROMPT_COPY.loop`. null = no hay pregunta (ok, otro error) o es loop.
 */
export function feePromptToAsk(r: unknown, sent?: FeeDecision | null): FeePrompt | null {
  const p = feePromptOf(r);
  if (!p) return null;
  if (sent && sent.quoteCents === p.quoteCents) return null;
  return p;
}

/** ¿El server volvió a preguntar la multa que ya se contestó? (`feePrompt` presente y `feePromptToAsk` null). */
export function isFeePromptLoop(r: unknown, sent?: FeeDecision | null): boolean {
  return feePromptOf(r) !== null && feePromptToAsk(r, sent) === null;
}

/** Suma la respuesta a los flags que ya se acumularon (sobreturno, choques…). Sin respuesta, los flags tal cual. */
export function withFee(force: ForceFlags, fee: FeeDecision | null | undefined): ForceFlags {
  return fee ? { ...force, fee } : force;
}

export type FeeCloseResult<O> = {
  /** El resultado del ÚLTIMO intento. */
  outcome: O;
  /** La respuesta que se mandó en ese intento (para el toast: `feeSuccessText`). */
  fee?: FeeDecision;
  /** No null = terminó con una pregunta sin contestar (loop o tope): mostrar `FEE_PROMPT_COPY.loop`. */
  unanswered: FeePrompt | null;
};

/**
 * El loop entero, fuera de cualquier transition: `attempt(fee)` es UN `save.run` (o una transition envuelta en una
 * promesa) que se resuelve ANTES de preguntar; `promptOf(outcome)` saca el `feePrompt` de lo que devolvió; `ask`
 * abre el diálogo. Pregunta solo entre intentos.
 */
export async function closeWithFee<O>(
  attempt: (fee: FeeDecision | undefined) => Promise<O>,
  promptOf: (outcome: O) => FeePrompt | null | undefined,
  ask: (prompt: FeePrompt) => Promise<FeeDecision>
): Promise<FeeCloseResult<O>> {
  let fee: FeeDecision | undefined;
  for (let i = 0; ; i++) {
    const outcome = await attempt(fee);
    const p = promptOf(outcome) ?? null;
    if (!p) return { outcome, fee, unanswered: null };
    if ((fee && fee.quoteCents === p.quoteCents) || i >= MAX_FEE_PROMPTS) return { outcome, fee, unanswered: p };
    fee = await ask(p);
  }
}

export type BookingClose = {
  /** Abre la pregunta (llamalo DESPUÉS de que `run` volvió). Cerrar = «No cobrar». */
  askFee(prompt: FeePrompt): Promise<FeeDecision>;
  /** `closeWithFee` con `askFee`. */
  close<O>(
    attempt: (fee: FeeDecision | undefined) => Promise<O>,
    promptOf: (outcome: O) => FeePrompt | null | undefined
  ): Promise<FeeCloseResult<O>>;
};

export function useBookingClose(): BookingClose {
  const confirm = useConfirm();
  const askFee = useCallback((prompt: FeePrompt) => askFeeWith(confirm, prompt), [confirm]);
  return useMemo(
    () => ({
      askFee,
      close: <O,>(
        attempt: (fee: FeeDecision | undefined) => Promise<O>,
        promptOf: (outcome: O) => FeePrompt | null | undefined
      ) => closeWithFee(attempt, promptOf, askFee),
    }),
    [askFee]
  );
}

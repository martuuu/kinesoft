import { formatARS } from "@/lib/format";
import type { FeeDecision, FeePrompt } from "@/lib/booking-fees-types";

/**
 * BC3 (C-AUS3, AUS-U1) · copy del CLIENTE de la pregunta del cargo por ausencia. La pregunta en sí («¿Cobrar cargo por
 * ausencia de $X?», la línea de la seña, «Cobrar» / «No cobrar») la arma el server (`feePromptOf` de
 * `lib/absence-fee-logic.ts`) y llega lista en `FeePrompt`: acá solo se pasa a las opciones de `useConfirm` y se suma
 * lo que dice el toast después. Puro y liviano (solo `formatARS`; los tipos de `lib/booking-fees-types` son `import
 * type`, así zod no entra): lo bajan el drawer, la vista Turnos y el menú de Inicio, todos en chunks diferidos.
 */
export const FEE_PROMPT_COPY = {
  /** El server volvió a preguntar con la MISMA multa que ya se contestó (no debería pasar): error, sin loop. */
  loop: "No pudimos registrar la respuesta del cargo. Probá de nuevo.",
  /** Descripción del toast de éxito cuando se contestó «Cobrar». */
  charged: (quoteCents: number) => `Se registró el cargo por ausencia de ${formatARS(quoteCents)}.`,
} as const;

/**
 * Opciones de `useConfirm` para la pregunta: aceptar = «Cobrar»; «No cobrar», Esc y el fondo resuelven `false`
 * (cerrar = «No cobrar», E7 / D-AUS-9). La línea de la seña va de mensaje solo si hay pagado de antemano.
 */
export function feePromptConfirm(p: Pick<FeePrompt, "title" | "line" | "chargeLabel" | "skipLabel">): {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel: string;
} {
  return {
    title: p.title,
    ...(p.line ? { message: p.line } : {}),
    confirmLabel: p.chargeLabel,
    cancelLabel: p.skipLabel,
  };
}

/**
 * Descripción del toast de éxito según lo que se contestó. Solo «Cobrar» dice algo (con la multa que se vio; lo que
 * queda por cobrar lo muestra la sección del cargo, porque la seña la recalcula el server). «No cobrar» o sin
 * pregunta: null (el toast de siempre).
 */
export function feeSuccessText(answered: { decision: FeeDecision } | null | undefined): string | null {
  if (!answered || answered.decision.decision !== "charge") return null;
  return FEE_PROMPT_COPY.charged(answered.decision.quoteCents);
}

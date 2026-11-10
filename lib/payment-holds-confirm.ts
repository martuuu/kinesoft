/**
 * CF5-UIB (§32, MON-W3; D-CF5-9 «avisar y anular») · lógica PURA del aviso previo al bloquear con reservas online que
 * se están pagando (reservas del turnero en la pasarela de Mercado Pago). La comparten los tres caminos que pueden
 * tapar una reserva así:
 *   - «Bloquear horario» del modal de turno (`createTimeBlock`, `block-mode.tsx`);
 *   - el candado del día (`previewDayLock` / `applyDayLock`, `day-lock-dialog.tsx`): ahí no hay `needsHoldConfirm`,
 *     el preview marca cada fila con `paymentHold` y la decisión (mantener / cancelar) es la confirmación;
 *   - las excepciones de Configuración (`upsertException` / `deleteException`, `exceptions-editor.tsx`).
 *
 * Decisión de Martin (10-nov): «enviar un mensaje Toast o de aviso PREVIO a la confirmación» y anularlas. Antes de CF5
 * el bloqueo se creaba igual y la reserva quedaba viva adentro de un horario bloqueado: el paciente pagaba y el turno
 * caía en un hueco que el profesional había cerrado (F7 del diseño MON). Contrato del server (handoffs CF5-BLK/EXC):
 * primer envío con `cancelPaymentHolds: false` → si hay reservas, `{ ok:false, needsHoldConfirm:true, error,
 * paymentHolds }` y NO se escribió nada → «Bloquear igual» reenvía el MISMO payload con `true`.
 *
 * Sin React ni server: lo importan componentes que ya van en chunks diferidos (el modal de turno y el diálogo del
 * candado son `next/dynamic` en `/agenda`, que está en ~179/180 kB). `HOLDS_COPY` vive en `online-payments-copy.ts`,
 * que la card de la agenda ya trae en el first-load: importarlo acá no suma bytes nuevos.
 */
import { HOLDS_COPY } from "@/lib/online-payments-copy";
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import type { PaymentHoldKind } from "@/lib/slot-holds-logic";

export { HOLDS_COPY };

/**
 * Rótulo de la fila (canal NO cromático, AGENTS §5: texto en un chip, no solo color). Lo pidió el orquestador literal:
 * «Pagándose online · se anula» / «Pago en proceso · no se puede anular».
 */
export const PAYMENT_HOLD_LABEL: Record<PaymentHoldKind, string> = {
  cancellable: "Pagándose online · se anula",
  "in-flight": "Pago en proceso · no se puede anular",
};

/** `title` del chip: el porqué, para quien pasa el mouse o usa lector de pantalla. */
export const PAYMENT_HOLD_HINT: Record<PaymentHoldKind, string> = {
  cancellable:
    "Reserva online que el paciente está pagando: al bloquear se anula y el paciente ve «El profesional bloqueó ese horario».",
  "in-flight":
    "El pago ya está en proceso en Mercado Pago: no se puede anular. Si se acredita, no se asigna turno y te avisamos para reintegrarlo.",
};

/** Una reserva como la mandan los dos contratos: `PaymentHoldBooking` (`paymentHold`) o `ExceptionPaymentHold` (`kind`). */
export type HoldRowInput = {
  id: string;
  scheduledFor: string;
  paymentHold?: PaymentHoldKind | null;
  kind?: PaymentHoldKind;
  patientName?: string | null;
};

export type HoldLine = { id: string; when: string; patient: string | null; kind: PaymentHoldKind; label: string };

/** La respuesta «hay reservas, no se escribió nada» (createTimeBlock, upsertException, deleteException). */
export type HoldConfirmResult = {
  ok: false;
  error: string;
  needsHoldConfirm: true;
  paymentHolds: { count: number; inFlight: number; bookings: readonly HoldRowInput[] };
};

/** Lo que pinta el aviso. */
export type HoldPrompt = {
  title: string;
  /** El copy del server (`HOLDS_COPY.warn` + `HOLDS_COPY.inFlight`): es el que firmó Martin, no se rearma acá. */
  message: string;
  count: number;
  inFlight: number;
  lines: HoldLine[];
  /** Cuántas quedaron fuera del detalle (el server manda hasta `AFFECTED_LIST_LIMIT`). */
  overflow: number;
};

export function isHoldConfirm(r: unknown): r is HoldConfirmResult {
  return (
    !!r &&
    typeof r === "object" &&
    (r as { ok?: unknown }).ok === false &&
    (r as { needsHoldConfirm?: unknown }).needsHoldConfirm === true &&
    typeof (r as { paymentHolds?: unknown }).paymentHolds === "object"
  );
}

const DOW_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/**
 * Filas del aviso, por hora. Hora AR armada desde los minutos (no `Intl` con `hour12:false`, que puede dar «24:00» a la
 * medianoche, ver `arHour`); con reservas de más de un día AR, el día adelante («mar 09/03 · 10:00»).
 */
export function holdLines(bookings: readonly HoldRowInput[]): HoldLine[] {
  const days = new Set(bookings.map((b) => toARDateKey(b.scheduledFor)));
  return [...bookings]
    .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor))
    .map((b) => {
      const kind: PaymentHoldKind = b.paymentHold ?? b.kind ?? "cancellable";
      const time = hhmm(toARMinutes(b.scheduledFor));
      const [, mm, dd] = toARDateKey(b.scheduledFor).split("-");
      return {
        id: b.id,
        when: days.size > 1 ? `${DOW_SHORT[toARDow(b.scheduledFor)]} ${dd}/${mm} · ${time}` : time,
        patient: b.patientName?.trim() || null,
        kind,
        label: PAYMENT_HOLD_LABEL[kind],
      };
    });
}

export function holdsPromptTitle(count: number): string {
  return count === 1 ? "Hay 1 reserva online pagándose" : `Hay ${count} reservas online pagándose`;
}

export function holdPromptOf(r: HoldConfirmResult): HoldPrompt {
  const { count, inFlight, bookings } = r.paymentHolds;
  return {
    title: holdsPromptTitle(count),
    message: r.error,
    count,
    inFlight,
    lines: holdLines(bookings),
    overflow: Math.max(0, count - bookings.length),
  };
}

/**
 * Texto plano del aviso para un `useConfirm` (borrar una excepción: el confirm solo acepta un string). Lleva el copy
 * del server y las horas con su estado: «10:00 (se anula), 11:30 (pago en proceso)».
 */
export function holdPromptText(p: HoldPrompt): string {
  if (p.lines.length === 0) return p.message;
  const list = p.lines
    .map((l) => `${l.when} (${l.kind === "in-flight" ? "pago en proceso" : "se anula"})`)
    .join(", ");
  const more = p.overflow > 0 ? ` y ${p.overflow} más` : "";
  return `${p.message} Horarios: ${list}${more}.`;
}

/**
 * Toast del resultado (`HOLDS_COPY.done(n)`): solo si se anuló alguna. Las de pago en curso no se anularon: el aviso
 * previo ya lo dijo y, si el pago entra, llega la notificación para reintegrarlo; repetirlo acá sería ruido.
 */
export function holdsDoneToast(holds: { cancelled: number; inFlight: number } | null | undefined): string | null {
  return holds && holds.cancelled > 0 ? HOLDS_COPY.done(holds.cancelled) : null;
}

/**
 * Confirmación en dos pasos, el contrato de BLK/EXC en una función que se puede probar sin DOM:
 *   1. `send(false)`;
 *   2. si vuelve `needsHoldConfirm`, `ask(prompt)` (el aviso con la lista y «Bloquear igual»);
 *   3. «Bloquear igual» → `send(true)` con el MISMO payload (lo cierra el caller); cancelar → `null` y NO se escribe
 *      nada más (la primera llamada tampoco escribió).
 * El `null` es el «cancelado a mitad de camino» de `useSaveAction`: sin toast ni error.
 */
export async function confirmPaymentHolds<R>(
  send: (cancelPaymentHolds: boolean) => Promise<R>,
  ask: (prompt: HoldPrompt) => Promise<boolean>
): Promise<R | null> {
  const first = await send(false);
  if (!isHoldConfirm(first)) return first;
  if (!(await ask(holdPromptOf(first)))) return null;
  return send(true);
}

/**
 * Candado del día: el preview marca cada fila con `paymentHold`; esta nota va arriba de «Mantener / Cancelar» porque
 * `applyDayLock` anula las `cancellable` SIEMPRE (también con «Mantener»). Mismo copy que el aviso de los otros dos
 * caminos. null = no hay reservas en pasarela.
 */
export function dayLockHoldsNote(affected: readonly { paymentHold?: PaymentHoldKind | null }[]): string | null {
  const cancellable = affected.filter((a) => a.paymentHold === "cancellable").length;
  const inFlight = affected.filter((a) => a.paymentHold === "in-flight").length;
  const parts = [cancellable > 0 ? HOLDS_COPY.warn(cancellable) : null, inFlight > 0 ? HOLDS_COPY.inFlight(inFlight) : null];
  const out = parts.filter(Boolean).join(" ");
  return out || null;
}

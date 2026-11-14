"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { formatARS } from "@/lib/format";
import type { PatientFeeDue } from "@/lib/booking-fees-types";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { askFeeWith, closeWithFee, feeDecisionOf, feePromptOf, type FeeDecision, type FeePrompt } from "@/hooks/use-booking-close";
import { FEE_PROMPT_COPY } from "@/components/agenda/booking-drawer/fee-prompt-copy";
import type { FeeCollectModalProps } from "@/components/billing/fee-collect-modal";

/**
 * BC3 W3 · AUS-U2 (C-AUS9; `wip-20/bc-design-aus.md`) · chip «Debe $X» de Recepción (modo Recepción de /agenda) y de
 * /sala (escritorio, cara «Lista y panel»), y el modal de cobro del cargo por ausencia en un chunk diferido.
 *
 * - **Fuera de la grilla de /agenda** (C-AUS9, `[AUS-U2-3]`): lo importan solo `reception-view.tsx` (que ya baja en su
 *   propio chunk, `dynamic` en `agenda-client.tsx`) y `desk-list.tsx`. Ningún archivo de la grilla lo importa.
 * - **Datos:** `getPatientFeeDues(patientIds)` con `import()` (la referencia a la action baja con el primer pedido, no
 *   en el chunk de la vista; tampoco arrastra `lib/session` a los render tests de Recepción y /sala) (1 sentencia, ≤ 200 pacientes, solo los que deben; el server recorta por
 *   rol: quien cobra todo ve todo, el profesional lo suyo, sin cobro nada). Se pide al montar y cada vez que cambia la
 *   lista de filas (el realtime del turno que emiten cobrar / perdonar / el webhook re-lista las filas), coalescido: si ya
 *   hay un pedido en vuelo se repite UNA vez al terminar.
 * - **Copy:** el rótulo va LITERAL y no como `BOOKING_FEE_COPY.dueChip`: importar `lib/booking-fees-types` en el cliente
 *   arrastra `zod` al chunk (mismo criterio que `DESK_SEND_LINK_LABEL`, TP-ZF3). `[AUS-U2-1]` fija que sean iguales.
 * - **Modal:** `import()` a mano (no `next/dynamic`): no hay SSR que ganar y los render tests de las caras no tienen que
 *   arrastrar las actions del cobro. Se precarga al apoyar el puntero sobre el chip.
 * - PHI (C-AUS8): el chip no nombra servicio, profesional ni diagnóstico; solo el monto.
 * - Al final, «Ausente» con la pregunta del cargo (C-AUS3) para las dos superficies (`useReceptionFeeAsk`,
 *   `receptionActionWithFee`): viven acá y no en `reception-collect.ts` para que /sala no arrastre lo del copago.
 */

/** «Debe $ 3.000». Igual a `BOOKING_FEE_COPY.dueChip` (`[AUS-U2-1]`). */
export function feeDueChipLabel(owedCents: number): string {
  return `Debe ${formatARS(owedCents)}`;
}

/** Tope de pacientes por pedido (= `PATIENT_FEE_DUES_MAX` del server; literal por lo mismo que el rótulo). */
export const FEE_DUES_MAX_PATIENTS = 200;

/** Los pacientes de las filas, sin invitados ni repetidos, ordenados (clave estable) y con el tope del server. */
export function feeDuePatientIds(rows: ReadonlyArray<{ patientId: string | null }>): string[] {
  const set = new Set<string>();
  for (const r of rows) if (r.patientId) set.add(r.patientId);
  return Array.from(set).sort().slice(0, FEE_DUES_MAX_PATIENTS);
}

export type FeeDue = Pick<PatientFeeDue, "owedCents" | "count">;
export type FeeDueMap = ReadonlyMap<string, FeeDue>;
const EMPTY: FeeDueMap = new Map();

/** La deuda de un paciente para la fila, o null (sin paciente, sin deuda o menos de $1). */
export function feeDueOf(dues: FeeDueMap, patientId: string | null): FeeDue | null {
  if (!patientId) return null;
  const d = dues.get(patientId);
  return d && d.owedCents > 0 ? d : null;
}

/**
 * Lo que debe cada paciente de las filas. `enabled` = el viewer cobra algo (Recepción: `collect != null`; Sala:
 * `viewer.canCollect`): sin cobro no se pide nada. `rows` se compara por identidad: una lista nueva (re-listado por el
 * realtime o por una acción) vuelve a pedir. Una falla de red deja lo que había (es un aviso, no un dato de caja).
 */
export function useFeeDues(rows: ReadonlyArray<{ patientId: string | null }>, enabled: boolean): { dues: FeeDueMap; refresh: () => void } {
  const [dues, setDues] = useState<FeeDueMap>(EMPTY);
  const ids = useMemo(() => (enabled ? feeDuePatientIds(rows) : []), [rows, enabled]);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const fetching = useRef(false);
  const dirty = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    if (fetching.current) {
      dirty.current = true;
      return;
    }
    fetching.current = true;
    void (async () => {
      try {
        do {
          dirty.current = false;
          const want = idsRef.current;
          if (want.length === 0) {
            if (alive.current) setDues(EMPTY);
            continue;
          }
          const { getPatientFeeDues } = await import("@/lib/booking-fees");
          const r = await getPatientFeeDues(want);
          if (!alive.current) return;
          if (r.ok) setDues(new Map(r.data.map((d) => [d.patientId, { owedCents: d.owedCents, count: d.count }])));
        } while (dirty.current);
      } catch {
        // Sin red: queda lo que había; el próximo re-listado lo vuelve a intentar.
      } finally {
        fetching.current = false;
      }
    })();
  }, []);

  useEffect(() => {
    refresh();
  }, [rows, ids.length, refresh]);

  return { dues: enabled ? dues : EMPTY, refresh };
}

/**
 * El chip. Es un botón (abre el cobro) solo si `onOpen` viene: quien no cobra esa fila igual ve que debe, sin acción.
 * `className` lo pone cada superficie (Recepción `rcp-fee`, Sala `dl-fee`); los estilos viven en su CSS.
 */
export function FeeDueChip({
  due,
  patientName,
  onOpen,
  className,
}: {
  due: FeeDue;
  patientName: string;
  onOpen?: (() => void) | null;
  className: string;
}) {
  const label = feeDueChipLabel(due.owedCents);
  const aria = `${patientName} debe ${formatARS(due.owedCents)} por ${due.count === 1 ? "un cargo" : `${due.count} cargos`} por ausencia`;
  if (!onOpen) {
    return (
      <span className={className} data-fee-due="" title={aria}>
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={className}
      data-fee-due=""
      aria-label={`${aria}. Cobrar`}
      onPointerEnter={() => void loadFeeCollectModal().catch(() => {})}
      onFocus={() => void loadFeeCollectModal().catch(() => {})}
      onClick={onOpen}
    >
      {label}
    </button>
  );
}

let modalLoad: Promise<ComponentType<FeeCollectModalProps>> | undefined;
/** El modal de cobro, en su chunk. Si no baja, se olvida la promesa y se reintenta en el próximo clic. */
export function loadFeeCollectModal(): Promise<ComponentType<FeeCollectModalProps>> {
  modalLoad ??= import("@/components/billing/fee-collect-modal").then(
    (m) => m.FeeCollectModal,
    (err) => {
      modalLoad = undefined;
      throw err;
    }
  );
  return modalLoad;
}

export type FeeCollectTarget = { patientId: string; patientName: string };

/**
 * Monta el modal diferido cuando hay `target`. Mientras el chunk baja no se ve nada (es un clic: decenas de ms); si no
 * baja, `onClose` (el chip queda para reintentar). `key` por apertura: cada apertura arranca limpia.
 */
export function FeeCollectHost({
  target,
  onClose,
  onCollected,
}: {
  target: FeeCollectTarget | null;
  onClose: () => void;
  /** Se cobró al menos un cargo: la superficie vuelve a pedir las deudas. */
  onCollected: () => void;
}) {
  const [Modal, setModal] = useState<ComponentType<FeeCollectModalProps> | null>(null);
  const seq = useRef(0);
  const [openKey, setOpenKey] = useState(0);
  const targetId = target?.patientId ?? null;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!targetId) return;
    seq.current += 1;
    setOpenKey(seq.current);
    let live = true;
    loadFeeCollectModal().then(
      (C) => {
        if (live) setModal(() => C);
      },
      () => {
        if (live) onCloseRef.current();
      }
    );
    return () => {
      live = false;
    };
  }, [targetId]);
  if (!Modal || !target) return null;
  return <Modal key={openKey} patientId={target.patientId} patientName={target.patientName} onClose={onClose} onCollected={onCollected} />;
}

// ── BC3 · AUS-U2 (C-AUS3): «Ausente» desde Recepción y Sala con la pregunta del cargo ─────────────────────────────────

type ConfirmFn = ReturnType<typeof useConfirm>;

/**
 * La pregunta del cargo para Recepción y Sala: `askFeeWith` del hook de AUS-U1 (`hooks/use-booking-close.ts`) con el
 * `useConfirm` del layout. Sin `ConfirmProvider` (solo pasa en render tests que montan la vista suelta) contesta
 * «No cobrar», que es lo mismo que cerrar el diálogo (D-AUS-9): nunca cobra sin que alguien lo confirme.
 *
 * Por qué no `useBookingClose()` directo: tira sin provider y Recepción y /sala se montan sueltas en ~13 render tests
 * que no lo mockean (AUS-U2-H1, handoff al integrador W3). La lógica del loop es la MISMA (`closeWithFee`).
 */
export function useReceptionFeeAsk(): (prompt: FeePrompt) => Promise<FeeDecision> {
  let confirm: ConfirmFn | null;
  try {
    // `useConfirm` es un solo `useContext` que tira si no hay provider: el orden de hooks es el mismo con y sin provider
    // (AUS-U2-H1: el arreglo de fondo es un `useOptionalConfirm` en `components/ui/confirm-dialog.tsx`, ZF2).
    // eslint-disable-next-line react-hooks/rules-of-hooks
    confirm = useConfirm();
  } catch {
    confirm = null;
  }
  return useCallback((prompt: FeePrompt) => (confirm ? askFeeWith(confirm, prompt) : Promise.resolve(feeDecisionOf(prompt, false))), [confirm]);
}

type ReceptionResult = { ok: boolean; error?: string; feePrompt?: FeePrompt | null };

/**
 * Corre una acción de Recepción (`markReceptionAction`) con la pregunta del cargo (C-AUS3, molde `retryWithForce`):
 * primero SIN `fee`; si vuelve `feePrompt` (0 filas: el `updatedAt` sigue valiendo) pregunta DESPUÉS de que la llamada
 * volvió y reenvía la MISMA acción con `{ fee }`. Otra multa → pregunta de nuevo; la misma ya contestada o el tope →
 * `{ ok: false, error: FEE_PROMPT_COPY.loop }` (nunca loop). Devuelve el último resultado y lo que se contestó.
 */
export async function receptionActionWithFee<R extends ReceptionResult>(
  call: (extra: { fee: FeeDecision } | undefined) => Promise<R>,
  ask: (prompt: FeePrompt) => Promise<FeeDecision>
): Promise<{ res: R | { ok: false; error: string }; fee: FeeDecision | undefined }> {
  const r = await closeWithFee((fee) => call(fee ? { fee } : undefined), (o) => feePromptOf(o), ask);
  if (r.unanswered) return { res: { ok: false, error: FEE_PROMPT_COPY.loop }, fee: r.fee };
  return { res: r.outcome, fee: r.fee };
}

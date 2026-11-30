"use client";

import { useEffect, useRef } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { hideCancelledBookingFromAgenda } from "@/lib/agenda-hide-actions";
import type { BookingDTO } from "../agenda-utils";

/** Copy de la confirmación y del resultado (acá y no en el first load: solo hace falta al tocar la X). */
export const HIDE_RUN_COPY = {
  confirmTitle: "No mostrar en la agenda",
  confirmMessage: "¿Ocultar este turno cancelado de la agenda? Lo seguís viendo en la ficha del paciente.",
  confirmLabel: "Ocultar",
  done: "Listo, ya no aparece en la agenda.",
  errorTitle: "No se pudo ocultar el turno",
} as const;

/**
 * [HF-HIDE] Lo que pasa al tocar la X «No mostrar», en un chunk APARTE del first load de /agenda (`next/dynamic` con SSR
 * en `AgendaClient`, precargado en idle): la confirmación, `useSaveAction` (arrastra el step-up y la red de errores) y la
 * action. La agenda está a < 1 kB del tope de 180: en el first load quedan solo el contexto y el botón
 * (`hide-cancelled.tsx`).
 *
 * Se monta con el turno tocado y corre UNA vez (el ref frena el doble efecto del StrictMode de dev):
 *   1. `useConfirm` ANTES de `save.run` (CF5-E2E2: un diálogo adentro de la transition se cuelga). «Cancelar» → nada.
 *   2. Confirmado → `onConfirmed()`: el caller marca el turno como cambio PROPIO (su eco en el realtime no titila).
 *   3. `save.run` con la action: OK → toast corto «Listo, ya no aparece en la agenda.» y el turno sale con el árbol nuevo
 *      de /agenda (la action revalida); rechazo o error → el toast del hook y el turno sigue ahí.
 *   4. `onDone()` siempre: el caller desmonta y la X queda lista para otro turno.
 */
export default function HideCancelledRun({
  booking,
  onConfirmed,
  onDone,
}: {
  booking: BookingDTO;
  onConfirmed: () => void;
  onDone: () => void;
}) {
  const confirm = useConfirm();
  const save = useSaveAction();
  const started = useRef(false);
  const cb = useRef({ onConfirmed, onDone });
  cb.current = { onConfirmed, onDone };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const ok = await confirm({
          title: HIDE_RUN_COPY.confirmTitle,
          message: HIDE_RUN_COPY.confirmMessage,
          confirmLabel: HIDE_RUN_COPY.confirmLabel,
        });
        if (!ok) return;
        cb.current.onConfirmed();
        await save.run(
          () => hideCancelledBookingFromAgenda({ bookingId: booking.id, expectedUpdatedAt: booking.updatedAt }),
          { key: `hide:${booking.id}`, success: HIDE_RUN_COPY.done, errorTitle: HIDE_RUN_COPY.errorTitle }
        );
      } finally {
        cb.current.onDone();
      }
    })();
    // Una corrida por montaje (el caller lo monta con `key` = id del turno).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

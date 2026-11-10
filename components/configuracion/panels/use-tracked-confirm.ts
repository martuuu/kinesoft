"use client";

import { useCallback, useState } from "react";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";

/**
 * CF5-U · `useConfirm` que además dice si el diálogo está abierto (`confirming`).
 *
 * REGLA (CF5 H-E2E2-2 / FR-1 / FR-2): se confirma ANTES de `save.run`, nunca adentro de su `fn`. En el React canary de
 * Next 14.2 un `setState` hecho antes del primer `await` de una transition async (la `fn` del `run`, o un
 * `<form action>` async) se pinta recién cuando la transition termina; si esa transition espera la respuesta del
 * diálogo, el diálogo no aparece nunca y el botón queda en «Desconectando…». Por eso los tres flujos de desconectar
 * (Mercado Pago propio y del consultorio, WhatsApp) confirman primero con este `confirm` y después llaman a la función
 * exportada con `confirm: async () => true`. Lo vigila `tests/unit/cf5-confirm-before-await.test.ts`.
 *
 * `confirming` quedó de cuando la confirmación vivía adentro del `run` (el botón decía «Desconectando…» detrás del
 * diálogo); hoy ya no se solapa con `isBusy("disconnect")`, pero no molesta.
 */
export function useTrackedConfirm(): [(o: ConfirmOptions) => Promise<boolean>, boolean] {
  const ask = useConfirm();
  const [confirming, setConfirming] = useState(false);
  const confirm = useCallback(
    async (o: ConfirmOptions) => {
      setConfirming(true);
      try {
        return await ask(o);
      } finally {
        setConfirming(false);
      }
    },
    [ask]
  );
  return [confirm, confirming];
}

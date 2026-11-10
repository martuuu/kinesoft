"use client";

import { useCallback, useState } from "react";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";

/**
 * CF5-U · `useConfirm` que además dice si el diálogo está abierto. Los flujos de desconectar (Mercado Pago propio y del
 * consultorio, WhatsApp) confirman ADENTRO de la función exportada que corre en `save.run` (el test llama a esa misma
 * función): sin esto, el botón decía «Desconectando…» detrás del diálogo, antes de que el usuario confirmara.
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

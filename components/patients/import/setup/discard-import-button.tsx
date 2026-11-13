"use client";

/**
 * BC1 · IMP-UI1: «Descartar» el borrador abierto (solo DRAFT: el server rechaza el resto con «Esta importación ya se
 * cerró»). Libera el «una importación abierta por consultorio» para subir otro archivo.
 *
 * - `useConfirm` ANTES de `save.run` (ratchet `cf5-confirm-before-await`): un diálogo abierto adentro de la transition
 *   se cuelga en el React canary de Next.
 * - Toast al terminar (diseño §1d: eliminar/descartar → toast) y la página se vuelve a pedir: `discardPatientImport` no
 *   revalida, y sin lote abierto la página server pinta la zona de subida.
 */
import { useRouter } from "next/navigation";
import { discardPatientImport } from "@/lib/patient-import";
import { IMPORT_COPY } from "@/lib/patient-import/copy";
import { useSaveAction } from "@/hooks/use-save-action";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { SETUP_COPY } from "./setup-copy";

const DISCARD_KEY = "discard";

export function DiscardImportButton({ batchId, disabled }: { batchId: string; disabled?: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const save = useSaveAction();

  const onDiscard = async () => {
    if (save.busy) return;
    const ok = await confirm({
      title: IMPORT_COPY.discardCta,
      message: IMPORT_COPY.discardConfirm,
      confirmLabel: SETUP_COPY.discardConfirmCta,
      tone: "danger",
    });
    if (!ok) return;
    const out = await save.run(() => discardPatientImport(batchId), {
      key: DISCARD_KEY,
      success: IMPORT_COPY.discarded,
    });
    // refresh-ok: `discardPatientImport` no revalida; sin lote abierto la página server pinta la zona de subida.
    if (out.kind === "ok") router.refresh();
  };

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={() => void onDiscard()}
      disabled={disabled}
      busy={save.isBusy(DISCARD_KEY)}
      busyText={SETUP_COPY.discarding}
    >
      {SETUP_COPY.discard}
    </Button>
  );
}

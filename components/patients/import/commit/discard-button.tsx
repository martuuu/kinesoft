"use client";

/**
 * BC1 · IMP-UI2b: «Descartar importación» (solo en borrador: `discardPatientImport` rechaza el resto). Nada se guardó
 * en Pacientes todavía; libera el «un lote abierto por consultorio» y vuelve a la subida para empezar con otro archivo.
 * `useConfirm` ANTES de `save.run` (CF5-ZF6). Toast al terminar (descartar es como eliminar: diseño §1d).
 */
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { discardPatientImport } from "@/lib/patient-import";
import { IMPORT_COPY } from "@/lib/patient-import/copy";
import { useImportCommit } from "./commit-provider";

export function DiscardImportButton() {
  const { batchId, save } = useImportCommit();
  const confirm = useConfirm();

  async function discard() {
    if (save.busy) return;
    const ok = await confirm({
      title: IMPORT_COPY.discardCta,
      message: IMPORT_COPY.discardConfirm,
      confirmLabel: IMPORT_COPY.discardCta,
      tone: "danger",
    });
    if (!ok) return;
    // Alta que navega (diseño §1d): el toast sobrevive a la navegación. La subida no tiene el lote en caché.
    // GA · LOAD-PAC2: con `navigateTo` (solo con `ok`), «Descartando…» sigue hasta que se pinta la subida.
    await save.run(() => discardPatientImport(batchId), {
      key: "discard",
      success: IMPORT_COPY.discarded,
      navigateTo: () => "/pacientes/importar",
    });
  }

  return (
    <Button
      variant="ghost"
      disabled={save.busy}
      busy={save.isBusy("discard")}
      busyText="Descartando…"
      onClick={() => void discard()}
    >
      {IMPORT_COPY.discardCta}
    </Button>
  );
}

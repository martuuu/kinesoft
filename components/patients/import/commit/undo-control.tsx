"use client";

/**
 * BC1 · IMP-UI2b · C-IMP6: «Deshacer importación» por tramos (`undoPatientImportChunk`, 500 pacientes por llamada).
 *
 * - `useConfirm` ANTES de `save.run` (CF5-ZF6) con el texto de `IMPORT_UNDO_COPY.confirmBody`: archiva los que nadie
 *   tocó, mantiene el resto y NO revierte los «Completar vacíos». «Retomar» (lote en UNDOING, se recargó a mitad) no
 *   vuelve a preguntar: ya se confirmó.
 * - El loop (`runUndoLoop`) sigue hasta `done: true`; el total de pacientes no se conoce de antemano (el DTO todavía no
 *   lo trae), así que el avance es un contador de revisados sobre una franja indeterminada.
 * - Al terminar, toast con `IMPORT_UNDO_COPY.done(archivados, mantenidos)` y la página se pinta en «Import deshecho»
 *   con los motivos. La action revalida `/pacientes` y esta ruta al cerrar; el refresh cubre también el error a mitad.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { undoPatientImportChunk } from "@/lib/patient-import-undo";
import { IMPORT_UNDO_COPY } from "@/lib/patient-import/copy";
import { COMMIT_COPY } from "./commit-copy";
import { runUndoLoop, type UndoLoopOutcome } from "./commit-logic";
import { useImportCommit } from "./commit-provider";
import { Progress } from "./confirm-bar";
import s from "./commit.module.css";

export function UndoControl({ resume = false }: { resume?: boolean }) {
  const { batchId, save, refresh } = useImportCommit();
  const confirm = useConfirm();
  const [reviewed, setReviewed] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const running = save.isBusy("undo");

  async function start() {
    if (save.busy) return;
    // CF5-ZF6: confirmar ANTES de `save.run`.
    if (!resume) {
      const ok = await confirm({
        title: IMPORT_UNDO_COPY.confirmTitle,
        message: IMPORT_UNDO_COPY.confirmBody,
        confirmLabel: IMPORT_UNDO_COPY.confirmCta,
        tone: "danger",
      });
      if (!ok) return;
    }
    setReviewed(0);
    await save.run<UndoLoopOutcome>(
      async () => {
        const out = await runUndoLoop({
          batchId,
          undo: undoPatientImportChunk,
          onProgress: setReviewed,
          cancelled: () => !mounted.current,
        });
        if (out.kind === "paused") return null;
        refresh();
        return out.kind === "error" ? { ok: false as const, error: out.error } : { ok: true as const, data: out };
      },
      {
        key: "undo",
        errorTo: "inline",
        success: (o) => (o.kind === "done" ? IMPORT_UNDO_COPY.done(o.archived, o.kept) : null),
      },
    );
  }

  return (
    <div className={s.undoControl}>
      {running ? <Progress pct={null} label={COMMIT_COPY.undoProgress(reviewed)} /> : null}
      {save.error ? (
        <p role="alert" className={s.error}>
          {save.error}
        </p>
      ) : null}
      <Button
        variant={resume ? "primary" : "ghost"}
        className={resume ? undefined : s.dangerButton}
        // Apagado también mientras se guarda otra cosa de la página (revisión W3: igual que «Importar»; antes el clic
        // abría el diálogo y después `save.run` lo salteaba en silencio).
        disabled={save.busy && !running}
        busy={running}
        busyText={IMPORT_UNDO_COPY.undoing}
        onClick={() => void start()}
      >
        {resume ? COMMIT_COPY.undoResumeCta : IMPORT_UNDO_COPY.cta}
      </Button>
    </div>
  );
}

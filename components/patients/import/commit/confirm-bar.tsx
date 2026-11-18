"use client";

/**
 * BC1 · IMP-UI2b · §B.7 / C-IMP5: «Importar pacientes» por tramos, con barra de progreso.
 *
 * - Borrador: `useConfirm` ANTES de `save.run` (CF5-ZF6: un diálogo adentro de la transition se cuelga), después
 *   `prepareImportInsurers` y el loop de `commitPatientImportChunk` (`runCommitLoop`, puro y probado).
 * - Bloqueado con el motivo a la vista si hay conflictos sin decidir o falta el mapeo (C-IMP4: «Un conflicto sin decidir
 *   bloquea confirmar»); el server lo rechaza igual.
 * - Frena en NEEDS_REVIEW: alguien cargó ese DNI o la ficha cambió mientras importaba. Lleva a la página sin `?tab=`, que
 *   abre la pestaña de esos casos (`defaultPreviewTab`).
 * - Retomable: si se recarga a mitad, el lote queda COMMITTING y esta barra dice «Retomar» (IMP-UNDO-3: un lote
 *   trabado ocupa el único «lote abierto» del consultorio). Repetir un tramo es seguro: no duplica.
 * - Si el usuario se va de la página, el loop corta entre tramos (no sigue escribiendo sin nadie mirando); se retoma.
 * - CF6d · C-QF-IMP8: lo que promete sale de las DECISIONES (`summary.ready`): «No importar» y «Ya importados» no
 *   suman a «nuevos» y se nombran aparte («X no se importan»).
 *
 * Todo el loop corre adentro de UN `save.run`: el botón dice «Importando…» desde el clic, los demás controles de la
 * página se apagan (`save.busy` compartido) y el `router.refresh()` del final queda dentro de la transition.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { IconAlert } from "@/components/ui/icons";
import { commitPatientImportChunk, prepareImportInsurers } from "@/lib/patient-import-commit";
import type { CommitChunkResult } from "@/lib/patient-import-commit-types";
import { IMPORT_COPY, IMPORT_INSURER_COPY, IMPORT_UNDO_COPY } from "@/lib/patient-import/copy";
import type { ImportReadyCounts } from "@/lib/patient-import/ready-counts";
import { COMMIT_COPY } from "./commit-copy";
import { batchHref, commitProgress, runCommitLoop, type ConfirmBlocker, type CommitLoopOutcome } from "./commit-logic";
import { useImportCommit } from "./commit-provider";
import s from "./commit.module.css";

export function ConfirmBar({
  status,
  blocker,
  totalUnits,
  ready,
  needsReviewUnits,
}: {
  status: "DRAFT" | "COMMITTING";
  blocker: ConfirmBlocker;
  totalUnits: number;
  /**
   * CF6d · C-QF-IMP8: `readyBarCounts(summary)` (`summary.ready` del server). Mientras la página siga pasando
   * `readySummary(byKind)` (handoff «QF-UC → INT-W3») llega sin `notImported`/`prevImportedSkipped`: se leen como 0.
   */
  ready: Pick<ImportReadyCounts, "created" | "filled" | "reactivated" | "conflicts"> &
    Partial<Pick<ImportReadyCounts, "notImported" | "prevImportedSkipped">>;
  /** COMMITTING: unidades frenadas (si el DTO lo trae; si no, `null` y la barra solo ofrece «Retomar»). */
  needsReviewUnits: number | null;
}) {
  const { batchId, save, version, refresh } = useImportCommit();
  const confirm = useConfirm();
  const toast = useToast();
  const router = useRouter();
  const [last, setLast] = useState<CommitChunkResult | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const running = save.isBusy("commit");
  const blocked = status === "DRAFT" && blocker !== null;
  const progress = commitProgress(totalUnits, last);

  async function start() {
    if (blocked || save.busy) return;
    // CF5-ZF6: el diálogo va ANTES de `save.run` (adentro de la transition async quedaría colgado).
    if (status === "DRAFT") {
      const ok = await confirm({
        title: COMMIT_COPY.confirmTitle,
        message: COMMIT_COPY.confirmBody,
        confirmLabel: COMMIT_COPY.confirmCta,
      });
      if (!ok) return;
    }
    setLast(null);
    await save.run<CommitLoopOutcome>(
      async () => {
        const out = await runCommitLoop({
          batchId,
          version: version(),
          fromDraft: status === "DRAFT",
          prepare: prepareImportInsurers,
          chunk: commitPatientImportChunk,
          onChunk: setLast,
          cancelled: () => !mounted.current,
        });
        if (out.insurersCreated > 0) toast.warning(IMPORT_INSURER_COPY.createdCopagoZero, { duration: 0 });
        if (out.kind === "paused") return null; // se fue de la página: sin aviso, se retoma con «Retomar»
        // Pase lo que pase el lote cambió (DRAFT → COMMITTING ya en el primer tramo): la página se vuelve a pintar.
        if (out.kind === "review") router.replace(batchHref(batchId), { scroll: false });
        refresh();
        return out.kind === "error" ? { ok: false as const, error: out.error } : { ok: true as const, data: out };
      },
      {
        key: "commit",
        errorTo: "inline",
        success: (o) =>
          o.kind === "committed"
            ? { title: COMMIT_COPY.committedToast, description: IMPORT_UNDO_COPY.windowLeft(7) }
            : null,
      },
    );
  }

  const reviewPending = status === "COMMITTING" && needsReviewUnits !== null && needsReviewUnits > 0;

  return (
    <div className={s.confirmBar} data-state={running ? "running" : blocked ? "blocked" : "ready"}>
      <div className={s.confirmText} aria-live="polite">
        {running ? (
          <Progress pct={progress.pct} label={last ? COMMIT_COPY.commitProgress(progress.done, progress.total) : COMMIT_COPY.preparing} />
        ) : blocked ? (
          <p className={s.blocker}>
            <IconAlert size={16} />
            <span>
              {blocker.reason}
              {blocker.tab ? (
                <>
                  {" "}
                  <Link href={batchHref(batchId, blocker.tab)} className={s.inlineLink} scroll={false}>
                    {COMMIT_COPY.seeConflicts}
                  </Link>
                </>
              ) : null}
            </span>
          </p>
        ) : status === "COMMITTING" ? (
          <p className={s.confirmLine}>
            <strong>{reviewPending ? COMMIT_COPY.needsReviewTitle : COMMIT_COPY.resumeTitle}</strong>
            <span>{reviewPending ? COMMIT_COPY.needsReviewBody(needsReviewUnits ?? 0) : COMMIT_COPY.resumeBody}</span>
          </p>
        ) : (
          <p className={s.confirmLine}>
            <strong>
              {COMMIT_COPY.readyLine(
                ready.created,
                ready.filled,
                ready.reactivated,
                ready.conflicts,
                // «No importar» del usuario + «Ya importados» que propuso el sistema: los dos quedan afuera.
                (ready.notImported ?? 0) + (ready.prevImportedSkipped ?? 0),
              )}
            </strong>
            <span className={s.confirmHint}>{COMMIT_COPY.readyHint}</span>
          </p>
        )}
        {save.error ? (
          <p role="alert" className={s.error}>
            {save.error}
          </p>
        ) : null}
      </div>
      <Button
        variant="lime"
        className={s.confirmButton}
        // Apagado también mientras se guarda otra cosa de la página (asignación, obra social): la compuerta es una sola.
        disabled={blocked || save.busy}
        busy={running}
        busyText={IMPORT_COPY.confirming}
        onClick={() => void start()}
      >
        {status === "DRAFT" ? IMPORT_COPY.confirmCta : COMMIT_COPY.resumeCta}
      </Button>
    </div>
  );
}

/** Barra de avance (determinada desde el primer tramo; antes, franja indeterminada). Sin animación con reduced motion. */
export function Progress({ pct, label }: { pct: number | null; label: string }) {
  return (
    <div className={s.progressWrap}>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={label}
        className={s.progress}
      >
        <div
          className={`${s.progressFill} ${pct === null ? s.progressIndeterminate : ""}`}
          style={pct === null ? undefined : { width: `${pct}%` }}
        />
      </div>
      <span className={s.progressLabel} aria-hidden="true">
        {label}
      </span>
    </div>
  );
}

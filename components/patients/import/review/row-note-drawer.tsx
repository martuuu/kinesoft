"use client";

/**
 * CF6d · QF-UR (C-QF-IMP3 desde la UI): la nota de un paciente mientras se revisa la importación
 * (`PatientImportRow.note`). Al confirmar, el commit la escribe como «Nota del consultorio» de la ficha solo si la ficha
 * no tiene una (C-QF-IMP5, `COALESCE`): por eso el Drawer avisa cuando la ficha de la base ya tiene la suya.
 *
 * - `RowNote` (en la celda del paciente): «Con nota» + el botón «Nota». Monta el Drawer recién al abrirlo: con 50
 *   unidades por página, 50 Drawers montados serían 50 hooks de foco y de confirmación para nada.
 * - `RowNoteDrawer`: textarea controlado con contador de 2.000 sobre el texto NORMALIZADO (`rowNoteCounter`, la misma
 *   `normalizeOfficeNote` del server: solo para contar, lo que se manda es el texto crudo y normaliza el server) y
 *   dirty-guard del `Drawer`. Guarda con `saveNote` del `ReviewSaveProvider` (la versión compartida del lote) y se
 *   cierra solo si salió bien; el error queda adentro, en su lugar.
 *
 * PHI: el texto de la nota vive solo acá y en el textarea; nunca va a un `aria-label`, a una URL ni a un log.
 */
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DRAWER_FOOTER_ATTR, Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import type { SaveOutcome } from "@/hooks/use-save-action";
import { IMPORT_ROW_NOTE_COPY } from "@/lib/patient-import/copy";
import { OFFICE_NOTE_COPY, normalizeOfficeNote } from "@/lib/patient-office-note-logic";
import { noteSaveKey, useReviewSave } from "./review-actions";
import { REVIEW_COPY, rowNoteCounter } from "./review-logic";
import styles from "./import-review.module.css";

/** Celda de la fila: indicador «Con nota» y, si la fila admite nota (`canNoteRow`), el botón que abre el Drawer. */
export function RowNote({
  rowNumber,
  note,
  matchHasNote,
  discarded = false,
  prevImported = false,
}: {
  rowNumber: number;
  note: string | null;
  matchHasNote: boolean;
  /** ZB-1: la fila está en «No importar» (el commit no la escribe: la nota no llega a ninguna ficha). */
  discarded?: boolean;
  /** ZB-1: la unidad es un «Ya importado» (la vuelta atrás es «Completar vacíos», no «Volver a incluir»). */
  prevImported?: boolean;
}) {
  const s = useReviewSave();
  const [open, setOpen] = useState(false);
  const key = noteSaveKey(rowNumber);
  return (
    // `data-note-discarded` (ZB-1): el render test fija que la tabla le pasa «No importar» (el Drawer monta recién al abrir).
    <span className={styles.noteCell} data-note-discarded={discarded ? (prevImported ? "prev" : "") : undefined}>
      {note !== null && <span className={styles.pillSky}>{REVIEW_COPY.hasNote}</span>}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={REVIEW_COPY.noteAria(rowNumber)}
        aria-haspopup="dialog"
        disabled={s.busy}
        onClick={() => setOpen(true)}
      >
        {REVIEW_COPY.noteButton}
      </Button>
      {open && (
        <RowNoteDrawer
          open
          rowNumber={rowNumber}
          initialNote={note}
          matchHasNote={matchHasNote}
          discarded={discarded}
          prevImported={prevImported}
          busy={s.busy}
          saving={s.isBusy(key)}
          onSave={(raw, willClear) => s.saveNote(rowNumber, raw, willClear)}
          onClose={() => setOpen(false)}
        />
      )}
    </span>
  );
}

export function RowNoteDrawer({
  open,
  rowNumber,
  initialNote,
  matchHasNote,
  discarded = false,
  prevImported = false,
  busy,
  saving,
  onSave,
  onClose,
}: {
  open: boolean;
  rowNumber: number;
  initialNote: string | null;
  matchHasNote: boolean;
  discarded?: boolean;
  prevImported?: boolean;
  /** Hay un guardado del lote en vuelo (cualquiera): no se puede mandar otro. */
  busy: boolean;
  /** Este guardado está en vuelo («Guardando…»). */
  saving: boolean;
  onSave: (raw: string, willClear: boolean) => Promise<SaveOutcome<unknown>>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const counterId = useId();
  const counter = rowNoteCounter(text);
  const normalized = normalizeOfficeNote(text);
  // Dirty = lo que el server guardaría es distinto de lo que hay: espacios de más o un CRLF no cuentan como cambio.
  const dirty = !normalized.ok || normalized.note !== (initialNote ?? null);
  const willClear = normalized.ok && normalized.note === null;

  async function save() {
    if (!dirty || counter.over || busy) return;
    setError(null);
    const out = await onSave(text, willClear);
    if (out.kind === "ok") onClose();
    else if (out.kind === "rejected" || out.kind === "thrown") setError(out.error);
  }

  return (
    <Drawer open={open} onClose={onClose} title={OFFICE_NOTE_COPY.title} dirty={dirty} dirtyMessage={REVIEW_COPY.noteDirty}>
      <form
        className={styles.noteForm}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className={styles.noteFor}>{discarded ? REVIEW_COPY.noteForDiscarded(rowNumber) : REVIEW_COPY.noteFor(rowNumber)}</p>
        {/* ZB-1: en «No importar» el commit no escribe la fila; sin este aviso la nota se perdía sin que nadie lo dijera. */}
        {discarded && (
          <p className={styles.noteWarn} role="note">
            {prevImported ? REVIEW_COPY.noteDiscardedPrev : REVIEW_COPY.noteDiscarded}
          </p>
        )}
        {!discarded && matchHasNote && (
          <p className={styles.noteWarn} role="note">
            {IMPORT_ROW_NOTE_COPY.matchHasNote}
          </p>
        )}
        <FormField
          as="textarea"
          rows={6}
          label={OFFICE_NOTE_COPY.title}
          value={text}
          onChange={(v) => {
            setText(v);
            if (error) setError(null);
          }}
          hint={OFFICE_NOTE_COPY.hint}
          error={counter.over ? OFFICE_NOTE_COPY.tooLong : (error ?? undefined)}
          describedBy={counterId}
          disabled={saving}
          autoFocus
        />
        {/* Sin `aria-live`: anunciaría el contador en cada tecla (CF3 ZF3). Describe al campo por `describedBy`. */}
        <div id={counterId} className={counter.over ? styles.noteCounterOver : styles.noteCounter}>
          {counter.label}
        </div>
        <div className={styles.noteFooter} {...{ [DRAWER_FOOTER_ATTR]: "" }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            {REVIEW_COPY.noteCancel}
          </Button>
          <Button type="submit" busy={saving} busyText="Guardando…" disabled={!dirty || counter.over || busy}>
            {REVIEW_COPY.noteSave}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

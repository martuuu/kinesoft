"use client";

/**
 * CF6d · QF-UP (C-QF-NOTE5): Drawer «Nota del consultorio». Lo carga `office-note.tsx` con `next/dynamic` recién al
 * editar (el perfil está cerca de su techo de bundle): acá viven el Drawer, el campo, `useSaveAction` y la action.
 *
 * - Dirty-guard del Drawer con `officeNoteDirty` (la nota NORMALIZADA contra la que se abrió): Esc, el fondo, la X y
 *   «Cancelar» preguntan antes de descartar.
 * - HF-NOTE (29-nov): rótulo solo para el lector (el título del Drawer ya lo dice), textarea de ≈ 7 renglones que crece,
 *   ayuda y contador en la misma línea, y el pie como el de «Editar paciente» (fila de botones, sin banda sticky).
 * - Contador en code points contra 2000 (el CHECK de M40); pasado el tope, «Guardar» se apaga y el contador se pone
 *   en rojo (el server igual lo rechaza con `OFFICE_NOTE_COPY.tooLong`).
 * - Guardar = `submitOfficeNote` (CAS con el sello de la vista abierta). Vacío = borrar, con confirmación antes.
 * - CAS perdido («Alguien cambió la nota mientras la editabas…»): el error queda inline con «Recargar». Recargar pide la
 *   página de nuevo (`router.refresh()`) SIN tirar lo escrito: cuando llega la versión nueva se muestra arriba
 *   («Última versión») y su sello pasa a ser la base del próximo «Guardar» (el que guarda ya vio lo que reemplaza).
 *
 * C-QF-NOTE8 (LEAK3): este archivo no nombra la vista ni las columnas; recibe `current` y le devuelve a
 * `office-note.tsx` lo que contestó la action tal cual.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Drawer } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { setPatientOfficeNote } from "@/lib/patient-office-note";
import type { PatientOfficeNoteView } from "@/lib/patients-types";
import { OFFICE_NOTE_COPY, OFFICE_NOTE_MAX_CHARS, normalizeOfficeNote } from "@/lib/patient-office-note-logic";
import {
  OFFICE_NOTE_UI_COPY,
  officeNoteCount,
  officeNoteDirty,
  officeNoteDisplay,
  officeNoteStaleResolved,
  submitOfficeNote,
  thousands,
  type OfficeNoteSaved,
} from "./office-note";
import styles from "./office-note.module.css";

export function OfficeNoteDrawer({
  patientId,
  current,
  onClose,
  onSaved,
}: {
  patientId: string;
  /** La nota que muestra el perfil ahora (la del server, o la que devolvió el último guardado). */
  current: PatientOfficeNoteView | null;
  onClose: () => void;
  onSaved: (data: OfficeNoteSaved) => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const save = useSaveAction({ errorTo: "inline" });
  const { clearError } = save;
  const counterId = useId();
  const fieldId = useId();
  const hintId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(current?.text ?? "");
  // La base del CAS y del dirty-guard: la nota que se abrió (o la que trajo «Recargar»).
  const [base, setBase] = useState<{ stamp: string | null; text: string | null }>({
    stamp: current?.stamp ?? null,
    text: current?.text ?? null,
  });
  const [stale, setStale] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [latest, setLatest] = useState<PatientOfficeNoteView | null | undefined>(undefined);

  // «Recargar»: cuando la vista del perfil trae otro sello, esa pasa a ser la base y se muestra arriba.
  useEffect(() => {
    if (!reloading || !officeNoteStaleResolved(base.stamp, current)) return;
    setBase({ stamp: current?.stamp ?? null, text: current?.text ?? null });
    setLatest(current);
    setReloading(false);
    setStale(false);
    clearError();
  }, [reloading, current, base.stamp, clearError]);

  // HF-NOTE: el textarea crece con lo escrito entre el mínimo y el máximo del CSS (≈ 7 a 16 renglones); antes medía siempre
  // lo mismo y, con 16 px de letra, ocupaba medio Drawer vacío. `field-sizing: content` todavía no está en todos los
  // Safari que usan los consultorios: se mide a mano.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [draft]);

  const dirty = officeNoteDirty(draft, base.text);
  const { count, over } = officeNoteCount(draft);
  const busy = save.isBusy("office-note");
  const normalized = normalizeOfficeNote(draft);
  const clearing = normalized.ok && normalized.note === null && base.text !== null;

  async function submit() {
    if (save.busy || !dirty || over) return;
    const res = await submitOfficeNote({
      patientId,
      draft,
      baseStamp: base.stamp,
      hadText: base.text !== null,
      confirm,
      run: save.run,
      action: setPatientOfficeNote,
    });
    if (res.next === "close") onSaved(res.data);
    else if (res.next === "stay") setStale(res.stale);
  }

  const latestDisplay = latest === undefined ? null : officeNoteDisplay(latest, false);

  return (
    <Drawer
      open
      onClose={onClose}
      title={OFFICE_NOTE_COPY.title}
      dirty={dirty}
      dirtyMessage={OFFICE_NOTE_UI_COPY.dirty}
    >
      <form
        noValidate
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          // Enter no respeta `aria-disabled` (diseño UX §1b): el submit chequea igual.
          void submit();
        }}
        data-testid="office-note-form"
      >
        {latestDisplay && (
          <div className={styles.latest} data-testid="office-note-latest">
            <p className={styles.latestTitle}>{OFFICE_NOTE_UI_COPY.latestTitle}</p>
            {latestDisplay.kind === "note" ? (
              <p className={styles.text}>{latestDisplay.text}</p>
            ) : (
              <p className={styles.latestBody}>{OFFICE_NOTE_UI_COPY.latestEmpty}</p>
            )}
            {(latestDisplay.kind === "note" || latestDisplay.kind === "cleared") && (
              <p className={styles.stamp}>{latestDisplay.stamp}</p>
            )}
            <p className={styles.latestBody}>{OFFICE_NOTE_UI_COPY.latestBody}</p>
          </div>
        )}
        {/* HF-NOTE (29-nov): el rótulo visible repetía el título del Drawer («Nota del consultorio» dos veces): queda solo
            para el lector (`k-sr-only`), así el campo sigue anunciándose con su nombre. Markup propio y no `FormField`
            porque la primitiva no tiene rótulo oculto (con `label=""` el textarea se quedaba sin nombre). Mismas clases
            (`k-field`, `k-input`, `k-hint`) que el `FormField`, así se ve igual que los otros campos. */}
        <div className={`k-field ${styles.field}`}>
          <label htmlFor={fieldId} className="k-sr-only">
            {OFFICE_NOTE_UI_COPY.label}
          </label>
          <textarea
            ref={textareaRef}
            id={fieldId}
            className={`k-input ${styles.textarea}`}
            rows={7}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              save.clearError();
            }}
            placeholder={OFFICE_NOTE_UI_COPY.placeholder}
            aria-describedby={`${hintId} ${counterId}`}
            aria-invalid={over || undefined}
            autoFocus
          />
          <div className={styles.helpRow}>
            <span id={hintId} className="k-hint">
              {OFFICE_NOTE_COPY.hint}
            </span>
            {/* Sin `aria-live` (anunciaría el contador en cada tecla): describe al campo por `aria-describedby` (molde CF3). */}
            <span id={counterId} className={[styles.counter, over && styles.counterOver].filter(Boolean).join(" ")}>
              {/* ZB-2 (W3-REV-8): «0 / 2.000», con separador de miles, como el Drawer de la nota del import y el copy de
                  «La nota puede tener hasta 2.000 caracteres». */}
              {thousands(count)} / {thousands(OFFICE_NOTE_MAX_CHARS)}
            </span>
          </div>
        </div>
        {save.error && (
          <div role="alert" className={styles.error}>
            <span>{save.error}</span>
            {stale && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={styles.action}
                busy={reloading}
                busyText={OFFICE_NOTE_UI_COPY.reloading}
                onClick={() => {
                  setReloading(true);
                  // refresh-ok: CAS perdido; setPatientOfficeNote no revalida si no escribe y la versión nueva solo llega pidiendo la página.
                  router.refresh();
                }}
              >
                {OFFICE_NOTE_UI_COPY.reload}
              </Button>
            )}
          </div>
        )}
        <div className={styles.footer}>
          {/* ZB-2 (W3-REV-8): «Cancelar» cierra directo, la convención del `Drawer` (`components/ui/drawer.tsx`): la
              intención de descartar es explícita. La X, Esc y el fondo siguen preguntando por el `dirty` del Drawer. */}
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {OFFICE_NOTE_UI_COPY.cancel}
          </Button>
          <Button type="submit" disabled={!dirty || over} busy={busy} busyText={OFFICE_NOTE_UI_COPY.busy}>
            {clearing ? OFFICE_NOTE_UI_COPY.clear : OFFICE_NOTE_UI_COPY.save}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

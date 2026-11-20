"use client";

/**
 * BC1 · IMP-UI1: zona de subida de «Importar pacientes» (§B.1). Isla cliente mínima: el `<input type="file">` real
 * (accesible con teclado, su `<label>` con cara de botón) + arrastrar y soltar encima de la zona.
 *
 * - Elegir o soltar un archivo lo SUBE en el acto: no hay nada que confirmar todavía (no se guarda ningún paciente; el
 *   lote queda en borrador y se puede descartar). Un paso de «¿Subir?» de más era un clic sin información nueva.
 * - Chequeo previo en el cliente (`precheckImportFile`): extensión y 4 MB, con el mismo copy del server. Así un `.pdf`
 *   no gasta uno de los 6 intentos por hora (§B.11).
 * - Escritura con `useSaveAction` (AGENTS §5): «Leyendo el archivo…» en el mismo clic y sin doble subida (la compuerta
 *   es sincrónica; un segundo `drop` mientras sube vuelve `skipped`). Error INLINE: el panel queda a la vista y el
 *   usuario elige otro archivo ahí mismo.
 * - Después: si las columnas no alcanzan (`needsMapping`), la página server vuelve a leer el lote abierto y pinta el
 *   paso de columnas (un solo camino para el archivo recién subido y para el borrador retomado). Si alcanzan, a la
 *   vista previa `/pacientes/importar/<id>` (el id es opaco: sin PHI en la URL).
 * - `leaving`: entre el `ok` y el render de la pantalla siguiente el panel sigue diciendo «Leyendo…»; si no, volvía a
 *   «Elegir archivo» medio segundo y parecía que no había pasado nada.
 */
import { useId, useRef, useState, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import { createPatientImport } from "@/lib/patient-import";
import { IMPORT_COPY } from "@/lib/patient-import/copy";
import { useSaveAction } from "@/hooks/use-save-action";
import { buttonClassName } from "@/components/ui/button";
import { IconAlert, IconFile } from "@/components/ui/icons";
import { IMPORT_FILE_ACCEPT, formatFileSize, precheckImportFile } from "./setup-logic";
import { SETUP_COPY } from "./setup-copy";
import styles from "./setup.module.css";

const UPLOAD_KEY = "upload";

export function UploadPanel() {
  const router = useRouter();
  const save = useSaveAction({ errorTo: "inline" });
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [chosen, setChosen] = useState<{ name: string; size: number } | null>(null);
  const [precheckError, setPrecheckError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  const busy = save.isBusy(UPLOAD_KEY) || leaving;
  const error = precheckError ?? save.error;

  const upload = async (file: File | null | undefined) => {
    if (busy || !file) return;
    save.clearError();
    const pre = precheckImportFile(file);
    if (pre) {
      setChosen(null);
      setPrecheckError(pre);
      return;
    }
    setPrecheckError(null);
    setChosen({ name: file.name, size: file.size });
    const fd = new FormData();
    fd.append("file", file);
    // GA · LOAD-PAC2: a la vista previa con `navigateTo` (adentro de la transición del hook: «Leyendo…» y la barra
    // global siguen hasta que se pinta la página nueva).
    const out = await save.run(() => createPatientImport(fd), {
      key: UPLOAD_KEY,
      navigateTo: ({ batchId, needsMapping }) => (needsMapping ? null : `/pacientes/importar/${batchId}`),
    });
    if (out.kind === "ok") {
      setLeaving(true);
      if (out.data.needsMapping) {
        // refresh-ok: `createPatientImport` no revalida (no hay nada cacheado que invalidar); la página server vuelve a
        // leer el lote abierto y pinta el paso de columnas en lugar de esta zona.
        router.refresh();
      }
      return;
    }
    // Error o cancelado: se puede elegir otro archivo (o el mismo, ya corregido) sin recargar.
    if (inputRef.current) inputRef.current.value = "";
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (busy) return;
    // Sin `preventDefault` el navegador abre el archivo en la pestaña en vez de dejarlo soltar acá.
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!drag) setDrag(true);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    // Pasar por encima de un hijo (el ícono, el botón) también dispara `dragleave`: solo se apaga al salir de la zona.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDrag(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDrag(false);
    void upload(e.dataTransfer.files?.[0]);
  };

  return (
    <div className={styles.upload}>
      <div
        className={styles.drop}
        data-drag={drag || undefined}
        aria-busy={busy || undefined}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <span className={styles.dropIcon} aria-hidden="true">
          <IconFile size={22} />
        </span>
        {busy && chosen ? (
          <>
            <p className={styles.dropTitle} role="status">
              {SETUP_COPY.readingName(chosen.name)}
            </p>
            <p className={styles.dropHint}>
              {formatFileSize(chosen.size)} · {SETUP_COPY.readingHint}
            </p>
            <span className={styles.progress} aria-hidden="true" />
          </>
        ) : (
          <>
            <p className={styles.dropTitle} data-drag-only="">
              {drag ? SETUP_COPY.dropActive : SETUP_COPY.dropTitle}
            </p>
            <p className={styles.dropOr} aria-hidden="true">
              {SETUP_COPY.dropOr}
            </p>
          </>
        )}
        <span style={{ position: "relative", display: busy ? "none" : "inline-flex" }}>
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            name="file"
            accept={IMPORT_FILE_ACCEPT}
            className={styles.fileInput}
            aria-label={SETUP_COPY.dropLabel}
            aria-describedby={error ? `${errorId} ${hintId}` : hintId}
            aria-invalid={error ? true : undefined}
            aria-busy={busy || undefined}
            disabled={busy}
            onChange={(e) => void upload(e.currentTarget.files?.[0])}
          />
          <label htmlFor={inputId} className={buttonClassName({ variant: "primary", className: styles.fileLabel })}>
            {IMPORT_COPY.uploadCta}
          </label>
        </span>
        <p id={hintId} className={styles.dropHint}>
          {IMPORT_COPY.uploadHint}
        </p>
      </div>
      {error && (
        <p id={errorId} role="alert" className={styles.error}>
          <IconAlert size={16} />
          <span className={styles.errorText}>{error}</span>
        </p>
      )}
      <p className={styles.note}>{SETUP_COPY.nothingSaved}</p>
    </div>
  );
}

"use client";

/**
 * BC1 · IMP-UI1: paso «Columnas» de «Importar pacientes» (§B.2). Se muestra cuando el server no pudo armar el mapeo
 * solo (`needsMapping`: falta nombre o apellido, o un campo quedó en dos columnas). Por cada columna del archivo, un
 * `<select>` con los campos de la ficha del paciente o «Ignorar columna».
 *
 * - La validación es `validateMapping`, la MISMA que corre `setImportMapping` (vía `mappingState`): el botón se
 *   habilita exactamente cuando el server lo va a aceptar, y los errores se ven en la columna que los causa.
 * - Guardar = `setImportMapping(batchId, mapping, version)` con `useSaveAction` («Guardando…», sin doble clic). El
 *   server re-clasifica todo el archivo con el mapeo nuevo; después se sigue a la vista previa. Si otra pestaña lo
 *   cambió (`stale`), el error ofrece «Recargar».
 * - Estado local inicializado del mapeo guardado. Re-render después de guardar (diseño §1d): se navega a la vista
 *   previa, que lee el lote de nuevo; si el server todavía pidiera columnas, la página se vuelve a pedir y la clave
 *   `version` del padre remonta este paso con lo guardado.
 * - Ejemplos por columna: solo si llegan en `samples` (hoy el resumen del lote no los trae, hallazgo IMP-UI1-1).
 *   Tres valores cortos como mucho: lo justo para reconocer una columna, sin volcar la planilla.
 */
import { useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { setImportMapping } from "@/lib/patient-import";
import { IMPORT_COPY, IMPORT_ERROR_COPY } from "@/lib/patient-import/copy";
import type { ImportField } from "@/lib/patient-import/types";
import { useSaveAction } from "@/hooks/use-save-action";
import { Button } from "@/components/ui/button";
import { IconAlert } from "@/components/ui/icons";
import {
  IGNORE_VALUE,
  columnSamples,
  columnTitle,
  fieldFromSelect,
  isMultiColumnField,
  mappingOptions,
  mappingState,
} from "./setup-logic";
import { SETUP_COPY } from "./setup-copy";
import styles from "./setup.module.css";

const MAPPING_KEY = "mapping";

export type MappingStepProps = {
  batchId: string;
  version: number;
  header: string[];
  fields: (ImportField | null)[];
  /** Hasta 3 valores de ejemplo por columna (alineados a `header`), si el server los manda. */
  samples?: string[][] | null;
};

export function MappingStep({ batchId, version, header, fields: initial, samples }: MappingStepProps) {
  const router = useRouter();
  const save = useSaveAction({ errorTo: "inline" });
  const baseId = useId();
  const [fields, setFields] = useState<(ImportField | null)[]>(() => header.map((_, i) => initial[i] ?? null));
  const [leaving, setLeaving] = useState(false);
  const options = useMemo(() => mappingOptions(IMPORT_COPY.mappingIgnore), []);
  const state = useMemo(() => mappingState({ header, fields }), [header, fields]);
  const busy = save.isBusy(MAPPING_KEY) || leaving;
  const stale = save.error === IMPORT_ERROR_COPY.stale;

  const choose = (index: number, value: string) => {
    save.clearError();
    setFields((prev) => prev.map((f, i) => (i === index ? fieldFromSelect(value) : f)));
  };

  const submit = async () => {
    if (!state.ready || busy) return;
    // GA · LOAD-PAC2: a la vista previa con `navigateTo` (adentro de la transición del hook), así «Guardando…» dura
    // hasta que se pinta la página nueva; antes el `router.push` iba después de que `run` resolvía y quedaba un hueco.
    const out = await save.run(() => setImportMapping(batchId, { header, fields }, version), {
      key: MAPPING_KEY,
      navigateTo: (d) => (d.needsMapping ? null : `/pacientes/importar/${batchId}`),
    });
    if (out.kind !== "ok") return;
    setLeaving(true);
    if (out.data.needsMapping) {
      // refresh-ok: `setImportMapping` no revalida; si el server todavía pide columnas, la página vuelve a leer el lote
      // y remonta este paso con lo guardado (clave `version`).
      router.refresh();
    }
  };

  return (
    <form
      className={styles.step}
      aria-labelledby={`${baseId}-title`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className={styles.stepHead}>
        {/* h3: el paso va adentro de la tarjeta de la importación abierta, que tiene el h2. */}
        <h3 id={`${baseId}-title`} className={styles.stepTitle}>
          {IMPORT_COPY.mappingTitle}
        </h3>
        <p className={styles.muted}>{SETUP_COPY.mappingIntro}</p>
      </div>

      <ol className={styles.columns}>
        {header.map((h, i) => {
          const id = `${baseId}-col-${i}`;
          const field = fields[i] ?? null;
          const colError = state.columnErrors.get(i);
          const ex = columnSamples(samples, i);
          const hint = colError ?? (isMultiColumnField(field) ? SETUP_COPY.mappingMulti : null);
          const hintId = hint ? `${id}-hint` : undefined;
          const samplesId = ex.length > 0 ? `${id}-samples` : undefined;
          return (
            <li
              key={i}
              className={styles.column}
              data-ignored={field === null || undefined}
              data-invalid={colError ? true : undefined}
            >
              <div className={styles.columnText}>
                <label htmlFor={id} className={styles.columnName}>
                  {columnTitle(h, i)}
                </label>
                {samplesId && (
                  <p id={samplesId} className={styles.samples}>
                    <span className="k-sr-only">{SETUP_COPY.mappingSamples}: </span>
                    {ex.join(" · ")}
                  </p>
                )}
              </div>
              <div className={styles.columnControl}>
                <select
                  id={id}
                  className="k-input"
                  value={field ?? IGNORE_VALUE}
                  disabled={busy}
                  aria-invalid={colError ? true : undefined}
                  aria-describedby={[samplesId, hintId].filter(Boolean).join(" ") || undefined}
                  onChange={(e) => choose(i, e.currentTarget.value)}
                >
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {hint && (
                  <span id={hintId} className={colError ? "k-field-error" : "k-hint"}>
                    {hint}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {state.missingRequired.length > 0 && (
        <p className={styles.missing} role="status">
          <IconAlert size={16} />
          {SETUP_COPY.mappingRequiredMissing(state.missingRequired)}
        </p>
      )}

      {save.error && (
        <div role="alert" className={styles.error}>
          <IconAlert size={16} />
          <span className={styles.errorText}>{save.error}</span>
          {stale && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              // refresh-ok: recarga explícita del usuario después de «Alguien más cambió esta importación».
              onClick={() => router.refresh()}
            >
              {SETUP_COPY.reload}
            </Button>
          )}
        </div>
      )}

      <div className={styles.footer}>
        <span className={styles.muted}>{state.ready ? SETUP_COPY.mappingReady : null}</span>
        <Button type="submit" disabled={!state.ready} busy={busy} busyText={SETUP_COPY.mappingSaving}>
          {SETUP_COPY.mappingSave}
        </Button>
      </div>
    </form>
  );
}

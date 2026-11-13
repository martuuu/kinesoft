/**
 * BC1 · IMP-UI1: la importación abierta del consultorio (hay una sola a la vez: único parcial
 * `PatientImportBatch_open_key` de M30). Server component; las islas son «Descartar» y el paso de columnas.
 *
 * - DRAFT: «Retomar» lleva a la vista previa y «Descartar» la borra (no se guardó ningún paciente).
 * - DRAFT que todavía pide columnas (`needsMapping`): el paso de columnas va acá mismo, sin «Retomar» (la vista previa
 *   no tiene nada que mostrar hasta que las columnas alcancen).
 * - COMMITTING y UNDOING (IMP-UNDO-3): solo «Retomar». Un tramo cortado (cerraron la pestaña, se cayó la red) queda en
 *   ese estado y la vista previa retoma el loop; descartar ya no corresponde porque hay pacientes guardados.
 *
 * Fechas con `formatDateAR` (zona AR, h23). Lo único del archivo que se muestra es su nombre, que eligió quien lo subió.
 */
import { IMPORT_BATCH_STATUS_COPY } from "@/lib/patient-import/copy";
import type { ImportBatchSummary } from "@/lib/patient-import-types";
import { formatDateAR } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import { ButtonLink } from "@/components/ui/button";
import { DiscardImportButton } from "./discard-import-button";
import { MappingStep } from "./mapping-step";
import { SETUP_COPY } from "./setup-copy";
import styles from "./setup.module.css";

export type OpenImport = {
  batchId: string;
  status: string;
  version: number;
  /** El resumen del lote; `null` si no se pudo leer (se ofrece «Retomar» igual: la vista previa muestra el error). */
  summary: ImportBatchSummary | null;
  /** Ejemplos por columna para el paso de columnas (hallazgo IMP-UI1-1: hoy no llegan). */
  samples?: string[][] | null;
};

type View = { title: string; body: string; canDiscard: boolean; mapping: boolean };

/** Qué dice y qué ofrece la tarjeta según el estado del lote. Exportada para el test. */
export function openImportView(open: Pick<OpenImport, "status" | "summary">): View {
  if (open.status === "COMMITTING") {
    return { title: SETUP_COPY.openCommittingTitle, body: SETUP_COPY.openCommittingBody, canDiscard: false, mapping: false };
  }
  if (open.status === "UNDOING") {
    return { title: SETUP_COPY.openUndoingTitle, body: SETUP_COPY.openUndoingBody, canDiscard: false, mapping: false };
  }
  if (open.summary?.needsMapping) {
    return { title: SETUP_COPY.openMappingTitle, body: SETUP_COPY.openMappingBody, canDiscard: true, mapping: true };
  }
  return { title: SETUP_COPY.openDraftTitle, body: SETUP_COPY.openDraftBody, canDiscard: open.status === "DRAFT", mapping: false };
}

export function OpenImportCard({ open }: { open: OpenImport }) {
  const view = openImportView(open);
  const s = open.summary;
  const statusLabel =
    IMPORT_BATCH_STATUS_COPY[open.status as keyof typeof IMPORT_BATCH_STATUS_COPY] ?? IMPORT_BATCH_STATUS_COPY.DRAFT;
  const meta = [
    s?.fileName ?? null,
    s ? SETUP_COPY.rows(s.rowCount) : null,
    s ? SETUP_COPY.uploadedAt(formatDateAR(s.createdAtIso, "longDateTime")) : null,
  ].filter((m): m is string => !!m);

  return (
    <Card className={styles.card}>
      <div className={styles.openHead}>
        <h2 className={styles.cardTitle}>
          {view.title}
        </h2>
        <Tag tone={open.status === "DRAFT" ? "soft" : "sky"} variant={open.status === "DRAFT" ? "outline" : "fill"}>
          {statusLabel}
        </Tag>
      </div>
      {meta.length > 0 && (
        <ul className={styles.meta}>
          {meta.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      <p className={styles.muted}>{view.body}</p>

      {view.mapping && s ? (
        // `key` = versión: si el server vuelve a pedir columnas después de guardar, el paso arranca de lo guardado.
        <MappingStep
          key={s.version}
          batchId={open.batchId}
          version={s.version}
          header={s.mapping.header}
          fields={s.mapping.fields}
          samples={open.samples ?? null}
        />
      ) : null}

      <div className={styles.actions}>
        {!view.mapping && (
          <ButtonLink href={`/pacientes/importar/${open.batchId}`} variant="primary">
            {SETUP_COPY.resume}
          </ButtonLink>
        )}
        {view.canDiscard && <DiscardImportButton batchId={open.batchId} />}
      </div>
      {open.status === "DRAFT" && s ? (
        <p className={styles.note}>{SETUP_COPY.purgesAt(formatDateAR(s.purgeAfterIso, "longDateTime"))}</p>
      ) : null}
    </Card>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import {
  DEFAULT_PATIENT_ARCHIVE_PLANS_ACTION,
  type PatientArchivePlansAction,
} from "@/lib/plans-lifecycle-state";

/**
 * L9 (PD-10, S22h · ES3): archivar un paciente con planes vivos pregunta qué
 * pasa con ellos. El server (`setPatientArchived` / `bulkArchivePatients`,
 * P2-S15) recibe `plansAction?: 'pause' | 'cancel'` con default `pause`:
 *   - `pause`: ACTIVE → PAUSED, los turnos quedan como están
 *     (`patientArchivePlanTarget`, lib/plans-lifecycle-state.ts);
 *   - `cancel`: ACTIVE/PAUSED → CANCELLED y se cancelan los turnos futuros
 *     impagos (`applyFutureBookingsInTx`).
 * El diálogo SOLO junta la elección: la action la llama el caller (hero,
 * `patient-row-actions` y bulk-select de S32a), porque cada uno usa una
 * distinta (single vs bulk). Sin planes vivos no se muestra
 * (`shouldAskArchivePlans`): el caller sigue con el `useConfirm` de siempre.
 */

/**
 * `notice` (PP-W3F7, M5): con «cancelar los planes», el server avisa si quedaron turnos cancelados con plata propia
 * (seña o cobro) para resolver. Va como descripción del toast de éxito.
 */
export type ArchivePatientResult = { ok: true; notice?: string } | { ok: false; error: string };

export type ArchivePatientDialogProps = {
  open: boolean;
  onClose: () => void;
  /** Hero / fila: el nombre del paciente. Bulk: omitido y `count` > 1. */
  patientName?: string;
  /** Pacientes a archivar (default 1). */
  count?: number;
  /**
   * Planes vivos (ACTIVE/PAUSED, no archivados) entre esos pacientes.
   * `null` = el caller no lo sabe (bulk): el copy lo dice en condicional.
   */
  livePlanCount: number | null;
  /** Llama a la action con la elección; el diálogo muestra el error si vuelve `ok:false`. */
  onConfirm: (plansAction: PatientArchivePlansAction) => Promise<ArchivePatientResult>;
  /**
   * CF5-P (diseño §1d: Modal que se cierra al guardar → toast): el toast de éxito. Lo arma el caller porque solo él
   * sabe cuántos fueron («Paciente archivado» / «3 pacientes archivados»). Omitido = sin toast.
   */
  successToast?: string;
};

/**
 * ¿Hace falta la pregunta L9? Sin el módulo `planes` (consultorio General) no
 * hay planes; con 0 planes vivos tampoco. `null` (no se sabe) → se pregunta:
 * es más barato preguntar de más que cancelar o pausar sin avisar.
 */
export function shouldAskArchivePlans(input: { plansEnabled: boolean; livePlanCount: number | null }): boolean {
  if (!input.plansEnabled) return false;
  return input.livePlanCount == null || input.livePlanCount > 0;
}

export const ARCHIVE_PLANS_OPTIONS: ReadonlyArray<{
  value: PatientArchivePlansAction;
  label: string;
  hint: string;
}> = [
  {
    value: "pause",
    label: "Pausar los planes",
    hint: "Los planes activos quedan en pausa y los turnos ya agendados se mantienen. Los reactivás cuando vuelva.",
  },
  {
    value: "cancel",
    label: "Cancelar los planes y sus turnos futuros",
    hint: "Los planes quedan cancelados y se cancelan los turnos futuros que no estén cobrados. El historial y lo cobrado se conservan.",
  },
];

/** Título y texto del diálogo (puro, lo testea el render test). */
export function archivePatientDialogCopy(input: {
  patientName?: string;
  count?: number;
  livePlanCount: number | null;
}): { title: string; message: string; confirmLabel: string } {
  const count = input.count ?? 1;
  const many = count > 1;
  const who = many ? `${count} pacientes` : (input.patientName?.trim() || "El paciente");
  const n = input.livePlanCount;
  const plans =
    n == null
      ? many
        ? "Si alguno tiene planes activos, elegí qué hacer con ellos."
        : "Si tiene planes activos, elegí qué hacer con ellos."
      : `${many ? "Tienen" : "Tiene"} ${n} ${n === 1 ? "plan activo" : "planes activos"}. Elegí qué hacer con ${n === 1 ? "él" : "ellos"}.`;
  return {
    // HF-ARC (30-nov): mismo rótulo que el botón («Eliminar paciente»); sigue yendo a archivados y se reactiva.
    title: many ? `¿Eliminar ${count} pacientes?` : "¿Eliminar este paciente?",
    message: `${who} ${many ? "dejan" : "deja"} de aparecer en el listado. Sus datos, los turnos, la historia clínica y el historial se conservan, y ${many ? "los" : "lo"} podés reactivar cuando quieras. ${many ? "Si usaban el portal, se desvinculan sus cuentas." : "Si usaba el portal, se desvincula su cuenta."} ${plans}`,
    confirmLabel: "Eliminar",
  };
}

export function ArchivePatientDialog({
  open,
  onClose,
  patientName,
  count,
  livePlanCount,
  onConfirm,
  successToast,
}: ArchivePatientDialogProps) {
  const [choice, setChoice] = useState<PatientArchivePlansAction>(DEFAULT_PATIENT_ARCHIVE_PLANS_ACTION);
  // CF5-P: el error sigue inline (el diálogo queda abierto para reintentar); un throw ya no se traga con un copy fijo:
  // `useSaveAction` lo clasifica (red, solo lectura) y lo reporta.
  const save = useSaveAction({ errorTo: "inline", errorTitle: "No pudimos archivar" });
  const pending = save.busy;
  const error = save.error;
  const { clearError } = save;

  // Cada apertura arranca en el default (pausar): una elección de "cancelar"
  // de una apertura anterior no se arrastra en silencio.
  useEffect(() => {
    if (open) {
      setChoice(DEFAULT_PATIENT_ARCHIVE_PLANS_ACTION);
      clearError();
    }
  }, [open, clearError]);

  const copy = archivePatientDialogCopy({ patientName, count, livePlanCount });

  const submit = async () => {
    if (save.busy) return;
    const outcome = await save.run(
      async () => {
        const r = await onConfirm(choice);
        return r.ok ? { ok: true as const, data: r.notice ?? null } : r;
      },
      {
        key: "archive",
        // PP-W3F7: la plata a resolver se dice en el mismo toast (sin toast de éxito, igual se muestra: es plata).
        success: (notice) =>
          notice ? { title: successToast ?? "Listo", description: notice } : (successToast ?? null),
      }
    );
    if (outcome.kind === "ok") onClose();
  };

  return (
    <Modal open={open} onClose={pending ? () => {} : onClose} title={copy.title} lockBackdrop={pending} width={480}>
      <p style={{ fontSize: 13, color: "var(--navy-700)", marginTop: 0, marginBottom: 14, lineHeight: 1.45 }}>
        {copy.message}
      </p>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
        <legend style={{ fontSize: 11, fontWeight: 700, color: "var(--navy-500)", marginBottom: 8 }}>
          Qué pasa con los planes
        </legend>
        {ARCHIVE_PLANS_OPTIONS.map((o) => {
          const on = choice === o.value;
          const hintId = `archive-plans-${o.value}-hint`;
          return (
            <label
              key={o.value}
              data-option={o.value}
              style={{
                display: "grid",
                gridTemplateColumns: "18px 1fr",
                gap: 8,
                alignItems: "start",
                padding: "10px 12px",
                borderRadius: 12,
                cursor: pending ? "not-allowed" : "pointer",
                background: on ? "#fff" : "rgba(15,30,51,0.03)",
                border: on ? "1px solid var(--sky-500)" : "1px solid rgba(15,30,51,0.08)",
              }}
            >
              <input
                type="radio"
                name="archive-plans-action"
                value={o.value}
                checked={on}
                disabled={pending}
                aria-describedby={hintId}
                onChange={() => setChoice(o.value)}
                style={{ marginTop: 2 }}
              />
              <span>
                <span style={{ display: "block", fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>
                  {o.label}
                </span>
                <span id={hintId} style={{ display: "block", fontSize: 12, color: "var(--navy-500)", marginTop: 2 }}>
                  {o.hint}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {error && (
        <div
          role="alert"
          style={{
            marginTop: 12,
            padding: 8,
            borderRadius: 8,
            fontSize: 12,
            background: "var(--danger-bg)",
            color: "var(--danger-fg)",
          }}
        >
          {error}
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
        <Button variant="ghost" onClick={onClose} disabled={pending}>
          Volver
        </Button>
        <Button variant="primary" onClick={() => void submit()} disabled={pending} busy={save.isBusy("archive")} busyText="Archivando…">
          {copy.confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

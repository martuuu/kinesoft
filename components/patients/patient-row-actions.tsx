"use client";

import { useEffect, useRef, useState } from "react";
import { setPatientArchived } from "@/lib/patients";
import { shouldAskArchivePlans, type ArchivePatientResult } from "@/components/patients/archive-patient-dialog";
import { PATIENT_ARCHIVE_UI_COPY, usePatientArchiveFlow } from "@/components/patients/patient-archive-flow";
import type { PatientArchivePlansAction } from "@/lib/plans-lifecycle-state";
import styles from "./patients-directory.module.css";

/**
 * S32a (ES4): ¿«Archivar paciente» desde la fila pasa por la pregunta L9?
 * Antes la fila llamaba a `setPatientArchived` sin `plansAction` y el server
 * pausaba los planes sin preguntar (AUDIT `archivar-paciente-lista-sin-L9`).
 * La fila no trae los planes vivos (`PatientRow.activeProgramTitle` solo ve el
 * ACTIVE, no los PAUSED), así que `livePlanCount` llega `null` y con el módulo
 * `planes` se pregunta siempre: es más barato preguntar de más.
 */
export function rowArchiveStep(input: {
  archived: boolean;
  plansEnabled: boolean;
  livePlanCount: number | null;
}): "ask-plans" | "direct" {
  if (input.archived) return "direct";
  return shouldAskArchivePlans(input) ? "ask-plans" : "direct";
}

/** La action que dispara el diálogo L9 de la fila (single, como el hero). */
export async function archiveRowWithPlans(
  patientId: string,
  plansAction: PatientArchivePlansAction,
): Promise<ArchivePatientResult> {
  const r = await setPatientArchived({ id: patientId, archived: true, plansAction });
  if (!r.ok) return { ok: false, error: r.error };
  // PF-0d: sin `router.refresh()`; la action revalida "/pacientes". PP-W3F7: el aviso de la plata a resolver viaja.
  return r.notice ? { ok: true, notice: r.notice } : { ok: true };
}

/**
 * Per-row "⋯" menu for the Pacientes directory.
 * Archive / unarchive is the only action right now — other power
 * actions (export PDF, send portal invite) plug in here.
 *
 * HF-ARC (29-nov): el ítem dice «Eliminar paciente» (Martin lo buscaba con esa palabra; va a los archivados y se
 * reactiva) y el flujo es el de `usePatientArchiveFlow`: L9 con el módulo `planes`, si no `useConfirm` ANTES de la action
 * (antes archivaba sin confirmar). Lo ve también una fila `admin` con `patients.editAdmin` (la Secretaría): lo decide
 * `patients-list` con `canArchivePatient`.
 */
export function PatientRowActions({
  patientId,
  archived,
  patientName,
  livePlanCount = null,
}: {
  patientId: string;
  archived: boolean;
  /** Para el título del diálogo L9 y la confirmación; sin él dice «El paciente». */
  patientName?: string;
  /** Planes vivos si el caller los conoce; `null` = no se sabe → se pregunta. */
  livePlanCount?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const flow = usePatientArchiveFlow({ patientId, archived, patientName, livePlanCount });
  const pending = flow.pending;
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    setOpen(false);
    // Un rechazo del server (acceso básico, Facturación) lo muestra el toast de `useSaveAction`.
    void flow.start();
  };

  return (
    <div ref={wrapRef} style={{ position: "relative", display: "flex", justifyContent: "flex-end" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        // CF5-P: el menú se cierra al elegir; mientras se archiva la carga se ve acá (antes no se veía nada).
        aria-label={pending ? "Guardando…" : "Acciones"}
        aria-busy={pending || undefined}
        // MB-1d: 28 px en la tabla, 44 en la card < 768: el tamaño va por clase (un `width` inline no se pisa).
        className={styles.rowMenuBtn}
        style={{
          borderRadius: 8,
          border: "none",
          background: open ? "rgba(31,79,190,0.1)" : "transparent",
          color: "var(--navy-500)",
          cursor: "pointer",
          fontSize: 16,
          fontWeight: 700,
        }}
      >
        ⋯
      </button>
      {open && (
        <div
          role="menu"
          className="k-glass-strong"
          style={{
            position: "absolute",
            top: 30,
            right: 0,
            width: 200,
            borderRadius: 12,
            padding: 4,
            zIndex: 25,
          }}
        >
          <button
            type="button"
            onClick={toggle}
            disabled={pending}
            // GA · LOAD-PAC1: reabierto mientras archiva, el ítem dice «en curso» (cursor de progreso), no «no se puede».
            aria-busy={pending || undefined}
            style={{
              width: "100%",
              textAlign: "left",
              background: "transparent",
              border: "none",
              padding: "8px 12px",
              fontSize: 13,
              fontWeight: 500,
              color: archived ? "var(--sky-700)" : "var(--navy-700)",
              borderRadius: 8,
              cursor: "pointer",
            }}
          >
            {archived ? PATIENT_ARCHIVE_UI_COPY.restoreAction : PATIENT_ARCHIVE_UI_COPY.archiveAction}
          </button>
        </div>
      )}
      {flow.dialog}
    </div>
  );
}

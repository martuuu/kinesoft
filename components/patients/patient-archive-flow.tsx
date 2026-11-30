"use client";

import { useState, type CSSProperties } from "react";
import dynamic from "next/dynamic";
import { setPatientArchived } from "@/lib/patients";
import { useSaveAction } from "@/hooks/use-save-action";
import { useOptionalConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import type { ArchivePatientResult } from "@/components/patients/archive-patient-dialog";
import type { PatientArchivePlansAction } from "@/lib/plans-lifecycle-state";

/**
 * HF-ARC (29-nov, reporte de Martin en prod: «No encuentro, como admin/Secretaría, cómo eliminar un paciente»). El flujo
 * de archivar un paciente que comparten el menú «⋯» de la fila de Pacientes y el perfil `admin` (Titular sin agenda,
 * Administrador/a, Secretaría; handoff a `hero.tsx`):
 *  - el usuario busca «Eliminar»: el disparador dice «Eliminar paciente» y la confirmación aclara que va a los archivados
 *    y se reactiva (nada se borra en duro, ADR-050; el vocabulario del server y de Archivados sigue siendo «archivar»);
 *  - con el módulo `planes`, la pregunta L9 (`ArchivePatientDialog`): la fila y el perfil `admin` no saben cuántos planes
 *    vivos tiene (el título del plan es HC para la Secretaría), así que se pregunta siempre (`shouldAskArchivePlans` con
 *    `null`); sin planes, `useConfirm` antes de la action;
 *  - la escritura por `useSaveAction` (sin doble clic, toast, ningún throw al boundary).
 * La barrera es el server (`canArchivePatient` en `setPatientArchived`): esto solo decide qué se muestra.
 */
export const PATIENT_ARCHIVE_UI_COPY = {
  archiveAction: "Eliminar paciente",
  restoreAction: "Reactivar paciente",
  archiveTitle: "¿Eliminar este paciente?",
  archiveConfirm: "Eliminar",
  /** El literal de HF-ARC, con el lugar real de los pacientes (D-ARC-18: Archivados de Configuración solo los enlaza). */
  archiveMessage: (name: string) =>
    `${name} va a los pacientes archivados: deja de aparecer en el listado y lo podés reactivar desde Pacientes, en «Ver archivados». Sus datos, los turnos, la historia clínica y el historial se conservan. Si usaba el portal, se desvincula su cuenta.`,
  restoreTitle: "Reactivar paciente",
  restoreMessage: (name: string) => `${name} vuelve a aparecer en el listado de pacientes.`,
  restoreConfirm: "Reactivar",
  archived: "Paciente archivado",
  restored: "Paciente reactivado",
  archiveError: "No pudimos archivar el paciente",
  restoreError: "No pudimos reactivar el paciente",
} as const;

// El diálogo L9 baja recién al pedirlo (molde de FC-3d en el hero: casi nadie lo abre y arrastra `Modal`).
const loadArchiveDialog = () => import("@/components/patients/archive-patient-dialog");
const ArchivePatientDialog = dynamic(() => loadArchiveDialog().then((m) => m.ArchivePatientDialog), { ssr: false });

/** La action que dispara el diálogo L9 (single). */
async function archiveWithPlans(patientId: string, plansAction: PatientArchivePlansAction): Promise<ArchivePatientResult> {
  const r = await setPatientArchived({ id: patientId, archived: true, plansAction });
  if (!r.ok) return { ok: false, error: r.error };
  // PF-0d: sin `router.refresh()`; la action revalida. PP-W3F7: el aviso de la plata a resolver viaja.
  return r.notice ? { ok: true, notice: r.notice } : { ok: true };
}

export function usePatientArchiveFlow(input: {
  patientId: string;
  archived: boolean;
  patientName?: string;
  /** Planes vivos si el caller los conoce; `null` = no se sabe → con `planes` se pregunta. */
  livePlanCount?: number | null;
}) {
  const { patientId, archived, livePlanCount = null } = input;
  const name = input.patientName?.trim() || "El paciente";
  const [askPlans, setAskPlans] = useState(false);
  const save = useSaveAction();
  // Opcional (molde de AUS-U2-H1): la fila también se monta suelta en render tests, sin `ConfirmProvider`. En la app
  // siempre hay provider (layout); sin él no hay respuesta segura, así que no se archiva (falla cerrado).
  const confirm = useOptionalConfirm();
  const toast = useToast();
  const plansEnabled = useTenantModules().has("planes");

  const start = async () => {
    if (save.busy) return;
    if (!archived) {
      let mod: Awaited<ReturnType<typeof loadArchiveDialog>>;
      try {
        mod = await loadArchiveDialog();
      } catch {
        // Sin el chunk (red caída) no se archiva a ciegas: con planes vivos el server pausaría sin preguntar (molde del hero).
        toast.error(PATIENT_ARCHIVE_UI_COPY.archiveError, { description: "Revisá la conexión y probá de nuevo." });
        return;
      }
      if (mod.shouldAskArchivePlans({ plansEnabled, livePlanCount })) {
        setAskPlans(true);
        return;
      }
    }
    if (!confirm) return;
    const ok = await confirm(
      archived
        ? {
            title: PATIENT_ARCHIVE_UI_COPY.restoreTitle,
            message: PATIENT_ARCHIVE_UI_COPY.restoreMessage(name),
            confirmLabel: PATIENT_ARCHIVE_UI_COPY.restoreConfirm,
          }
        : {
            title: PATIENT_ARCHIVE_UI_COPY.archiveTitle,
            message: PATIENT_ARCHIVE_UI_COPY.archiveMessage(name),
            confirmLabel: PATIENT_ARCHIVE_UI_COPY.archiveConfirm,
            tone: "danger",
          }
    );
    if (!ok) return;
    // PF-0d: sin `router.refresh()`: `setPatientArchived` revalida "/pacientes" y la ficha.
    void save.run(() => setPatientArchived({ id: patientId, archived: !archived }), {
      success: archived ? PATIENT_ARCHIVE_UI_COPY.restored : PATIENT_ARCHIVE_UI_COPY.archived,
      errorTitle: archived ? PATIENT_ARCHIVE_UI_COPY.restoreError : PATIENT_ARCHIVE_UI_COPY.archiveError,
    });
  };

  // Montado solo abierto: cada apertura arranca limpia (default pausar). El `Modal` va por portal a body (C-PF6).
  const dialog = askPlans ? (
    <ArchivePatientDialog
      open
      onClose={() => setAskPlans(false)}
      patientName={input.patientName}
      livePlanCount={livePlanCount}
      successToast={PATIENT_ARCHIVE_UI_COPY.archived}
      onConfirm={(plansAction) => archiveWithPlans(patientId, plansAction)}
    />
  ) : null;

  return { start, pending: save.busy, dialog };
}

/**
 * Botón «Eliminar paciente» / «Reactivar paciente» para el perfil `admin` (handoff HF-ARC → `PatientAdminHero`). Solo
 * se monta con el `canEdit` del perfil `admin` (= `patients.editAdmin`, el mismo corte que `canArchivePatient` para un
 * `admin`): Facturación no lo ve.
 */
export function PatientArchiveButton({
  patientId,
  patientName,
  archived,
  className,
  style,
}: {
  patientId: string;
  patientName?: string;
  archived: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const flow = usePatientArchiveFlow({ patientId, archived, patientName });
  return (
    <>
      <Button
        variant="ghost"
        onClick={() => void flow.start()}
        busy={flow.pending}
        busyText="Guardando…"
        className={className}
        style={archived ? style : { color: "var(--danger-fg)", ...style }}
      >
        {archived ? PATIENT_ARCHIVE_UI_COPY.restoreAction : PATIENT_ARCHIVE_UI_COPY.archiveAction}
      </Button>
      {flow.dialog}
    </>
  );
}

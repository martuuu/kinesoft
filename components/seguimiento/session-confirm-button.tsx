"use client";

/**
 * BC2 W3 · U-PLAN (C-HCR6) · «Confirmar» la sesión que cargó un suplente (`confirmSessionClinical`).
 *
 * Aparte y lazy (`next/dynamic` desde `session-detail.tsx`): solo lo ve el responsable o alguien del equipo con una
 * sesión pendiente, así que no suma al primer pintado de /seguimiento/[id] ni arrastra el módulo de permisos a quien no
 * lo usa. Sin `useConfirm`: confirmar no es destructivo (handoff de R-SES). La barrera es el server (equipo del plan,
 * nunca el autor, CAS sobre `clinicalConfirmedAt IS NULL`).
 */
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { confirmSessionClinical } from "@/lib/clinical-grants";
import { SESSION_CLINICAL_UI_COPY as COPY } from "@/components/seguimiento/session-clinical-model";

export function SessionConfirmButton({ sessionId, disabled = false }: { sessionId: string; disabled?: boolean }) {
  const router = useRouter();
  // Hook propio: no comparte la compuerta con la meta de la sesión (cerrar / guardar anotaciones).
  const save = useSaveAction();

  const confirmSession = async (): Promise<void> => {
    if (save.busy) return;
    const out = await save.run(() => confirmSessionClinical({ sessionId }), { key: "confirm", success: COPY.confirmed });
    // refresh-ok: `confirmSessionClinical` revalida el perfil del paciente, no /seguimiento/[id] (el chip quedaría).
    if (out.kind === "ok") router.refresh();
  };

  return (
    <Button
      variant="ghost"
      onClick={() => void confirmSession()}
      disabled={disabled || save.busy}
      busy={save.isBusy("confirm")}
      busyText={COPY.confirming}
    >
      {COPY.confirm}
    </Button>
  );
}

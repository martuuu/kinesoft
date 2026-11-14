"use client";

/**
 * BC2 W3 · U-VIS · «Dejar de compartir todo» con UN profesional sobre UN paciente (D-HCR-2, `revokeAllClinicalGrants`):
 * corta el atajo «Compartir mi historia clínica con…» y, si todavía hay fichas o archivos compartidos de a uno con esa
 * persona, PREGUNTA de nuevo antes de revocarlos (`includeRecords: true`). El orden lo fija `revokeAllFlow` (puro,
 * [HCR-UVIS5]): cada `confirm` va ANTES de su `save.run`, nunca adentro (ratchet cf5-confirm-before-await).
 */
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { revokeAllClinicalGrants } from "@/lib/clinical-grants";
import { CLINICAL_SHARE_COPY, revokeAllFlow } from "./logic";
import type { RevokeAllClinicalGrantsButtonProps } from "./types";

export function RevokeAllClinicalGrantsButton({
  patientId,
  grantee,
  authorPractitionerId,
  disabled,
  label,
  onDone,
}: RevokeAllClinicalGrantsButtonProps) {
  const confirm = useConfirm();
  const save = useSaveAction();
  const toast = useToast();
  const name = grantee.name;

  const onClick = async () => {
    const result = await revokeAllFlow({
      name,
      confirm,
      revoke: (includeRecords) =>
        save.run(
          () =>
            revokeAllClinicalGrants({
              patientId,
              granteePractitionerId: grantee.practitionerId,
              includeRecords,
              ...(authorPractitionerId ? { authorPractitionerId } : {}),
            }),
          {
            key: "revoke-all",
            // Sin toast si todavía falta preguntar por los de a uno (la segunda pregunta ya cuenta lo que pasó).
            success: (d) => (d.remainingRecords > 0 && !includeRecords ? null : CLINICAL_SHARE_COPY.revokeAllDone(name)),
          }
        ),
    });
    if (!result) return;
    // Dijo «Dejarlos así»: el atajo ya se cortó (la primera llamada no avisó porque faltaba preguntar).
    if (result.remainingRecords > 0) toast.success(CLINICAL_SHARE_COPY.revokeAllPartial(name));
    onDone?.(result);
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled || save.busy}
      busy={save.isBusy("revoke-all")}
      busyText={CLINICAL_SHARE_COPY.stopBusy}
      aria-label={CLINICAL_SHARE_COPY.revokeAllAria(name)}
      onClick={() => void onClick()}
    >
      {label ?? CLINICAL_SHARE_COPY.revokeAll}
    </Button>
  );
}

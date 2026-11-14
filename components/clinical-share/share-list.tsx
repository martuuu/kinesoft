"use client";

/**
 * BC2 W3 · U-VIS · «Compartida con»: un renglón por destinatario con «Dejar de compartir» (`revokeClinicalGrant`; el
 * grant se revoca, nunca se borra, C-HCR5). Confirma con `useConfirm` ANTES de `save.run` (ratchet
 * cf5-confirm-before-await). Quien lo ve por el atajo «Compartir mi historia clínica con…» sale sin botón: eso se corta
 * con «Dejar de compartir todo» desde el paciente (D-HCR-2).
 *
 * Sirve para fichas, archivos y planes (U-PLAN: grants `PLAN`; `PLAN_HANDOFF` = «Sigue el plan (era el responsable)»).
 * Solo nombres de profesionales: nada clínico.
 */
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { revokeClinicalGrant } from "@/lib/clinical-grants";
import { CLINICAL_SHARE_COPY } from "./logic";
import type { ClinicalShareListProps } from "./types";

const row = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  minHeight: 36,
  padding: "4px 0",
  fontSize: 13,
  color: "var(--navy-900)",
} as const;
const sub = { fontSize: 11.5, color: "var(--navy-500)" } as const;
const linkBtn = {
  background: "transparent",
  border: "none",
  padding: "8px 6px",
  fontSize: 12,
  fontWeight: 600,
  color: "var(--danger-fg)",
  cursor: "pointer",
  marginLeft: "auto",
} as const;

export function ClinicalShareList({ grants, viaAuthor = [], subject = "NOTE", readOnly, onChanged }: ClinicalShareListProps) {
  const confirm = useConfirm();
  const save = useSaveAction();

  const stop = async (grantId: string, name: string) => {
    if (!(await confirm(CLINICAL_SHARE_COPY.stopConfirm(name, subject)))) return;
    const out = await save.run(() => revokeClinicalGrant({ grantId }), {
      key: grantId,
      success: CLINICAL_SHARE_COPY.stopped(name),
    });
    if (out.kind === "ok") onChanged?.();
  };

  // Quien tiene el atajo Y un permiso de este registro: «Dejar de compartir» corta solo este; lo sigue viendo por el
  // atajo, y se lo decimos en el mismo renglón.
  const viaAuthorIds = new Set(viaAuthor.map((p) => p.practitionerId));

  if (grants.length === 0 && viaAuthor.length === 0) {
    return <p style={{ ...sub, margin: 0 }}>{CLINICAL_SHARE_COPY.empty(subject)}</p>;
  }

  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label={CLINICAL_SHARE_COPY.sharedWith(subject)}>
      {grants.map((g) => (
        <li key={g.id} style={row}>
          <span style={{ display: "flex", flexDirection: "column" }}>
            <span>{g.grantee.name}</span>
            {g.source === "PLAN_HANDOFF" && <span style={sub}>{CLINICAL_SHARE_COPY.planHandoff}</span>}
            {viaAuthorIds.has(g.grantee.practitionerId) && <span style={sub}>{CLINICAL_SHARE_COPY.viaAuthor}</span>}
          </span>
          {!readOnly && (
            <button
              type="button"
              style={linkBtn}
              disabled={save.busy}
              aria-busy={save.isBusy(g.id) || undefined}
              aria-label={CLINICAL_SHARE_COPY.stopSharingWith(g.grantee.name)}
              onClick={() => void stop(g.id, g.grantee.name)}
            >
              {save.isBusy(g.id) ? CLINICAL_SHARE_COPY.stopBusy : CLINICAL_SHARE_COPY.stopSharing}
            </button>
          )}
        </li>
      ))}
      {viaAuthor
        .filter((p) => !grants.some((g) => g.grantee.practitionerId === p.practitionerId))
        .map((p) => (
          <li key={`a-${p.practitionerId}`} style={row}>
            <span style={{ display: "flex", flexDirection: "column" }}>
              <span>{p.name}</span>
              <span style={sub}>{CLINICAL_SHARE_COPY.viaAuthor}</span>
            </span>
          </li>
        ))}
    </ul>
  );
}

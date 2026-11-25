"use client";

/**
 * GA WA2 · WA2-U-CLINIC (W3a, D-WA2-4) · «Números de los profesionales» en Configuración → WhatsApp.
 *
 * Qué ve el Titular: cada número propio vivo de un profesional (el remitente de sus turnos cuando el consultorio no tiene
 * uno activo, D-WA2-1) con su estado, los últimos 4 dígitos (nunca el número completo: es el celular de una persona),
 * la calidad de Meta, cuántas plantillas tiene aprobadas y si sigue en la app (coexistencia). Puede desconectarlo:
 * `useConfirm` ANTES del `run` (CF5 H-E2E2-2) y `disconnectWhatsApp({ accountId })` con step-up.
 *
 * Solo lectura de lo demás: la respuesta automática y los avisos de esa cuenta los decide su profesional en «Mi
 * WhatsApp» (la action no deja que el Titular los escriba). La lista la trae `getWhatsAppPanel` solo para el Titular
 * (`account.owner`); a otro le llega vacía y el panel no la muestra.
 */
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { useStepUpAction } from "@/components/account/step-up-modal";
import { disconnectWhatsApp } from "@/lib/whatsapp-actions";
import { WA_ACCOUNT_STATUS_LABEL, WA_PRACTITIONER_ACCOUNT_COPY } from "@/lib/whatsapp/copy";
import type { WaPractitionerAccountRow } from "@/lib/whatsapp/account-types";
import { useSaveAction } from "@/hooks/use-save-action";
import { ErrorBox } from "../controls";
import { useTrackedConfirm } from "./use-tracked-confirm";
import {
  WA2_PANEL_COPY,
  WA_U1_COPY,
  disconnectPractitionerAccountFlow,
  practitionerDisconnectConfirm,
  qualityLabel,
  templatesTone,
} from "./whatsapp-panel-logic";

export function WhatsAppPractitionerAccounts({
  rows,
  onChanged,
}: {
  rows: readonly WaPractitionerAccountRow[];
  /** Recargar el panel después de desconectar. */
  onChanged: () => Promise<void>;
}) {
  const [confirm] = useTrackedConfirm();
  const runStepUp = useStepUpAction();
  const save = useSaveAction({ errorTo: "none" });
  const [error, setError] = useState<string | null>(null);

  async function onDisconnect(row: WaPractitionerAccountRow) {
    setError(null);
    // Confirmar primero, fuera de la transition del `run` (si no, el diálogo no aparece: CF5 H-E2E2-2).
    if (!(await confirm(practitionerDisconnectConfirm(row)))) return;
    const o = await save.run(
      async () => {
        const r = await disconnectPractitionerAccountFlow({ row, confirm: async () => true, runStepUp, disconnect: disconnectWhatsApp });
        if (r?.ok) await onChanged();
        return r;
      },
      { key: row.accountId, success: (d) => WA2_PANEL_COPY.practitionerDisconnected(row.practitionerName, d.cancelledMessages) }
    );
    if (o.kind === "rejected" || o.kind === "thrown") setError(o.error);
  }

  return (
    <Card style={{ padding: 18, display: "grid", gap: 12 }} data-wa-practitioner-accounts={rows.length}>
      <EyebrowLabel>{WA_PRACTITIONER_ACCOUNT_COPY.clinicListTitle}</EyebrowLabel>
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>{WA2_PANEL_COPY.practitionersHint}</p>
      {rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)" }}>{WA_PRACTITIONER_ACCOUNT_COPY.clinicListEmpty}</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
          {rows.map((r) => (
            <li
              key={r.accountId}
              data-wa-practitioner-account={r.accountId}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
                paddingTop: 10,
                borderTop: "1px solid var(--line)",
              }}
            >
              <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)", overflowWrap: "anywhere" }}>{r.practitionerName}</span>
                  <span style={{ fontSize: 13, color: "var(--navy-700)", fontVariantNumeric: "tabular-nums" }}>{WA2_PANEL_COPY.phoneMasked(r.phoneLast4)}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Tag tone={r.status === "ACTIVE" ? "lime" : r.status === "SETUP" ? "sky" : "soft"}>{WA_ACCOUNT_STATUS_LABEL[r.status]}</Tag>
                  <Tag tone={templatesTone(r)} variant="outline">
                    {WA2_PANEL_COPY.templatesCount(r.templatesApproved, r.templatesTotal)}
                  </Tag>
                  {r.coexistence && (
                    <Tag tone="sky" variant="outline">
                      {WA2_PANEL_COPY.coexistenceBadge}
                    </Tag>
                  )}
                  <span style={{ fontSize: 12.5, color: "var(--navy-500)" }}>
                    {WA_U1_COPY.quality}: {qualityLabel(r.qualityRating)}
                  </span>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`${WA_PRACTITIONER_ACCOUNT_COPY.ownerDisconnect}: ${r.practitionerName}`}
                disabled={save.busy}
                busy={save.isBusy(r.accountId)}
                busyText="Desconectando…"
                onClick={() => void onDisconnect(r)}
              >
                {WA2_PANEL_COPY.practitionerDisconnect}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </Card>
  );
}

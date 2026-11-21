"use client";

/**
 * BC2 W3 · U-CFG (C-HCR7) · Configuración → Usuarios → «Historia clínica de quien ya no atiende».
 *
 * El Titular (o el co-titular: `account.manage`) elige, por cada profesional que dejó de atender y tiene historia
 * clínica, a quién se la pasa. Lo que llega al cliente es `CustodyCandidatesView`: nombres de profesionales y conteos,
 * nunca contenido ni pacientes (C-HCR7). La escritura pide 2FA por el flujo de step-up existente
 * (`useSaveAction({ stepUp: true })` + el `StepUpProvider` que monta `UsersPanel`) y confirma con `useConfirm` ANTES
 * del `save.run` (ratchet `cf5-confirm-before-await`).
 *
 * La lista se pide al montar (como «Diagnósticos propios» de «Mis fichas»): la pestaña Usuarios ya es un chunk diferido
 * de /configuracion y la página no tiene que leer nada nuevo. Sin candidatos no se dibuja nada.
 *
 * GA SET-2GE (§2.2 `acceso-hc#custodia`, §2.4 `hc.custodia`): su hogar pasó a «Acceso a la historia clínica», donde es
 * una de las dos secciones de la pestaña. Ahí se monta con `showEmpty`: sin candidatos se ve el título con «no hay
 * nada que transferir» y, mientras carga, el lugar reservado (antes no había nada y la pestaña parecía cortada). Sin
 * `showEmpty` sigue como siempre (nada sin candidatos), para quien la monte en otro lado.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { listCustodyCandidates, transferClinicalCustody } from "@/lib/clinical-grants";
import type { CustodyCandidateDTO, CustodyCandidatesView } from "@/lib/clinical-grants-types";
import { ErrorBox } from "../controls";
import { ScopeTag } from "../scope-tag";
import {
  CUSTODY_COPY,
  candidateSummary,
  custodiansLine,
  custodyConfirmCopy,
  custodyRecipientOptions,
  custodySuccessCopy,
} from "./custody-transfer-logic";

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ready"; view: CustodyCandidatesView };

/** Sin candidatos, con `showEmpty` (Acceso a la historia clínica). */
export const CUSTODY_EMPTY_COPY = "Nadie dejó de atender con historia clínica a su cargo: no hay nada que transferir.";

export function CustodyTransferCard({
  selfPractitionerId,
  showEmpty = false,
}: {
  selfPractitionerId: string | null;
  /** GA SET-2GE: la sección se ve aunque no haya candidatos (y reserva su lugar mientras carga). */
  showEmpty?: boolean;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const reload = useCallback(() => {
    listCustodyCandidates()
      .then((r) => setLoad(r.ok ? { kind: "ready", view: r.data } : { kind: "error" }))
      .catch(() => setLoad({ kind: "error" }));
  }, []);
  useEffect(() => reload(), [reload]);

  if (load.kind === "loading") {
    // `aria-busy` y la altura de la tarjeta vacía: que no salte el resto de la pestaña cuando llega la lista.
    return showEmpty ? <Card aria-busy="true" data-custody-transfer="loading" style={{ padding: 20, minHeight: 96 }}>{null}</Card> : null;
  }
  if (load.kind === "error") {
    return (
      <Card style={{ padding: 20 }} data-custody-transfer="error">
        <CustodyHead />
        <div style={{ marginTop: 10, display: "grid", gap: 10, justifyItems: "start" }}>
          <ErrorBox>{CUSTODY_COPY.loadFailed}</ErrorBox>
          <Button variant="ghost" onClick={() => { setLoad({ kind: "loading" }); reload(); }}>
            {CUSTODY_COPY.retry}
          </Button>
        </div>
      </Card>
    );
  }
  return <CustodyTransferList view={load.view} selfPractitionerId={selfPractitionerId} onChanged={reload} showEmpty={showEmpty} />;
}

/** Título con su alcance (D-SET-6): la historia clínica que se transfiere es del consultorio, no de quien la pasa. */
function CustodyHead({ id }: { id?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
      <EyebrowLabel>
        <span id={id}>{CUSTODY_COPY.eyebrow}</span>
      </EyebrowLabel>
      <ScopeTag scope="consultorio" />
    </div>
  );
}

/** Presentación (exportada para el render test): una fila por profesional que se fue. Sin candidatos, nada. */
export function CustodyTransferList({
  view,
  selfPractitionerId,
  onChanged,
  showEmpty = false,
}: {
  view: CustodyCandidatesView;
  selfPractitionerId: string | null;
  onChanged: () => void;
  showEmpty?: boolean;
}) {
  const headingId = useId();
  const empty = view.candidates.length === 0;
  if (empty && !showEmpty) return null;
  return (
    // GA SET-2GE (C-SET6): el hogar de `hc.custodia` es esta tarjeta (vacía o con candidatos).
    <Card style={{ padding: 0, overflow: "hidden" }} data-custody-transfer={empty ? "empty" : ""} data-set-home="hc.custodia">
      <section aria-labelledby={headingId}>
        <header style={{ padding: "16px 20px", borderBottom: empty ? undefined : "1px solid rgba(15,30,51,0.06)" }}>
          <CustodyHead id={headingId} />
          <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--navy-500)", lineHeight: 1.45 }}>{CUSTODY_COPY.intro}</p>
          {empty ? (
            <p data-custody-empty style={{ margin: "10px 0 0", fontSize: 13, color: "var(--navy-700)", lineHeight: 1.45 }}>
              {CUSTODY_EMPTY_COPY}
            </p>
          ) : (
            <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--navy-500)", lineHeight: 1.45 }}>{CUSTODY_COPY.countsOnly}</p>
          )}
        </header>
        {!empty && <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {view.candidates.map((c) => (
            <CustodyRow
              key={c.practitionerId}
              candidate={c}
              recipients={custodyRecipientOptions(view.recipients, c.practitionerId, selfPractitionerId)}
              onChanged={onChanged}
            />
          ))}
        </ul>}
      </section>
    </Card>
  );
}

function CustodyRow({
  candidate,
  recipients,
  onChanged,
}: {
  candidate: CustodyCandidateDTO;
  recipients: ReturnType<typeof custodyRecipientOptions>;
  onChanged: () => void;
}) {
  const [to, setTo] = useState("");
  const selectId = useId();
  const summaryId = useId();
  const confirm = useConfirm();
  // Error debajo de la fila; éxito con toast (la fila se recarga con los conteos nuevos).
  const save = useSaveAction({ stepUp: true, errorTo: "inline" });
  const target = recipients.find((r) => r.practitionerId === to) ?? null;

  const transfer = async () => {
    if (!target || save.busy) return;
    // `useConfirm` ANTES del primer await de `save.run` (CF5-E2E2): adentro de la transition se cuelga.
    const ok = await confirm(custodyConfirmCopy(candidate, target));
    if (!ok) return;
    const out = await save.run(
      () => transferClinicalCustody({ fromPractitionerId: candidate.practitionerId, toPractitionerId: target.practitionerId }),
      { key: "custody", success: (d) => custodySuccessCopy(d, candidate.name, target.name) }
    );
    if (out.kind === "ok") {
      setTo("");
      onChanged();
    }
  };

  return (
    <li style={{ padding: "14px 20px", borderTop: "1px solid rgba(15,30,51,0.04)", display: "grid", gap: 8 }}>
      <div id={summaryId}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>{candidate.name}</div>
        <div style={{ fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>
          {candidateSummary(candidate)}. {custodiansLine(candidate)}
        </div>
      </div>
      {recipients.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{CUSTODY_COPY.noRecipients}</div>
      ) : (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label htmlFor={selectId} style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--navy-700)", minWidth: 0, flex: "1 1 200px" }}>
            {CUSTODY_COPY.recipientLabel}
            <select
              id={selectId}
              value={to}
              disabled={save.busy}
              aria-describedby={summaryId}
              onChange={(e) => setTo(e.target.value)}
              style={{
                padding: "8px 10px",
                minHeight: 44,
                borderRadius: 10,
                border: "1px solid rgba(15,30,51,0.1)",
                background: "rgba(255,255,255,0.7)",
                fontSize: 13,
                // ZB-20: en escritorio ocupaba ~1100 px; a 390 sigue a lo ancho (el `min` lo deja en 100 %).
                maxWidth: "min(100%, 360px)",
              }}
            >
              <option value="">{CUSTODY_COPY.recipientPlaceholder}</option>
              {recipients.map((r) => (
                <option key={r.practitionerId} value={r.practitionerId}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="primary"
            disabled={!target}
            busy={save.isBusy("custody")}
            busyText={CUSTODY_COPY.transferring}
            onClick={() => void transfer()}
            aria-describedby={summaryId}
          >
            {CUSTODY_COPY.transfer}
          </Button>
        </div>
      )}
      {save.error && <ErrorBox>{save.error}</ErrorBox>}
    </li>
  );
}

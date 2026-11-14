"use client";

/**
 * BC2 W3 · U-PLAN (C-HCR6, D-HCR-3) · «Equipo del plan» y «Seguir el plan con…» dentro de la PlanCard.
 *
 * Se carga con `next/dynamic` desde la card (no está en el primer pintado del perfil) y se monta solo con la card
 * abierta y para quien es del equipo o puede compartir (`PlanDTO.clinical`, ver `plan-team-model.ts`).
 *   - El responsable (o su custodio) ve quién sigue el plan, lo comparte y lo deja de compartir: los permisos que maneja
 *     salen de `listPatientClinicalGrants` (solo ids y nombres) filtrados por este plan.
 *   - Un miembro del equipo que no lo maneja ve al responsable y que él lo sigue (sin pedir nada al server).
 * Escrituras con `useSaveAction`; «Dejar de compartir» con `useConfirm` ANTES del primer await (es destructivo).
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { listPatientClinicalGrants, revokeClinicalGrant, shareClinicalPlan } from "@/lib/clinical-grants";
import type { ClinicalGrantPerson } from "@/lib/clinical-grants-types";
import {
  PLAN_TEAM_COPY as COPY,
  planFollowCandidates,
  planFollowDoneMessage,
  planFollowers,
  planStopConfirmTitle,
  type PlanClinicalFlags,
  type PlanFollower,
} from "@/components/planes/plan-team-model";

export type PlanTeamSectionProps = {
  programId: string;
  patientId: string;
  /** `PlanDTO.practitionerId` (null = legacy: el responsable es el a cargo del paciente). */
  responsiblePractitionerId: string | null;
  responsibleName: string | null;
  flags: PlanClinicalFlags;
};

type TeamState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; followers: PlanFollower[]; recipients: ClinicalGrantPerson[] };

export function PlanTeamSection({ programId, patientId, responsiblePractitionerId, responsibleName, flags }: PlanTeamSectionProps) {
  const confirm = useConfirm();
  const save = useSaveAction();
  const [state, setState] = useState<TeamState>(flags.canShare ? { status: "loading" } : { status: "idle" });
  const [followOpen, setFollowOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!flags.canShare) return;
    let alive = true;
    setState({ status: "loading" });
    // Lectura (no es un guardado): sin `useSaveAction`. Un throw (sin red, deploy nuevo) queda en «Reintentar».
    listPatientClinicalGrants({ patientId })
      .then((r) => {
        if (!alive) return;
        if (!r.ok) return setState({ status: "error" });
        setState({ status: "ready", followers: planFollowers(r.data.grants, programId), recipients: r.data.recipients });
      })
      .catch(() => alive && setState({ status: "error" }));
    return () => {
      alive = false;
    };
  }, [flags.canShare, patientId, programId, reloadKey]);

  const stop = async (f: PlanFollower): Promise<void> => {
    if (save.busy) return;
    const ok = await confirm({
      title: planStopConfirmTitle(f.name),
      message: COPY.stopMessage,
      confirmLabel: COPY.stopConfirmLabel,
      cancelLabel: "Volver",
      tone: "danger",
    });
    if (!ok) return;
    const out = await save.run(() => revokeClinicalGrant({ grantId: f.grantId }), { key: `stop:${f.grantId}`, success: COPY.stopped });
    if (out.kind === "ok") reload();
  };

  return (
    <>
      <PlanTeamBody
        programId={programId}
        responsibleName={responsibleName}
        legacy={responsiblePractitionerId == null}
        flags={flags}
        state={state}
        isStopping={(grantId) => save.isBusy(`stop:${grantId}`)}
        busy={save.busy}
        onStop={(f) => void stop(f)}
        onFollow={() => setFollowOpen(true)}
        onRetry={reload}
      />
      {followOpen && state.status === "ready" && (
        <PlanFollowDrawer
          programId={programId}
          candidates={planFollowCandidates(state.recipients, state.followers, responsiblePractitionerId)}
          onClose={() => setFollowOpen(false)}
          onDone={() => {
            setFollowOpen(false);
            reload();
          }}
        />
      )}
    </>
  );
}

/** Presentación pura (la prueba el render test sin red). */
export function PlanTeamBody({
  programId,
  responsibleName,
  legacy,
  flags,
  state,
  isStopping = () => false,
  busy = false,
  onStop,
  onFollow,
  onRetry,
}: {
  programId: string;
  responsibleName: string | null;
  legacy: boolean;
  flags: PlanClinicalFlags;
  state: TeamState;
  isStopping?: (grantId: string) => boolean;
  busy?: boolean;
  onStop: (f: PlanFollower) => void;
  onFollow: () => void;
  onRetry: () => void;
}) {
  const titleId = `plan-team-${programId}`;
  const followers = state.status === "ready" ? state.followers : [];
  return (
    <section aria-labelledby={titleId} data-testid="plan-team" style={box}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <h4 id={titleId} style={heading}>
          {COPY.title}
        </h4>
        {flags.canShare && state.status === "ready" && (
          <Button variant="ghost" onClick={onFollow} disabled={busy} style={{ fontSize: 12, padding: "5px 10px" }}>
            {COPY.follow}
          </Button>
        )}
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
        {responsibleName && (
          <li style={row}>
            <span style={{ fontWeight: 600, color: "var(--navy-900)" }}>{responsibleName}</span>
            <span style={muted}>{legacy ? COPY.responsibleLegacy : COPY.responsible}</span>
          </li>
        )}
        {followers.map((f) => (
          <li key={f.grantId} style={row} data-testid="plan-follower">
            <span style={{ fontWeight: 600, color: "var(--navy-900)" }}>{f.name}</span>
            <span style={muted}>{f.handoff ? COPY.followsHandoff : COPY.follows}</span>
            <button
              type="button"
              style={stopBtn}
              disabled={busy}
              aria-busy={isStopping(f.grantId) || undefined}
              aria-label={`${COPY.stop}: ${f.name}`}
              onClick={() => onStop(f)}
            >
              {isStopping(f.grantId) ? COPY.stopBusy : COPY.stop}
            </button>
          </li>
        ))}
      </ul>
      {flags.canShare && state.status === "loading" && (
        <p role="status" style={muted}>
          {COPY.loading}
        </p>
      )}
      {flags.canShare && state.status === "error" && (
        <p role="alert" style={{ ...muted, color: "var(--danger-fg)" }}>
          {COPY.loadError}{" "}
          <button type="button" style={linkBtn} onClick={onRetry}>
            {COPY.retry}
          </button>
        </p>
      )}
      {flags.canShare && state.status === "ready" && followers.length === 0 && <p style={muted}>{COPY.onlyResponsible}</p>}
      {/* Del equipo sin manejarlo (sigue por un PLAN o es custodio de otro): lo dice, sin listar a nadie más. */}
      {flags.team && !flags.canShare && <p style={muted}>{COPY.youFollow}</p>}
    </section>
  );
}

function PlanFollowDrawer({
  programId,
  candidates,
  onClose,
  onDone,
}: {
  programId: string;
  candidates: ClinicalGrantPerson[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [localError, setLocalError] = useState<string | null>(null);
  const save = useSaveAction({ errorTo: "inline" });
  const legendId = `plan-follow-legend-${programId}`;

  const toggle = (id: string) => {
    setLocalError(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async (): Promise<void> => {
    if (save.busy) return;
    if (selected.size === 0) {
      setLocalError(COPY.followPickOne);
      return;
    }
    const out = await save.run(() => shareClinicalPlan({ programId, granteePractitionerIds: [...selected] }), {
      key: "follow",
      success: (d) => planFollowDoneMessage(d),
    });
    if (out.kind === "ok") onDone();
  };

  const error = localError ?? save.error;
  return (
    <Drawer open onClose={onClose} title={COPY.followTitle} width={440} dirty={selected.size > 0 && !save.busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        style={{ display: "grid", gap: 12 }}
      >
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>{COPY.followHint}</p>
        {candidates.length === 0 ? (
          <p role="status" style={{ margin: 0, fontSize: 13, color: "var(--navy-700)" }}>
            {COPY.followNoCandidates}
          </p>
        ) : (
          <fieldset aria-describedby={error ? `${legendId}-error` : undefined} style={{ border: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
            <legend id={legendId} style={{ ...heading, marginBottom: 6 }}>
              {COPY.followLegend}
            </legend>
            {candidates.map((c) => (
              <label key={c.practitionerId} style={checkRow}>
                <input
                  type="checkbox"
                  name="grantee"
                  value={c.practitionerId}
                  checked={selected.has(c.practitionerId)}
                  onChange={() => toggle(c.practitionerId)}
                  disabled={save.busy}
                />
                <span>{c.name}</span>
              </label>
            ))}
          </fieldset>
        )}
        {error && (
          <p id={`${legendId}-error`} role="alert" style={errorBox}>
            {error}
          </p>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {candidates.length > 0 && (
            <Button
              type="submit"
              variant="primary"
              disabled={save.busy}
              busy={save.isBusy("follow")}
              busyText={COPY.followBusy}
              style={{ width: "100%", justifyContent: "center" }}
            >
              {COPY.followSubmit}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose} disabled={save.busy} style={{ width: "100%", justifyContent: "center" }}>
            Cancelar
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

const box: React.CSSProperties = {
  display: "grid",
  gap: 8,
  padding: 12,
  borderRadius: 12,
  border: "1px solid rgba(15,30,51,0.06)",
  background: "rgba(246,249,253,0.7)",
};

const heading: React.CSSProperties = {
  margin: 0,
  fontSize: 11,
  fontWeight: 700,
  color: "var(--navy-500)",
  letterSpacing: "0.06em",
  textTransform: "uppercase",
};

const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12.5 };

const muted: React.CSSProperties = { margin: 0, fontSize: 12, color: "var(--navy-500)" };

const stopBtn: React.CSSProperties = {
  marginLeft: "auto",
  background: "transparent",
  border: "1px solid rgba(15,30,51,0.08)",
  borderRadius: 999,
  padding: "4px 10px",
  fontSize: 11.5,
  fontWeight: 600,
  color: "var(--danger-fg)",
  cursor: "pointer",
};

const linkBtn: React.CSSProperties = {
  background: "transparent",
  border: "none",
  padding: 0,
  color: "var(--sky-700)",
  fontWeight: 700,
  fontSize: 12,
  cursor: "pointer",
};

const checkRow: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  minHeight: 40,
  padding: "4px 6px",
  borderRadius: 8,
  fontSize: 13.5,
  color: "var(--navy-900)",
  cursor: "pointer",
};

const errorBox: React.CSSProperties = {
  margin: 0,
  padding: 10,
  borderRadius: 10,
  background: "var(--danger-bg)",
  color: "var(--danger-fg)",
  fontSize: 12.5,
};

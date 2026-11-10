"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { generatePlanBookings, previewGeneratePlanBookings } from "@/lib/plans-adopt";
import type { PlanPreview, PlanPreviewRow, PlanRowResolution } from "@/lib/plans-types";
import {
  effectiveRowResolution,
  planRowDateLabel,
  planRowStatus,
  resolutionOptions,
} from "@/components/planes/plan-preview-table";
import { SEGUIMIENTO_COPY, SEGUIMIENTO_SAVE_COPY, scheduleOutcome } from "@/components/seguimiento/seguimiento-model";

/**
 * "Agendar" de una sesión "sin turno" desde Seguimiento (S20, C13).
 *
 * Camino del motor (S25a), sin reglas propias: `previewGeneratePlanBookings
 * ({programId, sessionIds:[id]})` clasifica la fecha planificada (libre,
 * sobreturno, fuera de horario, ya pasó…) y propone las resoluciones
 * permitidas; `generatePlanBookings` commitea con el `stateToken`. Si la
 * agenda cambió → `stale-preview` con un preview fresco y el aviso C13.
 * Estados y opciones salen de los builders puros de "Revisá los turnos"
 * (`plan-preview-table.tsx`, S18p), así el copy es el mismo que en el editor.
 *
 * Es una sola fila: no se monta el editor entero (Drawer de 600 px) para
 * elegir un horario. El gate es `plans.schedule` en el server; la página
 * solo ofrece el botón si `listSchedulablePlanSessions` la devolvió.
 */
export function ScheduleSessionModal({
  open,
  onClose,
  onScheduled,
  programId,
  sessionId,
  sessionLabel,
}: {
  open: boolean;
  onClose: () => void;
  onScheduled: () => void;
  programId: string;
  sessionId: string;
  /** "Sesión 3 de 10". */
  sessionLabel: string;
}) {
  const confirm = useConfirm();
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [choice, setChoice] = useState<PlanRowResolution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(false);
  // CF5-H (§32): antes era una transition async sin try; un throw (sin red) mostraba «Algo salió mal» con el modal abierto.
  // `scheduleOutcome` sigue decidiendo qué se muestra: la action nunca es «rejected» para el hook (el resultado del
  // motor va entero como `data`), así el estado stale/confirm/error se maneja acá igual que antes; solo un throw lo
  // pinta el hook (`save.error`). Re-render: (c) `onScheduled` refresca la página.
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPreview(null);
    setChoice(null);
    setError(null);
    setStale(false);
    setLoading(true);
    previewGeneratePlanBookings({ programId, sessionIds: [sessionId] })
      .then((r) => {
        if (!alive) return;
        if (r.ok) setPreview(r.preview);
        else setError(r.error);
      })
      .catch(() => alive && setError("No pudimos revisar la agenda. Reintentá en un momento."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, programId, sessionId]);

  const row: PlanPreviewRow | null = preview?.rows[0] ?? null;
  const options = row ? resolutionOptions(row) : [];
  const resolution = row ? (choice ?? effectiveRowResolution(row, {})) : null;
  const canSubmit = !!row && !!resolution && resolution.kind !== "none" && !pending && !loading;

  const submit = async () => {
    if (!preview || !resolution || !canSubmit) return;
    setError(null);
    const out = await save.run(
      async () => ({
        ok: true as const,
        data: await generatePlanBookings({
          programId,
          sessionIds: [sessionId],
          rows: [resolution],
          stateToken: preview.stateToken,
        }),
      }),
      {
        key: "schedule",
        success: (r) => {
          const o = scheduleOutcome(r);
          return o.kind === "done" ? (o.notice ? { title: o.message, description: o.notice } : o.message) : null;
        },
      }
    );
    if (out.kind !== "ok") return;
    const o = scheduleOutcome(out.data);
    if (o.kind === "done") {
      onScheduled();
      return;
    }
    if (o.kind === "stale") {
      setStale(true);
      setChoice(null);
      if (o.preview) setPreview(o.preview);
      return;
    }
    if (o.kind === "confirm") {
      // Hoy generar no pide confirmaciones; si el server empieza a pedirla,
      // se muestra y no se reenvía a ciegas.
      await confirm({ title: o.message, confirmLabel: "Entendido" });
      return;
    }
    setError(o.message);
  };

  const status = row ? planRowStatus(row) : null;
  const date = row ? planRowDateLabel(row.at) : null;

  return (
    <Modal open={open} onClose={onClose} title={SEGUIMIENTO_COPY.scheduleTitle} description={sessionLabel} width={480}>
      <div style={{ display: "grid", gap: 12 }}>
        {stale && (
          <p role="alert" style={notice}>
            {SEGUIMIENTO_COPY.scheduleStale}
          </p>
        )}
        {loading && <div style={{ fontSize: 13, color: "var(--navy-500)" }}>Revisando la agenda…</div>}
        {row && status && date && (
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ fontSize: 13, color: "var(--navy-900)" }}>
              <span style={{ fontWeight: 700 }}>
                {date.day} · {date.time}
              </span>{" "}
              <span style={{ color: "var(--navy-500)" }}>
                <span aria-hidden="true">{status.glyph} </span>
                {status.label}
              </span>
            </div>
            {/* T3 (C-AS3): en Planes el tope por intervalo es solo aviso, igual que en el preview del plan. */}
            {row.flags.overIntervalCap === true && <p style={notice}>Supera el tope de turnos del profesional</p>}
            {options.length === 0 || (options.length === 1 && options[0].value === "none") ? (
              <p style={notice}>{SEGUIMIENTO_COPY.scheduleNoSlot}</p>
            ) : (
              <label style={{ display: "grid", gap: 4, fontSize: 12, fontWeight: 600, color: "var(--navy-500)" }}>
                Qué hacemos
                <select
                  value={resolution?.kind ?? ""}
                  onChange={(e) => {
                    const o = options.find((x) => x.value === e.target.value);
                    if (o) setChoice(o.resolution);
                  }}
                  disabled={pending}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 10,
                    border: "1px solid rgba(15,30,51,0.12)",
                    fontSize: 13,
                    background: "#fff",
                    color: "var(--navy-900)",
                  }}
                >
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {(error ?? save.error) && (
          <div role="alert" style={{ ...notice, background: "var(--danger-bg)", color: "var(--danger-fg)", border: "none" }}>
            {error ?? save.error}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void submit()}
            disabled={!canSubmit}
            busy={save.isBusy("schedule")}
            busyText={SEGUIMIENTO_SAVE_COPY.scheduling}
          >
            {SEGUIMIENTO_COPY.scheduleConfirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const notice: React.CSSProperties = {
  margin: 0,
  padding: "8px 12px",
  borderRadius: 10,
  border: "1px solid var(--navy-200)",
  background: "var(--card-bg)",
  fontSize: 13,
  color: "var(--navy-900)",
};

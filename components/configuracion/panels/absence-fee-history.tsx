"use client";

/**
 * CF6a W3 · MH-U (C-MH3; DTO del handoff «MH-S → MH-U») · la lista de «Ver cambios» del cargo por ausencia.
 *
 * Chunk DIFERIDO: `AbsenceFeeEditor` (`absence-fee-card.tsx`) la trae con `import("./absence-fee-history")` recién al
 * tocar «Ver cambios». Así ni el JS de la lista ni el pedido al server (`getAbsenceFeeRuleHistory`, una sentencia)
 * existen hasta abrir (C-MH1, `[CF6-MH-U1]`), y el loader de Configuración no cambia (`[AUS-U3-6]` intacto).
 *
 * Qué muestra (C-MH3): la versión que rige HOY arriba con «Vigente», después las demás de la más nueva a la más vieja
 * (orden del server). El chip va por `view.rulingId`, NO por `effectiveTo: null`: en el alcance de un profesional con
 * regla propia, la del consultorio también está abierta pero no rige para él (MH-S-H3). Fechas con `formatDateAR` (zona
 * AR fija), montos con `formatARS`. El historial no se edita: es solo lectura, sin botones de acción por fila.
 *
 * Nombres (C-MH2): los resuelve el server. `namesHidden` (un profesional sin `tenant.sensitive` mirando las del
 * consultorio) o un actor `null` = no se dice «por …» (nunca se inventa un nombre); `{ kind: "support" }` = «Soporte».
 * Una versión con desde = hasta (MH-S-H4: el escritor la cerró en su propio inicio) no cubrió ningún turno: se atenúa
 * y se dice.
 *
 * 390 px: todo es columna (`grid`) o `flex-wrap`, con `minWidth: 0` y `overflowWrap: anywhere` en los textos (un nombre
 * largo parte adentro de su renglón, no empuja el ancho). Sin animación: el estado final se ve completo.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { formatARS, formatDateAR } from "@/lib/format";
import { percentLabel } from "@/lib/booking-policy-logic";
import { getAbsenceFeeRuleHistory } from "@/lib/absence-fee-history";
import {
  ABSENCE_FEE_HISTORY_COPY,
  ABSENCE_FEE_HISTORY_SUPPORT_LABEL,
  type AbsenceFeeHistoryActor,
  type AbsenceFeeRuleHistoryEntry,
  type AbsenceFeeRuleHistoryView,
} from "@/lib/absence-fee-history-types";

export const ABSENCE_FEE_HISTORY_UI_COPY = {
  title: "Cambios del cargo por ausencia",
  note: "Cada turno usa el cargo que regía cuando se dio. El historial no se edita.",
  loading: "Cargando cambios…",
  retry: "Probar de nuevo",
  empty: "Todavía no hubo cambios en el cargo por ausencia.",
  ruling: "Vigente",
  scopeClinic: "Del consultorio",
  scopeOwn: "Propio",
  clinicOpenNotRuling: "Sigue vigente en el consultorio, pero acá rige el propio.",
  zeroDuration: "No llegó a aplicarse a ningún turno.",
  untilNow: "hasta hoy",
  off: "Sin cargo por ausencia",
  viaMp: "con link de Mercado Pago",
} as const;
const UI = ABSENCE_FEE_HISTORY_UI_COPY;

/** «12 nov 2026 10:30» en hora argentina (formatDateAR fija la zona). */
export function historyDateLabel(iso: string): string {
  return `${formatDateAR(iso, "short")} ${formatDateAR(iso, "time")}`;
}

/** «$5.000 si no viene o cancela tarde · con link de Mercado Pago» / «Sin cargo por ausencia». */
export function historyValuesLabel(e: Pick<
  AbsenceFeeRuleHistoryEntry,
  "active" | "amountKind" | "fixedCents" | "percentBps" | "onNoShow" | "onLateCancel" | "chargeViaMp"
>): string {
  if (!e.active) return UI.off;
  const amount = e.amountKind === "FIXED" ? formatARS(e.fixedCents) : `${percentLabel(e.percentBps ?? 0)} del precio de la sesión`;
  // El plazo para cancelar de esa época no viaja en la versión (es otra tabla): «cancela tarde» sin el «con menos de …».
  const when =
    e.onNoShow && e.onLateCancel ? "si no viene o cancela tarde" : e.onNoShow ? "si no viene" : "si cancela tarde";
  return e.chargeViaMp ? `${amount} ${when} · ${UI.viaMp}` : `${amount} ${when}`;
}

/** Nombre de quien creó / cerró; `null` = no se dice nada (sin dato o nombres ocultos, C-MH2). */
export function historyActorLabel(a: AbsenceFeeHistoryActor | null, namesHidden: boolean): string | null {
  if (namesHidden || !a) return null;
  return a.kind === "support" ? ABSENCE_FEE_HISTORY_SUPPORT_LABEL : a.name;
}

export type AbsenceFeeHistoryRow = {
  entry: AbsenceFeeRuleHistoryEntry;
  ruling: boolean;
  /** Etiqueta de alcance: solo en el historial de un profesional (mezcla las dos). */
  scopeLabel: string | null;
  values: string;
  range: string;
  createdBy: string | null;
  closedBy: string | null;
  zeroDuration: boolean;
  /** La del consultorio abierta que NO rige (el profesional tiene la propia). */
  clinicOpenNotRuling: boolean;
};

/** Filas en orden de pantalla: la que rige primero («Vigente arriba»), el resto en el orden del server. */
export function absenceFeeHistoryRows(view: AbsenceFeeRuleHistoryView): AbsenceFeeHistoryRow[] {
  const ruling = view.entries.filter((e) => e.id === view.rulingId);
  const rest = view.entries.filter((e) => e.id !== view.rulingId);
  const byPractitioner = view.practitionerId !== null;
  return [...ruling, ...rest].map((entry) => {
    const isRuling = entry.id === view.rulingId;
    const zeroDuration = entry.effectiveTo !== null && entry.effectiveTo === entry.effectiveFrom;
    return {
      entry,
      ruling: isRuling,
      scopeLabel: byPractitioner ? (entry.scope === "clinic" ? UI.scopeClinic : UI.scopeOwn) : null,
      values: historyValuesLabel(entry),
      range: `${historyDateLabel(entry.effectiveFrom)} – ${
        entry.effectiveTo === null ? UI.untilNow : historyDateLabel(entry.effectiveTo)
      }`,
      createdBy: historyActorLabel(entry.createdBy, entry.namesHidden),
      closedBy: historyActorLabel(entry.closedBy, entry.namesHidden),
      zeroDuration,
      clinicOpenNotRuling: byPractitioner && !isRuling && entry.scope === "clinic" && entry.effectiveTo === null,
    };
  });
}

const hint: React.CSSProperties = { fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45, overflowWrap: "anywhere" };
const wrapText: React.CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };

/** La lista ya cargada (presentacional, sin red). */
export function AbsenceFeeHistoryList({ view }: { view: AbsenceFeeRuleHistoryView }) {
  const rows = absenceFeeHistoryRows(view);
  if (rows.length === 0) {
    return (
      <div style={hint} data-fee-history-empty>
        {UI.empty}
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: 8, minWidth: 0 }}>
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8, minWidth: 0 }} data-fee-history-list>
        {rows.map((r) => (
          <li
            key={r.entry.id}
            data-fee-history-entry={r.entry.id}
            data-ruling={r.ruling ? "true" : undefined}
            style={{
              display: "grid",
              gap: 4,
              minWidth: 0,
              padding: "10px 12px",
              borderRadius: "var(--r-sm)",
              // ZB-9 (b, c): `--line` en vez del rgba suelto; la versión que no llegó a aplicarse va con borde punteado y
              // no con `opacity: 0.6`, que dejaba su texto en ~3:1.
              border: `1px ${r.zeroDuration ? "dashed" : "solid"} ${r.ruling ? "var(--lime-400)" : "var(--line)"}`,
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, minWidth: 0 }}>
              {r.ruling && <Tag tone="lime">{UI.ruling}</Tag>}
              {r.scopeLabel && (
                <Tag tone="soft" variant="outline">
                  {r.scopeLabel}
                </Tag>
              )}
              <span style={{ ...wrapText, fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{r.values}</span>
            </div>
            <div style={hint}>{r.range}</div>
            {(r.createdBy || r.closedBy) && (
              <div style={hint} data-fee-history-who>
                {[r.createdBy && `Creado por ${r.createdBy}`, r.closedBy && `Cerrado por ${r.closedBy}`]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            {r.clinicOpenNotRuling && <div style={hint}>{UI.clinicOpenNotRuling}</div>}
            {r.zeroDuration && <div style={hint}>{UI.zeroDuration}</div>}
          </li>
        ))}
      </ol>
      {view.truncated && <div style={hint}>{`Se muestran los últimos ${view.limit} cambios`}</div>}
    </div>
  );
}

type LoadState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ok"; view: AbsenceFeeRuleHistoryView };

/**
 * El panel que monta «Ver cambios»: pide el historial AL MONTARSE (= al abrir: el padre lo monta recién ahí) y muestra
 * cargando / error con reintento / la lista. Es una lectura: no pasa por `useSaveAction` (no escribe ni da toast).
 */
export function AbsenceFeeHistory({ practitionerId, id }: { practitionerId: string | null; id?: string }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const res = await getAbsenceFeeRuleHistory({ practitionerId });
        if (!alive) return;
        setState(res.ok ? { kind: "ok", view: res.data } : { kind: "error", message: res.error });
      } catch {
        if (alive) setState({ kind: "error", message: ABSENCE_FEE_HISTORY_COPY.loadFailed });
      }
    })();
    return () => {
      alive = false;
    };
  }, [practitionerId, attempt]);

  return (
    <section id={id} aria-label={UI.title} style={{ display: "grid", gap: 8, minWidth: 0 }} data-fee-history>
      <div style={hint}>{UI.note}</div>
      {state.kind === "loading" && (
        <div style={hint} role="status" aria-live="polite">
          {UI.loading}
        </div>
      )}
      {state.kind === "error" && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span role="alert" style={{ ...wrapText, fontSize: 12.5, color: "var(--danger-fg)" }}>
            {state.message}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={retry}>
            {UI.retry}
          </Button>
        </div>
      )}
      {state.kind === "ok" && <AbsenceFeeHistoryList view={state.view} />}
    </section>
  );
}

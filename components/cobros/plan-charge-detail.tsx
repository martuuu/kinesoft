"use client";

/**
 * [PP-STAFF3] Cobros › detalle de un pago del plan (C-PP-M5): a qué turnos se asignó y cuánto quedó a favor del plan.
 *
 * Por qué a pedido y no en la fila: las asignaciones son N por cobro y /cobros pagina de a 50; traerlas todas sumaba una
 * sentencia por página para algo que se mira de a uno. La lectura (`getPlanChargeDetail`) baja por `import()` al abrir,
 * como el «Reintegrar» (`use-refund-charge.tsx`): un import estático del `"use server"` hacía que el render test de la
 * fila evaluara la action con su sesión.
 *
 * Sin PHI: fecha del turno, profesional que lo atendió (P5: puede ser otro que el responsable) y montos. La plata ya está
 * contada una vez en «Cobrado» (el cobro): esto solo dice dónde quedó.
 */
import { useId, useState } from "react";
import { formatARS } from "@/lib/format";
import { formatArDateTime } from "@/lib/mp-receipt";
import { PLAN_CHARGE_DETAIL_COPY as C, type PlanChargeDetailDTO } from "@/lib/plan-payments-staff-types";
import styles from "./cobros.module.css";

type State = { kind: "closed" } | { kind: "loading" } | { kind: "error" } | { kind: "ready"; data: PlanChargeDetailDTO };

const loadDetail = async (chargeId: string) => (await import("@/lib/plan-payments-staff")).getPlanChargeDetail({ chargeId });

/** Líneas del detalle (puro, para el test): vivas primero en orden de fecha, después las revertidas con su motivo. */
export function planChargeDetailLines(d: PlanChargeDetailDTO): { key: string; text: string; amount: string; reversed: boolean }[] {
  return d.allocations.map((a, i) => ({
    key: `${a.scheduledFor}-${i}`,
    text: [formatArDateTime(a.scheduledFor), a.practitionerName, a.reversed ? C.reversed[a.reversed] : null].filter(Boolean).join(" · "),
    amount: formatARS(a.cents),
    reversed: a.reversed !== null,
  }));
}

export function PlanChargeDetail({ chargeId, initial }: { chargeId: string; initial?: PlanChargeDetailDTO }) {
  const [state, setState] = useState<State>(initial ? { kind: "ready", data: initial } : { kind: "closed" });
  const listId = useId();
  const open = state.kind !== "closed";

  const toggle = async () => {
    if (open) return setState({ kind: "closed" });
    setState({ kind: "loading" });
    try {
      const r = await loadDetail(chargeId);
      setState(r.ok ? { kind: "ready", data: r.data } : { kind: "error" });
    } catch {
      // Lectura: sin red no hay nada que deshacer; el texto lo dice y se puede volver a abrir.
      setState({ kind: "error" });
    }
  };

  return (
    <span className={styles.planDetail} data-plan-detail={chargeId}>
      <button type="button" className={styles.planDetailToggle} aria-expanded={open} aria-controls={listId} onClick={() => void toggle()}>
        {open ? C.close : C.open}
      </button>
      <span id={listId} aria-live="polite">
        {state.kind === "loading" && <span className={styles.meta}>{C.loading}</span>}
        {state.kind === "error" && <span className={styles.meta}>{C.error}</span>}
        {state.kind === "ready" && <PlanChargeDetailBody data={state.data} />}
      </span>
    </span>
  );
}

function PlanChargeDetailBody({ data }: { data: PlanChargeDetailDTO }) {
  const lines = planChargeDetailLines(data);
  return (
    <>
      <span className={styles.meta}>
        {C.assigned(formatARS(data.assignedCents))}
        {data.unassignedCents > 0 ? ` · ${C.unassigned(formatARS(data.unassignedCents))}` : ""}
      </span>
      {lines.length === 0 ? (
        <span className={styles.meta}>{C.empty}</span>
      ) : (
        <ul className={styles.planDetailList}>
          {lines.map((l) => (
            <li key={l.key} data-reversed={l.reversed ? "" : undefined}>
              <span>{l.text}</span>
              <span className={styles.planDetailAmount}>{l.amount}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

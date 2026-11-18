"use client";

/**
 * [PP-STAFF3] Sección «Pagos del plan» de la card (P3 del plan §33 §1b: «Pactado / Pagado / Falta pagar», y «Saldo a
 * favor» solo si se pagó más de lo pactado). Lo de arriba sale TAL CUAL del saldo que ya trae la card
 * (`PlanBalanceDTO`, `planBalance` con el crédito del plan de H-PPA-4): acá no se resta nada. El resto (modo, link,
 * crédito, turnos cubiertos) es el panel diferido: baja con `next/dynamic` recién cuando la card se abre, así la plata
 * del plan no pesa en el primer render del perfil (presupuesto de /pacientes/[id]).
 *
 * «Pagado» incluye el crédito del plan sin aplicar (una vez): un plan pagado por adelantado sin turnos todavía dice
 * «Falta pagar $ 0», no «pendiente» (P3). «Saldo a favor» NO es el «A favor del paciente» del saldo de siempre (ese es
 * contra lo realizado, para el staff): es contra lo pactado (H-PPB-5).
 */
import dynamic from "next/dynamic";
import { formatARS } from "@/lib/format";
import type { PlanBalanceDTO } from "@/lib/plans-read-types";
import { PLAN_PAYMENTS_PANEL_COPY as C } from "@/lib/plan-payments-staff-types";
import type { PlanRuleTarget } from "@/components/planes/plan-payments-panel";

const PlanPaymentsPanel = dynamic(() => import("@/components/planes/plan-payments-panel").then((m) => m.PlanPaymentsPanel), {
  ssr: false,
  loading: () => <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{C.loading}</p>,
});

export type PlanP3Item = { key: "agreed" | "paid" | "due" | "overpaid"; label: string; value: string; warn?: boolean };

/** P3 (puro, lo testea `pp-staff3-plan`): sin precio no hay «Pactado» ni «Falta pagar» honestos → nada. */
export function planP3Items(b: Pick<PlanBalanceDTO, "agreedCents" | "collectedCents" | "dueCents" | "overpaidCents">): PlanP3Item[] {
  if (b.agreedCents == null) return [];
  const items: PlanP3Item[] = [
    { key: "agreed", label: C.agreed, value: formatARS(b.agreedCents) },
    { key: "paid", label: C.paid, value: formatARS(b.collectedCents) },
    { key: "due", label: C.due, value: b.dueCents == null ? C.dueUnknown : formatARS(b.dueCents), warn: (b.dueCents ?? 0) > 0 },
  ];
  if (b.overpaidCents > 0) items.push({ key: "overpaid", label: C.overpaid, value: formatARS(b.overpaidCents) });
  return items;
}

export function PlanPaymentsSection({
  programId,
  balance,
  archived,
  onChanged,
  plan,
}: {
  programId: string;
  balance: PlanBalanceDTO;
  archived: boolean;
  onChanged: () => void;
  /** CF6b (C-PSM16): estado, responsable y versión del plan para «Aplicar la regla vigente». */
  plan?: PlanRuleTarget;
}) {
  const items = planP3Items(balance);
  return (
    <section aria-label={C.title} data-testid="plan-payments" style={{ display: "grid", gap: 10, paddingTop: 12, borderTop: "1px solid var(--navy-100)" }}>
      <h4 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>{C.title}</h4>
      {items.length > 0 && (
        <dl data-testid="plan-p3" style={{ margin: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: "8px 16px" }}>
          {items.map((it) => (
            <div key={it.key} data-p3={it.key}>
              <dt style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--navy-300)" }}>{it.label}</dt>
              <dd className="k-mono" style={{ margin: 0, fontSize: 14, fontWeight: 700, color: it.warn ? "var(--warn-fg)" : "var(--navy-900)" }}>
                {it.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <PlanPaymentsPanel programId={programId} dueCents={balance.dueCents} archived={archived} onChanged={onChanged} plan={plan} />
    </section>
  );
}

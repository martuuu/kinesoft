import { DEMO_PATIENTS, DEMO_PLAN, DEMO_PRACTITIONERS } from "@/lib/demo-data";
import { formatARS } from "@/lib/format";
import { planChip } from "@/lib/plan-display";
import { PLAN_DEPOSIT_PANEL_COPY, PLAN_PAYMENTS_PANEL_COPY } from "@/lib/plan-payments-staff-types";
import { nextSessionLabel, progressLabel } from "@/components/planes/planes-model";
import { TREATMENT_COPY } from "@/components/portal/treatment/treatment-copy";

/**
 * GA WEB-1c · Escenas III · lo propio de la escena del plan de tratamiento, armado con el elenco único
 * (`DEMO_PLAN` de `lib/demo-data.ts`). Datos ficticios (D-GA-8).
 *
 * Todos los rótulos salen de módulos puros del producto, los mismos que pinta la pantalla real:
 *  - el chip «Kine · 5/10» es `planChip` (el de la agenda y la PlanCard);
 *  - «5 de 10 realizadas» y «Próxima: vie 20/11 · 09:00» son `progressLabel` y `nextSessionLabel` de `/planes`;
 *  - «Pagos del plan», «Pactado / Pagado / Falta pagar» y la línea de la seña son el copy del panel de pagos
 *    (`PLAN_PAYMENTS_PANEL_COPY`, `PLAN_DEPOSIT_PANEL_COPY` de CF6b);
 *  - «Plan de tratamiento» es el rótulo del plan en el portal (`TREATMENT_COPY.planEyebrow`).
 */

export type PlanDot = "done" | "next" | "todo";

export function planSceneView() {
  const p = DEMO_PLAN;
  const patient = DEMO_PATIENTS.find((x) => x.id === p.patientId);
  const pro = DEMO_PRACTITIONERS.find((x) => x.id === p.practitionerId);
  if (!patient || !pro) throw new Error("demo-data: falta la paciente o la profesional del plan");
  const money = PLAN_PAYMENTS_PANEL_COPY;
  return {
    eyebrow: TREATMENT_COPY.planEyebrow,
    title: p.title,
    sub: `${patient.firstName} ${patient.lastName} · ${pro.name}`,
    chip: planChip({ discipline: p.discipline, ordinal: p.done, totalLive: p.totalSessions }).label,
    dots: Array.from({ length: p.totalSessions }, (_, i): PlanDot => (i < p.done ? "done" : i === p.done ? "next" : "todo")),
    progress: progressLabel({ done: p.done, totalLive: p.totalSessions }),
    next: nextSessionLabel({ nextSession: { sessionId: "demo-plan-s6", ordinal: p.done + 1, at: p.nextSessionAt } }),
    paymentsTitle: money.title,
    totals: [
      { label: money.agreed, cents: p.agreedCents },
      { label: money.paid, cents: p.paidCents },
      { label: money.due, cents: p.agreedCents - p.paidCents },
    ],
    deposit: PLAN_DEPOSIT_PANEL_COPY.status.paidOnline(formatARS(p.depositCents)),
  };
}

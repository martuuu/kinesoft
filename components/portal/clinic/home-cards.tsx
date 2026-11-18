/**
 * [PP-ZF2-6] (ZB-10) Tarjetas livianas de Inicio del consultorio, como el prototipo aprobado (`consultorio.html#inicio`):
 *   - «Tu tratamiento»: título del plan, «n de N sesiones hechas» y la tira de sesiones. Lo detallado (profesional,
 *     próximas sesiones, ejercicios) sigue en «Tratamiento»; acá un link a esa pestaña.
 *   - «Te falta pagar $ X»: SOLO con deuda. El monto es el `totals.pendingCents` del estado de cuenta (el mismo número
 *     que la tarjeta de «Pagos»; acá no se suma ni se resta nada) y el subtítulo es el mismo copy de Pagos.
 *   - [CZ-$U1] «Tenés un cargo pendiente de $X para pagar.» (ZB-13, decisión 8 del 15-nov): SOLO con cargos por ausencia
 *     pendientes (`feeDueCents` de `loadClinicHomeExtras`, la regla de `loadPortalFeesInTx`, CZ-$). Va en una fila
 *     APARTE de «Te falta pagar»: ese número es lo atendido (`totals.pendingCents`, sin cargos) y sumarlo acá contaría
 *     dos veces el cargo si alguna vez el estado de cuenta lo incluye. Antes la home decía «al día» con un cargo vivo.
 *   - [CF6-PSM-U-PORT1] «Tenés que pagar la seña de tu plan: $X.» (CF6b, C-PSM13): SOLO con la seña de un plan pendiente
 *     (`depositDueCents`). Otra fila aparte, por la misma razón.
 * Server components puros: cero JS de cliente (Inicio está en ~108 de 125 kB). Reusan las clases de «Tratamiento» (la
 * tarjeta del plan) y del consultorio, y `planSummary` para que hechas/total/tira sean idénticas a las de la pestaña.
 */
import Link from "next/link";
import { formatARS } from "@/lib/format";
import { clinicPayments, clinicTreatment } from "@/lib/portal-paths";
import type { PortalPlanDTO } from "@/lib/portal-types";
import { planSummary, sessionsDoneTail } from "@/components/portal/treatment/treatment-format";
import { PAYMENTS_COPY } from "@/components/portal/payments/payments-logic";
import { PLAN_DEPOSIT_COPY } from "@/lib/plan-deposit-types";
import { ChevronRight } from "@/components/portal/ui/icons";
import { IconWallet } from "./icons";
import { HOME_COPY } from "./clinic-copy";
import s from "./clinic.module.css";
import t from "@/components/portal/treatment/treatment.module.css";

export function HomePlanCard({ slug, plan, now }: { slug: string; plan: PortalPlanDTO; now: Date }) {
  const sum = planSummary(plan, now);
  const pct = sum.total > 0 ? Math.round((sum.done / sum.total) * 100) : 0;
  return (
    <section className={`${s.card} ${t.plan}`} aria-labelledby="home-plan-h" data-home-plan="">
      <div className={t.planTop}>
        <span className={t.eyebrow}>{HOME_COPY.treatment}</span>
        <span className={s.tag} data-tone="info">
          {HOME_COPY.treatmentActive}
        </span>
      </div>
      <h2 className={`${t.planTitle} ${s.homePlanTitle}`} id="home-plan-h">
        {plan.title}
      </h2>
      <div className={t.count}>
        <b>{sum.done}</b>
        <span>{sessionsDoneTail(sum.total)}</span>
      </div>
      {sum.pips.length > 0 ? (
        <div className={t.pips} style={{ gridTemplateColumns: `repeat(${sum.pips.length}, 1fr)` }} aria-hidden="true">
          {sum.pips.map((p, i) => (
            <i key={i} data-s={p} />
          ))}
        </div>
      ) : (
        <div className={t.bar} aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
      )}
      <Link className={s.inlineLink} href={clinicTreatment(slug)}>
        {HOME_COPY.seeTreatment}
      </Link>
    </section>
  );
}

export function HomeDueRow({ slug, dueCents }: { slug: string; dueCents: number }) {
  return (
    <Link className={`${s.card} ${s.appt} ${s.homeDue}`} href={clinicPayments(slug)} data-home-due="">
      <span className={s.homeDueIco} aria-hidden="true">
        <IconWallet />
      </span>
      <span className={s.apptMain}>
        <span className={s.homeDueTitle}>
          {PAYMENTS_COPY.due} <b>{formatARS(dueCents)}</b>
        </span>
        <span className={s.apptSub}>{PAYMENTS_COPY.dueSub}</span>
      </span>
      <ChevronRight className={s.chev} />
    </Link>
  );
}

/** [CZ-$U1] Copy literal de la decisión 8 (el monto ya formateado con `formatARS`). */
export const HOME_FEE_COPY = {
  pending: (amount: string) => `Tenés un cargo pendiente de ${amount} para pagar.`,
} as const;

/**
 * [CF6-PSM-U-PORT1] CF6b (C-PSM13): «Tenés que pagar la seña de tu plan: $X.» (`PLAN_DEPOSIT_COPY.homePending`, literal),
 * solo con `depositDueCents` > 0 (`loadClinicHomeExtras`, +0 sentencias). Fila APARTE, como la del cargo: la seña no es un
 * término del saldo (C-PSM6), así que no está en «Te falta pagar» y sumarla ahí sería contar plata que todavía no se
 * debe por algo atendido. Sin título del plan ni profesional: lleva a Pagos, donde está «Pagar la seña».
 */
export function HomeDepositRow({ slug, depositDueCents }: { slug: string; depositDueCents: number }) {
  return (
    <Link className={`${s.card} ${s.appt} ${s.homeDue}`} href={clinicPayments(slug)} data-home-deposit="">
      <span className={s.homeDueIco} aria-hidden="true">
        <IconWallet />
      </span>
      <span className={s.apptMain}>
        <span className={s.homeDueTitle}>{PLAN_DEPOSIT_COPY.homePending(depositDueCents)}</span>
      </span>
      <ChevronRight className={s.chev} />
    </Link>
  );
}

export function HomeFeeRow({ slug, feeDueCents }: { slug: string; feeDueCents: number }) {
  return (
    <Link className={`${s.card} ${s.appt} ${s.homeDue}`} href={clinicPayments(slug)} data-home-fee="">
      <span className={s.homeDueIco} aria-hidden="true">
        <IconWallet />
      </span>
      <span className={s.apptMain}>
        <span className={s.homeDueTitle}>{HOME_FEE_COPY.pending(formatARS(feeDueCents))}</span>
      </span>
      <ChevronRight className={s.chev} />
    </Link>
  );
}

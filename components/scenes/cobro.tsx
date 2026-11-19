import "server-only";
import { copagoRemainingCents } from "@/lib/booking-collect";
import { COBROS_COPY, CHARGE_SOURCE_LABEL } from "@/lib/cobros-view";
import { copagoTag } from "@/lib/copago-tag";
import { formatARS } from "@/lib/format";
import { CHARGE_KIND_LABEL, MONEY_BADGE_COPY } from "@/lib/online-payments-copy";
import { PAYMENT_METHOD_LABEL } from "@/lib/payment-method";
import { Check, Eyebrow, Row, Scene, Tag, cx, kit, type SceneProps, type StillSceneProps } from "./kit-b";
import { COBRO_METHODS, COBRO_PICKED, COBRO_TURNO, COBROS_ONLINE_ROWS } from "./cobro.data";
import s from "./cobro.module.css";

/**
 * GA WEB-1 · Escenas II · «Cobrás y cerrás la caja»: el cobro de un turno y la lista de cobros online.
 *
 * `CobroScene` es el modal «Registrar cobro» del turno (`collect-form.tsx`): importe, medio de pago y el botón, que
 * termina en «Pagado · Transferencia». Corre el mismo reloj que `CajaScene` (4,2 s): para que queden en hora se
 * ponen las dos con `run="off"` adentro de un contenedor con `{...play()}` (y `--t-escena: 4.2s`).
 *
 * Anclas al producto:
 * - el importe es `copagoRemainingCents` (copago menos la seña online: la regla que usan el modal y el server);
 * - los medios son `PAYMENT_METHOD_LABEL` y el resultado es el texto de `copagoTag` para un turno pagado;
 * - título, «Importe» y «Marcar pagado · $» son los literales del modal (el test los busca en su fuente).
 * El diseño decía «Cobrar», «Resto en el consultorio» (que es copy del turnero, para el paciente) y «Cobrar $»: acá
 * va lo que dice el modal real.
 */

export const COBRO_COPY = {
  title: "Registrar cobro",
  amount: "Importe",
  confirm: (amount: string) => `Marcar pagado · ${amount}`,
} as const;

export function CobroScene({ className, soft, run }: SceneProps) {
  const amount = formatARS(
    copagoRemainingCents({ resolvedCopagoCents: COBRO_TURNO.copagoCents, onlineDepositCents: COBRO_TURNO.onlineDepositCents }),
  );
  // El mismo tag que pinta la agenda cuando el turno queda cobrado a mano.
  const paid = copagoTag({
    paymentStatus: "PAID",
    copagoPaymentMethod: COBRO_PICKED,
    copagoCents: COBRO_TURNO.copagoCents,
    onlineDepositCents: COBRO_TURNO.onlineDepositCents,
    status: "CONFIRMED",
  });
  return (
    <Scene name="cobro" soft={soft} run={run} pace="medium" className={cx(s.root, className)}>
      <div>
        <b className={s.title}>{COBRO_COPY.title}</b>
        <span className={s.subtitle}>
          {COBRO_TURNO.patient} · {COBRO_TURNO.service}
        </span>
      </div>
      <div className={s.amount}>
        <span className={s.amountLabel}>{COBRO_COPY.amount}</span>
        <span className={s.amountValue}>{amount}</span>
      </div>
      <div className={s.methods}>
        {COBRO_METHODS.map((m) => (
          <span key={m} className={s.method}>
            {PAYMENT_METHOD_LABEL[m]}
            {m === COBRO_PICKED ? <span className={s.picked}>{PAYMENT_METHOD_LABEL[m]}</span> : null}
          </span>
        ))}
      </div>
      <div className={s.go}>
        <span>{COBRO_COPY.confirm(amount)}</span>
        <span className={s.paid}>
          <Check />
          {paid?.[1]}
        </span>
      </div>
    </Scene>
  );
}

/** «Cobros online y cargos»: lo que entró por Mercado Pago y un cargo por ausencia pendiente. Lámina quieta. */
export function CobrosOnlineScene({ className, soft }: StillSceneProps) {
  return (
    <Scene name="cobros-online" soft={soft} still className={cx(kit.pad, s.online, className)}>
      <Eyebrow>Cobros online</Eyebrow>
      {COBROS_ONLINE_ROWS.map((row, i) => (
        <Row
          key={row.patient}
          first={i === 0}
          title={`${row.type === "fee" ? CHARGE_SOURCE_LABEL.fee : CHARGE_KIND_LABEL[row.kind]} · ${row.patient}`}
          sub={row.detail}
        >
          <span className={kit.amount}>{formatARS(row.amountCents)}</span>
          {row.type === "fee" ? (
            <Tag tone="due">{COBROS_COPY.summaryLive}</Tag>
          ) : (
            <Tag tone="paid" check>
              {MONEY_BADGE_COPY.paidMp.label}
            </Tag>
          )}
        </Row>
      ))}
      <div className={s.note}>La plata entra a la cuenta de {PAYMENT_METHOD_LABEL.MERCADO_PAGO} del consultorio.</div>
    </Scene>
  );
}

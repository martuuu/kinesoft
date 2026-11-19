// load-ok: notFound() del cobro o del consultorio inexistente; en el portal un notFound en el stream responde 200 (AUDIT:3601 fila 153) y no hay test de status. Hereda el esqueleto del consultorio.
/**
 * [PP-UI-PAY] Comprobante de un pago online (`/portal/c/<slug>/pagos/<id>`; prototipo `#comprobante`). Pantalla
 * empujada: el header del layout pone «‹ Pagos» solo (`clinicBackTarget`, UI-CLI).
 *
 * - Solo un cobro de ESTA ficha y en PAID / REFUNDED / AUTHORIZED (lo que lista el historial): otro id → 404, sin
 *   confirmar que exista (`getPortalPaymentReceipt`).
 * - Las filas son las de `buildMpReceipt` (hora AR, armadas en el server), las mismas de `/pagar`, Cobros y Facturación.
 * - Sin «Descargar comprobante» del prototipo: no hay PDF del comprobante del paciente (Mercado Pago le manda el suyo
 *   por mail); queda como hallazgo para PP-Z / Bloque C.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { getPortalPaymentReceipt } from "@/lib/portal-payments-page-internal";
import { clinicBooking } from "@/lib/portal-paths";
import { formatARS } from "@/lib/format";
import { formatArDateTime } from "@/lib/mp-receipt";
import { RECEIPT_COPY } from "@/lib/online-payments-copy";
import { ClinicLogo } from "@/components/portal/clinic/clinic-brand";
import { Note, Tag } from "@/components/portal/clinic/booking-blocks";
import { PAYMENTS_COPY as C } from "@/components/portal/payments/payments-logic";
import c from "@/components/portal/clinic/clinic.module.css";
import s from "@/components/portal/payments/payments.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Comprobante" };

const TONE = { PAID: "ok", REFUNDED: "neutral", AUTHORIZED: "info" } as const;

export default async function PaymentReceiptPage({ params }: { params: { slug: string; id: string } }) {
  const shell = await loadPortalClinicShell(params.slug);
  if (!shell) notFound();
  const { ctx } = shell;
  const r = await getPortalPaymentReceipt(ctx.slug, params.id);
  if (!r) notFound();

  return (
    <div className={c.page}>
      <div className={s.narrow}>
        <section className={`${c.card} ${s.receipt}`} data-receipt={r.status} aria-label={C.receipt}>
          <ClinicLogo name={ctx.name} logoUrl={ctx.logoUrl} size={40} />
          <span className={s.receiptName}>{ctx.name}</span>
          <span className={c.amount}>{formatARS(r.amountCents)}</span>
          <Tag tone={TONE[r.status]}>{C.receiptStatus[r.status]}</Tag>
          <div className={s.cut} aria-hidden="true" />
          <dl className={s.kv}>
            <dt>{C.receiptConcept}</dt>
            <dd>{r.title}</dd>
            {r.receipt ? (
              <>
                <dt>{RECEIPT_COPY.date}</dt>
                <dd>{r.receipt.approvedAtLabel}</dd>
                <dt>{RECEIPT_COPY.method}</dt>
                <dd>{r.receipt.methodLabel}</dd>
                <dt>{RECEIPT_COPY.operation}</dt>
                <dd className={s.opId}>{r.receipt.operationId}</dd>
              </>
            ) : null}
            {r.status === "REFUNDED" && r.refundedAt ? (
              <>
                <dt>{C.receiptRefundedAt}</dt>
                <dd>{formatArDateTime(r.refundedAt)}</dd>
              </>
            ) : null}
          </dl>
        </section>
        {r.status === "AUTHORIZED" ? <Note tone="info">{C.receiptPending}</Note> : <p className={c.tiny}>{C.receiptMpNote}</p>}
        {r.bookingId ? (
          <div className={c.actions}>
            <Link className={`${c.btn} ${c.block}`} data-variant="outline" href={clinicBooking(ctx.slug, r.bookingId)}>
              {C.seeBooking}
            </Link>
          </div>
        ) : null}
      </div>
    </div>
  );
}

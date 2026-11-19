// load-ok: notFound() del turno ajeno o inexistente; en el portal un notFound en el stream responde 200 (AUDIT:3601 fila 153) y no hay test de status. Hereda el esqueleto del consultorio.
/**
 * [PP-UI-CLI] Detalle de un turno del paciente (prototipo `consultorio.html#turno`, `#turno-plan`, `#turno-fuera`,
 * `#turno-b` y sus variantes; §5.1, R4/R5, D-PP-3/4/5, E4).
 *
 * Todo sale de `getPortalBookingDetail` (MGA): estado, sede y dirección, profesional (nombre público), lo pagado online,
 * la autogestión que el server aceptaría AHORA (`selfService`, la MISMA lectura que la tx de cancelar y de reprogramar),
 * los accesos al consultorio solo si algún camino manda a escribirle (`clinicContact`, E4), el pago posible y el
 * calendario con el `.ics` de solo lectura. La page no decide reglas: pinta la variante que vino.
 *
 *  - Cancelar (R4): `refund` → hoja con el monto EXACTO del reintegro (R5); `cancel` → hoja sin plata; `notify` →
 *    «Avisar que no puedo ir» (turno de plan, D-PP-3, o fuera de plazo, D-PP-4); `contact` → nota + WhatsApp y teléfono.
 *  - «Cambiar día y horario» solo con `reschedule.kind === "allowed"`; agotado o fuera de plazo → nota (D-PP-5).
 *  - Cancelado: por el paciente con reintegro → línea de tiempo del reintegro; sin plata o por el consultorio → nota.
 *  - [CZ-$U2] ZB-4/22: cancelado con un cargo pendiente (`fee` del DTO, CZ-$) → la pérdida con el copy del resultado de
 *    «Cancelar igual» y «Ir a Pagos», también DESPUÉS de recargar (antes solo la sostenía la isla hasta el F5).
 */
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getPortalBookingDetail } from "@/lib/portal-bookings-internal";
import { loadPortalClinicShell } from "@/lib/portal-clinic-shell-internal";
import { refundTimeline, selfServiceNotes, SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { formatARS } from "@/lib/format";
import { clinicBookingReschedule, clinicBookingWizard, clinicPayments } from "@/lib/portal-paths";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { BookingCancelAction, BookingPayAction } from "@/components/portal/clinic/booking-manage";
import { BookingCalendar, ContactButtons, Note, PolicyNotice, Tag, showClinicContact } from "@/components/portal/clinic/booking-blocks";
import { manageTexts } from "@/components/portal/clinic/booking-manage-texts";
import { bookingDayLabel, bookingStatusTag, bookingTimeRange, bookingWhenLabel, untilLabel } from "@/components/portal/clinic/clinic-format";
import { directionsHref } from "@/components/portal/clinic/clinic-contact-links";
import { DETAIL_COPY } from "@/components/portal/clinic/clinic-copy";
import { IconCheck, IconHeart, IconPin, IconUser } from "@/components/portal/clinic/icons";
import s from "@/components/portal/clinic/clinic.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Turno" };

export default async function ClinicBookingPage({ params }: { params: { slug: string; id: string } }) {
  const [res, shell] = await Promise.all([getPortalBookingDetail(params.slug, params.id), loadPortalClinicShell(params.slug)]);
  if (!res || !shell) notFound();
  const { clinic, booking: b } = res;
  const slug = clinic.slug;
  const scope = { kind: "patient" as const, slug };
  const now = new Date();
  const status = bookingStatusTag(b.status, b.scheduledForIso, now);
  const cancelled = b.status === "CANCELLED";
  const until = cancelled ? null : untilLabel(b.scheduledForIso, now);
  const summary = `${bookingWhenLabel(b.scheduledForIso, now)} · ${b.serviceName} con ${b.practitionerName}`;
  const notes = cancelled
    ? []
    : selfServiceNotes(b.selfService, {
        clinicName: clinic.name,
        now,
        cancelMinMinutes: clinic.windows.cancelMinMinutes,
        rescheduleMinMinutes: clinic.windows.rescheduleMinMinutes,
        isPlanBooking: b.isPlanBooking,
      });
  const topNotes = notes.filter((n) => n.tone !== "neutral");
  const bottomNotes = notes.filter((n) => n.tone === "neutral");
  const directions = directionsHref(b.locationAddress);
  const canReschedule = b.selfService.reschedule.kind === "allowed";
  const pay = b.pay;
  const payOptions = !cancelled && pay.kind === "payable" ? pay.options : [];
  // Lo que se dice del pago cuando no hay nada para pagar online. Sin pagos online en el consultorio (`off`) o sin nada
  // que decir (`nothing-due`, `status`, ajeno) no se pinta la tarjeta, salvo que ya haya plata pagada.
  const payMessage =
    !cancelled && pay.kind === "unavailable" && ["paid", "plan-total", "in-flight", "hold", "no-account"].includes(pay.reason)
      ? pay.message
      : null;
  // PP-ZF2-9 (ZB-17): el valor del turno se ve siempre que el server lo sepa (el prototipo pinta «Valor del turno» aunque
  // el consultorio no cobre online). Turno de plan: no (su plata es la del plan, en Pagos). Sin valor: no se inventa.
  const valueCents = !cancelled && !b.isPlanBooking && b.copagoCents != null && b.copagoCents > 0 ? b.copagoCents : null;
  const payInClinic = valueCents !== null && pay.kind === "unavailable" && pay.reason === "off";
  const showPay = !cancelled && (payOptions.length > 0 || payMessage !== null || b.paidOnlineCents > 0 || valueCents !== null);

  return (
    <div className={`${s.page} ${s.wide}`} data-booking-detail={b.status}>
      <section className={`${s.card} ${s.detailHead}`} aria-labelledby="booking-h">
        <div className={s.tags} style={{ marginTop: 0 }}>
          <Tag tone={status.tone}>{status.label}</Tag>
          {b.isPlanBooking ? <Tag tone="plan">{DETAIL_COPY.planPart}</Tag> : null}
        </div>
        <h1 className={s.detailDate} id="booking-h">
          {bookingDayLabel(b.scheduledForIso, now)}
        </h1>
        <div className={s.detailTime}>
          {bookingTimeRange(b.scheduledForIso, b.durationMin)}
          {until ? ` · ${until}` : ""}
        </div>
      </section>

      {topNotes.map((n) => (
        <Note key={n.text} tone={n.tone} role={n.tone === "ok" ? "status" : undefined}>
          {n.text}
        </Note>
      ))}

      {cancelled ? <CancelledBlock b={b} canBook={shell.nav.canBook} slug={slug} /> : null}

      {/* PP-ZF2-3 (ZB-5): filas de dato con el rótulo arriba. PP-ZF2-4 (ZB-6): sin dirección, el rótulo es «Consultorio» y el
          valor el nombre de la sede (antes «Principal / Principal»); con dirección, la sede rotula y la dirección es el valor. */}
      <PortalList>
        <PortalListRow icon={<IconHeart />} labelFirst subtitle={DETAIL_COPY.service} title={`${b.serviceName} · ${b.durationMin} min`} />
        <PortalListRow icon={<IconUser />} labelFirst subtitle={DETAIL_COPY.practitioner} title={b.practitionerName} />
        {b.locationName || b.locationAddress ? (
          <PortalListRow
            icon={<IconPin />}
            labelFirst
            subtitle={b.locationAddress ? (b.locationName ?? DETAIL_COPY.place) : DETAIL_COPY.place}
            title={b.locationAddress ?? b.locationName ?? ""}
            trailing={
              directions && !cancelled ? (
                <a className={s.inlineLink} href={directions} target="_blank" rel="noopener noreferrer">
                  {DETAIL_COPY.directions}
                </a>
              ) : undefined
            }
          />
        ) : null}
      </PortalList>

      {showPay ? (
        <section className={`${s.card} ${s.cardPad}`} aria-labelledby="pay-h">
          <h2 className={s.cardH} id="pay-h">
            {DETAIL_COPY.pay}
          </h2>
          {valueCents !== null ? (
            <div className={s.payRow} data-booking-value="">
              <span>{DETAIL_COPY.value}</span>
              <b>{formatARS(valueCents)}</b>
            </div>
          ) : null}
          {b.paidOnlineCents > 0 ? (
            <div className={s.payRow}>
              <span>{DETAIL_COPY.paidOnline}</span>
              <b>{formatARS(b.paidOnlineCents)}</b>
            </div>
          ) : null}
          {payMessage ? <p className={s.tiny}>{payMessage}</p> : null}
          {payInClinic ? <p className={s.tiny}>{DETAIL_COPY.payInClinic}</p> : null}
          {pay.kind === "unavailable" && pay.reason === "plan-total" ? (
            <Link className={`${s.btn} ${s.block}`} data-variant="tinted" href={clinicPayments(slug)}>
              {DETAIL_COPY.goPayments}
            </Link>
          ) : null}
          <BookingPayAction scope={scope} bookingId={b.bookingId} summary={summary} options={payOptions} />
        </section>
      ) : null}

      {/* ZB-4 (BC3): el contenedor y la isla se montan también cancelado (mismo lugar del árbol), para que el resultado de
          «Cancelar igual» siga a la vista cuando la page se re-renderiza; vacío, `.actions:empty` no ocupa lugar. */}
      <div className={s.actions}>
        {!cancelled && canReschedule ? (
          <Link className={`${s.btn} ${s.block}`} data-variant="primary" href={clinicBookingReschedule(slug, b.bookingId)}>
            {SELF_SERVICE_COPY.actions.reschedule}
          </Link>
        ) : null}
        <BookingCancelAction
          scope={scope}
          bookingId={b.bookingId}
          scheduledForIso={b.scheduledForIso}
          summary={summary}
          texts={manageTexts(b.selfService.cancel, clinic.name, { paymentsHref: clinicPayments(slug) })}
          cancel={b.selfService.cancel}
          closed={cancelled}
        />
        {/* [AUS-UP] En modo `whatsapp` la isla ya trae el WhatsApp con el mensaje y el teléfono: sin los accesos genéricos repetidos. */}
        {!cancelled && showClinicContact(b.selfService) ? <ContactButtons contact={b.clinicContact} /> : null}
      </div>

      {bottomNotes.map((n) => (
        <Note key={n.text} tone="neutral">
          {n.text}
        </Note>
      ))}

      {/* [AUS-UP] C-AUS10: la política del profesional (sin la línea 0 de plazos, que ya dicen las notas).
          CF6b (C-PSM13, PSM-E2E-H1 / ZB-4): el aviso del plan es UNA línea, sin la de plazos: no se saltea. Antes el
          `slice(1)` descartaba la única línea y el detalle de un turno de plan no mostraba ningún aviso. */}
      {!cancelled ? <PolicyNotice lines={b.policyNotice} withWindows={b.isPlanBooking} /> : null}

      {b.calendar ? (
        <BookingCalendar googleUrl={b.calendar.googleUrl} icsUrl={b.calendar.icsUrl} userAgent={userAgent()} />
      ) : null}
    </div>
  );
}

/** User agent del request para el orden del calendario (R11); fuera de un request (tests), ninguno. */
function userAgent(): string | null {
  try {
    return headers().get("user-agent");
  } catch {
    return null;
  }
}

type Detail = NonNullable<Awaited<ReturnType<typeof getPortalBookingDetail>>>["booking"];

/** Turno cancelado (prototipo «Cancelado · reintegro en proceso» y «Cancelado sin reintegro»). */
function CancelledBlock({ b, canBook, slug }: { b: Detail; canBook: boolean; slug: string }) {
  const again = canBook ? (
    <a className={`${s.btn} ${s.block}`} data-variant="primary" href={clinicBookingWizard(slug)}>
      {DETAIL_COPY.bookAnother}
    </a>
  ) : null;
  if (b.cancelledBy === "clinic") {
    return (
      <>
        <Note tone="neutral">{DETAIL_COPY.cancelledByClinic}</Note>
        {again}
      </>
    );
  }
  // [CZ-$U2] El cargo vivo del turno (ZB-4 duradero): la MISMA frase que dejó «Cancelar igual» (con cuenta: «lo podés
  // pagar en Pagos») y el acceso a Pagos. Perdonado o cobrado ya no es una pérdida pendiente: la nota de siempre. Con
  // reintegro no hay «Cancelar igual» (lo pagado se perdió entero o se devolvió): manda la línea de tiempo.
  // `owedCents` (no `amountCents`): con la seña descontada se debe la diferencia, la misma cifra que dijo «Cancelar igual».
  const feeOwedCents = b.fee?.status === "PENDING" && b.fee.owedCents > 0 ? b.fee.owedCents : 0;
  if (feeOwedCents > 0 && !b.refund) {
    return (
      <>
        <div data-cancelled-fee="">
          <Note tone="ok" role="status">
            {SELF_SERVICE_COPY.cancelled.forfeit({ forfeitCents: 0, feeOwedCents }, true)}
          </Note>
        </div>
        <Link className={`${s.btn} ${s.block}`} data-variant="tinted" href={clinicPayments(slug)}>
          {DETAIL_COPY.goPayments}
        </Link>
        {again}
      </>
    );
  }
  if (!b.refund) {
    return (
      <>
        <Note tone="ok" role="status">
          {DETAIL_COPY.cancelledByYou}
        </Note>
        {again}
      </>
    );
  }
  if (b.refund.status === "pending") {
    // El reintegro automático no salió (cron agotado, C-PP-M2): lo hace el consultorio.
    return (
      <>
        <Note tone="warn">{SELF_SERVICE_COPY.cancelled.refundByClinicPayment}</Note>
        {again}
      </>
    );
  }
  const steps = refundTimeline();
  const done = b.refund.status === "done";
  return (
    <section className={`${s.card} ${s.cardPad}`} aria-labelledby="refund-h" data-refund={b.refund.status}>
      <div className={s.payRow} style={{ padding: 0 }}>
        <b id="refund-h" style={{ fontSize: 17 }}>
          {done ? DETAIL_COPY.refundDone : DETAIL_COPY.refundTitle}
        </b>
        <b>{formatARS(b.refund.cents)}</b>
      </div>
      <ol className={s.timeline}>
        {steps.map((st, i) => {
          const state = done || i === 0 ? "done" : i === 1 ? "now" : "todo";
          return (
            <li key={st.title} className={s.tl} data-state={state}>
              <span className={s.tlB} aria-hidden="true">
                {state === "done" ? <IconCheck /> : null}
              </span>
              <div>
                <div className={s.tlT}>{st.title}</div>
                {st.detail ? <div className={s.tlS}>{st.detail}</div> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {done ? <p className={s.tiny}>{DETAIL_COPY.refundDoneDetail}</p> : null}
      {again}
    </section>
  );
}

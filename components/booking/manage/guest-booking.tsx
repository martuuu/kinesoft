/**
 * [PP-UI-RSC] Página «Tu turno» del invitado (`/booking/<id>/gestionar`; prototipo `turnero.html#gestionar` y
 * `#gestionar~cancelado`; C-PP4, R4/R5, R7, R9, E4).
 *
 * Pinta SOLO lo que trae el DTO de MGA para el invitado (`getGuestBookingDetail`, allow-list `PORTAL_BOOKING_DETAIL_KEYS`):
 * fecha y hora, servicio, profesional (nombre público), sede y dirección, estado, lo pagado online (la seña PROPIA del
 * turno, B4) y la autogestión que el server aceptaría AHORA. Nunca DNI, teléfono, email, cobertura, notas, otros
 * turnos, plan ni documentos: el DTO no los trae y esta vista no lee nada más. El contacto del consultorio (WhatsApp y
 * teléfono) solo viaja si algún camino manda a escribirle (`clinicContact`, E4).
 *
 * Acciones con las reglas del portal (las islas de UI-CLI con `scope: { kind: "guest" }`: la identidad es la cookie
 * `ks_bm` de ESTE turno, que viaja sola porque las actions se postean a `/booking/<id>/…`):
 *   - «Cambiar día y horario» solo con `reschedule.kind === "allowed"` → `/booking/<id>/reprogramar`;
 *   - «Cancelar turno» (refund con el monto EXACTO, R5; cancel) o «Avisar que no puedo ir»; `contact` → WhatsApp/Llamar;
 *   - BC3 C-AUS4, tarde (plazo del profesional): `forfeit` → «Cancelar igual» con la pérdida del server; `whatsapp` → el
 *     mensaje armado con el WhatsApp y el teléfono, sin botón (y sin repetir los accesos genéricos); C-AUS10: el aviso
 *     de la política del profesional (`policyNotice`);
 *   - «Pagar» con las opciones del server (C-PP-M1; para el invitado nunca «pagalo desde el plan», B4);
 *   - [CZ-$U2] ZB-22: cancelado con un cargo pendiente (`fee` del DTO, misma allow-list) → la pérdida con el copy sin
 *     cuenta de «Cancelar igual» («el consultorio te dice cómo pagarlo»), también después de recargar. Sin link a Pagos.
 * Un rechazo `notAllowed` (cookie vieja) recarga la página, que cae en «Este link ya no sirve».
 *
 * Server component (sin JS propio): las islas son las hojas de cancelar/avisar/pagar y «Guardá este link». «Agregar al
 * calendario» es `BookingCalendar` de UI-CLI (server, mismo copy y orden que `ResultCalendar` del resultado del turnero,
 * sin su isla ni `components/ui/button`: el grupo del turnero tiene techo de 135 kB) con el `.ics` de solo lectura.
 */
import Link from "next/link";
import type { PortalBookingDetailResult } from "@/lib/portal-bookings-internal";
import { refundTimeline, selfServiceNotes, SELF_SERVICE_COPY } from "@/lib/portal-self-service-copy";
import { formatARS } from "@/lib/format";
import { bookingReschedule, clinicBookingWizard, portalSignIn } from "@/lib/portal-paths";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { BookingCancelAction, BookingPayAction } from "@/components/portal/clinic/booking-manage";
import { manageTexts } from "@/components/portal/clinic/booking-manage-texts";
import { BookingCalendar, ContactButtons, Note, PolicyNotice, Tag, showClinicContact } from "@/components/portal/clinic/booking-blocks";
import { bookingDayLabel, bookingStatusTag, bookingTimeRange, bookingWhenLabel, untilLabel } from "@/components/portal/clinic/clinic-format";
import { directionsHref } from "@/components/portal/clinic/clinic-contact-links";
import { DETAIL_COPY } from "@/components/portal/clinic/clinic-copy";
import { IconCheck, IconHeart, IconPin, IconUser } from "@/components/portal/clinic/icons";
import c from "@/components/portal/clinic/clinic.module.css";
import { GUEST_COPY } from "./manage-copy";
import { SaveLink } from "./save-link";
import { MANAGE_STATUS_COPY, ManageStatusCard } from "./status-card";
import s from "./manage.module.css";

type Detail = PortalBookingDetailResult["booking"];

/** Lo que se dice del pago cuando no hay nada para pagar online (misma lista que el detalle del portal). */
const PAY_MESSAGE_REASONS = new Set(["paid", "in-flight", "hold", "no-account"]);

export function GuestBookingView({
  res,
  manageLink,
  now,
  userAgent,
  justRescheduled = false,
}: {
  res: PortalBookingDetailResult;
  /**
   * HF-TRN: vuelve de «Cambiar día y horario» (`?reprogramado=1`, lo pone el «Listo» de `/reprogramar`): tarjeta de
   * estado «Turno reprogramado» arriba. Un turno cancelado manda sobre esto.
   */
  justRescheduled?: boolean;
  /** «Guardá este link»: el link de gestión vigente (`guestManageLink`), o null si no se pudo firmar. */
  manageLink: string | null;
  now: Date;
  /** Del request: «Agregar al calendario» ofrece primero el de la plataforma (R11), decidido en el server sin JS. */
  userAgent: string | null;
}) {
  const { clinic, booking: b } = res;
  const scope = { kind: "guest" as const };
  const status = bookingStatusTag(b.status, b.scheduledForIso, now);
  const cancelled = b.status === "CANCELLED";
  const until = cancelled ? null : untilLabel(b.scheduledForIso, now);
  const summary = `${bookingWhenLabel(b.scheduledForIso, now)} · ${b.serviceName} con ${b.practitionerName}`;
  // B4: el DTO del invitado ya trae `isPlanBooking: false`; se pasa igual el literal para que ninguna nota hable del plan.
  const notes = cancelled
    ? []
    : selfServiceNotes(b.selfService, {
        clinicName: clinic.name,
        now,
        cancelMinMinutes: clinic.windows.cancelMinMinutes,
        rescheduleMinMinutes: clinic.windows.rescheduleMinMinutes,
        isPlanBooking: false,
      });
  const topNotes = notes.filter((n) => n.tone !== "neutral");
  const bottomNotes = notes.filter((n) => n.tone === "neutral");
  const directions = directionsHref(b.locationAddress);
  const canReschedule = !cancelled && b.selfService.reschedule.kind === "allowed";
  const pay = b.pay;
  const payOptions = !cancelled && pay.kind === "payable" ? pay.options : [];
  const payMessage = !cancelled && pay.kind === "unavailable" && PAY_MESSAGE_REASONS.has(pay.reason) ? pay.message : null;
  const showPay = !cancelled && (payOptions.length > 0 || payMessage !== null || b.paidOnlineCents > 0);
  const depositPaid = !cancelled && b.paidOnlineCents > 0;

  return (
    <div className={`${c.page} ${s.page}`} data-guest-booking={b.status}>
      <h1 className={c.title}>{GUEST_COPY.title}</h1>

      <section className={`${c.card} ${c.detailHead}`} aria-label={GUEST_COPY.title}>
        <div className={c.tags} style={{ marginTop: 0 }}>
          <Tag tone={status.tone}>{status.label}</Tag>
          {depositPaid ? <Tag tone="ok">{GUEST_COPY.depositPaid}</Tag> : null}
        </div>
        <div className={c.detailDate}>{bookingDayLabel(b.scheduledForIso, now)}</div>
        <div className={c.detailTime}>
          {bookingTimeRange(b.scheduledForIso, b.durationMin)}
          {until ? ` · ${until}` : ""}
        </div>
      </section>

      {!cancelled && justRescheduled ? (
        <ManageStatusCard tone="rescheduled" title={MANAGE_STATUS_COPY.rescheduledTitle}>
          <p style={{ margin: 0 }}>{MANAGE_STATUS_COPY.rescheduledLead(bookingWhenLabel(b.scheduledForIso, now), b.practitionerName)}</p>
          <p style={{ margin: "4px 0 0" }}>{SELF_SERVICE_COPY.reschedule.calendarNote}</p>
        </ManageStatusCard>
      ) : null}

      {/* HF-TRN: cancelado → la tarjeta de estado va ARRIBA, antes de los datos del turno (antes iba como nota chica). */}
      {cancelled ? <CancelledBlock b={b} bookAgain={clinic.bookingOpen ? clinicBookingWizard(clinic.slug) : null} /> : null}

      {topNotes.map((n) => (
        <Note key={n.text} tone={n.tone} role={n.tone === "ok" ? "status" : undefined}>
          {n.text}
        </Note>
      ))}

      <PortalList>
        {/* PP-ZF3 (ZB-5): filas de DATO → rótulo chico arriba y valor abajo (`labelFirst`), como el prototipo «gestionar». */}
        <PortalListRow icon={<IconHeart />} labelFirst subtitle={DETAIL_COPY.service} title={`${b.serviceName} · ${b.durationMin} min`} />
        <PortalListRow icon={<IconUser />} labelFirst subtitle={DETAIL_COPY.practitioner} title={b.practitionerName} />
        {b.locationName || b.locationAddress ? (
          <PortalListRow
            icon={<IconPin />}
            labelFirst
            // PP-ZF3 (ZB-6): sin dirección el valor ya es el nombre de la sede; repetirlo de rótulo daba «Principal /
            // Principal». Con dirección, el nombre de la sede es el rótulo y la dirección el valor.
            subtitle={b.locationAddress ? (b.locationName ?? DETAIL_COPY.place) : DETAIL_COPY.place}
            title={b.locationAddress ?? b.locationName ?? ""}
            trailing={
              directions && !cancelled ? (
                <a className={c.inlineLink} href={directions} target="_blank" rel="noopener noreferrer">
                  {DETAIL_COPY.directions}
                </a>
              ) : undefined
            }
          />
        ) : null}
      </PortalList>

      {showPay ? (
        <section className={`${c.card} ${c.cardPad}`} aria-labelledby="guest-pay-h">
          <h2 className={c.cardH} id="guest-pay-h">
            {DETAIL_COPY.pay}
          </h2>
          {b.paidOnlineCents > 0 ? (
            <div className={c.payRow}>
              <span>{DETAIL_COPY.paidOnline}</span>
              <b>{formatARS(b.paidOnlineCents)}</b>
            </div>
          ) : null}
          {payMessage ? <p className={c.tiny}>{payMessage}</p> : null}
          <BookingPayAction scope={scope} bookingId={b.bookingId} summary={summary} options={payOptions} />
        </section>
      ) : null}

      {/* ZB-4 (BC3): el contenedor y la isla se montan también cancelado (mismo lugar del árbol), para que el resultado de
          «Cancelar igual» siga a la vista cuando la page se re-renderiza; vacío, `.actions:empty` no ocupa lugar. */}
      <div className={c.actions}>
        {!cancelled && canReschedule ? (
          <Link className={`${c.btn} ${c.block}`} data-variant="primary" href={bookingReschedule(b.bookingId)} prefetch={false}>
            {SELF_SERVICE_COPY.actions.reschedule}
          </Link>
        ) : null}
        <BookingCancelAction
          scope={scope}
          bookingId={b.bookingId}
          scheduledForIso={b.scheduledForIso}
          summary={summary}
          texts={manageTexts(b.selfService.cancel, clinic.name)}
          cancel={b.selfService.cancel}
          closed={cancelled}
        />
        {!cancelled && showClinicContact(b.selfService) ? <ContactButtons contact={b.clinicContact} /> : null}
      </div>

      {bottomNotes.map((n) => (
        <Note key={n.text} tone="neutral">
          {n.text}
        </Note>
      ))}

      {/* BC3 C-AUS10: la política del profesional de ESTE turno (null si no está activo y futuro). */}
      {!cancelled ? <PolicyNotice lines={b.policyNotice} /> : null}

      {b.calendar ? <BookingCalendar googleUrl={b.calendar.googleUrl} icsUrl={b.calendar.icsUrl} userAgent={userAgent} /> : null}

      {manageLink ? <SaveLink path={manageLink} /> : null}

      <section className={s.account} aria-labelledby="guest-account-h" data-account-cta="">
        <h2 id="guest-account-h">{GUEST_COPY.accountTitle}</h2>
        <p>{GUEST_COPY.accountLead}</p>
        {/* Link plano: el ingreso del portal es otra superficie (otro bundle); con `?c=` vuelve a ESTE consultorio. */}
        <a className={`${c.btn} ${c.block}`} data-variant="tinted" href={portalSignIn({ slug: clinic.slug })}>
          {GUEST_COPY.accountCta}
        </a>
      </section>
    </div>
  );
}

/**
 * Turno cancelado (prototipo `#gestionar~cancelado`): reintegro en curso / hecho / a cargo del consultorio, o sin plata.
 * HF-TRN: siempre abre con la tarjeta de estado «Turno cancelado» (quién lo canceló o lo que quedó debiendo) y «Sacar
 * otro turno» adentro; el detalle del reintegro (a cargo del consultorio o la línea de tiempo) va debajo.
 */
function CancelledBlock({ b, bookAgain }: { b: Detail; bookAgain: string | null }) {
  const again = bookAgain ? (
    <a className={`${c.btn} ${c.block}`} data-variant="primary" href={bookAgain}>
      {DETAIL_COPY.bookAnother}
    </a>
  ) : null;
  // [CZ-$U2] El invitado no tiene Pagos: la frase sin cuenta. Perdonado o cobrado: la nota de siempre.
  // `owedCents` (no `amountCents`): con la seña descontada se debe la diferencia, la misma cifra que dijo «Cancelar igual».
  const feeOwedCents = b.fee?.status === "PENDING" && b.fee.owedCents > 0 ? b.fee.owedCents : 0;
  const lead =
    b.cancelledBy === "clinic"
      ? DETAIL_COPY.cancelledByClinic
      : !b.refund && feeOwedCents > 0
        ? SELF_SERVICE_COPY.cancelled.forfeit({ forfeitCents: 0, feeOwedCents }, false)
        : DETAIL_COPY.cancelledByYou;
  // Con la línea de tiempo del reintegro, «Sacar otro turno» sigue al pie de esa tarjeta (como antes).
  const timeline = b.cancelledBy !== "clinic" && b.refund !== null && b.refund.status !== "pending";
  const card = (
    <ManageStatusCard tone="cancelled" title={MANAGE_STATUS_COPY.cancelledTitle} action={timeline ? undefined : again}>
      <p style={{ margin: 0 }}>{lead}</p>
    </ManageStatusCard>
  );
  if (b.cancelledBy === "clinic" || !b.refund) return card;
  if (b.refund.status === "pending") {
    // El reintegro automático no salió (cron agotado, C-PP-M2): lo hace el consultorio.
    return (
      <>
        {card}
        <Note tone="warn">{SELF_SERVICE_COPY.cancelled.refundByClinicPayment}</Note>
      </>
    );
  }
  const steps = refundTimeline();
  const done = b.refund.status === "done";
  return (
    <>
      {card}
      <section className={`${c.card} ${c.cardPad}`} aria-labelledby="guest-refund-h" data-refund={b.refund.status}>
        <div className={c.payRow} style={{ padding: 0 }}>
          <b id="guest-refund-h" style={{ fontSize: 17 }}>
            {done ? DETAIL_COPY.refundDone : DETAIL_COPY.refundTitle}
          </b>
          <b>{formatARS(b.refund.cents)}</b>
        </div>
        <ol className={c.timeline}>
          {steps.map((st, i) => {
            const state = done || i === 0 ? "done" : i === 1 ? "now" : "todo";
            return (
              <li key={st.title} className={c.tl} data-state={state}>
                <span className={c.tlB} aria-hidden="true">
                  {state === "done" ? <IconCheck /> : null}
                </span>
                <div>
                  <div className={c.tlT}>{st.title}</div>
                  {st.detail ? <div className={c.tlS}>{st.detail}</div> : null}
                </div>
              </li>
            );
          })}
        </ol>
        {done ? <p className={c.tiny}>{DETAIL_COPY.refundDoneDetail}</p> : null}
        {again}
      </section>
    </>
  );
}

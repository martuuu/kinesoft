"use client";

import { useEffect, useState } from "react";
import { Tag } from "@/components/ui/tag";
import { ButtonLink, buttonClassName } from "@/components/ui/button";
import { IconArrow, IconCheck, IconClock, IconX } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { formatARS } from "@/lib/format";
import type { PublicBookingStatus, PublicPayRetryView } from "@/lib/public-booking-types";
import { payMinutesLeft } from "@/lib/booking-capacity";
import { BookAgainLink, BookingFrame } from "./booking-unavailable";
import { readWaSaved } from "./wa-saved-flag";
import { readTurneroOutcome, type TurneroOutcome } from "./turnero-outcome";
import { AccountCta, ResultCalendar, SaveManageLink, resultGoogleUrl } from "./result-extras";
import { clinicLogoPath } from "@/lib/portal-branding";
import { clinicBookings, portalSignIn } from "@/lib/portal-paths";
import s from "./booking-result.module.css";

/**
 * `ok` / `pending` / `failed` vienen de la URL (back_urls de Mercado Pago). El resto sale del estado: `reserved` (TP-0,
 * turno sin cobro online) y, con el cobro de T5 (TP-3h, C-TP8 `onlineCharge`), `paid` (pagado total), `deposit` (seña
 * pagada), `failed-optional` (OPTIONAL «Pagar ahora» rechazado: el turno sigue reservado) y `refunded`.
 */
export type BookingResultVariant =
  | "ok"
  | "pending"
  | "failed"
  | "reserved"
  | "paid"
  | "deposit"
  | "failed-optional"
  | "refunded"
  /** CF4 (E2, TPX): el pago entró pero el turno no se asignó (fuera de término / horario ocupado → CANCELLED). */
  | "unassigned"
  /**
   * CF5 (D-CF5-9, UIP): el profesional bloqueó el horario mientras el paciente pagaba y la reserva se anuló (o se va a
   * anular en `/pagar`). Antes `retry.kind === "blocked"` no caía en ningún estado y la pantalla quedaba sin salida.
   */
  | "blocked";

/**
 * Literales de `TURNERO_PAYMENT_COPY` y `RECEIPT_COPY` (`lib/online-payments-copy.ts`, TP-P5), copiados con paridad
 * fijada por `tests/unit/render/booking-result.test.tsx`. No se importa: webpack no recorta exports de un módulo
 * compartido entre rutas y el módulo de copy entero sumaba ~2 kB gz a `/booking/[id]/*` (techo +0,5, §25.11).
 */
export const RESULT_MONEY_COPY = {
  depositPaid: "Seña pagada",
  paid: "Pagado",
  refunded: "Reintegrado",
  restAtClinic: "Resto en el consultorio",
  operation: "N° de operación",
  date: "Fecha",
  method: "Medio de pago",
} as const;

/**
 * WA-U4 (§26.5): solo cuando el submit devolvió `whatsappConsent: "saved"` (marca de `wa-saved-flag`). Con
 * `invalid_phone`/`unavailable` o sin casilla no se dice nada: prometer avisos que no van a salir es peor que callar.
 */
export const RESULT_WA_LINE = "Te vamos a avisar por WhatsApp."; // claim-ok: lib/public-booking-types.ts:92

/**
 * PP (H-CLAIM-6): líneas del resultado que dependen de lo que devolvió el submit (`turnero-outcome`).
 *   - `emailSent`: solo con `confirmationEmailSent: true` (el transporte aceptó el mail antes de responder).
 *   - `linkRequested`: literal de `portalLinkRequestedMessage` (`lib/portal-link-internal.ts`, server-only), paridad en
 *     `[PP-UI-TRN-BR6]`.
 */
export const RESULT_OUTCOME_COPY = {
  // claim-ok: lib/public-booking.ts:679
  emailSent: "Te mandamos un email con los datos del turno.",
  linkRequested: (clinicName: string) => `Le pedimos a ${clinicName} que te vincule.`,
  linkRequestedLead: "Cuando lo haga, vas a ver este turno en tu cuenta.",
  forOther: "El turno queda a nombre de esa persona y no aparece en tus turnos.",
} as const;

/** 60 consultas cada 3 s ≈ 3 min: después se deja de consultar y se dice qué hacer, sin prometer nada. */
export const MAX_POLL_ATTEMPTS = 60;
const POLL_MS = 3000;

/**
 * Variante efectiva: el estado real del turno manda sobre la URL (MP vuelve a `/ok` antes de que llegue el webhook, y el
 * poller promueve pending → ok cuando el webhook lo marca PAID).
 *
 * TP-3h: con un cobro de T5 manda el COBRO (la seña no toca `paymentStatus`, TP-D7: con la regla vieja una seña pagada
 * se leía «Confirmado» sin decir cuánto falta, y un OPTIONAL rechazado decía «El turno no quedó confirmado» cuando sí
 * quedó). Un cobro vivo (ACTIVE/AUTHORIZED) es «procesando» salvo que MP haya vuelto por `/failed`: ahí el turno
 * reservado (OPTIONAL, CONFIRMED) sigue en pie y el hold de REQUIRED (PENDING) no. Vencido/anulado con el turno
 * CONFIRMED (Mercado Pago caído en OPTIONAL, o las 48 h) = reservado sin pago.
 */
export function effectiveVariantFor(status: PublicBookingStatus, variant: BookingResultVariant): BookingResultVariant {
  const c = status.onlineCharge;
  if (c) {
    if (c.status === "REFUNDED") return "refunded";
    // CF5 (D-CF5-9): reserva anulada por un bloqueo del profesional (`cancelReason: slot_blocked`). Va antes del PAID
    // a propósito solo para lo NO pagado: un pago acreditado sobre el horario bloqueado sigue siendo «unassigned» (con
    // la bajada `paidBlockedLead`), porque ahí hay plata del paciente que el consultorio tiene que resolver.
    if (c.blockedByPractitioner && c.status !== "PAID" && status.status === "CANCELLED") return "blocked";
    // CF4 (E2, H-MPW-1): un pago que llegó fuera de término (o con el horario ya ocupado) deja el cobro PAID y el turno
    // CANCELLED. Antes de TPX esta rama decía «¡Turno confirmado!» de un turno que no existe.
    if (c.status === "PAID" && status.status === "CANCELLED") return "unassigned";
    if (c.status === "PAID") return c.kind === "DEPOSIT" ? "deposit" : "paid";
    const reserved = status.status === "CONFIRMED";
    if (c.status === "ACTIVE" || c.status === "AUTHORIZED") {
      // CF5 (UIP): AUTHORIZED = Mercado Pago está revisando un pago (in_process). Aunque MP haya vuelto por `/failed`
      // (lo hace con los pagos en revisión, F6), decir «El pago no se completó» y ofrecer «Volver a reservar» invitaba a
      // un segundo pago. Ahora es «procesando» y corre el poller de `pending` hasta que se acredite o se rechace.
      if (variant !== "failed" || c.status === "AUTHORIZED") return "pending";
      return reserved ? "failed-optional" : "failed";
    }
    if (!reserved) return "failed";
    return variant === "failed" ? "failed-optional" : "reserved";
  }
  if (status.paymentStatus === "PAID") return "ok";
  // TP-0: sin cobro online el turno nace CONFIRMED/UNPAID y no hay pago que esperar. Sin esta rama, el wizard llevaba a
  // `/ok` y se leía «¡Turno confirmado!» con «Monto $ 0», y un `/failed` abierto a mano decía «El pago no se completó».
  // Solo con `onlinePayment === false` explícito: los fixtures/payloads viejos (sin el campo) siguen como antes.
  if (status.onlinePayment === false && status.status === "CONFIRMED") return "reserved";
  if (status.paymentStatus === "FAILED") return "failed";
  if (status.paymentStatus === "AUTHORIZED" || status.status === "PENDING") return "pending";
  return variant;
}

/**
 * [VX2-d2] Copy de cada variante. Sin promesas (§0.2, PL-F1c): no sale ningún email de confirmación, y no se promete
 * cancelación ni recordatorio. Antes la card mostraba `PENDING · UNPAID` y «Reintentos: 12 / 60» (jerga interna): el
 * paciente ve un estado en palabras. TP-3h: vocabulario de §25.10 (seña, pago, reintegro, «Mercado Pago» completo).
 */
export const RESULT_COPY: Record<BookingResultVariant, { title: string; lead: string; state: string }> = {
  ok: {
    title: "¡Turno confirmado!",
    lead: "Abajo tenés los detalles. También lo ves en «Mis turnos».",
    state: "Confirmado",
  },
  paid: {
    title: "¡Turno confirmado!",
    lead: "Recibimos tu pago. Abajo tenés los detalles y el comprobante.",
    state: RESULT_MONEY_COPY.paid,
  },
  deposit: {
    title: "¡Turno confirmado!",
    lead: "Recibimos tu seña. El resto lo pagás en el consultorio.",
    state: RESULT_MONEY_COPY.depositPaid,
  },
  pending: {
    title: "Procesando tu pago…",
    lead: "Apenas Mercado Pago lo confirme, esta pantalla se actualiza sola.",
    state: "Esperando el pago",
  },
  failed: {
    title: "El pago no se completó",
    lead: "El turno no quedó confirmado. Podés volver a reservar y elegir otra forma de pago.",
    state: "Pago no completado",
  },
  "failed-optional": {
    title: "El pago no se completó",
    lead: "No te preocupes: tu turno quedó reservado y lo pagás en el consultorio.",
    state: "Reservado",
  },
  reserved: {
    title: "¡Turno reservado!",
    lead: "Te esperamos. El pago lo hacés en el consultorio.",
    state: "Reservado",
  },
  unassigned: {
    title: "El turno no quedó reservado",
    // CF4 ZF2 (ZB-9): activo y para el paciente (antes «El consultorio ya tiene el aviso…»).
    lead: "Recibimos tu pago, pero el turno ya no estaba disponible. Ya le avisamos al consultorio para que te reintegre el pago o te dé otro horario.",
    state: "Sin turno",
  },
  refunded: {
    title: "Pago reintegrado",
    lead: "Mercado Pago te devolvió el pago de este turno. Si tenés dudas, consultá con el consultorio.",
    state: RESULT_MONEY_COPY.refunded,
  },
  blocked: {
    title: "El turno no quedó reservado",
    lead: "El profesional bloqueó ese horario. Elegí otro.",
    state: "Sin turno",
  },
};

/**
 * CF5 (UIP): literales de `PUBLIC_SLOT_BLOCKED_COPY` (`lib/online-payments-copy.ts`, K) copiados con paridad fijada por
 * `tests/unit/render/booking-result.test.tsx`, por el mismo motivo que `RESULT_MONEY_COPY`: importar el módulo de copy
 * suma ~2 kB gz a `/booking/[id]/*` (turnero ≤ 135 kB).
 */
export const RESULT_SLOT_BLOCKED_COPY = {
  slotBlocked: "El profesional bloqueó ese horario. Elegí otro.",
  paidBlockedLead:
    "Recibimos tu pago, pero el profesional bloqueó ese horario. El consultorio te va a reintegrar el pago o darte otro turno.",
  verifyUnavailable: "No pudimos verificar tu pago con Mercado Pago. Esperá unos segundos y probá de nuevo.",
} as const;

/**
 * CF4 (E2, decisión 16 de Martin): la pasarela de 15 min en `/failed` y `/pending` (y `/ok` si el pago no se aprobó).
 * «Solo deja insistir nuevamente si le queda tiempo… caso contrario, tiene que volver al menú de selección de hora».
 */
export const RESULT_RETRY_COPY = {
  minutesLeft: (n: number) => `Te quedan ${n} min para pagar`,
  retry: "Intentar de nuevo",
  failedLead: "Tu horario sigue reservado mientras te quede tiempo para pagar.",
  expiredTitle: "Se terminó el tiempo para pagar",
  // CF4 ZF2 (ZB-10): no afirma «se liberó»: el cupo se retiene 10 min más (margen invisible de E2) y en `/pending` el
  // pago puede seguir confirmándose. Dice solo lo que es cierto para el paciente.
  expiredLead: "Ya no tenés el horario reservado. Elegí otro para reservar.",
  chooseOther: "Elegir otro horario",
  // CF5 (UIP): mientras el POST a `/pagar` busca el pago en Mercado Pago y abre el checkout (puede tardar 1-3 s).
  retryBusy: "Abriendo Mercado Pago…",
} as const;

/** Cada cuánto baja la cuenta regresiva (los minutos se redondean hacia arriba: alcanza con 15 s). */
const COUNTDOWN_MS = 15_000;

/**
 * CF5 (UIP): consulta en `/failed` mientras la pasarela sigue abierta. Más espaciado que el de `pending` (3 s): acá no
 * se espera un webhook inminente sino un cambio posible (el pago que se acreditó en otra pestaña, el bloqueo del
 * profesional). La pasarela dura ≤ 15 min → ≤ 90 consultas, y solo con la pestaña visible.
 */
export const RETRY_POLL_MS = 10_000;

const DONE: ReadonlySet<BookingResultVariant> = new Set(["ok", "paid", "deposit", "reserved", "failed-optional"]);

/** Cuando el poller se queda sin consultas y Mercado Pago todavía no confirmó. */
export const PENDING_TIMEOUT_NOTE =
  "Mercado Pago todavía no nos confirmó el pago. Actualizá esta página en unos minutos para ver el estado del turno.";

/**
 * Página de resultado después de Mercado Pago (o de reservar sin cobro, TP-0: variante `reserved`, sin poller). Consulta
 * `/api/booking/:id/status` cada 3 s hasta `MAX_POLL_ATTEMPTS` veces o hasta un estado final. TP-3h: sin el botón
 * «Simular webhook PAID» de desarrollo (llamaba a `devMarkBookingPaid`, que TP-3z borra): en local se paga en el MP
 * falso (`MP_CONNECT_MODE=fake`, TP-D21), que manda el webhook de verdad.
 */
export function BookingResult({
  initial,
  variant,
  waNoticeSaved = false,
  retry = null,
  verifyUnavailable = false,
  outcome: outcomeProp = null,
}: {
  initial: PublicBookingStatus;
  variant: BookingResultVariant;
  /** CF4 (TPX): lo que calculó el server al renderizar (`loadPublicPayRetry`). */
  retry?: PublicPayRetryView;
  /** WA-U4: forzado (render test); en la app sale de la marca de la sesión (`wa-saved-flag`), después de hidratar. */
  waNoticeSaved?: boolean;
  /**
   * CF5 (H-PUB-1): `/pagar` volvió con `?verify=1` porque no pudo verificar con Mercado Pago (búsqueda caída, tope,
   * pago vivo que no se pudo aplicar). El reintento se ofrece igual: es `/pagar` otra vez, que vuelve a buscar.
   */
  verifyUnavailable?: boolean;
  /** PP (H-CLAIM-6): forzado en el render test; en la app sale de la marca de la sesión (`turnero-outcome`). */
  outcome?: TurneroOutcome | null;
}) {
  const [status, setStatus] = useState(initial);
  // Igual que `waSaved`: en un efecto (el server no ve `sessionStorage` y el HTML hidratado tiene que coincidir).
  const [outcome, setOutcome] = useState<TurneroOutcome | null>(outcomeProp);
  useEffect(() => {
    const read = readTurneroOutcome(initial.bookingId);
    if (read) setOutcome(read);
  }, [initial.bookingId]);
  // En un efecto y no en el estado inicial: el server no ve `sessionStorage` y el HTML hidratado tiene que coincidir.
  const [waSaved, setWaSaved] = useState(waNoticeSaved);
  useEffect(() => {
    if (readWaSaved(initial.bookingId)) setWaSaved(true);
  }, [initial.bookingId]);
  const [attempts, setAttempts] = useState(0);
  const fromStatus = effectiveVariantFor(status, variant);
  // CF5 (D-CF5-9): el server vio el bloqueo sobre una reserva todavía PENDING (`slotBlockedVerdict`): `/pagar` la va a
  // anular, así que no se ofrece pagar. Solo pisa los estados «esperando el pago»: si el pago ya entró, manda el cobro.
  const effective: BookingResultVariant =
    retry?.kind === "blocked" && (fromStatus === "failed" || fromStatus === "pending") ? "blocked" : fromStatus;

  useEffect(() => {
    // `reserved` también es final: no hay webhook que esperar.
    if (effective !== "pending") return;
    if (attempts >= MAX_POLL_ATTEMPTS) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/booking/${initial.bookingId}/status`, { cache: "no-store" });
        if (res.ok) setStatus((await res.json()) as PublicBookingStatus);
      } finally {
        setAttempts((a) => a + 1);
      }
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [attempts, effective, initial.bookingId]);

  // CF4 (TPX): cuenta regresiva relativa al reloj del navegador (desde que llegó la página), no a la hora del server:
  // un reloj de celular corrido no adelanta ni atrasa el plazo. Al llegar a 0 la página pasa a «Se terminó el tiempo».
  const [leftMs, setLeftMs] = useState(retry?.kind === "retry" ? retry.remainingMs : 0);
  useEffect(() => {
    if (retry?.kind !== "retry") return;
    const deadline = Date.now() + retry.remainingMs;
    const t = setInterval(() => setLeftMs(Math.max(0, deadline - Date.now())), COUNTDOWN_MS);
    return () => clearInterval(t);
  }, [retry]);
  const c = status.onlineCharge;
  const waitingPay = effective === "failed" || effective === "pending";
  // Con un pago en revisión (AUTHORIZED, p. ej. lo que trajo el poller) no se ofrece otro: sería un segundo pago.
  const canRetry = waitingPay && retry?.kind === "retry" && leftMs > 0 && c?.status !== "AUTHORIZED";
  const payExpired = waitingPay && (retry?.kind === "expired" || (retry?.kind === "retry" && leftMs <= 0));
  const bookAgainUrl =
    retry?.kind === "expired" || retry?.kind === "blocked" ? retry.bookAgainUrl : `/c/${status.tenantSlug}/booking`;

  // CF5 (UIP): en `/failed` con la pasarela abierta también se consulta, con la pestaña visible: si el pago se acreditó
  // (otra pestaña, un pago en revisión que MP aprobó) o el profesional bloqueó el horario, la pantalla lo dice sola en
  // vez de seguir ofreciendo «Intentar de nuevo». Se corta cuando vence la pasarela (`canRetry` pasa a false con la
  // cuenta regresiva) o cuando el estado deja de ser `failed`. Al volver a la pestaña se consulta en el momento.
  const pollRetry = effective === "failed" && canRetry;
  useEffect(() => {
    if (!pollRetry) return;
    let alive = true;
    let inFlight = false;
    const check = async () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        const res = await fetch(`/api/booking/${initial.bookingId}/status`, { cache: "no-store" });
        if (alive && res.ok) setStatus((await res.json()) as PublicBookingStatus);
      } catch {
        // Sin red: se reintenta en el próximo tick. El botón sigue funcionando (es un POST, no depende de esto).
      } finally {
        inFlight = false;
      }
    };
    const t = setInterval(check, RETRY_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollRetry, initial.bookingId]);

  const baseCopy = RESULT_COPY[effective];
  const copy = payExpired
    ? { ...baseCopy, title: RESULT_RETRY_COPY.expiredTitle, lead: RESULT_RETRY_COPY.expiredLead }
    : canRetry && effective === "failed"
      ? { ...baseCopy, lead: RESULT_RETRY_COPY.failedLead }
      : effective === "unassigned" && c?.blockedByPractitioner
        ? // CF5 (D-CF5-9): pagó a tiempo pero el profesional bloqueó el horario; el motivo es otro que «ya no estaba».
          { ...baseCopy, lead: RESULT_SLOT_BLOCKED_COPY.paidBlockedLead }
        : baseCopy;
  const timedOut = effective === "pending" && attempts >= MAX_POLL_ATTEMPTS;
  const showVerify = verifyUnavailable && waitingPay && !payExpired;

  return (
    <BookingFrame
      clinicName={status.tenantName}
      logoUrl={clinicLogoPath(status.tenantSlug)}
      palette={status.palette}
      topRight={<BookAgainLink slug={status.tenantSlug} />}
    >
      {/* role=status: el lector de pantalla anuncia el cambio pending → ok/failed que hace el poller. */}
      <div role="status" aria-live="polite">
        <StatusIcon variant={effective} />
        <h1 className={cn("k-display", s.title)}>{copy.title}</h1>
        <p className={s.lead}>{copy.lead}</p>
        {/* Solo con el turno en pie (DONE): procesando el pago (hold PENDING, C-WA2 no le escribe a un PENDING) o con el
            pago caído todavía no hay turno que avisar. El poller la hace aparecer cuando pasa a confirmado. */}
        {waSaved && DONE.has(effective) && <p className={s.lead}>{RESULT_WA_LINE}</p>}
        {/* PP (H-CLAIM-6): solo si el mail SALIÓ (`confirmationEmailSent`); si no, no se promete nada. */}
        {outcome?.emailSent && DONE.has(effective) && <p className={s.lead}>{RESULT_OUTCOME_COPY.emailSent}</p>}
        {outcome?.who === "other" && DONE.has(effective) && <p className={s.lead}>{RESULT_OUTCOME_COPY.forOther}</p>}
        {outcome?.portalLink === "requested" && DONE.has(effective) && (
          <p className={s.lead}>
            {RESULT_OUTCOME_COPY.linkRequested(status.tenantName)} {RESULT_OUTCOME_COPY.linkRequestedLead}
          </p>
        )}
      </div>

      <dl className={s.details}>
        <DetailRow label="Profesional" value={status.practitionerName} />
        <DetailRow label="Servicio" value={status.serviceName} sub={`${status.durationMin} min`} />
        <DetailRow
          label="Fecha y hora"
          value={new Date(status.scheduledFor).toLocaleString("es-AR", {
            weekday: "long",
            day: "numeric",
            month: "long",
            hour: "2-digit",
            minute: "2-digit",
            // 24 h como el resto del turnero: «08:30 p. m.» se leía raro.
            hourCycle: "h23",
            timeZone: "America/Argentina/Buenos_Aires",
          })}
        />
        <MoneyRows status={status} variant={effective} />
        <div className={s.row}>
          <dt className={s.term}>Estado</dt>
          <dd className={s.value}>
            <Tag
              tone={DONE.has(effective) ? "lime" : effective === "pending" ? "sky" : "soft"}
              variant="outline"
            >
              {copy.state}
            </Tag>
          </dd>
        </div>
        {/* Comprobante resumido (C-TP8: solo con el cobro PAID/REFUNDED). */}
        {c?.receipt && (
          <>
            <DetailRow label={RESULT_MONEY_COPY.operation} value={c.receipt.operationId} />
            <DetailRow label={RESULT_MONEY_COPY.date} value={c.receipt.approvedAtLabel} />
            <DetailRow label={RESULT_MONEY_COPY.method} value={c.receipt.methodLabel} />
          </>
        )}
      </dl>

      {/* BC3 C-AUS10: la política del profesional (plazos, seña y multa) que pidió `/ok` (`initial`: el poller no la
          trae, así que no se toma de `status`). Solo con el turno en pie. */}
      {DONE.has(effective) && initial.policyNotice && initial.policyNotice.length > 0 && (
        <p className={s.note} data-policy-notice="" style={{ whiteSpace: "pre-line", textAlign: "left" }}>
          {initial.policyNotice.join("\n")}
        </p>
      )}
      {DONE.has(effective) && <DoneActions status={status} outcome={outcome} />}
      {showVerify && !canRetry && <p className={s.verify}>{RESULT_SLOT_BLOCKED_COPY.verifyUnavailable}</p>}
      {canRetry && retry?.kind === "retry" && (
        <div className={s.actions}>
          {showVerify && <p className={s.verify}>{RESULT_SLOT_BLOCKED_COPY.verifyUnavailable}</p>}
          <p className={s.note}>{RESULT_RETRY_COPY.minutesLeft(payMinutesLeft(leftMs))}</p>
          {/* El checkout del MISMO cobro (misma reserva): nunca otro turno ni otro cobro. */}
          <RetryForm action={retry.url} />
        </div>
      )}
      {(payExpired || effective === "blocked") && (
        <div className={s.actions}>
          <ButtonLink href={bookAgainUrl} size="lg" block>
            {RESULT_RETRY_COPY.chooseOther} <IconArrow size={14} />
          </ButtonLink>
        </div>
      )}
      {(effective === "failed" || effective === "unassigned") && !canRetry && !payExpired && (
        <div className={s.actions}>
          <ButtonLink href={`/c/${status.tenantSlug}/booking`} size="lg" block>
            {effective === "unassigned" ? RESULT_RETRY_COPY.chooseOther : "Volver a reservar"} <IconArrow size={14} />
          </ButtonLink>
        </div>
      )}
      {timedOut && <p className={s.note}>{PENDING_TIMEOUT_NOTE}</p>}
    </BookingFrame>
  );
}

/**
 * CF5 (F6, PUBK §4): «Intentar de nuevo» es un `<form method="post">` a `/booking/<id>/pagar`, no un `ButtonLink`:
 * `next/link` prefetchea el href (y el router lo pide como RSC), y `/pagar` es lo que busca el pago en Mercado Pago y
 * reabre el checkout. El GET de `/pagar` queda solo para el replay del wizard. Funciona sin JS (submit nativo, 303 al
 * checkout); con JS, `aria-busy` y el texto «Abriendo Mercado Pago…» mientras el server responde, y un segundo toque
 * no manda otro POST. Sin `disabled`: deshabilitar el submitter dentro del submit cancela el envío en algunos
 * navegadores (mismo criterio que `components/auth/auth-submit.tsx`). `pageshow` con bfcache (el paciente vuelve con
 * «atrás» desde Mercado Pago) devuelve el botón a su estado normal.
 */
function RetryForm({ action }: { action: string }) {
  const [sent, setSent] = useState(false);
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setSent(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  return (
    <form
      method="post"
      action={action}
      onSubmit={(e) => {
        if (sent) e.preventDefault();
        else setSent(true);
      }}
    >
      <button
        type="submit"
        className={buttonClassName({ variant: "primary", size: "lg", block: true })}
        aria-busy={sent || undefined}
        aria-disabled={sent || undefined}
      >
        {sent ? (
          RESULT_RETRY_COPY.retryBusy
        ) : (
          <>
            {RESULT_RETRY_COPY.retry} <IconArrow size={14} />
          </>
        )}
      </button>
    </form>
  );
}

function StatusIcon({ variant }: { variant: BookingResultVariant }) {
  const done = DONE.has(variant);
  const tone = done ? s.iconOk : variant === "pending" ? s.iconPending : s.iconFailed;
  return (
    <div className={cn(s.icon, tone)} aria-hidden="true">
      {done ? (
        <IconCheck size={28} stroke={3} />
      ) : variant === "pending" ? (
        <IconClock size={28} />
      ) : (
        <IconX size={28} stroke={3} />
      )}
    </div>
  );
}

function DetailRow({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className={s.row}>
      <dt className={s.term}>{label}</dt>
      <dd className={s.value}>
        {value}
        {sub && <span className={s.sub}>{sub}</span>}
      </dd>
    </div>
  );
}

/**
 * Filas de plata. Nunca «$ 0» (H-TP2): sin monto no hay fila.
 *   - seña pagada: la seña y el resto en el consultorio (`remainingCents`, copago − señas: la misma cuenta que la agenda);
 *   - reservado / OPTIONAL rechazado: lo que se paga en el consultorio (con cobro, lo que falta; sin cobro, el precio);
 *   - el resto: el monto del pago (o el legado).
 */
function MoneyRows({ status, variant }: { status: PublicBookingStatus; variant: BookingResultVariant }) {
  const c = status.onlineCharge;
  if (variant === "deposit" && c) {
    return (
      <>
        <DetailRow label={RESULT_MONEY_COPY.depositPaid} value={formatARS(c.amountCents)} />
        {c.remainingCents != null && c.remainingCents > 0 && <DetailRow label={RESULT_MONEY_COPY.restAtClinic} value={formatARS(c.remainingCents)} />}
      </>
    );
  }
  if (variant === "reserved" || variant === "failed-optional") {
    const atClinic = c ? c.remainingCents : status.amountCents;
    return atClinic != null && atClinic > 0 ? <DetailRow label="A pagar en el consultorio" value={formatARS(atClinic)} /> : null;
  }
  return status.amountCents != null && status.amountCents > 0 ? (
    <DetailRow label="Monto" value={formatARS(status.amountCents)} />
  ) : null;
}

/**
 * PP (H-CLAIM-6, R7, R9/R11): acciones con el turno en pie, según quién reservó (`outcome`).
 *   - Sin marca (otra pestaña, storage bloqueado, fixtures): «Ver mis turnos» al portal, como antes de PP.
 *   - «Para mí» vinculada (o ya era suya): «Ver mis turnos» a los turnos de ESE consultorio en el portal.
 *   - «Para otra persona»: sin «Ver mis turnos» (el turno no es de la cuenta).
 *   - Sin sesión: «Guardá este link» (R7) y el CTA de cuenta (el reclamo de la ficha sale de la cookie `ks_claim`).
 *   - Siempre: «Agregar al calendario» (Google desde el estado público; `.ics` solo con el path firmado del submit).
 */
function DoneActions({ status, outcome }: { status: PublicBookingStatus; outcome: TurneroOutcome | null }) {
  const googleUrl = resultGoogleUrl({
    clinicName: status.tenantName,
    practitionerName: status.practitionerName,
    scheduledFor: status.scheduledFor,
    durationMin: status.durationMin,
  });
  const mine = outcome?.who === "self" && outcome.portalLink !== "requested";
  return (
    <>
      {(!outcome || mine) && (
        <div className={s.actions}>
          {/* Sin marca: el link de siempre (`/portal`, el hub decide). Con «Para mí»: los turnos de este consultorio. */}
          <ButtonLink href={mine ? clinicBookings(status.tenantSlug) : "/portal"} size="lg" block>
            Ver mis turnos <IconArrow size={14} />
          </ButtonLink>
        </div>
      )}
      <ResultCalendar googleUrl={googleUrl} icsUrl={outcome?.icsLinkPath ?? null} />
      {outcome?.manageLinkPath && !mine && (
        <SaveManageLink path={outcome.manageLinkPath} emailGiven={outcome.emailGiven} />
      )}
      {outcome?.who === "anon" && <AccountCta href={portalSignIn({ slug: status.tenantSlug })} />}
    </>
  );
}

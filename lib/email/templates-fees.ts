/**
 * BC3 · AUS-MAIL (W1) · Mail del cargo por ausencia al paciente (C-AUS8). Puro: datos → { subject, html, text }, sobre
 * `composeClinic` de `templates.ts` (marca del consultorio, D-PP-21, como los mails del turno).
 *
 * **Sin PHI (C-AUS8).** El mail lo puede leer cualquiera con acceso al buzón y viaja por proveedores de terceros: ni
 * servicio, ni profesional, ni diagnóstico, ni el nombre del paciente. La firma NO los recibe (mismo criterio que
 * `paymentLinkEmail` y `portalDocumentEmail`): solo el horario del turno, el tipo del cargo y centavos. El texto del
 * turno sale de `lib/booking-fee-message-logic.ts` (el mismo concepto que el link de MP y Cobros).
 *
 * Tres variantes, todas con el mismo armado:
 *  - Con link de MP (`payUrl`, C-AUS8: MP prendido, cuenta ACTIVE, `chargeViaMp`, diferencia ≥ $1): botón «Pagar $X»,
 *    vencimiento del link y la línea anti-phishing de `paymentLinkEmail`.
 *  - Sin link: «Podés pagarlo en el consultorio» y, si hay `portalUrl`, «Ver mi cuenta» (el portal muestra «Pagar»
 *    cuando corresponde).
 *  - Cubierto por lo pagado de antemano (diferencia 0, el cargo nace PAID por DEPOSIT): solo informa, sin botón de pago.
 *
 * CF6b (D-CF6-B14): el cargo de un turno de plan usa este mismo mail con `plan: true`, que suma la línea «Se suma a lo
 * que debés de tu plan.» (con el link de pago de siempre si lo hay). Sin título del plan (C-PSM13).
 *
 * Los links llegan ABSOLUTOS y del host canónico (quien manda el mail los pasa por `canonicalUrl`, como
 * `buildPatientBookingMail`); acá además `composeClinic` descarta lo que no sea http(s). El `kind` del EmailLog
 * (`booking_fee_patient`) lo suma `lib/email/types.ts` por handoff.
 */
import type { RenderedEmail } from "@/lib/email/types";
import { type EmailClinicBrand, composeClinic, escapeHtml, formatExpiryAR, para, plain, safeHref, strong } from "@/lib/email/templates";
import { bookingFeeWhenAR } from "@/lib/booking-fee-message-logic";
import { formatARS } from "@/lib/format";

export type BookingFeeMailKind = "NO_SHOW" | "LATE_CANCEL";

export type BookingFeePatientMail = {
  /** Marca y contacto PÚBLICOS del consultorio (los del mail del turno). */
  clinic: EmailClinicBrand;
  kind: BookingFeeMailKind;
  scheduledFor: Date;
  /** `BookingFee.amountCents`. */
  amountCents: number;
  /** `BookingFee.depositAppliedCents` (lo pagado de antemano que se descontó, C-AUS2). */
  depositAppliedCents: number;
  /** Link de pago de MP (LINK FREE con `feeId`), absoluto. `null` = sin link. */
  payUrl: string | null;
  /** Vencimiento del link (7 días, D-AUS-3). Solo se usa con `payUrl`. */
  payExpiresAt: Date | null;
  /** Estado de cuenta del portal del consultorio, absoluto. `null` = sin el botón. */
  portalUrl: string | null;
  /**
   * CF6b (D-CF6-B14): el cargo es de un turno de plan (`BookingFee.planRuleId != null`). Suma la línea
   * `BOOKING_FEE_PLAN_MAIL_LINE`; nada más cambia. Un booleano y no el plan: el mail no puede llevar el título del plan
   * (C-PSM13), así que la firma no lo recibe. Ausente = `false` = el mail de un turno suelto, byte a byte ([CF6-PSM-MAIL3]).
   */
  plan?: boolean;
};

/**
 * CF6b (D-CF6-B14, literal): la línea del mail del cargo de un turno de plan. El cargo no tiene mail propio ni la seña
 * del plan tampoco (B14 descartó el mail «seña pendiente»): el paciente ve en «Ver mi cuenta» el saldo del plan.
 */
export const BOOKING_FEE_PLAN_MAIL_LINE = "Se suma a lo que debés de tu plan.";

const cents = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

export function bookingFeePatientEmail(p: BookingFeePatientMail): RenderedEmail {
  const tenant = plain(p.clinic.name);
  const amount = cents(p.amountCents);
  const applied = Math.min(cents(p.depositAppliedCents), amount);
  const owed = amount - applied;
  const w = bookingFeeWhenAR(p.scheduledFor);
  const turno = w ? `turno del ${w.day} a las ${w.time}` : null;
  const reason =
    p.kind === "LATE_CANCEL"
      ? `la cancelación fuera de plazo ${turno ? `del ${turno}` : "de tu turno"}`
      : `la ausencia ${turno ? `al ${turno}` : "a tu turno"}`;

  const lead = `${tenant} registró un cargo de ${formatARS(amount)} por ${reason}.`;
  const leadHtml = `${strong(tenant)} registró un cargo de ${strong(formatARS(amount))} por ${escapeHtml(reason)}.`;

  const paragraphs: string[] = [lead];
  const blocks: string[] = [para(leadHtml)];
  const push = (text: string, html?: string) => {
    paragraphs.push(text);
    blocks.push(para(html ?? escapeHtml(text)));
  };

  if (applied > 0 && owed === 0) {
    push(
      `Se cubrió con los ${formatARS(applied)} que ya habías pagado: no tenés que pagar nada más.`,
      `Se cubrió con los ${strong(formatARS(applied))} que ya habías pagado: no tenés que pagar nada más.`,
    );
  } else if (applied > 0) {
    push(
      `Se descontaron los ${formatARS(applied)} que ya habías pagado: quedan ${formatARS(owed)}.`,
      `Se descontaron los ${escapeHtml(formatARS(applied))} que ya habías pagado: quedan ${strong(formatARS(owed))}.`,
    );
  }
  // CF6b (B14): solo con algo que deber. Un cargo de plan nace con `depositAppliedCents = 0` (C-PSM9), pero si llegara
  // cubierto, decir «se suma» sería falso: queda «Tu cargo ya está cubierto». Va antes de cómo pagar (link o consultorio).
  if (p.plan === true && owed > 0) push(BOOKING_FEE_PLAN_MAIL_LINE);

  const pay = owed > 0 && p.payUrl && safeHref(p.payUrl) !== "#" ? p.payUrl : null;
  const portal = p.portalUrl && safeHref(p.portalUrl) !== "#" ? p.portalUrl : null;
  const ctas: Array<{ label: string; url: string; variant?: "primary" | "secondary" }> = [];
  const footer: string[] = [];

  if (owed > 0 && pay) {
    push("El pago lo procesa Mercado Pago: nunca te vamos a pedir los datos de tu tarjeta por mail ni por mensaje.");
    ctas.push({ label: `Pagar ${formatARS(owed)}`, url: pay });
    if (p.payExpiresAt && !Number.isNaN(p.payExpiresAt.getTime())) {
      footer.push(`El link vence el ${formatExpiryAR(p.payExpiresAt)} (hora de Argentina).`);
    }
  } else if (owed > 0) {
    push("Podés pagarlo en el consultorio.");
  }
  if (portal) ctas.push({ label: "Ver mi cuenta", url: portal, variant: ctas.length ? "secondary" : "primary" });

  const doubt = "Si tenés dudas sobre el cargo, escribile al consultorio.";
  footer.push(`Recibiste este mail porque tenías un turno en ${tenant}.`);
  if (pay) footer.push("Si no esperabas este mail, no pagues y avisale al consultorio.");

  const day = w ? ` del ${w.day}` : "";
  return composeClinic({
    clinic: p.clinic,
    subject: `${tenant}: cargo por ausencia del turno${day}`,
    preheader: owed > 0 ? `Cargo de ${formatARS(owed)} por ausencia del turno${day}.` : `Cargo por ausencia del turno${day}, ya cubierto.`,
    eyebrow: "Cargo por ausencia",
    title: owed > 0 ? `Tenés un cargo de ${formatARS(owed)}` : "Tu cargo ya está cubierto",
    paragraphs,
    bodyBlocksHtml: blocks,
    ctas,
    afterCta: [doubt],
    afterCtaHtml: [para(escapeHtml(doubt))],
    footer,
  });
}

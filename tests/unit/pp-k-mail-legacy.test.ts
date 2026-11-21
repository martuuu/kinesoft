/**
 * [PP-KMAIL0] Los mails que ya existían quedan IGUALES byte a byte después de PP-K-MAIL (plan §33 §5.5, K-MAIL).
 *
 * Por qué: K-MAIL suma a `lib/email/templates.ts` el layout con la marca del consultorio (D-PP-21) y los templates del
 * paciente. Todos los mails de hoy (cuenta, cobros, soporte, links de pago, aviso al profesional, portal) pasan por
 * `compose` de ese archivo: un retoque «inocente» del layout (un padding, el pie) cambiaría 30 mails que ya salen en
 * prod y que nadie pidió tocar. El snapshot se tomó ANTES de editar `templates.ts` (11-nov) y fija un sha256 por mail
 * (asunto + html + texto): un cambio a propósito de un mail viejo se ve acá y se actualiza con `-u` a conciencia.
 *
 * Fechas fijas y en UTC explícito; el render usa `timeZone` AR, así que el TZ del host no cambia el hash.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as T from "@/lib/email/templates";
import * as Account from "@/lib/email/templates-account";
import * as Billing from "@/lib/email/templates-billing";
import * as Support from "@/lib/email/templates-support";
import * as Payments from "@/lib/email/templates-payments";
import * as Bookings from "@/lib/email/templates-bookings";
import type { RenderedEmail } from "@/lib/email/types";

const AT = new Date("2026-11-20T13:30:00.000Z");
const URL_A = "https://app.example.com/a?t=abc";
const URL_B = "https://app.example.com/b";

export const LEGACY_MAILS: Record<string, () => RenderedEmail> = {
  staffInvite: () => T.staffInviteEmail({ tenantName: "Kinesio <Palermo>", inviterName: "Ana", roleLabel: "Profesional", url: URL_A, expiresAt: AT }),
  staffInviteNoInviter: () => T.staffInviteEmail({ tenantName: "Kinesio", inviterName: null, roleLabel: "Secretaría", url: URL_A, expiresAt: AT }),
  portalInvite: () => T.portalInviteEmail({ tenantName: "Kinesio", url: URL_A }),
  portalInviteFallback: () => T.portalInviteEmail({ tenantName: "Kinesio", url: URL_A, fallbackUrl: URL_B }),
  portalMagicLink: () => T.portalMagicLinkEmail({ tenantName: "Kinesio", url: URL_A }),
  portalMagicLinkNoTenant: () => T.portalMagicLinkEmail({ tenantName: null, url: URL_A }),
  emailVerification: () => T.emailVerificationEmail({ url: URL_A }),
  passwordReset: () => T.passwordResetEmail({ url: URL_A }),
  adminPasswordReset: () => T.adminPasswordResetEmail({ tenantName: "Kinesio", url: URL_A }),
  accountExists: () => T.accountExistsEmail({ loginUrl: URL_A, resetUrl: URL_B }),
  welcome: () => T.welcomeEmail({ tenantName: "Kinesio", url: URL_A }),
  tenantOwnerActivation: () => T.tenantOwnerActivationEmail({ tenantName: "Kinesio", url: URL_A }),
  tenantOwnerActivationNoPwd: () => T.tenantOwnerActivationEmail({ tenantName: "Kinesio", url: URL_A, needsPassword: false }),
  platformAccessActivation: () => T.platformAccessLinkEmail({ url: URL_A, purpose: "activation" }),
  platformAccessRecovery: () => T.platformAccessLinkEmail({ url: URL_A, purpose: "recovery" }),
  supportAccess: () => T.supportAccessEmail({ tenantName: "Kinesio", superadminEmail: "s@x.com", startedAt: AT, url: URL_A }),
  trialReminder3: () => T.trialReminderEmail({ tenantName: "Kinesio", daysLeft: 3, expired: false, url: URL_A }),
  trialReminder1: () => T.trialReminderEmail({ tenantName: "Kinesio", daysLeft: 1, expired: false, url: URL_A }),
  trialExpired: () => T.trialReminderEmail({ tenantName: "Kinesio", daysLeft: 5, expired: true, url: URL_A }),
  healthDigest: () =>
    T.platformHealthDigestEmail({ dateKey: "2026-11-20", lines: [{ label: "Sin titular", count: 2 }], unavailable: ["MP"], url: URL_A }),
  tenantExportRequest: () => T.tenantExportRequestEmail({ tenantName: "Kinesio", url: URL_A }),
  portalDocument: () => T.portalDocumentEmail({ tenantName: "Kinesio", url: URL_A, replaced: false }),
  portalDocumentReplaced: () => T.portalDocumentEmail({ tenantName: "Kinesio", url: URL_A, replaced: true }),
  portalDocumentRevoked: () => T.portalDocumentRevokedEmail({ tenantName: "Kinesio", url: URL_A }),
  twoFactorCode: () => Account.twoFactorCodeEmail({ code: "123456", purpose: "login", minutes: 10 }),
  twoFactorChanged: () => Account.twoFactorChangedEmail({ change: "totp_enabled", at: AT, securityUrl: URL_A }),
  recoveryCodeUsed: () => Account.recoveryCodeUsedEmail({ remaining: 7, at: AT, securityUrl: URL_A }),
  billingChargeCreated: () =>
    Billing.billingChargeCreatedEmail({
      tenantName: "Kinesio",
      amountCents: 1_500_000,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      dueDate: "2026-11-10",
      url: URL_A,
      transferInfo: "CBU 123",
    }),
  billingPaymentReceived: () => Billing.billingPaymentReceivedEmail({ tenantName: "Kinesio", amountCents: 1_500_050, url: URL_A }),
  billingPaymentRejected: () => Billing.billingPaymentRejectedEmail({ tenantName: "Kinesio", amountCents: 100, reason: "Ilegible", url: URL_A }),
  billingPastDue: () => Billing.billingPastDueEmail({ tenantName: "Kinesio", balanceCents: 900_000, graceDays: 7, url: URL_A }),
  billingPriceChange: () =>
    Billing.billingPriceChangeEmail({
      tenantName: "Kinesio",
      planLabel: "PRO",
      priceCents: 2_000_000,
      previousPriceCents: 1_500_000,
      effectiveFrom: "2026-12-01",
      url: URL_A,
    }),
  billingDebitActivated: () => Billing.billingDebitActivatedEmail({ tenantName: "Kinesio", url: URL_A }),
  billingDebitFailed: () => Billing.billingDebitFailedEmail({ tenantName: "Kinesio", amountCents: 100, dueDate: "2026-12-04", url: URL_A }),
  billingDebitCancelled: () => Billing.billingDebitCancelledEmail({ tenantName: "Kinesio", url: URL_A }),
  billingCancelScheduled: () => Billing.billingCancelScheduledEmail({ tenantName: "Kinesio", accessUntil: "2026-12-31", url: URL_A }),
  billingCancelled: () => Billing.billingCancelledEmail({ tenantName: "Kinesio", url: URL_A }),
  billingPlanChange: () =>
    Billing.billingPlanChangeEmail({ tenantName: "Kinesio", outcome: "upgraded", planToLabel: "PRO", prorationCents: 5000, url: URL_A }),
  supportMessagePlatform: () =>
    Support.supportMessagePlatformEmail({ tenantName: "Kinesio", subject: "Ayuda", isReply: false, url: URL_A, sourceLabel: "App" }),
  supportReplyTenant: () => Support.supportReplyTenantEmail({ tenantName: "Kinesio", subject: "Ayuda", url: URL_A }),
  leadReceived: () =>
    Support.leadReceivedEmail({
      name: "Lu",
      email: "lu@x.com",
      phone: null,
      clinicName: "K",
      planLabel: null,
      message: "Hola\nquiero info",
      url: URL_A,
      includeMessage: true,
    }),
  leadReply: () => Support.leadReplyEmail({ name: "Lu", subject: "Consulta", body: "Gracias\npor escribir" }),
  paymentLink: () =>
    Payments.paymentLinkEmail({ tenantName: "Kinesio", practitionerName: "Ana", amountCents: 600_000, url: URL_A, expiresAt: AT }),
  bookingCreatedPro: () =>
    Bookings.bookingCreatedProEmail({
      tenantName: "Kinesio",
      patientShort: "Juan P.",
      scheduledFor: AT,
      durationMin: 45,
      locationName: "Sede Gorriti",
      url: "https://app.example.com/agenda?date=2026-11-20&view=timeline",
    }),
};

function digest(m: RenderedEmail): string {
  return createHash("sha256").update(`${m.subject}\n--\n${m.html}\n--\n${m.text}`).digest("hex").slice(0, 24);
}

describe("[PP-KMAIL0] los mails existentes no cambian con el layout del consultorio", () => {
  it("cubre todas las plantillas de antes (sin falso verde por una lista vacía)", () => {
    expect(Object.keys(LEGACY_MAILS).length).toBeGreaterThanOrEqual(40);
  });

  // GA C7 SET-1 (§2.6): `supportReplyTenant` y `tenantExportRequest` nombran la pestaña con `PATH_HINTS`, y los rótulos
  // nuevos («Mensajes con soporte», «Respaldo y exportación») les cambiaron el hash. El layout no cambió.
  // GA C7 SET-2X: `tenantExportRequest` otra vez: el texto ya no mezcla «Exportar datos» con «Respaldo y exportación» (un
  // solo rótulo, el de `PATH_HINTS`, también en el botón). El layout no cambió.
  it("asunto, html y texto idénticos al snapshot tomado antes de K-MAIL", () => {
    const hashes = Object.fromEntries(Object.entries(LEGACY_MAILS).map(([k, f]) => [k, digest(f())]));
    expect(hashes).toMatchSnapshot();
  });
});

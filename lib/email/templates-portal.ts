/**
 * PP (§33, plan §5.5 fila OTP) · mails del ingreso al portal del paciente.
 *
 * Re-exporta, no copia: el template del código (`portalCodeEmail`, marca de la PLATAFORMA por PP0-d, el código nunca en
 * el asunto) es de K-MAIL y vive en `lib/email/templates.ts` junto al layout y la paleta; una copia acá se desfasaría del
 * test que fija su HTML. Quien manda el mail no lo llama directo: usa `buildPortalCodeMail` de
 * `lib/booking-patient-notify-internal.ts` (valida que el código sea de 6 a 8 dígitos y arma `kind`/`entity` del EmailLog).
 * El link mágico de siempre (`PORTAL_AUTH_MODE=link`) sigue con `portalMagicLinkEmail`.
 */
export { portalCodeEmail, portalMagicLinkEmail } from "@/lib/email/templates";

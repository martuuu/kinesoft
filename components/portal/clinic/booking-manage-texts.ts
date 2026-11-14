/**
 * [PP-UI-CLI] Copy de K-SELF (`lib/portal-self-service-copy.ts`) para la isla de cancelar / avisar, armado en el SERVER.
 * Por qué aparte: si la isla (`booking-manage.tsx`, cliente) importa el módulo de copy entero, el detalle del turno
 * suma ~2,3 kB gz y pasa el techo del portal (129,8 > 125 kB, `perf:bundle`). Lo importan solo las pages (y la vista
 * server del invitado). BC3 C-AUS4 suma el marco de «¿Cancelar igual?» y del bloque «Escribile al consultorio».
 */
import { SELF_SERVICE_COPY, cancelSheetBody, notifySheetBody } from "@/lib/portal-self-service-copy";
import type { CancelDecision } from "@/lib/portal-self-service-types";
import type { ManageTexts } from "./booking-manage";

/** ZB-4: el acceso a «Pagos» después de «Cancelar igual» con un cargo (el texto es `SELF_SERVICE_COPY.cancelled.forfeit`). */
export const GO_TO_PAYMENTS = "Ir a Pagos";

/** Lo que sigue a «Cancelaste el turno. Le avisamos al consultorio.» (eso lo dice el bloque del cancelado de la page). */
function forfeitRest(full: string): string | null {
  const base = SELF_SERVICE_COPY.cancelled.noMoney;
  const rest = (full.startsWith(base) ? full.slice(base.length) : full).trim();
  return rest || null;
}

/**
 * `paymentsHref`: «Pagos» del portal del paciente (con cuenta). Sin él (invitado) el texto dice que el consultorio le
 * dice cómo pagar, y la hoja de «¿Cancelar igual?» lo adelanta.
 */
export function manageTexts(cancel: CancelDecision, clinicName: string, o: { paymentsHref?: string | null } = {}): ManageTexts {
  const paymentsHref = o.paymentsHref ?? null;
  const forfeit = cancel.mode === "forfeit" ? cancel : null;
  return {
    cancel: SELF_SERVICE_COPY.actions.cancel,
    notify: SELF_SERVICE_COPY.actions.notify,
    cancelTitle: SELF_SERVICE_COPY.cancelSheet.title,
    // ZB-22: el invitado no tiene Pagos: la hoja le adelanta cómo va a pagar el cargo.
    cancelBody: cancelSheetBody(cancel, { guest: paymentsHref == null }),
    cancelConfirm: SELF_SERVICE_COPY.cancelSheet.confirm,
    cancelDismiss: SELF_SERVICE_COPY.cancelSheet.dismiss,
    notifyTitle: SELF_SERVICE_COPY.notifySheet.title,
    notifyBody: notifySheetBody(clinicName),
    notifyConfirm: SELF_SERVICE_COPY.notifySheet.confirm,
    notifyDismiss: SELF_SERVICE_COPY.notifySheet.dismiss,
    cancelledNoMoney: SELF_SERVICE_COPY.cancelled.noMoney,
    // `pending` (el reintegro automático se agotó): «lo que pagaste» vale para seña y para pago entero.
    refundByClinic: SELF_SERVICE_COPY.cancelled.refundByClinicPayment,
    // BC3 C-AUS4: el marco de la hoja de `forfeit` y del bloque de `whatsapp` (las líneas, el botón «Cancelar igual», el
    // mensaje y los links vienen ARMADOS en la decisión).
    forfeitTitle: SELF_SERVICE_COPY.forfeitSheet.title,
    forfeitDismiss: SELF_SERVICE_COPY.forfeitSheet.dismiss,
    lateContactTitle: SELF_SERVICE_COPY.lateContact.title,
    copyMessage: SELF_SERVICE_COPY.lateContact.copyMessage,
    copied: SELF_SERVICE_COPY.lateContact.copied,
    whatsapp: SELF_SERVICE_COPY.contact.whatsapp,
    call: SELF_SERVICE_COPY.contact.call,
    cancelledForfeit: forfeit ? forfeitRest(SELF_SERVICE_COPY.cancelled.forfeit(forfeit, paymentsHref != null)) : null,
    paymentsHref: forfeit && forfeit.feeOwedCents > 0 ? paymentsHref : null,
    goToPayments: GO_TO_PAYMENTS,
  };
}

/**
 * [PP-UI-CLI] Copy de K-SELF (`lib/portal-self-service-copy.ts`) para la isla de cancelar / avisar, armado en el SERVER.
 * Por qué aparte: si la isla (`booking-manage.tsx`, cliente) importa el módulo de copy entero, el detalle del turno
 * suma ~2,3 kB gz y pasa el techo del portal (129,8 > 125 kB, `perf:bundle`). Lo importan solo las pages (y la vista
 * server del invitado). BC3 C-AUS4 suma el marco de «¿Cancelar igual?» y del bloque «Escribile al consultorio».
 */
import { SELF_SERVICE_COPY, cancelSheetBody, notifySheetBody } from "@/lib/portal-self-service-copy";
import type { CancelDecision } from "@/lib/portal-self-service-types";
import type { ManageTexts } from "./booking-manage";

export function manageTexts(cancel: CancelDecision, clinicName: string): ManageTexts {
  return {
    cancel: SELF_SERVICE_COPY.actions.cancel,
    notify: SELF_SERVICE_COPY.actions.notify,
    cancelTitle: SELF_SERVICE_COPY.cancelSheet.title,
    cancelBody: cancelSheetBody(cancel),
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
  };
}

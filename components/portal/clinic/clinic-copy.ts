/**
 * [PP-UI-CLI] Copy de las pantallas del consultorio que no es de K-SELF (`lib/portal-self-service-copy.ts` tiene el de
 * cancelar, avisar y cambiar día y horario). Fuera de las pages porque Next no deja exportar otra cosa de un
 * `page.tsx`, y así lo leen los tests. Voseo; «seña», «reintegro», «Mercado Pago» completo (D-PP-25).
 */

export const HOME_COPY = {
  greeting: (name: string) => (name ? `Hola, ${name}` : "Hola"),
  next: "Tu próximo turno",
  see: "Ver turno",
  directions: "Cómo llegar",
  noUpcoming: "No tenés turnos próximos",
  noUpcomingText: "Sacá uno en un minuto, con los horarios libres de tu profesional.",
  book: "Sacar turno",
  myBookings: "Mis turnos",
  payments: "Pagos",
  after: "Después",
  /** PP-ZF2-6 (ZB-10): tarjeta del plan en Inicio (prototipo «Tu tratamiento · En curso»). */
  treatment: "Tu tratamiento",
  treatmentActive: "En curso",
  // Sin «y ejercicios» del prototipo: con el módulo de ejercicios apagado prometería algo que la pestaña no tiene.
  seeTreatment: "Ver tratamiento",
  linked: (clinic: string) => `Listo: vinculaste tu cuenta con ${clinic}.`,
} as const;

export const BOOKINGS_COPY = {
  title: "Turnos",
  upcoming: "Próximos",
  history: "Historial",
  book: "Sacar turno",
  noUpcoming: "No tenés turnos próximos",
  noUpcomingText: "Sacá uno en un minuto, con los horarios libres de tu profesional.",
  noHistory: "Todavía no tenés turnos anteriores",
  noHistoryText: "Acá vas a ver los turnos de los últimos 12 meses.",
  historyFoot: "Ves los turnos de los últimos 12 meses.",
} as const;

export const DETAIL_COPY = {
  service: "Servicio",
  practitioner: "Profesional",
  place: "Consultorio",
  directions: "Cómo llegar",
  planPart: "Parte de tu plan",
  pay: "Pago",
  paidOnline: "Pagado online",
  /** PP-ZF2-9 (ZB-17): el valor del turno, también sin cobro online. */
  value: "Valor del turno",
  payInClinic: "Lo pagás en el consultorio.",
  planPayHint: "Pagalo desde «Pagar el plan», en Pagos.",
  goPayments: "Ir a Pagos",
  cancelledByYou: "Cancelaste el turno. Le avisamos al consultorio.",
  cancelledByClinic: "El consultorio canceló este turno. Si tenés dudas, escribile.",
  refundTitle: "Reintegro",
  refundDone: "Reintegro hecho",
  refundDoneDetail: "Ya lo devolvimos al medio con el que pagaste.",
  bookAnother: "Sacar otro turno",
  notAvailable: "Este turno ya no se puede cambiar desde acá.",
  backToBooking: "Volver al turno",
} as const;

// PP-ZF2-8 (ZB-15): el copy de la hoja «Pagar» del detalle vivía duplicado acá (sin «el link de pago sigue activo 24 h»).
// La única fuente es `PAY_SHEET_TEXT` (`components/portal/payments/pay-sheet-copy.ts`), la misma de Pagos.

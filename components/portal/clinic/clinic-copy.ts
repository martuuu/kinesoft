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

/** Hoja «Pagar» (C-PP-M1): el monto lo decide el server (`getPortalBookingPayOptions`). */
export const PAY_SHEET_COPY = {
  go: "Ir a Mercado Pago",
  later: "Ahora no",
  busy: "Abriendo Mercado Pago…",
  how: "Pagás en Mercado Pago, con tarjeta, dinero en cuenta o efectivo.",
} as const;

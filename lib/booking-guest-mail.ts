/**
 * HF-TRN (decisión de Martin del 29-nov, reclamo de prod: «saqué un turno sin cuenta, con email, y no me llegó el mail»):
 * a quién le escribe el paciente-mail de un turno (confirmado, reprogramado, cancelado) y con qué nombre lo saluda.
 *
 * El caso: el DNI tipeado en el turnero es de una ficha EXISTENTE sin email (cargada por el consultorio o importada). Por
 * H4 el turnero no escribe la ficha: el email tipeado queda solo en el snapshot del turno (`Booking.guestEmail`, con la
 * nota «datos de contacto distintos a la ficha»). Hasta acá eso dejaba al paciente sin ningún mail. Ahora:
 *   - Ficha con email (o la cuenta del portal) → a ese, como siempre; el tipeado NUNCA (si la ficha tiene otro email, el
 *     que reservó con ese DNI puede no ser el paciente: el mail va a quien el consultorio tiene registrado).
 *   - Ficha sin email (y sin cuenta) → al `guestEmail` del turno, SIN escribirlo en la ficha (H4 intacta). Lo recibe
 *     quien reservó: el saludo usa el nombre TIPEADO (`guestName`), no el de la ficha (si el DNI era ajeno, el nombre de
 *     la ficha no se le revela), y el mail de confirmación va sin el link de reclamo de cuenta (`viaGuest`: quien
 *     reservó con un DNI que no es suyo no puede reclamar la ficha).
 *
 * Puro (sin imports): lo usan `lib/public-booking-internal.ts`, `lib/portal-booking-reschedule-internal.ts` y
 * `lib/portal-booking-cancel-internal.ts`; lo prueba `tests/unit/hf-trn-guest-mail.test.ts`.
 */

export type PatientMailRecipientInput = {
  /** `Patient.email`. */
  patientEmail: string | null | undefined;
  /** La cuenta que manda (portal: el email del UserProfile; turnero «Para mí»: el de la sesión). */
  accountEmail?: string | null;
  /** `Patient.firstName`. */
  patientFirstName: string | null | undefined;
  /** El snapshot del turno (`Booking.guestEmail` / `Booking.guestName`), solo si el turnero lo dejó. */
  guestEmail: string | null | undefined;
  guestName: string | null | undefined;
};

export type PatientMailRecipient = {
  to: string | null;
  firstName: string | null;
  /** true = sale al email TIPEADO en el turnero (ficha sin email): sin link de reclamo de cuenta. */
  viaGuest: boolean;
};

const clean = (v: string | null | undefined) => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

/** El primer nombre del snapshot «Nombre Apellido» que arma el turnero (`guestName`). */
export function guestFirstName(guestName: string | null | undefined): string | null {
  const t = clean(guestName);
  return t ? t.split(/\s+/)[0] : null;
}

/**
 * La cuenta manda sobre la ficha (es el buzón con el que entra); después la ficha; y solo si no hay ninguno de los dos,
 * el email tipeado en el turnero.
 */
export function patientMailRecipient(i: PatientMailRecipientInput): PatientMailRecipient {
  const own = clean(i.accountEmail) ?? clean(i.patientEmail);
  if (own) return { to: own, firstName: clean(i.patientFirstName), viaGuest: false };
  const guest = clean(i.guestEmail);
  if (guest) return { to: guest, firstName: guestFirstName(i.guestName), viaGuest: true };
  return { to: null, firstName: clean(i.patientFirstName), viaGuest: false };
}

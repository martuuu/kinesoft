/**
 * Qué campos de texto de un turno puede leer/escribir el actor (Planes E1, C8).
 *
 * Puro (sin DB ni `server-only`): lo usan la agenda, el ICS, el alta, el
 * batch, `updateBooking` y el core de turnos, y también la UI para decidir qué
 * inputs mostrar. La barrera real sigue siendo el server.
 *
 * **Un campo se escribe si y solo si se puede leer.** Antes de E1 la lectura
 * (`listAgendaBookings`) ya ocultaba title/description/notes sin
 * `clinical.read`, pero la escritura no miraba nada: la Secretaria con
 * `sharedPatientView` podía pisar campos que ni veía, y el drawer con los
 * campos ocultos (null) llegaba a borrar el diagnóstico. Una sola regla para
 * las dos direcciones evita que vuelvan a divergir.
 *
 * Misma regla que la lectura de `listAgendaBookings` (`lib/bookings.ts`,
 * `showClinical`/`showNotes`), escrita en forma positiva (`=== "full"`) para
 * que el nivel `admin` de PD-13 no habilite nada:
 * - turno CON paciente: los tres campos solo con `clinical.read`, acceso full
 *   y (BC2, C-HCR9) el turno «visible» (`bookingPractitionerVisible`);
 * - turno guest (sin paciente): title y description solo con `clinical.read`;
 *   las notas quedan, porque en un guest las escribe el staff (son
 *   administrativas). Con paciente, en cambio, la nota puede ser clínica (la
 *   del turnero trae el texto libre del paciente).
 *
 * BC2 (C-HCR9, K-CAP): con paciente, title/description/notes son HC del
 * PROFESIONAL DEL TURNO. Desde M32 `full` es DATOS (C-HCR1: Titular, a cargo,
 * `sharedPatientView`, un turno conmigo, un grant): abre el paciente, no el
 * texto de un turno ajeno. Por eso se suma `bookingPractitionerVisible`
 * (`bookingPractitionerVisibleFor`): el actor es el profesional del turno, o
 * tiene un AUTHOR/CUSTODY vivo de él sobre ese paciente (C-HCR2). Leer y pisar
 * siguen siendo la misma regla: quien no ve el texto de un turno ajeno tampoco
 * lo borra al guardar el drawer.
 */
import type { PatientAccessLevel } from "@/lib/capabilities";

export type BookingFieldMode = "rw" | "hidden";

export type BookingFieldAccess = {
  title: BookingFieldMode;
  description: BookingFieldMode;
  notes: BookingFieldMode;
};

export function bookingFieldAccess(input: {
  /** `caps.has("clinical.read")` del actor. */
  clinical: boolean;
  /** Acceso del actor al paciente del turno. Se ignora si `hasPatient` es false. */
  access: PatientAccessLevel;
  /** El turno tiene `patientId` (false = guest). */
  hasPatient: boolean;
  /**
   * BC2 (C-HCR9): `bookingPractitionerVisibleFor(...)` del turno. Se ignora si `hasPatient` es false.
   *
   * OPCIONAL SOLO durante la transición W1 → W3 de BC2: `undefined` = el llamador todavía no lo calcula y rige la
   * regla vieja (`full` alcanza, que deja ver el texto de un turno ajeno). El ratchet `[HCR-CAP6]`
   * (`tests/unit/booking-field-access.test.ts`) cuenta los llamadores sin cablear; en 0 pasa a obligatorio. Nada de
   * esto se pushea antes de Z (brief BC2).
   */
  bookingPractitionerVisible?: boolean;
}): BookingFieldAccess {
  const { clinical, access, hasPatient, bookingPractitionerVisible } = input;
  if (hasPatient) {
    // Forma positiva: `false` cierra; `true` o (transición) `undefined` dejan que decidan rol + acceso.
    const ownText = bookingPractitionerVisible !== false;
    const m: BookingFieldMode = clinical && access === "full" && ownText ? "rw" : "hidden";
    return { title: m, description: m, notes: m };
  }
  const m: BookingFieldMode = clinical ? "rw" : "hidden";
  return { title: m, description: m, notes: "rw" };
}

/**
 * BC2 (C-HCR9 + C-HCR2): ¿el texto de este turno es del actor o se lo compartieron? Verdadero si el actor ES el
 * profesional del turno, o si ese profesional está en `sharedAuthorIds`: los autores con un grant AUTHOR o CUSTODY
 * VIVO hacia el actor sobre el paciente del turno (lo resuelve el scope de `lib/clinical-visibility-*`, K-SCOPE; un
 * grant NOTE/FILE/PLAN no cuenta: comparte un registro, no los turnos).
 *
 * Ni el rol ni `sharedPatientView` suman (C-HCR2). Un actor sin profesional (Secretaria, Facturación, Titular sin
 * agenda, soporte) nunca: se exige un id no vacío en los dos lados, así `null === null` o `""` contra un set con `""`
 * no cuentan como «el mismo» (mismo cuidado que `canManageBlocksFor`, IAM-4a).
 */
export function bookingPractitionerVisibleFor(input: {
  actorPractitionerId: string | null;
  bookingPractitionerId: string | null;
  sharedAuthorIds: ReadonlySet<string> | readonly string[];
}): boolean {
  const { actorPractitionerId: me, bookingPractitionerId: owner, sharedAuthorIds } = input;
  if (typeof me !== "string" || me.length === 0) return false;
  if (typeof owner !== "string" || owner.length === 0) return false;
  if (owner === me) return true;
  return isList(sharedAuthorIds) ? sharedAuthorIds.includes(owner) : sharedAuthorIds.has(owner);
}

function isList(v: ReadonlySet<string> | readonly string[]): v is readonly string[] {
  return Array.isArray(v);
}

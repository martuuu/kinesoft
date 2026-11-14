/**
 * [PP-K-SELF] Copy de la autogestión del turno en el portal (cancelar, «Avisar que no puedo ir», «Cambiar día y
 * horario»). Puro: lo usan las páginas de W4 (UI-CLI, UI-RSC) y las actions de W2 (CXL, RSC) para sus errores.
 *
 * Fuentes: textos del prototipo aprobado (`design_source/pp0/consultorio.html`: detalle del turno, hojas `sh-cancelar`,
 * `sh-cancelar-b`, `sh-avisar`, flujo «Cambiar día y horario»), D-PP-5 (cuántos cambios quedan) y el vocabulario de
 * D-PP-25: «seña», «reintegro» (NUNCA «reembolso»), «Mercado Pago» completo, «Cambiar día y horario», «Avisar que no
 * puedo ir». Voseo. Lo barre `tests/unit/pp-k-self.test.ts` [PP-KSELF27].
 *
 * Lo que NO está acá (E4): el WhatsApp y el teléfono del consultorio son DATOS (`ClinicContactAccess` del DTO); la UI
 * arma el link y el ícono. Acá solo van los rótulos de esos botones.
 *
 * Fechas: `momentLabel` arma «hoy / mañana / el jueves 12 a las 10:30» con `lib/datetime-ar.ts` (día y hora AR), nunca
 * con `getDay`/`getHours` del host: un plazo a las 22:30 AR es 01:30 UTC del día siguiente y en Vercel decía «mañana»
 * por «hoy».
 */
import { formatARS } from "@/lib/format";
import { windowDuration } from "@/lib/window-duration";
import { toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import type {
  CancelBlockReason,
  CancelDecision,
  RefundSubject,
  RescheduleVerdict,
  SelfServiceState,
} from "@/lib/portal-self-service-types";

/**
 * `errors.notAllowed` suelto (integrador de W4): «Cambiar día y horario» del portal (`reschedule-flow.tsx`) lo muestra
 * del lado del cliente y es lo ÚNICO de `errors` que necesita. Importando el string y no `SELF_SERVICE_COPY.errors`,
 * webpack no mete los otros seis textos de error en esa ruta (`/portal/c/[slug]/turnos/[id]/reprogramar` está en el
 * techo de 125 kB del portal). Mismo texto: `errors.notAllowed` lo referencia.
 */
export const RESCHEDULE_NOT_ALLOWED_COPY = "Este turno ya no se puede cambiar desde acá. Escribile al consultorio.";

/** Copy fijo. Los textos con datos son funciones (abajo). */
export const SELF_SERVICE_COPY = {
  actions: {
    reschedule: "Cambiar día y horario",
    cancel: "Cancelar turno",
    notify: "Avisar que no puedo ir",
    calendar: "Agregar al calendario",
    bookAnother: "Sacar otro turno",
    myBookings: "Ver mis turnos",
  },
  /** Rótulos de los accesos directos (E4); el número y el link vienen como datos. */
  contact: {
    whatsapp: "WhatsApp",
    call: "Llamar",
    whatsappLong: "WhatsApp del consultorio",
  },
  cancelSheet: {
    title: "¿Cancelar tu turno?",
    confirm: "Sí, cancelar turno",
    dismiss: "No, mantener el turno",
    /** `cancel` (sin plata): hoja `sh-cancelar-b` del prototipo. */
    noMoney: "El horario queda libre para otra persona. No pagaste seña, así que no hay nada para devolver.",
  },
  cancelled: {
    /** Resultado de `cancel`. */
    noMoney: "Cancelaste el turno. Le avisamos al consultorio.",
    /** El reintegro automático se agotó (cron `retryPendingPatientRefunds`, C-PP-M2): lo hace el consultorio. */
    refundByClinicDeposit: "El consultorio te va a devolver la seña.",
    refundByClinicPayment: "El consultorio te va a devolver lo que pagaste.",
    /**
     * ZB-4 (AUS-UP-H4): resultado de «Cancelar igual» (`forfeit`), con lo que quedó y dónde pagarlo. `withAccount` =
     * portal (Pagos); el invitado (link de gestión) no tiene Pagos ni mail seguro: el consultorio le dice cómo.
     */
    forfeit: (p: { forfeitCents: number; feeOwedCents: number }, withAccount: boolean): string =>
      [
        "Cancelaste el turno. Le avisamos al consultorio.",
        ...(p.feeOwedCents > 0
          ? [
              withAccount
                ? `Te quedó un cargo de ${formatARS(p.feeOwedCents)}: lo podés pagar en Pagos.`
                : `Te quedó un cargo de ${formatARS(p.feeOwedCents)}: el consultorio te dice cómo pagarlo.`,
            ]
          : []),
        ...(p.forfeitCents > 0 && p.feeOwedCents === 0 ? [`La seña de ${formatARS(p.forfeitCents)} no se devuelve.`] : []),
      ].join(" "),
  },
  notifySheet: {
    title: "¿Avisar que no podés ir?",
    confirm: "Avisar al consultorio",
    dismiss: "Volver",
  },
  /**
   * BC3 C-AUS4 · hoja «¿Cancelar igual?» (`forfeit`). Las líneas de la pérdida y el botón («Cancelar igual») vienen
   * armados en el DTO (`lines` / `confirmLabel`, copy único de `BOOKING_FEE_COPY`); acá solo el marco.
   */
  forfeitSheet: {
    title: "¿Cancelar igual?",
    lead: "Ya pasó el plazo para cancelar sin costo.",
    freed: "El horario queda libre para otra persona.",
    dismiss: "No, mantener el turno",
    /** ZB-22: el invitado (link de gestión) con un cargo a pagar: no tiene Pagos. */
    guestPay: "El consultorio te va a decir cómo pagarlo.",
  },
  /** BC3 C-AUS4 · modo `whatsapp`: sin botón de cancelar; el mensaje armado con «Copiar» y los accesos al consultorio. */
  lateContact: {
    title: "Escribile al consultorio",
    copyMessage: "Copiar mensaje",
    copied: "Mensaje copiado",
  },
  /**
   * A1 (revisor de W1): el turno se reprogramó estando fuera del plazo de cancelar (`notify` con `rescheduled-late`).
   * Dice el porqué: el horario nuevo está «en plazo» y sin la explicación el paciente no entiende por qué no puede
   * cancelar.
   */
  rescheduledLate:
    "Como cambiaste este turno cuando ya había pasado el plazo para cancelar, no se puede cancelar desde acá. Si no podés venir, avisale al consultorio.",
  reschedule: {
    title: "Cambiar día y horario",
    close: "Cerrar",
    current: "Tu turno ahora",
    pickDay: "Elegí otro día",
    pickSlot: "Elegí un horario",
    newSlot: "Nuevo horario",
    continue: "Continuar",
    dayFull: "Sin lugar",
    dayHoliday: "Feriado",
    noSlots: "No hay horarios libres en estos días. Probá con otra semana o escribile al consultorio.",
    morning: "Mañana",
    afternoon: "Tarde",
    back: "Horarios",
    confirmTitle: "Confirmá el cambio",
    before: "Antes",
    after: "Ahora",
    confirm: "Confirmar cambio",
    pickOther: "Elegir otro horario",
    doneTitle: "Listo, cambiamos tu turno",
    /** R9: el .ics nuevo trae el mismo UID y SEQUENCE + 1 (Apple lo actualiza), pero el link de Google crea otro evento. */
    calendarNote: "Si lo habías agregado al calendario, borrá el evento anterior y agregá este.",
  },
  /** Errores de las actions (CXL, RSC): el server elige la clave, la UI muestra el texto. */
  errors: {
    stale: "El turno cambió mientras lo mirabas. Revisalo y probá de nuevo.",
    slotTaken: "Ese horario se acaba de ocupar. Elegí otro.",
    windowClosed: "Ya pasó el plazo para hacerlo desde acá. Escribile al consultorio.",
    limitReached: "Ya hiciste los cambios que se pueden hacer desde acá. Escribile al consultorio.",
    /** CXL: la tx vuelve a decidir `notify` por A1 (la hoja de cancelar que vio el paciente quedó vieja). */
    rescheduledLate: "Como cambiaste este turno fuera del plazo para cancelar, ya no se puede cancelar desde acá. Avisale al consultorio.",
    notAllowed: RESCHEDULE_NOT_ALLOWED_COPY,
    generic: "No pudimos hacerlo. Probá de nuevo en un rato; si es urgente, escribile al consultorio.",
  },
} as const;

export type SelfServiceErrorKey = keyof typeof SELF_SERVICE_COPY.errors;

/** Una nota del detalle del turno (`note-neutral` / `note-warn` / `note-ok` del prototipo). */
export type SelfServiceNote = { tone: "neutral" | "warn" | "ok"; text: string };

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const DAY_MS = 86_400_000;

// Aparte para que los importadores cliente no arrastren este módulo entero (AUS-PERF-2). Re-export: server y `pp-k-self`.
export { windowDuration };

/** «hasta 24 h antes» / «hasta el horario del turno» (plazo 0). */
function windowPhrase(minutes: number): string {
  return minutes === 0 ? "hasta el horario del turno" : `hasta ${windowDuration(minutes)} antes`;
}

/**
 * Un instante en palabras, en hora AR, respecto de `now`: «hoy a las 10:30», «mañana a las 22:30», «ayer a las 9:41»,
 * «el jueves 12 a las 8:05». Día por `toARDateKey` (Argentina no tiene horario de verano desde 2009: ±24 h exactas es
 * el día de al lado) y hora por `toARMinutes`, sin el TZ del host.
 */
export function momentLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  const mins = toARMinutes(at);
  const time = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`;
  const key = toARDateKey(at);
  if (key === toARDateKey(now)) return `hoy a las ${time}`;
  if (key === toARDateKey(new Date(now.getTime() + DAY_MS))) return `mañana a las ${time}`;
  if (key === toARDateKey(new Date(now.getTime() - DAY_MS))) return `ayer a las ${time}`;
  const day = Number(key.slice(8, 10));
  return `el ${WEEKDAYS[toARDow(at)]} ${day} a las ${time}`;
}

function subjectNoun(subject: RefundSubject): string {
  return subject === "deposit" ? "la seña" : "el pago";
}

/**
 * Cuerpo de la hoja «¿Cancelar tu turno?». `refund`: el monto EXACTO del server (R5). `cancel`: sin plata. Las otras
 * variantes no abren esta hoja (null).
 */
export function cancelSheetBody(d: CancelDecision, o: { guest?: boolean } = {}): string | null {
  if (d.mode === "refund") {
    return (
      `Te devolvemos ${subjectNoun(d.refundSubject)} de ${formatARS(d.refundCents)} por Mercado Pago, al mismo medio ` +
      "con el que pagaste. Según tu banco, puede tardar unos días hábiles en verse."
    );
  }
  if (d.mode === "cancel") return SELF_SERVICE_COPY.cancelSheet.noMoney;
  // BC3 C-AUS4: «Perdés la seña de $X. Se te cobra un cargo de $Y.» tal cual lo armó el server (R5).
  if (d.mode === "forfeit") {
    // ZB-11: con seña Y cargo, el total (la mayor, C-AUS2); ZB-22: el invitado, cómo paga el cargo.
    const guestPay = o.guest && d.feeOwedCents > 0 ? [SELF_SERVICE_COPY.forfeitSheet.guestPay] : [];
    const total = forfeitTotal(d);
    return [SELF_SERVICE_COPY.forfeitSheet.lead, ...d.lines, ...(total ? [total] : []), ...guestPay, SELF_SERVICE_COPY.forfeitSheet.freed].join(" ");
  }
  return null;
}

/** ZB-11: «En total, $X.» cuando se pierde la seña Y queda un cargo (la suma es la multa: la mayor, C-AUS2); si no, null. */
function forfeitTotal(d: { forfeitCents: number; feeOwedCents: number }): string | null {
  return d.forfeitCents > 0 && d.feeOwedCents > 0 ? `En total, ${formatARS(d.forfeitCents + d.feeOwedCents)}.` : null;
}

/** «Perdés…» → «perdés…» (después de una coma; las líneas literales de C-AUS4 empiezan en mayúscula). */
function lowerFirst(s: string): string {
  return s.charAt(0).toLocaleLowerCase("es-AR") + s.slice(1);
}

/**
 * BC3 C-AUS4 · nota del detalle para las dos variantes tardías. Dice por qué (fuera de plazo, o A1: lo reprogramó
 * cuando ya no se podía cancelar) y qué hacer: `whatsapp` → escribile al consultorio; `forfeit` → lo que perdés si
 * cancelás igual (las líneas del server). Si ya avisó para este horario, lo reconoce (como `notify`).
 */
export function lateCancelNote(
  d: Extract<CancelDecision, { mode: "whatsapp" | "forfeit" }>,
  o: { clinicName: string; now: Date; cancelMinMinutes: number | null },
): string {
  const why = d.rescheduledLate
    ? "Como cambiaste este turno cuando ya había pasado el plazo para cancelar, ya no se cancela sin costo."
    : `Ya pasó el plazo para cancelar este turno online: ${o.clinicName} lo permite ${windowPhrase(o.cancelMinMinutes ?? 0)}.`;
  const notified = d.alreadyNotified && d.notifiedAtIso ? ` Le avisaste ${momentLabel(d.notifiedAtIso, o.now)}.` : "";
  if (d.mode === "whatsapp") return `${why}${notified} Si no podés venir, escribile al consultorio.`;
  // ZB-11: sin mayúscula después de los dos puntos (coma + minúscula) y con el total.
  const total = forfeitTotal(d);
  return `${why}${notified} Si cancelás igual, ${lowerFirst(d.lines.join(" "))}${total ? ` ${total}` : ""}`.trim();
}

/** Título de la tarjeta del reintegro en el detalle de un turno cancelado. */
export function refundTitle(subject: RefundSubject): string {
  return subject === "deposit" ? "Reintegro de la seña" : "Reintegro del pago";
}

/** Línea de tiempo del reintegro (prototipo «Cancelado · reintegro en proceso»). La hora la pone la UI. */
export function refundTimeline(): Array<{ title: string; detail: string | null }> {
  return [
    { title: "Cancelaste el turno", detail: null },
    { title: "Reintegro en proceso", detail: "Mercado Pago lo está procesando" },
    { title: "Lo ves en tu medio de pago", detail: "Según tu banco, puede tardar unos días hábiles" },
  ];
}

/** Hoja «¿Avisar que no podés ir?» (C-PP-M4): no cancela ni reintegra. */
export function notifySheetBody(clinicName: string): string {
  return `Le avisamos a ${clinicName}. El turno no se cancela solo: te van a escribir para reorganizarlo.`;
}

/** Ya avisó para este horario. «la sesión» en un turno de plan (los planes son de Kinesiología); si no, «el turno». */
export function notifiedNote(o: {
  clinicName: string;
  notifiedAtIso: string;
  now: Date;
  isPlanBooking: boolean;
}): string {
  const what = o.isPlanBooking ? "la sesión" : "el turno";
  return `Le avisaste a ${o.clinicName} ${momentLabel(o.notifiedAtIso, o.now)}. Te van a escribir para reorganizar ${what}.`;
}

/**
 * Por qué no se cancela desde acá (bloqueos fail-closed de C-PP-M2). Sin jerga de pagos: el paciente no sabe qué es un
 * cobro AUTHORIZED ni un `Payment` legado; solo necesita saber que lo resuelve el consultorio.
 */
const BLOCKER_LEAD: Readonly<Record<CancelBlockReason, string>> = {
  "charge-authorized": "Tenés un pago de este turno que Mercado Pago todavía está procesando.",
  "refund-blocked": "El pago de este turno tiene un trámite abierto en Mercado Pago.",
  "partial-refund": "Ya te devolvimos una parte de este pago.",
  "manual-copago": "Este turno ya tiene un pago registrado en el consultorio.",
  "insurer-paid": "Tu obra social o prepaga ya pagó este turno.",
  "legacy-payment": "Este turno tiene un pago anterior que tiene que revisar el consultorio.",
  "account-inactive": "Ahora no podemos devolverte lo que pagaste desde acá.",
  "mp-off": "Ahora no podemos devolverte lo que pagaste desde acá.",
};

/** Nota de `cancel.mode === "contact"`; termina siempre en «escribile al consultorio.» (con WhatsApp y teléfono, E4). */
export function cancelContactNote(d: Extract<CancelDecision, { mode: "contact" }>): string {
  if (d.reason === "window-off") return "Para cambiar o cancelar este turno, escribile al consultorio.";
  if (d.reason === "not-confirmed") {
    return "Este turno todavía no está confirmado. Si querés cancelarlo o cambiarlo, escribile al consultorio.";
  }
  const first = d.blockers[0];
  const lead = first ? BLOCKER_LEAD[first] : "";
  return `${lead}${lead ? " " : ""}Para cancelarlo, escribile al consultorio.`;
}

/** D-PP-5: cuántos cambios quedan (en la pantalla de elegir horario). */
export function rescheduleRemainingHint(remaining: number): string {
  const count = remaining === 1 ? "Te queda 1 cambio" : `Te quedan ${remaining} cambios`;
  return `Mismo servicio y profesional. ${count} para este turno.`;
}

/** Nota de `reschedule.kind === "contact"`. */
export function rescheduleContactNote(
  v: Extract<RescheduleVerdict, { kind: "contact" }>,
  o: { clinicName: string; rescheduleMinMinutes: number | null },
): string {
  switch (v.reason) {
    case "limit-reached":
      return "Ya cambiaste este turno 2 veces, que es lo máximo desde acá. Si necesitás otro cambio, escribile al consultorio.";
    case "out-of-window":
      return (
        `Ya pasó el plazo para cambiar este turno online: ${o.clinicName} lo permite ` +
        `${windowPhrase(o.rescheduleMinMinutes ?? 0)}. Si no podés venir, avisales.`
      );
    case "window-off":
      return "Para cambiar o cancelar este turno, escribile al consultorio.";
    case "not-confirmed":
      return "Este turno todavía no está confirmado. Si querés cancelarlo o cambiarlo, escribile al consultorio.";
  }
}

/**
 * Confirmar el cambio: la plata pagada sigue con el turno (decisión 2, C-PP-M3: no se mueven cobros). `cents` =
 * `Booking.onlineDepositCents`. Sin plata, no hay nota.
 */
export function paidTravelsNote(cents: number, subject: RefundSubject = "deposit"): string | null {
  if (cents <= 0) return null;
  return subject === "deposit"
    ? `La seña de ${formatARS(cents)} sigue con tu turno. No tenés que pagar de nuevo.`
    : `Lo que pagaste (${formatARS(cents)}) sigue con tu turno. No tenés que pagar de nuevo.`;
}

/**
 * Pantalla «Listo, cambiamos tu turno». `whenLabel` lo arma la página («Lunes 16 de noviembre, 18:00»). El invitado
 * recibe además el link nuevo (R3/C-PP4: el viejo muere con el horario viejo).
 */
export function rescheduleDoneLead(o: { whenLabel: string; practitionerName: string; guest?: boolean }): string {
  const mail = o.guest
    ? "Te mandamos un mail con los datos nuevos y el link nuevo para gestionarlo."
    : "Te mandamos un mail con los datos nuevos.";
  return `${o.whenLabel} con ${o.practitionerName}. ${mail}`;
}

/**
 * Nota principal del detalle del turno según el estado (una por escenario del prototipo). Vacía si no hay nada que
 * ofrecer (cancelado, realizado, ya empezó). `cancelMinMinutes`/`rescheduleMinMinutes` = los EFECTIVOS del profesional
 * del turno (BC3 C-AUS1: el detalle los manda en `clinic.windows`).
 */
export function selfServiceNotes(
  s: SelfServiceState,
  o: {
    clinicName: string;
    now: Date;
    cancelMinMinutes: number | null;
    rescheduleMinMinutes: number | null;
    isPlanBooking: boolean;
  },
): SelfServiceNote[] {
  const c = s.cancel;
  const r = s.reschedule;
  if (c.mode === null) return [];
  const canChange = r.kind === "allowed";
  const changePhrase = `Podés cambiarlo ${windowPhrase(o.rescheduleMinMinutes ?? 0)}`;

  if (c.mode === "whatsapp" || c.mode === "forfeit") {
    const lead = canChange ? `${changePhrase}. ` : "";
    const lateNotes: SelfServiceNote[] = [{ tone: "warn", text: `${lead}${lateCancelNote(c, o)}` }];
    if (r.kind === "contact" && (r.reason === "limit-reached" || r.reason === "out-of-window")) {
      lateNotes.push({ tone: "neutral", text: rescheduleContactNote(r, o) });
    }
    return lateNotes;
  }

  if (c.mode === "contact") {
    if (c.reason === "blocked" && canChange) {
      return [{ tone: "neutral", text: `${cancelContactNote(c)} ${changePhrase}.` }];
    }
    return [{ tone: "neutral", text: cancelContactNote(c) }];
  }

  if (c.mode === "notify") {
    if (c.alreadyNotified && c.notifiedAtIso) {
      return [
        {
          tone: "ok",
          text: notifiedNote({
            clinicName: o.clinicName,
            notifiedAtIso: c.notifiedAtIso,
            now: o.now,
            isPlanBooking: o.isPlanBooking,
          }),
        },
      ];
    }
    if (c.reason === "rescheduled-late") {
      // A1: el horario nuevo está en plazo de cancelar, pero el turno se movió cuando ya no se podía cancelar.
      const text = canChange ? `${changePhrase}. ${SELF_SERVICE_COPY.rescheduledLate}` : SELF_SERVICE_COPY.rescheduledLate;
      const lateNotes: SelfServiceNote[] = [{ tone: "warn", text }];
      if (r.kind === "contact" && r.reason === "limit-reached") {
        lateNotes.push({ tone: "neutral", text: rescheduleContactNote(r, o) });
      }
      return lateNotes;
    }
    if (c.reason === "plan-booking") {
      // Prototipo «fuera de plazo» (una sesión de plan): el aviso del plazo vencido reemplaza a la nota del plan.
      if (r.kind === "contact" && r.reason === "out-of-window") {
        return [{ tone: "warn", text: rescheduleContactNote(r, o) }];
      }
      const middle = canChange ? `${changePhrase}; si` : "Si";
      const planNotes: SelfServiceNote[] = [
        {
          tone: "neutral",
          text: `Los turnos de tu plan no se cancelan desde acá. ${middle} no podés venir, avisá y el consultorio te ayuda a reorganizar la sesión.`,
        },
      ];
      if (r.kind === "contact" && r.reason === "limit-reached") {
        planNotes.push({ tone: "neutral", text: rescheduleContactNote(r, o) });
      }
      return planNotes;
    }
    // Suelto fuera del plazo de cancelar.
    if (canChange) {
      return [
        {
          tone: "warn",
          text:
            `Ya pasó el plazo para cancelar este turno online: ${o.clinicName} lo permite ` +
            `${windowPhrase(o.cancelMinMinutes ?? 0)}. Todavía ${changePhrase.charAt(0).toLowerCase()}${changePhrase.slice(1)}; si no podés venir, avisales.`,
        },
      ];
    }
    if (r.kind === "contact" && r.reason === "out-of-window") {
      return [{ tone: "warn", text: rescheduleContactNote(r, o) }];
    }
    return [
      {
        tone: "warn",
        text:
          `Ya pasó el plazo para cancelar este turno online: ${o.clinicName} lo permite ` +
          `${windowPhrase(o.cancelMinMinutes ?? 0)}. Si no podés venir, avisales.`,
      },
    ];
  }

  // refund / cancel: en plazo de cancelar.
  const cancelPart = `cancelarlo ${windowPhrase(o.cancelMinMinutes ?? 0)}: hasta ${momentLabel(c.deadlineIso, o.now)}.`;
  const lead = canChange ? `${changePhrase} y ${cancelPart}` : `Podés ${cancelPart}`;
  const refund = c.mode === "refund" ? ` Si cancelás a tiempo, te devolvemos ${subjectNoun(c.refundSubject)}.` : "";
  const notes: SelfServiceNote[] = [{ tone: "neutral", text: `${lead}${refund}` }];
  if (r.kind === "contact" && r.reason === "limit-reached") {
    notes.push({ tone: "neutral", text: rescheduleContactNote(r, o) });
  }
  return notes;
}

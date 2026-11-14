/**
 * Avisos "forzables" de las mutaciones de turnos y qué flag manda el cliente
 * para pasarlos (B5.7). Lógica pura: la usan el BookingDrawer (reprogramar,
 * editar, cambiar estado), la vista Turnos del paciente y el widget de
 * pacientes recientes del dashboard.
 *
 * Por qué existe: B3.1 sumó dos avisos blandos a `updateBooking` /
 * `setBookingStatus` (`blocked` = cae sobre un bloqueo de agenda,
 * `outOfHours` = fuera del horario del profesional). Los callers solo conocían
 * `conflict` / `patientOverlap`, así que mostraban el `error` y el staff quedaba
 * trabado sin poder forzar. Con un solo lugar que decide "qué aviso toca y con
 * qué flag se re-llama", los cuatro callers no pueden volver a divergir.
 *
 * Contrato del server (lib/bookings.ts, post-B3.1): cada respuesta trae como
 * mucho UN aviso, en el orden en que se chequean (bloqueo → horario → cupo →
 * otro servicio (CF) → tope por intervalo (T3) → paciente → sala, SR). Forzar uno puede destapar el siguiente, por eso los flags se
 * ACUMULAN entre reintentos y un aviso cuyo flag ya se mandó se ignora (si
 * vuelve igual, es un error real: se muestra `error` en vez de loopear).
 *
 * Sin dependencias de server: se importa desde componentes cliente.
 */
import type { FeeDecision } from "@/lib/booking-fees-types";

/** Overrides que el usuario confirma. Mismos nombres que los inputs de
 *  `createBooking` / `updateBooking` / `setBookingStatus`. */
export type ForceFlags = {
  allowOverbooking?: boolean;
  allowPatientOverlap?: boolean;
  allowOutOfHours?: boolean;
  allowBlocked?: boolean;
  /**
   * SR (SR-D2): asignar igual una sala ocupada (capacidad de profesionales
   * llena) o bloqueada (`TimeBlock.roomId`, §17.5). NO es sobreturno: el turno
   * no queda con `isOverbooked` ni con el prefijo "[SOBRETURNO]". Flag propio
   * para que forzar la sala nunca fuerce el cupo del profesional, ni al revés.
   */
  allowRoomConflict?: boolean;
  /**
   * T3 (C-AS3, decisión 6): cargar igual un turno que pasa el tope «N turnos
   * cada X min» del profesional. ES sobreturno: el turno queda `isOverbooked`
   * con el chip «Sobreturno». Flag propio (no `allowOverbooking`): forzar el
   * cupo del servicio no fuerza el tope, ni al revés.
   */
  allowIntervalCap?: boolean;
  /**
   * CF (§28, CF-D4): cargar igual un turno cuando el profesional ya atiende
   * OTRO servicio en ese horario y no tiene `allowParallelServices`. ES
   * sobreturno (`isOverbooked`). Flag propio: el feedback del cliente fue que
   * con el cupo por servicio una osteo y una kine del mismo profesional se
   * pisaban sin aviso; si este aviso se forzara con `allowOverbooking`, aceptar
   * «ya tiene un turno» (mismo servicio) taparía en silencio el de otro
   * servicio, que es justo lo que se quería ver.
   */
  allowOtherService?: boolean;
  /**
   * BC3 (C-AUS3): la respuesta a la pregunta del cargo por ausencia (`feePrompt` de `updateBooking` /
   * `setBookingStatus` / `markReceptionAction`). NO es un aviso forzable de `nextForcePrompt`: el diálogo del cargo lo
   * abre el cliente DESPUÉS de que `run` vuelve (molde `retryWithForce`). `quoteCents` = la multa que vio: si cambió,
   * el server vuelve a preguntar. Cerrar el diálogo = «No cobrar» (D-AUS-9).
   */
  fee?: FeeDecision;
};

/**
 * `roomBusy` va ÚLTIMO (SR1.0): el server chequea la sala después del cupo y
 * del paciente (el conteo de sala corre después del lock de cupo + sala, C2
 * (1b)), así que con todos los avisos presentes la sala se pregunta al final.
 * `intervalCap` (T3) va justo después del cupo: los dos son «sobreturno» y se
 * cuentan en la misma query (`countAgendaOccupancy`). `otherService` (CF) va
 * entre el cupo y el tope: el server lo chequea en ese orden en la misma
 * sentencia (brief CF A.5 «cupo → otro servicio → tope → sala»).
 */
export type ForcePromptKind =
  | "blocked"
  | "outOfHours"
  | "conflict"
  | "otherService"
  | "intervalCap"
  | "patientOverlap"
  | "roomBusy";

/** Lo que el cliente lee del resultado (subconjunto estructural de
 *  `UpdateBookingResult`; `null` se trata como ausente). */
export type ForceableResult = {
  conflict?: { practitionerName: string; nextFreeISO: string | null } | null;
  patientOverlap?: { existingISO: string } | null;
  blocked?: { practitionerName: string; reason: string | null; nextFreeISO: string | null } | null;
  outOfHours?: { practitionerName: string; nextFreeISO: string | null } | null;
  /**
   * SR: la sala del turno está llena (`used >= capacity` de profesionales
   * distintos) o bloqueada. `blocked` presente = la tapa un bloqueo de sala
   * (con su motivo). `nextFreeISO` siempre null: el motor no busca "próxima
   * sala libre"; la salida es elegir otra sala o asignar igual.
   */
  roomBusy?: { roomName: string; nextFreeISO: null; blocked?: { reason: string | null } | null } | null;
  /**
   * T3 (C-AS3): el intervalo AR del turno ya tiene `used` turnos del
   * profesional (cualquier servicio) y el tope es `cap`. `fromTime`/`toTime` =
   * "HH:MM" de pared AR del intervalo (los arma el server con
   * `arIntervalLabels`; el cliente no recalcula husos).
   */
  intervalCap?: IntervalCapPromptData | null;
  /**
   * CF (CF-D4): el profesional ya atiende otro servicio en ese horario.
   * `serviceName` null = el server no pudo leer el nombre (copy genérico «otro
   * servicio»). Forma estructural de `BookingOtherServicePrompt`
   * (`lib/bookings-types.ts`), que se declara acá para no importar el archivo
   * de tipos del server desde un módulo cliente.
   */
  otherService?: OtherServicePromptData | null;
};

/** Lo que el server manda del aviso «otro servicio» (CF). */
export type OtherServicePromptData = {
  practitionerName: string;
  serviceName: string | null;
  existingISO: string;
  nextFreeISO: string | null;
};

/** Lo que el server manda del tope por intervalo (aviso forzable `intervalCap`). */
export type IntervalCapPromptData = {
  practitionerName: string;
  used: number;
  cap: number;
  fromTime: string;
  toTime: string;
  nextFreeISO: string | null;
};

/** Aviso a mostrar + el flag con el que se re-llama si el usuario acepta. */
export type ForcePrompt = {
  kind: ForcePromptKind;
  flag: keyof ForceFlags;
  /** Profesional del aviso ("" en `patientOverlap` y `roomBusy`, que no lo traen). */
  practitionerName: string;
  /** Motivo del bloqueo (`blocked`, o `roomBusy` bloqueada; null si no tiene). */
  reason: string | null;
  /** Próximo hueco libre sugerido por el motor (null si no hay o no aplica). */
  nextFreeISO: string | null;
  /** Solo `roomBusy`: nombre de la sala para el copy. */
  roomName?: string;
  /** Solo `roomBusy`: true = la tapa un bloqueo de sala (no otro profesional). */
  roomBlocked?: boolean;
  /** Solo `intervalCap`: uso del tope y el intervalo, para el copy. */
  intervalCap?: { used: number; cap: number; fromTime: string; toTime: string };
  /** Solo `otherService`: nombre del servicio que ya ocupa el horario (null = genérico). */
  otherServiceName?: string | null;
};

export const FORCE_FLAG_BY_KIND: Record<ForcePromptKind, keyof ForceFlags> = {
  blocked: "allowBlocked",
  outOfHours: "allowOutOfHours",
  conflict: "allowOverbooking",
  patientOverlap: "allowPatientOverlap",
  roomBusy: "allowRoomConflict",
  intervalCap: "allowIntervalCap",
  otherService: "allowOtherService",
};

/** Orden de chequeo del server: el primero presente es el que se muestra. */
export const FORCE_PROMPT_ORDER: readonly ForcePromptKind[] = [
  "blocked",
  "outOfHours",
  "conflict",
  "otherService",
  "intervalCap",
  "patientOverlap",
  "roomBusy",
];

/** Clases que, forzadas, dejan el turno como sobreturno (`isOverbooked`). */
const OVERBOOKS: ReadonlySet<ForcePromptKind> = new Set(["blocked", "conflict", "otherService", "intervalCap"]);
const ORDER = FORCE_PROMPT_ORDER;

/**
 * Qué aviso mostrar para este resultado, o null si no hay nada forzable (o si
 * su flag ya se mandó: no se re-pregunta lo ya aceptado).
 */
export function nextForcePrompt(r: ForceableResult, sent: ForceFlags = {}): ForcePrompt | null {
  for (const kind of ORDER) {
    const flag = FORCE_FLAG_BY_KIND[kind];
    if (sent[flag]) continue;
    if (kind === "blocked" && r.blocked) {
      return {
        kind,
        flag,
        practitionerName: r.blocked.practitionerName,
        reason: r.blocked.reason ?? null,
        nextFreeISO: r.blocked.nextFreeISO ?? null,
      };
    }
    if (kind === "outOfHours" && r.outOfHours) {
      return {
        kind,
        flag,
        practitionerName: r.outOfHours.practitionerName,
        reason: null,
        nextFreeISO: r.outOfHours.nextFreeISO ?? null,
      };
    }
    if (kind === "conflict" && r.conflict) {
      return {
        kind,
        flag,
        practitionerName: r.conflict.practitionerName,
        reason: null,
        nextFreeISO: r.conflict.nextFreeISO ?? null,
      };
    }
    if (kind === "otherService" && r.otherService) {
      return {
        kind,
        flag,
        practitionerName: r.otherService.practitionerName,
        reason: null,
        nextFreeISO: r.otherService.nextFreeISO ?? null,
        otherServiceName: r.otherService.serviceName ?? null,
      };
    }
    if (kind === "intervalCap" && r.intervalCap) {
      const c = r.intervalCap;
      return {
        kind,
        flag,
        practitionerName: c.practitionerName,
        reason: null,
        nextFreeISO: c.nextFreeISO ?? null,
        intervalCap: { used: c.used, cap: c.cap, fromTime: c.fromTime, toTime: c.toTime },
      };
    }
    if (kind === "patientOverlap" && r.patientOverlap) {
      return { kind, flag, practitionerName: "", reason: null, nextFreeISO: null };
    }
    if (kind === "roomBusy" && r.roomBusy) {
      return {
        kind,
        flag,
        practitionerName: "",
        reason: r.roomBusy.blocked?.reason ?? null,
        nextFreeISO: null,
        roomName: r.roomBusy.roomName,
        roomBlocked: Boolean(r.roomBusy.blocked),
      };
    }
  }
  return null;
}

/** Flags del próximo intento: los ya mandados + el del aviso aceptado. */
export function withForce(sent: ForceFlags, prompt: Pick<ForcePrompt, "flag">): ForceFlags {
  return { ...sent, [prompt.flag]: true };
}

/**
 * Qué se está haciendo cuando aparece el aviso (cambia el verbo del copy).
 * `assignRoom` (SR): cambiar la sala desde el drawer ("Asignar igual").
 */
export type ForceAction = "reschedule" | "edit" | "reactivate" | "assignRoom";

const VERB: Record<ForceAction, string> = {
  reschedule: "Reprogramar",
  edit: "Guardar",
  reactivate: "Reactivar",
  assignRoom: "Asignar",
};

/** Voseo del verbo con el pronombre ("Si lo reactivás…"). */
const VERB_VOS: Record<ForceAction, string> = {
  reschedule: "reprogramás",
  edit: "guardás",
  reactivate: "reactivás",
  assignRoom: "asignás",
};

/** Titular del aviso (banner del drawer y título del `useConfirm`). */
export function forcePromptHeadline(p: ForcePrompt): string {
  switch (p.kind) {
    case "blocked":
      return p.reason
        ? `${p.practitionerName} tiene la agenda bloqueada en ese horario (${p.reason}).`
        : `${p.practitionerName} tiene la agenda bloqueada en ese horario.`;
    case "outOfHours":
      return `Ese horario está fuera de la agenda de ${p.practitionerName}.`;
    case "conflict":
      return `${p.practitionerName} ya tiene un turno en ese horario.`;
    case "otherService":
      // Mismo texto que `OTHER_SERVICE_ERROR` (bookings-constants), que es lo que leen Lote y Planes.
      return p.otherServiceName
        ? `${p.practitionerName} está atendiendo «${p.otherServiceName}» en ese horario.`
        : `${p.practitionerName} está atendiendo otro servicio en ese horario.`;
    case "intervalCap": {
      // Copy de C-AS3: «{Profesional} ya tiene {n} turnos entre las {HH:mm} y las {HH:mm} (tope: {cap}).»
      const c = p.intervalCap;
      if (!c) return `${p.practitionerName} ya llegó a su tope de turnos en ese horario.`;
      return `${p.practitionerName} ya tiene ${turnos(c.used)} entre las ${c.fromTime} y las ${c.toTime} (tope: ${c.cap}).`;
    }
    case "patientOverlap":
      return "El paciente ya tiene un turno que se superpone con este horario.";
    case "roomBusy": {
      // Copy de §17.5 / relevamiento UI: "Consultorio 2 está bloqueado a esa
      // hora (Mantenimiento)." / "Consultorio 2 está ocupado a esa hora.".
      const room = p.roomName || "La sala";
      if (p.roomBlocked) {
        return p.reason ? `${room} está bloqueado a esa hora (${p.reason}).` : `${room} está bloqueado a esa hora.`;
      }
      return `${room} está ocupado a esa hora.`;
    }
  }
}

/** «1 turno» / «2 turnos». */
function turnos(n: number): string {
  return n === 1 ? "1 turno" : `${n} turnos`;
}

/**
 * Aviso INFORMATIVO del 2.º turno del intervalo (C-AS3, `intervalCapState ===
 * "notice"`): no se confirma ni manda flag. `from`/`to` = "HH:MM" AR del
 * intervalo. T3-Z (M5): con intervalo de 15 min el intervalo ES el horario
 * («Ya hay 1 turno de Ana a las 10:00.»); con 30/60 «a las 10:00» mentía (el
 * turno de las 10:40 también cuenta en 10:00-11:00), así que se dice el rango:
 * «Ya hay 1 turno de Ana entre las 10:00 y las 11:00.». Sin `to` o sin
 * `intervalMin` (resultado de server viejo, que solo manda `time`) se cae a «a
 * las {from}», que es lo que se decía antes.
 */
export function intervalCapNoticeText(o: {
  practitionerName: string;
  used: number;
  from: string;
  to?: string | null;
  intervalMin?: number | null;
}): string {
  const when =
    o.to && o.intervalMin != null && o.intervalMin !== 15 ? `entre las ${o.from} y las ${o.to}` : `a las ${o.from}`;
  return `Ya hay ${turnos(o.used)} de ${o.practitionerName} ${when}.`;
}

/**
 * Adapta el `intervalCapNotice` del server (`{ practitionerName, used, time }`,
 * más `to`/`intervalMin` cuando el server los mande) a `intervalCapNoticeText`.
 */
export function intervalCapNoticeFromServer(n: {
  practitionerName: string;
  used: number;
  time: string;
  to?: string | null;
  intervalMin?: number | null;
}): string {
  return intervalCapNoticeText({
    practitionerName: n.practitionerName,
    used: n.used,
    from: n.time,
    to: n.to ?? null,
    intervalMin: n.intervalMin ?? null,
  });
}

/**
 * Texto del botón que fuerza. Bloqueado, cupo lleno, otro servicio (CF) o tope
 * por intervalo forzados = sobreturno (`isOverbooked`, decisión 1 de B-pre y decisión 6 de
 * T3); fuera de horario no ocupa cupo de más, es solo "igual". La sala forzada
 * (SR-D2) tampoco es sobreturno: "Asignar igual" desde el cambio de sala del
 * drawer, "Cargar igual" en el resto.
 */
export function forcePromptActionLabel(p: ForcePrompt, action: ForceAction): string {
  if (OVERBOOKS.has(p.kind)) {
    return action === "reactivate" ? "Reactivar como sobreturno" : "Cargar como sobreturno";
  }
  if (action === "assignRoom") return "Asignar igual";
  return action === "reactivate" ? "Reactivar igual" : "Cargar igual";
}

/** Opciones para `useConfirm` (callers sin banner: turnos-view, dashboard). */
export function forcePromptConfirm(
  p: ForcePrompt,
  action: ForceAction
): { title: string; message: string; confirmLabel: string } {
  const consequence = OVERBOOKS.has(p.kind)
    ? `Si lo ${VERB_VOS[action]}, queda como sobreturno.`
    : `¿${VERB[action]} igual?`;
  return {
    title: forcePromptHeadline(p),
    message: consequence,
    confirmLabel: forcePromptActionLabel(p, action),
  };
}

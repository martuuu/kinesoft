import "server-only";
import { revalidateTag } from "next/cache";
import { tags } from "@/lib/cache-tags";
import { logger } from "@/lib/logger";
import { webPushVapid, whatsappMode } from "@/lib/env";
// Puro (0 queries, sin env): decide si hay a quién avisar ANTES de cargar el módulo del paso 4.
import { hasBookingPushCandidates, type BookingChangeBy, type BookingNotifyKind } from "@/lib/push-events-logic";
// Puro (0 queries, sin env): el corte del paso 5 (aviso al paciente) ANTES de cargar su módulo.
import { patientChangeCandidates } from "@/lib/patient-push-logic";
import { publishAvailability, publishBookingChanges } from "@/lib/realtime-publisher-internal";

/**
 * Punto único de "después de que un turno cambió" (P2-C1, ES2b; enmienda
 * Realtime de PLANES.md §10 / VERTICALES.md §5). FIRMA CONGELADA (C-SV3).
 *
 * Por qué existe: la Sala de Espera realtime (SV) publica un evento por cada
 * write-path que crea, mueve, cambia estado/cobro, cancela o borra un
 * `Booking`. Esos write-paths están repartidos en `bookings.ts` y en los
 * archivos de Planes, el turnero, el webhook de MP y el candado; con este punto
 * único todos llaman `afterBookingsCommitted` una vez y el publish vive ACÁ.
 *
 * Qué hace (SV04a), en este orden:
 *   1. invalida `bookingDays` y `dashboard` del tenant (lo que hacía
 *      `invalidateBookingDerivedCaches`), salvo con `invalidateCaches: false`
 *      (un caller que ya los revalidó, o Recepción «llegó», que no cambia nada
 *      cacheado). Antes de SV, `false` hacía un early return y NO emitía: la
 *      Secretaria marcaba «Llegó» y el profesional no se enteraba. Ahora el
 *      flag apaga SOLO la invalidación;
 *   2. publica los refs (`publishBookingChanges`): 1 POST por commit. Con
 *      `refs` vacío no publica (SV-D12): no hay turno que avisar;
 *   3. (WA-S2) encola y manda los avisos de WhatsApp (`runWhatsAppBookingHook`),
 *      solo si `WHATSAPP_MODE` no es `off`;
 *   4. (CF4, enmienda aditiva a C-SV3) avisos push al profesional que atiende
 *      el turno («Turno nuevo para vos», cancelado, movido, «Llegó»), solo con
 *      `opts.by`, VAPID y algún ref etiquetado (`notify`) de otro profesional.
 *      Corre EN PARALELO con el 3: el peor caso es max(2,5 s, 3 s), no la suma;
 *   5. (PP, PUSH §5.1) aviso al PACIENTE del turno cancelado o movido de horario
 *      POR EL CONSULTORIO (`by.userId` no nulo): push si tiene dispositivo, si
 *      no mail «por el consultorio» a la audiencia digital. En paralelo con 3 y
 *      4, con su propio tope de 3 s; sin candidatos, 0 sentencias. Si el 3 ya
 *      encoló el WhatsApp de ese turno, no manda el mail (el push sí; B4).
 *
 * Por qué invalidar ANTES de publicar: el cliente que recibe el evento re-pide
 * enseguida; si el publish saliera primero, ese refetch podía leer el cache
 * viejo de `bookingDays` y quedarse con el estado anterior hasta el polling.
 *
 * Por qué se ESPERA el publish (SV-D7) en vez de dispararlo suelto: en Vercel
 * la lambda se congela al responder y una promesa suelta se pierde; Next 14.2
 * no tiene `after()`. El publisher tiene tope de 1,5 s y breaker, así que lo
 * peor que paga una action es eso, y con Supabase caído, 0 ms.
 *
 * Reglas de uso (literal de la enmienda):
 *   - se llama **una vez, después del commit y fuera de la tx** (`runWithRls`);
 *     adentro, un rollback dejaría el cache invalidado contra datos viejos (y
 *     un evento publicado de un cambio que no existe) y otro request volvería
 *     a llenar el cache con el estado previo;
 *   - los `*InTx` **devuelven** refs y nunca emiten adentro;
 *   - **nunca tira**: el turno ya está escrito; un fallo de invalidación o del
 *     publish no puede convertir un alta exitosa en un error para el usuario
 *     ni disparar un reintento que duplique. Se loguea y sigue (los clientes se
 *     ponen al día por el polling de 60 s).
 */

/**
 * Un turno que cambió. `prev` = dónde estaba antes de un movimiento (otro
 * profesional u otro horario): SV avisa a las dos agendas. `kind` distingue
 * el cambio de turno de los de Recepción ("llegó", "en atención") y del
 * llamado de la Sala de Espera; default `'booking'`.
 */
export type BookingChangeRef = {
  bookingId: string;
  practitionerId: string;
  scheduledFor: Date;
  /**
   * SR (aditivo, opcional): sala del turno DESPUÉS del cambio; null = sin sala,
   * ausente = el write-path no la informa. La consume SV (M5: "Llamar" y la
   * vista de sala); viaja en el mensaje realtime.
   */
  roomId?: string | null;
  /** `roomId` = sala de antes (SR): un cambio de sala avisa a las dos salas. */
  prev?: { practitionerId: string; scheduledFor: Date; roomId?: string | null } | null;
  kind?: "booking" | "reception" | "called";
  /**
   * CF4: qué le pasó al turno, para la persona que lo atiende. Ausente = sin push (notas, cobro, «Llamar», «En
   * atención», reactivaciones). Lo pone quien ARMA el ref, porque es el único que sabe si fue una cancelación o una
   * edición de notas (las dos llegan con `prev = null`). No viaja en el mensaje realtime: `buildRealtimeMessages`
   * copia solo campos con nombre.
   */
  notify?: BookingNotifyKind;
  /**
   * INT-W3-H1: `false` = el paciente del turno seguro NO recibe el aviso de movido/cancelado (sin cuenta del portal y
   * no es una reserva pública): `patientChangeCandidates` lo saca y el paso 5 no lee nada. Ausente o `true` = el aviso
   * lee y decide como siempre. Lo pone quien ya leyó esas columnas en su tx (hoy `applyBookingUpdateInTx`).
   */
  patientNotifiable?: boolean;
};

export async function afterBookingsCommitted(
  tenantId: string,
  refs: ReadonlyArray<BookingChangeRef>,
  opts?: {
    invalidateCaches?: boolean;
    /** CF4: quién hizo el cambio. Sin `by` no sale ningún push (fail-safe: un writer olvidado calla, no hace ruido). */
    by?: BookingChangeBy;
  }
): Promise<void> {
  if (opts?.invalidateCaches !== false) {
    // Aunque `refs` venga vacío se invalida igual: es lo que hacía
    // `invalidateBookingDerivedCaches`, que no recibía refs, y un caller que
    // todavía no arma refs no tiene que perder la invalidación por eso.
    // Cada tag en su propio try: si el primero falla, el dashboard igual se
    // invalida (con un solo try, el KPI quedaba viejo aunque la agenda no).
    for (const tag of [tags.bookingDays(tenantId), tags.dashboard(tenantId)]) {
      try {
        revalidateTag(tag);
      } catch (e) {
        safeLog(tenantId, refs.length, "invalidate", e);
      }
    }
  }
  if (refs.length === 0) return;
  // Su propio try: el publisher real nunca tira, pero un reemplazo (tests) o un
  // bug futuro no puede romper el contrato del hook.
  try {
    await publishBookingChanges(tenantId, refs);
  } catch (e) {
    safeLog(tenantId, refs.length, "publish", e);
  }
  // 3. WA-S2 (C-WA8, WA-D18): avisos de WhatsApp al paciente, DESPUÉS del publish (la agenda se entera primero; el
  //    envío inline puede tardar hasta 2,5 s). Con `WHATSAPP_MODE=off` se corta acá, ANTES del import: cero sentencias
  //    y ni siquiera se carga el módulo (el write path cuesta lo mismo que antes de T6). `import()` dinámico para que
  //    la cola, Graph y el secret-box no entren al grafo de cada importador del hook. Su propio try: nunca tira.
  //    PP-W3F12 (B4, default del orquestador): los turnos cuyo aviso de WhatsApp quedó ENCOLADO se le pasan al paso 5,
  //    que no les manda el mail del mismo cambio (el push sí). Se resuelve una sola vez: apenas se encoló, o vacío al
  //    terminar (apagado, nada elegible o error) — el paso 5 nunca se queda esperando.
//    GA WA2 (B3): también avisa la cancelación que hizo el equipo (por eso recibe `by`); el cancelado con aviso encolado
//    tampoco recibe el mail.
  let resolveWa: (ids: ReadonlySet<string>) => void = () => {};
  const waNoticed = new Promise<ReadonlySet<string>>((resolve) => {
    resolveWa = resolve;
  });
  const whatsapp = async (): Promise<void> => {
    try {
      if (whatsappMode() !== "off") {
        const { runWhatsAppBookingHook } = await import("@/lib/whatsapp/booking-hook-internal");
        // GA WA2 (B3): `by` decide si una cancelación se le avisa al paciente (solo la del equipo).
        await runWhatsAppBookingHook(tenantId, refs, { onNoticed: resolveWa, by: opts?.by });
      }
    } catch (e) {
      safeLog(tenantId, refs.length, "whatsapp", e);
    } finally {
      resolveWa(NO_WA_NOTICE);
    }
  };
  // 4. CF4 (A.3/A.5): push al profesional del turno. El chequeo va ANTES del `import()`: sin `by`, sin VAPID o sin
  //    candidatos (refs sin etiqueta, todo hecho por el mismo profesional, turnos de hace más de 1 h) → 0 sentencias y
  //    el módulo ni se carga. Así una edición de notas o un «Llamar» con VAPID prendido cuesta lo mismo que antes.
  //    En paralelo con WhatsApp (cada uno tiene su tope y su try): el peor caso es el mayor de los dos, no la suma.
  const push = async (): Promise<void> => {
    try {
      const by = opts?.by;
      if (by && webPushVapid() && hasBookingPushCandidates(refs, by, new Date())) {
        const { runBookingPushStep } = await import("@/lib/push-events-internal");
        await runBookingPushStep(tenantId, refs, by);
      }
    } catch (e) {
      safeLog(tenantId, refs.length, "push", e);
    }
  };
  // 5. PP (PUSH, §5.1): aviso al PACIENTE del turno cancelado o movido de horario por el consultorio (push si tiene
  //    dispositivo, si no mail). Lo que hace el propio paciente (`by.userId: null`) no le avisa a él. El corte puro va
  //    ANTES del `import()`: sin candidatos (notas, cobro, «Llegó», cambios del paciente) → 0 sentencias. En paralelo
  //    con WhatsApp y el push al profesional; tope propio de 3 s, nunca tira.
  const patient = async (): Promise<void> => {
    try {
      const by = opts?.by;
      if (patientChangeCandidates(refs, by, new Date()).length > 0) {
        const { notifyPatientsOfClinicBookingChanges } = await import("@/lib/patient-push-events-internal");
        await notifyPatientsOfClinicBookingChanges(tenantId, refs, by, undefined, { waNoticed });
      }
    } catch (e) {
      safeLog(tenantId, refs.length, "patient", e);
    }
  };
  await Promise.all([whatsapp(), push(), patient()]);
}

/**
 * Candado del día y alta/baja de bloqueos (SV-D12, lo llama SV06b): no cambió
 * ningún turno (o los cancelados ya salen por `afterBookingsCommitted`), pero
 * cambió la disponibilidad. Revalida `bookingDays` (lo que el candado hacía
 * inline) y publica un `availability`; la agenda que lo recibe hace
 * `router.refresh()`. `practitionerId: null` = todo el consultorio. Mismo
 * orden y mismas reglas que el hook de turnos: después del commit, nunca tira.
 *
 * `day: null` (FX1b, aditivo a C-SV3) = varios días o sin día: un bloqueo de
 * una semana se avisa con UNA llamada (1 POST + 1 `revalidateTag`) y no con una
 * por día — §18.2 «1 commit = 1 POST». El cliente ya trata `day: null` como
 * «re-pedí lo que estés mirando».
 */
export async function afterAvailabilityCommitted(
  tenantId: string,
  scope: { practitionerId: string | null; day: string | null },
  // Integrador SV1.2: el candado ya invalidó `bookingDays` con
  // `afterBookingsCommitted` en el mismo request; con `false` no lo repite.
  opts?: { invalidateCaches?: boolean }
): Promise<void> {
  if (opts?.invalidateCaches !== false) {
    try {
      revalidateTag(tags.bookingDays(tenantId));
    } catch (e) {
      safeLog(tenantId, 0, "invalidate", e);
    }
  }
  try {
    await publishAvailability(tenantId, scope);
  } catch (e) {
    safeLog(tenantId, 0, "publish", e);
  }
}

/** PP-W3F12: «WhatsApp no avisó nada» (el paso 3 no corrió, no encoló o falló). */
const NO_WA_NOTICE: ReadonlySet<string> = new Set<string>();

/** El log tampoco puede tirar: "nunca tira" es el contrato. */
function safeLog(
  tenantId: string,
  refs: number,
  stage: "invalidate" | "publish" | "whatsapp" | "push" | "patient",
  e: unknown
): void {
  try {
    logger.error("booking.events.after_commit_failed", {
      tenantId,
      refs,
      stage,
      err: e instanceof Error ? e.message : String(e),
    });
  } catch {
    // sin salida: no hay a dónde reportar
  }
}

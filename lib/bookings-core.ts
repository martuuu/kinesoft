import "server-only";

/**
 * Core de turnos server-only (S07c, ES2b P2.0; PLANES.md §10 y C8).
 *
 * Por qué existe: hasta S07c todo esto vivía como helpers privados de
 * `lib/bookings.ts` ("use server": no puede exportar nada que no sea una action
 * async) y el cuerpo de la tx de `updateBooking` estaba inline. Planes (P2.1,
 * S12 "este y los siguientes", S11e motor de planes, la sincronía turno↔sesión
 * de C4) necesita mover/editar un turno DENTRO de su propia tx, con los mismos
 * gates, avisos y locks que el drawer. Copiar el cuerpo habría dejado dos
 * caminos que divergen (el gate de la Secretaria salteado al "mover en serie",
 * el cupo contado distinto). Acá queda UNA implementación; `lib/bookings.ts`
 * solo envuelve: `getActor` → zod → `runWithRls(tx => core)` → traducir el
 * outcome → audit / notify / revalidate / `afterBookingsCommitted`.
 *
 * Extracción SIN cambio de comportamiento: mismas queries en el mismo orden
 * (los write-paths tienen techo estricto de statements, tests/perf/compare.ts)
 * y los mismos textos (`lib/bookings-constants.ts`). La prueba de paridad son
 * los tests `bookings-*`, `day-lock`, `patient-coverage` y `authz-matrix`, que
 * no se tocaron.
 *
 * Reglas de este módulo:
 *   - ninguna función abre su propia tx salvo las dos lecturas consultivas que
 *     ya lo hacían (`resolveUniqueViolation`, `suggestNextFreeSlot`: corren
 *     DESPUÉS de que la tx de escritura terminó o falló);
 *   - los `*InTx` DEVUELVEN `BookingChangeRef[]` y nunca llaman
 *     `afterBookingsCommitted` (enmienda Realtime): emitir adentro, con un
 *     rollback posterior, dejaría el cache/evento contra datos que no existen;
 *   - `tenantId` a mano en cada where (prod = BYPASSRLS);
 *   - `applyBookingUpdateInTx` nunca toma `lockPlanPatient` (C2: el lock del
 *     paciente del plan va siempre primero, lo toma el caller de Planes).
 */
import { NotificationKind, Prisma, type BookingStatus } from "@prisma/client";
import type { z } from "zod";
import { isReadOnlyFor, runWithRls } from "@/lib/rls";
import { isHoldingCapacity, isLapsedPublicHold, overlapBlocks, patientDayStatus } from "@/lib/booking-capacity";
import { releaseLapsedPublicHoldInTx, type LapsedHoldCandidate } from "@/lib/booking-lapsed-hold-internal";
import {
  addDays,
  arWallOf,
  classifyInstant,
  dayKeyOf,
  defaultRoomFor,
  dayWindow,
  fitsInRanges,
  nextFreeSlot,
  resolvePractitionerService,
  scheduledRanges,
  BOOKING_LOOKBACK_MIN,
  NEXT_FREE_HORIZON_DAYS,
  NO_LOCATION_ID,
  type AvailabilityInput,
  type InstantClassification,
  type RangesFor,
  type ResolvedPractitionerService,
} from "@/lib/availability";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { lockTenantLocationsShared } from "@/lib/location-lock";
import {
  capacityKeysForWindow,
  hourKeyForStart,
  lockAgendaKeysMany,
  lockCapacityAndRoomsMany,
  orderedAgendaLockKeys,
  practitionerDayKeysForWindow,
  roomKeysForWindow,
  type AgendaLockKeys,
} from "@/lib/booking-cap-lock";
import { isOtherServiceConflict } from "@/lib/availability/exclusive-service";
import {
  arIntervalKeyOf,
  arIntervalLabels,
  arIntervalWindow,
  intervalCapState,
  intervalStartsUsed,
  type IntervalCap,
} from "@/lib/availability/interval-cap";
import { countRoomOverlapsInTx, lockActiveRoomInTx } from "@/lib/booking-rooms-internal";
import { patientAccessFor } from "@/lib/visibility";
import { ForbiddenError, type Actor } from "@/lib/session";
import { MODULE_DENIED_COPY, roomsEnabled } from "@/lib/tenant-modules";
import {
  canOperateBooking,
  capabilitiesForMembership,
  MEMBER_ACCESS_SELECT,
  type Capability,
  type PatientAccessLevel,
} from "@/lib/capabilities";
import { bookingFieldAccess, type BookingFieldAccess, type BookingFieldMode } from "@/lib/booking-field-access";
import { PLAN_KEY_PREFIX } from "@/lib/plans-constants";
import type { ForceFlags } from "@/lib/booking-force-flags";
import type { BookingChangeRef } from "@/lib/booking-events-internal";
// BC3 (M33): rastro de cierre y cargo por ausencia (núcleo puro de W1 + resolver de la regla).
import { closeTrailPatch, isReactivation } from "@/lib/booking-close-logic";
import {
  bookingFeeEligibility,
  canDecideFee,
  copagoCollectedByHand,
  feePromptOf,
  feeQuoteStillValid,
} from "@/lib/absence-fee-logic";
import {
  BOOKING_FEE_AUDIT,
  type BookingFeeAuditPayload,
  type FeeDecision,
  type FeePrompt,
} from "@/lib/booking-fees-types";
import { auditInTx } from "@/lib/audit";
import {
  createFeeInTx,
  quoteFeeInTx,
  waiveOnReactivateInTx,
  type FeeAfterCommit,
  type FeeBookingFacts,
  type FeeQuote,
} from "@/lib/booking-fees-internal";
import type { BookingUpdate } from "@/lib/validation";
import { completeSessionInTx, reopenSessionIfUntouchedInTx } from "@/lib/sessions-internal";
import { bookingHasMoney, priorPaidStamp, type PricingBooking } from "@/lib/plan-pricing";
import { planSessionOrdinal } from "@/lib/plan-display";
import { notify } from "@/lib/notifications-internal";
import { logger } from "@/lib/logger";
import { writeThroughPlanSessionInTx } from "@/lib/plan-session-sync-internal";
import { toARDateKey } from "@/lib/datetime-ar";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import { ARCHIVE_COPY } from "@/lib/archive-types";
import {
  BAD_LOCATION_ERROR,
  BASIC_ACCESS_ERROR,
  SERVICE_DISABLED_ERROR,
} from "@/lib/bookings-constants";

export type Tx = Prisma.TransactionClient;

// ─────────────────────────────────────────────────────────────────────────────
// BC3 (M33, ADR-048): el cargo por ausencia al cerrar o reactivar un turno desde el staff (C-AUS3 / C-AUS7).
// ─────────────────────────────────────────────────────────────────────────────

/** Lo que el paso del cargo lee de la fila (todo escalar: viene en la lectura que el caller ya hizo). */
export type BookingFeeStepRow = {
  id: string;
  status: BookingStatus;
  patientId: string | null;
  programId: string | null;
  practitionerId: string;
  serviceId: string;
  scheduledFor: Date;
  createdAt: Date;
  patientCancelRequestedAt: Date | null;
  patientReplyFor: Date | null;
  updatedAt: Date;
};

/**
 * Qué hace la escritura con el cargo (C-AUS3 / C-AUS7). `prompt` (la pregunta), `stale` (la fila cambió entre la lectura
 * y el lock) y `blocked` (reactivar con el cargo cobrado a mano o por MP) salen ANTES de escribir (0 filas, molde
 * `interval-cap`). `waived` ya escribió el perdón (Booking → BookingFee, con la fila tomada y la versión confirmada: el
 * UPDATE del turno que sigue no puede dar stale; cualquier error posterior revierte la tx entera).
 */
export type BookingFeeStep =
  | { kind: "none" }
  | { kind: "stale" }
  | { kind: "prompt"; prompt: FeePrompt }
  | { kind: "blocked"; error: string }
  | { kind: "charge"; quote: FeeQuote; facts: FeeBookingFacts }
  | { kind: "skip"; quote: FeeQuote }
  | { kind: "waived"; feeId: string; after: FeeAfterCommit };

/**
 * Antes del UPDATE del turno, con todos los demás chequeos ya hechos. 0 sentencias en toda edición que no cierra un turno
 * con cargo posible (CONFIRMED, con paciente) ni reactiva uno con paciente. CF6b (M38): un turno de plan ya no sale acá
 * (E9 quedó para el plan sin foto, que se decide en los hechos): su multa es la de la foto del plan (C-PSM8).
 *
 *   - Cerrar (Ausente, o cancelar TARDE contra el plazo efectivo del profesional): `Booking FOR UPDATE` + CAS (C-AUS6) →
 *     `quoteFeeInTx` (AUS-FEE: hechos + regla, 2 sentencias) → sin multa aplicable o a tiempo: `none`; sin decisión o con
 *     otra multa: `prompt`; «No cobrar»: `skip`; «Cobrar»: `charge`.
 *   - Reactivar: `Booking FOR UPDATE` + CAS → `waiveOnReactivateInTx` (AUS-FEE: `BookingFee FOR UPDATE`; PENDING o PAID por
 *     lo pagado → perdón `reactivated`; cobrado a mano o por MP → `blocked`).
 *
 * El CAS en el lock (y no solo en el UPDATE) es lo que deja escribir el cargo alrededor del UPDATE del turno sin riesgo.
 */
export async function prepareBookingFeeStepInTx(
  tx: Tx,
  actor: Pick<Actor, "tenantId" | "userId" | "practitionerId">,
  args: {
    row: BookingFeeStepRow;
    to: BookingStatus;
    decision: FeeDecision | undefined;
    now: Date;
    /** ZA-1: las capabilities del actor (perezosas: solo se leen si reactivar encuentra un cargo a perdonar). */
    caps: () => Promise<ReadonlySet<Capability>>;
    /**
     * CZ (ZA-5): `copagoCollectedByHand` (lib/absence-fee-logic.ts) sobre la fila que el caller ya leyó. Obligatorio a
     * propósito: un caller nuevo decide (y lee las columnas en SU select) en vez de que la pregunta pierda la línea del
     * copago en silencio.
     */
    copagoCollected: boolean;
  }
): Promise<BookingFeeStep> {
  const { row, to, decision, now } = args;
  const tenantId = actor.tenantId;
  const closing = to !== row.status && (to === "NO_SHOW" || to === "CANCELLED");
  if (closing) {
    // CF6b (C-PSM8, handoff PSM-FEE → PSM-BK): un turno de plan se decide con la foto (`TreatmentProgram.planRuleId`), que
    // viene en los hechos de `quoteFeeInTx` en la MISMA sentencia (sin foto → `none/plan`). Por eso acá el plan no corta:
    // `programId: null` deja solo los cortes sin sentencias (invitado, no CONFIRMED). Costo: cerrar un turno de plan
    // CONFIRMED con paciente pasa de 0 a +2 (lock + hechos), el techo de C-PSM15, aunque el plan no tenga foto
    // (PSM-FEE-H3). Leer la foto acá ahorraría el +2 de los planes viejos pero sumaría una sentencia a todo cierre.
    if (bookingFeeEligibility({ fromStatus: row.status, programId: null, patientId: row.patientId })) return { kind: "none" };
    if (!(await lockBookingCasInTx(tx, tenantId, row))) return { kind: "stale" };
    const { quote, facts } = await quoteFeeInTx(tx, {
      tenantId,
      bookingId: row.id,
      kind: to === "NO_SHOW" ? "NO_SHOW" : "LATE_CANCEL",
      fromStatus: row.status,
      now,
    });
    if (quote.kind !== "fee" || !facts) return { kind: "none" };
    // CF6b (D-K1-2): `sessionPaid` va aparte de `copagoCollected` porque la cuota cubierta con el plan es MERCADO_PAGO sin
    // quién cobró (`copagoCollected` da false) y la línea «La sesión ya está paga…» tiene que salir igual. Viene en los
    // hechos (misma fila, +0).
    if (!decision || !feeQuoteStillValid(decision.quoteCents, quote)) {
      return { kind: "prompt", prompt: feePromptOf(row.id, quote, { copagoCollected: args.copagoCollected, sessionPaid: facts.sessionPaid }) };
    }
    return decision.decision === "charge" ? { kind: "charge", quote, facts } : { kind: "skip", quote };
  }
  // CF6b (C-PSM9, PSM-T-H1): desde M38 un turno de plan puede tener cargo, y reactivarlo lo perdona como a uno suelto
  // (C-AUS7). Antes se salteaba con `programId == null` y quedaba un cargo vivo sobre un turno CONFIRMED. +2 sentencias
  // al reactivar un turno de plan con paciente (lock + `BookingFee FOR UPDATE`), aunque no tenga cargo (PSM-FEE-H2). El
  // orden de locks sigue siendo el de C-PSM12 (turno → cargo): `lockPlanReactivationInTx` ya tomó el turno (y después
  // la sesión, que no está en la cadena de la plata), y volver a pedir el mismo turno no espera a nadie.
  if (isReactivation(row.status, to) && row.patientId != null) {
    if (!(await lockBookingCasInTx(tx, tenantId, row))) return { kind: "stale" };
    // ZA-1 (C-AUS7 / D-AUS-1): reactivar perdona, así que pide lo mismo que «Perdonar» (el profesional del cargo o el
    // Titular), salvo que quien reactiva sea quien creó ese cargo (deshace su propia marca: el error de dedo de Recepción).
    const mayWaive = async (f: { practitionerId: string; createdByUserId: string | null }) =>
      f.createdByUserId === actor.userId ||
      canDecideFee({
        feePractitionerId: f.practitionerId,
        actorPractitionerId: actor.practitionerId ?? null,
        canManageAccount: (await args.caps()).has("account.manage"),
      });
    const r = await waiveOnReactivateInTx(tx, { tenantId, bookingId: row.id, actorUserId: actor.userId, now, mayWaive });
    if (r.kind === "blocked") return { kind: "blocked", error: r.error };
    if (r.kind === "waived") return { kind: "waived", feeId: r.feeId, after: r.after };
  }
  return { kind: "none" };
}

/** `Booking FOR UPDATE` + CAS por `updatedAt` (C-AUS6, la primera fila del orden de locks del cargo). */
async function lockBookingCasInTx(tx: Tx, tenantId: string, row: Pick<BookingFeeStepRow, "id" | "updatedAt">): Promise<boolean> {
  const [locked] = await tx.$queryRaw<{ updatedAt: Date }[]>`
    SELECT "updatedAt" FROM "Booking" WHERE "id" = ${row.id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  return !!locked && +locked.updatedAt === +row.updatedAt;
}

/** Lo que el paso del cargo deja para después del commit (C-AUS8: mail, link y preferencias, nunca con la fila tomada). */
export type BookingFeeCommitted = { kind: "created" | "waived"; feeId: string; after: FeeAfterCommit };

/**
 * Después del UPDATE del turno, en la MISMA tx (C-AUS6: el turno ya está tomado y cerrado con ese motivo, que el guard
 * de M33 exige). `charge` → `createFeeInTx` (AUS-FEE: INSERT con la regla y lo pagado de antemano, link de MP si
 * corresponde y audit `booking_fee.generate`); `skip` → audit `booking_fee.skip` sobre el TURNO (no hay cargo), solo ids
 * y centavos (C-AUS8); `waived` (ya escrito en el paso previo) → solo lo de después del commit.
 * La clave del cargo usa la versión del turno que vio quien marcó: un reintento de la misma marca es `replay`.
 */
export async function applyBookingFeeStepInTx(
  tx: Tx,
  actor: Pick<Actor, "tenantId" | "userId">,
  args: { step: BookingFeeStep; row: BookingFeeStepRow; origin: "STAFF"; now: Date }
): Promise<BookingFeeCommitted | null> {
  const { step, row, origin, now } = args;
  if (step.kind === "skip") {
    const payload: BookingFeeAuditPayload = {
      bookingId: row.id,
      kind: step.quote.feeKind,
      // CF6b (C-PSM8): el «No cobrar» de un turno de plan audita la foto (`planRuleId`), sin `ruleId`; el payload del turno
      // suelto queda igual al carácter.
      ...(step.quote.scope === "plan" ? { planRuleId: step.quote.planRuleId } : { ruleId: step.quote.ruleId }),
      quoteCents: step.quote.quoteCents,
      depositAppliedCents: step.quote.depositAppliedCents,
      owedCents: step.quote.owedCents,
    };
    await auditInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      action: BOOKING_FEE_AUDIT.skip,
      entity: "Booking",
      entityId: row.id,
      payload,
    });
    return null;
  }
  if (step.kind === "charge") {
    const created = await createFeeInTx(tx, {
      tenantId: actor.tenantId,
      bookingId: row.id,
      quote: step.quote,
      origin,
      createdByUserId: actor.userId,
      actorUserId: actor.userId,
      idempotencyNonce: `v${row.updatedAt.getTime()}`,
      now,
      booking: { patientId: step.facts.patientId, practitionerId: step.facts.practitionerId, scheduledFor: step.facts.scheduledFor },
    });
    return { kind: "created", feeId: created.fee.id, after: created.after };
  }
  if (step.kind === "waived") return { kind: "waived", feeId: step.feeId, after: step.after };
  return null;
}

/**
 * IAM-4b: el `practitionerId` del turno no es reservable en este consultorio
 * (Secretaria/Facturación, membresía no aceptada o suspendida, o de otro
 * consultorio: el mismo texto para todos, sin oráculo). Vive acá y no en
 * `bookings-constants.ts` porque esa constante es de otra sesión de la ola.
 */
export const PRACTITIONER_NOT_BOOKABLE_ERROR = "Ese profesional no atiende en este consultorio.";

// ─────────────────────────────────────────────────────────────────────────────
// Guards de acceso compartidos por los write-paths (A2a-S06, E1/S07sb).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Con paciente, exige acceso `full`. Guest (sin paciente): `guestOperable`
 * (P0.Z, H-b3): BILLING no; la Secretaria y los kines, como hasta hoy.
 *
 * Planes E1 (S07sb): ya NO es el gate de create/batch/update/status/cancelar
 * (eso es `bookingGateInTx`). Queda para lo que sigue exigiendo full: borrar
 * el turno, los toggles de cobro (la matriz de cobros es de C0) y la recepción
 * de un PRACTITIONER sobre turnos ajenos.
 */
export async function hasFullAccess(actor: Actor, patientId: string | null, tx: Tx): Promise<boolean> {
  if (!patientId) return guestOperable(await actorCapsInTx(tx, actor));
  return (await patientAccessFor(actor, patientId, tx)) === "full";
}

/**
 * ¿Opera (crea, mueve, cambia estado, borra, marca cobros de) un turno guest?
 * P0.Z (H-b3, revisor (b) de ES1): antes el guest se evaluaba como "full" para
 * cualquier rol, así que BILLING (sin `agenda.operateAll` ni `clinical.read`)
 * creaba turnos guest con copago arbitrario, los borraba y les marcaba cobros.
 * Ahora: `agenda.operateAll` (OWNER, ADMIN, Secretaria) o `clinical.read`
 * (cualquier kine: hoy opera los guest de todos y la recepción de un guest
 * ajeno sigue igual). Que la Secretaria fije el copago de un guest es
 * intencional (lo cobra en recepción). Una sola regla para el gate de escritura
 * (`bookingGateInTx`), `hasFullAccess` y el `canOperate` de la agenda.
 */
export function guestOperable(caps: ReadonlySet<Capability>): boolean {
  return caps.has("agenda.operateAll") || caps.has("clinical.read");
}

/**
 * Capabilities del actor leídas DENTRO de la tx abierta. No se usa
 * `getMembershipRole` (lib/authz.ts) porque abre su propia `runWithRls`: desde
 * adentro de otra tx serían dos conexiones del pool a la vez por request.
 */
export async function actorCapsInTx(tx: Tx, actor: Actor): Promise<ReadonlySet<Capability>> {
  const m = await tx.membership.findUnique({
    where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
    // PL-1 (H-PL1): la fila del MIEMBRO (rol + si atiende + delegaciones), no solo el rol.
    select: MEMBER_ACCESS_SELECT,
  });
  return capabilitiesForMembership(m);
}

/** Lee las capabilities a lo sumo una vez por tx, y solo si hacen falta. */
export function lazyCapsInTx(tx: Tx, actor: Actor): () => Promise<ReadonlySet<Capability>> {
  let p: Promise<ReadonlySet<Capability>> | undefined;
  return () => (p ??= actorCapsInTx(tx, actor));
}

/**
 * Qué puede hacer el actor sobre un turno (o un alta) de `patientId`.
 * - `canOperate`: crear, mover, cambiar estado y cancelar
 *   (`canOperateBooking` = full || `agenda.operateAll`; E1/C8).
 * - `fields`: qué campos de texto escribe (`bookingFieldAccess`, la MISMA regla
 *   con la que `listAgendaBookings` los lee).
 * - `full`: acceso full real (guest: cuenta como full si `guestOperable`,
 *   igual que `hasFullAccess(actor, null)`). Decide si el `copagoCents` del
 *   actor vale.
 * - `clinical`: el rol tiene `clinical.read` (regla de re-vínculo).
 */
export type BookingGate = {
  level: PatientAccessLevel;
  canOperate: boolean;
  fields: BookingFieldAccess;
  full: boolean;
  clinical: boolean;
};

/**
 * `patientId` null = guest: se opera si `guestOperable` (P0.Z: BILLING no) y los campos
 * salen de la regla de guest (título/descripción con `clinical.read`; las notas
 * son del staff). El paciente tiene que venir YA validado contra el tenant
 * (`patientAccessFor` devuelve "none" para uno ajeno, y `agenda.operateAll` no
 * mira el nivel: el chequeo de tenant es del caller, antes de esto).
 *
 * Sin query de rol cuando el acceso es full: por PD-13 (S02p, `isAdminOnlyRole`
 * en lib/visibility.ts, derivado de la matriz) `full` solo lo alcanza un rol
 * CON `clinical.read`, y con full `canOperateBooking` no mira capabilities. El
 * camino de siempre (profesional con su paciente) no suma ni una sentencia:
 * `createBooking`/`updateBooking`/el batch tienen techo estricto de statements
 * (tests/perf/compare.ts, C14).
 */
export async function bookingGateInTx(
  tx: Tx,
  actor: Actor,
  patientId: string | null,
  caps: () => Promise<ReadonlySet<Capability>>,
  /**
   * BC2 (C-HCR9): ¿el actor ESCRIBE el texto de ESTE turno? (el profesional del turno o su custodio,
   * `bookingTextWritableInTx` / `custodyOfBookingPractitionerSql`). Solo se evalúa con paciente y `full` (sin `full` los campos quedan ocultos igual): así la función
   * perezosa de la edición no suma sentencias en el camino de siempre. Con un guest no aplica (las notas son del staff).
   */
  textWriter: boolean | (() => Promise<boolean>)
): Promise<BookingGate> {
  const level: PatientAccessLevel = patientId ? await patientAccessFor(actor, patientId, tx) : "full";
  if (patientId && level === "full") {
    // `full` = DATOS (C-HCR1): abre el paciente, no el texto de un turno ajeno (C-HCR9).
    const own = typeof textWriter === "function" ? await textWriter() : textWriter;
    return {
      level,
      canOperate: true,
      fields: bookingFieldAccess({ clinical: true, access: "full", hasPatient: true, bookingPractitionerVisible: own }),
      full: true,
      clinical: true,
    };
  }
  const c = await caps();
  const clinical = c.has("clinical.read");
  // Guest: `level` vale "full" solo para `bookingFieldAccess` (la regla de
  // guest no mira el nivel); operar y el copago propio van por `guestOperable`.
  // Con paciente y sin `full` los tres quedan ocultos sin mirar de quién es el turno (`false`: forma positiva, 0
  // sentencias); un guest ignora `bookingPractitionerVisible`.
  const canOperate = patientId ? canOperateBooking(c, level) : guestOperable(c);
  return {
    level,
    canOperate,
    fields: bookingFieldAccess({ clinical, access: level, hasPatient: !!patientId, bookingPractitionerVisible: false }),
    full: patientId ? level === "full" : canOperate,
    clinical,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// BC2 (C-HCR9): texto de un turno con paciente = HC del PROFESIONAL DEL TURNO.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * SQL: ¿el actor es CUSTODIO del profesional del turno sobre ese paciente? Es la mitad «ajena» de la regla de
 * ESCRITURA de title/description/notes de un turno con paciente (C-HCR9, sesión R-AG de BC2).
 *
 * El texto es del profesional del turno: lo escribe él o su CUSTODIO (C-HCR7: hereda la HC de quien se fue, igual
 * que anular/enmendar, EV2-D15/PA-4). Un grant AUTHOR hacia el actor deja LEER el texto (`bookingTextVisible` del
 * resolver, en las listas de `lib/bookings.ts`) pero no pisarlo: «con grant solo se lee» (PA-4, C-HCR6). Ni el rol
 * (Titular, co-titular, a cargo) ni `sharedPatientView` suman (C-HCR2). Sin profesional (Secretaria, Facturación,
 * Titular sin agenda, soporte) nunca.
 *
 * Por qué SQL plano y no `loadClinicalScope`: este core lo alcanza el portal (cancelar con reintegro →
 * `mp-connect/consume` → `booking-late-confirm-internal` → acá) y `portal-documents-guard` ([FC-1e]) prohíbe que ese
 * grafo llegue a `lib/clinical-*`. Este EXISTS es el espejo, para UN autor, de `VisibleSet.custodyOf` del resolver
 * (mismos filtros que `loadClinicalScope`: consultorio, paciente, destinatario = yo, scope CUSTODY, `revokedAt IS
 * NULL`); `[HCR-R-AG5]` cruza los dos. `patient`/`tenant` son las columnas del llamador (alias simples).
 */
export function custodyOfBookingPractitionerSql(o: {
  patient: Prisma.Sql;
  tenant: Prisma.Sql;
  bookingPractitionerId: string;
  actorPractitionerId: string | null;
}): Prisma.Sql {
  if (!o.actorPractitionerId) return Prisma.sql`FALSE`;
  return Prisma.sql`EXISTS (SELECT 1 FROM "ClinicalAccessGrant" g
      WHERE g."tenantId" = ${o.tenant} AND g."patientId" = ${o.patient} AND g."scope" = 'CUSTODY'
        AND g."authorPractitionerId" = ${o.bookingPractitionerId}
        AND g."granteePractitionerId" = ${o.actorPractitionerId} AND g."revokedAt" IS NULL
        -- ZA-2 (C-HCR7): la custodia vale solo mientras el autor NO atiende. Copia literal de
        -- custodyAuthorDepartedSql (lib/clinical-visibility-internal.ts; este core no puede importar lib/clinical-*).
        AND NOT EXISTS (SELECT 1 FROM "Practitioner" hcr_pr
              JOIN "UserProfile" hcr_u ON hcr_u.id = hcr_pr."userId" AND hcr_u."disabledAt" IS NULL
              JOIN "Membership" hcr_m ON hcr_m."userId" = hcr_pr."userId" AND hcr_m."tenantId" = g."tenantId"
               AND hcr_m."acceptedAt" IS NOT NULL AND hcr_m."disabledAt" IS NULL
               AND (hcr_m.role = 'PRACTITIONER' OR (hcr_m.role = 'OWNER' AND hcr_m.clinical))
             WHERE hcr_pr.id = g."authorPractitionerId" AND hcr_pr."tenantId" = g."tenantId"))`;
}

/**
 * La regla de ESCRITURA (C-HCR9) para UN turno dentro de la tx de escritura (la edición). 0 sentencias si el actor es el
 * profesional del turno (el camino de siempre) o no atiende; si no, UNA sentencia (`custodyOfBookingPractitionerSql`)
 * para saber si es custodio de ese profesional sobre ese paciente. La edición la pide solo con texto en el patch.
 */
export async function bookingTextWritableInTx(
  tx: Tx,
  actor: Actor,
  b: { patientId: string; practitionerId: string | null }
): Promise<boolean> {
  const me = actor.practitionerId;
  if (typeof me !== "string" || me.length === 0) return false;
  if (typeof b.practitionerId !== "string" || b.practitionerId.length === 0) return false;
  if (b.practitionerId === me) return true;
  const [row] = await tx.$queryRaw<{ custodyOfBookingPractitioner: boolean }[]>`
    SELECT ${custodyOfBookingPractitionerSql({
      patient: Prisma.sql`${b.patientId}`,
      tenant: Prisma.sql`${actor.tenantId}`,
      bookingPractitionerId: b.practitionerId,
      actorPractitionerId: me,
    })} AS "custodyOfBookingPractitioner"`;
  return row?.custodyOfBookingPractitioner === true;
}

/** Un campo es escribible solo si lo es en los dos lados (re-vínculo: el turno antes y después). */
export function intersectFields(a: BookingFieldAccess, b: BookingFieldAccess): BookingFieldAccess {
  const m = (x: BookingFieldMode, y: BookingFieldMode): BookingFieldMode => (x === "rw" && y === "rw" ? "rw" : "hidden");
  return { title: m(a.title, b.title), description: m(a.description, b.description), notes: m(a.notes, b.notes) };
}

/**
 * Saca del patch los campos de texto que el actor no puede leer (E1: "un campo
 * se escribe si y solo si se puede leer"). Va ANTES del write y del audit: el
 * drawer con los campos ocultos (null) mandaba vacíos y borraba el título de un
 * guest, o la Secretaria pisaba notas clínicas que no ve.
 */
export function writableFields<P extends { title?: string; description?: string; notes?: string }>(
  patch: P,
  fields: BookingFieldAccess
): P {
  const out = { ...patch };
  if (fields.title !== "rw") delete out.title;
  if (fields.description !== "rw") delete out.description;
  if (fields.notes !== "rw") delete out.notes;
  return out;
}

/** ¿El turno trae algo clínico? Notas = sin el prefijo automático "[SOBRETURNO]". */
export function hasClinicalText(b: { title: string | null; description: string | null; notes: string | null }): boolean {
  const notes = (b.notes ?? "").replace(/^\[SOBRETURNO\]/, "").trim();
  return !!(b.title?.trim() || b.description?.trim() || notes);
}

/**
 * CF: nombre del servicio que ya ocupa el horario, para el aviso «otro servicio» (`OTHER_SERVICE_ERROR`). +1 query
 * SOLO cuando hay aviso: el conteo (`countAgendaOccupancy`) trae el id y no el nombre para no tocar su sentencia.
 * null = no se pudo leer (servicio de otro tenant o borrado): el copy cae a «otro servicio».
 */
export async function otherServiceLabel(tx: Tx, tenantId: string, serviceId: string): Promise<string | null> {
  const svc = await tx.service.findFirst({ where: { id: serviceId, tenantId }, select: { name: true } });
  return svc?.name ?? null;
}

/**
 * ZF1: ¿el profesional NO atiende servicios distintos a la vez? (`!allowParallelServices`, como `effectiveAgendaRules`).
 * Lo usa solo el cambio de paciente sin cambio de ventana, que no carga `loadInstantAvailability` (de donde sale la
 * regla en el resto de la edición), y solo cuando el conteo ya encontró otro servicio: +1 sentencia solo en ese caso.
 * Sin fila (no debería: la edición ya leyó el turno del tenant) = el default de M20 (la regla puesta).
 */
async function practitionerExclusiveService(tx: Tx, tenantId: string, practitionerId: string): Promise<boolean> {
  const p = await tx.practitioner.findFirst({ where: { id: practitionerId, tenantId }, select: { allowParallelServices: true } });
  return !(p?.allowParallelServices ?? false);
}

/**
 * Nombre del profesional para el aviso de conflicto. Del TENANT (antes era un
 * `findUnique` por id pelado) y nunca el email: el fallback es genérico.
 */
export async function practitionerLabel(tx: Tx, tenantId: string, practitionerId: string): Promise<string> {
  const prac = await tx.practitioner.findFirst({
    where: { id: practitionerId, tenantId },
    select: { user: { select: { fullName: true } } },
  });
  return prac?.user.fullName ?? "El profesional";
}

/**
 * Key de idempotencia que manda el cliente (UUID por instancia de modal), o
 * null si no sirve (el caller cae a una al azar). Se descarta también una key
 * con prefijo `pub:`: es el espacio de las reservas públicas y
 * `isPublicReservation` (lib/booking-capacity.ts) la usa para saber qué turno
 * puede vencer a los 30 min — un turno de la agenda nunca tiene que parecerlo.
 *
 * Planes C3 (S07k): tampoco `plan:` (`PLAN_KEY_PREFIX`), el espacio de los
 * turnos que genera un plan (`plan:<generationId>:<index>`). La key es
 * `@unique` global: aceptarla haría que el upsert de `createBooking` encuentre
 * el turno del plan y entre a su rama `update` (resetea copago, status, notas
 * y sede de un turno que el cliente no creó). Igual que con `pub:`, se descarta
 * y el alta cae a una key al azar: fila nueva, el turno del plan intacto. Un
 * cliente legítimo manda UUIDs, así que descartar no le cambia nada.
 */
export function acceptClientKey(k: unknown): string | null {
  if (typeof k !== "string" || k.length < 8 || k.length > 64) return null;
  if (k.startsWith("pub:") || k.startsWith(PLAN_KEY_PREFIX)) return null;
  return k;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cupo y guard del paciente (contrato de AUDIT §5: queries propias, no del motor).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cuántos turnos del MISMO profesional + servicio se superponen con
 * [start, end) y todavía sostienen el cupo (`isHoldingCapacity`: una reserva
 * pública impaga vencida ya no cuenta). Trae los candidatos de la ventana de
 * `BOOKING_LOOKBACK_MIN` (480) hacia atrás (una sesión larga previa igual puede
 * superponerse) y cuenta los solapes reales — un findFirst podía perderlos.
 *
 * HD-13 (PV, enmienda de AUDIT §5.27): la ventana era 240 y `Service.durationMin`
 * llega a 480, así que un turno de 6 h de las 08:00 no se contaba contra un alta
 * de las 12:30 (cupo 1 → dos turnos a la vez sin sobreturno). Cambia SOLO el
 * número de la cota `gte`: mismo where, mismo select, misma sentencia.
 */
export async function countCapacityOverlaps(
  tx: Tx,
  o: {
    tenantId: string;
    practitionerId: string;
    serviceId: string;
    start: Date;
    end: Date;
    now: Date;
    excludeId?: string;
    excludeKey?: string | null;
  }
): Promise<number> {
  // T3 (C-AS3): envoltorio de `countAgendaOccupancy` SIN tope, que corre exactamente la query de siempre (mismo
  // where, mismo select): el contrato de AUDIT §5 («preservar») no cambia.
  return (await countAgendaOccupancy(tx, o)).overlap;
}

/**
 * Cupo del servicio + tope por intervalo (T3, C-AS3) en UNA sentencia: los write-paths tienen techo estricto de
 * statements (`f.createBooking` 35, lote 186 = ni una sentencia más por fecha), así que el conteo del tope no
 * puede ser una query aparte.
 *
 *   - Sin `cap` (null/ausente): la query de `countCapacityOverlaps` byte a byte (mismo where con `serviceId`, misma
 *     ventana de `BOOKING_LOOKBACK_MIN` = 480' hacia atrás, mismo select) e `intervalStarts = 0`.
 *   - Con `cap`: el where PIERDE `serviceId` (el tope cruza servicios) y la ventana llega hasta el fin del intervalo
 *     AR del inicio (un turno de 10:00 de 5' con intervalo de 60 tiene que ver el de las 10:40). `overlap` se
 *     filtra en JS con el predicado LITERAL de antes más `serviceId` (paridad: test de `overlap ===
 *     countCapacityOverlaps`), e `intervalStarts` = `intervalStartsUsed` (el mismo puro que el motor y el turnero)
 *     sobre las mismas filas. La cota de abajo (inicio − 480') ya contiene al inicio del intervalo (≤ 59' antes).
 *
 * `excludeId` / `excludeKey` valen para los dos conteos: el turno editado (o el reintento idempotente) no se cuenta
 * contra sí mismo ni en el cupo ni en el tope.
 *
 * CF (§28, ADR-032, brief A.5): «el profesional no atiende servicios distintos a la vez» va plegado en la MISMA
 * sentencia (techos estrictos de perf: 0 sentencias nuevas). Con `exclusiveService` (= `!allowParallelServices`,
 * lo decide el caller con la regla leída post-lock) el where pierde `serviceId` como con tope, y `otherService`
 * cuenta los turnos de OTRO servicio que se pisan con [start, end) con el predicado único del motor
 * (`isOtherServiceConflict`: retiene cupo, solape semiabierto, el mismo paciente no nulo no cuenta, CF-D3).
 * `first` = el que empieza antes (el del aviso; la query no ordena y el resultado tiene que ser estable). Sin
 * `exclusiveService` no se cuenta nada y, sin `cap`, la query sigue siendo la de `countCapacityOverlaps` byte a
 * byte (§5).
 */
export async function countAgendaOccupancy(
  tx: Tx,
  o: {
    tenantId: string;
    practitionerId: string;
    serviceId: string;
    start: Date;
    end: Date;
    now: Date;
    excludeId?: string;
    excludeKey?: string | null;
    cap?: IntervalCap | null;
    /** CF: !allowParallelServices. true → el where pierde serviceId (como con tope); ventana lt = cap ? max(intervalEnd,end) : end. */
    exclusiveService?: boolean;
    /** CF-D3: paciente del turno nuevo (null = guest). */
    patientId?: string | null;
  }
): Promise<{
  overlap: number;
  intervalStarts: number;
  otherService: { count: number; first: { serviceId: string; scheduledFor: Date } | null };
}> {
  const cap = o.cap ?? null;
  const exclusive = o.exclusiveService === true;
  /** El where cruza servicios (tope u otro servicio): `overlap` se filtra en JS por el servicio. */
  const crossService = cap != null || exclusive;
  const intervalEnd = cap ? arIntervalWindow(o.start, cap.intervalMin).end : null;
  const candidates = await tx.booking.findMany({
    where: {
      tenantId: o.tenantId,
      practitionerId: o.practitionerId,
      ...(crossService ? {} : { serviceId: o.serviceId }),
      status: { notIn: ["CANCELLED"] },
      scheduledFor: {
        lt: intervalEnd && intervalEnd > o.end ? intervalEnd : o.end,
        gte: new Date(o.start.getTime() - BOOKING_LOOKBACK_MIN * 60_000),
      },
      ...(o.excludeId ? { id: { not: o.excludeId } } : {}),
      // Un reintento idempotente (misma key) no choca consigo mismo.
      ...(o.excludeKey ? { idempotencyKey: { not: o.excludeKey } } : {}),
    },
    select: {
      scheduledFor: true,
      durationMin: true,
      status: true,
      paymentStatus: true,
      createdAt: true,
      patientId: true,
      idempotencyKey: true,
      ...(crossService ? { serviceId: true } : {}),
    },
  });
  const overlap = candidates.filter(
    (c) =>
      (!crossService || (c as { serviceId?: string }).serviceId === o.serviceId) &&
      isHoldingCapacity(c, o.now) &&
      c.scheduledFor < o.end &&
      new Date(c.scheduledFor.getTime() + c.durationMin * 60_000) > o.start
  ).length;
  const intervalStarts = cap
    ? intervalStartsUsed(
        candidates.map((c) => ({ ...c, practitionerId: o.practitionerId })),
        { practitionerId: o.practitionerId, when: o.start, intervalMin: cap.intervalMin, now: o.now }
      )
    : 0;
  let otherCount = 0;
  let first: { serviceId: string; scheduledFor: Date } | null = null;
  if (exclusive) {
    const q = { serviceId: o.serviceId, patientId: o.patientId ?? null, start: o.start, end: o.end, now: o.now };
    for (const c of candidates) {
      const b = { ...c, serviceId: (c as { serviceId?: string }).serviceId! };
      if (!isOtherServiceConflict(b, q)) continue;
      otherCount++;
      if (!first || b.scheduledFor < first.scheduledFor) first = { serviceId: b.serviceId, scheduledFor: b.scheduledFor };
    }
  }
  return { overlap, intervalStarts, otherService: { count: otherCount, first } };
}

/**
 * Veredicto del tope (T3, C-AS3) para un turno que EMPIEZA en `when`, con `used` = los que ya empiezan en su
 * intervalo (`countAgendaOccupancy(...).intervalStarts`, sin contarse a sí mismo). null = sin tope. `fromTime` /
 * `toTime` = "HH:MM" de pared AR del intervalo (copy «entre las 10:00 y las 10:15»; el cliente no recalcula husos).
 */
export type IntervalCapVerdict = {
  state: "free" | "notice" | "full";
  used: number;
  cap: IntervalCap;
  fromTime: string;
  toTime: string;
};

export function intervalCapVerdict(used: number, cap: IntervalCap | null, when: Date): IntervalCapVerdict | null {
  if (!cap) return null;
  const { from, to } = arIntervalLabels(when, cap.intervalMin);
  return { state: intervalCapState(used, cap), used, cap, fromTime: from, toTime: to };
}

/**
 * Guard a nivel PACIENTE, ortogonal al cupo del profesional. Mira los turnos
 * no cancelados del paciente (de cualquier profesional) en el día AR del nuevo
 * turno UNIDO a `BOOKING_LOOKBACK_MIN` (480) hacia atrás, así una sesión larga
 * que cruza la medianoche AR igual se detecta (HD-13: con 240, uno de 6 h de las
 * 20:30 no se veía desde un alta a la 01:00 del día siguiente). Lo usan createBooking y (desde A2a-S06)
 * updateBooking, que antes reprogramaba o cambiaba de paciente sin mirarlo.
 *
 *   - `sameInstant`: arranca exactamente a la misma hora → el índice único
 *     parcial lo rechaza igual; no se ofrece confirmar.
 *   - `overlapISO`: el primer turno propio que se superpone (confirmable:
 *     dos servicios en paralelo es normal en kinesiología).
 *   - `sameDayStarts`: turnos del mismo día AR (para el aviso suave de create).
 * Excluye la fila propia (`excludeId` al editar, `excludeKey` en un reintento).
 */
export async function checkPatientOverlap(
  tx: Tx,
  o: {
    tenantId: string;
    patientId: string;
    start: Date;
    end: Date;
    excludeId?: string;
    excludeKey?: string | null;
  }
): Promise<{
  sameInstant: boolean;
  overlapISO: string | null;
  sameDayStarts: Date[];
  lapsedAtInstant: LapsedHoldCandidate | null;
}> {
  // Día AR del turno como instantes. B3.1: antes era el literal
  // `${dayKey}T03:00:00Z` (medianoche AR a mano); ahora el único puente día ↔
  // instante del motor (`dayWindow`, sobre `lib/datetime-ar.ts`).
  const { start: dayStart, end: dayEnd } = dayWindow(dayKeyOf(o.start));
  const windowStart = new Date(Math.min(dayStart.getTime(), o.start.getTime() - BOOKING_LOOKBACK_MIN * 60_000));
  // Hasta el fin del día AR o del turno nuevo (un turno de 23:30 que cruza la
  // medianoche también puede pisar uno del día siguiente).
  const windowEnd = new Date(Math.max(dayEnd.getTime(), o.end.getTime()));
  const all = await tx.booking.findMany({
    where: {
      tenantId: o.tenantId,
      patientId: o.patientId,
      status: { notIn: ["CANCELLED"] },
      scheduledFor: { gte: windowStart, lt: windowEnd },
      ...(o.excludeId ? { id: { not: o.excludeId } } : {}),
      ...(o.excludeKey ? { idempotencyKey: { not: o.excludeKey } } : {}),
    },
    // CF4 ZF1 (ZA-1): + lo que pide `isLapsedPublicHold` y la ref para liberarla. Misma sentencia.
    select: {
      id: true,
      scheduledFor: true,
      durationMin: true,
      status: true,
      paymentStatus: true,
      createdAt: true,
      patientId: true,
      idempotencyKey: true,
      updatedAt: true,
      practitionerId: true,
      roomId: true,
    },
  });
  // CF4 ZF1 (ZA-1): la reserva temporal del turnero vencida sin pago no es un turno del paciente (E2: no se muestra en
  // ningún lado). Antes la contaba: «ya tiene un turno que arranca exactamente a esa hora» / «se superpone» / «ya tiene
  // un turno hoy» con un turno que la agenda no muestra. La del MISMO instante se devuelve para que el alta la libere
  // en su tx (`releaseLapsedPublicHoldInTx`: el índice parcial la sigue contando). `now` = el de esta lectura; el
  // `updateMany` de la liberación vuelve a exigir el corte con el `now` del lock.
  const now = new Date();
  const lapsedAtInstant = all.find((c) => +c.scheduledFor === +o.start && isLapsedPublicHold(c, now)) ?? null;
  const rows = all.filter((c) => !isLapsedPublicHold(c, now));
  const sameInstant = rows.some((c) => +c.scheduledFor === +o.start);
  let overlapISO: string | null = null;
  if (patientDayStatus(rows, o.start, o.end) === "overlap") {
    const first = rows
      .filter(
        (c) =>
          c.scheduledFor < o.end &&
          new Date(c.scheduledFor.getTime() + c.durationMin * 60_000) > o.start
      )
      .sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime())[0];
    overlapISO = first.scheduledFor.toISOString();
  }
  // Aviso suave solo para un segundo turno del MISMO día AR; un arrastre del
  // día anterior que trajo la ventana hacia atrás no lo dispara.
  const sameDayStarts = rows
    .map((c) => c.scheduledFor)
    .filter((d) => d >= dayStart && d < dayEnd)
    .sort((a, b) => a.getTime() - b.getTime());
  return {
    sameInstant,
    overlapISO,
    sameDayStarts,
    lapsedAtInstant: lapsedAtInstant
      ? {
          id: lapsedAtInstant.id,
          practitionerId: lapsedAtInstant.practitionerId,
          scheduledFor: lapsedAtInstant.scheduledFor,
          roomId: lapsedAtInstant.roomId,
          updatedAt: lapsedAtInstant.updatedAt,
        }
      : null,
  };
}

/**
 * P2002 al escribir un turno, resuelto sin depender de `meta.target`.
 *
 * Bajo RLS (rol `kinesoft_app`: local hoy, prod tras el flip) Postgres NO
 * informa qué índice violó el INSERT: `meta.target` llega `null` y el catch
 * viejo caía a "Turno duplicado." (hallazgo A1.1). Por eso se decide por los
 * DATOS, en una transacción NUEVA (la que falló quedó abortada, no admite más
 * queries):
 *   - existe una fila VIVA de este tenant con esta `idempotencyKey` → es el
 *     mismo intento (reintento, doble click o dos upserts concurrentes con la
 *     misma key que se cruzaron en el índice del paciente) → éxito idempotente
 *     con esa fila;
 *   - si no, target `null` o el índice paciente+instante → el paciente ya
 *     tiene un turno activo que arranca exactamente a esa hora;
 *   - cualquier otra cosa → error genérico (el caller loguea).
 * Una fila con la key pero CANCELLED no es éxito: el upsert quiso reactivarla
 * y chocó con otro turno del paciente en ese instante.
 */
export async function resolveUniqueViolation(
  tenantId: string,
  e: unknown,
  idempotencyKey: string
): Promise<{ kind: "existing"; id: string } | { kind: "patient-slot" } | { kind: "other" }> {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") {
    return { kind: "other" };
  }
  const row = await runWithRls(tenantId, (tx) =>
    tx.booking.findFirst({
      where: { tenantId, idempotencyKey },
      select: { id: true, status: true },
    })
  );
  if (row && row.status !== "CANCELLED") return { kind: "existing", id: row.id };
  const rawTarget = e.meta?.target;
  const target = Array.isArray(rawTarget) ? rawTarget.join(",") : String(rawTarget ?? "");
  if (
    rawTarget == null ||
    target === "" ||
    target.includes("patient_slot") ||
    (target.includes("patientId") && target.includes("scheduledFor"))
  ) {
    return { kind: "patient-slot" };
  }
  return { kind: "other" };
}

// ─────────────────────────────────────────────────────────────────────────────
// Motor de disponibilidad (B3.1 AV-bookings). La lógica es pura
// (`lib/availability/*`); acá solo la carga (`loadAvailabilityInputs` con el tx
// de runWithRls) y la traducción a los avisos blandos del alta/edición.
// Lo que NO se movió al motor, a propósito: el cupo del write
// (`countCapacityOverlaps`) y el guard del paciente (`checkPatientOverlap`)
// siguen con sus queries propias — son el contrato de AUDIT §5 (preservar) y
// los cubre la caracterización de bookings-write; el motor aporta franjas,
// bloqueos, la regla por profesional y la sugerencia.
// ─────────────────────────────────────────────────────────────────────────────

export type ServiceForRule = { id: string; durationMin: number; maxConcurrent: number | null; practitionerId: string | null };

/**
 * Regla efectiva del profesional para el servicio (`PractitionerService`):
 * habilitado, duración propia y cupo (override). Sin fila, el default de
 * Configuración: habilitado si el servicio es del consultorio o de ese
 * profesional (`resolvePractitionerService`). Tenant-scoped a mano.
 */
export async function practitionerServiceRule(
  tx: Tx,
  tenantId: string,
  practitionerId: string,
  service: ServiceForRule
): Promise<ResolvedPractitionerService> {
  const row = await tx.practitionerService.findFirst({
    where: { tenantId, practitionerId, serviceId: service.id },
    select: {
      practitionerId: true,
      serviceId: true,
      enabled: true,
      visibility: true,
      durationMin: true,
      minLeadMinutes: true,
      maxLeadDays: true,
      concurrencyOverride: true,
      maxConcurrent: true,
    },
  });
  return resolvePractitionerService(row ?? undefined, service, practitionerId);
}

/** Franjas SIN restar bloqueos (contrato de `classify`: si recibiera
 *  `workingRanges`, un instante bloqueado saldría además fuera de horario). */
export const rangesForInput = (input: AvailabilityInput): RangesFor => (pid, dayKey) =>
  scheduledRanges(pid, dayKey, input);

/** Lo que el motor necesita para clasificar [start, end) de un profesional:
 *  el día AR del inicio (y el siguiente si el turno cruza la medianoche). */
export function loadInstantAvailability(
  tx: Tx,
  o: { tenantId: string; practitionerId: string; serviceId: string; start: Date; end: Date }
) {
  const from = dayKeyOf(o.start);
  const to = dayKeyOf(new Date(Math.max(o.start.getTime(), o.end.getTime() - 1)));
  return loadAvailabilityInputs(tx, {
    tenantId: o.tenantId,
    practitionerIds: [o.practitionerId],
    serviceId: o.serviceId,
    from,
    to,
  });
}

/** Franjas/bloqueos del instante. `locationId` null = cualquier sede (la
 *  deciden las franjas). Patient = null: el guard del paciente es aparte. */
export function classifyForWrite(
  input: AvailabilityInput,
  o: {
    when: Date;
    durationMin: number;
    practitionerId: string;
    serviceId: string;
    locationId: string | null;
    cap: number | null;
    now: Date;
    excludeBookingId?: string;
  }
): InstantClassification & { blockReason: string | null } {
  const c = classifyInstant({
    ...o,
    patientId: null,
    rangesFor: rangesForInput(input),
    blocks: input.blocks,
    bookings: input.bookings,
  });
  const blockReason = input.blocks.find((b) => c.blockIds.includes(b.id) && b.reason)?.reason ?? null;
  return { ...c, blockReason };
}

/**
 * Bloqueos vivos que pueden pisar [start, end) del profesional, leídos DENTRO
 * del tx de escritura (integrador final de B-pre, handoff de B4.4).
 *
 * El bug: el alta y el batch clasificaban el bloqueo en un tx PREVIO (y la
 * edición, antes del lock de cupo), así que un `applyDayLock` que commiteaba
 * en el medio dejaba entrar el turno como normal: sin aviso `blocked` y sin
 * marcarlo sobreturno. `applyDayLock` toma los locks de cupo
 * (`lib/booking-cap-lock.ts`) de cada (profesional, servicio) del día; el
 * write-path toma el mismo lock y RECIÉN DESPUÉS llama a esto: en READ
 * COMMITTED la sentencia ve el bloqueo ya commiteado (o el candado espera a
 * que commiteemos y su recálculo de afectados ve nuestro turno → `changed`).
 *
 * Mismo filtro y ventana que `loadAvailabilityInputs` sin sede (los días AR
 * que toca el turno), para que la re-clasificación sea idéntica a la del
 * motor salvo por los bloqueos nuevos. Una sola query: no se recarga todo.
 */
export async function liveBlocksInTx(
  tx: Tx,
  o: { tenantId: string; practitionerId: string; start: Date; end: Date }
): Promise<AvailabilityInput["blocks"]> {
  const from = dayKeyOf(o.start);
  const to = dayKeyOf(new Date(Math.max(o.start.getTime(), o.end.getTime() - 1)));
  return tx.timeBlock.findMany({
    where: {
      tenantId: o.tenantId,
      deletedAt: null,
      startsAt: { lt: dayWindow(to).end },
      endsAt: { gt: dayWindow(from).start },
      // SR (§17.5): un bloqueo de SALA tiene practitionerId null por CHECK
      // pero NO es "todos": bloquea la sala, no al profesional. Sin esto,
      // bloquear el Consultorio 2 reclasificaba como bloqueada cualquier
      // alta de cualquier profesional en esa ventana.
      roomId: null,
      OR: [{ practitionerId: null }, { practitionerId: o.practitionerId }],
    },
    select: {
      id: true,
      practitionerId: true,
      locationId: true,
      startsAt: true,
      endsAt: true,
      allDay: true,
      reason: true,
      groupId: true,
    },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
  });
}

/**
 * Sede por defecto de un turno sin sede elegida: la de la franja del
 * profesional donde entra el turno (o la que contiene el inicio); si no cae en
 * ninguna, la principal. null = sin sede principal (tenant sin Location: el
 * turno queda con null = "principal" como hasta ahora).
 */
export function defaultLocationFor(
  input: AvailabilityInput,
  practitionerId: string,
  when: Date,
  durationMin: number
): string | null {
  const { dayKey, startMin } = arWallOf(when);
  const ranges = scheduledRanges(practitionerId, dayKey, input);
  const hit =
    ranges.find((r) => fitsInRanges(ranges, startMin, durationMin, r.locationId)) ??
    ranges.find((r) => r.startMin <= startMin && startMin < r.endMin);
  const loc = hit?.locationId ?? input.primaryLocationId;
  return loc && loc !== NO_LOCATION_ID ? loc : null;
}

/**
 * Lock COMPARTIDO de las sedes del tenant y RECIÉN DESPUÉS la validación (patrón
 * de `lib/location-lock.ts`): así `archiveLocation` no puede intercalarse
 * entre "la sede está activa" y la fila que la referencia. Dentro del tx.
 */
export async function lockActiveLocation(tx: Tx, tenantId: string, locationId: string): Promise<boolean> {
  await lockTenantLocationsShared(tx, tenantId);
  const loc = await tx.location.findFirst({
    where: { id: locationId, tenantId, active: true },
    select: { id: true },
  });
  return !!loc;
}

/**
 * Próximo hueco libre para la sugerencia de los avisos (`conflict`,
 * `outOfHours`, `blocked`). B3.1: `nextFreeSlot` del motor en vez de
 * `findNextFreeSlot` (lun-sáb + businessHours del tenant). Ahora respeta las
 * franjas del profesional, excepciones y bloqueos, y ve los turnos EN CURSO
 * (el loader trae desde `from − BOOKING_LOOKBACK_MIN`; el suggest viejo
 * cargaba desde `from + 15` y podía proponer un hueco ocupado, hallazgo de
 * B1.6). Con `patientId` tampoco propone un horario donde el paciente ya está.
 * Lectura consultiva: su propio runWithRls, fuera del tx del write.
 */
export async function suggestNextFreeSlot(
  tenantId: string,
  o: {
    practitionerId: string;
    serviceId: string;
    from: Date;
    durationMin: number;
    cap: number | null;
    patientId?: string | null;
    locationId?: string | null;
    excludeBookingId?: string;
  }
): Promise<string | null> {
  const fromKey = dayKeyOf(o.from);
  const input = await runWithRls(tenantId, async (tx) => {
    // CZ (BC4 ZA-8, decisión del 15-nov): un servicio archivado solo se ofrece para REPROGRAMAR. Sin turno que se edita,
    // el loader lo trata como inexistente (`excludeArchivedService`, el filtro va en la fase 1 que ya corría: 0
    // sentencias) y no se sugiere nada. Con turno, solo si es del consultorio y tiene ESE servicio (+1 sentencia, solo
    // en el aviso de una edición): sin esto un id cualquiera reabría la sugerencia sobre un servicio archivado.
    if (o.excludeBookingId) {
      const [own] = await tx.$queryRaw<{ archived: boolean; own: boolean }[]>`
        SELECT s."archivedAt" IS NOT NULL AS "archived",
          EXISTS (SELECT 1 FROM "Booking" b
                   WHERE b."tenantId" = ${tenantId} AND b."id" = ${o.excludeBookingId} AND b."serviceId" = s."id") AS "own"
          FROM "Service" s WHERE s."tenantId" = ${tenantId} AND s."id" = ${o.serviceId}`;
      if (!own || (own.archived && !own.own)) return null;
    }
    return loadAvailabilityInputs(tx, {
      tenantId,
      practitionerIds: [o.practitionerId],
      serviceId: o.serviceId,
      patientId: o.patientId ?? undefined,
      from: fromKey,
      // +1: el horizonte (14 días) corre desde `from + 15 min`.
      to: addDays(fromKey, NEXT_FREE_HORIZON_DAYS + 1),
      ...(o.excludeBookingId ? {} : { excludeArchivedService: true }),
    });
  });
  // Archivado sin reprogramación: el loader no lo encontró (fase 1) y deja `services` vacío; ajeno, igual.
  if (!input || input.services.length === 0) return null;
  return nextFreeSlot({
    from: o.from,
    durationMin: o.durationMin,
    patientId: o.patientId ?? null,
    practitionerId: o.practitionerId,
    serviceId: o.serviceId,
    locationId: o.locationId ?? null,
    cap: o.cap,
    rangesFor: rangesForInput(input),
    blocks: input.blocks,
    bookings: input.bookings,
    now: new Date(),
    excludeBookingId: o.excludeBookingId ?? null,
    // T3 (C-AS3): el «próximo libre» de cualquier aviso respeta el tope por intervalo del profesional (el loader
    // ya lo trae, 0 sentencias): sin esto, el aviso de tope sugería otro horario del MISMO intervalo lleno.
    intervalCap: input.intervalCaps[o.practitionerId] ?? null,
    // CF (handoff de CF-E): el «próximo libre» saltea los turnos de OTRO servicio del profesional si no atiende
    // servicios distintos a la vez; sin esto el aviso «otro servicio» sugería un horario que vuelve a avisar.
    ...(input.agendaRules[o.practitionerId]?.exclusiveService ? { exclusiveService: true } : {}),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Alta: validación de refs (create y batch) y datos de la fila (C8, S07c).
// ─────────────────────────────────────────────────────────────────────────────

export type BookingRefsInput = {
  patientId?: string | null;
  serviceId: string;
  practitionerId: string;
  locationId?: string | null;
};

export type BookingRefsRejection =
  | { kind: "foreign-patient" }
  | { kind: "import-undone" }
  | { kind: "foreign-practitioner" }
  | { kind: "bad-service" }
  | { kind: "bad-location" }
  | { kind: "basic" }
  | { kind: "service-disabled"; serviceName: string }
  // BC4 (C-ARC4 (c), ARC-BK): el servicio está en Archivados. Copy: `ARCHIVE_COPY.serviceArchived`.
  | { kind: "service-archived" };

export type BookingRefsOk = {
  kind: "ok";
  /**
   * BC2 (C-HCR9, [HCR-D1-2]): `diagnosisTitle`/`diagnosisNote` = el resumen («Mi diagnóstico», `PatientClinicalSummary`)
   * DEL PROFESIONAL DEL TURNO sobre ese paciente, nunca el de otro autor ni `Patient.diagnosis*` (congeladas desde
   * M32). Autocompletan título/descripción del alta: es copiar texto de un autor a un registro del MISMO autor.
   */
  patient: { id: string; diagnosisTitle: string | null; diagnosisNote: string | null } | null;
  service: ServiceForRule & { name: string };
  practitionerId: string;
  rule: ResolvedPractitionerService;
  gate: BookingGate;
};

/**
 * Ids de entrada del alta validados contra el tenant ANTES de escribir, en la
 * tx del caller (dedup de `createBooking` y `createBookingsBatch`, que tenían
 * el mismo bloque copiado). Las FK saltean RLS y en prod la conexión tiene
 * BYPASSRLS, así que un `practitionerId` o un paciente de otro consultorio se
 * persistía tal cual (IDOR, A2a-S06).
 *
 * Orden (igual que antes, por eso las mismas sentencias): las cuatro lecturas
 * en paralelo → rechazos de tenant/sede → gate E1 (`bookingGateInTx`:
 * full || `agenda.operateAll`; guest: `guestOperable`) → regla del
 * profesional para el servicio (deshabilitado = rechazo simple, también para
 * OWNER/ADMIN: el cupo, la duración y el turnero ya leen esta regla, y un turno
 * "por afuera" quedaría inconsistente con todos ellos).
 *
 * La sede se re-valida con lock al escribir (`lockActiveLocation`); acá solo
 * se rechaza una sede ajena o archivada a tiempo.
 */
export async function validateBookingRefsInTx(
  tx: Tx,
  actor: Actor,
  refs: BookingRefsInput
): Promise<BookingRefsRejection | BookingRefsOk> {
  // BC2 (C-HCR9): el profesional del actor (null = no atiende → nunca custodio; nunca `= NULL` contra el grant).
  const actorPid = actor.practitionerId;
  const me = typeof actorPid === "string" && actorPid.length > 0 ? actorPid : null;
  const [patient, service, prac, location] = await Promise.all([
    // BC1 (IMP-UNDO, hallazgo IMP-UNDO-1): `FOR KEY SHARE` serializa el alta con «Deshacer importación» (que toma la
    // ficha `FOR UPDATE`): si el deshacer llegó antes, esta lectura espera su commit y ve el motivo; si llegó después,
    // el deshacer espera este commit. No choca con ediciones comunes de la ficha (NO KEY UPDATE). Reemplaza el
    // `findFirst`: 0 sentencias nuevas (techos de createBooking / createBookingsBatch).
    // En una tx de SOLO LECTURA (consultorio suspendido, soporte sin escritura) Postgres rechaza cualquier `FOR …`
    // con 25006 aunque no escriba nada: ahí va sin lock (no hay alta que serializar; el preview del batch sigue andando).
    //
    // BC2 (C-HCR9, sesión R-AG; techo ESTRICTO de `f.createBooking` / el lote: 0 sentencias nuevas), en la MISMA
    // sentencia, como subconsultas escalares (el `FOR KEY SHARE` solo toma la ficha, que es la única tabla del FROM):
    //   - `diagnosisTitle`/`diagnosisNote` = el resumen del PROFESIONAL DEL TURNO (`PatientClinicalSummary`, único
    //     por (consultorio, paciente, autor)). Antes era `Patient.diagnosis*`, el del a cargo: el alta copiaba el
    //     diagnóstico AJENO en el turno de otro profesional (`lib/bookings.ts` alta y lote). No es una proyección al
    //     actor (la respuesta del alta es solo el id): copia texto de un autor a un registro del MISMO autor.
    //   - `custodyOfPractitioner` = un CUSTODY vivo del profesional del turno hacia el actor sobre este paciente
    //     (`custodyOfBookingPractitionerSql`, espejo de `VisibleSet.custodyOf`). Decide si el actor escribe el texto
    //     (C-HCR9: el profesional del turno o su custodio); `[HCR-R-AG5]` lo cruza con el resolver.
    refs.patientId
      ? tx
          .$queryRaw<
            {
              id: string;
              diagnosisTitle: string | null;
              diagnosisNote: string | null;
              archivedReason: string | null;
              custodyOfPractitioner: boolean;
            }[]
          >`
            SELECT p."id", p."archivedReason",
                   (SELECT s."diagnosisTitle" FROM "PatientClinicalSummary" s
                     WHERE s."tenantId" = p."tenantId" AND s."patientId" = p."id"
                       AND s."authorPractitionerId" = ${refs.practitionerId}) AS "diagnosisTitle",
                   (SELECT s."diagnosisNote" FROM "PatientClinicalSummary" s
                     WHERE s."tenantId" = p."tenantId" AND s."patientId" = p."id"
                       AND s."authorPractitionerId" = ${refs.practitionerId}) AS "diagnosisNote",
                   ${custodyOfBookingPractitionerSql({
                     patient: Prisma.sql`p."id"`,
                     tenant: Prisma.sql`p."tenantId"`,
                     bookingPractitionerId: refs.practitionerId,
                     actorPractitionerId: me,
                   })} AS "custodyOfPractitioner"
              FROM "Patient" p
             WHERE p."id" = ${refs.patientId} AND p."tenantId" = ${actor.tenantId}
             ${isReadOnlyFor(actor.tenantId) ? Prisma.empty : Prisma.sql`FOR KEY SHARE`}`
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
    tx.service.findFirst({
      where: { id: refs.serviceId, tenantId: actor.tenantId },
      // BC4 (C-ARC4 (c)): `archivedAt` escalar en la MISMA lectura (0 sentencias; techos ESTRICTOS de `f.createBooking`
      // y del lote): un servicio archivado no se ofrece para turnos nuevos. Se lee y se rechaza abajo (no se filtra en
      // el WHERE) para que el copy diga «está en Archivados» y no «Servicio inválido».
      select: { id: true, durationMin: true, name: true, maxConcurrent: true, practitionerId: true, archivedAt: true },
    }),
    // IAM-4b: reservable en ESTE consultorio (rol clínico, membresía aceptada
    // y sin suspender), no solo «del tenant». Antes la Secretaria y
    // Facturación (que tienen fila Practitioner vieja) recibían turnos por RPC
    // o con un id viejo en el cliente. El filtro de membresía es un EXISTS en
    // la MISMA sentencia: 0 statements nuevos (techo de createBooking).
    tx.practitioner.findFirst({
      where: { id: refs.practitionerId, ...bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
      select: { id: true },
    }),
    refs.locationId
      ? tx.location.findFirst({
          where: { id: refs.locationId, tenantId: actor.tenantId, active: true },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  if (refs.patientId && !patient) return { kind: "foreign-patient" };
  // BC1 (C-IMP6): un «Import deshecho» está en Archivados por el deshacer; darle un turno lo dejaría apuntando a una
  // ficha archivada (el barrido del deshacer ya cerró). Archivados a mano siguen como antes (los restaura quien los usa).
  if (patient?.archivedReason === "import_undo") return { kind: "import-undone" };
  if (!prac) return { kind: "foreign-practitioner" };
  if (!service) return { kind: "bad-service" };
  // BC4 (C-ARC4 (c), [ARC-BK11]): antes del gate, como «Servicio inválido»: que un servicio del consultorio esté
  // archivado no es dato de ningún paciente. Los turnos viejos lo siguen mostrando (agenda-page-loader carga todos).
  if (service.archivedAt) return { kind: "service-archived" };
  if (refs.locationId && !location) return { kind: "bad-location" };
  // E1 (S07sb): operar = full || `agenda.operateAll` (la Secretaria, que
  // desde PD-13 nunca tiene full). PRACTITIONER en básico y BILLING siguen
  // afuera. Guest: `guestOperable` (P0.Z, H-b3): BILLING tampoco crea guests
  // (antes contaba como full y fijaba copago). El paciente ya se validó
  // contra el tenant arriba. También para el dryRun del batch: el preflight
  // expone la ocupación del paciente.
  // BC2 (C-HCR9): el texto del alta es del profesional ELEGIDO; lo escribe él o su custodio (sin sentencia: el
  // custodio salió en la lectura de la ficha). Si no, se descarta lo que mande el actor y se autocompleta con el
  // resumen de ese profesional (lib/bookings.ts).
  const textWriter = !!me && (prac.id === me || patient?.custodyOfPractitioner === true);
  const gate = await bookingGateInTx(tx, actor, patient?.id ?? null, lazyCapsInTx(tx, actor), textWriter);
  if (!gate.canOperate) return { kind: "basic" };
  const rule = await practitionerServiceRule(tx, actor.tenantId, prac.id, service);
  if (!rule.enabled) return { kind: "service-disabled", serviceName: service.name };
  return {
    kind: "ok",
    patient: patient && { id: patient.id, diagnosisTitle: patient.diagnosisTitle, diagnosisNote: patient.diagnosisNote },
    service,
    practitionerId: prac.id,
    rule,
    gate,
  };
}

/**
 * Las claves de agenda del alta (`lockAgendaKeysMany`, mismo array y mismo orden) Y el motivo de archivo del paciente,
 * en UNA sentencia. Lo usan las tx de ESCRITURA de `createBooking` y `createBookingsBatch` (lib/bookings.ts).
 *
 * Por qué (IMP-UNDO-1b, cierre de BC1): `validateBookingRefsInTx` lee la ficha `FOR KEY SHARE` en el PREFLIGHT, que es
 * una tx aparte de la del INSERT: el lock se suelta antes de insertar. Un «Deshacer importación» completo (tramo que
 * archiva + cierre, dos requests; nunca toma locks de agenda, C-IMP5) que entraba entre las dos dejaba un turno activo
 * sobre un «Import deshecho» invisible en Pacientes (el barrido del cierre solo ve lo que comiteó antes). Ahora la tx
 * que inserta relee el motivo con `FOR KEY SHARE`: si el tramo ya comiteó, se ve `import_undo` y se rechaza; si está en
 * vuelo (tiene la ficha `FOR UPDATE`), esta lectura espera su commit y relee la versión nueva (READ COMMITTED); si el
 * tramo llega después, espera este commit y ve el turno (KEPT «booking»).
 *
 * 0 sentencias nuevas (techos ESTRICTOS de `f.createBooking` / lote de 20 en tests/perf/compare.ts): la lectura va en la
 * misma sentencia que los advisory locks. El `LATERAL` depende del conteo del agregado (`l.n >= 0`), así que corre
 * DESPUÉS de tomar todas las claves: el orden C2 (advisory → filas) no cambia, y la ficha queda con el mismo lock que
 * igual le iba a poner la FK del INSERT un instante después (agenda → `FOR KEY SHARE` de la ficha: el mismo orden de
 * hoy, sin ciclo nuevo con el deshacer, que nunca toma claves de agenda). Sin paciente (guest) es `lockAgendaKeysMany`
 * tal cual. En una tx de SOLO LECTURA va sin `FOR` (Postgres rechaza `SELECT … FOR …` con 25006 aunque no escriba; ver
 * `validateBookingRefsInTx`): ahí no hay INSERT que serializar.
 *
 * Devuelve true si la ficha es un «Import deshecho» (el caller rechaza con `bookingRefsError({ kind: "import-undone" })`).
 * Una ficha que no aparece (borrada en el medio) da false: la FK del INSERT la rechaza como siempre.
 */
export async function lockAgendaKeysReadingImportUndone(
  tx: Tx,
  keys: AgendaLockKeys,
  patient: { tenantId: string; patientId: string | null | undefined },
): Promise<boolean> {
  if (!patient.patientId) {
    await lockAgendaKeysMany(tx, keys);
    return false;
  }
  const ordered = orderedAgendaLockKeys(keys);
  const rows = await tx.$queryRaw<{ archivedReason: string | null }[]>`
    WITH l AS (
      SELECT count(pg_advisory_xact_lock(hashtextextended(k, 0))) AS n
        FROM (SELECT k FROM unnest(${ordered}::text[]) WITH ORDINALITY u(k, o) ORDER BY o) s
    )
    SELECT p."archivedReason" FROM l
      LEFT JOIN LATERAL (
        SELECT "archivedReason" FROM "Patient"
         WHERE "id" = ${patient.patientId} AND "tenantId" = ${patient.tenantId} AND l.n >= 0
         ${isReadOnlyFor(patient.tenantId) ? Prisma.empty : Prisma.sql`FOR KEY SHARE`}
      ) p ON true`;
  return rows[0]?.archivedReason === "import_undo";
}

/**
 * CZ M33b: el mapeo del P0001 del trigger "Booking_reject_import_undone" → `{ kind: "import-undone" }`. Vive en
 * `lib/booking-import-undone.ts` (módulo hoja, para que el turnero público no arrastre este core) y se re-exporta acá para
 * los callers de siempre (`lib/bookings.ts`, el motor de Planes, [CZ-MIG7]).
 */
export { importUndoneDbRejection } from "@/lib/booking-import-undone";

/** Texto de cada rechazo de `validateBookingRefsInTx` (el mismo en create y batch). */
export function bookingRefsError(r: BookingRefsRejection): string {
  switch (r.kind) {
    case "foreign-patient":
      return "Paciente fuera del tenant.";
    case "import-undone":
      // CZ (§35.3, copy del contrato de CZ-MIG): el mismo texto para el rechazo de la app y para el P0001 del trigger de M33b.
      return "Ese paciente está en Archivados (importación deshecha). Restauralo antes de darle un turno.";
    case "foreign-practitioner":
      // IAM-4b: mismo texto para «de otro consultorio» y «no atiende acá»
      // (no se distingue sin otra lectura, y tampoco conviene: sin oráculo).
      return PRACTITIONER_NOT_BOOKABLE_ERROR;
    case "bad-service":
      return "Servicio inválido.";
    case "bad-location":
      return BAD_LOCATION_ERROR;
    case "basic":
      return BASIC_ACCESS_ERROR;
    case "service-disabled":
      return SERVICE_DISABLED_ERROR(r.serviceName);
    case "service-archived":
      return ARCHIVE_COPY.serviceArchived;
  }
}

/**
 * Datos de la fila nueva (`create` del upsert por `idempotencyKey`) del alta
 * simple y del batch. Una sola forma para los dos: antes eran dos literales
 * que había que mantener a mano.
 *
 * C4 (Planes): NUNCA escribe `programId`, `sessionId` ni `pricedByPlan` (el
 * único escritor del vínculo es el motor de planes, I8). Estado: con paciente
 * nace CONFIRMED; guest, PENDING (como siempre). `seriesId` solo en el batch.
 */
export function buildBookingCreateData(o: {
  tenantId: string;
  practitionerId: string;
  serviceId: string;
  scheduledFor: Date;
  durationMin: number;
  copagoCents: number | null;
  patientId?: string | null;
  guestName?: string | null;
  guestEmail?: string | null;
  guestPhone?: string | null;
  notes?: string | null;
  isOverbooked: boolean;
  locationId: string | null;
  /**
   * SR: sala ya resuelta y validada por el caller (`defaultRoomFor` +
   * `lockActiveRoomInTx`). Ausente/null = sin sala. Con sala, `locationId`
   * TIENE que ser explícito (SR-D6, CHECK `Booking_room_location_check` de M4):
   * el caller resuelve null → id de la sede principal ANTES de llamar.
   */
  roomId?: string | null;
  isTelemedicine: boolean;
  telemedicineUrl: string | null;
  title: string | null;
  description: string | null;
  idempotencyKey: string;
  seriesId?: string;
}): Prisma.BookingUncheckedCreateInput {
  if (o.roomId && !o.locationId) {
    // Error de programación, no de datos: sin esto el INSERT revienta con un
    // 23514 opaco del CHECK de M4 (y dentro de un batch, la tx entera).
    throw new Error("buildBookingCreateData: un turno con sala necesita la sede explícita (SR-D6)");
  }
  return {
    tenantId: o.tenantId,
    practitionerId: o.practitionerId,
    serviceId: o.serviceId,
    scheduledFor: o.scheduledFor,
    durationMin: o.durationMin,
    copagoCents: o.copagoCents,
    patientId: o.patientId,
    guestName: o.guestName,
    guestEmail: o.guestEmail,
    guestPhone: o.guestPhone,
    notes: o.notes,
    isOverbooked: o.isOverbooked,
    locationId: o.locationId,
    // Solo si viene: la forma de la fila sin sala queda idéntica a la de antes.
    ...(o.roomId ? { roomId: o.roomId } : {}),
    isTelemedicine: o.isTelemedicine,
    telemedicineUrl: o.telemedicineUrl,
    title: o.title,
    description: o.description,
    status: o.patientId ? "CONFIRMED" : "PENDING",
    ...(o.seriesId ? { seriesId: o.seriesId } : {}),
    idempotencyKey: o.idempotencyKey,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Planes · sincronía lado turno (S12, ES2b P2.1; C4, C3, C5 de PLANES.md).
//
// Por qué acá y no en cada write-path: el turno de un plan se toca desde el
// drawer (`updateBooking` → `applyBookingUpdateInTx`), Recepción
// (`markReceptionAction`) y, en P2.2, "este y los siguientes" (plans-move, que
// llama al core por fila). Si cada uno sincronizara la sesión a su manera,
// "Atendido" cerraría la sesión distinto que el drawer. Estas primitivas son
// la única versión; NUNCA toman `lockPlanPatient` (C2 (0): lo pide solo quien
// cambia la estructura del plan, y siempre primero) y nunca emiten: devuelven
// lo que el caller avisa después del commit.
//
// Orden de filas (C2 (3)): Booking → Session → TreatmentProgram. La sesión se
// escribe siempre DESPUÉS del UPDATE del turno (que ya lockeó la fila), o
// después de un `FOR UPDATE` explícito del turno en la reactivación.
// ─────────────────────────────────────────────────────────────────────────────

/** Estados que dejan al turno "activo" para su sesión (I2 / C4): todo menos CANCELLED y NO_SHOW. */
export function activeForSession(s: BookingStatus): boolean {
  return s !== "CANCELLED" && s !== "NO_SHOW";
}

/** Aviso post-commit de alta próxima (PROGRAM_NEARING_DISCHARGE). */
export type PlanDischarge = { programId: string; pending: number; totalLive: number };

/** Lo que la sincronía le devuelve al caller para avisar después del commit. */
export type PlanSyncResult = {
  /** Salió de COMPLETED pero la sesión tenía evolución (C4): quedó realizada. */
  sessionKeptDone: boolean;
  /** Quedan ≤ 1 sesiones vivas pendientes tras cerrar ésta. */
  discharge: PlanDischarge | null;
};

/**
 * "Sesión N" de los rechazos = el ORDINAL (M13: por fecha entre las vivas,
 * empate por `index`), no el `index` crudo. Una archivada no tiene ordinal: cae
 * al `index`. Solo corre en caminos de rechazo (dos lecturas chicas).
 */
export async function planSessionOrdinalInTx(tx: Tx, tenantId: string, sessionId: string): Promise<number> {
  const s = await tx.session.findFirst({
    where: { id: sessionId, program: { tenantId } },
    select: { index: true, programId: true },
  });
  if (!s) return 0;
  const all = await tx.session.findMany({
    where: { programId: s.programId, program: { tenantId } },
    select: { id: true, index: true, scheduledFor: true, archivedAt: true },
  });
  return planSessionOrdinal(all, sessionId) ?? s.index;
}

/**
 * ¿El turno tiene un cobro? Criterio canónico (`bookingHasMoney`, espejo de
 * `bookingHasPaymentWhere` y `cancelBookingsInTx`). El `Payment` de MP se lee
 * solo si las columnas del turno no alcanzan: la consulta extra la paga
 * únicamente un turno de plan que se cancela.
 */
async function planBookingHasMoneyInTx(
  tx: Tx,
  b: { id: string; paymentStatus: PricingBooking["paymentStatus"]; insurerPaidAt: Date | null; onlineDepositCents: number }
): Promise<boolean> {
  // T5 (TP-2g/TP-2i): la seña online cobrada cuenta como plata (escalar de `before`, 0 sentencias).
  const money = { paymentStatus: b.paymentStatus, insurerPaidAt: b.insurerPaidAt, onlineDepositCents: b.onlineDepositCents };
  if (bookingHasMoney({ ...money, payment: null })) return true;
  // `bookingId` es único y el turno ya se validó contra el tenant (el caller lo leyó con `tenantId`).
  const pay = await tx.payment.findUnique({ where: { bookingId: b.id }, select: { status: true } });
  return bookingHasMoney({ ...money, payment: pay });
}

/** Re-estampado de la reactivación (`null` = no se toca la plata). */
export type PlanReactivationStamp = { copagoCents: number | null; pricedByPlan: boolean };

export type PlanReactivationOutcome =
  | { kind: "ok"; stamp: PlanReactivationStamp | null }
  | { kind: "stale" }
  | { kind: "plan-session-not-pending"; ordinal: number };

/**
 * Reactivar un turno de plan (CANCELLED/NO_SHOW → activo; C4), ANTES de
 * escribirlo y con las filas lockeadas en el orden de C2 (3):
 *   1. `Booking FOR UPDATE` y re-chequeo de `updatedAt` (sin escribir: si
 *      cambió, `stale` y el caller no escribió nada);
 *   2. `Session FOR UPDATE` (+ estado del plan): la sesión tiene que estar
 *      viva y no realizada y el plan ACTIVE o PAUSED. Sin el lock, un cierre
 *      en Seguimiento concurrente dejaba un turno activo sobre una sesión
 *      realizada;
 *   3. si `pricedByPlan` y el turno está impago (C5 (a): `paymentStatus`
 *      UNPAID y sin plata), re-estampa la cuota de HOY de la sesión (un
 *      reprecio pudo cambiarla mientras estaba cancelado). Con cobro previo de
 *      la sesión (`priorPaidStamp`, PD-08: cobrado de verdad) va en $0, igual
 *      que el turno nuevo que estampa el motor: si no, la sesión se cobraba dos
 *      veces.
 *
 * Lo llaman `applyBookingUpdateInTx` (drawer, `setBookingStatus`) y Recepción
 * ("Deshacer Ausente"). Corre después de los locks de cupo y de sedes (C2
 * (1)-(2) → (3)). El P2002 del único parcial de sesión (I2) NO se ve acá: lo
 * tira el UPDATE y lo resuelve el caller (`resolveBookingUpdateUniqueViolation`).
 */
export async function lockPlanReactivationInTx(
  tx: Tx,
  o: { tenantId: string; bookingId: string; sessionId: string; expectedUpdatedAt: Date; pricedByPlan: boolean }
): Promise<PlanReactivationOutcome> {
  const bRows = await tx.$queryRaw<
    {
      updatedAt: Date;
      paymentStatus: PricingBooking["paymentStatus"];
      insurerPaidAt: Date | null;
      onlineDepositCents: number;
      payStatus: PricingBooking["paymentStatus"] | null;
    }[]
  >`
    SELECT b."updatedAt", b."paymentStatus"::text AS "paymentStatus", b."insurerPaidAt", b."onlineDepositCents",
      p.status::text AS "payStatus"
    FROM "Booking" b
    LEFT JOIN "Payment" p ON p."bookingId" = b.id
    WHERE b.id = ${o.bookingId} AND b."tenantId" = ${o.tenantId}
    FOR UPDATE OF b`;
  const b = bRows[0];
  if (!b || +b.updatedAt !== +o.expectedUpdatedAt) return { kind: "stale" };

  const sRows = await tx.$queryRaw<
    { completedAt: Date | null; archivedAt: Date | null; priceCents: number | null; programStatus: string; programArchivedAt: Date | null }[]
  >`
    SELECT s."completedAt", s."archivedAt", s."priceCents", tp.status::text AS "programStatus", tp."archivedAt" AS "programArchivedAt"
    FROM "Session" s
    JOIN "TreatmentProgram" tp ON tp.id = s."programId"
    WHERE s.id = ${o.sessionId} AND tp."tenantId" = ${o.tenantId}
    FOR UPDATE OF s`;
  const s = sRows[0];
  const pending =
    !!s &&
    s.completedAt == null &&
    s.archivedAt == null &&
    s.programArchivedAt == null &&
    (s.programStatus === "ACTIVE" || s.programStatus === "PAUSED");
  if (!pending) {
    return { kind: "plan-session-not-pending", ordinal: await planSessionOrdinalInTx(tx, o.tenantId, o.sessionId) };
  }

  if (!o.pricedByPlan) return { kind: "ok", stamp: null };
  const unpaid =
    b.paymentStatus === "UNPAID" &&
    !bookingHasMoney({
      paymentStatus: b.paymentStatus,
      insurerPaidAt: b.insurerPaidAt,
      // T5 (TP-2i): con seña online cobrada no se re-estampa la cuota (es plata de este turno).
      onlineDepositCents: b.onlineDepositCents,
      payment: b.payStatus ? { status: b.payStatus } : null,
    });
  if (!unpaid) return { kind: "ok", stamp: null };

  // Turnos previos de la sesión (cancelados/ausentes) para el cobro previo.
  const prev = await tx.booking.findMany({
    where: { tenantId: o.tenantId, sessionId: o.sessionId, id: { not: o.bookingId }, status: { in: ["CANCELLED", "NO_SHOW"] } },
    select: {
      id: true,
      status: true,
      paymentStatus: true,
      insurerPaidAt: true,
      copagoCents: true,
      pricedByPlan: true,
      scheduledFor: true,
      onlineDepositCents: true,
      payment: { select: { status: true } },
    },
  });
  const st = priorPaidStamp({ priceCents: s.priceCents }, prev);
  return { kind: "ok", stamp: { copagoCents: st.copagoCents, pricedByPlan: st.pricedByPlan } };
}

/** Datos del UPDATE del turno para el re-estampado (I8: nunca escribe `pricedByPlan=true`; ya lo era). */
export function planStampData(stamp: PlanReactivationStamp | null): Prisma.BookingUncheckedUpdateInput {
  if (!stamp) return {};
  return stamp.pricedByPlan
    ? { copagoCents: stamp.copagoCents }
    : { copagoCents: stamp.copagoCents, pricedByPlan: false };
}

/**
 * La sesión después de que el UPDATE del turno ya se escribió (Booking → Session):
 *   - write-through I3: con el turno activo movido o reactivado,
 *     `Session.scheduledFor` = turno (`where {id, program:{tenantId}}`);
 *   - entra a COMPLETED → `completeSessionInTx({source:'booking'})`: SOLO
 *     `completedAt`, sin ejercicios ni EVA, y no autocompleta (D22: S12b
 *     sugiere el alta). Si quedan ≤ 1 vivas pendientes, `discharge` para el
 *     aviso post-commit;
 *   - sale de COMPLETED → `reopenSessionIfUntouchedInTx`; con evolución la
 *     sesión queda realizada y `sessionKeptDone` lo avisa;
 *   - CANCELLED / NO_SHOW (desde un estado no COMPLETED): nada, la sesión queda
 *     "sin turno" con su cuota y su fecha planificada.
 * No gatea (el gate del turno ya corrió en el caller, C8): marcar "Atendido"
 * es administrativo y no escribe HC.
 */
export async function syncPlanSessionAfterBookingWriteInTx(
  tx: Tx,
  o: {
    tenantId: string;
    actorId: string | null;
    sessionId: string;
    beforeStatus: BookingStatus;
    finalStatus: BookingStatus;
    /** Instante al que se alinea la sesión (I3), o null si no corresponde. */
    writeThroughAt: Date | null;
    now: Date;
  }
): Promise<PlanSyncResult> {
  const out: PlanSyncResult = { sessionKeptDone: false, discharge: null };
  if (o.writeThroughAt) {
    // Una sola regla con la reprogramación del portal (PP RSC): ver `lib/plan-session-sync-internal.ts`.
    await writeThroughPlanSessionInTx(tx, { tenantId: o.tenantId, sessionId: o.sessionId, at: o.writeThroughAt });
  }
  if (o.beforeStatus !== "COMPLETED" && o.finalStatus === "COMPLETED") {
    const c = await completeSessionInTx(tx, {
      tenantId: o.tenantId,
      sessionId: o.sessionId,
      actorId: o.actorId,
      source: "booking",
      now: o.now,
    });
    if (c.claimed && c.programId) {
      const live = await tx.session.findMany({
        where: { programId: c.programId, archivedAt: null, program: { tenantId: o.tenantId } },
        select: { completedAt: true },
      });
      const pending = live.filter((s) => s.completedAt == null).length;
      if (pending <= 1) out.discharge = { programId: c.programId, pending, totalLive: live.length };
    }
  } else if (o.beforeStatus === "COMPLETED" && o.finalStatus !== "COMPLETED") {
    const r = await reopenSessionIfUntouchedInTx(tx, { tenantId: o.tenantId, sessionId: o.sessionId, now: o.now });
    out.sessionKeptDone = r.reason === "touched";
  }
  return out;
}

/**
 * P2002 de un UPDATE de turno, resuelto por los DATOS en una tx nueva (la que
 * falló quedó abortada; bajo RLS `meta.target` llega null, A1.1). Dos índices
 * únicos puede pisar una edición: el paciente-instante (de siempre) y, desde
 * M1, `Booking_session_active_key` (I2: un turno activo por sesión). Si la
 * sesión del turno ya tiene OTRO turno activo, es ése; si no, el de siempre.
 * El turno suelto paga una lectura solo en este camino de error.
 */
export async function resolveBookingUpdateUniqueViolation(
  tenantId: string,
  bookingId: string
): Promise<{ kind: "plan-session-taken"; ordinal: number } | { kind: "patient-slot" }> {
  return runWithRls(tenantId, async (tx) => {
    const b = await tx.booking.findFirst({ where: { id: bookingId, tenantId }, select: { sessionId: true } });
    if (!b?.sessionId) return { kind: "patient-slot" as const };
    const other = await tx.booking.findFirst({
      where: { tenantId, sessionId: b.sessionId, id: { not: bookingId }, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
      select: { id: true },
    });
    if (!other) return { kind: "patient-slot" as const };
    return { kind: "plan-session-taken" as const, ordinal: await planSessionOrdinalInTx(tx, tenantId, b.sessionId) };
  });
}

/**
 * PROGRAM_NEARING_DISCHARGE post-commit (C4: "Post-commit: … si quedan ≤ 1
 * vivas pendientes"). Va al profesional RESPONSABLE del plan (D17), que es
 * quien decide el alta; si el plan no tiene responsable, al actor. Antes solo
 * lo mandaba el cierre de Seguimiento, al actor: con "Atendido" en Recepción
 * le llegaba a la Secretaria. Abre su propia lectura (después del commit) y
 * nunca tira: el turno ya está escrito.
 */
export async function notifyPlanNearingDischarge(
  tenantId: string,
  d: PlanDischarge,
  fallbackUserId: string | null
): Promise<void> {
  try {
    const p = await runWithRls(tenantId, (tx) =>
      tx.treatmentProgram.findFirst({
        where: { id: d.programId, tenantId },
        select: {
          patientId: true,
          patient: { select: { firstName: true, lastName: true } },
          practitioner: { select: { userId: true, tenantId: true } },
        },
      })
    );
    if (!p) return;
    const owner = p.practitioner && p.practitioner.tenantId === tenantId ? p.practitioner.userId : null;
    const userId = owner ?? fallbackUserId;
    if (!userId) return;
    const name = `${p.patient.firstName} ${p.patient.lastName}`;
    await notify({
      tenantId,
      userId,
      kind: NotificationKind.PROGRAM_NEARING_DISCHARGE,
      title: d.pending === 0 ? `Plan completo · ${name}` : `Última sesión próxima · ${name}`,
      body:
        d.pending === 0
          ? `Completó las ${d.totalLive} sesiones. ¿Le das el alta?`
          : `Sesión ${d.totalLive} de ${d.totalLive} pendiente.`,
      link: `/pacientes/${p.patientId}`,
    });
  } catch (e) {
    logger.warn("plan.discharge_notify_failed", {
      tenantId,
      programId: d.programId,
      err: e instanceof Error ? e.message : String(e),
    });
  }
}

/**
 * ¿Qué ata el turno a su paciente y a la plata? Tres EXISTS en UNA sentencia: evolución (cualquier nota: viva, enmienda
 * o anulada), cobro online (las DOS columnas, `bookingId` e `imputedBookingId`, CF5 BK M26, más las asignaciones de un
 * pago del plan, PP M28) y cargo por ausencia (BC3). Solo booleanos: no devuelve nada de la HC.
 *
 * La comparten el re-vínculo de paciente (`applyBookingUpdateInTx`: las FK compuestas lo frenarían con 23503) y
 * archivar (`archiveBookingInTx`, lib/archived/booking.ts, D-ARC-2: plata y HC no se esconden en Archivados). Era la
 * misma sentencia copiada en `deleteBooking` y acá; BC4 la deja en un solo lugar.
 */
export async function bookingLinksInTx(
  tx: Tx,
  tenantId: string,
  bookingId: string
): Promise<{ note: boolean; charge: boolean; fee: boolean }> {
  const [links] = await tx.$queryRaw<{ note: boolean; charge: boolean; fee: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM "ClinicalNote" n WHERE n."tenantId" = ${tenantId} AND n."bookingId" = ${bookingId}) AS "note",
      (EXISTS (SELECT 1 FROM "OnlineCharge" c WHERE c."tenantId" = ${tenantId} AND (c."bookingId" = ${bookingId} OR c."imputedBookingId" = ${bookingId}))
       OR EXISTS (SELECT 1 FROM "OnlineChargeAllocation" a WHERE a."tenantId" = ${tenantId} AND a."bookingId" = ${bookingId})) AS "charge",
      EXISTS (SELECT 1 FROM "BookingFee" f WHERE f."tenantId" = ${tenantId} AND f."bookingId" = ${bookingId}) AS "fee"`;
  return links!;
}

// ─────────────────────────────────────────────────────────────────────────────
// Edición: el cuerpo de la tx de `updateBooking` (C8, S07c).
// ─────────────────────────────────────────────────────────────────────────────

/** Lo que la edición lee de la fila antes de decidir (y devuelve al caller para audit/notify/avisos). */
const UPDATE_BEFORE_SELECT = {
  id: true,
  patientId: true,
  status: true,
  scheduledFor: true,
  durationMin: true,
  practitionerId: true,
  serviceId: true,
  locationId: true,
  // SR: escalar (sin sentencia nueva). La sala vieja: si se cambia la sede y
  // no es de la nueva, el UPDATE la recalcula o la limpia (si no, 23503 por la
  // FK compuesta (roomId, locationId) de M4); y `prev.roomId` de los refs.
  roomId: true,
  isTelemedicine: true,
  service: { select: { id: true, durationMin: true, maxConcurrent: true, practitionerId: true } },
  updatedAt: true,
  // S07sb: regla de re-vínculo sin `clinical.read` (¿trae algo clínico?).
  title: true,
  description: true,
  notes: true,
  // INT-W3-H1: `userId` (y el `idempotencyKey` de abajo) marcan en el ref si el turno es «avisable» al paciente
  // (`patientNotifiable`), así el aviso de turno movido/cancelado no relee el turno y el consultorio fuera de la tx
  // cuando no hay a quién avisar. Misma sentencia (la relación ya se leía; el escalar no suma).
  patient: { select: { firstName: true, lastName: true, userId: true } },
  idempotencyKey: true,
  // S12 (C4/C5): vínculo y plata del turno de plan. Escalares a propósito: un
  // `select` de relación sumaría una sentencia a TODA edición (techo estricto
  // de `updateBooking` en tests/perf/compare.ts); lo demás se lee solo si el
  // turno es de un plan.
  programId: true,
  sessionId: true,
  pricedByPlan: true,
  paymentStatus: true,
  // CZ (ZA-5): medio y quién cobró (C-AS2) para `copagoCollectedByHand` en la pregunta de la multa. Escalares, 0
  // sentencias (techo ESTRICTO de `updateBooking`).
  copagoPaymentMethod: true,
  copagoCollectedById: true,
  insurerPaidAt: true,
  // T3-Z (B2): escalar, sin sentencia. Sin mover el turno de intervalo, el tope solo lo sigue marcando sobreturno si
  // YA lo era (ver `isOverbooked` más abajo).
  isOverbooked: true,
  // T5 (§25.8): Σ de señas PAID (la escribe solo el trigger de M18). Escalar, 0 sentencias: cancelar con seña devuelve
  // el aviso de reintegro (`depositRefundNotice`) sin leer `OnlineCharge`.
  onlineDepositCents: true,
  // BC3 (C-AUS1/C-AUS3, E13): la versión de la multa que rige es la que cubre `createdAt`, y «tarde» se mide contra el
  // pedido del paciente solo si fue para ESTE horario. Escalares: 0 sentencias (techo ESTRICTO de `updateBooking`).
  createdAt: true,
  patientCancelRequestedAt: true,
  patientReplyFor: true,
  // BC4 (C-ARC4 (d), ARC-BK): un turno archivado no se edita (escalar, 0 sentencias; techo ESTRICTO de `updateBooking`).
  archivedAt: true,
} satisfies Prisma.BookingSelect;

export type BookingUpdateBefore = Prisma.BookingGetPayload<{ select: typeof UPDATE_BEFORE_SELECT }>;

export type BookingUpdatePatch = z.output<typeof BookingUpdate>;

/** El patch que efectivamente se escribe (y se audita) después de `bookingFieldAccess`. */
export type BookingUpdateWritten = Omit<
  BookingUpdatePatch,
  "id" | "locationId" | "roomId" | "isTelemedicine" | "telemedicineUrl"
>;

/** Datos para los avisos forzables (el caller arma el nombre del profesional y la sugerencia, fuera de la tx). */
export type BookingUpdatePrompt = {
  before: BookingUpdateBefore;
  newWhen: Date;
  newDuration: number;
  cap: number | null;
  finalPatientId: string | null;
};

/**
 * Outcome de `applyBookingUpdateInTx`: la unión que `updateBooking` tenía
 * inline después de ES1 (S07k + S07sb), enumerada por símbolo (C8). S12 (P2.1)
 * solo AGREGA variantes: `plan-session-not-pending` (reactivar sin sesión
 * pendiente o con el plan fuera de ACTIVE/PAUSED), `plan-paid-cancel` (P6) y
 * `plan-patient-change` (I1). `plan-delete` no es de este core (no borra): lo
 * devuelve `deleteBooking` con el mismo nombre.
 *
 * Todo outcome que no es `ok` sale ANTES de cualquier escritura: un caller
 * multi-fila ("este y los siguientes") puede cortar y hacer rollback, o seguir,
 * sin dejar una fila a medias.
 *
 * `ok.plan` (S12): resultado de la sincronía con la sesión (null = turno
 * suelto) para los avisos post-commit (alta próxima, sesión que quedó realizada).
 *
 * `ok.refs` (enmienda Realtime): el turno movido/editado, para que el caller
 * llame `afterBookingsCommitted` DESPUÉS del commit (acá nunca se emite).
 * `ok.written` (S07sb): los campos que se escribieron después del filtrado de
 * `bookingFieldAccess`; es lo que va al audit.
 */
export type BookingUpdateTxOutcome =
  | { kind: "notfound" }
  | { kind: "stale" }
  | { kind: "basic" }
  | { kind: "foreign-patient" }
  // ZA-2 (b): el paciente NUEVO del turno es un «Import deshecho» (copy de `bookingRefsError`).
  | { kind: "import-undone" }
  | { kind: "clinical-relink" }
  | { kind: "patient-slot" }
  | ({ kind: "blocked"; reason: string | null } & BookingUpdatePrompt)
  | ({ kind: "out-of-hours" } & BookingUpdatePrompt)
  | { kind: "patient-overlap"; existingISO: string }
  | ({ kind: "conflict" } & BookingUpdatePrompt)
  // CF (§28, ADR-032): el profesional no tiene `allowParallelServices` y en el horario NUEVO ya atiende OTRO servicio
  // (`existingAt` = el inicio del primero que se pisa). Va después del cupo y antes del tope (brief CF A.5). Forzable
  // SOLO con `allowOtherService` (queda sobreturno). También con `capLocksHeld` (CF-D12: Planes toma cupo + día).
  // El nombre del servicio lo lee el caller (`otherServiceLabel`), fuera del camino que escribe.
  | ({ kind: "other-service"; otherServiceId: string; existingAt: Date } & BookingUpdatePrompt)
  // T3 (C-AS3): el intervalo AR del horario NUEVO ya tiene `used` turnos del profesional y el tope es
  // `intervalCap`. Solo si el turno cambia de intervalo o se reactiva (cambiar la duración no pregunta) y sin
  // `capLocksHeld` (Planes avisa sin bloquear). Forzable con `allowIntervalCap` (queda sobreturno).
  | ({ kind: "interval-cap"; used: number; intervalCap: IntervalCap; fromTime: string; toTime: string } & BookingUpdatePrompt)
  | { kind: "bad-location" }
  // SR (contrato literal de SR-C): la sala final está llena (profesionales
  // DISTINTOS ≥ capacity, SR-D1) o bloqueada (§17.5, `blocked`). Forzable con
  // `allowRoomConflict`, que NO es sobreturno (SR-D2). Copy: ROOM_BUSY_ERROR /
  // ROOM_BLOCKED_ERROR.
  | { kind: "room-busy"; roomName: string; used: number; capacity: number; blocked?: { reason: string | null } | null }
  // SR: la sala elegida no es de la sede final del turno, es de otro tenant,
  // está archivada o su sede lo está. Copy: BAD_ROOM_ERROR.
  | { kind: "bad-room" }
  | { kind: "plan-session-not-pending"; ordinal: number }
  | { kind: "plan-paid-cancel" }
  | { kind: "plan-patient-change" }
  | { kind: "clinical-note-patient"; clinical: boolean }
  // T5 (§25.8): el turno tiene cobros online (de su paciente; la FK compuesta lo frenaría con un 23503). Copy:
  // BOOKING_ONLINE_CHARGE_PATIENT_ERROR. No revela nada clínico: va igual para quien no ve HC.
  | { kind: "online-charge-patient" }
  // BC3 (§G-10): el turno tiene un cargo por ausencia (de su paciente; la FK compuesta `BookingFee_booking_tenant_patient_fkey`
  // lo frenaría con un 23503). Copy: `BOOKING_FEE_COPY.hasFeePatient`.
  | { kind: "fee-patient" }
  // BC3 (C-AUS3): cerrar el turno (Ausente o cancelar tarde) con una multa aplicable y sin decisión (o con una cotización
  // vieja): la pregunta, ANTES de escribir (molde `interval-cap`). El caller la reenvía con `force.fee`.
  | { kind: "fee-prompt"; prompt: FeePrompt }
  // BC3 (C-AUS7): reactivar un turno cuyo cargo se cobró a mano o por MP (`BOOKING_FEE_COPY.reactivateUncollectFirst`), o
  // con un cargo pendiente sin el permiso de perdonarlo (ZA-1, `BOOKING_FEE_COPY.reactivateForbidden`). `error` = el copy.
  | { kind: "fee-reactivate-blocked"; error: string }
  // IAM-4b: mover (o reactivar / cambiar de sede) un turno cuyo profesional ya
  // no es reservable (turno viejo de la Secretaria, profesional suspendido).
  // Copy: PRACTITIONER_NOT_BOOKABLE_ERROR. Editar notas o cancelar sigue
  // andando: no re-clasifica.
  | { kind: "practitioner-not-bookable" }
  // BC4 (C-ARC4 (d), ARC-BK): el turno está en Archivados (siempre CANCELLED, `Booking_archived_check`). Toda escritura
  // se rechaza ANTES de escribir: reactivarlo (o marcarlo atendido / ausente) daría 23514 (un 500), y editar notas, sede
  // u hora de algo que nadie ve en la agenda no tiene sentido. `reactivate` elige el copy: «Restaurá el turno desde
  // Archivados antes de reactivarlo» (`ARCHIVE_COPY.bookingRestoreFirst`) o «Este turno está en Archivados»
  // (`ARCHIVE_COPY.bookingArchived`).
  | { kind: "archived"; reactivate: boolean }
  | {
      kind: "ok";
      before: BookingUpdateBefore;
      updatedAt: Date;
      written: BookingUpdateWritten;
      refs: BookingChangeRef[];
      plan: PlanSyncResult | null;
      /**
       * SR: la sala que quedó escrita si la edición la cambió (undefined = no
       * se tocó; null = quedó sin sala). Para el audit del caller: `written`
       * no la trae porque la sala no es un campo del patch que se copie tal
       * cual (se recalcula, se valida y se limpia).
       */
      roomId?: string | null;
      /**
       * T3 (C-AS3): el turno quedó como 2.º+ de su intervalo NUEVO, bajo el tope (aviso informativo, sin
       * confirmar). Solo cuando se chequeó el tope (cambio de intervalo o reactivación, sin `capLocksHeld`).
       */
      intervalCapNotice?: { practitionerName: string; used: number; time: string; to?: string; intervalMin?: number };
      /** BC3: el cargo que esta edición creó o perdonó (para lo que va después del commit: mail y link, C-AUS8). */
      fee?: BookingFeeCommitted;
    };

/**
 * Edita/mueve/cambia el estado de UN turno dentro de la tx del caller (C8):
 * lookup por tenant → lock optimista → gate E1 → re-vínculo → guard del
 * paciente → lock de cupo (+ sala) + franjas/bloqueos (motor) → cupo → sede →
 * sala (validar + ocupación, SR) → update.
 *
 * Sala (corrida SR, enmienda C2 (1b): paciente → cupo → SALA → sedes → filas):
 *   - con la sala conocida de antemano (elegida o la que tenía) la clave va en
 *     la MISMA sentencia que el cupo (`lockCapacityAndRoomsMany`); la por
 *     defecto sale de las franjas, que se leen después del lock de cupo, y va
 *     en una segunda sentencia, solo si hay sala;
 *   - sin sala: cupo (+ hora, T3) en una sentencia, 0 statements nuevos (techo
 *     estricto de `updateBooking`); con sala, +2 (clave de sala y conteo; la
 *     validación de la sala reemplaza la de la sede por defecto);
 *   - `room-busy` sale último de los avisos (FORCE_PROMPT_ORDER) y se fuerza
 *     con `allowRoomConflict`, que no marca `isOverbooked` (SR-D2);
 *   - `capLocksHeld` (SR-D3) estampa la sala por defecto sin chequear ni
 *     tomar la clave de sala.
 *
 * Contrato Secretaria (E1, literal de C8): el gate `canOperateBooking(caps,
 * access)` y el filtrado de `bookingFieldAccess` viven ACÁ adentro, no solo en
 * el wrapper `updateBooking`. Así "mover", "este y los siguientes" y la
 * sincronía no lo saltean. Un campo no permitido se saca del patch ANTES del
 * write y del audit. El re-vínculo de paciente sin `clinical.read` sigue la
 * regla de S07sb.
 *
 * Errores:
 *   - P2002 (índice único parcial paciente+instante, una carrera que el guard
 *     del paciente no vio) ABORTA la tx de Postgres: se propaga y lo resuelve
 *     el caller, por los datos y en una tx nueva (`updateBooking` lo traduce a
 *     `patient-slot`). No se puede atrapar acá: la tx ya no admite queries;
 *   - P2025 del update con `updatedAt` en el where (alguien escribió entre la
 *     lectura y el update) → `stale`. No es un error de Postgres (el UPDATE
 *     matcheó 0 filas y Prisma lo informa), así que la tx sigue sana y no se
 *     escribió nada; un caller multi-fila decide si sigue o hace rollback.
 *
 * Tope por intervalo (T3, C-AS3, enmienda C2 (1c): paciente → cupo → HORA → sala → sedes → filas):
 *   - mover de horario o reactivar suma la clave de hora del inicio nuevo a la MISMA sentencia del cupo;
 *   - el conteo va plegado en la query del cupo (`countAgendaOccupancy`, 0 sentencias nuevas);
 *   - pregunta (`interval-cap`, forzable con `allowIntervalCap` = sobreturno) solo si cambia el intervalo AR o se
 *     reactiva; cambiar la duración no pregunta. 2.º+ turno bajo el tope → `ok.intervalCapNotice` (informativo).
 *
 * Otro servicio (CF, §28, ADR-032, enmienda C2 (1d): paciente → cupo → DÍA → hora → sala → sedes → filas):
 *   - la edición que cambia la ventana (mover, alargar/acortar) o reactiva suma las claves `kinesoft:pday:` de los
 *     días AR del horario NUEVO a la MISMA sentencia del cupo (siempre, no depende de la regla: ver
 *     `lib/booking-cap-lock.ts`); un cambio de solo sede no (la ventana no cambia);
 *   - la regla (`agendaRules[profesional].exclusiveService`) se lee DESPUÉS del lock, en la carga que ya corría;
 *   - el conteo va plegado en la query del cupo (`countAgendaOccupancy` con `exclusiveService`, 0 sentencias);
 *   - orden de los avisos: cupo → OTRO SERVICIO → tope → sala; forzable con `allowOtherService` (sobreturno);
 *   - con `capLocksHeld` se chequea igual (CF-D12): Planes ya tomó cupo + día en su superconjunto.
 *
 * `opts.capLocksHeld`: el caller ya tomó los locks de cupo de los días del
 * horario NUEVO (C2: "este y los siguientes" los toma todos ordenados antes
 * de llamar al core por fila); acá no se vuelven a pedir. Sin el flag, se
 * toman como siempre. Nunca toma `lockPlanPatient` (C2). T3: `capLocksHeld`
 * = «el caller ya tomó cupo Y hora»; los callers de Planes (superconjuntos de
 * `lib/plans-move-internal.ts`) NO toman la hora porque en Planes el tope es
 * solo aviso (`overIntervalCap`), así que con el flag el core tampoco chequea
 * el tope (ni pregunta, ni marca sobreturno por tope). CF (C2 (1d)):
 * `capLocksHeld` = «el caller ya tomó cupo y día (y hora, salvo Planes)»; la
 * regla de otro servicio SÍ se chequea (CF-D12).
 * `opts.now`: el "ahora" de la clasificación y del cupo (una reserva pública
 * impaga vencida deja de contar); el wrapper lo fija antes de abrir la tx.
 */
export async function applyBookingUpdateInTx(
  tx: Tx,
  actor: Actor,
  input: { patch: BookingUpdatePatch; expectedUpdatedAt?: string; force: ForceFlags },
  opts: { now: Date; capLocksHeld?: boolean }
): Promise<BookingUpdateTxOutcome> {
  const {
    id,
    locationId: patchLocationId,
    roomId: rawPatchRoomId,
    isTelemedicine: patchTele,
    telemedicineUrl: patchTeleUrl,
    ...patch
  } = input.patch;
  const { force } = input;
  const { now } = opts;

  const before = await tx.booking.findFirst({
    where: { id, tenantId: actor.tenantId },
    select: UPDATE_BEFORE_SELECT,
  });
  if (!before) return { kind: "notfound" };
  // PL-2f (PL-D7): sin el módulo `salas` las salas «duermen». Elegir una sala DISTINTA de la que el turno ya tiene
  // → 403 (antes de escribir nada). Reenviar la que ya tenía (el drawer la manda al guardar notas) se toma como
  // «no tocar»: el turno la conserva, sin validarla ni chequear ocupación. Con el plan viene del Actor: sin query.
  const roomsOn = roomsEnabled(actor.entitlements);
  let patchRoomId = rawPatchRoomId;
  if (!roomsOn && typeof patchRoomId === "string") {
    if (patchRoomId !== before.roomId) throw new ForbiddenError(MODULE_DENIED_COPY.salas);
    patchRoomId = undefined;
  }
  // Optimistic concurrency (AUDIT §5.7): reject if the row changed since the
  // client (e.g. the BookingDrawer) loaded it — prevents acting on a stale view.
  if (input.expectedUpdatedAt && +before.updatedAt !== +new Date(input.expectedUpdatedAt)) {
    return { kind: "stale" };
  }
  // E1 (S07sb, contrato Secretaria de C8): operar = full ||
  // `agenda.operateAll`. Acceso básico sin operateAll (PRACTITIONER ajeno,
  // BILLING) = solo ver: ni estado, ni reprogramar, ni notas.
  const caps = lazyCapsInTx(tx, actor);
  // BC2 (C-HCR9): quién escribe el texto del turno (`bookingTextWritableInTx`) se averigua SOLO si el patch trae
  // título, descripción o notas: mover, cambiar estado o sede no lo necesitan (techo ESTRICTO de `updateBooking`, 0
  // sentencias nuevas), y sin texto en el patch `writableFields` no tiene nada que sacar. El profesional del turno
  // no cambia en una edición (no está en `BookingUpdate`); el custodio es por paciente: el re-vínculo re-pregunta.
  const touchesText = patch.title !== undefined || patch.description !== undefined || patch.notes !== undefined;
  const textWriterFor = (patientId: string | null) => async () =>
    touchesText && !!patientId && bookingTextWritableInTx(tx, actor, { patientId, practitionerId: before.practitionerId });
  const gate = await bookingGateInTx(tx, actor, before.patientId, caps, textWriterFor(before.patientId));
  if (!gate.canOperate) return { kind: "basic" };
  // BC4 (C-ARC4 (d), [ARC-BK6]): después del gate (quien no opera el turno ve «acceso básico», como siempre) y antes de
  // cualquier lectura o escritura más. Se restaura desde Archivados (queda CANCELLED) y recién ahí se reactiva.
  if (before.archivedAt) {
    return { kind: "archived", reactivate: patch.status !== undefined && patch.status !== "CANCELLED" };
  }
  // Tenant-scope + access check on the re-bound patient (`undefined` = leave
  // alone) — atomic with the update. S07sb: el destino pasa por el MISMO
  // gate (no `hasFullAccess`): la Secretaria asigna paciente a un guest.
  const patientChanged = patch.patientId !== undefined && patch.patientId !== before.patientId;
  // S12 (I1): un turno de plan es del paciente del plan. La FK compuesta
  // `Booking_plan_patient_fkey` lo frena igual, pero con un 500; acá, mensaje.
  const isPlan = before.programId != null && before.sessionId != null;
  if (isPlan && patientChanged) return { kind: "plan-patient-change" };
  let fields = gate.fields;
  if (patientChanged) {
    // EV2 (C-EV2-7, brief §0 R1): una evolución colgada del turno es del paciente del turno; la FK compuesta
    // `ClinicalNote_booking_tenant_patient_fkey` frenaría el re-vínculo con un 23503 (500). Se chequea SOLO en esta
    // rama (cambio de un paciente a otro): el camino normal de `updateBooking*` no suma sentencias (techo STRICT de
    // tests/perf/compare.ts). Un guest no puede tener evolución (la nota exige paciente): guest → paciente no mira.
    // Cualquier nota cuenta (viva, enmienda o anulada): la FK no distingue.
    //
    // T5 (§25.8): lo mismo con un cobro online (`OnlineCharge_booking_tenant_patient_fkey`: el cobro es del paciente de
    // ESE turno y nunca se borra). Se pliega a la MISMA sentencia (dos EXISTS): +0 sentencias en esta rama. Un guest no
    // puede tener cobros (exigen paciente).
    //
    // CF5 BK (M26): las DOS columnas, no el turno efectivo. La FK compuesta nueva de M26
    // (`OnlineCharge_imputed_booking_tenant_patient_fkey`: imputedBookingId, tenantId, patientId) también es RESTRICT:
    // un cobro imputado A este turno lo ata a su paciente, y uno imputado a OTRO turno sigue atándolo por `bookingId`.
    // Antes el destino seguía hasta el UPDATE y lo frenaba la FK (23503 → P2003 atrapado afuera, con +8 sentencias y la
    // tx perdida); el predicado efectivo dejaría pasar el origen. Misma sentencia: +0.
    //
    // PP (H-MIG2-2 / H-PPA-1, M28): la asignación del pago del plan (`OnlineChargeAllocation`) tiene la FK compuesta
    // (bookingId, tenantId, patientId) RESTRICT. Un turno que se sacó del plan conserva sus asignaciones (vivas o
    // revertidas: nunca se borran) y el UPDATE de paciente daría 23503 → 500. Es plata del paciente: mismo «tiene cobro
    // online», plegado a la MISMA sentencia (+0).
    //
    // BC3 (§G-10, AUS-MIG-H9): un cargo por ausencia (vivo o perdonado: nunca se borra) es del paciente del turno (FK
    // compuesta `BookingFee_booking_tenant_patient_fkey`, RESTRICT): tercer EXISTS de la MISMA sentencia (+0).
    if (before.patientId != null) {
      const links = await bookingLinksInTx(tx, actor.tenantId, id);
      // EV2-Z a1: `clinical` viaja para que el action no le revele a quien no ve HC (Secretaria) que el turno tiene
      // evolución: sin clínico recibe el copy genérico de «datos clínicos» (CLINICAL_RELINK_ERROR).
      if (links.note) return { kind: "clinical-note-patient", clinical: gate.clinical };
      if (links.charge) return { kind: "online-charge-patient" };
      if (links.fee) return { kind: "fee-patient" };
    }
    // ZA-2 (b) (cierre de BC1): + `archivedReason` en la MISMA lectura (0 sentencias): la UI esconde los archivados,
    // pero la action aceptaba cualquier paciente del consultorio y el turno quedaba sobre un «Import deshecho». Sin lock
    // a propósito: acá todavía no se tomaron las claves de agenda (van más abajo) y un `FOR KEY SHARE` antes de ellas
    // abriría un ciclo posible con el deshacer (ficha → agenda vs. agenda → ficha de otro alta). Queda la ventana de ms
    // de un deshacer que archive Y cierre entre esta lectura y el UPDATE (residuo de ZA-2, en hallazgos ZF1).
    const owned = await tx.patient.findFirst({
      where: { id: patch.patientId, tenantId: actor.tenantId },
      select: { id: true, archivedReason: true },
    });
    if (!owned) return { kind: "foreign-patient" };
    if (owned.archivedReason === "import_undo") return { kind: "import-undone" };
    const target = await bookingGateInTx(tx, actor, owned.id, caps, textWriterFor(owned.id));
    if (!target.canOperate) return { kind: "basic" };
    // Sin `clinical.read`: guest → paciente sí; paciente → paciente solo si
    // el turno no trae nada clínico (lo arrastraría a otra HC sin verlo).
    // BC2 (ZA-5, C-HCR9): lo mismo para un clínico que NO escribe ese texto (el Titular, el a cargo o un colega con
    // datos `full` sobre el turno de otro profesional): el texto es del profesional del turno (o su custodio) y al
    // re-vincularlo pasaría a la HC de otro paciente (y lo leería quien tenga el AUTHOR de ese profesional sobre el
    // destino). +1 sentencia SOLO en esta rama (re-vínculo con texto de un turno ajeno); el techo de mover no cambia.
    if (
      before.patientId &&
      hasClinicalText(before) &&
      !(gate.clinical &&
        (await bookingTextWritableInTx(tx, actor, { patientId: before.patientId, practitionerId: before.practitionerId })))
    ) {
      return { kind: "clinical-relink" };
    }
    // Escribible solo si lo es antes Y después del re-vínculo: la nota de
    // un guest (del staff) pasa a ser de un paciente (clínica).
    fields = intersectFields(gate.fields, target.fields);
  }
  // Lo que el actor no lee no se escribe ni se audita (E1).
  const written = writableFields(patch, fields);

  // Parity with createBooking (A2a-S06). Before, only a slot MOVE re-checked
  // capacity: lengthening the turno or reactivating a CANCELLED one over a
  // full cupo went through silently, and the patient's own overlap was never
  // looked at on edit.
  const newWhen = patch.scheduledFor ?? before.scheduledFor;
  const newDuration = patch.durationMin ?? before.durationMin;
  const end = new Date(newWhen.getTime() + newDuration * 60_000);
  // Guest (nace PENDING) al que se le asigna paciente → CONFIRMED, paridad con
  // createBooking con paciente (revisión A2). Antes quedaba PENDING/UNPAID
  // con paciente: idéntico a una reserva pública, "vencía" a los 30 min y
  // liberaba el cupo. Solo si el patch no pide otro estado.
  const promoteGuest =
    before.patientId == null && patch.patientId != null && (patch.status ?? before.status) === "PENDING";
  const finalStatus = promoteGuest ? "CONFIRMED" : (patch.status ?? before.status);
  const finalPatientId = patch.patientId ?? before.patientId;
  const slotChanged = patch.scheduledFor != null && +patch.scheduledFor !== +before.scheduledFor;
  // FX1b (SV): las estampas de Recepción (`arrivedAt`, `calledAt`,
  // `attendingAt`) son de ESE día. Un turno «llamado» o «en sala» movido a
  // mañana seguía con las estampas de hoy: mañana aparecía en la Sala de
  // Espera como si el paciente ya hubiera llegado (y avisaba «llamado» con la
  // hora de ayer). Cambiar de día AR (`toARDateKey`, nunca el día del host:
  // un 22:30 AR es otro día en UTC) las limpia; mover dentro del mismo día no
  // las toca (el paciente sigue en la sala, solo cambió el horario).
  // Cancelar / Ausente NO las limpian: el estado gana en Recepción
  // (`receptionStateOf`: cancelado/ausente antes que cualquier estampa) y
  // «Deshacer» vuelve al estado previo con sus estampas.
  const dayChanged = slotChanged && toARDateKey(newWhen) !== toARDateKey(before.scheduledFor);
  const durationChanged = patch.durationMin != null && patch.durationMin !== before.durationMin;
  const reactivating = before.status === "CANCELLED" && finalStatus !== "CANCELLED";
  const windowChanged = slotChanged || durationChanged || reactivating;
  const locationChanged = patchLocationId !== undefined && patchLocationId !== before.locationId;
  /**
   * ZF1 (hallazgo M1 de ZA): cambia el paciente sin cambiar la ventana. Corre la regla de otro servicio con el paciente
   * final (y toma el `pday`); con `windowChanged` ya corre en el conteo de siempre. Un turno cancelado no retiene cupo:
   * el bloque de abajo es `finalStatus !== "CANCELLED"`.
   */
  const patientOtherService = patientChanged && !windowChanged;
  const dayKeys = () =>
    practitionerDayKeysForWindow({ tenantId: actor.tenantId, practitionerId: before.practitionerId, start: newWhen, end });

  // ── SR: sala final del turno ──────────────────────────────────────────────
  // Tres fuentes (lib/validation.ts `bookingRoomId`):
  //   - elegida (`roomPinned`, un id): esa, validada contra la sede FINAL. Elegir
  //     sala nunca cambia la sede: sin `locationId` en el patch, la sede queda la
  //     que tenía (no se recalcula la de la franja), y una sala de otra sede es
  //     `bad-room`;
  //   - "Sin sala" (null): ninguna, sin chequeos;
  //   - por defecto (ausente): si se mueve el horario o cambia la sede, la de la
  //     franja que contiene el turno en la sede final (`defaultRoomFor`, SR1a);
  //     si no, la que ya tenía (`before.roomId`).
  // Por qué recalcular al mover: la sala sale de la franja (SR §17.1). Un turno
  // movido de las 10 (Consultorio 1) a las 16 (Gimnasio) que se quedara en el
  // Consultorio 1 ocuparía una sala que a esa hora es de otro profesional. Y al
  // cambiar de sede, la sala vieja no puede quedar: la FK compuesta
  // (roomId, locationId) de M4 revienta con 23503 (contrato de SR0).
  const roomPinned = typeof patchRoomId === "string";
  // PL-2f: sin salas, mover el horario NO recalcula la sala (la de la franja da null: el turno perdería la suya
  // dormida); solo un cambio de sede la saca, porque la FK compuesta (roomId, locationId) no admite la vieja.
  const roomDefaulted = patchRoomId === undefined && ((roomsOn && slotChanged) || locationChanged);
  /** Sala que va a quedar en la fila (provisional: la por defecto se decide después de cargar las franjas). */
  let targetRoomId: string | null = patchRoomId !== undefined ? patchRoomId : before.roomId;
  /** ¿El UPDATE escribe `roomId`? (solo si cambia: sin sala, la sentencia queda idéntica a la de antes). */
  // El drawer reenvía la sala que ya tenía al guardar notas: misma sala, misma
  // sede → nada que validar ni escribir (la fila ya cumple las FKs).
  let roomTouched =
    roomDefaulted || (patchRoomId !== undefined && !(patchRoomId === before.roomId && !locationChanged));
  // SR-D1/D2/D3: la ocupación se chequea en el alta/edición suelta con sala, no
  // en un turno cancelado, no con `capLocksHeld` (Planes, "este y los
  // siguientes": estampan sin chequear ni tomar la clave de sala) y no si el
  // usuario ya confirmó "Asignar igual" (`allowRoomConflict`).
  // PL-2f: sin salas no hay ocupación que chequear (ni clave de sala que tomar): la sala dormida que el turno
  // conserva no choca con nada.
  const roomCheckable = roomsOn && finalStatus !== "CANCELLED" && !opts.capLocksHeld && !force.allowRoomConflict;
  /** Ya se tomó la clave de sala de la ventana nueva (fusionada con el cupo o sola). */
  let roomKeyHeld = false;
  /** La sala validada (`lockActiveRoomInTx`) con su capacidad y nombre, para el conteo. */
  let roomRow: { id: string; capacity: number; name: string; locationId: string } | null = null;
  let avail: Awaited<ReturnType<typeof loadInstantAvailability>> | null = null;
  const roomKeys = (roomId: string) => roomKeysForWindow({ tenantId: actor.tenantId, roomId, start: newWhen, end });

  // S12 (C4, P6): cancelar un turno de plan con cobro deja la plata colgada de
  // una sesión "sin turno"; se reprograma. Ausente con cobro SÍ se permite (la
  // sesión queda "con cobro previo" y su próximo turno va en $0, C5).
  if (
    isPlan &&
    finalStatus === "CANCELLED" &&
    before.status !== "CANCELLED" &&
    (await planBookingHasMoneyInTx(tx, before))
  ) {
    return { kind: "plan-paid-cancel" };
  }
  // S12 (C4): reactivar = volver a ocupar la sesión (inactivo → activo para I2).
  // Distinto de `reactivating` (solo CANCELLED: un NO_SHOW ya retenía el cupo).
  const planReactivating = isPlan && !activeForSession(before.status) && activeForSession(finalStatus);

  // B3.1: lo que la edición escribe además del patch. `undefined` = no se toca.
  let newLocationId: string | null | undefined = undefined;
  let isOverbooked: boolean | undefined = undefined;
  let cap: number | null = before.service.maxConcurrent;
  /**
   * T3 (C-AS3): tope por intervalo efectivo del profesional (del loader, 0 sentencias). null = sin tope, o
   * `capLocksHeld` (Planes, «este y los siguientes»): ahí el tope es SOLO aviso (`overIntervalCap` del motor de
   * planes, precedente SR-D3) y el caller no tomó la clave de hora, así que el core no lo chequea.
   */
  let icap: IntervalCap | null = null;
  /** T3: aviso informativo del 2.º+ turno del intervalo nuevo (el nombre se lee recién después del UPDATE). */
  let intervalNotice: { used: number; time: string; to: string; intervalMin: number } | null = null;

  /** CF4 ZF1 (ZA-1): la reserva vencida del paciente en el instante nuevo, a liberar justo antes del UPDATE. */
  let lapsedHold: LapsedHoldCandidate | null = null;
  if (finalStatus !== "CANCELLED") {
    const pat =
      finalPatientId && (windowChanged || patientChanged)
        ? await checkPatientOverlap(tx, {
            tenantId: actor.tenantId,
            patientId: finalPatientId,
            start: newWhen,
            end,
            excludeId: id,
          })
        : null;
    if (pat?.sameInstant) return { kind: "patient-slot" };
    lapsedHold = pat?.lapsedAtInstant ?? null;

    // B3.1: franjas y bloqueos (motor), solo si cambia el horario o la sede
    // — editar notas de un turno ya cargado fuera de horario no re-pregunta.
    // Reactivar un CANCELLED también re-pregunta (p. ej. lo canceló un
    // candado de día). Sede de la clasificación: la elegida; si se mueve de
    // horario sin elegir, cualquiera (y se recalcula la de por defecto); si
    // no, la que ya tenía.
    let blocked = false;
    if (windowChanged || locationChanged) {
      // Integrador final de B-pre: el lock de cupo de los días del horario
      // NUEVO se toma ANTES de cargar franjas/bloqueos (antes se tomaba recién
      // para contar el cupo): así la carga de bloqueos de abajo ya ve un
      // `applyDayLock` commiteado en el medio, que toma el mismo lock (ver
      // `liveBlocksInTx`). También con solo cambio de sede: un bloqueo de la
      // sede nueva entra por el mismo camino. Mismo orden de locks: cupo →
      // sedes (`lockActiveLocation` más abajo). Con `capLocksHeld` el caller
      // ya los tomó (ordenados, C2).
      if (!opts.capLocksHeld) {
        const capWindow = {
          tenantId: actor.tenantId,
          practitionerId: before.practitionerId,
          serviceId: before.serviceId,
          start: newWhen,
          end,
        };
        // T3 (C-AS3, enmienda C2 (1c)): la HORA AR del inicio nuevo, en la MISMA sentencia que el cupo (cupo →
        // hora → sala), cuando el turno puede sumar un inicio a un intervalo: se mueve de horario o se reactiva.
        // Cambiar solo la duración o la sede no suma inicios (el tope cuenta inicios, no solapes). La clave no
        // depende de la config del tope (la hora contiene a cualquier intervalo de 15/30/60), así que se toma
        // aunque el profesional no tenga tope: un tope prendido en el medio no deja una ventana sin lock.
        const hour =
          slotChanged || reactivating
            ? [hourKeyForStart({ tenantId: actor.tenantId, practitionerId: before.practitionerId, start: newWhen })]
            : [];
        // CF (enmienda C2 (1d)): el DÍA del profesional de la ventana nueva, entre el cupo y la hora, en la misma
        // sentencia. La clave de cupo lleva el servicio y la de hora solo el inicio, así que sin ésta una edición
        // y un alta de OTRO servicio que se pisan leían «0 de otro servicio» y entraban las dos. Solo si cambia la
        // ventana o se reactiva (un cambio de solo sede no suma ocupación a ningún instante), o si cambia el paciente
        // (ZF1: el turno pasa a ser de OTRA persona sobre la misma ventana; ver `patientOtherService`).
        const pday = windowChanged || patientOtherService ? dayKeys() : [];
        // CF6a CZP (C-CZP1, ZA-1 de CZ): al REACTIVAR un CANCELLED, la MISMA sentencia de las claves relee la ficha `FOR KEY
        // SHARE` y su motivo de archivo (`lockAgendaKeysReadingImportUndone`, 0 sentencias nuevas). Antes nadie miraba si
        // la ficha era un «Import deshecho»: el trigger de M33b sale si el paciente no cambia, así que reabrir el turno
        // pasaba (M36 lo frena ahora en la base con un P0001, que deja la tx perdida). Con la relectura la app rechaza
        // antes de cualquier escritura, y un tramo del deshacer en vuelo (ficha `FOR UPDATE`) se espera y se relee. Solo
        // al reactivar un CANCELLED (D-CF6-A6): es el único caso de este bloque que reabre un turno, y mover o alargar
        // uno activo no cambia nada respecto de la ficha (el barrido del deshacer ya lo vio). NO_SHOW → activo no pasa
        // por acá (no cambia la ventana: queda en el trigger de M36, mapeado por `importUndoneDbRejection`), igual que
        // Planes con `capLocksHeld`. El orden C2 no cambia: el `LATERAL` corre después de tomar todas las claves.
        const undonePatient = { tenantId: actor.tenantId, patientId: reactivating ? finalPatientId : null };
        let importUndone: boolean;
        if (roomCheckable && !roomDefaulted && targetRoomId) {
          // SR, enmienda C2 (1b): la sala ya se conoce (elegida o la que tenía)
          // → cupo, día, hora y sala en UNA sentencia (cupo → día → hora → sala
          // → sedes → filas). Misma cantidad de statements que el lock de cupo solo.
          importUndone = await lockAgendaKeysReadingImportUndone(
            tx,
            { cap: capacityKeysForWindow(capWindow), pday, hour, rooms: roomKeys(targetRoomId) },
            undonePatient,
          );
          roomKeyHeld = true;
        } else {
          // Sin sala (o la por defecto, que sale de las franjas que se cargan
          // DESPUÉS de este lock): cupo + día + hora, 0 statements nuevos.
          importUndone = await lockAgendaKeysReadingImportUndone(
            tx,
            { cap: capacityKeysForWindow(capWindow), pday, hour },
            undonePatient,
          );
        }
        if (importUndone) return { kind: "import-undone" };
      }
      const rule = await practitionerServiceRule(tx, actor.tenantId, before.practitionerId, before.service);
      cap = rule.cap;
      avail = await loadInstantAvailability(tx, {
        tenantId: actor.tenantId,
        practitionerId: before.practitionerId,
        serviceId: before.serviceId,
        start: newWhen,
        end,
      });
      // IAM-4b: el loader solo arma plantilla para profesionales reservables
      // (`bookablePractitionerWhere`), así que «sin plantilla para este id» =
      // no atiende en este consultorio. Sin sentencia nueva: es la carga que
      // ya corría. Sin esto el turno se movía por el horario de fallback y,
      // con «Cargar igual», a cualquier hora.
      if (!avail.templates.some((t) => t.practitionerId === before.practitionerId)) {
        return { kind: "practitioner-not-bookable" };
      }
      // T3: la config del tope se lee DESPUÉS del lock (en la carga que ya corría): un cambio de config commiteado
      // en el medio ya se ve. Con `capLocksHeld` no se chequea (ver `icap`).
      if (!opts.capLocksHeld) icap = avail.intervalCaps[before.practitionerId] ?? null;
      const cls = classifyForWrite(avail, {
        when: newWhen,
        durationMin: newDuration,
        practitionerId: before.practitionerId,
        serviceId: before.serviceId,
        // SR: con sala elegida la sede no se recalcula (ver arriba): se
        // clasifica en la que va a quedar.
        locationId: patchLocationId ?? (slotChanged && !roomPinned ? null : before.locationId),
        cap,
        now,
        excludeBookingId: id,
      });
      const prompt = { before, newWhen, newDuration, cap, finalPatientId };
      if (cls.blocked && !force.allowBlocked) {
        return { kind: "blocked", reason: cls.blockReason, ...prompt };
      }
      if (cls.outOfHours && !force.allowOutOfHours) return { kind: "out-of-hours", ...prompt };
      blocked = cls.blocked;
      if (patchLocationId === undefined && slotChanged && !roomPinned) {
        newLocationId = defaultLocationFor(avail, before.practitionerId, newWhen, newDuration);
      }
      if (roomDefaulted) {
        // Sede final (la elegida, la por defecto recién calculada o la que
        // tenía); null = la principal, que `defaultRoomFor` ya resuelve.
        const roomLoc = patchLocationId ?? (newLocationId !== undefined ? newLocationId : before.locationId);
        targetRoomId = defaultRoomFor(avail, before.practitionerId, newWhen, newDuration, roomLoc);
        if (targetRoomId && roomCheckable && !opts.capLocksHeld) {
          // La sala por defecto depende de las franjas, que se leen DESPUÉS del
          // lock de cupo (así ven un `applyDayLock` commiteado en el medio). Por
          // eso acá no se puede fusionar: la clave de sala va en una segunda
          // sentencia, recién ahora y solo si hay sala. El orden global sigue
          // siendo C2 (1b) (todo el cupo de esta tx ya está tomado, las sedes
          // todavía no), así que no hay ciclo posible con el alta, que las toma
          // fusionadas. Los +2 statements con sala se mantienen porque la
          // validación de la sala reemplaza a la de la sede (ver abajo).
          await lockCapacityAndRoomsMany(tx, [], roomKeys(targetRoomId));
          roomKeyHeld = true;
        }
      }
    }
    /** ZF1: cambio de paciente sin cambio de ventana ni de sede: el bloque de arriba no corrió, falta el día. */
    const pdayOnly = patientOtherService && !locationChanged && !opts.capLocksHeld;
    if (roomCheckable && !roomKeyHeld && targetRoomId && targetRoomId !== before.roomId) {
      // Solo cambia la sala (mismo horario, misma sede): el cupo no se mueve,
      // así que solo la clave de sala (C2 (1b): sigue antes de las sedes).
      // ZF1: si además cambia el paciente, el día va en la MISMA sentencia, antes de la sala (C2 (1d)).
      if (pdayOnly) await lockAgendaKeysMany(tx, { pday: dayKeys(), rooms: roomKeys(targetRoomId) });
      else await lockCapacityAndRoomsMany(tx, [], roomKeys(targetRoomId));
      roomKeyHeld = true;
    } else if (pdayOnly) {
      // ZF1: solo el día del profesional, sin cupo ni hora: el turno no se mueve, así que no suma ocupación al cupo de
      // su servicio ni un inicio al intervalo (no hay nada que serializar ahí). El orden C2 se respeta igual: esta tx
      // no toma cupo después (cupo → día → hora → sala), y el día alcanza para ordenarse con un alta o una edición de
      // otro servicio, que lo toman en su misma sentencia.
      await lockAgendaKeysMany(tx, { pday: dayKeys() });
    }

    if (pat?.overlapISO && !force.allowPatientOverlap) {
      return { kind: "patient-overlap", existingISO: pat.overlapISO };
    }
    let capacityReached = false;
    let otherBusy = false;
    let intervalFull = false;
    let intervalMoved = false;
    if (windowChanged) {
      // CF: la regla sale de la carga post-lock (`avail`, ya cargada: `windowChanged` entra al bloque de arriba), así
      // que prender/apagar «Atiende servicios distintos a la vez» commiteado en el medio ya se ve. El loader arma una
      // entrada por profesional con plantilla (la ausencia ya salió como `practitioner-not-bookable`); el `?? true`
      // es el default de M20 por si eso cambiara. Con `capLocksHeld` también (CF-D12).
      const exclusiveService = avail?.agendaRules[before.practitionerId]?.exclusiveService ?? true;
      // B3.1 (TOCTOU): el lock de cupo de los días del horario NUEVO ya se
      // tomó arriba (antes de clasificar); el conteo y el update van en este
      // mismo tx. T3: con tope, la MISMA sentencia cuenta también los inicios
      // del intervalo (`countAgendaOccupancy`); sin tope es la query de siempre.
      const occ = await countAgendaOccupancy(tx, {
        tenantId: actor.tenantId,
        practitionerId: before.practitionerId,
        serviceId: before.serviceId,
        start: newWhen,
        end,
        now,
        excludeId: id,
        cap: icap,
        exclusiveService,
        patientId: finalPatientId,
      });
      capacityReached = overlapBlocks(occ.overlap, cap);
      if (capacityReached && !force.allowOverbooking) {
        return { kind: "conflict", before, newWhen, newDuration, cap, finalPatientId };
      }
      // CF: cupo → OTRO SERVICIO → tope → sala (brief CF A.5). Flag propio: aceptar el cupo del servicio
      // (`allowOverbooking`) no tapa en silencio que el profesional ya atiende otra cosa a esa hora.
      const other = occ.otherService.first;
      otherBusy = occ.otherService.count > 0;
      if (other && !force.allowOtherService) {
        return {
          kind: "other-service",
          otherServiceId: other.serviceId,
          existingAt: other.scheduledFor,
          before,
          newWhen,
          newDuration,
          cap,
          finalPatientId,
        };
      }
      // T3 (C-AS3): orden de los avisos = cupo → TOPE → (paciente, ya arriba en la edición) → sala. Se PREGUNTA
      // solo si el turno cambia de intervalo AR o se reactiva: alargarlo o moverlo dentro del mismo intervalo no
      // le suma un inicio a nadie. `intervalFull` igual se calcula siempre que hay conteo, para que `isOverbooked`
      // no se pierda: un sobreturno por tope al que se le cambia la duración sigue pasado del tope (sus
      // compañeros de intervalo, sin contarlo a él, ya llenan el tope).
      const v = intervalCapVerdict(occ.intervalStarts, icap, newWhen);
      if (v) {
        intervalFull = v.state === "full";
        intervalMoved =
          reactivating ||
          (slotChanged && arIntervalKeyOf(newWhen, v.cap.intervalMin) !== arIntervalKeyOf(before.scheduledFor, v.cap.intervalMin));
        if (intervalMoved && intervalFull && !force.allowIntervalCap) {
          return {
            kind: "interval-cap",
            used: v.used,
            intervalCap: v.cap,
            fromTime: v.fromTime,
            toTime: v.toTime,
            before,
            newWhen,
            newDuration,
            cap,
            finalPatientId,
          };
        }
        if (intervalMoved && v.state === "notice") intervalNotice = { used: v.used, time: v.fromTime, to: v.toTime, intervalMin: icap!.intervalMin };
      }
    } else if (patientOtherService) {
      // ZF1 (hallazgo M1 de ZA): mismo horario, OTRA persona. Lo único que cambia es la exención del mismo paciente
      // (CF-D3): Ana con Evaluación 10:00 y Kine 10:15 estaba permitido; pasarle el Kine a Beto deja al profesional
      // con dos pacientes en servicios distintos a la vez. Solo la regla de otro servicio: el cupo del servicio y el
      // tope no se re-preguntan (el turno sigue ocupando el mismo lugar y el mismo inicio; un cupo ya pasado por otros
      // no es culpa de este cambio), así que no se mira `overlap` ni `intervalStarts`.
      // La regla: con sede cambiada `avail` ya está cargada (post-lock); si no, se cuenta primero con la regla puesta y
      // el interruptor se lee SOLO si hay otro servicio (+1 sentencia solo en ese caso). Las dos lecturas van después
      // del `pday`, así que prender/apagar el interruptor commiteado en el medio se ve.
      const known = avail ? (avail.agendaRules[before.practitionerId]?.exclusiveService ?? true) : null;
      if (known !== false) {
        const occ = await countAgendaOccupancy(tx, {
          tenantId: actor.tenantId,
          practitionerId: before.practitionerId,
          serviceId: before.serviceId,
          start: newWhen,
          end,
          now,
          excludeId: id,
          exclusiveService: true,
          patientId: finalPatientId,
        });
        const other = occ.otherService.first;
        if (other && (known ?? (await practitionerExclusiveService(tx, actor.tenantId, before.practitionerId)))) {
          if (!force.allowOtherService) {
            return {
              kind: "other-service",
              otherServiceId: other.serviceId,
              existingAt: other.scheduledFor,
              before,
              newWhen,
              newDuration,
              cap,
              finalPatientId,
            };
          }
          otherBusy = true;
        }
      }
    }
    // B3.1: `isOverbooked` refleja el horario NUEVO: forzado (cupo, otro
    // servicio (CF), tope o bloqueo) → true; movido a un hueco libre → false. Sin cambio de
    // horario no se toca (salvo que un cambio de sede lo deje sobre un
    // bloqueo forzado). El prefijo "[SOBRETURNO]" de notes no se toca acá
    // (como antes: el update nunca lo escribió).
    // T3-Z (B2): el tope solo marca sobreturno si el turno ENTRA al intervalo (lo movieron o lo reactivaron: ahí se
    // preguntó y se forzó). Sin moverlo de intervalo, `intervalFull` solo dice que sus compañeros ya llenan el tope,
    // cosa que pasa también si el tope se bajó después en Configuración (T3e-2c) o si el lleno es de turnos forzados
    // más tarde: alargar un turno normal no lo convierte en sobreturno; uno que YA lo era por el tope lo sigue siendo.
    if (windowChanged) {
      isOverbooked =
        capacityReached ||
        otherBusy ||
        blocked ||
        (intervalMoved ? intervalFull : intervalFull && before.isOverbooked);
    } else if (blocked || otherBusy) isOverbooked = true;
  }

  // Sede elegida: lock compartido + activa en este tx (carrera con
  // archiveLocation); siempre, aunque el turno esté cancelado — la FK saltea
  // RLS. La de por defecto (reprogramación) archivada en el medio → no se toca.
  if (finalStatus === "CANCELLED" && roomDefaulted) {
    // Cancelado: no se cargaron franjas (no ocupa nada). Con cambio de sede la
    // sala vieja no puede quedar (23503); con solo un cambio de horario, queda.
    if (locationChanged) targetRoomId = null;
    else roomTouched = false;
  }
  let sedesLocked = false;
  if (patchLocationId !== undefined) {
    if (!(await lockActiveLocation(tx, actor.tenantId, patchLocationId))) return { kind: "bad-location" };
    newLocationId = patchLocationId;
    sedesLocked = true;
  } else if (newLocationId) {
    if (roomDefaulted && targetRoomId) {
      // SR: la sala por defecto de la sede por defecto. `lockActiveRoomInTx`
      // exige sala activa DE esa sede y sede activa: valida las dos en una
      // query (reemplaza a la de la sede, por eso con sala son +2 y no +3).
      await lockTenantLocationsShared(tx, actor.tenantId);
      sedesLocked = true;
      roomRow = await lockActiveRoomInTx(tx, {
        tenantId: actor.tenantId,
        roomId: targetRoomId,
        locationId: newLocationId,
      });
      if (!roomRow) {
        // Sala archivada en el medio (o su sede): el turno queda sin sala,
        // como el turnero (SR2b); la sede se valida sola, como siempre.
        targetRoomId = null;
        const loc = await tx.location.findFirst({
          where: { id: newLocationId, tenantId: actor.tenantId, active: true },
          select: { id: true },
        });
        if (!loc) newLocationId = undefined;
      }
    } else {
      if (!(await lockActiveLocation(tx, actor.tenantId, newLocationId))) newLocationId = undefined;
      sedesLocked = true;
    }
  }

  // PL-2f: sin salas el turno conserva su sala dormida, salvo que la sede final cambie (la por defecto de una
  // reprogramación sin sede elegida): la FK compuesta (roomId, locationId) de M4 no admite la sala con otra sede.
  if (!roomsOn && before.roomId && newLocationId !== undefined && newLocationId !== before.locationId) {
    targetRoomId = null;
    roomTouched = true;
  }
  // SR: validar la sala que todavía no se validó (elegida, la que tenía con
  // el horario cambiado, o la por defecto con la sede elegida o la de antes),
  // DESPUÉS del lock compartido de sedes (`archiveRoom` toma el exclusivo: con
  // el compartido tomado, la sala no se archiva antes del UPDATE).
  if (roomTouched || roomKeyHeld) {
    if (targetRoomId && !roomRow) {
      let roomLoc = newLocationId !== undefined ? newLocationId : before.locationId;
      let stampedPrimary = false;
      if (!roomLoc) {
        // SR-D6: turno con sala ⇒ sede explícita (CHECK de M4). null = la
        // principal: se resuelve y se ESTAMPA.
        roomLoc =
          avail?.primaryLocationId ??
          (
            await tx.location.findFirst({
              where: { tenantId: actor.tenantId, isPrimary: true },
              select: { id: true },
            })
          )?.id ??
          null;
        stampedPrimary = roomLoc != null;
      }
      if (!sedesLocked) {
        await lockTenantLocationsShared(tx, actor.tenantId);
        sedesLocked = true;
      }
      roomRow = roomLoc
        ? await lockActiveRoomInTx(tx, { tenantId: actor.tenantId, roomId: targetRoomId, locationId: roomLoc })
        : null;
      if (!roomRow) {
        // Elegida → rechazo sin escribir. La por defecto o la que tenía
        // (archivada, o la franja apunta a una sala de otra sede) → sin sala.
        if (roomPinned) return { kind: "bad-room" };
        targetRoomId = null;
        roomTouched = true;
      } else if (stampedPrimary) {
        newLocationId = roomLoc;
      }
    }
    // Ocupación (SR-D1/D2): después de cupo+sala (claves tomadas) y de validar
    // la sala. Profesionales DISTINTOS en la sala que se solapan, o un bloqueo
    // de sala (§17.5) → aviso forzable; el mismo profesional nunca choca
    // consigo mismo (sus pacientes en paralelo son el cupo del servicio).
    if (roomKeyHeld && roomRow) {
      const occ = await countRoomOverlapsInTx(tx, {
        tenantId: actor.tenantId,
        roomId: roomRow.id,
        practitionerId: before.practitionerId,
        start: newWhen,
        end,
        now,
        capacity: roomRow.capacity,
        excludeId: id,
      });
      if (occ.atCapacity) {
        return {
          kind: "room-busy",
          roomName: roomRow.name,
          used: occ.used,
          capacity: occ.capacity,
          blocked: occ.blocked ? { reason: occ.blocked.reason } : null,
        };
      }
    }
  }
  const finalRoomId = roomTouched ? targetRoomId : before.roomId;
  const roomWrite = roomTouched && targetRoomId !== before.roomId;

  // Telemedicina: `isTelemedicine: false` borra la URL; la URL solo se
  // guarda si el turno queda como telemedicina.
  const finalTele = patchTele ?? before.isTelemedicine;
  const tele: Prisma.BookingUncheckedUpdateInput = {
    ...(patchTele !== undefined ? { isTelemedicine: patchTele } : {}),
    ...(!finalTele
      ? patchTele === false
        ? { telemedicineUrl: null }
        : {}
      : patchTeleUrl !== undefined
        ? { telemedicineUrl: patchTeleUrl }
        : {}),
  };

  // S12 (C4): reactivar un turno de plan, con Booking → Session lockeados
  // DESPUÉS de cupo y sedes (C2) y antes de escribir nada.
  let stamp: PlanReactivationStamp | null = null;
  if (planReactivating) {
    const r = await lockPlanReactivationInTx(tx, {
      tenantId: actor.tenantId,
      bookingId: id,
      sessionId: before.sessionId!,
      expectedUpdatedAt: before.updatedAt,
      pricedByPlan: before.pricedByPlan,
    });
    if (r.kind === "stale") return { kind: "stale" };
    if (r.kind === "plan-session-not-pending") return { kind: "plan-session-not-pending", ordinal: r.ordinal };
    stamp = r.stamp;
  }

  // BC3 (C-AUS3 / C-AUS7): el cargo por ausencia, ÚLTIMO de los chequeos y antes de la primera escritura (la reserva
  // vencida de abajo escribe). 0 sentencias si la edición no cierra un turno con cargo posible ni reactiva uno con
  // paciente fuera de plan. `prompt` / `blocked` / `stale` salen sin escribir (el lock de la fila se suelta al commit).
  const feeStep = await prepareBookingFeeStepInTx(tx, actor, {
    row: before,
    to: finalStatus,
    decision: force.fee,
    now,
    caps,
    copagoCollected: copagoCollectedByHand(before),
  });
  if (feeStep.kind === "stale") return { kind: "stale" };
  if (feeStep.kind === "prompt") return { kind: "fee-prompt", prompt: feeStep.prompt };
  if (feeStep.kind === "blocked") return { kind: "fee-reactivate-blocked", error: feeStep.error };

  // CF4 ZF1 (ZA-1): mover (o pasar a otro paciente) un turno al instante de una reserva del turnero vencida sin pago de
  // ESE paciente. La reserva no se ve en ningún lado, pero el índice parcial la cuenta y el UPDATE daba P2002 («ya
  // tiene un turno que arranca exactamente a esa hora»). Se libera acá: después de los locks de agenda (C2) y antes
  // del UPDATE, en la misma tx (si la edición falla, vuelve). Sin candidato, 0 sentencias. Count 0 (el webhook la pagó
  // en el medio) → el UPDATE choca como antes.
  const released = lapsedHold
    ? await releaseLapsedPublicHoldInTx(tx, { tenantId: actor.tenantId, hold: lapsedHold, now: new Date() })
    : null;

  // `updatedAt` in the where makes the optimistic lock atomic: a concurrent
  // write between the read above and here → P2025 → "stale", instead of
  // last-write-wins.
  let after: { updatedAt: Date };
  try {
    after = await tx.booking.update({
      where: { id, tenantId: actor.tenantId, updatedAt: before.updatedAt },
      data: {
        ...written,
        ...(promoteGuest ? { status: "CONFIRMED" as const } : {}),
        ...(newLocationId !== undefined ? { locationId: newLocationId } : {}),
        // SR: en el MISMO UPDATE que la sede (si no, 23503 por la FK compuesta
        // (roomId, locationId)). Solo si cambia: sin sala, la sentencia es la
        // de antes. Forzar la sala NO toca `isOverbooked` (SR-D2).
        ...(roomWrite ? { roomId: targetRoomId } : {}),
        ...(isOverbooked !== undefined ? { isOverbooked } : {}),
        ...tele,
        ...planStampData(stamp),
        // FX1b: en el MISMO UPDATE (sin sentencia nueva). Las tres juntas:
        // el CHECK de M5 (`calledAt` exige `arrivedAt`) no admite limpiar
        // `arrivedAt` dejando `calledAt`.
        ...(dayChanged ? { arrivedAt: null, calledAt: null, attendingAt: null } : {}),
        // PP H-RSC-2 (M27): las marcas de los recordatorios al paciente eran del horario VIEJO; sin limpiarlas el cron
        // de avisos (24 h y el del día) daba el turno movido por «ya avisado» y el paciente no se enteraba del nuevo.
        // Mismo UPDATE (sin sentencia nueva), igual que hace la reprogramación del portal (RSC).
        ...(slotChanged ? { patientReminder24hSentAt: null, patientDayReminderSentAt: null } : {}),
        // BC3 (M33, rastro de cierre): la FUENTE (STAFF) y QUIÉN, solo en la transición y en el MISMO UPDATE que el
        // estado. La hora la pone la base (`Booking_close_stamp`); reactivar lo limpia solo. Vacío sin transición.
        ...closeTrailPatch({ from: before.status, to: finalStatus, path: "staff-status", byUserId: actor.userId ?? null }),
      },
      select: { updatedAt: true },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025") return { kind: "stale" };
    throw e;
  }
  // BC3: el cargo DESPUÉS del turno (Booking → BookingFee → OnlineCharge, C-AUS6): crearlo («Cobrar»), auditar «No
  // cobrar» o perdonarlo al reactivar. Lo que va después del commit (mail, preferencia) viaja en `ok.fee`.
  const fee = await applyBookingFeeStepInTx(tx, actor, { step: feeStep, row: before, origin: "STAFF", now });
  // S12 (C4): la sesión, después del turno (Booking → Session). I3 solo con
  // el turno activo: uno cancelado que se mueve no arrastra la fecha planificada.
  const plan = isPlan
    ? await syncPlanSessionAfterBookingWriteInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId ?? null,
        sessionId: before.sessionId!,
        beforeStatus: before.status,
        finalStatus,
        writeThroughAt: activeForSession(finalStatus) && (slotChanged || planReactivating) ? newWhen : null,
        now,
      })
    : null;
  // El profesional de un turno no cambia por edición (BookingUpdate no lo
  // trae): `prev` solo cuando se movió de horario o de sala, para que SV avise
  // también a la franja (y a la sala) vieja.
  const refs: BookingChangeRef[] = [
    {
      bookingId: id,
      practitionerId: before.practitionerId,
      scheduledFor: newWhen,
      roomId: finalRoomId,
      prev:
        slotChanged || roomWrite
          ? { practitionerId: before.practitionerId, scheduledFor: before.scheduledFor, roomId: before.roomId }
          : null,
      kind: "booking",
      ...bookingUpdateNotify(before.status, finalStatus, slotChanged),
      // INT-W3-H1: mismo criterio que la lectura del aviso al paciente (`notifyPatientsOfClinicBookingChanges`: ficha
      // con cuenta del portal o reserva pública `pub:%`), con las columnas que esta tx ya leyó. Si cambió el paciente
      // no se marca (el de después no se leyó acá) y el aviso decide leyendo, como siempre.
      ...(patientChanged ? {} : { patientNotifiable: bookingPatientNotifiable(before) }),
    },
    // CF4 ZF1: la reserva liberada también cambió (la Sala de Espera realtime la saca). Sin `notify`: nunca estuvo en la
    // agenda del profesional, no hay nada que avisarle.
    ...(released ? [{ bookingId: released.id, practitionerId: released.practitionerId, scheduledFor: released.scheduledFor, roomId: released.roomId, kind: "booking" as const }] : []),
  ];
  // T3: el nombre del aviso informativo, recién con el UPDATE hecho y solo en ese camino (+1 sentencia SOLO cuando
  // hay aviso; sin tope o con el intervalo libre, la edición cuesta lo de siempre).
  const intervalCapNotice = intervalNotice
    ? { practitionerName: await practitionerLabel(tx, actor.tenantId, before.practitionerId), ...intervalNotice }
    : undefined;
  return {
    kind: "ok",
    before,
    updatedAt: after.updatedAt,
    written,
    refs,
    plan,
    ...(roomWrite ? { roomId: targetRoomId } : {}),
    ...(intervalCapNotice ? { intervalCapNotice } : {}),
    ...(fee ? { fee } : {}),
  };
}


/**
 * CF4 (A.4): la etiqueta `notify` del ref de una edición, que el paso 4 de `afterBookingsCommitted` convierte en push al
 * profesional del turno. La pone el core (no el hook) porque acá se sabe qué pasó: el hook ve un ref con `prev: null`
 * tanto en una cancelación como en una edición de notas. La heredan los tres callers (`updateBooking`, mover sesiones
 * de un plan, reprogramar una sesión).
 *   - cancelado: pasa a CANCELLED desde otro estado;
 *   - movido: cambió el horario y el turno estaba Y sigue vivo (PENDING/CONFIRMED). Reactivar (CANCELLED/NO_SHOW →
 *     activo) no avisa aunque además se mueva (D-CF4-3), ni «Ausente», ni «Atendido», ni notas, cobro o sala.
 * El profesional no cambia por esta vía (`BookingUpdate` no trae `practitionerId`): el caso «movido a otro profesional»
 * (hallazgo 15) no existe acá; el replan de un plan que cambia de profesional cancela y crea turnos NUEVOS (dos refs
 * con ids distintos: «Se canceló» al anterior y «Turno nuevo» al nuevo).
 */
/**
 * INT-W3-H1 (PP-W3 `c418ff5`): ¿el aviso de turno movido/cancelado al PACIENTE tiene a quién llegar? Espejo exacto del
 * filtro de la lectura de `notifyPatientsOfClinicBookingChanges` (`p."userId" IS NOT NULL OR b."idempotencyKey" LIKE
 * 'pub:%'`, siempre con paciente: la lectura hace JOIN a Patient). `false` = seguro que no: el aviso corta antes de
 * leer (−2 sentencias fuera de la tx en cada reprogramación sin portal). La ficha archivada la sigue filtrando la
 * lectura (acá no se mira: `true` no corta nada).
 */
export function bookingPatientNotifiable(b: {
  patientId: string | null;
  patient: { userId: string | null } | null;
  idempotencyKey: string | null;
}): boolean {
  if (!b.patientId) return false;
  return b.patient?.userId != null || (b.idempotencyKey ?? "").startsWith("pub:");
}

export function bookingUpdateNotify(
  beforeStatus: string,
  finalStatus: string,
  slotChanged: boolean
): Pick<BookingChangeRef, "notify"> {
  if (finalStatus === "CANCELLED" && beforeStatus !== "CANCELLED") return { notify: "cancelled" };
  const live = (s: string) => s === "PENDING" || s === "CONFIRMED";
  if (slotChanged && live(beforeStatus) && live(finalStatus)) return { notify: "moved" };
  return {};
}

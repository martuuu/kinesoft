/**
 * Zod y tipos de franjas y excepciones (B2.4a CFG-api-1). Fuera del archivo
 * `"use server"` (`lib/practitioner-schedule.ts` exporta solo funciones async).
 *
 * Zod valida FORMA (enteros, tipos, topes de tamaño); las reglas de negocio
 * (rango, múltiplos de 5, solapes, sede activa) las aplica
 * `lib/schedule-validate.ts` para poder devolver un error POR FILA.
 */
import { z } from "zod";
import type { DayKey } from "@/lib/availability/types";
import { isValidDayKey, MAX_RANGES_PER_DAY, MAX_RANGES_PER_WEEK } from "@/lib/schedule-validate";
import type { RoomUsageRow } from "@/lib/room-schedule-validate";

export const EntityId = z.string().trim().min(1).max(64);

export const DayKeySchema = z
  .string()
  .refine((s) => isValidDayKey(s), "Fecha inválida (AAAA-MM-DD).");

const Minute = z.coerce.number().int("Minutos enteros");

/**
 * SR1c: sala de la franja. Omitida / null / "" = sin sala (lo que mandaban el
 * editor y el onboarding antes de SR). Que exista, sea del tenant, esté activa
 * y sea de la MISMA sede que la franja lo valida la action dentro de la tx.
 */
const RoomIdField = z
  .union([z.string().trim().max(64), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

/** DayKey opcional (vigencia): omitida / null / "" = abierta. */
const OptionalDayKey = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v ? v : null))
  .pipe(DayKeySchema.nullable());

export const ScheduleRangeSchema = z.object({
  startMin: Minute,
  endMin: Minute,
  locationId: z.string().trim().max(64),
  roomId: RoomIdField,
});

export const WeekRangeSchema = ScheduleRangeSchema.extend({
  dow: z.coerce.number().int(),
  /** SR1c: vigencia de la franja (inclusive). `validUntil >= validFrom` lo marca `validateWeekRanges` por fila. */
  validFrom: OptionalDayKey,
  validUntil: OptionalDayKey,
});

export const SaveWeekInput = z.object({
  practitionerId: EntityId,
  ranges: z.array(WeekRangeSchema).max(MAX_RANGES_PER_WEEK, `Máximo ${MAX_RANGES_PER_WEEK} franjas por semana`),
  /** `version` que devolvió `getPractitionerSchedule`; null = "estaba vacía". Omitido = sin lock. */
  expectedUpdatedAt: z.union([z.string().datetime(), z.null()]).optional(),
});

/** Ventana de `listExceptions` (inclusive); tope 400 días. */
export const ExceptionRangeInput = z.object({
  from: DayKeySchema,
  to: DayKeySchema,
  /** Filtra a un profesional (+ las de consultorio). Omitido = todas. */
  practitionerId: EntityId.optional(),
});
export const MAX_EXCEPTION_WINDOW_DAYS = 400;

export const UpsertExceptionInput = z
  .object({
    /** null = todo el consultorio. */
    practitionerId: z.union([EntityId, z.null()]),
    date: DayKeySchema,
    kind: z.enum(["CLOSED", "CUSTOM_HOURS"]),
    ranges: z.array(ScheduleRangeSchema).max(MAX_RANGES_PER_DAY).optional().nullable(),
    reason: z
      .union([z.string(), z.null()])
      .optional()
      .transform((v) => (typeof v === "string" && v.trim() ? v.trim() : null))
      .pipe(z.string().max(200, "Máximo 200 caracteres").nullable()),
    /** CF5 EXC: ver `ExceptionHoldsOptions`. Sin el campo acá, zod lo descartaba y el aviso nunca llegaba. */
    cancelPaymentHolds: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "CUSTOM_HOURS" && (!v.ranges || v.ranges.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ranges"],
        message: "Cargá al menos una franja (o marcá el día como cerrado).",
      });
    }
  });
export type UpsertExceptionRaw = z.input<typeof UpsertExceptionInput>;

// ─────────────────────────────────────────────────────────────────────────────
// CF5 EXC: reservas en pasarela frente a un día cerrado / horario especial (D-CF5-9, D-CF5-13)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Confirmación en dos pasos, como los `allow*` de la agenda y los bloqueos (BLK):
 *   - `false`: si la excepción tapa reservas del turnero que se están pagando, no se escribe nada y vuelve
 *     `ExceptionHoldConfirm` (la UI muestra `HOLDS_COPY` y reintenta con `true`);
 *   - `true`: se guarda y se anulan;
 *   - omitido: igual que `true` SIN aviso previo (D-CF5-13: un bundle viejo durante el deploy no manda el flag, y
 *     dejar la reserva viva dentro de un día cerrado es justo el bug F7).
 */
export type ExceptionHoldsOptions = { cancelPaymentHolds?: boolean };
/** Las opciones de `deleteException` (2.º argumento, opcional: la UI de antes de CF5 no lo manda). */
export const ExceptionHoldsOptionsSchema = z.object({ cancelPaymentHolds: z.boolean().optional() }).optional();

/**
 * Una reserva en pasarela que la excepción deja afuera. Sin datos del paciente (va al cliente): la UI solo cuenta y,
 * si quiere, muestra la hora. `kind` = `PaymentHoldKind` de `lib/slot-holds-logic.ts` (`cancellable` se anula;
 * `in-flight` = pago en curso en Mercado Pago, no se puede anular: se avisa y se vence su preferencia).
 */
export type ExceptionPaymentHold = {
  id: string;
  practitionerId: string;
  /** ISO. */
  scheduledFor: string;
  kind: "cancellable" | "in-flight";
};

/** `count` = todas las reservas tapadas (las dos clases); `inFlight` = las que tienen el pago en curso. */
export type ExceptionPaymentHolds = { count: number; inFlight: number; bookings: ExceptionPaymentHold[] };

/**
 * Respuesta con `cancelPaymentHolds: false` y reservas tapadas: NADA se escribió. `error` ya trae el copy
 * (`HOLDS_COPY.warn` de las que se anulan + `HOLDS_COPY.inFlight` de las que tienen el pago en curso).
 * `fieldErrors?` está para que un caller que lee `r.fieldErrors` de cualquier `ok: false` siga tipando.
 */
export type ExceptionHoldConfirm = {
  ok: false;
  error: string;
  fieldErrors?: Record<string, string[]>;
  needsHoldConfirm: true;
  paymentHolds: ExceptionPaymentHolds;
};

/** Lo que pasó con las reservas en pasarela al guardar o borrar (0 y 0 = no había ninguna tapada). */
export type ExceptionHoldsDone = { paymentHolds: { cancelled: number; inFlight: number } };

// ─────────────────────────────────────────────────────────────────────────────
// Salidas
// ─────────────────────────────────────────────────────────────────────────────

export type ScheduleRangeRow = {
  id: string;
  dow: number;
  startMin: number;
  endMin: number;
  locationId: string;
  /**
   * SR1c: sala de la franja (null = sin sala). Opcional en el TIPO solo para
   * no romper a quien arma la vista a mano (`lib/onboarding-internal.ts`);
   * `getPractitionerSchedule` siempre lo manda.
   */
  roomId?: string | null;
  validFrom: DayKey | null;
  validUntil: DayKey | null;
};

/**
 * SR1c: franja de OTRO profesional del consultorio que usa una sala (plantilla
 * vigente hoy o a futuro). Sin datos clínicos: lo justo para validar en el
 * cliente con `roomScheduleConflicts` y nombrar a quién la usa.
 */
export type { RoomUsageRow } from "@/lib/room-schedule-validate";

export type PractitionerScheduleView = {
  practitionerId: string;
  ranges: ScheduleRangeRow[];
  /** Token del optimistic lock (ISO del último `updatedAt`); null = sin franjas. */
  version: string | null;
  /** Sin franjas: el motor usa el horario del consultorio lun-sáb en la sede principal. */
  isFallback: boolean;
  tenantHours: { startMin: number; endMin: number };
  /**
   * SR1c: franjas con sala de los DEMÁS profesionales (ver `RoomUsageRow`),
   * ordenadas por (dow, startMin). Opcional por la misma razón que `roomId`.
   */
  roomUsage?: RoomUsageRow[];
};

export type PractitionerScheduleSummaryRow = {
  practitionerId: string;
  name: string;
  /** "Lun-Vie 8-13, 15-19 · Sáb 9-12"; si `isFallback`, el horario heredado. */
  summary: string;
  isFallback: boolean;
  rangeCount: number;
  /** Sedes donde atiende (ids, sin repetir). */
  locationIds: string[];
};

export type ScheduleExceptionRow = {
  id: string;
  practitionerId: string | null;
  date: DayKey;
  kind: "CLOSED" | "CUSTOM_HOURS";
  /** SR1c: `roomId` null = sin sala (excepciones viejas no lo traen). */
  ranges: Array<{ startMin: number; endMin: number; locationId: string; roomId: string | null }> | null;
  reason: string | null;
};

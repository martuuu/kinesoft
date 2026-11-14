/**
 * F2 (12-nov, `wip-20/f2-obra-social-investigacion.md` §3A): tipos y validación de entrada de «Lo paga la obra social»
 * y su reverso «Cobrar al paciente $X». Separado de `booking-insurer-defer.ts` porque un archivo `"use server"` exporta
 * solo funciones async (AGENTS.md §4), y de la lógica pura porque el selector de la UI no necesita zod.
 *
 * Client-safe: sin Prisma ni `server-only`.
 */
import { z } from "zod";
import type { CopagoPayerBlock } from "@/lib/booking-insurer-defer-logic";

/** A quién se le cobra el copago del turno: a la obra social (copago del turno = $0) o al paciente (copago = X > 0). */
export type CopagoPayer = "insurer" | "patient";

/**
 * Tope del monto del reverso: el MISMO que el copago del turno al crearlo (`BookingCreate.copagoCents`,
 * `lib/validation.ts`). Si fueran distintos, un monto que el alta acepta acá rebotaría (o al revés).
 */
export const COPAGO_PAYER_MAX_CENTS = 100_000_00;

/**
 * Entrada de `setBookingCopagoPayer`. `discriminatedUnion` (molde de `CopagoMarkSchema`): «pasar a la OS con monto»
 * o «cobrar al paciente sin monto» no son representables. El monto viaja en centavos `Int` (el cliente lo arma con
 * `parseARS`, nunca `Number()*100`): 0, negativo, decimal o fuera de tope se rechazan sin escribir. Un turno que la OS
 * cubre entero no se «vuelve» al paciente con $0: queda como está.
 */
export const CopagoPayerInputSchema = z.discriminatedUnion("to", [
  z.object({ to: z.literal("insurer") }).strict(),
  z
    .object({
      to: z.literal("patient"),
      amountCents: z.number().int().positive().max(COPAGO_PAYER_MAX_CENTS),
    })
    .strict(),
]);
export type CopagoPayerInput = z.infer<typeof CopagoPayerInputSchema>;

/** `idempotencyKey`: UUID por instancia del modal (AGENTS.md §4), igual que el alta de turnos. */
export const CopagoPayerKeySchema = z.string().uuid();

/**
 * Códigos de error de la action (la UI decide el copy con `error`, que ya viene en voseo; el código sirve para elegir
 * el título del toast o para tests). `readOnly` = consultorio en solo lectura o soporte (`withReadOnlyResult`).
 */
export type CopagoPayerErrorCode =
  | "invalid"
  | "notFound"
  | "stale"
  | "forbiddenOwn"
  | "forbiddenRole"
  | "readOnly"
  | CopagoPayerBlock;

export type CopagoPayerOk = {
  /** `Booking.updatedAt` nuevo (ISO): la próxima acción sobre la fila lo manda como `expectedUpdatedAt`. */
  updatedAt: string;
  /** El copago del turno que quedó escrito: 0 (a cargo de la OS) o el monto del reverso. */
  copagoCents: number;
  /**
   * 4B (M33): la marca «A cargo de la OS» después del write: el copago que tomó la OS, o null si no está marcado
   * (se volvió al paciente antes del pago de la OS). Opcional en el tipo para los parches de fila viejos.
   */
  copagoInsurerCents?: number | null;
  /** true = la misma `idempotencyKey` ya se había aplicado (doble envío): no se escribió nada. */
  replayed: boolean;
};

export type CopagoPayerResult = { ok: true; data: CopagoPayerOk } | { ok: false; error: string; code: CopagoPayerErrorCode };

/** Sugerencia del monto del reverso (`getCopagoPayerSuggestion`). */
export type CopagoPayerSuggestion = {
  /**
   * 4B (M33): con la marca, la diferencia si la OS se confirmó con monto y pagó menos, o el copago que tomó la OS. Sin
   * marca: el copago que tenía el turno antes de pasarlo a la OS (audit de la última vez) o, si no hay rastro, la
   * escalera de `lib/copago.ts` sin el override del turno. Es solo el valor inicial del campo.
   */
  suggestedCents: number;
};

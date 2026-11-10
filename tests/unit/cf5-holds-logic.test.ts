/**
 * [CF5-HOLD2] / [CF5-HOLD3] (parte pura) — `lib/slot-holds-logic.ts` (CF5a, MON-W1; diseño `cf5-design-mon.md` §3.1).
 *
 *   - `paymentHoldKind`: qué reserva del turnero es una «reserva en pasarela» frente a un bloqueo nuevo (D-CF5-9):
 *     `cancellable` (se anula con su cobro) o `in-flight` (pago AUTHORIZED: no se anula, se avisa y se vence la
 *     preferencia). Una vencida, un turno de la agenda o un guest PENDING de la recepción no cuentan.
 *   - `slotBlockedVerdict`: el respaldo de la confirmación (D-CF5-11): TimeBlock del profesional o de todos (sede),
 *     y la excepción ganadora del día AR (la del profesional gana a la del consultorio): CLOSED → `closed`;
 *     CUSTOM_HOURS que no cubre el turno → `custom-hours`. La plantilla semanal no se mira.
 *
 * Corre en TZ=UTC: 23:30 AR es 02:30Z del día siguiente, y el día que cuenta es el AR.
 */
import { describe, it, expect } from "vitest";
import { paymentHoldKind, slotBlockedVerdict } from "@/lib/slot-holds-logic";
import { PUBLIC_HOLD_CAPACITY_MS } from "@/lib/booking-capacity";
import type { ScheduleExceptionInput, TimeBlockInput } from "@/lib/availability/types";

const MIN = 60_000;
const NOW = new Date("2031-03-03T12:00:00.000Z");
const PRAC = "prac-a";
const OTHER = "prac-b";
const LOC_A = "loc-a";
const LOC_B = "loc-b";

describe("[CF5-HOLD2] paymentHoldKind", () => {
  const hold = (o: Partial<{ status: string; paymentStatus: string; ago: number; patientId: string | null; key: string }> = {}) => ({
    status: o.status ?? "PENDING",
    paymentStatus: o.paymentStatus ?? "UNPAID",
    createdAt: new Date(NOW.getTime() - (o.ago ?? 3 * MIN)),
    patientId: o.patientId === undefined ? "pat-1" : o.patientId,
    idempotencyKey: o.key ?? "pub:tenant-1:6f1c1f9e-2a3b-4c5d-8e9f-0a1b2c3d4e5f",
  });

  it("[CF5-HOLD2] reserva del turnero impaga dentro del plazo → cancellable (UNPAID y FAILED)", () => {
    expect(paymentHoldKind(hold(), NOW)).toBe("cancellable");
    expect(paymentHoldKind(hold({ paymentStatus: "FAILED" }), NOW)).toBe("cancellable");
    // Inclusivo como el cupo: a los 25 min justos todavía retiene.
    expect(paymentHoldKind(hold({ ago: PUBLIC_HOLD_CAPACITY_MS }), NOW)).toBe("cancellable");
  });

  it("[CF5-HOLD2] pago en curso (AUTHORIZED) → in-flight, aunque haya pasado el plazo del cupo", () => {
    expect(paymentHoldKind(hold({ paymentStatus: "AUTHORIZED" }), NOW)).toBe("in-flight");
    expect(paymentHoldKind(hold({ paymentStatus: "AUTHORIZED", ago: 3 * PUBLIC_HOLD_CAPACITY_MS }), NOW)).toBe("in-flight");
  });

  it("[CF5-HOLD2] vencida (ya no retiene el cupo) → null", () => {
    expect(paymentHoldKind(hold({ ago: PUBLIC_HOLD_CAPACITY_MS + 1 }), NOW)).toBeNull();
    expect(paymentHoldKind(hold({ paymentStatus: "FAILED", ago: PUBLIC_HOLD_CAPACITY_MS + MIN }), NOW)).toBeNull();
  });

  it("[CF5-HOLD2] guest PENDING de la recepción y turnos de la agenda no son reservas en pasarela", () => {
    // Guest: sin paciente (la recepción carga PENDING/UNPAID con key UUID).
    expect(paymentHoldKind(hold({ patientId: null, key: "0f4b2a7c-1d2e-4f3a-9b8c-7d6e5f4a3b2c" }), NOW)).toBeNull();
    // Con paciente pero key de la agenda: tampoco (la key decide, `isPublicReservation`).
    expect(paymentHoldKind(hold({ key: "0f4b2a7c-1d2e-4f3a-9b8c-7d6e5f4a3b2c" }), NOW)).toBeNull();
    // Una `pub:` sin paciente tampoco (la reserva pública siempre trae ficha).
    expect(paymentHoldKind(hold({ patientId: null }), NOW)).toBeNull();
  });

  it("[CF5-HOLD2] confirmada, cancelada o ya pagada → null", () => {
    expect(paymentHoldKind(hold({ status: "CONFIRMED" }), NOW)).toBeNull();
    expect(paymentHoldKind(hold({ status: "CANCELLED" }), NOW)).toBeNull();
    expect(paymentHoldKind(hold({ paymentStatus: "PAID" }), NOW)).toBeNull();
    expect(paymentHoldKind(hold({ paymentStatus: "REFUNDED" }), NOW)).toBeNull();
  });

  it("[CF5-HOLD2] key pública vieja (pre-A2, termina en el patientId) también cuenta", () => {
    const legacy = `tenant-1:${PRAC}:2031-03-03T13:00:00.000Z:pat-1`;
    expect(paymentHoldKind(hold({ key: legacy }), NOW)).toBe("cancellable");
  });
});

describe("[CF5-HOLD3] slotBlockedVerdict (pura)", () => {
  // Lunes 03-03-2031 10:00 AR = 13:00Z, 45 min.
  const START = new Date("2031-03-03T13:00:00.000Z");
  const END = new Date("2031-03-03T13:45:00.000Z");

  const block = (o: Partial<TimeBlockInput> & { startsAt: Date; endsAt: Date }): TimeBlockInput => ({
    id: `b-${Math.random()}`,
    practitionerId: PRAC,
    locationId: null,
    allDay: false,
    reason: null,
    groupId: null,
    ...o,
  });
  const exc = (o: Partial<ScheduleExceptionInput> & { kind: ScheduleExceptionInput["kind"] }): ScheduleExceptionInput => ({
    id: `e-${Math.random()}`,
    practitionerId: PRAC,
    date: "2031-03-03",
    ranges: null,
    reason: null,
    ...o,
  });
  const verdict = (o: {
    blocks?: TimeBlockInput[];
    exceptions?: ScheduleExceptionInput[];
    locationId?: string | null;
    start?: Date;
    end?: Date;
  }) =>
    slotBlockedVerdict({
      practitionerId: PRAC,
      locationId: o.locationId === undefined ? LOC_A : o.locationId,
      start: o.start ?? START,
      end: o.end ?? END,
      blocks: o.blocks ?? [],
      exceptions: o.exceptions ?? [],
    });

  it("[CF5-HOLD3] sin bloqueos ni excepciones → libre", () => {
    expect(verdict({})).toEqual({ blocked: false, reason: null });
  });

  it("[CF5-HOLD3] bloqueo del profesional o de todos que pisa el turno (aunque sea en parte) → time-block", () => {
    const partial = block({ startsAt: new Date("2031-03-03T13:30:00.000Z"), endsAt: new Date("2031-03-03T15:00:00.000Z") });
    expect(verdict({ blocks: [partial] })).toEqual({ blocked: true, reason: "time-block" });
    const all = block({ practitionerId: null, startsAt: START, endsAt: END });
    expect(verdict({ blocks: [all] })).toEqual({ blocked: true, reason: "time-block" });
    const allDay = block({ allDay: true, startsAt: new Date("2031-03-03T03:00:00.000Z"), endsAt: new Date("2031-03-04T03:00:00.000Z") });
    expect(verdict({ blocks: [allDay] })).toEqual({ blocked: true, reason: "time-block" });
  });

  it("[CF5-HOLD3] bloqueo de otro profesional o que solo toca el borde → libre", () => {
    expect(verdict({ blocks: [block({ practitionerId: OTHER, startsAt: START, endsAt: END })] }).blocked).toBe(false);
    const before = block({ startsAt: new Date("2031-03-03T12:00:00.000Z"), endsAt: START });
    const after = block({ startsAt: END, endsAt: new Date("2031-03-03T15:00:00.000Z") });
    expect(verdict({ blocks: [before, after] }).blocked).toBe(false);
  });

  it("[CF5-HOLD3] bloqueo de una sede: cuenta en esa sede, no en otra; sin sede conocida cuenta (conservador)", () => {
    const atA = block({ locationId: LOC_A, startsAt: START, endsAt: END });
    const atB = block({ locationId: LOC_B, startsAt: START, endsAt: END });
    expect(verdict({ blocks: [atA] }).reason).toBe("time-block");
    expect(verdict({ blocks: [atB] }).blocked).toBe(false);
    expect(verdict({ blocks: [atB], locationId: null }).reason).toBe("time-block");
  });

  it("[CF5-HOLD3] día CERRADO del profesional o de todo el consultorio → closed; el de otro profesional no", () => {
    expect(verdict({ exceptions: [exc({ kind: "CLOSED" })] })).toEqual({ blocked: true, reason: "closed" });
    expect(verdict({ exceptions: [exc({ kind: "CLOSED", practitionerId: null })] })).toEqual({ blocked: true, reason: "closed" });
    expect(verdict({ exceptions: [exc({ kind: "CLOSED", practitionerId: OTHER })] }).blocked).toBe(false);
    expect(verdict({ exceptions: [exc({ kind: "CLOSED", date: "2031-03-04" })] }).blocked).toBe(false);
  });

  it("[CF5-HOLD3] CUSTOM_HOURS: cubre → libre; no cubre, otra sede o franjas rotas → custom-hours", () => {
    const covers = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 9 * 60, endMin: 12 * 60, locationId: LOC_A }] });
    expect(verdict({ exceptions: [covers] }).blocked).toBe(false);
    // Franjas contiguas de la misma sede se unen (9-10:30 + 10:30-12): el turno de 10 a 10:45 entra.
    const chained = exc({
      kind: "CUSTOM_HOURS",
      ranges: [
        { startMin: 9 * 60, endMin: 10 * 60 + 30, locationId: LOC_A },
        { startMin: 10 * 60 + 30, endMin: 12 * 60, locationId: LOC_A },
      ],
    });
    expect(verdict({ exceptions: [chained] }).blocked).toBe(false);
    const short = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 9 * 60, endMin: 10 * 60 + 30, locationId: LOC_A }] });
    expect(verdict({ exceptions: [short] })).toEqual({ blocked: true, reason: "custom-hours" });
    const otherLoc = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 9 * 60, endMin: 12 * 60, locationId: LOC_B }] });
    expect(verdict({ exceptions: [otherLoc] })).toEqual({ blocked: true, reason: "custom-hours" });
    expect(verdict({ exceptions: [exc({ kind: "CUSTOM_HOURS", ranges: [] })] }).reason).toBe("custom-hours");
  });

  it("[CF5-HOLD3] CERRADO de todo el consultorio + CUSTOM_HOURS propio que cubre el turno → libre (gana el del profesional)", () => {
    const tenantClosed = exc({ kind: "CLOSED", practitionerId: null });
    const own = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 9 * 60, endMin: 12 * 60, locationId: LOC_A }] });
    expect(verdict({ exceptions: [tenantClosed, own] }).blocked).toBe(false);
    // Si el propio no cubre, manda el propio (custom-hours), no el CERRADO del consultorio.
    const ownShort = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 14 * 60, endMin: 18 * 60, locationId: LOC_A }] });
    expect(verdict({ exceptions: [tenantClosed, ownShort] }).reason).toBe("custom-hours");
  });

  it("[CF5-HOLD3] el bloqueo gana a la excepción (time-block primero)", () => {
    expect(
      verdict({ blocks: [block({ startsAt: START, endsAt: END })], exceptions: [exc({ kind: "CLOSED" })] }).reason
    ).toBe("time-block");
  });

  it("[CF5-HOLD3] 23:30 AR (02:30Z del día siguiente): cuenta el día AR, no el UTC", () => {
    const start = new Date("2031-03-04T02:30:00.000Z"); // lunes 03-03 23:30 AR
    const end = new Date("2031-03-04T03:00:00.000Z"); // 00:00 AR del martes (excluido)
    expect(verdict({ start, end, exceptions: [exc({ kind: "CLOSED", date: "2031-03-03" })] }).reason).toBe("closed");
    expect(verdict({ start, end, exceptions: [exc({ kind: "CLOSED", date: "2031-03-04" })] }).blocked).toBe(false);
    const late = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 23 * 60, endMin: 24 * 60, locationId: LOC_A }] });
    expect(verdict({ start, end, exceptions: [late] }).blocked).toBe(false);
    const early = exc({ kind: "CUSTOM_HOURS", ranges: [{ startMin: 9 * 60, endMin: 23 * 60, locationId: LOC_A }] });
    expect(verdict({ start, end, exceptions: [early] }).reason).toBe("custom-hours");
    // Bloqueo «todo el día» del lunes AR: lo pisa; uno del martes AR, no.
    const monAllDay = block({ allDay: true, startsAt: new Date("2031-03-03T03:00:00.000Z"), endsAt: new Date("2031-03-04T03:00:00.000Z") });
    const tueAllDay = block({ allDay: true, startsAt: new Date("2031-03-04T03:00:00.000Z"), endsAt: new Date("2031-03-05T03:00:00.000Z") });
    expect(verdict({ start, end, blocks: [monAllDay] }).reason).toBe("time-block");
    expect(verdict({ start, end, blocks: [tueAllDay] }).blocked).toBe(false);
  });

  it("[CF5-HOLD3] turno que cruza la medianoche AR: un CERRADO del día siguiente también lo bloquea", () => {
    const start = new Date("2031-03-04T02:30:00.000Z"); // 23:30 AR
    const end = new Date("2031-03-04T03:15:00.000Z"); // 00:15 AR del martes
    expect(verdict({ start, end, exceptions: [exc({ kind: "CLOSED", date: "2031-03-04" })] }).reason).toBe("closed");
  });
});

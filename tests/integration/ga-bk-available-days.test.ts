/**
 * GA WA2 · BK-S (`wip-20/ga-wa2-design.md` §C «Días con libres»): `listAvailableDays`, la tira de días del modal
 * «Nuevo turno», contra la DB real (rol app con RLS en `test:integration`, owner BYPASSRLS = prod en `:owner`). Corre
 * en TZ=UTC: un «hoy» o un día calculado con el reloj del host se corre acá.
 *
 *   [GA-BK-S1] el conteo de cada día = los libres que mostraría el selector (`summarizeSlots` de `listAvailableSlots`
 *              con los mismos parámetros), con turnos y paciente ocupado de por medio;
 *   [GA-BK-S2] días cerrados (sin franjas / excepción «Cerrado»), bloqueados, llenos y pasados, cada uno con su status;
 *   [GA-BK-S3] profesional / servicio / sede / paciente de otro consultorio → error explícito (no una tira vacía);
 *   [GA-BK-S4] servicio archivado → rechazado con el copy de archivados;
 *   [GA-BK-S5] tope de 14 días (15 o 0 → error de validación; 14 → 14 días seguidos desde `from`).
 *
 * Fixtures con el owner client (el código bajo test no siembra). Días fijos en marzo de 2027, lejos de «hoy», salvo
 * los pasados (noviembre de 2025).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { listAvailableDays, listAvailableSlots } from "@/lib/availability-actions";
import { summarizeSlots } from "@/lib/slot-picker-state";
import { ARCHIVE_COPY } from "@/lib/archive-types";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";

const MON = "2027-03-08"; // lunes: el profesional no atiende
const TUE = "2027-03-09"; // martes 9-13, con turnos
const LOCKED_TUE = "2027-03-16"; // bloqueo de día completo
const CLOSED_TUE = "2027-03-23"; // excepción «Cerrado»
const FULL_TUE = "2027-03-30"; // el único horario de «Larga» ocupado
const at = (hhmm: string, day = TUE) => `${day}T${hhmm}:00-03:00`;

describe.skipIf(!RUN)("listAvailableDays (GA WA2 · BK-S)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let locPrimary: string;
  let locOfB: string;
  let larga: string; // 240' cupo 1: un solo horario (9:00) por martes
  let archived: string;
  let patient: string;
  let patientOfB: string;

  async function booking(data: { serviceId: string; when: string; durationMin: number; patientId?: string }) {
    await db.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId: data.patientId ?? patient,
        practitionerId: A.practitionerId,
        serviceId: data.serviceId,
        scheduledFor: new Date(data.when),
        durationMin: data.durationMin,
        status: "CONFIRMED",
        idempotencyKey: `bk-s-${uniqueSuffix()}`,
      },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    locPrimary = (await db.location.create({ data: { tenantId: A.tenantId, name: "Principal", isPrimary: true } })).id;
    locOfB = (await db.location.create({ data: { tenantId: B.tenantId, name: "Principal", isPrimary: true } })).id;
    await db.practitionerSchedule.create({
      data: { tenantId: A.tenantId, practitionerId: A.practitionerId, locationId: locPrimary, dow: 2, startMin: 540, endMin: 780 },
    });
    larga = (
      await db.service.create({
        data: { tenantId: A.tenantId, practitionerId: A.practitionerId, name: "Larga", durationMin: 240, priceCents: 1000, maxConcurrent: 1 },
      })
    ).id;
    archived = (
      await db.service.create({
        data: {
          tenantId: A.tenantId,
          practitionerId: A.practitionerId,
          name: "Vieja",
          durationMin: 30,
          priceCents: 1000,
          archivedAt: new Date(),
          archivedByUserId: A.userId,
        },
      })
    ).id;
    patient = await addPatient(db, A);
    const other = await addPatient(db, A);
    patientOfB = await addPatient(db, B);
    await db.timeBlock.create({
      data: {
        tenantId: A.tenantId,
        practitionerId: null,
        startsAt: new Date(at("00:00", LOCKED_TUE)),
        endsAt: new Date(at("23:59", LOCKED_TUE)),
        allDay: true,
        reason: "Feriado",
        createdById: A.userId,
      },
    });
    await db.scheduleException.create({
      data: {
        tenantId: A.tenantId,
        practitionerId: A.practitionerId,
        date: new Date(`${CLOSED_TUE}T00:00:00.000Z`),
        kind: "CLOSED",
        createdById: A.userId,
      },
    });
    // TUE: dos turnos de otro paciente (el de «Larga» pisa 10:30-11:45 por «otro servicio», la regla por defecto) y uno
    // del paciente del modal con el servicio base 9:30 (marca «paciente ocupado» / «duplicado» alrededor).
    await booking({ serviceId: A.serviceId, when: at("09:00"), durationMin: 60, patientId: other });
    await booking({ serviceId: larga, when: at("11:00"), durationMin: 60, patientId: other });
    await booking({ serviceId: A.serviceId, when: at("09:30"), durationMin: 45 });
    await booking({ serviceId: larga, when: at("09:00", FULL_TUE), durationMin: 240, patientId: other });
  });

  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  it("[GA-BK-S1] el conteo de cada día = los libres del selector para ese día (mismos parámetros)", async () => {
    asUser(A.userId);
    for (const params of [
      { serviceId: A.serviceId },
      { serviceId: A.serviceId, patientId: patient },
      { serviceId: A.serviceId, patientId: patient, durationMin: 30 },
      { serviceId: larga, locationId: locPrimary },
    ]) {
      const res = await listAvailableDays({ practitionerId: A.practitionerId, from: MON, days: 14, ...params });
      if (!res.ok) throw new Error(res.error);
      expect(res.data.map((d) => d.dayKey)[0]).toBe(MON);
      for (const day of res.data) {
        const slots = await listAvailableSlots({ practitionerId: A.practitionerId, dayKey: day.dayKey, ...params });
        if (!slots.ok || slots.data.mode !== "practitioner") throw new Error("listAvailableSlots");
        const expected = summarizeSlots(slots.data.slots).free;
        expect({ day: day.dayKey, free: day.free }).toEqual({ day: day.dayKey, free: expected });
      }
      if (params.serviceId === A.serviceId) {
        const tue = res.data.find((d) => d.dayKey === TUE)!;
        expect(tue.status).toBe("free");
        expect(tue.free).toBeGreaterThan(0);
      }
    }
    // El paciente ocupado 9:30-10:15 resta horarios: con paciente cuenta menos que sin él.
    const sin = await listAvailableDays({ practitionerId: A.practitionerId, serviceId: A.serviceId, from: TUE, days: 1 });
    const con = await listAvailableDays({ practitionerId: A.practitionerId, serviceId: A.serviceId, from: TUE, days: 1, patientId: patient });
    if (!sin.ok || !con.ok) throw new Error("listAvailableDays");
    expect(con.data[0].free).toBeLessThan(sin.data[0].free);
    // Sin PHI ni ids: solo día, conteo y estado.
    expect(Object.keys(con.data[0]).sort()).toEqual(["dayKey", "free", "status"]);
  });

  it("[GA-BK-S2] cerrado, bloqueado, lleno y pasado con su status (y 0 libres)", async () => {
    asUser(A.userId);
    const res = await listAvailableDays({ practitionerId: A.practitionerId, serviceId: larga, from: MON, days: 14 });
    if (!res.ok) throw new Error(res.error);
    const by = Object.fromEntries(res.data.map((d) => [d.dayKey, d]));
    expect(by[MON]).toEqual({ dayKey: MON, free: 0, status: "closed" });
    expect(by[LOCKED_TUE]).toEqual({ dayKey: LOCKED_TUE, free: 0, status: "locked" });
    expect(by[TUE]).toEqual({ dayKey: TUE, free: 0, status: "full" }); // Larga 11-12 pisa el único 9-13 (cupo 1)

    const late = await listAvailableDays({ practitionerId: A.practitionerId, serviceId: larga, from: CLOSED_TUE, days: 8 });
    if (!late.ok) throw new Error(late.error);
    const byLate = Object.fromEntries(late.data.map((d) => [d.dayKey, d]));
    expect(byLate[CLOSED_TUE]).toEqual({ dayKey: CLOSED_TUE, free: 0, status: "closed" });
    expect(byLate[FULL_TUE]).toEqual({ dayKey: FULL_TUE, free: 0, status: "full" });

    const past = await listAvailableDays({ practitionerId: A.practitionerId, serviceId: A.serviceId, from: "2025-11-03", days: 7 });
    if (!past.ok) throw new Error(past.error);
    expect(past.data).toHaveLength(7);
    expect(past.data.every((d) => d.status === "past" && d.free === 0)).toBe(true);
  });

  it("[GA-BK-S3] ids de otro consultorio → error explícito", async () => {
    asUser(A.userId);
    const base = { practitionerId: A.practitionerId, serviceId: A.serviceId, from: TUE, days: 3 };
    const cases: [Record<string, string>, string][] = [
      [{ practitionerId: B.practitionerId }, "Profesional inválido."],
      [{ serviceId: B.serviceId }, "Servicio inválido."],
      [{ locationId: locOfB }, "Sede inválida."],
      [{ patientId: patientOfB }, "Paciente inválido."],
    ];
    for (const [over, msg] of cases) {
      const res = await listAvailableDays({ ...base, ...over });
      expect(res).toEqual({ ok: false, error: msg });
    }
  });

  it("[GA-BK-S4] servicio archivado → rechazado", async () => {
    asUser(A.userId);
    const res = await listAvailableDays({ practitionerId: A.practitionerId, serviceId: archived, from: TUE, days: 7 });
    expect(res).toEqual({ ok: false, error: ARCHIVE_COPY.serviceArchived });
  });

  it("[GA-BK-S5] tope de 14 días", async () => {
    asUser(A.userId);
    const base = { practitionerId: A.practitionerId, serviceId: A.serviceId, from: MON };
    expect((await listAvailableDays({ ...base, days: 15 })).ok).toBe(false);
    expect((await listAvailableDays({ ...base, days: 0 })).ok).toBe(false);
    expect((await listAvailableDays({ ...base, from: "2027-02-30", days: 3 })).ok).toBe(false);
    const ok = await listAvailableDays({ ...base, days: 14 });
    if (!ok.ok) throw new Error(ok.error);
    expect(ok.data.map((d) => d.dayKey)).toEqual([
      "2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-13", "2027-03-14",
      "2027-03-15", "2027-03-16", "2027-03-17", "2027-03-18", "2027-03-19", "2027-03-20", "2027-03-21",
    ]);
  });
});

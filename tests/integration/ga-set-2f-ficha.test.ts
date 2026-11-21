/**
 * [GA-SET-2F-6] GA SET-2F (corrida 7, ola 2; C-SET7 «La ficha del profesional, igual por las dos puertas»): las reglas de
 * cancelación, seña y cargo por ausencia de un profesional se editan por dos puertas que montan el MISMO
 * `PractitionerPolicySection` y llaman las MISMAS actions:
 *   - Mi agenda › Cancelaciones y cobros (el propio profesional; lee `miAgenda.bookingPolicy.own`);
 *   - Configuración › Profesionales › Cancelaciones y cobros (quien tiene `tenant.sensitive`; lee
 *     `bookingPolicy.practitioners[]`, que la página pasa a `PractitionerPanel` solo con lo delicado).
 * Antes la segunda puerta era la tarjeta «Por profesional» de General (hoy un resumen sin controles). Mudarla no puede
 * ampliar ni achicar los permisos: este test fija que lo guardado por una puerta se lee por la otra (misma fila, mismo
 * `updatedAt` para el CAS) y que las barreras de las actions siguen donde estaban.
 *
 * Sobre el loader REAL (`loadConfiguracionPage(actor, caps)`) y las actions REALES (`setPractitionerBookingPolicy`,
 * `setAbsenceFeeRule`). Corre igual en `test:integration` (kinesoft_app, RLS) y `:owner` (BYPASSRLS, como prod).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { asUser } from "@/tests/helpers/actor";
import { ownerClient, createEphemeralTenant, addPractitioner, addStaff, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { setAbsenceFeeRule } from "@/lib/absence-fee-rules";
import { setPractitionerBookingPolicy } from "@/lib/practitioner-booking-policy";

const RUN = process.env.INTEGRATION === "1";

const FEE = {
  active: true,
  amountKind: "FIXED" as const,
  fixedCents: 250_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: false,
  chargeViaMp: false,
};

describe.skipIf(!RUN)("[GA-SET-2F-6] ficha del profesional: lo que guarda una puerta lo lee la otra", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  let other: { userId: string; practitionerId: string };
  let secretaryUserId: string;

  async function load(userId: string) {
    asUser(userId);
    const actor = await getActor();
    const caps = await capabilitiesForActor(actor);
    return loadConfiguracionPage(actor, caps);
  }
  /** Lo que lee la puerta Profesionales (el Titular) de un profesional. */
  async function viaProfesionales(practitionerId: string) {
    const r = await load(T.userId);
    const row = r.bookingPolicy?.practitioners.find((p) => p.practitionerId === practitionerId);
    if (!row) throw new Error(`sin fila de ${practitionerId} en bookingPolicy`);
    return row;
  }
  /** Lo que lee la puerta Mi agenda del propio profesional. */
  async function viaMiAgenda(userId: string) {
    const own = (await load(userId)).miAgenda?.bookingPolicy?.own;
    if (!own) throw new Error(`sin miAgenda.bookingPolicy de ${userId}`);
    return own;
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    pro = await addPractitioner(db, T, "PRACTITIONER");
    other = await addPractitioner(db, T, "PRACTITIONER");
    secretaryUserId = (await addStaff(db, T, "ASSISTANT", { grantSettings: true })).userId;
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 1440, portalRescheduleMinMinutes: null } });
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await T?.cleanup();
      await db.$disconnect();
    }
  });

  it("plazos: Mi agenda → Profesionales y Profesionales → Mi agenda, con el `updatedAt` de la otra puerta", async () => {
    asUser(pro.userId);
    const a = await setPractitionerBookingPolicy({
      practitionerId: pro.practitionerId,
      cancelMinMinutes: 720,
      rescheduleMinMinutes: null,
      deposit: null,
      expectedUpdatedAt: null,
    });
    expect(a.ok, JSON.stringify(a)).toBe(true);
    const seen = await viaProfesionales(pro.practitionerId);
    expect(seen.policy).toMatchObject({ practitionerId: pro.practitionerId, cancelMinMinutes: 720, rescheduleMinMinutes: null });
    // La misma fila por las dos puertas.
    expect(await viaMiAgenda(pro.userId)).toEqual(seen);

    // El Titular edita desde Profesionales con el `updatedAt` que leyó ahí (el CAS es el mismo).
    asUser(T.userId);
    const b = await setPractitionerBookingPolicy({
      practitionerId: pro.practitionerId,
      cancelMinMinutes: 2880,
      rescheduleMinMinutes: 1440,
      deposit: null,
      expectedUpdatedAt: seen.policy!.updatedAt,
    });
    expect(b.ok, JSON.stringify(b)).toBe(true);
    const mine = await viaMiAgenda(pro.userId);
    expect(mine.policy).toMatchObject({ cancelMinMinutes: 2880, rescheduleMinMinutes: 1440 });

    // Un `updatedAt` viejo (el de antes del Titular) ya no pisa: la otra puerta tiene que releer.
    asUser(pro.userId);
    const stale = await setPractitionerBookingPolicy({
      practitionerId: pro.practitionerId,
      cancelMinMinutes: 60,
      rescheduleMinMinutes: null,
      deposit: null,
      expectedUpdatedAt: seen.policy!.updatedAt,
    });
    expect(stale.ok).toBe(false);
    expect((await viaProfesionales(pro.practitionerId)).policy).toMatchObject({ cancelMinMinutes: 2880 });
  });

  it("cargo por ausencia: lo propio del profesional lo ve el Titular, y lo que cambia el Titular lo ve el profesional", async () => {
    asUser(pro.userId);
    const a = await setAbsenceFeeRule({ practitionerId: pro.practitionerId, expectedOpenId: null, ...FEE });
    expect(a.ok, JSON.stringify(a)).toBe(true);
    const seen = await viaProfesionales(pro.practitionerId);
    expect(seen.feeRule).toMatchObject({ practitionerId: pro.practitionerId, fixedCents: 250_000, onLateCancel: false });

    asUser(T.userId);
    const b = await setAbsenceFeeRule({
      practitionerId: pro.practitionerId,
      expectedOpenId: seen.feeRule!.id,
      ...FEE,
      fixedCents: 400_000,
    });
    expect(b.ok, JSON.stringify(b)).toBe(true);
    expect((await viaMiAgenda(pro.userId)).feeRule).toMatchObject({ fixedCents: 400_000 });
  });

  it("los permisos no cambian: un Profesional no escribe la regla de otro; la Secretaría con «Configuración» tampoco", async () => {
    const before = await viaProfesionales(other.practitionerId);
    for (const who of [pro.userId, secretaryUserId]) {
      asUser(who);
      const p = await setPractitionerBookingPolicy({
        practitionerId: other.practitionerId,
        cancelMinMinutes: 30,
        rescheduleMinMinutes: 30,
        deposit: null,
        expectedUpdatedAt: before.policy?.updatedAt ?? null,
      });
      expect(p.ok, who).toBe(false);
      const f = await setAbsenceFeeRule({ practitionerId: other.practitionerId, expectedOpenId: null, ...FEE });
      expect(f.ok, who).toBe(false);
    }
    const after = await viaProfesionales(other.practitionerId);
    expect(after.policy).toEqual(before.policy);
    expect(after.feeRule).toEqual(before.feeRule);
    // Las puertas tampoco se abren de más: el Profesional no recibe la lista de todos (no ve Profesionales ›
    // Cancelaciones y cobros) y la Secretaría no recibe ni la lista ni Mi agenda.
    const asPro = await load(pro.userId);
    expect(asPro.bookingPolicy).toBeNull();
    expect(JSON.stringify(asPro.miAgenda?.bookingPolicy)).not.toContain(other.practitionerId);
    const asSec = await load(secretaryUserId);
    expect(asSec.bookingPolicy).toBeNull();
    expect(asSec.miAgenda).toBeNull();
  });
});

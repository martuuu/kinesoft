/**
 * [AUS-U3] BC3 W3 · Configuración (consultorio) y «Mi agenda» (profesional): plazos, seña y cargo por ausencia con
 * «Usar la del consultorio» (C-AUS1, decisiones 15 y 33; D-AUS-13/14/15/22; E15 «Configuración +1 declarada»).
 *
 * Sobre el loader REAL de la página (`loadConfiguracionPage(actor, caps)`), con las filas escritas por las actions REALES
 * de AUS-CFG (`setAbsenceFeeRule`, `setPractitionerBookingPolicy`). Corre igual en `test:integration` (kinesoft_app,
 * RLS), `:owner` (BYPASSRLS, como prod: el `where tenantId` a mano es la única barrera) y `:service`.
 *
 *   [AUS-U3-1] Titular (con «Cobros online»): `bookingPolicy` = el consultorio (plazos del Tenant, seña de
 *              `BookingPaymentPolicy`, multa vigente) + una fila por profesional que atiende, con su override y su multa
 *              crudos (sin resolver herencia) y si tiene con qué cobrar una seña (TP-D8). Su «Mi agenda» trae lo suyo.
 *   [AUS-U3-2] Profesional sin delegaciones: sin `bookingPolicy` (no es de Configuración); «Mi agenda» trae el
 *              consultorio (plazos, seña, multa) + SOLO lo suyo, con la seña del consultorio en la MISMA sentencia que
 *              la anticipación (+1 en total: la de AUS-CFG).
 *   [AUS-U3-3] Secretaria con «Configuración» y Facturación: nada de esto (ni la sección ni «Mi agenda»).
 *   [AUS-U3-4] Aislamiento: ninguna fila ni regla del otro consultorio.
 *   [AUS-U3-5] Sin cobros online (MP_CONNECT_MODE=off): la seña no viaja (null) y no se pregunta por la cuenta; la
 *              multa y los plazos sí (se cobran a mano).
 *   [AUS-U3-6] Presupuesto: 1 tx; +1 sentencia sobre la medición sin BC3 para el Titular y para el Profesional (E15).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import type { PrismaClient } from "@prisma/client";
import { measure } from "@/tests/helpers/query-counter";
import { asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  addStaff,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { connectFakeAccount, installFakeMp, setPaymentPolicy, type InstalledFakeMp } from "@/tests/helpers/mp-connect-fake";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { setAbsenceFeeRule } from "@/lib/absence-fee-rules";
import { setPractitionerBookingPolicy } from "@/lib/practitioner-booking-policy";

const RUN = process.env.INTEGRATION === "1";

const CLINIC_RULE = {
  active: true,
  amountKind: "FIXED" as const,
  fixedCents: 500_000,
  percentBps: null,
  onNoShow: true,
  onLateCancel: true,
  chargeViaMp: true,
};
const OWN_RULE = {
  active: true,
  amountKind: "PERCENT" as const,
  fixedCents: null,
  percentBps: 5000,
  onNoShow: true,
  onLateCancel: false,
  chargeViaMp: false,
};

describe.skipIf(!RUN)("[AUS-U3] /configuracion: plazos, seña y cargo por ausencia (consultorio y «Mi agenda»)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let U: EphemeralTenant;
  let pro: { userId: string; practitionerId: string };
  let other: { userId: string; practitionerId: string };
  let secretaryUserId: string;
  let billingUserId: string;
  let fake: InstalledFakeMp;
  let clinicRuleId: string;
  let ownRuleId: string;

  async function load(userId: string) {
    asUser(userId);
    const actor = await getActor();
    const caps = await capabilitiesForActor(actor);
    return measure(() => loadConfiguracionPage(actor, caps));
  }

  beforeAll(async () => {
    fake = installFakeMp();
    db = ownerClient();
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    U = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    pro = await addPractitioner(db, T, "PRACTITIONER");
    other = await addPractitioner(db, T, "PRACTITIONER");
    secretaryUserId = (await addStaff(db, T, "ASSISTANT", { grantSettings: true })).userId;
    billingUserId = (await addStaff(db, T, "BILLING", { grantSettings: true, grantBilling: true })).userId;
    await db.tenant.update({ where: { id: T.tenantId }, data: { portalCancelMinMinutes: 1440, portalRescheduleMinMinutes: null } });
    await setPaymentPolicy(db, T.tenantId, { mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000 });
    // El Titular tiene cuenta; `pro` no (y el consultorio no presta la suya): su seña REQUIRED no tendría con qué cobrar.
    await connectFakeAccount(db, T, { seller: 1 });

    asUser(T.userId);
    const c = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...CLINIC_RULE });
    if (!c.ok || !c.data.id) throw new Error(`clinic rule: ${JSON.stringify(c)}`);
    clinicRuleId = c.data.id;
    asUser(pro.userId);
    const o = await setAbsenceFeeRule({ practitionerId: pro.practitionerId, expectedOpenId: null, ...OWN_RULE });
    if (!o.ok || !o.data.id) throw new Error(`own rule: ${JSON.stringify(o)}`);
    ownRuleId = o.data.id;
    const p = await setPractitionerBookingPolicy({
      practitionerId: pro.practitionerId,
      cancelMinMinutes: 720,
      rescheduleMinMinutes: null,
      deposit: { mode: "REQUIRED", kind: "FIXED", fixedCents: 300_000, percentBps: null },
      expectedUpdatedAt: null,
    });
    if (!p.ok) throw new Error(`policy: ${JSON.stringify(p)}`);
    // Ruido del otro consultorio: no se tiene que ver nunca.
    asUser(U.userId);
    await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...CLINIC_RULE, fixedCents: 777_700 });
    await setPractitionerBookingPolicy({
      practitionerId: U.practitionerId,
      cancelMinMinutes: 60,
      rescheduleMinMinutes: 60,
      deposit: null,
      expectedUpdatedAt: null,
    });
  }, 60_000);

  afterAll(async () => {
    fake?.uninstall();
    if (db) {
      for (const t of [T, U]) await t?.cleanup();
      await db.$disconnect();
    }
  });

  it("[AUS-U3-1] Titular: el consultorio + una fila por profesional (crudas) y su «Mi agenda»", async () => {
    const { result: r, m } = await load(T.userId);
    expect(m.transactions).toBeLessThanOrEqual(3);
    const bp = r.bookingPolicy;
    expect(bp).not.toBeNull();
    expect(bp!.clinic.cancelMinMinutes).toBe(1440);
    expect(bp!.clinic.rescheduleMinMinutes).toBeNull();
    expect(bp!.clinic.deposit).toMatchObject({ mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000 });
    expect(bp!.clinic.feeRule).toMatchObject({ id: clinicRuleId, practitionerId: null, fixedCents: 500_000, active: true });

    const ids = bp!.practitioners.map((p) => p.practitionerId);
    expect(ids).toEqual(r.practitioners.map((p) => p.id));
    const mine = bp!.practitioners.find((p) => p.practitionerId === pro.practitionerId)!;
    expect(mine.name).toBe(r.practitioners.find((p) => p.id === pro.practitionerId)!.name);
    expect(mine.policy).toMatchObject({
      practitionerId: pro.practitionerId,
      cancelMinMinutes: 720,
      rescheduleMinMinutes: null,
      deposit: { mode: "REQUIRED", kind: "FIXED", fixedCents: 300_000, percentBps: null },
    });
    expect(typeof mine.policy!.updatedAt).toBe("string");
    expect(mine.feeRule).toMatchObject({ id: ownRuleId, amountKind: "PERCENT", percentBps: 5000, onLateCancel: false });
    // TP-D8: REQUIRED sin cuenta propia y sin la del consultorio → no tiene con qué cobrar.
    expect(mine.depositAccountReady).toBe(false);
    const titular = bp!.practitioners.find((p) => p.practitionerId === T.practitionerId)!;
    expect(titular.policy).toBeNull();
    expect(titular.feeRule).toBeNull();
    expect(titular.depositAccountReady).toBe(true);
    const otherRow = bp!.practitioners.find((p) => p.practitionerId === other.practitionerId)!;
    expect(otherRow).toMatchObject({ policy: null, feeRule: null, depositAccountReady: false });

    // Su «Mi agenda» (el Titular atiende): el consultorio + lo suyo (nada).
    expect(r.miAgenda?.bookingPolicy?.clinic).toEqual(bp!.clinic);
    expect(r.miAgenda?.bookingPolicy?.own).toEqual(titular);
  });

  it("[AUS-U3-2] Profesional sin delegaciones: «Mi agenda» con el consultorio y SOLO lo suyo", async () => {
    const { result: r, m } = await load(pro.userId);
    expect(m.transactions).toBeLessThanOrEqual(1);
    expect(r.bookingPolicy).toBeNull();
    const mine = r.miAgenda?.bookingPolicy;
    expect(mine).toBeTruthy();
    expect(mine!.clinic.cancelMinMinutes).toBe(1440);
    expect(mine!.clinic.rescheduleMinMinutes).toBeNull();
    expect(mine!.clinic.deposit).toMatchObject({ mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000, useClinicAccount: false });
    expect(mine!.clinic.feeRule).toMatchObject({ id: clinicRuleId, fixedCents: 500_000 });
    expect(mine!.own.practitionerId).toBe(pro.practitionerId);
    expect(mine!.own.policy).toMatchObject({ cancelMinMinutes: 720, deposit: { mode: "REQUIRED", kind: "FIXED" } });
    expect(mine!.own.feeRule?.id).toBe(ownRuleId);
    expect(mine!.own.depositAccountReady).toBe(false);
    // La anticipación del consultorio sigue llegando (la misma sentencia ahora trae también plazos y seña).
    expect(r.miAgenda?.tenantPublicMinLeadMinutes).toBe(
      (await db.tenant.findUniqueOrThrow({ where: { id: T.tenantId }, select: { publicMinLeadMinutes: true } })).publicMinLeadMinutes
    );
    // Nada del otro profesional.
    expect(JSON.stringify(r)).not.toContain(other.practitionerId);
  });

  it("[AUS-U3-3] Secretaria y Facturación (con «Configuración»): ni la sección ni «Mi agenda»", async () => {
    for (const who of [secretaryUserId, billingUserId]) {
      const { result: r } = await load(who);
      expect(r.bookingPolicy, who).toBeNull();
      expect(r.miAgenda, who).toBeNull();
    }
  });

  it("[AUS-U3-4] aislamiento: nada del otro consultorio", async () => {
    for (const who of [T.userId, pro.userId]) {
      const { result: r } = await load(who);
      const blob = JSON.stringify({ bp: r.bookingPolicy, mine: r.miAgenda?.bookingPolicy });
      expect(blob).not.toContain(U.tenantId);
      expect(blob).not.toContain(U.practitionerId);
      expect(blob).not.toContain("777700");
    }
  });

  it("[AUS-U3-5] sin cobros online: la seña no viaja; plazos y multa sí", async () => {
    const prev = process.env.MP_CONNECT_MODE;
    process.env.MP_CONNECT_MODE = "off";
    try {
      for (const who of [T.userId, pro.userId]) {
        const { result: r } = await load(who);
        const mine = r.miAgenda?.bookingPolicy;
        expect(mine?.clinic.deposit, who).toBeNull();
        expect(mine?.clinic.cancelMinMinutes, who).toBe(1440);
        expect(mine?.clinic.feeRule?.id, who).toBe(clinicRuleId);
        expect(mine?.own.depositAccountReady, who).toBeNull();
      }
      const { result: t } = await load(T.userId);
      expect(t.bookingPolicy?.clinic.deposit).toBeNull();
      expect(t.bookingPolicy?.practitioners.every((p) => p.depositAccountReady === null)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.MP_CONNECT_MODE;
      else process.env.MP_CONNECT_MODE = prev;
    }
  });

  it("[AUS-U3-6] presupuesto: 1 tx; la seña del consultorio en «Mi agenda» no suma sentencias", async () => {
    // Con cobros online, el Profesional suma SOLO la lectura de su cuenta («Mi Mercado Pago», de siempre): la seña del
    // consultorio viaja en la misma sentencia que la anticipación y los plazos (LEFT JOIN), no en una aparte. La única
    // sentencia nueva de BC3 es `loadBookingPolicyConfigInTx` (E15), declarada en `pf2-config-budget`.
    const on = await load(pro.userId);
    const prev = process.env.MP_CONNECT_MODE;
    process.env.MP_CONNECT_MODE = "off";
    let off: Awaited<ReturnType<typeof load>>;
    try {
      off = await load(pro.userId);
    } finally {
      if (prev === undefined) delete process.env.MP_CONNECT_MODE;
      else process.env.MP_CONNECT_MODE = prev;
    }
    console.info(`[AUS-U3-6] Profesional: ${on.m.statements} sentencias con cobros online · ${off.m.statements} sin`);
    expect(on.m.transactions).toBeLessThanOrEqual(1);
    expect(off.m.transactions).toBeLessThanOrEqual(1);
    expect(on.m.statements - off.m.statements).toBe(1);
  });
});

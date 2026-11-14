/**
 * [REP-Q8] [REP-Q9] · BC1 Reportes · bloque (d) «Por cobrar y obras sociales» (REP-Q3). Corre en los 3 roles
 * (`test:integration` = `kinesoft_app` con RLS; `:owner` = BYPASSRLS como prod; `:service`) y con TZ=UTC.
 *
 * Símbolo REAL: `loadReportReceivablesBlock` (`lib/reports/receivables-internal.ts`) con el alcance real
 * (`reportScopeFor`). Los montos esperados salen a mano de la escalera de `lib/copago.ts` (no se recalculan con ella).
 *
 *   [REP-Q8a] Copagos por antigüedad: tramos 0-30 / 31-60 / 61-90 / 90+ contra el día AR de hoy (el 19/09 23:30 AR son
 *             31 días aunque en UTC sea el 20/09), más de 12 meses fuera; escalera real (OS, override del turno,
 *             «Particular», precio del profesional, invitado); pagado, cancelado, ausente y sin llegar fuera; archivado
 *             fuera.
 *   [REP-Q8b] F2 «Lo paga la obra social» (copago 0 en el turno): sale de copagos y su sesión SIGUE en obras sociales.
 *   [REP-Q8c] Obras sociales sin liquidar por OS × mes AR × arancel: confirmada (`insurerPaidAt`) fuera, inactiva
 *             adentro (D-REP-2), sin arancel → `cents: null`, archivado fuera.
 *   [REP-Q9a] Alcance: Secretaria = mismos conteos, TODOS los centavos null; Profesional = solo SUS turnos (con montos);
 *             `?pro` de la vista de equipo; soporte = null sin consultar.
 *   [REP-Q9b] Otro consultorio nunca (con BYPASSRLS el `tenantId` a mano es la barrera).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient, Role } from "@prisma/client";
import { SUPPORT_CAPS, capabilitiesForMember, type Capability } from "@/lib/capabilities";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import type { ReportReceivablesBlock } from "@/lib/reports/report-types";
import {
  addInsurer,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const ar = (s: string) => new Date(`${s}-03:00`);
const NOW = ar("2026-10-20T18:00:00");

function caps(role: Role) {
  return capabilitiesForMember({
    role,
    clinical: role === "OWNER" || role === "PRACTITIONER",
    grantSettings: false,
    grantBilling: false,
    grantCoOwner: false,
  });
}

type Bk = {
  patientId: string | null;
  at: string;
  status?: "CONFIRMED" | "COMPLETED" | "CANCELLED" | "NO_SHOW";
  practitionerId?: string;
  copagoCents?: number | null;
  paid?: boolean;
  arrived?: boolean;
  insurerPaid?: boolean;
};

describe.skipIf(!RUN)("[REP-Q8] [REP-Q9] Reportes · Por cobrar y obras sociales (d)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let P1: string;
  let P2: string;
  let OSDE: string;
  let IOMA: string;
  let SIN: string;

  async function patient(t: EphemeralTenant, coverage: { insurerId: string; insurer: string } | null, archived = false) {
    const p = await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: "Paciente",
        lastName: `Deuda ${uniqueSuffix()}`,
        documentId: `DNI-${uniqueSuffix()}`,
        archivedAt: archived ? ar("2026-10-15T10:00:00") : null,
        assignedPractitionerId: null,
      },
    });
    if (coverage) await db.coverage.create({ data: { patientId: p.id, ...coverage } });
    return p.id;
  }

  async function booking(t: EphemeralTenant, b: Bk) {
    const at = ar(b.at);
    await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: b.patientId,
        guestName: b.patientId ? null : "Invitado Mostrador",
        practitionerId: b.practitionerId ?? t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: at,
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: b.status ?? "COMPLETED",
        copagoCents: b.copagoCents ?? null,
        ...(b.paid
          ? { paymentStatus: "PAID" as const, copagoPaidAt: at, copagoPaymentMethod: "CASH" as const, copagoCollectedById: t.userId }
          : {}),
        arrivedAt: b.arrived ? at : null,
        insurerPaidAt: b.insurerPaid ? at : null,
      },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    P1 = T.practitionerId;
    P2 = (await addPractitioner(db, T)).practitionerId;
    // «Particular» del consultorio con copago $20; el servicio de la factory cuesta $50.
    await db.insurer.update({ where: { id: T.particularInsurerId }, data: { copagoCents: 2000 } });
    OSDE = await addInsurer(db, T, { name: "OSDE", copagoCents: 1000, fixedFeeCents: 5000 });
    IOMA = await addInsurer(db, T, { name: "IOMA", copagoCents: 0, fixedFeeCents: 3000 });
    await db.insurer.update({ where: { id: IOMA }, data: { active: false } }); // D-REP-2: inactiva sigue contando
    SIN = await addInsurer(db, T, { name: "Sin Arancel", copagoCents: 0, fixedFeeCents: 0 });
    // P2 cobra $45 el servicio (CF3, precio del profesional: para el particular va antes que «Particular»).
    await db.practitionerService.create({
      data: { tenantId: T.tenantId, practitionerId: P2, serviceId: T.serviceId, priceCents: 4500 },
    });

    const pA = await patient(T, { insurerId: OSDE, insurer: "OSDE" });
    const pB = await patient(T, null); // particular sin cobertura
    const pC = await patient(T, { insurerId: IOMA, insurer: "IOMA" });
    const pS = await patient(T, { insurerId: SIN, insurer: "Sin Arancel" });
    const pZ = await patient(T, { insurerId: OSDE, insurer: "OSDE" }, true); // archivado

    const bookings: Bk[] = [
      // Copagos que se deben.
      { patientId: pA, at: "2026-10-15T10:00:00" }, // c1: OS → $10, 0-30; + OSDE oct
      { patientId: pB, at: "2026-09-10T10:00:00" }, // c2: Particular $20, 31-60
      { patientId: pB, at: "2026-08-10T10:00:00", copagoCents: 3000 }, // c3: override $30, 61-90
      { patientId: pB, at: "2026-05-01T10:00:00" }, // c4: $20, 90+
      { patientId: pB, at: "2026-10-18T10:00:00", status: "CONFIRMED", arrived: true }, // c9: llegó → $20, 0-30
      { patientId: null, at: "2026-10-16T10:00:00" }, // c15: invitado → Particular $20, 0-30
      { patientId: pB, at: "2026-10-17T10:00:00", practitionerId: P2 }, // c18: precio de P2 $45, 0-30
      { patientId: pA, at: "2026-09-19T23:30:00" }, // c16: 31 días en AR (30 en UTC) → 31-60; + OSDE sep
      // Copagos que NO se deben.
      { patientId: pB, at: "2025-09-01T10:00:00" }, // c5: más de 12 meses
      { patientId: pB, at: "2026-10-01T10:00:00", paid: true }, // c6: cobrado
      { patientId: pB, at: "2026-10-02T10:00:00", status: "CANCELLED" }, // c7
      { patientId: pB, at: "2026-10-03T10:00:00", status: "NO_SHOW" }, // c7b
      { patientId: pB, at: "2026-10-19T10:00:00", status: "CONFIRMED" }, // c8: no llegó ni se atendió
      { patientId: pA, at: "2026-10-12T10:00:00", copagoCents: 0 }, // c10: F2 «Lo paga la obra social»; + OSDE oct
      { patientId: pC, at: "2026-09-05T10:00:00", practitionerId: P2 }, // c11: IOMA copago 0; + IOMA sep (P2)
      { patientId: pA, at: "2026-10-14T10:00:00", paid: true, insurerPaid: true }, // c12: todo cobrado
      { patientId: pZ, at: "2026-10-10T10:00:00" }, // c13: archivado (ni copago ni OS)
      { patientId: pS, at: "2026-10-11T10:00:00", paid: true }, // c14: OS sin arancel; + Sin Arancel oct
      { patientId: pA, at: "2026-10-19T09:00:00", status: "CONFIRMED", paid: true }, // c19: CONFIRMED pasado → OS oct
      { patientId: pA, at: "2026-10-27T10:00:00", status: "CONFIRMED" }, // c20: futuro: ni copago ni OS
    ];
    for (const b of bookings) await booking(T, b);

    // Otro consultorio: la misma deuda (una fuga se vería como el doble).
    const oA = await patient(O, null);
    await booking(O, { patientId: oA, at: "2026-10-15T10:00:00", copagoCents: 7777 });
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  async function load(c: ReadonlySet<Capability>, practitionerId: string | null, opts: { pro?: string; support?: boolean } = {}) {
    const scope = reportScopeFor(
      { caps: c, practitionerId, support: opts.support ?? false },
      { requestedPro: opts.pro ?? null, teamPractitionerIds: [P1, P2] }
    );
    return loadReportReceivablesBlock({ tenantId: T.tenantId, scope, now: NOW });
  }
  async function data(c: ReadonlySet<Capability>, practitionerId: string | null, opts: { pro?: string; support?: boolean } = {}) {
    const res = await load(c, practitionerId, opts);
    if (!res || !res.ok) throw new Error(`bloque roto: ${JSON.stringify(res)}`);
    return res.data;
  }
  const insurerRow = (b: ReportReceivablesBlock, id: string, monthKey: string) =>
    b.insurer.find((r) => r.insurerId === id && r.monthKey === monthKey);

  it("[REP-Q8a] copagos por antigüedad AR con la escalera real; pagados, cancelados, sin llegar y archivados fuera", async () => {
    const b = await data(caps("OWNER"), P1);
    expect(b.amounts).toBe(true);
    expect(b.copagos).toEqual([
      { bucket: "0-30", count: 4, cents: 1000 + 2000 + 2000 + 4500 },
      { bucket: "31-60", count: 2, cents: 2000 + 1000 },
      { bucket: "61-90", count: 1, cents: 3000 },
      { bucket: "90+", count: 1, cents: 2000 },
    ]);
    expect(b.copagosTotal).toEqual({ count: 8, cents: 17500 });
  });

  it("[REP-Q8b] F2 «Lo paga la obra social»: fuera de copagos, su sesión sigue pendiente en la OS", async () => {
    const b = await data(caps("OWNER"), P1);
    // OSDE octubre: c1 + c10 (F2) + c19 (CONFIRMED pasado); c12 ya confirmada no.
    expect(insurerRow(b, OSDE, "2026-10")).toEqual({
      insurerId: OSDE,
      insurerName: "OSDE",
      monthKey: "2026-10",
      sessions: 3,
      cents: 15000,
      // BC3 · 4B (C-4B/P4): el copago que tomó la OS (ninguno en este fixture).
      copagoInsurerCents: 0,
    });
    // Ningún tramo de copagos tiene los $10 de c10 de más (lo fija el total exacto de [REP-Q8a]).
    expect(b.copagosTotal.count).toBe(8);
  });

  it("[REP-Q8c] obras sociales sin liquidar por OS × mes AR × arancel (inactiva adentro, sin arancel → null)", async () => {
    const b = await data(caps("OWNER"), P1);
    expect(b.insurer).toEqual([
      { insurerId: IOMA, insurerName: "IOMA", monthKey: "2026-09", sessions: 1, cents: 3000, copagoInsurerCents: 0 },
      { insurerId: OSDE, insurerName: "OSDE", monthKey: "2026-09", sessions: 1, cents: 5000, copagoInsurerCents: 0 },
      { insurerId: OSDE, insurerName: "OSDE", monthKey: "2026-10", sessions: 3, cents: 15000, copagoInsurerCents: 0 },
      { insurerId: SIN, insurerName: "Sin Arancel", monthKey: "2026-10", sessions: 1, cents: null, copagoInsurerCents: 0 },
    ]);
    expect(b.insurerTotal).toEqual({ sessions: 6, cents: 23000 });
  });

  it("[REP-Q9a] alcance: Secretaria solo conteos, Profesional lo suyo, ?pro, soporte null", async () => {
    const owner = await data(caps("OWNER"), P1);

    const sec = await data(caps("ASSISTANT"), null);
    expect(sec.amounts).toBe(false);
    expect(sec.copagos.map((r) => [r.bucket, r.count, r.cents])).toEqual(owner.copagos.map((r) => [r.bucket, r.count, null]));
    expect(sec.copagosTotal).toEqual({ count: 8, cents: null });
    expect(sec.insurer.map((r) => r.cents)).toEqual([null, null, null, null]);
    expect(sec.insurerTotal).toEqual({ sessions: 6, cents: null });
    // Ningún monto viaja en el payload de la Secretaria (solo conteos).
    for (const n of [1000, 2000, 3000, 4500, 5000, 15000, 17500, 23000]) expect(JSON.stringify(sec)).not.toContain(String(n));

    // Profesional P1: SUS turnos (sin c18 ni c11, que son de P2), con montos.
    const prof = await data(caps("PRACTITIONER"), P1);
    expect(prof.amounts).toBe(true);
    expect(prof.copagos[0]).toEqual({ bucket: "0-30", count: 3, cents: 5000 });
    expect(prof.copagosTotal).toEqual({ count: 7, cents: 13000 });
    expect(prof.insurer.some((r) => r.insurerId === IOMA)).toBe(false);
    expect(prof.insurerTotal).toEqual({ sessions: 5, cents: 20000 });
    // Un `?pro` de colega no le abre nada.
    expect(await data(caps("PRACTITIONER"), P1, { pro: P2 })).toEqual(prof);

    // Vista de equipo filtrada por P2.
    const pro2 = await data(caps("OWNER"), P1, { pro: P2 });
    expect(pro2.copagosTotal).toEqual({ count: 1, cents: 4500 });
    expect(pro2.insurer).toEqual([{ insurerId: IOMA, insurerName: "IOMA", monthKey: "2026-09", sessions: 1, cents: 3000, copagoInsurerCents: 0 }]);

    // Soporte (BO2-E): vista de equipo SIN montos, como la Secretaria (sin plata por `revenueScopeFor`).
    const sup = await data(SUPPORT_CAPS, null, { support: true });
    expect(sup.amounts).toBe(false);
    expect(sup.copagosTotal.cents).toBeNull();
  });

  it("[REP-Q9b] sin alcance (`receivables.none`) → null sin abrir tx; otro consultorio nunca", async () => {
    const none = await loadReportReceivablesBlock({ tenantId: T.tenantId, scope: { receivables: { kind: "none" } }, now: NOW });
    expect(none).toBeNull();
    const b = await data(caps("OWNER"), P1);
    expect(JSON.stringify(b)).not.toContain("7777");
    expect(b.copagosTotal.count).toBe(8);
  });
});

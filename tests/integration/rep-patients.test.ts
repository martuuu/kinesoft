/**
 * [REP-Q6] [REP-Q7] · BC1 Reportes · bloque (c) «Pacientes» (REP-Q3). Corre en los 3 roles (`test:integration` =
 * `kinesoft_app` con RLS; `:owner` = BYPASSRLS como prod; `:service`) y con TZ=UTC.
 *
 * Símbolo REAL: `loadReportPatientsBlock` (`lib/reports/patients-internal.ts`: su tx, su `statement_timeout` y sus
 * sentencias) con el alcance real (`reportScopeFor` sobre `capabilitiesForMember` / `SUPPORT_CAPS`) y el período real
 * (`reportPeriodFor`). Nada se mockea salvo lo del setup (sesión y `next/cache`).
 *
 *   [REP-Q6a] Nuevos (C-IMP9): `createdAt` en el mes AR, sin `importBatchId`, sin `externalSource`, sin archivados; el
 *             borde del mes es el de AR (el 30/09 23:30 AR es septiembre aunque en UTC sea octubre).
 *   [REP-Q6b] Activos y por cobertura vigente: realizado = COMPLETED o CONFIRMED ya pasado; ausentes, futuros, archivados
 *             y el turno del 30/09 23:30 AR fuera; catálogo / texto libre / «Particular».
 *   [REP-Q7a] «Para reactivar» (D-REP-1): 6 meses, sin turno futuro (un cancelado o una reserva vencida del turnero no
 *             cuentan), con teléfono; nombre corto; nada de apellidos enteros en el bloque.
 *   [REP-Q7b] Alcance: `?pro`, Profesional (agregados del consultorio + SU lista), Secretaria (lista sí), soporte (sin
 *             lista ni teléfonos).
 *   [REP-Q7c] Otro consultorio nunca (con BYPASSRLS el `tenantId` a mano es la barrera).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient, Role } from "@prisma/client";
import { SUPPORT_CAPS, capabilitiesForMember, type Capability } from "@/lib/capabilities";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { parseReportSearchParams, reportPeriodFor } from "@/lib/reports/report-period";
import { loadReportPatientsBlock } from "@/lib/reports/patients-internal";
import type { ReportPatientsBlock } from "@/lib/reports/report-types";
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
const TODAY = "2026-10-20";

function caps(role: Role, extra: Partial<{ clinical: boolean; grantBilling: boolean }> = {}) {
  return capabilitiesForMember({
    role,
    clinical: extra.clinical ?? (role === "OWNER" || role === "PRACTITIONER"),
    grantSettings: false,
    grantBilling: extra.grantBilling ?? false,
    grantCoOwner: false,
  });
}

describe.skipIf(!RUN)("[REP-Q6] [REP-Q7] Reportes · Pacientes (c)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let O: EphemeralTenant;
  let P1: string;
  let P2: string;
  const ids: Record<string, string> = {};
  /** Apellidos enteros sembrados: ninguno puede viajar en el bloque (C-REP3, nombre corto). */
  const lastNames: string[] = [];

  async function patient(
    t: EphemeralTenant,
    key: string,
    data: {
      createdAt?: Date;
      phone?: string;
      archived?: boolean;
      importBatchId?: string;
      external?: boolean;
      coverage?: { insurerId?: string; insurer: string };
    } = {}
  ): Promise<string> {
    const lastName = `Apellidolargo${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}`;
    if (t === T) lastNames.push(lastName);
    const p = await db.patient.create({
      data: {
        tenantId: t.tenantId,
        firstName: key.toUpperCase(),
        lastName,
        phone: data.phone,
        documentId: `DNI-${uniqueSuffix()}`,
        createdAt: data.createdAt ?? ar("2026-01-05T10:00:00"),
        archivedAt: data.archived ? ar("2026-10-15T10:00:00") : null,
        importBatchId: data.importBatchId,
        ...(data.external ? { externalSource: "drapp", externalId: `ext-${uniqueSuffix()}` } : {}),
        assignedPractitionerId: null,
      },
    });
    if (data.coverage) {
      await db.coverage.create({
        data: { patientId: p.id, insurer: data.coverage.insurer, insurerId: data.coverage.insurerId ?? null },
      });
    }
    if (t === T) ids[key] = p.id;
    return p.id;
  }

  async function booking(
    t: EphemeralTenant,
    patientId: string,
    at: Date,
    status: "PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "NO_SHOW",
    opts: { practitionerId?: string; publicHold?: boolean } = {}
  ) {
    await db.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        practitionerId: opts.practitionerId ?? t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: at,
        durationMin: 45,
        status,
        // Reserva del turnero vencida sin pagar (CF4 E2): `pub:` + PENDING UNPAID + creada hace más de 25 min.
        idempotencyKey: opts.publicHold ? `pub:${t.tenantId}:${randomUUID()}` : randomUUID(),
        ...(opts.publicHold ? { createdAt: ar("2026-10-20T10:00:00"), paymentStatus: "UNPAID" as const } : {}),
      },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
    O = await createEphemeralTenant(db);
    P1 = T.practitionerId;
    P2 = (await addPractitioner(db, T)).practitionerId;
    const osde = await addInsurer(db, T, { name: `OSDE ${uniqueSuffix()}`, fixedFeeCents: 5000 });
    ids.osde = osde;
    const batch = await db.patientImportBatch.create({
      data: {
        id: `pib-${uniqueSuffix()}`,
        tenantId: T.tenantId,
        status: "COMMITTED",
        source: "drapp",
        fileKind: "csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        createdById: T.userId,
        purgeAfter: ar("2027-01-01T00:00:00"),
      },
    });

    // ── Nuevos (C-IMP9) ──
    await patient(T, "n0", { createdAt: ar("2026-09-30T23:30:00") }); // septiembre en AR (octubre en UTC)
    await patient(T, "n0b", { createdAt: ar("2026-09-15T10:00:00") });
    await patient(T, "n1", { createdAt: ar("2026-10-01T00:30:00") }); // octubre en AR (03:30 UTC)
    await patient(T, "n2", { createdAt: ar("2026-10-31T23:59:00") }); // octubre en AR (noviembre en UTC)
    await patient(T, "imp", { createdAt: ar("2026-10-10T10:00:00"), importBatchId: batch.id });
    await patient(T, "ext", { createdAt: ar("2026-10-10T10:00:00"), external: true });
    await patient(T, "arch", { createdAt: ar("2026-10-10T10:00:00"), archived: true });

    // ── Activos de octubre ──
    const a1 = await patient(T, "a1", { coverage: { insurerId: osde, insurer: "OSDE" } });
    await booking(T, a1, ar("2026-10-05T10:00:00"), "COMPLETED");
    const a2 = await patient(T, "a2", { coverage: { insurer: "  Mutual Texto  " } });
    await booking(T, a2, ar("2026-10-19T10:00:00"), "CONFIRMED", { practitionerId: P2 }); // ya pasó → realizado
    const a8 = await patient(T, "a8", { coverage: { insurerId: T.particularInsurerId, insurer: "Particular" } });
    await booking(T, a8, ar("2026-10-08T10:00:00"), "COMPLETED", { practitionerId: P2 });
    const a3 = await patient(T, "a3");
    await booking(T, a3, ar("2026-10-06T10:00:00"), "NO_SHOW");
    const a4 = await patient(T, "a4");
    await booking(T, a4, ar("2026-10-25T10:00:00"), "CONFIRMED"); // futuro
    const a5 = await patient(T, "a5", { archived: true });
    await booking(T, a5, ar("2026-10-07T10:00:00"), "COMPLETED");
    const a6 = await patient(T, "a6");
    await booking(T, a6, ar("2026-09-30T23:30:00"), "COMPLETED"); // septiembre en AR

    // ── Para reactivar (ventana: desde el 20/04/2026) ──
    const r1 = await patient(T, "r1", { phone: "11 5555-0001" });
    await booking(T, r1, ar("2026-06-10T10:00:00"), "COMPLETED");
    const r2 = await patient(T, "r2", { phone: "11 5555-0002" });
    await booking(T, r2, ar("2026-07-01T10:00:00"), "COMPLETED", { practitionerId: P2 });
    await booking(T, r2, ar("2026-10-28T10:00:00"), "CONFIRMED", { practitionerId: P2 }); // ya tiene turno
    const r3 = await patient(T, "r3"); // sin teléfono
    await booking(T, r3, ar("2026-08-01T10:00:00"), "COMPLETED");
    const r3b = await patient(T, "r3b", { phone: "   " }); // teléfono en blanco
    await booking(T, r3b, ar("2026-08-02T10:00:00"), "COMPLETED");
    const r4 = await patient(T, "r4", { phone: "11 5555-0004" });
    await booking(T, r4, ar("2026-03-01T10:00:00"), "COMPLETED"); // fuera de la ventana
    const r5 = await patient(T, "r5", { phone: "11 5555-0005", archived: true });
    await booking(T, r5, ar("2026-08-01T10:00:00"), "COMPLETED");
    const r6 = await patient(T, "r6", { phone: "11 5555-0006" });
    await booking(T, r6, ar("2026-09-01T10:00:00"), "COMPLETED", { practitionerId: P2 });
    await booking(T, r6, ar("2026-10-30T10:00:00"), "CANCELLED", { practitionerId: P2 }); // cancelado: no cuenta
    const r7 = await patient(T, "r7", { phone: "11 5555-0007" });
    await booking(T, r7, ar("2026-08-01T10:00:00"), "NO_SHOW"); // no fue atendido
    const r8 = await patient(T, "r8", { phone: "11 5555-0008" });
    await booking(T, r8, ar("2026-09-15T10:00:00"), "COMPLETED");
    await booking(T, r8, ar("2026-10-25T10:00:00"), "PENDING", { publicHold: true }); // reserva vencida: no es turno

    // ── Otro consultorio con el MISMO tipo de datos (una fuga se ve como el doble) ──
    await patient(O, "x", { createdAt: ar("2026-10-10T10:00:00") });
    const ox = await patient(O, "y", { phone: "11 5555-9999" });
    await booking(O, ox, ar("2026-10-05T10:00:00"), "COMPLETED");
  });

  afterAll(async () => {
    await T?.cleanup();
    await O?.cleanup();
    await db?.$disconnect();
  });

  const period = (sp: Record<string, string> = { periodo: "mes", fecha: "2026-10" }) =>
    reportPeriodFor(parseReportSearchParams(new URLSearchParams(sp)), TODAY);

  async function load(
    c: ReadonlySet<Capability>,
    practitionerId: string | null,
    opts: { pro?: string; support?: boolean; sp?: Record<string, string> } = {}
  ): Promise<ReportPatientsBlock> {
    const scope = reportScopeFor(
      { caps: c, practitionerId, support: opts.support ?? false },
      { requestedPro: opts.pro ?? null, teamPractitionerIds: [P1, P2] }
    );
    const res = await loadReportPatientsBlock({ tenantId: T.tenantId, scope, period: period(opts.sp), now: NOW });
    if (!res || !res.ok) throw new Error(`bloque roto: ${JSON.stringify(res)}`);
    return res.data;
  }

  const owner = () => load(caps("OWNER"), P1);

  it("[REP-Q6a] nuevos = C-IMP9: sin importados, externos ni archivados; borde del mes en AR", async () => {
    const b = await owner();
    expect(b.newByMonth).toEqual([{ key: "2026-10", value: 2 }]); // n1, n2
    expect(b.newTotal).toEqual({ current: 2, previous: 2, delta: 0, deltaPct: 0 }); // n0, n0b en septiembre

    // Trimestre: un punto por mes (los vacíos en 0), mismo total de octubre.
    const q = await load(caps("OWNER"), P1, { sp: { periodo: "trimestre", fecha: "2026-10" } });
    expect(q.newByMonth).toEqual([
      { key: "2026-10", value: 2 },
      { key: "2026-11", value: 0 },
      { key: "2026-12", value: 0 },
    ]);
    // El anterior (jul-sep) tiene n0, n0b y los 30+ pacientes de base creados en enero no cuentan.
    expect(q.newTotal.previous).toBe(2);
  });

  it("[REP-Q6b] activos y por cobertura vigente: realizado (COMPLETED o CONFIRMED pasado), sin archivados, días AR", async () => {
    const b = await owner();
    expect(b.active).toBe(3); // a1, a2, a8
    expect(b.byCoverage).toEqual(
      expect.arrayContaining([
        { insurerId: ids.osde, insurerName: expect.stringMatching(/^OSDE /), count: 1 },
        { insurerId: null, insurerName: "Mutual Texto", count: 1 },
        { insurerId: null, insurerName: "Particular", count: 1 },
      ])
    );
    expect(b.byCoverage).toHaveLength(3);
    // Tipos de verdad (no BigInt ni string): la UI y el Excel suman estos números.
    for (const r of b.byCoverage) expect(typeof r.count).toBe("number");
  });

  it("[REP-Q7a] para reactivar: 6 meses, sin turno futuro vivo, con teléfono; nombre corto, nunca el apellido", async () => {
    const b = await owner();
    expect(b.reactivate.map((r) => r.patientId)).toEqual([ids.r1, ids.r6, ids.r8]); // la visita más vieja primero
    expect(b.reactivateCount).toBe(3);
    expect(b.reactivate[0]).toEqual({
      patientId: ids.r1,
      patientShortName: expect.stringMatching(/^R1 A\.$/),
      phone: "11 5555-0001",
      lastVisitKey: "2026-06-10",
    });
    const json = JSON.stringify(b);
    for (const ln of lastNames) expect(json).not.toContain(ln);
  });

  it("[REP-Q7b] alcance: ?pro, Profesional (agregados del consultorio + su lista), Secretaria, soporte", async () => {
    // Vista de equipo filtrada por P2: todo a «pacientes con turnos con P2».
    const pro2 = await load(caps("OWNER"), P1, { pro: P2 });
    expect(pro2.newTotal.current).toBe(0); // n1 y n2 no tienen turnos
    expect(pro2.active).toBe(2); // a2, a8
    expect(pro2.reactivate.map((r) => r.patientId)).toEqual([ids.r6]);
    expect(pro2.reactivateCount).toBe(1);

    // Profesional P1: «Consultorio» = agregados de TODO el consultorio; la lista, solo sus pacientes.
    const prof = await load(caps("PRACTITIONER"), P1);
    expect(prof.newTotal.current).toBe(2);
    expect(prof.active).toBe(3);
    expect(prof.reactivate.map((r) => r.patientId)).toEqual([ids.r1, ids.r8]);
    expect(prof.reactivateCount).toBe(2);
    // Un `?pro` de colega no le cambia nada (es solo de la vista de equipo).
    const profPro = await load(caps("PRACTITIONER"), P1, { pro: P2 });
    expect(profPro.reactivate.map((r) => r.patientId)).toEqual([ids.r1, ids.r8]);

    // Secretaria: ve todo menos plata → la lista entera (D-REP-K3).
    const sec = await load(caps("ASSISTANT"), null);
    expect(sec.reactivate.map((r) => r.patientId)).toEqual([ids.r1, ids.r6, ids.r8]);

    // Soporte: agregados sí, lista no (ni teléfonos en el bloque).
    const sup = await load(SUPPORT_CAPS, null, { support: true });
    expect(sup.reactivate).toEqual([]);
    expect(sup.reactivateCount).toBe(3);
    expect(sup.active).toBe(3);
    expect(JSON.stringify(sup)).not.toMatch(/5555-/);
  });

  it("[REP-Q7c] otro consultorio nunca: los números son exactos con el mismo tipo de datos al lado", async () => {
    const b = await owner();
    expect(b.newTotal.current).toBe(2);
    expect(b.active).toBe(3);
    expect(JSON.stringify(b)).not.toContain("5555-9999");
  });
});

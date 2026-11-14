/**
 * [ARC-SVC1..12] · BC4 «Archivados», servicios y obras sociales (C-ARC4 (b)(c), C-ARC5, C-ARC2; D-ARC-7/8, §A-7/8).
 * Suite escrita en W1 por ARC-T para que la implemente ARC-SVC en W2 (`lib/services.ts`, `lib/services-read.ts`,
 * `lib/practitioner-services.ts`, `lib/agenda-page-loader.ts`, `lib/availability-loader.ts`, `lib/public-booking-read-internal.ts`,
 * `lib/insurers.ts`, `lib/insurers-read.ts`, `lib/patient-import-commit-internal.ts`, `lib/archived/{service,insurer}.ts`)
 * sobre el núcleo de ARC-K (`lib/archive.ts`).
 *
 * NACEN `it.fails`: hoy `archiveService` / `archiveInsurer` no existen (`deleteService` rechaza «en uso» y borra en duro si no;
 * `deleteInsurer` desactiva o borra), ningún lector conoce `Service.archivedAt` y el respaldo por nombre del import puede
 * vincular una obra social ARCHIVADA (W0-REV-3). El integrador de W2 los da vuelta; nunca se borran.
 *
 * Firmas que la suite fija (handoff «ARC-T (W1) → ARC-SVC / ARC-K»):
 *   - `archiveService(id: string, expectedUpdatedAt?: string): Promise<ActionResult<ArchiveDone>>` en
 *     `lib/services.ts` (mismo gate que `deleteService`: `tenant.admin` o el propio por «self»; se archiva AUNQUE esté en uso);
 *   - `archiveInsurer(id: string): Promise<ActionResult>` en `lib/insurers.ts` (`requireTenantAdmin`; «Particular» no);
 *   - `restoreArchived({ kind: "service" | "insurer", id })` en `lib/archive.ts`;
 *   - audit `service.archive` / `insurer.archive` (+ `.restore`), solo ids.
 *
 *   [ARC-SVC1]  servicio EN USO (turnos y plan) se archiva: la fila queda, el audit lleva `futureBookings` (vivos futuros).
 *   [ARC-SVC2]  la agenda lo sigue pintando (`loadAgendaBootstrapInTx` lo trae con `archived: true`).
 *   [ARC-SVC3]  Configuración, turnero, servicios del profesional y disponibilidad no lo ofrecen.
 *   [ARC-SVC4]  restaurar vuelve a ofrecerlo; limpia los dos campos en el mismo update.
 *   [ARC-SVC5]  vía «self»: el profesional archiva el suyo y no el de otro; la Secretaria sin «Configuración» no archiva.
 *   [ARC-SVC6]  obra social: archivada ⇒ `active=false` en el mismo update; la fila queda aunque no tenga coberturas.
 *   [ARC-SVC7]  «Particular» no se archiva.
 *   [ARC-SVC8]  restaurar con una viva del mismo nombre → «Ya hay una obra social activa con ese nombre…» (nunca 500).
 *   [ARC-SVC9]  alta con el nombre de una archivada → «Ya existe en Archivados: restaurala».
 *   [ARC-SVC10] el import no vincula una archivada (respaldo por nombre con `archivedAt: null`).
 *   [ARC-SVC11] la lista de Configuración y el picker de la agenda no traen archivadas.
 *   [ARC-SVC12] `deleteService` / `deleteInsurer` (deprecados) delegan: nunca borran en duro.
 *
 * Actions y lectores reales contra Postgres en los 3 roles. Solo se mockean la sesión y `next/cache` (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { runWithRls } from "@/lib/rls";
import { deleteService } from "@/lib/services";
import { listServicesWithCountsInTx } from "@/lib/services-read";
import { createInsurer, deleteInsurer } from "@/lib/insurers";
import { listInsurersInTx } from "@/lib/insurers-read";
import { listPractitionerServices } from "@/lib/practitioner-services";
import { loadAgendaBootstrapInTx } from "@/lib/agenda-page-loader";
import { loadAvailabilityInputs } from "@/lib/availability-loader";
import { getPublicClinic } from "@/lib/public-booking-read-internal";
import { prepareInsurersInTx } from "@/lib/patient-import-commit-internal";
import { matchKey } from "@/lib/catalog/normalize";
import type { ActionResult } from "@/lib/validation";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import { asUser } from "@/tests/helpers/actor";
import { createPlan } from "@/tests/helpers/plan-factory";
import {
  addPatient,
  addPractitioner,
  addService,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;
/** C-ARC5, literales (ARCHIVE_COPY los copia). */
const INSURER_NAME_CLASH = "Ya hay una obra social activa con ese nombre. Renombrá una de las dos antes de restaurar.";

// ── símbolos de W2 (todavía no existen: la falla es «PENDIENTE», la razón correcta) ────────────────────────────────
type ArchiveService = (id: string, expectedUpdatedAt?: string) => Promise<ActionResult<ArchiveDone>>;
type ArchiveInsurer = (id: string) => Promise<ActionResult<ArchiveDone>>;

async function load(spec: string): Promise<Record<string, unknown>> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`PENDIENTE: el módulo ${spec} no existe todavía (${String((e as Error).message).slice(0, 80)})`);
  }
}
async function need<F>(spec: string, name: string): Promise<F> {
  const f = (await load(spec))[name];
  if (typeof f !== "function") throw new Error(`PENDIENTE: ${spec} todavía no exporta ${name}`);
  return f as F;
}
const archiveService: ArchiveService = async (...a) => (await need<ArchiveService>("@/lib/services", "archiveService"))(...a);
const archiveInsurer: ArchiveInsurer = async (id) => (await need<ArchiveInsurer>("@/lib/insurers", "archiveInsurer"))(id);

describe.skipIf(!RUN)("[ARC-SVC] servicios y obras sociales archivados (C-ARC4)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;
  let pat: string;
  let kine: { userId: string; practitionerId: string };
  let secretary: { userId: string };
  const payerIds: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    pat = await addPatient(db, T);
    kine = await addPractitioner(db, T, "PRACTITIONER");
    secretary = await addStaff(db, T, "ASSISTANT");
  });

  afterAll(async () => {
    await T?.cleanup();
    if (payerIds.length) await db.payer.deleteMany({ where: { id: { in: payerIds } } });
    await db?.$disconnect();
  });

  // ── fixtures (owner) ────────────────────────────────────────────────────────────────────────────────────────────

  async function serviceInUse() {
    const svc = await addService(db, T, { name: `Servicio en uso ${uniqueSuffix()}` });
    const when = (d: number) => new Date(Date.now() + d * DAY);
    for (const [d, status] of [[-3, "COMPLETED"], [5, "CONFIRMED"], [6, "CONFIRMED"], [7, "CANCELLED"]] as const) {
      await db.booking.create({
        data: {
          tenantId: T.tenantId,
          patientId: pat,
          practitionerId: T.practitionerId,
          serviceId: svc,
          scheduledFor: when(d),
          durationMin: 60,
          status,
          idempotencyKey: randomUUID(),
        },
      });
    }
    await createPlan(db, T, { patientId: pat, sessions: 1, bookings: 0, data: { serviceId: svc } });
    return svc;
  }
  async function archivedService() {
    const svc = await addService(db, T, { name: `Servicio archivado ${uniqueSuffix()}` });
    await db.service.update({ where: { id: svc }, data: { archivedAt: new Date(), archivedByUserId: T.userId } });
    return svc;
  }
  async function insurer(name: string, o: { archived?: boolean } = {}) {
    const ins = await db.insurer.create({
      data: {
        tenantId: T.tenantId,
        name,
        ...(o.archived ? { active: false, archivedAt: new Date(), archivedByUserId: T.userId } : {}),
      },
      select: { id: true },
    });
    return ins.id;
  }
  const svcRow = (id: string) => db.service.findUniqueOrThrow({ where: { id } });
  const insRow = (id: string) => db.insurer.findUniqueOrThrow({ where: { id } });
  async function asOwner() {
    asUser(T.userId);
    return getActor();
  }

  // ── servicios ───────────────────────────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-SVC1] un servicio EN USO se archiva: la fila queda y avisa los turnos futuros vivos", async () => {
    const svc = await serviceInUse();
    const s0 = await svcRow(svc);
    await asOwner();
    const r = await archiveService(svc, s0.updatedAt.toISOString());
    expect(r).toMatchObject({ ok: true, data: { kind: "service", id: svc } });
    const s = await svcRow(svc);
    expect(s.archivedAt).toBeInstanceOf(Date);
    expect(s.archivedByUserId).toBe(T.userId);
    expect(await db.booking.count({ where: { serviceId: svc } })).toBe(4);
    const audit = await db.auditEvent.findMany({ where: { tenantId: T.tenantId, entityId: svc, action: "service.archive" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload).toMatchObject({ futureBookings: 2 });
  });

  it.fails("[ARC-SVC2] la agenda lo sigue cargando (pinta los turnos viejos) y lo marca `archived`", async () => {
    const svc = await archivedService();
    const actor = await asOwner();
    const caps = await capabilitiesForActor(actor);
    const boot = await runWithRls(T.tenantId, (tx) => loadAgendaBootstrapInTx(tx, actor, caps, { patientId: null }));
    const opt = boot.services.find((s) => s.id === svc) as ({ archived?: boolean } & (typeof boot.services)[number]) | undefined;
    expect(opt).toBeDefined();
    expect(opt!.archived).toBe(true);
    const live = boot.services.find((s) => s.id === T.serviceId) as { archived?: boolean } | undefined;
    expect(live?.archived).toBe(false);
  });

  it.fails("[ARC-SVC3] Configuración, turnero, servicios del profesional y disponibilidad no lo ofrecen", async () => {
    const svc = await archivedService();
    await asOwner();
    const cfg = await runWithRls(T.tenantId, (tx) => listServicesWithCountsInTx(tx, T.tenantId));
    expect(cfg.map((s) => s.id)).toContain(T.serviceId);
    expect(cfg.map((s) => s.id)).not.toContain(svc);

    const ps = await listPractitionerServices(T.practitionerId);
    expect(ps.ok).toBe(true);
    if (ps.ok) expect(JSON.stringify(ps.data)).not.toContain(svc);

    const day = new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10);
    const av = await runWithRls(T.tenantId, (tx) =>
      loadAvailabilityInputs(tx, { tenantId: T.tenantId, practitionerIds: [T.practitionerId], from: day, to: day })
    );
    expect(JSON.stringify(av.services)).not.toContain(svc);

    const clinic = await getPublicClinic(T.slug);
    expect(clinic).not.toBeNull();
    expect(JSON.stringify(clinic!.services)).not.toContain(svc);
  });

  it.fails("[ARC-SVC4] restaurar lo vuelve a ofrecer y limpia los dos campos", async () => {
    const svc = await archivedService();
    await asOwner();
    const r = await restoreArchived({ kind: "service", id: svc });
    expect(r.ok).toBe(true);
    expect(await svcRow(svc)).toMatchObject({ archivedAt: null, archivedByUserId: null });
    const cfg = await runWithRls(T.tenantId, (tx) => listServicesWithCountsInTx(tx, T.tenantId));
    expect(cfg.map((s) => s.id)).toContain(svc);
  });

  it.fails("[ARC-SVC5] por «self» el profesional archiva el suyo y no el ajeno; la Secretaria sin «Configuración» no archiva", async () => {
    const own = await db.service.create({
      data: { tenantId: T.tenantId, practitionerId: kine.practitionerId, name: `Propio ${uniqueSuffix()}`, durationMin: 30, priceCents: 1000 },
      select: { id: true },
    });
    const foreign = await addService(db, T, { name: `Del titular ${uniqueSuffix()}` });
    asUser(kine.userId);
    expect((await archiveService(own.id)).ok).toBe(true);
    expect((await svcRow(own.id)).archivedByUserId).toBe(kine.userId);
    const r = await archiveService(foreign);
    expect(r.ok).toBe(false);
    expect((await svcRow(foreign)).archivedAt).toBeNull();

    asUser(secretary.userId);
    await expect(archiveService(foreign).then((x) => x.ok)).resolves.toBe(false);
    expect((await svcRow(foreign)).archivedAt).toBeNull();
  });

  // ── obras sociales ──────────────────────────────────────────────────────────────────────────────────────────────

  it.fails("[ARC-SVC6] obra social: archivada ⇒ inactiva en el MISMO update; la fila queda aunque no tenga coberturas", async () => {
    const id = await insurer(`OS Archivable ${uniqueSuffix()}`);
    await asOwner();
    const r = await archiveInsurer(id);
    expect(r).toMatchObject({ ok: true, data: { kind: "insurer", id } });
    const row = await insRow(id);
    expect(row).toMatchObject({ active: false, archivedByUserId: T.userId });
    expect(row.archivedAt).toBeInstanceOf(Date);
    expect(await db.auditEvent.count({ where: { tenantId: T.tenantId, entityId: id, action: "insurer.archive" } })).toBe(1);
  });

  it.fails("[ARC-SVC7] «Particular» no se archiva", async () => {
    await asOwner();
    const r = await archiveInsurer(T.particularInsurerId);
    expect(r.ok).toBe(false);
    expect(await insRow(T.particularInsurerId)).toMatchObject({ active: true, archivedAt: null });
  });

  it("[ARC-SVC0] el copy de C-ARC5 de ARCHIVE_COPY es el literal del diseño", () => {
    expect(ARCHIVE_COPY.conflictInsurerName).toBe(INSURER_NAME_CLASH);
  });

  it.fails("[ARC-SVC8] restaurar con una viva del mismo nombre → copy de C-ARC5, nunca 500; renombrada, restaura activa", async () => {
    const name = `OS Duplicada ${uniqueSuffix()}`;
    const archived = await insurer(name, { archived: true });
    const live = await insurer(name);
    await asOwner();
    expect(await restoreArchived({ kind: "insurer", id: archived })).toEqual({ ok: false, error: INSURER_NAME_CLASH });
    expect((await insRow(archived)).archivedAt).toBeInstanceOf(Date);
    await db.insurer.update({ where: { id: live }, data: { name: `${name} (vieja)` } });
    expect((await restoreArchived({ kind: "insurer", id: archived })).ok).toBe(true);
    expect(await insRow(archived)).toMatchObject({ active: true, archivedAt: null, archivedByUserId: null });
  });

  it.fails("[ARC-SVC9] alta con el nombre de una archivada → «Ya existe en Archivados: restaurala», sin fila nueva", async () => {
    const name = `OS En Archivados ${uniqueSuffix()}`;
    await insurer(name, { archived: true });
    await asOwner();
    const r = await createInsurer({ name, copagoCents: 0, fixedFeeCents: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(ARCHIVE_COPY.insurerExistsArchived);
    expect(await db.insurer.count({ where: { tenantId: T.tenantId, name } })).toBe(1);
  });

  it.fails("[ARC-SVC10] el import no vincula una archivada: con una archivada y una viva homónimas, LINK a la viva", async () => {
    const name = `Prestadora Import ${uniqueSuffix()}`;
    const payer = await db.payer.create({
      data: {
        slug: `test-payer-${uniqueSuffix()}`,
        name,
        kind: "OBRA_SOCIAL",
        matchKey: matchKey(name),
        aliases: [],
        source: "CURATED",
        sourceDate: new Date("2026-09-01"),
      },
      select: { id: true },
    });
    payerIds.push(payer.id);
    // La archivada PRIMERO (orden físico): el `findFirst` sin filtro la devuelve.
    const archived = await insurer(name, { archived: true });
    const live = await insurer(name);
    const out = await runWithRls(T.tenantId, (tx) =>
      prepareInsurersInTx(tx, {
        tenantId: T.tenantId,
        batchId: `no-batch-${uniqueSuffix()}`,
        actorId: T.userId,
        insurerMap: { k1: { action: "CREATE", payerId: payer.id } } as never,
      })
    );
    expect(out.map.k1).toEqual({ action: "LINK", insurerId: live });
    expect(out.map.k1).not.toEqual({ action: "LINK", insurerId: archived });
  });

  it.fails("[ARC-SVC11] la lista de Configuración no trae archivadas (las «Inactivas» de antes sí) y el picker tampoco", async () => {
    const archived = await insurer(`OS Lista Arch ${uniqueSuffix()}`, { archived: true });
    const inactive = await db.insurer.create({ data: { tenantId: T.tenantId, name: `OS Inactiva ${uniqueSuffix()}`, active: false } });
    const actor = await asOwner();
    const all = await runWithRls(T.tenantId, (tx) => listInsurersInTx(tx, T.tenantId));
    expect(all.map((i) => i.id)).toContain(inactive.id);
    expect(all.map((i) => i.id)).not.toContain(archived);
    const caps = await capabilitiesForActor(actor);
    const boot = await runWithRls(T.tenantId, (tx) => loadAgendaBootstrapInTx(tx, actor, caps, { patientId: null }));
    expect(boot.insurers.map((i) => i.id)).not.toContain(archived);
  });

  it.fails("[ARC-SVC12] `deleteService` y `deleteInsurer` (deprecados) delegan: nunca borran en duro", async () => {
    const svc = await addService(db, T, { name: `Sin uso ${uniqueSuffix()}` });
    const ins = await insurer(`OS Sin uso ${uniqueSuffix()}`);
    await asOwner();
    expect((await deleteService(svc)).ok).toBe(true);
    expect((await deleteInsurer(ins)).ok).toBe(true);
    expect(await db.service.count({ where: { id: svc } })).toBe(1);
    expect(await db.insurer.count({ where: { id: ins } })).toBe(1);
    expect((await svcRow(svc)).archivedAt).toBeInstanceOf(Date);
    expect((await insRow(ins)).archivedAt).toBeInstanceOf(Date);
  });
});

/**
 * [CF4-LU1..6, LU8] CF4 · sesión LU (hallazgos M2/M3, cf4-design §B): lock optimista de los servicios contra Postgres,
 * en los dos roles (`kinesoft_app` con RLS y owner BYPASSRLS = prod).
 *
 * Antes: `upsertPractitionerService` era un `upsert` de Prisma y `updateService`/`deleteService` no miraban versión:
 * dos personas con el mismo servicio abierto (Configuración › Profesionales y «Mi agenda», o dos pestañas) se pisaban
 * en silencio y ganaba el último guardado. Ahora cada escritura recibe la versión que leyó el editor
 * (`expectedUpdatedAt`, ISO de `updatedAt`) y el server rechaza la vieja. Contratos (B.2):
 *   • upsert: sin fila → `null` (o `undefined`) crea, y un P2002 del alta simultánea = stale; un string = stale.
 *     Con fila → `null` = stale; string distinto = stale; CAS en el WHERE del `updateMany`.
 *   • `undefined` = sin chequeo (D-CF4-10: tests, scripts, onboarding, bundle viejo durante el deploy).
 *
 * Símbolos reales; se mockea solo la cookie (`asUser`) y `next/cache` (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { upsertPractitionerService, listPractitionerServices } from "@/lib/practitioner-services";
import { PRACTITIONER_SERVICE_STALE } from "@/lib/practitioner-config-schemas";
import { updateService, deleteService } from "@/lib/services";
import { SERVICES_COPY } from "@/lib/services-types";
import { asUser } from "@/tests/helpers/actor";
import { ownerClient, createEphemeralTenant, addPractitioner, type EphemeralTenant } from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const PS = { enabled: true, visibility: "PUBLIC" as const, concurrencyOverride: false, notifyOnBooking: false };
const STALE = { ok: false, error: PRACTITIONER_SERVICE_STALE };

describe.skipIf(!RUN)("[CF4-LU] lock optimista de servicios", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let P1: { userId: string; practitionerId: string };
  let n = 0;

  /** Servicio compartido nuevo por test (sin fila `PractitionerService` de P1): cada caso arranca de cero. */
  const newService = async (priceCents = 1000) =>
    (await db.service.create({ data: { tenantId: A.tenantId, name: `LU ${++n} ${Date.now()}`, priceCents } })).id;
  const psRow = (serviceId: string) =>
    db.practitionerService.findUnique({
      where: { practitionerId_serviceId: { practitionerId: P1.practitionerId, serviceId } },
      select: { priceCents: true, updatedAt: true },
    });
  const svcVersion = async (id: string) => (await db.service.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    P1 = await addPractitioner(db, A);
  }, 60_000);

  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });

  it("[CF4-LU1] dos editores con v1: A guarda, B guarda con v1 → stale y queda lo de A", async () => {
    const sid = await newService();
    asUser(A.userId); // Titular (Configuración)
    const first = await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 500 }, null);
    if (!first.ok) throw new Error(first.error);
    const v1 = first.data.updatedAt;
    // Editor A (Configuración) y editor B («Mi agenda» del propio P1) leyeron v1.
    const a = await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 700 }, v1);
    expect(a.ok).toBe(true);
    asUser(P1.userId);
    expect(await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 900 }, v1)).toEqual(STALE);
    expect((await psRow(sid))?.priceCents).toBe(700);
  });

  it("[CF4-LU2] primer guardado simultáneo de la misma fila: uno OK y el otro stale (P2002 = stale)", async () => {
    const sid = await newService();
    asUser(A.userId);
    const rs = await Promise.all([
      upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 111 }, null),
      upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 222 }, null),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok)).toEqual([STALE]);
    const won = rs.find((r) => r.ok);
    const row = await psRow(sid);
    expect(won && won.ok && won.data.updatedAt).toBe(row?.updatedAt.toISOString());
  });

  it("[CF4-LU3] `null` (el editor no vio fila) pero la fila ya existe → stale, sin pisar", async () => {
    const sid = await newService();
    asUser(A.userId);
    expect((await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 300 }, null)).ok).toBe(true);
    expect(await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 400 }, null)).toEqual(STALE);
    expect((await psRow(sid))?.priceCents).toBe(300);
    // Y al revés: el editor cree que hay fila (string) y no hay → stale, sin crear.
    const other = await newService();
    expect(await upsertPractitionerService(P1.practitionerId, other, PS, new Date().toISOString())).toEqual(STALE);
    expect(await psRow(other)).toBeNull();
  });

  it("[CF4-LU4] `updateService` con v1 después de otro guardado → stale y el precio no cambia", async () => {
    const sid = await newService(1000);
    asUser(A.userId);
    const v1 = await svcVersion(sid);
    const a = await updateService(sid, { priceCents: 2000 }, v1);
    expect(a.ok).toBe(true);
    expect(await updateService(sid, { priceCents: 3000 }, v1)).toEqual({ ok: false, error: SERVICES_COPY.stale });
    expect((await db.service.findUniqueOrThrow({ where: { id: sid } })).priceCents).toBe(2000);
    // El servicio PROPIO por la vía propia, igual.
    asUser(P1.userId);
    const own = (await db.service.create({ data: { tenantId: A.tenantId, name: `LU own ${Date.now()}`, priceCents: 100, practitionerId: P1.practitionerId } })).id;
    const o1 = await svcVersion(own);
    expect((await updateService(own, { priceCents: 150 }, o1)).ok).toBe(true);
    expect(await updateService(own, { priceCents: 175 }, o1)).toEqual({ ok: false, error: SERVICES_COPY.stale });
    expect((await db.service.findUniqueOrThrow({ where: { id: own } })).priceCents).toBe(150);
  });

  it("[CF4-LU5] `deleteService` con v1 después de otro guardado → stale y no se borra", async () => {
    const sid = await newService(1000);
    asUser(A.userId);
    const v1 = await svcVersion(sid);
    expect((await updateService(sid, { priceCents: 1500 }, v1)).ok).toBe(true);
    expect(await deleteService(sid, v1)).toEqual({ ok: false, error: SERVICES_COPY.staleDelete });
    expect(await db.service.findUnique({ where: { id: sid }, select: { id: true } })).not.toBeNull();
    // Con la versión vigente, sí (BC4 §A-7: «Eliminar» archiva; la fila queda con archivedAt).
    expect(await deleteService(sid, await svcVersion(sid))).toEqual({ ok: true, data: undefined });
    expect((await db.service.findUniqueOrThrow({ where: { id: sid }, select: { archivedAt: true } })).archivedAt).toBeInstanceOf(Date);
  });

  it("[CF4-LU6] encadenado con las versiones devueltas: cada guardado usa la que le devolvió el anterior", async () => {
    const sid = await newService(1000);
    asUser(A.userId);
    let v: string | null = null;
    for (const price of [100, 200, 300]) {
      const r = await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: price }, v);
      if (!r.ok) throw new Error(r.error);
      expect(r.data.updatedAt).not.toBe(v);
      v = r.data.updatedAt;
    }
    expect((await psRow(sid))?.priceCents).toBe(300);
    // La lista del editor trae las mismas versiones (fila y servicio).
    const list = await listPractitionerServices(P1.practitionerId);
    if (!list.ok) throw new Error(list.error);
    const row = list.data.find((r) => r.serviceId === sid);
    expect(row?.updatedAt).toBe(v);
    expect(row?.serviceUpdatedAt).toBe(await svcVersion(sid));
    expect(list.data.find((r) => !r.hasRow)?.updatedAt ?? null).toBeNull();

    let sv = await svcVersion(sid);
    for (const price of [1100, 1200]) {
      const r = await updateService(sid, { priceCents: price }, sv);
      if (!r.ok) throw new Error(r.error);
      expect(r.data.updatedAt).not.toBe(sv);
      sv = r.data.updatedAt;
    }
    expect(sv).toBe(await svcVersion(sid));
  });

  it("[CF4-LU8] `undefined` = sin chequeo (D-CF4-10): onboarding, scripts y el bundle viejo guardan como antes", async () => {
    const sid = await newService(1000);
    asUser(A.userId);
    expect((await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 10 })).ok).toBe(true);
    expect((await upsertPractitionerService(P1.practitionerId, sid, { ...PS, priceCents: 20 })).ok).toBe(true);
    expect((await psRow(sid))?.priceCents).toBe(20);
    expect((await updateService(sid, { priceCents: 1300 })).ok).toBe(true);
    expect((await updateService(sid, { priceCents: 1400 })).ok).toBe(true);
    expect((await db.service.findUniqueOrThrow({ where: { id: sid } })).priceCents).toBe(1400);
    expect(await deleteService(sid)).toEqual({ ok: true, data: undefined });
  });
});

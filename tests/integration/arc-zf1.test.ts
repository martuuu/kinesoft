/**
 * [ARC-ZF1-1..3] · BC4 cierre Z, fixer ZF1 (server): lo que ZB pidió al server (`wip-20/bc4-hallazgos.md` «## ZB»).
 *
 *   [ARC-ZF1-1] (ZB-2) restaurar un turno avisa que vuelve CANCELLED (`notice` = `ARCHIVE_COPY.bookingRestoredCancelled`):
 *               antes decía solo «Restaurado.» y quien restauraba lo buscaba en la agenda como estaba.
 *   [ARC-ZF1-2] (ZB-3) alta de una obra social con una homónima VIVA y otra ARCHIVADA → «Ya existe…» (el P2002 de siempre),
 *               sin ofrecer [Restaurar] (que después chocaba con la viva: `conflictInsurerName`). Sin la viva, sí lo ofrece.
 *   [ARC-ZF1-3] (ZB-13) las filas de «Diagnósticos personalizados» y «Diagnósticos propios» dicen de dónde son.
 *
 * Actions reales contra Postgres (3 roles). Solo se mockean la sesión y `next/cache` (integration-setup).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { listArchived, restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import { createInsurer } from "@/lib/insurers";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

describe.skipIf(!RUN)("[ARC-ZF1] lo que ZB pidió al server de Archivados (BC4 Z)", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    T = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
  });

  afterAll(async () => {
    if (!db) return;
    await T?.cleanup();
    await db.$disconnect();
  });

  afterEach(() => asAnonymous());

  it("[ARC-ZF1-1] restaurar un turno avisa que queda cancelado (ZB-2)", async () => {
    const patientId = await addPatient(db, T);
    const archivedAt = new Date(Date.now() - 60_000);
    const b = await db.booking.create({
      data: {
        tenantId: T.tenantId,
        patientId,
        practitionerId: T.practitionerId,
        serviceId: T.serviceId,
        scheduledFor: new Date(Date.now() + 3 * DAY),
        durationMin: 60,
        status: "CANCELLED",
        cancelledAt: archivedAt,
        cancelSource: "ARCHIVE",
        idempotencyKey: randomUUID(),
        archivedAt,
        archivedByUserId: T.userId,
      },
      select: { id: true },
    });
    asUser(T.userId);
    const r = await restoreArchived({ kind: "booking", id: b.id, expectedArchivedAt: archivedAt.toISOString() });
    expect(r).toEqual({ ok: true, data: { notice: ARCHIVE_COPY.bookingRestoredCancelled } });
    expect(await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { status: true, archivedAt: true } })).toEqual({
      status: "CANCELLED",
      archivedAt: null,
    });
  });

  it("[ARC-ZF1-2] alta de OS con homónima viva y archivada → duplicado, sin [Restaurar] (ZB-3)", async () => {
    const name = `OS ZF1 ${uniqueSuffix()}`;
    const archived = await db.insurer.create({
      data: { tenantId: T.tenantId, name, active: false, archivedAt: new Date(), archivedByUserId: T.userId },
      select: { id: true },
    });
    asUser(T.userId);
    // Solo la archivada: se ofrece restaurarla (C-ARC5), sin crear otra.
    const onlyArchived = await createInsurer({ name, copagoCents: 0, fixedFeeCents: 0 });
    expect(onlyArchived).toMatchObject({ ok: false, error: expect.stringContaining(ARCHIVE_COPY.insurerExistsArchived) });
    expect(JSON.stringify(onlyArchived)).toContain(archived.id);

    // Con una viva del mismo nombre (renombre o import): manda el duplicado de siempre, sin el id de la archivada.
    await db.insurer.create({ data: { tenantId: T.tenantId, name } });
    const both = await createInsurer({ name, copagoCents: 0, fixedFeeCents: 0 });
    expect(both).toEqual({ ok: false, error: "Ya existe una obra social con ese nombre." });
    expect(await db.insurer.count({ where: { tenantId: T.tenantId, name } })).toBe(2);
  });

  it("[ARC-ZF1-3] Archivados dice de dónde es cada diagnóstico (ZB-13)", async () => {
    await db.condition.create({
      data: {
        tenantId: T.tenantId,
        slug: `zf1-${uniqueSuffix()}`,
        name: "Diagnóstico ZF1",
        cie10: "M54.5",
        archivedAt: new Date(),
        archivedByUserId: T.userId,
      },
    });
    await db.tenantDiagnosis.create({
      data: {
        tenantId: T.tenantId,
        title: "Propio ZF1",
        code: "ZF1",
        searchText: "propio zf1",
        createdByUserId: T.userId,
        archivedAt: new Date(),
        archivedByUserId: T.userId,
      },
    });
    asUser(T.userId);
    const cond = await listArchived({ kind: "condition" });
    expect(cond.ok && cond.data.rows.map((r) => r.subtitle)).toEqual(["CIE-10 M54.5 · De la pestaña Diagnósticos"]);
    const own = await listArchived({ kind: "tenantDiagnosis" });
    expect(own.ok && own.data.rows.map((r) => r.subtitle)).toEqual(["ZF1 · De Mis fichas"]);
  });
});

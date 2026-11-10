/**
 * [CF4-PNU1] `updateNotificationPrefs` (lib/preferences.ts; plan §31.5, diseño A.6) contra Postgres, con la action REAL
 * y el `getActor()` real:
 *   - escribe SOLO `UserPreferences.notificationPrefs` (paleta, KPIs y prefs del dashboard/agenda quedan como estaban),
 *     con merge contra lo guardado en la fila (dos toques seguidos no se pisan);
 *   - zod estricto: clave desconocida (afuera o dentro de `push`) o valor no booleano → `ok:false`, fila intacta;
 *   - consultorio en solo lectura (suscripción cancelada + enforcement `enforce`) → rechazado, fila intacta.
 * Corre en los dos roles (`kinesoft_app` y owner BYPASSRLS) con la suite de integración.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { updateNotificationPrefs } from "@/lib/preferences";
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";

const RUN = process.env.INTEGRATION === "1";

describe.skipIf(!RUN)("[CF4-PNU1] updateNotificationPrefs", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let RO: EphemeralTenant;
  const prevEnforcement = process.env.TENANT_ACCESS_ENFORCEMENT;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    RO = await createEphemeralTenant(db);
    // Suscripción cancelada → `read_only` con el modo efectivo `enforce` (como files-read-only.test.ts).
    await db.tenant.update({ where: { id: RO.tenantId }, data: { subscriptionStatus: "CANCELLED" } });
  });

  afterAll(async () => {
    if (prevEnforcement === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
    else process.env.TENANT_ACCESS_ENFORCEMENT = prevEnforcement;
    for (const t of [A, RO]) await t?.cleanup();
    await db?.$disconnect();
  });

  const row = (userId: string) => db.userPreferences.findUnique({ where: { userId } });

  it("[CF4-PNU1-a] escribe solo su columna, con merge contra la fila", async () => {
    await db.userPreferences.upsert({
      where: { userId: A.userId },
      create: {
        userId: A.userId,
        tenantId: A.tenantId,
        palette: "lime",
        pinnedKpis: ["activePatients"],
        dashboardPrefs: { revenueRange: "week" },
        agendaPrefs: { mode: "practitioner" },
      },
      update: {},
    });
    const before = await row(A.userId);
    asUser(A.userId);

    const r1 = await updateNotificationPrefs({ push: { patientArrived: false } });
    expect(r1).toEqual({
      ok: true,
      data: { push: { bookingForMe: true, bookingChanged: true, patientArrived: false, patientNew: true } },
    });
    // Segundo toque, otra clave: la primera sigue apagada (merge contra la fila, no contra el cliente).
    const r2 = await updateNotificationPrefs({ push: { bookingForMe: false } });
    expect(r2.ok && r2.data.push).toEqual({ bookingForMe: false, bookingChanged: true, patientArrived: false, patientNew: true });

    const after = await row(A.userId);
    expect(after?.notificationPrefs).toEqual({
      push: { bookingForMe: false, bookingChanged: true, patientArrived: false, patientNew: true },
    });
    // El resto de la fila, intacto.
    expect(after?.palette).toBe(before?.palette);
    expect(after?.pinnedKpis).toEqual(before?.pinnedKpis);
    expect(after?.dashboardPrefs).toEqual(before?.dashboardPrefs);
    expect(after?.agendaPrefs).toEqual(before?.agendaPrefs);
    expect(after?.tenantId).toBe(before?.tenantId);
  });

  it("[CF4-PNU1-b] zod estricto: clave desconocida o valor no booleano → rechazado, fila intacta", async () => {
    asUser(A.userId);
    const before = (await row(A.userId))?.notificationPrefs;
    for (const bad of [
      { push: { bookingForMe: true, whatsapp: true } },
      { push: { bookingForMe: "false" } },
      { email: { bookingForMe: false } },
      { push: { bookingForMe: false }, extra: 1 },
      null,
      "push",
    ]) {
      const r = await updateNotificationPrefs(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    expect((await row(A.userId))?.notificationPrefs).toEqual(before);
  });

  it("[CF4-PNU1-c] primera vez (sin fila): la crea con su columna y lo demás en default", async () => {
    const fresh = await createEphemeralTenant(db);
    try {
      await db.userPreferences.deleteMany({ where: { userId: fresh.userId } });
      asUser(fresh.userId);
      expect((await updateNotificationPrefs({ push: { patientNew: false } })).ok).toBe(true);
      const r = await row(fresh.userId);
      expect(r?.notificationPrefs).toEqual({
        push: { bookingForMe: true, bookingChanged: true, patientArrived: true, patientNew: false },
      });
      expect(r?.dashboardPrefs).toBeNull();
    } finally {
      await fresh.cleanup();
    }
  });

  it("[CF4-PNU1-d] consultorio en solo lectura: rechazado con el copy de solo lectura, sin escribir", async () => {
    process.env.TENANT_ACCESS_ENFORCEMENT = "enforce";
    try {
      await db.userPreferences.deleteMany({ where: { userId: RO.userId } });
      asUser(RO.userId);
      const r = await updateNotificationPrefs({ push: { bookingChanged: false } });
      expect(r).toEqual({ ok: false, error: READ_ONLY_MESSAGE });
      expect(await row(RO.userId)).toBeNull();
    } finally {
      if (prevEnforcement === undefined) delete process.env.TENANT_ACCESS_ENFORCEMENT;
      else process.env.TENANT_ACCESS_ENFORCEMENT = prevEnforcement;
    }
  });
});

/**
 * M25 `20261109120000_cf4_version_servicios_avisos` · CF4 (09-nov), sesión MIG (W0, sola).
 *
 * Qué se prueba (molde m24-cf3; corre igual en `test:integration` y en `:owner`, los 2 roles, y adentro baja a
 * `kinesoft_app` con `asApp` donde importa). SQL crudo con columnas explícitas para la BASE (lo que corre en prod con
 * BYPASSRLS); el cliente de Prisma solo en [CF4-MIG3], que prueba justamente el `@updatedAt` del schema.
 *   [CF4-MIG1] Service."updatedAt": timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP; un INSERT del código anterior (sin
 *              la columna) toma la hora del INSERT; ninguna fila con NULL. UserPreferences."notificationPrefs" jsonb NULL.
 *   [CF4-MIG2] UserPreferences_notificationPrefs_object_check: convalidado, definición exacta; NULL y objetos pasan,
 *              `'[]'` (y cualquier no-objeto, incluido el `null` JSON) da 23514, como owner y como kinesoft_app.
 *   [CF4-MIG3] `@updatedAt` de Prisma: un `service.update` mueve la versión (la base de los lock optimistas de LU).
 * Todo en txs con ROLLBACK salvo [CF4-MIG3], que escribe sobre el servicio del tenant efímero (se borra con él).
 */
import { type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, constraintDefs, inTx } from "@/tests/helpers/migration-sql";
import {
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const CHECK = "UserPreferences_notificationPrefs_object_check";

describe.skipIf(!RUN)("M25 cf4_version_servicios_avisos", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    await A?.cleanup();
    await db.$disconnect();
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF4-MIG1] Columnas y default
  // ═══════════════════════════════════════════════════════════════════
  it("[CF4-MIG1] Service.updatedAt timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP; notificationPrefs jsonb NULL", async () => {
    expect(await columns(db, "Service", ["updatedAt"])).toEqual({ updatedAt: "timestamp NO CURRENT_TIMESTAMP" });
    expect(await columns(db, "UserPreferences", ["notificationPrefs"])).toEqual({ notificationPrefs: "jsonb YES" });
    // TIMESTAMP(3) como el resto de los DateTime de Prisma: LU compara versiones al milisegundo.
    const [p] = await db.$queryRaw<{ prec: number }[]>`
      SELECT datetime_precision::int AS prec FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Service' AND column_name = 'updatedAt'`;
    expect(p).toEqual({ prec: 3 });
  });

  it("[CF4-MIG1] un INSERT sin updatedAt (código previo al deploy) toma la hora del INSERT; ninguna fila queda NULL", async () => {
    const got = await inTx(db, async (tx) => {
      await asApp(tx, A.tenantId);
      const id = `cf4mig-svc-${Date.now()}`;
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now()::timestamp(3) AS now`;
      await tx.$executeRaw`
        INSERT INTO "Service" (id, "tenantId", name, "durationMin", "priceCents") VALUES (${id}, ${A.tenantId}, 'Sesión', 45, 0)`;
      const [row] = await tx.$queryRaw<{ updatedAt: Date | null }[]>`SELECT "updatedAt" FROM "Service" WHERE id = ${id}`;
      return { now, updatedAt: row.updatedAt };
    });
    // now() es la hora de inicio de la tx: el default la usa tal cual.
    expect(got.updatedAt).toEqual(got.now);
    const [{ n }] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Service" WHERE "updatedAt" IS NULL`;
    expect(n).toBe(0);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF4-MIG2] CHECK de objeto
  // ═══════════════════════════════════════════════════════════════════
  it("[CF4-MIG2] el CHECK existe por nombre, convalidado y con la definición exacta (la misma forma que dashboardPrefs)", async () => {
    const v = await db.$queryRaw<{ conname: string; convalidated: boolean }[]>`
      SELECT conname, convalidated FROM pg_constraint WHERE contype = 'c' AND conname = ${CHECK}`;
    expect(v).toEqual([{ conname: CHECK, convalidated: true }]);
    const defs = await constraintDefs(db, ["UserPreferences"], "c");
    expect(defs[CHECK]).toBe(`CHECK ((("notificationPrefs" IS NULL) OR (jsonb_typeof("notificationPrefs") = 'object'::text)))`);
  });

  it("[CF4-MIG2] '[]' y cualquier no-objeto dan 23514; NULL y objetos pasan (owner y kinesoft_app)", async () => {
    for (const asAppRole of [false, true]) {
      const out = await inTx(db, async (tx) => {
        // La fila se crea como owner (es la tx del test); después, si toca, baja a kinesoft_app para los UPDATE.
        await tx.$executeRaw`
          INSERT INTO "UserPreferences" ("userId", "tenantId", "updatedAt") VALUES (${A.userId}, ${A.tenantId}, now())
          ON CONFLICT ("userId") DO NOTHING`;
        if (asAppRole) await asApp(tx, A.tenantId);
        const put = (json: string | null) =>
          attempt(tx, () =>
            tx.$executeRaw`UPDATE "UserPreferences" SET "notificationPrefs" = ${json}::jsonb WHERE "userId" = ${A.userId}`
          );
        const r: Record<string, string> = {};
        for (const [label, json] of [
          ["array", "[]"],
          ["null JSON", "null"],
          ["string", '"x"'],
          ["number", "1"],
          ["bool", "true"],
          ["NULL SQL", null],
          ["objeto vacío", "{}"],
          ["objeto", '{"bookingNew":false}'],
        ] as const) {
          r[label] = (await put(json)).code;
        }
        // El último que pasó quedó escrito (las rechazadas volvieron al SAVEPOINT).
        const [row] = await tx.$queryRaw<{ p: unknown }[]>`
          SELECT "notificationPrefs" AS p FROM "UserPreferences" WHERE "userId" = ${A.userId}`;
        return { r, last: row?.p };
      });
      expect(out.r, asAppRole ? "kinesoft_app" : "owner").toEqual({
        array: "23514",
        "null JSON": "23514",
        string: "23514",
        number: "23514",
        bool: "23514",
        "NULL SQL": "OK",
        "objeto vacío": "OK",
        objeto: "OK",
      });
      expect(out.last).toEqual({ bookingNew: false });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF4-MIG3] @updatedAt de Prisma
  // ═══════════════════════════════════════════════════════════════════
  it("[CF4-MIG3] service.update mueve updatedAt (versión del lock optimista); un SELECT no la toca", async () => {
    // Fija una versión vieja conocida (SQL crudo: @updatedAt no corre) para que el cambio sea inequívoco.
    const old = new Date("2026-01-01T12:00:00.000Z");
    await db.$executeRaw`UPDATE "Service" SET "updatedAt" = ${old} WHERE id = ${A.serviceId}`;
    const before = await db.service.findUniqueOrThrow({ where: { id: A.serviceId }, select: { updatedAt: true } });
    expect(before.updatedAt.toISOString()).toBe(old.toISOString());

    const t0 = Date.now();
    const after = await db.service.update({
      where: { id: A.serviceId },
      data: { priceCents: { increment: 100 } },
      select: { updatedAt: true },
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(old.getTime());
    expect(Math.abs(after.updatedAt.getTime() - t0)).toBeLessThan(60_000);

    const [{ updatedAt: stored }] = await db.$queryRaw<{ updatedAt: Date }[]>`
      SELECT "updatedAt" FROM "Service" WHERE id = ${A.serviceId}`;
    expect(stored.getTime()).toBe(after.updatedAt.getTime());
  });
});

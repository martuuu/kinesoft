/**
 * GA · corrida 6 · W0 · sesión C6-MIG (21-nov). Las tres migraciones de la corrida, aplicadas en el Docker local:
 *   M41 `20261123120000_ga_planes_oferta`  (OFE: SaasOfferConfig GLOBAL_READONLY + SaasOfferChange SERVICE_ONLY con trigger)
 *   M42 `20261124120000_ga_sitio_niveles`  (SIT: TenantSite, TenantSiteGrant TENANT_READONLY, TenantSiteImage, 2 columnas,
 *                                           3 CHECK sobre tablas existentes y el backfill LEGACY de D-GA-5)
 *   M42b `20261125120000_ga_sesiones_revocadas` (SET: UserProfile.sessionsValidAfter TIMESTAMPTZ NULL, recorte del 21-nov)
 * Contrato: `wip-20/ga-c6-design.md` §2.1-§2.5 y §8 «W0» (SQL LITERAL salvo las correcciones del informe de C6-MIG: el
 * guard con `search_path` fijo, las cabeceras con M42b y el 15 % del 21-nov).
 *
 * Corre igual en `test:integration` (la app conecta como `kinesoft_app`), `:owner` (BYPASSRLS, lo de prod) y `:service`;
 * adentro de cada caso de RLS se baja la tx a `kinesoft_app` con `asApp` y, donde importa, a `kinesoft_service`. SQL crudo
 * con columnas explícitas: el test prueba la BASE (salvo el cliente generado, que se mira en [GA-OFE-MIG3] y [GA-SET-MIG2]).
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`): nada queda escrito.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, inTx } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { PENDING_MIGRATIONS } from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M40_NAME = "20261122120000_cf6d_nota_consultorio";
const M41_NAME = "20261123120000_ga_planes_oferta";
const M42_NAME = "20261124120000_ga_sitio_niveles";
const M42B_NAME = "20261125120000_ga_sesiones_revocadas";
const read = (name: string) => readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, "");
/** El INSERT del backfill D-GA-5, LITERAL del archivo de M42 ([GA-SIT-MIG6] lo re-corre). */
const BACKFILL = (() => {
  const raw = read(M42_NAME);
  const from = raw.indexOf(`INSERT INTO "TenantSiteGrant"`);
  const to = raw.indexOf("ON CONFLICT DO NOTHING;", from) + "ON CONFLICT DO NOTHING".length;
  return raw.slice(from, to);
})();

describe.skipIf(!RUN)("[GA-C6-MIG] M41 · M42 · M42b: oferta configurable, sitio en niveles y corte de sesiones", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
  }, 60_000);
  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });

  const run = (tx: Tx, sql: string, ...params: unknown[]) => attempt(tx, () => tx.$executeRawUnsafe(sql, ...params));
  const count = async (tx: Tx, sql: string, ...params: unknown[]) =>
    Number((await tx.$queryRawUnsafe<{ n: bigint }[]>(sql, ...params))[0]?.n ?? 0);
  /** Una fila de SaasOfferChange con SOLO las columnas dadas (las demás NULL, como las deja el escritor por SQL crudo, C-OFE2). */
  async function insertChange(tx: Tx, cols: Record<string, unknown>) {
    const id = `gaofe-${uniqueSuffix()}`;
    const all = { id, effectiveFrom: new Date("2026-12-01T03:00:00Z"), ...cols };
    const keys = Object.keys(all);
    const casts: Record<string, string> = { plan: `::"SaasPlan"`, launchPlans: "::text[]", launchStartsOn: "::date", launchEndsOn: "::date", previous: "::jsonb" };
    const sql = `INSERT INTO "SaasOfferChange" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((k, i) => `$${i + 1}${casts[k] ?? ""}`).join(", ")})`;
    return { id, r: await run(tx, sql, ...keys.map((k) => (all as Record<string, unknown>)[k])) };
  }
  async function insertSite(tx: Tx, cols: Record<string, unknown> = {}) {
    const all = { tenantId: A.tenantId, ...cols };
    const keys = Object.keys(all);
    return run(tx, `INSERT INTO "TenantSite" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, ...Object.values(all));
  }
  async function insertGrant(tx: Tx, cols: Record<string, unknown> = {}) {
    const id = (cols.id as string) ?? `gasit-g-${uniqueSuffix()}`;
    const all = { id, tenantId: A.tenantId, source: "PLATFORM", ...cols };
    const keys = Object.keys(all);
    const r = await run(tx, `INSERT INTO "TenantSiteGrant" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, ...Object.values(all));
    return { id, r };
  }
  async function insertImage(tx: Tx, cols: Record<string, unknown> = {}) {
    const id = (cols.id as string) ?? `gasitimg${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}`;
    const tenantId = (cols.tenantId as string) ?? A.tenantId;
    const all = {
      id, tenantId, kind: "GALLERY", position: 0,
      storageKey: `${tenantId}/site/${id}/l.jpg`, thumbKey: `${tenantId}/site/${id}/s.jpg`,
      width: 1600, height: 1200, thumbWidth: 800, thumbHeight: 600, sizeBytes: 300000, createdByUserId: A.userId,
      ...cols,
    };
    const keys = Object.keys(all);
    const r = await run(tx, `INSERT INTO "TenantSiteImage" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, ...Object.values(all));
    return { id, r };
  }

  // ═══════════════════════════════════════════════════════════════════
  // Los archivos
  // ═══════════════════════════════════════════════════════════════════
  it("[GA-SIT-MIG9] los 3 archivos: aditivos, BEGIN + lock_timeout + COMMIT, en orden después de M40, y PENDING con su sha256 = checksum del Docker", async () => {
    for (const name of [M41_NAME, M42_NAME, M42B_NAME]) {
      const sql = noComments(read(name));
      expect(sql, name).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
      expect(sql, name).toMatch(/COMMIT;\s*$/);
      // `UPDATE "` / `DELETE FROM`: sentencias de datos (el «BEFORE UPDATE OR DELETE» del trigger de M41 no lo es).
      expect(sql, name).not.toMatch(/\bDROP\b|\bUPDATE "|\bDELETE FROM\b|CREATE OR REPLACE|SET NOT NULL|NOT VALID|\bGRANT\b|\bCONCURRENTLY\b|ALTER TYPE/i);
    }
    expect([M40_NAME, M41_NAME, M42_NAME, M42B_NAME]).toEqual([M40_NAME, M41_NAME, M42_NAME, M42B_NAME].slice().sort());
    // M41: sin ALTER sobre tablas existentes; M42: las existentes AL FINAL, Practitioner última; M42b: un solo ADD COLUMN.
    expect(noComments(read(M41_NAME))).not.toMatch(/ALTER TABLE "(?!SaasOffer)/);
    const m42 = noComments(read(M42_NAME));
    const lastCreate = m42.lastIndexOf("CREATE ");
    for (const t of ["SupportThread", "Location", "Practitioner"]) expect(m42.indexOf(`ALTER TABLE "${t}"`), t).toBeGreaterThan(lastCreate);
    expect(m42.indexOf(`ALTER TABLE "Practitioner"`)).toBeGreaterThan(m42.indexOf(`ALTER TABLE "Location"`));
    expect(noComments(read(M42B_NAME)).replace(/\s+/g, " ").trim()).toBe(
      `BEGIN; SET LOCAL lock_timeout = '5s'; ALTER TABLE "UserProfile" ADD COLUMN "sessionsValidAfter" TIMESTAMPTZ; COMMIT;`
    );
    // Las tres al final de PENDING, con el sha256 del archivo = el checksum que dejó `migrate deploy` en el Docker.
    // GA WA2 (WA2-MIG) suma M42c detrás: las tres se buscan por clave, no por la cola de la lista.
    const ga = PENDING_MIGRATIONS.filter((m) => ["M41", "M42", "M42b"].includes(m.key));
    expect(ga.map((m) => [m.key, m.name])).toEqual([["M41", M41_NAME], ["M42", M42_NAME], ["M42b", M42B_NAME]]);
    const ck = await db.$queryRawUnsafe<{ n: string; c: string }[]>(
      `SELECT migration_name AS n, checksum AS c FROM _prisma_migrations WHERE migration_name = ANY($1::text[]) AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      [M41_NAME, M42_NAME, M42B_NAME]
    );
    for (const m of ga) {
      expect(m.sha256, m.key).toBe(sha(m.name));
      expect(ck.find((x) => x.n === m.name)?.c, m.key).toBe(m.sha256);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // M41 · OFE
  // ═══════════════════════════════════════════════════════════════════
  it("[GA-OFE-MIG1] ENABLE + FORCE; con kinesoft_app SaasOfferConfig se lee y no se escribe, SaasOfferChange ni se lee ni se escribe", async () => {
    const rls = await db.$queryRawUnsafe<{ t: string; e: boolean; f: boolean }[]>(
      `SELECT relname AS t, relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE relname IN ('SaasOfferConfig','SaasOfferChange') ORDER BY 1`
    );
    expect(rls).toEqual([{ t: "SaasOfferChange", e: true, f: true }, { t: "SaasOfferConfig", e: true, f: true }]);
    const out = await inTx(db, async (tx) => {
      const ch = await insertChange(tx, { kind: "ANNUAL_PUBLIC", annualPublic: true }); // como owner (lo que corre el canal service)
      await asApp(tx, A.tenantId);
      return {
        cfgRead: await count(tx, `SELECT count(*) AS n FROM "SaasOfferConfig"`),
        cfgInsert: (await run(tx, `INSERT INTO "SaasOfferConfig" (id) VALUES ('default')`)).code,
        cfgUpdate: await tx.$executeRawUnsafe(`UPDATE "SaasOfferConfig" SET "annualDiscountPct" = 20`),
        cfgDelete: await tx.$executeRawUnsafe(`DELETE FROM "SaasOfferConfig"`),
        chRead: await count(tx, `SELECT count(*) AS n FROM "SaasOfferChange" WHERE id = $1`, ch.id),
        chInsert: (await insertChange(tx, { kind: "ANNUAL_PUBLIC", annualPublic: false })).r.code,
        chDelete: await tx.$executeRawUnsafe(`DELETE FROM "SaasOfferChange" WHERE id = $1`, ch.id),
      };
    });
    expect(out).toEqual({ cfgRead: 1, cfgInsert: "42501", cfgUpdate: 0, cfgDelete: 0, chRead: 0, chInsert: "42501", chDelete: 0 });
  });

  it("[GA-OFE-MIG2] siembra: una fila 'default' con 15 · 14900000 · true (M42d) · {CONSULTORIO,CLINICA} · con las fechas de M42d; otra fila → 23514", async () => {
    const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT id, "annualDiscountPct" AS pct, "sitePriceCents" AS site, "annualPublic" AS pub, "launchEnabled" AS on, "launchStartsOn" AS s,
              "launchEndsOn" AS e, "launchPlans" AS plans, "updatedById" AS by FROM "SaasOfferConfig"`
    );
    // GA WA2 M42d (solo datos, decisiones 3 y 6 de Martin del 24-nov) prende la etapa anual y le pone fechas a la oferta, con el
    // rastro de Plataforma (`m42d_launch`, `m42d_annual_public`); el resto sigue siendo la siembra de M41.
    const launch = await db.saasOfferChange.findUniqueOrThrow({ where: { id: "m42d_launch" } });
    expect(rows).toEqual([
      { id: "default", pct: 15, site: 14900000, pub: true, on: true, s: launch.launchStartsOn, e: new Date("2027-03-31T00:00:00.000Z"), plans: ["CONSULTORIO", "CLINICA"], by: null },
    ]);
    // El cliente generado: @default(15) y la lista NOT NULL.
    const cfg = await db.saasOfferConfig.findUnique({ where: { id: "default" } });
    expect(cfg).toMatchObject({ annualDiscountPct: 15, sitePriceCents: 14900000, annualPublic: true, launchPlans: ["CONSULTORIO", "CLINICA"] });
    const out = await inTx(db, async (tx) => ({
      other: (await run(tx, `INSERT INTO "SaasOfferConfig" (id) VALUES ('otra')`)).code,
      dup: (await run(tx, `INSERT INTO "SaasOfferConfig" (id) VALUES ('default')`)).code,
    }));
    expect(out).toEqual({ other: "23514", dup: "23505" });
  });

  it("[GA-OFE-MIG3] forma por tipo: los 5 válidos entran; columnas de otro tipo, oferta sin planes o con LIBRE, TRIAL_DAYS sin plan, 51 % y '{}' → 23514; Prisma lee NULL como []", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = [
        await insertChange(tx, { kind: "ANNUAL_DISCOUNT", annualDiscountPct: 20, previous: JSON.stringify({ annualDiscountPct: 15 }) }),
        await insertChange(tx, { kind: "SITE_PRICE", sitePriceCents: 15900000 }),
        await insertChange(tx, { kind: "ANNUAL_PUBLIC", annualPublic: true }),
        await insertChange(tx, { kind: "LAUNCH_OFFER", launchEnabled: true, launchPlans: ["CONSULTORIO"], launchStartsOn: "2026-12-01", launchEndsOn: "2027-01-31" }),
        await insertChange(tx, { kind: "LAUNCH_OFFER", launchEnabled: false, launchPlans: [] }),
        await insertChange(tx, { kind: "TRIAL_DAYS", plan: "CONSULTORIO", trialDays: 30 }),
      ];
      const bad = {
        discountWithPrice: (await insertChange(tx, { kind: "ANNUAL_DISCOUNT", annualDiscountPct: 20, sitePriceCents: 1 })).r.code,
        launchOnNoPlans: (await insertChange(tx, { kind: "LAUNCH_OFFER", launchEnabled: true, launchPlans: [] })).r.code,
        launchLibre: (await insertChange(tx, { kind: "LAUNCH_OFFER", launchEnabled: true, launchPlans: ["LIBRE"] })).r.code,
        launchNullInside: (await insertChange(tx, { kind: "LAUNCH_OFFER", launchEnabled: true, launchPlans: ["CLINICA", null] })).r.code,
        launchDatesInverted: (await insertChange(tx, { kind: "LAUNCH_OFFER", launchEnabled: true, launchPlans: ["CLINICA"], launchStartsOn: "2027-01-02", launchEndsOn: "2027-01-01" })).r.code,
        trialNoPlan: (await insertChange(tx, { kind: "TRIAL_DAYS", trialDays: 30 })).r.code,
        trial91: (await insertChange(tx, { kind: "TRIAL_DAYS", plan: "CLINICA", trialDays: 91 })).r.code,
        pct51: (await insertChange(tx, { kind: "ANNUAL_DISCOUNT", annualDiscountPct: 51 })).r.code,
        emptyListOtherKind: (await insertChange(tx, { kind: "SITE_PRICE", sitePriceCents: 1, launchPlans: [] })).r.code,
        unknownKind: (await insertChange(tx, { kind: "OTRO" })).r.code,
        noValue: (await insertChange(tx, { kind: "SITE_PRICE" })).r.code,
        previousArray: (await insertChange(tx, { kind: "ANNUAL_PUBLIC", annualPublic: true, previous: "[]" })).r.code,
        note501: (await insertChange(tx, { kind: "ANNUAL_PUBLIC", annualPublic: true, note: "x".repeat(501) })).r.code,
      };
      // R-22 / C-OFE2: Prisma no tiene lista opcional; un NULL de la base se lee como []. El lector distingue por `kind`.
      const viaPrisma = await tx.saasOfferChange.findUnique({ where: { id: ok[0].id } });
      return { ok: ok.map((x) => x.r.code), bad, launchPlansOfDiscount: viaPrisma?.launchPlans, plan: viaPrisma?.plan ?? null };
    });
    expect(out.ok).toEqual(["OK", "OK", "OK", "OK", "OK", "OK"]);
    expect(out.bad).toEqual({
      discountWithPrice: "23514", launchOnNoPlans: "23514", launchLibre: "23514", launchNullInside: "23514", launchDatesInverted: "23514",
      trialNoPlan: "23514", trial91: "23514", pct51: "23514", emptyListOtherKind: "23514", unknownKind: "23514", noValue: "23514",
      previousArray: "23514", note501: "23514",
    });
    expect(out.launchPlansOfDiscount).toEqual([]);
    expect(out.plan).toBeNull();
  });

  it("[GA-OFE-MIG4] solo inserción (también para el owner y el service): UPDATE de la nota, DELETE y TRUNCATE tiran; appliedAt NULL → valor pasa; valor → otro, no", async () => {
    for (const role of ["owner", "kinesoft_service"] as const) {
      const out = await inTx(db, async (tx) => {
        if (role === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
        const { id } = await insertChange(tx, { kind: "SITE_PRICE", sitePriceCents: 100 });
        return {
          note: (await run(tx, `UPDATE "SaasOfferChange" SET note = 'otra' WHERE id = $1`, id)).code,
          del: (await run(tx, `DELETE FROM "SaasOfferChange" WHERE id = $1`, id)).code,
          trunc: (await run(tx, `TRUNCATE "SaasOfferChange"`)).code,
          applyAndNote: (await run(tx, `UPDATE "SaasOfferChange" SET "appliedAt" = now(), note = 'x' WHERE id = $1`, id)).code,
          apply: (await run(tx, `UPDATE "SaasOfferChange" SET "appliedAt" = now() WHERE id = $1`, id)).code,
          reapply: (await run(tx, `UPDATE "SaasOfferChange" SET "appliedAt" = now() + interval '1 day' WHERE id = $1`, id)).code,
          unapply: (await run(tx, `UPDATE "SaasOfferChange" SET "appliedAt" = NULL WHERE id = $1`, id)).code,
        };
      });
      expect(out, role).toEqual({ note: "P0001", del: "P0001", trunc: role === "owner" ? "P0001" : out.trunc, applyAndNote: "P0001", apply: "OK", reapply: "P0001", unapply: "P0001" });
      // kinesoft_service puede no tener TRUNCATE (privilegio): igual no pasa.
      expect(out.trunc, role).not.toBe("OK");
    }
  });

  it("[GA-OFE-MIG5] CHECK de la fila vigente: 51 %, fechas invertidas, plan desconocido o LIBRE, NULL adentro y «prendida sin planes» → 23514; apagada sin planes, sí", async () => {
    const out = await inTx(db, async (tx) => {
      const upd = async (set: string) => (await run(tx, `UPDATE "SaasOfferConfig" SET ${set} WHERE id = 'default'`)).code;
      return {
        pct51: await upd(`"annualDiscountPct" = 51`),
        pctNeg: await upd(`"annualDiscountPct" = -1`),
        price: await upd(`"sitePriceCents" = -1`),
        dates: await upd(`"launchStartsOn" = '2027-02-01', "launchEndsOn" = '2027-01-01'`),
        unknownPlan: await upd(`"launchPlans" = ARRAY['PREMIUM']`),
        libre: await upd(`"launchPlans" = ARRAY['LIBRE']`),
        nullInside: await upd(`"launchPlans" = ARRAY['CLINICA', NULL]`),
        onNoPlans: await upd(`"launchPlans" = ARRAY[]::text[]`),
        offNoPlans: await upd(`"launchEnabled" = false, "launchPlans" = ARRAY[]::text[]`),
        sameDay: await upd(`"launchStartsOn" = '2027-01-01', "launchEndsOn" = '2027-01-01'`),
        pct50: await upd(`"annualDiscountPct" = 50`),
      };
    });
    expect(out).toEqual({
      pct51: "23514", pctNeg: "23514", price: "23514", dates: "23514", unknownPlan: "23514", libre: "23514", nullInside: "23514",
      onNoPlans: "23514", offNoPlans: "OK", sameDay: "OK", pct50: "OK",
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // M42 · SIT
  // ═══════════════════════════════════════════════════════════════════
  it("[GA-SIT-MIG1] las 3 tablas con ENABLE + FORCE y sus policies (TenantSite / TenantSiteImage ALL de tenant; TenantSiteGrant solo SELECT)", async () => {
    const r = await db.$queryRawUnsafe<{ t: string; e: boolean; f: boolean; p: string | null }[]>(
      `SELECT c.relname AS t, c.relrowsecurity AS e, c.relforcerowsecurity AS f,
              (SELECT string_agg(p.policyname || ':' || p.cmd || ':' || coalesce(p.qual, '-') || ':' || coalesce(p.with_check, '-'), ' | ' ORDER BY p.policyname)
                 FROM pg_policies p WHERE p.tablename = c.relname) AS p
         FROM pg_class c WHERE c.relname IN ('TenantSite','TenantSiteGrant','TenantSiteImage') AND c.relkind = 'r' ORDER BY 1`
    );
    const T = `("tenantId" = app_current_tenant_id())`;
    expect(r).toEqual([
      { t: "TenantSite", e: true, f: true, p: `TenantSite_tenant_isolation:ALL:${T}:${T}` },
      { t: "TenantSiteGrant", e: true, f: true, p: `TenantSiteGrant_tenant_select:SELECT:${T}:-` },
      { t: "TenantSiteImage", e: true, f: true, p: `TenantSiteImage_tenant_isolation:ALL:${T}:${T}` },
    ]);
  });

  it("[GA-SIT-MIG2] con kinesoft_app, otro consultorio no lee ni escribe TenantSite ni TenantSiteImage; el propio sí", async () => {
    const other = await inTx(db, async (tx) => {
      expect((await insertSite(tx)).code).toBe("OK");
      const img = await insertImage(tx);
      expect(img.r.code).toBe("OK");
      await asApp(tx, `gasit-otro-${uniqueSuffix()}`);
      return {
        readSite: await count(tx, `SELECT count(*) AS n FROM "TenantSite" WHERE "tenantId" = $1`, A.tenantId),
        readImg: await count(tx, `SELECT count(*) AS n FROM "TenantSiteImage" WHERE id = $1`, img.id),
        updSite: await tx.$executeRawUnsafe(`UPDATE "TenantSite" SET "showPrices" = true WHERE "tenantId" = $1`, A.tenantId),
        delImg: await tx.$executeRawUnsafe(`DELETE FROM "TenantSiteImage" WHERE id = $1`, img.id),
        insImg: (await insertImage(tx, { kind: "COVER" })).r.code,
      };
    });
    expect(other).toEqual({ readSite: 0, readImg: 0, updSite: 0, delImg: 0, insImg: "42501" });
    const own = await inTx(db, async (tx) => {
      await asApp(tx, A.tenantId);
      const site = (await insertSite(tx, { baseLayout: "CENTERED" })).code;
      const img = await insertImage(tx, { kind: "COVER" });
      return {
        site,
        img: img.r.code,
        upd: await tx.$executeRawUnsafe(`UPDATE "TenantSite" SET "showPrices" = true WHERE "tenantId" = $1`, A.tenantId),
        read: await count(tx, `SELECT count(*) AS n FROM "TenantSiteImage" WHERE id = $1`, img.id),
      };
    });
    expect(own).toEqual({ site: "OK", img: "OK", upd: 1, read: 1 });
  });

  it("[GA-SIT-MIG3] TenantSiteGrant: el consultorio lee los suyos y NO puede insertar, actualizar ni borrar", async () => {
    const out = await inTx(db, async (tx) => {
      const g = await insertGrant(tx, { grantedByUserId: "superadmin" });
      expect(g.r.code).toBe("OK");
      await asApp(tx, A.tenantId);
      return {
        read: await count(tx, `SELECT count(*) AS n FROM "TenantSiteGrant" WHERE id = $1`, g.id),
        ins: (await insertGrant(tx, { source: "PURCHASE", amountCents: 0 })).r.code,
        upd: await tx.$executeRawUnsafe(`UPDATE "TenantSiteGrant" SET note = 'mío' WHERE id = $1`, g.id),
        del: await tx.$executeRawUnsafe(`DELETE FROM "TenantSiteGrant" WHERE id = $1`, g.id),
      };
    });
    expect(out).toEqual({ read: 1, ins: "42501", upd: 0, del: 0 });
  });

  it("[GA-SIT-MIG4] cada CHECK rebota su caso (23514) y los bordes válidos entran", async () => {
    const out = await inTx(db, async (tx) => {
      const site = (cols: Record<string, unknown>) => insertSite(tx, cols).then((r) => r.code);
      const grant = (cols: Record<string, unknown>) => insertGrant(tx, cols).then((x) => x.r.code);
      const img = (cols: Record<string, unknown>) => insertImage(tx, cols).then((x) => x.r.code);
      const B = `gasit-otro-${uniqueSuffix()}`;
      // Sede nueva con la indicación (el consultorio efímero puede no tener ninguna: un UPDATE de 0 filas daría «OK» falso).
      const loc = (note: string) =>
        run(tx, `INSERT INTO "Location" (id, "tenantId", name, "arrivalNote", "updatedAt") VALUES ($1, $2, 'Sede', $3, now())`, `gasit-l-${uniqueSuffix()}`, A.tenantId, note).then((r) => r.code);
      const r = {
        instagramSpaces: await site({ instagram: "kine sur" }),
        instagramUpper: await site({ instagram: "KineSur" }),
        instagramDotEnd: await site({ instagram: "kine." }),
        baseLayout: await site({ baseLayout: "WIDE" }),
        template: await site({ template: "OTRO" }),
        visitNoteNewline: await site({ visitNote: "Traé\nropa cómoda" }),
        visitNote241: await site({ visitNote: "x".repeat(241) }),
        requestWithoutDate: await site({ requestedPayment: "ANNUAL" }),
        requestThreadWithoutDate: await site({ requestThreadId: "t1" }),
        listedWithoutDate: await site({ showcaseListed: true }),
        hiddenWithoutReason: await site({ showcaseHiddenAt: new Date(), showcaseHiddenById: "sa" }),
        hiddenShortReason: await site({ showcaseHiddenAt: new Date(), showcaseHiddenById: "sa", showcaseHiddenReason: " ab " }),
        label1: await site({ showcaseLabel: "K" }),
        previewNeg: await site({ previewNonce: -1 }),
        legacyWithEnd: await grant({ source: "LEGACY", endsAt: new Date("2027-01-01"), endsReason: "MANUAL" }),
        purchaseWithEnd: await grant({ source: "PURCHASE", endsAt: new Date("2027-01-01"), endsReason: "MANUAL" }),
        endWithoutReason: await grant({ source: "PLATFORM", endsAt: new Date("2027-01-01") }),
        endBeforeStart: await grant({ source: "PLATFORM", startsAt: new Date("2027-01-02"), endsAt: new Date("2027-01-01"), endsReason: "MANUAL" }),
        amountNotPurchase: await grant({ source: "PLATFORM", amountCents: 100 }),
        revokedNoReason: await grant({ source: "PLATFORM", revokedAt: new Date(), revokedByUserId: "sa" }),
        unknownSource: await grant({ source: "GIFT" }),
        storageKeyOtherTenant: await img({ storageKey: `${B}/site/x/l.jpg` }),
        thumbKeyLogo: await img({ thumbKey: `${A.tenantId}/logo.png` }),
        gallery6: await img({ position: 6 }),
        coverPosition1: await img({ kind: "COVER", position: 1 }),
        captionOnCover: await img({ kind: "COVER", caption: "Hola" }),
        captionNewline: await img({ caption: "a\nb" }),
        tooSmall: await img({ width: 599 }),
        tooHeavy: await img({ sizeBytes: 2097153 }),
        focus101: await img({ focusX: 101 }),
        bio401: (await run(tx, `UPDATE "Practitioner" SET bio = $2 WHERE id = $1`, A.practitionerId, "x".repeat(401))).code,
        bioBlank: (await run(tx, `UPDATE "Practitioner" SET bio = '   ' WHERE id = $1`, A.practitionerId)).code,
        bioEmpty: (await run(tx, `UPDATE "Practitioner" SET bio = '' WHERE id = $1`, A.practitionerId)).code,
        arrivalNewline: await loc("Timbre 3\nB"),
        arrival201: await loc("x".repeat(201)),
        arrivalBlank: await loc("  "),
        topicUnknown: (await run(tx, `INSERT INTO "SupportThread" (id, kind, "tenantId", subject, topic) VALUES ($1, 'TENANT', $2, 'Sitio', 'OTRO')`, `gasit-t-${uniqueSuffix()}`, A.tenantId)).code,
      };
      const ok = {
        site: await site({ instagram: "kine.sur_2", visitNote: "Traé ropa cómoda", showcaseLabel: "Nutrición", template: "PRECISA", requestedAt: new Date(), requestedPayment: "ONE_TIME", requestedTemplate: "PRECISA" }),
        bio400: (await run(tx, `UPDATE "Practitioner" SET bio = $2 WHERE id = $1`, A.practitionerId, "ñ".repeat(400))).code,
        arrival: await loc("Timbre 3B, por el pasillo"),
        arrival200: await loc("ñ".repeat(200)),
        topic: (await run(tx, `INSERT INTO "SupportThread" (id, kind, "tenantId", subject, topic) VALUES ($1, 'TENANT', $2, 'Sitio PRO', 'SITE_PRO')`, `gasit-t-${uniqueSuffix()}`, A.tenantId)).code,
        purchase: await grant({ source: "PURCHASE", amountCents: 14900000 }),
        bonus: await grant({ source: "ANNUAL_BONUS", endsAt: new Date("2099-01-01"), endsReason: "SUBSCRIPTION_CANCELLED" }),
        gallery5: await img({ position: 5, caption: "Sala de espera" }),
      };
      return { r, ok };
    });
    for (const [k, v] of Object.entries(out.r)) expect(v, k).toBe("23514");
    for (const [k, v] of Object.entries(out.ok)) expect(v, k).toBe("OK");
  });

  it("[GA-SIT-MIG5] segundo otorgamiento sin revocar del mismo origen → 23505; revocado el primero, entra; otro origen convive", async () => {
    const out = await inTx(db, async (tx) => {
      const first = await insertGrant(tx, { source: "PLATFORM" });
      const dup = (await insertGrant(tx, { source: "PLATFORM" })).r.code;
      const other = (await insertGrant(tx, { source: "PURCHASE" })).r.code;
      await tx.$executeRawUnsafe(
        `UPDATE "TenantSiteGrant" SET "revokedAt" = now(), "revokedReason" = 'Reintegro', "revokedByUserId" = 'sa' WHERE id = $1`,
        first.id
      );
      const again = (await insertGrant(tx, { source: "PLATFORM" })).r.code;
      return { first: first.r.code, dup, other, again };
    });
    expect(out).toEqual({ first: "OK", dup: "23505", other: "OK", again: "OK" });
  });

  it("[GA-SIT-MIG6] backfill D-GA-5 (INSERT literal de M42): publicado, «publicó y apagó» y siteEnabled sin fecha reciben LEGACY; el que nunca publicó, no; re-correrlo no duplica", async () => {
    const out = await inTx(db, async (tx) => {
      const mk = async (tag: string, enabled: boolean, at: string | null) => {
        const id = `gasit-bf-${tag}-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "Tenant" (id, slug, name, "siteEnabled", "siteEnabledAt", "updatedAt") VALUES ($1, $1, 'Consultorio de prueba', $2, $3::timestamp, now())`,
          id,
          enabled,
          at
        );
        return id;
      };
      const ids = {
        published: await mk("pub", true, "2026-11-05 12:00:00"),
        off: await mk("off", false, "2026-11-06 12:00:00"),
        undated: await mk("undated", true, null),
        never: await mk("never", false, null),
      };
      const q = () =>
        tx.$queryRawUnsafe<{ t: string; id: string; s: string; st: Date; e: Date | null; r: Date | null; by: string | null; note: string }[]>(
          `SELECT "tenantId" AS t, id, source AS s, "startsAt" AS st, "endsAt" AS e, "revokedAt" AS r, "grantedByUserId" AS by, note
             FROM "TenantSiteGrant" WHERE "tenantId" = ANY($1::text[]) ORDER BY 1`,
          Object.values(ids)
        );
      await tx.$executeRawUnsafe(BACKFILL);
      const first = await q();
      await tx.$executeRawUnsafe(BACKFILL);
      const second = await q();
      return { ids, first, second };
    });
    const by = (t: string) => out.first.find((x) => x.t === t);
    for (const k of ["published", "off", "undated"] as const) {
      expect(by(out.ids[k]), k).toMatchObject({ id: `sitegrant_legacy_${out.ids[k]}`, s: "LEGACY", e: null, r: null, by: null, note: "Sitio publicado antes de los niveles (D-GA-5)" });
    }
    expect(by(out.ids.published)?.st.toISOString()).toBe("2026-11-05T12:00:00.000Z");
    expect(by(out.ids.never)).toBeUndefined();
    expect(out.second).toEqual(out.first);
  });

  it("[GA-SIT-MIG7] segunda portada (o segunda lateral) → 23505; segunda foto de galería entra", async () => {
    const out = await inTx(db, async (tx) => ({
      cover1: (await insertImage(tx, { kind: "COVER" })).r.code,
      cover2: (await insertImage(tx, { kind: "COVER" })).r.code,
      side1: (await insertImage(tx, { kind: "BASE_SIDE" })).r.code,
      side2: (await insertImage(tx, { kind: "BASE_SIDE" })).r.code,
      gal1: (await insertImage(tx, { position: 0 })).r.code,
      gal2: (await insertImage(tx, { position: 0 })).r.code,
    }));
    expect(out).toEqual({ cover1: "OK", cover2: "23505", side1: "OK", side2: "23505", gal1: "OK", gal2: "OK" });
  });

  it("[GA-SIT-MIG8] el guard real (`node scripts/guard-tenant-isolation.mjs`) pasa con las categorías nuevas", () => {
    const outText = execFileSync("node", [path.join(process.cwd(), "scripts", "guard-tenant-isolation.mjs")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(outText).toMatch(/Every tenantId model is policied or explicitly allowlisted/);
    expect(outText).toMatch(/GLOBAL_READONLY \(\d+\): ENABLE \+ FORCE, SELECT-only policies/);
    const guard = readFileSync(path.join(process.cwd(), "scripts", "guard-tenant-isolation.mjs"), "utf8");
    const setOf = (name: string) => guard.slice(guard.indexOf(`const ${name} = new Set([`), guard.indexOf("]);", guard.indexOf(`const ${name} = new Set([`)));
    expect(setOf("GLOBAL_READONLY")).toContain(`"SaasOfferConfig"`);
    expect(setOf("SERVICE_ONLY")).toContain(`"SaasOfferChange"`);
    expect(setOf("TENANT_READONLY")).toContain(`"TenantSiteGrant"`);
    for (const t of ["TenantSite", "TenantSiteImage"]) expect(guard, t).not.toContain(`"${t}",`);
  });

  // ═══════════════════════════════════════════════════════════════════
  // M42b · SET
  // ═══════════════════════════════════════════════════════════════════
  it("[GA-SET-MIG1] UserProfile.sessionsValidAfter: timestamptz(6), NULL, sin DEFAULT ni backfill; sin CHECK, índice ni FK; UserProfile sigue sin RLS", async () => {
    const [c] = await db.$queryRawUnsafe<{ t: string; n: string; d: string | null; p: number }[]>(
      `SELECT udt_name AS t, is_nullable AS n, column_default AS d, datetime_precision::int AS p FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'UserProfile' AND column_name = 'sessionsValidAfter'`
    );
    expect(c).toEqual({ t: "timestamptz", n: "YES", d: null, p: 6 });
    const deps = await count(
      db as unknown as Tx,
      `SELECT count(*) AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = '"UserProfile"'::regclass AND a.attname = 'sessionsValidAfter'`
    );
    const idx = await count(
      db as unknown as Tx,
      `SELECT count(*) AS n FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = '"UserProfile"'::regclass AND a.attname = 'sessionsValidAfter'`
    );
    expect({ deps, idx }).toEqual({ deps: 0, idx: 0 });
    const [rls] = await db.$queryRawUnsafe<{ e: boolean }[]>(`SELECT relrowsecurity AS e FROM pg_class WHERE oid = '"UserProfile"'::regclass`);
    expect(rls.e).toBe(false);
    // Ninguna cuenta quedó con corte (sin backfill): la del tenant efímero, recién creada, tampoco.
    const own = await db.userProfile.findUnique({ where: { id: A.userId }, select: { sessionsValidAfter: true } });
    expect(own).toEqual({ sessionsValidAfter: null });
  });

  it("[GA-SET-MIG2] el corte es un INSTANTE: se guarda y se compara contra el `iat` (epoch) igual en cualquier zona de sesión y con los 3 roles", async () => {
    for (const role of ["owner", "kinesoft_app", "kinesoft_service"] as const) {
      const out = await inTx(db, async (tx) => {
        if (role === "kinesoft_app") await asApp(tx, A.tenantId);
        if (role === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'America/Argentina/Buenos_Aires'`);
        // 21-nov-2026 15:00 AR = 18:00 UTC: un token emitido un segundo antes cae; uno emitido en el instante, no.
        const upd = await tx.$executeRawUnsafe(
          `UPDATE "UserProfile" SET "sessionsValidAfter" = '2026-11-21 15:00:00-03' WHERE id = $1`,
          A.userId
        );
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'UTC'`);
        const [x] = await tx.$queryRawUnsafe<{ epoch: number; before: boolean; after: boolean }[]>(
          `SELECT extract(epoch FROM "sessionsValidAfter")::float8 AS epoch,
                  to_timestamp($2::float8) < "sessionsValidAfter" AS before,
                  to_timestamp($3::float8) < "sessionsValidAfter" AS after
             FROM "UserProfile" WHERE id = $1`,
          A.userId,
          Date.UTC(2026, 10, 21, 17, 59, 59) / 1000,
          Date.UTC(2026, 10, 21, 18, 0, 0) / 1000
        );
        const viaPrisma = await tx.userProfile.findUnique({ where: { id: A.userId }, select: { sessionsValidAfter: true } });
        return { upd, ...x, prisma: viaPrisma?.sessionsValidAfter?.toISOString() };
      });
      expect(out, role).toEqual({ upd: 1, epoch: Date.UTC(2026, 10, 21, 18, 0, 0) / 1000, before: true, after: false, prisma: "2026-11-21T18:00:00.000Z" });
    }
  });
});

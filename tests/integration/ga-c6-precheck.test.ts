/**
 * GA · corrida 6 · W0 · sesión C6-MIG (21-nov): los chequeos del precheck de M41, M42 y M42b (`wip-20/ga-c6-design.md` §2.6) y
 * `pre.SIT.reservedSlugs`, contra el Docker con las tres aplicadas. Los «antes» se prueban DESHACIENDO la migración dentro de
 * una tx con ROLLBACK (molde cf6d-mig [CF6D-MIG6]); las roturas del «después», también en ROLLBACK. Nada queda escrito.
 *   [GA-OFE-PRE1] `pre.M41.absent` FAIL aplicada y PASS con M41 deshecha; `planConfig` PASS; `trialDays` solo informa.
 *   [GA-OFE-PRE2] `post.M41.*` en PASS; sin un CHECK (o con otra definición) `post.M41.checks` cae y lo nombra; el guard sin
 *                 search_path cae.
 *   [GA-SIT-PRE1] `pre.M42.bioShape` FAIL con una presentación de 401 y el detalle no trae el texto.
 *   [GA-SIT-PRE2] `post.M42.legacy` PASS en local y FAIL si a un publicado le falta su otorgamiento (o sobra uno del backfill).
 *   [GA-SIT-PRE3] `pre.SIT.reservedSlugs` FAIL con un alias `v`; corre siempre en el `--pre`.
 *   [GA-SIT-PRE4] `post.M42.indexes` exige el WHERE exacto de los dos parciales únicos.
 *   [GA-SIT-PRE5] Ningún detalle de los chequeos nuevos trae nombres de personas, mails ni texto libre.
 *   [GA-SET-PRE1] M42b: `pre.M42b.absent` FAIL aplicada / PASS deshecha; `post.M42b.column` PASS y cae con un índice o un DEFAULT.
 *   [GA-C6-PRE6]  `--pre` local: las 3 «ya aplicadas» con sus gates en SKIP; forzado, ninguna consulta tira; `--post` sin FAIL.
 */
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inTx } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  M41_CHECKS,
  M42_PARTIAL_INDEXES,
  m41AbsentCheck,
  m41ChecksCheck,
  m41GuardCheck,
  m41ObjectsCheck,
  m41PlanConfigCheck,
  m41RlsCheck,
  m41SeedCheck,
  m41TrialDaysCheck,
  m42AbsentCheck,
  m42BioShapeCheck,
  m42ChecksCheck,
  m42IndexesCheck,
  m42LegacyCheck,
  m42LegacyGapCheck,
  m42ObjectsCheck,
  m42RlsCheck,
  m42RowsCheck,
  m42TargetsCheck,
  m42bAbsentCheck,
  m42bColumnCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
  sitReservedSlugsCheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const PRECHECK = { db: undefined as unknown as PrismaClient, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
const GA_KEYS = ["M41", "M42", "M42b"];
/** Deshace M41 dentro de la tx (las tablas se llevan sus CHECK, índices, triggers y policies). */
const UNDO_M41 = [`DROP TABLE "SaasOfferChange"`, `DROP TABLE "SaasOfferConfig"`, `DROP FUNCTION saas_offer_change_guard()`];
/** Deshace M42 dentro de la tx. */
const UNDO_M42 = [
  `DROP TABLE "TenantSiteImage"`,
  `DROP TABLE "TenantSiteGrant"`,
  `DROP TABLE "TenantSite"`,
  `ALTER TABLE "SupportThread" DROP COLUMN topic`,
  `ALTER TABLE "Location" DROP COLUMN "arrivalNote"`,
  `ALTER TABLE "Practitioner" DROP CONSTRAINT "Practitioner_bio_check"`,
];

describe.skipIf(!RUN)("[GA-C6-PRE] precheck de M41 · M42 · M42b", () => {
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

  const exec = async (tx: Tx, sqls: string[]) => {
    for (const s of sqls) await tx.$executeRawUnsafe(s);
  };

  it("[GA-OFE-PRE1] pre.M41.absent FAIL aplicada y PASS con M41 deshecha; planConfig PASS (y cae sin la PK); trialDays solo informa", async () => {
    const out = await inTx(db, async (tx) => {
      const applied = await m41AbsentCheck(tx);
      const plan = await m41PlanConfigCheck(tx);
      const trial = await m41TrialDaysCheck(tx);
      await exec(tx, UNDO_M41);
      const undone = await m41AbsentCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "SaasPlanConfig" DROP CONSTRAINT "SaasPlanConfig_pkey" CASCADE`);
      const noPk = await m41PlanConfigCheck(tx);
      return { applied, plan, trial, undone, noPk };
    });
    expect(out.applied.status).toBe("FAIL");
    expect(out.applied.detail).toBe(
      "ya existen (alguien los creó a mano o la migración quedó a medias): tabla SaasOfferChange, tabla SaasOfferConfig, función saas_offer_change_guard; además: trigger SaasOfferChange_guard, trigger SaasOfferChange_no_truncate"
    );
    expect(out.undone).toEqual({ status: "PASS", detail: "ninguno de los 5 objetos existe todavía" });
    expect(out.plan).toEqual({ status: "PASS", detail: "SaasPlanConfig_pkey (plan) válida · 4 filas: CLINICA, CONSULTORIO, INDIVIDUAL, LIBRE" });
    expect(out.noPk.status).toBe("FAIL");
    expect(out.trial.status).toBe("PASS");
    expect(out.trial.detail).toMatch(/^(INDIVIDUAL|CONSULTORIO|CLINICA|LIBRE) \d+ días/);
    expect(out.trial.detail).toMatch(/el default del código es 30\)$/);
  });

  it("[GA-OFE-PRE2] post.M41.* en PASS; un CHECK de menos o cambiado hace caer checks y lo nombra; el guard sin search_path cae", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = {
        objects: await m41ObjectsCheck(tx),
        checks: await m41ChecksCheck(tx),
        guard: await m41GuardCheck(tx),
        rls: await m41RlsCheck(tx),
        seed: await m41SeedCheck(tx),
      };
      await tx.$executeRawUnsafe(`ALTER TABLE "SaasOfferChange" DROP CONSTRAINT "SaasOfferChange_note_check"`);
      const missing = await m41ChecksCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "SaasOfferChange" ADD CONSTRAINT "SaasOfferChange_note_check" CHECK (note IS NULL OR length(note) <= 5000)`);
      const changed = await m41ChecksCheck(tx);
      await tx.$executeRawUnsafe(`ALTER FUNCTION saas_offer_change_guard() RESET search_path`);
      const guard = await m41GuardCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "SaasOfferConfig" DROP CONSTRAINT "SaasOfferConfig_singleton_check"`);
      await tx.$executeRawUnsafe(`INSERT INTO "SaasOfferConfig" (id) VALUES ('otra')`);
      const seed = await m41SeedCheck(tx);
      await tx.$executeRawUnsafe(`CREATE POLICY "SaasOfferChange_x" ON "SaasOfferChange" FOR SELECT USING (true)`);
      const rls = await m41RlsCheck(tx);
      return { ok, missing, changed, guard, seed, rls };
    });
    for (const [k, v] of Object.entries(out.ok)) expect(v.status, `${k}: ${v.detail}`).toBe("PASS");
    expect(out.ok.objects.detail).toBe("2 tablas con sus 27 columnas exactas · 1 FK exactas · 4 índices válidos y exactos");
    expect(out.ok.checks.detail).toBe(`${M41_CHECKS.length} CHECK validados · definiciones = las del SQL del repo · las tablas nuevas con sus ${M41_CHECKS.length} CHECK y ninguno de más`);
    // GA WA2 M42d (solo datos) prende la etapa anual y le pone fechas a la oferta: la fila ya no es la siembra (informativo, PASS).
    expect(out.ok.seed.detail).toMatch(
      /^una fila 'default': 15 % · Sitio 14900000 centavos · pago anual PRENDIDO · oferta prendida \{CONSULTORIO,CLINICA\} · fechas \d{4}-\d{2}-\d{2} → 2027-03-31 \(distinta de la siembra: cambiada desde Plataforma, no es FAIL\)$/
    );
    expect(out.missing).toEqual({ status: "FAIL", detail: "CHECK faltantes o sin validar: SaasOfferChange_note_check" });
    expect(out.changed).toEqual({ status: "FAIL", detail: "definición distinta a la del repo (¿creado a mano?): SaasOfferChange_note_check" });
    expect(out.guard.status).toBe("FAIL");
    expect(out.seed.status).toBe("FAIL");
    expect(out.rls.status).toBe("FAIL");
  });

  it("[GA-SIT-PRE1] pre.M42.bioShape FAIL con una presentación de 401 (sin el CHECK, en ROLLBACK) y el detalle trae tenantId:id, nunca el texto", async () => {
    const BIO = `Kinesióloga ${"especialista ".repeat(40)}`.slice(0, 401);
    const out = await inTx(db, async (tx) => {
      const ok = await m42BioShapeCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "Practitioner" DROP CONSTRAINT "Practitioner_bio_check"`);
      await tx.$executeRawUnsafe(`UPDATE "Practitioner" SET bio = $2 WHERE id = $1`, A.practitionerId, BIO);
      return { ok, bad: await m42BioShapeCheck(tx) };
    });
    expect(BIO).toHaveLength(401);
    expect(out.ok.status).toBe("PASS");
    expect(out.bad.status).toBe("FAIL");
    expect(out.bad.detail).toContain(`${A.tenantId}:${A.practitionerId}`);
    expect(out.bad.detail).not.toMatch(/Kinesióloga|especialista/);
  });

  it("[GA-SIT-PRE2] post.M42.legacy PASS en local; FAIL si a un publicado antes de M42 le falta el otorgamiento, o si sobra uno del backfill", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = await m42LegacyCheck(tx);
      await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "siteEnabled" = true, "siteEnabledAt" = '2026-01-01 12:00:00' WHERE id = $1`, A.tenantId);
      const missing = await m42LegacyCheck(tx);
      await tx.$executeRawUnsafe(
        `INSERT INTO "TenantSiteGrant" (id, "tenantId", source) VALUES ('sitegrant_legacy_' || $1, $1, 'LEGACY')`,
        A.tenantId
      );
      const fixed = await m42LegacyCheck(tx);
      await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "siteEnabled" = false, "siteEnabledAt" = NULL WHERE id = $1`, A.tenantId);
      const extra = await m42LegacyCheck(tx);
      // legacyGap: publicó DESPUÉS de M42 sin ningún otorgamiento → WARN con el slug y la fecha (nunca FAIL).
      await tx.$executeRawUnsafe(`DELETE FROM "TenantSiteGrant" WHERE "tenantId" = $1`, A.tenantId);
      const gapOk = await m42LegacyGapCheck(tx);
      await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "siteEnabled" = true, "siteEnabledAt" = now() AT TIME ZONE 'UTC' + interval '1 hour' WHERE id = $1`, A.tenantId);
      const gap = await m42LegacyGapCheck(tx);
      return { ok, missing, fixed, extra, gapOk, gap };
    });
    expect(out.ok.status).toBe("PASS");
    expect(out.missing.status).toBe("FAIL");
    expect(out.missing.detail).toContain(`«${A.slug}» → ${A.tenantId}`);
    expect(out.fixed.status).toBe("PASS");
    expect(out.extra).toEqual({ status: "FAIL", detail: `1 filas del backfill de más (consultorio que no había publicado): sitegrant_legacy_${A.tenantId}` });
    expect(out.gapOk.status).toBe("PASS");
    expect(out.gap.status).toBe("WARN");
    expect(out.gap.detail).toContain(`«${A.slug}»`);
  });

  it("[GA-SIT-PRE3] pre.SIT.reservedSlugs PASS en local y FAIL con un alias `v` ; en el --pre corre siempre, en su grupo", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = await sitReservedSlugsCheck(tx);
      await tx.$executeRawUnsafe(`INSERT INTO "TenantSlugAlias" (slug, "tenantId") VALUES ('v', $1)`, A.tenantId);
      return { ok, bad: await sitReservedSlugsCheck(tx) };
    });
    expect(out.ok).toEqual({ status: "PASS", detail: "ninguno de los 1 slugs del Sitio (v) está en uso" });
    expect(out.bad.status).toBe("FAIL");
    expect(out.bad.detail).toContain(`TenantSlugAlias «v» → ${A.tenantId}`);
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    expect(pre.rows.find((r) => r.id === "pre.SIT.reservedSlugs")).toMatchObject({ group: "SIT", status: "PASS" });
  });

  it("[GA-SIT-PRE4] post.M42.indexes PASS y exige el WHERE exacto de los dos parciales únicos", async () => {
    expect([...M42_PARTIAL_INDEXES].sort()).toEqual(["TenantSiteGrant_live_key", "TenantSiteImage_single_key"]);
    const out = await inTx(db, async (tx) => {
      const ok = await m42IndexesCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX "TenantSiteGrant_live_key"`);
      await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "TenantSiteGrant_live_key" ON "TenantSiteGrant"("tenantId", "source")`);
      const noWhere = await m42IndexesCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX "TenantSiteGrant_live_key"`);
      await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "TenantSiteGrant_live_key" ON "TenantSiteGrant"("tenantId", "source") WHERE "endsAt" IS NULL`);
      const otherWhere = await m42IndexesCheck(tx);
      return { ok, noWhere, otherWhere };
    });
    expect(out.ok).toEqual({ status: "PASS", detail: "7 índices válidos y exactos (2 parciales con su WHERE: drift aceptado)" });
    expect(out.noWhere).toEqual({ status: "FAIL", detail: "con otra definición (¿sin el WHERE?): TenantSiteGrant_live_key" });
    expect(out.otherWhere).toEqual({ status: "FAIL", detail: "con otra definición (¿sin el WHERE?): TenantSiteGrant_live_key" });
  });

  it("[GA-SIT-PRE6] pre.M42.absent / targets y post.M42.objects / checks / rls: PASS donde corresponde y caen con su rotura", async () => {
    const out = await inTx(db, async (tx) => {
      const after = {
        absent: await m42AbsentCheck(tx),
        objects: await m42ObjectsCheck(tx),
        // GA WA2: con M42c aplicada en el Docker, el CHECK de temas es el ensanchado (`m42ChecksCheck(tx, true)`).
        checks: await m42ChecksCheck(tx, true),
        rls: await m42RlsCheck(tx),
        rows: await m42RowsCheck(tx),
      };
      await tx.$executeRawUnsafe(`ALTER TABLE "TenantSiteGrant" DROP CONSTRAINT "TenantSiteGrant_tenantId_fkey"`);
      await tx.$executeRawUnsafe(
        `ALTER TABLE "TenantSiteGrant" ADD CONSTRAINT "TenantSiteGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON DELETE CASCADE`
      );
      const fkCascade = await m42ObjectsCheck(tx);
      await tx.$executeRawUnsafe(`CREATE POLICY "TenantSiteGrant_w" ON "TenantSiteGrant" FOR INSERT WITH CHECK ("tenantId" = app_current_tenant_id())`);
      const writePolicy = await m42RlsCheck(tx);
      await exec(tx, UNDO_M42);
      return { after, fkCascade, writePolicy, undone: await m42AbsentCheck(tx), targets: await m42TargetsCheck(tx) };
    });
    expect(out.after.absent.status).toBe("FAIL");
    for (const k of ["objects", "checks", "rls", "rows"] as const) expect(out.after[k].status, `${k}: ${out.after[k].detail}`).toBe("PASS");
    expect(out.after.objects.detail).toBe("3 tablas con sus 61 columnas exactas · Location.arrivalNote, SupportThread.topic: text NULL sin DEFAULT · 3 FK exactas");
    expect(out.fkCascade.status).toBe("FAIL");
    expect(out.writePolicy.status).toBe("FAIL");
    expect(out.undone).toEqual({ status: "PASS", detail: "ninguno de los 10 objetos existe todavía" });
    expect(out.targets.status).toBe("PASS");
  });

  it("[GA-SET-PRE1] M42b: pre.M42b.absent FAIL aplicada / PASS deshecha; post.M42b.column PASS y cae con un índice o un DEFAULT", async () => {
    const out = await inTx(db, async (tx) => {
      const applied = await m42bAbsentCheck(tx);
      const ok = await m42bColumnCheck(tx);
      await tx.$executeRawUnsafe(`CREATE INDEX "UserProfile_sva_idx" ON "UserProfile"("sessionsValidAfter")`);
      const withIndex = await m42bColumnCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX "UserProfile_sva_idx"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "UserProfile" ALTER COLUMN "sessionsValidAfter" SET DEFAULT now()`);
      const withDefault = await m42bColumnCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "UserProfile" DROP COLUMN "sessionsValidAfter"`);
      return { applied, ok, withIndex, withDefault, undone: await m42bAbsentCheck(tx) };
    });
    expect(out.applied).toEqual({ status: "FAIL", detail: "ya existen (alguien los creó a mano o la migración quedó a medias): columna UserProfile.sessionsValidAfter" });
    expect(out.ok).toEqual({ status: "PASS", detail: "UserProfile.sessionsValidAfter: timestamptz(6), NULL, sin DEFAULT; sin CHECK, índice ni FK" });
    expect(out.withIndex).toEqual({ status: "FAIL", detail: "restricciones o índices sobre la columna (M42b no crea ninguno): UserProfile_sva_idx" });
    expect(out.withDefault.status).toBe("FAIL");
    expect(out.undone).toEqual({ status: "PASS", detail: "ninguno de los 1 objetos existe todavía" });
  });

  it("[GA-C6-PRE6] --pre local: M41 / M42 / M42b «ya aplicadas» con sus gates en SKIP; forzado, ninguna consulta tira y lastMigration cae; --post sin FAIL", async () => {
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    for (const k of GA_KEYS) {
      expect(pre.rows.find((r) => r.id === `pre.state.${k}`)?.status, k).toBe("WARN");
      const gates = pre.rows.filter((r) => r.group === k && !r.id.startsWith("pre.state."));
      expect(gates.length, k).toBeGreaterThan(0);
      for (const g of gates) expect(g, g.id).toMatchObject({ status: "SKIP", detail: `${k} ya aplicada` });
    }
    expect(pre.rows.find((r) => r.id === "pre.activity.locks")?.title).toMatch(/, SupportThread, Location, SaasPlanConfig, UserProfile, WhatsAppAccount, WhatsAppMessage\)$/);
    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    const last = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M41.lastMigration"]).toMatchObject({ status: "FAIL", detail: `última = ${last} (≠ 20261122120000_cf6d_nota_consultorio): prod no está donde el runbook supone` });
    for (const id of ["pre.M41.absent", "pre.M42.absent", "pre.M42b.absent"]) expect(f[id].status, id).toBe("FAIL");
    for (const id of ["pre.M41.planConfig", "pre.M41.trialDays", "pre.M42.targets", "pre.M42.bioShape", "pre.M42.legacySites", "pre.M42b.target"]) {
      expect(f[id].status, `${id}: ${f[id].detail}`).toBe("PASS");
    }
    expect(["PASS", "WARN", "SKIP"]).toContain(f["pre.M42.storage"].status);
    expect(["PASS", "WARN"]).toContain(f["pre.M42.activity"].status);
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const fails = post.rows.filter((r) => r.status === "FAIL");
    expect(fails, JSON.stringify(fails, null, 2)).toEqual([]);
    expect(post.rows.filter((r) => GA_KEYS.includes(r.group)).map((r) => r.id).sort()).toEqual(
      [
        "post.M41.checks", "post.M41.guard", "post.M41.objects", "post.M41.rls", "post.M41.seed",
        "post.M42.checks", "post.M42.indexes", "post.M42.legacy", "post.M42.legacyGap", "post.M42.objects", "post.M42.rls", "post.M42.rows",
        "post.M42b.column", "post.M42b.rows",
      ].sort()
    );
  });

  it("[GA-SIT-PRE5] ningún detalle de los chequeos nuevos trae nombres de personas, mails ni texto libre", async () => {
    const names = await db.userProfile.findUnique({ where: { id: A.userId }, select: { email: true, fullName: true } });
    const out = await inTx(db, async (tx) => {
      // Un consultorio publicado con texto libre en todos lados (presentación, indicación, «antes de venir», tema del ticket).
      await tx.$executeRawUnsafe(`UPDATE "Tenant" SET "siteEnabled" = true, "siteEnabledAt" = now() AT TIME ZONE 'UTC' + interval '1 hour' WHERE id = $1`, A.tenantId);
      await tx.$executeRawUnsafe(`UPDATE "Practitioner" SET bio = 'Texto libre de la presentación' WHERE id = $1`, A.practitionerId);
      await tx.$executeRawUnsafe(`INSERT INTO "TenantSite" ("tenantId", "visitNote") VALUES ($1, 'Texto libre de antes de venir')`, A.tenantId);
      await tx.$executeRawUnsafe(`UPDATE "UserProfile" SET "sessionsValidAfter" = now() WHERE id = $1`, A.userId);
      const fns = [m41TrialDaysCheck, m41SeedCheck, m42BioShapeCheck, m42LegacyCheck, m42LegacyGapCheck, m42RowsCheck, m42TargetsCheck, sitReservedSlugsCheck, m42bColumnCheck];
      const details: string[] = [];
      for (const fn of fns) details.push((await fn(tx)).detail);
      return details;
    });
    const pre = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const all = [...out, ...[...pre.rows, ...post.rows].filter((r) => GA_KEYS.includes(r.group) || r.group === "SIT").map((r) => r.detail)];
    for (const d of all) {
      expect(d).not.toMatch(/@/);
      expect(d).not.toMatch(/Texto libre/);
      if (names?.email) expect(d).not.toContain(names.email);
      if (names?.fullName) expect(d).not.toContain(names.fullName);
    }
  });
});

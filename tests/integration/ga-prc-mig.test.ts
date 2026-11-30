/**
 * GA · WA2 · W0b · sesión PRC-MIG (25-nov): M42d `20261127120000_ga_precios_lista_anual` (SOLO DATOS) contra el Docker con la
 * migración aplicada por `migrate deploy`. Diseño `wip-20/ga-wa2-design.md` §D; decisiones 3 y 6 de Martin (plan GA §13.2).
 * Los «desde cero» y las variantes se prueban DESHACIENDO M42d dentro de una tx con ROLLBACK y corriendo el bloque DO del
 * archivo, literal (mismo texto que aplicó `migrate deploy`). Nada de eso queda escrito.
 *   [GA-PRC-MIG1] valores en la base, una sola fila en _prisma_migrations con el checksum; `--post` con post.M42d.* en PASS y
 *                 `--pre` con M42d «ya aplicada» (forzado: ninguna consulta tira, targets PASS, lastMigration cae).
 *   [GA-PRC-MIG2] historial con la forma de la action: mismas columnas en NULL que `schedulePlanPriceInTx` /
 *                 `scheduleOfferChangeInTx` + `auditPlatformGlobalInTx` sin usuario (símbolos REALES), vigencia = medianoche AR.
 *   [GA-PRC-MIG3] auditoría: 6 filas `m42d:<id>`, payload de la action + `source: 'M42d'`, sin actor ni consultorio.
 *   [GA-PRC-MIG4] re-correr el bloque sobre lo aplicado no suma filas ni cambia valores.
 *   [GA-PRC-MIG5] desde cero (estado de prod antes de M42d): escribe las 6 filas con sus valores y la oferta desde HOY (AR);
 *                 la segunda corrida no suma nada.
 *   [GA-PRC-MIG6] no pisa: precio ya cargado, precio con un cambio pendiente, «Consultá» con historial, prueba distinta de 14 y
 *                 oferta con historial → ninguna fila; la etapa queda apagada (faltan precios) y post.M42d.* lo marca.
 *   [GA-PRC-MIG7] la etapa anual solo con los TRES precios: con uno sin cargar no se prende; con los tres ya cargados por
 *                 Plataforma se prende aunque M42d no cargue ninguno.
 *   [GA-PRC-MIG8] lecturas reales: `getPublicOffer` → «anual» con la oferta hasta el 31-03-2027; el catálogo y `buildPricing`
 *                 publican 19.890 / 67.065 / 116.365 por mes y 238.680 / 804.780 / 1.396.380 por año, Sitio bonificado en
 *                 Consultorio y Clínica.
 *   [GA-PRC-MIG9] con `SAAS_BILLING_MODE=off`, ni cargos ni mails; con `manual`, el cargo sale al precio de M42d y el mail
 *                 «Nuevo precio del plan» también (paridad con la carga manual, D-PRC-3: lo decide BIL).
 *   [GA-PRC-MIG10] el `--pre` de prod corre ANTES de M41 / M42 (van en el mismo deploy): `pre.M42d.targets` sin las tablas de la
 *                 oferta y `pre.M42c.oldIndex` sin el CHECK de temas dan PASS si esas migraciones están pendientes, FAIL si no.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inTx } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { usePassthroughUnstableCache } from "@/tests/helpers/integration-setup";
import {
  M42D_CHANGE_IDS,
  M42D_LAUNCH_ENDS_ON,
  M42D_NOTE_PRICE,
  M42D_PLANS,
  M42D_PRICES,
  PENDING_MIGRATIONS,
  m42cOldIndexCheck,
  m42dAuditPostCheck,
  m42dNoPendingPostCheck,
  m42dOfferPostCheck,
  m42dPricesPostCheck,
  m42dTargetsCheck,
  m42dTrialPostCheck,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";
import { schedulePlanPriceInTx, runSaasBilling } from "@/lib/saas-billing-internal";
import { scheduleOfferChangeInTx } from "@/lib/saas-offer-internal";
import { offerValueJson } from "@/lib/saas-offer-logic";
import { auditPlatformGlobalInTx } from "@/lib/audit";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { getPublicPlanCatalog } from "@/lib/saas-plans-public";
import { buildPricing, NO_PRICING_FLAGS } from "@/components/marketing/pricing/model";
import { formatARS } from "@/lib/format";
import { __setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from "@/lib/email";
import { addDaysKey, arMidnight } from "@/lib/saas-billing-logic";
import { toARDateKey } from "@/lib/datetime-ar";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
const NAME = "20261127120000_ga_precios_lista_anual";
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const RAW = readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8");
/** El cuerpo del archivo, literal: un solo DO (sin el BEGIN / COMMIT, que acá pone la tx del test). */
const DO_BLOCK = /DO \$m42d\$[\s\S]*?\$m42d\$;/.exec(RAW)![0];
const PRECHECK = { mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
const SCRIPT_ACTOR = { userId: null, email: null, homeTenantId: null };
const PLANS_SQL = `('INDIVIDUAL','CONSULTORIO','CLINICA')`;

async function runM42d(tx: Tx): Promise<void> {
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
  await tx.$executeRawUnsafe(DO_BLOCK);
}
/**
 * El estado de prod ANTES de M42d (M8 + M41 sin tocar): precios NULL, Individual 14 días, oferta sin fechas, etapa «lista» y
 * SIN historial. El historial es de solo inserción (trigger): se vacía con `session_replication_role = replica` (superusuario:
 * solo el Docker), dentro de la tx del test.
 */
async function undoM42d(tx: Tx): Promise<void> {
  await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
  await tx.$executeRawUnsafe(`DELETE FROM "PlatformAuditEvent" WHERE "idempotencyKey" LIKE 'm42d:%'`);
  await tx.$executeRawUnsafe(`DELETE FROM "SaasPlanPriceChange"`);
  await tx.$executeRawUnsafe(`DELETE FROM "SaasOfferChange"`);
  await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = origin`);
  await tx.$executeRawUnsafe(`UPDATE "SaasPlanConfig" SET "priceCents" = NULL WHERE plan::text IN ${PLANS_SQL}`);
  await tx.$executeRawUnsafe(`UPDATE "SaasPlanConfig" SET "trialDays" = 14 WHERE plan = 'INDIVIDUAL'`);
  await tx.$executeRawUnsafe(`UPDATE "SaasOfferConfig" SET "annualPublic" = false, "launchStartsOn" = NULL, "launchEndsOn" = NULL WHERE id = 'default'`);
}
async function snapshot(tx: Tx | PrismaClient) {
  const q = <T,>(s: string) => (tx as Tx).$queryRawUnsafe<T[]>(s);
  const [n] = await q<{ pc: number; oc: number; ae: number }>(
    `SELECT (SELECT count(*)::int FROM "SaasPlanPriceChange") AS pc, (SELECT count(*)::int FROM "SaasOfferChange") AS oc,
            (SELECT count(*)::int FROM "PlatformAuditEvent" WHERE "idempotencyKey" LIKE 'm42d:%') AS ae`
  );
  const plans = await q<{ plan: string; price: number | null; trial: number }>(
    `SELECT plan::text AS plan, "priceCents" AS price, "trialDays" AS trial FROM "SaasPlanConfig" ORDER BY "sortOrder"`
  );
  const [offer] = await q<{ pub: boolean; on: boolean; s: string | null; e: string | null; plans: string[] }>(
    `SELECT "annualPublic" AS pub, "launchEnabled" AS on, "launchStartsOn"::text AS s, "launchEndsOn"::text AS e, "launchPlans" AS plans
       FROM "SaasOfferConfig" WHERE id = 'default'`
  );
  const m42d = (
    await q<{ id: string }>(
      `SELECT id FROM "SaasPlanPriceChange" WHERE id LIKE 'm42d\\_%' UNION ALL SELECT id FROM "SaasOfferChange" WHERE id LIKE 'm42d\\_%' ORDER BY 1`
    )
  ).map((r) => r.id);
  return { counts: n, plans, offer, m42d };
}
const todayAr = async (tx: Tx) =>
  (await tx.$queryRawUnsafe<{ d: string }[]>(`SELECT (((now() AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date)::text AS d`))[0].d;
const AFTER_PLANS = [
  { plan: "INDIVIDUAL", price: 2340000, trial: 30 },
  { plan: "CONSULTORIO", price: 7890000, trial: 0 },
  { plan: "CLINICA", price: 13690000, trial: 0 },
  { plan: "LIBRE", price: null, trial: 0 },
];
/** Qué columnas quedaron en NULL (la «forma» de una fila, sin sus valores). */
const nullMask = (row: Record<string, unknown>, skip: string[] = []) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !skip.includes(k)).map(([k, v]) => [k, v === null]));

describe.skipIf(!RUN)("[GA-PRC-MIG] M42d: precios de lista, prueba de 30 días, oferta y etapa anual", () => {
  let db: PrismaClient;
  const tenants: EphemeralTenant[] = [];

  beforeAll(() => {
    db = ownerClient();
    usePassthroughUnstableCache();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    __setEmailTransportForTests(null);
    for (const t of tenants) await t.cleanup();
    await db?.$disconnect();
  });

  it("[GA-PRC-MIG1] valores en la base, una fila en _prisma_migrations con el checksum; --post en PASS y --pre la saltea", async () => {
    const s = await snapshot(db);
    expect(s.plans).toEqual(AFTER_PLANS);
    expect(s.offer).toMatchObject({ pub: true, on: true, e: M42D_LAUNCH_ENDS_ON, plans: ["CONSULTORIO", "CLINICA"] });
    expect(s.m42d).toEqual([...M42D_CHANGE_IDS].sort());
    const launch = await db.saasOfferChange.findUniqueOrThrow({ where: { id: "m42d_launch" } });
    expect(s.offer.s).toBe(toARDateKey(launch.createdAt)); // desde el día AR en que corrió
    const mig = await db.$queryRawUnsafe<{ c: string }[]>(
      `SELECT checksum AS c FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      NAME
    );
    expect(mig).toEqual([{ c: PENDING_MIGRATIONS.find((m) => m.key === "M42d")!.sha256 }]);

    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const fails = post.rows.filter((r) => r.status === "FAIL");
    expect(fails, JSON.stringify(fails, null, 2)).toEqual([]);
    const p = post.rows.filter((r) => r.group === "M42d");
    expect(p.map((r) => r.id)).toEqual(["post.M42d.prices", "post.M42d.offer", "post.M42d.trial", "post.M42d.audit", "post.M42d.noPending"]);
    for (const r of p) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    expect(p[3].detail).toBe("6 cambios de M42d, cada uno con su auditoría de Plataforma (source M42d)");

    const pre = await runProdPrecheck({ ...PRECHECK, db });
    expect(pre.rows.find((r) => r.id === "pre.state.M42d")?.status).toBe("WARN");
    const gates = pre.rows.filter((r) => r.group === "M42d" && !r.id.startsWith("pre.state."));
    expect(gates.map((g) => g.id)).toEqual([
      "pre.M42d.lastMigration", "pre.M42d.targets", "pre.M42d.prices", "pre.M42d.pending", "pre.M42d.trial", "pre.M42d.audience",
    ]);
    for (const g of gates) expect(g, g.id).toMatchObject({ status: "SKIP", detail: "M42d ya aplicada" });
    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail) || (r.group === "M42d" && /no se pudo leer/.test(r.detail)))).toEqual([]);
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(f["pre.M42d.lastMigration"]).toMatchObject({ status: "FAIL" });
    // Hotfix del 29-nov (HF-MIG): M42e va detrás, así que en el Docker la última aplicada es la última de PENDING (no M42d).
    const last = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M42d.lastMigration"].detail).toMatch(new RegExp(`^última = ${last} \\(≠ 20261125130000_ga_wa2_whatsapp_v2\\)`));
    for (const id of ["pre.M42d.targets", "pre.M42d.pending", "pre.M42d.prices", "pre.M42d.trial", "pre.M42d.audience"]) {
      expect(f[id].status, `${id}: ${f[id].detail}`).toBe("PASS");
    }
    expect(f["pre.M42d.prices"].detail).toMatch(/^INDIVIDUAL: 2340000 centavos, NO lo toca \(precio ya cargado\)/);
    expect(f["pre.M42d.audience"].detail).toMatch(/^con precio de lista: INDIVIDUAL \d+ · CONSULTORIO \d+ · CLINICA \d+; con precio a medida/);
  });

  it("[GA-PRC-MIG2] historial con la forma de la action (schedulePlanPriceInTx / scheduleOfferChangeInTx + auditoría sin usuario)", async () => {
    const out = await inTx(db, async (tx) => {
      // Cierre de WA2 (gate): la base local es compartida con los E2E, y uno de Plataforma (`tests/e2e/support/arc.ts`)
      // deja `updatedById` de su superadmin en las filas de planes. Lo que se afirma al final es que las escrituras con
      // la forma de la action y un actor SIN usuario no estampan usuario: se parte de NULL dentro de esta tx (rollback).
      await tx.$executeRawUnsafe(`UPDATE "SaasPlanConfig" SET "updatedById" = NULL`);
      const now = new Date();
      const key = toARDateKey(now);
      // Precio: Libre (M42d no lo toca), como `updatePlanPrice` con un actor sin usuario.
      const p = await schedulePlanPriceInTx(tx, { plan: "LIBRE", priceCents: 123400, effectiveFrom: arMidnight(key), note: "x", actorId: null, now });
      await auditPlatformGlobalInTx(tx, {
        actor: SCRIPT_ACTOR,
        action: "platform.billing.plan_price",
        entity: "SaasPlanPriceChange",
        entityId: p.changeId,
        payload: { plan: "LIBRE", priceCents: 123400, previousPriceCents: p.previousPriceCents, effectiveFrom: key, appliedNow: p.appliedNow },
      });
      // Oferta: días de prueba de Consultorio, como `updateOffer`.
      const input = { kind: "TRIAL_DAYS" as const, plan: "CONSULTORIO" as const, trialDays: 7 };
      const o = await scheduleOfferChangeInTx(tx, { input, effectiveFrom: arMidnight(key), note: "x", actorId: null, now });
      if (!o.ok) throw new Error("sin cambios");
      await auditPlatformGlobalInTx(tx, {
        actor: SCRIPT_ACTOR,
        action: "platform.offer.change",
        entity: "SaasOfferChange",
        entityId: o.changeId,
        payload: { kind: input.kind, plan: input.plan, value: offerValueJson(input), previous: offerValueJson(o.previous), effectiveFrom: key, appliedNow: o.appliedNow },
      });
      return {
        key,
        actPrice: await tx.saasPlanPriceChange.findUniqueOrThrow({ where: { id: p.changeId } }),
        m42dPrice: await tx.saasPlanPriceChange.findUniqueOrThrow({ where: { id: "m42d_price_INDIVIDUAL" } }),
        actOffer: await tx.saasOfferChange.findUniqueOrThrow({ where: { id: o.changeId } }),
        m42dOffer: await tx.saasOfferChange.findUniqueOrThrow({ where: { id: "m42d_trial_INDIVIDUAL" } }),
        actAudits: await tx.platformAuditEvent.findMany({ where: { entityId: { in: [p.changeId, o.changeId] } }, orderBy: { entity: "asc" } }),
        m42dAudits: await tx.platformAuditEvent.findMany({
          where: { idempotencyKey: { in: ["m42d:m42d_price_INDIVIDUAL", "m42d:m42d_trial_INDIVIDUAL"] } },
          orderBy: { entity: "asc" },
        }),
        cfg: await tx.saasPlanConfig.findMany({ where: { plan: { in: ["LIBRE", "INDIVIDUAL", "CONSULTORIO"] } }, select: { plan: true, updatedById: true } }),
      };
    });
    // Misma forma: las mismas columnas en NULL (id, plan, montos y textos aparte).
    expect(nullMask(out.m42dPrice, ["id", "note"])).toEqual(nullMask(out.actPrice, ["id", "note"]));
    expect(nullMask(out.m42dOffer, ["id", "note", "launchPlans"])).toEqual(nullMask(out.actOffer, ["id", "note", "launchPlans"]));
    expect(out.m42dOffer.launchPlans).toEqual(out.actOffer.launchPlans); // Prisma lee el NULL explícito como []
    expect(out.m42dPrice).toMatchObject({ previousPriceCents: null, createdById: null, note: M42D_NOTE_PRICE });
    // Vigencia = medianoche AR del día en que corrió (la de `arMidnight`), aplicada en el acto.
    const day = toARDateKey(out.m42dPrice.createdAt);
    expect(out.m42dPrice.effectiveFrom.toISOString()).toBe(arMidnight(day).toISOString());
    expect(out.m42dPrice.appliedAt?.toISOString()).toBe(out.m42dPrice.createdAt.toISOString());
    expect(out.m42dOffer.effectiveFrom.toISOString()).toBe(arMidnight(day).toISOString());
    expect(out.m42dOffer.previous).toEqual(offerValueJson({ kind: "TRIAL_DAYS", plan: "INDIVIDUAL", trialDays: 14 }));
    // Auditoría: mismas columnas en NULL y mismas claves de payload (+ `source`).
    expect(out.m42dAudits.map((a) => a.entity)).toEqual(out.actAudits.map((a) => a.entity));
    out.m42dAudits.forEach((m, i) => {
      const a = out.actAudits[i];
      expect(nullMask(m, ["id", "idempotencyKey"]), m.entity).toEqual(nullMask(a, ["id", "idempotencyKey"]));
      expect(m.action).toBe(a.action);
      expect(Object.keys(m.payload as object).sort()).toEqual([...Object.keys(a.payload as object), "source"].sort());
      expect((m.payload as { platform: unknown }).platform).toEqual((a.payload as { platform: unknown }).platform);
    });
    for (const c of out.cfg) expect(c.updatedById, c.plan).toBeNull();
  });

  it("[GA-PRC-MIG3] auditoría: 6 filas m42d:<id> con el payload de la action + source, sin actor ni consultorio", async () => {
    const a = await db.platformAuditEvent.findMany({ where: { idempotencyKey: { startsWith: "m42d:" } }, orderBy: { entityId: "asc" } });
    expect(a.map((x) => x.idempotencyKey)).toEqual([...M42D_CHANGE_IDS].sort().map((id) => `m42d:${id}`));
    const day = toARDateKey(a[0].createdAt);
    for (const x of a) {
      expect(x, x.entityId!).toMatchObject({ actorId: null, actorEmail: null, tenantId: null, targetUserId: null, ip: null, userAgent: null, requestId: null });
    }
    const by = Object.fromEntries(a.map((x) => [x.entityId, x]));
    const platform = { actorHomeTenantId: null };
    for (const plan of M42D_PLANS) {
      expect(by[`m42d_price_${plan}`]).toMatchObject({ action: "platform.billing.plan_price", entity: "SaasPlanPriceChange" });
      expect(by[`m42d_price_${plan}`].payload).toEqual({
        plan, priceCents: M42D_PRICES[plan], previousPriceCents: null, effectiveFrom: day, appliedNow: true, source: "M42d", platform,
      });
    }
    const offer = (id: string) => by[id].payload;
    expect(offer("m42d_trial_INDIVIDUAL")).toEqual({
      kind: "TRIAL_DAYS", plan: "INDIVIDUAL", value: { plan: "INDIVIDUAL", trialDays: 30 }, previous: { plan: "INDIVIDUAL", trialDays: 14 },
      effectiveFrom: day, appliedNow: true, source: "M42d", platform,
    });
    expect(offer("m42d_launch")).toEqual({
      kind: "LAUNCH_OFFER", plan: null,
      value: { launchEnabled: true, launchStartsOn: day, launchEndsOn: M42D_LAUNCH_ENDS_ON, launchPlans: ["CONSULTORIO", "CLINICA"] },
      previous: { launchEnabled: true, launchStartsOn: null, launchEndsOn: null, launchPlans: ["CONSULTORIO", "CLINICA"] },
      effectiveFrom: day, appliedNow: true, source: "M42d", platform,
    });
    expect(offer("m42d_annual_public")).toEqual({
      kind: "ANNUAL_PUBLIC", plan: null, value: { annualPublic: true }, previous: { annualPublic: false },
      effectiveFrom: day, appliedNow: true, source: "M42d", platform,
    });
    for (const x of a) expect(x.entity === "SaasPlanPriceChange" || x.action === "platform.offer.change", x.entityId!).toBe(true);
  });

  it("[GA-PRC-MIG4] re-correr el bloque sobre lo aplicado no suma filas ni cambia valores", async () => {
    const out = await inTx(db, async (tx) => {
      const before = await snapshot(tx);
      await runM42d(tx);
      await runM42d(tx);
      return { before, after: await snapshot(tx) };
    });
    expect(out.after).toEqual(out.before);
    expect(out.after.counts.ae).toBe(6);
  });

  it("[GA-PRC-MIG5] desde cero (prod antes de M42d): 6 filas, valores y oferta desde HOY; la segunda corrida no suma nada", async () => {
    const out = await inTx(db, async (tx) => {
      await undoM42d(tx);
      const empty = await snapshot(tx);
      await runM42d(tx);
      const once = await snapshot(tx);
      await runM42d(tx);
      return { empty, once, twice: await snapshot(tx), today: await todayAr(tx), post: await m42dPricesPostCheck(tx), audit: await m42dAuditPostCheck(tx) };
    });
    expect(out.empty.counts).toEqual({ pc: 0, oc: 0, ae: 0 });
    expect(out.empty.plans.map((p) => p.price)).toEqual([null, null, null, null]);
    expect(out.once.plans).toEqual(AFTER_PLANS);
    expect(out.once.offer).toEqual({ pub: true, on: true, s: out.today, e: M42D_LAUNCH_ENDS_ON, plans: ["CONSULTORIO", "CLINICA"] });
    expect(out.once.counts).toEqual({ pc: 3, oc: 3, ae: 6 });
    expect(out.once.m42d).toEqual([...M42D_CHANGE_IDS].sort());
    expect(out.twice).toEqual(out.once);
    expect(out.post.status).toBe("PASS");
    expect(out.audit.status).toBe("PASS");
  });

  it("[GA-PRC-MIG6] no pisa precio cargado, cambio pendiente, «Consultá» con historial, prueba ≠ 14 ni oferta con historial", async () => {
    const out = await inTx(db, async (tx) => {
      await undoM42d(tx);
      const now = new Date();
      const key = toARDateKey(now);
      // Individual: precio cargado a mano (sin historial). Consultorio: un cambio programado a futuro. Clínica: «Consultá»
      // vuelto a poner desde Plataforma (historial aplicado con NULL).
      await tx.$executeRawUnsafe(`UPDATE "SaasPlanConfig" SET "priceCents" = 1000000 WHERE plan = 'INDIVIDUAL'`);
      await schedulePlanPriceInTx(tx, { plan: "CONSULTORIO", priceCents: 5000000, effectiveFrom: arMidnight(addDaysKey(key, 10)), note: null, actorId: null, now });
      await schedulePlanPriceInTx(tx, { plan: "CLINICA", priceCents: null, effectiveFrom: arMidnight(key), note: null, actorId: null, now });
      await tx.$executeRawUnsafe(`UPDATE "SaasPlanConfig" SET "trialDays" = 21 WHERE plan = 'INDIVIDUAL'`);
      const launch = { kind: "LAUNCH_OFFER" as const, launchEnabled: false, launchStartsOn: null, launchEndsOn: null, launchPlans: ["CONSULTORIO" as const] };
      await scheduleOfferChangeInTx(tx, { input: launch, effectiveFrom: arMidnight(key), note: null, actorId: null, now });
      const before = await snapshot(tx);
      await runM42d(tx);
      return {
        before,
        after: await snapshot(tx),
        post: {
          prices: await m42dPricesPostCheck(tx),
          offer: await m42dOfferPostCheck(tx),
          trial: await m42dTrialPostCheck(tx),
          audit: await m42dAuditPostCheck(tx),
          noPending: await m42dNoPendingPostCheck(tx),
        },
      };
    });
    expect(out.after).toEqual(out.before);
    expect(out.after.m42d).toEqual([]);
    expect(out.after.plans.slice(0, 3)).toEqual([
      { plan: "INDIVIDUAL", price: 1000000, trial: 21 },
      { plan: "CONSULTORIO", price: null, trial: 0 },
      { plan: "CLINICA", price: null, trial: 0 },
    ]);
    expect(out.after.offer).toMatchObject({ pub: false, on: false, s: null, e: null });
    // El --post lo marca: Individual cargado sin historial y Consultorio sin precio ni historial aplicado → FAIL; la etapa apagada
    // sin historial → FAIL; la oferta y la prueba cambiadas desde Plataforma → WARN; el pendiente de Consultorio → WARN.
    expect(out.post.prices.status).toBe("FAIL");
    expect(out.post.offer.status).toBe("FAIL");
    expect(out.post.offer.detail).toMatch(/etapa «lista»/);
    expect(out.post.trial.status).toBe("FAIL");
    expect(out.post.audit).toEqual({ status: "PASS", detail: "0 cambios de M42d, cada uno con su auditoría de Plataforma (source M42d)" });
    expect(out.post.noPending.status).toBe("WARN");
    expect(out.post.noPending.detail).toMatch(/^cambios programados sin aplicar: precio CONSULTORIO /);
  });

  it("[GA-PRC-MIG7] la etapa anual solo con los TRES precios cargados", async () => {
    const out = await inTx(db, async (tx) => {
      const now = new Date();
      const key = toARDateKey(now);
      await tx.$executeRawUnsafe(`SAVEPOINT a`);
      // (a) Clínica con historial («Consultá» de Plataforma): M42d carga Individual y Consultorio, no Clínica → etapa apagada.
      await undoM42d(tx);
      await schedulePlanPriceInTx(tx, { plan: "CLINICA", priceCents: null, effectiveFrom: arMidnight(key), note: null, actorId: null, now });
      await runM42d(tx);
      const missingOne = await snapshot(tx);
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT a`);
      // (b) Los tres cargados antes desde Plataforma: M42d no carga ninguno, pero prende la etapa.
      await undoM42d(tx);
      for (const plan of M42D_PLANS) {
        await schedulePlanPriceInTx(tx, { plan, priceCents: 100000, effectiveFrom: arMidnight(key), note: null, actorId: null, now });
      }
      await runM42d(tx);
      return { missingOne, allLoaded: await snapshot(tx), prices: await m42dPricesPostCheck(tx) };
    });
    expect(out.missingOne.plans.slice(0, 3).map((p) => p.price)).toEqual([2340000, 7890000, null]);
    expect(out.missingOne.offer.pub).toBe(false);
    expect(out.missingOne.m42d).toEqual(["m42d_launch", "m42d_price_CONSULTORIO", "m42d_price_INDIVIDUAL", "m42d_trial_INDIVIDUAL"]);
    expect(out.allLoaded.plans.slice(0, 3).map((p) => p.price)).toEqual([100000, 100000, 100000]);
    expect(out.allLoaded.offer.pub).toBe(true);
    expect(out.allLoaded.m42d).toEqual(["m42d_annual_public", "m42d_launch", "m42d_trial_INDIVIDUAL"]);
    expect(out.prices.status).toBe("WARN"); // los cargó Plataforma, no M42d
  });

  it("[GA-PRC-MIG8] lecturas reales: «anual», oferta hasta el 31-03-2027 y los montos publicados", async () => {
    const pub = await getPublicOffer();
    const launchRow = await db.saasOfferChange.findUniqueOrThrow({ where: { id: "m42d_launch" } });
    expect(pub.stage).toBe("anual");
    expect(pub.offer).toEqual({
      annualDiscountPct: 15,
      sitePriceCents: 14900000,
      launch: { enabled: true, startsOn: toARDateKey(launchRow.createdAt), endsOn: M42D_LAUNCH_ENDS_ON, plans: ["CONSULTORIO", "CLINICA"] },
    });
    const catalog = await getPublicPlanCatalog();
    expect(catalog.map((p) => [p.plan, p.priceCents, p.trialDays])).toEqual([
      ["INDIVIDUAL", 2340000, 30],
      ["CONSULTORIO", 7890000, 0],
      ["CLINICA", 13690000, 0],
      ["LIBRE", null, 0],
    ]);
    const model = buildPricing(catalog, pub.offer, NO_PRICING_FLAGS, toARDateKey(new Date()), pub.stage);
    expect(model.stage).toBe("anual");
    expect(
      model.rows.map((r) => [r.plan, r.price.kind === "priced" ? [r.price.list, r.price.equivalent, r.price.annualTotal, r.price.discounted] : r.price.kind, r.siteBonus])
    ).toEqual([
      ["INDIVIDUAL", [formatARS(2340000), formatARS(1989000), formatARS(23868000), true], false],
      ["CONSULTORIO", [formatARS(7890000), formatARS(6706500), formatARS(80478000), true], true],
      ["CLINICA", [formatARS(13690000), formatARS(11636500), formatARS(139638000), true], true],
    ]);
    expect([formatARS(1989000), formatARS(23868000)].join(" ")).toMatch(/19\.890.*238\.680/);
  });

  it("[GA-PRC-MIG9] con SAAS_BILLING_MODE=off ni cargos ni mails; con manual, el cargo al precio de M42d y el mail de precio nuevo", async () => {
    const sent: SendEmailInput[] = [];
    __setEmailTransportForTests(async (i: SendEmailInput): Promise<SendEmailResult> => {
      sent.push(i);
      return { ok: true, transport: "resend", providerId: `re_${sent.length}` };
    });
    const t = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    tenants.push(t);
    const start = addDaysKey(toARDateKey(new Date()), -2);
    await db.saasSubscription.create({
      data: { tenantId: t.tenantId, anchorDay: Math.min(Number(start.slice(8)), 28), nextChargeAt: arMidnight(start), customPriceCents: null },
    });

    vi.stubEnv("SAAS_BILLING_MODE", "off");
    const off = await runSaasBilling(new Date(), 30_000, { tenantIds: [t.tenantId] });
    expect(off).toMatchObject({ mode: "off", skipped: true, pricesApplied: 0, chargesCreated: 0, mailsClaimed: 0, mailsSent: 0 });
    expect(await db.saasCharge.count({ where: { tenantId: t.tenantId } })).toBe(0);
    expect(sent).toHaveLength(0);

    // Lo que pasaría el día que BIL prenda el cobro (dentro de los 40 días): el cargo al precio de lista de M42d y el mail
    // «Nuevo precio del plan» con la fecha de M42d (paridad con la carga manual; D-PRC-3).
    vi.stubEnv("SAAS_BILLING_MODE", "manual");
    const manual = await runSaasBilling(new Date(), 30_000, { tenantIds: [t.tenantId] });
    expect(manual.chargesCreated).toBe(1);
    const charge = await db.saasCharge.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    expect(charge.amountCents).toBe(M42D_PRICES.CONSULTORIO);
    expect(sent.filter((m) => m.tenantId === t.tenantId).map((m) => m.kind).sort()).toEqual(["billing_charge_created", "billing_price_change"]);
  });

  it("[GA-PRC-MIG10] --pre de prod antes de M41 / M42: targets y oldIndex no frenan si van en el mismo deploy, sí si no", async () => {
    const out = await inTx(db, async (tx) => {
      const applied = await m42dTargetsCheck(tx, false);
      // Prod antes del push: sin las tablas de M41 ni el CHECK de temas de M42 (y con el índice que M42c borra).
      await tx.$executeRawUnsafe(`ALTER TABLE "SaasOfferChange" RENAME TO "SaasOfferChange_prc"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "SaasOfferConfig" RENAME TO "SaasOfferConfig_prc"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "SupportThread" DROP CONSTRAINT "SupportThread_topic_check"`);
      await tx.$executeRawUnsafe(`CREATE UNIQUE INDEX "WhatsAppAccount_tenant_live_key" ON "WhatsAppAccount"("tenantId") WHERE "status" <> 'DISCONNECTED'`);
      return {
        applied,
        targetsPending: await m42dTargetsCheck(tx, true),
        targetsNot: await m42dTargetsCheck(tx, false),
        oldIndexPending: await m42cOldIndexCheck(tx, true),
        oldIndexNot: await m42cOldIndexCheck(tx),
      };
    });
    expect(out.applied.status).toBe("PASS");
    expect(out.targetsPending.status).toBe("PASS");
    expect(out.targetsPending.detail).toMatch(/las crea M41 en este mismo deploy/);
    expect(out.targetsNot).toEqual({ status: "FAIL", detail: "faltan SaasOfferConfig, SaasOfferChange y M41 no está pendiente" });
    expect(out.oldIndexPending.status).toBe("PASS");
    expect(out.oldIndexPending.detail).toMatch(/lo crea M42 en este mismo deploy/);
    expect(out.oldIndexNot.status).toBe("FAIL");
  });
});

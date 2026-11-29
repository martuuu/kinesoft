/**
 * GA · WA2 · W0b · sesión PRC-MIG (25-nov): lo de M42d (`20261127120000_ga_precios_lista_anual`, SOLO DATOS) que no necesita base.
 * Lo que corre contra el Docker está en `tests/integration/ga-prc-mig.test.ts`.
 *   [GA-PRC-PRE1] M42d va en PENDING justo después de M42c, con el sha256 del archivo y un timestamp posterior.
 *   [GA-PRC-PRE2] las constantes del precheck (precios, prueba, fin de la oferta, ids, nota) son las del SQL, literal.
 *   [GA-PRC-PRE3] forma del SQL: BEGIN + lock_timeout + COMMIT, sin DDL, locks oferta → planes antes de escribir, bloques en
 *                 orden precios → prueba → oferta → etapa (la etapa ÚLTIMA y condicionada a los 3 precios), cada bloque con su
 *                 condición, NULL explícitos en el historial de la oferta, auditoría con ON CONFLICT y fechas en UTC explícito.
 *   [GA-PRC-PRE4] la aritmética pública con el 15 % de M41: 19.890 / 67.065 / 116.365 por mes y 238.680 / 804.780 / 1.396.380
 *                 por año (la misma función que `/precios` y la vista previa de Plataforma).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  M41_SEED,
  M42D_CHANGE_IDS,
  M42D_LAUNCH_ENDS_ON,
  M42D_NOTE_PRICE,
  M42D_OFFER_IDS,
  M42D_PLANS,
  M42D_PRICE_IDS,
  M42D_PRICES,
  M42D_TRIAL,
  PENDING_MIGRATIONS,
  m42dAuditKey,
} from "@/scripts/lib/prod-precheck-core";
import { annualMonthlyEquivalentCents, annualTotalCents } from "@/lib/marketing/offer";
import { offerPreviewRows } from "@/lib/saas-offer-logic";

const DIR = path.join(process.cwd(), "prisma", "migrations");
const NAME = "20261127120000_ga_precios_lista_anual";
const raw = readFileSync(path.join(DIR, NAME, "migration.sql"), "utf8");
const sql = raw.replace(/--[^\n]*/g, "");

describe("[GA-PRC-PRE] precheck y forma de M42d (sin base)", () => {
  it("[GA-PRC-PRE1] M42d va en PENDING justo después de M42c, con el sha256 del archivo y un timestamp posterior", () => {
    const at = PENDING_MIGRATIONS.findIndex((m) => m.key === "M42d");
    expect(at).toBeGreaterThan(0);
    expect(PENDING_MIGRATIONS[at - 1].key).toBe("M42c");
    expect(PENDING_MIGRATIONS[at].name).toBe(NAME);
    expect(PENDING_MIGRATIONS[at].name > PENDING_MIGRATIONS[at - 1].name).toBe(true);
    expect(PENDING_MIGRATIONS[at].sha256).toBe(createHash("sha256").update(raw).digest("hex"));
  });

  it("[GA-PRC-PRE2] precios, prueba, fin de la oferta, ids y nota del precheck = los literales del SQL", () => {
    // Decisión 3 de Martin (24-nov), montos ajustados el 29-nov: $ 23.400 / $ 78.900 / $ 136.900; Libre no.
    expect(M42D_PRICES).toEqual({ INDIVIDUAL: 2340000, CONSULTORIO: 7890000, CLINICA: 13690000 });
    const values = /JOIN \(VALUES ([^)]*\)(?:, \([^)]*\))*)\) AS v/.exec(sql)?.[1] ?? "";
    const pairs = [...values.matchAll(/\('(\w+)', (\d+)\)/g)].map((m) => [m[1], Number(m[2])]);
    expect(Object.fromEntries(pairs)).toEqual(M42D_PRICES);
    expect(pairs.map((p) => p[0])).toEqual(M42D_PLANS);
    expect(sql).not.toMatch(/'LIBRE'/);
    // Prueba: 14 → 30 en Individual.
    expect(M42D_TRIAL).toEqual({ plan: "INDIVIDUAL", from: 14, to: 30 });
    expect(sql).toMatch(/IF v_days = 14\s/);
    expect(sql).toContain(`SET "trialDays" = 30, "updatedById" = NULL, "updatedAt" = v_now WHERE "plan" = 'INDIVIDUAL'`);
    expect(sql).toContain(`jsonb_build_object('plan', 'INDIVIDUAL', 'trialDays', 14)`);
    expect(sql).toContain(`jsonb_build_object('plan', 'INDIVIDUAL', 'trialDays', 30)`);
    // Oferta hasta el 31-03-2027 (decisión 6).
    expect(M42D_LAUNCH_ENDS_ON).toBe("2027-03-31");
    expect(sql).toContain(`v_end      CONSTANT DATE := DATE '${M42D_LAUNCH_ENDS_ON}'`);
    // Ids deterministas: los 3 de precio salen de 'm42d_price_' || plan; los de la oferta, literales.
    expect(sql).toContain(`v_id := 'm42d_price_' || r."plan"::text;`);
    for (const p of M42D_PLANS) expect(M42D_PRICE_IDS[p]).toBe(`m42d_price_${p}`);
    for (const id of Object.values(M42D_OFFER_IDS)) expect(sql).toContain(`v_id    := '${id}';`);
    expect(M42D_CHANGE_IDS).toHaveLength(6);
    expect(m42dAuditKey("m42d_launch")).toBe("m42d:m42d_launch");
    expect(sql.match(/'m42d:' \|\| v_id/g)).toHaveLength(4);
    expect(sql).toContain(`v_note_price  CONSTANT TEXT := '${M42D_NOTE_PRICE}'`);
  });

  it("[GA-PRC-PRE3] solo datos, idempotente, locks oferta → planes, la etapa ÚLTIMA con los 3 precios, NULL explícitos y UTC explícito", () => {
    expect(raw).toMatch(/^(--[^\n]*\n)+BEGIN;\nSET LOCAL lock_timeout = '5s';\n/);
    expect(raw).toMatch(/\nCOMMIT;\n$/);
    expect(sql.match(/\bBEGIN;/g)).toHaveLength(1);
    // Sin DDL ni borrados: nada que `migrate diff` vea, nada que un trigger de solo inserción rechace.
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)\b|DELETE FROM|session_replication_role/i);
    // Locks: la fila 'default' de la oferta y después los planes, antes de la primera escritura (orden de `lockFor`).
    const lockOffer = sql.indexOf(`FROM "SaasOfferConfig" WHERE "id" = 'default' FOR UPDATE`);
    const lockPlans = sql.indexOf(`PERFORM 1 FROM "SaasPlanConfig" ORDER BY "plan" FOR UPDATE`);
    const firstWrite = sql.search(/INSERT INTO|UPDATE "/);
    expect(lockOffer).toBeGreaterThan(0);
    expect(lockPlans).toBeGreaterThan(lockOffer);
    expect(firstWrite).toBeGreaterThan(lockPlans);
    // Bloques en orden y cada uno con su condición (no pisa precio cargado, historial ni pendiente).
    const at = (s: string) => {
      const i = sql.indexOf(s);
      expect(i, s).toBeGreaterThan(0);
      return i;
    };
    const b1 = at(`WHERE c."priceCents" IS NULL\n       AND NOT EXISTS (SELECT 1 FROM "SaasPlanPriceChange" h WHERE h."plan" = c."plan")`);
    const b2 = at(`AND NOT EXISTS (SELECT 1 FROM "SaasOfferChange" WHERE "kind" = 'TRIAL_DAYS' AND "plan" = 'INDIVIDUAL')`);
    const b3 = at(`IF v_cfg."launchStartsOn" IS NULL AND v_cfg."launchEndsOn" IS NULL AND v_today <= v_end\n     AND NOT EXISTS (SELECT 1 FROM "SaasOfferChange" WHERE "kind" = 'LAUNCH_OFFER')`);
    const b4 = at(`IF NOT v_cfg."annualPublic"\n     AND NOT EXISTS (SELECT 1 FROM "SaasOfferChange" WHERE "kind" = 'ANNUAL_PUBLIC')`);
    expect([b1, b2, b3, b4]).toEqual([b1, b2, b3, b4].slice().sort((a, b) => a - b));
    expect(sql.slice(b4)).toMatch(/"priceCents" IS NOT NULL\) = 3 THEN/);
    expect(sql.lastIndexOf(`'ANNUAL_PUBLIC', NULL, NULL, NULL, true`)).toBeGreaterThan(sql.lastIndexOf("'LAUNCH_OFFER', NULL"));
    expect(sql.slice(sql.lastIndexOf("END IF;"))).not.toMatch(/INSERT|UPDATE/);
    // C-OFE2: cada INSERT del historial de la oferta nombra las 17 columnas (NULL explícito en las que no son de su tipo).
    const offerInserts = [...sql.matchAll(/INSERT INTO "SaasOfferChange"\s*\(([^)]*)\)/g)].map((m) => m[1].split(",").length);
    expect(offerInserts).toEqual([17, 17, 17]);
    // Rastro de Plataforma: 4 auditorías (1 en el loop de precios), acción y entidad de las actions, ON CONFLICT DO NOTHING.
    expect(sql.match(/INSERT INTO "PlatformAuditEvent"/g)).toHaveLength(4);
    expect(sql.match(/ON CONFLICT \("idempotencyKey"\) DO NOTHING;/g)).toHaveLength(4);
    expect(sql.match(/'platform\.billing\.plan_price', NULL, NULL, 'SaasPlanPriceChange'/g)).toHaveLength(1);
    expect(sql.match(/'platform\.offer\.change', NULL, NULL, 'SaasOfferChange'/g)).toHaveLength(3);
    expect(sql.match(/'source', 'M42d', 'platform', v_platform/g)).toHaveLength(4);
    // Fechas: el instante en UTC explícito y la medianoche AR con el offset fijo de `arMidnight` (−03:00); nada de
    // CURRENT_TIMESTAMP / localtimestamp (dependen del timezone de la sesión).
    expect(sql).toContain(`v_now      TIMESTAMP(3) := date_trunc('milliseconds', now() AT TIME ZONE 'UTC');`);
    expect(sql).toContain(`v_today    DATE         := ((now() AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date;`);
    expect(sql).toContain(`v_from     := v_today::timestamp + INTERVAL '3 hours';`);
    expect(sql).not.toMatch(/CURRENT_TIMESTAMP|CURRENT_DATE|localtimestamp/i);
    expect(sql.match(/now\(\)/g)).toHaveLength(2);
  });

  it("[GA-PRC-PRE4] con el 15 % de M41: 19.890 / 67.065 / 116.365 por mes y 238.680 / 804.780 / 1.396.380 por año", () => {
    expect(M41_SEED.annualDiscountPct).toBe(15);
    const pct = M41_SEED.annualDiscountPct;
    expect(M42D_PLANS.map((p) => annualMonthlyEquivalentCents(M42D_PRICES[p], pct))).toEqual([1989000, 6706500, 11636500]);
    expect(M42D_PLANS.map((p) => annualTotalCents(M42D_PRICES[p], pct))).toEqual([23868000, 80478000, 139638000]);
    // La vista previa de Plataforma (C-OFE10, misma aritmética que `/precios`) con la fila de Libre sin precio: la saltea.
    const rows = offerPreviewRows(
      [...M42D_PLANS.map((plan) => ({ plan, label: plan, priceCents: M42D_PRICES[plan] })), { plan: "LIBRE" as const, label: "Libre", priceCents: null }],
      pct
    );
    expect(rows.map((r) => [r.plan, r.monthlyEquivalentCents, r.annualTotalCents])).toEqual([
      ["INDIVIDUAL", 1989000, 23868000],
      ["CONSULTORIO", 6706500, 80478000],
      ["CLINICA", 11636500, 139638000],
    ]);
  });
});

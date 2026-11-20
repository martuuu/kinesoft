/**
 * [GA-SIT-G6] / [GA-SIT-G8] (+ W1..W3) Fronteras del escritor de otorgamientos del Sitio (diseño GA corrida 6 §4.9, §8
 * «W1b» de SIT-G; C-SIT10 enmendado; SIT-D §7.1-§7.2).
 *
 * Por qué: `TenantSiteGrant` es plata (el Sitio se vende a $ 149.000 o se bonifica con el anual). La base lo protege
 * con RLS de solo lectura para el consultorio y con CHECKs, pero el canal service los saltea: lo que queda es que un
 * SOLO módulo escriba la tabla (C-SIT10) y que la entrada de Plataforma sea el espejo estricto de los CHECK de M42.
 *   - [GA-SIT-G6] nadie fuera de `lib/site-grants-internal.ts` crea, actualiza ni borra filas de `TenantSiteGrant`
 *     (ni por Prisma ni por SQL crudo). El escaneo se prueba primero con fuentes sintéticas (anti verde falso).
 *   - [GA-SIT-G8] compra con monto negativo, o monto en una cortesía o bonificación → rechazado; la compra no vence.
 *   - [GA-SIT-W1] el «hasta» de Plataforma es un día AR inclusivo: `endsAt` = 00:00 AR del día siguiente (exclusivo,
 *     como lo lee `lib/site-tier.ts`), sin depender del TZ del host.
 *   - [GA-SIT-W2] revocar pide motivo de 3 a 500 (CHECK `TenantSiteGrant_revoked_check`).
 *   - [GA-SIT-W3] `lib/platform-site-grants.ts` es `"use server"`, exporta solo funciones async y cada una pasa por
 *     `requirePlatformAdmin` (lo cubre también `platform-admin-guard`; acá se fija la clave de plata).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { endsOnToEndsAt, parseGrantSite, parseSiteGrantEnd, parseSiteGrantRevoke } from "@/lib/platform-site-grants-schemas";
import { lastDayOfGrant } from "@/lib/platform-site-grants-schemas";

const ROOT = process.cwd();
const T = "tenant_x";

describe("[GA-SIT-G8] otorgar: espejo de los CHECK de M42", () => {
  it("compra: monto en texto con parseARS, > 0; negativo, cero, vacío o con fecha de fin → rechazado", () => {
    const ok = parseGrantSite({ tenantId: T, source: "PURCHASE", amount: "149.000", note: "  Transferencia 12/12  " });
    expect(ok.ok && ok.data).toEqual({ tenantId: T, source: "PURCHASE", endsOn: null, amountCents: 14_900_000, note: "Transferencia 12/12" });
    for (const amount of ["-100", "-149.000", "0", "", "abc", undefined]) {
      expect(parseGrantSite({ tenantId: T, source: "PURCHASE", amount }).ok, String(amount)).toBe(false);
    }
    expect(parseGrantSite({ tenantId: T, source: "PURCHASE", amount: "149.000", endsOn: "2027-06-30" }).ok).toBe(false);
  });

  it("cortesía y bonificación: sin monto; con fecha de fin opcional y real", () => {
    expect(parseGrantSite({ tenantId: T, source: "PLATFORM" }).ok).toBe(true);
    expect(parseGrantSite({ tenantId: T, source: "ANNUAL_BONUS", endsOn: "" }).ok).toBe(true);
    const c = parseGrantSite({ tenantId: T, source: "PLATFORM", endsOn: "2027-06-30" });
    expect(c.ok && c.data).toEqual({ tenantId: T, source: "PLATFORM", endsOn: "2027-06-30", amountCents: null, note: null });
    expect(parseGrantSite({ tenantId: T, source: "PLATFORM", amount: "149.000" }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: T, source: "ANNUAL_BONUS", amount: "1" }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: T, source: "PLATFORM", endsOn: "2027-02-30" }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: T, source: "PLATFORM", endsOn: "30/6/2027" }).ok).toBe(false);
  });

  it("LEGACY (solo el backfill), origen desconocido, campo de más o nota de más de 500 → rechazado", () => {
    expect(parseGrantSite({ tenantId: T, source: "LEGACY" }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: T, source: "GRATIS" }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: T, source: "PLATFORM", template: "PRECISA" }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: T, source: "PLATFORM", note: "x".repeat(501) }).ok).toBe(false);
    expect(parseGrantSite({ tenantId: "", source: "PLATFORM" }).ok).toBe(false);
  });
});

describe("[GA-SIT-W1] el «hasta» es un día AR inclusivo", () => {
  it("endsOn → 00:00 AR del día siguiente (03:00 UTC), y vuelve al mismo día", () => {
    const e = endsOnToEndsAt("2026-12-31");
    expect(e.toISOString()).toBe("2027-01-01T03:00:00.000Z");
    expect(lastDayOfGrant(e)).toBe("2026-12-31");
  });

  it("poner o quitar la fecha: endsOn null = quitarla; CAS obligatorio", () => {
    const base = { tenantId: T, grantId: "g1", expectedUpdatedAt: "2026-11-20T12:00:00.000Z" };
    expect(parseSiteGrantEnd({ ...base, endsOn: null }).ok).toBe(true);
    expect(parseSiteGrantEnd({ ...base, endsOn: "2027-01-31" }).ok).toBe(true);
    expect(parseSiteGrantEnd({ tenantId: T, grantId: "g1", endsOn: null }).ok).toBe(false);
    expect(parseSiteGrantEnd({ ...base, endsOn: "2027-13-01" }).ok).toBe(false);
  });
});

describe("[GA-SIT-W2] revocar pide motivo de 3 a 500", () => {
  const base = { tenantId: T, grantId: "g1", expectedUpdatedAt: "2026-11-20T12:00:00.000Z" };
  it("corto, largo o vacío → rechazado; se recorta", () => {
    expect(parseSiteGrantRevoke({ ...base, reason: "  no  " }).ok).toBe(false);
    expect(parseSiteGrantRevoke({ ...base, reason: "x".repeat(501) }).ok).toBe(false);
    const ok = parseSiteGrantRevoke({ ...base, reason: "  Reintegro de la compra  " });
    expect(ok.ok && ok.data.reason).toBe("Reintegro de la compra");
  });
});

// ─── [GA-SIT-G6] escritor único ──────────────────────────────────────────────────────────────────────────────────────

const WRITER = "lib/site-grants-internal.ts";
const SCAN_DIRS = ["lib", "app", "components", "scripts", "hooks"];
const PRISMA_WRITE = /\btenantSiteGrant\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;
const SQL_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(\s+TABLE)?)\s+"TenantSiteGrant"/i;

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const writes = (src: string) => {
  const s = stripComments(src);
  return PRISMA_WRITE.test(s) || SQL_WRITE.test(s);
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

describe("[GA-SIT-G6] nadie fuera del escritor toca tenantSiteGrant", () => {
  it("analizador: detecta Prisma y SQL crudo, ignora lecturas y comentarios", () => {
    expect(writes("await tx.tenantSiteGrant.create({ data })")).toBe(true);
    expect(writes("db.tenantSiteGrant\n  .updateMany({ where })")).toBe(true);
    expect(writes('tx.$executeRaw`UPDATE "TenantSiteGrant" SET "endsAt" = NULL`')).toBe(true);
    expect(writes('sql`INSERT INTO "TenantSiteGrant" ("id") VALUES (1)`')).toBe(true);
    expect(writes('sql`DELETE FROM "TenantSiteGrant"`')).toBe(true);
    expect(writes("tx.tenantSiteGrant.findMany({ where })")).toBe(false);
    expect(writes('sql`SELECT 1 FROM "TenantSiteGrant"`')).toBe(false);
    expect(writes("// tx.tenantSiteGrant.create(...)")).toBe(false);
    expect(writes("/* UPDATE \"TenantSiteGrant\" */")).toBe(false);
  });

  it("solo lib/site-grants-internal.ts escribe la tabla", () => {
    const offenders = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d)))
      .map((p) => relative(ROOT, p))
      .filter((rel) => rel !== WRITER && writes(readFileSync(join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
    expect(writes(readFileSync(join(ROOT, WRITER), "utf8"))).toBe(true);
  });
});

describe("[GA-SIT-W3] lib/platform-site-grants.ts: \"use server\", solo async y requirePlatformAdmin en cada export", () => {
  it("cada export pasa por la barrera; las escrituras con la clave de plata (billing.write)", () => {
    const src = readFileSync(join(ROOT, "lib/platform-site-grants.ts"), "utf8");
    expect(src.trimStart().startsWith('"use server"')).toBe(true);
    expect(src).not.toMatch(/^export\s+(const|let|class|type|interface|enum|function\s)/m);
    const bodies = src.split(/^export async function /m).slice(1);
    expect(bodies.length).toBeGreaterThanOrEqual(5);
    for (const b of bodies) expect(b, b.slice(0, 40)).toMatch(/requirePlatformAdmin\("billing\.(read|write)"\)/);
    for (const name of ["grantTenantSite", "setTenantSiteGrantEnd", "revokeTenantSiteGrant"]) {
      const body = bodies.find((b) => b.startsWith(name))!;
      expect(body, name).toMatch(/requirePlatformAdmin\("billing\.write"\)/);
    }
  });
});

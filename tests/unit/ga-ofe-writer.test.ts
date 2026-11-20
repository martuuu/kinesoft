/**
 * [GA-OFE-W1..W4, GA-OFE-S10] Entrada y fronteras del escritor de la oferta (plan «GA» §5.9, diseño §3.3-§3.4, C-OFE2,
 * C-OFE7, C-OFE8).
 *
 * Por qué: la oferta es plata publicada. Un «100» de más publica el año a $ 0 (R-2) y una fecha mal leída corre la
 * oferta un día. Se fija:
 *   - el schema de `updateOffer` es el espejo de los CHECK de M41 (y un poco más estricto: Sitio > 0, Libre nunca);
 *   - el precio del Sitio entra con `parseARS` (texto) o en centavos enteros, nunca por coma flotante;
 *   - C-OFE2: nadie fuera de `lib/saas-offer-internal.ts` escribe `SaasOfferConfig`, `SaasOfferChange` ni
 *     `SaasPlanConfig.trialDays`;
 *   - `lib/platform-offer.ts` es `"use server"` con solo funciones async y `requirePlatformAdmin` en cada una (C-OFE7).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseOfferUpdate } from "@/lib/platform-offer-schemas";

const base = { effectiveFrom: "2026-12-01" };

describe("[GA-OFE-W1] schema de updateOffer: espejo de los CHECK de M41", () => {
  it("descuento entero de 0 a 50", () => {
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_DISCOUNT", annualDiscountPct: 15 }).ok).toBe(true);
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_DISCOUNT", annualDiscountPct: 0 }).ok).toBe(true);
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_DISCOUNT", annualDiscountPct: 51 }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_DISCOUNT", annualDiscountPct: 100 }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_DISCOUNT", annualDiscountPct: 12.5 }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_DISCOUNT", annualDiscountPct: -1 }).ok).toBe(false);
  });

  it("días de prueba 0..90 y nunca Libre", () => {
    expect(parseOfferUpdate({ ...base, kind: "TRIAL_DAYS", plan: "CONSULTORIO", trialDays: 30 }).ok).toBe(true);
    expect(parseOfferUpdate({ ...base, kind: "TRIAL_DAYS", plan: "LIBRE", trialDays: 30 }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "TRIAL_DAYS", plan: "INDIVIDUAL", trialDays: 91 }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "TRIAL_DAYS", plan: "INDIVIDUAL", trialDays: 1.5 }).ok).toBe(false);
  });

  it("oferta lanzamiento: planes sin repetir y sin Libre, prendida ⇒ al menos uno, fin ≥ inicio, fechas reales", () => {
    const launch = { ...base, kind: "LAUNCH_OFFER", launchEnabled: true, launchStartsOn: null, launchEndsOn: null };
    expect(parseOfferUpdate({ ...launch, launchPlans: ["CONSULTORIO", "CLINICA"] }).ok).toBe(true);
    expect(parseOfferUpdate({ ...launch, launchEnabled: false, launchPlans: [] }).ok).toBe(true);
    expect(parseOfferUpdate({ ...launch, launchPlans: [] }).ok).toBe(false);
    expect(parseOfferUpdate({ ...launch, launchPlans: ["CLINICA", "CLINICA"] }).ok).toBe(false);
    expect(parseOfferUpdate({ ...launch, launchPlans: ["LIBRE"] }).ok).toBe(false);
    expect(parseOfferUpdate({ ...launch, launchPlans: ["CLINICA"], launchStartsOn: "2026-12-31", launchEndsOn: "2026-12-01" }).ok).toBe(false);
    expect(parseOfferUpdate({ ...launch, launchPlans: ["CLINICA"], launchStartsOn: "2026-02-31" }).ok).toBe(false);
    const ok = parseOfferUpdate({ ...launch, launchPlans: ["CLINICA"], launchStartsOn: "", launchEndsOn: "2026-12-31" });
    expect(ok.ok && ok.data.input).toEqual({
      kind: "LAUNCH_OFFER",
      launchEnabled: true,
      launchStartsOn: null,
      launchEndsOn: "2026-12-31",
      launchPlans: ["CLINICA"],
    });
  });

  it("campos de más, tipo desconocido, fecha de vigencia inválida o nota de más de 500 → rechazado", () => {
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_PUBLIC", annualPublic: true, annualDiscountPct: 10 }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "OTRO", annualPublic: true }).ok).toBe(false);
    expect(parseOfferUpdate({ kind: "ANNUAL_PUBLIC", annualPublic: true, effectiveFrom: "1/12/2026" }).ok).toBe(false);
    expect(parseOfferUpdate({ ...base, kind: "ANNUAL_PUBLIC", annualPublic: true, note: "x".repeat(501) }).ok).toBe(false);
    const ok = parseOfferUpdate({ ...base, kind: "ANNUAL_PUBLIC", annualPublic: true, note: "  Lanzamiento  " });
    expect(ok.ok && ok.data).toEqual({ input: { kind: "ANNUAL_PUBLIC", annualPublic: true }, effectiveFrom: "2026-12-01", note: "Lanzamiento" });
  });
});

describe("[GA-OFE-W2] precio del Sitio: centavos enteros o texto con parseARS; > 0 y ≤ $ 20.000.000", () => {
  it("texto en pesos → centavos; número = centavos", () => {
    const t = parseOfferUpdate({ ...base, kind: "SITE_PRICE", sitePriceCents: "149.000" });
    expect(t.ok && t.data.input).toEqual({ kind: "SITE_PRICE", sitePriceCents: 14_900_000 });
    const n = parseOfferUpdate({ ...base, kind: "SITE_PRICE", sitePriceCents: 14_900_000 });
    expect(n.ok && n.data.input).toEqual({ kind: "SITE_PRICE", sitePriceCents: 14_900_000 });
  });

  it("0, negativo, con fracción de centavo o más de $ 20.000.000 → rechazado", () => {
    for (const v of [0, -100, 1490.5, 2_000_000_001, "0", "abc", ""]) {
      expect(parseOfferUpdate({ ...base, kind: "SITE_PRICE", sitePriceCents: v }).ok, String(v)).toBe(false);
    }
    expect(parseOfferUpdate({ ...base, kind: "SITE_PRICE", sitePriceCents: 2_000_000_000 }).ok).toBe(true);
  });
});

// ── Fronteras de código ───────────────────────────────────────────────────────────────────────────────────────────

const ROOT = process.cwd();
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("[GA-OFE-S10] escritor único (C-OFE2)", () => {
  it("nadie fuera de lib/saas-offer-internal.ts escribe la oferta ni los días de prueba del plan", () => {
    const WRITER = "lib/saas-offer-internal.ts";
    const offenders: string[] = [];
    for (const dir of ["lib", "app", "components", "hooks"]) {
      for (const f of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, f);
        if (rel === WRITER) continue;
        const code = strip(readFileSync(f, "utf8"));
        if (/saasOfferConfig\.(create|update|upsert|delete)|saasOfferChange\.(create|update|upsert|delete)/.test(code)) offenders.push(`${rel}: prisma`);
        if (/(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"SaasOffer(Config|Change)"/i.test(code)) offenders.push(`${rel}: SQL`);
        if (/UPDATE\s+"SaasPlanConfig"[\s\S]{0,200}"trialDays"/i.test(code)) offenders.push(`${rel}: SQL trialDays`);
        // Prisma: un update de SaasPlanConfig que nombre trialDays en su `data`.
        for (const m of code.matchAll(/saasPlanConfig\.(update|updateMany|upsert|create|createMany)\s*\(([\s\S]{0,400}?)\)\s*;/g)) {
          if (/trialDays/.test(m[2])) offenders.push(`${rel}: prisma trialDays`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("[GA-OFE-W3] lib/platform-offer.ts: «use server», solo async y requirePlatformAdmin en cada export (C-OFE7)", () => {
  const src = readFileSync(join(ROOT, "lib/platform-offer.ts"), "utf8");
  const code = strip(src);

  it("arranca con «use server» y exporta solo funciones async", () => {
    expect(src.trimStart().startsWith('"use server"')).toBe(true);
    const exports = [...code.matchAll(/^export\s+(async\s+function|function|const|let|type|interface|class|\{)/gm)].map((m) => m[1]);
    expect(exports.length).toBeGreaterThan(0);
    expect(exports.every((e) => e.startsWith("async function"))).toBe(true);
  });

  it("lecturas con billing.read y la escritura con billing.price", () => {
    const bodies = code.split(/^export async function /m).slice(1);
    const byName = new Map(bodies.map((b) => [b.slice(0, b.indexOf("(")), b]));
    expect([...byName.keys()].sort()).toEqual(["getOfferSettings", "listOfferHistory", "updateOffer"]);
    expect(byName.get("getOfferSettings")).toMatch(/requirePlatformAdmin\("billing\.read"\)/);
    expect(byName.get("listOfferHistory")).toMatch(/requirePlatformAdmin\("billing\.read"\)/);
    expect(byName.get("updateOffer")).toMatch(/requirePlatformAdmin\("billing\.price"\)/);
  });

  it("[GA-OFE-S9] updateOffer revalida DESPUÉS de la transacción, nunca adentro (C-OFE6)", () => {
    const body = code.split(/^export async function updateOffer/m)[1].split(/^export async function /m)[0];
    const txStart = body.indexOf("$transaction(");
    const txEnd = body.indexOf("\n  });", txStart);
    expect(txStart).toBeGreaterThan(-1);
    const inside = body.slice(txStart, txEnd);
    expect(inside).not.toMatch(/revalidate(Tag|Path)\(/);
    expect(body.indexOf("revalidateTag(SAAS_PLANS_TAG)")).toBeGreaterThan(txEnd);
  });
});

describe("[GA-OFE-W4] lector y escritor del lado del servidor", () => {
  it("saas-offer-internal y saas-offer-public importan server-only; la lógica y los tipos no", () => {
    for (const f of ["lib/saas-offer-internal.ts", "lib/saas-offer-public.ts"]) {
      expect(readFileSync(join(ROOT, f), "utf8")).toMatch(/^import "server-only";/m);
    }
    for (const f of ["lib/saas-offer-logic.ts", "lib/saas-offer-types.ts", "lib/platform-offer-schemas.ts"]) {
      const code = strip(readFileSync(join(ROOT, f), "utf8"));
      expect(code, f).not.toMatch(/server-only|@\/lib\/db|next\/|process\.env/);
    }
  });
});

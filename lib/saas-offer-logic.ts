/**
 * [GA OFE · plan «GA» §5.9, diseño `wip-20/ga-c6-design.md` §3.1-§3.2] Lógica pura de la oferta editable: de la fila de
 * `SaasOfferConfig` a lo que publica la cara pública, la comparación «sin cambios», la vista previa de Plataforma y los
 * bordes de la oferta lanzamiento para el cron.
 *
 * Puro y client-safe: lo importan el lector cacheado, el escritor, el editor de Plataforma y los tests. Sin `next/*`,
 * sin Prisma en runtime, sin env.
 *
 * Fechas (C-OFE9): las de la oferta son días de Argentina `YYYY-MM-DD`, inclusive. En la base son columnas `DATE`, que
 * Prisma devuelve como medianoche UTC: se leen con los getters UTC (`dbDateKey`) y se escriben con `Date.UTC`
 * (`dateFromKey`). Es la excepción documentada de AGENTS §4 para fechas sin hora (como `dateOfBirth`): `toARDateKey`
 * sobre esa medianoche da el día ANTERIOR (lo fija `[GA-OFE-K4]`).
 */
import type { SaasPlan } from "@prisma/client";
import {
  annualMonthlyEquivalentCents,
  annualSavingsCents,
  annualTotalCents,
  type MarketingOffer,
} from "@/lib/marketing/offer";
import type {
  OfferChangeInput,
  OfferChangeKind,
  OfferConfigRow,
  OfferPlan,
  OfferPreviewRow,
  PublicOffer,
} from "@/lib/saas-offer-types";

export const OFFER_CHANGE_KINDS: readonly OfferChangeKind[] = Object.freeze([
  "ANNUAL_PUBLIC",
  "ANNUAL_DISCOUNT",
  "LAUNCH_OFFER",
  "SITE_PRICE",
  "TRIAL_DAYS",
]);

/** Planes de la oferta y de los días de prueba, en el orden de la página (Libre nunca: D-OFE-4). */
export const OFFER_PLANS: readonly OfferPlan[] = Object.freeze(["INDIVIDUAL", "CONSULTORIO", "CLINICA"]);

/** Espejo de los CHECK de M41 (D-OFE-3: tope 50 %; Sitio ≤ $ 20.000.000; días 0..90 como M8). */
export const OFFER_LIMITS = Object.freeze({
  maxDiscountPct: 50,
  maxSitePriceCents: 2_000_000_000,
  maxTrialDays: 90,
  maxNote: 500,
});

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

/** Día `YYYY-MM-DD` de una columna `DATE` (medianoche UTC). Mismo resultado con cualquier TZ del host. */
export function dbDateKey(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Al revés de `dbDateKey`: el `Date` que Prisma guarda en una columna `DATE` para ese día. */
export function dateFromKey(key: string): Date {
  const m = YMD.exec(key);
  if (!m) throw new RangeError(`[saas-offer] fecha inválida: ${key}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** ¿Es un día real `YYYY-MM-DD`? (31/02 no). */
export function isOfferDateKey(v: unknown): v is string {
  if (typeof v !== "string" || !YMD.test(v)) return false;
  return dbDateKey(dateFromKey(v)) === v;
}

function addDaysKey(key: string, days: number): string {
  const d = dateFromKey(key);
  d.setUTCDate(d.getUTCDate() + days);
  return dbDateKey(d);
}

function isOfferPlan(p: unknown): p is OfferPlan {
  return typeof p === "string" && (OFFER_PLANS as readonly string[]).includes(p);
}

/** Planes válidos, sin repetir, en el orden en que vinieron. Un texto que no es un plan de la oferta se descarta. */
export function cleanLaunchPlans(plans: readonly string[]): OfferPlan[] {
  const out: OfferPlan[] = [];
  for (const p of plans) if (isOfferPlan(p) && !out.includes(p)) out.push(p);
  return out;
}

/**
 * La fila vigente → lo que publica la cara pública. `null` si la fila no valida (porcentaje fuera de 0..50 o no entero,
 * precio negativo o no entero): el lector cae al respaldo «lista» (C-OFE5). La base ya lo impide por CHECK; esto cubre
 * una fila editada a mano con el CHECK desactivado o un cambio de tipos futuro.
 */
export function publicOfferOf(row: OfferConfigRow): PublicOffer | null {
  const pct = row.annualDiscountPct;
  const site = row.sitePriceCents;
  if (!Number.isInteger(pct) || pct < 0 || pct > OFFER_LIMITS.maxDiscountPct) return null;
  if (!Number.isSafeInteger(site) || site < 0) return null;
  const offer: MarketingOffer = {
    annualDiscountPct: pct,
    sitePriceCents: site,
    launch: {
      enabled: row.launchEnabled,
      startsOn: row.launchStartsOn ? dbDateKey(row.launchStartsOn) : null,
      endsOn: row.launchEndsOn ? dbDateKey(row.launchEndsOn) : null,
      plans: cleanLaunchPlans(row.launchPlans),
    },
  };
  return { offer, stage: row.annualPublic ? "anual" : "lista" };
}

/** Lo vigente de un tipo, con la misma forma que un cambio (para «sin cambios» y para `previous`). */
export function currentOfferValue(
  row: OfferConfigRow,
  kind: Exclude<OfferChangeKind, "TRIAL_DAYS">
): OfferChangeInput {
  switch (kind) {
    case "ANNUAL_DISCOUNT":
      return { kind, annualDiscountPct: row.annualDiscountPct };
    case "SITE_PRICE":
      return { kind, sitePriceCents: row.sitePriceCents };
    case "ANNUAL_PUBLIC":
      return { kind, annualPublic: row.annualPublic };
    case "LAUNCH_OFFER":
      return {
        kind,
        launchEnabled: row.launchEnabled,
        launchStartsOn: row.launchStartsOn ? dbDateKey(row.launchStartsOn) : null,
        launchEndsOn: row.launchEndsOn ? dbDateKey(row.launchEndsOn) : null,
        launchPlans: cleanLaunchPlans(row.launchPlans),
      };
  }
}

/** El valor de un cambio sin `kind` (las mismas claves que las columnas de su tipo): es el JSON de `previous`. */
export function offerValueJson(v: OfferChangeInput): Record<string, unknown> {
  const { kind: _kind, ...rest } = v;
  return { ...rest, ...("launchPlans" in rest ? { launchPlans: [...rest.launchPlans] } : {}) };
}

/** ¿Mismo tipo (y plan) y mismo valor? Los planes de la oferta se comparan como conjunto (el orden no es un cambio). */
export function sameOfferValue(a: OfferChangeInput, b: OfferChangeInput): boolean {
  switch (a.kind) {
    case "ANNUAL_DISCOUNT":
      return b.kind === a.kind && b.annualDiscountPct === a.annualDiscountPct;
    case "SITE_PRICE":
      return b.kind === a.kind && b.sitePriceCents === a.sitePriceCents;
    case "ANNUAL_PUBLIC":
      return b.kind === a.kind && b.annualPublic === a.annualPublic;
    case "TRIAL_DAYS":
      return b.kind === a.kind && b.plan === a.plan && b.trialDays === a.trialDays;
    case "LAUNCH_OFFER": {
      if (b.kind !== a.kind) return false;
      const pa = [...new Set(a.launchPlans)].sort();
      const pb = [...new Set(b.launchPlans)].sort();
      return (
        a.launchEnabled === b.launchEnabled &&
        a.launchStartsOn === b.launchStartsOn &&
        a.launchEndsOn === b.launchEndsOn &&
        pa.length === pb.length &&
        pa.every((p, i) => p === pb[i])
      );
    }
  }
}

/**
 * Una fila del historial → el cambio, leído por `kind` (C-OFE2: Prisma lee el `launchPlans` NULL de las filas que no son
 * LAUNCH_OFFER como `[]`; por eso nunca se mira una columna que no es del tipo). `null` si la fila no cierra.
 */
export function offerChangeOfRow(r: {
  kind: string;
  plan: SaasPlan | null;
  annualDiscountPct: number | null;
  sitePriceCents: number | null;
  annualPublic: boolean | null;
  launchEnabled: boolean | null;
  launchStartsOn: Date | null;
  launchEndsOn: Date | null;
  launchPlans: readonly string[];
  trialDays: number | null;
}): OfferChangeInput | null {
  switch (r.kind) {
    case "ANNUAL_DISCOUNT":
      return r.annualDiscountPct === null ? null : { kind: r.kind, annualDiscountPct: r.annualDiscountPct };
    case "SITE_PRICE":
      return r.sitePriceCents === null ? null : { kind: r.kind, sitePriceCents: r.sitePriceCents };
    case "ANNUAL_PUBLIC":
      return r.annualPublic === null ? null : { kind: r.kind, annualPublic: r.annualPublic };
    case "LAUNCH_OFFER":
      return r.launchEnabled === null
        ? null
        : {
            kind: r.kind,
            launchEnabled: r.launchEnabled,
            launchStartsOn: r.launchStartsOn ? dbDateKey(r.launchStartsOn) : null,
            launchEndsOn: r.launchEndsOn ? dbDateKey(r.launchEndsOn) : null,
            launchPlans: cleanLaunchPlans(r.launchPlans),
          };
    case "TRIAL_DAYS":
      return r.trialDays === null || !isOfferPlan(r.plan) ? null : { kind: r.kind, plan: r.plan, trialDays: r.trialDays };
    default:
      return null;
  }
}

/**
 * Vista previa del descuento en Plataforma (C-OFE10: misma aritmética que `/precios`). Solo los planes que se contratan
 * desde el alta y con precio de lista cargado (Libre es a medida; sin precio no hay nada que mostrar).
 */
export function offerPreviewRows(
  plans: ReadonlyArray<{ plan: SaasPlan; label: string; priceCents: number | null }>,
  discountPct: number
): OfferPreviewRow[] {
  const out: OfferPreviewRow[] = [];
  for (const p of plans) {
    if (!isOfferPlan(p.plan) || p.priceCents === null) continue;
    out.push({
      plan: p.plan,
      label: p.label,
      monthlyCents: p.priceCents,
      annualTotalCents: annualTotalCents(p.priceCents, discountPct),
      monthlyEquivalentCents: annualMonthlyEquivalentCents(p.priceCents, discountPct),
      savingsCents: annualSavingsCents(p.priceCents, discountPct),
    });
  }
  return out;
}

/**
 * D-OFE-10: los días de prueba se nombran en el copy público solo si son iguales y mayores que 0 en Individual,
 * Consultorio y Clínica (Libre no cuenta). Si falta alguno de los tres o difieren, `null` y la página no los nombra.
 */
export function uniformTrialDays(plans: ReadonlyArray<{ plan: SaasPlan; trialDays: number }>): number | null {
  let days: number | null = null;
  for (const want of OFFER_PLANS) {
    const row = plans.find((p) => p.plan === want);
    if (!row || !Number.isInteger(row.trialDays) || row.trialDays <= 0) return null;
    if (days === null) days = row.trialDays;
    else if (days !== row.trialDays) return null;
  }
  return days;
}

/**
 * ¿Hoy (día AR) es un borde de la oferta lanzamiento? El día que empieza o el día siguiente al que termina. El cron
 * revalida la cara pública esos días para que el borde no espere a la hora del ISR (§3.3, R-8). Apagada: nunca.
 */
export function launchBoundaryToday(offer: MarketingOffer, today: string): boolean {
  const { enabled, startsOn, endsOn } = offer.launch;
  if (!enabled) return false;
  if (startsOn !== null && today === startsOn) return true;
  if (endsOn !== null && today === addDaysKey(endsOn, 1)) return true;
  return false;
}

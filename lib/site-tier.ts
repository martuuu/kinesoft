/**
 * GA · SIT-K (corrida 6, W1a; C-SIT1 enmendado por §2c, D-SIT-14/15/22/28): NIVEL EFECTIVO del sitio del consultorio.
 *
 * El nivel NO se guarda en ninguna columna (C-SIT1): se calcula de los otorgamientos (`TenantSiteGrant`, M42) y de dos
 * datos que ya existen (plan SaaS y acceso). Por qué calculado y no escrito: la bonificación por pago anual tiene que
 * caer el mismo día que el acceso (baja, falta de pago, bajar a Individual) y volver sola «tal como estaba» al pagar
 * o volver de plan (§2c). Con una fecha escrita, eso dependía de un cron o de que alguien la pusiera a tiempo (C6-H5);
 * acá no hay escritura que pueda fallar ni cron que pueda no correr. El contenido (`TenantSite`, fotos) nunca se toca
 * al cambiar de nivel (C-SIT2).
 *
 * PURO: sin Prisma (solo tipos), sin `next/*`, sin `process.env`, sin reloj propio (`now` entra siempre). Lo usan el
 * builder del snapshot (W1b, SIT-SNAP), la ruta de fotos (SIT-IMG), el editor (SIT-S / W2) y Plataforma (SIT-G).
 */
import type { SaasPlan } from "@prisma/client";
import { toARDateKey } from "@/lib/datetime-ar";
import type { AccessEnforcement, TenantAccess } from "@/lib/tenant-access";

/** Dominio del CHECK `TenantSiteGrant_source_check` (M42). */
export const SITE_GRANT_SOURCES = ["LEGACY", "PLATFORM", "PURCHASE", "ANNUAL_BONUS"] as const;
export type SiteGrantSource = (typeof SITE_GRANT_SOURCES)[number];

/** Dominio del CHECK `TenantSiteGrant_ends_check` (motivo del fin explícito de una cortesía o de una bonificación). */
export const SITE_GRANT_END_REASONS = ["SUBSCRIPTION_CANCELLED", "SUBSCRIPTION_UNPAID", "PLAN_NOT_ELIGIBLE", "MANUAL"] as const;
export type SiteGrantEndReason = (typeof SITE_GRANT_END_REASONS)[number];

export type SiteTier = "BASE" | "SITIO";

/**
 * Qué origen manda cuando hay varios vivos (el que la UI nombra: «Comprado», «Lo tenías de antes», «Cortesía»,
 * «Bonificado»). Lo comprado primero: es el único que no depende de nadie.
 */
export const SITE_GRANT_PRIORITY: readonly SiteGrantSource[] = ["PURCHASE", "LEGACY", "PLATFORM", "ANNUAL_BONUS"];

/** Lo mínimo de una fila de `TenantSiteGrant` para el cálculo (un `select` de Prisma calza directo). */
export type SiteGrantRow = {
  source: SiteGrantSource | string;
  startsAt: Date;
  endsAt: Date | null;
  revokedAt: Date | null;
};

/**
 * `subscriptionCurrent` = `publicSurfacesOpenFor(tenant, now)` (modo EFECTIVO: mientras `TENANT_ACCESS_ENFORCEMENT`
 * no corte el acceso, tampoco corta la bonificación: «se cae el mismo día que el acceso»).
 */
export type SiteTierCtx = { saasPlan: SaasPlan; subscriptionCurrent: boolean };

/** Vivo: sin revocar, ya empezó y (sin fin o todavía antes del fin; `endsAt` es exclusivo). */
export function grantLive(g: SiteGrantRow, now: Date): boolean {
  return g.revokedAt === null && g.startsAt.getTime() <= now.getTime() && (g.endsAt === null || now.getTime() < g.endsAt.getTime());
}

/**
 * C-SIT1 (enm.): LEGACY, PURCHASE y PLATFORM cuentan siempre que estén vivos; ANNUAL_BONUS solo con la suscripción al
 * día y fuera de Individual. Un origen fuera del catálogo (código más nuevo que este bundle) NO cuenta: ante la duda,
 * no se publica contenido de un nivel que no sabemos si corresponde.
 */
export function grantCounts(g: SiteGrantRow, now: Date, ctx: SiteTierCtx): boolean {
  if (!(SITE_GRANT_SOURCES as readonly string[]).includes(g.source)) return false;
  if (!grantLive(g, now)) return false;
  if (g.source !== "ANNUAL_BONUS") return true;
  return ctx.subscriptionCurrent && ctx.saasPlan !== "INDIVIDUAL";
}

export function siteTierFor(grants: ReadonlyArray<SiteGrantRow>, now: Date, ctx: SiteTierCtx): SiteTier {
  return grants.some((g) => grantCounts(g, now, ctx)) ? "SITIO" : "BASE";
}

// ──────────────────────────────────────────────────────────────────────
// Estado para la UI (editor, Plataforma)
// ──────────────────────────────────────────────────────────────────────

/** Por qué una bonificación viva hoy no cuenta: falta de pago (o prueba vencida), baja, o plan Individual. */
/**
 * Por qué una bonificación viva hoy no cuenta. «account» (C6-ZA-10, `[GA-C6-ZF-10]`): Plataforma suspendió o dio de
 * baja el consultorio. Antes caía en «unpaid» («pago pendiente») y aparecía en «Para revisar» como si debiera plata.
 */
export type SitePausedReason = "unpaid" | "cancelled" | "plan" | "account";

/**
 * Datos de la suscripción que necesita el «hasta cuándo sigue». Todas las fechas son días AR `YYYY-MM-DD`. Se arman
 * con `siteSubscriptionFacts` (de `tenantAccessFor` con el modo REAL y de `SaasSubscription`).
 */
export type SiteSubscriptionFacts = {
  /** `tenantAccessFor(t, now).reason` (modo real): «cancelled» distingue la baja de la falta de pago. */
  accessReason: string;
  /** Último día AR de la gracia en curso (prueba vencida o cobro vencido). null = no está en gracia. */
  graceEndsOn: string | null;
  /** Día en que rige una baja pedida (`cancelAtPeriodEnd`): ese día el cron pone CANCELLED. null = no hay baja. */
  cancelEffectiveOn: string | null;
  pendingPlan: SaasPlan | null;
  /** Día en que rige la bajada de plan programada. */
  pendingPlanEffectiveOn: string | null;
};

export type SiteTierStatus = {
  tier: SiteTier;
  /** Origen que hoy da el Sitio (por `SITE_GRANT_PRIORITY`). null en Base. */
  source: SiteGrantSource | null;
  /**
   * Hay bonificación viva que hoy no cuenta Y el consultorio quedó en Base por eso (lo que pinta la banda «Caído»).
   * null si tiene el Sitio por otro origen o no hay bonificación.
   */
  paused: SitePausedReason | null;
  /** Igual que `paused` pero sin mirar los otros orígenes: la lista «para revisar» de Plataforma. */
  bonusPaused: SitePausedReason | null;
  /** Último día AR en que sigue el Sitio con el origen vigente. null = sin fin conocido (comprado, de antes). */
  keepsUntil: string | null;
  /** Hubo algún otorgamiento (vivo, vencido o revocado): separa «Base de siempre» de «volvió al Base». */
  hadSite: boolean;
};

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` + n días, sobre la clave (no depende del TZ del host). */
export function addDaysKey(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** Columna `@db.Date` → clave: Prisma la trae como medianoche UTC, así que se lee con los getters UTC (C-OFE9). */
export function dbDateToKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Último día AR de un otorgamiento con fin (el fin es exclusivo: el día del último milisegundo vivo). */
function lastDayOf(endsAt: Date): string {
  return toARDateKey(new Date(endsAt.getTime() - 1));
}

const minKey = (keys: ReadonlyArray<string | null>): string | null =>
  keys.filter((k): k is string => k !== null).reduce<string | null>((a, k) => (a === null || k < a ? k : a), null);

/**
 * Arma `SiteSubscriptionFacts` con lo que ya se lee: el acceso REAL del consultorio y su `SaasSubscription` (null = no
 * tiene fila). Una baja o una bajada que «rige el día X» deja el Sitio hasta X − 1 (ese día el cron cambia el estado).
 *
 * `enforcement` (`tenantAccessEnforcement()`): el fin de la gracia y la baja solo cortan la bonificación con `enforce`
 * (con `banner`, el modo efectivo sigue `full` y `subscriptionCurrent` no cae). Sin esto la banda prometería un
 * «hasta el…» que no llega. La bajada a Individual corta siempre: no depende del acceso.
 */
export function siteSubscriptionFacts(
  access: Pick<TenantAccess, "mode" | "reason" | "daysLeft">,
  sub: {
    cancelAtPeriodEnd: boolean;
    cancelEffectiveOn: Date | null;
    pendingPlan: SaasPlan | null;
    pendingPlanEffectiveOn: Date | null;
  } | null,
  now: Date,
  enforcement: AccessEnforcement
): SiteSubscriptionFacts {
  const today = toARDateKey(now);
  const cuts = enforcement === "enforce";
  return {
    accessReason: access.reason,
    graceEndsOn: cuts && access.mode === "grace" && access.daysLeft !== null ? addDaysKey(today, access.daysLeft - 1) : null,
    cancelEffectiveOn: cuts && sub?.cancelAtPeriodEnd && sub.cancelEffectiveOn ? dbDateToKey(sub.cancelEffectiveOn) : null,
    pendingPlan: sub?.pendingPlan ?? null,
    pendingPlanEffectiveOn: sub?.pendingPlan && sub.pendingPlanEffectiveOn ? dbDateToKey(sub.pendingPlanEffectiveOn) : null,
  };
}

/**
 * Lo que pinta la UI (§4.1 del diseño de la corrida 6): nivel, origen vigente, si la bonificación está en pausa y por
 * qué, y hasta qué día sigue. Para la bonificación, el «hasta» es el primero de: su propio fin, el fin de la gracia, el
 * día anterior a la baja programada y el día anterior a una bajada programada a Individual (pasar a mensual no la
 * hace caer, §2c).
 */
export function siteTierStatus(
  grants: ReadonlyArray<SiteGrantRow>,
  now: Date,
  ctx: SiteTierCtx,
  sub: SiteSubscriptionFacts
): SiteTierStatus {
  const counting = grants.filter((g) => grantCounts(g, now, ctx));
  const source = SITE_GRANT_PRIORITY.find((s) => counting.some((g) => g.source === s)) ?? null;
  const tier: SiteTier = source ? "SITIO" : "BASE";

  const liveBonus = grants.some((g) => g.source === "ANNUAL_BONUS" && grantLive(g, now));
  const bonusCounts = counting.some((g) => g.source === "ANNUAL_BONUS");
  const bonusPaused: SitePausedReason | null =
    liveBonus && !bonusCounts
      ? ctx.saasPlan === "INDIVIDUAL"
        ? "plan"
        : sub.accessReason === "cancelled"
          ? "cancelled"
          : sub.accessReason === "tenant_suspended" || sub.accessReason === "tenant_closed"
            ? "account"
            : "unpaid"
      : null;

  let keepsUntil: string | null = null;
  if (source) {
    const rows = counting.filter((g) => g.source === source);
    // Con varias filas del mismo origen (no debería: el único parcial lo impide para las vivas) manda la más larga.
    const ends = rows.map((g) => (g.endsAt ? lastDayOf(g.endsAt) : null));
    const own = ends.includes(null) ? null : ends.reduce<string | null>((a, k) => (a === null || (k && k > a) ? k : a), null);
    keepsUntil =
      source === "ANNUAL_BONUS"
        ? minKey([
            own,
            sub.graceEndsOn,
            sub.cancelEffectiveOn ? addDaysKey(sub.cancelEffectiveOn, -1) : null,
            sub.pendingPlan === "INDIVIDUAL" && sub.pendingPlanEffectiveOn ? addDaysKey(sub.pendingPlanEffectiveOn, -1) : null,
          ])
        : own;
  }

  return { tier, source, paused: tier === "BASE" ? bonusPaused : null, bonusPaused, keepsUntil, hadSite: grants.length > 0 };
}

import "server-only";
/**
 * [GA OFE · plan «GA» §5.9, diseño `wip-20/ga-c6-design.md` §3.3, C-OFE2/C-OFE3/C-OFE11] ESCRITOR ÚNICO de la oferta:
 * `SaasOfferConfig` (la fila vigente), `SaasOfferChange` (historial de solo inserción con «rige desde») y
 * `SaasPlanConfig.trialDays` (los días de prueba por plan, que desde M41 cambian por el mismo historial). Nadie más los
 * escribe (`[GA-OFE-S10]`).
 *
 * Canal service (`prismaService`, BYPASSRLS): las dos tablas son globales (sin `tenantId`); `SaasOfferChange` es
 * SERVICE_ONLY y `SaasOfferConfig` GLOBAL_READONLY. Lo llaman las actions de Plataforma (`lib/platform-offer.ts`) y el cron
 * diario (`runOfferChanges`).
 *
 * Molde: el escritor de precios de lista (`schedulePlanPriceInTx` / `applyPriceChangeInTx` de
 * `lib/saas-billing-internal.ts`, PL-D8 y PL-Z a1#4). Diferencias:
 *   - Un cambio por TIPO (ANNUAL_DISCOUNT | SITE_PRICE | ANNUAL_PUBLIC | LAUNCH_OFFER | TRIAL_DAYS): dos cambios
 *     programados de cosas distintas no se pisan (`[GA-OFE-S4]`).
 *   - El historial se inserta con SQL CRUDO (C-OFE2, R-22): Prisma escribe `[]` en una lista opcional que no se nombra, y
 *     el CHECK de forma de M41 exige NULL en toda columna que no es del tipo de la fila (también `launchPlans`).
 *   - Las fechas de la oferta (columnas `DATE`) se escriben como texto `YYYY-MM-DD::date` en el SQL crudo y con
 *     `dateFromKey` (medianoche UTC) por Prisma: nunca un `Date` armado en la zona del host.
 *   - Los TIMESTAMP(3) del SQL crudo van como ISO UTC convertidos con `AT TIME ZONE 'UTC'`: es lo que guarda Prisma, sin
 *     depender del `TimeZone` de la sesión de Postgres.
 *
 * Locks: `SaasOfferConfig` FOR UPDATE serializa todos los cambios de la oferta; para TRIAL_DAYS además la fila del plan
 * en `SaasPlanConfig` (el mismo lock que toma el escritor de precios: un cambio de precio y uno de días no se pisan).
 * Orden fijo (oferta → plan) en los dos caminos; el escritor de precios nunca toma el de la oferta: sin deadlock.
 *
 * El caller audita en la misma tx y revalida DESPUÉS del commit (C-OFE6). No hay «cancelar un programado» (D-OFE-9).
 */
import { randomUUID } from "node:crypto";
import type { Prisma, SaasPlan } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { prismaService } from "@/lib/db";
import { SAAS_PLANS_TAG } from "@/lib/cache-tags";
import { toARDateKey } from "@/lib/datetime-ar";
import { logger } from "@/lib/logger";
import {
  currentOfferValue,
  dateFromKey,
  launchBoundaryToday,
  offerChangeOfRow,
  offerValueJson,
  publicOfferOf,
  sameOfferValue,
} from "@/lib/saas-offer-logic";
import type { OfferChangeInput } from "@/lib/saas-offer-types";

type Tx = Prisma.TransactionClient;

export const OFFER_CONFIG_ID = "default";

export const OFFER_CONFIG_SELECT = {
  annualDiscountPct: true,
  sitePriceCents: true,
  annualPublic: true,
  launchEnabled: true,
  launchStartsOn: true,
  launchEndsOn: true,
  launchPlans: true,
} as const;

const CHANGE_SELECT = {
  id: true,
  kind: true,
  plan: true,
  annualDiscountPct: true,
  sitePriceCents: true,
  annualPublic: true,
  launchEnabled: true,
  launchStartsOn: true,
  launchEndsOn: true,
  launchPlans: true,
  trialDays: true,
  effectiveFrom: true,
  appliedAt: true,
  createdById: true,
  createdAt: true,
} as const;

/** Tope de cambios que aplica una corrida del cron (el resto, mañana). */
const RUN_BATCH = 50;

async function lockOffer(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "SaasOfferConfig" WHERE "id" = ${OFFER_CONFIG_ID} FOR UPDATE`;
}

async function lockPlanConfig(tx: Tx, plan: SaasPlan): Promise<void> {
  await tx.$queryRaw`SELECT "plan" FROM "SaasPlanConfig" WHERE "plan" = ${plan}::"SaasPlan" FOR UPDATE`;
}

async function lockFor(tx: Tx, kind: string, plan: SaasPlan | null): Promise<void> {
  await lockOffer(tx);
  if (kind === "TRIAL_DAYS" && plan) await lockPlanConfig(tx, plan);
}

/** Lo vigente del tipo (y plan) del cambio. Tira si falta la fila: M41 la siembra y nada la borra. */
async function readCurrentInTx(tx: Tx, input: OfferChangeInput): Promise<OfferChangeInput> {
  if (input.kind === "TRIAL_DAYS") {
    const cfg = await tx.saasPlanConfig.findUnique({ where: { plan: input.plan }, select: { trialDays: true } });
    if (!cfg) throw new Error(`[saas-offer] falta la fila de SaasPlanConfig de ${input.plan}`);
    return { kind: "TRIAL_DAYS", plan: input.plan, trialDays: cfg.trialDays };
  }
  const row = await tx.saasOfferConfig.findUnique({ where: { id: OFFER_CONFIG_ID }, select: OFFER_CONFIG_SELECT });
  if (!row) throw new Error("[saas-offer] falta la fila 'default' de SaasOfferConfig (M41)");
  return currentOfferValue(row, input.kind);
}

/** Escribe el valor como vigente. C-OFE11: TRIAL_DAYS NO recalcula `Tenant.trialEndsAt` de nadie. */
async function writeCurrentInTx(tx: Tx, v: OfferChangeInput, actorId: string | null): Promise<void> {
  const where = { id: OFFER_CONFIG_ID };
  switch (v.kind) {
    case "TRIAL_DAYS":
      await tx.saasPlanConfig.update({ where: { plan: v.plan }, data: { trialDays: v.trialDays, updatedById: actorId } });
      return;
    case "ANNUAL_DISCOUNT":
      await tx.saasOfferConfig.update({ where, data: { annualDiscountPct: v.annualDiscountPct, updatedById: actorId } });
      return;
    case "SITE_PRICE":
      await tx.saasOfferConfig.update({ where, data: { sitePriceCents: v.sitePriceCents, updatedById: actorId } });
      return;
    case "ANNUAL_PUBLIC":
      await tx.saasOfferConfig.update({ where, data: { annualPublic: v.annualPublic, updatedById: actorId } });
      return;
    case "LAUNCH_OFFER":
      await tx.saasOfferConfig.update({
        where,
        data: {
          launchEnabled: v.launchEnabled,
          launchStartsOn: v.launchStartsOn ? dateFromKey(v.launchStartsOn) : null,
          launchEndsOn: v.launchEndsOn ? dateFromKey(v.launchEndsOn) : null,
          launchPlans: [...v.launchPlans],
          updatedById: actorId,
        },
      });
      return;
  }
}

const planOf = (v: OfferChangeInput): SaasPlan | null => (v.kind === "TRIAL_DAYS" ? v.plan : null);

export type ScheduleOfferResult =
  | { ok: true; changeId: string; appliedNow: boolean; previous: OfferChangeInput }
  | { ok: false; reason: "unchanged" };

/**
 * Programa (o aplica ya) un cambio de la oferta. Siempre deja una fila en el historial (C-OFE3).
 *
 * «Sin cambios» (no escribe nada): el valor es el vigente Y no hay un pendiente del mismo tipo (y plan). Con un
 * pendiente sí se acepta: es la forma de dejar sin efecto uno programado (D-OFE-9: no hay «cancelar»; se programa otro
 * con la misma vigencia, que el cron aplica después por orden de creación).
 */
export async function scheduleOfferChangeInTx(
  tx: Tx,
  p: { input: OfferChangeInput; effectiveFrom: Date; note: string | null; actorId: string | null; now: Date }
): Promise<ScheduleOfferResult> {
  const v = p.input;
  const plan = planOf(v);
  await lockFor(tx, v.kind, plan);
  const previous = await readCurrentInTx(tx, v);
  if (sameOfferValue(previous, v)) {
    const pending = await tx.saasOfferChange.findFirst({ where: { kind: v.kind, plan, appliedAt: null }, select: { id: true } });
    if (!pending) return { ok: false, reason: "unchanged" };
  }

  const id = randomUUID();
  const appliedNow = p.effectiveFrom.getTime() <= p.now.getTime();
  const note = p.note?.trim() ? p.note.trim().slice(0, 500) : null;
  const launch = v.kind === "LAUNCH_OFFER" ? v : null;
  // C-OFE2: SQL crudo con NULL explícito en toda columna que no es del tipo (el CHECK de forma lo exige).
  await tx.$executeRaw`
    INSERT INTO "SaasOfferChange" (
      "id", "kind", "plan", "annualDiscountPct", "sitePriceCents", "annualPublic", "launchEnabled", "launchStartsOn",
      "launchEndsOn", "launchPlans", "trialDays", "previous", "effectiveFrom", "appliedAt", "note", "createdById", "createdAt"
    ) VALUES (
      ${id},
      ${v.kind},
      ${plan}::"SaasPlan",
      ${v.kind === "ANNUAL_DISCOUNT" ? v.annualDiscountPct : null}::integer,
      ${v.kind === "SITE_PRICE" ? v.sitePriceCents : null}::integer,
      ${v.kind === "ANNUAL_PUBLIC" ? v.annualPublic : null}::boolean,
      ${launch ? launch.launchEnabled : null}::boolean,
      ${launch ? launch.launchStartsOn : null}::date,
      ${launch ? launch.launchEndsOn : null}::date,
      ${launch ? [...launch.launchPlans] : null}::text[],
      ${v.kind === "TRIAL_DAYS" ? v.trialDays : null}::integer,
      ${JSON.stringify(offerValueJson(previous))}::jsonb,
      (${p.effectiveFrom.toISOString()}::timestamptz AT TIME ZONE 'UTC'),
      (${appliedNow ? p.now.toISOString() : null}::timestamptz AT TIME ZONE 'UTC'),
      ${note},
      ${p.actorId},
      (${p.now.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    )`;

  if (appliedNow) {
    await writeCurrentInTx(tx, v, p.actorId);
    // C-OFE3 (regla PL-Z a1#4 de los precios) + D-OFE-9: un cambio aplicado YA pisa todos los pendientes del MISMO tipo
    // (y plan), vencidos o futuros: se marcan aplicados para que el cron no vuelva al valor viejo (`[GA-OFE-S3]`) ni
    // reponga mañana uno programado antes (C6-ZA-1, `[GA-C6-ZF-1]`: el editor promete «pisa lo programado», y no hay
    // «cancelar»). Los de otro tipo, intactos.
    await tx.saasOfferChange.updateMany({
      where: { kind: v.kind, plan, appliedAt: null, id: { not: id } },
      data: { appliedAt: p.now },
    });
  }
  return { ok: true, changeId: id, appliedNow, previous };
}

export type ApplyOfferOutcome = "applied" | "superseded" | "skipped";

/**
 * Aplica UN cambio pendiente que ya entró en vigencia (cron). Idempotente: si otro lo aplicó o todavía no rige,
 * `skipped`. Si ya rige uno del mismo tipo (y plan) creado DESPUÉS y con vigencia igual o posterior, este quedó pisado:
 * se marca aplicado sin tocar el valor (`superseded`), para no reintentarlo cada día.
 */
export async function applyOfferChangeInTx(tx: Tx, changeId: string, now: Date): Promise<ApplyOfferOutcome> {
  const peek = await tx.saasOfferChange.findUnique({ where: { id: changeId }, select: { kind: true, plan: true } });
  if (!peek) return "skipped";
  await lockFor(tx, peek.kind, peek.plan);
  const ch = await tx.saasOfferChange.findUnique({ where: { id: changeId }, select: CHANGE_SELECT });
  if (!ch || ch.appliedAt || ch.effectiveFrom.getTime() > now.getTime()) return "skipped";
  const newer = await tx.saasOfferChange.findFirst({
    where: {
      kind: ch.kind,
      plan: ch.plan,
      id: { not: changeId },
      appliedAt: { not: null },
      createdAt: { gt: ch.createdAt },
      effectiveFrom: { gte: ch.effectiveFrom },
    },
    select: { id: true },
  });
  if (newer) {
    await tx.saasOfferChange.update({ where: { id: changeId }, data: { appliedAt: now } });
    return "superseded";
  }
  const value = offerChangeOfRow(ch);
  // El CHECK de forma de M41 impide una fila así; si aparece, que el cron lo registre como error y no lo tape.
  if (!value) throw new Error(`[saas-offer] cambio ${changeId} ilegible (kind ${ch.kind})`);
  await writeCurrentInTx(tx, value, ch.createdById);
  await tx.saasOfferChange.update({ where: { id: changeId }, data: { appliedAt: now } });
  return "applied";
}

export type OfferRunResult = { applied: number; superseded: number; errors: number; revalidated: boolean };

/**
 * Etapa `offer` del cron diario: aplica hasta 50 pendientes vencidos (por `effectiveFrom` y `createdAt`), una tx por
 * cambio. Revalida `saas-plans` si aplicó alguno O si hoy (día AR) es un borde de la oferta lanzamiento (el día que
 * empieza o el siguiente al que termina), así el borde no espera a la hora del ISR (R-8). Fuera de un request de Next
 * el `revalidateTag` puede tirar: va en `try` y el TTL lo cubre (molde de `runSaasBilling`).
 */
export async function runOfferChanges(now: Date): Promise<OfferRunResult> {
  const r: OfferRunResult = { applied: 0, superseded: 0, errors: 0, revalidated: false };
  const due = await prismaService.saasOfferChange.findMany({
    where: { appliedAt: null, effectiveFrom: { lte: now } },
    orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }],
    select: { id: true },
    take: RUN_BATCH,
  });
  for (const ch of due) {
    try {
      const out = await prismaService.$transaction((tx) => applyOfferChangeInTx(tx, ch.id, now));
      if (out === "applied") r.applied++;
      else if (out === "superseded") r.superseded++;
    } catch (err) {
      r.errors++;
      logger.warn("cron.offer.failed", { changeId: ch.id, error: err instanceof Error ? err.name : "unknown" });
    }
  }

  let boundary = false;
  try {
    const row = await prismaService.saasOfferConfig.findUnique({ where: { id: OFFER_CONFIG_ID }, select: OFFER_CONFIG_SELECT });
    const pub = row ? publicOfferOf(row) : null;
    boundary = pub !== null && launchBoundaryToday(pub.offer, toARDateKey(now));
  } catch (err) {
    logger.warn("cron.offer.boundary_failed", { error: err instanceof Error ? err.name : "unknown" });
  }

  if (r.applied > 0 || boundary) {
    try {
      revalidateTag(SAAS_PLANS_TAG);
      r.revalidated = true;
    } catch (err) {
      logger.warn("cron.offer.revalidate_failed", { error: err instanceof Error ? err.name : "unknown" });
    }
  }
  return r;
}

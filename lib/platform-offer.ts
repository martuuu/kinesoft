"use server";

/**
 * [GA OFE · plan «GA» §5.9, diseño §3.4, C-OFE6/C-OFE7] Plataforma › Precios, sección «Pago anual y oferta»: el
 * interruptor de la etapa pública («lista» / «anual»), el descuento por pagar el año, la oferta lanzamiento, el precio
 * del Sitio y los días de prueba por plan. Todos con «rige desde», nota e historial, como los precios de lista.
 *
 * Barrera: `requirePlatformAdmin(<clave>)` al principio de CADA export (invariante del gate de BO). `billing.read` en
 * las lecturas y `billing.price` en la escritura (riesgo alto: con la MFA de Plataforma pide el paso extra, como
 * `updatePlanPrice`; D-OFE-8 reusa la clave). Todo por el canal service: las tablas son globales.
 *
 * Auditoría global `platform.offer.change` en la MISMA tx que el cambio (C-OFE7). Revalidación DESPUÉS del commit y
 * solo si el cambio se aplicó (C-OFE6): `saas-plans` (precios y oferta comparten tag), `/` y `/precios`. D-OFE-5:
 * cambiar la oferta no manda mails.
 */
import { revalidatePath, revalidateTag } from "next/cache";
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin, type PlatformActor } from "@/lib/platform-actor";
import { auditPlatformGlobalInTx, type PlatformActorRef } from "@/lib/audit";
import { SAAS_PLANS_TAG } from "@/lib/cache-tags";
import { arMidnight } from "@/lib/saas-billing-logic";
import { toARDateKey } from "@/lib/datetime-ar";
import { OFFER_DEFAULTS } from "@/lib/marketing/offer";
import { PLAN_DEFAULTS, SAAS_PLANS } from "@/lib/saas-plans-logic";
import { OFFER_CONFIG_ID, OFFER_CONFIG_SELECT, scheduleOfferChangeInTx } from "@/lib/saas-offer-internal";
import { OFFER_PLANS, offerChangeOfRow, offerValueJson, publicOfferOf } from "@/lib/saas-offer-logic";
import { parseOfferUpdate } from "@/lib/platform-offer-schemas";
import type { OfferChangeKind, OfferHistoryRow, OfferPendingChange, OfferSettings } from "@/lib/saas-offer-types";
import type { ActionResult } from "@/lib/validation";

function refOf(a: PlatformActor): PlatformActorRef {
  return { userId: a.userId, email: a.email, homeTenantId: a.homeTenantId };
}

const CHANGE_VALUE_SELECT = {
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
} as const;

/** Lo vigente + el próximo pendiente de cada tipo + días de prueba por plan + precios de lista (vista previa). */
export async function getOfferSettings(): Promise<OfferSettings> {
  await requirePlatformAdmin("billing.read");
  const [row, pending, plans] = await Promise.all([
    prismaService.saasOfferConfig.findUnique({
      where: { id: OFFER_CONFIG_ID },
      select: { ...OFFER_CONFIG_SELECT, updatedAt: true },
    }),
    prismaService.saasOfferChange.findMany({
      where: { appliedAt: null },
      orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }],
      select: CHANGE_VALUE_SELECT,
    }),
    prismaService.saasPlanConfig.findMany({ select: { plan: true, label: true, priceCents: true, trialDays: true } }),
  ]);

  // Sin fila (no debería pasar: M41 la siembra) se muestra el respaldo con la etapa apagada, igual que la cara pública.
  const pub = row ? publicOfferOf(row) : null;
  const offer = pub?.offer ?? OFFER_DEFAULTS;
  const nextOf = (kind: OfferChangeKind, plan: string | null = null): OfferPendingChange | null => {
    // El que va a regir (C6-ZA-1, `[GA-C6-ZF-1b]`): el de vigencia más temprana y, entre los de esa misma vigencia, el
    // último programado (el cron los aplica por creación y el último gana; los anteriores quedan pisados ese mismo día).
    const mine = pending.filter((x) => x.kind === kind && x.plan === plan);
    const first = mine[0];
    const p = first ? mine.filter((x) => x.effectiveFrom.getTime() === first.effectiveFrom.getTime()).at(-1) : undefined;
    const value = p ? offerChangeOfRow(p) : null;
    return p && value ? { changeId: p.id, value, effectiveFrom: toARDateKey(p.effectiveFrom) } : null;
  };

  return {
    current: {
      annualDiscountPct: offer.annualDiscountPct,
      sitePriceCents: offer.sitePriceCents,
      annualPublic: pub?.stage === "anual",
      launch: {
        enabled: offer.launch.enabled,
        startsOn: offer.launch.startsOn,
        endsOn: offer.launch.endsOn,
        plans: OFFER_PLANS.filter((p) => offer.launch.plans.includes(p)),
      },
    },
    pending: {
      ANNUAL_PUBLIC: nextOf("ANNUAL_PUBLIC"),
      ANNUAL_DISCOUNT: nextOf("ANNUAL_DISCOUNT"),
      LAUNCH_OFFER: nextOf("LAUNCH_OFFER"),
      SITE_PRICE: nextOf("SITE_PRICE"),
    },
    trialDays: OFFER_PLANS.map((plan) => {
      const c = plans.find((x) => x.plan === plan);
      return {
        plan,
        label: c?.label ?? PLAN_DEFAULTS[plan].label,
        trialDays: c ? c.trialDays : PLAN_DEFAULTS[plan].trialDays,
        pending: nextOf("TRIAL_DAYS", plan),
      };
    }),
    listPrices: SAAS_PLANS.map((plan) => {
      const c = plans.find((x) => x.plan === plan);
      return { plan, label: c?.label ?? PLAN_DEFAULTS[plan].label, priceCents: c ? c.priceCents : PLAN_DEFAULTS[plan].priceCents };
    }),
    updatedAt: (row?.updatedAt ?? new Date(0)).toISOString(),
  };
}

/**
 * Un cambio de la oferta con vigencia: siempre queda en el historial; hoy o antes = se aplica ya, si no lo aplica el
 * cron diario. «Sin cambios» no escribe nada.
 */
export async function updateOffer(raw: unknown): Promise<ActionResult<{ changeId: string; appliedNow: boolean }>> {
  const actor = await requirePlatformAdmin("billing.price");
  const parsed = parseOfferUpdate(raw);
  if (!parsed.ok) return { ok: false, error: parsed.error, fieldErrors: parsed.fieldErrors };
  const { input, effectiveFrom, note } = parsed.data;
  const now = new Date();
  const r = await prismaService.$transaction(async (tx) => {
    const res = await scheduleOfferChangeInTx(tx, {
      input,
      effectiveFrom: arMidnight(effectiveFrom),
      note,
      actorId: actor.userId,
      now,
    });
    if (!res.ok) return res;
    await auditPlatformGlobalInTx(tx, {
      actor: refOf(actor),
      action: "platform.offer.change",
      entity: "SaasOfferChange",
      entityId: res.changeId,
      payload: {
        kind: input.kind,
        plan: input.kind === "TRIAL_DAYS" ? input.plan : null,
        value: offerValueJson(input),
        previous: offerValueJson(res.previous),
        effectiveFrom,
        appliedNow: res.appliedNow,
      },
    });
    return res;
  });
  if (!r.ok) return { ok: false, error: "No cambiaste nada." };
  // C-OFE6: después del commit, y solo si se aplicó.
  if (r.appliedNow) {
    revalidateTag(SAAS_PLANS_TAG);
    revalidatePath("/");
    revalidatePath("/precios");
  }
  revalidatePath("/plataforma/precios");
  return { ok: true, data: { changeId: r.changeId, appliedNow: r.appliedNow } };
}

/** Historial de la oferta (los últimos 100, el más nuevo primero), con el mail de quien lo hizo. */
export async function listOfferHistory(): Promise<OfferHistoryRow[]> {
  await requirePlatformAdmin("billing.read");
  const rows = await prismaService.saasOfferChange.findMany({
    orderBy: [{ createdAt: "desc" }],
    take: 100,
    select: { ...CHANGE_VALUE_SELECT, previous: true, appliedAt: true, note: true, createdAt: true, createdById: true },
  });
  const ids = [...new Set(rows.map((r) => r.createdById).filter((x): x is string => !!x))];
  const emails = ids.length
    ? new Map((await prismaService.userProfile.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]))
    : new Map<string, string>();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as OfferChangeKind,
    plan: r.plan,
    value: offerChangeOfRow(r),
    previous: r.previous && typeof r.previous === "object" && !Array.isArray(r.previous) ? (r.previous as Record<string, unknown>) : null,
    effectiveFrom: toARDateKey(r.effectiveFrom),
    appliedAt: r.appliedAt?.toISOString() ?? null,
    note: r.note,
    createdAt: r.createdAt.toISOString(),
    createdByEmail: r.createdById ? emails.get(r.createdById) ?? null : null,
  }));
}

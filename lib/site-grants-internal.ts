/**
 * GA · SIT-G (corrida 6, W1b; C-SIT10 enmendado, SIT-D §7.1): ESCRITOR ÚNICO de `TenantSiteGrant` (M42).
 *
 * Por qué un solo módulo: la tabla es plata (el Sitio se vende a $ 149.000 o se bonifica con el pago anual). La base la
 * deja TENANT_READONLY (el consultorio solo la lee), pero Plataforma y BIL escriben por el canal service, que saltea
 * la RLS: la barrera que queda es que nadie más la escriba. Lo custodia `[GA-SIT-G6]`
 * (`tests/unit/ga-sit-grants-writer.test.ts`).
 *
 * Qué NO hace (C-SIT1, C-SIT2): no guarda el nivel (se calcula en `lib/site-tier.ts`) ni toca el contenido del sitio
 * al vencer o revocar. La bonificación cae y vuelve sola con el plan y el acceso: BIL solo OTORGA (`PURCHASE`,
 * `ANNUAL_BONUS`) y REVOCA (reintegro); no escribe fechas de fin por baja, falta de pago ni cambio de plan.
 * Nada se borra en duro (BC4, ADR-050): revocar estampa el trío `revoked*` y la fila queda como historia.
 *
 * Contrato de cada escritura:
 *   - corre DENTRO de la transacción del caller (Plataforma: `prismaService.$transaction`; BIL: la que imputa el pago);
 *   - toma `FOR UPDATE` sobre el `Tenant`: serializa dos otorgamientos a la vez (doble clic, webhook repetido) sin
 *     depender del 23505 del único parcial `TenantSiteGrant_live_key` (que igual queda de red);
 *   - filtra SIEMPRE por `tenantId` a mano (canal service = sin RLS);
 *   - audita DOBLE en la misma tx (`auditPlatformInTx`: el `platform.*` en el log del consultorio y la fila global);
 *     con `actor.userId` null es el sistema (BIL);
 *   - devuelve `{ changed, grantId, slug }` y el caller revalida DESPUÉS del commit con `revalidateSiteGrantChange`
 *     (solo si `changed`).
 */
import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import type { Prisma } from "@prisma/client";
import { auditPlatformInTx } from "@/lib/audit";
import { CLINIC_SITES_TAG } from "@/lib/cache-tags";
import { SITE_TEMPLATES_AVAILABLE, SITE_TEMPLATE_DEFAULT } from "@/lib/clinic-site-types";
import { tenantAccessEnforcement } from "@/lib/env";
import type { PlatformActorRef } from "@/lib/platform-audit-types";
import { publicSurfacesOpenFor } from "@/lib/public-booking-internal";
import {
  grantCounts,
  grantLive,
  siteSubscriptionFacts,
  siteTierStatus,
  type SiteGrantEndReason,
  type SiteGrantSource,
  type SitePausedReason,
  type SiteTierStatus,
} from "@/lib/site-tier";
import { TENANT_ACCESS_SELECT, tenantAccessFor } from "@/lib/tenant-access";
import { toARDateKey } from "@/lib/datetime-ar";

type Tx = Prisma.TransactionClient;

/** Orígenes que se otorgan por código. `LEGACY` lo crea solo el backfill de M42 (D-GA-5). */
export type WritableSiteGrantSource = Exclude<SiteGrantSource, "LEGACY">;

export type SiteGrantErrorCode = "tenant_not_found" | "not_found" | "stale" | "revoked" | "permanent" | "invalid";

/** Error tipado: el caller lo traduce a copy (Plataforma) o lo deja subir (BIL corta la tx). */
export class SiteGrantError extends Error {
  constructor(
    public code: SiteGrantErrorCode,
    detail?: string
  ) {
    super(detail ? `site_grant_${code}: ${detail}` : `site_grant_${code}`);
    this.name = "SiteGrantError";
  }
}

export type SiteGrantWriteResult = { changed: boolean; grantId: string; slug: string };

const GRANT_ENTITY = "TenantSiteGrant";

async function lockTenant(tx: Tx, tenantId: string): Promise<string> {
  const rows = await tx.$queryRaw<{ slug: string }[]>`SELECT "slug" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
  if (rows.length === 0) throw new SiteGrantError("tenant_not_found");
  return rows[0].slug;
}

/** Estrictamente mayor que el anterior: dos escrituras en el mismo ms dejarían pasar un CAS viejo. */
function bump(prev: Date, now: Date): Date {
  return new Date(Math.max(now.getTime(), prev.getTime() + 1));
}

const sameTime = (a: Date | null, b: Date | null) => (a === null ? b === null : b !== null && a.getTime() === b.getTime());

/**
 * C-SIT16: un Sitio nuevo nunca queda con `template` NULL (toma el estilo pedido si ya se construye, si no «Precisa»,
 * recorte del 21-nov). Con un `LEGACY` vivo NO se toca: ese consultorio conserva el diseño clásico (C-SIT14, D-SIT-2).
 * Siempre limpia el pedido (`requested*`, D-SIT-13: «Otorgar limpia el pedido»): los cinco juntos por el CHECK
 * `TenantSite_request_check`. La fila es perezosa: si no existía, se crea.
 */
async function settleTenantSiteOnGrant(tx: Tx, tenantId: string, now: Date): Promise<void> {
  const legacyLive = await tx.tenantSiteGrant.findFirst({
    where: { tenantId, source: "LEGACY", revokedAt: null, startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    select: { id: true },
  });
  const cur = await tx.tenantSite.findUnique({ where: { tenantId }, select: { template: true, requestedTemplate: true } });
  const requested = (SITE_TEMPLATES_AVAILABLE as readonly string[]).includes(cur?.requestedTemplate ?? "")
    ? (cur!.requestedTemplate as string)
    : SITE_TEMPLATE_DEFAULT;
  const template = legacyLive ? undefined : (cur?.template ?? requested);
  const clearRequest = {
    requestedAt: null,
    requestedPayment: null,
    requestedTemplate: null,
    requestedByUserId: null,
    requestThreadId: null,
  };
  if (!cur) {
    await tx.tenantSite.create({ data: { tenantId, ...(template ? { template } : {}) }, select: { tenantId: true } });
    return;
  }
  await tx.tenantSite.update({
    where: { tenantId },
    data: { ...clearRequest, ...(template !== undefined && cur.template === null ? { template } : {}) },
    select: { tenantId: true },
  });
}

/**
 * Otorga el Sitio. Idempotente por origen: si ya hay una fila SIN REVOCAR de ese origen (viva o vencida), no se crea
 * otra (`TenantSiteGrant_live_key`): se renueva con el fin pedido («renovar la bonificación restaura la fila») o, si
 * ya está igual, no hace nada (`changed: false`, sin auditoría). Una compra repetida (webhook de BIL) nunca pisa el
 * monto de la primera.
 */
export async function grantSiteInTx(
  tx: Tx,
  p: {
    tenantId: string;
    source: WritableSiteGrantSource;
    endsAt?: Date | null;
    endsReason?: SiteGrantEndReason;
    amountCents?: number | null;
    note?: string | null;
    actor: PlatformActorRef;
    now?: Date;
  }
): Promise<SiteGrantWriteResult> {
  const now = p.now ?? new Date();
  const endsAt = p.endsAt ?? null;
  const amountCents = p.amountCents ?? null;
  // Espejo de los CHECK (el canal service los saltearía con un 500 en lugar de un error claro).
  if ((p.source as string) === "LEGACY") throw new SiteGrantError("invalid", "LEGACY solo lo crea el backfill de M42");
  if (amountCents !== null && (p.source !== "PURCHASE" || !Number.isSafeInteger(amountCents) || amountCents < 0)) {
    throw new SiteGrantError("invalid", "el monto va solo en una compra y es un entero ≥ 0");
  }
  if (p.source === "PURCHASE" && endsAt !== null) throw new SiteGrantError("permanent");
  if (endsAt !== null && endsAt.getTime() <= now.getTime()) throw new SiteGrantError("invalid", "la fecha de fin ya pasó");
  if (p.note != null && p.note.length > 500) throw new SiteGrantError("invalid", "nota de más de 500");
  const endsReason = endsAt ? (p.endsReason ?? "MANUAL") : null;

  const slug = await lockTenant(tx, p.tenantId);
  const existing = await tx.tenantSiteGrant.findFirst({
    where: { tenantId: p.tenantId, source: p.source, revokedAt: null },
    select: { id: true, startsAt: true, endsAt: true, endsReason: true, updatedAt: true },
  });

  if (existing) {
    if (p.source === "PURCHASE" || (sameTime(existing.endsAt, endsAt) && existing.endsReason === endsReason)) {
      return { changed: false, grantId: existing.id, slug };
    }
    await tx.tenantSiteGrant.update({
      where: { id: existing.id, tenantId: p.tenantId },
      data: { endsAt, endsReason, updatedAt: bump(existing.updatedAt, now) },
      select: { id: true },
    });
    await settleTenantSiteOnGrant(tx, p.tenantId, now);
    await auditPlatformInTx(tx, {
      actor: p.actor,
      affectedTenantId: p.tenantId,
      action: "platform.site.grant",
      entity: GRANT_ENTITY,
      entityId: existing.id,
      payload: {
        source: p.source,
        renewed: true,
        before: { endsAt: existing.endsAt?.toISOString() ?? null, endsReason: existing.endsReason },
        after: { endsAt: endsAt?.toISOString() ?? null, endsReason },
      },
    });
    return { changed: true, grantId: existing.id, slug };
  }

  const created = await tx.tenantSiteGrant.create({
    data: {
      tenantId: p.tenantId,
      source: p.source,
      startsAt: now,
      endsAt,
      endsReason,
      amountCents,
      note: p.note ?? null,
      grantedByUserId: p.actor.userId,
      createdAt: now,
      updatedAt: now,
    },
    select: { id: true },
  });
  await settleTenantSiteOnGrant(tx, p.tenantId, now);
  await auditPlatformInTx(tx, {
    actor: p.actor,
    affectedTenantId: p.tenantId,
    action: "platform.site.grant",
    entity: GRANT_ENTITY,
    entityId: created.id,
    // La nota puede traer texto libre: viaja solo si existe, no su contenido.
    payload: { source: p.source, endsAt: endsAt?.toISOString() ?? null, endsReason, amountCents, hasNote: p.note != null },
  });
  return { changed: true, grantId: created.id, slug };
}

/** Lee la fila para cambiarla: del consultorio (filtro a mano), sin revocar y con el CAS si el caller lo trae. */
async function loadForChange(tx: Tx, tenantId: string, grantId: string, expectedUpdatedAt: Date | undefined) {
  const g = await tx.tenantSiteGrant.findFirst({
    where: { id: grantId, tenantId },
    select: { id: true, source: true, startsAt: true, endsAt: true, endsReason: true, revokedAt: true, updatedAt: true },
  });
  if (!g) throw new SiteGrantError("not_found");
  if (g.revokedAt !== null) throw new SiteGrantError("revoked");
  if (expectedUpdatedAt && g.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new SiteGrantError("stale");
  return g;
}

/**
 * Pone la fecha de fin (cortesía o bonificación). Lo comprado y lo que ya se tenía no vencen
 * (`TenantSiteGrant_permanent_check`): solo se revocan. `endsAt` puede ser «ahora» (arrepentimiento en BIL), pero no
 * anterior al inicio. Mismo valor = no-op sin auditoría.
 */
export async function endSiteGrantInTx(
  tx: Tx,
  p: {
    tenantId: string;
    grantId: string;
    endsAt: Date;
    reason: SiteGrantEndReason;
    actor: PlatformActorRef;
    expectedUpdatedAt?: Date;
    now?: Date;
  }
): Promise<SiteGrantWriteResult> {
  const now = p.now ?? new Date();
  const slug = await lockTenant(tx, p.tenantId);
  const g = await loadForChange(tx, p.tenantId, p.grantId, p.expectedUpdatedAt);
  if (g.source === "LEGACY" || g.source === "PURCHASE") throw new SiteGrantError("permanent");
  if (p.endsAt.getTime() <= g.startsAt.getTime()) throw new SiteGrantError("invalid", "el fin tiene que ser posterior al inicio");
  if (sameTime(g.endsAt, p.endsAt) && g.endsReason === p.reason) return { changed: false, grantId: g.id, slug };

  await tx.tenantSiteGrant.update({
    where: { id: g.id, tenantId: p.tenantId },
    data: { endsAt: p.endsAt, endsReason: p.reason, updatedAt: bump(g.updatedAt, now) },
    select: { id: true },
  });
  await auditPlatformInTx(tx, {
    actor: p.actor,
    affectedTenantId: p.tenantId,
    action: "platform.site.end",
    entity: GRANT_ENTITY,
    entityId: g.id,
    payload: {
      source: g.source,
      before: { endsAt: g.endsAt?.toISOString() ?? null, endsReason: g.endsReason },
      after: { endsAt: p.endsAt.toISOString(), endsReason: p.reason },
    },
  });
  return { changed: true, grantId: g.id, slug };
}

/** Quita la fecha de fin («vuelve tal como estaba»). Sin fecha = no-op sin auditoría. */
export async function restoreSiteGrantInTx(
  tx: Tx,
  p: { tenantId: string; grantId: string; actor: PlatformActorRef; expectedUpdatedAt?: Date; now?: Date }
): Promise<SiteGrantWriteResult> {
  const now = p.now ?? new Date();
  const slug = await lockTenant(tx, p.tenantId);
  const g = await loadForChange(tx, p.tenantId, p.grantId, p.expectedUpdatedAt);
  if (g.endsAt === null) return { changed: false, grantId: g.id, slug };

  await tx.tenantSiteGrant.update({
    where: { id: g.id, tenantId: p.tenantId },
    data: { endsAt: null, endsReason: null, updatedAt: bump(g.updatedAt, now) },
    select: { id: true },
  });
  await auditPlatformInTx(tx, {
    actor: p.actor,
    affectedTenantId: p.tenantId,
    action: "platform.site.restore",
    entity: GRANT_ENTITY,
    entityId: g.id,
    payload: { source: g.source, before: { endsAt: g.endsAt.toISOString(), endsReason: g.endsReason } },
  });
  return { changed: true, grantId: g.id, slug };
}

/**
 * Revoca con motivo (reintegro, error). La fila QUEDA (nada se borra en duro, BC4) y el contenido del sitio no se toca
 * (C-SIT2). El CHECK `TenantSiteGrant_revoked_check` pide quién: revocar exige un usuario (el sistema no revoca solo).
 * Una revocada no se «des-revoca»: se otorga de nuevo y queda otra fila.
 */
export async function revokeSiteGrantInTx(
  tx: Tx,
  p: { tenantId: string; grantId: string; reason: string; actor: PlatformActorRef; expectedUpdatedAt?: Date; now?: Date }
): Promise<SiteGrantWriteResult> {
  const now = p.now ?? new Date();
  const reason = p.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new SiteGrantError("invalid", "motivo de 3 a 500");
  if (!p.actor.userId) throw new SiteGrantError("invalid", "revocar pide un usuario");
  const slug = await lockTenant(tx, p.tenantId);
  const g = await loadForChange(tx, p.tenantId, p.grantId, p.expectedUpdatedAt);

  await tx.tenantSiteGrant.update({
    where: { id: g.id, tenantId: p.tenantId },
    data: { revokedAt: now, revokedReason: reason, revokedByUserId: p.actor.userId, updatedAt: bump(g.updatedAt, now) },
    select: { id: true },
  });
  await auditPlatformInTx(tx, {
    actor: p.actor,
    affectedTenantId: p.tenantId,
    action: "platform.site.revoke",
    entity: GRANT_ENTITY,
    entityId: g.id,
    // El motivo es texto libre (puede nombrar personas o un reintegro): vive en la fila, no en la auditoría, que lleva
    // solo su largo (C6-ZA-7, `[GA-C6-ZF-7]`; mismo criterio que el texto de Mensajes).
    payload: { source: g.source, reasonLength: reason.length },
  });
  return { changed: true, grantId: g.id, slug };
}

/**
 * Después del COMMIT y solo si `changed`: el snapshot de las sedes (`global:sites`, C-SIT4) y la página ISR del
 * consultorio. El nivel cambia lo que pinta `/<slug>`; el directorio y `/consultorios` no dependen del nivel.
 */
export function revalidateSiteGrantChange(slug: string): void {
  revalidateTag(CLINIC_SITES_TAG);
  revalidatePath(`/${slug}`);
}

// ──────────────────────────────────────────────────────────────────────
// Lecturas (canal del caller: Plataforma por service; el consultorio por runWithRls ve las suyas)
// ──────────────────────────────────────────────────────────────────────

export const SITE_GRANT_ROW_SELECT = {
  id: true,
  source: true,
  startsAt: true,
  endsAt: true,
  endsReason: true,
  revokedAt: true,
  revokedReason: true,
  revokedByUserId: true,
  amountCents: true,
  note: true,
  grantedByUserId: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.TenantSiteGrantSelect;

export type SiteGrantFullRow = Prisma.TenantSiteGrantGetPayload<{ select: typeof SITE_GRANT_ROW_SELECT }>;

const TIER_TENANT_SELECT = {
  id: true,
  name: true,
  slug: true,
  saasPlan: true,
  ...TENANT_ACCESS_SELECT,
  saasSubscription: { select: { cancelAtPeriodEnd: true, cancelEffectiveOn: true, pendingPlan: true, pendingPlanEffectiveOn: true } },
} as const satisfies Prisma.TenantSelect;
type TierTenant = Prisma.TenantGetPayload<{ select: typeof TIER_TENANT_SELECT }>;

/** C-SIT1: el contexto del cálculo (plan + acceso EFECTIVO) y los datos de la suscripción para el «hasta». */
function statusFor(t: TierTenant, grants: ReadonlyArray<SiteGrantFullRow>, now: Date): SiteTierStatus {
  const ctx = { saasPlan: t.saasPlan, subscriptionCurrent: publicSurfacesOpenFor(t, now) };
  const facts = siteSubscriptionFacts(tenantAccessFor(t, now), t.saasSubscription, now, tenantAccessEnforcement());
  return siteTierStatus(grants, now, ctx, facts);
}

/** Historial completo (vivos, vencidos y revocados; lo más nuevo primero) + el estado calculado. null = no existe. */
export async function siteGrantsForTenantInTx(
  tx: Tx,
  tenantId: string,
  now: Date = new Date()
): Promise<{ tenant: { id: string; name: string; slug: string }; grants: SiteGrantFullRow[]; status: SiteTierStatus } | null> {
  const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: TIER_TENANT_SELECT });
  if (!t) return null;
  const grants = await tx.tenantSiteGrant.findMany({
    where: { tenantId },
    select: SITE_GRANT_ROW_SELECT,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return { tenant: { id: t.id, name: t.name, slug: t.slug }, grants, status: statusFor(t, grants, now) };
}

export const SITE_REVIEW_HORIZON_DAYS = 30;

export type SiteGrantReviewItem =
  /** Bonificación viva que hoy no cuenta (D-SIT-22): el consultorio quedó sin pagar, de baja o en Individual. */
  | { kind: "bonus_paused"; tenantId: string; tenantName: string; slug: string; grantId: string; reason: SitePausedReason; until: null }
  /** Cortesía viva que vence dentro de 30 días: `until` = último día AR. */
  | { kind: "courtesy_ending"; tenantId: string; tenantName: string; slug: string; grantId: string; reason: null; until: string };

/**
 * La lista «para revisar» de Plataforma (§4.9): bonificaciones que hoy no cuentan y cortesías que vencen en 30 días.
 * Dos sentencias acotadas (solo filas sin revocar de esos dos orígenes); el estado se calcula en memoria.
 */
export async function listSiteGrantsToReviewInTx(tx: Tx, now: Date = new Date()): Promise<SiteGrantReviewItem[]> {
  const horizon = new Date(now.getTime() + SITE_REVIEW_HORIZON_DAYS * 86_400_000);
  const rows = await tx.tenantSiteGrant.findMany({
    where: {
      revokedAt: null,
      startsAt: { lte: now },
      OR: [
        { source: "ANNUAL_BONUS", OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        { source: "PLATFORM", endsAt: { gt: now, lte: horizon } },
      ],
    },
    select: { ...SITE_GRANT_ROW_SELECT, tenant: { select: TIER_TENANT_SELECT } },
    orderBy: [{ endsAt: "asc" }, { id: "asc" }],
    take: 500,
  });
  const out: SiteGrantReviewItem[] = [];
  for (const r of rows) {
    const { tenant, ...g } = r;
    if (!grantLive(g, now)) continue;
    const base = { tenantId: tenant.id, tenantName: tenant.name, slug: tenant.slug, grantId: g.id };
    if (g.source === "PLATFORM" && g.endsAt) {
      out.push({ kind: "courtesy_ending", ...base, reason: null, until: toARDateKey(new Date(g.endsAt.getTime() - 1)) });
      continue;
    }
    const ctx = { saasPlan: tenant.saasPlan, subscriptionCurrent: publicSurfacesOpenFor(tenant, now) };
    if (grantCounts(g, now, ctx)) continue;
    const st = statusFor(tenant, [g], now);
    // «account» (suspendido o dado de baja por Plataforma) no es algo para revisar: lo decidió Plataforma misma y no
    // debe plata (C6-ZA-10, `[GA-C6-ZF-10]`).
    if (st.bonusPaused && st.bonusPaused !== "account") out.push({ kind: "bonus_paused", ...base, reason: st.bonusPaused, until: null });
  }
  return out;
}

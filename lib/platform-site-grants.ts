"use server";

/**
 * GA · SIT-G (corrida 6, W1b; diseño §4.9, SIT-D §7.2): la tarjeta «Sitio web» del detalle del consultorio en
 * Plataforma. Otorga el Sitio a mano antes de BIL (cortesía `PLATFORM` con o sin fecha, compra `PURCHASE` registrada
 * con su monto, o bonificación `ANNUAL_BONUS`), pone o quita la fecha de fin, revoca con motivo, y lee el historial,
 * el estado calculado (C-SIT1) y la lista «para revisar». La pantalla la monta W2b.
 *
 * Molde de las otras actions de Plataforma (`lib/platform-tenants.ts`): `requirePlatformAdmin(<clave>)` PRIMERO (el
 * canal service saltea la RLS: es la única barrera) → parseo estricto → `prismaService.$transaction` con el escritor
 * único (`lib/site-grants-internal.ts`, que toma `FOR UPDATE` sobre el consultorio, filtra por `tenantId` a mano y
 * audita doble en la misma tx) → revalidar el sitio DESPUÉS del commit y solo si algo cambió.
 *
 * Clave: `billing.write` (riesgo alto, pide el step-up / la re-verificación) para escribir y `billing.read` para leer.
 * Otorgar el Sitio es regalar o registrar algo que se cobra $ 149.000: el mismo peso que imputar o condonar un cobro
 * (PL-1d). No se crea una clave nueva (D-OFE-8 hizo lo mismo con la oferta).
 */
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin, type PlatformActor } from "@/lib/platform-actor";
import type { PlatformActorRef } from "@/lib/platform-audit-types";
import {
  endsOnToEndsAt,
  lastDayOfGrant,
  parseGrantSite,
  parseSiteGrantEnd,
  parseSiteGrantRevoke,
  type TenantSiteGrantsView,
} from "@/lib/platform-site-grants-schemas";
import {
  SiteGrantError,
  endSiteGrantInTx,
  grantSiteInTx,
  listSiteGrantsToReviewInTx,
  restoreSiteGrantInTx,
  revokeSiteGrantInTx,
  revalidateSiteGrantChange,
  siteGrantsForTenantInTx,
  type SiteGrantReviewItem,
  type SiteGrantWriteResult,
} from "@/lib/site-grants-internal";
import { toARDateKey } from "@/lib/datetime-ar";
import type { ActionResult } from "@/lib/validation";

const ref = (a: PlatformActor): PlatformActorRef => ({ userId: a.userId, email: a.email, homeTenantId: a.homeTenantId });

const ERROR_COPY: Record<SiteGrantError["code"], string> = {
  tenant_not_found: "No encontramos ese consultorio. Volvé a la lista.",
  not_found: "No encontramos ese otorgamiento en este consultorio. Recargá y revisá.",
  stale: "Otro cambio se guardó antes. Recargá y revisá.",
  revoked: "Ese otorgamiento ya está revocado. Para volver a darle el Sitio, otorgalo de nuevo.",
  permanent: "Lo comprado y lo que el consultorio ya tenía no vencen: solo se pueden revocar.",
  invalid: "No se pudo guardar: revisá los datos.",
};

async function write(run: () => Promise<SiteGrantWriteResult>): Promise<ActionResult<{ changed: boolean; grantId: string }>> {
  let res: SiteGrantWriteResult;
  try {
    res = await run();
  } catch (e) {
    if (e instanceof SiteGrantError) return { ok: false, error: ERROR_COPY[e.code] };
    throw e;
  }
  if (res.changed) revalidateSiteGrantChange(res.slug);
  return { ok: true, data: { changed: res.changed, grantId: res.grantId } };
}

/** Otorgar: cortesía, compra registrada a mano (con monto) o bonificación. Repetir = sin cambios (una sola fila). */
export async function grantTenantSite(raw: unknown): Promise<ActionResult<{ changed: boolean; grantId: string }>> {
  const actor = await requirePlatformAdmin("billing.write");
  const parsed = parseGrantSite(raw);
  if (!parsed.ok) return parsed;
  const { tenantId, source, endsOn, amountCents, note } = parsed.data;
  const now = new Date();
  if (endsOn !== null && endsOn < toARDateKey(now)) {
    return { ok: false, error: "La fecha de fin no puede ser anterior a hoy.", fieldErrors: { endsOn: ["La fecha de fin no puede ser anterior a hoy."] } };
  }
  return write(() =>
    prismaService.$transaction((tx) =>
      grantSiteInTx(tx, {
        tenantId,
        source,
        endsAt: endsOn ? endsOnToEndsAt(endsOn) : null,
        endsReason: "MANUAL",
        amountCents,
        note,
        actor: ref(actor),
        now,
      })
    )
  );
}

/** Poner la fecha de fin (`endsOn`, último día AR en que sigue) o quitarla (`endsOn: null` = restaurar). */
export async function setTenantSiteGrantEnd(raw: unknown): Promise<ActionResult<{ changed: boolean; grantId: string }>> {
  const actor = await requirePlatformAdmin("billing.write");
  const parsed = parseSiteGrantEnd(raw);
  if (!parsed.ok) return parsed;
  const { tenantId, grantId, expectedUpdatedAt, endsOn } = parsed.data;
  const now = new Date();
  if (endsOn !== null && endsOn < toARDateKey(now)) {
    return { ok: false, error: "La fecha de fin no puede ser anterior a hoy.", fieldErrors: { endsOn: ["La fecha de fin no puede ser anterior a hoy."] } };
  }
  const expected = new Date(expectedUpdatedAt);
  return write(() =>
    prismaService.$transaction((tx) =>
      endsOn === null
        ? restoreSiteGrantInTx(tx, { tenantId, grantId, actor: ref(actor), expectedUpdatedAt: expected, now })
        : endSiteGrantInTx(tx, {
            tenantId,
            grantId,
            endsAt: endsOnToEndsAt(endsOn),
            reason: "MANUAL",
            actor: ref(actor),
            expectedUpdatedAt: expected,
            now,
          })
    )
  );
}

/** Revocar con motivo (reintegro, error). La fila queda como historia y el contenido del sitio no se toca. */
export async function revokeTenantSiteGrant(raw: unknown): Promise<ActionResult<{ changed: boolean; grantId: string }>> {
  const actor = await requirePlatformAdmin("billing.write");
  const parsed = parseSiteGrantRevoke(raw);
  if (!parsed.ok) return parsed;
  const { tenantId, grantId, expectedUpdatedAt, reason } = parsed.data;
  return write(() =>
    prismaService.$transaction((tx) =>
      revokeSiteGrantInTx(tx, { tenantId, grantId, reason, actor: ref(actor), expectedUpdatedAt: new Date(expectedUpdatedAt) })
    )
  );
}

/** La tarjeta: nivel y estado calculados hoy, más el historial (vivos, vencidos y revocados). */
export async function getTenantSiteGrants(tenantId: unknown): Promise<ActionResult<TenantSiteGrantsView>> {
  await requirePlatformAdmin("billing.read");
  if (typeof tenantId !== "string" || tenantId.trim() === "" || tenantId.length > 100) {
    return { ok: false, error: "Datos inválidos" };
  }
  const r = await prismaService.$transaction((tx) => siteGrantsForTenantInTx(tx, tenantId));
  if (!r) return { ok: false, error: ERROR_COPY.tenant_not_found };
  return {
    ok: true,
    data: {
      tenant: r.tenant,
      status: r.status,
      grants: r.grants.map((g) => ({
        id: g.id,
        source: g.source,
        startsAt: g.startsAt.toISOString(),
        endsOn: g.endsAt ? lastDayOfGrant(g.endsAt) : null,
        endsReason: g.endsReason,
        revokedAt: g.revokedAt?.toISOString() ?? null,
        revokedReason: g.revokedReason,
        amountCents: g.amountCents,
        note: g.note,
        grantedByUserId: g.grantedByUserId,
        revokedByUserId: g.revokedByUserId,
        updatedAt: g.updatedAt.toISOString(),
      })),
    },
  };
}

/** «Para revisar»: bonificaciones que hoy no cuentan y cortesías que vencen en 30 días (D-SIT-22). */
export async function listSiteGrantsToReview(): Promise<ActionResult<SiteGrantReviewItem[]>> {
  await requirePlatformAdmin("billing.read");
  const items = await prismaService.$transaction((tx) => listSiteGrantsToReviewInTx(tx));
  return { ok: true, data: items };
}

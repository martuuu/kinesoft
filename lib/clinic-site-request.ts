"use server";

/**
 * GA · SIT-S (corrida 6, W1b; SIT-D §7.2, D-SIT-13, C-SIT18, Q-9): «Pedir el Sitio» desde Configuración › «Sitio web».
 *
 * Antes de BIL (M43) el Sitio no se cobra online: el consultorio lo PIDE, se abre un ticket y Plataforma lo otorga a
 * mano (`lib/site-grants-internal.ts`, que además limpia el pedido). Esto no cobra ni otorga nada.
 *
 * Gate `tenant.sensitive` (C-SIT11). Soporte NUNCA (pedir algo que se paga no es «ayudar a configurar»; tampoco está en
 * `SUPPORT_WRITABLE_ACTIONS`): se corta explícito antes de todo.
 *
 * Idempotente («Pedir el Sitio» dos veces = un ticket, `[GA-SIT-S5]`): la fila de `TenantSite` se crea perezosa (ON
 * CONFLICT DO NOTHING) y se bloquea (FOR UPDATE) antes de mirar `requestedAt`; dos pedidos a la vez se serializan ahí y
 * el segundo devuelve el primero (`alreadySent`). Con el Sitio ya vigente (nivel calculado, C-SIT1) se rechaza.
 *
 * Una tx (`runWithRls`, `where: { tenantId }` a mano):
 *   1. el ticket: `createThreadInTx` con origen PLAN_CHANGE y tema SITE_REQUEST (handoff de SIT-K; el origen no cambia,
 *      C6-H1) y el asunto `ticketSubject("PLAN_CHANGE", base, "SITE_REQUEST")` («Pedido del Sitio · Pago único»);
 *   2. el pedido en `TenantSite` (`requested*` + `requestThreadId`) SIN tocar `updatedAt`: es el CAS del formulario del
 *      editor y el pedido se hace desde otra tarjeta (ver `lib/clinic-showcase-settings.ts`);
 *   3. audit `tenant.site.request` (forma de pago, estilo y el id del ticket; nunca el texto del mensaje).
 * Después del commit: el aviso a `PLATFORM_INBOX_EMAIL` (sin el texto, como Mensajes; `sendEmail` nunca tira) y
 * `/configuracion`. Sin mail al Titular (Q-9: llegan con BIL).
 *
 * Solo lectura: `withReadOnlyResult` (a diferencia de Mensajes, que va por `withAccountWritable`): un consultorio en
 * solo lectura por deuda primero regulariza; pedir algo que se paga no es la vía de contacto que necesita.
 */
import { revalidatePath } from "next/cache";
import { runWithRls } from "@/lib/rls";
import { ForbiddenError } from "@/lib/session";
import { requireTenantSensitive } from "@/lib/authz";
import { auditInTx } from "@/lib/audit";
import { withReadOnlyResult } from "@/lib/read-only-result";
import { rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { env, platformInboxEmail, tenantAccessEnforcement } from "@/lib/env";
import { sendEmail } from "@/lib/email";
import "@/lib/email/log";
import { supportMessagePlatformEmail } from "@/lib/email/templates-support";
import { logger } from "@/lib/logger";
import { SupportThreadError, createThreadInTx, ticketSubject } from "@/lib/support-threads-internal";
import { TICKET_TOPIC_LABEL } from "@/lib/support-ticket-sources";
import { TENANT_ACCESS_SELECT, effectiveMode, publicSurfacesOpen, tenantAccessFor } from "@/lib/tenant-access";
import { siteTierFor } from "@/lib/site-tier";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { toARDateKey } from "@/lib/datetime-ar";
import {
  SITE_REQUEST_PAYMENT_LABEL,
  SITE_SETTINGS_COPY,
  SiteRequestInput,
  siteAnnualBonusOf,
  type SiteRequestResult,
  type SiteRequestValues,
} from "@/lib/clinic-site-settings-schemas";
import type { ActionResult } from "@/lib/validation";

const FORBIDDEN =
  "El sitio web lo maneja el titular, o un administrador o profesional con permiso de «Configuración». Secretaría y Facturación no tienen acceso.";

/** Tope de pedidos por consultorio: frena un doble clic que se escapó o un script, no a una persona. */
const REQUEST_LIMIT = { limit: 5, windowMs: 60 * 60_000 } as const;

const TEMPLATE_LABEL: Record<string, string> = { CALIDA: "Cálida", PRECISA: "Precisa", EDITORIAL: "Editorial" };

/** Pide el Sitio (o lo devuelve si ya estaba pedido). */
export async function requestSiteUpgrade(input: SiteRequestValues): Promise<ActionResult<SiteRequestResult>> {
  return withReadOnlyResult(async () => {
    let actor;
    try {
      actor = await requireTenantSensitive(FORBIDDEN);
    } catch (e) {
      if (e instanceof ForbiddenError) return { ok: false as const, error: e.message };
      throw e;
    }
    if (actor.support) return { ok: false as const, error: SITE_SETTINGS_COPY.requestSupport };

    const parsed = SiteRequestInput.safeParse(input);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(parsed.error.flatten().fieldErrors)) if (v) fieldErrors[k] = v;
      const first = Object.values(fieldErrors)[0]?.[0];
      return { ok: false as const, error: first ?? SITE_SETTINGS_COPY.invalid, fieldErrors };
    }
    const v = parsed.data;
    const rl = await rateLimit(`site:request:${actor.tenantId}`, REQUEST_LIMIT);
    if (!rl.ok) return { ok: false as const, error: rateLimitedMessage(rl.retryAfterMs) };

    const tenantId = actor.tenantId;
    const userId = actor.userId;
    const now = new Date();
    // Fuera de la tx de RLS: cache global de la oferta, nunca tira (respaldo «lista» = sin bonificación anual).
    const offer = await getPublicOffer();

    let r:
      | { kind: "not-found" }
      | { kind: "has-site" }
      | { kind: "no-annual" }
      | { kind: "done"; result: SiteRequestResult; subject: string };
    try {
      r = await runWithRls(tenantId, async (tx) => {
        const t = await tx.tenant.findFirst({ where: { id: tenantId }, select: { ...TENANT_ACCESS_SELECT, saasPlan: true } });
        if (!t) return { kind: "not-found" as const };
        const grants = await tx.tenantSiteGrant.findMany({
          where: { tenantId },
          select: { source: true, startsAt: true, endsAt: true, revokedAt: true },
        });
        const current = publicSurfacesOpen(effectiveMode(tenantAccessFor(t, now).mode, tenantAccessEnforcement()));
        if (siteTierFor(grants, now, { saasPlan: t.saasPlan, subscriptionCurrent: current }) === "SITIO") {
          return { kind: "has-site" as const };
        }

        await tx.tenantSite.createMany({ data: [{ tenantId }], skipDuplicates: true });
        const rows = await tx.$queryRaw<{ requestedAt: Date | null; requestThreadId: string | null; updatedAt: Date }[]>`
          SELECT "requestedAt", "requestThreadId", "updatedAt" FROM "TenantSite" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
        const cur = rows[0];
        if (!cur) return { kind: "not-found" as const };
        // C6-ZA-2 (`[GA-C6-ZF-2]`): el pedido vigente es el que tiene su ticket ABIERTO. Si Plataforma lo cerró sin otorgar
        // (o el hilo no existe), el pedido está vencido y se abre uno nuevo; antes quedaba «Pedido enviado» para siempre.
        // Se mira con la fila de `TenantSite` bloqueada: dos pedidos a la vez siguen dando un solo ticket.
        const thread = cur.requestedAt && cur.requestThreadId
          ? await tx.supportThread.findFirst({ where: { id: cur.requestThreadId, tenantId }, select: { status: true } })
          : null;
        if (cur.requestedAt && thread?.status === "OPEN") {
          return {
            kind: "done" as const,
            subject: "",
            result: { requestedAt: cur.requestedAt.toISOString(), threadId: cur.requestThreadId, alreadySent: true },
          };
        }

        // C6-ZA-4 (`[GA-C6-ZF-4]`): «Bonificado con el pago anual» solo si la oferta rige hoy para este plan (el panel ya
        // no ofrece la opción; esto frena un cliente viejo o armado a mano).
        if (v.payment === "ANNUAL" && !siteAnnualBonusOf(offer, t.saasPlan, toARDateKey(now))) {
          return { kind: "no-annual" as const };
        }
        const template = v.template ?? null;
        const subject = ticketSubject("PLAN_CHANGE", SITE_REQUEST_PAYMENT_LABEL[v.payment], "SITE_REQUEST");
        const body = [
          "Quiero el Sitio para mi consultorio.",
          `Forma de pago: ${SITE_REQUEST_PAYMENT_LABEL[v.payment]}.`,
          template ? `Estilo: ${TEMPLATE_LABEL[template] ?? template}.` : null,
          v.message ? `\n${v.message}` : null,
        ]
          .filter((x): x is string => x !== null)
          .join("\n");
        const { threadId } = await createThreadInTx(tx, {
          tenantId,
          userId,
          subject,
          body,
          now,
          source: "PLAN_CHANGE",
          topic: "SITE_REQUEST",
        });
        await tx.tenantSite.update({
          where: { tenantId },
          data: {
            requestedAt: now,
            requestedPayment: v.payment,
            requestedTemplate: template,
            requestedByUserId: userId,
            requestThreadId: threadId,
            // No es un guardado del editor: su sello no se mueve (ver la cabecera).
            updatedAt: cur.updatedAt,
          },
          select: { tenantId: true },
        });
        await auditInTx(tx, {
          tenantId,
          actorId: userId,
          action: "tenant.site.request",
          entity: "TenantSite",
          entityId: tenantId,
          payload: { payment: v.payment, template, threadId },
        });
        return { kind: "done" as const, subject, result: { requestedAt: now.toISOString(), threadId, alreadySent: false } };
      });
    } catch (e) {
      if (e instanceof SupportThreadError) return { ok: false as const, error: e.copy };
      throw e;
    }

    if (r.kind === "not-found") return { ok: false as const, error: SITE_SETTINGS_COPY.notFound };
    if (r.kind === "has-site") return { ok: false as const, error: SITE_SETTINGS_COPY.requestAlreadySite };
    if (r.kind === "no-annual") return { ok: false as const, error: SITE_SETTINGS_COPY.requestNoAnnual, fieldErrors: { payment: [SITE_SETTINGS_COPY.requestNoAnnual] } };
    if (!r.result.alreadySent && r.result.threadId) {
      revalidatePath("/configuracion");
      await notifyPlatform(actor.tenantId, actor.userId, actor.tenantName, r.result.threadId, r.subject);
    }
    return { ok: true as const, data: r.result };
  });
}

/** Aviso a Plataforma (sin el texto). Sin `PLATFORM_INBOX_EMAIL` no sale: el ticket queda en la bandeja igual. */
async function notifyPlatform(tenantId: string, userId: string, tenantName: string, threadId: string, subject: string) {
  const to = platformInboxEmail();
  if (!to) {
    logger.info("support.notify_skipped", { reason: "no_inbox_email", threadId });
    return;
  }
  await sendEmail({
    kind: "support_message_platform",
    to,
    tenantId,
    entity: "SupportThread",
    entityId: threadId,
    actorId: userId,
    ...supportMessagePlatformEmail({
      tenantName,
      subject,
      isReply: false,
      url: `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/plataforma/mensajes/${encodeURIComponent(threadId)}`,
      sourceLabel: TICKET_TOPIC_LABEL.SITE_REQUEST,
    }),
  });
}

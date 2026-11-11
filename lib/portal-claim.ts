import "server-only";
/**
 * [PP · CLAIM-TRN] Consumo de la prueba de reclamo `ks_claim` al iniciar sesión en el portal (plan §33, C-PP3, R1).
 *
 * Quién lo llama: los tres ingresos del portal, DESPUÉS de abrir la sesión y con el email ya verificado:
 *   - `/auth/callback` (Google y Facebook) y `/auth/confirm` (link mágico): handoff PP-CLAIM-TRN → integrador;
 *   - el verify del código (OTP, `lib/portal-auth*.ts`).
 * Orden recomendado: este reclamo ANTES de `linkPortalPatientsOnSignIn` (el vínculo por email, PD-15). Da igual para el
 * resultado (si PD-15 vinculó primero, el reclamo ve la ficha ya suya y responde `already` sin escribir), pero así el
 * pedido de vínculo (R1) queda atado al turno de la prueba.
 *
 * Reglas de la cookie (PP-W1-FIX M3):
 *   - se consume SOLO si el `next` es el portal (`isPortalSignInNext`: `/portal…`, no `/portal/vincular…`). El staff
 *     que entra al dashboard en el mismo navegador no la gasta ni la usa;
 *   - con `next` al portal se borra SIEMPRE, vincule o no: una prueba se usa una vez (un reintento con otra cuenta en
 *     el mismo dispositivo no vuelve a intentar);
 *   - el borrado va por `cookies()` de `next/headers` (Route Handler o Server Action: Next lo suma a la respuesta,
 *     también a un `NextResponse.redirect`). Los route handlers pueden además repetirlo en su respuesta con
 *     `res.cookies.set(PORTAL_CLAIM_COOKIE, "", portalClaimClearCookieOptions())`, que es idempotente.
 *
 * Nunca tira: un reclamo que falla no puede dejar sin entrar (mismo contrato que `linkPortalPatientsOnSignIn`).
 */
import { cookies } from "next/headers";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { PORTAL_CLAIM_COOKIE, portalClaimClearCookieOptions } from "@/lib/portal-claim-token";
import {
  claimSelfCreatedPatientCas,
  isPortalSignInNext,
  type LinkUser,
  type PortalClaimResult,
} from "@/lib/portal-link-internal";

export {
  PORTAL_CLAIM_REFUSED_MESSAGE,
  portalLinkRequestedMessage,
  type PortalClaimResult,
} from "@/lib/portal-link-internal";

/**
 * `null` = no hubo reclamo (destino fuera del portal o sin cookie). Si no, el resultado de C-PP3 para que el ingreso
 * muestre «Le pedimos a <Consultorio> que te vincule» (`requested`) o «Pedile al consultorio que te invite» (`refused`).
 */
export async function consumePortalClaimOnSignIn(user: LinkUser, next: string): Promise<PortalClaimResult | null> {
  if (!isPortalSignInNext(next)) return null;
  let value: string | undefined;
  try {
    const jar = cookies();
    value = jar.get(PORTAL_CLAIM_COOKIE)?.value;
    if (!value) return null;
    jar.set(PORTAL_CLAIM_COOKIE, "", portalClaimClearCookieOptions());
  } catch {
    // Fuera de un request (script, test sin Next): no hay cookie que consumir.
    return null;
  }
  try {
    return await claimSelfCreatedPatientCas(user, { kind: "cookie", value });
  } catch (err) {
    logger.warn("portal.claim.failed", { error: err instanceof Error ? err.name : "unknown" });
    return { status: "refused" };
  }
}

/**
 * R1, del lado del paciente: los pedidos de vínculo PENDING de la cuenta, para que el hub muestre «Le pedimos a
 * <Consultorio> que te vincule» también en los ingresos siguientes (el resultado del reclamo se ve una sola vez).
 * Solo el nombre y el slug del consultorio; nunca la ficha ni el turno.
 */
export async function listPendingPortalLinkRequests(
  userId: string,
): Promise<Array<{ tenantSlug: string; tenantName: string; createdAt: Date }>> {
  const rows = await prisma.portalLinkRequest.findMany({
    where: { userId, status: "PENDING" },
    select: { createdAt: true, tenant: { select: { slug: true, name: true } } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return rows.map((r) => ({ tenantSlug: r.tenant.slug, tenantName: r.tenant.name, createdAt: r.createdAt }));
}

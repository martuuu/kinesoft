import { NextResponse } from "next/server";
// Sin sesión ni Actor (es para quien todavía no tiene cuenta): canal service, solo LECTURA del turno.
import { prismaService as prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { portalSignIn } from "@/lib/portal-paths";
import {
  PORTAL_CLAIM_COOKIE,
  makePortalClaimCookie,
  portalClaimCookieOptions,
  portalClaimCookieTtlS,
  verifyPortalClaimMailToken,
} from "@/lib/portal-claim-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * [PP · CLAIM-TRN] `GET /portal/reclamar?t=<token del mail>` (`portalClaimEntry`, PP-W1-FIX M4; C-PP3).
 *
 * El CTA «Creá tu cuenta» del mail de confirmación del turnero trae el token de reclamo (dominio `mail`, ≤ 7 días y
 * ≤ el turno). Esta ruta lo CANJEA por la cookie `ks_claim` (dominio `cookie`, ≤ 2 h y ≤ el turno) y manda al ingreso del portal sin
 * el token: así no queda en la barra, el historial ni un Referer, ni viaja por todo el ingreso (OTP, Google). El reclamo
 * en sí (las demás condiciones de C-PP3) lo hace el ingreso con la cookie (`consumePortalClaimOnSignIn`).
 *
 * Reglas:
 *   - NUNCA escribe en la base ni vincula: los escáneres de links de los clientes de mail (Outlook, Gmail) hacen GET de
 *     todo link antes que la persona; solo dejan una cookie en su propio navegador. Lo único que lee es el turno, para
 *     que la regla «≤ scheduledFor» use el horario ACTUAL (un turno reprogramado a antes acorta el plazo);
 *   - el turno se lee con `where { id, tenantId }` (el `bookingId` del token no tiene por qué ser de ese consultorio
 *     si la clave se filtrara; B-6) y tiene que ser de la ficha del token;
 *   - 303 a `portalSignIn()` en las dos ramas (token bueno o malo: al usuario no se le dice cuál), con
 *     `Cache-Control: private, no-store` y `noindex` (el `Referrer-Policy: no-referrer` lo pone `next.config.mjs`,
 *     `tokenRedirectReferrerPaths`: si la route lo mandara, Next lo agrega después del global y salen dos; hallazgo 150);
 *   - el motivo de un token rechazado va solo al log, con ids (C-PP6), nunca el token.
 * El middleware no la gatea (no hay corte por sesión en `middleware.ts`; verificado por CLAIM-TRN, hallazgo 58).
 */
const HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const res = NextResponse.redirect(new URL(portalSignIn(), url.origin), 303);
  for (const [k, v] of Object.entries(HEADERS)) res.headers.set(k, v);

  const token = url.searchParams.get("t");
  const pre = verifyPortalClaimMailToken(token);
  if (!pre.ok) {
    logger.warn("portal.claim.entry_refused", { reason: pre.reason });
    return res;
  }
  const { tenantId, patientId, bookingId } = pre.claims;
  let booking: { scheduledFor: Date; patientId: string | null } | null = null;
  try {
    booking = await prisma.booking.findFirst({
      where: { id: bookingId, tenantId },
      select: { scheduledFor: true, patientId: true },
    });
  } catch (err) {
    // Base caída: sin cookie (fail closed); el ingreso sigue igual.
    logger.warn("portal.claim.entry_failed", { tenantId, bookingId, error: err instanceof Error ? err.name : "unknown" });
    return res;
  }
  if (!booking || booking.patientId !== patientId) {
    logger.warn("portal.claim.entry_refused", { tenantId, bookingId, reason: "booking_mismatch" });
    return res;
  }
  const again = verifyPortalClaimMailToken(token, { bookingScheduledFor: booking.scheduledFor });
  if (!again.ok) {
    logger.warn("portal.claim.entry_refused", { tenantId, bookingId, reason: again.reason });
    return res;
  }
  // Fixer de PP-W2: la cookie vive `min(2 h, hasta el turno)` (firma y `maxAge`): pasado el turno no prueba nada.
  const now = Date.now();
  const ttl = portalClaimCookieTtlS(booking.scheduledFor, now);
  if (ttl <= 0) return res;
  res.cookies.set(
    PORTAL_CLAIM_COOKIE,
    makePortalClaimCookie({ tenantId, patientId, bookingId, now, notAfter: booking.scheduledFor }),
    portalClaimCookieOptions(ttl),
  );
  return res;
}

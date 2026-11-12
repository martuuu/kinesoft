import { logger } from "@/lib/logger";
import {
  BOOKING_MANAGE_RESPONSE_HEADERS,
  bookingManageSetCookieHeader,
  makeBookingManageCookie,
  verifyBookingManageToken,
} from "@/lib/booking-manage-token";
import { bookingManage } from "@/lib/portal-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * [PP-UI-RSC] `GET /booking/<id>/gestionar/canje?t=<link>` · canje del link de gestión del invitado por la cookie
 * (plan §33 C-PP4, literal: «valida la firma sin tocar la base, deja cookie httpOnly/Secure/Lax con `Path=/booking/<id>`
 * ≤ 1 h y responde 303 sin `t`; nunca escribe en un GET; `Referrer-Policy: no-referrer` y `noindex`»).
 *
 * Llega acá desde `GET /booking/<id>/gestionar?t=` (la page redirige; con el handoff H-RSC-UI-1 el middleware lo
 * reescribe y el 303 sale de ese mismo GET). Ver `bookingManageExchange` para por qué no es la page.
 *
 *   - `verifyBookingManageToken(t, { expectedBookingId: id })`: firma (dominio `link`: una cookie o un token `.ics` no
 *     canjean), forma, que sea de ESTE turno y que no haya vencido. Sin base: un link viejo (turno reprogramado) también
 *     canjea, y es la page la que compara el horario con la fila y dice «Este link ya no sirve» (con el contacto del
 *     consultorio, porque la cookie prueba de qué consultorio es).
 *   - Cookie `ks_bm` = `makeBookingManageCookie({ …, notAfter: claims.exp })`: nunca vive más que el link que la canjeó.
 *   - Token malo, vencido o de otro turno → el mismo 303 SIN cookie (la page muestra la pantalla genérica). Una cookie
 *     buena de antes no se borra: el link malo no prueba nada en contra.
 *   - 303 con `Location` relativo (`/booking/<id>/gestionar`, sin `t`): el token sale de la barra, del historial y de
 *     cualquier Referer siguiente. Headers de `BOOKING_MANAGE_RESPONSE_HEADERS` (noindex, no-store); el no-referrer lo
 *     pone `next.config.mjs` (`bookingManageReferrerPaths`) para que salga UN solo valor.
 *   - Los escáneres de links de los clientes de mail hacen GET de todo link: acá solo se llevan una cookie en su propio
 *     navegador; nada se escribe ni se consume.
 *   - Log: solo el id del turno y el motivo (C-PP6), nunca el token.
 */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(req: Request, { params }: { params: { id: string } }): Promise<Response> {
  const id = params.id;
  if (!ID_RE.test(id ?? "")) {
    return new Response("Not found", {
      status: 404,
      headers: { ...BOOKING_MANAGE_RESPONSE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const headers = new Headers({ ...BOOKING_MANAGE_RESPONSE_HEADERS, Location: bookingManage(id) });

  const t = new URL(req.url).searchParams.get("t");
  const v = verifyBookingManageToken(t, { expectedBookingId: id });
  if (v.status === "ok") {
    const { claims } = v;
    const cookie = makeBookingManageCookie({
      bookingId: claims.bookingId,
      patientId: claims.patientId,
      tenantId: claims.tenantId,
      scheduledFor: new Date(claims.scheduledForMs),
      notAfter: claims.exp,
    });
    if (cookie) headers.append("Set-Cookie", bookingManageSetCookieHeader(id, cookie.value, cookie.maxAge));
  } else {
    logger.info("booking.manage.exchange_refused", { bookingId: id, reason: t ? v.status : "missing" });
  }
  return new Response(null, { status: 303, headers });
}

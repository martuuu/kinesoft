"use server";

/**
 * CF6c · SUP-PUB (W2) · el POST de `/privacidad/confirmar` (ADR-054; C-SUP2, rama `EMAIL_LINK`, la parte pública).
 *
 * C-SUP2 (literal): «`GET /privacidad/confirmar?r=<id>&t=<token>` no escribe: muestra «Confirmo que quiero suprimir mi
 * cuenta y mis datos». El POST compara con `timingSafeEqual`, suma `confirmAttempts` (10 → `CLOSED/not_confirmed`) y hace
 * CAS `AWAITING → CONFIRMED` limpiando `confirmTokenHash`. La respuesta es idéntica para token inválido, vencido o ya
 * usado. La ruta lleva `Referrer-Policy: no-referrer` y `noindex`.»
 *
 * Superficie pública sin Actor (no hay sesión: quien confirma es el dueño de la CASILLA, no de una sesión): por eso no
 * hay `getActor` / `getPortalUser`. La identidad la prueba el token del mail, y el canje lo hace ENTERO el núcleo de
 * SUP-TOK (`redeemErasureConfirmation`, `lib/patient-erasure-confirm-internal.ts`: `FOR UPDATE`, `timingSafeEqual`, el
 * contador y el CAS con `updateMany`, SUP-MIG-H1). Acá no se reimplementa nada de eso; esta action solo:
 *  1. limita por IP (molde `app/invite/[token]/accept-action.ts:62`, 10 cada 10 min): el token tiene 256 bits, así que
 *     es contención de carga sobre el canal service más que de adivinanza (el tope por pedido es el contador de 10 del
 *     núcleo). Va PRIMERO: un POST cortado por el cupo no llega a la base ni suma el intento. La IP va hasheada en la
 *     clave (como `lib/leads.ts`), nunca en logs;
 *  2. valida con zod `.strict()`: el endpoint recibe lo que el atacante mande (Next expone el export como POST), no lo
 *     que dice el tipo. Claves de más o tipos raros → la respuesta genérica;
 *  3. vuelve a validar la FORMA con `parseErasureConfirmParams` (la misma del GET) y canjea.
 *
 * Respuestas (C-SUP2): `confirmed` si ESTE canje hizo el CAS; `invalid` (el MISMO objeto) para todo lo demás que dependa
 * del link: inválido, vencido, ya usado, de otro pedido, inexistente, pedido cerrado o forma rara. `retry` NO dice nada
 * del link: es el cupo por IP o un error de la base (el núcleo propaga los throws: una fila tomada más del
 * `lock_timeout`, la base caída). Ese caso nunca se muestra como «link inválido», porque el link sigue sirviendo y la
 * persona lo descartaría. Nunca tira: un throw en una action de superficie liviana llega al error boundary.
 *
 * Sin PHI en logs: el núcleo loguea `requestId` + motivo (enum); acá solo el código de error de la base.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { clientIp } from "@/lib/client-ip";
import { hashKeyPart, rateLimit, rateLimitedMessage } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import {
  ERASURE_CONFIRM_PUBLIC_COPY,
  parseErasureConfirmParams,
  redeemErasureConfirmation,
} from "@/lib/patient-erasure-confirm-internal";

/** Molde `invite:accept` (10 cada 10 min por IP). Un humano confirma una vez; el reintento de red entra holgado. */
const CONFIRM_IP_LIMIT = { limit: 10, windowMs: 600_000 } as const;

/** El largo de `r` y `t` válidos es 1..64 y 43 (`parseErasureConfirmParams`); el tope de zod solo corta basura enorme. */
const ConfirmInput = z.object({ r: z.string().max(128), t: z.string().max(128) }).strict();

const INVALID = { status: "invalid", message: ERASURE_CONFIRM_PUBLIC_COPY.invalid } as const;
const CONFIRMED = { status: "confirmed", message: ERASURE_CONFIRM_PUBLIC_COPY.confirmed } as const;
const RETRY_COPY = "No pudimos registrar tu confirmación. Probá de nuevo en un momento: el link sigue sirviendo.";

/** Sin `export` (un `"use server"` exporta solo funciones async): el form lo deduce de `typeof confirmErasure`. */
type ConfirmErasureResult = typeof INVALID | typeof CONFIRMED | { status: "retry"; message: string };

function callerIp(): string {
  try {
    return clientIp(headers());
  } catch {
    // Fuera de un request (no debería pasar en una server action): un solo bucket, que limita igual.
    return "unknown";
  }
}

/**
 * «Confirmo que quiero suprimir mi cuenta y mis datos» (el form de la página). Recibe `r` (id del pedido) y `t` (token)
 * tal como vinieron en la URL del mail; nunca tira.
 */
export async function confirmErasure(input: { r: string; t: string }): Promise<ConfirmErasureResult> {
  const rl = await rateLimit(`privacy:confirm:ip:${hashKeyPart(callerIp())}`, CONFIRM_IP_LIMIT);
  if (!rl.ok) return { status: "retry", message: rateLimitedMessage(rl.retryAfterMs) };

  const parsed = ConfirmInput.safeParse(input);
  if (!parsed.success) return INVALID;
  const params = parseErasureConfirmParams(parsed.data);
  if (!params) return INVALID;

  try {
    const { confirmed } = await redeemErasureConfirmation(params);
    return confirmed ? CONFIRMED : INVALID;
  } catch (err) {
    // Solo códigos (P2010 / 55P03…): el mensaje de Prisma puede citar valores de la fila.
    const e = (err && typeof err === "object" ? err : {}) as { code?: unknown; meta?: { code?: unknown } };
    logger.error("privacy.erasure.confirm_failed", {
      requestId: params.requestId,
      code: typeof e.code === "string" ? e.code : undefined,
      dbCode: typeof e.meta?.code === "string" ? e.meta.code : undefined,
    });
    return { status: "retry", message: RETRY_COPY };
  }
}

import "server-only";
/**
 * PP-UI-AUTH (W4, PP0-c): la invitación VENCIDA también lleva la marca del consultorio que la mandó.
 *
 * `readPortalInviteToken` devuelve null para un token vencido (correcto: no autoriza nada). Pero el prototipo muestra
 * «Esta invitación ya venció» con el logo y el nombre del consultorio y su WhatsApp para pedir otra: sin el
 * consultorio, la persona no sabe a quién pedírsela. Acá se lee el `x` (vencimiento) del payload SIN confiar en él y se
 * vuelve a llamar al lector real con el reloj puesto 1 s antes de ese vencimiento: la FIRMA se verifica igual
 * (`timingSafeEqual` sobre el payload completo), así que un token alterado sigue dando null. Lo que se obtiene solo se
 * usa para pintar la marca pública del consultorio (`loadPortalClinicContext`); nunca para vincular ni para leer la
 * ficha (eso exige el token vigente: `readPortalInviteToken` sin trucos, en la action).
 */
import { readPortalInviteToken, type PortalInviteClaims } from "@/lib/portal-invite-token";

export function readExpiredInviteClaims(token: string | null, nowMs = Date.now()): PortalInviteClaims | null {
  if (!token || token.length > 1024) return null;
  const payload = token.split(".")[0];
  let x: unknown;
  try {
    x = (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { x?: unknown }).x;
  } catch {
    return null;
  }
  if (typeof x !== "number" || !Number.isInteger(x) || x * 1000 > nowMs) return null; // no venció: no es este caso
  return readPortalInviteToken(token, x * 1000 - 1000);
}

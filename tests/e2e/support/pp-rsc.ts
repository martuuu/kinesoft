import { createHmac } from "node:crypto";

/**
 * [PP-UI-RSC] El link de gestión del invitado tal como sale en el mail de confirmación y en el resultado del turnero
 * (`bookingManageLinkPath(id, signBookingManageToken(...))`, PP-K-TOK), firmado con la clave del server del E2E
 * (`SUPABASE_SERVICE_ROLE_KEY = "e2e-service-key"`, `start-server.mjs`).
 *
 * Por qué una copia y no el módulo real: `lib/booking-manage-token.ts` importa `server-only` (tira fuera de un server de
 * React) y `lib/env` (valida todo el entorno al importarse), y el runner de Playwright no es ninguno de los dos. El
 * GoTrue falso no manda mails y `EMAIL_TRANSPORT=log` no los guarda: este es el link que el mail traería. La paridad con
 * el módulo real (mismo token byte a byte) la fija `tests/unit/pp-ui-rsc-e2e-link.test.ts` `[PP-UI-RSC-U1]`; si
 * cambia la forma del token, ese test se pone rojo antes que el E2E. Molde: `inviteToken` de `pp-ui-auth.spec.ts`.
 */
export const E2E_SERVICE_KEY = "e2e-service-key";

export function e2eManageLink(
  o: { bookingId: string; patientId: string; tenantId: string; scheduledFor: Date; now?: number },
  serviceKey: string = E2E_SERVICE_KEY,
): string {
  const key = createHmac("sha256", serviceKey).update("kinesoft:booking-manage:v1").digest();
  const s = o.scheduledFor.getTime();
  const nowS = Math.floor((o.now ?? Date.now()) / 1000);
  // `x = min(s + 24 h, ahora + 90 d)` (C-PP4).
  const x = Math.min(Math.floor(s / 1000) + 24 * 3600, nowS + 90 * 24 * 3600);
  const payload = Buffer.from(JSON.stringify({ b: o.bookingId, p: o.patientId, t: o.tenantId, s, x })).toString("base64url");
  const mac = createHmac("sha256", key).update(`link\0${payload}`).digest("base64url");
  return `/booking/${o.bookingId}/gestionar?t=${payload}.${mac}`;
}

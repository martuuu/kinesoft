import "server-only";
/**
 * GA SET-3A · efectos compartidos de la seguridad de la cuenta: los mails de C-SET20, la escritura de la contraseña con
 * la rama de [S28], el cierre de sesiones después de cambiarla (C-SET14.7/.8, con el corte EN EL ACTO de M42b) y el
 * borrado de las cookies propias.
 *
 * Por qué un módulo aparte: lo usan DOS archivos `"use server"` (`lib/account-security.ts` y
 * `updatePasswordWithRecoverySession` de `lib/auth.ts`, C-SET14.9). Un helper exportado desde un `"use server"` sería una
 * action más que cualquiera puede llamar con argumentos propios (p. ej. «mandá el aviso de contraseña a este email»):
 * acá vive con `server-only` y solo lo llaman las actions, que ya verificaron la sesión.
 *
 * El núcleo (eventos, corte, token, libro) es `lib/account-security-internal.ts` (SET-3K): este módulo no escribe
 * ninguna fila propia; solo ordena y manda mails. Nada de acá loguea un email ni una contraseña.
 */
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (cada emisor de mails lo importa: ver lib/email/log.ts).
import "@/lib/email/log";
import { passwordChangedEmail } from "@/lib/email/templates-account";
import type { EmailKind, RenderedEmail } from "@/lib/email/types";
import { authAdmin } from "@/lib/identity/auth-admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SUPABASE_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { IDLE_COOKIE } from "@/lib/idle-logout";
import { clearActiveTenantCookie } from "@/lib/tenant-choice";
import { clearTwoFactorCookies } from "@/lib/two-factor-cookie";
import { RECOVERY_COOKIE } from "@/lib/recovery-cookie";
import { closeAllSessions, closeOtherSessions, recordPasswordChanged } from "@/lib/account-security-internal";
import type { PasswordChangeVia } from "@/lib/account-security-types";

export function accountAppUrl(path: string): string {
  return `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}${path}`;
}

/**
 * C-SET20: todo mail de la cuenta. `tenantId: null`, `entity: "UserProfile"`, `entityId` = el usuario. `sendEmail` no
 * tira; el try es por las dudas (el mail va DESPUÉS del efecto y nunca lo deshace). El log no lleva el destinatario.
 */
export async function sendAccountMail(kind: EmailKind, to: string, mail: RenderedEmail, userId: string): Promise<void> {
  try {
    const r = await sendEmail({ ...mail, kind, to, tenantId: null, entity: "UserProfile", entityId: userId, actorId: userId });
    if (!r.ok && !r.skipped) logger.warn("account.email_not_sent", { kind, userId, transport: r.transport, reason: r.reason });
  } catch (e) {
    logger.error("account.email_failed", { kind, userId, name: e instanceof Error ? e.name : typeof e });
  }
}

export type PasswordWrite =
  | { ok: true; via: "session" | "admin" }
  | { ok: false; code: string | null };

/**
 * C-SET14.6: la clave nueva con el cliente de la SESIÓN (`updateUser`, [S22]). Si GoTrue responde `insufficient_aal`
 * (cuenta con app de autenticación y sesión que pasó la 2FA por email, [S28]), por el puerto: `updateUserById(id,
 * { password })`, que en GoTrue cierra TODAS las sesiones (el caller corta todo y vuelve al login). Se chequea el
 * `{ error }` (supabase-js no tira). Nunca loguea el mensaje crudo de GoTrue (puede repetir datos de la cuenta).
 */
export async function writeOwnPassword(userId: string, password: string): Promise<PasswordWrite> {
  let code: string | null = null;
  try {
    const { error } = await getSupabaseServerClient().auth.updateUser({ password });
    if (!error) return { ok: true, via: "session" };
    code = typeof (error as { code?: unknown }).code === "string" ? ((error as { code: string }).code) : null;
    if (code !== "insufficient_aal") {
      logger.warn("account.password.update_failed", { userId, code, status: error.status ?? null });
      return { ok: false, code };
    }
  } catch (e) {
    logger.warn("account.password.update_threw", { userId, name: e instanceof Error ? e.name : typeof e });
    return { ok: false, code: null };
  }
  const admin = await authAdmin().updateUserById(userId, { password });
  if (!admin.ok) {
    logger.warn("account.password.admin_update_failed", { userId, code: admin.code });
    return { ok: false, code: admin.code };
  }
  return { ok: true, via: "admin" };
}

/**
 * C-SET17.10 / el camino de [S28]: borra las cookies propias de la sesión (`sb-*` con las mismas opciones con que se
 * escriben, la de inactividad, el consultorio elegido, las pruebas de 2FA y la de recovery). Molde de
 * `/api/auth/sign-out`. Nunca tira (fuera de una action `cookies().set` puede tirar).
 */
export function clearOwnSessionCookies(): void {
  try {
    const jar = cookies();
    const { path, httpOnly, secure, sameSite } = SUPABASE_COOKIE_OPTIONS;
    for (const c of jar.getAll()) {
      if (c.name.startsWith("sb-")) jar.set(c.name, "", { path, httpOnly, secure, sameSite, maxAge: 0 });
    }
    jar.set(IDLE_COOKIE, "", { path: "/", sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 0 });
    jar.delete(RECOVERY_COOKIE);
  } catch (e) {
    logger.warn("account.cookies.clear_failed", { name: e instanceof Error ? e.name : typeof e });
  }
  clearActiveTenantCookie();
  clearTwoFactorCookies();
}

export type PasswordChangeFinish = { sessionKept: boolean; othersClosed: boolean };

/**
 * Después de que la clave cambió (C-SET14.7/.8, .9): las otras sesiones, el evento y el mail, en ese orden. Nada de
 * esto deshace el cambio ni tira.
 *  - Escrita por la sesión: `closeOtherSessions` (GoTrue revoca las otras [S23], esta se renueva con el mismo
 *    `session_id` y el corte de M42b deja afuera todo token anterior EN EL ACTO). Si no se pudo renovar esta sesión,
 *    el núcleo corta todo (`currentKept: false`) y acá se borran las cookies: vuelve al login.
 *  - Escrita por el puerto ([S28]): GoTrue ya cerró todas; `closeAllSessions` estampa el corte global (y revoca por
 *    las dudas con el token de esta sesión) y se borran las cookies. `via` del evento = `"admin"`.
 */
export async function finishPasswordChange(p: {
  userId: string;
  email: string;
  via: Exclude<PasswordChangeVia, "admin">;
  wroteVia: "session" | "admin";
  accessToken: string | null;
}): Promise<PasswordChangeFinish> {
  let out: PasswordChangeFinish;
  if (p.wroteVia === "session") {
    const closed = await closeOtherSessions({ userId: p.userId, via: "password_change" });
    if (!closed.othersClosed) logger.warn("account.password.others_not_closed", { userId: p.userId });
    // C7-ZA-2: sin el sello del corte (`cutoff: null`) no se puede decir que las otras quedaron afuera.
    out = { sessionKept: closed.currentKept, othersClosed: closed.othersClosed && closed.cutoff !== null };
  } else {
    const all = await closeAllSessions({ userId: p.userId, via: "password_change", accessToken: p.accessToken });
    // [S28]: el cambio por el puerto ya revocó todas las sesiones en GoTrue; el corte global las deja afuera en el acto.
    out = { sessionKept: false, othersClosed: all.cutoff !== null };
  }
  if (!out.sessionKept) clearOwnSessionCookies();
  await recordPasswordChanged({ userId: p.userId, via: p.wroteVia === "admin" ? "admin" : p.via, othersClosed: out.othersClosed });
  if (p.email) {
    await sendAccountMail("password_changed", p.email, passwordChangedEmail({ at: new Date(), forgotUrl: accountAppUrl("/forgot") }), p.userId);
  } else {
    logger.warn("account.password.no_email", { userId: p.userId });
  }
  return out;
}

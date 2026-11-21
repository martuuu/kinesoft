"use server";

/**
 * GA SET-3A · las siete actions de la seguridad de la cuenta (C-SET11, C-SET14, C-SET15, C-SET17, C-SET19; enmienda de
 * Martin del 21-nov sobre C-SET19: las otras sesiones se cierran EN EL ACTO, M42b).
 *
 * Orden fijo de cada una: sesión → zod → rate limit → step-up (C-SET13) → contraseña actual (C-SET12) → efecto →
 * evento → mail. El mail y el evento van DESPUÉS del efecto y nunca lo deshacen.
 *
 * Sesión = `resolveAccountSecuritySession()` (núcleo de SET-3K): GoTrue valida el token (`getStrictSessionUser`, no el
 * JWT local: una sesión cerrada en otro lado no puede cambiar nada, T8), perfil no deshabilitado ni archivado, la 2FA
 * no pendiente, `session_id` legible y el corte de sesiones de M42b. No usan `getActor`: andan para un superadmin sin
 * consultorio (y en una sesión de soporte: D-SET-27 manda a cambiar las credenciales propias a `/cuenta/seguridad`).
 *
 * Solo lectura: ninguna escribe datos de un consultorio (todo es `UserProfile` / `UserSecurityEvent` por el canal
 * service, sin `runWithRls`), así que el modo lectura de un consultorio (suscripción vencida) NO las frena: cambiar la
 * propia contraseña o el email tiene que andar siempre. Por eso no hay `withReadOnlyResult`.
 *
 * Step-up: `requireStepUpIfEnrolled` TIRA `StepUpRequiredError` a propósito (el digest que `useStepUpAction` lee para
 * pedir el código y reintentar una vez). Es el único throw que sale de acá; todo lo demás vuelve como `ActionResult`.
 * La pausa de 2FA del superadmin no aplica (T9).
 *
 * Sin oráculo de cuentas (SECURITY §18, T5): pedir un email tomado responde LO MISMO que uno libre (cambia qué mail
 * llega). Nada loguea un email entero, una contraseña ni el token.
 */
import { headers } from "next/headers";
import { z } from "zod";
import { prismaService } from "@/lib/db";
import { logger } from "@/lib/logger";
import { clientIp } from "@/lib/client-ip";
import { hashKeyPart, rateLimitAll, rateLimitedMessage } from "@/lib/rate-limit";
import { normalizeEmail, sameEmail } from "@/lib/email-match";
import { maskEmail } from "@/lib/email/transport";
import {
  emailChangeBlockedEmail,
  emailChangeConfirmEmail,
  emailChangeRequestedEmail,
  emailChangedEmail,
} from "@/lib/email/templates-account";
import { authAdmin } from "@/lib/identity/auth-admin";
import { issueAccessLink } from "@/lib/identity/access-link";
import { passwordResetEmail } from "@/lib/email/templates";
import { verifyCurrentPassword } from "@/lib/identity/password-check";
import { UnauthenticatedError } from "@/lib/session";
import { requireStepUpIfEnrolled } from "@/lib/two-factor-step-up";
import { loadTwoFactorOverview } from "@/lib/two-factor-internal";
import { twoFactorBypassFor } from "@/lib/two-factor-bypass";
import {
  cancelEmailChange,
  canChangeEmailWith,
  closeOtherSessions,
  commitEmailChange,
  emailChangeLink,
  isEmailTakenForAccount,
  loadLiveEmailChange,
  oauthProvidersOf,
  recordEmailChangeRequest,
  resolveAccountSecuritySession,
  verifyEmailChangeToken,
  type AccountSecuritySession,
} from "@/lib/account-security-internal";
import {
  ACCOUNT_COPY,
  EMAIL_CHANGE_TTL_S,
  LOGIN_REASON,
  type AccountSecurityOverview,
} from "@/lib/account-security-types";
import {
  accountAppUrl,
  clearOwnSessionCookies,
  finishPasswordChange,
  sendAccountMail,
  writeOwnPassword,
} from "@/lib/account-security-effects";
import { NewPassword, type ActionResult } from "@/lib/validation";

const MIN = 60_000;
const HOUR = 3_600_000;


function expired<T>(): ActionResult<T> {
  return { ok: false, error: ACCOUNT_COPY.sessionExpired };
}

function ip(): string {
  return clientIp(headers());
}

/**
 * `requireStepUpIfEnrolled` con la sesión ya resuelta: el digest de step-up se re-tira (lo lee `useStepUpAction`); un
 * «sin sesión» (la sesión se cortó entre medio) vuelve como «Tu sesión venció».
 */
async function stepUp(s: AccountSecuritySession): Promise<"ok" | "expired"> {
  try {
    await requireStepUpIfEnrolled({ userId: s.userId });
    return "ok";
  } catch (e) {
    if (e instanceof UnauthenticatedError) return "expired";
    throw e;
  }
}

/**
 * D-SET-17 + staff ≠ paciente: ¿esta cuenta puede cambiar su email de acceso? Lee los proveedores del puerto (falla
 * cerrado: sin respuesta de Auth, no) y si la cuenta está vinculada como paciente con portal (el email del portal es
 * `Patient.email` en cada consultorio: cambiar solo el de la cuenta los desfasa; el portal dice «escribinos»).
 */
async function emailChangeEligibility(
  userId: string
): Promise<{ kind: "ok" } | { kind: "oauth"; providers: string[] } | { kind: "portal" } | { kind: "unknown" }> {
  const [user, patient] = await Promise.all([
    authAdmin().getUser(userId),
    // Canal service: no hay actor (cruza consultorios a propósito, como `isEmailTakenForAccount`).
    prismaService.patient.findFirst({ where: { userId }, select: { id: true } }),
  ]);
  if (!user.ok) return { kind: "unknown" };
  const oauth = oauthProvidersOf(user.data);
  if (oauth === null) return { kind: "unknown" };
  if (!canChangeEmailWith(oauth)) return { kind: "oauth", providers: oauth };
  if (patient) return { kind: "portal" };
  return { kind: "ok" };
}

// ── Resumen de la pantalla (C-SET22) ────────────────────────────────────────────────────────────────────────────

export async function getAccountSecurityOverview(): Promise<ActionResult<AccountSecurityOverview>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  // C7-ZA-9: tope suave (la pestaña lo pide al abrir y después de cada cambio; 30 por minuto sobra). Cada llamada cuesta
  // una lectura del puerto admin de GoTrue (`getUser`): sin tope, un script con la sesión lo usaría de martillo.
  const limited = await rateLimitAll([{ key: `secoverview:user:${s.userId}`, limit: 30, windowMs: MIN }]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };
  const [elig, live, twoFactor] = await Promise.all([
    emailChangeEligibility(s.userId),
    loadLiveEmailChange(s.userId),
    loadTwoFactorOverview(s.userId),
  ]);
  if (!twoFactor) return expired();
  // La sesión ya descartó un perfil deshabilitado (`resolveTwoFactorSession`): `disabledAt` es null acá.
  const bypass = twoFactorBypassFor({ id: s.userId, isPlatformAdmin: s.isPlatformAdmin, disabledAt: null });
  return {
    ok: true,
    data: {
      email: s.email,
      canChangeEmail: elig.kind === "ok",
      // C7-ZA-1 (amplía C-SET22): por qué no se ofrece el cambio. Antes un portal o un Auth caído se pintaban como
      // «Entrás con …» con el proveedor vacío.
      emailLocked: elig.kind === "ok" ? null : elig.kind,
      oauthProviders: elig.kind === "oauth" ? elig.providers : [],
      // Un pedido sobre un email tomado también figura como pendiente (C-SET15.7: misma cara en los dos casos).
      pendingEmailChange: live ? { toMasked: live.toMasked, expiresAt: live.expiresAt.toISOString() } : null,
      twoFactor,
      bypass: bypass.active ? { active: true, until: bypass.until } : { active: false, until: null },
    },
  };
}

// ── Contraseña (C-SET14) ────────────────────────────────────────────────────────────────────────────────────────

const ChangePasswordInput = z.object({
  currentPassword: z.string().min(1, "Requerida").max(200),
  newPassword: NewPassword,
});

export async function changeOwnPassword(
  raw: z.input<typeof ChangePasswordInput>
): Promise<ActionResult<{ sessionKept: boolean; othersClosed: boolean }>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  const parsed = ChangePasswordInput.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Revisá la contraseña.", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const { currentPassword, newPassword } = parsed.data;
  if (currentPassword === newPassword) {
    return { ok: false, error: ACCOUNT_COPY.samePassword, fieldErrors: { newPassword: [ACCOUNT_COPY.samePassword] } };
  }
  // T10: contado ANTES de verificar (cada intento con la clave equivocada gasta cupo).
  const limited = await rateLimitAll([
    { key: `pwchange:ip:${ip()}`, limit: 10, windowMs: 10 * MIN },
    { key: `pwchange:user:${s.userId}`, limit: 5, windowMs: 10 * MIN },
  ]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };
  if ((await stepUp(s)) === "expired") return expired();

  const check = await verifyCurrentPassword(s.email, currentPassword);
  if (check === "wrong") {
    return { ok: false, error: ACCOUNT_COPY.wrongCurrentPassword, fieldErrors: { currentPassword: ["Incorrecta"] } };
  }
  if (check !== "ok") return { ok: false, error: ACCOUNT_COPY.generic };

  const wrote = await writeOwnPassword(s.userId, newPassword);
  if (!wrote.ok) {
    if (wrote.code === "weak_password") {
      return { ok: false, error: "Elegí una contraseña más segura.", fieldErrors: { newPassword: ["Muy débil"] } };
    }
    return { ok: false, error: ACCOUNT_COPY.generic };
  }
  const done = await finishPasswordChange({
    userId: s.userId,
    email: s.email,
    via: "session",
    wroteVia: wrote.via,
    accessToken: s.accessToken,
  });
  return { ok: true, data: done };
}

/**
 * D-SET-17: quien entra con Google o Facebook y nunca creó una clave pide un link de recuperación a SU email (el de la
 * sesión; no recibe ningún email del cliente). El mismo mail `password_reset` de siempre, a `/reset`.
 */
export async function sendOwnPasswordSetupLink(): Promise<ActionResult<{ sentTo: string }>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  const limited = await rateLimitAll([{ key: `pwsetup:user:${s.userId}`, limit: 3, windowMs: HOUR }]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };
  if (!s.email) return { ok: false, error: ACCOUNT_COPY.generic };
  const link = await issueAccessLink({ email: s.email, kind: "recovery", next: "/reset" });
  if (!link.ok) return { ok: false, error: ACCOUNT_COPY.generic };
  await sendAccountMail("password_reset", s.email, passwordResetEmail({ url: link.url }), s.userId);
  return { ok: true, data: { sentTo: maskEmail(s.email) } };
}

// ── Email (C-SET15, C-SET17) ────────────────────────────────────────────────────────────────────────────────────

const RequestEmailChangeInput = z.object({
  newEmail: z.string().trim().toLowerCase().email("Email inválido").max(120),
  currentPassword: z.string().min(1, "Requerida").max(200),
});

export async function requestOwnEmailChange(
  raw: z.input<typeof RequestEmailChangeInput>
): Promise<ActionResult<{ sentTo: string; expiresInS: number }>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  // C7-ZA-9: el tope por usuario va ANTES de la elegibilidad (cada intento lee el puerto admin de GoTrue y la tabla de
  // pacientes); los de IP y de destino siguen abajo, con el email ya validado.
  const userLimited = await rateLimitAll([{ key: `emailchange:user:${s.userId}`, limit: 3, windowMs: HOUR }]);
  if (!userLimited.ok) return { ok: false, error: rateLimitedMessage(userLimited.retryAfterMs) };
  // C-SET15.1: información de la PROPIA cuenta (no es un oráculo).
  const elig = await emailChangeEligibility(s.userId);
  if (elig.kind === "oauth") return { ok: false, error: ACCOUNT_COPY.oauthEmail(elig.providers[0] ?? "") };
  if (elig.kind === "portal") return { ok: false, error: ACCOUNT_COPY.portalEmail };
  if (elig.kind === "unknown") return { ok: false, error: ACCOUNT_COPY.generic };

  const parsed = RequestEmailChangeInput.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: "Revisá el email.", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const newEmail = normalizeEmail(parsed.data.newEmail);
  if (!newEmail) return { ok: false, error: "Email inválido", fieldErrors: { newEmail: ["Email inválido"] } };
  if (sameEmail(newEmail, s.email)) return { ok: false, error: ACCOUNT_COPY.sameEmail, fieldErrors: { newEmail: [ACCOUNT_COPY.sameEmail] } };

  const limited = await rateLimitAll([
    { key: `emailchange:ip:${ip()}`, limit: 10, windowMs: 10 * MIN },
    // T3: cuida el buzón de un tercero (aplica esté libre o tomado: no filtra nada).
    { key: `emailchange:to:${hashKeyPart(newEmail)}`, limit: 3, windowMs: HOUR },
  ]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };
  if ((await stepUp(s)) === "expired") return expired();

  const check = await verifyCurrentPassword(s.email, parsed.data.currentPassword);
  if (check === "wrong") {
    return { ok: false, error: ACCOUNT_COPY.wrongCurrentPassword, fieldErrors: { currentPassword: ["Incorrecta"] } };
  }
  if (check !== "ok") return { ok: false, error: ACCOUNT_COPY.generic };

  // C-SET15.6: tomado o libre → la MISMA respuesta. `unavailable` (Auth no respondió) es el error genérico, igual
  // tenga cuenta o no.
  const taken = await isEmailTakenForAccount({ userId: s.userId, email: newEmail });
  if (taken === "unavailable") return { ok: false, error: ACCOUNT_COPY.generic };
  const blocked = taken === "taken";
  let req: Awaited<ReturnType<typeof recordEmailChangeRequest>>;
  try {
    req = await recordEmailChangeRequest({ userId: s.userId, currentEmail: s.email, newEmail, blocked });
  } catch (e) {
    logger.error("account.email_change.request_failed", { userId: s.userId, name: e instanceof Error ? e.name : typeof e });
    return { ok: false, error: ACCOUNT_COPY.generic };
  }
  if (req.token) {
    await sendAccountMail("email_change_confirm", newEmail, emailChangeConfirmEmail({ url: emailChangeLink(req.token) }), s.userId);
  } else {
    await sendAccountMail("email_change_blocked", newEmail, emailChangeBlockedEmail(), s.userId);
  }
  await sendAccountMail(
    "email_change_requested",
    s.email,
    emailChangeRequestedEmail({ toMasked: req.toMasked, securityUrl: accountAppUrl("/cuenta/seguridad") }),
    s.userId
  );
  return { ok: true, data: { sentTo: req.toMasked, expiresInS: EMAIL_CHANGE_TTL_S } };
}

/** C-SET15: si hay un pedido vivo, lo cierra (el link deja de servir). Idempotente. */
export async function cancelOwnEmailChange(): Promise<ActionResult<{ cancelled: boolean }>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  try {
    return { ok: true, data: { cancelled: await cancelEmailChange(s.userId) } };
  } catch (e) {
    logger.error("account.email_change.cancel_failed", { userId: s.userId, name: e instanceof Error ? e.name : typeof e });
    return { ok: false, error: ACCOUNT_COPY.generic };
  }
}

const ConfirmEmailChangeInput = z.object({ token: z.string().min(1).max(4096) });

/**
 * C-SET17: el POST con sesión de la página del link (el GET no cambia nada, T4). Exige que la sesión sea la de la cuenta
 * del link (T3: el link solo no alcanza). Al confirmar se cierran TODAS las sesiones (el núcleo estampa el corte global
 * en la misma tx del perfil) y se borran las cookies: `redirectTo` = el login con su aviso.
 */
export async function confirmOwnEmailChange(
  raw: z.input<typeof ConfirmEmailChangeInput>
): Promise<ActionResult<{ redirectTo: string }>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  const parsed = ConfirmEmailChangeInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: ACCOUNT_COPY.linkInvalid };
  const limited = await rateLimitAll([
    { key: `emailconfirm:user:${s.userId}`, limit: 10, windowMs: 10 * MIN },
    { key: `emailconfirm:ip:${ip()}`, limit: 20, windowMs: 10 * MIN },
  ]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };
  const check = verifyEmailChangeToken(parsed.data.token);
  // Un único mensaje para todo (vencido, firma, otro usuario, usado): no se dice cuál falló.
  if (!check.ok || check.change.userId !== s.userId) return { ok: false, error: ACCOUNT_COPY.linkInvalid };
  if ((await stepUp(s)) === "expired") return expired();

  // C-SET17.10: el corte global va en la misma tx del perfil; además GoTrue revoca todas (patrón BC4 ZA-5). C7-ZA-4: un
  // reintento si la primera falla; si sigue, el evento del corte queda con `othersClosed: false` (lo ve Plataforma).
  const revokeInAuth = async (): Promise<boolean> => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const out = await authAdmin().signOut(s.accessToken, "global");
      if (out.ok) return true;
      logger.warn("account.email_change.global_not_closed", { userId: s.userId, code: out.code, attempt });
    }
    return false;
  };
  const r = await commitEmailChange({ change: check.change, currentEmail: s.email, revokeInAuth });
  if (!r.ok) return { ok: false, error: r.reason === "auth_error" ? ACCOUNT_COPY.generic : ACCOUNT_COPY.linkInvalid };
  clearOwnSessionCookies();
  if (!r.already) {
    await sendAccountMail(
      "email_changed",
      r.from,
      emailChangedEmail({ audience: "old", toMasked: maskEmail(r.to), contactUrl: accountAppUrl("/contacto") }),
      s.userId
    );
    await sendAccountMail("email_changed", r.to, emailChangedEmail({ audience: "new", loginUrl: accountAppUrl("/login") }), s.userId);
  }
  return { ok: true, data: { redirectTo: `/login?reason=${LOGIN_REASON.emailChanged}` } };
}

// ── Sesiones (C-SET19, con el corte en el acto) ─────────────────────────────────────────────────────────────────

/**
 * «Cerrar sesión en los otros dispositivos». `othersClosed: false` = GoTrue no revocó las otras (quedan afuera de la app
 * en el acto por el corte, pero podrían renovarse): la pantalla lo dice y deja reintentar. `sessionKept: false` = no se
 * pudo renovar ESTA sesión y se cortó todo: la pantalla lleva al login.
 */
export async function signOutOtherSessions(): Promise<ActionResult<{ othersClosed: boolean; sessionKept: boolean }>> {
  const s = await resolveAccountSecuritySession();
  if (!s) return expired();
  const limited = await rateLimitAll([{ key: `sessions:user:${s.userId}`, limit: 5, windowMs: 10 * MIN }]);
  if (!limited.ok) return { ok: false, error: rateLimitedMessage(limited.retryAfterMs) };
  const closed = await closeOtherSessions({ userId: s.userId, via: "button" });
  if (!closed.currentKept) clearOwnSessionCookies();
  return { ok: true, data: { othersClosed: closed.othersClosed, sessionKept: closed.currentKept } };
}

import "server-only";
/**
 * GA SET-3K · núcleo de la seguridad de la cuenta (C-SET11, C-SET16, C-SET17.6-.9, C-SET18; enmienda de Martin del 21-nov
 * sobre C-SET19: cierre de sesiones EN EL ACTO con M42b).
 *
 * Es el ÚNICO módulo que:
 *  - escribe los eventos `account.*` (por `recordUserSecurityEventInTx`, el escritor de `UserSecurityEvent`);
 *  - cambia el email de acceso (Auth por el puerto con `updateUserById(…, { email })` [S20] y después
 *    `UserProfile.email`), con su compensación (guard `[GA-SET-3K-9]`; `tests/unit/email-confirm-guard.test.ts`);
 *  - estampa el corte de sesiones `UserProfile.sessionsValidAfter` (M42b; lo lee `lib/session-cutoff.ts`).
 * Las actions (`lib/account-security.ts`, SET-3A) ordenan: sesión → zod → rate limit → step-up → contraseña → efecto
 * (acá) → evento (acá) → mail (allá). Nada de acá manda mails ni lee la contraseña.
 *
 * Por qué sin tabla nueva (C-SET18): el pedido de cambio de email es una fila de `UserSecurityEvent` (solo inserción,
 * índice `(userId, createdAt)`): «pedido vivo» = el ÚLTIMO evento del usuario entre las cuatro clases de email es
 * `requested` y no venció. Un pedido nuevo, un cancelado, un fallo o el cambio hecho lo matan sin UPDATE.
 *
 * Por qué el token no se guarda (C-SET16): es una firma HMAC sobre `{u, f, t, n, x}`; el evento guarda solo el `nonce`
 * (sin la firma no sirve) y el email enmascarado. `f` (huella del email actual) ata el link al email que la cuenta
 * tenía al pedirlo: después de un cambio, todo link anterior muere solo.
 *
 * El corte de sesiones (M42b): «conservar la actual» = cerrar las otras en GoTrue ([S23]), renovar ESTA sesión
 * (`refreshSession`: mismo `session_id`, así `kine_2fa`/`kine_stepup` siguen valiendo) y estampar el corte en el `iat`
 * del token renovado (reloj de GoTrue: no hay desfase entre servidores que adivinar). «Cerrar todas» = el segundo
 * siguiente a `now()`. Siempre monótono (`GREATEST`): un corte nunca retrocede. Ver `isIssuedBeforeCutoff`.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { emailEqualsFilter, normalizeEmail, sameEmail } from "@/lib/email-match";
import { maskEmail } from "@/lib/email/transport";
import { authAdmin, type AuthUserLite } from "@/lib/identity/auth-admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { primeSessionCutoff } from "@/lib/session-cutoff";
import { recordUserSecurityEventInTx } from "@/lib/two-factor-internal";
import { resolveTwoFactorSession, type TwoFactorSession } from "@/lib/two-factor-step-up";
import {
  ACCOUNT_EVENT,
  EMAIL_CHANGE_CONFIRM_PATH,
  EMAIL_CHANGE_TOKEN_MAX_LEN,
  EMAIL_CHANGE_TTL_S,
  type EmailChangeFailReason,
  type PasswordChangeVia,
  type SessionsRevokedVia,
} from "@/lib/account-security-types";

type Tx = Prisma.TransactionClient;

// ── Sesión de las actions (C-SET11) ─────────────────────────────────────────────────────────────────────────────

/** La sesión de toda action de seguridad de la cuenta + el access token (para `authAdmin().signOut(jwt, "global")`). */
export type AccountSecuritySession = TwoFactorSession & { accessToken: string };

/**
 * C-SET11: `resolveTwoFactorSession()` (GoTrue valida el token; perfil no deshabilitado; `session_id` legible; corte de
 * sesiones M42b) + la 2FA no pendiente (`state !== "required"`) + perfil sin `archivedAt` + el access token de la
 * cookie. null en cualquier otro caso: la action responde «Tu sesión venció. Volvé a entrar.» sin más detalle.
 * No usa `getActor`: tiene que andar para un superadmin sin consultorio y no depende del consultorio activo.
 * La pausa del superadmin no la afloja (`resolveTwoFactorSession` usa el estado real, HF-3).
 */
export async function resolveAccountSecuritySession(): Promise<AccountSecuritySession | null> {
  const s = await resolveTwoFactorSession();
  if (!s || s.state === "required") return null;
  const [profile, token] = await Promise.all([
    prismaService.userProfile.findUnique({ where: { id: s.userId }, select: { archivedAt: true } }).catch(() => undefined),
    readAccessToken(),
  ]);
  if (!profile || profile.archivedAt) return null;
  if (!token) return null;
  return { ...s, accessToken: token };
}

/** El access token de la cookie de ESTA sesión (sin validarlo: lo usa quien ya validó la sesión). null si no hay. */
export async function readAccessToken(): Promise<string | null> {
  try {
    const { data, error } = await getSupabaseServerClient().auth.getSession();
    if (error) return null;
    return data?.session?.access_token ?? null;
  } catch {
    return null;
  }
}

/**
 * D-SET-17: proveedores de identidad que NO son «email» (Google, Facebook). null = el puerto no los informó (un doble a
 * mano): quien decide con esto falla cerrado (`canChangeEmailWith(null)` = false).
 */
export function oauthProvidersOf(user: Pick<AuthUserLite, "providers">): string[] | null {
  if (!Array.isArray(user.providers)) return null;
  return user.providers.filter((p) => p !== "email");
}

/** C-SET15.1: solo cambia el email quien entra SOLO con email y contraseña. */
export function canChangeEmailWith(oauthProviders: string[] | null): boolean {
  return Array.isArray(oauthProviders) && oauthProviders.length === 0;
}

// ── Token del cambio de email (C-SET16) ─────────────────────────────────────────────────────────────────────────

let devKey: Buffer | null = null;
function tokenKey(): Buffer {
  const base = env.SUPABASE_SERVICE_ROLE_KEY;
  if (base) return createHmac("sha256", base).update("kinesoft:email-change:v1").digest();
  // Dev sin service key: al azar por proceso (reiniciar invalida los links pendientes; aceptable en dev).
  devKey ??= randomBytes(32);
  return devKey;
}

function sign(input: string): Buffer {
  return createHmac("sha256", tokenKey()).update(input).digest();
}

/** `sha256hex(emailNormalizado).slice(0, 32)`: la huella `f` del email que la cuenta tenía al pedir el cambio. */
export function emailFingerprint(email: string): string {
  return createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 32);
}

/** El pedido que el link prueba, ya con la firma y el vencimiento verificados. */
export type VerifiedEmailChange = {
  userId: string;
  /** `f`: huella del email al pedir (CAS contra el email actual de GoTrue, C-SET17.6). */
  fromFingerprint: string;
  /** `t`: el email nuevo, normalizado. */
  to: string;
  /** `n`: 16 bytes al azar en base64url (lo que guarda el libro). */
  nonce: string;
  expiresAt: Date;
};

export type EmailChangeTokenCheck =
  | { ok: true; change: VerifiedEmailChange }
  | { ok: false; reason: "too_long" | "malformed" | "signature" | "expired" };

const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
const FP_RE = /^[0-9a-f]{32}$/;

/** C-SET16: `v1.<payload>.<firma>`. `nowMs`/`nonce` solo para los tests. */
export function signEmailChangeToken(p: {
  userId: string;
  currentEmail: string;
  newEmail: string;
  nowMs?: number;
  nonce?: string;
}): { token: string; nonce: string; expiresAt: Date } {
  const nonce = p.nonce ?? randomBytes(16).toString("base64url");
  const x = Math.floor((p.nowMs ?? Date.now()) / 1000) + EMAIL_CHANGE_TTL_S;
  const payload = { u: p.userId, f: emailFingerprint(p.currentEmail), t: normalizeEmail(p.newEmail), n: nonce, x };
  const head = `v1.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
  return { token: `${head}.${sign(head).toString("base64url")}`, nonce, expiresAt: new Date(x * 1000) };
}

/** Nunca tira. Primero el largo y la forma; la firma en tiempo constante; recién después el contenido. */
export function verifyEmailChangeToken(token: unknown, nowMs: number = Date.now()): EmailChangeTokenCheck {
  if (typeof token !== "string" || token.length === 0) return { ok: false, reason: "malformed" };
  if (token.length > EMAIL_CHANGE_TOKEN_MAX_LEN) return { ok: false, reason: "too_long" };
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) return { ok: false, reason: "malformed" };
  if (!/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) return { ok: false, reason: "malformed" };
  const expected = sign(`v1.${parts[1]}`);
  const got = Buffer.from(parts[2], "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return { ok: false, reason: "signature" };
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const { u, f, t, n, x } = o;
  if (
    typeof u !== "string" ||
    u.length === 0 ||
    u.length > 128 ||
    typeof f !== "string" ||
    !FP_RE.test(f) ||
    typeof t !== "string" ||
    t.length > 120 ||
    t !== normalizeEmail(t) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ||
    typeof n !== "string" ||
    !NONCE_RE.test(n) ||
    typeof x !== "number" ||
    !Number.isInteger(x)
  ) {
    return { ok: false, reason: "malformed" };
  }
  if (x * 1000 <= nowMs) return { ok: false, reason: "expired" };
  return { ok: true, change: { userId: u, fromFingerprint: f, to: t, nonce: n, expiresAt: new Date(x * 1000) } };
}

/** El link del mail `email_change_confirm`. `EmailLog` deja solo el host (regla vigente de `lib/email/log`). */
export function emailChangeLink(token: string): string {
  return `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}${EMAIL_CHANGE_CONFIRM_PATH}?t=${encodeURIComponent(token)}`;
}

// ── Libro de pedidos (C-SET18) ──────────────────────────────────────────────────────────────────────────────────

const LEDGER_KINDS = [
  ACCOUNT_EVENT.emailChangeRequested,
  ACCOUNT_EVENT.emailChangeCancelled,
  ACCOUNT_EVENT.emailChangeFailed,
  ACCOUNT_EVENT.emailChanged,
] as const;

/** Un pedido vivo del libro. `blocked` = el email pedido estaba tomado (no hay token: el link no existe). */
export type LiveEmailChange = { nonce: string; toMasked: string; expiresAt: Date; blocked: boolean };

/**
 * C-SET18: el pedido vivo del usuario, o null. Una lectura (`take: 1`, índice `(userId, createdAt)`). Vivo = el último
 * evento de las cuatro clases es `requested` y `x` está en el futuro. Se puede leer dentro de una tx (con la fila del
 * perfil bloqueada: así lo usa `commitEmailChange`).
 */
export async function loadLiveEmailChange(
  userId: string,
  db: Tx | typeof prismaService = prismaService,
  nowMs: number = Date.now()
): Promise<LiveEmailChange | null> {
  const last = await db.userSecurityEvent.findFirst({
    where: { userId, kind: { in: [...LEDGER_KINDS] } },
    orderBy: { createdAt: "desc" },
    select: { kind: true, payload: true },
  });
  if (!last || last.kind !== ACCOUNT_EVENT.emailChangeRequested) return null;
  const p = (last.payload && typeof last.payload === "object" ? last.payload : {}) as Record<string, unknown>;
  if (typeof p.n !== "string" || typeof p.x !== "number" || typeof p.to !== "string") return null;
  if (p.x * 1000 <= nowMs) return null;
  return { nonce: p.n, toMasked: p.to, expiresAt: new Date(p.x * 1000), blocked: p.b === 1 };
}

/** C-SET17.5: el pedido del link sigue vivo, es ESE (`n`) y no estaba bloqueado. */
export function isConfirmable(live: LiveEmailChange | null, nonce: string): boolean {
  return !!live && !live.blocked && live.nonce === nonce;
}

/**
 * C-SET15.6-.8: deja el pedido en el libro (y lo reemplaza: el link anterior deja de servir). Con `blocked` (el email
 * estaba tomado) NO hay token y el evento lleva `b: 1`; la action responde IGUAL en los dos casos (sin oráculo, T5).
 */
export async function recordEmailChangeRequest(p: {
  userId: string;
  currentEmail: string;
  newEmail: string;
  blocked: boolean;
  nowMs?: number;
}): Promise<{ token: string | null; nonce: string; expiresAt: Date; toMasked: string }> {
  const to = normalizeEmail(p.newEmail);
  const signed = signEmailChangeToken({ userId: p.userId, currentEmail: p.currentEmail, newEmail: to, nowMs: p.nowMs });
  const toMasked = maskEmail(to);
  const x = Math.floor(signed.expiresAt.getTime() / 1000);
  await prismaService.$transaction((tx) =>
    recordUserSecurityEventInTx(tx, {
      userId: p.userId,
      kind: ACCOUNT_EVENT.emailChangeRequested,
      payload: { n: signed.nonce, to: toMasked, x, ...(p.blocked ? { b: 1 } : {}) },
    })
  );
  return { token: p.blocked ? null : signed.token, nonce: signed.nonce, expiresAt: signed.expiresAt, toMasked };
}

async function lockProfileInTx(tx: Tx, userId: string): Promise<{ email: string } | null> {
  const rows = await tx.$queryRaw<Array<{ email: string }>>`
    SELECT "email" FROM "UserProfile" WHERE "id" = ${userId} FOR UPDATE`;
  return rows[0] ?? null;
}

/** `cancelOwnEmailChange` (C-SET15): si hay un pedido vivo, lo cierra. Idempotente. true = había uno. */
export async function cancelEmailChange(userId: string): Promise<boolean> {
  return prismaService.$transaction(async (tx) => {
    // Bajo el lock del perfil: serializa con un `commitEmailChange` en curso (que relee el libro con el mismo lock).
    if (!(await lockProfileInTx(tx, userId))) return false;
    const live = await loadLiveEmailChange(userId, tx);
    if (!live) return false;
    await recordUserSecurityEventInTx(tx, { userId, kind: ACCOUNT_EVENT.emailChangeCancelled, payload: { n: live.nonce } });
    return true;
  });
}

async function recordFailed(userId: string, nonce: string, reason: EmailChangeFailReason): Promise<void> {
  try {
    await prismaService.$transaction((tx) =>
      recordUserSecurityEventInTx(tx, { userId, kind: ACCOUNT_EVENT.emailChangeFailed, payload: { n: nonce, reason } })
    );
  } catch (e) {
    logger.error("account.email_change.event_failed", { userId, reason, name: e instanceof Error ? e.name : typeof e });
  }
}

// ── ¿Está libre? (C-SET15.6 / C-SET17.7) ────────────────────────────────────────────────────────────────────────

/**
 * Tomado si: otro `UserProfile` lo tiene, Auth tiene otra cuenta con él, o es el email de un paciente con portal (staff ≠
 * paciente, AUDIT §5.22; misma regla que `isPortalPatientEmail` de `lib/auth.ts`). Las tres lecturas van SIEMPRE y en
 * paralelo (sin cortar en la primera): el tiempo no depende de cuál dio (T5). `unavailable` = Auth no respondió: la
 * action da el error genérico, igual tenga cuenta o no.
 */
export async function isEmailTakenForAccount(p: { userId: string; email: string }): Promise<"free" | "taken" | "unavailable"> {
  const email = normalizeEmail(p.email);
  if (!email) return "taken";
  const [profiles, auth, patient] = await Promise.all([
    prismaService.userProfile.findMany({
      where: { email: emailEqualsFilter(email), id: { not: p.userId } },
      select: { email: true },
      take: 5,
    }),
    authAdmin().findUserByEmail(email),
    // Canal service: no hay actor (cruza consultorios a propósito, como la regla del alta).
    prismaService.patient.findFirst({ where: { email: emailEqualsFilter(email), userId: { not: null } }, select: { id: true } }),
  ]);
  if (profiles.some((r) => sameEmail(r.email, email))) return "taken";
  if (patient) return "taken";
  if (!auth.ok) return "unavailable";
  if (auth.data && auth.data.id !== p.userId) return "taken";
  return "free";
}

// ── Confirmar el cambio (C-SET17.6-.9) ──────────────────────────────────────────────────────────────────────────

export type EmailChangeCommit =
  | { ok: true; from: string; to: string; cutoff: Date | null; already: boolean }
  | { ok: false; reason: "link_invalid" | EmailChangeFailReason };

class StaleChange extends Error {}

/**
 * C-SET17 pasos 5-9 + el corte de TODAS las sesiones (M42b). El caller (SET-3A) ya verificó: la sesión (C-SET11), que
 * `change.userId` es el de la sesión, el rate limit y el step-up. `currentEmail` = el email de la cuenta según GoTrue
 * (`resolveAccountSecuritySession().email`).
 *
 * Orden fijo: CAS de la huella → libro → ¿libre? → **Auth** (`updateUserById(u, { email: t })`, [S20]/[S21]) → **perfil**
 * en una tx de `prismaService` (lock de la fila, relee el libro, `UPDATE … SET email` solo si el actual es el viejo,
 * evento `account.email_changed`, corte global + `account.sessions_revoked`). Si la tx falla (`P2002` del único, el libro
 * cambió, el perfil ya no tiene el viejo): **compensación** = Auth vuelve al email viejo. Si la compensación también
 * falla: `account.email_change.out_of_sync` (lo levanta el detector de Plataforma y lo arregla `repairSyncProfileEmail`).
 *
 * `already: true` = otra confirmación del MISMO link ganó la carrera (el perfil ya tiene el nuevo): éxito sin evento
 * nuevo; el caller no repite los mails.
 *
 * La revocación en GoTrue la pasa el caller en `revokeInAuth` (C7-ZA-4). El caller después borra las cookies propias y
 * manda los mails.
 */
export async function commitEmailChange(p: {
  change: VerifiedEmailChange;
  currentEmail: string;
  /**
   * C7-ZA-4: revoca TODAS las sesiones en GoTrue (`authAdmin().signOut(jwt, "global")`, con su reintento) y dice si
   * salió. Corre después de que Auth tomó el email nuevo y ANTES de la tx del perfil, para que el evento del corte
   * (`account.sessions_revoked`, en la misma tx) diga la verdad (`othersClosed`). Si después la tx falla y se compensa,
   * las sesiones ya quedaron revocadas en GoTrue: es el lado seguro (la persona vuelve a entrar).
   */
  revokeInAuth?: () => Promise<boolean>;
}): Promise<EmailChangeCommit> {
  const { change } = p;
  const u = change.userId;
  const from = normalizeEmail(p.currentEmail ?? "");
  const to = change.to;
  // CAS (paso 6): el link se pidió con el email que la cuenta tiene HOY. Después de un cambio, todo link viejo muere acá.
  if (!from || emailFingerprint(from) !== change.fromFingerprint) return { ok: false, reason: "link_invalid" };
  // Libro (paso 5), sin lock: corta lo obvio antes de tocar Auth. Se relee con lock en la tx.
  if (!isConfirmable(await loadLiveEmailChange(u), change.nonce)) return { ok: false, reason: "link_invalid" };
  // ¿Libre? (paso 7)
  const free = await isEmailTakenForAccount({ userId: u, email: to });
  if (free === "taken") {
    await recordFailed(u, change.nonce, "taken");
    return { ok: false, reason: "taken" };
  }
  if (free === "unavailable") return { ok: false, reason: "auth_error" };

  // Auth primero (paso 8).
  const auth = await authAdmin().updateUserById(u, { email: to });
  if (!auth.ok) {
    if (auth.code === "email_exists") {
      await recordFailed(u, change.nonce, "taken");
      return { ok: false, reason: "taken" };
    }
    // GoTrue no cambió nada (o no se sabe): el pedido sigue vivo para reintentar.
    logger.warn("account.email_change.auth_failed", { userId: u, code: auth.code });
    return { ok: false, reason: "auth_error" };
  }

  const othersClosed = p.revokeInAuth ? await p.revokeInAuth().catch(() => false) : undefined;

  // Perfil después (paso 9).
  try {
    const r = await prismaService.$transaction(async (tx) => {
      const row = await lockProfileInTx(tx, u);
      if (!row) throw new StaleChange("sin perfil");
      if (sameEmail(row.email, to)) return { already: true as const, cutoff: null };
      if (!isConfirmable(await loadLiveEmailChange(u, tx), change.nonce)) throw new StaleChange("libro");
      if (!sameEmail(row.email, from)) throw new StaleChange("perfil");
      await tx.userProfile.update({ where: { id: u }, data: { email: to }, select: { id: true } });
      await recordUserSecurityEventInTx(tx, {
        userId: u,
        kind: ACCOUNT_EVENT.emailChanged,
        payload: { n: change.nonce, from: maskEmail(from), to: maskEmail(to) },
      });
      const cutoff = await revokeSessionsInTx(tx, { userId: u, scope: "global", via: "email_change", othersClosed });
      return { already: false as const, cutoff };
    });
    if (r.cutoff) primeSessionCutoff(u, r.cutoff);
    return { ok: true, from, to, cutoff: r.cutoff, already: r.already };
  } catch (e) {
    const unique = e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
    const stale = e instanceof StaleChange;
    const back = await authAdmin().updateUserById(u, { email: from });
    if (!back.ok) {
      logger.error("account.email_change.out_of_sync", { userId: u, code: back.code });
      await recordFailed(u, change.nonce, "out_of_sync");
      return { ok: false, reason: "out_of_sync" };
    }
    logger.error("account.email_change.compensated", {
      userId: u,
      cause: unique ? "unique" : stale ? `stale:${(e as Error).message}` : e instanceof Error ? e.name : typeof e,
    });
    await recordFailed(u, change.nonce, unique ? "taken" : stale ? "stale" : "compensated");
    return { ok: false, reason: unique ? "taken" : "compensated" };
  }
}

// ── Contraseña (C-SET14.8) ──────────────────────────────────────────────────────────────────────────────────────

/** Evento `account.password_changed`. Nunca tira (la clave ya cambió: el evento no deshace nada). */
export async function recordPasswordChanged(p: { userId: string; via: PasswordChangeVia; othersClosed: boolean }): Promise<void> {
  try {
    await prismaService.$transaction((tx) =>
      recordUserSecurityEventInTx(tx, {
        userId: p.userId,
        kind: ACCOUNT_EVENT.passwordChanged,
        payload: { via: p.via, othersClosed: p.othersClosed },
      })
    );
  } catch (e) {
    logger.error("account.password.event_failed", { userId: p.userId, name: e instanceof Error ? e.name : typeof e });
  }
}

// ── Corte de sesiones (M42b; enmienda del 21-nov sobre C-SET19) ─────────────────────────────────────────────────

/**
 * Estampa `UserProfile.sessionsValidAfter` y deja `account.sessions_revoked` en la MISMA tx. Devuelve el corte.
 *  - `scope: "others"` + `keepIssuedAt` (el `iat` del token RENOVADO de esta sesión): corte = ese segundo exacto. El token
 *    nuevo pasa (`iat` no es menor), todo token anterior de cualquier dispositivo queda afuera.
 *  - `scope: "global"`: corte = el segundo siguiente a `now()` de Postgres (ni la sesión actual pasa: vuelve al login).
 * `GREATEST` con el que había: un corte nunca retrocede (no revive tokens ya cortados). El caller ceba el corte del
 * request con `primeSessionCutoff` después del commit (lo hacen `closeOtherSessions` / `closeAllSessions`).
 */
export async function revokeSessionsInTx(
  tx: Tx,
  p: { userId: string; scope: "others" | "global"; via: SessionsRevokedVia; keepIssuedAt?: number; othersClosed?: boolean }
): Promise<Date> {
  let rows: Array<{ cutoff: Date }>;
  if (p.scope === "others") {
    const iat = p.keepIssuedAt;
    if (typeof iat !== "number" || !Number.isInteger(iat) || iat <= 0) throw new Error("revokeSessionsInTx: keepIssuedAt inválido");
    rows = await tx.$queryRaw<Array<{ cutoff: Date }>>`
      UPDATE "UserProfile"
         SET "sessionsValidAfter" = GREATEST(COALESCE("sessionsValidAfter", '-infinity'::timestamptz), to_timestamp(${iat}::double precision))
       WHERE "id" = ${p.userId}
   RETURNING "sessionsValidAfter" AS "cutoff"`;
  } else {
    // C7-ZA-10 · margen de reloj: este corte sale del reloj de POSTGRES y el `iat` de los tokens, del de GoTrue. Si GoTrue
    // va adelantado más de ~1 s, un token emitido justo ANTES del corte podría traer un `iat` ≥ corte y seguir entrando
    // (hasta su `exp`, ≤ 1 h; su refresh token igual lo revoca `signOut(…, "global")`); si va atrasado, un login nuevo
    // de inmediato después del corte podría quedar afuera y pedir entrar otra vez. En Supabase los dos corren en la misma
    // región con NTP (desfase de milisegundos): el segundo de más absorbe eso. «Conservar la actual» (`others`) no
    // depende de esto: usa el `iat` del token renovado, del mismo reloj que lo va a comparar.
    rows = await tx.$queryRaw<Array<{ cutoff: Date }>>`
      UPDATE "UserProfile"
         SET "sessionsValidAfter" = GREATEST(COALESCE("sessionsValidAfter", '-infinity'::timestamptz),
                                             date_trunc('second', now()) + interval '1 second')
       WHERE "id" = ${p.userId}
   RETURNING "sessionsValidAfter" AS "cutoff"`;
  }
  const cutoff = rows[0]?.cutoff;
  if (!cutoff) throw new Error("revokeSessionsInTx: sin perfil");
  await recordUserSecurityEventInTx(tx, {
    userId: p.userId,
    kind: ACCOUNT_EVENT.sessionsRevoked,
    payload: { scope: p.scope, via: p.via, ...(p.othersClosed !== undefined ? { othersClosed: p.othersClosed } : {}) },
  });
  return cutoff;
}

/** `iat` (segundos) del token, sin verificar la firma: solo se usa para el corte con un token que GoTrue acaba de dar. */
function issuedAtOf(token: string | null | undefined, userId: string): number | null {
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    if (payload.sub !== userId) return null;
    return typeof payload.iat === "number" && Number.isInteger(payload.iat) && payload.iat > 0 ? payload.iat : null;
  } catch {
    return null;
  }
}

export type OtherSessionsClosed = {
  /** GoTrue revocó los refresh tokens de las otras sesiones ([S23]). false = quedan vivas hasta su próximo refresh. */
  othersClosed: boolean;
  /** Esta sesión sigue (se renovó y quedó del lado bueno del corte). false = se cortó todo: volver al login. */
  currentKept: boolean;
  cutoff: Date | null;
};

/**
 * Cerrar las OTRAS sesiones en el acto y conservar ESTA (C-SET14.7, C-SET19 `signOutOtherSessions`; enmienda del 21-nov).
 * Solo en una server action o route handler (escribe las cookies de la sesión renovada). `userId` = el de la sesión
 * verificada (`resolveAccountSecuritySession`). Nunca tira.
 *
 * 1. `signOut({ scope: "others" })` con el cliente de la sesión: GoTrue revoca los refresh tokens de los otros
 *    dispositivos ([S23]); sin esto, al vencer su access token se renovarían con un `iat` nuevo y volverían a entrar.
 *    Se chequea `{ error }` (supabase-js no tira).
 * 2. `refreshSession()`: token nuevo de ESTA sesión (mismo `session_id`: `kine_2fa`/`kine_stepup` siguen valiendo).
 * 3. Corte = `iat` del token nuevo (`revokeSessionsInTx`, scope `others`). Todo token anterior queda afuera en el acto,
 *    también el de un dispositivo cuyo refresh token GoTrue no llegó a revocar.
 * Si el refresh falla no hay forma de conservar la sesión de manera segura: corte global (`currentKept: false`).
 */
export async function closeOtherSessions(p: { userId: string; via: SessionsRevokedVia }): Promise<OtherSessionsClosed> {
  let othersClosed = false;
  let issuedAt: number | null = null;
  try {
    const auth = getSupabaseServerClient().auth;
    const out = await auth.signOut({ scope: "others" });
    othersClosed = !out?.error;
    if (out?.error) logger.warn("account.sessions.others_not_closed", { userId: p.userId, status: out.error.status });
    const refreshed = await auth.refreshSession();
    if (!refreshed.error) issuedAt = issuedAtOf(refreshed.data?.session?.access_token, p.userId);
    if (refreshed.error || issuedAt === null) {
      logger.warn("account.sessions.refresh_failed", { userId: p.userId, status: refreshed.error?.status });
    }
  } catch (e) {
    logger.warn("account.sessions.client_failed", { userId: p.userId, name: e instanceof Error ? e.name : typeof e });
  }
  try {
    const cutoff = await prismaService.$transaction((tx) =>
      issuedAt !== null
        ? revokeSessionsInTx(tx, { userId: p.userId, scope: "others", via: p.via, keepIssuedAt: issuedAt, othersClosed })
        : revokeSessionsInTx(tx, { userId: p.userId, scope: "global", via: p.via, othersClosed })
    );
    primeSessionCutoff(p.userId, cutoff);
    return { othersClosed, currentKept: issuedAt !== null, cutoff };
  } catch (e) {
    logger.error("account.sessions.cutoff_failed", { userId: p.userId, name: e instanceof Error ? e.name : typeof e });
    // C7-ZA-2: sin el corte, los tokens de los otros dispositivos siguen entrando hasta su `exp` (aunque GoTrue haya
    // revocado sus refresh tokens): «cerramos» sería mentira. false = la pantalla lo dice y ofrece reintentar.
    return { othersClosed: false, currentKept: true, cutoff: null };
  }
}

/**
 * Cerrar TODAS las sesiones (incluida esta): el camino de [S28] (`updateUserById(password)` por el puerto) y cualquier
 * otro que no conserve la sesión. Corte global + evento; con `accessToken`, además revoca en GoTrue
 * (`authAdmin().signOut(jwt, "global")`, patrón BC4 ZA-5: sin escribir cookies). El cambio de email NO pasa por acá:
 * `commitEmailChange` estampa el corte en la misma tx del perfil. El caller borra las cookies propias. Nunca tira.
 */
export async function closeAllSessions(p: {
  userId: string;
  via: SessionsRevokedVia;
  accessToken?: string | null;
}): Promise<{ revokedInAuth: boolean; cutoff: Date | null }> {
  let revokedInAuth = false;
  if (p.accessToken) {
    const r = await authAdmin().signOut(p.accessToken, "global");
    revokedInAuth = r.ok;
    if (!r.ok) logger.warn("account.sessions.global_not_closed", { userId: p.userId, code: r.code });
  }
  try {
    const cutoff = await prismaService.$transaction((tx) =>
      revokeSessionsInTx(tx, { userId: p.userId, scope: "global", via: p.via, othersClosed: revokedInAuth })
    );
    primeSessionCutoff(p.userId, cutoff);
    return { revokedInAuth, cutoff };
  } catch (e) {
    logger.error("account.sessions.cutoff_failed", { userId: p.userId, name: e instanceof Error ? e.name : typeof e });
    return { revokedInAuth, cutoff: null };
  }
}

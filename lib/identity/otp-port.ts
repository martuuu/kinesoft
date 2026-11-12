import "server-only";
import { authAdminOtp, type AuthAdminOtpPort } from "@/lib/identity/auth-admin";
import { normalizeEmail } from "@/lib/email-match";
import { logger } from "@/lib/logger";

/**
 * Puerto de OTP por email del portal del paciente (PP-OTP-PORT, §33 PP-W1; contratos C-PP1 y C-PP2).
 *
 * Por qué existe (plan §5.1, decisión 1 de Martin): el paciente entra con un código de 6 a 8 dígitos, sin contraseña. La
 * PWA instalada en iPhone tiene almacenamiento propio y NO hereda la sesión de un link mágico abierto en Safari; un
 * código se tipea DENTRO de la PWA. Sin plantilla nueva de Supabase: el código lo emite GoTrue (`admin.generateLink` →
 * `properties.email_otp`, ver `AuthAdminOtpPort`) y el mail lo manda la app (W2, `lib/email/templates-portal.ts`).
 *
 * Qué hace y qué NO:
 *  - `issueEmailOtp(email)` → el código para el mail, o `{ issued: false }`. NO decide a quién se le manda: C-PP1
 *    (nunca a un email con Membership, superadmin o deshabilitado; respuesta idéntica) y los contadores de C-PP2
 *    (3/h por email, 10/h por IP, reenvío a los 60 s, `PortalOtpChallenge`) son de la action de W2. Este puerto emite
 *    para el email que le pasen.
 *  - `verifyEmailOtp(email, code, { issuedAt })` → canjea con `verifyOtp({ type: "email" })` en el cliente que le
 *    inyecten: en la app, el de cookies (`getSupabaseServerClient`), que deja la sesión en la respuesta. Devuelve el
 *    usuario (para el upsert de `UserProfile` y `linkPortalPatientsOnSignIn`); los tokens quedan en las cookies, nunca
 *    en el valor de retorno.
 *  - El TTL de 10 min es de la APP: GoTrue tiene UNA expiración para todos los mails (1 h, «Email OTP Expiration»,
 *    que no se toca porque la comparten los links de staff). Con `issuedAt` el puerto corta a los 10 min sin llamar a
 *    GoTrue; la action además lo exige en la base (`PortalOtpChallenge.expiresAt > now()`).
 *
 * Errores: GoTrue responde `otp_expired` («Token has expired or is invalid») igual para un código incorrecto, usado,
 * reemplazado o vencido a la hora: todo eso es `invalid`. `expired` es SOLO el vencimiento de la app. La UI muestra un
 * único error («Código incorrecto o vencido», C-PP2); la distinción queda para el contador y el log.
 *
 * C-PP2: nunca se loguea el código, el email ni el `next` (el `next` ni siquiera entra acá). Los logs llevan el userId
 * (C-PP6: ids sí) y `reason`. Nunca tira.
 *
 * Inyectable: `createOtpPort({ admin, client, now })` para tests y para `scripts/diagnose-auth.ts` (cliente anónimo sin
 * cookies); `__setOtpPortForTests` reemplaza el puerto entero que devuelve `otpPort()`.
 */

/**
 * Modo de ingreso del portal. El flag `PORTAL_AUTH_MODE=link|otp` (default `link` hasta que S13-S17 den verde contra
 * Supabase real, C-PP2) lo agrega la sesión OTP de W2 en `lib/env.ts` con este mismo literal (handoff en
 * `wip-20/pp-handoffs.md`). Acá solo el tipo: `lib/env.ts` no puede importar un módulo `server-only`.
 */
export type PortalAuthMode = "link" | "otp";

/**
 * PP-ZF1 (ZA-1): el largo lo fija «Email OTP Length» de Supabase, no la app, y se admite de 6 a 8. Con 6 (el default de
 * Supabase) el tope de 5 intentos de la app se saltea canjeando directo contra GoTrue con la anon key (pública): solo
 * queda su rate limit por IP y, con ~1000 IPs, se acierta ~1/3 por hora mientras el token vive (1 h). Con 8 baja a
 * ~0,4 %/h. Recomendado: 8 (EXTERNAL-CONFIG). 9 y 10 (Supabase los deja) no entran en el form ni en el mail: se tratan
 * como `config` en el puerto admin. Mismos números en `EMAIL_OTP_RE` (auth-admin), `buildPortalCodeMail` y la isla del
 * form (`PORTAL_CODE_MIN/MAX` de `components/portal/auth/auth-copy.ts`, sin imports por el presupuesto).
 */
export const PORTAL_OTP_MIN_LENGTH = 6;
export const PORTAL_OTP_MAX_LENGTH = 8;
/** El largo del default de Supabase (lo que emite el GoTrue falso si no se le pide otro). */
export const PORTAL_OTP_LENGTH = PORTAL_OTP_MIN_LENGTH;
/** D-PP-11: el código vale 10 minutos (la base admite hasta 15: `PortalOtpChallenge` CHECK de M27). */
export const PORTAL_OTP_TTL_MINUTES = 10;
export const PORTAL_OTP_TTL_MS = PORTAL_OTP_TTL_MINUTES * 60_000;

export type OtpIssueResult =
  | {
      issued: true;
      /** Credencial: va al mail y a ningún otro lado (ni log, ni respuesta al navegador, ni base). */
      code: string;
      userId: string;
      /** GoTrue creó la cuenta en este pedido (queda sin confirmar hasta el canje; [S4]). */
      newUser: boolean;
    }
  | { issued: false; reason: "invalid_email" | "rate_limited" | "config" | "error" };

export type OtpVerifiedUser = {
  id: string;
  email: string | null;
  emailConfirmedAt: string | null;
  fullName: string | null;
  avatarUrl: string | null;
};

export type OtpVerifyResult =
  | { ok: true; user: OtpVerifiedUser }
  | { ok: false; reason: "invalid" | "expired" | "rate_limited" | "error" };

export interface OtpPort {
  issueEmailOtp(email: string): Promise<OtpIssueResult>;
  verifyEmailOtp(email: string, code: string, opts?: { issuedAt?: Date }): Promise<OtpVerifyResult>;
}

/**
 * Lo mínimo de supabase-js que usa el canje (estructural: lo cumplen `SupabaseClient`, el de `@supabase/ssr` y
 * `GotrueFake.authClient()`). Mismo contrato que supabase-js: no tira por un error de GoTrue, lo devuelve en `error`.
 */
export type OtpVerifyClient = {
  auth: {
    verifyOtp(p: { email: string; token: string; type: "email" }): Promise<{
      data: {
        user: {
          id: string;
          email?: string | null;
          email_confirmed_at?: string | null;
          user_metadata?: Record<string, unknown> | null;
        } | null;
        session: { access_token?: string } | null;
      } | null;
      error: unknown;
    }>;
  };
};

export type OtpPortDeps = {
  /** Puerto admin que emite el código. Default: `authAdminOtp()` (el fake si un test lo inyectó). */
  admin?: () => AuthAdminOtpPort;
  /**
   * Cliente con el que se canjea. Default: `getSupabaseServerClient()` (cookies: solo en actions y route handlers).
   * `null` = Supabase no configurado.
   */
  client?: () => OtpVerifyClient | null | Promise<OtpVerifyClient | null>;
  now?: () => Date;
};

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_RE = new RegExp(`^[0-9]{${PORTAL_OTP_MIN_LENGTH},${PORTAL_OTP_MAX_LENGTH}}$`);

/**
 * ¿Puede ser un código del portal? (6 a 8 dígitos, después de sacar espacios y guiones.) Lo usa también el canje de la
 * action ANTES de contar el intento: algo que no puede ser un código no gasta uno de los 5 ni llega a GoTrue.
 */
export function isPortalOtpShape(code: string): boolean {
  return CODE_RE.test(cleanCode(code));
}

/**
 * El código tal como lo tipeó o pegó la persona: sin espacios ni guiones («123 456», «123-456» del mail o del
 * autocompletado de iOS). Cualquier otra cosa no se «arregla»: no matchea y es `invalid`.
 */
function cleanCode(code: string): string {
  return String(code ?? "").replace(/[\s-]+/g, "");
}

type AuthErrorLike = { code?: unknown; status?: unknown; name?: unknown };

/**
 * Error de `verifyOtp` → reason. 429 / `over_request_rate_limit` (GoTrue limita los canjes por IP) → `rate_limited`;
 * 4xx de GoTrue (`otp_expired`, `user_banned`, `validation_failed`, `user_not_found`) → `invalid`; red caída
 * (`AuthRetryableFetchError`, status 0) o 5xx → `error`.
 */
function classifyVerifyError(err: unknown): { reason: "invalid" | "rate_limited" | "error"; gotrueCode?: string; status?: number } {
  const e = (err && typeof err === "object" ? err : {}) as AuthErrorLike;
  const gotrueCode = typeof e.code === "string" ? e.code : undefined;
  const status = typeof e.status === "number" ? e.status : undefined;
  if (status === 429 || gotrueCode === "over_request_rate_limit") return { reason: "rate_limited", gotrueCode, status };
  if (status !== undefined && status >= 400 && status < 500) return { reason: "invalid", gotrueCode, status };
  return { reason: "error", gotrueCode, status };
}

async function defaultClient(): Promise<OtpVerifyClient | null> {
  // Import diferido: `lib/supabase/server` trae `next/headers`, que no se carga fuera de Next (el script de
  // diagnóstico y los unit inyectan su propio cliente y nunca pasan por acá).
  const { getSupabaseServerClient } = await import("@/lib/supabase/server");
  const { env } = await import("@/lib/env");
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return null;
  return getSupabaseServerClient();
}

export function createOtpPort(deps: OtpPortDeps = {}): OtpPort {
  const admin = deps.admin ?? authAdminOtp;
  const getClient = deps.client ?? defaultClient;
  const now = deps.now ?? (() => new Date());

  return {
    async issueEmailOtp(rawEmail) {
      const email = normalizeEmail(String(rawEmail ?? ""));
      if (!EMAIL_SHAPE.test(email)) return { issued: false, reason: "invalid_email" };
      let res: Awaited<ReturnType<AuthAdminOtpPort["generateEmailOtp"]>>;
      try {
        res = await admin().generateEmailOtp(email);
      } catch {
        // El puerto admin no tira; un fake o un cambio futuro sí podría. Nunca al error boundary.
        logger.warn("identity.otp.issue_failed", { reason: "error" });
        return { issued: false, reason: "error" };
      }
      if (!res.ok) {
        const reason = res.code === "rate_limited" ? "rate_limited" : res.code === "config" ? "config" : "error";
        logger.warn("identity.otp.issue_failed", { reason, code: res.code });
        return { issued: false, reason };
      }
      logger.info("identity.otp.issued", { userId: res.data.userId, newUser: res.data.newUser || undefined });
      return { issued: true, code: res.data.otp, userId: res.data.userId, newUser: res.data.newUser };
    },

    async verifyEmailOtp(rawEmail, rawCode, opts = {}) {
      // GoTrue verifica sha224(email + código) con el email TAL CUAL llega: tiene que ser el mismo string normalizado
      // con el que se emitió (`generateEmailOtp` normaliza igual). Si no, un «Ana@…» daría «incorrecto» con el código bueno.
      const email = normalizeEmail(String(rawEmail ?? ""));
      const token = cleanCode(rawCode);
      if (!EMAIL_SHAPE.test(email) || !CODE_RE.test(token)) {
        // Sin llamar a GoTrue: no gasta su rate limit de canjes por IP con algo que no puede ser un código.
        logger.info("identity.otp.verify_failed", { reason: "invalid", shape: true });
        return { ok: false, reason: "invalid" };
      }
      if (opts.issuedAt && now().getTime() - opts.issuedAt.getTime() >= PORTAL_OTP_TTL_MS) {
        logger.info("identity.otp.verify_failed", { reason: "expired" });
        return { ok: false, reason: "expired" };
      }

      let client: OtpVerifyClient | null;
      try {
        client = await getClient();
      } catch {
        logger.warn("identity.otp.verify_failed", { reason: "error", stage: "client" });
        return { ok: false, reason: "error" };
      }
      if (!client) {
        logger.warn("identity.otp.verify_failed", { reason: "error", stage: "config" });
        return { ok: false, reason: "error" };
      }

      let out: Awaited<ReturnType<OtpVerifyClient["auth"]["verifyOtp"]>>;
      try {
        out = await client.auth.verifyOtp({ email, token, type: "email" });
      } catch {
        // supabase-js solo tira por errores que no son de Auth (p. ej. el fetch de un runtime raro). Sin el mensaje.
        logger.warn("identity.otp.verify_failed", { reason: "error", stage: "throw" });
        return { ok: false, reason: "error" };
      }
      if (out.error) {
        // Solo el código y el status de GoTrue: el mensaje no aporta (es genérico) y no hace falta arriesgarlo.
        const c = classifyVerifyError(out.error);
        logger[c.reason === "invalid" ? "info" : "warn"]("identity.otp.verify_failed", {
          reason: c.reason,
          gotrueCode: c.gotrueCode,
          status: c.status,
        });
        return { ok: false, reason: c.reason };
      }
      const user = out.data?.user;
      if (!user?.id || !out.data?.session) {
        // 200 sin sesión: no es un ingreso (mismo criterio que «200 sin hashed_token» en el puerto admin).
        logger.warn("identity.otp.verify_failed", { reason: "error", stage: "no_session" });
        return { ok: false, reason: "error" };
      }
      const meta = user.user_metadata ?? {};
      logger.info("identity.otp.verified", { userId: user.id });
      return {
        ok: true,
        user: {
          id: user.id,
          email: user.email ? user.email.toLowerCase() : null,
          emailConfirmedAt: user.email_confirmed_at ?? null,
          fullName: typeof meta.full_name === "string" && meta.full_name.trim() ? meta.full_name.trim() : null,
          avatarUrl: typeof meta.avatar_url === "string" && meta.avatar_url ? meta.avatar_url : null,
        },
      };
    },
  };
}

const realPort = createOtpPort();
let injected: OtpPort | null = null;

/** El puerto vigente: el inyectado por un test, o el real (admin de `authAdminOtp()` + cliente de cookies). */
export function otpPort(): OtpPort {
  return injected ?? realPort;
}

/** Solo tests: reemplaza el puerto entero; `null` vuelve al real. */
export function __setOtpPortForTests(p: OtpPort | null): void {
  injected = p;
}

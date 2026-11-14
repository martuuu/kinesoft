/**
 * Fake de GoTrue admin en memoria (IAM-0d, contrato C-IAM3): implementa
 * `AuthAdminPort` para que los flujos de identidad (invitaciones, activación,
 * reset, magic link del portal) corran enteros en unit sin Supabase.
 *
 * Uso: `const fake = new GotrueFake(); __setAuthAdminForTests(fake);` y en el
 * `afterEach`, `__setAuthAdminForTests(null)`.
 * OTP del portal (PP): además `__setAuthAdminOtpForTests(fake)` y, para el canje,
 * `createOtpPort({ client: () => fake.authClient() })` (o el mock de `@/lib/supabase/server`
 * devolviendo `fake.authClient()`); el código se lee con `fake.lastOtp(email)` y
 * `otpCode: () => "123456"` lo fija.
 *
 * Registro a mano (`calls`, `users`, `links`, `failNext`), no `vi.fn`: con vitest
 * 2.1.9 un `vi.fn` que tira a través de un mock rompe el test (fetch-fake.ts).
 *
 * Comportamiento modelado sobre GoTrue (`adminGenerateLink` / `adminUserCreate`).
 * Cada SUPUESTO está marcado [S#] y `scripts/diagnose-auth.ts` lo verifica contra
 * Supabase real; si un supuesto cae, se corrige ACÁ y en el puerto, no en el test:
 *  [S1] createUser con un email ya registrado (sin distinguir mayúsculas) → email_exists.
 *  [S2] GoTrue guarda el email normalizado (minúsculas).
 *  [S3] recovery sobre un email sin cuenta → not_found, y no crea a nadie.
 *  [S4] magiclink sobre un email sin cuenta → GoTrue CREA la cuenta sin confirmar y
 *       emite un token de confirmación con verification_type "signup" (el d.ts de
 *       auth-js: «generateLink() handles the creation of the user for signup, invite
 *       and magiclink»). Se modela lo que obliga al caller a hacerse cargo de la
 *       cuenta creada (lo conservador): un caller que creyera «sin cuenta → error»
 *       dejaría usuarios fantasma sin enterarse.
 *  [S5] magiclink / recovery sobre una cuenta existente → su mismo type.
 *  [S6] signup: sin cuenta exige password (sin él → error de validación); sobre una
 *       cuenta SIN confirmar re-emite sin password; sobre una confirmada → email_exists.
 *  [S7] invite: sin cuenta la crea; sin confirmar re-emite; confirmada → email_exists.
 *  [S8] password de menos de 6 caracteres → weak_password (mínimo por defecto de
 *       Supabase; el proyecto puede exigir más).
 *  [S9] getUser / updateUserById / deleteUser de un id inexistente → not_found.
 *  [S10] ban_duration "none" desbanea; "<n>h|m|s" banea hasta now + n.
 *  [S11] updateUserById con emailConfirm:false NO des-confirma (GoTrue solo
 *        confirma con true).
 *  [S12] (PL-2a, `AuthAdminMfaPort`) admin.mfa.listFactors de un usuario sin factores → lista vacía (no error);
 *        deleteFactor de un factor que no es de ese usuario → not_found.
 *
 * OTP por email del portal (PP-OTP-PORT, §33 C-PP2; `AuthAdminOtpPort` + `authClient().auth.verifyOtp`):
 *  [S13] `generateLink` trae `properties.email_otp` de 6 a 8 dígitos («Email OTP Length»; PP-ZF1/ZA-1: 8 es lo
 *        recomendado, 6 el default de Supabase; el fake emite `otpLength`, 6 por defecto), del MISMO token que el `hashed_token`
 *        (hashed_token = sha224(email + código) en hex). `generateEmailOtp` = magiclink → con email sin cuenta la crea
 *        sin confirmar y sale como `signup` ([S4]) → `newUser`.
 *  [S14] `verifyOtp({ type: "email", email, token })` acepta el código de un usuario NUEVO, confirma el email y abre
 *        sesión. GoTrue busca el token en confirmation_token y en recovery_token: sirve para los dos.
 *  [S15] Un solo uso: canjeado, el mismo código da 403 `otp_expired`.
 *  [S16] Un `generateLink` nuevo pisa el token anterior DEL MISMO TIPO de GoTrue (signup/invite → confirmation_token;
 *        magiclink/recovery sobre cuenta existente → recovery_token): sobre una cuenta confirmada, el código viejo
 *        muere, y un link mágico nuevo mata el código pendiente (y viceversa).
 *        [S16n] Cuenta NUEVA: el 1.er código sale como signup (confirmation_token) y el 2.º como magiclink
 *        (recovery_token): el 1.º SIGUE VIVO (lo conservador; la app «mata» el viejo con `supersededAt`, no con GoTrue).
 *  [S17] Dentro de los 60 s, el `generateLink` ADMIN re-emite sin rate limit (el «Email rate limit / 60 s» de
 *        Supabase es de los endpoints públicos que mandan mail). La alternativa se modela con `resendThrottleMs`.
 *  Además (no los verifica el script, son de configuración): el token vence a `otpExpSeconds` (3600, la expiración
 *  compartida de Supabase; la app corta a los 10 min); código incorrecto, usado, reemplazado, vencido o email sin
 *  cuenta → el MISMO 403 `otp_expired` («Token has expired or is invalid»: GoTrue no distingue); cuenta baneada →
 *  `user_banned`.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import type {
  AuthAdminErrorCode,
  AuthAdminMfaPort,
  AuthAdminOtpPort,
  AuthAdminPort,
  AuthAdminResult,
  AuthFactorLite,
  AuthUserLite,
  EmailOtpIssue,
} from "@/lib/identity/auth-admin";

export type GotrueFakeMethod = keyof AuthAdminPort | keyof AuthAdminMfaPort | keyof AuthAdminOtpPort | "verifyOtp";
export type GotrueFakeCall = { method: GotrueFakeMethod; args: unknown[] };
export type GotrueFakeUser = AuthUserLite & { password: string | null; fullName: string | null };
export type GotrueFakeLink = {
  type: "signup" | "magiclink" | "recovery" | "invite";
  verificationType: "signup" | "magiclink" | "recovery" | "invite" | "email";
  email: string;
  hashedToken: string;
  /** PP-OTP-PORT [S13]: el `properties.email_otp` del mismo token (el test lo lee acá o con `lastOtp`). */
  emailOtp: string;
  /** Columna de GoTrue donde quedó el token ([S16]): confirmation_token o recovery_token. */
  slot: "confirmation" | "recovery";
  userId: string;
  redirectTo: string | undefined;
};

type VerificationType = GotrueFakeLink["verificationType"];
type Slot = GotrueFakeLink["slot"];
type LiveToken = { otp: string; hashedToken: string; sentAt: number };

/** Respuesta de `verifyOtp` con la forma de supabase-js (`AuthResponse`): no tira, devuelve `error`. */
export type GotrueFakeVerifyResponse =
  | {
      data: {
        user: {
          id: string;
          email: string;
          email_confirmed_at: string | null;
          last_sign_in_at: string | null;
          created_at: string;
          user_metadata: { full_name: string | null };
        };
        session: { access_token: string; refresh_token: string; token_type: "bearer"; expires_in: number };
      };
      error: null;
    }
  | {
      data: { user: null; session: null };
      error: { name: "AuthApiError"; status: number; code: string; message: string; __isAuthError: true };
    };

export type GotrueFakeVerifyParams =
  | { email: string; token: string; type: "email" }
  | { token_hash: string; type: "email" | "magiclink" | "recovery" | "signup" | "invite" };

export class GotrueFake implements AuthAdminPort, AuthAdminMfaPort, AuthAdminOtpPort {
  readonly calls: GotrueFakeCall[] = [];
  /** PL-2a: factores MFA por userId (se siembran a mano; los borra `deleteFactor`). */
  readonly factors = new Map<string, AuthFactorLite[]>();
  /** Usuarios por id. Se puede sembrar a mano o con `createUser`. */
  readonly users = new Map<string, GotrueFakeUser>();
  /** Links emitidos por `generateLink`, en orden (el test lee el `hashedToken`). */
  readonly links: GotrueFakeLink[] = [];
  /** Si se setea, el próximo `generateLink` OK devuelve este verification_type (y se limpia). */
  forceVerificationTypeNext: VerificationType | null = null;

  /** PP-OTP-PORT: sesiones abiertas por `verifyOtp` (userId), en orden. */
  readonly sessions: Array<{ userId: string; via: "email" | "token_hash" }> = [];

  private readonly now: () => Date;
  private readonly minPasswordLength: number;
  private readonly otpCode: () => string;
  private readonly otpExpSeconds: number;
  private readonly resendThrottleMs: number;
  private failures: Array<{ code: AuthAdminErrorCode; method?: GotrueFakeMethod }> = [];
  /** Tokens vivos por usuario y columna de GoTrue ([S16]). */
  private readonly tokens = new Map<string, Partial<Record<Slot, LiveToken>>>();

  /**
   * - `otpCode`: generador del código (default: `otpLength` dígitos al azar, como GoTrue). Un test que necesita códigos
   *   fijos lo pasa.
   * - `otpLength`: «Email OTP Length» del proyecto (PP-ZF1, ZA-1): 6 (default de Supabase) a 8 (lo recomendado).
   * - `otpExpSeconds`: vencimiento del token en GoTrue (default 3600, la «Email OTP Expiration» de Supabase).
   * - `resendThrottleMs`: si > 0, un 2.º token en la misma columna dentro de esa ventana → `rate_limited` (la
   *   alternativa de [S17]; default 0 = re-emite, lo que se supone de GoTrue admin).
   */
  constructor(
    opts: {
      now?: () => Date;
      minPasswordLength?: number;
      otpCode?: () => string;
      otpLength?: 6 | 7 | 8;
      otpExpSeconds?: number;
      resendThrottleMs?: number;
    } = {}
  ) {
    this.now = opts.now ?? (() => new Date());
    this.minPasswordLength = opts.minPasswordLength ?? 6;
    const len = opts.otpLength ?? 6;
    this.otpCode = opts.otpCode ?? (() => String(randomInt(0, 10 ** len)).padStart(len, "0"));
    this.otpExpSeconds = opts.otpExpSeconds ?? 3600;
    this.resendThrottleMs = opts.resendThrottleMs ?? 0;
  }

  /** El último código emitido para ese email (normalizado), o null. Lo que un test «lee del mail». */
  lastOtp(email: string): string | null {
    const target = email.trim().toLowerCase();
    for (let i = this.links.length - 1; i >= 0; i--) if (this.links[i].email === target) return this.links[i].emailOtp;
    return null;
  }

  /** La próxima llamada (o la próxima a `method`) falla con `code`. Se pueden encolar varias. */
  failNext(code: AuthAdminErrorCode, method?: GotrueFakeMethod): void {
    this.failures.push({ code, method });
  }

  private record(method: GotrueFakeMethod, args: unknown[]): AuthAdminResult<never> | null {
    this.calls.push({ method, args });
    const i = this.failures.findIndex((f) => !f.method || f.method === method);
    if (i === -1) return null;
    const [f] = this.failures.splice(i, 1);
    return { ok: false, code: f.code, message: `fake: ${f.code}` };
  }

  private err(code: AuthAdminErrorCode, message: string): { ok: false; code: AuthAdminErrorCode; message: string } {
    return { ok: false, code, message };
  }

  private lite(u: GotrueFakeUser): AuthUserLite {
    return {
      id: u.id,
      email: u.email,
      emailConfirmedAt: u.emailConfirmedAt,
      lastSignInAt: u.lastSignInAt,
      createdAt: u.createdAt,
      bannedUntil: u.bannedUntil,
    };
  }

  private byEmail(email: string): GotrueFakeUser | undefined {
    const target = email.trim().toLowerCase();
    for (const u of this.users.values()) if (u.email === target) return u;
    return undefined;
  }

  private insert(email: string, p: { password: string | null; confirmed: boolean; fullName: string | null }) {
    const now = this.now().toISOString();
    const u: GotrueFakeUser = {
      id: randomUUID(),
      email: email.trim().toLowerCase(),
      emailConfirmedAt: p.confirmed ? now : null,
      lastSignInAt: null,
      createdAt: now,
      bannedUntil: null,
      password: p.password,
      fullName: p.fullName,
    };
    this.users.set(u.id, u);
    return u;
  }

  private weak(password: string | undefined): boolean {
    return password !== undefined && password.length < this.minPasswordLength;
  }

  async createUser(p: { email: string; password?: string; emailConfirm: boolean; fullName?: string | null }) {
    const injected = this.record("createUser", [p]);
    if (injected) return injected;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim())) return this.err("error", "email inválido");
    if (this.byEmail(p.email)) return this.err("email_exists", "A user with this email address has already been registered");
    if (this.weak(p.password)) return this.err("weak_password", "Password should be at least 6 characters");
    const u = this.insert(p.email, {
      password: p.password ?? null,
      confirmed: p.emailConfirm,
      fullName: p.fullName?.trim() || null,
    });
    return { ok: true as const, data: this.lite(u) };
  }

  async deleteUser(id: string): Promise<AuthAdminResult<null>> {
    const injected = this.record("deleteUser", [id]);
    if (injected) return injected;
    if (!this.users.delete(id)) return this.err("not_found", "User not found");
    return { ok: true, data: null };
  }

  /** BC4 ZA-5: revocación de sesiones por jwt (no se valida el jwt: el test afirma la llamada con `calls`). */
  async signOut(jwt: string, scope: "global" | "local" | "others"): Promise<AuthAdminResult<null>> {
    const injected = this.record("signOut", [jwt, scope]);
    if (injected) return injected;
    return { ok: true, data: null };
  }

  async updateUserById(
    id: string,
    p: { password?: string; emailConfirm?: boolean; fullName?: string | null; banDuration?: string | "none" }
  ) {
    const injected = this.record("updateUserById", [id, p]);
    if (injected) return injected;
    const u = this.users.get(id);
    if (!u) return this.err("not_found", "User not found");
    if (this.weak(p.password)) return this.err("weak_password", "Password should be at least 6 characters");
    let bannedUntil = u.bannedUntil;
    if (p.banDuration !== undefined) {
      if (p.banDuration === "none") bannedUntil = null;
      else {
        const m = /^(\d+)(h|m|s)$/.exec(p.banDuration);
        if (!m) return this.err("error", "invalid ban_duration");
        const ms = Number(m[1]) * (m[2] === "h" ? 3_600_000 : m[2] === "m" ? 60_000 : 1000);
        bannedUntil = new Date(this.now().getTime() + ms).toISOString();
      }
    }
    if (p.password !== undefined) u.password = p.password;
    if (p.emailConfirm === true && !u.emailConfirmedAt) u.emailConfirmedAt = this.now().toISOString();
    if (p.fullName !== undefined) u.fullName = p.fullName?.trim() || null;
    u.bannedUntil = bannedUntil;
    return { ok: true as const, data: this.lite(u) };
  }

  async getUser(id: string) {
    const injected = this.record("getUser", [id]);
    if (injected) return injected;
    const u = this.users.get(id);
    if (!u) return this.err("not_found", "User not found");
    return { ok: true as const, data: this.lite(u) };
  }

  async findUserByEmail(email: string): Promise<AuthAdminResult<AuthUserLite | null>> {
    const injected = this.record("findUserByEmail", [email]);
    if (injected) return injected;
    if (!email.trim()) return { ok: true, data: null };
    const u = this.byEmail(email);
    return { ok: true, data: u ? this.lite(u) : null };
  }

  /** BO2-C: una página en orden de alta (Map conserva el orden de inserción), como el `listUsers` de GoTrue. */
  async listUsers(p: { page: number; perPage: number }): Promise<AuthAdminResult<{ users: AuthUserLite[] }>> {
    const injected = this.record("listUsers", [p]);
    if (injected) return injected;
    const all = [...this.users.values()].map((u) => this.lite(u));
    return { ok: true, data: { users: all.slice((p.page - 1) * p.perPage, p.page * p.perPage) } };
  }

  async generateLink(p: {
    type: "signup" | "magiclink" | "recovery" | "invite";
    email: string;
    password?: string;
    redirectTo?: string;
  }) {
    const injected = this.record("generateLink", [p]);
    if (injected) return injected;
    const r = this.emit(p);
    if (!r.ok) return r;
    // Como el puerto real: el `email_otp` NO sale por acá (solo por `generateEmailOtp`, C-PP2).
    return {
      ok: true as const,
      data: { hashedToken: r.link.hashedToken, verificationType: r.link.verificationType, userId: r.link.userId as string | null },
    };
  }

  /** PP-OTP-PORT [S13]: el código del portal = un magiclink del que se devuelve solo el `email_otp`. */
  async generateEmailOtp(email: string): Promise<AuthAdminResult<EmailOtpIssue>> {
    const injected = this.record("generateEmailOtp", [email]);
    if (injected) return injected;
    const r = this.emit({ type: "magiclink", email });
    if (!r.ok) return r;
    return { ok: true, data: { otp: r.link.emailOtp, userId: r.link.userId, newUser: r.link.verificationType === "signup" } };
  }

  /** Lógica común de `admin.generateLink` (supuestos S3-S8, S13, S16, S17). */
  private emit(p: {
    type: "signup" | "magiclink" | "recovery" | "invite";
    email: string;
    password?: string;
    redirectTo?: string;
  }): { ok: true; link: GotrueFakeLink } | { ok: false; code: AuthAdminErrorCode; message: string } {
    let u = this.byEmail(p.email);
    let verificationType: VerificationType = p.type;
    let created: GotrueFakeUser | null = null;
    switch (p.type) {
      case "recovery":
        if (!u) return this.err("not_found", "User with this email not found");
        break;
      case "magiclink":
        if (!u) {
          u = created = this.insert(p.email, { password: null, confirmed: false, fullName: null });
          verificationType = "signup";
        }
        break;
      case "signup":
        if (u) {
          if (u.emailConfirmedAt) return this.err("email_exists", "A user with this email address has already been registered");
        } else {
          if (!p.password) return this.err("error", "Signup requires a valid password");
          if (this.weak(p.password)) return this.err("weak_password", "Password should be at least 6 characters");
          u = created = this.insert(p.email, { password: p.password, confirmed: false, fullName: null });
        }
        break;
      case "invite":
        if (u) {
          if (u.emailConfirmedAt) return this.err("email_exists", "A user with this email address has already been registered");
        } else {
          u = created = this.insert(p.email, { password: null, confirmed: false, fullName: null });
        }
        break;
    }
    if (this.forceVerificationTypeNext) {
      verificationType = this.forceVerificationTypeNext;
      this.forceVerificationTypeNext = null;
    }
    const slot: Slot = verificationType === "magiclink" || verificationType === "recovery" ? "recovery" : "confirmation";
    const nowMs = this.now().getTime();
    const live = this.tokens.get(u.id) ?? {};
    const prev = live[slot];
    if (this.resendThrottleMs > 0 && prev && nowMs - prev.sentAt < this.resendThrottleMs) {
      if (created) this.users.delete(created.id);
      return this.err("rate_limited", "For security purposes, you can only request this after 60 seconds.");
    }
    const email = u.email ?? p.email.trim().toLowerCase();
    const otp = this.otpCode();
    // GoTrue guarda sha224(email+otp) en hex (56 caracteres): el link y el código son el MISMO token.
    const hashedToken = createHash("sha224").update(email + otp).digest("hex");
    live[slot] = { otp, hashedToken, sentAt: nowMs };
    this.tokens.set(u.id, live);
    const link: GotrueFakeLink = {
      type: p.type,
      verificationType,
      email,
      hashedToken,
      emailOtp: otp,
      slot,
      userId: u.id,
      redirectTo: p.redirectTo,
    };
    this.links.push(link);
    return { ok: true, link };
  }

  // ── Canje (PP-OTP-PORT) ────────────────────────────────────────────────────

  /**
   * Cliente con la forma de supabase-js para el canje (`createOtpPort({ client: () => fake.authClient() })`, o el mock
   * de `@/lib/supabase/server` en integración). Solo `auth.verifyOtp`.
   */
  authClient(): { auth: { verifyOtp: (p: GotrueFakeVerifyParams) => Promise<GotrueFakeVerifyResponse> } } {
    return { auth: { verifyOtp: (p) => this.verifyOtp(p) } };
  }

  /** `POST /verify` de GoTrue: por `email` + `token` (type email, S14-S16) o por `token_hash` (el link de `/auth/confirm`). */
  async verifyOtp(p: GotrueFakeVerifyParams): Promise<GotrueFakeVerifyResponse> {
    this.calls.push({ method: "verifyOtp", args: [p] });
    const i = this.failures.findIndex((f) => !f.method || f.method === "verifyOtp");
    if (i !== -1) {
      const [f] = this.failures.splice(i, 1);
      return f.code === "rate_limited"
        ? this.verifyErr(429, "over_request_rate_limit", "Request rate limit reached")
        : this.verifyErr(500, "unexpected_failure", `fake: ${f.code}`);
    }
    const nowMs = this.now().getTime();
    let hit: { u: GotrueFakeUser; slot: Slot; tok: LiveToken } | null = null;
    if ("token_hash" in p) {
      for (const [userId, live] of this.tokens) {
        for (const slot of ["confirmation", "recovery"] as const) {
          const tok = live[slot];
          const u = this.users.get(userId);
          if (tok && u && tok.hashedToken === p.token_hash) hit = { u, slot, tok };
        }
      }
    } else {
      const u = this.byEmail(p.email);
      const live = u ? this.tokens.get(u.id) : undefined;
      if (u && live) {
        // [S14] type email: GoTrue prueba confirmation_token y recovery_token.
        for (const slot of ["confirmation", "recovery"] as const) {
          const tok = live[slot];
          if (tok && tok.otp === p.token) hit = { u, slot, tok };
        }
      }
    }
    if (!hit || nowMs - hit.tok.sentAt > this.otpExpSeconds * 1000) {
      return this.verifyErr(403, "otp_expired", "Token has expired or is invalid");
    }
    const { u, slot } = hit;
    if (u.bannedUntil && new Date(u.bannedUntil).getTime() > nowMs) {
      return this.verifyErr(400, "user_banned", "User is banned");
    }
    // [S15] un solo uso: se borra la columna canjeada.
    const live = this.tokens.get(u.id) ?? {};
    delete live[slot];
    const nowIso = new Date(nowMs).toISOString();
    if (!u.emailConfirmedAt) u.emailConfirmedAt = nowIso;
    u.lastSignInAt = nowIso;
    this.sessions.push({ userId: u.id, via: "token_hash" in p ? "token_hash" : "email" });
    return {
      data: {
        user: {
          id: u.id,
          email: u.email ?? "",
          email_confirmed_at: u.emailConfirmedAt,
          last_sign_in_at: u.lastSignInAt,
          created_at: u.createdAt,
          user_metadata: { full_name: u.fullName },
        },
        session: {
          access_token: `fake-access.${u.id}.${this.sessions.length}`,
          refresh_token: `fake-refresh.${u.id}.${this.sessions.length}`,
          token_type: "bearer",
          expires_in: 3600,
        },
      },
      error: null,
    };
  }

  private verifyErr(status: number, code: string, message: string): GotrueFakeVerifyResponse {
    return {
      data: { user: null, session: null },
      error: { name: "AuthApiError", status, code, message, __isAuthError: true },
    };
  }

  // ── MFA admin (PL-2a) ──────────────────────────────────────────────────────

  async listFactors(userId: string): Promise<AuthAdminResult<AuthFactorLite[]>> {
    const injected = this.record("listFactors", [userId]);
    if (injected) return injected;
    return { ok: true, data: (this.factors.get(userId) ?? []).map((f) => ({ ...f })) };
  }

  async deleteFactor(userId: string, factorId: string): Promise<AuthAdminResult<null>> {
    const injected = this.record("deleteFactor", [userId, factorId]);
    if (injected) return injected;
    const list = this.factors.get(userId) ?? [];
    if (!list.some((f) => f.id === factorId)) return this.err("not_found", "Factor not found");
    this.factors.set(userId, list.filter((f) => f.id !== factorId));
    return { ok: true, data: null };
  }
}

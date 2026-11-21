import "server-only";
import type { GenerateLinkParams, SupabaseClient, User } from "@supabase/supabase-js";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { normalizeEmail } from "@/lib/email-match";
import { logger } from "@/lib/logger";

/**
 * Puerto de Auth admin (IAM-0d, contrato C-IAM3): el ÚNICO lugar de la app que
 * llama a `supabase.auth.admin.*`.
 *
 * Por qué existe:
 *  - ADR del bloque IAM (plan §19.4): «la app manda todos los mails; Supabase solo
 *    emite tokens». Las altas, invitaciones, resets y magic links pasan a
 *    `createUser` / `generateLink` (que NO mandan nada) + mail propio. Concentrar
 *    `auth.admin` acá hace verificable esa regla: lo que no pasa por este puerto
 *    (`inviteUserByEmail`, `signUp`, `resetPasswordForEmail`) no se usa.
 *  - supabase-js NO tira: devuelve `{ error }`. Cada caller lo traducía a su
 *    manera (o no lo miraba: `scripts/create-tenant.ts` buscaba el «already» en
 *    el texto). Acá todo error vuelve como `{ ok:false, code }` con un código
 *    cerrado, y el puerto nunca tira (ni con fetch caído ni sin service key).
 *  - Testeable: `__setAuthAdminForTests` inyecta el fake de GoTrue
 *    (`tests/helpers/gotrue-fake.ts`) y los flujos de IAM-2/3 corren enteros en
 *    unit. Los supuestos del fake los verifica `scripts/diagnose-auth.ts` contra
 *    Supabase real.
 *
 * Mismo patrón que Traze `app/lib/auth-admin.ts` (BC-W2), con dos diferencias:
 * los códigos son los de C-IAM3 (no los de Traze) y `findUserByEmail` es nuevo.
 */

export type AuthUserLite = {
  id: string;
  email: string | null;
  emailConfirmedAt: string | null;
  lastSignInAt: string | null;
  createdAt: string;
  bannedUntil: string | null;
  /**
   * GA SET-3K (C-SET11, D-SET-17): proveedores con los que entra la cuenta (`app_metadata.providers`: `"email"`,
   * `"google"`, `"facebook"`…), en minúsculas y sin repetidos. Opcional en el TIPO solo para no romper los puertos a mano
   * de los tests de IAM (construyen `AuthUserLite` enteros): el puerto real y el fake de GoTrue lo traen SIEMPRE.
   * Ausente = no se sabe: quien decide con él (`oauthProvidersOf`, `lib/account-security-internal.ts`) falla cerrado.
   */
  providers?: string[];
};
export type AuthAdminErrorCode = "email_exists" | "not_found" | "weak_password" | "rate_limited" | "config" | "error";
export type AuthAdminResult<T> = { ok: true; data: T } | { ok: false; code: AuthAdminErrorCode; message: string };
export interface AuthAdminPort {
  createUser(p: {
    email: string;
    password?: string;
    emailConfirm: boolean;
    fullName?: string | null;
  }): Promise<AuthAdminResult<AuthUserLite>>;
  deleteUser(id: string): Promise<AuthAdminResult<null>>;
  /**
   * BC4 ZA-5: revoca en GoTrue las sesiones del dueño del `jwt` (`global` = los refresh tokens de TODOS sus dispositivos)
   * sin escribir cookies (es la API admin, no el cliente de la sesión). La usa la baja de cuenta del portal: cerrar la
   * sesión con el cliente de cookies adentro de la server action re-renderizaba /portal/ajustes sin sesión (ARC-E2E-H1).
   */
  signOut(jwt: string, scope: "global" | "local" | "others"): Promise<AuthAdminResult<null>>;
  /**
   * GA SET-3K (C-SET21): `email` cambia el email de acceso EN EL ACTO ([S20]: sin mail de Supabase, se entra con el nuevo
   * y no con el viejo); va normalizado y SIEMPRE con `email_confirm: true` (un email cambiado sin confirmar dejaría la
   * cuenta sin poder entrar). Un email de otra cuenta → `email_exists` sin cambiar nada ([S21]). Solo lo llama
   * `lib/account-security-internal.ts` (guard `[GA-SET-3K-9]`), después de que el link llegó a ese buzón Y la sesión es
   * de la cuenta.
   */
  updateUserById(
    id: string,
    p: {
      password?: string;
      emailConfirm?: boolean;
      fullName?: string | null;
      banDuration?: string | "none";
      email?: string;
    }
  ): Promise<AuthAdminResult<AuthUserLite>>;
  getUser(id: string): Promise<AuthAdminResult<AuthUserLite>>;
  findUserByEmail(email: string): Promise<AuthAdminResult<AuthUserLite | null>>; // pagina listUsers; match exacto normalizado
  /**
   * BO2-C: UNA página de usuarios de Auth (`page` desde 1). La usa la salud de la plataforma para los detectores
   * que necesitan el padrón completo (huérfanos de Auth, emails distintos); el que pagina es el caller. Página
   * con menos de `perPage` = última.
   */
  listUsers(p: { page: number; perPage: number }): Promise<AuthAdminResult<{ users: AuthUserLite[] }>>;
  generateLink(p: {
    type: "signup" | "magiclink" | "recovery" | "invite";
    email: string;
    password?: string;
    redirectTo?: string;
  }): Promise<
    AuthAdminResult<{
      hashedToken: string;
      verificationType: "signup" | "magiclink" | "recovery" | "invite" | "email";
      userId: string | null;
    }>
  >;
}

/**
 * Mensajes en voseo, mostrables tal cual (sin nombrar al proveedor). El texto
 * crudo de GoTrue no sale de acá: va al log, sin PII.
 */
const MESSAGES: Record<AuthAdminErrorCode, string> = {
  email_exists: "Ese email ya tiene una cuenta.",
  not_found: "La cuenta no existe.",
  weak_password: "La contraseña es demasiado débil. Elegí una más larga y menos previsible.",
  rate_limited: "Demasiados intentos seguidos. Esperá unos minutos y volvé a probar.",
  config: "El servicio de cuentas no está configurado en este entorno.",
  error: "No pudimos completar la operación con la cuenta. Probá de nuevo en unos minutos.",
};

/** Tamaño de página de `listUsers` (el máximo que acepta GoTrue). */
const LIST_PER_PAGE = 1000;
/**
 * Tope de páginas de `findUserByEmail` (100k cuentas). Es un freno contra un
 * bucle infinito si GoTrue devolviera siempre páginas llenas; muy por encima de
 * lo que va a tener la app. Al pasarlo se devuelve `error`, nunca `null`: un
 * «no existe» falso haría que el caller cree una cuenta duplicada.
 */
const LIST_MAX_PAGES = 100;

const VERIFICATION_TYPES = new Set(["signup", "magiclink", "recovery", "invite", "email"] as const);
type VerificationType = "signup" | "magiclink" | "recovery" | "invite" | "email";

type AuthErrorLike = { code?: unknown; status?: unknown; message?: unknown; name?: unknown };

/**
 * Traduce un error de supabase-js (devuelto o lanzado) a un código de C-IAM3.
 * Duck-typing por `code`/`status`/`message` y no `instanceof AuthApiError`
 * (frágil entre bundles; mismo criterio que Traze `classifyAuthAdminError`).
 *
 * `email_exists`: GoTrue ≥2.1xx manda `code: "email_exists"` (o
 * `user_already_exists` en algunas rutas); las versiones viejas solo el texto
 * «A user with this email address has already been registered» con 422. El 422
 * SOLO no alcanza: `weak_password` y `validation_failed` también son 422.
 */
export function classifyAuthAdminError(err: unknown): AuthAdminErrorCode {
  if (!err || typeof err !== "object") return "error";
  const e = err as AuthErrorLike;
  const code = typeof e.code === "string" ? e.code : "";
  const status = typeof e.status === "number" ? e.status : undefined;
  const message = typeof e.message === "string" ? e.message : "";
  if (code === "email_exists" || code === "user_already_exists") return "email_exists";
  if (/already (been )?registered/i.test(message)) return "email_exists";
  if (code === "weak_password") return "weak_password";
  if (status === 429 || code === "over_request_rate_limit" || code === "over_email_send_rate_limit") {
    return "rate_limited";
  }
  if (code === "user_not_found" || status === 404) return "not_found";
  return "error";
}

function fail<T>(op: string, err: unknown, opts: { logMessage?: boolean } = {}): AuthAdminResult<T> {
  const code = classifyAuthAdminError(err);
  // Los motivos de negocio (email tomado, clave débil, no existe) los resuelve el
  // caller con el código; lo inesperado queda en el log. Sin email ni password:
  // solo la operación y lo que GoTrue dijo (el logger además redacta emails).
  // PP-OTP-PORT (C-PP2): el camino del OTP pasa `logMessage: false`: el texto crudo de GoTrue podría traer el email
  // («… for ana@…») y C-PP2 pide que no se loguee, no que se loguee y después lo tape `lib/redact.ts`.
  if (code === "error" || code === "rate_limited") {
    const e = (err ?? {}) as AuthErrorLike;
    logger.warn("identity.auth_admin.failed", {
      op,
      code,
      gotrueCode: typeof e.code === "string" ? e.code : undefined,
      status: typeof e.status === "number" ? e.status : undefined,
      message: opts.logMessage !== false && typeof e.message === "string" ? e.message.slice(0, 200) : undefined,
    });
  }
  return { ok: false, code, message: MESSAGES[code] };
}

function configFail<T>(): AuthAdminResult<T> {
  return { ok: false, code: "config", message: MESSAGES.config };
}

/**
 * GA SET-3K: `app_metadata.providers` (GoTrue lo mantiene con cada identidad vinculada) y, si no viene, los
 * `identities[].provider`. Minúsculas, sin repetidos, solo identificadores cortos.
 */
export function providersOfUser(u: Pick<User, "app_metadata" | "identities">): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && /^[a-z0-9_-]{1,32}$/i.test(v)) out.add(v.toLowerCase());
  };
  const meta = (u.app_metadata ?? {}) as Record<string, unknown>;
  if (Array.isArray(meta.providers)) meta.providers.forEach(add);
  else add(meta.provider);
  for (const i of u.identities ?? []) add(i?.provider);
  return [...out].sort();
}

function toLite(u: User): AuthUserLite {
  // GoTrue devuelve `""` (no null) en email de cuentas solo-teléfono; `banned_until`
  // no viene en el tipo `User` de todas las versiones, se lee igual.
  const raw = u as User & { banned_until?: string | null };
  return {
    id: u.id,
    email: u.email ? u.email : null,
    emailConfirmedAt: u.email_confirmed_at ?? null,
    lastSignInAt: u.last_sign_in_at ?? null,
    createdAt: u.created_at,
    bannedUntil: raw.banned_until ?? null,
    providers: providersOfUser(u),
  };
}

function cleanName(fullName: string | null | undefined): string | null | undefined {
  if (fullName === undefined || fullName === null) return fullName;
  const t = fullName.trim();
  return t.length ? t : null;
}

/** Corre `fn` con el cliente admin; sin cliente → `config`; si tira → `error`. Nunca tira. */
async function withClient<T>(
  op: string,
  fn: (c: SupabaseClient) => Promise<AuthAdminResult<T>>,
  opts: { logMessage?: boolean } = {}
): Promise<AuthAdminResult<T>> {
  let client: SupabaseClient | null;
  try {
    client = getSupabaseAdminClient();
  } catch (e) {
    return fail(op, e, opts);
  }
  if (!client) return configFail();
  try {
    return await fn(client);
  } catch (e) {
    return fail(op, e, opts);
  }
}

function userResult(op: string, data: { user: User | null } | null, error: unknown): AuthAdminResult<AuthUserLite> {
  if (error) return fail(op, error);
  if (!data?.user) return fail(op, { message: "respuesta sin usuario" });
  return { ok: true, data: toLite(data.user) };
}

const supabasePort: AuthAdminPort = {
  createUser(p) {
    return withClient("createUser", async (c) => {
      const name = cleanName(p.fullName);
      const { data, error } = await c.auth.admin.createUser({
        email: normalizeEmail(p.email),
        ...(p.password !== undefined ? { password: p.password } : {}),
        email_confirm: p.emailConfirm,
        ...(name ? { user_metadata: { full_name: name } } : {}),
      });
      return userResult("createUser", data, error);
    });
  },

  deleteUser(id) {
    return withClient("deleteUser", async (c) => {
      // Borrado DURO (sin `shouldSoftDelete`): el soft-delete deja el email
      // tomado y una invitación compensada no podría volver a crear la cuenta.
      const { error } = await c.auth.admin.deleteUser(id);
      if (error) return fail("deleteUser", error);
      return { ok: true, data: null };
    });
  },

  signOut(jwt, scope) {
    return withClient("signOut", async (c) => {
      const { error } = await c.auth.admin.signOut(jwt, scope);
      if (error) return fail("signOut", error);
      return { ok: true, data: null };
    });
  },

  updateUserById(id, p) {
    return withClient("updateUserById", async (c) => {
      const attrs: Record<string, unknown> = {};
      if (p.password !== undefined) attrs.password = p.password;
      if (p.emailConfirm !== undefined) attrs.email_confirm = p.emailConfirm;
      // GoTrue mergea `user_metadata` por clave: mandar solo `full_name` no pisa
      // el resto (avatar de Google, etc.). `null` lo borra a propósito.
      if (p.fullName !== undefined) attrs.user_metadata = { full_name: cleanName(p.fullName) ?? null };
      if (p.banDuration !== undefined) attrs.ban_duration = p.banDuration;
      // GA SET-3K (C-SET21): con `email`, confirmado SIEMPRE ([S20]); `emailConfirm: false` no lo des-confirmaría igual
      // ([S11]). Vacío tras normalizar → error sin llamar (GoTrue lo rechazaría con un texto que no es nuestro).
      if (p.email !== undefined) {
        const email = normalizeEmail(p.email);
        if (!email) return fail("updateUserById", { message: "email vacío" });
        attrs.email = email;
        attrs.email_confirm = true;
      }
      const { data, error } = await c.auth.admin.updateUserById(id, attrs);
      return userResult("updateUserById", data, error);
    });
  },

  getUser(id) {
    return withClient("getUser", async (c) => {
      const { data, error } = await c.auth.admin.getUserById(id);
      return userResult("getUser", data, error);
    });
  },

  findUserByEmail(email) {
    return withClient("findUserByEmail", async (c) => {
      // GoTrue admin no tiene «buscar por email»: se pagina `listUsers` y se
      // compara EXACTO (normalizado), nunca con un filtro tipo ILIKE: con
      // comodines `jpere_@…` encontraba a `jperez@…` (hallazgo [A] del 14-oct).
      // C7-ZA-7: se recorren SIEMPRE todas las páginas, encuentre o no: cortar en el acierto hacía que «tomado» tardara
      // menos que «libre» y el tiempo de respuesta del cambio de email (C-SET15.6: misma cara en los dos casos) lo filtraba.
      const target = normalizeEmail(email);
      if (!target) return { ok: true, data: null };
      let listed: Array<Parameters<typeof toLite>[0]> = [];
      let found: Parameters<typeof toLite>[0] | null = null;
      for (let page = 1; page <= LIST_MAX_PAGES; page++) {
        const { data, error } = await c.auth.admin.listUsers({ page, perPage: LIST_PER_PAGE });
        if (error) return fail("findUserByEmail", error);
        listed = data?.users ?? [];
        found ??= listed.find((u) => typeof u.email === "string" && normalizeEmail(u.email) === target) ?? null;
        if (listed.length < LIST_PER_PAGE) return { ok: true, data: found ? toLite(found) : null };
      }
      if (found) return { ok: true, data: toLite(found) };
      return fail("findUserByEmail", { message: `más de ${LIST_MAX_PAGES} páginas de usuarios` });
    });
  },

  listUsers(p) {
    return withClient("listUsers", async (c) => {
      const { data, error } = await c.auth.admin.listUsers({ page: p.page, perPage: p.perPage });
      if (error) return fail("listUsers", error);
      return { ok: true, data: { users: (data?.users ?? []).map(toLite) } };
    });
  },

  generateLink(p) {
    return withClient("generateLink", async (c) => {
      // `signup` exige `password` en el tipo de supabase-js, pero GoTrue solo lo
      // pide al CREAR la cuenta: sobre un usuario sin confirmar re-emite sin él
      // (reenviar verificación). Por eso se omite la clave si no viene, y GoTrue
      // decide (supuesto verificado por diagnose-auth).
      const params = {
        type: p.type,
        email: normalizeEmail(p.email),
        ...(p.password !== undefined ? { password: p.password } : {}),
        ...(p.redirectTo !== undefined ? { options: { redirectTo: p.redirectTo } } : {}),
      } as GenerateLinkParams;
      const { data, error } = await c.auth.admin.generateLink(params);
      if (error) return fail("generateLink", error);
      const hashed = data?.properties?.hashed_token;
      // 200 sin `hashed_token`: en Traze era «pantalla en verde y nadie con acceso».
      // `properties.email_otp` se descarta A PROPÓSITO: el código sale solo por `generateEmailOtp` (abajo, C-PP2).
      if (!hashed) return fail("generateLink", { message: "respuesta sin hashed_token" });
      const returned = data.properties.verification_type as string | undefined;
      const verificationType: VerificationType =
        returned && VERIFICATION_TYPES.has(returned as VerificationType) ? (returned as VerificationType) : p.type;
      return { ok: true, data: { hashedToken: hashed, verificationType, userId: data.user?.id ?? null } };
    });
  },
};

/**
 * MFA del lado ADMIN (PL-2a, C-PL6): listar y borrar los factores de OTRA persona sin su sesión. Lo usan el reset de
 * la 2FA que hace un superadmin (`lib/platform-users.ts`) y, como respaldo, apagar el TOTP propio desde una sesión
 * que pasó la 2FA por email (AAL1: GoTrue no deja `unenroll` de un factor verificado sin AAL2, [M6] de
 * `lib/mfa-port.ts`).
 *
 * Puerto aparte (y no dos métodos más en `AuthAdminPort`) para no romper los puertos a mano de los tests de IAM, que
 * implementan `AuthAdminPort` entero. El fake de GoTrue implementa los dos.
 *
 * SUPUESTOS (auth-js 2.105, `GoTrueAdminMFAApi`; `scripts/diagnose-auth.ts` los puede verificar):
 *  [A1] `auth.admin.mfa.listFactors({ userId })` → `{ factors: Factor[] }` (verificados y no).
 *  [A2] `auth.admin.mfa.deleteFactor({ id, userId })` borra el factor y, si estaba VERIFICADO, GoTrue cierra todas las
 *       sesiones de la persona (doc del d.ts). Para el reset del superadmin es lo buscado; para apagar el propio es un
 *       efecto que la UI avisa.
 */
export type AuthFactorLite = { id: string; factorType: string; status: "verified" | "unverified" };
export interface AuthAdminMfaPort {
  listFactors(userId: string): Promise<AuthAdminResult<AuthFactorLite[]>>;
  deleteFactor(userId: string, factorId: string): Promise<AuthAdminResult<null>>;
}

const supabaseMfaPort: AuthAdminMfaPort = {
  listFactors(userId) {
    return withClient("mfa.listFactors", async (c) => {
      const { data, error } = await c.auth.admin.mfa.listFactors({ userId });
      if (error) return fail("mfa.listFactors", error);
      return {
        ok: true,
        data: (data?.factors ?? []).map((f) => ({
          id: f.id,
          factorType: String(f.factor_type),
          status: f.status === "verified" ? ("verified" as const) : ("unverified" as const),
        })),
      };
    });
  },
  deleteFactor(userId, factorId) {
    return withClient("mfa.deleteFactor", async (c) => {
      const { error } = await c.auth.admin.mfa.deleteFactor({ id: factorId, userId });
      if (error) return fail("mfa.deleteFactor", error);
      return { ok: true, data: null };
    });
  },
};

/**
 * OTP por email del portal (PP-OTP-PORT, §33 C-PP2; plan §5.1 «OTP sin plantilla nueva de Supabase»).
 *
 * `admin.generateLink` devuelve, además del `hashed_token` del link, `properties.email_otp`: el código (6 a 8 dígitos) del
 * MISMO token (GoTrue guarda sha224(email + código) y lo canjea `verifyOtp({ type: "email", email, token })`). Hasta PP
 * el wrapper lo descartaba; ahora sale SOLO por este método, y el `generateLink` de los links sigue sin exponerlo. Así:
 *  - el mail con el código lo manda la app (`lib/email`), sin plantilla nueva en Supabase (decisión 1 de Martin: la PWA
 *    de iPhone no hereda la sesión de un link abierto en Safari);
 *  - un caller de links nunca tiene el código en la mano (no puede loguearlo ni mandarlo por error), y el del OTP nunca
 *    tiene el `hashed_token` (que también abre la sesión, por `/auth/confirm`).
 *
 * Siempre `type: "magiclink"`: sobre un email sin cuenta GoTrue la CREA sin confirmar y emite como `signup` [S4] (→
 * `newUser`), y el canje confirma el email [S14]. Por eso C-PP1 se decide ANTES de llamar acá (W2,
 * `lib/portal-auth-internal.ts`): nunca para un email con Membership, superadmin o deshabilitado.
 *
 * Puerto aparte (como `AuthAdminMfaPort`) y no un método más de `AuthAdminPort`: los puertos a mano de los tests de IAM
 * (`trackingPort` en invite-activation / lg-s-legal-acceptance) implementan `AuthAdminPort` entero y dejarían de compilar.
 *
 * Nunca se loguea el código ni el email (C-PP2): los errores salen solo con `op`, código y status de GoTrue.
 * Supuestos [S13]..[S17] en `tests/helpers/gotrue-fake.ts`, verificados contra Supabase real por `scripts/diagnose-auth.ts`.
 */
export type EmailOtpIssue = {
  /** El código (6 a 8 dígitos, «Email OTP Length»). Es una credencial: va al mail y a ningún otro lado. */
  otp: string;
  userId: string;
  /** GoTrue creó la cuenta en este llamado (verification_type `signup`, [S4]). */
  newUser: boolean;
};
export interface AuthAdminOtpPort {
  generateEmailOtp(email: string): Promise<AuthAdminResult<EmailOtpIssue>>;
}

/**
 * 6 a 8 dígitos ASCII (PP-ZF1, ZA-1: «Email OTP Length» = 8 es lo recomendado, 6 es el default de Supabase; mismos
 * números que `PORTAL_OTP_MIN/MAX_LENGTH` de `lib/identity/otp-port.ts`, que importa este archivo y no al revés). Con 9 o
 * 10 (Supabase deja hasta 10) el código no entra en el form ni en el mail: se trata como `config` (tarea de Martin).
 */
const EMAIL_OTP_RE = /^[0-9]{6,8}$/;

const supabaseOtpPort: AuthAdminOtpPort = {
  generateEmailOtp(email) {
    return withClient(
      "generateEmailOtp",
      async (c) => {
        const { data, error } = await c.auth.admin.generateLink({ type: "magiclink", email: normalizeEmail(email) });
        if (error) return fail("generateEmailOtp", error, { logMessage: false });
        const otp: unknown = data?.properties?.email_otp;
        if (typeof otp !== "string" || !EMAIL_OTP_RE.test(otp)) {
          // Solo el LARGO (dice qué configurar); nunca el valor.
          logger.warn("identity.auth_admin.otp_shape", {
            length: typeof otp === "string" ? otp.length : undefined,
            kind: typeof otp,
          });
          return configFail();
        }
        const userId = data?.user?.id;
        if (!userId) return fail("generateEmailOtp", { message: "respuesta sin usuario" }, { logMessage: false });
        const newUser = (data.properties.verification_type as string | undefined) === "signup";
        return { ok: true, data: { otp, userId, newUser } };
      },
      { logMessage: false }
    );
  },
};

let injectedOtp: AuthAdminOtpPort | null = null;

/** El puerto de OTP admin vigente: el fake si un test lo inyectó; si no, el real. */
export function authAdminOtp(): AuthAdminOtpPort {
  return injectedOtp ?? supabaseOtpPort;
}

/** Solo tests: inyecta un `AuthAdminOtpPort` (el fake de GoTrue); `null` vuelve al real. */
export function __setAuthAdminOtpForTests(p: AuthAdminOtpPort | null): void {
  injectedOtp = p;
}

let injectedMfa: AuthAdminMfaPort | null = null;

/** El puerto MFA admin vigente: el fake si un test lo inyectó; si no, el real. */
export function authAdminMfa(): AuthAdminMfaPort {
  return injectedMfa ?? supabaseMfaPort;
}

/** Solo tests: inyecta un `AuthAdminMfaPort` (el fake de GoTrue); `null` vuelve al real. */
export function __setAuthAdminMfaForTests(p: AuthAdminMfaPort | null): void {
  injectedMfa = p;
}

let injected: AuthAdminPort | null = null;

/** El puerto vigente: el fake si un test lo inyectó; si no, el real sobre `getSupabaseAdminClient()`. */
export function authAdmin(): AuthAdminPort {
  return injected ?? supabasePort;
}

/** Solo tests: inyecta un `AuthAdminPort` (el fake de GoTrue); `null` vuelve al real. */
export function __setAuthAdminForTests(p: AuthAdminPort | null): void {
  injected = p;
}

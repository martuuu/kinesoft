import "server-only";
/**
 * GA SET-3K (C-SET12) · «¿Esta es la contraseña actual?» sin tocar la sesión.
 *
 * Por qué existe (hallazgo de §0.5 del diseño de SET): `updatePasswordWithRecoverySession` verificaba la contraseña con
 * el cliente de COOKIES (`getSupabaseServerClient().auth.signInWithPassword`): eso abre una sesión NUEVA y pisa las
 * cookies `sb-*`. Cambia el `session_id`, y con él dejan de valer `kine_2fa` y `kine_stepup` (atadas a esa sesión,
 * `lib/two-factor-cookie.ts`): con la 2FA prendida, cambiar la clave te mandaba a `/verificar-acceso`.
 *
 * Acá: un cliente de Auth PROPIO, con la anon key y sin persistencia (`persistSession`, `autoRefreshToken` y
 * `detectSessionInUrl` en false: la sesión descartable vive en memoria de este llamado y no escribe ninguna cookie).
 * Si entra, se cierra ESA sesión con `signOut({ scope: "local" })` (revoca solo su refresh token; las demás sesiones
 * del usuario siguen, [S24]). Invariante `[GA-SET-3K-1]`.
 *
 * Nunca tira. Nunca loguea el email ni la contraseña: solo el código y el status de GoTrue. El tope de intentos lo
 * cuenta el caller ANTES de llamar (T10).
 *
 * Guard `[GA-SET-3K-2]`: `signInWithPassword(` aparece solo en el login, en la activación de una invitación y acá.
 */
import { AuthClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

export type PasswordCheck = "ok" | "wrong" | "rate_limited" | "unavailable";

type AuthErrorLike = { code?: unknown; status?: unknown; message?: unknown };

/** Lo mínimo de `AuthClient` que se usa (el fake de GoTrue lo implementa, `tests/helpers/gotrue-fake.ts`). */
export type PasswordCheckClient = {
  signInWithPassword(p: { email: string; password: string }): Promise<{
    data: { session: { access_token: string } | null } | null;
    error: AuthErrorLike | null;
  }>;
  signOut(p: { scope: "local" }): Promise<{ error: AuthErrorLike | null }>;
};

let injected: (() => PasswordCheckClient) | null = null;

/** Solo tests: el cliente descartable (el del fake de GoTrue, `fake.passwordCheckClient()`); `null` vuelve al real. */
export function __setPasswordCheckClientForTests(f: (() => PasswordCheckClient) | null): void {
  injected = f;
}

function realClient(): PasswordCheckClient | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return null;
  // `AuthClient` (el `.auth` de supabase-js) y no `createClient`: sin realtime (que en Node < 22 tira al crearse) ni
  // storage. Molde de `scripts/diagnose-auth.ts`.
  return new AuthClient({
    url: `${url.replace(/\/+$/, "")}/auth/v1`,
    headers: { apikey: anon, Authorization: `Bearer ${anon}` },
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  }) as unknown as PasswordCheckClient;
}

/** Pura (exportada para el unit test): el error de `signInWithPassword` → resultado. */
export function classifyPasswordCheckError(err: AuthErrorLike): Exclude<PasswordCheck, "ok"> {
  const code = typeof err.code === "string" ? err.code : "";
  const status = typeof err.status === "number" ? err.status : undefined;
  const message = typeof err.message === "string" ? err.message : "";
  if (status === 429 || code === "over_request_rate_limit") return "rate_limited";
  // GoTrue ≥ 2.1xx: `invalid_credentials` (400). Las viejas: solo el texto «Invalid login credentials» con 400.
  if (code === "invalid_credentials" || /invalid login credentials/i.test(message)) return "wrong";
  // `email_not_confirmed`, `user_banned`, 5xx, red: no es «la clave está mal» y no se dice que lo sea.
  return "unavailable";
}

export async function verifyCurrentPassword(email: string, password: string): Promise<PasswordCheck> {
  const target = (email ?? "").trim().toLowerCase();
  if (!target || !password) return "wrong";
  let client: PasswordCheckClient | null;
  try {
    client = injected ? injected() : realClient();
  } catch {
    client = null;
  }
  if (!client) {
    logger.warn("account.password_check.unavailable", { reason: "config" });
    return "unavailable";
  }
  try {
    const { data, error } = await client.signInWithPassword({ email: target, password });
    if (error) {
      const r = classifyPasswordCheckError(error);
      if (r !== "wrong") {
        logger.warn("account.password_check.failed", {
          result: r,
          gotrueCode: typeof error.code === "string" ? error.code.slice(0, 64) : undefined,
          status: typeof error.status === "number" ? error.status : undefined,
        });
      }
      return r;
    }
    if (!data?.session) return "unavailable";
    // La sesión descartable se cierra: su refresh token nunca salió de este proceso, pero tampoco tiene por qué quedar
    // vivo en GoTrue. Si falla, la verificación ya dio bien: se avisa y se sigue (vence sola con su access token).
    const out = await client.signOut({ scope: "local" });
    if (out?.error) {
      logger.warn("account.password_check.signout_failed", {
        status: typeof out.error.status === "number" ? out.error.status : undefined,
      });
    }
    return "ok";
  } catch (e) {
    logger.warn("account.password_check.failed", { result: "unavailable", name: e instanceof Error ? e.name : typeof e });
    return "unavailable";
  }
}

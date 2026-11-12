import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";
import type { EmailOtpType } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
// Sin Actor todavía (el usuario recién verifica): upsert del UserProfile por
// el canal service, igual que /auth/callback. See lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { confirmContinuePath, isConfirmPostAllowed, parseConfirmParams } from "@/lib/auth-confirm-internal";
import { RECOVERY_COOKIE, RECOVERY_TTL_S, makeRecoveryCookieValue } from "@/lib/recovery-cookie";
import { SUPABASE_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { isPortalSignInNext, linkPortalPatientsOnSignIn } from "@/lib/portal-link-internal";
import { consumePortalClaimOnSignIn } from "@/lib/portal-claim";
import { PORTAL_CLAIM_COOKIE, portalClaimClearCookieOptions } from "@/lib/portal-claim-token";
import { ACTIVE_TENANT_COOKIE, ACTIVE_TENANT_COOKIE_OPTIONS } from "@/lib/active-tenant-cookie";

export const runtime = "nodejs";

/**
 * Landing de los links de email con `token_hash` (A3b-S-auth; resistente a escáneres desde IAM-2c).
 *
 * Quién arma el link: desde IAM-2c la APP (`lib/identity/access-link.ts#buildConfirmUrl`, mail propio por
 * `lib/email`): `${APP_URL}/auth/confirm?token_hash=…&type=…&next=…`. Los links viejos de las plantillas
 * de Supabase tienen la misma forma y siguen funcionando.
 *   - `type`: `signup` / `email` (confirmación de alta), `invite`, `recovery`, `magiclink`. Otro → inválido.
 *   - `next`: path propio o URL absoluta de la app; se sanea siempre (default `/reset` en recovery,
 *     `/dashboard` en el resto). Ver `lib/auth-confirm-internal.ts#parseConfirmParams`.
 *
 * IAM-2c · GET → `/auth/confirm/continuar` → POST. Outlook Safe Links (y otros escáneres) abren el link
 * antes que la persona: si el GET canjeaba, el escáner gastaba el token y la persona veía «el link venció».
 *   - GET: valida la forma y redirige (303) a la página intermedia. NO llama a `verifyOtp`.
 *   - POST (el form de esa página, que se manda solo): chequea el origen, canjea, deja la sesión en
 *     cookies y redirige (303 → el navegador sigue con GET) a `next`.
 *
 * Por qué `token_hash` + `verifyOtp` y no el `?code=` de PKCE: el code de PKCE solo se canjea en el MISMO
 * browser que pidió el mail (el verifier vive en una cookie de ese browser), y la gente abre el mail en el
 * celular → "link inválido". `verifyOtp` no depende de eso.
 *
 * En `recovery` además deja la cookie firmada `ks_recovery` (15 min, httpOnly): es la que habilita a
 * /reset a cambiar la clave SIN pedir la actual (A3c-S-signup; AUDIT §5.20, contrato en
 * `lib/recovery-cookie.ts`). Solo acá y solo tras un `verifyOtp` de recovery exitoso.
 */

function allowedOrigins(url: URL): string[] {
  return [url.origin, env.NEXT_PUBLIC_APP_URL];
}

// `type` (opcional) le dice al login qué salida ofrecer: «olvidé mi contraseña» o «reenviar confirmación» (IAM-2d).
function invalid(url: URL, type?: string): NextResponse {
  const u = new URL("/login?error=link_invalid", url.origin);
  if (type === "recovery") u.searchParams.set("link", "recovery");
  else if (type === "signup" || type === "email") u.searchParams.set("link", "signup");
  return NextResponse.redirect(u, 303);
}

/** GET: NO canjea. Lleva a la página intermedia con los parámetros ya saneados. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const params = parseConfirmParams((k) => url.searchParams.get(k), allowedOrigins(url));
  if (!params) return invalid(url);
  const res = NextResponse.redirect(new URL(confirmContinuePath(params), url.origin), 303);
  // El token viaja en la URL: que ningún intermediario lo cachee ni salga como Referer a otro sitio. El
  // `Referrer-Policy: no-referrer` lo pone `next.config.mjs` (`tokenRedirectReferrerPaths`): mandado acá salían dos
  // valores (Next agrega los de la route después del global; hallazgo 150).
  res.headers.set("Cache-Control", "no-store");
  return res;
}

/** POST: el form de `/auth/confirm/continuar`. Canjea el token, abre la sesión y redirige a `next`. */
export async function POST(req: Request) {
  const url = new URL(req.url);
  const origins = allowedOrigins(url);
  if (!isConfirmPostAllowed(req.headers, origins)) {
    // Un form de otro sitio con un token del atacante dejaría a la víctima logueada en la cuenta ajena.
    logger.warn("auth.confirm.origin_rejected", {
      origin: req.headers.get("origin") === "null" ? "null" : req.headers.get("origin") ? "otro" : "ausente",
      secFetchSite: req.headers.get("sec-fetch-site") ?? "ausente",
    });
    return invalid(url);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return invalid(url);
  }
  const params = parseConfirmParams((k) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  }, origins);
  if (!params) return invalid(url);
  const type = params.type as EmailOtpType;

  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: params.tokenHash });
  if (error || !data.user) {
    // Vencido, ya usado, o de otro proyecto. Desde IAM-2c un escáner ya no lo gasta (solo hace GET).
    logger.warn("auth.confirm.failed", { type, message: error?.message ?? "no_user" });
    return invalid(url, type);
  }
  const user = data.user;

  // Mismo upsert que /auth/callback: el resto de la app asume que el
  // UserProfile existe para toda identidad con sesión.
  // ES4 P4.Z (hallazgo S24v): si OTRO UserProfile ya tiene ese email (cuenta recreada en Supabase con id nuevo), el
  // upsert choca con el único de email (P2002) y el POST respondía 500 con la sesión de GoTrue ya abierta. Mismo
  // tratamiento que /auth/callback: se cierra la sesión local y se vuelve al login con un error genérico.
  try {
    await prisma.userProfile.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        email: (user.email ?? "").toLowerCase(),
        fullName: (user.user_metadata?.full_name as string | undefined) ?? null,
        avatarUrl: (user.user_metadata?.avatar_url as string | undefined) ?? null,
      },
      update: { email: (user.email ?? "").toLowerCase() },
    });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    const { error: signOutError } = await supabase.auth.signOut({ scope: "local" });
    // Sin el email: alcanza con el tipo de link para buscarlo en Supabase.
    logger.warn("auth.confirm.profile_conflict", { type, ...(signOutError ? { signOutError: signOutError.message } : {}) });
    return NextResponse.redirect(new URL("/login?error=oauth_failed", url.origin), 303);
  }

  // PP CLAIM-TRN (C-PP3, R1): con `PORTAL_AUTH_MODE=link` (el default) este es EL ingreso del portal. La prueba
  // `ks_claim` del turnero se canjea antes del vínculo por email (el pedido R1 queda atado al turno). Sin email
  // verificado el reclamo rechaza solo, pero la cookie se gasta igual (una prueba, un intento). Nunca tira.
  await consumePortalClaimOnSignIn({ id: user.id, email: user.email, emailVerified: !!user.email_confirmed_at }, params.next);
  // IAM-3c: el magic link del portal vincula la ficha (Patient.userId) del consultorio del `next` (§5.8). Nunca tira.
  await linkPortalPatientsOnSignIn({ id: user.id, email: user.email, emailVerified: !!user.email_confirmed_at }, params.next);
  // Decisión 6 (14-oct): todo inicio de sesión limpia el consultorio activo; si hay más de uno, la app pregunta.
  cookies().set(ACTIVE_TENANT_COOKIE, "", { ...ACTIVE_TENANT_COOKIE_OPTIONS, maxAge: 0 });

  if (type === "recovery") {
    cookies().set(RECOVERY_COOKIE, makeRecoveryCookieValue(user.id), {
      path: "/",
      httpOnly: true,
      secure: SUPABASE_COOKIE_OPTIONS.secure,
      sameSite: "lax",
      maxAge: RECOVERY_TTL_S,
    });
  }

  // 303: el navegador sigue con un GET (un 307 repetiría el POST en el destino).
  const res = NextResponse.redirect(new URL(params.next, url.origin), 303);
  // Idempotente con el borrado de `consumePortalClaimOnSignIn` (por `cookies()`): con destino al portal no queda prueba.
  if (isPortalSignInNext(params.next)) res.cookies.set(PORTAL_CLAIM_COOKIE, "", portalClaimClearCookieOptions());
  return res;
}

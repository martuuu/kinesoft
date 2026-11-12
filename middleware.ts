import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { SUPABASE_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import {
  SESSION_MODE_COOKIE,
  applySessionCookiePolicy,
  sessionModeCookie,
  sessionModeFromCookie,
} from "@/lib/supabase/session-mode";
import {
  MAINTENANCE_PATH,
  MAINTENANCE_RETRY_AFTER_SECONDS,
  maintenanceDecision,
  maintenanceMode,
} from "@/lib/maintenance";
import { siteHostDecision } from "@/lib/site-host";

/**
 * Edge middleware — three responsibilities:
 *
 *   1. **Tenant slug resolution** for public routes that need it before
 *      auth runs:
 *        - `/c/<slug>/...`         (path-based) → sets `x-tenant-slug` on the
 *          downstream request. **Authenticated server actions ignore this
 *          header entirely** (see `lib/session.ts`) — it is purely a
 *          public-tenant resolution mechanism, not an auth bypass.
 *          Client-supplied values are always stripped first, closing the
 *          header-smuggling vector.
 *        - `<slug>.<SITE_ROOT_DOMAIN>` (CF3 SD-M, §30 D-CF3-11): sede digital
 *          por subdominio, DORMIDA mientras la variable no esté seteada (default
 *          de prod). `/` → rewrite a `/<slug>`, `/logo` → `/<slug>/logo`, el
 *          resto 308 al host principal. Ver `lib/site-host.ts`. Antes acá había
 *          una regla «3 etiquetas» que tomaba el primer label de CUALQUIER host
 *          (incluidas las previews `*.vercel.app`) y seteaba `x-tenant-slug`
 *          sin que nadie lo leyera: se reemplazó, y el subdominio ya no setea
 *          el header.
 *
 *   2. **Request ID minting** for observability. Every request gets an
 *      `x-request-id` header (UUID v4-shaped). If the upstream sent
 *      one (load balancer, browser instrumentation) we keep it — that
 *      lets a single ID trace across systems. Downstream code reads it
 *      via `getRequestContext().requestId` and `logger.span` stamps it
 *      on every line automatically.
 *
 *   3. **Refresh de la sesión de Supabase** (A3b-S-auth). Antes no había
 *      middleware de sesión: el access token (1 h) vencía y, como los server
 *      components no pueden escribir cookies, el refresh nunca se persistía →
 *      "me deslogueó a la hora". Ahora cada request refresca si hace falta y
 *      propaga las cookies nuevas en DOS lados: al request que sigue (así el
 *      server component de este mismo request ya ve el token nuevo) y a la
 *      respuesta (así el browser lo guarda).
 *
 * AUDIT §5.3 (preservar): el strip de `x-tenant-*` y el `x-request-id` se
 * aplican DESPUÉS del refresh, sobre los headers ya con la cookie nueva, así
 * que ningún camino de la sesión los saltea. `/api/webhooks` sigue bypass
 * total (Mercado Pago no trae cookies y no debe pagar el costo).
 *
 * BO5-B — modo mantenimiento (`MAINTENANCE_MODE=on` + redeploy). La decisión es pura (`lib/maintenance.ts`, con
 * la tabla de excepciones testeada); acá solo se aplica. Con `off` el camino es idéntico al de antes. Con `on`:
 *   - lo bloqueado NO refresca la sesión (no se renderiza nada que la use, y durante un mantenimiento no queremos
 *     ir a Supabase); el strip de `x-tenant-*` y el `x-request-id` corren igual, también en el 503;
 *   - páginas → rewrite a /mantenimiento con 503 + Retry-After; `/api/**` → 503 JSON `{ error: "maintenance" }`;
 *   - `/api/health` pasa y lleva `x-maintenance: on` en la respuesta (el monitor lo distingue de una caída).
 * Sin bypass para superadmins: ver la cabecera de `lib/maintenance.ts`.
 */

/**
 * PF-0a: diagnóstico de lentitud (`lib/server-timing.ts` del lado Node). No se importa ese módulo acá: el middleware
 * corre en Edge y aquel usa `node:async_hooks`. Se lee `process.env` directo, como `MAINTENANCE_MODE`.
 */
const PERF_TIMING = process.env.PERF_TIMING === "1";

function newRequestId(): string {
  // crypto.randomUUID is available in the Edge runtime.
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  // Fallback — non-cryptographic but adequate for tracing.
  return Array.from({ length: 4 })
    .map(() => Math.random().toString(36).slice(2, 10))
    .join("-");
}

type CookieToSet = { name: string; value: string; options: Parameters<NextResponse["cookies"]["set"]>[2] };

/**
 * Refresca la sesión si está por vencer. Devuelve las cookies a escribir en
 * la respuesta (vacío si no hubo cambios). Las escribe además en `req.cookies`
 * (que actualiza el header `cookie` del request) para el render de ahora.
 *
 * Usa `getSession()` y no `getUser()` a propósito: acá NO se toma ninguna
 * decisión de acceso (eso lo hacen `getActor()` / el portal con `getUser()`,
 * que valida el JWT contra Supabase). `getSession()` solo va a la red cuando
 * el access token está por vencer y hay que refrescarlo; `getUser()` sumaría
 * un round-trip a Supabase en cada request de la app.
 */
async function refreshSupabaseSession(req: NextRequest): Promise<CookieToSet[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return [];
  // Sin cookie de sesión no hay nada que refrescar: el tráfico anónimo
  // (landing, turnero público) no paga ni la construcción del cliente.
  if (!hasSupabaseSession(req)) return [];

  // «Mantenerme conectado» (tanda B): el refresh reescribe las cookies de sesión con los 400 días de `@supabase/ssr`;
  // con `kine_session_mode=ephemeral` salen sin vencimiento, o la primera hora deshacía la casilla destildada.
  const mode = sessionModeFromCookie(req.cookies.get(SESSION_MODE_COOKIE)?.value);
  const out: CookieToSet[] = [];
  const supabase = createServerClient(url, key, {
    cookieOptions: SUPABASE_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return req.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        for (const { name, value, options } of cookiesToSet) {
          req.cookies.set(name, value);
          out.push({ name, value, options: applySessionCookiePolicy({ ...options, ...SUPABASE_COOKIE_OPTIONS }, mode) });
        }
      },
    },
  });
  try {
    await supabase.auth.getSession();
  } catch {
    // Supabase caído o cookie corrupta: seguimos sin refrescar. El server
    // component va a ver la sesión vieja (o ninguna) y actuar en consecuencia.
  }
  return out;
}

function hasSupabaseSession(req: NextRequest): boolean {
  return req.cookies.getAll().some((c) => c.name.startsWith("sb-"));
}

/**
 * «Mantenerme conectado»: la preferencia `ephemeral` que sobrevive a su sesión (se cerró sesión o venció sin cerrar
 * el navegador) se borra en la próxima navegación, así el siguiente login con Google/Facebook (que no pasa por la
 * casilla y es siempre persistente) no hereda «no mantener» de otra persona. No en `/api/auth/*` ni `/auth/*`: ahí la
 * misma respuesta del route handler escribe la preferencia (o la sesión) y dos Set-Cookie del mismo nombre en la
 * misma respuesta no tienen orden garantizado.
 */
function staleSessionModeCookie(req: NextRequest): CookieToSet | null {
  if (!req.cookies.has(SESSION_MODE_COOKIE) || hasSupabaseSession(req)) return null;
  const p = req.nextUrl.pathname;
  if (p.startsWith("/api/auth/") || p.startsWith("/auth/")) return null;
  const c = sessionModeCookie("persistent");
  return { name: c.name, value: c.value, options: c.options };
}

export async function middleware(req: NextRequest) {
  const url = req.nextUrl;
  const host = req.headers.get("host") ?? "";

  if (url.pathname.startsWith("/_next") || url.pathname.startsWith("/api/webhooks")) {
    return NextResponse.next();
  }

  // Se lee `process.env` directo y no `lib/env.ts`: ese módulo valida todo el entorno al importarse.
  const mode = maintenanceMode(process.env.MAINTENANCE_MODE);
  const maintenance = maintenanceDecision(url.pathname, mode);

  // Primero el refresh: muta `req.cookies` (y con eso el header `cookie`),
  // así la copia de headers de abajo ya lleva el token nuevo.
  // PF-0a (H-SLOW): con PERF_TIMING=1 se mide el refresh y sale en `Server-Timing: mw-session;dur=…` (lo lee
  // `scripts/perf/ttfb.mjs`). Apagado no se toma ningún tiempo. Solo mide: el orden de abajo (AUDIT §5.3) no cambia.
  const mwT0 = PERF_TIMING ? performance.now() : 0;
  const sessionCookies = maintenance === "pass" ? await refreshSupabaseSession(req) : [];
  const staleMode = staleSessionModeCookie(req);
  if (staleMode) sessionCookies.push(staleMode);
  const mwSessionMs = PERF_TIMING ? performance.now() - mwT0 : 0;

  const requestHeaders = new Headers(req.headers);
  // Always strip client-supplied tenant headers — only this middleware may set them.
  requestHeaders.delete("x-tenant-slug");
  requestHeaders.delete("x-tenant-id");

  // Mint or preserve the request ID. Validation: only accept tokens that
  // look like UUIDs or short alphanumeric — protects logs from injection.
  const incomingReqId = req.headers.get("x-request-id");
  const safeReqId =
    incomingReqId && /^[a-zA-Z0-9_-]{8,64}$/.test(incomingReqId)
      ? incomingReqId
      : newRequestId();
  requestHeaders.set("x-request-id", safeReqId);
  // A3c: el layout de la app no recibe el pathname; lo lee de acá para armar
  // `/login?next=…` (siempre pasa por safeNext). Se pisa el que mande el
  // cliente, igual que x-tenant-*.
  requestHeaders.delete("x-pathname");
  requestHeaders.set("x-pathname", req.nextUrl.pathname + req.nextUrl.search);

  // `rewriteTo` (sede por subdominio): misma respuesta que `next()` (request-id, cookies de sesión, no-store), solo
  // que sirve otro pathname sin cambiar la URL del navegador. Los headers de request son los ya stripeados.
  const finish = (rewriteTo?: URL) => {
    const res = rewriteTo
      ? NextResponse.rewrite(rewriteTo, { request: { headers: requestHeaders } })
      : NextResponse.next({ request: { headers: requestHeaders } });
    // Echo the ID on the response too so client-side instrumentation can
    // correlate fetches to server logs.
    res.headers.set("x-request-id", safeReqId);
    if (mode === "on" && url.pathname.startsWith("/api/health")) res.headers.set("x-maintenance", "on");
    if (PERF_TIMING) res.headers.set("server-timing", `mw-session;dur=${mwSessionMs.toFixed(1)}`);
    for (const c of sessionCookies) res.cookies.set(c.name, c.value, c.options);
    if (sessionCookies.length > 0) {
      // Una respuesta con Set-Cookie de sesión no se cachea en ningún CDN.
      res.headers.set("cache-control", "private, no-store");
    }
    return res;
  };

  // BO5-B: después del strip y del request-id (corren en todos los caminos, AUDIT §5.3).
  if (maintenance !== "pass") {
    const unavailable = {
      "x-request-id": safeReqId,
      "retry-after": String(MAINTENANCE_RETRY_AFTER_SECONDS),
      "cache-control": "no-store",
    };
    if (maintenance === "api") {
      return NextResponse.json({ error: "maintenance" }, { status: 503, headers: unavailable });
    }
    const res = NextResponse.rewrite(new URL(MAINTENANCE_PATH, req.url), {
      status: 503,
      request: { headers: requestHeaders },
    });
    for (const [k, v] of Object.entries(unavailable)) res.headers.set(k, v);
    return res;
  }

  // 1) Sede por subdominio (CF3 SD-M). Después del strip y del request-id (AUDIT §5.3: «delete, then set» intacto) y
  // del mantenimiento (con `on` la sede también muestra /mantenimiento). Sin `SITE_ROOT_DOMAIN` → `none` siempre y
  // el camino es el de antes. Sin consultas a la base: si el slug no existe o la sede está apagada, la página
  // `/<slug>` da su 404 estático. `process.env` directo, como `MAINTENANCE_MODE` (lib/env.ts valida todo al importarse).
  const site = siteHostDecision({
    host,
    pathname: url.pathname,
    search: url.search,
    rootDomain: process.env.SITE_ROOT_DOMAIN,
    appUrl: process.env.NEXT_PUBLIC_APP_URL,
  });
  if (site.kind === "rewrite") {
    const target = url.clone();
    target.pathname = site.pathname;
    return finish(target);
  }
  if (site.kind === "redirect") {
    // El turnero, el login y la app viven en el host principal: las cookies de Supabase son host-only
    // (`lib/supabase/cookie-options.ts`), una sesión abierta en el subdominio no existiría allá. Las cookies de un
    // refresh se escriben igual (son de este host) para no perderlas.
    const res = NextResponse.redirect(site.url, 308);
    res.headers.set("x-request-id", safeReqId);
    for (const c of sessionCookies) res.cookies.set(c.name, c.value, c.options);
    if (sessionCookies.length > 0) res.headers.set("cache-control", "private, no-store");
    return res;
  }

  // PP-UI-RSC (C-PP4, H-RSC-UI-1): `GET /booking/<id>/gestionar?t=` se sirve con la route del canje (valida la firma,
  // deja `ks_bm` y responde 303 sin `t`). Rewrite y no redirect: el 303 sale de ESTE GET y la URL con el token no hace
  // un salto más (sin esto la page redirigía con 307 al canje y recién ahí salía el 303). El middleware no verifica
  // nada (edge, sin `node:crypto`): solo elige la route. Va después de la sede por subdominio (un `/booking` en el
  // subdominio se manda primero al host principal, donde vive la cookie) y del mantenimiento (que gana siempre).
  // Test: `[PP-INT-W4-1]` en tests/unit/pp-ui-rsc-e2e-link.test.ts.
  const manageEntry = /^\/booking\/[A-Za-z0-9_-]{1,64}\/gestionar$/.test(url.pathname) && url.searchParams.has("t");
  if (manageEntry) {
    const to = url.clone();
    to.pathname = `${url.pathname}/canje`;
    return finish(to);
  }

  // 2) path: /c/<slug>/...
  const pathMatch = url.pathname.match(/^\/c\/([a-z0-9-]+)(\/|$)/i);
  if (pathMatch) {
    requestHeaders.set("x-tenant-slug", pathMatch[1].toLowerCase());
    return finish();
  }

  return finish();
}

export const config = {
  // MB-0b (C-MB5): los archivos de la PWA quedan FUERA del middleware. Si pasaran, con cookie de sesión saldrían
  // `private, no-store` por el refresh de Supabase y, con `MAINTENANCE_MODE=on`, se reescribirían a la página de
  // mantenimiento con 503: el navegador no actualiza el SW y la instalación falla. Son estáticos sin datos de nadie
  // (sw.js, offline.html, manifest e íconos generados en el build), no necesitan tenant ni sesión. Lo de AUDIT §5.3
  // (strip de x-tenant-*, x-request-id, bypass de webhooks, mantenimiento) sigue igual para todo lo demás.
  // TV-I: `tv/manifest` (el manifest estático de la TV, app/(display)/tv/manifest) por lo mismo: con mantenimiento
  // salía 503. `/tv` sigue pasando (el mantenimiento corta el feed).
  // PV-Z (ZA B4): desde BR-a el ícono de iOS lo genera `app/apple-icon.tsx` y Next lo sirve en `/apple-icon` (sin
  // extensión; el `?<hash>` del `<link>` no es parte del pathname). Antes se excluía solo `apple-icon.png` (el archivo
  // estático de entonces): `/apple-icon` pasaba y en mantenimiento salía 503. Se excluye `/apple-icon`, el `.png`
  // viejo y las variantes `/apple-icon/<id>`; el ancla `(?:/|$)` deja pasar una ruta que solo empiece igual.
  // PP-PWA (§33 §5.1): los manifests del portal (`/portal/manifest.webmanifest`, `/portal/c/<slug>/manifest.webmanifest`)
  // y los íconos del consultorio (`/portal/c/<slug>/icons/…`) por lo mismo: el navegador los pide sin importar la
  // sesión, no llevan datos de nadie y en mantenimiento no pueden salir 503. Anclados (`$`, un segmento de slug):
  // `/portal/c/<slug>/<página>` y `/portal/manifest.webmanifest/x` siguen pasando.
  // Test: tests/unit/pwa-manifest.test.ts compila este matcher con el mismo `getMiddlewareMatchers` del build.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon(?:\\.png)?(?:/|$)|sw\\.js|manifest\\.webmanifest|offline\\.html|icons/|tv/manifest|portal/manifest\\.webmanifest$|portal/c/[^/]+/(?:manifest\\.webmanifest$|icons/[^/]+$)).*)",
  ],
};

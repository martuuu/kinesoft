import { createHash } from "node:crypto";

/** @type {import('next').NextConfig} */

// --- Origin helpers -------------------------------------------------------
// next.config.mjs is plain ESM and cannot import the TS `@/lib/env` module,
// so we read the same env vars straight off process.env here. All values are
// optional; every helper degrades to a safe default so dev never breaks.
const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";

function urlHost(u) {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
}
function urlOrigin(u) {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
}

// VERCEL_ENV lo expone Vercel también en build ("production" | "preview" |
// "development"); local/CI queda sin setear. Es la misma llave que usa el
// fail-fast de lib/env.ts (NODE_ENV=production también vale en Preview y CI).
const isVercelProduction = process.env.VERCEL_ENV === "production";

// Server Actions origin allow-list: the configured public app host, plus
// localhost:3000 everywhere EXCEPT Production (A3b-S-obs): in prod a
// `localhost` origin is never legit, and dejarlo abría la puerta a un POST de
// server action desde un tab local con la cookie de sesión del dominio.
const allowedOrigins = Array.from(
  new Set([isVercelProduction ? "" : "localhost:3000", urlHost(appUrl)].filter(Boolean)),
);

// --- Id del build (CF-RT, §28 E) ------------------------------------------
// El indicador realtime decía «Hay una versión nueva · Recargá» ante CUALQUIER respuesta rara de la action del token,
// y en prod la causa era una action no registrada en el MISMO build: recargar no arreglaba nada. Ahora «versión nueva»
// exige la prueba: el cliente compara el id horneado en su bundle (`NEXT_PUBLIC_BUILD_ID`, vía `env`) con el header
// `x-build-id` de una respuesta fresca (`createBuildChangedProbe` en lib/realtime-client-state.ts).
// - Del commit de Vercel (`VERCEL_GIT_COMMIT_SHA`, expuesto también en build) y NO de `Date.now()` ni del buildId de
//   Next: el build de Next carga esta config en más de un proceso (workers de webpack) y un valor por proceso haría
//   que el header y el bundle no coincidan nunca → «versión nueva» falsa en cada falla. Mismo commit = mismos ids de
//   action (son hash de archivo + export), así que un redeploy del mismo commit no es «versión nueva» y está bien.
// - Hasheado: no publicar el sha del repo en cada respuesta.
// - Sin sha (local, CI) queda vacío: sin header ni id, el cliente nunca dice «versión nueva» por la action (el chunk
//   que no carga sigue siendo `StaleBuildError`, otra señal).
export function buildIdFrom(env) {
  const sha = (env && env.VERCEL_GIT_COMMIT_SHA) || "";
  if (!sha) return "";
  return createHash("sha256").update(`kinesoft-build:${sha}`).digest("hex").slice(0, 16);
}
export const BUILD_ID = buildIdFrom(process.env);

// --- Content-Security-Policy (Report-Only) --------------------------------
// Conservative, non-blocking policy. Report-Only means violations are only
// reported (browser console), never enforced — safe to ship without breaking
// the app while we observe real traffic before flipping to enforcing mode.
const supabaseOrigin = urlOrigin(supabaseUrl); // e.g. https://xxxx.supabase.co
// TV-1c (AUDIT `t5-csp-com-ar`): `*.mercadopago.com` NO matchea `auth.mercadopago.com.ar` ni
// `www.mercadopago.com.ar` (el comodín de CSP cubre subdominios, no un TLD distinto). El OAuth de MP Connect y el
// checkout argentino viven en `.com.ar`: hoy van por navegación de nivel superior (no los rige la CSP), pero el día
// que la global pase a enforcing un redirect de submit o un frame quedaría bloqueado. Se suma junto a cada `.com`.
const MP_FRAME = "https://*.mercadopago.com https://*.mercadopago.com.ar https://*.mercadolibre.com";
const MP = `${MP_FRAME} https://sdk.mercadopago.com`;
const SUPA = [supabaseOrigin, "https://*.supabase.co"].filter(Boolean).join(" ");

/**
 * Origen WebSocket del Realtime de Supabase (SV07b): `https://x.supabase.co` →
 * `wss://x.supabase.co` (`http://127.0.0.1:54321` → `ws://…` en un Supabase
 * local). Antes `connect-src` tenía `wss:` pelado, que habilita un socket a
 * CUALQUIER host: el día que la CSP pase a enforcing, un script inyectado podría
 * sacar datos por ahí. El único socket legítimo de la app es el canal de la
 * agenda (`lib/realtime-client-supabase.ts`); el driver `local` es SSE same-origin
 * ('self'). Sin URL configurada no hay socket posible → sin entrada ws.
 */
export function realtimeWsOrigin(u) {
  try {
    const url = new URL(u);
    if (url.protocol === "https:") return `wss://${url.host}`;
    if (url.protocol === "http:") return `ws://${url.host}`;
    return "";
  } catch {
    return "";
  }
}
const SUPA_WS = realtimeWsOrigin(supabaseUrl);

/**
 * Endpoint de reportes CSP de Sentry derivado del DSN (A3b-S-obs):
 *   https://<key>@o1.ingest.us.sentry.io/<id>
 *   → https://o1.ingest.us.sentry.io/api/<id>/security/?sentry_key=<key>&sentry_environment=<env>
 * Sin DSN (o DSN inválido) no hay report-uri: los reportes quedan solo en la
 * consola del navegador, como hasta A3.
 */
export function sentryCspReportUri(dsn, environment) {
  if (!dsn) return "";
  try {
    const u = new URL(dsn);
    const segs = u.pathname.split("/").filter(Boolean);
    const projectId = segs.pop();
    if (!u.username || !projectId) return "";
    const prefix = segs.length ? "/" + segs.join("/") : "";
    const qs = new URLSearchParams({ sentry_key: u.username });
    if (environment) qs.set("sentry_environment", environment);
    return `${u.protocol}//${u.host}${prefix}/api/${projectId}/security/?${qs.toString()}`;
  } catch {
    return "";
  }
}
const sentryDsn = process.env.SENTRY_DSN || "";
const cspReportUri = sentryCspReportUri(sentryDsn, process.env.VERCEL_ENV || process.env.NODE_ENV);

const cspReportOnly = [
  "default-src 'self'",
  // 'unsafe-inline' + 'unsafe-eval' are required by Next.js (dev overlay, RSC
  // inline bootstrap). Kept permissive intentionally for this first pass.
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${MP}`,
  // VX F-e: sin fonts.googleapis.com. Onest y JetBrains Mono pasan a next/font (F-a), que descarga los woff2 en
  // build y los sirve same-origin desde /_next/static/media con su @font-face inline: el browser ya no pide nada a
  // Google (privacidad del paciente, un handshake menos en la primera carga). Dejar el host habilitado solo abriría
  // una salida de estilos a un tercero que ya no usamos.
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https: ${SUPA}`,
  // Supabase Storage: signed URLs de archivos del paciente y media de la biblioteca.
  `media-src 'self' data: blob: https: ${SUPA}`,
  // Sigue Report-Only; `wss:` acotado al host de Supabase (ver `realtimeWsOrigin`).
  `connect-src 'self' https: ${SUPA_WS} data: blob: ${SUPA} ${MP}`,
  // Videos de ejercicios embebidos (lib/exercise-media.ts → youtube-nocookie) + checkout de MP.
  `frame-src 'self' https://www.youtube-nocookie.com ${MP_FRAME}`,
  // VX F-e: sin fonts.gstatic.com, mismo motivo que style-src (next/font sirve los woff2 desde 'self').
  "font-src 'self' data:",
  // MB-0b (C-MB5): el service worker (/sw.js) y el manifest son same-origin. `default-src 'self'` ya los cubre por
  // fallback, pero se declaran explícitos para que un cambio futuro de `script-src`/`default-src` no rompa el SW.
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  // form-action también rige los REDIRECTS de un submit: el portal postea a
  // /api/auth/google, que redirige a Supabase /auth/v1/authorize y de ahí a
  // accounts.google.com. Sin estos hosts, el login con Google del paciente
  // quedaría bloqueado el día que la CSP pase a enforcing. PL-2e: lo mismo con Facebook
  // (/api/auth/oauth/facebook → Supabase → www/m.facebook.com).
  `form-action 'self' ${SUPA} https://accounts.google.com https://www.facebook.com https://m.facebook.com ${MP_FRAME}`,
  "object-src 'none'",
  "frame-ancestors 'none'",
  // report-uri (legacy, Firefox/Safari) + report-to (Chromium, vía Reporting-Endpoints).
  cspReportUri ? `report-uri ${cspReportUri}` : "",
  cspReportUri ? "report-to csp-endpoint" : "",
]
  .filter(Boolean)
  .map((d) => d.replace(/\s+/g, " ").trim())
  .join("; ");

// --- Content-Security-Policy ENFORCED solo en Plataforma (BO4) ------------
// Plan §19.5 fila BO4: «CSP en enforce solo en /plataforma». Plataforma es la superficie de más poder (escribe en
// todos los consultorios, abre sesiones de soporte, da superadmin) y la más chica: pocas pantallas, sin Mercado Pago,
// sin portal del paciente, sin embeds de terceros salvo el reproductor de YouTube nocookie del catálogo. Ahí se
// puede bloquear de verdad sin romper nada; el resto de la app sigue Report-Only hasta medir su tráfico.
//
// Qué se cerró respecto de la Report-Only global (y por qué):
//   - script-src sin Mercado Pago y, en producción, sin 'unsafe-eval' (Next 14 solo lo usa el overlay de dev; el
//     build de prod de estas rutas no tiene eval/new Function: se verificó en los chunks al cerrar BO4).
//     'unsafe-inline' se queda: el bootstrap de RSC es inline y no hay nonces (middleware de nonce = otra ola).
//   - img-src / media-src sin `https:` comodín: solo same-origin, data:/blob: (QR del TOTP, previews) y Supabase
//     (Storage). Avatares de Google (lh3) y de Facebook (platform-lookaside, PL-2e) por la foto del perfil.
//   - connect-src sin `https:` comodín: same-origin (server actions, RSC), Supabase (REST/Auth/Storage) y su socket.
//     Un script inyectado no puede sacar datos a un host cualquiera.
//   - form-action 'self': en Plataforma no hay login con Google ni checkout; el único form nativo es el sign-out.
//   - frame-src solo youtube-nocookie (lo que embebe lib/exercise-media-internal.ts).
//   - style-src / font-src sin Google Fonts (VX F-e): las fuentes van por next/font, same-origin.
const isDevServer = process.env.NODE_ENV !== "production";
export const platformCspPaths = ["/plataforma/:path*", "/plataforma-mfa/:path*"];
const cspPlatformEnforced = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevServer ? " 'unsafe-eval'" : ""}`,
  // VX F-e: sin Google Fonts (next/font las sirve same-origin; ver la Report-Only).
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${SUPA} https://lh3.googleusercontent.com https://platform-lookaside.fbsbx.com`,
  `media-src 'self' data: blob: ${SUPA}`,
  // En dev el HMR de Next abre un websocket al mismo host (ws://localhost:3000): 'self' lo cubre en CSP3, el
  // ws://localhost:* queda por los browsers que todavía no mapean 'self' a ws.
  `connect-src 'self' ${SUPA} ${SUPA_WS}${isDevServer ? " ws://localhost:*" : ""}`,
  "frame-src https://www.youtube-nocookie.com",
  "font-src 'self' data:",
  // MB-0b (C-MB5): mismo motivo que en la Report-Only (el SW también se registra desde PlatformShell, MB-D5).
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  cspReportUri ? `report-uri ${cspReportUri}` : "",
  cspReportUri ? "report-to csp-endpoint" : "",
]
  .filter(Boolean)
  .map((d) => d.replace(/\s+/g, " ").trim())
  .join("; ");

// --- Content-Security-Policy ENFORCED en las pantallas de sala (TV-1c, plan §26.4, D9) ------------------------
// `/tv` corre SIN Actor en una tele del consultorio, con una cookie de dispositivo de 180 días, y muestra nombres de
// pacientes: un script inyectado ahí lee el feed sin que nadie esté mirando la pantalla. Y es la superficie más
// angosta de todas: no hay Mercado Pago, ni OAuth, ni formularios a terceros, ni archivos del paciente. Lo único que
// sale del origen es el socket de Supabase (llamados en vivo) y el reproductor de YouTube nocookie (el video de la
// sala). Por eso se cierra más que Plataforma:
//   - img-src / media-src sin Supabase ni avatares OAuth: la pantalla no muestra fotos ni Storage; el video es un
//     iframe de YouTube (lo rige frame-src), no un <video>.
//   - connect-src: same-origin (server actions del feed y del vínculo) + Supabase REST (token de Realtime) y su wss.
//   - script-src: 'unsafe-inline' por el bootstrap de RSC (sin nonces, igual que Plataforma); 'unsafe-eval' solo en
//     dev por el overlay de Next.
// El Referrer-Policy global (strict-origin-when-cross-origin) NO se pisa: con `same-origin` el embed de YouTube
// no recibe Referer y responde «Error 153» (plan §26.4). `:path*` también matchea `/tv` pelado.
export const tvCspPaths = ["/tv/:path*"];
const cspTvEnforced = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevServer ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self'",
  // Mismo motivo que en Plataforma para el ws://localhost:* de dev (HMR).
  `connect-src 'self' ${SUPA} ${SUPA_WS}${isDevServer ? " ws://localhost:*" : ""}`,
  "frame-src https://www.youtube-nocookie.com",
  "font-src 'self' data:",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  cspReportUri ? `report-uri ${cspReportUri}` : "",
  cspReportUri ? "report-to csp-endpoint" : "",
]
  .filter(Boolean)
  .map((d) => d.replace(/\s+/g, " ").trim())
  .join("; ");

// --- Report-Only de /configuracion: alta embebida de WhatsApp (WA-U1, plan §26.3 fila INT) ------------------
// En `sandbox`/`live` la pestaña WhatsApp carga el SDK de Facebook (`connect.facebook.net/…/sdk.js`) y `FB.login`
// abre el Embedded Signup: el SDK monta iframes de `www`/`web`/`staticxx.facebook.com` (xd_arbiter) y le pega a
// `graph.facebook.com`. Se habilita SOLO en esta ruta (el plan lo pide así): sumarlo a la global abría un script de
// Meta en el portal, el turnero y la agenda, que no lo usan. Es la MISMA clave que la global en una entrada
// posterior de `headers()`, así que la reemplaza (ver el comentario de Permissions-Policy). connect-src e img-src ya
// tienen `https:` pelado en la Report-Only; los hosts van explícitos igual para que el día que pase a enforcing (sin
// el comodín) la pestaña no se rompa en silencio. NO se manda `Cross-Origin-Opener-Policy: same-origin`: cortaría el
// `window.opener` del popup de Meta y el `postMessage` con el resultado del alta nunca volvería.
export const configuracionCspPaths = ["/configuracion", "/configuracion/:path*"];
const FB_SCRIPT = "https://connect.facebook.net";
const FB_FRAME = "https://www.facebook.com https://web.facebook.com https://staticxx.facebook.com";
const FB_API = "https://graph.facebook.com https://www.facebook.com";
const cspReportOnlyConfiguracion = cspReportOnly
  .split("; ")
  .map((d) => {
    const name = d.split(" ")[0];
    if (name === "script-src") return `${d} ${FB_SCRIPT}`;
    if (name === "frame-src") return `${d} ${FB_FRAME}`;
    if (name === "connect-src" || name === "img-src") return `${d} ${FB_API}`;
    return d;
  })
  .join("; ");

// --- Report-Only del sitio público y del alta: Google Analytics 4 (GA4-0, plan «GA» §5.8) ---------------------------
// Contrato: «una variante por ruta en `next.config.mjs` que suma `googletagmanager.com` y `google-analytics.com`; la
// global y las aplicadas de Plataforma y TV no se tocan». Mismo molde que la de /configuracion: MISMA clave que la
// global en una entrada posterior de `headers()`, así que en estas rutas la reemplaza (Next: por clave, gana la última
// entrada que matchea). Sumarlo a la global abriría Google en la agenda, el portal, el turnero, `/pagar`, `/e`,
// `/invite` y los sitios de los consultorios, que §5.8 deja afuera.
//   - script-src: gtag.js se baja de www.googletagmanager.com.
//   - connect-src / img-src: los hits de GA4 van a `region1.google-analytics.com` / `*.analytics.google.com` (beacon,
//     fetch o pixel según el navegador) y gtag consulta www.googletagmanager.com. connect-src e img-src ya tienen
//     `https:` pelado en la Report-Only; los hosts van explícitos igual, para que el día que pase a enforcing (sin el
//     comodín) la medición no se rompa en silencio y para que el test fije exactamente qué se abre.
// Lista blanca LITERAL: este archivo es ESM plano y no puede importar `lib/marketing/routes.ts` (TS con `@/` y
// `@prisma/client`). `[GA-GA4-01]` (tests/unit/ga-csp.test.ts) la compara con `ga4Routes()` del registro: una ruta que
// entra o sale de GA4 allá y no acá rompe el test. `subtree` = también sus subrutas (`/ayuda/<area>/<slug>`); `:path*`
// matchea también la ruta pelada (como `/tv/:path*`).
// Límite conocido (por eso §5.8 pide además la navegación dura al salir del embudo, barrera 4): la CSP es del
// DOCUMENTO. Entrar por la landing y navegar en blando a la app deja vigente esta variante; entrar por la app y navegar
// en blando a la landing deja la global (un gtag cargado ahí sale como violación en el reporte, no se bloquea).
// Sin `NEXT_PUBLIC_GA_ID` (apagado) la variante igual sale: es Report-Only y no carga nada por sí sola; así el header
// no depende del entorno del build y el test lo fija tal cual.
export const GA4_CSP_ROUTES = [
  { path: "/", subtree: false },
  { path: "/funcionalidades", subtree: false },
  { path: "/funcionalidades/agenda", subtree: false },
  { path: "/funcionalidades/turnos-online", subtree: false },
  { path: "/funcionalidades/historia-clinica", subtree: false },
  { path: "/funcionalidades/planes-y-ejercicios", subtree: false },
  { path: "/funcionalidades/cobros", subtree: false },
  { path: "/funcionalidades/caja", subtree: false },
  { path: "/funcionalidades/reportes", subtree: false },
  { path: "/funcionalidades/portal-del-paciente", subtree: false },
  { path: "/para/profesionales-independientes", subtree: false },
  { path: "/para/consultorios", subtree: false },
  { path: "/para/clinicas", subtree: false },
  { path: "/para/kinesiologia", subtree: false },
  { path: "/para/osteopatia", subtree: false },
  { path: "/precios", subtree: false },
  { path: "/seguridad", subtree: false },
  { path: "/ayuda", subtree: true },
  { path: "/contacto", subtree: false },
  { path: "/signup", subtree: false },
  // GA4-MNT (decisión de Martin, 21-nov): GA4 mide solo el sitio público y el alta; `/onboarding` (detrás de sesión)
  // salió de `ga4Routes()` y de acá. [GA-GA4-MNT1] lo fija.
];
/** `source` de `headers()` de una entrada de la lista blanca (pura, exportada para el test). */
export function ga4CspSources(routes) {
  return routes.map((r) => (r.subtree ? `${r.path}/:path*` : r.path));
}
export const ga4CspPaths = ga4CspSources(GA4_CSP_ROUTES);
const GA4_SCRIPT = "https://www.googletagmanager.com";
const GA4_COLLECT = "https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com";
const cspReportOnlyGa4 = cspReportOnly
  .split("; ")
  .map((d) => {
    const name = d.split(" ")[0];
    if (name === "script-src") return `${d} ${GA4_SCRIPT}`;
    if (name === "connect-src" || name === "img-src") return `${d} ${GA4_COLLECT}`;
    return d;
  })
  .join("; ");

// --- Referrer-Policy de la gestión del invitado (PP-UI-RSC, C-PP4; handoff H-RSC-UI-2 del integrador de W4) -------
// C-PP4 pide `Referrer-Policy: no-referrer` en el canje del link de gestión (la URL de entrada trae el token) y en el
// `.ics` del turno (`?t=`). Las routes lo ponían en su `Response`, pero Next APLICA la global de abajo antes y después
// AGREGA (appendHeader) los headers de la route: salían dos valores (`strict-origin-when-cross-origin` y
// `no-referrer`). El navegador usa el último válido, pero un header doble es frágil (un proxy que se quede con el
// primero lo deja en `strict-origin…`, que manda el origen). Ahora vive SOLO acá: misma clave en una entrada posterior
// reemplaza a la global (como la Permissions-Policy de `/tv`) y las routes ya no lo mandan. Las dos pages de gestión
// (`gestionar`, `reprogramar`) lo suman también por HTTP además del `<meta name="referrer">`. Un `GET
// /booking/<id>/gestionar?t=` que el middleware reescribe al canje matchea por su path ORIGINAL (`gestionar`).
// Lo fija `[PP-INT-W4-2]` (tests/unit/pp-k-tok-booking-manage.test.ts).
export const bookingManageReferrerPaths = [
  "/booking/:id/gestionar",
  "/booking/:id/gestionar/canje",
  "/booking/:id/reprogramar",
  "/booking/:id/ics",
];

// Hallazgo 150 (PP-ZF4): el mismo header doble salía en las otras routes que reciben un token en la URL de entrada y
// redirigen: el reclamo del portal (`?t=`, C-PP6), el confirm de Supabase (`token_hash`) y el callback de OAuth de MP
// (`code`/`state`). Se mudaron acá con el mismo molde y las routes ya no lo mandan. Paths exactos: `/auth/confirm/
// continuar` (la page que consume el token por POST) no entra. Lo fija `[PP-ZF4-1]` (mismo test que `[PP-INT-W4-2]`).
export const tokenRedirectReferrerPaths = ["/portal/reclamar", "/auth/confirm", "/api/mp/oauth/callback"];

// Permissions-Policy: la global apaga cámara, micrófono y geolocalización en toda la app. `/tv` necesita además
// autoplay (el video de la sala arranca solo, también dentro del iframe de YouTube), fullscreen (la tele en modo
// kiosco) y screen-wake-lock (que la pantalla no se apague). En Next, cuando dos entradas de `headers()` matchean y
// ponen la MISMA clave, gana la última: por eso la de `/tv` repite las tres globales en vez de sumar solo las nuevas.
const PERMISSIONS_POLICY_GLOBAL = "camera=(), microphone=(), geolocation=()";
const PERMISSIONS_POLICY_TV = `${PERMISSIONS_POLICY_GLOBAL}, autoplay=(self "https://www.youtube-nocookie.com"), fullscreen=(self), screen-wake-lock=(self)`;

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: PERMISSIONS_POLICY_GLOBAL },
  { key: "Content-Security-Policy-Report-Only", value: cspReportOnly },
  ...(cspReportUri ? [{ key: "Reporting-Endpoints", value: `csp-endpoint="${cspReportUri}"` }] : []),
  // HSTS solo en Production: en Preview (*.vercel.app) Vercel ya manda el suyo
  // y `preload` sobre un dominio que no es nuestro no aplica; en local rompería
  // http://localhost si algún día se sirve bajo un host real.
  ...(isVercelProduction
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
    : []),
];

// --- Renderers de la historia clínica (FC-1c) ------------------------------
// Exportados para `tests/unit/hc-heavy-deps.test.ts` (fija que sigan acá).
export const HC_SERVER_EXTERNAL_PACKAGES = ["@react-pdf/renderer", "docx"];
// BC1 REP-X (C-REP5/C-REP7): ExcelJS arma el .xlsx de Reportes (y en W2 lee el de Importar pacientes) SOLO en el
// server. Externo por lo mismo que docx: es CJS con jszip/archiver/saxes adentro (~1 MB min) y bundlearlo en la capa
// RSC lo duplicaría por ruta sin ganar nada; externo, Node lo carga de node_modules y el trazado (`.nft.json`) lo copia
// a la función (todo lo que usa entra por `require`, no lee archivos sueltos). Guard: `tests/unit/rep-xlsx-guard.test.ts`.
export const REPORTS_SERVER_EXTERNAL_PACKAGES = ["exceljs"];
export const HC_PDF_FONTS_GLOB = "./lib/hc-pdf/fonts/**/*";
// FC-1c (hallazgo del spike): pdfkit 0.20 carga las métricas de Helvetica con `require("#standard-fonts/Helvetica")`
// (un `imports` de su package.json) y el trazado de Next 14 no sigue esos specifiers: el `.nft.json` de la ruta salía
// sin `pdfkit/js/standard-fonts/` y cualquier PDF tiraba MODULE_NOT_FOUND en la función. react-pdf SIEMPRE suma
// Helvetica al final de la pila de fuentes (`@react-pdf/layout`), así que se carga aunque no se use. ~184 kB.
export const HC_PDFKIT_STANDARD_FONTS_GLOB = "./node_modules/pdfkit/js/standard-fonts/**/*";
// FC-2g: el spike (`/api/hc-spike`) se borró; `/api/pacientes/**` cubre las dos rutas de descarga de C-FC7.
// FC-2h: la descarga del portal re-renderiza el snapshot si falta el PDF guardado (acotado a «documentos»).
export const HC_PDF_ROUTES = ["/api/pacientes/**", "/pacientes/**", "/portal/c/*/documentos/**"];

// --- Chunks de los shells (CF5-ZF7) ----------------------------------
// El bug que lo motivó: /agenda pasó de 179,4 a 184,9 kB gz y /seguimiento/[sessionId] a 180,7 (tope 180) en CF5b/CF5c
// sin que su código propio creciera eso. Medido módulo por módulo contra el build de c6feda8: los módulos que el
// layout `(app)` y la página usan los DOS (icons, motion, realtime-provider, client-error-report, write-rejection-net,
// datetime-ar, el runtime de `next/dynamic`, confirm-dialog…) viajaban DUPLICADOS en el first load: una copia en un chunk
// del layout y otra en uno de la página (agenda: 2,1 kB gz duplicados en c6feda8 → 7,8 en HEAD; seguimiento: 6,5 → 9,7).
// Por qué: en el App Router el layout y la página son ENTRADAS distintas de webpack que el browser baja juntas, y el
// splitChunks de Next (minSize 20 kB) descarta el chunk común a «layout + estas páginas» cuando es chico y elige
// subconjuntos más grandes, uno del lado del layout y otro del lado de las páginas. Cualquier import nuevo cambia qué
// combinaciones pasan el mínimo: por eso el número saltaba con cambios que no tocaban esas rutas.
// Arreglo: todo módulo JS que use el layout de un «shell» (el layout de más arriba de cada sección: `(app)`, `(platform)`,
// el portal, /cuenta, el alta…) va a UN chunk con nombre de ese shell, separado solo de los chunks de esa sección: el
// layout lo baja siempre, así que la página lo reusa en vez de traer su copia. Un grupo por shell y no solo `(app)`:
// el primer intento con `(app)` sola bajó /agenda a 175,2 pero le cambió el reparto al resto y Plataforma pasó a traer
// framer-motion TRES veces (/plataforma/consultorios/[id]/equipo 171,2 → 205,4; /onboarding 161,2): la misma
// enfermedad en otra sección. Se descartó: (a) recortar imports de a uno (el reparto vuelve a cambiar con el próximo
// import); (b) `minSize: 0` global (cientos de chunks chicos en todas las rutas).
// Quedan afuera los módulos del root (`main-app`, `app/layout`): ya están en el first load de TODA ruta y moverlos
// los duplicaría al revés. La unión de módulos que baja cada ruta no cambia (un chunk partido solo se cuelga de chunks
// que tenían TODOS sus módulos): lo único que se va son copias. Lo fija `tests/unit/cf5-zf7-shell-chunks.test.ts`,
// que también exige que `SHELL_LAYOUTS` siga a los layouts de `app/`.
/** Segmentos (desde `app/`) de los layouts «shell»: los que no tienen otro layout arriba salvo el root. */
export const SHELL_LAYOUTS = [
  "(app)",
  "(platform)",
  "(portal)/portal",
  "(directory)",
  "(display)/tv",
  "(legal)",
  "(sede)/[slug]",
  // GA WEB-0 B (plan «GA» §5.2): el sitio de la marca y la ayuda. El layout de la ayuda vive en `(ayuda)/ayuda`.
  "(marketing)",
  "(ayuda)/ayuda",
  "cuenta",
  "onboarding",
  "plataforma-mfa",
  // GA LOAD-MNT: layouts de entrada que montan la barra de navegación (server, 0 JS).
  "(auth)",
  "(booking)",
  "aceptar-terminos",
  "cuenta-desactivada",
  "elegir-consultorio",
  "invite",
  "sin-acceso",
  "suspendido",
  "verificar-acceso",
];
/**
 * Shells ANIDADOS (PP-W5 PERF): layouts que arman el marco de su sección debajo de un shell cuyo layout es solo server
 * (no baja JS propio). El layout `(portal)/portal` es mínimo a propósito (D-PP-15: no pinta marca) y el marco real lo
 * ponen el hub (`(hub)`) y el consultorio (`c/[slug]`): con el shell solo en `(portal)/portal`, `shell-portal-portal`
 * quedaba en 0,2 kB y next/link, la barra y el header del consultorio viajaban DUPLICADOS en el chunk del layout
 * anidado y en el de la página (medido en 36aa612: 12-15 kB gz duplicados en CADA ruta del portal; reprogramar 125,0
 * con techo 125). Se descartó recortar imports de a uno en las páginas por lo mismo que en ZF7: el reparto vuelve a
 * cambiar con el próximo import. Cada uno va DEBAJO de su padre (prioridad 9) y no toma lo que ya está en el layout
 * del padre: eso lo junta el shell de arriba, que baja toda la sección.
 */
export const SHELL_NESTED_LAYOUTS = ["(portal)/portal/(hub)", "(portal)/portal/c/[slug]"];

/** Chunks que ya están en el first load de toda ruta (rootMainFiles + root layout): sus módulos no se mueven. */
export const SHELL_ROOT_CHUNKS = ["main-app", "app/layout"];

/** Nombre del chunk del shell: `shell-app`, `shell-portal-portal`, `shell-sede-slug`… */
export function shellChunkName(seg) {
  return "shell-" + seg.replace(/[()[\]]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Cache group de un shell (pura, exportada para el test). */
export function shellCacheGroup(seg) {
  const layoutChunk = `app/${seg}/layout`;
  const prefix = `app/${seg}/`;
  // Layouts de los shells de arriba (solo para un shell anidado): lo que ya usan ellos es del shell padre.
  const parentLayouts = SHELL_LAYOUTS.concat(SHELL_NESTED_LAYOUTS)
    .filter((p) => p !== seg && seg.startsWith(p + "/"))
    .map((p) => `app/${p}/layout`);
  return {
    name: shellChunkName(seg),
    chunks: (chunk) => typeof chunk.name === "string" && chunk.name.startsWith(prefix),
    test: (module, { chunkGraph }) => {
      if (typeof module.type !== "string" || !module.type.startsWith("javascript")) return false;
      let inShell = false;
      for (const c of chunkGraph.getModuleChunksIterable(module)) {
        if (SHELL_ROOT_CHUNKS.includes(c.name) || parentLayouts.includes(c.name)) return false;
        if (c.name === layoutChunk) inShell = true;
      }
      return inShell;
    },
    // Sobre `default` (-20) y `defaultVendors` (-10); debajo de `lib` (30, módulos > 160 kB) y `framework` (40).
    // Un anidado, debajo de su padre: si el módulo cumple los dos tests, gana el shell de arriba.
    priority: parentLayouts.length ? 10 - parentLayouts.length : 10,
    // Sin `minSize` / `maxInitialRequests`: es un solo chunk y tiene que existir aunque quede chico.
    enforce: true,
  };
}

/** `{ "shell-app": {...}, ... }` para `splitChunks.cacheGroups`. */
export function shellCacheGroups() {
  return Object.fromEntries(
    SHELL_LAYOUTS.concat(SHELL_NESTED_LAYOUTS).map((seg) => [shellChunkName(seg), shellCacheGroup(seg)]),
  );
}

/** `webpack()` de la config: suma el grupo solo al build de producción del cliente (dev y server, como estaban). */
export function withShellChunks(config, { isServer, dev }) {
  const split = config.optimization?.splitChunks;
  if (isServer || dev || !split || !split.cacheGroups) return config;
  Object.assign(split.cacheGroups, shellCacheGroups());
  return config;
}

const nextConfig = {
  webpack: withShellChunks,
  reactStrictMode: true,
  // CF-RT: el id que compara el cliente (ver `buildIdFrom`). Sin id no se define: `process.env.NEXT_PUBLIC_BUILD_ID`
  // queda `undefined` en el bundle y el probe responde «no se sabe».
  // [CF2-ZF4] `NEXT_PUBLIC_PWA` (interruptor MB-D6, `components/pwa/sw-register.tsx`) SIEMPRE definido: sin la variable,
  // Next no reemplaza `process.env.NEXT_PUBLIC_PWA` y webpack mete el polyfill de `process` (~0,8 kB gz) en el layout
  // `(app)` y `(platform)`, es decir en el first load de todas las rutas con sesión. "" se comporta igual que ausente
  // (solo "off" desregistra).
  env: { NEXT_PUBLIC_PWA: process.env.NEXT_PUBLIC_PWA ?? "", ...(BUILD_ID ? { NEXT_PUBLIC_BUILD_ID: BUILD_ID } : {}) },
  experimental: {
    // PL-2b (PL-D22): el comprobante de pago viaja en el cuerpo de la server action (≤ 4 MB + campos del form). El
    // default de Next (1 MB) lo cortaba antes de llegar a la validación; 4.5 MB deja el margen del multipart y sigue
    // acotando el cuerpo de TODAS las actions (el tope fino de 4 MB lo aplica `readReceiptFile`).
    serverActions: { allowedOrigins, bodySizeLimit: "4.5mb" },
    // Next 14 solo corre instrumentation.ts con este flag. Sin SENTRY_DSN,
    // register() retorna sin importar nada.
    instrumentationHook: true,
    // FC-1c (§24.6, C-FC5): los renderers de la HC corren SOLO en el server y se cargan de node_modules tal cual, sin
    // pasar por webpack. react-pdf 4 es ESM puro (yoga en wasm embebido en base64, pdfkit, fontkit) y docx trae su
    // propio jszip: bundlearlos en la capa RSC los resolvería con la condición `react-server` de React y sumaría
    // varios MB a cada ruta que los importe. Externos, Node los resuelve con su `react` normal y el trazado
    // (`.nft.json`) copia los paquetes a la función. Verificado en el spike local (`app/api/hc-spike`, 18-oct):
    // `next build` + `next start` renderiza el PDF y el .docx, y el .nft.json de la ruta lleva react-pdf, yoga,
    // pdfkit, fontkit y docx.
    serverComponentsExternalPackages: [...HC_SERVER_EXTERNAL_PACKAGES, ...REPORTS_SERVER_EXTERNAL_PACKAGES],
    // FC-1c: el renderer abre las fuentes con `path.join(process.cwd(), "lib/hc-pdf/fonts/…")`, que el trazado
    // estático de Next no sigue: sin esto la función de Vercel sale sin los .ttf y el render tira ENOENT. Lo mismo
    // con las métricas de Helvetica de pdfkit (ver `HC_PDFKIT_STANDARD_FONTS_GLOB`). Las claves son rutas (picomatch
    // con `contains`) de todo lo que puede renderizar un PDF: las rutas de descarga de C-FC7 y el perfil
    // del paciente (la action de compartir de C-FC6 arma el PDF ahí).
    outputFileTracingIncludes: {
      ...Object.fromEntries(HC_PDF_ROUTES.map((r) => [r, [HC_PDF_FONTS_GLOB, HC_PDFKIT_STANDARD_FONTS_GLOB]])),
      // CF3 (BR-H): la imagen OG de la sede lee la foto con `readFile(process.cwd() + "/public/sede/…")`, que el trazado
      // estático no sigue: sin esto la función de Vercel sale sin el jpg y la OG cae al color sólido.
      // Clave = glob de picomatch sobre la ruta (`[slug]` sería una clase de caracteres; la OG lleva sufijo de hash).
      "/*/opengraph-image*": ["./public/sede/hero-consultorio-og.jpg"],
    },
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.supabase.co" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      // PL-2e: avatar de Facebook (= OAUTH_AVATAR_HOSTS de lib/identity/oauth-profile.ts).
      { protocol: "https", hostname: "platform-lookaside.fbsbx.com" },
    ],
  },
  async headers() {
    return [
      // Índice 0 = la global (los tests de observability/realtime leen `[0]`).
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // CF3 (BR-H): fotos del hero de la sede. Sin hash en el nombre (son de `public/`), así que no van `immutable`:
      // una semana de cache + revalidación en segundo plano, en vez del `max-age=0` por defecto que revalidaba la foto
      // en cada visita. Si se reemplaza una foto, se publica con otro nombre.
      {
        source: "/sede/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }],
      },
      // BO4: se SUMA a la global (la Report-Only sigue llegando y reportando); el browser aplica las dos y la
      // enforced es la que bloquea. `:path*` también matchea `/plataforma` pelado.
      ...platformCspPaths.map((source) => ({
        source,
        headers: [{ key: "Content-Security-Policy", value: cspPlatformEnforced }],
      })),
      // TV-1c: igual que Plataforma, se SUMA a la global (la Report-Only sigue reportando). La Permissions-Policy sí
      // reemplaza a la global (misma clave, entrada posterior): por eso repite sus directivas.
      ...tvCspPaths.map((source) => ({
        source,
        headers: [
          { key: "Content-Security-Policy", value: cspTvEnforced },
          { key: "Permissions-Policy", value: PERMISSIONS_POLICY_TV },
        ],
      })),
      // WA-U1: la Report-Only de /configuracion (global + Facebook) reemplaza a la global en esa ruta (misma clave).
      ...configuracionCspPaths.map((source) => ({
        source,
        headers: [{ key: "Content-Security-Policy-Report-Only", value: cspReportOnlyConfiguracion }],
      })),
      // GA4-0 (§5.8): la Report-Only del sitio público y del alta (global + Google Analytics) reemplaza a la global en la
      // lista blanca de GA4 (misma clave, entrada posterior). No se cruza con /configuracion, /plataforma ni /tv.
      ...ga4CspPaths.map((source) => ({
        source,
        headers: [{ key: "Content-Security-Policy-Report-Only", value: cspReportOnlyGa4 }],
      })),
      // H-RSC-UI-2: el Referrer-Policy de la gestión del invitado reemplaza a la global (misma clave, entrada posterior).
      ...[...bookingManageReferrerPaths, ...tokenRedirectReferrerPaths].map((source) => ({
        source,
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      })),
      // F1 (EJ-UL, C-EJ6): link público de un ejercicio compartido `/e/<code>` (y su imagen OG). Además del `robots` de la
      // metadata, el header: lo respetan también los buscadores que no parsean el HTML. Sin `Disallow` en robots.txt a
      // propósito (el crawler de la vista previa de WhatsApp tiene que poder leer la página). El `Cache-Control` NO va
      // acá: Next lo pisa en las páginas; la ruta es `force-dynamic` (sale `private, no-cache, no-store, max-age=0,
      // must-revalidate`) y la OG pone el suyo.
      {
        source: "/e/:code*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      // CF6c (SUP-PUB, C-SUP2 / P0C-12): el link de confirmación de la supresión `/privacidad/confirmar?r=<id>&t=<token>`
      // trae el token en la URL. `Referrer-Policy: no-referrer` reemplaza a la global (misma clave en una entrada posterior,
      // molde H-RSC-UI-2 de arriba) y `X-Robots-Tag` suma al `robots` de la metadata (molde `/e/:code*`). Path exacto: ni
      // `/privacidad` ni `/privacidad/proxima` entran. Con `no-referrer` el envío NATIVO de un form sale con `Origin: null`
      // (Next 14 lo rechaza): la page confirma por la action desde el cliente (`confirm-form.tsx`). Lo fija `[CF6-TOK-P9]`.
      {
        source: "/privacidad/confirmar",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // MB-0b (C-MB5): el navegador revisa /sw.js en cada navegación; sin caché HTTP un deploy nuevo del SW llega en
      // la próxima carga (riesgo «SW viejo pegado», junto con `updateViaCache: "none"` y `skipWaiting`). Va después
      // de las CSP: el índice 0 sigue siendo la global (lo leen los tests de observability/realtime/CSP).
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
      // CF-RT: el build que sirve cada respuesta (ver `buildIdFrom`). Entrada propia al final y no dentro de la global:
      // el índice 0 lo leen los tests y la clave no pisa nada. Lo consulta el cliente con un HEAD a /offline.html.
      ...(BUILD_ID ? [{ source: "/(.*)", headers: [{ key: "x-build-id", value: BUILD_ID }] }] : []),
    ];
  },
};

/**
 * Sentry build-time (A3b-S-obs): solo se envuelve la config si hay SENTRY_DSN.
 * Sin DSN el build es exactamente el de antes (sin loaders de Sentry, sin
 * plugin de webpack, sin warnings): no-op total.
 *
 * Con DSN:
 *   - source maps se generan y suben SOLO si hay SENTRY_AUTH_TOKEN (+ org/
 *     project); sin token, `sourcemaps.disable` evita que el plugin intente
 *     subir y falle o ensucie el log.
 *   - sin SDK de cliente (no hay sentry.client.config / instrumentation-client):
 *     las rutas públicas tienen presupuesto de 120 kB gz (VX F-e,
 *     scripts/bundle-groups.mjs) y el SDK de browser suma decenas de kB a
 *     TODAS las rutas. Los errores de
 *     cliente quedan fuera hasta C1 (perf); los reportes de CSP sí llegan.
 *   - buildTimeInstrumentation off: no instrumentamos dependencias (Prisma,
 *     http) en build; solo queremos captura de errores + sampling bajo.
 */
// Import dinámico y solo con DSN: sin DSN ni se carga el módulo. Se usa el
// subpath `@sentry/nextjs/config` porque la raíz del paquete resuelve al SDK de
// server CJS entero y Node no detecta `withSentryConfig` como named export
// desde un .mjs ("Named export not found").
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;
const withSentryConfig = sentryDsn ? (await import("@sentry/nextjs/config")).withSentryConfig : null;
const withSentry = withSentryConfig
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: sentryAuthToken,
      silent: !process.env.CI,
      telemetry: false,
      sourcemaps: { disable: !sentryAuthToken },
      release: { create: !!sentryAuthToken },
      buildTimeInstrumentation: false,
      widenClientFileUpload: false,
    })
  : nextConfig;

export default withSentry;

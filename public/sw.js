/* Service worker de la app (MB-0a). El nombre del cache (`VERSION`) NO cambia con la marca: renombrarlo dejaría
 * cachés huérfanos en cada instalación. Solo instalación + página sin conexión. NO cachea navegaciones, RSC, /api ni actions:
 * en una PC compartida de recepción quedarían datos de pacientes en disco. Los estáticos de /_next/static ya son
 * inmutables y los cachea el navegador: el SW no los toca (cache-first acá = deploys viejos pegados).
 * CF2 (D-CF2-11) suma `push` y `notificationclick` (avisos de turnos online al profesional): no cachean nada ni piden
 * datos a la red; el payload ya trae lo que se muestra. Por eso `VERSION` no cambia. */
const VERSION = "ks-sw-v2";
const OFFLINE_URL = "/offline.html";
// [CF-UI1 · H] `?v=2` = el mismo ícono que declara `app/manifest.ts`: una URL nueva fuerza a bajar el PNG con la marca
// actual sin tocar `VERSION` (preservado [BR-9]); el activate igual no borra nada porque el nombre del cache no cambia,
// así que la entrada vieja queda huérfana pero inofensiva (un PNG de 192 px) hasta que el navegador la desaloje.
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png?v=2"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      // MB-Z (revisor de código, L2): navigation preload para que la navegación no espere al arranque del SW.
      .then(() => (self.registration && self.registration.navigationPreload ? self.registration.navigationPreload.enable() : undefined))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.mode !== "navigate") return; // todo lo demás va directo a la red
  if (new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    (async () => {
      try {
        return (await event.preloadResponse) || (await fetch(req));
      } catch {
        // Si la caché se purgó, error de red del navegador en vez de `undefined` (que rompe el respondWith).
        return (await caches.match(OFFLINE_URL)) || Response.error();
      }
    })()
  );
});

// ── Avisos push (CF2, D-CF2-11) ─────────────────────────────────────────────────────────────────────────────────────
// El server (`lib/web-push-internal.ts`) manda `{ title, body, url, tag? }` armado por `bookingPushPayload`
// (`lib/booking-pro-notify-logic.ts`): sin el nombre del paciente, porque la notificación se ve en la pantalla bloqueada.
const PUSH_ICON = "/icons/icon-192.png?v=2"; // el mismo del precache y del manifest
const PUSH_FALLBACK_URL = "/dashboard";
// PP (PUSH, §5.1): el aviso al PACIENTE trae `audience: "patient"`; si su URL viniera rota, el destino es el portal y no
// el panel del staff (que al paciente le daría la pantalla de ingreso del equipo). No se importa `lib/portal-paths.ts`
// (el SW no tiene bundler): si la raíz del portal cambia de lugar (ADR-045, subdominios), cambiar acá también.
const PUSH_PATIENT_FALLBACK_URL = "/portal";
// Título genérico si el payload viene roto. Sin la marca a propósito: el literal vive solo en `lib/brand.ts`
// (`tests/unit/brand-literal.test.ts` escanea `public/`) y el SW no puede importarlo.
const PUSH_FALLBACK_TITLE = "Tenés un aviso nuevo";

/** Texto de afuera en una línea, recortado a `max` con «…». Lo que no es string queda vacío. */
function pushText(v, max) {
  if (typeof v !== "string") return "";
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max - 1).join("").trimEnd() + "…";
}

/**
 * Solo un path del MISMO origen; si no, `fallback` (default `/dashboard`). `//host` y `/\host` el navegador los lee como otro host
 * (protocol-relative), y un control en el medio puede partir la URL: los tres se rechazan antes de resolver, y después
 * se confirma el origen. Así un payload adulterado no manda al profesional a una página de phishing con un click.
 */
function safePushUrl(raw, fallback) {
  const fb = typeof fallback === "string" ? fallback : PUSH_FALLBACK_URL; // "" = «sin destino» (lo usa el ícono)
  if (typeof raw !== "string" || raw.charAt(0) !== "/" || raw.charAt(1) === "/" || /[\\\u0000-\u001f\u007f]/.test(raw)) {
    return fb;
  }
  try {
    const u = new URL(raw, self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search + u.hash : fb;
  } catch {
    return fb;
  }
}

/**
 * PP (PUSH): ícono del aviso al paciente = el logo de SU consultorio (`/<slug>/logo?v=…`, D-PP-15), con la misma regla
 * que la URL: solo un path del mismo origen (y corto); si no, el de la app. Nunca una URL de otro host: el navegador la
 * bajaría desde la pantalla bloqueada y un tercero sabría a qué consultorio va el paciente. Si el logo da 404, el
 * navegador muestra el aviso sin ícono (no falla).
 */
function safePushIcon(raw) {
  if (typeof raw !== "string" || raw.length > 256) return PUSH_ICON;
  const path = safePushUrl(raw, "");
  return path ? path : PUSH_ICON;
}

self.addEventListener("push", (event) => {
  // SIEMPRE una notificación, aunque el payload venga roto: la suscripción es `userVisibleOnly` y un push sin nada
  // visible lo penaliza el navegador (Chrome muestra un aviso genérico propio; Safari revoca la suscripción).
  let data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object") data = {};
  const patient = data.audience === "patient";
  const fallback = patient ? PUSH_PATIENT_FALLBACK_URL : PUSH_FALLBACK_URL;
  const options = {
    body: pushText(data.body, 160),
    icon: patient ? safePushIcon(data.icon) : PUSH_ICON,
    // El del staff queda igual que en CF2 (`{ url }`); el del paciente lleva la marca para el click.
    data: patient ? { url: safePushUrl(data.url, fallback), audience: "patient" } : { url: safePushUrl(data.url, fallback) },
  };
  const tag = pushText(data.tag, 64);
  if (tag) options.tag = tag; // mismo turno = mismo tag: un reintento reemplaza el aviso en vez de duplicarlo
  event.waitUntil(self.registration.showNotification(pushText(data.title, 80) || PUSH_FALLBACK_TITLE, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Se vuelve a sanear: `data` lo escribió este mismo SW, pero no cuesta nada y cubre notificaciones de una versión vieja.
  const d = event.notification.data || {};
  // `audience` lo escribió este mismo SW; una notificación del staff (o de una versión vieja) no lo trae → panel.
  const url = safePushUrl(d.url, d.audience === "patient" ? PUSH_PATIENT_FALLBACK_URL : PUSH_FALLBACK_URL);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) {
        let sameOrigin = false;
        try {
          sameOrigin = new URL(w.url).origin === self.location.origin;
        } catch {
          sameOrigin = false;
        }
        if (!sameOrigin) continue;
        // Enfocar primero (el gesto del click habilita el foco solo dentro de este handler) y después navegar.
        // `navigate` falla si la ventana no está controlada por este SW (abierta antes de instalarlo): ahí, ventana nueva.
        try {
          const focused = (await w.focus()) || w;
          await focused.navigate(url);
          return;
        } catch {
          break;
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(url);
    })()
  );
});

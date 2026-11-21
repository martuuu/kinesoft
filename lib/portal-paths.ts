import { safeNext } from "./safe-next";

/**
 * PP-K-NAV (plan §33, §5.1 y D-PP-1): la ÚNICA fuente de URLs del portal del paciente y de las rutas del grupo del
 * turnero que usa el portal.
 *
 * Por qué existe: el portal pasa a tener dos contextos (hub `/portal` con la marca de la plataforma y consultorio
 * `/portal/c/<slug>` con la marca del consultorio). El camino previsto (ADR-045) es mover cada consultorio a su
 * subdominio. Si las pages, los mails, el push, los manifests y los redirects arman sus URLs a mano, ese día hay que
 * cazar template strings por todo el repo; si todas salen de acá, activar subdominios = reescribir este módulo + cookie
 * de dominio + middleware. Por eso **ningún** archivo arma `/portal…` a mano: lo importa de acá.
 *
 * Reglas:
 *   - slugs e ids van SIEMPRE con `encodeURIComponent` (un id con `/` o `?` no puede cambiar de ruta ni sumar query);
 *   - un id o slug vacío es un bug del llamador (daría `/turnos/` = otra página): tira `TypeError`, no lo tapa;
 *   - los ids son opacos (cuid) y los tokens van firmados: nunca DNI, email ni nada de PHI en una URL (C-PP6).
 *   - los paths vigentes no se rompen: `/portal/c/<slug>/{documentos,ejercicios}` siguen siendo canónicos (los mails
 *     «Tenés un documento nuevo» ya apuntan ahí), `/portal/vincular?t=` igual, y `/portal/c/<slug>/cuenta` y
 *     `/portal/me` quedan como alias con redirect (`portalLegacyRedirect`); desde GA SET-3P también `/portal/ajustes`
 *     (se juntó con Perfil en «Mi cuenta», C-SET23).
 *
 * Puro y sin I/O (solo importa `safe-next`, también puro): lo pueden importar el middleware (edge), las pages, los
 * mails y el service worker sin sumar bundle.
 */

/** Raíz del portal. Con subdominios, esto pasa a ser el origen del hub. */
const PORTAL = "/portal";

function seg(value: string, what: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`portal-paths: ${what} vacío`);
  return encodeURIComponent(value);
}

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (typeof v === "string" && v.length > 0) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/* ─────────────────────────────── Hub (marca de la plataforma) ─────────────────────────────── */

/** Inicio del hub con sesión; sin sesión es la pantalla de ingreso (hoy y en PP: no hay `/portal/ingresar`). */
export function hubHome(): string {
  return PORTAL;
}

export function hubClinics(): string {
  return `${PORTAL}/consultorios`;
}

export function hubProfile(): string {
  return `${PORTAL}/perfil`;
}

/** Perfil → «Tus datos» (precarga de la cuenta, D-PP-12). */
export function hubProfileDetails(): string {
  return `${PORTAL}/perfil/datos`;
}

/** Perfil → «Domicilios» (hasta 5, D-PP-13). */
export function hubAddresses(): string {
  return `${PORTAL}/perfil/domicilios`;
}

export function hubAddress(addressId: string): string {
  return `${PORTAL}/perfil/domicilios/${seg(addressId, "addressId")}`;
}

/** Perfil → «Datos de facturación» (D-PP-14). */
export function hubBilling(): string {
  return `${PORTAL}/perfil/facturacion`;
}

/**
 * GA SET-3P (C-SET23, D-SET-20): «Ajustes» se juntó con Perfil en «Mi cuenta». Lo que era Ajustes (avisos, app,
 * legales, cerrar sesión y eliminar la cuenta) termina en la sección «Cuenta» de `/portal/perfil`; este destino lo usan
 * el link de la Política de privacidad (`privacidad-content.tsx`), la incorporación y el redirect de la ruta vieja. Los
 * textos legales VIGENTES todavía dicen «Ajustes» (cambiarlos es una versión nueva con el abogado, push A/B de CF6c). La ruta `/portal/ajustes` sigue
 * existiendo (marcadores, la PWA instalada, los E2E viejos) y redirige acá: `hubLegacySettings()`.
 */
export function hubSettings(): string {
  return `${hubProfile()}#cuenta`;
}

/** La ruta vieja de Ajustes (redirige a `hubSettings()`). Solo para el redirect y los tests: no se enlaza. */
export function hubLegacySettings(): string {
  return `${PORTAL}/ajustes`;
}

/** Incorporación después del primer ingreso (nombre, DNI, teléfono, Términos; §5.1). */
export function hubOnboarding(): string {
  return `${PORTAL}/incorporacion`;
}

/** Bienvenida después de la incorporación (PP0-f). */
export function hubWelcome(): string {
  return `${PORTAL}/bienvenida`;
}

/** Invitación del consultorio (`/portal/vincular?t=<token firmado>`, vigente desde ES4; PP0-c). */
export function hubLink(token?: string | null): string {
  return withQuery(`${PORTAL}/vincular`, { t: token ?? null });
}

/**
 * Entrada del reclamo desde el mail de confirmación (PP-W1-FIX, M4): `/portal/reclamar?t=<token de reclamo del mail>`.
 * Es el CTA «Creá tu cuenta» del mail cuando el turnero creó la ficha (`makePortalClaimMailToken` no dio `null`).
 *
 * Por qué una ruta propia y no `/portal?t=`: el token no puede quedar en la barra, en el historial ni en un Referer,
 * ni viajar por todo el ingreso (OTP, Google). La route (CLAIM-TRN, W2) hace lo mismo que el canje del link de gestión:
 * valida con `verifyPortalClaimMailToken`, lo cambia por la cookie `ks_claim` (dominio `cookie`, ≤ 2 h) y responde 303
 * a `/portal` sin `t`, con `Referrer-Policy: no-referrer` y `Cache-Control: no-store`. El token del mail sigue
 * siendo solo una prueba más: las demás condiciones de C-PP3 las mira el server al reclamar.
 */
export function portalClaimEntry(token: string): string {
  // Sin token no hay reclamo: es un bug del llamador (el mail sin prueba lleva a `portalSignIn`), no se tapa.
  if (typeof token !== "string" || token.length === 0) throw new TypeError("portal-paths: token vacío");
  return withQuery(`${PORTAL}/reclamar`, { t: token });
}

/**
 * Ingreso. Es `/portal` sin sesión (ya existe así: `?c=<slug>` vuelve al consultorio del CTA, `?n=<sección>` a esa
 * sección, `?error=<código propio>` lo arma `authErrorPath`). No se inventa `/portal/ingresar`: los mails, el callback
 * de auth y los links ya publicados apuntan acá.
 */
export function portalSignIn(opts: { slug?: string | null; section?: string | null; error?: string | null } = {}): string {
  const slug = opts.slug && opts.slug.length > 0 ? opts.slug : null;
  return withQuery(PORTAL, { c: slug, n: slug ? (opts.section ?? null) : null, error: opts.error ?? null });
}

/**
 * Lectura inversa (integrador de W4): de un pathname del portal (`x-pathname` del middleware, pathname + search) al slug
 * del consultorio y su PRIMER segmento de sección. La usan los que no reciben `params` de la página:
 *   - `c/[slug]/layout.tsx`, para que el ingreso vuelva a la sección pedida (`?n=`; la allow-list la aplica
 *     `portalReturnSection`, acá no se valida nada más que la forma). Sin esto, layout y page redirigían en paralelo al
 *     ingreso y si ganaba el layout (sin sección) el mail «Tenés un documento nuevo» volvía al Inicio (UI-TRT #2);
 *   - `c/[slug]/not-found.tsx`, para el «Volver al inicio» de ESE consultorio.
 * `null` si no es un path de consultorio o el slug está mal codificado. Vive acá porque con subdominios (ADR-045) cambia
 * junto con los builders de arriba.
 */
export function clinicPathParts(pathname: string | null | undefined): { slug: string; section: string | null } | null {
  const m = /^\/portal\/c\/([^/?#]+)(?:\/([^/?#]+))?/.exec(pathname ?? "");
  if (!m) return null;
  try {
    const slug = decodeURIComponent(m[1]);
    if (slug.length === 0 || slug.length > 64) return null;
    return { slug, section: m[2] ? decodeURIComponent(m[2]) : null };
  } catch {
    return null;
  }
}

/** Manifest de la PWA del hub (D-PP-16: se instala el hub si el paciente tiene 2 o más consultorios). */
export function hubManifest(): string {
  return `${PORTAL}/manifest.webmanifest`;
}

/** `id` / `scope` / `start_url` de la PWA del hub. Con barra final: el scope es un prefijo. */
export function hubPwaScope(): string {
  return `${PORTAL}/`;
}

/**
 * [PP-W4F1] W4R-1 (BO-D9 en links profundos): el mismo path con el slug vigente en lugar del viejo, conservando la
 * sub-ruta y la query (`x-pathname` del middleware trae `pathname + search`). Sin esto el layout respondía al slug viejo
 * con el Inicio del consultorio y el mail «Tenés un documento nuevo» con el slug de antes no llegaba al documento (el
 * redirect propio de la page corre en paralelo y a veces no llega a responder). Pasa por `safePortalNext` y además tiene
 * que quedar DENTRO del consultorio vigente: un `..` que normalice afuera cae en su Inicio. `null` si no es un path de
 * consultorio (el llamador usa `clinicHome(slug)`).
 */
export function clinicPathWithSlug(pathname: string | null | undefined, slug: string): string | null {
  const m = /^\/portal\/c\/[^/?#]+(.*)$/.exec(pathname ?? "");
  if (!m) return null;
  const home = clinicHome(slug);
  const out = safePortalNext(`${home}${m[1]}`, home);
  return out === home || out.startsWith(`${home}/`) || out.startsWith(`${home}?`) ? out : home;
}

/* ─────────────────────────────── Consultorio (marca del consultorio) ─────────────────────────────── */

function clinicBase(slug: string): string {
  return `${PORTAL}/c/${seg(slug, "slug")}`;
}

export function clinicHome(slug: string): string {
  return clinicBase(slug);
}

export type ClinicBookingsView = "proximos" | "historial";

/** Turnos. «Próximos» es el default (sin query); «Historial» va en `?ver=historial`. */
export function clinicBookings(slug: string, view: ClinicBookingsView = "proximos"): string {
  return withQuery(`${clinicBase(slug)}/turnos`, { ver: view === "historial" ? "historial" : null });
}

export function clinicBooking(slug: string, bookingId: string): string {
  return `${clinicBase(slug)}/turnos/${seg(bookingId, "bookingId")}`;
}

/** «Cambiar día y horario». */
export function clinicBookingReschedule(slug: string, bookingId: string): string {
  return `${clinicBooking(slug, bookingId)}/reprogramar`;
}

/** «Cancelar» / «Avisar que no puedo ir» (lo decide `cancelMode` del server, R4). */
export function clinicBookingCancel(slug: string, bookingId: string): string {
  return `${clinicBooking(slug, bookingId)}/cancelar`;
}

/** Tratamiento (plan, ejercicios y documentos). Se rotula «Documentos» sin plan ni ejercicios (`portal-nav`). */
export function clinicTreatment(slug: string): string {
  return `${clinicBase(slug)}/tratamiento`;
}

/** Vigente desde T4: el mail «Tenés un documento nuevo» lleva acá. Pertenece a la pestaña Tratamiento. */
export function clinicDocuments(slug: string): string {
  return `${clinicBase(slug)}/documentos`;
}

export function clinicDocument(slug: string, documentId: string): string {
  return `${clinicDocuments(slug)}/${seg(documentId, "documentId")}`;
}

export function clinicDocumentPdf(slug: string, documentId: string): string {
  return `${clinicDocument(slug, documentId)}/pdf`;
}

/** Vigente desde ES4. Pertenece a la pestaña Tratamiento. */
export function clinicExercises(slug: string): string {
  return `${clinicBase(slug)}/ejercicios`;
}

/** Detalle de un ejercicio (pantalla «ejercicio» del prototipo PP0). */
export function clinicExercise(slug: string, exerciseId: string): string {
  return `${clinicExercises(slug)}/${seg(exerciseId, "exerciseId")}`;
}

/** Pagos (estado de cuenta, pagos y comprobantes). Reemplaza a `cuenta`, que redirige acá. */
export function clinicPayments(slug: string): string {
  return `${clinicBase(slug)}/pagos`;
}

/** «Pagar el plan». */
export function clinicPlanPayment(slug: string): string {
  return `${clinicPayments(slug)}/plan`;
}

/** POST de la hoja «Pagar» de Pagos (form → 303 al checkout de Mercado Pago). H-PAY-UI-1 (integrador de W4). */
export function clinicPaymentStart(slug: string): string {
  return `${clinicPayments(slug)}/pagar`;
}

/** Comprobante de un pago online (pantalla empujada de Pagos). H-PAY-UI-1 (integrador de W4). */
export function clinicPaymentReceipt(slug: string, chargeId: string): string {
  return `${clinicPayments(slug)}/${seg(chargeId, "chargeId")}`;
}

export function clinicProfile(slug: string): string {
  return `${clinicBase(slug)}/perfil`;
}

/** Manifest de la PWA del consultorio (§5.1: `id`/`scope` = `clinicPwaScope`). */
export function clinicManifest(slug: string): string {
  return `${clinicBase(slug)}/manifest.webmanifest`;
}

export function clinicPwaScope(slug: string): string {
  return `${clinicBase(slug)}/`;
}

/**
 * Ícono PWA del consultorio (`app/(portal)/portal/c/[slug]/icons/[name]`, PP-PWA; H-PWA-5): «toda URL /portal sale de
 * acá» también para los íconos que piden el manifest, el `apple-touch-icon` y el push al paciente.
 */
export function clinicPwaIcon(slug: string, name: string): string {
  return `${clinicBase(slug)}/icons/${seg(name, "name")}`;
}

/** «Sacar turno»: sale del portal al turnero público del consultorio (grupo `(booking)`). */
export function clinicBookingWizard(slug: string): string {
  return `/c/${seg(slug, "slug")}/booking`;
}

/* ─────────────────────────────── Grupo del turnero que usa PP (≤ 135 kB) ─────────────────────────────── */

/**
 * Path de la cookie de gestión del invitado (C-PP4: `Path=/booking/<id>`). `lib/booking-manage-token.ts` lo usa (con
 * su validación estricta del id) para la cookie y el link del mail: la ruta y el `Path` salen de la misma función.
 */
export function bookingManageCookiePath(bookingId: string): string {
  return `/booking/${seg(bookingId, "bookingId")}`;
}

/** Link de gestión del invitado. Con `token`, el GET lo canjea por la cookie y responde 303 sin `t` (C-PP4). */
export function bookingManage(bookingId: string, token?: string | null): string {
  return withQuery(`${bookingManageCookiePath(bookingId)}/gestionar`, { t: token ?? null });
}

export function bookingReschedule(bookingId: string): string {
  return `${bookingManageCookiePath(bookingId)}/reprogramar`;
}

/**
 * .ics del turno (mismo UID y SEQUENCE que el mail, C-CAL / R9). Desde el mail va con `icsToken` = el token de SOLO
 * LECTURA (`signBookingIcsToken`, PP-W1-FIX M5), nunca el de gestión: un calendario suscripto o el visor del mail guardan
 * esa URL. Sin token, la route usa la cookie de gestión (desde la página de gestión o el portal).
 */
export function bookingIcs(bookingId: string, icsToken?: string | null): string {
  return withQuery(`${bookingManageCookiePath(bookingId)}/ics`, { t: icsToken ?? null });
}

/** Link de pago vigente (`/pagar/<token>`, T5); el portal lo reusa entero (D-PP-2). */
export function payLink(token: string): string {
  return `/pagar/${seg(token, "token")}`;
}

/* ─────────────────────────────── Lectura de paths ─────────────────────────────── */

export type ParsedPortalPath =
  | { context: "hub"; segments: string[] }
  | { context: "clinic"; slug: string; segments: string[] };

/**
 * Inverso de los builders: a qué contexto pertenece un pathname y sus segmentos. Lo usa `portal-nav` para la pestaña
 * activa; vive acá porque con subdominios cambia la FORMA del path (el slug sale del host) y eso tiene que reescribirse
 * en un solo lugar. Ignora query y hash. `null` = no es del portal.
 */
export function parsePortalPath(pathname: string): ParsedPortalPath | null {
  if (typeof pathname !== "string") return null;
  const path = pathname.split(/[?#]/, 1)[0];
  if (path !== PORTAL && !path.startsWith(`${PORTAL}/`)) return null;
  const segments = path
    .slice(PORTAL.length)
    .split("/")
    .filter((s) => s.length > 0);
  if (segments[0] === "c") {
    // `/portal/c` pelado no es ningún consultorio ni el inicio del hub (no marca pestaña).
    if (!segments[1]) return { context: "hub", segments };
    let slug: string;
    try {
      slug = decodeURIComponent(segments[1]);
    } catch {
      return null;
    }
    return { context: "clinic", slug, segments: segments.slice(2) };
  }
  return { context: "hub", segments };
}

/** Rutas viejas con su destino nuevo (para el redirect de la page vieja). `null` = no es un alias. */
export function portalLegacyRedirect(pathname: string): string | null {
  const p = parsePortalPath(pathname);
  if (!p) return null;
  // ES4: «Mis datos» → Perfil del hub (UI-PERFIL).
  if (p.context === "hub" && p.segments.length === 1 && p.segments[0] === "me") return hubProfile();
  // GA SET-3P (C-SET23): Ajustes se juntó con Perfil en «Mi cuenta»; lo de Ajustes está en su sección «Cuenta».
  if (p.context === "hub" && p.segments.length === 1 && p.segments[0] === "ajustes") return hubSettings();
  // §5.5 UI-PAY: el estado de cuenta pasa a «Pagos».
  if (p.context === "clinic" && p.segments.length === 1 && p.segments[0] === "cuenta") return clinicPayments(p.slug);
  return null;
}

/**
 * C-PP2: después de ingresar (código, Google, link), `next` solo puede llevar a `/portal…`. Primero las reglas de
 * open-redirect de `safeNext` (`//evil`, `/\evil`, `https:`, control chars); después se resuelve el path (atrapa
 * `/portal/../dashboard` y `/portal/%2e%2e/dashboard`, que el browser normaliza a `/dashboard`) y se exige que quede
 * dentro del portal. Devuelve el path ya normalizado, que es lo que el browser va a pedir.
 */
export function safePortalNext(raw: string | null | undefined, fallback: string = hubHome()): string {
  const s = safeNext(raw, "");
  if (!s) return fallback;
  let u: URL;
  try {
    u = new URL(s, "http://portal-next.invalid");
  } catch {
    return fallback;
  }
  if (u.pathname !== PORTAL && !u.pathname.startsWith(`${PORTAL}/`)) return fallback;
  return `${u.pathname}${u.search}${u.hash}`;
}

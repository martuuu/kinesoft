import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
// Una sola fuente de la FORMA de la ruta (hallazgo #24 de W1): la arma `lib/portal-paths.ts` y acá solo se valida.
// La dirección es esta y no la inversa (portal-paths → este módulo) porque portal-paths es puro y lo importan el
// middleware (edge) y componentes del cliente: si reexportara de acá arrastraría `server-only`, `node:crypto` y `env`.
import { bookingIcs, bookingManage, bookingManageCookiePath as manageCookiePathShape } from "@/lib/portal-paths";

/**
 * Link y cookie de gestión del invitado (PP-K-TOK; plan §33 C-PP4, R3 y R7). Molde `lib/portal-invite-token.ts` y
 * `lib/mp-connect/oauth-state.ts` (misma derivación de clave, firma antes de parsear, `timingSafeEqual`).
 *
 * Quién lo usa:
 *  - El turnero, al confirmar, arma el link «Guardá este link» (R7) y el mail de confirmación con
 *    `bookingManageLinkPath(id, signBookingManageToken(...))`.
 *  - `GET /booking/<id>/gestionar?t=` (UI-RSC, W4) llama a `verifyBookingManageToken(t, { expectedBookingId: id })`
 *    SIN tocar la base, deja la cookie con `makeBookingManageCookie({ ..., notAfter: claims.exp })` +
 *    `bookingManageSetCookieHeader` y responde 303 a la misma ruta sin `t`, con `BOOKING_MANAGE_RESPONSE_HEADERS`.
 *    Nunca escribe en un GET. Así el token sale de la barra de direcciones, del historial y de cualquier Referer.
 *  - Las páginas y actions de gestión leen la cookie con `verifyBookingManageCookie(valor, { expectedBookingId })`,
 *    cargan el turno con `where: { id: b, tenantId: t, patientId: p }` y comparan `scheduledFor` con
 *    `isBookingManageStale` (o pasan `currentScheduledFor`).
 *  - Al reprogramar como invitado (R3) el server re-emite la cookie con el `scheduledFor` nuevo
 *    (`makeBookingManageCookie`) y el mail nuevo trae un link nuevo.
 *  - El `.ics` del mail (PP-W1-FIX, M5) lleva OTRO token, `signBookingIcsToken` (dominio `ics`, solo lectura), y la
 *    route `/booking/<id>/ics?t=` lo valida con `verifyBookingIcsToken`. Antes llevaba el de gestión: un calendario
 *    suscripto o un cliente de mail que previsualiza links lo guardaba, y con él se canjeaba la cookie de gestión
 *    (cancelar, reprogramar). El de `.ics` no canjea nada ni vale como link de gestión, y al revés tampoco.
 *
 * Por qué así:
 *  - Payload `{b,p,t,s,x}` firmado (HMAC-SHA256 en base64url). Sin firma, cualquiera fabricaría el link al turno de
 *    otro paciente: el alcance de C-PP4 es `where {id:b, tenantId:t, patientId:p}` y esos tres salen de acá.
 *  - `s` = `scheduledFor` en ms epoch (el mismo valor que `Date#getTime()` de la base): reprogramar cambia el
 *    `scheduledFor` y el link viejo queda `stale` sin tabla de revocación. `x` en segundos epoch (convención del repo).
 *  - `x = min(s + 24 h, ahora + 90 días)`: el link sirve hasta el día después del turno (para ver el estado o pagar el
 *    resto) pero nunca más de 90 días aunque el turno se haya sacado con mucha anticipación. Un `x` que no respeta
 *    esas cotas nunca lo emitimos → `invalid` aunque la firma cierre.
 *  - Clave derivada de `SUPABASE_SERVICE_ROLE_KEY` con etiqueta propia `kinesoft:booking-manage:v1` (sin variable
 *    nueva en `lib/env.ts`, igual que portal-invite, patient-file-upload, recovery, 2FA y oauth-state). Dentro de la
 *    etiqueta, el MAC lleva además un dominio (`link` / `cookie` / `ics`): un link no vale como cookie ni al revés, así la
 *    cookie (≤ 1 h) no se puede estirar a la vida del link, y el link no saltea el canje por GET; el `.ics` no vale como
 *    ninguno de los dos (y ninguno de los dos como `.ics`).
 *  - Sin service key: en local (sin `VERCEL`/`VERCEL_ENV`) clave determinista. A diferencia de portal-invite NO se usa
 *    una aleatoria por proceso: el link lo firma la action del turnero o el mail (otro proceso, a veces un cron) y lo
 *    lee la route del GET; en `next dev` pueden ser instancias distintas del módulo (lección de oauth-state). En Vercel
 *    sin service key (el ENV la exige en Production) queda aleatoria por proceso: falla cerrado.
 *  - Ids con charset `[A-Za-z0-9_-]{1,64}`: el id del turno termina en el `Path` de la cookie y en la URL, así que no
 *    puede traer `/`, `;` ni espacios; el tope de 64 (cuid = 25, uuid = 36) mantiene el token bajo
 *    `BOOKING_MANAGE_TOKEN_MAX_LEN`, que se chequea antes de decodificar.
 *  - Entropía: el MAC es de 256 bits y sin Upstash no hay rate limit (plan §33 riesgos): adivinar un link es
 *    inviable, pero un link filtrado vale hasta `x`. Por eso nadie loguea `t` ni la cookie (C-PP6: solo ids y
 *    `reason`).
 */

export const BOOKING_MANAGE_COOKIE = "ks_bm";
/** `x = s + 24 h`: el link sigue valiendo el día después del turno. */
export const BOOKING_MANAGE_GRACE_S = 24 * 3600;
/** Techo del link aunque el turno sea más lejano. */
export const BOOKING_MANAGE_MAX_TTL_S = 90 * 24 * 3600;
/** C-PP4: la cookie del canje dura ≤ 1 h. */
export const BOOKING_MANAGE_COOKIE_TTL_S = 3600;
/** Tope de largo antes de decodificar (con ids de 64 el token mide ~380). */
export const BOOKING_MANAGE_TOKEN_MAX_LEN = 512;

/**
 * Headers de la respuesta del GET de canje (y de las páginas de gestión): la página no se indexa y ni el 303 con
 * `Set-Cookie` ni la página con datos del turno se guardan en un cache compartido.
 * `Referrer-Policy: no-referrer` (C-PP4: el token no puede salir por Referer) NO va acá: lo pone `next.config.mjs`
 * (`bookingManageReferrerPaths`, integrador de W4 / H-RSC-UI-2). Next agrega los headers de la route DESPUÉS de los de
 * la config, así que mandarlo también acá dejaba la respuesta con dos valores (el global y este).
 */
export const BOOKING_MANAGE_RESPONSE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
} as const;

export type BookingManageClaims = {
  bookingId: string;
  patientId: string;
  tenantId: string;
  /** `scheduledFor` del turno al firmar, en ms epoch. */
  scheduledForMs: number;
  /** Vencimiento en segundos epoch. */
  exp: number;
};

/**
 * `invalid` = firma, forma o turno que no cierran (no se distingue a propósito: al usuario no se le da pista);
 * `expired` = vencido; `stale` = firma ok pero el turno ya no está en ese horario (se reprogramó).
 */
export type BookingManageStatus = "ok" | "expired" | "invalid" | "stale";
export type BookingManageVerifyResult =
  | { status: "ok"; claims: BookingManageClaims }
  | { status: "stale"; claims: BookingManageClaims }
  | { status: "expired" }
  | { status: "invalid" };

export type BookingManageSignInput = {
  bookingId: string;
  patientId: string;
  tenantId: string;
  scheduledFor: Date;
  now?: Date | number;
};

export type BookingManageVerifyOptions = {
  now?: Date | number;
  /**
   * El `<id>` de la ruta: un token de otro turno → `invalid`. OBLIGATORIO en las tres formas (B1 del revisor de W1):
   * opcional, un caller que lo olvidara aceptaba en `/booking/<A>/…` el link del turno B (los dos firmados por nosotros).
   * Vacío o ausente en runtime (JS sin tipos) → `invalid`.
   */
  expectedBookingId: string;
  /** `scheduledFor` actual del turno, si el server ya lo leyó: distinto de `s` → `stale`. */
  currentScheduledFor?: Date | null;
};

const LABEL = "kinesoft:booking-manage:v1";
type Domain = "link" | "cookie" | "ics";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** HMAC-SHA256 en base64url sin padding = 43 caracteres. */
const MAC_LEN = 43;
/** Holgura de reloj para las cotas superiores del `exp` (mismo criterio que portal-invite / oauth-state). */
const EXP_SKEW_S = 5;
/** Cota de sanidad de `s`: 01-01-2100. */
const MAX_SCHEDULED_MS = 4_102_444_800_000;
const PAYLOAD_KEYS = ["b", "p", "s", "t", "x"];

let processKey: Buffer | null = null;
function hmacKey(): Buffer {
  const onVercel = Boolean(process.env.VERCEL_ENV || process.env.VERCEL);
  const base = env.SUPABASE_SERVICE_ROLE_KEY || (onVercel ? null : "kinesoft-local-dev");
  if (base) return createHmac("sha256", base).update(LABEL).digest();
  processKey ??= randomBytes(32);
  return processKey;
}

function mac(domain: Domain, payload: string): string {
  return createHmac("sha256", hmacKey()).update(`${domain}\0${payload}`).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  // Largo distinto → false sin llamar a timingSafeEqual (tira con largos distintos); el largo no es secreto.
  return x.length === y.length && timingSafeEqual(x, y);
}

function toMs(now: Date | number | undefined): number {
  if (now === undefined) return Date.now();
  return typeof now === "number" ? now : now.getTime();
}

function okId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

function okScheduledMs(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_SCHEDULED_MS;
}

function assertInput(i: BookingManageSignInput): number {
  if (!okId(i.bookingId) || !okId(i.patientId) || !okId(i.tenantId)) {
    throw new Error("[booking-manage-token] id inválido");
  }
  const s = i.scheduledFor instanceof Date ? i.scheduledFor.getTime() : NaN;
  if (!okScheduledMs(s)) throw new Error("[booking-manage-token] scheduledFor inválido");
  return s;
}

/** Último segundo de vida que puede tener un link de este turno firmado ahora. */
function linkExp(scheduledForMs: number, nowMs: number): number {
  return Math.min(Math.floor(scheduledForMs / 1000) + BOOKING_MANAGE_GRACE_S, Math.floor(nowMs / 1000) + BOOKING_MANAGE_MAX_TTL_S);
}

function encode(domain: Domain, c: BookingManageClaims): string {
  const payload = Buffer.from(
    JSON.stringify({ b: c.bookingId, p: c.patientId, t: c.tenantId, s: c.scheduledForMs, x: c.exp }),
  ).toString("base64url");
  const token = `${payload}.${mac(domain, payload)}`;
  // Con ids ≤ 64 no pasa; si un día cambia el formato, mejor fallar al emitir que emitir algo que no valida.
  if (token.length > BOOKING_MANAGE_TOKEN_MAX_LEN) throw new Error("[booking-manage-token] token demasiado largo");
  return token;
}

/** Firma + forma. null = no lo firmamos nosotros o tiene una forma que nunca emitimos. No mira el reloj. */
function decode(domain: Domain, value: string | null | undefined): BookingManageClaims | null {
  if (!value || typeof value !== "string" || value.length > BOOKING_MANAGE_TOKEN_MAX_LEN) return null;
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !B64URL_RE.test(payload) || sig.length !== MAC_LEN || !B64URL_RE.test(sig)) return null;

  // Firma primero: no se parsea nada que no hayamos firmado nosotros.
  if (!safeEqual(mac(domain, payload), sig)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort();
  if (keys.length !== PAYLOAD_KEYS.length || keys.some((k, i) => k !== PAYLOAD_KEYS[i])) return null;
  if (!okId(r.b) || !okId(r.p) || !okId(r.t) || !okScheduledMs(r.s)) return null;
  if (typeof r.x !== "number" || !Number.isSafeInteger(r.x)) return null;
  return { bookingId: r.b, patientId: r.p, tenantId: r.t, scheduledForMs: r.s, exp: r.x };
}

/**
 * Orden: firma y forma → cotas que nunca emitimos → turno de la ruta → vencimiento → `scheduledFor`. El reloj va antes
 * que la base: un link vencido dice «vencido» aunque además esté viejo.
 */
function check(
  claims: BookingManageClaims | null,
  o: BookingManageVerifyOptions,
  maxTtlS: number,
): BookingManageVerifyResult {
  if (!claims) return { status: "invalid" };
  const nowMs = toMs(o.now);
  if (claims.exp > Math.floor(claims.scheduledForMs / 1000) + BOOKING_MANAGE_GRACE_S) return { status: "invalid" };
  if (claims.exp > Math.floor(nowMs / 1000) + maxTtlS + EXP_SKEW_S) return { status: "invalid" };
  // B1: sin turno esperado no hay verificación posible (fail-closed). `typeof` cubre el `undefined` de un caller JS.
  if (typeof o.expectedBookingId !== "string" || !o.expectedBookingId || claims.bookingId !== o.expectedBookingId) {
    return { status: "invalid" };
  }
  if (claims.exp * 1000 <= nowMs) return { status: "expired" };
  if (o.currentScheduledFor && isBookingManageStale(claims, o.currentScheduledFor)) return { status: "stale", claims };
  return { status: "ok", claims };
}

/** Link de gestión (`?t=` del mail y del resultado del turnero). Tira ante una entrada que nunca debería firmarse. */
export function signBookingManageToken(i: BookingManageSignInput): string {
  const s = assertInput(i);
  const nowMs = toMs(i.now);
  return encode("link", {
    bookingId: i.bookingId,
    patientId: i.patientId,
    tenantId: i.tenantId,
    scheduledForMs: s,
    exp: linkExp(s, nowMs),
  });
}

/** Verifica el link sin tocar la base. Nunca tira. `expectedBookingId` = el `<id>` de la ruta (obligatorio, B1). */
export function verifyBookingManageToken(
  token: string | null | undefined,
  o: BookingManageVerifyOptions,
): BookingManageVerifyResult {
  return check(decode("link", token), o ?? ({} as BookingManageVerifyOptions), BOOKING_MANAGE_MAX_TTL_S);
}

/**
 * Token del `.ics` del mail (PP-W1-FIX, M5): SOLO LECTURA. Mismo payload `{b,p,t,s,x}` y mismo vencimiento que el link
 * de gestión (`x = min(s + 24 h, ahora + 90 d)`: el archivo sirve mientras sirve el link), con el dominio de MAC `ics`.
 * No hay cookie de `.ics`: la route lo valida en cada GET y responde el archivo, sin canje ni escritura.
 */
export function signBookingIcsToken(i: BookingManageSignInput): string {
  const s = assertInput(i);
  return encode("ics", {
    bookingId: i.bookingId,
    patientId: i.patientId,
    tenantId: i.tenantId,
    scheduledForMs: s,
    exp: linkExp(s, toMs(i.now)),
  });
}

/**
 * Verifica el token del `.ics` (sin base; nunca tira). La route `GET /booking/<id>/ics?t=` (UI-RSC, H-KMAIL-2) pasa
 * `expectedBookingId: id` y `currentScheduledFor` del turno: `stale` (se reprogramó) → 404, como `gestionar`. Un link
 * de gestión o una cookie acá → `invalid`, y este token en `verifyBookingManageToken`/`verifyBookingManageCookie` también.
 */
export function verifyBookingIcsToken(
  token: string | null | undefined,
  o: BookingManageVerifyOptions,
): BookingManageVerifyResult {
  return check(decode("ics", token), o ?? ({} as BookingManageVerifyOptions), BOOKING_MANAGE_MAX_TTL_S);
}

/**
 * ¿Es un token de `.ics` firmado por nosotros PARA ESTE turno? Solo firma, forma y turno: sin reloj. Lo usa el armado
 * del mail (`lib/booking-patient-notify-internal.ts`) para no poner nunca otro token (el de gestión) en el link del
 * calendario: si el caller se equivoca de token, el mail sale sin `.ics` en vez de regalar la gestión.
 */
export function isBookingIcsTokenFor(token: string | null | undefined, bookingId: string): boolean {
  const c = decode("ics", token);
  return c != null && okId(bookingId) && c.bookingId === bookingId;
}

/** `true` si el turno ya no está en el horario que firmó el token (se reprogramó). */
export function isBookingManageStale(claims: BookingManageClaims, currentScheduledFor: Date): boolean {
  return claims.scheduledForMs !== currentScheduledFor.getTime();
}

/**
 * Valor de la cookie de canje: `exp = min(ahora + 1 h, s + 24 h, notAfter)`. En el GET se pasa `notAfter =
 * claims.exp` del link (la cookie nunca vive más que el link que la canjeó); al reprogramar (R3) se llama con el
 * `scheduledFor` nuevo y sin `notAfter`. `null` si no queda vida para emitir (el caller no setea nada).
 */
export function makeBookingManageCookie(
  i: BookingManageSignInput & { notAfter?: number },
): { value: string; maxAge: number } | null {
  const s = assertInput(i);
  const nowS = Math.floor(toMs(i.now) / 1000);
  let exp = Math.min(nowS + BOOKING_MANAGE_COOKIE_TTL_S, Math.floor(s / 1000) + BOOKING_MANAGE_GRACE_S);
  if (i.notAfter !== undefined) exp = Math.min(exp, i.notAfter);
  if (exp <= nowS) return null;
  const value = encode("cookie", {
    bookingId: i.bookingId,
    patientId: i.patientId,
    tenantId: i.tenantId,
    scheduledForMs: s,
    exp,
  });
  return { value, maxAge: exp - nowS };
}

/** Verifica la cookie de canje. `expectedBookingId` es obligatorio: la cookie solo vale en la ruta de su turno. */
export function verifyBookingManageCookie(
  value: string | null | undefined,
  o: BookingManageVerifyOptions,
): BookingManageVerifyResult {
  return check(decode("cookie", value), o ?? ({} as BookingManageVerifyOptions), BOOKING_MANAGE_COOKIE_TTL_S);
}

function assertRouteId(bookingId: string): void {
  if (!okId(bookingId)) throw new Error("[booking-manage-token] id inválido");
}

/** `Path` de la cookie: solo viaja a las rutas de ese turno (`/booking/<id>/…`), nunca a otro turno ni al portal. */
export function bookingManageCookiePath(bookingId: string): string {
  // La validación estricta (forma de id, no solo «no vacío») es de este módulo: un `Path` raro dejaría la cookie
  // viajando a otra ruta. La forma `/booking/<id>` es de portal-paths (la misma que el link y el `.ics`).
  assertRouteId(bookingId);
  return manageCookiePathShape(bookingId);
}

/** Link a guardar (R7) y a mandar por mail: `/booking/<id>/gestionar?t=<token>`. */
export function bookingManageLinkPath(bookingId: string, token: string): string {
  assertRouteId(bookingId);
  if (!token || !/^[A-Za-z0-9_.-]+$/.test(token)) throw new Error("[booking-manage-token] token inválido");
  // Con id y token ya validados (sin caracteres que `URLSearchParams` codifique) el resultado es el mismo string de
  // siempre: `/booking/<id>/gestionar?t=<token>` ([PP-KTOK] lo fija).
  return bookingManage(bookingId, token);
}

/**
 * Link del `.ics` del mail: `/booking/<id>/ics?t=<token .ics>` (M5). Valida id y token como `bookingManageLinkPath`;
 * la forma es de `lib/portal-paths.ts` (`bookingIcs`).
 */
export function bookingIcsLinkPath(bookingId: string, icsToken: string): string {
  assertRouteId(bookingId);
  if (!icsToken || !/^[A-Za-z0-9_.-]+$/.test(icsToken)) throw new Error("[booking-manage-token] token inválido");
  return bookingIcs(bookingId, icsToken);
}

/**
 * Opciones para `NextResponse.cookies.set(BOOKING_MANAGE_COOKIE, valor, opciones)`. `secure` en prod (mismo criterio
 * que el resto de las cookies del repo: en `next dev` por http una cookie Secure no se guarda en Safari). `Lax` y no
 * `Strict`: el link llega desde el mail o WhatsApp (navegación top-level cross-site) y el 303 tiene que volver con la
 * cookie. `maxAge` nunca pasa de 1 h aunque el caller pida más.
 */
export function bookingManageCookieOptions(
  bookingId: string,
  maxAgeS: number,
): { httpOnly: true; secure: boolean; sameSite: "lax"; path: string; maxAge: number } {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: bookingManageCookiePath(bookingId),
    maxAge: Math.max(0, Math.min(Math.floor(maxAgeS), BOOKING_MANAGE_COOKIE_TTL_S)),
  };
}

function serialize(bookingId: string, value: string, maxAgeS: number): string {
  const o = bookingManageCookieOptions(bookingId, maxAgeS);
  return [
    `${BOOKING_MANAGE_COOKIE}=${value}`,
    `Path=${o.path}`,
    `Max-Age=${o.maxAge}`,
    "HttpOnly",
    ...(o.secure ? ["Secure"] : []),
    "SameSite=Lax",
  ].join("; ");
}

/** Header `Set-Cookie` crudo, para la route del GET si responde con `new Response(null, { status: 303, headers })`. */
export function bookingManageSetCookieHeader(bookingId: string, value: string, maxAgeS: number): string {
  if (!value || !/^[A-Za-z0-9_.-]+$/.test(value)) throw new Error("[booking-manage-token] valor de cookie inválido");
  return serialize(bookingId, value, maxAgeS);
}

/** Borra la cookie de ese turno (misma `Path`, si no el navegador no la reemplaza). */
export function bookingManageClearCookieHeader(bookingId: string): string {
  return serialize(bookingId, "", 0);
}

import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/**
 * Prueba de reclamo de una ficha creada online (PP-K-TOK; plan §33 C-PP3). Molde `lib/booking-manage-token.ts` /
 * `lib/mp-connect/oauth-state.ts` (misma derivación de clave, firma antes de parsear, `timingSafeEqual`).
 *
 * Qué prueba: que quien entra al portal es quien acaba de sacar ESE turno en el turnero y, al sacarlo, creó ESA ficha.
 * Es una de las condiciones de `claimSelfCreatedPatientCas` (CLAIM-TRN, `lib/portal-link-internal.ts`); las demás
 * (cuenta verificada y no staff, key `pub:`, `selfCreatedAt`, `userId IS NULL`, email, sin HC/documentos/plan, CAS) las
 * mira el server contra la base. Estas pruebas solas nunca vinculan nada.
 *
 * Dos formas, las dos atan `{tenantId, patientId, bookingId}`:
 *  - Cookie `ks_claim` (≤ 2 h): la deja el submit del turnero SOLO si creó la ficha (si matcheó una existente, por
 *    DNI o lo que sea, no hay cookie: una ficha que matcheó por DNI nunca se reclama). Se consume en el login del
 *    portal (OTP, link mágico o Google), por eso `Path=/` y `Lax` (la vuelta de Google es una navegación cross-site).
 *  - Token del mail de confirmación (≤ 7 días y ≤ `scheduledFor`): para quien entra al portal desde otro dispositivo.
 *    Vence al llegar el turno porque después el consultorio ya pudo cargar cosas en la ficha.
 *
 * Por qué así:
 *  - Clave derivada de `SUPABASE_SERVICE_ROLE_KEY` con etiqueta propia `kinesoft:portal-claim:v1` (sin variable nueva
 *    en `lib/env.ts`). Dentro de la etiqueta el MAC lleva un dominio (`cookie` / `mail`): un token del mail no se puede
 *    meter como cookie (ni al revés) para saltear el tope de cada uno. Un link de gestión (`kinesoft:booking-manage:v1`)
 *    no vale como reclamo aunque firme los mismos ids.
 *  - Sin service key: clave determinista fuera de Vercel (la cookie la firma la action del turnero y la lee otra route;
 *    el mail lo firma otro proceso), aleatoria por proceso en Vercel (falla cerrado). Mismo criterio que oauth-state.
 *  - `verify*` devuelve el motivo (`malformed | bad_mac | expired | mismatch`) SOLO para el log (C-PP6: ids y
 *    `reason`, nunca el valor). Al usuario siempre «Pedile al consultorio que te invite», sin motivo (C-PP3).
 *  - Ids `[A-Za-z0-9_-]{1,64}`; tope de largo antes de decodificar.
 */

export const PORTAL_CLAIM_COOKIE = "ks_claim";
/** C-PP3: la cookie dura ≤ 2 h. */
export const PORTAL_CLAIM_COOKIE_TTL_S = 2 * 3600;
/** C-PP3: el token del mail dura ≤ 7 días (y nunca más allá del turno). */
export const PORTAL_CLAIM_MAIL_TTL_S = 7 * 24 * 3600;
export const PORTAL_CLAIM_TOKEN_MAX_LEN = 512;

export type PortalClaimProof = { tenantId: string; patientId: string; bookingId: string; /** segundos epoch */ exp: number };
/** Solo para logs. `malformed` incluye un `exp` que nunca emitimos aunque la firma cierre. */
export type PortalClaimRejectReason = "malformed" | "bad_mac" | "expired" | "mismatch";
export type PortalClaimVerifyResult = { ok: true; claims: PortalClaimProof } | { ok: false; reason: PortalClaimRejectReason };

export type PortalClaimIds = { tenantId: string; patientId: string; bookingId: string };
export type PortalClaimVerifyOptions = {
  now?: Date | number;
  /** Lo que el server ya sabe (el consultorio de la ruta, el turno que lee): distinto → `mismatch`. */
  expected?: Partial<PortalClaimIds>;
};

const LABEL = "kinesoft:portal-claim:v1";
type Domain = "cookie" | "mail";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAC_LEN = 43;
const EXP_SKEW_S = 5;
const PAYLOAD_KEYS = ["b", "p", "t", "x"];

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

function assertIds(i: PortalClaimIds): void {
  if (!okId(i.tenantId) || !okId(i.patientId) || !okId(i.bookingId)) throw new Error("[portal-claim-token] id inválido");
}

function encode(domain: Domain, i: PortalClaimIds, exp: number): string {
  const payload = Buffer.from(JSON.stringify({ t: i.tenantId, p: i.patientId, b: i.bookingId, x: exp })).toString("base64url");
  const token = `${payload}.${mac(domain, payload)}`;
  if (token.length > PORTAL_CLAIM_TOKEN_MAX_LEN) throw new Error("[portal-claim-token] token demasiado largo");
  return token;
}

/** Orden: largo y formato → firma → forma → cota del `exp` → vencimiento → contexto esperado. Nunca tira. */
function verify(domain: Domain, value: string | null | undefined, ttlS: number, o: PortalClaimVerifyOptions, notAfterMs?: number): PortalClaimVerifyResult {
  if (!value || typeof value !== "string" || value.length > PORTAL_CLAIM_TOKEN_MAX_LEN) return { ok: false, reason: "malformed" };
  const parts = value.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  const [payload, sig] = parts;
  if (!payload || !B64URL_RE.test(payload) || sig.length !== MAC_LEN || !B64URL_RE.test(sig)) {
    return { ok: false, reason: "malformed" };
  }

  // Firma primero: no se parsea nada que no hayamos firmado nosotros.
  if (!safeEqual(mac(domain, payload), sig)) return { ok: false, reason: "bad_mac" };

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "malformed" };
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort();
  if (keys.length !== PAYLOAD_KEYS.length || keys.some((k, i) => k !== PAYLOAD_KEYS[i])) return { ok: false, reason: "malformed" };
  if (!okId(r.t) || !okId(r.p) || !okId(r.b) || typeof r.x !== "number" || !Number.isSafeInteger(r.x)) {
    return { ok: false, reason: "malformed" };
  }

  const nowMs = toMs(o.now);
  if (r.x > Math.floor(nowMs / 1000) + ttlS + EXP_SKEW_S) return { ok: false, reason: "malformed" };
  if (r.x * 1000 <= nowMs) return { ok: false, reason: "expired" };
  if (notAfterMs !== undefined && nowMs >= notAfterMs) return { ok: false, reason: "expired" };

  const claims: PortalClaimProof = { tenantId: r.t, patientId: r.p, bookingId: r.b, exp: r.x };
  const e = o.expected;
  if (
    e &&
    ((e.tenantId !== undefined && e.tenantId !== claims.tenantId) ||
      (e.patientId !== undefined && e.patientId !== claims.patientId) ||
      (e.bookingId !== undefined && e.bookingId !== claims.bookingId))
  ) {
    return { ok: false, reason: "mismatch" };
  }
  return { ok: true, claims };
}

/**
 * Segundos de vida de `ks_claim` para un turno: `min(2 h, scheduledFor − ahora)` (fixer de PP-W2, default del
 * orquestador). La cookie prueba «este navegador sacó ESE turno»: no tiene sentido que siga valiendo después del turno
 * (un dispositivo compartido de una clínica o un locutorio la dejaría viva para el siguiente). ≤ 0 = no se emite.
 */
export function portalClaimCookieTtlS(scheduledFor: Date, now: Date | number = Date.now()): number {
  const s = scheduledFor instanceof Date ? scheduledFor.getTime() : NaN;
  if (!Number.isFinite(s)) return 0;
  return Math.min(PORTAL_CLAIM_COOKIE_TTL_S, Math.floor((s - toMs(now)) / 1000));
}

/**
 * Valor de `ks_claim` (exp = ahora + 2 h, o `notAfter` si es antes: el horario del turno). Solo cuando el submit del
 * turnero CREÓ la ficha, o el canje del token del mail (`/portal/reclamar`). Con `notAfter` ya pasado tira: el caller
 * mira `portalClaimCookieTtlS` antes y no emite.
 */
export function makePortalClaimCookie(i: PortalClaimIds & { now?: Date | number; notAfter?: Date | null }): string {
  assertIds(i);
  const nowS = Math.floor(toMs(i.now) / 1000);
  let exp = nowS + PORTAL_CLAIM_COOKIE_TTL_S;
  if (i.notAfter) {
    const cap = Math.floor(i.notAfter.getTime() / 1000);
    if (!Number.isFinite(cap) || cap <= nowS) throw new Error("[portal-claim-token] el turno ya llegó");
    exp = Math.min(exp, cap);
  }
  return encode("cookie", i, exp);
}

export function verifyPortalClaimCookie(value: string | null | undefined, o: PortalClaimVerifyOptions = {}): PortalClaimVerifyResult {
  return verify("cookie", value, PORTAL_CLAIM_COOKIE_TTL_S, o);
}

/**
 * Token del mail: `exp = min(ahora + 7 días, scheduledFor)`. `null` si el turno ya llegó (no hay nada que reclamar
 * con un mail: el mail sale sin el link de reclamo).
 */
export function makePortalClaimMailToken(
  i: PortalClaimIds & { scheduledFor: Date; now?: Date | number },
): string | null {
  assertIds(i);
  const s = i.scheduledFor instanceof Date ? i.scheduledFor.getTime() : NaN;
  if (!Number.isFinite(s)) throw new Error("[portal-claim-token] scheduledFor inválido");
  const nowS = Math.floor(toMs(i.now) / 1000);
  const exp = Math.min(nowS + PORTAL_CLAIM_MAIL_TTL_S, Math.floor(s / 1000));
  if (exp <= nowS) return null;
  return encode("mail", i, exp);
}

/**
 * `bookingScheduledFor`: el `scheduledFor` ACTUAL del turno, si el server ya lo leyó. Si se reprogramó a antes, el
 * `exp` firmado quedó más lejos que el turno: esto mantiene la regla «≤ scheduledFor» igual.
 */
export function verifyPortalClaimMailToken(
  token: string | null | undefined,
  o: PortalClaimVerifyOptions & { bookingScheduledFor?: Date | null } = {},
): PortalClaimVerifyResult {
  return verify("mail", token, PORTAL_CLAIM_MAIL_TTL_S, o, o.bookingScheduledFor ? o.bookingScheduledFor.getTime() : undefined);
}

/**
 * Opciones para `cookies().set(PORTAL_CLAIM_COOKIE, valor, opciones)` desde la action del turnero. `Path=/`: se
 * consume en `/auth/callback`, `/auth/confirm` y las actions del portal. `secure` en prod (criterio del repo).
 */
export function portalClaimCookieOptions(
  maxAgeS: number = PORTAL_CLAIM_COOKIE_TTL_S,
): { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number } {
  // `maxAge` = el de la firma (`portalClaimCookieTtlS`): nunca más de 2 h, aunque el caller pase otra cosa.
  const maxAge = Math.max(0, Math.min(PORTAL_CLAIM_COOKIE_TTL_S, Math.floor(maxAgeS)));
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge };
}

/** Para borrarla después del reclamo (logre o no vincular): misma `Path`, `maxAge` 0. */
export function portalClaimClearCookieOptions(): { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: 0 } {
  return { ...portalClaimCookieOptions(), maxAge: 0 };
}

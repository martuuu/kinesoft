import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * WA-P3 (T6, C-WA3, brief §26.5) · Cripto de WhatsApp: firma del webhook de Meta, verify token, hash y máscara del
 * teléfono y la cookie del alta (Embedded Signup). Sin I/O ni base: lo usan la ruta del webhook (WA-S3), las actions de
 * la cuenta (WA-S1/S5), la cola (el hash y la máscara del destinatario) y el simulador (`signMetaPayload`).
 *
 * La credencial (token del system user y PIN del número) NO se sella acá: va por `lib/secret-box.ts` con
 * `waCredentialAad(accountId, "token"|"pin")`, propósito `wa-credential`, que no abre una caja de MP (AAD distinta).
 */

// ── Firma del webhook ──────────────────────────────────────────────────────────────────────────────────────────

const SIG_RE = /^sha256=([0-9a-f]{64})$/i;

/**
 * `X-Hub-Signature-256` de Meta: `sha256=<hex>` = HMAC-SHA256(App Secret, cuerpo CRUDO). Sobre los bytes tal cual
 * llegaron, nunca sobre un `JSON.stringify` del body parseado: Meta escapa unicode (`á`) y el orden/espaciado
 * de la re-serialización no es el suyo, así que una firma válida no verificaría (y peor, verificar sobre lo parseado
 * invita a aceptar lo que no se firmó). Comparación en tiempo constante sobre los 32 bytes; nunca tira.
 */
export function verifyMetaSignature(
  raw: Buffer,
  header: string | null | undefined,
  appSecret: string | null | undefined
): boolean {
  if (!appSecret || typeof header !== "string" || !Buffer.isBuffer(raw)) return false;
  const m = SIG_RE.exec(header.trim());
  if (!m) return false;
  const given = Buffer.from(m[1].toLowerCase(), "hex");
  const expected = createHmac("sha256", appSecret).update(raw).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** La firma que pondría Meta. SOLO la usa el simulador (`fake-graph.ts`) y los tests: el server nunca firma webhooks. */
export function signMetaPayload(raw: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`;
}

function safeEqualStr(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  // Largos distintos → false sin llamar a timingSafeEqual (tira con largos distintos); el largo no es secreto.
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * GET del webhook (`hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`): ¿el token que mandó Meta es el nuestro?
 * Vacío contra vacío es false: un `WHATSAPP_WEBHOOK_VERIFY_TOKEN` sin configurar no puede validar un GET sin token.
 */
export function verifyTokenMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  return safeEqualStr(given, expected);
}

// ── Claves derivadas ───────────────────────────────────────────────────────────────────────────────────────────

const PHONE_LABEL = "kinesoft:wa-phone:v1";
const SIGNUP_LABEL = "kinesoft:wa-signup:v1";
const LOCAL_BASE = "kinesoft-local-dev";

const onVercel = () => Boolean(process.env.VERCEL_ENV || process.env.VERCEL);

/**
 * Clave HMAC derivada de `SUPABASE_SERVICE_ROLE_KEY` con una etiqueta propia (WA-D29: no hay una env más; misma
 * familia que `oauth-state`, `support-session`, `display-pairing`). Se lee `process.env` en cada llamada (los tests
 * la cambian en caliente) con memo por base.
 *
 * Sin service key: en local, una base determinista (el hash del teléfono se GUARDA en la base y el webhook lo
 * recalcula en otro proceso de `next dev`: una clave aleatoria por proceso rompería el ruteo de las respuestas). En
 * Vercel sin service key (el ENV la exige en Production) → tira: falla cerrado, nada se encola con un hash que después
 * no se puede volver a calcular.
 */
const memo = new Map<string, { base: string; key: Buffer }>();
function derivedKey(label: string): Buffer {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || (onVercel() ? null : LOCAL_BASE);
  if (!base) throw new Error(`[${label}] falta SUPABASE_SERVICE_ROLE_KEY`);
  const hit = memo.get(label);
  if (hit && hit.base === base) return hit.key;
  const key = createHmac("sha256", base).update(label).digest();
  memo.set(label, { base, key });
  return key;
}

// ── Teléfono ───────────────────────────────────────────────────────────────────────────────────────────────────

const E164_RE = /^\+[1-9][0-9]{6,14}$/;

/**
 * `toHash` / `fromHash` de M15 (CHECK `^[0-9a-f]{64}$`): HMAC-SHA256 con clave derivada (label
 * `kinesoft:wa-phone:v1`) del E.164. Un SHA-256 pelado no sirve: los celulares de AR son ~10^10, se revierten por
 * fuerza bruta en minutos y la tabla de mensajes quedaría con los teléfonos de todos los pacientes. Con la clave, sin
 * la service role no hay forma de pasar del hash al número. Tira si no es E.164 (bug del caller: el número viene de
 * `normalizeArMobile` o del `from` de Meta con `+`).
 */
export function phoneHash(e164: string): string {
  if (typeof e164 !== "string" || !E164_RE.test(e164)) throw new RangeError("[wa-phone] el número no es E.164");
  return createHmac("sha256", derivedKey(PHONE_LABEL)).update(e164, "utf8").digest("hex");
}

/**
 * Número enmascarado para el historial y la UI (`toMasked`, CHECK 4..32): `+54 9 11 ****-6789`. Celular de AR:
 * país, el 9, los 2 primeros dígitos del área y los últimos 4 (lo que necesita la Secretaría para reconocer «es el de
 * la madre»). Otro país: los 2 primeros dígitos y los últimos 4. Algo que no es E.164 → `****` (nunca el valor).
 */
export function maskPhone(e164: string): string {
  if (typeof e164 !== "string" || !E164_RE.test(e164)) return "****";
  const d = e164.slice(1);
  if (d.startsWith("549") && d.length === 13) return `+54 9 ${d.slice(3, 5)} ****-${d.slice(-4)}`;
  return `+${d.slice(0, 2)} ****-${d.slice(-4)}`;
}

// ── Cookie del alta (Embedded Signup) ──────────────────────────────────────────────────────────────────────────

/**
 * `kine_wa_signup`: la emite `startWhatsAppConnect` y la exige `completeWhatsAppConnect` (C-WA6 paso 1). Molde
 * `lib/mp-connect/oauth-state.ts`, con dos diferencias:
 *   - no hay `state` que viaje a Meta: el Embedded Signup v4 devuelve el `code` por el callback de `FB.login` en el
 *     MISMO navegador (no por una redirección), así que la defensa es la cookie atada a usuario + sesión + consultorio
 *     + nonce. El nonce vuelve del cliente en la action de completar (`ctx.nonce`): un `code` que llega de otra pestaña
 *     o de un intento anterior no conecta la cuenta;
 *   - `SameSite=Strict` y `path=/configuracion`: la action de completar es un POST same-origin desde esa página (no
 *     hay vuelta cross-site como en el OAuth de MP), y la cookie no viaja en ninguna otra ruta.
 * Firmada con su propia etiqueta (`kinesoft:wa-signup:v1`): una cookie del OAuth de MP no valida acá (lo cubre el test).
 */
export const WA_SIGNUP_COOKIE = "kine_wa_signup";
export const WA_SIGNUP_TTL_S = 10 * 60;
export const WA_SIGNUP_COOKIE_PATH = "/configuracion";

/**
 * GA WA2 («Quién conecta»): de quién es el número que se conecta. `clinic` = el número del consultorio (Configuración ›
 * WhatsApp, Titular); `practitioner` = el número propio del profesional (Configuración › Mi WhatsApp). Viaja firmado en
 * la cookie del alta (claims `k`/`p`) y `completeSignup` exige que el target del complete sea el mismo: un alta abierta
 * para el consultorio no puede terminar como cuenta propia (ni al revés, ni para otro profesional).
 */
export type WaSignupTarget = { kind: "clinic" } | { kind: "practitioner"; practitionerId: string };

export type WaSignupStateInput = {
  userId: string;
  sessionId: string;
  tenantId: string;
  nonce: string;
  /** Epoch en segundos (`waSignupExp(nowMs)`). */
  exp: number;
  /** GA WA2. Sin target = el consultorio (lo que emitía la cookie antes de WA2). */
  target?: WaSignupTarget;
  /** GA WA2 (D-WA2-6): el alta es de coexistencia (claim `f`). Sin valor = false. */
  coexistence?: boolean;
};
export type WaSignupStateClaims = Required<WaSignupStateInput>;
export type WaSignupStateError =
  | "bad_mac"
  | "expired"
  | "other_user"
  | "other_session"
  | "other_tenant"
  | "nonce_mismatch"
  | "other_target";
export type WaSignupStateContext = {
  userId: string;
  sessionId: string;
  tenantId: string;
  nonce: string;
  nowMs?: number;
  /** GA WA2: el target del complete. Sin valor = el consultorio. */
  target?: WaSignupTarget;
  /** GA WA2: si el complete es de coexistencia. Sin valor = false. */
  coexistence?: boolean;
};

const CLINIC_TARGET: WaSignupTarget = { kind: "clinic" };

const MAX_COOKIE_LEN = 2048;
const MAX_ID_LEN = 128;
const NONCE_RE = /^[A-Za-z0-9_-]{22,128}$/;
const EXP_SKEW_S = 5;

function okId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_ID_LEN;
}

function validTarget(t: unknown): t is WaSignupTarget {
  if (!t || typeof t !== "object") return false;
  const o = t as Record<string, unknown>;
  if (o.kind === "clinic") return true;
  return o.kind === "practitioner" && okId(o.practitionerId);
}

function validShape(o: WaSignupStateInput): boolean {
  return (
    okId(o.userId) &&
    okId(o.sessionId) &&
    okId(o.tenantId) &&
    typeof o.nonce === "string" &&
    NONCE_RE.test(o.nonce) &&
    typeof o.exp === "number" &&
    Number.isInteger(o.exp) &&
    (o.target === undefined || validTarget(o.target)) &&
    (o.coexistence === undefined || typeof o.coexistence === "boolean")
  );
}

function sameTarget(a: WaSignupTarget, b: WaSignupTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "clinic") return true;
  return b.kind === "practitioner" && safeEqualStr(a.practitionerId, b.practitionerId);
}

function signupMac(payload: string): string {
  return createHmac("sha256", derivedKey(SIGNUP_LABEL)).update(`cookie\0${payload}`).digest("base64url");
}

/** Nonce por intento de alta (256 bits). */
export function newSignupNonce(): string {
  return randomBytes(32).toString("base64url");
}

export function waSignupExp(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000) + WA_SIGNUP_TTL_S;
}

export function waSignupCookieOptions(): {
  httpOnly: true;
  sameSite: "strict";
  path: string;
  maxAge: number;
  secure: boolean;
} {
  return {
    httpOnly: true,
    sameSite: "strict",
    path: WA_SIGNUP_COOKIE_PATH,
    maxAge: WA_SIGNUP_TTL_S,
    secure: process.env.NODE_ENV === "production",
  };
}

/** Firma la cookie. Tira ante una entrada que nunca debería firmarse (bug del caller). */
export function makeSignupState(o: WaSignupStateInput): string {
  if (!validShape(o)) throw new Error("[wa-signup] entrada inválida");
  const target = o.target ?? CLINIC_TARGET;
  const payload = Buffer.from(
    JSON.stringify({
      u: o.userId,
      s: o.sessionId,
      t: o.tenantId,
      n: o.nonce,
      x: o.exp,
      // GA WA2: `k` = «c» (consultorio) | «p» (profesional), `p` = el practitionerId o null, `f` = coexistencia 0/1.
      k: target.kind === "clinic" ? "c" : "p",
      p: target.kind === "practitioner" ? target.practitionerId : null,
      f: o.coexistence ? 1 : 0,
    })
  ).toString("base64url");
  return `${payload}.${signupMac(payload)}`;
}

/** Los claims `k`/`p`/`f` (GA WA2). Una cookie firmada antes de WA2 no los trae: consultorio y sin coexistencia. */
function readTargetClaims(r: Record<string, unknown>): { target: WaSignupTarget; coexistence: boolean } | null {
  let target: WaSignupTarget;
  if (r.k === undefined || r.k === "c") {
    if (r.p !== undefined && r.p !== null) return null;
    target = CLINIC_TARGET;
  } else if (r.k === "p" && okId(r.p)) {
    target = { kind: "practitioner", practitionerId: r.p };
  } else return null;
  if (r.f !== undefined && r.f !== 0 && r.f !== 1) return null;
  return { target, coexistence: r.f === 1 };
}

/**
 * Valida la cookie contra el actor actual. Orden: firma → forma → vencimiento → usuario → sesión → consultorio →
 * nonce → target y coexistencia (GA WA2). Nunca tira (salvo la falla cerrada de la clave en Vercel sin service key).
 */
export function readSignupState(
  cookie: string | null | undefined,
  ctx: WaSignupStateContext
): WaSignupStateClaims | { error: WaSignupStateError } {
  const nowMs = ctx.nowMs ?? Date.now();
  if (!cookie || cookie.length > MAX_COOKIE_LEN) return { error: "bad_mac" };
  const parts = cookie.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { error: "bad_mac" };
  const [payload, sig] = parts;
  // Firma primero: no se parsea nada que no hayamos firmado nosotros.
  if (!safeEqualStr(signupMac(payload), sig)) return { error: "bad_mac" };

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { error: "bad_mac" };
  }
  if (!raw || typeof raw !== "object") return { error: "bad_mac" };
  const r = raw as Record<string, unknown>;
  const tc = readTargetClaims(r);
  if (!tc) return { error: "bad_mac" };
  const claims = { userId: r.u, sessionId: r.s, tenantId: r.t, nonce: r.n, exp: r.x, ...tc } as WaSignupStateClaims;
  if (!validShape(claims)) return { error: "bad_mac" };

  if (claims.exp * 1000 <= nowMs) return { error: "expired" };
  // Un exp más lejos que el TTL no lo emitimos nunca: solo con la clave filtrada o un bug → se rechaza.
  if (claims.exp * 1000 > nowMs + (WA_SIGNUP_TTL_S + EXP_SKEW_S) * 1000) return { error: "expired" };
  if (!okId(ctx.userId) || !safeEqualStr(claims.userId, ctx.userId)) return { error: "other_user" };
  if (!okId(ctx.sessionId) || !safeEqualStr(claims.sessionId, ctx.sessionId)) return { error: "other_session" };
  if (!okId(ctx.tenantId) || !safeEqualStr(claims.tenantId, ctx.tenantId)) return { error: "other_tenant" };
  if (typeof ctx.nonce !== "string" || !safeEqualStr(claims.nonce, ctx.nonce)) return { error: "nonce_mismatch" };
  // GA WA2: el alta se abrió para UN target (y con o sin coexistencia): el complete tiene que pedir lo mismo. Sin esto,
  // un profesional podría abrir el alta propia y completarla como la del consultorio (o al revés).
  const want = ctx.target ?? CLINIC_TARGET;
  if (!validTarget(want) || !sameTarget(claims.target, want)) return { error: "other_target" };
  if ((ctx.coexistence ?? false) !== claims.coexistence) return { error: "other_target" };
  return claims;
}

import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { BRAND_NAME } from "@/lib/brand";
import { env, fakeMpAllowed } from "@/lib/env";
import { formatARS, parseARS } from "@/lib/format";
import { MP_FAKE_PATH, mpRedirectUri } from "@/lib/mp-connect/constants";
import { mpAppUrl } from "@/lib/mp-connect/http";
import { signMpNotification } from "@/lib/mp-connect/signature";
// MPS-1b (C-MPS4): la suscripción SaaS (preapprovals, débitos) vive en su propio módulo; este router le delega sus rutas.
// Import circular a propósito (fake-mp-saas usa `fakeMpKit` de acá): ninguno de los dos toca al otro al evaluarse, solo
// adentro de funciones, así que el orden de carga no importa.
import { fakeMpSaasHandle, fakeMpSaasPanelSection, resetFakeMpSaas } from "@/lib/mp-connect/fake-mp-saas";

/**
 * Mercado Pago FALSO y simulador (T5 TP-P4, C-TP12, brief §25.9; TP-D21 + decisión 4 de Martin).
 *
 * Para qué: probar de punta a punta (dev, vitest, el `next start` del E2E) la conexión por OAuth, las preferencias y
 * el webhook SIN tocar Mercado Pago real ni el sandbox (regla de T5: nunca MP real desde un agente). El pago simulado
 * entra por la RUTA REAL del webhook, firmado con `MP_CONNECT_WEBHOOK_SECRET` y con el mismo manifiesto que MP
 * (`signMpNotification`), y el consumidor vuelve a pedir el pago a este fake con el token del vendedor: lo mismo que
 * hará con MP de verdad.
 *
 * Barreras para que nunca llegue a prod (§25.2 #11; se guarda por Vercel, no por NODE_ENV, porque el E2E corre
 * `next start` en production):
 *   1. `lib/env.ts` rechaza `MP_CONNECT_MODE=fake` en el boot con `VERCEL_ENV` o `VERCEL`;
 *   2. `fakeMpAllowed()` se mira en CADA request (`fakeMpHandle`) y en `simulateFakePayment`: fuera de fake o en
 *      Vercel → 404 / error, aunque el módulo esté en el bundle del server;
 *   3. el webhook simulado solo se POSTea al mismo origen que `NEXT_PUBLIC_APP_URL` (no es un cliente HTTP abierto).
 *
 * Estado en `globalThis` (un solo proceso: `next dev`, vitest o `next start`). Reiniciar el server lo vacía; por eso
 * los ids de pago llevan la hora (no chocan con los que ya quedaron en la base local).
 *
 * El HTML es deliberadamente simple (0 kB de bundle, TP-UI-D10). TP-3j pulió el copy y el estilo: el copy de §25.9 va
 * literal (banner, botones, autorización, «Forzar reconexión», «Webhook enviado · respuesta {n} · {resultado}») y lo que
 * lee quien prueba sigue el vocabulario de §25.10: la cosa que se paga es un «link de pago» (nunca «cobro» ni
 * «preferencia», aunque por dentro sea una preferencia de MP) y los estados del pago salen en castellano. Lo fija
 * `tests/unit/tp3j-fake-mp-html.test.ts`; el ratchet de `online-payments-copy.test.ts` cubre este archivo entero.
 */

export { fakeMpAllowed };

export const FAKE_MP_SELLERS = [
  { n: 1, userId: "900000001", nickname: "VENDEDOR_PRUEBA_1", label: "Vendedor de prueba 1", publicKey: "FAKE-pk-900000001" },
  { n: 2, userId: "900000002", nickname: "VENDEDOR_PRUEBA_2", label: "Vendedor de prueba 2", publicKey: "FAKE-pk-900000002" },
] as const;

/**
 * MPS-1b (C-MPS4): la cuenta de la PLATAFORMA (la que cobra la suscripción del SaaS) en el simulador. No pasa por el
 * OAuth: en MP real es `MP_ACCESS_TOKEN`, el token de la app; acá es un literal fijo que reconoce `bearerSeller` y que el
 * puerto (`lib/mercadopago-saas.ts`) manda en modo fake EN VEZ del de `.env*` (así un token real nunca viaja ni al fake).
 * Lo que cobra la plataforma (preapprovals, débitos, los links de pago de los cargos) avisa firmado con
 * `MP_WEBHOOK_SECRET`, el secreto del webhook de la plataforma, y no con el de la app de OAuth (C-MPS6).
 */
export const FAKE_MP_PLATFORM = { userId: "900000100", accessToken: "FAKE-PLATFORM-ACCESS-TOKEN", nickname: "PLATAFORMA_PRUEBA", label: "Plataforma de prueba" } as const;

/** Vida de un código de autorización (MP: 10 min) y de un access token (MP: 180 días). */
const CODE_TTL_MS = 10 * 60_000;
const ACCESS_TTL_S = 180 * 24 * 3600;

export type FakeMpOutcome = "approved" | "rejected" | "pending" | "refunded";
export type FakeMpMethod = "credit_card" | "debit_card" | "account_money" | "ticket";

type CodeRec = { sellerUserId: string; clientId: string; redirectUri: string; challenge: string; expMs: number; used: boolean };
type RefreshRec = { sellerUserId: string; clientId: string; used: boolean };
type PrefRec = {
  id: string;
  collectorId: string;
  body: Record<string, unknown>;
  amountCents: number;
  binary: boolean;
  notificationUrl: string | null;
  backUrls: { success?: string; failure?: string; pending?: string };
  externalReference: string | null;
  createdAt: string;
};
export type FakeMpPaymentRec = PaymentRec;
type PaymentRec = {
  id: string;
  /** "" en un débito de suscripción (no sale de una preferencia). */
  preferenceId: string;
  collectorId: string;
  status: "approved" | "rejected" | "pending" | "refunded";
  statusDetail: string;
  amountCents: number;
  refundedCents: number;
  methodId: string;
  typeId: FakeMpMethod;
  createdAt: string;
  approvedAt: string | null;
  updatedAt: string;
  externalReference: string | null;
  metadata: unknown;
  /** MPS-1b: los débitos de una suscripción traen `point_of_interaction.transaction_data.subscription_id`. */
  pointOfInteraction?: Record<string, unknown>;
};
/** CF5 MPX: un reintegro hecho por `POST /v1/payments/:id/refunds` (lo lee `fakeMpRefunds()` en los tests). */
export type FakeMpRefundRec = {
  id: string;
  paymentId: string;
  collectorId: string;
  amountCents: number;
  idempotencyKey: string;
  createdAt: string;
  /** Respuesta del webhook `payment.updated` que salió con el reintegro (0 si no respondió; null si no había a quién). */
  webhookStatus: number | null;
};
/** CF5 MPX: rutas a las que `fakeMpFailNext` les puede inyectar una respuesta. */
export type FakeMpRoute = "refund" | "search" | "payment" | "preference.create" | "preference.update" | "token";
type FailRec = { status: number; body?: unknown };
type Store = {
  codes: Map<string, CodeRec>;
  tokens: Map<string, { sellerUserId: string; expMs: number }>;
  refresh: Map<string, RefreshRec>;
  prefs: Map<string, PrefRec>;
  payments: Map<string, PaymentRec>;
  /** «Forzar reconexión»: el refresh de estos vendedores responde invalid_grant hasta un canje de código nuevo. */
  reauth: Set<string>;
  seq: number;
  /** CF5 MPX: reintegros hechos, y la respuesta guardada por `<vendedor>:<X-Idempotency-Key>` (replay idéntico). */
  refunds: FakeMpRefundRec[];
  refundReplies: Map<string, { status: number; body: unknown }>;
  /** CF5 MPX: respuestas inyectadas por ruta (`fakeMpFailNext`), en orden. */
  failNext: Map<FakeMpRoute, FailRec[]>;
};

const STORE_KEY = "__kinesoftFakeMpStore";

function freshStore(): Store {
  return {
    codes: new Map(),
    tokens: new Map(),
    refresh: new Map(),
    prefs: new Map(),
    payments: new Map(),
    reauth: new Set(),
    seq: 0,
    refunds: [],
    refundReplies: new Map(),
    failNext: new Map(),
  };
}

function store(): Store {
  const g = globalThis as unknown as Record<string, Store | undefined>;
  return (g[STORE_KEY] ??= freshStore());
}

/** Vacía el estado del fake (tests). */
export function resetFakeMp(): void {
  (globalThis as unknown as Record<string, Store | undefined>)[STORE_KEY] = freshStore();
  resetFakeMpSaas();
}

export class FakeMpError extends Error {
  constructor(
    public code: "not_allowed" | "not_found" | "preference_expired" | "nothing_to_refund" | "no_notification_url" | "notification_url_foreign" | "bad_amount"
  ) {
    super(`fake_mp:${code}`);
    this.name = "FakeMpError";
  }
}

function rand(bytes = 18): string {
  return randomBytes(bytes).toString("base64url");
}
function nowIso(): string {
  return new Date().toISOString();
}
function sellerBy(userId: string) {
  return FAKE_MP_SELLERS.find((s) => s.userId === userId) ?? null;
}
/** Vendedor o plataforma (para el «Cobra:» de la página de pago y `/users/me`). */
function collectorBy(userId: string): { userId: string; nickname: string; label: string; email: string } | null {
  if (userId === FAKE_MP_PLATFORM.userId) {
    return { userId, nickname: FAKE_MP_PLATFORM.nickname, label: FAKE_MP_PLATFORM.label, email: "plataforma@simulador.invalid" };
  }
  const s = sellerBy(userId);
  return s ? { userId, nickname: s.nickname, label: s.label, email: `vendedor${s.n}@simulador.invalid` } : null;
}
function fakeBase(): string {
  return `${mpAppUrl().replace(/\/+$/, "")}${MP_FAKE_PATH}`;
}

// ── Atajos para tests y helpers (tests/helpers/mp-connect-fake.ts) ──────────────────────────────────────────────

function issueTokens(sellerUserId: string, clientId: string) {
  const s = store();
  const seller = sellerBy(sellerUserId);
  const accessToken = `FAKE-${sellerUserId}-${rand()}`;
  const refreshToken = `FAKE-TG-${sellerUserId}-${rand()}`;
  s.tokens.set(accessToken, { sellerUserId, expMs: Date.now() + ACCESS_TTL_S * 1000 });
  s.refresh.set(refreshToken, { sellerUserId, clientId, used: false });
  return {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: ACCESS_TTL_S,
    scope: "offline_access read write",
    user_id: Number(sellerUserId),
    refresh_token: refreshToken,
    public_key: seller?.publicKey ?? null,
    // El fake se comporta como una cuenta de prueba: `live_mode` false (igual que sandbox con test_token).
    live_mode: false,
  };
}

/**
 * Tokens de un vendedor sin pasar por la pantalla de autorización (para `connectFakeAccount` de los tests). El
 * `clientId` tiene que ser el que después use el refresh (el de `oauth-client.ts`).
 */
export function fakeMpIssueTokens(seller: 1 | 2, clientId = process.env.MP_OAUTH_CLIENT_ID?.trim() || "kinesoft-fake-app") {
  const sel = FAKE_MP_SELLERS[seller - 1];
  const t = issueTokens(sel.userId, clientId);
  return { accessToken: t.access_token, refreshToken: t.refresh_token, userId: sel.userId, publicKey: sel.publicKey, nickname: sel.nickname };
}

/** «Forzar reconexión»: invalida los refresh vivos del vendedor (prueba `invalid_grant` → REAUTH_REQUIRED). */
export function fakeMpForceReauth(sellerUserId: string): void {
  const s = store();
  s.reauth.add(sellerUserId);
  for (const r of s.refresh.values()) if (r.sellerUserId === sellerUserId) r.used = true;
}

/**
 * CF5 MPX: la app REVOCADA desde Mercado Pago (lo que hace el vendedor en «Aplicaciones conectadas»): además de lo de
 * «Forzar reconexión», sus access tokens dejan de valer (401 en todo). Es el caso de D-CF5-15: un 401 con el token
 * vigente → refresh forzado → `invalid_grant` → REAUTH + aviso. `fakeMpForceReauth` solo no alcanza: con él el access
 * token sigue sirviendo hasta que vence (180 días) y nadie se entera.
 */
export function fakeMpRevokeApp(sellerUserId: string): void {
  fakeMpForceReauth(sellerUserId);
  const s = store();
  for (const [tok, t] of s.tokens) if (t.sellerUserId === sellerUserId) s.tokens.delete(tok);
}

/**
 * CF5 MPX: la PRÓXIMA llamada a esa ruta responde `status` (con `body`, o un error con forma de MP). Se encolan: dos
 * llamadas = dos respuestas. Para probar el mapeo de errores (5xx, 429, 403, sin saldo) y el 401 con token vigente.
 */
export function fakeMpFailNext(route: FakeMpRoute, status: number, body?: unknown): void {
  const s = store();
  s.failNext.set(route, [...(s.failNext.get(route) ?? []), { status, body }]);
}

/** CF5 MPX: los reintegros hechos (copias), en orden. */
export function fakeMpRefunds(): FakeMpRefundRec[] {
  return store().refunds.map((r) => ({ ...r }));
}

export function fakeMpGetPreference(id: string): (PrefRec & { expired: boolean }) | null {
  const p = store().prefs.get(id);
  return p ? { ...p, expired: prefExpired(p) } : null;
}
export function fakeMpGetPayment(id: string): PaymentRec | null {
  return store().payments.get(id) ?? null;
}

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...NO_STORE } });
}
function mpError(status: number, error: string, message: string): Response {
  return json({ error, message, status }, status);
}
function notFound(): Response {
  return new Response("Not found", { status: 404, headers: NO_STORE });
}
function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location, ...NO_STORE } });
}

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const BANNER =
  '<div class="banner"><strong>Simulador de Mercado Pago (solo desarrollo)</strong>' +
  "<p>Nada de esto toca Mercado Pago real. El pago pasa por el webhook de verdad, firmado con el secreto de prueba.</p></div>";

/*
 * Estilo inline (TP-UI-D10: nada de bundle ni de tokens de la app; esta página la sirve un route handler). Lo que importa
 * para QA: botones de 44 px (se prueba a 390 px), foco visible con teclado (QA manual #14), el banner amarillo arriba de
 * todo para que nadie confunda el simulador con Mercado Pago real, y `<main>` como landmark para el lector de pantalla.
 */
const STYLE = `
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:560px;margin:0 auto;padding:16px;color:#0f1f33;background:#f6f8fb;line-height:1.4}
.banner{background:#fff4d6;border:1px solid #e8c766;border-radius:8px;padding:12px;margin-bottom:16px}.banner p{margin:4px 0 0;font-size:14px}
h1{font-size:20px;margin:8px 0 12px;overflow-wrap:anywhere}h2{font-size:16px;margin:20px 0 8px}
form{margin:8px 0}p{margin:8px 0}
button{min-height:44px;padding:0 16px;font-size:15px;border-radius:8px;border:1px solid #9fb3c8;background:#fff;color:#0f1f33;cursor:pointer;max-width:100%}
button.primary{background:#009ee3;border-color:#009ee3;color:#fff}button:disabled{opacity:.5;cursor:not-allowed}
:focus-visible{outline:3px solid #0f1f33;outline-offset:2px}
a{color:#00639a}
.card{background:#fff;border:1px solid #dde4ec;border-radius:8px;padding:12px;margin:12px 0}.muted{color:#5b6b7d;font-size:14px}
.amount{font-size:24px;font-weight:700;margin:4px 0}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
label{display:grid;gap:4px;font-size:14px}
input{min-height:44px;font-size:15px;padding:0 8px;border:1px solid #9fb3c8;border-radius:6px;width:10em;max-width:100%}
@media (prefers-reduced-motion:no-preference){button{transition:background-color .15s}}
`;

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head><body><header>${BANNER}</header><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE } });
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const ct = req.headers.get("content-type") ?? "";
  try {
    if (ct.includes("application/json")) return ((await req.json()) ?? {}) as Record<string, unknown>;
    if (ct.includes("form")) return Object.fromEntries((await req.formData()).entries());
    const text = await req.text();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function bearerSeller(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return null;
  if (m[1].trim() === FAKE_MP_PLATFORM.accessToken) return FAKE_MP_PLATFORM.userId;
  const t = store().tokens.get(m[1].trim());
  if (!t || t.expMs < Date.now()) return null;
  return t.sellerUserId;
}

function s256(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}
const PKCE_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function prefExpired(p: PrefRec): boolean {
  if (p.body.expires !== true) return false;
  const to = typeof p.body.expiration_date_to === "string" ? Date.parse(p.body.expiration_date_to) : NaN;
  return Number.isFinite(to) && to <= Date.now();
}

/** Router del fake. Lo monta `app/api/mp/fake/[...path]/route.ts`; acá adentro se vuelve a mirar el guard. */
export async function fakeMpHandle(req: Request): Promise<Response> {
  if (!fakeMpAllowed()) return notFound();
  const url = new URL(req.url);
  const at = url.pathname.indexOf(MP_FAKE_PATH);
  const sub = at >= 0 ? url.pathname.slice(at + MP_FAKE_PATH.length) : url.pathname;
  const parts = sub.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method.toUpperCase();
  const [a, b, c] = parts;

  const injected = takeFailNext(routeOf(method, parts));
  if (injected) return injected;

  if (method === "GET" && (parts.length === 0 || (a === "panel" && parts.length === 1))) return panelPage();
  // MPS-1b (C-MPS4): `/preapproval[/:id]`, `/authorized_payments/:id`, `/subscriptions/checkout`, `/panel/suscripciones`.
  const saas = await fakeMpSaasHandle(req, url, parts, method);
  if (saas) return saas;
  if (method === "POST" && a === "panel" && b === "reconectar") return panelReauth(req);
  if (a === "authorization" && parts.length === 1) return method === "GET" ? authorizationPage(url) : authorizationDecide(req);
  if (method === "POST" && a === "oauth" && b === "token") return tokenEndpoint(req);
  if (method === "GET" && a === "users" && b === "me") return usersMe(req);
  if (a === "checkout" && b === "preferences") {
    if (method === "POST" && !c) return createPreference(req);
    if (c && (method === "PUT" || method === "GET")) return preferenceById(req, c, method);
  }
  // CF5 MPX: búsqueda y reintegros ANTES de `/v1/payments/:id` («search» no es un id).
  if (method === "GET" && a === "v1" && b === "payments" && c === "search" && parts.length === 3) return searchPayments(req, url);
  if (method === "POST" && a === "v1" && b === "payments" && c && parts[3] === "refunds" && parts.length === 4) return refundPayment(req, c);
  if (method === "GET" && a === "v1" && b === "payments" && c && parts.length === 3) return paymentById(req, c);
  if (a === "checkout" && b && b !== "preferences") {
    if (method === "GET" && !c) return checkoutPage(b);
    if (method === "POST" && c === "simulate") return checkoutSimulate(req, b);
  }
  return mpError(404, "not_found", "Ruta del simulador inexistente");
}

// ── OAuth ────────────────────────────────────────────────────────────────────────────────────────────────────────

function authorizationPage(url: URL): Response {
  const q = url.searchParams;
  const clientId = q.get("client_id") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  const challenge = q.get("code_challenge") ?? "";
  const challengeMethod = q.get("code_challenge_method") ?? "";
  const state = q.get("state") ?? "";
  const problems: string[] = [];
  if (!clientId) problems.push("Falta client_id.");
  if (q.get("response_type") !== "code") problems.push("response_type tiene que ser code.");
  // `redirect_uri` exacta: la «registrada» en el fake es la del callback de esta misma app.
  if (redirectUri !== mpRedirectUri(mpAppUrl())) problems.push("La redirect_uri no coincide con la registrada.");
  if (!challenge || challengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    problems.push("PKCE obligatorio: code_challenge con code_challenge_method=S256.");
  }
  if (problems.length) {
    return page("Autorización inválida", `<h1>No se puede autorizar</h1><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`, 400);
  }
  const hidden = [
    ["client_id", clientId],
    ["redirect_uri", redirectUri],
    ["state", state],
    ["code_challenge", challenge],
  ]
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join("");
  const buttons = FAKE_MP_SELLERS.map(
    (s) => `<p><button class="primary" type="submit" name="seller" value="${s.userId}">Autorizar como ${esc(s.label)}</button></p>`
  ).join("");
  return page(
    `Autorizar ${BRAND_NAME}`,
    `<h1>${esc(BRAND_NAME)} quiere cobrar con tu cuenta</h1><p class="muted">Elegí con qué cuenta de prueba conectar. «Cancelar» vuelve a la app como si no dieras el permiso.</p><form method="post" action="${MP_FAKE_PATH}/authorization">${hidden}${buttons}<p><button type="submit" name="seller" value="cancel">Cancelar</button></p></form>`
  );
}

async function authorizationDecide(req: Request): Promise<Response> {
  const b = await readBody(req);
  const redirectUri = String(b.redirect_uri ?? "");
  if (redirectUri !== mpRedirectUri(mpAppUrl())) return page("Autorización inválida", "<h1>La redirect_uri no coincide con la registrada.</h1>", 400);
  const target = new URL(redirectUri);
  const state = String(b.state ?? "");
  if (state) target.searchParams.set("state", state);
  const sellerUserId = String(b.seller ?? "");
  if (sellerUserId === "cancel" || !sellerBy(sellerUserId)) {
    target.searchParams.set("error", "access_denied");
    return redirect(target.toString());
  }
  const challenge = String(b.code_challenge ?? "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return page("Autorización inválida", "<h1>Falta el code_challenge (PKCE).</h1>", 400);
  const code = `FAKE-CODE-${rand()}`;
  store().codes.set(code, {
    sellerUserId,
    clientId: String(b.client_id ?? ""),
    redirectUri,
    challenge,
    expMs: Date.now() + CODE_TTL_MS,
    used: false,
  });
  target.searchParams.set("code", code);
  return redirect(target.toString());
}

async function tokenEndpoint(req: Request): Promise<Response> {
  const s = store();
  const b = await readBody(req);
  const clientId = String(b.client_id ?? "");
  if (!clientId || !String(b.client_secret ?? "")) return mpError(401, "invalid_client", "Faltan client_id o client_secret");
  if (b.grant_type === "authorization_code") {
    const code = s.codes.get(String(b.code ?? ""));
    if (!code) return mpError(400, "invalid_grant", "Código inexistente");
    if (code.used) return mpError(400, "invalid_grant", "Código ya usado");
    // Un uso: cualquier presentación lo consume, aun si falla después (no se reintenta un código con otro verifier).
    code.used = true;
    if (code.expMs < Date.now()) return mpError(400, "invalid_grant", "Código vencido");
    if (code.clientId !== clientId) return mpError(400, "invalid_grant", "El código es de otra aplicación");
    if (String(b.redirect_uri ?? "") !== code.redirectUri) return mpError(400, "invalid_grant", "redirect_uri distinta de la autorizada");
    const verifier = String(b.code_verifier ?? "");
    if (!PKCE_RE.test(verifier) || s256(verifier) !== code.challenge) {
      return mpError(400, "invalid_grant", "PKCE: code_verifier inválido");
    }
    s.reauth.delete(code.sellerUserId);
    return json(issueTokens(code.sellerUserId, clientId));
  }
  if (b.grant_type === "refresh_token") {
    const r = s.refresh.get(String(b.refresh_token ?? ""));
    if (!r || r.used || r.clientId !== clientId || s.reauth.has(r.sellerUserId)) {
      return mpError(400, "invalid_grant", "Refresh token inválido, usado o revocado");
    }
    // Rotativo: el refresh usado no sirve más.
    r.used = true;
    return json(issueTokens(r.sellerUserId, clientId));
  }
  return mpError(400, "unsupported_grant_type", "grant_type no soportado");
}

function usersMe(req: Request): Response {
  const sellerUserId = bearerSeller(req);
  const who = sellerUserId ? collectorBy(sellerUserId) : null;
  if (!who) return mpError(401, "unauthorized", "invalid access token");
  return json({ id: Number(who.userId), nickname: who.nickname, site_id: "MLA", email: who.email });
}

// ── Preferencias y pagos ─────────────────────────────────────────────────────────────────────────────────────────

async function createPreference(req: Request): Promise<Response> {
  const collectorId = bearerSeller(req);
  if (!collectorId) return mpError(401, "unauthorized", "invalid access token");
  const body = await readBody(req);
  const items = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
  const item = items[0];
  const unitCents = typeof item?.unit_price === "number" ? parseARS(item.unit_price) : null;
  const qty = typeof item?.quantity === "number" && Number.isInteger(item.quantity) && item.quantity > 0 ? item.quantity : 1;
  if (!item || unitCents === null || unitCents <= 0 || (item.currency_id ?? "ARS") !== "ARS") {
    return mpError(400, "invalid_items", "items[0] necesita unit_price > 0 en ARS");
  }
  const s = store();
  const id = `${collectorId}-fake-${rand(9)}`;
  const backUrls = (body.back_urls ?? {}) as PrefRec["backUrls"];
  const pm = body.payment_methods as { excluded_payment_types?: { id: string }[] } | undefined;
  const rec: PrefRec = {
    id,
    collectorId,
    body,
    amountCents: unitCents * qty,
    binary: body.binary_mode === true,
    notificationUrl: typeof body.notification_url === "string" ? body.notification_url : null,
    backUrls,
    externalReference: typeof body.external_reference === "string" ? body.external_reference : null,
    createdAt: nowIso(),
  };
  void pm; // las exclusiones se guardan en `body`; el simulador no las aplica (QA del monto y del estado, no del medio)
  s.prefs.set(id, rec);
  return json(prefJson(rec), 201);
}

function prefJson(p: PrefRec) {
  const init = `${fakeBase()}/checkout/${encodeURIComponent(p.id)}`;
  return { ...p.body, id: p.id, collector_id: Number(p.collectorId), init_point: init, sandbox_init_point: init, date_created: p.createdAt };
}

async function preferenceById(req: Request, id: string, method: string): Promise<Response> {
  const collectorId = bearerSeller(req);
  if (!collectorId) return mpError(401, "unauthorized", "invalid access token");
  const p = store().prefs.get(id);
  if (!p || p.collectorId !== collectorId) return mpError(404, "not_found", "Preference not found");
  if (method === "PUT") {
    const b = await readBody(req);
    // Solo lo que usa T5 para vencer una preferencia (`mpExpirePreference`).
    if (typeof b.expires === "boolean") p.body.expires = b.expires;
    if (typeof b.expiration_date_to === "string") p.body.expiration_date_to = b.expiration_date_to;
  }
  return json(prefJson(p));
}

function paymentJson(p: PaymentRec) {
  return {
    id: Number(p.id),
    status: p.status,
    status_detail: p.statusDetail,
    transaction_amount: p.amountCents / 100,
    transaction_amount_refunded: p.refundedCents / 100,
    currency_id: "ARS",
    external_reference: p.externalReference,
    preference_id: p.preferenceId || null,
    collector_id: Number(p.collectorId),
    payment_method_id: p.methodId,
    payment_type_id: p.typeId,
    installments: 1,
    date_created: p.createdAt,
    date_approved: p.approvedAt,
    date_last_updated: p.updatedAt,
    live_mode: false,
    metadata: p.metadata ?? {},
    ...(p.pointOfInteraction ? { point_of_interaction: p.pointOfInteraction } : {}),
    card: p.typeId === "credit_card" || p.typeId === "debit_card" ? { last_four_digits: "4242" } : {},
    payer: { email: "comprador@simulador.invalid" },
  };
}

function paymentById(req: Request, id: string): Response {
  const sellerUserId = bearerSeller(req);
  if (!sellerUserId) return mpError(401, "unauthorized", "invalid access token");
  const p = store().payments.get(id);
  // 404 (no 403) si el pago es de otro vendedor: como MP, no se confirma que exista.
  if (!p || p.collectorId !== sellerUserId) return mpError(404, "not_found", "Payment not found");
  return json(paymentJson(p));
}

// ── Reintegros, búsqueda y fallas inyectadas (CF5 MPX) ───────────────────────────────────────────────────────────

function routeOf(method: string, parts: string[]): FakeMpRoute | null {
  const [a, b, c] = parts;
  if (a === "oauth" && b === "token" && method === "POST") return "token";
  if (a === "checkout" && b === "preferences") return c ? (method === "PUT" ? "preference.update" : null) : method === "POST" ? "preference.create" : null;
  if (a === "v1" && b === "payments" && c) {
    if (c === "search" && method === "GET") return "search";
    if (parts[3] === "refunds" && method === "POST") return "refund";
    if (parts.length === 3 && method === "GET") return "payment";
  }
  return null;
}

function takeFailNext(route: FakeMpRoute | null): Response | null {
  if (!route) return null;
  const q = store().failNext.get(route);
  const next = q?.shift();
  if (!next) return null;
  return next.body === undefined ? mpError(next.status, "fake_failure", "Falla simulada por el test") : json(next.body, next.status);
}

let refundSeq = 0;

/**
 * POST /v1/payments/:id/refunds como MP (S12/S13 lo verifican en sandbox):
 * - `X-Idempotency-Key` obligatoria (MP la exige en los POST desde 2024): sin ella, 400;
 * - la misma clave del mismo vendedor devuelve la MISMA respuesta y no reintegra de nuevo (ni avisa de nuevo);
 * - `{}` = el resto del pago; `{ amount }` = parcial. Parcial deja `approved` + `partially_refunded`; llegar al total
 *   deja `refunded`. Más que lo disponible o un pago no aprobado → 400; ya reintegrado entero → 400 «already refunded»;
 * - un pago de otro vendedor → 404 (como el GET: no se confirma que exista);
 * - cada reintegro nuevo POSTea el aviso FIRMADO `payment.updated` a la `notification_url` de su preferencia, ANTES de
 *   responder (determinístico para los tests; en MP llega después, por eso el consumidor es idempotente).
 * Las respuestas de error no se guardan bajo la clave: un 400 por estado puede cambiar si cambia el pago.
 */
async function refundPayment(req: Request, id: string): Promise<Response> {
  const collectorId = bearerSeller(req);
  if (!collectorId) return mpError(401, "unauthorized", "invalid access token");
  const key = (req.headers.get("x-idempotency-key") ?? "").trim();
  if (!key) return mpError(400, "bad_request", "X-Idempotency-Key header is required");
  const s = store();
  const replay = s.refundReplies.get(`${collectorId}:${key}`);
  if (replay) return json(replay.body, replay.status);

  const p = s.payments.get(id);
  if (!p || p.collectorId !== collectorId) return mpError(404, "not_found", "Payment not found");
  const b = await readBody(req);
  const remaining = p.amountCents - p.refundedCents;
  if (p.status === "refunded" || remaining <= 0) return mpError(400, "bad_request", "Payment already refunded");
  if (p.status !== "approved") return mpError(400, "bad_request", "Invalid payment status for refund");
  let amountCents = remaining;
  if (b.amount !== undefined) {
    const c = typeof b.amount === "number" ? parseARS(b.amount) : null;
    if (c === null || c <= 0) return mpError(400, "bad_request", "Invalid refund amount");
    if (c > remaining) return mpError(400, "bad_request", "The refund amount exceeds the available amount");
    amountCents = c;
  }

  const now = nowIso();
  p.refundedCents += amountCents;
  p.status = p.refundedCents >= p.amountCents ? "refunded" : "approved";
  p.statusDetail = p.status === "refunded" ? "refunded" : "partially_refunded";
  p.updatedAt = now;
  refundSeq += 1;
  const rec: FakeMpRefundRec = {
    id: `${Date.now()}${String(refundSeq % 1000).padStart(3, "0")}`,
    paymentId: p.id,
    collectorId,
    amountCents,
    idempotencyKey: key,
    createdAt: now,
    webhookStatus: null,
  };
  s.refunds.push(rec);
  const body = {
    id: Number(rec.id),
    payment_id: Number(p.id),
    amount: amountCents / 100,
    status: "approved",
    refund_mode: "standard",
    adjustment_amount: 0,
    date_created: now,
    source: { id: collectorId, type: "collector" },
    metadata: {},
  };
  s.refundReplies.set(`${collectorId}:${key}`, { status: 201, body });

  const pref = p.preferenceId ? s.prefs.get(p.preferenceId) : undefined;
  if (pref?.notificationUrl) {
    try {
      rec.webhookStatus = (await postWebhook(pref, p, "payment.updated")).webhookStatus;
    } catch {
      rec.webhookStatus = 0; // el aviso es de MP: si no llega, el reintegro igual quedó hecho
    }
  }
  return json(body, 201);
}

/**
 * GET /v1/payments/search como MP: SOLO los pagos del vendedor del token (S14), filtrados por `external_reference` si
 * viene, ordenados por `date_created` (`criteria` asc/desc, default desc) y con `limit` (default 30, tope 1000 como MP).
 */
function searchPayments(req: Request, url: URL): Response {
  const collectorId = bearerSeller(req);
  if (!collectorId) return mpError(401, "unauthorized", "invalid access token");
  const q = url.searchParams;
  const ext = q.get("external_reference");
  const asc = (q.get("criteria") ?? "desc").toLowerCase() === "asc";
  const rawLimit = Number(q.get("limit") ?? 30);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 30;
  const all = [...store().payments.values()]
    .filter((p) => p.collectorId === collectorId && (ext === null || p.externalReference === ext))
    .sort((x, y) => (x.createdAt === y.createdAt ? x.id.localeCompare(y.id) : x.createdAt < y.createdAt ? -1 : 1));
  if (!asc) all.reverse();
  const results = all.slice(0, limit).map(paymentJson);
  return json({ paging: { total: all.length, limit, offset: 0 }, results });
}

// ── Simulador ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Id numérico de pago con la hora adelante: no choca con los que ya quedaron en la base local de otra corrida. */
function nextPaymentId(): string {
  const s = store();
  s.seq += 1;
  return `${Date.now()}${String(s.seq % 1000).padStart(3, "0")}`;
}

const METHOD_IDS: Record<FakeMpMethod, string> = {
  credit_card: "visa",
  debit_card: "debvisa",
  account_money: "account_money",
  ticket: "pagofacil",
};

/**
 * Crea (o reintegra) un pago de la preferencia y POSTea la notificación FIRMADA a su `notification_url` real (con su
 * `?acct=`), agregando `data.id` y `type=payment` como MP. Devuelve el status HTTP con que respondió el webhook (0 si
 * no respondió) y, si la ruta lo informa, su `result`.
 */
export async function simulateFakePayment(o: {
  preferenceId: string;
  outcome: FakeMpOutcome;
  amountCents?: number;
  method?: FakeMpMethod;
}): Promise<{ paymentId: string; webhookStatus: number; webhookResult?: string }> {
  if (!fakeMpAllowed()) throw new FakeMpError("not_allowed");
  const s = store();
  const pref = s.prefs.get(o.preferenceId);
  if (!pref) throw new FakeMpError("not_found");
  const now = nowIso();
  let pay: PaymentRec;
  if (o.outcome === "refunded") {
    const approved = [...s.payments.values()].filter((p) => p.preferenceId === pref.id && p.status === "approved").pop();
    if (!approved) throw new FakeMpError("nothing_to_refund");
    approved.status = "refunded";
    approved.statusDetail = "refunded";
    approved.refundedCents = approved.amountCents;
    approved.updatedAt = now;
    pay = approved;
  } else {
    // MP no deja pagar una preferencia vencida: el simulador tampoco (QA de la expiración).
    if (prefExpired(pref)) throw new FakeMpError("preference_expired");
    const amountCents = o.amountCents ?? pref.amountCents;
    if (!Number.isInteger(amountCents) || amountCents <= 0) throw new FakeMpError("bad_amount");
    // `binary_mode`: MP nunca deja un pago en pending, lo resuelve aprobado o rechazado.
    const status = o.outcome === "pending" && pref.binary ? "rejected" : o.outcome;
    const typeId: FakeMpMethod = o.method ?? (status === "pending" ? "ticket" : "credit_card");
    pay = {
      id: nextPaymentId(),
      preferenceId: pref.id,
      collectorId: pref.collectorId,
      status,
      statusDetail: status === "approved" ? "accredited" : status === "rejected" ? "cc_rejected_other_reason" : "pending_waiting_payment",
      amountCents,
      refundedCents: 0,
      methodId: METHOD_IDS[typeId],
      typeId,
      createdAt: now,
      approvedAt: status === "approved" ? now : null,
      updatedAt: now,
      externalReference: pref.externalReference,
      metadata: pref.body.metadata ?? {},
    };
    s.payments.set(pay.id, pay);
  }
  const hook = await postWebhook(pref, pay, o.outcome === "refunded" ? "payment.updated" : "payment.created");
  return { paymentId: pay.id, ...hook };
}

async function postWebhook(pref: PrefRec, pay: PaymentRec, action: string): Promise<{ webhookStatus: number; webhookResult?: string }> {
  if (!pref.notificationUrl) throw new FakeMpError("no_notification_url");
  let target: URL;
  try {
    target = new URL(pref.notificationUrl);
  } catch {
    throw new FakeMpError("no_notification_url");
  }
  // Se conservan los parámetros que ya traía la `notification_url` (`?acct=` de T5, `?scope=saas` de la suscripción).
  target.searchParams.set("data.id", pay.id);
  target.searchParams.set("type", "payment");

  // MPS-1b (C-MPS4/C-MPS6): lo que cobra la plataforma lo firma el secreto del webhook de la PLATAFORMA; lo del vendedor,
  // el de la app de OAuth (T5). Si el fake firmara todo con uno solo, el E2E no vería una rama verificando con el
  // secreto equivocado.
  const secret = pref.collectorId === FAKE_MP_PLATFORM.userId ? platformHookSecret() : connectHookSecret();
  const body = {
    action,
    api_version: "v1",
    data: { id: pay.id },
    date_created: nowIso(),
    id: Date.now(),
    live_mode: false,
    type: "payment",
    user_id: pref.collectorId,
  };
  return postSignedNotification({ url: target, dataId: pay.id, secret, body });
}

function connectHookSecret(): string | undefined {
  return process.env.MP_CONNECT_WEBHOOK_SECRET?.trim() || env.MP_CONNECT_WEBHOOK_SECRET;
}
function platformHookSecret(): string | undefined {
  return process.env.MP_WEBHOOK_SECRET?.trim() || env.MP_WEBHOOK_SECRET;
}

/**
 * POST firmado (`x-signature` con el manifiesto de MP) a una URL de ESTA app. Sin secreto va sin firma: la ruta lo
 * rechaza (401 en `?acct=` con firma obligatoria, 503 en la rama SaaS) y eso se ve en el resultado, que es justo lo que
 * hay que notar en QA.
 */
async function postSignedNotification(o: {
  url: URL;
  dataId: string;
  secret: string | undefined;
  body: Record<string, unknown>;
}): Promise<{ webhookStatus: number; webhookResult?: string }> {
  const target = o.url;
  // Solo a esta misma app: el simulador no es un cliente HTTP para pegarle a cualquier host con una firma válida.
  if (target.origin !== new URL(mpAppUrl()).origin) throw new FakeMpError("notification_url_foreign");
  const requestId = randomUUID();
  const headers: Record<string, string> = { "content-type": "application/json", "x-request-id": requestId };
  if (o.secret) {
    headers["x-signature"] = signMpNotification({ dataId: o.dataId, secret: o.secret, ts: Math.floor(Date.now() / 1000), requestId });
  }
  const body = o.body;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  try {
    const res = await globalThis.fetch(target.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ac.signal,
      cache: "no-store",
    });
    let webhookResult: string | undefined;
    try {
      const j = (await res.json()) as { result?: unknown };
      if (typeof j?.result === "string") webhookResult = j.result;
    } catch {
      /* la ruta puede responder sin cuerpo */
    }
    return { webhookStatus: res.status, webhookResult };
  } catch {
    return { webhookStatus: 0 };
  } finally {
    clearTimeout(timer);
  }
}

// ── Páginas del simulador ────────────────────────────────────────────────────────────────────────────────────────

function checkoutPage(prefId: string): Response {
  const s = store();
  const p = s.prefs.get(prefId);
  if (!p) return page("Link de pago inexistente · Simulador", "<h1>No encontramos este link de pago</h1>", 404);
  const expired = prefExpired(p);
  const hasApproved = [...s.payments.values()].some((x) => x.preferenceId === p.id && x.status === "approved");
  const title = String((p.body.items as { title?: string }[] | undefined)?.[0]?.title ?? "Pago");
  const action = `${MP_FAKE_PATH}/checkout/${encodeURIComponent(p.id)}/simulate`;
  const dis = (off: boolean) => (off ? " disabled" : "");
  const back = p.backUrls.failure ?? p.backUrls.success ?? null;
  const seller = collectorBy(p.collectorId);
  return page(
    "Pagar · Simulador",
    `<h1>${esc(title)}</h1>
<div class="card"><p class="amount">${esc(formatARS(p.amountCents))}</p>
<p class="muted">Cobra: ${esc(seller?.label ?? p.collectorId)}${seller ? ` (${esc(seller.nickname)})` : ""}</p>
${expired ? '<p role="alert"><strong>Este link de pago venció: Mercado Pago no deja pagarlo.</strong></p>' : ""}
<form method="post" action="${esc(action)}">
<p><button class="primary" type="submit" name="outcome" value="approved"${dis(expired)}>Simular pago aprobado</button></p>
<p><button type="submit" name="outcome" value="rejected"${dis(expired)}>Simular pago rechazado</button></p>
<p><button type="submit" name="outcome" value="pending"${dis(expired || p.binary)}>Simular pago pendiente</button>${p.binary ? ' <span class="muted">(este link de pago no admite pagos pendientes)</span>' : ""}</p>
<p><button type="submit" name="outcome" value="refunded"${dis(!hasApproved)}>Simular reintegro</button>${hasApproved ? "" : ' <span class="muted">(primero tiene que haber un pago aprobado)</span>'}</p>
</form>
<form method="post" action="${esc(action)}"><input type="hidden" name="outcome" value="approved">
<div class="row"><label>Otro monto (en pesos)<input name="amount" inputmode="decimal" autocomplete="off" required></label>
<button type="submit"${dis(expired)}>Simular con otro monto</button></div>
<p class="muted">Sirve para probar el control de monto: el webhook tiene que responder «monto distinto».</p></form></div>
${back ? `<p><a href="${esc(back)}">Volver al sitio</a></p>` : ""}`,
    expired ? 410 : 200
  );
}

async function checkoutSimulate(req: Request, prefId: string): Promise<Response> {
  const b = await readBody(req);
  const outcome = String(b.outcome ?? "");
  if (!["approved", "rejected", "pending", "refunded"].includes(outcome)) return page("Simulación inválida", "<h1>Opción inválida</h1>", 400);
  let amountCents: number | undefined;
  if (typeof b.amount === "string" && b.amount.trim() !== "") {
    const c = parseARS(b.amount);
    if (c === null || c <= 0) return page("Monto inválido", "<h1>Monto inválido</h1>", 400);
    amountCents = c;
  }
  const pref = store().prefs.get(prefId);
  let r: Awaited<ReturnType<typeof simulateFakePayment>>;
  try {
    r = await simulateFakePayment({ preferenceId: prefId, outcome: outcome as FakeMpOutcome, amountCents });
  } catch (e) {
    const code = e instanceof FakeMpError ? e.code : "error";
    const msg =
      code === "preference_expired"
        ? "Este link de pago venció: Mercado Pago no deja pagarlo."
        : code === "nothing_to_refund"
          ? "No hay un pago aprobado para reintegrar."
          : `No se pudo simular (${code}).`;
    return page("No se pudo simular", `<h1>${esc(msg)}</h1>`, code === "preference_expired" ? 410 : 409);
  }
  const resultLine = `Webhook enviado · respuesta ${r.webhookStatus} · ${resultLabel(r.webhookResult)}`;
  const status = fakeMpGetPayment(r.paymentId)?.status ?? outcome;
  const back = status === "approved" ? pref?.backUrls.success : status === "pending" ? pref?.backUrls.pending : status === "rejected" ? pref?.backUrls.failure : null;
  if (back && outcome !== "refunded") {
    // Mismos parámetros que agrega MP al volver (la página de resultado los ignora salvo para mostrar el estado).
    try {
      const u = new URL(back);
      u.searchParams.set("payment_id", r.paymentId);
      u.searchParams.set("collection_id", r.paymentId);
      u.searchParams.set("status", status);
      u.searchParams.set("collection_status", status);
      u.searchParams.set("preference_id", prefId);
      if (pref?.externalReference) u.searchParams.set("external_reference", pref.externalReference);
      return redirect(u.toString());
    } catch {
      /* back_url inválida: se muestra el resultado */
    }
  }
  const backAny = pref?.backUrls.success ?? pref?.backUrls.failure ?? null;
  return page(
    "Resultado · Simulador",
    `<h1>${esc(resultLine)}</h1><p class="muted">Pago ${esc(r.paymentId)} · ${esc(PAYMENT_STATUS_ES[status] ?? status)}</p>${backAny ? `<p><a href="${esc(backAny)}">Volver al sitio</a></p>` : ""}`
  );
}

/** Estado del pago simulado en castellano (lo lee quien prueba; el valor crudo de MP queda en el JSON del fake). */
const PAYMENT_STATUS_ES: Record<string, string> = {
  approved: "aprobado",
  rejected: "rechazado",
  pending: "pendiente",
  refunded: "reintegrado",
};

function resultLabel(result: string | undefined): string {
  if (result === "applied") return "aplicado";
  if (result === "replay") return "repetido";
  if (result === "mismatch") return "monto distinto";
  if (result === "ignored") return "ignorado";
  return result ?? "sin detalle";
}

function panelPage(): Response {
  const s = store();
  const rows = FAKE_MP_SELLERS.map((sel) => {
    const live = [...s.tokens.values()].filter((t) => t.sellerUserId === sel.userId && t.expMs > Date.now()).length;
    const prefs = [...s.prefs.values()].filter((p) => p.collectorId === sel.userId).length;
    return `<div class="card"><strong>${esc(sel.label)}</strong> <span class="muted">(${esc(sel.nickname)} · ${sel.userId})</span>
<p class="muted">${live} ${live === 1 ? "token vivo" : "tokens vivos"} · ${prefs} ${prefs === 1 ? "link de pago" : "links de pago"}${s.reauth.has(sel.userId) ? " · reconexión forzada" : ""}</p>
<form method="post" action="${MP_FAKE_PATH}/panel/reconectar"><input type="hidden" name="seller" value="${sel.userId}"><button type="submit">Forzar reconexión</button></form></div>`;
  }).join("");
  const pays = [...s.payments.values()]
    .slice(-10)
    .reverse()
    .map((p) => `<li>${esc(p.id)} · ${esc(PAYMENT_STATUS_ES[p.status] ?? p.status)} · ${esc(formatARS(p.amountCents))}</li>`)
    .join("");
  return page(
    "Simulador de Mercado Pago",
    `<h1>Cuentas de prueba</h1><p class="muted">«Forzar reconexión» hace que la próxima renovación del token falle (invalid_grant): la cuenta pasa a «a reconectar» y su turnero reserva sin cobro online.</p>${rows}<h2>Últimos pagos</h2><ul>${pays || "<li>Sin pagos todavía</li>"}</ul>${fakeMpSaasPanelSection()}`
  );
}

async function panelReauth(req: Request): Promise<Response> {
  const b = await readBody(req);
  const sellerUserId = String(b.seller ?? "");
  if (sellerBy(sellerUserId)) fakeMpForceReauth(sellerUserId);
  return redirect(`${MP_FAKE_PATH}/panel`);
}

/**
 * MPS-1b (C-MPS4): lo que `fake-mp-saas.ts` reusa de este módulo (HTML, JSON, bearer, pagos y notificaciones firmadas).
 * Un solo objeto en vez de exportar cada helper: no amplía la superficie que usan T5 y sus tests. Interno del simulador.
 */
export const fakeMpKit = {
  page,
  json,
  mpError,
  notFound,
  redirect,
  esc,
  readBody,
  bearerSeller,
  nowIso,
  fakeBase,
  nextPaymentId,
  putPayment(p: PaymentRec): void {
    store().payments.set(p.id, p);
  },
  getPayment(id: string): PaymentRec | null {
    return store().payments.get(id) ?? null;
  },
  postSignedNotification,
  platformHookSecret,
  resultLabel,
  paymentStatusEs: (s: string) => PAYMENT_STATUS_ES[s] ?? s,
};

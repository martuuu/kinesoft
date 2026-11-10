import "server-only";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { mpConnectMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { mpFetch } from "@/lib/mp-connect/http";
import { refreshTokens } from "@/lib/mp-connect/oauth-client";
import { markAccountReauthRequiredInTx, restoreActiveAfterRefreshInTx } from "@/lib/mp-connect/accounts-internal";
import { SecretBoxError, mpCredentialAad, openSecret, sealSecret, sealedKid, type MpCredentialField } from "@/lib/secret-box";
import type { MpAccountKind, MpAccountStatus } from "@/lib/online-payments-types";

/**
 * Cliente de Mercado Pago CON la cuenta del vendedor (T5, C-TP3 del plan §25.4: `account-client.ts`). TP-2b.
 *
 * Por qué existe: cada cobro online es una preferencia creada con el token del PROFESIONAL (o del consultorio), nunca
 * con el de la plataforma (H-TP1). Todo lo que habla con MP en nombre de una cuenta conectada pasa por acá, así el
 * manejo del token (abrir el sobre, refrescar, marcar «Reconectá») vive en un solo lugar.
 *
 * - `withAccountToken` abre la credencial (`openSecret` + `mpCredentialAad(mpAccountId, campo)` de `lib/secret-box.ts`)
 *   y refresca si vence en menos de 5 minutos. El refresh token de MP es ROTATIVO (el usado deja de servir).
 * - CF4 MPR (cf4-design §C.a): el refresh va SERIALIZADO por cuenta. Antes dos requests (o el cron y un request) que
 *   refrescaban a la vez canjeaban el mismo refresh token: uno ganaba en MP y el otro recibía `invalid_grant`; el CAS
 *   sobre `version` evitaba casi siempre la marca falsa, pero no en todas las intercalaciones (el `tp2o` concurrente era
 *   flaky con el rol owner, y el cron mandaba un «Reconectá tu Mercado Pago» falso). Ahora el camino lento toma
 *   `pg_advisory_xact_lock(hashtextextended('kinesoft:mpref:<tenant>:<cuenta>', 0))` en su propia tx de
 *   `prismaService`, RE-LEE la credencial y la cuenta después del lock (si otro ya refrescó, usa ese token: 0 llamadas
 *   a MP) y recién ahí canjea, con el HTTP (≤ 8 s) ADENTRO del lock. Advisory y no `FOR UPDATE` de la credencial: los
 *   escritores que no refrescan (re-sellado de claves, desconectar, la marca de los tests de carrera) no se bloquean
 *   8 s detrás del HTTP. Advisory de TX y no de sesión: el pooler de Supabase va en modo transacción.
 *   Orden de locks: `mpref` → `MpCredential` → `MpAccount` (el de la marca de REAUTH).
 * - `invalid_grant` adentro del lock = revocación real (nadie más pudo rotar el token) → REAUTH_REQUIRED con
 *   `markAccountReauthRequiredInTx` (CAS sobre la versión: un escritor FUERA del lock que haya rotado igual se respeta)
 *   → `{ error: "reauth", marked }` (el webhook responde 503 y MP reintenta; el turnero reserva sin cobro; el cron avisa
 *   «Reconectá» SOLO si `marked`, así el aviso sale una vez).
 * - Camino rápido SIN lock: un token vigente es 1 SELECT, como antes (lo que paga el turnero y el webhook cada vez).
 * - **Regla: nunca llamar a `withAccountToken` (ni a nada de este módulo que hable con MP) adentro de una tx
 *   interactiva.** El camino lento abre otra tx y espera hasta 10 s el lock + 8 s el HTTP: desde adentro de otra tx
 *   sería tener dos conexiones del pool por request y una tx abierta 18 s. Hoy nadie lo hace (`consume.ts` pide el
 *   pago antes de su tx; `payment-links-internal.ts` y `public-booking-charge-internal.ts` fuera de toda tx).
 * - Los tokens NUNCA salen de este módulo: ni en logs, ni en audit, ni en lo que devuelve. `mpFetch` ya redacta el
 *   path y nunca loguea cuerpos; acá solo se loguean ids y códigos.
 *
 * Canal service (`prismaService`) con `tenantId` A MANO en cada `where`: `MpCredential` no tiene policy (SERVICE_ONLY,
 * M18) y quien llama puede no tener Actor (webhook, turnero, cron).
 */

/** Lo mínimo de `MpAccount` que necesita el cliente (lo carga el caller con `tenantId` a mano). */
export type MpAccountRef = {
  id: string;
  tenantId: string;
  kind: MpAccountKind;
  status: MpAccountStatus;
  mpUserId: string;
  webhookRef: string;
};

export type AccountTokenError = {
  error: "reauth" | "no_credential" | "network";
  /** CF4: true = ESTA llamada marcó la cuenta REAUTH_REQUIRED (el cron avisa «Reconectá» una sola vez). */
  marked?: boolean;
};

export type MpRefreshSource = "cron" | "webhook" | "request";

export type MpPreferenceCreated = { ok: true; preferenceId: string; initPoint: string };
export type MpCallError = { ok: false; error: "reauth" | "no_credential" | "network" | "http" | "bad_response" };
export type MpPaymentFetched = { ok: true; payment: Record<string, unknown> };
export type MpPaymentError = { ok: false; error: "not_found" | "reauth" | "no_credential" | "network" | "bad_response" };

/** Margen del refresh en el camino caliente (C-TP3): un token que vence en menos de esto se refresca antes de usarlo. */
export const ACCESS_REFRESH_MARGIN_MS = 5 * 60_000;

type CredentialRow = {
  id: string;
  accessTokenBox: string;
  refreshTokenBox: string;
  accessExpiresAt: Date;
  version: number;
};

function loadCredential(account: Pick<MpAccountRef, "id" | "tenantId">): Promise<CredentialRow | null> {
  return prismaService.mpCredential.findFirst({
    where: { mpAccountId: account.id, tenantId: account.tenantId },
    select: { id: true, accessTokenBox: true, refreshTokenBox: true, accessExpiresAt: true, version: true },
  });
}

/** Abre un sobre; un sobre que no abre (clave rotada sin re-sellar, fila manipulada) es «sin credencial», nunca un 500. */
function openField(accountId: string, box: string, field: MpCredentialField): string | null {
  try {
    return openSecret(box, mpCredentialAad(accountId, field));
  } catch (err) {
    // Solo el código del secret-box: el mensaje no trae la clave (TP-P1), pero el sobre tampoco tiene por qué salir.
    logger.error("mp_connect.credential.open_failed", {
      accountId,
      field,
      code: err instanceof SecretBoxError ? err.code : "unknown",
    });
    return null;
  }
}

/**
 * Espera máxima del lock de refresh. CF4 ZF1 (ZA-3): era 10 s (> `MP_HTTP_TIMEOUT_MS`, 8 s, para que quien espera viera
 * terminar al que canjea), pero 10 + 8 + escrituras quedaba pegado al `timeout` de 20 s de la tx: un P2028 DESPUÉS del
 * canje pierde los tokens nuevos (MP ya rotó el refresh) y el próximo refresh da `invalid_grant` → «Reconectá» falso.
 * Con 5 s, lock + HTTP + escrituras ≤ ~14 s. El costo: quien espera más de 5 s cae al camino de contención (token viejo
 * si todavía vale, si no «network» → el webhook responde 503 y MP reintenta), que no rompe nada.
 */
export const MP_REFRESH_LOCK_TIMEOUT_MS = 5_000;
/** La tx del refresh: lock (≤ 5 s) + HTTP (≤ 8 s) + escrituras. Pasado esto Prisma aborta con P2028. */
const MP_REFRESH_TX_TIMEOUT_MS = 20_000;
const MP_REFRESH_TX_MAX_WAIT_MS = 5_000;

/** Clave del advisory lock de refresh de UNA cuenta (prefijo `kinesoft:` como el resto de los locks del repo). */
export const mpRefreshLockKey = (a: Pick<MpAccountRef, "tenantId" | "id">) => `kinesoft:mpref:${a.tenantId}:${a.id}`;

let lockTimeoutOverrideMs: number | null = null;
/**
 * SOLO tests ([CF4-MPR5]): baja el `lock_timeout` para probar «lock tomado por otro» sin esperar 10 s. Fuera de
 * vitest no hace nada: `VITEST` lo pone vitest en cada worker (NODE_ENV no sirve: la integración corre con el
 * `.env.local`, que no lo deja en «test»).
 */
export function setMpRefreshLockTimeoutForTests(ms: number | null): void {
  if (!process.env.VITEST) return;
  lockTimeoutOverrideMs = ms === null ? null : Math.max(1, Math.trunc(ms));
}

type RefreshOpts = { source?: MpRefreshSource; now?: Date };
type TokenResult = { accessToken: string; refreshed: boolean } | AccountTokenError;

/**
 * Contención del lock o de la tx: 55P03 (`lock_timeout`), 40P01 (deadlock, p. ej. contra desconectar, que bloquea
 * cuenta → credencial), P2028 (la tx pasó su `timeout`/`maxWait`) y P2034 (Prisma lo usa para conflicto/deadlock). El
 * SQLSTATE de un `$executeRaw` llega como P2010 con `meta.code` o en el mensaje según el engine: se miran las dos formas
 * (molde de `isRetryableTxConflict`, lib/plan-lock.ts).
 */
function isRefreshContention(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === "P2028" || e.code === "P2034") return true;
    const meta = e.meta as { code?: unknown } | undefined;
    if (meta?.code === "55P03" || meta?.code === "40P01") return true;
    return /55P03|40P01|lock timeout|deadlock detected/i.test(e.message);
  }
  if (e instanceof Prisma.PrismaClientUnknownRequestError) return /55P03|40P01|lock timeout|deadlock detected/i.test(e.message);
  return false;
}

/**
 * Asegura un access token vigente por al menos `minValidityMs` (default: el margen de 5 min del camino caliente; el
 * cron de TP-2h pasa 30 días para refrescar con tiempo). Devuelve el token en claro SOLO al caller de este módulo.
 */
async function ensureAccessToken(account: MpAccountRef, minValidityMs: number, opts: RefreshOpts = {}): Promise<TokenResult> {
  // ── Camino rápido, sin lock: 1 SELECT (lo que paga cada cobro y cada webhook). ──
  const cred = await loadCredential(account);
  if (!cred) return { error: "no_credential" };
  const access = openField(account.id, cred.accessTokenBox, "accessToken");
  if (access === null) return { error: "no_credential" };

  const nowMs = opts.now?.getTime() ?? Date.now();
  const expiresMs = cred.accessExpiresAt.getTime();
  if (expiresMs - nowMs > minValidityMs) return { accessToken: access, refreshed: false };

  // Una cuenta desconectada conserva la credencial 7 días SOLO para conciliar pagos tardíos y vencer preferencias:
  // no se refresca (sería mantener viva una autorización que el dueño cortó). REAUTH_REQUIRED ya sabe que el refresh
  // no anda: no se insiste contra MP en cada request.
  if (account.status !== "ACTIVE") return nonActive(account.status, access, expiresMs, nowMs);

  // ── Camino lento: serializado por cuenta. ──
  // CF4 ZF1 (ZA-3): `exchange` lo llena `refreshUnderLock` cuando MP ya devolvió tokens nuevos. Si la tx muere después
  // (P2028, deadlock, la lambda cortada antes del COMMIT), MP ya rotó el refresh y el guardado quedó inservible: no se
  // puede deshacer, pero se deja rastro (sin tokens) y el request en curso usa el access NUEVO, que vale igual.
  const exchange: RefreshExchange = { accessToken: null };
  try {
    return await prismaService.$transaction((tx) => refreshUnderLock(tx, account, minValidityMs, opts, exchange), {
      timeout: MP_REFRESH_TX_TIMEOUT_MS,
      maxWait: MP_REFRESH_TX_MAX_WAIT_MS,
    });
  } catch (err) {
    if (exchange.accessToken !== null) {
      logger.error("mp_connect.refresh.tx_aborted_after_exchange", { accountId: account.id, error: errName(err) });
      return { accessToken: exchange.accessToken, refreshed: false };
    }
    if (!isRefreshContention(err)) throw err;
    // Otro refresher tiene el lock hace más de 10 s (MP colgado) o hubo deadlock: no se espera más. Se re-lee AFUERA:
    // si el otro ya guardó, ese token; si el viejo todavía no venció, sirve unos minutos; si no, «network» (el webhook
    // responde 503 y MP reintenta; el turnero reserva sin cobro).
    logger.warn("mp_connect.refresh.contention", { accountId: account.id, error: errName(err) });
    const cur = await loadCredential(account);
    if (!cur) return { error: "no_credential" };
    const tok = openField(account.id, cur.accessTokenBox, "accessToken");
    if (tok === null) return { error: "no_credential" };
    if (cur.accessExpiresAt.getTime() > Date.now()) return { accessToken: tok, refreshed: false };
    return { error: "network" };
  }
}

function nonActive(status: MpAccountStatus, access: string, expiresMs: number, nowMs: number): TokenResult {
  if (expiresMs > nowMs) return { accessToken: access, refreshed: false };
  return status === "REAUTH_REQUIRED" ? { error: "reauth" } : { error: "no_credential" };
}

/** Solo el NOMBRE/código del error: el mensaje de Prisma puede traer datos de la query (HD-7). */
function errName(e: unknown): string {
  if (e instanceof Prisma.PrismaClientKnownRequestError) return `prisma:${e.code}`;
  return (e as Error)?.name ?? "unknown";
}

/** Lo que el canje dejó en memoria (solo el caller de `refreshUnderLock` lo lee, nunca sale del módulo). */
type RefreshExchange = { accessToken: string | null };

async function refreshUnderLock(
  tx: Prisma.TransactionClient,
  account: MpAccountRef,
  minValidityMs: number,
  opts: RefreshOpts,
  exchange: RefreshExchange
): Promise<TokenResult> {
  const lockMs = lockTimeoutOverrideMs ?? MP_REFRESH_LOCK_TIMEOUT_MS;
  // `set_config(…, true)` = SET LOCAL parametrizado: vale solo para esta tx.
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${lockMs}ms`}, true)`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${mpRefreshLockKey(account)}, 0))`;

  // Dos vueltas como máximo: la segunda solo si un escritor FUERA del lock rotó el token entre la re-lectura y el canje
  // (`superseded`) y su token tampoco alcanza. Nadie del repo refresca fuera del lock desde CF4; es el cinturón.
  for (let attempt = 0; attempt < 2; attempt++) {
    // Doble chequeo: con el lock, lo guardado es lo último que dejó el refresher anterior.
    const cred = await tx.mpCredential.findFirst({
      where: { mpAccountId: account.id, tenantId: account.tenantId },
      select: { id: true, accessTokenBox: true, refreshTokenBox: true, accessExpiresAt: true, version: true, mpAccount: { select: { status: true } } },
    });
    if (!cred) return { error: "no_credential" };
    const access = openField(account.id, cred.accessTokenBox, "accessToken");
    if (access === null) return { error: "no_credential" };
    const nowMs = opts.now?.getTime() ?? Date.now();
    const expiresMs = cred.accessExpiresAt.getTime();
    // Otro refrescó mientras esperábamos el lock: su token sirve, 0 llamadas a MP.
    if (expiresMs - nowMs > minValidityMs) return { accessToken: access, refreshed: false };
    // La cuenta pudo cambiar de estado mientras tanto (desconectada, o marcada REAUTH por el refresher anterior).
    if (cred.mpAccount.status !== "ACTIVE") return nonActive(cred.mpAccount.status, access, expiresMs, nowMs);

    const refresh = openField(account.id, cred.refreshTokenBox, "refreshToken");
    if (refresh === null) return { error: "no_credential" };

    // HTTP con el lock tomado (≤ MP_HTTP_TIMEOUT_MS). Solo bloquea a otros refreshers de ESTA cuenta.
    const r = await refreshTokens(refresh);
    if ("error" in r) {
      if (r.error === "invalid_grant") {
        const m = await markAccountReauthRequiredInTx(tx, {
          tenantId: account.tenantId,
          accountId: account.id,
          credentialVersion: cred.version,
          now: opts.now,
          source: opts.source ?? "request",
        });
        if (m.superseded) continue; // un escritor fuera del lock movió la credencial: se re-lee y se decide de nuevo
        return { error: "reauth", marked: m.marked };
      }
      // MP caído: si el token todavía no venció, sirve unos minutos más; el próximo request vuelve a intentar.
      await tx.mpCredential.updateMany({
        where: { id: cred.id, tenantId: account.tenantId, version: cred.version },
        data: { refreshFailures: { increment: 1 } },
      });
      logger.warn("mp_connect.refresh.failed", { accountId: account.id, error: r.error });
      if (expiresMs > nowMs) return { accessToken: access, refreshed: false };
      return { error: "network" };
    }

    // El refresh tiene que devolver la MISMA cuenta de MP: si no, algo está muy mal (credenciales cruzadas) y no se
    // guarda nada. Mejor pedir que reconecte que cobrar a una cuenta ajena.
    if (r.userId !== account.mpUserId) {
      logger.error("mp_connect.refresh.user_mismatch", { accountId: account.id });
      return { error: "reauth", marked: false };
    }
    // Desde acá MP ya rotó el refresh: si la tx se cae antes del COMMIT, el caller lo registra (ZA-3).
    exchange.accessToken = r.accessToken;

    const accessTokenBox = sealSecret(r.accessToken, mpCredentialAad(account.id, "accessToken"));
    const refreshTokenBox = sealSecret(r.refreshToken, mpCredentialAad(account.id, "refreshToken"));
    const keyId = sealedKid(accessTokenBox);
    if (!keyId) return { error: "no_credential" };
    const stamp = opts.now ?? new Date();
    const data = {
      accessTokenBox,
      refreshTokenBox,
      keyId,
      accessExpiresAt: new Date(stamp.getTime() + r.expiresIn * 1000),
      lastRefreshedAt: stamp,
      refreshFailures: 0,
    };

    // CAS por `version` (y sin purga pendiente). Dos intentos: el segundo solo si `version` cambió pero el refresh
    // guardado sigue siendo el que usamos (un escritor que sube `version` sin rotar el refresh; [TP-2k] «re-sellado»).
    // TP-ZF1 (B5): el re-sellado real (`resealMpCredentials`) no sube `version`; si entró antes, este UPDATE lo pisa con
    // cajas selladas con la clave VIGENTE (lo mismo que buscaba el re-sellado).
    let version = cred.version;
    for (let cas = 0; cas < 2; cas++) {
      const won = await tx.mpCredential.updateMany({
        where: { id: cred.id, tenantId: account.tenantId, version, purgeAfter: null },
        data: { ...data, version: version + 1 },
      });
      if (won.count === 1) {
        await restoreInSavepoint(tx, account, version + 1);
        return { accessToken: r.accessToken, refreshed: true };
      }
      const cur = await tx.mpCredential.findFirst({
        where: { id: cred.id, tenantId: account.tenantId },
        select: { version: true, refreshTokenBox: true, purgeAfter: true },
      });
      if (!cur || cur.purgeAfter) break;
      if (openField(account.id, cur.refreshTokenBox, "refreshToken") !== refresh) break;
      version = cur.version;
    }
    // Perder el CAS no es un error: el token que nos dio MP es válido igual (lo que se pierde es nuestro refresh token;
    // el guardado es el del otro escritor). No se cuenta como refresh hecho.
    logger.info("mp_connect.refresh.cas_lost", { accountId: account.id });
    return { accessToken: r.accessToken, refreshed: false };
  }
  // Dos `superseded` seguidos: alguien fuera del lock rota sin parar. Se pide de nuevo en el próximo uso.
  return { error: "network" };
}

/**
 * TP-ZF1 (B5): si alguien marcó REAUTH mientras este refresh canjeaba (un escritor fuera del lock), el CAS ganador deja
 * la cuenta sana, en la MISMA tx. HD-7: es best effort (los tokens nuevos ya están en el UPDATE de arriba y MP ya rotó
 * el refresh viejo: perderlos sería peor que dejar la cuenta en REAUTH), así que va en un SAVEPOINT: si falla, se
 * vuelve al savepoint, se loguea el NOMBRE del error y el commit de los tokens sigue.
 */
async function restoreInSavepoint(tx: Prisma.TransactionClient, account: MpAccountRef, credentialVersion: number): Promise<void> {
  await tx.$executeRaw`SAVEPOINT mpref_restore`;
  try {
    await restoreActiveAfterRefreshInTx(tx, { tenantId: account.tenantId, accountId: account.id, credentialVersion });
    await tx.$executeRaw`RELEASE SAVEPOINT mpref_restore`;
  } catch (e) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT mpref_restore`;
    logger.warn("mp_connect.refresh.restore_active_failed", { accountId: account.id, error: (e as Error)?.name });
  }
}

export async function withAccountToken<T>(
  account: MpAccountRef,
  fn: (accessToken: string) => Promise<T>
): Promise<T | AccountTokenError> {
  const t = await ensureAccessToken(account, ACCESS_REFRESH_MARGIN_MS);
  if ("error" in t) return t;
  return fn(t.accessToken);
}

/**
 * Para el cron (TP-2h, etapa `mp_connect`): refresca si el token vence dentro de `withinMs` (C-TP13: 30 días). No
 * devuelve el token. CF4: es el ÚNICO camino del cron (`refreshOne` delega acá), así cron y requests comparten el lock.
 * `opts.now` = el reloj lógico del cron (lo que queda en `lastRefreshedAt`, la base del vencimiento y `reauthRequiredAt`).
 */
export async function refreshAccountToken(
  account: MpAccountRef,
  withinMs: number,
  opts: { source?: MpRefreshSource; now?: Date } = {}
): Promise<{ ok: true; refreshed: boolean } | AccountTokenError> {
  const t = await ensureAccessToken(account, withinMs, opts);
  if ("error" in t) return t;
  return { ok: true, refreshed: t.refreshed };
}

function str(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** 401/403 con un token que acabamos de validar = la autorización se revocó del lado de MP. */
function httpError(status: number | undefined): "reauth" | "http" | "network" {
  if (status === 401 || status === 403) return "reauth";
  if (status === undefined || status >= 500 || status === 429) return "network";
  return "http";
}

/** POST /checkout/preferences con el token del vendedor (el body lo arma `buildChargePreference`). */
export async function mpCreatePreference(account: MpAccountRef, body: Record<string, unknown>): Promise<MpPreferenceCreated | MpCallError> {
  // `X-Idempotency-Key` atado al cobro (`oc:<id>`): un reintento del mismo cobro no crea dos preferencias en MP.
  const ext = typeof body.external_reference === "string" ? body.external_reference : null;
  const r = await withAccountToken(account, (token) =>
    mpFetch("/checkout/preferences", { token, method: "POST", body, idempotencyKey: ext ? `kinesoft-pref-${ext}` : undefined })
  );
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.ok) {
    if (r.kind !== "http") return { ok: false, error: "network" };
    return { ok: false, error: httpError(r.status) };
  }
  const j = (r.json ?? {}) as Record<string, unknown>;
  const preferenceId = str(j.id);
  // Sandbox: el checkout de prueba es `sandbox_init_point`; en live y en el fake, `init_point`.
  const initPoint = str(mpConnectMode() === "sandbox" ? (j.sandbox_init_point ?? j.init_point) : j.init_point);
  // Mismas cotas que el CHECK `OnlineCharge_preference_check`: lo que no entra ahí sería un 23514 al guardar.
  if (!preferenceId || preferenceId.length > 100 || !initPoint || !/^https?:\/\//.test(initPoint) || initPoint.length > 500) {
    return { ok: false, error: "bad_response" };
  }
  return { ok: true, preferenceId, initPoint };
}

/** GET /v1/payments/:id con el token del vendedor (404 si el pago no es suyo → `not_found`). */
export async function mpGetPayment(account: MpAccountRef, paymentId: string): Promise<MpPaymentFetched | MpPaymentError> {
  // El id viene del webhook (`data.id`, input externo): solo dígitos, como los ids de pago de MP. Nada de `../`.
  if (!/^[0-9]{1,20}$/.test(paymentId)) return { ok: false, error: "not_found" };
  const r = await withAccountToken(account, (token) => mpFetch(`/v1/payments/${paymentId}`, { token }));
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.ok) {
    if (r.kind !== "http") return { ok: false, error: "network" };
    if (r.status === 404) return { ok: false, error: "not_found" };
    const e = httpError(r.status);
    return { ok: false, error: e === "http" ? "bad_response" : e };
  }
  if (!r.json || typeof r.json !== "object" || Array.isArray(r.json)) return { ok: false, error: "bad_response" };
  return { ok: true, payment: r.json as Record<string, unknown> };
}

/** PUT /checkout/preferences/:id con `expires` en el pasado (evita un segundo pago de un cobro cerrado). */
export async function mpExpirePreference(account: MpAccountRef, preferenceId: string): Promise<{ ok: true } | MpCallError> {
  if (!preferenceId || preferenceId.length > 100 || /[/?#]/.test(preferenceId)) return { ok: false, error: "bad_response" };
  // Un minuto para atrás: el reloj de MP no tiene por qué coincidir con el nuestro al milisegundo.
  const body = { expires: true, expiration_date_to: new Date(Date.now() - 60_000).toISOString() };
  const r = await withAccountToken(account, (token) =>
    mpFetch(`/checkout/preferences/${encodeURIComponent(preferenceId)}`, { token, method: "PUT", body })
  );
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.ok) {
    if (r.kind !== "http") return { ok: false, error: "network" };
    return { ok: false, error: httpError(r.status) };
  }
  return { ok: true };
}

/**
 * Vence las preferencias de esos cobros, best effort y DESPUÉS del commit (anular un link, cobrar a mano, desconectar):
 * una falla de MP no deshace lo que ya se decidió en la base; el cobro ya no se acepta igual (guard + consumidor).
 * Nunca tira: es limpieza, y quien la llama ya respondió por lo importante.
 */
export async function expirePreferencesBestEffort(tenantId: string, chargeIds: string[]): Promise<{ expired: number; failed: number }> {
  const ids = [...new Set(chargeIds)].filter((id) => typeof id === "string" && id.length > 0);
  if (ids.length === 0) return { expired: 0, failed: 0 };
  let expired = 0;
  let failed = 0;
  try {
    const charges = await prismaService.onlineCharge.findMany({
      where: { tenantId, id: { in: ids }, preferenceId: { not: null } },
      select: {
        id: true,
        preferenceId: true,
        mpAccount: { select: { id: true, tenantId: true, kind: true, status: true, mpUserId: true, webhookRef: true } },
      },
    });
    // Sin preferencia (MP nunca la creó) no hay nada que vencer: no cuenta como falla.
    for (const c of charges) {
      try {
        const r = await mpExpirePreference(c.mpAccount, c.preferenceId as string);
        if (r.ok) expired++;
        else {
          failed++;
          logger.warn("mp_connect.preference.expire_failed", { tenantId, chargeId: c.id, error: r.error });
        }
      } catch (err) {
        failed++;
        logger.warn("mp_connect.preference.expire_failed", { tenantId, chargeId: c.id, error: (err as Error)?.name });
      }
    }
  } catch (err) {
    logger.warn("mp_connect.preference.expire_batch_failed", { tenantId, count: ids.length, error: (err as Error)?.name });
    failed = ids.length - expired;
  }
  return { expired, failed };
}

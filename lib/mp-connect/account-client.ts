import "server-only";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { mpConnectMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { mpFetch, type MpFetchResult } from "@/lib/mp-connect/http";
import { refreshTokens } from "@/lib/mp-connect/oauth-client";
import { markAccountReauthRequiredInTx, restoreActiveAfterRefreshInTx } from "@/lib/mp-connect/accounts-internal";
import { notifyMpReauth } from "@/lib/mp-connect/reauth-notify-internal";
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
 * CF5 MPX (cf5-design-mon §3.2, F5, D-CF5-12/15):
 * - `source` llega a todas las llamadas (`WithTokenOpts`): antes `withAccountToken` no lo recibía y la marca de REAUTH
 *   decía «request» aunque viniera del webhook (F5).
 * - Aviso «Reconectá»: si ESTA llamada marcó REAUTH (`marked`) y no es el cron, `ensureAccessToken` llama a
 *   `notifyMpReauth` (hoja `reauth-notify-internal.ts`) DESPUÉS del commit. Antes solo avisaba el cron, y una app
 *   revocada desde MP quedaba muda hasta su ventana de 30 días. El cron sigue avisando él (con `source: "cron"` acá no).
 * - 401 con el token vigente (D-CF5-15): `withAccountToken(…, { unauthorized })` hace UN refresh forzado bajo el mismo
 *   lock `mpref` y UN reintento. Si el refresh da `invalid_grant`, la app se revocó en MP → REAUTH + aviso. Antes un
 *   401/403 se devolvía como «reauth» sin marcar nada: el turnero seguía intentando cobrar con una cuenta muerta.
 * - Reintegro (`mpRefundPayment`, siempre con `X-Idempotency-Key`), búsqueda por `external_reference`
 *   (`mpSearchPaymentsByReference`, ≤ 30) y reapertura de la preferencia (`mpReopenPreference`): los usan el reintegro
 *   desde la app (MPW/ACT) y el reintento del paciente que primero busca un pago aprobado sin avisar (PUB).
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

/** CF5 MPX: quién pide el token. Va a la marca de REAUTH (audit) y decide si el cliente avisa (no con «cron»). */
export type WithTokenOpts = { source?: MpRefreshSource };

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

type RefreshOpts = {
  source?: MpRefreshSource;
  now?: Date;
  /**
   * CF5 MPX (D-CF5-15): refresh FORZADO porque MP respondió 401 a este access token aunque no venció. Bajo el lock: si
   * el guardado ya no es este (otro lo renovó mientras tanto), se usa el guardado sin ir a MP; si es este, se canjea
   * aunque le quede validez.
   */
  staleAccess?: string;
};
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
  const t = await ensureAccessTokenInner(account, minValidityMs, opts);
  // CF5 MPX (F5): ESTA llamada marcó REAUTH → aviso, ya commiteada la marca (la tx del refresh terminó). Una sola vez:
  // `marked` sale de UNA transición ACTIVE → REAUTH (los demás ven la cuenta en REAUTH bajo el lock y no marcan). El
  // cron avisa él mismo (y así lo cuenta en su resultado). `notifyMpReauth` nunca tira.
  if ("error" in t && t.error === "reauth" && t.marked && opts.source !== "cron") {
    await notifyMpReauth({ tenantId: account.tenantId, accountId: account.id });
  }
  return t;
}

async function ensureAccessTokenInner(account: MpAccountRef, minValidityMs: number, opts: RefreshOpts): Promise<TokenResult> {
  // ── Camino rápido, sin lock: 1 SELECT (lo que paga cada cobro y cada webhook). ──
  const cred = await loadCredential(account);
  if (!cred) return { error: "no_credential" };
  const access = openField(account.id, cred.accessTokenBox, "accessToken");
  if (access === null) return { error: "no_credential" };

  const nowMs = opts.now?.getTime() ?? Date.now();
  const expiresMs = cred.accessExpiresAt.getTime();
  const forced = opts.staleAccess !== undefined;
  if (forced) {
    // Otro ya lo renovó (el 401 fue con un token que ya no es el guardado): ese sirve, sin lock ni MP.
    if (access !== opts.staleAccess && expiresMs > nowMs) return { accessToken: access, refreshed: false };
  } else if (expiresMs - nowMs > minValidityMs) return { accessToken: access, refreshed: false };

  // Una cuenta desconectada conserva la credencial 7 días SOLO para conciliar pagos tardíos y vencer preferencias:
  // no se refresca (sería mantener viva una autorización que el dueño cortó). REAUTH_REQUIRED ya sabe que el refresh
  // no anda: no se insiste contra MP en cada request.
  if (account.status !== "ACTIVE") return forced ? nonActiveForced(account.status) : nonActive(account.status, access, expiresMs, nowMs);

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

/**
 * Refresh forzado (D-CF5-15) sobre una cuenta no ACTIVE: el token vigente ya dio 401, así que devolverlo de nuevo sería
 * reintentar con algo que MP rechazó. REAUTH → «reauth» (sin `marked`: la marcó otro, que ya avisó); desconectada →
 * no se refresca nunca (lo decidió una persona).
 */
function nonActiveForced(status: MpAccountStatus): TokenResult {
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
    // Otro refrescó mientras esperábamos el lock: su token sirve, 0 llamadas a MP. Forzado (401): solo si el guardado ya
    // NO es el que MP rechazó (si es el mismo, hay que canjear aunque le quede validez).
    if (opts.staleAccess !== undefined) {
      if (access !== opts.staleAccess && expiresMs > nowMs) return { accessToken: access, refreshed: false };
    } else if (expiresMs - nowMs > minValidityMs) return { accessToken: access, refreshed: false };
    // La cuenta pudo cambiar de estado mientras tanto (desconectada, o marcada REAUTH por el refresher anterior).
    if (cred.mpAccount.status !== "ACTIVE") {
      return opts.staleAccess !== undefined ? nonActiveForced(cred.mpAccount.status) : nonActive(cred.mpAccount.status, access, expiresMs, nowMs);
    }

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

/**
 * Corre `fn` con un access token vigente de la cuenta. `opts.source` va a la marca de REAUTH y al aviso.
 *
 * `opts.unauthorized` (D-CF5-15): si `fn` devolvió un 401 con el token que acabamos de validar, la autorización pudo
 * revocarse en MP (o MP invalidó el token antes de tiempo). UN refresh forzado bajo el lock `mpref` y UN reintento:
 * - el refresh da `invalid_grant` → REAUTH + aviso (`marked`) y se devuelve `{ error: "reauth" }`;
 * - el refresh sale bien → se reintenta con el token nuevo y se devuelve ESE resultado (si vuelve a ser 401, se
 *   devuelve tal cual: no se marca nada que no se pudo probar, y no hay un segundo refresh);
 * - otro ya lo había renovado → se reintenta con el guardado, sin ir a MP.
 * Sin el predicado, el comportamiento es el de CF4 (quien llama clasifica el 401).
 */
export async function withAccountToken<T>(
  account: MpAccountRef,
  fn: (accessToken: string) => Promise<T>,
  opts: WithTokenOpts & { unauthorized?: (r: T) => boolean } = {}
): Promise<T | AccountTokenError> {
  const source = opts.source ?? "request";
  const t = await ensureAccessToken(account, ACCESS_REFRESH_MARGIN_MS, { source });
  if ("error" in t) return t;
  const r = await fn(t.accessToken);
  if (!opts.unauthorized?.(r)) return r;
  logger.warn("mp_connect.token.unauthorized", { accountId: account.id, source });
  const f = await ensureAccessToken(account, ACCESS_REFRESH_MARGIN_MS, { source, staleAccess: t.accessToken });
  if ("error" in f) return f;
  // Contención del lock con el token viejo todavía «vigente»: es el mismo que MP rechazó; no se reintenta en vano.
  if (f.accessToken === t.accessToken) return r;
  return fn(f.accessToken);
}

/** El 401 de `mpFetch` (lo que dispara el refresh forzado de D-CF5-15). El 403 no: suele ser permiso/scope, no token. */
const isUnauthorized = (r: MpFetchResult): boolean => !r.ok && r.kind === "http" && r.status === 401;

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

/** Opciones comunes de las llamadas a MP con la cuenta (CF5 MPX): `source` default «request». */
export type MpCallOpts = { source?: MpRefreshSource };

/** POST /checkout/preferences con el token del vendedor (el body lo arma `buildChargePreference`). */
export async function mpCreatePreference(
  account: MpAccountRef,
  body: Record<string, unknown>,
  opts: MpCallOpts = {}
): Promise<MpPreferenceCreated | MpCallError> {
  // `X-Idempotency-Key` atado al cobro (`oc:<id>`): un reintento del mismo cobro no crea dos preferencias en MP.
  const ext = typeof body.external_reference === "string" ? body.external_reference : null;
  const r = await withAccountToken(
    account,
    (token) => mpFetch("/checkout/preferences", { token, method: "POST", body, idempotencyKey: ext ? `kinesoft-pref-${ext}` : undefined }),
    { source: opts.source, unauthorized: isUnauthorized }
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

/** Ids de pago de MP: solo dígitos (vienen del webhook o de la base; nada de `../` en el path). */
const PAYMENT_ID_RE = /^[0-9]{1,20}$/;

/** GET /v1/payments/:id con el token del vendedor (404 si el pago no es suyo → `not_found`). */
export async function mpGetPayment(account: MpAccountRef, paymentId: string, opts: MpCallOpts = {}): Promise<MpPaymentFetched | MpPaymentError> {
  // El id viene del webhook (`data.id`, input externo): solo dígitos, como los ids de pago de MP. Nada de `../`.
  if (!PAYMENT_ID_RE.test(paymentId)) return { ok: false, error: "not_found" };
  const r = await withAccountToken(account, (token) => mpFetch(`/v1/payments/${paymentId}`, { token }), {
    source: opts.source,
    unauthorized: isUnauthorized,
  });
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

/** Id de preferencia que entra en un path (mismas cotas que el CHECK de la columna). */
const prefIdOk = (id: string) => !!id && id.length <= 100 && !/[/?#]/.test(id);

/** PUT /checkout/preferences/:id con `expiration_date_to`. Lo comparten vencer y reabrir. */
async function putPreferenceExpiry(account: MpAccountRef, preferenceId: string, to: Date, opts: MpCallOpts): Promise<{ ok: true } | MpCallError> {
  const body = { expires: true, expiration_date_to: to.toISOString() };
  const r = await withAccountToken(
    account,
    (token) => mpFetch(`/checkout/preferences/${encodeURIComponent(preferenceId)}`, { token, method: "PUT", body }),
    { source: opts.source, unauthorized: isUnauthorized }
  );
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.ok) {
    if (r.kind !== "http") return { ok: false, error: "network" };
    return { ok: false, error: httpError(r.status) };
  }
  return { ok: true };
}

/** PUT /checkout/preferences/:id con `expires` en el pasado (evita un segundo pago de un cobro cerrado). */
export async function mpExpirePreference(account: MpAccountRef, preferenceId: string, opts: MpCallOpts = {}): Promise<{ ok: true } | MpCallError> {
  if (!prefIdOk(preferenceId)) return { ok: false, error: "bad_response" };
  // Un minuto para atrás: el reloj de MP no tiene por qué coincidir con el nuestro al milisegundo.
  return putPreferenceExpiry(account, preferenceId, new Date(Date.now() - 60_000), opts);
}

/**
 * CF5 MPX (D-CF5-12): REABRE una preferencia vencida hasta `expiresAt` (el reintento del paciente en `/pagar`, que la
 * venció antes de buscar el pago). Mismo PUT que vencer, con la fecha futura: MP vuelve a dejar pagarla (S15 lo
 * verifica en sandbox; el fake lo cumple). Una fecha que ya pasó no tiene sentido: no se llama a MP.
 * Quien llama SOLO reabre si la búsqueda (`mpSearchPaymentsByReference`) respondió y no encontró un pago vivo: si la
 * búsqueda falla, no se reabre (fail closed: mejor un «verificá en un rato» que un segundo cobro).
 */
export async function mpReopenPreference(
  account: MpAccountRef,
  preferenceId: string,
  expiresAt: Date,
  opts: MpCallOpts = {}
): Promise<{ ok: true } | MpCallError> {
  if (!prefIdOk(preferenceId)) return { ok: false, error: "bad_response" };
  if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    return { ok: false, error: "bad_response" };
  }
  return putPreferenceExpiry(account, preferenceId, expiresAt, opts);
}

// ── Reintegro (CF5 MPX, D-CF5-7/8) ───────────────────────────────────────────────────────────────────────────────

export type MpRefundOk = { ok: true; refundId: string; amountCents: number; status: string };
export type MpRefundError = {
  ok: false;
  error: "reauth" | "no_credential" | "network" | "not_found" | "already_refunded" | "insufficient_funds" | "rejected" | "bad_response";
};

/** Clave de idempotencia aceptable en un header: la arman `refundKey`/`duplicateRefundKey` (MPW); nada libre. */
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9:_-]{1,100}$/;

/** Texto de error de MP (message + error + descripciones de `cause`) en minúscula, para clasificar. Nunca se loguea. */
function mpErrorText(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const j = json as Record<string, unknown>;
  const parts = [j.message, j.error];
  if (Array.isArray(j.cause)) for (const c of j.cause) if (c && typeof c === "object") parts.push((c as Record<string, unknown>).description, (c as Record<string, unknown>).code);
  return parts.filter((p) => typeof p === "string" || typeof p === "number").join(" ").toLowerCase();
}

/**
 * Error de MP al reintegrar → código propio. El mapeo es LITERAL del contrato (cf5-design-mon §3.2):
 * - 401/403 → `reauth` (el 401 ya pasó por el refresh forzado de D-CF5-15; el 403 suele ser el token SIN scope `write`,
 *   S16: hay que reconectar con el scope nuevo);
 * - 404 → `not_found` (el pago no es de este vendedor: MP no confirma que exista);
 * - 429, 5xx, timeout, red → `network` (se reintenta después con la MISMA clave: MP no reintegra dos veces);
 * - otro 4xx: «ya reintegrado» → `already_refunded`; sin saldo del vendedor → `insufficient_funds`; el resto (monto
 *   mayor a lo disponible, pago fuera de plazo, estado que no admite reintegro) → `rejected`.
 * Los textos de MP no son contrato: S12/S13 del diagnóstico los miran en sandbox. Lo que no se reconoce cae en
 * `rejected`, cuyo copy lleva a «reintegralo desde Mercado Pago» (riesgo 4 del diseño).
 */
function refundErrorOf(r: Exclude<MpFetchResult, { ok: true }>): MpRefundError["error"] {
  if (r.kind !== "http") return "network";
  const st = r.status ?? 0;
  if (st === 401 || st === 403) return "reauth";
  if (st === 404) return "not_found";
  if (st === 429 || st >= 500 || st === 0) return "network";
  const text = mpErrorText(r.json);
  if (/already[ _-]?(been[ _-]?)?refunded|fully[ _-]?refunded|ya (fue )?reintegrad/.test(text)) return "already_refunded";
  if (/insufficient|not[ _-]enough[ _-](money|balance|funds)|saldo insuficiente/.test(text)) return "insufficient_funds";
  return "rejected";
}

/**
 * POST /v1/payments/:id/refunds con el token del vendedor. **`X-Idempotency-Key` SIEMPRE** (sin clave válida no se
 * llama a MP): la misma clave devuelve el mismo reintegro, así un reintento después de un timeout (la respuesta se
 * perdió pero MP lo hizo) no reintegra dos veces. Body `{}` = total; `{ amount }` = parcial (pesos con centavos, el
 * double exacto de `cents / 100`, como `unit_price`). La app solo pide totales (D-CF5-7); el parcial existe para el
 * diagnóstico (S13) y el fake.
 * `timeoutMs`: el reintegro automático de duplicados corre dentro del webhook (≤ 5 s, riesgo 5 del diseño).
 */
export async function mpRefundPayment(
  account: MpAccountRef,
  paymentId: string,
  o: { idempotencyKey: string; amountCents?: number; source?: MpRefreshSource; timeoutMs?: number }
): Promise<MpRefundOk | MpRefundError> {
  if (!PAYMENT_ID_RE.test(paymentId)) return { ok: false, error: "not_found" };
  if (typeof o.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_RE.test(o.idempotencyKey)) {
    logger.error("mp_connect.refund.bad_key", { accountId: account.id });
    return { ok: false, error: "bad_response" };
  }
  if (o.amountCents !== undefined && (!Number.isInteger(o.amountCents) || o.amountCents <= 0)) return { ok: false, error: "bad_response" };
  const body = o.amountCents === undefined ? {} : { amount: o.amountCents / 100 };
  const r = await withAccountToken(
    account,
    (token) =>
      mpFetch(`/v1/payments/${paymentId}/refunds`, { token, method: "POST", body, idempotencyKey: o.idempotencyKey, timeoutMs: o.timeoutMs }),
    { source: o.source, unauthorized: isUnauthorized }
  );
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.ok) {
    const error = refundErrorOf(r);
    logger.warn("mp_connect.refund.failed", { accountId: account.id, status: r.kind === "http" ? r.status : r.kind, error });
    return { ok: false, error };
  }
  const j = (r.json && typeof r.json === "object" && !Array.isArray(r.json) ? r.json : {}) as Record<string, unknown>;
  const refundId = str(j.id);
  const amount = typeof j.amount === "number" && Number.isFinite(j.amount) && j.amount > 0 ? Math.round(j.amount * 100) : null;
  if (!refundId || refundId.length > 40 || amount === null) return { ok: false, error: "bad_response" };
  return { ok: true, refundId, amountCents: amount, status: str(j.status) ?? "approved" };
}

// ── Búsqueda (CF5 MPX, D-CF5-12) ─────────────────────────────────────────────────────────────────────────────────

/** Tope de la búsqueda: un cobro tiene a lo sumo unos pocos pagos (rechazos + el aprobado); 30 sobra. */
export const MP_SEARCH_MAX = 30;
/** `external_reference` de un cobro (`oc:<id>`) u otra de la app: sin `&`, `=` ni espacios (va en la query). */
const EXTERNAL_REF_RE = /^[A-Za-z0-9:_-]{1,64}$/;

/**
 * GET /v1/payments/search por `external_reference`, más nuevos primero. Lo usa el reintento del paciente (PUB) ANTES de
 * reabrir la preferencia: un pago aprobado cuyo webhook no llegó se consume en vez de abrir un segundo checkout (F6).
 * MP filtra por el vendedor del token (S14); igual se descarta acá cualquier resultado de otra referencia o de otro
 * `collector_id` (si MP lo informa): un pago ajeno consumido como propio sería peor que no encontrarlo.
 * Errores: sin `not_found` (una búsqueda sin resultados es `payments: []`); 4xx que no sea de token → `bad_response`.
 */
export async function mpSearchPaymentsByReference(
  account: MpAccountRef,
  externalReference: string,
  o: { source?: MpRefreshSource; limit?: number } = {}
): Promise<{ ok: true; payments: Record<string, unknown>[] } | { ok: false; error: "reauth" | "no_credential" | "network" | "bad_response" }> {
  if (typeof externalReference !== "string" || !EXTERNAL_REF_RE.test(externalReference)) return { ok: false, error: "bad_response" };
  const limit = Math.min(MP_SEARCH_MAX, Math.max(1, Math.trunc(o.limit ?? MP_SEARCH_MAX)));
  const q = new URLSearchParams({ external_reference: externalReference, sort: "date_created", criteria: "desc", limit: String(limit) });
  const r = await withAccountToken(account, (token) => mpFetch(`/v1/payments/search?${q.toString()}`, { token }), {
    source: o.source,
    unauthorized: isUnauthorized,
  });
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.ok) {
    if (r.kind !== "http") return { ok: false, error: "network" };
    const e = httpError(r.status);
    return { ok: false, error: e === "http" ? "bad_response" : e };
  }
  const j = r.json as { results?: unknown } | null;
  if (!j || typeof j !== "object" || !Array.isArray(j.results)) return { ok: false, error: "bad_response" };
  const payments = j.results
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && !Array.isArray(p))
    .filter((p) => p.external_reference === externalReference)
    .filter((p) => p.collector_id === undefined || p.collector_id === null || String(p.collector_id) === account.mpUserId)
    .slice(0, limit);
  return { ok: true, payments };
}

/**
 * Vence las preferencias de esos cobros, best effort y DESPUÉS del commit (anular un link, cobrar a mano, desconectar):
 * una falla de MP no deshace lo que ya se decidió en la base; el cobro ya no se acepta igual (guard + consumidor).
 * Nunca tira: es limpieza, y quien la llama ya respondió por lo importante.
 */
export async function expirePreferencesBestEffort(
  tenantId: string,
  chargeIds: string[],
  opts: MpCallOpts = {}
): Promise<{ expired: number; failed: number }> {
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
        const r = await mpExpirePreference(c.mpAccount, c.preferenceId as string, opts);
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

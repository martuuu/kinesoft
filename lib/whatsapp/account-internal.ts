import "server-only";
import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";
import { cookies } from "next/headers";
import { revalidateTag, unstable_cache } from "next/cache";
import { prismaService } from "@/lib/db";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { tags, ttl } from "@/lib/cache-tags";
import { env, whatsappMode } from "@/lib/env";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
import { AR_OFFSET, toARDateKey } from "@/lib/datetime-ar";
import { SecretBoxError, openSecret, sealSecret, sealedKid, waCredentialAad } from "@/lib/secret-box";
import { getSessionUser } from "@/lib/session-user";
import { WA_SIGNUP_COOKIE, readSignupState, waSignupCookieOptions, type WaSignupTarget } from "@/lib/whatsapp/crypto";
import { bookablePractitionerWhere } from "@/lib/practitioner-scope";
import {
  GRAPH_TIMEOUT_MS,
  createTemplate,
  debugToken,
  documentHeaderSamplePdf,
  exchangeCode,
  getPhone,
  listPhoneNumbers,
  listTemplates,
  registerPhone,
  subscribeApp,
  templateCreateComponents,
  unsubscribeApp,
  uploadHeaderSample,
  type GraphErr,
  type GraphPhone,
} from "@/lib/whatsapp/graph";
import { TEMPLATE_SPECS } from "@/lib/whatsapp/templates";
import { validateAutoReply, type AutoReplyValidation } from "@/lib/whatsapp/auto-reply";
import { cancelQueuedInTx, sendTest } from "@/lib/whatsapp/outbox-internal";
import {
  WA_TEMPLATE_KEYS,
  type WaAccountMode,
  type WaAccountStatus,
  type WaAccountView,
  type WaErrorClass,
  type WaSetupStep,
  type WaTemplateStatus,
} from "@/lib/whatsapp/types";
import {
  WA_TEST_DAILY_LIMIT,
  type WaSettingsInput,
  type WaSetupOutcome,
  type WaSignupError,
} from "@/lib/whatsapp/account-types";

/**
 * WA-S1 (T6, C-WA6, brief §26.5) · La cuenta de WhatsApp del consultorio: alta (Embedded Signup v4), pasos retomables,
 * desconectar, switches, vista, problemas de la cuenta, cache de la cuenta viva y la credencial para la cola.
 *
 * Por qué el canal service (`prismaService`, `tenantId` A MANO en cada `where`): con M15 `WhatsAppAccount` y
 * `WhatsAppTemplate` son solo SELECT para `kinesoft_app` (TENANT_READONLY) y `WhatsAppCredential` no tiene policy
 * (SERVICE_ONLY). En prod la conexión tiene BYPASSRLS: el `tenantId` es la única barrera. Quien llama (las actions de
 * `lib/whatsapp-actions.ts`, la cola, el webhook, el cron) ya validó al actor o no tiene uno. Mismo molde que
 * `lib/mp-connect/accounts-internal.ts` (ADR-026, precedente ADR-024).
 *
 * Reglas de T6 que este módulo cumple:
 *   - Graph NUNCA dentro de una transacción: cada paso llama a Meta, y recién después abre una tx corta para dejar
 *     asentado lo que pasó. Un Meta lento no retiene un lock ni una conexión del pool.
 *   - El token y el PIN viven SOLO sellados (`waCredentialAad(accountId, "token"|"pin")`): ni en logs, ni en audit,
 *     ni en `WaAccountView`, ni en el resultado de una action. El único lugar donde se abren es `loadCredential`.
 *   - `phoneHash` fuera de la tx (hallazgo 3 de WA-P3): en Vercel sin service key tira, y un throw adentro dejaría la
 *     tx abortada.
 *   - Cache: todo escritor revalida `tags.whatsappAccount(tenantId)` DESPUÉS del commit (adentro, un rollback dejaría
 *     el cache invalidado contra datos viejos y otro request lo volvería a llenar con el estado previo).
 */

/*
 * GA WA2 (W1a, WA2-ACC; diseño `wip-20/ga-wa2-design.md` §B, ADR-062) · Desde M42c un consultorio tiene a lo sumo UNA
 * cuenta viva del consultorio (`practitionerId` NULL) y UNA por profesional (número propio). Todo lo que antes buscaba
 * «la cuenta viva del tenant» ahora lee/escribe por `accountId` (o por target: consultorio | profesional). Los
 * wrappers por `tenantId` que quedan (`getLiveAccountCached`, `markAccountProblem`, `disconnect({tenantId})`) apuntan
 * a la del CONSULTORIO y están deprecados hasta que W2 migre a sus llamadores (Z los borra).
 */

/**
 * Target de un alta o de una lectura por dueño de la cuenta (GA WA2). Mismo tipo que viaja en la cookie del alta. No
 * es `WaConnectTarget` de `account-types.ts` (el «kind» suelto, client-safe): este lleva el `practitionerId`.
 */
export type WaAccountTarget = WaSignupTarget;
const CLINIC: WaAccountTarget = { kind: "clinic" };
/** `practitionerId` del where para un target: NULL = la cuenta del consultorio. */
const ownerOf = (t: WaAccountTarget): string | null => (t.kind === "practitioner" ? t.practitionerId : null);
/** Where de UNA cuenta: por id si viene; si no, por target (default: la del consultorio). El `tenantId` va aparte. */
const accountWhere = (o: { accountId?: string; target?: WaAccountTarget }): Prisma.WhatsAppAccountWhereInput =>
  o.accountId ? { id: o.accountId } : { practitionerId: ownerOf(o.target ?? CLINIC) };

/** Presupuesto de los pasos retomables en un request (C-WA6): lo que falte lo sigue `resumeSetup`. */
export const WA_SETUP_BUDGET_MS = 20_000;
/** Los dos permisos que tiene que dar el Embedded Signup sobre el WABA elegido (C-WA6 paso 3). */
const SCOPE_MANAGEMENT = "whatsapp_business_management";
const SCOPE_MESSAGING = "whatsapp_business_messaging";
const DAY_MS = 86_400_000;

const ERROR_CODE_RE = /^[a-z_]{1,40}(:[0-9]{1,7})?$/;

export const WA_ACCOUNT_AUDIT = {
  connect: "whatsappAccount.connect",
  disconnect: "whatsappAccount.disconnect",
  reauthRequired: "whatsappAccount.reauth_required",
} as const;

type Db = Prisma.TransactionClient | typeof prismaService;

function okCode(code: string | null | undefined, fallback: string): string {
  return typeof code === "string" && ERROR_CODE_RE.test(code) ? code : fallback;
}

/** Invalida la cuenta cacheada. Nunca tira: un fallo del cache no deshace lo que ya se commiteó (TTL corto de red). */
function revalidateAccount(tenantId: string): void {
  try {
    revalidateTag(tags.whatsappAccount(tenantId));
  } catch (err) {
    logger.warn("whatsapp.account.revalidate_failed", { tenantId, error: (err as Error)?.name });
  }
}

// ── Credencial ─────────────────────────────────────────────────────────────────────────────────────────────────

export type WaCredential = { tenantId: string; accountId: string; token: string; pin: string; keyId: string; version: number };

/**
 * Abre la credencial de una cuenta (la cola, el webhook, los pasos del alta). `tenantId` opcional: la cola ya lo trae
 * de la fila del mensaje y lo pasa para que la lectura tenga la misma barrera que el resto. null = no hay credencial
 * (desconectada) o el sobre no abre (clave retirada antes de rotar): el caller lo trata como «no se puede mandar», y
 * en el log queda el código del secret-box, nunca el sobre.
 */
export async function loadCredential(accountId: string, tenantId?: string): Promise<WaCredential | null> {
  if (typeof accountId !== "string" || !accountId) return null;
  const c = await prismaService.whatsAppCredential.findFirst({
    where: { accountId, ...(tenantId ? { tenantId } : {}) },
    select: { tenantId: true, tokenBox: true, pinBox: true, keyId: true, version: true },
  });
  if (!c) return null;
  try {
    return {
      tenantId: c.tenantId,
      accountId,
      token: openSecret(c.tokenBox, waCredentialAad(accountId, "token")),
      pin: openSecret(c.pinBox, waCredentialAad(accountId, "pin")),
      keyId: c.keyId,
      version: c.version,
    };
  } catch (err) {
    logger.error("whatsapp.credential.open_failed", {
      tenantId: c.tenantId,
      accountId,
      code: err instanceof SecretBoxError ? err.code : "unexpected",
    });
    return null;
  }
}

function sealCredential(accountId: string, token: string, pin: string): { tokenBox: string; pinBox: string; keyId: string } {
  const tokenBox = sealSecret(token, waCredentialAad(accountId, "token"));
  const pinBox = sealSecret(pin, waCredentialAad(accountId, "pin"));
  const keyId = sealedKid(tokenBox);
  // El CHECK de M15 exige el mismo kid en los dos sobres y en `keyId`: sellados en el mismo request, con la misma
  // clave primaria. Si no coincide, algo cambió SECRET_BOX_KEYS entre las dos llamadas: mejor tirar que un 23514.
  if (!keyId || sealedKid(pinBox) !== keyId) throw new Error("[whatsapp] el sobre sellado no tiene kid");
  return { tokenBox, pinBox, keyId };
}

/** PIN de verificación en dos pasos del número (6 dígitos, `crypto.randomInt`): lo pide Meta para registrarlo. */
function newPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

// ── Alta ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type CompleteSignupInput = {
  actor: { userId: string; tenantId: string };
  code: string;
  wabaId: string;
  /**
   * GA WA2: opcional. El `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` de coexistencia solo trae `waba_id` (hallazgo 2):
   * sin número, el server toma el ÚNICO número del WABA (0 o más de uno → `phone_not_in_waba`).
   */
  phoneNumberId?: string | null;
  nonce: string;
  /** GA WA2: de quién es el número. Sin valor = el consultorio (compat hasta que W2 migre la action). */
  target?: WaAccountTarget;
  /** GA WA2 (D-WA2-6): alta de coexistencia (el número sigue en la app WhatsApp Business). Sin valor = false. */
  coexistence?: boolean;
};
export type CompleteSignupResult = { ok: true; accountId: string; outcome: WaSetupOutcome } | { ok: false; error: WaSignupError };

class InUse extends Error {}

/** Un error de Graph del alta → el motivo que ve el Titular. Lo retryable es `network`; lo demás, el motivo del paso. */
const graphSignupError = (r: GraphErr, otherwise: WaSignupError): WaSignupError => (r.retryable ? "network" : otherwise);

/**
 * C-WA6 `completeSignup`, en este orden (cada paso corta antes de escribir nada):
 *   1. La cookie `kine_wa_signup` es de este usuario, esta sesión, este consultorio, este intento (nonce) y, desde GA
 *      WA2, este target y esta modalidad (coexistencia o no). Se borra apenas se lee, pase lo que pase: el `code` de
 *      Meta también es de un solo uso.
 *   1b. GA WA2: un alta propia exige que el profesional sea de este consultorio, esté activo (membresía sin
 *      `disabledAt`) y sea el del usuario que conecta (D-WA2-4: el Titular ve y desconecta, no conecta por otro).
 *   2. Canjea el `code` (vive 30 s).
 *   3. `debug_token`: `app_id` = el nuestro, `is_valid`, y el WABA dentro de los `target_ids` de LOS DOS scopes. Sin
 *      esto, un consultorio podría pegar el WABA de otro negocio (el `wabaId` viene del cliente) y el token igual
 *      serviría si el system user tuviera acceso a los dos.
 *   4. El número está en ese WABA (el `phoneNumberId` también viene del cliente). Sin `phoneNumberId` (el FINISH de
 *      coexistencia solo trae `waba_id`), el WABA tiene que tener UN número: con 0 o con varios no adivinamos.
 *   5. Número o WABA vivo en OTRA cuenta → `in_use` (D-WA2-2: un número/WABA en una sola cuenta de toda la plataforma;
 *      un profesional no puede conectar el número del consultorio). Los índices parciales lo garantizan igual: el
 *      chequeo previo es para devolver el motivo en vez de un P2002. Si el MISMO target tenía otro número vivo, se
 *      desconecta primero (solo ese: la cuenta del consultorio no toca las de los profesionales ni al revés).
 *   6. Sella token + PIN aleatorio y deja la cuenta en SETUP/TOKEN, en una tx.
 *   7. Corre los pasos retomables con el presupuesto de 20 s.
 */
export async function completeSignup(i: CompleteSignupInput): Promise<CompleteSignupResult> {
  const { tenantId, userId } = i.actor;
  const target = i.target ?? CLINIC;
  const coexistence = i.coexistence === true;
  const mode = whatsappMode();
  if (mode === "off") return { ok: false, error: "expired" };

  // 1. Cookie del alta.
  const jar = cookies();
  const raw = jar.get(WA_SIGNUP_COOKIE)?.value ?? null;
  jar.set(WA_SIGNUP_COOKIE, "", { ...waSignupCookieOptions(), maxAge: 0 });
  const user = await getSessionUser();
  if (!user || user.id !== userId || !user.sessionId) return { ok: false, error: "expired" };
  const st = readSignupState(raw, { userId, sessionId: user.sessionId, tenantId, nonce: i.nonce, target, coexistence });
  if ("error" in st) {
    logger.info("whatsapp.signup.state_rejected", { tenantId, reason: st.error });
    return { ok: false, error: "expired" };
  }

  // 1b. El profesional del alta propia.
  if (target.kind === "practitioner") {
    const prac = await prismaService.practitioner.findFirst({
      where: { id: target.practitionerId, userId, ...bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }) },
      select: { id: true },
    });
    if (!prac) {
      logger.info("whatsapp.signup.practitioner_rejected", { tenantId });
      return { ok: false, error: "expired" };
    }
  }

  // 2. Canje del code.
  const ex = await exchangeCode(i.code);
  if (!ex.ok) {
    logger.warn("whatsapp.signup.exchange_failed", { tenantId, errorCode: ex.errorCode });
    return { ok: false, error: graphSignupError(ex, "expired") };
  }
  const token = ex.data.accessToken;

  // 3. De quién es el token y sobre qué WABA da permiso.
  const dbg = await debugToken(token);
  if (!dbg.ok) return { ok: false, error: graphSignupError(dbg, "expired") };
  const appId = process.env.WHATSAPP_APP_ID?.trim() || env.WHATSAPP_APP_ID;
  if (!appId || dbg.data.appId !== appId) {
    logger.warn("whatsapp.signup.app_mismatch", { tenantId });
    return { ok: false, error: "app_mismatch" };
  }
  if (!dbg.data.isValid) return { ok: false, error: "expired" };
  const granted = (scope: string) => dbg.data.granularScopes.some((g) => g.scope === scope && g.targetIds.includes(i.wabaId));
  if (!granted(SCOPE_MANAGEMENT) || !granted(SCOPE_MESSAGING)) {
    logger.info("whatsapp.signup.scopes", { tenantId, management: granted(SCOPE_MANAGEMENT), messaging: granted(SCOPE_MESSAGING) });
    return { ok: false, error: "scopes" };
  }

  // 4. El número es del WABA (o el único del WABA, si el FINISH no lo trajo).
  const phones = await listPhoneNumbers(token, i.wabaId);
  if (!phones.ok) return { ok: false, error: graphSignupError(phones, "scopes") };
  let phone: GraphPhone | undefined;
  if (i.phoneNumberId) phone = phones.data.find((p) => p.id === i.phoneNumberId);
  else if (phones.data.length === 1) phone = phones.data[0];
  else logger.info("whatsapp.signup.phone_ambiguous", { tenantId, count: phones.data.length });
  if (!phone) return { ok: false, error: "phone_not_in_waba" };
  const phoneNumberId = phone.id;

  // 5. Otra cuenta viva con ese número/WABA → in_use. El mismo target con OTRO número → se desconecta primero (con su
  //    unsubscribe, que necesita su token y va fuera de la tx). Reconectar el MISMO número reusa la fila (ver
  //    `persistConnection`).
  const current = await prismaService.whatsAppAccount.findFirst({
    where: { tenantId, practitionerId: ownerOf(target), status: { not: "DISCONNECTED" } },
    select: { id: true, wabaId: true, phoneNumberId: true },
  });
  const sameNumber = current !== null && current.wabaId === i.wabaId && current.phoneNumberId === phoneNumberId;
  if (await isTakenElsewhere(prismaService, i.wabaId, phoneNumberId, current?.id ?? null)) {
    return { ok: false, error: "in_use" };
  }
  let replacedAccountId: string | null = null;
  if (current && !sameNumber) {
    const d = await disconnect({ accountId: current.id, tenantId, byUserId: userId });
    if (d.ok) replacedAccountId = current.id;
  }

  // 6. Escribir.
  const expiresAt = dbg.data.expiresAt && dbg.data.expiresAt > 0 ? new Date(dbg.data.expiresAt * 1000) : null;
  let accountId: string;
  try {
    accountId = await persistConnection({
      tenantId,
      userId,
      mode,
      target,
      coexistence,
      wabaId: i.wabaId,
      phoneNumberId,
      token,
      tokenExpiresAt: expiresAt,
      phone: {
        displayPhone: phone.displayPhone?.slice(0, 32) ?? null,
        verifiedName: phone.verifiedName?.slice(0, 120) ?? null,
        nameStatus: phone.nameStatus?.slice(0, 40) ?? null,
        qualityRating: phone.qualityRating?.slice(0, 20) ?? null,
        messagingLimit: phone.messagingLimit?.slice(0, 40) ?? null,
      },
      replacedAccountId,
    });
  } catch (err) {
    if (err instanceof InUse) return { ok: false, error: "in_use" };
    // Dos altas a la vez con el mismo número/WABA (o el mismo target): los parciales de M15/M42c dejan pasar una.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      logger.warn("whatsapp.signup.race", { tenantId });
      return { ok: false, error: "in_use" };
    }
    logger.error("whatsapp.signup.persist_failed", { tenantId, error: (err as Error)?.name });
    return { ok: false, error: "network" };
  }
  revalidateAccount(tenantId);

  // 7. Pasos retomables.
  const outcome = await runSetupSteps(tenantId, accountId, Date.now() + WA_SETUP_BUDGET_MS);
  revalidateAccount(tenantId);
  logger.info("whatsapp.signup.connected", { tenantId, accountId, target: target.kind, coexistence, step: outcome.setupStep, done: outcome.done });
  return { ok: true, accountId, outcome };
}

/**
 * GA WA2 (D-WA2-2): ¿el número o el WABA están vivos en OTRA cuenta, de este consultorio o de cualquier otro? Antes
 * miraba solo otros consultorios (había una cuenta por tenant); ahora la cuenta del consultorio y las de sus
 * profesionales compiten por el mismo número. `exceptAccountId` = la cuenta del MISMO target que se reusa o se reemplaza.
 */
async function isTakenElsewhere(db: Db, wabaId: string, phoneNumberId: string, exceptAccountId: string | null): Promise<boolean> {
  const taken = await db.whatsAppAccount.findFirst({
    where: {
      ...(exceptAccountId ? { id: { not: exceptAccountId } } : {}),
      status: { not: "DISCONNECTED" },
      OR: [{ phoneNumberId }, { wabaId }],
    },
    select: { id: true },
  });
  return taken !== null;
}

type PersistInput = {
  tenantId: string;
  userId: string;
  mode: WaAccountMode;
  target: WaAccountTarget;
  coexistence: boolean;
  wabaId: string;
  phoneNumberId: string;
  token: string;
  tokenExpiresAt: Date | null;
  phone: { displayPhone: string | null; verifiedName: string | null; nameStatus: string | null; qualityRating: string | null; messagingLimit: string | null };
  replacedAccountId: string | null;
};

/**
 * La cuenta queda SETUP/TOKEN con la credencial sellada. Reconectar el MISMO número del MISMO target (cuenta en
 * REAUTH, o quien repite el alta) reusa la fila y CONSERVA el PIN: el número ya está registrado en Meta con ese PIN y
 * uno nuevo daría 133005 en el paso REGISTERED. Una cuenta nueva estrena PIN aleatorio. En coexistencia el PIN se
 * sella igual (`pinBox` NOT NULL) y no se usa: el número no pasa por `/register`.
 *
 * GA WA2: estampa `practitionerId` (target) y `coexistence`; con coexistencia `autoReplyText = false` (D-WA2-6: el
 * número sigue en la app y lo atiende una persona: una respuesta automática diciendo que nadie lee sería falsa).
 */
async function persistConnection(p: PersistInput): Promise<string> {
  const now = new Date();
  const practitionerId = ownerOf(p.target);
  return prismaService.$transaction(async (tx) => {
    const live = await tx.whatsAppAccount.findFirst({
      where: { tenantId: p.tenantId, practitionerId, status: { not: "DISCONNECTED" }, wabaId: p.wabaId, phoneNumberId: p.phoneNumberId },
      select: { id: true },
    });
    if (await isTakenElsewhere(tx, p.wabaId, p.phoneNumberId, live?.id ?? null)) throw new InUse();
    const accountData = {
      mode: p.mode,
      ...p.phone,
      coexistence: p.coexistence,
      ...(p.coexistence ? { autoReplyText: false } : {}),
      status: "SETUP" as const,
      setupStep: "TOKEN" as const,
      lastErrorCode: null,
      lastErrorAt: null,
      reauthRequiredAt: null,
      connectedByUserId: p.userId,
      connectedAt: now,
    };
    let accountId: string;
    let pin: string | null = null;
    if (live) {
      accountId = live.id;
      await tx.whatsAppAccount.updateMany({ where: { id: accountId, tenantId: p.tenantId }, data: accountData });
      const prev = await tx.whatsAppCredential.findFirst({
        where: { accountId, tenantId: p.tenantId },
        select: { pinBox: true },
      });
      if (prev) {
        try {
          pin = openSecret(prev.pinBox, waCredentialAad(accountId, "pin"));
        } catch {
          pin = null; // el sobre viejo no abre (clave retirada): PIN nuevo; el paso REGISTERED dirá si Meta lo acepta
        }
      }
    } else {
      const created = await tx.whatsAppAccount.create({
        data: { tenantId: p.tenantId, practitionerId, wabaId: p.wabaId, phoneNumberId: p.phoneNumberId, ...accountData },
        select: { id: true },
      });
      accountId = created.id;
    }
    // El AAD lleva el id de la cuenta: el sobre solo abre en ESTA fila y ESTE campo.
    const sealed = sealCredential(accountId, p.token, pin ?? newPin());
    const existing = await tx.whatsAppCredential.findFirst({ where: { accountId, tenantId: p.tenantId }, select: { id: true } });
    if (existing) {
      await tx.whatsAppCredential.updateMany({
        where: { id: existing.id, tenantId: p.tenantId },
        // `version + 1`: una rotación de SECRET_BOX_KEYS en vuelo pierde su CAS y no pisa el token nuevo.
        data: { ...sealed, tokenExpiresAt: p.tokenExpiresAt, version: { increment: 1 } },
      });
    } else {
      await tx.whatsAppCredential.create({
        data: { tenantId: p.tenantId, accountId, ...sealed, tokenExpiresAt: p.tokenExpiresAt },
      });
    }
    // Sin token, PIN ni teléfono: alcanza con qué cuenta quedó, de quién y si reemplazó a otra.
    await auditInTx(tx, {
      tenantId: p.tenantId,
      actorId: p.userId,
      action: WA_ACCOUNT_AUDIT.connect,
      entity: "WhatsAppAccount",
      entityId: accountId,
      payload: {
        mode: p.mode,
        reconnected: live !== null,
        replacedAccountId: p.replacedAccountId,
        target: p.target.kind,
        practitionerId,
        coexistence: p.coexistence,
      },
    });
    return accountId;
  });
}

// ── Pasos retomables ───────────────────────────────────────────────────────────────────────────────────────────

const NEXT_STEP: Record<Exclude<WaSetupStep, "DONE">, WaSetupStep> = {
  TOKEN: "SUBSCRIBED",
  SUBSCRIBED: "REGISTERED",
  REGISTERED: "TEMPLATES",
  TEMPLATES: "DONE",
};

const STEP_SELECT = { status: true, setupStep: true, wabaId: true, phoneNumberId: true, lastErrorCode: true, coexistence: true } as const;

/**
 * GA WA2 (coexistencia, S15): el número de la app WhatsApp Business ya queda en la Cloud API con el alta de
 * coexistencia; `/register` no corresponde (Meta lo rechaza y pedirle el PIN al dueño de la app sería otro problema).
 * El paso REGISTERED se asienta verificando con `GET /{phone}?fields=is_on_biz_app,platform_type`: sigue en la app Y
 * está en la Cloud API. Si no, el paso queda en SUBSCRIBED con `coexistence_unverified` y «Continuar» lo reintenta.
 */
async function verifyCoexistence(token: string, phoneNumberId: string, o: { timeoutMs: number }): Promise<{ ok: true } | GraphErr> {
  const r = await getPhone(token, phoneNumberId, o);
  if (!r.ok) return r;
  if (r.data.isOnBizApp === true && r.data.platformType === "CLOUD_API") return { ok: true };
  // Sin clase de cuenta («account» marcaría un problema y avisaría): es un paso del alta que se reintenta.
  return { ok: false, kind: "invalid", status: r.status, code: null, subcode: null, errorClass: "retry", errorCode: "coexistence_unverified", retryable: false };
}

/**
 * TOKEN → SUBSCRIBED (la app recibe los webhooks del WABA) → REGISTERED (el número entra a la Cloud API con el PIN;
 * en coexistencia, se verifica que ya esté: `verifyCoexistence`)
 * → TEMPLATES (las 5 de `TEMPLATE_SPECS` en revisión) → DONE + ACTIVE. Cada paso se asienta con un CAS sobre el paso
 * anterior (dos pestañas que retoman a la vez no saltean ni repiten), y un error deja la cuenta EN el paso que falló con
 * `lastErrorCode`: `resumeSetup` sigue desde ahí. Plantillas en revisión NO frenan el ACTIVE: cada envío exige su
 * plantilla APPROVED (C-WA7), así que un consultorio conectado sin plantillas aprobadas simplemente no manda todavía.
 */
async function runSetupSteps(tenantId: string, accountId: string, deadline: number): Promise<WaSetupOutcome> {
  let lastError: string | null = null;
  for (let guard = 0; guard < 6; guard++) {
    const acc = await prismaService.whatsAppAccount.findFirst({ where: { id: accountId, tenantId }, select: STEP_SELECT });
    if (!acc) return { status: "DISCONNECTED", setupStep: "TOKEN", done: false, errorCode: "not_found" };
    const outcome = (done: boolean): WaSetupOutcome => ({
      status: acc.status,
      setupStep: acc.setupStep,
      done,
      errorCode: lastError ?? acc.lastErrorCode,
    });
    if (acc.status === "DISCONNECTED") return outcome(false);
    if (acc.setupStep === "DONE") {
      if (acc.status !== "SETUP") return outcome(acc.status === "ACTIVE");
      await prismaService.whatsAppAccount.updateMany({ where: { id: accountId, tenantId, status: "SETUP" }, data: { status: "ACTIVE" } });
      continue;
    }
    const remaining = deadline - Date.now();
    // Menos de 1 s no alcanza ni para un round-trip: se corta acá y la UI ofrece «Continuar».
    if (remaining < 1_000) return outcome(false);

    const cred = await loadCredential(accountId, tenantId);
    if (!cred) {
      lastError = "no_credential";
      await recordStepError(tenantId, accountId, lastError);
      return outcome(false);
    }
    const o = { timeoutMs: Math.min(GRAPH_TIMEOUT_MS, remaining) };
    const step = acc.setupStep;
    let r: { ok: true } | GraphErr;
    if (step === "TOKEN") r = await subscribeApp(cred.token, acc.wabaId, o);
    else if (step === "SUBSCRIBED") {
      r = acc.coexistence
        ? await verifyCoexistence(cred.token, acc.phoneNumberId, o)
        : await registerPhone(cred.token, acc.phoneNumberId, cred.pin, o);
    }
    else if (step === "REGISTERED") r = await submitTemplates(tenantId, accountId, cred.token, acc.wabaId, o.timeoutMs);
    else r = { ok: true };

    if (!r.ok) {
      lastError = okCode(r.errorCode, "unknown");
      await recordStepError(tenantId, accountId, lastError);
      logger.warn("whatsapp.setup.step_failed", { tenantId, accountId, step, errorCode: lastError });
      return outcome(false);
    }
    const next = NEXT_STEP[step];
    lastError = null;
    await prismaService.whatsAppAccount.updateMany({
      where: { id: accountId, tenantId, setupStep: step, status: { not: "DISCONNECTED" } },
      data: {
        setupStep: next,
        lastErrorCode: null,
        lastErrorAt: null,
        // CHECK `WhatsAppAccount_status_check`: ACTIVE exige DONE, así que van juntos. Una cuenta que en el medio pasó a
        // REAUTH_REQUIRED (el webhook avisó que el token murió) no vuelve a ACTIVE por terminar el setup.
        ...(next === "DONE" && acc.status === "SETUP" ? { status: "ACTIVE" as const } : {}),
      },
    });
  }
  const acc = await prismaService.whatsAppAccount.findFirst({ where: { id: accountId, tenantId }, select: STEP_SELECT });
  return {
    status: acc?.status ?? "DISCONNECTED",
    setupStep: acc?.setupStep ?? "TOKEN",
    done: acc?.status === "ACTIVE",
    errorCode: acc?.lastErrorCode ?? null,
  };
}

async function recordStepError(tenantId: string, accountId: string, code: string): Promise<void> {
  await prismaService.whatsAppAccount.updateMany({
    where: { id: accountId, tenantId, status: { not: "DISCONNECTED" } },
    data: { lastErrorCode: code, lastErrorAt: new Date() },
  });
}

/**
 * Estado de Meta → el enum de M15. Lo desconocido (IN_APPEAL, PENDING_DELETION…) queda «en revisión». Exportada para
 * el sync del cron (`lib/whatsapp/reminders-internal.ts`): una sola tabla, así el alta y el sync no clasifican distinto.
 */
export function templateStatusOf(s: string | null | undefined): WaTemplateStatus {
  switch ((s ?? "").toUpperCase()) {
    case "APPROVED":
      return "APPROVED";
    case "REJECTED":
      return "REJECTED";
    case "PAUSED":
      return "PAUSED";
    case "DISABLED":
    case "DELETED":
    case "LIMIT_EXCEEDED":
      return "DISABLED";
    default:
      return "PENDING";
  }
}

/**
 * Paso REGISTERED → TEMPLATES: da de alta en Meta las 5 plantillas de `TEMPLATE_SPECS` y las asienta en
 * `WhatsAppTemplate`. Idempotente: primero lista las del WABA y solo crea las que faltan (un setup cortado a mitad de
 * las plantillas, o un reconectar, no las duplica: Meta respondería 2388024 «ya existe»).
 *   - Error retryable (red, 5xx, rate limit) → corta el paso (queda REGISTERED) y `resumeSetup` sigue.
 *   - Error definitivo de UNA plantilla → esa queda NOT_SUBMITTED y las otras siguen: un rechazo del alta de
 *     `cs_documento_v1` no puede dejar al consultorio sin avisos de turnos.
 *
 * HALLAZGO 1 de WA-P3 (resuelto en WA-S6): Meta exige `example.header_handle` (Resumable Upload API,
 * `POST /{app_id}/uploads` + `POST /upload:<id>` con los bytes y `file_offset: 0`) para el header DOCUMENT de
 * `cs_documento_v1`. Antes de crearla se sube `documentHeaderSamplePdf()` (un PDF de ejemplo sin datos de nadie: Meta lo
 * guarda y lo ve su equipo de revisión, nunca una ficha real) con `uploadHeaderSample` y el `h` va en el alta. El
 * simulador ahora lo exige igual que Meta. Si la subida falla en forma retryable se corta el paso (como cualquier
 * error retryable); si falla definitiva, se intenta el alta igual y Meta la rechaza → NOT_SUBMITTED solo esa plantilla.
 */
async function submitTemplates(
  tenantId: string,
  accountId: string,
  token: string,
  wabaId: string,
  timeoutMs: number
): Promise<{ ok: true } | GraphErr> {
  const listed = await listTemplates(token, wabaId, { timeoutMs });
  if (!listed.ok) return listed;
  const inMeta = new Map(listed.data.map((t) => [`${t.name}|${t.language}`, t]));
  for (const key of WA_TEMPLATE_KEYS) {
    const spec = TEMPLATE_SPECS[key];
    const found = inMeta.get(`${spec.name}|${spec.language}`);
    let metaTemplateId: string | null = null;
    let status: WaTemplateStatus;
    let rejectedReason: string | null = null;
    if (found) {
      metaTemplateId = found.id;
      status = templateStatusOf(found.status);
      rejectedReason = found.rejectedReason;
    } else {
      let headerHandle: string | undefined;
      if (spec.header === "DOCUMENT") {
        const appId = process.env.WHATSAPP_APP_ID?.trim() || env.WHATSAPP_APP_ID || "";
        const up = await uploadHeaderSample(token, appId, { bytes: documentHeaderSamplePdf(), mimeType: "application/pdf", filename: "documento-de-ejemplo.pdf" }, { timeoutMs });
        if (!up.ok && up.retryable) return up;
        if (up.ok) headerHandle = up.data.handle;
        else logger.warn("whatsapp.setup.header_sample_failed", { tenantId, accountId, template: spec.name, errorCode: up.errorCode });
      }
      const c = await createTemplate(
        token,
        wabaId,
        { name: spec.name, language: spec.language, category: spec.category, components: templateCreateComponents(spec, { headerHandle }) },
        { timeoutMs }
      );
      if (!c.ok) {
        if (c.retryable) return c;
        logger.warn("whatsapp.setup.template_not_submitted", {
          tenantId,
          accountId,
          template: spec.name,
          errorCode: c.errorCode,
          needsHeaderHandle: spec.header === "DOCUMENT" && !headerHandle,
        });
        status = "NOT_SUBMITTED";
      } else {
        metaTemplateId = c.data.id;
        status = templateStatusOf(c.data.status);
      }
    }
    const now = new Date();
    const data = {
      name: spec.name,
      language: spec.language,
      specVersion: spec.specVersion,
      metaTemplateId,
      status,
      rejectedReason: rejectedReason?.slice(0, 200) ?? null,
      submittedAt: status === "NOT_SUBMITTED" ? null : now,
      statusAt: now,
    };
    const row = await prismaService.whatsAppTemplate.findFirst({ where: { accountId, tenantId, key }, select: { id: true } });
    if (row) await prismaService.whatsAppTemplate.updateMany({ where: { id: row.id, tenantId }, data });
    else await prismaService.whatsAppTemplate.create({ data: { tenantId, accountId, key, ...data } });
  }
  return { ok: true };
}

/**
 * Retoma los pasos de una cuenta viva (botón «Continuar»). GA WA2: por `accountId`, o por target (sin ninguno de los
 * dos = la del consultorio, lo que llamaba la action antes de WA2).
 */
export async function resumeSetup(o: {
  tenantId: string;
  accountId?: string;
  target?: WaAccountTarget;
}): Promise<{ ok: true; outcome: WaSetupOutcome } | { ok: false; error: "not_found" }> {
  const acc = await prismaService.whatsAppAccount.findFirst({
    where: { tenantId: o.tenantId, status: { not: "DISCONNECTED" }, ...accountWhere(o) },
    select: { id: true },
  });
  if (!acc) return { ok: false, error: "not_found" };
  const outcome = await runSetupSteps(o.tenantId, acc.id, Date.now() + WA_SETUP_BUDGET_MS);
  revalidateAccount(o.tenantId);
  return { ok: true, outcome };
}

// ── Desconectar ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * C-WA6 `disconnect` (WA-D24):
 *   1. `unsubscribe` en Meta, best effort y FUERA de la tx (necesita el token): si Meta no responde, la desconexión
 *      sigue igual; sin credencial ni cuenta viva el webhook de ese WABA no rutea a nada.
 *   2. En una tx: CANCELA todo lo QUEUED de la cuenta (un aviso encolado con la cuenta conectada no sale después de
 *      desconectar), BORRA la credencial ya (no se guarda un token de una cuenta que el consultorio desconectó: a
 *      diferencia de MP, no hay pagos tardíos que conciliar) y deja la cuenta DISCONNECTED.
 *   3. NO desregistra el número: `deregister` lo saca de la Cloud API y volver a conectarlo exigiría registrar de
 *      nuevo (y el PIN). El consultorio puede reconectar el mismo número cuando quiera.
 * Lo SENDING (un envío en vuelo) no se toca: la cola re-chequea que la cuenta esté ACTIVE antes de mandar (C-WA7).
 * GA WA2: corta UNA cuenta (`accountId`): la del consultorio no arrastra las de los profesionales ni al revés. Con
 * coexistencia el número sigue en la app (la UI dice cómo cortarlo también ahí).
 */
export type DisconnectInput =
  /** GA WA2: UNA cuenta. `tenantId` opcional solo para Plataforma (sin actor de consultorio): si viene, es barrera. */
  | { accountId: string; tenantId?: string; byUserId: string; reason?: string }
  /** @deprecated GA WA2: la cuenta del CONSULTORIO del tenant (la action de antes de WA2). Z lo borra. */
  | { accountId?: undefined; tenantId: string; byUserId: string; reason?: string };

export async function disconnect(o: DisconnectInput): Promise<{ ok: true; accountId: string; cancelledMessages: number } | { ok: false; error: "not_found" }> {
  if (o.accountId !== undefined && (typeof o.accountId !== "string" || !o.accountId)) return { ok: false, error: "not_found" };
  const found = await prismaService.whatsAppAccount.findFirst({
    where: {
      status: { not: "DISCONNECTED" },
      ...(o.tenantId ? { tenantId: o.tenantId } : {}),
      ...(o.accountId ? { id: o.accountId } : { practitionerId: null }),
    },
    select: { id: true, tenantId: true, wabaId: true, mode: true, practitionerId: true },
  });
  if (!found) return { ok: false, error: "not_found" };
  const acc = found;
  const { tenantId } = found;

  // Con el modo cambiado (cuenta `fake` y env `live`, o al revés) el unsubscribe iría al Graph equivocado: se saltea.
  if (acc.mode === whatsappMode()) {
    const cred = await loadCredential(acc.id, tenantId);
    if (cred) {
      const u = await unsubscribeApp(cred.token, acc.wabaId);
      if (!u.ok) logger.warn("whatsapp.disconnect.unsubscribe_failed", { tenantId, accountId: acc.id, errorCode: u.errorCode });
    }
  }

  const now = new Date();
  const r = await prismaService.$transaction(async (tx) => {
    const n = await tx.whatsAppAccount.updateMany({
      where: { id: acc.id, tenantId, status: { not: "DISCONNECTED" } },
      data: { status: "DISCONNECTED", disconnectedAt: now, disconnectedByUserId: o.byUserId },
    });
    if (n.count === 0) return null; // otra pestaña ganó: nada que auditar
    // La cola es el escritor único de `WhatsAppMessage` (WA-D24): se cancela con su función, en ESTA tx.
    const cancelled = { count: await cancelQueuedInTx(tx, { tenantId, accountId: acc.id }, "disconnected") };
    await tx.whatsAppCredential.deleteMany({ where: { tenantId, accountId: acc.id } });
    await auditInTx(tx, {
      tenantId,
      actorId: o.byUserId,
      action: WA_ACCOUNT_AUDIT.disconnect,
      entity: "WhatsAppAccount",
      entityId: acc.id,
      payload: {
        mode: acc.mode,
        cancelledMessages: cancelled.count,
        practitionerId: acc.practitionerId,
        ...(o.reason ? { reason: o.reason.slice(0, 200) } : {}),
      },
    });
    return cancelled.count;
  });
  revalidateAccount(tenantId);
  if (r === null) return { ok: false, error: "not_found" };
  logger.info("whatsapp.disconnected", { tenantId, accountId: acc.id, cancelled: r });
  return { ok: true, accountId: acc.id, cancelledMessages: r };
}

// ── Ajustes ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Los 3 switches (WA-D25: `tenant.sensitive`, lo valida la action). Sin cuenta viva → `not_found`. Sin audit (PL-A). */
export async function updateSettings(o: {
  tenantId: string;
  /** GA WA2: la cuenta (o el target). Sin ninguno = la del consultorio: nunca todas las del tenant. */
  accountId?: string;
  target?: WaAccountTarget;
  patch: WaSettingsInput;
}): Promise<{ ok: true; changed: boolean } | { ok: false; error: "not_found" }> {
  const data: WaSettingsInput = {};
  for (const k of ["autoBookingNotice", "autoReminder", "autoReplyText"] as const) {
    if (typeof o.patch[k] === "boolean") data[k] = o.patch[k];
  }
  const n = await prismaService.whatsAppAccount.updateMany({
    where: { tenantId: o.tenantId, status: { not: "DISCONNECTED" }, ...accountWhere(o) },
    data,
  });
  if (n.count === 0) return { ok: false, error: "not_found" };
  revalidateAccount(o.tenantId);
  return { ok: true, changed: Object.keys(data).length > 0 };
}

/**
 * GA WA2 (D-WA2-13): el texto propio de la respuesta automática de UNA cuenta (`WaAutoReplyInput`). Se valida de nuevo
 * acá (`validateAutoReply`: ≤ 600, sin controles, variables conocidas); vacío o null = el texto de siempre. El permiso
 * (`tenant.sensitive` para la del consultorio, el dueño para la propia) lo valida la action.
 */
export async function updateAutoReplyMessage(o: {
  tenantId: string;
  accountId: string;
  autoReplyMessage: string | null;
}): Promise<{ ok: true; value: string | null } | { ok: false; error: "not_found" } | { ok: false; error: "invalid"; validation: Exclude<AutoReplyValidation, { ok: true }> }> {
  const v = validateAutoReply(o.autoReplyMessage);
  if (!v.ok) return { ok: false, error: "invalid", validation: v };
  if (typeof o.accountId !== "string" || !o.accountId) return { ok: false, error: "not_found" };
  const n = await prismaService.whatsAppAccount.updateMany({
    where: { id: o.accountId, tenantId: o.tenantId, status: { not: "DISCONNECTED" } },
    data: { autoReplyMessage: v.value },
  });
  if (n.count === 0) return { ok: false, error: "not_found" };
  revalidateAccount(o.tenantId);
  return { ok: true, value: v.value };
}

// ── Vista ──────────────────────────────────────────────────────────────────────────────────────────────────────

const VIEW_SELECT = {
  id: true,
  mode: true,
  status: true,
  setupStep: true,
  displayPhone: true,
  verifiedName: true,
  qualityRating: true,
  messagingLimit: true,
  autoBookingNotice: true,
  autoReminder: true,
  autoReplyText: true,
  paymentIssueAt: true,
  lastErrorCode: true,
  lastErrorAt: true,
  connectedAt: true,
  practitionerId: true,
  coexistence: true,
  autoReplyMessage: true,
  templates: { select: { key: true, name: true, status: true, rejectedReason: true } },
} as const;

/**
 * `WaAccountView` (Configuración → WhatsApp): la cuenta viva, o la última desconectada (para «Desconectado el …»), o
 * null (nunca se conectó). NUNCA el token, el PIN, ni ids de Meta que no hagan falta para la UI.
 */
export async function loadAccountView(tenantId: string, target: WaAccountTarget = CLINIC): Promise<WaAccountView | null> {
  const rows = await prismaService.whatsAppAccount.findMany({
    // GA WA2: la del target (default el consultorio): sin esto el panel del consultorio mostraría la de un profesional.
    where: { tenantId, practitionerId: ownerOf(target) },
    orderBy: [{ connectedAt: "desc" }],
    take: 3,
    select: VIEW_SELECT,
  });
  const row = rows.find((r) => r.status !== "DISCONNECTED") ?? rows[0];
  if (!row) return null;
  const order = new Map(WA_TEMPLATE_KEYS.map((k, i) => [k, i]));
  return {
    id: row.id,
    mode: row.mode as WaAccountMode,
    status: row.status,
    setupStep: row.setupStep,
    displayPhone: row.displayPhone,
    verifiedName: row.verifiedName,
    qualityRating: row.qualityRating,
    messagingLimit: row.messagingLimit,
    autoBookingNotice: row.autoBookingNotice,
    autoReminder: row.autoReminder,
    autoReplyText: row.autoReplyText,
    paymentIssueAt: row.paymentIssueAt?.toISOString() ?? null,
    lastErrorCode: row.lastErrorCode,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    connectedAt: row.connectedAt.toISOString(),
    practitionerId: row.practitionerId,
    coexistence: row.coexistence,
    autoReplyMessage: row.autoReplyMessage,
    templates: [...row.templates]
      .sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99))
      .map((t) => ({ key: t.key, name: t.name, status: t.status, rejectedReason: t.rejectedReason })),
  };
}

// ── Cuentas vivas cacheadas ────────────────────────────────────────────────────────────────────────────────────

/** Lo que necesitan en caliente el hook post-commit (C-WA8), la agenda (WA-S7) y la cola. JSON puro (va al cache). */
export type LiveWaAccount = {
  id: string;
  tenantId: string;
  /** GA WA2: NULL = la cuenta del consultorio; con valor = el número propio de ese profesional. */
  practitionerId: string | null;
  /** GA WA2 (D-WA2-6): el número sigue en la app WhatsApp Business. */
  coexistence: boolean;
  /**
   * GA WA2 (D-WA2-1, `resolveWaSender` falla cerrado sin esto): el profesional dueño de la cuenta sigue activo en el
   * consultorio. `readLiveAccounts` solo deja en `byPractitioner` las de profesionales activos, así que ahí siempre es
   * true; la del consultorio no tiene profesional y va con true (no aplica).
   */
  practitionerActive: boolean;
  mode: WaAccountMode;
  status: Exclude<WaAccountStatus, "DISCONNECTED">;
  setupStep: WaSetupStep;
  wabaId: string;
  phoneNumberId: string;
  autoBookingNotice: boolean;
  autoReminder: boolean;
  autoReplyText: boolean;
  paymentIssueAt: string | null;
  connectedAt: string;
};

/** C-WA2-1: la del consultorio y las de los profesionales (por `practitionerId`), del mismo consultorio. */
export type LiveWaAccounts = { clinic: LiveWaAccount | null; byPractitioner: Record<string, LiveWaAccount> };

const LIVE_SELECT = {
  id: true,
  tenantId: true,
  practitionerId: true,
  coexistence: true,
  mode: true,
  status: true,
  setupStep: true,
  wabaId: true,
  phoneNumberId: true,
  autoBookingNotice: true,
  autoReminder: true,
  autoReplyText: true,
  paymentIssueAt: true,
  connectedAt: true,
} as const;

/**
 * Una sola sentencia: las cuentas vivas del consultorio. Las de profesionales entran solo si el profesional sigue
 * activo en ESTE consultorio (`bookablePractitionerWhere` con `disabledAt`: membresía clínica aceptada y no
 * deshabilitada, usuario no deshabilitado). D-WA2-1: un profesional suspendido o quitado del equipo no es remitente.
 */
async function readLiveAccounts(tenantId: string): Promise<LiveWaAccounts> {
  const rows = await prismaService.whatsAppAccount.findMany({
    where: {
      tenantId,
      status: { not: "DISCONNECTED" },
      OR: [{ practitionerId: null }, { practitioner: { is: bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }) } }],
    },
    select: LIVE_SELECT,
  });
  const out: LiveWaAccounts = { clinic: null, byPractitioner: {} };
  for (const a of rows) {
    if (a.status === "DISCONNECTED") continue;
    const live: LiveWaAccount = {
      ...a,
      practitionerActive: true,
      mode: a.mode as WaAccountMode,
      status: a.status,
      paymentIssueAt: a.paymentIssueAt?.toISOString() ?? null,
      connectedAt: a.connectedAt.toISOString(),
    };
    if (a.practitionerId === null) out.clinic = live;
    else out.byPractitioner[a.practitionerId] = live;
  }
  return out;
}

/**
 * C-WA2-1 · Las cuentas vivas (no DISCONNECTED) del consultorio, cacheadas con el tag `whatsappAccount(tenantId)`: 0
 * sentencias en caliente para el hook de cada turno, la agenda y el turnero. NO mira el modo: el caller compara
 * `mode === whatsappMode()` (con `off` el hook ni siquiera llama acá: cero queries, C-WA8). TTL corto como red: todo
 * escritor de este módulo revalida el tag después del commit, y GA WA2 ZF1 (ZA-2) también los cambios de equipo que
 * cambian quién atiende (`revalidateTeam` de `lib/invitations.ts` y de `lib/platform-team.ts`: suspender, reactivar,
 * archivar, restaurar, cambio de rol o de «Atiendo pacientes»). Lo que no pasa por ahí (deshabilitar la cuenta de
 * usuario en Plataforma, restaurar desde Archivados) espera el TTL; para lo ya encolado o encolado en ese rato, la cola
 * re-chequea al despachar que el profesional dueño de la cuenta siga activo (`loadContext` de `outbox-internal.ts`).
 */
export async function getLiveAccountsCached(tenantId: string): Promise<LiveWaAccounts> {
  if (typeof tenantId !== "string" || !tenantId) return { clinic: null, byPractitioner: {} };
  // Clave nueva (v2): la forma cambió; un valor cacheado con la forma vieja no se lee como la nueva.
  return unstable_cache((tid: string) => readLiveAccounts(tid), ["whatsapp:live-accounts:v2"], {
    tags: [tags.whatsappAccount(tenantId)],
    revalidate: ttl.short,
  })(tenantId);
}

/**
 * @deprecated GA WA2: la cuenta viva del CONSULTORIO (`getLiveAccountsCached(tenantId).clinic`). Queda hasta que W2
 * migre a sus llamadores (`active-internal.ts`, `booking-hook-internal.ts`, `document-internal.ts`,
 * `whatsapp-booking-actions.ts`); Z lo borra.
 */
export async function getLiveAccountCached(tenantId: string): Promise<LiveWaAccount | null> {
  return (await getLiveAccountsCached(tenantId)).clinic;
}

// ── Problemas de la cuenta ─────────────────────────────────────────────────────────────────────────────────────

const CLINIC_LINK = "/configuracion?tab=whatsapp";
/** GA WA2 «Quién conecta»: la pestaña personal de la cuenta propia («Mi WhatsApp», WA2-U-MINE). */
const OWN_LINK = PATH_HINTS["mi-whatsapp"].href as string;
const OWN_HINT = pathHintText(PATH_HINTS["mi-whatsapp"]);

type ProblemClass = "auth" | "payment" | "account";

const PROBLEM_COPY: Record<ProblemClass, { title: string; body: string }> = {
  auth: {
    title: "Hay que volver a conectar WhatsApp",
    body: `Meta dejó de aceptar la conexión del número del consultorio. Los avisos por WhatsApp quedan en pausa hasta que el titular lo vuelva a conectar desde ${pathHintText(PATH_HINTS.whatsapp)}.`,
  },
  payment: {
    title: "WhatsApp no puede mandar mensajes",
    body: "Meta avisa un problema con el medio de pago de la cuenta de WhatsApp Business. Revisalo en el administrador de Meta: mientras tanto, los avisos pueden no salir.",
  },
  account: {
    title: "Revisá la cuenta de WhatsApp",
    body: `Meta informó un problema con el número del consultorio. Mirá el estado en ${pathHintText(PATH_HINTS.whatsapp)}.`,
  },
};

/** D-WA2-14: el aviso de la cuenta propia va al profesional, con su copy (D-WA2-3: quien conecta, paga en Meta). */
const OWN_PROBLEM_COPY: Record<ProblemClass, { title: string; body: string }> = {
  auth: {
    title: "Hay que volver a conectar tu WhatsApp",
    body: `Meta dejó de aceptar la conexión de tu número. Los avisos que salen por tu número quedan en pausa hasta que lo vuelvas a conectar desde ${OWN_HINT}.`,
  },
  payment: {
    title: "Tu WhatsApp no puede mandar mensajes",
    body: "Meta avisa un problema con el medio de pago de tu cuenta de WhatsApp Business. Revisalo en el administrador de Meta: mientras tanto, los avisos por tu número pueden no salir.",
  },
  account: {
    title: "Revisá tu cuenta de WhatsApp",
    body: `Meta informó un problema con tu número. Mirá el estado en ${OWN_HINT}.`,
  },
};

/**
 * C-WA6 `markAccountProblem`, por cuenta (GA WA2): lo llaman la cola (error síncrono de Graph), el webhook (status
 * `failed`, eventos de cuenta) y el cron. `auth` → REAUTH_REQUIRED (el token murió: la cola deja de mandar por ESA
 * cuenta); `payment` → `paymentIssueAt` (Meta no cobra: la cuenta sigue ACTIVE porque se arregla del lado de Meta sin
 * reconectar); `account` → solo el rastro y el aviso. Las otras clases (`retry`, `recipient`, `template`) no son
 * problemas de la cuenta: no hace nada.
 *
 * Aviso `WHATSAPP_ACCOUNT` (D-WA2-14) al DUEÑO de la cuenta, como máximo UNO por día por cuenta:
 *   - la del consultorio → a los TITULARES (no a la administración ni a los co-titulares: reconectar es `account.owner`
 *     y el medio de pago de Meta es del titular), con link a Configuración › WhatsApp;
 *   - la de un profesional → a ese profesional (si sigue activo en el consultorio), con link a Mi WhatsApp.
 * `Notification` no tiene referencia a la cuenta: el tope se cuenta por (link, destinatario), que es uno a uno con la
 * cuenta (una viva por consultorio y una por profesional, parciales de M42c). La fila de la cuenta se toma
 * `FOR UPDATE` y el aviso se inserta en la MISMA tx: dos fallas a la vez (el hook inline y el webhook) se serializan
 * y la segunda ve el aviso de la primera.
 */
export async function markAccountProblemFor(
  ref: { accountId: string; tenantId: string },
  cls: WaErrorClass,
  code: string
): Promise<{ marked: boolean; notified: boolean }> {
  if (cls !== "auth" && cls !== "payment" && cls !== "account") return { marked: false, notified: false };
  const { accountId, tenantId } = ref;
  if (typeof accountId !== "string" || !accountId || typeof tenantId !== "string" || !tenantId) return { marked: false, notified: false };
  const errorCode = okCode(code, cls);
  const now = new Date();
  const r = await prismaService.$transaction(async (tx) => {
    const [acc] = await tx.$queryRaw<{ id: string; status: WaAccountStatus; paymentIssueAt: Date | null; practitionerId: string | null }[]>`
      SELECT "id", "status", "paymentIssueAt", "practitionerId" FROM "WhatsAppAccount"
       WHERE "id" = ${accountId} AND "tenantId" = ${tenantId} AND "status" <> 'DISCONNECTED'
       FOR UPDATE`;
    if (!acc) return null;
    const toReauth = cls === "auth" && acc.status !== "REAUTH_REQUIRED";
    await tx.whatsAppAccount.updateMany({
      where: { id: acc.id, tenantId },
      data: {
        lastErrorCode: errorCode,
        lastErrorAt: now,
        ...(toReauth ? { status: "REAUTH_REQUIRED" as const, reauthRequiredAt: now } : {}),
        ...(cls === "payment" && !acc.paymentIssueAt ? { paymentIssueAt: now } : {}),
      },
    });
    if (toReauth) {
      await auditInTx(tx, {
        tenantId,
        action: WA_ACCOUNT_AUDIT.reauthRequired,
        entity: "WhatsAppAccount",
        entityId: acc.id,
        payload: { errorCode, practitionerId: acc.practitionerId },
      });
    }

    let recipients: string[];
    let link: string;
    let copy: { title: string; body: string };
    if (acc.practitionerId === null) {
      link = CLINIC_LINK;
      copy = PROBLEM_COPY[cls];
      const owners = await tx.membership.findMany({ where: { tenantId, role: "OWNER", disabledAt: null }, select: { userId: true } });
      recipients = owners.map((m) => m.userId);
    } else {
      link = OWN_LINK;
      copy = OWN_PROBLEM_COPY[cls];
      const prac = await tx.practitioner.findFirst({
        where: { id: acc.practitionerId, ...bookablePractitionerWhere(tenantId, { includeDisabledFilter: true }) },
        select: { userId: true },
      });
      recipients = prac ? [prac.userId] : [];
    }
    let notified = false;
    if (recipients.length > 0) {
      const recent = await tx.notification.findFirst({
        where: {
          tenantId,
          kind: "WHATSAPP_ACCOUNT",
          link,
          ...(acc.practitionerId === null ? {} : { userId: { in: recipients } }),
          createdAt: { gte: new Date(now.getTime() - DAY_MS) },
        },
        select: { id: true },
      });
      if (!recent) {
        await tx.notification.createMany({
          data: recipients.map((userId) => ({ tenantId, userId, kind: "WHATSAPP_ACCOUNT" as const, title: copy.title, body: copy.body, link })),
        });
        notified = true;
      }
    }
    return { accountId: acc.id, notified };
  });
  if (!r) return { marked: false, notified: false };
  revalidateAccount(tenantId);
  logger.warn("whatsapp.account.problem", { tenantId, accountId: r.accountId, cls, errorCode, notified: r.notified });
  return { marked: true, notified: r.notified };
}

/**
 * @deprecated GA WA2: marca la cuenta viva del CONSULTORIO. Queda hasta que W2 migre a sus llamadores (la cola, el
 * webhook y el cron ya tienen el `accountId` de la fila: `markAccountProblemFor`); Z lo borra.
 */
export async function markAccountProblem(tenantId: string, cls: WaErrorClass, code: string): Promise<{ marked: boolean; notified: boolean }> {
  if (cls !== "auth" && cls !== "payment" && cls !== "account") return { marked: false, notified: false };
  if (typeof tenantId !== "string" || !tenantId) return { marked: false, notified: false };
  const acc = await prismaService.whatsAppAccount.findFirst({
    where: { tenantId, practitionerId: null, status: { not: "DISCONNECTED" } },
    select: { id: true },
  });
  if (!acc) return { marked: false, notified: false };
  return markAccountProblemFor({ accountId: acc.id, tenantId }, cls, code);
}

// ── Plantillas nuevas (GA WA2) ─────────────────────────────────────────────────────────────────────────────────

export type EnsureTemplatesResult =
  | { ok: true; templates: number }
  | { ok: false; error: "not_found" | "mode" | "no_credential" }
  | { ok: false; error: "graph"; errorClass: WaErrorClass; errorCode: string };

/**
 * GA WA2 (D-WA2-7): da de alta en Meta las plantillas de `WA_TEMPLATE_KEYS` que una cuenta ya conectada no tiene (las
 * de cancelación llegaron después del alta de las cuentas existentes). Reusa `submitTemplates` (idempotente: lista
 * las del WABA y crea solo las que faltan; las que ya están se asientan con su estado). Lo llaman el sync del cron
 * (cuentas ACTIVE con menos filas que `WA_TEMPLATE_KEYS.length`) y Plataforma «Resincronizar plantillas» (D-WA2-15).
 * Solo cuentas con el setup terminado (DONE) en el modo vigente: una a mitad del alta las carga en su paso TEMPLATES.
 * Un error de Graph vuelve con su clase: quien llama decide si marca el problema de la cuenta.
 */
export async function ensureTemplates(
  accountId: string,
  o: { tenantId?: string; timeoutMs?: number } = {}
): Promise<EnsureTemplatesResult> {
  if (typeof accountId !== "string" || !accountId) return { ok: false, error: "not_found" };
  const acc = await prismaService.whatsAppAccount.findFirst({
    where: { id: accountId, ...(o.tenantId ? { tenantId: o.tenantId } : {}), status: { not: "DISCONNECTED" }, setupStep: "DONE" },
    select: { id: true, tenantId: true, wabaId: true, mode: true },
  });
  if (!acc) return { ok: false, error: "not_found" };
  if (acc.mode !== whatsappMode()) return { ok: false, error: "mode" };
  const cred = await loadCredential(acc.id, acc.tenantId);
  if (!cred) return { ok: false, error: "no_credential" };
  const r = await submitTemplates(acc.tenantId, acc.id, cred.token, acc.wabaId, o.timeoutMs ?? GRAPH_TIMEOUT_MS);
  if (!r.ok) {
    logger.warn("whatsapp.templates.ensure_failed", { tenantId: acc.tenantId, accountId: acc.id, errorCode: r.errorCode });
    return { ok: false, error: "graph", errorClass: r.errorClass, errorCode: okCode(r.errorCode, "unknown") };
  }
  const templates = await prismaService.whatsAppTemplate.count({ where: { accountId: acc.id, tenantId: acc.tenantId } });
  revalidateAccount(acc.tenantId);
  return { ok: true, templates };
}

// ── Prueba de envío (WA-D28) ───────────────────────────────────────────────────────────────────────────────────

function arDayStart(now: Date): Date {
  return new Date(`${toARDateKey(now)}T00:00:00.000${AR_OFFSET}`);
}

/** GA WA2 (handoff de WA2-OUT): el tope de pruebas es POR CUENTA (cada número propio tiene sus 5 por día AR). */
async function countTestsToday(db: Db, tenantId: string, accountId: string | null, now: Date): Promise<number> {
  return db.whatsAppMessage.count({
    where: { tenantId, ...(accountId ? { accountId } : {}), kind: "TEST", createdAt: { gte: arDayStart(now) } },
  });
}

/**
 * Pruebas que le quedan hoy a una cuenta. La forma con `string` (solo el `tenantId`) está deprecada (la usa
 * `getWhatsAppPanel` hasta que W2 la migre): cuenta las de la cuenta viva del CONSULTORIO; sin cuenta viva, las del
 * consultorio entero (no hay a qué atarlas y el panel no ofrece la prueba).
 */
export async function testsLeftToday(o: { tenantId: string; accountId: string | null } | string, now = new Date()): Promise<number> {
  let tenantId: string;
  let accountId: string | null;
  if (typeof o === "string") {
    tenantId = o;
    const clinic = await prismaService.whatsAppAccount.findFirst({
      where: { tenantId, practitionerId: null, status: { not: "DISCONNECTED" } },
      select: { id: true },
    });
    accountId = clinic?.id ?? null;
  } else {
    ({ tenantId, accountId } = o);
  }
  return Math.max(0, WA_TEST_DAILY_LIMIT - (await countTestsToday(prismaService, tenantId, accountId, now)));
}

export type SendTestResult =
  | { ok: true; status: "SENT" | "FAILED"; errorCode: string | null; testsLeftToday: number }
  | { ok: false; error: "no_account" | "limit" | "unavailable" };

/**
 * Prueba con `hello_world` (WA-D28: viene aprobada en toda WABA, no espera la revisión de las nuestras). Queda como
 * `WhatsAppMessage` TEST/MANUAL (hash + máscara, sin el número en claro) y cuenta para el tope de 5 por día AR, que
 * se decide con la fila de la cuenta `FOR UPDATE` (dos clics a la vez no hacen 6). Se manda inline, FUERA de la tx;
 * `biz_opaque_callback_data` = el id de la fila. Un error de cuenta/pago/token marca el problema de la cuenta.
 * Desde WA-S2 todo eso lo hace la cola (`sendTest` = `enqueueTest` + `dispatch`): este módulo ya no escribe
 * `WhatsAppMessage` (ni acá ni en `disconnect`, que cancela con `cancelQueuedInTx`).
 */
export async function sendTestMessage(o: {
  tenantId: string;
  userId: string;
  phoneE164: string;
  now?: Date;
  /** GA WA2: la cuenta (o el target) por la que sale la prueba. Sin ninguno = la del consultorio. */
  accountId?: string;
  target?: WaAccountTarget;
}): Promise<SendTestResult> {
  const acc = await prismaService.whatsAppAccount.findFirst({
    where: { tenantId: o.tenantId, status: "ACTIVE", ...accountWhere(o) },
    select: { id: true, mode: true },
  });
  if (!acc || acc.mode !== whatsappMode()) return { ok: false, error: "no_account" };
  // WA-S2: por la cola (escritor único): encola TEST/MANUAL con el tope del día y la despacha inline con el número en
  // memoria. La cola marca el problema de la cuenta si Meta devuelve un error de token/pago/cuenta.
  const r = await sendTest({ tenantId: o.tenantId, accountId: acc.id, userId: o.userId, phoneE164: o.phoneE164, now: o.now });
  if (!r.ok) return { ok: false, error: r.error };
  const left = Math.max(0, WA_TEST_DAILY_LIMIT - r.used);
  const res = r.result;
  if (res.outcome === "sent") return { ok: true, status: "SENT", errorCode: null, testsLeftToday: left };
  const errorCode =
    res.outcome === "failed" ? res.errorCode : res.outcome === "skipped" ? (res.reason === "no_account" ? "no_credential" : res.reason) : res.outcome;
  return { ok: true, status: "FAILED", errorCode: okCode(errorCode, "unknown"), testsLeftToday: left };
}

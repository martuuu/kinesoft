import "server-only";
/**
 * CF6c · SUP-ERASE (W2a) · EJECUCIÓN de la supresión a pedido del titular (ADR-054, Ley 25.326 art. 16; M39
 * `cf6_supresion`). Es el ÚNICO módulo de la app que borra en duro (C-SUP9 / C-ARC6): `tests/unit/arc-no-hard-delete.test.ts`
 * fija, en el bloque ERASURE, la cantidad EXACTA de sitios de borrado por modelo de este archivo (userProfile 1, patient 1,
 * booking 1, payment 1, whatsAppInbound 1, whatsAppMessage 1, notification 2, emailLog 3, userPreferences 1, favorite 1,
 * dismissedReminder 1), que es también el único que reescribe `AuditEvent` (`[ARC-G9]`) y que lo importa SOLO
 * `lib/platform-privacy.ts` (`[ARC-G8]`, SUP-PLAT). Partir una llamada en dos, o sumar un modelo, rompe `[ARC-G7]`: es a
 * propósito (SUP-G-H4/H5). Sin `DELETE FROM` crudo: solo delegados de Prisma (C-SUP4, `[ARC-G3]`).
 *
 * Canal service (`prismaService`, BYPASSRLS): la supresión es por CUENTA y cruza consultorios. La única barrera es el
 * pedido (`requestId`, CONFIRMED) que llega de Plataforma DESPUÉS de `requirePlatformAdmin("privacy.erase")` y de
 * `confirmEmailMatches` (C-SUP8, lo hace SUP-PLAT). Cada escritura por consultorio lleva `where: { tenantId }` a mano.
 *
 * Qué hace `executePatientErasure` (C-SUP4 + C-SUP6, literal salvo lo marcado):
 *   0. Vista previa bajo REPEATABLE READ (`readErasureScope`): si el pedido no existe, no está CONFIRMED, la cuenta es del
 *      equipo o el alcance ya no es el de la vista previa, se corta ANTES de tocar Auth o la cuenta (sin efectos). CF6c ZF1
 *      (ZA-3): en Production sin `PLATFORM_INBOX_EMAIL` también se corta acá (`no_inbox`): sin la bandeja no sale la
 *      constancia de C-SUP6.6, que es lo único fuera de la base que dice qué supresiones repetir después de un restore.
 *   1. S3: si la cuenta no está archivada, se archiva (`archivePatientAccount` con `reason: "platform"`, `silent` y el
 *      PlatformAuditEvent del superadmin en la misma tx, handoff de SUP-ARCH). Un rechazo corta la supresión.
 *   2. C-SUP6 «antes de la tx»: re-chequeo del pedido (sigue CONFIRMED) y ban en Auth (`PLATFORM_BAN_DURATION`): `ok` o
 *      `not_found`, si no se aborta sin borrar. CF6c ZF1 (ZA-5 = W2-REV-6): el ban iba ANTES de S3 y, con un cierre del
 *      pedido en carrera (o un archivado rechazado), la cuenta quedaba baneada en Auth sin nada que la desbaneara.
 *      Después de S3, un corte deja la cuenta archivada por Plataforma (que ya la banea y se deshace con «Restaurar
 *      cuenta»), el mismo estado de cualquier corte posterior a S3 (W1-REV-9).
 *   3. La tx (`timeout: 30_000`, `maxWait: 5_000`), pasos 1-13 de C-SUP4 en orden:
 *       1 `lock_timeout` 5 s · 2 el lock de la cuenta con la MISMA expresión que sus otros dos dueños (P0C-9 a) · 3 el
 *       `UserProfile FOR UPDATE` · 4-5 el pedido (si ya está EXECUTED se devuelve su `result` sin tocar nada; ver la nota
 *       de abajo) y el re-chequeo de C-SUP1 con `archivedAt` · 6-7 `getErasureScopeInTx(…, { forUpdate: true })` (NO hay
 *       otro SELECT del paso 6: SUP-SCOPE-H1) y `erasureScopeHashMatches` · 8 borrar cada ficha ERASE hijo → padre · 9
 *       desvincular cada RETAIN · 10 limpiar los hilos LEAD · 11 lo de la cuenta · 12 evento de seguridad + borrar el perfil
 *       · 13 CAS `CONFIRMED → EXECUTED` con el `result` (zod `.strict()`, `parseErasureResult`) y el audit global.
 *      Nota de orden (pasos 4-5): con el pedido ya EXECUTED el perfil ya no existe, así que el paso 3 da vacío; por eso se
 *      lee el pedido (`FOR UPDATE`) justo después del paso 3 y, si está EXECUTED, se devuelve antes del re-chequeo.
 *      W1-REV-8: los turnos borrados de cada ficha tienen que ser EXACTAMENTE `scope.records[i].bookings` (la FK
 *      Booking → Patient es simple: un turno de la ficha en otro consultorio quedaría fantasma) y cada `deleteMany` /
 *      `updateMany` por ficha tiene que tocar 1 fila; si no, se revierte con el copy de «busy».
 *      CF6d (QF-SUP): en el paso 8, las filas del import de la ficha pierden también su nota (`note`, C-QF-IMP6) y los
 *      lotes no purgados del consultorio cuyo encabezado la nombra pierden su `mapping` (SUP-ERASE-H3); la «Nota del
 *      consultorio» (`Patient.officeNote`) no fuerza la conservación y se va con la ficha (C-QF-NOTE7).
 *   4. Después del commit, `finalize` (C-SUP6, idempotente, nunca revierte; ver `runFinalize`).
 *
 * Errores: 23503 (una FK RESTRICT que la lista cerrada no vio), P0001 (un guard), 40P01 (deadlock con la agenda, P0C-9 c)
 * y 55P03 (`lock_timeout`) revierten TODO y vuelven con «Hay actividad sobre esa cuenta en este momento. Probá de nuevo en
 * un minuto.» (C-SUP4). Otro error se propaga (la action lo reporta).
 *
 * PHI: logs y audits solo con ids, enums y conteos (C-SUP7). Nombre y emails de la ficha se leen EN MEMORIA solo para
 * encontrar sus campanas y sus mails (paso 8) y nunca salen de la tx. NINGÚN `auditPlatform*InTx` lleva al paciente como
 * actor (P0C-10 c: `PlatformAuditEvent.actorEmail` es una foto append-only): el actor es el superadmin, que se relee en la
 * tx (superadmin vigente y distinto de la cuenta) o el núcleo tira antes de escribir (error de programación, no copy).
 *
 * C-SUP12: `eraseRecords` entra por parámetro (`TENANT_RECORD_ERASURE_ENABLED` de `lib/legal.ts`, que pasa quien llama). Con
 * `false` toda ficha borrable sale RETAINED [TERMS_PENDING] y lo único que se borra es la cuenta.
 */
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
// Superficie sin Actor (Plataforma, por cuenta): canal service. Ver lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import { env, isVercelProduction, platformInboxEmail } from "@/lib/env";
import { logger } from "@/lib/logger";
import { auditPlatformGlobalInTx, auditPlatformInTx, type PlatformActorRef } from "@/lib/audit";
import { authAdmin } from "@/lib/identity/auth-admin";
import { PLATFORM_BAN_DURATION } from "@/lib/platform-health-logic";
import { accountLockKey } from "@/lib/patient-user-profile-internal";
import { archivePatientAccount, portalArchivePlatformAudit } from "@/lib/patient-account-archive-internal";
import { recordUserSecurityEventInTx } from "@/lib/two-factor-internal";
import { afterBookingsCommitted, type BookingChangeRef } from "@/lib/booking-events-internal";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { storageRemove } from "@/lib/storage-internal";
import { sendEmail } from "@/lib/email";
import { emailToHash } from "@/lib/email/log";
import { emailEqualsFilter, normalizeEmail, sameEmail } from "@/lib/email-match";
import { nameKeyTokens, normalizeImportDni, phoneMatchKey } from "@/lib/patient-import/normalize";
import { normalizeDocumentId } from "@/lib/public-booking-types";
import { privacyErasureDoneEmail, privacyErasurePlatformEmail, type PrivacyErasureDoneRecord } from "@/lib/email/templates-privacy";
import { ERASURE_REQUEST_EMAIL_ENTITY } from "@/lib/patient-erasure-confirm-internal";
import { shortNameFromParts } from "@/lib/patient-short-name";
import { getErasureScopeInTx, readErasureScope } from "@/lib/patient-erasure-scope-internal";
import {
  erasureResultRecords,
  erasureScopeHashMatches,
  parseErasureResult,
} from "@/lib/patient-erasure-logic";
import {
  ERASURE_COPY,
  ERASURE_FINAL_THREAD_MESSAGE,
  ERASURE_REFUSAL_COPY,
  ERASURE_SENTINEL_LEAD_EMAIL,
  ERASURE_SENTINEL_LEAD_NAME,
  ERASURE_SENTINEL_MESSAGE,
  ERASURE_SENTINEL_NOTE,
  ERASURE_THREAD_SUBJECT,
  erasureResultSchema,
  type ErasureRefusal,
  type ErasureResult,
  type ErasureScope,
  type ErasureScopeRecord,
} from "@/lib/patient-erasure-types";

type Tx = Prisma.TransactionClient;

// ─── Contrato público (lo usa SUP-PLAT) ─────────────────────────────────────────────────────────────────────────────

/** Por qué no se ejecutó (o no se terminó) la supresión. `error` trae el copy para la tarjeta. */
export type ErasureExecuteRefusal =
  | "not_found" // el pedido no existe
  | "not_confirmed" // C-SUP1 (d): el pedido no está CONFIRMED
  | "refused" // C-SUP1 (a)-(c): `refusal` dice cuál (staff / staff_history → SUP-PLAT cierra con `staff_account`)
  | "not_archived" // C-SUP4 paso 4: la cuenta no está archivada adentro de la tx (alguien la restauró en el medio)
  | "archive_refused" // S3: el archivado previo se negó (el copy viene de `archivePatientAccount`)
  | "scope_changed" // C-SUP4 paso 7
  | "ban_failed" // C-SUP6: Auth no confirmó el ban
  | "no_inbox" // CF6c ZF1 (ZA-3): Production sin `PLATFORM_INBOX_EMAIL` (sin constancia no se suprime)
  | "busy"; // C-SUP4: 23503, P0001, 40P01, 55P03 (o un conteo que no coincide)

/** Copy de esta sesión para lo que los contratos no fijan (defaults; ZB). Los literales de C-SUP4 vienen de `ERASURE_COPY`. */
export const ERASURE_EXECUTE_COPY: Record<Exclude<ErasureExecuteRefusal, "refused" | "archive_refused">, string> = {
  not_found: "No encontramos ese pedido.",
  not_confirmed: ERASURE_COPY.notConfirmed,
  not_archived: "La cuenta no está archivada: archivala y probá de nuevo.",
  scope_changed: ERASURE_COPY.scopeChanged,
  ban_failed: "No pudimos cortar el acceso de la cuenta en este momento: no se borró nada. Probá de nuevo en un minuto.",
  no_inbox: "Falta configurar la bandeja de Plataforma (PLATFORM_INBOX_EMAIL): sin ella no queda constancia de la supresión. No se tocó nada.",
  busy: ERASURE_COPY.busy,
};

export type ErasureExecuteData = {
  requestId: string;
  result: ErasureResult;
  /** `true` = el pedido ya estaba EXECUTED (doble clic, otro superadmin): se devolvió el `result` guardado sin tocar nada. */
  already: boolean;
  /** C-SUP6.1: se borró (o ya no existía) el usuario de Auth. `false` = «Falta borrar el acceso» con «Reintentar limpieza». */
  authDeleted: boolean;
  /** C-SUP6.2: salió el mail de resultado al titular (solo en la ejecución; nunca se reintenta). */
  noticeSent: boolean;
  /**
   * C-SUP6.6 (CF6c ZF1, ZA-3): salió la constancia a `PLATFORM_INBOX_EMAIL` (hay un `EmailLog` `privacy_erasure_platform`
   * en `sent` del pedido). `false` = «Reintentar limpieza» la vuelve a intentar.
   */
  constancySent: boolean;
};

export type ErasureExecuteResult =
  | { ok: true; data: ErasureExecuteData }
  | { ok: false; code: ErasureExecuteRefusal; error: string; refusal?: ErasureRefusal };

export type ErasureFinalizeResult =
  | { ok: true; data: { authDeleted: boolean; noticeSent: boolean; constancySent: boolean } }
  | { ok: false; code: "not_found" | "not_executed"; error: string };

const idLike = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const executeInput = z
  .object({
    requestId: idLike,
    expectedScopeHash: z.string(),
    eraseRecords: z.boolean(),
    actor: z.object({ userId: idLike, email: z.string().nullable(), homeTenantId: z.string().nullable() }).strict(),
  })
  .strict();

export type ExecutePatientErasureInput = {
  requestId: string;
  /** El `scopeHash` de la vista previa que vio el superadmin (`getErasureScope`). */
  expectedScopeHash: string;
  /** C-SUP12: `TENANT_RECORD_ERASURE_ENABLED` (lo pasa quien llama; el núcleo no lee el flag). */
  eraseRecords: boolean;
  /** El superadmin que ejecuta (`refOf(await requirePlatformAdmin("privacy.erase"))`). Nunca la cuenta del paciente. */
  actor: PlatformActorRef;
};

// ─── Errores ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Corte de negocio adentro de la tx: revierte todo y vuelve como copy. */
class ErasureAbort extends Error {
  constructor(
    readonly code: ErasureExecuteRefusal,
    readonly refusal?: ErasureRefusal
  ) {
    super(code);
    this.name = "ErasureAbort";
  }
}

/** SQLSTATE de C-SUP4 que se traducen a «busy» (y sus equivalentes de Prisma: P2003 = 23503, P2034 = 40P01 / conflicto). */
const BUSY_SQLSTATE = new Set(["23503", "P0001", "40P01", "55P03"]);
const BUSY_PRISMA = new Set(["P2003", "P2034"]);

function sqlState(e: unknown): string | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = (e.meta as { code?: unknown } | undefined)?.code;
    if (typeof meta === "string") return meta;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    const m = /SQLSTATE[: ]+([0-9A-Z]{5})|code: "([0-9A-Z]{5})"|Code: `([0-9A-Z]{5})`/.exec(e.message);
    return m?.[1] ?? m?.[2] ?? m?.[3] ?? null;
  }
  return null;
}

function isBusy(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError && BUSY_PRISMA.has(e.code)) return true;
  const s = sqlState(e);
  return s !== null && BUSY_SQLSTATE.has(s);
}

function refuse(code: ErasureExecuteRefusal, extra: { refusal?: ErasureRefusal; error?: string } = {}): ErasureExecuteResult {
  const error =
    extra.error ??
    (code === "refused" || code === "archive_refused"
      ? ERASURE_REFUSAL_COPY[extra.refusal ?? "not_found"]
      : ERASURE_EXECUTE_COPY[code]);
  return { ok: false, code, error, ...(extra.refusal ? { refusal: extra.refusal } : {}) };
}

// ─── Lo que la ejecución le pasa al después del commit (en memoria; nunca a la base ni a un log) ────────────────────

type TenantAfter = {
  tenantId: string;
  refs: BookingChangeRef[];
  erased: { futureBookings: number }[];
  retained: { patientId: string; termsPending: boolean }[];
};

type FinalizeCtx = {
  /** C-SUP6.2: la dirección de la cuenta, capturada antes de borrarla. */
  email: string;
  at: Date;
  eraseRecords: boolean;
  /** Fichas con el nombre de su CONSULTORIO (de la clasificación, nunca del paciente) para el mail de C-SUP7. */
  mailRecords: PrivacyErasureDoneRecord[];
  photoStorageKey: string | null;
  tenants: TenantAfter[];
  threadId: string;
  userId: string;
};

type TxOutcome =
  | { kind: "already"; result: ErasureResult; authDeleted: boolean; noticeSent: boolean }
  | { kind: "done"; result: ErasureResult; ctx: FinalizeCtx };

type RequestRow = {
  id: string;
  status: string;
  userId: string;
  threadId: string;
  result: unknown;
  authDeletedAt: Date | null;
  noticeSentAt: Date | null;
  /** Para la constancia de C-SUP6.6 (ZA-3): cómo y cuándo se confirmó, y cuándo se ejecutó. */
  identityVia: string | null;
  confirmedAt: Date | null;
  executedAt: Date | null;
};

/** `EmailLog.kind` de la constancia a Plataforma (C-SUP6.6). */
const CONSTANCY_KIND = "privacy_erasure_platform";

// ─── Ejecutar ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * C-SUP4 + C-SUP6. Devuelve el `result` (ids y conteos) o el motivo del corte. Los cortes de los pasos 0-2 no escriben nada
 * en la base (salvo el archivado de S3, que es su propia tx y queda aunque después se aborte: W1-REV-9); los de la tx
 * revierten todo. Idempotente: un pedido ya EXECUTED devuelve su `result` guardado.
 */
export async function executePatientErasure(input: ExecutePatientErasureInput): Promise<ErasureExecuteResult> {
  const parsed = executeInput.safeParse(input);
  if (!parsed.success) return refuse("not_found");
  const { requestId, expectedScopeHash, eraseRecords } = parsed.data;
  const actor: PlatformActorRef = input.actor;
  const actorId = parsed.data.actor.userId;

  // 0. Pedido y vista previa, sin efectos.
  const req = await readRequest(requestId);
  if (!req) return refuse("not_found");
  if (actorId === req.userId) throw new Error("[erasure] el actor es la cuenta a suprimir (P0C-10)");
  if (req.status === "EXECUTED") return alreadyExecuted(req);
  if (req.status !== "CONFIRMED") return refuse("not_confirmed");
  // ZA-3 (1): sin bandeja, en Production no se suprime (la constancia es la única lista fuera de la base de lo que hay que
  // repetir si se restaura un backup). Fuera de Production (dev, E2E, preview) sigue con el warn del paso de la constancia.
  if (!platformInboxEmail() && isVercelProduction()) {
    logger.warn("privacy.erasure.no_platform_inbox", { requestId, refused: true });
    return refuse("no_inbox");
  }
  const userId = req.userId;
  const preview = await readErasureScope(userId, { eraseRecords });
  if (preview.refusal) return refuse("refused", { refusal: preview.refusal });
  if (!erasureScopeHashMatches(expectedScopeHash, preview.scopeHash)) return refuse("scope_changed");

  // 1. S3: archivar la cuenta si no lo está (motivo `platform`, sin el mail de baja; el titular recibe el del resultado).
  if (!preview.accountArchived) {
    const arch = await archivePatientAccount(userId, {
      reason: "platform",
      actorId,
      silent: true,
      inTx: portalArchivePlatformAudit(actor, userId),
    });
    if (!arch.ok) {
      // Otro superadmin la pudo archivar (o suprimir) en el medio: eso no es un rechazo, la tx lo resuelve bajo lock.
      const now = await prismaService.userProfile.findUnique({ where: { id: userId }, select: { archivedAt: true } });
      if (now && now.archivedAt === null) return refuse("archive_refused", { error: arch.error });
    }
  }

  // 2. C-SUP6: ban ANTES de la tx y DESPUÉS de S3 (ZA-5), con un re-chequeo barato del pedido justo antes: un cierre en
  //    carrera no deja la cuenta baneada sin pedido. `not_found` = ya no está en Auth (el paso de Auth del final lo sella).
  const still = await readRequest(requestId);
  if (!still) return refuse("not_found");
  if (still.status === "EXECUTED") return alreadyExecuted(still);
  if (still.status !== "CONFIRMED") return refuse("not_confirmed");
  const ban = await authAdmin().updateUserById(userId, { banDuration: PLATFORM_BAN_DURATION });
  if (!ban.ok && ban.code !== "not_found") {
    logger.warn("privacy.erasure.ban_failed", { requestId, code: ban.code });
    return refuse("ban_failed");
  }

  // 3. La tx de C-SUP4.
  let out: TxOutcome;
  try {
    out = await prismaService.$transaction((tx) => eraseInTx(tx, { requestId, userId, expectedScopeHash, eraseRecords, actor, actorId }), {
      timeout: 30_000,
      maxWait: 5_000,
    });
  } catch (e) {
    if (e instanceof ErasureAbort) {
      logger.info("privacy.erasure.aborted", { requestId, code: e.code, refusal: e.refusal });
      return refuse(e.code, e.refusal ? { refusal: e.refusal } : {});
    }
    if (isBusy(e)) {
      logger.warn("privacy.erasure.busy", { requestId, sqlState: sqlState(e) ?? (e instanceof Prisma.PrismaClientKnownRequestError ? e.code : "unknown") });
      return refuse("busy");
    }
    throw e;
  }

  if (out.kind === "already") {
    return {
      ok: true,
      data: {
        requestId,
        result: out.result,
        already: true,
        authDeleted: out.authDeleted,
        noticeSent: out.noticeSent,
        constancySent: await constancySent(requestId),
      },
    };
  }
  logger.info("privacy.erasure.executed", {
    requestId,
    erased: out.result.records.filter((r) => r.outcome === "ERASED").length,
    retained: out.result.records.filter((r) => r.outcome === "RETAINED").length,
  });

  // 4. C-SUP6, después del commit.
  const fin = await runFinalize(requestId, out.ctx);
  const authDeleted = fin.ok ? fin.data.authDeleted : false;
  const noticeSent = fin.ok ? fin.data.noticeSent : false;
  const constancy = fin.ok ? fin.data.constancySent : false;
  return { ok: true, data: { requestId, result: out.result, already: false, authDeleted, noticeSent, constancySent: constancy } };
}

async function readRequest(requestId: string): Promise<RequestRow | null> {
  return prismaService.patientErasureRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      status: true,
      userId: true,
      threadId: true,
      result: true,
      authDeletedAt: true,
      noticeSentAt: true,
      identityVia: true,
      confirmedAt: true,
      executedAt: true,
    },
  });
}

/** ZA-3: ¿ya salió la constancia de este pedido? (`EmailLog` en `sent`; uno fallido o salteado no cuenta). */
async function constancySent(requestId: string): Promise<boolean> {
  const n = await prismaService.emailLog.count({
    where: { tenantId: null, kind: CONSTANCY_KIND, entity: ERASURE_REQUEST_EMAIL_ENTITY, entityId: requestId, status: "sent" },
  });
  return n > 0;
}

async function alreadyExecuted(req: RequestRow): Promise<ErasureExecuteResult> {
  return {
    ok: true,
    data: {
      requestId: req.id,
      result: erasureResultSchema.parse(req.result),
      already: true,
      authDeleted: req.authDeletedAt !== null,
      noticeSent: req.noticeSentAt !== null,
      constancySent: await constancySent(req.id),
    },
  };
}

type EraseArgs = {
  requestId: string;
  userId: string;
  expectedScopeHash: string;
  eraseRecords: boolean;
  actor: PlatformActorRef;
  actorId: string;
};

/** C-SUP4 pasos 1-13 (ver la cabecera). Solo delegados de Prisma para borrar. */
async function eraseInTx(tx: Tx, a: EraseArgs): Promise<TxOutcome> {
  const U = a.userId;
  const now = new Date();

  // 1-2. lock_timeout y el lock de la cuenta (P0C-9 a: misma expresión que patient-user-profile y account-archive).
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${accountLockKey(U)}, 0))`;

  // 3. El perfil, tomado.
  const [profile] = await tx.$queryRaw<{ email: string; archivedAt: Date | null; photoStorageKey: string | null }[]>`
    SELECT email, "archivedAt", "photoStorageKey" FROM "UserProfile" WHERE id = ${U} FOR UPDATE`;

  // 4-5. El pedido, tomado (ver la nota de orden de la cabecera), y el re-chequeo de C-SUP1 (d).
  const [req] = await tx.$queryRaw<RequestRow[]>`
    SELECT id, status, "userId", "threadId", result, "authDeletedAt", "noticeSentAt", "identityVia", "confirmedAt", "executedAt"
      FROM "PatientErasureRequest" WHERE id = ${a.requestId} FOR UPDATE`;
  if (!req || req.userId !== U) throw new ErasureAbort("not_found");
  if (req.status === "EXECUTED") {
    return {
      kind: "already",
      result: erasureResultSchema.parse(req.result),
      authDeleted: req.authDeletedAt !== null,
      noticeSent: req.noticeSentAt !== null,
    };
  }
  if (req.status !== "CONFIRMED") throw new ErasureAbort("not_confirmed");
  if (!profile) throw new ErasureAbort("refused", "not_found");

  // P0C-10 c: el actor de cada `auditPlatform*InTx` es un superadmin vigente (nunca el paciente).
  const who = await tx.userProfile.findUnique({ where: { id: a.actorId }, select: { isPlatformAdmin: true, disabledAt: true } });
  if (!who?.isPlatformAdmin || who.disabledAt) throw new Error("[erasure] el actor no es un superadmin vigente");

  // 4 (C-SUP1 a-c) + 6-7: clasificación bajo lock, con las fichas tomadas en orden (tenantId, id).
  const scope = await getErasureScopeInTx(tx, U, { eraseRecords: a.eraseRecords, forUpdate: true, now });
  if (scope.refusal) throw new ErasureAbort("refused", scope.refusal);
  if (profile.archivedAt === null) throw new ErasureAbort("not_archived");
  if (!erasureScopeHashMatches(a.expectedScopeHash, scope.scopeHash)) throw new ErasureAbort("scope_changed");

  const scrubbed = { auditEvents: 0, notifications: 0, emailLogs: 0, importRows: 0, threads: 0 };
  const accountHash = emailToHash(profile.email);
  const tenants = new Map<string, TenantAfter>();
  const tenantOf = (tenantId: string) => {
    let t = tenants.get(tenantId);
    if (!t) {
      t = { tenantId, refs: [], erased: [], retained: [] };
      tenants.set(tenantId, t);
    }
    return t;
  };

  // 8. Fichas que se borran (hijo → padre).
  for (const r of scope.records) {
    if (r.verdict !== "ERASE") continue;
    const s = await eraseRecordInTx(tx, r, { U, accountHash, accountEmail: profile.email, requestId: a.requestId, actor: a.actor });
    scrubbed.auditEvents += s.auditEvents;
    scrubbed.notifications += s.notifications;
    scrubbed.emailLogs += s.emailLogs;
    scrubbed.importRows += s.importRows;
    const t = tenantOf(r.tenantId);
    t.refs.push(...s.refs);
    t.erased.push({ futureBookings: r.futureBookings });
  }

  // 9. Fichas que se conservan: solo se desvinculan (C-SUP5 / D-CF6-C12: nada más se toca).
  for (const r of scope.records) {
    if (r.verdict !== "RETAIN") continue;
    const unlink = await tx.patient.updateMany({
      where: { id: r.patientId, tenantId: r.tenantId, OR: [{ userId: U }, { portalUnlinkedUserId: U, userId: null }] },
      data: { userId: null, portalUnlinkedUserId: null, portalUnlinkedAt: null },
    });
    if (unlink.count !== 1) throw new ErasureAbort("busy");
    await auditPlatformInTx(tx, {
      actor: a.actor,
      affectedTenantId: r.tenantId,
      action: "platform.privacy.record_retained",
      entity: "Patient",
      entityId: r.patientId,
      payload: { requestId: a.requestId, reasons: r.reasons },
    });
    tenantOf(r.tenantId).retained.push({
      patientId: r.patientId,
      termsPending: r.reasons.length === 1 && r.reasons[0] === "TERMS_PENDING",
    });
  }

  // 10. Hilos LEAD de la cuenta: centinelas, cerrados y con un mensaje final sin datos personales.
  // INT-W2 (guard `email-match`, IAM-0a): el email va por `emailEqualsFilter` (escapa `_` y `%` de ILIKE) y además por el
  // post-filtro exacto `sameEmail`. Con `{ equals, mode: "insensitive" }` pelado, una cuenta `u_x@…` arrastraba el hilo de
  // `uyx@…` (otra persona): le ponía el centinela y se lo cerraba. Lo prueba `[CF6-ERASE11]`.
  const threads = await tx.supportThread.findMany({
    where: {
      kind: "LEAD",
      OR: [{ id: req.threadId }, { createdById: U }, { leadEmail: emailEqualsFilter(profile.email) }],
    },
    select: { id: true, createdById: true, leadEmail: true },
  });
  const threadIds = threads
    .filter((t) => t.id === req.threadId || t.createdById === U || sameEmail(t.leadEmail, profile.email))
    .map((t) => t.id);
  if (threadIds.length > 0) {
    const th = await tx.supportThread.updateMany({
      where: { id: { in: threadIds }, kind: "LEAD" },
      data: {
        leadName: ERASURE_SENTINEL_LEAD_NAME,
        leadEmail: ERASURE_SENTINEL_LEAD_EMAIL,
        leadPhone: null,
        leadClinicName: null,
        subject: ERASURE_THREAD_SUBJECT,
        status: "CLOSED",
        closedAt: now,
      },
    });
    scrubbed.threads = th.count;
    await tx.supportMessage.updateMany({ where: { threadId: { in: threadIds } }, data: { body: ERASURE_SENTINEL_MESSAGE } });
    await tx.supportTicketNote.updateMany({ where: { threadId: { in: threadIds } }, data: { body: ERASURE_SENTINEL_NOTE } });
  }
  await tx.supportMessage.create({
    data: { threadId: req.threadId, authorKind: "PLATFORM", authorUserId: a.actorId, body: ERASURE_FINAL_THREAD_MESSAGE },
  });

  // 11. Lo de la cuenta (por `userId`, en todos los consultorios) y sus mails sin consultorio.
  await tx.userPreferences.deleteMany({ where: { userId: U } });
  await tx.favorite.deleteMany({ where: { userId: U } });
  await tx.dismissedReminder.deleteMany({ where: { userId: U } });
  const ownBells = await tx.notification.deleteMany({ where: { userId: U } });
  scrubbed.notifications += ownBells.count;
  const ownMails = await tx.emailLog.deleteMany({ where: { tenantId: null, OR: [{ toHash: accountHash }, { entityId: U }] } });
  scrubbed.emailLogs += ownMails.count;

  // 12. Evento de seguridad (queda: C-SUP5) y el perfil (la cascada se lleva perfil del portal, domicilios, push, pedidos
  //     de vínculo, 2FA, marcas de leído y favoritos de diagnóstico). Conteos ANTES, para el `result`.
  const [addresses, devices, linkRequests] = await Promise.all([
    tx.patientUserAddress.count({ where: { userId: U } }),
    tx.pushSubscription.count({ where: { userId: U } }),
    tx.portalLinkRequest.count({ where: { userId: U } }),
  ]);
  await recordUserSecurityEventInTx(tx, { userId: U, kind: "privacy.erasure.executed", payload: { requestId: a.requestId } });
  await tx.userProfile.delete({ where: { id: U } });

  // 13. CAS del pedido con el `result` (zod `.strict()` + tope del CHECK: un texto libre revierte la tx) y el audit global.
  const result = parseErasureResult({
    v: 1,
    account: { addresses, devices, linkRequests },
    records: erasureResultRecords(scope),
    scrubbed,
  });
  const cas = await tx.patientErasureRequest.updateMany({
    where: { id: a.requestId, status: "CONFIRMED", userId: U },
    data: { status: "EXECUTED", executedAt: now, executedByUserId: a.actorId, result: result as Prisma.InputJsonObject },
  });
  if (cas.count !== 1) throw new ErasureAbort("busy");
  await auditPlatformGlobalInTx(tx, {
    actor: a.actor,
    action: "platform.privacy.erase",
    entity: "PatientErasureRequest",
    entityId: a.requestId,
    targetUserId: U,
    payload: {
      requestId: a.requestId,
      erased: result.records.filter((r) => r.outcome === "ERASED").length,
      retained: result.records.filter((r) => r.outcome === "RETAINED").length,
      eraseRecords: a.eraseRecords,
    },
  });

  return {
    kind: "done",
    result,
    ctx: {
      email: profile.email,
      at: now,
      eraseRecords: a.eraseRecords,
      mailRecords: doneMailRecords(scope),
      photoStorageKey: profile.photoStorageKey,
      tenants: [...tenants.values()],
      threadId: req.threadId,
      userId: U,
    },
  };
}

/**
 * C-SUP4 paso 8 para UNA ficha borrable, en el orden del contrato y con `where: { tenantId }` a mano. Devuelve los refs de
 * los turnos borrados (para el hook de después del commit) y los conteos de lo limpiado.
 */
async function eraseRecordInTx(
  tx: Tx,
  r: ErasureScopeRecord,
  o: { U: string; accountHash: string; accountEmail: string; requestId: string; actor: PlatformActorRef }
): Promise<{ refs: BookingChangeRef[]; auditEvents: number; notifications: number; emailLogs: number; importRows: number }> {
  const tenantId = r.tenantId;
  const patientId = r.patientId;
  // En memoria y solo para encontrar sus campanas, sus mails y los encabezados del import que la nombran (SUP-ERASE-H3):
  // nunca sale de esta función ni va a un log.
  const p = await tx.patient.findFirst({
    where: { id: patientId, tenantId },
    select: { firstName: true, lastName: true, email: true, otherEmails: true, documentId: true, phone: true, otherPhones: true },
  });
  if (!p) throw new ErasureAbort("busy");
  const bookings = await tx.booking.findMany({
    where: { tenantId, patientId },
    select: { id: true, practitionerId: true, scheduledFor: true, roomId: true },
  });
  const bookingIds = bookings.map((b) => b.id);
  // P0C-9 b: sin aviso de «turno cancelado» a la casilla que se acaba de suprimir.
  const refs: BookingChangeRef[] = bookings.map((b) => ({
    bookingId: b.id,
    practitionerId: b.practitionerId,
    scheduledFor: b.scheduledFor,
    roomId: b.roomId,
    patientNotifiable: false,
  }));

  const messages = await tx.whatsAppMessage.findMany({ where: { tenantId, patientId }, select: { id: true } });
  await tx.whatsAppInbound.deleteMany({
    where: { tenantId, OR: [{ messageId: { in: messages.map((m) => m.id) } }, { bookingId: { in: bookingIds } }] },
  });
  await tx.whatsAppMessage.deleteMany({ where: { tenantId, patientId } });
  // Solo el Payment abandonado (UNPAID / FAILED en 0): cualquier otro ya habría dado PAYMENT y la ficha no llegaría acá;
  // si apareció en el medio, la FK RESTRICT del turno revierte la tx (busy).
  await tx.payment.deleteMany({
    where: { bookingId: { in: bookingIds }, booking: { tenantId }, status: { in: ["UNPAID", "FAILED"] }, amountCents: 0 },
  });
  const deleted = await tx.booking.deleteMany({ where: { tenantId, patientId } });
  // W1-REV-8: exactamente los turnos que contó el alcance (si no, quedaría un turno fantasma en otro consultorio).
  if (deleted.count !== r.bookings || deleted.count !== bookingIds.length) throw new ErasureAbort("busy");

  // CF6d C-QF-IMP6 (literal: «Purga y supresión ponen `PatientImportRow.note` en NULL»): la nota de la fila es texto libre
  // del equipo sobre esta persona, como `source`/`data`. `officeNote` NO se toca acá: se va con la ficha (C-QF-NOTE7).
  const importRows = await tx.patientImportRow.updateMany({
    where: { tenantId, OR: [{ matchPatientId: patientId }, { resultPatientId: patientId }, { plannedPatientId: patientId }] },
    data: { source: Prisma.DbNull, data: Prisma.DbNull, externalId: null, note: null },
  });
  // CF6d · SUP-ERASE-H3 (criterio corregido del §37.2): el encabezado guardado del lote (`mapping.header`) es la fila 1 del
  // archivo y NUNCA entra al staging; en una planilla sin encabezado son nombre, DNI y teléfono de una persona, que ninguna
  // fila de arriba cubre. Se vacía (como la purga) en los lotes no purgados de este consultorio que la nombran.
  await clearImportHeadersInTx(tx, tenantId, erasedPersonKeys(p, o.accountEmail));

  // Audit del consultorio: la ficha, sus turnos, o un payload que cita el id de la ficha o de uno de sus turnos.
  const audits = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "AuditEvent"
     WHERE "tenantId" = ${tenantId}
       AND ((entity = 'Patient' AND "entityId" = ${patientId})
            OR (entity = 'Booking' AND "entityId" = ANY(${bookingIds}::text[]))
            OR strpos(COALESCE(payload::text, ''), ${patientId}) > 0
            OR EXISTS (SELECT 1 FROM unnest(${bookingIds}::text[]) b(id) WHERE strpos(COALESCE(payload::text, ''), b.id) > 0))`;
  const auditIds = audits.map((x) => x.id);
  let auditEvents = 0;
  if (auditIds.length > 0) {
    const cleared = await tx.auditEvent.updateMany({ where: { id: { in: auditIds }, tenantId }, data: { payload: Prisma.DbNull } });
    auditEvents = cleared.count;
    await tx.auditEvent.updateMany({ where: { id: { in: auditIds }, tenantId, actorId: o.U }, data: { ip: null, userAgent: null } });
  }

  // Campanas del consultorio que llevan a su ficha o, sin link a OTRA ficha, la nombran. Solo nombres de 3+ caracteres:
  // un nombre vacío matchearía todas las campanas del consultorio.
  // CF6c ZF1 (ZA-1; INT-W2-H3, W2-REV-5): antes era `contains` + `insensitive` de Prisma, que NO escapa `_` ni `%` (ILIKE:
  // «Paz_x» matcheaba «PazXx») y matchea substrings («Mariana … Paz …x» por «Ana … Paz …»); con un homónimo del mismo
  // consultorio (mismo nombre corto «Ana P.») se borraban SUS campanas, aunque llevaran a su ficha: borrado en duro fuera
  // de `scope.records` (contra C-SUP1). Ahora los ids salen de un SELECT (solo lectura) con el link EXACTO de esta ficha
  // (`/pacientes/<id>`, `/pacientes/<id>/…` o `/pacientes/<id>?…`) o, solo si la campana no lleva a ninguna ficha, el
  // nombre como palabra entera (regex con los metacaracteres escapados y límite de palabra). Se borra por id con UN
  // `deleteMany` (la cantidad de sitios de `[ARC-G7]` no cambia). Residual (A4 del informe): una campana SIN link que
  // nombra a un homónimo exacto entra igual: no hay otra forma de distinguirla.
  const names = [
    ...new Set(
      [`${p.firstName} ${p.lastName}`, `${p.lastName} ${p.firstName}`, shortNameFromParts(p.firstName, p.lastName)]
        .map((s) => s.trim().replace(/\s+/g, " "))
        .filter((s) => s.length >= 3)
    ),
  ];
  const nameRes = names.map((n) => `(^|[^[:alnum:]])${escapeRegex(n)}($|[^[:alnum:]])`);
  const ownLink = `/pacientes/${patientId}`;
  const bellIds = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Notification"
     WHERE "tenantId" = ${tenantId}
       AND (link = ${ownLink}
            OR starts_with(link, ${ownLink + "/"})
            OR starts_with(link, ${ownLink + "?"})
            OR ((link IS NULL OR strpos(link, '/pacientes/') = 0)
                AND (title ~* ANY(${nameRes}::text[]) OR body ~* ANY(${nameRes}::text[]))))`;
  const bells = await tx.notification.deleteMany({ where: { tenantId, id: { in: bellIds.map((b) => b.id) } } });

  // Mails del consultorio: los de la ficha o sus turnos (por `entityId`) y los que van a su email, sus otros emails o el
  // de la cuenta SIN ser de otra ficha o turno. CF6c ZF1 (ZA-2): por `toHash` solo se llevaba también los mails de OTRAS
  // fichas con la misma casilla (una familia que comparte el email, el caso típico de un menor).
  const hashes = [...new Set([o.accountHash, ...[p.email, ...p.otherEmails].filter((e): e is string => !!e && e.trim() !== "").map(emailToHash)])];
  const mails = await tx.emailLog.deleteMany({
    where: {
      tenantId,
      OR: [
        { entityId: { in: [patientId, ...bookingIds] } },
        { toHash: { in: hashes }, OR: [{ entity: null }, { entity: { notIn: ["Patient", "Booking"] } }] },
      ],
    },
  });

  // La ficha. La cascada se lleva cobertura, contacto de emergencia, vínculos entre consultorios, compartidos (congelado),
  // pedidos de cambio y de vínculo. Una FK RESTRICT que la lista cerrada no vio da 23503 → revierte todo (busy).
  const gone = await tx.patient.deleteMany({ where: { id: patientId, tenantId } });
  if (gone.count !== 1) throw new ErasureAbort("busy");

  await auditPlatformInTx(tx, {
    actor: o.actor,
    affectedTenantId: tenantId,
    action: "platform.privacy.record_erased",
    entity: "Patient",
    entityId: patientId,
    payload: { requestId: o.requestId, bookings: r.bookings, futureBookings: r.futureBookings },
  });

  return { refs, auditEvents, notifications: bells.count, emailLogs: mails.count, importRows: importRows.count };
}

// ─── SUP-ERASE-H3: encabezados del import que nombran a la ficha borrada ─────────────────────────────────────────────

/** Claves de comparación de la ficha borrada (en memoria; nunca a un log ni a la base). */
type ErasedPersonKeys = { dnis: Set<string>; emails: Set<string>; phoneKeys: Set<string>; nameTokens: Set<string> };

function erasedPersonKeys(
  p: { firstName: string; lastName: string; email: string | null; otherEmails: string[]; documentId: string | null; phone: string | null; otherPhones: string[] },
  accountEmail: string
): ErasedPersonKeys {
  const dnis = new Set<string>();
  // Las dos formas del import: `normalizeDocumentId` (= `patient_dni_norm`) y la de la subida (un CUIT da el DNI del medio).
  // Menos de 4 caracteres no identifica a nadie (la subida tampoco lo toma como DNI).
  for (const d of [normalizeDocumentId(p.documentId ?? ""), normalizeImportDni(p.documentId).value ?? ""]) if (d.length >= 4) dnis.add(d);
  const emails = new Set(
    [p.email, ...p.otherEmails, accountEmail].filter((e): e is string => !!e && e.trim() !== "").map(normalizeEmail)
  );
  const phoneKeys = new Set([p.phone, ...p.otherPhones].map((v) => phoneMatchKey(v)).filter((k): k is string => !!k));
  return { dnis, emails, phoneKeys, nameTokens: new Set(nameKeyTokens(p.firstName, p.lastName)) };
}

/**
 * ¿El encabezado nombra a la persona? Una celda con su DNI (con o sin puntos, o dentro de un CUIT), uno de sus emails
 * (cualquier mayúscula, también en una celda con varios) o la clave de uno de sus teléfonos (últimos 8 dígitos, la del
 * import), o sus tokens de nombre (los de `nameKeyTokens`, como el import).
 *
 * Nombre (QF-SUP-D1): cuentan las celdas cuyas palabras son TODAS del nombre de la ficha, y entre ellas tienen que cubrir el
 * nombre COMPLETO (≥ 2 palabras). Así entra «Ana» + «Paz» en dos columnas o «Paz, Ana» en una, y NO el encabezado de otra
 * persona que solo comparte el nombre de pila («Ana» + «Gómez») ni un encabezado de verdad («Nombre», «Apellido»).
 */
function headerNamesPerson(header: readonly string[], k: ErasedPersonKeys): boolean {
  const covered = new Set<string>();
  for (const cell of header) {
    if (!cell.trim()) continue;
    if (k.dnis.size > 0) {
      const forms = [normalizeDocumentId(cell), cell.replace(/\D/g, ""), normalizeImportDni(cell).value ?? ""];
      if (forms.some((f) => f !== "" && k.dnis.has(f))) return true;
    }
    if (k.emails.size > 0 && cell.split(/[;,/|\s]+/).some((part) => part !== "" && k.emails.has(normalizeEmail(part)))) return true;
    if (k.phoneKeys.size > 0 && cell.split(/[;,/|\n\r]+/).some((part) => k.phoneKeys.has(phoneMatchKey(part) ?? ""))) return true;
    const tokens = nameKeyTokens(cell);
    if (tokens.length > 0 && tokens.every((t) => k.nameTokens.has(t))) for (const t of tokens) covered.add(t);
  }
  return k.nameTokens.size >= 2 && [...k.nameTokens].every((t) => covered.has(t));
}

/** `mapping.header` tal como lo guarda la subida; cualquier otra forma (lote purgado `{}`, vacío) = sin encabezado. */
function storedHeader(mapping: Prisma.JsonValue): string[] {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) return [];
  const h = (mapping as { header?: unknown }).header;
  return Array.isArray(h) ? h.filter((c): c is string => typeof c === "string") : [];
}

/**
 * Vacía `mapping` (`header` y `fields` en `[]`, la forma de la purga que `readStoredMapping` tolera) de los lotes NO
 * purgados del consultorio cuyo encabezado nombra a la ficha borrada. Es un UPDATE, no un borrado (`[ARC-G7]` no cambia).
 * El encabezado se lee en memoria y se compara acá: son pocos lotes por consultorio (la purga los vacía a los 2 o 7 días)
 * y la comparación es la misma normalización del import, que el SQL no tiene. Un DRAFT que pierde su encabezado ya no se
 * puede re-mapear (la action pide «Recargá la página»): se descarta y se vuelve a subir (QF-SUP-D2).
 */
async function clearImportHeadersInTx(tx: Tx, tenantId: string, keys: ErasedPersonKeys): Promise<number> {
  const lots = await tx.patientImportBatch.findMany({
    where: { tenantId, purgedAt: null },
    select: { id: true, mapping: true, fileName: true },
  });
  // QF-SUP-H1 (decidido en el cierre Z de CF6d): el nombre del archivo («pacientes-de-Ana-Paz.csv») también puede nombrar a
  // la persona y la supresión lo dejaba hasta la purga (2 o 7 días). El lote que matchea (por encabezado o por el nombre
  // del archivo) queda con `fileName` NULL, como lo deja la purga; el `mapping` se vacía solo si lo nombra el ENCABEZADO
  // (un borrador cuyo encabezado es de verdad se puede seguir re-mapeando).
  const byHeader = new Set(lots.filter((b) => headerNamesPerson(storedHeader(b.mapping), keys)).map((b) => b.id));
  const byFile = lots.filter((b) => b.fileName !== null && headerNamesPerson(fileNameCells(b.fileName), keys)).map((b) => b.id);
  const named = [...new Set([...byHeader, ...byFile])];
  if (named.length === 0) return 0;
  let count = 0;
  if (byHeader.size > 0) {
    const cleared = await tx.patientImportBatch.updateMany({
      where: { tenantId, id: { in: [...byHeader] }, purgedAt: null },
      data: { mapping: { header: [], fields: [] }, fileName: null },
    });
    count += cleared.count;
  }
  const fileOnly = named.filter((id) => !byHeader.has(id));
  if (fileOnly.length > 0) {
    const cleared = await tx.patientImportBatch.updateMany({
      where: { tenantId, id: { in: fileOnly }, purgedAt: null },
      data: { fileName: null },
    });
    count += cleared.count;
  }
  return count;
}

/**
 * QF-SUP-H1: el nombre del archivo como «celdas» para `headerNamesPerson`. Sin la extensión y partido por espacios, `_`,
 * `-`, `+`, paréntesis, corchetes, comas y punto y coma: «pacientes-de-Ana-Paz.xlsx» → «pacientes», «de», «Ana», «Paz»
 * (cubren el nombre completo, mismo criterio estricto de QF-SUP-D1) y «ficha 30.123.456.csv» → «30.123.456» (DNI). Los
 * puntos y la `@` no parten: un DNI con puntos o un email quedan enteros. El nombre entero NO es una celda: los dígitos de
 * una fecha («2026-11-18» → 20261118) podrían coincidir con un DNI de 8 cifras.
 */
function fileNameCells(fileName: string): string[] {
  const base = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  return base.split(/[\s_\-+()[\]{},;]+/).filter((c) => c !== "");
}

/** Escapa los metacaracteres de una regex (POSIX ARE de Postgres acepta el mismo `\\` que JS). */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Las fichas para el mail de C-SUP7 (W1-REV-6): un consultorio que borró UNA ficha de la cuenta y conservó OTRA (la
 * vinculada y un rastro en el mismo) no puede aparecer a la vez en «borramos tu ficha en N consultorios» y en «estos
 * consultorios conservan tu ficha». Para ese consultorio va solo lo que conserva (lo que el titular puede pedirle).
 */
function doneMailRecords(scope: Pick<ErasureScope, "records">): PrivacyErasureDoneRecord[] {
  const retainedTenants = new Set(scope.records.filter((r) => r.verdict === "RETAIN").map((r) => r.tenantId));
  return scope.records
    .filter((r) => r.verdict === "RETAIN" || !retainedTenants.has(r.tenantId))
    .map((r) => ({
      tenantId: r.tenantId,
      tenantName: r.tenantName,
      outcome: r.verdict === "ERASE" ? ("ERASED" as const) : ("RETAINED" as const),
      reasons: r.reasons,
    }));
}

// ─── Después del commit (C-SUP6) ────────────────────────────────────────────────────────────────────────────────────

/** C-SUP7 (literal, con punto final por el estilo de las campanas). Sin nombre ni link. */
function erasedBell(freed: number) {
  const turns = freed === 1 ? "Se liberó 1 turno." : `Se liberaron ${freed} turnos.`;
  return {
    title: "Se suprimió la ficha de un paciente a su pedido",
    body: `Ejerció su derecho de supresión (Ley 25.326). No tenía historia clínica ni cobros. ${turns}`,
  };
}

/** C-SUP7 (literal) para la conservada; con el flag apagado (C-SUP12) el motivo no es la HC (default de sesión, ZB). */
function retainedBell(termsPending: boolean) {
  return {
    title: "Un paciente pidió la supresión de sus datos",
    // CF6c ZF1 (ZB-2): con el flag apagado el consultorio no puede borrar la ficha (en la app «eliminar» es archivar,
    // ADR-050): «respondele desde el consultorio» le pedía algo sin decirle qué.
    body: termsPending
      ? "Ejerció su derecho de supresión (Ley 25.326). Su ficha no tiene historia clínica ni cobros, pero el borrado todavía no está habilitado: se conserva y ya no está vinculada al portal. Si te pide que la borres, por ahora solo podés archivarla."
      : "Su ficha se conserva porque tiene historia clínica o cobros (Ley 26.529). Ya no está vinculada al portal.",
  };
}

/**
 * «Reintentar limpieza» (C-SUP6, C-SUP11 paso 5): solo lo que se puede repetir sin la memoria de la ejecución. Borra el
 * usuario de Auth si falta (y sella `authDeletedAt`), los registros de los mails del pedido y, si no salió (ZA-3), manda
 * la constancia a Plataforma: sale de lo que guarda el pedido (ids y fechas), no de la memoria. NO reenvía el mail de
 * resultado (la dirección ya no existe en la base) ni repite campanas ni el aviso a la agenda.
 */
export async function finalizePatientErasure(requestId: string): Promise<ErasureFinalizeResult> {
  if (!idLike.safeParse(requestId).success) return { ok: false, code: "not_found", error: ERASURE_EXECUTE_COPY.not_found };
  return runFinalize(requestId, null);
}

/**
 * C-SUP6 en orden. Idempotente y nunca revierte: cada paso es independiente y un fallo se loguea (sin PHI) y sigue. Los
 * sellos (`authDeletedAt`, `noticeSentAt`) van por `updateMany` con CAS (SUP-MIG-H1: el guard de M39 deja escribir cada uno
 * UNA vez en un pedido EXECUTED). `ctx` existe solo en la ejecución (dirección capturada, refs de turnos, consultorios).
 */
async function runFinalize(requestId: string, ctx: FinalizeCtx | null): Promise<ErasureFinalizeResult> {
  const req = await readRequest(requestId);
  if (!req) return { ok: false, code: "not_found", error: ERASURE_EXECUTE_COPY.not_found };
  if (req.status !== "EXECUTED") return { ok: false, code: "not_executed", error: ERASURE_EXECUTE_COPY.not_confirmed };

  // 1. Auth: borrar el usuario y sellar. Si falla: «Falta borrar el acceso» (sigue baneado por el paso previo a la tx).
  let authDeleted = req.authDeletedAt !== null;
  if (!authDeleted) {
    const del = await safe("auth", requestId, () => authAdmin().deleteUser(req.userId));
    if (del && (del.ok || del.code === "not_found")) {
      await prismaService.patientErasureRequest.updateMany({
        where: { id: requestId, status: "EXECUTED", authDeletedAt: null },
        data: { authDeletedAt: new Date() },
      });
      authDeleted = true;
    } else {
      logger.warn("privacy.erasure.auth_delete_failed", { requestId, code: del && !del.ok ? del.code : "error" });
    }
  }

  // 2. Mail de resultado a la dirección capturada (solo en la ejecución) y su sello.
  let noticeSent = req.noticeSentAt !== null;
  if (ctx && !noticeSent) {
    const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
    const sent = await safe("notice", requestId, () =>
      sendEmail({
        ...privacyErasureDoneEmail({ at: ctx.at, eraseRecords: ctx.eraseRecords, records: ctx.mailRecords, privacyUrl: `${base}/privacidad` }),
        kind: "privacy_erasure_done",
        to: ctx.email,
        tenantId: null,
        entity: ERASURE_REQUEST_EMAIL_ENTITY,
        entityId: requestId,
      })
    );
    if (sent?.ok) {
      await prismaService.patientErasureRequest.updateMany({
        where: { id: requestId, status: "EXECUTED", noticeSentAt: null },
        data: { noticeSentAt: new Date() },
      });
      noticeSent = true;
    } else {
      logger.warn("privacy.erasure.notice_not_sent", { requestId });
    }
  }

  // 3. Los registros de los mails del pedido (confirmación y resultado): llevan el hash del email de la cuenta.
  await safe("emailLog", requestId, () =>
    prismaService.emailLog.deleteMany({
      where: {
        tenantId: null,
        entity: ERASURE_REQUEST_EMAIL_ENTITY,
        entityId: requestId,
        kind: { in: ["privacy_erasure_confirm", "privacy_erasure_done"] },
      },
    })
  );

  if (ctx) {
    // 4. La foto de la cuenta, si había (P0C-11 b: bucket literal, `[ARC-G4a]`).
    if (ctx.photoStorageKey) {
      const rm = await safe("storage", requestId, () => storageRemove("practice-assets", [ctx.photoStorageKey!]));
      if (rm && !rm.ok) logger.warn("privacy.erasure.photo_not_removed", { requestId, reason: rm.reason });
    }
    // 5. Por consultorio: la agenda (sin `by`: ningún push; `patientNotifiable: false` en cada ref), Pacientes y las
    //    campanas al Titular (sin nombre ni link la de la ficha borrada).
    for (const t of ctx.tenants) {
      await safe("bookings", requestId, () => afterBookingsCommitted(t.tenantId, t.refs));
      for (const e of t.erased) await safe("bell", requestId, () => notifyTenantOwners({ tenantId: t.tenantId, kind: "SYSTEM", ...erasedBell(e.futureBookings) }));
      for (const r of t.retained) {
        await safe("bell", requestId, () =>
          notifyTenantOwners({ tenantId: t.tenantId, kind: "SYSTEM", ...retainedBell(r.termsPending), link: `/pacientes/${r.patientId}` })
        );
      }
    }
    try {
      revalidatePath("/pacientes");
    } catch (e) {
      logger.warn("privacy.erasure.revalidate_failed", { requestId, error: e instanceof Error ? e.name : "unknown" });
    }
  }

  // 6. La constancia fuera de la base (repetir la supresión si se restaura un backup anterior). CF6c ZF1 (ZA-3, con
  //    SUP-ERASE-H11): sale de lo que guarda el pedido (no de `ctx`), así «Reintentar limpieza» la manda si en la
  //    ejecución no salió (proceso muerto después del commit, Resend caído o la bandeja sin configurar). Una sola vez:
  //    con un `EmailLog` en `sent` del pedido no se repite. Lleva cómo se verificó la identidad y cuándo se confirmó.
  let constancy = await constancySent(requestId);
  if (!constancy) {
    const inbox = platformInboxEmail();
    if (inbox) {
      const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
      const via = req.identityVia === "EMAIL_LINK" || req.identityVia === "PORTAL_SESSION" ? req.identityVia : null;
      const sent = await safe("constancy", requestId, () =>
        sendEmail({
          ...privacyErasurePlatformEmail({
            requestId,
            userId: req.userId,
            at: req.executedAt ?? ctx?.at ?? new Date(),
            identityVia: via,
            confirmedAt: req.confirmedAt,
            url: `${base}/plataforma/mensajes/${req.threadId}`,
          }),
          kind: CONSTANCY_KIND,
          to: inbox,
          tenantId: null,
          entity: ERASURE_REQUEST_EMAIL_ENTITY,
          entityId: requestId,
        })
      );
      constancy = !!sent?.ok;
      if (!constancy) logger.warn("privacy.erasure.constancy_not_sent", { requestId });
    } else {
      logger.warn("privacy.erasure.no_platform_inbox", { requestId });
    }
  }

  return { ok: true, data: { authDeleted, noticeSent, constancySent: constancy } };
}

/** Un paso del después del commit: nunca tira (C-SUP6 «nunca revierte»); el error va al log sin mensaje (puede citar valores). */
async function safe<T>(step: string, requestId: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    logger.warn("privacy.erasure.finalize_step_failed", { requestId, step, error: e instanceof Error ? e.name : "unknown" });
    return null;
  }
}

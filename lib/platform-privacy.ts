"use server";

/**
 * /plataforma → Tickets → «Supresión de datos» (CF6c · SUP-PLAT, W2b; ADR-054, Ley 25.326 art. 16). Las actions con las que
 * un superadmin atiende un pedido de supresión que entró por `/contacto?motivo=privacidad` (hilo LEAD con origen PRIVACY) o
 * desde «Eliminar mi cuenta» del portal: vincular el ticket a la cuenta, pedirle la confirmación al titular, ver el alcance,
 * ejecutar, reintentar la limpieza y cerrar. La UI (la tarjeta del ticket) es de SUP-UI en W3.
 *
 * C-SUP8 (literal): «`lib/platform-privacy.ts` (`"use server"`). Cada export llama a `requirePlatformAdmin(<clave>)`
 * primero, valida con zod `.strict()` y audita en la tx. No hace ningún `find*` sobre PHI.
 *   | `getPrivacyErasure(threadId)`, `getErasureScope({ requestId })` | `privacy.read` | low, 300/min |
 *   | `linkPrivacyTicketAccount({ threadId, email })`, `requestErasureConfirmation({ requestId })`,
 *     `closeErasureRequest({ requestId, reason })` | `privacy.manage` | medium, 30/10 min |
 *   | `executeErasure({ requestId, expectedScopeHash, confirmEmail })`, `retryErasureCleanup({ requestId })` |
 *     `privacy.erase` | high, 5/10 min |
 * `getErasureScope` devuelve nombres de consultorio, veredicto, códigos y conteos; nunca nombre ni DNI del paciente.
 * `executeErasure` exige además `confirmEmailMatches` (molde `platform-users.ts:329`).»
 *
 * Seguridad:
 *  - Canal service (`prismaService`, BYPASSRLS): `PatientErasureRequest` es SERVICE_ONLY y los hilos LEAD no tienen
 *    consultorio. La ÚNICA barrera es `requirePlatformAdmin(<clave>)`, la PRIMERA sentencia de cada export (antes que zod:
 *    sin superadmin no se lee ni se valida nada, `[CF6-PLAT1]`). `privacy.erase` es `high`: con el TOTP de Plataforma en
 *    `enforce` pide la re-verificación reciente (`PlatformReauthRequiredError`, `[CF6-PLAT2]`); sin `enforce`, el step-up de
 *    la 2FA por usuario. `executeErasure` pide ADEMÁS el email de la cuenta tipeado: confirma A QUIÉN se suprime, que el
 *    código de 2FA no dice (molde `setPlatformSuperadmin`).
 *  - P0C-7: la base acepta PRIVACY también en hilos TENANT, así que la ligadura con LEAD es del código: vincular y leer
 *    rechazan un hilo que no sea `kind = LEAD AND source = PRIVACY` (un pedido sobre un hilo TENANT rompería
 *    `deleteTenantDeep` por la FK RESTRICT).
 *  - PHI (C-SUP8, P0C-17, `tests/unit/platform-admin-guard.test.ts`): este archivo no lee ninguna tabla del paciente. De la
 *    cuenta lee solo `UserProfile` (id, email, archivado y si es superadmin) y CONTEOS de membresías, profesionales y sesiones
 *    de soporte (C-SUP1), como `lib/platform-users.ts`. El alcance lo lee `readErasureScope` (SUP-SCOPE, `-internal`) y sale
 *    por `publicErasureScope` (sin `patientId` ni vínculo). La ejecución es de `lib/patient-erasure-internal.ts` (SUP-ERASE),
 *    del que este archivo es el ÚNICO importador (`[ARC-G8]`).
 *  - P0C-10 c: todo `auditPlatform*InTx` de acá lleva al SUPERADMIN como actor (`refOf(actor)`), nunca a la cuenta. Payloads
 *    con ids, enums y conteos: ni el email tipeado, ni el del ticket, ni textos.
 *  - SUP-MIG-H1: toda escritura de `PatientErasureRequest` es `create` o `updateMany` con CAS sobre el estado leído bajo
 *    `FOR UPDATE` (el guard de M39 congela CLOSED y EXECUTED).
 *  - C-SUP12: `executeErasure` y la vista previa pasan `TENANT_RECORD_ERASURE_ENABLED` (hoy `false`): las fichas borrables
 *    salen RETAINED [TERMS_PENDING] y se suprime solo la cuenta.
 *
 * Decisiones de esta sesión (el contrato no las fija; hallazgos SUP-PLAT-D*):
 *  - Vincular una cuenta del equipo crea el pedido YA cerrado con `staff_account` (C-SUP1 b-c): queda la constancia de que
 *    se pidió y por qué no se hace, y no ocupa el único vivo de la cuenta. Si la cuenta pasa a ser del equipo DESPUÉS, la
 *    confirmación y la ejecución se niegan solas (el núcleo re-chequea) y la tarjeta ofrece «Cerrar» con `staff_account`.
 *  - Leer el alcance deja `platform.privacy.scope_view` (cuántas fichas y en qué consultorios atiende una persona es un dato
 *    cruzado entre consultorios: que quede quién lo miró). La tarjeta (`getPrivacyErasure`) no audita, como `getInboxThread`.
 *  - `executeErasure` sobre un pedido ya EXECUTED (doble clic, otro superadmin) delega directo en el núcleo, que devuelve el
 *    `result` guardado sin tocar nada: la cuenta ya no existe y no hay email contra qué comparar.
 *  - W1-REV-9: si la ejecución corta DESPUÉS del archivado de S3, la respuesta dice `accountArchived` / `archivedNow` y la
 *    tarjeta (`archivedAwaitingErasure`) «La cuenta ya quedó archivada; probá de nuevo».
 */
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
// Superficie sin Actor de consultorio (Plataforma, por cuenta): canal service. Ver lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin, type PlatformActor } from "@/lib/platform-actor";
import { auditPlatformGlobalInTx, type PlatformActorRef } from "@/lib/audit";
import { confirmEmailMatches } from "@/lib/platform-health-logic";
import { emailEqualsFilter, sameEmail } from "@/lib/email-match";
import { TENANT_RECORD_ERASURE_ENABLED } from "@/lib/legal";
import { logger } from "@/lib/logger";
import { erasureRefusalOf, publicErasureScope } from "@/lib/patient-erasure-logic";
import { readErasureScope } from "@/lib/patient-erasure-scope-internal";
import { ERASURE_REQUEST_EMAIL_ENTITY, issueErasureConfirmation } from "@/lib/patient-erasure-confirm-internal";
import { executePatientErasure, finalizePatientErasure } from "@/lib/patient-erasure-internal";
import {
  ERASURE_CLOSE_REASONS,
  ERASURE_COPY,
  ERASURE_LIVE_STATUSES,
  erasureResultSchema,
  type ErasureCloseReason,
  type ErasureIdentityVia,
  type ErasureRefusal,
  type ErasureStatus,
  type PublicErasureScope,
} from "@/lib/patient-erasure-types";
import {
  PRIVACY_COPY,
  type PrivacyCloseCode,
  type PrivacyCloseData,
  type PrivacyConfirmCode,
  type PrivacyConfirmData,
  type PrivacyErasureAccountView,
  type PrivacyErasureRequestView,
  type PrivacyErasureView,
  type PrivacyExecuteCode,
  type PrivacyExecuteData,
  type PrivacyExecuteFailureExtra,
  type PrivacyFailure,
  type PrivacyLinkCode,
  type PrivacyLinkData,
  type PrivacyReadCode,
  type PrivacyResult,
  type PrivacyRetryCode,
  type PrivacyRetryData,
  type PrivacyScopeCode,
} from "@/lib/platform-privacy-types";

type Tx = Prisma.TransactionClient;

/** Forma de id (cuid / los de test): la misma que aceptan el núcleo y el `result` del pedido. */
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const ENTITY = ERASURE_REQUEST_EMAIL_ENTITY; // "PatientErasureRequest"
const LIVE: ErasureStatus[] = [...ERASURE_LIVE_STATUSES];
const TX_OPTS = { timeout: 15_000, maxWait: 5_000 } as const;

function refOf(actor: PlatformActor): PlatformActorRef {
  return { userId: actor.userId, email: actor.email, homeTenantId: actor.homeTenantId };
}

function fail<C extends string>(code: C, error: string): PrivacyFailure<C> {
  return { ok: false, code, error };
}

/** Corte de negocio adentro de una tx: revierte (también el audit) y vuelve como copy. */
class PrivacyAbort<C extends string> extends Error {
  constructor(
    readonly code: C,
    readonly copy: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(code);
    this.name = "PrivacyAbort";
  }
}

/**
 * Carrera o lock ocupado: dos vínculos a la vez (23505 de los únicos parciales de M39 = P2002), `lock_timeout` (55P03) o
 * deadlock (40P01). Nada quedó escrito: «Probá de nuevo».
 */
function isBusy(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(e.code)) return true;
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    return /\b(23505|55P03|40P01)\b/.test(e.message);
  }
  return false;
}

/** P0C-7: la tarjeta y el vínculo existen solo en un hilo LEAD con origen PRIVACY. */
function isPrivacyLead(t: { kind: string; source: string | null }): boolean {
  return t.kind === "LEAD" && t.source === "PRIVACY";
}

/** C-SUP1 (a)-(c) de una cuenta: solo el flag de superadmin y CONTEOS (sin filas de nada). */
async function accountRefusal(db: Tx | typeof prismaService, userId: string, isPlatformAdmin: boolean): Promise<ErasureRefusal | null> {
  const [memberships, practitioners, supportSessions] = await Promise.all([
    db.membership.count({ where: { userId } }),
    db.practitioner.count({ where: { userId } }),
    db.supportSession.count({ where: { superadminId: userId } }),
  ]);
  return erasureRefusalOf({ isPlatformAdmin, memberships, practitioners, supportSessions });
}

const archivedReasonOf = (r: string | null): PrivacyErasureAccountView["archivedReason"] =>
  r === "portal_self" || r === "platform" ? r : null;

// ── Lectura: la tarjeta del ticket ────────────────────────────────────────────

const REQUEST_SELECT = {
  id: true,
  userId: true,
  status: true,
  identityVia: true,
  openedByUserId: true,
  createdAt: true,
  confirmSentAt: true,
  confirmExpiresAt: true,
  confirmSends: true,
  confirmAttempts: true,
  confirmedAt: true,
  executedAt: true,
  result: true,
  authDeletedAt: true,
  noticeSentAt: true,
  closedAt: true,
  closeReason: true,
} satisfies Prisma.PatientErasureRequestSelect;

/**
 * C-SUP11: lo que muestra la tarjeta «Supresión de datos» de un ticket LEAD + PRIVACY: el pedido más reciente (el vivo si
 * hay), cuántos hubo antes, la cuenta vinculada (id, email, archivado y si es del equipo) y el flag de C-SUP12. Sin datos de
 * fichas ni del ticket (el ticket ya lo trae `getInboxThread`).
 */
export async function getPrivacyErasure(threadId: string): Promise<PrivacyResult<PrivacyErasureView, PrivacyReadCode>> {
  await requirePlatformAdmin("privacy.read");
  const id = Id.safeParse(threadId);
  if (!id.success) return fail("invalid", PRIVACY_COPY.invalid);

  const thread = await prismaService.supportThread.findUnique({
    where: { id: id.data },
    select: { id: true, kind: true, source: true, createdAt: true },
  });
  if (!thread) return fail("not_found", PRIVACY_COPY.threadNotFound);
  if (!isPrivacyLead(thread)) return fail("bad_thread", PRIVACY_COPY.badThread);

  const requests = await prismaService.patientErasureRequest.findMany({
    where: { threadId: thread.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: REQUEST_SELECT,
  });
  const req = requests.find((r) => LIVE.includes(r.status as ErasureStatus)) ?? requests[0] ?? null;

  let account: PrivacyErasureAccountView | null = null;
  if (req) {
    const u = await prismaService.userProfile.findUnique({
      where: { id: req.userId },
      select: { id: true, email: true, isPlatformAdmin: true, archivedAt: true, archivedReason: true },
    });
    if (u) {
      account = {
        userId: u.id,
        email: u.email,
        archived: u.archivedAt !== null,
        archivedReason: archivedReasonOf(u.archivedReason),
        refusal: await accountRefusal(prismaService, u.id, u.isPlatformAdmin),
      };
    }
  }

  const request: PrivacyErasureRequestView | null = req
    ? {
        id: req.id,
        status: req.status as ErasureStatus,
        identityVia: (req.identityVia as ErasureIdentityVia | null) ?? null,
        fromPortal: req.openedByUserId === null,
        createdAt: req.createdAt,
        confirmSentAt: req.confirmSentAt,
        confirmExpiresAt: req.confirmExpiresAt,
        confirmSends: req.confirmSends,
        confirmAttempts: req.confirmAttempts,
        confirmedAt: req.confirmedAt,
        executedAt: req.executedAt,
        result: req.result === null ? null : (erasureResultSchema.safeParse(req.result).data ?? null),
        authDeleted: req.authDeletedAt !== null,
        noticeSent: req.noticeSentAt !== null,
        ...(req.status === "EXECUTED" ? { constancySent: await constancyLogged(req.id) } : {}),
        closedAt: req.closedAt,
        closeReason: (req.closeReason as ErasureCloseReason | null) ?? null,
      }
    : null;

  return {
    ok: true,
    data: {
      threadId: thread.id,
      threadCreatedAt: thread.createdAt,
      request,
      previousRequests: requests.length - (req ? 1 : 0),
      account,
      archivedAwaitingErasure: request?.status === "CONFIRMED" && account?.archived === true && account.archivedReason === "platform",
      eraseRecords: TENANT_RECORD_ERASURE_ENABLED,
    },
  };
}

/**
 * CF6c ZF1 (ZA-3): ¿salió la constancia de C-SUP6.6 de este pedido? Lee solo `EmailLog` (sin destinatario: cuenta filas
 * por `entityId` = id del pedido), el mismo criterio que el núcleo para no repetirla.
 */
async function constancyLogged(requestId: string): Promise<boolean> {
  const n = await prismaService.emailLog.count({
    where: { tenantId: null, kind: "privacy_erasure_platform", entity: ERASURE_REQUEST_EMAIL_ENTITY, entityId: requestId, status: "sent" },
  });
  return n > 0;
}

// ── Lectura: el alcance ───────────────────────────────────────────────────────

const ScopeInput = z.object({ requestId: Id }).strict();

/**
 * C-SUP11 «Ver alcance»: la vista previa con el flag de C-SUP12, por `publicErasureScope` (consultorio, veredicto, códigos y
 * conteos; nunca nombre, DNI ni `patientId`). El `scopeHash` es lo que la tarjeta manda en `executeErasure` (S12). Deja
 * `platform.privacy.scope_view` (ver la cabecera).
 */
export async function getErasureScope(raw: { requestId: string }): Promise<PrivacyResult<PublicErasureScope, PrivacyScopeCode>> {
  const actor = await requirePlatformAdmin("privacy.read");
  const parsed = ScopeInput.safeParse(raw);
  if (!parsed.success) return fail("invalid", PRIVACY_COPY.invalid);
  const { requestId } = parsed.data;

  const req = await prismaService.patientErasureRequest.findUnique({ where: { id: requestId }, select: { userId: true, status: true } });
  if (!req) return fail("not_found", PRIVACY_COPY.requestNotFound);
  if (!LIVE.includes(req.status as ErasureStatus)) return fail("not_live", PRIVACY_COPY.notLive);

  const scope = publicErasureScope(await readErasureScope(req.userId, { eraseRecords: TENANT_RECORD_ERASURE_ENABLED }));
  await prismaService.$transaction((tx) =>
    auditPlatformGlobalInTx(tx, {
      actor: refOf(actor),
      action: "platform.privacy.scope_view",
      entity: ENTITY,
      entityId: requestId,
      targetUserId: req.userId,
      payload: {
        records: scope.records.length,
        erase: scope.records.filter((r) => r.verdict === "ERASE").length,
        retain: scope.records.filter((r) => r.verdict === "RETAIN").length,
        refusal: scope.refusal,
      },
    })
  );
  return { ok: true, data: scope };
}

// ── Vincular el ticket a la cuenta ────────────────────────────────────────────

const LinkInput = z.object({ threadId: Id, email: z.string().trim().max(254).email() }).strict();

/**
 * C-SUP11 «Buscar la cuenta» por el email del ticket o por otro: crea el pedido OPEN (con `openedByUserId` = el superadmin)
 * sobre la CUENTA (`UserProfile.id`), nunca sobre un email: el link de confirmación va después a la casilla de esa cuenta,
 * no al email del ticket. Bajo el lock del hilo (dos superadmins a la vez se serializan; los únicos parciales de M39 son la
 * red). Cuenta del equipo → el pedido nace CLOSED `staff_account` (cabecera). Idempotente para la misma cuenta.
 */
export async function linkPrivacyTicketAccount(raw: {
  threadId: string;
  email: string;
}): Promise<PrivacyResult<PrivacyLinkData, PrivacyLinkCode, { otherThreadId?: string }>> {
  const actor = await requirePlatformAdmin("privacy.manage");
  const parsed = LinkInput.safeParse(raw);
  if (!parsed.success) return fail("invalid", PRIVACY_COPY.invalid);
  const { threadId, email } = parsed.data;

  try {
    const data = await prismaService.$transaction(async (tx): Promise<PrivacyLinkData> => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      const [thread] = await tx.$queryRaw<{ kind: string; source: string | null }[]>`
        SELECT kind::text AS kind, source::text AS source FROM "SupportThread" WHERE id = ${threadId} FOR UPDATE`;
      if (!thread) throw new PrivacyAbort("not_found", PRIVACY_COPY.threadNotFound);
      if (!isPrivacyLead(thread)) throw new PrivacyAbort("bad_thread", PRIVACY_COPY.badThread);

      // `UserProfile.email` es único; el post-filtro exacto es la defensa en profundidad de `lib/email-match.ts`.
      const acc = await tx.userProfile.findFirst({
        where: { email: emailEqualsFilter(email) },
        select: { id: true, email: true, isPlatformAdmin: true },
      });
      if (!acc || !sameEmail(acc.email, email)) throw new PrivacyAbort("no_account", PRIVACY_COPY.noAccount);
      const refusal = await accountRefusal(tx, acc.id, acc.isPlatformAdmin);

      const liveHere = await tx.patientErasureRequest.findFirst({
        where: { threadId, status: { in: LIVE } },
        select: { id: true, userId: true, status: true },
      });
      if (liveHere) {
        if (liveHere.userId !== acc.id) throw new PrivacyAbort("thread_busy", PRIVACY_COPY.threadBusy);
        return { requestId: liveHere.id, status: liveHere.status as ErasureStatus, already: true, closeReason: null, refusal };
      }
      if (!refusal) {
        const liveElsewhere = await tx.patientErasureRequest.findFirst({
          where: { userId: acc.id, status: { in: LIVE } },
          select: { threadId: true },
        });
        if (liveElsewhere) throw new PrivacyAbort("account_busy", PRIVACY_COPY.accountBusy, { otherThreadId: liveElsewhere.threadId });
      }

      const now = new Date();
      const created = await tx.patientErasureRequest.create({
        data: refusal
          ? {
              threadId,
              userId: acc.id,
              status: "CLOSED",
              openedByUserId: actor.userId,
              closedAt: now,
              closedByUserId: actor.userId,
              closeReason: "staff_account",
            }
          : { threadId, userId: acc.id, status: "OPEN", openedByUserId: actor.userId },
        select: { id: true },
      });
      await auditPlatformGlobalInTx(tx, {
        actor: refOf(actor),
        action: "platform.privacy.link",
        entity: ENTITY,
        entityId: created.id,
        targetUserId: acc.id,
        payload: { threadId, status: refusal ? "CLOSED" : "OPEN", refusal },
      });
      return refusal
        ? { requestId: created.id, status: "CLOSED", already: false, closeReason: "staff_account", refusal }
        : { requestId: created.id, status: "OPEN", already: false, closeReason: null, refusal: null };
    }, TX_OPTS);
    if (!data.already) revalidatePath("/plataforma", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof PrivacyAbort) return { ok: false, code: e.code as PrivacyLinkCode, error: e.copy, ...e.extra };
    if (isBusy(e)) {
      logger.warn("platform.privacy.link_busy", { threadId });
      return fail("busy", PRIVACY_COPY.busy);
    }
    throw e;
  }
}

// ── Pedir la confirmación al titular ──────────────────────────────────────────

const ConfirmInput = z.object({ requestId: Id }).strict();

/**
 * C-SUP2 / C-SUP11 «Pedir confirmación al titular»: el núcleo de SUP-TOK emite el link (32 bytes, sha256, 72 h, hasta 3
 * envíos con 60 s entre envíos) y lo manda a `UserProfile.email` después del commit; el audit va en SU tx (hook `inTx`: si
 * tira, no se emite ni sale el mail). `mail: "not_sent"` = el envío contó pero el mail no salió (la tarjeta lo muestra).
 */
export async function requestErasureConfirmation(raw: {
  requestId: string;
}): Promise<PrivacyResult<PrivacyConfirmData, PrivacyConfirmCode, { retryAfterS?: number }>> {
  const actor = await requirePlatformAdmin("privacy.manage");
  const parsed = ConfirmInput.safeParse(raw);
  if (!parsed.success) return fail("invalid", PRIVACY_COPY.invalid);
  const { requestId } = parsed.data;

  const r = await issueErasureConfirmation({
    requestId,
    inTx: async (tx, out) => {
      const row = await tx.patientErasureRequest.findUniqueOrThrow({ where: { id: requestId }, select: { userId: true } });
      await auditPlatformGlobalInTx(tx, {
        actor: refOf(actor),
        action: "platform.privacy.confirm_sent",
        entity: ENTITY,
        entityId: requestId,
        targetUserId: row.userId,
        payload: { sends: out.sends },
      });
    },
  });
  if (!r.ok) {
    return { ok: false, code: r.code, error: r.error, ...(r.retryAfterS !== undefined ? { retryAfterS: r.retryAfterS } : {}) };
  }
  revalidatePath("/plataforma", "layout");
  return { ok: true, data: r.data };
}

// ── Cerrar el pedido ──────────────────────────────────────────────────────────

const CloseInput = z.object({ requestId: Id, reason: z.enum(ERASURE_CLOSE_REASONS) }).strict();

/**
 * Cierra un pedido vivo con su motivo (el CHECK `PatientErasureRequest_closed_check`): `staff_account` (C-SUP1 b-c),
 * `withdrawn`, `duplicate`, `expired`, `not_confirmed`, `account_restored`. CAS sobre el estado leído `FOR UPDATE`; limpia el
 * hash del link (un pedido no AWAITING no puede tenerlo). Uno ya cerrado → `changed: false` (doble clic); uno ejecutado no
 * se cierra (es la constancia de lo hecho; el guard de M39 lo congela igual).
 */
export async function closeErasureRequest(raw: {
  requestId: string;
  reason: ErasureCloseReason;
}): Promise<PrivacyResult<PrivacyCloseData, PrivacyCloseCode>> {
  const actor = await requirePlatformAdmin("privacy.manage");
  const parsed = CloseInput.safeParse(raw);
  if (!parsed.success) return fail("invalid", PRIVACY_COPY.invalid);
  const { requestId, reason } = parsed.data;

  try {
    const changed = await prismaService.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      const [row] = await tx.$queryRaw<{ id: string; status: string; userId: string }[]>`
        SELECT id, status, "userId" FROM "PatientErasureRequest" WHERE id = ${requestId} FOR UPDATE`;
      if (!row) throw new PrivacyAbort("not_found", PRIVACY_COPY.requestNotFound);
      if (row.status === "CLOSED") return false;
      if (row.status === "EXECUTED") throw new PrivacyAbort("executed", PRIVACY_COPY.executedNoClose);
      const cas = await tx.patientErasureRequest.updateMany({
        where: { id: row.id, status: row.status },
        data: { status: "CLOSED", closedAt: new Date(), closedByUserId: actor.userId, closeReason: reason, confirmTokenHash: null },
      });
      if (cas.count !== 1) throw new PrivacyAbort("busy", PRIVACY_COPY.busy); // imposible con el FOR UPDATE
      await auditPlatformGlobalInTx(tx, {
        actor: refOf(actor),
        action: "platform.privacy.close",
        entity: ENTITY,
        entityId: row.id,
        targetUserId: row.userId,
        payload: { reason, from: row.status },
      });
      return true;
    }, TX_OPTS);
    if (changed) revalidatePath("/plataforma", "layout");
    return { ok: true, data: { changed, status: "CLOSED" } };
  } catch (e) {
    if (e instanceof PrivacyAbort) return fail(e.code as PrivacyCloseCode, e.copy);
    if (isBusy(e)) return fail("busy", PRIVACY_COPY.busy);
    throw e;
  }
}

// ── Ejecutar la supresión ─────────────────────────────────────────────────────

const ExecuteInput = z
  .object({ requestId: Id, expectedScopeHash: z.string().max(128), confirmEmail: z.string().max(320) })
  .strict();

/**
 * C-SUP4 / C-SUP11 «Suprimir»: `privacy.erase` (high: re-verificación) + el email de la CUENTA tipeado (`confirmEmailMatches`,
 * antes de tocar nada: ni ban, ni archivado, ni audit) → `executePatientErasure` con `eraseRecords =
 * TENANT_RECORD_ERASURE_ENABLED` (C-SUP12) y el superadmin como actor. El núcleo hace TODO lo demás: vista previa, ban,
 * archivado de S3 (silencioso, con su audit), la tx de C-SUP4 con los `platform.privacy.*` y el después del commit (C-SUP6).
 * Acá NO se archiva antes ni se audita de nuevo (quedaría doble).
 *
 * Un corte devuelve el copy del núcleo y, por W1-REV-9, si la cuenta quedó archivada y si la archivó este intento.
 */
export async function executeErasure(raw: {
  requestId: string;
  expectedScopeHash: string;
  confirmEmail: string;
}): Promise<PrivacyResult<PrivacyExecuteData, PrivacyExecuteCode, PrivacyExecuteFailureExtra>> {
  const actor = await requirePlatformAdmin("privacy.erase");
  const parsed = ExecuteInput.safeParse(raw);
  const noArchive = { accountArchived: false, archivedNow: false };
  if (!parsed.success) return { ...fail("invalid", PRIVACY_COPY.invalid), ...noArchive };
  const { requestId, expectedScopeHash, confirmEmail } = parsed.data;

  const req = await prismaService.patientErasureRequest.findUnique({ where: { id: requestId }, select: { userId: true, status: true } });
  if (!req) return { ...fail("not_found", PRIVACY_COPY.requestNotFound), ...noArchive };
  // P0C-10 c: el núcleo tira si el actor es la cuenta (error de programación); acá es un rechazo con copy.
  if (req.userId === actor.userId) return { ...fail("refused", ERASURE_COPY.staff), refusal: "staff", ...noArchive };

  // Ya EXECUTED: el núcleo devuelve el `result` guardado sin tocar nada (la cuenta ya no existe: no hay email que comparar).
  let before: { email: string; archivedAt: Date | null } | null = null;
  if (req.status !== "EXECUTED") {
    before = await prismaService.userProfile.findUnique({ where: { id: req.userId }, select: { email: true, archivedAt: true } });
    if (before && !confirmEmailMatches(confirmEmail, before.email)) {
      return { ...fail("email_mismatch", PRIVACY_COPY.emailMismatch), accountArchived: before.archivedAt !== null, archivedNow: false };
    }
  }

  const r = await executePatientErasure({
    requestId,
    expectedScopeHash,
    eraseRecords: TENANT_RECORD_ERASURE_ENABLED,
    actor: refOf(actor),
  });
  if (r.ok) {
    if (!r.data.already) revalidatePath("/plataforma", "layout");
    const { result, already, authDeleted, noticeSent, constancySent } = r.data;
    return { ok: true, data: { requestId, result, already, authDeleted, noticeSent, constancySent } };
  }

  // W1-REV-9: ¿la cuenta quedó archivada (por S3 de este intento) aunque la ejecución cortó?
  const after = await prismaService.userProfile.findUnique({ where: { id: req.userId }, select: { archivedAt: true } });
  const accountArchived = !!after && after.archivedAt !== null;
  const archivedNow = accountArchived && before !== null && before.archivedAt === null;
  if (archivedNow) revalidatePath("/plataforma", "layout");
  const code: PrivacyExecuteCode = r.code; // si el núcleo suma un código, `tsc` lo marca acá (y en el tipo de la UI)
  return { ok: false, code, error: r.error, ...(r.refusal ? { refusal: r.refusal } : {}), accountArchived, archivedNow };
}

// ── Reintentar la limpieza ────────────────────────────────────────────────────

const RetryInput = z.object({ requestId: Id }).strict();

/**
 * C-SUP6 / C-SUP11 «Reintentar limpieza» (`authDeleted: false` = «Falta borrar el acceso»; desde ZA-3 también
 * `constancySent: false`): el núcleo borra el usuario de Auth si falta (y sella `authDeletedAt`), los registros de los
 * mails del pedido y manda la constancia a Plataforma si no salió. NO reenvía el mail de resultado ni repite campanas.
 * Deja `platform.privacy.cleanup_retry` (borrar en Auth no tiene «deshacer»).
 */
export async function retryErasureCleanup(raw: { requestId: string }): Promise<PrivacyResult<PrivacyRetryData, PrivacyRetryCode>> {
  const actor = await requirePlatformAdmin("privacy.erase");
  const parsed = RetryInput.safeParse(raw);
  if (!parsed.success) return fail("invalid", PRIVACY_COPY.invalid);
  const { requestId } = parsed.data;

  const req = await prismaService.patientErasureRequest.findUnique({ where: { id: requestId }, select: { userId: true, status: true } });
  if (!req) return fail("not_found", PRIVACY_COPY.requestNotFound);
  if (req.status !== "EXECUTED") return fail("not_executed", PRIVACY_COPY.notExecuted);

  const r = await finalizePatientErasure(requestId);
  if (!r.ok) return fail(r.code, r.code === "not_executed" ? PRIVACY_COPY.notExecuted : PRIVACY_COPY.requestNotFound);
  await prismaService.$transaction((tx) =>
    auditPlatformGlobalInTx(tx, {
      actor: refOf(actor),
      action: "platform.privacy.cleanup_retry",
      entity: ENTITY,
      entityId: requestId,
      targetUserId: req.userId,
      payload: { authDeleted: r.data.authDeleted, constancySent: r.data.constancySent },
    })
  );
  revalidatePath("/plataforma", "layout");
  return { ok: true, data: r.data };
}

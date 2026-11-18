"use server";

/**
 * CF6c · SUP-PORT (W2b) · supresión de datos pedida desde la SESIÓN del portal (ADR-054, Ley 25.326 art. 16; M39
 * `cf6_supresion`). Es la rama `PORTAL_SESSION` de C-SUP2 (`wip-20/cf6-design-sup-leg.md` §C.3), literal:
 *
 *   «`requestAccountErasure` (portal) usa el `userId` de `getPortalUser()`. En una tx crea el hilo LEAD con origen PRIVACY
 *   (`createdById = U`, `leadEmail` = email de la cuenta) y el pedido `CONFIRMED`; después archiva la cuenta como
 *   "Eliminar mi cuenta".» + «Al confirmar se escribe `UserSecurityEvent` `privacy.erasure.confirmed { via, requestId }`.»
 *
 * La UI es de SUP-UI-PORT (W3): la casilla «Además quiero que supriman mis datos» en la hoja «Eliminar mi cuenta»
 * (`components/portal/profile/delete-account.tsx`). Con la casilla tildada la hoja llama a ESTA action en lugar de
 * `requestAccountDeletion` (`lib/patient-user-profile.ts`): esta hace lo mismo que aquella (archivar la cuenta y revocar
 * las sesiones) y además deja el pedido confirmado para que Plataforma lo ejecute (la identidad ya la probó la sesión:
 * no hace falta el link por mail de la rama `EMAIL_LINK`). El input es el MISMO de la hoja (`RequestAccountDeletionInput`,
 * `.strict()`: `confirm: true` + `message` opcional que se valida y se descarta, como en BC4; nunca va al hilo ni a un log).
 *
 * Orden y por qué:
 *  1. `getPortalUser()` (sesión verificada con email confirmado). Una cuenta del equipo o superadmin (`denied`) se rechaza
 *     con el copy de la hoja (C-SUP1 b, D-ARC-15); deshabilitada o sin sesión → «Tu sesión venció».
 *  2. zod `.strict()`. El `userId` NUNCA viene del cliente: es el de la sesión.
 *  3. Tx de `prismaService` (canal service: `UserProfile` sin RLS, `PatientErasureRequest` y los hilos LEAD son
 *     SERVICE_ONLY / sin tenant; la única barrera es el `userId` de la sesión):
 *     - `lock_timeout` 5 s y el lock de la cuenta con la MISMA expresión que los otros dueños
 *       (`hashtextextended(accountLockKey(U), 0)`, P0C-9 a): un doble envío, «Agregar domicilio» en otra pestaña, el
 *       archivado y la supresión se ordenan;
 *     - relee la cuenta bajo el lock y re-chequea C-SUP1 (a)-(c) con `erasureRefusalOf`: además de la membresía, un
 *       `Practitioner` o `SupportSession` sin membresía (el portal lo deja entrar como paciente; la supresión no);
 *     - si hay un pedido VIVO de la cuenta (OPEN / AWAITING / CONFIRMED: el único parcial `_userId_live_key`), no crea
 *       otro: `erasure: "already"` y sigue con la baja. Si estaba OPEN / AWAITING (de Plataforma), lo pasa a CONFIRMED /
 *       PORTAL_SESSION con un CAS y escribe el evento (INT-W2, W2-REV-1); uno CONFIRMED no se toca;
 *     - si no, crea el hilo SIEMPRE LEAD (P0C-7: un pedido sobre un hilo TENANT rompería `deleteTenantDeep` por el
 *       RESTRICT), origen PRIVACY, asunto `ERASURE_THREAD_SUBJECT` (P0C-14, sin nombre), `createdById = U`,
 *       `leadEmail` = `UserProfile.email` leído bajo el lock (el de la CUENTA, como el link de `EMAIL_LINK`; no el de
 *       GoTrue) y `leadName` = el nombre del perfil (o el email, molde `submitSessionTicket`; el CHECK de M8 pide 1..120:
 *       la supresión lo reemplaza por el centinela, paso 10), más UN mensaje del titular con texto fijo y sin PHI;
 *     - el pedido `CONFIRMED` con `identityVia = PORTAL_SESSION`, `confirmedAt` y `openedByUserId` NULL (M39: «NULL =
 *       nació de la sesión del portal»);
 *     - `UserSecurityEvent` `privacy.erasure.confirmed { via: "PORTAL_SESSION", requestId }`.
 *     P0C-10 (c): este camino NO escribe ningún `auditPlatform*` (`PlatformAuditEvent.actorEmail` es una foto append-only:
 *     el paciente nunca puede ser su actor). La constancia es el pedido + el evento de seguridad.
 *  4. Después del commit, la baja de BC4 tal cual: `archivePatientAccount(U)` (sin opts = `portal_self`: ficha
 *     desvinculada con rastro, ban, mail «Diste de baja tu cuenta») y la revocación global de sesiones con el
 *     `access_token` leído ANTES de archivar (BC4 ZA-5, molde `requestAccountDeletion`). Si el archivado falla, el pedido
 *     queda CONFIRMED igual: la ejecución archiva antes de borrar (S3) y un reintento de la persona entra por «already».
 *     Si la cuenta ya quedó archivada (el doble envío: el otro ganó el lock), es el mismo resultado: OK.
 *  5. Solo con un pedido NUEVO: aviso a la bandeja de Plataforma (`lead_received`, molde de los tickets de sesión, sin el
 *     mensaje). Best-effort: nunca rompe la respuesta. Plataforma tiene 5 días hábiles (C-SUP11): sin aviso, el pedido
 *     podía quedar sin mirar.
 *
 * Errores de la base: 55P03 (`lock_timeout`), 40P01 y P2034 → «Hay actividad sobre esa cuenta…» (ERASURE_COPY.busy);
 * un P2002 del único parcial (otro camino creó el pedido vivo sin el lock de la cuenta, p. ej. Plataforma vinculando el
 * ticket) → se trata como «already». Nada se borra acá (C-ARC6 / C-SUP9: el único que borra es
 * `lib/patient-erasure-internal.ts`, que este archivo NO importa, `[ARC-G8]`). El único update del pedido (OPEN / AWAITING
 * → CONFIRMED) va por `updateMany` con CAS sobre el estado (SUP-MIG-H1).
 *
 * PHI (C-ARC7): logs solo con ids, enums y conteos. El email va solo como destinatario y en `leadEmail` (que la supresión
 * reemplaza por el centinela).
 */
import { Prisma } from "@prisma/client";
import type { z } from "zod";
// Superficie sin Actor (cuenta del paciente): canal service. Ver lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import { env, platformInboxEmail } from "@/lib/env";
import { getPortalUser } from "@/lib/portal-identity-internal";
import { accountLockKey } from "@/lib/patient-user-profile-internal";
import { archivePatientAccount } from "@/lib/patient-account-archive-internal";
import { PORTAL_ACCOUNT_COPY, RequestAccountDeletionInput } from "@/lib/patient-user-profile-types";
import { ERASURE_COPY, ERASURE_LIVE_STATUSES, ERASURE_THREAD_SUBJECT } from "@/lib/patient-erasure-types";
import { erasureRefusalOf } from "@/lib/patient-erasure-logic";
import { recordUserSecurityEventInTx } from "@/lib/two-factor-internal";
import { LEAD_EMAIL_MAX, LEAD_NAME_MAX } from "@/lib/support-threads-types";
import { TICKET_SOURCE_LABEL } from "@/lib/support-ticket-sources";
import { sendEmail } from "@/lib/email";
import "@/lib/email/log";
import { leadReceivedEmail } from "@/lib/email/templates-support";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { authAdmin } from "@/lib/identity/auth-admin";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";

type Tx = Prisma.TransactionClient;

/** Copy propio (voseo). Los rechazos de la cuenta usan el de la hoja «Eliminar mi cuenta» (`PORTAL_ACCOUNT_COPY`). */
const COPY = {
  noSession: "Tu sesión venció. Volvé a ingresar.",
  invalid: "Revisá los datos.",
} as const;

/**
 * El único mensaje del hilo (autor LEAD). Texto fijo, sin datos de la persona: quién es lo dicen el pedido (`userId`) y
 * el hilo (`createdById`, `leadEmail`). Default de SUP-PORT (el contrato no fija el texto); lo mira ZB.
 */
const PORTAL_ERASURE_MESSAGE =
  "Pedido de supresión de datos hecho desde el portal de pacientes, con la sesión iniciada: la identidad del titular quedó confirmada por la sesión. En el mismo paso dio de baja su cuenta.";

/** Rechazo de negocio dentro de la tx (revierte y vuelve como copy). */
class PortalErasureRefused extends Error {
  constructor(readonly copy: string, readonly reason: string) {
    super(reason);
    this.name = "PortalErasureRefused";
  }
}

type AccountRow = {
  email: string;
  fullName: string | null;
  isPlatformAdmin: boolean;
  archived: boolean;
  disabled: boolean;
  memberships: number;
  practitioners: number;
  supportSessions: number;
};

/** C-SUP1 (a)-(c) bajo el lock, en UNA sentencia (los conteos son los de `patient-erasure-scope-internal.ts#readAccount`). */
async function readAccountInTx(tx: Tx, userId: string): Promise<AccountRow | null> {
  const rows = await tx.$queryRaw<AccountRow[]>`
    SELECT u.email, u."fullName", u."isPlatformAdmin",
           (u."archivedAt" IS NOT NULL) AS archived,
           (u."disabledAt" IS NOT NULL) AS disabled,
           (SELECT count(*)::int FROM "Membership" m WHERE m."userId" = u.id) AS memberships,
           (SELECT count(*)::int FROM "Practitioner" p WHERE p."userId" = u.id) AS practitioners,
           (SELECT count(*)::int FROM "SupportSession" s WHERE s."superadminId" = u.id) AS "supportSessions"
      FROM "UserProfile" u
     WHERE u.id = ${userId}`;
  return rows[0] ?? null;
}

type Created = { kind: "requested"; requestId: string; threadId: string; leadName: string; leadEmail: string };
/** `promoted`: el pedido vivo estaba OPEN / AWAITING y esta sesión lo confirmó (W2-REV-1). */
type Outcome = Created | { kind: "already"; requestId: string; promoted?: true };

async function confirmInTx(tx: Tx, userId: string): Promise<Outcome> {
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${accountLockKey(userId)}, 0))`;
  const acc = await readAccountInTx(tx, userId);
  const refusal = erasureRefusalOf(acc);
  if (refusal === "not_found") throw new PortalErasureRefused(COPY.noSession, "not_found");
  if (refusal) throw new PortalErasureRefused(PORTAL_ACCOUNT_COPY.staff, refusal);

  // Antes que el chequeo de «cuenta activa»: en un doble envío el otro pudo crear el pedido Y archivar la cuenta mientras
  // este esperaba el lock; la respuesta tiene que ser la misma («already»), no «Tu sesión venció».
  const live = await tx.patientErasureRequest.findFirst({
    where: { userId, status: { in: [...ERASURE_LIVE_STATUSES] } },
    select: { id: true, status: true },
  });
  if (live) {
    // INT-W3 (orquestador, 18-nov; se vio como intermitente de [CF6-PORT2] con la suite cargada): con la cuenta ya
    // apagada, el pedido vivo se informa pero NUNCA se promueve. Archivada (`portal_self`) = el otro envío simultáneo ganó
    // el lock, creó el pedido y dio de baja la cuenta: «already», que es lo que ese envío ya devolvió. Deshabilitada por
    // Plataforma sin archivar: la sesión no prueba nada (el superadmin la apagó), se rechaza como sesión vencida.
    if (acc!.archived || acc!.disabled) {
      if (!acc!.archived) throw new PortalErasureRefused(COPY.noSession, "inactive");
      return { kind: "already", requestId: live.id };
    }
    // INT-W2 (W2-REV-1, refuerza SUP-PORT-D1): un pedido OPEN / AWAITING (el ticket de /contacto que Plataforma vinculó, con
    // o sin el link por mail ya enviado) pasa a CONFIRMED / PORTAL_SESSION: la sesión ya probó la identidad. Si se dejaba
    // como estaba, la cuenta se archivaba igual y Plataforma tenía que mandar el link a una cuenta dada de baja. CAS por
    // estado (SUP-MIG-H1: nunca `update` ciego); el token muere (`_token_check`: fuera de AWAITING va NULL) y la identidad
    // del pedido (hilo, `openedByUserId`) no se toca (la congela el guard de M39). Si el CAS no gana (Plataforma lo cerró o
    // lo confirmó el link en el medio), se responde «already» sin escribir: lo que quedó lo decide Plataforma.
    if (live.status === "OPEN" || live.status === "AWAITING") {
      const now = new Date();
      const { count } = await tx.patientErasureRequest.updateMany({
        where: { id: live.id, userId, status: { in: ["OPEN", "AWAITING"] } },
        data: { status: "CONFIRMED", identityVia: "PORTAL_SESSION", confirmedAt: now, confirmTokenHash: null },
      });
      if (count === 1) {
        await recordUserSecurityEventInTx(tx, {
          userId,
          kind: "privacy.erasure.confirmed",
          payload: { via: "PORTAL_SESSION", requestId: live.id },
        });
        return { kind: "already", requestId: live.id, promoted: true };
      }
    }
    return { kind: "already", requestId: live.id };
  }
  // Con la cuenta archivada o deshabilitada la sesión ya no vale (`getPortalUser` la rechaza); si llegara acá en una
  // carrera, no se abre un pedido nuevo a nombre de una sesión muerta.
  if (acc!.archived || acc!.disabled) throw new PortalErasureRefused(COPY.noSession, "inactive");

  const leadEmail = acc!.email.trim().toLowerCase();
  if (leadEmail.length < 3 || leadEmail.length > LEAD_EMAIL_MAX) throw new PortalErasureRefused(COPY.noSession, "email");
  const leadName = (acc!.fullName ?? "").trim().slice(0, LEAD_NAME_MAX).trim() || leadEmail.slice(0, LEAD_NAME_MAX);
  const now = new Date();
  const thread = await tx.supportThread.create({
    data: {
      kind: "LEAD",
      tenantId: null,
      subject: ERASURE_THREAD_SUBJECT,
      status: "OPEN",
      createdById: userId,
      leadName,
      leadEmail,
      source: "PRIVACY",
    },
    select: { id: true },
  });
  // authorUserId NULL: lo exige el CHECK de M8 para autor LEAD (quién fue queda en `createdById`).
  await tx.supportMessage.create({
    data: { threadId: thread.id, tenantId: null, authorKind: "LEAD", authorUserId: null, body: PORTAL_ERASURE_MESSAGE, createdAt: now },
  });
  const req = await tx.patientErasureRequest.create({
    data: {
      threadId: thread.id,
      userId,
      status: "CONFIRMED",
      identityVia: "PORTAL_SESSION",
      confirmedAt: now,
      openedByUserId: null,
    },
    select: { id: true },
  });
  await recordUserSecurityEventInTx(tx, {
    userId,
    kind: "privacy.erasure.confirmed",
    payload: { via: "PORTAL_SESSION", requestId: req.id },
  });
  return { kind: "requested", requestId: req.id, threadId: thread.id, leadName, leadEmail };
}

function isBusy(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034") return true;
  if (e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError) {
    const meta = (e as Prisma.PrismaClientKnownRequestError).meta as { code?: unknown } | undefined;
    if (meta?.code === "55P03" || meta?.code === "40P01") return true;
    return /55P03|40P01|lock timeout|deadlock detected/i.test(e.message);
  }
  return false;
}

/** El P2002 del único parcial `PatientErasureRequest_userId_live_key` (otro camino creó el pedido vivo en el medio). */
function isLiveKeyConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return false;
  return /userId_live_key|PatientErasureRequest/.test(JSON.stringify(e.meta ?? {}) + e.message);
}

/**
 * El `access_token` de la cookie (solo lectura). Molde `lib/patient-user-profile.ts#sessionAccessToken` (privado allá):
 * supabase-js no tira, pero fuera de un request `cookies()` sí; sin token no se revoca y la baja sigue igual.
 */
async function sessionAccessToken(): Promise<string | null> {
  try {
    const { data, error } = await getSupabaseServerClient().auth.getSession();
    return error ? null : (data?.session?.access_token ?? null);
  } catch {
    return null;
  }
}

/** BC4 ZA-5: revocación global best-effort después del commit (nunca rompe la baja; el log solo con el código). */
async function revokeAllSessions(accessToken: string): Promise<void> {
  try {
    const res = await authAdmin().signOut(accessToken, "global");
    if (!res.ok && res.code !== "not_found") logger.warn("portal.erasure.signout_failed", { code: res.code });
  } catch (e) {
    logger.warn("portal.erasure.signout_failed", { code: e instanceof Error ? e.name : "throw" });
  }
}

/** Aviso a la bandeja de Plataforma (molde de los tickets de sesión, `lib/tickets.ts`, sin el mensaje). Best-effort. */
async function notifyPlatformInbox(userId: string, c: Created): Promise<void> {
  const to = platformInboxEmail();
  if (!to) {
    logger.info("portal.erasure.notify_skipped", { reason: "no_inbox_email", requestId: c.requestId });
    return;
  }
  try {
    const r = await sendEmail({
      kind: "lead_received",
      to,
      tenantId: null,
      entity: "SupportThread",
      entityId: c.threadId,
      actorId: userId,
      ...leadReceivedEmail({
        name: c.leadName,
        email: c.leadEmail,
        phone: null,
        clinicName: null,
        planLabel: null,
        message: PORTAL_ERASURE_MESSAGE,
        url: `${env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/plataforma/mensajes/${encodeURIComponent(c.threadId)}`,
        sourceLabel: TICKET_SOURCE_LABEL.PRIVACY,
        includeMessage: false,
      }),
    });
    if (!r.ok) logger.warn("portal.erasure.notify_not_sent", { requestId: c.requestId, transport: r.transport });
  } catch (e) {
    logger.warn("portal.erasure.notify_failed", { requestId: c.requestId, error: e instanceof Error ? e.name : "unknown" });
  }
}

/**
 * C-SUP2 `PORTAL_SESSION`: «Eliminar mi cuenta» + «Además quiero que supriman mis datos». `erasure`: `requested` = se
 * creó el pedido confirmado; `already` = ya había uno vivo de la cuenta (no se duplicó). En los dos casos la cuenta quedó
 * dada de baja (`status: "archived"`).
 */
export async function requestAccountErasure(
  input: z.input<typeof RequestAccountDeletionInput>
): Promise<ActionResult<{ status: "archived"; erasure: "requested" | "already" }>> {
  const me = await getPortalUser();
  if (!me) return { ok: false, error: COPY.noSession };
  if (me.denied === "staff" || me.denied === "platform-admin") return { ok: false, error: PORTAL_ACCOUNT_COPY.staff };
  // `denied: "disabled"` (cuenta apagada) NO corta acá: en un doble envío (dos pestañas) el otro pudo archivar la cuenta
  // antes de esta lectura, y la respuesta tiene que ser la del pedido ya hecho, no «Tu sesión venció». Lo decide la tx
  // bajo el lock de la cuenta: sin pedido vivo, o deshabilitada por Plataforma, rechaza con el mismo copy; nunca escribe.
  if (me.isStaff && me.denied !== "disabled") return { ok: false, error: COPY.noSession };
  const parsed = RequestAccountDeletionInput.safeParse(input);
  if (!parsed.success) {
    // Solo el copy propio del schema (la casilla «Entiendo…», el largo del mensaje); una clave de más o un tipo raro es
    // un POST armado a mano: copy genérico, nunca el texto en inglés de zod.
    const issue = parsed.error.issues[0];
    const own = issue && issue.code !== "unrecognized_keys" && issue.code !== "invalid_type" && issue.path.length > 0;
    return { ok: false, error: own ? issue.message : COPY.invalid };
  }
  // `parsed.data.message` se descarta a propósito (BC4): ni al hilo ni a un log.

  const accessToken = await sessionAccessToken();
  let out: Outcome;
  try {
    out = await prismaService.$transaction((tx) => confirmInTx(tx, me.id), { timeout: 15_000, maxWait: 5_000 });
  } catch (e) {
    if (e instanceof PortalErasureRefused) {
      logger.info("portal.erasure.refused", { userId: me.id, reason: e.reason });
      return { ok: false, error: e.copy };
    }
    if (isLiveKeyConflict(e)) {
      logger.info("portal.erasure.live_conflict", { userId: me.id });
      out = { kind: "already", requestId: "" };
    } else if (isBusy(e)) {
      logger.warn("portal.erasure.busy", { userId: me.id });
      return { ok: false, error: ERASURE_COPY.busy };
    } else {
      throw e;
    }
  }
  if (out.kind === "requested") logger.info("privacy.erasure.confirmed", { requestId: out.requestId, via: "PORTAL_SESSION" });
  else if (out.promoted) logger.info("privacy.erasure.confirmed", { requestId: out.requestId, via: "PORTAL_SESSION", promoted: true });
  else logger.info("portal.erasure.already", { userId: me.id, ...(out.requestId ? { requestId: out.requestId } : {}) });

  // La baja de BC4 (portal_self). «Ya está dada de baja» = el otro envío simultáneo ganó el lock: mismo resultado.
  const arch = await archivePatientAccount(me.id);
  if (!arch.ok && arch.error !== PORTAL_ACCOUNT_COPY.alreadyArchived) {
    logger.warn("portal.erasure.archive_refused", { userId: me.id });
    return arch;
  }
  if (arch.ok && accessToken) await revokeAllSessions(accessToken);
  if (out.kind === "requested") await notifyPlatformInbox(me.id, out);
  return { ok: true, data: { status: "archived", erasure: out.kind } };
}

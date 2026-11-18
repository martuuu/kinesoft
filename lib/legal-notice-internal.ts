import "server-only";
/**
 * CF6c · LEG-NOTICE (W2b) · núcleo del aviso de 15 días de los legales nuevos (§36 Anexo C §C.4: C-LEG3, L4 y L5).
 * Server-only, canal service (`prismaService`): cruza todos los consultorios y escribe `PlatformAuditEvent` (SERVICE_ONLY).
 * Lo llama SOLO `lib/platform-legal.ts` (después de `requirePlatformAdmin("legal.notice")` y el zod): este módulo no es
 * un endpoint (`"use server"`) y no tiene barrera propia; recibe el actor ya resuelto.
 *
 * Por qué vive acá y no en `lib/platform-legal.ts` (P0C-17): las lecturas de los destinatarios tocan
 * `PatientUserProfile`, que es del paciente. `lib/platform-*` no lee datos del paciente (`platform-admin-guard`); este
 * módulo lee solo `userId`, el email de la cuenta (a quién mandar) y la audiencia, y devuelve conteos.
 *
 * C-LEG3 (literal): «`sendLegalNoticeBatch`, clave `legal.notice`, high, 60 cada 10 min.
 * - Exige `status = "announced"` y `version >= hoy(AR) + 15 días` en el primer envío.
 * - Destinatarios, una vez por persona: equipo (membresía aceptada, sin suspender ni archivar, usuario habilitado,
 *   consultorio no dado de baja) y pacientes con cuenta (`termsAcceptedAt` no nulo, cuenta habilitada, sin membresías).
 * - Por tanda de 40: reserva con `auditPlatformGlobalInTx` `platform.legal.notice.sent` e `idempotencyKey`; con `inserted:
 *   false` se saltea. Después `sendEmail` con `kind: "legal_update_notice"`, `entity: "LegalNotice"`, `entityId:
 *   "<versión>:<userId>"`.
 * - Devuelve `{ sent, failed, remaining }`. Con `remaining = 0` escribe `platform.legal.notice.completed`.
 * - `retryLegalNoticeFailed` reenvía a los reservados sin `EmailLog` en `sent`, con tope de 3.»
 * L4 (literal): «Aviso sin migración. Reserva por persona en `PlatformAuditEvent` con `idempotencyKey =
 * legal-notice:<versión>:<userId>`; la entrega se lee de `EmailLog`.»
 * L5: la acción no avisa si la vigencia < hoy + 15 días (primera de las tres capas; las otras son `[CF6-LEG-K1..3]` y
 * `pre.LEG.notice`, que lee el `completed` que escribe este módulo).
 *
 * Decisiones de esta sesión (el contrato no las fija; LEG-NOTICE-D1..D6 en `wip-20/cf6c-hallazgos.md`):
 *  - D1 «Equipo» = toda membresía con `acceptedAt`, sin `disabledAt` ni `archivedAt`, de un usuario sin `disabledAt` ni
 *    `archivedAt`, en un consultorio con `status <> CLOSED` («dado de baja» = CLOSED, `platform-tenant-lifecycle.ts`; un
 *    consultorio SUSPENDIDO sigue con su equipo y recibe). «Cuenta habilitada» del paciente = `UserProfile` sin
 *    `disabledAt` ni `archivedAt` y `PatientUserProfile` sin `archivedAt`. «Sin membresías» era literal (ninguna fila de
 *    `Membership`); desde INT-W3 es «sin membresías HABILITADAS» (LEG-NOTICE-H2, ver `RECIPIENTS`).
 *  - D2 La reserva lleva `targetUserId` = la cuenta, `entity "LegalNotice"`, `entityId "<versión>:<userId>"` y payload
 *    `{ version, audience }` (enums; `platformPayload` suma `platform`). El ACTOR es siempre el superadmin (P0C-10 c:
 *    ningún `auditPlatform*InTx` lleva al paciente como actor; su email quedaría como foto en una tabla solo inserción).
 *  - D3 `completed`: `payload: { version }` en el PRIMER nivel (LEG-K-H2: `legNoticeCheck` filtra por
 *    `payload->>'version'`), con `idempotencyKey = legal-notice-completed:<versión>` (dos pestañas que terminan a la vez
 *    escriben uno). Se escribe DESPUÉS de mandar la última tanda: su fecha es la del aviso completo, la que cuenta el gate.
 *    `remaining` cuenta personas sin reserva. Desde INT-W3 (LEG-NOTICE-D3, ver `writeCompleted`) además hacen falta 0
 *    fallidos pendientes de reintento: un mail fallido SÍ frena el `completed` hasta que se entregue o agote reenvíos.
 *  - D4 «Tope de 3» = hasta 3 REENVÍOS por persona (1 envío + 3 reintentos). Cada reenvío reserva su propia fila
 *    `platform.legal.notice.retried` con `idempotencyKey = legal-notice-retry:<versión>:<userId>:<n>`: dos pestañas que
 *    reintentan a la vez calculan el mismo `n` y la segunda ve `inserted: false` (un mail por intento, no dos).
 *  - D5 El reintento solo toca reservas (o reenvíos) de hace más de `LEGAL_NOTICE_RETRY_AFTER_MIN` minutos: una reserva
 *    recién hecha puede tener su mail en vuelo en otra pestaña; reenviarla ya sería el doble mail que L4 evita. La tanda
 *    de 40 tarda segundos; 10 min es margen de sobra.
 *  - D6 La pantalla manda la versión que vio (`expectedVersion`): si un deploy cambió `LEGAL_NEXT` entre medio, no se
 *    manda un aviso de otra versión (`stale_version`).
 *
 * Concurrencia: la reserva va en UNA tx corta por tanda (40 INSERT ... ON CONFLICT DO NOTHING de `auditPlatformGlobalInTx`)
 * y los mails salen DESPUÉS del commit, fuera de la tx (un mail no se des-manda con un rollback). Dos pestañas que leen
 * las mismas 40: la segunda espera el commit de la primera en el índice único y ve `inserted: false` en cada una. Si el
 * proceso muere entre la reserva y el mail, la persona queda reservada sin `EmailLog` en `sent` y la toma el reintento.
 *
 * Sin PHI en logs ni registros: ids, la versión, la audiencia y conteos. El email solo va a `sendEmail` (que guarda el
 * hash y la versión enmascarada en `EmailLog`).
 */
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { auditPlatformGlobalInTx, type PlatformActorRef } from "@/lib/audit";
import { sendEmail } from "@/lib/email";
import "@/lib/email/log";
import { legalUpdateNoticeEmail, legalNoticeDateLabel, type LegalNoticeAudience } from "@/lib/email/templates-legal";
import { LEGAL_NOTICE_MIN_DAYS, PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { toARDateKey } from "@/lib/datetime-ar";
import { addDays } from "@/lib/availability/day";

/** Personas por tanda (C-LEG3). */
export const LEGAL_NOTICE_BATCH = 40;
/** Reenvíos máximos por persona (C-LEG3 «tope de 3»; D4). */
export const LEGAL_NOTICE_MAX_RETRIES = 3;
/** Minutos desde la reserva (o el último reenvío) antes de reintentar (D5). */
export const LEGAL_NOTICE_RETRY_AFTER_MIN = 10;

const SENT = "platform.legal.notice.sent";
const RETRIED = "platform.legal.notice.retried";
const COMPLETED = "platform.legal.notice.completed";
const ENTITY = "LegalNotice";
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type LegalNoticeNext = { version: string; status: "draft" | "announced" } | null;
export type LegalNoticeCounts = { sent: number; failed: number; remaining: number };
export type LegalNoticeRefusal = "not_announced" | "stale_version" | "too_soon";
export type LegalNoticeCoreResult =
  | { ok: true; data: LegalNoticeCounts }
  | { ok: false; code: LegalNoticeRefusal; error: string };

export type LegalNoticeRunInput = {
  /** El superadmin (lo resolvió `requirePlatformAdmin`). Nunca el paciente (P0C-10 c). */
  actor: PlatformActorRef;
  /** `LEGAL_NEXT` del repo (la action) o la versión anunciada que inyecta el test. */
  next: LegalNoticeNext;
  /** La versión que vio la pantalla (D6). */
  expectedVersion: string;
  /** Hoy en AR (`YYYY-MM-DD`); por defecto, el reloj. Solo el test lo inyecta (simular la vigencia). */
  today?: string;
};

/** L4: la clave de la reserva por persona. */
export function legalNoticeKey(version: string, userId: string): string {
  return `legal-notice:${version}:${userId}`;
}

function legalNoticeEntityId(version: string, userId: string): string {
  return `${version}:${userId}`;
}

/** Copy de los rechazos (los muestra Plataforma › Legales tal cual). */
export function legalNoticeRefusalCopy(code: LegalNoticeRefusal, version?: string): string {
  switch (code) {
    case "not_announced":
      return "El aviso se manda cuando la versión nueva está anunciada (push de publicación, con el OK del abogado). Hoy está en borrador.";
    case "stale_version":
      return "La versión de los legales cambió mientras tenías la pantalla abierta: recargá la página antes de mandar el aviso.";
    case "too_soon":
      return `La versión nueva entra en vigencia el ${version ? legalNoticeDateLabel(version) : "día indicado"}: el aviso tiene que salir al menos ${LEGAL_NOTICE_MIN_DAYS} días antes. Mové la fecha de vigencia antes de mandarlo.`;
  }
}

function refuse(code: LegalNoticeRefusal, version?: string): LegalNoticeCoreResult {
  return { ok: false, code, error: legalNoticeRefusalCopy(code, version) };
}

/** Lo común a la tanda y al reintento: anunciada, la misma versión que vio la pantalla y con forma de fecha. */
function announcedVersion(p: LegalNoticeRunInput): { version: string } | { refusal: LegalNoticeCoreResult } {
  const next = p.next;
  if (!next || next.status !== "announced" || !KEY_RE.test(next.version)) return { refusal: refuse("not_announced") };
  if (next.version !== p.expectedVersion) return { refusal: refuse("stale_version") };
  return { version: next.version };
}

/**
 * Destinatarios de C-LEG3 (D1), una fila por persona: el equipo primero (quien es equipo y paciente recibe el del
 * equipo) y los pacientes con cuenta y sin membresías HABILITADAS. Las dos ramas son disjuntas (`NOT EXISTS` de `team`).
 *
 * CF6c INT-W3 (LEG-NOTICE-H2, default reversible que recomendó INT-W2; lo confirma Martin/ZA): la rama `patient` excluía
 * a quien tuviera CUALQUIER fila en `Membership` («sin membresías», leído literal). Así, un paciente con cuenta y una
 * invitación sin aceptar, una membresía suspendida o archivada, o en un consultorio CLOSED, se quedaba SIN aviso, aunque
 * el gate del portal (LEG-GATE) igual le iba a pedir la re-aceptación: no le llegaban los 15 días. Ahora queda afuera
 * solo quien ya recibe el del equipo. Para volver al literal: `NOT EXISTS (SELECT 1 FROM "Membership" m WHERE
 * m."userId" = p."userId")` y la expectativa de `pausedStaff` en `[CF6-LEG-N5]`.
 */
const RECIPIENTS = Prisma.sql`
  WITH team AS (
    SELECT DISTINCT m."userId"
      FROM "Membership" m
      JOIN "UserProfile" u ON u.id = m."userId"
      JOIN "Tenant" t ON t.id = m."tenantId"
     WHERE m."acceptedAt" IS NOT NULL AND m."disabledAt" IS NULL AND m."archivedAt" IS NULL
       AND u."disabledAt" IS NULL AND u."archivedAt" IS NULL
       AND t.status <> 'CLOSED'
  ), patient AS (
    SELECT p."userId"
      FROM "PatientUserProfile" p
      JOIN "UserProfile" u ON u.id = p."userId"
     WHERE p."termsAcceptedAt" IS NOT NULL AND p."archivedAt" IS NULL
       AND u."disabledAt" IS NULL AND u."archivedAt" IS NULL
       AND NOT EXISTS (SELECT 1 FROM team WHERE team."userId" = p."userId")
  ), recipient AS (
    SELECT "userId", 'team'::text AS audience FROM team
    UNION ALL
    SELECT "userId", 'patient'::text AS audience FROM patient
  )`;

type Recipient = { userId: string; audience: LegalNoticeAudience; email: string };

/** Las próximas `limit` personas sin reserva de `version` y cuántas quedan sin reserva en total. */
async function pendingRecipients(version: string, limit: number): Promise<{ batch: Recipient[]; pending: number }> {
  const rows = await prismaService.$queryRaw<(Recipient & { pending: bigint })[]>`
    ${RECIPIENTS}
    SELECT r."userId", r.audience, u.email, count(*) OVER () AS pending
      FROM recipient r
      JOIN "UserProfile" u ON u.id = r."userId"
     WHERE NOT EXISTS (
       SELECT 1 FROM "PlatformAuditEvent" e WHERE e."idempotencyKey" = 'legal-notice:' || ${version}::text || ':' || r."userId"
     )
     ORDER BY r."userId"
     LIMIT ${limit}`;
  return {
    batch: rows.map(({ userId, audience, email }) => ({ userId, audience, email })),
    pending: rows.length ? Number(rows[0].pending) : 0,
  };
}

async function countPending(version: string): Promise<number> {
  return (await pendingRecipients(version, 1)).pending;
}

/** ¿Ya hubo un envío de esta versión? (el «primer envío» de C-LEG3 es el que no encuentra ninguna reserva). */
async function hasReservations(version: string): Promise<boolean> {
  const [r] = await prismaService.$queryRaw<{ any: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "PlatformAuditEvent" WHERE action = ${SENT} AND entity = ${ENTITY} AND payload->>'version' = ${version}
    ) AS "any"`;
  return Boolean(r?.any);
}

function noticeUrls(): { termsUrl: string; privacyUrl: string } {
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  return { termsUrl: `${base}${TERMS_PATH}/proxima`, privacyUrl: `${base}${PRIVACY_PATH}/proxima` };
}

/** Manda el mail a cada persona ya reservada (fuera de toda tx). `sendEmail` no tira. */
async function deliver(version: string, actor: PlatformActorRef, people: readonly Recipient[]): Promise<{ sent: number; failed: number }> {
  const urls = noticeUrls();
  let sent = 0;
  let failed = 0;
  for (const r of people) {
    const res = await sendEmail({
      ...legalUpdateNoticeEmail({ version, audience: r.audience, ...urls }),
      kind: "legal_update_notice",
      to: r.email,
      tenantId: null,
      entity: ENTITY,
      entityId: legalNoticeEntityId(version, r.userId),
      actorId: actor.userId,
    });
    if (res.ok) sent += 1;
    else failed += 1;
  }
  return { sent, failed };
}

/**
 * Una tanda del aviso (C-LEG3). La llama `sendLegalNoticeBatch` (lib/platform-legal.ts) con `LEGAL_NEXT`; el test, con
 * la versión anunciada por parámetro.
 */
export async function runLegalNoticeBatch(p: LegalNoticeRunInput): Promise<LegalNoticeCoreResult> {
  const v = announcedVersion(p);
  if ("refusal" in v) return v.refusal;
  const { version } = v;

  // L5, primera capa: en el PRIMER envío la vigencia tiene que estar a ≥ 15 días (hoy en AR). Las tandas siguientes no
  // se re-chequean: un aviso grande que cruza la medianoche no puede quedar cortado a la mitad.
  if (!(await hasReservations(version))) {
    const today = p.today ?? toARDateKey(new Date());
    if (version < addDays(today, LEGAL_NOTICE_MIN_DAYS)) return refuse("too_soon", version);
  }

  const { batch } = await pendingRecipients(version, LEGAL_NOTICE_BATCH);
  const reserved: Recipient[] = [];
  if (batch.length) {
    await prismaService.$transaction(
      async (tx) => {
        for (const r of batch) {
          const w = await auditPlatformGlobalInTx(tx, {
            actor: p.actor,
            action: SENT,
            entity: ENTITY,
            entityId: legalNoticeEntityId(version, r.userId),
            targetUserId: r.userId,
            payload: { version, audience: r.audience },
            idempotencyKey: legalNoticeKey(version, r.userId),
          });
          // Otra pestaña la reservó primero (y le manda ella): se saltea.
          if (w.inserted) reserved.push(r);
        }
      },
      { timeout: 30_000 }
    );
  }

  const { sent, failed } = await deliver(version, p.actor, reserved);
  const remaining = await countPending(version);
  if (remaining === 0 && (await retryCandidates(version)).length === 0) await writeCompleted(version, p.actor);
  logger.info("legal.notice.batch", { version, reserved: reserved.length, skipped: batch.length - reserved.length, sent, failed, remaining });
  return { ok: true, data: { sent, failed, remaining } };
}

/**
 * `platform.legal.notice.completed` (la fecha que el push B copia a `LEGAL_HISTORY.noticeCompletedOn` y desde la que
 * `pre.LEG.notice` cuenta los 15 días). Clave por versión: si dos pestañas terminan a la vez, queda uno.
 *
 * CF6c INT-W3 (LEG-NOTICE-D3, default reversible que recomendó INT-W2; lo confirma Martin/ZA): se escribe solo con
 * `remaining = 0` (nadie sin reserva) Y 0 fallidos pendientes de reintento (`retryCandidates` vacío: sin mails sin
 * entregar que todavía tengan reenvíos, incluidos los que esperan sus 10 min o están en vuelo en otra pestaña). Antes
 * bastaba `remaining = 0`: una persona cuyo mail falló y salía por el reintento días después recibía el aviso con menos
 * de 15 días hasta la vigencia, y el `completed` ya contaba desde antes. Por eso lo escribe también el reintento que deja
 * todo entregado (o con los reenvíos agotados). Para volver al literal: sacar la condición de `retryCandidates` en
 * `runLegalNoticeBatch` y la llamada de `runLegalNoticeRetry`; `[CF6-LEG-N4]` afirma este orden.
 */
async function writeCompleted(version: string, actor: PlatformActorRef): Promise<void> {
  await prismaService.$transaction((tx) =>
    auditPlatformGlobalInTx(tx, {
      actor,
      action: COMPLETED,
      entity: ENTITY,
      entityId: version,
      payload: { version },
      idempotencyKey: `legal-notice-completed:${version}`,
    })
  );
}

type RetryRow = Recipient & { tries: number; due: boolean };

/**
 * Reservados de `version` sin `EmailLog` en `sent`, que siguen siendo destinatarios y con menos de
 * `LEGAL_NOTICE_MAX_RETRIES` reenvíos. `due` = la reserva y el último reenvío tienen más de `RETRY_AFTER_MIN` minutos.
 */
async function retryCandidates(version: string): Promise<RetryRow[]> {
  const rows = await prismaService.$queryRaw<(Recipient & { tries: number; due: boolean })[]>`
    ${RECIPIENTS},
    res AS (
      SELECT e."targetUserId" AS "userId", min(e."createdAt") AS at
        FROM "PlatformAuditEvent" e
       WHERE e.action = ${SENT} AND e.entity = ${ENTITY} AND e.payload->>'version' = ${version}
       GROUP BY 1
    ), tries AS (
      SELECT e."targetUserId" AS "userId", count(*)::int AS n, max(e."createdAt") AS last
        FROM "PlatformAuditEvent" e
       WHERE e.action = ${RETRIED} AND e.entity = ${ENTITY} AND e.payload->>'version' = ${version}
       GROUP BY 1
    )
    SELECT r."userId", r.audience, u.email, coalesce(t.n, 0) AS tries,
           (greatest(res.at, t.last) < (now() AT TIME ZONE 'UTC') - make_interval(mins => ${LEGAL_NOTICE_RETRY_AFTER_MIN}::int)) AS due
      FROM res
      JOIN recipient r ON r."userId" = res."userId"
      JOIN "UserProfile" u ON u.id = r."userId"
      LEFT JOIN tries t ON t."userId" = res."userId"
     WHERE coalesce(t.n, 0) < ${LEGAL_NOTICE_MAX_RETRIES}
       AND NOT EXISTS (
         SELECT 1 FROM "EmailLog" l
          WHERE l.entity = ${ENTITY} AND l."entityId" = ${version}::text || ':' || r."userId"
            AND l.kind = 'legal_update_notice' AND l.status = 'sent'
       )
     ORDER BY r."userId"`;
  return rows.map((r) => ({ ...r, tries: Number(r.tries) }));
}

/**
 * C-LEG3 «`retryLegalNoticeFailed` reenvía a los reservados sin `EmailLog` en `sent`, con tope de 3». Tandas de 40.
 * `remaining` = cuántos siguen sin entrega y con reenvíos disponibles (también los que todavía no cumplieron los 10 min).
 */
export async function runLegalNoticeRetry(p: LegalNoticeRunInput): Promise<LegalNoticeCoreResult> {
  const v = announcedVersion(p);
  if ("refusal" in v) return v.refusal;
  const { version } = v;

  const due = (await retryCandidates(version)).filter((r) => r.due).slice(0, LEGAL_NOTICE_BATCH);
  const reserved: Recipient[] = [];
  if (due.length) {
    await prismaService.$transaction(
      async (tx) => {
        for (const r of due) {
          const attempt = r.tries + 1;
          const w = await auditPlatformGlobalInTx(tx, {
            actor: p.actor,
            action: RETRIED,
            entity: ENTITY,
            entityId: legalNoticeEntityId(version, r.userId),
            targetUserId: r.userId,
            payload: { version, audience: r.audience, attempt },
            idempotencyKey: `legal-notice-retry:${version}:${r.userId}:${attempt}`,
          });
          if (w.inserted) reserved.push({ userId: r.userId, audience: r.audience, email: r.email });
        }
      },
      { timeout: 30_000 }
    );
  }

  const { sent, failed } = await deliver(version, p.actor, reserved);
  const remaining = (await retryCandidates(version)).length;
  // LEG-NOTICE-D3: el reintento que deja todo entregado (o agotado) cierra el aviso, si no queda nadie sin reserva.
  if (remaining === 0 && (await countPending(version)) === 0) await writeCompleted(version, p.actor);
  logger.info("legal.notice.retry", { version, reserved: reserved.length, sent, failed, remaining });
  return { ok: true, data: { sent, failed, remaining } };
}

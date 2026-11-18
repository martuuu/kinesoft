import "server-only";
/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG3 / L4 / L5) · `/plataforma/legales`: estado del aviso de 15 días de la
 * versión que viene. LEG-NOTICE-H3: `lib/platform-legal.ts` solo tiene las dos actions que MANDAN (tanda y reintento); la
 * pantalla necesita saber cuántos se reservaron, cuántos se entregaron y si el aviso quedó completo y desde cuándo. Esa
 * fecha (`completedOn`, día AR del evento `platform.legal.notice.completed`) es la que el push B (C-LEG7) copia a
 * `LEGAL_HISTORY.noticeCompletedOn`, y la que mira `pre.LEG.notice` en prod.
 *
 * Seguridad (guard estático `tests/unit/platform-admin-guard.test.ts`): `requirePlatformAdmin("platform.read")` PRIMERO,
 * antes de leer (canal service, BYPASSRLS: es la única barrera). Lee SOLO `PlatformAuditEvent` (las reservas que escribe
 * `lib/legal-notice-internal.ts`, por `action` / `entity` / `payload->>'version'`, el mismo filtro que el núcleo y que
 * `legNoticeCheck`), `EmailLog` (la entrega, por `entity = 'LegalNotice'` y `entityId = "<versión>:<userId>"`) y si la
 * cuenta de cada reserva todavía existe en `UserProfile` (ZA-4, sin leer ninguna columna de la persona). Devuelve
 * conteos y una fecha: ni ids de cuentas, ni emails, ni audiencias por persona. No toca tablas del paciente (P0C-17).
 *
 * No es `"use server"`: la lee la página (server component) y no queda expuesta como endpoint (sin fila en
 * `server-surface-guard`). Sin índice por `action`: es una página de consulta ocasional del superadmin y
 * `PlatformAuditEvent` filtrado por `entity = 'LegalNotice'` es chico (una fila por persona y versión); la entrega usa el
 * índice `(entity, entityId, createdAt)` de `EmailLog` por cada reserva.
 */
import { prismaService } from "@/lib/db";
import { requirePlatformAdmin } from "@/lib/platform-actor";
import { LEGAL_NEXT } from "@/lib/legal";
import { toARDateKey } from "@/lib/datetime-ar";

export type LegalNoticeStatus = {
  /** La versión de la que se cuenta el aviso (`LEGAL_NEXT.version`); `null` sin versión próxima. */
  version: string | null;
  /** El estado de `LEGAL_NEXT` cuando la versión es la del repo; `null` si no hay versión próxima. */
  status: "draft" | "announced" | null;
  /** Personas con su reserva (`platform.legal.notice.sent`): una por persona (L4). */
  reserved: number;
  /**
   * Reservadas con un `EmailLog` `legal_update_notice` en `sent`, o cuya cuenta ya no existe (CF6c ZF1, ZA-4: la supresión
   * borra el `EmailLog` de la cuenta en el paso 11 de C-SUP4 y la reserva, solo inserción, queda).
   */
  delivered: number;
  /** Reservadas sin entrega todavía: las toma «Reintentar los fallidos» (incluye un mail en vuelo). */
  failedPending: number;
  /** Fecha AR (`YYYY-MM-DD`) del `platform.legal.notice.completed` de la versión; `null` si no terminó. */
  completedOn: string | null;
};

const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SENT = "platform.legal.notice.sent";
const COMPLETED = "platform.legal.notice.completed";
const ENTITY = "LegalNotice";

/**
 * Estado del aviso. Sin argumento: la versión del repo (`LEGAL_NEXT`), que es lo que muestra la página. El argumento
 * existe para el test de integración (una versión que ninguna otra suite escribe); no es un endpoint, así que no lo
 * manda un cliente.
 */
export async function getLegalNoticeStatus(version: string | null = LEGAL_NEXT?.version ?? null): Promise<LegalNoticeStatus> {
  await requirePlatformAdmin("platform.read");
  const status = LEGAL_NEXT && version === LEGAL_NEXT.version ? LEGAL_NEXT.status : null;
  if (!version) return { version: null, status: null, reserved: 0, delivered: 0, failedPending: 0, completedOn: null };
  if (!KEY_RE.test(version)) throw new Error("getLegalNoticeStatus: versión mal formada");

  // CF6c ZF1 (ZA-4): una reserva cuya cuenta ya no existe (suprimida) cuenta como entregada. Antes daba +1 «sin entrega»
  // fantasma por cada supresión: el paso 11 de C-SUP4 borra el `EmailLog` del aviso (tenantId NULL, mismo `toHash`) y la
  // reserva queda (`PlatformAuditEvent` es solo inserción). `retryCandidates` ya las ignoraba (JOIN a `UserProfile`): ahora
  // la pantalla y el reintento cuentan lo mismo. Solo se mira si la cuenta EXISTE (ni email ni nada de la persona).
  const [row] = await prismaService.$queryRaw<{ reserved: number; delivered: number; completedAt: Date | null }[]>`
    WITH res AS (
      SELECT e."entityId", e."targetUserId"
        FROM "PlatformAuditEvent" e
       WHERE e.action = ${SENT} AND e.entity = ${ENTITY} AND e.payload->>'version' = ${version}
    )
    SELECT
      (SELECT count(*) FROM res)::int AS reserved,
      (SELECT count(*) FROM res
        WHERE EXISTS (
          SELECT 1 FROM "EmailLog" l
           WHERE l.entity = ${ENTITY} AND l."entityId" = res."entityId"
             AND l.kind = 'legal_update_notice' AND l.status = 'sent'
        )
           OR NOT EXISTS (SELECT 1 FROM "UserProfile" u WHERE u.id = res."targetUserId"))::int AS delivered,
      (SELECT min(c."createdAt") FROM "PlatformAuditEvent" c
        WHERE c.action = ${COMPLETED} AND c.entity = ${ENTITY} AND c.payload->>'version' = ${version}) AS "completedAt"`;

  const reserved = Number(row?.reserved ?? 0);
  const delivered = Number(row?.delivered ?? 0);
  return {
    version,
    status,
    reserved,
    delivered,
    failedPending: Math.max(0, reserved - delivered),
    completedOn: row?.completedAt ? toARDateKey(row.completedAt) : null,
  };
}

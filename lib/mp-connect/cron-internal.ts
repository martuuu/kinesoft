import "server-only";
import { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { mpConnectMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { auditInTx } from "@/lib/audit";
import { SecretBoxError } from "@/lib/secret-box";
import { expirePreferencesBestEffort, refreshAccountToken, type MpAccountRef } from "@/lib/mp-connect/account-client";
import { markAccountReauthRequired } from "@/lib/mp-connect/accounts-internal";
import { notifyMpReauth } from "@/lib/mp-connect/reauth-notify-internal";
import { retryPendingDuplicateRefunds, retryPendingPatientRefunds } from "@/lib/online-charge-refund-internal";
import { ONLINE_PAYMENTS_AUDIT } from "@/lib/online-payments-types";

/**
 * [TP-2h] Etapa `mp_connect` del cron diario (C-TP13, plan §25.4). La corre `runDaily` (lib/cron-jobs-internal.ts)
 * después de `health_digest`; superficie SIN Actor que cruza consultorios → `prismaService` con `tenantId` a mano en
 * cada escritura (AGENTS §4; `MpAccount`/`MpCredential` solo se escriben por el canal service, ADR-026).
 *
 * Qué hace, en este orden:
 *   1. **Refresh** (solo con el modo ≠ off): las credenciales de cuentas ACTIVE con el access token a menos de 30 días
 *      de vencer (MP lo da por 180 días con refresh ROTATIVO: el refresh viejo deja de servir apenas se usa). CF4 MPR:
 *      delega en `refreshAccountToken` (account-client), el MISMO camino que los requests, serializado por cuenta con el
 *      advisory lock `kinesoft:mpref:` y doble chequeo. Antes el cron tenía su propio canje: leía `version` fuera de
 *      todo lock, y si un request refrescaba a la vez, el cron recibía `invalid_grant` por esa rotación y podía marcar
 *      REAUTH y mandar un «Reconectá tu Mercado Pago» FALSO. Ahora `invalid_grant` adentro del lock es una revocación
 *      real → REAUTH_REQUIRED + audit `mpAccount.reauth_required` (actor nulo) + aviso, UNA vez: el aviso sale solo si
 *      `marked` (ESTA corrida la marcó).
 *   2. **Vencidos**: cobros ACTIVE con `expiresAt` hace más de 5 min → EXPIRED (los 5 min cubren un pago aprobado en
 *      el último segundo cuyo webhook todavía no llegó: igual entraría, el guard deja pasar EXPIRED → PAID, pero así el
 *      staff no ve «Vencido» y enseguida «Pagado»). Y cobros ACTIVE (links y, desde TP-ZF1, también TURNERO) de turnos
 *      CANCELLED/NO_SHOW → CANCELLED (`booking_cancelled`) + vencer su preferencia en MP (best effort, después del
 *      commit). Red de seguridad: cancelar / ausente desde la agenda y la Sala ya los anula en su tx (TP-ZF1 M3); esto
 *      cubre los caminos que no (cancelación masiva de un plan, `cancelBookingsInTx`).
 *   2b. **Reintegros de duplicados pendientes** (CF5 MPW, D-CF5-8): los que el webhook no llegó a hacer (presupuesto de
 *      5 s, MP caído, cuenta a reconectar) se reintentan con la MISMA clave de idempotencia (MP no devuelve dos veces),
 *      dentro de lo que quede del presupuesto. Antes de la purga: necesita la credencial.
 *   2c. **Reintegros del paciente** (PP CXL, C-PP-M2): los que pidió el portal al cancelar en plazo y no cerraron
 *      (`requested` de más de 15 min o `failed` reintentable, hasta 7 días) se vuelven a pedir con la MISMA clave; los
 *      agotados avisan «Reintegro sin hacer» al dueño de la cuenta. Corre también con el modo off: el agotamiento (y su
 *      aviso) no necesita a Mercado Pago, solo el POST, que con el modo off no sale.
 *   3. **Purga**: credenciales con `purgeAfter` pasado (desconectar = +7 días), de cuentas no ACTIVE y sin cobros
 *      vivos (ACTIVE/AUTHORIZED: un pago en proceso todavía necesita el token para volver a pedirlo). Va DESPUÉS de los
 *      vencidos a propósito (el contrato los lista al revés): así un cobro vencido hoy no deja la credencial para
 *      mañana y dos corridas seguidas hacen lo mismo que una.
 *
 * Contrato del cron (BO5-A): **idempotente** (todo es «llevar a un estado»: la segunda corrida no encuentra nada),
 * **acotado** (`take` por paso y presupuesto de tiempo → `truncated`, sigue mañana) y **nunca tira** por una cuenta: se
 * cuenta en `errors` y se sigue. Nunca loguea tokens ni sobres: solo ids, conteos y el código de error.
 */
export type MpConnectCronResult = {
  refreshed: number;
  reauth: number;
  purged: number;
  expired: number;
  linksCancelled: number;
  errors: number;
  truncated: boolean;
};

const DAY_MS = 86_400_000;
/** Refrescar con menos de 30 días: holgura de sobra si el cron falla varios días seguidos. */
export const MP_REFRESH_WINDOW_MS = 30 * DAY_MS;
/** Gracia antes de marcar EXPIRED (ver arriba). */
export const MP_EXPIRE_GRACE_MS = 5 * 60_000;
const REFRESH_TAKE = 50;
const PURGE_TAKE = 200;
const EXPIRE_TAKE = 500;

function errCode(err: unknown): string {
  if (err instanceof SecretBoxError) return `secret_box:${err.code}`;
  if (err instanceof Prisma.PrismaClientKnownRequestError) return `prisma:${err.code}`;
  return err instanceof Error ? err.name : "unknown";
}

type DueCredential = {
  id: string;
  tenantId: string;
  mpAccountId: string;
  mpAccount: MpAccountRef & { practitionerId: string | null };
};

/**
 * `invalid_grant` → REAUTH_REQUIRED con CAS. Devuelve true solo si ESTA corrida la marcó (el aviso y el audit salen
 * una vez). La condición sobre `version` es lo que distingue «el usuario revocó la app en MP» de «perdí la carrera
 * contra otro refresh que ya rotó el token».
 */
export async function markMpAccountReauthRequired(o: {
  tenantId: string;
  accountId: string;
  credentialVersion: number;
  now: Date;
  source: "cron" | "webhook";
}): Promise<boolean> {
  // TP-2i: una sola implementación (la de accounts-internal, que también usa `withAccountToken`).
  return (await markAccountReauthRequired(o)).marked;
}

type RefreshOutcome = "refreshed" | "reauth" | "skipped" | "error";

/**
 * CF4 MPR: una cuenta = `refreshAccountToken` (lock + doble chequeo + CAS + REAUTH en account-client). Lo que antes
 * era «perdí la carrera» (`lost`) ahora es `ok` sin refresh (otro guardó primero, o el CAS lo ganó otro escritor): no
 * cuenta. El aviso «Reconectá» SOLO con `marked`: un `reauth` sin marca es una cuenta que ya estaba en REAUTH (otro la
 * marcó y avisó) o un `user_mismatch` (no se escribe nada; se cuenta como error y lo ve el log).
 */
async function refreshOne(c: DueCredential, now: Date): Promise<RefreshOutcome> {
  const r = await refreshAccountToken(c.mpAccount, MP_REFRESH_WINDOW_MS, { source: "cron", now });
  if ("ok" in r) return r.refreshed ? "refreshed" : "skipped";
  if (r.error === "reauth" && r.marked) {
    // CF5 MPX: el aviso vive en la hoja `reauth-notify-internal` (la misma que usa `account-client` cuando un pedido o
    // un webhook marcan la cuenta). Con source "cron" el cliente NO avisa: lo hace el cron acá, una vez, con `marked`.
    await notifyMpReauth({ tenantId: c.tenantId, accountId: c.mpAccountId });
    return "reauth";
  }
  logger.warn("cron.mp_connect.refresh_failed", { accountId: c.mpAccountId, error: r.error });
  return "error";
}

/**
 * `opts.tenantIds` (extensión aditiva del contrato C-TP13): acota la corrida a esos consultorios. Para los tests de
 * integración, que comparten la base local con otras sesiones: sin esto, un test del cron refrescaría (y marcaría
 * REAUTH, porque el MP falso es por proceso) las cuentas de los fixtures de otro test que corre al mismo tiempo. El
 * cron real (`runDaily`) no lo pasa.
 */
export async function runMpConnectMaintenance(
  now: Date,
  budgetMs = 8_000,
  opts: { tenantIds?: readonly string[] } = {}
): Promise<MpConnectCronResult> {
  const scope = opts.tenantIds ? { tenantId: { in: [...opts.tenantIds] } } : {};
  const out: MpConnectCronResult = { refreshed: 0, reauth: 0, purged: 0, expired: 0, linksCancelled: 0, errors: 0, truncated: false };
  // Reloj real (no `now`): el presupuesto es de la ejecución, no del día lógico.
  const deadline = Date.now() + budgetMs;
  const overBudget = () => Date.now() > deadline;
  const mode = mpConnectMode();

  // ── 1. Refresh ──
  if (mode !== "off") {
    const due = await prismaService.mpCredential.findMany({
      where: {
        ...scope,
        accessExpiresAt: { lt: new Date(now.getTime() + MP_REFRESH_WINDOW_MS) },
        purgeAfter: null,
        mpAccount: { status: "ACTIVE" },
      },
      orderBy: [{ accessExpiresAt: "asc" }, { id: "asc" }],
      take: REFRESH_TAKE,
      select: {
        id: true,
        tenantId: true,
        mpAccountId: true,
        mpAccount: { select: { id: true, tenantId: true, kind: true, status: true, mpUserId: true, webhookRef: true, practitionerId: true } },
      },
    });
    if (due.length === REFRESH_TAKE) out.truncated = true;
    for (const c of due) {
      if (overBudget()) {
        out.truncated = true;
        break;
      }
      try {
        const r = await refreshOne(c, now);
        if (r === "refreshed") out.refreshed++;
        else if (r === "reauth") out.reauth++;
        else if (r === "error") out.errors++;
      } catch (err) {
        out.errors++;
        logger.warn("cron.mp_connect.refresh_error", { accountId: c.mpAccountId, error: errCode(err) });
      }
    }
  }

  // ── 2. Vencidos y links de turnos cancelados ──
  if (!overBudget()) {
    try {
      const cutoff = new Date(now.getTime() - MP_EXPIRE_GRACE_MS);
      const stale = await prismaService.onlineCharge.findMany({
        where: { ...scope, status: "ACTIVE", expiresAt: { lt: cutoff } },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: EXPIRE_TAKE,
        select: { id: true },
      });
      if (stale.length === EXPIRE_TAKE) out.truncated = true;
      if (stale.length) {
        // El `where` repite las condiciones: entre el SELECT y el UPDATE un webhook pudo pagarlo.
        const r = await prismaService.onlineCharge.updateMany({
          where: { id: { in: stale.map((s) => s.id) }, status: "ACTIVE", expiresAt: { lt: cutoff } },
          data: { status: "EXPIRED" },
        });
        out.expired = r.count;
      }
    } catch (err) {
      out.errors++;
      logger.warn("cron.mp_connect.expire_failed", { error: errCode(err) });
    }
  } else out.truncated = true;

  if (!overBudget()) {
    try {
      const orphan = await prismaService.onlineCharge.findMany({
        where: { ...scope, origin: { in: ["LINK", "TURNERO"] }, status: "ACTIVE", booking: { status: { in: ["CANCELLED", "NO_SHOW"] } } },
        orderBy: { id: "asc" },
        take: EXPIRE_TAKE,
        select: { id: true, tenantId: true },
      });
      if (orphan.length === EXPIRE_TAKE) out.truncated = true;
      const byTenant = new Map<string, string[]>();
      for (const o of orphan) byTenant.set(o.tenantId, [...(byTenant.get(o.tenantId) ?? []), o.id]);
      for (const [tenantId, chargeIds] of byTenant) {
        const r = await prismaService.onlineCharge.updateMany({
          where: {
            id: { in: chargeIds },
            tenantId,
            origin: { in: ["LINK", "TURNERO"] },
            status: "ACTIVE",
            booking: { status: { in: ["CANCELLED", "NO_SHOW"] } },
          },
          data: { status: "CANCELLED", cancelledAt: now, cancelReason: "booking_cancelled" },
        });
        out.linksCancelled += r.count;
        // Después del commit y best effort: si MP falla, el cobro ya no se acepta igual (guard + consumidor).
        if (r.count && mode !== "off") {
          try {
            await expirePreferencesBestEffort(tenantId, chargeIds);
          } catch (err) {
            logger.warn("cron.mp_connect.expire_preferences_failed", { tenantId, error: errCode(err) });
          }
        }
      }
    } catch (err) {
      out.errors++;
      logger.warn("cron.mp_connect.cancel_links_failed", { error: errCode(err) });
    }
  } else out.truncated = true;

  // ── 2b. Reintegros automáticos de duplicados pendientes (CF5 MPW) ──
  // `MpConnectCronResult` no cambia a propósito (el contrato C-TP13 lo fijan los tests del cron con `toEqual`): lo que
  // no se pudo reintegrar se cuenta en `errors` y el detalle va al log de la etapa.
  if (mode !== "off") {
    if (!overBudget()) {
      try {
        const r = await retryPendingDuplicateRefunds(now, Math.max(0, deadline - Date.now()), opts);
        out.errors += r.failed;
        if (r.retried || r.failed) logger.info("cron.mp_connect.duplicate_refunds", r);
      } catch (err) {
        out.errors++;
        logger.warn("cron.mp_connect.duplicate_refunds_failed", { error: errCode(err) });
      }
    } else out.truncated = true;
  }

  // ── 2c. Reintegros automáticos del paciente (PP CXL, C-PP-M2) ──
  // Mismo criterio que 2b para el resultado: `MpConnectCronResult` no cambia (C-TP13); lo que no salió suma a `errors`.
  if (!overBudget()) {
    try {
      const r = await retryPendingPatientRefunds(now, Math.max(0, deadline - Date.now()), { ...opts, mpEnabled: mode !== "off" });
      out.errors += r.failed;
      if (r.retried || r.failed || r.exhausted) logger.info("cron.mp_connect.patient_refunds", r);
    } catch (err) {
      out.errors++;
      logger.warn("cron.mp_connect.patient_refunds_failed", { error: errCode(err) });
    }
  } else out.truncated = true;

  // ── 3. Purga ── (siempre, también con el modo off: es borrar secretos que ya no se usan)
  if (!overBudget()) {
    try {
      const purgeable = await prismaService.mpCredential.findMany({
        where: {
          ...scope,
          purgeAfter: { lt: now },
          mpAccount: { status: { not: "ACTIVE" }, charges: { none: { status: { in: ["ACTIVE", "AUTHORIZED"] } } } },
        },
        orderBy: [{ purgeAfter: "asc" }, { id: "asc" }],
        take: PURGE_TAKE,
        select: { id: true },
      });
      if (purgeable.length === PURGE_TAKE) out.truncated = true;
      if (purgeable.length) {
        const r = await prismaService.mpCredential.deleteMany({
          where: {
            id: { in: purgeable.map((p) => p.id) },
            purgeAfter: { lt: now },
            mpAccount: { status: { not: "ACTIVE" }, charges: { none: { status: { in: ["ACTIVE", "AUTHORIZED"] } } } },
          },
        });
        out.purged = r.count;
      }
    } catch (err) {
      out.errors++;
      logger.warn("cron.mp_connect.purge_failed", { error: errCode(err) });
    }
  } else out.truncated = true;

  logger.info("cron.mp_connect", { mode, ...out });
  return out;
}

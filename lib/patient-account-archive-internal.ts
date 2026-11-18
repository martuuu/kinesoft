import "server-only";
/**
 * BC4 (ARC-PORT, C-ARC8, D-ARC-12/14/15/17): «Eliminar mi cuenta» del portal ARCHIVA la cuenta del paciente en el acto y
 * solo Plataforma la restaura. Reemplaza el ticket de G3 (PP), que no tocaba nada: la spec del 10-nov (plan §34.8) pide
 * que en la app nada se borre en duro, y una baja que solo abre un ticket dejaba al paciente entrando igual.
 *
 * Canal service (`prismaService`, BYPASSRLS): `UserProfile` no tiene RLS y `PatientUserProfile`/`PatientUserAddress` son
 * SERVICE_ONLY (por el canal app una escritura afecta 0 filas SIN error, W0-REV). La única barrera es el `userId`, que
 * entra como argumento: el portal pasa el de la SESIÓN verificada (`getPortalUser`) y Plataforma el que eligió el
 * superadmin después de `requirePlatformAdmin`. Ningún id de ficha viene del cliente.
 *
 * Archivar (`archivePatientAccount`), en UNA tx y en este orden (C-ARC8 literal):
 *   1. lock por cuenta (`kinesoft:portal-account:<userId>`, el mismo de los domicilios: un «Agregar domicilio» en otra
 *      pestaña espera y después ve la cuenta archivada);
 *   2. si la persona es del EQUIPO de algún consultorio (cualquier Membership) o superadmin → rechazo sin tocar nada
 *      (D-ARC-15: deshabilitar la cuenta le cortaría el acceso a la agenda; AUDIT §5.22, staff ≠ paciente);
 *   3. `UserProfile`: archivedAt + `portal_self` + disabledAt + `portal_account_archived` en el MISMO update
 *      (`UserProfile_archived_check`; `disabledAt` es lo que corta el acceso en cada request y el OTP del portal);
 *   4. `PatientUserProfile.archivedAt`;
 *   5. domicilios VIVOS → archivedAt + `account` (conservan `isPrimary`: el único parcial del principal mira solo vivos y
 *      restaurar la cuenta lo devuelve tal cual); los que el paciente ya había quitado (`user`) no se tocan;
 *   6. cada ficha vinculada → `userId = NULL` + rastro `portalUnlinkedUserId/At` + audit `patient.portal.unlink
 *      { reason: "account_archived", userId }` en su consultorio. La ficha clínica QUEDA (Ley 26.529): no se archiva;
 *   7. los dispositivos push de la cuenta se borran (allowlist C-ARC6 «dispositivos»: un endpoint no es un registro y,
 *      vivo, seguiría recibiendo avisos de una cuenta dada de baja).
 *   Después del commit: ban en Auth (impide renovar el token y loguearse con contraseña o Google), el mail «Diste de
 *   baja tu cuenta» y (en la action del portal) el cierre de la sesión actual. Si Auth o el mail fallan NO se revierte:
 *   `disabledAt` ya corta el acceso en cada request (§G-8) y Plataforma reintenta el ban al restaurar/deshabilitar.
 *
 * Restaurar (`restorePatientAccount`, solo Plataforma, D-ARC-14), en UNA tx: limpia 3-5 (domicilios: solo `account`),
 * re-vincula cada ficha con el rastro de esta cuenta que esté viva, desvinculada y sin otra ficha de la misma cuenta en
 * ese consultorio (el único `Patient_tenantId_userId_key` es total), limpia el rastro de las re-vinculadas, audita
 * `patient.portal.relink { userId }` y, después del commit, desbanea. Las que no se re-vinculan cuentan en `skipped` y
 * conservan su rastro.
 *
 * CF6c (SUP-ARCH, C-SUP10 / ADR-054): `archivePatientAccount(userId, opts?)` gana `opts` para que Plataforma archive la
 * cuenta a pedido del titular (`archivePortalAccount`, `lib/platform-users.ts`) y para que la supresión la archive antes de
 * ejecutar (C-SUP4 paso 4 exige `archivedAt`; S3: «motivo `platform`, sin el mail de baja» = `silent`). Sin `opts` (o con
 * `reason: "portal_self"`) es exactamente lo de BC4. Con `reason: "platform"`:
 *   - acepta una cuenta ya deshabilitada: conserva su `disabledAt` (el CAS compara contra el valor leído bajo el lock) y
 *     pone `disabledReason = 'platform_account_archived'`; restaurarla limpia los dos (es la decisión del superadmin);
 *   - los audits `patient.portal.unlink` llevan al SUPERADMIN como actor y `reason: "account_archived_platform"`;
 *   - el evento de seguridad lleva `via: "platform"`; el mail dice «Dimos de baja tu cuenta a tu pedido» (`silent`: no sale;
 *     el ban sí, porque es lo que impide volver a entrar);
 *   - el `PlatformAuditEvent` `platform.user.portal_archive { unlinked, devices }` va en la MISMA tx por el hook `inTx`
 *     (molde `restorePatientAccount`): el núcleo no tiene la referencia completa del actor (`homeTenantId` sale de su
 *     sesión), así que la arma la action y la escribe `portalArchivePlatformAudit`, que fija acción y payload acá.
 *   P0C-10: `PlatformAuditEvent.actorEmail` es una foto append-only, así que NUNCA puede ir el paciente como actor. Por eso
 *   `reason: "platform"` exige `actorId` distinto de la cuenta y que sea superadmin vigente (se relee en la tx), y exige el
 *   hook: sin él no habría registro de Plataforma. Ese mal uso es un error de programación (tira antes de escribir), no copy.
 *   P0C-11: la cantidad de `pushSubscription.deleteMany` de este archivo NO cambia (×1 en la allowlist C-ARC6).
 *
 * PHI (C-ARC7): logs y audits solo con ids, enums y conteos. El email va solo al mail (destinatario).
 */
import { Prisma } from "@prisma/client";
// Superficie sin Actor (cuenta del paciente / Plataforma): canal service. Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { accountLockKey } from "@/lib/patient-user-profile-internal";
import { auditInTx, auditPlatformGlobalInTx, type PlatformActorRef } from "@/lib/audit";
import { recordUserSecurityEventInTx, type UserSecurityEventKind } from "@/lib/two-factor-internal";
import { authAdmin } from "@/lib/identity/auth-admin";
import { PLATFORM_BAN_DURATION } from "@/lib/platform-health-logic";
import { sendEmail, type EmailKind } from "@/lib/email";
import "@/lib/email/log";
import { compose } from "@/lib/email/templates";
import { BRAND_NAME } from "@/lib/brand";
import { env } from "@/lib/env";
import { ACCOUNT_DELETION_INFO_HREF, PORTAL_ACCOUNT_COPY } from "@/lib/patient-user-profile-types";
import { logger } from "@/lib/logger";
import type { ActionResult } from "@/lib/validation";

type Tx = Prisma.TransactionClient;

/** `UserProfile.disabledReason` de una cuenta archivada desde el portal (texto libre en la base; este es el valor fijo). */
export const PORTAL_ACCOUNT_DISABLED_REASON = "portal_account_archived";
/** CF6c (C-SUP10): `UserProfile.disabledReason` de una cuenta del portal archivada por Plataforma a pedido del titular. */
export const PORTAL_ACCOUNT_PLATFORM_DISABLED_REASON = "platform_account_archived";
/** CF6c (C-SUP10): acción del `PlatformAuditEvent` del archivado desde Plataforma (payload `{ unlinked, devices }`). */
export const PORTAL_ARCHIVE_PLATFORM_ACTION = "platform.user.portal_archive";

/** Copy del rechazo «es del equipo» cuando archiva Plataforma (el del portal dice «desde el portal», que acá no aplica). */
const PLATFORM_STAFF_COPY =
  "Esta cuenta también es del equipo de un consultorio o de Plataforma: no se archiva como cuenta del portal.";

const EVENT_ARCHIVE = "portal.account.archive" satisfies UserSecurityEventKind;
const EVENT_RESTORE = "portal.account.restore" satisfies UserSecurityEventKind;
const MAIL_KIND = "portal_account_archived" satisfies EmailKind;

/** Rechazo de negocio dentro de la tx (revierte todo y vuelve como copy). */
class AccountArchiveRefused extends Error {
  constructor(readonly copy: string) {
    super(copy);
    this.name = "AccountArchiveRefused";
  }
}

async function lockAccountInTx(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${accountLockKey(userId)}, 0))`;
}

/**
 * Mail al paciente: sin PHI (ni consultorios, ni fichas). El link lleva a cómo recuperarla (`/privacidad`). `via:
 * "platform"` (C-SUP10, P0C-14: vive acá, no en `templates-portal.ts`) es la baja que hizo Plataforma a pedido del titular:
 * mismo cuerpo, en primera persona del plural.
 */
function accountArchivedEmail(at: Date, via: ArchiveReason = "portal_self") {
  if (via === "platform") return platformArchivedEmail(at);
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const lead = `Diste de baja tu cuenta del portal de pacientes de ${BRAND_NAME}. Ya no podés ingresar con este email.`;
  return compose({
    subject: `Diste de baja tu cuenta de ${BRAND_NAME}`,
    preheader: lead,
    context: null,
    title: "Diste de baja tu cuenta",
    paragraphs: [
      lead,
      "Tus historias clínicas siguen guardadas en cada consultorio, como lo exige la ley, y los turnos que tenías no se cancelaron: si no vas a ir, avisale al consultorio.",
      "Si fue un error o querés recuperar la cuenta, escribinos desde la página de privacidad.",
      `Fecha: ${at.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short" })} (hora de Argentina).`,
    ],
    ctas: [{ label: "Cómo recuperar la cuenta", url: `${base}${ACCOUNT_DELETION_INFO_HREF}` }],
    footer: [
      `Te llegó este mail porque se dio de baja tu cuenta de ${BRAND_NAME}.`,
      "Si no fuiste vos, escribinos cuanto antes desde la página de privacidad.",
    ],
  });
}

function platformArchivedEmail(at: Date) {
  const base = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const lead = `Dimos de baja tu cuenta a tu pedido. Ya no podés ingresar al portal de pacientes de ${BRAND_NAME} con este email.`;
  return compose({
    subject: `Dimos de baja tu cuenta de ${BRAND_NAME} a tu pedido`,
    preheader: lead,
    context: null,
    title: "Dimos de baja tu cuenta a tu pedido",
    paragraphs: [
      lead,
      "Tus historias clínicas siguen guardadas en cada consultorio, como lo exige la ley, y los turnos que tenías no se cancelaron: si no vas a ir, avisale al consultorio.",
      "Si fue un error o querés recuperar la cuenta, escribinos desde la página de privacidad.",
      `Fecha: ${at.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short" })} (hora de Argentina).`,
    ],
    ctas: [{ label: "Cómo recuperar la cuenta", url: `${base}${ACCOUNT_DELETION_INFO_HREF}` }],
    footer: [
      `Te llegó este mail porque dimos de baja tu cuenta de ${BRAND_NAME} a tu pedido.`,
      "Si no lo pediste vos, escribinos cuanto antes desde la página de privacidad.",
    ],
  });
}

// ─── Archivar ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `UserProfile.archivedReason` que escribe este archivo (`UserProfile_archived_check`). */
export type ArchiveReason = "portal_self" | "platform";

/** Lo que el hook `inTx` recibe: los conteos del archivado (sin PHI), para el `PlatformAuditEvent`. */
export type ArchivePatientAccountOut = { unlinked: number; devices: number };

/** C-SUP10 (literal): `{ reason?: "portal_self" | "platform"; actorId?; silent?; inTx? }`. */
export type ArchivePatientAccountOpts = {
  /** `portal_self` (default) = «Eliminar mi cuenta» del portal; `platform` = Plataforma a pedido del titular. */
  reason?: ArchiveReason;
  /** Con `platform`: el superadmin (obligatorio, distinto de la cuenta). Con `portal_self` solo puede ser la cuenta. */
  actorId?: string | null;
  /** Sin el mail de baja (la supresión, S3: el paciente recibe después el mail del resultado). El ban sale igual. */
  silent?: boolean;
  /** Hook en la MISMA tx, al final (Plataforma escribe su `PlatformAuditEvent` acá: `portalArchivePlatformAudit`). */
  inTx?: (tx: Tx, out: ArchivePatientAccountOut) => Promise<unknown>;
};

/**
 * El hook `inTx` que Plataforma pasa con `reason: "platform"` (C-SUP10): `PlatformAuditEvent`
 * `platform.user.portal_archive { unlinked, devices }` sobre la cuenta, con el superadmin como actor. Lo usan
 * `archivePortalAccount` (SUP-PLAT) y la supresión (S3) con `refOf(actor)`: acción y payload quedan fijos acá.
 */
export function portalArchivePlatformAudit(
  actor: PlatformActorRef,
  userId: string
): (tx: Tx, out: ArchivePatientAccountOut) => Promise<unknown> {
  return (tx, out) =>
    auditPlatformGlobalInTx(tx, {
      actor,
      action: PORTAL_ARCHIVE_PLATFORM_ACTION,
      entity: "UserProfile",
      entityId: userId,
      targetUserId: userId,
      payload: { unlinked: out.unlinked, devices: out.devices },
    });
}

/** P0C-10: el mal uso del núcleo es un error de programación (tira antes de escribir), nunca copy. */
function assertArchiveOpts(userId: string, opts: ArchivePatientAccountOpts): void {
  const reason = opts.reason ?? "portal_self";
  if (reason === "platform") {
    if (!opts.actorId) throw new Error("[account-archive] reason platform sin actorId (el superadmin)");
    if (opts.actorId === userId) throw new Error("[account-archive] reason platform con actorId = la cuenta (P0C-10)");
    if (!opts.inTx) throw new Error("[account-archive] reason platform sin inTx (el PlatformAuditEvent va en la misma tx)");
  } else if (opts.actorId != null && opts.actorId !== userId) {
    throw new Error("[account-archive] reason portal_self con actorId ajeno: el actor es la cuenta");
  }
}

export async function archivePatientAccount(
  userId: string,
  opts: ArchivePatientAccountOpts = {}
): Promise<ActionResult<{ unlinked: number }>> {
  assertArchiveOpts(userId, opts);
  const via: ArchiveReason = opts.reason ?? "portal_self";
  const platform = via === "platform";
  // Quién firma los audits del consultorio y el mail: la cuenta (portal) o el superadmin (Plataforma, nunca el paciente).
  const actorId = platform ? opts.actorId! : userId;
  let out: { email: string; unlinked: number; at: Date };
  try {
    out = await prisma.$transaction(async (tx) => {
      await lockAccountInTx(tx, userId);
      if (platform) {
        // P0C-10: el actor del registro de Plataforma tiene que ser un superadmin vigente (la action ya pasó por
        // `requirePlatformAdmin`; esto cierra el núcleo a cualquier otro llamador).
        const a = await tx.userProfile.findUnique({ where: { id: actorId }, select: { isPlatformAdmin: true, disabledAt: true } });
        if (!a?.isPlatformAdmin || a.disabledAt) throw new Error("[account-archive] reason platform: el actorId no es un superadmin vigente");
      }
      const user = await tx.userProfile.findUnique({
        where: { id: userId },
        select: { email: true, isPlatformAdmin: true, disabledAt: true, archivedAt: true },
      });
      if (!user) throw new AccountArchiveRefused(PORTAL_ACCOUNT_COPY.notFound);
      // D-ARC-15: cualquier membresía (aceptada, pendiente, suspendida o archivada) = es del equipo.
      const staff = user.isPlatformAdmin || (await tx.membership.findFirst({ where: { userId }, select: { id: true } }));
      if (staff) throw new AccountArchiveRefused(platform ? PLATFORM_STAFF_COPY : PORTAL_ACCOUNT_COPY.staff);
      if (user.archivedAt) throw new AccountArchiveRefused(PORTAL_ACCOUNT_COPY.alreadyArchived);
      // Deshabilitada por Plataforma: no llega acá desde el portal (la sesión ya no vale); si llegara, restaurar la
      // cuenta le limpiaría un deshabilitado ajeno. Se rechaza. Desde Plataforma (C-SUP10) se acepta: el superadmin
      // decide, y restaurarla después la habilita.
      if (user.disabledAt && !platform) throw new AccountArchiveRefused(PORTAL_ACCOUNT_COPY.disabled);

      const at = new Date();
      // (3) CAS sobre `archivedAt IS NULL` y el `disabledAt` leído (Plataforma lo conserva): con el lock de la cuenta
      // nada más la archiva, pero deshabilitar/habilitar no toma ese lock; si da 0, nunca se sigue a medias.
      const u = await tx.userProfile.updateMany({
        where: { id: userId, archivedAt: null, disabledAt: platform ? user.disabledAt : null },
        data: platform
          ? {
              archivedAt: at,
              archivedReason: "platform",
              disabledAt: user.disabledAt ?? at,
              disabledReason: PORTAL_ACCOUNT_PLATFORM_DISABLED_REASON,
            }
          : { archivedAt: at, archivedReason: "portal_self", disabledAt: at, disabledReason: PORTAL_ACCOUNT_DISABLED_REASON },
      });
      if (u.count !== 1) throw new AccountArchiveRefused(PORTAL_ACCOUNT_COPY.alreadyArchived);
      // (4) Puede no existir (cuenta que nunca completó el perfil): 0 filas está bien.
      await tx.patientUserProfile.updateMany({ where: { userId, archivedAt: null }, data: { archivedAt: at } });
      // (5) Solo los vivos; `isPrimary` queda como estaba.
      await tx.patientUserAddress.updateMany({
        where: { userId, archivedAt: null },
        data: { archivedAt: at, archivedReason: "account" },
      });
      // (6) Una sentencia: el rastro toma el `userId` viejo de la fila (en un UPDATE el lado derecho ve la fila de
      // antes). `updatedAt` a mano porque el `@updatedAt` de Prisma no corre en SQL crudo.
      const unlinked = await tx.$queryRaw<{ id: string; tenantId: string }[]>`
        UPDATE "Patient"
           SET "portalUnlinkedUserId" = "userId", "portalUnlinkedAt" = ${at}, "userId" = NULL, "updatedAt" = ${at}
         WHERE "userId" = ${userId}
        RETURNING "id", "tenantId"`;
      for (const p of [...unlinked].sort((a, b) => a.tenantId.localeCompare(b.tenantId) || a.id.localeCompare(b.id))) {
        await auditInTx(tx, {
          tenantId: p.tenantId,
          actorId,
          action: "patient.portal.unlink",
          entity: "Patient",
          entityId: p.id,
          payload: { reason: platform ? "account_archived_platform" : "account_archived", userId },
        });
      }
      // (7) Allowlist C-ARC6 (dispositivos): `tests/unit/arc-no-hard-delete.test.ts` la cuenta ×1 en este archivo.
      const push = await tx.pushSubscription.deleteMany({ where: { userId } });
      await recordUserSecurityEventInTx(tx, {
        userId,
        kind: EVENT_ARCHIVE,
        payload: { via, unlinked: unlinked.length, devices: push.count },
      });
      // (8) CF6c (C-SUP10): el `PlatformAuditEvent` de Plataforma, en esta misma tx (si tira, no queda nada).
      if (opts.inTx) await opts.inTx(tx, { unlinked: unlinked.length, devices: push.count });
      return { email: user.email, unlinked: unlinked.length, at };
    });
  } catch (e) {
    if (e instanceof AccountArchiveRefused) {
      logger.info("portal.account.archive_refused", platform ? { userId, via } : { userId });
      return { ok: false, error: e.copy };
    }
    throw e;
  }

  // Después del commit: Auth y mail. Ninguno revierte (ver cabecera).
  const ban = await authAdmin().updateUserById(userId, { banDuration: PLATFORM_BAN_DURATION });
  if (!ban.ok && ban.code !== "not_found") logger.warn("portal.account.ban_failed", { userId, code: ban.code });
  if (!opts.silent) {
    try {
      const r = await sendEmail({
        ...accountArchivedEmail(out.at, via),
        kind: MAIL_KIND,
        to: out.email,
        tenantId: null,
        entity: "UserProfile",
        entityId: userId,
        actorId,
      });
      if (!r.ok) logger.warn("portal.account.archive_mail_not_sent", { userId, transport: r.transport });
    } catch (e) {
      logger.warn("portal.account.archive_mail_failed", { userId, error: e instanceof Error ? e.name : "unknown" });
    }
  }
  logger.info("portal.account.archived", platform ? { userId, unlinked: out.unlinked, via } : { userId, unlinked: out.unlinked });
  return { ok: true, data: { unlinked: out.unlinked } };
}

// ─── Restaurar (solo Plataforma) ───────────────────────────────────────────────────────────────────────────────────

export type RestorePatientAccountOpts = {
  /** Quién restaura (el superadmin), para los audits de re-vínculo. */
  actorId?: string | null;
  /** Hook en la MISMA tx, después de restaurar (Plataforma escribe su `PlatformAuditEvent` acá). */
  inTx?: (tx: Tx, out: { relinked: number; skipped: number }) => Promise<unknown>;
};

export async function restorePatientAccount(
  userId: string,
  opts: RestorePatientAccountOpts = {}
): Promise<ActionResult<{ relinked: number; skipped: number }>> {
  let out: { relinked: number; skipped: number };
  try {
    out = await prisma.$transaction(async (tx) => {
      await lockAccountInTx(tx, userId);
      const u = await tx.userProfile.updateMany({
        where: { id: userId, archivedAt: { not: null } },
        // Los cuatro juntos (`UserProfile_archived_check`): restaurar = volver a habilitar.
        data: { archivedAt: null, archivedReason: null, disabledAt: null, disabledReason: null },
      });
      if (u.count !== 1) throw new AccountArchiveRefused(PORTAL_ACCOUNT_COPY.notArchived);
      await tx.patientUserProfile.updateMany({ where: { userId, archivedAt: { not: null } }, data: { archivedAt: null } });
      // Solo los que se fueron CON la cuenta; los que quitó el paciente (`user`) siguen en sus Archivados.
      await tx.patientUserAddress.updateMany({
        where: { userId, archivedReason: "account" },
        data: { archivedAt: null, archivedReason: null },
      });

      const candidates = await tx.patient.findMany({
        where: { portalUnlinkedUserId: userId, userId: null },
        select: { id: true, tenantId: true, archivedAt: true },
        orderBy: [{ portalUnlinkedAt: "desc" }, { id: "asc" }],
      });
      const linkedTenants = new Set(
        (await tx.patient.findMany({ where: { userId }, select: { tenantId: true } })).map((p) => p.tenantId)
      );
      const relink: { id: string; tenantId: string }[] = [];
      for (const c of candidates) {
        // Ficha archivada (D-ARC-17: no se re-vincula sola) u otra ficha de la cuenta ya vinculada en ese consultorio.
        if (c.archivedAt || linkedTenants.has(c.tenantId)) continue;
        linkedTenants.add(c.tenantId);
        relink.push({ id: c.id, tenantId: c.tenantId });
      }
      if (relink.length) {
        const r = await tx.patient.updateMany({
          where: { id: { in: relink.map((p) => p.id) }, userId: null, archivedAt: null },
          data: { userId, portalUnlinkedUserId: null, portalUnlinkedAt: null },
        });
        // Con el lock de la cuenta, nada más escribe estas fichas por este userId; si no coincide, no se audita a medias.
        if (r.count !== relink.length) throw new AccountArchiveRefused(PORTAL_ACCOUNT_COPY.failed);
        for (const p of relink) {
          await auditInTx(tx, {
            tenantId: p.tenantId,
            actorId: opts.actorId ?? undefined,
            action: "patient.portal.relink",
            entity: "Patient",
            entityId: p.id,
            payload: { userId },
          });
        }
      }
      const result = { relinked: relink.length, skipped: candidates.length - relink.length };
      await recordUserSecurityEventInTx(tx, { userId, kind: EVENT_RESTORE, payload: { via: "platform", ...result } });
      if (opts.inTx) await opts.inTx(tx, result);
      return result;
    });
  } catch (e) {
    if (e instanceof AccountArchiveRefused) return { ok: false, error: e.copy };
    // Un P2002 de `Patient_tenantId_userId_key`: otra ficha se vinculó a la cuenta en el medio. Copy, nunca 500.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      logger.warn("portal.account.restore_conflict", { userId });
      return { ok: false, error: PORTAL_ACCOUNT_COPY.failed };
    }
    throw e;
  }

  const unban = await authAdmin().updateUserById(userId, { banDuration: "none" });
  if (!unban.ok && unban.code !== "not_found") logger.warn("portal.account.unban_failed", { userId, code: unban.code });
  logger.info("portal.account.restored", { userId, ...out });
  return { ok: true, data: out };
}

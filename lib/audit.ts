// `auditSecurityEvent` escribe por el canal service (BYPASSRLS): no depende del GUC ni del modo lectura del consultorio.
import { prismaService } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { getRequestContext } from "@/lib/request-context";
import type { PlatformActorRef, PlatformAuditAction, PlatformAuditWriteResult } from "@/lib/platform-audit-types";

export type { PlatformActorRef, PlatformAuditAction, PlatformAuditWriteResult } from "@/lib/platform-audit-types";

/**
 * Registro de auditoría del consultorio (`AuditEvent`, solo inserción).
 *
 * PL-A (plan §20.5.9, decisión de Martin del 15-oct): no se audita «quién hace qué» al detalle. Queda:
 *   - seguridad y acceso, plata, integridad de HC → `auditInTx`, en la tx del write (el evento existe si y solo si
 *     el write existe);
 *   - lo que no tiene tx de escritura (exports, descarga de adjunto; AUDIT §5.9, PL-D13) → `auditSecurityEvent`;
 *   - Plataforma → `auditPlatformInTx` / `auditPlatformGlobalInTx`.
 * Se borraron las lecturas de PHI (`patient.read*`), el ruido operativo y el `audit()` suelto: escribía por otra
 * conexión y tragaba el error, así que un cambio de plata podía quedar sin rastro y un audit podía sobrevivir a un
 * write revertido. El guard `tests/unit/audit-guard.test.ts` impide que vuelva.
 */
export type AuditParams = {
  tenantId: string;
  actorId?: string;
  action: string;
  entity: string;
  entityId?: string;
  // `null` = «no se sabe» (el portal lo pasa así desde `clientIp`/el header); se guarda como NULL.
  ip?: string | null;
  userAgent?: string | null;
  payload?: Record<string, unknown>;
};

/**
 * BO1-B (C-BO5, plan §19.5): mientras un superadmin está «como soporte» en un
 * consultorio, TODO lo que se audita ahí lleva el id de la sesión de soporte, para
 * que el OWNER (Configuración → «Accesos de soporte») y el visor de Plataforma
 * distingan lo que hizo su equipo de lo que hizo soporte con el mismo `actorId`.
 * Se lee del contexto del request (C-BO3, `lib/request-context.ts`; lo pone la rama
 * de soporte de `buildActor`) en vez de pedírselo a cada caller: son decenas de
 * call sites y uno olvidado sería un hueco en la trazabilidad.
 */
function currentSupportSessionId(): string | null {
  return getRequestContext()?.supportSessionId ?? null;
}

/** El id va DESPUÉS del payload del caller: no se puede pisar ni borrar desde un call site. */
function withSupportSession(payload: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const supportSessionId = currentSupportSessionId();
  if (!supportSessionId) return payload;
  return { ...(payload ?? {}), supportSessionId };
}

function auditData(params: AuditParams) {
  return {
    tenantId: params.tenantId,
    actorId: params.actorId,
    action: params.action,
    entity: params.entity,
    entityId: params.entityId,
    ip: params.ip,
    userAgent: params.userAgent,
    payload: withSupportSession(params.payload) as object | undefined,
  };
}

/**
 * Audit DENTRO de la transacción del caller (Planes P0-Ck, C8).
 *
 * El `audit()` viejo escribía por otra conexión (service, BYPASSRLS) y tragaba
 * errores: si la tx del write se revertía quedaba un audit de algo que nunca
 * pasó, y si commiteaba y el audit fallaba no quedaba rastro (se borró en PL-A). Los writes de Planes (crear, renovar autorización, mover en
 * serie…) auditan acá, en la misma tx: el evento existe si y solo si el write
 * existe. Mismo criterio que ya usaban `tenant-bootstrap.ts` y
 * `cancelBookingsInTx` a mano.
 *
 * NO atrapa errores, a propósito: en Postgres un statement fallido deja la tx
 * abortada, así que tragarlo solo movería el error al próximo statement.
 * Corre con el GUC de `runWithRls`: bajo `kinesoft_app` la policy de
 * AuditEvent exige `tenantId` = tenant de la tx.
 *
 * El payload lleva ids y nombres de campo, nunca PHI (valores clínicos).
 */
export async function auditInTx(tx: Prisma.TransactionClient, params: AuditParams): Promise<void> {
  await tx.auditEvent.create({ data: auditData(params) });
}

/**
 * Acciones que se auditan SIN una tx de escritura propia (PL-A, PL-D13). Allowlist cerrada: todo lo demás va con
 * `auditInTx` en la tx del write o no se audita. Agregar una acción acá es una decisión de seguridad, no un atajo
 * para no abrir la tx.
 */
export const SECURITY_EVENT_ACTIONS = [
  // Descarga de un adjunto (AUDIT §5.9): se registra el INTENTO antes de firmar la URL.
  "patientFile.download",
  // CSV de pacientes (lista/selección).
  "patient.export",
  // Export completo del consultorio (BO5): el inicio antes del primer byte y el cierre con los conteos.
  "tenant.export.started",
  "tenant.export",
  // «Imprimir historia clínica» (EV2-D11): se registra ANTES de devolver los datos; sin audit no hay impresión.
  "clinicalRecord.print",
  // T4 (C-FC7): descargas de la ficha (PDF/Word) y de la HC completa por el equipo, y del documento compartido desde
  // el portal. No hay write al que atarse y los bytes son PHI: se audita ANTES del primer byte y, si el audit falla,
  // la ruta responde 503 sin cuerpo. El portal no tiene contexto de request (`lib/request-context.ts`): pasa `ip` y
  // `userAgent` explícitos en los params.
  "clinicalNote.download",
  "clinicalRecord.download",
  "patientDocument.download",
  // WA-S6 (T6, brief §26.5 «Compartir ficha»): el PDF de una ficha sale a WhatsApp (Meta guarda el media y el chat queda
  // en el teléfono). No hay write propio del envío (la cola es otra conexión, después del commit de compartir): se
  // audita ANTES de encolar y FALLA CERRADO (audit caído → no se encola ni se manda nada).
  "patientDocument.whatsapp",
  // BC1 (IMP-UNDO, §B.9): reporte CSV de una importación. Sin nombre, DNI ni contacto, pero sí el destino de cada fila
  // y los links a las fichas: es una descarga sin write propio, se audita ANTES del primer byte y, si falla, 503.
  "patientImport.report",
  // BC1 (REP-R, C-REP5): el Excel de Reportes. No hay write al que atarse y en un consultorio en solo lectura la tx de
  // `runWithRls` es read-only (el `auditInTx` rebotaba con 25006 → 503): se audita ANTES del primer byte y, si falla, 503.
  "report.export",
] as const;
export type SecurityEventAction = (typeof SECURITY_EVENT_ACTIONS)[number];

/**
 * Evento de seguridad sin write al que atarse (exports, descarga de adjunto). Tx propia del canal service:
 *   - funciona aunque el consultorio esté en solo lectura o con soporte de solo lectura (el modo lectura se aplica en
 *     `runWithRls`; exportar es justo lo que hace un consultorio que se va);
 *   - NO traga el error: el caller decide. Descarga y CSV fallan cerrados (sin audit no hay URL ni archivo); el
 *     cierre del stream del export lo reporta con `reportError` porque los bytes ya salieron.
 * Una acción fuera de la allowlist tira antes de escribir (error de programación, no de datos).
 */
export async function auditSecurityEvent(params: AuditParams & { action: SecurityEventAction }): Promise<void> {
  if (!(SECURITY_EVENT_ACTIONS as readonly string[]).includes(params.action)) {
    throw new Error(`[audit] "${params.action}" no está en SECURITY_EVENT_ACTIONS: usá auditInTx en la tx del write`);
  }
  const ctx = getRequestContext();
  const data = auditData({ ...params, ip: params.ip ?? ctx?.ip, userAgent: params.userAgent ?? ctx?.userAgent });
  await prismaService.$transaction((tx) => tx.auditEvent.create({ data }));
}

/**
 * Registro de auditoría de PLATAFORMA (BO1-B, contrato C-BO5; tabla `PlatformAuditEvent` de M7).
 *
 * Por qué una tabla aparte y no solo `AuditEvent`: `AuditEvent.tenantId` es NOT NULL y el
 * superadmin deja de necesitar un consultorio «casa» (`PlatformActor.homeTenantId` null, C-BO2).
 * Dar/quitar superadmin, deshabilitar un usuario o reparar un huérfano de Auth no tienen
 * consultorio donde escribirse. Por eso:
 *
 *   - `auditPlatformInTx` (acción SOBRE un consultorio): escribe las DOS filas en la tx del
 *     caller: el `platform.*` en el log del consultorio AFECTADO (lo ve su OWNER; nunca en el
 *     home del superadmin) y la fila global (el visor de Plataforma). Las dos o ninguna.
 *   - `auditPlatformGlobalInTx` (acción sin consultorio): solo la fila global; `tenantId` ahí
 *     es una referencia opcional para filtrar el visor, no escribe en el log de nadie.
 *
 * Igual que `auditInTx`: en la tx del caller y sin atrapar errores (un statement fallido
 * aborta la tx en Postgres; tragarlo solo mueve el error). `PlatformAuditEvent` es
 * SERVICE_ONLY (RLS sin policies): la tx tiene que ser del canal service
 * (`prismaService.$transaction`); con `runWithRls` el INSERT rebota con 42501 y la tx entera
 * hace rollback, que es lo correcto para /plataforma (cruza consultorios).
 *
 * Idempotencia: `idempotencyKey` es UNIQUE. Se inserta con ON CONFLICT DO NOTHING
 * (`createManyAndReturn` + `skipDuplicates`) y no con un `create` que atrape el 23505, porque
 * el error dejaría la tx abortada; con dos txs simultáneas la segunda espera el commit de la
 * primera y no inserta. Si la fila ya existía devuelve `{ inserted: false }` y NO escribe el
 * `AuditEvent` del consultorio. El caller que quiera usarlo como control audita antes de
 * su write y, si recibe `inserted: false`, no repite la acción.
 *
 * PAYLOAD SIN PHI: solo ids, claves de campos cambiados y valores de enums/booleanos/fechas.
 * El registro es solo inserción (trigger): un dato clínico que entre no se puede borrar.
 */
function platformError(msg: string): never {
  throw new Error(`[platform-audit] ${msg}`);
}

function assertPlatformAction(action: string): asserts action is PlatformAuditAction {
  if (!action.startsWith("platform.") || action.length <= "platform.".length) {
    platformError(`la action "${action}" tiene que empezar con "platform."`);
  }
}

/**
 * `actorEmail` es una foto (el registro sobrevive a que el usuario se borre o cambie de mail).
 * Si el caller no lo trae, se lee de `UserProfile` en la misma tx; sin usuario (script/cron), null.
 */
async function actorEmailOf(tx: Prisma.TransactionClient, actor: PlatformActorRef): Promise<string | null> {
  if (actor.email) return actor.email;
  if (!actor.userId) return null;
  const profile = await tx.userProfile.findUnique({ where: { id: actor.userId }, select: { email: true } });
  return profile?.email ?? null;
}

async function insertPlatformEvent(
  tx: Prisma.TransactionClient,
  p: {
    actor: PlatformActorRef;
    action: PlatformAuditAction;
    tenantId: string | null;
    targetUserId: string | null;
    entity: string;
    entityId: string | null;
    payload: Record<string, unknown>;
    idempotencyKey: string | null;
  }
): Promise<string | null> {
  const ctx = getRequestContext();
  const rows = await tx.platformAuditEvent.createManyAndReturn({
    data: [
      {
        actorId: p.actor.userId,
        actorEmail: await actorEmailOf(tx, p.actor),
        action: p.action,
        tenantId: p.tenantId,
        targetUserId: p.targetUserId,
        entity: p.entity,
        entityId: p.entityId,
        payload: p.payload as Prisma.InputJsonObject,
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
        requestId: ctx?.requestId ?? null,
        idempotencyKey: p.idempotencyKey,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  return rows[0]?.id ?? null;
}

/** `payload` del caller + de dónde es miembro el actor (el `actorId` solo no alcanza). Va DESPUÉS: no se pisa. */
function platformPayload(payload: unknown, actor: PlatformActorRef): Record<string, unknown> {
  const base = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  return { ...base, platform: { actorHomeTenantId: actor.homeTenantId } };
}

export async function auditPlatformInTx(
  tx: Prisma.TransactionClient,
  p: {
    actor: PlatformActorRef;
    affectedTenantId: string;
    action: PlatformAuditAction;
    entity: string;
    entityId?: string | null;
    payload?: unknown;
    idempotencyKey?: string | null;
  }
): Promise<PlatformAuditWriteResult> {
  assertPlatformAction(p.action);
  if (!p.affectedTenantId) platformError("auditPlatformInTx sin affectedTenantId (para acciones globales: auditPlatformGlobalInTx)");
  const payload = platformPayload(p.payload, p.actor);
  const platformEventId = await insertPlatformEvent(tx, {
    actor: p.actor,
    action: p.action,
    tenantId: p.affectedTenantId,
    targetUserId: null,
    entity: p.entity,
    entityId: p.entityId ?? null,
    payload,
    idempotencyKey: p.idempotencyKey ?? null,
  });
  if (!platformEventId) return { inserted: false };

  const ctx = getRequestContext();
  await auditInTx(tx, {
    tenantId: p.affectedTenantId,
    actorId: p.actor.userId ?? undefined,
    action: p.action,
    entity: p.entity,
    entityId: p.entityId ?? undefined,
    ip: ctx?.ip,
    userAgent: ctx?.userAgent,
    // El enlace a la fila global deja ir del log del consultorio al visor de Plataforma.
    payload: { ...payload, platform: { actorHomeTenantId: p.actor.homeTenantId, platformEventId } },
  });
  return { inserted: true, platformEventId };
}

export async function auditPlatformGlobalInTx(
  tx: Prisma.TransactionClient,
  p: {
    actor: PlatformActorRef;
    action: PlatformAuditAction;
    entity: string;
    entityId?: string | null;
    targetUserId?: string | null;
    tenantId?: string | null;
    payload?: unknown;
    idempotencyKey?: string | null;
  }
): Promise<PlatformAuditWriteResult> {
  assertPlatformAction(p.action);
  const platformEventId = await insertPlatformEvent(tx, {
    actor: p.actor,
    action: p.action,
    tenantId: p.tenantId ?? null,
    targetUserId: p.targetUserId ?? null,
    entity: p.entity,
    entityId: p.entityId ?? null,
    payload: platformPayload(p.payload, p.actor),
    idempotencyKey: p.idempotencyKey ?? null,
  });
  return platformEventId ? { inserted: true, platformEventId } : { inserted: false };
}

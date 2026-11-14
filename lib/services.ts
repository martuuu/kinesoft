"use server";

/**
 * Service catalogue — tenant-scoped CRUD.
 *
 * Pre-Sprint 13, `Service` rows could only be created via the seed. The
 * `/configuracion` Servicios tab now exposes full CRUD. `listServices`
 * (the read) keeps living in `lib/bookings.ts` so existing call sites
 * don't break; mutations live here.
 *
 * Auth: `tenant.admin` («Configuración») para todo el catálogo. CF3 (§30, D-CF3-6; decisión de Martin del 04-nov
 * «Todo + crear servicios»): además, un miembro clínico con `Practitioner` y SIN «Configuración» crea, edita y borra
 * servicios PROPIOS (`Service.practitionerId = él`, decidido por el Actor y nunca por el input) desde «Mi agenda». Los
 * del consultorio (practitionerId null) y los de otro profesional siguen pidiendo `tenant.admin`, con el mismo
 * `ForbiddenError` de siempre. Un servicio propio habilita SOLO a su dueño (`enableServiceForPractitioners` con
 * profesional, y el implícito de `lib/availability/next-free.ts:162-185` solo cubre al dueño): a los demás no se les
 * aparece en la agenda ni en el turnero. Tope de `OWN_SERVICES_MAX` por la vía propia. El audit lleva `via: "self"`
 * solo por esa vía (el de «Configuración» queda igual que antes, como en `lib/practitioner-self-scope.ts`).
 *
 * CF3b · sesión SV (decisión de Martin del 05-nov, reemplaza D-CF3-6 en el ALTA): el Titular y los profesionales
 * eligen al crear si el servicio es «Para todo el consultorio» (`forClinic`, regla en `lib/services-schemas.ts`):
 *   • por la vía propia, marcado → del consultorio (practitionerId null). Para no meterle un servicio en el turnero a
 *     un colega sin que lo decida, el creador queda habilitado y PUBLIC y el resto habilitados pero PRIVATE (se da
 *     en la agenda; en el turnero de cada uno aparece si lo publica). Después de creado, ese servicio es del
 *     catálogo del consultorio: lo edita y borra SOLO quien tiene «Configuración» (update/delete no cambian: por la
 *     vía propia, practitionerId null = ajeno). El tope de `OWN_SERVICES_MAX` cuenta solo los propios;
 *   • con «Configuración», marcado → del consultorio (todos PUBLIC, decisión 7 como siempre); desmarcado → del propio
 *     usuario si atiende, o del profesional del selector; sin agenda propia, siempre del consultorio;
 *   • el audit del alta lleva `scope: "clinic" | "own"` (además de `via: "self"` por la vía propia).
 */
import { withSupportWritable } from "@/lib/support-writable";
import { readOnlyFailure, withReadOnlyResult } from "@/lib/read-only-result";
import { revalidatePath, revalidateTag, unstable_cache } from "next/cache";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { runWithRls, type DbClient } from "@/lib/rls";
import { getActor } from "@/lib/session";
import type { Actor } from "@/lib/session";
import { ForbiddenError } from "@/lib/session";
import { assertSelfOrCapability, writablePractitionerWhere, type SelfScopeVia } from "@/lib/practitioner-self-scope";
import { modulesFor, MODULE_DENIED_COPY } from "@/lib/tenant-modules";
import { listServicesWithCountsInTx } from "@/lib/services-read";
import { findActivePractice } from "@/lib/catalog-validate";
import { enableServiceForPractitioners } from "@/lib/agenda-defaults";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { tags, ttl } from "@/lib/cache-tags";
import { ServiceInput, type ActionResult } from "@/lib/validation";
import { OWN_SERVICES_MAX, SERVICES_COPY, type ServiceRow } from "@/lib/services-types";
import { ServiceCreateInput, serviceOwnerFor, serviceScopeOf } from "@/lib/services-schemas";
import { PRACTITIONER_NOT_BOOKABLE, bookablePractitionerWhere, isActorPractitioner } from "@/lib/practitioner-scope";
import { bookingVisibleWhere } from "@/lib/booking-visibility";
import { ARCHIVE_COPY, type ArchiveDone } from "@/lib/archive-types";
import { archiveStamp, auditArchiveInTx } from "@/lib/archive-internal";

// CF3 ZF1: sin roles en inglés («Solo OWNER/ADMIN…»): el gate es `tenant.admin`, que hoy es el Titular o quien
// tenga el permiso «Configuración» (CONFIG_DELEGATED). El profesional sigue editando SUS servicios (D-CF3-6).
const ADMIN_MSG = "Solo el titular o quien tenga el permiso «Configuración» puede modificar los servicios del consultorio.";

/**
 * CF3 (D-CF3-6): `tenant.admin` → `"config"` (todo el catálogo, como siempre); si no, el profesional del actor →
 * `"self"` (solo lo suyo); si no (Secretaria, Facturación, soporte sin el permiso) → `ForbiddenError(ADMIN_MSG)`, el
 * contrato de siempre. Se le pasa el `practitionerId` del propio Actor: «propio» nunca sale del input.
 */
async function serviceWriteScope(): Promise<{ actor: Actor; via: SelfScopeVia }> {
  const actor = await getActor();
  const { via } = await assertSelfOrCapability(actor, actor.practitionerId, "tenant.admin", ADMIN_MSG);
  return { actor, via };
}

/** Revalidaciones post-commit de toda escritura del catálogo (la sede `/<slug>` y el directorio muestran servicios). */
function revalidateServices(tenantId: string): void {
  revalidatePath("/configuracion");
  revalidatePath("/agenda");
  revalidateTag(tags.services(tenantId));
  revalidateTag(tags.sites());
  revalidateTag(tags.directory());
}

/** Corta la tx de un alta propia cuando el profesional ya tiene `OWN_SERVICES_MAX` servicios. */
class OwnServiceLimit extends Error {}
/** Corta la tx de una escritura propia cuando el `Practitioner` del Actor ya no es reservable / no es del usuario. */
class OwnPractitionerGone extends Error {}

/**
 * Enmienda EV0 de S13: "disciplina del servicio solo con `planes` (UI y
 * server)". La disciplina solo sirve a Planes (filtro del editor, chip y
 * "Fuera de plan" de la agenda); un consultorio General no la puede fijar ni
 * llamando a la action a mano (la UI esconde el campo, la barrera es esta).
 * Limpiarla (null) sí se deja: no habilita nada y permite sanear un servicio
 * que quedó con disciplina tras un cambio de vertical.
 */
function disciplineDenied(actor: Actor, discipline: string | null | undefined): string | null {
  if (discipline == null) return null;
  return modulesFor(actor.entitlements).has("planes") ? null : MODULE_DENIED_COPY.planes;
}

export async function listServicesWithCounts(): Promise<ServiceRow[]> {
  const actor = await getActor();
  const fetcher = unstable_cache(
    async (tenantId: string): Promise<ServiceRow[]> => {
      // PF2-d: la consulta y el mapeo viven en lib/services-read.ts (el loader de `/configuracion` la corre dentro de
      // su tx única); acá sigue su propia tx y el cache por tag de siempre.
      return runWithRls(tenantId, (tx) => listServicesWithCountsInTx(tx, tenantId));
    },
    // v2 (S13): la fila suma `discipline`/`suggestedDiscipline`. La data cache
    // de Vercel sobrevive al deploy: con la clave vieja se servirían filas sin
    // esos campos hasta el TTL.
    ["services:list-counts:v2", actor.tenantId],
    { tags: [tags.services(actor.tenantId)], revalidate: ttl.short }
  );
  return fetcher(actor.tenantId);
}

export async function createService(...args: Parameters<typeof createServiceImpl>): ReturnType<typeof createServiceImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/services.ts#createService", () => createServiceImpl(...args)));
}

async function createServiceImpl(
  raw: z.input<typeof ServiceCreateInput>
): Promise<ActionResult<{ id: string }>> {
  const parsed = ServiceCreateInput.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const { actor, via } = await serviceWriteScope();
  // Vía propia: pedir a nombre de otro profesional (o de uno de otro consultorio) es pedir lo del consultorio → mismo
  // corte que sin permiso, sin escribir. Vale también con «Para todo el consultorio» marcado: la UI nunca manda las
  // dos cosas, así que esa mezcla es un input armado y no se «arregla» en silencio.
  if (via === "self" && parsed.data.practitionerId && !isActorPractitioner(actor, parsed.data.practitionerId)) {
    throw new ForbiddenError(SERVICES_COPY.ownOnly);
  }
  // Por la vía propia el gate garantizó el profesional del actor (IAM-4a: nunca null como dueño ni como «yo»).
  const selfPid = via === "self" ? actor.practitionerId : null;
  if (via === "self" && !selfPid) throw new ForbiddenError(ADMIN_MSG);
  // CF3b (SV): el dueño sale del checkbox «Para todo el consultorio» y de la vía (regla pura en services-schemas).
  const ownerId = serviceOwnerFor(actor, {
    via,
    forClinic: parsed.data.forClinic,
    practitionerId: parsed.data.practitionerId || null,
  });
  const deniedCreate = disciplineDenied(actor, parsed.data.discipline);
  if (deniedCreate) return { ok: false, error: deniedCreate };
  // T3c-1s (AS-1s, §23.2): el dueño tiene que ser RESERVABLE, no solo del tenant. Antes se le podía asignar un
  // servicio a un profesional suspendido, deshabilitado en Plataforma o a la Secretaria (fila `Practitioner` vieja):
  // el servicio quedaba colgado de alguien que no atiende y sin nadie a quien reservarle. CF3b: se valida el dueño
  // RESUELTO (el elegido o, desmarcado, el del propio usuario), no solo el del input.
  if (via === "config" && ownerId) {
    const owned = await runWithRls(actor.tenantId, (tx) => tx.practitioner.findFirst({
      where: { id: ownerId, ...bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
      select: { id: true },
    }));
    if (!owned) return { ok: false, error: PRACTITIONER_NOT_BOOKABLE };
  }
  const scope = serviceScopeOf(ownerId);
  try {
    const row = await runWithRls(actor.tenantId, async (tx) => {
      // La FK practiceId saltea RLS: práctica existente y no archivada, acá.
      if (parsed.data.practiceId && !(await findActivePractice(tx, parsed.data.practiceId))) {
        return null;
      }
      if (selfPid) {
        // Propio: profesional válido + tope (cuenta SOLO los propios). Para todo el consultorio: sin tope (no es suyo
        // y no suma a su cuenta), pero el profesional tiene que seguir siendo del usuario y reservable, porque queda
        // habilitado y público en su turnero.
        if (ownerId) await assertOwnCreateAllowed(tx, actor, ownerId);
        else await assertOwnPractitioner(tx, actor, selfPid);
      }
      const created = await tx.service.create({
        data: {
          tenantId: actor.tenantId,
          name: parsed.data.name,
          description: parsed.data.description || null,
          color: parsed.data.color || null,
          durationMin: parsed.data.durationMin,
          priceCents: parsed.data.priceCents,
          practitionerId: ownerId,
          maxConcurrent: parsed.data.maxConcurrent ?? null,
          practiceId: parsed.data.practiceId ?? null,
          discipline: parsed.data.discipline ?? null,
        },
      });
      // B2.3 (decisión 7, = backfill (3)): con profesional → solo ese; sin
      // profesional (compartido) → todos los aceptados. Misma tx; el
      // practitionerId ya se validó contra el tenant arriba.
      // CF3b (SV): compartido por la vía propia → los demás quedan PRIVATE (en el mismo INSERT, ver agenda-defaults).
      await enableServiceForPractitioners(tx, {
        tenantId: actor.tenantId,
        serviceId: created.id,
        practitionerId: created.practitionerId,
        ...(selfPid && !created.practitionerId ? { publicOnlyFor: selfPid } : {}),
      });
      // PL-A2 (§20.5.9): el precio es plata (fallback del copago) → audit en la misma tx. CF3b: con el alcance.
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "service.create",
        entity: "Service",
        entityId: created.id,
        payload: { name: created.name, priceCents: created.priceCents, scope, ...(via === "self" ? { via } : {}) },
      });
      return created;
    });
    if (!row) return { ok: false, error: "Práctica no encontrada en el catálogo." };
    revalidateServices(actor.tenantId);
    return { ok: true, data: { id: row.id } };
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof OwnServiceLimit) return { ok: false, error: SERVICES_COPY.ownLimit };
    if (e instanceof OwnPractitionerGone) return { ok: false, error: SERVICES_COPY.notBookable };
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe un servicio con ese nombre." };
    }
    logger.error("service.create.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos crear el servicio." };
  }
}

export async function updateService(...args: Parameters<typeof updateServiceImpl>): ReturnType<typeof updateServiceImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/services.ts#updateService", () => updateServiceImpl(...args)));
}

async function updateServiceImpl(
  id: string,
  raw: Partial<z.input<typeof ServiceInput>>,
  /**
   * CF4 (LU, hallazgo M2, D-CF4-10): ISO del `Service.updatedAt` (M25) que leyó el drawer; si la fila cambió desde
   * entonces, «stale» sin escribir. `undefined` = sin chequeo (onboarding, scripts, tests, bundle viejo en el deploy).
   */
  expectedUpdatedAt?: string
): Promise<ActionResult<{ updatedAt: string }>> {
  if (expectedUpdatedAt !== undefined && typeof expectedUpdatedAt !== "string") return { ok: false, error: "Datos inválidos" };
  const { actor, via } = await serviceWriteScope();
  const owned = await runWithRls(actor.tenantId, (tx) => tx.service.findFirst({
    where: { id, tenantId: actor.tenantId },
    select: { id: true, practitionerId: true },
  }));
  if (!owned) return { ok: false, error: "Servicio no encontrado." };
  // Vía propia: solo un servicio cuyo dueño es el profesional del actor. Uno del consultorio o de otro = lo de siempre.
  if (via === "self" && !isActorPractitioner(actor, owned.practitionerId)) throw new ForbiddenError(ADMIN_MSG);

  const parsed = ServiceInput.partial().safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "Datos inválidos",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  // …y no lo regala: pasarlo a compartido ("") o a otro profesional es tocar el catálogo del consultorio.
  if (via === "self" && parsed.data.practitionerId !== undefined && !isActorPractitioner(actor, parsed.data.practitionerId)) {
    throw new ForbiddenError(SERVICES_COPY.ownOnly);
  }
  const deniedUpdate = disciplineDenied(actor, parsed.data.discipline);
  if (deniedUpdate) return { ok: false, error: deniedUpdate };
  // T3c-1s (AS-1s): pasar el servicio a OTRO profesional exige que sea reservable (como en `createService`). Si el
  // pedido trae el MISMO dueño que ya tiene, no se re-valida: el formulario manda todos los campos, y un servicio
  // de un profesional que después se suspendió no podría ni corregir su precio hasta reasignarlo. Ese dueño ya es
  // del tenant (salió de la fila de arriba, filtrada por `tenantId`).
  if (parsed.data.practitionerId && parsed.data.practitionerId !== owned.practitionerId) {
    const ownedPrac = await runWithRls(actor.tenantId, (tx) => tx.practitioner.findFirst({
      where: { id: parsed.data.practitionerId, ...bookablePractitionerWhere(actor.tenantId, { includeDisabledFilter: true }) },
      select: { id: true },
    }));
    if (!ownedPrac) return { ok: false, error: PRACTITIONER_NOT_BOOKABLE };
  }
  const checked = expectedUpdatedAt !== undefined;
  let written: Date;
  try {
    // Lectura del "antes", update y audit en la misma transacción: el audit
    // antes/después (A2b-S-cfg) tiene que describir exactamente lo que
    // pisó este update, no lo que otro guardado dejó un instante antes, y
    // (PL-A2, §20.5.9) un rollback no deja audit de un cambio de precio que no pasó.
    const ownPid = via === "self" ? actor.practitionerId : null;
    written = await runWithRls(actor.tenantId, async (tx) => {
      // Vía propia: la pertenencia se vuelve a exigir DENTRO de la tx (si el Titular lo reasignó entre la lectura de
      // arriba y acá, no se pisa) y el profesional tiene que seguir siendo reservable y del usuario.
      if (via === "self" && actor.practitionerId) await assertOwnPractitioner(tx, actor, actor.practitionerId);
      const beforeRow = await tx.service.findFirst({
        // IAM-4a: por la vía propia el gate garantizó `actor.practitionerId`; `ownPid` nunca es null acá (sin `null === null`).
        where: { id, tenantId: actor.tenantId, ...(via === "self" && ownPid ? { practitionerId: ownPid } : {}) },
        select: { name: true, priceCents: true, practiceId: true, discipline: true, practitionerId: true, updatedAt: true, archivedAt: true },
      });
      if (!beforeRow) throw new ServiceGone();
      // CF4 (LU): la versión que vio el drawer contra la de ahora (milisegundos: TIMESTAMP(3) y el ISO del cliente).
      if (expectedUpdatedAt !== undefined && beforeRow.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) throw new StaleService();
      const { practitionerId: ownerBefore, updatedAt: versionBefore, archivedAt: archivedBefore, ...before } = beforeRow;
      // BC4 (C-ARC4 (c)): un servicio archivado no se edita (no se ofrece en ninguna pantalla): primero se restaura. Va
      // después de la versión: un drawer viejo sobre un servicio que otro archivó ve «stale» (que es lo que pasó).
      if (archivedBefore) throw new ServiceArchived();
      // La FK practiceId saltea RLS: práctica existente y no archivada, acá.
      // Solo si CAMBIA: si Plataforma archiva la práctica que el servicio ya
      // tenía, editar el precio no puede empezar a fallar por eso.
      if (
        parsed.data.practiceId &&
        parsed.data.practiceId !== before.practiceId &&
        !(await findActivePractice(tx, parsed.data.practiceId))
      ) {
        throw new PracticeNotFound("Práctica no encontrada en el catálogo.");
      }
      // CF3 ZF1 (B4): la pertenencia va TAMBIÉN en el WHERE del UPDATE (no solo en la lectura de arriba, que no
      // lockea): si el Titular reasignó el servicio y commiteó entre las dos sentencias, Postgres re-evalúa el WHERE
      // sobre la versión nueva de la fila (READ COMMITTED), no matchea y Prisma tira P2025 → «Servicio no
      // encontrado.». Sin esto, el propio pisaba el precio de un servicio que ya era de otro. `tenantId` a mano
      // (BYPASSRLS en prod). Misma sentencia: +0.
      // CF4 (LU): con versión, también va en el WHERE (CAS en la misma sentencia: el SELECT de arriba no lockea); si
      // otro guardó en el medio, P2025 → stale. La versión nueva es estrictamente mayor que la vieja (dos guardados en
      // el mismo milisegundo darían la misma y el segundo editor no se enteraría).
      const { practitionerId: ownerAfter, updatedAt: versionAfter, ...after } = await tx.service.update({
        where: {
          id,
          tenantId: actor.tenantId,
          ...(via === "self" && ownPid ? { practitionerId: ownPid } : {}),
          ...(checked ? { updatedAt: versionBefore } : {}),
        },
        data: {
          ...parsed.data,
          updatedAt: new Date(Math.max(Date.now(), versionBefore.getTime() + 1)),
          description: parsed.data.description === "" ? null : parsed.data.description,
          color: parsed.data.color === "" ? null : parsed.data.color,
          practitionerId:
            parsed.data.practitionerId === "" ? null : parsed.data.practitionerId,
        },
        select: { name: true, priceCents: true, practiceId: true, discipline: true, practitionerId: true, updatedAt: true },
      });
      // CF3 ZF3 (M): en un servicio PROPIO el precio se edita solo en «Editar» (el Drawer); un `priceCents` viejo en
      // la fila del dueño (PractitionerService) ganaría en la escalera y el cambio del Drawer no tendría efecto. Si el
      // dueño cambia el precio del servicio, se limpia su override para que cobre el precio nuevo. `tenantId` a mano.
      if (via === "self" && ownPid && after.priceCents !== before.priceCents) {
        await tx.practitionerService.updateMany({
          where: { tenantId: actor.tenantId, serviceId: id, practitionerId: ownPid, priceCents: { not: null } },
          data: { priceCents: null },
        });
      }
      // B2.3: si el pedido trae el profesional (asignarlo o pasarlo a
      // compartido), el nuevo dueño / todos los aceptados quedan habilitados.
      // Solo AGREGA filas: a quien lo atendía antes no se le quita (eso es el
      // editor por profesional, `enabled`), así un cambio de dueño no deja
      // turnos futuros de otro profesional fuera de lo que "atiende".
      if (parsed.data.practitionerId !== undefined) {
        await enableServiceForPractitioners(tx, {
          tenantId: actor.tenantId,
          serviceId: id,
          practitionerId: ownerAfter,
        });
        // Revisión de B-pre: pasar el servicio a un dueño (de compartido, o de
        // P1 a P2) = antes el turnero lo ofrecía solo con el dueño. Los demás
        // profesionales quedan PRIVATE: la agenda del staff les sigue
        // permitiendo dar el turno (no se toca `enabled`, ver arriba), pero el
        // turnero vuelve al comportamiento de antes. Volver a compartido NO
        // republica: la visibilidad de cada uno es del editor por profesional.
        if (ownerAfter && ownerAfter !== ownerBefore) {
          await tx.practitionerService.updateMany({
            where: {
              tenantId: actor.tenantId,
              serviceId: id,
              practitionerId: { not: ownerAfter },
              visibility: "PUBLIC",
            },
            data: { visibility: "PRIVATE" },
          });
        }
      }
      const changes = auditDiff(before, after);
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "service.update",
        entity: "Service",
        entityId: id,
        // Solo nombre, monto, práctica y disciplina (S13), y solo si cambiaron: el precio es plata (entra en
        // el fallback del copago) y hasta A2 el audit no decía de cuánto a cuánto.
        ...(changes ? { payload: via === "self" ? { ...changes, via } : changes } : via === "self" ? { payload: { via } } : {}),
      });
      return versionAfter;
    });
  } catch (e) {
    // EV1-E2 (readonly-residual-actions): modo lectura / soporte → su copy, no el genérico de abajo.
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof PracticeNotFound) return { ok: false, error: e.message };
    if (e instanceof ServiceGone) return { ok: false, error: "Servicio no encontrado." };
    if (e instanceof StaleService) return { ok: false, error: SERVICES_COPY.stale };
    if (e instanceof ServiceArchived) return { ok: false, error: ARCHIVE_COPY.serviceArchived };
    // B4: el UPDATE con la pertenencia en el WHERE no encontró la fila (reasignada o borrada en el medio). CF4 (LU):
    // con versión, lo más probable es que otro la haya guardado en el medio (una reasignación también la cambia).
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025") {
      return { ok: false, error: checked ? SERVICES_COPY.stale : "Servicio no encontrado." };
    }
    if (e instanceof OwnPractitionerGone) return { ok: false, error: SERVICES_COPY.notBookable };
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "Ya existe un servicio con ese nombre." };
    }
    logger.error("service.update.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos guardar el servicio." };
  }
  revalidateServices(actor.tenantId);
  return { ok: true, data: { updatedAt: written.toISOString() } };
}

/** Corta (y revierte) la tx de update cuando el `practiceId` pedido no es utilizable. */
class PracticeNotFound extends Error {}
/** Corta la tx de update cuando el servicio ya no existe (o, por la vía propia, dejó de ser del actor). */
class ServiceGone extends Error {}
/** CF4 (LU): el servicio cambió desde que el drawer lo leyó (versión distinta). Corta y revierte la tx. */
class StaleService extends Error {}
/** BC4 (C-ARC4 (c)): el servicio está en Archivados. Corta y revierte la tx. */
class ServiceArchived extends Error {}

/**
 * Vía propia: el `Practitioner` del Actor sigue siendo del USUARIO, del tenant y reservable (`writablePractitionerWhere`;
 * defensa en profundidad ante un `practitionerId` de sesión viejo). Lo tira como `OwnPractitionerGone`.
 */
async function assertOwnPractitioner(tx: DbClient, actor: Actor, practitionerId: string): Promise<void> {
  const me = await tx.practitioner.findFirst({ where: writablePractitionerWhere(actor, practitionerId, "self"), select: { id: true } });
  if (!me) throw new OwnPractitionerGone();
}

/**
 * Alta propia: profesional válido + tope. El `FOR UPDATE` sobre la fila del profesional serializa dos altas
 * simultáneas del mismo profesional (sin él, las dos cuentan 29 y quedan 31).
 */
async function assertOwnCreateAllowed(tx: DbClient, actor: Actor, practitionerId: string): Promise<void> {
  await assertOwnPractitioner(tx, actor, practitionerId);
  await tx.$queryRaw`SELECT "id" FROM "Practitioner" WHERE "id" = ${practitionerId} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
  // BC4 (ARC-SVC): el tope cuenta solo los propios VIVOS. Un archivado no se ofrece en ningún lado; si contara, quien
  // llega al tope y archiva uno que ya no usa quedaba trabado (antes podía borrarlo). Restaurar por la vía propia
  // vuelve a mirar el tope (`lib/archived/service.ts`).
  const count = await tx.service.count({ where: { tenantId: actor.tenantId, practitionerId, archivedAt: null } });
  if (count >= OWN_SERVICES_MAX) throw new OwnServiceLimit();
}

type AuditDiff = { before: Record<string, unknown>; after: Record<string, unknown> } | null;

/** `{ before, after }` con solo los campos que cambiaron; null si ninguno. */
function auditDiff<T extends Record<string, unknown>>(before: T, after: T): AuditDiff {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(before)) {
    if (before[k] !== after[k]) {
      b[k] = before[k];
      a[k] = after[k];
    }
  }
  return Object.keys(b).length ? { before: b, after: a } : null;
}

// ─── BC4 · Archivar (ARC-SVC; C-ARC1/2/4/7, §A-7, D-ARC-7) ──────────────────────────────────────────────────────────
//
// «En la app nada se borra en duro» (plan §34.8). Antes `deleteService` rechazaba un servicio con turnos o planes («No se
// puede borrar…») y borraba en duro el resto. Ahora se ARCHIVA siempre, aunque esté en uso (§A-7, §H-10): la fila queda
// (los turnos y planes viejos lo siguen pintando: `agenda-page-loader` lo trae con `archived: true`) y deja de ofrecerse
// en Configuración, el turnero, los servicios del profesional, la disponibilidad y toda alta (C-ARC4 (c)). Se restaura
// desde Configuración › Archivados (`lib/archived/service.ts`). Mismo gate que la escritura (`serviceWriteScope`:
// «Configuración» todo, el profesional lo suyo).

/** Stale de archivar (el de `SERVICES_COPY.staleDelete` dice «borrarlo»). */
const STALE_ARCHIVE_MSG = "Otra persona cambió este servicio. Abrilo de nuevo y revisalo antes de archivarlo.";

/**
 * Turnos FUTUROS VIVOS del servicio: PENDING o CONFIRMED desde `now`, visibles (sin archivados ni reservas públicas
 * vencidas: `bookingVisibleWhere`, siempre dentro de un AND). Es lo que avisa el confirm (§A-7) y el conteo del audit
 * (`futureBookings`, C-ARC7). Una sentencia por `Booking_tenantId_scheduledFor_idx`.
 */
async function countFutureLiveBookingsInTx(tx: DbClient, tenantId: string, serviceId: string, now: Date): Promise<number> {
  return tx.booking.count({
    where: {
      tenantId,
      serviceId,
      status: { in: ["PENDING", "CONFIRMED"] },
      scheduledFor: { gte: now },
      AND: [bookingVisibleWhere(now)],
    },
  });
}

/** El gate de escritura como resultado (archivar devuelve `{ ok:false }`, nunca tira: lo llama el [Deshacer] y la UI nueva). */
async function serviceWriteScopeResult(): Promise<{ ok: true; actor: Actor; via: SelfScopeVia } | { ok: false; error: string }> {
  try {
    const { actor, via } = await serviceWriteScope();
    return { ok: true, actor, via };
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
}

/**
 * Cuántos turnos futuros vivos tiene el servicio, para el confirm de «Archivar» (§A-7: «Tiene N turnos futuros: siguen
 * en la agenda»). Solo lectura, mismo gate que archivar. 1 tx, 2 sentencias.
 */
export async function getServiceArchiveImpact(id: string): Promise<ActionResult<{ futureBookings: number }>> {
  return withReadOnlyResult(async () => {
    if (typeof id !== "string" || id.length === 0 || id.length > 64) return { ok: false, error: "Datos inválidos" };
    const scope = await serviceWriteScopeResult();
    if (!scope.ok) return scope;
    const { actor, via } = scope;
    const out = await runWithRls(actor.tenantId, async (tx) => {
      const owned = await tx.service.findFirst({
        where: { id, tenantId: actor.tenantId, archivedAt: null },
        select: { practitionerId: true },
      });
      if (!owned) return null;
      if (via === "self" && !isActorPractitioner(actor, owned.practitionerId)) return "forbidden" as const;
      return countFutureLiveBookingsInTx(tx, actor.tenantId, id, new Date());
    });
    if (out === null) return { ok: false, error: "Servicio no encontrado." };
    if (out === "forbidden") return { ok: false, error: ADMIN_MSG };
    return { ok: true, data: { futureBookings: out } };
  });
}

/**
 * Archiva el servicio (C-ARC1): `archiveStamp` + CAS (`archivedAt IS NULL`, la pertenencia por la vía propia y, con
 * versión, `updatedAt`) + audit `service.archive { via, futureBookings }` en la MISMA tx. Sin `withSupportWritable`:
 * soporte mira Archivados y no restaura (ARC-K-H7), así que tampoco archiva por acá (ARC-SVC-H1).
 */
export async function archiveService(id: string, expectedUpdatedAt?: string): Promise<ActionResult<ArchiveDone>> {
  return withReadOnlyResult(() => archiveServiceImpl(id, expectedUpdatedAt));
}

async function archiveServiceImpl(id: string, expectedUpdatedAt?: string): Promise<ActionResult<ArchiveDone>> {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return { ok: false, error: "Datos inválidos" };
  if (expectedUpdatedAt !== undefined && (typeof expectedUpdatedAt !== "string" || Number.isNaN(Date.parse(expectedUpdatedAt)))) {
    return { ok: false, error: "Datos inválidos" };
  }
  const scope = await serviceWriteScopeResult();
  if (!scope.ok) return scope;
  const { actor, via } = scope;
  // Por la vía propia el gate garantizó `actor.practitionerId` (IAM-4a: nunca `null` como dueño).
  const ownPid = via === "self" ? actor.practitionerId : null;
  let out:
    | { kind: "ok"; archivedAt: Date }
    | { kind: "error"; error: string };
  try {
    out = await runWithRls(actor.tenantId, async (tx) => {
      const owned = await tx.service.findFirst({
        where: { id, tenantId: actor.tenantId },
        select: { practitionerId: true, updatedAt: true, archivedAt: true },
      });
      if (!owned) return { kind: "error" as const, error: "Servicio no encontrado." };
      // CF3 (D-CF3-6): por la vía propia, solo un servicio suyo (el del consultorio o el de otro = sin permiso).
      if (via === "self" && !isActorPractitioner(actor, owned.practitionerId)) return { kind: "error" as const, error: ADMIN_MSG };
      if (owned.archivedAt) return { kind: "error" as const, error: ARCHIVE_COPY.alreadyArchived };
      if (expectedUpdatedAt !== undefined && owned.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) {
        return { kind: "error" as const, error: STALE_ARCHIVE_MSG };
      }
      const now = new Date();
      const futureBookings = await countFutureLiveBookingsInTx(tx, actor.tenantId, id, now);
      const stamp = archiveStamp(actor);
      // CAS en la MISMA sentencia (la lectura de arriba no lockea): otro que lo archivó, lo reasignó (vía propia) o lo
      // editó (con versión) entre las dos → 0 filas → stale, sin audit. `tenantId` a mano (BYPASSRLS en prod).
      const res = await tx.service.updateMany({
        where: {
          id,
          tenantId: actor.tenantId,
          archivedAt: null,
          ...(ownPid ? { practitionerId: ownPid } : {}),
          ...(expectedUpdatedAt !== undefined ? { updatedAt: owned.updatedAt } : {}),
        },
        data: { ...stamp, updatedAt: new Date(Math.max(Date.now(), owned.updatedAt.getTime() + 1)) },
      });
      if (res.count !== 1) return { kind: "error" as const, error: STALE_ARCHIVE_MSG };
      await auditArchiveInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        kind: "service",
        id,
        action: "archive",
        payload: { via, futureBookings },
      });
      return { kind: "ok" as const, archivedAt: stamp.archivedAt };
    });
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    logger.error("service.archive.failed", { err: e instanceof Error ? e.message : String(e) });
    return { ok: false, error: "No pudimos archivar el servicio." };
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  revalidateServices(actor.tenantId);
  return { ok: true, data: { kind: "service", id, archivedAt: out.archivedAt.toISOString() } };
}

/**
 * @deprecated BC4: usar `archiveService`. Delega (nunca borra en duro: C-ARC6); sigue exportada hasta ZF1 para las
 * pantallas que todavía la llaman (Configuración, «Mi agenda», onboarding) y conserva su `withSupportWritable`.
 */
export async function deleteService(...args: Parameters<typeof deleteServiceImpl>): ReturnType<typeof deleteServiceImpl> {
  return withReadOnlyResult(() => withSupportWritable("lib/services.ts#deleteService", () => deleteServiceImpl(...args)));
}

async function deleteServiceImpl(
  id: string,
  /** CF4 (LU, D-CF4-10): versión que vio el drawer; `undefined` = sin chequeo (onboarding, scripts, tests). */
  expectedUpdatedAt?: string
): Promise<ActionResult> {
  // CF3 ZF1: el `ForbiddenError` era el contrato de esta action (se tiraba, como en create/update): se conserva, igual
  // que su copy de «stale». Un servicio en uso ya no se rechaza: se archiva (§A-7).
  await serviceWriteScope();
  const r = await archiveServiceImpl(id, expectedUpdatedAt);
  if (r.ok) return { ok: true, data: undefined };
  if (r.error === ADMIN_MSG) throw new ForbiddenError(ADMIN_MSG);
  if (r.error === STALE_ARCHIVE_MSG) return { ok: false, error: SERVICES_COPY.staleDelete };
  return r;
}

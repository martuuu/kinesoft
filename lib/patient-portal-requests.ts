"use server";

/**
 * ES4 S24r · pedidos de cambio de «Mis datos» del portal, lado consultorio (brief ES4 §3.6, PLANES §12).
 *
 * El paciente pide desde el portal (S24d: `PatientChangeRequest`, nunca escribe Patient); acá el consultorio lo ve en
 * el perfil y lo aprueba o lo rechaza. Patrón de toda action: `getActor()` → `writableError` → zod → `where:{tenantId}`
 * a mano (en prod la conexión tiene BYPASSRLS) → `runWithRls`.
 *
 * - Gate: `patientAccessFor` ∈ {`admin`, `full`}. PD-13: la Secretaria es `admin` y aprueba contacto y cobertura (dato
 *   administrativo); el banner nunca muestra HC. `basic` → sin acceso. Soporte es `admin` (lee) pero `writableError`
 *   lo frena al decidir.
 * - CAS: `updateMany({id, tenantId, status:"PENDING", updatedAt: expected})` con count 1. El pedido lo puede reescribir
 *   el paciente mientras el consultorio lo mira (S24d hace UPDATE de la PENDING): aprobar con el `updatedAt` viejo
 *   aplicaría valores que nadie vio.
 * - Aprobar es UNA tx: CAS + ficha + contacto + cobertura + audit. Un error revierte todo (el pedido queda PENDING).
 *   BC1 (C-IMP8, M30): un teléfono o email que ya usa otra ficha del consultorio se aprueba (familias); hasta M30
 *   volvía como «ya está en otra ficha» (los únicos `(tenantId, email|phone)` se fueron con M30).
 * - Audit con nombres de campo (`changedFieldNames`), nunca valores (son datos personales).
 *
 * PP-ACC (W2, R1): acá viven también los pedidos de VÍNCULO (`PortalLinkRequest`, M27): el paciente quiso reclamar una
 * ficha desde el portal y el reclamo automático no se pudo (C-PP3). El consultorio lo ve en el perfil del paciente y
 * decide «Vincular» (CAS con `linkPatientCas`) o «Descartar». Ver `listPortalLinkRequests` / `resolvePortalLinkRequest`.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError } from "@/lib/session";
import { patientAccessFor } from "@/lib/visibility";
import { memberCapabilitiesForActor } from "@/lib/authz";
import type { Capability } from "@/lib/capabilities";
import { auditInTx } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { readOnlyFailure } from "@/lib/read-only-result";
import { changedFieldNames, patientAddressFromColumns } from "@/lib/portal-pending-changes";
import type { ActionResult } from "@/lib/validation";
import {
  applyPortalRequestInTx,
  coverageChangesOsInTx,
  coverageImpactInTx,
  countUnpaidCopagoBookingsInTx,
  emailApplies,
  parseStoredChanges,
  PortalRequestInvalid,
  type PortalRequestRow,
} from "@/lib/patient-portal-requests-internal";
import { linkPatientCas } from "@/lib/portal-link-internal";
import { portalAccountDenial } from "@/lib/portal-identity-internal";
import { sameEmail } from "@/lib/email-match";
import {
  ListPortalLinkRequestsInput,
  PORTAL_LINK_REQUEST_COPY as LINK_COPY,
  ResolvePortalLinkRequestInput,
  type PortalLinkRequestRow,
  type ResolvePortalLinkNeedsConfirm,
  type ResolvePortalLinkRequestInputT,
  type ResolvePortalLinkRequestResult,
} from "@/lib/portal-link-requests-types";

const COPY = {
  invalid: "Datos inválidos.",
  notFound: "Pedido no encontrado.",
  patientNotFound: "Paciente no encontrado.",
  forbidden: "No tenés acceso a los pedidos de este paciente.",
  stale: "El pedido cambió o ya lo resolvió otra persona. Recargá la página para ver la versión actual.",
  badChanges: "El pedido tiene datos que ya no son válidos: rechazalo y pedile al paciente que lo vuelva a enviar.",
} as const;

const Id = z.string().trim().min(1).max(64);

const ListInput = z.object({ patientId: Id }).strict();
const PreviewInput = z.object({ id: Id }).strict();
const DecideInput = z
  .object({
    id: Id,
    expectedUpdatedAt: z.string().datetime(),
    decision: z.enum(["APPROVE", "REJECT"]),
  })
  .strict();

/** Ver la lista y el impacto (solo lectura): `full` o `admin`, como el perfil admin (soporte incluido, P4-S24r). */
const canView = (level: string) => level === "admin" || level === "full";

/**
 * T3c-1b (plan §23.5, #26): deciden `full` o `admin` con `patients.editAdmin` (Titular sin agenda, Admin,
 * Secretaria). Facturación es `admin` pero sin `editAdmin`: aprobar escribe contacto y cobertura de la ficha, que desde
 * T3 ella no edita (`updatePatient`, `setPatientCoverage`). Antes alcanzaba con el nivel `admin`. Ver sigue con
 * `canView`: soporte «vale como la Secretaria» para leer (sin `editAdmin`) y su test pide que liste.
 */
const canDecide = (level: string, caps: ReadonlySet<Capability>) =>
  level === "full" || (level === "admin" && caps.has("patients.editAdmin"));

/** Pedidos PENDING de la ficha (a lo sumo uno: único parcial `PatientChangeRequest_patient_pending_key`). */
export async function listPatientPortalRequests(input: { patientId: string }): Promise<ActionResult<PortalRequestRow[]>> {
  const actor = await getActor();
  const parsed = ListInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const { patientId } = parsed.data;

  type Outcome = { kind: "notfound" } | { kind: "forbidden" } | { kind: "ok"; rows: PortalRequestRow[] };
  const out = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
    const patient = await tx.patient.findFirst({
      where: { id: patientId, tenantId: actor.tenantId },
      select: {
        id: true,
        userId: true,
        phone: true,
        email: true,
        dateOfBirth: true,
        passport: true,
        addressLine: true,
        addressUnit: true,
        addressCity: true,
        addressProvinceCode: true,
        addressPostalCode: true,
        emergency: { orderBy: { id: "asc" }, take: 1, select: { name: true, relation: true, phone: true } },
        coverages: { orderBy: { id: "desc" }, take: 1, select: { insurer: true, planName: true, memberId: true } },
      },
    });
    if (!patient) return { kind: "notfound" };
    if (!canView(await patientAccessFor(actor, patientId, tx))) return { kind: "forbidden" };

    const requests = await tx.patientChangeRequest.findMany({
      where: { tenantId: actor.tenantId, patientId, status: "PENDING" },
      orderBy: { createdAt: "desc" },
      select: { id: true, changes: true, requestedByUserId: true, createdAt: true, updatedAt: true },
    });
    const cov = patient.coverages[0] ?? null;
    const rows: PortalRequestRow[] = [];
    for (const r of requests) {
      const changes = parseStoredChanges(r.changes);
      rows.push({
        id: r.id,
        updatedAt: r.updatedAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
        fields: changes ? changedFieldNames(changes) : [],
        changes,
        current: {
          phone: patient.phone,
          email: patient.email,
          emergencyContact: patient.emergency[0] ?? null,
          coverage: cov ? { insurerName: cov.insurer, planName: cov.planName, memberId: cov.memberId } : null,
          // `dateOfBirth` es fecha de calendario (medianoche UTC, AUDIT §5.11): se lee con slice, sin zona.
          dateOfBirth: patient.dateOfBirth ? patient.dateOfBirth.toISOString().slice(0, 10) : null,
          address: patientAddressFromColumns(patient),
          passport: patient.passport,
        },
        emailApplies: emailApplies(patient.userId, r.requestedByUserId),
        osChanges: changes?.coverage
          ? await coverageChangesOsInTx(tx, actor.tenantId, patientId, changes.coverage)
          : false,
      });
    }
    return { kind: "ok", rows };
  });
  if (out.kind === "notfound") return { ok: false, error: COPY.patientNotFound };
  if (out.kind === "forbidden") return { ok: false, error: COPY.forbidden };
  return { ok: true, data: out.rows };
}

/**
 * Impacto de aprobar: si cambia la OS, cuántos turnos impagos cobran el copago de la cobertura y si se borra un copago
 * propio cargado (`ownCopagoCents`, ES4-Z M2: antes se borraba sin preguntar cuando no había turnos impagos). La UI lo
 * pide con `useConfirm`. Solo lectura. `decidePatientPortalRequest` lo recalcula en su tx.
 */
export async function previewPortalRequestImpact(input: {
  id: string;
}): Promise<ActionResult<{ osChanges: boolean; unpaidCopagoBookings: number; ownCopagoCents: number | null }>> {
  const actor = await getActor();
  const parsed = PreviewInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const { id } = parsed.data;

  type Outcome =
    | { kind: "notfound" }
    | { kind: "forbidden" }
    | { kind: "ok"; osChanges: boolean; unpaidCopagoBookings: number; ownCopagoCents: number | null };
  const out = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
    const req = await tx.patientChangeRequest.findFirst({
      where: { id, tenantId: actor.tenantId, status: "PENDING" },
      select: { patientId: true, changes: true },
    });
    if (!req) return { kind: "notfound" };
    if (!canView(await patientAccessFor(actor, req.patientId, tx))) return { kind: "forbidden" };
    const changes = parseStoredChanges(req.changes);
    const { osChanges, ownCopagoCents } = await coverageImpactInTx(
      tx,
      actor.tenantId,
      req.patientId,
      changes?.coverage
    );
    const unpaidCopagoBookings = osChanges
      ? await countUnpaidCopagoBookingsInTx(tx, actor.tenantId, req.patientId)
      : 0;
    return { kind: "ok", osChanges, unpaidCopagoBookings, ownCopagoCents };
  });
  if (out.kind === "notfound") return { ok: false, error: COPY.notFound };
  if (out.kind === "forbidden") return { ok: false, error: COPY.forbidden };
  return {
    ok: true,
    data: { osChanges: out.osChanges, unpaidCopagoBookings: out.unpaidCopagoBookings, ownCopagoCents: out.ownCopagoCents },
  };
}

/** Aprobar o rechazar un pedido (brief ES4 §3.6). */
export async function decidePatientPortalRequest(input: {
  id: string;
  expectedUpdatedAt: string;
  decision: "APPROVE" | "REJECT";
}): Promise<ActionResult<{ unpaidCopagoBookings: number }>> {
  const actor = await getActor();
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  const parsed = DecideInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: COPY.invalid };
  const caps = await memberCapabilitiesForActor(actor);
  const { id, expectedUpdatedAt, decision } = parsed.data;
  const expected = new Date(expectedUpdatedAt);

  type Outcome =
    | { kind: "notfound" }
    | { kind: "forbidden" }
    | { kind: "stale" }
    | { kind: "invalid"; error: string }
    | { kind: "ok"; patientId: string; unpaidCopagoBookings: number };

  let out: Outcome;
  try {
    out = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
      const req = await tx.patientChangeRequest.findFirst({
        where: { id, tenantId: actor.tenantId },
        select: { patientId: true, status: true, updatedAt: true, changes: true, requestedByUserId: true },
      });
      if (!req) return { kind: "notfound" };
      if (!canDecide(await patientAccessFor(actor, req.patientId, tx), caps)) return { kind: "forbidden" };
      if (req.status !== "PENDING" || +req.updatedAt !== +expected) return { kind: "stale" };

      const changes = parseStoredChanges(req.changes);
      if (decision === "APPROVE" && !changes) return { kind: "invalid", error: COPY.badChanges };

      // CAS: el `updatedAt` que vio el consultorio en el WHERE (READ COMMITTED: si el portal reescribió el pedido entre
      // el SELECT y acá, count = 0 → stale en vez de aprobar valores que nadie vio).
      const cas = await tx.patientChangeRequest.updateMany({
        where: { id, tenantId: actor.tenantId, status: "PENDING", updatedAt: expected },
        data: {
          status: decision === "APPROVE" ? "APPROVED" : "REJECTED",
          decidedById: actor.userId,
          decidedAt: new Date(),
        },
      });
      if (cas.count !== 1) return { kind: "stale" };

      const fields = changes ? changedFieldNames(changes) : [];
      if (decision === "REJECT") {
        await auditInTx(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          action: "patient.portalRequest.reject",
          entity: "Patient",
          entityId: req.patientId,
          payload: { requestId: id, fields },
        });
        return { kind: "ok", patientId: req.patientId, unpaidCopagoBookings: 0 };
      }

      const patient = await tx.patient.findFirst({
        where: { id: req.patientId, tenantId: actor.tenantId },
        select: { userId: true },
      });
      if (!patient) return { kind: "notfound" };
      const applied = await applyPortalRequestInTx(
        tx,
        { tenantId: actor.tenantId, patientId: req.patientId },
        changes!,
        { emailApplies: emailApplies(patient.userId, req.requestedByUserId) }
      );
      await auditInTx(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        action: "patient.portalRequest.approve",
        entity: "Patient",
        entityId: req.patientId,
        payload: {
          requestId: id,
          fields: applied.fields,
          applied: applied.applied,
          ...(applied.skipped.length ? { skipped: applied.skipped } : {}),
          osChanged: applied.osChanged,
          copagoReset: applied.copagoReset,
          unpaidCopagoBookings: applied.unpaidCopagoBookings,
        },
      });
      return { kind: "ok", patientId: req.patientId, unpaidCopagoBookings: applied.unpaidCopagoBookings };
    });
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    if (e instanceof PortalRequestInvalid) return { ok: false, error: e.message };
    // ES4-Z (B5): sin `e.message` — un error de Prisma o de validación puede traer valores del pedido (teléfono,
    // email). Alcanza con el nombre y el código para encontrarlo.
    logger.error("patient.portalRequest.decide.failed", {
      name: e instanceof Error ? e.name : typeof e,
      code: e instanceof Prisma.PrismaClientKnownRequestError ? e.code : undefined,
    });
    throw e;
  }

  if (out.kind === "notfound") return { ok: false, error: COPY.notFound };
  if (out.kind === "forbidden") return { ok: false, error: COPY.forbidden };
  if (out.kind === "stale") return { ok: false, error: COPY.stale };
  if (out.kind === "invalid") return { ok: false, error: out.error };
  revalidatePath(`/pacientes/${out.patientId}`);
  revalidatePath("/pacientes");
  if (decision === "APPROVE") revalidatePath("/agenda");
  return { ok: true, data: { unpaidCopagoBookings: out.unpaidCopagoBookings } };
}

// ─── PP-ACC (W2, R1): pedidos de vínculo al portal ─────────────────────────────────────────────────────────────────

/** Vincular = abrir el portal de la ficha: el mismo nivel que invitar al portal (`sendPatientPortalInvite`, A2a-S08). */
const canLink = (level: string) => level === "full";

/**
 * Pedidos de vínculo PENDING de la ficha (perfil del paciente). Ver: `full` o `admin` (como la bandeja de cambios).
 * El turno de la prueba se lee con `where: { id: bookingId, tenantId }` (B-6: `bookingId` no tiene FK; nada en la base
 * garantiza que sea de este consultorio).
 */
export async function listPortalLinkRequests(input: { patientId: string }): Promise<ActionResult<PortalLinkRequestRow[]>> {
  const actor = await getActor();
  const parsed = ListPortalLinkRequestsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: LINK_COPY.invalid };
  const { patientId } = parsed.data;

  type Outcome = { kind: "notfound" } | { kind: "forbidden" } | { kind: "ok"; rows: PortalLinkRequestRow[] };
  const out = await runWithRls(actor.tenantId, async (tx): Promise<Outcome> => {
    const patient = await tx.patient.findFirst({ where: { id: patientId, tenantId: actor.tenantId }, select: { id: true, email: true } });
    if (!patient) return { kind: "notfound" };
    if (!canView(await patientAccessFor(actor, patientId, tx))) return { kind: "forbidden" };
    const requests = await tx.portalLinkRequest.findMany({
      where: { tenantId: actor.tenantId, patientId, status: "PENDING" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, createdAt: true, bookingId: true, user: { select: { email: true, fullName: true } } },
    });
    const bookingIds = requests.map((r) => r.bookingId).filter((x): x is string => !!x);
    const bookings = bookingIds.length
      ? await tx.booking.findMany({
          where: { id: { in: bookingIds }, tenantId: actor.tenantId },
          select: { id: true, scheduledFor: true },
        })
      : [];
    const when = new Map(bookings.map((b) => [b.id, b.scheduledFor.toISOString()]));
    return {
      kind: "ok",
      rows: requests.map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        account: { email: r.user.email, fullName: r.user.fullName },
        booking: r.bookingId && when.has(r.bookingId) ? { scheduledFor: when.get(r.bookingId)! } : null,
        // M2: lo decide el server con la misma regla del vínculo por email (normalizada); sin email en la ficha, false.
        emailMatches: sameEmail(patient.email, r.user.email),
      })),
    };
  });
  if (out.kind === "notfound") return { ok: false, error: LINK_COPY.patientNotFound };
  if (out.kind === "forbidden") return { ok: false, error: LINK_COPY.forbiddenView };
  return { ok: true, data: out.rows };
}

/**
 * «Vincular» o «Descartar» un pedido de vínculo (R1). `decidedAt` con el reloj de la BASE (handoff de MIG:
 * `decidedAt ≥ createdAt` es CHECK y `createdAt` lo puso otro reloj): `GREATEST(now() AT TIME ZONE 'UTC', "createdAt")`
 * (las columnas son timestamp sin zona escritas en UTC; molde de `clinical_note_guard`). Nunca DELETE (D-PP-20).
 *
 * Vincular, en este orden y en UNA tx de RLS:
 *   1. el pedido `FOR UPDATE` (`id`, `tenantId`, PENDING): un «Descartar» o un segundo «Vincular» simultáneo espera y
 *      después ve el pedido decidido (`stale`);
 *   2. pre-chequeos con copy propio: ficha no archivada; ficha sin otra cuenta; la cuenta no es staff de este
 *      consultorio ni superadmin ni deshabilitada (AUDIT §5.22, C-PP1); la cuenta no tiene otra ficha viva acá;
 *   3. `linkPatientCas` (el CAS único del portal: `userId IS NULL OR = la cuenta`, count 1). Corre en SU tx (canal
 *      service; no se puede componer), con el pedido todavía bloqueado. Si después falla el paso 4, el vínculo queda
 *      hecho y el pedido PENDING: reintentar da `already` y lo cierra (idempotente);
 *   4. pedido → LINKED; los otros PENDING de la misma ficha (de otras cuentas) quedan DISMISSED por el sistema
 *      (`decidedByUserId` NULL): ya no se pueden vincular y solo ensuciarían el perfil.
 * «Si la ficha ya tiene `userId`, rechazo» (CAS): de otra cuenta → `alreadyLinked` y el pedido queda PENDING (lo
 * descarta alguien que hable con el paciente). De la misma cuenta → se cierra como LINKED.
 *
 * Fixer de PP-W2:
 *   - M3: la cuenta se mira con `portalAccountDenial` (canal service, TODAS las membresías), no solo con la Membership
 *     de este consultorio: con RLS un profesional de OTRO consultorio no aparecía como staff y se vinculaba (C-PP1);
 *   - M2: si el email de la cuenta no es el de la ficha (o la ficha no tiene email), «Vincular» exige
 *     `confirmMismatch: true`; si no, `{ ok: false, code: "needsMismatchConfirm" }` sin escribir. El pedido lo crea
 *     una CUENTA (dispositivo compartido, DNI ajeno): el staff tiene que mirar antes de abrirle la ficha.
 */
export async function resolvePortalLinkRequest(
  input: ResolvePortalLinkRequestInputT
): Promise<ActionResult<ResolvePortalLinkRequestResult> | ResolvePortalLinkNeedsConfirm> {
  const actor = await getActor();
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  const parsed = ResolvePortalLinkRequestInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: LINK_COPY.invalid };
  const caps = await memberCapabilitiesForActor(actor);
  const { id, decision, confirmMismatch } = parsed.data;
  const tenantId = actor.tenantId;

  type Outcome = { kind: "error"; error: string } | { kind: "confirm" } | { kind: "ok"; patientId: string };
  const fail = (error: string): Outcome => ({ kind: "error", error });

  let out: Outcome;
  try {
    out = await runWithRls(tenantId, async (tx): Promise<Outcome> => {
      const locked = await tx.$queryRaw<{ patientId: string; userId: string; status: string }[]>`
        SELECT "patientId", "userId", "status" FROM "PortalLinkRequest"
        WHERE "id" = ${id} AND "tenantId" = ${tenantId}
        FOR UPDATE`;
      const req = locked[0];
      if (!req) return fail(LINK_COPY.notFound);
      const level = await patientAccessFor(actor, req.patientId, tx);
      if (decision === "LINK" ? !canLink(level) : !canDecide(level, caps)) {
        return fail(decision === "LINK" ? LINK_COPY.forbiddenLink : LINK_COPY.forbiddenDismiss);
      }
      if (req.status !== "PENDING") return fail(LINK_COPY.stale);

      if (decision === "LINK") {
        const patient = await tx.patient.findFirst({
          where: { id: req.patientId, tenantId },
          select: { userId: true, archivedAt: true, email: true },
        });
        if (!patient) return fail(LINK_COPY.patientNotFound);
        if (patient.archivedAt) return fail(LINK_COPY.archived);
        if (patient.userId && patient.userId !== req.userId) return fail(LINK_COPY.alreadyLinked);
        // M3: `portalAccountDenial` va por el canal service (otra conexión, como `linkPatientCas` abajo): la Membership
        // de OTROS consultorios no se ve con el GUC de éste. `staffHere` sigue (misma tx, ya bloqueada).
        const [account, staffHere, otherHere, denied] = await Promise.all([
          tx.userProfile.findFirst({
            where: { id: req.userId },
            select: { disabledAt: true, isPlatformAdmin: true, email: true },
          }),
          tx.membership.findFirst({ where: { tenantId, userId: req.userId }, select: { id: true } }),
          tx.patient.findFirst({
            where: { tenantId, userId: req.userId, archivedAt: null, NOT: { id: req.patientId } },
            select: { id: true },
          }),
          portalAccountDenial(req.userId),
        ]);
        if (!account || account.disabledAt || account.isPlatformAdmin || staffHere || denied !== null) {
          return fail(LINK_COPY.accountNotPatient);
        }
        if (otherHere) return fail(LINK_COPY.accountHasOther);
        // M2: último chequeo antes de escribir (los rechazos de arriba se ven primero). La ficha ya de esta cuenta no
        // pide nada: solo se cierra el pedido.
        if (patient.userId !== req.userId && !sameEmail(patient.email, account.email) && confirmMismatch !== true) {
          return { kind: "confirm" };
        }
        const linked = await linkPatientCas({ userId: req.userId, tenantId, patientId: req.patientId });
        if (linked === "conflict") return fail(LINK_COPY.conflict);
      }

      const status = decision === "LINK" ? "LINKED" : "DISMISSED";
      const done = await tx.$executeRaw`
        UPDATE "PortalLinkRequest"
        SET "status" = ${status}, "decidedByUserId" = ${actor.userId},
            "decidedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt")
        WHERE "id" = ${id} AND "tenantId" = ${tenantId} AND "status" = 'PENDING'`;
      if (done !== 1) return fail(LINK_COPY.stale);
      let autoDismissed = 0;
      if (decision === "LINK") {
        autoDismissed = await tx.$executeRaw`
          UPDATE "PortalLinkRequest"
          SET "status" = 'DISMISSED', "decidedByUserId" = NULL,
              "decidedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt")
          WHERE "tenantId" = ${tenantId} AND "patientId" = ${req.patientId} AND "status" = 'PENDING' AND "id" <> ${id}`;
      }
      // Sin email ni nombre de la cuenta en el audit: alcanzan los ids (C-PP6).
      await auditInTx(tx, {
        tenantId,
        actorId: actor.userId,
        action: decision === "LINK" ? "patient.portalLinkRequest.link" : "patient.portalLinkRequest.dismiss",
        entity: "Patient",
        entityId: req.patientId,
        payload: { requestId: id, ...(autoDismissed ? { autoDismissed } : {}) },
      });
      return { kind: "ok", patientId: req.patientId };
    });
  } catch (e) {
    const ro = readOnlyFailure(e);
    if (ro) return ro;
    logger.error("patient.portalLinkRequest.resolve.failed", {
      name: e instanceof Error ? e.name : typeof e,
      code: e instanceof Prisma.PrismaClientKnownRequestError ? e.code : undefined,
    });
    throw e;
  }
  if (out.kind === "error") return { ok: false, error: out.error };
  if (out.kind === "confirm") return { ok: false, error: LINK_COPY.needsMismatchConfirm, code: "needsMismatchConfirm" };
  revalidatePath(`/pacientes/${out.patientId}`);
  return { ok: true, data: { status: decision === "LINK" ? "LINKED" : "DISMISSED" } };
}

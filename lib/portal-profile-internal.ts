import "server-only";
/**
 * ES4 S24d · «Mis datos» del portal: lectura del perfil y escritura del pedido de cambio (brief §4 fila S24d, §3.5).
 *
 * Por qué el portal NO escribe la ficha: el teléfono, el email, el contacto de emergencia y la obra social los usa el
 * consultorio para cobrar (la cobertura decide el copago, `lib/copago.ts`) y para avisar. Un cambio directo desde el
 * portal cambiaría el copago de turnos impagos sin que nadie lo vea. El paciente deja un pedido
 * (`PatientChangeRequest` PENDING, M1) y el consultorio lo aprueba o lo rechaza (S24r). Lo fija el test de grep de
 * `tests/integration/portal-profile.test.ts`.
 *
 * Canal `prismaService` (BYPASSRLS, sin Actor): cada query lleva el par `tenantId` + `patientId` que sale de
 * `requirePortalPatient` / `listPortalPatients` (nunca de la entrada).
 *
 * Una sola PENDING por ficha (único parcial `PatientChangeRequest_patient_pending_key`, M1). Escritura:
 *   1. se lee la PENDING;
 *   2. sin PENDING → INSERT; si otra request la creó en el medio, el INSERT tira P2002 del parcial → se reintenta y la
 *      segunda vuelta la encuentra y hace UPDATE;
 *   3. con PENDING → UPDATE con CAS de `updatedAt` (`updateMany` con count 1): si el consultorio la decidió o la pisó
 *      otra pestaña entre la lectura y el write, count 0 → se reintenta sobre lo que haya ahora.
 *   Máximo 3 vueltas; después «probá de nuevo» (nunca un 500).
 * El UPDATE FUSIONA por campo (lo nuevo pisa lo viejo, lo que no se toca queda): pedir el teléfono y después la obra
 * social deja un pedido con los dos, no solo el último. Si lo guardado no valida contra el contrato (no debería: solo
 * lo escribe esta función), se reemplaza en vez de arrastrarlo.
 */
import { Prisma } from "@prisma/client";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS). Ver lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import {
  getPortalUser,
  listPortalPatients,
  requirePortalPatient,
  type PortalPatientRef,
} from "@/lib/portal-identity-internal";
import {
  PortalPendingChanges,
  accountPropagationChanges,
  changedFieldNames,
  patientAddressFromColumns,
  pendingAddressFromAccount,
  pendingAddressText,
  type AccountPropagationSnapshot,
  type PortalPendingChangesT,
} from "@/lib/portal-pending-changes";
import {
  PORTAL_PROFILE_FIELD_LABELS,
  type PortalClinicProfileDTO,
  type PortalProfileDTO,
} from "@/lib/portal-profile-types";
import type { PropagationResult } from "@/lib/patient-user-profile-types";
import { notifyTenantOwners } from "@/lib/notifications-internal";
import { rateLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { liveAddresses, propagationClinics } from "@/lib/patient-user-profile-internal";

/** Vueltas del CAS antes de rendirse. Tres alcanzan para dos carreras seguidas; más sería un loop contra un bug. */
const MAX_ATTEMPTS = 3;

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

/** Lo nuevo pisa lo viejo campo por campo; si lo guardado no cumple el contrato, se descarta. */
export function mergePendingChanges(stored: unknown, next: PortalPendingChangesT): PortalPendingChangesT {
  const prev = PortalPendingChanges.safeParse(stored);
  return prev.success ? { ...prev.data, ...next } : next;
}

export type PendingWriteResult =
  | { ok: true; mode: "created" | "updated"; fields: string[] }
  | { ok: false; reason: "busy" | "invalid" };

/** Escribe el pedido de cambio de la ficha del ref (INSERT o UPDATE de la PENDING, con CAS). Nunca toca `Patient`. */
export async function upsertPendingChangeRequest(
  ref: Pick<PortalPatientRef, "tenantId" | "patientId" | "userId">,
  changes: PortalPendingChangesT
): Promise<PendingWriteResult> {
  const { tenantId, patientId, userId } = ref;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const current = await prisma.patientChangeRequest.findFirst({
      where: { tenantId, patientId, status: "PENDING" },
      select: { id: true, changes: true, updatedAt: true },
    });

    if (!current) {
      try {
        await prisma.patientChangeRequest.create({
          data: { tenantId, patientId, changes: changes as Prisma.InputJsonValue, requestedByUserId: userId },
        });
        return { ok: true, mode: "created", fields: changedFieldNames(changes) };
      } catch (e) {
        // Otra request creó la PENDING entre la lectura y el INSERT (único parcial): la próxima vuelta la actualiza.
        if (isUniqueViolation(e)) continue;
        throw e;
      }
    }

    // La fusión vuelve a pasar por el contrato: dos pedidos chicos podrían, juntos, pasarse del tope de bytes.
    const merged = PortalPendingChanges.safeParse(mergePendingChanges(current.changes, changes));
    if (!merged.success) return { ok: false, reason: "invalid" };
    const { count } = await prisma.patientChangeRequest.updateMany({
      where: { id: current.id, tenantId, patientId, status: "PENDING", updatedAt: current.updatedAt },
      data: { changes: merged.data as Prisma.InputJsonValue, requestedByUserId: userId },
    });
    if (count === 1) return { ok: true, mode: "updated", fields: changedFieldNames(merged.data) };
    // count 0: la decidió el consultorio o la cambió otra pestaña → otra vuelta sobre el estado nuevo.
  }
  return { ok: false, reason: "busy" };
}

/**
 * DTO de «Mis datos» (allowlist del contrato §3.5): cuenta, consultorios vinculados y nombres de los campos con un
 * pedido abierto. null = sin sesión verificada. Staff → sin consultorios (AUDIT §5.22: staff ≠ paciente).
 */
export async function loadPortalProfile(): Promise<PortalProfileDTO | null> {
  const me = await getPortalUser();
  if (!me) return null;
  const refs = me.isStaff ? [] : await listPortalPatients(me.id);
  const bySlug = new Map(refs.map((r) => [r.patientId, r.tenant.slug]));
  const pendingRows = refs.length
    ? await prisma.patientChangeRequest.findMany({
        // Pares (tenantId, patientId) de las fichas vinculadas: nunca solo por patientId.
        where: { status: "PENDING", OR: refs.map((r) => ({ tenantId: r.tenantId, patientId: r.patientId })) },
        select: { patientId: true, changes: true, updatedAt: true },
      })
    : [];

  return {
    email: me.email,
    fullName: me.fullName,
    tenants: refs.map((r) => ({
      slug: r.tenant.slug,
      name: r.tenant.name,
      patientName: `${r.patient.firstName} ${r.patient.lastName}`.trim(),
      // Turnero prendido Y consultorio abierto: con el consultorio suspendido el turnero tampoco toma reservas, y un
      // «Reservar turno» que termina en «no disponible» es peor que no mostrarlo.
      canBook: r.modules.has("turneroPublico") && r.surfacesOpen,
    })),
    pending: pendingRows.flatMap((row) => {
      const slug = bySlug.get(row.patientId);
      const parsed = PortalPendingChanges.safeParse(row.changes);
      if (!slug || !parsed.success) return [];
      return [{ slug, fields: changedFieldNames(parsed.data), updatedAt: row.updatedAt.toISOString() }];
    }),
  };
}

// ─── PP-ACC (W2): aviso al equipo, propagación desde la cuenta y Perfil del consultorio ──────────────────────────────

/**
 * Tope de avisos al equipo por (cuenta, consultorio): 3 por hora, la misma clave que `requestPortalProfileChange`
 * (S24d). Es el aviso lo que se limita, no el pedido: el pedido es UNO por ficha y se fusiona, así que no crece; la
 * campana sí se llenaría con un loop de guardados.
 */
const NOTIFY_LIMIT = { limit: 3, windowMs: 3_600_000 } as const;
export const portalProfileRateKey = (userId: string, tenantId: string) => `portal-profile:${userId}:${tenantId}`;

/**
 * Campana del consultorio por un pedido de cambio: profesional asignado, OWNER/ADMIN y quien opera la agenda de todos
 * (ES4-D9, ES4-Z b7). Con los NOMBRES de los campos, nunca valores (C-PP6). Nunca tira (`notifyTenantOwners`).
 */
export async function notifyPortalProfileChange(
  ref: Pick<PortalPatientRef, "tenantId" | "patientId" | "patient">,
  fields: readonly string[],
  origin: "portal" | "account"
): Promise<void> {
  const patientName = `${ref.patient.firstName} ${ref.patient.lastName}`.trim();
  const labels = fields.map((f) => PORTAL_PROFILE_FIELD_LABELS[f] ?? f).join(", ");
  await notifyTenantOwners({
    tenantId: ref.tenantId,
    kind: "SYSTEM",
    title: `${patientName} pidió actualizar sus datos`,
    body:
      origin === "account"
        ? `Desde su cuenta del portal: ${labels}. Revisalo en su ficha para aprobarlo.`
        : `Desde el portal: ${labels}. Revisalo en su ficha para aprobarlo.`,
    link: `/pacientes/${ref.patientId}`,
    alsoPractitionerId: ref.patient.assignedPractitionerId ?? undefined,
    alsoAgendaOperators: true,
  });
}

/**
 * D-PP-12/13: después de guardar la cuenta, un pedido de cambio opt-in a cada consultorio elegido. Solo lo que cambió
 * (`accountPropagationChanges`: nunca nombre, DNI ni email). Un pedido por ficha: `upsertPendingChangeRequest` fusiona
 * con el PENDING abierto (lo nuevo pisa campo por campo), así que el consultorio siempre ve UN pedido con lo último.
 *
 * Autorización: los consultorios salen de las fichas VINCULADAS por `userId` (`listPortalPatients`, la misma regla que
 * `requirePortalPatient`); un slug que no es del paciente, de una ficha archivada o de un consultorio suspendido se
 * descarta en silencio (nunca crea un pedido ni dice si existe). Va DESPUÉS del commit de la cuenta: si un pedido
 * falla, la cuenta queda guardada y el resultado no lo lista en `sentTo` (la pantalla dice a quién se mandó).
 */
export async function propagateAccountChange(
  userId: string,
  slugs: readonly string[],
  snap: { before: AccountPropagationSnapshot; after: AccountPropagationSnapshot }
): Promise<PropagationResult> {
  const none: PropagationResult = { sentTo: [], fields: [] };
  if (slugs.length === 0) return none;
  const raw = accountPropagationChanges(snap);
  if (!raw) return none;
  // Mismas reglas que un pedido del portal (topes, `.strict()`): si no pasa, no se manda (no debería: los valores
  // salen de los schemas de la cuenta, que son iguales o más estrictos).
  const parsed = PortalPendingChanges.safeParse(raw);
  if (!parsed.success) {
    logger.warn("portal.account.propagate_skipped", { reason: "invalid" });
    return none;
  }
  const wanted = new Set(slugs);
  const refs = (await propagationClinics(userId)).filter((r) => wanted.has(r.tenant.slug));
  const sentTo: PropagationResult["sentTo"] = [];
  for (const ref of refs) {
    const r = await upsertPendingChangeRequest(ref, parsed.data);
    if (!r.ok) {
      logger.warn("portal.account.propagate_refused", { tenantSlug: ref.tenant.slug, reason: r.reason });
      continue;
    }
    sentTo.push({ slug: ref.tenant.slug, name: ref.tenant.name });
    const rl = await rateLimit(portalProfileRateKey(ref.userId, ref.tenantId), NOTIFY_LIMIT);
    if (rl.ok) await notifyPortalProfileChange(ref, r.fields, "account");
    logger.info("portal.account.propagated", { tenantSlug: ref.tenant.slug, mode: r.mode, fields: changedFieldNames(parsed.data) });
  }
  return { sentTo, fields: sentTo.length ? changedFieldNames(parsed.data) : [] };
}

/**
 * Perfil dentro de un consultorio (§5.1): los datos de la ficha de ESTE consultorio + el pedido abierto + los
 * domicilios de la cuenta (para elegir cuál mandar). null = sin ficha vinculada (o staff, o slug ajeno).
 * Lecturas acotadas por el par `tenantId` + `patientId` del ref (nunca de la entrada) y la cuenta por `userId`.
 */
export async function loadPortalClinicProfile(slug: string): Promise<PortalClinicProfileDTO | null> {
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  const { tenantId, patientId } = ref;
  const [patient, pendingRow, addresses] = await Promise.all([
    prisma.patient.findFirst({
      where: { id: patientId, tenantId, userId: ref.userId },
      select: {
        firstName: true,
        lastName: true,
        documentId: true,
        passport: true,
        phone: true,
        email: true,
        dateOfBirth: true,
        addressLine: true,
        addressUnit: true,
        addressCity: true,
        addressProvinceCode: true,
        addressPostalCode: true,
        // Misma fila «activa» que lee el copago y la bandeja del consultorio (id desc / id asc).
        coverages: { orderBy: { id: "desc" }, take: 1, select: { insurer: true, planName: true, memberId: true } },
        emergency: { orderBy: { id: "asc" }, take: 1, select: { name: true, relation: true, phone: true } },
      },
    }),
    prisma.patientChangeRequest.findFirst({
      where: { tenantId, patientId, status: "PENDING" },
      select: { changes: true, updatedAt: true },
    }),
    liveAddresses(ref.userId),
  ]);
  if (!patient) return null;
  const cov = patient.coverages[0] ?? null;
  const pending = pendingRow ? PortalPendingChanges.safeParse(pendingRow.changes) : null;
  return {
    slug: ref.tenant.slug,
    clinicName: ref.tenant.name,
    canRequestChanges: ref.surfacesOpen,
    patient: {
      firstName: patient.firstName,
      lastName: patient.lastName,
      documentId: patient.documentId,
      passport: patient.passport,
      phone: patient.phone,
      email: patient.email,
      // Fecha de calendario (medianoche UTC, AUDIT §5.11): slice, sin zona.
      dateOfBirth: patient.dateOfBirth ? patient.dateOfBirth.toISOString().slice(0, 10) : null,
      coverage: cov ? { insurerName: cov.insurer, planName: cov.planName, memberId: cov.memberId } : null,
      address: patientAddressFromColumns(patient),
      emergencyContact: patient.emergency[0] ?? null,
    },
    pending:
      pendingRow && pending?.success
        ? {
            fields: changedFieldNames(pending.data),
            changes: pending.data,
            updatedAt: pendingRow.updatedAt.toISOString(),
          }
        : null,
    accountAddresses: addresses.map((a) => ({
      id: a.id,
      text: pendingAddressText(pendingAddressFromAccount(a)!),
      label: a.label,
      isPrimary: a.isPrimary,
    })),
  };
}


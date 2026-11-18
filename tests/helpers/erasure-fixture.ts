/**
 * CF6c · SUP-SCOPE (W1) · fixture de la supresión a pedido (ADR-054). La usan `cf6-sup-scope` (SUP-SCOPE), `cf6-sup-erasure`
 * (SUP-ERASE, `[CF6-ERASE1..15]`) y la E2E de SUP-E2E. Contratos: C-SUP1, C-SUP3 (con P0C-8), C-SUP4 y C-SUP5 de
 * `wip-20/cf6-design-sup-leg.md`.
 *
 * Dos piezas:
 *  1. `createErasureFixture(db, opts)`: una CUENTA del portal `U` con fichas en TRES consultorios —A borrable (nunca
 *     atendida, ni cobrada, ni debe), B con HC (una evolución) y C con plata (un turno cobrado a mano)— y CENTINELAS en
 *     toda columna de texto / JSON de cada fila que crea. Hay un centinela por dueño (`sentinels.account`, `.A`, `.B`, `.C`):
 *     después de la supresión, un barrido por `information_schema` tiene que dar 0 apariciones de `account` y de `A` (salvo
 *     lo que C-SUP5 + P0C-10 dejan) y las de `B` y `C` intactas.
 *  2. `seedErasureEvidence(db, ctx, patientId, code)`: UNA fila real por cada código de C-SUP3 (lo que obliga a conservar),
 *     con las FKs, CHECKs y guards de la base vivos (sin modo réplica): un fixture inválido tira, no se esconde.
 *
 * Centinelas: 8 caracteres `[a-z0-9]` (`zq` + dueño + 5 al azar), para que entren en los CHECK más estrechos (código postal
 * `^[A-Za-z0-9]{4,8}$`, DNI del portal). Buscalos sin distinguir mayúsculas.
 *
 * Todo con el cliente OWNER (BYPASSRLS): los fixtures nunca pasan por la app. `cleanup()` limpia pedidos y tickets
 * (`cleanupErasureRequests`), los tres consultorios (`deleteTenantDeep`) y la cuenta si quedó (modo réplica para lo que es
 * solo inserción). Datos sintéticos. NO es un `.test.ts`: la corrida unit nunca lo importa.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { LEGAL_VERSION } from "@/lib/legal";
import type { ErasureEvidenceReason } from "@/lib/patient-erasure-types";
import { cleanupErasureRequests } from "@/tests/helpers/erasure-cleanup";
import { addPlanSession } from "@/tests/helpers/plan-factory";
import {
  addPractitioner,
  createEphemeralTenant,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const DAY = 86_400_000;
const NOW_SQL = `(now() AT TIME ZONE 'UTC')`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const rand5 = () =>
  Array.from(randomBytes(5), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

export type ErasureSentinels = { account: string; A: string; B: string; C: string };

/** Un centinela por dueño, distintos entre sí y de cualquier otra corrida. */
export function erasureSentinels(): ErasureSentinels {
  return { account: `zqu${rand5()}`, A: `zqa${rand5()}`, B: `zqb${rand5()}`, C: `zqc${rand5()}` };
}

// ─── Piezas sueltas ─────────────────────────────────────────────────────────────────────────────────────────────────

export type PortalAccountOpts = {
  /** Centinela de las columnas de la cuenta (default: uno nuevo). */
  sentinel?: string;
  /** Archivada como «Eliminar mi cuenta» (archivedAt + `portal_self` + disabledAt), como la deja SUP-ARCH. */
  archived?: boolean;
};

/**
 * Cuenta del portal `U` (sin membresías): UserProfile + PatientUserProfile + un domicilio + un dispositivo push, con el
 * centinela en cada texto. El id empieza con `test-user-` (lo reconoce el sweep de huérfanos).
 */
export async function addPortalAccount(
  db: PrismaClient,
  opts: PortalAccountOpts = {}
): Promise<{ userId: string; email: string; sentinel: string }> {
  const s = opts.sentinel ?? `zqu${rand5()}`;
  const userId = `test-user-sup-${uniqueSuffix()}`;
  const email = `${s}@test.local`;
  const at = new Date();
  await db.userProfile.create({
    data: {
      id: userId,
      email,
      fullName: `Titular ${s}`,
      avatarUrl: `https://avatars.test/${s}.png`,
      ...(opts.archived
        ? { archivedAt: at, archivedReason: "portal_self", disabledAt: at, disabledReason: "portal_account_archived" }
        : {}),
    },
  });
  await db.patientUserProfile.create({
    data: {
      userId,
      firstName: `Ana ${s}`,
      lastName: `Paz ${s}`,
      documentId: s,
      phone: `11-${s}`,
      billingName: `Factura ${s}`,
      billingTaxId: "20123456789",
      termsVersion: LEGAL_VERSION,
      termsAcceptedAt: at,
      ...(opts.archived ? { archivedAt: at } : {}),
    },
  });
  await db.patientUserAddress.create({
    data: {
      userId,
      label: `Casa ${s}`,
      line: `Calle ${s} 123`,
      unit: `Depto ${s}`,
      city: `Ciudad ${s}`,
      provinceCode: "B",
      postalCode: s,
      notes: `Timbre ${s}`,
      isPrimary: true,
      ...(opts.archived ? { archivedAt: at, archivedReason: "account" } : {}),
    },
  });
  await db.pushSubscription.create({
    data: {
      userId,
      endpoint: `https://push.test/${s}/${randomUUID()}`,
      p256dh: "B".padEnd(87, "A"),
      auth: "A".padEnd(22, "b"),
      label: `Teléfono ${s}`,
    },
  });
  return { userId, email, sentinel: s };
}

/** Ficha del consultorio `t` vinculada a la cuenta (o con el rastro de una cuenta archivada), con el centinela en cada texto. */
export async function addLinkedPatient(
  db: PrismaClient,
  t: EphemeralTenant,
  o: {
    userId: string;
    sentinel: string;
    /** `UNLINKED` = `userId` NULL + rastro `portalUnlinkedUserId/At` (como la deja «Eliminar mi cuenta»). */
    link?: "LINKED" | "UNLINKED";
    /** Texto en `notes` / `diagnosis*` (= LEGACY_TEXT): solo para las fichas que se conservan por otra cosa. */
    legacyText?: boolean;
  }
): Promise<string> {
  const s = o.sentinel;
  const unlinked = o.link === "UNLINKED";
  const at = new Date();
  const p = await db.patient.create({
    data: {
      tenantId: t.tenantId,
      userId: unlinked ? null : o.userId,
      ...(unlinked ? { portalUnlinkedUserId: o.userId, portalUnlinkedAt: at } : {}),
      firstName: `Ana ${s}`,
      lastName: `Paz ${s}`,
      email: `${s}@test.local`,
      phone: `11-${s}`,
      documentId: `DNI-${s}`,
      sex: "FEMALE",
      addressLine: `Calle ${s} 123`,
      addressUnit: `Depto ${s}`,
      addressCity: `Ciudad ${s}`,
      addressProvinceCode: "B",
      addressPostalCode: s,
      addressUpdatedAt: at,
      otherPhones: [`15-${s}`],
      otherEmails: [`otro-${s}@test.local`],
      assignedPractitionerId: t.practitionerId,
      ...(o.legacyText ? { notes: `Notas ${s}`, diagnosisTitle: `Dx ${s}`, diagnosisNote: `Detalle ${s}` } : {}),
    },
    select: { id: true },
  });
  return p.id;
}

/** Turno del paciente (futuro por defecto) con el centinela en sus textos. Los cierres llevan su rastro (CHECK). */
export async function addSentinelBooking(
  db: PrismaClient,
  t: EphemeralTenant,
  patientId: string,
  o: {
    sentinel: string;
    status?: "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";
    /** Días desde hoy (negativo = pasado). Default +3. */
    days?: number;
    data?: Record<string, unknown>;
  }
): Promise<string> {
  const status = o.status ?? "CONFIRMED";
  const when = new Date(Date.now() + (o.days ?? 3) * DAY + Math.floor(Math.random() * 600) * 60_000);
  const b = await db.booking.create({
    data: {
      tenantId: t.tenantId,
      patientId,
      practitionerId: t.practitionerId,
      serviceId: t.serviceId,
      scheduledFor: when,
      durationMin: 45,
      status,
      idempotencyKey: `sup-${randomUUID()}`,
      notes: `Nota del turno ${o.sentinel}`,
      title: `Turno ${o.sentinel}`,
      description: `Descripción ${o.sentinel}`,
      ...(status === "CANCELLED" ? { cancelledAt: new Date(), cancelSource: "STAFF", cancelledByUserId: t.userId } : {}),
      ...(status === "NO_SHOW" ? { noShowAt: new Date(), noShowByUserId: t.userId } : {}),
      ...(o.data ?? {}),
    },
    select: { id: true },
  });
  return b.id;
}

// ─── Evidencia de C-SUP3 (una fila real por código) ─────────────────────────────────────────────────────────────────

/** Contexto del consultorio donde se siembra la evidencia (perezoso: profesional extra, cuenta de MP, regla de ausencia). */
export type EvidenceCtx = {
  t: EphemeralTenant;
  /** Segundo profesional (grantee de un grant AUTHOR). */
  other?: { userId: string; practitionerId: string };
  mpAccountId?: string;
  absenceRuleId?: string;
  planRuleId?: string;
};

export function evidenceCtx(t: EphemeralTenant): EvidenceCtx {
  return { t };
}

async function clinicalNote(db: PrismaClient, t: EphemeralTenant, patientId: string, body = "Evolución"): Promise<string> {
  const n = await db.clinicalNote.create({
    data: {
      tenantId: t.tenantId,
      patientId,
      body,
      occurredAt: new Date(Date.now() - DAY),
      authorUserId: t.userId,
      authorPractitionerId: t.practitionerId,
      authorName: "Kine Titular",
      idempotencyKey: `sup-${randomUUID()}`,
    },
    select: { id: true },
  });
  return n.id;
}

async function mpAccount(db: PrismaClient, c: EvidenceCtx): Promise<string> {
  if (!c.mpAccountId) {
    c.mpAccountId = (
      await db.mpAccount.create({
        data: {
          tenantId: c.t.tenantId,
          practitionerId: c.t.practitionerId,
          kind: "PRACTITIONER",
          mpUserId: "123456",
          liveMode: false,
          webhookRef: randomUUID().replace(/-/g, "").slice(0, 22),
          connectedByUserId: c.t.userId,
          connectedAt: new Date(),
        },
        select: { id: true },
      })
    ).id;
  }
  return c.mpAccountId;
}

async function absenceRule(db: PrismaClient, c: EvidenceCtx): Promise<string> {
  if (!c.absenceRuleId) {
    c.absenceRuleId = (
      await db.absenceFeeRule.create({
        data: {
          tenantId: c.t.tenantId,
          practitionerId: null,
          active: true,
          amountKind: "FIXED",
          fixedCents: 1_000_00,
          percentBps: null,
          onNoShow: true,
          onLateCancel: false,
          chargeViaMp: false,
          effectiveFrom: new Date(Date.now() - 30 * DAY),
          effectiveTo: null,
        },
        select: { id: true },
      })
    ).id;
  }
  return c.absenceRuleId;
}

/** Regla de seña y multa del plan (M38), del consultorio. */
export async function planRule(db: PrismaClient, c: EvidenceCtx): Promise<string> {
  if (!c.planRuleId) {
    const id = `sup-rule-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PlanPolicyRule" (id, "tenantId", "practitionerId", "depositKind", "depositFixedCents", "depositPercentBps",
         "feeKind", "feeFixedCents", "feePercentBps", "feeOnNoShow", "feeOnLateCancel", "chargeViaMp", "effectiveFrom", "createdByUserId")
       VALUES ($1, $2, NULL, 'PERCENT', NULL, 2000, 'PERCENT', NULL, 10000, true, true, true, '2026-01-01 00:00:00'::timestamp, $3)`,
      id,
      c.t.tenantId,
      c.t.userId
    );
    c.planRuleId = id;
  }
  return c.planRuleId;
}

/** Plan de tratamiento (opcionalmente con la regla de M38) y `n` turnos de plan con su sesión. */
export async function addPlanWithBookings(
  db: PrismaClient,
  c: EvidenceCtx,
  patientId: string,
  o: { withRule?: boolean; bookings?: { status: "CONFIRMED" | "NO_SHOW"; days: number }[] } = {}
): Promise<{ programId: string; bookingIds: string[] }> {
  const ruleId = o.withRule ? await planRule(db, c) : null;
  const p = await db.treatmentProgram.create({
    data: {
      tenantId: c.t.tenantId,
      patientId,
      title: `Plan ${uniqueSuffix()}`,
      totalSessions: 4,
      frequency: 1,
      startDate: new Date(),
      discipline: "KINESIOLOGY",
      practitionerId: c.t.practitionerId,
      serviceId: c.t.serviceId,
      pricingMode: "PER_SESSION",
      pricePerSessionCents: 10_000_00,
      planRuleId: ruleId,
    },
    select: { id: true },
  });
  const bookingIds: string[] = [];
  let i = 0;
  for (const b of o.bookings ?? []) {
    i += 1;
    const when = new Date(Date.now() + b.days * DAY + i * 60_000);
    const sessionId = await addPlanSession(db, p.id, { index: i, practitionerId: c.t.practitionerId, scheduledFor: when, priceCents: 10_000_00 });
    const bk = await db.booking.create({
      data: {
        tenantId: c.t.tenantId,
        patientId,
        practitionerId: c.t.practitionerId,
        serviceId: c.t.serviceId,
        scheduledFor: when,
        durationMin: 45,
        status: b.status,
        copagoCents: 10_000_00,
        pricedByPlan: true,
        programId: p.id,
        sessionId,
        idempotencyKey: randomUUID(),
        ...(b.status === "NO_SHOW" ? { noShowAt: new Date(), noShowByUserId: c.t.userId } : {}),
      },
      select: { id: true },
    });
    bookingIds.push(bk.id);
  }
  return { programId: p.id, bookingIds };
}

/** La seña del plan (M38): PENDING, o cobrada a mano en efectivo (`paid`). Molde `cf6-psm-bk`. */
export async function addPlanDeposit(
  db: PrismaClient,
  c: EvidenceCtx,
  p: { programId: string; patientId: string },
  o: { paid?: boolean } = {}
): Promise<string> {
  const ruleId = await planRule(db, c);
  const id = `sup-dep-${uniqueSuffix()}`;
  await db.$executeRawUnsafe(
    `INSERT INTO "PlanDeposit" (id, "tenantId", "programId", "patientId", "practitionerId", "planRuleId", "amountCents",
       "idempotencyKey", "createdByUserId", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_SQL})`,
    id, c.t.tenantId, p.programId, p.patientId, c.t.practitionerId, ruleId, 20_000_00, `plandep:${p.programId}`, c.t.userId
  );
  if (o.paid) {
    await db.$executeRawUnsafe(
      `UPDATE "PlanDeposit" SET status = 'PAID', "paidAt" = ${NOW_SQL}, "paidVia" = 'MANUAL', "paymentMethod" = 'CASH',
         "collectedById" = $2, "updatedAt" = ${NOW_SQL} WHERE id = $1`,
      id,
      c.t.userId
    );
  }
  return id;
}

/** Asignación de la seña cobrada a mano a un turno del plan: `chargeId` NULL, `depositId` lleno (P0C-8 b). */
export async function addDepositAllocation(
  db: PrismaClient,
  c: EvidenceCtx,
  o: { depositId: string; programId: string; patientId: string; bookingId: string }
): Promise<string> {
  const id = `sup-al-${uniqueSuffix()}`;
  await db.$executeRawUnsafe(
    `INSERT INTO "OnlineChargeAllocation" (id, "tenantId", "depositId", "programId", "patientId", "bookingId", cents, "createdByUserId")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    id, c.t.tenantId, o.depositId, o.programId, o.patientId, o.bookingId, 10_000_00, c.t.userId
  );
  return id;
}

/** Cargo por ausencia PENDING sobre un turno NO_SHOW: de la regla del consultorio (BC3) o de la del plan (M38). */
export async function addBookingFee(
  db: PrismaClient,
  c: EvidenceCtx,
  o: { bookingId: string; patientId: string; planRuleId?: string }
): Promise<string> {
  const ruleId = o.planRuleId ? null : await absenceRule(db, c);
  const id = `sup-fee-${uniqueSuffix()}`;
  await db.$executeRawUnsafe(
    `INSERT INTO "BookingFee" (id, "tenantId", "bookingId", "patientId", "practitionerId", kind, "ruleId", "planRuleId",
       "amountCents", "depositAppliedCents", status, origin, "idempotencyKey", "createdByUserId", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'NO_SHOW', $6, $7, $8, 0, 'PENDING', 'STAFF', $9, $10, ${NOW_SQL})`,
    id, c.t.tenantId, o.bookingId, o.patientId, c.t.practitionerId, ruleId, o.planRuleId ?? null, 1_000_00, `fee:${randomUUID()}`, c.t.userId
  );
  return id;
}

/**
 * Siembra UNA fila real que obliga a conservar la ficha por `code` (C-SUP3). Devuelve los códigos que la ficha tiene que
 * dar después (algunas filas arrastran otra por FK: un documento compartido sale de una evolución).
 */
export async function seedErasureEvidence(
  db: PrismaClient,
  c: EvidenceCtx,
  patientId: string,
  code: ErasureEvidenceReason
): Promise<ErasureEvidenceReason[]> {
  const t = c.t;
  switch (code) {
    case "CLINICAL_NOTE":
      await clinicalNote(db, t, patientId);
      return ["CLINICAL_NOTE"];
    case "DOCUMENT": {
      const noteId = await clinicalNote(db, t, patientId);
      const SHA = "a".repeat(64);
      await db.patientDocument.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          noteId,
          noteRevision: 1,
          sourceDigest: SHA,
          title: "Ficha compartida",
          occurredAt: new Date(),
          snapshot: { v: 1 },
          snapshotSha256: SHA,
          pdfStorageKey: `stub:${randomUUID()}`,
          pdfSha256: SHA,
          pdfSizeBytes: 100,
          sharedByUserId: t.userId,
          sharedByPractitionerId: t.practitionerId,
          sharedAt: new Date(),
          idempotencyKey: `sup-${randomUUID()}`,
        },
      });
      return ["CLINICAL_NOTE", "DOCUMENT"];
    }
    case "SUMMARY":
      await db.patientClinicalSummary.create({
        data: { tenantId: t.tenantId, patientId, authorPractitionerId: t.practitionerId, diagnosisTitle: "Lumbalgia" },
      });
      return ["SUMMARY"];
    case "GRANT": {
      c.other ??= await addPractitioner(db, t);
      await db.clinicalAccessGrant.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          scope: "AUTHOR",
          authorPractitionerId: t.practitionerId,
          granteePractitionerId: c.other.practitionerId,
          source: "MANUAL",
          createdByUserId: t.userId,
        },
      });
      return ["GRANT"];
    }
    case "PROGRAM":
      await addPlanWithBookings(db, c, patientId);
      return ["PROGRAM"];
    case "EVA":
      await db.evaScore.create({ data: { patientId, value: 5 } });
      return ["EVA"];
    case "FILE":
      // Archivado y de categoría cualquiera: igual es HC (S5).
      await db.patientFile.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          name: "estudio.pdf",
          mime: "application/pdf",
          sizeBytes: 10,
          storageKey: `stub/${randomUUID()}`,
          archivedAt: new Date(),
          archivedByUserId: t.userId,
        },
      });
      return ["FILE"];
    case "CASE":
      await db.clinicalCase.create({
        data: { tenantId: t.tenantId, authorId: t.practitionerId, selectedZones: [], refinements: {}, patientId },
      });
      return ["CASE"];
    case "LEGACY_TEXT":
      await db.patient.update({ where: { id: patientId }, data: { diagnosisTitle: "Cervicalgia" } });
      return ["LEGACY_TEXT"];
    case "EXERCISE_SHARE": {
      const s = uniqueSuffix();
      const ex = await db.exercise.create({ data: { tenantId: t.tenantId, slug: `sup-${s}`.toLowerCase(), name: `Ejercicio ${s}` } });
      // Revocado: igual cuenta (vivo o revocado). Nace vivo (el guard rechaza un INSERT revocado) y se revoca después.
      const share = await db.patientExerciseShare.create({
        data: { tenantId: t.tenantId, patientId, exerciseId: ex.id, sharedByUserId: t.userId },
        select: { id: true },
      });
      await db.patientExerciseShare.update({ where: { id: share.id }, data: { revokedAt: new Date(), revokedByUserId: t.userId } });
      return ["EXERCISE_SHARE"];
    }
    case "ATTENDED":
      await addSentinelBooking(db, t, patientId, { sentinel: "x", status: "COMPLETED", days: -2 });
      return ["ATTENDED"];
    case "CHARGE": {
      const acc = await mpAccount(db, c);
      // Link libre, sin turno ni plan, VENCIDO: «cualquier estado» cuenta.
      await db.onlineCharge.create({
        data: {
          tenantId: t.tenantId,
          origin: "LINK",
          kind: "FREE",
          mpAccountId: acc,
          practitionerId: t.practitionerId,
          patientId,
          amountCents: 2500,
          concept: "Sesión suelta",
          publicToken: randomUUID().replace(/-/g, "").slice(0, 22),
          createdByUserId: t.userId,
          expiresAt: new Date(Date.now() + 3_600_000),
          idempotencyKey: `link:${randomUUID()}`,
        },
      });
      return ["CHARGE"];
    }
    case "FEE": {
      // Ausente CON cargo (sin cargo no conserva). NO_SHOW no es ATTENDED.
      const bookingId = await addSentinelBooking(db, t, patientId, { sentinel: "x", status: "NO_SHOW", days: -2 });
      await addBookingFee(db, c, { bookingId, patientId });
      return ["FEE"];
    }
    case "PAYMENT": {
      // Pago legado (`lib/mercadopago.ts`) aprobado sobre un turno futuro.
      const bookingId = await addSentinelBooking(db, t, patientId, { sentinel: "x" });
      await db.payment.create({ data: { bookingId, provider: "mercadopago", status: "AUTHORIZED", amountCents: 0 } });
      return ["PAYMENT"];
    }
    case "BOOKING_PAID":
      await addSentinelBooking(db, t, patientId, {
        sentinel: "x",
        data: { paymentStatus: "PAID", copagoCents: 5000, copagoPaidAt: new Date(), copagoPaymentMethod: "CASH", copagoCollectedById: t.userId },
      });
      return ["BOOKING_PAID"];
    case "INSURER":
      await addSentinelBooking(db, t, patientId, { sentinel: "x", data: { insurerPaidAt: new Date(), insurerPaidCents: 450_000 } });
      return ["INSURER"];
  }
}

// ─── La fixture completa (A borrable, B con HC, C con plata) ────────────────────────────────────────────────────────

export type ErasureFixtureOpts = {
  /** La cuenta archivada (S3: la ejecución exige `archivedAt`; sin archivar, la archiva antes). Default false. */
  archived?: boolean;
  /** Pedido de supresión sobre el ticket. Default null (sin pedido). */
  request?: "OPEN" | "CONFIRMED" | null;
};

export interface ErasureFixture {
  userId: string;
  email: string;
  sentinels: ErasureSentinels;
  /** Hilo LEAD con origen PRIVACY (`/contacto?motivo=privacidad`), con mensajes y una nota interna. */
  threadId: string;
  requestId: string | null;
  /** A: nunca atendida, ni cobrada, ni debe → se BORRA (con el flag prendido). */
  A: {
    t: EphemeralTenant;
    patientId: string;
    /** Turno futuro CONFIRMED (con un Payment UNPAID en 0), uno CANCELLED y uno NO_SHOW sin cargo. */
    bookingIds: string[];
    futureBookingIds: string[];
    paymentId: string;
    whatsAppMessageId: string;
    whatsAppInboundId: string;
    importRowId: string;
    /** AuditEvent con `actorId = U` (ip / userAgent del paciente) y uno del equipo que cita la ficha en el payload. */
    auditEventIds: string[];
    notificationId: string;
    emailLogIds: string[];
  };
  /** B: una evolución → se CONSERVA con CLINICAL_NOTE. */
  B: { t: EphemeralTenant; patientId: string; noteId: string; bookingId: string; auditEventId: string; emailLogId: string };
  /** C: un turno cobrado a mano → se CONSERVA con BOOKING_PAID. */
  C: { t: EphemeralTenant; patientId: string; bookingId: string };
  /** Filas de la cuenta (paso 11): notificación propia, preferencias, favorito, recordatorio descartado y mail global. */
  account: { notificationId: string; emailLogId: string; favoriteId: string; dismissedReminderId: string };
  tenants: EphemeralTenant[];
  cleanup(): Promise<void>;
}

export async function createErasureFixture(db: PrismaClient, opts: ErasureFixtureOpts = {}): Promise<ErasureFixture> {
  const S = erasureSentinels();
  const archived = opts.archived === true;
  const { userId, email } = await addPortalAccount(db, { sentinel: S.account, archived });
  const link = archived ? ("UNLINKED" as const) : ("LINKED" as const);
  const tenants: EphemeralTenant[] = [];
  const mk = async () => {
    const t = await createEphemeralTenant(db);
    tenants.push(t);
    return t;
  };
  const tA = await mk();
  const tB = await mk();
  const tC = await mk();

  // ── A (borrable) ──
  const pA = await addLinkedPatient(db, tA, { userId, sentinel: S.A, link });
  // CF6d (C-QF-NOTE7 / C-QF-IMP6): «Nota del consultorio» con el centinela. No fuerza la conservación (no es HC ni plata):
  // se va con la ficha. Con su sello (CHECK `Patient_officeNote_stamp_check`: nota ⇒ fecha y autor).
  await db.patient.update({
    where: { id: pA },
    data: { officeNote: `Nota del consultorio ${S.A}`, officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: tA.userId },
  });
  await db.coverage.create({ data: { patientId: pA, insurer: `OS ${S.A}`, planName: `Plan ${S.A}`, memberId: `Socio ${S.A}` } });
  await db.emergencyContact.create({ data: { patientId: pA, name: `Contacto ${S.A}`, relation: `Madre ${S.A}`, phone: `11-${S.A}` } });
  await db.patientChangeRequest.create({ data: { tenantId: tA.tenantId, patientId: pA, changes: { phone: `11-${S.A}` }, requestedByUserId: userId } });
  await db.portalLinkRequest.create({ data: { tenantId: tA.tenantId, patientId: pA, userId } });
  const future = await addSentinelBooking(db, tA, pA, { sentinel: S.A, status: "CONFIRMED", days: 5 });
  const cancelled = await addSentinelBooking(db, tA, pA, { sentinel: S.A, status: "CANCELLED", days: -5 });
  const noShow = await addSentinelBooking(db, tA, pA, { sentinel: S.A, status: "NO_SHOW", days: -3 });
  const payment = await db.payment.create({
    data: { bookingId: future, provider: "mercadopago", externalId: `mp-${S.A}`, status: "UNPAID", amountCents: 0, rawPayload: { payer: S.A } },
    select: { id: true },
  });
  const waAccount = await db.whatsAppAccount.create({
    data: {
      tenantId: tA.tenantId,
      mode: "fake",
      wabaId: String(Date.now()).slice(-12),
      phoneNumberId: String(Date.now() + 1).slice(-12),
      status: "ACTIVE",
      setupStep: "DONE",
      connectedByUserId: tA.userId,
      connectedAt: new Date(),
    },
    select: { id: true },
  });
  const waMsg = await db.whatsAppMessage.create({
    data: {
      tenantId: tA.tenantId,
      accountId: waAccount.id,
      patientId: pA,
      kind: "TEST",
      trigger: "MANUAL",
      idempotencyKey: `test:${randomUUID()}`,
      templateName: "hello_world",
      toHash: sha(`+54911${S.A}`),
      toMasked: `+54 9 11 ${S.A}`,
      wamid: `wamid.${S.A}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
    select: { id: true },
  });
  const waIn = await db.whatsAppInbound.create({
    data: {
      tenantId: tA.tenantId,
      accountId: waAccount.id,
      wamid: `wamid.in.${S.A}`,
      kind: "TEXT",
      fromHash: sha(`+54911${S.A}`),
      contextWamid: `wamid.${S.A}`,
      messageId: waMsg.id,
      outcome: "ignored",
      receivedAt: new Date(),
    },
    select: { id: true },
  });
  const batchId = `sup-batch-${uniqueSuffix()}`;
  await db.patientImportBatch.create({
    data: {
      id: batchId,
      tenantId: tA.tenantId,
      status: "COMMITTED",
      source: "drapp",
      fileKind: "csv",
      fileName: `pacientes-${S.A}.csv`,
      fileSha256: "0".repeat(64),
      rowCount: 1,
      counts: { byKind: { NEW: 1 } },
      createdById: tA.userId,
      committedAt: new Date(Date.now() - DAY),
      committedById: tA.userId,
      undoUntil: new Date(Date.now() + 6 * DAY),
      purgeAfter: new Date(Date.now() + 6 * DAY),
    },
  });
  const importRow = await db.patientImportRow.create({
    data: {
      id: `sup-row-${uniqueSuffix()}`,
      tenantId: tA.tenantId,
      batchId,
      rowNumber: 2,
      unitKey: "u2",
      externalId: `ext-${S.A}`,
      source: { firstName: `Ana ${S.A}`, identification: `DNI-${S.A}` },
      data: { firstName: `Ana ${S.A}`, documentId: `DNI-${S.A}` },
      kind: "NEW",
      // CF6d (C-QF-IMP6): la nota de la fila del import; la supresión la pone en NULL.
      note: `Nota de la fila ${S.A}`,
      plannedPatientId: pA,
      matchPatientId: pA,
      fillFields: [],
      status: "APPLIED",
      resultPatientId: pA,
      appliedAt: new Date(Date.now() - DAY),
    },
    select: { id: true },
  });
  const auditA1 = await db.auditEvent.create({
    data: {
      tenantId: tA.tenantId,
      actorId: userId,
      action: "patient.portal.update",
      entity: "Patient",
      entityId: pA,
      ip: `10.${S.A}`,
      userAgent: `Navegador ${S.A}`,
      payload: { phone: `11-${S.A}` },
    },
    select: { id: true },
  });
  const auditA2 = await db.auditEvent.create({
    data: {
      tenantId: tA.tenantId,
      actorId: tA.userId,
      action: "booking.create",
      entity: "Booking",
      entityId: future,
      ip: "192.0.2.10",
      userAgent: "Navegador del equipo",
      payload: { patientId: pA, patientName: `Ana ${S.A} Paz ${S.A}` },
    },
    select: { id: true },
  });
  const notifA = await db.notification.create({
    data: {
      tenantId: tA.tenantId,
      userId: tA.userId,
      kind: "BOOKING_CREATED",
      title: `Turno nuevo de Ana ${S.A} Paz ${S.A}`,
      body: `Ana ${S.A} P. reservó`,
      link: `/pacientes/${pA}`,
    },
    select: { id: true },
  });
  const mailA1 = await db.emailLog.create({
    data: {
      tenantId: tA.tenantId,
      kind: "booking_confirmation",
      toHash: sha(`${S.A}@test.local`),
      toMasked: `${S.A.slice(0, 2)}***@test.local`,
      entity: "Booking",
      entityId: future,
      transport: "log",
      status: "sent",
      reason: `motivo ${S.A}`,
    },
    select: { id: true },
  });
  const mailA2 = await db.emailLog.create({
    data: {
      tenantId: tA.tenantId,
      kind: "patient_invite",
      toHash: sha(`otro-${S.A}@test.local`),
      toMasked: `ot***@test.local`,
      entity: "Patient",
      entityId: pA,
      transport: "log",
      status: "sent",
    },
    select: { id: true },
  });

  // ── B (HC) ──
  const pB = await addLinkedPatient(db, tB, { userId, sentinel: S.B, link, legacyText: true });
  // CF6d (C-QF-NOTE7): en una ficha que se conserva, la nota del consultorio queda (C-SUP5: solo se desvincula).
  await db.patient.update({
    where: { id: pB },
    data: { officeNote: `Nota del consultorio ${S.B}`, officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: tB.userId },
  });
  await db.coverage.create({ data: { patientId: pB, insurer: `OS ${S.B}`, memberId: `Socio ${S.B}` } });
  const noteB = await clinicalNote(db, tB, pB, `Evolución ${S.B}`);
  const bookingB = await addSentinelBooking(db, tB, pB, { sentinel: S.B, status: "COMPLETED", days: -7 });
  const auditB = await db.auditEvent.create({
    data: {
      tenantId: tB.tenantId,
      actorId: userId,
      action: "patient.portal.update",
      entity: "Patient",
      entityId: pB,
      ip: `10.${S.B}`,
      userAgent: `Navegador ${S.B}`,
      payload: { phone: `11-${S.B}` },
    },
    select: { id: true },
  });
  const mailB = await db.emailLog.create({
    data: {
      tenantId: tB.tenantId,
      kind: "booking_confirmation",
      toHash: sha(`${S.B}@test.local`),
      toMasked: `${S.B.slice(0, 2)}***@test.local`,
      entity: "Booking",
      entityId: bookingB,
      transport: "log",
      status: "sent",
    },
    select: { id: true },
  });

  // ── C (plata) ──
  const pC = await addLinkedPatient(db, tC, { userId, sentinel: S.C, link });
  const bookingC = await addSentinelBooking(db, tC, pC, {
    sentinel: S.C,
    status: "CONFIRMED",
    days: 4,
    data: { paymentStatus: "PAID", copagoCents: 5000, copagoPaidAt: new Date(), copagoPaymentMethod: "CASH", copagoCollectedById: tC.userId },
  });

  // ── Cuenta (paso 11) ──
  const ex = await db.exercise.create({ data: { tenantId: tA.tenantId, slug: `sup-fav-${uniqueSuffix()}`.toLowerCase(), name: `Fav ${S.A}` } });
  const fav = await db.favorite.create({ data: { userId, exerciseId: ex.id, tenantId: tA.tenantId }, select: { id: true } });
  const dismissed = await db.dismissedReminder.create({
    data: { tenantId: tA.tenantId, userId, reminderKey: `aviso-${S.account}`, dismissedUntil: new Date(Date.now() + DAY) },
    select: { id: true },
  });
  await db.userPreferences.create({ data: { userId, tenantId: tA.tenantId, catalogPrefs: { q: S.account } } });
  const notifU = await db.notification.create({
    data: { tenantId: tA.tenantId, userId, kind: "SYSTEM", title: `Hola ${S.account}`, body: `Aviso ${S.account}`, link: `/portal?${S.account}` },
    select: { id: true },
  });
  const mailU = await db.emailLog.create({
    data: {
      tenantId: null,
      kind: "portal_otp",
      toHash: sha(email),
      toMasked: `${S.account.slice(0, 2)}***@test.local`,
      entity: "UserProfile",
      entityId: userId,
      actorId: userId,
      transport: "log",
      status: "sent",
    },
    select: { id: true },
  });

  // ── Ticket (C-SUP4 paso 10) ──
  const thread = await db.supportThread.create({
    data: {
      kind: "LEAD",
      source: "PRIVACY",
      subject: `Privacidad · Ana ${S.account}`,
      leadName: `Ana ${S.account}`,
      leadEmail: email,
      leadPhone: `11-${S.account}`,
      leadClinicName: `Consultorio de ${S.account}`,
    },
    select: { id: true },
  });
  await db.supportMessage.create({ data: { threadId: thread.id, authorKind: "LEAD", body: `Quiero borrar mis datos, soy Ana ${S.account}` } });
  await db.supportMessage.create({ data: { threadId: thread.id, authorKind: "PLATFORM", authorUserId: "sup-admin", body: `Hola Ana ${S.account}` } });
  await db.supportTicketNote.create({ data: { threadId: thread.id, authorUserId: "sup-admin", body: `La llamé al 11-${S.account}` } });

  let requestId: string | null = null;
  if (opts.request) {
    const confirmed = opts.request === "CONFIRMED";
    const r = await db.patientErasureRequest.create({
      data: {
        threadId: thread.id,
        userId,
        status: opts.request,
        openedByUserId: "sup-admin",
        ...(confirmed ? { identityVia: "EMAIL_LINK", confirmedAt: new Date() } : {}),
      },
      select: { id: true },
    });
    requestId = r.id;
  }

  return {
    userId,
    email,
    sentinels: S,
    threadId: thread.id,
    requestId,
    A: {
      t: tA,
      patientId: pA,
      bookingIds: [future, cancelled, noShow],
      futureBookingIds: [future],
      paymentId: payment.id,
      whatsAppMessageId: waMsg.id,
      whatsAppInboundId: waIn.id,
      importRowId: importRow.id,
      auditEventIds: [auditA1.id, auditA2.id],
      notificationId: notifA.id,
      emailLogIds: [mailA1.id, mailA2.id],
    },
    B: { t: tB, patientId: pB, noteId: noteB, bookingId: bookingB, auditEventId: auditB.id, emailLogId: mailB.id },
    C: { t: tC, patientId: pC, bookingId: bookingC },
    account: { notificationId: notifU.id, emailLogId: mailU.id, favoriteId: fav.id, dismissedReminderId: dismissed.id },
    tenants,
    cleanup: () => cleanupErasureFixture(db, { userIds: [userId], threadIds: [thread.id], tenants }),
  };
}

/**
 * Limpieza de TEST: pedidos y tickets (réplica, por ids) → consultorios (`deleteTenantDeep`) → lo que quede de la cuenta
 * (si la supresión no la borró): mails globales, preferencias sin consultorio, eventos de seguridad (solo inserción: réplica)
 * y el perfil (la cascada se lleva perfil del portal, domicilios, push y pedidos de vínculo).
 */
export async function cleanupErasureFixture(
  db: PrismaClient,
  o: { userIds: readonly string[]; threadIds?: readonly string[]; tenants?: readonly EphemeralTenant[] }
): Promise<void> {
  await cleanupErasureRequests(db, { userIds: o.userIds, threadIds: o.threadIds ?? [] });
  for (const t of o.tenants ?? []) await t.cleanup();
  const ids = [...o.userIds];
  if (ids.length === 0) return;
  await db.emailLog.deleteMany({ where: { tenantId: null, OR: [{ entityId: { in: ids } }, { actorId: { in: ids } }] } });
  await db.userPreferences.deleteMany({ where: { userId: { in: ids } } });
  await db.$transaction([
    db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    db.$executeRaw`DELETE FROM "UserSecurityEvent" WHERE "userId" = ANY(${ids})`,
  ]);
  await db.userProfile.deleteMany({ where: { id: { in: ids } } });
}

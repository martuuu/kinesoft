import "server-only";
/**
 * CF6c · SUP-SCOPE (W1) · LECTURA del alcance de una supresión a pedido (ADR-054; C-SUP1, C-SUP3, C-SUP12, S12). Este
 * archivo NO borra ni escribe nada (C-SUP9: la lectura y la clasificación van separadas del único módulo que borra,
 * `lib/patient-erasure-internal.ts` de SUP-ERASE).
 *
 * Canal service (`prismaService`, BYPASSRLS): la supresión es por CUENTA y cruza consultorios, así que no hay un GUC de
 * tenant posible. La única barrera es el `userId`, que entra como argumento (Plataforma, después de
 * `requirePlatformAdmin`; nunca del cliente del portal).
 *
 * Qué devuelve: el alcance con, por ficha, el consultorio (id y nombre), el veredicto, los códigos de C-SUP3 y los
 * conteos de turnos, más el `scopeHash` (S12). NUNCA nombre, DNI, email ni teléfono del paciente (C-SUP8): el SELECT ni
 * siquiera lee esas columnas (solo `notes` / `diagnosis*` para LEGACY_TEXT, como booleano en SQL). `patientId` es un id;
 * Plataforma lo saca con `publicErasureScope` antes de mandarlo al navegador.
 *
 * Alcance (C-SUP1 + enmienda SUP-SCOPE-H1): `Patient.userId = U`, o el rastro `portalUnlinkedUserId = U` **con la ficha
 * sin cuenta**. Por qué la condición extra: `linkPatientCas` (`lib/portal-link-internal.ts:111-117`) vincula una ficha a
 * otra cuenta V sin limpiar el rastro, así que `portalUnlinkedUserId = U` puede quedar en una ficha que HOY es de V. Con el
 * `OR` literal, la supresión de U borraría (o desvincularía, paso 9) la ficha de V. Una ficha de otra cuenta no se lee.
 *
 * C-SUP3 (lista cerrada) con P0C-8:
 *  - todo se cuenta por el `patientId` PROPIO de cada tabla, sin filtrar por consultorio (más conservador: cualquier fila
 *    que cite la ficha la conserva) y sin JOIN a OnlineCharge (la asignación de la seña a mano tiene `chargeId` NULL);
 *  - PROGRAM = TreatmentProgram ∪ PlanDeposit ∪ BookingFee con `planRuleId` ∪ turno con `programId` (los tres últimos no
 *    existen sin un plan, pero contarlos no cuesta y no depende de esa FK);
 *  - PlanPolicyRule y Exercise.audience quedan fuera (no cuelgan del paciente).
 *
 * Con `forUpdate: true` (la tx de SUP-ERASE, C-SUP4 pasos 6-7) toma las fichas `FOR UPDATE` en orden (`tenantId`, `id`)
 * ANTES de clasificar: la evidencia se evalúa con la ficha tomada. Sin él (vista previa) es una lectura simple.
 */
import { Prisma } from "@prisma/client";
// Superficie sin Actor (Plataforma, por cuenta): canal service. Ver lib/db.ts#prismaService.
import { prismaService } from "@/lib/db";
import {
  classifyErasureRecord,
  erasureRefusalOf,
  erasureScopeHash,
  type ErasureAccountFacts,
  type ErasureEvidence,
} from "@/lib/patient-erasure-logic";
import {
  ERASURE_EVIDENCE_REASONS,
  type ErasureEvidenceReason,
  type ErasureScope,
  type ErasureScopeRecord,
} from "@/lib/patient-erasure-types";

type Tx = Prisma.TransactionClient;

export type ErasureScopeOpts = {
  /** C-SUP12: `TENANT_RECORD_ERASURE_ENABLED` de `lib/legal.ts` (lo pasa quien llama; acá no se lee el flag). */
  eraseRecords: boolean;
  /** Toma las fichas `FOR UPDATE` (solo dentro de la tx de la ejecución). */
  forUpdate?: boolean;
  /** Reloj (tests). Default: ahora. Define «pasado» (ATTENDED) y «futuro» (cupo que se libera). */
  now?: Date;
};

const ts = (d: Date) => Prisma.sql`${d.toISOString()}::timestamp`;

type AccountRow = {
  isPlatformAdmin: boolean;
  archived: boolean;
  memberships: number;
  practitioners: number;
  supportSessions: number;
};

type EvidenceRow = { id: string; tenantId: string; tenantName: string; linked: boolean; bookings: number; futureBookings: number } & Record<
  ErasureEvidenceReason,
  boolean
>;

/** C-SUP1 (a)-(c): datos de la cuenta, sin email ni nombre. */
async function readAccount(tx: Tx, userId: string): Promise<(ErasureAccountFacts & { archived: boolean }) | null> {
  const rows = await tx.$queryRaw<AccountRow[]>`
    SELECT u."isPlatformAdmin",
           (u."archivedAt" IS NOT NULL) AS archived,
           (SELECT count(*)::int FROM "Membership" m WHERE m."userId" = u.id) AS memberships,
           (SELECT count(*)::int FROM "Practitioner" p WHERE p."userId" = u.id) AS practitioners,
           (SELECT count(*)::int FROM "SupportSession" s WHERE s."superadminId" = u.id) AS "supportSessions"
      FROM "UserProfile" u
     WHERE u.id = ${userId}`;
  return rows[0] ?? null;
}

/**
 * C-SUP4 paso 6 (con la enmienda SUP-SCOPE-H1 de la cabecera). Con `forUpdate`, el lock en orden fijo (`tenantId`, `id`):
 * el mismo para dos supresiones concurrentes (que igual se excluyen por el lock de la cuenta).
 */
async function scopePatientIds(tx: Tx, userId: string, forUpdate: boolean): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Patient"
     WHERE "userId" = ${userId} OR ("portalUnlinkedUserId" = ${userId} AND "userId" IS NULL)
     ORDER BY "tenantId", id
     ${forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
  return rows.map((r) => r.id);
}

/**
 * C-SUP3: un EXISTS por código (cada uno es un index scan por `patientId` salvo donde la tabla no lo tiene, ver hallazgo
 * SUP-SCOPE-H2) y los dos conteos de turnos. `now` define el «pasado» de ATTENDED y el «futuro» de `futureBookings`.
 */
async function readEvidence(tx: Tx, ids: readonly string[], userId: string, now: Date): Promise<EvidenceRow[]> {
  if (ids.length === 0) return [];
  const n = ts(now);
  return tx.$queryRaw<EvidenceRow[]>`
    SELECT p.id, p."tenantId", t.name AS "tenantName", (p."userId" IS NOT DISTINCT FROM ${userId}) AS linked,
      EXISTS (SELECT 1 FROM "ClinicalNote" x WHERE x."patientId" = p.id) AS "CLINICAL_NOTE",
      EXISTS (SELECT 1 FROM "PatientDocument" x WHERE x."patientId" = p.id) AS "DOCUMENT",
      EXISTS (SELECT 1 FROM "PatientClinicalSummary" x WHERE x."patientId" = p.id) AS "SUMMARY",
      EXISTS (SELECT 1 FROM "ClinicalAccessGrant" x WHERE x."patientId" = p.id) AS "GRANT",
      (EXISTS (SELECT 1 FROM "TreatmentProgram" x WHERE x."patientId" = p.id)
        OR EXISTS (SELECT 1 FROM "PlanDeposit" x WHERE x."patientId" = p.id)
        OR EXISTS (SELECT 1 FROM "BookingFee" x WHERE x."patientId" = p.id AND x."planRuleId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "Booking" x WHERE x."patientId" = p.id AND x."programId" IS NOT NULL)) AS "PROGRAM",
      EXISTS (SELECT 1 FROM "EvaScore" x WHERE x."patientId" = p.id) AS "EVA",
      EXISTS (SELECT 1 FROM "PatientFile" x WHERE x."patientId" = p.id) AS "FILE",
      EXISTS (SELECT 1 FROM "ClinicalCase" x WHERE x."patientId" = p.id) AS "CASE",
      (COALESCE(p.notes, '') <> '' OR COALESCE(p."diagnosisTitle", '') <> '' OR COALESCE(p."diagnosisNote", '') <> '')
        AS "LEGACY_TEXT",
      EXISTS (SELECT 1 FROM "PatientExerciseShare" x WHERE x."patientId" = p.id) AS "EXERCISE_SHARE",
      EXISTS (SELECT 1 FROM "Booking" b WHERE b."patientId" = p.id
                AND (b.status = 'COMPLETED' OR b."arrivedAt" IS NOT NULL OR b."calledAt" IS NOT NULL
                     OR b."attendingAt" IS NOT NULL
                     OR (b.status IN ('PENDING', 'CONFIRMED') AND b."scheduledFor" < ${n}))) AS "ATTENDED",
      (EXISTS (SELECT 1 FROM "OnlineCharge" x WHERE x."patientId" = p.id)
        OR EXISTS (SELECT 1 FROM "OnlineChargeAllocation" x WHERE x."patientId" = p.id)) AS "CHARGE",
      EXISTS (SELECT 1 FROM "BookingFee" x WHERE x."patientId" = p.id) AS "FEE",
      EXISTS (SELECT 1 FROM "Payment" y JOIN "Booking" b ON b.id = y."bookingId"
               WHERE b."patientId" = p.id AND (y.status NOT IN ('UNPAID', 'FAILED') OR y."amountCents" > 0)) AS "PAYMENT",
      EXISTS (SELECT 1 FROM "Booking" b WHERE b."patientId" = p.id
                AND (b."paymentStatus" IN ('PAID', 'AUTHORIZED', 'REFUNDED') OR b."copagoPaidAt" IS NOT NULL
                     OR b."copagoPaymentMethod" IS NOT NULL OR b."onlineDepositCents" > 0)) AS "BOOKING_PAID",
      EXISTS (SELECT 1 FROM "Booking" b WHERE b."patientId" = p.id
                AND (b."insurerPaidAt" IS NOT NULL OR b."insurerPaidCents" IS NOT NULL
                     OR b."copagoInsurerAt" IS NOT NULL)) AS "INSURER",
      (SELECT count(*)::int FROM "Booking" b WHERE b."patientId" = p.id) AS bookings,
      (SELECT count(*)::int FROM "Booking" b WHERE b."patientId" = p.id
          AND b.status IN ('PENDING', 'CONFIRMED') AND b."scheduledFor" >= ${n}) AS "futureBookings"
    FROM "Patient" p
    JOIN "Tenant" t ON t.id = p."tenantId"
    WHERE p.id = ANY(${[...ids]}::text[])
    ORDER BY p."tenantId", p.id`;
}

/**
 * El alcance de la cuenta `userId` dentro de la tx que pasa quien llama (C-SUP1, C-SUP3, C-SUP12, S12).
 * - Cuenta inexistente o del equipo → `refusal` y `records = []` (no se leen fichas).
 * - Si no, una fila por ficha en alcance, clasificada con `eraseRecords`, y el `scopeHash`.
 * SUP-ERASE la llama con `forUpdate: true` DESPUÉS de los pasos 1-5 (lock de la cuenta, UserProfile FOR UPDATE) y compara
 * `scopeHash` con `expectedScopeHash` (`erasureScopeHashMatches`).
 */
export async function getErasureScopeInTx(tx: Tx, userId: string, opts: ErasureScopeOpts): Promise<ErasureScope> {
  const now = opts.now ?? new Date();
  const account = await readAccount(tx, userId);
  const refusal = erasureRefusalOf(account);
  let records: ErasureScopeRecord[] = [];
  if (!refusal) {
    const ids = await scopePatientIds(tx, userId, opts.forUpdate === true);
    const rows = await readEvidence(tx, ids, userId, now);
    records = rows.map((r) => {
      const evidence: ErasureEvidence = {};
      for (const code of ERASURE_EVIDENCE_REASONS) evidence[code] = r[code];
      const { verdict, reasons } = classifyErasureRecord(evidence, { eraseRecords: opts.eraseRecords });
      return {
        tenantId: r.tenantId,
        tenantName: r.tenantName,
        patientId: r.id,
        link: r.linked ? "LINKED" : "UNLINKED",
        verdict,
        reasons,
        bookings: r.bookings,
        futureBookings: r.futureBookings,
      };
    });
  }
  const base = { userId, refusal, eraseRecords: opts.eraseRecords, records };
  return { ...base, accountArchived: account?.archived ?? false, scopeHash: erasureScopeHash(base) };
}

/**
 * Vista previa (C-SUP8 `getErasureScope`, C-SUP11 «Ver alcance»): misma lectura en una tx de solo lectura con REPEATABLE
 * READ (una foto coherente de las ~20 subconsultas), sin locks.
 */
export async function readErasureScope(userId: string, opts: Omit<ErasureScopeOpts, "forUpdate">): Promise<ErasureScope> {
  return prismaService.$transaction((tx) => getErasureScopeInTx(tx, userId, { ...opts, forUpdate: false }), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15_000,
  });
}

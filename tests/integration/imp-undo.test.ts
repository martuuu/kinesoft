/**
 * BC1 · IMP-UNDO (W2) · «Deshacer importación», purga del staging y reporte CSV. Diseño `wip-20/bc-design-imp.md` §B.8-B.10.
 *
 * Contrato literal (C-IMP6): «Ventana de 7 días. Deshace solo pacientes CREADOS por ese lote que nadie tocó (§B.8). El
 * resto queda y se lista. Los «completar vacíos» NO se revierten; quedan listados. «Deshacer importación» ARCHIVA los no
 * tocados con motivo «Import deshecho» (`archivedReason='import_undo'`), restaurables; una reimportación del mismo archivo
 * los REACTIVA por externalId en vez de duplicar. Sin borrado duro.»
 *
 * Símbolos REALES: la action `undoPatientImportChunk` (getActor real, `tenant.sensitive`, soporte, runWithRls), la purga
 * `runPatientImportPurge` (prismaService) y el route handler `GET` del reporte. Se mockea solo lo de siempre (sesión de
 * Supabase, cookies, next/cache en integration-setup). Corre en los 3 roles: `test:integration` (kinesoft_app, RLS),
 * `:owner` (BYPASSRLS = prod) y `:service` (prismaService = kinesoft_service, el canal de la purga).
 *
 * El lote confirmado se ARMA a mano (lo que deja el commit de IMP-COMMIT): pacientes con `importBatchId`,
 * `createdAt = updatedAt = appliedAt = T`, y filas de staging `APPLIED` con `resultPatientId` y `appliedAt = T`
 * (+ `data.appliedCoverage`, la huella de la cobertura que creó el commit). PHI SINTÉTICA marcada `PHI-…` para
 * afirmar que nunca sale (audit, reporte).
 *
 *   [IMP-UNDO1]  no tocados → ARCHIVADOS (`archivedAt = updatedAt = T`, motivo `import_undo`), filas UNDONE, lote UNDONE
 *                con `counts.undo` (sin pisar los otros conteos), audit `patientImport.undo` sin PHI. Nunca borra.
 *   [IMP-UNDO2]  un test por relación de §B.8 (12): con una fila en esa tabla → KEPT con ese motivo, la ficha intacta.
 *   [IMP-UNDO3]  `userId` no nulo (cuenta del portal) → KEPT `portal_account`.
 *   [IMP-UNDO4]  `updatedAt > appliedAt` (alguien editó la ficha) → KEPT `edited`.
 *   [IMP-UNDO5]  cobertura distinta de la que creó el import (cambiada, agregada, o creada sin que el import creara
 *                ninguna) → KEPT `coverage_changed`; la misma → se archiva.
 *   [IMP-UNDO6]  «completar vacíos» (paciente que YA estaba) y reactivados de otro lote: quedan activos, sus datos
 *                completados NO se revierten y la fila sigue APPLIED; archivado a mano antes → KEPT «archived».
 *   [IMP-UNDO7]  ventana de 7 días: vencida, sin confirmar, ya deshecha y purgada → copy, sin escribir nada; UNDOING
 *                cortado sigue aunque haya vencido.
 *   [IMP-UNDO8]  500 por tx: 501 pacientes → tramo de 500, tramo de 1, cierre; reanudable.
 *   [IMP-UNDO9]  C-IMP2: soporte, sin `tenant.sensitive` y lote de otro consultorio → error sin tocar nada.
 *   [IMP-UNDO10] el lock `kinesoft:pimport:<tenant>`: un tramo espera a otra tx que lo tiene (commit/purga en curso).
 *   [IMP-UNDO11] reimportar: el único de externalId incluye archivados (no se duplica: se reactiva); intacto desde el
 *                deshacer → `reimportMode` OVERWRITE (D-IMP-1); editado → FILL; restaurar limpia el motivo.
 *   [IMP-UNDO12] carrera (A): un turno INSERTADO sin commit → el deshacer espera su commit y lo ve → KEPT.
 *   [IMP-UNDO13] carrera (B) dentro del deshacer: un turno comiteado entre el último tramo y el cierre → el barrido
 *                lo RESTAURA (KEPT `booking`, `counts.undo.restored`); una ficha que alguien restauró en ese
 *                intervalo (turnero D-IMP-2, Archivados) pasa a KEPT `edited` (el reporte no la da por deshecha).
 *   [IMP-UNDO14] carrera (B) residual: un alta de turno real (`createBooking`) sobre un «Import deshecho» después del
 *                cierre se RECHAZA con su copy y no deja turno (`validateBookingRefsInTx` lee la ficha `FOR KEY SHARE` y
 *                mira `archivedReason`; INT-W3, handoff «IMP-UNDO → alta de turnos»).
 *   [IMP-UNDO15] purga: borradores/descartados a las 48 h (el borrador pasa a DISCARDED), confirmados y deshechos al
 *                vencer `undoUntil`; `source`/`data`/`fileName` → NULL, conserva estados y conteos; COMMITTING nunca;
 *                idempotente; el reporte de un purgado da 410.
 *   [IMP-UNDO16] reporte CSV: 200 sin nombre/DNI/contacto (ni PHI del staging), evento `patientImport.report`; 401 sin
 *                sesión, 403 soporte y sin `tenant.sensitive`, 404 lote ajeno, 429 después de 10 por hora.
 *
 * Cierre de BC1 (ZF1, 13-nov):
 *   [IMP-UNDO-1b] carrera preflight → (deshacer completo | tramo en vuelo) → INSERT: la tx de escritura de
 *                 `createBooking` / `createBookingsBatch` relee el motivo `FOR KEY SHARE` y rechaza.
 *   [ZA-2]       editar un turno cambiándole el paciente a un «Import deshecho» → rechazo.
 *   [ZA-1]       «Deshacer» con otro lote abierto → copy claro (antes 23505 → throw), nada escrito.
 *   [ZA-3]       los EXISTS de «tocado» filtran por consultorio.
 *   [ZA-4]       la purga borra `mapping.header` y `externalId`.
 *   [IMP-UNDO-PERF] (REP-PERF-1) primer tramo de un lote de 6.000 sin ANALYZE < 2 s.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { undoPatientImportChunk } from "@/lib/patient-import-undo";
import { lockPatientImport, patientImportLockKey, UNDO_RELATION_SQL, undoRelationExistsSql } from "@/lib/patient-import-undo-internal";
import { hourKeyForStart, orderedAgendaLockKeys } from "@/lib/booking-cap-lock";
import { runPatientImportPurge } from "@/lib/patient-import-purge-internal";
import { reimportMode, UNDO_RELATIONS, type UndoRelation } from "@/lib/patient-import/undo-logic";
import { IMPORT_ERROR_COPY, IMPORT_UNDO_COPY } from "@/lib/patient-import/copy";
import { GET as reportGET } from "@/app/api/pacientes/importar/[batchId]/reporte/route";
import { createBooking, createBookingsBatch, updateBooking } from "@/lib/bookings";
import { setPatientDiagnosis } from "@/lib/patients";
// CZ-SEC (INT-W3-H2): «Compartir mi HC con…» = `shareAuthorClinicalRecord` (`setPatientShares` se borró).
import { shareAuthorClinicalRecord } from "@/lib/clinical-grants";
import { startSupport } from "@/lib/platform-support";
import { SUPPORT_COOKIE } from "@/lib/support-session-internal";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { asUser } from "@/tests/helpers/actor";
import { waitForAdvisoryWaiter } from "@/tests/helpers/advisory-wait";
import {
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

// Igual que tenant-export: el modo soporte lo abre un superadmin y `startSupport` pide el step-up de la 2FA. Acá se
// prueba otra cosa (que soporte no deshace ni baja el reporte); el corte real de la 2FA está en two-factor.test.ts.
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3600_000;
const DAY = 24 * HOUR;

const cuid = () => `c${randomUUID().replace(/-/g, "").slice(0, 24)}`;
const dni = () => String(20_000_000 + Math.floor(Math.random() * 69_999_999));
/** Un instante con ms en 0 y en el pasado reciente: el `T` del commit sintético. */
const pastT = (agoMs = HOUR) => new Date(Math.floor((Date.now() - agoMs) / 1000) * 1000);

type CoverageSpec = { insurer: string; planName: string | null; memberId: string | null };
const OSDE: CoverageSpec = { insurer: "OSDE", planName: "210", memberId: "123456" };

describe.skipIf(!RUN)("[IMP-UNDO] deshacer importación, purga y reporte", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  /** Superadmin (home propio) para el modo soporte. */
  let H: EphemeralTenant;
  /** Profesional de A sin `tenant.sensitive`. */
  let kineA: { userId: string; practitionerId: string };
  /** Consultorios extra: el único de «un lote abierto» deja un DRAFT/COMMITTING/UNDOING por consultorio. */
  const extra: EphemeralTenant[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    H = await createEphemeralTenant(db);
    await db.userProfile.update({ where: { id: H.userId }, data: { isPlatformAdmin: true } });
    kineA = await addPractitioner(db, A, "PRACTITIONER");
  }, 60_000);

  afterAll(async () => {
    cookies().delete(SUPPORT_COOKIE);
    if (db) {
      await db.supportSession.updateMany({ where: { superadminId: H?.userId, endedAt: null }, data: { endedAt: new Date(), endedReason: "test" } });
      // deleteTenantDeep borra los pacientes antes que el consultorio (cuyo CASCADE se lleva lotes y staging).
      for (const t of [A, B, H, ...extra]) await t?.cleanup();
      await db.$disconnect();
    }
  });

  beforeEach(() => {
    cookies().delete(SUPPORT_COOKIE);
    cookies().delete("kine_tenant");
    __rateLimitInternals.reset();
  });

  async function freshTenant(): Promise<EphemeralTenant> {
    const t = await createEphemeralTenant(db);
    extra.push(t);
    return t;
  }

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────

  type BatchOpts = {
    status?: string;
    committedAt?: Date;
    undoUntil?: Date | null;
    createdAt?: Date;
    purgeAfter?: Date;
    purgedAt?: Date | null;
    counts?: Record<string, unknown>;
  };

  /** Lote como lo deja el commit (COMMITTED, ventana de 7 días desde `committedAt`). */
  async function makeBatch(t: EphemeralTenant, o: BatchOpts = {}): Promise<string> {
    const id = `impundo-${uniqueSuffix()}`;
    const committedAt = o.committedAt ?? pastT(2 * HOUR);
    const undoUntil = o.undoUntil === undefined ? new Date(committedAt.getTime() + 7 * DAY) : o.undoUntil;
    await db.patientImportBatch.create({
      data: {
        id,
        tenantId: t.tenantId,
        status: o.status ?? "COMMITTED",
        source: "drapp",
        fileKind: "csv",
        fileName: "PHI-pacientes-de-Ana-Perez.csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        counts: (o.counts ?? { byKind: { NEW: 1 } }) as object,
        createdById: t.userId,
        createdAt: o.createdAt ?? new Date(committedAt.getTime() - 10 * 60_000),
        committedAt: o.status && !["COMMITTED", "UNDOING", "UNDONE"].includes(o.status) ? null : committedAt,
        committedById: t.userId,
        undoUntil,
        purgeAfter: o.purgeAfter ?? undoUntil ?? new Date(Date.now() + 2 * DAY),
        purgedAt: o.purgedAt ?? null,
      },
    });
    return id;
  }

  const rowSeq = new Map<string, number>();
  const nextRow = (batchId: string) => {
    const n = (rowSeq.get(batchId) ?? 1) + 1;
    rowSeq.set(batchId, n);
    return n;
  };

  type PatientOpts = {
    /** El lote lo CREÓ (`importBatchId`); false = «completar vacíos» sobre una ficha que ya estaba. */
    created?: boolean;
    /** Otro lote lo creó (reactivado por este). */
    createdByBatch?: string;
    appliedAt?: Date;
    /** Cobertura que existe hoy en la ficha (null = ninguna). */
    coverage?: CoverageSpec | null;
    /** Huella guardada por el commit: «same» = la de `coverage`; null = no creó; «absent» = sin la clave (fallback). */
    applied?: "same" | null | "absent";
    externalId?: string;
    kind?: string;
    fillFields?: string[];
  };

  /** Paciente + fila de staging APPLIED, como los deja un tramo del commit. */
  async function importedPatient(t: EphemeralTenant, batchId: string, o: PatientOpts = {}) {
    const T = o.appliedAt ?? pastT(HOUR);
    const s = uniqueSuffix();
    const created = o.created ?? true;
    const id = cuid();
    const externalId = o.externalId ?? `drapp-${s}`;
    const documentId = dni();
    await db.patient.create({
      data: {
        id,
        tenantId: t.tenantId,
        firstName: "PHI-Nombre",
        lastName: `PHI-Apellido-${s}`,
        documentId,
        email: `phi-${s}@mail.test`,
        phone: "+5491100000000",
        assignedPractitionerId: t.practitionerId,
        importBatchId: created ? batchId : (o.createdByBatch ?? null),
        externalSource: "drapp",
        externalId,
        createdAt: T,
        updatedAt: T,
      },
    });
    const coverage = o.coverage === undefined ? OSDE : o.coverage;
    if (coverage) await db.coverage.create({ data: { patientId: id, ...coverage } });
    // `@updatedAt` de Prisma: se fija a mano el T exacto (lo que hace el commit con `createdAt = updatedAt = T`).
    await db.$executeRaw`UPDATE "Patient" SET "updatedAt" = ${T} WHERE id = ${id}`;
    const applied = o.applied === undefined ? "same" : o.applied;
    const data: Record<string, unknown> = {
      row: { firstName: "PHI-Nombre", lastName: `PHI-Apellido-${s}`, documentId, coverages: coverage ? [{ insurerName: coverage.insurer, planName: coverage.planName, memberId: coverage.memberId }] : [] },
    };
    if (applied === "same") {
      data.appliedCoverage = coverage
        ? { insurer: coverage.insurer, insurerId: null, payerPlanId: null, planName: coverage.planName, memberId: coverage.memberId, copagoCents: null, validUntil: null }
        : null;
    } else if (applied === null) data.appliedCoverage = null;
    const rowNumber = nextRow(batchId);
    await db.patientImportRow.create({
      data: {
        id: cuid(),
        tenantId: t.tenantId,
        batchId,
        rowNumber,
        unitKey: `u${rowNumber}`,
        externalId,
        source: { firstName: "PHI-Nombre", identification: documentId, emails: `phi-${s}@mail.test` },
        data: data as object,
        kind: o.kind ?? (created ? "NEW" : "FILL"),
        plannedPatientId: id,
        fillFields: o.fillFields ?? [],
        status: "APPLIED",
        resultPatientId: id,
        appliedAt: T,
      },
    });
    return { id, T, documentId, externalId };
  }

  type UndoOut = Awaited<ReturnType<typeof undoPatientImportChunk>>;

  /** El loop del cliente (IMP-UI2): llama hasta `done` o error. Devuelve todas las respuestas. */
  async function undoAll(userId: string, batchId: string, max = 10): Promise<UndoOut[]> {
    asUser(userId);
    const out: UndoOut[] = [];
    for (let i = 0; i < max; i++) {
      const r = await undoPatientImportChunk(batchId);
      out.push(r);
      if (!r.ok || r.data.done) break;
    }
    return out;
  }

  const patientRow = (id: string) =>
    db.patient.findUniqueOrThrow({ where: { id }, select: { archivedAt: true, archivedReason: true, updatedAt: true, phone: true, email: true } });
  const stagingOf = (batchId: string, patientId: string) =>
    db.patientImportRow.findFirstOrThrow({ where: { batchId, resultPatientId: patientId }, select: { status: true, keptReasons: true } });
  const batchRow = (id: string) => db.patientImportBatch.findUniqueOrThrow({ where: { id } });

  // ── relaciones de §B.8 (una fila real por tabla) ────────────────────────────────────────────────────────────

  let waAccount: string | null = null;
  let mpAccount: string | null = null;

  async function clinicalNote(t: EphemeralTenant, patientId: string) {
    return db.clinicalNote.create({
      data: {
        tenantId: t.tenantId,
        patientId,
        body: "Evolución",
        occurredAt: new Date(),
        authorUserId: t.userId,
        authorPractitionerId: t.practitionerId,
        authorName: "Kine Titular",
        idempotencyKey: `impundo-${randomUUID()}`,
      },
    });
  }

  const TOUCH: Record<UndoRelation, (t: EphemeralTenant, patientId: string) => Promise<unknown>> = {
    booking: (t, patientId) =>
      db.booking.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          practitionerId: t.practitionerId,
          serviceId: t.serviceId,
          scheduledFor: new Date(Date.now() + 3 * DAY),
          durationMin: 45,
          status: "CONFIRMED",
          idempotencyKey: `impundo-${randomUUID()}`,
        },
      }),
    clinical_note: (t, patientId) => clinicalNote(t, patientId),
    patient_file: (t, patientId) =>
      db.patientFile.create({
        data: { tenantId: t.tenantId, patientId, name: "estudio.pdf", mime: "application/pdf", sizeBytes: 10, storageKey: `stub/${randomUUID()}` },
      }),
    patient_document: async (t, patientId) => {
      const note = await clinicalNote(t, patientId);
      const SHA = "a".repeat(64);
      return db.patientDocument.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          noteId: note.id,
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
          idempotencyKey: `impundo-${randomUUID()}`,
        },
      });
    },
    online_charge: async (t, patientId) => {
      if (!mpAccount) {
        mpAccount = (
          await db.mpAccount.create({
            data: {
              tenantId: t.tenantId,
              practitionerId: t.practitionerId,
              kind: "PRACTITIONER",
              mpUserId: "123456",
              liveMode: false,
              webhookRef: randomUUID().replace(/-/g, "").slice(0, 22),
              connectedByUserId: t.userId,
              connectedAt: new Date(),
            },
          })
        ).id;
      }
      // Link libre (sin turno): así el único motivo es el cobro.
      return db.onlineCharge.create({
        data: {
          tenantId: t.tenantId,
          origin: "LINK",
          kind: "FREE",
          mpAccountId: mpAccount,
          practitionerId: t.practitionerId,
          patientId,
          amountCents: 2500,
          concept: "Sesión suelta",
          publicToken: randomUUID().replace(/-/g, "").slice(0, 22),
          createdByUserId: t.userId,
          expiresAt: new Date(Date.now() + HOUR),
          idempotencyKey: `link:${randomUUID()}`,
        },
      });
    },
    treatment_program: (t, patientId) =>
      db.treatmentProgram.create({ data: { tenantId: t.tenantId, patientId, title: "Plan", startDate: new Date() } }),
    eva_score: (_t, patientId) => db.evaScore.create({ data: { patientId, value: 5 } }),
    patient_share: (t, patientId) => db.patientShare.create({ data: { tenantId: t.tenantId, patientId, practitionerId: kineA.practitionerId } }),
    patient_change_request: (t, patientId) => db.patientChangeRequest.create({ data: { tenantId: t.tenantId, patientId, changes: {} } }),
    whatsapp_message: async (t, patientId) => {
      if (!waAccount) {
        waAccount = (
          await db.whatsAppAccount.create({
            data: {
              tenantId: t.tenantId,
              mode: "fake",
              wabaId: String(Date.now()).slice(-12),
              phoneNumberId: String(Date.now() + 1).slice(-12),
              status: "ACTIVE",
              setupStep: "DONE",
              connectedByUserId: t.userId,
              connectedAt: new Date(),
            },
          })
        ).id;
      }
      return db.whatsAppMessage.create({
        data: {
          tenantId: t.tenantId,
          accountId: waAccount,
          patientId,
          kind: "TEST",
          trigger: "MANUAL",
          idempotencyKey: `test:${randomUUID()}`,
          templateName: "hello_world",
          toHash: "b".repeat(64),
          toMasked: "+54 9 11 ****-1234",
          expiresAt: new Date(Date.now() + HOUR),
        },
      });
    },
    emergency_contact: (_t, patientId) => db.emergencyContact.create({ data: { patientId, name: "Contacto", phone: "1100000000" } }),
    patient_exercise_share: async (t, patientId) => {
      const s = uniqueSuffix();
      const ex = await db.exercise.create({ data: { tenantId: t.tenantId, slug: `impundo-${s}`.toLowerCase(), name: `Ejercicio ${s}` } });
      return db.patientExerciseShare.create({ data: { tenantId: t.tenantId, patientId, exerciseId: ex.id, sharedByUserId: t.userId } });
    },
    // INT-W3 (IMP-UNDO-2).
    clinical_case: (t, patientId) =>
      db.clinicalCase.create({
        data: { tenantId: t.tenantId, authorId: t.practitionerId, selectedZones: [], refinements: {}, patientId },
      }),
    portal_link_request: async (t, patientId) => {
      const uid = `test-user-plr-${uniqueSuffix()}`;
      await db.userProfile.create({ data: { id: uid, email: `${uid}@test.local`, fullName: "Paciente Portal" } });
      return db.portalLinkRequest.create({ data: { tenantId: t.tenantId, patientId, userId: uid } });
    },
    // BC2 (W0-REV-2): «Compartir mi HC con…» (grant AUTHOR) y «Mi diagnóstico» (resumen por autor). Molde directo, sin
    // tocar `Patient.updatedAt` (así el único motivo es la relación); la action real va en [HCR-IMP1].
    clinical_access_grant: (t, patientId) =>
      db.clinicalAccessGrant.create({
        data: {
          tenantId: t.tenantId,
          patientId,
          scope: "AUTHOR",
          authorPractitionerId: t.practitionerId,
          granteePractitionerId: kineA.practitionerId,
          source: "MANUAL",
          createdByUserId: t.userId,
        },
      }),
    clinical_summary: (t, patientId) =>
      db.patientClinicalSummary.create({
        data: { tenantId: t.tenantId, patientId, authorPractitionerId: t.practitionerId, diagnosisTitle: "Lumbalgia" },
      }),
  };

  // ── [IMP-UNDO1] ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO1] no tocados → archivados con «Import deshecho» (archivedAt = updatedAt = T), filas UNDONE, lote UNDONE con counts.undo; audit sin PHI; nada se borra", async () => {
    const batch = await makeBatch(A, { counts: { byKind: { NEW: 2 }, rows: 2 } });
    const p1 = await importedPatient(A, batch);
    const p2 = await importedPatient(A, batch, { coverage: null, applied: null });
    const before = await db.patient.count({ where: { tenantId: A.tenantId } });

    const out = await undoAll(A.userId, batch);
    expect(out.map((r) => r.ok)).toEqual([true, true]);
    expect(out[0]).toEqual({ ok: true, data: { done: false, archived: 2, kept: 0 } });
    expect(out[1]).toEqual({ ok: true, data: { done: true, archived: 2, kept: 0, restored: 0 } });

    for (const p of [p1, p2]) {
      const row = await patientRow(p.id);
      expect(row.archivedReason).toBe("import_undo");
      expect(row.archivedAt).not.toBeNull();
      // D-IMP-1 lee «intacto desde el deshacer» como updatedAt = archivedAt.
      expect(row.updatedAt.getTime()).toBe(row.archivedAt!.getTime());
      expect(await stagingOf(batch, p.id)).toEqual({ status: "UNDONE", keptReasons: [] });
    }
    // Sin borrado duro: la ficha y su cobertura siguen.
    expect(await db.patient.count({ where: { tenantId: A.tenantId } })).toBe(before);
    expect(await db.coverage.count({ where: { patientId: p1.id } })).toBe(1);

    const b = await batchRow(batch);
    expect(b.status).toBe("UNDONE");
    expect(b.undoneById).toBe(A.userId);
    expect(b.undoneAt).not.toBeNull();
    expect(b.counts).toMatchObject({ byKind: { NEW: 2 }, rows: 2, undo: { archived: 2, kept: 0, restored: 0, restoreBlocked: 0 } });

    const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, action: "patientImport.undo", entityId: batch }, orderBy: { createdAt: "asc" } });
    expect(audits.map((a) => (a.payload as { phase: string }).phase)).toEqual(["chunk", "done"]);
    expect(audits.every((a) => a.actorId === A.userId)).toBe(true);
    expect(JSON.stringify(audits.map((a) => a.payload))).not.toMatch(/PHI-|@mail\.test|\d{8}/);
  });

  // ── [IMP-UNDO2..5] un test por criterio de «tocado» ─────────────────────────────────────────────────────────

  it("[IMP-UNDO2] el SQL del deshacer mira EXACTAMENTE las 12 tablas de §B.8 + las 2 de IMP-UNDO-2 + las 2 de BC2, y cada una (salvo ClinicalCase) tiene FK a Patient (el FOR UPDATE espera un INSERT en vuelo)", async () => {
    expect(UNDO_RELATION_SQL.map((r) => r.table)).toEqual(UNDO_RELATIONS.map((r) => r.model));
    expect(UNDO_RELATION_SQL).toHaveLength(16);
    const fks = await db.$queryRaw<{ t: string }[]>`
      SELECT DISTINCT replace(conrelid::regclass::text, '"', '') AS t FROM pg_constraint
       WHERE contype = 'f' AND confrelid = '"Patient"'::regclass`;
    const withFk = new Set(fks.map((r) => r.t));
    // ClinicalCase (IMP-UNDO-2) no tiene FK: `patientId` suelto desde el diagnóstico. Lo cubre el barrido del cierre.
    for (const r of UNDO_RELATION_SQL) expect(withFk.has(r.table), r.table).toBe(r.table !== "ClinicalCase");
  });

  it.each(UNDO_RELATIONS.map((r) => [r.reason] as const))(
    "[IMP-UNDO2] tocado por %s → KEPT con ese motivo y la ficha activa; el vecino intacto se archiva",
    async (reason) => {
      const batch = await makeBatch(A);
      const touched = await importedPatient(A, batch);
      const intact = await importedPatient(A, batch);
      await TOUCH[reason](A, touched.id);

      const out = await undoAll(A.userId, batch);
      expect(out.at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1, kept: 1 } });
      const kept = await stagingOf(batch, touched.id);
      expect(kept.status).toBe("KEPT");
      expect(kept.keptReasons).toContain(reason);
      // Solo motivos que vienen de la relación (patient_document trae su ficha clínica).
      const allowed = reason === "patient_document" ? ["clinical_note", "patient_document"] : [reason];
      expect(kept.keptReasons.every((k) => allowed.includes(k)), kept.keptReasons.join(",")).toBe(true);
      expect((await patientRow(touched.id)).archivedAt).toBeNull();
      expect((await patientRow(intact.id)).archivedReason).toBe("import_undo");
    },
  );

  it("[HCR-IMP1] BC2 (W0-REV-2): «Compartir mi HC con…» y «Usar como diagnóstico» con las actions reales → KEPT por la relación nueva (grant / resumen por autor), nunca por PatientShare ni Patient.diagnosis*", async () => {
    const batch = await makeBatch(A);
    const shared = await importedPatient(A, batch);
    const dx = await importedPatient(A, batch);
    const intact = await importedPatient(A, batch);
    asUser(A.userId);
    expect(await shareAuthorClinicalRecord({ patientId: shared.id, granteePractitionerIds: [kineA.practitionerId] })).toMatchObject({ ok: true });
    asUser(A.userId);
    expect(await setPatientDiagnosis(dx.id, "Lumbalgia", "")).toMatchObject({ ok: true });
    // Lo que escribieron las actions (M32): grant AUTHOR y resumen del autor; PatientShare y Patient.diagnosis* quietos.
    expect(await db.clinicalAccessGrant.count({ where: { tenantId: A.tenantId, patientId: shared.id, revokedAt: null } })).toBe(1);
    expect(await db.patientClinicalSummary.count({ where: { tenantId: A.tenantId, patientId: dx.id } })).toBe(1);
    expect(await db.patientShare.count({ where: { patientId: { in: [shared.id, dx.id] } } })).toBe(0);

    const out = await undoAll(A.userId, batch);
    expect(out.at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1, kept: 2 } });
    const keptShared = await stagingOf(batch, shared.id);
    const keptDx = await stagingOf(batch, dx.id);
    expect(keptShared.status).toBe("KEPT");
    expect(keptShared.keptReasons).toContain("clinical_access_grant");
    expect(keptShared.keptReasons).not.toContain("patient_share");
    expect(keptDx.status).toBe("KEPT");
    expect(keptDx.keptReasons).toContain("clinical_summary");
    expect((await patientRow(shared.id)).archivedAt).toBeNull();
    expect((await patientRow(dx.id)).archivedAt).toBeNull();
    expect((await patientRow(intact.id)).archivedReason).toBe("import_undo");
  });

  it("[IMP-UNDO3] con cuenta del portal (userId no nulo) → KEPT portal_account", async () => {
    const batch = await makeBatch(A);
    const p = await importedPatient(A, batch);
    const uid = `test-user-portal-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id: uid, email: `${uid}@test.local`, fullName: "Paciente Portal" } });
    // Sin pasar por Prisma (`@updatedAt`): el vínculo del portal se prueba solo, sin «edited».
    await db.$executeRaw`UPDATE "Patient" SET "userId" = ${uid} WHERE id = ${p.id}`;

    await undoAll(A.userId, batch);
    expect(await stagingOf(batch, p.id)).toEqual({ status: "KEPT", keptReasons: ["portal_account"] });
    expect((await patientRow(p.id)).archivedAt).toBeNull();
  });

  it("[IMP-UNDO4] editado después del import (updatedAt > appliedAt) → KEPT edited", async () => {
    const batch = await makeBatch(A);
    const p = await importedPatient(A, batch);
    await db.patient.update({ where: { id: p.id }, data: { phone: "+5491199999999" } });

    await undoAll(A.userId, batch);
    expect(await stagingOf(batch, p.id)).toEqual({ status: "KEPT", keptReasons: ["edited"] });
    expect((await patientRow(p.id)).phone).toBe("+5491199999999");
  });

  // CF6d QF-SUP · C-QF-IMP6 (literal): «El deshacer no cambia: un alta con nota sigue «intacta» y se archiva con su nota; si
  // alguien la editó después, queda «modificada» y se conserva. `IMPORT_UNDO_COPY.confirmBody` dice que las notas puestas en
  // fichas existentes no se revierten.» Guarda (no es un bug): la nota del commit no mueve `updatedAt`; la edición sí.
  it("[CF6D-SUP5] deshacer un import con nota: el alta intacta se archiva con su nota; la que editaron después se conserva (KEPT edited)", async () => {
    const batch = await makeBatch(A, { counts: { byKind: { NEW: 2 }, rows: 2 } });
    const intact = await importedPatient(A, batch);
    const edited = await importedPatient(A, batch);
    // Lo que deja el commit (C-QF-IMP5): la nota en el alta con sello = (T, el que importa), en la misma escritura del alta
    // (`createdAt = updatedAt = appliedAt = T`), y la nota en su fila de staging.
    for (const p of [intact, edited]) {
      await db.$executeRaw`
        UPDATE "Patient" SET "officeNote" = 'PHI-nota del import', "officeNoteUpdatedAt" = ${p.T},
               "officeNoteUpdatedByUserId" = ${A.userId}, "updatedAt" = ${p.T}
         WHERE id = ${p.id}`;
      await db.$executeRaw`UPDATE "PatientImportRow" SET note = 'PHI-nota del import' WHERE "batchId" = ${batch} AND "resultPatientId" = ${p.id}`;
    }
    // Una edición desde el perfil (`setPatientOfficeNote` escribe con Prisma: `@updatedAt` se mueve).
    await db.patient.update({
      where: { id: edited.id },
      data: { officeNote: "PHI-nota editada", officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: kineA.userId },
    });

    const out = await undoAll(A.userId, batch);
    expect(out.at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1, kept: 1 } });
    const noteOf = (id: string) =>
      db.patient.findUniqueOrThrow({
        where: { id },
        select: { archivedAt: true, archivedReason: true, officeNote: true, officeNoteUpdatedByUserId: true },
      });
    expect(await noteOf(intact.id)).toMatchObject({ archivedReason: "import_undo", officeNote: "PHI-nota del import", officeNoteUpdatedByUserId: A.userId });
    expect(await stagingOf(batch, intact.id)).toEqual({ status: "UNDONE", keptReasons: [] });
    expect(await noteOf(edited.id)).toEqual({ archivedAt: null, archivedReason: null, officeNote: "PHI-nota editada", officeNoteUpdatedByUserId: kineA.userId });
    expect(await stagingOf(batch, edited.id)).toEqual({ status: "KEPT", keptReasons: ["edited"] });
    // El deshacer no toca la nota de las filas (la limpia la purga, [CF6D-SUP4]) ni la escribe en su audit.
    expect((await db.patientImportRow.findMany({ where: { batchId: batch }, select: { note: true } })).map((r) => r.note)).toEqual([
      "PHI-nota del import",
      "PHI-nota del import",
    ]);
    const audits = await db.auditEvent.findMany({ where: { tenantId: A.tenantId, entityId: batch } });
    expect(JSON.stringify(audits.map((a) => a.payload))).not.toContain("PHI-nota");
    expect(IMPORT_UNDO_COPY.confirmBody).toMatch(/notas del consultorio/);
  });

  it("[IMP-UNDO5] cobertura distinta de la que creó el import (cambiada / agregada / sin huella del import) → KEPT coverage_changed; la misma o el fallback que coincide → archiva", async () => {
    const batch = await makeBatch(A);
    const changed = await importedPatient(A, batch);
    const added = await importedPatient(A, batch);
    const noneImported = await importedPatient(A, batch, { coverage: null, applied: null });
    const fallbackSame = await importedPatient(A, batch, { applied: "absent" });
    const fallbackDiff = await importedPatient(A, batch, { applied: "absent" });
    // Cambios a la cobertura SIN mover Patient.updatedAt (la tabla es otra): se prueba solo este criterio.
    await db.coverage.updateMany({ where: { patientId: changed.id }, data: { memberId: "999" } });
    await db.coverage.create({ data: { patientId: added.id, insurer: "Swiss Medical" } });
    await db.coverage.create({ data: { patientId: noneImported.id, insurer: "IOMA" } });
    await db.coverage.updateMany({ where: { patientId: fallbackDiff.id }, data: { copagoCents: 50_000 } });

    await undoAll(A.userId, batch);
    for (const p of [changed, added, noneImported, fallbackDiff]) {
      expect(await stagingOf(batch, p.id), p.id).toEqual({ status: "KEPT", keptReasons: ["coverage_changed"] });
      expect((await patientRow(p.id)).archivedAt).toBeNull();
    }
    expect((await stagingOf(batch, fallbackSame.id)).status).toBe("UNDONE");
    expect((await patientRow(fallbackSame.id)).archivedReason).toBe("import_undo");
  });

  // ── [IMP-UNDO6] ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO6] «completar vacíos» y reactivados quedan (datos completados NO se revierten, fila APPLIED); archivado a mano antes → KEPT archived sin pisar su archivo", async () => {
    const older = await makeBatch(A, { status: "UNDONE" });
    const batch = await makeBatch(A);
    const created = await importedPatient(A, batch);
    const filled = await importedPatient(A, batch, { created: false, kind: "FILL", fillFields: ["phone", "email"] });
    const reactivated = await importedPatient(A, batch, { created: false, createdByBatch: older, kind: "REACTIVATE" });
    const byHand = await importedPatient(A, batch);
    const handArchivedAt = pastT(10 * 60_000);
    await db.$executeRaw`UPDATE "Patient" SET "archivedAt" = ${handArchivedAt} WHERE id = ${byHand.id}`;

    const out = await undoAll(A.userId, batch);
    expect(out.at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1, kept: 1 } });
    expect((await patientRow(created.id)).archivedReason).toBe("import_undo");
    for (const p of [filled, reactivated]) {
      const row = await patientRow(p.id);
      expect(row.archivedAt).toBeNull();
      // Lo completado sigue: el deshacer no lo toca.
      expect(row.phone).toBe("+5491100000000");
      expect(row.email).toMatch(/@mail\.test$/);
      expect(row.updatedAt.getTime()).toBe(p.T.getTime());
      expect((await stagingOf(batch, p.id)).status).toBe("APPLIED");
    }
    expect(await stagingOf(batch, byHand.id)).toEqual({ status: "KEPT", keptReasons: ["archived"] });
    const hand = await patientRow(byHand.id);
    expect(hand.archivedAt?.getTime()).toBe(handArchivedAt.getTime());
    expect(hand.archivedReason).toBeNull();
  });

  // ── [IMP-UNDO7] ventana ─────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO7] ventana de 7 días: vencida, sin confirmar, deshecha y purgada → copy y nada escrito", async () => {
    const committedAt = pastT(7 * DAY + HOUR);
    const expired = await makeBatch(A, { committedAt });
    const pExp = await importedPatient(A, expired);
    const undone = await makeBatch(A, { status: "UNDONE" });
    const purged = await makeBatch(A, { purgedAt: pastT(HOUR) });
    const draftTenant = await freshTenant();
    const draft = await makeBatch(draftTenant, { status: "DRAFT", undoUntil: null });

    expect(await undoAll(A.userId, expired)).toEqual([{ ok: false, error: IMPORT_UNDO_COPY.windowExpired }]);
    expect(await undoAll(A.userId, undone)).toEqual([{ ok: false, error: IMPORT_UNDO_COPY.alreadyUndone }]);
    expect(await undoAll(A.userId, purged)).toEqual([{ ok: false, error: IMPORT_UNDO_COPY.purged }]);
    expect(await undoAll(draftTenant.userId, draft)).toEqual([{ ok: false, error: IMPORT_UNDO_COPY.notCommitted }]);

    expect((await patientRow(pExp.id)).archivedAt).toBeNull();
    expect((await stagingOf(expired, pExp.id)).status).toBe("APPLIED");
    expect((await batchRow(expired)).status).toBe("COMMITTED");
    expect((await batchRow(draft)).status).toBe("DRAFT");
  });

  it("[IMP-UNDO7] el último instante de la ventana todavía deshace; un UNDOING cortado sigue aunque la ventana haya vencido", async () => {
    const t = await freshTenant();
    const last = await makeBatch(t, { undoUntil: new Date(Date.now() + 60_000) });
    const pl = await importedPatient(t, last);
    expect((await undoAll(t.userId, last)).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1 } });
    expect((await patientRow(pl.id)).archivedReason).toBe("import_undo");

    const resumed = await makeBatch(t, { status: "UNDOING", committedAt: pastT(8 * DAY) });
    const pr = await importedPatient(t, resumed);
    expect((await undoAll(t.userId, resumed)).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1 } });
    expect((await patientRow(pr.id)).archivedReason).toBe("import_undo");
    expect((await batchRow(resumed)).status).toBe("UNDONE");
  });

  // ── [IMP-UNDO8] tramos de 500 ───────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO8] 501 pacientes → tramo de 500, tramo de 1 y cierre aparte; el lote queda UNDOING entre tramos", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const T = pastT(HOUR);
    const ids = Array.from({ length: 501 }, () => cuid());
    await db.patient.createMany({
      data: ids.map((id, i) => ({
        id,
        tenantId: t.tenantId,
        firstName: "PHI-Nombre",
        lastName: `PHI-Lote-${i}`,
        documentId: dni(),
        assignedPractitionerId: t.practitionerId,
        importBatchId: batch,
        externalSource: "drapp",
        externalId: `drapp-bulk-${batch}-${i}`,
        createdAt: T,
        updatedAt: T,
      })),
    });
    await db.$executeRaw`UPDATE "Patient" SET "updatedAt" = ${T} WHERE id = ANY(${ids}::text[])`;
    await db.patientImportRow.createMany({
      data: ids.map((id, i) => ({
        id: cuid(),
        tenantId: t.tenantId,
        batchId: batch,
        rowNumber: i + 2,
        unitKey: `u${i + 2}`,
        data: { row: {}, appliedCoverage: null },
        kind: "NEW",
        plannedPatientId: id,
        status: "APPLIED",
        resultPatientId: id,
        appliedAt: T,
      })),
    });

    asUser(t.userId);
    const first = await undoPatientImportChunk(batch);
    expect(first).toEqual({ ok: true, data: { done: false, archived: 500, kept: 0 } });
    expect((await batchRow(batch)).status).toBe("UNDOING");
    const second = await undoPatientImportChunk(batch);
    expect(second).toEqual({ ok: true, data: { done: false, archived: 1, kept: 0 } });
    const third = await undoPatientImportChunk(batch);
    expect(third).toEqual({ ok: true, data: { done: true, archived: 501, kept: 0, restored: 0 } });
    expect(await db.patient.count({ where: { id: { in: ids }, archivedReason: "import_undo" } })).toBe(501);
    expect((await batchRow(batch)).status).toBe("UNDONE");
    // Ya cerrado: repetir no hace nada.
    expect(await undoPatientImportChunk(batch)).toEqual({ ok: false, error: IMPORT_UNDO_COPY.alreadyUndone });
  });

  // ── [IMP-UNDO9] quién ───────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO9] C-IMP2: sin tenant.sensitive, soporte y lote de otro consultorio → error y nada escrito", async () => {
    const batch = await makeBatch(A);
    const p = await importedPatient(A, batch);
    const foreign = await makeBatch(B);
    const pB = await importedPatient(B, foreign);

    expect(await undoAll(kineA.userId, batch)).toEqual([{ ok: false, error: IMPORT_ERROR_COPY.forbidden }]);
    // OWNER de A con el id de un lote de B: «no encontrado» (where a mano), igual que uno inexistente.
    expect(await undoAll(A.userId, foreign)).toEqual([{ ok: false, error: IMPORT_ERROR_COPY.closed }]);
    expect(await undoAll(A.userId, "no/valido")).toEqual([{ ok: false, error: IMPORT_ERROR_COPY.closed }]);

    asUser(H.userId);
    expect((await startSupport(A.tenantId, "Ayuda con la importación")).ok).toBe(true);
    expect(await undoPatientImportChunk(batch)).toEqual({ ok: false, error: IMPORT_ERROR_COPY.support });
    cookies().delete(SUPPORT_COOKIE);

    expect((await patientRow(p.id)).archivedAt).toBeNull();
    expect((await batchRow(batch)).status).toBe("COMMITTED");
    expect((await patientRow(pB.id)).archivedAt).toBeNull();
    expect((await batchRow(foreign)).status).toBe("COMMITTED");
  });

  // ── [IMP-UNDO10] lock ───────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO10] el tramo toma kinesoft:pimport:<tenant>: espera a otra tx del import del mismo consultorio", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const p = await importedPatient(t, batch);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const holder = db.$transaction(
      async (tx) => {
        await lockPatientImport(tx, t.tenantId);
        locked();
        await gate;
      },
      { timeout: 20_000, maxWait: 5_000 },
    );
    await lockedP;
    const undo = undoAll(t.userId, batch);
    await waitForAdvisoryWaiter(db, patientImportLockKey(t.tenantId));
    // Mientras espera, nada cambió.
    expect((await patientRow(p.id)).archivedAt).toBeNull();
    release();
    await holder;
    expect((await undo).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1 } });
  });

  // ── [IMP-UNDO11] reimportar ─────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO11] reimportar: externalId de un «Import deshecho» no se duplica (único con archivados); intacto → OVERWRITE, editado → FILL; restaurar limpia el motivo", async () => {
    const batch = await makeBatch(A);
    const intact = await importedPatient(A, batch);
    const later = await importedPatient(A, batch);
    await undoAll(A.userId, batch);

    // Un alta nueva con el mismo origen + id externo choca: la reimportación tiene que REACTIVAR, no crear.
    await expect(
      db.patient.create({
        data: { tenantId: A.tenantId, firstName: "Otra", lastName: "Alta", externalSource: "drapp", externalId: intact.externalId },
      }),
    ).rejects.toMatchObject({ code: "P2002" });

    const facts = async (id: string) => {
      const p = await db.patient.findUniqueOrThrow({ where: { id }, select: { archivedAt: true, archivedReason: true, updatedAt: true, userId: true } });
      return { ...p, relations: {} };
    };
    expect(reimportMode(await facts(intact.id))).toBe("OVERWRITE");
    // Alguien la tocó después del deshacer (sigue archivada): ya no se pisa, se completan vacíos.
    await db.patient.update({ where: { id: later.id }, data: { notes: "Llamó por teléfono" } });
    expect(reimportMode(await facts(later.id))).toBe("FILL");

    // Restaurar (lo que hace la reactivación o Archivados): el trigger limpia el motivo sin romper el CHECK.
    await db.patient.update({ where: { id: intact.id }, data: { archivedAt: null } });
    expect(await patientRow(intact.id)).toMatchObject({ archivedAt: null, archivedReason: null });
  });

  // ── [IMP-UNDO12..14] carrera con un turno nuevo ─────────────────────────────────────────────────────────────

  async function waitBlockedBy(pid: number, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const r = await db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if ((r[0]?.n ?? 0) > 0) return;
      if (Date.now() > deadline) throw new Error("el deshacer nunca quedó esperando al turno: la carrera no se probó");
      await new Promise((res) => setTimeout(res, 25));
    }
  }

  it("[IMP-UNDO12] carrera (A): turno insertado SIN commit → el deshacer espera el lock de la ficha, ve el turno al comitear y la mantiene", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const raced = await importedPatient(t, batch);
    const calm = await importedPatient(t, batch);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let gotPid!: (n: number) => void;
    const pidP = new Promise<number>((r) => (gotPid = r));
    const bookingTx = db.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.booking.create({
          data: {
            tenantId: t.tenantId,
            patientId: raced.id,
            practitionerId: t.practitionerId,
            serviceId: t.serviceId,
            scheduledFor: new Date(Date.now() + 2 * DAY),
            durationMin: 45,
            status: "CONFIRMED",
            idempotencyKey: `impundo-${randomUUID()}`,
          },
        });
        gotPid(pid);
        await gate;
      },
      { timeout: 20_000, maxWait: 5_000 },
    );
    const pid = await pidP;
    const undo = undoAll(t.userId, batch);
    await waitBlockedBy(pid);
    release();
    await bookingTx;
    expect((await undo).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1, kept: 1 } });
    expect(await stagingOf(batch, raced.id)).toEqual({ status: "KEPT", keptReasons: ["booking"] });
    expect((await patientRow(raced.id)).archivedAt).toBeNull();
    expect((await patientRow(calm.id)).archivedReason).toBe("import_undo");
  });

  it("[IMP-UNDO13] carrera (B) dentro del deshacer: turno comiteado entre el último tramo y el cierre → el barrido restaura la ficha (KEPT booking)", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const raced = await importedPatient(t, batch);
    const calm = await importedPatient(t, batch);
    asUser(t.userId);
    expect(await undoPatientImportChunk(batch)).toEqual({ ok: true, data: { done: false, archived: 2, kept: 0 } });
    // CZ M33b (§H-1 de BC3): desde «Booking_reject_import_undone» la base ya no deja comitear ese turno: un INSERT sobre la
    // ficha archivada por el deshacer da P0001 «import-undone» (el barrido del cierre queda como segunda barrera).
    await expect(TOUCH.booking(t, raced.id)).rejects.toThrow(/import-undone/);
    // El barrido sigue probado con el estado de ANTES de M33b: el alta había leído la ficha antes del archivo y comitea
    // ahora (la FK solo pide que exista). Para llegar a ese estado se apaga el trigger SOLO durante ese INSERT (los tests de
    // integración corren en serie, en un solo proceso).
    await db.$executeRawUnsafe(`ALTER TABLE "Booking" DISABLE TRIGGER "Booking_reject_import_undone"`);
    try {
      await TOUCH.booking(t, raced.id);
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "Booking" ENABLE TRIGGER "Booking_reject_import_undone"`);
    }
    expect(await undoPatientImportChunk(batch)).toEqual({ ok: true, data: { done: true, archived: 1, kept: 1, restored: 1 } });
    expect(await stagingOf(batch, raced.id)).toEqual({ status: "KEPT", keptReasons: ["booking"] });
    expect(await patientRow(raced.id)).toMatchObject({ archivedAt: null, archivedReason: null });
    expect((await patientRow(calm.id)).archivedReason).toBe("import_undo");
    expect((await batchRow(batch)).counts).toMatchObject({ undo: { archived: 1, kept: 1, restored: 1 } });
  });

  it("[IMP-UNDO13] una ficha que alguien RESTAURÓ entre el último tramo y el cierre (turnero D-IMP-2, Archivados) no queda listada como deshecha: KEPT edited", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const reopened = await importedPatient(t, batch);
    const calm = await importedPatient(t, batch);
    asUser(t.userId);
    expect(await undoPatientImportChunk(batch)).toEqual({ ok: true, data: { done: false, archived: 2, kept: 0 } });
    await db.patient.update({ where: { id: reopened.id }, data: { archivedAt: null } });
    expect(await undoPatientImportChunk(batch)).toEqual({ ok: true, data: { done: true, archived: 1, kept: 1, restored: 0 } });
    expect(await stagingOf(batch, reopened.id)).toEqual({ status: "KEPT", keptReasons: ["edited"] });
    expect(await patientRow(reopened.id)).toMatchObject({ archivedAt: null, archivedReason: null });
    expect((await stagingOf(batch, calm.id)).status).toBe("UNDONE");
  });

  // Hallazgo IMP-UNDO-1 (aplicado en INT-W3): `validateBookingRefsInTx` (lib/bookings-core.ts) lee la ficha
  // `FOR KEY SHARE` y rechaza un «Import deshecho» (`kind: "import-undone"`).
  it("[IMP-UNDO14] carrera (B) residual: createBooking sobre un «Import deshecho» después del cierre no deja un turno en una ficha archivada", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const p = await importedPatient(t, batch);
    await undoAll(t.userId, batch);
    expect((await patientRow(p.id)).archivedReason).toBe("import_undo");
    asUser(t.userId);
    const res = await createBooking({
      patientId: p.id,
      serviceId: t.serviceId,
      practitionerId: t.practitionerId,
      scheduledFor: new Date(Date.now() + 4 * DAY).toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
      allowOverbooking: true,
      allowPatientOverlap: true,
      allowOutOfHours: true,
      allowBlocked: true,
      allowRoomConflict: true,
    });
    const bookings = await db.booking.count({ where: { patientId: p.id } });
    const row = await patientRow(p.id);
    // Lo correcto: o el alta se rechazó, o la ficha quedó activa (reactivada). Se eligió rechazar, con su copy.
    expect(bookings === 0 || row.archivedAt === null).toBe(true);
    // CZ (§35.3): el copy del contrato de CZ-MIG (el mismo para el rechazo de la app y para el P0001 del trigger de M33b).
    expect(res).toEqual({ ok: false, error: "Ese paciente está en Archivados (importación deshecha). Restauralo antes de darle un turno." });
    expect(bookings).toBe(0);
  });

  // ── ZF1 (cierre de BC1): IMP-UNDO-1b, ZA-1, ZA-2 (b), ZA-3, ZA-4, REP-PERF-1 ───────────────────────────────────

  const IMPORT_UNDONE_COPY = "Ese paciente está en Archivados (importación deshecha). Restauralo antes de darle un turno.";
  /** Todos los avisos forzados: el alta llega a la tx de escritura sin cortar en un aviso (como `[IMP-UNDO14]`). */
  const FORCE = {
    allowOverbooking: true,
    allowPatientOverlap: true,
    allowSamePatientDay: true,
    allowOutOfHours: true,
    allowBlocked: true,
    allowRoomConflict: true,
    allowIntervalCap: true,
    allowOtherService: true,
  } as const;

  /** Toma la clave de HORA del alta en otra conexión: el alta pasa el preflight y espera ahí, antes de escribir. */
  async function holdHourKey(t: EphemeralTenant, when: Date) {
    const key = orderedAgendaLockKeys({ hour: [hourKeyForStart({ tenantId: t.tenantId, practitionerId: t.practitionerId, start: when })] })[0];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        locked();
        await gate;
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    await lockedP;
    return { key, release: async () => (release(), await holder) };
  }

  it("[IMP-UNDO-1b] carrera: el preflight de createBooking ya vio la ficha activa y el deshacer (tramo + cierre) entra antes del INSERT → la tx de escritura relee el motivo y rechaza; no queda turno", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const p = await importedPatient(t, batch);
    const when = new Date("2027-12-14T13:00:00.000Z");
    const hold = await holdHourKey(t, when);
    asUser(t.userId);
    const booking = createBooking({
      patientId: p.id,
      serviceId: t.serviceId,
      practitionerId: t.practitionerId,
      scheduledFor: when.toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
      ...FORCE,
    });
    // El preflight (`validateBookingRefsInTx`) ya comiteó: el alta espera la clave de hora en la tx de escritura.
    await waitForAdvisoryWaiter(db, hold.key, { timeoutMs: 10_000 });
    // El deshacer completo entra en el medio (nunca toma locks de agenda, C-IMP5).
    expect((await undoAll(t.userId, batch)).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1, kept: 0 } });
    await hold.release();
    expect(await booking).toEqual({ ok: false, error: IMPORT_UNDONE_COPY });
    expect(await db.booking.count({ where: { patientId: p.id } })).toBe(0);
    expect((await patientRow(p.id)).archivedReason).toBe("import_undo");
  });

  it("[IMP-UNDO-1b] carrera: un tramo del deshacer EN VUELO (ficha FOR UPDATE, archivada sin commit) cuando el alta llega a escribir → el alta espera, relee la versión nueva y rechaza", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const p = await importedPatient(t, batch);
    const when = new Date("2027-12-15T13:00:00.000Z");
    const hold = await holdHourKey(t, when);
    asUser(t.userId);
    const booking = createBooking({
      patientId: p.id,
      serviceId: t.serviceId,
      practitionerId: t.practitionerId,
      scheduledFor: when.toISOString(),
      durationMin: 45,
      idempotencyKey: randomUUID(),
      ...FORCE,
    });
    await waitForAdvisoryWaiter(db, hold.key, { timeoutMs: 10_000 });
    // Lo que hace el tramo (paso 3 y 5): la ficha `FOR UPDATE` y archivada, SIN comitear todavía.
    let commitUndo!: () => void;
    const undoGate = new Promise<void>((r) => (commitUndo = r));
    let gotPid!: (n: number) => void;
    const pidP = new Promise<number>((r) => (gotPid = r));
    const undoTx = db.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`SELECT id FROM "Patient" WHERE id = ${p.id} FOR UPDATE`;
        await tx.$executeRaw`UPDATE "Patient" SET "archivedAt" = now(), "updatedAt" = now(), "archivedReason" = 'import_undo' WHERE id = ${p.id}`;
        gotPid(pid);
        await undoGate;
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    const undoPid = await pidP;
    await hold.release();
    // El alta tomó sus claves y quedó esperando la ficha que tiene el tramo.
    await waitBlockedBy(undoPid, 10_000);
    commitUndo();
    await undoTx;
    expect(await booking).toEqual({ ok: false, error: IMPORT_UNDONE_COPY });
    expect(await db.booking.count({ where: { patientId: p.id } })).toBe(0);
  });

  it("[IMP-UNDO-1b] lote de turnos (createBookingsBatch): la misma carrera → se rechaza con el copy y no crea ninguno", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const p = await importedPatient(t, batch);
    // Lunes 13-dic-2027 10:00 AR (`daysOfWeek` 0 = lunes).
    const when = new Date("2027-12-13T13:00:00.000Z");
    const hold = await holdHourKey(t, when);
    asUser(t.userId);
    const run = createBookingsBatch({
      patientId: p.id,
      serviceId: t.serviceId,
      practitionerId: t.practitionerId,
      scheduledFor: when.toISOString(),
      durationMin: 45,
      count: 1,
      daysOfWeek: [0],
      allowOverbooking: true,
      allowIntervalCap: true,
      allowRoomConflict: true,
      idempotencyKey: randomUUID(),
    });
    await waitForAdvisoryWaiter(db, hold.key, { timeoutMs: 10_000 });
    expect((await undoAll(t.userId, batch)).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1 } });
    await hold.release();
    expect(await run).toEqual({ ok: false, error: IMPORT_UNDONE_COPY });
    expect(await db.booking.count({ where: { patientId: p.id } })).toBe(0);
  });

  it("[ZA-2] editar un turno cambiándole el paciente a un «Import deshecho» → rechazo con el copy, el turno no cambia", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const undone = await importedPatient(t, batch);
    await undoAll(t.userId, batch);
    expect((await patientRow(undone.id)).archivedReason).toBe("import_undo");
    const other = await db.patient.create({ data: { tenantId: t.tenantId, firstName: "Otro", lastName: `Paciente ${uniqueSuffix()}` } });
    const b = (await TOUCH.booking(t, other.id)) as { id: string; updatedAt: Date };
    asUser(t.userId);
    const res = await updateBooking({ id: b.id, patientId: undone.id, expectedUpdatedAt: b.updatedAt.toISOString() });
    expect(res).toMatchObject({ ok: false, error: IMPORT_UNDONE_COPY });
    expect((await db.booking.findUniqueOrThrow({ where: { id: b.id }, select: { patientId: true } })).patientId).toBe(other.id);
  });

  it("[ZA-1] «Deshacer» con OTRO lote abierto (borrador) → copy claro, sin escribir: A sigue COMMITTED y B intacto", async () => {
    const t = await freshTenant();
    const a = await makeBatch(t);
    const p = await importedPatient(t, a);
    const b = await makeBatch(t, { status: "DRAFT", undoUntil: null, createdAt: pastT(10 * 60_000) });
    const bBefore = await batchRow(b);
    expect(await undoAll(t.userId, a)).toEqual([{ ok: false, error: IMPORT_UNDO_COPY.otherOpen }]);
    expect((await batchRow(a)).status).toBe("COMMITTED");
    expect(await batchRow(b)).toEqual(bBefore);
    expect((await patientRow(p.id)).archivedAt).toBeNull();
    expect(await stagingOf(a, p.id)).toEqual({ status: "APPLIED", keptReasons: [] });
    // Con el borrador descartado, el mismo deshacer anda.
    await db.patientImportBatch.update({ where: { id: b }, data: { status: "DISCARDED" } });
    expect((await undoAll(t.userId, a)).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 1 } });
  });

  it("[ZA-1] el chequeo de «otro lote abierto» solo corre en el PRIMER tramo (COMMITTED → UNDOING): un UNDOING cortado se retoma", async () => {
    const t = await freshTenant();
    const a = await makeBatch(t);
    await importedPatient(t, a);
    await importedPatient(t, a);
    // Lote ya en UNDOING (tramo previo cortado): el único de «un lote abierto» es él mismo; el deshacer sigue.
    await db.patientImportBatch.update({ where: { id: a }, data: { status: "UNDOING" } });
    expect((await undoAll(t.userId, a)).at(-1)).toMatchObject({ ok: true, data: { done: true, archived: 2 } });
  });

  it("[ZA-3] cada EXISTS de «tocado» filtra por consultorio en las tablas que tienen tenantId (sin eso, seq scan de la tabla de TODOS los consultorios por ficha)", async () => {
    const cols = await db.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId'`;
    const withTenant = new Set(cols.map((c) => c.table_name));
    for (const r of UNDO_RELATION_SQL) {
      const sql = undoRelationExistsSql(r, "$9");
      expect(sql, r.table).toContain(`x."patientId" = p.id`);
      if (withTenant.has(r.table)) expect(sql, r.table).toContain(`x."tenantId" = $9`);
      else expect(sql, r.table).not.toContain(`"tenantId"`);
    }
    // Las 2 sin tenantId (EvaScore, EmergencyContact) tienen índice por patientId: no barren la tabla.
    expect(UNDO_RELATION_SQL.filter((r) => !withTenant.has(r.table)).map((r) => r.table).sort()).toEqual(["EmergencyContact", "EvaScore"]);
    // (El plan en sí depende del tamaño de la tabla: en el Docker local, con pocas filas, Postgres elige seq scan igual.
    // Lo que se fija acá es que el filtro por consultorio esté; el EXPLAIN con datos de prod lo justificó ZA.)
  });

  it("[ZA-4] la purga borra también el encabezado guardado (una planilla sin encabezado guarda ahí la 1.ª fila) y el id externo de cada fila (puede ser el DNI)", async () => {
    const t = await freshTenant();
    const due = await makeBatch(t, { committedAt: pastT(7 * DAY + HOUR) });
    await db.patientImportBatch.update({
      where: { id: due },
      data: { mapping: { header: ["PHI-Ana", "PHI-Perez", "30111222", "+5491100000000"], fields: ["firstName", "lastName", "documentId", "phones"] } },
    });
    const r = nextRow(due);
    await db.patientImportRow.create({
      data: {
        id: cuid(), tenantId: t.tenantId, batchId: due, rowNumber: r, unitKey: `u${r}`, externalId: "30111223",
        source: { firstName: "PHI-Nombre" }, data: { row: {} }, kind: "NEW", plannedPatientId: cuid(), status: "APPLIED",
      },
    });
    const now = new Date();
    expect((await runPatientImportPurge(now)).errors).toBe(0);
    const b = await batchRow(due);
    expect(b.purgedAt?.getTime()).toBe(now.getTime());
    expect(b.mapping).toEqual({ header: [], fields: [] });
    expect(await db.patientImportRow.findMany({ where: { batchId: due }, select: { externalId: true, status: true, kind: true } })).toEqual([
      { externalId: null, status: "APPLIED", kind: "NEW" },
    ]);
  });

  it("[IMP-UNDO-PERF] (REP-PERF-1) lote de 6.000 fichas recién confirmado (sin ANALYZE): el primer tramo del deshacer tarda < 2 s (antes: nested loop O(fichas × filas), 8-12 s)", async () => {
    const t = await freshTenant();
    const batch = await makeBatch(t);
    const N = 6000;
    const T = pastT(HOUR);
    await db.$executeRaw`
      INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "importBatchId", "externalSource", "externalId", "createdAt", "updatedAt")
      SELECT ${batch} || '-p' || lpad(g::text, 5, '0'), ${t.tenantId}, 'PHI-N', 'PHI-A' || g, ${batch}, 'drapp', ${batch} || '-e' || g, ${T}, ${T}
        FROM generate_series(1, ${N}::int) g`;
    await db.$executeRaw`
      INSERT INTO "PatientImportRow" (id, "tenantId", "batchId", "rowNumber", "unitKey", "externalId", "data", kind, "plannedPatientId", status, "resultPatientId", "appliedAt")
      SELECT ${batch} || '-r' || g, ${t.tenantId}, ${batch}, g + 1, 'u' || g, ${batch} || '-e' || g, '{"appliedCoverage":null}'::jsonb, 'NEW',
             ${batch} || '-p' || lpad(g::text, 5, '0'), 'APPLIED', ${batch} || '-p' || lpad(g::text, 5, '0'), ${T}
        FROM generate_series(1, ${N}::int) g`;
    asUser(t.userId);
    const t0 = Date.now();
    const first = await undoPatientImportChunk(batch);
    const ms = Date.now() - t0;
    expect(first).toEqual({ ok: true, data: { done: false, archived: 500, kept: 0 } });
    expect(ms, `primer tramo: ${ms} ms`).toBeLessThan(2_000);
  }, 120_000);

  // ── [IMP-UNDO15] purga ──────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-UNDO15] purga: borrador/descartado a las 48 h (el borrador → DISCARDED), confirmado y deshecho al vencer undoUntil; source/data/fileName → NULL, conserva estados y conteos; COMMITTING nunca; idempotente; reporte → 410", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 49 * HOUR);
    const tDraft = await freshTenant();
    const tCommitting = await freshTenant();
    const tRecent = await freshTenant();
    const draftOld = await makeBatch(tDraft, { status: "DRAFT", undoUntil: null, createdAt: old, purgeAfter: new Date(old.getTime() + 48 * HOUR) });
    const committingOld = await makeBatch(tCommitting, { status: "COMMITTING", undoUntil: null, createdAt: old, purgeAfter: new Date(old.getTime() + 48 * HOUR) });
    const draftRecent = await makeBatch(tRecent, { status: "DRAFT", undoUntil: null, createdAt: pastT(HOUR) });
    const discardedOld = await makeBatch(A, { status: "DISCARDED", undoUntil: null, createdAt: old, purgeAfter: new Date(old.getTime() + 48 * HOUR) });
    const committedDue = await makeBatch(A, { committedAt: pastT(7 * DAY + HOUR), counts: { byKind: { NEW: 1 } } });
    const undoneDue = await makeBatch(A, { status: "UNDONE", committedAt: pastT(7 * DAY + HOUR) });
    const committedLive = await makeBatch(A);
    for (const b of [draftOld, committingOld, draftRecent, discardedOld, committedDue, undoneDue, committedLive]) {
      const tenant = b === draftOld ? tDraft : b === committingOld ? tCommitting : b === draftRecent ? tRecent : A;
      const r = nextRow(b);
      await db.patientImportRow.create({
        data: {
          id: cuid(),
          tenantId: tenant.tenantId,
          batchId: b,
          rowNumber: r,
          unitKey: `u${r}`,
          source: { firstName: "PHI-Nombre" },
          data: { row: { firstName: "PHI-Nombre" } },
          kind: "NEW",
          plannedPatientId: cuid(),
          warnings: ["DNI_UNUSUAL"],
          status: "PENDING",
        },
      });
    }

    const r1 = await runPatientImportPurge(now);
    expect(r1.errors).toBe(0);

    const state = async (id: string) => {
      const b = await batchRow(id);
      const rows = await db.$queryRaw<{ src: boolean; dat: boolean; status: string; kind: string; warnings: string[] }[]>`
        SELECT source IS NULL AS src, data IS NULL AS dat, status, kind, warnings FROM "PatientImportRow" WHERE "batchId" = ${id}`;
      return { b, rows };
    };
    for (const [id, status] of [
      [draftOld, "DISCARDED"],
      [discardedOld, "DISCARDED"],
      [committedDue, "COMMITTED"],
      [undoneDue, "UNDONE"],
    ] as const) {
      const { b, rows } = await state(id);
      expect(b.status, id).toBe(status);
      expect(b.purgedAt?.getTime(), id).toBe(now.getTime());
      expect(b.fileName).toBeNull();
      expect(rows).toEqual([{ src: true, dat: true, status: "PENDING", kind: "NEW", warnings: ["DNI_UNUSUAL"] }]);
    }
    expect((await batchRow(committedDue)).counts).toEqual({ byKind: { NEW: 1 } });
    // El borrador vencido libera el único de «un lote abierto» del consultorio.
    expect(await db.patientImportBatch.count({ where: { tenantId: tDraft.tenantId, status: { in: ["DRAFT", "COMMITTING", "UNDOING"] } } })).toBe(0);
    for (const id of [committingOld, draftRecent, committedLive]) {
      const { b, rows } = await state(id);
      expect(b.purgedAt, id).toBeNull();
      expect(b.fileName).not.toBeNull();
      expect(rows[0]).toMatchObject({ src: false, dat: false });
    }

    // Idempotente: otra corrida (más tarde) no vuelve a tocar lo purgado.
    await runPatientImportPurge(new Date(now.getTime() + 60_000));
    expect((await batchRow(committedDue)).purgedAt?.getTime()).toBe(now.getTime());
    expect((await batchRow(draftOld)).version).toBe(1);

    // «Solo hasta la purga»: el reporte de un lote purgado ya no se baja; el deshacer tampoco.
    asUser(A.userId);
    const res = await reportGET(new Request(`http://localhost/api/pacientes/importar/${committedDue}/reporte`), { params: { batchId: committedDue } });
    expect(res.status).toBe(410);
    expect(await undoPatientImportChunk(committedDue)).toEqual({ ok: false, error: IMPORT_UNDO_COPY.purged });
  });

  // ── [IMP-UNDO16] reporte ────────────────────────────────────────────────────────────────────────────────────

  describe("[IMP-UNDO16] reporte CSV", () => {
    const get = (batchId: string) =>
      reportGET(new Request(`http://localhost/api/pacientes/importar/${batchId}/reporte`), { params: { batchId } });

    it("[IMP-UNDO16] 200: CSV con fila, id externo, resultado y link; SIN nombre, DNI ni contacto (ni lo del staging); evento patientImport.report sin PHI", async () => {
      const batch = await makeBatch(A);
      const kept = await importedPatient(A, batch, { externalId: "drapp-ext-kept" });
      const archived = await importedPatient(A, batch, { externalId: "drapp-ext-arch" });
      await TOUCH.booking(A, kept.id);
      await undoAll(A.userId, batch);

      asUser(A.userId);
      const res = await get(batch);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="importacion-pacientes-\d{4}-\d{2}-\d{2}\.csv"$/);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(text).toContain("drapp-ext-kept");
      expect(text).toContain(`/pacientes/${kept.id}`);
      expect(text).toContain(`/pacientes/${archived.id}`);
      // Nada de PHI: ni del paciente ni de `source`/`data`, ni el nombre del archivo subido.
      expect(text).not.toMatch(/PHI-|@mail\.test|\+549/);
      for (const d of [kept.documentId, archived.documentId]) expect(text).not.toContain(d);

      const ev = await db.auditEvent.findFirst({ where: { tenantId: A.tenantId, action: "patientImport.report", entityId: batch } });
      expect(ev).toMatchObject({ actorId: A.userId, entity: "PatientImportBatch" });
      expect(JSON.stringify(ev!.payload)).not.toMatch(/PHI-|@mail\.test/);
    });

    it("[IMP-UNDO16] 401 sin sesión, 403 sin tenant.sensitive, 403 soporte, 404 lote ajeno o id inválido", async () => {
      const batch = await makeBatch(A);
      const foreign = await makeBatch(B);
      // Sesión de Supabase sin membresía = sin Actor (molde de tenant-export).
      asUser("test-user-inexistente");
      expect((await get(batch)).status).toBe(401);
      asUser(kineA.userId);
      expect((await get(batch)).status).toBe(403);
      asUser(A.userId);
      expect((await get(foreign)).status).toBe(404);
      expect((await get("../x")).status).toBe(404);

      asUser(H.userId);
      expect((await startSupport(A.tenantId, "Ayuda con la importación")).ok).toBe(true);
      const sup = await get(batch);
      expect(sup.status).toBe(403);
      expect(await sup.text()).not.toMatch(/PHI-|pacientes\//);
      cookies().delete(SUPPORT_COOKIE);
      expect(await db.auditEvent.count({ where: { action: "patientImport.report", entityId: { in: [batch, foreign] } } })).toBe(0);
    });

    it("[IMP-UNDO16] rate limit: 10 por hora por consultorio + usuario; la 11.ª → 429 con Retry-After", async () => {
      const batch = await makeBatch(A);
      asUser(A.userId);
      for (let i = 0; i < 10; i++) expect((await get(batch)).status).toBe(200);
      const res = await get(batch);
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    });
  });
});

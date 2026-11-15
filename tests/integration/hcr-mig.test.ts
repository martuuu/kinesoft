/**
 * M32 `20261114120000_bc_hc_por_registro` · Bloque C, BC2 («HC por registro»), ola W0, sesión HCR-MIG. ADR-046.
 * Diseño: `wip-20/bc-design-hcr.md` §B (SQL literal), §F (tests) y contratos C-HCR2 / C-HCR5 / C-HCR6 / C-HCR10; además el
 * CHECK de F1 (EJ-MIG-H1, decisión de Martin del 13-nov).
 *
 * Qué se prueba (molde ej-m31 / imp-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada caso de
 * escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS aplicado— y
 * como `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma.
 *   [HCR-MIG1]  CHECK de forma de ClinicalAccessGrant: los 5 scopes válidos entran; cada combinación inválida → 23514
 *               (un NOTE sin ficha lo frena antes el trigger, P0001); y el de `source` (MANUAL/PLAN_HANDOFF/
 *               CUSTODY_TRANSFER exigen quién; PATIENT_SHARE solo AUTHOR y puede no tenerlo) y autor ≠ destinatario.
 *   [HCR-MIG2]  FKs compuestas por consultorio: paciente, autor y plan de OTRO consultorio → 23503 aunque la conexión sea
 *               BYPASSRLS. Un destinatario de otro consultorio lo frena antes el trigger (P0001); con el trigger apagado
 *               (owner, en la tx) la FK lo frena igual (23503).
 *   [HCR-MIG3]  Nota/archivo/plan de OTRO paciente: el plan → 23503 (ClinicalAccessGrant_program_patient_fkey); la nota y
 *               el archivo los frena antes el trigger (P0001) y, sin trigger, la FK compuesta (23503).
 *   [HCR-MIG4]  Nunca se borra: DELETE (owner, app y service) → P0001; TRUNCATE del owner → P0001 (app y service no tienen
 *               el privilegio: 42501).
 *   [HCR-MIG5]  Se revoca una sola vez: revocar pasa; des-revocar, re-revocar o tocar la identidad → P0001; revocar sin
 *               quién, con un motivo fuera de la lista o antes del alta → 23514; nace vivo (INSERT revocado → P0001).
 *   [HCR-MIG6]  NOTE solo sobre una RAÍZ VIVA del MISMO autor: enmienda, anulada u otro autor → P0001.
 *   [HCR-MIG7]  FILE solo de un archivo del MISMO autor (otro autor o sin autor → P0001); el destinatario ATIENDE en el
 *               consultorio (C-HCR10): Secretaria, Facturación, Administrador/a, Titular sin agenda e invitado sin aceptar
 *               → P0001; el suspendido entra (que esté activo lo exige la app, C-HCR5).
 *   [HCR-MIG8]  Un vivo por registro/atajo y destinatario (y un custodio vivo por autor): dos iguales → 23505; revocado +
 *               vivo pasa.
 *   [HCR-MIG9]  Backfill PatientShare → AUTHOR (G3 del migration.sql REAL, re-ejecutado en ROLLBACK con el trigger
 *               prendido): una fila por rama (con a cargo, sin a cargo, a cargo = destinatario, destinatario no clínico /
 *               sin aceptar / suspendido / Titular, a cargo que se fue o que no atiende, paciente de otro consultorio) y el
 *               total = el esperado del precheck (`m32BackfillExpected`, R1).
 *   [HCR-MIG10] Backfills de resúmenes (G2), archivos (G1, las 4 ramas + tenant cruzado) y sesiones (G4: autor, suplente
 *               confirmado por el backfill, legacy sin confirmar, profesional de otro consultorio sin autor) = R5/R4/R7.
 *   [HCR-MIG11] RLS de las 2 tablas nuevas (kinesoft_app): otro consultorio no ve, no revoca ni borra; WITH CHECK; sin GUC
 *               no ve nada; el canal service ve todo.
 *   [HCR-MIG12] CHECKs de Session (autor y confirmación) + `session_clinical_guard` (autor o confirmante de otro
 *               consultorio → P0001) + `PatientExerciseShare_revoked_no_code_check` (revocar sin limpiar el link → 23514;
 *               el guard de M27 intacto: congela lo revocado) + `Booking_hcr_mine_idx` parcial exacto.
 *   [HCR-MIG13] Objetos con su definición exacta: columnas, CHECKs, FKs, índices (parciales), funciones (INVOKER +
 *               search_path + md5), triggers, RLS + FORCE + policy, GRANT a la app y al service y 0 a anon/authenticated.
 *   [HCR-MIG14] Precheck de prod: `--post` da PASS en cada `post.M32.*`; `--pre` con `evaluateApplied` corre su SQL (R1-R9,
 *               revokedWithCode, summaryLengths) sin que ninguna consulta tire.
 *   [HCR-MIG15] `deleteTenantDeep` limpia un consultorio con grants (que no se borran nunca: modo réplica), resúmenes,
 *               archivos con autor y sesiones con autor.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`), salvo [HCR-MIG15]. Consultorios, profesionales, fichas y planes
 * de los fixtures se crean comiteados y se van en el afterAll. Datos sintéticos; centinelas `HCR-SENTINEL-<tipo>-<autor>`.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, constraintDefs, indexNames, inTx, rlsState, TENANT_QUAL } from "@/tests/helpers/migration-sql";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { createPlan } from "@/tests/helpers/plan-factory";
import { m32BackfillActual, m32BackfillCheck, m32BackfillExpected, runProdPrecheck } from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Exec = Pick<Tx, "$executeRawUnsafe" | "$queryRawUnsafe">;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const MIGRATION_NAME = "20261114120000_bc_hc_por_registro";
const MIGRATION = path.join(MIGRATIONS_DIR, MIGRATION_NAME, "migration.sql");

/** Los backfills, tal cual están en el archivo (sin comentarios): G1 archivos, G2 resúmenes, G3 grants, G4 sesiones. */
const SQL_NO_COMMENTS = RUN ? readFileSync(MIGRATION, "utf8").replace(/--[^\n]*/g, "") : "";
const G1 = SQL_NO_COMMENTS.match(/WITH up AS \([\s\S]*?WHERE up\."id" = f\."id";/g);
const G2 = SQL_NO_COMMENTS.match(/INSERT INTO "PatientClinicalSummary"[\s\S]*?;/g);
const G3 = SQL_NO_COMMENTS.match(/INSERT INTO "ClinicalAccessGrant"[\s\S]*?;/g);
const G4 = SQL_NO_COMMENTS.match(/UPDATE "Session" s[\s\S]*?;/g);

/** Mensajes del trigger (el texto es contrato: K-GRANT los mapea a copy). */
const NEVER_DELETED = /ClinicalAccessGrant no se borra nunca \(se revoca\)/;
const NOT_ATTENDING = /no atiende en este consultorio/;
const NOT_LIVE_ROOT = /no es una raíz vigente de ese autor/;
const NOT_SAME_AUTHOR_FILE = /no es de ese autor/;
const FROZEN = /revocado = congelado/;
const ONLY_REVOKE = /solo se puede revocar/;
const IMMUTABLE = /identidad inmutable/;
const BORN_LIVE = /nace vivo/;
const SESSION_AUTHOR = /el autor clínico no es profesional del consultorio del plan/;
const SESSION_CONFIRMER = /quien confirma no es profesional del consultorio del plan/;
const M27_REVOKED = /ya está revocado/;

describe.skipIf(!RUN)("M32 bc_hc_por_registro", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  type Pro = { userId: string; practitionerId: string };
  let k1: Pro; // autor
  let k2: Pro; // destinatario
  let k3: Pro; // otro profesional
  let adm: Pro; // Administrador/a con Practitioner (forma de antes de §20.17): no atiende
  let sec: Pro; // Secretaria con Practitioner (forma vieja): no atiende
  let bil: Pro; // Facturación con Practitioner: no atiende
  let dep: Pro; // profesional que se fue (membresía suspendida)
  let pend: Pro; // profesional invitado sin aceptar
  let owner: Pro; // Titular que atiende (el de la factory)
  let kB: Pro; // profesional de B
  let pA1: string; // a cargo k1
  let pA2: string; // a cargo k1
  let pA3: string; // sin a cargo
  let pA4: string; // a cargo adm (activo que no atiende)
  let pA5: string; // a cargo dep (se fue)
  let pA6: string; // a cargo pend (sin aceptar)
  let pA7: string; // a cargo k2
  let pB: string;
  let progA1: string; // plan de pA1, responsable k1
  let progA2: string; // plan de pA2, responsable k1
  let progL: string; // plan LEGACY de pA2 (sin responsable)
  let progB: string; // plan de pB

  /** Un Practitioner para un miembro que no atiende (forma vieja: hoy la Secretaria y Facturación no lo tienen). */
  async function staffWithPractitioner(t: EphemeralTenant, role: "ASSISTANT" | "BILLING"): Promise<Pro> {
    const s = await addStaff(db, t, role);
    const p = await db.practitioner.create({ data: { tenantId: t.tenantId, userId: s.userId, specialty: "Test" }, select: { id: true } });
    return { userId: s.userId, practitionerId: p.id };
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    owner = { userId: A.userId, practitionerId: A.practitionerId };
    kB = { userId: B.userId, practitionerId: B.practitionerId };
    k1 = await addPractitioner(db, A);
    k2 = await addPractitioner(db, A);
    k3 = await addPractitioner(db, A);
    adm = await addPractitioner(db, A, "ADMIN");
    sec = await staffWithPractitioner(A, "ASSISTANT");
    bil = await staffWithPractitioner(A, "BILLING");
    dep = await addPractitioner(db, A);
    await db.membership.update({
      where: { userId_tenantId: { userId: dep.userId, tenantId: A.tenantId } },
      data: { disabledAt: new Date(), disabledReason: "MANUAL" },
    });
    pend = await addPractitioner(db, A);
    await db.membership.update({ where: { userId_tenantId: { userId: pend.userId, tenantId: A.tenantId } }, data: { acceptedAt: null } });
    pA1 = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    pA2 = await addPatient(db, A, { assignedPractitionerId: k1.practitionerId });
    pA3 = await addPatient(db, A, { assignedPractitionerId: null });
    pA4 = await addPatient(db, A, { assignedPractitionerId: adm.practitionerId });
    pA5 = await addPatient(db, A, { assignedPractitionerId: dep.practitionerId });
    pA6 = await addPatient(db, A, { assignedPractitionerId: pend.practitionerId });
    pA7 = await addPatient(db, A, { assignedPractitionerId: k2.practitionerId });
    pB = await addPatient(db, B);
    progA1 = (await createPlan(db, A, { patientId: pA1, sessions: 0, practitionerId: k1.practitionerId })).programId;
    progA2 = (await createPlan(db, A, { patientId: pA2, sessions: 0, practitionerId: k1.practitionerId })).programId;
    progL = (
      await db.treatmentProgram.create({
        data: { tenantId: A.tenantId, patientId: pA2, title: "Plan legacy", startDate: new Date("2026-10-05T00:00:00Z") },
        select: { id: true },
      })
    ).id;
    progB = (await createPlan(db, B, { patientId: pB, sessions: 0 })).programId;
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }

  /** Raíz (o enmienda) de HC sin turno; `voided` = anulada (el CHECK exige quién y motivo). */
  async function insertNote(
    x: Exec,
    o: { author?: Pro; patientId?: string; tenantId?: string; amendsNoteId?: string; voided?: boolean } = {}
  ): Promise<string> {
    const id = `hcrm-note-${uniqueSuffix()}`;
    const author = o.author ?? k1;
    await x.$executeRawUnsafe(
      `INSERT INTO "ClinicalNote" (id, "tenantId", "patientId", "amendsNoteId", body, "occurredAt", "authorUserId",
         "authorPractitionerId", "authorName", "idempotencyKey", "createdAt", "updatedAt", "voidedAt", "voidedByUserId", "voidReason")
       VALUES ($1, $2, $3, $4, $5, now() AT TIME ZONE 'UTC', $6, $7, 'Kine HCR', $8, now() AT TIME ZONE 'UTC',
               now() AT TIME ZONE 'UTC', $9, $10, $11)`,
      id,
      o.tenantId ?? A.tenantId,
      o.patientId ?? pA1,
      o.amendsNoteId ?? null,
      `HCR-SENTINEL-note-${author.practitionerId}`,
      author.userId,
      author.practitionerId,
      randomUUID(),
      o.voided ? new Date() : null,
      o.voided ? author.userId : null,
      o.voided ? "Cargada en el paciente equivocado" : null
    );
    return id;
  }

  async function insertFile(
    x: Exec,
    o: { patientId?: string; tenantId?: string; uploaderId?: string | null; author?: string | null } = {}
  ): Promise<string> {
    const id = `hcrm-file-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientFile" (id, "tenantId", "patientId", "uploaderId", name, mime, "sizeBytes", "storageKey", "authorPractitionerId")
       VALUES ($1, $2, $3, $4, 'estudio.pdf', 'application/pdf', 1000, $5, $6)`,
      id,
      o.tenantId ?? A.tenantId,
      o.patientId ?? pA1,
      o.uploaderId === undefined ? k1.userId : o.uploaderId,
      `stub:${id}`,
      o.author === undefined ? null : o.author
    );
    return id;
  }

  type GrantOpts = {
    tenantId?: string;
    patientId?: string;
    scope: string;
    author?: string;
    grantee?: string;
    noteId?: string | null;
    fileId?: string | null;
    programId?: string | null;
    source?: string;
    createdBy?: string | null;
    revoked?: boolean;
  };
  const DEFAULT_SOURCE: Record<string, string> = { CUSTODY: "CUSTODY_TRANSFER" };
  async function insertGrant(x: Exec, o: GrantOpts): Promise<string> {
    const id = `hcrm-grant-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "ClinicalAccessGrant" (id, "tenantId", "patientId", scope, "authorPractitionerId", "granteePractitionerId",
         "noteId", "fileId", "programId", source, "createdByUserId", "revokedAt", "revokedByUserId", "revokeReason")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      id,
      o.tenantId ?? A.tenantId,
      o.patientId ?? pA1,
      o.scope,
      o.author ?? k1.practitionerId,
      o.grantee ?? k2.practitionerId,
      o.noteId ?? null,
      o.fileId ?? null,
      o.programId ?? null,
      o.source ?? DEFAULT_SOURCE[o.scope] ?? "MANUAL",
      o.createdBy === undefined ? "staff-user" : o.createdBy,
      o.revoked ? new Date(Date.now() + 60_000) : null,
      o.revoked ? "staff-user" : null,
      o.revoked ? "MANUAL" : null
    );
    return id;
  }
  const revoke = (x: Exec, id: string, sql = `"revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = 'staff-user', "revokeReason" = 'MANUAL'`) =>
    attempt(x as Tx, () => x.$executeRawUnsafe(`UPDATE "ClinicalAccessGrant" SET ${sql} WHERE id = $1`, id));

  let sessionIndex = 100;
  async function insertSession(
    x: Exec,
    o: {
      programId?: string;
      practitionerId?: string;
      notes?: string | null;
      rpe?: number | null;
      paInPre?: number | null;
      completedAt?: Date | null;
      author?: string | null;
      authorUserId?: string | null;
      authoredAt?: Date | null;
      confirmedAt?: Date | null;
      confirmedByUserId?: string | null;
      confirmedBy?: string | null;
    } = {}
  ): Promise<string> {
    const id = `hcrm-ses-${uniqueSuffix()}`;
    sessionIndex += 1;
    await x.$executeRawUnsafe(
      `INSERT INTO "Session" (id, "programId", "practitionerId", index, "scheduledFor", notes, rpe, "paInPre", "completedAt",
         "clinicalAuthorPractitionerId", "clinicalAuthorUserId", "clinicalAuthoredAt", "clinicalConfirmedAt",
         "clinicalConfirmedByUserId", "clinicalConfirmedByPractitionerId")
       VALUES ($1, $2, $3, $4, now() AT TIME ZONE 'UTC', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      id,
      o.programId ?? progA1,
      o.practitionerId ?? k1.practitionerId,
      sessionIndex,
      o.notes ?? null,
      o.rpe ?? null,
      o.paInPre ?? null,
      o.completedAt ?? null,
      o.author ?? null,
      o.authorUserId ?? null,
      o.authoredAt ?? null,
      o.confirmedAt ?? null,
      o.confirmedByUserId ?? null,
      o.confirmedBy ?? null
    );
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG1] CHECK de forma y de origen
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG1] los 5 scopes válidos entran; combinaciones inválidas → 23514; source y partes", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const note = await insertNote(tx);
        const file = await insertFile(tx, { author: k1.practitionerId });
        await as(tx, mode);
        const c = async (o: GrantOpts) => (await attempt(tx, () => insertGrant(tx, o))).code;
        return {
          // Válidos (cada uno con su destinatario/registro: los únicos parciales no interfieren).
          author: await c({ scope: "AUTHOR" }),
          noteOk: await c({ scope: "NOTE", noteId: note }),
          fileOk: await c({ scope: "FILE", fileId: file }),
          planOk: await c({ scope: "PLAN", programId: progA1 }),
          custody: await c({ scope: "CUSTODY" }),
          handoff: await c({ scope: "PLAN", programId: progA1, grantee: k3.practitionerId, source: "PLAN_HANDOFF" }),
          shareNoCreator: await c({ scope: "AUTHOR", grantee: k3.practitionerId, source: "PATIENT_SHARE", createdBy: null }),
          // Forma inválida (el trigger las deja pasar: llega el CHECK).
          authorWithNote: await c({ scope: "AUTHOR", grantee: owner.practitionerId, noteId: note }),
          custodyWithPlan: await c({ scope: "CUSTODY", grantee: k3.practitionerId, programId: progA1 }),
          noteWithFile: await c({ scope: "NOTE", grantee: k3.practitionerId, noteId: note, fileId: file }),
          fileWithPlan: await c({ scope: "FILE", grantee: k3.practitionerId, fileId: file, programId: progA1 }),
          planWithNote: await c({ scope: "PLAN", grantee: owner.practitionerId, programId: progA1, noteId: note }),
          planNoProgram: await c({ scope: "PLAN", grantee: owner.practitionerId }),
          unknownScope: await c({ scope: "PATIENT", grantee: owner.practitionerId }),
          // Un NOTE sin ficha: el trigger busca la raíz y no la encuentra (P0001) antes de que llegue el CHECK.
          noteNoNote: await c({ scope: "NOTE", grantee: owner.practitionerId }),
          // Origen.
          unknownSource: await c({ scope: "AUTHOR", grantee: owner.practitionerId, source: "IMPORT" }),
          manualCustody: await c({ scope: "CUSTODY", grantee: k3.practitionerId, source: "MANUAL" }),
          manualNoCreator: await c({ scope: "AUTHOR", grantee: owner.practitionerId, createdBy: null }),
          shareNote: await c({ scope: "NOTE", grantee: owner.practitionerId, noteId: note, source: "PATIENT_SHARE" }),
          handoffAuthor: await c({ scope: "AUTHOR", grantee: owner.practitionerId, source: "PLAN_HANDOFF" }),
          handoffNoCreator: await c({ scope: "PLAN", grantee: owner.practitionerId, programId: progA1, source: "PLAN_HANDOFF", createdBy: null }),
          custodyNoCreator: await c({ scope: "CUSTODY", grantee: k3.practitionerId, createdBy: null }),
          // Partes: autor = destinatario.
          self: await c({ scope: "AUTHOR", author: k2.practitionerId, grantee: k2.practitionerId }),
        };
      });
      expect(out, mode).toEqual({
        author: "OK",
        noteOk: "OK",
        fileOk: "OK",
        planOk: "OK",
        custody: "OK",
        handoff: "OK",
        shareNoCreator: "OK",
        authorWithNote: "23514",
        custodyWithPlan: "23514",
        noteWithFile: "23514",
        fileWithPlan: "23514",
        planWithNote: "23514",
        planNoProgram: "23514",
        unknownScope: "23514",
        noteNoNote: "P0001",
        unknownSource: "23514",
        manualCustody: "23514",
        manualNoCreator: "23514",
        shareNote: "23514",
        handoffAuthor: "23514",
        handoffNoCreator: "23514",
        custodyNoCreator: "23514",
        self: "23514",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG2] FKs compuestas por consultorio
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG2] paciente, autor o plan de otro consultorio → 23503; destinatario de otro consultorio → P0001 (y 23503 sin trigger)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (o: GrantOpts) => attempt(tx, () => insertGrant(tx, o));
        return {
          patient: await c({ scope: "AUTHOR", patientId: pB }),
          author: await c({ scope: "AUTHOR", author: kB.practitionerId }),
          plan: await c({ scope: "PLAN", programId: progB }),
          grantee: await c({ scope: "AUTHOR", grantee: kB.practitionerId }),
        };
      });
      expect(out.patient.code, `${mode}: ${out.patient.message}`).toBe("23503");
      expect(out.patient.message, mode).toMatch(/ClinicalAccessGrant_patient_tenant_fkey/);
      expect(out.author.code, `${mode}: ${out.author.message}`).toBe("23503");
      expect(out.author.message, mode).toMatch(/ClinicalAccessGrant_author_tenant_fkey/);
      expect(out.plan.code, `${mode}: ${out.plan.message}`).toBe("23503");
      expect(out.plan.message, mode).toMatch(/ClinicalAccessGrant_program_(tenant|patient)_fkey/);
      expect(out.grantee.code, `${mode}: ${out.grantee.message}`).toBe("P0001");
      expect(out.grantee.message, mode).toMatch(NOT_ATTENDING);
    }
    // Con el trigger apagado (solo el owner puede, y solo dentro de la tx): la FK es la segunda barrera.
    const noTrigger = await inTx(db, async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "ClinicalAccessGrant" DISABLE TRIGGER "ClinicalAccessGrant_guard"`);
      return attempt(tx, () => insertGrant(tx, { scope: "AUTHOR", grantee: kB.practitionerId }));
    });
    expect(noTrigger.code, noTrigger.message).toBe("23503");
    expect(noTrigger.message).toMatch(/ClinicalAccessGrant_grantee_tenant_fkey/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG3] Registro de otro paciente
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG3] plan de otro paciente → 23503; nota y archivo de otro paciente → P0001 (y 23503 sin trigger)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const note = await insertNote(tx, { patientId: pA2 });
        const file = await insertFile(tx, { patientId: pA2, author: k1.practitionerId });
        await as(tx, mode);
        const c = async (o: GrantOpts) => attempt(tx, () => insertGrant(tx, o));
        return {
          plan: await c({ scope: "PLAN", programId: progA2 }),
          note: await c({ scope: "NOTE", noteId: note }),
          file: await c({ scope: "FILE", fileId: file }),
        };
      });
      expect(out.plan.code, `${mode}: ${out.plan.message}`).toBe("23503");
      expect(out.plan.message, mode).toMatch(/ClinicalAccessGrant_program_patient_fkey/);
      expect(out.note.code, `${mode}: ${out.note.message}`).toBe("P0001");
      expect(out.note.message, mode).toMatch(NOT_LIVE_ROOT);
      expect(out.file.code, `${mode}: ${out.file.message}`).toBe("P0001");
      expect(out.file.message, mode).toMatch(NOT_SAME_AUTHOR_FILE);
    }
    const noTrigger = await inTx(db, async (tx) => {
      const note = await insertNote(tx, { patientId: pA2 });
      const file = await insertFile(tx, { patientId: pA2, author: k1.practitionerId });
      await tx.$executeRawUnsafe(`ALTER TABLE "ClinicalAccessGrant" DISABLE TRIGGER "ClinicalAccessGrant_guard"`);
      return {
        note: await attempt(tx, () => insertGrant(tx, { scope: "NOTE", noteId: note })),
        file: await attempt(tx, () => insertGrant(tx, { scope: "FILE", fileId: file })),
      };
    });
    expect(noTrigger.note.code, noTrigger.note.message).toBe("23503");
    expect(noTrigger.note.message).toMatch(/ClinicalAccessGrant_note_fkey/);
    expect(noTrigger.file.code, noTrigger.file.message).toBe("23503");
    expect(noTrigger.file.message).toMatch(/ClinicalAccessGrant_file_fkey/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG4] Nunca se borra
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG4] DELETE → P0001 en los 3 roles; TRUNCATE del owner → P0001 (app y service sin el privilegio: 42501)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const id = await insertGrant(tx, { scope: "AUTHOR" });
        await as(tx, mode);
        const del = await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "ClinicalAccessGrant" WHERE id = $1`, id));
        const trunc = await attempt(tx, () => tx.$executeRawUnsafe(`TRUNCATE "ClinicalAccessGrant"`));
        const left = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "ClinicalAccessGrant" WHERE id = $1`, id);
        return { del, trunc, left: left[0].n };
      });
      expect(out.del.code, `${mode}: ${out.del.message}`).toBe("P0001");
      expect(out.del.message, mode).toMatch(NEVER_DELETED);
      if (mode === "owner") {
        expect(out.trunc.code, out.trunc.message).toBe("P0001");
        expect(out.trunc.message).toMatch(NEVER_DELETED);
      } else {
        expect(out.trunc.code, `${mode}: ${out.trunc.message}`).toBe("42501");
      }
      expect(out.left, mode).toBe(1);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG5] Revocar una vez
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG5] revocar pasa una vez; des-revocar, re-revocar o tocar la identidad → P0001; forma del revocado → 23514", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const g = await insertGrant(tx, { scope: "AUTHOR" });
        const g2 = await insertGrant(tx, { scope: "AUTHOR", grantee: k3.practitionerId });
        await as(tx, mode);
        const set = (id: string, sql: string) => revoke(tx, id, sql);
        return {
          bornRevoked: await attempt(tx, () => insertGrant(tx, { scope: "AUTHOR", grantee: owner.practitionerId, revoked: true })),
          // Sobre el vivo: tocar la identidad sin revocar.
          touchLive: await set(g, `"granteePractitionerId" = '${k3.practitionerId}'`),
          noop: await set(g, `"createdByUserId" = "createdByUserId"`),
          // Revocar mal: sin quién, motivo fuera de la lista, antes del alta.
          noBy: await set(g, `"revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokeReason" = 'MANUAL'`),
          badReason: await set(g, `"revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = 'u', "revokeReason" = 'OTRO'`),
          noReason: await set(g, `"revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = 'u'`),
          early: await set(g, `"revokedAt" = "createdAt" - interval '1 second', "revokedByUserId" = 'u', "revokeReason" = 'MANUAL'`),
          // Revocar y a la vez cambiar la identidad.
          revokeAndMove: await set(
            g2,
            `"revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = 'u', "revokeReason" = 'MANUAL', "patientId" = '${pA2}'`
          ),
          ok: await revoke(tx, g),
          unrevoke: await set(g, `"revokedAt" = NULL, "revokedByUserId" = NULL, "revokeReason" = NULL`),
          rerevoke: await set(g, `"revokeReason" = 'REVOKE_ALL'`),
          row: (
            await tx.$queryRawUnsafe<{ r: string | null; by: string | null }[]>(
              `SELECT "revokeReason" AS r, "revokedByUserId" AS by FROM "ClinicalAccessGrant" WHERE id = $1`,
              g
            )
          )[0],
        };
      });
      expect(out.bornRevoked.code, `${mode}: ${out.bornRevoked.message}`).toBe("P0001");
      expect(out.bornRevoked.message, mode).toMatch(BORN_LIVE);
      for (const r of [out.touchLive, out.noop]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(ONLY_REVOKE);
      }
      expect([out.noBy.code, out.badReason.code, out.noReason.code, out.early.code], mode).toEqual(["23514", "23514", "23514", "23514"]);
      expect(out.revokeAndMove.code, `${mode}: ${out.revokeAndMove.message}`).toBe("P0001");
      expect(out.revokeAndMove.message, mode).toMatch(IMMUTABLE);
      expect(out.ok.code, `${mode}: ${out.ok.message}`).toBe("OK");
      for (const r of [out.unrevoke, out.rerevoke]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(FROZEN);
      }
      expect(out.row, mode).toEqual({ r: "MANUAL", by: "staff-user" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG6] NOTE solo sobre raíz viva del mismo autor
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG6] NOTE sobre enmienda, anulada u otro autor → P0001; raíz viva propia → OK", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const root = await insertNote(tx);
        const amendment = await insertNote(tx, { amendsNoteId: root });
        const voided = await insertNote(tx, { voided: true });
        const other = await insertNote(tx, { author: k3 });
        await as(tx, mode);
        const c = async (noteId: string) => attempt(tx, () => insertGrant(tx, { scope: "NOTE", noteId }));
        return { amendment: await c(amendment), voided: await c(voided), other: await c(other), root: await c(root) };
      });
      for (const r of [out.amendment, out.voided, out.other]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(NOT_LIVE_ROOT);
      }
      expect(out.root.code, `${mode}: ${out.root.message}`).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG7] FILE del mismo autor; el destinatario atiende
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG7] FILE de otro autor o sin autor → P0001; destinatario que no atiende → P0001; suspendido entra", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const own = await insertFile(tx, { author: k1.practitionerId });
        const other = await insertFile(tx, { author: k3.practitionerId });
        const orphan = await insertFile(tx, { author: null });
        // Titular sin agenda (Titular que no atiende): la misma ficha del owner con clinical = false.
        await tx.$executeRawUnsafe(`UPDATE "Membership" SET clinical = false WHERE "userId" = $1 AND "tenantId" = $2`, owner.userId, A.tenantId);
        await as(tx, mode);
        const f = async (fileId: string) => attempt(tx, () => insertGrant(tx, { scope: "FILE", fileId }));
        const g = async (grantee: string) => attempt(tx, () => insertGrant(tx, { scope: "AUTHOR", grantee }));
        return {
          fileOther: await f(other),
          fileOrphan: await f(orphan),
          fileOwn: await f(own),
          secretaria: await g(sec.practitionerId),
          facturacion: await g(bil.practitionerId),
          administrador: await g(adm.practitionerId),
          titularSinAgenda: await g(owner.practitionerId),
          sinAceptar: await g(pend.practitionerId),
          suspendido: await g(dep.practitionerId),
        };
      });
      for (const r of [out.fileOther, out.fileOrphan]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(NOT_SAME_AUTHOR_FILE);
      }
      expect(out.fileOwn.code, `${mode}: ${out.fileOwn.message}`).toBe("OK");
      for (const r of [out.secretaria, out.facturacion, out.administrador, out.titularSinAgenda, out.sinAceptar]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(NOT_ATTENDING);
        // Sin PHI: el mensaje lleva ids, nunca el centinela de una nota ni un nombre.
        expect(r.message, mode).not.toMatch(/HCR-SENTINEL|Kine HCR/);
      }
      expect(out.suspendido.code, `${mode}: ${out.suspendido.message}`).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG8] Únicos parciales de vivos
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG8] dos vivos iguales → 23505 en cada scope; revocado + vivo pasa", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const note = await insertNote(tx);
        const file = await insertFile(tx, { author: k1.practitionerId });
        await as(tx, mode);
        const cases: GrantOpts[] = [
          { scope: "AUTHOR" },
          { scope: "NOTE", noteId: note },
          { scope: "FILE", fileId: file },
          { scope: "PLAN", programId: progA1 },
          { scope: "CUSTODY" },
        ];
        const res: Record<string, string[]> = {};
        for (const o of cases) {
          const first = await insertGrant(tx, o);
          const dup = (await attempt(tx, () => insertGrant(tx, o))).code;
          await revoke(tx, first);
          const again = (await attempt(tx, () => insertGrant(tx, o))).code;
          res[o.scope] = [dup, again];
        }
        // Un custodio vivo por (paciente, autor que se fue): otro destinatario también choca.
        res.custodyOther = [(await attempt(tx, () => insertGrant(tx, { scope: "CUSTODY", grantee: k3.practitionerId }))).code];
        // AUTHOR hacia otro destinatario: no choca.
        res.authorOther = [(await attempt(tx, () => insertGrant(tx, { scope: "AUTHOR", grantee: k3.practitionerId }))).code];
        return res;
      });
      expect(out, mode).toEqual({
        AUTHOR: ["23505", "OK"],
        NOTE: ["23505", "OK"],
        FILE: ["23505", "OK"],
        PLAN: ["23505", "OK"],
        CUSTODY: ["23505", "OK"],
        custodyOther: ["23505"],
        authorOther: ["OK"],
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG9] Backfill PatientShare → AUTHOR (G3 real, con el trigger prendido)
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG9] el archivo tiene exactamente un INSERT de grants (G3), de resúmenes (G2) y un UPDATE de archivos (G1) y de sesiones (G4)", () => {
    expect(G1).toHaveLength(1);
    expect(G2).toHaveLength(1);
    expect(G3).toHaveLength(1);
    expect(G4).toHaveLength(1);
  });

  /** Deja la base como «antes de M32» para lo que los backfills escriben (todo vuelve atrás con el ROLLBACK). */
  async function resetBackfilled(tx: Tx) {
    // Los grants no se borran nunca: se revocan los vivos (el trigger lo deja) para que G3 no choque con los únicos.
    await tx.$executeRawUnsafe(
      `UPDATE "ClinicalAccessGrant" SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"),
         "revokedByUserId" = 'hcr-mig-test', "revokeReason" = 'MANUAL' WHERE "revokedAt" IS NULL`
    );
    await tx.$executeRawUnsafe(`DELETE FROM "PatientClinicalSummary"`);
    // CZ M33b: "PatientFile_author_guard" rechaza valor → NULL. Volver al estado de antes de M32 es un paso de ESTE test (no
    // de la app): se apaga el trigger solo dentro de esta tx (ROLLBACK al final; el owner del Docker es el dueño de la tabla).
    await tx.$executeRawUnsafe(`ALTER TABLE "PatientFile" DISABLE TRIGGER "PatientFile_author_guard"`);
    await tx.$executeRawUnsafe(`UPDATE "PatientFile" SET "authorPractitionerId" = NULL WHERE "authorPractitionerId" IS NOT NULL`);
    await tx.$executeRawUnsafe(`ALTER TABLE "PatientFile" ENABLE TRIGGER "PatientFile_author_guard"`);
    await tx.$executeRawUnsafe(
      `UPDATE "Session" SET "clinicalAuthorPractitionerId" = NULL, "clinicalAuthorUserId" = NULL, "clinicalAuthoredAt" = NULL,
         "clinicalConfirmedAt" = NULL, "clinicalConfirmedByUserId" = NULL, "clinicalConfirmedByPractitionerId" = NULL
       WHERE "clinicalAuthorPractitionerId" IS NOT NULL OR "clinicalConfirmedAt" IS NOT NULL`
    );
  }

  it("[HCR-MIG9] backfill AUTHOR: una fila por rama; total = R1 esperado; quién y cuándo = los del PatientShare", async () => {
    const out = await inTx(db, async (tx) => {
      const share = async (patientId: string, practitionerId: string, tenantId = A.tenantId) => {
        const id = `hcrm-ps-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "PatientShare" (id, "tenantId", "patientId", "practitionerId", "sharedById", "sharedAt")
           VALUES ($1, $2, $3, $4, $5, '2026-09-01 12:00:00')`,
          id,
          tenantId,
          patientId,
          practitionerId,
          k1.userId
        );
        return id;
      };
      await share(pA1, k2.practitionerId); // grant k1 → k2
      await share(pA1, k1.practitionerId); // a cargo = destinatario
      await share(pA1, adm.practitionerId); // destinatario no clínico (Administrador/a)
      await share(pA1, sec.practitionerId); // destinatario Secretaria
      await share(pA1, pend.practitionerId); // destinatario sin aceptar
      await share(pA1, dep.practitionerId); // destinatario suspendido → grant (el trigger lo deja: activo lo exige la app)
      await share(pA1, owner.practitionerId); // Titular que atiende → grant
      await share(pA3, k2.practitionerId); // sin a cargo
      await share(pA4, k2.practitionerId); // a cargo activo que no atiende
      await share(pA5, k2.practitionerId); // a cargo que se fue (suspendido) → grant dep → k2
      await share(pA6, k3.practitionerId); // a cargo sin aceptar → grant pend → k3
      await share(pA1, kB.practitionerId, B.tenantId); // paciente de otro consultorio

      const expected = await m32BackfillExpected(tx);
      await resetBackfilled(tx);
      await tx.$executeRawUnsafe(G3![0]);
      const actual = await m32BackfillActual(tx);
      const rows = await tx.$queryRawUnsafe<{ p: string; a: string; g: string; by: string | null; at: Date; src: string }[]>(
        `SELECT "patientId" AS p, "authorPractitionerId" AS a, "granteePractitionerId" AS g, "createdByUserId" AS by,
                "createdAt" AS at, source AS src
           FROM "ClinicalAccessGrant" WHERE "tenantId" = ANY($1::text[]) AND "revokedAt" IS NULL ORDER BY 1, 2, 3`,
        [A.tenantId, B.tenantId]
      );
      return { expected, actual, rows };
    });
    const key = (p: string, a: string, g: string) => `${p}|${a}|${g}`;
    expect(out.rows.map((r) => key(r.p, r.a, r.g)).sort()).toEqual(
      [
        key(pA1, k1.practitionerId, k2.practitionerId),
        key(pA1, k1.practitionerId, dep.practitionerId),
        key(pA1, k1.practitionerId, owner.practitionerId),
        key(pA5, dep.practitionerId, k2.practitionerId),
        key(pA6, pend.practitionerId, k3.practitionerId),
      ].sort()
    );
    for (const r of out.rows) {
      expect(r.src).toBe("PATIENT_SHARE");
      expect(r.by).toBe(k1.userId);
      expect(r.at.toISOString()).toBe("2026-09-01T12:00:00.000Z");
    }
    // El total del backfill (toda la base) = lo que el precheck --pre anuncia (R1).
    expect(out.actual.grants).toBe(out.expected.grants);
    expect(out.expected.shares.grant).toBe(out.expected.grants);
    expect(out.expected.shares.total).toBe(
      out.expected.shares.grant +
        out.expected.shares.noAssigned +
        out.expected.shares.sameAsGrantee +
        out.expected.shares.granteeNotAttending +
        out.expected.shares.assignedNotAttending +
        out.expected.shares.crossTenant
    );
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG10] Backfills de resúmenes, archivos y sesiones
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG10] resúmenes (G2), archivos (G1, 4 ramas + tenant cruzado) y sesiones (G4) = R5/R4/R7", async () => {
    const out = await inTx(db, async (tx) => {
      const text = (id: string, notes: string | null, title: string | null, note: string | null) =>
        tx.$executeRawUnsafe(
          `UPDATE "Patient" SET notes = $2, "diagnosisTitle" = $3, "diagnosisNote" = $4, "updatedAt" = '2026-09-02 10:00:00' WHERE id = $1`,
          id,
          notes,
          title,
          note
        );
      await text(pA1, "HCR-SENTINEL-summary-k1", "Lumbalgia", "   "); // → k1, diagnosisNote NULL
      await text(pA2, "   ", "", null); // solo blancos → nada
      await text(pA3, "HCR-SENTINEL-summary-none", null, null); // sin a cargo → nada (solo export)
      await text(pA4, "HCR-SENTINEL-summary-adm", null, null); // a cargo activo que no atiende → nada
      await text(pA5, null, null, "HCR-SENTINEL-summary-dep"); // a cargo que se fue → dep
      await text(pA6, "HCR-SENTINEL-summary-pend", null, null); // a cargo sin aceptar → pend
      await text(pA7, null, null, null); // sin texto → nada

      const f = {
        attends: await insertFile(tx, { uploaderId: k2.userId }), // quien subió atiende → k2
        left: await insertFile(tx, { uploaderId: dep.userId }), // quien subió se fue → dep
        secretaria: await insertFile(tx, { uploaderId: sec.userId }), // subió la Secretaria → a cargo k1
        admin: await insertFile(tx, { uploaderId: adm.userId }), // subió el Administrador/a → a cargo k1
        unknown: await insertFile(tx, { uploaderId: "hcr-user-desconocido" }), // sin Practitioner → a cargo k1
        titular: await insertFile(tx, { uploaderId: owner.userId }), // Titular que atiende → owner
        noAssigned: await insertFile(tx, { patientId: pA3, uploaderId: null }), // sin a cargo → NULL
        assignedAdmin: await insertFile(tx, { patientId: pA4, uploaderId: null }), // a cargo que no atiende → NULL
        crossTenant: await insertFile(tx, { tenantId: B.tenantId, uploaderId: k2.userId }), // tenant ≠ el del paciente → NULL
      };

      const exercise = `hcrm-ex-${uniqueSuffix()}`;
      await tx.$executeRawUnsafe(
        `INSERT INTO "Exercise" (id, slug, name, kind, "tenantId") VALUES ($1, $1, 'Ejercicio HCR', 'EXERCISE'::"ExerciseKind", $2)`,
        exercise,
        A.tenantId
      );
      const completedAt = new Date("2026-09-03T15:00:00Z");
      const s = {
        own: await insertSession(tx, { practitionerId: k1.practitionerId, notes: "HCR-SENTINEL-session-k1" }),
        substitute: await insertSession(tx, { practitionerId: k2.practitionerId, rpe: 5 }),
        empty: await insertSession(tx, { practitionerId: k2.practitionerId }),
        exerciseOnly: await insertSession(tx, { practitionerId: k1.practitionerId }),
        legacy: await insertSession(tx, { programId: progL, practitionerId: k2.practitionerId, paInPre: 3 }),
        foreign: await insertSession(tx, { practitionerId: kB.practitionerId, notes: "HCR-SENTINEL-session-kB" }),
        completed: await insertSession(tx, { practitionerId: k2.practitionerId, notes: "HCR-SENTINEL-session-k2", completedAt }),
      };
      await tx.$executeRawUnsafe(
        `INSERT INTO "SessionExercise" (id, "sessionId", "exerciseId", "order", sets, reps, notes) VALUES ($1, $2, $3, 1, 3, 10, 'HCR-SENTINEL-sx-k1')`,
        `hcrm-sx-${uniqueSuffix()}`,
        s.exerciseOnly,
        exercise
      );

      const expected = await m32BackfillExpected(tx);
      await resetBackfilled(tx);
      for (const stmt of [G1![0], G2![0], G4![0]]) await tx.$executeRawUnsafe(stmt);
      const actual = await m32BackfillActual(tx);

      const summaries = await tx.$queryRawUnsafe<
        { p: string; a: string; n: string | null; t: string | null; d: string | null; src: string; c: Date; u: Date }[]
      >(
        `SELECT "patientId" AS p, "authorPractitionerId" AS a, notes AS n, "diagnosisTitle" AS t, "diagnosisNote" AS d,
                source AS src, "createdAt" AS c, "updatedAt" AS u
           FROM "PatientClinicalSummary" WHERE "tenantId" = $1 ORDER BY 1`,
        A.tenantId
      );
      const files = Object.fromEntries(
        (
          await tx.$queryRawUnsafe<{ id: string; a: string | null }[]>(
            `SELECT id, "authorPractitionerId" AS a FROM "PatientFile" WHERE id = ANY($1::text[])`,
            Object.values(f)
          )
        ).map((r) => [r.id, r.a])
      );
      const sessions = Object.fromEntries(
        (
          await tx.$queryRawUnsafe<
            { id: string; a: string | null; u: string | null; at: Date | null; c: Date | null; cu: string | null; cp: string | null }[]
          >(
            `SELECT id, "clinicalAuthorPractitionerId" AS a, "clinicalAuthorUserId" AS u, "clinicalAuthoredAt" AS at,
                    "clinicalConfirmedAt" AS c, "clinicalConfirmedByUserId" AS cu, "clinicalConfirmedByPractitionerId" AS cp
               FROM "Session" WHERE id = ANY($1::text[])`,
            Object.values(s)
          )
        ).map((r) => [r.id, r])
      );
      return { expected, actual, summaries, files, sessions, f, s, completedAt };
    });

    // Resúmenes: el a cargo que atiende o se fue; blancos → NULL; fechas = la del paciente.
    expect(out.summaries.map((r) => ({ p: r.p, a: r.a, n: r.n, t: r.t, d: r.d, src: r.src }))).toEqual(
      [
        { p: pA1, a: k1.practitionerId, n: "HCR-SENTINEL-summary-k1", t: "Lumbalgia", d: null, src: "M32_BACKFILL" },
        { p: pA5, a: dep.practitionerId, n: null, t: null, d: "HCR-SENTINEL-summary-dep", src: "M32_BACKFILL" },
        { p: pA6, a: pend.practitionerId, n: "HCR-SENTINEL-summary-pend", t: null, d: null, src: "M32_BACKFILL" },
      ].sort((x, y) => x.p.localeCompare(y.p))
    );
    for (const r of out.summaries) {
      expect(r.c.toISOString()).toBe("2026-09-02T10:00:00.000Z");
      expect(r.u.toISOString()).toBe("2026-09-02T10:00:00.000Z");
    }

    // Archivos: las 4 ramas de G1 y el tenant cruzado.
    expect(out.files).toEqual({
      [out.f.attends]: k2.practitionerId,
      [out.f.left]: dep.practitionerId,
      [out.f.secretaria]: k1.practitionerId,
      [out.f.admin]: k1.practitionerId,
      [out.f.unknown]: k1.practitionerId,
      [out.f.titular]: owner.practitionerId,
      [out.f.noAssigned]: null,
      [out.f.assignedAdmin]: null,
      [out.f.crossTenant]: null,
    });

    // Sesiones: autor = el de la sesión; el suplente (≠ responsable de un plan no legacy) queda confirmado por el backfill
    // (fecha, sin quién); legacy y propias sin confirmar; sin contenido o de otro consultorio, sin autor.
    const S = out.sessions;
    expect(S[out.s.own]).toMatchObject({ a: k1.practitionerId, u: k1.userId, c: null, cu: null, cp: null });
    expect(S[out.s.substitute]).toMatchObject({ a: k2.practitionerId, u: k2.userId, cu: null, cp: null });
    expect(S[out.s.substitute].c).not.toBeNull();
    expect(S[out.s.exerciseOnly]).toMatchObject({ a: k1.practitionerId, c: null });
    expect(S[out.s.legacy]).toMatchObject({ a: k2.practitionerId, c: null });
    expect(S[out.s.completed]).toMatchObject({ a: k2.practitionerId });
    expect(S[out.s.completed].at?.toISOString()).toBe(out.completedAt.toISOString());
    expect(S[out.s.completed].c).not.toBeNull(); // k2 es suplente del plan de k1
    for (const id of [out.s.empty, out.s.foreign]) {
      expect(S[id], id).toMatchObject({ a: null, u: null, at: null, c: null, cu: null, cp: null });
    }

    // Totales (toda la base) = lo que el precheck --pre anuncia (R4, R5, R7).
    expect(out.actual.summaries).toBe(out.expected.summaries);
    expect(out.actual.filesAuthored).toBe(out.expected.files.uploaderAttends + out.expected.files.uploaderLeft + out.expected.files.assigned);
    expect(out.actual.sessions).toBe(out.expected.sessions);
    expect(out.actual.substitutes).toBe(out.expected.substitutes);
    expect(out.expected.sessionTenant).toBeGreaterThanOrEqual(1); // la sesión de kB en un plan de A
    expect(out.expected.files.tenantMismatch).toBeGreaterThanOrEqual(1);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG11] RLS de las 2 tablas nuevas
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG11] kinesoft_app: otro consultorio no ve, no revoca ni borra; WITH CHECK; sin GUC nada; service ve todo", async () => {
    const seed = async (tx: Tx) => {
      const g = await insertGrant(tx, { scope: "AUTHOR" });
      const sId = `hcrm-sum-${uniqueSuffix()}`;
      await tx.$executeRawUnsafe(
        `INSERT INTO "PatientClinicalSummary" (id, "tenantId", "patientId", "authorPractitionerId", notes, "updatedAt")
         VALUES ($1, $2, $3, $4, 'HCR-SENTINEL-summary-k1', now() AT TIME ZONE 'UTC')`,
        sId,
        A.tenantId,
        pA1,
        k1.practitionerId
      );
      return { g, sId };
    };
    const count = async (tx: Tx, g: string, sId: string) => {
      const r = await tx.$queryRawUnsafe<{ g: number; s: number }[]>(
        `SELECT (SELECT count(*)::int FROM "ClinicalAccessGrant" WHERE id = $1) AS g,
                (SELECT count(*)::int FROM "PatientClinicalSummary" WHERE id = $2) AS s`,
        g,
        sId
      );
      return r[0];
    };
    const other = await inTx(db, async (tx) => {
      const { g, sId } = await seed(tx);
      await asApp(tx, B.tenantId);
      const seen = await count(tx, g, sId);
      const revoked = await tx.$executeRawUnsafe(
        `UPDATE "ClinicalAccessGrant" SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = 'u',
           "revokeReason" = 'MANUAL' WHERE id = $1`,
        g
      );
      const touched = await tx.$executeRawUnsafe(`UPDATE "PatientClinicalSummary" SET notes = 'x' WHERE id = $1`, sId);
      const deletedS = await tx.$executeRawUnsafe(`DELETE FROM "PatientClinicalSummary" WHERE id = $1`, sId);
      const insS = await attempt(tx, () =>
        tx.$executeRawUnsafe(
          `INSERT INTO "PatientClinicalSummary" (id, "tenantId", "patientId", "authorPractitionerId", notes, "updatedAt")
           VALUES ($1, $2, $3, $4, 'x', now() AT TIME ZONE 'UTC')`,
          `hcrm-sum-${uniqueSuffix()}`,
          A.tenantId,
          pA2,
          k1.practitionerId
        )
      );
      // Con el GUC de B el trigger no ve al destinatario de A (RLS sobre Practitioner/Membership): frena antes que el WITH CHECK.
      const insG = await attempt(tx, () => insertGrant(tx, { scope: "AUTHOR", grantee: k3.practitionerId }));
      return { seen, revoked, touched, deletedS, insS, insG };
    });
    expect(other.seen).toEqual({ g: 0, s: 0 });
    expect([other.revoked, other.touched, other.deletedS]).toEqual([0, 0, 0]);
    expect(other.insS.code, other.insS.message).toBe("42501");
    expect(["42501", "P0001"]).toContain(other.insG.code);

    const own = await inTx(db, async (tx) => {
      const { g, sId } = await seed(tx);
      await asApp(tx, A.tenantId);
      const seen = await count(tx, g, sId);
      const ins = await attempt(tx, () => insertGrant(tx, { scope: "AUTHOR", grantee: k3.practitionerId }));
      // WITH CHECK: una fila de A no se puede mudar a B.
      const move = await attempt(tx, () =>
        tx.$executeRawUnsafe(`UPDATE "PatientClinicalSummary" SET "tenantId" = $2 WHERE id = $1`, sId, B.tenantId)
      );
      return { seen, ins, move };
    });
    expect(own.seen).toEqual({ g: 1, s: 1 });
    expect(own.ins.code, own.ins.message).toBe("OK");
    expect(own.move.code, own.move.message).toBe("42501");

    const noGuc = await inTx(db, async (tx) => {
      const { g, sId } = await seed(tx);
      await asApp(tx, null);
      return count(tx, g, sId);
    });
    expect(noGuc).toEqual({ g: 0, s: 0 });

    const service = await inTx(db, async (tx) => {
      const { g, sId } = await seed(tx);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
      return count(tx, g, sId);
    });
    expect(service).toEqual({ g: 1, s: 1 });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG12] Session (CHECKs + guard), CHECK de F1 e índice de turnos
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG12] CHECKs de Session y session_clinical_guard (otro consultorio → P0001)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const now = new Date();
        const author = { author: k2.practitionerId, authorUserId: k2.userId, authoredAt: now };
        const c = async (o: Parameters<typeof insertSession>[1]) => attempt(tx, () => insertSession(tx, o));
        const ok = await c({ ...author, notes: "HCR-SENTINEL-session-k2" });
        const confirmed = await c({ ...author, confirmedAt: now, confirmedByUserId: k1.userId, confirmedBy: k1.practitionerId });
        const byBackfill = await c({ ...author, confirmedAt: now });
        const noUser = await c({ author: k2.practitionerId, authoredAt: now });
        const noAt = await c({ author: k2.practitionerId, authorUserId: k2.userId });
        const confirmNoAuthor = await c({ confirmedAt: now });
        const byPractNoUser = await c({ ...author, confirmedAt: now, confirmedBy: k1.practitionerId });
        const byUserNoAt = await c({ ...author, confirmedByUserId: k1.userId, confirmedBy: k1.practitionerId });
        const selfConfirm = await c({ ...author, confirmedAt: now, confirmedByUserId: k2.userId, confirmedBy: k2.practitionerId });
        const foreignAuthor = await c({ author: kB.practitionerId, authorUserId: kB.userId, authoredAt: now });
        const foreignConfirm = await c({ ...author, confirmedAt: now, confirmedByUserId: kB.userId, confirmedBy: kB.practitionerId });
        // UPDATE: poner un autor de otro consultorio en una sesión existente, y moverla a un plan de otro consultorio.
        const sid = await insertSession(tx, { ...author });
        const updForeign = await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE "Session" SET "clinicalAuthorPractitionerId" = $2, "clinicalAuthorUserId" = $3 WHERE id = $1`, sid, kB.practitionerId, kB.userId)
        );
        const updOwn = await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE "Session" SET "clinicalAuthorPractitionerId" = $2, "clinicalAuthorUserId" = $3 WHERE id = $1`, sid, k1.practitionerId, k1.userId)
        );
        return {
          ok,
          confirmed,
          byBackfill,
          noUser,
          noAt,
          confirmNoAuthor,
          byPractNoUser,
          byUserNoAt,
          selfConfirm,
          foreignAuthor,
          foreignConfirm,
          updForeign,
          updOwn,
        };
      });
      expect([out.ok, out.confirmed, out.byBackfill, out.updOwn].map((r) => r.code), mode).toEqual(["OK", "OK", "OK", "OK"]);
      expect(
        [out.noUser, out.noAt, out.confirmNoAuthor, out.byPractNoUser, out.byUserNoAt, out.selfConfirm].map((r) => r.code),
        mode
      ).toEqual(["23514", "23514", "23514", "23514", "23514", "23514"]);
      // Con RLS (kinesoft_app) el guard no ve al profesional de B: mismo P0001.
      for (const r of [out.foreignAuthor, out.updForeign]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(SESSION_AUTHOR);
      }
      expect(out.foreignConfirm.code, `${mode}: ${out.foreignConfirm.message}`).toBe("P0001");
      expect(out.foreignConfirm.message, mode).toMatch(SESSION_CONFIRMER);
    }
  });

  it("[HCR-MIG12] PatientExerciseShare_revoked_no_code_check: revocar sin limpiar el link → 23514; el guard de M27 sigue igual", async () => {
    const code58 = () => {
      const abc = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
      let s = "";
      for (let i = 0; i < 12; i++) s += abc[Math.floor(Math.random() * abc.length)];
      return s;
    };
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const exercise = `hcrm-ex-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "Exercise" (id, slug, name, kind, "tenantId") VALUES ($1, $1, 'Ejercicio HCR', 'EXERCISE'::"ExerciseKind", $2)`,
          exercise,
          A.tenantId
        );
        await as(tx, mode);
        const share = async () => {
          const id = `hcrm-xs-${uniqueSuffix()}`;
          await tx.$executeRawUnsafe(
            `INSERT INTO "PatientExerciseShare" (id, "tenantId", "patientId", "exerciseId", sets, reps, "sharedByUserId", "updatedAt",
               "publicCode", "publicCodeIssuedAt")
             VALUES ($1, $2, $3, $4, 3, 12, 'staff-user', now() AT TIME ZONE 'UTC', $5, now() AT TIME ZONE 'UTC')`,
            id,
            A.tenantId,
            pA1,
            exercise,
            code58()
          );
          return id;
        };
        const upd = (id: string, sql: string) => attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "PatientExerciseShare" SET ${sql} WHERE id = $1`, id));
        const a = await share();
        const keep = await upd(a, `"revokedAt" = "sharedAt", "revokedByUserId" = 'staff-user'`);
        const clear = await upd(a, `"revokedAt" = "sharedAt", "revokedByUserId" = 'staff-user', "publicCode" = NULL, "publicCodeIssuedAt" = NULL`);
        // Revocado: el guard de M27 lo congela (también para volver a ponerle un código).
        const frozen = await upd(a, `"publicCode" = '${code58()}', "publicCodeIssuedAt" = now() AT TIME ZONE 'UTC'`);
        return { keep, clear, frozen };
      });
      expect(out.keep.code, `${mode}: ${out.keep.message}`).toBe("23514");
      expect(out.keep.message, mode).toMatch(/PatientExerciseShare_revoked_no_code_check|check constraint/);
      expect(out.clear.code, `${mode}: ${out.clear.message}`).toBe("OK");
      expect(out.frozen.code, `${mode}: ${out.frozen.message}`).toBe("P0001");
      expect(out.frozen.message, mode).toMatch(M27_REVOKED);
    }
    const md5 = await db.$queryRaw<{ m: string }[]>`SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'patient_exercise_share_guard'`;
    expect(md5).toEqual([{ m: "3ad298a29db9125dbc126a950df19d1e" }]);
    const [{ n }] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "PatientExerciseShare" WHERE "revokedAt" IS NOT NULL AND "publicCode" IS NOT NULL`;
    expect(n).toBe(0);
  });

  it("[HCR-MIG12] Booking_hcr_mine_idx: parcial exacto (con paciente, no cancelado)", async () => {
    const r = await db.$queryRaw<{ def: string; u: boolean; v: boolean }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS u, i.indisvalid AS v
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'Booking_hcr_mine_idx'`;
    expect(r).toEqual([
      {
        def:
          `CREATE INDEX "Booking_hcr_mine_idx" ON public."Booking" USING btree ("tenantId", "practitionerId", "patientId") ` +
          `WHERE (("patientId" IS NOT NULL) AND (status <> 'CANCELLED'::"BookingStatus"))`,
        u: false,
        v: true,
      },
    ]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG13] Objetos con su definición exacta
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG13] columnas, CHECKs, FKs, índices, funciones, triggers, RLS y GRANTs con su definición exacta", async () => {
    expect(await columns(db, "ClinicalAccessGrant")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      patientId: "text NO",
      scope: "text NO",
      authorPractitionerId: "text NO",
      granteePractitionerId: "text NO",
      noteId: "text YES",
      fileId: "text YES",
      programId: "text YES",
      source: "text NO",
      createdByUserId: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      revokedAt: "timestamp YES",
      revokedByUserId: "text YES",
      revokeReason: "text YES",
    });
    expect(await columns(db, "PatientClinicalSummary")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      patientId: "text NO",
      authorPractitionerId: "text NO",
      notes: "text YES",
      diagnosisTitle: "text YES",
      diagnosisNote: "text YES",
      source: "text NO 'APP'::text",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      updatedAt: "timestamp NO",
    });
    expect(await columns(db, "PatientFile", ["authorPractitionerId"])).toEqual({ authorPractitionerId: "text YES" });
    expect(
      await columns(db, "Session", [
        "clinicalAuthorPractitionerId",
        "clinicalAuthorUserId",
        "clinicalAuthoredAt",
        "clinicalConfirmedAt",
        "clinicalConfirmedByUserId",
        "clinicalConfirmedByPractitionerId",
      ])
    ).toEqual({
      clinicalAuthorPractitionerId: "text YES",
      clinicalAuthorUserId: "text YES",
      clinicalAuthoredAt: "timestamp YES",
      clinicalConfirmedAt: "timestamp YES",
      clinicalConfirmedByUserId: "text YES",
      clinicalConfirmedByPractitionerId: "text YES",
    });
    const prec = await db.$queryRaw<{ n: string; p: number }[]>`
      SELECT table_name || '.' || column_name AS n, datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type LIKE 'timestamp%'
         AND (table_name IN ('ClinicalAccessGrant', 'PatientClinicalSummary')
              OR (table_name || '.' || column_name) IN ('Session.clinicalAuthoredAt', 'Session.clinicalConfirmedAt'))
       ORDER BY 1`;
    expect(prec.every((x) => x.p === 3)).toBe(true);
    expect(prec).toHaveLength(6); // ClinicalAccessGrant (2) + PatientClinicalSummary (2) + Session (2)

    expect(await constraintDefs(db, ["ClinicalAccessGrant", "PatientClinicalSummary"], "c")).toEqual(EXPECTED_NEW_TABLE_CHECKS);
    const existingChecks = await db.$queryRaw<{ n: string; def: string }[]>`
      SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE contype = 'c' AND conname IN ('Session_clinical_author_check', 'Session_clinical_confirm_check',
                                           'PatientExerciseShare_revoked_no_code_check') ORDER BY 1`;
    expect(Object.fromEntries(existingChecks.map((x) => [x.n, x.def]))).toEqual(EXPECTED_EXISTING_TABLE_CHECKS);
    const unvalidated = await db.$queryRaw<{ n: string }[]>`
      SELECT conname AS n FROM pg_constraint
       WHERE NOT convalidated AND (conrelid IN ('"ClinicalAccessGrant"'::regclass, '"PatientClinicalSummary"'::regclass)
          OR conname IN ('Session_clinical_author_check', 'Session_clinical_confirm_check', 'PatientExerciseShare_revoked_no_code_check',
                         'PatientFile_author_tenant_fkey', 'Session_clinicalAuthor_fkey', 'Session_clinicalConfirmedBy_fkey'))`;
    expect(unvalidated).toEqual([]);

    expect(await constraintDefs(db, ["ClinicalAccessGrant", "PatientClinicalSummary"], "f")).toEqual(EXPECTED_NEW_TABLE_FKS);
    const existingFks = await db.$queryRaw<{ n: string; def: string }[]>`
      SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE contype = 'f' AND conname IN ('PatientFile_author_tenant_fkey', 'Session_clinicalAuthor_fkey', 'Session_clinicalConfirmedBy_fkey')
       ORDER BY 1`;
    expect(Object.fromEntries(existingFks.map((x) => [x.n, x.def]))).toEqual(EXPECTED_EXISTING_TABLE_FKS);

    expect(await indexNames(db, ["ClinicalAccessGrant", "PatientClinicalSummary"])).toEqual(Object.keys(EXPECTED_NEW_TABLE_INDEXES).sort());
    const idx = await db.$queryRaw<{ n: string; def: string; v: boolean }[]>`
      SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname = ANY(${[...Object.keys(EXPECTED_NEW_TABLE_INDEXES), ...Object.keys(EXPECTED_EXISTING_TABLE_INDEXES)]})`;
    expect(idx.every((x) => x.v)).toBe(true);
    expect(Object.fromEntries(idx.map((x) => [x.n, x.def]))).toEqual({ ...EXPECTED_NEW_TABLE_INDEXES, ...EXPECTED_EXISTING_TABLE_INDEXES });

    const fns = await db.$queryRaw<{ n: string; secdef: boolean; cfg: string | null; md5: string }[]>`
      SELECT proname AS n, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg, md5(prosrc) AS md5 FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname IN ('clinical_access_grant_guard', 'session_clinical_guard') ORDER BY 1`;
    expect(fns.map((f) => ({ n: f.n, secdef: f.secdef, cfg: f.cfg }))).toEqual([
      { n: "clinical_access_grant_guard", secdef: false, cfg: "search_path=pg_catalog, public" },
      { n: "session_clinical_guard", secdef: false, cfg: "search_path=pg_catalog, public" },
    ]);
    expect(Object.fromEntries(fns.map((f) => [f.n, f.md5]))).toEqual(EXPECTED_MD5_M32);

    const trg = await db.$queryRaw<{ n: string; def: string; en: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def, tgenabled::text AS en FROM pg_trigger
       WHERE NOT tgisinternal AND tgrelid IN ('"ClinicalAccessGrant"'::regclass, '"Session"'::regclass) ORDER BY 1`;
    expect(trg).toEqual(
      Object.entries(EXPECTED_TRIGGERS)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([n, def]) => ({ n, def, en: "O" }))
    );

    const rls = await rlsState(db, ["ClinicalAccessGrant", "PatientClinicalSummary"]);
    expect(rls.rel).toEqual([
      { relname: "ClinicalAccessGrant", rls: true, force: true },
      { relname: "PatientClinicalSummary", rls: true, force: true },
    ]);
    expect(rls.pol).toEqual([
      { tablename: "ClinicalAccessGrant", policyname: "ClinicalAccessGrant_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
      { tablename: "PatientClinicalSummary", policyname: "PatientClinicalSummary_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
    ]);
    expect(rls.grants).toEqual([]);
    // Sin GRANT en el SQL: los 4 privilegios llegan por DEFAULT PRIVILEGES (PA-12: no se revoca DELETE; la barrera es el trigger).
    const priv = await db.$queryRaw<{ r: string; t: string; ok: boolean }[]>`
      SELECT r.rolname AS r, t AS t, has_table_privilege(r.oid, format('%I', t), 'SELECT,INSERT,UPDATE,DELETE') AS ok
        FROM pg_roles r CROSS JOIN unnest(ARRAY['ClinicalAccessGrant', 'PatientClinicalSummary']) AS t
       WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1, 2`;
    expect(priv).toEqual([
      { r: "kinesoft_app", t: "ClinicalAccessGrant", ok: true },
      { r: "kinesoft_app", t: "PatientClinicalSummary", ok: true },
      { r: "kinesoft_service", t: "ClinicalAccessGrant", ok: true },
      { r: "kinesoft_service", t: "PatientClinicalSummary", ok: true },
    ]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG14] Precheck de prod
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG14] --post de M32 en PASS; --pre forzado corre su SQL (R1-R9, gates) y da el veredicto real", async () => {
    const opts = { db, migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const post = await runProdPrecheck({ ...opts, mode: "post" });
    const m32 = post.rows.filter((r) => r.group === "M32");
    expect(m32.map((r) => r.id).sort()).toEqual([
      "post.M32.backfill",
      "post.M32.checks",
      "post.M32.columns",
      "post.M32.fks",
      "post.M32.functions",
      "post.M32.indexes",
      "post.M32.objects",
      "post.M32.revokedWithCode",
      "post.M32.rls",
      "post.M32.triggers",
    ]);
    for (const r of m32) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");

    const pre = await runProdPrecheck({ ...opts, mode: "pre" });
    expect(pre.rows.find((r) => r.id === "pre.state.M32")?.status).toBe("WARN");
    const pre32 = pre.rows.filter((r) => r.group === "M32" && r.id !== "pre.state.M32");
    expect(pre32.map((r) => r.id)).toEqual([
      "pre.M32.absent",
      "pre.M32.lastMigration",
      "pre.M32.targets",
      "pre.M32.revokedWithCode",
      "pre.M32.summaryLengths",
      "pre.M32.sessionTenant",
      "pre.M32.R1.shares",
      "pre.M32.R2.lostRoots",
      "pre.M32.R3.sharedView",
      "pre.M32.R4.files",
      "pre.M32.R5.summaries",
      "pre.M32.R6.legacyPlans",
      "pre.M32.R7.substitutes",
      "pre.M32.R8.foreignDiagnosis",
      "pre.M32.R9.departed",
    ]);
    for (const r of pre32) expect(r.status, r.id).toBe("SKIP");

    const forced = await runProdPrecheck({ ...opts, mode: "pre", evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const byId = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(byId["pre.M32.absent"].status).toBe("FAIL");
    for (const o of ["tabla ClinicalAccessGrant", "tabla PatientClinicalSummary", "columna PatientFile.authorPractitionerId", "función session_clinical_guard"]) {
      expect(byId["pre.M32.absent"].detail).toContain(o);
    }
    // El ramal de constraints/índices de pre.M32.absent (allOf corta en el primer FAIL): su SQL, contra el Docker, encuentra
    // los 3 CHECK, las 3 FK y los 5 índices sobre tablas que ya existen.
    const objs = await db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
       UNION ALL SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[]) ORDER BY 1`,
      [
        "Session_clinical_author_check",
        "Session_clinical_confirm_check",
        "PatientExerciseShare_revoked_no_code_check",
        "PatientFile_author_tenant_fkey",
        "Session_clinicalAuthor_fkey",
        "Session_clinicalConfirmedBy_fkey",
      ],
      [
        "PatientFile_id_tenantId_patientId_key",
        "PatientFile_authorPractitionerId_idx",
        "Session_clinicalAuthorPractitionerId_idx",
        "Session_hcr_pending_idx",
        "Booking_hcr_mine_idx",
      ]
    );
    expect(objs).toHaveLength(11);
    // Los destinos de las FKs, las funciones que M32 usa y el guard de M27 sin parches están en el Docker.
    expect(byId["pre.M32.targets"]).toMatchObject({ status: "PASS" });
    // Los 2 gates de datos dan 0 en el Docker (la CHECK de F1 ya está aplicada: no puede haber ninguno).
    expect(byId["pre.M32.revokedWithCode"]).toMatchObject({ status: "PASS" });
    expect(byId["pre.M32.summaryLengths"]).toMatchObject({ status: "PASS" });
    for (const id of [
      "pre.M32.R1.shares",
      "pre.M32.R2.lostRoots",
      "pre.M32.R3.sharedView",
      "pre.M32.R4.files",
      "pre.M32.R5.summaries",
      "pre.M32.R6.legacyPlans",
      "pre.M32.R7.substitutes",
      "pre.M32.R8.foreignDiagnosis",
      "pre.M32.R9.departed",
    ]) {
      expect(byId[id].status, `${id}: ${byId[id].detail}`).toBe("PASS");
    }
    expect(byId["pre.M32.R1.shares"].detail).toMatch(/^\d+ PatientShare → \d+ grants AUTHOR esperados/);
    expect(byId["pre.M32.R2.lostRoots"].detail).toMatch(/^\d+ raíces vivas ajenas dejan de verse/);
    // Sin PHI en ninguna fila del precheck: solo ids y conteos.
    expect(JSON.stringify(forced.rows)).not.toMatch(/HCR-SENTINEL/);
  });

  it("[HCR-MIG14] post.M32.backfill puede dar FAIL: filas «de antes de M32» sin lo que el backfill tenía que escribir", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = await m32BackfillCheck(tx);
      const old = "2026-09-01 12:00:00"; // antes del started_at de M32 en el Docker
      // G3: un PatientShare de antes, sin su grant AUTHOR.
      await tx.$executeRawUnsafe(
        `INSERT INTO "PatientShare" (id, "tenantId", "patientId", "practitionerId", "sharedById", "sharedAt") VALUES ($1, $2, $3, $4, $5, $6::timestamp)`,
        `hcrm-ps-${uniqueSuffix()}`,
        A.tenantId,
        pA1,
        k2.practitionerId,
        k1.userId,
        old
      );
      // G2: una ficha con texto, sin cambios desde antes, sin el resumen de su a cargo.
      await tx.$executeRawUnsafe(`UPDATE "Patient" SET notes = 'HCR-SENTINEL-summary-k1', "updatedAt" = $2::timestamp WHERE id = $1`, pA1, old);
      // G1: un archivo de antes, subido por quien atiende, sin autor.
      const f = await insertFile(tx, { uploaderId: k2.userId });
      await tx.$executeRawUnsafe(`UPDATE "PatientFile" SET "createdAt" = $2::timestamp WHERE id = $1`, f, old);
      // G4: una sesión de antes con notas, sin autor.
      const ses = await insertSession(tx, { notes: "HCR-SENTINEL-session-k1" });
      await tx.$executeRawUnsafe(`UPDATE "Session" SET "updatedAt" = $2::timestamp WHERE id = $1`, ses, old);
      const broken = await m32BackfillCheck(tx);
      return { ok, broken };
    });
    expect(out.ok.status, out.ok.detail).toBe("PASS");
    expect(out.broken.status).toBe("FAIL");
    for (const what of ["PatientShare sin su grant AUTHOR", "fichas con texto sin el resumen", "archivos con otro autor", "sesiones con autor"]) {
      expect(out.broken.detail).toContain(what);
    }
    expect(out.broken.detail).not.toMatch(/HCR-SENTINEL/);

    // Un grant PATIENT_SHARE vivo sin su PatientShare (se dejó de compartir con el código viejo después del deploy): WARN.
    const orphan = await inTx(db, async (tx) => {
      await insertGrant(tx, { scope: "AUTHOR", grantee: k3.practitionerId, source: "PATIENT_SHARE", createdBy: null });
      return m32BackfillCheck(tx);
    });
    expect(orphan.status, orphan.detail).toBe("WARN");
    expect(orphan.detail).toMatch(/^1 grants vivos sin su PatientShare/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HCR-MIG15] deleteTenantDeep
  // ═══════════════════════════════════════════════════════════════════
  it("[HCR-MIG15] tenant-factory limpia un consultorio con grants (modo réplica), resúmenes, archivos y sesiones con autor", async () => {
    const D = await createEphemeralTenant(db);
    const d2 = await addPractitioner(db, D);
    const pD = await addPatient(db, D);
    const plan = await createPlan(db, D, { patientId: pD, sessions: 1 });
    const g = await insertGrant(db, { tenantId: D.tenantId, patientId: pD, scope: "AUTHOR", author: D.practitionerId, grantee: d2.practitionerId });
    const pg = await insertGrant(db, {
      tenantId: D.tenantId,
      patientId: pD,
      scope: "PLAN",
      author: D.practitionerId,
      grantee: d2.practitionerId,
      programId: plan.programId,
    });
    await db.$executeRawUnsafe(
      `INSERT INTO "PatientClinicalSummary" (id, "tenantId", "patientId", "authorPractitionerId", notes, "updatedAt")
       VALUES ($1, $2, $3, $4, 'HCR-SENTINEL-summary-D', now() AT TIME ZONE 'UTC')`,
      `hcrm-sum-${uniqueSuffix()}`,
      D.tenantId,
      pD,
      D.practitionerId
    );
    const f = await insertFile(db, { tenantId: D.tenantId, patientId: pD, uploaderId: D.userId, author: D.practitionerId });
    const fg = await insertGrant(db, { tenantId: D.tenantId, patientId: pD, scope: "FILE", author: D.practitionerId, grantee: d2.practitionerId, fileId: f });
    await db.$executeRawUnsafe(
      `UPDATE "Session" SET "clinicalAuthorPractitionerId" = $2, "clinicalAuthorUserId" = $3, "clinicalAuthoredAt" = now() AT TIME ZONE 'UTC'
        WHERE id = $1`,
      plan.sessionIds[0],
      d2.practitionerId,
      d2.userId
    );
    await D.cleanup();
    const left = await db.$queryRaw<{ t: string; n: number }[]>`
      SELECT 'grant' AS t, count(*)::int AS n FROM "ClinicalAccessGrant" WHERE id IN (${g}, ${pg}, ${fg})
      UNION ALL SELECT 'summary', count(*)::int FROM "PatientClinicalSummary" WHERE "tenantId" = ${D.tenantId}
      UNION ALL SELECT 'file', count(*)::int FROM "PatientFile" WHERE id = ${f}
      UNION ALL SELECT 'tenant', count(*)::int FROM "Tenant" WHERE id = ${D.tenantId}`;
    expect(Object.fromEntries(left.map((r) => [r.t, r.n]))).toEqual({ grant: 0, summary: 0, file: 0, tenant: 0 });
  });
});

// ─── definiciones esperadas (Docker local tras `migrate deploy`; las mismas que fija el precheck) ─────────────────────

const EXPECTED_NEW_TABLE_CHECKS: Record<string, string> = {
  ClinicalAccessGrant_parties_check: "CHECK ((\"authorPractitionerId\" <> \"granteePractitionerId\"))",
  ClinicalAccessGrant_revoke_check: "CHECK (COALESCE((((\"revokedAt\" IS NULL) AND (\"revokedByUserId\" IS NULL) AND (\"revokeReason\" IS NULL)) OR ((\"revokedAt\" IS NOT NULL) AND (\"revokedByUserId\" IS NOT NULL) AND (\"revokedAt\" >= \"createdAt\") AND (\"revokeReason\" = ANY (ARRAY['MANUAL'::text, 'REVOKE_ALL'::text, 'SUPERSEDED'::text, 'CUSTODY_ENDED'::text])))), false))",
  ClinicalAccessGrant_scope_check: "CHECK (\nCASE scope\n    WHEN 'AUTHOR'::text THEN ((\"noteId\" IS NULL) AND (\"fileId\" IS NULL) AND (\"programId\" IS NULL))\n    WHEN 'CUSTODY'::text THEN ((\"noteId\" IS NULL) AND (\"fileId\" IS NULL) AND (\"programId\" IS NULL))\n    WHEN 'NOTE'::text THEN ((\"noteId\" IS NOT NULL) AND (\"fileId\" IS NULL) AND (\"programId\" IS NULL))\n    WHEN 'FILE'::text THEN ((\"fileId\" IS NOT NULL) AND (\"noteId\" IS NULL) AND (\"programId\" IS NULL))\n    WHEN 'PLAN'::text THEN ((\"programId\" IS NOT NULL) AND (\"noteId\" IS NULL) AND (\"fileId\" IS NULL))\n    ELSE false\nEND)",
  ClinicalAccessGrant_source_check: "CHECK (\nCASE source\n    WHEN 'MANUAL'::text THEN ((scope = ANY (ARRAY['AUTHOR'::text, 'NOTE'::text, 'FILE'::text, 'PLAN'::text])) AND (\"createdByUserId\" IS NOT NULL))\n    WHEN 'PATIENT_SHARE'::text THEN (scope = 'AUTHOR'::text)\n    WHEN 'PLAN_HANDOFF'::text THEN ((scope = 'PLAN'::text) AND (\"createdByUserId\" IS NOT NULL))\n    WHEN 'CUSTODY_TRANSFER'::text THEN ((scope = 'CUSTODY'::text) AND (\"createdByUserId\" IS NOT NULL))\n    ELSE false\nEND)",
  PatientClinicalSummary_source_check: "CHECK ((source = ANY (ARRAY['APP'::text, 'M32_BACKFILL'::text])))",
  PatientClinicalSummary_text_check: "CHECK ((((notes IS NULL) OR ((char_length(notes) <= 4000) AND (btrim(notes) <> ''::text))) AND ((\"diagnosisTitle\" IS NULL) OR ((char_length(\"diagnosisTitle\") <= 80) AND (btrim(\"diagnosisTitle\") <> ''::text))) AND ((\"diagnosisNote\" IS NULL) OR ((char_length(\"diagnosisNote\") <= 2000) AND (btrim(\"diagnosisNote\") <> ''::text)))))",
};
const EXPECTED_EXISTING_TABLE_CHECKS: Record<string, string> = {
  PatientExerciseShare_revoked_no_code_check: "CHECK (((\"revokedAt\" IS NULL) OR (\"publicCode\" IS NULL)))",
  Session_clinical_author_check: "CHECK ((((\"clinicalAuthorPractitionerId\" IS NULL) = (\"clinicalAuthorUserId\" IS NULL)) AND ((\"clinicalAuthorPractitionerId\" IS NULL) = (\"clinicalAuthoredAt\" IS NULL))))",
  Session_clinical_confirm_check: "CHECK ((((\"clinicalConfirmedByUserId\" IS NULL) = (\"clinicalConfirmedByPractitionerId\" IS NULL)) AND ((\"clinicalConfirmedByUserId\" IS NULL) OR (\"clinicalConfirmedAt\" IS NOT NULL)) AND ((\"clinicalConfirmedAt\" IS NULL) OR (\"clinicalAuthorPractitionerId\" IS NOT NULL)) AND ((\"clinicalConfirmedByPractitionerId\" IS NULL) OR (\"clinicalConfirmedByPractitionerId\" <> \"clinicalAuthorPractitionerId\"))))",
};
const EXPECTED_NEW_TABLE_FKS: Record<string, string> = {
  ClinicalAccessGrant_author_tenant_fkey: "FOREIGN KEY (\"authorPractitionerId\", \"tenantId\") REFERENCES \"Practitioner\"(id, \"tenantId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_file_fkey: "FOREIGN KEY (\"fileId\", \"tenantId\", \"patientId\") REFERENCES \"PatientFile\"(id, \"tenantId\", \"patientId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_grantee_tenant_fkey: "FOREIGN KEY (\"granteePractitionerId\", \"tenantId\") REFERENCES \"Practitioner\"(id, \"tenantId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_note_fkey: "FOREIGN KEY (\"noteId\", \"tenantId\", \"patientId\") REFERENCES \"ClinicalNote\"(id, \"tenantId\", \"patientId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_patient_tenant_fkey: "FOREIGN KEY (\"patientId\", \"tenantId\") REFERENCES \"Patient\"(id, \"tenantId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_program_patient_fkey: "FOREIGN KEY (\"programId\", \"patientId\") REFERENCES \"TreatmentProgram\"(id, \"patientId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_program_tenant_fkey: "FOREIGN KEY (\"programId\", \"tenantId\") REFERENCES \"TreatmentProgram\"(id, \"tenantId\") ON DELETE RESTRICT",
  ClinicalAccessGrant_tenantId_fkey: "FOREIGN KEY (\"tenantId\") REFERENCES \"Tenant\"(id) ON DELETE RESTRICT",
  PatientClinicalSummary_author_tenant_fkey: "FOREIGN KEY (\"authorPractitionerId\", \"tenantId\") REFERENCES \"Practitioner\"(id, \"tenantId\") ON DELETE RESTRICT",
  PatientClinicalSummary_patient_tenant_fkey: "FOREIGN KEY (\"patientId\", \"tenantId\") REFERENCES \"Patient\"(id, \"tenantId\") ON DELETE RESTRICT",
  PatientClinicalSummary_tenantId_fkey: "FOREIGN KEY (\"tenantId\") REFERENCES \"Tenant\"(id) ON DELETE RESTRICT",
};
const EXPECTED_EXISTING_TABLE_FKS: Record<string, string> = {
  PatientFile_author_tenant_fkey: "FOREIGN KEY (\"authorPractitionerId\", \"tenantId\") REFERENCES \"Practitioner\"(id, \"tenantId\") ON DELETE RESTRICT",
  Session_clinicalAuthor_fkey: "FOREIGN KEY (\"clinicalAuthorPractitionerId\") REFERENCES \"Practitioner\"(id) ON DELETE RESTRICT",
  Session_clinicalConfirmedBy_fkey: "FOREIGN KEY (\"clinicalConfirmedByPractitionerId\") REFERENCES \"Practitioner\"(id) ON DELETE RESTRICT",
};
const EXPECTED_NEW_TABLE_INDEXES: Record<string, string> = {
  ClinicalAccessGrant_authorPractitionerId_idx: "CREATE INDEX \"ClinicalAccessGrant_authorPractitionerId_idx\" ON public.\"ClinicalAccessGrant\" USING btree (\"authorPractitionerId\")",
  ClinicalAccessGrant_author_live_key: "CREATE UNIQUE INDEX \"ClinicalAccessGrant_author_live_key\" ON public.\"ClinicalAccessGrant\" USING btree (\"tenantId\", \"patientId\", \"authorPractitionerId\", \"granteePractitionerId\") WHERE ((scope = 'AUTHOR'::text) AND (\"revokedAt\" IS NULL))",
  ClinicalAccessGrant_custody_live_key: "CREATE UNIQUE INDEX \"ClinicalAccessGrant_custody_live_key\" ON public.\"ClinicalAccessGrant\" USING btree (\"tenantId\", \"patientId\", \"authorPractitionerId\") WHERE ((scope = 'CUSTODY'::text) AND (\"revokedAt\" IS NULL))",
  ClinicalAccessGrant_fileId_idx: "CREATE INDEX \"ClinicalAccessGrant_fileId_idx\" ON public.\"ClinicalAccessGrant\" USING btree (\"fileId\")",
  ClinicalAccessGrant_file_live_key: "CREATE UNIQUE INDEX \"ClinicalAccessGrant_file_live_key\" ON public.\"ClinicalAccessGrant\" USING btree (\"fileId\", \"granteePractitionerId\") WHERE ((scope = 'FILE'::text) AND (\"revokedAt\" IS NULL))",
  ClinicalAccessGrant_grantee_live_idx: "CREATE INDEX \"ClinicalAccessGrant_grantee_live_idx\" ON public.\"ClinicalAccessGrant\" USING btree (\"tenantId\", \"granteePractitionerId\", \"patientId\") WHERE (\"revokedAt\" IS NULL)",
  ClinicalAccessGrant_noteId_idx: "CREATE INDEX \"ClinicalAccessGrant_noteId_idx\" ON public.\"ClinicalAccessGrant\" USING btree (\"noteId\")",
  ClinicalAccessGrant_note_live_key: "CREATE UNIQUE INDEX \"ClinicalAccessGrant_note_live_key\" ON public.\"ClinicalAccessGrant\" USING btree (\"noteId\", \"granteePractitionerId\") WHERE ((scope = 'NOTE'::text) AND (\"revokedAt\" IS NULL))",
  ClinicalAccessGrant_pkey: "CREATE UNIQUE INDEX \"ClinicalAccessGrant_pkey\" ON public.\"ClinicalAccessGrant\" USING btree (id)",
  ClinicalAccessGrant_plan_live_key: "CREATE UNIQUE INDEX \"ClinicalAccessGrant_plan_live_key\" ON public.\"ClinicalAccessGrant\" USING btree (\"programId\", \"granteePractitionerId\") WHERE ((scope = 'PLAN'::text) AND (\"revokedAt\" IS NULL))",
  ClinicalAccessGrant_programId_idx: "CREATE INDEX \"ClinicalAccessGrant_programId_idx\" ON public.\"ClinicalAccessGrant\" USING btree (\"programId\")",
  ClinicalAccessGrant_tenantId_patientId_idx: "CREATE INDEX \"ClinicalAccessGrant_tenantId_patientId_idx\" ON public.\"ClinicalAccessGrant\" USING btree (\"tenantId\", \"patientId\")",
  PatientClinicalSummary_authorPractitionerId_idx: "CREATE INDEX \"PatientClinicalSummary_authorPractitionerId_idx\" ON public.\"PatientClinicalSummary\" USING btree (\"authorPractitionerId\")",
  PatientClinicalSummary_patient_author_key: "CREATE UNIQUE INDEX \"PatientClinicalSummary_patient_author_key\" ON public.\"PatientClinicalSummary\" USING btree (\"tenantId\", \"patientId\", \"authorPractitionerId\")",
  PatientClinicalSummary_pkey: "CREATE UNIQUE INDEX \"PatientClinicalSummary_pkey\" ON public.\"PatientClinicalSummary\" USING btree (id)",
};
const EXPECTED_EXISTING_TABLE_INDEXES: Record<string, string> = {
  Booking_hcr_mine_idx: "CREATE INDEX \"Booking_hcr_mine_idx\" ON public.\"Booking\" USING btree (\"tenantId\", \"practitionerId\", \"patientId\") WHERE ((\"patientId\" IS NOT NULL) AND (status <> 'CANCELLED'::\"BookingStatus\"))",
  PatientFile_authorPractitionerId_idx: "CREATE INDEX \"PatientFile_authorPractitionerId_idx\" ON public.\"PatientFile\" USING btree (\"authorPractitionerId\")",
  PatientFile_id_tenantId_patientId_key: "CREATE UNIQUE INDEX \"PatientFile_id_tenantId_patientId_key\" ON public.\"PatientFile\" USING btree (id, \"tenantId\", \"patientId\")",
  Session_clinicalAuthorPractitionerId_idx: "CREATE INDEX \"Session_clinicalAuthorPractitionerId_idx\" ON public.\"Session\" USING btree (\"clinicalAuthorPractitionerId\")",
  Session_hcr_pending_idx: "CREATE INDEX \"Session_hcr_pending_idx\" ON public.\"Session\" USING btree (\"programId\") WHERE ((\"clinicalAuthorPractitionerId\" IS NOT NULL) AND (\"clinicalConfirmedAt\" IS NULL))",
};
const EXPECTED_TRIGGERS: Record<string, string> = {
  ClinicalAccessGrant_guard: "CREATE TRIGGER \"ClinicalAccessGrant_guard\" BEFORE INSERT OR DELETE OR UPDATE ON public.\"ClinicalAccessGrant\" FOR EACH ROW EXECUTE FUNCTION clinical_access_grant_guard()",
  ClinicalAccessGrant_no_truncate: "CREATE TRIGGER \"ClinicalAccessGrant_no_truncate\" BEFORE TRUNCATE ON public.\"ClinicalAccessGrant\" FOR EACH STATEMENT EXECUTE FUNCTION clinical_access_grant_guard()",
  Session_clinical_guard: "CREATE TRIGGER \"Session_clinical_guard\" BEFORE INSERT OR UPDATE OF \"clinicalAuthorPractitionerId\", \"clinicalConfirmedByPractitionerId\", \"programId\" ON public.\"Session\" FOR EACH ROW EXECUTE FUNCTION session_clinical_guard()",
};
const EXPECTED_MD5_M32: Record<string, string> = {
  clinical_access_grant_guard: "19ae10fce7c359096467f7d53d2f868f",
  session_clinical_guard: "31240be8e592f0c730a6cee1c32976d8",
};

/**
 * M30 `20261112120000_bc_import_pacientes` · Bloque C, BC1 (Importar pacientes), ola W0, sesión IMP-MIG. ADR-047.
 * Diseño: `wip-20/bc-design-imp.md` §A (SQL literal) y contratos C-IMP1 / C-IMP7 / C-IMP8; decisión 3 de Martin (10-nov:
 * email y teléfono dejan de ser únicos por consultorio).
 *
 * Qué se prueba (molde pp-mig / pp-mig2; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada caso
 * de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS aplicado—
 * y como `kinesoft_service` —el canal del turnero público—). SQL crudo con columnas explícitas: el test prueba la BASE,
 * no el schema de Prisma (los turnos van por `tx.booking.create`, que no cambia con M30).
 *   [IMP-MIG1]  C-IMP1: el DNI se compara normalizado (patient_dni_norm: sin puntos, espacios ni guiones, en mayúsculas):
 *               «30.123.456» y «30123456» chocan en el mismo consultorio (23505 Patient_tenantId_documentIdNorm_key); en
 *               otro consultorio no; sin DNI se repite sin límite.
 *   [IMP-MIG2]  El único normalizado mira solo los NO archivados: un archivado libera el índice (y restaurarlo con un
 *               vivo del mismo DNI choca). BC4 M35 (ARC-MIG, D-IMP-5 cerrado): el crudo también es PARCIAL
 *               (`Patient_tenantId_documentId_live_key` WHERE archivedAt IS NULL): el mismo texto exacto archivado ya
 *               no choca; dos vivos con un texto que normaliza a NULL chocan en el crudo parcial.
 *   [IMP-MIG3]  C-IMP8: email y teléfono repetidos se aceptan en el mismo consultorio (los 2 únicos ya no existen; quedan
 *               índices comunes para buscar).
 *   [IMP-MIG4]  C-IMP7: el trigger Booking_import_autoassign asigna el profesional del PRIMER turno a un importado en
 *               «Consultorio común» con la marca, apaga la marca, mueve updatedAt y deja `patient.import.autoAssign` en
 *               AuditEvent (sin PHI). El segundo turno no cambia nada. También al poner el paciente en un turno que no
 *               lo tenía (UPDATE OF patientId). Un importado archivado no se asigna.
 *   [IMP-MIG5]  C-IMP7: un paciente común SIN la marca (lo dejó común el consultorio, CF2) no se toca ni se audita.
 *   [IMP-MIG6]  Reasignar a mano apaga la marca (Patient_import_guard) y no vuelve aunque se lo deje común otra vez; la
 *               marca con un profesional asignado o sin lote no entra (CHECK).
 *   [IMP-MIG7]  Restaurar (archivedAt → NULL) limpia el motivo «import_undo» sin romper el CHECK; motivo sin archivar o
 *               fuera de la lista no entra.
 *   [IMP-MIG8]  RLS de PatientImportBatch y PatientImportRow (kinesoft_app): otro consultorio no ve, no modifica ni
 *               inserta; sin GUC no ve nada; el canal service ve todo.
 *   [IMP-MIG9]  FKs compuestas por consultorio: la fila del lote, el paciente importado y el profesional asignado del lote
 *               son del MISMO consultorio; el lote con pacientes no se borra (RESTRICT) y borrar el lote se lleva sus
 *               filas (CASCADE).
 *   [IMP-MIG10] CHECKs de Patient (sexo, ≤ 5 contactos extra, origen externo, marca, motivo) y de las 2 tablas (estados,
 *               fuente, tipo de archivo, filas 1..10.000, clase, decisión), el único PARCIAL de un lote abierto por
 *               consultorio, el de externalId (incluye archivados: la reimportación reactiva) y el de (lote, fila).
 *   [IMP-MIG11] Objetos con su definición exacta: columnas (sin reescribir Patient: DEFAULT constante = catálogo), CHECKs,
 *               FKs, índices (expresión y parciales), funciones (IMMUTABLE la del DNI; INVOKER + search_path las del
 *               trigger), triggers, RLS + FORCE + policies y 0 GRANT a anon/authenticated.
 *   [IMP-MIG12] Precheck de prod: `--post` da PASS en cada `post.M30.*`; `--pre` con `evaluateApplied` corre su SQL y da
 *               el veredicto real sobre la ya aplicada; `pre.M30.dniDuplicates` encuentra un grupo forzado (en una tx con
 *               ROLLBACK, sin el índice). La lista de pendientes de `inf-prod-precheck.test.ts` es handoff (no es de esta
 *               sesión).
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`). Consultorios, profesionales y el lote de los fixtures se
 * crean comiteados y se van en el afterAll (el lote antes que el consultorio: su FK al profesional es RESTRICT).
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asApp,
  attempt,
  columns,
  constraintDefs,
  indexNames,
  inTx,
  partialIndexes,
  rlsState,
  TENANT_QUAL,
} from "@/tests/helpers/migration-sql";
import {
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { m30DniDuplicatesCheck, runProdPrecheck } from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
/**
 * Un 23505 que atraviesa Prisma trae el DETAIL de Postgres («Key (cols)=(…) already exists») cuando lo hay, y si no el
 * mensaje con el nombre del índice. Con RLS (kinesoft_app) Postgres omite el DETAIL para no filtrar valores y Prisma
 * imprime «Message: `N/A`»: ahí solo se puede fijar el SQLSTATE; la identidad del índice la fijan owner y service con
 * EXACTAMENTE los mismos datos (`uniqueOf`).
 */
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const uniq = (name: string, cols: string) => new RegExp(`"${esc(name)}"|${esc(`Key (${cols})=`)}`);
const KEY = {
  dniNorm: uniq("Patient_tenantId_documentIdNorm_key", `"tenantId", patient_dni_norm("documentId")`),
  // BC4 M35: el crudo total `Patient_tenantId_documentId_key` se borró; su reemplazo es el parcial de vivos.
  dniRaw: uniq("Patient_tenantId_documentId_live_key", `"tenantId", "documentId"`),
  external: uniq("Patient_tenantId_external_key", `"tenantId", "externalSource", "externalId"`),
  openBatch: uniq("PatientImportBatch_open_key", `"tenantId"`),
  batchRow: uniq("PatientImportRow_batch_row_key", `"batchId", "rowNumber"`),
};
const uniqueOf = (mode: string, key: RegExp) => (mode === "kinesoft_app" ? /Message: `N\/A`/ : key);

const M30_PATIENT_COLUMNS = [
  "sex",
  "otherPhones",
  "otherEmails",
  "importBatchId",
  "externalSource",
  "externalId",
  "autoAssignOnFirstBooking",
  "archivedReason",
];

describe.skipIf(!RUN)("M30 bc_import_pacientes", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  /** Segundo profesional de A: el del primer turno de un importado común. */
  let p2: string;
  /** Profesional de B: no puede ser el asignado de un lote de A (FK compuesta). */
  let pB: string;
  /** Lote comiteado de A (COMMITTED: no ocupa el único de «lote abierto»). */
  let batchA: string;
  let batchB: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    p2 = (await addPractitioner(db, A)).practitionerId;
    pB = B.practitionerId;
    batchA = await insertBatch(db, { tenantId: A.tenantId });
    batchB = await insertBatch(db, { tenantId: B.tenantId });
  });
  afterAll(async () => {
    // El lote es RESTRICT hacia Practitioner y Patient: va antes que la limpieza del consultorio (que borra pacientes y
    // después el consultorio, cuyo CASCADE llega a Practitioner). Sin pacientes comiteados que lo referencien.
    for (const t of [A, B]) if (t) await db.$executeRaw`DELETE FROM "PatientImportBatch" WHERE "tenantId" = ${t.tenantId}`;
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────

  type Exec = Pick<Tx, "$executeRawUnsafe">;

  async function insertBatch(
    x: Exec,
    o: { tenantId: string; status?: string; source?: string; fileKind?: string; rowCount?: number; assign?: string | null }
  ): Promise<string> {
    const id = `impm-b-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientImportBatch" (id, "tenantId", status, source, "fileKind", "fileName", "fileSha256", "rowCount",
         "assignPractitionerId", "createdById", "updatedAt", "purgeAfter")
       VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, 'test-user', now() AT TIME ZONE 'UTC',
         (now() AT TIME ZONE 'UTC') + interval '7 days')`,
      id,
      o.tenantId,
      o.status ?? "COMMITTED",
      o.source ?? "drapp",
      o.fileKind ?? "csv",
      "0".repeat(64),
      o.rowCount ?? 1,
      o.assign ?? null
    );
    return id;
  }

  async function insertRow(
    x: Exec,
    o: { tenantId: string; batchId: string; rowNumber?: number; kind?: string; decision?: string | null; status?: string }
  ): Promise<string> {
    const id = `impm-r-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientImportRow" (id, "tenantId", "batchId", "rowNumber", "unitKey", kind, decision, status,
         "plannedPatientId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      id,
      o.tenantId,
      o.batchId,
      o.rowNumber ?? 1,
      `u-${id}`,
      o.kind ?? "NEW",
      o.decision ?? null,
      o.status ?? "PENDING",
      `impm-pp-${uniqueSuffix()}`
    );
    return id;
  }

  type PatientOpts = {
    tenantId?: string;
    documentId?: string | null;
    email?: string | null;
    phone?: string | null;
    assigned?: string | null;
    archivedAt?: Date | null;
    archivedReason?: string | null;
    importBatchId?: string | null;
    autoAssign?: boolean;
    sex?: string | null;
    otherPhones?: string[];
    otherEmails?: string[];
    externalSource?: string | null;
    externalId?: string | null;
  };
  /** Ficha con datos SINTÉTICOS (nunca los de `.docs/`). Por defecto: de A, asignada al titular, sin DNI. */
  async function insertPatient(x: Exec, o: PatientOpts = {}): Promise<string> {
    const id = `impm-p-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", email, phone, "assignedPractitionerId",
         "archivedAt", "archivedReason", "importBatchId", "autoAssignOnFirstBooking", sex, "otherPhones", "otherEmails",
         "externalSource", "externalId", "updatedAt")
       VALUES ($1, $2, 'Ana', 'Sintética', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::text[], $13::text[], $14, $15,
         '2026-01-01 00:00:00')`,
      id,
      o.tenantId ?? A.tenantId,
      o.documentId ?? null,
      o.email ?? null,
      o.phone ?? null,
      o.assigned === undefined ? (o.tenantId === B?.tenantId ? B.practitionerId : A.practitionerId) : o.assigned,
      o.archivedAt ?? null,
      o.archivedReason ?? null,
      o.importBatchId ?? null,
      o.autoAssign ?? false,
      o.sex ?? null,
      o.otherPhones ?? [],
      o.otherEmails ?? [],
      o.externalSource ?? null,
      o.externalId ?? null
    );
    return id;
  }

  /** Importado en «Consultorio común» con la marca (lo que deja el commit de IMP-COMMIT sin profesional elegido). */
  const importedCommon = (x: Exec, o: PatientOpts = {}) =>
    insertPatient(x, { importBatchId: batchA, assigned: null, autoAssign: true, ...o });

  let seq = 0;
  async function booking(tx: Tx, o: { patientId: string | null; practitionerId?: string; tenant?: EphemeralTenant }) {
    const t = o.tenant ?? A;
    const b = await tx.booking.create({
      data: {
        tenantId: t.tenantId,
        patientId: o.patientId,
        practitionerId: o.practitionerId ?? t.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: new Date(Date.now() + 7 * 86_400_000 + ++seq * 3_600_000),
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `impm-${randomUUID()}`,
      },
      select: { id: true },
    });
    return b.id;
  }

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }

  type PatientRow = {
    assigned: string | null;
    flag: boolean;
    archivedAt: Date | null;
    reason: string | null;
    updatedAt: Date;
  };
  const patientRow = async (tx: Tx, id: string): Promise<PatientRow> =>
    (
      await tx.$queryRawUnsafe<PatientRow[]>(
        `SELECT "assignedPractitionerId" AS assigned, "autoAssignOnFirstBooking" AS flag, "archivedAt",
                "archivedReason" AS reason, "updatedAt" FROM "Patient" WHERE id = $1`,
        id
      )
    )[0];

  type Audit = { actorId: string | null; entity: string; payload: Record<string, unknown> };
  const autoAssignAudits = (tx: Tx, tenantId: string, patientId: string) =>
    tx.$queryRawUnsafe<Audit[]>(
      `SELECT "actorId", entity, payload FROM "AuditEvent"
        WHERE "tenantId" = $1 AND action = 'patient.import.autoAssign' AND "entityId" = $2 ORDER BY "createdAt"`,
      tenantId,
      patientId
    );

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG1] DNI normalizado
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG1] «30.123.456» y «30123456» chocan en el mismo consultorio; en otro no; sin DNI se repite", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const norm = await tx.$queryRawUnsafe<{ a: string | null; b: string | null; c: string | null; d: string | null; e: string | null }[]>(
          `SELECT patient_dni_norm('30.123.456') AS a, patient_dni_norm(' 30 123-456 ') AS b, patient_dni_norm('ab-12.3') AS c,
                  patient_dni_norm(' .- ') AS d, patient_dni_norm(NULL) AS e`
        );
        await insertPatient(tx, { documentId: "30.123.456" });
        const plain = await attempt(tx, () => insertPatient(tx, { documentId: "30123456" }));
        const spaced = await attempt(tx, () => insertPatient(tx, { documentId: "30 123 456" }));
        await insertPatient(tx, { documentId: "ab-123456" });
        const upper = await attempt(tx, () => insertPatient(tx, { documentId: "AB123456" }));
        // Sin DNI (NULL) o con un DNI que normalizado queda vacío: el índice no los mira.
        await insertPatient(tx, { documentId: null });
        await insertPatient(tx, { documentId: null });
        const emptyNorm = await attempt(tx, () => insertPatient(tx, { documentId: "--" }));
        const emptyNorm2 = await attempt(tx, () => insertPatient(tx, { documentId: ".." }));
        return { norm: norm[0], plain, spaced, upper, emptyNorm, emptyNorm2 };
      });
      expect(out.norm, mode).toEqual({ a: "30123456", b: "30123456", c: "AB123", d: null, e: null });
      for (const k of ["plain", "spaced", "upper"] as const) {
        expect(out[k].code, `${mode} ${k}`).toBe("23505");
        expect(out[k].message, `${mode} ${k}`).toMatch(uniqueOf(mode, KEY.dniNorm));
      }
      expect(out.emptyNorm.code, mode).toBe("OK");
      expect(out.emptyNorm2.code, mode).toBe("OK");
    }
    // Otro consultorio: el mismo DNI no choca (owner y service; la app con el GUC de cada uno).
    const cross = await inTx(db, async (tx) => {
      await insertPatient(tx, { documentId: "30.123.456" });
      return attempt(tx, () => insertPatient(tx, { tenantId: B.tenantId, documentId: "30123456" }));
    });
    expect(cross.code).toBe("OK");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG2] Un archivado libera el índice
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG2] un archivado libera el DNI (normalizado y, desde M35, crudo); restaurarlo con un vivo del mismo DNI choca", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const archived = await insertPatient(tx, { documentId: "27.555.444", archivedAt: new Date() });
        const otherArchived = await attempt(tx, () => insertPatient(tx, { documentId: "27 555 444", archivedAt: new Date() }));
        const live = await attempt(tx, () => insertPatient(tx, { documentId: "27555444" }));
        const restore = await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE "Patient" SET "archivedAt" = NULL WHERE id = $1`, archived)
        );
        // D-IMP-5 (cerrado por BC4 M35): el CRUDO es parcial. El mismo texto exacto ARCHIVADO ya no choca; VIVO choca (con
        // el vivo «27555444»: lo frena el normalizado, que es el índice más viejo).
        const sameRawArchived = await attempt(tx, () => insertPatient(tx, { documentId: "27.555.444", archivedAt: new Date() }));
        const sameRaw = await attempt(tx, () => insertPatient(tx, { documentId: "27.555.444" }));
        // Un texto que normaliza a NULL lo ve solo el crudo parcial: dos vivos chocan ahí, uno archivado no.
        await insertPatient(tx, { documentId: "--" });
        const rawLive = await attempt(tx, () => insertPatient(tx, { documentId: "--" }));
        const rawArchived = await attempt(tx, () => insertPatient(tx, { documentId: "--", archivedAt: new Date() }));
        return { otherArchived, live, restore, sameRawArchived, sameRaw, rawLive, rawArchived };
      });
      expect(out.otherArchived.code, mode).toBe("OK");
      expect(out.live.code, mode).toBe("OK");
      expect(out.restore.code, mode).toBe("23505");
      expect(out.restore.message, mode).toMatch(uniqueOf(mode, KEY.dniNorm));
      expect(out.sameRawArchived.code, mode).toBe("OK");
      expect(out.sameRaw.code, mode).toBe("23505");
      expect(out.sameRaw.message, mode).toMatch(uniqueOf(mode, KEY.dniNorm));
      expect(out.rawLive.code, mode).toBe("23505");
      expect(out.rawLive.message, mode).toMatch(uniqueOf(mode, KEY.dniRaw));
      expect(out.rawArchived.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG3] Email y teléfono repetidos
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG3] email y teléfono repetidos entre fichas del mismo consultorio se aceptan (familias, C-IMP8)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const email = `familia-${uniqueSuffix()}@example.test`;
        const phone = `+54911${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
        await insertPatient(tx, { email, phone });
        const second = await attempt(tx, () => insertPatient(tx, { email, phone }));
        const third = await attempt(tx, () => insertPatient(tx, { email, phone, documentId: `${Math.floor(Math.random() * 1e8)}` }));
        const n = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM "Patient" WHERE "tenantId" = $1 AND email = $2 AND phone = $3`,
          A.tenantId,
          email,
          phone
        );
        return { second, third, n: n[0].n };
      });
      expect(out.second.code, mode).toBe("OK");
      expect(out.third.code, mode).toBe("OK");
      expect(out.n, mode).toBe(3);
    }
    const idx = await indexNames(db, ["Patient"]);
    expect(idx).not.toContain("Patient_tenantId_email_key");
    expect(idx).not.toContain("Patient_tenantId_phone_key");
    expect(idx).toEqual(expect.arrayContaining(["Patient_tenantId_email_idx", "Patient_tenantId_phone_idx"]));
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG4] El trigger asigna al primer turno y audita
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG4] el primer turno de un importado común con la marca lo asigna a ese profesional, apaga la marca y audita", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const pid = await importedCommon(tx);
        const viaUpdate = await importedCommon(tx);
        const archived = await importedCommon(tx, { archivedAt: new Date(), archivedReason: "import_undo" });
        // Archivado A MANO (sin motivo): M33b no lo frena; el trigger de M30 igual no lo asigna (sigue archivado).
        const archivedByHand = await importedCommon(tx, { archivedAt: new Date() });
        await as(tx, mode);
        const before = await patientRow(tx, pid);
        const b1 = await booking(tx, { patientId: pid, practitionerId: p2 });
        const afterFirst = await patientRow(tx, pid);
        // El segundo turno (de otro profesional) no reasigna ni audita de nuevo.
        await booking(tx, { patientId: pid });
        const afterSecond = await patientRow(tx, pid);
        const audits = await autoAssignAudits(tx, A.tenantId, pid);
        // Turno que nace sin paciente (checkout pendiente del turnero) y después lo recibe: UPDATE OF "patientId".
        const b2 = await booking(tx, { patientId: null, practitionerId: p2 });
        const pendingBefore = await patientRow(tx, viaUpdate);
        await tx.$executeRawUnsafe(`UPDATE "Booking" SET "patientId" = $1 WHERE id = $2`, viaUpdate, b2);
        const afterUpdate = await patientRow(tx, viaUpdate);
        const auditsUpdate = await autoAssignAudits(tx, A.tenantId, viaUpdate);
        // Archivado (import deshecho): desde M33b (CZ) el turno ni siquiera entra (P0001 «import-undone» de
        // "Booking_reject_import_undone", que corre BEFORE: el AFTER de M30 no llega a correr); la ficha no cambia.
        const archivedInsert = await attempt(tx, () => booking(tx, { patientId: archived, practitionerId: p2 }));
        const afterArchived = await patientRow(tx, archived);
        const auditsArchived = await autoAssignAudits(tx, A.tenantId, archived);
        // Archivado a mano: el turno entra y el trigger de M30 no lo asigna (la regla «no está archivada» de M30).
        await booking(tx, { patientId: archivedByHand, practitionerId: p2 });
        const afterByHand = await patientRow(tx, archivedByHand);
        const auditsByHand = await autoAssignAudits(tx, A.tenantId, archivedByHand);
        return {
          before,
          b1,
          afterFirst,
          afterSecond,
          audits,
          b2,
          pendingBefore,
          afterUpdate,
          auditsUpdate,
          archivedInsert,
          afterArchived,
          auditsArchived,
          afterByHand,
          auditsByHand,
        };
      });
      expect(out.before, mode).toMatchObject({ assigned: null, flag: true });
      expect(out.afterFirst, mode).toMatchObject({ assigned: p2, flag: false });
      expect(out.afterFirst.updatedAt.getTime(), mode).toBeGreaterThan(out.before.updatedAt.getTime());
      expect(out.afterSecond, mode).toMatchObject({ assigned: p2, flag: false });
      expect(out.afterSecond.updatedAt.getTime(), mode).toBe(out.afterFirst.updatedAt.getTime());
      expect(out.audits, mode).toHaveLength(1);
      expect(out.audits[0], mode).toEqual({
        actorId: null,
        entity: "Patient",
        payload: { bookingId: out.b1, to: p2 },
      });
      expect(out.pendingBefore, mode).toMatchObject({ assigned: null, flag: true });
      expect(out.afterUpdate, mode).toMatchObject({ assigned: p2, flag: false });
      expect(out.auditsUpdate.map((a) => a.payload), mode).toEqual([{ bookingId: out.b2, to: p2 }]);
      // `tx.booking.create` lo tira como PrismaClientUnknownRequestError (`codeOf` da «?»): el SQLSTATE va en el mensaje.
      expect(out.archivedInsert.message, mode).toMatch(/code: "P0001", message: "import-undone"/);
      expect(out.afterArchived, mode).toMatchObject({ assigned: null, flag: true, reason: "import_undo" });
      expect(out.auditsArchived, mode).toEqual([]);
      expect(out.afterByHand, mode).toMatchObject({ assigned: null, flag: true, reason: null });
      expect(out.auditsByHand, mode).toEqual([]);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG5] Un común sin la marca (CF2) no se toca
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG5] un paciente común sin la marca (lo dejó común el consultorio, CF2) sigue común y sin audit", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const common = await insertPatient(tx, { assigned: null });
        // Importado que el consultorio asignó a un profesional al importar: la marca nunca se prendió.
        const importedAssigned = await insertPatient(tx, { importBatchId: batchA, assigned: A.practitionerId });
        await as(tx, mode);
        const before = await patientRow(tx, common);
        await booking(tx, { patientId: common, practitionerId: p2 });
        await booking(tx, { patientId: importedAssigned, practitionerId: p2 });
        return {
          before,
          after: await patientRow(tx, common),
          importedAfter: await patientRow(tx, importedAssigned),
          audits: [...(await autoAssignAudits(tx, A.tenantId, common)), ...(await autoAssignAudits(tx, A.tenantId, importedAssigned))],
        };
      });
      expect(out.after, mode).toEqual(out.before);
      expect(out.after, mode).toMatchObject({ assigned: null, flag: false });
      expect(out.importedAfter, mode).toMatchObject({ assigned: A.practitionerId, flag: false });
      expect(out.audits, mode).toEqual([]);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG6] Reasignar apaga la marca
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG6] reasignar a mano apaga la marca y no vuelve al dejarlo común; la marca con asignado o sin lote no entra", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const pid = await importedCommon(tx);
        const archivable = await importedCommon(tx);
        await as(tx, mode);
        await tx.$executeRawUnsafe(`UPDATE "Patient" SET "assignedPractitionerId" = $1 WHERE id = $2`, p2, pid);
        const reassigned = await patientRow(tx, pid);
        await tx.$executeRawUnsafe(`UPDATE "Patient" SET "assignedPractitionerId" = NULL WHERE id = $1`, pid);
        const backToCommon = await patientRow(tx, pid);
        // El turno siguiente ya no lo asigna: la marca se apagó con la reasignación.
        await booking(tx, { patientId: pid, practitionerId: A.practitionerId });
        const afterBooking = await patientRow(tx, pid);
        // Archivar (deshacer) no toca la marca: la reasignación es lo único que la apaga.
        await tx.$executeRawUnsafe(
          `UPDATE "Patient" SET "archivedAt" = now() AT TIME ZONE 'UTC', "archivedReason" = 'import_undo' WHERE id = $1`,
          archivable
        );
        const archived = await patientRow(tx, archivable);
        // Asignar sin tocar la columna de la marca la apaga igual (el BEFORE UPDATE corre antes del CHECK).
        const flagWithAssigned = await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE "Patient" SET "autoAssignOnFirstBooking" = true WHERE id = $1`, pid)
        );
        const flagWithoutBatch = await attempt(tx, () => insertPatient(tx, { assigned: null, autoAssign: true }));
        const flagAssigned = await attempt(tx, () =>
          insertPatient(tx, { importBatchId: batchA, assigned: A.practitionerId, autoAssign: true })
        );
        return { reassigned, backToCommon, afterBooking, archived, flagWithAssigned, flagWithoutBatch, flagAssigned };
      });
      expect(out.reassigned, mode).toMatchObject({ assigned: p2, flag: false });
      expect(out.backToCommon, mode).toMatchObject({ assigned: null, flag: false });
      expect(out.afterBooking, mode).toMatchObject({ assigned: null, flag: false });
      expect(out.archived, mode).toMatchObject({ assigned: null, flag: true, reason: "import_undo" });
      // Ya común sin la marca: prenderla a mano es válido para la base (lote + sin asignado); lo que no entra es con asignado.
      expect(out.flagWithAssigned.code, mode).toBe("OK");
      for (const k of ["flagWithoutBatch", "flagAssigned"] as const) {
        expect(out[k].code, `${mode} ${k}`).toBe("23514");
        expect(out[k].message, `${mode} ${k}`).toContain("Patient_autoassign_check");
      }
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG7] Restaurar limpia el motivo
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG7] restaurar limpia el motivo «import_undo» sin romper el CHECK; motivo sin archivar o fuera de lista no entra", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const pid = await insertPatient(tx, { importBatchId: batchA, archivedAt: new Date(), archivedReason: "import_undo" });
        await as(tx, mode);
        const restore = await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "Patient" SET "archivedAt" = NULL WHERE id = $1`, pid));
        const restored = await patientRow(tx, pid);
        const reasonLive = await attempt(tx, () =>
          tx.$executeRawUnsafe(`UPDATE "Patient" SET "archivedReason" = 'import_undo' WHERE id = $1`, pid)
        );
        const otherReason = await attempt(tx, () =>
          insertPatient(tx, { archivedAt: new Date(), archivedReason: "manual" })
        );
        const reasonNoArchive = await attempt(tx, () => insertPatient(tx, { archivedReason: "import_undo" }));
        // Archivar a mano sin motivo sigue valiendo (el motivo es solo del deshacer, por ahora).
        const plainArchive = await attempt(tx, () => insertPatient(tx, { archivedAt: new Date() }));
        return { restore, restored, reasonLive, otherReason, reasonNoArchive, plainArchive };
      });
      expect(out.restore.code, mode).toBe("OK");
      expect(out.restored, mode).toMatchObject({ archivedAt: null, reason: null });
      for (const k of ["reasonLive", "otherReason", "reasonNoArchive"] as const) {
        expect(out[k].code, `${mode} ${k}`).toBe("23514");
        expect(out[k].message, `${mode} ${k}`).toContain("Patient_archivedReason_check");
      }
      expect(out.plainArchive.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG8] RLS de las 2 tablas
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG8] kinesoft_app: otro consultorio no ve, no modifica ni inserta lotes ni filas; sin GUC nada; service ve todo", async () => {
    const out = await inTx(db, async (tx) => {
      const row = await insertRow(tx, { tenantId: A.tenantId, batchId: batchA });
      const count = async (table: string, id: string) =>
        (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE id = $1`, id))[0].n;
      const both = async () => ({ batch: await count("PatientImportBatch", batchA), row: await count("PatientImportRow", row) });
      await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
      const service = await both();
      await tx.$executeRawUnsafe(`RESET ROLE`);
      await asApp(tx, A.tenantId);
      const own = await both();
      const ownUpdate = await tx.$executeRawUnsafe(`UPDATE "PatientImportRow" SET status = 'SKIPPED' WHERE id = $1`, row);
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${B.tenantId}, true)`;
      const other = await both();
      const updBatch = await tx.$executeRawUnsafe(`UPDATE "PatientImportBatch" SET status = 'DISCARDED' WHERE id = $1`, batchA);
      const updRow = await tx.$executeRawUnsafe(`UPDATE "PatientImportRow" SET status = 'APPLIED' WHERE id = $1`, row);
      const delRow = await tx.$executeRawUnsafe(`DELETE FROM "PatientImportRow" WHERE id = $1`, row);
      const insBatch = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId }));
      const insRow = await attempt(tx, () => insertRow(tx, { tenantId: A.tenantId, batchId: batchA, rowNumber: 2 }));
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', '', true)`;
      const none = await both();
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${A.tenantId}, true)`;
      const state = await tx.$queryRawUnsafe<{ b: string; r: string }[]>(
        `SELECT (SELECT status FROM "PatientImportBatch" WHERE id = $1) AS b, (SELECT status FROM "PatientImportRow" WHERE id = $2) AS r`,
        batchA,
        row
      );
      return { service, own, ownUpdate, other, updBatch, updRow, delRow, insBatch, insRow, none, state: state[0] };
    });
    expect(out.service).toEqual({ batch: 1, row: 1 });
    expect(out.own).toEqual({ batch: 1, row: 1 });
    expect(out.ownUpdate).toBe(1);
    expect(out.other).toEqual({ batch: 0, row: 0 });
    expect([out.updBatch, out.updRow, out.delRow]).toEqual([0, 0, 0]);
    expect(out.insBatch.code).toBe("42501");
    expect(out.insRow.code).toBe("42501");
    expect(out.none).toEqual({ batch: 0, row: 0 });
    expect(out.state).toEqual({ b: "COMMITTED", r: "SKIPPED" });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG9] FKs compuestas por consultorio
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG9] fila, paciente y profesional asignado del lote son del mismo consultorio; RESTRICT y CASCADE del lote", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const ownBatch = await insertBatch(tx, { tenantId: A.tenantId, assign: p2 });
        const withPatient = await insertBatch(tx, { tenantId: A.tenantId });
        await insertPatient(tx, { importBatchId: withPatient });
        const withRows = await insertBatch(tx, { tenantId: A.tenantId, rowCount: 2 });
        await insertRow(tx, { tenantId: A.tenantId, batchId: withRows, rowNumber: 1 });
        await insertRow(tx, { tenantId: A.tenantId, batchId: withRows, rowNumber: 2 });
        await as(tx, mode);
        const rowOtherTenant = await attempt(tx, () => insertRow(tx, { tenantId: A.tenantId, batchId: batchB }));
        const patientOtherBatch = await attempt(tx, () => insertPatient(tx, { importBatchId: batchB }));
        const assignOtherTenant = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, assign: pB }));
        const deleteWithPatient = await attempt(tx, () =>
          tx.$executeRawUnsafe(`DELETE FROM "PatientImportBatch" WHERE id = $1`, withPatient)
        );
        const deleteWithRows = await attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "PatientImportBatch" WHERE id = $1`, withRows));
        const rowsLeft = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM "PatientImportRow" WHERE "batchId" = $1`,
          withRows
        );
        return { ownBatch, rowOtherTenant, patientOtherBatch, assignOtherTenant, deleteWithPatient, deleteWithRows, rowsLeft: rowsLeft[0].n };
      });
      expect(out.ownBatch, mode).toMatch(/^impm-b-/);
      expect(out.rowOtherTenant.code, mode).toBe("23503");
      expect(out.rowOtherTenant.message, mode).toContain("PatientImportRow_batch_fkey");
      expect(out.patientOtherBatch.code, mode).toBe("23503");
      expect(out.patientOtherBatch.message, mode).toContain("Patient_importBatch_fkey");
      expect(out.assignOtherTenant.code, mode).toBe("23503");
      expect(out.assignOtherTenant.message, mode).toContain("PatientImportBatch_assign_fkey");
      expect(out.deleteWithPatient.code, mode).toBe("23503");
      expect(out.deleteWithPatient.message, mode).toContain("Patient_importBatch_fkey");
      expect(out.deleteWithRows.code, mode).toBe("OK");
      expect(out.rowsLeft, mode).toBe(0);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG10] CHECKs y únicos
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG10] CHECKs de Patient y de las 2 tablas; un lote abierto por consultorio; externalId único con archivados", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const r: Record<string, { code: string; message: string }> = {};
        const six = ["1", "2", "3", "4", "5", "6"];
        r.sexOk = await attempt(tx, () => insertPatient(tx, { sex: "UNDISCLOSED" }));
        r.sexBad = await attempt(tx, () => insertPatient(tx, { sex: "F" }));
        r.fivePhones = await attempt(tx, () => insertPatient(tx, { otherPhones: six.slice(0, 5), otherEmails: six.slice(0, 5) }));
        r.sixPhones = await attempt(tx, () => insertPatient(tx, { otherPhones: six }));
        r.sixEmails = await attempt(tx, () => insertPatient(tx, { otherEmails: six }));
        r.extHalf = await attempt(tx, () => insertPatient(tx, { externalSource: "drapp" }));
        r.extHalf2 = await attempt(tx, () => insertPatient(tx, { externalId: "x-1" }));
        r.extSource = await attempt(tx, () => insertPatient(tx, { externalSource: "excel", externalId: "x-1" }));
        const ext = `drapp-${uniqueSuffix()}`;
        r.extOk = await attempt(tx, () => insertPatient(tx, { externalSource: "drapp", externalId: ext, archivedAt: new Date() }));
        r.extDupArchived = await attempt(tx, () => insertPatient(tx, { externalSource: "drapp", externalId: ext }));
        r.extOtherSource = await attempt(tx, () => insertPatient(tx, { externalSource: "csv", externalId: ext }));
        // Lote
        r.batchStatus = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, status: "OPEN" }));
        r.batchSource = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, source: "excel" }));
        r.batchKind = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, fileKind: "xls" }));
        r.batchZero = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, rowCount: 0 }));
        r.batchMax = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, rowCount: 10_000 }));
        r.batchOver = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, rowCount: 10_001 }));
        // Un solo lote abierto (DRAFT, COMMITTING o UNDOING) por consultorio.
        const draft = await insertBatch(tx, { tenantId: A.tenantId, status: "DRAFT" });
        r.secondDraft = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, status: "DRAFT" }));
        r.undoingWhileDraft = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, status: "UNDOING" }));
        r.closedWhileDraft = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, status: "UNDONE" }));
        await tx.$executeRawUnsafe(`UPDATE "PatientImportBatch" SET status = 'COMMITTED' WHERE id = $1`, draft);
        r.draftAfterCommit = await attempt(tx, () => insertBatch(tx, { tenantId: A.tenantId, status: "COMMITTING" }));
        // Filas
        r.rowKind = await attempt(tx, () => insertRow(tx, { tenantId: A.tenantId, batchId: batchA, kind: "DUPLICATE" }));
        r.rowDecision = await attempt(tx, () => insertRow(tx, { tenantId: A.tenantId, batchId: batchA, decision: "MERGE" }));
        r.rowStatus = await attempt(tx, () => insertRow(tx, { tenantId: A.tenantId, batchId: batchA, status: "DONE" }));
        r.rowOk = await attempt(tx, () =>
          insertRow(tx, { tenantId: A.tenantId, batchId: batchA, rowNumber: 7, kind: "CONFLICT", decision: "NO_DNI", status: "NEEDS_REVIEW" })
        );
        r.rowDup = await attempt(tx, () => insertRow(tx, { tenantId: A.tenantId, batchId: batchA, rowNumber: 7 }));
        return r;
      });
      const ok = ["sexOk", "fivePhones", "extOk", "extOtherSource", "batchMax", "closedWhileDraft", "draftAfterCommit", "rowOk"];
      for (const k of ok) expect(out[k].code, `${mode} ${k}: ${out[k].message}`).toBe("OK");
      const checks: Record<string, string> = {
        sexBad: "Patient_sex_check",
        sixPhones: "Patient_other_contacts_check",
        sixEmails: "Patient_other_contacts_check",
        extHalf: "Patient_external_check",
        extHalf2: "Patient_external_check",
        extSource: "Patient_external_check",
        batchStatus: "PatientImportBatch_status_check",
        batchSource: "PatientImportBatch_source_check",
        batchKind: "PatientImportBatch_fileKind_check",
        batchZero: "PatientImportBatch_rowCount_check",
        batchOver: "PatientImportBatch_rowCount_check",
        rowKind: "PatientImportRow_kind_check",
        rowDecision: "PatientImportRow_decision_check",
        rowStatus: "PatientImportRow_status_check",
      };
      for (const [k, con] of Object.entries(checks)) {
        expect(out[k].code, `${mode} ${k}`).toBe("23514");
        expect(out[k].message, `${mode} ${k}`).toContain(con);
      }
      const uniques: Record<string, RegExp> = {
        extDupArchived: KEY.external,
        secondDraft: KEY.openBatch,
        undoingWhileDraft: KEY.openBatch,
        rowDup: KEY.batchRow,
      };
      for (const [k, con] of Object.entries(uniques)) {
        expect(out[k].code, `${mode} ${k}`).toBe("23505");
        expect(out[k].message, `${mode} ${k}`).toMatch(uniqueOf(mode, con));
      }
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG11] Objetos con su definición exacta
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG11] columnas, CHECKs, FKs, índices, funciones, triggers y RLS con su definición exacta", async () => {
    expect(await columns(db, "Patient", M30_PATIENT_COLUMNS)).toEqual({
      sex: "text YES",
      otherPhones: "_text NO '{}'::text[]",
      otherEmails: "_text NO '{}'::text[]",
      importBatchId: "text YES",
      externalSource: "text YES",
      externalId: "text YES",
      autoAssignOnFirstBooking: "bool NO false",
      archivedReason: "text YES",
    });
    // DEFAULT constante en una tabla existente = solo catálogo (atthasmissing): Patient no se reescribió.
    const miss = await db.$queryRaw<{ a: string; m: boolean }[]>`
      SELECT attname AS a, atthasmissing AS m FROM pg_attribute
       WHERE attrelid = to_regclass('public."Patient"') AND attname IN ('otherPhones', 'otherEmails', 'autoAssignOnFirstBooking')
       ORDER BY 1`;
    expect(miss.map((x) => x.m)).toEqual([true, true, true]);
    expect(await columns(db, "PatientImportBatch")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      status: "text NO 'DRAFT'::text",
      source: "text NO",
      fileKind: "text NO",
      fileName: "text YES",
      fileSha256: "text NO",
      rowCount: "int4 NO",
      mapping: "jsonb NO '{}'::jsonb",
      insurerMap: "jsonb NO '{}'::jsonb",
      counts: "jsonb NO '{}'::jsonb",
      assignPractitionerId: "text YES",
      version: "int4 NO 0",
      createdById: "text NO",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      updatedAt: "timestamp NO",
      committedAt: "timestamp YES",
      committedById: "text YES",
      undoUntil: "timestamp YES",
      undoneAt: "timestamp YES",
      undoneById: "text YES",
      purgeAfter: "timestamp NO",
      purgedAt: "timestamp YES",
    });
    expect(await columns(db, "PatientImportRow")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      batchId: "text NO",
      rowNumber: "int4 NO",
      unitKey: "text NO",
      externalId: "text YES",
      source: "jsonb YES",
      data: "jsonb YES",
      kind: "text NO",
      conflict: "text YES",
      matchPatientId: "text YES",
      plannedPatientId: "text NO",
      decision: "text YES",
      decidedById: "text YES",
      decidedAt: "timestamp YES",
      fillFields: "_text NO '{}'::text[]",
      warnings: "_text NO '{}'::text[]",
      keptReasons: "_text NO '{}'::text[]",
      status: "text NO 'PENDING'::text",
      resultPatientId: "text YES",
      appliedAt: "timestamp YES",
    });
    const prec = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('PatientImportBatch', 'PatientImportRow') AND data_type LIKE 'timestamp%'
         AND datetime_precision <> 3`;
    expect(prec[0].n).toBe(0);

    const checks = await constraintDefs(db, ["Patient", "PatientImportBatch", "PatientImportRow"], "c");
    expect(checks.Patient_sex_check).toBe(
      `CHECK ((sex = ANY (ARRAY['FEMALE'::text, 'MALE'::text, 'X'::text, 'UNDISCLOSED'::text])))`
    );
    expect(checks.Patient_other_contacts_check).toBe(
      `CHECK (((cardinality("otherPhones") <= 5) AND (cardinality("otherEmails") <= 5)))`
    );
    expect(checks.Patient_external_check).toBe(
      `CHECK (((("externalSource" IS NULL) = ("externalId" IS NULL)) AND (("externalSource" IS NULL) OR ` +
        `("externalSource" = ANY (ARRAY['drapp'::text, 'csv'::text])))))`
    );
    expect(checks.Patient_autoassign_check).toBe(
      `CHECK (((NOT "autoAssignOnFirstBooking") OR (("importBatchId" IS NOT NULL) AND ("assignedPractitionerId" IS NULL))))`
    );
    expect(checks.Patient_archivedReason_check).toBe(
      `CHECK ((("archivedReason" IS NULL) OR (("archivedAt" IS NOT NULL) AND ("archivedReason" = 'import_undo'::text))))`
    );
    const tableChecks = Object.keys(checks).filter((k) => k.startsWith("PatientImport")).sort();
    expect(tableChecks).toEqual([
      "PatientImportBatch_fileKind_check",
      "PatientImportBatch_rowCount_check",
      "PatientImportBatch_source_check",
      "PatientImportBatch_status_check",
      "PatientImportRow_decision_check",
      "PatientImportRow_kind_check",
      "PatientImportRow_status_check",
    ]);
    expect(checks.PatientImportBatch_rowCount_check).toBe(`CHECK ((("rowCount" >= 1) AND ("rowCount" <= 10000)))`);

    const fks = await constraintDefs(db, ["Patient", "PatientImportBatch", "PatientImportRow"], "f");
    expect(fks.Patient_importBatch_fkey).toBe(
      `FOREIGN KEY ("importBatchId", "tenantId") REFERENCES "PatientImportBatch"(id, "tenantId") ON DELETE RESTRICT`
    );
    expect(Object.fromEntries(Object.entries(fks).filter(([k]) => k.startsWith("PatientImport")))).toEqual({
      PatientImportBatch_assign_fkey:
        `FOREIGN KEY ("assignPractitionerId", "tenantId") REFERENCES "Practitioner"(id, "tenantId") ON DELETE RESTRICT`,
      PatientImportBatch_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
      PatientImportRow_batch_fkey:
        `FOREIGN KEY ("batchId", "tenantId") REFERENCES "PatientImportBatch"(id, "tenantId") ON DELETE CASCADE`,
    });

    const partial = await partialIndexes(db, ["Patient", "PatientImportBatch"]);
    expect(partial.Patient_tenantId_documentIdNorm_key).toBe(
      `("tenantId", patient_dni_norm("documentId")) WHERE ("archivedAt" IS NULL)`
    );
    expect(partial.Patient_tenantId_documentId_live_key).toBe(`("tenantId", "documentId") WHERE ("archivedAt" IS NULL)`);
    expect(partial.Patient_tenantId_external_key).toBe(`("tenantId", "externalSource", "externalId") WHERE ("externalId" IS NOT NULL)`);
    expect(partial.Patient_tenantId_importBatchId_idx).toBe(`("tenantId", "importBatchId") WHERE ("importBatchId" IS NOT NULL)`);
    expect(partial.Patient_tenantId_missingDni_idx).toBe(`("tenantId") WHERE (("documentId" IS NULL) AND ("archivedAt" IS NULL))`);
    expect(partial.PatientImportBatch_open_key).toBe(
      `("tenantId") WHERE (status = ANY (ARRAY['DRAFT'::text, 'COMMITTING'::text, 'UNDOING'::text]))`
    );
    const uniq = await db.$queryRaw<{ n: string; u: boolean }[]>`
      SELECT c.relname AS n, i.indisunique AS u FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname IN ('Patient_tenantId_documentIdNorm_key', 'Patient_tenantId_external_key', 'PatientImportBatch_open_key',
                           'PatientImportBatch_id_tenantId_key', 'PatientImportRow_batch_row_key', 'Patient_tenantId_email_idx',
                           'Patient_tenantId_phone_idx', 'Patient_tenantId_documentId_key', 'Patient_tenantId_documentId_live_key')
       ORDER BY 1`;
    expect(Object.fromEntries(uniq.map((x) => [x.n, x.u]))).toEqual({
      PatientImportBatch_id_tenantId_key: true,
      PatientImportBatch_open_key: true,
      PatientImportRow_batch_row_key: true,
      Patient_tenantId_documentIdNorm_key: true,
      // BC4 M35 (D-IMP-5): el crudo total no existe más; su reemplazo es el parcial de vivos.
      Patient_tenantId_documentId_live_key: true,
      Patient_tenantId_email_idx: false,
      Patient_tenantId_external_key: true,
      Patient_tenantId_phone_idx: false,
    });
    expect(await indexNames(db, ["PatientImportBatch", "PatientImportRow"])).toEqual([
      "PatientImportBatch_id_tenantId_key",
      "PatientImportBatch_open_key",
      "PatientImportBatch_pkey",
      // CZ M33b (REP-PERF-1): el índice por (lote, paciente resultante) del deshacer y del reporte.
      "PatientImportRow_batchId_resultPatientId_idx",
      "PatientImportRow_batch_row_key",
      "PatientImportRow_batch_status_idx",
      "PatientImportRow_pkey",
    ]);

    const procs = await db.$queryRaw<{ n: string; vol: string; secdef: boolean; cfg: string | null; lang: string }[]>`
      SELECT p.proname AS n, p.provolatile::text AS vol, p.prosecdef AS secdef, array_to_string(p.proconfig, ';') AS cfg,
             l.lanname AS lang
        FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('patient_dni_norm', 'patient_import_guard', 'booking_import_autoassign') ORDER BY 1`;
    expect(procs).toEqual([
      { n: "booking_import_autoassign", vol: "v", secdef: false, cfg: "search_path=pg_catalog, public", lang: "plpgsql" },
      { n: "patient_dni_norm", vol: "i", secdef: false, cfg: null, lang: "sql" },
      { n: "patient_import_guard", vol: "v", secdef: false, cfg: "search_path=pg_catalog, public", lang: "plpgsql" },
    ]);
    const trg = await db.$queryRaw<{ n: string; def: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def FROM pg_trigger
       WHERE tgrelid IN (to_regclass('public."Patient"'), to_regclass('public."Booking"')) AND NOT tgisinternal
         AND tgname IN ('Patient_import_guard', 'Booking_import_autoassign') AND tgenabled <> 'D' ORDER BY 1`;
    expect(trg).toEqual([
      {
        n: "Booking_import_autoassign",
        def:
          `CREATE TRIGGER "Booking_import_autoassign" AFTER INSERT OR UPDATE OF "patientId" ON public."Booking" FOR EACH ROW ` +
          `WHEN ((new."patientId" IS NOT NULL)) EXECUTE FUNCTION booking_import_autoassign()`,
      },
      {
        n: "Patient_import_guard",
        def:
          `CREATE TRIGGER "Patient_import_guard" BEFORE UPDATE OF "assignedPractitionerId", "archivedAt" ON public."Patient" ` +
          `FOR EACH ROW EXECUTE FUNCTION patient_import_guard()`,
      },
    ]);

    const { rel, pol, grants } = await rlsState(db, ["PatientImportBatch", "PatientImportRow"]);
    expect(rel).toEqual([
      { relname: "PatientImportBatch", rls: true, force: true },
      { relname: "PatientImportRow", rls: true, force: true },
    ]);
    expect(pol).toEqual([
      { tablename: "PatientImportBatch", policyname: "PatientImportBatch_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
      { tablename: "PatientImportRow", policyname: "PatientImportRow_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
    ]);
    expect(grants).toEqual([]);
    // Las tablas nuevas las heredan los 2 roles por DEFAULT PRIVILEGES (sin GRANT en la migración).
    const priv = await db.$queryRaw<{ r: string; t: string; ok: boolean }[]>`
      SELECT r.rolname AS r, t, has_table_privilege(r.oid, to_regclass('public.' || quote_ident(t)), 'SELECT,INSERT,UPDATE,DELETE') AS ok
        FROM pg_roles r CROSS JOIN unnest(ARRAY['PatientImportBatch', 'PatientImportRow']) AS t
       WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1, 2`;
    for (const x of priv) expect(x.ok, `${x.r} ${x.t}`).toBe(true);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [IMP-MIG12] Precheck de prod (--pre / --post de M30)
  // ═══════════════════════════════════════════════════════════════════
  it("[IMP-MIG12] --post de M30 en PASS; --pre forzado corre su SQL; dniDuplicates encuentra un grupo forzado", async () => {
    const opts = { db, migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const post = await runProdPrecheck({ ...opts, mode: "post" });
    const m30 = post.rows.filter((r) => r.group === "M30");
    expect(m30.map((r) => r.id).sort()).toEqual([
      "post.M30.checks",
      "post.M30.columns",
      "post.M30.droppedKeys",
      "post.M30.fks",
      "post.M30.functions",
      "post.M30.indexes",
      "post.M30.objects",
      "post.M30.rls",
      "post.M30.rows",
      "post.M30.triggers",
    ]);
    for (const r of m30) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");

    const pre = await runProdPrecheck({ ...opts, mode: "pre" });
    // En el Docker M30 ya está aplicada: «ya aplicada» y sus prechecks SKIP.
    expect(pre.rows.find((r) => r.id === "pre.state.M30")?.status).toBe("WARN");
    const pre30 = pre.rows.filter((r) => r.group === "M30" && r.id !== "pre.state.M30");
    expect(pre30.map((r) => r.id)).toEqual([
      "pre.M30.absent",
      "pre.M30.lastMigration",
      "pre.M30.targets",
      "pre.M30.contactKeys",
      "pre.M30.dniDuplicates",
    ]);
    for (const r of pre30) expect(r.status, r.id).toBe("SKIP");

    const forced = await runProdPrecheck({ ...opts, mode: "pre", evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const byId = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(byId["pre.M30.absent"].status).toBe("FAIL");
    for (const o of ["tabla PatientImportBatch", "tabla PatientImportRow", "columna Patient.importBatchId", "función patient_dni_norm"]) {
      expect(byId["pre.M30.absent"].detail).toContain(o);
    }
    expect(byId["pre.M30.targets"]).toMatchObject({ status: "PASS" });
    // Los 2 únicos ya no existen en el Docker (en prod, antes del deploy, tienen que estar: el DROP no lleva IF EXISTS).
    expect(byId["pre.M30.contactKeys"].status).toBe("FAIL");
    expect(byId["pre.M30.contactKeys"].detail).toContain("Patient_tenantId_email_key");
    expect(byId["pre.M30.dniDuplicates"]).toMatchObject({ status: "PASS", detail: "0 grupos: el único normalizado se puede crear" });

    // Un grupo de DNI repetido (normalizado) entre vivos: FAIL con ids de consultorio y conteos, sin el DNI (PHI).
    const v = await inTx(db, async (tx) => {
      await tx.$executeRawUnsafe(`DROP INDEX "Patient_tenantId_documentIdNorm_key"`);
      await insertPatient(tx, { documentId: "20.111.222" });
      await insertPatient(tx, { documentId: "20111222" });
      return m30DniDuplicatesCheck(tx);
    });
    expect(v.status).toBe("FAIL");
    expect(v.detail).toContain(A.tenantId);
    expect(v.detail).not.toContain("20111222");
    expect(v.detail).not.toContain("20.111.222");
  });
});

/**
 * M40 `20261122120000_cf6d_nota_consultorio` · tanda CF6d, ola W0, sesión QF-MIG (22-nov). Contrato: §37.9 «Anexo D» del
 * plan (D.1 SQL LITERAL, D.2 gates, D.5 tests) y `wip-20/cf6d-design.md` §1-§2. ADR-055 («Nota del consultorio»); enmienda
 * ADR-047 (C-IMP5).
 * Aditiva: `Patient.officeNote` / `officeNoteUpdatedAt` / `officeNoteUpdatedByUserId` (sin FK) y `PatientImportRow.note`, 4
 * columnas NULL sin DEFAULT (solo catálogo: ninguna tabla se reescribe), 3 CHECK y el índice PARCIAL
 * `PatientImportRow_tenantId_resultPatientId_applied_idx` («¿a este paciente ya lo importó un lote confirmado?»).
 *
 * Qué se prueba (molde cf6-ejp-mig / cf6-sup-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada
 * caso de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS
 * aplicado— y como `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE (salvo el cliente generado
 * en [CF6D-MIG2]).
 *   [CF6D-MIG1] El archivo: aditivo (fuera de los comentarios: sin DROP, UPDATE, DELETE, CREATE OR REPLACE, TABLE, TRIGGER,
 *               FUNCTION, POLICY, GRANT, SET NOT NULL, NOT VALID, REFERENCES, UNIQUE ni CONCURRENTLY), BEGIN + lock_timeout +
 *               COMMIT, el bloque de D.1 LITERAL (PatientImportRow primero, Patient al final), posterior a M39, ÚLTIMA de
 *               PENDING con su sha256 (= `_prisma_migrations.checksum` del Docker) y las 4 de CF6 intactas.
 *   [CF6D-MIG2] Objetos exactos: las 4 columnas (timestamp(3)), los 3 CHECK convalidados con su definición, el parcial con
 *               su WHERE (válido, no único), 0 FK / únicos sobre las columnas nuevas, `schema.prisma` y el cliente generado;
 *               y SIN reescritura: se deshace M40 en una tx con ROLLBACK, se re-corre el DDL literal y ni Patient ni
 *               PatientImportRow cambian de relfilenode ni sus filas de xmin.
 *   [CF6D-MIG3] Cada CHECK rechaza '', '  ', '\n', '\t \n' y 2001 caracteres (23514), y el sello incoherente (nota sin
 *               sello, fecha sin autor, autor sin fecha), en los 3 roles; pasan 2000 code points (emoji incluidos), NULL y
 *               «borrada por» (nota NULL con sello).
 *   [CF6D-MIG4] EXPLAIN de la consulta «último APPLIED de un paciente en lotes COMMITTED» (la LATERAL de C-QF-IMP1) usa el
 *               índice nuevo; sin `status = 'APPLIED'` no lo puede usar (es parcial).
 *   [CF6D-MIG5] `--post`: `post.M40.*` en PASS con su detalle, y `post.M30.columns` / `post.M30.checks` ACUMULADOS (22
 *               columnas, +1 CHECK); cada uno cae con su rotura en ROLLBACK, y sin la acumulación (m40Applied = false) el
 *               `--post` daría FAIL; un índice no único a mano sobre las columnas nuevas (columna, expresión o WHERE) hace
 *               caer `post.M40.columns` (W0-REV-1).
 *   [CF6D-MIG6] `--pre`: M40 «ya aplicada» y sus 5 gates en SKIP; forzado no tira y absent / lastMigration caen; con M40
 *               DESHECHA en ROLLBACK absent / targets dan PASS (targets cae con una columna de más o un tipo cambiado) y los
 *               acumulados de M30 sin M40 (m40Applied = false) dan PASS (W0-REV-2);
 *               `activity` da WARN (nunca FAIL) con un lote COMMITTING, UNDOING o un DRAFT reciente y PASS con un DRAFT viejo;
 *               `info` cuenta con fixtures; solo números; `pre.activity.locks` mira PatientImportRow justo después de Patient.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attempt, asApp, inTx } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  M40_CHECK_DEFS,
  M40_COLUMN_SHAPE,
  M40_INDEX_DEFS,
  m30ChecksCheck,
  m30ColumnsCheck,
  m30TableColumnShape,
  m40AbsentCheck,
  m40ActivityCheck,
  m40ActivityCounts,
  m40ChecksCheck,
  m40ColumnsCheck,
  m40IndexCheck,
  m40Info,
  m40InfoCheck,
  m40RowsCheck,
  m40TargetsCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M40_NAME = "20261122120000_cf6d_nota_consultorio";
const M39_NAME = "20261121120000_cf6_supresion";
/** Las 4 de CF6 (CF6a W0a/W0b, CF6b W0, CF6c W0): M40 no las edita. */
const CF6_PENDING = [
  { key: "M36", name: "20261118120000_cf6_guardas", sha256: "0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d" },
  { key: "M37", name: "20261119120000_cf6_ejercicios_autor", sha256: "0ca37a6c0abbdbe94f115b13859b2d69d2a06d8135a9b51c472051129449edb0" },
  { key: "M38", name: "20261120120000_cf6_plan_sena_multa", sha256: "ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95" },
  { key: "M39", name: M39_NAME, sha256: "dbc3e3c74c1339251137960ddaea8001c939ad290463aa4532f1d57a3180fa86" },
];
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");
const PRECHECK = { db: undefined as unknown as PrismaClient, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;

// ─── D.1 LITERAL (las 3 sentencias que [CF6D-MIG2] re-corre en ROLLBACK) ──────────────────────────────────────────────
const M40_ROW_ALTER =
  `ALTER TABLE "PatientImportRow"\n` +
  `  ADD COLUMN "note" TEXT,\n` +
  `  ADD CONSTRAINT "PatientImportRow_note_check"\n` +
  `    CHECK ("note" IS NULL OR (char_length("note") <= 2000 AND "note" ~ '\\S'));`;
const M40_INDEX =
  `CREATE INDEX "PatientImportRow_tenantId_resultPatientId_applied_idx"\n` +
  `  ON "PatientImportRow"("tenantId", "resultPatientId")\n` +
  `  WHERE "resultPatientId" IS NOT NULL AND "status" = 'APPLIED';`;
const M40_PATIENT_ALTER =
  `ALTER TABLE "Patient"\n` +
  `  ADD COLUMN "officeNote" TEXT,\n` +
  `  ADD COLUMN "officeNoteUpdatedAt" TIMESTAMP(3),\n` +
  `  ADD COLUMN "officeNoteUpdatedByUserId" TEXT,\n` +
  `  ADD CONSTRAINT "Patient_officeNote_check"\n` +
  `    CHECK ("officeNote" IS NULL OR (char_length("officeNote") <= 2000 AND "officeNote" ~ '\\S')),\n` +
  `  ADD CONSTRAINT "Patient_officeNote_stamp_check"\n` +
  `    CHECK (("officeNoteUpdatedAt" IS NULL) = ("officeNoteUpdatedByUserId" IS NULL)\n` +
  `       AND ("officeNote" IS NULL OR "officeNoteUpdatedAt" IS NOT NULL));`;
/** D.1, del BEGIN al COMMIT, LITERAL. */
const M40_BODY =
  `BEGIN;\nSET LOCAL lock_timeout = '5s';\n\n${M40_ROW_ALTER}\n` +
  `-- PARCIAL (NO borrar): solo filas aplicadas, con su paciente resultante.\n${M40_INDEX}\n\n` +
  `-- Patient al final: su ACCESS EXCLUSIVE dura lo mínimo.\n${M40_PATIENT_ALTER}\n\nCOMMIT;\n`;
/** Deshace M40 dentro de una tx con ROLLBACK (los CHECK se van con sus columnas). */
const UNDO_M40 = [
  `DROP INDEX "PatientImportRow_tenantId_resultPatientId_applied_idx"`,
  `ALTER TABLE "PatientImportRow" DROP COLUMN "note"`,
  `ALTER TABLE "Patient" DROP COLUMN "officeNote", DROP COLUMN "officeNoteUpdatedAt", DROP COLUMN "officeNoteUpdatedByUserId"`,
];
const INDEX_NAME = "PatientImportRow_tenantId_resultPatientId_applied_idx";

describe.skipIf(!RUN)("[CF6D-MIG] M40: «Nota del consultorio», la nota de la fila del import y el parcial de «Ya importados»", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
  }, 60_000);
  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────
  async function as(tx: Tx, mode: Mode) {
    if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }
  const run = (tx: Tx, sql: string, ...params: unknown[]) => attempt(tx, () => tx.$executeRawUnsafe(sql, ...params));
  async function insertPatient(tx: Tx, o: { archived?: boolean } = {}): Promise<string> {
    const id = `qfm-p-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "archivedAt", "updatedAt")
       VALUES ($1, $2, 'Paciente', 'Sintético', CASE WHEN $3::boolean THEN now() AT TIME ZONE 'UTC' END, now() AT TIME ZONE 'UTC')`,
      id,
      A.tenantId,
      o.archived === true
    );
    return id;
  }
  async function insertBatch(tx: Tx, o: { status?: string; minutesAgo?: number; committedMinutesAgo?: number } = {}): Promise<string> {
    const id = `qfm-b-${uniqueSuffix()}`;
    const ago = `(now() AT TIME ZONE 'UTC') - make_interval(mins => $4::int)`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "PatientImportBatch" (id, "tenantId", status, source, "fileKind", "fileSha256", "rowCount", "createdById",
         "createdAt", "updatedAt", "committedAt", "purgeAfter")
       VALUES ($1, $2, $3, 'generic', 'csv', $5, 1, 'test-user', ${ago}, ${ago},
         CASE WHEN $3::text = 'COMMITTED' THEN (now() AT TIME ZONE 'UTC') - make_interval(mins => $6::int) END,
         (now() AT TIME ZONE 'UTC') + interval '7 days')`,
      id,
      A.tenantId,
      o.status ?? "COMMITTED",
      o.minutesAgo ?? 0,
      "0".repeat(64),
      o.committedMinutesAgo ?? 0
    );
    return id;
  }
  async function insertRow(tx: Tx, o: { batchId: string; rowNumber?: number; status?: string; resultPatientId?: string | null; note?: string | null }): Promise<string> {
    const id = `qfm-r-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "PatientImportRow" (id, "tenantId", "batchId", "rowNumber", "unitKey", kind, status, "plannedPatientId",
         "resultPatientId"${o.note !== undefined ? ", note" : ""})
       VALUES ($1, $2, $3, $4, $5, 'NEW', $6, $7, $8${o.note !== undefined ? ", $9" : ""})`,
      id,
      A.tenantId,
      o.batchId,
      o.rowNumber ?? 1,
      `u-${id}`,
      o.status ?? "PENDING",
      `qfm-pp-${uniqueSuffix()}`,
      o.resultPatientId ?? null,
      ...(o.note !== undefined ? [o.note] : [])
    );
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CF6D-MIG1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6D-MIG1] aditiva, en una tx con lock_timeout, el bloque de D.1 literal (PatientImportRow primero, Patient al final), última de PENDING con su sha256", async () => {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, M40_NAME, "migration.sql"), "utf8");
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
    expect(sql).toMatch(/COMMIT;\s*$/);
    expect(sql).not.toMatch(
      /\bDROP\b|\bUPDATE\b|\bDELETE\b|CREATE OR REPLACE|CREATE TABLE|\bUNIQUE\b|\bCONCURRENTLY\b|\bTRIGGER\b|\bFUNCTION\b|\bPOLICY\b|\bGRANT\b|SET NOT NULL|NOT VALID|\bVALIDATE\b|\bREFERENCES\b|\bDEFAULT\b/i
    );
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(2);
    expect(sql.match(/CREATE INDEX/g)).toHaveLength(1);
    // Orden de locks: PatientImportRow (fría) primero, Patient (caliente) al final.
    expect(sql.indexOf(`ALTER TABLE "PatientImportRow"`)).toBeLessThan(sql.indexOf(`ALTER TABLE "Patient"\n`));
    expect(raw.slice(raw.indexOf("BEGIN;\n"))).toBe(M40_BODY);
    expect(raw.startsWith("-- M40 · cf6d_nota_consultorio (CF6d · W0 · sesión QF-MIG; SOLA; va ÚLTIMA del push único de CF6:\n")).toBe(true);
    for (const s of [
      "ADITIVA: 4 columnas NULL sin DEFAULT (solo catálogo: ni Patient ni PatientImportRow se reescriben), 3 CHECK y 1 índice.",
      "`migrate resolve --rolled-back 20261122120000_cf6d_nota_consultorio` y reintentar.",
      "DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): los 3 CHECK y el índice PARCIAL",
      "SIN FK (rastro, molde `archivedByUserId`)",
    ]) {
      expect(raw, s).toContain(s);
    }
    expect(M40_NAME > M39_NAME).toBe(true);
    // GA corrida 6 W0 (C6-MIG) suma M41, M42 y M42b detrás: M40 deja de ser la última; se fija el prefijo.
    expect(PENDING_MIGRATIONS.map((m) => m.key).slice(0, 5)).toEqual(["M36", "M37", "M38", "M39", "M40"]);
    expect(PENDING_MIGRATIONS[4]).toEqual({ key: "M40", name: M40_NAME, sha256: sha(M40_NAME) });
    expect(PENDING_MIGRATIONS[4].sha256).toBe("c476db7b0143c43e14088995c21d91bd376f0d6894b484653f88643fbeb5a9ca");
    expect(PENDING_MIGRATIONS.slice(0, 4)).toEqual(CF6_PENDING);
    for (const m of CF6_PENDING) expect(sha(m.name), m.key).toBe(m.sha256);
    // Una sola fila en _prisma_migrations, terminada y con el checksum del archivo.
    const rows = await db.$queryRaw<{ c: string; done: boolean; rb: boolean }[]>`
      SELECT checksum AS c, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rb
        FROM _prisma_migrations WHERE migration_name = ${M40_NAME}`;
    expect(rows).toEqual([{ c: sha(M40_NAME), done: true, rb: false }]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6D-MIG2] Objetos exactos y sin reescritura
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6D-MIG2] 4 columnas exactas, 3 CHECK convalidados y exactos, el parcial válido y no único, 0 FK / únicos; schema.prisma y el cliente generado", async () => {
    const cols = await db.$queryRaw<{ n: string; t: string; nullable: string; d: string | null; prec: number | null; missing: boolean }[]>`
      SELECT c.table_name || '.' || c.column_name AS n, c.udt_name AS t, c.is_nullable AS nullable, c.column_default AS d,
             c.datetime_precision::int AS prec, a.atthasmissing AS missing
        FROM information_schema.columns c
        JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || quote_ident(c.table_name)) AND a.attname = c.column_name
       WHERE c.table_schema = 'public' AND c.table_name IN ('Patient', 'PatientImportRow')
         AND c.column_name IN ('officeNote', 'officeNoteUpdatedAt', 'officeNoteUpdatedByUserId', 'note')
       ORDER BY 1`;
    expect(cols).toEqual([
      { n: "Patient.officeNote", t: "text", nullable: "YES", d: null, prec: null, missing: false },
      { n: "Patient.officeNoteUpdatedAt", t: "timestamp", nullable: "YES", d: null, prec: 3, missing: false },
      { n: "Patient.officeNoteUpdatedByUserId", t: "text", nullable: "YES", d: null, prec: null, missing: false },
      { n: "PatientImportRow.note", t: "text", nullable: "YES", d: null, prec: null, missing: false },
    ]);
    for (const c of cols) expect(`${c.t} ${c.nullable} -`, c.n).toBe(M40_COLUMN_SHAPE[c.n as keyof typeof M40_COLUMN_SHAPE]);

    const checks = await db.$queryRaw<{ n: string; t: string; def: string; v: boolean }[]>`
      SELECT conname AS n, conrelid::regclass::text AS t, pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
       WHERE contype = 'c' AND conname IN ('Patient_officeNote_check', 'Patient_officeNote_stamp_check', 'PatientImportRow_note_check')
       ORDER BY 1`;
    expect(checks).toEqual([
      { n: "PatientImportRow_note_check", t: `"PatientImportRow"`, def: M40_CHECK_DEFS.PatientImportRow_note_check, v: true },
      { n: "Patient_officeNote_check", t: `"Patient"`, def: M40_CHECK_DEFS.Patient_officeNote_check, v: true },
      { n: "Patient_officeNote_stamp_check", t: `"Patient"`, def: M40_CHECK_DEFS.Patient_officeNote_stamp_check, v: true },
    ]);
    // Las definiciones que Postgres guarda, literales (lo que el --post exige en prod).
    expect(M40_CHECK_DEFS).toEqual({
      PatientImportRow_note_check: `CHECK (((note IS NULL) OR ((char_length(note) <= 2000) AND (note ~ '\\S'::text))))`,
      Patient_officeNote_check: `CHECK ((("officeNote" IS NULL) OR ((char_length("officeNote") <= 2000) AND ("officeNote" ~ '\\S'::text))))`,
      Patient_officeNote_stamp_check:
        `CHECK (((("officeNoteUpdatedAt" IS NULL) = ("officeNoteUpdatedByUserId" IS NULL)) AND (("officeNote" IS NULL) OR ("officeNoteUpdatedAt" IS NOT NULL))))`,
    });

    const idx = await db.$queryRaw<{ def: string; v: boolean; u: boolean }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v, i.indisunique AS u
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = ${INDEX_NAME}`;
    expect(idx).toEqual([{ def: M40_INDEX_DEFS[INDEX_NAME], v: true, u: false }]);
    expect(M40_INDEX_DEFS[INDEX_NAME]).toBe(
      `CREATE INDEX "${INDEX_NAME}" ON public."PatientImportRow" USING btree ("tenantId", "resultPatientId") WHERE (("resultPatientId" IS NOT NULL) AND (status = 'APPLIED'::text))`
    );

    // Sin FK ni único sobre las columnas nuevas; el único índice que las toca es… ninguno (el parcial no las incluye).
    const fkOrIdx = await db.$queryRaw<{ n: string }[]>`
      SELECT c.conname AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid IN ('public."Patient"'::regclass, 'public."PatientImportRow"'::regclass) AND c.contype IN ('f', 'u', 'p')
         AND a.attname IN ('officeNote', 'officeNoteUpdatedAt', 'officeNoteUpdatedByUserId', 'note')
      UNION ALL
      SELECT i.relname AS n FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY(x.indkey)
       WHERE x.indrelid IN ('public."Patient"'::regclass, 'public."PatientImportRow"'::regclass)
         AND a.attname IN ('officeNote', 'officeNoteUpdatedAt', 'officeNoteUpdatedByUserId', 'note')`;
    expect(fkOrIdx).toEqual([]);
    // Ninguna FK nueva en las dos tablas (las de antes: Patient con las suyas, PatientImportRow solo la del lote).
    const rowFks = await db.$queryRaw<{ n: string }[]>`
      SELECT conname AS n FROM pg_constraint WHERE contype = 'f' AND conrelid = 'public."PatientImportRow"'::regclass ORDER BY 1`;
    expect(rowFks.map((x) => x.n)).toEqual(["PatientImportRow_batch_fkey"]);

    // schema.prisma (D.1): las 4 columnas con su comentario; el drift aceptado anotado.
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    const model = (name: string) => schema.slice(schema.indexOf(`model ${name} {`), schema.indexOf("\n}", schema.indexOf(`model ${name} {`)));
    expect(model("Patient")).toMatch(/\n  officeNote\s+String\?\n/);
    expect(model("Patient")).toMatch(/\n  officeNoteUpdatedAt\s+DateTime\?\n/);
    expect(model("Patient")).toMatch(/\n  officeNoteUpdatedByUserId\s+String\? \/\/ sin FK/);
    expect(model("Patient")).toContain("NO clínica");
    expect(model("PatientImportRow")).toMatch(/\n  note\s+String\?\n/);
    expect(model("PatientImportRow")).toContain(INDEX_NAME);
    expect(schema).toContain("// CF6d M40: DRIFT ACEPTADO");
    // El cliente generado (`npx prisma generate` después de aplicar) conoce las 4.
    expect(Object.keys(Prisma.PatientScalarFieldEnum)).toEqual(expect.arrayContaining(["officeNote", "officeNoteUpdatedAt", "officeNoteUpdatedByUserId"]));
    expect(Object.keys(Prisma.PatientImportRowScalarFieldEnum)).toContain("note");
  });

  it("[CF6D-MIG2] sin reescritura: deshacer M40 y re-correr el DDL literal (ROLLBACK) no cambia el relfilenode de Patient ni de PatientImportRow, ni el xmin de sus filas", async () => {
    const out = await inTx(db, async (tx) => {
      // Filas en las dos tablas (el consultorio efímero suma las suyas a las del Docker).
      const p = await insertPatient(tx);
      const b = await insertBatch(tx);
      await insertRow(tx, { batchId: b, status: "APPLIED", resultPatientId: p });
      for (const s of UNDO_M40) await tx.$executeRawUnsafe(s);
      const snap = async () => {
        const r = await tx.$queryRawUnsafe<{ t: string; rfn: string; n: bigint; h: string | null }[]>(
          `SELECT 'Patient' AS t, (SELECT relfilenode::text FROM pg_class WHERE oid = 'public."Patient"'::regclass) AS rfn,
                  count(*) AS n, md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) AS h FROM "Patient"
           UNION ALL
           SELECT 'PatientImportRow', (SELECT relfilenode::text FROM pg_class WHERE oid = 'public."PatientImportRow"'::regclass),
                  count(*), md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) FROM "PatientImportRow"`
        );
        return r.map((x) => ({ t: x.t, rfn: x.rfn, n: Number(x.n), h: x.h }));
      };
      const before = await snap();
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);
      await tx.$executeRawUnsafe(M40_ROW_ALTER);
      await tx.$executeRawUnsafe(M40_INDEX);
      await tx.$executeRawUnsafe(M40_PATIENT_ALTER);
      const after = await snap();
      const fresh = {
        columns: await m40ColumnsCheck(tx),
        checks: await m40ChecksCheck(tx),
        index: await m40IndexCheck(tx),
      };
      return { before, after, fresh };
    });
    expect(out.before.every((x) => x.n >= 1)).toBe(true);
    expect(out.after).toEqual(out.before);
    // El DDL re-corrido deja exactamente lo que el --post exige.
    for (const [k, v] of Object.entries(out.fresh)) expect(v.status, `${k}: ${v.detail}`).toBe("PASS");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6D-MIG3] Los CHECK
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6D-MIG3] los 3 CHECK rechazan vacío, blancos, saltos, 2001 caracteres y el sello incoherente (23514) en los 3 roles; pasan 2000 code points, NULL y «borrada por»", async () => {
    const blanks = ["", "  ", "\n", "\t \n"];
    const long = "a".repeat(2001);
    const max = "a".repeat(2000);
    const emoji = "😀".repeat(2000); // 2000 code points, 4000 unidades UTF-16: char_length cuenta code points
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const p = await insertPatient(tx);
        const b = await insertBatch(tx);
        const row = await insertRow(tx, { batchId: b });
        await as(tx, mode);
        const setNote = (note: string | null, at: string | null, by: string | null) =>
          run(
            tx,
            `UPDATE "Patient" SET "officeNote" = $2, "officeNoteUpdatedAt" = $3::timestamp, "officeNoteUpdatedByUserId" = $4 WHERE id = $1`,
            p,
            note,
            at,
            by
          );
        const setRow = (note: string | null) => run(tx, `UPDATE "PatientImportRow" SET note = $2 WHERE id = $1`, row, note);
        const now = "2026-11-22 12:00:00";
        const r: Record<string, { code: string; message: string }> = {};
        for (const s of blanks) {
          r[`no patient «${JSON.stringify(s)}»`] = await setNote(s, now, A.userId);
          r[`no row «${JSON.stringify(s)}»`] = await setRow(s);
        }
        r["no patient 2001"] = await setNote(long, now, A.userId);
        r["no row 2001"] = await setRow(long);
        r["stamp nota sin sello"] = await setNote("Llamar antes de venir", null, null);
        r["stamp fecha sin autor"] = await setNote("Llamar antes de venir", now, null);
        r["stamp autor sin fecha"] = await setNote(null, null, A.userId);
        r["stamp autor sin fecha con nota"] = await setNote("Llamar antes de venir", null, A.userId);
        r["ok patient 2000"] = await setNote(max, now, A.userId);
        r["ok patient emoji 2000"] = await setNote(emoji, now, A.userId);
        r["ok patient con saltos y texto"] = await setNote("  Llamar antes\n\nde venir  ", now, A.userId);
        r["ok patient borrada por"] = await setNote(null, now, A.userId);
        r["ok patient sin nada"] = await setNote(null, null, null);
        r["ok row 2000"] = await setRow(max);
        r["ok row emoji 2000"] = await setRow(emoji);
        r["ok row null"] = await setRow(null);
        // Un alta con la nota y su sello también pasa (la del commit del import, C-QF-IMP5).
        r["ok row insert con nota"] = await attempt(tx, () => insertRow(tx, { batchId: b, rowNumber: 2, note: "Viene derivado" }));
        r["no row insert vacía"] = await attempt(tx, () => insertRow(tx, { batchId: b, rowNumber: 3, note: " " }));
        await tx.$executeRawUnsafe(`RESET ROLE`);
        const still = await tx.$queryRawUnsafe<{ n: string | null; a: string | null; by: string | null }[]>(
          `SELECT "officeNote" AS n, "officeNoteUpdatedAt"::text AS a, "officeNoteUpdatedByUserId" AS by FROM "Patient" WHERE id = $1`,
          p
        );
        return { r, still };
      });
      for (const [k, v] of Object.entries(out.r)) {
        if (k.startsWith("ok")) {
          expect(v.code, `${mode} ${k}: ${v.message}`).toBe("OK");
          continue;
        }
        expect(v.code, `${mode} ${k}: ${v.message}`).toBe("23514");
        const want = k.startsWith("stamp") ? /Patient_officeNote_stamp_check/ : k.startsWith("no patient") ? /Patient_officeNote_check/ : /PatientImportRow_note_check/;
        expect(v.message, `${mode} ${k}`).toMatch(want);
      }
      // La última escritura válida (sin nada) quedó; los rechazos volvieron atrás solo su sentencia.
      expect(out.still, mode).toEqual([{ n: null, a: null, by: null }]);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6D-MIG4] El índice parcial lo usa la consulta de «Ya importados»
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6D-MIG4] EXPLAIN de «último APPLIED de un paciente en lotes COMMITTED» (C-QF-IMP1) usa el índice nuevo; sin status = 'APPLIED' no puede", async () => {
    const out = await inTx(db, async (tx) => {
      const patients = [await insertPatient(tx), await insertPatient(tx)];
      const old = await insertBatch(tx, { committedMinutesAgo: 600 });
      const recent = await insertBatch(tx, { committedMinutesAgo: 60 });
      const current = await insertBatch(tx, { status: "UNDONE" });
      let n = 0;
      for (const b of [old, recent]) for (const p of patients) await insertRow(tx, { batchId: b, rowNumber: ++n, status: "APPLIED", resultPatientId: p });
      await insertRow(tx, { batchId: current, rowNumber: ++n, status: "UNDONE", resultPatientId: patients[0] });
      // Volumen y estadísticas de verdad (primera corrida: con la tabla casi vacía y sin ANALYZE, el planner tomaba el
      // índice de M33b (batchId, resultPatientId) recorriéndolo entero —costo igual al del parcial—). Un lote grande de
      // otros pacientes y ANALYZE adentro de la tx (vuelve atrás con el ROLLBACK): ahí el parcial es el camino barato, como
      // en prod con importaciones reales. Seq scan apagado para ver qué índice ELIGE entre los que sirven.
      const bulk = await insertBatch(tx, { committedMinutesAgo: 30 });
      await tx.$executeRawUnsafe(
        `INSERT INTO "PatientImportRow" (id, "tenantId", "batchId", "rowNumber", "unitKey", kind, status, "plannedPatientId", "resultPatientId")
         SELECT 'qfm-bulk-' || g, $1, $2, g, 'u-' || g, 'NEW', 'APPLIED', 'qfm-bulk-pp-' || g, 'qfm-bulk-p-' || g
           FROM generate_series(1, 3000) AS g`,
        A.tenantId,
        bulk
      );
      await tx.$executeRawUnsafe(`ANALYZE "PatientImportRow"`);
      await tx.$executeRawUnsafe(`ANALYZE "PatientImportBatch"`);
      await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
      const lateral = (applied: boolean) =>
        `SELECT p.id, prev."batchId", prev."committedAt" FROM "Patient" p
           LEFT JOIN LATERAL (
             SELECT r."batchId", b."committedAt" FROM "PatientImportRow" r
               JOIN "PatientImportBatch" b ON b.id = r."batchId" AND b."tenantId" = r."tenantId"
              WHERE r."tenantId" = p."tenantId" AND r."resultPatientId" = p.id ${applied ? `AND r.status = 'APPLIED'` : ""}
                AND b.status = 'COMMITTED' AND r."batchId" <> '${current}'
              ORDER BY b."committedAt" DESC LIMIT 1
           ) prev ON true
          WHERE p."tenantId" = '${A.tenantId}' AND p.id IN ('${patients[0]}', '${patients[1]}')`;
      const plan = async (q: string) =>
        (await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${q}`)).map((x) => x["QUERY PLAN"]).join("\n");
      const got = await tx.$queryRawUnsafe<{ id: string; batchId: string | null }[]>(lateral(true));
      return { withApplied: await plan(lateral(true)), without: await plan(lateral(false)), got, recent };
    });
    expect(out.withApplied).toContain(INDEX_NAME);
    expect(out.without).not.toContain(INDEX_NAME);
    // Y la consulta devuelve el lote COMMITTED más reciente de cada paciente (no el UNDONE).
    expect(out.got.map((x) => x.batchId)).toEqual([out.recent, out.recent]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6D-MIG5] --post: post.M40.* y los acumulados de M30
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6D-MIG5] --post: post.M40.* en PASS con su detalle exacto; post.M30.columns / checks acumulados (22 columnas, 8 CHECK); nada en FAIL", async () => {
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const by = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    const ids = ["post.M40.checks", "post.M40.columns", "post.M40.index", "post.M40.rows"];
    expect(post.rows.filter((r) => r.group === "M40").map((r) => r.id).sort()).toEqual(ids);
    for (const id of [...ids, "post.M30.columns", "post.M30.checks", "post.M30.indexes", "post.migrate.status", "post.migrate.checksums"]) {
      expect(by[id]?.status, `${id}: ${by[id]?.detail}`).toBe("PASS");
    }
    expect(by["post.M40.columns"].detail).toBe("4 columnas exactas (NULL, sin DEFAULT; solo catálogo) · sin FK (el autor es un rastro)");
    expect(by["post.M40.checks"].detail).toBe("3 CHECK validados · definiciones = las del SQL de M40");
    expect(by["post.M40.index"].detail).toBe(`${INDEX_NAME} válido y exacto (parcial: drift aceptado)`);
    expect(by["post.M40.rows"].detail).toMatch(/^\d+ fichas con nota del consultorio · \d+ con la nota borrada · \d+ filas del import con nota$/);
    expect(by["post.M30.columns"].title).toMatch(/\(PatientImportRow con la nota de M40\)$/);
    expect(by["post.M30.checks"].title).toMatch(/\(\+1 de M40 en PatientImportRow\)$/);
    expect(by["post.M30.checks"].detail).toMatch(/las 2 tablas con sus 8 CHECK y ninguno de más \(\+1 de M40\)$/);
    expect(by["post.migrate.checksums"].detail).toMatch(new RegExp(`, M33b, ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} con el checksum verificado$`));
    expect(Object.keys(m30TableColumnShape(true).PatientImportRow)).toHaveLength(22);
    expect(Object.keys(m30TableColumnShape(false).PatientImportRow)).toHaveLength(21);
    expect(post.rows.filter((r) => r.status === "FAIL")).toEqual([]);
    expect(post.failed).toBe(false);
  });

  it("[CF6D-MIG5] cada gate cae con su rotura (ROLLBACK); sin la acumulación (m40Applied = false) post.M30.columns / checks darían FAIL", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = {
        columns: await m40ColumnsCheck(tx),
        checks: await m40ChecksCheck(tx),
        index: await m40IndexCheck(tx),
        rows: await m40RowsCheck(tx),
        m30Columns: await m30ColumnsCheck(tx, true),
        m30Checks: await m30ChecksCheck(tx, true),
      };
      const notAccumulated = { columns: await m30ColumnsCheck(tx, false), checks: await m30ChecksCheck(tx, false) };
      const res: Record<string, { status: string; detail: string }> = {};
      const breakWith = async (name: string, check: (t: Tx) => Promise<{ status: string; detail: string }>, ...ddl: string[]) => {
        await tx.$executeRawUnsafe(`SAVEPOINT qfm_post`);
        for (const s of ddl) await tx.$executeRawUnsafe(s);
        res[name] = await check(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT qfm_post`);
      };
      await breakWith("default", m40ColumnsCheck, `ALTER TABLE "Patient" ALTER COLUMN "officeNote" SET DEFAULT 'x'`);
      await breakWith("type", m40ColumnsCheck, `ALTER TABLE "PatientImportRow" ALTER COLUMN note TYPE varchar(2000)`);
      await breakWith("fk", m40ColumnsCheck, `ALTER TABLE "Patient" ADD CONSTRAINT "Patient_qfm_fkey" FOREIGN KEY ("officeNoteUpdatedByUserId") REFERENCES "UserProfile"(id)`);
      await breakWith(
        "checkDef",
        m40ChecksCheck,
        `ALTER TABLE "Patient" DROP CONSTRAINT "Patient_officeNote_check"`,
        `ALTER TABLE "Patient" ADD CONSTRAINT "Patient_officeNote_check" CHECK (char_length("officeNote") <= 4000)`
      );
      await breakWith("noCheck", m40ChecksCheck, `ALTER TABLE "PatientImportRow" DROP CONSTRAINT "PatientImportRow_note_check"`);
      await breakWith("noWhere", m40IndexCheck, `DROP INDEX "${INDEX_NAME}"`, `CREATE INDEX "${INDEX_NAME}" ON "PatientImportRow"("tenantId", "resultPatientId")`);
      await breakWith("noIndex", m40IndexCheck, `DROP INDEX "${INDEX_NAME}"`);
      await breakWith("m30NoNote", (t) => m30ColumnsCheck(t, true), `ALTER TABLE "PatientImportRow" DROP COLUMN note`);
      await breakWith("m30ExtraCheck", (t) => m30ChecksCheck(t, true), `ALTER TABLE "PatientImportRow" ADD CONSTRAINT "PatientImportRow_qfm_check" CHECK ("rowNumber" >= 1)`);
      await breakWith("m30NoNoteCheck", (t) => m30ChecksCheck(t, true), `ALTER TABLE "PatientImportRow" DROP CONSTRAINT "PatientImportRow_note_check"`);
      // Con una ficha con nota y una fila con nota, el conteo informativo las ve.
      const p = await insertPatient(tx);
      await tx.$executeRawUnsafe(
        `UPDATE "Patient" SET "officeNote" = 'Llamar antes', "officeNoteUpdatedAt" = now() AT TIME ZONE 'UTC', "officeNoteUpdatedByUserId" = $2 WHERE id = $1`,
        p,
        A.userId
      );
      await insertRow(tx, { batchId: await insertBatch(tx), note: "Viene derivado" });
      const rowsAfter = await m40RowsCheck(tx);
      return { ok, notAccumulated, res, rowsAfter };
    });
    for (const [k, v] of Object.entries(out.ok)) expect(v.status, `${k}: ${v.detail}`).toBe("PASS");
    expect(out.notAccumulated.columns).toEqual({ status: "FAIL", detail: "PatientImportRow: 22 columnas (≠ 21)" });
    expect(out.notAccumulated.checks).toEqual({ status: "FAIL", detail: "8 CHECK validados (se esperaban 7)" });
    expect(out.res.default).toEqual({ status: "FAIL", detail: "Patient.officeNote: text YES 'x'::text (≠ text YES -)" });
    expect(out.res.type).toEqual({ status: "FAIL", detail: "PatientImportRow.note: varchar YES - (≠ text YES -)" });
    expect(out.res.fk).toEqual({ status: "FAIL", detail: "FK / únicos sobre las columnas nuevas (M40 no crea ninguno): Patient_qfm_fkey" });
    expect(out.res.checkDef).toEqual({ status: "FAIL", detail: "definición o tabla distinta a la del repo (¿creado a mano?): Patient_officeNote_check" });
    expect(out.res.noCheck).toEqual({ status: "FAIL", detail: "CHECK faltantes o sin validar: PatientImportRow_note_check" });
    expect(out.res.noWhere).toEqual({ status: "FAIL", detail: `con otra definición (¿sin el WHERE?): ${INDEX_NAME}` });
    expect(out.res.noIndex).toEqual({ status: "FAIL", detail: `falta o quedó inválido (indisvalid = false): ${INDEX_NAME}` });
    expect(out.res.m30NoNote).toEqual({ status: "FAIL", detail: "PatientImportRow.note: no existe (≠ text YES -), PatientImportRow: 21 columnas (≠ 22)" });
    expect(out.res.m30ExtraCheck).toEqual({ status: "FAIL", detail: "9 CHECK validados (se esperaban 8)" });
    expect(out.res.m30NoNoteCheck).toEqual({ status: "FAIL", detail: "7 CHECK validados (se esperaban 8)" });
    const n = (d: string, i: number) => Number(d.match(/\d+/g)?.[i]);
    expect(n(out.rowsAfter.detail, 0)).toBe(n(out.ok.rows.detail, 0) + 1);
    expect(n(out.rowsAfter.detail, 2)).toBe(n(out.ok.rows.detail, 2) + 1);
  });

  // W0-REV-1 (INT-W1 de CF6d): el docstring de `m40ColumnsCheck` prometía «ninguna FK ni índice que no sea el parcial
  // sobre ellas», pero solo miraba `pg_constraint` (f/u/p): un índice NO único creado a mano sobre la nota pasaba el
  // `--post`. Se rompe en ROLLBACK con un índice simple, uno de expresión y uno parcial cuyo WHERE nombra la nota (los dos
  // últimos no salen en `indkey`: los ve la rama `pg_depend`). El parcial de M40 no toca las columnas nuevas: no cuenta.
  it("[CF6D-MIG5] post.M40.columns cae con un índice no único hecho a mano sobre las columnas nuevas (columna, expresión o WHERE)", async () => {
    const out = await inTx(db, async (tx) => {
      const res: Record<string, { status: string; detail: string }> = {};
      const breakWith = async (name: string, ddl: string) => {
        await tx.$executeRawUnsafe(`SAVEPOINT qfm_idx`);
        await tx.$executeRawUnsafe(ddl);
        res[name] = await m40ColumnsCheck(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT qfm_idx`);
      };
      await breakWith("plain", `CREATE INDEX "Patient_qfm_note_idx" ON "Patient"("tenantId", "officeNote")`);
      await breakWith("expr", `CREATE INDEX "PatientImportRow_qfm_note_idx" ON "PatientImportRow"(lower(note))`);
      await breakWith("where", `CREATE INDEX "Patient_qfm_stamp_idx" ON "Patient"("tenantId") WHERE "officeNoteUpdatedByUserId" IS NOT NULL`);
      return { res, after: await m40ColumnsCheck(tx) };
    });
    expect(out.res.plain).toEqual({ status: "FAIL", detail: "índices sobre las columnas nuevas (M40 no crea ninguno): Patient_qfm_note_idx" });
    expect(out.res.expr).toEqual({ status: "FAIL", detail: "índices sobre las columnas nuevas (M40 no crea ninguno): PatientImportRow_qfm_note_idx" });
    expect(out.res.where).toEqual({ status: "FAIL", detail: "índices sobre las columnas nuevas (M40 no crea ninguno): Patient_qfm_stamp_idx" });
    expect(out.after.status).toBe("PASS");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6D-MIG6] --pre: los gates de M40
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6D-MIG6] --pre: M40 «ya aplicada» y sus 5 gates en SKIP; forzado no tira y absent / lastMigration caen; locks mira PatientImportRow después de Patient", async () => {
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    const by = Object.fromEntries(pre.rows.map((r) => [r.id, r]));
    const gates = ["pre.M40.absent", "pre.M40.activity", "pre.M40.info", "pre.M40.lastMigration", "pre.M40.targets"];
    expect(pre.rows.filter((r) => r.group === "M40").map((r) => r.id).sort()).toEqual([...gates, "pre.state.M40"].sort());
    expect(by["pre.state.M40"]).toMatchObject({ status: "WARN" });
    expect(by["pre.state.M40"].detail).toMatch(/^ya aplicada .*: no hay nada que aplicar; sus prechecks se saltean$/);
    for (const id of gates) expect(by[id], id).toMatchObject({ status: "SKIP", detail: "M40 ya aplicada" });
    expect(by["pre.migrations.pending"]).toMatchObject({
      status: "PASS",
      title: `Pendientes ⊆ ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} (M12..M33b ya aplicadas)`,
      detail: "0 pendientes (la base ya está al día)",
    });
    expect(by["pre.activity.locks"].title).toMatch(
      /\(Booking, PatientFile, Patient, PatientImportRow, Exercise, TreatmentProgram, BookingFee, OnlineChargeAllocation, Practitioner, Tenant, SupportThread, Location, SaasPlanConfig, UserProfile, WhatsAppAccount, WhatsAppMessage\)$/
    );

    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    expect(f["pre.M40.absent"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M40.absent"].detail).toBe(
      "ya existen (alguien los creó a mano o la migración quedó a medias): columna Patient.officeNote, columna Patient.officeNoteUpdatedAt, " +
        "columna Patient.officeNoteUpdatedByUserId, columna PatientImportRow.note, CHECK PatientImportRow_note_check, " +
        `CHECK Patient_officeNote_check, CHECK Patient_officeNote_stamp_check, índice ${INDEX_NAME}`
    );
    // En el Docker la última aplicada es la última pendiente (desde GA C6-MIG, M42b; antes M40 misma), ≠ M39, que es lo que
    // espera M40 si M36..M39 ya estuvieran en prod.
    const lastLocal = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M40.lastMigration"]).toMatchObject({ status: "FAIL", detail: `última = ${lastLocal} (≠ ${M39_NAME}): prod no está donde el runbook supone` });
    // Con M40 puesta, PatientImportRow tiene 22 columnas: targets cae (es un gate de ANTES del deploy).
    expect(f["pre.M40.targets"]).toMatchObject({ status: "FAIL", detail: "PatientImportRow: de más note" });
    expect(["PASS", "WARN"]).toContain(f["pre.M40.activity"].status);
    expect(f["pre.M40.info"].status).toBe("PASS");
  });

  it("[CF6D-MIG6] con M40 DESHECHA en ROLLBACK: absent y targets PASS; targets cae con una columna de más, un tipo cambiado o el CHECK de estados distinto", async () => {
    const out = await inTx(db, async (tx) => {
      const withM40 = await m40AbsentCheck(tx);
      for (const s of UNDO_M40) await tx.$executeRawUnsafe(s);
      const before = { absent: await m40AbsentCheck(tx), targets: await m40TargetsCheck(tx) };
      // W0-REV-2 (INT-W1 de CF6d): el `--post` con M36..M39 aplicadas y M40 todavía no (m40Applied = false) tiene que
      // dar PASS en los acumulados de M30, y la lista acumulada (m40Applied = true) tiene que caer sin M40 de verdad.
      const m30 = {
        columns: await m30ColumnsCheck(tx, false),
        checks: await m30ChecksCheck(tx, false),
        columnsAccumulated: await m30ColumnsCheck(tx, true),
        checksAccumulated: await m30ChecksCheck(tx, true),
      };
      const broken: Record<string, { status: string; detail: string }> = {};
      const breakWith = async (name: string, ...ddl: string[]) => {
        await tx.$executeRawUnsafe(`SAVEPOINT qfm_pre`);
        for (const s of ddl) await tx.$executeRawUnsafe(s);
        broken[name] = name === "half" ? await m40AbsentCheck(tx) : await m40TargetsCheck(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT qfm_pre`);
      };
      await breakWith("extra", `ALTER TABLE "PatientImportRow" ADD COLUMN "qfmExtra" text`);
      await breakWith("type", `ALTER TABLE "PatientImportRow" ALTER COLUMN "resultPatientId" TYPE varchar(64)`);
      await breakWith(
        "status",
        `ALTER TABLE "PatientImportRow" DROP CONSTRAINT "PatientImportRow_status_check"`,
        `ALTER TABLE "PatientImportRow" ADD CONSTRAINT "PatientImportRow_status_check" CHECK (status IN ('PENDING', 'DONE'))`
      );
      // A medias (alguien corrió solo el CREATE INDEX a mano): absent lo nombra.
      await breakWith("half", M40_INDEX);
      return { withM40, before, m30, broken, after: await m40TargetsCheck(tx) };
    });
    expect(out.withM40.status).toBe("FAIL");
    expect(out.before).toEqual({
      absent: { status: "PASS", detail: "ninguno de los 8 objetos existe todavía" },
      targets: {
        status: "PASS",
        detail:
          "PatientImportRow.tenantId, PatientImportRow.resultPatientId, PatientImportRow.status son text · " +
          "PatientImportRow_status_check = el de M30 · PatientImportRow con las 21 columnas de M30",
      },
    });
    expect(out.m30.columns.status, out.m30.columns.detail).toBe("PASS");
    expect(out.m30.checks.status, out.m30.checks.detail).toBe("PASS");
    expect(out.m30.columnsAccumulated).toEqual({
      status: "FAIL",
      detail: "PatientImportRow.note: no existe (≠ text YES -), PatientImportRow: 21 columnas (≠ 22)",
    });
    expect(out.m30.checksAccumulated).toEqual({ status: "FAIL", detail: "7 CHECK validados (se esperaban 8)" });
    expect(out.broken.extra).toEqual({ status: "FAIL", detail: "PatientImportRow: de más qfmExtra" });
    expect(out.broken.type).toEqual({ status: "FAIL", detail: "no existen o no son text: PatientImportRow.resultPatientId (varchar)" });
    expect(out.broken.status).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/^PatientImportRow_status_check distinto al de M30/) });
    expect(out.broken.half).toEqual({
      status: "FAIL",
      detail: `ya existen (alguien los creó a mano o la migración quedó a medias): índice ${INDEX_NAME}`,
    });
    expect(out.after.status).toBe("PASS");
    // El ROLLBACK devolvió M40 entera.
    const [n] = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_constraint WHERE conname IN ('Patient_officeNote_check', 'Patient_officeNote_stamp_check', 'PatientImportRow_note_check')`;
    expect(Number(n.n)).toBe(3);
  });

  it("[CF6D-MIG6] pre.M40.activity: WARN (nunca FAIL) con un lote COMMITTING, UNDOING o un DRAFT reciente; PASS con un DRAFT viejo; info cuenta con fixtures; solo números", async () => {
    const out = await inTx(db, async (tx) => {
      const base = await m40ActivityCounts(tx);
      const clean = await m40ActivityCheck(tx);
      const step = async (status: string, minutesAgo: number) => {
        await tx.$executeRawUnsafe(`SAVEPOINT qfm_act`);
        await insertBatch(tx, { status, minutesAgo });
        const v = await m40ActivityCheck(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT qfm_act`);
        return v;
      };
      // Un solo lote abierto por consultorio (PatientImportBatch_open_key): cada caso en su SAVEPOINT.
      const committing = await step("COMMITTING", 0);
      const undoing = await step("UNDOING", 0);
      const draftRecent = await step("DRAFT", 5);
      const draftOld = await step("DRAFT", 120);
      // info: un lote COMMITTED con 2 fichas vivas aplicadas y 1 archivada (no cuenta), y un UNDONE (no cuenta).
      const infoBefore = await m40Info(tx);
      const live = [await insertPatient(tx), await insertPatient(tx)];
      const archived = await insertPatient(tx, { archived: true });
      const committed = await insertBatch(tx);
      let n = 0;
      for (const p of [...live, archived]) await insertRow(tx, { batchId: committed, rowNumber: ++n, status: "APPLIED", resultPatientId: p });
      const undone = await insertBatch(tx, { status: "UNDONE" });
      await insertRow(tx, { batchId: undone, status: "UNDONE", resultPatientId: live[0] });
      const infoAfter = await m40Info(tx);
      const infoCheck = await m40InfoCheck(tx);
      // Nunca FAIL: si la consulta tira (acá, la columna que lee renombrada), WARN con el motivo y la tx sigue viva.
      await tx.$executeRawUnsafe(`ALTER TABLE "PatientImportBatch" RENAME COLUMN "updatedAt" TO "qfmUpdatedAt"`);
      const broken = await m40ActivityCheck(tx);
      const alive = await tx.$queryRawUnsafe<{ x: number }[]>(`SELECT 1 AS x`);
      return { base, clean, committing, undoing, draftRecent, draftOld, infoBefore, infoAfter, infoCheck, broken, alive: alive.length };
    });
    const quiet = out.base.committing + out.base.undoing + out.base.draftRecent === 0;
    if (quiet) expect(out.clean.status).toBe("PASS");
    for (const k of ["committing", "undoing", "draftRecent"] as const) {
      expect(out[k].status, k).toBe("WARN");
      expect(out[k].detail, k).toMatch(/hay una importación en curso \(candidata a 40P01 \/ 55P03\)/);
    }
    expect(out.committing.detail).toMatch(new RegExp(`^${out.base.committing + 1} confirmándose · `));
    expect(out.undoing.detail).toMatch(new RegExp(` · ${out.base.undoing + 1} deshaciéndose · `));
    expect(out.draftRecent.detail).toMatch(new RegExp(` · ${out.base.draftRecent + 1} en revisión `));
    if (quiet) {
      expect(out.draftOld).toEqual({
        status: "PASS",
        detail: `0 confirmándose · 0 deshaciéndose · 0 en revisión (tocados hace menos de 30 min) · ${out.base.draft - out.base.draftRecent + 1} borradores viejos`,
      });
    }
    // Sin PHI: solo números y el texto fijo.
    expect(out.committing.detail.replace(/\d+/g, "#")).toBe(
      "# confirmándose · # deshaciéndose · # en revisión (tocados hace menos de # min) · # borradores viejos: hay una importación en curso " +
        "(candidata a #P# / #P#); esperá a que termine o pedí que no importen durante la ventana"
    );
    expect({
      committedBatches: out.infoAfter.committedBatches - out.infoBefore.committedBatches,
      prevImportedPatients: out.infoAfter.prevImportedPatients - out.infoBefore.prevImportedPatients,
    }).toEqual({ committedBatches: 1, prevImportedPatients: 2 });
    expect(out.infoCheck.status).toBe("PASS");
    expect(out.infoCheck.detail.replace(/\d+/g, "#")).toBe(
      "# importaciones confirmadas en # consultorios · # fichas vivas que la próxima importación marcaría «Ya importados»"
    );
    expect(out.broken.status).toBe("WARN");
    expect(out.broken.detail).toMatch(/^no se pudo contar \(no frena\): /);
    expect(out.alive).toBe(1);
  });
});

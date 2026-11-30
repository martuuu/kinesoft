/**
 * M42e `20261130120000_hf_pasaporte` · hotfix post-deploy del 29-nov, sesión HF-MIG. Pedido de Martin: pasaporte OPCIONAL en
 * todo lo del paciente (ficha del consultorio, turnero, alta de la cuenta del portal y «Mis datos»), aparte del DNI.
 * Aditiva: `Patient.passport` y `PatientUserProfile.passport` (TEXT NULL sin DEFAULT, solo catálogo) con su CHECK por nombre
 * (`Patient_passport_check`, `PatientUserProfile_passport_check`): NULL o 3..30 [0-9A-Za-z. -] con letra o dígito en las
 * puntas. Sin índice ni único (a propósito).
 *
 * Qué se prueba (molde cf6d-mig; corre igual en `test:integration` y `:owner`; adentro de cada caso de escritura se repite
 * como owner —lo que corre en prod con BYPASSRLS— y como el rol de la app que escribe cada tabla: `kinesoft_app` con RLS
 * para Patient, `kinesoft_service` para PatientUserProfile, que es SERVICE_ONLY). SQL crudo con columnas explícitas: el test
 * prueba la BASE (salvo el cliente generado en [HF-MIG2]).
 *   [HF-MIG1] El archivo: aditivo (fuera de los comentarios: sin DROP, UPDATE, DELETE, INDEX, UNIQUE, TRIGGER, FUNCTION,
 *             POLICY, GRANT, REFERENCES, DEFAULT, NOT VALID ni SET NOT NULL), BEGIN + lock_timeout + COMMIT, PatientUserProfile
 *             primero y Patient al final, posterior a M42d, ÚLTIMA de PENDING con su sha256 (= `_prisma_migrations.checksum`).
 *   [HF-MIG2] Objetos exactos: las 2 columnas, los 2 CHECK convalidados con su definición y en su tabla, 0 FK / únicos /
 *             índices sobre passport, `schema.prisma` y el cliente generado.
 *   [HF-MIG3] El CHECK acepta «AB123456», «X 1234-5», 3 y 30 caracteres y NULL; rechaza (23514) '', «  », «a», «AB», 31
 *             caracteres, espacio en las puntas, «_», «/» y no ASCII; en las 2 tablas y en los 2 roles de cada una.
 *   [HF-MIG4] `--post`: `post.M42e.*` en PASS; cada uno cae con su rotura en ROLLBACK (CHECK con otra regla, índice a mano).
 *   [HF-MIG5] `--pre`: M42e «ya aplicada» (WARN) y sus 2 gates en SKIP; forzado, `absent` cae y `lastMigration` espera M42d;
 *             con M42e deshecha en ROLLBACK, `absent` da PASS.
 * HF-HIDE (misma M42e, editada en el lugar antes de prod): `Booking.agendaHiddenAt` TIMESTAMP(3) NULL +
 * `Booking.agendaHiddenByUserId` TEXT NULL (rastro sin FK) y `Booking_agenda_hidden_check` (las dos juntas o ninguna, NO
 * atado al estado). La regla de lectura y la action las prueba `hf-hide.test.ts`.
 *   [HF-MIG-HIDE1] El archivo: Booking es la ÚLTIMA tabla (la más caliente), 2 ADD COLUMN y el CHECK; la cabecera dice por
 *                  qué no se ata al estado y que el ALTER es solo catálogo.
 *   [HF-MIG-HIDE2] Objetos exactos: las 2 columnas (timestamp / text, NULL, sin DEFAULT, sin `atthasmissing`), el CHECK
 *                  convalidado con su definición, 0 FK / únicos / índices, `schema.prisma` y el cliente generado.
 *   [HF-MIG-HIDE3] El CHECK: las dos NULL o las dos puestas pasan; una sola → 23514; escondido con el turno CONFIRMED pasa
 *                  (reactivar no limpia las columnas); owner y kinesoft_app.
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
  M42E_CHECK_DEFS,
  M42E_PASSPORT_RE,
  m42eAbsentCheck,
  m42eChecksCheck,
  m42eColumnsCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M42E_NAME = "20261130120000_hf_pasaporte";
const M42D_NAME = "20261127120000_ga_precios_lista_anual";
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");
const PRECHECK = { mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
const NOW = `(now() AT TIME ZONE 'UTC')`;
/** Deshace M42e dentro de una tx con ROLLBACK (los CHECK se van con sus columnas). */
const UNDO_M42E = [
  `ALTER TABLE "PatientUserProfile" DROP COLUMN "passport"`,
  `ALTER TABLE "Patient" DROP COLUMN "passport"`,
  `ALTER TABLE "Booking" DROP COLUMN "agendaHiddenAt", DROP COLUMN "agendaHiddenByUserId"`,
];
const M42E_SHA = "dcb6d0794e5ed8dc0a6ade66d4f3139d1be1c166a3dd6ebdde020367e936af33";

const OK_VALUES = ["AB123456", "X 1234-5", "A1B", "ab.12-3 c", "A".repeat(30), "123"];
const BAD_VALUES = ["", "  ", "a", "AB", "A".repeat(31), " AB123", "AB123 ", "-AB12", "AB12.", "AB_123", "AB/123", "ÑA1234", "AB\n123"];

describe.skipIf(!RUN)("[HF-MIG] M42e: pasaporte opcional en la ficha y en la cuenta del portal", () => {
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

  const run = (tx: Tx, sql: string, ...params: unknown[]) => attempt(tx, () => tx.$executeRawUnsafe(sql, ...params));
  async function insertPatient(tx: Tx): Promise<string> {
    const id = `hfm-p-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "updatedAt") VALUES ($1, $2, 'Paciente', 'Sintético', ${NOW})`,
      id,
      A.tenantId
    );
    return id;
  }
  async function insertAccount(tx: Tx): Promise<string> {
    const id = `hfm-u-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(`INSERT INTO "UserProfile" (id, email) VALUES ($1, $2)`, id, `${id}@example.test`);
    await tx.$executeRawUnsafe(`INSERT INTO "PatientUserProfile" ("userId", "updatedAt") VALUES ($1, ${NOW})`, id);
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════
  // [HF-MIG1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[HF-MIG1] aditiva, en una tx con lock_timeout, PatientUserProfile primero y Patient al final; última de PENDING (detrás de M42d) con su sha256", async () => {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, M42E_NAME, "migration.sql"), "utf8");
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
    expect(sql).toMatch(/COMMIT;\s*$/);
    expect(sql).not.toMatch(
      /\bDROP\b|\bUPDATE\b|\bDELETE\b|\bINDEX\b|\bUNIQUE\b|\bTRIGGER\b|\bFUNCTION\b|\bPOLICY\b|\bGRANT\b|\bREFERENCES\b|\bDEFAULT\b|NOT VALID|\bVALIDATE\b|SET NOT NULL|CREATE TABLE/i
    );
    // HF-HIDE suma la tercera (Booking, al final).
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(3);
    expect(sql.match(/ADD COLUMN "passport" TEXT,/g)).toHaveLength(2);
    expect(sql.indexOf(`ALTER TABLE "PatientUserProfile"`)).toBeLessThan(sql.indexOf(`ALTER TABLE "Patient"\n`));
    // La misma regla en las dos tablas, y la que el precheck y la UI comparten.
    expect(sql.match(new RegExp(`"passport" ~ '${M42E_PASSPORT_RE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`, "g"))).toHaveLength(2);
    for (const s of [
      "SIN ÍNDICE ÚNICO, a propósito",
      "`migrate resolve --rolled-back 20261130120000_hf_pasaporte` y reintentar",
      "DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): los 2 CHECK",
    ]) {
      expect(raw, s).toContain(s);
    }
    expect(M42E_NAME > M42D_NAME).toBe(true);
    const at = PENDING_MIGRATIONS.findIndex((m) => m.key === "M42e");
    expect(at).toBe(PENDING_MIGRATIONS.length - 1);
    expect(PENDING_MIGRATIONS[at - 1].name).toBe(M42D_NAME);
    expect(PENDING_MIGRATIONS[at]).toEqual({ key: "M42e", name: M42E_NAME, sha256: sha(M42E_NAME) });
    expect(PENDING_MIGRATIONS[at].sha256).toBe(M42E_SHA);
    const rows = await db.$queryRaw<{ c: string; done: boolean; rb: boolean }[]>`
      SELECT checksum AS c, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rb
        FROM _prisma_migrations WHERE migration_name = ${M42E_NAME}`;
    expect(rows).toEqual([{ c: sha(M42E_NAME), done: true, rb: false }]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HF-MIG2] Objetos exactos
  // ═══════════════════════════════════════════════════════════════════
  it("[HF-MIG2] 2 columnas text NULL sin DEFAULT, 2 CHECK convalidados y exactos en su tabla, 0 FK / únicos / índices; schema.prisma y el cliente generado", async () => {
    const cols = await db.$queryRaw<{ n: string; t: string; nullable: string; d: string | null; missing: boolean }[]>`
      SELECT c.table_name || '.' || c.column_name AS n, c.udt_name AS t, c.is_nullable AS nullable, c.column_default AS d,
             a.atthasmissing AS missing
        FROM information_schema.columns c
        JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || quote_ident(c.table_name)) AND a.attname = c.column_name
       WHERE c.table_schema = 'public' AND c.table_name IN ('Patient', 'PatientUserProfile') AND c.column_name = 'passport'
       ORDER BY 1`;
    expect(cols).toEqual([
      { n: "Patient.passport", t: "text", nullable: "YES", d: null, missing: false },
      { n: "PatientUserProfile.passport", t: "text", nullable: "YES", d: null, missing: false },
    ]);

    const checks = await db.$queryRaw<{ n: string; t: string; def: string; v: boolean }[]>`
      SELECT conname AS n, conrelid::regclass::text AS t, pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
       WHERE contype = 'c' AND conname IN ('Patient_passport_check', 'PatientUserProfile_passport_check') ORDER BY 1`;
    expect(checks).toEqual([
      { n: "PatientUserProfile_passport_check", t: `"PatientUserProfile"`, def: M42E_CHECK_DEFS.PatientUserProfile_passport_check, v: true },
      { n: "Patient_passport_check", t: `"Patient"`, def: M42E_CHECK_DEFS.Patient_passport_check, v: true },
    ]);
    // Lo que Postgres guarda, literal (lo que el --post exige en prod).
    // HF-HIDE suma el de Booking ([HF-MIG-HIDE2]).
    expect(M42E_CHECK_DEFS).toEqual({
      Booking_agenda_hidden_check: `CHECK ((("agendaHiddenAt" IS NULL) = ("agendaHiddenByUserId" IS NULL)))`,
      PatientUserProfile_passport_check: `CHECK (((passport IS NULL) OR (passport ~ '^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$'::text)))`,
      Patient_passport_check: `CHECK (((passport IS NULL) OR (passport ~ '^[0-9A-Za-z][0-9A-Za-z. -]{1,28}[0-9A-Za-z]$'::text)))`,
    });

    const deps = await db.$queryRaw<{ n: string }[]>`
      SELECT c.conname AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid IN ('public."Patient"'::regclass, 'public."PatientUserProfile"'::regclass) AND c.contype IN ('f', 'u', 'p')
         AND a.attname = 'passport'
      UNION ALL
      SELECT i.relname AS n FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY(x.indkey)
       WHERE x.indrelid IN ('public."Patient"'::regclass, 'public."PatientUserProfile"'::regclass) AND a.attname = 'passport'`;
    expect(deps).toEqual([]);

    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    const model = (name: string) => schema.slice(schema.indexOf(`model ${name} {`), schema.indexOf("\n}", schema.indexOf(`model ${name} {`)));
    expect(model("Patient")).toMatch(/\n  passport\s+String\?\n/);
    expect(model("PatientUserProfile")).toMatch(/\n  passport\s+String\?\n/);
    expect(schema).toContain("// HF M42e: DRIFT ACEPTADO");
    expect(Object.keys(Prisma.PatientScalarFieldEnum)).toContain("passport");
    expect(Object.keys(Prisma.PatientUserProfileScalarFieldEnum)).toContain("passport");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HF-MIG3] La regla del CHECK
  // ═══════════════════════════════════════════════════════════════════
  it("[HF-MIG3] Patient.passport: acepta «AB123456», «X 1234-5», 3 y 30 caracteres y NULL; rechaza vacío, blancos, 1-2 y 31 caracteres, puntas y símbolos (owner y kinesoft_app)", async () => {
    for (const mode of ["owner", "kinesoft_app"] as const) {
      const out = await inTx(db, async (tx) => {
        const id = await insertPatient(tx);
        if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
        const set = (v: string | null) => run(tx, `UPDATE "Patient" SET passport = $1 WHERE id = $2 AND "tenantId" = $3`, v, id, A.tenantId);
        const ok: Record<string, string> = {};
        for (const v of [...OK_VALUES, null]) ok[String(v)] = (await set(v)).code;
        const bad: Record<string, string> = {};
        for (const v of BAD_VALUES) bad[JSON.stringify(v)] = (await set(v)).code;
        await set("X 1234-5");
        const [row] = await tx.$queryRawUnsafe<{ p: string | null }[]>(`SELECT passport AS p FROM "Patient" WHERE id = $1`, id);
        // Alta directa con el pasaporte (lo que hacen la ficha y el turnero).
        const insId = `hfm-p-${uniqueSuffix()}`;
        const ins = await run(
          tx,
          `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", passport, "updatedAt") VALUES ($1, $2, 'Otro', 'Sintético', $3, ${NOW})`,
          insId,
          A.tenantId,
          "AB123456"
        );
        const insBad = await run(
          tx,
          `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", passport, "updatedAt") VALUES ($1, $2, 'Otro', 'Sintético', $3, ${NOW})`,
          `hfm-p-${uniqueSuffix()}`,
          A.tenantId,
          "  "
        );
        return { ok, bad, stored: row?.p, ins: ins.code, insBad: insBad.code };
      });
      for (const [v, code] of Object.entries(out.ok)) expect(code, `${mode} ${v}`).toBe("OK");
      for (const [v, code] of Object.entries(out.bad)) expect(code, `${mode} ${v}`).toBe("23514");
      expect(out.stored, mode).toBe("X 1234-5");
      expect(out.ins, mode).toBe("OK");
      expect(out.insBad, mode).toBe("23514");
    }
  });

  it("[HF-MIG3] PatientUserProfile.passport: la misma regla (owner y kinesoft_service, la tabla es SERVICE_ONLY)", async () => {
    for (const mode of ["owner", "kinesoft_service"] as const) {
      const out = await inTx(db, async (tx) => {
        const id = await insertAccount(tx);
        if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
        const set = (v: string | null) => run(tx, `UPDATE "PatientUserProfile" SET passport = $1 WHERE "userId" = $2`, v, id);
        const ok: Record<string, string> = {};
        for (const v of [...OK_VALUES, null]) ok[String(v)] = (await set(v)).code;
        const bad: Record<string, string> = {};
        for (const v of BAD_VALUES) bad[JSON.stringify(v)] = (await set(v)).code;
        await set("AB123456");
        const [row] = await tx.$queryRawUnsafe<{ p: string | null }[]>(`SELECT passport AS p FROM "PatientUserProfile" WHERE "userId" = $1`, id);
        return { ok, bad, stored: row?.p };
      });
      for (const [v, code] of Object.entries(out.ok)) expect(code, `${mode} ${v}`).toBe("OK");
      for (const [v, code] of Object.entries(out.bad)) expect(code, `${mode} ${v}`).toBe("23514");
      expect(out.stored, mode).toBe("AB123456");
    }
  });

  it("[HF-MIG3] sin único: dos fichas del mismo consultorio y dos cuentas pueden tener el mismo pasaporte", async () => {
    const out = await inTx(db, async (tx) => {
      const [p1, p2] = [await insertPatient(tx), await insertPatient(tx)];
      const [u1, u2] = [await insertAccount(tx), await insertAccount(tx)];
      return [
        await run(tx, `UPDATE "Patient" SET passport = 'AB123456' WHERE id = ANY($1::text[])`, [p1, p2]),
        await run(tx, `UPDATE "PatientUserProfile" SET passport = 'AB123456' WHERE "userId" = ANY($1::text[])`, [u1, u2]),
      ].map((r) => r.code);
    });
    expect(out).toEqual(["OK", "OK"]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HF-MIG4] --post
  // ═══════════════════════════════════════════════════════════════════
  it("[HF-MIG4] --post: post.M42e.columns y post.M42e.checks en PASS; cada uno cae con su rotura en ROLLBACK", async () => {
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const p = post.rows.filter((r) => r.group === "M42e");
    expect(p.map((r) => r.id)).toEqual(["post.M42e.columns", "post.M42e.checks"]);
    for (const r of p) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    expect(p[0].detail).toBe("4 columnas NULL, sin DEFAULT (solo catálogo) · sin FK, único ni índice");
    expect(p[1].detail).toBe("3 CHECK validados · definiciones = las del SQL de M42e");
    expect(post.rows.filter((r) => r.status === "FAIL")).toEqual([]);

    const broken = await inTx(db, async (tx) => {
      const out: Record<string, { status: string; detail: string }> = {};
      // Un CHECK recreado a mano con otra regla (4..20, la del DNI).
      await tx.$executeRawUnsafe(`ALTER TABLE "Patient" DROP CONSTRAINT "Patient_passport_check"`);
      await tx.$executeRawUnsafe(
        `ALTER TABLE "Patient" ADD CONSTRAINT "Patient_passport_check" CHECK (passport IS NULL OR passport ~ '^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$')`
      );
      out.checks = await m42eChecksCheck(tx);
      // Un índice (no único) a mano sobre la columna, y uno de expresión.
      await tx.$executeRawUnsafe(`CREATE INDEX hfm_passport_idx ON "PatientUserProfile" (passport)`);
      out.columnsIdx = await m42eColumnsCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX hfm_passport_idx`);
      await tx.$executeRawUnsafe(`CREATE INDEX hfm_passport_expr_idx ON "Patient" (upper(passport))`);
      out.columnsExpr = await m42eColumnsCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX hfm_passport_expr_idx`);
      // HF-HIDE: un índice a mano sobre la columna de la agenda, y el CHECK de Booking recreado atado al estado.
      await tx.$executeRawUnsafe(`CREATE INDEX hfm_hidden_idx ON "Booking" ("tenantId", "agendaHiddenAt")`);
      out.columnsHidden = await m42eColumnsCheck(tx);
      await tx.$executeRawUnsafe(`DROP INDEX hfm_hidden_idx`);
      await tx.$executeRawUnsafe(`ALTER TABLE "Booking" DROP CONSTRAINT "Booking_agenda_hidden_check"`);
      await tx.$executeRawUnsafe(
        `ALTER TABLE "Booking" ADD CONSTRAINT "Booking_agenda_hidden_check" CHECK ("agendaHiddenAt" IS NULL OR "status" = 'CANCELLED')`
      );
      out.checksHidden = await m42eChecksCheck(tx);
      // Un DEFAULT puesto a mano.
      await tx.$executeRawUnsafe(`ALTER TABLE "Patient" ALTER COLUMN passport SET DEFAULT 'X12'`);
      out.columnsDefault = await m42eColumnsCheck(tx);
      return out;
    });
    expect(broken.checks).toMatchObject({ status: "FAIL" });
    expect(broken.checks.detail).toContain("Patient_passport_check");
    expect(broken.columnsIdx).toMatchObject({ status: "FAIL", detail: "FK, únicos o índices sobre las columnas de M42e (no crea ninguno): hfm_passport_idx" });
    expect(broken.columnsExpr).toMatchObject({ status: "FAIL", detail: "FK, únicos o índices sobre las columnas de M42e (no crea ninguno): hfm_passport_expr_idx" });
    expect(broken.columnsHidden).toMatchObject({ status: "FAIL", detail: "FK, únicos o índices sobre las columnas de M42e (no crea ninguno): hfm_hidden_idx" });
    expect(broken.checksHidden).toMatchObject({ status: "FAIL" });
    expect(broken.checksHidden.detail).toContain("Booking_agenda_hidden_check");
    expect(broken.columnsDefault.status).toBe("FAIL");
    expect(broken.columnsDefault.detail).toMatch(/^Patient\.passport: text YES 'X12'::text \(≠ text YES -\)/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [HF-MIG5] --pre
  // ═══════════════════════════════════════════════════════════════════
  it("[HF-MIG5] --pre: M42e «ya aplicada» con sus 2 gates en SKIP; forzado, absent cae y lastMigration espera M42d; deshecha en ROLLBACK, absent da PASS", async () => {
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    expect(pre.rows.find((r) => r.id === "pre.state.M42e")?.status).toBe("WARN");
    const gates = pre.rows.filter((r) => r.group === "M42e" && !r.id.startsWith("pre.state."));
    expect(gates.map((g) => g.id)).toEqual(["pre.M42e.absent", "pre.M42e.lastMigration"]);
    for (const g of gates) expect(g, g.id).toMatchObject({ status: "SKIP", detail: "M42e ya aplicada" });
    expect(pre.rows.find((r) => r.id === "pre.repo.checksums")?.status).toBe("PASS");

    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(f["pre.M42e.absent"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M42e.absent"].detail).toContain("columna Patient.passport");
    // En el Docker la última aplicada es M42e misma: el gate espera M42d (lo que prod tiene hoy) y cae nombrándola.
    expect(f["pre.M42e.lastMigration"]).toMatchObject({
      status: "FAIL",
      detail: `última = ${M42E_NAME} (≠ ${M42D_NAME}): prod no está donde el runbook supone`,
    });

    const undone = await inTx(db, async (tx) => {
      for (const s of UNDO_M42E) await tx.$executeRawUnsafe(s);
      return m42eAbsentCheck(tx);
    });
    expect(undone).toEqual({ status: "PASS", detail: "ninguno de los 7 objetos existe todavía" });
  });
  // ═══════════════════════════════════════════════════════════════════
  // [HF-MIG-HIDE*] Booking.agendaHidden* (HF-HIDE, misma M42e)
  // ═══════════════════════════════════════════════════════════════════
  it("[HF-MIG-HIDE1] Booking al final, con sus 2 columnas y el CHECK; la cabecera dice por qué no se ata al estado", async () => {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, M42E_NAME, "migration.sql"), "utf8");
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql.indexOf(`ALTER TABLE "Patient"\n`)).toBeLessThan(sql.indexOf(`ALTER TABLE "Booking"`));
    expect(sql.indexOf(`ALTER TABLE "Booking"`)).toBeGreaterThan(sql.lastIndexOf(`ADD COLUMN "passport"`));
    expect(sql).toContain(`ADD COLUMN "agendaHiddenAt" TIMESTAMP(3),`);
    expect(sql).toContain(`ADD COLUMN "agendaHiddenByUserId" TEXT,`);
    expect(sql).toContain(`ADD CONSTRAINT "Booking_agenda_hidden_check"\n    CHECK (("agendaHiddenAt" IS NULL) = ("agendaHiddenByUserId" IS NULL));`);
    // Ni un NOT NULL ni una referencia al estado en el SQL de Booking.
    const booking = sql.slice(sql.indexOf(`ALTER TABLE "Booking"`), sql.indexOf("COMMIT;"));
    expect(booking).not.toMatch(/NOT NULL|status|CANCELLED/i);
    for (const s of [
      "NO se ata al estado a propósito",
      "4 ADD COLUMN NULL sin DEFAULT (solo catálogo: ninguna tabla se reescribe) y 3 CHECK",
      "AL\n--   FINAL Booking (la tabla MÁS caliente",
      "`Booking_agenda_hidden_check` (las columnas sí están en schema.prisma)",
    ]) {
      expect(raw, s).toContain(s);
    }
  });

  it("[HF-MIG-HIDE2] 2 columnas NULL sin DEFAULT (solo catálogo), el CHECK convalidado y exacto, 0 FK / únicos / índices; schema.prisma y el cliente", async () => {
    const cols = await db.$queryRaw<{ n: string; t: string; nullable: string; d: string | null; missing: boolean }[]>`
      SELECT c.column_name AS n, c.udt_name AS t, c.is_nullable AS nullable, c.column_default AS d, a.atthasmissing AS missing
        FROM information_schema.columns c
        JOIN pg_attribute a ON a.attrelid = 'public."Booking"'::regclass AND a.attname = c.column_name
       WHERE c.table_schema = 'public' AND c.table_name = 'Booking' AND c.column_name LIKE 'agendaHidden%'
       ORDER BY 1`;
    expect(cols).toEqual([
      { n: "agendaHiddenAt", t: "timestamp", nullable: "YES", d: null, missing: false },
      { n: "agendaHiddenByUserId", t: "text", nullable: "YES", d: null, missing: false },
    ]);
    const [check] = await db.$queryRaw<{ t: string; def: string; v: boolean }[]>`
      SELECT conrelid::regclass::text AS t, pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
       WHERE contype = 'c' AND conname = 'Booking_agenda_hidden_check'`;
    expect(check).toEqual({ t: `"Booking"`, def: M42E_CHECK_DEFS.Booking_agenda_hidden_check, v: true });
    expect(M42E_CHECK_DEFS.Booking_agenda_hidden_check).toBe(`CHECK ((("agendaHiddenAt" IS NULL) = ("agendaHiddenByUserId" IS NULL)))`);
    const deps = await db.$queryRaw<{ n: string }[]>`
      SELECT c.conname AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid = 'public."Booking"'::regclass AND c.contype IN ('f', 'u', 'p') AND a.attname LIKE 'agendaHidden%'
      UNION ALL
      SELECT i.relname AS n FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY(x.indkey)
       WHERE x.indrelid = 'public."Booking"'::regclass AND a.attname LIKE 'agendaHidden%'`;
    expect(deps).toEqual([]);
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    const start = schema.indexOf("model Booking {");
    const model = schema.slice(start, schema.indexOf("\n}", start));
    expect(model).toMatch(/\n  agendaHiddenAt\s+DateTime\?\n/);
    expect(model).toMatch(/\n  agendaHiddenByUserId\s+String\?\n/);
    expect(schema).toContain("HF-HIDE (mismo M42e): CHECK Booking_agenda_hidden_check");
    expect(Object.keys(Prisma.BookingScalarFieldEnum)).toEqual(expect.arrayContaining(["agendaHiddenAt", "agendaHiddenByUserId"]));
  });

  it("[HF-MIG-HIDE3] el CHECK: juntas o ninguna (23514 con una sola) y sin atarse al estado (owner y kinesoft_app)", async () => {
    for (const mode of ["owner", "kinesoft_app"] as const) {
      const out = await inTx(db, async (tx) => {
        const pid = await insertPatient(tx);
        const id = `hfm-b-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin",
             "status", "idempotencyKey", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, ${NOW} + interval '3 days', 45, 'CANCELLED', $1, ${NOW})`,
          id,
          A.tenantId,
          pid,
          A.practitionerId,
          A.serviceId
        );
        if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
        const set = (at: string | null, by: string | null) =>
          run(
            tx,
            `UPDATE "Booking" SET "agendaHiddenAt" = $1::timestamp(3), "agendaHiddenByUserId" = $2 WHERE id = $3 AND "tenantId" = $4`,
            at,
            by,
            id,
            A.tenantId
          );
        const both = (await set("2026-11-29 12:00:00", A.userId)).code;
        const onlyAt = (await set("2026-11-29 12:00:00", null)).code;
        const onlyBy = (await set(null, A.userId)).code;
        const none = (await set(null, null)).code;
        await set("2026-11-29 12:00:00", A.userId);
        // Reactivar (lo que hace `setBookingStatus`) no limpia las columnas: el CHECK no lo frena.
        const reactivated = (await run(tx, `UPDATE "Booking" SET status = 'CONFIRMED' WHERE id = $1 AND "tenantId" = $2`, id, A.tenantId)).code;
        const [row] = await tx.$queryRawUnsafe<{ s: string; at: Date | null; by: string | null }[]>(
          `SELECT status::text AS s, "agendaHiddenAt" AS at, "agendaHiddenByUserId" AS by FROM "Booking" WHERE id = $1`,
          id
        );
        return { both, onlyAt, onlyBy, none, reactivated, row };
      });
      expect(out, mode).toMatchObject({ both: "OK", onlyAt: "23514", onlyBy: "23514", none: "OK", reactivated: "OK" });
      expect(out.row, mode).toMatchObject({ s: "CONFIRMED", by: A.userId });
      expect(out.row.at, mode).toBeInstanceOf(Date);
    }
  });
});

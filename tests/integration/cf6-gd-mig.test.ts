/**
 * M36 `20261118120000_cf6_guardas` · tanda CF6a, ola W0a, sesión GD-MIG (18-nov). Contrato: §A.2 de
 * `wip-20/cf6-design-a.md` (SQL LITERAL, gates y C-GD1..C-GD6) y §A.0 ítem 1 (la lista acumulada de `post.M27.noHardDelete`).
 * Las dos guardas que el Bloque C dejó para «la primera migración después del push»:
 *   (1) D-ARC-20: "PatientFile_no_hard_delete" reusa `pp_no_hard_delete()` de M27 SIN tocarla (DELETE directo → P0001; la
 *       cascada desde Patient pasa por `pg_trigger_depth() > 1`).
 *   (2) ZA-1 de CZ: reabrir un turno cerrado (CANCELLED o NO_SHOW → activo) de un «Import deshecho»; función y trigger NUEVOS
 *       (`booking_reject_import_undone_reopen`, BEFORE UPDATE OF "status" con el WHEN de reapertura). M33b no se edita.
 *
 * Qué se prueba (molde cz-mig / arc-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada caso de
 * escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS aplicado— y como
 * `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma.
 *   [CF6-GD-MIG1] El archivo (C-GD1): aditivo (sin DROP / ALTER / `UPDATE "` / CREATE OR REPLACE / CREATE TABLE fuera de los
 *                 comentarios), BEGIN + lock_timeout + COMMIT, el bloque de §A.2 LITERAL, posterior a M33b, en PENDING con
 *                 su sha256 y el sha256 de M33b intacto.
 *   [CF6-GD-MIG2] Objetos: la función INVOKER con search_path fijo y su md5 (= EXPECTED_MD5); los 2 triggers con su
 *                 definición exacta (WHEN incluido) y habilitados; Booking con 4 y PatientFile con 2 (C-GD4); los md5 de
 *                 `pp_no_hard_delete()` (M27) y `booking_reject_import_undone()` (M33b) sin cambios.
 *   [CF6-GD-MIG3] La matriz de C-GD2 en los 3 roles: para una ficha `import_undo`, CANCELLED → cualquier otro y NO_SHOW →
 *                 PENDING / CONFIRMED / COMPLETED dan P0001 «import-undone» con HINT `kinesoft:import-undone`; cerrar,
 *                 CANCELLED → CANCELLED, NO_SHOW → CANCELLED, un UPDATE que no nombra `status`, un turno sin paciente, un
 *                 paciente vivo y uno archivado a mano pasan.
 *   [CF6-GD-MIG4] C-GD3: DELETE directo de PatientFile → P0001 «PatientFile: no se borra en forma definitiva…» en los 3
 *                 roles; borrar el Patient se lleva sus archivos; archivar el archivo pasa.
 *   [CF6-GD-MIG5] El error REAL de `tx.booking.update` (reabrir por Prisma) se mapea con `importUndoneDbRejection` al copy
 *                 de siempre; el P0001 del borrado de un archivo no es este rechazo.
 *   [CF6-GD-MIG6] RLS intacta en Booking y PatientFile; re-aplicar es un no-op (una fila en _prisma_migrations con el
 *                 checksum); el `--pre` la ve «ya aplicada» y saltea sus gates; los gates `pre.M36.*` dan PASS con M36
 *                 deshecha y FAIL con M36 puesta (ROLLBACK); `pre.M36.undoneOpen` da WARN con un turno abierto forzado.
 *   [CF6-GD-MIG7] Precheck `--post`: `post.M36.*` en PASS y las listas ACUMULADAS de M27 (5 tablas), M33 y M34 (Booking con 4).
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, inTx, rlsState, TENANT_QUAL } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { bookingRefsError, importUndoneDbRejection } from "@/lib/bookings-core";
import {
  APPLIED_MIGRATIONS,
  EXPECTED_MD5,
  M33B_BOOKING_TRIGGERS_AFTER,
  M36_BOOKING_TRIGGERS_AFTER,
  M36_PATIENT_FILE_TRIGGERS_AFTER,
  M36_PROCS,
  M36_TRIGGER_DEFS,
  m36AbsentCheck,
  m36BookingTriggersBeforeCheck,
  m36PatientFileTriggersBeforeCheck,
  m36TargetsCheck,
  m36UndoneOpenCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Exec = Pick<Tx, "$executeRawUnsafe" | "$queryRawUnsafe">;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
type Status = "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M36_NAME = "20261118120000_cf6_guardas";
const M33B_NAME = "20261117120000_bc_guardas_import_autor";
/** El sha256 de M33b es contrato (en prod desde el 16-nov): M36 no la edita (C-GD1). */
const M33B_SHA256 = "f11bfff999613d0f51311325991784adb214a51aade5790ec0b7e65abd874546";
/** md5 de las funciones que M36 reusa o deja al lado, sin tocarlas (M27 y M33b). */
const PP_NO_HARD_DELETE_MD5 = "cb3b6ac325a83c73be10b128643e9389";
const M33B_REJECT_MD5 = "61007a04d6cfecd287805b6d0b634bbd";
const NOW = `(now() AT TIME ZONE 'UTC')`;
/** El copy del contrato de CZ-MIG (§35.3), literal: el P0001 de M36 se mapea al mismo (C-GD2, cabecera de M36). */
const IMPORT_UNDONE_COPY = "Ese paciente está en Archivados (importación deshecha). Restauralo antes de darle un turno.";
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");

/** §A.2 de wip-20/cf6-design-a.md, del BEGIN al COMMIT, LITERAL (C-GD1). */
const M36_BODY =
  `BEGIN;\n` +
  `SET LOCAL lock_timeout = '5s';\n` +
  `\n` +
  `-- (1) D-ARC-20: sin borrado duro de adjuntos (deja pasar la cascada desde Patient, pg_trigger_depth() > 1).\n` +
  `CREATE TRIGGER "PatientFile_no_hard_delete" BEFORE DELETE ON "PatientFile"\n` +
  `  FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete();\n` +
  `\n` +
  `-- (2) ZA-1: reabrir un turno cerrado de un «Import deshecho». Booking al final: su lock dura lo mínimo.\n` +
  `CREATE FUNCTION booking_reject_import_undone_reopen() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$\n` +
  `DECLARE r text;\n` +
  `BEGIN\n` +
  `  SELECT "archivedReason" INTO r FROM public."Patient"\n` +
  `   WHERE "id" = NEW."patientId" AND "tenantId" = NEW."tenantId" FOR KEY SHARE;\n` +
  `  IF r = 'import_undo' THEN RAISE EXCEPTION 'import-undone' USING ERRCODE = 'P0001', HINT = 'kinesoft:import-undone'; END IF;\n` +
  `  RETURN NEW;\n` +
  `END $$;\n` +
  `CREATE TRIGGER "Booking_reject_import_undone_reopen" BEFORE UPDATE OF "status" ON "Booking"\n` +
  `  FOR EACH ROW\n` +
  `  WHEN (OLD."status" IN ('CANCELLED', 'NO_SHOW') AND NEW."status" <> 'CANCELLED'\n` +
  `        AND NEW."status" IS DISTINCT FROM OLD."status" AND NEW."patientId" IS NOT NULL)\n` +
  `  EXECUTE FUNCTION booking_reject_import_undone_reopen();\n` +
  `\n` +
  `COMMIT;\n`;

describe.skipIf(!RUN)("[CF6-GD-MIG] M36: sin borrado duro de archivos y sin reabrir turnos de un «Import deshecho»", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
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
  const run = (x: Exec, sql: string, ...params: unknown[]) => attempt(x as Tx, () => x.$executeRawUnsafe(sql, ...params));

  /** Paciente VIVO de A (los turnos se cargan con la ficha viva: M33b rechaza el INSERT sobre un «Import deshecho»). */
  async function insertPatient(x: Exec): Promise<string> {
    const id = `gdm-p-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "updatedAt") VALUES ($1, $2, 'Paciente', 'Sintético', ${NOW})`,
      id,
      A.tenantId
    );
    return id;
  }
  /** Lo que hace el deshacer (como owner): la ficha pasa a «Import deshecho»; `manual` = archivada a mano, sin motivo. */
  async function archivePatient(x: Exec, id: string, kind: "undone" | "manual") {
    await x.$executeRawUnsafe(
      `UPDATE "Patient" SET "archivedAt" = ${NOW}, "archivedReason" = $2, "updatedAt" = ${NOW} WHERE id = $1`,
      id,
      kind === "undone" ? "import_undo" : null
    );
  }
  let slot = 0;
  /** Un turno en un horario propio (nunca choca con los únicos parciales), con el estado de arranque. */
  async function insertBooking(x: Exec, patientId: string | null, status: Status): Promise<string> {
    slot += 1;
    const id = `gdm-bk-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin",
         status, "idempotencyKey", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, ${NOW} + make_interval(days => 5, mins => $6::int), 45, $7::"BookingStatus", $8, ${NOW})`,
      id,
      A.tenantId,
      patientId,
      A.practitionerId,
      A.serviceId,
      slot,
      status,
      `gdm-${randomUUID()}`
    );
    return id;
  }
  const setStatus = (x: Exec, id: string, to: Status) =>
    run(x, `UPDATE "Booking" SET status = $2::"BookingStatus", "updatedAt" = ${NOW} WHERE id = $1`, id, to);
  async function insertFile(x: Exec, patientId: string): Promise<string> {
    const id = `gdm-f-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientFile" (id, "tenantId", "patientId", name, mime, "sizeBytes", "storageKey")
       VALUES ($1, $2, $3, 'estudio.pdf', 'application/pdf', 10, $4)`,
      id,
      A.tenantId,
      patientId,
      `${A.tenantId}/${id}`
    );
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG1] aditiva, en una tx con lock_timeout, el bloque de §A.2 literal, posterior a M33b; sha256 en PENDING y el de M33b intacto", () => {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, M36_NAME, "migration.sql"), "utf8");
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
    expect(sql).toMatch(/COMMIT;\s*$/);
    // C-GD1 (fuera de los comentarios: la cabecera dice «ningún DROP» y «sin CREATE OR REPLACE», y eso es el porqué).
    expect(sql).not.toMatch(/\bDROP\b|\bALTER\b|\bUPDATE "|CREATE OR REPLACE|CREATE TABLE|\bDELETE FROM\b|SET NOT NULL|CREATE (UNIQUE )?INDEX/i);
    expect(raw.slice(raw.indexOf("BEGIN;\n"))).toBe(M36_BODY);
    expect(raw.startsWith("-- M36 · cf6_guardas (tanda CF6a, ola W0a, sesión GD-MIG, 18-nov-2026; SOLA, encabeza su ola).\n")).toBe(true);
    for (const s of [
      "Por qué:",
      "ADITIVA: 1 función y 2 triggers",
      "Es el CUARTO trigger de Booking",
      "`migrate resolve --rolled-back 20261118120000_cf6_guardas`",
      "DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone",
    ]) {
      expect(raw, s).toContain(s);
    }
    // Después de M33b (que no se edita) y primera de las pendientes de CF6.
    expect(M36_NAME > M33B_NAME).toBe(true);
    expect(PENDING_MIGRATIONS[0]).toEqual({ key: "M36", name: M36_NAME, sha256: sha(M36_NAME) });
    expect(APPLIED_MIGRATIONS[APPLIED_MIGRATIONS.length - 1]).toEqual({ key: "M33b", name: M33B_NAME, sha256: M33B_SHA256 });
    expect(sha(M33B_NAME)).toBe(M33B_SHA256);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG2] Objetos
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG2] función INVOKER con su md5; 2 triggers exactos (con WHEN) y habilitados; Booking con 4, PatientFile con 2; M27 y M33b intactas", async () => {
    const fns = await db.$queryRaw<{ n: string; secdef: boolean; cfg: string | null; md5: string }[]>`
      SELECT proname AS n, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg, md5(prosrc) AS md5 FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname = ANY(${[...M36_PROCS, "pp_no_hard_delete", "booking_reject_import_undone"]}) ORDER BY 1`;
    expect(fns).toEqual([
      { n: "booking_reject_import_undone", secdef: false, cfg: "search_path=pg_catalog, public", md5: M33B_REJECT_MD5 },
      {
        n: "booking_reject_import_undone_reopen",
        secdef: false,
        cfg: "search_path=pg_catalog, public",
        md5: EXPECTED_MD5.booking_reject_import_undone_reopen,
      },
      { n: "pp_no_hard_delete", secdef: false, cfg: "search_path=pg_catalog, public", md5: PP_NO_HARD_DELETE_MD5 },
    ]);
    expect(EXPECTED_MD5.booking_reject_import_undone_reopen).toMatch(/^[0-9a-f]{32}$/);
    expect(EXPECTED_MD5.pp_no_hard_delete).toBe(PP_NO_HARD_DELETE_MD5);
    expect(EXPECTED_MD5.booking_reject_import_undone).toBe(M33B_REJECT_MD5);

    const trg = await db.$queryRaw<{ n: string; def: string; en: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def, tgenabled::text AS en FROM pg_trigger
       WHERE NOT tgisinternal AND tgname = ANY(${Object.keys(M36_TRIGGER_DEFS)}) ORDER BY 1`;
    expect(Object.fromEntries(trg.map((t) => [t.n, `${t.en} ${t.def}`]))).toEqual(
      Object.fromEntries(Object.entries(M36_TRIGGER_DEFS).map(([n, def]) => [n, `O ${def}`]))
    );
    expect(M36_TRIGGER_DEFS.Booking_reject_import_undone_reopen).toMatch(/ BEFORE UPDATE OF status ON public\."Booking" FOR EACH ROW WHEN \(/);

    const byTable = await db.$queryRaw<{ t: string; n: string }[]>`
      SELECT c.relname AS t, tg.tgname AS n FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
       WHERE NOT tg.tgisinternal AND c.relname IN ('Booking', 'PatientFile') ORDER BY 1, 2`;
    expect(byTable).toEqual([
      ...M36_BOOKING_TRIGGERS_AFTER.map((n) => ({ t: "Booking", n })),
      ...M36_PATIENT_FILE_TRIGGERS_AFTER.map((n) => ({ t: "PatientFile", n })),
    ]);
    expect(M36_BOOKING_TRIGGERS_AFTER).toEqual([...M33B_BOOKING_TRIGGERS_AFTER, "Booking_reject_import_undone_reopen"]);
    expect(M36_BOOKING_TRIGGERS_AFTER).toHaveLength(4);
    expect(M36_PATIENT_FILE_TRIGGERS_AFTER).toHaveLength(2);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG3] La matriz de C-GD2
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG3] reabrir un cerrado de un «Import deshecho» → P0001 import-undone; cerrar y lo que no reabre pasa (3 roles)", async () => {
    const REJECT: [Status, Status][] = [
      ["CANCELLED", "PENDING"],
      ["CANCELLED", "CONFIRMED"],
      ["CANCELLED", "COMPLETED"],
      ["CANCELLED", "NO_SHOW"],
      ["NO_SHOW", "PENDING"],
      ["NO_SHOW", "CONFIRMED"],
      ["NO_SHOW", "COMPLETED"],
    ];
    const PASS_UNDONE: [Status, Status][] = [
      ["CONFIRMED", "CANCELLED"],
      ["CONFIRMED", "NO_SHOW"],
      ["CONFIRMED", "COMPLETED"],
      ["PENDING", "CONFIRMED"],
      ["CANCELLED", "CANCELLED"],
      ["NO_SHOW", "NO_SHOW"],
      ["NO_SHOW", "CANCELLED"],
    ];
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const undone = await insertPatient(tx);
        const live = await insertPatient(tx);
        const manual = await insertPatient(tx);
        const rejects: { from: Status; to: Status; id: string }[] = [];
        for (const [from, to] of REJECT) rejects.push({ from, to, id: await insertBooking(tx, undone, from) });
        const passes: { from: Status; to: Status; id: string }[] = [];
        for (const [from, to] of PASS_UNDONE) passes.push({ from, to, id: await insertBooking(tx, undone, from) });
        // Para leer SQLSTATE + mensaje + HINT como los ve el mismo rol (GET STACKED DIAGNOSTICS), abajo.
        const probe = await insertBooking(tx, undone, "CANCELLED");
        const notes = await insertBooking(tx, undone, "CANCELLED");
        const guest = await insertBooking(tx, null, "CANCELLED");
        const liveC = await insertBooking(tx, live, "CANCELLED");
        const liveN = await insertBooking(tx, live, "NO_SHOW");
        const manualC = await insertBooking(tx, manual, "CANCELLED");
        const manualN = await insertBooking(tx, manual, "NO_SHOW");
        await archivePatient(tx, undone, "undone");
        await archivePatient(tx, manual, "manual");
        await as(tx, mode);
        const r: Record<string, { code: string; message: string }> = {};
        for (const b of rejects) r[`reject ${b.from}→${b.to}`] = await setStatus(tx, b.id, b.to);
        for (const b of passes) r[`pass ${b.from}→${b.to}`] = await setStatus(tx, b.id, b.to);
        r["pass notes (sin status)"] = await run(tx, `UPDATE "Booking" SET notes = 'x', "updatedAt" = ${NOW} WHERE id = $1`, notes);
        r["pass guest CANCELLED→CONFIRMED"] = await setStatus(tx, guest, "CONFIRMED");
        r["pass live CANCELLED→CONFIRMED"] = await setStatus(tx, liveC, "CONFIRMED");
        r["pass live NO_SHOW→CONFIRMED"] = await setStatus(tx, liveN, "CONFIRMED");
        r["pass manual CANCELLED→CONFIRMED"] = await setStatus(tx, manualC, "CONFIRMED");
        r["pass manual NO_SHOW→PENDING"] = await setStatus(tx, manualN, "PENDING");
        // El rechazo deja la fila como estaba (el SAVEPOINT volvió atrás SOLO esa sentencia).
        const still = await tx.$queryRawUnsafe<{ s: string }[]>(
          `SELECT status::text AS s FROM "Booking" WHERE id = ANY($1::text[]) ORDER BY id`,
          rejects.map((b) => b.id)
        );
        await tx.$executeRawUnsafe(`
          DO $$ DECLARE s text; h text; m text; BEGIN
            BEGIN
              UPDATE "Booking" SET status = 'CONFIRMED' WHERE id = '${probe}';
              PERFORM set_config('gdmig.diag', 'OK', true);
            EXCEPTION WHEN OTHERS THEN
              GET STACKED DIAGNOSTICS s = RETURNED_SQLSTATE, h = PG_EXCEPTION_HINT, m = MESSAGE_TEXT;
              PERFORM set_config('gdmig.diag', s || '|' || m || '|' || h, true);
            END;
          END $$`);
        const diag = await tx.$queryRawUnsafe<{ d: string | null }[]>(`SELECT current_setting('gdmig.diag', true) AS d`);
        return { r, still: still.map((x) => x.s).sort(), diag: diag[0].d };
      });
      for (const [k, v] of Object.entries(out.r)) {
        if (k.startsWith("reject")) {
          expect(v.code, `${mode} ${k}`).toBe("P0001");
          expect(v.message, `${mode} ${k}`).toMatch(/import-undone/);
        } else {
          expect(v.code, `${mode} ${k}: ${v.message}`).toBe("OK");
        }
      }
      expect(Object.keys(out.r).filter((k) => k.startsWith("reject"))).toHaveLength(REJECT.length);
      expect(out.still, mode).toEqual(REJECT.map(([from]) => from).sort());
      expect(out.diag, mode).toBe("P0001|import-undone|kinesoft:import-undone");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG4] Sin borrado duro de PatientFile
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG4] DELETE directo de PatientFile → P0001 en los 3 roles; borrar el Patient se lleva sus archivos; archivar pasa", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const p1 = await insertPatient(tx);
        const p2 = await insertPatient(tx);
        const f1 = await insertFile(tx, p1);
        const f2 = await insertFile(tx, p1);
        const g1 = await insertFile(tx, p2);
        const g2 = await insertFile(tx, p2);
        await as(tx, mode);
        const r = {
          deleteOne: await run(tx, `DELETE FROM "PatientFile" WHERE id = $1`, f1),
          deleteByPatient: await run(tx, `DELETE FROM "PatientFile" WHERE "patientId" = $1`, p1),
          archive: await run(
            tx,
            `UPDATE "PatientFile" SET "archivedAt" = ${NOW}, "archivedByUserId" = $2 WHERE id = $1`,
            f2,
            A.userId
          ),
          cascade: await run(tx, `DELETE FROM "Patient" WHERE id = $1`, p2),
        };
        await tx.$executeRawUnsafe(`RESET ROLE`);
        const left = await tx.$queryRawUnsafe<{ id: string; archived: boolean }[]>(
          `SELECT id, "archivedAt" IS NOT NULL AS archived FROM "PatientFile" WHERE id = ANY($1::text[])`,
          [f1, f2, g1, g2]
        );
        return { r, left: left.sort((a, b) => (a.id < b.id ? -1 : 1)), f1, f2 };
      });
      for (const k of ["deleteOne", "deleteByPatient"] as const) {
        expect(out.r[k].code, `${mode} ${k}`).toBe("P0001");
        expect(out.r[k].message, `${mode} ${k}`).toMatch(
          /PatientFile: no se borra en forma definitiva \(baja lógica: archivar, revocar o decidir\); DELETE rechazado/
        );
      }
      for (const k of ["archive", "cascade"] as const) expect(out.r[k].code, `${mode} ${k}: ${out.r[k].message}`).toBe("OK");
      // Los dos del paciente vivo siguen (uno archivado); los dos del paciente borrado se fueron con la cascada.
      expect(out.left, mode).toEqual(
        [
          { id: out.f1, archived: false },
          { id: out.f2, archived: true },
        ].sort((a, b) => (a.id < b.id ? -1 : 1))
      );
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG5] Mapeo del error real
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG5] el P0001 real de tx.booking.update (reabrir) → { kind: import-undone } → el copy; el del borrado de un archivo → null", async () => {
    const caught = await inTx(db, async (tx) => {
      const p = await insertPatient(tx);
      const cancelled = await insertBooking(tx, p, "CANCELLED");
      const noShow = await insertBooking(tx, p, "NO_SHOW");
      const file = await insertFile(tx, p);
      await archivePatient(tx, p, "undone");
      const viaPrisma = async (sp: string, fn: () => Promise<unknown>) => {
        await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
        const e = await fn().then(() => null, (err: unknown) => err);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
        return e;
      };
      return {
        reactivate: await viaPrisma("gdm5a", () =>
          tx.booking.update({ where: { id: cancelled }, data: { status: "CONFIRMED" }, select: { id: true } })
        ),
        undoNoShow: await viaPrisma("gdm5b", () =>
          tx.booking.updateMany({ where: { id: noShow, tenantId: A.tenantId }, data: { status: "CONFIRMED" } })
        ),
        deleteFile: await viaPrisma("gdm5c", () => tx.patientFile.delete({ where: { id: file } })),
        // Cerrar un turno de esa ficha (lo que hace el barrido del deshacer) sigue andando por Prisma.
        close: await viaPrisma("gdm5d", () =>
          tx.booking.update({ where: { id: noShow }, data: { status: "CANCELLED" }, select: { id: true } })
        ),
      };
    });
    expect(caught.reactivate).toBeInstanceOf(Error);
    expect(importUndoneDbRejection(caught.reactivate)).toEqual({ kind: "import-undone" });
    expect(caught.undoNoShow).toBeInstanceOf(Error);
    expect(importUndoneDbRejection(caught.undoNoShow)).toEqual({ kind: "import-undone" });
    expect(bookingRefsError({ kind: "import-undone" })).toBe(IMPORT_UNDONE_COPY);
    expect(caught.deleteFile).toBeInstanceOf(Error);
    expect(importUndoneDbRejection(caught.deleteFile)).toBeNull();
    expect(caught.close).toBeNull();
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG6] RLS, no-op y los gates del --pre
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG6] RLS ENABLE + FORCE y la policy de tenant de Booking y PatientFile, sin GRANTs a la Data API", async () => {
    const tables = ["Booking", "PatientFile"];
    const rls = await rlsState(db, tables);
    expect(rls.rel).toEqual(tables.map((relname) => ({ relname, rls: true, force: true })));
    expect(rls.pol).toEqual(
      tables.map((t) => ({ tablename: t, policyname: `${t}_tenant_isolation`, cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL }))
    );
    expect(rls.grants).toEqual([]);
  });

  it("[CF6-GD-MIG6] una sola fila en _prisma_migrations con el checksum; el --pre la ve «ya aplicada», saltea sus gates y 0 pendientes", async () => {
    const rows = await db.$queryRaw<{ c: string; done: boolean; rb: boolean }[]>`
      SELECT checksum AS c, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rb
        FROM _prisma_migrations WHERE migration_name = ${M36_NAME}`;
    expect(rows).toEqual([{ c: sha(M36_NAME), done: true, rb: false }]);
    const opts = { db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const pre = await runProdPrecheck(opts);
    const by = Object.fromEntries(pre.rows.map((r) => [r.id, r]));
    expect(by["pre.state.M36"]).toMatchObject({ status: "WARN", group: "M36" });
    expect(by["pre.state.M36"].detail).toMatch(/^ya aplicada .*: no hay nada que aplicar; sus prechecks se saltean$/);
    expect(by["pre.migrations.pending"]).toMatchObject({
      status: "PASS",
      // Desde W0b (M37) el título lista todas las pendientes de CF6, no solo M36.
      title: `Pendientes ⊆ ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} (M12..M33b ya aplicadas)`,
      detail: "0 pendientes (la base ya está al día)",
    });
    const gates = [
      "pre.M36.absent",
      "pre.M36.bookingTriggers",
      "pre.M36.lastMigration",
      "pre.M36.patientFileTriggers",
      "pre.M36.targets",
      "pre.M36.undoneOpen",
    ];
    expect(pre.rows.filter((r) => r.group === "M36").map((r) => r.id).sort()).toEqual([...gates, "pre.state.M36"].sort());
    for (const id of gates) expect(by[id], id).toMatchObject({ status: "SKIP", detail: "M36 ya aplicada" });
    expect(pre.rows.filter((r) => r.status === "FAIL" && !r.id.startsWith("pre.activity."))).toEqual([]);

    // Forzado (solo tests): con M36 puesta, los gates que miran «antes» caen con su motivo y ninguna consulta tira.
    const forced = await runProdPrecheck({ ...opts, evaluateApplied: true });
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    expect(f["pre.M36.absent"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M36.absent"].detail).toMatch(/función booking_reject_import_undone_reopen, trigger Booking_reject_import_undone_reopen, trigger PatientFile_no_hard_delete/);
    // En el Docker la última aplicada es la última pendiente de CF6 (M37 desde W0b), no M36.
    const lastLocal = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M36.lastMigration"]).toMatchObject({ status: "FAIL", detail: `última = ${lastLocal} (≠ ${M33B_NAME}): prod no está donde el runbook supone` });
    expect(f["pre.M36.targets"]).toMatchObject({
      status: "PASS",
      detail: `md5 = ${PP_NO_HARD_DELETE_MD5} · md5 = ${M33B_REJECT_MD5} · los 1 objetos existen`,
    });
    expect(f["pre.M36.bookingTriggers"].status).toBe("FAIL");
    expect(f["pre.M36.patientFileTriggers"].status).toBe("FAIL");
  });

  it("[CF6-GD-MIG6] los gates pre.M36.* con M36 deshecha (ROLLBACK): PASS; y undoneOpen da WARN con un turno abierto de un «Import deshecho»", async () => {
    const out = await inTx(db, async (tx) => {
      const p = await insertPatient(tx);
      const open = await insertBooking(tx, p, "CONFIRMED");
      const withM36 = {
        absent: await m36AbsentCheck(tx),
        booking: await m36BookingTriggersBeforeCheck(tx),
        file: await m36PatientFileTriggersBeforeCheck(tx),
      };
      await tx.$executeRawUnsafe(`DROP TRIGGER "PatientFile_no_hard_delete" ON "PatientFile"`);
      await tx.$executeRawUnsafe(`DROP TRIGGER "Booking_reject_import_undone_reopen" ON "Booking"`);
      await tx.$executeRawUnsafe(`DROP FUNCTION booking_reject_import_undone_reopen()`);
      const before = {
        absent: await m36AbsentCheck(tx),
        booking: await m36BookingTriggersBeforeCheck(tx),
        file: await m36PatientFileTriggersBeforeCheck(tx),
        targets: await m36TargetsCheck(tx),
      };
      const undoneBefore = await m36UndoneOpenCheck(tx);
      // Un turno abierto que quedó colgando de una ficha «Import deshecho» (lo que el deshacer no tendría que dejar).
      await archivePatient(tx, p, "undone");
      const undoneAfter = await m36UndoneOpenCheck(tx);
      return { withM36, before, undoneBefore, undoneAfter, open };
    });
    expect(out.withM36.absent.status).toBe("FAIL");
    expect(out.withM36.booking).toMatchObject({ status: "FAIL" });
    expect(out.withM36.file).toMatchObject({ status: "FAIL" });
    expect(out.before).toEqual({
      absent: { status: "PASS", detail: "ninguno de los 3 objetos existe todavía" },
      booking: { status: "PASS", detail: `Booking: ${M33B_BOOKING_TRIGGERS_AFTER.join(", ")}` },
      file: { status: "PASS", detail: "PatientFile: PatientFile_author_guard" },
      targets: { status: "PASS", detail: `md5 = ${PP_NO_HARD_DELETE_MD5} · md5 = ${M33B_REJECT_MD5} · los 1 objetos existen` },
    });
    // Informativo: en el Docker compartido puede haber restos de otras suites; con el forzado, el turno aparece en el WARN.
    expect(["PASS", "WARN"]).toContain(out.undoneBefore.status);
    expect(out.undoneAfter.status).toBe("WARN");
    expect(out.undoneAfter.detail).toMatch(/turnos abiertos de fichas «Import deshecho»/);
    if (!/más de 10/.test(out.undoneAfter.detail)) expect(out.undoneAfter.detail).toContain(out.open);
    // El ROLLBACK devolvió M36 entera.
    const [n] = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_trigger WHERE tgname IN ('PatientFile_no_hard_delete', 'Booking_reject_import_undone_reopen')`;
    expect(Number(n.n)).toBe(2);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-GD-MIG7] Precheck --post
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-GD-MIG7] --post: post.M36.* en PASS; post.M27.noHardDelete con 5 tablas y los bookingTriggers de M33/M34 con 4", async () => {
    const post = await runProdPrecheck({ db, mode: "post", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" });
    const by = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    expect(post.rows.filter((r) => r.group === "M36").map((r) => r.id).sort()).toEqual([
      "post.M36.functions",
      "post.M36.patientFileTriggers",
      "post.M36.triggers",
    ]);
    for (const id of [
      "post.M36.functions",
      "post.M36.triggers",
      "post.M36.patientFileTriggers",
      "post.M27.noHardDelete",
      "post.M33.bookingTriggers",
      "post.M34.bookingTriggers",
      "post.M33b.functions",
      "post.M33b.triggers",
      "post.migrate.status",
      "post.migrate.checksums",
    ]) {
      expect(by[id]?.status, `${id}: ${by[id]?.detail}`).toBe("PASS");
    }
    expect(by["post.M36.functions"].detail).toBe(
      `md5 = ${EXPECTED_MD5.booking_reject_import_undone_reopen} · INVOKER con search_path fijo: booking_reject_import_undone_reopen`
    );
    expect(by["post.M36.triggers"].detail).toBe(
      "PatientFile_no_hard_delete, Booking_reject_import_undone_reopen (el de Booking con el WHEN de la reapertura)"
    );
    expect(by["post.M36.patientFileTriggers"].detail).toBe("PatientFile: PatientFile_author_guard, PatientFile_no_hard_delete");
    expect(by["post.M27.noHardDelete"].detail).toBe(
      "5 triggers BEFORE DELETE: PatientUserProfile, PatientUserAddress, PatientExerciseShare, PortalLinkRequest, PatientFile · " +
        `md5 = ${PP_NO_HARD_DELETE_MD5}`
    );
    const four = `Booking: ${M36_BOOKING_TRIGGERS_AFTER.join(", ")}`;
    expect(by["post.M34.bookingTriggers"].detail).toBe(four);
    expect(by["post.M33.bookingTriggers"].detail).toMatch(new RegExp(`^${four} · `));
    expect(by["post.migrate.checksums"].detail).toMatch(
      new RegExp(`, M33b, ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} con el checksum verificado$`)
    );
    expect(post.failed).toBe(false);
  });
});

/**
 * M33b `20261117120000_bc_guardas_import_autor` · cierre del Bloque C, tanda CZ, ola W0, sesión CZ-MIG (15-nov).
 * Contrato: plan §35.3 «W0 · CZ-MIG» (decisión 1 de Martin del 15-nov: «M33b: sí, las dos partes»). SQL LITERAL de
 * `wip-20/bc-design-aus.md` §H-1 (rechazo de turnos para un «Import deshecho» + índice de REP-PERF-1) y §H-2 (el autor
 * clínico de un archivo o de un resumen no se reasigna).
 *
 * Qué se prueba (molde arc-mig / aus-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada caso
 * de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS aplicado— y
 * como `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma.
 *   [CZ-MIG1]  El archivo: aditivo (sin DROP / SET NOT NULL / ALTER COLUMN / UPDATE), BEGIN + lock_timeout + COMMIT, los
 *              cuerpos de §H-1 y §H-2 tal cual, timestamp posterior a M35, ÚLTIMA en PENDING_MIGRATIONS y su sha256.
 *   [CZ-MIG2]  Objetos: el índice exacto y válido; las 2 funciones INVOKER con search_path fijo y su md5 (= EXPECTED_MD5);
 *              los 3 triggers con su definición exacta (WHEN incluido) y habilitados; Booking con EXACTAMENTE 3 triggers.
 *   [CZ-MIG3]  Booking: INSERT y UPDATE de `patientId` hacia un «Import deshecho» → P0001 «import-undone» (HINT
 *              `kinesoft:import-undone`); un paciente vivo, un archivado A MANO y un turno sin paciente pasan; un turno que
 *              ya colgaba de la ficha antes del deshacer se sigue pudiendo cancelar y re-grabar con el mismo paciente.
 *   [CZ-MIG4]  Autor clínico: PatientFile NULL → valor pasa; valor → otro y valor → NULL se rechazan; re-grabar el mismo y
 *              tocar otras columnas pasa. PatientClinicalSummary: valor → otro se rechaza; editar el texto pasa.
 *   [CZ-MIG5]  RLS intacta: Booking, PatientFile, PatientClinicalSummary y PatientImportRow con ENABLE + FORCE y la misma
 *              policy de tenant; sin GRANTs a la Data API.
 *   [CZ-MIG6]  Re-aplicar es un no-op: una sola fila en _prisma_migrations, terminada, con el checksum del archivo; el
 *              `--pre` la ve «ya aplicada» (nada que aplicar) y 0 pendientes.
 *   [CZ-MIG7]  Mapeo: el error REAL que atraviesa Prisma → `importUndoneDbRejection` = { kind: "import-undone" } y
 *              `bookingRefsError` da el copy del contrato; otro P0001 (el guard del autor) o un error cualquiera → null.
 *   [CZ-MIG8]  Planes (el camino que la app no miraba): `createPlan` para un «Import deshecho» → rechazo con el copy, sin
 *              plan ni turnos.
 *   [CZ-MIG9]  Precheck contra el Docker: `post.M33b.*` en PASS; `post.M33.bookingTriggers` / `post.M34.bookingTriggers`
 *              con la lista ACUMULADA (3); `--pre` forzado corre su SQL sin errores y da FAIL nombrando lo que encontró.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`), salvo [CZ-MIG8] (la action real comitea; tenant efímero).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, inTx, rlsState, TENANT_QUAL } from "@/tests/helpers/migration-sql";
import { addPractitioner, createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { bookingRefsError, importUndoneDbRejection } from "@/lib/bookings-core";
import { createPlan, previewPlan } from "@/lib/plans";
import type { PlanCreateInput } from "@/lib/plans-types";
import {
  EXPECTED_MD5,
  M33B_BOOKING_TRIGGERS_AFTER,
  M33B_INDEX_DEFS,
  M33B_PROCS,
  M33B_TRIGGER_DEFS,
  PENDING_MIGRATIONS,
  m33bAbsentCheck,
  m33bBookingTriggersCheck,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Exec = Pick<Tx, "$executeRawUnsafe" | "$queryRawUnsafe">;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M33B_NAME = "20261117120000_bc_guardas_import_autor";
const M35_NAME = "20261116130000_bc_archivados_unicos";
const NOW = `(now() AT TIME ZONE 'UTC')`;
/** El copy del contrato de CZ-MIG (§35.3), literal. */
const IMPORT_UNDONE_COPY = "Ese paciente está en Archivados (importación deshecha). Restauralo antes de darle un turno.";
/** El texto del RAISE del guard del autor (§H-2, literal): `TG_TABLE_NAME` + la frase. */
const authorMsg = (t: string) => new RegExp(`${t}: el autor clínico no se cambia \\(la custodia va por grant\\); UPDATE rechazado`);

describe.skipIf(!RUN)("[CZ-MIG] M33b: guardas del «Import deshecho» y del autor clínico", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  /** Otro profesional de A (el «otro autor» de [CZ-MIG4]). */
  let A2: { userId: string; practitionerId: string };

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    A2 = await addPractitioner(db, A, "PRACTITIONER");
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

  /** Paciente de A: vivo, archivado a mano (archivedAt sin motivo) o «Import deshecho» (archivedAt + motivo). */
  async function insertPatient(x: Exec, kind: "live" | "manual" | "undone" = "live"): Promise<string> {
    const id = `czm-p-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "archivedAt", "archivedReason", "updatedAt")
       VALUES ($1, $2, 'Paciente', 'Sintético', ${kind === "live" ? "NULL" : NOW}, $3, ${NOW})`,
      id,
      A.tenantId,
      kind === "undone" ? "import_undo" : null
    );
    return id;
  }
  let slot = 0;
  const bookingSql = `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin",
       status, "idempotencyKey", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, ${NOW} + make_interval(days => 3, mins => $6::int), 45, 'CONFIRMED'::"BookingStatus", $7, ${NOW})`;
  function bookingArgs(patientId: string | null): unknown[] {
    slot += 1;
    return [`czm-bk-${uniqueSuffix()}`, A.tenantId, patientId, A.practitionerId, A.serviceId, slot, `czm-${randomUUID()}`];
  }
  async function insertFile(x: Exec, author: string | null): Promise<string> {
    const id = `czm-f-${uniqueSuffix()}`;
    const patientId = await insertPatient(x);
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientFile" (id, "tenantId", "patientId", name, mime, "sizeBytes", "storageKey", "authorPractitionerId")
       VALUES ($1, $2, $3, 'estudio.pdf', 'application/pdf', 10, $4, $5)`,
      id,
      A.tenantId,
      patientId,
      `${A.tenantId}/${id}`,
      author
    );
    return id;
  }
  async function insertSummary(x: Exec): Promise<string> {
    const id = `czm-s-${uniqueSuffix()}`;
    const patientId = await insertPatient(x);
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientClinicalSummary" (id, "tenantId", "patientId", "authorPractitionerId", notes, "updatedAt")
       VALUES ($1, $2, $3, $4, 'Notas sintéticas', ${NOW})`,
      id,
      A.tenantId,
      patientId,
      A.practitionerId
    );
    return id;
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG1] aditiva, en una tx con lock_timeout, los bloques §H-1 y §H-2 literales, después de M35 y ÚLTIMA; sha256 = PENDING", () => {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, M33B_NAME, "migration.sql"), "utf8");
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
    expect(sql).toMatch(/COMMIT;\s*$/);
    expect(sql).not.toMatch(/\bDROP\b|SET NOT NULL|ALTER (TABLE|COLUMN)|\bUPDATE "|\bDELETE\b|CREATE OR REPLACE|CREATE TABLE|CREATE UNIQUE/i);
    // §H-1, literal (bc-design-aus.md:1213-1225).
    expect(raw).toContain(
      `CREATE INDEX "PatientImportRow_batchId_resultPatientId_idx" ON "PatientImportRow"("batchId", "resultPatientId");\n` +
        `CREATE FUNCTION booking_reject_import_undone() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$\n` +
        `DECLARE r text;\n` +
        `BEGIN\n` +
        `  IF TG_OP = 'UPDATE' AND NEW."patientId" IS NOT DISTINCT FROM OLD."patientId" THEN RETURN NEW; END IF;\n` +
        `  SELECT "archivedReason" INTO r FROM public."Patient"\n` +
        `   WHERE "id" = NEW."patientId" AND "tenantId" = NEW."tenantId" FOR KEY SHARE;\n` +
        `  IF r = 'import_undo' THEN RAISE EXCEPTION 'import-undone' USING ERRCODE = 'P0001', HINT = 'kinesoft:import-undone'; END IF;\n` +
        `  RETURN NEW;\n` +
        `END $$;\n` +
        `CREATE TRIGGER "Booking_reject_import_undone" BEFORE INSERT OR UPDATE OF "patientId" ON "Booking"\n` +
        `  FOR EACH ROW WHEN (NEW."patientId" IS NOT NULL) EXECUTE FUNCTION booking_reject_import_undone();\n`
    );
    // §H-2, literal (bc-design-aus.md:1230-1244).
    expect(raw).toContain(
      `CREATE FUNCTION clinical_author_immutable_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$\n` +
        `BEGIN\n` +
        `  IF OLD."authorPractitionerId" IS NOT NULL AND NEW."authorPractitionerId" IS DISTINCT FROM OLD."authorPractitionerId" THEN\n` +
        `    RAISE EXCEPTION '%: el autor clínico no se cambia (la custodia va por grant); UPDATE rechazado', TG_TABLE_NAME;\n` +
        `  END IF;\n` +
        `  RETURN NEW;\n` +
        `END $$;\n` +
        `CREATE TRIGGER "PatientFile_author_guard" BEFORE UPDATE OF "authorPractitionerId" ON "PatientFile"\n` +
        `  FOR EACH ROW WHEN (OLD."authorPractitionerId" IS DISTINCT FROM NEW."authorPractitionerId")\n` +
        `  EXECUTE FUNCTION clinical_author_immutable_guard();\n` +
        `CREATE TRIGGER "PatientClinicalSummary_author_guard" BEFORE UPDATE OF "authorPractitionerId" ON "PatientClinicalSummary"\n` +
        `  FOR EACH ROW WHEN (OLD."authorPractitionerId" IS DISTINCT FROM NEW."authorPractitionerId")\n` +
        `  EXECUTE FUNCTION clinical_author_immutable_guard();\n`
    );
    // La cabecera dice el porqué, que es aditiva y que es el TERCER trigger de Booking (y que no se borra si migrate dev lo propone).
    for (const s of ["ADITIVA", "TERCER trigger de Booking", "NO borrar si `migrate diff` / `migrate dev` lo propone", "Por qué"]) {
      expect(raw, s).toContain(s);
    }
    // Posterior a M35 (M33 no se edita) y ÚLTIMA de la cadena.
    expect(M33B_NAME > M35_NAME).toBe(true);
    const sha = createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, M33B_NAME, "migration.sql"))).digest("hex");
    expect(PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1]).toEqual({ key: "M33b", name: M33B_NAME, sha256: sha });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG2] Objetos
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG2] el índice exacto y válido; 2 funciones INVOKER con su md5; 3 triggers exactos (con WHEN) y habilitados; Booking con 3", async () => {
    const idx = await db.$queryRaw<{ def: string; v: boolean }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname = 'PatientImportRow_batchId_resultPatientId_idx'`;
    expect(idx).toEqual([{ def: M33B_INDEX_DEFS.PatientImportRow_batchId_resultPatientId_idx, v: true }]);

    const fns = await db.$queryRaw<{ n: string; secdef: boolean; cfg: string | null; md5: string }[]>`
      SELECT proname AS n, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg, md5(prosrc) AS md5 FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname = ANY(${[...M33B_PROCS]}) ORDER BY 1`;
    expect(fns).toEqual([
      { n: "booking_reject_import_undone", secdef: false, cfg: "search_path=pg_catalog, public", md5: EXPECTED_MD5.booking_reject_import_undone },
      { n: "clinical_author_immutable_guard", secdef: false, cfg: "search_path=pg_catalog, public", md5: EXPECTED_MD5.clinical_author_immutable_guard },
    ]);
    expect(EXPECTED_MD5.booking_reject_import_undone).toMatch(/^[0-9a-f]{32}$/);
    expect(EXPECTED_MD5.clinical_author_immutable_guard).toMatch(/^[0-9a-f]{32}$/);

    const trg = await db.$queryRaw<{ n: string; def: string; en: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def, tgenabled::text AS en FROM pg_trigger
       WHERE NOT tgisinternal AND tgname = ANY(${Object.keys(M33B_TRIGGER_DEFS)}) ORDER BY 1`;
    expect(Object.fromEntries(trg.map((t) => [t.n, `${t.en} ${t.def}`]))).toEqual(
      Object.fromEntries(Object.entries(M33B_TRIGGER_DEFS).map(([n, def]) => [n, `O ${def}`]))
    );
    for (const def of Object.values(M33B_TRIGGER_DEFS)) expect(def).toMatch(/ FOR EACH ROW WHEN \(/);

    const byTable = await db.$queryRaw<{ t: string; n: string }[]>`
      SELECT c.relname AS t, tg.tgname AS n FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
       WHERE NOT tg.tgisinternal AND c.relname IN ('Booking', 'PatientFile', 'PatientClinicalSummary') ORDER BY 1, 2`;
    expect(byTable).toEqual([
      ...M33B_BOOKING_TRIGGERS_AFTER.map((n) => ({ t: "Booking", n })),
      { t: "PatientClinicalSummary", n: "PatientClinicalSummary_author_guard" },
      { t: "PatientFile", n: "PatientFile_author_guard" },
    ]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG3] Booking_reject_import_undone
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG3] INSERT y UPDATE de patientId hacia un «Import deshecho» → P0001 import-undone; vivo, archivado a mano y sin paciente pasan (3 roles)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const live = await insertPatient(tx, "live");
        const manual = await insertPatient(tx, "manual");
        const undone = await insertPatient(tx, "undone");
        // Un turno que YA colgaba de la ficha antes del deshacer (el barrido lo deja KEPT o lo cancela): se fija acá como
        // owner, y después la ficha pasa a «Import deshecho».
        const before = bookingArgs(live);
        await tx.$executeRawUnsafe(bookingSql, ...before);
        const keptPatient = live;
        await as(tx, mode);
        const r = {
          insertUndone: await run(tx, bookingSql, ...bookingArgs(undone)),
          insertLive: await run(tx, bookingSql, ...bookingArgs(live)),
          insertManual: await run(tx, bookingSql, ...bookingArgs(manual)),
          insertGuest: await run(tx, bookingSql, ...bookingArgs(null)),
          updateToUndone: await run(tx, `UPDATE "Booking" SET "patientId" = $2 WHERE id = $1`, before[0], undone),
          updateToManual: await run(tx, `UPDATE "Booking" SET "patientId" = $2 WHERE id = $1`, before[0], manual),
          updateBack: await run(tx, `UPDATE "Booking" SET "patientId" = $2 WHERE id = $1`, before[0], keptPatient),
        };
        // La ficha del turno pasa a «Import deshecho» (como owner: es lo que hace el deshacer) y el turno se sigue tocando.
        await tx.$executeRawUnsafe(`RESET ROLE`);
        await tx.$executeRawUnsafe(
          `UPDATE "Patient" SET "archivedAt" = ${NOW}, "archivedReason" = 'import_undo', "updatedAt" = ${NOW} WHERE id = $1`,
          keptPatient
        );
        await as(tx, mode);
        const r2 = {
          sameValue: await run(tx, `UPDATE "Booking" SET "patientId" = "patientId", notes = 'x' WHERE id = $1`, before[0]),
          cancel: await run(
            tx,
            `UPDATE "Booking" SET status = 'CANCELLED'::"BookingStatus", "cancelSource" = 'STAFF', "updatedAt" = ${NOW} WHERE id = $1`,
            before[0]
          ),
        };
        const left = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "Booking" WHERE "patientId" = $1`, undone);
        return { ...r, ...r2, leftOnUndone: Number(left[0].n) };
      });
      expect(out.insertUndone.code, `${mode} insertUndone`).toBe("P0001");
      expect(out.insertUndone.message, mode).toMatch(/import-undone/);
      expect(out.updateToUndone.code, `${mode} updateToUndone`).toBe("P0001");
      expect(out.updateToUndone.message, mode).toMatch(/import-undone/);
      for (const k of ["insertLive", "insertManual", "insertGuest", "updateToManual", "updateBack", "sameValue", "cancel"] as const) {
        expect(out[k].code, `${mode} ${k}: ${out[k].message}`).toBe("OK");
      }
      expect(out.leftOnUndone, mode).toBe(0);
    }
  });

  it("[CZ-MIG3] el rechazo lleva SQLSTATE P0001 y HINT kinesoft:import-undone (GET STACKED DIAGNOSTICS)", async () => {
    const out = await inTx(db, async (tx) => {
      const undone = await insertPatient(tx, "undone");
      const [id, tenantId, , practitionerId, serviceId, , key] = bookingArgs(undone) as string[];
      await tx.$executeRawUnsafe(`
        DO $$ DECLARE s text; h text; m text; BEGIN
          BEGIN
            INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status,
                                   "idempotencyKey", "updatedAt")
            VALUES ('${id}', '${tenantId}', '${undone}', '${practitionerId}', '${serviceId}', ${NOW} + interval '9 days', 45,
                    'CONFIRMED', '${key}', ${NOW});
          EXCEPTION WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS s = RETURNED_SQLSTATE, h = PG_EXCEPTION_HINT, m = MESSAGE_TEXT;
            PERFORM set_config('czmig.diag', s || '|' || m || '|' || h, true);
          END;
        END $$`);
      return tx.$queryRawUnsafe<{ d: string | null }[]>(`SELECT current_setting('czmig.diag', true) AS d`);
    });
    expect(out[0].d).toBe("P0001|import-undone|kinesoft:import-undone");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG4] Autor clínico
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG4] PatientFile: NULL → valor pasa; valor → otro / NULL se rechaza; mismo valor y otras columnas pasan. Summary: valor → otro se rechaza (3 roles)", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        const orphan = await insertFile(tx, null);
        const authored = await insertFile(tx, A.practitionerId);
        const summary = await insertSummary(tx);
        await as(tx, mode);
        return {
          fileNullToValue: await run(tx, `UPDATE "PatientFile" SET "authorPractitionerId" = $2 WHERE id = $1`, orphan, A.practitionerId),
          fileReassign: await run(tx, `UPDATE "PatientFile" SET "authorPractitionerId" = $2 WHERE id = $1`, authored, A2.practitionerId),
          fileToNull: await run(tx, `UPDATE "PatientFile" SET "authorPractitionerId" = NULL WHERE id = $1`, authored),
          fileSame: await run(tx, `UPDATE "PatientFile" SET "authorPractitionerId" = $2 WHERE id = $1`, authored, A.practitionerId),
          fileOther: await run(tx, `UPDATE "PatientFile" SET name = 'renombrado.pdf' WHERE id = $1`, authored),
          // El que pasó de NULL a A ya tiene autor: de ahí en más tampoco cambia.
          fileAfterAdopt: await run(tx, `UPDATE "PatientFile" SET "authorPractitionerId" = $2 WHERE id = $1`, orphan, A2.practitionerId),
          summaryReassign: await run(
            tx,
            `UPDATE "PatientClinicalSummary" SET "authorPractitionerId" = $2 WHERE id = $1`,
            summary,
            A2.practitionerId
          ),
          summaryText: await run(tx, `UPDATE "PatientClinicalSummary" SET notes = 'Otra nota', "updatedAt" = ${NOW} WHERE id = $1`, summary),
          summarySame: await run(tx, `UPDATE "PatientClinicalSummary" SET "authorPractitionerId" = "authorPractitionerId" WHERE id = $1`, summary),
          authorNow: await tx.$queryRawUnsafe<{ a: string | null }[]>(`SELECT "authorPractitionerId" AS a FROM "PatientFile" WHERE id = $1`, authored),
        };
      });
      for (const k of ["fileReassign", "fileToNull", "fileAfterAdopt"] as const) {
        expect(out[k].code, `${mode} ${k}`).toBe("P0001");
        expect(out[k].message, `${mode} ${k}`).toMatch(authorMsg("PatientFile"));
      }
      expect(out.summaryReassign.code, mode).toBe("P0001");
      expect(out.summaryReassign.message, mode).toMatch(authorMsg("PatientClinicalSummary"));
      for (const k of ["fileNullToValue", "fileSame", "fileOther", "summaryText", "summarySame"] as const) {
        expect(out[k].code, `${mode} ${k}: ${out[k].message}`).toBe("OK");
      }
      expect(out.authorNow, mode).toEqual([{ a: A.practitionerId }]);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG5] RLS intacta
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG5] RLS ENABLE + FORCE y la policy de tenant de las 4 tablas tocadas, sin GRANTs a la Data API", async () => {
    const tables = ["Booking", "PatientClinicalSummary", "PatientFile", "PatientImportRow"];
    const rls = await rlsState(db, tables);
    expect(rls.rel).toEqual(tables.map((relname) => ({ relname, rls: true, force: true })));
    expect(rls.pol).toEqual(
      tables.map((t) => ({ tablename: t, policyname: `${t}_tenant_isolation`, cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL }))
    );
    expect(rls.grants).toEqual([]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG6] Re-aplicar es un no-op
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG6] una sola fila en _prisma_migrations con el checksum del archivo; el --pre la da «ya aplicada» y 0 pendientes", async () => {
    const rows = await db.$queryRaw<{ c: string; done: boolean; rb: boolean }[]>`
      SELECT checksum AS c, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rb
        FROM _prisma_migrations WHERE migration_name = ${M33B_NAME}`;
    expect(rows).toEqual([{ c: PENDING_MIGRATIONS.find((m) => m.key === "M33b")!.sha256, done: true, rb: false }]);
    const pre = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" });
    expect(pre.rows.find((r) => r.id === "pre.state.M33b")).toMatchObject({ status: "WARN" });
    expect(pre.rows.find((r) => r.id === "pre.state.M33b")?.detail).toMatch(/^ya aplicada .*no hay nada que aplicar/);
    expect(pre.rows.find((r) => r.id === "pre.migrations.pending")).toMatchObject({ status: "PASS" });
    expect(pre.rows.find((r) => r.id === "pre.migrations.pending")?.detail).toMatch(/^0 pendientes/);
    for (const id of ["pre.M33b.absent", "pre.M33b.lastMigration", "pre.M33b.bookingTriggers"]) {
      expect(pre.rows.find((r) => r.id === id)?.status, id).toBe("SKIP");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG7] Mapeo del error
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG7] el P0001 real que atraviesa Prisma → { kind: import-undone } → el copy del contrato; otro P0001 u otro error → null", async () => {
    const caught = await inTx(db, async (tx) => {
      const undone = await insertPatient(tx, "undone");
      const authored = await insertFile(tx, A.practitionerId);
      const viaClient = await tx.$executeRawUnsafe(`SAVEPOINT czm7`).then(() =>
        tx.booking
          .create({
            data: {
              tenantId: A.tenantId,
              patientId: undone,
              practitionerId: A.practitionerId,
              serviceId: A.serviceId,
              scheduledFor: new Date(Date.now() + 5 * 86_400_000),
              durationMin: 45,
              status: "CONFIRMED",
              idempotencyKey: `czm-${randomUUID()}`,
            },
          })
          .then(() => null, (e: unknown) => e)
      );
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT czm7`);
      const viaRaw = await tx
        .$executeRawUnsafe(`SAVEPOINT czm7b`)
        .then(() => tx.$executeRawUnsafe(bookingSql, ...bookingArgs(undone)).then(() => null, (e: unknown) => e));
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT czm7b`);
      const author = await tx
        .$executeRawUnsafe(`SAVEPOINT czm7c`)
        .then(() =>
          tx.patientFile.update({ where: { id: authored }, data: { authorPractitionerId: A2.practitionerId } }).then(() => null, (e: unknown) => e)
        );
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT czm7c`);
      return { viaClient, viaRaw, author };
    });
    expect(caught.viaClient).toBeInstanceOf(Error);
    expect(importUndoneDbRejection(caught.viaClient)).toEqual({ kind: "import-undone" });
    expect(importUndoneDbRejection(caught.viaRaw)).toEqual({ kind: "import-undone" });
    expect(bookingRefsError({ kind: "import-undone" })).toBe(IMPORT_UNDONE_COPY);
    // El otro P0001 de M33b (el guard del autor) no es este rechazo.
    expect(caught.author).toBeInstanceOf(Error);
    expect(importUndoneDbRejection(caught.author)).toBeNull();
    expect(importUndoneDbRejection(new Error("import-undone"))).toBeNull();
    expect(importUndoneDbRejection(null)).toBeNull();
    // Un error de Prisma con el texto pero con OTRO SQLSTATE no se toma por este (el texto solo no alcanza).
    const other = new Prisma.PrismaClientKnownRequestError("db error: ERROR: import-undone (SQLSTATE 23505)", {
      code: "P2010",
      clientVersion: "x",
    });
    expect(importUndoneDbRejection(other)).toBeNull();
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG8] Planes: el camino que la app no miraba
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG8] createPlan para un «Import deshecho» → rechazo con el copy, sin plan ni turnos (antes: plan con turnos colgando de una ficha archivada)", async () => {
    const p = await db.patient.create({
      data: { tenantId: A.tenantId, firstName: "Paciente", lastName: `Deshecho ${uniqueSuffix()}`, assignedPractitionerId: null },
      select: { id: true },
    });
    await db.patient.update({ where: { id: p.id }, data: { archivedAt: new Date(), archivedReason: "import_undo" } });
    asUser(A.userId);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId: p.id,
      discipline: "KINESIOLOGY",
      practitionerId: A.practitionerId,
      serviceId: A.serviceId,
      locationId: null,
      schedule: { v: 1, frequency: "weekly", slots: [{ dow: 1, startMin: 600 }] },
      startDayKey: "2030-03-04",
      totalSessions: 2,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: 500_000 },
      rows: [],
      stateToken: "x",
    };
    const pv = await previewPlan(input);
    if (!pv.ok) throw new Error(`previewPlan: ${pv.error}`);
    const res = await createPlan({
      ...input,
      stateToken: pv.preview.stateToken,
      rows: pv.preview.rows.map((r) => ({ index: r.index, kind: "create" as const })),
    });
    expect(res).toMatchObject({ ok: false, error: IMPORT_UNDONE_COPY });
    expect(await db.treatmentProgram.count({ where: { patientId: p.id } })).toBe(0);
    expect(await db.booking.count({ where: { patientId: p.id } })).toBe(0);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CZ-MIG9] Precheck contra el Docker
  // ═══════════════════════════════════════════════════════════════════
  it("[CZ-MIG9] --post: post.M33b.* en PASS y los bookingTriggers de M33/M34 con la lista acumulada; --pre forzado da su veredicto real", async () => {
    const opts = { db, migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const post = await runProdPrecheck({ ...opts, mode: "post" });
    const by = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    expect(post.rows.filter((r) => r.group === "M33b").map((r) => r.id).sort()).toEqual([
      "post.M33b.functions",
      "post.M33b.objects",
      "post.M33b.triggers",
    ]);
    for (const id of ["post.M33b.objects", "post.M33b.triggers", "post.M33b.functions", "post.M33.bookingTriggers", "post.M34.bookingTriggers"]) {
      expect(by[id]?.status, `${id}: ${by[id]?.detail}`).toBe("PASS");
    }
    expect(by["post.M33b.objects"].detail).toBe("los 2 objetos existen · índice válido y con la definición del SQL de M33b");
    expect(by["post.M33b.triggers"].detail).toBe(
      "Booking_reject_import_undone, PatientFile_author_guard, PatientClinicalSummary_author_guard (cada uno con su WHEN)"
    );
    expect(by["post.M33b.functions"].detail).toBe(
      `md5 = ${EXPECTED_MD5.booking_reject_import_undone} · md5 = ${EXPECTED_MD5.clinical_author_immutable_guard} · ` +
        "INVOKER con search_path fijo: booking_reject_import_undone, clinical_author_immutable_guard"
    );
    const three = "Booking: Booking_close_stamp, Booking_import_autoassign, Booking_reject_import_undone";
    expect(by["post.M34.bookingTriggers"].detail).toBe(three);
    expect(by["post.M33.bookingTriggers"].detail).toMatch(new RegExp(`^${three} · `));

    const forced = await runProdPrecheck({ ...opts, mode: "pre", evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    // En el Docker ya está aplicada: los «no existe» dan FAIL nombrando lo que encontraron.
    expect(f["pre.M33b.absent"].status).toBe("FAIL");
    for (const n of [
      "función booking_reject_import_undone",
      "función clinical_author_immutable_guard",
      "PatientImportRow_batchId_resultPatientId_idx",
      "Booking_reject_import_undone",
      "PatientFile_author_guard",
      "PatientClinicalSummary_author_guard",
    ]) {
      expect(f["pre.M33b.absent"].detail).toContain(n);
    }
    // La última aplicada es M33b (en prod, antes del deploy, M24): FAIL contra M35.
    expect(f["pre.M33b.lastMigration"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M33b.lastMigration"].detail).toContain(`última = ${M33B_NAME} (≠ ${M35_NAME})`);
    // Booking ya tiene el tercero: «exactamente los 2 de M33» da FAIL nombrando los 3.
    expect(f["pre.M33b.bookingTriggers"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M33b.bookingTriggers"].detail).toContain(
      "Booking tiene [Booking_close_stamp, Booking_import_autoassign, Booking_reject_import_undone] (≠ [Booking_close_stamp, Booking_import_autoassign])"
    );
  });

  it("[CZ-MIG9] pre.M33b.absent / bookingTriggers dan PASS con el estado de antes de M33b y FAIL con un trigger de más (ROLLBACK)", async () => {
    const out = await inTx(db, async (tx) => {
      // El estado de prod en la ventana, justo antes de M33b (M30 y M33 ya aplicadas por el mismo deploy).
      await tx.$executeRawUnsafe(`DROP TRIGGER "Booking_reject_import_undone" ON "Booking"`);
      await tx.$executeRawUnsafe(`DROP TRIGGER "PatientFile_author_guard" ON "PatientFile"`);
      await tx.$executeRawUnsafe(`DROP TRIGGER "PatientClinicalSummary_author_guard" ON "PatientClinicalSummary"`);
      await tx.$executeRawUnsafe(`DROP FUNCTION booking_reject_import_undone()`);
      await tx.$executeRawUnsafe(`DROP FUNCTION clinical_author_immutable_guard()`);
      await tx.$executeRawUnsafe(`DROP INDEX "PatientImportRow_batchId_resultPatientId_idx"`);
      const absentBefore = await m33bAbsentCheck(tx);
      const triggersBefore = await m33bBookingTriggersCheck(tx, { m30Pending: false, m33Pending: false });
      // Prod hoy (M30 y M33 pendientes en el mismo deploy): Booking sin triggers. Con los de M30/M33 presentes, FAIL.
      const triggersAllPendingWrong = await m33bBookingTriggersCheck(tx, { m30Pending: true, m33Pending: true });
      // Un trigger a mano en Booking → FAIL nombrándolo.
      await tx.$executeRawUnsafe(
        `CREATE TRIGGER "Booking_a_mano" BEFORE UPDATE OF notes ON "Booking" FOR EACH ROW EXECUTE FUNCTION booking_close_stamp()`
      );
      const triggersExtra = await m33bBookingTriggersCheck(tx, { m30Pending: false, m33Pending: false });
      return { absentBefore, triggersBefore, triggersAllPendingWrong, triggersExtra };
    });
    expect(out.absentBefore).toEqual({
      status: "PASS",
      detail: "ninguno de los 6 objetos existe todavía (2 funciones, el índice y los 3 triggers)",
    });
    expect(out.triggersBefore).toEqual({ status: "PASS", detail: "solo Booking_close_stamp, Booking_import_autoassign" });
    expect(out.triggersAllPendingWrong.status).toBe("FAIL");
    expect(out.triggersAllPendingWrong.detail).toContain("(≠ [ninguno])");
    expect(out.triggersExtra.status).toBe("FAIL");
    expect(out.triggersExtra.detail).toContain("Booking_a_mano");
  });
});

/**
 * M39 `20261121120000_cf6_supresion` · tanda CF6c, ola W0, sesión SUP-MIG (21-nov). Contrato: §C.2 de
 * `wip-20/cf6-design-sup-leg.md` (SQL LITERAL, el párrafo de `schema.prisma` y los «Gates de precheck»), las enmiendas
 * P0C-1..P0C-7 de §C.00 y los tests de §C.6. ADR-054 (supresión a pedido del titular, Ley 25.326 art. 16).
 * Una tabla SERVICE_ONLY (`PatientErasureRequest`: constancia y estado del pedido; sin PHI), 6 CHECK (la forma de cada
 * estado; P0C-2), 1 FK RESTRICT a SupportThread, la PK y 5 índices (3 únicos PARCIALES), 1 función y 2 triggers (nunca se
 * borra, identidad inmutable, CLOSED congelado, EXECUTED solo los 2 sellos una vez), ENABLE + FORCE sin policies. No toca
 * pp_no_hard_delete().
 *
 * Qué se prueba (molde cf6-psm-mig / cf6-ejp-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada
 * caso de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_service` —el canal que la
 * escribe— y como `kinesoft_app` con `asApp` —RLS aplicado: SERVICE_ONLY = 0 filas e INSERT rechazado—). SQL crudo con
 * columnas explícitas: el test prueba la BASE, no el schema de Prisma (salvo [CF6-MIG39-2], que mira además el cliente).
 *   [CF6-MIG39-1] El archivo: aditivo (fuera de los comentarios: sin DROP, UPDATE / DELETE de datos, GRANT, SET NOT NULL, NOT
 *                 VALID, CREATE OR REPLACE ni POLICY; el único ALTER TABLE es el ENABLE / FORCE de la tabla nueva), BEGIN +
 *                 lock_timeout + COMMIT, la cabecera del porqué, posterior a M38, cuarta de las pendientes con su sha256; el
 *                 md5 del cuerpo del guard = el previsto en C.00.2 = EXPECTED_MD5.
 *   [CF6-MIG39-2] Objetos con su definición exacta (22 columnas, 6 CHECK, FK, la PK y 5 índices con el WHERE de los 3
 *                 parciales, 2 triggers, la función con md5, INVOKER y search_path), RLS ENABLE + FORCE con CERO policies,
 *                 DEFAULT PRIVILEGES para los 2 roles y 0 GRANT a la Data API; `schema.prisma` con el modelo, la relación y el
 *                 bloque «CF6 M39: DRIFT ACEPTADO»; el cliente de Prisma generado lo conoce.
 *   [CF6-MIG39-3] Cada CHECK rechaza su caso (23514 con el NOMBRE del CHECK en el mensaje —INT-W1, W0-REV-1—; NULL en
 *                 `status` → 23502) y la forma válida de cada estado pasa, como owner y como kinesoft_service; kinesoft_app no
 *                 inserta nada (42501, también con `status` NULL: W0-REV-3).
 *   [CF6-MIG39-4] El guard (cada P0001 con el texto de SU rama, W0-REV-1): DELETE y TRUNCATE → P0001 al owner; el service
 *                 muere antes con 42501 en TRUNCATE (no tiene el privilegio, W0-REV-3); identidad inmutable; CLOSED congelado
 *                 (ni el `updatedAt`); EXECUTED admite solo `authDeletedAt` / `noticeSentAt` UNA vez; la base no restringe las
 *                 transiciones (P0C-H21: las hace el CAS de la app). kinesoft_app no ve ni toca filas (0 filas).
 *   [CF6-MIG39-5] Únicos parciales: segundo pedido vivo por cuenta o por ticket → 23505; segundo EXECUTED de la cuenta → 23505;
 *                 los CLOSED no cuentan. FK: ticket inexistente → 23503; el ticket con un pedido no se borra (23503). El
 *                 helper `tests/helpers/erasure-cleanup.ts` limpia un pedido COMITEADO y su hilo (P0C-7).
 *   [CF6-MIG39-6] Precheck: `--post` con los `post.M39.*` en PASS y su detalle exacto (pp_no_hard_delete intacta); `--pre` con
 *                 M39 «ya aplicada» y sus gates en SKIP; con `evaluateApplied` no tira y `absent` / `lastMigration` caen; con
 *                 M39 DESHECHA en ROLLBACK los `pre.M39.*` dan PASS; cada `post.M39.*` cae con su rotura;
 *                 `pre.M39.info` cuenta con fixtures; `pre.LEG.portalTerms` PASS en el Docker y FAIL con una cuenta «e2e».
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`), salvo el caso del helper de limpieza (comitea y limpia).
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, constraintDefs, inTx, rlsState } from "@/tests/helpers/migration-sql";
import { cleanupErasureRequests } from "@/tests/helpers/erasure-cleanup";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  collectRolesChecks,
  EXPECTED_MD5,
  legPortalTermsCheck,
  M39_CHECK_DEFS,
  M39_COLUMN_SHAPE,
  M39_FK_DEFS,
  M39_INDEX_DEFS,
  M39_TRIGGER_DEFS,
  m39AbsentCheck,
  m39ChecksCheck,
  m39GuardCheck,
  m39IndexesCheck,
  m39Info,
  m39InfoCheck,
  m39ObjectsCheck,
  m39RlsCheck,
  m39SupportThreadCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
  withReadOnlyTx,
} from "@/scripts/lib/prod-precheck-core";
import { LEGAL_VERSION } from "@/lib/legal";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_service", "kinesoft_app"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M39_NAME = "20261121120000_cf6_supresion";
const M38_NAME = "20261120120000_cf6_plan_sena_multa";
/** md5 del cuerpo de patient_erasure_request_guard() previsto en C.00.2 (texto entre los `$$` del SQL literal). */
const GUARD_MD5 = "6371257304f762b236cf2d8d34e464b4";
/** md5 de pp_no_hard_delete() de M27 (M39 dice no tocarla). */
const PP_NO_HARD_DELETE_MD5 = "cb3b6ac325a83c73be10b128643e9389";
const readSql = (name: string) => readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const PRECHECK = { mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
const HEX64 = () => randomBytes(32).toString("hex");

/** Un valor de columna: parámetro, o un fragmento de SQL crudo (`now()`, un cast). */
type V = string | number | null | { raw: string };
type Row = Record<string, V>;

describe.skipIf(!RUN)("[CF6-MIG39] M39: PatientErasureRequest (constancia del pedido de supresión, SERVICE_ONLY)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    // Un consultorio solo para el GUC de kinesoft_app (la tabla no tiene tenantId: ningún GUC la abre).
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
  /** Un ticket LEAD de privacidad (lo que crea `requestAccountErasure` o el formulario de /contacto), como owner. */
  async function leadThread(tx: Tx): Promise<string> {
    const id = `supm-t-${uniqueSuffix()}`;
    await tx.$executeRawUnsafe(
      `INSERT INTO "SupportThread" (id, kind, subject, "leadName", "leadEmail", source, "updatedAt")
       VALUES ($1, 'LEAD', 'Privacidad · Pedido de supresión', 'Persona sintética', 'sintetica@example.test', 'PRIVACY', now())`,
      id
    );
    return id;
  }
  /** Las columnas mínimas de cada estado (lo que exigen los CHECK). */
  const STATE: Record<string, Row> = {
    OPEN: { status: "OPEN" },
    AWAITING: {
      status: "AWAITING",
      confirmTokenHash: HEX64(),
      confirmSentAt: { raw: "now()" },
      confirmExpiresAt: { raw: "now() + interval '72 hours'" },
      confirmSends: 1,
    },
    CONFIRMED: { status: "CONFIRMED", identityVia: "EMAIL_LINK", confirmedAt: { raw: "now()" } },
    EXECUTED: {
      status: "EXECUTED",
      identityVia: "PORTAL_SESSION",
      confirmedAt: { raw: "now()" },
      executedAt: { raw: "now()" },
      executedByUserId: "superadmin-sintetico",
      result: { raw: `'{"v": 1}'::jsonb` },
    },
    CLOSED: { status: "CLOSED", closedAt: { raw: "now()" }, closeReason: "withdrawn" },
  };
  function insertSql(o: Row): { id: string; sql: string; params: unknown[] } {
    const id = `supm-${uniqueSuffix()}`;
    const row: Row = { id, userId: `supm-u-${uniqueSuffix()}`, ...o, updatedAt: { raw: "now()" } };
    const cols: string[] = [];
    const vals: string[] = [];
    const params: unknown[] = [];
    for (const [k, v] of Object.entries(row)) {
      cols.push(`"${k}"`);
      if (v !== null && typeof v === "object") vals.push(v.raw);
      else {
        params.push(v);
        vals.push(`$${params.length}`);
      }
    }
    return { id, sql: `INSERT INTO "PatientErasureRequest" (${cols.join(", ")}) VALUES (${vals.join(", ")})`, params };
  }
  /** INSERT en un SAVEPOINT: devuelve el SQLSTATE (u «OK») y el id. */
  async function ins(tx: Tx, o: Row) {
    const q = insertSql(o);
    const r = await attempt(tx, () => tx.$executeRawUnsafe(q.sql, ...q.params));
    return { id: q.id, code: r.code, message: r.message };
  }
  const run = (tx: Tx, sql: string, ...params: unknown[]) => attempt(tx, () => tx.$executeRawUnsafe(sql, ...params));

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG39-1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG39-1] aditiva, en una tx con lock_timeout; cabecera del porqué; posterior a M38; cuarta pendiente con su sha256; md5 del guard", () => {
    const raw = readSql(M39_NAME);
    expect(
      raw.startsWith("-- M39 · cf6_supresion (CF6 · SUP · W0 · sesión SUP-MIG; SOLA; va ÚLTIMA: … → M36 → M37 → M38 → M39).\n")
    ).toBe(true);
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';\s*CREATE TABLE "PatientErasureRequest" \(/);
    expect(sql).toMatch(/COMMIT;\s*$/);
    // Aditiva: nada de DROP, ni datos, ni GRANT, ni relajar / endurecer columnas existentes, ni reemplazar funciones.
    expect(sql).not.toMatch(/\bDROP\b|UPDATE\s+"?\w+"?\s+SET|DELETE\s+FROM|TRUNCATE\s+"|\bGRANT\b|SET NOT NULL|NOT VALID|\bVALIDATE\b/i);
    expect(sql).not.toMatch(/CREATE OR REPLACE|CREATE POLICY|LOCK TABLE/i);
    expect(sql).not.toMatch(/pp_no_hard_delete/);
    // Lo que crea: 1 tabla, 5 índices (3 únicos), 1 función, 2 triggers; el único ALTER TABLE es el ENABLE / FORCE.
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(sql.match(/CREATE (UNIQUE )?INDEX/g)).toHaveLength(5);
    expect(sql.match(/CREATE UNIQUE INDEX/g)).toHaveLength(3);
    expect(sql.match(/CREATE FUNCTION/g)).toHaveLength(1);
    expect(sql.match(/CREATE TRIGGER/g)).toHaveLength(2);
    expect(sql.match(/ALTER TABLE "(\w+)"/g)).toEqual([`ALTER TABLE "PatientErasureRequest"`, `ALTER TABLE "PatientErasureRequest"`]);
    expect(sql.match(/CONSTRAINT "\w+_check"/g)).toHaveLength(6);
    for (const s of [
      "-- ADITIVA: 1 tabla, 5 índices (3 únicos PARCIALES), 1 función y 2 triggers.",
      "-- NO toca pp_no_hard_delete()",
      "-- Locks: SHARE ROW EXCLUSIVE sobre SupportThread (FK) un instante. lock_timeout 5 s → `migrate resolve --rolled-back`.",
      "-- DRIFT ACEPTADO (NO borrar si migrate diff lo propone): los CHECK, los 3 únicos parciales, la función, los triggers,",
      "El código de prod previo no la lee → ANTES del deploy.",
    ]) {
      expect(raw, s).toContain(s);
    }
    // El cuerpo del guard (entre los `$$`) es el que Postgres guarda en prosrc: su md5 es el previsto y el de EXPECTED_MD5.
    const body = /CREATE FUNCTION patient_erasure_request_guard\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(raw)?.[1];
    expect(body).toBeDefined();
    expect(md5(body!)).toBe(GUARD_MD5);
    expect(EXPECTED_MD5.patient_erasure_request_guard).toBe(GUARD_MD5);
    // Después de M38 y cuarta de las pendientes de CF6, con el sha256 = el del archivo (= el checksum del Docker, [MIG39-6]).
    // Desde CF6d W0 (QF-MIG) le sigue M40: se fija el prefijo (la que viene después la fija cf6d-mig / inf-prod-precheck).
    expect(M39_NAME > M38_NAME).toBe(true);
    expect(PENDING_MIGRATIONS.map((m) => m.key).slice(0, 4)).toEqual(["M36", "M37", "M38", "M39"]);
    expect(PENDING_MIGRATIONS[3]).toEqual({ key: "M39", name: M39_NAME, sha256: sha(M39_NAME) });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG39-2] Objetos exactos
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG39-2] 22 columnas, 6 CHECK, FK, PK + 5 índices, 2 triggers y la función con su definición exacta; el cliente de Prisma la conoce", async () => {
    const cols = await columns(db, "PatientErasureRequest");
    const want = Object.fromEntries(Object.entries(M39_COLUMN_SHAPE).map(([k, v]) => [k, v.replace(/ -$/, "")]));
    expect(cols).toEqual(want);
    expect(Object.keys(cols)).toHaveLength(22);
    const prec = await db.$queryRaw<{ c: string; p: number }[]>`
      SELECT column_name AS c, datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'PatientErasureRequest' AND udt_name = 'timestamp'`;
    expect(prec.length).toBe(9);
    expect(prec.every((x) => x.p === 3)).toBe(true);
    expect(await constraintDefs(db, ["PatientErasureRequest"], "c")).toEqual(M39_CHECK_DEFS);
    expect(await constraintDefs(db, ["PatientErasureRequest"], "f")).toEqual(M39_FK_DEFS);
    const idx = await db.$queryRaw<{ n: string; def: string; v: boolean }[]>`
      SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisvalid AS v FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = to_regclass('public."PatientErasureRequest"') ORDER BY 1`;
    expect(Object.fromEntries(idx.map((x) => [x.n, x.def]))).toEqual(M39_INDEX_DEFS);
    expect(idx.every((x) => x.v)).toBe(true);
    const trg = await db.$queryRaw<{ n: string; def: string; e: string }[]>`
      SELECT tgname AS n, pg_get_triggerdef(oid) AS def, tgenabled::text AS e FROM pg_trigger
       WHERE tgrelid = to_regclass('public."PatientErasureRequest"') AND NOT tgisinternal ORDER BY 1`;
    expect(Object.fromEntries(trg.map((x) => [x.n, x.def]))).toEqual(M39_TRIGGER_DEFS);
    expect(trg.every((x) => x.e === "O")).toBe(true);
    const [fn] = await db.$queryRaw<{ m: string; secdef: boolean; cfg: string | null; n: bigint }[]>`
      SELECT md5(p.prosrc) AS m, p.prosecdef AS secdef, array_to_string(p.proconfig, ';') AS cfg,
             (SELECT count(*) FROM pg_proc q WHERE q.proname = 'patient_erasure_request_guard') AS n
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'patient_erasure_request_guard'`;
    expect(fn).toEqual({ m: GUARD_MD5, secdef: false, cfg: "search_path=pg_catalog, public", n: 1n });
    // M39 no toca pp_no_hard_delete() ni la pone en la tabla nueva.
    const [pp] = await db.$queryRaw<{ m: string }[]>`SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'pp_no_hard_delete'`;
    expect(pp.m).toBe(PP_NO_HARD_DELETE_MD5);
    // schema.prisma: el modelo, la relación con su map exacto, la back-relation y el bloque de drift.
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    expect(schema).toContain(
      `thread SupportThread @relation(fields: [threadId], references: [id], onDelete: Restrict, onUpdate: NoAction, map: "PatientErasureRequest_threadId_fkey")`
    );
    expect(schema).toMatch(/erasureRequests PatientErasureRequest\[\]/);
    expect(schema).toContain("// CF6 M39: DRIFT ACEPTADO");
    const model = /model PatientErasureRequest \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? "";
    expect(model).toContain("@@index([threadId])");
    expect(model).toContain("@@index([status, createdAt])");
    // El cliente generado conoce el modelo con las 22 columnas.
    expect(Object.keys(Prisma.PatientErasureRequestScalarFieldEnum).sort()).toEqual(Object.keys(M39_COLUMN_SHAPE).sort());
    expect(typeof db.patientErasureRequest.findMany).toBe("function");
  });

  it("[CF6-MIG39-2] RLS ENABLE + FORCE con CERO policies; DEFAULT PRIVILEGES para los 2 roles; 0 GRANT a la Data API; collectRolesChecks en PASS", async () => {
    const rls = await rlsState(db, ["PatientErasureRequest"]);
    expect(rls.rel).toEqual([{ relname: "PatientErasureRequest", rls: true, force: true }]);
    expect(rls.pol).toEqual([]);
    expect(rls.grants).toEqual([]);
    const priv = await db.$queryRaw<{ x: string }[]>`
      SELECT r.rolname || ':' ||
             has_table_privilege(r.oid, to_regclass('public."PatientErasureRequest"'), 'SELECT,INSERT,UPDATE,DELETE')::text AS x
        FROM pg_roles r WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1`;
    expect(priv.map((p) => p.x)).toEqual(["kinesoft_app:true", "kinesoft_service:true"]);
    const roles = await withReadOnlyTx(db, (tx) => collectRolesChecks(tx));
    for (const id of ["roles.kinesoft_app.tables", "roles.kinesoft_service.tables", "roles.kinesoft_app.defaults", "roles.kinesoft_service.defaults", "roles.rls"]) {
      expect(roles.find((r) => r.id === id), id).toMatchObject({ status: "PASS" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG39-3] Los 6 CHECK
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG39-3] cada CHECK rechaza su caso (y lo nombra) y la forma de cada estado pasa (owner y service); kinesoft_app no inserta (42501)", async () => {
    type Got = { code: string; message: string };
    const out = await inTx(db, async (tx) => {
      const res: Record<string, Record<string, Got>> = {};
      for (const mode of MODES) {
        await tx.$executeRawUnsafe(`SAVEPOINT supm_mode`);
        // Un ticket por caso (los parciales de vivos son por ticket y por cuenta).
        const t = async () => leadThread(tx);
        const threads: string[] = [];
        for (let i = 0; i < 40; i++) threads.push(await t());
        let k = 0;
        const next = () => threads[k++];
        await as(tx, mode);
        const c = async (o: Row): Promise<Got> => {
          const x = await ins(tx, { threadId: next(), ...o });
          return { code: x.code, message: x.message };
        };
        const r: Record<string, Got> = {};
        // Las formas válidas.
        for (const s of Object.keys(STATE)) r[`ok:${s}`] = await c(STATE[s]);
        r["ok:CLOSED con identidad"] = await c({ ...STATE.CLOSED, identityVia: "EMAIL_LINK", confirmedAt: { raw: "now()" }, closeReason: "duplicate" });
        r["ok:AWAITING 7 días justos"] = await c({ ...STATE.AWAITING, confirmSentAt: { raw: "'2026-11-21 12:00'" }, confirmExpiresAt: { raw: "'2026-11-28 12:00'" } });
        // status
        r.status = await c({ status: "BORRADO" });
        r["status NULL"] = await c({ status: null });
        // identity
        r["identity: OPEN con vía"] = await c({ ...STATE.OPEN, identityVia: "EMAIL_LINK" });
        r["identity: CONFIRMED sin vía"] = await c({ status: "CONFIRMED", confirmedAt: { raw: "now()" } });
        r["identity: CONFIRMED vía ajena"] = await c({ ...STATE.CONFIRMED, identityVia: "MANUAL" });
        r["identity: CONFIRMED sin fecha"] = await c({ status: "CONFIRMED", identityVia: "EMAIL_LINK" });
        r["identity: CLOSED vía sin fecha"] = await c({ ...STATE.CLOSED, identityVia: "EMAIL_LINK" });
        // token
        r["token: AWAITING sin hash"] = await c({ ...STATE.AWAITING, confirmTokenHash: null });
        r["token: hash no hex"] = await c({ ...STATE.AWAITING, confirmTokenHash: "Z".repeat(64) });
        r["token: vence antes de mandarse"] = await c({ ...STATE.AWAITING, confirmExpiresAt: { raw: "now() - interval '1 minute'" } });
        r["token: más de 7 días"] = await c({ ...STATE.AWAITING, confirmExpiresAt: { raw: "now() + interval '7 days 1 minute'" } });
        r["token: CONFIRMED con hash"] = await c({ ...STATE.CONFIRMED, confirmTokenHash: HEX64() });
        // counters
        r["counters: 4 envíos"] = await c({ ...STATE.AWAITING, confirmSends: 4 });
        r["counters: 11 intentos"] = await c({ ...STATE.OPEN, confirmAttempts: 11 });
        r["counters: negativo"] = await c({ ...STATE.OPEN, confirmSends: -1 });
        // executed
        r["executed: sin resultado"] = await c({ ...STATE.EXECUTED, result: null });
        r["executed: resultado no objeto"] = await c({ ...STATE.EXECUTED, result: { raw: `'[1]'::jsonb` } });
        r["executed: resultado > 16 KiB"] = await c({
          ...STATE.EXECUTED,
          result: { raw: `jsonb_build_object('v', 1, 'x', repeat('a', 16400))` },
        });
        r["executed: sin quién"] = await c({ ...STATE.EXECUTED, executedByUserId: null });
        r["executed: OPEN con executedAt"] = await c({ ...STATE.OPEN, executedAt: { raw: "now()" } });
        r["executed: CONFIRMED con sello de Auth"] = await c({ ...STATE.CONFIRMED, authDeletedAt: { raw: "now()" } });
        r["executed: CONFIRMED con aviso"] = await c({ ...STATE.CONFIRMED, noticeSentAt: { raw: "now()" } });
        // closed
        r["closed: sin motivo"] = await c({ ...STATE.CLOSED, closeReason: null });
        r["closed: motivo ajeno"] = await c({ ...STATE.CLOSED, closeReason: "me arrepentí" });
        r["closed: sin fecha"] = await c({ ...STATE.CLOSED, closedAt: null });
        r["closed: OPEN con motivo"] = await c({ ...STATE.OPEN, closeReason: "withdrawn" });
        r["closed: OPEN con quién"] = await c({ ...STATE.OPEN, closedByUserId: "superadmin-sintetico" });
        res[mode] = r;
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT supm_mode`);
      }
      // W0-REV-1: `status: "BORRADO"` viola `status_check` y también `identity_check` (ningún brazo del COALESCE vale para
      // un estado desconocido), y Postgres aplica los CHECK por orden de NOMBRE (`identity` < `status`): el caso de arriba
      // reporta `identity_check`. Para probar que `status_check` rechaza solo, se saca `identity_check` en un SAVEPOINT
      // (owner; el ROLLBACK TO SAVEPOINT devuelve la constraint y suelta el lock) y se repite el INSERT.
      await tx.$executeRawUnsafe(`SAVEPOINT supm_status_only`);
      await tx.$executeRawUnsafe(`ALTER TABLE "PatientErasureRequest" DROP CONSTRAINT "PatientErasureRequest_identity_check"`);
      const statusOnly = await ins(tx, { threadId: await leadThread(tx), status: "BORRADO" });
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT supm_status_only`);
      return { res, statusOnly: { code: statusOnly.code, message: statusOnly.message } };
    });
    // W0-REV-1: cada caso nombra el CHECK que lo rechaza (no alcanza con el SQLSTATE: con `status_check` borrado, el caso
    // `status` seguiría dando 23514 por `identity_check`). Cada fixture viola UN solo CHECK, salvo `status` (ver arriba).
    const checkOf = (k: string): string => {
      if (k === "status") return "identity"; // doble rechazo: Postgres reporta el primero por nombre
      const m = /^(identity|token|counters|executed|closed):/.exec(k);
      if (!m) throw new Error(`caso sin CHECK esperado: ${k}`);
      return m[1];
    };
    for (const mode of ["owner", "kinesoft_service"] as const) {
      for (const [k, v] of Object.entries(out.res[mode])) {
        if (k.startsWith("ok:")) expect(v.code, `${mode} ${k}`).toBe("OK");
        // 23502: Prisma solo trae «Failing row contains (…)», sin el nombre de la columna; `status` es la única NOT NULL
        // sin valor en el INSERT, así que el código alcanza.
        else if (k === "status NULL") expect(v.code, `${mode} ${k}`).toBe("23502");
        else {
          expect(v.code, `${mode} ${k}`).toBe("23514");
          expect(v.message, `${mode} ${k}`).toContain(`"PatientErasureRequest_${checkOf(k)}_check"`);
        }
      }
    }
    expect(out.statusOnly.code).toBe("23514");
    expect(out.statusOnly.message).toContain(`"PatientErasureRequest_status_check"`);
    // SERVICE_ONLY: la app no inserta NADA, ni la forma válida (RLS sin policy: 42501), con el GUC de un consultorio puesto.
    // W0-REV-3: también `status NULL` da 42501 (en ExecInsert el WITH CHECK de RLS corre antes que NOT NULL y los CHECK);
    // si una versión de Postgres cambia ese orden, este test lo avisa.
    for (const [k, v] of Object.entries(out.res.kinesoft_app)) {
      expect(v.code, `app ${k}`).toBe("42501");
      expect(v.message, `app ${k}`).toMatch(/row-level security policy for table "PatientErasureRequest"/);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG39-4] El guard
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG39-4] DELETE / TRUNCATE → P0001 (owner y service); identidad inmutable; CLOSED congelado; EXECUTED solo los 2 sellos una vez", async () => {
    type Got = { code: string; message: string };
    const out = await inTx(db, async (tx) => {
      const res: Record<string, Record<string, Got>> = {};
      for (const mode of ["owner", "kinesoft_service"] as const) {
        await tx.$executeRawUnsafe(`SAVEPOINT supm_mode`);
        const rows: Record<string, string> = {};
        for (const s of Object.keys(STATE)) rows[s] = (await ins(tx, { threadId: await leadThread(tx), ...STATE[s] })).id;
        const other = await leadThread(tx);
        await as(tx, mode);
        const upd = (id: string, set: string) => run(tx, `UPDATE "PatientErasureRequest" SET ${set} WHERE id = $1`, id);
        const r: Record<string, Got> = {};
        r["DELETE OPEN"] = await run(tx, `DELETE FROM "PatientErasureRequest" WHERE id = $1`, rows.OPEN);
        r["DELETE EXECUTED"] = await run(tx, `DELETE FROM "PatientErasureRequest" WHERE id = $1`, rows.EXECUTED);
        r.TRUNCATE = await run(tx, `TRUNCATE "PatientErasureRequest"`);
        r["id"] = await upd(rows.OPEN, `id = id || '-x'`);
        r["threadId"] = await upd(rows.OPEN, `"threadId" = '${other}'`);
        r["userId"] = await upd(rows.OPEN, `"userId" = 'otra-cuenta'`);
        r["createdAt"] = await upd(rows.OPEN, `"createdAt" = "createdAt" - interval '1 day'`);
        r["openedByUserId"] = await upd(rows.OPEN, `"openedByUserId" = 'superadmin-sintetico'`);
        // Lo que el CAS de la app sí hace: OPEN → AWAITING → CONFIRMED (y la base no restringe transiciones, P0C-H21).
        r["ok: OPEN → AWAITING"] = await upd(
          rows.OPEN,
          `status = 'AWAITING', "confirmTokenHash" = '${HEX64()}', "confirmSentAt" = now(), "confirmExpiresAt" = now() + interval '72 hours', "confirmSends" = 1`
        );
        r["ok: AWAITING → CONFIRMED"] = await upd(rows.AWAITING, `status = 'CONFIRMED', "identityVia" = 'EMAIL_LINK', "confirmedAt" = now(), "confirmTokenHash" = NULL`);
        // CLOSED = congelado: ni el updatedAt, ni reabrir.
        r["CLOSED updatedAt"] = await upd(rows.CLOSED, `"updatedAt" = now() + interval '1 second'`);
        r["CLOSED → OPEN"] = await upd(rows.CLOSED, `status = 'OPEN', "closedAt" = NULL, "closeReason" = NULL`);
        // EXECUTED: solo los 2 sellos, UNA vez (y el updatedAt, que Prisma toca en cada update).
        r["EXECUTED status"] = await upd(rows.EXECUTED, `status = 'CLOSED', "closedAt" = now(), "closeReason" = 'withdrawn'`);
        r["EXECUTED result"] = await upd(rows.EXECUTED, `result = '{"v": 2}'::jsonb`);
        r["EXECUTED executedAt"] = await upd(rows.EXECUTED, `"executedAt" = now() - interval '1 day'`);
        r["EXECUTED executedByUserId"] = await upd(rows.EXECUTED, `"executedByUserId" = 'otro'`);
        r["EXECUTED identityVia"] = await upd(rows.EXECUTED, `"identityVia" = 'EMAIL_LINK'`);
        r["EXECUTED confirmedAt"] = await upd(rows.EXECUTED, `"confirmedAt" = now() - interval '1 day'`);
        r["ok: EXECUTED updatedAt"] = await upd(rows.EXECUTED, `"updatedAt" = now() + interval '1 second'`);
        r["ok: EXECUTED sello de Auth"] = await upd(rows.EXECUTED, `"authDeletedAt" = now()`);
        r["EXECUTED sello de Auth otra vez"] = await upd(rows.EXECUTED, `"authDeletedAt" = now() + interval '1 minute'`);
        r["EXECUTED sello de Auth a NULL"] = await upd(rows.EXECUTED, `"authDeletedAt" = NULL`);
        r["ok: EXECUTED aviso"] = await upd(rows.EXECUTED, `"noticeSentAt" = now()`);
        r["EXECUTED aviso otra vez"] = await upd(rows.EXECUTED, `"noticeSentAt" = now() + interval '1 minute'`);
        res[mode] = r;
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT supm_mode`);
      }
      // kinesoft_app: no ve filas, así que UPDATE / DELETE no tocan nada (0 filas, sin error) y TRUNCATE no tiene permiso.
      const id = (await ins(tx, { threadId: await leadThread(tx), ...STATE.OPEN })).id;
      await as(tx, "kinesoft_app");
      const seen = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "PatientErasureRequest"`);
      const updated = await tx.$executeRawUnsafe(`UPDATE "PatientErasureRequest" SET "confirmAttempts" = 1 WHERE id = $1`, id);
      const deleted = await tx.$executeRawUnsafe(`DELETE FROM "PatientErasureRequest" WHERE id = $1`, id);
      const truncate = (await run(tx, `TRUNCATE "PatientErasureRequest"`)).code;
      await tx.$executeRawUnsafe(`RESET ROLE`);
      const [after] = await tx.$queryRawUnsafe<{ a: number }[]>(`SELECT "confirmAttempts" AS a FROM "PatientErasureRequest" WHERE id = $1`, id);
      return { res, app: { seen: Number(seen[0].n), updated, deleted, truncate, attemptsAfter: after?.a } };
    });
    // W0-REV-1: cada P0001 sale de la rama del guard que corresponde (no alcanza con el SQLSTATE: las 4 ramas lo comparten).
    const branchOf = (k: string): string => {
      if (k.startsWith("DELETE") || k === "TRUNCATE") return "no se borra (es la constancia del pedido)";
      if (["id", "threadId", "userId", "createdAt", "openedByUserId"].includes(k)) return "identidad inmutable, UPDATE rechazado";
      if (k.startsWith("CLOSED")) return "cerrado = congelado, UPDATE rechazado";
      if (k.startsWith("EXECUTED")) return "ejecutado = solo los sellos de Auth y del aviso, una vez";
      throw new Error(`caso sin rama esperada: ${k}`);
    };
    for (const mode of ["owner", "kinesoft_service"] as const) {
      // W0-REV-3 / SUP-MIG-H2: el service no tiene TRUNCATE (DEFAULT PRIVILEGES da S/I/U/D), así que muere con 42501 antes
      // del trigger, siempre; el owner sí llega al trigger (P0001).
      for (const [k, v] of Object.entries(out.res[mode])) {
        if (k.startsWith("ok:")) expect(v.code, `${mode} ${k}`).toBe("OK");
        else if (k === "TRUNCATE" && mode === "kinesoft_service") {
          expect(v.code, `${mode} ${k}`).toBe("42501");
          expect(v.message, `${mode} ${k}`).toMatch(/permission denied for table "?PatientErasureRequest"?/);
        } else {
          expect(v.code, `${mode} ${k}`).toBe("P0001");
          expect(v.message, `${mode} ${k}`).toContain(branchOf(k));
        }
      }
    }
    expect(out.res.owner.TRUNCATE.code).toBe("P0001");
    expect(out.res.owner.TRUNCATE.message).toContain("no se borra (es la constancia del pedido): TRUNCATE rechazado");
    expect(out.res.owner["DELETE OPEN"].message).toContain("no se borra (es la constancia del pedido): DELETE rechazado");
    expect(out.app).toEqual({ seen: 0, updated: 0, deleted: 0, truncate: "42501", attemptsAfter: 0 });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG39-5] Únicos parciales, FK y limpieza de tests
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG39-5] un pedido vivo por cuenta y por ticket, una supresión por cuenta (23505); CLOSED no cuenta; FK RESTRICT al ticket · owner y service", async () => {
    const out = await inTx(db, async (tx) => {
      const res: Record<string, Record<string, string>> = {};
      for (const mode of ["owner", "kinesoft_service"] as const) {
        await tx.$executeRawUnsafe(`SAVEPOINT supm_mode`);
        const t = [await leadThread(tx), await leadThread(tx), await leadThread(tx), await leadThread(tx), await leadThread(tx)];
        await as(tx, mode);
        const u = `supm-u-${uniqueSuffix()}`;
        const c = async (o: Row) => (await ins(tx, o)).code;
        const r: Record<string, string> = {};
        r["ok: OPEN"] = await c({ threadId: t[0], userId: u, ...STATE.OPEN });
        r["otro vivo de la cuenta (AWAITING)"] = await c({ threadId: t[1], userId: u, ...STATE.AWAITING });
        r["otro vivo de la cuenta (CONFIRMED)"] = await c({ threadId: t[1], userId: u, ...STATE.CONFIRMED });
        r["otro vivo del ticket"] = await c({ threadId: t[0], userId: `${u}-b`, ...STATE.OPEN });
        r["ok: CLOSED de la cuenta"] = await c({ threadId: t[1], userId: u, ...STATE.CLOSED });
        r["ok: otro CLOSED de la cuenta"] = await c({ threadId: t[1], userId: u, ...STATE.CLOSED });
        r["ok: EXECUTED de la cuenta"] = await c({ threadId: t[2], userId: u, ...STATE.EXECUTED });
        r["segundo EXECUTED de la cuenta"] = await c({ threadId: t[3], userId: u, ...STATE.EXECUTED });
        r["ticket inexistente"] = await c({ threadId: `supm-t-no-existe-${uniqueSuffix()}`, ...STATE.OPEN });
        r["borrar el ticket con pedido"] = (await run(tx, `DELETE FROM "SupportThread" WHERE id = $1`, t[0])).code;
        r["ok: borrar el ticket sin pedido"] = (await run(tx, `DELETE FROM "SupportThread" WHERE id = $1`, t[4])).code;
        res[mode] = r;
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT supm_mode`);
      }
      return res;
    });
    for (const mode of ["owner", "kinesoft_service"] as const) {
      expect(out[mode], mode).toEqual({
        "ok: OPEN": "OK",
        "otro vivo de la cuenta (AWAITING)": "23505",
        "otro vivo de la cuenta (CONFIRMED)": "23505",
        "otro vivo del ticket": "23505",
        "ok: CLOSED de la cuenta": "OK",
        "ok: otro CLOSED de la cuenta": "OK",
        "ok: EXECUTED de la cuenta": "OK",
        "segundo EXECUTED de la cuenta": "23505",
        "ticket inexistente": "23503",
        "borrar el ticket con pedido": "23503",
        "ok: borrar el ticket sin pedido": "OK",
      });
    }
  });

  it("[CF6-MIG39-5] tests/helpers/erasure-cleanup.ts limpia pedidos COMITEADOS (que no se borran nunca) y sus hilos, por ids (P0C-7)", async () => {
    // Comiteado de verdad: dos hilos LEAD con pedido (uno vivo, uno ejecutado), una nota interna y un mensaje.
    const t1 = `supm-c-${uniqueSuffix()}`;
    const t2 = `supm-c-${uniqueSuffix()}`;
    const u = `supm-cu-${uniqueSuffix()}`;
    await db.$transaction(async (tx) => {
      for (const id of [t1, t2]) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "SupportThread" (id, kind, subject, "leadName", "leadEmail", source, "updatedAt")
           VALUES ($1, 'LEAD', 'Privacidad · Pedido de supresión', 'Persona sintética', 'sintetica@example.test', 'PRIVACY', now())`,
          id
        );
      }
      await tx.$executeRawUnsafe(
        `INSERT INTO "SupportMessage" (id, "threadId", "authorKind", body) VALUES ($1, $2, 'LEAD', 'Quiero suprimir mi cuenta')`,
        `supm-m-${uniqueSuffix()}`,
        t1
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "SupportTicketNote" (id, "threadId", "authorUserId", body) VALUES ($1, $2, 'superadmin-sintetico', 'Nota')`,
        `supm-n-${uniqueSuffix()}`,
        t1
      );
      const a = insertSql({ threadId: t1, userId: u, ...STATE.OPEN });
      await tx.$executeRawUnsafe(a.sql, ...a.params);
      const b = insertSql({ threadId: t2, userId: u, ...STATE.EXECUTED });
      await tx.$executeRawUnsafe(b.sql, ...b.params);
    });
    // Ni el owner los borra por la vía normal (es la constancia).
    await expect(db.$executeRawUnsafe(`DELETE FROM "PatientErasureRequest" WHERE "userId" = $1`, u)).rejects.toThrow(/constancia del pedido/);
    // Por la cuenta encuentra los dos hilos.
    const done = await cleanupErasureRequests(db, { userIds: [u] });
    expect(done).toEqual({ requests: 2, threads: 2 });
    const left = await db.$queryRaw<{ r: bigint; t: bigint; m: bigint; n: bigint }[]>`
      SELECT (SELECT count(*) FROM "PatientErasureRequest" WHERE "userId" = ${u}) AS r,
             (SELECT count(*) FROM "SupportThread" WHERE id IN (${t1}, ${t2})) AS t,
             (SELECT count(*) FROM "SupportMessage" WHERE "threadId" IN (${t1}, ${t2})) AS m,
             (SELECT count(*) FROM "SupportTicketNote" WHERE "threadId" IN (${t1}, ${t2})) AS n`;
    expect(left[0]).toEqual({ r: 0n, t: 0n, m: 0n, n: 0n });
    // El guard volvió a estar activo después de la réplica LOCAL (no quedó prendida en la sesión).
    const [mode] = await db.$queryRaw<{ m: string }[]>`SELECT current_setting('session_replication_role') AS m`;
    expect(mode.m).toBe("origin");
    expect(await cleanupErasureRequests(db, {})).toEqual({ requests: 0, threads: 0 });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-MIG39-6] Precheck
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-MIG39-6] --post: post.M39.* en PASS con su detalle exacto; el checksum del Docker = PENDING; pp_no_hard_delete intacta", async () => {
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const by = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    expect(post.rows.filter((r) => r.group === "M39").map((r) => r.id)).toEqual([
      "post.M39.objects",
      "post.M39.checks",
      "post.M39.indexes",
      "post.M39.guard",
      "post.M39.rls",
      "post.M39.ppNoHardDelete",
    ]);
    expect(by["post.M39.objects"]).toMatchObject({
      status: "PASS",
      detail: "PatientErasureRequest: 22 columnas exactas · FK a SupportThread RESTRICT (sin FK a UserProfile: el pedido sobrevive a la supresión)",
    });
    expect(by["post.M39.checks"]).toMatchObject({
      status: "PASS",
      detail: "6 CHECK validados · definiciones = las del SQL de M39 · la tabla con sus 6 CHECK y ninguno de más",
    });
    expect(by["post.M39.indexes"]).toMatchObject({
      status: "PASS",
      detail: "la PK y 5 índices válidos y exactos; 4 únicos; 3 parciales (drift aceptado)",
    });
    expect(by["post.M39.guard"]).toMatchObject({
      status: "PASS",
      detail: `md5 = ${GUARD_MD5} · INVOKER con search_path fijo: patient_erasure_request_guard · PatientErasureRequest_guard, PatientErasureRequest_no_truncate`,
    });
    expect(by["post.M39.rls"]).toMatchObject({ status: "PASS", detail: "1 tablas con ENABLE + FORCE; 0 policies exactas" });
    expect(by["post.M39.ppNoHardDelete"]).toMatchObject({ status: "PASS", detail: `md5 = ${PP_NO_HARD_DELETE_MD5}` });
    expect(by["post.migrate.checksums"].status).toBe("PASS");
    // Desde CF6d W0 la lista termina en M40 (armada desde PENDING_MIGRATIONS, como cf6-gd-mig / cf6-ejp-mig).
    expect(by["post.migrate.checksums"].detail).toMatch(new RegExp(`M38, M39${PENDING_MIGRATIONS.slice(4).map((m) => `, ${m.key}`).join("")} con el checksum verificado$`));
    expect(by["post.grants.app"].status).toBe("PASS");
    const [ck] = await db.$queryRaw<{ c: string }[]>`SELECT checksum AS c FROM _prisma_migrations WHERE migration_name = ${M39_NAME}`;
    expect(ck.c).toBe(PENDING_MIGRATIONS[3].sha256);
    expect(post.rows.filter((r) => r.status === "FAIL")).toEqual([]);
  });

  it("[CF6-MIG39-6] --pre: M39 «ya aplicada» y sus gates en SKIP; forzado no tira y absent / lastMigration caen; locks suma SupportThread; LEG corre siempre", async () => {
    const pre = await runProdPrecheck({ ...PRECHECK, db });
    const by = Object.fromEntries(pre.rows.map((r) => [r.id, r]));
    const gates = ["pre.M39.absent", "pre.M39.lastMigration", "pre.M39.supportThread", "pre.M39.info"];
    expect(pre.rows.filter((r) => r.group === "M39").map((r) => r.id).sort()).toEqual([...gates, "pre.state.M39"].sort());
    expect(by["pre.state.M39"]).toMatchObject({ status: "WARN" });
    for (const id of gates) expect(by[id], id).toMatchObject({ status: "SKIP", detail: "M39 ya aplicada" });
    expect(by["pre.activity.locks"].title).toMatch(/OnlineChargeAllocation, Practitioner, Tenant, SupportThread, Location, SaasPlanConfig, UserProfile, WhatsAppAccount, WhatsAppMessage\)$/);
    expect(by["pre.LEG.portalTerms"]).toMatchObject({ group: "LEG", status: "PASS" });
    expect(by["pre.LEG.portalTerms"].detail).toMatch(new RegExp(`todas con la versión vigente \\(${LEGAL_VERSION}\\)$`));

    const forced = await runProdPrecheck({ ...PRECHECK, db, evaluateApplied: true });
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    expect(f["pre.M39.absent"]).toMatchObject({ status: "FAIL" });
    expect(f["pre.M39.absent"].detail).toMatch(/^ya existen .*tabla PatientErasureRequest.*función patient_erasure_request_guard; además: trigger PatientErasureRequest_guard/);
    // En el Docker la última aplicada es M39 misma (≠ M38, que es lo que espera M39 si M36..M38 ya estuvieran en prod).
    const lastLocal = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M39.lastMigration"]).toMatchObject({
      status: "FAIL",
      detail: `última = ${lastLocal} (≠ ${M38_NAME}): prod no está donde el runbook supone`,
    });
    expect(f["pre.M39.supportThread"]).toMatchObject({ status: "PASS", detail: "SupportThread_pkey válida · 11 columnas de C-SUP4 presentes" });
    expect(f["pre.M39.info"].status).toBe("PASS");
  });

  it("[CF6-MIG39-6] con M39 DESHECHA en ROLLBACK los pre.M39.* dan PASS; supportThread cae sin una columna; info cuenta con fixtures", async () => {
    const out = await inTx(db, async (tx) => {
      const before = await m39Info(tx);
      // Fixtures: un ticket de privacidad LEAD abierto, uno TENANT abierto y uno LEAD cerrado; 2 cuentas archivadas.
      await leadThread(tx);
      await tx.$executeRawUnsafe(
        `INSERT INTO "SupportThread" (id, kind, "tenantId", subject, source, "updatedAt") VALUES ($1, 'TENANT', $2, 'Privacidad', 'PRIVACY', now())`,
        `supm-tt-${uniqueSuffix()}`,
        A.tenantId
      );
      const closed = await leadThread(tx);
      await tx.$executeRawUnsafe(`UPDATE "SupportThread" SET status = 'CLOSED', "closedAt" = now() WHERE id = $1`, closed);
      for (const reason of ["portal_self", "platform"]) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "UserProfile" (id, email, "disabledAt", "archivedAt", "archivedReason")
           VALUES ($1, $2, now(), now(), $3)`,
          `supm-up-${uniqueSuffix()}`,
          `supm-${uniqueSuffix()}@example.test`,
          reason
        );
      }
      const counted = await m39Info(tx);
      const infoRow = await m39InfoCheck(tx);
      // Deshacer M39 (la tabla se lleva sus índices, CHECK, FK y triggers; la función aparte).
      await tx.$executeRawUnsafe(`DROP TABLE "PatientErasureRequest"`);
      await tx.$executeRawUnsafe(`DROP FUNCTION patient_erasure_request_guard()`);
      const absentOk = await m39AbsentCheck(tx);
      const threadOk = await m39SupportThreadCheck(tx);
      const postObjects = await m39ObjectsCheck(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "SupportThread" DROP COLUMN "leadClinicName"`);
      const threadBad = await m39SupportThreadCheck(tx);
      return { before, counted, infoRow, absentOk, threadOk, postObjects, threadBad };
    });
    expect(out.counted).toEqual({
      privacyLeadOpen: out.before.privacyLeadOpen + 1,
      privacyTenantOpen: out.before.privacyTenantOpen + 1,
      portalSelf: out.before.portalSelf + 1,
      platform: out.before.platform + 1,
    });
    expect(out.infoRow.status).toBe("PASS");
    expect(out.infoRow.detail).toContain(`${out.counted.privacyLeadOpen} tickets de privacidad abiertos de la web (LEAD)`);
    expect(out.absentOk).toEqual({ status: "PASS", detail: "ninguno de los 7 objetos existe todavía" });
    expect(out.threadOk).toEqual({ status: "PASS", detail: "SupportThread_pkey válida · 11 columnas de C-SUP4 presentes" });
    expect(out.postObjects).toEqual({ status: "FAIL", detail: "PatientErasureRequest no existe" });
    expect(out.threadBad).toEqual({ status: "FAIL", detail: "faltan: columna SupportThread.leadClinicName" });
    const [still] = await db.$queryRaw<{ r: string | null }[]>`SELECT to_regclass('public."PatientErasureRequest"')::text AS r`;
    expect(still.r).not.toBeNull();
  });

  it("[CF6-MIG39-6] cada post.M39.* cae con su rotura (ROLLBACK): columna, CHECK, parcial sin WHERE, trigger apagado, md5, policy", async () => {
    const out = await inTx(db, async (tx) => {
      const r: Record<string, { status: string; detail: string }> = {};
      // Una sentencia por llamada (Prisma prepara cada una: no admite varias juntas).
      const step = async (name: string, sql: string | string[], check: () => Promise<{ status: string; detail: string }>) => {
        await tx.$executeRawUnsafe(`SAVEPOINT supm_break`);
        for (const q of Array.isArray(sql) ? sql : [sql]) await tx.$executeRawUnsafe(q);
        r[name] = await check();
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT supm_break`);
      };
      await step("columna de más", `ALTER TABLE "PatientErasureRequest" ADD COLUMN "email" TEXT`, () => m39ObjectsCheck(tx));
      await step("FK CASCADE", `ALTER TABLE "PatientErasureRequest" DROP CONSTRAINT "PatientErasureRequest_threadId_fkey",
        ADD CONSTRAINT "PatientErasureRequest_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "SupportThread"(id) ON DELETE CASCADE`, () =>
        m39ObjectsCheck(tx)
      );
      await step("CHECK borrado", `ALTER TABLE "PatientErasureRequest" DROP CONSTRAINT "PatientErasureRequest_counters_check"`, () => m39ChecksCheck(tx));
      await step("CHECK cambiado", `ALTER TABLE "PatientErasureRequest" DROP CONSTRAINT "PatientErasureRequest_counters_check",
        ADD CONSTRAINT "PatientErasureRequest_counters_check" CHECK ("confirmSends" BETWEEN 0 AND 30)`, () => m39ChecksCheck(tx));
      await step(
        "parcial sin WHERE",
        [
          `DROP INDEX "PatientErasureRequest_userId_executed_key"`,
          `CREATE UNIQUE INDEX "PatientErasureRequest_userId_executed_key" ON "PatientErasureRequest"("userId")`,
        ],
        () => m39IndexesCheck(tx)
      );
      await step("índice de más", `CREATE INDEX "PatientErasureRequest_userId_idx" ON "PatientErasureRequest"("userId")`, () => m39IndexesCheck(tx));
      await step("trigger apagado", `ALTER TABLE "PatientErasureRequest" DISABLE TRIGGER "PatientErasureRequest_guard"`, () => m39GuardCheck(tx));
      await step("guard cambiado", `CREATE OR REPLACE FUNCTION patient_erasure_request_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$ BEGIN RETURN NEW; END $$`, () => m39GuardCheck(tx));
      await step("policy", `CREATE POLICY "PatientErasureRequest_read" ON "PatientErasureRequest" FOR SELECT USING (true)`, () => m39RlsCheck(tx));
      await step("sin FORCE", `ALTER TABLE "PatientErasureRequest" NO FORCE ROW LEVEL SECURITY`, () => m39RlsCheck(tx));
      return r;
    });
    expect(out["columna de más"]).toEqual({ status: "FAIL", detail: "23 columnas (≠ 22)" });
    expect(out["FK CASCADE"].status).toBe("FAIL");
    expect(out["FK CASCADE"].detail).toMatch(/^FK distinta/);
    expect(out["CHECK borrado"]).toEqual({ status: "FAIL", detail: "CHECK faltantes o sin validar: PatientErasureRequest_counters_check" });
    expect(out["CHECK cambiado"]).toEqual({
      status: "FAIL",
      detail: "definición distinta a la del repo (¿creado a mano?): PatientErasureRequest_counters_check",
    });
    expect(out["parcial sin WHERE"]).toEqual({ status: "FAIL", detail: "con otra definición (¿sin el WHERE?): PatientErasureRequest_userId_executed_key" });
    expect(out["índice de más"]).toEqual({ status: "FAIL", detail: "índices de más: PatientErasureRequest_userId_idx" });
    expect(out["trigger apagado"]).toEqual({ status: "FAIL", detail: "faltan, deshabilitados o distintos: PatientErasureRequest_guard" });
    expect(out["guard cambiado"].status).toBe("FAIL");
    expect(out["guard cambiado"].detail).toMatch(/^md5 = [0-9a-f]{32} \(se esperaba 6371257304f762b236cf2d8d34e464b4\)/);
    expect(out.policy).toEqual({
      status: "FAIL",
      detail: "PatientErasureRequest: policies [PatientErasureRequest_read:SELECT] ≠ [ninguna]",
    });
    expect(out["sin FORCE"]).toEqual({ status: "FAIL", detail: "PatientErasureRequest: RLS sin FORCE" });
  });

  it("[CF6-MIG39-6] pre.LEG.portalTerms: PASS con la versión vigente; FAIL con una cuenta del portal que aceptó otra (las fixtures «e2e»), solo conteos", async () => {
    const out = await inTx(db, async (tx) => {
      const mk = async (version: string | null) => {
        const id = `supm-pp-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(`INSERT INTO "UserProfile" (id, email) VALUES ($1, $2)`, id, `${id}@example.test`);
        await tx.$executeRawUnsafe(
          `INSERT INTO "PatientUserProfile" ("userId", "termsVersion", "termsAcceptedAt", "updatedAt")
           VALUES ($1, $2, CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, now())`,
          id,
          version
        );
      };
      const base = await legPortalTermsCheck(tx);
      await mk(LEGAL_VERSION);
      await mk(null); // sin aceptar todavía: no cuenta
      const ok = await legPortalTermsCheck(tx);
      await mk("e2e");
      await mk("e2e");
      await mk("2026-01-01");
      const bad = await legPortalTermsCheck(tx);
      return { base, ok, bad };
    });
    expect(out.base.status).toBe("PASS");
    const n = Number(/^(\d+) cuentas/.exec(out.base.detail)?.[1]);
    expect(out.ok).toEqual({
      status: "PASS",
      detail: `${n + 1} cuentas del portal con los legales aceptados, todas con la versión vigente (${LEGAL_VERSION})`,
    });
    expect(out.bad.status).toBe("FAIL");
    expect(out.bad.detail).toMatch(new RegExp(`^3 de ${n + 4} cuentas del portal aceptaron otra versión \\(2026-01-01: 1, e2e: 2; vigente ${LEGAL_VERSION}\\)`));
  });
});

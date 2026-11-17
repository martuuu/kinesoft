/**
 * M37 `20261119120000_cf6_ejercicios_autor` · tanda CF6a, ola W0b, sesión EJP-MIG (19-nov). Contrato: §A.4 de
 * `wip-20/cf6-design-a.md` (SQL LITERAL, el párrafo de `schema.prisma` y los «Gates de M37»), los tests de §A.8 y los
 * defaults D-CF6-A8 (columna `audience` con 'AUTHOR' / 'TENANT'), A9 (autor = `createdById`, sin FK ni índice) y A10 (sin
 * UPDATE de backfill: el autor NULL queda NULL). ADR-053.
 * Una columna y un CHECK: `audience` NOT NULL DEFAULT 'TENANT' (solo catálogo, sin reescritura ni UPDATE: el `updatedAt`
 * de «Editar» no se mueve) y `Exercise_audience_check` (valores; un 'AUTHOR' exige consultorio y autor). RLS sin cambios: la
 * visibilidad por usuario vive en la app (`lib/plan-gating.ts`, EJP-K en W1).
 *
 * Qué se prueba (molde cf6-gd-mig / ej-m31; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada
 * caso de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS
 * aplicado— y como `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma
 * (salvo [CF6-EJP-MIG5], que mira además el cliente generado).
 *   [CF6-EJP-MIG1] El archivo: aditivo y SIN UPDATE (fuera de los comentarios: sin DROP, UPDATE, DELETE, CREATE OR REPLACE,
 *                  CREATE TABLE / INDEX / TRIGGER / FUNCTION / POLICY, GRANT, SET NOT NULL ni NOT VALID), BEGIN +
 *                  lock_timeout + COMMIT, el bloque de §A.4 LITERAL, posterior a M36, en PENDING con su sha256 y el de M36
 *                  intacto.
 *   [CF6-EJP-MIG2] Columna y CHECK exactos: `audience` text NOT NULL DEFAULT 'TENANT'::text (solo catálogo), CHECK
 *                  convalidado con su definición, Exercise con exactamente 2 CHECK, sin FK ni índice nuevo sobre
 *                  `createdById` / `audience` (D-CF6-A9); `schema.prisma` con el campo.
 *   [CF6-EJP-MIG3] Las filas viejas quedan 'TENANT' con su `updatedAt` intacto: se re-corre el ALTER literal en ROLLBACK
 *                  sobre la tabla real y ninguna fila cambia de `updatedAt` ni de `xmin` (no hubo UPDATE) ni Exercise de
 *                  relfilenode (no hubo reescritura); en la base, ningún 'AUTHOR' anterior a M37.
 *   [CF6-EJP-MIG4] El CHECK rechaza 'AUTHOR' en un global, 'AUTHOR' sin autor (alta, o quitarle el autor después) y
 *                  cualquier valor ajeno, en los 3 roles (23514; el global como la app lo frena antes la RLS, 42501); NULL
 *                  → 23502. Pasan 'AUTHOR' con consultorio y autor, y 'TENANT' sin autor.
 *   [CF6-EJP-MIG5] Un INSERT sin la columna recibe 'TENANT' (3 roles; también un global del owner) y el cliente de Prisma
 *                  generado la conoce (default 'TENANT').
 *   [CF6-EJP-MIG6] Policies sin cambios (exercise_read / exercise_write exactas, ENABLE + FORCE, sin triggers, sin GRANT a
 *                  la Data API); re-aplicar es un no-op; el `--pre` la ve «ya aplicada» y saltea sus gates; los
 *                  `pre.M37.*` dan PASS con M37 deshecha y FAIL con M37 puesta (forzado); `pre.M37.targets` cae con un
 *                  trigger, una policy cambiada, sin FORCE o con `createdById` de otro tipo (ROLLBACK).
 *   [CF6-EJP-MIG7] Precheck `--post`: `post.M37.*` en PASS (y cada uno cae con su rotura en ROLLBACK); `pre.M37.authors`
 *                  con fixtures (propios, sin autor, sin membresía viva, rol que no crea; el suspendido sigue siendo autor;
 *                  el global no cuenta), solo conteos y nunca FAIL (si la consulta tira, WARN).
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, inTx, rlsState } from "@/tests/helpers/migration-sql";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import {
  M37_CHECK_DEFS,
  M37_COLUMN_SHAPE,
  M37_EXERCISE_CHECKS_AFTER,
  M37_EXERCISE_POLICIES,
  m37AbsentCheck,
  m37AudienceCheck,
  m37AuthorCounts,
  m37AuthorsCheck,
  m37ChecksCheck,
  m37ColumnsCheck,
  m37ExerciseRlsCheck,
  m37TargetsCheck,
  PENDING_MIGRATIONS,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Exec = Pick<Tx, "$executeRawUnsafe" | "$queryRawUnsafe">;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M37_NAME = "20261119120000_cf6_ejercicios_autor";
const M36_NAME = "20261118120000_cf6_guardas";
/** El sha256 de M36 (W0a, commiteada en `45e9353`): M37 no la edita. */
const M36_SHA256 = "0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d";
const sha = (name: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"))).digest("hex");
const PRECHECK = { db: undefined as unknown as PrismaClient, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;

/** La sentencia de §A.4 de wip-20/cf6-design-a.md, LITERAL (la que [CF6-EJP-MIG3] re-corre en ROLLBACK). */
const M37_ALTER =
  `ALTER TABLE "Exercise"\n` +
  `  ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'TENANT',\n` +
  `  ADD CONSTRAINT "Exercise_audience_check" CHECK (\n` +
  `        "audience" IN ('AUTHOR', 'TENANT')\n` +
  `    AND ("audience" = 'TENANT' OR ("tenantId" IS NOT NULL AND "createdById" IS NOT NULL)));`;
/** §A.4, del BEGIN al COMMIT, LITERAL. */
const M37_BODY = `BEGIN;\nSET LOCAL lock_timeout = '5s';\n\n${M37_ALTER}\n\nCOMMIT;\n`;
/** Deshace M37 dentro de una tx con ROLLBACK (el CHECK se va con la columna). */
const UNDO_M37 = `ALTER TABLE "Exercise" DROP COLUMN "audience"`;

describe.skipIf(!RUN)("[CF6-EJP-MIG] M37: Exercise.audience («Solo yo» / «Todo el consultorio») y su CHECK", () => {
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
  /** Un ejercicio con columnas explícitas; `audience` undefined = el INSERT no la nombra (lo que hace el código viejo). */
  function insertExercise(o: { tenantId: string | null; createdById: string | null; audience?: string | null }): {
    id: string;
    sql: string;
    params: unknown[];
  } {
    const id = `ejpm-${uniqueSuffix()}`;
    const withAudience = o.audience !== undefined;
    const sql =
      `INSERT INTO "Exercise" (id, slug, name, "tenantId", "createdById"${withAudience ? ", audience" : ""}) ` +
      `VALUES ($1, $2, 'Ejercicio sintético', $3, $4${withAudience ? ", $5" : ""})`;
    const params: unknown[] = [id, `${id}-${randomUUID().slice(0, 8)}`, o.tenantId, o.createdById];
    if (withAudience) params.push(o.audience);
    return { id, sql, params };
  }
  async function tryInsert(x: Exec, o: Parameters<typeof insertExercise>[0]) {
    const e = insertExercise(o);
    return { id: e.id, ...(await run(x, e.sql, ...e.params)) };
  }

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG1] El archivo
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG1] aditiva y sin UPDATE, en una tx con lock_timeout, el bloque de §A.4 literal, posterior a M36; sha256 en PENDING y el de M36 intacto", () => {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, M37_NAME, "migration.sql"), "utf8");
    // Fuera de los comentarios (la cabecera literal dice «ningún DROP» y «sin UPDATE»: es el porqué; GD-MIG-H3 / W0a-REV-2).
    const sql = raw.replace(/--[^\n]*/g, "");
    expect(sql).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
    expect(sql).toMatch(/COMMIT;\s*$/);
    expect(sql).not.toMatch(
      /\bDROP\b|\bUPDATE\b|\bDELETE\b|CREATE OR REPLACE|CREATE TABLE|CREATE (UNIQUE )?INDEX|\bTRIGGER\b|\bFUNCTION\b|\bPOLICY\b|\bGRANT\b|SET NOT NULL|NOT VALID|\bVALIDATE\b|\bREFERENCES\b/i
    );
    // Una sola sentencia de DDL: el ALTER de Exercise (columna + CHECK).
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(1);
    expect(raw.slice(raw.indexOf("BEGIN;\n"))).toBe(M37_BODY);
    expect(
      raw.startsWith("-- M37 · cf6_ejercicios_autor (tanda CF6a, ola W0b, sesión EJP-MIG, 19-nov-2026; SOLA, encabeza su ola). ADR-053.\n")
    ).toBe(true);
    for (const s of [
      "Por qué una columna y nada más:",
      "ADITIVA: 1 columna con DEFAULT y 1 CHECK; ningún DROP, sin UPDATE, sin índice, sin trigger.",
      "RLS SIN CAMBIOS.",
      "Rollback de CÓDIGO con M37 aplicada: los «Solo yo» vuelven a verse en todo el consultorio (aceptado; RUNBOOK).",
      "`migrate resolve --rolled-back 20261119120000_cf6_ejercicios_autor`",
      "DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): el CHECK \"Exercise_audience_check\".",
    ]) {
      expect(raw, s).toContain(s);
    }
    // Después de M36 (que no se edita) y segunda de las pendientes de CF6. Desde CF6b W0 (PSM-MIG, P0-5) le sigue M38: se
    // fija el prefijo (las que vengan después las fija su sesión de MIG en inf-prod-precheck).
    expect(M37_NAME > M36_NAME).toBe(true);
    expect(PENDING_MIGRATIONS.map((m) => m.key).slice(0, 2)).toEqual(["M36", "M37"]);
    expect(PENDING_MIGRATIONS[1]).toEqual({ key: "M37", name: M37_NAME, sha256: sha(M37_NAME) });
    expect(PENDING_MIGRATIONS[0]).toEqual({ key: "M36", name: M36_NAME, sha256: M36_SHA256 });
    expect(sha(M36_NAME)).toBe(M36_SHA256);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG2] Columna y CHECK
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG2] audience text NOT NULL DEFAULT 'TENANT' (solo catálogo); CHECK convalidado y exacto; Exercise con 2 CHECK; sin FK ni índice nuevos; schema.prisma", async () => {
    const col = await db.$queryRaw<{ t: string; dt: string; nullable: string; d: string | null; missing: boolean }[]>`
      SELECT c.udt_name AS t, c.data_type AS dt, c.is_nullable AS nullable, c.column_default AS d,
             (SELECT a.atthasmissing FROM pg_attribute a WHERE a.attrelid = 'public."Exercise"'::regclass AND a.attname = 'audience') AS missing
        FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = 'Exercise' AND c.column_name = 'audience'`;
    expect(col).toEqual([{ t: "text", dt: "text", nullable: "NO", d: "'TENANT'::text", missing: true }]);
    expect(`${col[0].t} ${col[0].nullable} ${col[0].d}`).toBe(M37_COLUMN_SHAPE);

    const checks = await db.$queryRaw<{ n: string; def: string; v: boolean }[]>`
      SELECT conname AS n, pg_get_constraintdef(oid) AS def, convalidated AS v FROM pg_constraint
       WHERE conrelid = 'public."Exercise"'::regclass AND contype = 'c' ORDER BY 1`;
    expect(checks.map((c) => c.n)).toEqual([...M37_EXERCISE_CHECKS_AFTER]);
    expect(checks.find((c) => c.n === "Exercise_audience_check")).toEqual({
      n: "Exercise_audience_check",
      def: M37_CHECK_DEFS.Exercise_audience_check,
      v: true,
    });
    expect(M37_CHECK_DEFS.Exercise_audience_check).toBe(
      `CHECK (((audience = ANY (ARRAY['AUTHOR'::text, 'TENANT'::text])) AND ((audience = 'TENANT'::text) OR (("tenantId" IS NOT NULL) AND ("createdById" IS NOT NULL)))))`
    );

    // D-CF6-A9: el autor sin FK ni índice; la columna nueva tampoco tiene índice ni FK.
    const fkOrIdx = await db.$queryRaw<{ n: string }[]>`
      SELECT c.conname AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid = 'public."Exercise"'::regclass AND c.contype IN ('f', 'u', 'p') AND a.attname IN ('createdById', 'audience')
      UNION ALL
      SELECT i.relname AS n FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY(x.indkey)
       WHERE x.indrelid = 'public."Exercise"'::regclass AND a.attname IN ('createdById', 'audience')`;
    expect(fkOrIdx).toEqual([]);

    // El párrafo de schema.prisma (§A.4): el campo con su default y el comentario del CHECK.
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    const model = schema.slice(schema.indexOf("model Exercise {"), schema.indexOf("}", schema.indexOf("model Exercise {")));
    expect(model).toMatch(/\n  audience\s+String\s+@default\("TENANT"\)/);
    expect(model).toContain("Exercise_audience_check");
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG3] Las filas viejas
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG3] re-correr el ALTER literal (ROLLBACK): todas las filas en TENANT, mismo updatedAt y xmin (sin UPDATE), mismo relfilenode (sin reescritura)", async () => {
    const out = await inTx(db, async (tx) => {
      // Una fila con autor y otra sin autor del consultorio, y un global: el ALTER las deja a todas en TENANT.
      for (const o of [
        { tenantId: A.tenantId, createdById: A.userId },
        { tenantId: A.tenantId, createdById: null },
        { tenantId: null, createdById: null },
      ]) {
        const e = insertExercise({ ...o, audience: undefined });
        await tx.$executeRawUnsafe(e.sql, ...e.params);
      }
      await tx.$executeRawUnsafe(UNDO_M37);
      const snap = async () =>
        tx.$queryRawUnsafe<{ id: string; u: string; x: string }[]>(
          `SELECT id, "updatedAt"::text AS u, xmin::text AS x FROM "Exercise" ORDER BY id`
        );
      const rfn = async () =>
        (await tx.$queryRawUnsafe<{ r: string }[]>(`SELECT relfilenode::text AS r FROM pg_class WHERE oid = 'public."Exercise"'::regclass`))[0].r;
      const before = { rows: await snap(), rfn: await rfn() };
      await tx.$executeRawUnsafe(M37_ALTER);
      const after = { rows: await snap(), rfn: await rfn() };
      const aud = await tx.$queryRawUnsafe<{ a: string; n: bigint }[]>(`SELECT audience AS a, count(*) AS n FROM "Exercise" GROUP BY 1`);
      return { before, after, aud: aud.map((r) => ({ a: r.a, n: Number(r.n) })) };
    });
    expect(out.before.rows.length).toBeGreaterThanOrEqual(3);
    expect(out.after.rows).toEqual(out.before.rows);
    expect(out.after.rfn).toBe(out.before.rfn);
    expect(out.aud).toEqual([{ a: "TENANT", n: out.before.rows.length }]);
  });

  it("[CF6-EJP-MIG3] en la base: ningún ejercicio 'AUTHOR' que no se haya escrito después de M37 (los de antes quedaron TENANT)", async () => {
    const [m] = await db.$queryRaw<{ f: Date }[]>`
      SELECT finished_at AS f FROM _prisma_migrations WHERE migration_name = ${M37_NAME} AND rolled_back_at IS NULL`;
    expect(m?.f).toBeInstanceOf(Date);
    // `updatedAt` lo escribe la app en cada cambio (Prisma @updatedAt): un 'AUTHOR' con `updatedAt` anterior a M37 sería
    // una fila que la migración (o un UPDATE escondido) cambió sin pasar por la app.
    const [x] = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "Exercise" WHERE audience = 'AUTHOR' AND "updatedAt" < (${m.f}::timestamptz AT TIME ZONE 'UTC')`;
    expect(Number(x.n)).toBe(0);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG4] El CHECK
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG4] el CHECK rechaza AUTHOR en un global, AUTHOR sin autor y valores ajenos (3 roles); NULL → 23502; AUTHOR con consultorio y autor pasa", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        // Filas de arranque, cargadas como owner: un privado válido y un TENANT sin autor.
        const priv = insertExercise({ tenantId: A.tenantId, createdById: A.userId, audience: "AUTHOR" });
        await tx.$executeRawUnsafe(priv.sql, ...priv.params);
        const orphan = insertExercise({ tenantId: A.tenantId, createdById: null, audience: "TENANT" });
        await tx.$executeRawUnsafe(orphan.sql, ...orphan.params);
        const shared = insertExercise({ tenantId: A.tenantId, createdById: A.userId, audience: "TENANT" });
        await tx.$executeRawUnsafe(shared.sql, ...shared.params);
        await as(tx, mode);
        const r: Record<string, { code: string; message: string }> = {};
        r["ok AUTHOR con consultorio y autor"] = await tryInsert(tx, { tenantId: A.tenantId, createdById: A.userId, audience: "AUTHOR" });
        r["ok TENANT sin autor"] = await tryInsert(tx, { tenantId: A.tenantId, createdById: null, audience: "TENANT" });
        r["ok TENANT → AUTHOR con autor"] = await run(tx, `UPDATE "Exercise" SET audience = 'AUTHOR' WHERE id = $1`, shared.id);
        r["ok AUTHOR → TENANT"] = await run(tx, `UPDATE "Exercise" SET audience = 'TENANT' WHERE id = $1`, shared.id);
        r["no AUTHOR global"] = await tryInsert(tx, { tenantId: null, createdById: A.userId, audience: "AUTHOR" });
        r["no AUTHOR sin autor"] = await tryInsert(tx, { tenantId: A.tenantId, createdById: null, audience: "AUTHOR" });
        r["no TENANT → AUTHOR sin autor"] = await run(tx, `UPDATE "Exercise" SET audience = 'AUTHOR' WHERE id = $1`, orphan.id);
        r["no AUTHOR pierde el autor"] = await run(tx, `UPDATE "Exercise" SET "createdById" = NULL WHERE id = $1`, priv.id);
        for (const v of ["OWNER", "author", "PRIVATE", "", "TENANT "]) {
          r[`no valor «${v}»`] = await tryInsert(tx, { tenantId: A.tenantId, createdById: A.userId, audience: v });
        }
        r["null"] = await tryInsert(tx, { tenantId: A.tenantId, createdById: A.userId, audience: null });
        await tx.$executeRawUnsafe(`RESET ROLE`);
        const still = await tx.$queryRawUnsafe<{ id: string; a: string; c: string | null }[]>(
          `SELECT id, audience AS a, "createdById" AS c FROM "Exercise" WHERE id = ANY($1::text[]) ORDER BY id`,
          [priv.id, orphan.id]
        );
        return { r, still, priv: priv.id, orphan: orphan.id };
      });
      for (const [k, v] of Object.entries(out.r)) {
        if (k.startsWith("ok")) expect(v.code, `${mode} ${k}: ${v.message}`).toBe("OK");
        else if (k === "null") expect(v.code, `${mode} ${k}`).toBe("23502");
        else if (k === "no AUTHOR global" && mode === "kinesoft_app") {
          // La app no puede escribir un global (exercise_write exige su consultorio): la RLS lo frena antes que el CHECK.
          expect(v.code, `${mode} ${k}`).toBe("42501");
        } else {
          expect(v.code, `${mode} ${k}: ${v.message}`).toBe("23514");
          expect(v.message, `${mode} ${k}`).toMatch(/Exercise_audience_check/);
        }
      }
      // Los rechazos dejaron las filas como estaban (el SAVEPOINT volvió atrás solo esa sentencia).
      expect(out.still, mode).toEqual(
        [
          { id: out.priv, a: "AUTHOR", c: A.userId },
          { id: out.orphan, a: "TENANT", c: null },
        ].sort((a, b) => (a.id < b.id ? -1 : 1))
      );
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG5] Default
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG5] un INSERT que no nombra la columna recibe TENANT (3 roles, y un global del owner); el cliente de Prisma la conoce", async () => {
    for (const mode of MODES) {
      const got = await inTx(db, async (tx) => {
        await as(tx, mode);
        const own = await tryInsert(tx, { tenantId: A.tenantId, createdById: A.userId });
        const global = mode === "kinesoft_app" ? null : await tryInsert(tx, { tenantId: null, createdById: null });
        const r = await tx.$queryRawUnsafe<{ id: string; a: string }[]>(
          `SELECT id, audience AS a FROM "Exercise" WHERE id = ANY($1::text[]) ORDER BY id`,
          [own.id, global?.id ?? "-"]
        );
        return { own, global, r };
      });
      expect(got.own.code, `${mode}: ${got.own.message}`).toBe("OK");
      if (got.global) expect(got.global.code, `${mode}: ${got.global.message}`).toBe("OK");
      expect(got.r.map((x) => x.a), mode).toEqual(got.global ? ["TENANT", "TENANT"] : ["TENANT"]);
    }
    // El cliente generado (`npx prisma generate` después de aplicar): el campo existe y un alta sin él devuelve TENANT.
    expect(Object.keys(Prisma.ExerciseScalarFieldEnum)).toContain("audience");
    const viaPrisma = await inTx(db, (tx) =>
      tx.exercise.create({
        data: { slug: `ejpm-prisma-${uniqueSuffix()}`, name: "Ejercicio sintético", tenantId: A.tenantId, createdById: A.userId },
        select: { audience: true },
      })
    );
    expect(viaPrisma).toEqual({ audience: "TENANT" });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG6] RLS, no-op y los gates del --pre
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG6] policies de Exercise sin cambios, ENABLE + FORCE, sin triggers ni GRANTs a la Data API", async () => {
    const rls = await rlsState(db, ["Exercise"]);
    expect(rls.rel).toEqual([{ relname: "Exercise", rls: true, force: true }]);
    expect(rls.pol).toEqual(
      (Object.keys(M37_EXERCISE_POLICIES) as (keyof typeof M37_EXERCISE_POLICIES)[]).map((n) => ({
        tablename: "Exercise",
        policyname: n,
        cmd: M37_EXERCISE_POLICIES[n].cmd,
        qual: M37_EXERCISE_POLICIES[n].qual,
        with_check: M37_EXERCISE_POLICIES[n].withCheck,
      }))
    );
    // Las de M2 `rls_policies`, literales (si alguien las cambia, el «Solo yo» deja de ser lo único que falta en la base).
    expect(M37_EXERCISE_POLICIES.exercise_read.qual).toBe(`(("tenantId" IS NULL) OR ("tenantId" = app_current_tenant_id()))`);
    expect(M37_EXERCISE_POLICIES.exercise_write.withCheck).toBe(`("tenantId" = app_current_tenant_id())`);
    expect(rls.grants).toEqual([]);
    const [t] = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_trigger WHERE tgrelid = 'public."Exercise"'::regclass AND NOT tgisinternal`;
    expect(Number(t.n)).toBe(0);
  });

  it("[CF6-EJP-MIG6] una sola fila en _prisma_migrations con el checksum; el --pre la ve «ya aplicada» y saltea sus gates; forzado: absent y lastMigration caen", async () => {
    const rows = await db.$queryRaw<{ c: string; done: boolean; rb: boolean }[]>`
      SELECT checksum AS c, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rb
        FROM _prisma_migrations WHERE migration_name = ${M37_NAME}`;
    expect(rows).toEqual([{ c: sha(M37_NAME), done: true, rb: false }]);
    const opts = { ...PRECHECK, db };
    const pre = await runProdPrecheck(opts);
    const by = Object.fromEntries(pre.rows.map((r) => [r.id, r]));
    expect(by["pre.state.M37"]).toMatchObject({ status: "WARN", group: "M37" });
    expect(by["pre.state.M37"].detail).toMatch(/^ya aplicada .*: no hay nada que aplicar; sus prechecks se saltean$/);
    expect(by["pre.migrations.pending"]).toMatchObject({
      status: "PASS",
      // Desde CF6b W0 el título lista todas las pendientes de CF6 (armado desde PENDING_MIGRATIONS, como cf6-gd-mig).
      title: `Pendientes ⊆ ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} (M12..M33b ya aplicadas)`,
      detail: "0 pendientes (la base ya está al día)",
    });
    const gates = ["pre.M37.absent", "pre.M37.authors", "pre.M37.lastMigration", "pre.M37.targets"];
    expect(pre.rows.filter((r) => r.group === "M37").map((r) => r.id).sort()).toEqual([...gates, "pre.state.M37"].sort());
    for (const id of gates) expect(by[id], id).toMatchObject({ status: "SKIP", detail: "M37 ya aplicada" });
    expect(pre.rows.filter((r) => r.status === "FAIL" && !r.id.startsWith("pre.activity."))).toEqual([]);

    // Forzado (solo tests): con M37 puesta, los que miran «antes» caen con su motivo y ninguna consulta tira.
    const forced = await runProdPrecheck({ ...opts, evaluateApplied: true });
    const f = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    expect(f["pre.M37.absent"]).toEqual(
      expect.objectContaining({ status: "FAIL", detail: expect.stringMatching(/columna Exercise\.audience, CHECK Exercise_audience_check$/) })
    );
    // En el Docker la última aplicada es la última pendiente de CF6 (M38 desde CF6b W0), no M36 (molde cf6-gd-mig).
    const lastLocal = PENDING_MIGRATIONS[PENDING_MIGRATIONS.length - 1].name;
    expect(f["pre.M37.lastMigration"]).toMatchObject({ status: "FAIL", detail: `última = ${lastLocal} (≠ ${M36_NAME}): prod no está donde el runbook supone` });
    expect(f["pre.M37.targets"]).toMatchObject({
      status: "PASS",
      detail: "Exercise.tenantId y Exercise.createdById son text · Exercise: ENABLE + FORCE; exercise_read, exercise_write exactas; sin triggers",
    });
    expect(f["pre.M37.authors"].status).toBe("PASS");
  });

  it("[CF6-EJP-MIG6] los gates pre.M37.* con M37 deshecha (ROLLBACK): PASS; targets cae con un trigger, una policy cambiada, sin FORCE o createdById de otro tipo", async () => {
    const out = await inTx(db, async (tx) => {
      const withM37 = await m37AbsentCheck(tx);
      await tx.$executeRawUnsafe(UNDO_M37);
      const before = { absent: await m37AbsentCheck(tx), targets: await m37TargetsCheck(tx) };
      const broken: Record<string, Awaited<ReturnType<typeof m37TargetsCheck>>> = {};
      const breakWith = async (name: string, ...ddl: string[]) => {
        await tx.$executeRawUnsafe(`SAVEPOINT ejpm_break`);
        for (const s of ddl) await tx.$executeRawUnsafe(s);
        broken[name] = await m37TargetsCheck(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ejpm_break`);
      };
      await breakWith(
        "trigger",
        `CREATE FUNCTION ejpm_noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`,
        `CREATE TRIGGER "Exercise_ejpm" BEFORE UPDATE ON "Exercise" FOR EACH ROW EXECUTE FUNCTION ejpm_noop()`,
        `ALTER TABLE "Exercise" DISABLE TRIGGER "Exercise_ejpm"`
      );
      await breakWith("policy", `ALTER POLICY exercise_read ON "Exercise" USING (true)`);
      await breakWith("extraPolicy", `CREATE POLICY exercise_extra ON "Exercise" FOR SELECT USING (true)`);
      await breakWith("noForce", `ALTER TABLE "Exercise" NO FORCE ROW LEVEL SECURITY`);
      await breakWith("type", `ALTER TABLE "Exercise" ALTER COLUMN "createdById" TYPE varchar(64)`);
      const after = await m37TargetsCheck(tx);
      return { withM37, before, broken, after };
    });
    expect(out.withM37.status).toBe("FAIL");
    expect(out.before).toEqual({
      absent: { status: "PASS", detail: "ninguno de los 2 objetos existe todavía" },
      targets: {
        status: "PASS",
        detail: "Exercise.tenantId y Exercise.createdById son text · Exercise: ENABLE + FORCE; exercise_read, exercise_write exactas; sin triggers",
      },
    });
    expect(out.broken.trigger).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/Exercise tiene triggers \(no debería\): Exercise_ejpm/) });
    expect(out.broken.policy).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/exercise_read distinta a la del repo/) });
    expect(out.broken.extraPolicy).toMatchObject({ status: "FAIL", detail: expect.stringMatching(/policies de más: exercise_extra/) });
    expect(out.broken.noForce).toMatchObject({ status: "FAIL", detail: "RLS sin FORCE" });
    expect(out.broken.type).toMatchObject({ status: "FAIL", detail: "no existen o no son text: Exercise.createdById (varchar)" });
    expect(out.after.status).toBe("PASS");
    // El ROLLBACK devolvió M37 entera.
    const [n] = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_constraint WHERE conname = 'Exercise_audience_check' AND conrelid = 'public."Exercise"'::regclass`;
    expect(Number(n.n)).toBe(1);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-EJP-MIG7] Precheck --post y pre.M37.authors
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-EJP-MIG7] --post: post.M37.* en PASS con su detalle exacto; post.migrate.checksums termina en las pendientes de CF6", async () => {
    const post = await runProdPrecheck({ ...PRECHECK, db, mode: "post" });
    const by = Object.fromEntries(post.rows.map((r) => [r.id, r]));
    const ids = ["post.M37.audience", "post.M37.checks", "post.M37.columns", "post.M37.rls"];
    expect(post.rows.filter((r) => r.group === "M37").map((r) => r.id).sort()).toEqual(ids);
    for (const id of [...ids, "post.M31.columns", "post.M31.checks", "post.migrate.status", "post.migrate.checksums"]) {
      expect(by[id]?.status, `${id}: ${by[id]?.detail}`).toBe("PASS");
    }
    expect(by["post.M37.columns"].detail).toBe(`Exercise.audience ${M37_COLUMN_SHAPE}; DEFAULT solo de catálogo: sí`);
    expect(by["post.M37.checks"].detail).toBe(
      "1 CHECK validados · definición = la del SQL de M37; Exercise con Exercise_audience_check, Exercise_f1_defaults_check"
    );
    expect(by["post.M37.rls"].detail).toBe("Exercise: ENABLE + FORCE; exercise_read, exercise_write exactas; sin triggers");
    expect(by["post.M37.audience"].detail).toMatch(/^\d+ TENANT \(\d+ globales\) · \d+ AUTHOR$/);
    expect(by["post.migrate.checksums"].detail).toMatch(
      new RegExp(`, M33b, ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} con el checksum verificado$`)
    );
    expect(post.failed).toBe(false);
  });

  it("[CF6-EJP-MIG7] cada post.M37.* cae con su rotura (ROLLBACK): DEFAULT cambiado, CHECK distinto o de más, trigger deshabilitado", async () => {
    const out = await inTx(db, async (tx) => {
      const ok = {
        columns: await m37ColumnsCheck(tx),
        checks: await m37ChecksCheck(tx),
        rls: await m37ExerciseRlsCheck(tx),
        audience: await m37AudienceCheck(tx),
      };
      const res: Record<string, { status: string; detail: string }> = {};
      const breakWith = async (name: string, check: (t: Tx) => Promise<{ status: string; detail: string }>, ...ddl: string[]) => {
        await tx.$executeRawUnsafe(`SAVEPOINT ejpm_post`);
        for (const s of ddl) await tx.$executeRawUnsafe(s);
        res[name] = await check(tx);
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ejpm_post`);
      };
      await breakWith("default", m37ColumnsCheck, `ALTER TABLE "Exercise" ALTER COLUMN audience SET DEFAULT 'AUTHOR'`);
      await breakWith("nullable", m37ColumnsCheck, `ALTER TABLE "Exercise" ALTER COLUMN audience DROP NOT NULL`);
      await breakWith(
        "checkDef",
        m37ChecksCheck,
        `ALTER TABLE "Exercise" DROP CONSTRAINT "Exercise_audience_check"`,
        `ALTER TABLE "Exercise" ADD CONSTRAINT "Exercise_audience_check" CHECK (audience IN ('AUTHOR', 'TENANT'))`
      );
      await breakWith("checkExtra", m37ChecksCheck, `ALTER TABLE "Exercise" ADD CONSTRAINT "Exercise_ejpm_check" CHECK (difficulty >= 0)`);
      await breakWith("noCheck", m37ChecksCheck, `ALTER TABLE "Exercise" DROP CONSTRAINT "Exercise_audience_check"`);
      await breakWith(
        "disabledTrigger",
        m37ExerciseRlsCheck,
        `CREATE FUNCTION ejpm_noop2() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`,
        `CREATE TRIGGER "Exercise_ejpm2" BEFORE INSERT ON "Exercise" FOR EACH ROW EXECUTE FUNCTION ejpm_noop2()`,
        `ALTER TABLE "Exercise" DISABLE TRIGGER "Exercise_ejpm2"`
      );
      // Con una fila AUTHOR más, el conteo informativo la ve.
      const before = await m37AudienceCheck(tx);
      const e = insertExercise({ tenantId: A.tenantId, createdById: A.userId, audience: "AUTHOR" });
      await tx.$executeRawUnsafe(e.sql, ...e.params);
      const after = await m37AudienceCheck(tx);
      return { ok, res, before, after };
    });
    for (const [k, v] of Object.entries(out.ok)) expect(v.status, `${k}: ${v.detail}`).toBe("PASS");
    expect(out.res.default).toEqual({ status: "FAIL", detail: `Exercise.audience: text NO 'AUTHOR'::text (≠ ${M37_COLUMN_SHAPE})` });
    expect(out.res.nullable).toEqual({ status: "FAIL", detail: `Exercise.audience: text YES 'TENANT'::text (≠ ${M37_COLUMN_SHAPE})` });
    expect(out.res.checkDef).toEqual({ status: "FAIL", detail: "definición distinta a la del repo (¿creado a mano?): Exercise_audience_check" });
    expect(out.res.checkExtra).toEqual({
      status: "FAIL",
      detail: "Exercise: CHECK [Exercise_audience_check, Exercise_ejpm_check, Exercise_f1_defaults_check] ≠ [Exercise_audience_check, Exercise_f1_defaults_check]",
    });
    expect(out.res.noCheck).toEqual({ status: "FAIL", detail: "CHECK faltantes o sin validar: Exercise_audience_check" });
    expect(out.res.disabledTrigger).toMatchObject({ status: "FAIL", detail: "Exercise tiene triggers (no debería): Exercise_ejpm2" });
    const n = (d: string) => Number(/ · (\d+) AUTHOR$/.exec(d)?.[1]);
    expect(n(out.after.detail)).toBe(n(out.before.detail) + 1);
  });

  it("[CF6-EJP-MIG7] pre.M37.authors con fixtures: propios, sin autor, sin membresía viva y rol que no crea; el suspendido sigue siendo autor; el global no cuenta; sin PHI", async () => {
    const out = await inTx(db, async (tx) => {
      const ownOfA = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "Exercise" WHERE "tenantId" = $1`, A.tenantId);
      const before = await m37AuthorCounts(tx);
      // Personas del consultorio A: una Secretaria (no crea), un profesional quitado (archivado ⇒ deshabilitado) y uno
      // suspendido (sigue siendo autor, C-EJP4). Nombres sintéticos.
      const person = async (role: "ASSISTANT" | "PRACTITIONER", state: "live" | "archived" | "suspended") => {
        const userId = `ejpm-u-${uniqueSuffix()}`;
        await tx.userProfile.create({ data: { id: userId, email: `${userId}@test.local`, fullName: `Persona ${role}` } });
        const now = new Date();
        await tx.membership.create({
          data: {
            userId,
            tenantId: A.tenantId,
            role,
            acceptedAt: now,
            disabledAt: state === "live" ? null : now,
            archivedAt: state === "archived" ? now : null,
          },
        });
        return userId;
      };
      const assistant = await person("ASSISTANT", "live");
      const removed = await person("PRACTITIONER", "archived");
      const suspended = await person("PRACTITIONER", "suspended");
      const fixtures = [
        { tenantId: A.tenantId, createdById: A.userId }, // Titular: es autor y crea
        { tenantId: A.tenantId, createdById: null }, // sin autor
        { tenantId: A.tenantId, createdById: `ejpm-ghost-${uniqueSuffix()}` }, // id huérfano: sin membresía
        { tenantId: A.tenantId, createdById: removed }, // quitado del equipo: sin membresía viva
        { tenantId: A.tenantId, createdById: assistant }, // rol que no crea
        { tenantId: A.tenantId, createdById: suspended }, // suspendido: sigue siendo autor
        { tenantId: null, createdById: null }, // global de Plataforma: no es propio
      ];
      for (const o of fixtures) {
        const e = insertExercise(o);
        await tx.$executeRawUnsafe(e.sql, ...e.params);
      }
      const after = await m37AuthorCounts(tx);
      const check = await m37AuthorsCheck(tx);
      // Nunca FAIL: si la consulta tira (acá, la columna que lee renombrada), WARN con el motivo y la tx sigue viva.
      await tx.$executeRawUnsafe(`ALTER TABLE "Membership" RENAME COLUMN "archivedAt" TO "ejpmArchivedAt"`);
      const broken = await m37AuthorsCheck(tx);
      const alive = await tx.$queryRawUnsafe<{ x: number }[]>(`SELECT 1 AS x`);
      return { ownOfA: Number(ownOfA[0].n), before, after, check, broken, alive: alive.length };
    });
    expect({
      own: out.after.own - out.before.own,
      tenants: out.after.tenants - out.before.tenants,
      nullAuthor: out.after.nullAuthor - out.before.nullAuthor,
      noLiveMember: out.after.noLiveMember - out.before.noLiveMember,
      notCreatorRole: out.after.notCreatorRole - out.before.notCreatorRole,
    }).toEqual({ own: 6, tenants: out.ownOfA === 0 ? 1 : 0, nullAuthor: 1, noLiveMember: 2, notCreatorRole: 1 });
    expect(out.check).toEqual({
      status: "PASS",
      detail:
        `${out.after.own} propios en ${out.after.tenants} consultorios · ${out.after.nullAuthor} sin autor · ` +
        `${out.after.noLiveMember} con autor sin membresía viva · ${out.after.notCreatorRole} con autor de un rol que no crea (ni OWNER ni PRACTITIONER)`,
    });
    // Sin PHI: solo números y el texto fijo (ni ids, ni emails, ni nombres).
    expect(out.check.detail.replace(/\d+/g, "#")).toBe(
      "# propios en # consultorios · # sin autor · # con autor sin membresía viva · # con autor de un rol que no crea (ni OWNER ni PRACTITIONER)"
    );
    expect(out.broken.status).toBe("WARN");
    expect(out.broken.detail).toMatch(/^no se pudo contar \(informativo, no frena\): /);
    expect(out.alive).toBe(1);
  });
});

/**
 * M31 `20261113120000_bc_ejercicios` · F1 (ejercicios con imágenes 4:5, galería y compartir), ola W0, sesión EJ-MIG.
 * Diseño: `wip-20/bc-design-f1.md` §B (SQL literal) y contratos C-EJ1 / C-EJ2 / C-EJ5 / C-EJ6.
 *
 * Qué se prueba (molde imp-mig / pp-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada
 * caso de escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS
 * aplicado— y como `kinesoft_service` —el canal del link público—). SQL crudo con columnas explícitas: el test prueba
 * la BASE, no el schema de Prisma.
 *   [EJ-MIG1]  C-EJ1: la imagen es de un ejercicio PROPIO de ESTE consultorio. La FK compuesta (exerciseId, tenantId) →
 *              Exercise(id, tenantId) rechaza (23503) un ejercicio global (tenantId NULL no matchea) y uno de otro
 *              consultorio, aunque la conexión sea BYPASSRLS. Borrar el ejercicio se lleva sus imágenes (CASCADE).
 *   [EJ-MIG2]  CHECKs de ExerciseImage: posición 0..9 (la 11.ª no entra: 10 → 23514), solo JPEG/PNG, lados 320..4096,
 *              1..2 MiB, epígrafe ≤ 140 y no vacío.
 *   [EJ-MIG3]  El único (exerciseId, position) es DEFERRABLE INITIALLY DEFERRED: una posición repetida pasa la sentencia
 *              y falla al COMMIT (23505, no queda nada); permutar dos posiciones en una tx commitea.
 *   [EJ-MIG4]  C-EJ2: la clave de Storage es `tenants/<tenantId>/exercises/<exerciseId>/…` de ESA fila, ≤ 200 y sin `..`
 *              (otro consultorio / otro ejercicio / path traversal → 23514).
 *   [EJ-MIG5]  RLS de ExerciseImage (kinesoft_app): otro consultorio no ve, no modifica, no borra ni inserta; sin GUC no
 *              ve nada; el canal service ve todo.
 *   [EJ-MIG6]  C-EJ6: publicCode = 12 caracteres base58 (sin 0, O, I, l), con su fecha de emisión (los dos o ninguno), y
 *              único en toda la tabla (23505 también entre consultorios).
 *   [EJ-MIG7]  C-EJ5 + guard de M27: peso (1..300000 g) y descanso (1..900 s) se corrigen en un compartido vivo; uno
 *              revocado queda congelado (P0001), también su código; revocar y poner publicCode en NULL en el MISMO UPDATE
 *              pasa (por eso XS lo limpia ahí: después ya no se puede). Desde M32 (EJ-MIG-H1) revocar SIN limpiarlo → 23514.
 *   [EJ-MIG8]  Exercise: `updatedAt` NOT NULL DEFAULT CURRENT_TIMESTAMP (filas viejas con la hora del ALTER, ninguna NULL;
 *              un INSERT sin la columna la toma) y los defaults de peso/descanso con los mismos rangos.
 *   [EJ-MIG9]  Objetos con su definición exacta: columnas, CHECKs, FKs, índices (el único DEFERRABLE, el (id, tenantId)
 *              de Exercise, el de publicCode), RLS + FORCE + policy, GRANT a la app y al service y 0 a anon/authenticated.
 *   [EJ-MIG10] Precheck de prod: `--post` da PASS en cada `post.M31.*`; `--pre` con `evaluateApplied` corre su SQL y da
 *              el veredicto real sobre la ya aplicada.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`), salvo [EJ-MIG3], que necesita COMMIT de verdad (borra lo
 * suyo al final). Consultorios, fichas y ejercicios de los fixtures se crean comiteados y se van en el afterAll.
 */
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, codeOf, columns, constraintDefs, indexNames, inTx, rlsState, TENANT_QUAL } from "@/tests/helpers/migration-sql";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { runProdPrecheck } from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");

/** Mensajes del guard de M27 (el texto es contrato: XS los mapea a copy). */
const GUARD_REVOKED = /ya está revocado/;
/** Un código base58 válido de 12 (alfabeto de Bitcoin: sin 0, O, I ni l). */
const code58 = () => {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let s = "";
  for (let i = 0; i < 12; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
};

describe.skipIf(!RUN)("M31 bc_ejercicios", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let pA: string; // ficha de A
  let pB: string; // ficha de B
  let exA: string; // ejercicio propio de A
  let exA2: string; // otro propio de A (para claves de otro ejercicio)
  let exB: string; // propio de B
  let exG: string; // global (tenantId NULL)

  async function insertExercise(x: Pick<Tx, "$executeRawUnsafe">, tenantId: string | null): Promise<string> {
    const id = `ejm-ex-${uniqueSuffix()}`;
    // Sin "updatedAt": antes de M31 no existe y después tiene DEFAULT (lo fija [EJ-MIG8]).
    await x.$executeRawUnsafe(
      `INSERT INTO "Exercise" (id, slug, name, kind, "tenantId") VALUES ($1, $1, 'Ejercicio EJ-MIG', 'EXERCISE'::"ExerciseKind", $2)`,
      id,
      tenantId
    );
    return id;
  }

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    pA = await addPatient(db, A);
    pB = await addPatient(db, B);
    exA = await insertExercise(db, A.tenantId);
    exA2 = await insertExercise(db, A.tenantId);
    exB = await insertExercise(db, B.tenantId);
    exG = await insertExercise(db, null);
  });
  afterAll(async () => {
    // Los propios se van con el CASCADE del consultorio (y sus imágenes con ellos); el global no tiene consultorio. Los
    // compartidos de los tests son de txs con ROLLBACK: ninguno comiteado lo frena (PatientExerciseShare → Exercise es
    // RESTRICT).
    await A?.cleanup();
    await B?.cleanup();
    if (exG) await db.$executeRaw`DELETE FROM "Exercise" WHERE id = ${exG}`;
    await db.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────

  type Exec = Pick<Tx, "$executeRawUnsafe">;
  type ImageOpts = {
    tenantId?: string;
    exerciseId?: string;
    position?: number;
    storageKey?: string;
    mime?: string;
    width?: number;
    height?: number;
    sizeBytes?: number;
    caption?: string | null;
  };
  /** Imagen de A/exA por defecto: 1080×1350 JPEG (lo que sale del recorte de C-EJ2) en la posición 0. */
  async function insertImage(x: Exec, o: ImageOpts = {}): Promise<string> {
    const id = `ejm-img-${uniqueSuffix()}`;
    const tenantId = o.tenantId ?? A.tenantId;
    const exerciseId = o.exerciseId ?? exA;
    await x.$executeRawUnsafe(
      `INSERT INTO "ExerciseImage" (id, "tenantId", "exerciseId", position, "storageKey", mime, width, height, "sizeBytes",
         caption, "createdByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'test-user', now() AT TIME ZONE 'UTC')`,
      id,
      tenantId,
      exerciseId,
      o.position ?? 0,
      o.storageKey ?? `tenants/${tenantId}/exercises/${exerciseId}/${id}.jpg`,
      o.mime ?? "image/jpeg",
      o.width ?? 1080,
      o.height ?? 1350,
      o.sizeBytes ?? 250_000,
      o.caption === undefined ? null : o.caption
    );
    return id;
  }

  async function insertShare(x: Exec, o: { tenantId?: string; patientId?: string; exerciseId?: string } = {}): Promise<string> {
    const id = `ejm-xs-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "PatientExerciseShare" (id, "tenantId", "patientId", "exerciseId", sets, reps, "sharedByUserId", "updatedAt")
       VALUES ($1, $2, $3, $4, 3, 12, 'staff-user', now() AT TIME ZONE 'UTC')`,
      id,
      o.tenantId ?? A.tenantId,
      o.patientId ?? pA,
      o.exerciseId ?? exA
    );
    return id;
  }

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG1] FK compuesta: solo ejercicios propios de este consultorio
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG1] imagen de un ejercicio global o de otro consultorio → 23503; el propio entra; borrar el ejercicio se la lleva", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const global = await attempt(tx, () => insertImage(tx, { exerciseId: exG }));
        const other = await attempt(tx, () => insertImage(tx, { exerciseId: exB }));
        const own = await attempt(tx, () => insertImage(tx, { exerciseId: exA }));
        // Borrar un propio (sin compartidos) se lleva sus imágenes: la imagen no vive sin su ejercicio.
        const ex = await insertExercise(tx, A.tenantId);
        const img = await insertImage(tx, { exerciseId: ex });
        await tx.$executeRawUnsafe(`DELETE FROM "Exercise" WHERE id = $1`, ex);
        const left = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "ExerciseImage" WHERE id = $1`, img);
        return { global, other, own, left: left[0].n };
      });
      expect(out.global.code, `${mode}: ${out.global.message}`).toBe("23503");
      expect(out.global.message, mode).toMatch(/ExerciseImage_exercise_tenant_fkey/);
      expect(out.other.code, `${mode}: ${out.other.message}`).toBe("23503");
      expect(out.own.code, `${mode}: ${out.own.message}`).toBe("OK");
      expect(out.left, mode).toBe(0);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG2] CHECKs de ExerciseImage
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG2] posición 0..9 (10 → 23514), JPEG/PNG, lados 320..4096, ≤ 2 MiB, epígrafe ≤ 140 y no vacío", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (o: ImageOpts) => (await attempt(tx, () => insertImage(tx, o))).code;
        return {
          pos0: await c({ position: 0 }),
          pos9: await c({ position: 9 }),
          pos10: await c({ position: 10 }),
          posNeg: await c({ position: -1 }),
          png: await c({ position: 1, mime: "image/png" }),
          webp: await c({ position: 2, mime: "image/webp" }),
          heic: await c({ position: 2, mime: "image/heic" }),
          w319: await c({ position: 2, width: 319 }),
          h4097: await c({ position: 2, height: 4097 }),
          edge: await c({ position: 2, width: 320, height: 4096 }),
          size0: await c({ position: 3, sizeBytes: 0 }),
          sizeMax: await c({ position: 3, sizeBytes: 2_097_152 }),
          sizeOver: await c({ position: 4, sizeBytes: 2_097_153 }),
          capBlank: await c({ position: 4, caption: "   " }),
          cap141: await c({ position: 4, caption: "x".repeat(141) }),
          cap140: await c({ position: 4, caption: "x".repeat(140) }),
        };
      });
      expect(out, mode).toEqual({
        pos0: "OK",
        pos9: "OK",
        pos10: "23514",
        posNeg: "23514",
        png: "OK",
        webp: "23514",
        heic: "23514",
        w319: "23514",
        h4097: "23514",
        edge: "OK",
        size0: "23514",
        sizeMax: "OK",
        sizeOver: "23514",
        capBlank: "23514",
        cap141: "23514",
        cap140: "OK",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG3] Único (exerciseId, position) DEFERRABLE INITIALLY DEFERRED
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG3] una posición repetida pasa la sentencia y falla al COMMIT (23505, no queda nada); la permuta commitea", async () => {
    for (const mode of MODES) {
      // Cada modo con un ejercicio propio nuevo, comiteado: el COMMIT de verdad es lo que se prueba.
      const ex = await insertExercise(db, A.tenantId);
      try {
        let inserted = 0;
        let commitErr: unknown = null;
        await db
          .$transaction(async (tx) => {
            await as(tx, mode);
            await insertImage(tx, { exerciseId: ex, position: 0 });
            await insertImage(tx, { exerciseId: ex, position: 0 });
            inserted = 2; // las dos sentencias pasaron: el chequeo quedó para el COMMIT
          })
          .catch((e: unknown) => {
            commitErr = e;
          });
        expect(inserted, mode).toBe(2);
        expect(commitErr, mode).not.toBeNull();
        // Al COMMIT, Prisma traduce el 23505 a P2002 con las columnas del único (sin el nombre de la constraint): eso es
        // lo que ve la ingesta si dos altas se cruzan sin el advisory lock. Con RLS (kinesoft_app) Postgres no manda el
        // DETAIL y Prisma dice «(not available)»: ahí solo se fija el código; las columnas las fijan owner y service.
        const err = codeOf(commitErr);
        expect(err.code, `${mode}: ${err.message}`).toBe("P2002");
        expect(err.message, mode).toMatch(
          mode === "kinesoft_app" ? /Unique constraint failed/ : /Unique constraint failed on the fields: \(`exerciseId`,`position`\)/
        );
        const after = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "ExerciseImage" WHERE "exerciseId" = ${ex}`;
        expect(after[0].n, mode).toBe(0);

        // Permuta: 0 ↔ 1 en una tx, sentencia por sentencia (en el medio hay dos en la misma posición).
        const i0 = await insertImage(db, { exerciseId: ex, position: 0 });
        const i1 = await insertImage(db, { exerciseId: ex, position: 1 });
        await db.$transaction(async (tx) => {
          await as(tx, mode);
          await tx.$executeRawUnsafe(`UPDATE "ExerciseImage" SET position = 1 WHERE id = $1`, i0);
          await tx.$executeRawUnsafe(`UPDATE "ExerciseImage" SET position = 0 WHERE id = $1`, i1);
        });
        const pos = await db.$queryRaw<{ id: string; position: number }[]>`
          SELECT id, position FROM "ExerciseImage" WHERE "exerciseId" = ${ex} ORDER BY position`;
        expect(pos, mode).toEqual([
          { id: i1, position: 0 },
          { id: i0, position: 1 },
        ]);
      } finally {
        await db.$executeRaw`DELETE FROM "Exercise" WHERE id = ${ex}`; // CASCADE a sus imágenes
      }
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG4] Clave de Storage de ESA fila
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG4] storageKey con el prefijo de otro consultorio u otro ejercicio, con `..` o > 200 → 23514", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const c = async (storageKey: string, position: number) => (await attempt(tx, () => insertImage(tx, { storageKey, position }))).code;
        const base = `tenants/${A.tenantId}/exercises/${exA}/`;
        return {
          ok: await c(`${base}img-1.jpg`, 0),
          otherTenant: await c(`tenants/${B.tenantId}/exercises/${exA}/img-2.jpg`, 1),
          otherExercise: await c(`tenants/${A.tenantId}/exercises/${exA2}/img-3.jpg`, 1),
          noPrefix: await c(`exercises/${exA}/img-4.jpg`, 1),
          traversal: await c(`${base}../../${B.tenantId}/x.jpg`, 1),
          long: await c(`${base}${"a".repeat(201 - base.length)}`, 1),
          max: await c(`${base}${"a".repeat(200 - base.length)}`, 1),
        };
      });
      expect(out, mode).toEqual({
        ok: "OK",
        otherTenant: "23514",
        otherExercise: "23514",
        noPrefix: "23514",
        traversal: "23514",
        long: "23514",
        max: "OK",
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG5] RLS de ExerciseImage
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG5] kinesoft_app: otro consultorio no ve, no modifica, no borra ni inserta; sin GUC nada; service ve todo", async () => {
    const out = await inTx(db, async (tx) => {
      const img = await insertImage(tx, { position: 5 });
      const count = async () =>
        (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "ExerciseImage" WHERE id = $1`, img))[0].n;
      await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
      const service = await count();
      await tx.$executeRawUnsafe(`RESET ROLE`);
      await asApp(tx, A.tenantId);
      const own = await count();
      const ownUpdate = await tx.$executeRawUnsafe(`UPDATE "ExerciseImage" SET caption = 'Paso 1' WHERE id = $1`, img);
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${B.tenantId}, true)`;
      const other = await count();
      const upd = await tx.$executeRawUnsafe(`UPDATE "ExerciseImage" SET position = 6 WHERE id = $1`, img);
      const del = await tx.$executeRawUnsafe(`DELETE FROM "ExerciseImage" WHERE id = $1`, img);
      // Con el GUC de B, una fila de A no pasa el WITH CHECK (ni siquiera con su ejercicio propio).
      const ins = await attempt(tx, () => insertImage(tx, { position: 7 }));
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', '', true)`;
      const none = await count();
      await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${A.tenantId}, true)`;
      const state = await tx.$queryRawUnsafe<{ position: number; caption: string | null }[]>(
        `SELECT position, caption FROM "ExerciseImage" WHERE id = $1`,
        img
      );
      return { service, own, ownUpdate, other, upd, del, ins, none, state: state[0] };
    });
    expect(out.service).toBe(1);
    expect(out.own).toBe(1);
    expect(out.ownUpdate).toBe(1);
    expect(out.other).toBe(0);
    expect([out.upd, out.del]).toEqual([0, 0]);
    expect(out.ins.code).toBe("42501");
    expect(out.none).toBe(0);
    expect(out.state).toEqual({ position: 5, caption: "Paso 1" });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG6] publicCode: forma y unicidad
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG6] publicCode base58 de 12 con su fecha (los dos o ninguno) y único en toda la tabla", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const s1 = await insertShare(tx, { exerciseId: exA });
        const s2 = await insertShare(tx, { exerciseId: exG });
        const set = async (id: string, code: string | null, issued: boolean) =>
          (
            await attempt(tx, () =>
              tx.$executeRawUnsafe(
                `UPDATE "PatientExerciseShare" SET "publicCode" = $2,
                   "publicCodeIssuedAt" = CASE WHEN $3::boolean THEN now() AT TIME ZONE 'UTC' END WHERE id = $1`,
                id,
                code,
                issued
              )
            )
          ).code;
        const good = code58();
        return {
          short: await set(s1, good.slice(0, 11), true),
          long: await set(s1, `${good}x`, true),
          zero: await set(s1, `0${good.slice(1)}`, true),
          bigO: await set(s1, `O${good.slice(1)}`, true),
          bigI: await set(s1, `I${good.slice(1)}`, true),
          smallL: await set(s1, `l${good.slice(1)}`, true),
          dash: await set(s1, `-${good.slice(1)}`, true),
          noDate: await set(s1, good, false),
          dateOnly: await set(s1, null, true),
          ok: await set(s1, good, true),
          dup: await set(s2, good, true),
          clear: await set(s1, null, false),
          reuse: await set(s2, good, true),
        };
      });
      expect(out, mode).toEqual({
        short: "23514",
        long: "23514",
        zero: "23514",
        bigO: "23514",
        bigI: "23514",
        smallL: "23514",
        dash: "23514",
        noDate: "23514",
        dateOnly: "23514",
        ok: "OK",
        dup: "23505",
        clear: "OK",
        // Desactivado (NULL) el código queda libre: el único no mira los NULL.
        reuse: "OK",
      });
    }
    // Entre consultorios: el código es global (el link no lleva el consultorio). Owner y service ven B; la app con el
    // GUC de A no puede escribir en B, así que este caso va como owner.
    const cross = await inTx(db, async (tx) => {
      const sA = await insertShare(tx, { exerciseId: exA });
      const sB = await insertShare(tx, { tenantId: B.tenantId, patientId: pB, exerciseId: exB });
      const c = code58();
      const put = (id: string) =>
        tx.$executeRawUnsafe(
          `UPDATE "PatientExerciseShare" SET "publicCode" = $2, "publicCodeIssuedAt" = now() AT TIME ZONE 'UTC' WHERE id = $1`,
          id,
          c
        );
      return { a: await attempt(tx, () => put(sA)), b: await attempt(tx, () => put(sB)) };
    });
    expect(cross.a.code).toBe("OK");
    expect(cross.b.code).toBe("23505");
    expect(cross.b.message).toMatch(/PatientExerciseShare_publicCode_key|Key \("publicCode"\)=/);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG7] Peso y descanso; congelado al revocar
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG7] peso/descanso en un compartido vivo; revocado → P0001; revocar limpia el código en el mismo UPDATE", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const s = await insertShare(tx);
        const upd = async (id: string, sql: string, ...v: unknown[]) =>
          attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "PatientExerciseShare" SET ${sql} WHERE id = $1`, id, ...v));
        const w0 = (await upd(s, `"weightGrams" = 0`)).code;
        const wOver = (await upd(s, `"weightGrams" = 300001`)).code;
        const r0 = (await upd(s, `"restSeconds" = 0`)).code;
        const rOver = (await upd(s, `"restSeconds" = 901`)).code;
        const live = (await upd(s, `"weightGrams" = 2500, "restSeconds" = 90`)).code;
        const edges = (await upd(s, `"weightGrams" = 300000, "restSeconds" = 900`)).code;
        const code = code58();
        const withCode = (await upd(s, `"publicCode" = $2, "publicCodeIssuedAt" = now() AT TIME ZONE 'UTC'`, code)).code;
        // Revocar y desactivar el link en el MISMO UPDATE (lo que hace XS): pasa.
        const revoke = (
          await upd(s, `"revokedAt" = "sharedAt", "revokedByUserId" = 'staff-user', "publicCode" = NULL, "publicCodeIssuedAt" = NULL`)
        ).code;
        const row = (
          await tx.$queryRawUnsafe<{ w: number | null; r: number | null; c: string | null; revoked: boolean }[]>(
            `SELECT "weightGrams" AS w, "restSeconds" AS r, "publicCode" AS c, "revokedAt" IS NOT NULL AS revoked
               FROM "PatientExerciseShare" WHERE id = $1`,
            s
          )
        )[0];
        const frozenW = await upd(s, `"weightGrams" = 1000`);
        const frozenR = await upd(s, `"restSeconds" = 30`);
        const frozenCode = await upd(s, `"publicCode" = $2, "publicCodeIssuedAt" = now() AT TIME ZONE 'UTC'`, code58());
        // Desde M32 (BC2, EJ-MIG-H1, decisión de Martin del 13-nov) la base SÍ exige que lo revocado quede sin código
        // (CHECK PatientExerciseShare_revoked_no_code_check, lo fija hcr-mig [HCR-MIG12]): revocar sin limpiarlo → 23514
        // y la fila sigue viva con su código, que se puede limpiar después. Hasta M32 quedaba congelado CON el código.
        const s2 = await insertShare(tx, { exerciseId: exG });
        await upd(s2, `"publicCode" = $2, "publicCodeIssuedAt" = now() AT TIME ZONE 'UTC'`, code58());
        const revokeKeep = (await upd(s2, `"revokedAt" = "sharedAt", "revokedByUserId" = 'staff-user'`)).code;
        const clearLate = await upd(s2, `"publicCode" = NULL, "publicCodeIssuedAt" = NULL`);
        return { w0, wOver, r0, rOver, live, edges, withCode, revoke, row, frozenW, frozenR, frozenCode, revokeKeep, clearLate };
      });
      expect([out.w0, out.wOver, out.r0, out.rOver], mode).toEqual(["23514", "23514", "23514", "23514"]);
      expect([out.live, out.edges, out.withCode, out.revoke], mode).toEqual(["OK", "OK", "OK", "OK"]);
      expect(out.row, mode).toEqual({ w: 300000, r: 900, c: null, revoked: true });
      for (const r of [out.frozenW, out.frozenR, out.frozenCode]) {
        expect(r.code, `${mode}: ${r.message}`).toBe("P0001");
        expect(r.message, mode).toMatch(GUARD_REVOKED);
      }
      expect(out.revokeKeep, mode).toBe("23514");
      expect(out.clearLate.code, `${mode}: ${out.clearLate.message}`).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG8] Exercise: updatedAt y defaults
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG8] Exercise.updatedAt NOT NULL DEFAULT CURRENT_TIMESTAMP (ninguna NULL) y defaults de peso/descanso con sus rangos", async () => {
    const shape = await columns(db, "Exercise", ["updatedAt", "defaultWeightGrams", "defaultRestSeconds"]);
    expect(shape).toEqual({
      updatedAt: "timestamp NO CURRENT_TIMESTAMP",
      defaultWeightGrams: "int4 YES",
      defaultRestSeconds: "int4 YES",
    });
    const nulls = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Exercise" WHERE "updatedAt" IS NULL`;
    expect(nulls[0].n).toBe(0);
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const ex = await insertExercise(tx, A.tenantId); // sin "updatedAt": toma el DEFAULT
        const got = await tx.$queryRawUnsafe<{ ok: boolean }[]>(
          `SELECT "updatedAt" IS NOT NULL AS ok FROM "Exercise" WHERE id = $1`,
          ex
        );
        const set = async (sql: string) =>
          (await attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "Exercise" SET ${sql} WHERE id = $1`, ex))).code;
        return {
          stamped: got[0]?.ok,
          w0: await set(`"defaultWeightGrams" = 0`),
          wOver: await set(`"defaultWeightGrams" = 300001`),
          r0: await set(`"defaultRestSeconds" = 0`),
          rOver: await set(`"defaultRestSeconds" = 901`),
          ok: await set(`"defaultWeightGrams" = 500, "defaultRestSeconds" = 60`),
          edges: await set(`"defaultWeightGrams" = 300000, "defaultRestSeconds" = 900`),
          clear: await set(`"defaultWeightGrams" = NULL, "defaultRestSeconds" = NULL`),
        };
      });
      expect(out, mode).toEqual({ stamped: true, w0: "23514", wOver: "23514", r0: "23514", rOver: "23514", ok: "OK", edges: "OK", clear: "OK" });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG9] Objetos con su definición exacta
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG9] columnas, CHECKs, FKs, índices (único DEFERRABLE), RLS y GRANTs con su definición exacta", async () => {
    expect(await columns(db, "ExerciseImage")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      exerciseId: "text NO",
      position: "int4 NO",
      storageKey: "text NO",
      mime: "text NO",
      width: "int4 NO",
      height: "int4 NO",
      sizeBytes: "int4 NO",
      caption: "text YES",
      createdByUserId: "text NO",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      updatedAt: "timestamp NO",
    });
    expect(await columns(db, "PatientExerciseShare", ["weightGrams", "restSeconds", "publicCode", "publicCodeIssuedAt"])).toEqual({
      weightGrams: "int4 YES",
      restSeconds: "int4 YES",
      publicCode: "text YES",
      publicCodeIssuedAt: "timestamp YES",
    });
    const prec = await db.$queryRaw<{ n: string; p: number }[]>`
      SELECT table_name || '.' || column_name AS n, datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type LIKE 'timestamp%'
         AND (table_name = 'ExerciseImage' OR (table_name || '.' || column_name) IN ('Exercise.updatedAt', 'PatientExerciseShare.publicCodeIssuedAt'))
       ORDER BY 1`;
    expect(prec).toEqual([
      { n: "Exercise.updatedAt", p: 3 },
      { n: "ExerciseImage.createdAt", p: 3 },
      { n: "ExerciseImage.updatedAt", p: 3 },
      { n: "PatientExerciseShare.publicCodeIssuedAt", p: 3 },
    ]);

    expect(await constraintDefs(db, ["ExerciseImage"], "c")).toEqual({
      ExerciseImage_caption_check: `CHECK (((caption IS NULL) OR ((char_length(caption) <= 140) AND (btrim(caption) <> ''::text))))`,
      ExerciseImage_dims_check: `CHECK ((((width >= 320) AND (width <= 4096)) AND ((height >= 320) AND (height <= 4096))))`,
      ExerciseImage_mime_check: `CHECK ((mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text])))`,
      ExerciseImage_position_check: `CHECK ((("position" >= 0) AND ("position" <= 9)))`,
      ExerciseImage_size_check: `CHECK ((("sizeBytes" >= 1) AND ("sizeBytes" <= 2097152)))`,
      ExerciseImage_storageKey_check:
        `CHECK ((starts_with("storageKey", (((('tenants/'::text || "tenantId") || '/exercises/'::text) || "exerciseId") || '/'::text)) ` +
        `AND (char_length("storageKey") <= 200) AND (POSITION(('..'::text) IN ("storageKey")) = 0)))`,
    });
    const checks = await db.$queryRaw<{ n: string; def: string }[]>`
      SELECT conname AS n, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE contype = 'c' AND conname IN ('Exercise_f1_defaults_check', 'PatientExerciseShare_f1_prescription_check',
                                           'PatientExerciseShare_public_code_check') ORDER BY 1`;
    expect(Object.fromEntries(checks.map((x) => [x.n, x.def]))).toEqual({
      Exercise_f1_defaults_check:
        `CHECK (((("defaultWeightGrams" IS NULL) OR (("defaultWeightGrams" >= 1) AND ("defaultWeightGrams" <= 300000))) AND ` +
        `(("defaultRestSeconds" IS NULL) OR (("defaultRestSeconds" >= 1) AND ("defaultRestSeconds" <= 900)))))`,
      PatientExerciseShare_f1_prescription_check:
        `CHECK (((("weightGrams" IS NULL) OR (("weightGrams" >= 1) AND ("weightGrams" <= 300000))) AND ` +
        `(("restSeconds" IS NULL) OR (("restSeconds" >= 1) AND ("restSeconds" <= 900)))))`,
      PatientExerciseShare_public_code_check:
        `CHECK (((("publicCode" IS NULL) = ("publicCodeIssuedAt" IS NULL)) AND (("publicCode" IS NULL) OR ` +
        `("publicCode" ~ '^[1-9A-HJ-NP-Za-km-z]{12}$'::text))))`,
    });
    const unvalidated = await db.$queryRaw<{ n: string }[]>`
      SELECT conname AS n FROM pg_constraint
       WHERE NOT convalidated AND (conrelid = '"ExerciseImage"'::regclass
          OR conname IN ('Exercise_f1_defaults_check', 'PatientExerciseShare_f1_prescription_check', 'PatientExerciseShare_public_code_check'))`;
    expect(unvalidated).toEqual([]);

    expect(await constraintDefs(db, ["ExerciseImage"], "f")).toEqual({
      ExerciseImage_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
      ExerciseImage_exercise_tenant_fkey: `FOREIGN KEY ("exerciseId", "tenantId") REFERENCES "Exercise"(id, "tenantId") ON DELETE CASCADE`,
    });

    expect(await indexNames(db, ["ExerciseImage"])).toEqual([
      "ExerciseImage_exerciseId_tenantId_idx",
      "ExerciseImage_exercise_position_key",
      "ExerciseImage_pkey",
    ]);
    const idx = await db.$queryRaw<{ n: string; def: string; u: boolean; v: boolean }[]>`
      SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS u, i.indisvalid AS v
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname IN ('Exercise_id_tenantId_key', 'PatientExerciseShare_publicCode_key', 'ExerciseImage_exerciseId_tenantId_idx',
                           'ExerciseImage_exercise_position_key') ORDER BY 1`;
    expect(idx).toEqual([
      {
        n: "ExerciseImage_exerciseId_tenantId_idx",
        def: `CREATE INDEX "ExerciseImage_exerciseId_tenantId_idx" ON public."ExerciseImage" USING btree ("exerciseId", "tenantId")`,
        u: false,
        v: true,
      },
      {
        n: "ExerciseImage_exercise_position_key",
        def: `CREATE UNIQUE INDEX "ExerciseImage_exercise_position_key" ON public."ExerciseImage" USING btree ("exerciseId", "position")`,
        u: true,
        v: true,
      },
      {
        n: "Exercise_id_tenantId_key",
        def: `CREATE UNIQUE INDEX "Exercise_id_tenantId_key" ON public."Exercise" USING btree (id, "tenantId")`,
        u: true,
        v: true,
      },
      {
        n: "PatientExerciseShare_publicCode_key",
        def: `CREATE UNIQUE INDEX "PatientExerciseShare_publicCode_key" ON public."PatientExerciseShare" USING btree ("publicCode")`,
        u: true,
        v: true,
      },
    ]);
    // El único de posición es una CONSTRAINT diferible (Prisma no lo expresa: drift aceptado), no un índice suelto.
    const def = await db.$queryRaw<{ t: string; d: boolean; dd: boolean; def: string }[]>`
      SELECT contype::text AS t, condeferrable AS d, condeferred AS dd, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = 'ExerciseImage_exercise_position_key'`;
    expect(def).toEqual([{ t: "u", d: true, dd: true, def: `UNIQUE ("exerciseId", "position") DEFERRABLE INITIALLY DEFERRED` }]);

    const rls = await rlsState(db, ["ExerciseImage"]);
    expect(rls.rel).toEqual([{ relname: "ExerciseImage", rls: true, force: true }]);
    expect(rls.pol).toEqual([
      { tablename: "ExerciseImage", policyname: "ExerciseImage_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
    ]);
    expect(rls.grants).toEqual([]);
    const priv = await db.$queryRaw<{ r: string; ok: boolean }[]>`
      SELECT r.rolname AS r, has_table_privilege(r.oid, '"ExerciseImage"', 'SELECT,INSERT,UPDATE,DELETE') AS ok
        FROM pg_roles r WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1`;
    expect(priv).toEqual([
      { r: "kinesoft_app", ok: true },
      { r: "kinesoft_service", ok: true },
    ]);
    // El guard de M27 sigue siendo el mismo (no lista columnas: deja tocar las nuevas en un vivo y congela lo revocado).
    const md5 = await db.$queryRaw<{ m: string }[]>`SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'patient_exercise_share_guard'`;
    expect(md5).toEqual([{ m: "3ad298a29db9125dbc126a950df19d1e" }]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [EJ-MIG10] Precheck de prod (--pre / --post de M31)
  // ═══════════════════════════════════════════════════════════════════
  it("[EJ-MIG10] --post de M31 en PASS; --pre forzado corre su SQL y da el veredicto real", async () => {
    const opts = { db, migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const post = await runProdPrecheck({ ...opts, mode: "post" });
    const m31 = post.rows.filter((r) => r.group === "M31");
    expect(m31.map((r) => r.id).sort()).toEqual([
      "post.M31.checks",
      "post.M31.columns",
      "post.M31.fks",
      "post.M31.indexes",
      "post.M31.objects",
      "post.M31.rls",
      "post.M31.rows",
    ]);
    for (const r of m31) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M31.checks")?.detail).toMatch(/^9 CHECK validados · definiciones = las del SQL de M31/);
    expect(post.rows.find((r) => r.id === "post.M31.indexes")?.detail).toMatch(/DEFERRABLE INITIALLY DEFERRED/);

    const pre = await runProdPrecheck({ ...opts, mode: "pre" });
    // En el Docker M31 ya está aplicada: «ya aplicada» y sus prechecks SKIP.
    expect(pre.rows.find((r) => r.id === "pre.state.M31")?.status).toBe("WARN");
    const pre31 = pre.rows.filter((r) => r.group === "M31" && r.id !== "pre.state.M31");
    expect(pre31.map((r) => r.id)).toEqual([
      "pre.M31.absent",
      "pre.M31.lastMigration",
      "pre.M31.targets",
      "pre.M31.storage",
      "pre.M31.counts",
    ]);
    for (const r of pre31) expect(r.status, r.id).toBe("SKIP");

    const forced = await runProdPrecheck({ ...opts, mode: "pre", evaluateApplied: true });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const byId = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(byId["pre.M31.absent"].status).toBe("FAIL");
    for (const o of ["tabla ExerciseImage", "columna Exercise.updatedAt", "columna PatientExerciseShare.publicCode"]) {
      expect(byId["pre.M31.absent"].detail).toContain(o);
    }
    // M27 aplicada en el Docker: el guard tiene el md5 de M27 (en prod, antes del deploy, lo mismo o M27 en el mismo).
    expect(byId["pre.M31.targets"]).toMatchObject({ status: "PASS" });
    // Sin schema `storage` (no es Supabase): SKIP.
    expect(byId["pre.M31.storage"].status).toBe("SKIP");
    // §B: conteos de Exercise y PatientExerciseShare antes del deploy; el --post da los mismos totales (W0-REV).
    expect(byId["pre.M31.counts"]).toMatchObject({ status: "PASS" });
    expect(byId["pre.M31.counts"].detail).toMatch(/^\d+ ejercicios \(\d+ propios\) · \d+ compartidos$/);
    expect(post.rows.find((r) => r.id === "post.M31.rows")?.detail).toMatch(/^\d+ ejercicios · \d+ compartidos · \d+ imágenes/);
    // El ramal de constraints/índices de pre.M31.absent: su SQL, contra el Docker, encuentra los 3 CHECK y los 2 índices
    // sobre tablas que ya existen.
    const objs = await db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
       UNION ALL SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[]) ORDER BY 1`,
      ["Exercise_f1_defaults_check", "PatientExerciseShare_f1_prescription_check", "PatientExerciseShare_public_code_check"],
      ["Exercise_id_tenantId_key", "PatientExerciseShare_publicCode_key"]
    );
    expect(objs.map((x) => x.n)).toEqual([
      "Exercise_f1_defaults_check",
      "Exercise_id_tenantId_key",
      "PatientExerciseShare_f1_prescription_check",
      "PatientExerciseShare_publicCode_key",
      "PatientExerciseShare_public_code_check",
    ]);
  });
});

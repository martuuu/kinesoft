/**
 * [INF-S] Núcleo de `scripts/prod-precheck.ts` (§26.7) contra el Docker local, en los dos roles de la suite (el núcleo
 * siempre conecta con el owner, como el script con DIRECT_URL). El SCRIPT no se corre: lo corre Martin contra prod.
 *
 * Qué se fija:
 *  - `--post` sobre la base local (las 56 migraciones aplicadas) da PASS en todo; el único SKIP admitido es el de la
 *    Data API (en el Docker no existen los roles `anon`/`authenticated` de Supabase) y el de Storage.
 *  - `--pre` (CF4, 09-nov: M12..M24 ya están en prod —reset del 29/30-oct, push de CF2 del 02-nov y de CF3 del 05-nov—;
 *    la pendiente es M25, sola): exige M12..M24 PRESENTES (aplicadas con su checksum y con sus objetos: PASS) y, como en
 *    el Docker M25 también está aplicada, la marca «ya aplicada» y saltea `pre.M25.absent` y `pre.M25.lastMigration` en
 *    vez de dar FAIL. `pre.M22.reservedSlugs` corre siempre (depende del código de CF3, no de la migración).
 *  - Con `evaluateApplied`, `pre.M25.absent` y `pre.M25.lastMigration` corren igual y dan FAIL nombrando lo que
 *    encontraron (las columnas creadas; la última migración = la propia M25).
 *  - M22, M23 y M24 en el `--post` objeto por objeto (CF3: columnas, CHECK, trigger + md5 + INVOKER, informativos).
 *  - [CF4-MIG4] M25 en el `--post` objeto por objeto (columnas con DEFAULT y precisión, 0 NULLs, CHECK con su definición
 *    exacta) y en el `--pre` como pendiente permitida.
 *  - [CF5-MIG6] M26 (CF5, 10-nov) es la otra pendiente permitida (M25 + M26 en el mismo deploy si CF4 no se pusheó
 *    antes): `--post` objeto por objeto (columnas, los 2 CHECK y las 2 FK con su definición exacta, índice parcial, trigger
 *    `AFTER UPDATE OF status, "imputedBookingId"`, md5 nuevos de las 2 funciones) y `--pre` con `pre.M26.absent`,
 *    `lastMigration`, `md5` (= los de M18), `cancelReasons` y `liveHolds`; con `evaluateApplied` dan el veredicto real.
 *  - [PP-MIG11] M27 (PP, 11-nov) es la tercera pendiente permitida (M25 → M26 → M27 en el mismo deploy si las
 *    anteriores siguen sin push): `--post` objeto por objeto (5 tablas, 12 columnas, los 29 CHECK, las 8 FK y los 4
 *    parciales con su definición exacta, trigger + md5 + INVOKER, los 4 BEFORE DELETE de D-PP-20, RLS con 3 SERVICE_ONLY) y `--pre` con
 *    `pre.M27.absent`, `lastMigration` y `targets`; con `evaluateApplied` dan el veredicto real. Las expectativas de
 *    «la última aplicada en el Docker» usan la última del repo (no un nombre fijo): cada MIG nueva no las rompe.
 *  - [PP-MIG2-10] M28 (PP-W0b, 11-nov) es la cuarta pendiente permitida (M25 → M26 → M27 → M28): `--post` objeto por
 *    objeto (3 columnas + las 12 de OnlineChargeAllocation, los 5 CHECK, las 10 FK y los 2 parciales con su definición
 *    exacta, los 3 triggers de la asignación, md5 + INVOKER de las 6 funciones —las 2 de OnlineCharge pasan a agruparse
 *    en M28—, RLS, depositDrift = 0) y `--pre` con `pre.M28.absent`, `lastMigration`, `md5` (= los de M26, o los de M18
 *    si M26 va junto), `fkTargets` y `depositDrift`; con `evaluateApplied` dan el veredicto real.
 *  - M30 (BC1), M31 (F1) y M32 (BC2) son la quinta, la sexta y la séptima pendientes permitidas: sus `post.M3x.*` y sus
 *    `pre.*` forzados los fijan `imp-mig.test.ts` [IMP-MIG12], `ej-m31.test.ts` [EJ-MIG10] y `hcr-mig.test.ts`
 *    [HCR-MIG14]; acá solo las listas y los checksums.
 *  - [ARC-PRE1-4] M34 + M35 (BC4, Archivados) son la novena y la décima pendientes permitidas: [ARC-PRE1] la lista y los
 *    sha256; [ARC-PRE2] `--post` con sus 8 filas en PASS (columnas, CHECK exactos, únicos parciales exactos y los 4 viejos
 *    ausentes, VALIDATE, invariantes, choques, triggers de Booking); [ARC-PRE3] `--pre` con sus gates en SKIP (ya aplicadas)
 *    y forzado con el veredicto real; [ARC-PRE4] `pre.M35.oldUniques` / `collisions` dan FAIL cuando tienen que darlo (en
 *    ROLLBACK). Los casos de escritura de la base los fija `arc-mig.test.ts` ([ARC-MIG1-14]).
 *  - M33b (CZ, 15-nov) es la undécima pendiente permitida, ÚLTIMA por timestamp: sus `post.M33b.*` y `pre.M33b.*` (forzados
 *    y con el estado de antes) los fija `cz-mig.test.ts` [CZ-MIG9]; acá la lista, el checksum y que `post.M34.bookingTriggers`
 *    pase a la lista acumulada (3 triggers).
 *  - [CF3-MIG6] `pre.M22.reservedSlugs` da FAIL si un consultorio o un alias usa un slug que CF3 reserva.
 *  (Los prechecks de M20 —crossService, y su caso del día AR de ZF1— y los de Booking de M21 se borraron con sus
 *  migraciones aplicadas: ya no hay nada que aplicar y su SQL no corre más.)
 *  - Todo corre en UNA transacción READ ONLY: un write adentro rebota (25006).
 *  - El chequeo de `pg_dump` compara la versión local contra la del server (el backup con un pg_dump viejo falla).
 *  - La tabla impresa no lleva la URL de conexión.
 *  - [CF4-OPS2] `--roles` (plan §31.6) con los roles de `prisma/roles.local.sql` (kinesoft_app y, desde CF4,
 *    kinesoft_service): PASS en todo (max_connections puede ser WARN). Y una tabla nueva con `tenantId`, sin RLS y sin
 *    el INSERT del service, da FAIL nombrándola en los GRANTs y en la RLS (en una tx que termina en ROLLBACK).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { inTx } from "@/tests/helpers/migration-sql";
import {
  APPLIED_MIGRATIONS,
  EXPECTED_MD5,
  depositDriftCheck,
  LAST_APPLIED_BEFORE_PENDING,
  M22_NEW_RESERVED_SLUGS,
  M34_CHECK_DEFS,
  M35_DROPPED,
  M35_NEW_UNIQUES,
  m35CollisionsCheck,
  m35OldUniquesCheck,
  PENDING_MIGRATIONS,
  TRACKED_MIGRATIONS,
  collectRolesChecks,
  formatPrecheckTable,
  runProdPrecheck,
  withReadOnlyTx,
  type PrecheckResult,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
/** SKIP admitidos en el Docker local: no hay roles de la Data API ni schema `storage` de Supabase. */
const LOCAL_SKIPS = new Set(["dataapi.anon", "storage.buckets"]);
/** La última migración del repo = la última aplicada en el Docker (las de las salidas pendientes incluidas). */
const LAST_IN_REPO = TRACKED_MIGRATIONS[TRACKED_MIGRATIONS.length - 1].name;

describe.skipIf(!RUN)("[INF-S] prod-precheck (núcleo) contra el Docker local", () => {
  let db: PrismaClient;
  let post: PrecheckResult;
  let pre: PrecheckResult;

  beforeAll(async () => {
    db = ownerClient();
    // pg_dump 17: el local de la máquina puede ser otro; el chequeo de versión tiene su propio caso abajo.
    post = await runProdPrecheck({ db, mode: "post", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" });
    pre = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" });
    // INF_S_PRINT=1: muestra las dos tablas tal como las vería Martin (para revisar el copy sin correr el script).
    if (process.env.INF_S_PRINT === "1") console.log(`${formatPrecheckTable(pre)}\n\n${formatPrecheckTable(post)}`);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("[INF-S] --post en local: PASS en todo (SKIP solo Data API y Storage, que no existen en el Docker)", () => {
    expect(post.rows.length).toBeGreaterThan(20);
    const bad = post.rows.filter((r) => !(r.status === "PASS" || (r.status === "SKIP" && LOCAL_SKIPS.has(r.id))));
    expect(bad, JSON.stringify(bad, null, 2)).toEqual([]);
    expect(post.failed).toBe(false);
    // Los md5 de las 4 funciones y el estado de migrate están entre lo chequeado.
    for (const id of [
      "post.md5.clinical_note_guard",
      "post.md5.online_charge_guard",
      "post.md5.online_charge_sync_booking",
      "post.md5.saas_adjustment_guard",
      "post.migrate.status",
      "post.migrate.checksums",
    ]) {
      expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    }
    for (const m of TRACKED_MIGRATIONS) {
      expect(post.rows.some((r) => r.group === m.key && r.status === "PASS"), m.key).toBe(true);
    }
    for (const id of ["post.M20.objects", "post.M20.columns", "post.M20.checks", "post.M20.parallel"]) {
      expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    }
    // [CF2-MIG] M21 objeto por objeto (incluido indisvalid de los 2 índices de Booking y el md5 del guard).
    const m21 = post.rows.filter((r) => r.group === "M21").map((r) => r.id).sort();
    expect(m21).toEqual([
      "post.M21.checks",
      "post.M21.columns",
      "post.M21.fks",
      "post.M21.indexes",
      "post.M21.objects",
      "post.M21.optIn",
      "post.M21.rls",
      "post.M21.trigger",
    ]);
    for (const id of m21) expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    // [CF3-MIG] M22 objeto por objeto.
    const m22 = post.rows.filter((r) => r.group === "M22").map((r) => r.id).sort();
    expect(m22).toEqual(["post.M22.checks", "post.M22.columns", "post.M22.objects", "post.M22.optIn"]);
    for (const id of m22) expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    // [CF3-MIG2-6] M23 objeto por objeto (el trigger incluye el md5 de user_profile_license_stamp y INVOKER/search_path).
    const m23 = post.rows.filter((r) => r.group === "M23").map((r) => r.id).sort();
    expect(m23).toEqual(["post.M23.checks", "post.M23.columns", "post.M23.objects", "post.M23.optIn", "post.M23.trigger"]);
    for (const id of m23) expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M23.trigger")?.detail).toMatch(/UserProfile_license_stamp.*md5 = 112d2ddb.*INVOKER/);
    // [CF3-MIG3-6] M24 objeto por objeto (los 2 CHECK por nombre Y con la definición exacta del SQL).
    const m24 = post.rows.filter((r) => r.group === "M24").map((r) => r.id).sort();
    expect(m24).toEqual(["post.M24.checks", "post.M24.columns", "post.M24.objects", "post.M24.optIn"]);
    for (const id of m24) expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M24.checks")?.detail).toMatch(/2 CHECK validados · definiciones = las del SQL de M24/);
    expect(post.rows.find((r) => r.id === "post.M24.optIn")?.detail).toMatch(/usuarios, \d+ con foto; de \d+ profesionales, \d+ la publican/);
    // [CF5-MIG6] M26 objeto por objeto. Desde PP-W0b los md5 de las funciones de OnlineCharge se agrupan en M28 (las
    // reemplazó de nuevo; de ahí sale el valor esperado).
    const m26 = post.rows.filter((r) => r.group === "M26").map((r) => r.id).sort();
    expect(m26).toEqual([
      "post.M26.checks",
      "post.M26.columns",
      "post.M26.fks",
      "post.M26.imputed",
      "post.M26.index",
      "post.M26.objects",
      "post.M26.trigger",
    ]);
    for (const id of m26) expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M26.checks")?.detail).toMatch(/2 CHECK validados · definiciones = las del SQL de M26/);
    expect(post.rows.find((r) => r.id === "post.M26.fks")?.detail).toMatch(/2 FK validados · definiciones = las del SQL de M26/);
    expect(post.rows.find((r) => r.id === "post.M26.trigger")?.detail).toMatch(/AFTER UPDATE OF status, "imputedBookingId".*INVOKER/);
    // M18 sigue PASS con el CHECK de M26, los 2 de M28 y el de M33 (feeId) sumados a su cuenta (24 + 1 + 2 + 1).
    expect(post.rows.find((r) => r.id === "post.M18.checks")?.detail).toMatch(/^28 CHECK validados/);
    // [CF4-MIG4] M25 objeto por objeto (DEFAULT CURRENT_TIMESTAMP, 0 NULLs y el CHECK con la definición exacta).
    const m25 = post.rows.filter((r) => r.group === "M25").map((r) => r.id).sort();
    expect(m25).toEqual(["post.M25.checks", "post.M25.columns", "post.M25.objects"]);
    for (const id of m25) expect(post.rows.find((r) => r.id === id)?.status, id).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M25.columns")?.detail).toMatch(/\d+ servicios, 0 con updatedAt NULL/);
    expect(post.rows.find((r) => r.id === "post.M25.checks")?.detail).toMatch(/1 CHECK validados · definición = la del SQL de M25/);
    // [EJ-MIG10] M31 (F1), [HCR-MIG14] M32 (BC2) y [AUS-MIG13] M33 (BC3) sumadas al final de las verificadas (sus
    // post.M3x.* los fijan tests/integration/ej-m31.test.ts, hcr-mig.test.ts y aus-mig.test.ts).
    expect(post.rows.find((r) => r.id === "post.migrate.checksums")?.detail).toMatch(/M22, M23, M24, M25, M26, M27, M28, M30, M31, M32, M33, M34, M35, M33b con el checksum verificado/);
    // [PP-MIG11] M27 objeto por objeto (definiciones exactas de CHECK, FK y parciales; md5 del guard; RLS).
    const m27 = post.rows.filter((r) => r.group === "M27").map((r) => r.id).sort();
    expect(m27).toEqual([
      "post.M27.checks",
      "post.M27.columns",
      "post.M27.fks",
      "post.M27.indexes",
      "post.M27.noHardDelete",
      "post.M27.objects",
      "post.M27.rls",
      "post.M27.rows",
      "post.M27.trigger",
    ]);
    for (const id of m27) expect(post.rows.find((r) => r.id === id)?.status, `${id}: ${post.rows.find((r) => r.id === id)?.detail}`).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M27.checks")?.detail).toMatch(/^29 CHECK validados · definiciones = las del SQL de M27/);
    expect(post.rows.find((r) => r.id === "post.M27.fks")?.detail).toMatch(/^8 FK validados · definiciones = las del SQL de M27/);
    expect(post.rows.find((r) => r.id === "post.M27.indexes")?.detail).toBe("16 índices válidos; 4 parciales exactos, 3 únicos");
    expect(post.rows.find((r) => r.id === "post.M27.trigger")?.detail).toMatch(
      /PatientExerciseShare_guard BEFORE INSERT OR UPDATE · md5 = 3ad298a29db9125dbc126a950df19d1e · INVOKER/
    );
    expect(post.rows.find((r) => r.id === "post.M27.rls")?.detail).toBe("5 tablas con ENABLE + FORCE; 2 policies exactas");
    // D-PP-20 en la base: BEFORE DELETE en las 4 tablas (no en PortalOtpChallenge) + md5 de pp_no_hard_delete().
    expect(post.rows.find((r) => r.id === "post.M27.noHardDelete")?.detail).toBe(
      "4 triggers BEFORE DELETE: PatientUserProfile, PatientUserAddress, PatientExerciseShare, PortalLinkRequest · md5 = cb3b6ac325a83c73be10b128643e9389"
    );
    // Las 5 tablas nuevas entran en el chequeo de GRANT del rol de la app (DEFAULT PRIVILEGES).
    expect(post.rows.find((r) => r.id === "post.grants.app")?.title).toMatch(/SELECT sobre las \d+ tablas nuevas/);
    // [PP-MIG2-10] M28 objeto por objeto (definiciones exactas; md5 de las 6 funciones; RLS; sin drift de la seña). Desde
    // [AUS-MIG13] (BC3) el md5 de online_charge_guard se agrupa en M33, que la reemplazó (cuerpo de M28 + feeId); el que
    // exigen post.md5.online_charge_guard y post.M28.functions es el de DESPUÉS del deploy (EXPECTED_MD5).
    const m28 = post.rows.filter((r) => r.group === "M28").map((r) => r.id).sort();
    expect(m28).toEqual([
      "post.M28.checks",
      "post.M28.columns",
      "post.M28.depositDrift",
      "post.M28.fks",
      "post.M28.functions",
      "post.M28.indexes",
      "post.M28.objects",
      "post.M28.rls",
      "post.M28.rows",
      "post.M28.triggers",
      "post.md5.online_charge_sync_booking",
    ]);
    for (const id of m28) expect(post.rows.find((r) => r.id === id)?.status, `${id}: ${post.rows.find((r) => r.id === id)?.detail}`).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.md5.online_charge_guard")).toMatchObject({
      status: "PASS",
      group: "M33",
      detail: "md5 = f2e373694617d993bb31824a7f1f3b72",
    });
    expect(post.rows.find((r) => r.id === "post.md5.online_charge_sync_booking")?.detail).toBe("md5 = e5e6d1b006f420cbf53121e995bc0806");
    expect(post.rows.find((r) => r.id === "post.M28.columns")?.detail).toMatch(/DEFAULT solo de catálogo: sí/);
    expect(post.rows.find((r) => r.id === "post.M28.checks")?.detail).toMatch(/^5 CHECK validados · definiciones = las del SQL de M28/);
    expect(post.rows.find((r) => r.id === "post.M28.fks")?.detail).toMatch(/^10 FK validados · definiciones = las del SQL de M28/);
    expect(post.rows.find((r) => r.id === "post.M28.indexes")?.detail).toBe("7 índices válidos; 2 parciales exactos, el del link vivo único");
    expect(post.rows.find((r) => r.id === "post.M28.functions")?.detail).toMatch(
      /md5 = 40aac19d9ccfab7cd393c97b71bd7a4c · md5 = ce09ea3b6d9dede7cbd65be4cf2b5551 · md5 = 920b47025ffda766d43a00e954cc4588 · md5 = 1e85d39d65ea4c14a4bde6feaa93e82e · md5 = f2e373694617d993bb31824a7f1f3b72 · md5 = e5e6d1b006f420cbf53121e995bc0806 · INVOKER/
    );
    expect(post.rows.find((r) => r.id === "post.M28.rls")?.detail).toBe("1 tablas con ENABLE + FORCE; 1 policies exactas");
    expect(post.rows.find((r) => r.id === "post.M28.depositDrift")?.detail).toBe("0 turnos con drift");
  });

  it("[INF-S] --pre en local: M12..M24 PRESENTES (PASS, checksum y objetos); M25..M28 ya aplicadas y sus prechecks se saltean", () => {
    expect(APPLIED_MIGRATIONS.map((m) => m.key)).toEqual(["M12", "M14", "M18", "M17", "M15", "M16", "M19", "M20", "M21", "M22", "M23", "M24"]);
    // [CF4-MIG4] + [CF5-MIG6] + [PP-MIG11] M25, M26 y M27, en ese orden (las primeras pueden ya estar aplicadas si
    // CF4 / CF5 se pushean antes).
    // [PP-MIG2-10] + M28, después de M27 (mismo push de PP). [IMP-MIG12] + M30 (BC1), [EJ-MIG10] + M31 (F1) y
    // [HCR-MIG14] + M32 (BC2), [AUS-MIG13] + M33 (BC3), [ARC-PRE1] + M34 y M35 (BC4) y [CZ-MIG9] + M33b (CZ, ÚLTIMA por
    // timestamp), en ese orden.
    expect(PENDING_MIGRATIONS.map((m) => m.key)).toEqual(["M25", "M26", "M27", "M28", "M30", "M31", "M32", "M33", "M34", "M35", "M33b"]);
    expect(PENDING_MIGRATIONS.map((m) => m.name)).toEqual([
      "20261109120000_cf4_version_servicios_avisos",
      "20261110120000_cf5_cobros_imputacion",
      "20261111120000_pp_portal_paciente",
      "20261111130000_pp_cobro_plan",
      "20261112120000_bc_import_pacientes",
      "20261113120000_bc_ejercicios",
      "20261114120000_bc_hc_por_registro",
      "20261115120000_bc_cargos_ausencia",
      "20261116120000_bc_archivados",
      "20261116130000_bc_archivados_unicos",
      "20261117120000_bc_guardas_import_autor",
    ]);
    expect(LAST_APPLIED_BEFORE_PENDING).toBe(APPLIED_MIGRATIONS[APPLIED_MIGRATIONS.length - 1].name);
    const pending = pre.rows.find((r) => r.id === "pre.migrations.pending");
    expect(pending?.status).toBe("PASS");
    expect(pending?.detail).toMatch(/0 pendientes/);
    expect(pre.rows.find((r) => r.id === "pre.repo.checksums")?.status).toBe("PASS");
    for (const m of APPLIED_MIGRATIONS) {
      const st = pre.rows.find((r) => r.id === `pre.state.${m.key}`);
      expect(st?.status, m.key).toBe("PASS");
      expect(st?.detail, m.key).toMatch(/ya aplicada .*checksum verificado/);
      // Ya no se esperan ausentes: sus objetos tienen que estar.
      expect(pre.rows.find((r) => r.id === `pre.${m.key}.present`)?.status, m.key).toBe("PASS");
      expect(pre.rows.some((r) => r.id === `pre.${m.key}.absent`), m.key).toBe(false);
    }
    // El Docker no tiene consultorios con slugs reservados: PASS (corre siempre, M22 ya está aplicada).
    expect(pre.rows.find((r) => r.id === "pre.M22.reservedSlugs")?.status).toBe("PASS");
    const st25 = pre.rows.find((r) => r.id === "pre.state.M25");
    expect(st25?.status).toBe("WARN");
    expect(st25?.detail).toMatch(/ya aplicada/);
    const objs25 = pre.rows.filter((r) => r.group === "M25" && r.id !== "pre.state.M25");
    expect(objs25.map((r) => r.id)).toEqual(["pre.M25.absent", "pre.M25.lastMigration"]);
    for (const r of objs25) expect(r.status, r.id).toBe("SKIP");
    // [CF5-MIG6] M26 también aplicada en el Docker: «ya aplicada» y sus 5 prechecks SKIP.
    const st26 = pre.rows.find((r) => r.id === "pre.state.M26");
    expect(st26?.status).toBe("WARN");
    expect(st26?.detail).toMatch(/ya aplicada/);
    const objs26 = pre.rows.filter((r) => r.group === "M26" && r.id !== "pre.state.M26");
    expect(objs26.map((r) => r.id)).toEqual([
      "pre.M26.absent",
      "pre.M26.lastMigration",
      "pre.M26.md5",
      "pre.M26.cancelReasons",
      "pre.M26.liveHolds",
    ]);
    for (const r of objs26) expect(r.status, r.id).toBe("SKIP");
    // [PP-MIG11] M27 también aplicada en el Docker: «ya aplicada» y sus 3 prechecks SKIP.
    const st27 = pre.rows.find((r) => r.id === "pre.state.M27");
    expect(st27?.status).toBe("WARN");
    expect(st27?.detail).toMatch(/ya aplicada/);
    const objs27 = pre.rows.filter((r) => r.group === "M27" && r.id !== "pre.state.M27");
    expect(objs27.map((r) => r.id)).toEqual(["pre.M27.absent", "pre.M27.lastMigration", "pre.M27.targets"]);
    for (const r of objs27) expect(r.status, r.id).toBe("SKIP");
    // [PP-MIG2-10] M28 también aplicada en el Docker: «ya aplicada» y sus 5 prechecks SKIP.
    const st28 = pre.rows.find((r) => r.id === "pre.state.M28");
    expect(st28?.status).toBe("WARN");
    expect(st28?.detail).toMatch(/ya aplicada/);
    const objs28 = pre.rows.filter((r) => r.group === "M28" && r.id !== "pre.state.M28");
    expect(objs28.map((r) => r.id)).toEqual([
      "pre.M28.absent",
      "pre.M28.lastMigration",
      "pre.M28.md5",
      "pre.M28.fkTargets",
      "pre.M28.depositDrift",
    ]);
    for (const r of objs28) expect(r.status, r.id).toBe("SKIP");
    expect(pre.rows.find((r) => r.id === "pre.migrations.failed")?.status).toBe("PASS");
    expect(pre.rows.find((r) => r.id === "pre.role.bypassrls")?.status).toBe("PASS");
    expect(pre.rows.find((r) => r.id === "pre.server.version")?.status).toBe("PASS");
    // Las filas de actividad (tx largas, locks) dependen de quién más usa el Docker en este momento (otras sesiones
    // corren sus integraciones en paralelo): fuera de esas, ningún FAIL.
    const fails = pre.rows.filter((r) => r.status === "FAIL" && !r.id.startsWith("pre.activity."));
    expect(fails, JSON.stringify(fails, null, 2)).toEqual([]);
  });

  it("[INF-S] [CF4-MIG4] el SQL de los prechecks de M25 corre sin errores (evaluado sobre la ya aplicada)", async () => {
    const forced = await runProdPrecheck({
      db,
      mode: "pre",
      migrationsDir: MIGRATIONS_DIR,
      pgDumpVersion: "pg_dump (PostgreSQL) 17.2",
      evaluateApplied: true,
    });
    const broken = forced.rows.filter((r) => /la consulta falló/.test(r.detail));
    expect(broken, JSON.stringify(broken, null, 2)).toEqual([]);
    // Con las columnas ya creadas, el «no existe» da FAIL nombrando lo que encontró (el veredicto de verdad).
    const absent25 = forced.rows.find((r) => r.id === "pre.M25.absent");
    expect(absent25?.status).toBe("FAIL");
    expect(absent25?.detail).toMatch(/ya existen/);
    for (const col of ["Service.updatedAt", "UserPreferences.notificationPrefs"]) {
      expect(absent25?.detail).toContain(`columna ${col}`);
    }
    // En el Docker la última aplicada es la última del repo: FAIL nombrándola (en prod, antes del deploy, es M24).
    const last = forced.rows.find((r) => r.id === "pre.M25.lastMigration");
    expect(last?.status).toBe("FAIL");
    expect(last?.detail).toContain(`última = ${LAST_IN_REPO} (≠ 20261105130000_cf3_practitioner_photo)`);
    // `allOf` corta en el primer no-PASS: el ramal del CHECK se ve solo si faltan las columnas (no en el Docker); su
    // nombre se fija aparte.
    const checks25 = await db.$queryRaw<{ n: string }[]>`
      SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace
        AND conname = ANY(${["UserPreferences_notificationPrefs_object_check"]}) ORDER BY 1`;
    expect(checks25.map((x) => x.n)).toEqual(["UserPreferences_notificationPrefs_object_check"]);
  });

  it("[CF5-MIG6] el SQL de los prechecks de M26 corre sin errores y da el veredicto real sobre la ya aplicada", async () => {
    const forced = await runProdPrecheck({
      db,
      mode: "pre",
      migrationsDir: MIGRATIONS_DIR,
      pgDumpVersion: "pg_dump (PostgreSQL) 17.2",
      evaluateApplied: true,
    });
    const broken = forced.rows.filter((r) => /la consulta falló/.test(r.detail));
    expect(broken, JSON.stringify(broken, null, 2)).toEqual([]);
    const byId = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    // Columnas ya creadas: FAIL nombrándolas (allOf corta ahí; el ramal de constraints se fija abajo con su SQL).
    expect(byId["pre.M26.absent"].status).toBe("FAIL");
    for (const col of ["imputedBookingId", "imputedKind", "imputedAt", "imputedByUserId"]) {
      expect(byId["pre.M26.absent"].detail).toContain(`columna OnlineCharge.${col}`);
    }
    // En el Docker la última es la última del repo y M25 no está pendiente: se esperaba M25.
    expect(byId["pre.M26.lastMigration"].status).toBe("FAIL");
    expect(byId["pre.M26.lastMigration"].detail).toContain(`última = ${LAST_IN_REPO} (≠ 20261109120000_cf4_version_servicios_avisos)`);
    // Las funciones ya no son las de M18 (en el Docker son las de la última migración que las reemplazó, M28 desde
    // PP-W0b: EXPECTED_MD5): el md5 de M18 ya no está (en prod, antes del deploy, tiene que dar PASS).
    expect(byId["pre.M26.md5"].status).toBe("FAIL");
    expect(byId["pre.M26.md5"].detail).toContain(
      `online_charge_guard() md5 ${EXPECTED_MD5.online_charge_guard} (≠ 202110977dac927eb5957aa67f3de345 de M18)`
    );
    // Motivos: PASS salvo que algún test en paralelo haya dejado un slot_blocked comiteado (las sesiones de CF5 lo
    // escriben desde W2): en ese caso el FAIL lo nombra.
    if (byId["pre.M26.cancelReasons"].status === "FAIL") expect(byId["pre.M26.cancelReasons"].detail).toMatch(/slot_blocked/);
    else expect(byId["pre.M26.cancelReasons"].status).toBe("PASS");
    // liveHolds depende de otras sesiones sobre el Docker: PASS o WARN, nunca FAIL.
    expect(["PASS", "WARN"]).toContain(byId["pre.M26.liveHolds"].status);
    // El ramal de constraints/índice de pre.M26.absent: su SQL, contra el Docker, encuentra los 4 objetos.
    const objs = await db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
       UNION ALL SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = $2 ORDER BY 1`,
      ["OnlineCharge_imputation_check", "OnlineCharge_imputedBookingId_fkey", "OnlineCharge_imputed_booking_tenant_patient_fkey"],
      "OnlineCharge_imputedBookingId_idx"
    );
    expect(objs.map((x) => x.n)).toEqual([
      "OnlineCharge_imputation_check",
      "OnlineCharge_imputedBookingId_fkey",
      "OnlineCharge_imputedBookingId_idx",
      "OnlineCharge_imputed_booking_tenant_patient_fkey",
    ]);
  });

  it("[PP-MIG11] el SQL de los prechecks de M27 corre sin errores y da el veredicto real sobre la ya aplicada", async () => {
    const forced = await runProdPrecheck({
      db,
      mode: "pre",
      migrationsDir: MIGRATIONS_DIR,
      pgDumpVersion: "pg_dump (PostgreSQL) 17.2",
      evaluateApplied: true,
    });
    const broken = forced.rows.filter((r) => /la consulta falló/.test(r.detail));
    expect(broken, JSON.stringify(broken, null, 2)).toEqual([]);
    const byId = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    // Ya creadas: FAIL nombrando tablas, columnas y la función (allOf corta ahí; el ramal de los CHECK se fija abajo).
    expect(byId["pre.M27.absent"].status).toBe("FAIL");
    for (const o of ["tabla PatientExerciseShare", "tabla PortalLinkRequest", "tabla PatientUserProfile"]) {
      expect(byId["pre.M27.absent"].detail).toContain(o);
    }
    expect(byId["pre.M27.absent"].detail).toMatch(/ya existen/);
    // Sin pendientes en el Docker: se espera M26 (la anterior a M27); la última es la del repo.
    expect(byId["pre.M27.lastMigration"].status).toBe("FAIL");
    expect(byId["pre.M27.lastMigration"].detail).toContain(`última = ${LAST_IN_REPO} (≠ 20261110120000_cf5_cobros_imputacion)`);
    // Lo que M27 da por sentado existe en el Docker (y en prod desde M1): PASS.
    expect(byId["pre.M27.targets"]).toMatchObject({ status: "PASS", detail: "destino de las FK, función de las policies y enum presentes" });
    // El ramal de constraints de pre.M27.absent: su SQL, contra el Docker, encuentra los 4 CHECK de Tenant/Patient.
    const objs = await db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[]) ORDER BY 1`,
      ["Tenant_portalCancelMinMinutes_check", "Tenant_portalRescheduleMinMinutes_check", "Tenant_patientDayReminderHour_check", "Patient_address_check"]
    );
    expect(objs.map((x) => x.n)).toEqual([
      "Patient_address_check",
      "Tenant_patientDayReminderHour_check",
      "Tenant_portalCancelMinMinutes_check",
      "Tenant_portalRescheduleMinMinutes_check",
    ]);
  });

  it("[PP-MIG2-10] el SQL de los prechecks de M28 corre sin errores y da el veredicto real sobre la ya aplicada", async () => {
    const forced = await runProdPrecheck({
      db,
      mode: "pre",
      migrationsDir: MIGRATIONS_DIR,
      pgDumpVersion: "pg_dump (PostgreSQL) 17.2",
      evaluateApplied: true,
    });
    const broken = forced.rows.filter((r) => /la consulta falló/.test(r.detail));
    expect(broken, JSON.stringify(broken, null, 2)).toEqual([]);
    const byId = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    // Ya creados: FAIL nombrando la tabla, las columnas y las funciones nuevas (allOf corta ahí; el ramal de
    // constraints/parciales se fija abajo con su SQL).
    expect(byId["pre.M28.absent"].status).toBe("FAIL");
    for (const o of [
      "tabla OnlineChargeAllocation",
      "columna OnlineCharge.programId",
      "columna BookingPaymentPolicy.planPaymentMode",
      "columna TreatmentProgram.paymentMode",
      "función booking_online_deposit_total",
    ]) {
      expect(byId["pre.M28.absent"].detail).toContain(o);
    }
    // Sin pendientes en el Docker: se espera M27 (la anterior a M28); la última es la del repo.
    expect(byId["pre.M28.lastMigration"].status).toBe("FAIL");
    expect(byId["pre.M28.lastMigration"].detail).toContain(`última = ${LAST_IN_REPO} (≠ 20261111120000_pp_portal_paciente)`);
    // Las funciones ya son las de M28: el md5 de M26 ya no está (en prod, antes del deploy, tiene que dar PASS).
    expect(byId["pre.M28.md5"].status).toBe("FAIL");
    expect(byId["pre.M28.md5"].detail).toContain(
      `online_charge_guard() md5 ${EXPECTED_MD5.online_charge_guard} (≠ 75f2a64ac6a42cda92de5c9ddd71af9f de M26)`
    );
    // Los destinos de las FK compuestas existen desde M1 / EV2: PASS.
    expect(byId["pre.M28.fkTargets"]).toMatchObject({
      status: "PASS",
      detail: "los 3 destinos de las FK compuestas y la función de las policies presentes",
    });
    // Sin asignaciones comiteadas, la suma de M26 = onlineDepositCents en todos los turnos del Docker.
    expect(byId["pre.M28.depositDrift"]).toMatchObject({ status: "PASS", detail: "0 turnos con drift (fórmula de M26)" });
    // El ramal de constraints/parciales de pre.M28.absent: su SQL, contra el Docker, encuentra los 8 objetos.
    const objs = await db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT conname AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])
       UNION ALL SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($2::text[]) ORDER BY 1`,
      [
        "BookingPaymentPolicy_planPaymentMode_check",
        "TreatmentProgram_paymentMode_check",
        "OnlineCharge_program_shape_check",
        "OnlineCharge_programId_fkey",
        "OnlineCharge_program_tenant_fkey",
        "OnlineCharge_program_patient_fkey",
      ],
      ["OnlineCharge_programId_idx", "OnlineCharge_programId_live_link_key"]
    );
    expect(objs).toHaveLength(8);
    // La fórmula de M18 (rama «M26 va en el mismo deploy»): su SQL corre y, sin imputaciones comiteadas, tampoco da drift.
    const m18 = await db.$queryRawUnsafe<{ id: string }[]>(
      `SELECT b."id" FROM "Booking" b WHERE b."onlineDepositCents" IS DISTINCT FROM COALESCE((SELECT sum(c."amountCents")
         FROM "OnlineCharge" c WHERE c."tenantId" = b."tenantId" AND c."bookingId" = b."id" AND c."kind" = 'DEPOSIT'
         AND c."status" = 'PAID'), 0) ORDER BY 1 LIMIT 20`
    );
    expect(m18).toEqual([]);
  });

  it("[PP-MIG2-10] (B-4) un drift forzado de onlineDepositCents da FAIL con las 3 fórmulas, nombrando el turno; todo en ROLLBACK", async () => {
    const ROLLBACK = new Error("rollback a propósito");
    let T: EphemeralTenant | undefined;
    try {
      T = await createEphemeralTenant(db);
      const pid = (await db.patient.create({ data: { tenantId: T.tenantId, firstName: "P", lastName: "Drift" }, select: { id: true } })).id;
      const bk = (
        await db.booking.create({
          data: {
            tenantId: T.tenantId, patientId: pid, practitionerId: T.practitionerId, serviceId: T.serviceId, status: "CONFIRMED",
            scheduledFor: new Date(Date.now() + 86_400_000), durationMin: 45, idempotencyKey: `ppmig2-10-${Date.now()}`,
          },
          select: { id: true },
        })
      ).id;
      let got: Record<string, Awaited<ReturnType<typeof depositDriftCheck>>> = {};
      await expect(
        db.$transaction(async (tx) => {
          const clean = await depositDriftCheck(tx, "M26");
          // Un turno con «lo cobrado de antemano» que no sale de ningún cobro: lo que el pre tiene que frenar.
          await tx.$executeRaw`UPDATE "Booking" SET "onlineDepositCents" = "onlineDepositCents" + 1 WHERE id = ${bk}`;
          got = {
            clean,
            m18: await depositDriftCheck(tx, "M18"),
            m26: await depositDriftCheck(tx, "M26"),
            m28: await depositDriftCheck(tx, "M28"),
          };
          throw ROLLBACK;
        })
      ).rejects.toBe(ROLLBACK);
      expect(got.clean).toEqual({ status: "PASS", detail: "0 turnos con drift (fórmula de M26)" });
      for (const k of ["m18", "m26", "m28"] as const) {
        expect(got[k].status, k).toBe("FAIL");
        expect(got[k].detail, k).toMatch(/^1 turnos con onlineDepositCents ≠ /);
        expect(got[k].detail, k).toContain(bk);
      }
      const [after] = await db.$queryRaw<{ d: number }[]>`SELECT "onlineDepositCents" AS d FROM "Booking" WHERE id = ${bk}`;
      expect(after.d).toBe(0);
    } finally {
      await T?.cleanup();
    }
  });

  it("[CF5-MIG6] pre.M26.liveHolds avisa (WARN) con una reserva del turnero en la pasarela", async () => {
    let T: EphemeralTenant | undefined;
    try {
      T = await createEphemeralTenant(db);
      const pid = (await db.patient.create({ data: { tenantId: T.tenantId, firstName: "P", lastName: "Hold" }, select: { id: true } })).id;
      await db.booking.create({
        data: {
          tenantId: T.tenantId, patientId: pid, practitionerId: T.practitionerId, serviceId: T.serviceId, status: "PENDING",
          scheduledFor: new Date(Date.now() + 86_400_000), durationMin: 45, idempotencyKey: `pub:${T.serviceId}:cf5mig6-${Date.now()}`,
        },
      });
      const r = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: null, evaluateApplied: true });
      const row = r.rows.find((x) => x.id === "pre.M26.liveHolds");
      expect(row?.status).toBe("WARN");
      expect(row?.detail).toMatch(/^\d+ reservas online en la pasarela/);
    } finally {
      await T?.cleanup();
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-PRE1-4] M34 + M35 (BC4 · Archivados)
  // ═══════════════════════════════════════════════════════════════════
  // CZ (M33b): M34 y M35 dejan de ser las últimas; quedan justo antes de M33b (slice(-3, -1)). M33b la fija [CZ-MIG1].
  it("[ARC-PRE1] M34 y M35 antes de M33b al final de las pendientes, con el sha256 del archivo (= _prisma_migrations del Docker)", async () => {
    expect(PENDING_MIGRATIONS.slice(-3, -1)).toEqual([
      { key: "M34", name: "20261116120000_bc_archivados", sha256: "bdb0a534664a830825659d88cbce67f7ac4aec5b8f85fd68a27e7e7db52312fe" },
      { key: "M35", name: "20261116130000_bc_archivados_unicos", sha256: "dc31f08401b5808006b6645fe485a15a8ff77d4d21623cdc35e0b0d48e3701f7" },
    ]);
    const r = await db.$queryRaw<{ n: string; c: string }[]>`
      SELECT migration_name AS n, checksum AS c FROM _prisma_migrations
       WHERE migration_name IN ('20261116120000_bc_archivados', '20261116130000_bc_archivados_unicos') AND finished_at IS NOT NULL
         AND rolled_back_at IS NULL ORDER BY 1`;
    expect(r.map((x) => x.c)).toEqual(PENDING_MIGRATIONS.slice(-3, -1).map((m) => m.sha256));
    expect(pre.rows.find((x) => x.id === "pre.repo.checksums")?.status).toBe("PASS");
    expect(pre.rows.find((x) => x.id === "pre.migrations.pending")?.title).toMatch(/M33, M34, M35, M33b \(.*BC4 \+ CZ/);
  });

  it("[ARC-PRE2] --post: las 8 filas de M34 / M35 en PASS con su detalle", () => {
    const rows = post.rows.filter((r) => r.group === "M34" || r.group === "M35");
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(Object.keys(by).sort()).toEqual([
      "post.M34.bookingTriggers",
      "post.M34.checks",
      "post.M34.columns",
      "post.M34.objects",
      "post.M35.collisions",
      "post.M35.invariants",
      "post.M35.uniques",
      "post.M35.validated",
    ]);
    for (const r of rows) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    expect(by["post.M34.objects"].detail).toBe("los 25 objetos existen");
    expect(by["post.M34.checks"].detail).toBe("7 CHECK validados · definiciones = las del SQL de M34");
    // CZ (M33b aplicada): la lista acumulada, con el tercer trigger de Booking.
    expect(by["post.M34.bookingTriggers"].detail).toBe("Booking: Booking_close_stamp, Booking_import_autoassign, Booking_reject_import_undone");
    expect(by["post.M35.uniques"].detail).toBe("4 parciales únicos exactos (drift aceptado); los 4 totales borrados");
    expect(by["post.M35.validated"].detail).toBe("convalidated = true");
    expect(by["post.M35.invariants"].detail).toBe("0");
    expect(by["post.M35.collisions"].detail).toBe("0 choques en los 4 únicos nuevos");
    expect(Object.keys(M34_CHECK_DEFS)).toHaveLength(7);
    expect(Object.keys(M35_NEW_UNIQUES)).toHaveLength(4);
    expect(Object.keys(M35_DROPPED)).toHaveLength(4);
  });

  it("[ARC-PRE3] --pre: M34 / M35 ya aplicadas → sus gates en SKIP; forzado corre su SQL y da el veredicto real", async () => {
    for (const k of ["M34", "M35"]) {
      expect(pre.rows.find((r) => r.id === `pre.state.${k}`)).toMatchObject({ status: "WARN" });
    }
    const gates = pre.rows.filter((r) => (r.group === "M34" || r.group === "M35") && !r.id.startsWith("pre.state."));
    expect(gates.map((r) => r.id)).toEqual([
      "pre.M34.absent",
      "pre.M34.lastMigration",
      "pre.M34.info",
      "pre.M35.lastMigration",
      "pre.M35.oldUniques",
      "pre.M35.collisions",
    ]);
    for (const r of gates) expect(r.status, r.id).toBe("SKIP");
    const forced = await runProdPrecheck({
      db,
      mode: "pre",
      migrationsDir: MIGRATIONS_DIR,
      pgDumpVersion: "pg_dump (PostgreSQL) 17.2",
      evaluateApplied: true,
    });
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const by = Object.fromEntries(forced.rows.map((r) => [r.id, r]));
    expect(by["pre.M34.absent"].status).toBe("FAIL");
    // 25 columnas encontradas: la lista corta en 12 (orden alfabético) «… (+13)».
    for (const c of ["columna Booking.archivedAt", "columna Patient.archivedByUserId", "columna Patient.portalUnlinkedUserId", "(+13)"]) {
      expect(by["pre.M34.absent"].detail).toContain(c);
    }
    // En el Docker la última aplicada es la última del repo (M33b desde CZ): los dos lastMigration dan FAIL nombrándola (en
    // prod, antes del deploy, M24).
    expect(by["pre.M34.lastMigration"]).toMatchObject({ status: "FAIL" });
    expect(by["pre.M34.lastMigration"].detail).toContain(`última = ${LAST_IN_REPO} (≠ 20261115120000_bc_cargos_ausencia)`);
    expect(by["pre.M35.lastMigration"].detail).toContain(`última = ${LAST_IN_REPO} (≠ 20261116120000_bc_archivados)`);
    expect(by["pre.M34.info"].status).toBe("PASS");
    expect(by["pre.M34.info"].detail).toMatch(/^\d+ obras sociales inactivas .* · \d+ pacientes archivados · \d+ turnos/);
    // Los 4 viejos ya no existen y los 4 nuevos sí: FAIL nombrando las dos cosas.
    expect(by["pre.M35.oldUniques"].status).toBe("FAIL");
    for (const n of [...Object.keys(M35_DROPPED).map((x) => `${x} no existe`), ...Object.keys(M35_NEW_UNIQUES)]) {
      expect(by["pre.M35.oldUniques"].detail).toContain(n);
    }
    expect(by["pre.M35.collisions"]).toMatchObject({ status: "PASS", detail: "0 choques en los 4 únicos nuevos" });
  });

  it("[ARC-PRE4] pre.M35.oldUniques PASS con el estado de antes de M35 y collisions FAIL con un choque forzado (ROLLBACK)", async () => {
    const out = await inTx(db, async (tx) => {
      // El estado de prod antes de M35 (M34 aplicada): los 4 totales de antes y sin los parciales nuevos.
      for (const n of Object.keys(M35_NEW_UNIQUES)) await tx.$executeRawUnsafe(`DROP INDEX "${n}"`);
      for (const def of Object.values(M35_DROPPED)) await tx.$executeRawUnsafe(def.replace(" ON public.", " ON "));
      const old = await m35OldUniquesCheck(tx, { m34Pending: false });
      // Sin los parciales, dos vivos con el mismo nombre de obra social: el chequeo los cuenta (el CREATE caería).
      await tx.$executeRawUnsafe(`DROP INDEX "Insurer_tenantId_name_key"`);
      const tenant = (await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "Tenant" ORDER BY "createdAt" LIMIT 1`))[0].id;
      for (const id of ["arcpre-1", "arcpre-2"]) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "Insurer" (id, "tenantId", name, "updatedAt") VALUES ($1, $2, 'OS Repetida ARC-PRE4', now())`,
          id,
          tenant
        );
      }
      // Una tercera ARCHIVADA con el mismo nombre no suma (con la columna de M34 se cuentan solo vivas).
      await tx.$executeRawUnsafe(
        `INSERT INTO "Insurer" (id, "tenantId", name, active, "archivedAt", "updatedAt") VALUES ('arcpre-3', $1, 'OS Repetida ARC-PRE4', false, now(), now())`,
        tenant
      );
      const live = await m35CollisionsCheck(tx, { archivedColumn: true });
      const all = await m35CollisionsCheck(tx, { archivedColumn: false });
      return { old, live, all };
    });
    expect(out.old.status, out.old.detail).toBe("PASS");
    expect(out.old.detail).toMatch(/^los 4 viejos con su definición exacta; ninguno de los 4 parciales existe; Booking_archived_check presente$/);
    expect(out.live.status).toBe("FAIL");
    expect(out.live.detail).toMatch(/Insurer \(tenantId, name\): 1/);
    expect(out.all.detail).toMatch(/Insurer \(tenantId, name\): 1/);
  });

  it("[CF3-MIG6] pre.M22.reservedSlugs: FAIL si un consultorio o un alias usa un slug que CF3 reserva", async () => {
    // 21 de SD-R + `sede` (CF3b BR-H: la carpeta `public/sede/` crea el segmento `/sede`).
    expect(M22_NEW_RESERVED_SLUGS).toHaveLength(22);
    expect(M22_NEW_RESERVED_SLUGS).toEqual(expect.arrayContaining(["caja", "cobros", "sitemap", "plataforma-mfa", "offline", "sede"]));
    let T: EphemeralTenant | undefined;
    try {
      T = await createEphemeralTenant(db);
      // Un alias viejo (renombre de Plataforma) con un slug que pasa a ser ruta: también deja de resolver.
      await db.tenantSlugAlias.create({ data: { slug: "sitemap", tenantId: T.tenantId } });
      // Y el slug vigente de un consultorio (en mayúsculas: la comparación es case-insensitive).
      await db.tenant.update({ where: { id: T.tenantId }, data: { slug: "Caja" } });
      const r = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: null });
      const row = r.rows.find((x) => x.id === "pre.M22.reservedSlugs");
      expect(row?.status).toBe("FAIL");
      expect(row?.detail).toMatch(/^2 en uso/);
      expect(row?.detail).toContain(`Tenant «Caja» → ${T.tenantId}`);
      expect(row?.detail).toContain(`TenantSlugAlias «sitemap» → ${T.tenantId}`);
      expect(r.failed).toBe(true);
    } finally {
      if (T) await db.tenant.update({ where: { id: T.tenantId }, data: { slug: T.slug } });
      await db.tenantSlugAlias.deleteMany({ where: { slug: "sitemap", tenantId: T?.tenantId ?? "-" } });
      await T?.cleanup();
    }
  });

  it("[INF-S] Data API: PASS (nada para anon/authenticated) o SKIP si los roles no existen", () => {
    for (const r of [pre, post]) {
      const row = r.rows.find((x) => x.id === "dataapi.anon");
      expect(["PASS", "SKIP"]).toContain(row?.status);
    }
  });

  it("[INF-S] pg_dump más viejo que el server → FAIL (y exit ≠ 0); igual o más nuevo → PASS; ausente → FAIL", async () => {
    const old = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 12.1" });
    expect(old.rows.find((r) => r.id === "pre.pgdump.version")?.status).toBe("FAIL");
    expect(old.failed).toBe(true);
    const ok = pre.rows.find((r) => r.id === "pre.pgdump.version");
    expect(ok?.status).toBe("PASS");
    const none = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: null });
    expect(none.rows.find((r) => r.id === "pre.pgdump.version")?.status).toBe("FAIL");
  });

  it("[INF-S] la transacción es READ ONLY: un write adentro rebota con 25006", async () => {
    await expect(
      withReadOnlyTx(db, (tx) => tx.$executeRawUnsafe(`CREATE TEMP TABLE inf_s_probe (x int)`))
    ).rejects.toThrow(/read-only|25006/i);
  });

  it("[INF-S] la tabla impresa trae PASS/WARN/FAIL/SKIP por fila y no la URL de conexión", () => {
    const out = formatPrecheckTable(post);
    expect(out).toMatch(/PASS/);
    expect(out).toMatch(/Resultado/);
    const url = process.env.DIRECT_URL ?? "";
    expect(url.length).toBeGreaterThan(0);
    expect(out).not.toContain(url);
    // La password local del Docker es igual al nombre del rol (que SÍ se imprime, no es secreto): solo se chequea
    // cuando es otra cosa (en prod es un -hex aleatorio).
    const u = new URL(url);
    const pwd = decodeURIComponent(u.password);
    if (pwd.length >= 4 && pwd !== decodeURIComponent(u.username)) expect(out).not.toContain(pwd);
  });

  it("[CF4-OPS2] --roles en local: con los roles de roles.local.sql da PASS donde aplica", async () => {
    const r = await runProdPrecheck({ db, mode: "roles", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: null });
    const byId = Object.fromEntries(r.rows.map((x) => [x.id, x]));
    if (process.env.INF_S_PRINT === "1") console.log(formatPrecheckTable(r));
    // Sin migraciones ni pg_dump: `--roles` solo mira roles (pgDumpVersion null no da FAIL acá).
    expect(r.rows.every((x) => x.group === "roles")).toBe(true);
    expect(byId["roles.exist"]).toMatchObject({ status: "PASS" });
    for (const role of ["kinesoft_app", "kinesoft_service"]) {
      for (const k of ["attrs", "schema", "tables", "sequences", "defaults"]) {
        expect(byId[`roles.${role}.${k}`], `${role}.${k}: ${byId[`roles.${role}.${k}`]?.detail}`).toMatchObject({ status: "PASS" });
      }
    }
    expect(byId["roles.kinesoft_app.attrs"].detail).toBe("LOGIN · NOBYPASSRLS · NOSUPERUSER");
    expect(byId["roles.kinesoft_service.attrs"].detail).toBe("LOGIN · BYPASSRLS · NOSUPERUSER");
    expect(byId["roles.rls"]).toMatchObject({ status: "PASS" });
    expect(["PASS", "WARN"]).toContain(byId["roles.maxConnections"].status);
    expect(byId["roles.maxConnections"].detail).toMatch(/^max_connections = \d+/);
    expect(r.failed).toBe(false);
    expect(formatPrecheckTable(r)).toMatch(/── Roles de base ──/);
  });

  it("[CF4-OPS2] sin un GRANT (o sin RLS en una tabla con tenantId) da FAIL nombrando la tabla; todo en ROLLBACK", async () => {
    const t = `cf4_ops2_probe_${Date.now().toString(36)}`;
    const ROLLBACK = new Error("rollback a propósito");
    let got: Awaited<ReturnType<typeof collectRolesChecks>> = [];
    await expect(
      db.$transaction(async (tx) => {
        // La crea el dueño: los default privileges de roles.local.sql le dan los GRANTs a los dos roles…
        await tx.$executeRawUnsafe(`CREATE TABLE public."${t}" ("tenantId" text)`);
        // …y se le saca uno al service, como si la tabla la hubiera creado otro rol o un GRANT se hubiera perdido.
        await tx.$executeRawUnsafe(`REVOKE INSERT ON public."${t}" FROM kinesoft_service`);
        got = await collectRolesChecks(tx);
        throw ROLLBACK;
      })
    ).rejects.toBe(ROLLBACK);
    const byId = Object.fromEntries(got.map((x) => [x.id, x]));
    expect(byId["roles.kinesoft_service.tables"].status).toBe("FAIL");
    expect(byId["roles.kinesoft_service.tables"].detail).toContain(`${t} (INSERT)`);
    expect(byId["roles.kinesoft_app.tables"].status).toBe("PASS");
    expect(byId["roles.rls"].status).toBe("FAIL");
    expect(byId["roles.rls"].detail).toContain(`${t} sin ENABLE sin FORCE`);
    const [left] = await db.$queryRawUnsafe<Array<{ r: string | null }>>(`SELECT to_regclass('public."${t}"')::text AS r`);
    expect(left.r).toBeNull();
  });
});

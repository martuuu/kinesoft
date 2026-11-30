/**
 * [INF-S] Núcleo de `scripts/prod-precheck.ts` (§26.7) contra el Docker local, en los dos roles de la suite (el núcleo
 * siempre conecta con el owner, como el script con DIRECT_URL). El SCRIPT no se corre: lo corre Martin contra prod.
 *
 * Qué se fija:
 *  - `--post` sobre la base local (las 68 del repo aplicadas: las 63 de prod más M36, M37, M38, M39 y M40) da PASS en todo; los únicos SKIP admitidos son el de la
 *    Data API (en el Docker no existen los roles `anon`/`authenticated` de Supabase), el de Storage y, desde CF6a Paso 0,
 *    los dos backfills de un solo uso (`post.M32.backfill`, `post.M33.f2Backfill`) con el sello del push del 16-nov.
 *  - `--pre` (CF6a Paso 0, 17-nov: M12..M33b ya están en prod —reset del 29/30-oct y los pushes del 02-nov, 05-nov y
 *    16-nov— y no hay pendientes): exige las 23 PRESENTES (aplicadas con su checksum y con sus objetos: PASS) y 0
 *    pendientes. Los gates de aplicación de M25..M33b se podaron (C-P0-2 de `wip-20/cf6-design-a.md`), como los de
 *    M20..M24 en CF3/CF4; con ellos se borraron sus casos forzados (`evaluateApplied`) de este archivo (C-P0-4).
 *    `pre.M22.reservedSlugs` corre siempre (depende del código de CF3, no de la migración).
 *  - [CF6-P0-PRE1..5] (A.8 de CF6a): las listas (23 aplicadas en orden, pendientes vacía, `LAST_APPLIED` = M33b,
 *    `migrationName`), el `--pre` con 0 pendientes y cada `pre.<key>.present` en PASS, ningún gate `pre.M2x`/`pre.M3x` más
 *    que `state`, `present` y `M22.reservedSlugs`, los dos backfills en SKIP con el sello y el `--post` entero sin FAIL.
 *  - M22..M28 en el `--post` objeto por objeto (CF3 + CF4 + CF5 + PP); los `post.M3x.*` de M30..M33b los fijan
 *    `imp-mig`, `ej-m31`, `hcr-mig`, `aus-mig`, `arc-mig` y `cz-mig`; acá las listas, los checksums, [ARC-PRE2] (M34 / M35)
 *    y que `post.M34.bookingTriggers` sea la lista acumulada (4 triggers con M36).
 *  - CF6a W0a (GD-MIG, 18-nov): M36 `cf6_guardas` es la primera PENDIENTE. En el Docker está aplicada, así que el `--pre`
 *    la ve «ya aplicada» (WARN de `pre.state.M36`) y saltea sus `pre.M36.*`; las listas acumuladas de `post.M27.noHardDelete`
 *    (5 tablas) y `post.M33/M34.bookingTriggers` (4) la incluyen. Sus gates los fija `cf6-gd-mig.test.ts`.
 *  - CF6a W0b (EJP-MIG, 19-nov): M37 `cf6_ejercicios_autor` es la segunda PENDIENTE (mismo literal que M36): aplicada en el
 *    Docker, el `--pre` la ve «ya aplicada» (WARN de `pre.state.M37`) y saltea sus `pre.M37.*`; el `--post` corre los
 *    `post.M37.*`. Sus gates (y `pre.M37.authors` con fixtures) los fija `cf6-ejp-mig.test.ts`.
 *  - CF6b W0 (PSM-MIG, 20-nov): M38 `cf6_plan_sena_multa` es la tercera PENDIENTE (mismo literal). Aplicada en el Docker:
 *    `pre.state.M38` WARN y sus `pre.M38.*` salteados; el `--post` corre los `post.M38.*` y los gates de M28/M33 que M38
 *    cambia (P0-3) exigen la forma acumulada. `pre.activity.locks` suma las 5 tablas de M38 (P0-4). Los títulos y las regex
 *    de pendientes se arman desde PENDING_MIGRATIONS (con M39 no hay que tocarlas). Sus gates los fija `cf6-psm-mig.test.ts`.
 *  - CF6c W0 (SUP-MIG, 21-nov): M39 `cf6_supresion` es la cuarta PENDIENTE (mismo literal; P0C-4). Aplicada en el Docker:
 *    `pre.state.M39` WARN y sus `pre.M39.*` salteados; el `--post` corre los `post.M39.*`. `pre.activity.locks` suma
 *    `SupportThread` al final (P0C-3) y `pre.LEG.portalTerms` corre siempre (P0C-6; PASS en el Docker sin cuentas del portal
 *    con otra versión). Sus gates los fija `cf6-sup-mig.test.ts`.
 *  - CF6d W0 (QF-MIG, 22-nov): M40 `cf6d_nota_consultorio` es la quinta PENDIENTE (mismo literal). Aplicada en el Docker:
 *    `pre.state.M40` WARN y sus `pre.M40.*` salteados; el `--post` corre los `post.M40.*` y `post.M30.columns` /
 *    `post.M30.checks` exigen la forma acumulada (PatientImportRow con 22 columnas y 8 CHECK). `pre.activity.locks` suma
 *    `PatientImportRow` JUSTO DESPUÉS de `Patient` (la cola «…, Tenant, SupportThread)» no cambia). Sus gates los fija
 *    `cf6d-mig.test.ts`.
 *  - Hotfix del 29-nov (HF-MIG): M42e `hf_pasaporte` es la última PENDIENTE (prod ya tiene M36 → M42d). Aplicada en el
 *    Docker: `pre.state.M42e` WARN y sus 2 `pre.M42e.*` salteados; el `--post` corre los `post.M42e.*`. Sus gates los fija
 *    `hf-mig-pasaporte.test.ts`.
 *  - CF6c INT-W1 (handoff de LEG-K, P0C-6): `pre.LEG.notice` corre siempre; con la versión inicial da PASS («versión
 *    inicial: no hay aviso que exigir»). [CF6-LEG-PRE1] simula el bump del push B con `legNoticeCheck(tx, opts)` (ROLLBACK).
 *  - (B-4) `depositDriftCheck` (la fórmula de M28, la del `--post`) da FAIL con un drift forzado (ROLLBACK).
 *  - [ARC-PRE4] `m35CollisionsCheck` (`post.M35.collisions`) da FAIL con un choque forzado (ROLLBACK).
 *  - [CF3-MIG6] `pre.M22.reservedSlugs` da FAIL si un consultorio o un alias usa un slug que CF3 reserva.
 *  - [GA-WEB-0A-7] `pre.WEB.reservedSlugs` (GA, WEB-0 A y SEO-0) da FAIL si un consultorio o un alias usa uno de los slugs
 *    de las páginas públicas nuevas; corre siempre en el `--pre`, en su grupo `WEB` (la lista y la tabla las fija
 *    `tests/unit/ga-web0a-precheck.test.ts`).
 *  - [GA-WEB-ZF-1] `pre.WEB.dormantRooms` (GA, WEB-0 ZF): lista los consultorios en plan Consultorio con salas activas,
 *    franjas vigentes, turnos futuros o bloqueos con sala (despiertan con WEB-0E); WARN, nunca FAIL. El veredicto puro
 *    (`webDormantRoomsVerdict`) lo fija el unit `ga-web0a-precheck.test.ts`.
 *  - Todo corre en UNA transacción READ ONLY: un write adentro rebota (25006).
 *  - El chequeo de `pg_dump` compara la versión local contra la del server (el backup con un pg_dump viejo falla).
 *  - La tabla impresa no lleva la URL de conexión.
 *  - [CF4-OPS2] `--roles` (plan §31.6) con los roles de `prisma/roles.local.sql` (kinesoft_app y, desde CF4,
 *    kinesoft_service): PASS en todo (max_connections puede ser WARN). Y una tabla nueva con `tenantId`, sin RLS y sin
 *    el INSERT del service, da FAIL nombrándola en los GRANTs y en la RLS (en una tx que termina en ROLLBACK).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { addPatient, addRoom, createEphemeralTenant, ownerClient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { inTx } from "@/tests/helpers/migration-sql";
import {
  APPLIED_MIGRATIONS,
  appliedObjectsCheck,
  BACKFILL_SEAL,
  depositDriftCheck,
  LAST_APPLIED_BEFORE_PENDING,
  M22_NEW_RESERVED_SLUGS,
  M34_CHECK_DEFS,
  M35_DROPPED,
  M35_NEW_UNIQUES,
  m35CollisionsCheck,
  migrationName,
  PENDING_MIGRATIONS,
  TRACKED_MIGRATIONS,
  WEB_NEW_RESERVED_SLUGS,
  webDormantRooms,
  collectRolesChecks,
  formatPrecheckTable,
  legNoticeCheck,
  runProdPrecheck,
  withReadOnlyTx,
  type PrecheckResult,
} from "@/scripts/lib/prod-precheck-core";
import { LEGAL_VERSION } from "@/lib/legal";

const RUN = process.env.INTEGRATION === "1";
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
/** SKIP admitidos en el Docker local: no hay roles de la Data API ni schema `storage` de Supabase. */
const LOCAL_SKIPS = new Set(["dataapi.anon", "storage.buckets"]);
/** Los backfills de un solo uso (C-P0-3 de CF6a): SKIP con el sello del push del 16-nov, en local y en prod. */
const SEALED_SKIPS = new Set(["post.M32.backfill", "post.M33.f2Backfill"]);
/** Las 23 que el precheck conoce, en el orden en que se aplicaron (reset, CF2, CF3 y el push único del Bloque C). */
const APPLIED_KEYS = [
  "M12", "M14", "M18", "M17", "M15", "M16", "M19", "M20", "M21", "M22", "M23", "M24",
  "M25", "M26", "M27", "M28", "M30", "M31", "M32", "M33", "M34", "M35", "M33b",
];
/** Las pendientes de CF6 (CF6a W0a suma M36, W0b M37, CF6b W0 M38, CF6c W0 M39) y de CF6d (W0 M40). */
// GA corrida 6 W0 (C6-MIG, 21-nov): M41, M42 y M42b, en el mismo push único.
// GA WA2 W0a (WA2-MIG, 25-nov): M42c, detrás de M42b. GA WA2 W0b (PRC-MIG, 25-nov): M42d (solo datos), detrás de M42c.
// Hotfix del 29-nov (HF-MIG): M42e `hf_pasaporte`, detrás de M42d. Prod ya tiene M36 → M42d; siguen en PENDING (WARN «ya
// aplicada») y la de esta salida es solo M42e (`pre.M42e.lastMigration` espera M42d). Sus gates los fija `hf-mig-pasaporte.test.ts`.
const PENDING_KEYS = ["M36", "M37", "M38", "M39", "M40", "M41", "M42", "M42b", "M42c", "M42d", "M42e"];
const TRACKED_KEYS = [...APPLIED_KEYS, ...PENDING_KEYS];
/** Booking con M36 aplicada (lista acumulada: M30 + M33 + M33b + M36). */
const FOUR = "Booking: Booking_close_stamp, Booking_import_autoassign, Booking_reject_import_undone, Booking_reject_import_undone_reopen";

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

  it("[INF-S] --post en local: PASS en todo (SKIP solo Data API y Storage, que no existen en el Docker, y los 2 backfills sellados)", () => {
    expect(post.rows.length).toBeGreaterThan(20);
    const bad = post.rows.filter(
      (r) => !(r.status === "PASS" || (r.status === "SKIP" && (LOCAL_SKIPS.has(r.id) || SEALED_SKIPS.has(r.id))))
    );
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
    // Las pendientes se arman desde PENDING_MIGRATIONS (P0-5 de CF6b: con M39 esta línea no se toca).
    expect(post.rows.find((r) => r.id === "post.migrate.checksums")?.detail).toContain(
      `M22, M23, M24, M25, M26, M27, M28, M30, M31, M32, M33, M34, M35, M33b, ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} con el checksum verificado`
    );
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
    // D-PP-20 en la base: BEFORE DELETE en las 4 tablas (no en PortalOtpChallenge) + md5 de pp_no_hard_delete(). Lista
    // ACUMULADA (A.0 ítem 1 de CF6a): con M36, PatientFile también (D-ARC-20); antes de esto M36 la hacía caer con «en
    // tablas de más: PatientFile».
    expect(post.rows.find((r) => r.id === "post.M27.noHardDelete")?.detail).toBe(
      "5 triggers BEFORE DELETE: PatientUserProfile, PatientUserAddress, PatientExerciseShare, PortalLinkRequest, PatientFile · md5 = cb3b6ac325a83c73be10b128643e9389"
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
    // [CF6-MIG38] Con M38 aplicada, booking_online_deposit_total y online_charge_allocation_guard tienen el md5 de M38 (M28
    // LITERAL + la seña del plan a mano / la fuente depositId); los otros 4 siguen siendo los de M28/M33.
    expect(post.rows.find((r) => r.id === "post.M28.functions")?.detail).toMatch(
      /md5 = 8b9297672e94bed0481d9f1f6b78f223 · md5 = ce09ea3b6d9dede7cbd65be4cf2b5551 · md5 = ae228c88c85287b377099c5bdb7623e1 · md5 = 1e85d39d65ea4c14a4bde6feaa93e82e · md5 = f2e373694617d993bb31824a7f1f3b72 · md5 = e5e6d1b006f420cbf53121e995bc0806 · INVOKER/
    );
    // P0-3: la asignación con M38 tiene 13 columnas (chargeId nullable + depositId).
    expect(post.rows.find((r) => r.id === "post.M28.columns")?.title).toMatch(/y las 13 de la tabla \(con M38\)$/);
    expect(post.rows.find((r) => r.id === "post.M28.rls")?.detail).toBe("1 tablas con ENABLE + FORCE; 1 policies exactas");
    expect(post.rows.find((r) => r.id === "post.M28.depositDrift")?.detail).toBe("0 turnos con drift");
  });

  it("[INF-S] --pre en local: M12..M33b PRESENTES (PASS, checksum y objetos), las pendientes de CF6 «ya aplicadas», 0 pendientes y ningún FAIL fuera de la actividad", () => {
    const pending = pre.rows.find((r) => r.id === "pre.migrations.pending");
    expect(pending?.status).toBe("PASS");
    expect(pending?.detail).toMatch(/^0 pendientes \(la base ya está al día\)$/);
    expect(pre.rows.find((r) => r.id === "pre.repo.checksums")).toMatchObject({
      status: "PASS",
      detail: `los ${TRACKED_KEYS.length} sha256 coinciden con el RUNBOOK y los handoffs`,
    });
    for (const m of APPLIED_MIGRATIONS) {
      const st = pre.rows.find((r) => r.id === `pre.state.${m.key}`);
      expect(st?.status, m.key).toBe("PASS");
      expect(st?.detail, m.key).toMatch(/ya aplicada .*checksum verificado/);
      // Ya no se esperan ausentes: sus objetos tienen que estar.
      expect(pre.rows.some((r) => r.id === `pre.${m.key}.absent`), m.key).toBe(false);
    }
    // El Docker no tiene consultorios con slugs reservados: PASS (corre siempre, M22 ya está aplicada).
    expect(pre.rows.find((r) => r.id === "pre.M22.reservedSlugs")?.status).toBe("PASS");
    // GA (WEB-0 A): tampoco con los de las páginas públicas nuevas; grupo propio, no depende de ninguna migración.
    expect(pre.rows.find((r) => r.id === "pre.WEB.reservedSlugs")).toMatchObject({ group: "WEB", status: "PASS" });
    // GA (WEB-0 ZF, M1): informativo. PASS o WARN según lo que haya en el Docker (corridas vecinas pueden dejar un
    // Consultorio con salas a mitad de su test); nunca FAIL. El caso con datos es [GA-WEB-ZF-1].
    expect(["PASS", "WARN"]).toContain(pre.rows.find((r) => r.id === "pre.WEB.dormantRooms")?.status);
    expect(pre.rows.filter((r) => r.group === "WEB").map((r) => r.id)).toEqual(["pre.WEB.reservedSlugs", "pre.WEB.dormantRooms"]);
    expect(pre.rows.find((r) => r.id === "pre.migrations.failed")?.status).toBe("PASS");
    expect(pre.rows.find((r) => r.id === "pre.role.bypassrls")?.status).toBe("PASS");
    expect(pre.rows.find((r) => r.id === "pre.server.version")?.status).toBe("PASS");
    // La actividad mira las tablas de CF6 (M36: Booking, PatientFile, Patient; M37: Exercise; M38, P0-4: TreatmentProgram,
    // BookingFee y OnlineChargeAllocation con ACCESS EXCLUSIVE, Practitioner y Tenant por las FK nuevas; M39, P0C-3:
    // SupportThread por la FK de PatientErasureRequest; M40 de CF6d: PatientImportRow, justo después de Patient), no las del
    // Bloque C.
    expect(pre.rows.find((r) => r.id === "pre.activity.locks")?.title).toMatch(
      /\(Booking, PatientFile, Patient, PatientImportRow, Exercise, TreatmentProgram, BookingFee, OnlineChargeAllocation, Practitioner, Tenant, SupportThread, Location, SaasPlanConfig, UserProfile, WhatsAppAccount, WhatsAppMessage\)$/
    );
    // P0C-6 de CF6c: corre siempre (no depende de una migración) y en el Docker da PASS.
    expect(pre.rows.find((r) => r.id === "pre.LEG.portalTerms")).toMatchObject({ group: "LEG", status: "PASS" });
    // INT-W1 de CF6c (handoff de LEG-K): con la versión inicial del repo no hay aviso que exigir.
    const notice = pre.rows.find((r) => r.id === "pre.LEG.notice");
    expect(notice).toMatchObject({ group: "LEG", status: "PASS" });
    expect(notice?.detail.startsWith(`versión inicial: no hay aviso que exigir (${LEGAL_VERSION})`)).toBe(true);
    expect(pre.rows.filter((r) => r.group === "LEG").map((r) => r.id)).toEqual(["pre.LEG.portalTerms", "pre.LEG.notice"]);
    // Las filas de actividad (tx largas, locks) dependen de quién más usa el Docker en este momento (otras sesiones
    // corren sus integraciones en paralelo): fuera de esas, ningún FAIL.
    const fails = pre.rows.filter((r) => r.status === "FAIL" && !r.id.startsWith("pre.activity."));
    expect(fails, JSON.stringify(fails, null, 2)).toEqual([]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [CF6-P0-PRE1..5] CF6a Paso 0: M25..M33b pasan a «aplicadas» (C-P0-1..4 de wip-20/cf6-design-a.md)
  // ═══════════════════════════════════════════════════════════════════
  it("[CF6-P0-PRE1] APPLIED con las 23 en orden y su sha256 (= _prisma_migrations del Docker), PENDING = M36, M37, M38, M39, M40 (desde W0a / W0b / CF6b W0 / CF6c W0 / CF6d W0), LAST_APPLIED = M33b", async () => {
    expect(APPLIED_MIGRATIONS.map((m) => m.key)).toEqual(APPLIED_KEYS);
    // CF6a W0a (GD-MIG) y W0b (EJP-MIG): las pendientes de CF6, en orden. Antes de W0a esto era `[]` (Paso 0).
    expect(PENDING_MIGRATIONS.map((m) => m.key)).toEqual(PENDING_KEYS);
    expect(PENDING_MIGRATIONS[0]).toEqual({
      key: "M36",
      name: "20261118120000_cf6_guardas",
      sha256: "0f419e881da2882ac674096e4ee0e9cbe1f6a820d62a0eac8dc8fbb0b87df61d",
    });
    expect(PENDING_MIGRATIONS[1]).toEqual({
      key: "M37",
      name: "20261119120000_cf6_ejercicios_autor",
      sha256: "0ca37a6c0abbdbe94f115b13859b2d69d2a06d8135a9b51c472051129449edb0",
    });
    // CF6b W0 (PSM-MIG): M38, con el sha256 = `_prisma_migrations.checksum` del Docker tras `migrate deploy`.
    expect(PENDING_MIGRATIONS[2]).toEqual({
      key: "M38",
      name: "20261120120000_cf6_plan_sena_multa",
      sha256: "ceb07de479b33ea896dee125938201dc42c45cae5008fad1ddc80e0fbeb3aa95",
    });
    // CF6c W0 (SUP-MIG): M39, con el sha256 = `_prisma_migrations.checksum` del Docker tras `migrate deploy`.
    expect(PENDING_MIGRATIONS[3]).toEqual({
      key: "M39",
      name: "20261121120000_cf6_supresion",
      sha256: "dbc3e3c74c1339251137960ddaea8001c939ad290463aa4532f1d57a3180fa86",
    });
    // CF6d W0 (QF-MIG): M40, con el sha256 = `_prisma_migrations.checksum` del Docker tras `migrate deploy`.
    expect(PENDING_MIGRATIONS[4]).toEqual({
      key: "M40",
      name: "20261122120000_cf6d_nota_consultorio",
      sha256: "c476db7b0143c43e14088995c21d91bd376f0d6894b484653f88643fbeb5a9ca",
    });
    // GA corrida 6 W0 (C6-MIG): M41, M42 y M42b con su sha256 (= el archivo del repo; [GA-OFE-MIG1] / [GA-SIT-MIG1] lo
    // comparan además contra `_prisma_migrations.checksum` del Docker).
    expect(PENDING_MIGRATIONS.slice(5).map((m) => m.name)).toEqual([
      "20261123120000_ga_planes_oferta",
      "20261124120000_ga_sitio_niveles",
      "20261125120000_ga_sesiones_revocadas",
      "20261125130000_ga_wa2_whatsapp_v2",
      "20261127120000_ga_precios_lista_anual",
      "20261130120000_hf_pasaporte",
    ]);
    expect(TRACKED_MIGRATIONS.map((m) => m.key)).toEqual(TRACKED_KEYS);
    expect(LAST_APPLIED_BEFORE_PENDING).toBe("20261117120000_bc_guardas_import_autor");
    expect(LAST_APPLIED_BEFORE_PENDING).toBe(APPLIED_MIGRATIONS[APPLIED_MIGRATIONS.length - 1].name);
    // Las 11 del push del 16-nov, en el orden de ese deploy (M33b última por timestamp), con el sha256 que tenían en PENDING.
    expect(APPLIED_MIGRATIONS.slice(12)).toEqual([
      { key: "M25", name: "20261109120000_cf4_version_servicios_avisos", sha256: "b1e8d1d3059ec89e75cc4cfe8a766bbea9d552b244aad3dfec01f924ef620fb2" },
      { key: "M26", name: "20261110120000_cf5_cobros_imputacion", sha256: "2a797e448d1fb555cf0a6c7f8b9580c57d4a7574e5debfcd8f78c8a0016383fa" },
      { key: "M27", name: "20261111120000_pp_portal_paciente", sha256: "a2955502a41326a60c4becf2c15d5a51ff8a940657adde8d013ff7111ca27316" },
      { key: "M28", name: "20261111130000_pp_cobro_plan", sha256: "fc1c278d7b00bb62404abb0451be813573be1c3beaf00ecea0c307100f080f60" },
      { key: "M30", name: "20261112120000_bc_import_pacientes", sha256: "6f7b849b1bac16eaadc7943490298149f815e30950dae85bf95113f76a533210" },
      { key: "M31", name: "20261113120000_bc_ejercicios", sha256: "36b002291205aaeed98adc36729acd88446576cdde8511ff760a84e32a5fe8c0" },
      { key: "M32", name: "20261114120000_bc_hc_por_registro", sha256: "5614da9c2afdf70b28a94d9a5c4c47c885e558120dccc5228134b822819f3cc3" },
      { key: "M33", name: "20261115120000_bc_cargos_ausencia", sha256: "34f364650b8b0d7c37b7247968ad11a104e4429317e003d7cd04e557b6890eb1" },
      { key: "M34", name: "20261116120000_bc_archivados", sha256: "bdb0a534664a830825659d88cbce67f7ac4aec5b8f85fd68a27e7e7db52312fe" },
      { key: "M35", name: "20261116130000_bc_archivados_unicos", sha256: "dc31f08401b5808006b6645fe485a15a8ff77d4d21623cdc35e0b0d48e3701f7" },
      { key: "M33b", name: "20261117120000_bc_guardas_import_autor", sha256: "f11bfff999613d0f51311325991784adb214a51aade5790ec0b7e65abd874546" },
    ]);
    // [ARC-PRE1] (C-P0-4: busca en APPLIED) M34 y M35 justo antes de M33b, con el checksum = el del Docker.
    expect(APPLIED_MIGRATIONS.slice(-3, -1).map((m) => m.key)).toEqual(["M34", "M35"]);
    const r = await db.$queryRaw<{ n: string; c: string }[]>`
      SELECT migration_name AS n, checksum AS c FROM _prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const inDb = new Map(r.map((x) => [x.n, x.c]));
    for (const m of TRACKED_MIGRATIONS) expect(inDb.get(m.name), m.key).toBe(m.sha256);
    // El reemplazo de `PENDING_MIGRATIONS.find(k)!.name` (A.0 hallazgo 2): resuelve sobre TRACKED y una clave
    // desconocida tira con su nombre (no un «Cannot read properties of undefined»).
    expect(migrationName("M32")).toBe("20261114120000_bc_hc_por_registro");
    expect(migrationName("M33")).toBe("20261115120000_bc_cargos_ausencia");
    expect(migrationName("M33b")).toBe("20261117120000_bc_guardas_import_autor");
    expect(migrationName("M36")).toBe("20261118120000_cf6_guardas");
    expect(migrationName("M37")).toBe("20261119120000_cf6_ejercicios_autor");
    expect(migrationName("M38")).toBe("20261120120000_cf6_plan_sena_multa");
    expect(migrationName("M39")).toBe("20261121120000_cf6_supresion");
    expect(migrationName("M40")).toBe("20261122120000_cf6d_nota_consultorio");
    // `as never`: con una pendiente, la clave es una unión literal y "M99" ya no compila (eso es lo que se quiere en el
    // código); acá se fuerza para probar el throw en runtime.
    expect(() => migrationName("M99" as never)).toThrow(/migración desconocida para el precheck: M99/);
  });

  it("[CF6-P0-PRE2] --pre local: 0 pendientes y cada pre.<key>.present de las 23 en PASS (con los índices de M35 y M33b)", () => {
    // Desde W0a el título lista las pendientes de la salida (armado desde PENDING_MIGRATIONS, P0-5 de CF6b); en el Docker
    // ya están aplicadas: 0 pendientes.
    expect(pre.rows.find((r) => r.id === "pre.migrations.pending")).toMatchObject({
      status: "PASS",
      title: `Pendientes ⊆ ${PENDING_MIGRATIONS.map((m) => m.key).join(", ")} (M12..M33b ya aplicadas)`,
      detail: "0 pendientes (la base ya está al día)",
    });
    for (const k of APPLIED_KEYS) {
      const row = pre.rows.find((r) => r.id === `pre.${k}.present`);
      expect(row?.status, `${k}: ${row?.detail}`).toBe("PASS");
      expect(row?.detail, k).toMatch(/^los \d+ objetos existen$/);
      expect(row?.group, k).toBe(k);
    }
    // Los inventarios de las 11 nuevas son los de su post.<key>.objects (+ los índices de M35 y M33b).
    const n = (k: string) => Number(/^los (\d+) objetos existen$/.exec(pre.rows.find((r) => r.id === `pre.${k}.present`)?.detail ?? "")?.[1]);
    expect(n("M34")).toBe(25);
    expect(n("M35")).toBe(4);
    expect(n("M33b")).toBe(3);
    // Las 23 aplicadas son pre.state PASS; las únicas filas que no son PASS son las de las pendientes de CF6, pendientes en
    // prod y ya aplicadas en el Docker («ya aplicada», WARN: sus prechecks se saltean).
    expect(pre.rows.filter((r) => r.id.startsWith("pre.state.")).map((r) => r.group)).toEqual(TRACKED_KEYS);
    expect(pre.rows.filter((r) => r.id.startsWith("pre.state.") && r.status !== "PASS").map((r) => `${r.id}:${r.status}`)).toEqual(
      PENDING_KEYS.map((k) => `pre.state.${k}:WARN`)
    );
  });

  it("[CF6-P0-PRE2] pre.<key>.present da FAIL nombrando lo que falta (índice de M35 y función de M33b borrados en ROLLBACK)", async () => {
    const out = await inTx(db, async (tx) => {
      const before = { m35: await appliedObjectsCheck(tx, "M35"), m33b: await appliedObjectsCheck(tx, "M33b") };
      await tx.$executeRawUnsafe(`DROP INDEX "Insurer_tenantId_name_live_key"`);
      await tx.$executeRawUnsafe(`DROP INDEX "PatientImportRow_batchId_resultPatientId_idx"`);
      return { before, m35: await appliedObjectsCheck(tx, "M35"), m33b: await appliedObjectsCheck(tx, "M33b") };
    });
    expect(out.before.m35).toEqual({ status: "PASS", detail: "los 4 objetos existen" });
    expect(out.before.m33b).toEqual({ status: "PASS", detail: "los 3 objetos existen" });
    expect(out.m35).toEqual({ status: "FAIL", detail: "faltan: índice Insurer_tenantId_name_live_key" });
    expect(out.m33b).toEqual({ status: "FAIL", detail: "faltan: índice PatientImportRow_batchId_resultPatientId_idx" });
    const [still] = await db.$queryRaw<{ r: string | null }[]>`SELECT to_regclass('public."Insurer_tenantId_name_live_key"')::text AS r`;
    expect(still.r).not.toBeNull();
  });

  it("[CF6-P0-PRE3] el --pre no tiene ningún gate pre.M2x / pre.M3x salvo state, present y M22.reservedSlugs (C-P0-2)", async () => {
    const forced = await runProdPrecheck({
      db,
      mode: "pre",
      migrationsDir: MIGRATIONS_DIR,
      pgDumpVersion: "pg_dump (PostgreSQL) 17.2",
      // Forzado: sin pendientes no hay gates que forzar; si quedara alguno de M25..M33b vivo, acá aparecería.
      evaluateApplied: true,
    });
    for (const r of [pre, forced]) {
      // Los gates de las PENDIENTES (desde W0a / W0b / CF6b W0, `pre.M36.*`, `pre.M37.*` y `pre.M38.*`) son legítimos: se
      // excluyen por su clave.
      const stray = r.rows
        .map((x) => x.id)
        .filter((id) => /^pre\.M[23]\d/.test(id))
        .filter((id) => !PENDING_KEYS.some((k) => id.startsWith(`pre.${k}.`)))
        .filter((id) => !/^pre\.state\.M[23]\d/.test(id) && !/^pre\.M[23]\d\w*\.present$/.test(id) && id !== "pre.M22.reservedSlugs");
      expect(stray, r === pre ? "pre" : "forzado").toEqual([]);
    }
    expect(forced.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    // Los ids de antes (una muestra de cada migración) ya no salen, ni con el forzado.
    for (const id of [
      "pre.M25.absent", "pre.M26.liveHolds", "pre.M28.depositDrift", "pre.M30.dniDuplicates", "pre.M31.storage",
      "pre.M32.R2.lostRoots", "pre.M33.f2Deferred", "pre.M33.closedRows", "pre.M35.collisions", "pre.M35.oldUniques",
      "pre.M33b.bookingTriggers",
    ]) {
      expect(forced.rows.some((r) => r.id === id), id).toBe(false);
    }
    // Lo que queda del --pre, además de base / state / present / reservedSlugs.
    for (const id of ["pre.activity.longTx", "pre.activity.locks", "pre.pgdump.version", "storage.buckets"]) {
      expect(forced.rows.some((r) => r.id === id), id).toBe(true);
    }
  });

  it("[CF6-P0-PRE4] post.M32.backfill y post.M33.f2Backfill dan SKIP con el sello del push del 16-nov (C-P0-3)", () => {
    expect(BACKFILL_SEAL).toBe("verificado en el push del 16-nov; compara contra el instante del deploy");
    expect(post.rows.find((r) => r.id === "post.M32.backfill")).toMatchObject({ status: "SKIP", group: "M32", detail: BACKFILL_SEAL });
    expect(post.rows.find((r) => r.id === "post.M33.f2Backfill")).toMatchObject({ status: "SKIP", group: "M33", detail: BACKFILL_SEAL });
    // Son los únicos SKIP del --post fuera de lo que el Docker no tiene (Data API y Storage).
    expect(post.rows.filter((r) => r.status === "SKIP" && !LOCAL_SKIPS.has(r.id)).map((r) => r.id).sort()).toEqual([
      "post.M32.backfill",
      "post.M33.f2Backfill",
    ]);
  });

  it("[CF6-P0-PRE5] el --post entero sin FAIL (las 23 objeto por objeto, M33b incluida, M36 … M40) y la lista acumulada de Booking en 4", () => {
    const fails = post.rows.filter((r) => r.status === "FAIL");
    expect(fails, JSON.stringify(fails, null, 2)).toEqual([]);
    expect(post.failed).toBe(false);
    expect(post.rows.find((r) => r.id === "post.migrate.status")?.detail).toMatch(/^\d+ aplicadas = \d+ del repo/);
    expect(post.rows.find((r) => r.id === "post.migrate.checksums")?.detail).toBe(`${TRACKED_KEYS.join(", ")} con el checksum verificado`);
    // bookingTriggersExpected con base 3 (C-P0-3: M30 + M33 + M33b) y 4 con M36 aplicada, en los dos posts que la usan.
    expect(post.rows.find((r) => r.id === "post.M34.bookingTriggers")).toMatchObject({ status: "PASS", detail: FOUR });
    expect(post.rows.find((r) => r.id === "post.M33.bookingTriggers")?.status).toBe("PASS");
    expect(post.rows.find((r) => r.id === "post.M33.bookingTriggers")?.detail).toContain(FOUR);
    for (const k of ["M33b"]) {
      const ids = post.rows.filter((r) => r.group === k).map((r) => r.id).sort();
      expect(ids).toEqual(["post.M33b.functions", "post.M33b.objects", "post.M33b.triggers"]);
    }
    // M37 (W0b): sus 4 post en PASS (el detalle exacto lo fija cf6-ejp-mig.test.ts).
    const m37 = post.rows.filter((r) => r.group === "M37");
    expect(m37.map((r) => r.id).sort()).toEqual(["post.M37.audience", "post.M37.checks", "post.M37.columns", "post.M37.rls"]);
    for (const r of m37) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    // M40 (CF6d W0): sus 4 post en PASS y los de M30 acumulados (el detalle exacto lo fija cf6d-mig.test.ts).
    const m40 = post.rows.filter((r) => r.group === "M40");
    expect(m40.map((r) => r.id).sort()).toEqual(["post.M40.checks", "post.M40.columns", "post.M40.index", "post.M40.rows"]);
    for (const r of m40) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    // GA corrida 6 W0 (C6-MIG): los post de M41, M42 y M42b en PASS salvo `legacyGap` (informativo; el detalle lo fija
    // ga-c6-precheck.test.ts).
    for (const k of ["M41", "M42", "M42b"]) {
      const ga = post.rows.filter((r) => r.group === k && r.id !== "post.M42.legacyGap");
      expect(ga.length, k).toBeGreaterThan(0);
      for (const r of ga) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
    }
    expect(post.rows.find((r) => r.id === "post.M30.checks")?.detail).toMatch(/las 2 tablas con sus 8 CHECK y ninguno de más \(\+1 de M40\)$/);
    // M38 (CF6b W0): sus post y los md5 de sus 2 funciones nuevas en PASS (el detalle exacto lo fija cf6-psm-mig.test.ts).
    const m38 = post.rows.filter((r) => r.group === "M38");
    expect(m38.map((r) => r.id).sort()).toEqual([
      "post.M38.checks",
      "post.M38.columns",
      "post.M38.depositDrift",
      "post.M38.fks",
      "post.M38.indexes",
      "post.M38.md5",
      "post.M38.objects",
      "post.M38.rls",
      "post.M38.sources",
      "post.M38.triggers",
      "post.md5.plan_deposit_guard",
      "post.md5.plan_policy_rule_guard",
    ]);
    for (const r of m38) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");
  });

  it("[PP-MIG2-10] (B-4) un drift forzado de onlineDepositCents da FAIL con la fórmula de M28, nombrando el turno; todo en ROLLBACK", async () => {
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
          const clean = await depositDriftCheck(tx);
          // Un turno con «lo cobrado de antemano» que no sale de ningún cobro: lo que el post tiene que frenar.
          await tx.$executeRaw`UPDATE "Booking" SET "onlineDepositCents" = "onlineDepositCents" + 1 WHERE id = ${bk}`;
          got = { clean, drift: await depositDriftCheck(tx) };
          throw ROLLBACK;
        })
      ).rejects.toBe(ROLLBACK);
      expect(got.clean).toEqual({ status: "PASS", detail: "0 turnos con drift" });
      expect(got.drift.status).toBe("FAIL");
      expect(got.drift.detail).toMatch(/^1 turnos con onlineDepositCents ≠ booking_online_deposit_total: /);
      expect(got.drift.detail).toContain(bk);
      const [after] = await db.$queryRaw<{ d: number }[]>`SELECT "onlineDepositCents" AS d FROM "Booking" WHERE id = ${bk}`;
      expect(after.d).toBe(0);
    } finally {
      await T?.cleanup();
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-PRE2/4] M34 + M35 (BC4 · Archivados): el --post (los gates de --pre se podaron en CF6a Paso 0)
  // ═══════════════════════════════════════════════════════════════════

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
    // CZ (M33b) y CF6a (M36) aplicadas: la lista acumulada, con el tercero y el cuarto trigger de Booking.
    expect(by["post.M34.bookingTriggers"].detail).toBe(FOUR);
    expect(by["post.M35.uniques"].detail).toBe("4 parciales únicos exactos (drift aceptado); los 4 totales borrados");
    expect(by["post.M35.validated"].detail).toBe("convalidated = true");
    expect(by["post.M35.invariants"].detail).toBe("0");
    expect(by["post.M35.collisions"].detail).toBe("0 choques en los 4 únicos nuevos");
    expect(Object.keys(M34_CHECK_DEFS)).toHaveLength(7);
    expect(Object.keys(M35_NEW_UNIQUES)).toHaveLength(4);
    expect(Object.keys(M35_DROPPED)).toHaveLength(4);
  });

  it("[CF6-LEG-PRE1] pre.LEG.notice simula el bump (push B): FAIL sin aviso, FAIL antes de la vigencia, PASS / WARN después (ROLLBACK)", async () => {
    // Los casos del handoff de LEG-K: una versión nueva con su fila en LEGAL_HISTORY. El evento se fecha en UTC al mediodía
    // para que su fecha en AR no dependa del huso del runner (el gate la calcula en la base).
    const hist = (v: string, on: string | null) => [
      { version: "2026-10-31", noticeCompletedOn: null },
      { version: v, noticeCompletedOn: on },
    ];
    const ev = (tx: Parameters<typeof legNoticeCheck>[0], v: string, at: string) =>
      tx.$executeRawUnsafe(
        `INSERT INTO "PlatformAuditEvent" (id, action, entity, payload, "createdAt")
         VALUES ($1, 'platform.legal.notice.completed', 'LegalNotice', jsonb_build_object('version', $2::text), $3::timestamp)`,
        `cf6-leg-pre-${v}`,
        v,
        at
      );
    const out = await inTx(db, async (tx) => {
      const future = "2099-12-31";
      const none = await legNoticeCheck(tx, { version: future, history: hist(future, "2099-12-01"), next: null });
      const missingRow = await legNoticeCheck(tx, { version: future, history: [{ version: "2026-10-31", noticeCompletedOn: null }], next: null });
      await ev(tx, future, "2099-12-01 15:00:00");
      const notYet = await legNoticeCheck(tx, { version: future, history: hist(future, "2099-12-01"), next: null });
      // Aviso completo con menos de 15 días antes de la vigencia: FAIL aunque la fecha ya haya pasado.
      await ev(tx, "2020-01-10", "2020-01-01 15:00:00");
      const tooLate = await legNoticeCheck(tx, { version: "2020-01-10", history: hist("2020-01-10", "2020-01-01"), next: null });
      await ev(tx, "2020-03-31", "2020-03-01 15:00:00");
      const ok = await legNoticeCheck(tx, { version: "2020-03-31", history: hist("2020-03-31", "2020-03-01"), next: null });
      const badRow = await legNoticeCheck(tx, { version: "2020-03-31", history: hist("2020-03-31", "2020-03-02"), next: null });
      // Versión inicial con la próxima anunciada: PASS e informa cómo va su aviso.
      const announced = await legNoticeCheck(tx, {
        version: "2026-10-31",
        history: [{ version: "2026-10-31", noticeCompletedOn: null }],
        next: { version: "2020-03-31", status: "announced" },
      });
      return { none, missingRow, notYet, tooLate, ok, badRow, announced };
    });
    expect(out.none.status).toBe("FAIL");
    expect(out.none.detail).toMatch(/^no hay platform\.legal\.notice\.completed de 2099-12-31 en prod/);
    expect(out.missingRow.status).toBe("FAIL");
    expect(out.missingRow.detail).toMatch(/no está en LEGAL_HISTORY/);
    expect(out.notYet.status).toBe("FAIL");
    expect(out.notYet.detail).toMatch(/2099-12-31 todavía no está vigente/);
    expect(out.tooLate).toEqual({
      status: "FAIL",
      detail: "el aviso de 2020-01-10 se completó el 2020-01-01: la vigencia tiene que ser el 2020-01-16 o después. Frená",
    });
    expect(out.ok.status).toBe("PASS");
    expect(out.ok.detail).toMatch(/^2020-03-31: aviso completo el 2020-03-01/);
    expect(out.badRow.status).toBe("WARN");
    expect(out.badRow.detail).toMatch(/LEGAL_HISTORY dice 2020-03-02: corregí la fila$/);
    expect(out.announced).toEqual({
      status: "PASS",
      detail:
        "versión inicial: no hay aviso que exigir (2026-10-31) · 2020-03-31 anunciada: aviso completo el 2020-03-01, vigencia posible desde el 2020-03-16",
    });
  });

  it("[ARC-PRE4] post.M35.collisions: FAIL con un choque forzado entre vivos; el archivado no suma (ROLLBACK)", async () => {
    const out = await inTx(db, async (tx) => {
      // Sin el parcial de vivos, dos vivas con el mismo nombre de obra social: el chequeo las cuenta.
      await tx.$executeRawUnsafe(`DROP INDEX "Insurer_tenantId_name_live_key"`);
      const tenant = (await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "Tenant" ORDER BY "createdAt" LIMIT 1`))[0].id;
      for (const id of ["arcpre-1", "arcpre-2"]) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "Insurer" (id, "tenantId", name, "updatedAt") VALUES ($1, $2, 'OS Repetida ARC-PRE4', now())`,
          id,
          tenant
        );
      }
      // Una tercera ARCHIVADA con el mismo nombre no suma (se cuentan solo vivas).
      await tx.$executeRawUnsafe(
        `INSERT INTO "Insurer" (id, "tenantId", name, active, "archivedAt", "updatedAt") VALUES ('arcpre-3', $1, 'OS Repetida ARC-PRE4', false, now(), now())`,
        tenant
      );
      return { live: await m35CollisionsCheck(tx, { archivedColumn: true }), all: await m35CollisionsCheck(tx, { archivedColumn: false }) };
    });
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

  // GA (WEB-0 A, plan «GA» §5.2, y SEO-0, §5.7): los slugs de las páginas públicas y del SEO. Mismo patrón que
  // [CF3-MIG6], con su propia lista (`WEB_NEW_RESERVED_SLUGS`) y su grupo `WEB`: la de M22 no cambia ni se entera.
  it("[GA-WEB-0A-7] pre.WEB.reservedSlugs: FAIL si un consultorio o un alias usa un slug de las páginas públicas de GA", async () => {
    expect([...WEB_NEW_RESERVED_SLUGS]).toEqual([
      "funcionalidades", "precios", "seguridad", "ayuda", "para", "condiciones", // «condiciones»: GA WA2 LEGC (W1b)
      "alternativas", "comparar", "blog", "guias", "recursos", "novedades", "demo",
      "clientes", "casos", "kinesiologia", "osteopatia", "turnos", "turnero", "soporte",
    ]);
    let T: EphemeralTenant | undefined;
    try {
      T = await createEphemeralTenant(db);
      // Un alias viejo (renombre de Plataforma) con uno de los slugs: el portal y la PWA ya lo descartan.
      await db.tenantSlugAlias.create({ data: { slug: "ayuda", tenantId: T.tenantId } });
      // Y el slug vigente de un consultorio (en mayúsculas: la comparación es case-insensitive).
      await db.tenant.update({ where: { id: T.tenantId }, data: { slug: "Precios" } });
      const r = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: null });
      const row = r.rows.find((x) => x.id === "pre.WEB.reservedSlugs");
      expect(row).toMatchObject({ group: "WEB", status: "FAIL" });
      expect(row?.detail).toMatch(/^2 en uso/);
      expect(row?.detail).toContain(`Tenant «Precios» → ${T.tenantId}`);
      expect(row?.detail).toContain(`TenantSlugAlias «ayuda» → ${T.tenantId}`);
      // La lista de M22 es otra: con estos dos sigue en PASS.
      expect(r.rows.find((x) => x.id === "pre.M22.reservedSlugs")?.status).toBe("PASS");
      expect(r.failed).toBe(true);
    } finally {
      if (T) await db.tenant.update({ where: { id: T.tenantId }, data: { slug: T.slug } });
      await db.tenantSlugAlias.deleteMany({ where: { slug: "ayuda", tenantId: T?.tenantId ?? "-" } });
      await T?.cleanup();
    }
  });

  // GA (WEB-0 ZF, hallazgo M1): con WEB-0E el módulo `salas` baja a Consultorio y las salas que dormían en un Consultorio
  // (cargadas cuando fue Clínica/Libre) despiertan con el deploy. Informativo: WARN, nunca FAIL. Se afirma sobre las filas
  // de `webDormantRooms` (el Docker puede tener otros Consultorio con salas de corridas vecinas) y sobre la fila del `--pre`.
  it("[GA-WEB-ZF-1] pre.WEB.dormantRooms: un Consultorio con una sala y una franja con sala aparece listado; uno sin salas (o un Clínica) no", async () => {
    const made: EphemeralTenant[] = [];
    try {
      const T1 = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
      made.push(T1);
      const T2 = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
      made.push(T2);
      const T3 = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
      made.push(T3);
      // T1: lo que despierta (sala activa, franja vigente, turno futuro y bloqueo de sala que no terminó)…
      const { roomId, locationId } = await addRoom(db, T1, { name: "Consultorio 1" });
      await db.practitionerSchedule.create({
        data: { tenantId: T1.tenantId, practitionerId: T1.practitionerId, locationId, roomId, dow: 1, startMin: 540, endMin: 780 },
      });
      const patientId = await addPatient(db, T1);
      const booking = (when: string) =>
        db.booking.create({
          data: {
            tenantId: T1.tenantId, patientId, practitionerId: T1.practitionerId, serviceId: T1.serviceId, scheduledFor: new Date(when),
            durationMin: 45, status: "CONFIRMED", locationId, roomId, idempotencyKey: randomUUID(),
          },
        });
      await booking("2027-11-01T12:00:00.000Z");
      await db.timeBlock.create({
        data: {
          tenantId: T1.tenantId, roomId, locationId, createdById: T1.userId,
          startsAt: new Date("2027-11-02T12:00:00.000Z"), endsAt: new Date("2027-11-02T16:00:00.000Z"),
        },
      });
      // …y lo que NO cuenta: una sala archivada, una franja vencida, un turno pasado, uno futuro cancelado y un bloqueo quitado.
      await addRoom(db, T1, { locationId, name: "Vieja", active: false });
      await db.practitionerSchedule.create({
        data: {
          tenantId: T1.tenantId, practitionerId: T1.practitionerId, locationId, roomId, dow: 2, startMin: 540, endMin: 780,
          validFrom: new Date("2025-01-01T00:00:00.000Z"), validUntil: new Date("2025-01-31T00:00:00.000Z"),
        },
      });
      await booking("2025-01-06T12:00:00.000Z");
      const cancelled = await booking("2027-11-03T12:00:00.000Z");
      // El cierre por UPDATE (como la app): el trigger de M33 estampa el rastro.
      await db.booking.update({ where: { id: cancelled.id }, data: { status: "CANCELLED" } });
      await db.timeBlock.create({
        data: {
          tenantId: T1.tenantId, roomId, locationId, createdById: T1.userId, deletedAt: new Date(), deletedByUserId: T1.userId,
          startsAt: new Date("2027-11-04T12:00:00.000Z"), endsAt: new Date("2027-11-04T16:00:00.000Z"),
        },
      });
      // T2: Consultorio sin salas (con sede, como todos). T3: Clínica con sala (ya la veía: no cambia nada).
      await db.location.create({ data: { tenantId: T2.tenantId, name: "Principal", isPrimary: true } });
      await addRoom(db, T3, { name: "Box" });

      const rows = await withReadOnlyTx(db, (tx) => webDormantRooms(tx));
      expect(rows.find((x) => x.tenantId === T1.tenantId)).toEqual({
        tenantId: T1.tenantId,
        slug: T1.slug,
        rooms: 1,
        schedules: 1,
        bookings: 1,
        blocks: 1,
        granted: false,
        revoked: false,
      });
      expect(rows.some((x) => x.tenantId === T2.tenantId)).toBe(false);
      expect(rows.some((x) => x.tenantId === T3.tenantId)).toBe(false);

      // La fila del `--pre`: grupo WEB, WARN (T1 despierta) y nunca FAIL; nombra a T1 con sus números.
      const r = await runProdPrecheck({ db, mode: "pre", migrationsDir: MIGRATIONS_DIR, pgDumpVersion: null });
      const row = r.rows.find((x) => x.id === "pre.WEB.dormantRooms");
      expect(row).toMatchObject({ group: "WEB", status: "WARN" });
      expect(row?.detail).toContain(
        `«${T1.slug}» → ${T1.tenantId} (salas activas 1, franjas con sala 1, turnos futuros con sala 1, bloqueos de sala 1)`
      );
      expect(row?.detail).not.toContain(T2.tenantId);
      expect(row?.detail).not.toContain(T3.tenantId);

      // Con `salas` revocado desde Plataforma sigue listado, pero no despierta (sigue dormido): sale de los WARN.
      await db.tenant.update({ where: { id: T1.tenantId }, data: { moduleRevokes: ["salas"] } });
      const after = await withReadOnlyTx(db, (tx) => webDormantRooms(tx));
      expect(after.find((x) => x.tenantId === T1.tenantId)).toMatchObject({ granted: false, revoked: true });
    } finally {
      for (const t of made) await t.cleanup();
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

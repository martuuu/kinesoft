/**
 * M34 `20261116120000_bc_archivados` + M35 `20261116130000_bc_archivados_unicos` · Bloque C, BC4 («Archivados»: en la app
 * nada se elimina en forma definitiva), ola W0, sesión ARC-MIG. ADR-050.
 * Diseño: `wip-20/bc-design-arc.md` §B (SQL literal), §B.2 (precheck), §F (tests), §G (riesgos) y C-ARC4 / C-ARC5 / C-ARC12.
 *
 * Qué se prueba (molde aus-mig / imp-mig; corre igual en `test:integration`, `:owner` y `:service`, y adentro de cada caso de
 * escritura se repite como owner —lo que corre en prod con BYPASSRLS—, como `kinesoft_app` con `asApp` —RLS aplicado— y
 * como `kinesoft_service`). SQL crudo con columnas explícitas: el test prueba la BASE, no el schema de Prisma.
 *   [ARC-MIG1]  Las 25 columnas nuevas: TEXT / TIMESTAMP(3), NULL, sin DEFAULT (ADD COLUMN solo de catálogo).
 *   [ARC-MIG2]  Los 7 CHECK con su definición exacta (Booking_archived_check VALIDADO por M35).
 *   [ARC-MIG3]  Booking: archivar un CONFIRMED → 23514; archivar en el MISMO UPDATE que cancela (fuente ARCHIVE) pasa y el
 *               trigger de cierre estampa la hora; reactivar un archivado → 23514; restaurar (archivedAt NULL) lo deja
 *               CANCELLED y reactivarlo después pasa.
 *   [ARC-MIG4]  Insurer: archivada activa o «Particular» → 23514; archivada inactiva pasa; activarla archivada → 23514.
 *               Membership archivada sin disabledAt → 23514; habilitarla archivada → 23514. Condition global archivada →
 *               23514 (owner / service; la app no escribe el catálogo global: 42501 por RLS antes del CHECK).
 *   [ARC-MIG5]  UserProfile: las combinaciones de archivedAt / archivedReason / disabledAt (incluida la archivada SIN motivo,
 *               que el SQL literal de §B dejaba pasar por el NULL del IN: ARC-MIG-H1).
 *   [ARC-MIG6]  PatientUserAddress (SERVICE_ONLY: owner y service; la app sigue sin ver nada): motivo sin archivedAt o
 *               fuera de la lista → 23514; `user` / `account` archivados pasan. Patient: el par portalUnlinked juntos o
 *               ninguno.
 *   [ARC-MIG7]  Patient DNI crudo parcial: un archivado libera el DNI (vivo + archivado con el MISMO texto pasan); dos vivos
 *               con el mismo texto que normaliza a NULL chocan en `Patient_tenantId_documentId_live_key` (el normalizado no
 *               los ve); restaurar con un vivo → 23505.
 *   [ARC-MIG8]  Insurer nombre parcial: vivo + archivada con el mismo nombre pasan; dos vivas → 23505
 *               `Insurer_tenantId_name_live_key`; restaurar con una viva → 23505; el `ON CONFLICT DO NOTHING` sin destino
 *               (createManyAndReturn skipDuplicates del import) sigue frenando a la viva y deja pasar el nombre archivado.
 *   [ARC-MIG9]  ScheduleException: una VIVA por (profesional, día) y una VIVA de consultorio por (tenant, día); la archivada
 *               no ocupa; restaurar con otra viva → 23505 con el nombre `_live_key`.
 *   [ARC-MIG10] Índices: los 4 viejos NO existen; los 4 nuevos con su definición exacta, únicos y válidos; los únicos que
 *               quedan TOTALES a propósito (Membership_userId_tenantId_key, UserProfile_email_key) siguen.
 *   [ARC-MIG11] Sin triggers nuevos de BC4 (Booking: exactamente Booking_close_stamp y Booking_import_autoassign, más los
 *               de M33b y M36), sin funciones nuevas, RLS / policies / GRANTs de las 15 tablas sin cambios.
 *   [ARC-MIG12] El código viejo (SQL sin las columnas nuevas) inserta, actualiza, cancela, reactiva, deshabilita y borra
 *               igual que antes (C-ARC12: compatible con el código de prod previo al push).
 *   [ARC-MIG13] Los archivos: M34 sin DROP / SET NOT NULL / triggers / tablas; M35 con exactamente los 4 DROP INDEX, cada uno
 *               DESPUÉS de crear su reemplazo, el VALIDATE de Booking primero y lock_timeout; sha256 = el de
 *               TRACKED_MIGRATIONS (en prod desde el push del 16-nov: CF6a Paso 0 las pasó de PENDING a APPLIED).
 *   [ARC-MIG14] Los precheck de M34/M35 corren contra el Docker: `post.M34.*` / `post.M35.*` en PASS; el `--pre` las exige
 *               aplicadas (`pre.state.*` y `pre.<key>.present`); `m35CollisionsCheck` da FAIL con un choque forzado
 *               (ROLLBACK). El `--pre` forzado (`pre.M34.*` / `pre.M35.*`) se podó en CF6a Paso 0 (C-P0-2/C-P0-4).
 *               [ARC-PRE*] fija la lista.
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`). Datos sintéticos, solo ids.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asApp, attempt, columns, constraintDefs, indexNames, inTx, rlsState } from "@/tests/helpers/migration-sql";
import {
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import {
  M34_CHECK_DEFS,
  M35_DROPPED,
  M35_NEW_UNIQUES,
  TRACKED_MIGRATIONS,
  m35CollisionsCheck,
  runProdPrecheck,
} from "@/scripts/lib/prod-precheck-core";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;
type Exec = Pick<Tx, "$executeRawUnsafe" | "$queryRawUnsafe">;
type Mode = "owner" | "kinesoft_app" | "kinesoft_service";
const MODES: readonly Mode[] = ["owner", "kinesoft_app", "kinesoft_service"];
const MIGRATIONS_DIR = path.join(process.cwd(), "prisma", "migrations");
const M34_NAME = "20261116120000_bc_archivados";
const M35_NAME = "20261116130000_bc_archivados_unicos";

/**
 * Un 23505 que atraviesa Prisma trae el DETAIL de Postgres («Key (cols)=(…) already exists») o el nombre del índice. Con RLS
 * (kinesoft_app) Postgres omite el DETAIL y Prisma imprime «Message: `N/A`»: ahí solo se fija el SQLSTATE; la identidad del
 * índice la fijan owner y service con EXACTAMENTE los mismos datos (molde imp-mig).
 */
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Cada único se reconoce por su nombre o por sus columnas en el DETAIL (en cada tabla hay UN solo único con esas columnas). */
const KEY = {
  dniLive: { name: "Patient_tenantId_documentId_live_key", cols: `"tenantId", "documentId"` },
  insurerLive: { name: "Insurer_tenantId_name_live_key", cols: `"tenantId", name` },
  exPractitionerLive: { name: "ScheduleException_practitionerId_date_live_key", cols: `"practitionerId", date` },
  exTenantLive: { name: "ScheduleException_tenantId_date_tenantwide_live_key", cols: `"tenantId", date` },
} as const;
type Key = (typeof KEY)[keyof typeof KEY];
const uniqueOf = (mode: Mode, k: Key) =>
  mode === "kinesoft_app" ? /Message: `N\/A`/ : new RegExp(`"${esc(k.name)}"|${esc(`Key (${k.cols})=`)}`);

const NOW = `(now() AT TIME ZONE 'UTC')`;

/** Las 25 columnas de M34 con su forma («udt NULLABLE»; sin DEFAULT). */
const M34_SHAPE: Record<string, Record<string, string>> = {
  Patient: { archivedByUserId: "text YES", portalUnlinkedUserId: "text YES", portalUnlinkedAt: "timestamp YES" },
  Booking: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  PatientFile: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  Service: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  Insurer: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  Condition: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  PlanTemplate: { archivedByUserId: "text YES" },
  Exercise: { archivedByUserId: "text YES" },
  TenantDiagnosis: { archivedByUserId: "text YES" },
  ScheduleException: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  TimeBlock: { deletedByUserId: "text YES" },
  Membership: { archivedAt: "timestamp YES", archivedByUserId: "text YES" },
  UserProfile: { archivedAt: "timestamp YES", archivedReason: "text YES" },
  PatientUserProfile: { archivedAt: "timestamp YES" },
  PatientUserAddress: { archivedReason: "text YES" },
};
const M34_TABLES = Object.keys(M34_SHAPE);

/** Las definiciones de `pg_get_constraintdef` medidas en el Docker (las mismas que exige `post.M34.checks`). */
const CHECK_DEFS = {
  Patient_portal_unlinked_check: `CHECK ((("portalUnlinkedUserId" IS NULL) = ("portalUnlinkedAt" IS NULL)))`,
  Booking_archived_check: `CHECK ((("archivedAt" IS NULL) OR (status = 'CANCELLED'::"BookingStatus")))`,
  Insurer_archived_check: `CHECK ((("archivedAt" IS NULL) OR ((NOT active) AND (NOT "isParticular"))))`,
  Condition_archived_check: `CHECK ((("archivedAt" IS NULL) OR ("tenantId" IS NOT NULL)))`,
  Membership_archived_check: `CHECK ((("archivedAt" IS NULL) OR ("disabledAt" IS NOT NULL)))`,
  UserProfile_archived_check:
    `CHECK (COALESCE(((("archivedAt" IS NULL) AND ("archivedReason" IS NULL)) OR (("archivedAt" IS NOT NULL) AND ` +
    `("disabledAt" IS NOT NULL) AND ("archivedReason" = ANY (ARRAY['portal_self'::text, 'platform'::text])))), false))`,
  PatientUserAddress_archivedReason_check:
    `CHECK ((("archivedReason" IS NULL) OR (("archivedAt" IS NOT NULL) AND ("archivedReason" = ANY (ARRAY['user'::text, 'account'::text])))))`,
} as const;

/** Los 4 parciales nuevos de M35 (pg_get_indexdef) y los 4 que M35 borra. */
const NEW_UNIQUES = {
  Patient_tenantId_documentId_live_key:
    `CREATE UNIQUE INDEX "Patient_tenantId_documentId_live_key" ON public."Patient" USING btree ("tenantId", "documentId") WHERE ("archivedAt" IS NULL)`,
  Insurer_tenantId_name_live_key:
    `CREATE UNIQUE INDEX "Insurer_tenantId_name_live_key" ON public."Insurer" USING btree ("tenantId", name) WHERE ("archivedAt" IS NULL)`,
  ScheduleException_practitionerId_date_live_key:
    `CREATE UNIQUE INDEX "ScheduleException_practitionerId_date_live_key" ON public."ScheduleException" USING btree ("practitionerId", date) ` +
    `WHERE (("practitionerId" IS NOT NULL) AND ("archivedAt" IS NULL))`,
  ScheduleException_tenantId_date_tenantwide_live_key:
    `CREATE UNIQUE INDEX "ScheduleException_tenantId_date_tenantwide_live_key" ON public."ScheduleException" USING btree ("tenantId", date) ` +
    `WHERE (("practitionerId" IS NULL) AND ("archivedAt" IS NULL))`,
} as const;
const OLD_UNIQUES = [
  "Patient_tenantId_documentId_key",
  "Insurer_tenantId_name_key",
  "ScheduleException_practitionerId_date_key",
  "ScheduleException_tenantId_date_tenantwide_key",
] as const;

describe.skipIf(!RUN)("M34 bc_archivados + M35 bc_archivados_unicos", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  // ─── fixtures (dentro de la tx se van con el ROLLBACK) ──────────────────────────────────────────────────────────

  async function as(tx: Tx, mode: Mode, tenantId: string | null = A.tenantId) {
    if (mode === "kinesoft_app") await asApp(tx, tenantId);
    if (mode === "kinesoft_service") await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
  }
  const run = (x: Exec, sql: string, ...params: unknown[]) => attempt(x as Tx, () => x.$executeRawUnsafe(sql, ...params));

  let slot = 0;
  async function insertBooking(x: Exec, o: { status?: string; extraCols?: string; extraVals?: string } = {}): Promise<string> {
    const id = `arcm-bk-${uniqueSuffix()}`;
    slot += 1;
    await x.$executeRawUnsafe(
      `INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin", status,
         "idempotencyKey", "updatedAt"${o.extraCols ? `, ${o.extraCols}` : ""})
       VALUES ($1, $2, NULL, $3, $4, ${NOW} + make_interval(days => 3, mins => $5::int), 45, $6::"BookingStatus", $7, ${NOW}${o.extraVals ? `, ${o.extraVals}` : ""})`,
      id,
      A.tenantId,
      A.practitionerId,
      A.serviceId,
      slot,
      o.status ?? "CONFIRMED",
      `arcm-${randomUUID()}`
    );
    return id;
  }
  async function insertPatient(x: Exec, o: { tenantId?: string; documentId?: string | null; archived?: boolean; cols?: string; vals?: string } = {}) {
    const id = `arcm-p-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", "archivedAt", "updatedAt"${o.cols ? `, ${o.cols}` : ""})
       VALUES ($1, $2, 'Paciente', 'Sintético', $3, ${o.archived ? NOW : "NULL"}, ${NOW}${o.vals ? `, ${o.vals}` : ""})`,
      id,
      o.tenantId ?? A.tenantId,
      o.documentId ?? null
    );
    return id;
  }
  async function insertInsurer(
    x: Exec,
    o: { name?: string; active?: boolean; particular?: boolean; archived?: boolean; tenantId?: string } = {}
  ): Promise<string> {
    const id = `arcm-ins-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "Insurer" (id, "tenantId", name, active, "isParticular", "archivedAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, ${o.archived ? NOW : "NULL"}, ${NOW})`,
      id,
      o.tenantId ?? A.tenantId,
      o.name ?? `OS ${uniqueSuffix()}`,
      o.active ?? true,
      o.particular ?? false
    );
    return id;
  }
  async function insertUser(x: Exec, o: { cols?: string; vals?: string } = {}): Promise<string> {
    const id = `test-user-arcm-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "UserProfile" (id, email${o.cols ? `, ${o.cols}` : ""}) VALUES ($1, $2${o.vals ? `, ${o.vals}` : ""})`,
      id,
      `${id}@test.local`
    );
    return id;
  }
  async function insertException(
    x: Exec,
    o: { practitionerId?: string | null; date: string; archived?: boolean }
  ): Promise<string> {
    const id = `arcm-ex-${uniqueSuffix()}`;
    await x.$executeRawUnsafe(
      `INSERT INTO "ScheduleException" (id, "tenantId", "practitionerId", date, kind, "createdById", "archivedAt", "updatedAt")
       VALUES ($1, $2, $3, $4::date, 'CLOSED'::"ScheduleExceptionKind", $5, ${o.archived ? NOW : "NULL"}, ${NOW})`,
      id,
      A.tenantId,
      o.practitionerId === undefined ? A.practitionerId : o.practitionerId,
      o.date,
      A.userId
    );
    return id;
  }
  /** Un día distinto por llamada (2030-…): el único de excepciones no choca entre casos. */
  let day = 0;
  const nextDay = () => {
    day += 1;
    return new Date(Date.UTC(2030, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
  };

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG1] Columnas
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG1] las 25 columnas: TEXT / TIMESTAMP(3), NULL, sin DEFAULT", async () => {
    let n = 0;
    for (const [table, want] of Object.entries(M34_SHAPE)) {
      expect(await columns(db, table, Object.keys(want)), table).toEqual(want);
      n += Object.keys(want).length;
    }
    expect(n).toBe(25);
    const prec = await db.$queryRaw<{ n: string; p: number | null }[]>`
      SELECT table_name || '.' || column_name AS n, datetime_precision::int AS p FROM information_schema.columns
       WHERE table_schema = 'public' AND udt_name = 'timestamp' AND table_name = ANY(${M34_TABLES})
         AND column_name IN ('archivedAt', 'portalUnlinkedAt')`;
    // 14 archivedAt (incluye los que ya existían: Patient, PlanTemplate, Exercise, TenantDiagnosis, PatientUserAddress)
    // + Patient.portalUnlinkedAt.
    expect(prec.filter((r) => r.p !== 3)).toEqual([]);
    expect(prec.length).toBe(15);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG2] CHECKs exactos
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG2] los 7 CHECK con su definición exacta; Booking_archived_check validado por M35", async () => {
    const defs = await constraintDefs(db, ["Patient", "Booking", "Insurer", "Condition", "Membership", "UserProfile", "PatientUserAddress"], "c");
    for (const [name, def] of Object.entries(CHECK_DEFS)) expect(defs[name], name).toBe(def);
    // El precheck de prod exige exactamente lo mismo.
    expect(M34_CHECK_DEFS).toEqual(CHECK_DEFS);
    const v = await db.$queryRaw<{ v: boolean }[]>`
      SELECT convalidated AS v FROM pg_constraint WHERE conname = 'Booking_archived_check' AND conrelid = '"Booking"'::regclass`;
    expect(v).toEqual([{ v: true }]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG3] Booking
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG3] Booking: archivado ⇒ CANCELLED; archivar cancelando en el mismo UPDATE; reactivar un archivado → 23514", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const live = await insertBooking(tx);
        const archiveLive = await run(tx, `UPDATE "Booking" SET "archivedAt" = ${NOW}, "archivedByUserId" = 'u' WHERE id = $1`, live);
        const insertArchivedLive = await attempt(tx, () =>
          insertBooking(tx, { extraCols: `"archivedAt"`, extraVals: NOW })
        );
        // Lo que hace archiveBookingInTx (C-ARC10): cancela con fuente ARCHIVE y archiva en el MISMO UPDATE.
        const archive = await run(
          tx,
          `UPDATE "Booking" SET status = 'CANCELLED', "cancelSource" = 'ARCHIVE', "cancelledByUserId" = 'u',
                  "archivedAt" = ${NOW}, "archivedByUserId" = 'u' WHERE id = $1`,
          live
        );
        const after = (
          await tx.$queryRawUnsafe<{ s: string; src: string | null; at: Date | null; arch: Date | null }[]>(
            `SELECT status::text AS s, "cancelSource" AS src, "cancelledAt" AS at, "archivedAt" AS arch FROM "Booking" WHERE id = $1`,
            live
          )
        )[0];
        const reactivate = await run(tx, `UPDATE "Booking" SET status = 'CONFIRMED' WHERE id = $1`, live);
        const noShow = await run(tx, `UPDATE "Booking" SET status = 'NO_SHOW' WHERE id = $1`, live);
        // Un CANCELLED de antes (sin archivar) se archiva solo con las columnas nuevas.
        const cancelled = await insertBooking(tx, { status: "CANCELLED", extraCols: `"cancelledAt", "cancelSource"`, extraVals: `${NOW}, 'STAFF'` });
        const archiveCancelled = await run(tx, `UPDATE "Booking" SET "archivedAt" = ${NOW} WHERE id = $1`, cancelled);
        // Restaurar = limpiar archivedAt (queda CANCELLED); reactivarlo después pasa.
        const restore = await run(tx, `UPDATE "Booking" SET "archivedAt" = NULL, "archivedByUserId" = NULL WHERE id = $1`, live);
        const reactivateRestored = await run(tx, `UPDATE "Booking" SET status = 'CONFIRMED' WHERE id = $1`, live);
        return { archiveLive, insertArchivedLive, archive, after, reactivate, noShow, archiveCancelled, restore, reactivateRestored };
      });
      expect(out.archiveLive.code, mode).toBe("23514");
      expect(out.archiveLive.message, mode).toMatch(mode === "kinesoft_app" ? /23514|check/ : /Booking_archived_check/);
      expect(out.insertArchivedLive.code, mode).toBe("23514");
      expect(out.archive.code, mode).toBe("OK");
      expect(out.after.s, mode).toBe("CANCELLED");
      expect(out.after.src, mode).toBe("ARCHIVE");
      expect(out.after.at, mode).not.toBeNull();
      expect(out.after.arch, mode).not.toBeNull();
      expect(out.reactivate.code, mode).toBe("23514");
      expect(out.noShow.code, mode).toBe("23514");
      expect(out.archiveCancelled.code, mode).toBe("OK");
      expect(out.restore.code, mode).toBe("OK");
      expect(out.reactivateRestored.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG4] Insurer / Membership / Condition
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG4] Insurer archivada ⇒ inactiva y no Particular; Membership archivada ⇒ deshabilitada; Condition global no se archiva", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const archivedActive = await attempt(tx, () => insertInsurer(tx, { archived: true, active: true }));
        const archivedParticular = await attempt(tx, () => insertInsurer(tx, { archived: true, active: false, particular: true }));
        const ok = await insertInsurer(tx, { archived: true, active: false });
        const activate = await run(tx, `UPDATE "Insurer" SET active = true WHERE id = $1`, ok);
        const live = await insertInsurer(tx);
        const archiveActive = await run(tx, `UPDATE "Insurer" SET "archivedAt" = ${NOW} WHERE id = $1`, live);
        const archiveOff = await run(tx, `UPDATE "Insurer" SET "archivedAt" = ${NOW}, "archivedByUserId" = 'u', active = false WHERE id = $1`, live);
        const restore = await run(tx, `UPDATE "Insurer" SET "archivedAt" = NULL, "archivedByUserId" = NULL, active = true WHERE id = $1`, live);

        const user = await insertUser(tx);
        const memberId = `arcm-m-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "Membership" (id, "userId", "tenantId", role, "acceptedAt") VALUES ($1, $2, $3, 'PRACTITIONER', ${NOW})`,
          memberId,
          user,
          A.tenantId
        );
        const archiveEnabled = await run(tx, `UPDATE "Membership" SET "archivedAt" = ${NOW} WHERE id = $1`, memberId);
        const archiveMember = await run(
          tx,
          `UPDATE "Membership" SET "archivedAt" = ${NOW}, "archivedByUserId" = 'u', "disabledAt" = ${NOW}, "disabledReason" = 'MANUAL'
            WHERE id = $1`,
          memberId
        );
        const enableArchived = await run(tx, `UPDATE "Membership" SET "disabledAt" = NULL, "disabledReason" = NULL WHERE id = $1`, memberId);
        const restoreMember = await run(
          tx,
          `UPDATE "Membership" SET "archivedAt" = NULL, "archivedByUserId" = NULL, "disabledAt" = NULL, "disabledReason" = NULL WHERE id = $1`,
          memberId
        );

        const condId = `arcm-c-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(
          `INSERT INTO "Condition" (id, slug, name, "tenantId") VALUES ($1, $2, 'Condición propia', $3)`,
          condId,
          condId,
          A.tenantId
        );
        const archiveOwn = await run(tx, `UPDATE "Condition" SET "archivedAt" = ${NOW}, "archivedByUserId" = 'u' WHERE id = $1`, condId);
        const globalId = `arcm-g-${uniqueSuffix()}`;
        const archiveGlobal = await run(
          tx,
          `INSERT INTO "Condition" (id, slug, name, "tenantId", "archivedAt") VALUES ($1, $1, 'Global', NULL, ${NOW})`,
          globalId
        );
        return {
          archivedActive, archivedParticular, activate, archiveActive, archiveOff, restore,
          archiveEnabled, archiveMember, enableArchived, restoreMember, archiveOwn, archiveGlobal,
        };
      });
      expect(out.archivedActive.code, mode).toBe("23514");
      expect(out.archivedParticular.code, mode).toBe("23514");
      expect(out.activate.code, mode).toBe("23514");
      expect(out.archiveActive.code, mode).toBe("23514");
      expect(out.archiveOff.code, mode).toBe("OK");
      expect(out.restore.code, mode).toBe("OK");
      expect(out.archiveEnabled.code, mode).toBe("23514");
      expect(out.archiveMember.code, mode).toBe("OK");
      expect(out.enableArchived.code, mode).toBe("23514");
      expect(out.restoreMember.code, mode).toBe("OK");
      expect(out.archiveOwn.code, mode).toBe("OK");
      // La app no escribe el catálogo global (policy condition_write): RLS rebota antes del CHECK.
      expect(out.archiveGlobal.code, mode).toBe(mode === "kinesoft_app" ? "42501" : "23514");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG5] UserProfile
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG5] UserProfile: archivada ⇒ deshabilitada y con motivo de la lista; sin archivar, sin motivo", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const u = await insertUser(tx);
        const set = (s: string) => run(tx, `UPDATE "UserProfile" SET ${s} WHERE id = $1`, u);
        return {
          reasonOnly: await set(`"archivedReason" = 'portal_self'`),
          archivedNoReason: await set(`"archivedAt" = ${NOW}, "disabledAt" = ${NOW}`),
          archivedEnabled: await set(`"archivedAt" = ${NOW}, "archivedReason" = 'portal_self'`),
          badReason: await set(`"archivedAt" = ${NOW}, "archivedReason" = 'otro', "disabledAt" = ${NOW}`),
          self: await set(`"archivedAt" = ${NOW}, "archivedReason" = 'portal_self', "disabledAt" = ${NOW}, "disabledReason" = 'portal_account_archived'`),
          enableArchived: await set(`"disabledAt" = NULL`),
          platform: await set(`"archivedReason" = 'platform'`),
          clearReasonOnly: await set(`"archivedReason" = NULL`),
          restore: await set(`"archivedAt" = NULL, "archivedReason" = NULL, "disabledAt" = NULL, "disabledReason" = NULL`),
          disabledNotArchived: await set(`"disabledAt" = ${NOW}, "disabledReason" = 'Plataforma'`),
        };
      });
      expect(out.reasonOnly.code, mode).toBe("23514");
      expect(out.archivedNoReason.code, `${mode} archivada sin motivo (ARC-MIG-H1)`).toBe("23514");
      expect(out.archivedEnabled.code, mode).toBe("23514");
      expect(out.badReason.code, mode).toBe("23514");
      expect(out.self.code, mode).toBe("OK");
      expect(out.enableArchived.code, mode).toBe("23514");
      expect(out.platform.code, mode).toBe("OK");
      expect(out.clearReasonOnly.code, mode).toBe("23514");
      expect(out.restore.code, mode).toBe("OK");
      expect(out.disabledNotArchived.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG6] PatientUserAddress / PatientUserProfile / Patient.portalUnlinked*
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG6] domicilio: motivo ⇒ archivado y de la lista (SERVICE_ONLY sigue); Patient: portalUnlinked juntos o ninguno", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        // El usuario y su perfil del portal los crea el owner (SERVICE_ONLY: la app no los ve).
        const u = await insertUser(tx);
        await tx.$executeRawUnsafe(`INSERT INTO "PatientUserProfile" ("userId", "updatedAt") VALUES ($1, ${NOW})`, u);
        await as(tx, mode);
        const addr = (reason: string | null, archived: boolean) =>
          run(
            tx,
            `INSERT INTO "PatientUserAddress" (id, "userId", line, city, "provinceCode", "isPrimary", "archivedAt", "archivedReason", "updatedAt")
             VALUES ($1, $2, 'Calle Falsa 123', 'Ciudad', 'C', false, ${archived ? NOW : "NULL"}, $3, ${NOW})`,
            `arcm-a-${uniqueSuffix()}`,
            u,
            reason
          );
        const r = {
          reasonNotArchived: await addr("user", false),
          badReason: await addr("otro", true),
          user: await addr("user", true),
          account: await addr("account", true),
          archivedNoReason: await addr(null, true),
          live: await addr(null, false),
          profileArchive: await run(tx, `UPDATE "PatientUserProfile" SET "archivedAt" = ${NOW} WHERE "userId" = $1`, u),
          unlinkHalf: await attempt(tx, () => insertPatient(tx, { cols: `"portalUnlinkedUserId"`, vals: `'u'` })),
          unlinkOtherHalf: await attempt(tx, () => insertPatient(tx, { cols: `"portalUnlinkedAt"`, vals: NOW })),
          unlink: await attempt(tx, () => insertPatient(tx, { cols: `"portalUnlinkedUserId", "portalUnlinkedAt", "archivedByUserId"`, vals: `'u', ${NOW}, 'u'` })),
        };
        return r;
      });
      if (mode === "kinesoft_app") {
        // SERVICE_ONLY (ENABLE + FORCE, cero policies) sin cambios: la app no escribe domicilios.
        for (const k of ["reasonNotArchived", "badReason", "user", "account", "archivedNoReason", "live"] as const) {
          expect(out[k].code, `${mode} ${k}`).toBe("42501");
        }
      } else {
        expect(out.reasonNotArchived.code, mode).toBe("23514");
        expect(out.badReason.code, mode).toBe("23514");
        expect(out.user.code, mode).toBe("OK");
        expect(out.account.code, mode).toBe("OK");
        expect(out.archivedNoReason.code, mode).toBe("OK");
        expect(out.live.code, mode).toBe("OK");
        expect(out.profileArchive.code, mode).toBe("OK");
      }
      expect(out.unlinkHalf.code, mode).toBe("23514");
      expect(out.unlinkOtherHalf.code, mode).toBe("23514");
      expect(out.unlink.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG7] Patient: DNI crudo parcial
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG7] DNI crudo PARCIAL: un archivado libera el texto; dos vivos chocan en _live_key; restaurar con un vivo → 23505", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        // Mismo texto exacto, uno archivado y uno vivo: con el total de antes daba 23505 (D-IMP-5).
        const archived = await insertPatient(tx, { documentId: "41.222.333", archived: true });
        const liveSame = await attempt(tx, () => insertPatient(tx, { documentId: "41.222.333" }));
        const restore = await run(tx, `UPDATE "Patient" SET "archivedAt" = NULL WHERE id = $1`, archived);
        // Un texto que normaliza a NULL (sin alfanuméricos): el normalizado no lo ve, el crudo parcial sí.
        await insertPatient(tx, { documentId: "--" });
        const rawLive = await attempt(tx, () => insertPatient(tx, { documentId: "--" }));
        const rawArchived = await attempt(tx, () => insertPatient(tx, { documentId: "--", archived: true }));
        const otherTenant = await attempt(tx, () => insertPatient(tx, { documentId: "--", tenantId: mode === "kinesoft_app" ? A.tenantId : B.tenantId, archived: mode === "kinesoft_app" }));
        return { liveSame, restore, rawLive, rawArchived, otherTenant };
      });
      expect(out.liveSame.code, mode).toBe("OK");
      expect(out.restore.code, mode).toBe("23505");
      // «41.222.333» normaliza: el normalizado de M30 (índice más viejo) salta primero; los dos son de vivos (C-ARC5).
      expect(out.restore.message, mode).toMatch(
        mode === "kinesoft_app" ? /Message: `N\/A`/ : /Key \("tenantId", (patient_dni_norm\("documentId"\)|"documentId")\)=/
      );
      expect(out.rawLive.code, mode).toBe("23505");
      expect(out.rawLive.message, mode).toMatch(uniqueOf(mode, KEY.dniLive));
      expect(out.rawArchived.code, mode).toBe("OK");
      expect(out.otherTenant.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG8] Insurer: nombre parcial
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG8] obra social: la archivada libera el nombre; dos vivas → 23505 _live_key; ON CONFLICT DO NOTHING sin destino sigue andando", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const name = `OS Archivable ${uniqueSuffix()}`;
        const archived = await insertInsurer(tx, { name, archived: true, active: false });
        const live = await attempt(tx, () => insertInsurer(tx, { name }));
        const second = await attempt(tx, () => insertInsurer(tx, { name }));
        const restore = await run(tx, `UPDATE "Insurer" SET "archivedAt" = NULL, active = true WHERE id = $1`, archived);
        // createManyAndReturn({ skipDuplicates }) del import = ON CONFLICT DO NOTHING SIN destino (vale con el parcial).
        const skip = (n: string) =>
          tx.$queryRawUnsafe<{ id: string }[]>(
            `INSERT INTO "Insurer" (id, "tenantId", name, "updatedAt") VALUES ($1, $2, $3, ${NOW}) ON CONFLICT DO NOTHING RETURNING id`,
            `arcm-ins-${uniqueSuffix()}`,
            A.tenantId,
            n
          );
        const skipLive = await skip(name);
        const otherName = `OS Solo Archivada ${uniqueSuffix()}`;
        await insertInsurer(tx, { name: otherName, archived: true, active: false });
        const skipArchived = await skip(otherName);
        return { live, second, restore, skipLive: skipLive.length, skipArchived: skipArchived.length };
      });
      expect(out.live.code, mode).toBe("OK");
      expect(out.second.code, mode).toBe("23505");
      expect(out.second.message, mode).toMatch(uniqueOf(mode, KEY.insurerLive));
      expect(out.restore.code, mode).toBe("23505");
      expect(out.restore.message, mode).toMatch(uniqueOf(mode, KEY.insurerLive));
      expect(out.skipLive, mode).toBe(0);
      expect(out.skipArchived, mode).toBe(1);
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG9] ScheduleException
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG9] excepciones: una VIVA por (profesional, día) y una VIVA de consultorio por día; la archivada no ocupa", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const d1 = nextDay();
        const archivedP = await insertException(tx, { date: d1, archived: true });
        const liveP = await attempt(tx, () => insertException(tx, { date: d1 }));
        const secondP = await attempt(tx, () => insertException(tx, { date: d1 }));
        const restoreP = await run(tx, `UPDATE "ScheduleException" SET "archivedAt" = NULL WHERE id = $1`, archivedP);
        const d2 = nextDay();
        const archivedT = await insertException(tx, { date: d2, practitionerId: null, archived: true });
        const liveT = await attempt(tx, () => insertException(tx, { date: d2, practitionerId: null }));
        const secondT = await attempt(tx, () => insertException(tx, { date: d2, practitionerId: null }));
        const restoreT = await run(tx, `UPDATE "ScheduleException" SET "archivedAt" = NULL WHERE id = $1`, archivedT);
        // La del profesional y la del consultorio el mismo día conviven (como antes).
        const mixed = await attempt(tx, () => insertException(tx, { date: d2 }));
        return { liveP, secondP, restoreP, liveT, secondT, restoreT, mixed };
      });
      expect(out.liveP.code, mode).toBe("OK");
      expect(out.secondP.code, mode).toBe("23505");
      expect(out.secondP.message, mode).toMatch(uniqueOf(mode, KEY.exPractitionerLive));
      expect(out.restoreP.code, mode).toBe("23505");
      expect(out.restoreP.message, mode).toMatch(uniqueOf(mode, KEY.exPractitionerLive));
      expect(out.liveT.code, mode).toBe("OK");
      expect(out.secondT.code, mode).toBe("23505");
      expect(out.secondT.message, mode).toMatch(uniqueOf(mode, KEY.exTenantLive));
      expect(out.restoreT.code, mode).toBe("23505");
      expect(out.restoreT.message, mode).toMatch(uniqueOf(mode, KEY.exTenantLive));
      expect(out.mixed.code, mode).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG10] Índices
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG10] los 4 únicos viejos no existen; los 4 parciales nuevos exactos, únicos y válidos; los totales a propósito siguen", async () => {
    const all = await indexNames(db, ["Patient", "Insurer", "ScheduleException", "Membership", "UserProfile"]);
    for (const n of OLD_UNIQUES) expect(all, n).not.toContain(n);
    const r = await db.$queryRaw<{ n: string; def: string; u: boolean; v: boolean }[]>`
      SELECT c.relname AS n, pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS u, i.indisvalid AS v
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relnamespace = 'public'::regnamespace
         AND c.relname IN ('Patient_tenantId_documentId_live_key', 'Insurer_tenantId_name_live_key',
                           'ScheduleException_practitionerId_date_live_key', 'ScheduleException_tenantId_date_tenantwide_live_key',
                           'Membership_userId_tenantId_key', 'UserProfile_email_key', 'Patient_tenantId_documentIdNorm_key')
       ORDER BY 1`;
    const by = Object.fromEntries(r.map((x) => [x.n, x]));
    for (const [n, def] of Object.entries(NEW_UNIQUES)) {
      expect(by[n]?.def, n).toBe(def);
      expect(by[n]?.u && by[n]?.v, n).toBe(true);
    }
    expect(M35_NEW_UNIQUES).toEqual(NEW_UNIQUES);
    expect(Object.keys(M35_DROPPED).sort()).toEqual([...OLD_UNIQUES].sort());
    // D-ARC-9 y D-ARC-16: la membresía (reinvitar reusa la fila) y el email de la cuenta quedan TOTALES.
    expect(by.Membership_userId_tenantId_key.def).toBe(
      `CREATE UNIQUE INDEX "Membership_userId_tenantId_key" ON public."Membership" USING btree ("userId", "tenantId")`
    );
    expect(by.UserProfile_email_key.def).toBe(`CREATE UNIQUE INDEX "UserProfile_email_key" ON public."UserProfile" USING btree (email)`);
    // El normalizado de M30 no se toca.
    expect(by.Patient_tenantId_documentIdNorm_key.def).toMatch(/WHERE \("archivedAt" IS NULL\)$/);
    // Sin índice nuevo en Booking (D-ARC-21).
    const bk = await indexNames(db, ["Booking"]);
    expect(bk.filter((n) => /archiv/i.test(n))).toEqual([]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG11] Triggers, funciones, RLS y GRANTs sin cambios
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG11] sin triggers ni funciones nuevas; RLS, policies y GRANTs de las 15 tablas como antes", async () => {
    const tg = await db.$queryRaw<{ t: string; n: string }[]>`
      SELECT c.relname AS t, tg.tgname AS n FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
       WHERE NOT tg.tgisinternal AND c.relname = ANY(${M34_TABLES}) ORDER BY 1, 2`;
    expect(tg).toEqual([
      { t: "Booking", n: "Booking_close_stamp" },
      { t: "Booking", n: "Booking_import_autoassign" },
      // CZ M33b (no BC4): el tercero de Booking y el guard del autor de PatientFile (los fija cz-mig.test.ts).
      { t: "Booking", n: "Booking_reject_import_undone" },
      // CF6a M36 (no BC4; C-GD5): el cuarto de Booking (reabrir un turno de un «Import deshecho») y el de borrado de
      // PatientFile (D-ARC-20). Los fija cf6-gd-mig.test.ts.
      { t: "Booking", n: "Booking_reject_import_undone_reopen" },
      { t: "Patient", n: "Patient_import_guard" },
      { t: "PatientFile", n: "PatientFile_author_guard" },
      { t: "PatientFile", n: "PatientFile_no_hard_delete" },
      { t: "PatientUserAddress", n: "PatientUserAddress_no_hard_delete" },
      { t: "PatientUserProfile", n: "PatientUserProfile_no_hard_delete" },
      { t: "UserProfile", n: "UserProfile_license_stamp" },
    ]);
    const fns = await db.$queryRaw<{ n: string }[]>`
      SELECT proname AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ILIKE '%archiv%'`;
    expect(fns).toEqual([]);
    const rls = await rlsState(db, M34_TABLES);
    const flags = Object.fromEntries(rls.rel.map((r) => [r.relname, `${r.rls}/${r.force}`]));
    for (const t of M34_TABLES) expect(flags[t], t).toBe(t === "UserProfile" ? "false/false" : "true/true");
    // SERVICE_ONLY: cero policies en el perfil y los domicilios del portal.
    expect(rls.pol.filter((p) => p.tablename === "PatientUserProfile" || p.tablename === "PatientUserAddress")).toEqual([]);
    expect(rls.pol.map((p) => `${p.tablename}.${p.policyname}`).sort()).toEqual([
      "Booking.Booking_tenant_isolation",
      "Condition.condition_read",
      "Condition.condition_write",
      "Exercise.exercise_read",
      "Exercise.exercise_write",
      "Insurer.Insurer_tenant_isolation",
      "Membership.Membership_tenant_isolation",
      "Patient.Patient_tenant_isolation",
      "PatientFile.PatientFile_tenant_isolation",
      "PlanTemplate.PlanTemplate_tenant_isolation",
      "ScheduleException.ScheduleException_tenant_isolation",
      "Service.Service_tenant_isolation",
      "TenantDiagnosis.TenantDiagnosis_tenant_isolation",
      "TimeBlock.TimeBlock_tenant_isolation",
    ]);
    expect(rls.grants).toEqual([]);
    const priv = await db.$queryRaw<{ r: string; t: string; ok: boolean }[]>`
      SELECT r.rolname AS r, t AS t, has_table_privilege(r.oid, format('%I', t), 'SELECT,INSERT,UPDATE,DELETE') AS ok
        FROM pg_roles r CROSS JOIN unnest(${M34_TABLES}::text[]) AS t
       WHERE r.rolname IN ('kinesoft_app', 'kinesoft_service') ORDER BY 1, 2`;
    expect(priv.filter((p) => !p.ok)).toEqual([]);
    expect(priv).toHaveLength(30);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG12] Código viejo
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG12] el código viejo (sin las columnas nuevas) inserta, actualiza, cancela, reactiva, deshabilita y borra como antes", async () => {
    for (const mode of MODES) {
      const out = await inTx(db, async (tx) => {
        await as(tx, mode);
        const r: Record<string, { code: string }> = {};
        const bk = await insertBooking(tx);
        r.cancel = await run(tx, `UPDATE "Booking" SET status = 'CANCELLED', "cancelSource" = 'STAFF' WHERE id = $1`, bk);
        r.reactivate = await run(tx, `UPDATE "Booking" SET status = 'CONFIRMED' WHERE id = $1`, bk);
        r.deleteBooking = await run(tx, `DELETE FROM "Booking" WHERE id = $1`, bk);
        const p = await insertPatient(tx, { documentId: `${Math.floor(Math.random() * 1e8)}` });
        r.archivePatient = await run(tx, `UPDATE "Patient" SET "archivedAt" = ${NOW}, "userId" = NULL WHERE id = $1`, p);
        r.unarchivePatient = await run(tx, `UPDATE "Patient" SET "archivedAt" = NULL WHERE id = $1`, p);
        const ins = await insertInsurer(tx);
        r.deactivate = await run(tx, `UPDATE "Insurer" SET active = false WHERE id = $1`, ins);
        r.activate = await run(tx, `UPDATE "Insurer" SET active = true, name = $2 WHERE id = $1`, ins, `OS ${uniqueSuffix()}`);
        r.deleteInsurer = await run(tx, `DELETE FROM "Insurer" WHERE id = $1`, ins);
        const ex = await insertException(tx, { date: nextDay() });
        r.deleteException = await run(tx, `DELETE FROM "ScheduleException" WHERE id = $1`, ex);
        const svc = `arcm-svc-${uniqueSuffix()}`;
        r.insertService = await run(
          tx,
          `INSERT INTO "Service" (id, "tenantId", "practitionerId", name, "durationMin", "priceCents") VALUES ($1, $2, $3, 'Servicio', 30, 100)`,
          svc,
          A.tenantId,
          A.practitionerId
        );
        r.deleteService = await run(tx, `DELETE FROM "Service" WHERE id = $1`, svc);
        const u = await insertUser(tx);
        const m = `arcm-m-${uniqueSuffix()}`;
        await tx.$executeRawUnsafe(`INSERT INTO "Membership" (id, "userId", "tenantId", role) VALUES ($1, $2, $3, 'ASSISTANT')`, m, u, A.tenantId);
        r.disableMember = await run(tx, `UPDATE "Membership" SET "disabledAt" = ${NOW}, "disabledReason" = 'MANUAL' WHERE id = $1`, m);
        r.enableMember = await run(tx, `UPDATE "Membership" SET "disabledAt" = NULL, "disabledReason" = NULL WHERE id = $1`, m);
        r.deleteMember = await run(tx, `DELETE FROM "Membership" WHERE id = $1`, m);
        r.disableUser = await run(tx, `UPDATE "UserProfile" SET "disabledAt" = ${NOW}, "disabledReason" = 'x' WHERE id = $1`, u);
        r.enableUser = await run(tx, `UPDATE "UserProfile" SET "disabledAt" = NULL, "disabledReason" = NULL WHERE id = $1`, u);
        return r;
      });
      for (const [k, v] of Object.entries(out)) expect(v.code, `${mode} ${k}`).toBe("OK");
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG13] Los archivos
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG13] M34 aditiva; M35 con los 4 DROP INDEX después de su reemplazo, VALIDATE primero, lock_timeout; sha256 = PENDING", () => {
    const strip = (s: string) => s.replace(/--[^\n]*/g, "");
    const m34 = strip(readFileSync(path.join(MIGRATIONS_DIR, M34_NAME, "migration.sql"), "utf8"));
    const m35 = strip(readFileSync(path.join(MIGRATIONS_DIR, M35_NAME, "migration.sql"), "utf8"));
    for (const sql of [m34, m35]) {
      expect(sql).toMatch(/BEGIN;\s*SET LOCAL lock_timeout = '5s';/);
      expect(sql).toMatch(/COMMIT;\s*$/);
      expect(sql).not.toMatch(/CREATE (OR REPLACE )?(FUNCTION|TRIGGER)|CREATE TABLE|SET NOT NULL|DROP (TABLE|COLUMN|CONSTRAINT|TRIGGER|FUNCTION)/i);
    }
    expect(m34).not.toMatch(/DROP|CREATE (UNIQUE )?INDEX|UPDATE "/i);
    expect((m34.match(/ADD CONSTRAINT/g) ?? []).length).toBe(7);
    expect(m34).toMatch(/"Booking_archived_check"\s+CHECK \("archivedAt" IS NULL OR "status" = 'CANCELLED'\) NOT VALID;/);
    // Patient antes que Booking (el orden de la app al dar un turno, §B.0).
    expect(m34.indexOf(`ALTER TABLE "Patient"`)).toBeLessThan(m34.indexOf(`ALTER TABLE "Booking"`));
    const drops = [...m35.matchAll(/DROP INDEX "([^"]+)";/g)].map((x) => x[1]);
    expect(drops).toEqual([...OLD_UNIQUES]);
    expect(m35).not.toMatch(/IF EXISTS/);
    const validate = m35.indexOf(`VALIDATE CONSTRAINT "Booking_archived_check"`);
    expect(validate).toBeGreaterThan(-1);
    for (const [n] of Object.entries(NEW_UNIQUES)) expect(m35.indexOf(`CREATE UNIQUE INDEX "${n}"`), n).toBeGreaterThan(validate);
    expect(m35.indexOf(`CREATE UNIQUE INDEX "Patient_tenantId_documentId_live_key"`)).toBeLessThan(m35.indexOf(`DROP INDEX "Patient_tenantId_documentId_key"`));
    expect(m35.indexOf(`CREATE UNIQUE INDEX "Insurer_tenantId_name_live_key"`)).toBeLessThan(m35.indexOf(`DROP INDEX "Insurer_tenantId_name_key"`));
    for (const old of ["ScheduleException_practitionerId_date_key", "ScheduleException_tenantId_date_tenantwide_key"]) {
      expect(m35.indexOf(`CREATE UNIQUE INDEX "ScheduleException_tenantId_date_tenantwide_live_key"`)).toBeLessThan(m35.indexOf(`DROP INDEX "${old}"`));
    }
    // Orden de locks: Patient → Insurer → ScheduleException.
    expect(m35.indexOf(`"Patient"(`)).toBeLessThan(m35.indexOf(`"Insurer"(`));
    expect(m35.indexOf(`"Insurer"(`)).toBeLessThan(m35.indexOf(`"ScheduleException"(`));
    const sha = (n: string) => createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, n, "migration.sql"))).digest("hex");
    expect(TRACKED_MIGRATIONS.find((m) => m.key === "M34")).toEqual({ key: "M34", name: M34_NAME, sha256: sha(M34_NAME) });
    expect(TRACKED_MIGRATIONS.find((m) => m.key === "M35")).toEqual({ key: "M35", name: M35_NAME, sha256: sha(M35_NAME) });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [ARC-MIG14] Precheck de prod contra el Docker
  // ═══════════════════════════════════════════════════════════════════
  it("[ARC-MIG14] --post de M34/M35 en PASS; el --pre las exige aplicadas; m35CollisionsCheck encuentra un choque forzado", async () => {
    const opts = { db, migrationsDir: MIGRATIONS_DIR, pgDumpVersion: "pg_dump (PostgreSQL) 17.2" } as const;
    const post = await runProdPrecheck({ ...opts, mode: "post" });
    const rows = post.rows.filter((r) => r.group === "M34" || r.group === "M35");
    expect(rows.map((r) => r.id).sort()).toEqual([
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

    // El `--pre` forzado (`pre.M34.absent` / `pre.M35.oldUniques` / `pre.M35.collisions` / `pre.M34.info`) se borró en CF6a
    // Paso 0 (C-P0-4): M34/M35 están en prod y sus gates se podaron. Ahora el `--pre` las exige aplicadas con sus objetos.
    const pre = await runProdPrecheck({ ...opts, mode: "pre" });
    expect(pre.rows.filter((r) => /la consulta falló/.test(r.detail))).toEqual([]);
    const preRows = pre.rows.filter((r) => r.group === "M34" || r.group === "M35");
    expect(preRows.map((r) => r.id).sort()).toEqual(["pre.M34.present", "pre.M35.present", "pre.state.M34", "pre.state.M35"]);
    for (const r of preRows) expect(r.status, `${r.id}: ${r.detail}`).toBe("PASS");

    // Un choque forzado (dos vivos con el mismo DNI crudo) sin el parcial: el chequeo lo cuenta. En ROLLBACK.
    const forcedCollision = await inTx(db, async (tx) => {
      await tx.$executeRawUnsafe(`DROP INDEX "Patient_tenantId_documentId_live_key"`);
      await insertPatient(tx, { documentId: "--" });
      await insertPatient(tx, { documentId: "--" });
      await insertPatient(tx, { documentId: "--", archived: true });
      return m35CollisionsCheck(tx, { archivedColumn: true });
    });
    expect(forcedCollision.status).toBe("FAIL");
    expect(forcedCollision.detail).toMatch(/Patient \(tenantId, documentId\): 1/);
  });
});

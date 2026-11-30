/**
 * M27 `20261111120000_pp_portal_paciente` · tanda PP (portal del paciente, plan §33b / §5.4), ola PP-W0a, sesión MIG.
 *
 * Qué se prueba (molde m21-cf2 / cf5-mig; corre igual en `test:integration`, `:owner` y `:service`). SQL crudo con
 * columnas explícitas: el test prueba la BASE (lo que corre en prod con BYPASSRLS), no el schema de Prisma. Los casos
 * de RLS bajan la tx a `kinesoft_app` (`asApp`, RLS aplicado) o a `kinesoft_service` (`SET LOCAL ROLE`, BYPASSRLS: el
 * canal de `prismaService`), así los tres roles se ejercitan en cada corrida.
 *   [PP-MIG1]  Objetos: columnas de las 5 tablas nuevas y de Tenant/Patient/Booking, CHECKs por nombre, FKs con su
 *              definición exacta (compuestas a Patient(id, tenantId)), índices (los parciales con su WHERE), el trigger
 *              y la función INVOKER con search_path fijo, RLS (3 SERVICE_ONLY con 0 policies; 2 por tenant) y 0 GRANT
 *              a anon/authenticated.
 *   [PP-MIG2]  PatientUserProfile: cada CHECK rechaza lo inválido y acepta el borde; CASCADE desde UserProfile.
 *   [PP-MIG3]  PatientUserAddress: CHECKs; único parcial del principal con archivedAt (archivar libera el principal).
 *   [PP-MIG4]  PortalOtpChallenge: claves hex de 64, intentos 0..10, vencimiento ≤ 15 min, consumir solo lo emitido.
 *   [PP-MIG5]  PatientExerciseShare: CHECKs de prescripción y de revocación, único parcial de lo vivo, FK compuesta.
 *   [PP-MIG6]  Trigger patient_exercise_share_guard: ejercicio de otro consultorio, de otro `kind`, archivado o nacido
 *              revocado → P0001; identidad inmutable → P0001; revocar dos veces / tocar uno revocado / des-revocar →
 *              P0001. También como `kinesoft_app`.
 *   [PP-MIG7]  PortalLinkRequest: CHECKs de estado y decisión; un solo PENDING por (consultorio, ficha, cuenta); FK
 *              compuesta.
 *   [PP-MIG8]  Aislamiento por tenant (kinesoft_app) de PatientExerciseShare y PortalLinkRequest: otro consultorio no
 *              ve, no modifica ni inserta; sin GUC no ve nada.
 *   [PP-MIG9]  SERVICE_ONLY: kinesoft_app no ve ni escribe PatientUserProfile, PatientUserAddress ni PortalOtpChallenge
 *              con ningún GUC; kinesoft_service sí.
 *   [PP-MIG10] Tenant/Patient/Booking: las columnas nuevas aceptan NULL, un INSERT/UPDATE del código VIEJO las deja en
 *              NULL (owner y kinesoft_app), y los CHECKs de plazos, hora del aviso y domicilio (todo o nada).
 *   [PP-MIG12] D-PP-20 en la base: el DELETE directo de perfil, domicilios, compartidos y pedidos da P0001 (owner,
 *              kinesoft_app y kinesoft_service); las cascadas desde Patient y UserProfile pasan; el DELETE de
 *              PortalOtpChallenge sigue permitido (purga).
 *   ([PP-MIG11] `--pre`/`--post` de M27 viven en `tests/integration/inf-prod-precheck.test.ts`.)
 * Todo en txs con ROLLBACK (`inTx`) y SAVEPOINTs (`attempt`): no quedan filas. Los dos consultorios y sus fichas se
 * crean comiteados y se van con `cleanup` (las tablas nuevas cascadean de Patient/Tenant/UserProfile).
 */
import { randomBytes } from "node:crypto";
import { type Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asApp,
  attempt,
  columns,
  constraintDefs,
  indexNames,
  inTx,
  partialIndexes,
  rlsState,
  TENANT_QUAL,
} from "@/tests/helpers/migration-sql";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;

const NEW_TABLES = ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge", "PatientExerciseShare", "PortalLinkRequest"];
const SERVICE_ONLY = ["PatientUserProfile", "PatientUserAddress", "PortalOtpChallenge"];
/** D-PP-20: las 4 con BEFORE DELETE de pp_no_hard_delete() (PortalOtpChallenge no: es operativa y se purga). */
const NO_HARD_DELETE = ["PatientUserProfile", "PatientUserAddress", "PatientExerciseShare", "PortalLinkRequest"];
/** Columnas que M31 (F1) le sumó a PatientExerciseShare: no son de M27 (las verifica ej-m31.test.ts). */
const M31_SHARE_COLUMNS = ["weightGrams", "restSeconds", "publicCode", "publicCodeIssuedAt"];

/** Mensajes del guard (el texto es contrato: XS los mapea a copy). */
const GUARD = {
  exercise: /no es un ejercicio vivo del catálogo global ni de este consultorio/,
  born: /nace vivo/,
  identity: /identidad inmutable/,
  revoked: /ya está revocado/,
  noDelete: /no se borra en forma definitiva/,
};

const hex64 = () => randomBytes(32).toString("hex");

async function asService(tx: Tx) {
  await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
}

async function newUser(tx: Tx): Promise<string> {
  const id = `test-user-ppm-${uniqueSuffix()}`;
  await tx.$executeRaw`INSERT INTO "UserProfile" (id, email) VALUES (${id}, ${`${id}@test.local`})`;
  return id;
}

type ExerciseOpts = { tenantId?: string | null; kind?: "EXERCISE" | "MANUAL_THERAPY"; archived?: boolean };
async function newExercise(tx: Tx, o: ExerciseOpts = {}): Promise<string> {
  const id = `ppm-ex-${uniqueSuffix()}`;
  await tx.$executeRawUnsafe(
    `INSERT INTO "Exercise" (id, slug, name, kind, "tenantId", "archivedAt")
     VALUES ($1, $1, 'Ejercicio PP-MIG', $2::"ExerciseKind", $3, $4)`,
    id,
    o.kind ?? "EXERCISE",
    o.tenantId ?? null,
    o.archived ? new Date() : null
  );
  return id;
}

type ProfileRow = Partial<Record<
  "firstName" | "lastName" | "documentId" | "phone" | "billingName" | "billingTaxId" | "billingTaxCondition" | "termsVersion",
  string | null
>> & { dateOfBirth?: string | null; termsAcceptedAt?: Date | null };
async function insertProfile(tx: Tx, userId: string, r: ProfileRow = {}) {
  await tx.$executeRawUnsafe(
    `INSERT INTO "PatientUserProfile" ("userId", "firstName", "lastName", "documentId", "dateOfBirth", phone,
       "billingName", "billingTaxId", "billingTaxCondition", "termsVersion", "termsAcceptedAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, now())`,
    userId,
    r.firstName === undefined ? "Ana" : r.firstName,
    r.lastName === undefined ? "Pérez" : r.lastName,
    r.documentId === undefined ? "30123456" : r.documentId,
    r.dateOfBirth === undefined ? "1990-05-01" : r.dateOfBirth,
    r.phone === undefined ? "+5491122334455" : r.phone,
    r.billingName ?? null,
    r.billingTaxId ?? null,
    r.billingTaxCondition ?? null,
    r.termsVersion === undefined ? "2026-10-27" : r.termsVersion,
    r.termsAcceptedAt === undefined ? new Date() : r.termsAcceptedAt
  );
}

type AddressRow = Partial<Record<"label" | "line" | "unit" | "city" | "provinceCode" | "postalCode" | "notes", string | null>> & {
  isPrimary?: boolean;
  archivedAt?: Date | null;
};
async function insertAddress(tx: Tx, userId: string, r: AddressRow = {}): Promise<string> {
  const id = `ppm-addr-${uniqueSuffix()}`;
  await tx.$executeRawUnsafe(
    `INSERT INTO "PatientUserAddress" (id, "userId", label, line, unit, city, "provinceCode", "postalCode", notes,
       "isPrimary", "archivedAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())`,
    id,
    userId,
    r.label === undefined ? "Casa" : r.label,
    r.line === undefined ? "Av. Corrientes 1234" : r.line,
    r.unit === undefined ? null : r.unit,
    r.city === undefined ? "CABA" : r.city,
    r.provinceCode === undefined ? "C" : r.provinceCode,
    r.postalCode === undefined ? "C1043" : r.postalCode,
    r.notes === undefined ? null : r.notes,
    r.isPrimary ?? false,
    r.archivedAt ?? null
  );
  return id;
}

type OtpRow = { emailKey?: string; ipKey?: string; issued?: boolean; attempts?: number; ttlSeconds?: number; consumed?: boolean };
async function insertOtp(tx: Tx, r: OtpRow = {}): Promise<string> {
  const id = `ppm-otp-${uniqueSuffix()}`;
  await tx.$executeRawUnsafe(
    `INSERT INTO "PortalOtpChallenge" (id, "emailKey", "ipKey", issued, attempts, "createdAt", "expiresAt", "consumedAt")
     VALUES ($1, $2, $3, $4, $5, date_trunc('milliseconds', now()),
             date_trunc('milliseconds', now()) + make_interval(secs => $6::int),
             CASE WHEN $7::boolean THEN date_trunc('milliseconds', now()) END)`,
    id,
    r.emailKey ?? hex64(),
    r.ipKey ?? hex64(),
    r.issued ?? true,
    r.attempts ?? 0,
    r.ttlSeconds ?? 600,
    r.consumed ?? false
  );
  return id;
}

type ShareRow = {
  tenantId: string;
  patientId: string;
  exerciseId: string;
  sets?: number | null;
  reps?: number | null;
  durationSeconds?: number | null;
  frequency?: string | null;
  instructions?: string | null;
  revokedAt?: Date | null;
  revokedByUserId?: string | null;
};
async function insertShare(tx: Tx, r: ShareRow): Promise<string> {
  const id = `ppm-xs-${uniqueSuffix()}`;
  await tx.$executeRawUnsafe(
    `INSERT INTO "PatientExerciseShare" (id, "tenantId", "patientId", "exerciseId", sets, reps, "durationSeconds",
       frequency, instructions, "sharedByUserId", "revokedAt", "revokedByUserId", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'staff-user', $10, $11, now())`,
    id,
    r.tenantId,
    r.patientId,
    r.exerciseId,
    r.sets === undefined ? 3 : r.sets,
    r.reps === undefined ? 12 : r.reps,
    r.durationSeconds ?? null,
    r.frequency === undefined ? "Todos los días" : r.frequency,
    r.instructions ?? null,
    r.revokedAt ?? null,
    r.revokedByUserId ?? null
  );
  return id;
}

type LinkRow = { tenantId: string; patientId: string; userId: string; status?: string; decided?: boolean; decidedBy?: string | null };
async function insertLink(tx: Tx, r: LinkRow): Promise<string> {
  const id = `ppm-lr-${uniqueSuffix()}`;
  await tx.$executeRawUnsafe(
    `INSERT INTO "PortalLinkRequest" (id, "tenantId", "patientId", "userId", status, "decidedAt", "decidedByUserId")
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN now() END, $7)`,
    id,
    r.tenantId,
    r.patientId,
    r.userId,
    r.status ?? "PENDING",
    r.decided ?? false,
    r.decidedBy ?? null
  );
  return id;
}

const count = async (tx: Tx, table: string, where = "true") =>
  (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`))[0].n;

describe.skipIf(!RUN)("M27 pp_portal_paciente", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let pA: string; // ficha de A
  let pA2: string; // otra ficha de A
  let pB: string; // ficha de B

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    pA = await addPatient(db, A);
    pA2 = await addPatient(db, A);
    pB = await addPatient(db, B);
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db.$disconnect();
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG1] Objetos
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG1] columnas de las 5 tablas nuevas", async () => {
    expect(await columns(db, "PatientUserProfile")).toEqual({
      userId: "text NO",
      firstName: "text YES",
      lastName: "text YES",
      documentId: "text YES",
      dateOfBirth: "date YES",
      phone: "text YES",
      billingName: "text YES",
      billingTaxId: "text YES",
      billingTaxCondition: "text YES",
      termsVersion: "text YES",
      termsAcceptedAt: "timestamp YES",
      // BC4 M34 (bc_archivados, ARC-MIG): la cuenta del portal se archiva (C-ARC8; la fija [ARC-MIG1]).
      archivedAt: "timestamp YES",
      // M42e (hf_pasaporte, HF-MIG del 29-nov): pasaporte opcional de la cuenta del portal (CHECK propio, sin único).
      passport: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      updatedAt: "timestamp NO",
    });
    expect(await columns(db, "PatientUserAddress")).toEqual({
      id: "text NO",
      userId: "text NO",
      label: "text YES",
      line: "text NO",
      unit: "text YES",
      city: "text NO",
      provinceCode: "text NO",
      postalCode: "text YES",
      notes: "text YES",
      isPrimary: "bool NO false",
      archivedAt: "timestamp YES",
      // BC4 M34 (ARC-MIG): user | account, con su CHECK (restaurar la cuenta devuelve solo lo que archivó la cuenta).
      archivedReason: "text YES",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      updatedAt: "timestamp NO",
    });
    expect(await columns(db, "PortalOtpChallenge")).toEqual({
      id: "text NO",
      emailKey: "text NO",
      ipKey: "text NO",
      issued: "bool NO",
      attempts: "int4 NO 0",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      expiresAt: "timestamp NO",
      consumedAt: "timestamp YES",
      supersededAt: "timestamp YES",
    });
    // M31 (F1, bc_ejercicios) le suma peso, descanso y el link público a PatientExerciseShare: esas 4 las fija
    // tests/integration/ej-m31.test.ts [EJ-MIG9]; acá se mira solo la forma que dejó M27.
    const shareCols = await columns(db, "PatientExerciseShare");
    for (const c of M31_SHARE_COLUMNS) delete shareCols[c];
    expect(shareCols).toEqual({
      id: "text NO",
      tenantId: "text NO",
      patientId: "text NO",
      exerciseId: "text NO",
      sets: "int4 YES",
      reps: "int4 YES",
      durationSeconds: "int4 YES",
      frequency: "text YES",
      instructions: "text YES",
      sharedByUserId: "text NO",
      sharedAt: "timestamp NO CURRENT_TIMESTAMP",
      revokedAt: "timestamp YES",
      revokedByUserId: "text YES",
      updatedAt: "timestamp NO",
    });
    expect(await columns(db, "PortalLinkRequest")).toEqual({
      id: "text NO",
      tenantId: "text NO",
      patientId: "text NO",
      userId: "text NO",
      bookingId: "text YES",
      status: "text NO 'PENDING'::text",
      createdAt: "timestamp NO CURRENT_TIMESTAMP",
      decidedAt: "timestamp YES",
      decidedByUserId: "text YES",
    });
  });

  it("[PP-MIG1] columnas nuevas de Tenant, Patient y Booking: NULL y sin DEFAULT", async () => {
    expect(await columns(db, "Tenant", ["portalCancelMinMinutes", "portalRescheduleMinMinutes", "patientDayReminderHour"])).toEqual({
      portalCancelMinMinutes: "int4 YES",
      portalRescheduleMinMinutes: "int4 YES",
      patientDayReminderHour: "int2 YES",
    });
    expect(
      await columns(db, "Patient", [
        "selfCreatedAt",
        "addressLine",
        "addressUnit",
        "addressCity",
        "addressProvinceCode",
        "addressPostalCode",
        "addressUpdatedAt",
      ])
    ).toEqual({
      selfCreatedAt: "timestamp YES",
      addressLine: "text YES",
      addressUnit: "text YES",
      addressCity: "text YES",
      addressProvinceCode: "text YES",
      addressPostalCode: "text YES",
      addressUpdatedAt: "timestamp YES",
    });
    expect(await columns(db, "Booking", ["patientDayReminderSentAt", "patientReminder24hSentAt"])).toEqual({
      patientDayReminderSentAt: "timestamp YES",
      patientReminder24hSentAt: "timestamp YES",
    });
  });

  it("[PP-MIG1] CHECKs por nombre (y validados)", async () => {
    const checks = await constraintDefs(db, [...NEW_TABLES, "Tenant", "Patient"], "c");
    const want = [
      "PatientUserProfile_names_check",
      "PatientUserProfile_documentId_check",
      "PatientUserProfile_dateOfBirth_check",
      "PatientUserProfile_phone_check",
      "PatientUserProfile_billingName_check",
      "PatientUserProfile_billingTaxId_check",
      "PatientUserProfile_billingTaxCondition_check",
      "PatientUserProfile_terms_check",
      "PatientUserAddress_label_check",
      "PatientUserAddress_line_check",
      "PatientUserAddress_unit_check",
      "PatientUserAddress_city_check",
      "PatientUserAddress_provinceCode_check",
      "PatientUserAddress_postalCode_check",
      "PatientUserAddress_notes_check",
      "PortalOtpChallenge_keys_check",
      "PortalOtpChallenge_attempts_check",
      "PortalOtpChallenge_expires_check",
      "PortalOtpChallenge_consumed_check",
      "PortalOtpChallenge_superseded_check",
      "PatientExerciseShare_prescription_check",
      "PatientExerciseShare_text_check",
      "PatientExerciseShare_revoke_check",
      "PortalLinkRequest_status_check",
      "PortalLinkRequest_decided_check",
      "Tenant_portalCancelMinMinutes_check",
      "Tenant_portalRescheduleMinMinutes_check",
      "Tenant_patientDayReminderHour_check",
      "Patient_address_check",
    ];
    for (const n of want) expect(checks[n], n).toBeDefined();
    const unvalidated = await db.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint WHERE conname = ANY(${want}) AND NOT convalidated`;
    expect(unvalidated).toEqual([]);
    // Las 24 jurisdicciones de Location_provinceCode_check (M11), en el domicilio de la cuenta y en el de la ficha.
    for (const n of ["PatientUserAddress_provinceCode_check", "Patient_address_check"]) {
      for (const p of "CBKHUXWEPYLFMNQRAJDZSGVT") expect(checks[n], `${n} ${p}`).toContain(`'${p}'::text`);
    }
  });

  it("[PP-MIG1] FKs con su definición exacta (compuestas a Patient(id, tenantId))", async () => {
    expect(await constraintDefs(db, NEW_TABLES, "f")).toEqual({
      PatientUserProfile_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
      PatientUserAddress_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
      PatientExerciseShare_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
      PatientExerciseShare_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE`,
      PatientExerciseShare_exerciseId_fkey: `FOREIGN KEY ("exerciseId") REFERENCES "Exercise"(id) ON UPDATE CASCADE ON DELETE RESTRICT`,
      PortalLinkRequest_tenantId_fkey: `FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
      PortalLinkRequest_patient_tenant_fkey: `FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"(id, "tenantId") ON DELETE CASCADE`,
      PortalLinkRequest_userId_fkey: `FOREIGN KEY ("userId") REFERENCES "UserProfile"(id) ON UPDATE CASCADE ON DELETE CASCADE`,
    });
  });

  it("[PP-MIG1] índices: los parciales con su WHERE y los de los contadores del OTP", async () => {
    expect(await partialIndexes(db, NEW_TABLES)).toEqual({
      PatientExerciseShare_live_key: `("tenantId", "patientId", "exerciseId") WHERE ("revokedAt" IS NULL)`,
      PatientUserAddress_primary_key: `("userId") WHERE ("isPrimary" AND ("archivedAt" IS NULL))`,
      PortalLinkRequest_pending_key: `("tenantId", "patientId", "userId") WHERE (status = 'PENDING'::text)`,
      PortalOtpChallenge_emailKey_live_idx: `("emailKey", "createdAt" DESC) WHERE (("consumedAt" IS NULL) AND ("supersededAt" IS NULL))`,
    });
    // M31 suma el único PatientExerciseShare_publicCode_key (lo fija ej-m31 [EJ-MIG9]); acá, los de M27.
    expect((await indexNames(db, NEW_TABLES)).filter((n) => n !== "PatientExerciseShare_publicCode_key")).toEqual(
      [
        "PatientExerciseShare_exerciseId_idx",
        "PatientExerciseShare_live_key",
        "PatientExerciseShare_pkey",
        "PatientExerciseShare_tenantId_patientId_idx",
        "PatientUserAddress_pkey",
        "PatientUserAddress_primary_key",
        "PatientUserAddress_userId_idx",
        "PatientUserProfile_pkey",
        "PortalLinkRequest_pending_key",
        "PortalLinkRequest_pkey",
        "PortalLinkRequest_tenantId_status_idx",
        "PortalLinkRequest_userId_idx",
        "PortalOtpChallenge_emailKey_createdAt_idx",
        "PortalOtpChallenge_emailKey_live_idx",
        "PortalOtpChallenge_ipKey_createdAt_idx",
        "PortalOtpChallenge_pkey",
      ].sort()
    );
    const uniq = await db.$queryRaw<{ n: string }[]>`
      SELECT c.relname AS n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relname = ANY(${["PatientExerciseShare_live_key", "PatientUserAddress_primary_key", "PortalLinkRequest_pending_key"]})
         AND i.indisunique AND i.indisvalid ORDER BY 1`;
    expect(uniq.map((r) => r.n)).toEqual(["PatientExerciseShare_live_key", "PatientUserAddress_primary_key", "PortalLinkRequest_pending_key"]);
  });

  it("[PP-MIG1] triggers (guard + BEFORE DELETE de D-PP-20) y las 2 funciones INVOKER con search_path fijo", async () => {
    const t = await db.$queryRaw<{ def: string }[]>`
      SELECT pg_get_triggerdef(g.oid) AS def FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
       WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${NEW_TABLES}) AND NOT g.tgisinternal
       ORDER BY 1`;
    const noDelete = (tb: string) =>
      `CREATE TRIGGER "${tb}_no_hard_delete" BEFORE DELETE ON public."${tb}" FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete()`;
    expect(t.map((r) => r.def)).toEqual(
      [
        `CREATE TRIGGER "PatientExerciseShare_guard" BEFORE INSERT OR UPDATE ON public."PatientExerciseShare" FOR EACH ROW EXECUTE FUNCTION patient_exercise_share_guard()`,
        // PortalOtpChallenge NO: es operativa y se purga.
        ...NO_HARD_DELETE.map(noDelete),
      ].sort()
    );
    const f = await db.$queryRaw<{ proname: string; secdef: boolean; cfg: string | null }[]>`
      SELECT proname, prosecdef AS secdef, array_to_string(proconfig, ';') AS cfg FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname IN ('patient_exercise_share_guard', 'pp_no_hard_delete') ORDER BY 1`;
    expect(f).toEqual([
      { proname: "patient_exercise_share_guard", secdef: false, cfg: "search_path=pg_catalog, public" },
      { proname: "pp_no_hard_delete", secdef: false, cfg: "search_path=pg_catalog, public" },
    ]);
  });

  it("[PP-MIG1] RLS: 3 SERVICE_ONLY sin policies, 2 por tenant; ningún GRANT a anon/authenticated", async () => {
    const { rel, pol, grants } = await rlsState(db, NEW_TABLES);
    expect(rel).toEqual(
      [...NEW_TABLES].sort().map((relname) => ({ relname, rls: true, force: true }))
    );
    expect(pol).toEqual([
      { tablename: "PatientExerciseShare", policyname: "PatientExerciseShare_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
      { tablename: "PortalLinkRequest", policyname: "PortalLinkRequest_tenant_isolation", cmd: "ALL", qual: TENANT_QUAL, with_check: TENANT_QUAL },
    ]);
    expect(grants).toEqual([]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG2] PatientUserProfile
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG2] PatientUserProfile: cada CHECK rechaza lo inválido (23514) y acepta el borde", async () => {
    await inTx(db, async (tx) => {
      const bad: [string, ProfileRow][] = [
        ["nombre vacío", { firstName: "   " }],
        ["nombre 81", { firstName: "x".repeat(81) }],
        ["apellido vacío", { lastName: "" }],
        ["DNI corto", { documentId: "123" }],
        ["DNI 21", { documentId: "1".repeat(21) }],
        ["DNI con símbolo", { documentId: "3012@456" }],
        ["DNI que empieza con punto", { documentId: ".30123456" }],
        ["nacimiento 1899", { dateOfBirth: "1899-12-31" }],
        ["teléfono 5", { phone: "12345" }],
        ["teléfono 31", { phone: "1".repeat(31) }],
        ["razón social vacía", { billingName: " " }],
        ["razón social 121", { billingName: "x".repeat(121) }],
        ["CUIT con guiones", { billingTaxId: "20-30123456-7" }],
        ["CUIT 12", { billingTaxId: "1".repeat(12) }],
        ["CUIT 6", { billingTaxId: "123456" }],
        ["9 dígitos (ni DNI ni CUIT)", { billingTaxId: "123456789" }],
        ["10 dígitos (ni DNI ni CUIT)", { billingTaxId: "1234567890" }],
        ["condición IVA", { billingTaxCondition: "MONOTRIBUTISTA" }],
        ["versión sin fecha", { termsAcceptedAt: null }],
        ["fecha sin versión", { termsVersion: null }],
        ["versión 33", { termsVersion: "v".repeat(33) }],
      ];
      for (const [what, r] of bad) {
        expect((await attempt(tx, async () => insertProfile(tx, await newUser(tx), r))).code, what).toBe("23514");
      }
      const ok: [string, ProfileRow][] = [
        ["todo NULL salvo términos", { firstName: null, lastName: null, documentId: null, dateOfBirth: null, phone: null }],
        ["sin términos", { termsVersion: null, termsAcceptedAt: null }],
        ["bordes", { firstName: "A", lastName: "x".repeat(80), documentId: "AB12", phone: "123456", dateOfBirth: "1900-01-01" }],
        ["bordes altos", { documentId: `1${". -".repeat(6)}9`, phone: "1".repeat(30) }],
        ["facturación", { billingName: "x".repeat(120), billingTaxId: "1234567", billingTaxCondition: "CONSUMIDOR_FINAL" }],
        ["CUIT 11", { billingTaxId: "20301234567", billingTaxCondition: "RESPONSABLE_INSCRIPTO" }],
        ["DNI 8", { billingTaxId: "30123456" }],
        ["monotributo", { billingTaxCondition: "MONOTRIBUTO" }],
        ["exento", { billingTaxCondition: "EXENTO" }],
      ];
      for (const [what, r] of ok) {
        expect((await attempt(tx, async () => insertProfile(tx, await newUser(tx), r))).code, what).toBe("OK");
      }
    });
  });

  it("[PP-MIG2] PatientUserProfile: una por cuenta (PK userId), cuenta inexistente → 23503, borrar la cuenta cascadea", async () => {
    await inTx(db, async (tx) => {
      const uid = await newUser(tx);
      await insertProfile(tx, uid);
      expect((await attempt(tx, () => insertProfile(tx, uid))).code).toBe("23505");
      expect((await attempt(tx, () => insertProfile(tx, `no-existe-${uniqueSuffix()}`))).code).toBe("23503");
      await insertAddress(tx, uid, { isPrimary: true });
      await tx.$executeRaw`DELETE FROM "UserProfile" WHERE id = ${uid}`;
      expect(await count(tx, "PatientUserProfile", `"userId" = '${uid}'`)).toBe(0);
      expect(await count(tx, "PatientUserAddress", `"userId" = '${uid}'`)).toBe(0);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG3] PatientUserAddress
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG3] PatientUserAddress: cada CHECK rechaza lo inválido (23514) y acepta el borde", async () => {
    await inTx(db, async (tx) => {
      const uid = await newUser(tx);
      const bad: [string, AddressRow][] = [
        ["etiqueta vacía", { label: " " }],
        ["etiqueta 41", { label: "x".repeat(41) }],
        ["línea 2", { line: "ab" }],
        ["línea en blanco", { line: "      " }],
        ["línea 121", { line: "x".repeat(121) }],
        ["unidad vacía", { unit: "" }],
        ["unidad 41", { unit: "x".repeat(41) }],
        ["ciudad 1", { city: "a" }],
        ["ciudad 81", { city: "x".repeat(81) }],
        ["provincia AR-C", { provinceCode: "AR-C" }],
        ["provincia minúscula", { provinceCode: "c" }],
        ["provincia I", { provinceCode: "I" }],
        ["CP 3", { postalCode: "123" }],
        ["CP 9", { postalCode: "123456789" }],
        ["CP con espacio", { postalCode: "C 1043" }],
        ["notas 201", { notes: "x".repeat(201) }],
        ["notas en blanco", { notes: "   " }],
      ];
      for (const [what, r] of bad) expect((await attempt(tx, () => insertAddress(tx, uid, r))).code, what).toBe("23514");
      const ok: [string, AddressRow][] = [
        ["bordes bajos", { label: null, line: "abc", unit: null, city: "ab", postalCode: null, notes: null }],
        ["bordes altos", { label: "x".repeat(40), line: "x".repeat(120), unit: "x".repeat(40), city: "x".repeat(80), postalCode: "A1234BCD", notes: "x".repeat(200) }],
        ["CP 4", { postalCode: "1708", provinceCode: "B" }],
        ["Tierra del Fuego", { provinceCode: "V" }],
      ];
      for (const [what, r] of ok) expect((await attempt(tx, () => insertAddress(tx, uid, r))).code, what).toBe("OK");
    });
  });

  it("[PP-MIG3] único parcial del principal: dos vivos → 23505; archivar libera; los no principales no chocan", async () => {
    await inTx(db, async (tx) => {
      const uid = await newUser(tx);
      const other = await newUser(tx);
      const first = await insertAddress(tx, uid, { isPrimary: true });
      expect((await attempt(tx, () => insertAddress(tx, uid, { isPrimary: true }))).code, "segundo principal vivo").toBe("23505");
      // Otra cuenta tiene su propio principal; varios no principales conviven.
      expect((await attempt(tx, () => insertAddress(tx, other, { isPrimary: true }))).code).toBe("OK");
      expect((await attempt(tx, () => insertAddress(tx, uid))).code).toBe("OK");
      expect((await attempt(tx, () => insertAddress(tx, uid))).code).toBe("OK");
      // Baja lógica (D-PP-20): el principal archivado sigue en la tabla y deja de contar para el único.
      await tx.$executeRaw`UPDATE "PatientUserAddress" SET "archivedAt" = now() WHERE id = ${first}`;
      expect((await attempt(tx, () => insertAddress(tx, uid, { isPrimary: true }))).code, "nuevo principal").toBe("OK");
      expect(await count(tx, "PatientUserAddress", `"userId" = '${uid}'`)).toBe(4);
      // Restaurar el archivado como principal con otro principal vivo choca.
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PatientUserAddress" SET "archivedAt" = NULL WHERE id = ${first}`)).code
      ).toBe("23505");
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG4] PortalOtpChallenge
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG4] PortalOtpChallenge: claves hex de 64, intentos 0..10, vencimiento ≤ 15 min, consumir solo lo emitido", async () => {
    await inTx(db, async (tx) => {
      const bad: [string, OtpRow][] = [
        ["emailKey 63", { emailKey: hex64().slice(1) }],
        ["emailKey mayúsculas", { emailKey: hex64().toUpperCase() }],
        ["emailKey email en claro", { emailKey: "paciente@example.com".padEnd(64, "0") }],
        ["ipKey 65", { ipKey: `${hex64()}0` }],
        ["intentos -1", { attempts: -1 }],
        ["intentos 11", { attempts: 11 }],
        ["vence al crearse", { ttlSeconds: 0 }],
        ["vence en 15 min + 1 s", { ttlSeconds: 901 }],
        ["consumido sin emitir", { issued: false, consumed: true }],
      ];
      for (const [what, r] of bad) expect((await attempt(tx, () => insertOtp(tx, r))).code, what).toBe("23514");
      const ok: [string, OtpRow][] = [
        ["10 intentos", { attempts: 10 }],
        ["15 min justos", { ttlSeconds: 900 }],
        ["1 s", { ttlSeconds: 1 }],
        ["no emitido (staff, superadmin, deshabilitado)", { issued: false }],
        ["consumido", { consumed: true }],
      ];
      for (const [what, r] of ok) expect((await attempt(tx, () => insertOtp(tx, r))).code, what).toBe("OK");
      // Reemplazado/consumido antes de crearse: imposible.
      const id = await insertOtp(tx);
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PortalOtpChallenge" SET "supersededAt" = "createdAt" - interval '1 second' WHERE id = ${id}`)).code
      ).toBe("23514");
      expect((await attempt(tx, () => tx.$executeRaw`UPDATE "PortalOtpChallenge" SET "supersededAt" = now() WHERE id = ${id}`)).code).toBe("OK");
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PortalOtpChallenge" SET "consumedAt" = "createdAt" - interval '1 millisecond' WHERE id = ${id}`)).code,
        "consumido antes de crearse"
      ).toBe("23514");
      expect((await attempt(tx, () => tx.$executeRaw`UPDATE "PortalOtpChallenge" SET "consumedAt" = "createdAt" WHERE id = ${id}`)).code).toBe("OK");
    });
  });

  it("[PP-MIG4] el código nunca se guarda: no hay columna para él", async () => {
    const cols = Object.keys(await columns(db, "PortalOtpChallenge"));
    expect(cols).toHaveLength(9);
    expect(cols.filter((c) => /code|otp|token|email(?!Key)|hash/i.test(c))).toEqual([]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG5] PatientExerciseShare: CHECKs, único parcial, FK compuesta
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG5] PatientExerciseShare: CHECKs de prescripción y revocación (23514) con sus bordes", async () => {
    await inTx(db, async (tx) => {
      const base = { tenantId: A.tenantId, patientId: pA };
      const bad: [string, Partial<ShareRow>][] = [
        ["series 0", { sets: 0 }],
        ["series 21", { sets: 21 }],
        ["reps 0", { reps: 0 }],
        ["reps 201", { reps: 201 }],
        ["segundos 0", { durationSeconds: 0 }],
        ["segundos 3601", { durationSeconds: 3601 }],
        ["frecuencia vacía", { frequency: " " }],
        ["frecuencia 81", { frequency: "x".repeat(81) }],
        ["indicaciones 1001", { instructions: "x".repeat(1001) }],
        ["indicaciones en blanco", { instructions: "  " }],
      ];
      for (const [what, r] of bad) {
        const ex = await newExercise(tx);
        expect((await attempt(tx, () => insertShare(tx, { ...base, exerciseId: ex, ...r }))).code, what).toBe("23514");
      }
      const ok: [string, Partial<ShareRow>][] = [
        ["bordes bajos", { sets: 1, reps: 1, durationSeconds: 1 }],
        ["bordes altos", { sets: 20, reps: 200, durationSeconds: 3600, frequency: "x".repeat(80), instructions: "x".repeat(1000) }],
        ["sin prescripción", { sets: null, reps: null, durationSeconds: null, frequency: null, instructions: null }],
      ];
      for (const [what, r] of ok) {
        const ex = await newExercise(tx);
        expect((await attempt(tx, () => insertShare(tx, { ...base, exerciseId: ex, ...r }))).code, what).toBe("OK");
      }
      // Revocado a medias (fecha sin quién o quién sin fecha): lo frena el CHECK en el UPDATE.
      const id = await insertShare(tx, { ...base, exerciseId: await newExercise(tx) });
      expect((await attempt(tx, () => tx.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedAt" = now() WHERE id = ${id}`)).code).toBe("23514");
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedByUserId" = 'staff-user' WHERE id = ${id}`)).code
      ).toBe("23514");
      // Revocado antes de compartir → 23514; en el mismo instante, borde válido.
      expect(
        (await attempt(tx, () => tx.$executeRaw`
          UPDATE "PatientExerciseShare" SET "revokedAt" = "sharedAt" - interval '1 millisecond', "revokedByUserId" = 'staff-user' WHERE id = ${id}`)).code
      ).toBe("23514");
      expect(
        (await attempt(tx, () => tx.$executeRaw`
          UPDATE "PatientExerciseShare" SET "revokedAt" = "sharedAt", "revokedByUserId" = 'staff-user' WHERE id = ${id}`)).code
      ).toBe("OK");
    });
  });

  it("[PP-MIG5] único parcial de lo vivo: el mismo ejercicio dos veces → 23505; revocado + nuevo OK; FK compuesta → 23503", async () => {
    await inTx(db, async (tx) => {
      const ex = await newExercise(tx);
      const first = await insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: ex });
      expect((await attempt(tx, () => insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: ex }))).code).toBe("23505");
      // Otra ficha del mismo consultorio: no choca.
      expect((await attempt(tx, () => insertShare(tx, { tenantId: A.tenantId, patientId: pA2, exerciseId: ex }))).code).toBe("OK");
      await tx.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedAt" = now(), "revokedByUserId" = 'staff-user' WHERE id = ${first}`;
      expect((await attempt(tx, () => insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: ex }))).code, "re-compartir").toBe("OK");
      // Ficha de OTRO consultorio con el tenantId de A: la FK compuesta lo frena aunque el ejercicio sea global.
      expect((await attempt(tx, () => insertShare(tx, { tenantId: A.tenantId, patientId: pB, exerciseId: ex }))).code).toBe("23503");
      // Ejercicio inexistente: el guard (BEFORE INSERT) lo frena antes que la FK.
      expect((await attempt(tx, () => insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: `no-${uniqueSuffix()}` }))).code).toBe("P0001");
      // Borrar un ejercicio compartido (aunque esté revocado) → RESTRICT (D-PP-20: el historial no se pierde).
      expect((await attempt(tx, () => tx.$executeRaw`DELETE FROM "Exercise" WHERE id = ${ex}`)).code).toBe("23503");
    });
  });

  it("[PP-MIG5] un ejercicio con UN solo compartido, revocado, tampoco se borra (RESTRICT → 23503)", async () => {
    await inTx(db, async (tx) => {
      const ex = await newExercise(tx);
      const id = await insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: ex });
      await tx.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedAt" = now(), "revokedByUserId" = 'staff-user' WHERE id = ${id}`;
      expect((await attempt(tx, () => tx.$executeRaw`DELETE FROM "Exercise" WHERE id = ${ex}`)).code).toBe("23503");
      // Archivar sí (la baja del catálogo es lógica).
      expect((await attempt(tx, () => tx.$executeRaw`UPDATE "Exercise" SET "archivedAt" = now() WHERE id = ${ex}`)).code).toBe("OK");
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG6] Trigger patient_exercise_share_guard
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of ["owner", "kinesoft_app"] as const) {
    it(`[PP-MIG6] INSERT: ejercicio de otro consultorio, de otro kind, archivado o nacido revocado → P0001 (${mode})`, async () => {
      await inTx(db, async (tx) => {
        const global = await newExercise(tx);
        const own = await newExercise(tx, { tenantId: A.tenantId });
        const foreign = await newExercise(tx, { tenantId: B.tenantId });
        const manual = await newExercise(tx, { kind: "MANUAL_THERAPY" });
        const archived = await newExercise(tx, { archived: true });
        const ownArchived = await newExercise(tx, { tenantId: A.tenantId, archived: true });
        if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
        const base = { tenantId: A.tenantId, patientId: pA };
        for (const [what, ex] of [
          ["de otro consultorio", foreign],
          ["maniobra (MANUAL_THERAPY)", manual],
          ["global archivado", archived],
          ["propio archivado", ownArchived],
        ] as const) {
          const r = await attempt(tx, () => insertShare(tx, { ...base, exerciseId: ex }));
          expect(r.code, what).toBe("P0001");
          expect(r.message, what).toMatch(GUARD.exercise);
        }
        const born = await attempt(tx, () => insertShare(tx, { ...base, exerciseId: global, revokedAt: new Date(), revokedByUserId: "x" }));
        expect(born.code).toBe("P0001");
        expect(born.message).toMatch(GUARD.born);
        expect((await attempt(tx, () => insertShare(tx, { ...base, exerciseId: global }))).code, "global").toBe("OK");
        expect((await attempt(tx, () => insertShare(tx, { ...base, exerciseId: own }))).code, "propio").toBe("OK");
      });
    });

    it(`[PP-MIG6] UPDATE: identidad inmutable, revocar una sola vez y lo revocado queda congelado → P0001 (${mode})`, async () => {
      await inTx(db, async (tx) => {
        const ex = await newExercise(tx);
        const ex2 = await newExercise(tx);
        const id = await insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: ex });
        if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
        const upd = (sql: string, ...v: unknown[]) =>
          attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "PatientExerciseShare" SET ${sql} WHERE id = $1`, id, ...v));
        for (const [what, sql, v] of [
          ["paciente", `"patientId" = $2`, pA2],
          ["ejercicio", `"exerciseId" = $2`, ex2],
          ["quién compartió", `"sharedByUserId" = $2`, "otro"],
          ["cuándo compartió", `"sharedAt" = "sharedAt" - interval '1 day'`, undefined],
        ] as const) {
          const r = v === undefined ? await upd(sql) : await upd(sql, v);
          expect(r.code, what).toBe("P0001");
          expect(r.message, what).toMatch(GUARD.identity);
        }
        if (mode === "owner") {
          // El consultorio también es identidad (como app, la policy ya lo impide antes de llegar al trigger).
          const r = await upd(`"tenantId" = $2`, B.tenantId);
          expect(r.code).toBe("P0001");
        }
        // La prescripción de uno vivo se puede corregir.
        expect((await upd(`sets = 4, reps = 10, "updatedAt" = now()`)).code, "prescripción").toBe("OK");
        expect((await upd(`"revokedAt" = now(), "revokedByUserId" = 'staff-user', "updatedAt" = now()`)).code, "revocar").toBe("OK");
        for (const [what, sql] of [
          ["revocar otra vez", `"revokedAt" = now() + interval '1 minute', "updatedAt" = now()`],
          ["cambiar quién revocó", `"revokedByUserId" = 'otro'`],
          ["des-revocar", `"revokedAt" = NULL, "revokedByUserId" = NULL`],
          ["tocar la prescripción", `sets = 5`],
          ["mover updatedAt", `"updatedAt" = now() + interval '1 minute'`],
        ] as const) {
          const r = await upd(sql);
          expect(r.code, what).toBe("P0001");
          expect(r.message, what).toMatch(GUARD.revoked);
        }
      });
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG7] PortalLinkRequest
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG7] PortalLinkRequest: estado y decisión coherentes (23514)", async () => {
    await inTx(db, async (tx) => {
      const base = { tenantId: A.tenantId, patientId: pA };
      const bad: [string, Partial<LinkRow>][] = [
        ["estado inventado", { status: "APPROVED", decided: true, decidedBy: A.userId }],
        ["minúscula", { status: "pending" }],
        ["pendiente con fecha", { decided: true }],
        ["pendiente con quién", { decidedBy: A.userId }],
        ["vinculado sin fecha", { status: "LINKED" }],
        ["descartado sin fecha", { status: "DISMISSED", decidedBy: A.userId }],
      ];
      for (const [what, r] of bad) {
        const uid = await newUser(tx);
        expect((await attempt(tx, () => insertLink(tx, { ...base, userId: uid, ...r }))).code, what).toBe("23514");
      }
      for (const [what, r] of [
        ["pendiente", {}],
        ["vinculado por el staff", { status: "LINKED", decided: true, decidedBy: A.userId }],
        ["descartado por el sistema", { status: "DISMISSED", decided: true }],
      ] as [string, Partial<LinkRow>][]) {
        const uid = await newUser(tx);
        expect((await attempt(tx, () => insertLink(tx, { ...base, userId: uid, ...r }))).code, what).toBe("OK");
      }
      // Decidido antes de pedirse → 23514; en el mismo instante, borde válido.
      const id = await insertLink(tx, { ...base, userId: await newUser(tx) });
      expect(
        (await attempt(tx, () => tx.$executeRaw`
          UPDATE "PortalLinkRequest" SET status = 'LINKED', "decidedAt" = "createdAt" - interval '1 millisecond' WHERE id = ${id}`)).code
      ).toBe("23514");
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PortalLinkRequest" SET status = 'LINKED', "decidedAt" = "createdAt" WHERE id = ${id}`)).code
      ).toBe("OK");
    });
  });

  it("[PP-MIG7] un solo PENDING por (consultorio, ficha, cuenta); decidido + nuevo OK; FK compuesta → 23503", async () => {
    await inTx(db, async (tx) => {
      const uid = await newUser(tx);
      const first = await insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid });
      expect((await attempt(tx, () => insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid }))).code).toBe("23505");
      // Otra ficha u otra cuenta: no chocan.
      expect((await attempt(tx, () => insertLink(tx, { tenantId: A.tenantId, patientId: pA2, userId: uid }))).code).toBe("OK");
      expect((await attempt(tx, async () => insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: await newUser(tx) }))).code).toBe("OK");
      await tx.$executeRaw`UPDATE "PortalLinkRequest" SET status = 'DISMISSED', "decidedAt" = now(), "decidedByUserId" = ${A.userId} WHERE id = ${first}`;
      expect((await attempt(tx, () => insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid }))).code, "nuevo pedido").toBe("OK");
      // Ficha de B con el tenantId de A.
      expect((await attempt(tx, () => insertLink(tx, { tenantId: A.tenantId, patientId: pB, userId: uid }))).code).toBe("23503");
      // bookingId es un rastro sin FK (no bloquea borrar el turno; Booking es la tabla caliente).
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PortalLinkRequest" SET "bookingId" = 'turno-que-no-existe' WHERE id = ${first}`)).code
      ).toBe("OK");
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG8] Aislamiento por tenant (kinesoft_app)
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG8] PatientExerciseShare y PortalLinkRequest: kinesoft_app ve solo su consultorio, no toca otro y sin GUC no ve nada", async () => {
    await inTx(db, async (tx) => {
      const ex = await newExercise(tx);
      const uid = await newUser(tx);
      const sA = await insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: ex });
      const sB = await insertShare(tx, { tenantId: B.tenantId, patientId: pB, exerciseId: ex });
      const lA = await insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid });
      const lB = await insertLink(tx, { tenantId: B.tenantId, patientId: pB, userId: uid });
      await asApp(tx, A.tenantId);
      const [{ u }] = await tx.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
      expect(u).toBe("kinesoft_app");
      expect(await tx.$queryRaw`SELECT id FROM "PatientExerciseShare" WHERE id IN (${sA}, ${sB})`).toEqual([{ id: sA }]);
      expect(await tx.$queryRaw`SELECT id FROM "PortalLinkRequest" WHERE id IN (${lA}, ${lB})`).toEqual([{ id: lA }]);
      expect(await tx.$executeRaw`UPDATE "PatientExerciseShare" SET sets = 9 WHERE id = ${sB}`).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM "PatientExerciseShare" WHERE id = ${sB}`).toBe(0);
      expect(await tx.$executeRaw`UPDATE "PortalLinkRequest" SET status = 'DISMISSED', "decidedAt" = now() WHERE id = ${lB}`).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM "PortalLinkRequest" WHERE id = ${lB}`).toBe(0);
      expect((await attempt(tx, () => insertShare(tx, { tenantId: B.tenantId, patientId: pB, exerciseId: ex }))).code).toBe("42501");
      expect((await attempt(tx, async () => insertLink(tx, { tenantId: B.tenantId, patientId: pB, userId: A.userId }))).code).toBe("42501");
      // Mutar la fila propia hacia otro consultorio: la WITH CHECK lo frena antes que el trigger.
      expect(
        (await attempt(tx, () => tx.$executeRaw`UPDATE "PortalLinkRequest" SET "tenantId" = ${B.tenantId} WHERE id = ${lA}`)).code
      ).toBe("42501");
      for (const guc of [B.tenantId, ""]) {
        await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${guc}, true)`;
        expect(await tx.$queryRaw`SELECT id FROM "PatientExerciseShare" WHERE id = ${sA}`).toEqual([]);
        expect(await tx.$queryRaw`SELECT id FROM "PortalLinkRequest" WHERE id = ${lA}`).toEqual([]);
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG9] SERVICE_ONLY
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG9] kinesoft_app no ve ni escribe las 3 SERVICE_ONLY con ningún GUC (ni las filas de su propio usuario)", async () => {
    await inTx(db, async (tx) => {
      await insertProfile(tx, A.userId);
      const addr = await insertAddress(tx, A.userId, { isPrimary: true });
      const otp = await insertOtp(tx);
      await asApp(tx, A.tenantId);
      for (const guc of [A.tenantId, B.tenantId, ""]) {
        await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${guc}, true)`;
        for (const t of SERVICE_ONLY) expect(await count(tx, t), `${t} GUC=${guc || "∅"}`).toBe(0);
      }
      expect((await attempt(tx, async () => insertProfile(tx, B.userId))).code).toBe("42501");
      expect((await attempt(tx, () => insertAddress(tx, A.userId))).code).toBe("42501");
      expect((await attempt(tx, () => insertOtp(tx))).code).toBe("42501");
      expect(await tx.$executeRaw`UPDATE "PatientUserProfile" SET phone = '111111' WHERE "userId" = ${A.userId}`).toBe(0);
      expect(await tx.$executeRaw`UPDATE "PatientUserAddress" SET "isPrimary" = false WHERE id = ${addr}`).toBe(0);
      expect(await tx.$executeRaw`UPDATE "PortalOtpChallenge" SET attempts = attempts + 1 WHERE id = ${otp}`).toBe(0);
      expect(await tx.$executeRaw`DELETE FROM "PortalOtpChallenge" WHERE id = ${otp}`).toBe(0);
    });
  });

  it("[PP-MIG9] kinesoft_service (canal de prismaService, BYPASSRLS) lee y escribe las 3 SERVICE_ONLY", async () => {
    await inTx(db, async (tx) => {
      await asService(tx);
      const [{ u }] = await tx.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
      expect(u).toBe("kinesoft_service");
      const uid = await newUser(tx);
      await insertProfile(tx, uid);
      const addr = await insertAddress(tx, uid, { isPrimary: true });
      const otp = await insertOtp(tx);
      expect(await count(tx, "PatientUserProfile", `"userId" = '${uid}'`)).toBe(1);
      expect(await tx.$executeRaw`UPDATE "PatientUserAddress" SET "archivedAt" = now() WHERE id = ${addr}`).toBe(1);
      // El contador del OTP (C-PP2): UPDATE … attempts < 5 … RETURNING.
      const r = await tx.$queryRaw<{ attempts: number }[]>`
        UPDATE "PortalOtpChallenge" SET attempts = attempts + 1
         WHERE id = ${otp} AND attempts < 5 AND "expiresAt" > now() RETURNING attempts`;
      expect(r).toEqual([{ attempts: 1 }]);
      // Las dos por tenant también (el portal crea el pedido de vínculo por el canal service).
      const lr = await insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid });
      expect(await count(tx, "PortalLinkRequest", `id = '${lr}'`)).toBe(1);
    });
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG10] Tenant / Patient / Booking
  // ═══════════════════════════════════════════════════════════════════
  it("[PP-MIG10] Tenant: plazos 0..20160 y hora del aviso 6..11 (NULL = apagado)", async () => {
    await inTx(db, async (tx) => {
      const set = (sql: string) => attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "Tenant" SET ${sql} WHERE id = $1`, A.tenantId));
      for (const sql of [
        `"portalCancelMinMinutes" = -1`,
        `"portalCancelMinMinutes" = 20161`,
        `"portalRescheduleMinMinutes" = -1`,
        `"portalRescheduleMinMinutes" = 20161`,
        `"patientDayReminderHour" = 5`,
        `"patientDayReminderHour" = 12`,
      ]) {
        expect((await set(sql)).code, sql).toBe("23514");
      }
      for (const sql of [
        `"portalCancelMinMinutes" = 0, "portalRescheduleMinMinutes" = 20160, "patientDayReminderHour" = 6`,
        `"portalCancelMinMinutes" = 20160, "portalRescheduleMinMinutes" = 0, "patientDayReminderHour" = 11`,
        `"portalCancelMinMinutes" = NULL, "portalRescheduleMinMinutes" = NULL, "patientDayReminderHour" = NULL`,
      ]) {
        expect((await set(sql)).code, sql).toBe("OK");
      }
    });
  });

  it("[PP-MIG10] Patient: domicilio todo NULL o completo, con los rangos del de la cuenta", async () => {
    await inTx(db, async (tx) => {
      const set = (sql: string) => attempt(tx, () => tx.$executeRawUnsafe(`UPDATE "Patient" SET ${sql} WHERE id = $1`, pA));
      const full = `"addressLine" = 'Av. Corrientes 1234', "addressCity" = 'CABA', "addressProvinceCode" = 'C', "addressUpdatedAt" = now()`;
      for (const [what, sql] of [
        ["solo la línea", `"addressLine" = 'Av. Corrientes 1234'`],
        ["sin fecha", `"addressLine" = 'Av. Corrientes 1234', "addressCity" = 'CABA', "addressProvinceCode" = 'C'`],
        ["sin ciudad", `"addressLine" = 'Av. Corrientes 1234', "addressProvinceCode" = 'C', "addressUpdatedAt" = now()`],
        ["sin provincia", `"addressLine" = 'Av. Corrientes 1234', "addressCity" = 'CABA', "addressUpdatedAt" = now()`],
        ["solo la unidad", `"addressUnit" = '3B'`],
        ["solo el CP", `"addressPostalCode" = 'C1043'`],
        ["solo la fecha", `"addressUpdatedAt" = now()`],
        ["provincia inválida", `${full.replace(`'C'`, `'AR-C'`)}`],
        ["línea corta", `${full.replace(`'Av. Corrientes 1234'`, `'ab'`)}`],
        ["ciudad 81", `${full.replace(`'CABA'`, `'${"x".repeat(81)}'`)}`],
        ["unidad vacía", `${full}, "addressUnit" = ' '`],
        ["CP inválido", `${full}, "addressPostalCode" = 'C-1043'`],
      ] as const) {
        expect((await set(sql)).code, what).toBe("23514");
      }
      expect((await set(full)).code, "completo mínimo").toBe("OK");
      expect((await set(`${full}, "addressUnit" = '3B', "addressPostalCode" = 'C1043AAB'`)).code, "completo").toBe("OK");
      expect(
        (await set(`"addressLine" = NULL, "addressUnit" = NULL, "addressCity" = NULL, "addressProvinceCode" = NULL, "addressPostalCode" = NULL, "addressUpdatedAt" = NULL`)).code,
        "borrar el domicilio"
      ).toBe("OK");
      expect((await set(`"selfCreatedAt" = now()`)).code, "creada online").toBe("OK");
    });
  });

  for (const mode of ["owner", "kinesoft_app"] as const) {
    it(`[PP-MIG10] el código VIEJO: INSERT/UPDATE sin las columnas nuevas las deja en NULL (${mode})`, async () => {
      await inTx(db, async (tx) => {
        if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
        const pid = `ppm-pat-${uniqueSuffix()}`;
        await tx.$executeRaw`
          INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", "updatedAt")
          VALUES (${pid}, ${A.tenantId}, 'Vieja', 'Ficha', ${`DNI-${pid}`}, now())`;
        const bid = `ppm-bk-${uniqueSuffix()}`;
        await tx.$executeRaw`
          INSERT INTO "Booking" (id, "tenantId", "patientId", "practitionerId", "serviceId", "scheduledFor", "durationMin",
                                 "idempotencyKey", "updatedAt")
          VALUES (${bid}, ${A.tenantId}, ${pid}, ${A.practitionerId}, ${A.serviceId}, now() + interval '2 days', 45, ${bid}, now())`;
        await tx.$executeRaw`UPDATE "Booking" SET status = 'CONFIRMED', "updatedAt" = now() WHERE id = ${bid}`;
        await tx.$executeRaw`UPDATE "Patient" SET notes = 'editada por el código viejo', "updatedAt" = now() WHERE id = ${pid}`;
        await tx.$executeRaw`UPDATE "Tenant" SET name = name WHERE id = ${A.tenantId}`;
        expect(
          await tx.$queryRaw`
            SELECT "selfCreatedAt", "addressLine", "addressUnit", "addressCity", "addressProvinceCode", "addressPostalCode",
                   "addressUpdatedAt" FROM "Patient" WHERE id = ${pid}`
        ).toEqual([
          { selfCreatedAt: null, addressLine: null, addressUnit: null, addressCity: null, addressProvinceCode: null, addressPostalCode: null, addressUpdatedAt: null },
        ]);
        expect(
          await tx.$queryRaw`SELECT "patientDayReminderSentAt", "patientReminder24hSentAt", status::text FROM "Booking" WHERE id = ${bid}`
        ).toEqual([{ patientDayReminderSentAt: null, patientReminder24hSentAt: null, status: "CONFIRMED" }]);
        if (mode === "owner") {
          expect(
            await tx.$queryRaw`
              SELECT "portalCancelMinMinutes", "portalRescheduleMinMinutes", "patientDayReminderHour" FROM "Tenant" WHERE id = ${A.tenantId}`
          ).toEqual([{ portalCancelMinMinutes: null, portalRescheduleMinMinutes: null, patientDayReminderHour: null }]);
        }
        // Los marcadores del recordatorio aceptan una fecha y vuelven a NULL (los escribe el cron, idempotencia de G2).
        await tx.$executeRaw`UPDATE "Booking" SET "patientDayReminderSentAt" = now(), "patientReminder24hSentAt" = now() WHERE id = ${bid}`;
        await tx.$executeRaw`UPDATE "Booking" SET "patientDayReminderSentAt" = NULL WHERE id = ${bid}`;
      });
    });
  }

  it("[PP-MIG10] las filas que ya existían quedan con las columnas nuevas en NULL", async () => {
    // Las fichas y el consultorio de este archivo se crearon con el cliente (lo que hace hoy el código) y nadie
    // escribe todavía las columnas nuevas: siguen en NULL fuera de las txs de los tests de arriba (que hicieron ROLLBACK).
    expect(
      await db.$queryRaw`
        SELECT count(*)::int AS n FROM "Patient" WHERE id IN (${pA}, ${pA2}, ${pB})
           AND "selfCreatedAt" IS NULL AND "addressLine" IS NULL AND "addressUpdatedAt" IS NULL`
    ).toEqual([{ n: 3 }]);
    expect(
      await db.$queryRaw`
        SELECT count(*)::int AS n FROM "Tenant" WHERE id IN (${A.tenantId}, ${B.tenantId})
           AND "portalCancelMinMinutes" IS NULL AND "portalRescheduleMinMinutes" IS NULL AND "patientDayReminderHour" IS NULL`
    ).toEqual([{ n: 2 }]);
  });

  // ═══════════════════════════════════════════════════════════════════
  // [PP-MIG12] D-PP-20: sin borrado duro salvo cascadas
  // ═══════════════════════════════════════════════════════════════════
  for (const mode of ["owner", "kinesoft_app", "kinesoft_service"] as const) {
    it(`[PP-MIG12] DELETE directo → P0001 en las 4 tablas; PortalOtpChallenge se puede purgar (${mode})`, async () => {
      await inTx(db, async (tx) => {
        const uid = await newUser(tx);
        await insertProfile(tx, uid);
        const addr = await insertAddress(tx, uid, { isPrimary: true });
        const share = await insertShare(tx, { tenantId: A.tenantId, patientId: pA, exerciseId: await newExercise(tx) });
        const link = await insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid });
        const otp = await insertOtp(tx);
        if (mode === "kinesoft_app") await asApp(tx, A.tenantId);
        if (mode === "kinesoft_service") await asService(tx);
        const del = (table: string, col: string, id: string) =>
          attempt(tx, () => tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "${col}" = $1`, id));
        // La app no ve las SERVICE_ONLY (RLS: 0 filas, el trigger ni corre); las 2 por tenant sí las ve y las frena el trigger.
        const cases: [string, string, string, boolean][] = [
          ["PatientUserProfile", "userId", uid, mode !== "kinesoft_app"],
          ["PatientUserAddress", "id", addr, mode !== "kinesoft_app"],
          ["PatientExerciseShare", "id", share, true],
          ["PortalLinkRequest", "id", link, true],
        ];
        for (const [table, col, id, visible] of cases) {
          const r = await del(table, col, id);
          if (visible) {
            expect(r.code, table).toBe("P0001");
            expect(r.message, table).toMatch(GUARD.noDelete);
            expect(r.message, table).toContain(table);
          } else {
            expect(r.code, table).toBe("OK");
          }
        }
        if (mode !== "kinesoft_app") {
          // Purga del OTP (cron): permitida.
          expect(await tx.$executeRaw`DELETE FROM "PortalOtpChallenge" WHERE id = ${otp}`).toBe(1);
        }
        // Nada se borró.
        await tx.$executeRawUnsafe(`RESET ROLE`);
        for (const [table, col, id] of cases) expect(await count(tx, table, `"${col}" = '${id}'`), table).toBe(1);
      });
    });
  }

  it("[PP-MIG12] borrar la ficha cascadea sus compartidos y pedidos; borrar la cuenta cascadea perfil, domicilios y pedidos", async () => {
    await inTx(db, async (tx) => {
      const pid = `ppm-pat-${uniqueSuffix()}`;
      await tx.$executeRaw`
        INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", "updatedAt")
        VALUES (${pid}, ${A.tenantId}, 'Para', 'Borrar', ${`DNI-${pid}`}, now())`;
      const uid = await newUser(tx);
      const share = await insertShare(tx, { tenantId: A.tenantId, patientId: pid, exerciseId: await newExercise(tx) });
      await tx.$executeRaw`UPDATE "PatientExerciseShare" SET "revokedAt" = now(), "revokedByUserId" = 'staff-user' WHERE id = ${share}`;
      const link = await insertLink(tx, { tenantId: A.tenantId, patientId: pid, userId: uid });
      expect((await attempt(tx, () => tx.$executeRaw`DELETE FROM "Patient" WHERE id = ${pid}`)).code).toBe("OK");
      expect(await count(tx, "PatientExerciseShare", `id = '${share}'`)).toBe(0);
      expect(await count(tx, "PortalLinkRequest", `id = '${link}'`)).toBe(0);

      const uid2 = await newUser(tx);
      await insertProfile(tx, uid2);
      await insertAddress(tx, uid2, { isPrimary: true });
      await insertAddress(tx, uid2, { archivedAt: new Date() });
      const link2 = await insertLink(tx, { tenantId: A.tenantId, patientId: pA, userId: uid2 });
      expect((await attempt(tx, () => tx.$executeRaw`DELETE FROM "UserProfile" WHERE id = ${uid2}`)).code).toBe("OK");
      expect(await count(tx, "PatientUserProfile", `"userId" = '${uid2}'`)).toBe(0);
      expect(await count(tx, "PatientUserAddress", `"userId" = '${uid2}'`)).toBe(0);
      expect(await count(tx, "PortalLinkRequest", `id = '${link2}'`)).toBe(0);
    });
  });
});

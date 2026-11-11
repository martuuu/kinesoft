/**
 * PP-K-ACC (W1) · paridad zod ↔ CHECK de M27 contra la BASE real (no contra un espejo).
 *
 * El unit `tests/unit/pp-k-acc-profile.test.ts` compara con un espejo en JS del CHECK; este prueba lo que importa:
 * todo valor de borde que los schemas ACEPTAN se escribe en las tablas reales sin 23514 (ni 22021 por un NUL). Cada
 * intento va en un SAVEPOINT (`attempt`) dentro de txs que terminan en ROLLBACK (`inTx`): no queda ninguna fila.
 *
 * Roles (como escriben ACC y XS en prod): perfil y domicilios por `kinesoft_service` (SERVICE_ONLY); compartidos y
 * domicilio de la ficha por `kinesoft_app` con el GUC del consultorio. Corre igual en `test:integration`, `:owner` y
 * `:service` (la conexión es `ownerClient()` y el rol se baja con `SET LOCAL ROLE`).
 *
 *   [PP-KACC16] PatientUserProfile: perfil y datos de facturación aceptados por zod → 0 rechazos.
 *   [PP-KACC17] PatientUserAddress: domicilios aceptados por zod → 0 rechazos.
 *   [PP-KACC18] Patient.address* vía `patientAddressColumns` (pedido aprobado) → 0 rechazos; null limpia todo.
 *   [PP-KACC19] PatientExerciseShare: prescripciones aceptadas por zod → 0 rechazos.
 */
import { type Prisma, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asApp, attempt, inTx } from "@/tests/helpers/migration-sql";
import {
  addPatient,
  createEphemeralTenant,
  ownerClient,
  sweepOrphanTestTenants,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import {
  AddressFields,
  BILLING_TAX_CONDITIONS,
  BillingDataInput,
  MyProfileInput,
} from "@/lib/patient-user-profile-types";
import { PortalPendingChanges, patientAddressColumns } from "@/lib/portal-pending-changes";
import { ExerciseSharePrescription } from "@/lib/exercise-share-types";

const RUN = process.env.INTEGRATION === "1";
type Tx = Prisma.TransactionClient;

const a = (n: number) => "a".repeat(n);
const astral = (n: number) => "𝒜".repeat(n);
/** Bordes de texto: blancos, tabs, NBSP, emoji (2 unidades UTF-16 = 1 char_length), NUL, saltos, topes ±1. */
const TEXTS = [
  "", " ", "\t", " \t a \t ", " x ", "ab", "abc", " abc ", astral(2), astral(3), "a\u0000b", "a\nb",
  a(6), a(30), a(31), a(40), a(41), a(80), a(81), a(120), a(121), a(200), a(201), a(1000), a(1001),
  astral(40), astral(80), astral(120), astral(200), astral(1000), ` ${a(120)} `,
];

function accepted<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }, inputs: unknown[]): T[] {
  const out: T[] = [];
  for (const i of inputs) {
    const r = schema.safeParse(i);
    if (r.success) out.push(r.data);
  }
  return out;
}

async function asService(tx: Tx) {
  await tx.$executeRawUnsafe(`SET LOCAL ROLE kinesoft_service`);
}

describe.skipIf(!RUN)("PP-K-ACC · paridad con los CHECK de M27 (base real)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let pA: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    A = await createEphemeralTenant(db);
    pA = await addPatient(db, A);
  });
  afterAll(async () => {
    await A?.cleanup();
    await db.$disconnect();
  });

  it("[PP-KACC16] perfil y facturación: lo que zod acepta, la base lo guarda", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
    const base = { firstName: "Ana", lastName: "Pérez", documentId: "30123456", phone: "1144445555", dateOfBirth: "1990-05-01" };
    const profileInputs: unknown[] = [];
    for (const t of TEXTS) profileInputs.push({ ...base, firstName: t }, { ...base, lastName: t }, { ...base, phone: t });
    for (const d of ["1234", "34.567.890", "AB-1234", a(20), "30 123 456"]) profileInputs.push({ ...base, documentId: d });
    for (const d of ["1900-01-01", "2026-11-11", "1992-02-29", ""]) profileInputs.push({ ...base, dateOfBirth: d });
    const profiles = accepted(MyProfileInput, profileInputs);
    vi.useRealTimers();

    const billingInputs: unknown[] = [];
    for (const kind of ["CUIT", "DNI"]) {
      for (const cond of BILLING_TAX_CONDITIONS) {
        for (const id of ["20-12345678-6", "27345678900", "1234567", "34.567.890"]) {
          for (const name of [a(1), a(120), astral(120), " x ", a(121)]) {
            billingInputs.push({ billingTaxIdKind: kind, billingTaxCondition: cond, billingTaxId: id, billingName: name });
          }
        }
      }
    }
    const billings = accepted(BillingDataInput, billingInputs);
    expect(profiles.length).toBeGreaterThan(30);
    expect(billings.length).toBeGreaterThan(20);

    const failures = await inTx(db, async (tx) => {
      const userId = `test-user-kacc-${uniqueSuffix()}`;
      await tx.$executeRaw`INSERT INTO "UserProfile" (id, email) VALUES (${userId}, ${`${userId}@test.local`})`;
      await asService(tx);
      const bad: string[] = [];
      const upsert = (p: Record<string, unknown>) =>
        tx.$executeRawUnsafe(
          `INSERT INTO "PatientUserProfile" ("userId", "firstName", "lastName", "documentId", "dateOfBirth", phone,
             "billingName", "billingTaxId", "billingTaxCondition", "updatedAt")
           VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, now())
           ON CONFLICT ("userId") DO UPDATE SET "firstName" = EXCLUDED."firstName", "lastName" = EXCLUDED."lastName",
             "documentId" = EXCLUDED."documentId", "dateOfBirth" = EXCLUDED."dateOfBirth", phone = EXCLUDED.phone,
             "billingName" = EXCLUDED."billingName", "billingTaxId" = EXCLUDED."billingTaxId",
             "billingTaxCondition" = EXCLUDED."billingTaxCondition", "updatedAt" = now()`,
          userId,
          p.firstName ?? null,
          p.lastName ?? null,
          p.documentId ?? null,
          p.dateOfBirth ?? null,
          p.phone ?? null,
          p.billingName ?? null,
          p.billingTaxId ?? null,
          p.billingTaxCondition ?? null
        );
      for (const p of profiles) {
        const r = await attempt(tx, () => upsert(p));
        if (r.code !== "OK") bad.push(`${r.code} ${JSON.stringify(p).slice(0, 120)}`);
      }
      for (const b of billings) {
        const r = await attempt(tx, () => upsert({ ...base, ...b }));
        if (r.code !== "OK") bad.push(`${r.code} ${JSON.stringify(b).slice(0, 120)}`);
      }
      return bad;
    });
    expect(failures).toEqual([]);
  });

  it("[PP-KACC17] domicilios de la cuenta: lo que zod acepta, la base lo guarda", async () => {
    const base = { line: "Thames 1520", city: "Palermo", provinceCode: "C" };
    const inputs: unknown[] = [];
    for (const t of TEXTS) for (const k of ["line", "unit", "city", "label", "notes"]) inputs.push({ ...base, [k]: t });
    for (const cp of ["C1414", "c1414", " 1414 ", "C1414ABC", ""]) inputs.push({ ...base, postalCode: cp });
    for (const p of ["C", "B", "T", "V", "Z"]) inputs.push({ ...base, provinceCode: p });
    const rows = accepted(AddressFields, inputs);
    expect(rows.length).toBeGreaterThan(40);

    const failures = await inTx(db, async (tx) => {
      const userId = `test-user-kacc-${uniqueSuffix()}`;
      await tx.$executeRaw`INSERT INTO "UserProfile" (id, email) VALUES (${userId}, ${`${userId}@test.local`})`;
      await asService(tx);
      const bad: string[] = [];
      for (const r of rows) {
        const res = await attempt(tx, () =>
          tx.$executeRawUnsafe(
            `INSERT INTO "PatientUserAddress" (id, "userId", label, line, unit, city, "provinceCode", "postalCode", notes,
               "isPrimary", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, now())`,
            `kacc-addr-${uniqueSuffix()}`,
            userId,
            r.label,
            r.line,
            r.unit,
            r.city,
            r.provinceCode,
            r.postalCode,
            r.notes
          )
        );
        if (res.code !== "OK") bad.push(`${res.code} ${JSON.stringify(r).slice(0, 120)}`);
      }
      return bad;
    });
    expect(failures).toEqual([]);
  });

  it("[PP-KACC18] domicilio de la ficha desde un pedido aprobado: 6 columnas juntas, sin 23514", async () => {
    const base = { line: "Thames 1520", city: "Palermo", provinceCode: "C" };
    const inputs: unknown[] = [{ address: null }];
    for (const t of TEXTS) for (const k of ["line", "unit", "city"]) inputs.push({ address: { ...base, [k]: t } });
    for (const cp of ["C1414", "c1414", ""]) inputs.push({ address: { ...base, postalCode: cp } });
    const changes = accepted(PortalPendingChanges, inputs);
    expect(changes.length).toBeGreaterThan(15);

    const failures = await inTx(db, async (tx) => {
      await asApp(tx, A.tenantId);
      const bad: string[] = [];
      for (const c of changes) {
        const cols = patientAddressColumns(c.address ?? null, new Date());
        const res = await attempt(tx, () =>
          tx.$executeRaw`UPDATE "Patient" SET "addressLine" = ${cols.addressLine}, "addressUnit" = ${cols.addressUnit},
            "addressCity" = ${cols.addressCity}, "addressProvinceCode" = ${cols.addressProvinceCode},
            "addressPostalCode" = ${cols.addressPostalCode}, "addressUpdatedAt" = ${cols.addressUpdatedAt}
            WHERE id = ${pA} AND "tenantId" = ${A.tenantId}`
        );
        if (res.code !== "OK") bad.push(`${res.code} ${JSON.stringify(c).slice(0, 120)}`);
      }
      return bad;
    });
    expect(failures).toEqual([]);
  });

  it("[PP-KACC19] prescripción de un compartido: lo que zod acepta, la base lo guarda", async () => {
    const inputs: unknown[] = [{}];
    for (const n of [0, 1, 20, 21, 200, 201, 3600, 3601, "12", "", 2.5]) {
      for (const k of ["sets", "reps", "durationSeconds"]) inputs.push({ [k]: n });
    }
    for (const t of TEXTS) for (const k of ["frequency", "instructions"]) inputs.push({ [k]: t });
    inputs.push({ instructions: "Paso 1\nPaso 2\n\tdespacio" });
    const rows = accepted(ExerciseSharePrescription, inputs);
    expect(rows.length).toBeGreaterThan(25);

    const failures = await inTx(db, async (tx) => {
      const exerciseId = `kacc-ex-${uniqueSuffix()}`;
      await tx.$executeRawUnsafe(
        `INSERT INTO "Exercise" (id, slug, name, kind, "tenantId") VALUES ($1, $1, 'Ejercicio PP-K-ACC', 'EXERCISE', $2)`,
        exerciseId,
        A.tenantId
      );
      await asApp(tx, A.tenantId);
      const bad: string[] = [];
      for (const p of rows) {
        // Un vivo por (ficha, ejercicio): el primero inserta y los demás corrigen la prescripción (el CHECK aplica igual).
        const res = await attempt(tx, () =>
          tx.$executeRawUnsafe(
            `INSERT INTO "PatientExerciseShare" (id, "tenantId", "patientId", "exerciseId", sets, reps, "durationSeconds",
               frequency, instructions, "sharedByUserId", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'staff-user', now())
             ON CONFLICT ("tenantId", "patientId", "exerciseId") WHERE "revokedAt" IS NULL
             DO UPDATE SET sets = EXCLUDED.sets, reps = EXCLUDED.reps, "durationSeconds" = EXCLUDED."durationSeconds",
               frequency = EXCLUDED.frequency, instructions = EXCLUDED.instructions, "updatedAt" = now()`,
            `kacc-xs-${uniqueSuffix()}`,
            A.tenantId,
            pA,
            exerciseId,
            p.sets,
            p.reps,
            p.durationSeconds,
            p.frequency,
            p.instructions
          )
        );
        if (res.code !== "OK") bad.push(`${res.code} ${JSON.stringify(p).slice(0, 120)}`);
      }
      return bad;
    });
    expect(failures).toEqual([]);
  });
});

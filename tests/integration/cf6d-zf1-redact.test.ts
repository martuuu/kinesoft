/**
 * CF6d · ZF1 (fixer de server del cierre Z) · ZA-1 y W2-REV-4: los errores de Prisma sobre `Patient` no llevan la fila
 * (ni la «Nota del consultorio») a los logs ni a Sentry.
 *
 *   [CF6D-ZF1-3] Errores REALES de la base (Docker): un UPDATE tipado y uno raw que violan un CHECK de `Patient` (23514,
 *                «Failing row contains (…)» con la fila entera, la nota con saltos de línea reales en el raw) y un 23505 raw
 *                del único `Patient_tenantId_documentIdNorm_key` («Key (…)=(…, <DNI>)»). Lo que sale por el logger
 *                (`redact(serializeError(e))`) y por el `beforeSend` de Sentry (`redact(e)`, `redact(meta)`) no trae nombre,
 *                teléfono, DNI, la HC congelada ni la nota; sí el código y el constraint. Nació rojo (sin las reglas de
 *                `lib/redact.ts` y con el `stack` que repetía el mensaje en `lib/error-report.ts`).
 *   [CF6D-ZF1-4] W2-REV-4 (decidido: «el reportError del commit loguea solo name y code»): un tramo de «Confirmar
 *                importación» que falla con un error que lleva la fila deja en el logger solo `name` y `code`, sin
 *                `message` ni `stack`. Se mockea solo el núcleo de la tx (`commitPatientImportChunkInTx`) para que tire; la
 *                action (`commitPatientImportChunk`) es la real, con `getActor` real. Nació rojo (`reportError` serializaba
 *                el `message`).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";

const boom = vi.hoisted(() => ({
  error: null as Error | null,
}));

vi.mock("@/lib/patient-import-commit-internal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/patient-import-commit-internal")>();
  return {
    ...actual,
    commitPatientImportChunkInTx: async (...args: Parameters<typeof actual.commitPatientImportChunkInTx>) => {
      if (boom.error) throw boom.error;
      return actual.commitPatientImportChunkInTx(...args);
    },
  };
});

import type { PrismaClient } from "@prisma/client";
import { redact } from "@/lib/redact";
import { serializeError } from "@/lib/error-report";
import { logger } from "@/lib/logger";
import { commitPatientImportChunk } from "@/lib/patient-import-commit";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  deleteTenantDeep,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

const RUN = process.env.INTEGRATION === "1";
const NOTE_SENTINEL = "CENTINELA-ZF1-NOTA";
const HC_SENTINEL = "HCZF1VIEJA";
const FIRST = "SofiaZetaefe";
const LAST = "LinaresZetaefe";
const PHONE = "+5493415557788";
const DNI = "33245117";

function expectClean(s: string, label: string) {
  for (const p of [NOTE_SENTINEL, HC_SENTINEL, FIRST, LAST, PHONE.slice(1), DNI, "segunda linea"]) expect(s, `${label}: ${p}`).not.toContain(p);
}

describe.skipIf(!RUN)("[CF6D-ZF1] errores de Prisma sobre Patient sin la fila en logs ni en Sentry (ZA-1, W2-REV-4)", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let patientId: string;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    patientId = await addPatient(db, A, {
      firstName: FIRST,
      lastName: LAST,
      phone: PHONE,
      documentId: DNI,
      notes: `${HC_SENTINEL}\nsegunda linea de la HC`,
    });
    await db.patient.update({
      where: { id: patientId },
      data: { officeNote: `Nota ${NOTE_SENTINEL}\nsegunda linea de la nota`, officeNoteUpdatedAt: new Date(), officeNoteUpdatedByUserId: A.userId },
    });
  });

  afterAll(async () => {
    boom.error = null;
    asAnonymous();
    if (A) await deleteTenantDeep(db, A.tenantId);
    await db?.$disconnect();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    boom.error = null;
  });

  async function caught(p: Promise<unknown>): Promise<Error & { code?: string; meta?: Record<string, unknown> }> {
    try {
      await p;
    } catch (e) {
      return e as Error & { code?: string; meta?: Record<string, unknown> };
    }
    throw new Error("se esperaba un error de la base");
  }

  it("[CF6D-ZF1-3] 23514 tipado y raw, y 23505 raw: lo que va al logger y a Sentry no trae la fila ni el DNI", async () => {
    // (a) Tipado: un CHECK de Patient (`Patient_other_contacts_check`, más de 5 teléfonos).
    const typed = await caught(db.patient.update({ where: { id: patientId }, data: { otherPhones: ["1", "2", "3", "4", "5", "6"] } }));
    expect(typed.message).toContain(NOTE_SENTINEL); // control: el mensaje crudo SÍ trae la fila (es lo que hay que tapar)
    // (b) Raw: el mismo CHECK; la fila viaja con saltos de línea reales.
    const raw = await caught(
      db.$executeRawUnsafe(`UPDATE "Patient" SET "otherPhones" = ARRAY['1','2','3','4','5','6'] WHERE id = $1`, patientId)
    );
    expect(String(raw.meta?.message)).toContain("segunda linea de la nota");
    // (c) Raw 23505: el único normalizado del DNI, con el DNI pelado en «Key (…)=(…)».
    const other = await addPatient(db, A);
    const dup = await caught(db.$executeRawUnsafe(`UPDATE "Patient" SET "documentId" = $1 WHERE id = $2`, DNI, other));
    expect(String(dup.meta?.message)).toContain(DNI);

    for (const [label, e, sqlState, constraint] of [
      ["tipado 23514", typed, "23514", "Patient_other_contacts_check"],
      ["raw 23514", raw, "23514", "Patient_other_contacts_check"],
      ["raw 23505", dup, "23505", "patient_dni_norm"],
    ] as const) {
      const logged = JSON.stringify(redact({ error: serializeError(e) }));
      const sentry = JSON.stringify(redact({ exception: { values: [{ type: e.name, value: e.message }] }, extra: { error: e, meta: e.meta } }));
      expectClean(logged, `${label} · logger`);
      expectClean(sentry, `${label} · Sentry`);
      expect(logged, label).toContain(sqlState);
      expect(logged, label).toContain(constraint);
    }
  });

  it("[CF6D-ZF1-4] W2-REV-4: el tramo de «Confirmar importación» que falla loguea solo name y code", async () => {
    const batchId = `cf6dzf1-${uniqueSuffix()}`;
    await db.patientImportBatch.create({
      data: {
        id: batchId,
        tenantId: A.tenantId,
        status: "DRAFT",
        source: "generic",
        fileKind: "csv",
        fileName: "pacientes.csv",
        fileSha256: "0".repeat(64),
        rowCount: 1,
        counts: { byKind: { NEW: 1 } },
        mapping: { header: ["Nombre"], fields: ["fullName"] },
        createdById: A.userId,
        purgeAfter: new Date(Date.now() + 2 * 24 * 3600_000),
      },
    });
    const row = `DETAIL: Failing row contains (${FIRST}, ${LAST}, ${PHONE}, ${DNI}, Nota ${NOTE_SENTINEL}).`;
    boom.error = Object.assign(new Error(`Raw query failed. Code: \`23514\`. Message: \`${row}\``), {
      name: "PrismaClientKnownRequestError",
      code: "P2010",
      meta: { code: "23514", message: row },
    });
    const spy = vi.spyOn(logger, "error");
    asUser(A.userId);
    const r = await commitPatientImportChunk(batchId, 0);
    asAnonymous();
    expect(r.ok).toBe(false);
    const calls = spy.mock.calls.filter((c) => c[0] === "patientImport.chunk.failed");
    expect(calls).toHaveLength(1);
    const ctx = calls[0]![1] as Record<string, unknown>;
    // El logger recibe el ctx CRUDO (redacta adentro): acá se afirma lo que el caller manda, no lo que la redacción tapa.
    expect(ctx).toEqual({ tenantId: A.tenantId, batchId, err: "PrismaClientKnownRequestError", code: "P2010" });
    expectClean(JSON.stringify(spy.mock.calls), "logger.error");
  });
});

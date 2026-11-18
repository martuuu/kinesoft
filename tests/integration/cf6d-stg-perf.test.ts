/**
 * CF6d W2 · QF-STG — `[CF6D-STG3]`: la foto de la subida con «Ya importado» (C-QF-IMP1) justo después de confirmar un
 * lote GRANDE, sin ANALYZE (QF-MIG-H1; molde `[IMP-UNDO-PERF]`).
 *
 * Por qué existe: la LATERAL de `existingSnapshotSql` busca, por CADA paciente del consultorio, su último lote
 * confirmado. Con el índice parcial de M40 (`PatientImportRow_tenantId_resultPatientId_applied_idx`) es una búsqueda
 * por paciente; si el planner eligiera el índice de M33b `PatientImportRow_batchId_resultPatientId_idx` (`resultPatientId`
 * es su 2.ª columna) o un seq scan DENTRO de la LATERAL, serían O(pacientes × filas) = 36 M de entradas con 6.000 y
 * 6.000. QF-MIG-H1 lo vio con la tabla chica y sin estadísticas en la primera corrida de `[CF6D-MIG4]`.
 *
 * Se mide la sentencia REAL (`existingSnapshotSql`, la misma que corre la subida) bajo `runWithRls` (en los tres
 * roles), sin `enable_seqscan = off` ni ANALYZE (W0-REV-4: eso prueba que el índice es elegible, no que se elija), con
 * el plan a medida (lo que corre las primeras 5 veces) y con el GENÉRICO (`plan_cache_mode = force_generic_plan`: lo
 * que Prisma puede terminar usando desde la 6.ª): el literal `'APPLIED'` es lo que deja probar el predicado del parcial
 * con un plan genérico. Y la subida real de un archivo chico contra esos 6.000.
 *
 * `npm run test:integration -- cf6d-stg-perf` (kinesoft_app), `:owner` y `:service`.
 *
 * EXPLAIN medido (18-nov, Docker local postgres:16, 6.000 + 6.000 recién insertadas, sin ANALYZE; la salida del test
 * imprime el plan entero):
 *   - a medida y genérico, en los 3 roles, la mayoría de las corridas: `Index Scan using
 *     PatientImportRow_tenantId_resultPatientId_applied_idx [("tenantId" = p."tenantId") AND ("resultPatientId" = p.id)]`,
 *     6.000 loops, ~0,006 ms por loop; la sentencia entera 45-190 ms (la mayor parte es Patient + Coverage, como antes de
 *     CF6d). Con otras estadísticas en el Docker (autovacuum entre corridas) el planner eligió en cambio `Index Scan
 *     using PatientImportRow_batchId_resultPatientId_idx [("batchId" = b.id) AND ("resultPatientId" = p.id)]` (lote
 *     primero: pacientes × lotes CONFIRMADOS del consultorio, 50-90 ms): también acotado. Una corrida suelta dio 1,28 s
 *     con el Docker compartido con otras sesiones: por eso el techo es 2 s (molde `[IMP-UNDO-PERF]`) y lo que se afirma
 *     es que NINGÚN acceso a `PatientImportRow` sea O(N²) (`unboundedImportRowAccess`), no el nombre del índice.
 *   - contraprueba con `status` como `$n` y plan genérico: el parcial NO puede aparecer; el planner va por
 *     `PatientImportRow_batchId_resultPatientId_idx`, a veces `[("batchId" = b.id) AND …]` (barato) y a veces solo
 *     `[("resultPatientId" = p.id)]` = el índice ENTERO por paciente (1,4 s con 6.000: el O(N²) de QF-MIG-H1, que crece
 *     al cuadrado con el consultorio). Con el literal, ese plan deja de ser el único camino.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { createPatientImport } from "@/lib/patient-import";
import { existingSnapshotSql } from "@/lib/patient-import-stage-internal";
import { runWithRls } from "@/lib/rls";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { DRAPP_HEADER } from "@/tests/fixtures/patient-import/synth";
import { createEphemeralTenant, ownerClient, uniqueSuffix, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PARTIAL = "PatientImportRow_tenantId_resultPatientId_applied_idx";

type PlanNode = {
  "Node Type": string;
  "Index Name"?: string;
  "Index Cond"?: string;
  "Relation Name"?: string;
  "Actual Loops"?: number;
  "Actual Rows"?: number;
  "Actual Total Time"?: number;
  Plans?: PlanNode[];
};
const flatten = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(flatten)];
/** Una línea por nodo que lee `PatientImportRow` (para el mensaje del test y el comentario). */
const importRowAccess = (root: PlanNode) =>
  flatten(root)
    .filter((n) => n["Relation Name"] === "PatientImportRow")
    .map(
      (n) =>
        `${n["Node Type"]}${n["Index Name"] ? ` using ${n["Index Name"]}` : ""}${n["Index Cond"] ? ` [${n["Index Cond"]}]` : ""} (loops ${n["Actual Loops"] ?? "-"})`,
    );

/**
 * Accesos a `PatientImportRow` que NO están acotados por paciente: un Seq Scan, o un índice cuya condición no fija ni
 * el paciente por el parcial ni el lote (`"batchId" = …`). Ese es el O(pacientes × filas) de QF-MIG-H1. Con el bitmap,
 * la condición está en el hijo `Bitmap Index Scan` (que no trae `Relation Name`).
 */
const unboundedImportRowAccess = (root: PlanNode): string[] => {
  const bounded = (n: PlanNode) => n["Index Name"] === PARTIAL || (n["Index Cond"] ?? "").includes(`"batchId" =`);
  return flatten(root)
    .filter((n) => n["Relation Name"] === "PatientImportRow")
    .filter((n) => {
      if (n["Node Type"] === "Bitmap Heap Scan") return !(n.Plans ?? []).flatMap(flatten).some((c) => c["Node Type"] === "Bitmap Index Scan" && bounded(c));
      if (n["Node Type"] === "Index Scan" || n["Node Type"] === "Index Only Scan") return !bounded(n);
      return true; // Seq Scan (o cualquier otro) dentro de la LATERAL
    })
    .map((n) => `${n["Node Type"]}${n["Index Name"] ? ` using ${n["Index Name"]}` : ""}${n["Index Cond"] ? ` [${n["Index Cond"]}]` : ""}`);
};

/** El plan entero, una línea por nodo con su tiempo (documenta en la salida del test qué se midió). */
const planLines = (n: PlanNode, depth = 0): string[] => [
  `${"  ".repeat(depth)}${n["Node Type"]}${n["Relation Name"] ? ` on ${n["Relation Name"]}` : ""}${n["Index Name"] ? ` using ${n["Index Name"]}` : ""} · loops ${n["Actual Loops"] ?? "-"} · ${n["Actual Total Time"] ?? "-"} ms`,
  ...(n.Plans ?? []).flatMap((c) => planLines(c, depth + 1)),
];

describe.skipIf(!RUN)("[CF6D-STG3] «Ya importado»: la foto con 6.000 fichas recién confirmadas", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let batch: string;
  const N = 6000;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    // Lote confirmado de 6.000 fichas, como lo deja el commit (molde [IMP-UNDO-PERF]); sin ANALYZE después.
    batch = `cf6dperf-${uniqueSuffix()}`;
    const T = new Date(Math.floor((Date.now() - HOUR) / 1000) * 1000);
    await db.patientImportBatch.create({
      data: {
        id: batch,
        tenantId: A.tenantId,
        status: "COMMITTED",
        source: "drapp",
        fileKind: "csv",
        fileName: "sintetico.csv",
        fileSha256: "0".repeat(64),
        rowCount: N,
        counts: { byKind: { NEW: N } },
        createdById: A.userId,
        createdAt: new Date(T.getTime() - 10 * 60_000),
        committedAt: T,
        committedById: A.userId,
        undoUntil: new Date(T.getTime() + 7 * DAY),
        purgeAfter: new Date(T.getTime() + 7 * DAY),
      },
    });
    await db.$executeRaw`
      INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", "importBatchId", "externalSource", "externalId", "createdAt", "updatedAt")
      SELECT ${batch} || '-p' || lpad(g::text, 5, '0'), ${A.tenantId}, 'Perf', 'Apellido ' || g, (30000000 + g)::text, ${batch},
             'drapp', ${batch} || '-e' || g, ${T}, ${T}
        FROM generate_series(1, ${N}::int) g`;
    await db.$executeRaw`
      INSERT INTO "PatientImportRow" (id, "tenantId", "batchId", "rowNumber", "unitKey", "externalId", "data", kind, "plannedPatientId", status, "resultPatientId", "appliedAt")
      SELECT ${batch} || '-r' || g, ${A.tenantId}, ${batch}, g + 1, 'u' || (g + 1), ${batch} || '-e' || g, '{"appliedCoverage":null}'::jsonb, 'NEW',
             ${batch} || '-p' || lpad(g::text, 5, '0'), 'APPLIED', ${batch} || '-p' || lpad(g::text, 5, '0'), ${T}
        FROM generate_series(1, ${N}::int) g`;
  }, 120_000);

  afterAll(async () => {
    await A?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  it("[CF6D-STG3] 6.000 fichas recién confirmadas sin ANALYZE: la LATERAL nunca recorre PatientImportRow entera por paciente (parcial de M40 o lote fijado; plan a medida y genérico), con `status` como parámetro el parcial no se puede usar, y la foto + la subida quedan dentro del presupuesto", async () => {
    const other = `cf6dperf-draft-${uniqueSuffix()}`;
    const sql = existingSnapshotSql(A.tenantId, other);

    // 1) Plan a medida (las primeras ejecuciones): EXPLAIN ANALYZE de la sentencia real, bajo RLS.
    const custom = await runWithRls(A.tenantId, async (tx) => {
      const r = await tx.$queryRaw<{ "QUERY PLAN": { Plan: PlanNode; "Execution Time": number }[] }[]>(
        Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
      );
      return r[0]["QUERY PLAN"][0];
    });
    // 2) Plan GENÉRICO: PREPARE + force_generic_plan (los parámetros quedan como $1/$2, como en un plan cacheado).
    // `analyze = false` solo para la contraprueba: su plan malo (el índice entero por paciente) puede tardar más que el
    // timeout de 5 s de la tx interactiva; ahí alcanza con la FORMA del plan.
    const genericPlan = (text: string, values: readonly unknown[], analyze = true) =>
      runWithRls(A.tenantId, async (tx) => {
        const name = `cf6d_stg3_${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}`;
        await tx.$executeRawUnsafe(`SET LOCAL plan_cache_mode = force_generic_plan`);
        await tx.$executeRawUnsafe(`PREPARE ${name} AS ${text}`);
        try {
          const r = await tx.$queryRawUnsafe<{ "QUERY PLAN": { Plan: PlanNode; "Execution Time"?: number }[] }[]>(
            `EXPLAIN (${analyze ? "ANALYZE, " : ""}FORMAT JSON) EXECUTE ${name}(${values.map((v) => `'${String(v).replace(/'/g, "''")}'`).join(", ")})`,
          );
          return r[0]["QUERY PLAN"][0];
        } finally {
          // PREPARE no es transaccional: vive en la conexión del pool hasta el DEALLOCATE.
          await tx.$executeRawUnsafe(`DEALLOCATE ${name}`);
        }
      });
    const generic = await genericPlan(sql.text, sql.values);
    // eslint-disable-next-line no-console
    console.info(`[CF6D-STG3] plan a medida:\n${planLines(custom.Plan).join("\n")}`);
    const customAccess = importRowAccess(custom.Plan);
    const genericAccess = importRowAccess(generic.Plan);
    // eslint-disable-next-line no-console
    console.info(`[CF6D-STG3] a medida ${custom["Execution Time"].toFixed(1)} ms: ${customAccess.join(" | ")}`);
    // eslint-disable-next-line no-console
    console.info(`[CF6D-STG3] genérico ${(generic["Execution Time"] ?? NaN).toFixed(1)} ms: ${genericAccess.join(" | ")}`);
    // Lo que se afirma: ningún acceso O(N²) (el parcial, o el de M33b con el lote fijado) y el techo de tiempo. Cuál de
    // los dos elige el planner depende de las estadísticas del momento (ver la cabecera): no se fija el nombre.
    expect(unboundedImportRowAccess(custom.Plan), customAccess.join(" | ")).toEqual([]);
    expect(unboundedImportRowAccess(generic.Plan), genericAccess.join(" | ")).toEqual([]);
    expect(customAccess.length).toBeGreaterThan(0);
    expect(genericAccess.length).toBeGreaterThan(0);
    expect(custom["Execution Time"]).toBeLessThan(2_000);
    expect(generic["Execution Time"] ?? Infinity).toBeLessThan(2_000);

    // Contraprueba del handoff QF-MIG → QF-STG: con `status` como PARÁMETRO, el plan genérico ya no puede probar el
    // predicado del parcial (no aparece en el plan). Es lo que fija el literal `'APPLIED'` en `existingSnapshotSql`.
    expect(sql.text).toContain(`r.status = 'APPLIED'`);
    const asParam = await genericPlan(
      sql.text.replace(`r.status = 'APPLIED'`, `r.status = $${sql.values.length + 1}`),
      [...sql.values, "APPLIED"],
      false,
    );
    const paramAccess = importRowAccess(asParam.Plan);
    // eslint-disable-next-line no-console
    console.info(`[CF6D-STG3] contraprueba (status como $n, sin ejecutar): ${paramAccess.join(" | ")}`);
    expect(paramAccess.join(" | ")).not.toContain(PARTIAL);

    // 3) La subida real de un archivo chico contra los 6.000: la foto es la parte que crece con el consultorio.
    asUser(A.userId);
    const csv =
      [DRAPP_HEADER.join(","), ["Perf", "Apellido 17", "30000017", "", "", "", "", "", `${batch}-e17`, "AR", "", "", ""].join(",")].join("\n") + "\n";
    const fd = new FormData();
    fd.set("file", new File([csv], "pacientes.csv", { type: "text/csv" }));
    const t0 = Date.now();
    const r = await createPatientImport(fd);
    const ms = Date.now() - t0;
    if (!r.ok) throw new Error(r.error);
    expect(ms, `subida: ${ms} ms`).toBeLessThan(3_000);
    const row = await db.patientImportRow.findFirstOrThrow({ where: { batchId: r.data.batchId } });
    expect(row).toMatchObject({ kind: "SAME", decision: "DISCARD", decidedById: null, warnings: ["PREV_IMPORTED"] });
    expect((row.data as { prevImport?: unknown }).prevImport).toEqual({ batchId: batch, committedAtIso: expect.any(String) });
  }, 120_000);
});

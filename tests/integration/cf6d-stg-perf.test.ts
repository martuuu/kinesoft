/**
 * CF6d · `[CF6D-STG3]`: la foto de la subida con «Ya importado» (C-QF-IMP1) justo después de confirmar un lote GRANDE
 * (QF-MIG-H1, INT-W2-H1; molde `[IMP-UNDO-PERF]`).
 *
 * Historia (por qué el test es así):
 *   - W2 (QF-STG) escribió C-QF-IMP1 tal cual su letra: un `LEFT JOIN LATERAL … ORDER BY b."committedAt" DESC LIMIT 1`
 *     por paciente, con `r.status = 'APPLIED'` LITERAL para que el planner pudiera usar el índice parcial de M40. El
 *     literal HABILITA el parcial, pero no obliga al planner a elegirlo: en 1 de 9 corridas de INT-W2 (con las
 *     estadísticas que dejaron otros archivos) eligió `Index Scan using PatientImportRow_batchId_resultPatientId_idx
 *     [("resultPatientId" = p.id)] (loops 6000)` = el índice de M33b ENTERO por paciente, O(pacientes × filas): el caso de
 *     prod justo después de confirmar un lote grande (INT-W2-H1).
 *   - W3 (QF-STG2) cambió la FORMA, no la semántica (enmienda de forma de C-QF-IMP1, decisión técnica del orquestador):
 *     PRIMERO se probó el CTE `DISTINCT ON ("resultPatientId")` + `LEFT JOIN prev ON prev."resultPatientId" = p.id`
 *     esperando un hash join, y este test lo tumbó: con estadísticas de tabla vacía el planner estimó 1 fila en el CTE
 *     y eligió `Nested Loop` con `CTE Scan on CTE prev` del lado INTERNO (loops 6.000): 4,0-4,2 s, peor que la LATERAL.
 *     Lo que quedó no deja nada al planner: el CTE lee `PatientImportRow` UNA vez y lo agrega en un `jsonb`
 *     `{ resultPatientId: [batchId, committedAt] }`; la foto lo toma con un sub-SELECT no correlacionado (InitPlan, una
 *     vez por sentencia) y busca `-> p.id`. No hay join con `prev`, así que no hay plan que lo recorra por paciente.
 *
 * Qué afirma, en los dos escenarios de estadísticas que importan (y en los tres roles):
 *   (a) 6.000 fichas + 6.000 filas APPLIED recién insertadas, SIN ANALYZE;
 *   (b) estadísticas DESFASADAS: ANALYZE con las tablas chicas (sin el lote) y DESPUÉS insertar las 6.000 (lo que ve
 *       prod entre la confirmación del lote y el próximo autovacuum);
 * con el plan a medida (las primeras 5 ejecuciones de Prisma) y el GENÉRICO (`plan_cache_mode = force_generic_plan`,
 * lo que puede quedar cacheado desde la 6.ª): NINGÚN `Nested Loop` lleva `PatientImportRow` (ni el CTE `prev`) de su
 * lado interno, ningún nodo de `PatientImportRow` corre más de una vez (`quadraticAccess`), y techo de 2 s por sentencia
 * (molde `[IMP-UNDO-PERF]`). Más la subida real de un archivo chico contra esos 6.000 (≤ 3 s, marca «Ya importado»).
 * No se fija el nombre del índice ni el tipo de join (cambian con las estadísticas): se fija lo que no puede pasar.
 * Se corrió 10 veces seguidas en `kinesoft_app` (todas verdes) + `:owner` y `:service`.
 *
 * `npm run test:integration -- cf6d-stg-perf` (kinesoft_app), `:owner` y `:service`.
 *
 * EXPLAIN medido (18-nov, Docker local postgres:16; la salida del test imprime el plan entero). Los dos escenarios, a
 * medida y genérico, los 3 roles, 10 corridas seguidas en `kinesoft_app`: siempre la misma forma
 *     Result                                                           loops 1
 *       (InitPlan) Aggregate → Unique → (Incremental) Sort → Nested Loop loops 1   ← el CTE `prev`, UNA vez
 *          Index Scan on PatientImportRow using PatientImportRow_tenantId_resultPatientId_applied_idx [("tenantId" = …)]
 *            (el parcial de M40; con otras estadísticas, `PatientImportRow_batch_status_idx [("batchId" = b.id) AND
 *            (status = 'APPLIED')]` por lote) loops 1
 *          PatientImportBatch (Seq Scan con la tabla vacía para el planner; por fila del import, no por paciente)
 *       (InitPlan) CTE Scan on CTE prev ×2                               loops 1   (1 fila: el mapa)
 *       Nested Loop (Patient ⟕ LATERAL Coverage ⟕ Insurer)               (como antes de CF6d)
 *   sentencia entera 38-100 ms (el CTE + el mapa 15-40 ms); la subida de 1 fila contra los 6.000, `stageMs` 100-150.
 *   La forma anterior (LATERAL por paciente) daba en este test `Nested Loop → inner Index Scan on PatientImportRow
 *   … [("tenantId" = p."tenantId") AND ("resultPatientId" = p.id)] (loops 6000)`: rojo por la razón correcta.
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
const N = 6000;
const CEILING_MS = 2_000;

type PlanNode = {
  "Node Type": string;
  "Parent Relationship"?: string;
  "Subplan Name"?: string;
  "CTE Name"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  "Hash Cond"?: string;
  "Merge Cond"?: string;
  "Relation Name"?: string;
  "Actual Loops"?: number;
  "Actual Total Time"?: number;
  Plans?: PlanNode[];
};
type Explained = { Plan: PlanNode; "Execution Time"?: number };

const flatten = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(flatten)];
const label = (n: PlanNode) =>
  `${n["Node Type"]}${n["Relation Name"] ? ` on ${n["Relation Name"]}` : ""}${n["CTE Name"] ? ` on CTE ${n["CTE Name"]}` : ""}` +
  `${n["Index Name"] ? ` using ${n["Index Name"]}` : ""}${n["Index Cond"] ? ` [${n["Index Cond"]}]` : ""}`;
/** Lo que se lee del lado de «Ya importado»: la tabla de filas o el CTE que la resume. */
const touchesImportRows = (n: PlanNode) => n["Relation Name"] === "PatientImportRow" || n["CTE Name"] === "prev";

/**
 * Los accesos O(pacientes × filas) de INT-W2-H1 / QF-MIG-H1, en cualquiera de sus formas:
 *   - un `Nested Loop` cuyo lado INTERNO (`Parent Relationship = "Inner"`) lee `PatientImportRow` o el CTE `prev`
 *     (también tras un `Materialize`: re-recorrerlo por paciente es el mismo O(N²), aunque sea en memoria);
 *   - cualquier nodo sobre `PatientImportRow` o `prev` que corra más de una vez (`Actual Loops > 1`).
 * Los `InitPlan` / CTE cuelgan del nodo que los usa con su propia relación (no "Inner"): no cuentan como lado interno.
 */
const quadraticAccess = (root: PlanNode): string[] => {
  const out: string[] = [];
  /** `PatientImportRow` leída POR LOTE (`"batchId" = b.id`, sin nada del paciente): son pocos lotes, no pacientes. */
  const perBatch = (n: PlanNode) => {
    const conds = [n, ...(n.Plans ?? []).flatMap(flatten).filter((c) => c["Node Type"] === "Bitmap Index Scan")].map((c) => c["Index Cond"] ?? "");
    return n["Relation Name"] === "PatientImportRow" && conds.some((c) => c.includes(`"batchId" =`)) && !conds.some((c) => /\bp\./.test(c));
  };
  /**
   * ZG-1 de CF6d: un `Nested Loop` cuyo lado EXTERNO solo lee `PatientImportBatch` recorre las filas del import una vez
   * POR LOTE (dentro del CTE `prev`, que corre una vez por sentencia), no por paciente. Con el plan genérico y las
   * estadísticas que dejó la suite completa en `:owner`, el planner eligió `Seq Scan on PatientImportBatch` (loops 1) →
   * `Bitmap Heap Scan on PatientImportRow` por el parcial de M40 `[("tenantId" = $1)]` con el lote como filtro (loops 1):
   * 39 ms y el `perBatch` de arriba no lo reconocía porque `"batchId" =` no está en el `Index Cond`. Falso rojo, 1 de 3
   * corridas solo. Si el lote se repitiera (varios lotes), `Actual Loops > 1` lo sigue marcando abajo.
   */
  const batchDriven = (nl: PlanNode) => {
    const outer = (nl.Plans ?? []).find((c) => c["Parent Relationship"] === "Outer");
    const rels = outer ? flatten(outer).flatMap((c) => (c["Relation Name"] ? [c["Relation Name"]] : [])) : [];
    return rels.length > 0 && rels.every((r) => r === "PatientImportBatch");
  };
  for (const n of flatten(root)) {
    if (n["Node Type"] === "Nested Loop" && !batchDriven(n)) {
      const inner = (n.Plans ?? []).find((c) => c["Parent Relationship"] === "Inner");
      const hit = inner ? flatten(inner).filter((h) => touchesImportRows(h) && !perBatch(h)) : [];
      for (const h of hit) out.push(`Nested Loop → inner ${label(h)} (loops ${h["Actual Loops"] ?? "-"})`);
    }
    if (touchesImportRows(n) && (n["Actual Loops"] ?? 1) > 1) out.push(`${label(n)} loops ${n["Actual Loops"]}`);
  }
  return out;
};

/** El plan entero, una línea por nodo con su tiempo (documenta en la salida del test qué se midió). */
const planLines = (n: PlanNode, depth = 0): string[] => [
  `${"  ".repeat(depth)}${n["Parent Relationship"] ? `(${n["Parent Relationship"]}) ` : ""}${label(n)}` +
    `${n["Hash Cond"] ? ` hash ${n["Hash Cond"]}` : ""}${n["Merge Cond"] ? ` merge ${n["Merge Cond"]}` : ""}` +
    ` · loops ${n["Actual Loops"] ?? "-"} · ${n["Actual Total Time"] ?? "-"} ms`,
  ...(n.Plans ?? []).flatMap((c) => planLines(c, depth + 1)),
];

describe.skipIf(!RUN)("[CF6D-STG3] «Ya importado»: la foto con 6.000 fichas recién confirmadas", () => {
  let db: PrismaClient;
  let A: EphemeralTenant | undefined;
  let B: EphemeralTenant | undefined;

  beforeAll(() => {
    db = ownerClient();
  });
  afterAll(async () => {
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => {
    __rateLimitInternals.reset();
  });

  /** Lote confirmado de `N` fichas, como lo deja el commit (molde [IMP-UNDO-PERF]). Sin ANALYZE después. */
  async function seedCommittedBatch(t: EphemeralTenant): Promise<string> {
    const batch = `cf6dperf-${uniqueSuffix()}`;
    const T = new Date(Math.floor((Date.now() - HOUR) / 1000) * 1000);
    await db.patientImportBatch.create({
      data: {
        id: batch,
        tenantId: t.tenantId,
        status: "COMMITTED",
        source: "drapp",
        fileKind: "csv",
        fileName: "sintetico.csv",
        fileSha256: "0".repeat(64),
        rowCount: N,
        counts: { byKind: { NEW: N } },
        createdById: t.userId,
        createdAt: new Date(T.getTime() - 10 * 60_000),
        committedAt: T,
        committedById: t.userId,
        undoUntil: new Date(T.getTime() + 7 * DAY),
        purgeAfter: new Date(T.getTime() + 7 * DAY),
      },
    });
    await db.$executeRaw`
      INSERT INTO "Patient" (id, "tenantId", "firstName", "lastName", "documentId", "importBatchId", "externalSource", "externalId", "createdAt", "updatedAt")
      SELECT ${batch} || '-p' || lpad(g::text, 5, '0'), ${t.tenantId}, 'Perf', 'Apellido ' || g, (30000000 + g)::text, ${batch},
             'drapp', ${batch} || '-e' || g, ${T}, ${T}
        FROM generate_series(1, ${N}::int) g`;
    await db.$executeRaw`
      INSERT INTO "PatientImportRow" (id, "tenantId", "batchId", "rowNumber", "unitKey", "externalId", "data", kind, "plannedPatientId", status, "resultPatientId", "appliedAt")
      SELECT ${batch} || '-r' || g, ${t.tenantId}, ${batch}, g + 1, 'u' || (g + 1), ${batch} || '-e' || g, '{"appliedCoverage":null}'::jsonb, 'NEW',
             ${batch} || '-p' || lpad(g::text, 5, '0'), 'APPLIED', ${batch} || '-p' || lpad(g::text, 5, '0'), ${T}
        FROM generate_series(1, ${N}::int) g`;
    return batch;
  }

  /** EXPLAIN ANALYZE de la sentencia REAL, bajo RLS: plan a medida y plan GENÉRICO (PREPARE + force_generic_plan). */
  async function explainBoth(tenantId: string, batchId: string): Promise<{ custom: Explained; generic: Explained }> {
    const sql = existingSnapshotSql(tenantId, batchId);
    const custom = await runWithRls(tenantId, async (tx) => {
      const r = await tx.$queryRaw<{ "QUERY PLAN": Explained[] }[]>(Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
      return r[0]["QUERY PLAN"][0];
    });
    const generic = await runWithRls(tenantId, async (tx) => {
      const name = `cf6d_stg3_${uniqueSuffix().replace(/[^a-z0-9]/gi, "")}`;
      await tx.$executeRawUnsafe(`SET LOCAL plan_cache_mode = force_generic_plan`);
      await tx.$executeRawUnsafe(`PREPARE ${name} AS ${sql.text}`);
      try {
        const values = sql.values.map((v) => `'${String(v).replace(/'/g, "''")}'`).join(", ");
        const r = await tx.$queryRawUnsafe<{ "QUERY PLAN": Explained[] }[]>(`EXPLAIN (ANALYZE, FORMAT JSON) EXECUTE ${name}(${values})`);
        return r[0]["QUERY PLAN"][0];
      } finally {
        // PREPARE no es transaccional: vive en la conexión del pool hasta el DEALLOCATE.
        await tx.$executeRawUnsafe(`DEALLOCATE ${name}`);
      }
    });
    return { custom, generic };
  }

  function assertLinear(scenario: string, { custom, generic }: { custom: Explained; generic: Explained }) {
    for (const [kind, e] of [
      ["a medida", custom],
      ["genérico", generic],
    ] as const) {
      // eslint-disable-next-line no-console
      console.info(`[CF6D-STG3] ${scenario} · ${kind} ${(e["Execution Time"] ?? NaN).toFixed(1)} ms:\n${planLines(e.Plan).join("\n")}`);
      expect(quadraticAccess(e.Plan), `${scenario} · ${kind}`).toEqual([]);
      // Que el plan efectivamente lea las filas del import (si no, el test no estaría midiendo nada).
      expect(flatten(e.Plan).some((n) => n["Relation Name"] === "PatientImportRow"), `${scenario} · ${kind}`).toBe(true);
      expect(e["Execution Time"] ?? Infinity, `${scenario} · ${kind}`).toBeLessThan(CEILING_MS);
    }
  }

  /** La subida real de un archivo chico contra los 6.000: la foto es la parte que crece con el consultorio. */
  async function uploadOne(t: EphemeralTenant, batch: string) {
    asUser(t.userId);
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
  }

  it("[CF6D-STG3] (a) 6.000 fichas recién confirmadas SIN ANALYZE: ningún Nested Loop lleva PatientImportRow (ni el CTE) del lado interno ni lo recorre por paciente, plan a medida y genérico, dentro del techo; la subida lo marca «Ya importado»", async () => {
    A = await createEphemeralTenant(db);
    const batch = await seedCommittedBatch(A);
    expect(existingSnapshotSql(A.tenantId, "x").text).toContain(`r.status = 'APPLIED'`); // el parcial de M40 sigue elegible
    assertLinear("sin ANALYZE", await explainBoth(A.tenantId, `cf6dperf-draft-${uniqueSuffix()}`));
    await uploadOne(A, batch);
  }, 120_000);

  it("[CF6D-STG3] (b) estadísticas DESFASADAS (ANALYZE con las tablas chicas y después 6.000 fichas + 6.000 filas APPLIED): lo mismo, plan a medida y genérico", async () => {
    // Las tablas «chicas»: sin las 6.000 del caso (a). ANALYZE fuera de toda tx (persiste, como el autovacuum en prod
    // antes de confirmar el lote grande); después se inserta el lote y NO se vuelve a analizar.
    await A?.cleanup();
    A = undefined;
    await db.$executeRawUnsafe(`ANALYZE "Patient", "Coverage", "PatientImportRow", "PatientImportBatch"`);
    const before = await db.$queryRaw<{ relname: string; reltuples: number }[]>`
      SELECT relname, reltuples::float8 AS reltuples FROM pg_class
       WHERE relname IN ('Patient', 'PatientImportRow', 'PatientImportBatch') ORDER BY relname`;
    // eslint-disable-next-line no-console
    console.info(`[CF6D-STG3] reltuples al analizar: ${before.map((r) => `${r.relname}=${r.reltuples}`).join(" · ")}`);
    B = await createEphemeralTenant(db);
    const batch = await seedCommittedBatch(B);
    assertLinear("estadísticas desfasadas", await explainBoth(B.tenantId, `cf6dperf-draft-${uniqueSuffix()}`));
    await uploadOne(B, batch);
  }, 120_000);
});

/**
 * [ARC-PERF1..3] · BC4 W4 (ARC-PERF, `wip-20/bc-design-arc.md` C-ARC1, C-ARC10, D-ARC-21, §H-7) · Archivados con volumen.
 *
 * Fixture: el de volumen de A1 (`createVolumeTenant`: 1.000 pacientes, 10.000 turnos alrededor de hoy, 50.000
 * AuditEvent) + 40.000 turnos PASADOS más en el mismo consultorio (≈ 50.000 turnos), de los que 5.000 están archivados
 * (CANCELLED con `cancelSource='ARCHIVE'`, como los deja `archiveBookingInTx`) con `archivedAt` repartido en un año, y
 * ≈ 2.000 cancelados a mano (no archivados). Es el peor caso realista de un consultorio con años de uso que archivó
 * mucho: TMP hoy tiene una fracción de esto.
 *
 * - [ARC-PERF1] la lista de turnos archivados (`listArchived({ kind: "booking" })`, «all» y «own», página 1 y 2 por
 *   keyset) y el resumen de chips (`getArchivedSummary`): 1 tx y 1 sentencia cada una (C-ARC1, con volumen) y el
 *   EXPLAIN ANALYZE de esa sentencia por debajo de `LIST_EXEC_MS`. Sin índice nuevo (D-ARC-21): el plan de hoy es
 *   `Booking_tenantId_scheduledFor_idx` (o un Seq Scan si el consultorio es casi toda la tabla) + filtro + top-N; se
 *   imprime el plan para que §H-7 («¿índice parcial de turnos archivados?») se decida con el número.
 * - [ARC-PERF2] `archiveBooking` gasta ≤ las sentencias que gastaba `deleteBooking` ANTES de BC4 (C-ARC10, +0). El
 *   número de referencia se midió en un árbol aislado de 73b8e7f (el `deleteBooking` viejo, mismo Docker con M34/M35:
 *   el código viejo ignora las columnas nuevas) con la misma forma de turno (vivo, sin nada colgado): ver
 *   `DELETE_BOOKING_PRE_BC4`. (`[ARC-BK10]` compara dos `archiveBooking`: el `deleteBooking` que delegaba salió en ZF1.)
 * - [ARC-PERF3] el predicado `archivedAt IS NULL` que C-ARC4 sumó a los lectores de turnos no cambia sus planes con
 *   volumen: el vínculo «turno conmigo» (`patientsLinkedToPractitioner`) sigue en `Booking_hcr_mine_idx` (lo que
 *   `[ARC-BK-VIS3]` no puede afirmar con datos chicos) y la semana de la agenda no hace Seq Scan de Booking.
 *
 * Salida: con `PERF_OUT_DIR` escribe `<PERF_OUT_DIR>/arc-archivados.json` (sin referencia versionada: los `arc.*` salen
 * como «nuevos» en `compare.ts`, no fallan). Sin `PERF_OUT_DIR` solo imprime la tabla y los planes.
 *
 *   PERF_OUT_DIR=<scratchpad> npm run test:perf -- arc-archivados
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { measure, type Measurement, type QueryEvent } from "@/tests/helpers/query-counter";
import { getArchivedSummary, listArchived } from "@/lib/archive";
import { archiveBooking, listBookingsInRange } from "@/lib/bookings";
import { bookingArea } from "@/lib/archived/booking";
import { notLapsedPublicHoldSql } from "@/lib/booking-visibility";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { localToARIso, toARDateKey, toARDow } from "@/lib/datetime-ar";
import { ownerClient } from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";
import { createVolumeTenant, type VolumeTenant } from "./volume-fixture";

const RUN = process.env.PERF_IT === "1";
const OUT_DIR = process.env.PERF_OUT_DIR;

/**
 * Sentencias del `deleteBooking` de ANTES de BC4 sobre un turno vivo sin nada colgado, como Titular: 11 (8 en la tx + 3
 * del canal service después del commit) y 1 tx. Medido el 14-nov en un árbol aislado de 73b8e7f con el mismo
 * query-counter, 3 corridas iguales en `kinesoft_app` y en owner. C-ARC10: `archiveBooking` no puede pasarlo. El mismo
 * turno en HEAD (211dc02) con `archiveBooking`: 7 (4 + 3) y 1 tx, −4 (la lectura `FOR UPDATE` con el Payment por JOIN
 * y sin `payment.delete`).
 */
const DELETE_BOOKING_PRE_BC4 = { statements: 11, transactions: 1 };
/** Techo del EXPLAIN ANALYZE de la lista y del resumen con 50k turnos (Docker local; medido ≈ ver la tabla). */
const LIST_EXEC_MS = 150;
const EXTRA_BOOKINGS = 40_000;
const ARCHIVED_EVERY = 8; // 5.000 de 40.000
const MIN = 60_000;
const DAY = 86_400_000;

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  Plans?: PlanNode[];
};
type Row = {
  scenario: string;
  statements: number;
  transactions: number;
  dbMs: number;
  wallMs: number;
  execMs: number | null;
  indexes: string[];
  seqScans: string[];
};

describe.skipIf(!RUN)("[ARC-PERF] Archivados con volumen (50k turnos, 5k archivados)", () => {
  let db: PrismaClient;
  let T: VolumeTenant;
  const rows: Row[] = [];
  const plans: Record<string, string> = {};

  beforeAll(async () => {
    db = ownerClient();
    const t0 = Date.now();
    T = await createVolumeTenant(db);
    // 40k turnos PASADOS (antes del rango del fixture, que arranca hace 35 días), cada uno en su instante: el parcial de
    // slot activo nunca choca. Archivados = CANCELLED + ARCHIVE + `cancelledAt` (Booking_close_trail_check y
    // Booking_archived_check), como los deja `archiveBookingInTx`.
    const now = Date.now();
    const start = now - 36 * DAY - EXTRA_BOOKINGS * 10 * MIN;
    const s = randomUUID().slice(0, 8);
    const data = Array.from({ length: EXTRA_BOOKINGS }, (_, i) => {
      const scheduledFor = new Date(start + i * 10 * MIN);
      const base = {
        tenantId: T.tenantId,
        patientId: T.patientIds[i % T.patientIds.length],
        practitionerId: T.practitionerId,
        serviceId: i % 3 === 0 ? T.secondServiceId : T.serviceId,
        scheduledFor,
        durationMin: 45,
        idempotencyKey: `perf-arc-${s}-${i}`,
      };
      if (i % ARCHIVED_EVERY === 0) {
        const at = new Date(now - Math.floor(((EXTRA_BOOKINGS - i) / EXTRA_BOOKINGS) * 365 * DAY) - i);
        return {
          ...base,
          status: "CANCELLED" as const,
          cancelledAt: at,
          cancelSource: "ARCHIVE",
          cancelledByUserId: T.userId,
          archivedAt: at,
          archivedByUserId: T.userId,
        };
      }
      if (i % 17 === 0) {
        return { ...base, status: "CANCELLED" as const, cancelledAt: scheduledFor, cancelSource: "STAFF", cancelledByUserId: T.userId };
      }
      return { ...base, status: "COMPLETED" as const };
    });
    for (let i = 0; i < data.length; i += 5_000) await db.booking.createMany({ data: data.slice(i, i + 5_000) });
    await db.$executeRawUnsafe(`ANALYZE "Booking"`);
    console.log(`[perf ARC] fixture (10k + ${EXTRA_BOOKINGS} turnos, 50k audit) en ${Math.round((Date.now() - t0) / 1000)} s`);
    asUser(T.userId);
  }, 600_000);

  afterAll(async () => {
    console.table(
      rows.map((r) => ({
        escenario: r.scenario,
        st: r.statements,
        tx: r.transactions,
        dbMs: r.dbMs,
        wallMs: r.wallMs,
        execMs: r.execMs ?? "",
        índices: r.indexes.join(","),
        seqScans: r.seqScans.join(","),
      })),
    );
    for (const [k, v] of Object.entries(plans)) console.log(`[perf ARC] plan ${k}:\n${v}`);
    if (OUT_DIR) {
      mkdirSync(OUT_DIR, { recursive: true });
      writeFileSync(
        join(OUT_DIR, "arc-archivados.json"),
        JSON.stringify(
          {
            measuredAt: new Date().toISOString(),
            role: process.env.PERF_ROLE ?? "app",
            rows: rows.map((r) => ({ scenario: r.scenario, runs: 1, statements: r.statements, transactions: r.transactions, dbMs: r.dbMs, wallMs: r.wallMs })),
            explain: rows.map(({ scenario, execMs, indexes, seqScans }) => ({ scenario, execMs, indexes, seqScans })),
          },
          null,
          2,
        ) + "\n",
      );
    }
    await T?.cleanup();
    await db?.$disconnect();
  }, 600_000);

  // ── EXPLAIN (mismo inline de parámetros que loaders.perf: literales sin tipo, así un Date toma el tipo de la columna) ─

  function inlineParams(query: string, params: unknown[]): string {
    const lit = (p: unknown): string => {
      if (p === null || p === undefined) return "NULL";
      if (typeof p === "number" || typeof p === "boolean") return String(p);
      const str = typeof p === "string" ? p.replace(/^(\d{4}-\d{2}-\d{2} [\d:.]+) UTC$/, "$1") : JSON.stringify(p);
      return `'${str.replace(/'/g, "''")}'`;
    };
    return query.replace(/\$(\d+)\b/g, (_, n: string) => lit(params[Number(n) - 1]));
  }
  const walk = (n: PlanNode, f: (n: PlanNode) => void) => {
    f(n);
    (n.Plans ?? []).forEach((c) => walk(c, f));
  };
  function indexesOf(root: PlanNode): string[] {
    const out = new Set<string>();
    walk(root, (n) => n["Index Name"] && out.add(n["Index Name"]));
    return [...out];
  }
  /** Seq Scans de Booking de más de 500 filas (los chicos son elección legítima del planner). */
  function bookingSeqScans(root: PlanNode): string[] {
    const out = new Set<string>();
    walk(root, (n) => {
      if (n["Node Type"] === "Seq Scan" && (n["Actual Rows"] ?? 0) * (n["Actual Loops"] ?? 1) > 500) out.add(n["Relation Name"] ?? "?");
    });
    return [...out];
  }
  async function explain(sql: string) {
    const json = await db.$queryRawUnsafe<{ "QUERY PLAN": unknown }[]>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
    const text = await db.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`);
    const plan = (json[0]["QUERY PLAN"] as { Plan: PlanNode; "Execution Time": number }[])[0];
    return { root: plan.Plan, execMs: Math.round(plan["Execution Time"] * 10) / 10, text: text.map((r) => r["QUERY PLAN"]).join("\n") };
  }
  /** La sentencia SELECT medida (la única de la lista / del resumen). */
  function selectOf(m: Measurement): QueryEvent {
    // La de Archivados (no la de `getActor`, que también entra en la medición de la action).
    const q = m.slowest.find((e) => /^\s*(SELECT|WITH)/i.test(e.query) && /"archivedAt"/.test(e.query));
    if (!q) throw new Error("no hubo SELECT medido");
    return q;
  }
  async function record(scenario: string, m: Measurement, q: QueryEvent | null): Promise<Row> {
    let execMs: number | null = null;
    let indexes: string[] = [];
    let seqScans: string[] = [];
    if (q) {
      const e = await explain(inlineParams(q.query, JSON.parse(q.params) as unknown[]));
      execMs = e.execMs;
      indexes = indexesOf(e.root);
      seqScans = bookingSeqScans(e.root);
      plans[scenario] = e.text;
    }
    const row: Row = { scenario, statements: m.statements, transactions: m.transactions, dbMs: m.dbMs, wallMs: m.wallMs, execMs, indexes, seqScans };
    rows.push(row);
    return row;
  }

  // ── [ARC-PERF1] lista y resumen ─────────────────────────────────────────────────────────────────────────────────────

  it("[ARC-PERF1] lista de turnos archivados «all» (página 1 y 2) y resumen: 1 tx · 1 sentencia, EXPLAIN bajo el techo", async () => {
    asUser(T.userId);
    await listArchived({ kind: "booking" }); // warm-up (planner y caché de módulos)
    // Como [ARC-K11]: la action suma exactamente 1 tx y 1 sentencia sobre resolver el actor (`getActor`, lo paga
    // cualquier action y no es de Archivados).
    const actorCost = (await measure(() => getActor())).m;
    const p1 = await measure(() => listArchived({ kind: "booking" }));
    expect(p1.result.ok).toBe(true);
    if (!p1.result.ok) return;
    expect(p1.result.data.rows).toHaveLength(50);
    expect(p1.result.data.nextCursor).not.toBeNull();
    const at = p1.result.data.rows.map((r) => +new Date(r.archivedAt));
    expect([...at].sort((a, b) => b - a)).toEqual(at);
    expect(p1.m.statements - actorCost.statements).toBe(1);
    expect(p1.m.transactions - actorCost.transactions).toBe(1);
    const r1 = await record("arc.listArchived.booking.p1", p1.m, selectOf(p1.m));
    expect(r1.execMs!).toBeLessThan(LIST_EXEC_MS);

    const p2 = await measure(() => listArchived({ kind: "booking", cursor: p1.result.ok ? p1.result.data.nextCursor : null }));
    expect(p2.result.ok).toBe(true);
    if (!p2.result.ok) return;
    expect(p2.result.data.rows).toHaveLength(50);
    expect(+new Date(p2.result.data.rows[0].archivedAt)).toBeLessThanOrEqual(at[at.length - 1]);
    expect(p2.m.statements - actorCost.statements).toBe(1);
    expect(p2.m.transactions - actorCost.transactions).toBe(1);
    const r2 = await record("arc.listArchived.booking.p2", p2.m, selectOf(p2.m));
    expect(r2.execMs!).toBeLessThan(LIST_EXEC_MS);

    await getArchivedSummary();
    const sum = await measure(() => getArchivedSummary());
    expect(sum.result.ok).toBe(true);
    if (!sum.result.ok) return;
    expect(sum.result.data.kinds.find((k) => k.kind === "booking")?.count).toBe(EXTRA_BOOKINGS / ARCHIVED_EVERY);
    expect(sum.m.statements - actorCost.statements).toBe(1);
    expect(sum.m.transactions - actorCost.transactions).toBe(1);
    const rs = await record("arc.getArchivedSummary", sum.m, selectOf(sum.m));
    expect(rs.execMs!).toBeLessThan(LIST_EXEC_MS);
  });

  it("[ARC-PERF1] lista de turnos archivados «own» (los del profesional): 1 sentencia, EXPLAIN bajo el techo", async () => {
    const m = await measure(() =>
      runWithRls(T.tenantId, (tx) =>
        bookingArea.listInTx(
          tx,
          { tenantId: T.tenantId, scope: "own", practitionerId: T.practitionerId } as Parameters<typeof bookingArea.listInTx>[1],
          { cursor: null, limit: 50 },
        ),
      ),
    );
    expect(m.result).toHaveLength(51); // limit + 1 (el núcleo corta y arma el cursor)
    expect(m.m.statements).toBe(1);
    const r = await record("arc.listInTx.booking.own", m.m, selectOf(m.m));
    expect(r.execMs!).toBeLessThan(LIST_EXEC_MS);
  });

  // ── [ARC-PERF2] archiveBooking +0 contra el deleteBooking de antes ──────────────────────────────────────────────────

  it("[ARC-PERF2] `archiveBooking` ≤ sentencias del `deleteBooking` de antes de BC4 (C-ARC10), con volumen", async () => {
    asUser(T.userId);
    const seed = async (k: number) =>
      db.booking.create({
        data: {
          tenantId: T.tenantId,
          patientId: T.patientIds[(k * 7) % T.patientIds.length],
          practitionerId: T.practitionerId,
          serviceId: T.serviceId,
          scheduledFor: new Date(Date.now() + 60 * DAY + k * 3 * 3_600_000 + 7 * MIN),
          durationMin: 45,
          status: "CONFIRMED",
          idempotencyKey: randomUUID(),
        },
      });
    // Warm-up del camino (caché de módulos e `import()` del núcleo).
    const w = await seed(1);
    expect((await archiveBooking(w.id, w.updatedAt.toISOString())).ok).toBe(true);

    const b = await seed(2);
    const a = await measure(() => archiveBooking(b.id, b.updatedAt.toISOString()));
    expect(a.result.ok).toBe(true);
    const after = await db.booking.findUniqueOrThrow({ where: { id: b.id } });
    expect(after.status).toBe("CANCELLED");
    expect(after.cancelSource).toBe("ARCHIVE");
    expect(after.archivedAt).not.toBeNull();
    await record("arc.archiveBooking", a.m, null);

    // BC4 ZF1: el `deleteBooking` deprecado (que delegaba) salió con [ARC-G5]; ya no hay un «delegado» que medir.

    expect(a.m.statements).toBeLessThanOrEqual(DELETE_BOOKING_PRE_BC4.statements);
    expect(a.m.transactions).toBeLessThanOrEqual(DELETE_BOOKING_PRE_BC4.transactions);
  });

  // ── [ARC-PERF3] lectores con el predicado nuevo ─────────────────────────────────────────────────────────────────────

  it("[ARC-PERF3] «turno conmigo» sigue en `Booking_hcr_mine_idx` con `archivedAt IS NULL` (EXPLAIN con volumen)", async () => {
    const ids = T.patientIds.slice(0, 20);
    const q = Prisma.sql`SELECT b."patientId" FROM "Booking" b
       WHERE b."tenantId" = ${T.tenantId} AND b."practitionerId" = ${T.practitionerId}
         AND b."patientId" IS NOT NULL AND b."patientId" = ANY(${ids}::text[])
         AND b."status" <> 'CANCELLED'
         AND ${notLapsedPublicHoldSql(new Date(), "b")}`;
    // Mismo SQL que `patientsLinkedToPractitioner` (lib/visibility.ts, rama de turnos), inlineado para el EXPLAIN.
    const sql = inlineParams(
      q.text,
      q.values.map((v) => (Array.isArray(v) ? `{${v.join(",")}}` : v instanceof Date ? v.toISOString() : v)),
    );
    const e = await explain(sql);
    plans["arc.hcrMine"] = e.text;
    rows.push({ scenario: "arc.hcrMine", statements: 1, transactions: 0, dbMs: 0, wallMs: 0, execMs: e.execMs, indexes: indexesOf(e.root), seqScans: bookingSeqScans(e.root) });
    expect(indexesOf(e.root)).toContain("Booking_hcr_mine_idx");
    expect(bookingSeqScans(e.root)).not.toContain("Booking");
  });

  it("[ARC-PERF3] la semana de la agenda (`listBookingsInRange`) no hace Seq Scan de Booking con el predicado de archivado", async () => {
    asUser(T.userId);
    const anchor = new Date();
    const monday = new Date(localToARIso(`${toARDateKey(anchor)}T00:00:00`));
    monday.setTime(monday.getTime() - ((toARDow(anchor) + 6) % 7) * DAY);
    const w = { from: monday, to: new Date(monday.getTime() + 7 * DAY) };
    await listBookingsInRange(w);
    const m = await measure(() => listBookingsInRange(w));
    const q = m.m.slowest.find((e) => /"Booking"/.test(e.query) && /^\s*SELECT/i.test(e.query));
    expect(q).toBeTruthy();
    const r = await record("arc.listBookingsInRange.week", m.m, q ?? null);
    expect(r.seqScans).not.toContain("Booking");
  });
});

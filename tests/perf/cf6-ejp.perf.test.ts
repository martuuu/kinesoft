/**
 * CF6a W4 · EJP-PERF (`wip-20/cf6-design-a.md` §A.8, `[CF6-EJP-PERF1]`; W2-REV-3; INT-W3 «Para W4 · Perf»).
 *
 * Qué fija, con el query-counter de las suites de perf (statements sin BEGIN/COMMIT, sin el `set_config` de RLS ni el
 * ping del pool) y los símbolos REALES con `getActor()` real (solo se mockean la cookie, `next/cache` y Storage):
 *
 *   [CF6-EJP-PERF1] la biblioteca (lo mismo que mide `loaders.perf` «biblioteca»: `listExercises({})`,
 *     `loadFilterFacets()`, `listAllTags()`, `gatingForActor()`, `getActor()`) NO suma sentencias para un Profesional por
 *     ejercicios «Solo yo» de sus colegas: medido antes y después de sembrar privados ajenos, mismo número. El Titular sí
 *     paga +1 (C-EJP6: `authorName` de la lista vía `exerciseAuthorStatesInTx`, solo para quien ve todo). El «antes de
 *     CF6» no se puede medir (M37 ya está en el Docker). La comparación contra la referencia versionada (`pf.json`
 *     «biblioteca» = 14, PF-M) va en `loaders.perf` («biblioteca.pro», MISMO fixture de volumen: 14 = 14 el 17-nov), no
 *     acá: este fixture es CLINICA (catálogo global con etiquetas y patologías) y el de volumen es INDIVIDUAL con 30
 *     propios sin etiquetas, así que acá corren 2 lecturas de relaciones (Tag / Condition por id) que Prisma omite
 *     cuando la relación viene vacía. Medido el 17-nov: Profesional 16 / 4 tx, Titular 17 / 4 tx.
 *   [CF6-EJP-PERF2] W2-REV-3 (a), EJP-EX-D3: `getExercise` cuesta +1 (y solo +1) cuando un Profesional mira un ejercicio
 *     «Todo el consultorio» de un colega (estado del autor para `readOnlyReason`); el suyo no lo paga.
 *   [CF6-EJP-PERF3] W2-REV-3 (b), EJP-ARC-H1: Archivados › ejercicios propios en alcance `all` (Titular) = 1 sentencia
 *     si la página solo tiene los suyos y 1 + 1 si hay de otro autor; en alcance `own` (Profesional), 1 siempre. Siempre
 *     1 tx sobre resolver el actor.
 *   [CF6-EJP-PERF4] plantillas con «Solo yo» (EJP-TPL-H2): alta de plantilla y prefill con techo medido; el prefill de un
 *     tercero sobre una plantilla con el privado de otro paga +2 (ids que no ve + nombre del autor); el plan desde la
 *     plantilla se crea en 1 tx y ≤ 60 sentencias dentro (`BUDGET.createPlanInTx` de `plans.perf`, C-CZP4).
 *   [CF6-EJP-PERF5] Configuración no carga el historial de la multa (MH-U-D2, C-MH1): `loadConfiguracionPage` cuesta lo
 *     mismo con 1 versión que con 12 y ninguna sentencia es la del historial; el historial («Ver cambios») es 1 tx con 1
 *     sentencia de datos sobre el actor y las capacidades.
 *
 * Reportes ([REP-B1] ≤ 5 tx / ≤ 4 sentencias por bloque, y [CF6-RC-S4] 4 sentencias del bloque de cargos) ya los fijan
 * `tests/integration/rep-budget.test.ts` y `tests/integration/cf6-rc.test.ts` con datos de Reportes: acá no se duplican
 * (EJP-PERF los corre y lo asienta en `wip-20/cf6a-hallazgos.md`).
 *
 * Fixture chico y propio (un consultorio CLINICA efímero: Titular + 2 Profesionales, ~40 ejercicios propios): el costo en
 * sentencias de estos lectores no depende del volumen (la lista y las facetas son 1 sentencia cada una con o sin filas);
 * el volumen de la biblioteca ya lo cubre `loaders.perf`.
 *
 *   PERF_OUT_DIR=<scratchpad> npm run test:perf -- cf6-ejp
 *
 * Con `PERF_OUT_DIR` escribe `<PERF_OUT_DIR>/cf6-ejp.json` (filas `ejp.*`, sin referencia versionada: `compare.ts` las
 * informa como nuevas). Sin `PERF_OUT_DIR` solo imprime la tabla: no ensucia el árbol.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

// El detalle firma las imágenes con el admin client de Supabase: Storage fake, como `cf6-ejp-ex` (sin red).
vi.mock("@/lib/supabase/admin", async () => {
  const { storageFake } = await import("@/tests/helpers/storage-fake");
  return { getSupabaseAdminClient: () => storageFake.client() };
});

import { isPoolPing, measure, type Measurement, type QueryEvent } from "@/tests/helpers/query-counter";
import { storageFake } from "@/tests/helpers/storage-fake";
import { getExercise, listAllTags, listExercises, loadFilterFacets } from "@/lib/exercises";
import { gatingForActor } from "@/lib/plan-gating";
import { getActor } from "@/lib/session";
import { capabilitiesForActor } from "@/lib/authz";
import { listArchived } from "@/lib/archive";
import { createPlanTemplate, getTemplatePrefill } from "@/lib/plan-templates";
import { createPlan, previewPlan } from "@/lib/plans";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { loadConfiguracionPage } from "@/lib/configuracion-page-loader";
import { setAbsenceFeeRule } from "@/lib/absence-fee-rules";
import { getAbsenceFeeRuleHistory } from "@/lib/absence-fee-history";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.PERF_IT === "1";
const OUT_DIR = process.env.PERF_OUT_DIR;

/**
 * Techos. Los «medidos» son lo que dio HEAD d0317bd (17-nov, Docker local, rol app) en la primera corrida de EJP-PERF:
 * subir uno es una decisión con su motivo, no un ajuste para pasar.
 */
const BUDGET = {
  /**
   * `plans.perf` `BUDGET.createPlanInTx` (§5 de PLANES; C-CZP4 «sigue en 60»). CF6d QF-LK (ZA-2): la primitiva del archivo
   * pasó a 2 sentencias (advisory + lectura `FOR KEY SHARE`): el plan desde la plantilla mide 37 adentro (antes 36).
   */
  createPlanInTx: 60,
  createPlanTx: 1,
  /** Medido 7 (6 en la tx + `getActor`): el alta de una plantilla con 3 ejercicios (uno «Solo yo» propio) como Profesional. */
  createPlanTemplate: 7,
  /** Medido 8: prefill de la plantilla por su autor (ve todos sus ids: 0 sentencias de C-EJP8). */
  templatePrefillAuthor: 8,
  /** EJP-TPL-H2: +1 (`privateExerciseBlockersInTx`) por ids que no ve, +1 más si alguno es privado ajeno vivo. */
  templatePrefillForeignPrivateExtra: 2,
} as const;

type Row = { scenario: string; statements: number; transactions: number; dbMs: number; wallMs: number; inTx?: number[]; note?: string };

/** Lunes y jueves 10:00 AR (C6: 0=Dom), como `cf6-ejp-tpl`. */
const LUN_JUE_10 = {
  v: 1 as const,
  frequency: "weekly" as const,
  slots: [
    { dow: 1 as const, startMin: 600 },
    { dow: 4 as const, startMin: 600 },
  ],
};

function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) => {
    switch (r.defaultResolution) {
      case "move":
        return { index: r.index, kind: "move", at: r.suggestion };
      case "adopt":
        return { index: r.index, kind: "adopt", bookingId: r.flags.duplicate!.bookingId, expectedUpdatedAt: r.flags.duplicate!.updatedAt };
      default:
        return { index: r.index, kind: r.defaultResolution };
    }
  });
}

/** Eventos de la última `measure()` (el recorder global los conserva hasta la próxima medición; ver `plans.perf`). */
function lastEvents(): QueryEvent[] {
  return (globalThis as unknown as { __kineQueryRecorder?: { events: QueryEvent[] } }).__kineQueryRecorder?.events ?? [];
}
const isTxMark = (q: string) => /^(BEGIN|COMMIT|ROLLBACK)\b/i.test(q.trim());
const isGuc = (q: string) => /set_config\('app\.current_tenant_id'/.test(q) || isPoolPing(q);
/** Sentencias dentro de cada tx (BEGIN..COMMIT), en orden. Válido para un flujo secuencial (las escrituras medidas). */
function inTxBreakdown(): number[] {
  const out: number[] = [];
  let cur: number | null = null;
  for (const e of lastEvents()) {
    const q = e.query.trim();
    if (/^BEGIN\b/i.test(q)) cur = 0;
    else if (/^(COMMIT|ROLLBACK)\b/i.test(q)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else if (!isTxMark(q) && !isGuc(q) && cur !== null) cur++;
  }
  return out;
}

describe.skipIf(!RUN)("[CF6-EJP-PERF] ejercicios por autor, plantillas y Configuración: sentencias", () => {
  let db: PrismaClient;
  let K: EphemeralTenant; // Titular = K.userId
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  const rows: Row[] = [];
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase();

  const ex = async (o: { by: string | null; audience?: "AUTHOR" | "TENANT"; archived?: boolean; name?: string }) =>
    db.exercise.create({
      data: {
        slug: `cf6ejpperf-${uniqueSuffix()}`,
        name: o.name ?? `EJPPERF ${s} ${uniqueSuffix()}`,
        tenantId: K.tenantId,
        createdById: o.by,
        audience: o.audience ?? "TENANT",
        defaultSets: 2,
        defaultReps: 12,
        ...(o.archived ? { archivedAt: new Date(), archivedByUserId: o.by ?? K.userId } : {}),
      },
      select: { id: true, slug: true, name: true },
    });

  function record(scenario: string, m: Measurement, extra: Partial<Row> = {}): Row {
    const row: Row = { scenario, statements: m.statements, transactions: m.transactions, dbMs: m.dbMs, wallMs: m.wallMs, ...extra };
    rows.push(row);
    return row;
  }

  /** Warm-up + 1 medición (los conteos son deterministas; el wall-clock es informativo). */
  async function warmMeasure<T>(fn: () => Promise<T>) {
    await fn();
    return measure(fn);
  }

  const biblioteca = () => Promise.all([listExercises({}), loadFilterFacets(), listAllTags(), gatingForActor(), getActor()]);

  beforeAll(async () => {
    db = ownerClient();
    storageFake.installFetch();
    K = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
    A = await addPractitioner(db, K);
    B = await addPractitioner(db, K);
    // El servicio de la factory es del Titular: A y B lo atienden (= `cf6-ejp-tpl`).
    for (const p of [A, B]) {
      await db.practitionerService.create({
        data: { tenantId: K.tenantId, practitionerId: p.practitionerId, serviceId: K.serviceId, enabled: true, visibility: "PRIVATE" },
      });
    }
    // Biblioteca de partida: «Todo el consultorio» de los tres y «Solo yo» SOLO de A (lo que A ve igual antes y después).
    for (let i = 0; i < 8; i++) await ex({ by: A.userId });
    for (let i = 0; i < 4; i++) await ex({ by: A.userId, audience: "AUTHOR" });
    for (let i = 0; i < 8; i++) await ex({ by: B.userId });
    for (let i = 0; i < 6; i++) await ex({ by: K.userId });
    for (let i = 0; i < 2; i++) await ex({ by: null }); // propios de antes de M37 (sin autor)
  }, 600_000);

  afterAll(async () => {
    console.table(rows.map((r) => ({ escenario: r.scenario, st: r.statements, tx: r.transactions, inTx: r.inTx?.join("+") ?? "", dbMs: r.dbMs, wallMs: r.wallMs, nota: r.note ?? "" })));
    if (OUT_DIR) {
      mkdirSync(OUT_DIR, { recursive: true });
      writeFileSync(
        join(OUT_DIR, "cf6-ejp.json"),
        JSON.stringify({ measuredAt: new Date().toISOString(), role: process.env.PERF_ROLE ?? "app", rows: rows.map((r) => ({ ...r, runs: 1 })) }, null, 2) + "\n",
      );
    }
    storageFake.uninstallFetch();
    storageFake.reset();
    await K?.cleanup();
    await db?.$disconnect();
  }, 600_000);

  // ── [CF6-EJP-PERF1] biblioteca ────────────────────────────────────────────────────────────────────────────────────

  it("[CF6-EJP-PERF1] la biblioteca no suma sentencias para un Profesional por los «Solo yo» de sus colegas", async () => {
    asUser(A.userId);
    const proBefore = await warmMeasure(biblioteca);
    asUser(K.userId);
    const titBefore = await warmMeasure(biblioteca);

    // Privados ajenos para los dos: de B y del Titular (A no los ve; el Titular ve los de B, y los de A desde el inicio).
    for (let i = 0; i < 5; i++) await ex({ by: B.userId, audience: "AUTHOR" });
    for (let i = 0; i < 3; i++) await ex({ by: K.userId, audience: "AUTHOR" });

    asUser(A.userId);
    const proAfter = await warmMeasure(biblioteca);
    asUser(K.userId);
    const titAfter = await warmMeasure(biblioteca);

    record("ejp.biblioteca.pro", proAfter.m, { note: `antes de sembrar privados de B y del Titular: ${proBefore.m.statements}` });
    record("ejp.biblioteca.titular", titAfter.m, { note: `con privados ajenos (de A desde el inicio): antes ${titBefore.m.statements}` });

    // Efecto observable: A ve sus «Solo yo» y ninguno ajeno; el Titular ve los de A y los de B con nombre del autor.
    const [proRows] = proAfter.result;
    const [titRows] = titAfter.result;
    const own = proRows.filter((r) => r.isPrivate);
    expect(own.filter((r) => r.audience === "AUTHOR").every((r) => r.isMine)).toBe(true);
    expect(own.filter((r) => r.audience === "AUTHOR")).toHaveLength(4);
    expect(titRows.filter((r) => r.isPrivate && r.audience === "AUTHOR")).toHaveLength(12);
    expect(titRows.filter((r) => r.audience === "AUTHOR" && !r.isMine).every((r) => r.authorName !== null)).toBe(true);

    // La regla: el Profesional paga lo mismo con o sin privados de colegas, y no más que el Titular sin la lectura del
    // autor. El Titular ya pagaba el +1 antes (los «Solo yo» de A son ajenos para él): sigue igual.
    expect(proAfter.m.statements).toBe(proBefore.m.statements);
    expect(proAfter.m.transactions).toBe(proBefore.m.transactions);
    expect(titAfter.m.statements).toBe(titBefore.m.statements);
    expect(proAfter.m.statements).toBe(titAfter.m.statements - 1);
    expect(proAfter.m.transactions).toBeLessThanOrEqual(titAfter.m.transactions);

    console.info(
      `[CF6-EJP-PERF1] biblioteca: Profesional ${proAfter.m.statements} st / ${proAfter.m.transactions} tx · Titular ${titAfter.m.statements} / ${titAfter.m.transactions}`,
    );
  });

  // ── [CF6-EJP-PERF2] W2-REV-3 (a): getExercise ─────────────────────────────────────────────────────────────────────

  it("[CF6-EJP-PERF2] getExercise: +1 solo cuando un Profesional mira un «Todo el consultorio» de un colega (EJP-EX-D3)", async () => {
    const mine = await ex({ by: A.userId });
    const colleague = await ex({ by: B.userId });
    const titulars = await ex({ by: K.userId });
    const orphan = await ex({ by: null });

    asUser(A.userId);
    const own = await warmMeasure(() => getExercise(mine.slug));
    const ofB = await warmMeasure(() => getExercise(colleague.slug));
    const ofTitular = await warmMeasure(() => getExercise(titulars.slug));
    const noAuthor = await warmMeasure(() => getExercise(orphan.slug));
    record("ejp.getExercise.pro.own", own.m);
    record("ejp.getExercise.pro.colleague", ofB.m, { note: "EJP-EX-D3: estado del autor para readOnlyReason" });
    record("ejp.getExercise.pro.titular", ofTitular.m);
    record("ejp.getExercise.pro.noAuthor", noAuthor.m);

    // Efecto observable: el suyo se edita; el del colega no, con `notAuthor` (el autor administra).
    expect(own.result).toMatchObject({ isMine: true, canEdit: true, readOnlyReason: null });
    expect(ofB.result).toMatchObject({ isMine: false, canEdit: false });
    expect(ofB.result?.readOnlyReason).not.toBeNull();

    expect(ofB.m.statements - own.m.statements).toBe(1);
    expect(ofTitular.m.statements - own.m.statements).toBe(1);
    expect(ofB.m.transactions).toBe(own.m.transactions);
    // Sin autor no hay a quién leer: 0 de más.
    expect(noAuthor.m.statements).toBe(own.m.statements);
  });

  // ── [CF6-EJP-PERF3] W2-REV-3 (b): Archivados › ejercicios propios ─────────────────────────────────────────────────

  it("[CF6-EJP-PERF3] Archivados de ejercicios: `all` = 1 sentencia con solo los propios y 1 + 1 con otro autor; `own` = 1", async () => {
    asUser(K.userId);
    await ex({ by: K.userId, archived: true });
    await ex({ by: K.userId, archived: true });
    await listArchived({ kind: "ownExercise" }); // warm-up
    const actorTit = (await measure(() => getActor())).m;
    const onlyMine = await measure(() => listArchived({ kind: "ownExercise" }));
    expect(onlyMine.result.ok).toBe(true);

    await ex({ by: A.userId, archived: true });
    await ex({ by: B.userId, archived: true, audience: "AUTHOR" });
    const withOthers = await measure(() => listArchived({ kind: "ownExercise" }));
    expect(withOthers.result.ok).toBe(true);
    if (withOthers.result.ok) {
      // Efecto observable: el del autor que administra no se restaura desde el Titular (C-EJP9), con su motivo.
      expect(withOthers.result.data.rows.some((r) => r.canRestore === false && r.blockedReason)).toBe(true);
    }

    asUser(A.userId);
    await listArchived({ kind: "ownExercise" });
    const actorA = (await measure(() => getActor())).m;
    const own = await measure(() => listArchived({ kind: "ownExercise" }));
    expect(own.result.ok).toBe(true);
    if (own.result.ok) expect(own.result.data.rows).toHaveLength(1);

    record("ejp.archived.all.onlyMine", onlyMine.m, { note: `getActor = ${actorTit.statements}` });
    record("ejp.archived.all.withOthers", withOthers.m, { note: "EJP-ARC-H1: + exerciseAuthorStatesInTx" });
    record("ejp.archived.own.pro", own.m, { note: `getActor = ${actorA.statements}` });

    expect(onlyMine.m.statements - actorTit.statements).toBe(1);
    expect(withOthers.m.statements - actorTit.statements).toBe(2);
    expect(own.m.statements - actorA.statements).toBe(1);
    for (const [m, a] of [[onlyMine.m, actorTit], [withOthers.m, actorTit], [own.m, actorA]] as const) {
      expect(m.transactions - a.transactions).toBe(1);
    }
  });

  // ── [CF6-EJP-PERF4] plantillas con «Solo yo» y plan desde plantilla ───────────────────────────────────────────────

  it("[CF6-EJP-PERF4] plantilla con un «Solo yo»: alta y prefill con techo; el plan desde la plantilla en 1 tx y ≤ 60", async () => {
    const aPriv = await ex({ by: A.userId, audience: "AUTHOR" });
    const aShared = await ex({ by: A.userId });
    const bShared = await ex({ by: B.userId });

    asUser(A.userId);
    const name = `Plantilla perf ${s}`;
    const created = await measure(() => createPlanTemplate({ name, totalSessions: 2, exerciseIds: [aPriv.id, aShared.id, bShared.id] }));
    expect(created.result.ok).toBe(true);
    if (!created.result.ok) return;
    const templateId = created.result.data.id;
    record("ejp.createPlanTemplate.pro", created.m, { inTx: inTxBreakdown() });
    expect((await db.planTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { exerciseIds: true } })).exerciseIds).toEqual([
      aPriv.id,
      aShared.id,
      bShared.id,
    ]);
    expect(created.m.statements).toBeLessThanOrEqual(BUDGET.createPlanTemplate);
    expect(created.m.transactions).toBe(1);

    const preA = await warmMeasure(() => getTemplatePrefill(templateId));
    asUser(B.userId);
    const preB = await warmMeasure(() => getTemplatePrefill(templateId));
    record("ejp.templatePrefill.author", preA.m);
    record("ejp.templatePrefill.thirdWithPrivate", preB.m, { note: "EJP-TPL-H2: privateExerciseBlockersInTx + liveTenantExerciseIdsInTx" });
    expect(preA.result.ok && preB.result.ok).toBe(true);
    if (!preA.result.ok || !preB.result.ok) return;
    expect(preA.result.data.exercises.map((e) => e.exerciseId)).toEqual([aPriv.id, aShared.id, bShared.id]);
    expect(preB.result.data.exercises.map((e) => e.exerciseId)).toEqual([aShared.id, bShared.id]);
    expect(preB.result.data.privateDropped?.count).toBe(1);
    expect(preA.m.statements).toBeLessThanOrEqual(BUDGET.templatePrefillAuthor);
    expect(preB.m.statements - preA.m.statements).toBe(BUDGET.templatePrefillForeignPrivateExtra);

    // B crea el plan desde la plantilla con lo que le cargó el prefill (sin el privado de A).
    const pB = await addPatient(db, K, { assignedPractitionerId: B.practitionerId });
    const draft: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId: pB,
      discipline: "KINESIOLOGY",
      practitionerId: B.practitionerId,
      serviceId: K.serviceId,
      locationId: null,
      schedule: LUN_JUE_10,
      startDayKey: "2030-05-06",
      totalSessions: 2,
      pricing: null,
      rows: [],
      stateToken: "x",
      templateId,
      exercises: preB.result.data.exercises.map((e) => ({ exerciseId: e.exerciseId, sets: e.sets, reps: e.reps })),
    };
    const pv = await previewPlan(draft);
    if (!pv.ok) throw new Error(`preview: ${pv.error}`);
    const plan = await measure(() => createPlan({ ...draft, stateToken: pv.preview.stateToken, rows: acceptDefaults(pv.preview) }));
    const inTx = inTxBreakdown();
    record("ejp.createPlan.fromTemplate", plan.m, { inTx });
    expect(plan.result).toMatchObject({ ok: true });
    if (!plan.result.ok || !("programId" in plan.result)) return;
    expect((await db.treatmentProgram.findUniqueOrThrow({ where: { id: plan.result.programId } })).templateId).toBe(templateId);
    expect(plan.m.transactions).toBe(BUDGET.createPlanTx);
    expect(inTx).toHaveLength(1);
    expect(inTx[0]).toBeLessThanOrEqual(BUDGET.createPlanInTx);
  });

  // ── [CF6-EJP-PERF5] Configuración y el historial de la multa ──────────────────────────────────────────────────────

  it("[CF6-EJP-PERF5] Configuración no lee el historial de la multa; «Ver cambios» = 1 tx con 1 sentencia de datos", async () => {
    const RULE = { active: true, amountKind: "FIXED" as const, fixedCents: 500_000, percentBps: null, onNoShow: true, onLateCancel: true, chargeViaMp: false };
    /** Marca del SELECT del historial (`loadAbsenceFeeRuleHistoryInTx`): la única lectura que arma `closedKind`. */
    const isHistorySql = (q: string) => /'closedKind'/.test(q);
    const load = async (userId: string) => {
      asUser(userId);
      const actor = await getActor();
      const caps = await capabilitiesForActor(actor);
      await loadConfiguracionPage(actor, caps); // warm-up
      const r = await measure(() => loadConfiguracionPage(actor, caps));
      return { m: r.m, history: lastEvents().filter((e) => isHistorySql(e.query)).length };
    };

    // 1 versión del consultorio y 1 de A.
    asUser(K.userId);
    let clinicOpen = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: null, ...RULE });
    if (!clinicOpen.ok || !clinicOpen.data.id) throw new Error(`setup: ${JSON.stringify(clinicOpen)}`);
    asUser(A.userId);
    let proOpen = await setAbsenceFeeRule({ practitionerId: A.practitionerId, expectedOpenId: null, ...RULE });
    if (!proOpen.ok || !proOpen.data.id) throw new Error(`setup: ${JSON.stringify(proOpen)}`);
    const titOne = await load(K.userId);
    const proOne = await load(A.userId);

    // 11 cambios más en cada alcance (12 versiones): el loader tiene que costar lo mismo.
    for (let i = 1; i <= 11; i++) {
      asUser(K.userId);
      clinicOpen = await setAbsenceFeeRule({ practitionerId: null, expectedOpenId: clinicOpen.ok ? clinicOpen.data.id! : null, ...RULE, fixedCents: 500_000 + i * 1_000 });
      if (!clinicOpen.ok) throw new Error(`setup: ${clinicOpen.error}`);
      asUser(A.userId);
      proOpen = await setAbsenceFeeRule({ practitionerId: A.practitionerId, expectedOpenId: proOpen.ok ? proOpen.data.id! : null, ...RULE, fixedCents: 300_000 + i * 1_000 });
      if (!proOpen.ok) throw new Error(`setup: ${proOpen.error}`);
    }
    expect(await db.absenceFeeRule.count({ where: { tenantId: K.tenantId } })).toBe(24);
    const titMany = await load(K.userId);
    const proMany = await load(A.userId);
    record("ejp.configuracion.titular", titMany.m, { note: `con 1 versión: ${titOne.m.statements}` });
    record("ejp.configuracion.pro", proMany.m, { note: `con 1 versión: ${proOne.m.statements}` });

    for (const x of [titOne, proOne, titMany, proMany]) expect(x.history).toBe(0);
    expect(titMany.m.statements).toBe(titOne.m.statements);
    expect(titMany.m.transactions).toBe(titOne.m.transactions);
    expect(proMany.m.statements).toBe(proOne.m.statements);
    expect(proMany.m.transactions).toBe(proOne.m.transactions);

    // «Ver cambios»: la action sola. Sobre `getActor` + `capabilitiesForActor` (lo que paga cualquier action con gate):
    // 1 tx y 1 sentencia, la del historial (C-MH1: «UNA sentencia de datos»).
    for (const [who, practitionerId] of [[K.userId, null], [A.userId, A.practitionerId]] as const) {
      asUser(who);
      await getAbsenceFeeRuleHistory({ practitionerId });
      const gate = await measure(async () => capabilitiesForActor(await getActor()));
      const h = await measure(() => getAbsenceFeeRuleHistory({ practitionerId }));
      expect(h.result.ok).toBe(true);
      if (h.result.ok) expect(h.result.data.entries.length).toBeGreaterThanOrEqual(12);
      const historyStatements = lastEvents().filter((e) => isHistorySql(e.query)).length;
      record(`ejp.absenceFeeHistory.${practitionerId ? "pro" : "clinic"}`, h.m, { note: `gate = ${gate.m.statements}` });
      expect(historyStatements).toBe(1);
      expect(h.m.statements - gate.m.statements).toBe(1);
      expect(h.m.transactions - gate.m.transactions).toBe(1);
    }
  });
});

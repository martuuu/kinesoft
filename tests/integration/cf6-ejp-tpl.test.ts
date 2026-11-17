/**
 * CF6a · EJP-T (W1) → EJP-TPL (W2) · plantillas con el «Solo yo» de un colega: se marca, se conserva al guardar, no se
 * carga al aplicar y se avisa; el autor sí lo usa en su plan (ADR-053; `wip-20/cf6-design-a.md` §A.0 ítem 4, §A.4, §A.8).
 *
 * Contrato que la suite fija (literal de §A.4):
 *   - C-EJP8 · plantillas. `PlanTemplateDetail.exercises[]` suma `privateOf: string | null` (con valor, `name` es
 *     `"Ejercicio privado"` y `assignable` es `false`). `PlanTemplatePrefill` suma `privateDropped: { count: number;
 *     authors: string[] }`. `PlanRefsInput` suma `existingExerciseIds?`: un id que ya estaba en la plantilla se acepta si
 *     es de este consultorio y no está archivado, aunque el actor no lo vea; un id nuevo exige
 *     `assignableExerciseWhere(gate)`. El drawer conserva al guardar los ids con `privateOf`. El motor sigue filtrando
 *     los de la plantilla al crear el plan (`:296-298`). `plans-engine-internal.ts:217` pasa
 *     `exerciseViewerOf(actor, actor.membership)`.
 *
 * Fixture: B arma su plantilla con un ejercicio «Todo el consultorio» de A y uno propio; después A pasa el suyo a «Solo
 * yo» («Plantilla de un colega: se lista como «Privado de X»; al aplicar no se carga y se avisa; al guardar se conserva»).
 *
 *   [CF6-EJP-TPL1] el detalle marca `privateOf` (nombre «Ejercicio privado», `assignable` false, sin filtrar el nombre
 *                  real); el Titular, que ve todo, lo ve con su nombre.
 *   [CF6-EJP-TPL2] B guarda su plantilla (con el id privado que ya estaba, como lo manda el drawer): se conserva.
 *   [CF6-EJP-TPL3] un id privado NUEVO se rechaza (alta y edición) y la fila no cambia. GUARDA (`it`): verde desde
 *                  EJP-K (`gatingForActor` con el viewer en `validateTemplateRefsInTx`); C-EJP8 no lo afloja.
 *   [CF6-EJP-TPL4] el prefill no carga el privado e informa `privateDropped` con el autor.
 *   [CF6-EJP-TPL5] el plan de B se crea sin el privado y con `templateId`; el de A, desde su plantilla con su «Solo yo»,
 *                  lo lleva (hoy el motor resuelve el gate con `NO_VIEWER` y rechaza el id del cliente).
 *
 * Decisión de sesión EJP-T-D1: lo que ya está verde con el árbol de W1 va como `it` de guarda con su ID (un `it.fails`
 * que pasa es rojo). TPL5 tiene una parte que ya pasa (B) y una que falla hasta W2 (A): queda `it.fails` por la de A.
 * W2 (EJP-TPL): TPL1, TPL2, TPL4 y TPL5 dados vuelta (`lib/plan-templates.ts` + `validatePlanRefsInTx` con
 * `exerciseViewerOf` y `existingExerciseIds`). TPL6..TPL8 nuevos: el autor que ya no está (`privateOf` =
 * `PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR`), el privado archivado (no se marca ni se conserva) y el id privado que NO estaba
 * en la plantilla por el camino del motor (con servicio).
 *
 * Símbolos REALES (`lib/plan-templates.ts`, `previewPlan` / `createPlan` de `lib/plans.ts`) con el `getActor()` real;
 * solo se mockean la sesión (`asUser`) y `next/cache` (integration-setup). Fixtures por el owner.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createPlanTemplate, getPlanTemplate, getTemplatePrefill, updatePlanTemplate } from "@/lib/plan-templates";
import {
  PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR,
  type PlanTemplateDetail,
  type PlanTemplatePrefill,
} from "@/lib/plan-templates-types";
import { createPlan, previewPlan } from "@/lib/plans";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import { displayMemberName } from "@/lib/display-name";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const PRIVATE_NAME = "Ejercicio privado"; // C-EJP8, literal

// C-EJP8 (W2, EJP-TPL): `privateOf` y `privateDropped` ya están en los tipos; los alias quedan para leer igual que en W1.
type DetailExW2 = PlanTemplateDetail["exercises"][number];
type PrefillW2 = PlanTemplatePrefill;

/** Lunes y jueves 10:00 AR (C6: 0=Dom). */
const LUN_JUE_10 = {
  v: 1 as const,
  frequency: "weekly" as const,
  slots: [
    { dow: 1 as const, startMin: 600 },
    { dow: 4 as const, startMin: 600 },
  ],
};

/** Las resoluciones por defecto del preview, tal como las mandaría el editor (= plans-create.test.ts). */
function acceptDefaults(p: PlanPreview): PlanRowResolution[] {
  return p.rows.map((r) => {
    switch (r.defaultResolution) {
      case "move":
        return { index: r.index, kind: "move", at: r.suggestion };
      case "adopt":
        return {
          index: r.index,
          kind: "adopt",
          bookingId: r.flags.duplicate!.bookingId,
          expectedUpdatedAt: r.flags.duplicate!.updatedAt,
        };
      default:
        return { index: r.index, kind: r.defaultResolution };
    }
  });
}

describe.skipIf(!RUN)("CF6-EJP-TPL · plantillas con el «Solo yo» de un colega", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  let A: { userId: string; practitionerId: string };
  let B: { userId: string; practitionerId: string };
  let nameA = "";
  let exShared: { id: string; name: string }; // de A: «Todo el consultorio» al armar la plantilla, después «Solo yo»
  let exB: { id: string; name: string }; // de B
  let exNewPriv: { id: string; name: string }; // de A, «Solo yo» desde el principio (nunca estuvo en la plantilla)
  let tplB: string;
  const s = uniqueSuffix().replace(/[^a-z0-9]/gi, "").toLowerCase();

  const exercise = async (o: { by: string; audience?: "AUTHOR" | "TENANT"; name: string }) =>
    db.exercise.create({
      data: {
        slug: `cf6ejptpl-${uniqueSuffix()}`,
        name: o.name,
        tenantId: K.tenantId,
        createdById: o.by,
        audience: o.audience ?? "TENANT",
        defaultSets: 2,
        defaultReps: 15,
      },
      select: { id: true, name: true },
    });

  const tplRow = (id: string) =>
    db.planTemplate.findUniqueOrThrow({ where: { id }, select: { name: true, exerciseIds: true, updatedAt: true } });

  const base = (patientId: string, practitionerId: string, over: Partial<PlanCreateInput> = {}): PlanCreateInput => ({
    idempotencyKey: randomUUID(),
    patientId,
    discipline: "KINESIOLOGY",
    practitionerId,
    serviceId: K.serviceId,
    locationId: null,
    schedule: LUN_JUE_10,
    startDayKey: "2030-03-04",
    totalSessions: 2,
    pricing: null,
    rows: [],
    stateToken: "x",
    ...over,
  });

  async function previewAndCreate(input: PlanCreateInput) {
    const p = await previewPlan(input);
    if (!p.ok) throw new Error(`preview: ${p.error}`);
    return createPlan({ ...input, stateToken: p.preview.stateToken, rows: acceptDefaults(p.preview) });
  }

  const sessionExerciseIds = async (programId: string) =>
    [...new Set((await db.sessionExercise.findMany({ where: { session: { programId } }, select: { exerciseId: true } })).map((r) => r.exerciseId))];

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    A = await addPractitioner(db, K);
    B = await addPractitioner(db, K);
    // El servicio de la factory es del Titular: A y B lo atienden (= `priv` de plans-create.test.ts).
    for (const p of [A, B]) {
      await db.practitionerService.create({
        data: { tenantId: K.tenantId, practitionerId: p.practitionerId, serviceId: K.serviceId, enabled: true, visibility: "PRIVATE" },
      });
    }
    nameA = displayMemberName(
      (await db.userProfile.findUniqueOrThrow({ where: { id: A.userId }, select: { fullName: true } })).fullName
    );
    exShared = await exercise({ by: A.userId, name: `CENTINELA TPL de A ${s}` });
    exB = await exercise({ by: B.userId, name: `Propio TPL de B ${s}` });
    exNewPriv = await exercise({ by: A.userId, audience: "AUTHOR", name: `Nuevo privado TPL ${s}` });

    asUser(B.userId);
    const t = await createPlanTemplate({ name: `Plantilla de B ${s}`, totalSessions: 2, exerciseIds: [exShared.id, exB.id] });
    if (!t.ok) throw new Error(`template: ${t.error}`);
    tplB = t.data.id;
    // A cierra el suyo DESPUÉS de que B armó la plantilla.
    await db.exercise.update({ where: { id: exShared.id }, data: { audience: "AUTHOR" } });
  });

  afterEach(() => {
    asUser(K.userId);
  });

  afterAll(async () => {
    if (!db) return;
    await K?.cleanup();
    await db.$disconnect();
  });

  it("[CF6-EJP-TPL1] el detalle marca `privateOf` y no filtra el nombre; el Titular lo ve con su nombre", async () => {
    asUser(B.userId);
    const r = await getPlanTemplate(tplB);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ex = r.data.exercises as DetailExW2[];
    expect(ex).toEqual([
      { id: exShared.id, name: PRIVATE_NAME, assignable: false, privateOf: nameA },
      { id: exB.id, name: exB.name, assignable: true, privateOf: null },
    ]);
    expect(JSON.stringify(r)).not.toContain("CENTINELA");

    asUser(K.userId);
    const t = await getPlanTemplate(tplB);
    if (!t.ok) throw new Error(t.error);
    expect((t.data.exercises as DetailExW2[]).find((e) => e.id === exShared.id)).toEqual({
      id: exShared.id,
      name: exShared.name,
      assignable: true,
      privateOf: null,
    });
  });

  it("[CF6-EJP-TPL2] B guarda su plantilla con el id privado que ya estaba: se conserva", async () => {
    const before = await tplRow(tplB);
    asUser(B.userId);
    const r = await updatePlanTemplate({
      id: tplB,
      expectedUpdatedAt: before.updatedAt.toISOString(),
      name: `Plantilla de B renombrada ${s}`,
      exerciseIds: [exShared.id, exB.id],
    });
    expect(r).toMatchObject({ ok: true });
    const after = await tplRow(tplB);
    expect(after.name).toBe(`Plantilla de B renombrada ${s}`);
    expect(after.exerciseIds).toEqual([exShared.id, exB.id]);
  });

  it("[CF6-EJP-TPL3] un id privado NUEVO se rechaza en el alta y en la edición; la fila no cambia", async () => {
    asUser(B.userId);
    const name = `Con privado ajeno ${s}`;
    const c = await createPlanTemplate({ name, totalSessions: 2, exerciseIds: [exNewPriv.id] });
    expect(c.ok).toBe(false);
    expect(await db.planTemplate.count({ where: { tenantId: K.tenantId, name } })).toBe(0);

    const before = await tplRow(tplB);
    const u = await updatePlanTemplate({
      id: tplB,
      expectedUpdatedAt: before.updatedAt.toISOString(),
      exerciseIds: [exB.id, exNewPriv.id],
    });
    expect(u.ok).toBe(false);
    expect(await tplRow(tplB)).toEqual(before);

    // Control: la misma alta con un ejercicio visible anda (el rechazo es por el privado, no por el fixture).
    const ok = await createPlanTemplate({ name: `Control TPL3 ${s}`, totalSessions: 2, exerciseIds: [exB.id] });
    expect(ok).toMatchObject({ ok: true });
  });

  it("[CF6-EJP-TPL4] el prefill no carga el privado e informa `privateDropped` con el autor", async () => {
    asUser(B.userId);
    const r = await getTemplatePrefill(tplB);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.data as PrefillW2;
    expect(p.exercises.map((e) => e.exerciseId)).toEqual([exB.id]);
    expect(p.privateDropped).toEqual({ count: 1, authors: [nameA] });
    expect(p.prefill.templateId).toBe(tplB);
    expect(JSON.stringify(p)).not.toContain("CENTINELA");
  });

  it("[CF6-EJP-TPL5] el plan de B sale sin el privado y con `templateId`; el de A, desde su plantilla, lo lleva", async () => {
    // B: el motor filtra los de la plantilla que no ve (no rechaza el alta) y conserva el vínculo.
    asUser(B.userId);
    const pB = await addPatient(db, K, { assignedPractitionerId: B.practitionerId });
    const rb = await previewAndCreate(
      base(pB, B.practitionerId, {
        templateId: tplB,
        exercises: [{ exerciseId: exB.id, sets: 2, reps: 15 }],
        startDayKey: "2030-03-04",
      })
    );
    expect(rb).toMatchObject({ ok: true });
    if (!rb.ok || !("programId" in rb)) return;
    expect((await db.treatmentProgram.findUniqueOrThrow({ where: { id: rb.programId } })).templateId).toBe(tplB);
    const idsB = await sessionExerciseIds(rb.programId);
    expect(idsB).toContain(exB.id);
    expect(idsB).not.toContain(exShared.id);

    // A: su plantilla con su «Solo yo»; el prefill se lo carga y el motor lo tiene que aceptar (C-EJP8, `:217`).
    asUser(A.userId);
    const t = await createPlanTemplate({ name: `Plantilla de A ${s}`, totalSessions: 2, exerciseIds: [exShared.id] });
    if (!t.ok) throw new Error(`template A: ${t.error}`);
    const pre = await getTemplatePrefill(t.data.id);
    if (!pre.ok) throw new Error(`prefill A: ${pre.error}`);
    expect(pre.data.exercises.map((e) => e.exerciseId)).toEqual([exShared.id]);
    const pA = await addPatient(db, K, { assignedPractitionerId: A.practitionerId });
    const ra = await previewAndCreate(
      base(pA, A.practitionerId, {
        templateId: t.data.id,
        exercises: pre.data.exercises.map((e) => ({ exerciseId: e.exerciseId, sets: e.sets, reps: e.reps })),
        startDayKey: "2030-04-01",
      })
    );
    expect(ra).toMatchObject({ ok: true });
    if (!ra.ok || !("programId" in ra)) return;
    expect((await db.treatmentProgram.findUniqueOrThrow({ where: { id: ra.programId } })).templateId).toBe(t.data.id);
    expect(await sessionExerciseIds(ra.programId)).toEqual([exShared.id]);
  });

  // ── W2 (EJP-TPL): bordes de C-EJP8 que la suite de W1 no cubría ────────────────────────────────────────────────────

  it("[CF6-EJP-TPL6] autor que ya no está: `privateOf` = «alguien que ya no está» (sin su nombre) y se conserva igual", async () => {
    const C = await addPractitioner(db, K);
    const exC = await exercise({ by: C.userId, name: `CENTINELA TPL6 de C ${s}` });
    asUser(B.userId);
    const t = await createPlanTemplate({ name: `TPL6 de B ${s}`, totalSessions: 2, exerciseIds: [exC.id, exB.id] });
    if (!t.ok) throw new Error(`template: ${t.error}`);
    await db.exercise.update({ where: { id: exC.id }, data: { audience: "AUTHOR" } });
    const gone = new Date();
    // Quitado del equipo = archivado (CHECK `Membership_archived_check` de M34: archivedAt ⇒ disabledAt).
    await db.membership.update({
      where: { userId_tenantId: { userId: C.userId, tenantId: K.tenantId } },
      data: { archivedAt: gone, disabledAt: gone },
    });
    const nameC = displayMemberName(
      (await db.userProfile.findUniqueOrThrow({ where: { id: C.userId }, select: { fullName: true } })).fullName
    );

    const d = await getPlanTemplate(t.data.id);
    if (!d.ok) throw new Error(d.error);
    expect(d.data.exercises[0]).toEqual({
      id: exC.id,
      name: PRIVATE_NAME,
      assignable: false,
      privateOf: PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR,
    });
    expect(JSON.stringify(d)).not.toContain("CENTINELA");
    if (nameC) expect(JSON.stringify(d.data.exercises)).not.toContain(nameC);

    const pre = await getTemplatePrefill(t.data.id);
    if (!pre.ok) throw new Error(pre.error);
    expect(pre.data.privateDropped).toEqual({ count: 1, authors: [PLAN_TEMPLATE_PRIVATE_ORPHAN_AUTHOR] });
    expect(pre.data.droppedExercises).toBe(0); // EJP-TPL-D2: el privado no cuenta dos veces

    const before = await tplRow(t.data.id);
    const u = await updatePlanTemplate({
      id: t.data.id,
      expectedUpdatedAt: before.updatedAt.toISOString(),
      exerciseIds: [exC.id, exB.id],
    });
    expect(u).toMatchObject({ ok: true });
    expect((await tplRow(t.data.id)).exerciseIds).toEqual([exC.id, exB.id]);
  });

  it("[CF6-EJP-TPL7] un privado ajeno ARCHIVADO no se marca ni se conserva: sale como no disponible y guardarlo se rechaza", async () => {
    const exArch = await exercise({ by: A.userId, name: `CENTINELA TPL7 ${s}` });
    asUser(B.userId);
    const t = await createPlanTemplate({ name: `TPL7 de B ${s}`, totalSessions: 2, exerciseIds: [exArch.id, exB.id] });
    if (!t.ok) throw new Error(`template: ${t.error}`);
    await db.exercise.update({
      where: { id: exArch.id },
      data: { audience: "AUTHOR", archivedAt: new Date(), archivedByUserId: A.userId },
    });

    const d = await getPlanTemplate(t.data.id);
    if (!d.ok) throw new Error(d.error);
    expect(d.data.exercises[0]).toEqual({ id: exArch.id, name: "Ejercicio no disponible", assignable: false, privateOf: null });
    expect(JSON.stringify(d)).not.toContain("CENTINELA");

    const pre = await getTemplatePrefill(t.data.id);
    if (!pre.ok) throw new Error(pre.error);
    expect(pre.data.privateDropped).toEqual({ count: 0, authors: [] });
    expect(pre.data.droppedExercises).toBe(1);

    // Ya estaba en la plantilla, pero archivado: `existingExerciseIds` exige «no archivado» (C-EJP8).
    const before = await tplRow(t.data.id);
    const u = await updatePlanTemplate({
      id: t.data.id,
      expectedUpdatedAt: before.updatedAt.toISOString(),
      exerciseIds: [exArch.id, exB.id],
    });
    expect(u).toMatchObject({ ok: false, error: "Hay ejercicios que no se pueden asignar." });
    expect(await tplRow(t.data.id)).toEqual(before);
  });

  it("[CF6-EJP-TPL8] con servicio (camino de validatePlanRefsInTx): conserva el privado que ya estaba y rechaza uno nuevo", async () => {
    asUser(B.userId);
    const t = await createPlanTemplate({
      name: `TPL8 de B ${s}`,
      totalSessions: 2,
      serviceId: K.serviceId,
      exerciseIds: [exB.id],
    });
    if (!t.ok) throw new Error(`template: ${t.error}`);
    // La plantilla ya tenía el de A (lo guardó cuando era «Todo el consultorio»): se escribe a mano para no depender
    // del orden de los tests.
    await db.planTemplate.update({ where: { id: t.data.id }, data: { exerciseIds: [exShared.id, exB.id] } });

    const r0 = await tplRow(t.data.id);
    // `durationMin` toca las refs → valida con `validatePlanRefsInTx` (servicio del autor + ejercicios).
    const ok = await updatePlanTemplate({
      id: t.data.id,
      expectedUpdatedAt: r0.updatedAt.toISOString(),
      durationMin: 45,
      exerciseIds: [exShared.id, exB.id],
    });
    expect(ok).toMatchObject({ ok: true });
    expect(await tplRow(t.data.id)).toMatchObject({ exerciseIds: [exShared.id, exB.id] });

    const r1 = await tplRow(t.data.id);
    const bad = await updatePlanTemplate({
      id: t.data.id,
      expectedUpdatedAt: r1.updatedAt.toISOString(),
      durationMin: 50,
      exerciseIds: [exShared.id, exB.id, exNewPriv.id],
    });
    expect(bad).toMatchObject({ ok: false, error: "Hay ejercicios que no se pueden asignar." });
    expect(await tplRow(t.data.id)).toEqual(r1);
  });
});

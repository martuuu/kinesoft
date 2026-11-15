/**
 * BC2 · HC por registro (M32, ADR-046) · R-PLAN (W2). Planes por registro: lecturas R32-R34 de bc-design-hcr §0.1 y el
 * traspaso de responsable (D-HCR-3), con la matriz de 15 actores (`tests/integration/hcr-matrix-harness.ts`). Corre en
 * `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 *
 * C-HCR6 (literal): «La parte operativa (sesiones, fechas, título, ejercicios, cuota, saldo) la ven el equipo y quien
 * tenga un turno del plan. La parte clínica la ve el equipo: responsable (o el a cargo si el plan es legacy) ∪ grants
 * `PLAN` ∪ custodio. […] Compartir el plan (`PLAN`) hace que los dos lo sigan; con el `AUTHOR` del responsable solo se
 * lee.» D-HCR-3: «Si cambia el responsable de un plan, el anterior conserva un grant `PLAN` revocable (`PLAN_HANDOFF`).»
 * D-HCR-5: «El título del plan es operativo para los profesionales y queda oculto para los no clínicos.»
 *
 * Se llaman las actions REALES de `lib/plans-read.ts` / `lib/plans-move.ts`; solo se mockea la sesión/cookie (harness) y
 * el contador de sentencias (que no reemplaza nada, solo escucha). ⛔ = el centinela NO está en `JSON.stringify` de la
 * respuesta; ✅ = sí está.
 *
 *   [HCR-R-PLAN1] R32 getPatientPlans: notas del plan y de las sesiones = la matriz, con la ampliación por turno apagada
 *                 (hoy) y prendida. El suplente ve el plan (tiene sesiones) y SOLO sus sesiones; el responsable con
 *                 acceso `basic` ve su plan; el Titular, el a cargo y «todo el consultorio» ven lo operativo sin notas.
 *   [HCR-R-PLAN2] R32 getPlanDetail de los 3 planes (P, legacy, del que se fue): quién lo abre y qué notas ve.
 *   [HCR-R-PLAN3] R32 listPlans + getPatientPlanBalances: operativo (título para los profesionales, null para los no
 *                 clínicos, D-HCR-5), sin centinelas; el suplente y el responsable `basic` ven solo su plan.
 *   [HCR-R-PLAN4] R33 getPlanHistory: payloads de audit con centinelas nunca salen; lo abre quien lee el plan.
 *   [HCR-R-PLAN5] R34 proyección de la agenda: título operativo, nada clínico.
 *   [HCR-R-PLAN6] C-HCR3: UNA sentencia más por request (el scope), no una por plan ni por paciente.
 *   [HCR-R-PLAN-HO1..5] D-HCR-3 en `replanPlan`: PLAN_HANDOFF al anterior (sigue viendo las notas), SUPERSEDED del PLAN
 *                 del nuevo, sin traspaso si no cambia el responsable, si el anterior no atiende o si ya lo sigue; audit
 *                 `hc.grant`/`hc.revoke` solo con ids.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { patientAccessFor, __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { getPatientPlanBalances, getPatientPlans, getPlanDetail, getPlanHistory, listPlans } from "@/lib/plans-read";
import { loadPlansInTx } from "@/lib/plans-read-internal";
import { PLAN_READ_COPY } from "@/lib/plans-read-types";
import { loadAgendaPlanProjection } from "@/lib/agenda-plan-projection-internal";
import { createPlan, previewPlan } from "@/lib/plans";
import { previewReplanPlan, replanPlan } from "@/lib/plans-move";
import { updatePlanDetails } from "@/lib/plans-lifecycle";
import { PLAN_NOTES_TEAM_ONLY } from "@/lib/plans-lifecycle-internal";
import type { PlanCreateInput, PlanPreview, PlanRowResolution } from "@/lib/plans-types";
import type { ReplanPlanInput } from "@/lib/plans-edit-types";
import { measure } from "@/tests/helpers/query-counter";
import { asUser, asAnonymous } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  createEphemeralTenant,
  ownerClient,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import {
  HCR_ACTORS,
  createHcrMatrix,
  hcrLeaked,
  hcrMissing,
  hcrSentinel,
  hcrSentinelsIn,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";

/** Registros que las lecturas de Planes MUESTRAN (notas del plan y de las sesiones; los ejercicios y la EVA no salen). */
const P_RECORDS = ["plannotes-author", "session-author", "sessionpending-substitute", "sessionconfirmed-substitute"] as const satisfies readonly HcrRecord[];
const PLAN_RECORDS = [...P_RECORDS, "plannotes-assigned", "plannotes-departed"] as const satisfies readonly HcrRecord[];

/** Datos `full` + `clinical.read` sobre el paciente de la matriz con la ampliación por turno APAGADA (C-HCR1). */
const DATA_FULL_CLINICIANS: readonly HcrActor[] = [
  "recordGrantee",
  "shortcut",
  "assigned",
  "owner",
  "coOwner",
  "sharedView",
  "custodian",
  "planTeam",
];
/** No clínicos (C-HCR10): nunca lo clínico ni el título; a lo sumo la proyección administrativa. */
const NON_CLINICAL: readonly HcrActor[] = ["ownerNoAgenda", "secretary", "billing", "support"];

/** Quién abre el detalle de cada plan (nivel `full` = profesional) con la ampliación por turno apagada. */
const DETAIL_READERS_OFF: Record<"p" | "legacy" | "departed", readonly HcrActor[]> = {
  // + el responsable (equipo, acceso `basic`) y el suplente (tiene sesiones del plan = «turno del plan»).
  p: [...DATA_FULL_CLINICIANS, "author", "substitute"],
  legacy: DATA_FULL_CLINICIANS,
  departed: DATA_FULL_CLINICIANS,
};

const sorted = (xs: Iterable<string>) => [...xs].sort();

describe.skipIf(!RUN)("BC2 · R-PLAN · planes por registro (C-HCR6)", () => {
  let db: PrismaClient;
  let m: HcrMatrix;

  beforeAll(async () => {
    db = ownerClient();
    m = await createHcrMatrix(db);
    // Historial con PHI en el payload (R33): la allowlist de `historyDetail` no lo deja salir a nadie.
    await db.auditEvent.createMany({
      data: [
        {
          tenantId: m.tenantId,
          actorId: m.actors.author.userId,
          action: "program.update",
          entity: "TreatmentProgram",
          entityId: m.programs.p,
          payload: { fields: ["notes"], notes: hcrSentinel("plannotes-author") },
        },
        {
          tenantId: m.tenantId,
          actorId: m.actors.substitute.userId,
          action: "session.complete",
          entity: "Session",
          entityId: m.sessions.s2,
          payload: { index: 2, notes: hcrSentinel("sessionpending-substitute") },
        },
      ],
    });
  }, 120_000);

  afterEach(() => __setHcrBookingDataAccessForTests(null));

  afterAll(async () => {
    asAnonymous();
    __setHcrBookingDataAccessForTests(null);
    await m?.cleanup();
    await db?.$disconnect();
  });

  for (const flag of [false, true]) {
    it(`[HCR-R-PLAN1] getPatientPlans: notas = la matriz para los 15 actores (ampliación por turno ${flag ? "prendida" : "apagada"})`, async () => {
      __setHcrBookingDataAccessForTests(flag);
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const res = await getPatientPlans({ patientId: m.patientId });
        expect(hcrLeaked(a, res), `${a} ⛔`).toEqual([]);
        expect(hcrMissing(a, res, PLAN_RECORDS), `${a} ✅`).toEqual([]);
        if (!res.ok) continue;
        const ids = sorted(res.data.map((p) => p.id));
        if (a === "substitute") expect(ids, a).toEqual([m.programs.p]); // solo el plan donde tiene sesiones
        if (a === "author") {
          // Responsable: con acceso `basic` (apagada) ve solo SU plan; con su turno (prendida), los 3, notas solo del suyo.
          expect(ids, a).toEqual(flag ? sorted(Object.values(m.programs)) : [m.programs.p]);
        }
        for (const p of res.data) {
          // D-HCR-5: título operativo para los profesionales, oculto para los no clínicos.
          if (NON_CLINICAL.includes(a)) expect(p.title, `${a} título`).toBeNull();
          else expect(p.title, `${a} título`).not.toBeNull();
        }
      }
      // Sin datos `full` ni turno del plan ni equipo: «forbidden» como antes (apagada); con su turno, operativo sin HC.
      await m.asActor("bookingOnly");
      const bo = await getPatientPlans({ patientId: m.patientId });
      if (flag) {
        expect(bo.ok).toBe(true);
        expect(hcrSentinelsIn(bo)).toEqual([]);
      } else {
        expect(bo).toEqual({ ok: false, error: PLAN_READ_COPY.forbidden });
      }
    });
  }

  it("[HCR-R-PLAN1b] el Titular, el a cargo y «todo el consultorio» ven el plan P SIN sus notas; equipo y atajo, con notas", async () => {
    const notesOfP = async (a: HcrActor) => {
      await m.asActor(a);
      const res = await getPatientPlans({ patientId: m.patientId });
      if (!res.ok) throw new Error(`${a}: ${res.error}`);
      const p = res.data.find((x) => x.id === m.programs.p)!;
      return { plan: p.notes, sessions: p.sessions.filter((s) => s.notes !== null).map((s) => s.id).sort() };
    };
    for (const a of ["owner", "coOwner", "assigned", "sharedView", "recordGrantee", "custodian"] as const) {
      expect(await notesOfP(a), a).toEqual({ plan: null, sessions: [] });
    }
    const all = sorted(Object.values(m.sessions));
    for (const a of ["author", "planTeam", "shortcut"] as const) {
      expect(await notesOfP(a), a).toEqual({ plan: hcrSentinel("plannotes-author"), sessions: all });
    }
    // El suplente: el plan, sin las notas del plan ni la sesión del autor; sus dos sesiones (pendiente y confirmada).
    expect(await notesOfP("substitute")).toEqual({ plan: null, sessions: sorted([m.sessions.s2, m.sessions.s3]) });
  });

  it("[HCR-R-PLAN2] getPlanDetail de P, legacy y del que se fue: quién lo abre y qué notas ve (apagada)", async () => {
    // INT-W2: la constante quedó prendida; este caso describe la ampliación APAGADA (la prendida es [HCR-R-PLAN2b]).
    __setHcrBookingDataAccessForTests(false);
    const shown = { p: P_RECORDS, legacy: ["plannotes-assigned"], departed: ["plannotes-departed"] } as const;
    for (const key of ["p", "legacy", "departed"] as const) {
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const res = await getPlanDetail({ programId: m.programs[key] });
        expect(hcrLeaked(a, res), `${key} ${a} ⛔`).toEqual([]);
        expect(hcrMissing(a, res, shown[key]), `${key} ${a} ✅`).toEqual([]);
        expect(res.ok, `${key} ${a} abre`).toBe(DETAIL_READERS_OFF[key].includes(a));
        if (!res.ok) expect(res.error).toBe(PLAN_READ_COPY.forbidden);
      }
    }
  });

  it("[HCR-R-PLAN2b] con la ampliación por turno prendida, el que solo tiene un turno (ajeno al plan) abre lo operativo sin HC", async () => {
    __setHcrBookingDataAccessForTests(true);
    await m.asActor("bookingOnly");
    const res = await getPlanDetail({ programId: m.programs.p });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.title).not.toBeNull();
    expect(res.data.notes).toBeNull();
    expect(res.data.sessions.every((s) => s.notes === null)).toBe(true);
    expect(hcrSentinelsIn(res)).toEqual([]);
  });

  it("[HCR-R-PLAN3] listPlans y getPatientPlanBalances: operativo, sin centinelas; título solo para profesionales", async () => {
    // INT-W2: quién ve qué plan, con la ampliación por turno APAGADA; abajo, prendida (la constante), solo fugas.
    __setHcrBookingDataAccessForTests(false);
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const list = await listPlans({});
      expect(hcrSentinelsIn(list), `${a} listPlans`).toEqual([]);
      const bal = await getPatientPlanBalances({ patientId: m.patientId });
      expect(hcrSentinelsIn(bal), `${a} saldos`).toEqual([]);
      if (list.ok) {
        const mine = list.data.rows.filter((r) => r.patientId === m.patientId);
        for (const r of mine) {
          if (NON_CLINICAL.includes(a)) expect(r.title, `${a} título`).toBeNull();
          else expect(r.title, `${a} título`).not.toBeNull();
        }
        const ids = sorted(mine.map((r) => r.id));
        if (a === "substitute" || a === "author") expect(ids, a).toEqual([m.programs.p]);
        if (DATA_FULL_CLINICIANS.includes(a)) expect(ids, a).toEqual(sorted(Object.values(m.programs)));
        if (a === "bookingOnly") expect(ids, a).toEqual([]);
      }
      if (a === "substitute" || a === "author") {
        expect(bal.ok && bal.data.plans.map((p) => p.programId), a).toEqual([m.programs.p]);
      }
      if (a === "bookingOnly") expect(bal).toEqual({ ok: false, error: PLAN_READ_COPY.forbidden });
    }
    __setHcrBookingDataAccessForTests(true);
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      expect(hcrSentinelsIn(await listPlans({})), `${a} listPlans (prendida)`).toEqual([]);
      expect(hcrSentinelsIn(await getPatientPlanBalances({ patientId: m.patientId })), `${a} saldos (prendida)`).toEqual([]);
    }
  });

  it("[HCR-R-PLAN4] getPlanHistory: el payload con PHI nunca sale; lo abre quien lee el plan", async () => {
    // INT-W2: quién lo abre, con la ampliación APAGADA; abajo, prendida (la constante): nunca el payload con PHI.
    __setHcrBookingDataAccessForTests(false);
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const res = await getPlanHistory({ programId: m.programs.p });
      expect(hcrSentinelsIn(res), `${a} ⛔`).toEqual([]);
      expect(res.ok, `${a} abre`).toBe(DETAIL_READERS_OFF.p.includes(a));
      if (res.ok) {
        // Operativo: la acción y los nombres de campo, nunca el texto.
        expect(res.data.events.some((e) => e.action === "program.update" && (e.detail.fields as string[] | undefined)?.includes("notes"))).toBe(true);
      }
    }
    __setHcrBookingDataAccessForTests(true);
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      expect(hcrSentinelsIn(await getPlanHistory({ programId: m.programs.p })), `${a} ⛔ (prendida)`).toEqual([]);
    }
  });

  it("[HCR-R-PLAN5] R34 agenda: el chip lleva el título (operativo) para los profesionales con datos `full`, nunca lo clínico", async () => {
    const rows = [{ id: `hcr-fake-${randomUUID()}`, patientId: m.patientId, serviceId: m.tenant.serviceId, programId: m.programs.p, sessionId: m.sessions.s1 }];
    for (const a of HCR_ACTORS) {
      await m.asActor(a);
      const actor = await getActor();
      const caps = await memberCapabilitiesForActor(actor);
      const out = await runWithRls(actor.tenantId, (tx) => loadAgendaPlanProjection(tx, actor, rows, caps));
      const chip = out.get(rows[0].id)?.plan;
      expect(hcrSentinelsIn([...out.values()]), a).toEqual([]);
      expect(chip?.ordinal, a).toBe(1);
      if (NON_CLINICAL.includes(a)) expect(chip?.title, a).toBeNull();
      if (DATA_FULL_CLINICIANS.includes(a)) expect(chip?.title, a).not.toBeNull();
    }
  });

  it("[HCR-R-PLAN6] C-HCR3: getPatientPlans = acceso + planes + UNA sentencia (el scope); listPlans no crece por plan ni paciente", async () => {
    await m.asActor("planTeam");
    const base = (await measure(async () => runWithRls((await getActor()).tenantId, async () => null))).m.statements;
    const access = (
      await measure(async () => {
        const actor = await getActor();
        return runWithRls(actor.tenantId, (tx) => patientAccessFor(actor, m.patientId, tx));
      })
    ).m.statements;
    const plans = (
      await measure(async () => {
        const actor = await getActor();
        return runWithRls(actor.tenantId, (tx) =>
          loadPlansInTx(tx, actor.tenantId, { AND: [{ patientId: m.patientId }, { archivedAt: null }] }, { money: true })
        );
      })
    ).m.statements;
    const { result, m: got } = await measure(() => getPatientPlans({ patientId: m.patientId }));
    expect(result.ok).toBe(true);
    console.info(`[HCR-R-PLAN6] getPatientPlans: ${got.statements} (base ${base}, acceso ${access}, planes ${plans})`);
    // CZ-HC (ZB-21, hallazgo CZ-HC-H1): +1 más SOLO porque `planTeam` es equipo del plan P y la matriz tiene S2 (del
    // suplente, sin confirmar): `pendingConfirmationSessionIdsInTx` mira con UNA sentencia si su autor es del equipo.
    // Sin candidatas no consulta nada (`[CZ-HC6]`); nunca crece por plan ni por sesión.
    expect(got.statements).toBe(access + plans - base + 1 + 1);

    const before = (await measure(() => listPlans({}))).m.statements;
    // Más planes en OTRO paciente (y de otro responsable): la cantidad de sentencias no cambia.
    for (let i = 0; i < 3; i++) {
      await db.treatmentProgram.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.otherPatientId,
          title: `Plan extra HCR ${i}`,
          totalSessions: 1,
          frequency: 1,
          startDate: new Date("2026-10-05T13:00:00Z"),
          discipline: "KINESIOLOGY",
          practitionerId: m.pid(i % 2 ? "author" : "assigned"),
          serviceId: m.tenant.serviceId,
          pricingMode: "PER_SESSION",
          pricePerSessionCents: 100_000,
        },
      });
    }
    const after = (await measure(() => listPlans({}))).m.statements;
    console.info(`[HCR-R-PLAN6] listPlans: ${before} → ${after} con 3 planes más en otro paciente`);
    expect(after).toBe(before);
  });

  it("[HCR-R-PLAN7] W2-REV-2 (C-HCR6): las notas del plan las escribe solo el equipo; el Titular, el co-titular y el a cargo no las pisan (el título sí lo editan)", async () => {
    const row = () =>
      db.treatmentProgram.findFirstOrThrow({ where: { id: m.programs.p, tenantId: m.tenantId }, select: { title: true, notes: true, updatedAt: true } });
    const original = await row();
    expect(original.notes).toBe(hcrSentinel("plannotes-author"));
    try {
      for (const a of ["owner", "coOwner", "assigned"] as const) {
        await m.asActor(a);
        const cur = await row();
        const r = await updatePlanDetails({ programId: m.programs.p, expectedUpdatedAt: cur.updatedAt.toISOString(), notes: "pisado" });
        expect(r, a).toEqual({ ok: false, error: PLAN_NOTES_TEAM_ONLY });
        expect((await row()).notes, a).toBe(hcrSentinel("plannotes-author"));
      }
      // Lo operativo (el título) lo sigue editando quien gestiona planes, sin tocar las notas.
      await m.asActor("owner");
      const t0 = await row();
      const ok = await updatePlanDetails({ programId: m.programs.p, expectedUpdatedAt: t0.updatedAt.toISOString(), title: `${original.title} (editado)` });
      expect(ok).toMatchObject({ ok: true });
      expect(await row()).toMatchObject({ title: `${original.title} (editado)`, notes: hcrSentinel("plannotes-author") });
      // El equipo (grant PLAN) sí las escribe.
      await m.asActor("planTeam");
      const t1 = await row();
      const team = await updatePlanDetails({ programId: m.programs.p, expectedUpdatedAt: t1.updatedAt.toISOString(), notes: `${hcrSentinel("plannotes-author")} +equipo` });
      expect(team).toMatchObject({ ok: true });
      expect((await row()).notes).toBe(`${hcrSentinel("plannotes-author")} +equipo`);
    } finally {
      await db.treatmentProgram.update({ where: { id: m.programs.p }, data: { title: original.title, notes: original.notes } });
    }
  });

  it("[HCR-R-PLAN8] INT-W3 (handoff U-PLAN): PlanDTO.clinical = equipo y «Seguir el plan con…» por plan; ausente en `admin`", async () => {
    type Flags = Record<string, { team: boolean; canShare: boolean } | "sin clave" | undefined>;
    const flagsOf = async (a: HcrActor): Promise<Flags | { ok: false; error: string }> => {
      await m.asActor(a);
      const res = await getPatientPlans({ patientId: m.patientId });
      if (!res.ok) return res;
      return Object.fromEntries(res.data.map((p) => [p.id, "clinical" in p ? p.clinical : "sin clave"]));
    };
    const flagsOk = async (a: HcrActor): Promise<Flags> => {
      const f = await flagsOf(a);
      if ("ok" in f) throw new Error(`${a}: ${String(f.error)}`);
      return f as Flags;
    };
    const none = { team: false, canShare: false };
    const { p, legacy, departed } = m.programs;
    // Responsable de P: equipo y comparte. Grant PLAN: equipo, no comparte (solo lee/escribe las notas).
    expect((await flagsOk("author"))[p]).toEqual({ team: true, canShare: true });
    expect((await flagsOk("planTeam"))[p]).toEqual({ team: true, canShare: false });
    // Custodio del que se fue: equipo de su plan y lo comparte por él (C-HCR7); de P, nada.
    const cu = await flagsOk("custodian");
    expect(cu).toMatchObject({ [departed]: { team: true, canShare: true }, [p]: none });
    // El a cargo es el responsable del plan legacy (sin responsable propio); de P, nada.
    expect(await flagsOk("assigned")).toMatchObject({ [legacy]: { team: true, canShare: true }, [p]: none });
    // Titular, co-titular y «todo el consultorio»: ven los planes, ninguno es equipo ni comparte.
    for (const a of ["owner", "coOwner", "sharedView"] as const) {
      const f = await flagsOk(a);
      expect(f, a).toMatchObject({ [p]: none, [legacy]: none, [departed]: none });
    }
    // No clínicos (C-HCR10): o no leen planes, o nivel `admin` sin la clave.
    for (const a of NON_CLINICAL) {
      const f = await flagsOf(a);
      if ("ok" in f) continue;
      for (const v of Object.values(f as Flags)) expect(v, a).toBe("sin clave");
    }
  });
});

// ─── D-HCR-3 · traspaso de responsable al re-planificar ───────────────────────────────────────────────────────────

const LUN_10 = { v: 1 as const, frequency: "weekly" as const, slots: [{ dow: 1 as const, startMin: 600 }] };
const HO_NOTES = "HCR-SENTINEL-HO-plan-notes";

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

describe.skipIf(!RUN)("BC2 · R-PLAN · PLAN_HANDOFF al cambiar el responsable (D-HCR-3)", () => {
  let db: PrismaClient;
  let K: EphemeralTenant;
  type Pro = { userId: string; practitionerId: string };
  let pro1: Pro;
  let pro2: Pro;
  let pro3: Pro;
  let patientId: string;

  async function newPlan(practitionerId: string, startDayKey: string): Promise<{ programId: string; sessionIds: string[] }> {
    asUser(K.userId);
    const input: PlanCreateInput = {
      idempotencyKey: randomUUID(),
      patientId,
      discipline: "KINESIOLOGY",
      practitionerId,
      serviceId: K.serviceId,
      locationId: null,
      schedule: LUN_10,
      startDayKey,
      totalSessions: 4,
      pricing: { mode: "PER_SESSION", pricePerSessionCents: 500_000 },
      rows: [],
      stateToken: "x",
    };
    const p = await previewPlan(input);
    if (!p.ok) throw new Error(p.error);
    const r = await createPlan({ ...input, stateToken: p.preview.stateToken, rows: acceptDefaults(p.preview) });
    if (!r.ok) throw new Error(`createPlan: ${JSON.stringify(r)}`);
    await db.treatmentProgram.update({ where: { id: r.programId }, data: { notes: HO_NOTES } });
    const sessions = await db.session.findMany({ where: { programId: r.programId }, orderBy: { index: "asc" }, select: { id: true } });
    return { programId: r.programId, sessionIds: sessions.map((s) => s.id) };
  }

  async function replanTo(programId: string, fromSessionId: string, startDayKey: string, practitionerId?: string) {
    asUser(K.userId);
    const req: Omit<ReplanPlanInput, "rows" | "stateToken"> = { programId, fromSessionId, schedule: LUN_10, startDayKey, ...(practitionerId ? { practitionerId } : {}) };
    const p = await previewReplanPlan(req);
    if (!p.ok) throw new Error(`preview: ${p.error}`);
    const r = await replanPlan({ ...req, rows: acceptDefaults(p.preview), stateToken: p.preview.stateToken });
    if (!r.ok) throw new Error(`replan: ${JSON.stringify(r)}`);
  }

  const planGrants = (programId: string) =>
    db.clinicalAccessGrant.findMany({
      where: { programId, scope: "PLAN" },
      select: { id: true, authorPractitionerId: true, granteePractitionerId: true, source: true, createdByUserId: true, revokedAt: true, revokeReason: true },
      orderBy: { createdAt: "asc" },
    });

  const notesFor = async (userId: string, programId: string) => {
    asUser(userId);
    const r = await getPlanDetail({ programId });
    if (!r.ok) throw new Error(r.error);
    return r.data.notes;
  };

  beforeAll(async () => {
    db = ownerClient();
    K = await createEphemeralTenant(db, { vertical: "KINESIOLOGY", plan: "PRO" });
    pro1 = await addPractitioner(db, K, "PRACTITIONER");
    pro2 = await addPractitioner(db, K, "PRACTITIONER");
    pro3 = await addPractitioner(db, K, "PRACTITIONER");
    for (const p of [pro1, pro2, pro3]) {
      await db.practitionerService.create({ data: { tenantId: K.tenantId, practitionerId: p.practitionerId, serviceId: K.serviceId, enabled: true } });
    }
    patientId = await addPatient(db, K, { assignedPractitionerId: pro1.practitionerId });
  }, 120_000);

  afterAll(async () => {
    asAnonymous();
    await K?.cleanup();
    await db?.$disconnect();
  });

  it("[HCR-R-PLAN-HO1] pro1 → pro2: el anterior recibe un PLAN_HANDOFF (autor = el nuevo) y sigue viendo las notas", async () => {
    const { programId, sessionIds } = await newPlan(pro1.practitionerId, "2030-03-04");
    expect(await planGrants(programId)).toEqual([]);
    await replanTo(programId, sessionIds[2], "2030-03-18", pro2.practitionerId);

    const gs = await planGrants(programId);
    expect(gs).toHaveLength(1);
    expect(gs[0]).toMatchObject({
      authorPractitionerId: pro2.practitionerId,
      granteePractitionerId: pro1.practitionerId,
      source: "PLAN_HANDOFF",
      createdByUserId: K.userId,
      revokedAt: null,
    });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { tenantId: K.tenantId, action: "hc.grant", entityId: patientId }, orderBy: { createdAt: "desc" } });
    expect(audit.payload).toMatchObject({ grantId: gs[0].id, scope: "PLAN", programId, source: "PLAN_HANDOFF" });
    expect(JSON.stringify(audit.payload)).not.toContain(HO_NOTES);

    // C-HCR6: el nuevo (responsable) y el anterior (PLAN) ven las notas; el Titular (datos `full`, no equipo), no.
    expect(await notesFor(pro2.userId, programId)).toBe(HO_NOTES);
    expect(await notesFor(pro1.userId, programId)).toBe(HO_NOTES);
    expect(await notesFor(K.userId, programId)).toBeNull();
    expect(await notesFor(pro3.userId, programId).catch((e: Error) => e.message)).toBe(PLAN_READ_COPY.forbidden);
  });

  it("[HCR-R-PLAN-HO2] y de vuelta pro2 → pro1: el PLAN de pro1 se revoca (SUPERSEDED) y pro2 recibe el suyo", async () => {
    const { programId, sessionIds } = await newPlan(pro1.practitionerId, "2030-05-06");
    await replanTo(programId, sessionIds[2], "2030-05-20", pro2.practitionerId);
    await replanTo(programId, sessionIds[3], "2030-06-03", pro1.practitionerId);
    const gs = await planGrants(programId);
    expect(gs.map((g) => [g.granteePractitionerId, g.authorPractitionerId, g.source, g.revokeReason])).toEqual([
      [pro1.practitionerId, pro2.practitionerId, "PLAN_HANDOFF", "SUPERSEDED"],
      [pro2.practitionerId, pro1.practitionerId, "PLAN_HANDOFF", null],
    ]);
    expect(gs.filter((g) => g.revokedAt === null)).toHaveLength(1);
    const revoke = await db.auditEvent.findFirstOrThrow({ where: { tenantId: K.tenantId, action: "hc.revoke", entityId: patientId }, orderBy: { createdAt: "desc" } });
    expect(revoke.payload).toMatchObject({ grantId: gs[0].id, reason: "SUPERSEDED" });
    expect(await notesFor(pro2.userId, programId)).toBe(HO_NOTES);
  });

  it("[HCR-R-PLAN-HO3] re-planificar sin cambiar el responsable no crea ni revoca grants", async () => {
    const { programId, sessionIds } = await newPlan(pro1.practitionerId, "2030-07-01");
    await replanTo(programId, sessionIds[2], "2030-07-22");
    expect(await planGrants(programId)).toEqual([]);
  });

  it("[HCR-R-PLAN-HO4] el anterior ya no atiende (suspendido): sin PLAN_HANDOFF y el re-planificar sigue", async () => {
    const { programId, sessionIds } = await newPlan(pro3.practitionerId, "2030-09-02");
    await db.membership.update({ where: { userId_tenantId: { userId: pro3.userId, tenantId: K.tenantId } }, data: { disabledAt: new Date(), disabledReason: "MANUAL" } });
    try {
      await replanTo(programId, sessionIds[2], "2030-09-23", pro2.practitionerId);
      expect(await planGrants(programId)).toEqual([]);
      expect((await db.treatmentProgram.findUniqueOrThrow({ where: { id: programId } })).practitionerId).toBe(pro2.practitionerId);
    } finally {
      await db.membership.update({ where: { userId_tenantId: { userId: pro3.userId, tenantId: K.tenantId } }, data: { disabledAt: null, disabledReason: null } });
    }
  });

  it("[HCR-R-PLAN-HO5] el anterior ya sigue el plan (PLAN vivo): no se duplica", async () => {
    const { programId, sessionIds } = await newPlan(pro1.practitionerId, "2030-11-04");
    // Defensa: un PLAN vivo hacia el responsable (no debería existir: el alta exige otro destinatario que el autor).
    await db.clinicalAccessGrant.create({
      data: {
        tenantId: K.tenantId,
        patientId,
        scope: "PLAN",
        authorPractitionerId: pro3.practitionerId,
        granteePractitionerId: pro1.practitionerId,
        programId,
        source: "MANUAL",
        createdByUserId: K.userId,
      },
    });
    await replanTo(programId, sessionIds[2], "2030-11-25", pro2.practitionerId);
    const live = (await planGrants(programId)).filter((g) => g.revokedAt === null);
    expect(live.map((g) => [g.granteePractitionerId, g.source])).toEqual([[pro1.practitionerId, "MANUAL"]]);
  });
});

/**
 * BC2 · HC por registro (M32, ADR-046) · R-SES (W2). Seguimiento y sesiones con la matriz de 15 actores
 * (`tests/integration/hcr-matrix-harness.ts`). Corre en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS =
 * prod) y `:service`. Se llaman las actions REALES de `lib/sessions.ts` (y `confirmSessionClinical` de K-GRANT); solo
 * se mockea la sesión/cookie (harness) y se instrumenta `@/lib/db` para contar sentencias.
 *
 * C-HCR6 (literal, extracto): «La parte clínica la ve el equipo: responsable (o el a cargo si el plan es legacy) ∪
 * grants `PLAN` ∪ custodio. El suplente escribe lo de su sesión y queda «Pendiente de confirmar» hasta que lo confirma
 * el responsable o un miembro del equipo.» D-HCR-4: `SessionExercise.notes` es clínico.
 *
 *   [HCR-R37]  getSessionDetail (R37): cada actor × S1/S2/S3; ⛔ ningún centinela ajeno en `JSON.stringify`, ✅ lo que
 *              la matriz dice que ve; el paciente viaja SIN `notes`/`diagnosis*` (antes `patient: true`); `clinical`.
 *   [HCR-R37b] el caso de Diagnóstico del plan: solo su autor (y el atajo); sin `notes` ni zonas.
 *   [HCR-R36]  listOpenSessions (R36): filtro de DATOS con grants vivos (PatientShare congelada) y turno conmigo con la
 *              constante; sin centinelas; el revocado no; misma cantidad de sentencias con la ampliación prendida.
 *   [HCR-I3]   «Sin evolución» cuenta lo clínico de TODOS (integridad, C-HCR4): lo ajeno no la vuelve «sin evolución».
 *   [HCR-S1]   el suplente escribe lo de su sesión → autor = él, «Pendiente de confirmar»; no pisa lo de otro; el resto
 *              (Titular, atajo, grant de registro, «todo el consultorio») no escribe lo clínico.
 *   [HCR-S2]   confirma el responsable; si el suplente lo vuelve a tocar, vuelve a pendiente.
 *   [HCR-S3]   confirma un miembro PLAN; si después lo edita el equipo, pasa a ser suyo (sin violar el CHECK).
 *   [HCR-S4]   nadie se confirma a sí mismo (el suplente no confirma; el autor del equipo tampoco).
 *   [HCR-S5]   el suplente no ve las otras sesiones clínicas ni las notas del plan.
 *   [HCR-R38]  escrituras: cerrar/«Cargar evolución» de quien no escribe lo clínico no borra lo ajeno; notas de ejercicio
 *              (D-HCR-4) solo equipo/suplente y estampan autor; quitar/sustituir un ejercicio con nota, igual.
 * [HCR-S6] (cambio de responsable → PLAN_HANDOFF) es de R-PLAN (`lib/plans-move-internal.ts`): handoff en bc2-handoffs.
 */
import { displayMemberName } from "@/lib/display-name";
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  addSessionExercise,
  completeSessionFromSeguimiento,
  getSessionDetail,
  listOpenSessions,
  loadSessionEvolution,
  removeSessionExercise,
  substituteSessionExercise,
  updateSessionExercise,
  updateSessionMeta,
} from "@/lib/sessions";
import { confirmSessionClinical } from "@/lib/clinical-grants";
import { CLINICAL_GRANT_COPY } from "@/lib/clinical-grants-types";
import { SESSION_CLINICAL_COPY } from "@/lib/sessions-types";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { measure } from "@/tests/helpers/query-counter";
import { ownerClient, sweepOrphanTestTenants, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import { nextSlot } from "@/tests/helpers/plan-factory";
import {
  HCR_ACTORS,
  createHcrMatrix,
  hcrLeaked,
  hcrMissing,
  hcrSentinel,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";
/** Centinela del paciente congelado (Patient.notes/diagnosis*, M32): no es un registro de la matriz, se mira aparte. */
const PATIENT_SENTINEL = "HCR-SENTINEL-patient-frozen";

describe.skipIf(!RUN)("BC2 R-SES · sesiones y Seguimiento con la matriz (C-HCR6, D-HCR-4)", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  let exerciseId: string;
  let nextIndex = 10;

  /** Sesión nueva del plan P (responsable = autor), con lo clínico que se pida. */
  async function mkSession(o: {
    practitioner: HcrActor;
    completedAt?: Date | null;
    scheduledFor?: Date;
    notes?: string | null;
    author?: HcrActor | null;
    confirmedBy?: HcrActor;
    exerciseNotes?: string | null;
  }): Promise<{ id: string; exId: string | null }> {
    const index = nextIndex++;
    const a = o.author ? m.actors[o.author] : null;
    const c = o.confirmedBy ? m.actors[o.confirmedBy] : null;
    const s = await db.session.create({
      data: {
        programId: m.programs.p,
        practitionerId: m.pid(o.practitioner),
        index,
        scheduledFor: o.scheduledFor ?? new Date(Date.parse("2026-10-05T13:00:00Z") + index * 86_400_000),
        completedAt: o.completedAt ?? null,
        notes: o.notes ?? null,
        ...(a ? { clinicalAuthorPractitionerId: a.practitionerId, clinicalAuthorUserId: a.userId, clinicalAuthoredAt: new Date() } : {}),
        ...(c ? { clinicalConfirmedAt: new Date(), clinicalConfirmedByUserId: c.userId, clinicalConfirmedByPractitionerId: c.practitionerId } : {}),
      },
      select: { id: true },
    });
    let exId: string | null = null;
    if (o.exerciseNotes !== undefined) {
      const x = await db.sessionExercise.create({
        data: { sessionId: s.id, exerciseId, order: 1, sets: 3, reps: 10, notes: o.exerciseNotes },
        select: { id: true },
      });
      exId = x.id;
    }
    return { id: s.id, exId };
  }

  const row = (id: string) => db.session.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    // El paciente con lo CONGELADO de M32 (notes/diagnosis*): el detalle de la sesión no lo tiene que traer nunca.
    await db.patient.update({
      where: { id: m.patientId },
      data: { notes: PATIENT_SENTINEL, diagnosisTitle: PATIENT_SENTINEL, diagnosisNote: PATIENT_SENTINEL },
    });
    // El suplente tiene un turno con el paciente (así tiene DATOS `full` con la ampliación por turno, C-HCR1).
    await db.booking.create({
      data: {
        tenantId: m.tenantId,
        patientId: m.patientId,
        practitionerId: m.pid("substitute"),
        serviceId: m.tenant.serviceId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
        copagoCents: 0,
      },
    });
    // Caso de Diagnóstico del autor colgado del plan P ([HCR-R37b]).
    await db.treatmentProgram.update({ where: { id: m.programs.p }, data: { caseId: m.records["case-author"].id } });
    const ex = await db.exercise.create({ data: { slug: `hcr-ses-${uniqueSuffix()}`, name: "Sentadilla HCR", tenantId: m.tenantId }, select: { id: true } });
    exerciseId = ex.id;
    // La matriz se mide con la ampliación por turno PRENDIDA (la prende el integrador al cerrar W2): el autor, el
    // suplente y `bookingOnly` solo tienen DATOS por su turno. Con la constante apagada no se abre nada más.
    __setHcrBookingDataAccessForTests(true);
  });

  afterEach(() => __setHcrBookingDataAccessForTests(true));

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    await m?.cleanup();
  });

  // ─── R37 · getSessionDetail ────────────────────────────────────────────────────────────────────────────────────────
  const SHOWN: Record<"s1" | "s2" | "s3", HcrRecord[]> = {
    s1: ["session-author", "exnote-author", "plannotes-author"],
    s2: ["sessionpending-substitute", "plannotes-author"],
    s3: ["sessionconfirmed-substitute", "plannotes-author"],
  };
  /** Con DATOS `full` (la detalle devuelve algo): todos menos los que no atienden. */
  const NO_DATA: readonly HcrActor[] = ["ownerNoAgenda", "secretary", "billing", "support"];

  it("[HCR-R37] cada actor × S1/S2/S3: ⛔ ningún centinela ajeno, ✅ lo suyo; el paciente sin notes/diagnosis*", async () => {
    for (const a of HCR_ACTORS) {
      for (const k of ["s1", "s2", "s3"] as const) {
        await m.asActor(a);
        const res = await getSessionDetail(m.sessions[k]);
        const json = JSON.stringify(res);
        expect(hcrLeaked(a, res), `${a} ${k}`).toEqual([]);
        expect(hcrMissing(a, res, SHOWN[k]), `${a} ${k}`).toEqual([]);
        expect(json, `${a} ${k}`).not.toContain(PATIENT_SENTINEL);
        if (NO_DATA.includes(a)) {
          expect(res, `${a} ${k}`).toBeNull();
          continue;
        }
        expect(res, `${a} ${k}`).not.toBeNull();
        expect(Object.keys(res!.program.patient).sort()).toEqual(["firstName", "id", "lastName"]);
      }
    }
  });

  it("[HCR-R37] `clinical`: ver, escribir, «Pendiente de confirmar» y «Confirmar» por actor", async () => {
    const view = async (a: HcrActor, k: "s1" | "s2" | "s3") => {
      await m.asActor(a);
      return (await getSessionDetail(m.sessions[k]))!.clinical;
    };
    // S2 = la escribió el suplente, sin confirmar. ZB-9 (ZF1): el equipo ve quién la cargó; nadie más.
    const subName = displayMemberName(
      (await db.userProfile.findUniqueOrThrow({ where: { id: m.actors.substitute.userId }, select: { fullName: true } })).fullName
    );
    expect(await view("author", "s2")).toEqual({ visible: true, writable: true, pendingConfirmation: true, canConfirm: true, clinicalAuthorName: subName });
    expect(await view("planTeam", "s2")).toEqual({ visible: true, writable: true, pendingConfirmation: true, canConfirm: true, clinicalAuthorName: subName });
    // «Con el AUTHOR del responsable solo se lee» (C-HCR6).
    expect(await view("shortcut", "s2")).toEqual({ visible: true, writable: false, pendingConfirmation: true, canConfirm: false });
    expect(await view("substitute", "s2")).toEqual({ visible: true, writable: true, pendingConfirmation: true, canConfirm: false });
    // Titular, co-titular, a cargo, «todo el consultorio», grant de registro y custodio de OTRO: nada de lo clínico.
    for (const a of ["owner", "coOwner", "assigned", "sharedView", "recordGrantee", "custodian", "bookingOnly"] as const) {
      expect(await view(a, "s2"), a).toEqual({ visible: false, writable: false, pendingConfirmation: false, canConfirm: false });
    }
    // S3 confirmada; S1 del autor (autor ∈ equipo: nada que confirmar). El suplente no escribe S1 (no es suya).
    expect(await view("author", "s3")).toMatchObject({ visible: true, pendingConfirmation: false, canConfirm: false });
    expect(await view("author", "s1")).toEqual({ visible: true, writable: true, pendingConfirmation: false, canConfirm: false });
    expect(await view("substitute", "s1")).toEqual({ visible: false, writable: false, pendingConfirmation: false, canConfirm: false });
  });

  it("[HCR-R37] con la ampliación por turno APAGADA nadie gana nada: solo turno ⇒ sin detalle", async () => {
    __setHcrBookingDataAccessForTests(false);
    for (const a of ["bookingOnly", "substitute", "author"] as const) {
      await m.asActor(a);
      expect(await getSessionDetail(m.sessions.s1), a).toBeNull();
    }
    // Con grant (DATOS por el grant): igual que con la constante prendida.
    await m.asActor("planTeam");
    const r = await getSessionDetail(m.sessions.s1);
    expect(hcrMissing("planTeam", r, SHOWN.s1)).toEqual([]);
  });

  it("[HCR-R37b] el caso del plan: solo su autor y el atajo; nunca `notes` ni zonas", async () => {
    for (const a of HCR_ACTORS) {
      if (NO_DATA.includes(a)) continue;
      await m.asActor(a);
      const r = await getSessionDetail(m.sessions.s1);
      const c = r!.program.case;
      if (a === "author" || a === "shortcut") {
        expect(c, a).not.toBeNull();
        expect(Object.keys(c!).sort(), a).toEqual(["authorId", "diagnoses", "id", "patientId"]);
      } else {
        expect(c, a).toBeNull();
      }
      expect(JSON.stringify(r), a).not.toContain(hcrSentinel("case-author"));
    }
  });

  // ─── R36 · listOpenSessions (filtro de DATOS) + I3 ─────────────────────────────────────────────────────────────────
  it("[HCR-R36] Seguimiento: grant vivo → lista; turno conmigo solo con la constante; revocado no; sin centinelas", async () => {
    // Abierta y vencida (plan ACTIVE): bucket «vencidas» (Prisma: ownPatientsWhere). Realizada ayer sin nada: «Sin
    // evolución» (SQL: accessSql). Las dos ramas del filtro.
    const open = await mkSession({ practitioner: "author", scheduledFor: new Date(Date.now() - 3 * 86_400_000) });
    const bare = await mkSession({ practitioner: "author", completedAt: new Date(Date.now() - 86_400_000) });
    const ids = async (a: HcrActor) => {
      await m.asActor(a);
      const b = await listOpenSessions();
      expect(hcrLeaked(a, b), a).toEqual([]);
      expect(JSON.stringify(b), a).not.toContain(PATIENT_SENTINEL);
      return {
        overdue: b.overdue.rows.map((r) => r.id),
        sinEv: (b.realizadasSinEvolucion?.rows ?? []).map((r) => r.id),
      };
    };
    for (const a of ["planTeam", "recordGrantee", "custodian", "assigned", "owner", "bookingOnly"] as const) {
      const r = await ids(a);
      expect(r.overdue, a).toContain(open.id);
      expect(r.sinEv, a).toContain(bare.id);
    }
    // Secretaria / Facturación: sin profesional, nada.
    for (const a of ["secretary", "billing"] as const) {
      const r = await ids(a);
      expect(r.overdue, a).not.toContain(open.id);
    }
    __setHcrBookingDataAccessForTests(false);
    const off = await ids("bookingOnly");
    expect(off.overdue).not.toContain(open.id);
    expect(off.sinEv).not.toContain(bare.id);
  });

  it("[HCR-R36] un grant revocado deja de listar (PatientShare ya no da nada)", async () => {
    const extra = await db.clinicalAccessGrant.create({
      data: {
        tenantId: m.tenantId,
        patientId: m.patientId,
        scope: "AUTHOR",
        authorPractitionerId: m.pid("author"),
        granteePractitionerId: m.pid("sharedView"),
        source: "MANUAL",
        createdByUserId: m.actors.author.userId,
      },
      select: { id: true },
    });
    const open = await mkSession({ practitioner: "author", scheduledFor: new Date(Date.now() - 2 * 86_400_000) });
    await m.asActor("sharedView");
    // `asActor` prende «todo el consultorio» para sharedView: se apaga para medir solo el grant.
    const seen = await m.withSharedView(false, async () => (await listOpenSessions()).overdue.rows.map((r) => r.id));
    expect(seen).toContain(open.id);
    await db.$executeRaw`UPDATE "ClinicalAccessGrant" SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"),
      "revokedByUserId" = ${m.actors.author.userId}, "revokeReason" = 'MANUAL' WHERE id = ${extra.id}`;
    const after = await m.withSharedView(false, async () => (await listOpenSessions()).overdue.rows.map((r) => r.id));
    expect(after).not.toContain(open.id);
  });

  it("[HCR-R36] presupuesto: la ampliación por turno no suma sentencias (va en la misma sentencia de cada bucket)", async () => {
    await m.asActor("planTeam");
    __setHcrBookingDataAccessForTests(false);
    const off = await measure(() => listOpenSessions());
    __setHcrBookingDataAccessForTests(true);
    const on = await measure(() => listOpenSessions());
    expect(on.m.statements).toBe(off.m.statements);
  });

  it("[HCR-I3] «Sin evolución» cuenta lo clínico de TODOS: lo del autor no aparece «sin evolución» para el Titular", async () => {
    const touched = await mkSession({ practitioner: "author", completedAt: new Date(Date.now() - 86_400_000), notes: "x", author: "author" });
    await m.asActor("owner");
    const b = await listOpenSessions();
    expect((b.realizadasSinEvolucion?.rows ?? []).map((r) => r.id)).not.toContain(touched.id);
    // Y su detalle no le muestra el contenido (integridad ≠ proyección, C-HCR4).
    const d = await getSessionDetail(touched.id);
    expect(d!.notes).toBeNull();
  });

  // ─── S1..S5 · el suplente (C-HCR6) ─────────────────────────────────────────────────────────────────────────────────
  it("[HCR-S1] el suplente escribe lo de su sesión → autor = él, «Pendiente de confirmar»; el resto no escribe lo clínico", async () => {
    const s = await mkSession({ practitioner: "substitute" });
    for (const a of ["owner", "coOwner", "shortcut", "recordGrantee", "assigned", "custodian", "bookingOnly"] as const) {
      await m.asActor(a);
      const r = await updateSessionMeta({ sessionId: s.id, notes: `intruso ${a}`, rpe: 1 });
      expect(r, a).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.notTeam });
    }
    expect((await row(s.id)).notes).toBeNull();

    await m.asActor("substitute");
    expect(await updateSessionMeta({ sessionId: s.id, notes: "HCR S1 nota del suplente", rpe: 4 })).toEqual({ ok: true, data: undefined });
    const r = await row(s.id);
    expect(r).toMatchObject({
      notes: "HCR S1 nota del suplente",
      rpe: 4,
      clinicalAuthorPractitionerId: m.pid("substitute"),
      clinicalAuthorUserId: m.actors.substitute.userId,
      clinicalConfirmedAt: null,
    });
    expect(r.clinicalAuthoredAt).not.toBeNull();

    // El responsable lo ve y lo ve «Pendiente de confirmar»; el Titular no ve el texto.
    await m.asActor("author");
    const d = await getSessionDetail(s.id);
    expect(d!.notes).toBe("HCR S1 nota del suplente");
    expect(d!.clinical).toMatchObject({ visible: true, writable: true, pendingConfirmation: true, canConfirm: true });
    expect(typeof d!.clinical.clinicalAuthorName).toBe("string"); // ZB-9: el responsable ve quién la cargó
    await m.asActor("owner");
    expect(JSON.stringify(await getSessionDetail(s.id))).not.toContain("HCR S1 nota del suplente");
  });

  it("[HCR-S1] el suplente no pisa lo que cargó otro en su sesión (no lo ve)", async () => {
    const s = await mkSession({ practitioner: "substitute", notes: "HCR S1 del responsable", author: "author" });
    await m.asActor("substitute");
    const d = await getSessionDetail(s.id);
    expect(d!.notes).toBeNull();
    expect(d!.clinical.writable).toBe(false);
    expect(await updateSessionMeta({ sessionId: s.id, notes: null, rpe: null })).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.othersContent });
    expect((await row(s.id)).notes).toBe("HCR S1 del responsable");
  });

  it("[HCR-S2] confirma el responsable; si el suplente lo vuelve a tocar, vuelve a «Pendiente de confirmar»", async () => {
    const s = await mkSession({ practitioner: "substitute" });
    await m.asActor("substitute");
    expect((await updateSessionMeta({ sessionId: s.id, notes: "HCR S2 v1", rpe: 3 })).ok).toBe(true);
    await m.asActor("author");
    expect((await confirmSessionClinical({ sessionId: s.id })).ok).toBe(true);
    expect(await row(s.id)).toMatchObject({ clinicalConfirmedByPractitionerId: m.pid("author") });
    expect((await getSessionDetail(s.id))!.clinical.pendingConfirmation).toBe(false);

    await m.asActor("substitute");
    expect((await updateSessionMeta({ sessionId: s.id, notes: "HCR S2 v2" })).ok).toBe(true);
    expect(await row(s.id)).toMatchObject({ clinicalConfirmedAt: null, clinicalConfirmedByPractitionerId: null, clinicalAuthorPractitionerId: m.pid("substitute") });
    await m.asActor("author");
    expect((await getSessionDetail(s.id))!.clinical.pendingConfirmation).toBe(true);
  });

  it("[HCR-S3] confirma un miembro PLAN; si después lo edita el equipo, pasa a ser suyo (sin violar el CHECK)", async () => {
    const s = await mkSession({ practitioner: "substitute" });
    await m.asActor("substitute");
    expect((await updateSessionMeta({ sessionId: s.id, notes: "HCR S3", rpe: 2 })).ok).toBe(true);
    await m.asActor("planTeam");
    expect((await confirmSessionClinical({ sessionId: s.id })).ok).toBe(true);
    expect(await row(s.id)).toMatchObject({ clinicalConfirmedByPractitionerId: m.pid("planTeam") });
    // El que confirmó edita: Session_clinical_confirm_check prohíbe confirmante = autor → la confirmación se limpia.
    expect((await updateSessionMeta({ sessionId: s.id, notes: "HCR S3 corregida por el equipo" })).ok).toBe(true);
    expect(await row(s.id)).toMatchObject({
      clinicalAuthorPractitionerId: m.pid("planTeam"),
      clinicalConfirmedAt: null,
      clinicalConfirmedByPractitionerId: null,
    });
    // Autor ∈ equipo: nada que confirmar.
    expect((await getSessionDetail(s.id))!.clinical.pendingConfirmation).toBe(false);
  });

  it("[HCR-S4] nadie se confirma a sí mismo: ni el suplente ni el autor del equipo", async () => {
    const s = await mkSession({ practitioner: "substitute" });
    await m.asActor("substitute");
    expect((await updateSessionMeta({ sessionId: s.id, rpe: 6 })).ok).toBe(true);
    expect(await confirmSessionClinical({ sessionId: s.id })).toEqual({ ok: false, error: CLINICAL_GRANT_COPY.sessionConfirmForbidden });
    expect((await row(s.id)).clinicalConfirmedAt).toBeNull();

    const own = await mkSession({ practitioner: "author" });
    await m.asActor("author");
    expect((await updateSessionMeta({ sessionId: own.id, notes: "HCR S4 propia" })).ok).toBe(true);
    const c = await confirmSessionClinical({ sessionId: own.id });
    expect(c.ok).toBe(false);
    expect((await row(own.id)).clinicalConfirmedAt).toBeNull();
  });

  it("[HCR-S5] el suplente no ve las otras sesiones clínicas ni las notas del plan; sí las suyas", async () => {
    await m.asActor("substitute");
    const other = await getSessionDetail(m.sessions.s1);
    expect(other).not.toBeNull();
    expect(other).toMatchObject({ notes: null, rpe: null, paInPre: null, paInPost: null });
    expect(other!.exercises.every((x) => x.notes === null)).toBe(true);
    expect(other!.program.notes).toBeNull();
    expect(hcrLeaked("substitute", other)).toEqual([]);
    const mine = await getSessionDetail(m.sessions.s2);
    expect(mine!.notes).toBe(hcrSentinel("sessionpending-substitute"));
    expect(mine!.program.notes).toBeNull();
  });

  // ─── R38 · escrituras ──────────────────────────────────────────────────────────────────────────────────────────────
  it("[HCR-R38] cerrar sin poder escribir lo clínico: con el panel vacío cierra y NO borra lo ajeno; con texto, rechazo", async () => {
    const s = await mkSession({ practitioner: "author", notes: "HCR R38 del autor", author: "author", scheduledFor: new Date(Date.now() - 86_400_000) });
    await m.asActor("owner");
    expect(await completeSessionFromSeguimiento(s.id, { notes: "del Titular", rpe: 2 })).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.notTeam });
    expect((await row(s.id)).completedAt).toBeNull();
    const r = await completeSessionFromSeguimiento(s.id, { notes: null, rpe: null });
    expect(r.ok).toBe(true);
    expect(await row(s.id)).toMatchObject({ notes: "HCR R38 del autor", clinicalAuthorPractitionerId: m.pid("author") });
    expect((await row(s.id)).completedAt).not.toBeNull();
  });

  it("[HCR-R38] «Cargar evolución»: el suplente la carga en lo suyo (autor = él); el Titular no", async () => {
    const s = await mkSession({ practitioner: "substitute", completedAt: new Date(Date.now() - 3_600_000) });
    await m.asActor("owner");
    expect(await loadSessionEvolution(s.id, { notes: "del Titular" })).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.notTeam });
    await m.asActor("substitute");
    expect(await loadSessionEvolution(s.id, { notes: "HCR R38 evolución", rpe: 5 })).toEqual({ ok: true, data: { loaded: true } });
    expect(await row(s.id)).toMatchObject({ notes: "HCR R38 evolución", clinicalAuthorPractitionerId: m.pid("substitute"), clinicalConfirmedAt: null });
  });

  it("[HCR-R38] notas de ejercicio (D-HCR-4): solo equipo/suplente, estampan autor; estado y series siguen siendo operativos", async () => {
    const s = await mkSession({ practitioner: "author", exerciseNotes: null });
    await m.asActor("owner");
    expect(await updateSessionExercise({ sessionExerciseId: s.exId!, notes: "del Titular" })).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.notTeam });
    expect(await updateSessionExercise({ sessionExerciseId: s.exId!, status: "DONE", sets: 4 })).toEqual({ ok: true, data: undefined });
    await m.asActor("planTeam");
    expect(await updateSessionExercise({ sessionExerciseId: s.exId!, notes: "HCR R38 nota de ejercicio" })).toEqual({ ok: true, data: undefined });
    expect(await row(s.id)).toMatchObject({ clinicalAuthorPractitionerId: m.pid("planTeam") });
    // Agregar con nota también es escribir lo clínico.
    await m.asActor("owner");
    expect(await addSessionExercise({ sessionId: s.id, exerciseId, notes: "nota del Titular" })).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.notTeam });
    const plain = await addSessionExercise({ sessionId: s.id, exerciseId });
    expect(plain.ok).toBe(true);
    // El detalle del Titular no trae la nota del ejercicio.
    const d = await getSessionDetail(s.id);
    expect(JSON.stringify(d)).not.toContain("HCR R38 nota de ejercicio");
  });

  it("[HCR-R38] quitar o sustituir un ejercicio CON nota: quien no es del equipo ve el copy de C-HCR4; el autor, el de §A-1 (BC4); sin nota, operativo", async () => {
    const s = await mkSession({ practitioner: "author", exerciseNotes: "HCR R38 nota a borrar", author: "author" });
    await m.asActor("owner");
    expect(await removeSessionExercise(s.exId!)).toEqual({ ok: false, error: SESSION_CLINICAL_COPY.exerciseWithNotes });
    expect(await substituteSessionExercise({ sessionExerciseId: s.exId!, newExerciseId: exerciseId })).toEqual({
      ok: false,
      error: SESSION_CLINICAL_COPY.exerciseWithNotes,
    });
    expect(await db.sessionExercise.count({ where: { id: s.exId! } })).toBe(1);
    const bare = await mkSession({ practitioner: "author", exerciseNotes: null });
    expect(await removeSessionExercise(bare.exId!)).toEqual({ ok: true, data: undefined });
    await m.asActor("author");
    // BC4 §A-1 / D-ARC-3 ([ARC-SES1]): el AUTOR tampoco borra un ejercicio con registro; el guard va DESPUÉS del gate clínico.
    expect(await removeSessionExercise(s.exId!)).toEqual({
      ok: false,
      error: "Este ejercicio tiene registro: marcalo como Salteado y agregá el nuevo",
    });
    expect(await db.sessionExercise.count({ where: { id: s.exId! } })).toBe(1);
  });
});

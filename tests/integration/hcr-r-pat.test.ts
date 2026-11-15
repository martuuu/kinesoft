/**
 * BC2 · HC por registro (M32, ADR-046) · R-PAT (W2). Perfil del paciente por registro: lecturas R21-R24, R31, R35, R41,
 * R42, R44 de bc-design-hcr §0.1 con la matriz de 15 actores (`tests/integration/hcr-matrix-harness.ts`). Corre en
 * `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 *
 * Se llaman las actions / el loader REALES; solo se mockea la sesión/cookie (harness) y el contador de sentencias (que
 * escucha, no reemplaza). Cada ⛔ afirma que `JSON.stringify` de la respuesta NO contiene el centinela; cada ✅, que sí.
 * Además `Patient.notes/diagnosisTitle/diagnosisNote` (congeladas desde M32) llevan un centinela propio (`FROZEN`) que
 * NADIE tiene que ver en ninguna lectura del perfil.
 *
 *   [HCR-R-PAT1]  R22 getPatientCore: «Mi diagnóstico» = el resumen PROPIO; los resúmenes ajenos visibles (AUTHOR /
 *                 custodia) van en `clinicalSummaries` con su autor; nunca las columnas congeladas.
 *   [HCR-R-PAT2]  R22 + R31 + R35 loader del perfil (tx 1): core, turnos (texto por turno, C-HCR9) y planes (notas del
 *                 plan y de las sesiones solo para el equipo, C-HCR6) = la matriz.
 *   [HCR-R-PAT2b] Lo mismo con la ampliación por turno APAGADA (estado de prod hasta el cierre de W2): ninguna fuga.
 *   [HCR-R-PAT3]  R31 getPatientBookingsSummary / getPatientBookingsAll: el texto de un turno es de su profesional.
 *   [HCR-R-PAT4]  R21 getPatientActivity (PA-10): eventos de sesión y archivo solo si la entidad es visible; paciente,
 *                 turnos y planes siempre.
 *   [HCR-R-PAT5]  R41 listPatientExerciseShares (D-HCR-6, PA-3): solo los compartidos visibles; corregir / quitar / link
 *                 solo el autor o su custodio (con el atajo AUTHOR solo se lee; uno que no ve = «no lo encontramos»).
 *   [HCR-R-PAT6]  R44 «Compartir mi HC con…» → grants AUTHOR (PA-9): compartir abre «Mi diagnóstico» al destinatario y
 *                 revocar lo corta (centinela); revocar no borra; audit sin texto; no clínicos y sin `full` → ⛔; nadie
 *                 escribe `PatientShare`. CZ-SEC (INT-W3-H2): `setPatientShares` / `getPatientShareList` se borraron;
 *                 el caso corre sobre `shareAuthorClinicalRecord` / `revokeAllClinicalGrants` (las que usa el panel).
 *   [HCR-R-PAT7]  R23/R24 escrituras: alta, «Editar paciente» y «Usar como diagnóstico» escriben el resumen del AUTOR
 *                 (nunca `Patient`); el Titular no ve el diagnóstico del kine y viceversa (decisión 7).
 *   [HCR-R-PAT8]  C-HCR3: el loader, la actividad y los ejercicios suman sentencias por request, no por fila.
 *   [HCR-R-PAT9]  R42 searchPatientsForAssignment: sin HC; el filtro de DATOS sigue a `bulkPatientAccess` (turno con la
 *                 ampliación prendida).
 */
import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  createPatient,
  getPatientActivity,
  getPatientBookingsAll,
  getPatientBookingsSummary,
  getPatientCore,
  setPatientDiagnosis,
  updatePatient,
} from "@/lib/patients";
import { revokeAllClinicalGrants, shareAuthorClinicalRecord } from "@/lib/clinical-grants";
import { loadPatientProfile } from "@/lib/patient-profile-loader";
import {
  getOrCreateExerciseShareLink,
  listPatientExerciseShares,
  revokeExerciseShare,
  updateExerciseSharePrescription,
} from "@/lib/patient-exercise-shares";
import { searchPatientsForAssignment } from "@/lib/diagnosis";
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { measure } from "@/tests/helpers/query-counter";
import { ownerClient, sweepOrphanTestTenants, uniqueSuffix } from "@/tests/helpers/tenant-factory";
import {
  HCR_ACTORS,
  createHcrMatrix,
  hcrExpectVisible,
  hcrLeaked,
  hcrMissing,
  hcrSentinel,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";

/** Centinela de las columnas congeladas de `Patient` (M32: solo el export completo las lee). */
const FROZEN = "HCR-SENTINEL-FROZEN-patient-columns";

/**
 * Con DATOS `full` sobre el paciente de la matriz con la ampliación por turno prendida (C-HCR1): Titular y co-titular
 * que atienden, «todo el consultorio», el a cargo, los que tienen un turno (autor, bookingOnly) y los que tienen un
 * grant vivo (recordGrantee, shortcut, custodian, planTeam). El suplente no tiene turno ni grant → básico.
 */
const FULL: readonly HcrActor[] = [
  "author",
  "recordGrantee",
  "shortcut",
  "bookingOnly",
  "assigned",
  "owner",
  "coOwner",
  "sharedView",
  "custodian",
  "planTeam",
];
const isFull = (a: HcrActor) => FULL.includes(a);

const SUMMARIES = ["summary-author", "summary-departed"] as const satisfies readonly HcrRecord[];
const BOOKING_TEXT = ["bookingtext-author", "bookingtext-bookingonly"] as const satisfies readonly HcrRecord[];
const PLAN_TEXT = [
  "plannotes-author",
  "plannotes-assigned",
  "plannotes-departed",
  "session-author",
  "sessionpending-substitute",
  "sessionconfirmed-substitute",
] as const satisfies readonly HcrRecord[];
const ACTIVITY = [
  "session-author",
  "sessionpending-substitute",
  "sessionconfirmed-substitute",
  "file-author",
  "fileb-author",
  "file-departed",
] as const satisfies readonly HcrRecord[];

const SHARE_NOT_FOUND = "No encontramos ese ejercicio compartido. Actualizá la página.";
const SHARE_NOT_AUTHOR = "Solo quien lo compartió (o quien recibió su historia clínica) puede cambiarlo.";

describe.skipIf(!RUN)("BC2 R-PAT · perfil del paciente por registro (R21-R24, R31, R35, R41, R42, R44) con la matriz", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  /** Ids de los eventos de actividad sembrados (con su centinela en el payload). */
  const neutralEvents: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    // Columnas congeladas con texto: si algún lector las devolviera, el centinela aparecería.
    await db.patient.update({
      where: { id: m.patientId },
      data: { notes: FROZEN, diagnosisTitle: FROZEN.slice(0, 40), diagnosisNote: FROZEN },
    });
    // Actividad (R21): un evento por sesión y por archivo con el centinela del registro en el payload (como hoy llevan
    // dolor/esfuerzo y el nombre del archivo), más paciente, turno y plan sin texto (van siempre).
    const ev = (entity: string, entityId: string, payload: Record<string, unknown>) =>
      db.auditEvent.create({
        data: { tenantId: m.tenantId, actorId: m.actors.author.userId, action: `hcr.test.${entity}`, entity, entityId, payload: payload as object },
        select: { id: true },
      });
    for (const r of ACTIVITY) await ev(m.records[r].table, m.records[r].id, { probe: hcrSentinel(r) });
    neutralEvents.push((await ev("Patient", m.patientId, { fields: ["phone"] })).id);
    neutralEvents.push((await ev("Booking", m.records["bookingtext-author"].id, { status: "CONFIRMED" })).id);
    neutralEvents.push((await ev("TreatmentProgram", m.programs.p, { fields: ["schedule"] })).id);
  });

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    await m?.cleanup();
    await db?.$disconnect();
  });

  const noFrozen = (payload: unknown) => expect(JSON.stringify(payload) ?? "").not.toContain(FROZEN.slice(0, 40));

  /** Tx 1 del perfil (la que es de R-PAT: core + turnos + planes); la clinical home (tx 3) es de R-HC. */
  async function profileTx(patientId: string) {
    const actor = await getActor();
    return runWithRls(actor.tenantId, (tx) => loadPatientProfile(actor, tx, { patientId, noteBookingId: null }));
  }

  // ── [HCR-R-PAT1] R22 getPatientCore ─────────────────────────────────────────────────────────────────────────────────
  describe("ampliación por turno PRENDIDA (como al cerrar W2)", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it.each(HCR_ACTORS)("[HCR-R-PAT1] getPatientCore · %s: sin fugas, sin faltantes, sin columnas congeladas", async (a) => {
      await m.asActor(a);
      const core = await getPatientCore(m.patientId);
      expect(hcrLeaked(a, core)).toEqual([]);
      noFrozen(core);
      expect(hcrMissing(a, core, isFull(a) ? SUMMARIES : [])).toEqual([]);
      expect(core?.access).toBe(isFull(a) ? "full" : ["ownerNoAgenda", "secretary", "billing", "support"].includes(a) ? "admin" : "basic");
    });

    it("[HCR-R-PAT1] «Mi diagnóstico» = el resumen propio; los ajenos visibles, aparte y con su autor", async () => {
      await m.asActor("author");
      const mine = await getPatientCore(m.patientId);
      if (mine?.access !== "full") throw new Error("esperaba full");
      expect(mine.notes).toBe(hcrSentinel("summary-author"));
      expect(mine.diagnosisTitle).toBe(hcrSentinel("summary-author"));
      expect("clinicalSummaries" in mine && mine.clinicalSummaries.map((s) => [s.authorPractitionerId, s.mine])).toEqual([
        [m.pid("author"), true],
      ]);

      // El atajo AUTHOR: lee lo del autor, pero su «Mi diagnóstico» es el suyo (vacío).
      await m.asActor("shortcut");
      const sc = await getPatientCore(m.patientId);
      if (sc?.access !== "full") throw new Error("esperaba full");
      expect(sc).toMatchObject({ notes: null, diagnosisTitle: null, diagnosisNote: null });
      expect("clinicalSummaries" in sc && sc.clinicalSummaries.map((s) => [s.authorPractitionerId, s.mine])).toEqual([
        [m.pid("author"), false],
      ]);
      expect("clinicalSummaries" in sc && sc.clinicalSummaries[0].authorName).toBeTruthy();

      // El custodio ve el del que se fue (C-HCR7).
      await m.asActor("custodian");
      const cu = await getPatientCore(m.patientId);
      if (cu?.access !== "full") throw new Error("esperaba full");
      expect("clinicalSummaries" in cu && cu.clinicalSummaries.map((s) => s.authorPractitionerId)).toEqual([m.departed.practitionerId]);

      // El Titular y «todo el consultorio» (DATOS `full`) no ven ninguno (decisión 7, C-HCR2).
      for (const a of ["owner", "sharedView", "assigned"] as const) {
        await m.asActor(a);
        const c = await getPatientCore(m.patientId);
        expect(c && "clinicalSummaries" in c ? c.clinicalSummaries : null, a).toEqual([]);
      }
    });

    // ── [HCR-R-PAT2] loader del perfil (tx 1) ─────────────────────────────────────────────────────────────────────────
    it.each(HCR_ACTORS)("[HCR-R-PAT2] loadPatientProfile (tx 1) · %s: core + turnos + planes = la matriz", async (a) => {
      await m.asActor(a);
      const r = await profileTx(m.patientId);
      expect(hcrLeaked(a, r)).toEqual([]);
      noFrozen(r);
      expect(r.access).toBe(isFull(a) ? "full" : ["ownerNoAgenda", "secretary", "billing", "support"].includes(a) ? "admin" : "basic");
      expect(hcrMissing(a, r, isFull(a) ? [...SUMMARIES, ...BOOKING_TEXT, ...PLAN_TEXT] : [])).toEqual([]);
    });

    // ── [HCR-R-PAT3] R31 turnos del perfil ────────────────────────────────────────────────────────────────────────────
    it.each(HCR_ACTORS)("[HCR-R-PAT3] turnos (Resumen y Facturación) · %s: el texto es del profesional del turno", async (a) => {
      await m.asActor(a);
      const summary = await getPatientBookingsSummary(m.patientId, 10);
      const all = await getPatientBookingsAll(m.patientId);
      for (const res of [summary, all]) {
        expect(hcrLeaked(a, res)).toEqual([]);
        expect(hcrMissing(a, res, isFull(a) ? BOOKING_TEXT : [])).toEqual([]);
      }
      // La fila del Resumen no gana la clave del profesional (se usa solo para redactar).
      for (const b of summary) expect(b).not.toHaveProperty("practitionerId");
    });

    // ── [HCR-R-PAT4] R21 actividad ────────────────────────────────────────────────────────────────────────────────────
    it.each(HCR_ACTORS)("[HCR-R-PAT4] getPatientActivity · %s: sesiones y archivos solo si son visibles", async (a) => {
      await m.asActor(a);
      const feed = await getPatientActivity(m.patientId, { limit: 200 });
      expect(hcrLeaked(a, feed)).toEqual([]);
      expect(hcrMissing(a, feed, isFull(a) ? ACTIVITY : [])).toEqual([]);
      // Paciente, turno y plan van siempre para quien tiene DATOS `full` (PA-10); nada para el resto.
      const ids = new Set(feed.map((e) => e.id));
      for (const id of neutralEvents) expect(ids.has(id), `${a} / ${id}`).toBe(isFull(a));
    });

    // ── [HCR-R-PAT5] R41 ejercicios compartidos ───────────────────────────────────────────────────────────────────────
    it.each(HCR_ACTORS)("[HCR-R-PAT5] listPatientExerciseShares · %s: solo los visibles (D-HCR-6)", async (a) => {
      await m.asActor(a);
      const res = await listPatientExerciseShares({ patientId: m.patientId, includeRevoked: true });
      expect(hcrLeaked(a, res)).toEqual([]);
      expect(hcrMissing(a, res, isFull(a) ? ["exshare-author"] : [])).toEqual([]);
      if (res.ok) {
        const seen = res.data.map((x) => x.id);
        expect(seen.includes(m.records["exshare-author"].id), a).toBe(hcrExpectVisible(a, "exshare-author"));
      }
    });

    it("[HCR-R-PAT5] corregir / quitar / link: el autor o su custodio; el atajo solo lee; quien no ve, «no lo encontramos»", async () => {
      const exercise = () =>
        db.exercise.create({ data: { slug: `hcr-pat-${uniqueSuffix()}`, name: "Plancha HCR", tenantId: m.tenantId }, select: { id: true } });
      const mk = async (sharedByUserId: string) => {
        const ex = await exercise();
        return db.patientExerciseShare.create({
          data: { tenantId: m.tenantId, patientId: m.patientId, exerciseId: ex.id, sets: 2, reps: 8, instructions: "HCR-PAT5", sharedByUserId },
          select: { id: true, updatedAt: true },
        });
      };
      const own = await mk(m.actors.author.userId);
      const upd = (s: { id: string; updatedAt: Date }) =>
        updateExerciseSharePrescription({ id: s.id, expectedUpdatedAt: s.updatedAt.toISOString(), prescription: { sets: 3, reps: 10 } });

      await m.asActor("shortcut"); // lee por el atajo AUTHOR, no es el autor
      expect(await upd(own)).toEqual({ ok: false, error: SHARE_NOT_AUTHOR });
      expect(await revokeExerciseShare({ id: own.id })).toEqual({ ok: false, error: SHARE_NOT_AUTHOR });
      expect(await getOrCreateExerciseShareLink({ id: own.id })).toEqual({ ok: false, error: SHARE_NOT_AUTHOR });
      for (const a of ["owner", "assigned", "recordGrantee"] as const) {
        await m.asActor(a); // DATOS `full`, pero no lo ve
        expect(await upd(own), a).toEqual({ ok: false, error: SHARE_NOT_FOUND });
        expect(await revokeExerciseShare({ id: own.id }), a).toEqual({ ok: false, error: SHARE_NOT_FOUND });
      }
      expect(await db.patientExerciseShare.findUniqueOrThrow({ where: { id: own.id } })).toMatchObject({ sets: 2, revokedAt: null, publicCode: null });

      await m.asActor("author");
      const ok = await upd(own);
      expect(ok.ok).toBe(true);
      expect((await revokeExerciseShare({ id: own.id })).ok).toBe(true);

      // El custodio maneja lo del que se fue (C-HCR7).
      const gone = await mk(m.departed.userId);
      await m.asActor("custodian");
      expect((await revokeExerciseShare({ id: gone.id })).ok).toBe(true);
      expect((await db.patientExerciseShare.findUniqueOrThrow({ where: { id: gone.id } })).revokedAt).not.toBeNull();
    });

    // ── [HCR-R-PAT9] R42 picker de Diagnóstico ────────────────────────────────────────────────────────────────────────
    it.each(HCR_ACTORS)("[HCR-R-PAT9] searchPatientsForAssignment · %s: sin HC; filas = DATOS full", async (a) => {
      await m.asActor(a);
      const rows = await searchPatientsForAssignment("Matriz");
      expect(hcrLeaked(a, rows)).toEqual([]);
      noFrozen(rows);
      // Los que ven todo por rol («todo el consultorio», Titular, co-titular) o tienen el paciente (a cargo, grant,
      // turno) lo encuentran; el suplente (básico) y los no clínicos, no.
      expect(rows.map((r) => r.id).includes(m.patientId), a).toBe(isFull(a));
    });
  });

  describe("[HCR-R-PAT2b] ampliación por turno APAGADA (estado de prod hasta el cierre de W2)", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(false));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it.each(HCR_ACTORS)("[HCR-R-PAT2b] %s: ninguna fuga en core, perfil, turnos, actividad, ejercicios y picker", async (a) => {
      await m.asActor(a);
      for (const res of [
        await getPatientCore(m.patientId),
        await profileTx(m.patientId),
        await getPatientBookingsSummary(m.patientId, 10),
        await getPatientBookingsAll(m.patientId),
        await getPatientActivity(m.patientId, { limit: 200 }),
        await listPatientExerciseShares({ patientId: m.patientId, includeRevoked: true }),
        await searchPatientsForAssignment("Matriz"),
      ]) {
        expect(hcrLeaked(a, res)).toEqual([]);
        noFrozen(res);
      }
    });
  });

  // ── [HCR-R-PAT6] R44 «Compartir mi HC con…» ───────────────────────────────────────────────────────────────────────
  // Sobre el OTRO paciente de la matriz (a cargo del autor): no toca los grants de la matriz que usan los demás casos.
  describe("[HCR-R-PAT6] «Compartir mi HC con…» → grants AUTHOR", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));
    const DX = "HCR-SENTINEL-PAT6-dx-author";
    // Destinatarios AUTHOR vivos del autor sobre el paciente (lo que leía `getPatientShareList`, borrada en CZ-SEC).
    const liveAuthorGrantees = async (pid: string, author: string) =>
      (
        await db.clinicalAccessGrant.findMany({
          where: { tenantId: m.tenantId, patientId: pid, scope: "AUTHOR", authorPractitionerId: author, revokedAt: null },
          select: { granteePractitionerId: true },
        })
      ).map((g) => g.granteePractitionerId);

    it("[HCR-R-PAT6] el autor comparte SU HC: el destinatario ve su diagnóstico; revocar lo corta y no borra", async () => {
      const pid = m.otherPatientId;
      await m.asActor("author");
      expect((await setPatientDiagnosis(pid, DX, "")).ok).toBe(true);

      // Antes de compartir: planTeam no tiene nada de este paciente (básico, sin centinela).
      await m.asActor("planTeam");
      expect(JSON.stringify(await getPatientCore(pid))).not.toContain(DX);
      expect((await getPatientCore(pid))?.access).toBe("basic");

      await m.asActor("author");
      // A sí mismo no: el atajo nuevo lo rechaza entero (antes se descartaba en silencio) y no escribe nada.
      expect((await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: [m.pid("planTeam"), m.pid("author")] })).ok).toBe(false);
      expect(await liveAuthorGrantees(pid, m.pid("author"))).toEqual([]);
      expect(await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: [m.pid("planTeam")] })).toMatchObject({
        ok: true,
        data: { created: 1, alreadyShared: 0 },
      });
      const where = { tenantId: m.tenantId, patientId: pid, scope: "AUTHOR", authorPractitionerId: m.pid("author"), granteePractitionerId: m.pid("planTeam") };
      expect(await db.clinicalAccessGrant.count({ where: { ...where, revokedAt: null } })).toBe(1);
      // Nunca hacia uno mismo y nunca `PatientShare` (congelada, PA-9).
      expect(await db.clinicalAccessGrant.count({ where: { patientId: pid, granteePractitionerId: m.pid("author") } })).toBe(0);
      expect(await db.patientShare.count({ where: { patientId: pid } })).toBe(0);
      expect(await liveAuthorGrantees(pid, m.pid("author"))).toEqual([m.pid("planTeam")]);
      // Idempotente: otra vez lo mismo = un solo vivo («ya estaba», sin error).
      expect(await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: [m.pid("planTeam")] })).toMatchObject({
        ok: true,
        data: { created: 0, alreadyShared: 1 },
      });
      expect(await db.clinicalAccessGrant.count({ where: { ...where, revokedAt: null } })).toBe(1);

      // El destinatario ve «Mi diagnóstico» del autor (aparte, con el autor), no como propio.
      await m.asActor("planTeam");
      const seen = await getPatientCore(pid);
      expect(seen?.access).toBe("full");
      expect(JSON.stringify(seen)).toContain(DX);
      if (seen?.access === "full") expect(seen.diagnosisTitle).toBeNull();
      // El destinatario no tiene compartidos propios sobre este paciente (nunca los del autor como suyos).
      expect(await liveAuthorGrantees(pid, m.pid("planTeam"))).toEqual([]);
      // El Titular (DATOS `full`) nunca ve el diagnóstico del autor (decisión 7).
      await m.asActor("owner");
      expect(JSON.stringify(await getPatientCore(pid))).not.toContain(DX);

      // Revocar («Dejar de compartir»): se corta en el acto, la fila queda revocada (nunca se borra).
      await m.asActor("author");
      expect(await revokeAllClinicalGrants({ patientId: pid, granteePractitionerId: m.pid("planTeam") })).toMatchObject({
        ok: true,
        data: { revokedAuthor: 1 },
      });
      expect(await db.clinicalAccessGrant.count({ where: { ...where, revokedAt: null } })).toBe(0);
      expect(await db.clinicalAccessGrant.count({ where: { ...where, revokeReason: "REVOKE_ALL", revokedByUserId: m.actors.author.userId } })).toBe(1);
      await m.asActor("planTeam");
      expect(JSON.stringify(await getPatientCore(pid))).not.toContain(DX);

      // Audit `hc.grant` / `hc.revoke` en la tx, sin texto (ni nombre del paciente ni diagnóstico).
      const audits = await db.auditEvent.findMany({ where: { tenantId: m.tenantId, entityId: pid, action: { in: ["hc.grant", "hc.revoke"] } } });
      expect(audits.map((x) => x.action).sort()).toEqual(["hc.grant", "hc.revoke"]);
      const payloads = JSON.stringify(audits.map((x) => x.payload));
      expect(payloads).not.toContain(DX);
      expect(payloads).not.toContain("Otro HCR");
    });

    it("[HCR-R-PAT6] ⛔ no clínicos, soporte y quien no tiene DATOS `full`: no comparten ni escriben nada", async () => {
      const pid = m.otherPatientId;
      const before = await db.clinicalAccessGrant.count({ where: { patientId: pid } });
      for (const a of ["secretary", "billing", "ownerNoAgenda", "support", "substitute", "recordGrantee"] as const) {
        await m.asActor(a);
        const r = await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: [m.pid("planTeam")] });
        expect(r.ok, a).toBe(false);
      }
      expect(await db.clinicalAccessGrant.count({ where: { patientId: pid } })).toBe(before);
      // Un destinatario que no atiende (el que se fue): el atajo rechaza la lista entera (no hay oráculo de ids) y no
      // hay grant hacia él.
      await m.asActor("author");
      expect((await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: [m.departed.practitionerId] })).ok).toBe(false);
      expect(await db.clinicalAccessGrant.count({ where: { patientId: pid, revokedAt: null, scope: "AUTHOR" } })).toBe(0);
      // Entrada basura por RPC.
      expect((await shareAuthorClinicalRecord({ patientId: "x".repeat(65), granteePractitionerIds: [m.pid("planTeam")] })).ok).toBe(false);
      expect((await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: "x" })).ok).toBe(false);
      expect((await shareAuthorClinicalRecord({ patientId: pid, granteePractitionerIds: [] })).ok).toBe(false);
    });
  });

  // ── [HCR-R-PAT7] R23/R24 escrituras al resumen del autor ───────────────────────────────────────────────────────────
  describe("[HCR-R-PAT7] alta, «Editar paciente» y «Usar como diagnóstico» → resumen del AUTOR", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it("[HCR-R-PAT7] cada uno escribe y ve SOLO lo suyo; `Patient` (congelada) no se toca", async () => {
      const pid = m.otherPatientId; // a cargo del autor: el autor y el Titular tienen DATOS `full`
      const frozen = await db.patient.findUniqueOrThrow({ where: { id: pid }, select: { notes: true, diagnosisTitle: true, diagnosisNote: true, updatedAt: true } });
      const OWN_DX = "HCR-SENTINEL-PAT7-dx-owner";
      const OWN_NOTES = "HCR-SENTINEL-PAT7-notes-owner";

      await m.asActor("owner");
      expect((await setPatientDiagnosis(pid, OWN_DX, "nota del Titular")).ok).toBe(true);
      const upd = await updatePatient({ id: pid, notes: OWN_NOTES, expectedUpdatedAt: (await db.patient.findUniqueOrThrow({ where: { id: pid } })).updatedAt.toISOString() });
      expect(upd.ok).toBe(true);
      const ownerSummary = await db.patientClinicalSummary.findFirstOrThrow({
        where: { tenantId: m.tenantId, patientId: pid, authorPractitionerId: m.pid("owner") },
      });
      expect(ownerSummary).toMatchObject({ diagnosisTitle: OWN_DX, diagnosisNote: "nota del Titular", notes: OWN_NOTES, source: "APP" });
      // Las columnas viejas, intactas; el lock optimista sigue moviéndose (cubre las notas como antes).
      const after = await db.patient.findUniqueOrThrow({ where: { id: pid }, select: { notes: true, diagnosisTitle: true, diagnosisNote: true, updatedAt: true } });
      expect({ ...after, updatedAt: undefined }).toEqual({ ...frozen, updatedAt: undefined });
      expect(+after.updatedAt).toBeGreaterThan(+frozen.updatedAt);
      const mine = await getPatientCore(pid);
      expect(mine).toMatchObject({ access: "full", notes: OWN_NOTES, diagnosisTitle: OWN_DX });

      // El autor (a cargo) no ve lo del Titular, y el Titular no ve lo del autor (decisión 7, estricto).
      await m.asActor("author");
      expect(JSON.stringify(await getPatientCore(pid))).not.toContain(OWN_DX);
      expect(JSON.stringify(await getPatientCore(pid))).not.toContain(OWN_NOTES);

      // «Editar paciente» reenvía siempre las tres claves: vaciar sin resumen previo no crea una fila vacía.
      await m.asActor("coOwner");
      expect((await updatePatient({ id: pid, notes: "", diagnosisTitle: "", diagnosisNote: "" })).ok).toBe(true);
      expect(await db.patientClinicalSummary.count({ where: { patientId: pid, authorPractitionerId: m.pid("coOwner") } })).toBe(0);

      // La Secretaria (rama `admin`) no escribe HC; soporte tampoco.
      for (const a of ["secretary", "support"] as const) {
        await m.asActor(a);
        expect((await updatePatient({ id: pid, notes: "x" })).ok, a).toBe(false);
        expect((await setPatientDiagnosis(pid, "x", "")).ok, a).toBe(false);
      }
      expect(await db.patientClinicalSummary.count({ where: { patientId: pid, notes: "x" } })).toBe(0);
    });

    it("[HCR-R-PAT7] alta con notas y diagnóstico: van al resumen de quien la carga, no a `Patient`", async () => {
      await m.asActor("author");
      const r = await createPatient({
        firstName: "Alta",
        lastName: `HCR ${uniqueSuffix()}`,
        documentId: `${Math.floor(10_000_000 + Math.random() * 80_000_000)}`,
        notes: "HCR-SENTINEL-PAT7-alta",
        diagnosisTitle: "Esguince HCR",
      });
      if (!r.ok) throw new Error(r.error);
      const row = await db.patient.findUniqueOrThrow({ where: { id: r.data.id }, select: { notes: true, diagnosisTitle: true } });
      expect(row).toEqual({ notes: null, diagnosisTitle: null });
      expect(
        await db.patientClinicalSummary.findFirst({
          where: { patientId: r.data.id, authorPractitionerId: m.pid("author") },
          select: { notes: true, diagnosisTitle: true, diagnosisNote: true },
        })
      ).toEqual({ notes: "HCR-SENTINEL-PAT7-alta", diagnosisTitle: "Esguince HCR", diagnosisNote: null });
    });
  });

  // ── [HCR-R-PAT8] presupuesto (C-HCR3) ─────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-PAT8] sentencias por request, no por fila", () => {
    beforeAll(() => __setHcrBookingDataAccessForTests(true));
    afterAll(() => __setHcrBookingDataAccessForTests(null));

    it("[HCR-R-PAT8] más resúmenes, turnos, archivos y compartidos del autor = mismas sentencias", async () => {
      await m.asActor("author");
      const actorAuthor = await getActor();
      // En serie (el contador es global): cada medición por separado.
      const once = async () => {
        const a = await measure(() => runWithRls(actorAuthor.tenantId, (tx) => loadPatientProfile(actorAuthor, tx, { patientId: m.patientId, noteBookingId: null })));
        const b = await measure(() => getPatientActivity(m.patientId, { limit: 200 }));
        const c = await measure(() => listPatientExerciseShares({ patientId: m.patientId }));
        return [a.m.statements, b.m.statements, c.m.statements];
      };
      const before = await once();
      // Más filas visibles para el autor: 2 turnos con texto, 2 archivos y 2 compartidos suyos, y un resumen ajeno
      // visible (el atajo del Titular hacia el autor). Es el último caso: el grant nuevo no cambia a los anteriores.
      for (let i = 0; i < 2; i++) {
        await db.booking.create({
          data: {
            tenantId: m.tenantId, patientId: m.patientId, practitionerId: m.pid("author"), serviceId: m.tenant.serviceId,
            scheduledFor: new Date(Date.now() + (40 + i) * 86_400_000), durationMin: 30, idempotencyKey: randomUUID(),
            status: "CONFIRMED", copagoCents: 0, title: `t${i}`,
          },
        });
        await db.patientFile.create({
          data: {
            tenantId: m.tenantId, patientId: m.patientId, uploaderId: m.actors.author.userId, name: `f${i}.pdf`, mime: "application/pdf",
            sizeBytes: 10, storageKey: `stub:${uniqueSuffix()}`, authorPractitionerId: m.pid("author"),
          },
        });
        const ex = await db.exercise.create({ data: { slug: `hcr-pat8-${uniqueSuffix()}`, name: "Ej", tenantId: m.tenantId }, select: { id: true } });
        await db.patientExerciseShare.create({ data: { tenantId: m.tenantId, patientId: m.patientId, exerciseId: ex.id, sharedByUserId: m.actors.author.userId } });
      }
      await db.patientClinicalSummary.create({
        data: { tenantId: m.tenantId, patientId: m.patientId, authorPractitionerId: m.pid("owner"), notes: "resumen del Titular" },
      });
      await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId, patientId: m.patientId, scope: "AUTHOR", authorPractitionerId: m.pid("owner"),
          granteePractitionerId: m.pid("author"), source: "MANUAL", createdByUserId: m.actors.owner.userId,
        },
      });
      const after = await once();
      expect(after).toEqual(before);
    });
  });
});

/**
 * BC2 · HC por registro (M32, ADR-046) · sesión R-HC (W2). La matriz `[HCR-R*]` sobre las lecturas de fichas y
 * evoluciones de §0.1 (R1-R9; R43 va por allowlist: el picker lee solo lo propio), con el harness de 15 actores y los
 * centinelas `HCR-SENTINEL-<registro>` (`tests/integration/hcr-matrix-harness.ts`). Se llama la action/lectura REAL;
 * solo se mockea la sesión/cookie (`m.asActor`). Corre en `test:integration` (kinesoft_app, RLS), `:owner` (BYPASSRLS
 * = prod) y `:service`.
 *
 * C-HCR2 (literal): «visible(R,V) ⇔ clinical.read(V) ∧ módulo ∧ V.practitionerId ≠ null ∧ (autor(R)=V ∨
 * CUSTODY(autor→V) ∨ AUTHOR(autor→V) ∨ grant del registro raíz → V ∨ (R es del plan ∧ V ∈ equipo)). Ni el rol ni
 * `sharedPatientView` suman nada. Enmiendas, revisiones y documentos heredan de la raíz.»
 * C-HCR8: «la impresión incluye solo lo visible para quien la pide». C-HCR4: los chequeos de integridad cuentan todo y
 * responden con copy genérico.
 *
 *   [HCR-R-HC1] R1/R2 timeline (raíces, enmiendas, sesiones del plan), R5 resumen y R6 inicio de la HC (perfil): cada ⛔
 *               afirma que `JSON.stringify(respuesta)` NO tiene el centinela; cada ✅, que sí (`hcrMissing`).
 *   [HCR-R-HC2] R3 historial (revisiones heredan de la raíz) y R4 drawer del turno (la ficha de otro → `{ note: null,
 *               canCreate: false }`: integridad sin autor ni contenido, C-HCR4; I5 `hasLiveNote` cuenta todo).
 *   [HCR-R-HC3] R8 impresión y R9 lectores del PDF/Word: solo lo visible; el audit cuenta lo que salió.
 *   [HCR-R-HC4] R7 escrituras: enmendar/anular lo ajeno = autor o custodio (PA-4, EV2-D15 enmendada); las respuestas
 *               de rechazo no llevan centinelas; «diagnóstico activo» va al resumen del AUTOR (o del custodio que
 *               enmienda), nunca a `Patient.diagnosisTitle` (congelado en M32).
 *   [HCR-R-HC5] Presupuesto (C-HCR3): el scope es UNA sentencia por request y el total no depende de cuántos grants
 *               tenga el actor (timeline, primera página y «Cargar más»).
 *   [HCR-R-HC6] Con `HCR_BOOKING_DATA_ACCESS` apagado (la constante de hoy): sin ampliación por turno, nada se filtra.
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
  getBookingClinicalNote,
  getClinicalNoteHistory,
  getPatientClinicalHome,
  getPatientClinicalSummary,
  getPatientTimeline,
} from "@/lib/clinical-notes-read";
import { amendClinicalNote, createClinicalNote, voidClinicalNote } from "@/lib/clinical-notes";
import { CLINICAL_NOTE_COPY as C } from "@/lib/clinical-notes-types";
import { clinicalNoteGateInTx } from "@/lib/clinical-notes-internal";
import {
  loadClinicalRecordForPrint,
  readFichaPrintRowsInTx,
  readRecordPrintRowsInTx,
} from "@/lib/clinical-notes-print-internal";
import { runWithRls } from "@/lib/rls";
import { getActor } from "@/lib/session";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { measure, type QueryEvent } from "@/tests/helpers/query-counter";
import { ownerClient, sweepOrphanTestTenants } from "@/tests/helpers/tenant-factory";
import {
  HCR_ACTORS,
  createHcrMatrix,
  hcrExpectVisible,
  hcrLeaked,
  hcrMissing,
  type HcrActor,
  type HcrMatrix,
  type HcrRecord,
} from "@/tests/integration/hcr-matrix-harness";

const RUN = process.env.INTEGRATION === "1";

/** No atienden (C-HCR10): toda lectura de HC da null (sin abrir el gate ni cargar el scope). */
const NON_CLINICAL: readonly HcrActor[] = ["ownerNoAgenda", "secretary", "billing", "support"];
const gateOpen = (a: HcrActor) => !NON_CLINICAL.includes(a);

/** Lo que muestra la timeline del paciente de la matriz (raíces con sus enmiendas y sesiones COMPLETADAS del plan P). */
const TIMELINE_SHOWS: readonly HcrRecord[] = [
  "root-author",
  "amendment-author",
  "rootb-author",
  "root-departed",
  "session-author",
  "sessionpending-substitute",
  "sessionconfirmed-substitute",
];
/** Lo que imprime la HC (R8) y baja el PDF de la HC completa (R9): fichas (raíces + enmiendas), sin sesiones. */
const PRINT_SHOWS: readonly HcrRecord[] = ["root-author", "amendment-author", "rootb-author", "root-departed"];

/** Ficha extra (de este archivo) sobre un turno del autor, para el drawer del turno (R4) y el deep link (R6). */
const BOOKNOTE = "HCR-SENTINEL-booknote-author";
const booknoteVisible = (a: HcrActor) => hcrExpectVisible(a, "rootb-author"); // misma regla: raíz del autor sin grant de registro

const sentinelsOf = (payload: unknown) => JSON.stringify(payload) ?? "";

describe.skipIf(!RUN)("BC2 R-HC · fichas y evoluciones por registro (C-HCR2, C-HCR8) con la matriz de 15 actores", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  let authorBooking: string;
  let booknoteId: string;

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    // El integrador de W2 prende la ampliación por turno (C-HCR1); la matriz se mide como va a quedar. [HCR-R-HC6]
    // repite lo central con el flag apagado.
    __setHcrBookingDataAccessForTests(true);
    const booking = (practitionerId: string, status: "COMPLETED" | "CONFIRMED") =>
      db.booking.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          practitionerId,
          serviceId: m.tenant.serviceId,
          scheduledFor: new Date(Date.now() - 2 * 3_600_000),
          durationMin: 45,
          idempotencyKey: randomUUID(),
          status,
          copagoCents: 0,
        },
        select: { id: true },
      });
    authorBooking = (await booking(m.pid("author"), "COMPLETED")).id;
    // El suplente atiende un turno del plan: así tiene `full` de datos (C-HCR1) y se mide lo suyo, no solo «null».
    await booking(m.pid("substitute"), "CONFIRMED");
    booknoteId = (
      await db.clinicalNote.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          bookingId: authorBooking,
          body: BOOKNOTE,
          occurredAt: new Date(Date.now() - 2 * 3_600_000),
          authorUserId: m.actors.author.userId,
          authorPractitionerId: m.pid("author"),
          authorName: "Kine HCR",
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    await m?.cleanup();
    await db?.$disconnect();
  });

  describe("[HCR-R-HC1] timeline, resumen e inicio de la HC (R1, R2, R5, R6)", () => {
    it.each(HCR_ACTORS)("%s: getPatientTimeline solo trae lo suyo (⛔ ninguno ajeno, ✅ todo lo visible)", async (a) => {
      await m.asActor(a);
      const page = await getPatientTimeline({ patientId: m.patientId, limit: 50 });
      if (!gateOpen(a)) {
        expect(page).toBeNull();
        return;
      }
      expect(page, "un clínico con `full` de datos entra a la HC (aunque no vea nada)").not.toBeNull();
      expect(hcrLeaked(a, page)).toEqual([]);
      expect(hcrMissing(a, page, TIMELINE_SHOWS)).toEqual([]);
      expect(sentinelsOf(page).includes(BOOKNOTE)).toBe(booknoteVisible(a));
    });

    it.each(HCR_ACTORS)("%s: getPatientClinicalSummary cuenta y muestra solo raíces vivas visibles", async (a) => {
      await m.asActor(a);
      const s = await getPatientClinicalSummary(m.patientId);
      if (!gateOpen(a)) {
        expect(s).toBeNull();
        return;
      }
      expect(hcrLeaked(a, s)).toEqual([]);
      const roots: HcrRecord[] = ["root-author", "rootb-author", "root-departed"];
      const expected = roots.filter((r) => hcrExpectVisible(a, r)).length + (booknoteVisible(a) ? 1 : 0);
      expect(s!.liveCount).toBe(expected);
      expect(s!.latest === null).toBe(expected === 0);
    });

    it.each(HCR_ACTORS)("%s: getPatientClinicalHome (perfil) = mismas reglas, con el deep link del turno del autor", async (a) => {
      await m.asActor(a);
      const home = await getPatientClinicalHome(m.patientId, { timeline: true, noteBookingId: authorBooking });
      if (!gateOpen(a)) {
        expect(home).toBeNull();
        return;
      }
      expect(hcrLeaked(a, home)).toEqual([]);
      expect(hcrMissing(a, home!.firstPage, TIMELINE_SHOWS)).toEqual([]);
      expect(sentinelsOf(home).includes(BOOKNOTE)).toBe(booknoteVisible(a));
      // I5 (C-HCR4): el chip del compositor cuenta la ficha viva del turno de CUALQUIER autor (booleano, sin texto).
      const chip = home!.composer?.candidates.find((c) => c.id === authorBooking);
      if (home!.composer) expect(chip?.hasLiveNote).toBe(true);
    });
  });

  describe("[HCR-R-HC2] historial y drawer del turno (R3, R4)", () => {
    it.each(HCR_ACTORS)("%s: getClinicalNoteHistory hereda de la raíz (revisión = centinela de la revisión)", async (a) => {
      await m.asActor(a);
      const h = await getClinicalNoteHistory(m.records["root-author"].id);
      expect(hcrLeaked(a, h)).toEqual([]);
      if (hcrExpectVisible(a, "revision-author")) {
        expect(hcrMissing(a, h, ["revision-author"])).toEqual([]);
      } else {
        // No visible = null (como «sin acceso»): nunca `[]`, que diría que existe y no tiene ediciones.
        expect(h).toBeNull();
      }
      // La enmienda hereda de su raíz: mismo veredicto (lista vacía si se ve, null si no).
      const ha = await getClinicalNoteHistory(m.records["amendment-author"].id);
      expect(ha).toEqual(hcrExpectVisible(a, "amendment-author") ? [] : null);
    });

    it.each(HCR_ACTORS)("%s: getBookingClinicalNote: la ficha ajena no se ve ni se ofrece crear otra (C-HCR4)", async (a) => {
      await m.asActor(a);
      const v = await getBookingClinicalNote(authorBooking);
      if (!gateOpen(a)) {
        expect(v).toBeNull();
        return;
      }
      expect(hcrLeaked(a, v)).toEqual([]);
      if (booknoteVisible(a)) {
        expect(v!.note?.id).toBe(booknoteId);
        expect(sentinelsOf(v)).toContain(BOOKNOTE);
        // Solo el autor actúa sobre ella; con el atajo se lee (PA-4).
        expect(v!.note!.permissions.canAmend).toBe(a === "author");
        expect(v!.note!.permissions.canVoid).toBe(a === "author");
      } else {
        expect(v).toEqual({ note: null, amendments: [], voided: [], canCreate: false });
      }
    });
  });

  describe("[HCR-R-HC3] impresión y descargas (R8, R9; C-HCR8)", () => {
    it.each(HCR_ACTORS)("%s: loadClinicalRecordForPrint imprime solo lo visible y audita esa cantidad", async (a) => {
      await m.asActor(a);
      const actor = await getActor();
      const r = await loadClinicalRecordForPrint(actor, m.patientId);
      if (!gateOpen(a)) {
        expect(r).toBeNull();
        return;
      }
      expect(hcrLeaked(a, r)).toEqual([]);
      expect(hcrMissing(a, r, PRINT_SHOWS)).toEqual([]);
      const expected = PRINT_SHOWS.filter((k) => hcrExpectVisible(a, k)).length + (booknoteVisible(a) ? 1 : 0);
      expect(r!.notes).toHaveLength(expected);
      const ev = await db.auditEvent.findFirst({
        where: { tenantId: m.tenantId, action: "clinicalRecord.print", actorId: actor.userId, entityId: m.patientId },
        orderBy: { createdAt: "desc" },
        select: { payload: true },
      });
      expect(ev?.payload).toEqual({ count: expected });
    });

    it.each(HCR_ACTORS)("%s: readRecordPrintRowsInTx / readFichaPrintRowsInTx (PDF y Word del equipo) con el scope del gate", async (a) => {
      await m.asActor(a);
      const actor = await getActor();
      const out = await runWithRls(actor.tenantId, async (tx) => {
        const gate = await clinicalNoteGateInTx(tx, actor, m.patientId);
        if (!gate.canRead) return null;
        const record = await readRecordPrintRowsInTx(tx, actor.tenantId, m.patientId, gate.scope);
        const ficha = await readFichaPrintRowsInTx(tx, actor.tenantId, { patientId: m.patientId, noteId: m.records["root-author"].id, scope: gate.scope });
        const departed = await readFichaPrintRowsInTx(tx, actor.tenantId, { patientId: m.patientId, noteId: m.records["root-departed"].id, scope: gate.scope });
        return { record, ficha, departed };
      });
      if (!gateOpen(a)) {
        expect(out).toBeNull();
        return;
      }
      expect(hcrLeaked(a, out)).toEqual([]);
      expect(hcrMissing(a, out!.record, PRINT_SHOWS)).toEqual([]);
      expect(out!.record.fichaCount).toBe(
        ["root-author", "rootb-author", "root-departed"].filter((k) => hcrExpectVisible(a, k as HcrRecord)).length + (booknoteVisible(a) ? 1 : 0)
      );
      expect(out!.record.truncated).toBe(false);
      // Una ficha que no ve = null (la ruta responde 404 igual que «no existe»); la que ve, con su enmienda.
      if (hcrExpectVisible(a, "root-author")) expect(hcrMissing(a, out!.ficha, ["root-author", "amendment-author"])).toEqual([]);
      else expect(out!.ficha).toBeNull();
      expect(out!.departed === null).toBe(!hcrExpectVisible(a, "root-departed"));
    });
  });

  describe("[HCR-R-HC4] escrituras (R7): lo ajeno solo el autor o su custodio; diagnóstico activo al resumen del autor", () => {
    it("enmendar la raíz del que se fue: solo el custodio; ningún rechazo trae texto clínico", async () => {
      const departedRoot = m.records["root-departed"].id;
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const r = await amendClinicalNote({ noteId: departedRoot, body: `aclaración de ${a}`, idempotencyKey: randomUUID() });
        expect(hcrLeaked(a, r), a).toEqual([]);
        if (a === "custodian") {
          expect(r.ok, JSON.stringify(r)).toBe(true);
        } else {
          expect(r.ok, a).toBe(false);
          if (!r.ok && gateOpen(a)) expect([C.amendForbidden, C.forbidden], a).toContain(r.error);
        }
      }
      expect(await db.clinicalNote.count({ where: { amendsNoteId: departedRoot } })).toBe(1);
      expect(await db.clinicalNote.count({ where: { amendsNoteId: departedRoot, authorUserId: m.actors.custodian.userId } })).toBe(1);
    });

    it("anular la raíz del autor sin grant: solo el autor (el Titular, el co-titular, el a cargo y el atajo no)", async () => {
      const rootb = m.records["rootb-author"].id;
      for (const a of HCR_ACTORS.filter((x) => x !== "author")) {
        await m.asActor(a);
        const r = await voidClinicalNote({ noteId: rootb, expectedRevision: 1, reason: `anula ${a}` });
        expect(r.ok, a).toBe(false);
        expect(hcrLeaked(a, r), a).toEqual([]);
        expect(sentinelsOf(r)).not.toContain("rootb-author");
      }
      expect(await db.clinicalNote.findUniqueOrThrow({ where: { id: rootb }, select: { voidedAt: true } })).toEqual({ voidedAt: null });
      await m.asActor("author");
      const ok = await voidClinicalNote({ noteId: rootb, expectedRevision: 1, reason: "Cargada por error" });
      expect(ok.ok, JSON.stringify(ok)).toBe(true);
      // El DTO de la propia: sí trae su texto (es del autor).
      expect(sentinelsOf(ok)).toContain("HCR-SENTINEL-rootb-author");
    });

    it("«usar como diagnóstico activo»: al resumen del que firma (autor o custodio que enmienda), nunca a Patient.diagnosisTitle", async () => {
      const before = await db.patient.findUniqueOrThrow({ where: { id: m.otherPatientId }, select: { diagnosisTitle: true, diagnosisNote: true } });
      await m.asActor("author");
      // otherPatientId está a cargo del autor (datos `full`); no tiene resumen todavía → lo crea (alta = autor fijado).
      const r = await createClinicalNote({
        patientId: m.otherPatientId,
        body: "Ficha con diagnóstico",
        diagnoses: [{ kind: "text", text: "Lumbalgia mecánica" }],
        setActiveDiagnosis: true,
        idempotencyKey: randomUUID(),
      });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(
        await db.patientClinicalSummary.findMany({ where: { tenantId: m.tenantId, patientId: m.otherPatientId }, select: { authorPractitionerId: true, diagnosisTitle: true, source: true } })
      ).toEqual([{ authorPractitionerId: m.pid("author"), diagnosisTitle: "Lumbalgia mecánica", source: "APP" }]);
      expect(await db.patient.findUniqueOrThrow({ where: { id: m.otherPatientId }, select: { diagnosisTitle: true, diagnosisNote: true } })).toEqual(before);

      // El custodio enmienda la del que se fue y la usa como diagnóstico activo: va a SU resumen; el del que se fue
      // (con su centinela) no se toca.
      const departedSummary = m.records["summary-departed"].id;
      await m.asActor("custodian");
      const a = await amendClinicalNote({
        noteId: m.records["root-departed"].id,
        body: "Diagnóstico revisado por el custodio",
        diagnoses: [{ kind: "text", text: "Cervicalgia" }],
        setActiveDiagnosis: true,
        idempotencyKey: randomUUID(),
      });
      expect(a.ok, JSON.stringify(a)).toBe(true);
      expect(
        await db.patientClinicalSummary.findFirst({ where: { tenantId: m.tenantId, patientId: m.patientId, authorPractitionerId: m.pid("custodian") }, select: { diagnosisTitle: true } })
      ).toEqual({ diagnosisTitle: "Cervicalgia" });
      expect(await db.patientClinicalSummary.findUniqueOrThrow({ where: { id: departedSummary }, select: { diagnosisTitle: true } })).toEqual({
        diagnosisTitle: m.records["summary-departed"].sentinel,
      });
      // Y el resumen ajeno no viaja en la respuesta.
      expect(hcrLeaked("custodian", a)).toEqual([]);
    });
  });

  describe("[HCR-R-HC5] presupuesto (C-HCR3: ≤ 1 sentencia extra por request)", () => {
    const isScope = (e: QueryEvent) => /AS "custodyGrantors"/.test(e.query);

    it("timeline e inicio de la HC: el scope es UNA sentencia y el total no cambia con los grants del actor", async () => {
      const counts: Record<string, { total: number; scope: number }> = {};
      for (const a of ["author", "shortcut", "planTeam", "custodian", "owner"] as const) {
        await m.asActor(a);
        await getPatientTimeline({ patientId: m.patientId }); // en caliente (cache de proceso del actor)
        const g = globalThis as unknown as { __kineQueryRecorder: { events: QueryEvent[] } };
        const t = await measure(() => getPatientTimeline({ patientId: m.patientId }));
        const tScope = g.__kineQueryRecorder.events.filter(isScope).length;
        const h = await measure(() => getPatientClinicalHome(m.patientId, { timeline: true }));
        const hScope = g.__kineQueryRecorder.events.filter(isScope).length;
        expect(tScope, `${a} timeline`).toBe(1);
        expect(hScope, `${a} home`).toBe(1);
        counts[a] = { total: t.m.statements, scope: tScope };
        counts[`${a}:home`] = { total: h.m.statements, scope: hScope };
      }
      // Igual para el autor (0 grants), el atajo (AUTHOR) y el custodio (CUSTODY): los tres ven raíces, así que corren
      // las mismas sentencias; los grants entran en la MISMA sentencia del scope, no suman una por grant. (El equipo y el
      // Titular no ven raíces → la timeline se saltea la sentencia de enmiendas, y el Titular resuelve el acceso por la
      // supervisión: tienen menos, nunca más.)
      const same = ["author", "shortcut", "custodian"];
      expect(new Set(same.map((a) => counts[a].total)).size, JSON.stringify(counts)).toBe(1);
      expect(new Set(same.map((a) => counts[`${a}:home`].total)).size, JSON.stringify(counts)).toBe(1);
      for (const a of ["planTeam", "owner"]) {
        expect(counts[a].total, JSON.stringify(counts)).toBeLessThanOrEqual(counts.author.total);
        expect(counts[`${a}:home`].total, JSON.stringify(counts)).toBeLessThanOrEqual(counts["author:home"].total);
      }
    });

    it("un no lector (Secretaria) no paga la sentencia del scope", async () => {
      await m.asActor("secretary");
      const g = globalThis as unknown as { __kineQueryRecorder: { events: QueryEvent[] } };
      await measure(() => getPatientTimeline({ patientId: m.patientId }));
      expect(g.__kineQueryRecorder.events.filter(isScope)).toHaveLength(0);
    });
  });

  describe("[HCR-R-HC6] con la constante apagada (sin ampliación por turno)", () => {
    it.each(HCR_ACTORS)("%s: ningún centinela ajeno en la timeline ni en el resumen", async (a) => {
      __setHcrBookingDataAccessForTests(false);
      try {
        await m.asActor(a);
        const page = await getPatientTimeline({ patientId: m.patientId, limit: 50 });
        const s = await getPatientClinicalSummary(m.patientId);
        expect(hcrLeaked(a, page)).toEqual([]);
        expect(hcrLeaked(a, s)).toEqual([]);
        // Solo turno (sin grant ni a cargo): sin la ampliación no tiene `full` → null (C-HCR1 con el flag apagado).
        if (a === "bookingOnly") expect(page).toBeNull();
      } finally {
        __setHcrBookingDataAccessForTests(true);
      }
    });
  });

  describe("[HCR-R-HC7] INT-W3 (handoff U-FICHA 1, C-HCR6): «Pendiente de confirmar» en la timeline = getSessionDetail", () => {
    const pendingOf = async (a: HcrActor) => {
      await m.asActor(a);
      const page = await getPatientTimeline({ patientId: m.patientId, limit: 50 });
      const out: Record<string, boolean> = {};
      for (const item of page?.items ?? []) {
        if (item.session) out[item.session.id] = item.session.pendingConfirmation;
      }
      return out;
    };

    it("la sesión del suplente sin confirmar sale pendiente; la confirmada y la del responsable, no (para el equipo y para el suplente)", async () => {
      const { s1, s2, s3 } = m.sessions;
      for (const a of ["author", "planTeam"] as const) {
        expect(await pendingOf(a), a).toEqual({ [s1]: false, [s2]: true, [s3]: false });
      }
      expect(await pendingOf("substitute")).toEqual({ [s2]: true, [s3]: false });
    });

    it("con un PLAN vivo hacia el suplente (pasa a ser del equipo) deja de estar pendiente; al revocarlo, vuelve", async () => {
      const { s2 } = m.sessions;
      const g = await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          scope: "PLAN",
          authorPractitionerId: m.pid("author"),
          granteePractitionerId: m.pid("substitute"),
          programId: m.programs.p,
          source: "MANUAL",
          createdByUserId: m.actors.author.userId,
        },
        select: { id: true },
      });
      try {
        expect((await pendingOf("author"))[s2]).toBe(false);
      } finally {
        await db.$executeRaw`UPDATE "ClinicalAccessGrant"
          SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = ${m.actors.author.userId}, "revokeReason" = 'MANUAL'
          WHERE id = ${g.id}`;
      }
      expect((await pendingOf("author"))[s2]).toBe(true);
    });
  });
});

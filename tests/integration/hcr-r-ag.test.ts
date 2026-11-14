/**
 * BC2 · HC por registro (M32, ADR-046) · R-AG (W2). Turnos: lecturas R25-R30 e I1-I2 de bc-design-hcr §0.1, con la matriz
 * de 15 actores (`tests/integration/hcr-matrix-harness.ts`). Corre en `test:integration` (kinesoft_app, RLS), `:owner`
 * (BYPASSRLS = prod) y `:service`.
 *
 * C-HCR9 (literal): «`title/description/notes` de un turno con paciente son del profesional del turno. Al crear un turno
 * se autocompleta solo con el resumen de ese profesional: se acaba la copia del diagnóstico ajeno.»
 *
 * Se llaman las actions / lecturas REALES (`lib/bookings.ts`, `lib/bookings-export-internal.ts`); solo se mockean la
 * sesión/cookie (harness) y el contador de sentencias (que no reemplaza nada, solo escucha).
 *
 *   [HCR-R-AG1]  R28 listAgendaBookings: ⛔ ningún centinela que el actor no deba ver en `JSON.stringify` de la respuesta;
 *                ✅ el texto propio (o de un AUTHOR/CUSTODY) sí. `clinicalWritable` = el profesional del turno o su
 *                custodio (un AUTHOR solo lee, PA-4). Con la ampliación por turno APAGADA, tampoco hay fugas.
 *   [HCR-R-AG2]  R27 listBookingsInRange: lo mismo + el chip de diagnóstico (caso de Diagnóstico = HC de su autor).
 *   [HCR-R-AG3]  R30 exportBookingsIcs: el `.ics` no lleva texto clínico ajeno (ni para el Titular ni el co-titular).
 *   [HCR-R-AG4]  R29 updateBooking: el texto de un turno ajeno no se pisa (Titular, co-titular, a cargo, «todo el
 *                consultorio», AUTHOR); lo escriben el profesional del turno y su custodio. La respuesta no lleva centinelas.
 *   [HCR-D1]     R25 createBooking: autocompleta SOLO con el resumen del profesional del turno (ni `Patient.diagnosis*`, ni
 *                el resumen de otro autor); lo que manda quien no escribe ese texto se descarta.
 *   [HCR-D2]     R26 createBookingsBatch: lo mismo en el lote.
 *   [HCR-R-AG5]  Paridad: el «custodio del profesional del turno» que el alta lee en su MISMA sentencia (0 sentencias
 *                nuevas) = `bookingTextWritable(loadClinicalScope(...))` del resolver único, para cada actor y profesional.
 *   [HCR-R-AG6]  Sentencias (C-HCR3): las listas y el ICS suman UNA sentencia del resolver por request (no por fila); un
 *                no lector, 0. El alta y el lote, 0 (techo estricto); la edición, 0 salvo texto sobre un turno ajeno (+1).
 *   [HCR-R-AG7]  I1/I2 (C-HCR4): borrar o re-vincular un turno con una ficha AJENA cuenta todo y responde copy genérico,
 *                sin autor ni contenido.
 */
import { vi, describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  createBooking,
  createBookingsBatch,
  archiveBooking,
  listAgendaBookings,
  listBookingsInRange,
  updateBooking,
} from "@/lib/bookings";
import { exportBookingsIcs } from "@/lib/bookings-export-internal";
import { validateBookingRefsInTx } from "@/lib/bookings-core";
import {
  BOOKING_CLINICAL_NOTE_PATIENT_ERROR,
  BOOKING_HAS_CLINICAL_NOTE_ERROR,
  BOOKING_ARCHIVE_CLINICAL_ERROR,
  CLINICAL_RELINK_ERROR,
} from "@/lib/bookings-constants";
import { loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { isCustodianOf } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";
import { getActor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import { __setHcrBookingDataAccessForTests } from "@/lib/visibility";
import { measure } from "@/tests/helpers/query-counter";
import { nextSlot } from "@/tests/helpers/plan-factory";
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

/** Texto de turnos de la matriz (C-HCR9). */
const BOOKING_TEXT = ["bookingtext-author", "bookingtext-bookingonly"] as const satisfies readonly HcrRecord[];
/** Turno del profesional que se fue (lo ve y escribe SOLO su custodio): centinela propio de R-AG. */
const DEPARTED_TEXT = "HCR-SENTINEL-RAG-bookingtext-departed";
/** `Patient.diagnosis*` congeladas (M32): el alta ya no las copia nunca. */
const LEGACY_DX = "HCR-SENTINEL-RAG-legacy-patient-dx";
/** Cuerpo de la ficha AJENA colgada de un turno (I1/I2). */
const NOTE_ON_BOOKING = "HCR-SENTINEL-RAG-note-on-booking";
/** Alias que SOLO tiene la sentencia de `loadClinicalScope` (cuenta las sentencias del resolver). */
const RESOLVER_MARK = '"authorGrantors"';
/** Alias de la sentencia SUELTA del custodio en la edición (`bookingTextWritableInTx`). */
const CUSTODY_MARK = '"custodyOfBookingPractitioner"';

const statementsWith = (mark: string): number =>
  (globalThis as unknown as { __kineQueryRecorder: { events: { query: string }[] } }).__kineQueryRecorder.events.filter((e) =>
    e.query.includes(mark)
  ).length;
const resolverStatements = () => statementsWith(RESOLVER_MARK);

/**
 * La regla de ESCRITURA de C-HCR9 calculada con el resolver único (lo que el gate del core tiene que dar sin
 * importarlo): el profesional del turno o su custodio.
 */
const writableViaResolver = (scope: ClinicalScope, patientId: string, practitionerId: string): boolean =>
  scope.canRead && !!scope.viewerPractitionerId && (practitionerId === scope.viewerPractitionerId || isCustodianOf(scope, patientId, practitionerId));

describe.skipIf(!RUN)("BC2 R-AG · turnos (C-HCR9) con la matriz de 15 actores", () => {
  let db: PrismaClient;
  let m: HcrMatrix;
  let departedBookingId: string;
  let conditionId: string;
  let range: { from: Date; to: Date };
  /** Servicio del consultorio sin dueño (habilitado para todos): el de la matriz es del Titular. */
  let svc: string;
  const created: string[] = [];

  /** Profesional del turno del que un actor ESCRIBE el texto: el suyo, o el del que se fue si es su custodio. */
  const writes = (a: HcrActor, owner: "author" | "bookingOnly" | "departed"): boolean =>
    owner === "departed" ? a === "custodian" : a === owner;

  const call = async <T,>(fn: () => Promise<T>): Promise<T | { thrown: string }> => {
    try {
      return await fn();
    } catch (e) {
      return { thrown: String(e) };
    }
  };

  beforeAll(async () => {
    db = ownerClient();
    await sweepOrphanTestTenants(db);
    m = await createHcrMatrix(db);
    svc = (
      await db.service.create({ data: { tenantId: m.tenantId, practitionerId: null, name: "Kine R-AG", durationMin: 45, priceCents: 0 }, select: { id: true } })
    ).id;
    // Turno del que se fue (suspendido), con texto: lo hereda el custodio (C-HCR7).
    departedBookingId = (
      await db.booking.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.patientId,
          practitionerId: m.departed.practitionerId,
          serviceId: m.tenant.serviceId,
          scheduledFor: nextSlot(),
          durationMin: 45,
          idempotencyKey: randomUUID(),
          status: "CONFIRMED",
          copagoCents: 0,
          title: DEPARTED_TEXT,
          description: DEPARTED_TEXT,
          notes: DEPARTED_TEXT,
        },
        select: { id: true },
      })
    ).id;
    // `Patient.diagnosis*` del paciente (del a cargo, congeladas desde M32): nadie las copia ni las muestra.
    await db.patient.update({ where: { id: m.patientId }, data: { diagnosisTitle: LEGACY_DX, diagnosisNote: LEGACY_DX } });
    // Chip de diagnóstico (R27): el plan P (el más reciente ACTIVE) apunta al caso del autor, con una patología del
    // consultorio cuyo nombre es el centinela del caso.
    conditionId = (
      await db.condition.create({
        data: { slug: `hcr-rag-${uniqueSuffix()}`, name: hcrSentinel("case-author"), tenantId: m.tenantId },
        select: { id: true },
      })
    ).id;
    await db.diagnosis.create({ data: { caseId: m.records["case-author"].id, conditionId, matchScore: 1, rank: 1, confirmed: true } });
    await db.treatmentProgram.update({
      where: { id: m.programs.p },
      data: { caseId: m.records["case-author"].id, createdAt: new Date(Date.now() + 3_600_000) },
    });
    const when = await db.booking.findMany({ where: { tenantId: m.tenantId }, select: { scheduledFor: true } });
    const ts = when.map((b) => +b.scheduledFor);
    range = { from: new Date(Math.min(...ts) - 86_400_000), to: new Date(Math.max(...ts) + 86_400_000) };
  });

  afterEach(() => __setHcrBookingDataAccessForTests(null));

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    if (!m) return;
    await db.clinicalNote.deleteMany({ where: { tenantId: m.tenantId, body: NOTE_ON_BOOKING } }).catch(() => undefined);
    await db.treatmentProgram.update({ where: { id: m.programs.p }, data: { caseId: null } }).catch(() => undefined);
    await db.diagnosis.deleteMany({ where: { conditionId } }).catch(() => undefined);
    await db.condition.deleteMany({ where: { id: conditionId } }).catch(() => undefined);
    await m.cleanup();
  });

  // ── R28 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-AG1] R28 listAgendaBookings", () => {
    it("[HCR-R-AG1] cada actor ve SOLO el texto de turnos propios o compartidos (AUTHOR/CUSTODY); escribe solo lo propio o lo custodiado", async () => {
      __setHcrBookingDataAccessForTests(true);
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const res = await call(() => listAgendaBookings(range));
        expect(hcrLeaked(a, res), a).toEqual([]);
        expect(hcrMissing(a, res, BOOKING_TEXT), a).toEqual([]);
        expect(JSON.stringify(res).includes(DEPARTED_TEXT), `${a} · departed`).toBe(a === "custodian");
        expect(JSON.stringify(res).includes(LEGACY_DX), `${a} · legacy`).toBe(false);
        if (!Array.isArray(res)) continue;
        const row = (id: string) => res.find((r) => r.id === id);
        for (const [id, owner, key] of [
          [m.records["bookingtext-author"].id, "author", "bookingtext-author"],
          [m.records["bookingtext-bookingonly"].id, "bookingOnly", "bookingtext-bookingonly"],
          [departedBookingId, "departed", null],
        ] as const) {
          const r = row(id);
          if (!r) continue;
          const sees = key ? hcrExpectVisible(a, key) : a === "custodian";
          expect(r.clinicalHidden, `${a} · ${owner} · hidden`).toBe(!sees);
          expect(r.clinicalWritable, `${a} · ${owner} · writable`).toBe(writes(a, owner));
        }
      }
    });

    it("[HCR-R-AG1b] con la ampliación por turno APAGADA (hoy en prod hasta el cierre de W2) tampoco hay fugas", async () => {
      __setHcrBookingDataAccessForTests(false);
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const res = await call(() => listAgendaBookings(range));
        expect(hcrLeaked(a, res), a).toEqual([]);
        expect(JSON.stringify(res).includes(DEPARTED_TEXT), `${a} · departed`).toBe(a === "custodian");
      }
    });
  });

  // ── R27 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-AG2] R27 listBookingsInRange", () => {
    it("[HCR-R-AG2] texto del turno y chip de diagnóstico (caso del autor) solo para quien los ve", async () => {
      __setHcrBookingDataAccessForTests(true);
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        const res = await call(() => listBookingsInRange(range));
        expect(hcrLeaked(a, res), a).toEqual([]);
        expect(hcrMissing(a, res, [...BOOKING_TEXT, "case-author"]), a).toEqual([]);
        expect(JSON.stringify(res).includes(DEPARTED_TEXT), `${a} · departed`).toBe(a === "custodian");
        expect(JSON.stringify(res).includes(LEGACY_DX), `${a} · legacy`).toBe(false);
      }
    });

    it("[HCR-R-AG2b] ampliación apagada: sin fugas", async () => {
      __setHcrBookingDataAccessForTests(false);
      for (const a of HCR_ACTORS) {
        await m.asActor(a);
        expect(hcrLeaked(a, await call(() => listBookingsInRange(range))), a).toEqual([]);
      }
    });
  });

  // ── R30 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-AG3] R30 exportBookingsIcs", () => {
    it("[HCR-R-AG3] el .ics lleva solo el texto de turnos propios o compartidos", async () => {
      for (const on of [true, false]) {
        __setHcrBookingDataAccessForTests(on);
        for (const a of HCR_ACTORS) {
          await m.asActor(a);
          const ics = await call(async () => exportBookingsIcs(await getActor(), range));
          expect(hcrLeaked(a, ics), `${a} · flag ${on}`).toEqual([]);
          if (on) expect(hcrMissing(a, ics, BOOKING_TEXT), a).toEqual([]);
          expect(JSON.stringify(ics).includes(DEPARTED_TEXT), `${a} · departed · flag ${on}`).toBe(a === "custodian");
        }
      }
    });
  });

  // ── R29 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-AG4] R29 updateBooking (texto del turno)", () => {
    const fresh = (id: string) => db.booking.findUniqueOrThrow({ where: { id }, select: { title: true, description: true, notes: true, updatedAt: true } });

    it("[HCR-R-AG4] nadie pisa el texto de un turno ajeno; el profesional del turno y su custodio sí", async () => {
      __setHcrBookingDataAccessForTests(true);
      const authorBooking = m.records["bookingtext-author"].id;
      const intruders: HcrActor[] = ["owner", "coOwner", "assigned", "sharedView", "shortcut", "recordGrantee", "planTeam", "custodian", "secretary"];
      for (const a of intruders) {
        await m.asActor(a);
        const before = await fresh(authorBooking);
        const r = await updateBooking({
          id: authorBooking,
          title: `pisado por ${a}`,
          description: `pisado por ${a}`,
          notes: `pisado por ${a}`,
          expectedUpdatedAt: before.updatedAt.toISOString(),
        });
        expect(hcrLeaked(a, r), a).toEqual([]);
        const after = await fresh(authorBooking);
        expect({ title: after.title, description: after.description, notes: after.notes }, a).toEqual({
          title: hcrSentinel("bookingtext-author"),
          description: hcrSentinel("bookingtext-author"),
          notes: hcrSentinel("bookingtext-author"),
        });
      }

      // El custodio escribe el turno del que se fue (C-HCR7).
      await m.asActor("custodian");
      const d = await fresh(departedBookingId);
      const rc = await updateBooking({ id: departedBookingId, notes: `${DEPARTED_TEXT} + custodio`, expectedUpdatedAt: d.updatedAt.toISOString() });
      expect(rc).toMatchObject({ ok: true });
      expect((await fresh(departedBookingId)).notes).toBe(`${DEPARTED_TEXT} + custodio`);

      // El autor escribe lo suyo (con la ampliación por turno tiene `full` por su propio turno).
      await m.asActor("author");
      const b = await fresh(authorBooking);
      const ra = await updateBooking({ id: authorBooking, notes: `${hcrSentinel("bookingtext-author")} + autor`, expectedUpdatedAt: b.updatedAt.toISOString() });
      expect(ra).toMatchObject({ ok: true });
      expect(hcrLeaked("author", ra)).toEqual([]);
      expect((await fresh(authorBooking)).notes).toBe(`${hcrSentinel("bookingtext-author")} + autor`);
      await db.booking.update({ where: { id: authorBooking }, data: { notes: hcrSentinel("bookingtext-author") } });
    });
  });

  // ── R25 / R26 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("[HCR-D1] / [HCR-D2] el alta autocompleta solo con el resumen del profesional del turno", () => {
    const FORCE = {
      allowOverbooking: true,
      allowSamePatientDay: true,
      allowPatientOverlap: true,
      allowOutOfHours: true,
      allowBlocked: true,
      allowRoomConflict: true,
      allowIntervalCap: true,
      allowOtherService: true,
    };
    const create = (practitioner: HcrActor, extra: { title?: string; description?: string; notes?: string; patientId?: string } = {}) =>
      createBooking({
        patientId: extra.patientId ?? m.patientId,
        serviceId: svc,
        practitionerId: m.pid(practitioner),
        scheduledFor: nextSlot().toISOString(),
        idempotencyKey: randomUUID(),
        ...(extra.title !== undefined ? { title: extra.title } : {}),
        ...(extra.description !== undefined ? { description: extra.description } : {}),
        ...(extra.notes !== undefined ? { notes: extra.notes } : {}),
        ...FORCE,
      });
    const row = async (r: { ok: boolean; data?: { id: string } }) => {
      expect(r.ok, JSON.stringify(r)).toBe(true);
      const id = (r as { data: { id: string } }).data.id;
      created.push(id);
      return db.booking.findUniqueOrThrow({ where: { id }, select: { title: true, description: true, notes: true } });
    };

    it("[HCR-D1] alta: el resumen del profesional elegido; nunca el de otro autor ni `Patient.diagnosis*`", async () => {
      __setHcrBookingDataAccessForTests(true);
      // La Secretaria carga un turno del AUTOR: autocompleta con el resumen del autor (su texto, en su turno).
      await m.asActor("secretary");
      const r1 = await create("author", { title: "de la Secretaria", notes: "nota de la Secretaria" });
      expect(hcrLeaked("secretary", r1)).toEqual([]);
      expect(await row(r1)).toEqual({ title: hcrSentinel("summary-author"), description: hcrSentinel("summary-author"), notes: null });

      // Turno del A CARGO (sin resumen propio): nada, aunque el paciente tenga `Patient.diagnosis*` y otro autor
      // (el que se fue) tenga resumen.
      const r2 = await create("assigned");
      expect(await row(r2)).toEqual({ title: null, description: null, notes: null });

      // El Titular (datos `full`) carga un turno del autor con su propio título: no escribe el texto ajeno (C-HCR9);
      // queda el resumen del autor.
      await m.asActor("owner");
      const r3 = await create("author", { title: "del Titular", description: "del Titular", notes: "del Titular" });
      expect(hcrLeaked("owner", r3)).toEqual([]);
      expect(await row(r3)).toEqual({ title: hcrSentinel("summary-author"), description: hcrSentinel("summary-author"), notes: null });

      // Un AUTHOR (lee al autor) tampoco escribe su texto.
      await m.asActor("shortcut");
      const r4 = await create("author", { title: "del atajo" });
      expect(await row(r4)).toEqual({ title: hcrSentinel("summary-author"), description: hcrSentinel("summary-author"), notes: null });

      // El autor escribe lo suyo; lo explícito gana sobre el resumen.
      await m.asActor("author");
      const r5 = await create("author", { title: "propio", notes: "nota propia" });
      expect(await row(r5)).toEqual({ title: "propio", description: hcrSentinel("summary-author"), notes: "nota propia" });

      // Un profesional se carga un turno propio: SU resumen (no tiene) → nada; jamás el del autor ni el legacy.
      await m.asActor("bookingOnly");
      const r6 = await create("bookingOnly");
      expect(await row(r6)).toEqual({ title: null, description: null, notes: null });
    });

    // ZF1 (ZA-2, C-HCR7): una CUSTODY vale solo mientras su autor NO atiende. Acá el autor del grant (`bookingOnly`)
    // atiende (si no, no se le podría dar un turno nuevo), así que su custodio ya NO escribe su texto en el alta: queda
    // como el Titular. El custodio de quien SE FUE escribiendo el texto de su turno lo cubre [HCR-R-AG4].
    it("[HCR-D1b] una custodia de un profesional que ATIENDE no da su texto en el alta (ZA-2); el Titular tampoco", async () => {
      __setHcrBookingDataAccessForTests(true);
      // CUSTODY de bookingOnly → custodian sobre el OTRO paciente (los grants son por paciente: no toca la matriz).
      const g = await db.clinicalAccessGrant.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.otherPatientId,
          scope: "CUSTODY",
          authorPractitionerId: m.pid("bookingOnly"),
          granteePractitionerId: m.pid("custodian"),
          source: "CUSTODY_TRANSFER",
          createdByUserId: m.actors.owner.userId,
        },
        select: { id: true },
      });
      try {
        await m.asActor("custodian");
        const r1 = await create("bookingOnly", { patientId: m.otherPatientId, title: "del custodio", notes: "nota del custodio" });
        expect(await row(r1)).toEqual({ title: null, description: null, notes: null });
        await m.asActor("owner");
        const r2 = await create("bookingOnly", { patientId: m.otherPatientId, title: "del Titular", notes: "del Titular" });
        expect(await row(r2)).toEqual({ title: null, description: null, notes: null });
      } finally {
        await db.$executeRaw`UPDATE "ClinicalAccessGrant" SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"),
          "revokedByUserId" = ${m.actors.owner.userId}, "revokeReason" = 'MANUAL' WHERE id = ${g.id}`;
      }
    });

    it("[HCR-D2] lote: cada turno con el resumen del profesional del lote, nunca el ajeno", async () => {
      __setHcrBookingDataAccessForTests(true);
      await m.asActor("secretary");
      const mk = (practitioner: HcrActor) =>
        createBookingsBatch({
          patientId: m.patientId,
          serviceId: svc,
          practitionerId: m.pid(practitioner),
          scheduledFor: new Date(+nextSlot() + 400 * 86_400_000).toISOString(),
          count: 2,
          title: "de la Secretaria",
          idempotencyKey: randomUUID(),
          allowOverbooking: true,
          allowRoomConflict: true,
          allowIntervalCap: true,
        });
      for (const [p, expected] of [
        ["author", hcrSentinel("summary-author")],
        ["assigned", null],
      ] as const) {
        const r = await mk(p);
        expect(r, JSON.stringify(r)).toMatchObject({ ok: true, data: { created: 2 } });
        expect(hcrLeaked("secretary", r)).toEqual([]);
        const rows = await db.booking.findMany({
          where: { tenantId: m.tenantId, patientId: m.patientId, practitionerId: m.pid(p), scheduledFor: { gt: new Date(Date.now() + 300 * 86_400_000) } },
          select: { id: true, title: true, description: true },
        });
        expect(rows).toHaveLength(2);
        for (const x of rows) {
          created.push(x.id);
          expect({ title: x.title, description: x.description }, p).toEqual({ title: expected, description: expected });
        }
      }
    });
  });

  // ── Paridad con el resolver ────────────────────────────────────────────────────────────────────────────────────────
  it("[HCR-R-AG5] el custodio que lee el alta en su sentencia = `bookingTextWritable` del resolver único, actor × profesional × paciente", async () => {
    __setHcrBookingDataAccessForTests(true);
    const owners: HcrActor[] = ["author", "bookingOnly", "assigned", "custodian"];
    // Anti-false-green: la paridad tiene que mirar altas que pasan el gate, con y sin texto escribible.
    let compared = 0;
    let writable = 0;
    for (const a of HCR_ACTORS) {
      if (a === "support") continue; // soporte no opera turnos: el gate lo frena antes (no es de esta paridad)
      await m.asActor(a);
      const actor = await getActor();
      for (const p of owners) {
        for (const patientId of [m.patientId, m.otherPatientId]) {
          const [refs, scope] = await runWithRls(m.tenantId, async (tx) => [
            await validateBookingRefsInTx(tx, actor, { patientId, serviceId: svc, practitionerId: m.pid(p) }),
            await loadClinicalScope(tx, actor, [patientId]),
          ] as const);
          if (refs.kind !== "ok") continue; // sin `canOperate` no hay texto que escribir
          const viaResolver = refs.gate.full && refs.gate.clinical && writableViaResolver(scope, patientId, m.pid(p));
          expect(refs.gate.fields.title === "rw", `${a} → ${p} @ ${patientId === m.patientId ? "matriz" : "otro"}`).toBe(viaResolver);
          compared += 1;
          if (viaResolver) writable += 1;
        }
      }
    }
    expect(compared).toBeGreaterThan(20);
    expect(writable).toBeGreaterThanOrEqual(4);
    expect(writable).toBeLessThan(compared);
    // Y el que se fue (no reservable) sobre el paciente de la matriz: el resolver dice custodio solo para `custodian`.
    for (const a of ["custodian", "owner", "author"] as const) {
      await m.asActor(a);
      const actor = await getActor();
      const scope = await runWithRls(m.tenantId, (tx) => loadClinicalScope(tx, actor, [m.patientId]));
      expect(writableViaResolver(scope, m.patientId, m.departed.practitionerId), a).toBe(a === "custodian");
    }
  });

  // ── Sentencias ─────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("[HCR-R-AG6] sentencias (C-HCR3: ≤ 1 por request en listas; techo estricto del alta y la edición)", () => {
    it("[HCR-R-AG6] listas e ICS: 1 sentencia del resolver para lectores (con 2 pacientes), 0 para no lectores", async () => {
      __setHcrBookingDataAccessForTests(true);
      // Un turno más sobre OTRO paciente: la lista tiene 2 pacientes y sigue siendo UNA sentencia.
      const extra = await db.booking.create({
        data: {
          tenantId: m.tenantId,
          patientId: m.otherPatientId,
          practitionerId: m.pid("author"),
          serviceId: m.tenant.serviceId,
          scheduledFor: new Date(+range.from + 3_600_000),
          durationMin: 45,
          idempotencyKey: randomUUID(),
          status: "CONFIRMED",
          copagoCents: 0,
          title: "turno extra R-AG",
        },
        select: { id: true },
      });
      created.push(extra.id);
      for (const [a, expected] of [
        ["author", 1],
        ["owner", 1],
        ["secretary", 0],
        ["billing", 0],
        ["ownerNoAgenda", 0],
      ] as const) {
        await m.asActor(a);
        await measure(() => listAgendaBookings(range));
        expect(resolverStatements(), `${a} · agenda`).toBe(expected);
        await measure(() => listBookingsInRange(range));
        expect(resolverStatements(), `${a} · rango`).toBe(expected);
        await measure(async () => exportBookingsIcs(await getActor(), range));
        expect(resolverStatements(), `${a} · ics`).toBe(expected);
      }
    });

    it("[HCR-R-AG6b] alta: 0 sentencias nuevas; edición: 0 salvo texto sobre un turno ajeno (+1, el custodio)", async () => {
      __setHcrBookingDataAccessForTests(true);
      await m.asActor("owner");
      const force = {
        allowOverbooking: true,
        allowSamePatientDay: true,
        allowPatientOverlap: true,
        allowOutOfHours: true,
        allowBlocked: true,
        allowIntervalCap: true,
        allowOtherService: true,
      };
      const base = { patientId: m.patientId, serviceId: svc, practitionerId: m.pid("author"), ...force };
      const withText = await measure(() => createBooking({ ...base, scheduledFor: nextSlot().toISOString(), title: "t", notes: "n", idempotencyKey: randomUUID() }));
      expect(withText.result.ok).toBe(true);
      expect(resolverStatements() + statementsWith(CUSTODY_MARK)).toBe(0);
      const noText = await measure(() => createBooking({ ...base, scheduledFor: nextSlot().toISOString(), idempotencyKey: randomUUID() }));
      expect(noText.result.ok).toBe(true);
      expect(resolverStatements() + statementsWith(CUSTODY_MARK)).toBe(0);
      // Lo que mande el actor no cambia el costo del alta (el custodio sale en la lectura de la ficha).
      expect(withText.m.statements).toBe(noText.m.statements);
      for (const r of [withText.result, noText.result]) if (r.ok) created.push(r.data.id);

      // Edición: mover un turno ajeno (sin texto) = 0; texto sobre uno ajeno = +1 (custodio); sobre uno propio = 0.
      const authorBooking = m.records["bookingtext-author"].id;
      const fresh = async (id: string) => (await db.booking.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();
      const target = new Date(+nextSlot() + 3 * 86_400_000).toISOString();
      const move = await measure(async () =>
        updateBooking({ id: authorBooking, scheduledFor: target, expectedUpdatedAt: await fresh(authorBooking), ...force })
      );
      expect(move.result, JSON.stringify(move.result)).toMatchObject({ ok: true });
      expect(resolverStatements() + statementsWith(CUSTODY_MARK), "mover").toBe(0);
      const foreign = await measure(async () => updateBooking({ id: authorBooking, notes: "x", expectedUpdatedAt: await fresh(authorBooking) }));
      expect(statementsWith(CUSTODY_MARK), "texto ajeno").toBe(1);
      expect(resolverStatements(), "texto ajeno").toBe(0);
      await m.asActor("author");
      const own = await measure(async () =>
        updateBooking({ id: authorBooking, notes: hcrSentinel("bookingtext-author"), expectedUpdatedAt: await fresh(authorBooking) })
      );
      expect(resolverStatements() + statementsWith(CUSTODY_MARK), "texto propio").toBe(0);
      expect(own.result).toMatchObject({ ok: true });
      expect(foreign.result).toMatchObject({ ok: true }); // el Titular opera el turno; solo no pisa el texto
    });
  });

  // ── Integridad (C-HCR4) ────────────────────────────────────────────────────────────────────────────────────────────
  it("[HCR-R-AG7] I1/I2: un turno con ficha AJENA no se borra ni se re-vincula, con copy genérico y sin contenido", async () => {
    __setHcrBookingDataAccessForTests(true);
    const b = await db.booking.create({
      data: {
        tenantId: m.tenantId,
        patientId: m.patientId,
        practitionerId: m.pid("author"),
        serviceId: m.tenant.serviceId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
        copagoCents: 0,
      },
      select: { id: true },
    });
    created.push(b.id);
    await db.clinicalNote.create({
      data: {
        tenantId: m.tenantId,
        patientId: m.patientId,
        bookingId: b.id,
        body: NOTE_ON_BOOKING,
        occurredAt: new Date(Date.now() - 3_600_000),
        authorUserId: m.actors.author.userId,
        authorPractitionerId: m.pid("author"),
        authorName: "Autora Ficha RAG",
        idempotencyKey: randomUUID(),
      },
    });
    const v = async () => (await db.booking.findUniqueOrThrow({ where: { id: b.id } })).updatedAt.toISOString();
    // El Titular y el co-titular (datos `full`, no ven la ficha): el copy genérico de «tiene una ficha». La Secretaria
    // archiva (C-ARC2, BC4) pero no se entera de que hay ficha: copy de datos clínicos; al re-vincular recibe el copy de
    // «datos clínicos» (EV2-Z a1).
    for (const [a, deleteError, relinkError] of [
      ["owner", BOOKING_HAS_CLINICAL_NOTE_ERROR, BOOKING_CLINICAL_NOTE_PATIENT_ERROR],
      ["coOwner", BOOKING_HAS_CLINICAL_NOTE_ERROR, BOOKING_CLINICAL_NOTE_PATIENT_ERROR],
      ["secretary", BOOKING_ARCHIVE_CLINICAL_ERROR, CLINICAL_RELINK_ERROR],
    ] as const) {
      await m.asActor(a);
      const del = await archiveBooking(b.id, await v());
      expect(del, a).toEqual({ ok: false, error: deleteError });
      const rel = await updateBooking({ id: b.id, patientId: m.otherPatientId, expectedUpdatedAt: await v() });
      expect(rel, a).toEqual({ ok: false, error: relinkError });
      for (const out of [del, rel]) {
        const s = JSON.stringify(out);
        expect(s.includes(NOTE_ON_BOOKING) || s.includes("Autora Ficha RAG"), a).toBe(false);
      }
    }
    expect(await db.booking.count({ where: { id: b.id, patientId: m.patientId } })).toBe(1);
  });
});

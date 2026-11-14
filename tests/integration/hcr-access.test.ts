/**
 * BC2 · K-VIS (W1) — `[HCR-V1..14]`: C-HCR1 «dos ejes». `patientAccessFor` / `bulkPatientAccess` = DATOS.
 *
 * Da `full`: Titular o co-titular que atiende; `sharedPatientView`; el profesional a cargo; un turno no cancelado
 * conmigo (de cualquier fecha; NO_SHOW cuenta; la reserva pública vencida no; detrás de `HCR_BOOKING_DATA_ACCESS`);
 * un grant vivo hacia mí sobre el paciente (cualquier scope). Nunca para quien no atiende (`admin`, §5.6).
 * `PatientShare` quedó congelada en M32: ya no da nada (su backfill son los grants AUTHOR).
 *
 * Anti-false-green:
 *   - cada caso se pregunta por los DOS caminos (`patientAccessFor` y `bulkPatientAccess`) y tienen que coincidir;
 *   - cada `full` tiene su control `basic` en el mismo fixture (mismo paciente, otro actor, o el grant revocado);
 *   - la ampliación por turno se prueba con el flag forzado en `true` Y en `false` (`__setHcrBookingDataAccessForTests`),
 *     así el archivo sigue verde cuando el integrador de W2 prenda la constante;
 *   - `[HCR-V13]` cuenta sentencias reales (query-counter): 50 pacientes = 1 paciente.
 * Datos sintéticos; los textos clínicos llevan el centinela `HCR-SENTINEL-<tipo>-<autor>`.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  const { installQueryCounter } = await import("@/tests/helpers/query-counter");
  return { ...actual, ...installQueryCounter() };
});

import {
  patientAccessFor,
  bulkPatientAccess,
  listPatientShares,
  HCR_BOOKING_DATA_ACCESS,
  hcrBookingDataAccessOn,
  __setHcrBookingDataAccessForTests,
} from "@/lib/visibility";
import { hcAccessError, clinicalWriteError } from "@/lib/patient-access-internal";
import { ownPatientsWhere } from "@/lib/practitioner-scope";
import { runWithRls } from "@/lib/rls";
import { getActor, type Actor } from "@/lib/session";
import { measure } from "@/tests/helpers/query-counter";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  addStaff,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asUser } from "@/tests/helpers/actor";

const RUN = process.env.INTEGRATION === "1";
const DAY = 86_400_000;

type Pro = { userId: string; practitionerId: string };

describe.skipIf(!RUN)("BC2 · K-VIS · C-HCR1 dos ejes (HCR-V1..14)", () => {
  let db: PrismaClient;
  /** Consultorio principal (sin «Consultorio común»). */
  let A: EphemeralTenant;
  /** «Consultorio común». */
  let S: EphemeralTenant;
  /** Titular que NO atiende. */
  let N: EphemeralTenant;
  let kA: Pro; // autor / a cargo de casi todos
  let kG: Pro; // destinatario de grants
  let kB: Pro; // tiene turnos
  let kOther: Pro; // control: sin vínculo con nadie
  let coOwner: Pro;
  let kS: Pro;
  let assistant: { userId: string };
  let billing: { userId: string };

  const p = {} as Record<
    | "assigned"
    | "future"
    | "past"
    | "noShow"
    | "cancelled"
    | "lapsedPublic"
    | "livePublic"
    | "author"
    | "note"
    | "file"
    | "plan"
    | "custody"
    | "revoked"
    | "legacyShare"
    | "none",
    string
  >;
  const grantIds = {} as Record<"author" | "note" | "file" | "plan" | "custody" | "revoked", string>;
  let pS: string;
  let pN: string;
  let bulk50: string[];

  async function insertNote(patientId: string, author: Pro): Promise<string> {
    const id = `hcrv-note-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "ClinicalNote" (id, "tenantId", "patientId", body, "occurredAt", "authorUserId",
         "authorPractitionerId", "authorName", "idempotencyKey", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, now() AT TIME ZONE 'UTC', $5, $6, 'Kine HCR', $7, now() AT TIME ZONE 'UTC',
               now() AT TIME ZONE 'UTC')`,
      id,
      A.tenantId,
      patientId,
      `HCR-SENTINEL-note-${author.practitionerId}`,
      author.userId,
      author.practitionerId,
      randomUUID()
    );
    return id;
  }

  async function grant(
    patientId: string,
    scope: "AUTHOR" | "NOTE" | "FILE" | "PLAN" | "CUSTODY",
    extra: { noteId?: string; fileId?: string; programId?: string } = {}
  ): Promise<string> {
    const g = await db.clinicalAccessGrant.create({
      data: {
        tenantId: A.tenantId,
        patientId,
        scope,
        authorPractitionerId: kA.practitionerId,
        granteePractitionerId: kG.practitionerId,
        source: scope === "CUSTODY" ? "CUSTODY_TRANSFER" : "MANUAL",
        createdByUserId: A.userId,
        ...extra,
      },
      select: { id: true },
    });
    return g.id;
  }

  async function booking(
    patientId: string,
    o: { at: number; status: "PENDING" | "CONFIRMED" | "CANCELLED" | "NO_SHOW" | "COMPLETED"; publicHoldAgeMs?: number }
  ) {
    const isPublic = o.publicHoldAgeMs !== undefined;
    await db.booking.create({
      data: {
        tenantId: A.tenantId,
        patientId,
        practitionerId: kB.practitionerId,
        serviceId: A.serviceId,
        scheduledFor: new Date(Date.now() + o.at),
        durationMin: 45,
        status: o.status,
        paymentStatus: "UNPAID",
        idempotencyKey: isPublic ? `pub:${A.tenantId}:${randomUUID()}` : randomUUID(),
        ...(isPublic ? { createdAt: new Date(Date.now() - o.publicHoldAgeMs!) } : {}),
        title: `HCR-SENTINEL-booking-${kB.practitionerId}`,
      },
    });
  }

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    S = await createEphemeralTenant(db, { sharedPatientView: true });
    N = await createEphemeralTenant(db);
    await db.membership.update({
      where: { userId_tenantId: { userId: N.userId, tenantId: N.tenantId } },
      data: { clinical: false },
    });
    kA = await addPractitioner(db, A);
    kG = await addPractitioner(db, A);
    kB = await addPractitioner(db, A);
    kOther = await addPractitioner(db, A);
    coOwner = await addPractitioner(db, A);
    await db.membership.update({
      where: { userId_tenantId: { userId: coOwner.userId, tenantId: A.tenantId } },
      data: { grantCoOwner: true },
    });
    assistant = await addStaff(db, A, "ASSISTANT");
    billing = await addStaff(db, A, "BILLING");
    kS = await addPractitioner(db, S);

    for (const k of Object.keys({
      assigned: 1, future: 1, past: 1, noShow: 1, cancelled: 1, lapsedPublic: 1, livePublic: 1, author: 1, note: 1,
      file: 1, plan: 1, custody: 1, revoked: 1, legacyShare: 1, none: 1,
    }) as (keyof typeof p)[]) {
      p[k] = await addPatient(db, A, {
        assignedPractitionerId: kA.practitionerId,
        notes: `HCR-SENTINEL-summary-${kA.practitionerId}`,
      });
    }
    pS = await addPatient(db, S); // a cargo del Titular de S
    pN = await addPatient(db, N);

    // Turnos de kB (fechas separadas: sin choque de agenda).
    await booking(p.future, { at: 3 * DAY, status: "CONFIRMED" });
    await booking(p.past, { at: -3 * DAY, status: "COMPLETED" });
    await booking(p.noShow, { at: -2 * DAY, status: "NO_SHOW" });
    await booking(p.cancelled, { at: 4 * DAY, status: "CANCELLED" });
    // Reserva del turnero sin pagar: vencida (2 h > 25 min) y viva (recién creada, control).
    await booking(p.lapsedPublic, { at: 5 * DAY, status: "PENDING", publicHoldAgeMs: 2 * 60 * 60_000 });
    await booking(p.livePublic, { at: 6 * DAY, status: "PENDING", publicHoldAgeMs: 0 });

    // Grants de cada scope, de kA hacia kG.
    grantIds.author = await grant(p.author, "AUTHOR");
    const noteId = await insertNote(p.note, kA);
    grantIds.note = await grant(p.note, "NOTE", { noteId });
    const file = await db.patientFile.create({
      data: {
        tenantId: A.tenantId,
        patientId: p.file,
        name: "HCR-SENTINEL-file.pdf",
        mime: "application/pdf",
        sizeBytes: 4,
        storageKey: `stub:${randomUUID()}`,
        category: "REPORT",
        authorPractitionerId: kA.practitionerId,
      },
      select: { id: true },
    });
    grantIds.file = await grant(p.file, "FILE", { fileId: file.id });
    const plan = await db.treatmentProgram.create({
      data: {
        tenantId: A.tenantId,
        patientId: p.plan,
        practitionerId: kA.practitionerId,
        title: "Plan HCR",
        notes: `HCR-SENTINEL-plan-${kA.practitionerId}`,
        totalSessions: 4,
        startDate: new Date(Date.now() - DAY),
      },
      select: { id: true },
    });
    grantIds.plan = await grant(p.plan, "PLAN", { programId: plan.id });
    grantIds.custody = await grant(p.custody, "CUSTODY");
    grantIds.revoked = await grant(p.revoked, "AUTHOR");
    await db.$executeRaw`UPDATE "ClinicalAccessGrant"
         SET "revokedAt" = GREATEST(now() AT TIME ZONE 'UTC', "createdAt"), "revokedByUserId" = ${kA.userId},
             "revokeReason" = 'MANUAL'
       WHERE id = ${grantIds.revoked}`;
    // Legado: un PatientShare SIN grant (no pasó por el backfill). Desde M32 no da nada.
    await db.patientShare.create({
      data: { tenantId: A.tenantId, patientId: p.legacyShare, practitionerId: kG.practitionerId },
    });

    // 50 pacientes ajenos para [HCR-V13] (a cargo de kA; kB no tiene vínculo).
    const s = uniqueSuffix();
    await db.patient.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({
        tenantId: A.tenantId,
        firstName: "Bulk",
        lastName: `HCR ${s} ${i}`,
        documentId: `DNI-HCRV-${s}-${i}`,
        assignedPractitionerId: kA.practitionerId,
      })),
    });
    bulk50 = (
      await db.patient.findMany({ where: { tenantId: A.tenantId, lastName: { startsWith: `HCR ${s} ` } }, select: { id: true } })
    ).map((r) => r.id);
  });

  afterEach(() => {
    __setHcrBookingDataAccessForTests(null);
  });

  afterAll(async () => {
    __setHcrBookingDataAccessForTests(null);
    await A?.cleanup();
    await S?.cleanup();
    await N?.cleanup();
    await db?.$disconnect();
  });

  async function actorOf(userId: string): Promise<Actor> {
    asUser(userId);
    return getActor();
  }

  /** Nivel por los DOS caminos; tienen que coincidir (anti-false-green). */
  async function levels(actor: Actor, ids: string[]): Promise<string[]> {
    const single: string[] = [];
    for (const id of ids) single.push(await patientAccessFor(actor, id));
    const bulk = await bulkPatientAccess(actor, ids);
    expect(ids.map((id) => bulk.get(id) ?? "none")).toEqual(single);
    return single;
  }

  const allA = () => Object.values(p);

  it("[HCR-V1] Titular que atiende → full sobre todos (datos)", async () => {
    const owner = await actorOf(A.userId);
    expect(new Set(await levels(owner, allA()))).toEqual(new Set(["full"]));
  });

  it("[HCR-V2] co-titular que atiende → full sobre todos; control: un profesional sin vínculo → basic", async () => {
    const co = await actorOf(coOwner.userId);
    expect(new Set(await levels(co, allA()))).toEqual(new Set(["full"]));
    const other = await actorOf(kOther.userId);
    expect(new Set(await levels(other, allA()))).toEqual(new Set(["basic"]));
  });

  it("[HCR-V3] Titular sin agenda → admin (nunca full por asignación)", async () => {
    const owner = await actorOf(N.userId);
    expect(await levels(owner, [pN])).toEqual(["admin"]);
  });

  it("[HCR-V4] Secretaria y Facturación → admin sobre todos", async () => {
    for (const u of [assistant, billing]) {
      const actor = await actorOf(u.userId);
      expect(new Set(await levels(actor, allA()))).toEqual(new Set(["admin"]));
    }
  });

  it("[HCR-V5] soporte → admin, aunque el superadmin entre sobre un Titular que atiende", async () => {
    const owner = await actorOf(A.userId);
    const support: Actor = { ...owner, support: { sessionId: `sup-${uniqueSuffix()}`, superadminEmail: "soporte@test.local" } };
    expect(new Set(await levels(support, allA()))).toEqual(new Set(["admin"]));
  });

  it("[HCR-V6] sharedPatientView → full sobre todos (datos); control: el mismo kine sin él no", async () => {
    const k = await actorOf(kS.userId);
    expect(await levels(k, [pS])).toEqual(["full"]);
    const other = await actorOf(kOther.userId);
    expect(await levels(other, [p.assigned])).toEqual(["basic"]);
  });

  it("[HCR-V7] a cargo → full; control: un no-dueño del mismo paciente → basic", async () => {
    const a = await actorOf(kA.userId);
    expect(await levels(a, [p.assigned])).toEqual(["full"]);
    const other = await actorOf(kOther.userId);
    expect(await levels(other, [p.assigned])).toEqual(["basic"]);
  });

  it("[HCR-V8] turno futuro / pasado / NO_SHOW conmigo → full (flag on); la reserva pública viva también", async () => {
    __setHcrBookingDataAccessForTests(true);
    const b = await actorOf(kB.userId);
    expect(await levels(b, [p.future, p.past, p.noShow, p.livePublic])).toEqual(["full", "full", "full", "full"]);
    // Control: el turno es de kB, no de kOther.
    const other = await actorOf(kOther.userId);
    expect(await levels(other, [p.future, p.past, p.noShow])).toEqual(["basic", "basic", "basic"]);
  });

  it("[HCR-V9] turno cancelado conmigo → basic (flag on)", async () => {
    __setHcrBookingDataAccessForTests(true);
    const b = await actorOf(kB.userId);
    expect(await levels(b, [p.cancelled])).toEqual(["basic"]);
  });

  it("[HCR-V10] reserva pública vencida conmigo → basic (flag on)", async () => {
    __setHcrBookingDataAccessForTests(true);
    const b = await actorOf(kB.userId);
    expect(await levels(b, [p.lapsedPublic, p.livePublic])).toEqual(["basic", "full"]);
  });

  it("[HCR-V11] grant vivo de cada scope → full; revocado → basic; PatientShare legado → basic", async () => {
    const g = await actorOf(kG.userId);
    expect(await levels(g, [p.author, p.note, p.file, p.plan, p.custody])).toEqual(["full", "full", "full", "full", "full"]);
    expect(await levels(g, [p.revoked, p.legacyShare, p.none])).toEqual(["basic", "basic", "basic"]);
    // El grant no viaja a otros: kOther sigue en basic sobre los mismos pacientes.
    const other = await actorOf(kOther.userId);
    expect(new Set(await levels(other, [p.author, p.note, p.file, p.plan, p.custody]))).toEqual(new Set(["basic"]));
  });

  it("[HCR-V12] flag off = sin ampliación por turno (también la constante tal como está)", async () => {
    __setHcrBookingDataAccessForTests(false);
    const b = await actorOf(kB.userId);
    expect(await levels(b, [p.future, p.past, p.noShow, p.livePublic])).toEqual(["basic", "basic", "basic", "basic"]);
    __setHcrBookingDataAccessForTests(null);
    // W1-REV: tripwire. Entre W1 y el cierre de W2 la constante TIENE que estar apagada (los lectores todavía abren HC
    // con `full`). La da vuelta a `true` el integrador de W2 en el mismo cambio que prende la constante.
    // INT-W2 (W1-REV): prendida al cerrar W2, en el mismo cambio que la constante.
    expect(HCR_BOOKING_DATA_ACCESS).toBe(true);
    expect(hcrBookingDataAccessOn()).toBe(HCR_BOOKING_DATA_ACCESS);
    const expected = HCR_BOOKING_DATA_ACCESS ? "full" : "basic";
    expect(await levels(b, [p.future])).toEqual([expected]);
  });

  it("[HCR-V13] bulk de 50 pacientes = mismas sentencias que 1 (flag on y off)", async () => {
    const b = await actorOf(kB.userId);
    for (const on of [false, true]) {
      __setHcrBookingDataAccessForTests(on);
      const one = await measure(() => bulkPatientAccess(b, [p.future]));
      const many = await measure(() => bulkPatientAccess(b, [...bulk50, p.future]));
      expect(one.result.get(p.future)).toBe(on ? "full" : "basic");
      expect(many.result.size).toBe(51);
      expect(many.m.statements).toBe(one.m.statements);
      // paciente + settings + membresía + grants/turnos (una sola).
      expect(many.m.statements).toBe(4);
      const single = await measure(() => patientAccessFor(b, p.future));
      expect(single.m.statements).toBe(4);
    }
  });

  it("[HCR-V14] gates: hcAccessError = datos; clinicalWriteError = HC propia; listPatientShares = AUTHOR vivos; ownPatientsWhere = espejo", async () => {
    // hcAccessError / clinicalWriteError: el grant da datos y escritura PROPIA; admin nunca escribe.
    const g = await actorOf(kG.userId);
    for (const id of [p.author, p.custody]) {
      expect(await runWithRls(g.tenantId, (tx) => hcAccessError(g, id, tx))).toBeNull();
      expect(await runWithRls(g.tenantId, (tx) => clinicalWriteError(g, id, tx))).toBeNull();
    }
    for (const id of [p.revoked, p.legacyShare]) {
      expect(await runWithRls(g.tenantId, (tx) => hcAccessError(g, id, tx))).toBe("No tenés acceso completo a este paciente.");
      expect(await runWithRls(g.tenantId, (tx) => clinicalWriteError(g, id, tx))).toBe(
        "No tenés acceso completo a este paciente."
      );
    }
    const asst = await actorOf(assistant.userId);
    expect(await runWithRls(asst.tenantId, (tx) => clinicalWriteError(asst, p.assigned, tx))).toBe(
      "No tenés acceso completo a este paciente."
    );
    expect(await runWithRls(asst.tenantId, (tx) => clinicalWriteError(asst, pS, tx))).toBe("Paciente no encontrado.");

    // listPatientShares: AUTHOR vivos (no NOTE/FILE/PLAN/CUSTODY, no revocados, no PatientShare legado).
    expect(await listPatientShares(p.author, A.tenantId)).toEqual([kG.practitionerId]);
    expect(await listPatientShares(p.author, A.tenantId, undefined, kA.practitionerId)).toEqual([kG.practitionerId]);
    expect(await listPatientShares(p.author, A.tenantId, undefined, kG.practitionerId)).toEqual([]);
    for (const id of [p.note, p.file, p.plan, p.custody, p.revoked, p.legacyShare]) {
      expect(await listPatientShares(id, A.tenantId)).toEqual([]);
    }

    // ownPatientsWhere contra la base = la rama personal de bulkPatientAccess (sin oversight ni sharedView).
    const ownOf = async (pid: string, on: boolean) =>
      new Set(
        (
          await db.patient.findMany({
            where: { tenantId: A.tenantId, AND: [ownPatientsWhere({ practitionerId: pid }, { bookingDataAccess: on })] },
            select: { id: true },
          })
        ).map((r) => r.id)
      );
    expect(await ownOf(kG.practitionerId, false)).toEqual(new Set([p.author, p.note, p.file, p.plan, p.custody]));
    expect(await ownOf(kB.practitionerId, false)).toEqual(new Set());
    expect(await ownOf(kB.practitionerId, true)).toEqual(new Set([p.future, p.past, p.noShow, p.livePublic]));
    expect((await ownOf(kA.practitionerId, false)).size).toBe(allA().length + bulk50.length);
  });
});

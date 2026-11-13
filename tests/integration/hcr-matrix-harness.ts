/**
 * BC2 · HC por registro (M32, ADR-046) · K-SCOPE (W1). Harness de la MATRIZ `[HCR-R*]` (bc-design-hcr §F): un
 * consultorio con los 15 actores y un registro clínico de cada tipo, cada campo clínico con su centinela
 * `HCR-SENTINEL-<tipo>-<autor>`. Lo usan los `tests/integration/hcr-r-<área>.test.ts` de W2 (R-HC, R-EXP, R-FILE,
 * R-PLAN, R-SES, R-PAT, R-AG, R-DASH) y `hcr-scope.test.ts` (que además lo valida contra el resolver).
 *
 * C-HCR2 (literal): «visible(R,V) ⇔ clinical.read(V) ∧ módulo ∧ V.practitionerId ≠ null ∧ (autor(R)=V ∨
 * CUSTODY(autor→V) ∨ AUTHOR(autor→V) ∨ grant del registro raíz → V ∨ (R es del plan ∧ V ∈ equipo)). Ni el rol ni
 * `sharedPatientView` suman nada. Enmiendas, revisiones y documentos heredan de la raíz.»
 *
 * Cómo se usa desde un R-*:
 *   const m = await createHcrMatrix(db);                    // beforeAll (owner, BYPASSRLS: fixtures, nunca la app)
 *   for (const a of HCR_ACTORS) {
 *     await m.asActor(a);                                    // getActor REAL; solo la cookie/sesión es mock
 *     const res = await <la action real>(…m.patientId…);
 *     expect(hcrLeaked(a, res)).toEqual([]);                 // ⛔: ningún centinela que `a` no debe ver
 *     expect(hcrMissing(a, res, ["root-author", …])).toEqual([]); // ✅: lo que esa lectura muestra y `a` sí ve
 *   }
 *   afterAll(() => m.cleanup());
 * El actor `sharedView` se evalúa con `Tenant.sharedPatientView = true` (`asActor` lo prende solo para él y lo apaga
 * para los demás): el flag no tiene que sumar NADA de HC (C-HCR2).
 *
 * Datos sintéticos (nunca `.docs/*.csv|xlsx`). NO es un `.test.ts`: la corrida no lo ejecuta solo.
 */
import { randomUUID, createHash } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { asUser } from "@/tests/helpers/actor";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { nextSlot } from "@/tests/helpers/plan-factory";
import { SUPPORT_COOKIE, makeSupportCookieValue } from "@/lib/support-session-internal";
import type { ClinicalRecordRef } from "@/lib/clinical-visibility-types";

/** Los 15 actores de §F (en este orden). */
export const HCR_ACTORS = [
  "author", //          autor de casi todo; responsable del plan P
  "recordGrantee", //   grant NOTE sobre la raíz R1 y FILE sobre el archivo F1 del autor
  "shortcut", //        atajo: AUTHOR autor→él («Compartir mi HC con…»)
  "bookingOnly", //     solo tiene un turno con el paciente (datos `full` con la ampliación por turno; nada de HC)
  "assigned", //        profesional a cargo del paciente (no es autor: no ve la HC ajena; equipo del plan legacy)
  "owner", //           Titular que atiende (no ve HC ajena: decisión 7)
  "coOwner", //         co-titular (Profesional + grantCoOwner)
  "ownerNoAgenda", //   Titular sin agenda (OWNER clinical = false): nivel admin
  "sharedView", //      profesional sin nada, con «todo el consultorio» (`sharedPatientView`) prendido
  "secretary", //       Secretaria (ASSISTANT)
  "billing", //         Facturación (BILLING)
  "support", //         superadmin en una sesión de soporte
  "custodian", //       CUSTODY del profesional que se fue (`departed`)
  "planTeam", //        grant PLAN sobre el plan P del autor
  "substitute", //      suplente: escribió sesiones del plan P (una pendiente, otra confirmada)
] as const;
export type HcrActor = (typeof HCR_ACTORS)[number];

/** Registros de la matriz: `<tipo>-<autor>`. El centinela es `HCR-SENTINEL-<clave>`. */
export const HCR_RECORDS = [
  "root-author", //                 R1: raíz del autor, compartida (NOTE) con recordGrantee
  "amendment-author", //            enmienda de R1 (hereda de la raíz)
  "revision-author", //             revisión de R1 (el cuerpo viejo, por el trigger de M9)
  "document-author", //             documento compartido al portal de R1 (hereda de la raíz)
  "rootb-author", //                R2: otra raíz del autor, sin grant de registro
  "rootx-author", //                raíz del autor sobre OTRO paciente (los grants AUTHOR son por paciente)
  "file-author", //                 F1: archivo del autor, compartido (FILE) con recordGrantee
  "fileb-author", //                F2: archivo del autor, sin grant
  "summary-author", //              resumen del autor (notas + «Mi diagnóstico»)
  "case-author", //                 caso de Diagnóstico del autor
  "bookingtext-author", //          título/descripción/notas de un turno del autor con el paciente (C-HCR9)
  "exshare-author", //              ejercicio compartido por el autor (D-HCR-6)
  "plannotes-author", //            notas del plan P (responsable = autor)
  "session-author", //              sesión S1 del plan P, escrita por el autor
  "exnote-author", //               notas de un ejercicio de S1 (D-HCR-4)
  "eva-author", //                  EVA de S1
  "sessionpending-substitute", //   S2: la escribió el suplente, «Pendiente de confirmar»
  "sessionconfirmed-substitute", // S3: la escribió el suplente y la confirmó el autor
  "plannotes-assigned", //          plan LEGACY (sin responsable): equipo = el a cargo
  "root-departed", //               raíz del profesional que se fue
  "file-departed", //               archivo del que se fue
  "summary-departed", //            resumen del que se fue
  "plannotes-departed", //          plan cuyo responsable se fue (equipo = su custodio)
  "bookingtext-bookingonly", //     texto del turno del que solo tiene un turno (lo suyo)
] as const;
export type HcrRecord = (typeof HCR_RECORDS)[number];

export const hcrSentinel = (r: HcrRecord): string => `HCR-SENTINEL-${r}`;

const AUTHOR_FAMILY: readonly HcrActor[] = ["author", "shortcut"];
const PLAN_P_READERS: readonly HcrActor[] = ["author", "planTeam", "shortcut"];

/**
 * QUIÉN VE QUÉ (la matriz declarativa; C-HCR2 + C-HCR6). Cualquier actor que no figure en la lista de un registro NO lo
 * ve: el Titular, el co-titular, el a cargo, «todo el consultorio», los no clínicos y soporte no aparecen en ninguna
 * salvo lo propio. Si una regla cambia, cambia ACÁ y en `lib/clinical-visibility-logic.ts`; `hcr-scope.test.ts` los cruza.
 */
export const HCR_EXPECTED: Readonly<Record<HcrRecord, readonly HcrActor[]>> = {
  "root-author": [...AUTHOR_FAMILY, "recordGrantee"],
  "amendment-author": [...AUTHOR_FAMILY, "recordGrantee"],
  "revision-author": [...AUTHOR_FAMILY, "recordGrantee"],
  "document-author": [...AUTHOR_FAMILY, "recordGrantee"],
  "rootb-author": AUTHOR_FAMILY,
  "rootx-author": ["author"],
  "file-author": [...AUTHOR_FAMILY, "recordGrantee"],
  "fileb-author": AUTHOR_FAMILY,
  "summary-author": AUTHOR_FAMILY,
  "case-author": AUTHOR_FAMILY,
  "bookingtext-author": AUTHOR_FAMILY,
  "exshare-author": AUTHOR_FAMILY,
  "plannotes-author": PLAN_P_READERS,
  "session-author": PLAN_P_READERS,
  "exnote-author": PLAN_P_READERS,
  "eva-author": PLAN_P_READERS,
  "sessionpending-substitute": [...PLAN_P_READERS, "substitute"],
  "sessionconfirmed-substitute": [...PLAN_P_READERS, "substitute"],
  "plannotes-assigned": ["assigned"],
  "root-departed": ["custodian"],
  "file-departed": ["custodian"],
  "summary-departed": ["custodian"],
  "plannotes-departed": ["custodian"],
  "bookingtext-bookingonly": ["bookingOnly"],
};

export const hcrExpectVisible = (a: HcrActor, r: HcrRecord): boolean => HCR_EXPECTED[r].includes(a);

/** Lo que ve el actor (claves). */
export const hcrVisibleTo = (a: HcrActor): HcrRecord[] => HCR_RECORDS.filter((r) => hcrExpectVisible(a, r));

const stringify = (payload: unknown): string => (typeof payload === "string" ? payload : JSON.stringify(payload) ?? "");

/** Centinelas presentes en la respuesta serializada (anti-false-green: `JSON.stringify` de lo que devuelve la action). */
export function hcrSentinelsIn(payload: unknown): HcrRecord[] {
  const s = stringify(payload);
  return HCR_RECORDS.filter((r) => s.includes(hcrSentinel(r)));
}

/** ⛔ Centinelas que aparecen y el actor NO debería ver. Tiene que dar `[]`. */
export function hcrLeaked(a: HcrActor, payload: unknown): HcrRecord[] {
  return hcrSentinelsIn(payload).filter((r) => !hcrExpectVisible(a, r));
}

/**
 * ✅ De los registros que ESA lectura muestra (`shown`), los que el actor sí debería ver y no aparecen. Tiene que dar
 * `[]` (un resolver que esconde todo no puede pasar la matriz en verde).
 */
export function hcrMissing(a: HcrActor, payload: unknown, shown: readonly HcrRecord[]): HcrRecord[] {
  const present = new Set(hcrSentinelsIn(payload));
  return shown.filter((r) => hcrExpectVisible(a, r) && !present.has(r));
}

export type HcrPerson = { userId: string; practitionerId: string | null };

export type HcrRecordFixture = {
  key: HcrRecord;
  sentinel: string;
  /** Tabla y id de la fila que lleva el centinela. */
  table:
    | "ClinicalNote"
    | "ClinicalNoteRevision"
    | "PatientDocument"
    | "PatientFile"
    | "PatientClinicalSummary"
    | "ClinicalCase"
    | "Booking"
    | "PatientExerciseShare"
    | "TreatmentProgram"
    | "Session"
    | "SessionExercise"
    | "EvaScore";
  id: string;
  patientId: string;
  /** Referencia para la regla pura (`clinicalVisible`). */
  ref: ClinicalRecordRef;
};

export type HcrMatrix = {
  tenant: EphemeralTenant;
  tenantId: string;
  /** Paciente de la matriz (a cargo de `assigned`). */
  patientId: string;
  /** Otro paciente (a cargo del autor): solo `rootx-author`. */
  otherPatientId: string;
  actors: Record<HcrActor, HcrPerson>;
  /** `practitionerId` de un actor que atiende (tira con Titular sin agenda, Secretaria, Facturación y soporte). */
  pid: (a: HcrActor) => string;
  departed: HcrPerson & { practitionerId: string };
  /** Plan P (responsable = autor), legacy (sin responsable) y del que se fue. */
  programs: { p: string; legacy: string; departed: string };
  /** Sesiones del plan P: S1 (autor), S2 (suplente, pendiente), S3 (suplente, confirmada). */
  sessions: { s1: string; s2: string; s3: string };
  records: Record<HcrRecord, HcrRecordFixture>;
  /** Sesión de soporte abierta para `support`. */
  supportSessionId: string;
  /** Loguea al actor (sesión mock + cookie de soporte) y ajusta `sharedPatientView` (solo prendido para `sharedView`). */
  asActor: (a: HcrActor) => Promise<void>;
  /** Corre `fn` con `sharedPatientView` en el valor pedido y lo restaura. */
  withSharedView: <T>(on: boolean, fn: () => Promise<T>) => Promise<T>;
  cleanup: () => Promise<void>;
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Arma la matriz con el cliente OWNER (BYPASSRLS; los triggers de M9/M14/M27/M32 corren igual: un fixture inválido
 * tira). Plan `CLINICA` (Kine): evoluciones, planes, sesiones, diagnóstico y ejercicios prendidos.
 */
export async function createHcrMatrix(db: PrismaClient): Promise<HcrMatrix> {
  const t = await createEphemeralTenant(db, { saasPlan: "CLINICA" });
  const tenantId = t.tenantId;
  const owner: HcrPerson = { userId: t.userId, practitionerId: t.practitionerId };
  const pro = () => addPractitioner(db, t, "PRACTITIONER");
  const author = await pro();
  const recordGrantee = await pro();
  const shortcut = await pro();
  const bookingOnly = await pro();
  const assigned = await pro();
  const custodian = await pro();
  const planTeam = await pro();
  const substitute = await pro();
  const sharedView = await pro();
  const departed = await pro();
  const coOwner = await pro();
  await db.membership.update({ where: { userId_tenantId: { userId: coOwner.userId, tenantId } }, data: { grantCoOwner: true } });
  // Se fue: membresía suspendida (no entra; su HC queda y la hereda el custodio, C-HCR7).
  await db.membership.update({
    where: { userId_tenantId: { userId: departed.userId, tenantId } },
    data: { disabledAt: new Date(), disabledReason: "MANUAL" },
  });
  const ownerNoAgenda = await addStaff(db, t, "OWNER");
  const secretary = await addStaff(db, t, "ASSISTANT");
  const billing = await addStaff(db, t, "BILLING");
  const supportUserId = `test-user-${uniqueSuffix()}`;
  await db.userProfile.create({
    data: { id: supportUserId, email: `${supportUserId}@test.local`, fullName: "Soporte HCR", isPlatformAdmin: true },
  });
  const supportSession = await db.supportSession.create({
    data: { tenantId, superadminId: supportUserId, reason: "Matriz HCR (BC2): soporte no ve HC" },
    select: { id: true },
  });

  const patientId = await addPatient(db, t, { assignedPractitionerId: assigned.practitionerId, firstName: "Paciente", lastName: "Matriz HCR" });
  const otherPatientId = await addPatient(db, t, { assignedPractitionerId: author.practitionerId, firstName: "Paciente", lastName: "Otro HCR" });

  const records = {} as Record<HcrRecord, HcrRecordFixture>;
  const put = (f: Omit<HcrRecordFixture, "sentinel">) => (records[f.key] = { ...f, sentinel: hcrSentinel(f.key) });
  const S = hcrSentinel;

  // ── HC (ClinicalNote): raíces, enmienda, revisión y documento ──────────────────────────────────────────────────
  async function note(who: { userId: string; practitionerId: string }, pid: string, body: string, amendsNoteId?: string): Promise<string> {
    const n = await db.clinicalNote.create({
      data: {
        tenantId,
        patientId: pid,
        amendsNoteId: amendsNoteId ?? null,
        body,
        occurredAt: new Date(Date.now() - 3_600_000),
        authorUserId: who.userId,
        authorPractitionerId: who.practitionerId,
        authorName: "Kine HCR",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    return n.id;
  }
  // R1 nace con el cuerpo «revisión» y se edita dentro de las 24 h: el trigger de M9 guarda el viejo en
  // ClinicalNoteRevision (revisión 1) y la raíz queda con el centinela de la raíz.
  const r1 = await note(author, patientId, S("revision-author"));
  await db.clinicalNote.update({ where: { id: r1 }, data: { body: S("root-author") } });
  const rev = await db.clinicalNoteRevision.findFirstOrThrow({ where: { noteId: r1 }, select: { id: true } });
  const amendment = await note(author, patientId, S("amendment-author"), r1);
  const r2 = await note(author, patientId, S("rootb-author"));
  const rx = await note(author, otherPatientId, S("rootx-author"));
  const rd = await note(departed, patientId, S("root-departed"));
  const rootRef = (rootId: string, a: string, pid = patientId): ClinicalRecordRef => ({ kind: "note", patientId: pid, rootId, rootAuthorPractitionerId: a });
  put({ key: "root-author", table: "ClinicalNote", id: r1, patientId, ref: rootRef(r1, author.practitionerId) });
  put({ key: "revision-author", table: "ClinicalNoteRevision", id: rev.id, patientId, ref: rootRef(r1, author.practitionerId) });
  put({ key: "amendment-author", table: "ClinicalNote", id: amendment, patientId, ref: rootRef(r1, author.practitionerId) });
  put({ key: "rootb-author", table: "ClinicalNote", id: r2, patientId, ref: rootRef(r2, author.practitionerId) });
  put({ key: "rootx-author", table: "ClinicalNote", id: rx, patientId: otherPatientId, ref: rootRef(rx, author.practitionerId, otherPatientId) });
  put({ key: "root-departed", table: "ClinicalNote", id: rd, patientId, ref: rootRef(rd, departed.practitionerId) });

  const snapshot = { v: 1, content: { fichas: [], centinela: S("document-author") }, meta: { purpose: "shared" } };
  const doc = await db.patientDocument.create({
    data: {
      tenantId,
      patientId,
      noteId: r1,
      noteRevision: 2,
      sourceDigest: sha(`src-${r1}`),
      title: S("document-author"),
      occurredAt: new Date(Date.now() - 3_600_000),
      snapshot,
      snapshotSha256: sha(JSON.stringify(snapshot)),
      pdfStorageKey: `stub:${r1}`,
      pdfSha256: sha(`pdf-${r1}`),
      pdfSizeBytes: 1000,
      sharedByUserId: author.userId,
      sharedByPractitionerId: author.practitionerId,
      sharedAt: new Date(),
      idempotencyKey: randomUUID(),
    },
    select: { id: true },
  });
  put({ key: "document-author", table: "PatientDocument", id: doc.id, patientId, ref: rootRef(r1, author.practitionerId) });

  // ── Archivos y resúmenes ────────────────────────────────────────────────────────────────────────────────────────
  async function file(who: { userId: string; practitionerId: string }, key: HcrRecord): Promise<string> {
    const f = await db.patientFile.create({
      data: {
        tenantId,
        patientId,
        uploaderId: who.userId,
        name: `${S(key)}.pdf`,
        mime: "application/pdf",
        sizeBytes: 1000,
        storageKey: `stub:${uniqueSuffix()}`,
        description: S(key),
        authorPractitionerId: who.practitionerId,
      },
      select: { id: true },
    });
    put({ key, table: "PatientFile", id: f.id, patientId, ref: { kind: "file", patientId, fileId: f.id, authorPractitionerId: who.practitionerId } });
    return f.id;
  }
  const f1 = await file(author, "file-author");
  await file(author, "fileb-author");
  await file(departed, "file-departed");

  async function summary(who: { practitionerId: string }, key: HcrRecord) {
    const s = await db.patientClinicalSummary.create({
      data: { tenantId, patientId, authorPractitionerId: who.practitionerId, notes: S(key), diagnosisTitle: S(key), diagnosisNote: S(key) },
      select: { id: true },
    });
    put({ key, table: "PatientClinicalSummary", id: s.id, patientId, ref: { kind: "summary", patientId, authorPractitionerId: who.practitionerId } });
  }
  await summary(author, "summary-author");
  await summary(departed, "summary-departed");

  // ── Caso, turnos con texto y ejercicio compartido ───────────────────────────────────────────────────────────────
  const cc = await db.clinicalCase.create({
    data: { tenantId, authorId: author.practitionerId, patientId, selectedZones: ["knee-lateral-right"], refinements: {}, notes: S("case-author") },
    select: { id: true },
  });
  put({ key: "case-author", table: "ClinicalCase", id: cc.id, patientId, ref: { kind: "case", patientId, authorPractitionerId: author.practitionerId } });

  async function bookingWithText(who: { practitionerId: string }, key: HcrRecord) {
    const b = await db.booking.create({
      data: {
        tenantId,
        patientId,
        practitionerId: who.practitionerId,
        serviceId: t.serviceId,
        scheduledFor: nextSlot(),
        durationMin: 45,
        idempotencyKey: randomUUID(),
        status: "CONFIRMED",
        copagoCents: 0,
        title: S(key),
        description: S(key),
        notes: S(key),
      },
      select: { id: true },
    });
    put({ key, table: "Booking", id: b.id, patientId, ref: { kind: "bookingText", patientId, bookingPractitionerId: who.practitionerId } });
  }
  await bookingWithText(author, "bookingtext-author");
  await bookingWithText(bookingOnly, "bookingtext-bookingonly");

  const exercise = await db.exercise.create({ data: { slug: `hcr-ex-${uniqueSuffix()}`, name: "Puente de glúteo HCR", tenantId }, select: { id: true } });
  const xs = await db.patientExerciseShare.create({
    data: { tenantId, patientId, exerciseId: exercise.id, sets: 3, reps: 10, instructions: S("exshare-author"), sharedByUserId: author.userId },
    select: { id: true },
  });
  put({ key: "exshare-author", table: "PatientExerciseShare", id: xs.id, patientId, ref: { kind: "exerciseShare", patientId, sharedByUserId: author.userId } });

  // ── Planes y sesiones (C-HCR6) ──────────────────────────────────────────────────────────────────────────────────
  async function program(responsable: string | null, notes: string): Promise<string> {
    const p = await db.treatmentProgram.create({
      data: {
        tenantId,
        patientId,
        title: `Plan HCR ${uniqueSuffix()}`, // operativo: no es centinela (D-HCR-5)
        notes,
        totalSessions: 3,
        frequency: 2,
        startDate: new Date("2026-10-05T13:00:00Z"),
        discipline: "KINESIOLOGY",
        practitionerId: responsable,
        serviceId: responsable ? t.serviceId : null,
        pricingMode: responsable ? "PER_SESSION" : undefined,
        pricePerSessionCents: responsable ? 500_000 : undefined,
      },
      select: { id: true },
    });
    return p.id;
  }
  const progP = await program(author.practitionerId, S("plannotes-author"));
  const progL = await program(null, S("plannotes-assigned"));
  const progD = await program(departed.practitionerId, S("plannotes-departed"));
  const planRef = (programId: string, sessionAuthor?: string): ClinicalRecordRef => ({
    kind: "planClinical",
    patientId,
    programId,
    sessionAuthorPractitionerId: sessionAuthor ?? null,
  });
  put({ key: "plannotes-author", table: "TreatmentProgram", id: progP, patientId, ref: planRef(progP) });
  put({ key: "plannotes-assigned", table: "TreatmentProgram", id: progL, patientId, ref: planRef(progL) });
  put({ key: "plannotes-departed", table: "TreatmentProgram", id: progD, patientId, ref: planRef(progD) });

  const at = (i: number) => new Date(Date.parse("2026-10-05T13:00:00Z") + i * 86_400_000);
  async function session(
    index: number,
    who: { userId: string; practitionerId: string },
    key: HcrRecord,
    confirmedBy?: { userId: string; practitionerId: string }
  ): Promise<string> {
    const s = await db.session.create({
      data: {
        programId: progP,
        practitionerId: who.practitionerId,
        index,
        scheduledFor: at(index),
        completedAt: at(index),
        notes: S(key),
        rpe: 5,
        paInPre: 6,
        paInPost: 3,
        clinicalAuthorPractitionerId: who.practitionerId,
        clinicalAuthorUserId: who.userId,
        clinicalAuthoredAt: at(index),
        ...(confirmedBy
          ? { clinicalConfirmedAt: new Date(), clinicalConfirmedByUserId: confirmedBy.userId, clinicalConfirmedByPractitionerId: confirmedBy.practitionerId }
          : {}),
      },
      select: { id: true },
    });
    put({ key, table: "Session", id: s.id, patientId, ref: planRef(progP, who.practitionerId) });
    return s.id;
  }
  const s1 = await session(1, author, "session-author");
  const s2 = await session(2, substitute, "sessionpending-substitute");
  const s3 = await session(3, substitute, "sessionconfirmed-substitute", author);
  const sx = await db.sessionExercise.create({
    data: { sessionId: s1, exerciseId: exercise.id, order: 1, sets: 3, reps: 10, status: "DONE", notes: S("exnote-author") },
    select: { id: true },
  });
  put({ key: "exnote-author", table: "SessionExercise", id: sx.id, patientId, ref: planRef(progP, author.practitionerId) });
  const eva = await db.evaScore.create({ data: { patientId, sessionId: s1, value: 6, source: "pre", note: S("eva-author") }, select: { id: true } });
  put({ key: "eva-author", table: "EvaScore", id: eva.id, patientId, ref: planRef(progP, author.practitionerId) });

  // ── Grants (C-HCR5..7). `MANUAL` exige quién; CUSTODY va con CUSTODY_TRANSFER (lo da el Titular). ────────────────
  const grant = (data: {
    scope: "AUTHOR" | "NOTE" | "FILE" | "PLAN" | "CUSTODY";
    author: string;
    grantee: string;
    noteId?: string;
    fileId?: string;
    programId?: string;
  }) =>
    db.clinicalAccessGrant.create({
      data: {
        tenantId,
        patientId,
        scope: data.scope,
        authorPractitionerId: data.author,
        granteePractitionerId: data.grantee,
        noteId: data.noteId ?? null,
        fileId: data.fileId ?? null,
        programId: data.programId ?? null,
        source: data.scope === "CUSTODY" ? "CUSTODY_TRANSFER" : "MANUAL",
        createdByUserId: data.scope === "CUSTODY" ? owner.userId : author.userId,
      },
      select: { id: true },
    });
  await grant({ scope: "NOTE", author: author.practitionerId, grantee: recordGrantee.practitionerId, noteId: r1 });
  await grant({ scope: "FILE", author: author.practitionerId, grantee: recordGrantee.practitionerId, fileId: f1 });
  await grant({ scope: "AUTHOR", author: author.practitionerId, grantee: shortcut.practitionerId });
  await grant({ scope: "PLAN", author: author.practitionerId, grantee: planTeam.practitionerId, programId: progP });
  await grant({ scope: "CUSTODY", author: departed.practitionerId, grantee: custodian.practitionerId });

  // ── Turno de `bookingOnly` (solo turno: datos `full` con la ampliación por turno, cero HC) ───────────────────────
  // (ya creado arriba con su propio texto: «bookingtext-bookingonly»).

  const actors: Record<HcrActor, HcrPerson> = {
    author,
    recordGrantee,
    shortcut,
    bookingOnly,
    assigned,
    owner,
    coOwner,
    ownerNoAgenda: { userId: ownerNoAgenda.userId, practitionerId: null },
    sharedView,
    secretary: { userId: secretary.userId, practitionerId: null },
    billing: { userId: billing.userId, practitionerId: null },
    support: { userId: supportUserId, practitionerId: null },
    custodian,
    planTeam,
    substitute,
  };

  const setSharedView = (on: boolean) => db.tenant.update({ where: { id: tenantId }, data: { sharedPatientView: on } });

  return {
    tenant: t,
    tenantId,
    patientId,
    otherPatientId,
    actors,
    departed,
    programs: { p: progP, legacy: progL, departed: progD },
    sessions: { s1, s2, s3 },
    records,
    supportSessionId: supportSession.id,
    pid(a) {
      const p = actors[a].practitionerId;
      if (!p) throw new Error(`[hcr-matrix] ${a} no atiende: no tiene profesional`);
      return p;
    },
    async asActor(a) {
      const jar = cookies();
      if (a === "support") {
        asUser(supportUserId);
        jar.set(SUPPORT_COOKIE, makeSupportCookieValue(supportSession.id, supportUserId));
      } else {
        jar.delete(SUPPORT_COOKIE);
        asUser(actors[a].userId);
      }
      await setSharedView(a === "sharedView");
    },
    async withSharedView(on, fn) {
      await setSharedView(on);
      try {
        return await fn();
      } finally {
        await setSharedView(false);
      }
    },
    async cleanup() {
      cookies().delete(SUPPORT_COOKIE);
      // FK RESTRICT de SupportSession → Tenant/UserProfile: primero la sesión de soporte y su rastro en Plataforma.
      await db.supportSession.deleteMany({ where: { tenantId } });
      await db.$transaction([
        db.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        db.$executeRaw`DELETE FROM "PlatformAuditEvent" WHERE "tenantId" = ${tenantId}`,
      ]);
      await t.cleanup();
      await db.userProfile.deleteMany({ where: { id: supportUserId } });
    },
  };
}

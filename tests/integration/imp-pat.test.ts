/**
 * BC1 W2 · IMP-PAT — la ficha del paciente después de M30 (`bc_import_pacientes`).
 *
 * Contratos (literales de `wip-20/bc-design-imp.md`):
 *  - C-IMP1: «Toda consulta por DNI usa `patient_dni_norm(...)`. Un P2002 de cualquiera de los dos índices de DNI → «Ya
 *    existe un paciente con ese DNI en este consultorio.»» (enmendado por BC4/M35: sin «(puede estar en Archivados)»).
 *  - C-IMP7: «Asignar a…» masivo desde Pacientes: ≤ 200 ids, `tenant.sensitive`, `patient.reassign` por paciente. La
 *    auto-asignación al primer turno vale solo para importados en «Consultorio común»; una reasignación la apaga
 *    (trigger `Patient_import_guard`).
 *  - C-IMP8: teléfono/email repetidos entre pacientes del mismo consultorio se permiten (familias).
 *
 *   [IMP-PAT1] P2002 del único NORMALIZADO (`patient_dni_norm(documentId)`) y del crudo → el copy de C-IMP1, sin escribir
 *               (desde BC4 M35 el crudo es parcial de vivos: el DNI de un archivado ya no choca).
 *   [IMP-PAT2] el DNI se GUARDA normalizado (alta y edición), igual que `patient_dni_norm` en la base.
 *   [IMP-PAT3] contacto repetido entre fichas (C-IMP8): alta y edición pasan (green desde M30: guarda de regresión).
 *   [IMP-PAT4] sexo y «Otros teléfonos / emails» (≤ 5, normalizados) en el alta y en la edición full y admin.
 *   [IMP-PAT5] `bulkAssignPatients`: quién, topes, todo-o-nada, trigger y audit por paciente.
 *   [IMP-PAT6] el export del consultorio lleva las columnas nuevas de M30.
 *
 * Símbolos reales contra la DB; solo se mockea la sesión de Supabase (integration-setup). Tres roles:
 * `npm run test:integration -- imp-pat` (kinesoft_app, RLS), `:owner` (BYPASSRLS = prod) y `:service`.
 * Datos 100% sintéticos (nunca `.docs/*.csv`).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { cookies } from "next/headers";
import { assignPatientToPractitioner, createPatient, getPatientCore, updatePatient } from "@/lib/patients";
import { SUPPORT_COOKIE, makeSupportCookieValue } from "@/lib/support-session-internal";
import { bulkAssignPatients } from "@/lib/patients-bulk-assign";
import { normalizePatientDocumentId } from "@/lib/validation";
import { normalizeDocumentId } from "@/lib/public-booking-types";
import { patientDniNorm } from "@/lib/patient-import/classify";
import { EXPORT_FIELDS, EXPORT_ENTITIES, type ExportEntity } from "@/lib/tenant-export-logic";
import { tenantExportChunks } from "@/lib/tenant-export-internal";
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
const DNI_COPY = "Ya existe un paciente con ese DNI en este consultorio."; // BC4 (M35): C-IMP1 enmendado

/** DNI sintético de 8 dígitos, distinto en cada llamada (no choca entre tests del mismo consultorio). */
let dniSeq = 10_000_000 + Math.floor(Math.random() * 80_000_000);
const dni = () => String(++dniSeq);
const dotted = (d: string) => `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;

describe.skipIf(!RUN)("[IMP-PAT] ficha del paciente con M30", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let kine: { userId: string; practitionerId: string };
  let disabledKine: { userId: string; practitionerId: string };
  let sec: { userId: string };
  let batchId: string;

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    B = await createEphemeralTenant(db);
    kine = await addPractitioner(db, A, "PRACTITIONER");
    disabledKine = await addPractitioner(db, A, "PRACTITIONER");
    await db.membership.update({
      where: { userId_tenantId: { userId: disabledKine.userId, tenantId: A.tenantId } },
      data: { disabledAt: new Date() },
    });
    // Secretaria CON «Configuración»: el corte de staff (T3, C-AS1) le saca `tenant.sensitive` igual.
    sec = await addStaff(db, A, "ASSISTANT", { grantSettings: true });
    // Lote COMMITTED sintético (sin profesional: RESTRICT hacia Practitioner no frena la limpieza del consultorio).
    batchId = `imppat-b-${uniqueSuffix()}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "PatientImportBatch" (id, "tenantId", status, source, "fileKind", "fileName", "fileSha256", "rowCount",
         "assignPractitionerId", "createdById", "updatedAt", "purgeAfter")
       VALUES ($1, $2, 'COMMITTED', 'drapp', 'csv', NULL, $3, 1, NULL, $4, now() AT TIME ZONE 'UTC',
         (now() AT TIME ZONE 'UTC') + interval '7 days')`,
      batchId,
      A.tenantId,
      "0".repeat(64),
      A.userId
    );
  });

  afterAll(async () => {
    // deleteTenantDeep borra los pacientes antes que el consultorio (cuyo CASCADE se lleva el lote).
    await A?.cleanup();
    await B?.cleanup();
    await db?.$disconnect();
  });

  /** Importado en «Consultorio común» esperando su primer turno (lo que deja el commit del import). */
  const importedCommon = () =>
    db.patient
      .create({
        data: {
          tenantId: A.tenantId,
          firstName: "Importado",
          lastName: `Común ${uniqueSuffix()}`,
          documentId: dni(),
          assignedPractitionerId: null,
          importBatchId: batchId,
          externalSource: "drapp",
          externalId: `ext-${uniqueSuffix()}`,
          autoAssignOnFirstBooking: true,
        },
        select: { id: true },
      })
      .then((p) => p.id);

  const reassignAudits = (patientId: string) =>
    db.auditEvent.findMany({
      where: { tenantId: A.tenantId, action: "patient.reassign", entityId: patientId },
      select: { actorId: true, payload: true },
      orderBy: { createdAt: "asc" },
    });

  // ── [IMP-PAT1] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-PAT1] alta con un DNI que choca en el único NORMALIZADO (ficha vieja con puntos) → copy de C-IMP1, sin escribir", async () => {
    const d = dni();
    // Ficha de antes de BC1 con el DNI crudo con puntos: el único crudo NO choca con «d»; el normalizado sí.
    await addPatient(db, A, { documentId: dotted(d) });
    asUser(A.userId);
    const r = await createPatient({ firstName: "Ana", lastName: "Choque", documentId: d });
    expect(r).toEqual({ ok: false, error: DNI_COPY, fieldErrors: { documentId: ["DNI ya registrado"] } });
    expect(await db.patient.count({ where: { tenantId: A.tenantId, lastName: "Choque" } })).toBe(0);
  });

  it("[IMP-PAT1] alta con el DNI de un ARCHIVADO entra (BC4 M35: el crudo es parcial) y edición hacia un DNI ocupado → copy", async () => {
    const d = dni();
    const archived = await addPatient(db, A, { documentId: d });
    await db.patient.update({ where: { id: archived }, data: { archivedAt: new Date() } });
    asUser(A.userId);
    // «12.345.678» se guarda «12345678». Hasta BC4 el único CRUDO total lo frenaba aunque la otra estuviera archivada
    // (D-IMP-5); desde M35 (ARC-MIG) el crudo es PARCIAL de vivos, como el normalizado: un archivado libera el DNI.
    const r = await createPatient({ firstName: "Ana", lastName: "Archivada", documentId: dotted(d) });
    expect(r.ok).toBe(true);
    expect(await db.patient.count({ where: { tenantId: A.tenantId, lastName: "Archivada" } })).toBe(1);

    const d2 = dni();
    await addPatient(db, A, { documentId: dotted(d2) });
    const other = await addPatient(db, A, { documentId: dni() });
    const before = await db.patient.findUniqueOrThrow({ where: { id: other }, select: { documentId: true, updatedAt: true } });
    const u = await updatePatient({ id: other, documentId: d2 });
    expect(u).toEqual({ ok: false, error: DNI_COPY, fieldErrors: { documentId: ["DNI ya registrado"] } });
    expect(await db.patient.findUniqueOrThrow({ where: { id: other }, select: { documentId: true, updatedAt: true } })).toEqual(before);
  });

  // ── [IMP-PAT2] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-PAT2] la normalización de la app es la misma que patient_dni_norm de la base", async () => {
    const samples = ["30.123.456", " 30123456 ", "aa-123.456", "Ñ12 34-5x", "20-30123456-7", "---", "ab/cd", "007"];
    for (const s of samples) {
      const [{ v }] = await db.$queryRaw<{ v: string | null }[]>`SELECT patient_dni_norm(${s}) AS v`;
      const app = normalizePatientDocumentId(s);
      expect(app || null, s).toBe(v);
      // Y la misma que usan el turnero y el import (una sola forma en todo el repo).
      expect(app, s).toBe(normalizeDocumentId(s));
      expect(app || null, s).toBe(patientDniNorm(s));
    }
  });

  it("[IMP-PAT2] alta y edición GUARDAN el DNI normalizado; uno que normalizado queda corto se rechaza", async () => {
    asUser(A.userId);
    const d = dni();
    const c = await createPatient({ firstName: "Nora", lastName: `Norm ${uniqueSuffix()}`, documentId: ` ${dotted(d)} ` });
    if (!c.ok) throw new Error(c.error);
    expect((await db.patient.findUniqueOrThrow({ where: { id: c.data.id } })).documentId).toBe(d);

    const u = await updatePatient({ id: c.data.id, documentId: "pa-12.34x" });
    if (!u.ok) throw new Error(u.error);
    expect((await db.patient.findUniqueOrThrow({ where: { id: c.data.id } })).documentId).toBe("PA1234X");

    const short = await createPatient({ firstName: "Nora", lastName: "Corta", documentId: "1.2.3" });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.fieldErrors?.documentId).toBeTruthy();
    expect(await db.patient.count({ where: { tenantId: A.tenantId, lastName: "Corta" } })).toBe(0);
    // `""` sigue siendo «no tocar» en la edición; solo símbolos ya no: normalizado queda vacío → rechazo, no se borra.
    const keep = await updatePatient({ id: c.data.id, documentId: "", firstName: "Nora" });
    expect(keep).toMatchObject({ ok: true });
    const sym = await updatePatient({ id: c.data.id, documentId: "...." });
    expect(sym.ok).toBe(false);
    expect((await db.patient.findUniqueOrThrow({ where: { id: c.data.id } })).documentId).toBe("PA1234X");
  });

  it("[IMP-PAT2] REV-W2: editar otro campo de una ficha vieja con DNI con puntos no lo reescribe (archivado con el crudo al lado)", async () => {
    asUser(A.userId);
    const d = dni();
    const sfx = uniqueSuffix();
    // El par que `pre.M30` obliga a dejar con uno archivado: viva «30.123.456», archivada «30123456» (crudos distintos).
    const live = await db.patient.create({
      data: { tenantId: A.tenantId, firstName: "Vieja", lastName: `Puntos ${sfx}`, documentId: dotted(d) },
    });
    await db.patient.create({
      data: { tenantId: A.tenantId, firstName: "Vieja", lastName: `Archivada ${sfx}`, documentId: d, archivedAt: new Date() },
    });
    // El drawer reenvía el DNI de la ficha (normalizado por el zod): antes chocaba con el único crudo del archivado.
    const u = await updatePatient({ id: live.id, documentId: dotted(d), phone: "+5491122334455" });
    expect(u).toMatchObject({ ok: true });
    const after = await db.patient.findUniqueOrThrow({ where: { id: live.id } });
    expect(after.documentId).toBe(dotted(d));
    expect(after.phone).toBe("+5491122334455");
  });

  // ── [IMP-PAT3] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-PAT3] dos fichas con el mismo teléfono y email (familia) se crean y se editan sin choque", async () => {
    asUser(A.userId);
    // GA WA2 · TEL-S1: en E.164, que es como se guarda (C-TEL-2); antes «11xxxxxxxx» quedaba crudo.
    const phone = `+54911${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    const email = `familia-${uniqueSuffix()}@test.local`;
    const a = await createPatient({ firstName: "Madre", lastName: "Familia", documentId: dni(), phone, email });
    const b = await createPatient({ firstName: "Hijo", lastName: "Familia", documentId: dni(), phone, email });
    expect(a.ok && b.ok).toBe(true);
    const c = await createPatient({ firstName: "Hija", lastName: "Familia", documentId: dni() });
    if (!c.ok) throw new Error(c.error);
    const u = await updatePatient({ id: c.data.id, phone, email: email.toUpperCase() });
    expect(u.ok).toBe(true);
    expect(await db.patient.count({ where: { tenantId: A.tenantId, phone, email } })).toBe(3);
  });

  // ── [IMP-PAT4] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-PAT4] alta con sexo y otros contactos normalizados (E.164, minúsculas, sin repetidos ni vacíos)", async () => {
    asUser(A.userId);
    const c = await createPatient({
      firstName: "Sara",
      lastName: `Sexo ${uniqueSuffix()}`,
      documentId: dni(),
      sex: "FEMALE",
      // GA WA2 · TEL-S1 (C-TEL-2): el fijo va con área («011 4321-5678»); sin área («4321-5678») ahora es rechazo.
      otherPhones: ["+54 9 11 2345-6789", "", "011 15 2345-6789", "011 4321-5678"],
      otherEmails: [" Sara@Mail.COM ", "sara@mail.com", "otra@mail.com"],
    });
    if (!c.ok) throw new Error(c.error);
    const p = await db.patient.findUniqueOrThrow({ where: { id: c.data.id } });
    expect(p.sex).toBe("FEMALE");
    // El celular repetido en dos formatos queda una vez; el fijo también en E.164 (sin el 9) desde GA WA2 · TEL-S1.
    expect(p.otherPhones).toEqual(["+5491123456789", "+541143215678"]);
    expect(p.otherEmails).toEqual(["sara@mail.com", "otra@mail.com"]);
  });

  it("[IMP-PAT4] topes y valores inválidos → rechazo sin escribir", async () => {
    asUser(A.userId);
    const base = { firstName: "Tope", lastName: `Rechazo ${uniqueSuffix()}`, documentId: dni() };
    const six = ["1122223333", "1122223334", "1122223335", "1122223336", "1122223337", "1122223338"];
    for (const extra of [
      { otherPhones: six },
      { otherEmails: six.map((n) => `${n}@x.com`) },
      { otherEmails: ["no-es-email"] },
      { otherPhones: ["12"] },
      { sex: "OTRO" },
    ]) {
      const r = await createPatient({ ...base, ...(extra as object) } as Parameters<typeof createPatient>[0]);
      expect(r.ok, JSON.stringify(extra)).toBe(false);
    }
    expect(await db.patient.count({ where: { tenantId: A.tenantId, lastName: base.lastName } })).toBe(0);
  });

  it("[IMP-PAT4] edición full (profesional a cargo) y admin (Secretaria): sexo y otros contactos; vaciar con null / []", async () => {
    const id = await addPatient(db, A, { assignedPractitionerId: kine.practitionerId, notes: "Notas del kine" });

    asUser(kine.userId);
    const full = await updatePatient({
      id,
      sex: "MALE",
      otherPhones: ["+549 11 5555 4444"],
      otherEmails: ["KINE@X.COM"],
    });
    if (!full.ok) throw new Error(full.error);
    let p = await db.patient.findUniqueOrThrow({ where: { id } });
    expect([p.sex, p.otherPhones, p.otherEmails]).toEqual(["MALE", ["+5491155554444"], ["kine@x.com"]]);

    asUser(sec.userId);
    const admin = await updatePatient({
      id,
      sex: "UNDISCLOSED",
      otherPhones: ["11 5555 4444", "11 6666 7777"],
      otherEmails: [],
      expectedUpdatedAt: full.data.updatedAt,
    });
    if (!admin.ok) throw new Error(admin.error);
    p = await db.patient.findUniqueOrThrow({ where: { id } });
    expect([p.sex, p.otherPhones, p.otherEmails, p.notes]).toEqual([
      "UNDISCLOSED",
      ["+5491155554444", "+5491166667777"],
      [],
      "Notas del kine",
    ]);

    // Vaciar: `""` / null en el sexo, null en las listas. Sin la clave = no tocar.
    const clear = await updatePatient({ id, sex: "", otherPhones: null });
    if (!clear.ok) throw new Error(clear.error);
    p = await db.patient.findUniqueOrThrow({ where: { id } });
    expect([p.sex, p.otherPhones, p.otherEmails]).toEqual([null, [], []]);

    // La Secretaria sigue sin poder escribir lo clínico aunque venga con los campos nuevos.
    const clinical = await updatePatient({ id, sex: "MALE", notes: "x" });
    expect(clinical.ok).toBe(false);
    expect((await db.patient.findUniqueOrThrow({ where: { id } })).sex).toBeNull();
  });

  // REV-W2 → IMP-UI4: la proyección `admin` de `getPatientCore` tiene `select` explícito y no traía los campos de M30. Sin
  // ellos «Editar datos» de la Secretaria arranca sin sexo ni otros contactos y no puede mostrarlos ni corregirlos.
  it("[IMP-PAT4] REV-W2: la ficha `admin` (Secretaria) trae sexo y otros contactos; la `full` también", async () => {
    const id = await addPatient(db, A, { assignedPractitionerId: kine.practitionerId });
    await db.patient.update({
      where: { id },
      data: { sex: "FEMALE", otherPhones: ["+5491177778888"], otherEmails: ["otra@x.com"] },
    });
    asUser(sec.userId);
    const admin = await getPatientCore(id);
    expect(admin?.access).toBe("admin");
    expect(admin).toMatchObject({ sex: "FEMALE", otherPhones: ["+5491177778888"], otherEmails: ["otra@x.com"] });
    asUser(kine.userId);
    const full = await getPatientCore(id);
    expect(full?.access).toBe("full");
    expect(full).toMatchObject({ sex: "FEMALE", otherPhones: ["+5491177778888"], otherEmails: ["otra@x.com"] });
  });

  // ── [IMP-PAT5]─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-PAT5] sin `tenant.sensitive` (Profesional, Secretaria con «Configuración») → rechazo sin escribir", async () => {
    const id = await addPatient(db, A, { assignedPractitionerId: A.practitionerId });
    for (const who of [kine.userId, sec.userId]) {
      asUser(who);
      const r = await bulkAssignPatients({ ids: [id], practitionerId: kine.practitionerId });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/^Solo el titular/);
    }
    expect((await db.patient.findUniqueOrThrow({ where: { id } })).assignedPractitionerId).toBe(A.practitionerId);
    expect(await reassignAudits(id)).toEqual([]);
  });

  // REV-W2-5 (W3, IMP-UI4): el soporte de Plataforma no tenía caso propio. Hoy lo frena `memberCapabilitiesForActor` (el
  // soporte no recibe `tenant.sensitive`) y, si eso cambiara, `withReadOnlyResult` (sesión de soporte = solo lectura).
  // Se fija el efecto observable (nada escrito ni auditado) sin atar el copy a cuál de las dos barreras lo frenó.
  it("[IMP-PAT5] REV-W2-5: soporte de Plataforma dentro del consultorio → rechazo sin escribir ni auditar", async () => {
    const id = await addPatient(db, A, { assignedPractitionerId: A.practitionerId });
    const superadmin = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({
      data: { id: superadmin, email: `${superadmin}@test.local`, fullName: "Soporte", isPlatformAdmin: true },
    });
    const session = await db.supportSession.create({
      data: { tenantId: A.tenantId, superadminId: superadmin, reason: "Ayuda con la asignación de pacientes" },
    });
    try {
      asUser(superadmin);
      cookies().set(SUPPORT_COOKIE, makeSupportCookieValue(session.id, superadmin));
      for (const practitionerId of [kine.practitionerId, null]) {
        const r = await bulkAssignPatients({ ids: [id], practitionerId });
        expect(r.ok, String(practitionerId)).toBe(false);
        if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
      }
    } finally {
      cookies().delete(SUPPORT_COOKIE);
      await db.supportSession.deleteMany({ where: { superadminId: superadmin } });
      await db.userProfile.deleteMany({ where: { id: superadmin } });
    }
    expect((await db.patient.findUniqueOrThrow({ where: { id } })).assignedPractitionerId).toBe(A.practitionerId);
    expect(await reassignAudits(id)).toEqual([]);
  });

  it("[IMP-PAT5] topes y todo-o-nada: > 200 ids, un id de otro consultorio o un profesional deshabilitado → nada cambia", async () => {
    asUser(A.userId);
    const mine = await addPatient(db, A, { assignedPractitionerId: A.practitionerId });
    const foreign = await addPatient(db, B, {});
    const tooMany = Array.from({ length: 201 }, (_, i) => `x${i}`);
    for (const input of [
      { ids: tooMany, practitionerId: kine.practitionerId },
      { ids: [], practitionerId: kine.practitionerId },
      { ids: [mine, foreign], practitionerId: kine.practitionerId },
      { ids: [mine], practitionerId: disabledKine.practitionerId },
      { ids: [mine], practitionerId: B.practitionerId },
      { ids: [mine], practitionerId: kine.practitionerId, extra: 1 },
    ]) {
      const r = await bulkAssignPatients(input as Parameters<typeof bulkAssignPatients>[0]);
      expect(r.ok, JSON.stringify(input).slice(0, 80)).toBe(false);
    }
    expect((await db.patient.findUniqueOrThrow({ where: { id: mine } })).assignedPractitionerId).toBe(A.practitionerId);
    expect((await db.patient.findUniqueOrThrow({ where: { id: foreign } })).assignedPractitionerId).toBe(B.practitionerId);
    expect(await reassignAudits(mine)).toEqual([]);
  });

  it("[IMP-PAT5] el Titular asigna en lote: cambia los distintos, apaga la auto-asignación y audita uno por paciente", async () => {
    asUser(A.userId);
    const owned = await addPatient(db, A, { assignedPractitionerId: A.practitionerId });
    const common = await addPatient(db, A, { assignedPractitionerId: null }); // común de CF2 (sin flag)
    const imported = await importedCommon();
    const already = await addPatient(db, A, { assignedPractitionerId: kine.practitionerId });

    const r = await bulkAssignPatients({ ids: [owned, common, imported, already, owned], practitionerId: kine.practitionerId });
    expect(r).toEqual({ ok: true, data: { updated: 3 } });
    const rows = await db.patient.findMany({
      where: { id: { in: [owned, common, imported, already] } },
      select: { id: true, assignedPractitionerId: true, autoAssignOnFirstBooking: true },
    });
    for (const row of rows) expect(row).toMatchObject({ assignedPractitionerId: kine.practitionerId, autoAssignOnFirstBooking: false });

    expect(await reassignAudits(owned)).toEqual([{ actorId: A.userId, payload: { from: A.practitionerId, to: kine.practitionerId, bulk: true } }]);
    expect(await reassignAudits(common)).toEqual([{ actorId: A.userId, payload: { from: null, to: kine.practitionerId, bulk: true } }]);
    expect(await reassignAudits(imported)).toHaveLength(1);
    // Ya estaba con ese profesional: ni escritura ni audit.
    expect(await reassignAudits(already)).toEqual([]);

    // Repetir el mismo pedido es un no-op.
    expect(await bulkAssignPatients({ ids: [owned, common], practitionerId: kine.practitionerId })).toEqual({ ok: true, data: { updated: 0 } });
    expect(await reassignAudits(owned)).toHaveLength(1);
  });

  it("[IMP-PAT5] «Consultorio común» explícito: un importado que esperaba su primer turno deja de auto-asignarse", async () => {
    asUser(A.userId);
    const imported = await importedCommon();
    const owned = await addPatient(db, A, { assignedPractitionerId: kine.practitionerId });
    const r = await bulkAssignPatients({ ids: [imported, owned], practitionerId: null });
    expect(r).toEqual({ ok: true, data: { updated: 2 } });
    const rows = await db.patient.findMany({
      where: { id: { in: [imported, owned] } },
      select: { assignedPractitionerId: true, autoAssignOnFirstBooking: true },
    });
    for (const row of rows) expect(row).toEqual({ assignedPractitionerId: null, autoAssignOnFirstBooking: false });
    expect(await reassignAudits(imported)).toEqual([
      { actorId: A.userId, payload: { from: null, to: null, bulk: true, autoAssignOff: true } },
    ]);
    expect(await reassignAudits(owned)).toEqual([{ actorId: A.userId, payload: { from: kine.practitionerId, to: null, bulk: true } }]);
  });

  it("[ZA-6] reasignar UNO a «Consultorio común» desde la ficha apaga la auto-asignación igual que «Asignar a…» en lote (C-IMP7)", async () => {
    asUser(A.userId);
    const imported = await importedCommon();
    const r = await assignPatientToPractitioner({ patientId: imported, practitionerId: null });
    expect(r).toMatchObject({ ok: true });
    expect(
      await db.patient.findUniqueOrThrow({ where: { id: imported }, select: { assignedPractitionerId: true, autoAssignOnFirstBooking: true } }),
    ).toEqual({ assignedPractitionerId: null, autoAssignOnFirstBooking: false });
    // Reasignar a un profesional ya la apagaba (trigger de M30); sigue igual.
    const other = await importedCommon();
    expect(await assignPatientToPractitioner({ patientId: other, practitionerId: kine.practitionerId })).toMatchObject({ ok: true });
    expect(
      await db.patient.findUniqueOrThrow({ where: { id: other }, select: { assignedPractitionerId: true, autoAssignOnFirstBooking: true } }),
    ).toEqual({ assignedPractitionerId: kine.practitionerId, autoAssignOnFirstBooking: false });
  });

  // ── [IMP-PAT6] ─────────────────────────────────────────────────────────────────────────────────────────────────

  it("[IMP-PAT6] el export del consultorio lleva sexo, otros contactos, lote, origen externo, auto-asignación y motivo de archivo", async () => {
    const NEW_COLUMNS = [
      "sex",
      "otherPhones",
      "otherEmails",
      "importBatchId",
      "externalSource",
      "externalId",
      "autoAssignOnFirstBooking",
      "archivedReason",
    ];
    expect(EXPORT_FIELDS.patients).toEqual(expect.arrayContaining(NEW_COLUMNS));

    const imported = await importedCommon();
    await db.patient.update({
      where: { id: imported },
      data: { sex: "X", otherPhones: ["+5491100001111"], otherEmails: ["exp@x.com"] },
    });
    const counts = Object.fromEntries(EXPORT_ENTITIES.map((e) => [e, 0])) as Record<ExportEntity, number>;
    let text = "";
    const tenant = { id: A.tenantId, slug: A.slug, name: "A" };
    for await (const chunk of tenantExportChunks({ tenant, now: new Date(), counts })) text += chunk;
    const row = (JSON.parse(text).data.patients as Record<string, unknown>[]).find((p) => p.id === imported);
    expect(row).toMatchObject({
      sex: "X",
      otherPhones: ["+5491100001111"],
      otherEmails: ["exp@x.com"],
      importBatchId: batchId,
      externalSource: "drapp",
      autoAssignOnFirstBooking: true,
      archivedReason: null,
    });
    expect(typeof row!.externalId).toBe("string");
  });
});

/**
 * CF6d · QF-PAT (C-QF-NOTE2/3/4/6, ADR-055) · «Nota del consultorio» del perfil (`Patient.officeNote`).
 *
 * Decisiones de Martin (18-nov, literal): nota INTERNA y NO clínica que se ve SOLO en el perfil; la ve y la edita todo el
 * que abre el perfil (niveles full, admin y basic; Secretaria incluida); una sesión de soporte la ve pero no la edita;
 * cada edición deja «Editada por <nombre> · dd/mm» (último editor); el audit nunca lleva el texto.
 *
 *  - [CF6D-PAT1] `setPatientOfficeNote`: gate en los tres niveles (y Facturación, `admin` SIN `patients.editAdmin`),
 *    soporte en solo lectura con su copy, otro consultorio afuera, CAS por sello (no por `updatedAt`), mismo texto sin
 *    escribir, borrar conserva el sello, normalización y tope, rate limit, audit sin texto (centinela).
 *  - [CF6D-PAT2] proyecciones: `officeNoteView` en las ramas admin, basic y full (`null` sin sello), nombre del editor
 *    por su membresía EN ESTE consultorio, y el export completo con las 3 columnas.
 *
 * Símbolos reales (`getPatientCore`, `setPatientOfficeNote`, `tenantExportChunks`) contra el Docker; solo la sesión es
 * mock (integration-setup). Corre en los 3 roles (`test:integration`, `:owner`, `:service`).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { getPatientCore } from "@/lib/patients";
import { setPatientOfficeNote } from "@/lib/patient-office-note";
import { OFFICE_NOTE_COPY } from "@/lib/patient-office-note-logic";
import { displayUserName } from "@/lib/display-name";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { SUPPORT_COOKIE, makeSupportCookieValue } from "@/lib/support-session-internal";
import { tenantExportChunks } from "@/lib/tenant-export-internal";
import { EXPORT_ENTITIES, type ExportEntity } from "@/lib/tenant-export-logic";
import type { PatientOfficeNoteView } from "@/lib/patients-types";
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
const SENTINEL = "CENTINELA-NOTA-PAT";

type View = PatientOfficeNoteView | null;
const viewOf = (core: unknown): View => (core as { officeNoteView: View }).officeNoteView;

describe.skipIf(!RUN)("[CF6D-PAT] Nota del consultorio en el perfil", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let X: EphemeralTenant;
  let kineACargo: { userId: string; practitionerId: string };
  let kineBasico: { userId: string; practitionerId: string };
  let secretaria: string;
  let facturacion: string;
  let superadmin: string;
  let supportSessionId: string;

  const row = (id: string) =>
    db.patient.findUniqueOrThrow({
      where: { id },
      select: { officeNote: true, officeNoteUpdatedAt: true, officeNoteUpdatedByUserId: true, updatedAt: true },
    });
  const noteAudits = (patientId: string) =>
    db.auditEvent.findMany({
      where: { tenantId: A.tenantId, entityId: patientId, action: "patient.officeNote.update" },
      orderBy: { createdAt: "asc" },
    });
  const fullNameOf = async (userId: string) =>
    displayUserName((await db.userProfile.findUniqueOrThrow({ where: { id: userId }, select: { fullName: true } })).fullName);
  const newPatient = () => addPatient(db, A, { assignedPractitionerId: kineACargo.practitionerId });
  const asSupport = () => {
    asUser(superadmin);
    cookies().set(SUPPORT_COOKIE, makeSupportCookieValue(supportSessionId, superadmin));
  };

  beforeAll(async () => {
    db = ownerClient();
    // Sin «Consultorio común»: el PRACTITIONER que no tiene al paciente a cargo queda en `basic`.
    A = await createEphemeralTenant(db, { sharedPatientView: false });
    X = await createEphemeralTenant(db);
    kineACargo = await addPractitioner(db, A, "PRACTITIONER");
    kineBasico = await addPractitioner(db, A, "PRACTITIONER");
    secretaria = (await addStaff(db, A, "ASSISTANT")).userId;
    facturacion = (await addStaff(db, A, "BILLING", { grantBilling: true })).userId;
    superadmin = `test-user-${uniqueSuffix()}`;
    await db.userProfile.create({
      data: { id: superadmin, email: `${superadmin}@test.local`, fullName: "Soporte", isPlatformAdmin: true },
    });
    supportSessionId = (
      await db.supportSession.create({ data: { tenantId: A.tenantId, superadminId: superadmin, reason: "Ayuda con un paciente" } })
    ).id;
  });

  afterAll(async () => {
    if (!db) return;
    await db.supportSession.deleteMany({ where: { superadminId: superadmin } });
    await A?.cleanup();
    await X?.cleanup();
    await db.userProfile.deleteMany({ where: { id: superadmin } });
    await db.$disconnect();
  });

  beforeEach(() => {
    __rateLimitInternals.reset();
    cookies().delete(SUPPORT_COOKIE);
  });

  // ── [CF6D-PAT1] ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-PAT1] full, admin (Secretaria y Facturación sin «editAdmin») y basic editan; cada uno queda en el sello; audit sin texto", async () => {
    const p = await newPatient();
    const cases = [
      { who: "Titular", user: A.userId, access: "full" },
      { who: "Secretaria", user: secretaria, access: "admin" },
      { who: "Facturación", user: facturacion, access: "admin" },
      { who: "basic", user: kineBasico.userId, access: "basic" },
    ] as const;
    for (const [i, c] of cases.entries()) {
      asUser(c.user);
      const core = await getPatientCore(p);
      expect(core?.access, c.who).toBe(c.access);
      const before = viewOf(core);
      const text = `${SENTINEL} ${i} de ${c.who}`;
      const r = await setPatientOfficeNote({ patientId: p, note: text, expectedStamp: before?.stamp ?? null });
      expect(r.ok, `${c.who}: ${r.ok ? "" : r.error}`).toBe(true);
      const after = await row(p);
      expect(after.officeNote, c.who).toBe(text);
      expect(after.officeNoteUpdatedByUserId, c.who).toBe(c.user);
      if (r.ok) {
        expect(r.data.officeNoteView).toEqual({
          text,
          stamp: after.officeNoteUpdatedAt!.toISOString(),
          editedAtIso: after.officeNoteUpdatedAt!.toISOString(),
          editedByName: await fullNameOf(c.user),
        });
      }
    }
    const audits = await noteAudits(p);
    expect(audits.map((a) => a.actorId)).toEqual(cases.map((c) => c.user));
    for (const [i, a] of audits.entries()) {
      expect(a.payload).toEqual({ length: [...`${SENTINEL} ${i} de ${cases[i].who}`].length, cleared: false, source: "profile" });
    }
    // El texto no está en NINGÚN audit del consultorio (ni en otro campo ni en otra acción).
    const all = await db.auditEvent.findMany({ where: { tenantId: A.tenantId } });
    expect(JSON.stringify(all)).not.toContain(SENTINEL);
  });

  it("[CF6D-PAT1] soporte VE la nota (nivel admin) y no la edita: copy literal, sin escribir ni auditar", async () => {
    const p = await newPatient();
    asUser(secretaria);
    expect((await setPatientOfficeNote({ patientId: p, note: "Llamar antes de venir", expectedStamp: null })).ok).toBe(true);
    const before = await row(p);

    asSupport();
    const core = await getPatientCore(p);
    expect(core?.access).toBe("admin");
    expect(viewOf(core)?.text).toBe("Llamar antes de venir");
    const r = await setPatientOfficeNote({ patientId: p, note: "Cambio de soporte", expectedStamp: viewOf(core)!.stamp });
    expect(r).toEqual({ ok: false, error: OFFICE_NOTE_COPY.supportReadOnly });
    expect(r).toEqual({ ok: false, error: "Soporte solo puede ver la nota." });
    // Borrar tampoco.
    expect(await setPatientOfficeNote({ patientId: p, note: null, expectedStamp: viewOf(core)!.stamp })).toEqual({
      ok: false,
      error: "Soporte solo puede ver la nota.",
    });
    expect(await row(p)).toEqual(before);
    expect(await noteAudits(p)).toHaveLength(1);
  });

  it("[CF6D-PAT1] un paciente de otro consultorio no se toca (ni con el id exacto)", async () => {
    const p = await newPatient();
    asUser(X.userId);
    const r = await setPatientOfficeNote({ patientId: p, note: "Intruso", expectedStamp: null });
    expect(r.ok).toBe(false);
    expect(await row(p)).toMatchObject({ officeNote: null, officeNoteUpdatedAt: null, officeNoteUpdatedByUserId: null });
    expect(await db.auditEvent.count({ where: { entityId: p } })).toBe(0);
  });

  it("[CF6D-PAT1] CAS sobre el sello: el segundo que guarda con el sello viejo recibe el copy literal y no pisa; los datos del paciente no lo invalidan", async () => {
    const p = await newPatient();
    asUser(secretaria);
    const v0 = viewOf(await getPatientCore(p));
    expect(v0).toBeNull();
    expect((await setPatientOfficeNote({ patientId: p, note: "Primera", expectedStamp: null })).ok).toBe(true);
    const s1 = viewOf(await getPatientCore(p))!.stamp;

    // Dos editores abrieron la nota con el mismo sello.
    asUser(A.userId);
    expect((await setPatientOfficeNote({ patientId: p, note: "Del Titular", expectedStamp: s1 })).ok).toBe(true);
    asUser(secretaria);
    const stale = await setPatientOfficeNote({ patientId: p, note: "De la Secretaria", expectedStamp: s1 });
    expect(stale).toEqual({ ok: false, error: OFFICE_NOTE_COPY.stale });
    expect(stale).toEqual({
      ok: false,
      error: "Alguien cambió la nota mientras la editabas. Recargá para ver la última versión.",
    });
    // «Nunca tuvo nota» (null) contra una ficha que ya tiene: también es viejo.
    expect(await setPatientOfficeNote({ patientId: p, note: "Otra", expectedStamp: null })).toEqual({
      ok: false,
      error: OFFICE_NOTE_COPY.stale,
    });
    expect((await row(p)).officeNote).toBe("Del Titular");

    // Cambiar los DATOS del paciente mueve `updatedAt`, no el sello: la nota abierta se sigue pudiendo guardar.
    const s2 = viewOf(await getPatientCore(p))!.stamp;
    await db.patient.update({ where: { id: p }, data: { phone: "1155550000" } });
    const ok = await setPatientOfficeNote({ patientId: p, note: "Del Titular + Secretaria", expectedStamp: s2 });
    expect(ok.ok).toBe(true);
    // Y guardar la nota sí mueve `updatedAt` (es una edición de la ficha: el deshacer de un import la ve «modificada»).
    const before = await row(p);
    const s3 = viewOf(await getPatientCore(p))!.stamp;
    expect((await setPatientOfficeNote({ patientId: p, note: "Cuarta", expectedStamp: s3 })).ok).toBe(true);
    const after = await row(p);
    expect(+after.updatedAt).toBeGreaterThan(+before.updatedAt);
    expect(+after.officeNoteUpdatedAt!).toBeGreaterThan(+before.officeNoteUpdatedAt!);
  });

  it("[CF6D-PAT1] mismo texto (después de normalizar) = ok sin escribir: el sello sigue siendo del que la escribió", async () => {
    const p = await newPatient();
    asUser(secretaria);
    expect((await setPatientOfficeNote({ patientId: p, note: "Viene con acompañante", expectedStamp: null })).ok).toBe(true);
    const before = await row(p);
    const v = viewOf(await getPatientCore(p))!;
    asUser(A.userId);
    const r = await setPatientOfficeNote({ patientId: p, note: "  Viene con acompañante\r\n", expectedStamp: v.stamp });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.officeNoteView).toEqual({ ...v, editedByName: await fullNameOf(secretaria) });
    expect(await row(p)).toEqual(before);
    expect(await noteAudits(p)).toHaveLength(1);
    // Borrar algo que nunca existió tampoco escribe (no nace un sello «Borrada por» de la nada).
    const q = await newPatient();
    expect(await setPatientOfficeNote({ patientId: q, note: "   ", expectedStamp: null })).toEqual({
      ok: true,
      data: { officeNoteView: null },
    });
    expect(await row(q)).toMatchObject({ officeNote: null, officeNoteUpdatedAt: null, officeNoteUpdatedByUserId: null });
  });

  it("[CF6D-PAT1] borrar la nota conserva el sello de quien la borró («Borrada por…»); audit cleared sin texto", async () => {
    const p = await newPatient();
    asUser(secretaria);
    expect((await setPatientOfficeNote({ patientId: p, note: SENTINEL, expectedStamp: null })).ok).toBe(true);
    asUser(kineBasico.userId);
    const v = viewOf(await getPatientCore(p))!;
    const r = await setPatientOfficeNote({ patientId: p, note: "", expectedStamp: v.stamp });
    expect(r.ok).toBe(true);
    const after = await row(p);
    expect(after).toMatchObject({ officeNote: null, officeNoteUpdatedByUserId: kineBasico.userId });
    expect(after.officeNoteUpdatedAt).not.toBeNull();
    const seen = viewOf(await getPatientCore(p));
    expect(seen).toEqual({
      text: null,
      stamp: after.officeNoteUpdatedAt!.toISOString(),
      editedAtIso: after.officeNoteUpdatedAt!.toISOString(),
      editedByName: await fullNameOf(kineBasico.userId),
    });
    if (r.ok) expect(r.data.officeNoteView).toEqual(seen);
    const audits = await noteAudits(p);
    expect(audits.map((a) => a.payload)).toEqual([
      { length: SENTINEL.length, cleared: false, source: "profile" },
      { length: 0, cleared: true, source: "profile" },
    ]);
    expect(JSON.stringify(audits)).not.toContain(SENTINEL);
  });

  it("[CF6D-PAT1] se guarda normalizada (CRLF, bidi, invisibles, saltos de más) y > 2000 caracteres no se guarda", async () => {
    const p = await newPatient();
    asUser(secretaria);
    const r = await setPatientOfficeNote({
      patientId: p,
      note: "‮Uno\r\n\r\n\r\n\r\nDos​\u0007 ",
      expectedStamp: null,
    });
    expect(r.ok).toBe(true);
    expect((await row(p)).officeNote).toBe("Uno\n\nDos");
    const v = viewOf(await getPatientCore(p))!;
    // 2001 code points después de normalizar (la normalización pasa; el tope de 2000 de M40 no) → copy de «muy larga».
    expect(await setPatientOfficeNote({ patientId: p, note: "x".repeat(2001), expectedStamp: v.stamp })).toEqual({
      ok: false,
      error: OFFICE_NOTE_COPY.tooLong,
    });
    // Más de 4000 unidades crudas (lo corta el zod): el MISMO copy, no «Datos inválidos».
    expect(await setPatientOfficeNote({ patientId: p, note: "😀".repeat(2001), expectedStamp: v.stamp })).toEqual({
      ok: false,
      error: OFFICE_NOTE_COPY.tooLong,
    });
    // 2000 code points (= 4000 unidades UTF-16, el tope crudo del zod) sí: el tope es `char_length`, no `.length`.
    expect((await setPatientOfficeNote({ patientId: p, note: "😀".repeat(2000), expectedStamp: v.stamp })).ok).toBe(true);
    expect([...((await row(p)).officeNote ?? "")]).toHaveLength(2000);
    // Entrada mal formada: zod la corta antes de tocar la base.
    const before = await row(p);
    const s = viewOf(await getPatientCore(p))!.stamp;
    for (const bad of [
      { patientId: p, note: "x", expectedStamp: "ayer" },
      { patientId: "", note: "x", expectedStamp: s },
      { patientId: p, note: 7, expectedStamp: s },
      { patientId: p, note: "x", expectedStamp: s, extra: 1 },
    ]) {
      expect(await setPatientOfficeNote(bad as never), JSON.stringify(bad)).toEqual({ ok: false, error: "Datos inválidos." });
    }
    expect(await row(p)).toEqual(before);
  });

  it("[CF6D-PAT1] rate limit: 30 por minuto por persona y consultorio", async () => {
    const p = await newPatient();
    asUser(secretaria);
    for (let i = 0; i < 30; i++) {
      expect((await setPatientOfficeNote({ patientId: p, note: null, expectedStamp: null })).ok, `llamada ${i + 1}`).toBe(true);
    }
    const r = await setPatientOfficeNote({ patientId: p, note: "Una más", expectedStamp: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/^Demasiados intentos/);
    expect((await row(p)).officeNote).toBeNull();
    // Otra persona del mismo consultorio tiene su propio cupo.
    asUser(A.userId);
    expect((await setPatientOfficeNote({ patientId: p, note: "Del Titular", expectedStamp: null })).ok).toBe(true);
  });

  // ── [CF6D-PAT2] ─────────────────────────────────────────────────────────────────────────────────────────────

  it("[CF6D-PAT2] sin sello: `officeNoteView` null en admin, basic y full", async () => {
    const p = await newPatient();
    for (const [user, access] of [
      [secretaria, "admin"],
      [kineBasico.userId, "basic"],
      [kineACargo.userId, "full"],
      [A.userId, "full"],
    ] as const) {
      asUser(user);
      const core = await getPatientCore(p);
      expect(core?.access).toBe(access);
      expect(core).toHaveProperty("officeNoteView", null);
    }
  });

  it("[CF6D-PAT2] con nota: la MISMA vista en admin, basic y full, con el nombre del último editor", async () => {
    const p = await newPatient();
    asUser(kineACargo.userId);
    expect((await setPatientOfficeNote({ patientId: p, note: "Prefiere turnos a la mañana", expectedStamp: null })).ok).toBe(true);
    const r = await row(p);
    const expected = {
      text: "Prefiere turnos a la mañana",
      stamp: r.officeNoteUpdatedAt!.toISOString(),
      editedAtIso: r.officeNoteUpdatedAt!.toISOString(),
      editedByName: await fullNameOf(kineACargo.userId),
    };
    for (const [user, access] of [
      [secretaria, "admin"],
      [facturacion, "admin"],
      [kineBasico.userId, "basic"],
      [kineACargo.userId, "full"],
      [A.userId, "full"],
    ] as const) {
      asUser(user);
      const core = await getPatientCore(p);
      expect(core?.access).toBe(access);
      expect(viewOf(core), `${access} ${user}`).toEqual(expected);
    }
  });

  it("[CF6D-PAT2] el nombre sale de la membresía EN ESTE consultorio: un id sin membresía acá queda sin nombre", async () => {
    const p = await newPatient();
    const at = new Date("2026-11-18T23:30:00.000Z");
    // El Titular de OTRO consultorio (tiene UserProfile con nombre, pero no membresía en A).
    await db.patient.update({
      where: { id: p },
      data: { officeNote: "Rastro ajeno", officeNoteUpdatedAt: at, officeNoteUpdatedByUserId: X.userId },
    });
    asUser(secretaria);
    expect(viewOf(await getPatientCore(p))).toEqual({
      text: "Rastro ajeno",
      stamp: at.toISOString(),
      editedAtIso: at.toISOString(),
      editedByName: null,
    });
    // Una membresía deshabilitada sigue dando el nombre: el sello es historia.
    await db.membership.update({
      where: { userId_tenantId: { userId: kineBasico.userId, tenantId: A.tenantId } },
      data: { disabledAt: new Date() },
    });
    try {
      await db.patient.update({ where: { id: p }, data: { officeNoteUpdatedByUserId: kineBasico.userId } });
      expect(viewOf(await getPatientCore(p))?.editedByName).toBe(await fullNameOf(kineBasico.userId));
    } finally {
      await db.membership.update({
        where: { userId_tenantId: { userId: kineBasico.userId, tenantId: A.tenantId } },
        data: { disabledAt: null },
      });
    }
  });

  it("[CF6D-ZF1-8] ZB-8 (QF-PAT-D5): un editor SIN nombre firma «Usuario sin nombre», nunca un rol falso («Profesional sin nombre»)", async () => {
    const p = await newPatient();
    const prev = (await db.userProfile.findUniqueOrThrow({ where: { id: secretaria }, select: { fullName: true } })).fullName;
    await db.userProfile.update({ where: { id: secretaria }, data: { fullName: null } });
    try {
      asUser(secretaria);
      const r = await setPatientOfficeNote({ patientId: p, note: "Nota de la Secretaria sin nombre", expectedStamp: null });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.data.officeNoteView?.editedByName).toBe("Usuario sin nombre");
      expect(viewOf(await getPatientCore(p))?.editedByName).toBe("Usuario sin nombre");
    } finally {
      await db.userProfile.update({ where: { id: secretaria }, data: { fullName: prev } });
    }
  });

  it("[CF6D-PAT2] export completo del consultorio: las 3 columnas, con el texto y el sello", async () => {
    const p = await newPatient();
    asUser(secretaria);
    expect((await setPatientOfficeNote({ patientId: p, note: `${SENTINEL} export`, expectedStamp: null })).ok).toBe(true);
    const r = await row(p);
    const counts = Object.fromEntries(EXPORT_ENTITIES.map((e) => [e, 0])) as Record<ExportEntity, number>;
    let text = "";
    for await (const chunk of tenantExportChunks({ tenant: { id: A.tenantId, slug: A.slug, name: "A" }, now: new Date(), counts })) {
      text += chunk;
    }
    const exported = (JSON.parse(text).data.patients as Record<string, unknown>[]).find((x) => x.id === p);
    expect(exported).toMatchObject({
      officeNote: `${SENTINEL} export`,
      officeNoteUpdatedAt: r.officeNoteUpdatedAt!.toISOString(),
      officeNoteUpdatedByUserId: secretaria,
    });
    // El audit del export trae el conteo, nunca la nota.
    expect(JSON.stringify(JSON.parse(text).data.auditEvents)).not.toContain(SENTINEL);
  });
});

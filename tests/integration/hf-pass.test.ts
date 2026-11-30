/**
 * HF-PASS (hotfix post-deploy del 29-nov, M42e) · «Pasaporte (opcional)» en todo lo del paciente, aparte del DNI.
 * Símbolos reales contra Postgres (corre igual en `test:integration` —kinesoft_app con RLS— y `:owner` —BYPASSRLS, prod—);
 * solo se mockea la sesión (integration-setup), cookies y `next/cache`. Cada caso afirma la FILA.
 *
 *   [HF-PASS1] alta del staff (`createPatient`): el pasaporte se guarda recortado y en mayúsculas; sin pasaporte → NULL.
 *   [HF-PASS2] «Editar datos» (`patientUpdatePayload` con lo inicial → `updatePatient`): sin tocar el campo no viaja
 *              (D-TEL-4) y la ficha queda igual; tocarlo lo cambia.
 *   [HF-PASS3] «Editar datos» con el campo vacío lo borra (NULL).
 *   [HF-PASS4] inválido → «Revisá el pasaporte: de 3 a 30 letras o números.» en el campo, sin escribir (alta y edición).
 *   [HF-PASS5] la Secretaria (rama `admin`, `PatientAdminUpdate`) también edita el pasaporte: es dato administrativo.
 *   [HF-PASS6] portal: la incorporación (`completePortalOnboarding`) guarda el pasaporte de la cuenta.
 *   [HF-PASS7] portal «Mis datos» (`updateMyProfile`): ausente = no tocar, `""` = borrar, inválido = copy; nunca toca la
 *              ficha directo.
 *   [HF-PASS8] el pedido de cambio al consultorio lleva el pasaporte nuevo y, aprobado, llega a la ficha.
 *   [HF-PASS9] el pasaporte de la ficha se ve en «Perfil» del consultorio en el portal y en el core del perfil del staff.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  ownerClient,
  createEphemeralTenant,
  addPatient,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { createPatient, getPatientCore, updatePatient } from "@/lib/patients";
import { patientCreatePayload, patientUpdatePayload } from "@/components/patients/patient-form-payload";
import { updateMyProfile } from "@/lib/patient-user-profile";
import { completePortalOnboarding } from "@/app/(portal)/portal/incorporacion/actions";
import { decidePatientPortalRequest } from "@/lib/patient-portal-requests";
import { loadPortalClinicProfile } from "@/lib/portal-profile-internal";
import { PASSPORT_INVALID_COPY } from "@/lib/passport";

const RUN = process.env.INTEGRATION === "1";

/** El FormData de los drawers del staff (solo `get`). */
const fd = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });
const formData = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

/** `redirect()` de Next tira un error con `digest` «NEXT_REDIRECT;<tipo>;<url>;<status>». */
async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const d = (e as { digest?: string }).digest ?? "";
    if (d.startsWith("NEXT_REDIRECT")) return d.split(";")[2];
    throw e;
  }
  throw new Error("no redirigió");
}

describe.skipIf(!RUN)("[HF-PASS] pasaporte opcional del paciente", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let sec: { userId: string; practitionerId: string };
  const users: string[] = [];

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db);
    sec = await addPractitioner(db, A, "ASSISTANT");
  }, 60_000);
  afterAll(async () => {
    await A?.cleanup();
    // Cascada desde UserProfile: el guard `pp_no_hard_delete` la deja pasar (depth 2).
    if (users.length) await db.userProfile.deleteMany({ where: { id: { in: users } } });
    await db?.$disconnect();
  });
  beforeEach(() => __rateLimitInternals.reset());
  afterEach(() => asAnonymous());

  const passportOf = async (id: string) =>
    (await db.patient.findUniqueOrThrow({ where: { id }, select: { passport: true } })).passport;
  const rowOf = (id: string) =>
    db.patient.findUniqueOrThrow({ where: { id }, select: { passport: true, firstName: true, updatedAt: true } });

  async function account(): Promise<string> {
    const id = `hf-pass-${uniqueSuffix()}`;
    await db.userProfile.create({ data: { id, email: `${id}@test.local`, fullName: "Lucía Paciente" } });
    users.push(id);
    return id;
  }
  const slugOf = async (t: EphemeralTenant) =>
    (await db.tenant.findUniqueOrThrow({ where: { id: t.tenantId }, select: { slug: true } })).slug;
  const accountPassport = async (userId: string) =>
    (await db.patientUserProfile.findUnique({ where: { userId }, select: { passport: true } }))?.passport ?? null;
  const PROFILE = {
    firstName: "Lucía",
    lastName: "Fernández",
    documentId: "34.567.890",
    dateOfBirth: "1989-03-14",
    phone: "+5491150234417",
  };

  it("[HF-PASS1] alta del staff: recortado y en mayúsculas; sin pasaporte queda NULL", async () => {
    asUser(A.userId);
    const s = uniqueSuffix();
    const base = { firstName: "Ana", lastName: `Pass ${s}`, email: "", phone: "", dateOfBirth: "" };
    const r = await createPatient(
      patientCreatePayload("full", fd({ ...base, documentId: `1${s.slice(-7)}`.padEnd(8, "1"), passport: "  ab 123456 " }), "particular", "")
    );
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) expect(await passportOf(r.data.id)).toBe("AB 123456");

    const r2 = await createPatient(
      patientCreatePayload("full", fd({ ...base, lastName: `Sin ${s}`, documentId: `2${s.slice(-7)}`.padEnd(8, "2"), passport: "" }), "particular", "")
    );
    expect(r2.ok, JSON.stringify(r2)).toBe(true);
    if (r2.ok) expect(await passportOf(r2.data.id)).toBeNull();
  });

  it("[HF-PASS2] «Editar datos» sin tocar el pasaporte no lo manda ni lo cambia; tocarlo sí", async () => {
    const id = await addPatient(db, A, { firstName: "Beto" });
    // Un pasaporte viejo cargado a mano con minúsculas (válido para el CHECK): reenviarlo normalizado no es «tocarlo».
    await db.patient.update({ where: { id }, data: { passport: "xy-9988" } });
    asUser(A.userId);
    const before = await rowOf(id);
    const form = { firstName: "Roberto", lastName: "Pass", email: "", phone: "", documentId: "", dateOfBirth: "", passport: "xy-9988" };
    const payload = patientUpdatePayload("full", id, before.updatedAt.toISOString(), fd(form), { phone: null, passport: before.passport });
    expect(payload).not.toHaveProperty("passport");
    const r = await updatePatient(payload);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const after = await rowOf(id);
    expect(after.firstName).toBe("Roberto");
    expect(after.passport).toBe("xy-9988");

    // Sin la clave (un llamador que no conoce el campo): tampoco lo toca.
    expect((await updatePatient({ id, firstName: "Beto" })).ok).toBe(true);
    expect(await passportOf(id)).toBe("xy-9988");

    const r2 = await updatePatient(
      patientUpdatePayload("full", id, null, fd({ ...form, passport: " zz 1234 " }), { phone: null, passport: "xy-9988" })
    );
    expect(r2.ok, JSON.stringify(r2)).toBe(true);
    expect(await passportOf(id)).toBe("ZZ 1234");
  });

  it("[HF-PASS3] «Editar datos» con el campo vacío lo borra", async () => {
    const id = await addPatient(db, A);
    await db.patient.update({ where: { id }, data: { passport: "AB123456" } });
    asUser(A.userId);
    const form = { firstName: "Paciente", lastName: "Pass", email: "", phone: "", documentId: "", dateOfBirth: "", passport: "   " };
    const r = await updatePatient(patientUpdatePayload("full", id, null, fd(form), { phone: null, passport: "AB123456" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(await passportOf(id)).toBeNull();
  });

  it("[HF-PASS4] inválido → copy en el campo y nada escrito (alta y edición)", async () => {
    asUser(A.userId);
    const s = uniqueSuffix();
    const lastName = `Inval ${s}`;
    for (const bad of ["AB", "AB/123", "A".repeat(31), "-AB12"]) {
      const r = await createPatient({ firstName: "Ana", lastName, documentId: `3${s.slice(-7)}`.padEnd(8, "3"), passport: bad });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.fieldErrors?.passport?.[0]).toBe(PASSPORT_INVALID_COPY);
    }
    expect(await db.patient.count({ where: { tenantId: A.tenantId, lastName } })).toBe(0);

    const id = await addPatient(db, A);
    await db.patient.update({ where: { id }, data: { passport: "AB123456" } });
    const before = await rowOf(id);
    const r = await updatePatient({ id, firstName: "Otro", passport: "ÑA12" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors?.passport?.[0]).toBe(PASSPORT_INVALID_COPY);
    expect(await rowOf(id)).toEqual(before);
  });

  it("[HF-PASS5] la Secretaria (rama admin) carga y borra el pasaporte", async () => {
    const id = await addPatient(db, A, { notes: "Lumbalgia" });
    asUser(sec.userId);
    const r = await updatePatient({ id, passport: "p 445566" });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(await passportOf(id)).toBe("P 445566");
    expect((await updatePatient({ id, passport: "" })).ok).toBe(true);
    expect(await passportOf(id)).toBeNull();
  });

  it("[HF-PASS6] incorporación del portal: guarda el pasaporte de la cuenta (y sin pasaporte, NULL)", async () => {
    const me = await account();
    asUser(me);
    const OK = { firstName: "Lucía", lastName: "Fernández", documentId: "34.567.890", phone: "11 5023-4417", acceptLegal: "on" };
    await redirectOf(completePortalOnboarding(formData({ ...OK, passport: " aa 778899 " })));
    expect(await accountPassport(me)).toBe("AA 778899");

    const r = await completePortalOnboarding(formData({ ...OK, passport: "AB" }));
    expect(r?.ok).toBe(false);
    if (r && !r.ok) expect(r.fieldErrors?.passport?.[0]).toBe(PASSPORT_INVALID_COPY);
    expect(await accountPassport(me)).toBe("AA 778899");

    const me2 = await account();
    asUser(me2);
    await redirectOf(completePortalOnboarding(formData(OK)));
    expect(await accountPassport(me2)).toBeNull();
  });

  it("[HF-PASS7] «Mis datos»: ausente no toca, vacío borra, inválido da la copy; la ficha no se escribe", async () => {
    const me = await account();
    const pa = await addPatient(db, A);
    await db.patient.update({ where: { id: pa }, data: { userId: me } });
    const fichaBefore = await db.patient.findUniqueOrThrow({ where: { id: pa } });
    asUser(me);
    expect((await updateMyProfile({ ...PROFILE, passport: "cc-1234" })).ok).toBe(true);
    expect(await accountPassport(me)).toBe("CC-1234");

    expect((await updateMyProfile({ ...PROFILE, firstName: "Lu" })).ok).toBe(true);
    expect(await accountPassport(me)).toBe("CC-1234");

    const bad = await updateMyProfile({ ...PROFILE, passport: "C/1" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors?.passport?.[0]).toBe(PASSPORT_INVALID_COPY);
    expect(await accountPassport(me)).toBe("CC-1234");

    expect((await updateMyProfile({ ...PROFILE, passport: "" })).ok).toBe(true);
    expect(await accountPassport(me)).toBeNull();
    // Sin `propagateToSlugs`, la ficha NUNCA se escribe desde el portal.
    expect(await db.patient.findUniqueOrThrow({ where: { id: pa } })).toEqual(fichaBefore);
  });

  it("[HF-PASS8] el pedido de cambio lleva el pasaporte y, aprobado, llega a la ficha", async () => {
    const me = await account();
    const pa = await addPatient(db, A);
    await db.patient.update({ where: { id: pa }, data: { userId: me } });
    const sa = await slugOf(A);
    asUser(me);
    const r = await updateMyProfile({ ...PROFILE, passport: "dd 5566", propagateToSlugs: [sa] });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) expect(r.data.fields).toContain("passport");
    const req = await db.patientChangeRequest.findFirstOrThrow({ where: { patientId: pa, status: "PENDING" } });
    expect((req.changes as Record<string, unknown>).passport).toBe("DD 5566");
    // Pedido, no escritura: la ficha sigue sin pasaporte hasta que el consultorio apruebe.
    expect(await passportOf(pa)).toBeNull();

    asUser(A.userId);
    const d = await decidePatientPortalRequest({ id: req.id, expectedUpdatedAt: req.updatedAt.toISOString(), decision: "APPROVE" });
    expect(d.ok, JSON.stringify(d)).toBe(true);
    expect(await passportOf(pa)).toBe("DD 5566");

    // Borrarlo en la cuenta no le borra el dato a la ficha (mismo criterio que el celular y la fecha).
    asUser(me);
    const r2 = await updateMyProfile({ ...PROFILE, passport: "", propagateToSlugs: [sa] });
    expect(r2.ok).toBe(true);
    expect(await db.patientChangeRequest.count({ where: { patientId: pa, status: "PENDING" } })).toBe(0);
  });

  it("[HF-PASS9] el pasaporte de la ficha se ve en el portal (Perfil del consultorio) y en el core del staff", async () => {
    const me = await account();
    const pa = await addPatient(db, A);
    await db.patient.update({ where: { id: pa }, data: { userId: me, passport: "EE 1122" } });
    const sa = await slugOf(A);
    asUser(me);
    const prof = await loadPortalClinicProfile(sa);
    expect(prof?.patient.passport).toBe("EE 1122");

    asUser(A.userId);
    const core = await getPatientCore(pa);
    expect(core && "passport" in core ? core.passport : undefined).toBe("EE 1122");
  });
});

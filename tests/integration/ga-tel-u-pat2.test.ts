/**
 * [GA-TEL-UP2-I*] GA WA2 · TEL-U-PAT2 (W3b; D-TEL-2, D-TEL-4) · «Editar paciente» sobre una ficha con un teléfono
 * viejo crudo que no parsea («4321-5678», sin código de área; hay filas así en prod y D-TEL-2 no hace backfill).
 *
 * El bug que fija: el formulario mandaba siempre `phone` (y `otherPhones`) y `updatePatient` los valida con
 * `phonePatchField` / `phoneField`: la ficha no se podía guardar ni para corregir el nombre («Falta el código de área»).
 * Con el payload REAL del formulario (`patientUpdatePayload` + `patientExtrasPayload` con lo inicial, como lo arma el
 * drawer y con el FormData que deja el `PhoneInput`: el crudo tal cual en el hidden) contra la action REAL
 * `updatePatient`, leyendo la fila. Corre igual en `test:integration` (kinesoft_app, RLS) y `:owner` (BYPASSRLS, prod).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { ownerClient, createEphemeralTenant, addPatient, type EphemeralTenant } from "@/tests/helpers/tenant-factory";
import { asAnonymous, asUser } from "@/tests/helpers/actor";
import { updatePatient } from "@/lib/patients";
import { patientExtrasPayload, patientUpdatePayload } from "@/components/patients/patient-form-payload";

const RUN = process.env.INTEGRATION === "1";
const OLD_RAW = "4321-5678";
const OLD_OTHER = "15-4444";

/** El FormData que deja «Editar paciente»: el hidden del `PhoneInput` con el crudo tal cual (no parsea). */
const form = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });

describe.skipIf(!RUN)("[GA-TEL-UP2-I] «Editar paciente» con un teléfono viejo crudo", () => {
  let db: PrismaClient;
  let T: EphemeralTenant;

  beforeAll(async () => {
    db = ownerClient();
    T = await createEphemeralTenant(db);
  }, 60_000);
  afterAll(async () => {
    await T?.cleanup();
    await db?.$disconnect();
  });
  beforeEach(() => asUser(T.userId));
  afterEach(() => asAnonymous());

  const row = (id: string) =>
    db.patient.findUniqueOrThrow({
      where: { id },
      select: { firstName: true, lastName: true, phone: true, otherPhones: true, updatedAt: true },
    });

  it("[GA-TEL-UP2-I1] cambiar solo el nombre guarda y no toca el teléfono ni «Otros teléfonos»", async () => {
    const id = await addPatient(db, T, { firstName: "Ana", lastName: "Crudo", phone: OLD_RAW });
    await db.patient.update({ where: { id }, data: { otherPhones: [OLD_OTHER, "+5491122223333"] } });
    const before = await row(id);

    const fd = form({ firstName: "Ana María", lastName: "Crudo", email: "", phone: OLD_RAW, documentId: "", dateOfBirth: "" });
    const initialPhones = [...before.otherPhones];
    const r = await updatePatient({
      ...patientUpdatePayload("full", id, before.updatedAt.toISOString(), fd, { phone: before.phone }),
      ...patientExtrasPayload({ otherPhones: initialPhones, otherEmails: [] }, { otherPhones: before.otherPhones }),
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);

    const after = await row(id);
    expect(after.firstName).toBe("Ana María");
    expect(after.phone).toBe(OLD_RAW);
    expect(after.otherPhones).toEqual([OLD_OTHER, "+5491122223333"]);
  });

  it("[GA-TEL-UP2-I2] sin la regla (el payload de antes) el mismo guardado se rechazaba entero", async () => {
    const id = await addPatient(db, T, { firstName: "Beto", lastName: "Crudo", phone: OLD_RAW });
    const fd = form({ firstName: "Roberto", lastName: "Crudo", email: "", phone: OLD_RAW, documentId: "", dateOfBirth: "" });
    const r = await updatePatient(patientUpdatePayload("full", id, null, fd));
    expect(r.ok).toBe(false);
    expect((await row(id)).firstName).toBe("Beto");
  });

  it("[GA-TEL-UP2-I3] editar el teléfono sí viaja y se guarda en E.164", async () => {
    const id = await addPatient(db, T, { firstName: "Cata", lastName: "Crudo", phone: OLD_RAW });
    const fd = form({ firstName: "Cata", lastName: "Crudo", email: "", phone: "+5491123456789", documentId: "", dateOfBirth: "" });
    const r = await updatePatient(patientUpdatePayload("full", id, null, fd, { phone: OLD_RAW }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect((await row(id)).phone).toBe("+5491123456789");
  });
});

/**
 * [PP-CLAIM-TRN] Teléfono O email en el turnero (plan §33, CLAIM-TRN; R7) y PP0-e (el diagnóstico sigue obligatorio).
 * Las dos puntas usan la MISMA regla: el schema del server (`SubmitSchema`) y la pura del wizard
 * (`isTurneroContactComplete` / `isTurneroHcComplete(..., { contact: "either" })`).
 */
import { describe, expect, it } from "vitest";
import { SubmitSchema, TURNERO_CONTACT_MISSING } from "@/lib/public-booking-types";
import { isTurneroContactComplete, isTurneroHcComplete, missingTurneroReason } from "@/lib/public-wizard-state";

const base = {
  tenantSlug: "x",
  idempotencyKey: "4b0a3b55-6c0e-4d7d-9d2a-6a3b6f3c9b11",
  practitionerId: "p",
  serviceId: "s",
  scheduledFor: "2030-01-01T12:00:00.000Z",
};
const patient = { firstName: "Ana", lastName: "Pérez", documentId: "30123456", title: "Lumbalgia" };
const hc = { firstName: "Ana", lastName: "Pérez", email: "", phone: "", documentId: "30123456", dateOfBirth: "", title: "Lumbalgia", notes: "" };

describe("[PP-CLAIM-TRN] teléfono o email", () => {
  it("[PP-CLAIM-TRN-U1] el server acepta solo teléfono o solo email; sin ninguno, error en los dos campos", () => {
    expect(SubmitSchema.safeParse({ ...base, patient: { ...patient, phone: "1144556677" } }).success).toBe(true);
    expect(SubmitSchema.safeParse({ ...base, patient: { ...patient, email: "ANA@Test.local", phone: "" } }).success).toBe(true);
    const none = SubmitSchema.safeParse({ ...base, patient: { ...patient, email: "", phone: "" } });
    expect(none.success).toBe(false);
    if (!none.success) {
      const msgs = none.error.issues.filter((i) => i.message === TURNERO_CONTACT_MISSING).map((i) => i.path.join("."));
      expect(msgs.sort()).toEqual(["patient.email", "patient.phone"]);
    }
    // El que viene se sigue validando como antes.
    expect(SubmitSchema.safeParse({ ...base, patient: { ...patient, email: "no-es-email" } }).success).toBe(false);
    expect(SubmitSchema.safeParse({ ...base, patient: { ...patient, phone: "123" } }).success).toBe(false);
    // forWhom: solo self | other.
    expect(SubmitSchema.safeParse({ ...base, forWhom: "self", patient: { ...patient, phone: "1144556677" } }).success).toBe(true);
    expect(SubmitSchema.safeParse({ ...base, forWhom: "yo", patient: { ...patient, phone: "1144556677" } }).success).toBe(false);
  });

  it("[PP-CLAIM-TRN-U2] la pura del wizard: misma regla; el default `both` (CF-FORM) no cambia hasta UI-TRN-BR", () => {
    expect(isTurneroContactComplete({ email: "", phone: "1144556677" })).toBe(true);
    expect(isTurneroContactComplete({ email: "a@b.c", phone: "" })).toBe(true);
    expect(isTurneroContactComplete({ email: "", phone: "" })).toBe(false);
    expect(isTurneroContactComplete({ email: "sin-arroba", phone: "1144556677" })).toBe(false);
    expect(isTurneroContactComplete({ email: "a@b.c", phone: "12" })).toBe(false);
    expect(isTurneroHcComplete({ ...hc, phone: "1144556677" }, "KINESIOLOGY", { contact: "either" })).toBe(true);
    expect(isTurneroHcComplete({ ...hc, phone: "1144556677" }, "KINESIOLOGY")).toBe(false);
  });

  it("[PP-CLAIM-TRN-U3] PP0-e: el diagnóstico de la vertical sigue obligatorio con el contacto nuevo", () => {
    expect(isTurneroHcComplete({ ...hc, phone: "1144556677", title: "" }, "KINESIOLOGY", { contact: "either" })).toBe(false);
    expect(isTurneroHcComplete({ ...hc, email: "a@b.c", notes: "" }, "GENERAL", { contact: "either" })).toBe(false);
    expect(missingTurneroReason({ title: "" }, "KINESIOLOGY")).not.toBeNull();
  });
});

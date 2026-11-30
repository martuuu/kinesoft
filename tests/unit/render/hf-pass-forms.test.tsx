/**
 * HF-PASS (hotfix 29-nov, M42e) · «Pasaporte (opcional)» en los formularios del paciente. Lo puro con los símbolos reales
 * (payloads, propagación, frases del portal); la presencia del campo en cada formulario por su fuente (los formularios
 * completos se montan en sus suites; acá solo se fija que el campo esté y con qué nombre viaja). Lo que escribe datos lo
 * prueba `tests/integration/hf-pass.test.ts` contra Postgres.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { patientCreatePayload, patientUpdatePayload } from "@/components/patients/patient-form-payload";
import { detailsPayload } from "@/components/portal/profile/details-form";
import { pendingPhrases } from "@/components/portal/profile/profile-format";
import { PortalPendingChanges, accountPropagationChanges, changedFieldNames } from "@/lib/portal-pending-changes";
import { PatientAdminUpdate, PatientCreate, PatientUpdate } from "@/lib/validation";
import { MyProfileInput } from "@/lib/patient-user-profile-types";
import { PASSPORT_INVALID_COPY, PASSPORT_LABEL } from "@/lib/passport";

const fd = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });
const read = (p: string) => readFileSync(join(__dirname, "..", "..", "..", p), "utf8");
const BASE = { firstName: "Ana", lastName: "Paz", email: "", phone: "", documentId: "30111222", dateOfBirth: "" };

describe("[HF-PASS-F] pasaporte en los formularios", () => {
  it("[HF-PASS-F1] payloads del staff: ausente no viaja; en la edición, igual al inicial (normalizado) no viaja", () => {
    expect(patientCreatePayload("full", fd(BASE), "particular", "")).not.toHaveProperty("passport");
    expect(patientCreatePayload("full", fd({ ...BASE, passport: "ab1" }), "particular", "")).toMatchObject({ passport: "ab1" });
    const upd = (passport: string | undefined, initial?: string | null) =>
      patientUpdatePayload("full", "p1", null, fd(passport === undefined ? BASE : { ...BASE, passport }), {
        phone: null,
        ...(initial !== undefined ? { passport: initial } : {}),
      });
    expect(upd(undefined, "AB1")).not.toHaveProperty("passport");
    expect(upd(" ab1 ", "AB1")).not.toHaveProperty("passport");
    expect(upd("", null)).not.toHaveProperty("passport");
    expect(upd("", "AB1")).toMatchObject({ passport: "" });
    expect(upd("AB2", "AB1")).toMatchObject({ passport: "AB2" });
    // Sin lo inicial (llamador viejo), viaja si el formulario tiene el campo.
    expect(upd("AB2")).toMatchObject({ passport: "AB2" });
  });

  it("[HF-PASS-F2] schemas: normaliza, vacío según el caso y copy clara; la rama admin lo acepta", () => {
    expect(PatientCreate.parse({ firstName: "A", lastName: "B", documentId: "30111222", passport: " ab 12 " }).passport).toBe("AB 12");
    expect(PatientCreate.parse({ firstName: "A", lastName: "B", documentId: "30111222", passport: "" }).passport).toBeUndefined();
    expect(PatientUpdate.parse({ id: "p1", passport: "" }).passport).toBeNull();
    expect(PatientUpdate.parse({ id: "p1" }).passport).toBeUndefined();
    expect(PatientAdminUpdate.parse({ id: "p1", passport: "x-12" }).passport).toBe("X-12");
    const bad = PatientUpdate.safeParse({ id: "p1", passport: "A/1" });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.flatten().fieldErrors.passport?.[0]).toBe(PASSPORT_INVALID_COPY);
    const acc = { firstName: "A", lastName: "B", documentId: "30111222", dateOfBirth: null, propagateToSlugs: [] };
    expect(MyProfileInput.parse({ ...acc, passport: "zz9" }).passport).toBe("ZZ9");
    expect(MyProfileInput.parse(acc).passport).toBeUndefined();
    expect(MyProfileInput.parse({ ...acc, passport: " " }).passport).toBeNull();
  });

  it("[HF-PASS-F3] «Datos personales» del portal manda el pasaporte solo si cambió", () => {
    const initial = { firstName: "A", lastName: "B", documentId: "1", dateOfBirth: "", phone: "+5491150234417", passport: "AB1" };
    expect(detailsPayload(initial, initial)).not.toHaveProperty("passport");
    expect(detailsPayload({ ...initial, passport: "" }, initial)).toMatchObject({ passport: "" });
    expect(detailsPayload({ ...initial, passport: "AB2" }, initial)).toMatchObject({ passport: "AB2" });
    const noPassport = { firstName: "A", lastName: "B", documentId: "1", dateOfBirth: "", phone: "+5491150234417" };
    expect(detailsPayload(noPassport, noPassport)).not.toHaveProperty("passport");
  });

  it("[HF-PASS-F4] propagación: viaja el nuevo, al final del orden; vaciarlo no pide nada; el pedido pasa el contrato", () => {
    const c = accountPropagationChanges({ before: { phone: "1", passport: null }, after: { phone: "1", passport: "AB1" } });
    expect(c).toEqual({ passport: "AB1" });
    expect(accountPropagationChanges({ before: { passport: "AB1" }, after: { passport: null } })).toBeNull();
    expect(changedFieldNames({ passport: "AB1", phone: "+5491150234417" })).toEqual(["phone", "passport"]);
    expect(PortalPendingChanges.safeParse({ passport: "ab 1" }).success).toBe(true);
    expect(PortalPendingChanges.parse({ passport: "ab 1" }).passport).toBe("AB 1");
    expect(PortalPendingChanges.safeParse({ passport: "" }).success).toBe(false);
    expect(pendingPhrases({ passport: "AB1" }, null)).toEqual(["tu pasaporte a AB1"]);
  });

  it("[HF-PASS-F5] el campo está en los cuatro formularios con su nombre de envío", () => {
    expect(PASSPORT_LABEL).toBe("Pasaporte (opcional)");
    expect(read("components/patients/new-patient-drawer.tsx")).toMatch(/label=\{PASSPORT_LABEL\} name="passport"/);
    expect(read("components/patients/profile/edit-patient-drawer.tsx")).toMatch(/label=\{PASSPORT_LABEL\}\s+name="passport"/);
    expect(read("components/agenda/booking-modal/patient-section.tsx")).toMatch(/label=\{PASSPORT_LABEL\}\s+name="newPassport"/);
    expect(read("components/agenda/booking-modal/index.tsx")).toMatch(/passport: String\(formData\.get\("newPassport"\)/);
    expect(read("components/portal/auth/onboarding-form.tsx")).toMatch(/fd\.set\("passport", v\.passport\)/);
    expect(read("components/portal/profile/details-form.tsx")).toMatch(/id="pf-passport"/);
  });
});

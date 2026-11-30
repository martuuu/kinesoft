/**
 * [GA-TEL-UP2-*] GA WA2 · TEL-U-PAT2 (W3b; C-TEL-3, «Adopción» filas 3-4, D-TEL-2, D-TEL-4, D-WA2-11) · «Editar
 * paciente» con el `PhoneInput`:
 *  - «Teléfono» (fila 4): modo `any`, hidden `name="phone"` con el E.164; un valor viejo que no parsea muestra un AVISO
 *    (no un error) y viaja tal cual en el hidden, así `patientUpdatePayload` lo reconoce como no tocado (D-TEL-4).
 *  - «Otros teléfonos» (fila 3): el campo de agregar es el `PhoneInput` compacto (sin `name`) y los chips se muestran
 *    con `formatPhone`.
 *  - D-WA2-11: la casilla de WhatsApp NO arranca tildada y el guardado nunca manda `preset`; con el consentimiento por
 *    defecto del consultorio y estado NULL se muestra la pista.
 *
 * Componentes REALES con `renderToStaticMarkup` (sin jsdom). El estado del consentimiento se lee en un efecto (no corre
 * en SSR), así que D-WA2-11 se fija sobre el fuente del drawer, como `[AS-2p]`. La interacción real la cubre el E2E.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pacientes/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/patients", () => ({
  assignPatientToPractitioner: vi.fn(),
  setPatientAddress: vi.fn(),
  setPatientCoverage: vi.fn(),
  setPatientDefaultCopago: vi.fn(),
  updatePatient: vi.fn(),
}));
vi.mock("@/lib/catalog", () => ({ listPayerPlans: vi.fn(async () => []), proposePayerPlan: vi.fn() }));

import { EditPatientModal, EDIT_PATIENT_COPY } from "@/components/patients/profile/edit-patient-drawer";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { PHONE_INPUT_COPY } from "@/components/ui/phone-input-logic";
import { modulesFor } from "@/lib/tenant-modules";
import type { PatientAdminCore } from "@/lib/patients-types";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const wrap = (n: ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={Array.from(KINE)}>{n}</TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );

const base: PatientAdminCore = {
  id: "pat_tel",
  firstName: "Lucía",
  lastName: "Gómez",
  documentId: "30111222",
  email: null,
  phone: "+5491155550001",
  dateOfBirth: null,
  coverage: null,
  emergency: [],
  assignedPractitionerName: null,
  nextBookingAt: null,
  updatedAt: new Date("2026-11-01T12:00:00Z"),
  selfCreatedAt: null,
  addressLine: null,
  addressUnit: null,
  addressCity: null,
  addressProvinceCode: null,
  addressPostalCode: null,
  sex: null,
  otherPhones: ["+541143215678", "4321-5678"],
  otherEmails: [],
  archivedAt: null,
  archivedReason: null,
  officeNoteView: null,
  access: "admin",
};
const render = (p: Partial<PatientAdminCore> = {}) =>
  wrap(<EditPatientModal mode="admin" patient={{ ...base, ...p }} insurers={[]} onClose={() => {}} />);
const drawerSrc = readFileSync(join(process.cwd(), "components/patients/profile/edit-patient-drawer.tsx"), "utf8");

describe("[GA-TEL-UP2-1] «Teléfono» es el `PhoneInput` (modo any)", () => {
  it("hidden `name=\"phone\"` con el E.164 y el visible sin `name`, con «Se guarda como …»", () => {
    const html = render();
    expect(html).toContain('<input type="hidden" name="phone" value="+5491155550001"/>');
    expect(html).not.toMatch(/<input[^>]*type="tel"[^>]*name="phone"/);
    expect(html).toContain("Se guarda como +54 9 11 5555-0001");
    expect(html).not.toMatch(/<input[^>]*class="k-input"[^>]*name="phone"/);
  });

  it("un fijo se acepta (modo any): «Es un fijo: no sirve para WhatsApp», sin error", () => {
    const html = render({ phone: "+541143215678" });
    expect(html).toContain('name="phone" value="+541143215678"');
    expect(html).toContain(PHONE_INPUT_COPY.landlineInAny);
    expect(html).not.toContain('role="alert"');
  });

  it("valor viejo que no parsea: aviso (no error) y el hidden lleva el crudo tal cual (D-TEL-2/4)", () => {
    const html = render({ phone: "4321-5678" });
    expect(html).toContain('<input type="hidden" name="phone" value="4321-5678"/>');
    expect(html).toContain(PHONE_INPUT_COPY.legacy);
    expect(html).toContain('data-phone-help="warn"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("sin teléfono: vacío, opcional (no `required`)", () => {
    const html = render({ phone: null });
    expect(html).toContain('<input type="hidden" name="phone" value=""/>');
    expect(html).not.toMatch(/<input[^>]*type="tel"[^>]*required/);
  });
});

describe("[GA-TEL-UP2-2] «Otros teléfonos» con el `PhoneInput` compacto y chips con `formatPhone`", () => {
  it("el campo de agregar es un `PhoneInput` sin `name` (la lista no viaja en el FormData)", () => {
    const html = render();
    const block = html.slice(html.indexOf('data-testid="other-phones"'), html.indexOf('data-testid="other-emails"'));
    expect(block).toMatch(/<input[^>]*type="tel"[^>]*aria-label="Otros teléfonos"/);
    expect(block).toContain("data-phone-prefix");
    expect(block).not.toContain('type="hidden"');
    expect(block).not.toMatch(/name="otherPhones"/);
  });

  it("los chips se muestran formateados; un crudo viejo de la lista, tal cual", () => {
    const html = render();
    expect(html).toContain('aria-label="Quitar +54 11 4321-5678"');
    expect(html).toContain('aria-label="Quitar 4321-5678"');
  });
});

describe("[GA-TEL-UP2-3] el drawer manda lo inicial para no tocar lo que no se editó (D-TEL-4)", () => {
  it("`patientUpdatePayload` recibe el teléfono inicial y `patientExtrasPayload` la lista inicial", () => {
    // HF-PASS (M42e): lo inicial suma el pasaporte (mismo criterio D-TEL-4), así que la llamada se partió en renglones.
    expect(drawerSrc).toMatch(/patientUpdatePayload\(mode, patient\.id, expectedUpdatedAt\.current, formData, \{\s*phone: patient\.phone,/);
    expect(drawerSrc).toMatch(/patient\.extras \? \{ otherPhones: patient\.extras\.otherPhones \} : undefined/);
  });
});

describe("[GA-TEL-UP2-4] D-WA2-11: en «Editar paciente» la casilla no se pretilda y nunca manda `preset`", () => {
  it("la casilla arranca destildada siempre", () => {
    expect(drawerSrc).toMatch(/const \[waGrant, setWaGrant\] = useState\(false\);/);
  });

  it("ninguna llamada a `setPatientWhatsAppConsent` lleva `preset`", () => {
    const calls = drawerSrc.match(/setPatientWhatsAppConsent\(\{[^}]*\}\)/g) ?? [];
    expect(calls.length).toBe(2);
    for (const c of calls) expect(c).not.toContain("preset");
  });

  it("la pista sale solo con el consentimiento por defecto del consultorio y el estado NULL", () => {
    expect(EDIT_PATIENT_COPY.waDefaultHint).toBe(
      "El consultorio tiene los avisos activados por defecto: tildala si el paciente acepta."
    );
    expect(drawerSrc).toMatch(/whatsappConsentDefault && waState\?\.status === null && \(/);
    expect(EDIT_PATIENT_COPY.waDefaultHint).not.toContain("›");
  });

  it("sin WhatsApp activo no hay sección (ni pista) aunque venga el flag", () => {
    const html = wrap(
      <EditPatientModal mode="admin" patient={base} insurers={[]} whatsappConsentDefault onClose={() => {}} />
    );
    expect(html).not.toContain(EDIT_PATIENT_COPY.waDefaultHint);
    expect(html).not.toContain("Avisos por WhatsApp");
  });
});

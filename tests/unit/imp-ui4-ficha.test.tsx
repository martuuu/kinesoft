/**
 * [IMP-U4] BC1 W3 · IMP-UI4 — la ficha del paciente después de M30 (sexo, «Otros teléfonos / emails», «Falta DNI»,
 * «Import deshecho», actividad del import).
 *
 * Se montan los componentes REALES con `renderToStaticMarkup` (sin jsdom) y se prueban los módulos puros que usan los
 * formularios. Solo se mockean el router y los módulos "use server" (red: en un render estático no se invocan). Que el
 * server guarde lo que mandan estos payloads lo fija `[IMP-PAT4]` contra Postgres (tests/integration/imp-pat.test.ts).
 *
 *   [IMP-U4-1] lógica de la lista de contactos: tope igual al del server, repetidos por la misma clave, principal.
 *   [IMP-U4-2] payloads: sexo solo si el formulario lo tiene; listas en alta (omitidas vacías) y edición (reemplazan).
 *   [IMP-U4-3] hero: «Falta DNI» / «Import deshecho» (full y admin), sexo y otros contactos con su link.
 *   [IMP-U4-4] formularios: «Cargar paciente» y «Editar datos» muestran «Sexo» y los chips con «Quitar».
 *   [IMP-U4-5] actividad: eventos del import y «Asignar a…» en lote con nombre en castellano, sin PHI.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pacientes/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/patients", () => ({
  assignPatientToPractitioner: vi.fn(),
  createPatient: vi.fn(),
  getPatientActivity: async () => [],
  getPatientAddressOrigin: vi.fn(async () => null),
  getPatientBookingsAll: vi.fn(),
  sendPatientPortalInvite: vi.fn(),
  setPatientAddress: vi.fn(),
  setPatientArchived: vi.fn(),
  setPatientCoverage: vi.fn(),
  setPatientDefaultCopago: vi.fn(),
  updatePatient: vi.fn(),
}));
vi.mock("@/lib/catalog", () => ({ listPayerPlans: vi.fn(async () => []), proposePayerPlan: vi.fn() }));
vi.mock("@/lib/booking-share-actions", () => ({ getPatientShareBundle: vi.fn(), getPatientShareContact: vi.fn() }));
vi.mock("@/lib/patient-portal-requests", () => ({
  decidePatientPortalRequest: vi.fn(),
  listPatientPortalRequests: vi.fn(async () => ({ ok: true, data: [] })),
  previewPortalRequestImpact: vi.fn(),
}));

import { PatientHero, PatientAdminHero, heroFlags, heroSexText, HERO_FLAG_COPY } from "@/components/patients/profile/hero";
import { EditPatientModal } from "@/components/patients/profile/edit-patient-drawer";
import { NewPatientModal } from "@/components/patients/new-patient-drawer";
import { ActivityTimeline, activityLabel } from "@/components/patients/activity-view";
import { patientCreatePayload, patientExtrasPayload, patientUpdatePayload } from "@/components/patients/patient-form-payload";
import {
  CONTACT_LIST_COPY,
  PATIENT_OTHER_CONTACTS_MAX,
  addContact,
  contactKey,
  contactsToSubmit,
  removeContact,
} from "@/components/patients/profile/contact-list-logic";
import { patientSexOptions } from "@/components/patients/profile/patient-extra-fields";
import { PATIENT_OTHER_CONTACTS_MAX as SERVER_MAX, PatientCreate, PatientUpdate } from "@/lib/validation";
import { PATIENT_SEX_VALUES } from "@/lib/patient-sex";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import type { ActivityEvent, PatientAdminCore } from "@/lib/patients-types";
import type { PatientWithRelations } from "@/components/patients/profile/types";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const wrap = (n: ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={Array.from(KINE)}>{n}</TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
const form = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });

const adminPatient: PatientAdminCore = {
  id: "pat_admin",
  firstName: "Lucía",
  lastName: "Gómez",
  documentId: "30111222",
  email: "lucia@example.com",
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
  sex: "FEMALE",
  otherPhones: ["+5491166667777"],
  otherEmails: ["familia@example.com"],
  archivedAt: null,
  archivedReason: null,
  officeNoteView: null,
  access: "admin",
};

const fullPatient = {
  id: "pat_full",
  firstName: "Juan",
  lastName: "Pérez",
  documentId: null,
  phone: "11 5555-0001",
  email: "juan@example.com",
  sex: "X",
  otherPhones: ["11 4444-3333", "+5491122223333"],
  otherEmails: [],
  assignedPractitionerId: null,
  archivedAt: new Date("2026-11-10T12:00:00Z"),
  archivedReason: "import_undo",
  userId: null,
  updatedAt: new Date("2026-11-01T12:00:00Z"),
  bookings: [],
  coverages: [],
} as unknown as PatientWithRelations;

const fullHero = (patient: PatientWithRelations) =>
  wrap(
    <PatientHero
      patient={patient}
      age={40}
      coverageLabel="Particular"
      plans={[]}
      plansEnabled={false}
      insurers={[]}
      practitioners={[]}
      canReassign={false}
    />
  );

describe("[IMP-U4-1] «Otros teléfonos / emails»: lógica de la lista", () => {
  it("el tope del cliente es el del server (copia a propósito para no subir zod al bundle de la ficha)", () => {
    expect(PATIENT_OTHER_CONTACTS_MAX).toBe(SERVER_MAX);
    expect(PATIENT_OTHER_CONTACTS_MAX).toBe(5);
  });

  it("agrega, ignora vacío, avisa repetido (misma clave que el server), principal y tope", () => {
    expect(addContact("phone", [], "   ")).toEqual({ kind: "noop" });
    // GA WA2 · TEL-U-PAT2: el chip se suma en E.164 (se muestra con `formatPhone`); antes quedaba el texto tal cual.
    expect(addContact("phone", [], " 11 2345-6789 ")).toEqual({ kind: "added", list: ["+5491123456789"] });
    // La misma `phoneKey` (antes, mismos últimos 8 dígitos) = el mismo teléfono escrito de otra forma.
    expect(addContact("phone", ["+54 9 11 2345-6789"], "011 15 2345-6789")).toEqual({
      kind: "error",
      message: CONTACT_LIST_COPY.phone.duplicate,
    });
    expect(addContact("phone", [], "11 2345-6789", "+5491123456789")).toEqual({
      kind: "error",
      message: CONTACT_LIST_COPY.phone.sameAsMain,
    });
    expect(addContact("phone", [], "123")).toEqual({ kind: "error", message: CONTACT_LIST_COPY.phone.invalid });
    expect(addContact("email", ["Ana@X.com"], "ana@x.COM")).toEqual({ kind: "error", message: CONTACT_LIST_COPY.email.duplicate });
    expect(addContact("email", [], "sin-arroba")).toEqual({ kind: "error", message: CONTACT_LIST_COPY.email.invalid });
    expect(addContact("email", [], "Main@x.com", "main@x.com")).toEqual({ kind: "error", message: CONTACT_LIST_COPY.email.sameAsMain });
    const five = ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com"];
    expect(addContact("email", five, "f@x.com")).toEqual({ kind: "error", message: CONTACT_LIST_COPY.full(5) });
    expect(contactKey("phone", "+54 9 11 2345-6789")).toBe(contactKey("phone", "1123456789"));
  });

  it("quitar no muta; al guardar se suma lo escrito sin «Agregar» (no se pierde en silencio)", () => {
    const list = ["a", "b", "c"];
    expect(removeContact(list, 1)).toEqual(["a", "c"]);
    expect(list).toEqual(["a", "b", "c"]);
    expect(contactsToSubmit(["a"], "  ")).toEqual(["a"]);
    expect(contactsToSubmit(["a"], " b ")).toEqual(["a", "b"]);
  });

  it("lo que manda la lista lo acepta el schema real del server (y normaliza el teléfono a E.164)", () => {
    const r = PatientUpdate.safeParse({ id: "p", otherPhones: contactsToSubmit(["11 2345-6789"], "") });
    expect(r.success && r.data.otherPhones).toEqual(["+5491123456789"]);
  });
});

describe("[IMP-U4-2] payloads de los formularios", () => {
  it("«Sexo» viaja solo si el formulario tiene el campo (ausente = no tocar; `\"\"` en la edición = borrar)", () => {
    const base = { firstName: "Ana", lastName: "Paz", documentId: "30111222" };
    expect("sex" in patientUpdatePayload("admin", "p1", null, form(base))).toBe(false);
    expect(patientUpdatePayload("admin", "p1", null, form({ ...base, sex: "" }))).toMatchObject({ sex: "" });
    expect(patientUpdatePayload("full", "p1", null, form({ ...base, sex: "MALE" }))).toMatchObject({ sex: "MALE" });
    expect(patientCreatePayload("full", form({ ...base, sex: "UNDISCLOSED" }), "particular", "")).toMatchObject({
      sex: "UNDISCLOSED",
    });
  });

  it("alta: las listas vacías se omiten; con datos, viajan y el schema real del alta las acepta", () => {
    const fd = form({ firstName: "Ana", lastName: "Paz", documentId: "30111222", sex: "" });
    const empty = patientCreatePayload("admin", fd, "particular", "", { otherPhones: [], otherEmails: [] });
    expect("otherPhones" in empty || "otherEmails" in empty).toBe(false);
    const withLists = patientCreatePayload("admin", fd, "particular", "", {
      otherPhones: ["11 2345-6789"],
      otherEmails: ["Familia@X.com"],
    });
    expect(withLists).toMatchObject({ otherPhones: ["11 2345-6789"], otherEmails: ["Familia@X.com"] });
    const parsed = PatientCreate.safeParse(withLists);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.sex).toBeUndefined();
      expect(parsed.data.otherPhones).toEqual(["+5491123456789"]);
    }
  });

  it("edición: sin `extras` no toca las listas; con `extras` vacías las VACÍA (reemplazo entero, el schema real)", () => {
    expect(patientExtrasPayload(undefined)).toEqual({});
    const cleared = patientExtrasPayload({ otherPhones: [], otherEmails: [] });
    expect(cleared).toEqual({ otherPhones: [], otherEmails: [] });
    const parsed = PatientUpdate.safeParse({ ...patientUpdatePayload("admin", "p1", null, form({ firstName: "Ana", lastName: "Paz" })), ...cleared });
    expect(parsed.success && [parsed.data.otherPhones, parsed.data.otherEmails]).toEqual([[], []]);
    const untouched = PatientUpdate.safeParse({ ...patientUpdatePayload("admin", "p1", null, form({ firstName: "Ana", lastName: "Paz" })), ...patientExtrasPayload(undefined) });
    expect(untouched.success && [untouched.data.otherPhones, untouched.data.otherEmails]).toEqual([undefined, undefined]);
  });

  it("las opciones de «Sexo» son las del CHECK de M30 más «Sin especificar» primero", () => {
    const opts = patientSexOptions();
    expect(opts[0]).toEqual({ value: "", label: "Sin especificar" });
    expect(opts.slice(1).map((o) => o.value)).toEqual([...PATIENT_SEX_VALUES]);
    expect(opts.map((o) => o.label)).toEqual(["Sin especificar", "Femenino", "Masculino", "X", "Prefiero no decir"]);
  });
});

describe("[IMP-U4-3] hero de la ficha", () => {
  it("heroFlags: «Falta DNI» con DNI null o vacío; «Import deshecho» solo con el motivo y archivada", () => {
    expect(heroFlags({ documentId: "30111222" }, "full")).toEqual([]);
    expect(heroFlags({ documentId: null }, "full").map((f) => f.label)).toEqual(["Falta DNI"]);
    expect(heroFlags({ documentId: "  " }, "admin").map((f) => f.label)).toEqual(["Falta DNI"]);
    const undone = heroFlags({ documentId: "1", archivedAt: new Date(), archivedReason: "import_undo" }, "full");
    expect(undone).toEqual([{ key: "importUndone", label: "Import deshecho", tip: HERO_FLAG_COPY.importUndoneTipFull }]);
    // Restaurada (el trigger limpia el motivo) o archivada a mano: sin chip.
    expect(heroFlags({ documentId: "1", archivedAt: null, archivedReason: "import_undo" }, "full")).toEqual([]);
    expect(heroFlags({ documentId: "1", archivedAt: new Date(), archivedReason: null }, "full")).toEqual([]);
  });

  it("full: «Falta DNI» e «Import deshecho» al lado del nombre, sexo y otros teléfonos con su link", () => {
    const html = fullHero(fullPatient);
    expect(html).toContain('data-testid="hero-flag-missingDni"');
    expect(html).toContain('data-testid="hero-flag-importUndone"');
    expect(html).toContain(HERO_FLAG_COPY.importUndoneTipFull);
    expect(html).toContain(">Sexo<");
    expect(html).toContain('data-testid="hero-other-phones"');
    expect(html).toContain('href="tel:1144443333"');
    expect(html).toContain('href="tel:+5491122223333"');
    // Sin otros emails no se pinta el dato vacío.
    expect(html).not.toContain('data-testid="hero-other-emails"');
  });

  it("full con DNI y sin datos de M30: nada nuevo en el hero", () => {
    const html = fullHero({
      ...fullPatient,
      documentId: "30111222",
      sex: null,
      otherPhones: [],
      archivedAt: null,
      archivedReason: null,
    } as unknown as PatientWithRelations);
    expect(html).not.toContain("hero-flag-");
    expect(html).not.toContain(">Sexo<");
    expect(html).not.toContain("hero-other-phones");
  });

  it("admin (Secretaria): sexo y otros contactos de la proyección; «Falta DNI» sin DNI", () => {
    const html = wrap(<PatientAdminHero patient={adminPatient} canBook canEdit />);
    expect(html).toContain("Femenino");
    expect(html).toContain('href="mailto:familia@example.com"');
    expect(html).toContain('href="tel:+5491166667777"');
    expect(html).not.toContain("hero-flag-missingDni");
    const noDni = wrap(<PatientAdminHero patient={{ ...adminPatient, documentId: null }} canBook />);
    expect(noDni).toContain('data-testid="hero-flag-missingDni"');
    expect(noDni).toContain(HERO_FLAG_COPY.missingDniTip);
  });

  it("[ZB-7] archivado / «Import deshecho»: sin «Agregar turno»; «Reactivar» queda como acción visible", () => {
    const archived = fullHero(fullPatient); // fullPatient: archivada con motivo import_undo
    expect(archived).not.toContain("/agenda?new=1&amp;patient=");
    expect(archived).toContain(">Reactivar<");
    const active = fullHero({ ...fullPatient, archivedAt: null, archivedReason: null } as unknown as PatientWithRelations);
    expect(active).toContain("/agenda?new=1&amp;patient=");
    const adminArchived = wrap(
      <PatientAdminHero patient={{ ...adminPatient, archivedAt: new Date(), archivedReason: "import_undo" }} canBook canEdit />,
    );
    expect(adminArchived).not.toContain("/agenda?new=1&amp;patient=");
    expect(wrap(<PatientAdminHero patient={adminPatient} canBook canEdit />)).toContain("/agenda?new=1&amp;patient=");
  });

  it("[ZB-16] los chips del hero usan los tonos de la lista (Falta DNI sky, Import deshecho gris), no ámbar", () => {
    const html = fullHero(fullPatient);
    expect(html).toMatch(/data-testid="hero-flag-missingDni" class="k-tag k-tag-sky /);
    expect(html).toMatch(/data-testid="hero-flag-importUndone" class="k-tag k-tag-soft /);
  });

  it("[ZB-18] «Sexo» va después de los otros contactos (no parte el grupo de contacto)", () => {
    const html = wrap(<PatientAdminHero patient={adminPatient} canBook canEdit />);
    expect(html.indexOf(">Sexo<")).toBeGreaterThan(html.indexOf('data-testid="hero-other-emails"'));
    expect(html.indexOf(">Sexo<")).toBeGreaterThan(html.indexOf('data-testid="hero-other-phones"'));
  });

  it("«Prefiero no decir» no se muestra como dato (es la decisión de no darlo)", () => {
    expect(heroSexText("UNDISCLOSED")).toBeNull();
    expect(heroSexText("MALE")).toBe("Masculino");
    expect(heroSexText("otro")).toBeNull();
    expect(heroSexText(null)).toBeNull();
  });
});

describe("[IMP-U4-4] formularios", () => {
  it("«Cargar paciente»: «Sexo» opcional y los dos campos de agregar (sin `name`: no viajan sueltos en el FormData)", () => {
    const html = wrap(<NewPatientModal insurers={[]} onClose={() => {}} />);
    expect(html).toContain("Sexo (opcional)");
    // Sin dato: «Sin especificar» marcada (el campo siempre manda `sex`; `""` = sin dato).
    expect(html).toMatch(/<input type="radio" name="sex"[^>]*checked=""[^>]*value=""/);
    expect(html).toContain("Otros teléfonos");
    expect(html).toContain("Otros emails");
    expect(html).toContain('aria-label="Agregar teléfono"');
    expect(html).toContain('aria-label="Agregar email"');
    expect(html).not.toMatch(/name="otherPhones"|name="otherEmails"/);
  });

  it("«Editar datos» (admin): arranca con el sexo marcado y los chips de la ficha, cada uno con «Quitar»", () => {
    const html = wrap(<EditPatientModal mode="admin" patient={adminPatient} insurers={[]} onClose={() => {}} />);
    expect(html).toMatch(/<input type="radio" name="sex"[^>]*checked=""[^>]*value="FEMALE"/);
    expect(html).not.toMatch(/<input type="radio" name="sex"[^>]*checked=""[^>]*value="MALE"/);
    // GA WA2 · TEL-U-PAT2: el chip del teléfono se muestra con `formatPhone` (antes, el E.164 pelado).
    expect(html).toContain('aria-label="Quitar +54 9 11 6666-7777"');
    expect(html).toContain('aria-label="Quitar familia@example.com"');
  });

  it("«Editar datos» con una proyección vieja (sin los campos de M30) no los muestra: guardar no los borra", () => {
    const { sex: _s, otherPhones: _p, otherEmails: _e, ...old } = adminPatient;
    const html = wrap(<EditPatientModal mode="admin" patient={old} insurers={[]} onClose={() => {}} />);
    expect(html).not.toContain("Sexo (opcional)");
    expect(html).not.toContain("Otros teléfonos");
  });

  it("con 5 otros teléfonos no ofrece agregar y avisa el máximo", () => {
    const five = ["1111111111", "2222222222", "3333333333", "4444444444", "5555555555"];
    const html = wrap(
      <EditPatientModal mode="admin" patient={{ ...adminPatient, otherPhones: five }} insurers={[]} onClose={() => {}} />
    );
    expect(html).not.toContain('aria-label="Agregar teléfono"');
    expect(html).toContain(CONTACT_LIST_COPY.full(5));
  });
});

describe("[IMP-U4-5] actividad del paciente", () => {
  const ev = (action: string, payload: Record<string, unknown> | null = null): ActivityEvent => ({
    id: `e-${action}`,
    action,
    entity: "Patient",
    entityId: "p1",
    createdAt: new Date("2026-11-12T15:00:00Z"),
    actorName: null,
    ip: null,
    payload,
  });

  it.each([
    ["patient.import.fill", null, "Datos completados desde una importación"],
    ["patient.import.reactivate", null, "Reactivado por una importación"],
    ["patient.import.autoAssign", { bookingId: "b1", to: "pr1" }, "Asignado al profesional de su primer turno"],
    ["patient.reassign", { from: null, to: "pr1" }, "Re-asignado a otro profesional"],
    ["patient.reassign", { from: "pr1", to: null }, "Pasado a «Consultorio común»"],
    ["patient.reassign", { from: "pr1", to: "pr2", bulk: true }, "Asignado en lote a un profesional"],
    ["patient.reassign", { from: "pr1", to: null, bulk: true, autoAssignOff: true }, "Pasado a «Consultorio común» en lote"],
  ])("%s %j → «%s»", (action, payload, label) => {
    expect(activityLabel(ev(action, payload))).toBe(label);
    const html = renderToStaticMarkup(<ActivityTimeline events={[ev(action, payload)]} />);
    expect(html).toContain(label);
    expect(html).not.toContain(`>${action}<`);
  });
});

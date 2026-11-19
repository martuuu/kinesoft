// EV1-C2 · copy de Clínica general en pacientes, Configuración, portal y turnero.
//
// Contrato: un consultorio GENERAL no ve «Kine», «kinesiólogo», «por sesión» ni
// el fallback «Kinesiología». CF4 (PRO, decisión de Martin del 09-nov): la PERSONA
// es «Profesional» también en Kinesiología (rótulo del hero, «al profesional» de
// Obras sociales, sin fallback «Kinesiología» en el turnero); «por sesión» sigue. Render real sin
// jsdom con el `TenantModulesProvider` de cada vertical (la app lo monta en el
// AppShell); en el turnero (sin Actor ni provider) la vertical viaja en el
// `clinic`. Se mockean solo las server actions (DB) y la navegación.
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ show: vi.fn(), success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/lib/patients", () => proxy());
vi.mock("@/lib/catalog", () => proxy());
vi.mock("@/lib/insurers", () => proxy());
// BC4 W3 (ARC-U-CONF): el [Deshacer] de archivar importa `restoreArchived` (lib/archive → lib/session usa `cache`).
vi.mock("@/lib/archive", () => ({ restoreArchived: vi.fn(async () => ({ ok: true, data: {} })) }));
vi.mock("@/lib/portal", () => proxy());
vi.mock("@/lib/plans", () => proxy());
vi.mock("@/lib/plans-lifecycle", () => proxy());
vi.mock("@/lib/patient-shares", () => proxy());
vi.mock("@/lib/patient-portal-requests", () => proxy());
vi.mock("@/lib/public-booking", () => ({
  listPublicSlots: vi.fn(async () => []),
  findFirstPublicSlot: vi.fn(async () => null),
  submitPublicBooking: vi.fn(),
}));

import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { modulesFor } from "@/lib/tenant-modules";
import { PatientAdminHero } from "@/components/patients/profile/hero";
import { PatientBasicView } from "@/components/patients/patient-basic-view";
import { InsurersPanel } from "@/components/configuracion/panels/insurers-panel";
import { PractitionerStep } from "@/components/booking/wizard/practitioner-step";
import type { PatientAdminCore } from "@/lib/patients-types";
import type { InsurerRow } from "@/lib/insurers-types";
import type { PublicClinic } from "@/lib/public-booking-types";

const GENERAL = Array.from(modulesFor({ vertical: "GENERAL", plan: "INDIVIDUAL", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const KINE = Array.from(modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] }));
const inV = (mods: typeof GENERAL, node: ReactNode) =>
  renderToStaticMarkup(<TenantModulesProvider modules={mods}>{node}</TenantModulesProvider>);

const admin: PatientAdminCore = {
  id: "pat_1",
  firstName: "Lucía",
  lastName: "Gómez",
  documentId: "30111222",
  email: null,
  phone: null,
  dateOfBirth: null,
  coverage: null,
  emergency: [],
  assignedPractitionerName: "Juan Pérez",
  nextBookingAt: null,
  updatedAt: new Date("2026-09-01T12:00:00Z"),
  selfCreatedAt: null, addressLine: null, addressUnit: null, addressCity: null, addressProvinceCode: null, addressPostalCode: null,
  // BC1 (INT-W3): campos de M30 y del archivo, obligatorios en `PatientAdminCore`.
  sex: null,
  otherPhones: [],
  otherEmails: [],
  archivedAt: null,
  archivedReason: null,
  officeNoteView: null,
  access: "admin",
};

const insurer: InsurerRow = {
  id: "i1",
  name: "OSDE",
  copagoCents: 100000,
  fixedFeeCents: 500000,
  isParticular: false,
  active: true,
  notes: null,
  payerId: null,
  payerName: null,
  patientsCount: 0,
  createdAt: new Date("2026-10-01T12:00:00Z"),
};

describe("[EV1-C2] copy por vertical", () => {
  it("[CF4-PRO1] hero administrativo: «Profesional» en General y en Kine (antes Kine decía «Kine»)", () => {
    const g = inV(GENERAL, <PatientAdminHero patient={admin} canBook={false} />);
    const k = inV(KINE, <PatientAdminHero patient={admin} canBook={false} />);
    expect(g).toContain("Profesional");
    expect(g).not.toMatch(/>Kine</);
    expect(k).not.toMatch(/>Kine</);
    expect(k).toMatch(/>Profesional</);
    expect(g).toContain("Juan Pérez");
  });

  it("vista básica: «otro profesional» en las dos; plan y evolución solo en Kine", () => {
    const patient = { id: "p", firstName: "A", lastName: "B", documentId: null, nextBookingAt: null };
    const g = inV(GENERAL, <PatientBasicView patient={patient} />);
    const k = inV(KINE, <PatientBasicView patient={patient} />);
    for (const html of [g, k]) {
      expect(html).toContain("asignado a otro profesional del consultorio");
      expect(html).not.toMatch(/kinesi[oó]log/i);
    }
    expect(g).not.toContain("plan de tratamiento");
    expect(k).toContain("historia clínica o su plan de tratamiento");
  });

  it("[CF4-PRO1] obras sociales: General «al profesional por turno»; Kine «al profesional por sesión»", () => {
    const g = inV(GENERAL, <InsurersPanel insurers={[insurer]} />);
    const k = inV(KINE, <InsurersPanel insurers={[insurer]} />);
    expect(g).toContain("le abona la prestadora al profesional por turno.");
    expect(g).not.toMatch(/\bkine\b|por sesión/);
    expect(k).toContain("le abona la prestadora al profesional por sesión.");
    expect(k).not.toMatch(/\bal kine\b/);
  });

  // CF (30-oct): acá estaba «check-in del portal: «Tu profesional», sin kinesiólogo». El check-in se borró con la EVA
  // (decisión de Martin §28.1 punto 4); que el portal no lo pinte lo fija `[CF-L3]` en render/portal-sign-in.test.tsx.

  it("[CF4-PRO1] turnero, paso Profesional: sin especialidad no se inventa «Kinesiología» en ninguna vertical", () => {
    const clinic = (vertical?: "GENERAL" | "KINESIOLOGY"): PublicClinic & { vertical?: "GENERAL" | "KINESIOLOGY" } => ({
      slug: "demo",
      name: "Demo",
      legalName: null,
      palette: "sky",
      practitioners: [
        { id: "A", name: "Lic. A", specialty: null, licenseNumber: "123", yearsExp: null },
        { id: "B", name: "Lic. B", specialty: null, licenseNumber: null, yearsExp: null },
      ],
      services: [],
      vertical,
    });
    const props = {
      filters: { insurerId: null, locationId: null },
      onFiltersChange: () => {},
      mode: "pick" as const,
      value: null,
      onPick: () => {},
      onAny: () => {},
    };
    const g = renderToStaticMarkup(<PractitionerStep clinic={clinic("GENERAL")} {...props} />);
    expect(g).not.toContain("Kinesiología");
    expect(g).toContain("MN\u00a0123") /* CF6d ZB-3: espacio duro */;
    for (const v of ["KINESIOLOGY", undefined] as const) {
      const k = renderToStaticMarkup(<PractitionerStep clinic={clinic(v)} {...props} />);
      expect(k).not.toContain("Kinesiología");
      expect(k).toContain("MN\u00a0123") /* CF6d ZB-3: espacio duro */;
    }
  });
});

import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";

/**
 * PP-STAFF2 (W3, plan §33 §5.5) · render del perfil del paciente: domicilio (hero, «Editar», «Cargar paciente»), chip
 * «Creado online», bandeja de pedidos de vínculo (fila 101: los dos emails y la marca) y el Drawer de «Compartir
 * ejercicio». Componentes reales con `renderToStaticMarkup`; se mockean solo el router y las server actions (en un
 * render estático no se invocan: los efectos no corren).
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patients", () => ({
  assignPatientToPractitioner: vi.fn(),
  createPatient: vi.fn(),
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
vi.mock("@/lib/patient-portal-requests", () => ({
  decidePatientPortalRequest: vi.fn(),
  listPatientPortalRequests: vi.fn(async () => ({ ok: true, data: [] })),
  previewPortalRequestImpact: vi.fn(),
  listPortalLinkRequests: vi.fn(async () => ({ ok: true, data: [] })),
  resolvePortalLinkRequest: vi.fn(),
}));
vi.mock("@/lib/patient-exercise-shares", () => ({
  listPatientExerciseShares: vi.fn(async () => ({ ok: true, data: [] })),
  shareExercise: vi.fn(),
  updateExerciseSharePrescription: vi.fn(),
  revokeExerciseShare: vi.fn(),
}));
vi.mock("@/lib/exercises", () => ({ listExercises: vi.fn(async () => []) }));

import { PatientAdminHero } from "@/components/patients/profile/hero";
import { EditPatientModal } from "@/components/patients/profile/edit-patient-drawer";
import { NewPatientModal } from "@/components/patients/new-patient-drawer";
import { PortalLinkRequestsList } from "@/components/patients/profile/portal-link-requests-banner";
import { ExerciseShareDrawer } from "@/components/patients/profile/exercise-shares-panel";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import type { PatientAdminCore } from "@/lib/patients-types";
import type { PortalLinkRequestRow } from "@/lib/portal-link-requests-types";
import type { StaffExerciseShareDTO } from "@/lib/exercise-share-types";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });

function wrap(node: ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={Array.from(KINE)}>{node}</TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
const src = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

const core: PatientAdminCore = {
  id: "pat_1",
  firstName: "Lucía",
  lastName: "Gómez",
  documentId: "30111222",
  email: "lucia@example.com",
  phone: "1155550001",
  dateOfBirth: new Date("1990-03-15T00:00:00Z"),
  coverage: null,
  emergency: [],
  assignedPractitionerName: "Juan Kine",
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
const ADDRESS = {
  addressLine: "Thames 1520",
  addressUnit: "4.° A",
  addressCity: "Rosario",
  addressProvinceCode: "S",
  addressPostalCode: "S2000",
};

describe("[PP-STAFF2-5] hero: domicilio y chip «Creado online»", () => {
  it("con `selfCreatedAt` y domicilio: chip con tooltip (fecha AR) y el domicilio en una línea", () => {
    const html = wrap(
      <PatientAdminHero
        patient={{ ...core, ...ADDRESS, selfCreatedAt: new Date("2026-11-11T00:30:00Z") } as PatientAdminCore}
        canBook={false}
      />
    );
    expect(html).toContain("Creado online");
    expect(html).toMatch(/title="La ficha la creó el paciente al sacar un turno online el 10 de noviembre de 2026/);
    expect(html).toContain("Domicilio");
    expect(html).toContain("Thames 1520, 4.° A · Rosario, Santa Fe · S2000");
  });

  it("sin `selfCreatedAt` ni domicilio: no hay chip ni fila de domicilio", () => {
    const html = wrap(<PatientAdminHero patient={core} canBook={false} />);
    expect(html).not.toContain("Creado online");
    expect(html).not.toContain('data-testid="hero-address"');
  });

  it("el hero completo monta el chip, el domicilio y la bandeja de vínculo (diferida con next/dynamic)", () => {
    const hero = src("components/patients/profile/hero.tsx");
    expect(hero).toMatch(/<SelfCreatedChip at=\{patient\.selfCreatedAt\} \/>/);
    expect(hero).toMatch(/<HeroAddressFact patientId=\{patient\.id\} patient=\{patient\} \/>/);
    expect(hero).toMatch(/import\("\.\/portal-link-requests-banner"\)/);
    expect(hero).not.toMatch(/from "\.\/portal-link-requests-banner"/);
    // Full vincula y descarta; la proyección admin no vincula y descarta con `patients.editAdmin` (fila 64).
    expect(hero).toMatch(/<PortalLinkRequestsBanner patientId=\{patient\.id\} patientEmail=\{patient\.email\} canLink canDismiss \/>/);
    expect(hero).toMatch(/canLink=\{false\} canDismiss=\{canEdit\}/);
    // El first load no trae zod: el hero usa el módulo liviano de display.
    expect(hero).not.toMatch(/from "@\/lib\/patient-address"/);
    expect(src("lib/patient-address-display.ts")).not.toMatch(/from "zod"/);
  });
});

describe("[PP-STAFF2-6] formularios: bloque «Domicilio»", () => {
  it("«Editar paciente» (full) arranca con el domicilio de la ficha y las 24 provincias", () => {
    const html = wrap(
      <EditPatientModal
        patient={{
          id: "pat_1",
          firstName: "Lucía",
          lastName: "Gómez",
          documentId: null,
          email: null,
          phone: null,
          dateOfBirth: null,
          updatedAt: new Date("2026-09-01T12:00:00Z"),
          coverages: [],
          emergency: [],
          assignedPractitionerId: null,
          diagnosisTitle: null,
          diagnosisNote: null,
          notes: null,
          ...ADDRESS,
        } as never}
        insurers={[]}
        practitioners={[]}
        canReassign={false}
        onClose={() => {}}
      />
    );
    expect(html).toContain("Domicilio (opcional)");
    expect(html).toMatch(/name="addressLine"[^>]*value="Thames 1520"|value="Thames 1520"[^>]*name="addressLine"/);
    expect(html).toMatch(/<option value="S"[^>]*selected="">Santa Fe<\/option>/);
    expect((html.match(/<option value="[A-Z]"/g) ?? []).length).toBe(24);
  });

  it("«Editar datos» (admin) SIN columnas de domicilio en la proyección: no muestra el bloque (no lo borraría a ciegas)", () => {
    // Desde H-STAFF2-1 (INT-W3) la proyección `admin` SÍ trae las columnas (el `core` de arriba las tiene en null). El
    // caso «sin columnas» sigue vigente como defensa (un fixture o una proyección futura que no las traiga): se arma
    // sacando las claves, que es lo que llegaba antes del handoff.
    const {
      addressLine: _l,
      addressUnit: _u,
      addressCity: _c,
      addressProvinceCode: _p,
      addressPostalCode: _z,
      ...noCols
    } = core;
    const html = wrap(
      <EditPatientModal mode="admin" patient={noCols as PatientAdminCore} insurers={[]} onClose={() => {}} />
    );
    expect(html).not.toContain("Domicilio (opcional)");
    const withCols = wrap(
      <EditPatientModal mode="admin" patient={{ ...core, ...ADDRESS }} insurers={[]} onClose={() => {}} />
    );
    expect(withCols).toContain("Domicilio (opcional)");
  });

  it("«Cargar paciente» tiene el bloque vacío y el alta manda el domicilio en la misma action", () => {
    const html = wrap(<NewPatientModal insurers={[]} onClose={() => {}} />);
    expect(html).toContain("Domicilio (opcional)");
    expect(html).toContain('name="addressProvinceCode"');
    expect(src("components/patients/new-patient-drawer.tsx")).toMatch(/mode === "admin" \? \{ assignTo \} : undefined,\s*address\.value/);
  });
});

describe("[PP-STAFF2-7] bandeja de pedidos de vínculo (R1, filas 64 y 101)", () => {
  const row = (over: Partial<PortalLinkRequestRow> = {}): PortalLinkRequestRow => ({
    id: "plr_1",
    createdAt: "2026-11-10T15:00:00.000Z",
    account: { email: "otra@cuenta.com", fullName: "Lu G." },
    booking: null,
    emailMatches: false,
    ...over,
  });
  const list = (r: PortalLinkRequestRow, canLink: boolean, canDismiss: boolean, patientEmail: string | null = "lucia@example.com") =>
    wrap(
      <PortalLinkRequestsList
        rows={[r]}
        patientEmail={patientEmail}
        canLink={canLink}
        canDismiss={canDismiss}
        reload={async () => {}}
        error={null}
        setError={() => {}}
      />
    );

  it("muestra el email de la cuenta AL LADO del de la ficha y marca «El email no coincide»", () => {
    const html = list(row(), true, true);
    expect(html).toContain("otra@cuenta.com");
    expect(html).toContain("lucia@example.com");
    expect(html).toContain("El email no coincide con el de la ficha");
    expect(html).toContain(">Vincular<");
    expect(html).toContain(">Descartar<");
  });

  it("con el mismo email no hay marca; sin email en la ficha lo dice", () => {
    expect(list(row({ emailMatches: true, account: { email: "lucia@example.com", fullName: null } }), true, true)).not.toContain(
      "El email no coincide"
    );
    expect(list(row(), true, true, null)).toContain("(la ficha no tiene email)");
  });

  it("Secretaria: ve y descarta, sin «Vincular»; Facturación: solo ve", () => {
    const sec = list(row(), false, true);
    expect(sec).not.toContain(">Vincular<");
    expect(sec).toContain(">Descartar<");
    expect(sec).toContain("hace falta acceso completo");
    const bil = list(row(), false, false);
    expect(bil).not.toContain(">Vincular<");
    expect(bil).not.toContain(">Descartar<");
    expect(bil).toContain("Lo resuelve la recepción o el profesional a cargo.");
  });
});

describe("[PP-STAFF2-8] «Compartir ejercicio»", () => {
  const share: StaffExerciseShareDTO = {
    id: "sh_1",
    exerciseId: "ex_1",
    exerciseName: "Puente de glúteos",
    exerciseArchived: false,
    prescription: { sets: 3, reps: 12, durationSeconds: null, frequency: "3 veces por semana", instructions: "Despacio", weightGrams: null, restSeconds: null },
    sharedAt: "2026-11-10T12:00:00.000Z",
    sharedByName: "Juan Kine",
    revokedAt: null,
    updatedAt: "2026-11-10T12:00:00.000Z",
    publicLink: null,
  };

  it("editar: Drawer con la prescripción cargada y sin buscador", () => {
    const html = wrap(
      <ExerciseShareDrawer
        patientId="pat_1"
        state={{ kind: "edit", row: share }}
        liveExerciseIds={new Set()}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );
    expect(html).toContain("Editar indicación · Puente de glúteos");
    expect(html).toMatch(/value="3 veces por semana"/);
    expect(html).toContain("Despacio");
    expect(html).not.toContain("Buscar en tu biblioteca");
  });

  it("compartir: buscador de la biblioteca y prescripción opcional", () => {
    const html = wrap(
      <ExerciseShareDrawer
        patientId="pat_1"
        state={{ kind: "share" }}
        liveExerciseIds={new Set()}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );
    expect(html).toContain("Buscar en tu biblioteca");
    expect(html).toContain("Indicación (opcional)");
  });

  it("el perfil lo monta diferido, solo en Resumen y con el módulo `ejercicios`; el picker pide solo ejercicios", () => {
    const profile = src("components/patients/patient-profile.tsx");
    expect(profile).toMatch(/import\("@\/components\/patients\/profile\/exercise-shares-panel"\)/);
    expect(profile).not.toMatch(/from "@\/components\/patients\/profile\/exercise-shares-panel"/);
    expect(profile).toMatch(/tab === "resumen" && modules\.has\("ejercicios"\) && <ExerciseSharesPanel/);
    const panel = src("components/patients/profile/exercise-shares-panel.tsx");
    expect(panel).toMatch(/kind: "EXERCISE"/);
    expect(panel).toMatch(/confirm\(COPY\.revokeConfirm/);
  });
});

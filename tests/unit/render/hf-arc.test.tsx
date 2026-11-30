import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

/**
 * [HF-ARC-U1..6] Hotfix del 29-nov (reporte de Martin en prod: «No encuentro, como admin/Secretaría, cómo eliminar un
 * turno o eliminar un paciente»; y «sacar el chip «a cargo» de la columna Profesionales»). Lo de la UI:
 *  - el gate puro `canArchivePatient` (el mismo del server) con las capacidades reales de cada rol;
 *  - la fila `admin` de Pacientes ofrece el menú a quien tiene `patients.editAdmin` (Secretaría, Titular sin agenda) y no
 *    a Facturación; la `basic`, nunca;
 *  - el disparador dice «Eliminar paciente» y la confirmación aclara que va a los archivados y se reactiva;
 *  - `useConfirm` ANTES de la action (antes la fila archivaba sin confirmar si no había módulo de planes).
 * La barrera real la fija `tests/integration/hf-arc.test.ts` con las actions.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patients-bulk-assign", () => ({ bulkAssignPatients: vi.fn() }));
vi.mock("@/lib/patients", () => ({ setPatientArchived: vi.fn() }));

import { PatientsList } from "@/components/patients/patients-list";
import { PatientArchiveButton, PATIENT_ARCHIVE_UI_COPY } from "@/components/patients/patient-archive-flow";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ToastProvider } from "@/components/ui/toast";
import { BulkSelectProvider } from "@/components/patients/bulk-select";
import { modulesFor } from "@/lib/tenant-modules";
import {
  canArchivePatient,
  capabilitiesFor,
  capabilitiesForMember,
  type Capability,
  type PatientAccessLevel,
} from "@/lib/capabilities";
import type { PatientRow } from "@/lib/patients-types";

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });

function wrap(node: ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <TenantModulesProvider modules={Array.from(KINE)}>
        <BulkSelectProvider>{node}</BulkSelectProvider>
      </TenantModulesProvider>
    </ToastProvider>
  );
}

function row(over: Partial<PatientRow> = {}): PatientRow {
  return {
    id: "p1",
    firstName: "Ana",
    lastName: "García",
    email: "ana@example.test",
    phone: "1144445555",
    documentId: "30111222",
    dateOfBirth: new Date("1985-01-20T00:00:00Z"),
    notes: null,
    createdAt: new Date("2026-01-01T12:00:00Z"),
    activeProgramTitle: null,
    sessionsTotal: 0,
    sessionsDone: 0,
    activePlans: [],
    lastVisit: null,
    upcomingAt: null,
    obraSocial: "OSDE",
    access: "admin",
    ...over,
  } as PatientRow;
}

const member = (role: "OWNER" | "ADMIN" | "PRACTITIONER" | "ASSISTANT" | "BILLING", o: { clinical?: boolean; coOwner?: boolean } = {}) =>
  capabilitiesForMember({ role, clinical: o.clinical ?? true, grantSettings: false, grantBilling: false, grantCoOwner: o.coOwner });

describe("[HF-ARC-U1] canArchivePatient = `full`, o `admin` con `patients.editAdmin`", () => {
  // El nivel que cada rol recibe en `patientAccessFor`: los no clínicos son `admin`; los clínicos `full` (supervisión o
  // propio) o `basic` (ajeno).
  const cases: [string, ReadonlySet<Capability>, PatientAccessLevel, boolean][] = [
    ["Secretaría", member("ASSISTANT", { clinical: false }), "admin", true],
    ["Titular sin agenda", member("OWNER", { clinical: false }), "admin", true],
    ["Administrador/a", member("ADMIN", { clinical: false }), "admin", true],
    ["Facturación", member("BILLING", { clinical: false }), "admin", false],
    ["Titular que atiende", member("OWNER"), "full", true],
    ["Co-titular", member("PRACTITIONER", { coOwner: true }), "full", true],
    ["Profesional, su paciente", member("PRACTITIONER"), "full", true],
    ["Profesional, paciente ajeno", member("PRACTITIONER"), "basic", false],
    // Soporte «vale como la Secretaría» para leer, sin `patients.editAdmin` (`memberCapabilitiesForActor`).
    [
      "Soporte",
      new Set([...capabilitiesFor("ASSISTANT")].filter((c) => !c.startsWith("billing.") && c !== "patients.editAdmin")),
      "admin",
      false,
    ],
  ];
  it.each(cases)("%s", (_who, caps, access, expected) => {
    expect(canArchivePatient(caps, access)).toBe(expected);
  });
  it("`none` nunca", () => {
    expect(canArchivePatient(member("OWNER"), "none")).toBe(false);
  });
});

describe("[HF-ARC-U2] fila de Pacientes: el menú sigue al gate", () => {
  const menus = (html: string) => (html.match(/aria-label="Acciones"/g) ?? []).length;
  it("fila `admin`: con `canEditAdmin` (Secretaría) sí; sin él (Facturación) no", () => {
    expect(menus(wrap(<PatientsList rows={[row()]} archived={false} practitionerNames={{}} canEditAdmin />))).toBe(1);
    expect(menus(wrap(<PatientsList rows={[row()]} archived={false} practitionerNames={{}} />))).toBe(0);
  });
  it("fila `basic` nunca; fila `full` siempre", () => {
    const basic = row({ id: "pb", access: "basic", email: null, obraSocial: null });
    const full = row({ id: "pf", access: "full" });
    expect(menus(wrap(<PatientsList rows={[basic]} archived={false} practitionerNames={{}} canEditAdmin />))).toBe(0);
    expect(menus(wrap(<PatientsList rows={[full]} archived={false} practitionerNames={{}} />))).toBe(1);
  });
  it("la selección masiva sigue solo para `full` (no cambió)", () => {
    const html = wrap(<PatientsList rows={[row()]} archived={false} practitionerNames={{}} canEditAdmin />);
    expect(html).not.toContain("Seleccionar paciente");
  });
});

describe("[HF-ARC-U3] copy: «Eliminar paciente» con la aclaración de Archivados", () => {
  it("disparador, confirm y reactivar", () => {
    expect(PATIENT_ARCHIVE_UI_COPY.archiveAction).toBe("Eliminar paciente");
    expect(PATIENT_ARCHIVE_UI_COPY.restoreAction).toBe("Reactivar paciente");
    const msg = PATIENT_ARCHIVE_UI_COPY.archiveMessage("Ana García");
    expect(msg).toContain("Ana García");
    expect(msg).toMatch(/archivados/);
    expect(msg).toContain("reactivar desde Pacientes, en «Ver archivados»");
    expect(msg).toContain("historia clínica");
    for (const v of Object.values(PATIENT_ARCHIVE_UI_COPY)) {
      const s = typeof v === "function" ? v("X") : v;
      expect(s).not.toMatch(/borr|›|→/i);
    }
  });
});

describe("[HF-ARC-U4] el confirm va ANTES de la action (y la fila usa el flujo compartido)", () => {
  it("patient-archive-flow: `await confirm(` antes de `save.run(`; sin confirm del navegador", () => {
    const src = read("components/patients/patient-archive-flow.tsx");
    const body = src.slice(src.indexOf("const start = async"), src.indexOf("const dialog ="));
    expect(body.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(body.indexOf("await confirm(")).toBeLessThan(body.indexOf("save.run("));
    expect(body).toMatch(/if \(!confirm\) return;/);
    expect(src).not.toMatch(/window\.(confirm|alert)/);
  });
  it("patient-row-actions: el ítem sale del copy compartido y dispara el flujo", () => {
    const src = read("components/patients/patient-row-actions.tsx");
    expect(src).toMatch(/PATIENT_ARCHIVE_UI_COPY\.archiveAction/);
    expect(src).toMatch(/flow\.start\(\)/);
    expect(src).not.toMatch(/"Archivar paciente"/);
  });
});

describe("[HF-ARC-U5] PatientArchiveButton (para el perfil `admin`, handoff a hero.tsx)", () => {
  it("vivo: «Eliminar paciente»; archivado: «Reactivar paciente»", () => {
    const live = wrap(<PatientArchiveButton patientId="p1" patientName="Ana García" archived={false} />);
    expect(live).toContain(">Eliminar paciente<");
    const arch = wrap(<PatientArchiveButton patientId="p1" patientName="Ana García" archived />);
    expect(arch).toContain(">Reactivar paciente<");
    expect(arch).not.toContain("Eliminar");
  });
});

describe("[HF-ARC-U6] /pacientes pasa `canEditAdmin` sin soporte", () => {
  it("la página calcula el booleano con `patients.editAdmin` y `!actor.support`", () => {
    const src = read("app/(app)/pacientes/page.tsx");
    expect(src).toMatch(/canEditAdmin=\{caps\.has\("patients\.editAdmin"\) && !actor\.support\}/);
  });
});

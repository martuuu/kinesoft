/**
 * HF-NOTE (29-nov, hotfix de UI post-deploy; ADR-055 «Nota del consultorio»). Bugs que reportó Martin en prod:
 *  1. «Agregar nota» quedaba en el medio del hero: va con las acciones, al lado de «Agregar turno», mismo aspecto que los
 *     secundarios; la nota cargada es un recuadro discreto (recortado a dos renglones, «Ver todo», «Editar»).
 *  2. Drawer: el rótulo repetía el título, el pie era una banda blanca sticky que no llegaba a los bordes y el textarea
 *     era enorme: rótulo solo para el lector, pie como «Editar paciente», textarea de ≈ 7 renglones que crece, ayuda y
 *     contador en la misma línea.
 * Render estático del componente real (hero, bloque, Drawer); se mockean la red (actions), el router y el marco del Drawer.
 */
import React, { type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pacientes/p1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/patients", () => ({
  assignPatientToPractitioner: vi.fn(),
  getPatientAddressOrigin: vi.fn(async () => null),
  sendPatientPortalInvite: vi.fn(),
  setPatientArchived: vi.fn(),
  setPatientCoverage: vi.fn(),
  updatePatient: vi.fn(),
  getPatientBookingsAll: vi.fn(),
  getPatientActivity: vi.fn(async () => []),
}));
vi.mock("@/lib/patient-office-note", () => ({ setPatientOfficeNote: vi.fn() }));
vi.mock("@/components/ui/drawer", () => ({
  DRAWER_FOOTER_ATTR: "data-drawer-footer",
  Drawer: ({ title, children }: { title?: string; children: ReactNode }) => <div data-drawer={title}>{children}</div>,
}));

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import {
  OFFICE_NOTE_CLAMP_CHARS,
  OFFICE_NOTE_UI_COPY,
  officeNoteNeedsMore,
} from "@/components/patients/profile/office-note";
import { OfficeNoteDrawer } from "@/components/patients/profile/office-note-drawer";
import { PatientAdminHero, PatientHero } from "@/components/patients/profile/hero";
import { OFFICE_NOTE_COPY } from "@/lib/patient-office-note-logic";
import type { PatientAdminCore, PatientOfficeNoteView } from "@/lib/patients-types";
import type { PatientWithRelations } from "@/components/patients/profile/types";

const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
const html = (node: ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );

const AT = "2026-11-18T01:30:00.000Z";
const view = (over: Partial<PatientOfficeNoteView> = {}): PatientOfficeNoteView => ({
  text: "Prefiere turnos a la mañana.",
  stamp: AT,
  editedAtIso: AT,
  editedByName: "Laura Pérez",
  ...over,
});

const fullPatient = {
  id: "pat_000000abcdef",
  firstName: "Lucía",
  lastName: "Gómez",
  documentId: "30111222",
  email: null,
  phone: null,
  dateOfBirth: null,
  sex: null,
  otherPhones: [],
  otherEmails: [],
  selfCreatedAt: null,
  userId: null,
  assignedPractitionerId: null,
  archivedAt: null,
  archivedReason: null,
  addressLine: null,
  addressUnit: null,
  addressCity: null,
  addressProvinceCode: null,
  addressPostalCode: null,
  coverages: [],
  bookings: [],
  updatedAt: new Date("2026-09-01T12:00:00Z"),
} as unknown as PatientWithRelations;

const heroFull = (v: PatientOfficeNoteView | null, canEdit: boolean) =>
  html(
    <PatientHero
      patient={fullPatient}
      age={null}
      coverageLabel="Particular"
      plans={[]}
      insurers={[]}
      practitioners={[]}
      canReassign={false}
      plansEnabled={false}
      officeNoteView={v}
      canEditOfficeNote={canEdit}
    />
  );

const admin = (v: PatientOfficeNoteView | null): PatientAdminCore =>
  ({
    id: "pat_000000abcdef",
    firstName: "Lucía",
    lastName: "Gómez",
    documentId: "30111222",
    email: null,
    phone: null,
    dateOfBirth: null,
    coverage: null,
    emergency: [],
    assignedPractitionerName: null,
    nextBookingAt: null,
    updatedAt: new Date("2026-09-01T12:00:00Z"),
    selfCreatedAt: null,
    addressLine: null,
    addressUnit: null,
    addressCity: null,
    addressProvinceCode: null,
    addressPostalCode: null,
    sex: null,
    otherPhones: [],
    otherEmails: [],
    archivedAt: null,
    archivedReason: null,
    officeNoteView: v,
    access: "admin",
  }) as PatientAdminCore;

/** La fila de acciones del hero: desde «Agregar turno» hasta el toggle «⋯». */
function actionRow(out: string): string {
  const i = out.indexOf("Agregar turno");
  return i < 0 ? "" : out.slice(out.lastIndexOf("<a", i), out.indexOf("Más acciones del paciente", i));
}

describe("[HF-NOTE1] «Agregar nota» va en las acciones, al lado de «Agregar turno»", () => {
  it("full sin nota: el botón está entre «Agregar turno» y el «⋯», con el aspecto de los secundarios", () => {
    const out = heroFull(null, true);
    const row = actionRow(out);
    expect(row).toContain('data-testid="office-note-add"');
    expect(row).toContain(OFFICE_NOTE_UI_COPY.add);
    // Mismo aspecto que «Editar» / «Enviar al portal»: ghost, clase `.action` del hero y 12 px / 8×14.
    const btn = row.slice(row.lastIndexOf("<button", row.indexOf("office-note-add")));
    expect(btn).toMatch(/class="[^"]*k-btn-ghost[^"]*"/);
    expect(btn).toMatch(/font-size:12px;padding:8px 14px/);
    // Fuera del «⋯» del celular (`HeroSecondary`): se ve sin abrir el menú.
    expect(out.indexOf("office-note-add")).toBeLessThan(out.indexOf("Más acciones del paciente"));
    // Y no queda un bloque vacío en el medio de los datos.
    expect(out).not.toContain('data-testid="office-note"');
  });

  it("admin: también al lado de «Agregar turno»; Facturación (sin `canBook` ni `canEdit`) igual lo ve", () => {
    const sec = html(<PatientAdminHero patient={admin(null)} canBook canEdit canEditOfficeNote />);
    const iTurno = sec.indexOf("Agregar turno");
    const iNote = sec.indexOf('data-testid="office-note-add"');
    expect(iTurno).toBeGreaterThan(-1);
    expect(iNote).toBeGreaterThan(iTurno);
    expect(iNote).toBeLessThan(sec.indexOf("Editar datos"));
    const billing = html(<PatientAdminHero patient={admin(null)} canBook={false} canEdit={false} canEditOfficeNote />);
    expect(billing).toContain('data-testid="office-note-add"');
  });

  it("con nota (o con su «Borrada por…») no hay botón en las acciones: el recuadro trae el suyo", () => {
    for (const v of [view(), view({ text: null })]) {
      const out = heroFull(v, true);
      expect(out).not.toContain('data-testid="office-note-add"');
      expect(out).toContain('data-testid="office-note"');
    }
    // Sin permiso, nunca.
    expect(heroFull(null, false)).not.toContain('data-testid="office-note-add"');
  });
});

describe("[HF-NOTE2] la nota cargada: recuadro discreto, recortado, con «Editar»", () => {
  it("cabecera de una línea (título · sello · Editar) y el texto debajo", () => {
    const out = heroFull(view(), true);
    const i = out.indexOf('data-testid="office-note"');
    const block = out.slice(out.lastIndexOf("<section", i), out.indexOf("</section>", i));
    const head = block.slice(0, block.indexOf('data-testid="office-note-text"'));
    expect(head).toContain(OFFICE_NOTE_COPY.title);
    expect(head).toContain("Editada por Laura Pérez · 17/11");
    expect(head).toMatch(/<button[^>]*>Editar<\/button>/);
    // Nota corta: sin recorte ni «Ver todo».
    expect(block).not.toContain(OFFICE_NOTE_UI_COPY.more);
  });

  it("nota larga o con saltos: dos renglones y «Ver todo» (sirve también a soporte, que no abre el Drawer)", () => {
    const long = "a".repeat(OFFICE_NOTE_CLAMP_CHARS + 1);
    expect(officeNoteNeedsMore(long)).toBe(true);
    expect(officeNoteNeedsMore("uno\ndos")).toBe(true);
    expect(officeNoteNeedsMore("corta")).toBe(false);
    const ro = heroFull(view({ text: long }), false);
    expect(ro).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Ver todo<\/button>/);
    const i = ro.indexOf('data-testid="office-note"');
    expect(ro.slice(i, ro.indexOf("</section>", i))).not.toContain(">Editar<");
    const css = src("components/patients/profile/office-note.module.css");
    expect(css).toMatch(/\.clamp\s*\{[^}]*-webkit-line-clamp:\s*2/);
  });

  it("CSS: en el celular la nota y el botón son fila entera al final del hero (C-QF-NOTE5)", () => {
    const css = src("components/patients/profile/office-note.module.css");
    const mobile = css.slice(css.indexOf("@media (max-width: 767px)"));
    expect(mobile).toMatch(/\.note,\s*\.addAction\s*\{[^}]*order:\s*9;[^}]*grid-column:\s*1 \/ -1/);
  });
});

describe("[HF-NOTE3] Drawer: sin título repetido, sin banda blanca, textarea razonable", () => {
  const drawer = (current: PatientOfficeNoteView | null) =>
    html(<OfficeNoteDrawer patientId="p1" current={current} onClose={() => {}} onSaved={() => {}} />);

  it("el título queda en el Drawer y el rótulo del textarea es solo para el lector (mismo nombre accesible)", () => {
    const out = drawer(view());
    expect(out).toContain('data-drawer="Nota del consultorio"');
    const label = out.match(/<label[^>]*for="([^"]+)"[^>]*>Nota del consultorio<\/label>/);
    expect(label).not.toBeNull();
    expect(label![0]).toContain('class="k-sr-only"');
    expect(out).toContain(`<textarea id="${label![1]}"`);
  });

  it("textarea: 7 renglones, crece (sin manija), y describe la ayuda y el contador", () => {
    const out = drawer(null);
    const ta = out.match(/<textarea[^>]*>/)![0];
    expect(ta).toContain('rows="7"');
    const [hintId, counterId] = ta.match(/aria-describedby="([^"]+)"/)![1].split(" ");
    expect(out).toContain(`id="${hintId}" class="k-hint">${OFFICE_NOTE_COPY.hint}`);
    expect(out).toMatch(new RegExp(`id="${counterId}"[^>]*>0 / 2\\.000`));
    const css = src("components/patients/profile/office-note.module.css");
    expect(css).toMatch(/\.field \.textarea\s*\{[^}]*max-height:[^}]*resize:\s*none/);
    expect(src("components/patients/profile/office-note-drawer.tsx")).toMatch(/el\.style\.height = `\$\{el\.scrollHeight/);
  });

  it("ayuda y contador en la misma fila", () => {
    const out = drawer(view());
    const row = out.slice(out.indexOf("k-hint") - 200, out.indexOf("/ 2.000") + 10);
    expect(row).toMatch(/helpRow/);
  });

  it("el pie es una fila de botones sin `data-drawer-footer` ni fondo propio (la banda blanca sticky)", () => {
    const out = drawer(view());
    expect(out).not.toContain("data-drawer-footer");
    const css = src("components/patients/profile/office-note.module.css");
    const footer = css.match(/\.footer\s*\{[^}]*\}/)![0];
    expect(footer).not.toMatch(/position:\s*sticky|background/);
    expect(out).toMatch(/<button[^>]*type="button"[^>]*>Cancelar<\/button>/);
    expect(out).toMatch(/<button[^>]*type="submit"[^>]*>Guardar<\/button>/);
  });
});

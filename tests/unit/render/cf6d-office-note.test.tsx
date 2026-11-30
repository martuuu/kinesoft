/**
 * [CF6D-UP1] / [CF6D-UP2] CF6d W3 · QF-UP: la «Nota del consultorio» en el perfil del paciente (C-QF-NOTE4/5, ADR-055).
 *
 * Decisiones de Martin (18-nov) que esto fija:
 *  - se ve SOLO en el perfil, en los tres niveles (`full`, `admin`, `basic`; Secretaria incluida) y la edita todo el que
 *    lo abre; soporte la ve sin «Editar»; el paciente nunca (eso lo custodian `cf6d-office-note-allowlist` y
 *    `cf6d-note-leak`);
 *  - debajo, MUY en chico, «Editada por <nombre> · dd/mm» o «Borrada por <nombre> · dd/mm» (fecha de Argentina);
 *  - editar en un Drawer con dirty-guard, contador de 2000, el hint literal y `useSaveAction` sobre
 *    `setPatientOfficeNote`, con el sello de la vista como CAS (`expectedStamp`).
 *
 * Sin jsdom (molde de `tests/unit/render`): el markup sale de `renderToStaticMarkup` y lo que pasa al guardar se prueba
 * sobre el símbolo real que usa el submit del Drawer (`submitOfficeNote`) con `confirm`, `run` y la action falsos. Se
 * mockean la red (actions), el router y el marco del Drawer; nunca el componente bajo test.
 */
import React, { type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pacientes/p1",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
// `React.cache` solo existe en el runtime de RSC (lo usan lib/session, lib/authz).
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
const action = vi.hoisted(() => ({ setPatientOfficeNote: vi.fn() }));
vi.mock("@/lib/patient-office-note", () => ({ setPatientOfficeNote: action.setPatientOfficeNote }));
// El marco del Drawer (portal, foco, motion) no corre en un render estático: se expone lo que el componente le pasa.
vi.mock("@/components/ui/drawer", () => ({
  DRAWER_FOOTER_ATTR: "data-drawer-footer",
  Drawer: ({ title, dirty, children }: { title?: string; dirty?: boolean; children: ReactNode }) => (
    <div data-drawer={title} data-dirty={String(!!dirty)}>
      {children}
    </div>
  ),
}));

// Capa de datos de la página (frontera con la DB), como `patient-profile-admin`.
const data = vi.hoisted(() => ({ load: vi.fn(), listInsurers: vi.fn() }));
const session = vi.hoisted(() => ({
  support: null as null | { sessionId: string; superadminEmail: string },
  readOnly: null as string | null,
}));
vi.mock("@/lib/patient-profile-loader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/patient-profile-loader")>()),
  loadPatientProfilePage: data.load,
}));
vi.mock("@/lib/plans-read", () => ({ getPatientPlans: vi.fn(), getPatientPlanBalances: vi.fn() }));
vi.mock("@/lib/insurers", () => ({ listInsurers: data.listInsurers }));
vi.mock("@/lib/clinical-notes-read", () => ({ getPatientClinicalSummary: vi.fn() }));
vi.mock("@/lib/rls", () => ({ runWithRls: vi.fn() }));
// GA WA2 (TEL-U-PAT1): las páginas de pacientes leen `whatsAppPatientUiFlags`.
vi.mock("@/lib/whatsapp-patient-ui-internal", () => ({
  tenantWhatsAppActive: async () => false,
  whatsAppPatientUiFlags: async () => ({ active: false, consentDefault: false }),
}));
vi.mock("@/lib/session", () => ({
  getActor: async () => ({
    userId: "u1",
    tenantId: "t1",
    entitlements: { vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false },
    practitionerId: null,
    membership: { role: "ASSISTANT", clinical: false, grantSettings: false, grantBilling: false },
    support: session.support,
    access: "full",
  }),
  // La regla real de C-QF-NOTE5 es `!actor.support && writableError(actor) === null`: acá se simula el modo lectura.
  writableError: () => session.readOnly,
}));
vi.mock("@/lib/authz", async () => {
  const { capabilitiesForMember } = await import("@/lib/capabilities");
  type A = { membership: Parameters<typeof capabilitiesForMember>[0] };
  return {
    getCapabilities: vi.fn(),
    getMemberAccess: async (a: A) => a.membership,
    memberCapabilitiesForActor: async (a: A) => capabilitiesForMember(a.membership),
  };
});

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import {
  OFFICE_NOTE_UI_COPY,
  OfficeNote,
  officeNoteCount,
  officeNoteDirty,
  officeNoteDisplay,
  officeNoteStaleResolved,
  submitOfficeNote,
} from "@/components/patients/profile/office-note";
import { OfficeNoteDrawer } from "@/components/patients/profile/office-note-drawer";
import { PatientAdminHero, PatientHero } from "@/components/patients/profile/hero";
import { PatientBasicView } from "@/components/patients/patient-basic-view";
import { activityLabel } from "@/components/patients/activity-view";
import { OFFICE_NOTE_COPY, OFFICE_NOTE_MAX_CHARS } from "@/lib/patient-office-note-logic";
import type { PatientAdminCore, PatientOfficeNoteView } from "@/lib/patients-types";
import type { PatientWithRelations } from "@/components/patients/profile/types";
import PatientPage from "@/app/(app)/pacientes/[id]/page";

const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>{children}</ConfirmProvider>
    </ToastProvider>
  );
}
const html = (node: ReactNode) => renderToStaticMarkup(<Providers>{node}</Providers>);

// 18-nov 01:30 UTC = 17-nov 22:30 en Argentina: un `getDate()` del host UTC diría 18/11.
const AT = "2026-11-18T01:30:00.000Z";
const NOTE = "Prefiere turnos a la mañana.\nAvisar por WhatsApp el día anterior.";
const view = (over: Partial<PatientOfficeNoteView> = {}): PatientOfficeNoteView => ({
  text: NOTE,
  stamp: AT,
  editedAtIso: AT,
  editedByName: "Laura Pérez",
  ...over,
});

const admin: PatientAdminCore = {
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
  officeNoteView: view(),
  access: "admin",
};

/** Lo que lee el hero `full` (render estático, sin pestañas): el resto de `PatientCore` no se pinta acá. */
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

/** El bloque de la nota (desde su `data-testid` hasta el cierre de su `<section>`). */
function noteBlock(out: string): string {
  const i = out.indexOf('data-testid="office-note"');
  if (i < 0) return "";
  const start = out.lastIndexOf("<section", i);
  return out.slice(start, out.indexOf("</section>", i) + "</section>".length);
}

describe("[CF6D-UP1] «Nota del consultorio»: se ve en los tres niveles, con su sello", () => {
  it("full: título, texto con sus saltos y «Editada por <nombre> · dd/mm» en hora AR; «Editar» si puede", () => {
    const block = noteBlock(heroFull(view(), true));
    expect(block).toContain(">Nota del consultorio<");
    expect(block).toContain(NOTE.replace("\n", "\n")); // el texto va tal cual (los saltos los respeta el CSS)
    expect(block).toContain('data-testid="office-note-text"');
    expect(block).toContain("Editada por Laura Pérez · 17/11");
    expect(block).not.toContain("18/11");
    expect(block).toMatch(/<button[^>]*>Editar<\/button>/);
    expect(block).not.toContain(OFFICE_NOTE_UI_COPY.add);
  });

  it("admin (Secretaria / Facturación): la misma nota debajo de los datos; edita con `canEditOfficeNote`", () => {
    const can = noteBlock(html(<PatientAdminHero patient={admin} canBook={false} canEditOfficeNote />));
    expect(can).toContain("Nota del consultorio");
    expect(can).toContain("Editada por Laura Pérez · 17/11");
    expect(can).toMatch(/<button[^>]*>Editar<\/button>/);
    // El hero admin sin `canEdit` (Facturación) igual edita la nota: no es `patients.editAdmin` (C-QF-NOTE3).
    expect(html(<PatientAdminHero patient={admin} canBook={false} canEdit={false} canEditOfficeNote />)).toMatch(
      /<button[^>]*>Editar<\/button>/
    );
  });

  it("basic: la vista mínima también la muestra (decisión de Martin: la ve todo el que abre el perfil)", () => {
    const out = html(
      <PatientBasicView
        patient={{ id: "p1", firstName: "Lucía", lastName: "Gómez", documentId: null, nextBookingAt: null, officeNoteView: view() }}
        canEditOfficeNote
      />
    );
    const block = noteBlock(out);
    expect(block).toContain("Nota del consultorio");
    expect(block).toContain("Prefiere turnos a la mañana.");
    expect(block).toMatch(/<button[^>]*>Editar<\/button>/);
    // Va antes del «Próximo turno» (debajo de los datos del paciente).
    expect(out.indexOf('data-testid="office-note"')).toBeLessThan(out.indexOf("Próximo turno"));
  });

  it("soporte (o modo lectura): ve la nota y el sello, sin «Editar» ni «Agregar nota»", () => {
    for (const out of [
      heroFull(view(), false),
      html(<PatientAdminHero patient={admin} canBook={false} canEditOfficeNote={false} />),
      html(
        <PatientBasicView
          patient={{ id: "p1", firstName: "L", lastName: "G", documentId: null, nextBookingAt: null, officeNoteView: view() }}
          canEditOfficeNote={false}
        />
      ),
    ]) {
      const block = noteBlock(out);
      expect(block).toContain("Prefiere turnos a la mañana.");
      expect(block).toContain("Editada por Laura Pérez · 17/11");
      expect(block).not.toContain(">Editar<");
      expect(block).not.toContain(OFFICE_NOTE_UI_COPY.add);
    }
  });

  it("«Borrada por <nombre> · dd/mm»: sin texto, con el sello; «Agregar nota» solo si puede editar", () => {
    const cleared = view({ text: null, editedByName: "Juan Kine" });
    const can = noteBlock(heroFull(cleared, true));
    expect(can).toContain("Borrada por Juan Kine · 17/11");
    expect(can).not.toContain('data-testid="office-note-text"');
    expect(can).toMatch(/<button[^>]*>Agregar nota<\/button>/);
    const ro = noteBlock(heroFull(cleared, false));
    expect(ro).toContain("Borrada por Juan Kine · 17/11");
    expect(ro).not.toContain(OFFICE_NOTE_UI_COPY.add);
  });

  it("sin nota y sin sello: «Agregar nota» si puede; nada si no puede", () => {
    // HF-NOTE (29-nov, decisión de Martin): en el hero el vacío ya no es un bloque en el medio de los datos; es el botón
    // «Agregar nota» de las acciones (al lado de «Agregar turno»), que cubre `[HF-NOTE*]`. Acá: sin bloque y con botón.
    const out = heroFull(null, true);
    expect(out).not.toContain('data-testid="office-note"');
    expect(out).toMatch(/<button[^>]*data-testid="office-note-add"[^>]*>[\s\S]*?Agregar nota<\/button>/);
    expect(out).not.toContain("Editada");
    expect(heroFull(null, false)).not.toContain('data-testid="office-note"');
    expect(heroFull(null, false)).not.toContain('data-testid="office-note-add"');
    expect(officeNoteDisplay(null, false)).toEqual({ kind: "none" });
    expect(officeNoteDisplay(null, true)).toEqual({ kind: "empty" });
  });

  it("sin nombre del editor (membresía que ya no está): «Editada · dd/mm», sin inventar autor", () => {
    expect(noteBlock(heroFull(view({ editedByName: null }), false))).toContain("Editada · 17/11");
  });

  it("el texto se pinta con `white-space: pre-wrap` y el sello en chico y secundario (CSS de la nota)", () => {
    const css = src("components/patients/profile/office-note.module.css");
    expect(css).toMatch(/\.text\s*\{[^}]*white-space:\s*pre-wrap/);
    expect(css).toMatch(/\.stamp\s*\{[^}]*font-size:\s*1[01](\.\d+)?px/);
    expect(css).toMatch(/\.stamp\s*\{[^}]*color:\s*var\(--navy-(300|500)\)/);
    // Breakpoint crudo solo 767 (el ratchet de tier prohíbe 1023/1024 crudos).
    expect(css).not.toMatch(/10(23|24)px/);
  });

  it("Actividad: «Nota del consultorio actualizada» para `patient.officeNote.update` (sin texto en el payload)", () => {
    expect(
      activityLabel({ action: "patient.officeNote.update", payload: { length: 42, cleared: false, source: "profile" } })
    ).toBe("Nota del consultorio actualizada");
  });
});

describe("[CF6D-UP1] la página calcula `canEditOfficeNote = !actor.support && writableError(actor) === null`", () => {
  beforeEach(() => {
    data.load.mockReset();
    data.listInsurers.mockReset().mockResolvedValue([]);
    session.support = null;
    session.readOnly = null;
  });
  const loadAdmin = () =>
    data.load.mockResolvedValue({
      access: "admin",
      core: admin,
      bookingsPage: { rows: [], hasMore: false, nextCursor: null },
      plans: null,
      balances: null,
    });
  const loadBasic = () =>
    data.load.mockResolvedValue({
      access: "basic",
      core: { id: admin.id, firstName: "Lucía", lastName: "Gómez", documentId: null, nextBookingAt: null, officeNoteView: view(), access: "basic" },
    });

  it("Secretaria (admin) puede editar; con sesión de soporte la ve sin «Editar»", async () => {
    loadAdmin();
    expect(noteBlock(html(await PatientPage({ params: { id: admin.id } })))).toMatch(/<button[^>]*>Editar<\/button>/);
    session.support = { sessionId: "s1", superadminEmail: "soporte@example.com" };
    const block = noteBlock(html(await PatientPage({ params: { id: admin.id } })));
    expect(block).toContain("Prefiere turnos a la mañana.");
    expect(block).not.toContain(">Editar<");
  });

  it("consultorio en solo lectura: la ve sin «Editar» (basic)", async () => {
    loadBasic();
    expect(noteBlock(html(await PatientPage({ params: { id: admin.id } })))).toMatch(/<button[^>]*>Editar<\/button>/);
    session.readOnly = "El consultorio está en modo lectura.";
    const block = noteBlock(html(await PatientPage({ params: { id: admin.id } })));
    expect(block).toContain("Editada por Laura Pérez · 17/11");
    expect(block).not.toContain(">Editar<");
  });

  it("la rama full baja el mismo `canEditOfficeNote` al perfil, y la página no nombra la vista (C-QF-NOTE8)", () => {
    const page = src("app/(app)/pacientes/[id]/page.tsx");
    expect(page).toMatch(/const canEditOfficeNote = !actor\.support && writableError\(actor\) === null;/);
    expect(page.match(/canEditOfficeNote=\{canEditOfficeNote\}/g)?.length).toBe(3);
    expect(page).not.toMatch(/\bofficeNoteView\b/);
    const profile = src("components/patients/patient-profile.tsx");
    expect(profile).toMatch(/<PatientHero[\s\S]*?officeNoteView=\{patientCore\.officeNoteView \?\? null\}/);
    expect(profile).toMatch(/<PatientAdminHero[\s\S]*?canEditOfficeNote=\{canEditOfficeNote\}/);
  });
});

describe("[CF6D-UP2] editar: Drawer con dirty-guard, contador, `useSaveAction` y el sello como CAS", () => {
  const drawer = (current: PatientOfficeNoteView | null) =>
    html(<OfficeNoteDrawer patientId="p1" current={current} onClose={() => {}} onSaved={() => {}} />);

  it("el Drawer: título, textarea con la nota, hint literal, contador de 2000 y Guardar/Cancelar; arranca sin cambios", () => {
    const out = drawer(view());
    expect(out).toContain('data-drawer="Nota del consultorio"');
    expect(out).toContain('data-dirty="false"');
    expect(out).toMatch(/<textarea[^>]*>Prefiere turnos a la mañana\.\nAvisar por WhatsApp el día anterior\.<\/textarea>/);
    expect(out).toContain(OFFICE_NOTE_COPY.hint);
    expect(out).toContain("Nota interna del equipo: el paciente no la ve. No es historia clínica: lo clínico va en las fichas.");
    // ZB-2: con separador de miles («2.000»), como el Drawer del import.
    expect(out).toContain(`${[...NOTE].length} / 2.000`);
    expect(out).toMatch(/<button[^>]*type="button"[^>]*>Cancelar<\/button>/);
    expect(out).toMatch(/<button[^>]*type="submit"[^>]*>Guardar<\/button>/);
    // Sin nota todavía: textarea vacío, «0 / 2.000».
    const empty = drawer(null);
    expect(empty).toMatch(/<textarea[^>]*><\/textarea>/);
    expect(empty).toContain("0 / 2.000");
    expect(OFFICE_NOTE_MAX_CHARS).toBe(2000);
    // ZB-2: el textarea se llama «Nota del consultorio» (como en el Drawer del import), no «Nota» a secas.
    expect(out).toMatch(/<label[^>]*>Nota del consultorio<\/label>/);
  });

  it("dirty-guard: compara la nota NORMALIZADA (lo que guardaría el server) contra la que se abrió", () => {
    expect(officeNoteDirty(NOTE, NOTE)).toBe(false);
    expect(officeNoteDirty(`  ${NOTE.replace("\n", "\r\n")}  `, NOTE)).toBe(false); // CRLF y espacios: no es cambio
    expect(officeNoteDirty("", null)).toBe(false);
    expect(officeNoteDirty("   \n ", null)).toBe(false);
    expect(officeNoteDirty("Otra cosa", NOTE)).toBe(true);
    expect(officeNoteDirty("", NOTE)).toBe(true); // vaciar = borrar
    expect(officeNoteDirty("x".repeat(OFFICE_NOTE_MAX_CHARS + 1), null)).toBe(true);
  });

  it("contador en code points (como el CHECK de M40): un emoji cuenta 1; más de 2000 = pasado", () => {
    expect(officeNoteCount("")).toEqual({ count: 0, over: false });
    expect(officeNoteCount("hola 👋")).toEqual({ count: 6, over: false });
    expect(officeNoteCount("x".repeat(OFFICE_NOTE_MAX_CHARS))).toEqual({ count: OFFICE_NOTE_MAX_CHARS, over: false });
    expect(officeNoteCount("x".repeat(OFFICE_NOTE_MAX_CHARS + 1))).toEqual({ count: OFFICE_NOTE_MAX_CHARS + 1, over: true });
  });

  type Run = Parameters<typeof submitOfficeNote>[0]["run"];
  const fakeRun = (log: string[]): Run =>
    (async (fn: () => Promise<unknown>, opts?: { key?: string; errorTo?: string }) => {
      log.push(`run:${opts?.key}:${opts?.errorTo}`);
      const r = (await fn()) as { ok: boolean; data?: unknown; error?: string };
      return r.ok ? { kind: "ok", data: r.data } : { kind: "rejected", error: r.error };
    }) as unknown as Run;

  it("guarda con `useSaveAction` (`run`) y manda el sello de la vista abierta como `expectedStamp` (CAS)", async () => {
    const log: string[] = [];
    const saved = { officeNoteView: view({ text: "Nueva", stamp: "2026-11-18T12:00:00.000Z" }) };
    const act = vi.fn(async () => ({ ok: true as const, data: saved }));
    const out = await submitOfficeNote({
      patientId: "p1",
      draft: "Nueva",
      baseStamp: AT,
      hadText: true,
      confirm: async () => {
        log.push("confirm");
        return true;
      },
      run: fakeRun(log),
      action: act,
    });
    expect(act).toHaveBeenCalledWith({ patientId: "p1", note: "Nueva", expectedStamp: AT });
    expect(log).toEqual(["run:office-note:inline"]); // no borra: sin confirmación
    expect(out).toEqual({ next: "close", data: saved });
  });

  it("primera nota: `expectedStamp: null` (la ficha nunca tuvo sello)", async () => {
    const act = vi.fn(async () => ({ ok: true as const, data: { officeNoteView: view() } }));
    await submitOfficeNote({ patientId: "p1", draft: NOTE, baseStamp: null, hadText: false, confirm: async () => true, run: fakeRun([]), action: act });
    expect(act).toHaveBeenCalledWith({ patientId: "p1", note: NOTE, expectedStamp: null });
  });

  it("CAS perdido: el error «Alguien cambió la nota…» deja el Drawer abierto y pide recargar", async () => {
    const act = vi.fn(async () => ({ ok: false as const, error: OFFICE_NOTE_COPY.stale }));
    const out = await submitOfficeNote({ patientId: "p1", draft: "Mía", baseStamp: AT, hadText: true, confirm: async () => true, run: fakeRun([]), action: act });
    expect(out).toEqual({ next: "stay", stale: true });
    const other = vi.fn(async () => ({ ok: false as const, error: OFFICE_NOTE_COPY.tooLong }));
    expect(
      await submitOfficeNote({ patientId: "p1", draft: "x", baseStamp: AT, hadText: true, confirm: async () => true, run: fakeRun([]), action: other })
    ).toEqual({ next: "stay", stale: false });
  });

  it("después de «Recargar», la versión nueva (otro sello) pasa a ser la base del próximo Guardar", () => {
    const fresh = view({ text: "La de otro", stamp: "2026-11-18T13:00:00.000Z", editedByName: "Juan Kine" });
    expect(officeNoteStaleResolved(AT, view())).toBe(false); // todavía no llegó la recarga
    expect(officeNoteStaleResolved(AT, fresh)).toBe(true);
    expect(officeNoteStaleResolved(null, fresh)).toBe(true); // otro escribió la primera nota
    expect(officeNoteStaleResolved(AT, null)).toBe(true);
  });

  it("borrar (dejarla vacía) pregunta ANTES de guardar; si cancela no llama a la action", async () => {
    const log: string[] = [];
    const asked: ConfirmOptions[] = [];
    const act = vi.fn(async () => ({ ok: true as const, data: { officeNoteView: view({ text: null }) } }));
    const confirm = async (o: ConfirmOptions) => {
      asked.push(o);
      log.push("confirm");
      return false;
    };
    expect(
      await submitOfficeNote({ patientId: "p1", draft: "  \n", baseStamp: AT, hadText: true, confirm, run: fakeRun(log), action: act })
    ).toEqual({ next: "cancelled" });
    expect(act).not.toHaveBeenCalled();
    expect(asked[0]?.tone).toBe("danger");
    const ok = async (o: ConfirmOptions) => {
      log.push("confirm");
      return !!o;
    };
    await submitOfficeNote({ patientId: "p1", draft: "", baseStamp: AT, hadText: true, confirm: ok, run: fakeRun(log), action: act });
    expect(log).toEqual(["confirm", "confirm", "run:office-note:inline"]);
    expect(act).toHaveBeenCalledWith({ patientId: "p1", note: "", expectedStamp: AT });
  });

  it("el Drawer usa `useSaveAction`, el `dirty` del helper, `useConfirm` y recarga con el router (fuente)", () => {
    const d = src("components/patients/profile/office-note-drawer.tsx");
    expect(d).toMatch(/useSaveAction\(/);
    expect(d).toMatch(/<Drawer[\s\S]*?dirty=\{dirty\}/);
    expect(d).toMatch(/const dirty = officeNoteDirty\(/);
    expect(d).toMatch(/submitOfficeNote\(\{[\s\S]*?run: save\.run[\s\S]*?action: setPatientOfficeNote/);
    expect(d).toMatch(/router\.refresh\(\)/);
    expect(d).not.toMatch(/window\.(confirm|alert)/);
    // La vista solo se nombra en los 4 componentes del perfil (C-QF-NOTE8, LEAK3): el Drawer recibe `current`.
    expect(d).not.toMatch(/\bofficeNoteView\b/);
    expect(d).not.toMatch(/\bofficeNote\b/);
  });

  it("bundle: el Drawer (y la action) bajan en un chunk aparte; la nota solo entra por el perfil, nunca por /agenda", () => {
    const n = src("components/patients/profile/office-note.tsx");
    expect(n).toMatch(/dynamic\(\s*\(\) => loadOfficeNoteDrawer\(\)/);
    expect(n).toMatch(/import\("\.\/office-note-drawer"\)/);
    // Solo el TIPO de la action (se borra al compilar): un import de valor la metería en el first load del perfil.
    expect(n).toMatch(/import type \{ setPatientOfficeNote \} from "@\/lib\/patient-office-note";/);
    expect(n).not.toMatch(/^import \{[^}]*\} from "@\/lib\/patient-office-note";/m);
    expect(n).not.toMatch(/from "@\/components\/ui\/drawer"/);
    const importers = ["components/patients/profile/hero.tsx", "components/patients/patient-basic-view.tsx"];
    for (const f of importers) expect(src(f)).toMatch(/from "@\/components\/patients\/profile\/office-note"|from "\.\/profile\/office-note"|from "\.\/office-note"/);
  });

  it("después de guardar, la nota se pinta con lo que devolvió la action (sin esperar el refresh)", () => {
    const n = src("components/patients/profile/office-note.tsx");
    expect(n).toMatch(/onSaved=\{\(d\) => \{[\s\S]*?setView\(d\.officeNoteView\)/);
  });
});

import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

// BC2 · W3 · U-AG (C-HCR9): la agenda y el Inicio con la HC por registro. El server ya manda el texto del turno
// nulificado (`listAgendaBookings`: `clinicalHidden` = LEER, `clinicalWritable` = ESCRIBIR, R-AG); acá se fija que la UI
// (1) no abra la escritura por su cuenta, (2) muestre el texto SOLO LECTURA a quien lo lee por un atajo AUTHOR, (3) no
// delate con placeholders que hay algo oculto, (4) en el alta ofrezca título/descripción/notas solo si el turno es del
// actor (el server autocompleta con el resumen del profesional del turno, [HCR-D1]) y (5) «Usar como mi diagnóstico»
// escriba el resumen de quien lo usa, dentro de los topes del CHECK de M32 (HCR-R-PAT-H4). Render real sin jsdom,
// como el resto de `tests/unit/render`; se mockean solo las server actions y los hooks de toast/confirm.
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
vi.mock("@/lib/booking-share-actions", () => ({ getPatientShareContact: async () => ({ status: "hidden" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/plans-move", () => proxy());
vi.mock("@/lib/plans-read", () => proxy());
vi.mock("@/lib/plans-adopt", () => proxy());
vi.mock("@/lib/plans-edit", () => proxy());
vi.mock("@/lib/sessions", () => proxy());
vi.mock("@/lib/patients", () => proxy());
vi.mock("@/lib/diagnosis", () => proxy());
vi.mock("@/lib/availability-actions", () => proxy());
vi.mock("@/lib/time-blocks", () => proxy());
vi.mock("@/lib/session", () => proxy());
vi.mock("@/lib/search", () => proxy());

import { BookingDrawer } from "@/components/agenda/booking-drawer";
import { EditDetailsForm } from "@/components/agenda/booking-drawer/edit-details-form";
import { BillingRows } from "@/components/agenda/booking-drawer/billing-rows";
import { bookingDrawerAccess, type DrawerBooking } from "@/components/agenda/booking-drawer/types";
import { MY_DIAGNOSIS_COPY, diagnosisPayloadFromBooking } from "@/components/agenda/booking-drawer/diagnosis-payload";
import { BookingModal } from "@/components/agenda/booking-modal";
import { RecentPatients } from "@/components/dashboard/recent-patients";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { capabilitiesFor } from "@/lib/capabilities";
import { CLINICAL_SUMMARY_MAX } from "@/lib/patient-clinical-summary-types";
import { modulesFor } from "@/lib/tenant-modules";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const kine = (n: ReactNode) => renderToStaticMarkup(<TenantModulesProvider modules={KINE}>{n}</TenantModulesProvider>);
const PRACTITIONER = [...capabilitiesFor("PRACTITIONER")];
const OWNER = [...capabilitiesFor("OWNER")];
const practitionerCaps = capabilitiesFor("PRACTITIONER");

const SENTINEL = "HCR-SENTINEL-bookingText-p2";

function booking(over: Partial<DrawerBooking> = {}): DrawerBooking {
  return {
    id: "b1",
    scheduledFor: "2026-11-16T12:00:00.000Z",
    durationMin: 45,
    status: "CONFIRMED",
    serviceName: "Kinesio",
    serviceColor: "#3b82f6",
    practitionerId: "p2",
    patientId: "pt1",
    patientName: "Juana Gómez",
    patientCondition: null,
    obraSocial: "OSDE",
    copagoCents: 150000,
    updatedAt: "2026-11-16T11:00:00.000Z",
    notes: `${SENTINEL} nota`,
    title: `${SENTINEL} título`,
    description: `${SENTINEL} descripción`,
    patientAccess: "full",
    ...over,
  };
}

/** Lo que manda el server a quien tiene DATOS (`full`) pero el turno es de otro profesional sin compartir (C-HCR9). */
const foreignRow = booking({
  title: null,
  description: null,
  notes: null,
  clinicalHidden: true,
  canOperate: true,
  clinicalWritable: false,
});
/** Atajo AUTHOR del profesional del turno hacia quien mira: lee, no escribe (HCR-R-AG-H1). */
const authorShortcutRow = booking({ clinicalHidden: false, canOperate: true, clinicalWritable: false });

const editForm = (b: DrawerBooking, clinicalWritable: boolean, notesWritable: boolean) =>
  kine(
    <EditDetailsForm
      booking={b}
      clinicalWritable={clinicalWritable}
      notesWritable={notesWritable}
      values={{ duration: 45, title: b.title ?? "", description: b.description ?? "", notes: b.notes ?? "" }}
      pending={false}
      conflict={null}
      onPatientChange={() => {}}
      onChange={() => {}}
      onApplyAsPatientDiagnosis={() => {}}
      onSubmit={() => {}}
      onForce={() => {}}
      onDismissConflict={() => {}}
    />
  );

describe("[HCR-UAG1] bookingDrawerAccess: con paciente, sin `clinicalWritable` del server queda cerrado", () => {
  it("[HCR-UAG1] `full` (DATOS) + clinical.read ya no abre el texto de un turno sin el permiso del server", () => {
    // Antes: `!clinicalHidden && canWriteClinical(caps, "full")` → true (abría el texto de un turno ajeno).
    expect(bookingDrawerAccess(booking(), practitionerCaps).clinicalWritable).toBe(false);
    expect(bookingDrawerAccess(booking(), practitionerCaps).notesWritable).toBe(false);
  });

  it("[HCR-UAG1b] el server manda: `clinicalWritable: true` escribe; `false` no, aunque lea (atajo AUTHOR)", () => {
    expect(bookingDrawerAccess(booking({ clinicalWritable: true }), practitionerCaps).clinicalWritable).toBe(true);
    expect(bookingDrawerAccess(authorShortcutRow, practitionerCaps)).toMatchObject({
      clinicalWritable: false,
      notesWritable: false,
      canOperate: true,
    });
  });

  it("[HCR-UAG1c] guest (sin paciente) no es HC: el fallback de siempre (clinical.read escribe el título)", () => {
    const guest = booking({ patientId: null, patientAccess: "none", patientName: "Invitado" });
    expect(bookingDrawerAccess(guest, practitionerCaps).clinicalWritable).toBe(true);
  });
});

describe("[HCR-UAG2] drawer: texto ajeno oculto sin placeholders; atajo AUTHOR en solo lectura", () => {
  it("[HCR-UAG2] turno ajeno: sin filas de Diagnóstico/Descripción/Notas ni avisos de «oculto»", () => {
    const html = kine(<BillingRows booking={foreignRow} />);
    expect(html).not.toContain(SENTINEL);
    expect(html).not.toContain("Diagnóstico");
    expect(html).not.toContain("Descripción");
    expect(html).not.toContain("Notas");
    expect(html).not.toMatch(/oculto|sin acceso|no podés ver|privad/i);
  });

  it("[HCR-UAG2b] el drawer entero de un turno ajeno no delata texto oculto ni ofrece «Últimos turnos»", () => {
    const html = kine(
      <BookingDrawer booking={foreignRow} onClose={() => {}} onSaved={() => {}} capabilities={PRACTITIONER} />
    );
    expect(html).not.toContain(SENTINEL);
    expect(html).not.toMatch(/oculto|no podés ver|privad/i);
    expect(html).not.toContain("Últimos turnos");
  });

  it("[HCR-UAG2c] atajo AUTHOR: el texto se lee en las filas, pero el form Editar no tiene sus campos", () => {
    const rows = kine(<BillingRows booking={authorShortcutRow} />);
    expect(rows).toContain(`${SENTINEL} título`);
    const a = bookingDrawerAccess(authorShortcutRow, practitionerCaps);
    const form = editForm(authorShortcutRow, a.clinicalWritable, a.notesWritable);
    expect(form).not.toContain("Título (diagnóstico)");
    expect(form).not.toContain(MY_DIAGNOSIS_COPY.button);
    expect(form).not.toContain(">Notas<");
    expect(form).not.toContain(SENTINEL);
  });
});

describe("[HCR-UAG3] «Usar como mi diagnóstico»: escribe el resumen de quien lo usa, dentro de los topes", () => {
  it("[HCR-UAG3] el botón y el aviso hablan de TU diagnóstico (C-HCR9: ya no es «el del paciente»)", () => {
    const html = editForm(booking({ practitionerId: "p1" }), true, true);
    expect(html).toContain(MY_DIAGNOSIS_COPY.button);
    expect(html).not.toContain("Usar como diagnóstico del paciente");
    expect(html).not.toContain("se autocompleta del paciente");
    expect(MY_DIAGNOSIS_COPY.success).toBe("Tu diagnóstico del paciente quedó actualizado");
  });

  it("[HCR-UAG3b] recorta a 80 / 2000 (CHECK de M32) con «…», sin partir un emoji, y avisa", () => {
    const longTitle = `${"a".repeat(78)}😀😀 resto`;
    const p = diagnosisPayloadFromBooking(longTitle, "b".repeat(2500));
    expect(p.title.length).toBeLessThanOrEqual(CLINICAL_SUMMARY_MAX.diagnosisTitle);
    expect(p.title.endsWith("…")).toBe(true);
    expect(p.title).not.toMatch(/[\uD800-\uDBFF]…$/);
    expect(p.note.length).toBeLessThanOrEqual(CLINICAL_SUMMARY_MAX.diagnosisNote);
    expect(p.note.endsWith("…")).toBe(true);
    expect(p.clipped).toBe(true);
  });

  it("[HCR-UAG3c] dentro de los topes no toca nada", () => {
    expect(diagnosisPayloadFromBooking("Lumbalgia", "Dolor lumbar")).toEqual({
      title: "Lumbalgia",
      note: "Dolor lumbar",
      clipped: false,
    });
    const exact = "x".repeat(CLINICAL_SUMMARY_MAX.diagnosisTitle);
    expect(diagnosisPayloadFromBooking(exact, "").title).toBe(exact);
  });
});

describe("[HCR-UAG4] alta: título/descripción/notas solo si el turno es de quien lo carga (C-HCR9)", () => {
  const props = {
    services: [{ id: "s1", name: "Kinesio", durationMin: 45, priceCents: 0, color: null }],
    patients: [{ id: "pt1", name: "Juana Gómez" }],
    insurers: [],
    onClose: () => {},
    onSaved: () => {},
    defaultISO: "2026-11-16T12:00:00.000Z",
    defaultPatientId: "pt1",
  };

  it("[HCR-UAG4] el profesional elegido es el del actor: campos con el autocompletado de SU diagnóstico", () => {
    const html = kine(
      <BookingModal
        {...props}
        practitioners={[{ id: "p1", name: "Ana Pérez" }]}
        defaultPractitionerId="p1"
        viewerPractitionerId="p1"
        capabilities={OWNER}
      />
    );
    expect(html).toContain("Título (diagnóstico)");
    expect(html).toContain("Vacío = tu diagnóstico del paciente");
    expect(html).not.toContain("Vacío = el diagnóstico del paciente");
  });

  it("[HCR-UAG4b] turno de otro profesional: sin los campos de texto y sin placeholder que delate algo", () => {
    const html = kine(
      <BookingModal
        {...props}
        practitioners={[
          { id: "p1", name: "Ana Pérez" },
          { id: "p2", name: "Bruno Díaz" },
        ]}
        defaultPractitionerId="p2"
        viewerPractitionerId="p1"
        capabilities={OWNER}
      />
    );
    expect(html).not.toContain("Título (diagnóstico)");
    expect(html).not.toContain("Descripción (diagnóstico)");
    expect(html).not.toMatch(/name="(title|description|notes)"/);
    expect(html).not.toMatch(/diagnóstico del paciente/);
  });

  it("[HCR-UAG4c] sin profesional propio (Secretaria con clinical.read no aplica; Titular sin agenda): sin campos con paciente", () => {
    const html = kine(
      <BookingModal
        {...props}
        practitioners={[{ id: "p2", name: "Bruno Díaz" }]}
        defaultPractitionerId="p2"
        viewerPractitionerId={null}
        capabilities={OWNER}
      />
    );
    expect(html).not.toContain("Título (diagnóstico)");
  });
});

describe("[HCR-UAG5] Inicio · Recientes: sin afirmar que no hay diagnóstico (puede ser de otro autor)", () => {
  const row = {
    id: "pt1",
    name: "Ana Pérez",
    cond: "",
    sessionsDone: 1,
    sessionsTotal: 10,
    nextBookingId: null,
    nextBookingAt: null,
    nextBookingUpdatedAt: null,
    access: "full" as const,
  };

  it("[HCR-UAG5] `cond: \"\"` → «Sin diagnóstico», nunca «Sin diagnóstico cargado»", () => {
    const html = renderToStaticMarkup(<RecentPatients items={[row]} />);
    expect(html).toContain("Sin diagnóstico");
    expect(html).not.toContain("Sin diagnóstico cargado");
  });

  it("[HCR-UAG5b] la condición visible se muestra tal cual; `basic` no muestra nada clínico", () => {
    const html = renderToStaticMarkup(
      <RecentPatients items={[{ ...row, cond: "Lumbalgia" }, { ...row, id: "pt2", name: "Bea Ruiz", access: "basic" as const, cond: "" }]} />
    );
    expect(html).toContain("Lumbalgia");
    expect(html).toContain("Acceso básico");
  });
});

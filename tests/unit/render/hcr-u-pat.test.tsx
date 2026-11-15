import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";

/**
 * BC2 W3 · U-PAT · UI de la historia clínica por autor en el perfil del paciente (ADR-046, decisiones 1 y 8 de Martin;
 * C-HCR2, C-HCR5, C-HCR10, D-HCR-2). Componentes reales con `renderToStaticMarkup`; solo se mockean el router y las
 * server actions (no se invocan en un render estático). La lógica pura va aparte.
 *
 *  - «Compartir mi historia clínica con…» (atajo AUTHOR): solo para quien lee HC y atiende; lista SOLO lo suyo; revocar
 *    con dos `useConfirm` antes del `save.run` (D-HCR-2); diferido (no entra al first load de `/pacientes/[id]`).
 *  - Resumen: «Mi diagnóstico» = el resumen de quien mira; los de otros autores (que el server dejó pasar) aparte, con
 *    su autor.
 *  - «Nuevo paciente» / «Editar paciente»: los campos clínicos son el resumen PROPIO («Mi diagnóstico», «Mis notas
 *    generales»), con los topes de M32 frenados en el cliente.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patients", () => ({
  assignPatientToPractitioner: vi.fn(),
  createPatient: vi.fn(),
  setPatientCoverage: vi.fn(),
  setPatientDefaultCopago: vi.fn(),
  updatePatient: vi.fn(),
}));
vi.mock("@/lib/clinical-grants", () => ({
  listPatientClinicalGrants: vi.fn(),
  revokeAllClinicalGrants: vi.fn(),
  shareAuthorClinicalRecord: vi.fn(),
}));
vi.mock("@/lib/catalog", () => ({ listPayerPlans: vi.fn(async () => []), proposePayerPlan: vi.fn() }));

import { SharePatientButton } from "@/components/patients/share-patient-button";
import { SharePatientPanel } from "@/components/patients/share-patient-panel";
import {
  SHARE_MY_HC_COPY,
  addableRecipients,
  canShareMyHc,
  hasOtherPractitioners,
  myShareRows,
  revokeConfirmCopy,
  revokeIncludesRecords,
  revokeRecordsConfirmCopy,
} from "@/components/patients/share-patient-logic";
import {
  ResumenView,
  RESUMEN_COPY,
  otherAuthorSummaries,
  summaryAuthorLabel,
} from "@/components/patients/profile/views/resumen-view";
import { NewPatientModal } from "@/components/patients/new-patient-drawer";
import { EditPatientModal } from "@/components/patients/profile/edit-patient-drawer";
import {
  CLINICAL_SUMMARY_TOO_LONG,
  PATIENT_SUMMARY_FORM_COPY,
  clinicalSummaryFieldErrors,
  patientCreatePayload,
  patientUpdatePayload,
} from "@/components/patients/patient-form-payload";
import { CLINICAL_SUMMARY_MAX, type PatientClinicalSummaryView } from "@/lib/patient-clinical-summary-types";
import type { ClinicalGrantDTO, PatientClinicalGrantsView } from "@/lib/clinical-grants-types";
import { capabilitiesFor } from "@/lib/capabilities";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { modulesFor } from "@/lib/tenant-modules";
import { NO_PLAN_PERMISSIONS } from "@/components/planes/plan-editor-types";
import type { PatientWithRelations } from "@/components/patients/profile/types";
import { abs, rel, resolveLocal } from "../../helpers/import-graph";

const KINE = Array.from(
  modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] })
);

function wrap(node: ReactNode) {
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={KINE}>{node}</TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
const src = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const form = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });

const ME = "pr_me";
const PRACTITIONERS = [
  { id: ME, name: "Lic. Yo" },
  { id: "pr_ana", name: "Lic. Ana" },
  { id: "pr_beto", name: "Lic. Beto" },
];

function grant(over: Partial<ClinicalGrantDTO> & { grantee: ClinicalGrantDTO["grantee"] }): ClinicalGrantDTO {
  return {
    id: `g_${Math.random().toString(36).slice(2)}`,
    scope: "AUTHOR",
    source: "MANUAL",
    authorPractitionerId: ME,
    noteId: null,
    fileId: null,
    programId: null,
    createdAt: "2026-11-13T12:00:00.000Z",
    ...over,
  };
}
const ANA = { practitionerId: "pr_ana", name: "Lic. Ana" };
const BETO = { practitionerId: "pr_beto", name: "Lic. Beto" };
const CARLA = { practitionerId: "pr_carla", name: "Lic. Carla" };

const VIEW: PatientClinicalGrantsView = {
  grants: [
    grant({ grantee: ANA }),
    grant({ grantee: ANA, scope: "NOTE", noteId: "n1" }),
    grant({ grantee: ANA, scope: "FILE", fileId: "f1" }),
    grant({ grantee: BETO, scope: "NOTE", noteId: "n2" }),
    // Lo que maneja como custodio de OTRO autor y el PLAN del plan del que es responsable: no son «mi historia clínica».
    grant({ grantee: CARLA, authorPractitionerId: "pr_gone" }),
    grant({ grantee: CARLA, scope: "PLAN", programId: "pl1" }),
  ],
  recipients: [ANA, BETO, CARLA],
};

describe("[HCR-UPAT1] quién ve «Compartir mi historia clínica con…» (C-HCR10)", () => {
  it("solo con `clinical.read` y profesional propio; nunca Secretaria, Facturación ni un rol sin profesional", () => {
    const pro = Array.from(capabilitiesFor("PRACTITIONER"));
    expect(canShareMyHc(pro, ME)).toBe(true);
    expect(canShareMyHc(pro, null)).toBe(false);
    expect(canShareMyHc(Array.from(capabilitiesFor("ASSISTANT")), ME)).toBe(false);
    expect(canShareMyHc(Array.from(capabilitiesFor("BILLING")), ME)).toBe(false);
    expect(hasOtherPractitioners([{ id: ME }], ME)).toBe(false);
    expect(hasOtherPractitioners(PRACTITIONERS, ME)).toBe(true);
  });

  it("el botón: copy nueva, `aria-haspopup`, y nada para un no clínico o un consultorio de uno", () => {
    const pro = Array.from(capabilitiesFor("PRACTITIONER"));
    const html = wrap(<SharePatientButton patientId="pat_1" viewerPractitionerId={ME} capabilities={pro} practitioners={PRACTITIONERS} />);
    expect(html).toContain(SHARE_MY_HC_COPY.trigger);
    expect(SHARE_MY_HC_COPY.trigger).toBe("Compartir mi historia clínica con…");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Compartir con un profesional");
    const secretaria = Array.from(capabilitiesFor("ASSISTANT"));
    expect(wrap(<SharePatientButton patientId="pat_1" viewerPractitionerId={null} capabilities={secretaria} practitioners={PRACTITIONERS} />)).toBe("");
    expect(wrap(<SharePatientButton patientId="pat_1" viewerPractitionerId={ME} capabilities={pro} practitioners={[PRACTITIONERS[0]]} />)).toBe("");
  });

  it("el hero completo le pasa capabilities y profesional; el administrativo no tiene el botón", () => {
    const hero = src("components/patients/profile/hero.tsx");
    expect(hero).toMatch(/<SharePatientButton\s+patientId=\{patient\.id\}\s+viewerPractitionerId=\{viewerPractitionerId\}\s+capabilities=\{capabilities\}/);
    const adminHero = hero.slice(hero.indexOf("export function PatientAdminHero"), hero.indexOf("function PatientHeroActions"));
    expect(adminHero.length).toBeGreaterThan(100);
    expect(adminHero).not.toContain("SharePatientButton");
  });
});

describe("[HCR-UPAT2] lista de lo compartido: solo lo MÍO (C-HCR5)", () => {
  it("agrupa por persona, cuenta los sueltos y deja afuera custodia ajena y PLAN", () => {
    expect(myShareRows(VIEW, ME)).toEqual([
      { practitionerId: "pr_ana", name: "Lic. Ana", author: true, records: 2 },
      { practitionerId: "pr_beto", name: "Lic. Beto", author: false, records: 1 },
    ]);
  });

  it("se puede sumar a quien no tiene el atajo (aunque tenga sueltos); nunca a uno mismo", () => {
    expect(addableRecipients(VIEW, ME).map((p) => p.practitionerId)).toEqual(["pr_beto", "pr_carla"]);
    const withMe = { ...VIEW, recipients: [...VIEW.recipients, { practitionerId: ME, name: "Lic. Yo" }] };
    expect(addableRecipients(withMe, ME).map((p) => p.practitionerId)).not.toContain(ME);
  });
});

describe("[HCR-UPAT3] «Dejar de compartir» (D-HCR-2)", () => {
  const [ana, beto] = myShareRows(VIEW, ME);
  it("con atajo y sueltos: dos diálogos; el segundo OFRECE cortar también lo suelto", () => {
    expect(revokeConfirmCopy(ana)).toMatchObject({ title: "¿Dejar de compartir tu historia clínica con Lic. Ana?", tone: "danger" });
    expect(revokeRecordsConfirmCopy(ana)).toMatchObject({ confirmLabel: "Sí, también eso", cancelLabel: "No, dejarlos" });
    expect(revokeRecordsConfirmCopy(ana)!.message).toContain("2 fichas o archivos sueltos");
    expect(revokeIncludesRecords(ana, true)).toBe(true);
    expect(revokeIncludesRecords(ana, false)).toBe(false);
  });

  it("solo con sueltos: un diálogo y corta los sueltos; con atajo sin sueltos: no pregunta de más", () => {
    expect(revokeConfirmCopy(beto).title).toBe("¿Dejar de compartir con Lic. Beto?");
    expect(revokeRecordsConfirmCopy(beto)).toBeNull();
    expect(revokeIncludesRecords(beto, false)).toBe(true);
    const onlyAuthor = { ...ana, records: 0 };
    expect(revokeRecordsConfirmCopy(onlyAuthor)).toBeNull();
    expect(revokeIncludesRecords(onlyAuthor, true)).toBe(false);
  });

  it("los `useConfirm` van antes de `save.run` y el agregado no revoca de rebote", () => {
    const panel = src("components/patients/share-patient-panel.tsx");
    const revoke = panel.slice(panel.indexOf("const revoke = async"), panel.indexOf("return (\n    <div"));
    expect(revoke.indexOf("ask(revokeConfirmCopy(row))")).toBeGreaterThan(0);
    expect(revoke.indexOf("ask(second)")).toBeGreaterThan(revoke.indexOf("ask(revokeConfirmCopy(row))"));
    expect(revoke.indexOf("save.run(")).toBeGreaterThan(revoke.indexOf("ask(second)"));
    expect(panel).toContain("shareAuthorClinicalRecord(");
    expect(panel).not.toContain("setPatientShares(");
    // CZ-SEC (INT-W3-H2): las dos actions viejas ya no existen; el panel pre-marca con `listPatientClinicalGrants`.
    expect(panel).not.toContain("getPatientShareList(");
  });
});

describe("[HCR-UPAT4] panel (render): diálogo accesible, filas y destinatarios", () => {
  it("con lo compartido: rol, título, filas con su botón nombrado y casillas reales", () => {
    const html = wrap(<SharePatientPanel patientId="pat_1" viewerPractitionerId={ME} onClose={() => {}} initialView={VIEW} />);
    expect(html).toMatch(/role="dialog" aria-labelledby="[^"]+" aria-describedby="[^"]+" tabindex="-1"/);
    expect(html).toContain(SHARE_MY_HC_COPY.title);
    expect(html).toContain("Lic. Ana");
    expect(html).toContain(`${SHARE_MY_HC_COPY.wholeHc} · 2 fichas o archivos sueltos`);
    expect(html).toContain('aria-label="Dejar de compartir con Lic. Ana"');
    expect(html).toContain('aria-label="Dejar de compartir con Lic. Beto"');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).not.toContain("display:none");
    // La custodia de otro autor no se lista como «mía».
    expect(html).not.toContain("Dejar de compartir con Lic. Carla");
  });

  it("sin nada compartido: «Solo yo»; sin a quién sumar: lo dice y no hay botón Compartir", () => {
    const empty = wrap(
      <SharePatientPanel patientId="pat_1" viewerPractitionerId={ME} onClose={() => {}} initialView={{ grants: [], recipients: [ANA] }} />
    );
    expect(empty).toContain(SHARE_MY_HC_COPY.onlyMe);
    expect(empty).toContain(">Compartir</button>");
    const full = wrap(
      <SharePatientPanel
        patientId="pat_1"
        viewerPractitionerId={ME}
        onClose={() => {}}
        initialView={{ grants: [grant({ grantee: ANA })], recipients: [ANA] }}
      />
    );
    expect(full).toContain(SHARE_MY_HC_COPY.noneLeft);
    expect(full).not.toContain(">Compartir</button>");
  });

  it("sin la lista todavía: «Cargando…» con role=status", () => {
    const html = wrap(<SharePatientPanel patientId="pat_1" viewerPractitionerId={ME} onClose={() => {}} />);
    expect(html).toMatch(/role="status"[^>]*>Cargando…/);
  });
});

describe("[HCR-UPAT5] bundle: el panel no entra al first load de /pacientes/[id]", () => {
  it("el botón lo carga con `next/dynamic`; ni el panel, ni las actions de K-GRANT, ni su zod quedan estáticos", () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const specs = (s: string) => {
      const code = strip(s);
      const out: string[] = [];
      for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) if (!m[2]) out.push(m[4]);
      for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
      return out;
    };
    const start = abs("app/(app)/pacientes/[id]/page.tsx");
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const file = queue.shift()!;
      const text = readFileSync(file, "utf8");
      if (file !== start && /^\s*["']use server["'];?/.test(strip(text).trimStart())) continue;
      for (const s of specs(text)) {
        const local = resolveLocal(s, file);
        if (!local || seen.has(local)) continue;
        seen.add(local);
        queue.push(local);
      }
    }
    const stat = new Set([...seen].map(rel));
    expect(stat.has("components/patients/share-patient-button.tsx")).toBe(true); // control
    expect(stat.has("components/patients/share-patient-panel.tsx")).toBe(false);
    expect(stat.has("lib/clinical-grants-types.ts")).toBe(false);
    expect(stat.has("hooks/use-save-action.ts")).toBe(false);
    expect(src("components/patients/share-patient-button.tsx")).toMatch(/dynamic\(\(\) => loadPanel\(\)/);
  });
});

function summary(over: Partial<PatientClinicalSummaryView>): PatientClinicalSummaryView {
  return {
    authorPractitionerId: "pr_x",
    authorName: "Lic. X",
    mine: false,
    notes: null,
    diagnosisTitle: null,
    diagnosisNote: null,
    updatedAt: new Date("2026-11-10T12:00:00Z"),
    ...over,
  };
}

describe("[HCR-UPAT6] Resumen: «Mi diagnóstico» y lo de otros autores con su nombre (C-HCR2)", () => {
  const base = { id: "pat_1", firstName: "Lucía", lastName: "Gómez", notes: "Mis notas HCR-SENTINEL-notes-me", bookings: [] };
  const render = (patient: object, diagnosisName: string | null = "Lumbalgia") =>
    wrap(
      <ResumenView
        patient={patient as unknown as PatientWithRelations}
        plan={null}
        diagnosisName={diagnosisName}
        permissions={NO_PLAN_PERMISSIONS}
        onOpenEditor={() => {}}
        onEditPatient={() => {}}
      />
    );

  it("sin resúmenes ajenos: solo lo propio, rotulado «Mi diagnóstico»", () => {
    const html = render(base);
    expect(html).toContain(RESUMEN_COPY.myDiagnosis);
    expect(html).toContain("Lumbalgia");
    expect(html).toContain("Mis notas HCR-SENTINEL-notes-me");
    expect(html).not.toContain(RESUMEN_COPY.othersDiagnosis);
    expect(html).not.toContain("Diagnóstico principal");
  });

  it("con resúmenes ajenos visibles: aparte, con su autor; el propio no se duplica", () => {
    const html = render({
      ...base,
      clinicalSummaries: [
        summary({ mine: true, authorPractitionerId: ME, authorName: "Lic. Yo", diagnosisTitle: "Lumbalgia", notes: "Mis notas HCR-SENTINEL-notes-me" }),
        summary({ authorPractitionerId: "pr_ana", authorName: "Lic. Ana", diagnosisTitle: "Cervicalgia", diagnosisNote: "Detalle de Ana", notes: "Notas de Ana" }),
        summary({ authorPractitionerId: "pr_gone", authorName: null, notes: "Notas del que se fue" }),
      ],
    });
    expect(html).toContain(RESUMEN_COPY.othersDiagnosis);
    expect(html).toContain("Cervicalgia");
    expect(html).toContain("Detalle de Ana");
    expect(html.split("De Lic. Ana").length - 1).toBe(2); // diagnóstico y notas
    expect(html).toContain("Notas de Ana");
    expect(html).toContain(`De ${RESUMEN_COPY.formerMember}`);
    expect(html).toContain(RESUMEN_COPY.myNotes);
    expect(html.split("HCR-SENTINEL-notes-me").length - 1).toBe(1);
    expect(html).not.toContain("De Lic. Yo");
  });

  it("vacío propio: lo dice en segunda persona y ofrece cargarlo", () => {
    const html = render({ ...base, notes: null }, null);
    expect(html).toContain(RESUMEN_COPY.noDiagnosis);
    expect(html).toContain(RESUMEN_COPY.addDiagnosis);
    expect(html).toContain(RESUMEN_COPY.noNotes);
  });

  it("puros: sin la clave = sin ajenos; el propio nunca cuenta como ajeno", () => {
    expect(otherAuthorSummaries({})).toEqual([]);
    expect(otherAuthorSummaries(null)).toEqual([]);
    expect(otherAuthorSummaries({ clinicalSummaries: [summary({ mine: true })] })).toEqual([]);
    expect(summaryAuthorLabel({ authorName: "Lic. Ana" })).toBe("De Lic. Ana");
  });
});

describe("[HCR-UPAT7] formularios: los campos clínicos son el resumen PROPIO (M32)", () => {
  it("topes 80 / 2000 / 4000 frenados en el cliente; el modo admin nunca tiene error", () => {
    const ok = form({ diagnosisTitle: "x".repeat(80), diagnosisNote: "x".repeat(2000), notes: "x".repeat(4000) });
    expect(clinicalSummaryFieldErrors("full", ok)).toEqual({});
    const long = form({ diagnosisTitle: "x".repeat(81), diagnosisNote: "x".repeat(2001), notes: "x".repeat(4001) });
    expect(Object.keys(clinicalSummaryFieldErrors("full", long)).sort()).toEqual(["diagnosisNote", "diagnosisTitle", "notes"]);
    expect(clinicalSummaryFieldErrors("admin", long)).toEqual({});
    expect(CLINICAL_SUMMARY_TOO_LONG).toContain(`${CLINICAL_SUMMARY_MAX.diagnosisTitle} caracteres el título`);
  });

  it("el payload `full` manda las tres claves (vaciar = borrar lo propio); `admin`, ninguna", () => {
    const fd = form({ firstName: "Lucía", lastName: "Gómez", notes: "", diagnosisTitle: "", diagnosisNote: "" });
    expect(patientUpdatePayload("full", "pat_1", null, fd)).toMatchObject({ notes: "", diagnosisTitle: "", diagnosisNote: "" });
    const admin = patientCreatePayload("admin", fd, "particular", "");
    for (const k of ["notes", "diagnosisTitle", "diagnosisNote"]) expect(k in admin).toBe(false);
  });

  it("«Nuevo paciente» del profesional: «Mi diagnóstico», «Mis notas generales» y a quién se le ve; la Secretaria no", () => {
    const html = wrap(<NewPatientModal insurers={[]} onClose={() => {}} />);
    expect(html).toContain(PATIENT_SUMMARY_FORM_COPY.diagnosisKine);
    expect(html).toContain(PATIENT_SUMMARY_FORM_COPY.notes);
    expect(html).toContain(PATIENT_SUMMARY_FORM_COPY.privacy);
    expect(html).toContain(PATIENT_SUMMARY_FORM_COPY.autofillHint);
    const sec = wrap(<NewPatientModal insurers={[]} assignees={[{ id: "pr_1", name: "Juan" }]} onClose={() => {}} />);
    for (const s of Object.values(PATIENT_SUMMARY_FORM_COPY)) expect(sec).not.toContain(s);
  });

  it("«Editar paciente»: arranca con el resumen propio y el textarea de notas tiene nombre accesible", () => {
    const patient = {
      id: "pat_1",
      firstName: "Lucía",
      lastName: "Gómez",
      documentId: null,
      email: null,
      phone: null,
      dateOfBirth: null,
      updatedAt: new Date("2026-11-01T12:00:00Z"),
      coverages: [],
      assignedPractitionerId: null,
      diagnosisTitle: "Mi lumbalgia",
      diagnosisNote: null,
      notes: "Mis notas",
      sex: null,
      otherPhones: [],
      otherEmails: [],
      bookings: [],
    } as unknown as PatientWithRelations;
    const html = wrap(
      <EditPatientModal patient={patient} insurers={[]} practitioners={[]} canReassign={false} onClose={() => {}} />
    );
    expect(html).toContain(PATIENT_SUMMARY_FORM_COPY.diagnosisKine);
    expect(html).toContain('value="Mi lumbalgia"');
    expect(html).toMatch(new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${PATIENT_SUMMARY_FORM_COPY.notes}[\\s\\S]*?<textarea[^>]*id="\\1"`));
    expect(html).toContain("Mis notas</textarea>");
  });
});

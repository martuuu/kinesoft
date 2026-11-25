/**
 * [GA-TEL-UP1-*] (GA WA2 · TEL-U-PAT1, W3b; diseño `wip-20/ga-wa2-design.md` §A C-TEL-3 + adopción #1-2 y §B
 * «Consentimiento por defecto (B2)», D-WA2-10/11/12) · Teléfono y consentimiento de WhatsApp en el alta del paciente
 * (drawer del staff y paciente nuevo del modal de turno).
 *
 * Render estático (`renderToStaticMarkup`) de los componentes REALES; se mockean solo las server actions (red) y el
 * router. El `preset` se verifica en el payload que recibe la action (`registerWaConsentAfterCreate` es el símbolo que
 * corren el drawer y, por handoff, el modal) y en el `FormData` que lee el modal (`inlineWaConsentFromForm`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patients", () => ({ createPatient: vi.fn() }));
// El picker de pacientes del modal busca con una server action (red).
vi.mock("@/lib/patient-search", () => ({ searchPatientsForBooking: vi.fn(async () => []) }));
vi.mock("@/lib/diagnosis", () => ({}));
const setConsent = vi.fn();
let networkDown = false;
vi.mock("@/lib/whatsapp-consent-actions", () => ({
  setPatientWhatsAppConsent: async (i: unknown) => {
    if (networkDown) throw new TypeError("Failed to fetch");
    return setConsent(i);
  },
}));

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { modulesFor } from "@/lib/tenant-modules";
import {
  WA_CONSENT_UI_COPY,
  WhatsAppConsentField,
  registerWaConsentAfterCreate,
  waConsentBlockedByPhone,
  waConsentChoiceStep,
  waConsentOnSubmit,
  waConsentPreset,
} from "@/components/patients/whatsapp-consent-field";
import { NewPatientModal } from "@/components/patients/new-patient-drawer";
import { PatientSection, inlineWaConsentFromForm } from "@/components/agenda/booking-modal/patient-section";
import { PHONE_COPY } from "@/lib/phone-schema";
import { WA_CONSENT_TEXT, WA_COPY } from "@/lib/whatsapp/copy";
import { WA_CONSENT_VERSION } from "@/lib/whatsapp/types";

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const wrap = (node: ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={Array.from(KINE)}>{node}</TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>,
  );
const src = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const noop = () => {};

const section = (whatsappConsent: { active: boolean; consentDefault: boolean } | null) =>
  wrap(
    <PatientSection
      isGuest
      onToggleGuest={noop}
      createdPatient={null}
      inlineErrors={{}}
      insurers={[]}
      newCoverage="particular"
      onNewCoverageChange={noop}
      newOtherInsurer=""
      onNewOtherInsurerChange={noop}
      selectedPatient={null}
      patients={[]}
      onPatientChange={noop}
      whatsappConsent={whatsappConsent}
    />,
  );

/** La casilla `waConsent` del HTML, tildada o no. */
const consentBox = (html: string) => html.match(/<input type="checkbox" name="waConsent"[^>]*>/)?.[0] ?? null;

describe("[GA-TEL-UP1-1] PhoneInput en el alta (C-TEL-3, modo any)", () => {
  it("[GA-TEL-UP1-1a] drawer: el visible es `type=tel` sin name y el hidden `phone` lleva el valor", () => {
    const html = wrap(<NewPatientModal insurers={[]} onClose={noop} />);
    expect(html).toMatch(/<input[^>]*type="tel"[^>]*inputMode="tel"/);
    expect(html).toMatch(/<input[^>]*type="hidden" name="phone"/);
    expect(html).not.toMatch(/<input(?![^>]*type="hidden")[^>]*name="phone"/);
    expect(html).toContain("data-phone-prefix");
  });

  it("[GA-TEL-UP1-1b] modal de turno: paciente nuevo con el hidden `newPhone`", () => {
    const html = section(null);
    expect(html).toMatch(/<input[^>]*type="hidden" name="newPhone"/);
    expect(html).not.toMatch(/<input(?![^>]*type="hidden")[^>]*name="newPhone"/);
    expect(html).toMatch(/<input[^>]*type="tel"/);
  });

  it("[GA-TEL-UP1-1c] modo `any` (no `mobile`): ni el drawer ni la sección piden celular en el input", () => {
    for (const f of ["components/patients/new-patient-drawer.tsx", "components/agenda/booking-modal/patient-section.tsx"]) {
      const s = src(f);
      expect(s).toMatch(/<PhoneInput[\s\S]*?mode="any"/);
      expect(s).not.toMatch(/<FormField[^>]*name="(new)?[pP]hone"/);
    }
  });
});

describe("[GA-TEL-UP1-2] casilla pretildada solo con `consentDefault` y paciente nuevo (D-WA2-10/11)", () => {
  it("[GA-TEL-UP1-2a] drawer: con default arranca tildada + `waConsentPreset`; sin default, destildada; sin WhatsApp, nada", () => {
    const on = wrap(<NewPatientModal insurers={[]} whatsappActive whatsappConsentDefault onClose={noop} />);
    expect(consentBox(on)).toMatch(/checked=""/);
    expect(on).toContain('name="waConsentPreset" value="1"');
    // Sin teléfono todavía: la casilla avisa que el default necesita un celular (no frena el alta).
    expect(on).toContain(WA_CONSENT_UI_COPY.presetNeedsMobile);

    const off = wrap(<NewPatientModal insurers={[]} whatsappActive onClose={noop} />);
    expect(consentBox(off)).not.toMatch(/checked=""/);
    expect(off).not.toContain("waConsentPreset");

    // `consentDefault` sin remitente activo no pinta nada (el server ya lo devuelve false, pero la UI tampoco confía).
    expect(wrap(<NewPatientModal insurers={[]} whatsappConsentDefault onClose={noop} />)).not.toContain("data-wa-consent");
  });

  it("[GA-TEL-UP1-2b] modal de turno: igual con el paciente nuevo; sin flags, sin casilla", () => {
    expect(consentBox(section({ active: true, consentDefault: true }))).toMatch(/checked=""/);
    expect(consentBox(section({ active: true, consentDefault: false }))).not.toMatch(/checked=""/);
    expect(section(null)).not.toContain("data-wa-consent");
    expect(section({ active: false, consentDefault: true })).not.toContain("data-wa-consent");
  });

  it("[GA-TEL-UP1-2c] modal con paciente existente (picker): no hay casilla", () => {
    const html = wrap(
      <PatientSection
        isGuest={false}
        onToggleGuest={noop}
        createdPatient={null}
        inlineErrors={{}}
        insurers={[]}
        newCoverage="particular"
        onNewCoverageChange={noop}
        newOtherInsurer=""
        onNewOtherInsurerChange={noop}
        selectedPatient={null}
        patients={[]}
        onPatientChange={noop}
        whatsappConsent={{ active: true, consentDefault: true }}
      />,
    );
    expect(html).not.toContain("data-wa-consent");
  });
});

describe("[GA-TEL-UP1-3] texto legal a la vista con el default (D-WA2-10, v2 de D-WA2-12)", () => {
  it("[GA-TEL-UP1-3a] `defaultOn`: el texto fuera del <details> y describiendo la casilla", () => {
    const html = wrap(<WhatsAppConsentField active defaultOn preset checked onChange={noop} />);
    expect(html).not.toContain("<details");
    expect(html).toContain(WA_CONSENT_TEXT);
    const id = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`id="${id}" data-wa-consent-text=""`);
    expect(WA_CONSENT_TEXT).toContain("se cancelan");
    expect(WA_CONSENT_TEXT).toContain("o del profesional que te atiende");
  });

  it("[GA-TEL-UP1-3b] sin default: el texto sigue en «Ver qué acepta»", () => {
    const html = wrap(<WhatsAppConsentField active checked={false} onChange={noop} />);
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Ver qué acepta<\/summary>/);
    expect(html).toContain(WA_COPY.consentCheckbox);
  });
});

describe("[GA-TEL-UP1-4] `preset` en el payload de `setPatientWhatsAppConsent`", () => {
  beforeEach(() => setConsent.mockReset());

  it("[GA-TEL-UP1-4a] por defecto sin destildar: `preset: true` con la versión vigente", async () => {
    setConsent.mockResolvedValue({ ok: true, data: { status: "GRANTED" } });
    const warn = vi.fn();
    await registerWaConsentAfterCreate("pat_1", true, warn);
    expect(setConsent).toHaveBeenCalledWith({ patientId: "pat_1", granted: true, version: WA_CONSENT_VERSION, preset: true });
    expect(WA_CONSENT_VERSION).toBe("wa-2026-11-v2");
    expect(warn).not.toHaveBeenCalled();
  });

  it("[GA-TEL-UP1-4b] tildada a mano: sin `preset`; un error no pierde el alta (toast)", async () => {
    setConsent.mockResolvedValue({ ok: false, error: "x" });
    const warn = vi.fn();
    await registerWaConsentAfterCreate("pat_2", false, warn);
    expect(setConsent).toHaveBeenCalledWith({ patientId: "pat_2", granted: true, version: WA_CONSENT_VERSION });
    expect(warn).toHaveBeenCalledWith(WA_CONSENT_UI_COPY.createdWithoutConsent, "x");
  });

  it("[GA-TEL-UP1-4b2] la red se cae: toast con «Probá de nuevo desde «Editar paciente»»", async () => {
    networkDown = true;
    const warn = vi.fn();
    await registerWaConsentAfterCreate("pat_3", true, warn);
    networkDown = false;
    expect(warn).toHaveBeenCalledWith(WA_CONSENT_UI_COPY.createdWithoutConsent, WA_CONSENT_UI_COPY.retryFromEdit);
  });

  it("[GA-TEL-UP1-4c] latch: destildar una vez apaga el preset aunque la vuelvan a tildar", () => {
    let s = { checked: true, touchedOff: false };
    expect(waConsentPreset(true, s)).toBe(true);
    s = waConsentChoiceStep(s, false);
    expect(waConsentPreset(true, s)).toBe(false);
    s = waConsentChoiceStep(s, true);
    expect(s.checked).toBe(true);
    expect(waConsentPreset(true, s)).toBe(false);
    // Sin default nunca es preset.
    expect(waConsentPreset(false, { checked: true, touchedOff: false })).toBe(false);
  });

  it("[GA-TEL-UP1-4d] qué hace el alta al enviar (`waConsentOnSubmit`)", () => {
    const cel = "+5491123456789";
    expect(waConsentOnSubmit({ active: true, checked: true, preset: true }, cel)).toEqual({ kind: "register", preset: true });
    expect(waConsentOnSubmit({ active: true, checked: true, preset: false }, cel)).toEqual({ kind: "register", preset: false });
    expect(waConsentOnSubmit({ active: true, checked: true, preset: false }, "+59899123456")).toEqual({ kind: "register", preset: false });
    // Por defecto y sin celular (o con un fijo): el alta sigue, sin registrar.
    expect(waConsentOnSubmit({ active: true, checked: true, preset: true }, "")).toEqual({ kind: "skip" });
    expect(waConsentOnSubmit({ active: true, checked: true, preset: true }, "+541143215678")).toEqual({ kind: "skip" });
    // A mano sin celular: frena antes de crear.
    expect(waConsentOnSubmit({ active: true, checked: true, preset: false }, "")).toEqual({ kind: "error", message: WA_CONSENT_UI_COPY.needsMobile });
    expect(waConsentOnSubmit({ active: true, checked: true, preset: false }, "011 4321-5678")).toEqual({ kind: "error", message: PHONE_COPY.landlineForWa });
    expect(waConsentOnSubmit({ active: false, checked: true, preset: true }, cel)).toEqual({ kind: "skip" });
    expect(waConsentOnSubmit({ active: true, checked: false, preset: false }, cel)).toEqual({ kind: "skip" });
  });

  it("[GA-TEL-UP1-4e] modal: lo lee del FormData (`waConsent` + `waConsentPreset` + `newPhone`)", () => {
    const fd = (o: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(o)) f.set(k, v);
      return f;
    };
    expect(inlineWaConsentFromForm(fd({ waConsent: "on", waConsentPreset: "1", newPhone: "+5491123456789" }), true)).toEqual({ kind: "register", preset: true });
    expect(inlineWaConsentFromForm(fd({ waConsent: "on", newPhone: "+5491123456789" }), true)).toEqual({ kind: "register", preset: false });
    expect(inlineWaConsentFromForm(fd({ newPhone: "+5491123456789" }), true)).toEqual({ kind: "skip" });
    expect(inlineWaConsentFromForm(fd({ waConsent: "on", waConsentPreset: "1", newPhone: "+5491123456789" }), false)).toEqual({ kind: "skip" });
  });
});

describe("[GA-TEL-UP1-5] un fijo deshabilita la casilla (PHONE_COPY.landlineForWa)", () => {
  it("[GA-TEL-UP1-5a] `waConsentBlockedByPhone`: solo el fijo bloquea; vacío o a medio escribir, no", () => {
    expect(waConsentBlockedByPhone("011 4321-5678")).toBe(PHONE_COPY.landlineForWa);
    expect(waConsentBlockedByPhone("+541143215678")).toBe(PHONE_COPY.landlineForWa);
    expect(waConsentBlockedByPhone("+5491123456789")).toBeNull();
    expect(waConsentBlockedByPhone("+59899123456")).toBeNull();
    expect(waConsentBlockedByPhone("")).toBeNull();
    expect(waConsentBlockedByPhone("4321")).toBeNull();
  });

  it("[GA-TEL-UP1-5b] bloqueada: deshabilitada, destildada a la vista, sin preset y con el copy", () => {
    const html = wrap(<WhatsAppConsentField active defaultOn preset checked onChange={noop} blocked={PHONE_COPY.landlineForWa} />);
    const box = consentBox(html) ?? "";
    expect(box).toMatch(/disabled=""/);
    expect(box).not.toMatch(/checked=""/);
    expect(html).not.toContain("waConsentPreset");
    expect(html).toContain(PHONE_COPY.landlineForWa);
  });
});

describe("[GA-TEL-UP1-6] cableado", () => {
  it("[GA-TEL-UP1-6a] las páginas de Pacientes leen `whatsAppPatientUiFlags` (no `tenantWhatsAppActive`)", () => {
    const list = src("app/(app)/pacientes/page.tsx");
    expect(list).toContain("whatsAppPatientUiFlags(a.tenantId)");
    expect(list).toContain("whatsappConsentDefault={waFlags.consentDefault}");
    const prof = src("app/(app)/pacientes/[id]/page.tsx");
    expect(prof).toContain("whatsAppPatientUiFlags(actor.tenantId)");
    for (const s of [list, prof]) expect(s).not.toMatch(/\btenantWhatsAppActive\(/);
    expect(src("components/patients/new-patient-button.tsx")).toContain("whatsappConsentDefault={whatsappConsentDefault}");
  });

  it("[GA-TEL-UP1-6b] el drawer registra DESPUÉS de crear, con el preset del latch; el import de la action es diferido", () => {
    const s = src("components/patients/new-patient-drawer.tsx");
    const create = s.indexOf("await createPatient(");
    const reg = s.indexOf("await registerWaConsentAfterCreate(result.data.id, waPlan.preset");
    expect(create).toBeGreaterThan(0);
    expect(reg).toBeGreaterThan(create);
    expect(s).not.toMatch(/import .*whatsapp-consent-actions/);
    expect(src("components/patients/whatsapp-consent-field.tsx")).toMatch(/await import\("@\/lib\/whatsapp-consent-actions"\)/);
  });

  it("[GA-TEL-UP1-6c] la casilla sale de `lib/phone` (no del shim)", () => {
    const s = src("components/patients/whatsapp-consent-field.tsx");
    expect(s).not.toContain("@/lib/phone-e164");
    expect(s).toContain('from "@/lib/phone"');
  });
});

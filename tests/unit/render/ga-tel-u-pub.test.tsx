import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-TEL-UPUB-*] GA WA2 · TEL-U-PUB (W3b): teléfonos y consentimiento de WhatsApp en las superficies públicas.
 *   - Turnero (`data-step.tsx` + `public-booking-wizard.tsx`): Celular (`mobile`) y emergencia (`any`, opcional) con
 *     `PhoneInput` (C-TEL-3, filas 5-6); la casilla de WhatsApp solo para el profesional cuyo turno sale avisado
 *     (`whatsappNoticesByPractitioner`, WA2-CONS) y tildada con el texto a la vista con los avisos por defecto
 *     (D-WA2-10); «Confirmar» apagado con un teléfono que no sirve.
 *   - Portal: incorporación (fila 7, `mobile`), «Datos personales» (fila 8, el teléfono viaja solo si cambió, D-TEL-4),
 *     «Pedir un cambio» (fila 10) y la tarjeta «Avisos por WhatsApp» (pretildada con `consentDefault`, `preset`).
 * Render estático de los componentes reales (sin jsdom: los efectos y los clics no corren); lo que decide algo es puro
 * y se testea con el símbolo real. Las actions son red: se mockean solo para que los módulos carguen.
 */
vi.mock("@/lib/public-booking", () => ({
  listPublicSlots: vi.fn(async () => []),
  listPublicSlotWindow: vi.fn(async () => ({ days: [], nextFrom: null, reachedEnd: true, skippedFrom: null })),
  findFirstPublicSlot: vi.fn(async () => null),
  submitPublicBooking: vi.fn(),
}));
vi.mock("@/lib/portal-whatsapp-consent", () => ({ setMyWhatsAppConsent: vi.fn(), getMyWhatsAppConsent: vi.fn() }));
vi.mock("@/lib/patient-user-profile", () => ({ updateMyProfile: vi.fn() }));
vi.mock("@/lib/portal-profile", () => ({ requestPortalProfileChange: vi.fn(), signOutPortalEverywhere: vi.fn() }));
vi.mock("@/app/(portal)/portal/incorporacion/actions", () => ({ completePortalOnboarding: vi.fn() }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DataStep,
  TURNERO_WA_CONSENT_TEXT,
  turneroPhoneValue,
} from "@/components/booking/wizard/data-step";
import {
  TURNERO_PHONE_BLOCKER,
  turneroPhoneBlocked,
  turneroPhoneFlagsNext,
  turneroWaConsentBox,
  waConsentForSubmit,
  type PatientHC,
} from "@/components/booking/public-booking-wizard";
import {
  WA_PORTAL_COPY,
  WhatsAppConsentCard,
  waConsentCardPreset,
  type PortalWaConsent,
} from "@/components/portal/whatsapp-consent-card";
import { OnboardingForm } from "@/components/portal/auth/onboarding-form";
import { DetailsForm, detailsPayload, type DetailsFormValues } from "@/components/portal/profile/details-form";
import { ClinicChangeRequest, changesFrom } from "@/components/portal/profile/clinic-change-request";
import { WA_CONSENT_TEXT } from "@/lib/whatsapp/copy";
import type { PublicClinic } from "@/lib/public-booking-types";

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const HC: PatientHC = {
  firstName: "", lastName: "", email: "", phone: "", documentId: "", dateOfBirth: "", coverageInsurer: "",
  coveragePlan: "", emergencyName: "", emergencyPhone: "", notes: "", title: "", description: "", passport: "",
};

const clinic = (over: Partial<PublicClinic> = {}): PublicClinic =>
  ({
    slug: "demo", name: "Kine Demo", legalName: null, palette: "sky",
    practitioners: [
      { id: "ana", name: "Lic. Ana", specialty: null, licenseNumber: null, yearsExp: null },
      { id: "beto", name: "Lic. Beto", specialty: null, licenseNumber: null, yearsExp: null },
    ],
    services: [],
    ...over,
  }) as PublicClinic;

const WA = { whatsappNotices: true, whatsappNoticesByPractitioner: { ana: true as const } };

const step = (c: PublicClinic, o: { practitionerId?: string | null; waConsent?: boolean; hc?: PatientHC } = {}) =>
  renderToStaticMarkup(
    <DataStep
      clinic={c}
      session={null}
      hc={o.hc ?? HC}
      setHc={() => {}}
      error={null}
      waConsent={o.waConsent ?? false}
      onWaConsentChange={() => {}}
      practitionerId={o.practitionerId === undefined ? "ana" : o.practitionerId}
    />,
  );
const checkbox = (html: string) => html.match(/<input[^>]*id="booking-waConsent"[^>]*>/)?.[0] ?? "";
const tag = (html: string, id: string) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

describe("[GA-TEL-UPUB-1] turnero: casilla de WhatsApp por profesional (WA2-CONS)", () => {
  it("[GA-TEL-UPUB-1a] `turneroWaConsentBox`: solo con la clave del profesional elegido; tildada solo con el default", () => {
    expect(turneroWaConsentBox(clinic(WA), "ana")).toEqual({ shown: true, preset: false });
    expect(turneroWaConsentBox(clinic(WA), "beto")).toEqual({ shown: false, preset: false });
    expect(turneroWaConsentBox(clinic(WA), null)).toEqual({ shown: false, preset: false });
    // `whatsappNotices` solo (payload viejo, sin mapa) ya no alcanza: no se promete un aviso que no sabemos si sale.
    expect(turneroWaConsentBox(clinic({ whatsappNotices: true }), "ana").shown).toBe(false);
    expect(turneroWaConsentBox(clinic({ ...WA, whatsappConsentDefault: true }), "ana")).toEqual({ shown: true, preset: true });
    // El default no hace aparecer la casilla de un profesional sin avisos.
    expect(turneroWaConsentBox(clinic({ ...WA, whatsappConsentDefault: true }), "beto")).toEqual({ shown: false, preset: false });
  });

  it("[GA-TEL-UPUB-1b] `waConsentForSubmit`: viaja `true` solo tildada y a la vista; nunca `false`", () => {
    const c = clinic({ ...WA, whatsappConsentDefault: true });
    expect(waConsentForSubmit(c, "ana", true)).toBe(true);
    expect(waConsentForSubmit(c, "ana", false)).toBeUndefined();
    expect(waConsentForSubmit(c, "beto", true)).toBeUndefined();
    expect(waConsentForSubmit(c, null, true)).toBeUndefined();
    expect(waConsentForSubmit(clinic({ whatsappNotices: true }), "ana", true)).toBeUndefined();
  });

  it("[GA-TEL-UPUB-1c] render: sin la clave del profesional no hay casilla ni texto de WhatsApp", () => {
    for (const html of [step(clinic(WA), { practitionerId: "beto" }), step(clinic(WA), { practitionerId: null }), step(clinic({ whatsappNotices: true }))]) {
      expect(checkbox(html)).toBe("");
      expect(html).not.toContain("WhatsApp");
    }
  });

  it("[GA-TEL-UPUB-1d] sin default: destildada y el texto legal plegado en «Qué significa»", () => {
    const html = step(clinic(WA), { waConsent: false });
    expect(checkbox(html)).not.toMatch(/checked/);
    expect(html).toMatch(/<details>[\s\S]*Qué significa[\s\S]*id="booking-waConsent-legal"[\s\S]*<\/details>/);
    expect(html).not.toContain("data-wa-legal-visible");
  });

  it("[GA-TEL-UPUB-1e] con default (D-WA2-10): tildada y el texto legal A LA VISTA (fuera de un <details>)", () => {
    const c = clinic({ ...WA, whatsappConsentDefault: true });
    const html = step(c, { waConsent: turneroWaConsentBox(c, "ana").preset });
    expect(checkbox(html)).toMatch(/checked=""/);
    expect(checkbox(html)).toContain('aria-describedby="booking-waConsent-legal"');
    expect(html).not.toContain("Qué significa");
    expect(html).not.toMatch(/<details>(?:(?!<\/details>)[\s\S])*booking-waConsent-legal/);
    expect(html).toMatch(new RegExp(`<p id="booking-waConsent-legal"[^>]*data-wa-legal-visible=""[^>]*>${esc(TURNERO_WA_CONSENT_TEXT)}</p>`));
    // Texto v2 (D-WA2-12), con paridad contra `lib/whatsapp/copy.ts` (el turnero no importa ese módulo).
    expect(TURNERO_WA_CONSENT_TEXT).toBe(WA_CONSENT_TEXT);
    expect(TURNERO_WA_CONSENT_TEXT).toContain("se cancelan");
    expect(TURNERO_WA_CONSENT_TEXT).toContain("o del profesional que te atiende");
  });

  it("[GA-TEL-UPUB-1f] el wizard decide el estado inicial por profesional y lo manda con el profesional del turno", () => {
    const src = read("components/booking/public-booking-wizard.tsx");
    expect(src).toMatch(/const waConsent = waChoice \?\? turneroWaConsentBox\(clinic, practitionerId\)\.preset;/);
    expect(src).toMatch(/submitPublicBooking\(\{[\s\S]*waConsent: waConsentForSubmit\(clinic, practitionerId, waConsent\)/);
    expect(src).toMatch(/<DataStep[\s\S]*practitionerId=\{practitionerId\}[\s\S]*onPhoneValidity=\{onPhoneValidity\}/);
    // Sin `preset` en el turnero (WA2-CONS: no audita el consentimiento; Z con el abogado).
    expect(src).not.toMatch(/submitPublicBooking\(\{[^}]*preset/);
  });
});

describe("[GA-TEL-UPUB-2] turnero: teléfonos con PhoneInput (C-TEL-3, filas 5-6)", () => {
  it("[GA-TEL-UPUB-2a] Celular y emergencia: `type=tel`, sin `name` en el visible, adorno +54 y label asociada", () => {
    const html = step(clinic());
    for (const id of ["booking-phone", "booking-emergencyPhone"]) {
      const input = tag(html, id);
      expect(input, id).toContain('type="tel"');
      expect(input, id).toContain('inputMode="tel"');
      expect(input, id).toContain('maxLength="24"');
      expect(input, id).not.toMatch(/\bname=/);
      expect(input, id).not.toMatch(/\brequired\b/);
      expect(html).toContain(`<label for="${id}" class="k-label">`);
    }
    expect(tag(html, "booking-phone")).toContain('autoComplete="tel-national"');
    expect(tag(html, "booking-emergencyPhone")).toContain('autoComplete="off"');
    expect(html.match(/data-phone-prefix="true"/g)?.length).toBe(2);
  });

  it("[GA-TEL-UPUB-2b] «Para otra persona» no autocompleta el celular propio", () => {
    const html = renderToStaticMarkup(
      <DataStep clinic={clinic()} session={{ email: "yo@x.com", fullName: "Yo", canBookForSelf: true }} hc={HC} setHc={() => {}} error={null} forWhom="other" onForWhomChange={() => {}} />,
    );
    expect(tag(html, "booking-phone")).toContain('autoComplete="off"');
  });

  it("[GA-TEL-UPUB-2c] un celular guardado (prefill en E.164) se ve en formato nacional con «Se guarda como …» + WhatsApp ✓", () => {
    const html = step(clinic(), { hc: { ...HC, phone: "+5491123456789" } });
    expect(tag(html, "booking-phone")).toContain('value="11 2345-6789"');
    expect(html).toContain("Se guarda como +54 9 11 2345-6789");
    expect(html).toContain("WhatsApp ✓");
  });

  it("[GA-TEL-UPUB-2d] `turneroPhoneValue`: E.164 si sirve, `\"\"` si vacío, lo tipeado si no sirve", () => {
    expect(turneroPhoneValue("+5491123456789", { empty: false, raw: "11 2345 6789" })).toBe("+5491123456789");
    expect(turneroPhoneValue(null, { empty: true, raw: "  " })).toBe("");
    expect(turneroPhoneValue(null, { empty: false, raw: "011 4321-5678" })).toBe("011 4321-5678");
  });

  it("[GA-TEL-UPUB-2e] marca de «no sirve»: bloquea mientras `hc` tenga ESE valor; sirve o cambia por otro lado → libera", () => {
    let f = turneroPhoneFlagsNext({}, "phone", "11 23", false);
    expect(turneroPhoneBlocked(f, { phone: "11 23", emergencyPhone: "" })).toBe(true);
    // «Para otra persona» (otro `hc`) o el prefill: el valor ya no es el marcado.
    expect(turneroPhoneBlocked(f, { phone: "", emergencyPhone: "" })).toBe(false);
    f = turneroPhoneFlagsNext(f, "emergencyPhone", "abc", false);
    expect(turneroPhoneBlocked(f, { phone: "+5491123456789", emergencyPhone: "abc" })).toBe(true);
    f = turneroPhoneFlagsNext(f, "phone", "+5491123456789", true);
    f = turneroPhoneFlagsNext(f, "emergencyPhone", "", true);
    expect(f).toEqual({});
    // Sin cambios, la misma referencia (no re-renderiza el wizard en cada tecla de un número válido).
    expect(turneroPhoneFlagsNext(f, "phone", "+5491123456789", true)).toBe(f);
  });

  it("[GA-TEL-UPUB-2f] «Confirmar» lo apaga un teléfono que no sirve, y lo dice en texto", () => {
    const src = read("components/booking/public-booking-wizard.tsx");
    expect(src).toMatch(/step === 3 &&\s*isTurneroHcComplete\([^)]*\{ contact: "either" \}\) &&\s*!phoneBlocked &&/);
    expect(src).toMatch(/\(phoneBlocked \? TURNERO_PHONE_BLOCKER : null\)/);
    expect(TURNERO_PHONE_BLOCKER).toBe("Revisá el teléfono antes de confirmar.");
  });
});

const consent: PortalWaConsent = {
  status: null,
  phoneMasked: "+54 9 11 ****-5678",
  phoneValid: true,
  phoneChanged: false,
  versionOutdated: false,
  currentVersion: "wa-2026-11-v2",
};
const card = (over: Partial<PortalWaConsent>, canGrant = true) =>
  renderToStaticMarkup(<WhatsAppConsentCard slug="norte" consent={{ ...consent, ...over }} canGrant={canGrant} />);
const cardBox = (html: string) => html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? "";

describe("[GA-TEL-UPUB-3] portal: «Avisos por WhatsApp» con los avisos por defecto (D-WA2-10)", () => {
  it("[GA-TEL-UPUB-3a] `waConsentCardPreset`: solo NULL + `consentDefault` + se puede activar", () => {
    expect(waConsentCardPreset({ ...consent, consentDefault: true }, true)).toBe(true);
    expect(waConsentCardPreset({ ...consent, consentDefault: false }, true)).toBe(false);
    expect(waConsentCardPreset(consent, true)).toBe(false);
    expect(waConsentCardPreset({ ...consent, consentDefault: true }, false)).toBe(false);
    // Un REVOKED nunca se pretilda, aunque llegara el flag.
    expect(waConsentCardPreset({ ...consent, status: "REVOKED", consentDefault: true }, true)).toBe(false);
    expect(waConsentCardPreset({ ...consent, status: "GRANTED", phoneChanged: true, consentDefault: true }, true)).toBe(false);
    expect(waConsentCardPreset({ ...consent, phoneValid: false, phoneMasked: null, consentDefault: true }, true)).toBe(false);
  });

  it("[GA-TEL-UPUB-3b] con default: tildada, texto legal a la vista y «Activar avisos» habilitado (nada se activa solo)", () => {
    const html = card({ consentDefault: true });
    expect(cardBox(html)).toMatch(/checked=""/);
    expect(html).toMatch(new RegExp(`<p id="portal-wa-norte-legal"[^>]*>${esc(WA_CONSENT_TEXT)}</p>`));
    expect(html).toMatch(/<button[^>]*>[^<]*Activar avisos/);
    expect(html).not.toMatch(/<button[^>]*aria-disabled="true"[^>]*>[^<]*Activar avisos/);
    expect(html).toContain("Desactivados");
  });

  it("[GA-TEL-UPUB-3c] sin default o REVOKED: destildada", () => {
    expect(cardBox(card({}))).not.toMatch(/checked/);
    expect(cardBox(card({ status: "REVOKED", consentDefault: true }))).not.toMatch(/checked/);
  });

  it("[GA-TEL-UPUB-3d] confirma con `preset` (arrancó tildada y no la tocó) y no vuelve a pretildar después", () => {
    const src = read("components/portal/whatsapp-consent-card.tsx");
    expect(src).toMatch(/setMyWhatsAppConsent\(\{ slug, granted, version: c\.currentVersion, preset: granted && preset && checked \}\)/);
    // Tocar la casilla es un acto propio: `preset` se apaga.
    expect(src).toMatch(/onChange=\{\(e\) => \{\s*setChecked\(e\.target\.checked\);\s*setPreset\(false\);/);
    expect(src).toMatch(/consentDefault: false \}\)\);\s*setChecked\(false\);\s*setPreset\(false\);/);
  });

  it("[GA-TEL-UPUB-3e] la bajada dice lo del texto v2 (suma la cancelación)", () => {
    expect(WA_PORTAL_COPY.offLead).toContain("se cancela");
    expect(card({})).toContain(WA_PORTAL_COPY.offLead);
  });
});

describe("[GA-TEL-UPUB-4] portal: teléfonos con PhoneInput (filas 7, 8 y 10)", () => {
  const phoneTag = (html: string, id: string) => {
    const t = tag(html, id);
    expect(t, id).toContain('type="tel"');
    expect(t, id).toContain('inputMode="tel"');
    expect(t, id).not.toMatch(/\bname=/);
    expect(html).toMatch(new RegExp(`<label for="${id}"`));
    return t;
  };

  it("[GA-TEL-UPUB-4a] incorporación: celular `mobile`, E.164 en formato nacional y el error del server en el campo", () => {
    const html = renderToStaticMarkup(
      <OnboardingForm
        initial={{ firstName: "Lu", lastName: "Paz", documentId: "34567890", phone: "+5491150234417", dateOfBirth: null, expectedUpdatedAt: null }}
        email="lu@x.com"
        next="/portal"
        termsHref="/terminos"
        privacyHref="/privacidad"
      />,
    );
    expect(phoneTag(html, "ob-phone")).toContain('value="11 5023-4417"');
    expect(html).toContain("WhatsApp ✓");
    expect(html).not.toContain("sin 0 ni 15");
    // Un fijo cargado de antes: en `mobile` es error en el acto (no se puede crear la cuenta con un fijo).
    const fijo = renderToStaticMarkup(
      <OnboardingForm
        initial={{ firstName: "Lu", lastName: "Paz", documentId: "34567890", phone: "+541143215678", dateOfBirth: null, expectedUpdatedAt: null }}
        email="lu@x.com"
        next="/portal"
        termsHref="/terminos"
        privacyHref="/privacidad"
      />,
    );
    expect(fijo).toContain('id="ob-phone-error"');
    expect(fijo).toContain("Tiene que ser un celular con WhatsApp");
  });

  const details: DetailsFormValues = { firstName: "Lu", lastName: "Paz", documentId: "34567890", dateOfBirth: "", phone: "011 15 5023 4417" };

  it("[GA-TEL-UPUB-4b] «Datos personales»: `detailsPayload` manda el teléfono SOLO si cambió (D-TEL-4)", () => {
    expect(detailsPayload(details, details)).not.toHaveProperty("phone");
    expect(detailsPayload({ ...details, firstName: "Lucía" }, details)).toMatchObject({ firstName: "Lucía", dateOfBirth: null });
    expect(detailsPayload({ ...details, firstName: "Lucía" }, details)).not.toHaveProperty("phone");
    expect(detailsPayload({ ...details, phone: "+5491150234417" }, details)).toMatchObject({ phone: "+5491150234417" });
    // Borrarlo es un cambio (el server responde «Cargá el teléfono.»).
    expect(detailsPayload({ ...details, phone: "" }, details)).toMatchObject({ phone: "" });
    expect(read("components/portal/profile/details-form.tsx")).toMatch(/updateMyProfile\(\{\s*\.\.\.detailsPayload\(v, initial\),/);
  });

  it("[GA-TEL-UPUB-4c] «Datos personales»: un crudo viejo que no parsea se ve con aviso, no con error", () => {
    const html = renderToStaticMarkup(
      <DetailsForm initial={{ ...details, phone: "llamar a la tarde" }} updatedAt={null} clinics={[]} propagationFoot="" maxDate="2026-11-25" />,
    );
    expect(phoneTag(html, "pf-phone")).toContain('value="llamar a la tarde"');
    expect(html).toContain('data-phone-help="warn"');
    expect(html).not.toContain('role="alert"');
  });

  it("[GA-TEL-UPUB-4d] «Pedir un cambio»: PhoneInput y sin tocarlo no viaja", () => {
    const current = { phone: "+5491150234417", email: "", insurerName: "", planName: "", memberId: "" };
    const html = renderToStaticMarkup(
      <ClinicChangeRequest slug="norte" clinicName="Norte" current={current} addresses={[]} addressesHref="/portal/perfil/domicilios" />,
    );
    // El `<dialog>` de la hoja se renderiza cerrado pero con el form adentro.
    expect(phoneTag(html, "cc-phone")).toContain('value="11 5023-4417"');
    expect(changesFrom(current, current)).toEqual({});
    expect(changesFrom({ ...current, phone: "+5491160001111" }, current)).toEqual({ phone: "+5491160001111" });
    expect(read("components/portal/profile/clinic-change-request.tsx")).toMatch(/<PhoneInput\s+id="cc-phone"/);
  });

  it("[GA-TEL-UPUB-4e] ningún `type=\"tel\"` suelto en los archivos de la sesión (el muerto, marcado)", () => {
    for (const rel of [
      "components/booking/wizard/data-step.tsx",
      "components/portal/auth/onboarding-form.tsx",
      "components/portal/profile/details-form.tsx",
      "components/portal/profile/clinic-change-request.tsx",
    ]) {
      expect(read(rel), rel).not.toMatch(/type(?:=|:\s*)["']tel["']/);
    }
    const dead = read("components/portal/profile-change-form.tsx");
    expect(dead.match(/phone-input-ok: componente muerto \(QF-GRD-H4\), sin montaje/g)?.length).toBe(2);
  });
});

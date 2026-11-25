/**
 * [GA-TEL-UCFG-*] GA WA2 · TEL-U-CFG (W3b) · `PhoneInput` en Configuración, el alta y Plataforma (diseño
 * `wip-20/ga-wa2-design.md` §A, filas 11-18 de «Adopción»; D-TEL-1, D-TEL-3, D-TEL-4).
 *
 * Símbolos reales con `renderToStaticMarkup` (vitest corre en `node`, sin DOM): se afirma que cada campo es el
 * `PhoneInput` con el modo que pide el server (un fijo en un campo de WhatsApp es error antes de guardar), que lo
 * guardado en E.164 se ve en formato nacional y que lo que viaja (hidden o payload) es lo que el schema espera. La
 * interacción (escribir, salir, interruptor) la cubre `ga-tel-input-logic.test.ts`; el E2E de W4, el click real.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

vi.mock("@/lib/clinic-contact", () => ({
  getClinicContact: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
  updateClinicContact: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/onboarding", () => ({
  saveOnboardingClinic: vi.fn(),
  completeOnboarding: vi.fn(),
  saveOnboardingLocation: vi.fn(),
  openPendingInvitation: vi.fn(),
}));
vi.mock("@/lib/tenant-settings", () => ({ setBusinessHours: vi.fn() }));
vi.mock("@/lib/locations", () => ({
  archiveLocation: vi.fn(),
  createLocation: vi.fn(),
  restoreLocation: vi.fn(),
  setPrimaryLocation: vi.fn(),
  updateLocation: vi.fn(),
}));
vi.mock("@/lib/practitioner-schedule", () => ({ savePractitionerWeek: vi.fn() }));
vi.mock("@/lib/platform-tenant-lifecycle", () => ({ updatePlatformTenantProfile: vi.fn() }));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({
  useConfirm: () => vi.fn(async () => true),
  useOptionalConfirm: () => vi.fn(async () => true),
}));

import { ClinicContactCard } from "@/components/configuracion/panels/clinic-contact-card";
import { locationPayloadFrom } from "@/components/configuracion/panels/locations-panel";
import {
  insuredContactUiOf,
  validateLeadContactDraft,
  type LeadContactSaved,
} from "@/components/configuracion/panels/mi-agenda-logic";
import { StepClinic } from "@/components/onboarding/steps-basic";
import { StepLocation } from "@/components/onboarding/steps-agenda";
import {
  TenantProfileForm,
  buildProfilePayload,
  profileFormFromDetail,
} from "@/components/plataforma/tenants/tenant-profile-drawer";
import { LEAD_CONTACT_PHONE_COPY } from "@/lib/practitioner-self-settings-logic";
import { PHONE_COPY } from "@/lib/phone-schema";
import { LocationInput } from "@/lib/locations-schemas";
import { TenantProfileFields } from "@/lib/platform-tenants-schemas";
import type { OnboardingTenant } from "@/lib/onboarding-internal";

const html = (el: ReactElement) => renderToStaticMarkup(el);
/** Cada `PhoneInput` es un `k-field` con su `<label>` y el `<input type="tel">`: devuelve el bloque del rótulo dado. */
function phoneBlock(h: string, label: string): string {
  const i = h.indexOf(`>${label}<`);
  if (i < 0) return "";
  const start = h.lastIndexOf('<div class="k-field"', i);
  const next = h.indexOf('<div class="k-field"', i);
  return h.slice(start, next < 0 ? undefined : next);
}
const tel = (block: string) => block.match(/<input[^>]*type="tel"[^>]*>/)?.[0] ?? "";
const hidden = (block: string) => block.match(/<input[^>]*type="hidden"[^>]*>/)?.[0] ?? "";
const attr = (tag: string, a: string) => tag.match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];
const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("[GA-TEL-UCFG] Configuración › Contacto (filas 11-12)", () => {
  const contact = (phone: string | null, whatsapp: string | null) =>
    html(
      <ClinicContactCard
        initial={{ phone, whatsapp, publicEmail: null, updatedAt: "2026-11-25T12:00:00.000Z" }}
      />
    );

  it("[GA-TEL-UCFG-1] los dos campos son `PhoneInput`: lo guardado en E.164 se ve nacional, con «Se guarda como …»", () => {
    const h = contact("+543414551234", "+5493415551234");
    const phone = phoneBlock(h, "Teléfono");
    const wa = phoneBlock(h, "WhatsApp");
    expect(attr(tel(phone), "value")).toBe("341 455-1234");
    expect(phone).toContain("Es un fijo: no sirve para WhatsApp");
    // Teléfono `any`: el fijo guardado ya no muestra el interruptor (GA WA2 · ZF2, ZB-2: el tipo lo dice el número).
    expect(phone).not.toContain("data-phone-kind");
    expect(attr(tel(wa), "value")).toBe("341 555-1234");
    expect(wa).toContain("Se guarda como +54 9 341 555-1234");
    expect(wa).toMatch(/data-phone-chip[^>]*>WhatsApp ✓</);
    // WhatsApp `mobile`: sin interruptor Celular/Fijo.
    expect(wa).not.toContain("data-phone-kind");
    // Número del consultorio, no el de quien edita: el navegador no sugiere el propio.
    expect(attr(tel(phone), "autoComplete") ?? attr(tel(phone), "autocomplete")).toBe("off");
    expect(attr(tel(wa), "autoComplete") ?? attr(tel(wa), "autocomplete")).toBe("off");
  });

  it("[GA-TEL-UCFG-2] un fijo guardado como WhatsApp (dato viejo) se marca como error de entrada, no se esconde", () => {
    const wa = phoneBlock(contact(null, "+543414551234"), "WhatsApp");
    expect(wa).toContain(PHONE_COPY.landlineForWa);
    expect(tel(wa)).toContain('aria-invalid="true"');
  });

  it("[GA-TEL-UCFG-3] el valor que no parsea se muestra tal cual con aviso (D-TEL-2), sin borrarlo", () => {
    const phone = phoneBlock(contact("int. 23", null), "Teléfono");
    expect(attr(tel(phone), "value")).toBe("int. 23");
    expect(phone).toContain("Este teléfono está cargado de una forma que no reconocemos");
  });

  it("[GA-TEL-UCFG-4] lo no válido viaja crudo (no `null` = «borrar»): el `onChange` arma `e164 ?? raw`", () => {
    const s = src("components/configuracion/panels/clinic-contact-card.tsx");
    expect(s).toMatch(/set\("phone", e164 \?\? \(m\.empty \? "" : m\.raw\)\)/);
    expect(s).toMatch(/set\("whatsapp", e164 \?\? \(m\.empty \? "" : m\.raw\)\)/);
    expect(s).toMatch(/label="WhatsApp"\s+mode="mobile"/);
  });
});

describe("[GA-TEL-UCFG] Configuración › Sedes (fila 13)", () => {
  const fd = (phone: string) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ name: "Centro", address: "", addressLine2: "", city: "", provinceCode: "", postalCode: "" })) f.set(k, v);
    f.set("phone", phone);
    return f;
  };

  it("[GA-TEL-UCFG-5] D-TEL-4: editando, el teléfono sin tocar no viaja; tocado o en el alta, sí (y el schema lo normaliza)", () => {
    expect(locationPayloadFrom(fd("+541143215678"), { phone: "+541143215678" })).not.toHaveProperty("phone");
    // Un viejo que no parsea, sin tocar: tampoco viaja (si viajara, `phoneField` frenaría el guardado de la sede).
    expect(locationPayloadFrom(fd("int. 23"), { phone: "int. 23" })).not.toHaveProperty("phone");
    expect(locationPayloadFrom(fd("+5491123456789"), { phone: "+541143215678" }).phone).toBe("+5491123456789");
    expect(locationPayloadFrom(fd(""), { phone: "+541143215678" }).phone).toBe("");
    expect(locationPayloadFrom(fd("+541143215678")).phone).toBe("+541143215678");
    const parsed = LocationInput.partial().safeParse(locationPayloadFrom(fd("+541143215678"), { phone: "+541143215678" }));
    expect(parsed.success && parsed.data.phone).toBeUndefined();
  });

  it("[GA-TEL-UCFG-6] el Drawer usa `PhoneInput` con hidden `phone` (avisa a `useFormDirty`) y la lista muestra el número formateado", () => {
    const s = src("components/configuracion/panels/locations-panel.tsx");
    expect(s).toMatch(/<PhoneInput\s+label="Teléfono"\s+name="phone"\s+mode="any"/);
    expect(s).toContain("formatPhone(l.phone)");
    expect(s).not.toMatch(/type="tel"/);
  });
});

describe("[GA-TEL-UCFG] Mi agenda › celular de contacto (fila 14, D-TEL-1, D-TEL-3)", () => {
  const saved: LeadContactSaved = { contactWhatsapp: null, show: false, consentAt: null };
  const v = (phone: string) => validateLeadContactDraft({ phone, show: true, accept: true }, saved);

  it("[GA-TEL-UCFG-7] celular AR (con o sin 9/15, 10 dígitos ambiguos = celular) → E.164; fijo, extranjero e incompleto, con su motivo", () => {
    for (const raw of ["+5491123456789", "011 15 2345-6789", "11 2345 6789", "+54 9 11 2345-6789"]) {
      expect(v(raw)).toMatchObject({ ok: true, input: { contactWhatsapp: "+5491123456789" } });
    }
    expect(v("011 4321-5678")).toEqual({ ok: false, errors: { contactWhatsapp: LEAD_CONTACT_PHONE_COPY.landline } });
    expect(v("+59899123456")).toEqual({ ok: false, errors: { contactWhatsapp: LEAD_CONTACT_PHONE_COPY.not_ar } });
    expect(v("0059899123456")).toEqual({ ok: false, errors: { contactWhatsapp: LEAD_CONTACT_PHONE_COPY.not_ar } });
    expect(v("2345-6789")).toEqual({ ok: false, errors: { contactWhatsapp: LEAD_CONTACT_PHONE_COPY.missing_area_code } });
    expect(insuredContactUiOf({ contactWhatsapp: "+5491123456789", contactConsentAt: null }).canEnable).toBe(true);
    expect(insuredContactUiOf({ contactWhatsapp: "+543414551234", contactConsentAt: null }).canEnable).toBe(false);
  });

  it("[GA-TEL-UCFG-8] el campo es `PhoneInput` `mobile` + `arOnly` y la lógica ya no importa el shim", () => {
    const panel = src("components/configuracion/panels/mi-agenda-panel.tsx");
    expect(panel).toMatch(/<PhoneInput\s+label=\{COPY\.phoneLabel\}\s+mode="mobile"\s+arOnly/);
    expect(panel).toMatch(/edit\(\{ phone: e164 \?\? \(m\.empty \? "" : m\.raw\) \}\)/);
    const logic = src("components/configuracion/panels/mi-agenda-logic.ts");
    expect(logic).not.toMatch(/from\s+["']@\/lib\/phone-e164["']/);
    expect(logic).toMatch(/from\s+["']@\/lib\/phone["']/);
  });
});

describe("[GA-TEL-UCFG] Alta (filas 15-17)", () => {
  const TENANT: OnboardingTenant = {
    id: "t1",
    name: "Consultorio Norte",
    slug: "consultorio-norte",
    phone: "+541143215678",
    whatsapp: "011 15 2345-6789",
    publicEmail: null,
    businessHoursStart: 8,
    businessHoursEnd: 19,
    agendaSlotMinutes: 30,
    vertical: "KINESIOLOGY",
  };

  it("[GA-TEL-UCFG-9] paso Consultorio: hidden `phone`/`whatsapp` con el E.164 (un viejo crudo sale normalizado)", () => {
    const h = html(<StepClinic tenant={TENANT} patientIdentity={false} legalAccepted />);
    const phone = phoneBlock(h, "Teléfono");
    const wa = phoneBlock(h, "WhatsApp");
    expect(attr(hidden(phone), "name")).toBe("phone");
    expect(attr(hidden(phone), "value")).toBe("+541143215678");
    expect(attr(tel(phone), "name")).toBeUndefined();
    expect(attr(hidden(wa), "name")).toBe("whatsapp");
    expect(attr(hidden(wa), "value")).toBe("+5491123456789");
    expect(wa).not.toContain("data-phone-kind");
  });

  it("[GA-TEL-UCFG-10] paso Sede: hidden `phone` con el E.164 y la pista de opcional", () => {
    const h = html(
      <StepLocation location={{ id: "l1", name: "Principal", city: null, province: null, phone: "011 4321-5678" } as never} />
    );
    const phone = phoneBlock(h, "Teléfono de la sede");
    expect(attr(hidden(phone), "name")).toBe("phone");
    expect(attr(hidden(phone), "value")).toBe("+541143215678");
    expect(phone).toContain("Es un fijo: no sirve para WhatsApp");
  });
});

describe("[GA-TEL-UCFG] Plataforma › Editar datos (fila 18)", () => {
  const detail = {
    name: "Movare",
    legalName: null,
    taxId: null,
    phone: "+543414551234",
    whatsapp: "+5493415551234",
    publicEmail: null,
  };

  it("[GA-TEL-UCFG-11] `PhoneInput` con `autoComplete=\"off\"` (datos de terceros), `any` y `mobile`", () => {
    const form = profileFormFromDetail(detail);
    const h = html(
      <TenantProfileForm
        form={form}
        dirty={false}
        pending={false}
        error={null}
        fieldErrors={{}}
        onChange={() => {}}
        onSubmit={() => {}}
        onCancel={() => {}}
      />
    );
    const phone = phoneBlock(h, "Teléfono");
    const wa = phoneBlock(h, "WhatsApp");
    expect(attr(tel(phone), "value")).toBe("341 455-1234");
    expect(attr(tel(phone), "autoComplete") ?? attr(tel(phone), "autocomplete")).toBe("off");
    expect(attr(tel(wa), "autoComplete") ?? attr(tel(wa), "autocomplete")).toBe("off");
    // GA WA2 · ZF2 (ZB-2): el fijo guardado no muestra el interruptor; aparece solo si se tipea un ambiguo.
    expect(phone).not.toContain("data-phone-kind");
    expect(wa).not.toContain("data-phone-kind");
  });

  it("[GA-TEL-UCFG-12] D-TEL-4: un teléfono que nadie tocó no viaja; uno cambiado viaja en E.164 y el schema lo acepta", () => {
    const initial = profileFormFromDetail({ ...detail, phone: "int. 23" });
    expect(buildProfilePayload("t1", "v1", initial, initial)).toEqual({ tenantId: "t1", expectedUpdatedAt: "v1" });
    const payload = buildProfilePayload("t1", "v1", initial, { ...initial, whatsapp: "+5491123456789" });
    expect(payload).toEqual({ tenantId: "t1", expectedUpdatedAt: "v1", whatsapp: "+5491123456789" });
    // Un fijo como WhatsApp lo frena el schema del server (además del error del campo).
    expect(TenantProfileFields.safeParse({ whatsapp: "+543414551234" }).success).toBe(false);
    const s = src("components/plataforma/tenants/tenant-profile-drawer.tsx");
    expect(s).toMatch(/onChange\("whatsapp", e164 \?\? \(m\.empty \? "" : m\.raw\)\)/);
  });
});

/**
 * [GA-TEL-USHOW*] GA WA2 · W3b · TEL-U-SHOW: visualización con `formatPhone` / `waMeHref`, los dos formularios de
 * contacto con `PhoneInput` (adopción #19-20) y la baja del ratchet de shims (`lib/phone-e164.ts` / `lib/phone-format.ts`
 * → `lib/phone.ts`).
 *
 * Qué fija cada bloque:
 *   - Migraciones con el MISMO comportamiento (prefill del portal, número propio del profesional, import de pacientes):
 *     se comparan contra el shim, que `tests/unit/phone-e164.test.ts` custodia sin cambios.
 *   - Migraciones que cambian a propósito (D-TEL-3, extranjero con `+` apto para WhatsApp): el WhatsApp del consultorio
 *     (links y mails), el chat con el paciente desde la ficha y el turno, y el consentimiento (alineado con el envío,
 *     `patientBlock` de `lib/whatsapp/logic.ts`). Un fijo sigue sin link.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeArMobile, toArMobileE164 } from "@/lib/phone-e164";
import { formatArPhone } from "@/lib/phone-format";
import { prefillPhone } from "@/lib/portal-onboarding-prefill-internal";
import { leadContactPhone, LEAD_CONTACT_PHONE_COPY } from "@/lib/practitioner-self-settings-logic";
import { normalizeImportPhones } from "@/lib/patient-import/normalize";
import { phoneActionsFor, sharePhone, shareNotice, visibleShareContact } from "@/lib/booking-share";
import { lateCancelContact, lateCancelWhatsAppHref } from "@/lib/booking-fee-message-logic";
import { clinicContactLinks } from "@/components/booking/clinic-contact";
import { clinicContactHrefs } from "@/components/portal/clinic/clinic-contact-links";
import { ticketContactRows } from "@/components/plataforma/inbox/inbox-logic";
import { patientRowSubline } from "@/components/patients/patients-list";
import { writeWaConsentInTx } from "@/lib/whatsapp/consent-internal";

vi.mock("server-only", () => ({}));
// `patients-list.tsx` es una isla que importa actions: se cortan como en `render/as1b-patients-list.test.tsx`.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/pacientes", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/patients-bulk-assign", () => ({ bulkAssignPatients: vi.fn() }));
vi.mock("@/lib/patients", () => ({ setPatientArchived: vi.fn() }));

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Las formas que se cargan de verdad: celular AR en sus variantes, fijo, sin área, extranjero válido y de largo raro. */
const BATTERY = [
  "",
  "   ",
  "011 15 2345-6789",
  "+54 9 11 2345 6789",
  "+5491123456789",
  "11 2345 6789",
  "9 11 2345 6789",
  "0351 15 512-3456",
  "+54 9 2966 12-3456",
  "011 4321-5678",
  "+54 11 4321 5678",
  "4321-5678",
  "15 2345 6789",
  "+598 99 123 456",
  "0059899123456",
  "+1 415 555 0100",
  "+1 23",
  "00 1 23",
  "abc",
  "12345",
  "+5491023456789",
];

const MOBILE = "+5491123456789";
const LANDLINE = "+541143215678";
const FOREIGN = "+59899123456";

describe("[GA-TEL-USHOW1] migraciones con el mismo comportamiento que el shim", () => {
  it("[GA-TEL-USHOW1a] prefillPhone = toArMobileE164 + formatArPhone sin «+54 9 »", () => {
    const old = (raw: string | null) => {
      const s = (raw ?? "").trim();
      if (!s) return null;
      const e = toArMobileE164(s);
      return e ? formatArPhone(e).replace(/^\+54 9 /, "") : s;
    };
    for (const raw of [...BATTERY, null]) expect(prefillPhone(raw), String(raw)).toBe(old(raw));
  });

  it("[GA-TEL-USHOW1b] leadContactPhone = normalizeArMobile, motivo incluido (CHECK `+549` de M21)", () => {
    for (const raw of BATTERY) expect(leadContactPhone(raw), raw).toEqual(normalizeArMobile(raw));
    // Cada motivo posible tiene copy (mi-agenda-logic indexa con ellos).
    for (const raw of BATTERY) {
      const r = leadContactPhone(raw);
      if (!r.ok) expect(LEAD_CONTACT_PHONE_COPY[r.reason]).toBeTruthy();
    }
  });

  it("[GA-TEL-USHOW1c] import de pacientes: solo el celular AR pasa a E.164; fijo y extranjero quedan crudos con aviso", () => {
    for (const raw of BATTERY.filter((r) => r.trim())) {
      const out = normalizeImportPhones(raw);
      const m = normalizeArMobile(raw.trim().replace(/\s+/g, " "));
      if (!out.phones.length) continue;
      expect(out.phones[0]!.e164, raw).toBe(m.ok);
      if (m.ok) expect(out.phones[0]!.value).toBe(m.e164);
    }
    expect(normalizeImportPhones("+598 99 123 456")).toMatchObject({
      phones: [{ value: "+598 99 123 456", e164: false }],
      warnings: ["PHONE_NOT_MOBILE"],
    });
    expect(normalizeImportPhones("011 4321-5678").phones[0]).toMatchObject({ value: "011 4321-5678", e164: false });
  });
});

describe("[GA-TEL-USHOW2] chat con el paciente (ficha, turno, link de pago): D-TEL-3", () => {
  it("[GA-TEL-USHOW2a] extranjero con `+` abre el chat; antes caía en «no es de Argentina»", () => {
    expect(normalizeArMobile("+598 99 123 456")).toEqual({ ok: false, reason: "not_ar" });
    expect(sharePhone("+598 99 123 456")).toEqual({ ok: true, e164: FOREIGN });
    expect(visibleShareContact("+598 99 123 456")).toEqual({ status: "ok", e164: FOREIGN });
    expect(phoneActionsFor("+598 99 123 456")).toMatchObject({ waChatHref: "https://wa.me/59899123456", reason: null });
  });

  it("[GA-TEL-USHOW2b] celular AR igual que antes; fijo y sin área siguen sin chat, con su aviso", () => {
    for (const raw of ["011 15 2345-6789", "+54 9 11 2345 6789", "11 2345 6789"]) {
      expect(visibleShareContact(raw)).toEqual({ status: "ok", e164: MOBILE });
    }
    expect(visibleShareContact("011 4321-5678")).toEqual({ status: "invalid", reason: "landline" });
    expect(visibleShareContact("4321-5678")).toEqual({ status: "invalid", reason: "missing_area_code" });
    expect(visibleShareContact(null)).toEqual({ status: "invalid", reason: "empty" });
    expect(shareNotice({ status: "invalid", reason: "landline" })?.detail).toContain("es un fijo");
    expect(phoneActionsFor("011 4321-5678")).toMatchObject({ waChatHref: null, reason: "landline" });
  });
});

describe("[GA-TEL-USHOW3] WhatsApp del consultorio (turnero, portal, cargo por ausencia, Plataforma): D-TEL-3", () => {
  it("[GA-TEL-USHOW3a] turnero: extranjero con link, fijo sin link, teléfono formateado", () => {
    expect(clinicContactLinks({ whatsapp: MOBILE, phone: "011 4321-5678" })).toEqual({
      waUrl: `https://wa.me/5491123456789?text=${encodeURIComponent("Hola, tengo una consulta antes de sacar un turno online.")}`,
      telUrl: "tel:01143215678",
      phoneLabel: "+54 11 4321-5678",
    });
    expect(clinicContactLinks({ whatsapp: FOREIGN }).waUrl).toMatch(/^https:\/\/wa\.me\/59899123456\?text=/);
    expect(clinicContactLinks({ whatsapp: LANDLINE }).waUrl).toBeNull();
    // Lo que no parsea se muestra tal cual (D-TEL-2, lectura tolerante).
    expect(clinicContactLinks({ phone: "Int. 1234-56" }).phoneLabel).toBe("Int. 1234-56");
  });

  it("[GA-TEL-USHOW3b] portal (detalle del turno): extranjero con link, fijo sin", () => {
    expect(clinicContactHrefs({ whatsapp: FOREIGN, phone: null } as never).whatsapp).toMatch(/^https:\/\/wa\.me\/59899123456\?text=/);
    expect(clinicContactHrefs({ whatsapp: LANDLINE, phone: null } as never).whatsapp).toBeNull();
    expect(clinicContactHrefs({ whatsapp: MOBILE, phone: null } as never).whatsapp).toBe(
      `https://wa.me/5491123456789?text=${encodeURIComponent("Hola, te escribo por un turno.")}`
    );
  });

  it("[GA-TEL-USHOW3c] cancelación tarde: label legible y link igual al de antes para el celular AR", () => {
    const at = "2026-12-01T13:00:00.000Z";
    const c = lateCancelContact({ whatsapp: "011 15 2345-6789", phone: null }, at);
    expect(c.whatsappLabel).toBe("+54 9 11 2345-6789");
    expect(c.whatsappHref).toMatch(/^https:\/\/wa\.me\/5491123456789\?text=/);
    expect(lateCancelContact({ whatsapp: FOREIGN, phone: null }, at).whatsappLabel).toBe(FOREIGN);
    expect(lateCancelWhatsAppHref(LANDLINE, at)).toBeNull();
    expect(lateCancelWhatsAppHref(FOREIGN, at)).toMatch(/^https:\/\/wa\.me\/59899123456\?text=/);
  });

  it("[GA-TEL-USHOW3d] bandeja de Plataforma: teléfonos con formatPhone y wa.me para un extranjero", () => {
    const t = {
      kind: "LEAD",
      source: "WEB",
      contact: { name: "Ana", email: null, phone: "011 15 2345-6789", userId: null, tenant: null, clinicName: null, planInterest: null },
    } as never;
    const rows = ticketContactRows(t);
    expect(rows.find((r) => r.label === "Teléfono")?.value).toBe("+54 9 11 2345-6789");
    expect(rows.find((r) => r.label === "WhatsApp")).toMatchObject({ value: "+54 9 11 2345-6789", href: "https://wa.me/5491123456789" });
    const foreign = ticketContactRows({
      kind: "LEAD",
      source: "WEB",
      contact: { name: null, email: null, phone: "+598 99 123 456", userId: null, tenant: null, clinicName: null, planInterest: null },
    } as never);
    expect(foreign.find((r) => r.label === "WhatsApp")?.href).toBe("https://wa.me/59899123456");
    const landline = ticketContactRows({
      kind: "LEAD",
      source: "WEB",
      contact: { name: null, email: null, phone: "011 4321-5678", userId: null, tenant: null, clinicName: null, planInterest: null },
    } as never);
    expect(landline.find((r) => r.label === "WhatsApp")).toBeUndefined();
  });
});

describe("[GA-TEL-USHOW4] lista de pacientes y ficha con formatPhone", () => {
  it("[GA-TEL-USHOW4a] la sublínea muestra el teléfono como se dicta; lo raro, tal cual; vacío = «—»", () => {
    expect(patientRowSubline({ access: "full", documentId: null, phone: "+5491123456789" })).toBe("+54 9 11 2345-6789");
    expect(patientRowSubline({ access: "admin", documentId: null, phone: "011 15 2345-6789" })).toBe("+54 9 11 2345-6789");
    expect(patientRowSubline({ access: "full", documentId: null, phone: "4321-5678" })).toBe("4321-5678");
    expect(patientRowSubline({ access: "full", documentId: null, phone: "  " })).toBe("—");
    expect(patientRowSubline({ access: "full", documentId: null, phone: null })).toBe("—");
  });

  it("[GA-TEL-USHOW4b] hero y «Datos» pasan el teléfono y los otros teléfonos por formatPhone", () => {
    // GA WA2 · ZF3 ([GA-WA2-ZF3-6]): `formatPhone` corre en el SERVER (`patientPhoneLabels` en la page) y el hero y
    // «Datos» leen el texto del contexto (`usePhoneLabel`): el parser ya no viaja en la carga inicial de la ficha.
    const hero = read("components/patients/profile/hero.tsx");
    expect(hero).toMatch(/const shown = usePhoneLabel\(\)\(phone\);/);
    expect(hero).toMatch(/\{phoneLabel\(ph\)\}/);
    expect(read("components/patients/patient-profile.tsx")).toMatch(/<div key=\{ph\}>\{phoneLabel\(ph\)\}<\/div>/);
    expect(read("lib/patient-phone-labels.ts")).toMatch(/out\[s\] = formatPhone\(s\)/);
    expect(read("app/(app)/pacientes/[id]/page.tsx").match(/phoneLabels=\{patientPhoneLabels\(/g)).toHaveLength(2);
  });
});

describe("[GA-TEL-USHOW5] formularios de contacto con PhoneInput (adopción #19-20)", () => {
  for (const rel of ["components/landing/contact-form.tsx", "components/contact/session-ticket-form.tsx"]) {
    it(`[GA-TEL-USHOW5] ${rel}: PhoneInput opcional con name="phone" y sin <input type="tel"> propio`, () => {
      const src = read(rel);
      expect(src).toMatch(/<PhoneInput\b[^>]*\bname="phone"[^>]*\boptional\b/);
      expect(src).not.toMatch(/<input[^>]*type="tel"/);
    });
  }
  it("[GA-TEL-USHOW5b] la landing remonta el control al vaciar el form tras el envío (form.reset no lo limpia)", () => {
    const src = read("components/landing/contact-form.tsx");
    expect(src).toMatch(/<PhoneInput key=\{phoneResetKey\}/);
    expect(src).toMatch(/setPhoneResetKey\(\(k\) => k \+ 1\)/);
  });
});

describe("[GA-TEL-USHOW6] consentimiento alineado con el envío (D-TEL-3)", () => {
  function fakeTx(phone: string) {
    const updates: unknown[] = [];
    const model = new Proxy(
      {},
      {
        get: (_t, method: string) => async (args: unknown) => {
          if (method === "findFirst") return { id: "p1", phone, waConsent: null, waPhoneE164: null, waConsentVersion: null };
          if (method === "updateMany") updates.push(args);
          return { count: 1 };
        },
      }
    );
    const tx = new Proxy({}, { get: () => model });
    return { tx: tx as never, updates };
  }
  const W = { tenantId: "t1", patientId: "p1", granted: true, version: "wa-2026-11-v2", source: "STAFF" as const, byUserId: "u1", actorId: "u1" };

  it("[GA-TEL-USHOW6a] un paciente del exterior puede consentir; queda anclado a su E.164", async () => {
    const { tx, updates } = fakeTx("+598 99 123 456");
    expect(await writeWaConsentInTx(tx, W)).toMatchObject({ ok: true, status: "GRANTED" });
    expect(JSON.stringify(updates[0])).toContain(`"waPhoneE164":"${FOREIGN}"`);
  });

  it("[GA-TEL-USHOW6b] un fijo sigue rechazado; el celular AR, igual que antes", async () => {
    expect(await writeWaConsentInTx(fakeTx("011 4321-5678").tx, W)).toEqual({ ok: false, reason: "invalid_phone" });
    const { tx, updates } = fakeTx("011 15 2345-6789");
    expect(await writeWaConsentInTx(tx, W)).toMatchObject({ ok: true });
    expect(JSON.stringify(updates[0])).toContain(`"waPhoneE164":"${MOBILE}"`);
  });
});

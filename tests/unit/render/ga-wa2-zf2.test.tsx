/**
 * [GA-WA2-ZF2-*] GA WA2 · ZF2 (fixer de UI del cierre de WA2) · render y cableado de los hallazgos ZB-1..ZB-9 del revisor
 * ZB (y la nota de `optionHint`). Símbolos reales con `renderToStaticMarkup` (vitest en `node`, sin jsdom); se mockean
 * solo la red (server actions), el router y los hooks de toast/confirm. Lo que un render estático no ejecuta (el efecto
 * del foco de la tira, los `onChange`) se fija con su lógica pura (`tests/unit/ga-wa2-zf2-logic.test.ts`) y con pines de
 * fuente. Correr con TZ=UTC.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/availability-actions", () => ({
  listAvailableSlots: vi.fn(async () => ({ ok: false, error: "x" })),
  listAvailableDays: vi.fn(async () => ({ ok: false, error: "x" })),
  classifyBookingInstant: vi.fn(async () => ({ ok: false, error: "x" })),
}));
vi.mock("@/lib/clinic-contact", () => ({
  getClinicContact: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
  updateClinicContact: vi.fn(async () => ({ ok: false, error: "no se debería llamar" })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/agenda",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patient-search", () => ({ searchPatientsForBooking: vi.fn(async () => []) }));
vi.mock("@/lib/whatsapp-consent-actions", () => ({ setPatientWhatsAppConsent: vi.fn() }));
vi.mock("@/lib/diagnosis", () => ({}));
vi.mock("@/lib/patients", () => ({ createPatient: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({
  useConfirm: () => vi.fn(async () => true),
  useOptionalConfirm: () => vi.fn(async () => true),
}));

import { PhoneInput } from "@/components/ui/phone-input";
import { DayChips } from "@/components/agenda/booking-modal/slot-picker";
import { ScheduleSection } from "@/components/agenda/booking-modal/schedule-section";
import { inlinePhoneError } from "@/components/agenda/booking-modal/patient-section";
import modalStyles from "@/components/agenda/booking-modal/booking-modal.module.css";
import { clinicContactPayload, saveClinicContactForm } from "@/components/configuracion/panels/clinic-contact-card";
import { WA_COEXISTENCE_COPY } from "@/lib/whatsapp/copy";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const visible = (h: string) => h.match(/<input[^>]*type="tel"[^>]*>/)?.[0] ?? "";
const TODAY = "2026-11-10";
const noop = () => {};

describe("[GA-WA2-ZF2-1] tira de días: un chip tabbable y visible; el foco tras ←/→ lo pone un efecto (ZB-1)", () => {
  it("paginado a la mitad 1 con el elegido en la 0: el tabIndex=0 es el primer chip de la mitad 1 (y uno solo)", () => {
    const html = renderToStaticMarkup(
      <DayChips day={TODAY} today={TODAY} onGo={noop} strip={{ start: TODAY, page: 1 }} onPage={noop} />
    );
    const tabbable = html.match(/<button[^>]*tabindex="0"[^>]*>/g) ?? [];
    // Los ‹ › son botones sin tabIndex: solo cuentan los chips.
    const chips = tabbable.filter((b) => b.includes('role="radio"'));
    expect(chips).toHaveLength(1);
    expect(chips[0]).toContain('data-desk="1"');
    expect(chips[0]).toContain('aria-checked="false"');
  });

  it("sin paginar: el tabbable es el elegido", () => {
    const html = renderToStaticMarkup(<DayChips day="2026-11-12" today={TODAY} onGo={noop} strip={{ start: TODAY, page: 0 }} onPage={noop} />);
    const chips = (html.match(/<button[^>]*tabindex="0"[^>]*>/g) ?? []).filter((b) => b.includes('role="radio"'));
    expect(chips).toHaveLength(1);
    expect(chips[0]).toContain('aria-checked="true"');
  });

  it("fuente: ←/→ anotan el día pendiente y un efecto sin deps lo enfoca cuando el chip ya se ve (sin robar el foco)", () => {
    const src = read("components/agenda/booking-modal/slot-picker.tsx");
    expect(src).toContain("const tabStop = dayStripTabStop(chips, day, s.page);");
    expect(src).toContain("tabIndex={i === tabStop ? 0 : -1}");
    expect(src).toMatch(/focusPending\.current = chips\[next\]\.key;\s*refs\.current\[next\]\?\.focus\(\);\s*onGo\(chips\[next\]\.key\);/);
    // El efecto corre en cada render (sin array de deps) y solo suelta el pendiente cuando el foco quedó en el chip.
    expect(src).toMatch(/if \(typeof document !== "undefined" && document\.activeElement === el\) focusPending\.current = null;\s*\}\);/);
    expect(src).toContain("!!groupRef.current?.contains(active)");
    expect(src).toContain('<div ref={groupRef} role="radiogroup" aria-label="Día"');
  });
});

describe("[GA-WA2-ZF2-2] PhoneInput: un celular guardado no muestra el interruptor (ZB-2)", () => {
  it("controlado y no controlado, celular y fijo guardados: sin `data-phone-kind`", () => {
    for (const el of [
      <PhoneInput key="a" value="+5491123456789" onChange={noop} label="Teléfono" />,
      <PhoneInput key="b" name="phone" defaultValue="+5491123456789" label="Teléfono" />,
      <PhoneInput key="c" value="+541143215678" onChange={noop} label="Teléfono" />,
    ]) {
      const h = renderToStaticMarkup(el);
      expect(h).not.toContain("data-phone-kind");
    }
  });

  it("fuente: el estado `kindKnown` se arma al montar, al editar y al salir", () => {
    const src = read("components/ui/phone-input.tsx");
    expect(src).toContain("useState(init.kindKnown)");
    expect(src).toContain("setKindKnown(kindKnownAfterEdit(raw, nextKind));");
    expect(src).toContain("settlePhoneText(text, kindChoice, kindKnown)");
    expect(src).toContain("setKindKnown(next.kindKnown);");
  });
});

describe("[GA-WA2-ZF2-3] contacto del consultorio: lo no tocado no viaja (ZB-3, D-TEL-4)", () => {
  const legacy = { phone: "4321-5678", whatsapp: "4321-5678", publicEmail: "" };

  it("payload: un viejo que no parsea, sin tocar, no viaja; el email sí", () => {
    expect(clinicContactPayload({ ...legacy, publicEmail: "hola@consultorio.com" }, legacy)).toEqual({ publicEmail: "hola@consultorio.com" });
    // Un viejo «011 15 …» que el PhoneInput reemite en E.164 sigue siendo «no tocado».
    const old = { phone: "011 15 2345-6789", whatsapp: "", publicEmail: "" };
    expect(clinicContactPayload({ ...old, phone: "+5491123456789" }, old)).toEqual({ publicEmail: "" });
    // Cambiado de verdad: viaja.
    expect(clinicContactPayload({ ...old, whatsapp: "+5491199998888" }, old)).toEqual({ whatsapp: "+5491199998888", publicEmail: "" });
  });

  it("guardar el email con un WhatsApp viejo inválido: no lo frena el zod y la action recibe solo el email", async () => {
    const update = vi.fn(async () => ({ ok: true as const, data: { updatedAt: "2026-11-25T10:00:00.000Z", changed: ["publicEmail" as const] } }));
    const load = vi.fn();
    const out = await saveClinicContactForm(
      { ...legacy, publicEmail: "Hola@Consultorio.com" },
      legacy,
      "2026-11-25T09:00:00.000Z",
      update,
      load
    );
    expect(out).toEqual({
      ok: true,
      updatedAt: "2026-11-25T10:00:00.000Z",
      // Lo que no viajó queda como estaba; el email, normalizado por el zod.
      saved: { phone: "4321-5678", whatsapp: "4321-5678", publicEmail: "hola@consultorio.com" },
    });
    expect(update).toHaveBeenCalledWith({ publicEmail: "Hola@Consultorio.com" }, "2026-11-25T09:00:00.000Z");
  });

  it("si la persona SÍ toca el WhatsApp y queda un fijo, el zod lo frena antes de mandar", async () => {
    const update = vi.fn();
    const out = await saveClinicContactForm({ ...legacy, whatsapp: "+541143215678" }, legacy, "v", update, vi.fn());
    expect(out.ok).toBe(false);
    expect(update).not.toHaveBeenCalled();
    if (!out.ok) expect(out.fieldErrors.whatsapp).toBeTruthy();
  });
});

describe("[GA-WA2-ZF2-4] PhoneInput parejo con los campos de cada superficie (ZB-4)", () => {
  it("`inputClassName` reemplaza `k-input` (siempre con `k-mono`); sin él, `k-input`", () => {
    const lg = visible(renderToStaticMarkup(<PhoneInput name="phone" defaultValue="" inputClassName="k-input k-input-lg" />));
    expect(lg).toMatch(/class="k-input k-input-lg k-mono"/);
    const portal = visible(renderToStaticMarkup(<PhoneInput name="phone" defaultValue="" inputClassName="portal_input" />));
    expect(portal).toMatch(/class="portal_input k-mono"/);
    const base = visible(renderToStaticMarkup(<PhoneInput name="phone" defaultValue="" />));
    expect(base).toMatch(/class="k-input k-mono"/);
  });

  it("fuente: el portal pasa su `s.input`; la landing y el ticket, `k-input k-input-lg`", () => {
    expect(read("components/portal/profile/details-form.tsx")).toMatch(/id="pf-phone"\s*inputClassName=\{s\.input\}/);
    expect(read("components/portal/auth/onboarding-form.tsx")).toMatch(/id="ob-phone"\s*inputClassName=\{s\.input\}/);
    expect(read("components/landing/contact-form.tsx")).toMatch(/id="contact-phone"[\s\S]{0,160}inputClassName="k-input k-input-lg"/);
    expect(read("components/contact/session-ticket-form.tsx")).toMatch(/id="ticket-phone"[\s\S]{0,200}inputClassName="k-input k-input-lg"/);
  });
});

describe("[GA-WA2-ZF2-5] la prueba de WhatsApp no dice «Se guarda como…» (ZB-5)", () => {
  it("`showSavedAs={false}`: la ayuda propia + «WhatsApp ✓»", () => {
    const h = renderToStaticMarkup(
      <PhoneInput value="+5491123456789" onChange={noop} mode="mobile" hint="Te quedan 3 pruebas hoy." showSavedAs={false} />
    );
    expect(h).not.toContain("Se guarda como");
    expect(h).toContain("Te quedan 3 pruebas hoy.");
    expect(h).toContain("WhatsApp ✓");
  });

  it("fuente: las dos tarjetas de prueba lo pasan", () => {
    expect(read("components/configuracion/panels/my-whatsapp-panel.tsx")).toMatch(/testsLeftCopy\(left\)\}`\}\s*showSavedAs=\{false\}/);
    expect(read("components/configuracion/panels/whatsapp-panel.tsx")).toMatch(/onInvalidChange=\{setInvalid\}\s*showSavedAs=\{false\}/);
  });
});

describe("[GA-WA2-ZF2-6] el error de afuera del teléfono se va al editarlo (ZB-6)", () => {
  it("modal: `inlinePhoneError` lo esconde para el objeto de errores que estaba a la vista; uno nuevo vuelve a verse", () => {
    const first = { newPhone: "Para avisos por WhatsApp hace falta un celular." };
    expect(inlinePhoneError(first, null)).toBe(first.newPhone);
    expect(inlinePhoneError(first, first)).toBeUndefined();
    const again = { newPhone: first.newPhone };
    expect(inlinePhoneError(again, first)).toBe(first.newPhone);
    expect(inlinePhoneError({}, null)).toBeUndefined();
  });

  it("fuente: el modal y el drawer lo cablean en el `onChange` del teléfono; el drawer lo vuelve a mostrar al enviar", () => {
    const ps = read("components/agenda/booking-modal/patient-section.tsx");
    expect(ps).toMatch(/if \(inlineErrors\.newPhone\) setPhoneErrorDismissedFor\(inlineErrors\);/);
    expect(ps).toContain("error={inlinePhoneError(inlineErrors, phoneErrorDismissedFor)}");
    const dr = read("components/patients/new-patient-drawer.tsx");
    expect(dr).toMatch(/setPhoneValue\(v \?\? meta\.raw\);\s*setPhoneErrorDismissed\(true\);/);
    expect(dr).toContain("error={phoneErrorDismissed ? undefined : fieldErrors.phone?.[0]}");
    expect(dr).toMatch(/setFieldErrors\(\{\}\);\s*setPhoneErrorDismissed\(false\);/);
  });
});

describe("[GA-WA2-ZF2-7] par inválido con selector «cualquiera»: sin «¿Otro horario?» (ZB-7)", () => {
  it("`gate=notOffered` con selector: no hay botón; con `slots`, sí (con `aria-expanded=false`)", () => {
    const props = { defaultISO: "2026-10-05T12:00:00.000Z", durationMin: 45, onDurationMinChange: noop, slotPicker: <div data-picker="" /> };
    const off = renderToStaticMarkup(<ScheduleSection {...props} gate="notOffered" />);
    expect(off).toContain('data-schedule-gate="notOffered"');
    expect(off).not.toContain("data-manual-cta");
    expect(off).not.toContain("¿Otro horario?");
    const on = renderToStaticMarkup(<ScheduleSection {...props} gate="slots" />);
    expect(on).toMatch(/aria-expanded="false"[^>]*data-manual-cta=""/);
  });
});

describe("[GA-WA2-ZF2-9] texto legal del alta en línea topado con scroll propio (ZB-9)", () => {
  it("el bloque de la casilla lleva `.inlineConsent` y el CSS topa el texto a 3 renglones con scroll", () => {
    expect(read("components/agenda/booking-modal/patient-section.tsx")).toContain("className={styles.inlineConsent}");
    expect(modalStyles.inlineConsent).toBeTruthy();
    const css = read("components/agenda/booking-modal/booking-modal.module.css");
    expect(css).toMatch(/\.inlineConsent \[data-wa-consent-text\] \{\s*max-height: 4\.5em;\s*overflow-y: auto;/);
    // Sin plegar: no se convierte en un <details>.
    expect(css).not.toMatch(/\.inlineConsent[^{]*details/);
  });

  it("E2E armado (lo corre el gate): `[GA-WA2-ZF2-9]` en mb2-desk con el alta en línea abierta y el default prendido", () => {
    const spec = read("tests/e2e/mb2-desk.spec.ts");
    expect(spec).toContain('test.describe("@desk [GA-WA2-ZF2-9]');
    expect(spec).toContain("waConsentDefault: true");
  });
});

describe("[GA-WA2-ZF2-10] nota: `WA_COEXISTENCE_COPY.optionHint` («por la API», sin uso) se borró", () => {
  it("no está en el copy", () => {
    expect("optionHint" in WA_COEXISTENCE_COPY).toBe(false);
    expect(read("lib/whatsapp/copy.ts")).not.toContain("por la API");
  });
});

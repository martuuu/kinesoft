/**
 * [GA-SLUG-UX4..6] «Tu dirección» del paso Consultorio: render real (`renderToStaticMarkup`) de `StepClinic` y
 * `SlugField`; se mockean solo el router y las server actions. El estado de la línea (`slugView`) y la compuerta del
 * envío (`slugBlocksSubmit`) son los reales.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/onboarding", () => ({
  saveOnboardingClinic: vi.fn(),
  completeOnboarding: vi.fn(),
  checkOnboardingSlug: vi.fn(),
}));
vi.mock("@/lib/tenant-settings", () => ({ setBusinessHours: vi.fn() }));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { clinicInputFrom, slugBlocksSubmit, StepClinic } from "@/components/onboarding/steps-basic";
import { SlugField, slugView } from "@/components/onboarding/slug-field";
import { SLUG_STATUS_MESSAGE } from "@/lib/onboarding-logic";

const html = (el: ReactElement) => renderToStaticMarkup(<ConfirmProvider>{el}</ConfirmProvider>);
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("[GA-SLUG-UX4] el campo aparece al crear, con la URL completa", () => {
  it("al crear: «Tu dirección» con el host pegado y `name=\"slug\"`; con el consultorio creado, no", () => {
    const h = html(<StepClinic tenant={null} patientIdentity={false} legalAccepted siteHost="consultorio.online" />);
    expect(text(h)).toContain("Tu dirección");
    expect(h).toMatch(/<input[^>]*name="slug"/);
    expect(text(h)).toContain("consultorio.online/");
    expect(text(h)).toContain("Sale del nombre del consultorio. La podés cambiar.");
    const withTenant = html(
      <StepClinic
        tenant={{
          id: "t1", name: "Movare", slug: "movare", phone: null, whatsapp: null, publicEmail: null,
          businessHoursStart: 8, businessHoursEnd: 19, agendaSlotMinutes: 30, vertical: "KINESIOLOGY",
        }}
        patientIdentity={false}
        legalAccepted
        siteHost="consultorio.online"
      />
    );
    expect(withTenant).not.toMatch(/name="slug"/);
  });

  it("con nombre: sigue al nombre tal cual (sin sufijo) y muestra la A4 mientras consulta", () => {
    const h = html(
      <SlugField name="Osteopatía" vertical="KINESIOLOGY" siteHost="consultorio.online" rejection={null} onState={() => {}} />
    );
    expect(h).toMatch(/<input[^>]*value="osteopatia"/);
    expect(h).toMatch(/class="[^"]*k-busy[^"]*"[^>]*aria-busy="true"/);
    expect(text(h)).toContain("Revisando si consultorio.online/osteopatia está libre…");
  });

  it("clinicInputFrom manda `slug` solo al crear", () => {
    const fd = new FormData();
    fd.set("name", "Movare");
    fd.set("slug", "movare-kine");
    expect(clinicInputFrom(fd, { vertical: "KINESIOLOGY", ownerClinical: true, creating: true }).slug).toBe("movare-kine");
    expect("slug" in clinicInputFrom(fd, { vertical: "KINESIOLOGY", ownerClinical: true, creating: false })).toBe(false);
  });
});

describe("[GA-SLUG-UX5] tomada o reservada: aviso en línea y sugerencias clickeables", () => {
  it("la rechazada del server se ve con la URL, el motivo y 3 sugerencias como botones", () => {
    const h = html(
      <SlugField
        name="Movare"
        vertical="KINESIOLOGY"
        siteHost="consultorio.online"
        rejection={{ slug: "movare", message: SLUG_STATUS_MESSAGE.taken, suggestions: ["movare-consultorio", "movare-kine", "movare-2"] }}
        onState={() => {}}
      />
    );
    const t = text(h);
    expect(t).toContain("consultorio.online/movare");
    expect(t).toContain("Esa dirección ya la usa otro consultorio. Elegí otra.");
    expect(h).toContain('role="alert"');
    expect(h).toMatch(/<input[^>]*aria-invalid="true"/);
    const chips = [...h.matchAll(/<button type="button"[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
    expect(chips).toEqual([
      "consultorio.online/movare-consultorio",
      "consultorio.online/movare-kine",
      "consultorio.online/movare-2",
    ]);
  });

  it("slugView: reservada con sugerencias; libre; la rechazada gana sobre un «libre» viejo; otra dirección la descarta", () => {
    const none = { pending: false, failed: null, rejection: null };
    expect(slugView("osteopatia", { slug: "osteopatia", status: "reserved", suggestions: ["osteopatia-consultorio"] }, none)).toEqual({
      kind: "bad",
      message: SLUG_STATUS_MESSAGE.reserved,
      suggestions: ["osteopatia-consultorio"],
    });
    expect(slugView("movare", { slug: "movare", status: "free", suggestions: [] }, none)).toEqual({ kind: "free" });
    const rejection = { slug: "movare", message: "tomada", suggestions: ["movare-2"] };
    expect(slugView("movare", { slug: "movare", status: "free", suggestions: [] }, { ...none, rejection }).kind).toBe("bad");
    expect(slugView("movare-2", { slug: "movare", status: "free", suggestions: [] }, { ...none, rejection, pending: true }).kind).toBe(
      "checking"
    );
    expect(slugView("movare", null, { ...none, failed: "sin red" })).toEqual({ kind: "unknown", message: "sin red" });
  });
});

describe("[GA-SLUG-UX6] no deja avanzar con una dirección que ya se sabe tomada", () => {
  it("slugBlocksSubmit frena tomada, reservada e inválida; deja pasar libre, revisando y sin respuesta (decide el server)", () => {
    for (const status of ["taken", "reserved", "invalid"] as const) expect(slugBlocksSubmit({ slug: "x-y-z", status })).toBe(true);
    for (const status of ["free", "checking", "unknown"] as const) expect(slugBlocksSubmit({ slug: "x-y-z", status })).toBe(false);
    expect(slugBlocksSubmit(null)).toBe(false);
    expect(slugBlocksSubmit({ slug: "", status: "invalid" })).toBe(false);
  });
});

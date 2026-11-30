/**
 * CF-FORM (§28, decisión 5 de Martin): «Tus datos» del turnero. Obligatorios: nombre, apellido, DNI y el «diagnóstico»
 * de la vertical (Kinesiología → `title`, rotulado «Motivo de consulta / Diagnóstico» desde PP0-e; General → `notes`
 * «Motivo de consulta»). La fecha de nacimiento es opcional.
 * PP (§33, H-CLAIM-6, R7): email y teléfono pasan a «uno de los dos» (`{ contact: "either" }`, la regla del server desde
 * CLAIM-TRN): ninguno lleva `required` por separado. Los opcionales van plegados en «Más datos» (PP0-e). La regla pura (`isTurneroHcComplete` / `missingTurneroReason`) es la misma que usa el
 * submit (tests/integration/cf-form-turnero.test.ts) y el render tiene que marcar lo mismo.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DataStep } from "@/components/booking/wizard/data-step";
import type { PatientHC } from "@/components/booking/public-booking-wizard";
import { isTurneroHcComplete, missingTurneroReason, turneroReasonField } from "@/lib/public-wizard-state";
import type { PublicClinic } from "@/lib/public-booking-types";

const HC: PatientHC = {
  firstName: "Ana",
  lastName: "Pérez",
  email: "ana@test.local",
  phone: "1144556677",
  documentId: "30111222",
  dateOfBirth: "",
  coverageInsurer: "",
  coveragePlan: "",
  emergencyName: "",
  emergencyPhone: "",
  notes: "",
  title: "",
  description: "",
  passport: "",
};

const clinic = (vertical?: "GENERAL" | "KINESIOLOGY"): PublicClinic & { vertical?: "GENERAL" | "KINESIOLOGY" } => ({
  slug: "demo",
  name: "Consultorio Demo",
  legalName: null,
  palette: "sky",
  practitioners: [],
  services: [],
  vertical,
});

const render = (vertical?: "GENERAL" | "KINESIOLOGY") =>
  renderToStaticMarkup(<DataStep clinic={clinic(vertical)} session={null} hc={HC} setHc={() => {}} error={null} />);
/** El bloque del `Field` (label + control) de un id: hasta el label siguiente o el «Más datos» plegado (PP0-e). */
const field = (html: string, id: string) => {
  const start = html.indexOf(`for="booking-${id}"`);
  if (start < 0) return "";
  const ends = [html.indexOf('<label for="booking-', start + 10), html.indexOf("<details", start)].filter((i) => i >= 0);
  return html.slice(start, ends.length ? Math.min(...ends) : undefined);
};
const control = (html: string, id: string) =>
  html.match(new RegExp(`<(?:input|textarea)[^>]*id="booking-${id}"[^>]*>`))?.[0] ?? "";

describe("CF-FORM · regla pura", () => {
  it("[CF-D1] sin fecha de nacimiento alcanza (Kine con diagnóstico, General con motivo)", () => {
    expect(isTurneroHcComplete({ ...HC, title: "Lumbalgia" }, "KINESIOLOGY")).toBe(true);
    expect(isTurneroHcComplete({ ...HC, notes: "Control" }, "GENERAL")).toBe(true);
    // Con fecha completa también; una fecha a medio tipear no.
    expect(isTurneroHcComplete({ ...HC, title: "Lumbalgia", dateOfBirth: "1990-05-10" }, "KINESIOLOGY")).toBe(true);
    expect(isTurneroHcComplete({ ...HC, title: "Lumbalgia", dateOfBirth: "1990-05" }, "KINESIOLOGY")).toBe(false);
  });

  it("[CF-D2] Kine exige el diagnóstico (no el motivo); General el motivo (no el diagnóstico); sin vertical = Kine", () => {
    expect(isTurneroHcComplete({ ...HC, notes: "Me duele" }, "KINESIOLOGY")).toBe(false);
    expect(isTurneroHcComplete({ ...HC, title: "   " }, "KINESIOLOGY")).toBe(false);
    expect(isTurneroHcComplete({ ...HC, title: "Lumbalgia" }, "GENERAL")).toBe(false);
    expect(isTurneroHcComplete({ ...HC, title: "Lumbalgia" }, undefined)).toBe(true);
    expect(isTurneroHcComplete({ ...HC, title: "Lumbalgia" }, null)).toBe(true);

    expect(missingTurneroReason({ title: "" }, "KINESIOLOGY")).toEqual({
      error: "Completá el diagnóstico.",
      fieldErrors: { title: ["Completá el diagnóstico."] },
    });
    expect(missingTurneroReason({ notes: " ", title: "x" }, "GENERAL")).toEqual({
      error: "Completá el motivo de consulta.",
      fieldErrors: { notes: ["Completá el motivo de consulta."] },
    });
    expect(missingTurneroReason({ title: "Lumbalgia" }, "KINESIOLOGY")).toBeNull();
    expect(turneroReasonField("GENERAL").label).toBe("Motivo de consulta");
    expect(turneroReasonField("KINESIOLOGY").label).toBe("Diagnóstico");
  });

  it("el resto de los obligatorios sigue igual; con `contact: either` (PP) email y teléfono son «uno de los dos»", () => {
    const ok = { ...HC, title: "Lumbalgia" };
    for (const k of ["firstName", "lastName", "documentId"] as const) {
      expect(isTurneroHcComplete({ ...ok, [k]: "" }, "KINESIOLOGY", { contact: "either" })).toBe(false);
    }
    expect(isTurneroHcComplete({ ...ok, email: "" }, "KINESIOLOGY", { contact: "either" })).toBe(true);
    expect(isTurneroHcComplete({ ...ok, phone: "" }, "KINESIOLOGY", { contact: "either" })).toBe(true);
    expect(isTurneroHcComplete({ ...ok, email: "", phone: "" }, "KINESIOLOGY", { contact: "either" })).toBe(false);
  });
});

describe("CF-FORM · render de «Tus datos»", () => {
  it("[CF-D1] fecha de nacimiento «(opcional)» y sin required", () => {
    for (const v of ["KINESIOLOGY", "GENERAL"] as const) {
      const html = render(v);
      expect(field(html, "dateOfBirth")).toContain("(opcional)");
      expect(control(html, "dateOfBirth")).not.toMatch(/\brequired\b/);
      expect(control(html, "dateOfBirth")).toContain('type="date"');
    }
  });

  it("[CF-D2][PP0-e] Kine: «Motivo de consulta / Diagnóstico» obligatorio con hint, el motivo libre opcional y plegado", () => {
    const html = render("KINESIOLOGY");
    expect(field(html, "title")).toContain(">Motivo de consulta / Diagnóstico<");
    expect(field(html, "title")).not.toContain("(opcional)");
    expect(control(html, "title")).toMatch(/\brequired\b/);
    expect(field(html, "title")).toContain("Si no tenés un diagnóstico médico");
    expect(field(html, "notes")).toContain("(opcional)");
    expect(control(html, "notes")).not.toMatch(/\brequired\b/);
    // Sin vertical (PublicClinic viejo) = Kinesiología.
    expect(control(render(undefined), "title")).toMatch(/\brequired\b/);
  });

  it("[CF-ZF4 M5] Kine: el obligatorio va antes del motivo libre opcional (que queda en «Más datos»)", () => {
    const html = render("KINESIOLOGY");
    const title = html.indexOf('for="booking-title"');
    const notes = html.indexOf('for="booking-notes"');
    expect(title).toBeGreaterThan(-1);
    expect(notes).toBeGreaterThan(title);
  });

  it("[CF-D2] General: sin «Diagnóstico» y «Motivo de consulta» obligatorio", () => {
    const html = render("GENERAL");
    expect(html).not.toContain('id="booking-title"');
    expect(field(html, "notes")).toContain("Motivo de consulta");
    expect(field(html, "notes")).not.toContain("(opcional)");
    expect(control(html, "notes")).toMatch(/\brequired\b/);
  });

  it("los obligatorios de siempre no llevan «(opcional)»; email y teléfono (uno de los dos, PP) sin required", () => {
    const html = render("KINESIOLOGY");
    for (const id of ["firstName", "lastName", "documentId"]) {
      expect(field(html, id)).not.toContain("(opcional)");
      expect(control(html, id)).toMatch(/\brequired\b/);
    }
    for (const id of ["email", "phone"]) {
      expect(control(html, id), id).not.toBe("");
      expect(control(html, id), id).not.toMatch(/\brequired\b/);
    }
  });
});

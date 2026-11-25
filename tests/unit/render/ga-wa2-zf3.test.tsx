/**
 * GA WA2 · ZF3 (fixer de la app del gate ZG): el modal «Nuevo turno» a 390 (ZG-1), la Duración suelta y la grilla de
 * horas del escritorio (ZG-3) y el celular crudo del pedido del portal (ZG-2). ZG-4 (copy de /precios) vive en
 * `ga-web2-pre-precios.test.tsx` (`[GA-WA2-ZF3-4]`). Símbolos reales con `renderToStaticMarkup` (vitest en `node`); se
 * mockean solo las server actions (la red). El desborde en sí se midió en Chrome real (informe de ZF3): acá queda el
 * contrato de layout que lo evita, leído del CSS y del render.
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

import { SlotPicker } from "@/components/agenda/booking-modal/slot-picker";
import { ScheduleSection } from "@/components/agenda/booking-modal/schedule-section";
import { pendingPhrases } from "@/components/portal/profile/profile-format";
import { formatPhoneNational } from "@/lib/phone";
import { abs, rel, resolveLocal } from "@/tests/helpers/import-graph";
import { PhoneLabelsProvider, phoneLabelOf, usePhoneLabel } from "@/components/patients/profile/phone-labels";
import { patientPhoneLabels } from "@/lib/patient-phone-labels";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const noop = () => {};
const CSS = read("components/agenda/booking-modal/booking-modal.module.css");
/** El cuerpo de la PRIMERA regla `selector {…}` (las de base van antes que las de los @media). */
const rule = (css: string, selector: string) => {
  const i = css.indexOf(`${selector} {`);
  if (i < 0) throw new Error(`no hay regla ${selector}`);
  return css.slice(i, css.indexOf("}", i));
};
/** Las reglas del bloque `@media (max-width: 767px)` de la tira (las únicas indentadas con ese selector). */
const mobileBlock = () => {
  const i = CSS.indexOf("  .dayPage {\n    display: none;");
  if (i < 0) throw new Error("no hay bloque del celular con la tira");
  return CSS.slice(CSS.lastIndexOf("@media (max-width: 767px) {", i));
};

describe("[GA-WA2-ZF3-1] el modal no se desborda a 390 con la tira de días (ZG-1)", () => {
  it("la tarjeta del selector es una grilla `minmax(0, 1fr)` con `min-width: 0` (no crece al ancho de la tira)", () => {
    const html = renderToStaticMarkup(
      <SlotPicker practitionerId="p1" serviceId="svc" dayKey="2026-10-05" durationMin={45} value={null} onChange={noop} />
    );
    const root = html.match(/<div data-slot-picker="" style="([^"]*)"/)?.[1] ?? "";
    expect(root).toContain("display:grid");
    expect(root).toContain("grid-template-columns:minmax(0, 1fr)");
    expect(root).toContain("min-width:0");
    // La tira está adentro, con sus 14 chips (la ventana de dos semanas).
    expect(html).toContain('role="radiogroup" aria-label="Día"');
    expect(html.match(/role="radio"/g)?.length).toBeGreaterThanOrEqual(14);
  });

  it("la tira toma el ancho de la tarjeta y los chips scrollean ADENTRO de `.dayChips` en el celular", () => {
    expect(rule(CSS, ".dayStrip")).toMatch(/min-width:\s*0;/);
    expect(rule(CSS, ".dayChips")).toMatch(/min-width:\s*0;/);
    const m = mobileBlock();
    const chips = rule(m, "  .dayChips");
    expect(chips).toMatch(/overflow-x:\s*auto;/);
    expect(chips).toMatch(/scroll-snap-type:\s*x/);
    // Los chips del celular siguen sin achicarse (por eso la tira necesita su propio scroll).
    expect(rule(m, "  .dayChip")).toMatch(/flex:\s*none;/);
  });
});

describe("[GA-WA2-ZF3-2] escritorio: horas en columnas y «¿Otro horario?» a la par de la Duración (ZG-3)", () => {
  it("la grilla de horas del escritorio llena el ancho por hora (auto-fill) y el celular sigue en 3 columnas parejas", () => {
    const base = rule(CSS, ".slotGroup");
    expect(base).toMatch(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(min\(236px,\s*100%\),\s*1fr\)\)/);
    expect(base).toMatch(/max-height:\s*220px/);
    const m = rule(mobileBlock(), "  .slotGroup");
    expect(m).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
    // La hora sigue siendo la celda en el escritorio (no se mezclan horas en una fila de chips sueltos).
    expect(rule(CSS, ".slotHour")).toMatch(/display:\s*flex;/);
  });

  it("plegado: el botón vive en la misma fila que la Duración, sin horario elegido y con horario elegido", () => {
    const props = { durationMin: 45, onDurationMinChange: noop, slotPicker: <div data-picker="" />, gate: "slots" as const };
    for (const html of [
      renderToStaticMarkup(<ScheduleSection {...props} />),
      renderToStaticMarkup(<ScheduleSection {...props} defaultISO="2026-10-05T12:00:00.000Z" />),
    ]) {
      const row = html.slice(html.indexOf("data-manual-collapsed"));
      const cta = row.indexOf("data-manual-cta");
      const dur = row.indexOf('name="durationMin"');
      expect(cta).toBeGreaterThan(-1);
      expect(dur).toBeGreaterThan(cta);
      // Un solo botón (no quedó el renglón de antes arriba de la fila).
      expect(html.match(/data-manual-cta=""/g)).toHaveLength(1);
      expect(html.indexOf("data-manual-cta")).toBeGreaterThan(html.indexOf("data-picker"));
    }
    const picked = renderToStaticMarkup(<ScheduleSection {...props} defaultISO="2026-10-05T12:00:00.000Z" />);
    expect(picked).toContain("Elegido: lun 05/10 · 09:00");
  });

  it("abierto: no hay botón y va el campo de fecha y hora con la Duración", () => {
    // Sin selector la entrada manual va abierta (manualEntryView sin picker).
    const html = renderToStaticMarkup(<ScheduleSection durationMin={45} onDurationMinChange={noop} defaultISO="2026-10-05T12:00:00.000Z" />);
    expect(html).not.toContain("data-manual-cta");
    expect(html).not.toContain("data-manual-collapsed");
    expect(html).toContain('aria-label="Hora"');
    expect(html).toContain('name="durationMin"');
  });
});

describe("[GA-WA2-ZF3-3] el pedido del portal muestra el celular legible, no el E.164 (ZG-2)", () => {
  it("con `formatPhoneNational`: «tu celular a 11 6144-0298»", () => {
    expect(pendingPhrases({ phone: "+5491161440298" }, null, { formatPhone: formatPhoneNational })).toEqual([
      "tu celular a 11 6144-0298",
    ]);
    // Un número viejo que no parsea se muestra como se cargó (lectura tolerante, D-TEL-2).
    expect(pendingPhrases({ phone: "4321" }, null, { formatPhone: formatPhoneNational })).toEqual(["tu celular a 4321"]);
  });

  it("la page del consultorio pasa `formatPhoneNational` a la frase y a la fila del celular", () => {
    const page = read("app/(portal)/portal/c/[slug]/perfil/page.tsx");
    expect(page).toContain('import { formatPhoneNational } from "@/lib/phone";');
    expect(page).toMatch(/pendingPhrases\([\s\S]*?formatPhone: formatPhoneNational/);
    expect(page).toContain("title={formatPhoneNational(pt.phone) || P.empty}");
    expect(page).not.toMatch(/title=\{pt\.phone \|\|/);
  });

  it("`profile-format.ts` sigue sin imports de la app (lo cargan islas de cliente sin el parser de teléfonos)", () => {
    expect(read("components/portal/profile/profile-format.ts")).not.toMatch(/^import /m);
  });
});

describe("[GA-WA2-ZF3-5] la home difiere el formulario de contacto (bundle de `/`)", () => {
  const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const staticSpecs = (src: string) => {
    const code = stripComments(src);
    const out: string[] = [];
    for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) if (!m[2]) out.push(m[4]);
    for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
    return out;
  };
  /** Archivos alcanzables por imports ESTÁTICOS (un `import()` no cuenta: es un chunk aparte). */
  const closure = (entry: string) => {
    const seen = new Set<string>();
    const queue = [abs(entry)];
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const src = readFileSync(f, "utf8");
      if (/^\s*["']use server["']/.test(stripComments(src).trimStart())) continue;
      for (const s of staticSpecs(src)) {
        const r = resolveLocal(s, f);
        if (r && !seen.has(r)) queue.push(r);
      }
    }
    return [...seen].map(rel);
  };

  it("la clausura estática de la home no llega al formulario ni al `PhoneInput`; /contacto sí (es la página)", () => {
    const home = closure("components/marketing/home/home-page.tsx");
    expect(home).toContain("components/landing/contact.tsx");
    expect(home).toContain("components/landing/contact-form-lazy.tsx");
    expect(home).not.toContain("components/landing/contact-form.tsx");
    expect(home).not.toContain("components/ui/phone-input.tsx");
    // (`lib/phone.ts` sí puede aparecer: lo alcanzan módulos de server de la home, que no van al navegador.)
    const contacto = closure("app/contacto/page.tsx");
    expect(contacto).toContain("components/landing/contact-form.tsx");
    expect(contacto).toContain("components/ui/phone-input.tsx");
  });

  it("el diferido es `next/dynamic` CON SSR (el formulario sale en el HTML y anda sin JS)", () => {
    const src = stripComments(read("components/landing/contact-form-lazy.tsx"));
    expect(src).toMatch(/^\s*"use client";/);
    expect(src).toContain('import dynamic from "next/dynamic";');
    expect(src).toMatch(/dynamic\(\(\) => import\("\.\/contact-form"\)\.then\(\(m\) => m\.ContactForm\)\)/);
    expect(src).not.toMatch(/ssr:\s*false/);
    expect(read("components/landing/contact.tsx")).toMatch(/<LazyContactForm startedAt=\{startedAt\}/);
  });
});

describe("[GA-WA2-ZF3-6] /pacientes/[id]: los teléfonos se formatean en el server (bundle)", () => {
  it("`patientPhoneLabels`: crudo recortado → formato de `formatPhone`, sin repetir; lo que no parsea, tal cual", () => {
    expect(patientPhoneLabels({ phone: " 011 15 2345-6789 ", otherPhones: ["+541143215678", "4321", "011 15 2345-6789"] })).toEqual({
      "011 15 2345-6789": "+54 9 11 2345-6789",
      "+541143215678": "+54 11 4321-5678",
      "4321": "4321",
    });
    expect(patientPhoneLabels({ phone: null, otherPhones: [] })).toEqual({});
  });

  it("`phoneLabelOf` / `usePhoneLabel`: con el mapa, el formateado; sin él, el crudo recortado (D-TEL-2)", () => {
    const labels = patientPhoneLabels({ phone: "+5491123456789", otherPhones: [] });
    expect(phoneLabelOf(labels, " +5491123456789 ")).toBe("+54 9 11 2345-6789");
    expect(phoneLabelOf({}, " 11 2345 6789 ")).toBe("11 2345 6789");
    expect(phoneLabelOf(labels, null)).toBe("");
    function Probe({ raw }: { raw: string }) {
      return <i>{usePhoneLabel()(raw)}</i>;
    }
    expect(renderToStaticMarkup(<PhoneLabelsProvider labels={labels}><Probe raw="+5491123456789" /></PhoneLabelsProvider>)).toBe(
      "<i>+54 9 11 2345-6789</i>"
    );
    expect(renderToStaticMarkup(<Probe raw="+5491123456789" />)).toBe("<i>+5491123456789</i>");
  });

  it("las islas de la ficha no importan `lib/phone.ts` (estático); la page sí, en el server", () => {
    const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const seen = new Set<string>();
    const queue = [abs("components/patients/patient-profile.tsx"), abs("components/patients/patient-basic-view.tsx")];
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const src = strip(readFileSync(f, "utf8"));
      if (/^\s*["']use server["']/.test(src.trimStart())) continue;
      for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
        if (m[2]) continue;
        const r = resolveLocal(m[4], f);
        if (r && !seen.has(r)) queue.push(r);
      }
    }
    const reached = [...seen].map(rel);
    expect(reached).toContain("components/patients/profile/hero.tsx");
    expect(reached).toContain("components/patients/profile/phone-labels.tsx");
    expect(reached).not.toContain("lib/phone.ts");
  });
});

describe("[GA-WA2-ZF3-7] /onboarding: Servicios y Obras sociales diferidos (bundle)", () => {
  it("la page los toma de `lazy-steps.tsx` (`next/dynamic` con SSR) y su clausura estática no llega a `steps-catalog.tsx`", () => {
    const page = read("app/onboarding/page.tsx");
    expect(page).toContain('import { StepInsurers, StepServices } from "@/components/onboarding/lazy-steps";');
    expect(page).not.toContain("@/components/onboarding/steps-catalog");
    const lazy = read("components/onboarding/lazy-steps.tsx");
    expect(lazy).toMatch(/^"use client";/);
    expect(lazy).toMatch(/dynamic\(\(\) => import\("\.\/steps-catalog"\)\.then\(\(m\) => m\.StepServices\)\)/);
    expect(lazy).toMatch(/dynamic\(\(\) => import\("\.\/steps-catalog"\)\.then\(\(m\) => m\.StepInsurers\)\)/);
    expect(lazy).not.toMatch(/ssr:\s*false/);
    const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const seen = new Set<string>();
    const queue = [abs("app/onboarding/page.tsx")];
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const src = strip(readFileSync(f, "utf8"));
      if (/^\s*["']use server["']/.test(src.trimStart())) continue;
      for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
        if (m[2]) continue;
        const r = resolveLocal(m[4], f);
        if (r && !seen.has(r)) queue.push(r);
      }
    }
    const reached = [...seen].map(rel);
    expect(reached).toContain("components/onboarding/lazy-steps.tsx");
    expect(reached).toContain("components/onboarding/steps-basic.tsx");
    expect(reached).not.toContain("components/onboarding/steps-catalog.tsx");
  });
});

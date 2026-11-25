import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";

// MB2-BOOK (§33, C-MB2-SCR «Nuevo turno», C-MB2-D, R-MB-17, R-MB-26, C-CAL en el drawer). Render real con
// `renderToStaticMarkup` en node (sin jsdom, como el resto de `tests/unit/render`); se mockean solo las server actions
// y los hooks de toast/confirm (mismo set que mb1b-agenda-turno.test.tsx). Lo que es CSS (media queries) se afirma sobre
// el archivo: un inline no se pisa desde un @media, así que la regla TIENE que vivir en el módulo.
// Correr con TZ=UTC: fechas y horas salen de la pared AR, nunca del huso del host.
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

import { BookingModal } from "@/components/agenda/booking-modal";
import { BookingDrawer } from "@/components/agenda/booking-drawer";
import { CreateFooter } from "@/components/agenda/booking-modal/create-footer";
import { createSummary, modeShortLabel } from "@/components/agenda/booking-modal/create-summary";
import { DAY_CHIP_COUNT, dayChips } from "@/components/agenda/booking-modal/day-chips";
import { DayChips, PractitionerGrid } from "@/components/agenda/booking-modal/slot-picker";
import { CalendarActions } from "@/components/agenda/booking-drawer/calendar-actions";
import { PlanRow, drawerPlanModel } from "@/components/agenda/booking-drawer/plan-row";
import type { DrawerBooking } from "@/components/agenda/booking-drawer/types";
import type { PractitionerSlots, StaffSlot } from "@/lib/availability-actions-types";
import modalStyles from "@/components/agenda/booking-modal/booking-modal.module.css";
import drawerStyles from "@/components/agenda/booking-drawer/booking-drawer.module.css";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { capabilitiesFor } from "@/lib/capabilities";
import { modulesFor } from "@/lib/tenant-modules";
import { localToARIso } from "@/lib/datetime-ar";

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const MODAL_CSS = "components/agenda/booking-modal/booking-modal.module.css";
/** Todos los bloques de una media query (el archivo puede tener varios con la misma), concatenados. */
function mediaBlocks(css: string, query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const i = css.indexOf(`@media ${query}`, from);
    if (i < 0) break;
    const rest = css.slice(i + 7);
    const next = rest.indexOf("@media");
    out.push(next < 0 ? rest : rest.slice(0, next));
    from = i + 7;
  }
  expect(out.length, `falta @media ${query}`).toBeGreaterThan(0);
  return out.join("\n");
}
/** El cuerpo de la regla `.sel { … }` dentro de un bloque. */
const rule = (block: string, sel: string) => new RegExp(`\\${sel}\\s*\\{([^}]*)\\}`).exec(block)?.[1] ?? "";
/** Reglas de nivel superior (fuera de cualquier @media). */
const topLevel = (css: string) => css.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, "");

const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const GENERAL = modulesFor({ vertical: "GENERAL" as never, plan: "PRO" as never, publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const withModules = (mods: typeof KINE, n: ReactNode) =>
  renderToStaticMarkup(<TenantModulesProvider modules={mods}>{n}</TenantModulesProvider>);

const modalProps = {
  services: [{ id: "s1", name: "Consulta", durationMin: 30, priceCents: 0, color: null }],
  practitioners: [{ id: "p1", name: "Ana Pérez" }],
  patients: [{ id: "pt1", name: "Juana Gómez" }],
  insurers: [],
  onClose: () => {},
  onSaved: () => {},
  defaultISO: "2026-10-05T12:00:00.000Z",
  defaultPractitionerId: "p1",
  capabilities: [...capabilitiesFor("OWNER")],
};

describe("[MB2-BOOK12] segmentado parejo «Turno · Sesiones · Bloqueo» (R-MB-17)", () => {
  it("cada segmento es `.modeBtn` con el rótulo largo (nombre accesible) y el corto aria-hidden", () => {
    const html = withModules(KINE, <BookingModal {...modalProps} />);
    expect(html).toContain(`class="k-glass ${modalStyles.modeSeg}"`);
    for (const [mode, long, short] of [
      ["single", "Turno", "Turno"],
      ["sessions", "Varias sesiones", "Sesiones"],
      ["block", "Bloquear horario", "Bloqueo"],
    ]) {
      const re = new RegExp(
        `role="radio"[^>]*data-mode="${mode}"[^>]*class="${modalStyles.modeBtn}"[^>]*><span class="${modalStyles.modeLong}">${long}</span><span class="${modalStyles.modeShort}" aria-hidden="true">${short}</span>`
      );
      expect(html, mode).toMatch(re);
    }
    // Sin medidas inline (antes `height:32px;…;flex:1`): viven en la clase para poder cambiarlas en el celular.
    expect(html).not.toMatch(/data-mode="[a-z]+"[^>]*style="[^"]*height:32px/);
  });

  it("General (sin módulo «sesiones»): «Varios turnos» / «Varios»", () => {
    expect(modeShortLabel("sessions", false)).toBe("Varios");
    const html = withModules(GENERAL, <BookingModal {...modalProps} />);
    expect(html).toMatch(/>Varios turnos<\/span><span[^>]*aria-hidden="true">Varios</);
  });

  it("CSS: segmentos parejos (`flex: 1 1 0` + `min-width: 0`) y, < 768, 44 px con el rótulo corto", () => {
    const css = src(MODAL_CSS);
    const base = rule(topLevel(css), ".modeBtn");
    expect(base).toMatch(/flex: 1 1 0/);
    expect(base).toMatch(/min-width: 0/);
    expect(rule(topLevel(css), ".modeShort")).toMatch(/display: none/);
    const phone = mediaBlocks(css, "(max-width: 767px)");
    expect(rule(phone, ".modeBtn")).toMatch(/min-height: 44px/);
    expect(rule(phone, ".modeShort")).toMatch(/display: inline/);
    // El largo se oculta SOLO a la vista (no display:none): sigue siendo el nombre accesible.
    const long = rule(phone, ".modeLong");
    expect(long).toMatch(/clip-path: inset\(50%\)/);
    expect(long).not.toMatch(/display: none/);
  });
});

const slot = (time: string, over: Partial<StaffSlot> = {}): StaffSlot => ({
  iso: new Date(localToARIso(`2026-10-05T${time}:00`)).toISOString(),
  time,
  available: true,
  reason: null,
  used: 0,
  cap: 1,
  patientConflict: null,
  ...over,
});
const grid = (): PractitionerSlots => ({
  mode: "practitioner",
  dayKey: "2026-10-05",
  practitionerId: "p1",
  serviceId: "s1",
  durationMin: 30,
  cap: 1,
  stepMin: 30,
  serviceEnabled: true,
  acceptsInsurer: true,
  isFallbackSchedule: false,
  dayLockState: { status: "open", reason: null, detail: null, blockIds: [] },
  slots: [slot("10:00"), slot("10:30"), slot("11:00"), slot("11:30")],
});

describe("[MB2-BOOK13] grilla de horarios: 3 columnas de 44 px en el celular", () => {
  it("radiogroup `.slotGroup` con filas `.slotHour` y chips `.slotChip` (sin medidas inline)", () => {
    const html = renderToStaticMarkup(<PractitionerGrid data={grid()} value={null} onPick={() => {}} insurerAsked={false} />);
    expect(html).toContain(`<div role="radiogroup" aria-label="Horarios del día" class="${modalStyles.slotGroup}">`);
    expect(html.match(new RegExp(`class="${modalStyles.slotHour}"`, "g"))).toHaveLength(2);
    expect(html.match(new RegExp(`role="radio"[^>]*class="${modalStyles.slotChip}"`, "g"))).toHaveLength(4);
    expect(html).not.toMatch(/max-height:220px/);
    expect(html).not.toMatch(/role="radio"[^>]*style="[^"]*padding:4px 9px/);
  });

  it("CSS < 768: grilla pareja de 3 columnas, filas disueltas, chips de 44 px y sin tope de alto", () => {
    const phone = mediaBlocks(src(MODAL_CSS), "(max-width: 767px)");
    const g = rule(phone, ".slotGroup");
    expect(g).toMatch(/grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
    expect(g).toMatch(/max-height: none/);
    expect(rule(phone, ".slotHour")).toMatch(/display: contents/);
    expect(rule(phone, ".slotChip")).toMatch(/height: 44px/);
  });

  it("CSS escritorio: el de siempre (filas por hora, tope 220) y 156 en el escritorio chico (C-MB2-D)", () => {
    const css = src(MODAL_CSS);
    expect(rule(topLevel(css), ".slotGroup")).toMatch(/max-height: 220px/);
    const short = mediaBlocks(css, "(min-width: 1024px) and (max-height: 820px)");
    expect(rule(short, ".slotGroup")).toMatch(/max-height: 156px/);
  });
});

describe("[MB2-BOOK14] chips de día (celular)", () => {
  it("ventana de dos semanas desde hoy: «Hoy», «Mañana», después el día de la semana", () => {
    const chips = dayChips("2026-11-12", "2026-11-10");
    expect(chips).toHaveLength(DAY_CHIP_COUNT);
    expect(chips.slice(0, 3).map((c) => [c.key, c.top, c.bottom])).toEqual([
      ["2026-11-10", "Hoy", "10/11"],
      ["2026-11-11", "Mañana", "11/11"],
      ["2026-11-12", "Jue", "12/11"],
    ]);
    expect(chips[0].label).toBe("Hoy, martes 10/11");
    expect(chips[2].label).toBe("jueves 12/11");
  });

  it("día fuera de la ventana: arranca en ese día con «Hoy» adelante; un día pasado cercano no repite «Hoy»", () => {
    const far = dayChips("2026-12-15", "2026-11-10");
    expect(far[0].key).toBe("2026-11-10");
    expect(far[1].key).toBe("2026-12-15");
    const past = dayChips("2026-11-08", "2026-11-10");
    expect(past[0].key).toBe("2026-11-08");
    expect(past.filter((c) => c.key === "2026-11-10")).toHaveLength(1);
    expect(new Set(past.map((c) => c.key)).size).toBe(past.length);
  });

  it("render: radiogroup «Día» con el elegido marcado y nombres completos", () => {
    const html = renderToStaticMarkup(<DayChips day="2026-11-11" today="2026-11-10" onGo={() => {}} />);
    // GA WA2 (BK-U2): la tira suma `data-page` (la mitad que ve el escritorio, 0 = la del día elegido).
    expect(html).toContain(`<div role="radiogroup" aria-label="Día" class="${modalStyles.dayChips}" data-page="0">`);
    expect(html).toMatch(/role="radio" aria-checked="true" aria-label="Mañana, miércoles 11\/11" tabindex="0"/);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  // GA WA2 (BK-U2, `ga-wa2-design.md` §C «Días con libres»): INVERTIDO. Antes los chips eran solo del celular y el
  // escritorio tenía «‹ Hoy ›» (`.dayNav`); ahora la tira con «6 libres» va en todos los anchos (7 a la vez con ‹ ›
  // en el escritorio) y `.dayNav` ya no existe. En el celular siguen los 14 con scroll y sin ‹ ›.
  it("CSS: chips en todos los anchos; ‹ › solo en el escritorio; ya no hay `.dayNav`", () => {
    const css = src(MODAL_CSS);
    expect(rule(topLevel(css), ".dayChips")).toMatch(/display: flex/);
    expect(rule(topLevel(css), ".dayChips")).not.toMatch(/display: none/);
    const phone = mediaBlocks(css, "(max-width: 767px)");
    expect(rule(phone, ".dayChips")).toMatch(/overflow-x: auto/);
    expect(rule(phone, ".dayPage")).toMatch(/display: none/);
    expect(css).not.toMatch(/\.dayNav\b/);
  });
});

describe("[MB2-BOOK15] pie del celular: resumen + «Crear turno» fijo, sin «Cancelar»", () => {
  it("createSummary: qué falta, o el turno armado en pared AR", () => {
    expect(createSummary({ hasPatient: false, instantIso: null, serviceName: null, practitionerName: null })).toEqual({
      tone: "miss",
      text: "Falta elegir paciente y horario",
    });
    expect(createSummary({ hasPatient: true, instantIso: null, serviceName: "Kine", practitionerName: null }).text).toBe(
      "Falta elegir horario"
    );
    const iso = localToARIso("2026-11-10T13:00");
    expect(createSummary({ hasPatient: true, instantIso: iso, serviceName: "Kinesiología", practitionerName: "Laura Pérez" })).toEqual({
      tone: "ok",
      text: "Martes 10 de noviembre · 13:00 · Kinesiología con Laura Pérez",
    });
    // 22:30 AR del 31-dic es el 1-ene en UTC: el resumen dice el 31.
    expect(
      createSummary({ hasPatient: true, instantIso: localToARIso("2026-12-31T22:30"), serviceName: null, practitionerName: null }).text
    ).toBe("Jueves 31 de diciembre · 22:30");
  });

  it("CreateFooter: el resumen va arriba (aria-live) y «Cancelar» lleva `.footerCancel`; «Creando…» sigue con aria-busy", () => {
    const html = renderToStaticMarkup(
      <CreateFooter label="Creando…" busy pending={false} onCancel={() => {}} summary={{ tone: "miss", text: "Falta elegir paciente" }} />
    );
    expect(html).toMatch(new RegExp(`<p class="${modalStyles.summary}" aria-live="polite" data-tone="miss"><span class="${modalStyles.summaryMiss}">Falta elegir paciente</span>`));
    expect(html).toMatch(/aria-busy="true"[^>]*>Creando…/);
    expect(html).toMatch(new RegExp(`class="[^"]*${modalStyles.footerCancel}[^"]*"[^>]*>Cancelar`));
  });

  it("el modal arma el resumen con lo elegido (sin paciente todavía)", () => {
    const html = withModules(KINE, <BookingModal {...modalProps} />);
    expect(html).toContain(">Falta elegir paciente</span>");
  });

  it("CSS < 768: resumen visible, «Cancelar» oculto; en el escritorio el resumen no se ve", () => {
    const css = src(MODAL_CSS);
    expect(rule(topLevel(css), ".summary")).toMatch(/display: none/);
    const phone = mediaBlocks(css, "(max-width: 767px)");
    expect(rule(phone, ".summary")).toMatch(/display: flex/);
    expect(rule(phone, ".footerCancel")).toMatch(/display: none !important/);
  });
});

describe("[MB2-BOOK16] escritorio chico (C-MB2-D) · Profesional y Servicio lado a lado", () => {
  it("el modal envuelve Profesional + Servicio en `.proSvc` (contents fuera del escritorio chico)", () => {
    const html = withModules(KINE, <BookingModal {...modalProps} />);
    expect(html).toMatch(new RegExp(`<div class="${modalStyles.proSvc}">[\\s\\S]*name="practitionerId"[\\s\\S]*name="serviceId"`));
    const css = src(MODAL_CSS);
    expect(rule(topLevel(css), ".proSvc")).toMatch(/display: contents/);
    const short = mediaBlocks(css, "(min-width: 1024px) and (max-height: 820px)");
    expect(rule(short, ".proSvc")).toMatch(/grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/);
  });

  it("vx-formfield-densidad: el token de `.k-input` sigue en 44 px / 16 px (D-VX13; se gana alto con el layout)", () => {
    const g = src("app/globals.css");
    const input = /\.k-input\s*\{([^}]*)\}/.exec(g)?.[1] ?? "";
    expect(input).toMatch(/min-height: 44px|height: 44px/);
    expect(input).toMatch(/font-size: 16px/);
  });
});

const drawerBooking = (over: Partial<DrawerBooking> & { patientGivenWords?: number } = {}): DrawerBooking => ({
  id: "bk_1",
  scheduledFor: new Date(localToARIso("2026-11-10T13:00")).toISOString(),
  durationMin: 45,
  status: "CONFIRMED",
  serviceName: "Kinesiología",
  serviceColor: "#3b82f6",
  practitionerId: "p1",
  patientId: "pt1",
  patientName: "María José González",
  patientCondition: null,
  obraSocial: "OSDE",
  copagoCents: 0,
  updatedAt: "2026-11-09T11:00:00.000Z",
  notes: "Nota clínica",
  title: "Lumbalgia",
  description: "Detalle clínico",
  patientAccess: "full",
  canOperate: true,
  clinicalWritable: true,
  ...over,
});

describe("[MB2-BOOK17] drawer · «Agregar a mi calendario» (C-CAL)", () => {
  it("dos opciones: Google Calendar (plantilla) y Apple / otro calendario (route del .ics); Google primero sin UA", () => {
    const html = renderToStaticMarkup(
      <CalendarActions booking={{ ...drawerBooking(), patientGivenWords: 2 }} practitionerName="Laura Pérez" />
    );
    expect(html).toContain('aria-label="Agregar a mi calendario"');
    const google = /<a href="([^"]+)" target="_blank" rel="noopener" class="[^"]*" [^>]*data-calendar="google"/.exec(html)?.[1] ?? "";
    const q = new URL(google.replace(/&amp;/g, "&")).searchParams;
    expect(google.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE")).toBe(true);
    expect(q.get("text")).toBe("María José G. · Kinesiología");
    expect(q.get("dates")).toBe("20261110T160000Z/20261110T164500Z");
    expect(q.get("details")).toBe("Kinesiología con Laura Pérez");
    // Nada clínico ni el apellido entero.
    expect(google).not.toMatch(/Lumbalgia|Detalle|Nota|Gonz/);
    expect(html).toMatch(/<a href="\/agenda\/turno\/bk_1\/calendario" class="[^"]*"[^>]*data-calendar="apple">Apple \/ otro calendario<\/a>/);
    // Sin `download` ni blob: en iOS solo la respuesta text/calendar abre «Agregar al Calendario».
    expect(html).not.toMatch(/download|blob:/);
    expect(html.indexOf('data-calendar="google"')).toBeLessThan(html.indexOf('data-calendar="apple"'));
  });

  it("turno cancelado: no se ofrece", () => {
    expect(renderToStaticMarkup(<CalendarActions booking={drawerBooking({ status: "CANCELLED" })} />)).toBe("");
  });

  it("el drawer lo monta (y los links tienen caja de 44 en el celular: `.tapLink`)", () => {
    const html = renderToStaticMarkup(
      <BookingDrawer booking={drawerBooking()} onClose={() => {}} onSaved={() => {}} capabilities={[...capabilitiesFor("OWNER")]} />
    );
    expect(html).toContain('aria-label="Agregar a mi calendario"');
    expect(html).toMatch(new RegExp(`class="${drawerStyles.tapLink}"[^>]*data-calendar="apple"`));
  });
});

describe("[MB2-BOOK18] R-MB-26 · «Crear plan desde este turno» a 44 en el celular", () => {
  it("los links de la fila Plan llevan `.tapLink` (un <a> inline no toma el 44 de `.sheet`)", () => {
    const b = drawerBooking({
      programId: null,
      sessionId: null,
      pricedByPlan: false,
      plan: null,
      serviceDiscipline: "KINESIOLOGY",
      patientActiveLinkedPlanDisciplines: ["KINESIOLOGY"],
    });
    const model = drawerPlanModel(b, { manage: true, schedule: true, authorize: true, restore: false, templates: false }, { plansModule: true });
    const html = renderToStaticMarkup(
      <PlanRow
        booking={b}
        model={model}
        nextSession={null}
        pending={false}
        onSchedule={() => {}}
        onRemove={() => {}}
        onLink={() => {}}
        onRenewAuthorization={() => {}}
        onNavigate={() => {}}
      />
    );
    expect(html).toMatch(new RegExp(`<a href="[^"]+" class="${drawerStyles.tapLink}"[^>]*>Crear plan desde este turno</a>`));
  });

  it("CSS: `.tapLink` es caja (inline-flex) y < 768 mide 44", () => {
    const css = src("components/agenda/booking-drawer/booking-drawer.module.css");
    expect(rule(topLevel(css), ".tapLink")).toMatch(/display: inline-flex/);
    expect(rule(mediaBlocks(css, "(max-width: 767px)"), ".tapLink")).toMatch(/min-height: 44px/);
  });
});

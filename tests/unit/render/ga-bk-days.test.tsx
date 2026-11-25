import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// GA WA2 · BK-U2 (`wip-20/ga-wa2-design.md` §C «Días con libres» y «Comportamiento», D-BK-1): la tira de días del
// selector de horarios en todos los anchos, con «6 libres» / «Lleno» / «—» por día (`listAvailableDays`), ‹ › de a 7 en
// el escritorio y «Próximo día con horarios: jue 12/11 →» sin saltar solo. Render real con `renderToStaticMarkup` en
// node (sin jsdom, como el resto de `tests/unit/render`); se mockea solo la red (las server actions). Correr con TZ=UTC:
// todo es DayKey AR, nunca el huso del host.
vi.mock("@/lib/availability-actions", () => ({
  listAvailableSlots: vi.fn(async () => ({ ok: false, error: "x" })),
  listAvailableDays: vi.fn(async () => ({ ok: false, error: "x" })),
  classifyBookingInstant: vi.fn(async () => ({ ok: false, error: "x" })),
}));

import {
  DAY_CHIP_COUNT,
  DAY_STRIP_PAGE,
  availableDaysQuery,
  dayAvailabilityView,
  dayChips,
  nextDayTarget,
  pageStrip,
  stripChips,
  stripFor,
} from "@/components/agenda/booking-modal/day-chips";
import { DayChips, NextDayLink, PractitionerGrid, SlotPicker } from "@/components/agenda/booking-modal/slot-picker";
import modalStyles from "@/components/agenda/booking-modal/booking-modal.module.css";
import type { AvailableDay, PractitionerSlots } from "@/lib/availability-actions-types";
import { OTHER_TIME_CTA } from "@/lib/slot-picker-state";
import { abs, rel, resolveLocal } from "@/tests/helpers/import-graph";

const TODAY = "2026-11-10"; // martes
const day = (dayKey: string, free: number, status: AvailableDay["status"]): AvailableDay => ({ dayKey, free, status });

describe("[GA-BK-D1] ventana de la tira y ‹ › de a 7 (puro)", () => {
  it("abre en hoy si el día cae en las dos semanas; la mitad del escritorio es la del día elegido", () => {
    expect(stripFor("2026-11-12", TODAY)).toEqual({ start: TODAY, page: 0 });
    expect(stripFor("2026-11-18", TODAY)).toEqual({ start: TODAY, page: 1 }); // índice 8
    expect(stripFor("2026-12-15", TODAY)).toEqual({ start: "2026-12-15", page: 0 });
  });

  it("› primero muestra la otra mitad (sin consultar: misma `start`), después corre la ventana 7 días; ‹ al revés", () => {
    const s0 = { start: TODAY, page: 0 as const };
    const s1 = pageStrip(s0, 1);
    expect(s1).toEqual({ start: TODAY, page: 1 });
    const s2 = pageStrip(s1, 1);
    expect(s2).toEqual({ start: "2026-11-17", page: 1 });
    expect(pageStrip(s2, -1)).toEqual({ start: "2026-11-17", page: 0 });
    expect(pageStrip(pageStrip(s2, -1), -1)).toEqual({ start: TODAY, page: 0 });
    expect(DAY_STRIP_PAGE).toBe(7);
  });

  it("chips: 7 por mitad (`desk`); fuera de la ventana de hoy se antepone «Hoy» visible en las dos", () => {
    const chips = stripChips(TODAY, TODAY);
    expect(chips).toHaveLength(DAY_CHIP_COUNT);
    expect(chips.filter((c) => c.desk === 0)).toHaveLength(7);
    expect(chips.filter((c) => c.desk === 1)).toHaveLength(7);
    const far = stripChips("2026-11-24", TODAY);
    expect(far[0]).toMatchObject({ key: TODAY, top: "Hoy", desk: "all" });
    expect(far).toHaveLength(DAY_CHIP_COUNT + 1);
    // Lo de MB2 sigue igual (`dayChips` = la ventana del día elegido, sin el `desk`).
    expect(dayChips("2026-11-12", TODAY).map((c) => c.key)).toEqual(chips.map((c) => c.key));
  });
});

describe("[GA-BK-D2] «6 libres» / «Lleno» / «—»", () => {
  it("texto del chip y lo que suma al nombre accesible; sin dato, nada", () => {
    expect(dayAvailabilityView(day("2026-11-10", 6, "free"))).toEqual({ text: "6 libres", aria: "6 horarios libres", tone: "free" });
    expect(dayAvailabilityView(day("2026-11-10", 1, "free"))?.text).toBe("1 libre");
    expect(dayAvailabilityView(day("2026-11-10", 0, "full"))).toMatchObject({ text: "Lleno", tone: "full" });
    for (const st of ["closed", "locked", "past"] as const) {
      expect(dayAvailabilityView(day("2026-11-10", 0, st))).toMatchObject({ text: "—", tone: "none" });
    }
    expect(dayAvailabilityView(undefined)).toBeNull();
  });

  it("render: cada chip con su conteo y el nombre completo para el lector de pantalla", () => {
    const days = [day("2026-11-10", 6, "free"), day("2026-11-11", 0, "full"), day("2026-11-12", 0, "closed")];
    const html = renderToStaticMarkup(<DayChips day="2026-11-11" today={TODAY} onGo={() => {}} days={days} />);
    expect(html).toContain('aria-label="Hoy, martes 10/11, 6 horarios libres"');
    expect(html).toContain('aria-label="Mañana, miércoles 11/11, sin horarios libres"');
    expect(html).toContain('aria-label="jueves 12/11, no atiende"');
    expect(html).toMatch(new RegExp(`class="${modalStyles.dayChipFree}" data-tone="free" aria-hidden="true">6 libres<`));
    expect(html).toMatch(new RegExp(`data-tone="full" aria-hidden="true">Lleno<`));
    expect(html).toMatch(new RegExp(`data-tone="none" aria-hidden="true">—<`));
  });

  it("sin conteo (cargando o «cualquiera») el renglón queda reservado y vacío: los chips no cambian de alto", () => {
    const html = renderToStaticMarkup(<DayChips day={TODAY} today={TODAY} onGo={() => {}} />);
    expect(html).toMatch(new RegExp(`class="${modalStyles.dayChipFree}" data-tone="none" aria-hidden="true"> <`));
    expect(html).not.toContain("libres");
  });
});

describe("[GA-BK-D3] ‹ › del escritorio", () => {
  it("con `onPage`: botones «Semana anterior» / «Semana siguiente» con chevrón SVG (sin «‹ ›» como texto)", () => {
    const html = renderToStaticMarkup(
      <DayChips day={TODAY} today={TODAY} onGo={() => {}} strip={{ start: TODAY, page: 1 }} onPage={() => {}} />
    );
    expect(html).toMatch(/class="[^"]*"[^>]*aria-label="Semana anterior"><svg/);
    expect(html).toMatch(/aria-label="Semana siguiente"><svg/);
    expect(html).not.toMatch(/[‹›]/);
    expect(html).toContain(`class="${modalStyles.dayChips}" data-page="1"`);
    expect(html.match(/data-desk="0"/g)).toHaveLength(7);
    expect(html.match(/data-desk="1"/g)).toHaveLength(7);
  });

  it("CSS: en ≥ 768 se oculta la mitad que no es `data-page`; en el celular ‹ › no están y los 14 scrollean", () => {
    const css = readFileSync(join(process.cwd(), "components/agenda/booking-modal/booking-modal.module.css"), "utf8");
    const desk = css.slice(css.indexOf("@media (min-width: 768px)"));
    expect(desk).toMatch(
      /\.dayChips\[data-page="0"\] \.dayChip\[data-desk="1"\],\s*\.dayChips\[data-page="1"\] \.dayChip\[data-desk="0"\]\s*\{\s*display: none;/
    );
    const phone = css.slice(css.indexOf("@media (max-width: 767px)"));
    expect(phone).toMatch(/\.dayPage\s*\{\s*display: none;/);
  });
});

describe("[GA-BK-D4] «Próximo día con horarios: jue 12/11 →» (no salta solo)", () => {
  const days = [day("2026-11-10", 0, "full"), day("2026-11-11", 0, "closed"), day("2026-11-12", 3, "free")];

  it("solo si ya se sabe que el día elegido no tiene libres y hay uno después en la ventana", () => {
    expect(nextDayTarget(days, "2026-11-10")).toBe("2026-11-12");
    expect(nextDayTarget(days, "2026-11-12")).toBeNull(); // tiene libres
    expect(nextDayTarget(null, "2026-11-10")).toBeNull(); // cargando: no se ofrece a ciegas
    expect(nextDayTarget(days, "2026-11-30")).toBeNull(); // fuera de lo que se sabe
    expect(nextDayTarget([day("2026-11-10", 0, "full")], "2026-11-10")).toBeNull(); // no hay otro en la ventana
  });

  it("render: un botón con el texto de `nextDayWithFreeLabel`; tocarlo lleva a ese día", () => {
    const onGo = vi.fn();
    const el = NextDayLink({ day: "2026-11-12", onGo });
    const html = renderToStaticMarkup(el);
    expect(html).toMatch(new RegExp(`<button type="button" class="${modalStyles.nextDay}">Próximo día con horarios: jue 12/11 →</button>`));
    // El onClick del botón (sin DOM): el hijo del <div> es el <button>.
    (el.props.children as { props: { onClick: () => void } }).props.onClick();
    expect(onGo).toHaveBeenCalledWith("2026-11-12");
  });
});

describe("[GA-BK-D5] la consulta de la tira", () => {
  it("un profesional puntual con servicio: 14 días desde el arranque de la ventana, con sede, paciente y duración", () => {
    expect(
      availableDaysQuery({ practitionerId: "p1", serviceId: "s1", start: TODAY, locationId: "l1", patientId: undefined, durationMin: 45 })
    ).toEqual({ practitionerId: "p1", serviceId: "s1", from: TODAY, days: 14, locationId: "l1", patientId: null, durationMin: 45 });
  });

  it("sin servicio o con «cualquier profesional», no se consulta (los chips quedan sin conteo)", () => {
    expect(availableDaysQuery({ practitionerId: "p1", serviceId: null, start: TODAY })).toBeNull();
    expect(availableDaysQuery({ practitionerId: "any", serviceId: "s1", start: TODAY })).toBeNull();
  });
});

describe("[GA-BK-D6] el SlotPicker monta la tira en todos los anchos", () => {
  it("radiogroup «Día» con el día elegido marcado, ‹ › y sin el viejo «‹ Hoy ›»", () => {
    const html = renderToStaticMarkup(
      <SlotPicker practitionerId="p1" serviceId="s1" dayKey="2026-11-12" value={null} onChange={() => {}} />
    );
    expect(html).toContain(`class="${modalStyles.dayStrip}"`);
    expect(html).toMatch(/role="radio" aria-checked="true" aria-label="jueves 12\/11"/);
    expect(html).toContain('aria-label="Semana siguiente"');
    expect(html).not.toContain('aria-label="Día anterior"');
    expect(html).not.toContain(">Hoy</button>");
  });

  it("el modo «cualquier profesional» sigue igual (la tira está, sin conteo)", () => {
    const html = renderToStaticMarkup(
      <SlotPicker practitionerId="any" serviceId="s1" dayKey={TODAY} value={null} onChange={() => {}} />
    );
    expect(html).toContain('aria-label="Día"');
    expect(html).not.toContain("libres<");
  });
});

describe("[GA-BK-D7] sin horarios del día: la hora manual se nombra por su botón (D-BK-1)", () => {
  const empty = (lock: PractitionerSlots["dayLockState"]): PractitionerSlots => ({
    mode: "practitioner",
    dayKey: "2026-10-05",
    practitionerId: "p1",
    serviceId: "svc",
    durationMin: 45,
    cap: 1,
    stepMin: 30,
    serviceEnabled: true,
    acceptsInsurer: true,
    isFallbackSchedule: false,
    dayLockState: lock,
    slots: [],
  });

  it("«Sin horario de atención» y «Día bloqueado» mandan a «¿Otro horario? Cargalo a mano», no a «la de abajo»", () => {
    const open = renderToStaticMarkup(
      <PractitionerGrid data={empty({ status: "open", reason: null, detail: null, blockIds: [] })} value={null} onPick={() => {}} insurerAsked={false} />
    );
    expect(open).toContain(`Sin horario de atención este día. Para cargar fuera de grilla, tocá «${OTHER_TIME_CTA}».`);
    expect(open).not.toContain("de abajo");
    const locked = renderToStaticMarkup(
      <PractitionerGrid
        data={empty({ status: "locked", reason: "bloqueo", detail: "Feriado", blockIds: ["b1"] } as PractitionerSlots["dayLockState"])}
        value={null}
        onPick={() => {}}
        insurerAsked={false}
      />
    );
    expect(locked).toContain(`Día bloqueado: Feriado. Para cargar fuera de grilla, tocá «${OTHER_TIME_CTA}».`);
  });
});

describe("[GA-BK-D8] /agenda no crece: el SlotPicker y la tira viajan solo en el chunk diferido del modal", () => {
  it("la clausura ESTÁTICA de `agenda-client.tsx` (sin `import()`) no llega a `slot-picker.tsx` ni a `day-chips.ts`", () => {
    const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const staticSpecs = (src: string) => {
      const code = stripComments(src);
      const out: string[] = [];
      for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) if (!m[2]) out.push(m[4]);
      for (const m of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(m[1]);
      return out;
    };
    const seen = new Set<string>();
    const queue = [abs("components/agenda/agenda-client.tsx")];
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const src = readFileSync(f, "utf8");
      // Las actions viajan como referencia: no se entra a un `"use server"`.
      if (/^\s*["']use server["']/.test(stripComments(src).trimStart())) continue;
      for (const s of staticSpecs(src)) {
        const r = resolveLocal(s, f);
        if (r && !seen.has(r)) queue.push(r);
      }
    }
    const reached = [...seen].map(rel);
    expect(reached).toContain("components/agenda/agenda-client.tsx");
    expect(reached.length).toBeGreaterThan(20); // el recorrido anduvo
    expect(reached).not.toContain("components/agenda/booking-modal/slot-picker.tsx");
    expect(reached).not.toContain("components/agenda/booking-modal/day-chips.ts");
  });
});

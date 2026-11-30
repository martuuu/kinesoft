/**
 * [HF-AG] Hotfix del 29-nov: en «Por profesional» con un solo profesional, el rótulo «1 de 1» sumaba una línea a cada
 * fila y la card ocupaba todo el ancho (captura de Martin en prod). La geometría (canal derecho superpuesto, columnas
 * 1/3 · 50/50 · 33 · 25) la resuelve `slot-cell.module.css` con una container query sobre el ancho de la celda; jsdom
 * no calcula layout, así que acá se fija el markup que ese CSS lee (`data-n`, clases) y las reglas del propio CSS.
 * Lo visual se verificó en Chrome real (informe de HF-AG).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { SlotCell as SlotCellData } from "@/lib/agenda-layout";
import { SlotCell, cardColumns, showOccupancy, type PractitionerDayBooking } from "@/components/agenda/grid/slot-cell";

const DAY = "2026-10-05";
const iso = (hhmm: string) => new Date(`${DAY}T${hhmm}:00-03:00`).toISOString();

let seq = 0;
function bk(over: Partial<PractitionerDayBooking> = {}): PractitionerDayBooking {
  seq += 1;
  return {
    id: `b${seq}`,
    scheduledFor: iso("12:00"),
    durationMin: 60,
    status: "CONFIRMED",
    serviceId: "svc",
    serviceName: "Osteopatía",
    serviceColor: "#3d74b5",
    practitionerId: "p1",
    patientId: `pt${seq}`,
    patientName: `Paciente ${seq}`,
    patientCondition: null,
    obraSocial: "",
    copagoCents: 0,
    updatedAt: iso("07:00"),
    notes: null,
    title: null,
    description: null,
    patientAccess: "full",
    ...over,
  };
}

function cell(over: Partial<SlotCellData<PractitionerDayBooking>>): SlotCellData<PractitionerDayBooking> {
  return {
    time: "12:00",
    state: "lleno",
    used: 1,
    cap: 1,
    total: 1,
    label: "1/1",
    overbooked: false,
    blockReason: null,
    bookings: [],
    continuing: [],
    ...over,
  } as SlotCellData<PractitionerDayBooking>;
}

function render(c: SlotCellData<PractitionerDayBooking>): string {
  return renderToStaticMarkup(
    <SlotCell<PractitionerDayBooking>
      cell={c}
      dayKey={DAY}
      columnId="p1"
      columnLabel="Ana Pérez"
      rowIndex={0}
      colIndex={0}
      tabbable
      rowMin={36}
      density="comfortable"
      showBlockLabel={false}
      highlight={null}
      onSlotClick={() => {}}
      onBookingClick={() => {}}
      onFocusCell={() => {}}
      onGridKeyDown={() => {}}
    />,
  );
}

const CSS = readFileSync(join(process.cwd(), "components/agenda/grid/slot-cell.module.css"), "utf8");

describe("[HF-AG] celda de la agenda por profesional / sala", () => {
  it("[HF-AG1] cupo 1 ocupado: sin rótulo «1 de 1»; el botón de la celda sigue diciendo el cupo", () => {
    const b = bk();
    const html = render(cell({ bookings: [b] }));
    expect(html).not.toContain("data-occupancy");
    expect(html).not.toContain("1 de 1</span>");
    expect(html).toContain("(lleno, 1 de 1)");
    expect(html).toContain('title="1 de 1 lugares ocupados"');
  });

  it("[HF-AG2] el rótulo se muestra con cupo > 1, sin tope y en el sobreturno", () => {
    expect(showOccupancy(1, 1)).toBe(false);
    expect(showOccupancy(2, 3)).toBe(true);
    expect(showOccupancy(4, null)).toBe(true);
    expect(showOccupancy(2, 1)).toBe(true);
    const g = render(cell({ state: "parcial", used: 2, cap: 3, label: "2/3", bookings: [bk(), bk()] }));
    expect(g).toContain('data-occupancy="2/3"');
    expect(g).toContain(">2 de 3</span>");
    const o = render(cell({ state: "sobreturno", used: 2, cap: 1, label: "2/1", overbooked: true, bookings: [bk(), bk()] }));
    expect(o).toContain('data-occupancy="2/1"');
    expect(o).toContain('data-badge="sobreturno"');
  });

  it("[HF-AG3] la grilla de cards marca cuántas columnas pide (1..4, con más se envuelve de a 4)", () => {
    expect([1, 2, 3, 4, 5, 9].map(cardColumns)).toEqual(["1", "2", "3", "4", "4", "4"]);
    for (const n of [1, 2, 3, 4]) {
      const html = render(cell({ state: "parcial", used: n, cap: null, label: `${n}/∞`, bookings: Array.from({ length: n }, () => bk()) }));
      expect(html, String(n)).toMatch(new RegExp(`class="[^"]*cards[^"]*" data-n="${n}"`));
    }
  });

  it("[HF-AG4] «continúa»: un nombre por columna (mismo data-n) y el resumen para la celda angosta", () => {
    const one = render(cell({ continuing: [bk({ patientName: "Néstor Acuña" })] }));
    expect(one).toMatch(/data-n="1"/);
    expect(one).toContain("continúa Néstor Acuña");
    expect(one).not.toContain("continúan");
    const three = render(cell({ state: "parcial", cap: null, used: 3, label: "3/∞", continuing: [bk(), bk(), bk()] }));
    expect(three).toMatch(/class="[^"]*cont[^"]*"[^>]*data-n="3"/);
    expect((three.match(/>continúa Paciente/g) ?? []).length).toBe(3);
    expect(three).toContain("continúan 3 turnos");
    const many = render(cell({ state: "parcial", cap: null, used: 6, label: "6/∞", continuing: Array.from({ length: 6 }, () => bk()) }));
    expect(many).toContain('data-n="many"');
    expect(many).not.toContain(">continúa ");
    expect(many).toContain("continúan 6 turnos");
  });

  it("[HF-AG5] CSS: container query por ancho de celda; rótulo superpuesto y canal reservado en modo ancho; 1/3, 50/50, 33, 25", () => {
    expect(CSS).toMatch(/\.cell\s*\{\s*container-type:\s*inline-size;/);
    const wide = CSS.slice(CSS.indexOf("@container (min-width: 480px)"));
    expect(wide).toMatch(/\.occ\s*\{[^}]*position:\s*absolute/);
    expect(wide).toMatch(/margin-right:\s*84px/);
    const xl = CSS.slice(CSS.indexOf("@container (min-width: 760px)"));
    expect(xl).toMatch(/\.cards\[data-n="1"\][\s\S]*repeat\(3,/);
    expect(xl).toMatch(/\.cards\[data-n="4"\][\s\S]*repeat\(4,/);
    // Sin colores literales ni dependencias: solo tokens.
    expect(CSS).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
});

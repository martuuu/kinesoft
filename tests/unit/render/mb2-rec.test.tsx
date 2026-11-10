/**
 * MB2-REC (§33, ola MB2-W2): Recepción de la agenda en tablet, celular y escritorio chico + arreglos de /sala.
 *
 * Contratos (plan §4.1): C-MB2-T (tablet 768-1023 y forzado ≥ 1024: cards, un botón del próximo estado + «⋯», KPIs
 * que filtran), C-MB2-D + D-MB2-10 (escritorio chico: Acciones visibles = próximo estado + «⋯», columnas de poco valor
 * fuera bajo 1280), R-MB-07 (celular), R-MB-10 y R-MB-23 (/sala). El CSS con reglas de tier sale del string JS a
 * `reception.module.css` (E7: el plugin de tier no ve los strings) y el «fit» de escritorio corre solo con tier desktop.
 *
 * Símbolos reales: la vista y sus filas se renderizan tal cual (sin mockear nada propio), el CSS del módulo pasa por el
 * mismo plugin que usa el build (`scripts/postcss-ui-tier.cjs`, resuelto como lo resuelve Next).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import postcss from "postcss";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/bookings", () => ({ markReceptionAction: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));

import { ReceptionView } from "@/components/agenda/reception/reception-view";
import { receptionRowPlan, receptionViewEntries, type ReceptionStep } from "@/components/agenda/reception/reception-next";
import * as fit from "@/components/agenda/reception/reception-fit";
import { allowedTransitions, type ReceptionState } from "@/lib/reception-state";
import type { BookingDTO } from "@/components/agenda/agenda-utils";

const ROOT = path.resolve(__dirname, "../../..");
const src = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const uiTier = require(require.resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })) as postcss.PluginCreator<unknown>;
const T = '[data-ui-tier="tablet"]';

const DAY = "2026-10-05";
const iso = (h: string) => new Date(`${DAY}T${h}:00-03:00`).toISOString();
const NOW = new Date(`${DAY}T10:00:00-03:00`);
function dto(id: string, h: string, over: Partial<BookingDTO> = {}): BookingDTO {
  return { id, scheduledFor: iso(h), durationMin: 45, status: "CONFIRMED", serviceId: "s", serviceName: "Kinesiología", serviceColor: "#3d74b5", practitionerId: "p1", patientId: "pat", patientName: `Paciente ${id}`, patientCondition: null, obraSocial: "Particular", copagoCents: 0, updatedAt: iso("08:00"), notes: null, title: null, description: null, patientAccess: "full", arrivedAt: null, attendingAt: null, calledAt: null, ...over } as BookingDTO;
}
const pr = [{ id: "p1", name: "Ana Pérez Larralde", initials: "AP" }, { id: "p2", name: "Bruno Sosa", initials: "BS" }];
const noop = () => {};
const SECRETARIA = { all: true, practitionerId: null };

// Un turno por estado (hoy a las 10:00).
const byState = [
  dto("futuro", "10:30"),
  dto("demorado", "09:40"),
  dto("sala", "09:50", { arrivedAt: iso("09:45") }),
  dto("llamado", "09:40", { arrivedAt: iso("09:30"), calledAt: iso("09:55") }),
  dto("box", "09:30", { arrivedAt: iso("09:20"), attendingAt: iso("09:35") }),
  dto("hecho", "08:30", { status: "COMPLETED", copagoCents: 500_000 }),
  dto("ausente", "08:00", { status: "NO_SHOW" }),
  dto("cancel", "12:00", { status: "CANCELLED" }),
];
const render = (bookings: BookingDTO[] = byState, over: { canOperate?: boolean; collect?: typeof SECRETARIA | null; rooms?: Record<string, { name: string }> } = {}) =>
  renderToStaticMarkup(
    <ReceptionView
      dayKey={DAY}
      bookings={bookings}
      practitioners={pr}
      now={NOW}
      canOperate={over.canOperate ?? true}
      onOpenBooking={noop}
      onChanged={noop}
      collect={over.collect ?? null}
      roomById={over.rooms ?? null}
    />
  );

/** La card (tablet/celular) del turno `id`: el `<article>` entero. */
function cardOf(html: string, id: string): string {
  const at = html.indexOf(`data-booking-id="${id}"`);
  expect(at, `card ${id}`).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<article", at);
  return html.slice(start, html.indexOf("</article>", at));
}
/** La fila de la tabla de escritorio del turno `id` (la primera copia: la tabla va antes que las cards). */
function rowOf(html: string, id: string): string {
  const at = html.indexOf(`Abrir el turno de Paciente ${id},`);
  expect(at, `fila ${id}`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<tr", at), html.indexOf("</tr>", at));
}
/** Botones visibles (fuera del menú ⋯) y los ítems del menú, por su texto. */
function split(fragment: string) {
  const menuAt = fragment.indexOf('role="menu"');
  const outside = menuAt === -1 ? fragment : fragment.slice(0, fragment.lastIndexOf("<div", menuAt));
  const menu = menuAt === -1 ? "" : fragment.slice(menuAt);
  const texts = (s: string, re: RegExp) => [...s.matchAll(re)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
  return {
    primary: texts(outside, /<button[^>]*class="rcp-btn rcp-btn-primary[^"]*"[^>]*>([\s\S]*?)<\/button>/g),
    more: /<button[^>]*aria-haspopup="menu"/.test(outside),
    items: texts(menu, /<button[^>]*role="menuitem"[^>]*>([\s\S]*?)<\/button>/g),
    menuHidden: /role="menu"[^>]*hidden=""|hidden=""[^>]*role="menu"/.test(fragment),
  };
}

const steps = (p: { primary: ReceptionStep | null; menu: ReceptionStep[] }) => ({
  primary: p.primary ? (p.primary.kind === "collect" ? "collect" : p.primary.action) : null,
  menu: p.menu.map((s) => (s.kind === "collect" ? "collect" : s.action)),
});

describe("[MB2-REC1] próximo estado + «⋯» (receptionRowPlan, sobre allowedTransitions real)", () => {
  const plan = (state: ReceptionState, owes = false, operates = true) => steps(receptionRowPlan({ actions: allowedTransitions(state), operates, owes }));

  it("Llegó → Llamar → En atención → Atendido; Ausente y Deshacer siempre al menú", () => {
    expect(plan("por-llegar")).toEqual({ primary: "llego", menu: ["ausente"] });
    expect(plan("demorado")).toEqual({ primary: "llego", menu: ["ausente"] });
    expect(plan("en-sala")).toEqual({ primary: "llamar", menu: ["en-atencion", "atendido", "deshacer"] });
    expect(plan("llamado")).toEqual({ primary: "en-atencion", menu: ["atendido", "deshacer"] });
    expect(plan("en-atencion")).toEqual({ primary: "atendido", menu: ["deshacer"] });
    expect(plan("atendido")).toEqual({ primary: null, menu: ["deshacer"] });
    expect(plan("ausente")).toEqual({ primary: null, menu: ["deshacer"] });
    expect(plan("cancelado")).toEqual({ primary: null, menu: [] });
  });

  it("Cobrar: primario solo si no queda transición (como /sala); si no, va al menú antes de Ausente/Deshacer", () => {
    expect(plan("atendido", true)).toEqual({ primary: "collect", menu: ["deshacer"] });
    expect(plan("en-sala", true)).toEqual({ primary: "llamar", menu: ["en-atencion", "atendido", "collect", "deshacer"] });
    // Quien cobra sin operar la fila (profesional ajeno con billing.collect): solo Cobrar.
    expect(plan("en-sala", true, false)).toEqual({ primary: "collect", menu: [] });
    expect(plan("en-sala", false, false)).toEqual({ primary: null, menu: [] });
  });
});

describe("[MB2-REC2] cards de tablet y celular: un botón del próximo estado + «⋯» con el resto", () => {
  it("cada estado muestra su próximo paso como único botón lleno y el resto en el menú (cerrado)", () => {
    const html = render();
    const expected: Record<string, { primary: string[]; items: string[] }> = {
      futuro: { primary: ["Llegó"], items: ["Ausente"] },
      demorado: { primary: ["Llegó"], items: ["Ausente"] },
      sala: { primary: ["Llamar"], items: ["En atención", "Atendido", "Deshacer (vuelve a Por llegar)"] },
      llamado: { primary: ["En atención"], items: ["Atendido", "Deshacer (vuelve a En sala)"] },
      box: { primary: ["Atendido"], items: ["Deshacer (vuelve a En sala)"] },
    };
    for (const [id, want] of Object.entries(expected)) {
      const c = split(cardOf(html, id));
      expect(c.primary, id).toEqual(want.primary);
      expect(c.more, id).toBe(true);
      expect(c.items, id).toEqual(want.items);
      expect(c.menuHidden, id).toBe(true);
    }
    // Atendido sin deuda: solo «⋯» (Deshacer); cancelado: nada.
    expect(split(cardOf(html, "hecho"))).toMatchObject({ primary: [], more: true });
    expect(split(cardOf(html, "cancel"))).toMatchObject({ primary: [], more: false, items: [] });
  });

  it("con cobro: el atendido que debe tiene «Cobrar» lleno; el que está en la sala, «Cobrar ahora» en el menú", () => {
    const owed = { paymentStatus: "UNPAID" } as Partial<BookingDTO>;
    const html = render([dto("hecho", "08:30", { ...owed, status: "COMPLETED", copagoCents: 500_000 }), dto("sala", "09:50", { ...owed, arrivedAt: iso("09:45"), copagoCents: 300_000 })], { collect: SECRETARIA });
    expect(split(cardOf(html, "hecho")).primary).toEqual(["Cobrar"]);
    const sala = split(cardOf(html, "sala"));
    expect(sala.primary).toEqual(["Llamar"]);
    expect(sala.items.some((t) => t.startsWith("Cobrar ahora"))).toBe(true);
  });

  it("la card lleva el nombre completo con title y el aria-label del turno; sala con data-label (SR)", () => {
    const long = dto("x", "10:30", { patientName: "María Florencia de los Ángeles Etcheverry" });
    const html = render([long], { rooms: { r1: { name: "Box 1" } } });
    const c = cardOf(html, "x");
    expect(c).toContain('title="María Florencia de los Ángeles Etcheverry"');
    expect(c).toContain(">María Florencia de los Ángeles Etcheverry<");
    expect(c).toContain('aria-label="Abrir el turno de María Florencia de los Ángeles Etcheverry, 10:30"');
    expect(c.split('data-label="Sala"').length - 1).toBe(1);
  });

  it("solo lectura: cards sin botones ni menú", () => {
    const html = render(byState, { canOperate: false });
    const m = html.slice(html.indexOf('class="rcp-m"'));
    expect(m).toContain("<article");
    expect(m).not.toContain("rcp-btn");
    expect(m).not.toContain('aria-haspopup="menu"');
  });
});

describe("[MB2-REC3] tabla de escritorio (C-MB2-D, D-MB2-10): Acciones = próximo estado + «⋯»", () => {
  it("una sola acción visible por fila; el resto en el menú; el «⋯» nombra al turno", () => {
    const html = render();
    const sala = split(rowOf(html, "sala"));
    expect(sala.primary).toEqual(["Llamar"]);
    expect(sala.items).toEqual(["En atención", "Atendido", "Deshacer (vuelve a Por llegar)"]);
    expect(rowOf(html, "sala")).toContain('aria-label="Más acciones: Paciente sala, 09:50"');
    // Los aria-label de siempre siguen (lectores de pantalla y tests de SV10b): ahora en el ítem del menú.
    expect(rowOf(html, "sala")).toMatch(/role="menuitem"[^>]*aria-label="Marcar En atención: Paciente sala, 09:50"/);
  });

  it("bajo 1280 servicio y profesional pasan a una línea debajo del nombre (la columna se oculta por CSS)", () => {
    const row = rowOf(render(), "sala");
    expect(row).toMatch(/class="rcp-sub"[^>]*>[\s\S]*Kinesiología[\s\S]*Ana Pérez Larralde/);
    for (const c of ["rcp-c-svc", "rcp-c-pro", "rcp-c-wait"]) expect(row).toContain(c);
  });
});

describe("[MB2-REC4] KPIs que filtran (tablet y celular)", () => {
  it("chip «Demorados» con su número (en ámbar si hay) y «Atendidos» con el total del día", () => {
    const html = render();
    expect(html).toMatch(/<button[^>]*data-chip="demorados"[^>]*aria-pressed="false"[^>]*>Demorados <span class="rcp-chip-n">1<\/span><\/button>/);
    expect(html).toMatch(/data-chip="demorados"[^>]*data-warn="true"|data-warn="true"[^>]*data-chip="demorados"/);
    expect(html).toContain('<span class="rcp-chip-of">/7</span>');
  });

  it("receptionViewEntries: «Demorados» deja solo los demorados; «Por cobrar» usa el predicado", () => {
    const rows = [{ id: "a", state: "demorado" as const }, { id: "b", state: "por-llegar" as const }, { id: "c", state: "en-sala" as const }];
    expect(receptionViewEntries(rows, "demorados", null).map((r) => r.id)).toEqual(["a"]);
    expect(receptionViewEntries(rows, "por-llegar", null).map((r) => r.id)).toEqual(["a", "b"]);
    expect(receptionViewEntries(rows, "por-cobrar", (r) => r.id === "c").map((r) => r.id)).toEqual(["c"]);
    expect(receptionViewEntries(rows, "por-cobrar", null).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});

describe("[MB2-REC5] CSS de tier en el módulo, pasado por el plugin (E7)", () => {
  const MODULE = "components/agenda/reception/reception.module.css";

  it("el módulo expande: cards en ≤ 1023 y en el tablet forzado; fit solo en desktop sin el atributo", () => {
    const out = postcss([uiTier()]).process(src(MODULE), { from: path.join(ROOT, MODULE) }).css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(out).not.toMatch(/--k-/);
    // Natural (≤ 1023) y forzado (≥ 1024 con el atributo), las dos copias de la regla que cambia tabla por cards.
    expect(out).toMatch(/@media \(max-width:1023px\)\s*\{[^@]*\.root :global\(\.rcp-d\)\s*\{\s*display: none/);
    expect(out).toContain(`:where(html${T}) .root :global(.rcp-d)`);
    // El ajuste del escritorio chico ya no aplica al tablet forzado (antes era `(min-width: 1024px) and (max-height: 820px)`).
    expect(out).toMatch(/:where\(html:not\(\[data-ui-tier="tablet"\]\)\) \.root :global\(\.rcp-scroll\)/);
  });

  it("el string JS no tiene reglas de tier ni el bloque ≥ 1024 (no pasa por el plugin)", () => {
    const code = src("components/agenda/reception/reception-view.tsx");
    const css = code.slice(code.indexOf("const RECEPTION_CSS")).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toContain("--k-");
    expect(css).not.toMatch(/min-width: 1024px|max-width: 1023px/);
    expect(code).toContain('import styles from "./reception.module.css"');
  });
});

describe("[MB2-REC6] el «fit» de escritorio corre solo con tier desktop (useUiTier, sin matchMedia)", () => {
  it("receptionFitMaxHeight: desktop bajo = alto medido; tablet/teléfono o monitor alto = null", () => {
    const f = (fit as unknown as { receptionFitMaxHeight: (t: string, h: number, top: number, gap?: number) => number | null }).receptionFitMaxHeight;
    expect(f("desktop", 695, 300, 14)).toBe(381);
    expect(f("desktop", 625, 300, 14)).toBe(311);
    expect(f("tablet", 695, 300, 14)).toBeNull();
    expect(f("phone", 695, 300, 14)).toBeNull();
    expect(f("desktop", 900, 300, 14)).toBeNull();
  });

  it("reception-view usa useUiTier() y ya no pregunta el ancho por matchMedia", () => {
    const code = src("components/agenda/reception/reception-view.tsx");
    expect(code).toContain("useUiTier()");
    expect(code).not.toContain("matchMedia(");
    expect(code).toContain("receptionFitMaxHeight(tier,");
  });
});

describe("[MB2-REC7] /sala: R-MB-23 (nombre a 44) y R-MB-10 (estado vacío sin overflow)", () => {
  it("el nombre-link de la card tiene área tocable de 44 (padding compensado, sin mover el layout)", () => {
    const css = src("components/sala/sala-css.ts");
    // 19 px de línea (15 × 1,25) + 13 + 13 de padding ≥ 44, con margen negativo para no mover la card.
    expect(css).toMatch(/\.sala-card-link \{[^}]*position: relative;[^}]*padding: 13px 0; margin: -13px 0;/);
    expect(src("components/sala/sala-card.tsx")).toContain('className="sala-card-link"');
  });

  it("la línea de estado del header envuelve en vez de empujar la página", () => {
    const css = src("components/sala/sala-css.ts");
    expect(css).toMatch(/\.sala-status-msg span \{[^}]*overflow-wrap: anywhere/);
    expect(css).not.toMatch(/\.sala-status-msg span \{[^}]*white-space: nowrap/);
  });
});

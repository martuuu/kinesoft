import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// La red: las dos actions del Mes y el guardado de la preferencia. En SSR los effects no corren: lo que decide pedir o
// no se prueba con las funciones puras que usa el componente (`monthFetchPlan`, `monthCacheAdd`, `monthQueryFor`).
const getAgendaMonthSummary = vi.fn();
const getAgendaMonthDayList = vi.fn();
const updateAgendaViewPrefs = vi.fn(async () => ({ ok: true, data: {} }));
vi.mock("@/lib/agenda-month", () => ({
  getAgendaMonthSummary: (...a: unknown[]) => getAgendaMonthSummary(...a),
  getAgendaMonthDayList: (...a: unknown[]) => getAgendaMonthDayList(...a),
}));
vi.mock("@/lib/preferences", () => ({ updateAgendaViewPrefs: (...a: unknown[]) => updateAgendaViewPrefs(...(a as [])) }));

import {
  EMPTY_MONTH_CACHE,
  MONTH_CACHE_MAX,
  MONTH_REFETCH_DEBOUNCE_MS,
  MonthExtraFailure,
  MonthGrid,
  MonthView,
  monthCacheAdd,
  monthExtraFailed,
  monthGridBusy,
  monthCandidates,
  monthFetchPlan,
  monthQueryFor,
  type MonthViewProps,
} from "@/components/agenda/views/month-view";
import { MonthModeToggle } from "@/components/agenda/views/month-mode-toggle";
import {
  MonthDayListRows,
  MonthDayPanel,
  MonthDayPanelHead,
  monthDayListKey,
  monthDayListNext,
  monthDayPanelStatus,
  monthDayRows,
} from "@/components/agenda/views/month-day-panel";
import { ToastProvider } from "@/components/ui/toast";
import { monthGridModel, monthTurnosGridModel, pickMonthData, type MonthDataWant } from "@/lib/agenda-month-view-state";
import { monthGridRange } from "@/lib/agenda-client-state";
import { dayKeyRange } from "@/lib/availability/day";
import {
  MONTH_TURNO_NO_SHOW,
  MONTH_TURNO_OVERBOOKED,
  MONTH_TURNO_PENDING,
  type AgendaMonthCarga,
  type AgendaMonthDay,
  type AgendaMonthSummary,
  type AgendaMonthTurnos,
  type MonthLoadCell,
  type MonthTurno,
} from "@/lib/agenda-month-types";

/**
 * [CF5-MES39..45] cf5-design-mes §4 y §7 (MES-UI): la vista Mes con «Turnos» y «Carga». Render estático (sin jsdom)
 * con resúmenes fijos: se afirma el markup (radiogroup, celdas, aria literal, leyenda, columna semanal, panel) y los
 * clics/teclas se prueban invocando los handlers del árbol REAL de los componentes sin hooks (`MonthGrid`,
 * `MonthModeToggle`, `MonthDayListRows`, `MonthDayPanelHead`). Fechas en DayKeys fijos: corre igual en TZ=UTC y AR.
 */

const ANCHOR = "2026-11-15";
const TODAY = "2026-11-02";
const R = monthGridRange(ANCHOR);
const KEYS = dayKeyRange(R.from, R.to);
const idx = (k: string) => KEYS.indexOf(k);
const PRACS = [
  { id: "p1", name: "Laura Pérez", initials: "LP" },
  { id: "p2", name: "Martín Gómez", initials: "MG" },
];
const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const BASE: Record<string, Partial<AgendaMonthDay>> = {
  "2026-11-03": { c: { p1: [5, 1], p2: [7, 2] }, l: { p1: "l", p2: "l" }, d: { p1: "Vacaciones" } },
  "2026-11-04": { c: { p1: [2, 0] } },
  "2026-11-08": { l: { p1: "x", p2: "x" } },
  "2026-11-10": { c: { p1: [3, 0], p2: [2, 0] } },
  "2026-11-11": { c: { p1: [6, 0] } },
};
const TUE_TURNOS: MonthTurno[] = [
  [630, "Martina G.", 0],
  [660, "Juan P.", 1, MONTH_TURNO_NO_SHOW],
  [720, "Sin asignar", 0, MONTH_TURNO_OVERBOOKED],
];

function turnos(pros: string[] = [], ns = true): AgendaMonthTurnos {
  const d: Array<MonthTurno[] | 0> = KEYS.map(() => 0);
  d[idx("2026-11-03")] = TUE_TURNOS;
  d[idx("2026-11-04")] = [[540, "Ana R.", 0, MONTH_TURNO_PENDING], [600, "Pedro S.", 0]];
  return { pros, ns, p: ["p1", "p2"], d };
}

function carga(): AgendaMonthCarga {
  const d: AgendaMonthCarga["d"] = KEYS.map(() => 0);
  // 186 / 300 = 62 % → nivel 4 (61-80).
  d[idx("2026-11-10")] = [[300, 186] as MonthLoadCell, 0];
  // Lleno con 2 sobreturnos → 100 %, nivel 5, «▲ 2».
  d[idx("2026-11-11")] = [[240, 240, 2] as MonthLoadCell, 0];
  // Bloqueado entero: sin disponible.
  d[idx("2026-11-03")] = [[0, 0] as MonthLoadCell, [0, 0] as MonthLoadCell];
  return { p: ["p1", "p2"], d };
}

function summary(extra: Partial<AgendaMonthSummary> = {}, locationId: string | null = null): AgendaMonthSummary {
  return { from: R.from, to: R.to, locationId, days: KEYS.map((k) => ({ k, ...(BASE[k] ?? {}) })), ...extra };
}

const props = (over: Partial<MonthViewProps> = {}): MonthViewProps => ({
  initial: summary({ t: turnos() }),
  anchorDayKey: ANCHOR,
  todayKey: TODAY,
  selectedPractitionerIds: [],
  practitioners: PRACS,
  locationId: null,
  hideNoShow: false,
  showSaturday: true,
  showSunday: true,
  onPickDay: () => {},
  ...over,
});

const view = (over: Partial<MonthViewProps> = {}) =>
  renderToStaticMarkup(
    <ToastProvider>
      <MonthView {...props(over)} />
    </ToastProvider>
  );

/** El `<button>` de un día en el HTML (por su `data-day-key`). */
function cellHtml(html: string, key: string): string {
  const at = html.indexOf(`data-day-key="${key}"`);
  if (at < 0) return "";
  const start = html.lastIndexOf("<button", at);
  return html.slice(start, html.indexOf("</button>", at) + 9);
}

type AnyEl = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** Recorre el árbol expandiendo los componentes SIN hooks (llamándolos: el árbol real, no un doble). */
function collect(node: ReactNode, pred: (el: AnyEl) => boolean, out: AnyEl[] = []): AnyEl[] {
  if (Array.isArray(node)) node.forEach((n) => collect(n, pred, out));
  else if (isValidElement(node)) {
    const el = node as AnyEl;
    if (pred(el)) out.push(el);
    if (typeof el.type === "function") return collect((el.type as (p: unknown) => ReactNode)(el.props), pred, out);
    collect(el.props.children, pred, out);
  }
  return out;
}

const WANT = (over: Partial<MonthDataWant> = {}): MonthDataWant => ({
  from: R.from,
  to: R.to,
  locationId: null,
  mode: "turnos",
  pros: [],
  ns: true,
  ...over,
});

beforeEach(() => {
  getAgendaMonthSummary.mockReset();
  getAgendaMonthDayList.mockReset();
  updateAgendaViewPrefs.mockClear();
});

describe("[CF5-MES39] toggle «Turnos | Carga»", () => {
  it("[CF5-MES39a] radiogroup «Qué ver en el mes» con dos radios y un solo tab stop (el elegido)", () => {
    const html = view();
    expect(html).toContain('role="radiogroup" aria-label="Qué ver en el mes"');
    expect(html).toMatch(/role="radio" aria-checked="true" tabindex="0" data-month-mode="turnos"[^>]*>Turnos</);
    expect(html).toMatch(/role="radio" aria-checked="false" tabindex="-1" data-month-mode="carga"[^>]*>Carga</);
    // Prioridad: `initialMode` (el guardado) > «turnos».
    const carga = view({ initialMode: "carga", initial: summary({ m: carga_() }) });
    expect(carga).toMatch(/aria-checked="true" tabindex="0" data-month-mode="carga"/);
  });

  it("[CF5-MES39b] flechas / Home / End eligen y mueven el foco; clic en el elegido no hace nada; hover precarga el otro", () => {
    const changes: string[] = [];
    const prefetches: string[] = [];
    const tree = MonthModeToggle({ value: "turnos", onChange: (m) => changes.push(m), onPrefetch: (m) => prefetches.push(m) });
    const radios = collect(tree, (el) => el.props.role === "radio");
    expect(radios.map((r) => r.props["data-month-mode"])).toEqual(["turnos", "carga"]);
    const focused: string[] = [];
    const ev = (key: string) => ({
      key,
      preventDefault: () => {},
      currentTarget: {
        parentElement: { querySelector: (sel: string) => ({ focus: () => focused.push(sel) }) },
      },
    });
    const onKeyDown = radios[0].props.onKeyDown as (e: unknown) => void;
    onKeyDown(ev("ArrowRight"));
    onKeyDown(ev("End"));
    onKeyDown(ev("Home")); // ya es «turnos»: no cambia, pero el foco queda en él
    onKeyDown(ev("x")); // no es de navegación
    expect(changes).toEqual(["carga", "carga"]);
    expect(focused).toEqual(['[data-month-mode="carga"]', '[data-month-mode="carga"]', '[data-month-mode="turnos"]']);
    (radios[0].props.onClick as () => void)();
    expect(changes).toHaveLength(2);
    (radios[1].props.onMouseEnter as () => void)();
    (radios[1].props.onFocus as () => void)();
    expect(prefetches).toEqual(["carga", "carga"]);
    expect(radios[0].props.onMouseEnter).toBeUndefined();
  });

  it("[CF5-MES39c] guarda `monthMode` como toggle optimista: sin toast de éxito ni `router.refresh`, con rollback", () => {
    // Sin comentarios: el header explica por qué NO hay `router.refresh` y eso no puede contar como uso.
    const s = src("components/agenda/views/month-view.tsx")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    expect(s).toMatch(/updateAgendaViewPrefs\(\{ monthMode: next \}\)\.then\(\(r\) => \(r\.ok \? undefined : rollback\(\)\), rollback\)/);
    expect(s).toMatch(/toast\.error\(MODE_SAVE_ERROR\)/);
    expect(s).not.toMatch(/toast\.success/);
    expect(s).not.toMatch(/router\.refresh|useRouter/);
    // «variable de módulo > initialMode > turnos» (§4): ir al Día y volver no revierte el modo.
    expect(s).toMatch(/let lastMonthMode: AgendaMonthMode \| undefined;/);
    expect(s).toMatch(/useState<AgendaMonthMode>\(\(\) => lastMonthMode \?\? props\.initialMode \?\? "turnos"\)/);
    // Sin animación de pastilla.
    expect(src("components/agenda/views/month-view.module.css")).not.toMatch(/\.mode[^{]*\{[^}]*transition/);
  });
});

function carga_() {
  return carga();
}

describe("[CF5-MES40] celda «Turnos»", () => {
  it("[CF5-MES40a] hasta 3 líneas «10:30 Martina G.» y «+N más» = cuenta − mostrados", () => {
    const tue = cellHtml(view(), "2026-11-03");
    expect(tue.match(/data-month-turno=""/g)).toHaveLength(3);
    expect(tue).toContain(">10:30</span><span");
    expect(tue).toContain(">Martina G.</span>");
    expect(tue).toContain('data-month-more="9"');
    expect(tue).toContain(">+9 más</span>");
    // La cantidad se conserva (la usa el E2E) y sube a la fila del número.
    expect(tue).toContain('data-month-count="12"');
    // Ausente tachado (marca no cromática) y estado en el aria.
    expect(tue).toMatch(/data-month-turno="" data-no-show=""/);
  });

  it("[CF5-MES40b] aria literal de §4: líneas, «y N más», estado del día y «Ver el día»", () => {
    const tue = cellHtml(view(), "2026-11-03");
    expect(tue).toContain(
      'aria-label="Martes 3 de noviembre: 12 turnos (10:30 Martina G. (Laura Pérez), 11:00 Juan P. (Martín Gómez, ausente), ' +
        '12:00 Sin asignar (Laura Pérez, sobreturno), y 9 más), bloqueado: Vacaciones. Ver el día"'
    );
  });

  it("[CF5-MES40c] la celda es UN botón (un tab stop por día: roving tabindex) y lo visual va aria-hidden", () => {
    const html = view();
    const tue = cellHtml(html, "2026-11-03");
    expect(tue.match(/<button/g)).toHaveLength(1);
    expect(tue).toMatch(/<span class="[^"]*" aria-hidden="true" data-stale=|<span class="[^"]*" aria-hidden="true">/);
    // Un solo día con tabindex=0 en la grilla (el ancla), el resto -1.
    const grid = html.slice(html.indexOf("data-month-grid"));
    const days = grid.match(/<button[^>]*data-day-key="[^"]+"[^>]*>/g) ?? [];
    expect(days).toHaveLength(42);
    expect(days.filter((b) => b.includes('tabindex="0"'))).toHaveLength(1);
    expect(cellHtml(html, ANCHOR)).toContain('tabindex="0"');
  });

  it("[CF5-MES40d] densidad compacta = 2 líneas; un solo visible = sin badge; ausentes ocultos fuera de la lista y del «+N»", () => {
    const compact = cellHtml(view({ density: "compact" }), "2026-11-03");
    expect(compact.match(/data-month-turno=""/g)).toHaveLength(2);
    expect(compact).toContain('data-month-more="10"');
    // Dos visibles: badge de 14 px (el CSS lo muestra solo ≥ 1280).
    expect(cellHtml(view(), "2026-11-03")).toContain('data-initials="LP"');
    const one = cellHtml(view({ selectedPractitionerIds: ["p1"], initial: summary({ t: turnos(["p1"]) }) }), "2026-11-03");
    expect(one).not.toContain("data-initials=");
    expect(one).toContain('data-month-count="5"');
    const hidden = cellHtml(view({ hideNoShow: true, initial: summary({ t: turnos([], false) }) }), "2026-11-03");
    expect(hidden).not.toContain("Juan P.");
    expect(hidden).toContain('data-month-count="9"');
    expect(hidden).toContain('data-month-more="7"');
  });

  it("[CF5-MES40e] interino de otra selección: atenuado (`data-stale`) y sin nadie que el filtro saca", () => {
    const stale = cellHtml(view({ selectedPractitionerIds: ["p2"] }), "2026-11-03");
    expect(stale).toContain("data-stale");
    expect(stale).not.toContain("Martina G.");
    expect(stale).toContain("Juan P.");
  });

  it("[CF5-MES40f] desktop: clic → onPickDay(día); flechas con monthGridFocusMove (saltean columnas ocultas)", () => {
    const s = summary({ t: turnos() });
    const ctx = {
      monthKey: R.monthKey,
      todayKey: TODAY,
      selectedIds: [] as string[],
      practitioners: PRACS,
      hideNoShow: false,
      showSaturday: false,
      showSunday: false,
      perCell: 3,
    };
    const picked: string[] = [];
    const tree = MonthGrid({ model: monthTurnosGridModel(s, ctx), monthKey: R.monthKey, onPickDay: (k) => picked.push(k), mode: "turnos", focusKey: "2026-11-06" });
    const days = collect(tree, (el) => el.type === "button" && !!el.props["data-day-key"]);
    expect(days).toHaveLength(30);
    days.find((b) => b.props["data-day-key"] === "2026-11-03")?.props.onClick && (days.find((b) => b.props["data-day-key"] === "2026-11-03")!.props.onClick as () => void)();
    expect(picked).toEqual(["2026-11-03"]);
    // El componente mueve el foco con `monthGridFocusMove` sobre las filas VISIBLES y hace focus() en ese botón.
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/monthGridFocusMove\(view\.model\.weeks, from, e\.key\)/);
    expect(code).toMatch(/querySelector<HTMLButtonElement>\(`\[data-day-key="\$\{next\}"\]`\)\?\.focus\(\)/);
  });
});

describe("[CF5-MES41] celda «Carga», leyenda y columna semanal", () => {
  const cargaHtml = (over: Partial<MonthViewProps> = {}) => view({ initialMode: "carga", initial: summary({ m: carga() }), ...over });

  it("[CF5-MES41a] «62 %» escrito, nivel por quintil fijo, «▲ 2» y aria con horas", () => {
    const html = cargaHtml();
    const tue10 = cellHtml(html, "2026-11-10");
    expect(tue10).toContain('data-load-level="4"');
    expect(tue10).toContain(">62 %</span>");
    expect(tue10).toContain('data-month-count="5"');
    expect(tue10).toContain(
      'aria-label="Martes 10 de noviembre: 62 % ocupado (3 h 6 min de 5 h), 5 turnos. Ver el día"'
    );
    const wed11 = cellHtml(html, "2026-11-11");
    expect(wed11).toContain('data-load-level="5"');
    expect(wed11).toContain(">100 %</span>");
    expect(wed11).toContain(">▲ 2</span>");
  });

  it("[CF5-MES41b] bloqueado y sin atención: sin %, con su estado (como hoy)", () => {
    const html = cargaHtml();
    const tue3 = cellHtml(html, "2026-11-03");
    expect(tue3).not.toContain("data-load-level");
    expect(tue3).not.toContain("data-month-pct");
    expect(tue3).toContain(">Bloqueado<");
    expect(tue3).toContain('aria-label="Martes 3 de noviembre: bloqueado: Vacaciones, 12 turnos. Ver el día"');
    const sun = cellHtml(html, "2026-11-08");
    expect(sun).not.toContain("data-month-pct");
    expect(sun).toContain(">Sin atención<");
  });

  it("[CF5-MES41c] leyenda en texto y total del mes", () => {
    const html = cargaHtml();
    expect(html).toContain('aria-label="Referencias de la carga"');
    for (const t of ["0 %", "1-20 %", "21-40 %", "41-60 %", "61-80 %", "81-100 %", "Bloqueado", "Sin atención"]) {
      expect(html).toMatch(new RegExp(`aria-hidden="true"></span>${t}</li>`));
    }
    // 426 / 540 min del mes = 78,9 % → «79 %».
    expect(html).toContain(">Noviembre: 79 % ocupado</p>");
    // En Turnos no hay leyenda.
    expect(view()).not.toContain("Referencias de la carga");
  });

  it("[CF5-MES41d] columna semanal «sem 46» / «62 % ocupado» con la frase completa para el lector", () => {
    const html = cargaHtml();
    expect(html).toContain('data-month-week="46"');
    expect(html).toContain(">sem 46</span>");
    expect(html).toContain(">79 % ocupado</span>");
    expect(html).toContain('<span class="k-sr-only">Semana 46, del 9 al 15 de noviembre: 79 % ocupado (7 h 6 min de 9 h)</span>');
    // Una por fila (6 semanas) y la clase de la columna lateral, sin variable CSS nueva.
    expect(html.match(/data-month-week="/g)).toHaveLength(6 + 6); // grilla + lista semanal del panel
    const code = src("components/agenda/views/month-view.tsx");
    expect([...code.matchAll(/\["(--[a-z-]+)" as string\]/g)].map((m) => m[1])).toEqual(["--month-cols", "--month-cols"]);
    expect(src("components/agenda/views/month-view.module.css")).toMatch(
      /\.withWeekSide \.head,\s*\.withWeekSide \.week \{\s*grid-template-columns: repeat\(var\(--month-cols, 7\), minmax\(0, 1fr\)\) 76px;/
    );
  });

  it("[CF5-MES41e] sin `m` todavía: la base (cantidad + candado) y la grilla `aria-busy`", () => {
    const html = view({ initialMode: "carga", initial: summary() });
    expect(html).toContain('aria-busy="true" data-month-grid');
    expect(cellHtml(html, "2026-11-10")).toContain('data-month-count="5"');
    expect(html).not.toContain("data-month-pct");
  });

  it("[CF5-MES41f] contraste AA del texto sobre los 5 niveles en las 5 paletas", () => {
    const css = src("app/globals.css");
    const mod = src("components/agenda/views/month-view.module.css");
    const block = (sel: string) => {
      const at = css.indexOf(sel);
      return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
    };
    const tok = (b: string, name: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(b)?.[1] ?? null;
    const root = block(":root {");
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const navy900 = tok(root, "--navy-900")!;
    const rows: string[] = [];
    for (const palette of [null, "mint", "coral", "violet", "tmp"]) {
      const b = palette ? block(`[data-palette="${palette}"] {`) : root;
      for (let n = 1; n <= 5; n++) {
        const pal = palette ? `:global\\(\\[data-palette="${palette}"\\]\\) ` : "^$";
        const bgOverride = new RegExp(`${pal}\\.cell\\.l${n},[^{]*\\{\\s*background-color: (#[0-9a-f]{6})`, "im").exec(mod)?.[1];
        const whiteText = palette ? new RegExp(`${pal}\\.cell\\.l${n} \\.num`).test(mod) : false;
        const bg = bgOverride ?? tok(b, `--sky-${n}00`) ?? tok(root, `--sky-${n}00`)!;
        const fg = whiteText ? "#ffffff" : navy900;
        const c = contrast(bg, fg);
        rows.push(`${palette ?? "base"} l${n} ${bg}/${fg} ${c.toFixed(2)}`);
        expect(c, rows.join("\n")).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("[CF5-MES42] CSS mobile (<768) y movimiento reducido", () => {
  const css = src("components/agenda/views/month-view.module.css");
  const mobile = css.slice(css.indexOf("@media (max-width: 767px)"), css.indexOf("@media (prefers-reduced-motion"));

  it("[CF5-MES42a] se ocultan líneas, cantidad de arriba y columna lateral; se ven puntos y panel; 44 px", () => {
    expect(mobile).toMatch(/\.lines,\s*\.countTop,\s*\.loadCount,\s*\.over,\s*\.weekSide,\s*\.weekSideHead \{\s*display: none;/);
    expect(mobile).toMatch(/\.dots \{\s*display: inline-flex;/);
    expect(mobile).toMatch(/\.panel \{\s*display: block;/);
    expect(mobile).toMatch(/\.cell \{[^}]*min-height: 44px;/);
    // La columna lateral sale también del template: 7 columnas sin scroll horizontal a 360/390.
    expect(mobile).toMatch(/\.withWeekSide \.head,\s*\.withWeekSide \.week \{\s*grid-template-columns: repeat\(var\(--month-cols, 7\), minmax\(0, 1fr\)\);/);
    // Las filas del panel: blanco táctil de 44 px.
    expect(css).toMatch(/\.panelRow \{[^}]*min-height: 44px;/);
    // En desktop el panel y los puntos no se ven; el badge de la línea solo ≥ 1280.
    const desktop = css.slice(0, css.indexOf("@media (max-width: 767px)"));
    expect(desktop).toMatch(/\.panel \{\s*display: none;/);
    expect(desktop).toMatch(/\.dots \{\s*display: none;/);
    expect(desktop).toMatch(/@media \(min-width: 1280px\) \{\s*\.lineBadge \{\s*display: inline-flex;/);
  });

  it("[CF5-MES42b] nada nuevo se anima: las únicas transiciones son las de `.cell` y se apagan con reduced motion", () => {
    const transitions = css.match(/transition:[^;]+;/g) ?? [];
    expect(transitions).toEqual(["transition: background-color 120ms ease, border-color 120ms ease;", "transition: none;"]);
    expect(css).not.toMatch(/@keyframes|animation:/);
  });

  it("[CF5-MES42c] el layout lo resuelve el CSS: el server pinta desktop (matchMedia solo cambia comportamiento y aria)", () => {
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/useSyncExternalStore\(subscribeMobile, mobileSnapshot, desktopSnapshot\)/);
    expect(code).toMatch(/const desktopSnapshot = \(\) => false;/);
    expect(code).toMatch(/const MOBILE_QUERY = "\(max-width: 767px\)";/);
    // Sin aria-pressed en desktop (la celda navega, no es un toggle).
    expect(view()).not.toContain("aria-pressed");
  });
});

describe("[CF5-MES43] panel del día (mobile)", () => {
  const panelProps = {
    mode: "turnos" as const,
    dayKey: "2026-11-03",
    dayLabel: "Martes 3 de noviembre",
    count: 12,
    load: null,
    weeks: [],
    active: false,
    locationId: null,
    pros: [] as string[],
    hideNoShow: false,
    practitioners: PRACS,
    refreshKey: 0,
    loadList: getAgendaMonthDayList,
    onPickDay: () => {},
  };

  it("[CF5-MES43a] celdas con `aria-pressed` en mobile; tocar elige (lo decide MonthView, no navega)", () => {
    const s = summary({ t: turnos() });
    const model = monthGridModel(s, { monthKey: R.monthKey, todayKey: TODAY, selectedIds: [], practitioners: PRACS, hideNoShow: false, showSaturday: true, showSunday: true });
    const html = renderToStaticMarkup(
      <MonthGrid model={model} monthKey={R.monthKey} onPickDay={() => {}} mode="turnos" mobile selectedKey="2026-11-04" />
    );
    expect(cellHtml(html, "2026-11-04")).toContain('aria-pressed="true"');
    expect(cellHtml(html, "2026-11-05")).toContain('aria-pressed="false"');
    // En mobile el aria no promete «Ver el día» (eso es el botón del panel).
    expect(cellHtml(html, "2026-11-04")).not.toContain("Ver el día");
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/if \(mobile\) \{\s*setPicked\(k\);\s*setFocused\(k\);\s*\} else props\.onPickDay\(k\);/);
  });

  it("[CF5-MES43b] región aria-live; al instante los 3 del resumen y después la lista completa (solo en mobile)", () => {
    const t = monthTurnosGridModel(summary({ t: turnos() }), {
      monthKey: R.monthKey,
      todayKey: TODAY,
      selectedIds: [],
      practitioners: PRACS,
      hideNoShow: false,
      showSaturday: true,
      showSunday: true,
      perCell: 3,
    });
    const cell = t.weeks.flat().find((c) => c.key === "2026-11-03")!;
    const html = renderToStaticMarkup(<MonthDayPanel {...panelProps} turnos={cell.turnos} />);
    // ZM-1: la sección ya no es `aria-live`; lo vivo es una sola línea de estado.
    expect(html).toContain('aria-label="Día elegido" data-month-day-panel="2026-11-03"');
    expect(html.match(/aria-live=/g)).toHaveLength(1);
    expect(html).toContain('<p class="k-sr-only" aria-live="polite" data-month-day-status="true">Martes 3 de noviembre: 12 turnos</p>');
    expect(html).toContain(">Martes 3 de noviembre</h2>");
    expect(html).toContain("data-month-day-preview");
    expect(html.match(/<li class="[^"]*"><span[^>]*>\d\d:\d\d</g)).toHaveLength(3);
    expect(html).toContain("Cargando la lista");
    // La lista se pide en un effect y solo con `active` (mobile): en desktop no hay pedido.
    expect(getAgendaMonthDayList).not.toHaveBeenCalled();
    const code = src("components/agenda/views/month-day-panel.tsx");
    expect(code).toMatch(/if \(!active \|\| mode !== "turnos"\) return;/);
    expect(code).toMatch(/\.current\(\{ dayKey, locationId, pros: \[\.\.\.pros\], noShow: !hideNoShow \}\)/);
    expect(src("components/agenda/views/month-view.tsx")).toMatch(/loadList=\{getAgendaMonthDayList\}/);
  });

  it("[CF5-MES43c] fila → onPickDay(día, { open: id }); «Ver el día» → onPickDay(día)", () => {
    const rows = monthDayRows(
      [
        [630, "Martina G.", 0, 0, "b1"],
        [660, "Juan P.", 1, MONTH_TURNO_NO_SHOW | MONTH_TURNO_OVERBOOKED, "b2"],
        [690, "Sin asignar", 5, MONTH_TURNO_PENDING, "b3"],
      ],
      ["p1", "p2"],
      PRACS,
      false
    );
    expect(rows.map((r) => [r.time, r.name, r.initials, r.tags])).toEqual([
      ["10:30", "Martina G.", "LP", []],
      ["11:00", "Juan P.", "MG", ["Ausente", "Sobreturno"]],
      ["11:30", "Sin asignar", null, ["Pendiente"]],
    ]);
    // Ausentes ocultos: fuera.
    expect(monthDayRows([[660, "Juan P.", 1, MONTH_TURNO_NO_SHOW, "b2"]], ["p1", "p2"], PRACS, true)).toEqual([]);

    const calls: unknown[][] = [];
    const pick = (...a: unknown[]) => calls.push(a);
    const list = MonthDayListRows({ dayKey: "2026-11-03", rows, onPickDay: pick });
    const buttons = collect(list, (el) => el.type === "button");
    expect(buttons).toHaveLength(3);
    expect(buttons[1].props["aria-label"]).toBe("11:00 Juan P. (Martín Gómez, ausente, sobreturno). Abrir el turno");
    (buttons[1].props.onClick as () => void)();
    const head = MonthDayPanelHead({ dayKey: "2026-11-03", dayLabel: "Martes 3 de noviembre", onPickDay: pick });
    const ver = collect(head, (el) => el.type === "button");
    expect(ver).toHaveLength(1);
    (ver[0].props.onClick as () => void)();
    expect(calls).toEqual([["2026-11-03", { open: "b2" }], ["2026-11-03"]]);
    // Filas de 44 px como botones; el estado en texto.
    const html = renderToStaticMarkup(<MonthDayListRows dayKey="2026-11-03" rows={rows} onPickDay={pick} />);
    expect(html).toContain('data-booking-id="b2"');
    expect(html).toContain(">Ausente</span>");
  });

  it("[CF5-MES43d] Carga: % y horas del día por profesional, y la lista por semana", () => {
    const html = renderToStaticMarkup(
      <MonthDayPanel
        {...panelProps}
        mode="carga"
        turnos={null}
        count={5}
        load={{
          avail: 540,
          busy: 330,
          over: 0,
          pctLabel: "61 %",
          level: 4,
          state: "load",
          overLabel: null,
          perPractitioner: [
            { ...PRACS[0], avail: 300, busy: 186, over: 0, pctLabel: "62 %" },
            { ...PRACS[1], avail: 240, busy: 144, over: 0, pctLabel: "60 %" },
          ],
          ariaLabel: "",
        }}
        weeks={[
          { week: 46, avail: 540, busy: 330, pctLabel: "61 %", shortLabel: "sem 46", label: "61 % ocupado", ariaLabel: "Semana 46, del 9 al 15 de noviembre: 61 % ocupado (5 h 30 min de 9 h)" },
        ]}
      />
    );
    expect(html).toContain("<strong>61 % ocupado</strong> · 5 h 30 min de 9 h · 5 turnos");
    expect(html).toContain(">Laura Pérez</span><span>62 % · 3 h 6 min de 5 h</span>");
    expect(html).toContain('aria-label="Carga por semana"');
    expect(html).toContain('<span class="k-sr-only">Semana 46, del 9 al 15 de noviembre: 61 % ocupado (5 h 30 min de 9 h)</span>');
  });
});

describe("[CF5-MES44] pedidos: uno por modo, cache, debounce, realtime del modo activo", () => {
  it("[CF5-MES44a] el pedido de cada modo: Turnos con la selección ordenada y los ausentes; Carga sin selección", () => {
    expect(monthQueryFor(WANT({ pros: ["p2", "p1", "p2"], ns: false }))).toEqual({
      from: R.from,
      to: R.to,
      locationId: null,
      include: "turnos",
      pros: ["p1", "p2"],
      noShow: false,
    });
    expect(monthQueryFor(WANT({ pros: ["p2"] }), "carga")).toEqual({ from: R.from, to: R.to, locationId: null, include: "carga" });
  });

  it("[CF5-MES44b] sin base → ya; Turnos interino (chips/ausentes) → debounce de 250 ms; exacto → nada", () => {
    expect(monthFetchPlan(null, WANT())).toEqual({ query: monthQueryFor(WANT()), delayMs: 0 });
    const initial = summary({ t: turnos() });
    expect(monthFetchPlan(pickMonthData([initial], WANT()), WANT())).toBeNull();
    const chips = WANT({ pros: ["p2"] });
    const interim = pickMonthData([initial], chips);
    expect(interim?.stale).toBe(true);
    expect(monthFetchPlan(interim, chips)).toEqual({ query: monthQueryFor(chips), delayMs: MONTH_REFETCH_DEBOUNCE_MS });
    expect(MONTH_REFETCH_DEBOUNCE_MS).toBe(250);
    // Primer cambio a Carga: un pedido, ya.
    const toCarga = WANT({ mode: "carga" });
    expect(monthFetchPlan(pickMonthData([initial], toCarga), toCarga)).toEqual({ query: monthQueryFor(toCarga), delayMs: 0 });
  });

  it("[CF5-MES44c] Carga no re-pide por chips ni ausentes (se agrega en el cliente)", () => {
    const withM = summary({ m: carga() });
    for (const w of [WANT({ mode: "carga" }), WANT({ mode: "carga", pros: ["p2"] }), WANT({ mode: "carga", ns: false })]) {
      expect(monthFetchPlan(pickMonthData([withM], w), w)).toBeNull();
    }
  });

  it("[CF5-MES44d] cache: volver al modo anterior es instantáneo; ≤ 3 respuestas por orden de pedido; otro `initial` la descarta", () => {
    const initial = summary({ t: turnos() });
    const withM = summary({ m: carga() });
    let c = monthCacheAdd(EMPTY_MONTH_CACHE, initial, 1, withM);
    c = { ...c, base: initial };
    const cands = monthCandidates(c, initial);
    expect(monthFetchPlan(pickMonthData(cands, WANT()), WANT())).toBeNull(); // Turnos del initial sigue
    expect(monthFetchPlan(pickMonthData(cands, WANT({ mode: "carga" })), WANT({ mode: "carga" }))).toBeNull();
    // Orden por seq (lo pedido después gana aunque llegue antes) y tope.
    const a = summary({ m: carga() });
    const b = summary();
    let d = monthCacheAdd(EMPTY_MONTH_CACHE, initial, 5, a);
    d = monthCacheAdd(d, initial, 3, b);
    expect(d.list.map((e) => e.seq)).toEqual([3, 5]);
    for (let i = 6; i < 10; i++) d = monthCacheAdd(d, initial, i, summary());
    expect(d.list).toHaveLength(MONTH_CACHE_MAX);
    expect(d.list.map((e) => e.seq)).toEqual([7, 8, 9]);
    // Un `router.refresh()` trae otro `initial`: lo pedido con el anterior no cuenta.
    const fresh = summary({ t: turnos() });
    expect(monthCandidates(d, fresh)).toEqual([fresh]);
  });

  it("[CF5-MES44e] realtime re-pide SOLO el modo activo y descarta los extras de los otros modos", () => {
    const initial = summary({ t: turnos() });
    let c = monthCacheAdd(EMPTY_MONTH_CACHE, initial, 1, summary({ m: carga() }));
    const live = summary({ t: turnos() });
    c = monthCacheAdd(c, initial, 2, live, { live: true });
    expect(c.list).toEqual([{ seq: 2, data: live }]);
    const cands = monthCandidates(c, initial);
    expect(cands[0]?.t).toBeUndefined();
    // La carga vieja quedó afuera: volver a Carga pide.
    expect(monthFetchPlan(pickMonthData(cands, WANT({ mode: "carga" })), WANT({ mode: "carga" }))).not.toBeNull();
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/createRefetchCoalescer\(\(\) => request\(monthQueryFor\(liveRef\.current\.want\), \{ live: true \}\)\)/);
    expect(code).toMatch(/messagesTouchRange\(batch, \{ fromKey: w\.from, toKey: w\.to \}\)\) coalescer\.request\(\)/);
    expect(code).toMatch(/onResync\(\(\) => \{\s*coalescer\.request\(\);\s*setPanelRefresh/);
    // La lista del día del panel se re-pide si el lote toca ese día.
    expect(code).toMatch(/messagesTouchRange\(batch, \{ fromKey: panelDay, toKey: panelDay \}\)\) setPanelRefresh/);
  });

  it("[CF5-MES44f] hover / foco del modo inactivo precarga, una vez por grilla y selección", () => {
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/<MonthModeToggle value=\{mode\} onChange=\{setMode\} onPrefetch=\{prefetch\} \/>/);
    expect(code).toMatch(/if \(prefetched\.current\.has\(k\)\) return;/);
  });
});

describe("[CF5-MES45] con el `initial` del modo guardado no se pide nada al montar", () => {
  it("[CF5-MES45a] Turnos y Carga exactos → sin plan; la grilla pinta lo del loader", () => {
    const t = summary({ t: turnos() });
    expect(monthFetchPlan(pickMonthData(monthCandidates(EMPTY_MONTH_CACHE, t), WANT()), WANT())).toBeNull();
    const m = summary({ m: carga() });
    const wantCarga = WANT({ mode: "carga" });
    expect(monthFetchPlan(pickMonthData(monthCandidates(EMPTY_MONTH_CACHE, m), wantCarga), wantCarga)).toBeNull();
    const html = view({ initial: t });
    expect(html).toContain("Martina G.");
    expect(html).not.toContain('aria-busy="true" data-month-grid');
    expect(getAgendaMonthSummary).not.toHaveBeenCalled();
    expect(updateAgendaViewPrefs).not.toHaveBeenCalled();
  });

  it("[CF5-MES45b] el efecto de pedido depende solo del plan (sin bucle si la respuesta no lo vuelve exacto)", () => {
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/const planKey = plan \? JSON\.stringify\(plan\) : null;/);
    expect(code).toMatch(/\}, \[planKey, request\]\);/);
  });
});

describe("[CF5-ZF5] correcciones del revisor del Mes (ZM-1, ZM-2, ZM-4, ZM-5, ZM-6)", () => {
  it("[CF5-ZF5-2] ZM-1: un aviso del canal (refreshKey 0 → 1) no cambia la identidad de la lista: queda la anterior", () => {
    // La identidad no depende de `refreshKey`: con la misma clave, `current` sigue siendo la lista ya cargada.
    const k = monthDayListKey("2026-11-03", null, ["p1", "p2"], false);
    expect(k).toBe("2026-11-03||p1,p2|1");
    const code = src("components/agenda/views/month-day-panel.tsx");
    expect(code).toMatch(/const listKey = monthDayListKey\(dayKey, locationId, pros, hideNoShow\);/);
    expect(code).toMatch(/\}, \[active, mode, listKey, refreshKey\]\);/);
    expect(code).not.toMatch(/\|\$\{refreshKey\}/);
    // Un re-pedido de la misma clave que falla no tapa la lista; otra clave (otro día) reemplaza siempre.
    const data = { key: k, data: { items: [[630, "Martina G.", 0, 0, "b1"]], p: ["p1"], more: 0 } } as unknown as Parameters<typeof monthDayListNext>[0];
    expect(monthDayListNext(data, { key: k, error: "x" })).toBe(data);
    const other = { key: "otro", error: "x" };
    expect(monthDayListNext(data, other)).toBe(other);
    const fresh = { ...data!, data: { items: [], p: [], more: 0 } } as unknown as Parameters<typeof monthDayListNext>[1];
    expect(monthDayListNext(data, fresh)).toBe(fresh);
    expect(monthDayPanelStatus("Hoy, martes 3 de noviembre", 1)).toBe("Hoy, martes 3 de noviembre: 1 turno");
    // En Carga también hay una sola región viva.
    const html = renderToStaticMarkup(
      <MonthDayPanel
        mode="carga"
        dayKey="2026-11-03"
        dayLabel="Martes 3 de noviembre"
        count={0}
        turnos={null}
        load={null}
        weeks={[]}
        active={false}
        locationId={null}
        pros={[]}
        hideNoShow={false}
        practitioners={PRACS}
        refreshKey={1}
        loadList={getAgendaMonthDayList}
        onPickDay={() => {}}
      />
    );
    expect(html.match(/aria-live=/g)).toHaveLength(1);
  });

  it("[CF5-ZF5-3] ZM-2: si falla el extra con base presente, sin `aria-busy`, aviso por modo y «Reintentar»", () => {
    const initial = summary({ t: turnos() });
    const toCarga = WANT({ mode: "carga" });
    const pick = pickMonthData([initial], toCarga);
    const plan = monthFetchPlan(pick, toCarga)!;
    // Viajando: busy. Falló ese mismo pedido: sin busy. Una falla de otro pedido (otro mes/selección) no cuenta.
    expect(monthGridBusy(pick, monthExtraFailed(null, plan))).toBe(true);
    expect(monthExtraFailed(JSON.stringify(plan.query), plan)).toBe(true);
    expect(monthGridBusy(pick, monthExtraFailed(JSON.stringify(plan.query), plan))).toBe(false);
    expect(monthExtraFailed(JSON.stringify(monthQueryFor(WANT({ mode: "carga", locationId: "s2" }))), plan)).toBe(false);
    expect(monthExtraFailed(JSON.stringify(plan.query), null)).toBe(false);

    let retried = 0;
    for (const [mode, copy] of [
      ["carga", "No pudimos cargar la carga del mes."],
      ["turnos", "No pudimos cargar los turnos del mes."],
    ] as const) {
      const el = MonthExtraFailure({ mode, onRetry: () => retried++ });
      const html = renderToStaticMarkup(el);
      expect(html).toContain('role="status"');
      expect(html).toContain(copy);
      expect(html).toContain("Reintentar");
      const btn = collect(el, (e) => typeof e.props.onClick === "function");
      (btn[0].props.onClick as () => void)();
    }
    expect(retried).toBe(2);

    const code = src("components/agenda/views/month-view.tsx");
    // Con base presente y fuera de un re-pedido en vivo, la falla se recuerda por el pedido.
    expect(code).toMatch(/else if \(!opts\.live\) setExtraFailure\(queryKey\);/);
    expect(code).toMatch(/const extraMissing = monthGridBusy\(pick, extraFailed\);/);
    expect(code).toMatch(/busy=\{extraMissing\}/);
  });

  it("[CF5-ZF5-4] ZM-4: «Pend.» y «▲» a la vista en las líneas de desktop y las etiquetas en el adelanto mobile", () => {
    const html = view({ initial: summary({ t: turnos() }) });
    const tue = cellHtml(html, "2026-11-03");
    expect(tue).toMatch(/data-month-flag="overbooked" title="Sobreturno">▲<\/span>/);
    const wed = cellHtml(html, "2026-11-04");
    expect(wed).toMatch(/data-month-flag="pending" title="Pendiente de pago">Pend\.<\/span>/);
    // Sin marca donde no corresponde.
    expect((wed.match(/data-month-flag=/g) ?? []).length).toBe(1);
    const css = src("components/agenda/views/month-view.module.css");
    expect(css).toMatch(/\.lineFlag \{\s*flex: none;\s*font-size: 10px;\s*font-weight: 700;\s*color: var\(--navy-700\);/);

    const t = monthTurnosGridModel(summary({ t: turnos() }), {
      monthKey: R.monthKey,
      todayKey: TODAY,
      selectedIds: [],
      practitioners: PRACS,
      hideNoShow: false,
      showSaturday: true,
      showSunday: true,
      perCell: 3,
    });
    const cell = t.weeks.flat().find((c) => c.key === "2026-11-03")!;
    const panel = renderToStaticMarkup(
      <MonthDayPanel
        mode="turnos"
        dayKey="2026-11-03"
        dayLabel="Martes 3 de noviembre"
        count={12}
        turnos={cell.turnos!}
        load={null}
        weeks={[]}
        active={false}
        locationId={null}
        pros={[]}
        hideNoShow={false}
        practitioners={PRACS}
        refreshKey={0}
        loadList={getAgendaMonthDayList}
        onPickDay={() => {}}
      />
    );
    const preview = panel.slice(panel.indexOf("data-month-day-preview"));
    expect(preview).toMatch(/Juan P\.<\/span>.*?>Ausente<\/span>/);
    expect(preview).toMatch(/Sin asignar<\/span>.*?>Sobreturno<\/span>/);
  });

  it("[CF5-ZF5-5] ZM-5: el toggle «Turnos | Carga» mide 44 px en mobile", () => {
    const css = src("components/agenda/views/month-view.module.css");
    const mobile = css.slice(css.indexOf("@media (max-width: 767px)"), css.indexOf("@media (prefers-reduced-motion"));
    expect(mobile).toMatch(/\.mode \{\s*min-height: 44px;\s*\}/);
  });

  it("[CF5-ZF5-6] ZM-6: un pedido en vivo vacía el registro de precargas (se puede volver a precargar)", () => {
    const code = src("components/agenda/views/month-view.tsx");
    expect(code).toMatch(/if \(opts\.live\) prefetched\.current\.clear\(\);\s*setCache\(\(c\) => monthCacheAdd\(c, base, my, data, opts\)\);/);
    // `prefetched` existe antes de `request` (lo usa adentro).
    expect(code.indexOf("const prefetched = useRef")).toBeLessThan(code.indexOf("const request = useCallback"));
  });
});

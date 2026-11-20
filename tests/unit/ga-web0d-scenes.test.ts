/**
 * [GA-WEB-0D-1..12] Contrato de la base de movimiento de la landing y de las escenas de producto (plan «GA» §5.2 y
 * §5.6; sesión WEB-0 D).
 *
 * Por qué existe: el mock de producto de la landing anterior se desincronizó sin que nadie lo notara (decía «Atendido»
 * donde la app dice «Hecho») y una animación de entrada mal puesta deja contenido invisible para quien no tiene JS o
 * pide menos movimiento. Acá se fija lo que no se puede romper:
 *  - una escena es un DIBUJO de servidor: sin `"use client"`, sin links, sin hex, raíz `aria-hidden` e `inert`;
 *  - sus rótulos salen de las constantes reales del producto;
 *  - el elenco ficticio cierra (los totales suman, nadie atiende dos turnos a la vez);
 *  - la isla es mínima, no usa `matchMedia` (ratchet de MB2) y nunca esconde lo que ya se veía;
 *  - todo estado oculto vive bajo `html[data-motion]` y dentro de `prefers-reduced-motion: no-preference`.
 *
 * Los imports prohibidos por C-F7 (framer, toast, modal, drawer…) los cubre `public-surface-imports.test.ts`, que ya
 * toma `components/marketing` y `components/scenes` como entradas: acá no se repite.
 *
 * La isla se EJECUTA (el símbolo real, `watchReveal`) contra un DOM mínimo falso, como el script de navegación de
 * LOAD-K: la capa unit no tiene navegador. El comportamiento en Chromium (parpadeo, scroll, hidratación) se verificó
 * aparte con Playwright; está en el informe de la sesión.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BOOKING_STATUS_LABEL } from "@/components/ui/status-tag";
import { PAYMENT_HOLD_LABEL } from "@/lib/agenda-filters";
import { NAV_ITEMS } from "@/lib/nav";
import { formatWallTime, minutesOfDayAR } from "@/lib/availability/day";
import {
  DEMO_BALANCE_CENTS,
  DEMO_BOOKINGS,
  DEMO_CASH_BY_METHOD,
  DEMO_CASH_COUNT,
  DEMO_CASH_ROWS,
  DEMO_CASH_TOTAL_CENTS,
  DEMO_DAY,
  DEMO_DEPOSIT_CENTS,
  DEMO_NOW,
  DEMO_PATIENTS,
  DEMO_PRACTITIONERS,
  DEMO_SERVICES,
  DEMO_WEEK,
  demoBookingsOn,
} from "@/lib/demo-data";
import { AgendaScene } from "@/components/scenes/agenda";
import { PageEnter } from "@/components/marketing/page-enter";
import { watchReveal } from "@/components/marketing/reveal";
import { play, rise, riseLine, rv } from "@/components/marketing/motion";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
/** Código sin comentarios: un comentario que explica por qué NO hay un hex puede nombrarlo. */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;

const SCENES_DIR = "components/scenes";
const sceneFiles = (ext: RegExp) =>
  existsSync(join(ROOT, SCENES_DIR))
    ? readdirSync(join(ROOT, SCENES_DIR))
        .filter((f) => ext.test(f))
        .map((f) => `${SCENES_DIR}/${f}`)
    : [];

/** Las hojas de esta sesión: movimiento de la landing, entrada de página y la escena de la agenda. */
const MOTION_CSS = [
  "components/marketing/motion.module.css",
  "components/marketing/page-enter.module.css",
  "components/scenes/agenda.module.css",
];

const html = (props: Parameters<typeof AgendaScene>[0] = {}) => renderToStaticMarkup(createElement(AgendaScene, props));
const tagsOf = (markup: string) => Array.from(markup.matchAll(/data-tone="[a-z-]+">(?:<svg[\s\S]*?<\/svg>)?([^<]+)</g), (m) => m[1]);

// ─── Escenas ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[GA-WEB-0D] escenas de producto: son un dibujo de servidor", () => {
  it("[GA-WEB-0D-1] ningún archivo de components/scenes es cliente, ni lleva links", () => {
    const files = sceneFiles(/\.tsx?$/);
    expect(files).toContain("components/scenes/agenda.tsx");
    for (const f of files) {
      const code = stripComments(read(f));
      expect(code, `${f}: "use client"`).not.toMatch(/^\s*["']use client["']/m);
      expect(code, `${f}: href`).not.toMatch(/\bhref=|<a[\s>]|from\s+["']next\/link["']/);
    }
  });

  it("[GA-WEB-0D-2] ninguna escena lleva un hex literal (ni en el TSX ni en su CSS): colores por token", () => {
    const files = sceneFiles(/\.(tsx?|css)$/);
    expect(files).toContain("components/scenes/agenda.module.css");
    for (const f of files) expect(stripComments(read(f)).match(HEX) ?? [], f).toEqual([]);
    // El elenco tampoco: los colores de servicio y de avatar viajan como token.
    expect(stripComments(read("lib/demo-data.ts")).match(HEX) ?? []).toEqual([]);
    // Y el HTML que sale tampoco (un hex podría llegar por un dato).
    expect(html().match(HEX) ?? []).toEqual([]);
  });

  it("[GA-WEB-0D-3] la agenda: raíz aria-hidden e inert, sin enlaces ni controles, y los rótulos son los del producto", () => {
    const m = html({ run: "off" });
    expect(m).toMatch(/^<div class="[^"]*" aria-hidden="true" inert="" data-scene="agenda" data-run="off">/);
    expect(m).not.toMatch(/<a[\s>]|href=|<button|<input|tabindex/i);

    // Todos los pills, uno por uno: o es un rótulo de `BOOKING_STATUS_LABEL`, o el de la reserva impaga, o el «En sala
    // N′» que arma `receptionCardBadge`. Si el producto renombra un estado, la escena cambia sola; si alguien escribe
    // un rótulo a mano, no está en la lista.
    const real = new Set<string>([...Object.values(BOOKING_STATUS_LABEL), PAYMENT_HOLD_LABEL.pendiente]);
    const tags = tagsOf(m);
    expect(tags.length).toBe(10);
    for (const t of tags) expect(real.has(t) || /^En sala \d+′$/.test(t), t).toBe(true);
    for (const s of ["COMPLETED", "CONFIRMED", "PENDING", "NO_SHOW"] as const) expect(tags).toContain(BOOKING_STATUS_LABEL[s]);
    expect(tags).toContain(PAYMENT_HOLD_LABEL.pendiente);
    // El caso que motivó el contrato: el mock viejo decía «Atendido».
    expect(m).not.toContain("Atendido");
    // Héctor Molina llegó 4 minutos antes del «ahora» de la demo: lo calcula la función real, no un literal.
    expect(tags).toContain("En sala 4′");

    // El fuente no escribe los rótulos: los importa.
    const src = stripComments(read("components/scenes/agenda.tsx"));
    expect(src).toMatch(/import \{ BOOKING_STATUS_LABEL \} from "@\/components\/ui\/status-tag"/);
    for (const label of Object.values(BOOKING_STATUS_LABEL)) expect(src, label).not.toContain(`"${label}"`);
    expect(src).not.toMatch(/En sala|Pendiente de pago/);

    // «Agenda» es el rótulo del nav; las pestañas de vista son copia de un archivo cliente y se comparan contra él.
    const nav = NAV_ITEMS.find((i) => i.href === "/agenda")!.label;
    expect(m).toContain(`>${nav}</b>`);
    const toolbar = read("components/agenda/agenda-toolbar.tsx");
    const segment = /SEGMENT_LABEL[^=]*=\s*\{([\s\S]*?)\}/.exec(toolbar)![1];
    const label = (key: string) => new RegExp(`${key}:\\s*"([^"]+)"`).exec(segment)![1];
    const tabs = Array.from(m.matchAll(/<span(?: data-on="")?>([^<]+)<\/span>/g), (x) => x[1]).slice(0, 4);
    expect(tabs).toEqual([label("day"), label("week"), label("month"), label("list")]);
  });

  it("[GA-WEB-0D-4] la agenda dibuja el jueves de la demo: 13 turnos en 3 columnas, la hora de «ahora» y el orden de llenado", () => {
    const m = html();
    expect((m.match(/data-status="/g) ?? []).length).toBe(13);
    expect((m.match(/data-col="\d"/g) ?? []).length).toBe(6); // encabezado + columna por profesional
    for (const p of DEMO_PRACTITIONERS) expect(m).toContain(p.name);
    for (const b of demoBookingsOn(DEMO_DAY)) expect(m).toContain(b.patientName);
    expect(m).toContain(`>${formatWallTime(minutesOfDayAR(DEMO_NOW))}</span>`);
    expect(m).toContain(">Jue 19 nov<");
    // Cada turno cae 45 ms después del anterior, en el orden del elenco: 13 retardos distintos y crecientes.
    const delays = Array.from(m.matchAll(/animation-delay:(\d+)ms/g), (x) => Number(x[1]));
    expect(delays.sort((a, b) => a - b)).toEqual(Array.from({ length: 13 }, (_, i) => 750 + i * 45));
    // `view` se deja mirar por la isla; `load` y `off`, no (no esperan a nadie).
    expect(html({ run: "view" })).toContain('data-play=""');
    expect(html({ run: "load" })).not.toContain("data-play");
    expect(html({ run: "off" })).not.toContain("data-play");
  });
});

// ─── Elenco ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[GA-WEB-0D] lib/demo-data: el elenco cierra", () => {
  it("[GA-WEB-0D-5] turnos: ids únicos y existentes, 11 hechos / 9 confirmados / 4 pendientes / 1 ausente, sin superposición", () => {
    const ids = <T extends { id: string }>(xs: readonly T[]) => xs.map((x) => x.id);
    for (const list of [ids(DEMO_PATIENTS), ids(DEMO_PRACTITIONERS), ids(DEMO_SERVICES), ids(DEMO_BOOKINGS)])
      expect(new Set(list).size).toBe(list.length);
    for (const b of DEMO_BOOKINGS) {
      expect(ids(DEMO_PATIENTS)).toContain(b.patientId);
      expect(ids(DEMO_PRACTITIONERS)).toContain(b.practitionerId);
      const svc = DEMO_SERVICES.find((s) => s.id === b.serviceId)!;
      expect(b.serviceName).toBe(svc.name);
      expect(b.copagoCents).toBe(svc.priceCents);
    }
    const count = (s: string) => DEMO_BOOKINGS.filter((b) => b.status === s).length;
    expect([count("COMPLETED"), count("CONFIRMED"), count("PENDING"), count("NO_SHOW"), DEMO_BOOKINGS.length]).toEqual([11, 9, 4, 1, 25]);
    expect(DEMO_WEEK.map((d) => demoBookingsOn(d).length)).toEqual([3, 2, 2, 13, 5]);
    // Nadie atiende dos turnos a la vez, y el jueves entra en la ventana que dibuja la escena (08:00 a 13:00).
    for (const p of DEMO_PRACTITIONERS) {
      const own = DEMO_BOOKINGS.filter((b) => b.practitionerId === p.id).sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
      for (let i = 1; i < own.length; i++)
        expect(own[i].scheduledFor.getTime(), `${p.name}: ${own[i].id}`).toBeGreaterThanOrEqual(own[i - 1].scheduledFor.getTime() + own[i - 1].durationMin * 60_000);
    }
    for (const b of demoBookingsOn(DEMO_DAY)) {
      const start = minutesOfDayAR(b.scheduledFor);
      expect(start).toBeGreaterThanOrEqual(8 * 60);
      expect(start + b.durationMin).toBeLessThanOrEqual(13 * 60);
    }
  });

  it("[GA-WEB-0D-6] plata: enteros en centavos, la caja suma y lo que uno destina lo recibe otro", () => {
    const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
    const cents = [
      ...DEMO_SERVICES.map((s) => s.priceCents),
      ...DEMO_CASH_ROWS.flatMap((r) => [r.grossCents, r.givenCents, r.receivedCents, r.netCents]),
      ...DEMO_CASH_BY_METHOD.map((m) => m.cents),
      DEMO_CASH_TOTAL_CENTS,
      DEMO_DEPOSIT_CENTS,
      DEMO_BALANCE_CENTS,
    ];
    for (const c of cents) expect(Number.isInteger(c) && c % 100 === 0, String(c)).toBe(true);
    expect(sum(DEMO_CASH_ROWS.map((r) => r.grossCents))).toBe(DEMO_CASH_TOTAL_CENTS);
    expect(sum(DEMO_CASH_ROWS.map((r) => r.netCents))).toBe(DEMO_CASH_TOTAL_CENTS);
    expect(sum(DEMO_CASH_ROWS.map((r) => r.givenCents))).toBe(sum(DEMO_CASH_ROWS.map((r) => r.receivedCents)));
    for (const r of DEMO_CASH_ROWS) {
      expect(r.netCents).toBe(r.grossCents - r.givenCents + r.receivedCents);
      expect(sum(r.givenTo.map((g) => g.cents))).toBe(r.givenCents);
    }
    expect(sum(DEMO_CASH_BY_METHOD.map((m) => m.cents))).toBe(DEMO_CASH_TOTAL_CENTS);
    expect(sum(DEMO_CASH_BY_METHOD.map((m) => m.count))).toBe(DEMO_CASH_COUNT);
    // Seña + resto = el precio de la «Primera consulta» (la historia del turnero y del cobro).
    expect(DEMO_DEPOSIT_CENTS + DEMO_BALANCE_CENTS).toBe(DEMO_SERVICES.find((s) => s.id === "demo-sv-primera")!.priceCents);
  });

  it("[GA-WEB-0D-7] las fechas son instantes fijos en hora de Argentina (no dependen del huso del host)", () => {
    expect(DEMO_NOW.toISOString()).toBe("2026-11-19T12:40:00.000Z");
    expect(demoBookingsOn(DEMO_DAY)[0].scheduledFor.toISOString()).toBe("2026-11-19T11:00:00.000Z");
    // Solo tipos del producto: el elenco no arrastra nada al bundle de quien lo importe.
    const values = Array.from(stripComments(read("lib/demo-data.ts")).matchAll(/^import (?!type)[^;]*from "([^"]+)"/gm), (m) => m[1]);
    expect(values).toEqual(["@/lib/datetime-ar"]);
  });
});

// ─── Isla ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type FakeEl = { attrs: Map<string, string>; rect: { top: number; bottom: number }; setAttribute(k: string, v: string): void; hasAttribute(k: string): boolean };
const el = (top: number, bottom: number): FakeEl => {
  const attrs = new Map<string, string>();
  return { attrs, rect: { top, bottom }, setAttribute: (k, v) => void attrs.set(k, v), hasAttribute: (k) => attrs.has(k) };
};

/** DOM mínimo: lo que `watchReveal` usa y nada más. Si empieza a usar otra API, el falso tira y el test lo dice. */
function fakeDom(targets: FakeEl[], opts: { motion?: boolean; observer?: boolean } = {}) {
  const root = el(0, 0);
  if (opts.motion) root.setAttribute("data-motion", "");
  const observed = new Set<FakeEl>();
  let callback: (entries: unknown[]) => void = () => {};
  let options: unknown;
  let disconnected = false;
  class FakeObserver {
    constructor(cb: (entries: unknown[]) => void, o: unknown) {
      callback = cb;
      options = o;
    }
    observe(t: FakeEl) {
      observed.add(t);
    }
    unobserve(t: FakeEl) {
      observed.delete(t);
    }
    disconnect() {
      disconnected = true;
    }
  }
  let selector = "";
  const win: Record<string, unknown> = { innerHeight: 800 };
  if (opts.observer !== false) win.IntersectionObserver = FakeObserver;
  vi.stubGlobal("window", win);
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("document", {
    documentElement: root,
    querySelectorAll: (s: string) => {
      selector = s;
      return targets.filter((t) => !t.hasAttribute("data-inview"));
    },
  });
  return {
    root,
    observed,
    selector: () => selector,
    options: () => options,
    disconnected: () => disconnected,
    /** El navegador avisa: una entrada por pieza observada, con su rectángulo y si cruza la franja. */
    notify: (intersecting: FakeEl[]) =>
      callback([...observed].map((t) => ({ target: t, boundingClientRect: t.rect, isIntersecting: intersecting.includes(t) }))),
  };
}

describe("[GA-WEB-0D] isla Reveal", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("[GA-WEB-0D-8] es mínima: sin matchMedia, solo react y next/navigation, y busca data-rv / data-play sin marcar", () => {
    const src = read("components/marketing/reveal.tsx");
    const code = stripComments(src);
    expect(src).toMatch(/^"use client";/);
    expect(code).not.toMatch(/matchMedia/);
    expect(Array.from(code.matchAll(/from "([^"]+)"/g), (m) => m[1]).sort()).toEqual(["next/navigation", "react"]);
    // Presupuesto: minificada pesa 0,73 kB (0,44 kB gzip, medido con esbuild el 19-nov; la entrada de página, 0,30 kB
    // gzip). El plan pide < 1 kB; el fuente sin comentarios ni espacios de más mide ~1 kB. Si esto crece, alguien le
    // sumó lógica a la isla: va en CSS o en otra isla diferida.
    // WEB-HOME-R (20-nov): +~130 caracteres por el `MutationObserver` que marca las piezas que React recrea después
    // del arranque (sin él quedaban ocultas para siempre: el título que «desapareció»). Tope nuevo: 1500.
    expect(code.replace(/\s+/g, " ").length).toBeLessThan(1500);
    // La entrada de página tampoco suma nada: react y su CSS.
    const enter = stripComments(read("components/marketing/page-enter.tsx"));
    expect(enter).not.toMatch(/matchMedia|next\/navigation|cookie/);
    expect(Array.from(enter.matchAll(/from "([^"]+)"/g), (m) => m[1]).sort()).toEqual(["./page-enter.module.css", "react"]);

    const dom = fakeDom([el(100, 200)]);
    watchReveal();
    expect(dom.selector()).toBe("[data-rv]:not([data-inview]),[data-play]:not([data-inview])");
    // La franja de abajo es el 12 % de la ventana (800 → 96 px)…
    expect(dom.options()).toEqual({ rootMargin: "0px 0px -96px 0px" });
  });

  it("[GA-WEBZ-VIS-1] la franja de abajo tiene tope: en una ventana altísima (captura de página entera) no se traga el cierre", () => {
    // Con el 12 % a secas, en una ventana de 16.000 px (el alto de la home) la franja medía 1.920 y las últimas piezas
    // de la página (el cierre: título, párrafo y botones) nunca la cruzaban: quedaban ocultas con `data-motion`.
    const dom = fakeDom([el(100, 200)]);
    (window as unknown as { innerHeight: number }).innerHeight = 16000;
    watchReveal();
    expect(dom.options()).toEqual({ rootMargin: "0px 0px -110px 0px" });
  });

  it("[GA-WEB-0D-9] carga desde afuera: lo que ya se veía queda data-inview=\"0\" ANTES de data-motion; lo de abajo entra después con \"\"", () => {
    const above = el(100, 300); // a la vista
    const strip = el(760, 790); // a la vista, pero en el 12 % de abajo: el observador dice que NO cruza
    const below = el(1500, 1700);
    const dom = fakeDom([above, strip, below]);
    const stop = watchReveal();
    // Nada se toca hasta el primer aviso: ni el atributo global ni las piezas.
    expect(dom.root.hasAttribute("data-motion")).toBe(false);
    expect(dom.observed.size).toBe(3);

    dom.notify([above]);
    expect(above.attrs.get("data-inview")).toBe("0");
    // El caso fino: está en pantalla aunque el observador no lo dé por cruzado. Si quedara sin marcar, al poner
    // `data-motion` se apagaría delante del visitante.
    expect(strip.attrs.get("data-inview")).toBe("0");
    expect(below.hasAttribute("data-inview")).toBe(false);
    expect(dom.root.attrs.get("data-motion")).toBe("");
    expect([...dom.observed]).toEqual([below]); // las marcadas se dejan de mirar: una sola vez

    dom.notify([]); // scroll sin que cruce
    expect(below.hasAttribute("data-inview")).toBe(false);
    dom.notify([below]);
    expect(below.attrs.get("data-inview")).toBe("");
    expect(dom.observed.size).toBe(0);

    stop!();
    expect(dom.disconnected()).toBe(true);
  });

  it("[GA-WEB-0D-10] navegación interna (data-motion ya puesto): también lo de la primera pantalla entra con \"\"; sin observador no se esconde nada", () => {
    const first = el(100, 300);
    const below = el(1500, 1700);
    const dom = fakeDom([first, below], { motion: true });
    watchReveal();
    dom.notify([first]);
    expect(first.attrs.get("data-inview")).toBe("");
    expect(below.hasAttribute("data-inview")).toBe(false);
    vi.unstubAllGlobals();

    const old = fakeDom([el(100, 300)], { observer: false });
    expect(watchReveal()).toBeUndefined();
    expect(old.root.hasAttribute("data-motion")).toBe(false);
    expect(old.observed.size).toBe(0);
  });
});

// ─── CSS de movimiento ──────────────────────────────────────────────────────────────────────────────────────────────

/** Parte una hoja en lo que está dentro de `@media (prefers-reduced-motion: no-preference)` y lo que queda afuera. */
function splitMotion(css: string): { inside: string; outside: string } {
  const src = stripComments(css);
  const open = "@media (prefers-reduced-motion: no-preference)";
  let inside = "";
  let outside = "";
  let at = 0;
  for (;;) {
    const i = src.indexOf(open, at);
    if (i < 0) break;
    outside += src.slice(at, i);
    let depth = 0;
    let j = src.indexOf("{", i);
    const start = j + 1;
    for (; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}" && --depth === 0) break;
    }
    inside += src.slice(start, j);
    at = j + 1;
  }
  return { inside, outside: outside + src.slice(at) };
}
const withoutKeyframes = (css: string) => css.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
const rules = (css: string) => Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), (m) => ({ selector: m[1].trim().replace(/\s+/g, " "), body: m[2] }));

describe("[GA-WEB-0D] movimiento: el estado base es el final", () => {
  it("[GA-WEB-0D-11] con movimiento reducido no hay animación ni transición: todas viven en prefers-reduced-motion: no-preference", () => {
    for (const f of MOTION_CSS) {
      const { inside, outside } = splitMotion(read(f));
      const base = withoutKeyframes(outside);
      expect(base, f).not.toMatch(/\b(animation|transition)(-[a-z-]+)?\s*:/);
      // Y afuera tampoco hay nada escondido ni corrido: lo que se ve sin movimiento es la pieza entera.
      expect(base, f).not.toMatch(/opacity\s*:\s*0(?![.\d])|translate[XY]?\(|scale[XY]?\(/);
      expect(inside, f).toMatch(/\b(animation|transition)\s*:/); // anti-falso-verde: el bloque existe y tiene algo
    }
    // Ninguna usa el atajo inverso (`reduce` + `animation: none`): con ese, una regla nueva olvidada quedaría animando.
    for (const f of MOTION_CSS) expect(stripComments(read(f)), f).not.toMatch(/prefers-reduced-motion:\s*reduce/);
  });

  it("[GA-WEB-0D-12] sin JS se ve todo: lo oculto exige html[data-motion] y el atributo que la isla observa", () => {
    // motion.module.css: toda regla que esconde o pone en pausa pide `html[data-motion]` + `[data-rv]` / `[data-play]`.
    // Una pieza con la clase pero sin el atributo (nadie la va a marcar) no puede quedar escondida para siempre.
    const motion = rules(withoutKeyframes(splitMotion(read("components/marketing/motion.module.css")).inside));
    const hiding = motion.filter((r) => /opacity\s*:\s*0|translateY\((?!0)|scale\(0\)|paused/.test(r.body));
    expect(hiding.length).toBeGreaterThanOrEqual(4); // pieza, renglón, punto y escena en pausa
    for (const r of hiding) {
      expect(r.selector, r.selector).toMatch(/^html\[data-motion\] /);
      expect(r.selector, r.selector).toMatch(/\[data-rv\]|\[data-play\]/);
    }
    // Lo que corre solo (`now`) es una animación con `backwards`: arranca oculta pero termina en el estado final.
    for (const r of motion.filter((x) => !x.selector.startsWith("html[data-motion]"))) {
      expect(r.selector, r.selector).toMatch(/\.now\b/);
      expect(r.body, r.selector).toMatch(/animation:/);
      expect(r.body, r.selector).not.toMatch(/paused|infinite/);
    }
    // Agenda: en pausa solo bajo `html[data-motion]`; `load` corre sola; lo que ya se veía (`="0"`) no anima.
    const agenda = rules(withoutKeyframes(splitMotion(read("components/scenes/agenda.module.css")).inside));
    for (const r of agenda.filter((x) => /paused/.test(x.body))) expect(r.selector).toMatch(/^html\[data-motion\] .*\[data-run="view"\]/);
    expect(agenda.some((r) => /\[data-run="load"\]/.test(r.selector) && !/html\[data-motion\]/.test(r.selector) && !/paused/.test(r.body))).toBe(true);
    expect(agenda.some((r) => /\[data-inview="0"\]/.test(r.selector) && /animation:\s*none/.test(r.body))).toBe(true);
    expect(agenda.some((r) => /\[data-inview=""\]/.test(r.selector) && /animation-play-state:\s*running/.test(r.body))).toBe(true);

    // Las props que arma `motion.ts` llevan clase y atributo juntos; `now` no lleva atributo (no espera a la isla).
    expect(rv()["data-rv"]).toBe("");
    expect(rise()["data-rv"]).toBe("");
    expect(play()["data-play"]).toBe("");
    for (const p of [rv({ now: true }), rise({ now: true }), play({ now: true })]) expect(Object.keys(p).some((k) => k.startsWith("data-"))).toBe(false);
    expect(rv({ i: 3 }).style).toEqual({ "--rv-i": 3 });
    expect(rv().style).toBeUndefined();
    expect(riseLine(2).style).toEqual({ "--rv-i": 2 });

    // Entrada de página: el HTML del servidor (= quien llega desde un buscador) sale SIN la clase que anima.
    const enterCss = splitMotion(read("components/marketing/page-enter.module.css")).inside;
    expect(enterCss).toMatch(/\.enter > :not\(\[data-page-enter\]\) > :not\(\[data-enter="off"\]\)\s*\{\s*animation:\s*enter 240ms var\(--e-salida\) backwards;/);
    expect(stripComments(read("components/marketing/page-enter.module.css"))).toMatch(/from\s*\{\s*opacity:\s*0;\s*transform:\s*translateY\(8px\);/);
    const ssr = renderToStaticMarkup(createElement(PageEnter, { as: "main", id: "main" } as Parameters<typeof PageEnter>[0], createElement("section", null, "x")));
    expect(ssr).toBe('<main id="main" data-page-enter=""><section>x</section></main>');

    // Lo que un CSS module no puede declarar vive en globals.css.
    const globals = read("app/globals.css");
    expect(globals).toMatch(/@property --p \{ syntax: "<number>"; inherits: true; initial-value: 1; \}/);
    expect(globals).toMatch(/--sc-u: 1px;/);
    for (const [token, value] of Object.entries({
      "--t-micro": "0.16s",
      "--t-ui": "0.32s",
      "--t-entrada": "0.7s",
      "--t-escena": "2.6s",
      "--t-marca": "2.1s",
      "--e-salida": "cubic-bezier(0.16, 1, 0.3, 1)",
      "--e-io": "cubic-bezier(0.76, 0, 0.24, 1)",
      "--e-calma": "cubic-bezier(0.4, 0, 0.2, 1)",
      "--e-trazo": "cubic-bezier(0.62, 0.03, 0.18, 1)",
      "--e-resorte": "cubic-bezier(0.3, 1.45, 0.45, 1)",
    }))
      expect(globals, token).toContain(`${token}: ${value};`);
  });
});

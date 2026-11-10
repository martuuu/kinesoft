import { describe, expect, it } from "vitest";
import {
  AUTOHIDE,
  AUTOHIDE_INITIAL,
  autohideStep,
  type AutohideState,
  type ScrollSample,
} from "@/lib/bottom-nav-autohide";
import { attachBottomNavAutohide, type AutohideEnv } from "@/components/layout/bottom-nav-autohide";

/**
 * [MB2-NAV] «Ocultar al scrollear» de la barra inferior (C-MB2-NAV, D-MB2-1 enmendada por E2/E4).
 *
 * 1. El reducer puro (`lib/bottom-nav-autohide.ts`): se oculta tras 24 px hacia abajo pasado y=56, vuelve con 8 px hacia
 *    arriba, cerca del tope o a 24 px del final; el scroll horizontal no cuenta; con reduced motion nunca se oculta.
 * 2. El controlador cliente (`components/layout/bottom-nav-autohide.ts`, cargado diferido): escucha `scroll` en
 *    captura sobre `document` (cubre scrollers internos), ignora diálogos/drawers abiertos, pone y saca
 *    `html[data-k-bnav-hidden]`, vuelve con foco DENTRO de la barra (no con cualquier focusin) y al desmontarse.
 *    Sin jsdom: un `document` falso con `EventTarget` de Node y elementos con `scrollTop/clientHeight/scrollHeight`.
 */

const VIEW = 700;
const PAGE = 4000;
/** Recorre una secuencia de posiciones de scroll (vertical) y devuelve el estado final. */
function run(ys: number[], o: { reducedMotion?: boolean; from?: AutohideState; scrollHeight?: number } = {}) {
  let s = o.from ?? AUTOHIDE_INITIAL;
  let prev = ys[0];
  for (const y of ys.slice(1)) {
    const sample: ScrollSample = { y, dy: y - prev, dx: 0, viewportHeight: VIEW, scrollHeight: o.scrollHeight ?? PAGE };
    s = autohideStep(s, sample, { reducedMotion: o.reducedMotion ?? false });
    prev = y;
  }
  return s;
}

describe("[MB2-NAV] reducer puro de autohide", () => {
  it("[MB2-NAV1] umbrales del contrato: 56 / 24 / 8 / 24", () => {
    expect(AUTOHIDE).toEqual({ topZone: 56, hideAfter: 24, showAfter: 8, endZone: 24 });
  });

  it("[MB2-NAV2] se oculta con 24 px acumulados hacia abajo pasado y=56 (23 no alcanza)", () => {
    expect(run([100, 123]).hidden).toBe(false);
    expect(run([100, 124]).hidden).toBe(true);
    // Acumula en pasos chicos (un scroll de dedo llega en muchos eventos de pocos px).
    expect(run([100, 106, 112, 118, 124]).hidden).toBe(true);
  });

  it("[MB2-NAV3] por encima de y=56 nunca se oculta, y llegar arriba la trae", () => {
    expect(run([0, 20, 40, 56]).hidden).toBe(false);
    expect(run([200, 300]).hidden).toBe(true);
    expect(run([300, 50], { from: { hidden: true, acc: 0 } }).hidden).toBe(false);
  });

  it("[MB2-NAV4] vuelve con 8 px hacia arriba (7 no alcanza) y un cambio de dirección reinicia la cuenta", () => {
    const hidden: AutohideState = { hidden: true, acc: 30 };
    expect(run([500, 493], { from: hidden }).hidden).toBe(true);
    expect(run([500, 492], { from: hidden }).hidden).toBe(false);
    // 20 abajo y 5 arriba: el acumulado de bajada no le resta a la subida (y viceversa).
    expect(run([500, 520, 515], { from: { hidden: false, acc: 0 } }).hidden).toBe(false);
    expect(run([500, 520, 515, 539]).hidden).toBe(true);
  });

  it("[MB2-NAV5] a 24 px del final vuelve (y no se oculta ahí aunque siga bajando)", () => {
    const end = PAGE - VIEW; // 3300 = el máximo scrollTop
    expect(run([3000, 3100], {}).hidden).toBe(true);
    expect(run([3000, 3100, end - 24])).toEqual({ hidden: false, acc: 0 });
    expect(run([end - 100, end - 30], {}).hidden).toBe(true);
    expect(run([end - 60, end - 10, end]).hidden).toBe(false);
  });

  it("[MB2-NAV6] el scroll horizontal (o casi) no cuenta: devuelve el MISMO estado", () => {
    const s: AutohideState = { hidden: false, acc: 10 };
    const sample = (dx: number, dy: number): ScrollSample => ({ y: 300 + dy, dy, dx, viewportHeight: VIEW, scrollHeight: PAGE });
    expect(autohideStep(s, sample(80, 0), { reducedMotion: false })).toBe(s);
    expect(autohideStep(s, sample(60, 30), { reducedMotion: false })).toBe(s);
    expect(autohideStep(s, sample(0, 0), { reducedMotion: false })).toBe(s);
    expect(autohideStep(s, sample(5, 30), { reducedMotion: false }).hidden).toBe(true);
  });

  it("[MB2-NAV7] con reduced motion nunca se oculta (y si estaba oculta, vuelve)", () => {
    expect(run([100, 400, 900], { reducedMotion: true }).hidden).toBe(false);
    expect(run([500, 600], { reducedMotion: true, from: { hidden: true, acc: 40 } })).toEqual({ hidden: false, acc: 0 });
  });
});

// ── Controlador con un DOM falso ────────────────────────────────────────────────────────────────────────────────────
class FakeRoot {
  attrs = new Map<string, string>();
  setAttribute(n: string, v: string) {
    this.attrs.set(n, v);
  }
  removeAttribute(n: string) {
    this.attrs.delete(n);
  }
  hasAttribute(n: string) {
    return this.attrs.has(n);
  }
}
type FakeScroller = {
  scrollTop: number;
  scrollLeft: number;
  clientHeight: number;
  scrollHeight: number;
  closest: (sel: string) => unknown;
};
function scroller(p: Partial<FakeScroller> & { overlay?: boolean } = {}): FakeScroller {
  return {
    scrollTop: 0,
    scrollLeft: 0,
    clientHeight: VIEW,
    scrollHeight: PAGE,
    closest: (sel: string) => (p.overlay && sel.includes('[role="dialog"]') ? {} : null),
    ...p,
  };
}

function setup(o: { reduced?: boolean } = {}) {
  const doc = new EventTarget() as EventTarget & { documentElement: FakeRoot; scrollingElement: FakeScroller };
  const root = new FakeRoot();
  const page = scroller();
  doc.documentElement = root;
  doc.scrollingElement = page;
  const nav = new EventTarget();
  let reduced = o.reduced ?? false;
  const env = {
    doc,
    win: { innerHeight: VIEW },
    nav,
    reducedMotion: () => reduced,
  } as unknown as AutohideEnv;
  const ctrl = attachBottomNavAutohide(env);
  /** Un evento `scroll` como lo ve la captura en `document` (el target es el scroller, o el document para la página). */
  const scrollTo = (y: number, el: FakeScroller = page, x = el.scrollLeft) => {
    el.scrollTop = y;
    el.scrollLeft = x;
    const ev = new Event("scroll");
    // `dispatchEvent` en el `document` falso con el target real: en el navegador, la captura en document recibe el
    // evento de cualquier scroller con `ev.target` = ese scroller (`scroll` no burbujea, la captura sí lo ve).
    Object.defineProperty(ev, "target", { value: el === page ? doc : el });
    doc.dispatchEvent(ev);
  };
  return { doc, root, page, nav, ctrl, scrollTo, setReduced: (v: boolean) => (reduced = v) };
}
const HIDDEN = "data-k-bnav-hidden";

describe("[MB2-NAV] controlador (DOM falso)", () => {
  it("[MB2-NAV8] scroll de la página: oculta con `html[data-k-bnav-hidden]` y lo saca al volver", () => {
    const t = setup();
    t.scrollTo(100);
    t.scrollTo(140);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    t.scrollTo(130);
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.ctrl.dispose();
  });

  it("[MB2-NAV9] un scroller interno también cuenta (captura en document), con su propia posición", () => {
    const t = setup();
    const list = scroller({ clientHeight: 500, scrollHeight: 3000 });
    t.scrollTo(80, list);
    t.scrollTo(200, list);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    // Scroll horizontal de una tira de chips: no la trae ni la oculta.
    const chips = scroller({ clientHeight: 44, scrollHeight: 44 });
    t.scrollTo(0, chips, 300);
    t.scrollTo(0, chips, 0);
    t.scrollTo(0, chips, 500);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    t.ctrl.dispose();
  });

  it("[MB2-NAV10] el scroll dentro de un diálogo/drawer abierto se ignora (y con `data-k-drawer-open` también)", () => {
    const t = setup();
    const sheet = scroller({ overlay: true });
    t.scrollTo(100, sheet);
    t.scrollTo(400, sheet);
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.root.setAttribute("data-k-drawer-open", "1");
    t.scrollTo(100);
    t.scrollTo(400);
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.ctrl.dispose();
  });

  it("[MB2-NAV11] con reduced motion nunca pone el atributo", () => {
    const t = setup({ reduced: true });
    t.scrollTo(100);
    t.scrollTo(800);
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.ctrl.dispose();
  });

  it("[MB2-NAV12] vuelve con foco DENTRO de la barra, con `show()` (ruta / teclado) y al desmontar", () => {
    const t = setup();
    t.scrollTo(100);
    t.scrollTo(300);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    // Un focusin en otro lado (un campo de la página) no la trae: solo el de la barra.
    t.doc.dispatchEvent(new Event("focusin"));
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    t.nav.dispatchEvent(new Event("focusin"));
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.scrollTo(600);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    t.ctrl.show();
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.scrollTo(900);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    t.ctrl.dispose();
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    // Desmontado: el scroll ya no la toca.
    t.scrollTo(1500);
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
  });

  it("[MB2-NAV13] `show()` reinicia la cuenta: después hacen falta 24 px nuevos para ocultarla", () => {
    const t = setup();
    t.scrollTo(100);
    t.scrollTo(120);
    t.ctrl.show();
    t.scrollTo(130);
    expect(t.root.hasAttribute(HIDDEN)).toBe(false);
    t.scrollTo(150);
    expect(t.root.hasAttribute(HIDDEN)).toBe(true);
    t.ctrl.dispose();
  });
});

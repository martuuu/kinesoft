import "server-only";
import type { ReactNode } from "react";
import s from "./patterns.module.css";

/**
 * GA WEB-2 SEG (plan «GA» §5.1 y §5.2) · Patrones de marca aprobados en LAB-2, para los encabezados y el cierre de las
 * páginas `/para/<tipo>` y `/seguridad`: Ondas de la C, Cadena de trazos, Trama de puntos y Bruma con grano. Desde
 * WEB-Z (INT-5, corrida 5) viven en el kit común (`components/marketing/kit/`): los usan segmentos, seguridad y la home.
 * `/funcionalidades` sigue con sus Ondas y su Bruma propias (`features/patterns.tsx`): son otro port del mismo
 * prototipo, con sus propias clases de color y de pulso; pasarlas a este generador puede cambiar el dibujo y no se
 * hizo (anotado en el informe de INT-5 para WEB-Z).
 *
 * Es el generador del prototipo (`brand-kit/prototipos/lab-4-sistema/_fuente/patterns.mjs`) pasado a un server
 * component: la misma geometría, calculada en el build (las páginas son `force-static`), sin JS en el navegador.
 * `brand-kit/` queda fuera del build a propósito ([GA-WEB-0C]), por eso se porta y no se importa.
 *
 * Diferencias con el prototipo, todas por contratos del repo:
 *   - **Sin variables propias.** Allá el color entraba por `--p-low`, `--p-mid`… y el movimiento por `--o`, `--w`,
 *     `--tx`: `[P0-S04a]` exige que toda variable que se lee con `var()` esté definida en `globals.css`, que en esta
 *     ola no se toca. El color lo pone el tono del contenedor (`PatternClip`) con reglas por clase, y cada parámetro
 *     de movimiento se resolvió sin variable:
 *       · el pulso de las ondas y de los ecos (la opacidad subía 0,36 sobre la base de cada trazo) es un trazo gemelo
 *         encima, que va de 0 a 0,36 con un solo `@keyframes`;
 *       · el latido de la Trama y la deriva de la Bruma se miden en `em`: el `font-size` en línea de cada pieza lleva
 *         su medida (el grosor del punto, la unidad del dibujo) y el `@keyframes` es uno para todas;
 *       · el punto que recorre la Cadena tiene dos `@keyframes` con sus dos arranques fijos.
 *   - **Trama más liviana.** El prototipo escribía un punto por celda (unos 20 kB por uso). Acá el fondo parejo de
 *     puntos chicos es un `<pattern>` y solo se escriben los que cambian de tamaño cerca de la C: se ve igual, porque
 *     un punto más grande tapa al chico que tiene debajo.
 *   - La Bruma va sin el punto lima sólido (MKT-1, §2c): solo el difuminado.
 *
 * Todo es decorativo: `aria-hidden`, sin foco. El HTML es propio y determinista (números y nombres de clase): por eso
 * va con `dangerouslySetInnerHTML`, que evita un nodo de React por cada trazo.
 */

const D = Math.PI / 180;
/** Media apertura de la C del logo: 250° de arco, 110° abiertos hacia la derecha. */
const GAP = 55;
/** Grosor del trazo y radio del punto, en radios de la C (los del Sello C: 6,5 y 4,4 sobre 12). */
const K_SW = 6.5 / 12;
const K_DOT = 4.4 / 12;

const n = (v: number) => Math.round(v * 10) / 10;
const n2 = (v: number) => Math.round(v * 100) / 100;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const sstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const cArc = (cx: number, cy: number, r: number) => {
  const a0 = -GAP * D;
  const a1 = GAP * D;
  return `M${n(cx + r * Math.cos(a0))} ${n(cy + r * Math.sin(a0))}A${n(r)} ${n(r)} 0 1 0 ${n(cx + r * Math.cos(a1))} ${n(cy + r * Math.sin(a1))}`;
};
/** Un punto como trazo de largo casi cero con punta redonda: miles de puntos en un solo `<path>`. */
const pt = (x: number, y: number) => `M${n(x)} ${n(y)}h.01`;

const dot = (x: number, y: number, r: number, cls = "") =>
  `<circle class="${s.kAcc} ${cls}" cx="${n(x)}" cy="${n(y)}" r="${n(r)}" stroke-width="${n(Math.max(1.5, r * 0.09))}"/>`;
const ping = (x: number, y: number, r: number, u: number, delay = 0) =>
  `<circle class="${s.kAccS} ${s.ping}" style="animation-delay:${delay}s" cx="${n(x)}" cy="${n(y)}" r="${n(r)}" stroke-width="${n(3 * u)}" opacity="0"/>`;

type Ctx = { W: number; H: number; m: number; u: number; uid: string };

export type OndasOptions = { fx?: number; fy?: number; k?: number };
export type TramaOptions = { cx?: number; cy?: number; R?: number; dens?: number };
export type BrumaOptions = { fx?: number; fy?: number };
export type CadenaOptions = { y?: number; k?: number; ecos?: number; rot?: number };

/** 02 · Ondas de la C. `fx`/`fy`: foco (fracción del cuadro); `k`: escala de las ondas. */
function ondas({ W, H, u, m }: Ctx, o: OndasOptions): string {
  const fx = W * (o.fx ?? 0.74);
  const fy = H * (o.fy ?? 0.44);
  const R0 = m * 0.105 * (o.k ?? 1);
  const step = m * 0.088 * (o.k ?? 1);
  const far = Math.max(Math.hypot(fx, fy), Math.hypot(W - fx, fy), Math.hypot(fx, H - fy), Math.hypot(W - fx, H - fy));
  const N = Math.ceil((far - R0) / step);
  let b = "";
  for (let k = N; k >= 1; k--) {
    const t = k / N;
    const r = R0 + k * step;
    const sw = n(lerp(R0 * K_SW * 0.5, 2.2 * u, Math.pow(t, 0.55)));
    const op = n2(lerp(0.66, 0.1, Math.pow(t, 0.6)));
    const d = cArc(fx, fy, r);
    // Anillos quietos (GA WEB-HOME-R2). El prototipo encendía cada anillo con un pulso de opacidad y la primera versión
    // lo copió con un trazo gemelo animado encima. En Chrome con pantalla retina cada gemelo animado pasó a ser una capa
    // de GPU de unos 2300×2900 px (98 capas contra 51 del prototipo, medido con `LayerTree`): con la memoria de tiles
    // agotada, el fondo Sky del hero se pintaba por franjas de 512 px y el titular blanco quedaba sobre blanco (capturas
    // de Martin del 20-nov). El movimiento queda en el punto lima (latido y ping), que invalida un área chica.
    b += `<path class="${s.kLow}" d="${d}" stroke-width="${sw}" stroke-linecap="round" opacity="${op}"/>`;
  }
  b += `<path class="${s.kMid}" d="${cArc(fx, fy, R0)}" stroke-width="${n(R0 * K_SW)}" stroke-linecap="round"/>`;
  return b + ping(fx + R0, fy, R0 * K_DOT, u) + dot(fx + R0, fy, R0 * K_DOT, s.breath);
}

/** 03 · Trama de puntos: el isotipo en semitono. `cx`, `cy`, `R`: fracciones; `dens`: puntos por lado corto. */
function trama({ W, H, m, u, uid }: Ctx, o: TramaOptions): string {
  const st = m / (o.dens ?? 24);
  const rh = st * 0.866;
  const cx = W * (o.cx ?? 0.7);
  const cy = H * (o.cy ?? 0.47);
  const R = m * (o.R ?? 0.33);
  const h = (R * K_SW) / 2;
  const dX = cx + R;
  const dR = R * K_DOT;
  const ex = cx + R * Math.cos(GAP * D);
  const ey = R * Math.sin(GAP * D);
  const Q = 5;
  const S = 14;
  const lv: string[][] = Array.from({ length: Q }, () => []);
  const sec: string[][] = Array.from({ length: S }, () => []);
  const lime: string[] = [];
  for (let j = -1; j * rh < H + st; j++) {
    for (let i = -1; i * st < W + st; i++) {
      const x = i * st + (j & 1 ? st / 2 : 0);
      const y = j * rh;
      const d = Math.hypot(x - cx, y - cy);
      const a = Math.atan2(y - cy, x - cx) / D;
      const inG = Math.abs(a) < GAP;
      if (Math.hypot(x - dX, y - cy) < dR) {
        lime.push(pt(x, y));
        continue;
      }
      const e =
        (inG ? Math.min(Math.hypot(x - ex, y - cy + ey), Math.hypot(x - ex, y - cy - ey)) : Math.abs(d - R)) - h;
      const v = 1 - sstep(-st * 0.3, st * 1.9, e);
      if (v > 0.93) {
        const sIdx = inG ? (a < 0 ? 0 : 1) : ((((-GAP - a) % 360) + 360) % 360) / (360 - 2 * GAP);
        sec[Math.min(S - 1, Math.floor(sIdx * S))].push(pt(x, y));
      } else {
        const level = Math.round(v * (Q - 1));
        // El nivel 0 (lejos de la C: casi todo el cuadro) no se escribe punto por punto: es el `<pattern>` de abajo.
        if (level > 0) lv[level].push(pt(x, y));
      }
    }
  }
  // Fondo parejo: la misma grilla en tresbolillo (paso `st`, filas cada `rh`, las impares corridas medio paso).
  const r0 = n2((st * 0.13) / 2);
  const tile = `<pattern id="tr${uid}" patternUnits="userSpaceOnUse" width="${n2(st)}" height="${n2(2 * rh)}">`
    + [[0, 0], [st, 0], [0, 2 * rh], [st, 2 * rh], [st / 2, rh]]
      .map(([x, y]) => `<circle class="${s.kFaintF}" cx="${n2(x)}" cy="${n2(y)}" r="${r0}"/>`)
      .join("")
    + "</pattern>";
  let b = `<defs>${tile}</defs><rect width="${W}" height="${H}" fill="url(#tr${uid})"/>`;
  lv.forEach((d, i) => {
    if (d.length) {
      b += `<path class="${s.kLow}" d="${d.join("")}" stroke-width="${n(st * (0.13 + (0.74 * i) / (Q - 1)))}" stroke-linecap="round"/>`;
    }
  });
  // Los puntos de la C laten por sectores, en ronda. `font-size` = su grosor: el `@keyframes` lo lee en `em`.
  const w = n(st * 0.82);
  sec.forEach((d, i) => {
    if (d.length) {
      b += `<path class="${s.kMid} ${s.beat}" style="font-size:${w}px;animation-delay:${n2(i * 0.2)}s" d="${d.join("")}" stroke-width="${w}" stroke-linecap="round"/>`;
    }
  });
  b += `<path class="${s.kAccS} ${s.beat}" style="font-size:${w}px;animation-delay:${n2(S * 0.2 + 0.2)}s" d="${lime.join("")}" stroke-width="${w}" stroke-linecap="round"/>`;
  return b + ping(dX, cy, dR * 0.9, u, S * 0.2 + 0.4);
}

/** 07 · Bruma: las ondas fuera de foco y una luz lima difuminada, sin punto. El grano va aparte (`PatternClip grain`). */
function bruma({ W, H, u, m, uid }: Ctx, o: BrumaOptions): string {
  const fx = W * (o.fx ?? 0.64);
  const fy = H * (o.fy ?? 0.45);
  const r1 = m * 0.44;
  const lx = fx + r1 * 0.74;
  const rg = (id: string, cls: string, op: number) =>
    `<radialGradient id="${id}${uid}"><stop class="${cls}" offset="0" stop-opacity="${op}"/><stop class="${cls}" offset="1" stop-opacity="0"/></radialGradient>`;
  const limeStops = [[0, 0.6], [0.3, 0.4], [0.62, 0.14], [1, 0]]
    .map(([of, op]) => `<stop class="${s.gAcc}" offset="${of}" stop-opacity="${op}"/>`)
    .join("");
  const halo = `<radialGradient id="bh${uid}"><stop class="${s.gMid}" offset=".48" stop-opacity="0"/><stop class="${s.gMid}" offset=".74" stop-opacity=".34"/><stop class="${s.gMid}" offset=".98" stop-opacity="0"/></radialGradient>`;
  const defs =
    rg("ba", s.gHi, 0.6) + rg("bb", s.gDeep, 0.55) + `<radialGradient id="bl${uid}">${limeStops}</radialGradient>` + rg("be", s.gBase, 1) + halo;
  // `font-size` = 100 unidades del dibujo: cada deriva (`drift*`) se escribe en `em` y vale para los dos formatos.
  const fs = n(100 * u);
  const ci = (x: number, y: number, r: number, id: string, op: number, drift: string, t: number) =>
    `<circle class="${s.drift} ${drift}" style="font-size:${fs}px;animation-duration:${t}s" cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="url(#${id}${uid})"${op < 1 ? ` opacity="${op}"` : ""}/>`;
  let b = ci(W * 0.1, H * 0.08, m * 0.95, "ba", 1, s.driftA, 23) + ci(W * 1.02, H * 1.0, m * 0.9, "bb", 1, s.driftB, 27);
  b += ci(fx, fy, m * 1.5, "bh", 0.5, s.driftC, 31) + ci(fx, fy, m * 0.98, "bh", 0.75, s.driftD, 26) + ci(fx, fy, r1, "bh", 1, s.driftE, 19);
  b += ci(lx, fy, m * 0.2, "be", 1, s.driftE, 19) + ci(lx, fy, m * 0.19, "bl", 1, s.driftF, 7);
  return `<defs>${defs}</defs>${b}`;
}

/** 08 · Cadena de trazos: las C enganchadas en un trazo continuo, con sus ecos y un punto que la recorre. */
function cadena({ W, H, u, uid }: Ctx, o: CadenaOptions): string {
  const X = Math.max(W, H);
  const r = 118 * u * (o.k ?? 1);
  const sw = r * 0.44;
  const ym = H * (o.y ?? 0.4);
  const pitch = r * 0.42;
  const Nn = Math.min(o.ecos ?? 99, Math.ceil((H * 1.25 - ym) / pitch));
  const th = 35 * D;
  const dx = 2 * r * Math.cos(th);
  const dy = r * Math.sin(th);
  const xa = -X * 0.4;
  const xb = W + X * 0.4;
  const C = (k: number): [number, number] => [xa + k * dx, ym + (Math.abs(k) % 2 ? dy : -dy)];
  const T = (k: number): [number, number] => {
    const a = C(k);
    const c = C(k + 1);
    return [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
  };
  const t0 = T(-1);
  let d = `M${n(t0[0])} ${n(t0[1])}`;
  let mo = "";
  for (let k = 0; C(k)[0] < xb + dx; k++) {
    const t = T(k);
    const cc = C(k);
    d += `A${n(r)} ${n(r)} 0 1 ${k % 2 ? 0 : 1} ${n(t[0])} ${n(t[1])}`;
    mo += pt(cc[0], cc[1] + (k % 2 ? -r : r));
  }
  const id = `cd${uid}`;
  let b = `<defs><path id="${id}" pathLength="1000" d="${d}"/></defs><g transform="rotate(${o.rot ?? -12} ${n(W / 2)} ${n(H / 2)})"><g class="${s.kLow}" stroke-width="${n(3 * u)}" stroke-linecap="round">`;
  for (let i = Nn; i >= 2; i--) {
    const op = n2(Math.max(0.06, 0.66 * Math.pow(0.82, i)));
    for (const sg of [-1, 1]) {
      if (sg < 0 && ym - i * pitch < -H * 0.45) continue;
      const tr = `translate(0 ${n(sg * i * pitch)})`;
      // Ecos quietos: sin el gemelo animado, por lo mismo que las Ondas (capas de GPU gigantes, ver `ondas`).
      b += `<use href="#${id}" transform="${tr}" opacity="${op}"/>`;
    }
  }
  b += `</g><g class="${s.kLow}" opacity=".62" stroke-linecap="round"><use href="#${id}" stroke-width="${n(sw)}"/><path d="${mo}" stroke-width="${n(r * 0.5)}"/></g>`;
  // El trazo fino y el punto lima: arrancan en −385 y −455 de los 1000 del recorrido (`runHi` / `runDot`).
  b += `<use class="${s.kHi} ${s.runHi}" href="#${id}" stroke-width="${n(sw * 0.14)}" stroke-linecap="round" stroke-dasharray="70 930" stroke-dashoffset="-385" opacity=".7"/>`;
  b += `<use class="${s.kAccS} ${s.runDot}" href="#${id}" stroke-width="${n(sw * 0.56)}" stroke-linecap="round" stroke-dasharray=".01 999.99" stroke-dashoffset="-455"/>`;
  return `${b}</g>`;
}

type PatternSpec =
  | ({ kind: "ondas" } & OndasOptions)
  | ({ kind: "trama" } & TramaOptions)
  | ({ kind: "bruma" } & BrumaOptions)
  | ({ kind: "cadena" } & CadenaOptions);

/** El cuerpo del `<svg>` (sin la etiqueta). Exportado para el test: mismo dibujo en cada render. */
export function patternBody(spec: PatternSpec, W: number, H: number, uid: string): string {
  const m = Math.min(W, H);
  const ctx: Ctx = { W, H, m, u: m / 1080, uid };
  switch (spec.kind) {
    case "ondas":
      return ondas(ctx, spec);
    case "trama":
      return trama(ctx, spec);
    case "bruma":
      return bruma(ctx, spec);
    case "cadena":
      return cadena(ctx, spec);
  }
}

export type PatternProps = {
  spec: PatternSpec;
  /** Cuadro del dibujo. Se recorta para cubrir el contenedor (`xMidYMid slice`). */
  width: number;
  height: number;
  /** Sufijo de los ids internos del SVG: único entre los patrones de una misma página. */
  uid: string;
  /** Formato: `desktop` se esconde en tablet y celular, `mobile` al revés; sin él, se ve siempre. */
  only?: "desktop" | "mobile";
};

export function Pattern({ spec, width, height, uid, only }: PatternProps) {
  const cls = [s.pat, s[spec.kind], only === "desktop" && s.onlyDesktop, only === "mobile" && s.onlyMobile]
    .filter(Boolean)
    .join(" ");
  return (
    <svg
      className={cls}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: patternBody(spec, width, height, uid) }}
    />
  );
}

export type PatternTone = "sky" | "navy" | "app";

/** Contenedor de los patrones de una sección: los recorta a la sección y les da la paleta del fondo. */
export function PatternClip({ tone, grain = false, children }: { tone: PatternTone; grain?: boolean; children: ReactNode }) {
  return (
    <div className={[s.clip, s[tone], grain && s.grain].filter(Boolean).join(" ")} aria-hidden="true">
      {children}
    </div>
  );
}

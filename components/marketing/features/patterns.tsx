import s from "./features.module.css";

/**
 * GA WEB-2 «Funcionalidades» · los dos patrones de marca que usan estas páginas, portados de
 * `brand-kit/prototipos/lab-4-sistema/_fuente/patterns.mjs` (aprobados en LAB-2): **Ondas de la C** en el encabezado de
 * `/funcionalidades` y **Bruma** (sin punto lima sólido, pedido de Martin del 19-nov) en el cierre.
 *
 * Diferencias con el prototipo, a propósito:
 *  - El color no entra por variables del tono (`--p-low`, `--g0`…): un CSS module no puede declarar variables que
 *    `design-tokens` no conozca. Las dos piezas viven solo sobre Sky, así que llevan sus tokens directo.
 *  - El pulso de las ondas (`on-r`) sumaba 0,36 a la opacidad de cada arco con una variable por arco. Acá cada arco
 *    lleva encima una copia que aparece y se va: en reposo el dibujo es idéntico al del diseño.
 *  - La deriva de la Bruma usaba una variable por círculo; acá son cuatro recorridos fijos.
 *  - Dos SVG por patrón (el corte de escritorio y el de celular), como el prototipo: el CSS muestra uno. Si pesan, la
 *    alternativa de NOTAS.md es servirlos como archivo estático; son unos 6 kB de HTML entre los dos.
 * Decorativos: `aria-hidden`, sin foco, sin eventos.
 */

const D = Math.PI / 180;
const GAP = 55;
const K_SW = 6.5 / 12;
const K_DOT = 4.4 / 12;
const n = (v: number) => Math.round(v * 10) / 10;
const n2 = (v: number) => Math.round(v * 100) / 100;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** La C del logo: arco de 250° que deja 110° abiertos hacia la derecha. */
function cArc(cx: number, cy: number, r: number): string {
  const a0 = -GAP * D;
  const a1 = GAP * D;
  return `M${n(cx + r * Math.cos(a0))} ${n(cy + r * Math.sin(a0))}A${n(r)} ${n(r)} 0 1 0 ${n(cx + r * Math.cos(a1))} ${n(cy + r * Math.sin(a1))}`;
}

type Frame = { W: number; H: number; fx: number; fy: number; k?: number };

function OndasSvg({ W, H, fx: fxk, fy: fyk, k = 1, className }: Frame & { className: string }) {
  const m = Math.min(W, H);
  const u = m / 1080;
  const fx = W * fxk;
  const fy = H * fyk;
  const R0 = m * 0.105 * k;
  const step = m * 0.088 * k;
  const far = Math.max(Math.hypot(fx, fy), Math.hypot(W - fx, fy), Math.hypot(fx, H - fy), Math.hypot(W - fx, H - fy));
  const N = Math.ceil((far - R0) / step);
  const rings = [];
  for (let i = N; i >= 1; i--) {
    const t = i / N;
    const d = cArc(fx, fy, R0 + i * step);
    const sw = n(lerp(R0 * K_SW * 0.5, 2.2 * u, Math.pow(t, 0.55)));
    rings.push(
      <g key={i}>
        <path className={s.ondaLow} d={d} strokeWidth={sw} opacity={n2(lerp(0.66, 0.1, Math.pow(t, 0.6)))} />
        <path className={`${s.ondaLow} ${s.ondaGlow}`} d={d} strokeWidth={sw} style={{ animationDelay: `${n2(i * 0.34)}s` }} />
      </g>,
    );
  }
  const dot = R0 * K_DOT;
  return (
    <svg className={`${s.pat} ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      {rings}
      <path className={s.ondaMid} d={cArc(fx, fy, R0)} strokeWidth={n(R0 * K_SW)} />
      <circle className={s.ondaPing} cx={n(fx + R0)} cy={n(fy)} r={n(dot)} strokeWidth={n(3 * u)} />
      <circle className={s.ondaDot} cx={n(fx + R0)} cy={n(fy)} r={n(dot)} />
    </svg>
  );
}

/** Ondas de la C, para un encabezado sobre Sky. */
export function Ondas() {
  return (
    <div className={s.patClip}>
      <OndasSvg W={1600} H={620} fx={0.88} fy={0.62} k={1.1} className={s.patD} />
      <OndasSvg W={800} H={900} fx={1.02} fy={0.7} k={1.1} className={s.patM} />
    </div>
  );
}

const stop = (color: string, opacity: number) => ({ stopColor: color, stopOpacity: opacity });
/** El `--p-bgat` del tono Sky del diseño: a mitad de camino entre los dos azules del fondo. */
const SKY_MID = "color-mix(in srgb, var(--sky-700) 50%, var(--sky-800))";

function BrumaSvg({ W, H, fx: fxk, fy: fyk, id, className }: Frame & { id: string; className: string }) {
  const m = Math.min(W, H);
  const fx = W * fxk;
  const fy = H * fyk;
  const r1 = m * 0.44;
  const lx = fx + r1 * 0.74;
  const g = (name: string) => `bruma-${name}-${id}`;
  const fill = (name: string) => `url(#${g(name)})`;
  return (
    <svg
      className={`${s.pat} ${s.bruma} ${className}`}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <radialGradient id={g("a")}>
          <stop offset="0" style={stop("var(--sky-500)", 0.6)} />
          <stop offset="1" style={stop("var(--sky-500)", 0)} />
        </radialGradient>
        <radialGradient id={g("b")}>
          <stop offset="0" style={stop("var(--navy-900)", 0.55)} />
          <stop offset="1" style={stop("var(--navy-900)", 0)} />
        </radialGradient>
        {/* La luz lima, sin el punto sólido del medio: cuatro pasos de caída, sin borde de disco. */}
        <radialGradient id={g("l")}>
          <stop offset="0" style={stop("var(--lime-300)", 0.6)} />
          <stop offset="0.3" style={stop("var(--lime-300)", 0.4)} />
          <stop offset="0.62" style={stop("var(--lime-300)", 0.14)} />
          <stop offset="1" style={stop("var(--lime-300)", 0)} />
        </radialGradient>
        <radialGradient id={g("e")}>
          <stop offset="0" style={stop(SKY_MID, 1)} />
          <stop offset="1" style={stop(SKY_MID, 0)} />
        </radialGradient>
        {/* Los halos: las ondas de la C, fuera de foco. */}
        <radialGradient id={g("h")}>
          <stop offset="0.48" style={stop("var(--sky-400)", 0)} />
          <stop offset="0.74" style={stop("var(--sky-400)", 0.34)} />
          <stop offset="0.98" style={stop("var(--sky-400)", 0)} />
        </radialGradient>
      </defs>
      <circle data-drift="a" cx={n(W * 0.1)} cy={n(H * 0.08)} r={n(m * 0.95)} fill={fill("a")} />
      <circle data-drift="b" cx={n(W * 1.02)} cy={n(H)} r={n(m * 0.9)} fill={fill("b")} />
      <circle data-drift="c" cx={n(fx)} cy={n(fy)} r={n(m * 1.5)} fill={fill("h")} opacity="0.5" />
      <circle data-drift="c" cx={n(fx)} cy={n(fy)} r={n(m * 0.98)} fill={fill("h")} opacity="0.75" />
      <circle data-drift="c" cx={n(fx)} cy={n(fy)} r={n(r1)} fill={fill("h")} />
      <circle data-drift="c" cx={n(lx)} cy={n(fy)} r={n(m * 0.2)} fill={fill("e")} />
      <circle data-drift="luz" cx={n(lx)} cy={n(fy)} r={n(m * 0.19)} fill={fill("l")} />
    </svg>
  );
}

/** Bruma, para el cierre sobre Sky. El grano va aparte, en el CSS de `.end` (píxeles de pantalla, no del dibujo). */
export function Bruma() {
  return (
    <div className={s.patClip}>
      <BrumaSvg W={1600} H={700} fx={0.76} fy={0.5} id="d" className={s.patD} />
      <BrumaSvg W={800} H={1000} fx={0.7} fy={0.16} id="m" className={s.patM} />
    </div>
  );
}

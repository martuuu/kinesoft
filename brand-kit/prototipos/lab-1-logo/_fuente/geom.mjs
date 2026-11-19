// Geometría de los isotipos + wordmark trazado (Onest) + emisión de assets/.
// Se corre desde la raíz del repo: usa fontkit de node_modules y la Onest variable que dejó next/font en .next.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(process.cwd() + '/');
const fontkit = require('fontkit');

export const C = {
  sky700: '#1f4fbe', sky500: '#5e92cc', sky300: '#b5cfec', lime: '#c8f564', navy: '#0f1e33', white: '#ffffff',
};

// Baldosa de 60 con radio 17.5 (= 14/48 del lado). Glifo en sus unidades nativas.
export const TILE = 60;
export const RX = 17.5;

export const MARKS = {
  a: {
    slug: 'a-sello-c', name: 'Sello C', label: 'A · Sello C',
    glyph: (w, l) =>
      `<path d="M36.28 20.17A12 12 0 1 0 36.28 39.83" fill="none" stroke="${w}" stroke-width="6.5" stroke-linecap="round"/>` +
      `<circle cx="41.4" cy="30" r="4.4" fill="${l}"/>`,
  },
  b1: {
    slug: 'b1-punto-abierto', name: 'Punto abierto', label: 'B1 · Punto abierto',
    glyph: (w, l) =>
      `<path d="M31.06 19.07A12.5 12.5 0 1 0 31.06 40.93" fill="none" stroke="${w}" stroke-width="6" stroke-linecap="round"/>` +
      `<circle cx="41" cy="30" r="7" fill="none" stroke="${l}" stroke-width="4.6"/>`,
  },
  b2: {
    slug: 'b2-encastre', name: 'Encastre', label: 'B2 · Encastre',
    glyph: (w, l) =>
      `<path d="M25.53 21.94A9.5 9.5 0 1 0 25.53 38.06" fill="none" stroke="${w}" stroke-width="5" stroke-linecap="round"/>` +
      `<circle cx="39.5" cy="30" r="9.5" fill="none" stroke="${w}" stroke-width="5"/>` +
      `<circle cx="39.5" cy="30" r="3.2" fill="${l}"/>`,
  },
  b3: {
    slug: 'b3-c-cerrada', name: 'C cerrada', label: 'B3 · C cerrada',
    glyph: (w, l) =>
      `<path d="M33.24 17.93A12.5 12.5 0 1 0 33.24 42.07" fill="none" stroke="${w}" stroke-width="6.5" stroke-linecap="round"/>` +
      `<path d="M40.24 22.83A12.5 12.5 0 0 1 40.24 37.17" fill="none" stroke="${l}" stroke-width="6.5" stroke-linecap="round"/>`,
  },
};

// ---------- Wordmark trazado ----------
// Onest 500 y 700 estáticas (TTF de Google Fonts), bajadas al scratchpad: la variable WOFF2 de next/font no instancia en fontkit.
const FONT_DIR = process.env.LAB1_FONTS || '';
function openOnest(w) {
  const f = path.join(FONT_DIR, 'Onest-' + w + '.ttf');
  return FONT_DIR && fs.existsSync(f) ? fontkit.openSync(f) : null;
}

const r2 = (n) => (Math.round(n * 100) / 100).toString();

function outline(inst, upm, text, sizePx, x0, baseline, trackingEm) {
  const s = sizePx / upm;
  const run = inst.layout(text);
  let x = x0;
  let d = '';
  run.glyphs.forEach((g, i) => {
    const pos = run.positions[i];
    for (const cmd of g.path.commands) {
      const a = cmd.args;
      const pts = [];
      for (let k = 0; k < a.length; k += 2) pts.push(r2(x + (a[k] + pos.xOffset) * s) + ' ' + r2(baseline - (a[k + 1] + pos.yOffset) * s));
      if (cmd.command === 'moveTo') d += 'M' + pts[0];
      else if (cmd.command === 'lineTo') d += 'L' + pts[0];
      else if (cmd.command === 'quadraticCurveTo') d += 'Q' + pts.join(' ');
      else if (cmd.command === 'bezierCurveTo') d += 'C' + pts.join(' ');
      else if (cmd.command === 'closePath') d += 'Z';
    }
    x += pos.xAdvance * s + trackingEm * sizePx;
  });
  return { d, end: x };
}

export function wordmark() {
  const b = openOnest(700), m = openOnest(500);
  if (!b || !m) return null;
  const upm = b.unitsPerEm;
  const size = 36; // 0.6 x baldosa, como el componente
  const gap = 20.4; // 0.34 x baldosa
  const tracking = -0.025;
  // Linea de 36 px centrada en la baldosa (line-height 1): la base cae en mitad del interlineado + ascendente.
  const asc = b.ascent / upm, desc = -b.descent / upm;
  const baseline = 30 - size / 2 + ((1 - (asc + desc)) / 2 + asc) * size;
  const x0 = TILE + gap;
  const w1 = outline(b, upm, 'Consultorio', size, x0, baseline, tracking);
  const spaceAdv = (m.layout(' ').positions[0].xAdvance / upm) * size + tracking * size;
  const w2 = outline(m, upm, 'Online', size, w1.end + spaceAdv, baseline, tracking);
  const width = Math.ceil(w2.end - tracking * size + 0.5);
  const adv = (inst, t) => inst.layout(t).positions.reduce((s, p) => s + p.xAdvance, 0) / upm;
  const metrics = {
    asc, desc, cap: m.capHeight / upm, lineGap: b.lineGap / upm,
    consultorio700: adv(b, 'Consultorio'), online500: adv(m, 'Online'), space500: adv(m, ' '), space700: adv(b, ' '),
    O500: adv(m, 'O'), nline500: adv(m, 'nline'),
    Obox: (() => { const g = m.layout('O').glyphs[0].bbox; return { minX: g.minX / upm, maxX: g.maxX / upm, minY: g.minY / upm, maxY: g.maxY / upm }; })(),
  };
  return { d1: w1.d, d2: w2.d, width, baseline, metrics };
}

// ---------- SVG sueltos ----------
const GRAD = `<linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.sky700}"/><stop offset="1" stop-color="${C.sky500}"/></linearGradient>`;

function tileColor(id) {
  return `<rect width="60" height="60" rx="${RX}" fill="url(#sky)"/>\n  ${MARKS[id].glyph(C.white, C.lime)}`;
}
function tileKnock(id, ink) {
  return `<rect width="60" height="60" rx="${RX}" fill="${ink}" mask="url(#calado)"/>`;
}
function knockDefs(id) {
  return `<mask id="calado" maskUnits="userSpaceOnUse" x="0" y="0" width="60" height="60"><rect width="60" height="60" fill="#fff"/>${MARKS[id].glyph('#000', '#000')}</mask>`;
}

const VARIANTS = {
  color: { title: 'color' },
  monocromo: { title: 'monocromo (una tinta, glifo calado)', ink: C.navy },
  negativo: { title: 'negativo (blanco, glifo calado)', ink: C.white },
};

export function isoSvg(id, variant, px = 240) {
  const m = MARKS[id];
  const v = VARIANTS[variant];
  const defs = variant === 'color' ? GRAD : knockDefs(id);
  const body = variant === 'color' ? tileColor(id) : tileKnock(id, v.ink);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60" width="${px}" height="${px}" role="img" aria-label="Consultorio Online">
  <title>Consultorio Online · ${m.label} · isotipo · ${v.title}</title>
  <defs>${defs}</defs>
  ${body}
</svg>
`;
}

export function lockupSvg(id, variant, wm) {
  const m = MARKS[id];
  const W = wm.width;
  const conf = {
    color: { t: 'color', c1: C.navy, c2: C.sky700, knock: false },
    'color-sobre-oscuro': { t: 'color, para fondos oscuros', c1: C.white, c2: C.sky300, knock: false },
    monocromo: { t: 'monocromo (una tinta)', c1: C.navy, c2: C.navy, knock: C.navy },
    negativo: { t: 'negativo (blanco)', c1: C.white, c2: C.white, knock: C.white },
  }[variant];
  const defs = conf.knock ? knockDefs(id) : GRAD;
  const tile = conf.knock ? tileKnock(id, conf.knock) : tileColor(id);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} 60" width="${W * 2}" height="120" role="img" aria-label="Consultorio Online">
  <title>Consultorio Online · ${m.label} · isotipo + wordmark · ${conf.t}</title>
  <defs>${defs}</defs>
  ${tile}
  <path fill="${conf.c1}" d="${wm.d1}"/>
  <path fill="${conf.c2}" d="${wm.d2}"/>
</svg>
`;
}

export function writeAssets(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const wm = wordmark();
  const files = [];
  for (const id of Object.keys(MARKS)) {
    const slug = MARKS[id].slug;
    for (const v of ['color', 'monocromo', 'negativo']) {
      const f = `${slug}_isotipo_${v}.svg`;
      fs.writeFileSync(path.join(outDir, f), isoSvg(id, v));
      files.push(f);
    }
    if (wm) {
      for (const v of ['color', 'color-sobre-oscuro', 'monocromo', 'negativo']) {
        const f = `${slug}_lockup_${v}.svg`;
        fs.writeFileSync(path.join(outDir, f), lockupSvg(id, v, wm));
        files.push(f);
      }
    }
  }
  return { files, wm };
}

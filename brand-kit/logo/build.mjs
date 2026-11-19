// MKT-1 · Logo maestro (Sello C). Emite los SVG de `svg/` y, con Playwright, los PNG de `png/`.
// Uso (desde la raíz del repo, que es donde está instalado Playwright):
//   node brand-kit/logo/build.mjs          → SVG + PNG
//   node brand-kit/logo/build.mjs svg      → solo los SVG (no necesita Playwright)
//
// Fuente de la geometría: `components/ui/kine-logo.tsx` (C de radio 12, trazo 6,5, apertura de 110° y punto de radio 4,4)
// en una baldosa de 60 con radio 17,5 (14/48 del lado). El wordmark es el trazado de Onest 700 + 500 que hizo LAB-1
// (`prototipos/lab-1-logo/assets/a-sello-c_lockup_color.svg`): se lee de ahí para no volver a trazarlo. Si cambia la
// tipografía o el nombre, se vuelve a trazar con `prototipos/lab-1-logo/_fuente/geom.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SVG = path.join(here, 'svg'), PNG = path.join(here, 'png');
export const C = { sky700: '#1f4fbe', sky500: '#5e92cc', sky300: '#b5cfec', sky800: '#0f3781', lime300: '#c8f564', lime500: '#8ecc30', navy: '#0f1e33', white: '#ffffff' };

// ── Piezas ────────────────────────────────────────────────────────────────
export const GLYPH_C = 'M36.28 20.17A12 12 0 1 0 36.28 39.83';
const glyph = (c, dot) => `<path d="${GLYPH_C}" fill="none" stroke="${c}" stroke-width="6.5" stroke-linecap="round"/><circle cx="41.4" cy="30" r="4.4" fill="${dot}"/>`;
const GRAD = `<linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.sky700}"/><stop offset="1" stop-color="${C.sky500}"/></linearGradient>`;
const MASK = `<mask id="calado" maskUnits="userSpaceOnUse" x="0" y="0" width="60" height="60"><rect width="60" height="60" fill="#fff"/>${glyph('#000', '#000')}</mask>`;

/** Las cuatro baldosas. `sobre-sky`: baldosa blanca con la C sky y el punto lima 500 (sobre el degradé Sky la baldosa
 *  de color se pierde: es el mismo azul. LAB-1 y LAB-4). */
const TILES = {
  color: { defs: GRAD, body: `<rect width="60" height="60" rx="17.5" fill="url(#sky)"/>${glyph(C.white, C.lime300)}` },
  'sobre-sky': { defs: '', body: `<rect width="60" height="60" rx="17.5" fill="${C.white}"/>${glyph(C.sky700, C.lime500)}` },
  monocromo: { defs: MASK, body: `<rect width="60" height="60" rx="17.5" fill="${C.navy}" mask="url(#calado)"/>` },
  negativo: { defs: MASK, body: `<rect width="60" height="60" rx="17.5" fill="${C.white}" mask="url(#calado)"/>` },
};

export function wordmark() {
  const src = fs.readFileSync(path.join(here, '../prototipos/lab-1-logo/assets/a-sello-c_lockup_color.svg'), 'utf8');
  const W = Number(src.match(/viewBox="0 0 (\d+) 60"/)[1]);
  const d = [...src.matchAll(/<path fill="#[0-9a-f]{6}" d="([^"]+)"/g)].map((m) => m[1]);
  if (d.length !== 2) throw new Error('No encontré las dos palabras del wordmark en el lockup de LAB-1');
  return { W, d1: d[0], d2: d[1] };
}

const VARIANTS = {
  // nombre: [baldosa, «Consultorio», «Online», descripción, fondo de la vista previa]
  color: ['color', C.navy, C.sky700, 'color, para fondos claros (Claro y App)', '#f7fafe'],
  'sobre-navy': ['color', C.white, C.sky300, 'color, para fondo Navy y fotos oscuras', C.navy],
  'sobre-sky': ['sobre-sky', C.white, C.sky300, 'baldosa blanca, para fondo Sky', C.sky700],
  monocromo: ['monocromo', C.navy, C.navy, 'una tinta (navy), glifo calado', '#ffffff'],
  negativo: ['negativo', C.white, C.white, 'una tinta (blanco), glifo calado', C.navy],
};
const ISO = { color: 'color', 'sobre-sky': 'sobre-sky', monocromo: 'monocromo', negativo: 'negativo' };

const head = (vb, w, h, title) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${w}" height="${h}" role="img" aria-label="Consultorio Online">\n  <title>Consultorio Online · Sello C · ${title}</title>\n`;
const isoSvg = (k) => head('0 0 60 60', 240, 240, 'isotipo · ' + VARIANTS[k][3]) + (TILES[ISO[k]].defs ? `  <defs>${TILES[ISO[k]].defs}</defs>\n` : '') + `  ${TILES[ISO[k]].body}\n</svg>\n`;
function lockupSvg(k, wm) {
  const [tile, c1, c2, t] = VARIANTS[k];
  return head(`0 0 ${wm.W} 60`, wm.W * 2, 120, 'isotipo + nombre · ' + t) + (TILES[tile].defs ? `  <defs>${TILES[tile].defs}</defs>\n` : '')
    + `  ${TILES[tile].body}\n  <path fill="${c1}" d="${wm.d1}"/>\n  <path fill="${c2}" d="${wm.d2}"/>\n</svg>\n`;
}
// Avatar: la baldosa a sangre (Instagram recorta en círculo: las esquinas no se ven). El glifo queda dentro del círculo
// con 23 % de aire a cada lado.
const avatarSvg = () => head('0 0 60 60', 1080, 1080, 'avatar de Instagram (baldosa a sangre)') + `  <defs>${GRAD}</defs>\n  <rect width="60" height="60" fill="url(#sky)"/>${glyph(C.white, C.lime300)}\n</svg>\n`;
// Favicon: igual a `app/icon.svg` (radio 11/48 y glifo al 84 %: a 16 px el glifo tiene que ocupar casi toda la baldosa).
const faviconSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 48 48">\n  <title>Consultorio Online · favicon de referencia (igual a app/icon.svg)</title>\n  <defs>${GRAD.replace('id="sky"', 'id="g"')}</defs>\n  <rect width="48" height="48" rx="11" fill="url(#g)"/>\n  <g transform="translate(24 24) scale(.84) translate(-24.6 -24)"><path d="M30.88 14.17A12 12 0 1 0 30.88 33.83" fill="none" stroke="#fff" stroke-width="6.5" stroke-linecap="round"/><circle cx="36" cy="24" r="4.4" fill="${C.lime300}"/></g>\n</svg>\n`;

// ── Emisión ───────────────────────────────────────────────────────────────
const wm = wordmark();
fs.mkdirSync(SVG, { recursive: true });
const files = {};
for (const k of Object.keys(ISO)) files[`isotipo-${k}.svg`] = isoSvg(k);
for (const k of Object.keys(VARIANTS)) files[`lockup-${k}.svg`] = lockupSvg(k, wm);
files['avatar-instagram.svg'] = avatarSvg();
files['favicon.svg'] = faviconSvg();
for (const [f, s] of Object.entries(files)) fs.writeFileSync(path.join(SVG, f), s);
console.log('SVG:', Object.keys(files).length);

if (process.argv[2] !== 'svg') {
  const { chromium } = await import('playwright');
  fs.mkdirSync(PNG, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage();
  const shot = async (svgFile, out, w, h) => {
    await p.setViewportSize({ width: w, height: h });
    await p.setContent(`<body style="margin:0;background:transparent">${files[svgFile].replace(/ width="\d+" height="\d+"/, ` width="${w}" height="${h}" style="display:block"`)}</body>`);
    await p.screenshot({ path: path.join(PNG, out), omitBackground: true });
  };
  let n = 0;
  for (const s of [512, 1024, 2048]) {
    for (const k of Object.keys(ISO)) { await shot(`isotipo-${k}.svg`, `isotipo-${k}-${s}.png`, s, s); n++; }
    for (const k of Object.keys(VARIANTS)) { await shot(`lockup-${k}.svg`, `lockup-${k}-${s}.png`, s, Math.round(s * 60 / wm.W)); n++; }
  }
  await shot('avatar-instagram.svg', 'avatar-instagram-1080.png', 1080, 1080); n++;
  for (const s of [16, 32, 48, 180]) { await shot('favicon.svg', `favicon-${s}.png`, s, s); n++; }
  await b.close();
  console.log('PNG:', n);
}

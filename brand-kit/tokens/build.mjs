// MKT-1 · Tokens de marca exportados de la app. Lee `app/globals.css` (solo lectura) y escribe `tokens.json`,
// `tokens.css`, `paleta-canva.md`, `paleta-canva.svg` y, con Playwright, `paleta-canva.png`.
// Uso (desde la raíz del repo): node brand-kit/tokens/build.mjs [sin-png]
//
// Por qué se exporta y no se copia a mano: la paleta vive en `app/globals.css` (primer bloque `:root`, la paleta base;
// las de `[data-palette]` son de cada consultorio, no de la marca). Si la app cambia un tono, se vuelve a correr y el kit
// queda igual. El test de sincronía que prevé el plan (§5.4, `tests/unit/brand-kit-sync.test.ts`) puede comparar contra
// `tokens.json`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = fs.readFileSync(path.join(here, '../../app/globals.css'), 'utf8');
const root = css.slice(css.indexOf(':root {'), css.indexOf('[data-palette="mint"]'));
const get = (name) => { const m = root.match(new RegExp('\\n\\s*--' + name + ':\\s*([^;]+);')); if (!m) throw new Error('Falta --' + name + ' en app/globals.css'); return m[1].replace(/\s+/g, ' ').trim(); };
const scale = (pre, steps) => Object.fromEntries(steps.map((s) => [s, get(pre + '-' + s)]));

const color = {
  sky: scale('sky', [50, 100, 200, 300, 400, 500, 600, 700, 800]),
  lime: scale('lime', [100, 300, 400, 500, 700]),
  navy: scale('navy', [100, 200, 300, 400, 500, 700, 900]),
  white: '#ffffff',
};
const radius = Object.fromEntries(['sm', 'md', 'lg', 'xl', '2xl'].map((k) => [k, get('r-' + k)]));
// Los cuatro fondos de marca (decisión 10 de GA; valores del sistema aprobado, `prototipos/lab-4-sistema/_fuente/kit.css`).
// «App» es el de la app tal cual (`--bg-app`). «Sky» como fondo es el profundo; el degradé de la baldosa queda para el logo.
const background = {
  claro: { value: '#f7fafe', uso: 'Secciones de lectura y piezas con mucho texto. Logo en color.' },
  app: { value: get('bg-app'), uso: 'El fondo de la app. Piezas con escenas de producto. Logo en color.' },
  sky: { value: `linear-gradient(135deg, ${color.sky[700]} 0%, ${color.sky[800]} 100%)`, uso: 'Principal. Portadas, heros y piezas de marca. Logo «sobre Sky» (baldosa blanca).' },
  navy: { value: color.navy[900], uso: 'Principal. Cierres, seguridad y la banda de la leyenda legal. Logo en color con el nombre en blanco.' },
  baldosa: { value: `linear-gradient(135deg, ${color.sky[700]} 0%, ${color.sky[500]} 100%)`, uso: 'Solo la baldosa del logo, el avatar y la grilla de 9 (que es el logo agrandado). No es un fondo de sección.' },
};
const font = {
  sans: { family: 'Onest', stack: '"Onest", system-ui, -apple-system, "Segoe UI", sans-serif', weights: { texto: 450, medio: 500, fuerte: 700, titular: 800 }, fuente: 'Google Fonts (OFL). Variable 100 a 900.' },
  mono: { family: 'JetBrains Mono', stack: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace', weights: { texto: 400, medio: 500 }, fuente: 'Google Fonts (OFL).', uso: 'Rótulos en mayúsculas, precios, horas y direcciones web.' },
  // Escala para piezas de 1080 px de ancho (post y reel). Interletra en em; interlínea sin unidad.
  redes: {
    titular: { size: 112, weight: 800, tracking: -0.055, leading: 0.94 },
    titular2: { size: 84, weight: 800, tracking: -0.05, leading: 0.98 },
    bajada: { size: 40, weight: 450, tracking: -0.015, leading: 1.3 },
    cuerpo: { size: 32, weight: 450, tracking: -0.01, leading: 1.4 },
    rotulo: { size: 24, weight: 500, tracking: 0.08, leading: 1.2, family: 'mono', mayusculas: true },
    leyenda: { size: 26, weight: 700, tracking: 0, leading: 1.2, mayusculas: true, nota: 'Leyenda de la Res. 446/2025: banda navy de 68 px o más, en negrita.' },
    minimo: 24,
  },
};
const motion = {
  duracion: { micro: '0.16s', interfaz: '0.32s', entrada: '0.7s', marca: '2.1s', escena: '2.6s' },
  curva: {
    salida: 'cubic-bezier(.16,1,.3,1)', io: 'cubic-bezier(.76,0,.24,1)', calma: 'cubic-bezier(.4,0,.2,1)',
    trazo: 'cubic-bezier(.62,.03,.18,1)', resorte: 'cubic-bezier(.3,1.45,.45,1)',
  },
};
const tokens = { marca: 'Consultorio Online', fuente: 'app/globals.css (bloque :root, paleta base) + prototipos/lab-4-sistema/_fuente/kit.css', color, background, radius, font, motion };
fs.writeFileSync(path.join(here, 'tokens.json'), JSON.stringify(tokens, null, 2) + '\n');

// ── tokens.css ────────────────────────────────────────────────────────────
const L = ['/* Consultorio Online · tokens de marca. Generado por brand-kit/tokens/build.mjs desde app/globals.css: no editar a mano. */', ':root {'];
for (const fam of ['sky', 'lime', 'navy']) { for (const [k, v] of Object.entries(color[fam])) L.push(`  --sky-${k}: ${v};`.replace('--sky-', `--${fam}-`)); L.push(''); }
for (const [k, v] of Object.entries(background)) L.push(`  --bg-${k}: ${v.value};`);
L.push('');
for (const [k, v] of Object.entries(radius)) L.push(`  --r-${k}: ${v};`);
L.push('', `  --font-sans: ${font.sans.stack};`, `  --font-mono: ${font.mono.stack};`, '');
for (const [k, v] of Object.entries(motion.duracion)) L.push(`  --t-${k}: ${v};`);
for (const [k, v] of Object.entries(motion.curva)) L.push(`  --e-${k}: ${v};`);
L.push('}', '');
fs.writeFileSync(path.join(here, 'tokens.css'), L.join('\n'));

// ── Paleta para Canva ─────────────────────────────────────────────────────
// Canva (Kit de marca › Colores) carga los colores de a uno por HEX. Se arman tres paletas cortas: la principal (lo que
// se usa todos los días), los apoyos y los textos. El resto de la escala queda en tokens.json.
const PAL = [
  ['Principal', [
    ['Sky 700', color.sky[700], 'El azul de la marca. Fondos Sky, botones, links.'],
    ['Sky 800', color.sky[800], 'El final del degradé Sky profundo.'],
    ['Navy 900', color.navy[900], 'Fondo Navy, texto sobre claro y banda de la leyenda.'],
    ['Lima 300', color.lime[300], 'El acento: el punto del logo, un botón o una etiqueta por pieza. Nunca texto sobre blanco.'],
    ['Blanco', '#ffffff', 'Texto sobre Sky y Navy. La C del logo.'],
  ]],
  ['Apoyo', [
    ['Sky 500', color.sky[500], 'El final del degradé de la baldosa del logo. Formas de los patrones sobre Sky.'],
    ['Sky 300', color.sky[300], '«Online» del nombre sobre fondos oscuros. Texto secundario sobre Sky.'],
    ['Sky 100', color.sky[100], 'Fondos de tarjeta sobre Claro.'],
    ['Claro', '#f7fafe', 'El fondo Claro.'],
    ['App (medio)', '#e5eef8', 'El tono medio del fondo App, para cuando Canva pide un color liso.'],
  ]],
  ['Texto y acentos sobre claro', [
    ['Navy 500', color.navy[500], 'Texto secundario sobre claro.'],
    ['Navy 300', color.navy[300], 'Rótulos y notas sobre claro.'],
    ['Lima 500', color.lime[500], 'El punto lima sobre fondos claros (el 300 no se ve).'],
    ['Lima 700', color.lime[700], 'Texto verde sobre claro (6:1 sobre blanco).'],
  ]],
];
const md = ['# Paleta para Canva', '', 'Generado por `brand-kit/tokens/build.mjs` desde `app/globals.css`. En Canva: **Kit de marca › Colores › Agregar paleta**,', 'una paleta por cada bloque de abajo, y pegar los HEX de a uno. También se puede subir `paleta-canva.png` a un diseño', 'y tomar los colores con el cuentagotas.', ''];
for (const [name, rows] of PAL) { md.push(`## ${name}`, '', '| Color | HEX | Uso |', '|---|---|---|'); for (const [n, h, u] of rows) md.push(`| ${n} | \`${h.toUpperCase()}\` | ${u} |`); md.push('', 'Para copiar: `' + rows.map((r) => r[1].toUpperCase()).join(' ') + '`', ''); }
md.push('## Degradés (se arman a mano en Canva: Fondo › Degradado)', '', '| Fondo | De | A | Ángulo |', '|---|---|---|---|',
  `| Sky profundo | \`${color.sky[700].toUpperCase()}\` | \`${color.sky[800].toUpperCase()}\` | 135° (de arriba a la izquierda hacia abajo a la derecha) |`,
  `| Baldosa del logo | \`${color.sky[700].toUpperCase()}\` | \`${color.sky[500].toUpperCase()}\` | 135° |`,
  '| App claro | `#C7DBEF` | `#F2F6FC` | 165° (pasa por `#E5EEF8` al 35 %) |', '',
  'Más simple: usar los PNG de `brand-kit/backgrounds/` como fondo bloqueado.', '', '## Tipografías', '',
  '- **Onest** (títulos 800, texto 450 a 500, destacados 700). Está en Canva; si no aparece, se sube el TTF de Google Fonts al Kit de marca (Canva Pro).',
  '- **JetBrains Mono** (rótulos en mayúsculas, precios y direcciones web).', '');
fs.writeFileSync(path.join(here, 'paleta-canva.md'), md.join('\n'));

const ink = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)); return .2126 * r + .7152 * g + .0722 * b > .4 ? '#0f1e33' : '#ffffff'; };
let y = 150, body = '';
for (const [name, rows] of PAL) {
  body += `<text x="80" y="${y}" font-size="26" font-weight="700" fill="#3a4d6c">${name}</text>`; y += 28;
  rows.forEach(([n, h], i) => { const x = 80 + i * 292; body += `<rect x="${x}" y="${y}" width="272" height="200" rx="22" fill="${h}" stroke="#0f1e33" stroke-opacity=".1"/><text x="${x + 22}" y="${y + 150}" font-size="24" font-weight="700" fill="${ink(h)}">${n}</text><text x="${x + 22}" y="${y + 180}" font-size="22" font-family="'JetBrains Mono',ui-monospace,Menlo,monospace" fill="${ink(h)}">${h.toUpperCase()}</text>`; });
  y += 270;
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 ${y - 10}" width="1600" height="${y - 10}" font-family="Onest,system-ui,sans-serif">\n<title>Consultorio Online · paleta para Canva</title>\n<rect width="1600" height="${y - 10}" fill="#ffffff"/><text x="80" y="92" font-size="44" font-weight="800" fill="#0f1e33" letter-spacing="-1.8">Consultorio Online · paleta</text>${body}\n</svg>\n`;
fs.writeFileSync(path.join(here, 'paleta-canva.svg'), svg);

if (process.argv[2] !== 'sin-png') {
  const { chromium } = await import('playwright');
  const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 1600, height: y - 10 } });
  await p.setContent(`<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500&family=Onest:wght@700;800&display=swap" rel="stylesheet"><body style="margin:0">${svg}</body>`, { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: path.join(here, 'paleta-canva.png') });
  await b.close();
}
console.log('tokens: json, css, paleta-canva.md, .svg' + (process.argv[2] !== 'sin-png' ? ', .png' : ''));

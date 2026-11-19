// MKT-1 · Fondos estáticos de marca en PNG. Los dibuja la MISMA función de la galería de LAB-2 (`LAB2.svg`, en
// `prototipos/lab-2-patrones/index.html`): acá solo se la llama y se captura. Si cambia un patrón, se cambia allá y se
// vuelve a correr.
// Uso (desde la raíz del repo): node brand-kit/backgrounds/build.mjs [patrón] [color]
//
// Qué sale: los cuatro patrones aprobados (Ondas, Trama, Bruma y Cadena) en Sky profundo, Navy y App claro, en los tres
// formatos de redes. Cada formato reubica las formas para dejar libre la zona del logo (arriba a la izquierda) y la del
// titular (abajo a la izquierda): no es un recorte del cuadrado.
// Por qué PNG y no SVG para Canva y CapCut: el grano de la Bruma es un filtro (`feTurbulence`) que esas herramientas no
// importan bien (NOTAS de LAB-2).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const PATS = ['ondas', 'trama', 'bruma', 'cadena'], PALS = ['sky', 'navy', 'claro'];
const FMT = { '4x5': [1080, 1350], '9x16': [1080, 1920], '16x9': [1920, 1080] };
const onlyPat = process.argv[2], onlyPal = process.argv[3];

const b = await chromium.launch();
const g = await b.newPage();
await g.goto('file://' + path.join(here, '../prototipos/lab-2-patrones/index.html'));
await g.waitForFunction(() => window.LAB2);
const p = await b.newPage();
let n = 0, bytes = 0;
for (const id of PATS) for (const pal of PALS) for (const [fmt, [w, h]] of Object.entries(FMT)) {
  if ((onlyPat && onlyPat !== id) || (onlyPal && onlyPal !== pal)) continue;
  const svg = await g.evaluate(([i, c, f]) => window.LAB2.svg(i, c, f, { standalone: true }), [id, pal, fmt]);
  await p.setViewportSize({ width: w, height: h });
  await p.setContent(`<body style="margin:0">${svg.replace('<svg ', '<svg style="display:block" ')}</body>`);
  const out = path.join(here, `fondo-${id}--${pal}--${fmt}.png`);
  await p.screenshot({ path: out });
  n++; bytes += fs.statSync(out).size;
}
// Hoja de muestra (liviana, versionada): los PNG pesan ~47 MB entre todos y no van a git (ver README.md y .gitignore).
if (!onlyPat && !onlyPal) {
  const cell = (id, pal, fmt) => `<img src="file://${path.join(here, `fondo-${id}--${pal}--${fmt}.png`)}" style="height:300px;border-radius:10px;display:block">`;
  const rows = PATS.map((id) => `<div style="display:flex;gap:10px;align-items:center"><b style="width:110px;font:700 20px system-ui;text-transform:capitalize">${id}</b>${PALS.map((pal) => Object.keys(FMT).map((f) => cell(id, pal, f)).join('')).join('<i style="width:14px"></i>')}</div>`).join('');
  await p.setViewportSize({ width: 2900, height: 1300 });
  await p.goto('file://' + path.join(here, 'build.mjs')); // origen file:// para poder cargar los PNG
  await p.setContent(`<body style="margin:0;padding:24px;background:#fff;display:grid;gap:14px;width:max-content">${rows}</body>`, { waitUntil: 'load' });
  await (await p.$('body')).screenshot({ path: path.join(here, 'muestra.jpg'), type: 'jpeg', quality: 78 });
}
await b.close();
console.log(`${n} fondos · ${(bytes / 1048576).toFixed(1)} MB`);

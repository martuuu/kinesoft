// MKT · Exporta las piezas de redes a PNG de 1080 × 1350 (el archivo que se sube a Instagram).
// Uso (desde la raíz del repo): node brand-kit/prototipos/mkt-1-redes/_fuente/export.mjs [--var=a|b]
//
// Lee el `index.html` que arma `build.mjs` (correlo antes si cambiaste textos) y captura cada pieza a tamaño real.
// Sale a `brand-kit/out/redes/` (ignorado por git):
//   grilla-<a|b>/G1.png … G9.png   ← las nueve sueltas de la variante elegida (B por defecto: la elegida por Martin el 19-nov)
//   p1-planes/01.png …             ← un carrusel por carpeta, en orden de subida
// Una pieza con un dato a completar (borde punteado) se exporta igual pero se lista al final: no se publica así.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '../index.html');
const OUT = path.join(here, '../../../out/redes');
const V = (process.argv.find((a) => a.startsWith('--var=')) || '--var=b').slice(6);
const SLUG = { P1: 'p1-planes', P2: 'p2-oferta-lanzamiento', P3: 'p3-sitio-web', P4: 'p4-turnero-online', P5: 'p5-portal-del-paciente', P6: 'p6-cobros' };

fs.rmSync(OUT, { recursive: true, force: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 2800, height: 1600 }, deviceScaleFactor: 1 });
await p.goto('file://' + SRC);
await p.evaluate(() => document.fonts.ready);
// La ventana es ancha a propósito: en los carruseles el marco arranca a ~390 px del borde y con 1400 px de ventana se
// cortaban ~66 px a la derecha (un screenshot de elemento no captura lo que cae fuera del viewport).
// Cada marco a 1080 px de ancho: el lienzo queda a escala 1 (el script de la página recalcula --z con el ResizeObserver).
await p.addStyleTag({ content: '.fr:not(.crop){width:1080px!important;max-width:none!important;border-radius:0!important;border:0!important;box-sizing:border-box}.loose,.pc{display:block!important}.loose figure,.pc figure{margin:0 0 40px}' });
await p.waitForTimeout(400);

const jobs = await p.evaluate((v) => {
  const out = [];
  const grids = [...document.querySelectorAll('.loose')];
  const g = grids[v === 'b' ? 1 : 0];
  g.querySelectorAll('figure').forEach((f, i) => out.push({ dir: `grilla-${v}`, file: `G${i + 1}.png`, idx: [...document.querySelectorAll('.fr:not(.crop)')].indexOf(f.querySelector('.fr')) }));
  document.querySelectorAll('article.post').forEach((a) => {
    a.querySelectorAll('.pc .fr').forEach((fr, i) => out.push({ dir: a.id.toUpperCase(), file: String(i + 1).padStart(2, '0') + '.png', idx: [...document.querySelectorAll('.fr:not(.crop)')].indexOf(fr) }));
  });
  return out;
}, V);

const frames = p.locator('.fr:not(.crop)');
const pend = [];
for (const j of jobs) {
  const dir = path.join(OUT, SLUG[j.dir] || j.dir);
  fs.mkdirSync(dir, { recursive: true });
  const fr = frames.nth(j.idx);
  await fr.scrollIntoViewIfNeeded();
  const box = await fr.boundingBox();
  if (Math.abs(box.width - 1080) > 1.5 || Math.abs(box.height - 1350) > 1.5) throw new Error(`${j.dir}/${j.file}: mide ${box.width}×${box.height}, no 1080×1350`);
  const out = path.join(dir, j.file);
  await fr.screenshot({ path: out });
  // el marco mide 1080 × 1350,x; si la captura trae 1 px de más, se recorta a exactamente 1080 × 1350 (sips: macOS)
  execFileSync('sips', ['-c', '1350', '1080', out], { stdio: 'ignore' });
  if (await fr.locator('.todo').count()) pend.push(`${SLUG[j.dir] || j.dir}/${j.file}`);
}
await b.close();
console.log(`${jobs.length} PNG en ${path.relative(process.cwd(), OUT)}/`);
if (pend.length) console.log('Con datos a completar (no publicar así):\n  ' + pend.join('\n  '));

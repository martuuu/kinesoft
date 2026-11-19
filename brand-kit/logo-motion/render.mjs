// MKT-1 · Exporta las animaciones del logo a cuadros PNG con transparencia y, si hay ffmpeg, a video.
// Uso (desde la raíz del repo, donde está Playwright):
//   node brand-kit/logo-motion/render.mjs                 → todas
//   node brand-kit/logo-motion/render.mjs a1 c1-wordmark  → solo las que empiecen con esos nombres
//   opciones: --fps=30 · --solo-cuadros (no arma video aunque haya ffmpeg) · --mov (suma un .mov ProRes 4444 con
//   transparencia, para CapCut o Premiere; pesa decenas de MB) · --fondo=#0f1e33 (fondo del MP4, que no tiene alfa)
//
// Qué deja, siempre en `brand-kit/out/logo-motion/` (ignorado por git: se regenera):
//   <pieza>/<pieza>-0001.png …   una imagen por cuadro, con transparencia
//   <pieza>.webm                  VP9 con transparencia        (solo si hay ffmpeg)
//   <pieza>.mp4                   H.264 sobre un fondo liso     (solo si hay ffmpeg)
//
// Cómo captura: abre el SVG, frena TODAS sus animaciones y las lleva a mano al tiempo de cada cuadro
// (`document.getAnimations()` → `currentTime`). No graba en tiempo real: por eso no saltea cuadros y dos corridas dan
// exactamente lo mismo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '../out/logo-motion');
const args = process.argv.slice(2), flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const only = args.filter((a) => !a.startsWith('--'));
const FPS = Number(flags.fps || 30);
const hasFfmpeg = !flags['solo-cuadros'] && spawnSync('ffmpeg', ['-version']).status === 0;
// Fondo del MP4 (H.264 no tiene transparencia): el tono de la pieza. A5 y A6 van sobre navy, que hace de video.
const fondo = (name) => flags.fondo || (/oscuro|a5-|a6-/.test(name) ? '#0f1e33' : '#f7fafe');
const even = (v) => v + (v % 2);

const files = fs.readdirSync(here).filter((f) => f.endsWith('.svg') && (!only.length || only.some((o) => f.startsWith(o)))).sort();
if (!files.length) { console.error('No hay ninguna pieza con ese nombre. Primero: node brand-kit/logo-motion/build.mjs'); process.exit(1); }

const b = await chromium.launch();
let total = 0;
for (const f of files) {
  const name = f.replace('.svg', ''), src = fs.readFileSync(path.join(here, f), 'utf8');
  const [, w0, h0] = src.match(/width="(\d+)" height="(\d+)"/), W = even(Number(w0)), H = even(Number(h0));
  const dur = Number(src.match(/data-dur="([\d.]+)"/)[1]), frames = Math.round(dur * FPS);
  const dir = path.join(OUT, name);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto('file://' + path.join(here, f));
  await p.evaluate(async () => {
    const s = document.documentElement; s.setAttribute('width', '100%'); s.setAttribute('height', '100%');
    // La dirección web de A6 es texto: se le da la tipografía de marca (el SVG suelto cae a la monoespaciada del sistema).
    if (document.querySelector('text')) {
      const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      st.textContent = '@import url("https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400&display=block");';
      s.prepend(st);
      await new Promise((r) => setTimeout(r, 400)); await document.fonts.load('400 20px "JetBrains Mono"').catch(() => {}); await document.fonts.ready;
    }
    document.getAnimations().forEach((a) => a.pause());
  });
  for (let i = 0; i < frames; i++) {
    await p.evaluate((t) => { document.getAnimations().forEach((a) => { a.currentTime = t; }); return new Promise((r) => requestAnimationFrame(() => r())); }, i * 1000 / FPS);
    await p.screenshot({ path: path.join(dir, `${name}-${String(i + 1).padStart(4, '0')}.png`), omitBackground: true });
  }
  await p.close();
  total += frames;
  let extra = '';
  if (hasFfmpeg) {
    const seq = ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, `${name}-%04d.png`)];
    const run = (a) => { const r = spawnSync('ffmpeg', a, { stdio: 'inherit' }); if (r.status !== 0) console.error('ffmpeg falló en', name); };
    run([...seq, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '30', '-an', path.join(OUT, name + '.webm')]);
    run([...seq, '-f', 'lavfi', '-i', `color=c=${fondo(name).replace('#', '0x')}:s=${W}x${H}:r=${FPS}`, '-filter_complex', '[1][0]overlay=shortest=1,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart', '-an', path.join(OUT, name + '.mp4')]);
    if (flags.mov) run([...seq, '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-an', path.join(OUT, name + '.mov')]);
    extra = ' + webm + mp4' + (flags.mov ? ' + mov' : '');
  }
  console.log(`${name}: ${frames} cuadros de ${W}×${H}${extra}`);
}
await b.close();
console.log(`\n${total} cuadros en ${path.relative(process.cwd(), OUT)}/`);
if (!hasFfmpeg && !flags['solo-cuadros']) {
  console.log(`\nNo encontré ffmpeg: quedaron las secuencias PNG (con transparencia).
Para tener los videos: instalá ffmpeg (en Mac: brew install ffmpeg) y volvé a correr este script.
O armalos a mano desde una secuencia, por ejemplo:
  ffmpeg -framerate ${FPS} -i brand-kit/out/logo-motion/a1-entrada/a1-entrada-%04d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 30 a1-entrada.webm`);
}

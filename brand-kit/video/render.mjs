// MKT-2 · Exporta las composiciones de video a cuadros PNG y, si hay ffmpeg, a MP4 (H.264, sin audio).
// Uso (desde la raíz del repo, donde está Playwright):
//   node brand-kit/video/render.mjs                       → los diez videos
//   node brand-kit/video/render.mjs r1 promo-prueba       → solo los que empiecen con esos nombres
//   opciones:
//     --hoja            suma una hoja de cuadros por video (uno cada medio segundo) para revisar de un vistazo
//     --solo-hoja       no captura nada: arma la hoja con los PNG que ya están
//     --solo-cuadros    no arma el MP4 aunque haya ffmpeg
//     --limpiar         borra los PNG de un video cuando su MP4 salió bien (los cuadros pesan mucho más que el video)
//     --desde=3 --hasta=7   solo ese tramo, en segundos (para revisar un plano; con un tramo no se arma el MP4)
//     --crf=20          calidad del MP4 (más bajo = mejor y más pesado)
//
// Qué deja, siempre en `brand-kit/out/video/` (ignorado por git: se regenera):
//   <video>/<video>-0001.png …   un PNG por cuadro, a 30 por segundo
//   <video>-hoja.jpg              la hoja de cuadros                         (con --hoja)
//   <video>.mp4                   H.264, yuv420p, 30 cuadros por segundo, sin audio   (solo si hay ffmpeg)
//
// Cómo captura: abre la composición, espera las tipografías y la lleva a mano al instante de cada cuadro con `seek(ms)`
// (el reloj de `_fuente/kit-video.mjs`). No graba en tiempo real: no saltea cuadros y dos corridas dan lo mismo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '../out/video');
const args = process.argv.slice(2), flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const only = args.filter((a) => !a.startsWith('--'));
const hasFfmpeg = !flags['solo-cuadros'] && !flags['solo-hoja'] && spawnSync('ffmpeg', ['-version']).status === 0;
const CRF = String(flags.crf || 20);
const pad = (i) => String(i).padStart(4, '0');
/** El comando del MP4. Los colores se declaran BT.709 (lo que esperan Instagram y los reproductores para 1080p). */
const ffArgs = (dir, name, fps, out) => ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, `${name}-%04d.png`),
  '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', CRF,
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', '-an', out];

const files = fs.readdirSync(here).filter((f) => f.endsWith('.html') && (!only.length || only.some((o) => f.startsWith(o)))).sort();
if (!files.length) { console.error('No hay ninguna composición con ese nombre. Primero: node brand-kit/video/_fuente/build.mjs'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });

const b = await chromium.launch();
let total = 0;
const pend = [];
for (const f of files) {
  const name = f.replace('.html', ''), V = JSON.parse(fs.readFileSync(path.join(here, f), 'utf8').match(/window\.VIDEO=(\{.*?\});/)[1]);
  const i0 = flags.desde ? Math.round(+flags.desde * V.fps) : 0, i1 = flags.hasta ? Math.min(V.frames, Math.round(+flags.hasta * V.fps)) : V.frames, tramo = i0 > 0 || i1 < V.frames;
  const dir = path.join(OUT, name);
  if (!tramo && !flags['solo-hoja']) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const p = await b.newPage({ viewport: { width: V.w, height: V.h }, deviceScaleFactor: 1 });
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.join(here, f) + '?render=1');
  await p.waitForFunction(() => window.READY === true, null, { timeout: 30000 });
  const sinFuente = await p.evaluate(() => !document.fonts.check('800 40px Onest') || !document.fonts.check('500 20px "JetBrains Mono"'));
  const todos = await p.evaluate(() => document.querySelectorAll('#stage .todo').length);
  const t = Date.now();
  for (let i = i0; i < i1 && !flags['solo-hoja']; i++) {
    // Dos cuadros de espera después de mover el reloj: uno para el estilo y otro para que el navegador pinte.
    await p.evaluate((ms) => { window.seek(ms); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, i * 1000 / V.fps);
    await p.screenshot({ path: path.join(dir, `${name}-${pad(i + 1)}.png`) });
  }
  total += flags['solo-hoja'] ? 0 : i1 - i0;
  let extra = '';
  if (flags.hoja || flags['solo-hoja']) {
    // Hoja de cuadros: uno cada medio segundo (un pulso), con su tiempo. Se arma con los PNG recién capturados.
    const cada = Math.round(V.fps / 2), cols = V.h > 1500 ? 10 : 8, tw = 216, th = Math.round(tw * V.h / V.w), pick = [];
    for (let i = Math.ceil(i0 / cada) * cada; i < i1; i += cada) pick.push(i);
    // La hoja se escribe como archivo y se abre por file:// (una página armada con setContent no puede leer imágenes del disco).
    const tmp = path.join(dir, '_hoja.html');
    fs.writeFileSync(tmp, `<body style="margin:0;background:#1a1f29;display:grid;grid-template-columns:repeat(${cols},${tw}px);gap:6px;padding:6px;font:12px ui-monospace,monospace;color:#fff">${pick.map((i) => `<div><img src="${name}-${pad(i + 1)}.png" width="${tw}" height="${th}" style="display:block"><div style="padding:3px 0 5px">${(i / V.fps).toFixed(1)} s · cuadro ${i + 1}</div></div>`).join('')}</body>`);
    const h = await b.newPage({ viewport: { width: cols * (tw + 6) + 6, height: 100 } });
    await h.goto('file://' + tmp);
    await h.waitForFunction(() => [...document.images].every((im) => im.complete && im.naturalWidth > 0));
    fs.rmSync(tmp);
    await h.screenshot({ path: path.join(OUT, `${name}-hoja${tramo ? `-${flags.desde || 0}-${flags.hasta || V.dur}` : ''}.jpg`), fullPage: true, type: 'jpeg', quality: 84 });
    await h.close();
    extra += ' + hoja';
  }
  await p.close();
  if (hasFfmpeg && !tramo && !flags['solo-hoja']) {
    const mp4 = path.join(OUT, name + '.mp4'), r = spawnSync('ffmpeg', ffArgs(dir, name, V.fps, mp4), { stdio: 'inherit' });
    if (r.status === 0) { extra += ' + mp4'; if (flags.limpiar) { fs.rmSync(dir, { recursive: true, force: true }); extra += ' (cuadros borrados)'; } } else console.error('ffmpeg falló en', name);
  }
  console.log(`${name}: ${flags['solo-hoja'] ? 0 : i1 - i0} cuadros de ${V.w}×${V.h} en ${((Date.now() - t) / 1000).toFixed(0)} s${extra}`);
  if (sinFuente) pend.push(`${name}: las tipografías no cargaron (¿sin conexión?): el texto salió con la fuente del sistema. NO usar este render.`);
  if (todos) pend.push(`${name}: tiene ${todos} dato(s) a completar (borde punteado). No publicar hasta cargarlos en _fuente/videos.mjs › DATOS.`);
  if (errs.length) pend.push(`${name}: errores de la página: ${errs.slice(0, 3).join(' | ')}`);
}
await b.close();
console.log(`\n${total} cuadros en ${path.relative(process.cwd(), OUT)}/`);
if (pend.length) console.log('\nOJO:\n- ' + pend.join('\n- '));
if (!hasFfmpeg && !flags['solo-cuadros'] && !flags['solo-hoja']) {
  const n = files[0].replace('.html', '');
  console.log(`\nNo encontré ffmpeg: quedaron las secuencias PNG.
Para tener los MP4: instalá ffmpeg (en Mac: brew install ffmpeg) y volvé a correr este script.
O armá uno a mano desde su secuencia:
  ffmpeg ${ffArgs(path.relative(process.cwd(), path.join(OUT, n)), n, 30, path.relative(process.cwd(), path.join(OUT, n + '.mp4'))).map((a) => (/[ ,=:]/.test(a) && !a.startsWith('-') ? `"${a}"` : a)).join(' ')}`);
}

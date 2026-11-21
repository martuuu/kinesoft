// MKT-2 / MKT-3 · Exporta las composiciones de video a MP4 (H.264, sin audio).
// Uso (desde la raíz del repo, donde está Playwright):
//   node brand-kit/video/render.mjs                       → los diez videos
//   node brand-kit/video/render.mjs r1 promo-prueba       → solo los que empiecen con esos nombres
//   opciones:
//     --hoja            suma una hoja de cuadros por video (uno cada medio segundo) para revisar de un vistazo
//     --cuadros         además del MP4, guarda la secuencia PNG entera (pesa: 1 a 1,5 GB por reel)
//     --solo-cuadros    no arma el MP4: solo la secuencia PNG (implica --cuadros)
//     --desde=3 --hasta=7   solo ese tramo, en segundos (para revisar un plano; con un tramo no se arma el MP4)
//     --mbps=16         bits por segundo del MP4 con el codificador de macOS (ffmpeg usa --crf)
//     --crf=20          calidad del MP4 con ffmpeg (más bajo = mejor y más pesado)
//
// Qué deja, siempre en `brand-kit/out/video/` (ignorado por git: se regenera):
//   <video>.mp4                   H.264, yuv420p, BT.709, 30 cuadros por segundo, sin audio
//   <video>-hoja.jpg              la hoja de cuadros                                (con --hoja)
//   <video>/<video>-0001.png …    la secuencia PNG                                  (con --cuadros, o si no hay codificador)
//
// Cómo captura: abre la composición, espera las tipografías y la lleva a mano al instante de cada cuadro con `seek(ms)`
// (el reloj de `_fuente/kit-video.mjs`). No graba en tiempo real: no saltea cuadros y dos corridas dan lo mismo.
//
// Con qué codifica (MKT-3, 20-nov): cada PNG va directo de la captura al codificador por un caño, sin pasar por el
// disco. Usa ffmpeg si está en el PATH; si no, en macOS compila `_fuente/png-a-mp4.swift` (AVFoundation y VideoToolbox,
// que vienen con el sistema) con `swiftc`. El ffmpeg que trae Playwright no sirve: solo sabe hacer WebM.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '../out/video');
const args = process.argv.slice(2), flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const only = args.filter((a) => !a.startsWith('--'));
const pad = (i) => String(i).padStart(4, '0');

/** El codificador: ffmpeg, el de macOS (compilado una vez) o ninguno. */
function encoder() {
  if (flags['solo-cuadros']) return null;
  if (spawnSync('ffmpeg', ['-version']).status === 0) return { kind: 'ffmpeg', args: (V, out) => ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(V.fps), '-c:v', 'png', '-i', '-',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', String(flags.crf || 20),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', '-an', out], bin: 'ffmpeg', framed: false };
  if (process.platform !== 'darwin') return null;
  const src = path.join(here, '_fuente/png-a-mp4.swift'), bin = path.join(OUT, '.bin/png-a-mp4');
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(src).mtimeMs) {
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    const r = spawnSync('swiftc', ['-O', src, '-o', bin], { stdio: 'inherit' });
    if (r.status !== 0) { console.error('No pude compilar el codificador de macOS (¿faltan las herramientas de línea de comandos de Xcode?).'); return null; }
  }
  // 16 Mb/s: el grano de la Bruma se ve con 12 y se lava con 8 (medido el 20-nov). Instagram lo recomprime igual.
  return { kind: 'macOS', args: (V, out) => [out, String(V.w), String(V.h), String(V.fps), String(Math.round(+(flags.mbps || 16) * 1e6))], bin, framed: true };
}

const files = fs.readdirSync(here).filter((f) => f.endsWith('.html') && (!only.length || only.some((o) => f.startsWith(o)))).sort();
if (!files.length) { console.error('No hay ninguna composición con ese nombre. Primero: node brand-kit/video/_fuente/build.mjs'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const ENC = encoder();
const keep = !!(flags.cuadros || flags['solo-cuadros'] || !ENC);

const b = await chromium.launch();
let total = 0;
const pend = [];
for (const f of files) {
  const name = f.replace('.html', ''), V = JSON.parse(fs.readFileSync(path.join(here, f), 'utf8').match(/window\.VIDEO=(\{.*?\});/)[1]);
  const i0 = flags.desde ? Math.round(+flags.desde * V.fps) : 0, i1 = flags.hasta ? Math.min(V.frames, Math.round(+flags.hasta * V.fps)) : V.frames, tramo = i0 > 0 || i1 < V.frames;
  const dir = path.join(OUT, name), cada = Math.round(V.fps / 2);
  fs.rmSync(dir, { recursive: true, force: true });
  if (keep || flags.hoja) fs.mkdirSync(dir, { recursive: true });
  const p = await b.newPage({ viewport: { width: V.w, height: V.h }, deviceScaleFactor: 1 });
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.join(here, f) + '?render=1');
  await p.waitForFunction(() => window.READY === true, null, { timeout: 30000 });
  // MKT-3: el primer cuadro capturado salía a medio pintar (el SVG de A5 o el contador todavía sin dibujar). Con el
  // aire del principio ese cuadro se ve medio segundo: antes de capturar se recorre un segundo y se vuelve a 0.
  await p.evaluate(async () => { for (let ms = 0; ms <= 1000; ms += 100) { window.seek(ms); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); } window.seek(0); await new Promise((r) => setTimeout(r, 300)); });
  const sinFuente = await p.evaluate(() => !document.fonts.check('800 40px Onest') || !document.fonts.check('500 20px "JetBrains Mono"'));
  const todos = await p.evaluate(() => document.querySelectorAll('#stage .todo').length);
  const mp4 = path.join(OUT, name + '.mp4');
  let enc = null, encDone = null;
  if (ENC && !tramo) {
    enc = spawn(ENC.bin, ENC.args(V, mp4), { stdio: ['pipe', 'ignore', 'inherit'] });
    encDone = new Promise((res) => enc.on('close', (code) => res(code)));
  }
  const send = async (buf) => {
    const parts = ENC.framed ? [Buffer.from([buf.length >>> 24, (buf.length >>> 16) & 255, (buf.length >>> 8) & 255, buf.length & 255]), buf] : [buf];
    for (const part of parts) if (!enc.stdin.write(part)) await new Promise((r) => enc.stdin.once('drain', r));
  };
  const t = Date.now();
  for (let i = i0; i < i1; i++) {
    // Dos cuadros de espera después de mover el reloj: uno para el estilo y otro para que el navegador pinte.
    await p.evaluate((ms) => { window.seek(ms); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, i * 1000 / V.fps);
    const png = await p.screenshot();
    if (enc) await send(png);
    if (keep || (flags.hoja && i % cada === 0)) fs.writeFileSync(path.join(dir, `${name}-${pad(i + 1)}.png`), png);
  }
  total += i1 - i0;
  let extra = '';
  if (enc) {
    enc.stdin.end();
    const code = await encDone;
    // Algunos entornos con sandbox dejan una copia `<video>.mp4.sb-…` al mover el archivo terminado: no sirve de nada.
    // Se borra DESPUÉS de que el codificador cerró (mientras escribe, esa copia es el archivo en curso).
    for (const x of fs.readdirSync(OUT)) if (x.startsWith(name + '.mp4.sb-')) fs.rmSync(path.join(OUT, x), { force: true });
    if (code === 0 && fs.statSync(mp4).size > 0) extra += ` + mp4 (${ENC.kind}, ${(fs.statSync(mp4).size / 1048576).toFixed(1)} MB)`; else pend.push(`${name}: el codificador (${ENC.kind}) falló: no hay MP4.`);
  }
  if (flags.hoja) {
    // Hoja de cuadros: uno cada medio segundo (un pulso), con su tiempo.
    const cols = V.h > 1500 ? 10 : 8, tw = 216, th = Math.round(tw * V.h / V.w), pick = [];
    for (let i = Math.ceil(i0 / cada) * cada; i < i1; i += cada) pick.push(i);
    // La hoja se escribe como archivo y se abre por file:// (una página armada con setContent no puede leer imágenes del disco).
    const tmp = path.join(dir, '_hoja.html');
    fs.writeFileSync(tmp, `<body style="margin:0;background:#1a1f29;display:grid;grid-template-columns:repeat(${cols},${tw}px);gap:6px;padding:6px;font:12px ui-monospace,monospace;color:#fff">${pick.map((i) => `<div><img src="${name}-${pad(i + 1)}.png" width="${tw}" height="${th}" style="display:block"><div style="padding:3px 0 5px">${(i / V.fps).toFixed(1)} s · cuadro ${i + 1}</div></div>`).join('')}</body>`);
    const h = await b.newPage({ viewport: { width: cols * (tw + 6) + 6, height: 100 } });
    await h.goto('file://' + tmp);
    await h.waitForFunction(() => [...document.images].every((im) => im.complete && im.naturalWidth > 0));
    await h.screenshot({ path: path.join(OUT, `${name}-hoja${tramo ? `-${flags.desde || 0}-${flags.hasta || V.dur}` : ''}.jpg`), fullPage: true, type: 'jpeg', quality: 84 });
    await h.close();
    extra += ' + hoja';
    if (!keep) fs.rmSync(dir, { recursive: true, force: true }); else fs.rmSync(tmp);
  }
  await p.close();
  console.log(`${name}: ${i1 - i0} cuadros de ${V.w}×${V.h} (${(V.frames / V.fps).toFixed(1)} s) en ${((Date.now() - t) / 1000).toFixed(0)} s${extra}`);
  if (sinFuente) pend.push(`${name}: las tipografías no cargaron (¿sin conexión?): el texto salió con la fuente del sistema. NO usar este render.`);
  if (todos) pend.push(`${name}: tiene ${todos} dato(s) a completar (borde punteado). No publicar hasta cargarlos en _fuente/videos.mjs › DATOS.`);
  if (errs.length) pend.push(`${name}: errores de la página: ${errs.slice(0, 3).join(' | ')}`);
}
await b.close();
console.log(`\n${total} cuadros · ${path.relative(process.cwd(), OUT)}/`);
if (pend.length) console.log('\nOJO:\n- ' + pend.join('\n- '));
if (!ENC && !flags['solo-cuadros']) console.log('\nNo encontré con qué armar el MP4 (ni ffmpeg ni swiftc): quedaron las secuencias PNG. Ver video/README.md §3.');

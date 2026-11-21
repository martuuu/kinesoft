// MKT-2 · Arma las composiciones de video, sus cortes y el prototipo para verlas.
// Uso (desde la raíz del repo):  node brand-kit/video/_fuente/build.mjs
//
// Qué escribe:
//   brand-kit/video/<video>.html             una composición por video, autocontenida (solo sale a buscar las tipografías)
//   brand-kit/video/cortes/<video>.json      los cortes y acentos de cada una, para calzar la música
//   brand-kit/prototipos/mkt-2-videos/index.html   todas reproduciéndose en loop, con pausa y barra
//
// Cada composición es una línea de tiempo determinística: `seek(ms)` (o `?t=ms` en la dirección) la lleva a un instante.
// `render.mjs` la captura cuadro por cuadro. Cómo funciona el reloj: `kit-video.mjs`. Qué dice cada video: `videos.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KIT, CSS, ENGINE, FPS } from './kit-video.mjs';
import { videos, DATOS } from './videos.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..'), PROTO = path.join(here, '../../prototipos/mkt-2-videos');
const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Onest:wght@400..800&display=block" rel="stylesheet">';
const r2 = (v) => Math.round(v * 100) / 100;
const tc = (t) => { const f = Math.round(t * FPS), s = Math.floor(f / FPS); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}:${String(f % FPS).padStart(2, '0')}`; };

const page = (v) => `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${v.name} · ${v.fmtTxt} · ${v.dur} s · Consultorio Online</title>
<!-- Generado por brand-kit/video/_fuente/build.mjs: no editar a mano. -->
${FONTS}
<style>${KIT}</style>
<style>${CSS}
${v.ov.map((o) => o.css).join('\n')}
${v.kf}</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="co-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f4fbe"/><stop offset="1" stop-color="#5e92cc"/></linearGradient></defs></svg>
<div id="fit"><div id="stage" class="v-st ${v.cls}">
${v.shots.map((s) => s.html).join('\n')}
${v.ov.map((o) => o.html).join('\n')}
<div class="v-guide"></div>
</div></div>
<script>window.VIDEO=${JSON.stringify({ id: v.id, name: v.name, w: v.W, h: v.H, dur: v.dur, cdur: v.cdur, pre: v.pre, fps: v.fps, frames: v.frames })};</script>
<script>${ENGINE}</script>
</body>
</html>
`;

/** Cortes de un video: cada plano es un «corte»; lo que cambia dentro de un plano, un «acento»; A5, A6 y el iris, «marca». */
function cortes(v) {
  const list = [...v.marcas.map(([t, tipo, que]) => ({ t, tipo, que }))];
  for (const s of v.shots) {
    // El primer plano de un reel arranca debajo de A5 (se ve cuando abre el iris): no es un corte que se vea.
    // En una promo, el primer plano está desde el cuadro 0 (quieto durante el aire): donde empieza es un acento.
    if (s !== v.shots[0]) list.push({ t: s.at, tipo: 'corte', que: s.que });
    else if (v.tipo !== 'reel') list.push({ t: s.at, tipo: 'acento', que: 'Empieza a moverse · ' + s.que });
    for (const [t, que] of s.acc) list.push({ t, tipo: 'acento', que });
  }
  list.sort((a, b) => a.t - b.t || (a.tipo === 'corte' ? -1 : 1));
  return {
    video: v.id, nombre: v.name, formato: `${v.W}x${v.H}`, cuadros_por_segundo: v.fps, duracion_s: v.dur, cuadros: v.frames,
    bpm: 120, pulso_s: .5, pulsos: v.dur / .5, aire_inicio_s: v.pre, aire_final_s: v.post,
    nota: 'Todos los tiempos caen en un pulso (0,5 s) o en un medio pulso (0,25 s) de 120 BPM. «corte» = cambia el plano; «acento» = cambia algo adentro del plano; «marca» = animación del logo (A5, A6, C2); «aire» = cuadro quieto al principio y al final, para que la música entre y salga con un fundido sin cortar nada.',
    leyenda: v.ley ? { desde_s: v.ley[0], hasta_s: v.ley[1], segundos: r2(v.ley[1] - v.ley[0]) } : null,
    cortes: list.map((c) => ({ t: c.t, cuadro: Math.round(c.t * v.fps), codigo: tc(c.t), pulso: r2(c.t / .5 + 1), tipo: c.tipo, que: c.que })),
  };
}

// ── Prototipo ────────────────────────────────────────────────────────────────
const PCSS = `
body{background:var(--bg-claro);color:var(--navy-900);font-size:17px}
.pg{max-width:1500px;margin-inline:auto;padding:clamp(28px,5vw,72px) var(--gut)}
.pg-hd{display:grid;gap:20px;max-width:920px;margin-bottom:clamp(36px,5vw,70px)}
.note{font-size:15.5px;line-height:1.5;color:var(--navy-500);max-width:62em}.note b{color:var(--navy-900)}
.pg code{font-family:var(--mono);font-size:.88em;color:var(--navy-700)}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.tog{display:inline-flex;align-items:center;gap:10px;font-size:14px;font-weight:700;color:var(--sky-700);padding:9px 16px;border-radius:999px;border:1.5px solid rgba(31,79,190,.3)}
.tog[aria-pressed=true]{background:var(--sky-700);color:#fff;border-color:var(--sky-700)}
.sec2{border-top:3px solid var(--navy-900);padding:34px 0 clamp(50px,6vw,90px);display:grid;gap:30px}
.sec2>header{display:grid;gap:14px;max-width:840px}
.wall{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:44px 30px;align-items:start}
.wall.feed{grid-template-columns:repeat(auto-fill,minmax(340px,1fr))}
.pl{display:grid;gap:14px;min-width:0}
.pl-fr{position:relative;border-radius:30px;overflow:hidden;background:#0f1e33;box-shadow:0 0 0 7px #0b1626,0 30px 70px rgba(15,30,51,.22);margin:7px}
.pl-fr iframe{position:absolute;inset:0;width:100%;height:100%;border:0;display:block}
.pl-c{display:grid;grid-template-columns:auto auto 1fr auto auto;gap:8px;align-items:center}
.pl-b{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;background:var(--navy-900);color:#fff;font-size:13px;font-weight:700}
.pl-b.gh{background:none;color:var(--navy-700);box-shadow:inset 0 0 0 1.5px rgba(15,30,51,.2);font-family:var(--mono);font-size:11px}
.pl-t{position:relative;height:38px;display:grid;align-items:center}
.pl-t input{width:100%;margin:0;accent-color:var(--sky-700);position:relative;z-index:1}
.pl-k{position:absolute;inset:auto 8px 2px 8px;height:7px;pointer-events:none}
.pl-k i{position:absolute;bottom:0;width:2px;height:4px;background:rgba(15,30,51,.3);translate:-1px 0}
.pl-k i.corte{height:7px;background:var(--navy-900)}.pl-k i.marca{height:7px;background:var(--lime-500);width:3px}
.pl-o{font-family:var(--mono);font-size:12px;color:var(--navy-500);min-width:86px;text-align:right;white-space:nowrap}
.pl figcaption{display:grid;gap:4px}
.pl figcaption b{font-size:17px;font-weight:700;letter-spacing:-.02em;line-height:1.2}
.pl figcaption span{font-family:var(--mono);font-size:11.5px;letter-spacing:.04em;text-transform:uppercase;color:var(--navy-300)}
.pl figcaption a{font-size:13.5px;font-weight:600;color:var(--sky-700);text-decoration:underline;text-underline-offset:3px;justify-self:start}
.pl-q{font-size:13.5px;line-height:1.4;color:var(--navy-500);min-height:2.8em}
.ley-k{display:inline-flex;gap:14px;flex-wrap:wrap;font-size:13px;color:var(--navy-500)}
.ley-k i{display:inline-block;width:3px;height:9px;margin-right:6px;vertical-align:-1px;background:var(--navy-900)}.ley-k i.m{background:var(--lime-500)}.ley-k i.a{background:rgba(15,30,51,.3);height:5px}
`;
const PJS = `
const fmt = (ms) => (ms / 1000).toFixed(1).replace('.', ',') + ' s';
const P = [...document.querySelectorAll('.pl')].map((el) => {
  const p = { el, fr: el.querySelector('iframe'), dur: +el.dataset.dur * 1000, cuts: JSON.parse(el.dataset.cuts), t: 0, playing: true, vis: false, ready: false, dirty: true,
    btn: el.querySelector('.pl-play'), range: el.querySelector('input'), out: el.querySelector('.pl-o'), que: el.querySelector('.pl-q') };
  const set = (on) => { p.playing = on; p.btn.textContent = on ? '❚❚' : '▶'; p.btn.setAttribute('aria-label', on ? 'Pausar' : 'Reproducir'); };
  p.set = set;
  p.btn.addEventListener('click', () => set(!p.playing));
  p.range.addEventListener('input', () => { set(false); p.t = +p.range.value; p.dirty = true; });
  // Adelantar y volver de a un pulso (0,5 s): cae siempre sobre un corte o un acento.
  el.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => { set(false); p.t = Math.max(0, Math.min(p.dur - 34, (Math.round(p.t / 500) + +b.dataset.step) * 500)); p.dirty = true; }));
  return p;
});
addEventListener('message', (e) => { if (e.data && e.data.mkt2 === 'ready') { const p = P.find((x) => x.el.dataset.id === e.data.id); if (p) { p.ready = true; p.dirty = true; } } });
const io = new IntersectionObserver((es) => es.forEach((e) => { const p = P.find((x) => x.el === e.target); p.vis = e.isIntersecting; p.dirty = true; }), { rootMargin: '200px' });
P.forEach((p) => io.observe(p.el));
let last = performance.now();
// Un solo reloj para todos: el prototipo le dice a cada composición en qué instante está (30 veces por segundo).
function loop(ts) {
  const dt = Math.min(100, ts - last); last = ts;
  for (const p of P) {
    if (!p.ready || !p.vis) continue;
    if (p.playing) p.t = (p.t + dt) % p.dur;
    if (p.playing || p.dirty) {
      p.fr.contentWindow.postMessage({ cmd: 'seek', t: p.t }, '*');
      p.range.value = p.t; p.out.textContent = fmt(p.t) + ' / ' + fmt(p.dur);
      let c = p.cuts[0]; for (const k of p.cuts) if (k.t * 1000 <= p.t + 1) c = k;
      if (c && p.que.dataset.k !== String(c.t)) { p.que.dataset.k = c.t; p.que.textContent = c.que; }
      p.dirty = false;
    }
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
const all = document.getElementById('all'), safe = document.getElementById('safe');
all.addEventListener('click', () => { const on = all.getAttribute('aria-pressed') === 'true'; all.setAttribute('aria-pressed', !on); all.textContent = on ? 'Pausar todos' : 'Reproducir todos'; P.forEach((p) => p.set(on)); });
safe.addEventListener('click', () => { const on = safe.getAttribute('aria-pressed') !== 'true'; safe.setAttribute('aria-pressed', on); P.forEach((p) => p.fr.contentWindow.postMessage({ cmd: 'safe', on }, '*')); });
`;
const player = (v, c) => `<figure class="pl" data-id="${v.id}" data-dur="${v.dur}" data-cuts='${JSON.stringify(c.cortes.map((k) => ({ t: k.t, que: k.que }))).replaceAll("'", '&#39;')}'>
  <div class="pl-fr" style="aspect-ratio:${v.W}/${v.H}"><iframe src="../../video/${v.id}.html?embed=1" title="${v.name}" loading="lazy"></iframe></div>
  <div class="pl-c"><button class="pl-b pl-play" type="button" aria-label="Pausar">❚❚</button><button class="pl-b gh" type="button" data-step="-1" aria-label="Volver un pulso">−½</button>
    <div class="pl-t"><input type="range" min="0" max="${v.dur * 1000 - 34}" step="${r2(1000 / v.fps)}" value="0" aria-label="Línea de tiempo"><div class="pl-k">${c.cortes.map((k) => `<i class="${k.tipo}" style="left:${r2(k.t / v.dur * 100)}%"></i>`).join('')}</div></div>
    <button class="pl-b gh" type="button" data-step="1" aria-label="Adelantar un pulso">+½</button><span class="pl-o">0,0 s</span></div>
  <figcaption><b>${v.name}</b><span>${v.fmtTxt} · ${v.W} × ${v.H} · ${String(v.dur).replace('.', ',')} s · ${v.frames} cuadros${v.ley ? ` · leyenda ${String(r2(v.ley[1] - v.ley[0])).replace('.', ',')} s` : ''}</span><p class="pl-q"></p><a href="../../video/${v.id}.html" target="_blank" rel="noopener">Abrirla sola</a></figcaption>
</figure>`;

const proto = (V, C) => {
  const sec = (tipo) => V.map((v, i) => [v, C[i]]).filter(([v]) => v.tipo === tipo).map(([v, c]) => player(v, c)).join('\n');
  return `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MKT-2 · Videos cortos: reels y promos · Consultorio Online</title>
<meta name="robots" content="noindex">
<!-- Generado por brand-kit/video/_fuente/build.mjs: no editar a mano. -->
${FONTS.replace('display=block', 'display=swap')}
<style>${KIT}</style>
<style>${PCSS}</style>
</head>
<body class="t-claro">
<div class="pg">
<header class="pg-hd">
  <span class="mono kick">MKT-2 · Prototipo para aprobar</span>
  <h1 class="d2">Videos cortos: reels y promos<i class="fin"></i></h1>
  <p class="lead">Los tres reels del plan, cuatro promos de 16 segundos y tres versiones 4:5 para el feed, con la estética de la grilla B (Ondas sobre Navy) y las escenas de producto. Son HTML animado: se ven acá antes de exportar.</p>
  <p class="note"><b>No tienen sonido:</b> la música se suma después (cómo, en <code>brand-kit/video/README.md</code>). Todos los cortes caen cada medio segundo, a 120 pulsos por minuto: las marcas debajo de cada barra son los cortes (negro), los cambios adentro de un plano (gris) y las animaciones del logo (lima). Lo que tiene <span class="todo">borde punteado</span> es un dato a completar (fechas de la oferta), no diseño.</p>
  <div class="bar"><button class="tog" id="all" type="button" aria-pressed="false">Pausar todos</button><button class="tog" id="safe" type="button" aria-pressed="false">Mostrar zona segura</button>
  <span class="ley-k"><span><i></i>corte</span><span><i class="a"></i>acento</span><span><i class="m"></i>logo</span></span></div>
</header>
<section class="sec2" id="reels">
  <header><span class="mono kick">1 · Reels · 9:16</span><h2 class="d3">Los tres reels<i class="fin"></i></h2>
  <p class="note">Abren con A5 (el gancho va escrito desde el primer cuadro) y cierran con A6; el de datos cierra con C2. R1 nombra la prueba gratis: la leyenda se ve los últimos 6,5 segundos.</p></header>
  <div class="wall">${sec('reel')}</div>
</section>
<section class="sec2" id="promos">
  <header><span class="mono kick">2 · Promos · 9:16</span><h2 class="d3">Cuatro promos cortas<i class="fin"></i></h2>
  <p class="note">Para historias y reels de 16 segundos. La oferta y la prueba gratis llevan la leyenda todo el video. En 9:16 la banda de la leyenda llega hasta el pie y el texto queda arriba, donde no lo tapa la interfaz de Instagram.</p></header>
  <div class="wall">${sec('promo')}</div>
</section>
<section class="sec2" id="feed">
  <header><span class="mono kick">3 · Feed · 4:5</span><h2 class="d3">Tres versiones para el feed<i class="fin"></i></h2>
  <p class="note">Las mismas promos recompuestas a 1080 × 1350, con la zona segura del feed y la banda de leyenda de las piezas.</p></header>
  <div class="wall feed">${sec('feed')}</div>
</section>
</div>
<script>${PJS}</script>
</body>
</html>
`;
};

// ── Escribir ─────────────────────────────────────────────────────────────────
const V = videos(), C = V.map(cortes);
fs.mkdirSync(path.join(OUT, 'cortes'), { recursive: true });
fs.mkdirSync(PROTO, { recursive: true });
// Lo que ya no corresponde a ningún video se borra (un video renombrado no deja su HTML viejo dando vueltas).
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.html') && !V.some((v) => v.id + '.html' === f)) fs.rmSync(path.join(OUT, f));
for (const f of fs.readdirSync(path.join(OUT, 'cortes'))) if (!V.some((v) => v.id + '.json' === f)) fs.rmSync(path.join(OUT, 'cortes', f));
V.forEach((v, i) => {
  const html = page(v);
  fs.writeFileSync(path.join(OUT, v.id + '.html'), html);
  fs.writeFileSync(path.join(OUT, 'cortes', v.id + '.json'), JSON.stringify(C[i], null, 2) + '\n');
  const todos = (html.match(/class="todo"/g) || []).length;
  console.log(`${v.id.padEnd(34)} ${v.fmtTxt.padEnd(5)} ${String(v.dur).padStart(5)} s  ${String(v.frames).padStart(4)} cuadros  ${C[i].cortes.length} marcas  ${(html.length / 1024).toFixed(0)} kB${todos ? `  · ${todos} dato(s) a completar` : ''}`);
});
fs.writeFileSync(path.join(PROTO, 'index.html'), proto(V, C));
console.log(`\nprototipos/mkt-2-videos/index.html · dominio: ${DATOS.web}${DATOS.ofertaHasta ? '' : ' · faltan las fechas de la oferta (videos.mjs › DATOS)'}`);

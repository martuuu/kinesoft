// MKT-1 · Animaciones oficiales del logo (decisión 10 de GA) como SVG animados autocontenidos, más `index.html`.
// Uso: node brand-kit/logo-motion/build.mjs   (no necesita Playwright; `render.mjs` es el que exporta video o cuadros)
//
// Son un PORTE de las piezas aprobadas en LAB-1 y LAB-4 (`prototipos/lab-4-sistema/_fuente/kit.css` y `sistema.mjs`):
// mismos tiempos, mismas curvas. Allá son HTML + CSS dentro de una página; acá cada una es un SVG suelto, con su CSS
// adentro, que se puede abrir, poner en un <img> o capturar cuadro a cuadro.
// Diferencias con el original, a propósito:
//  - A5 y A6 dejan TRANSPARENTE la zona del video (allá había un cartel «acá va tu video»): van encima del video.
//  - A6 en 9:16 achica el nombre para que entre en 1080 de ancho (el original solo existía en 16:9).
//  - C1 y C2 usan el nombre trazado (el de `logo/svg/lockup-color.svg`), no texto vivo: no dependen de tener Onest
//    instalada. Por eso en C2 las letras suben sin cambiar de peso (el original pasaba de 200 a 700 con la variable).
//  - La dirección web de A6 sí es texto (`WEB`, abajo). 25-nov: vacía por decisión de Martin (la dirección debajo del
//    logo «queda horrible»); con `WEB` vacía, A6 no lleva el renglón. Si algún día vuelve, se carga acá.
// Con «reducir movimiento» activado, cada SVG muestra su estado final quieto.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Dirección que muestra el cierre A6. PENDIENTE: es la de los prototipos de LAB-4; confirmar el dominio final. */
export const WEB = '';

const n = (v) => Math.round(v * 100) / 100;
const CALMA = 'cubic-bezier(.4,0,.2,1)', TRAZO = 'cubic-bezier(.62,.03,.18,1)', RESORTE = 'cubic-bezier(.3,1.45,.45,1)', SALIDA = 'cubic-bezier(.16,1,.3,1)';
const SKY = '<linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f4fbe"/><stop offset="1" stop-color="#5e92cc"/></linearGradient>';
// El glifo, con el origen en el centro de la C (29,4 · 30 de la baldosa de 60): así la pluma y la órbita giran sobre 0 0.
const GLYPH = '<g transform="translate(29.4 30)"><g class="lg-spin"><path class="lg-c" d="M6.88 -9.83A12 12 0 1 0 6.88 9.83"/><g class="lg-pen"><g class="lg-tip"><circle class="lg-halo" cx="12" cy="0" r="4.4"/><circle class="lg-dot" cx="12" cy="0" r="4.4"/></g></g></g></g>';
// `--a` = grados que recorrió la pluma (0 → 305): de ahí salen el largo dibujado de la C, el giro del punto y su tamaño.
const LG = `@property --a{syntax:"<number>";inherits:true;initial-value:305}
.lg-tile{transform-origin:30px 30px}
.lg-c{fill:none;stroke:#fff;stroke-linecap:round;stroke-width:6.5;stroke-dasharray:52.36 200;stroke-dashoffset:max(0px,calc(54.36px - var(--a)*.20944px))}
.lg-dot{fill:#c8f564}
.lg-halo{fill:none;stroke:#c8f564;stroke-width:1.3;opacity:0}
.lg-pen,.lg-spin{transform-origin:0 0}
.lg-pen{transform:rotate(calc((305 - var(--a))*1deg))}
.lg-tip{transform-origin:12px 0;transform:scale(clamp(.74,calc(.74 + (var(--a) - 262)*.00605),1))}
.lg-dot,.lg-halo{transform-origin:12px 0}`;
const KF = `@keyframes tile-in{0%{opacity:0;scale:.78}45%{opacity:1}100%{opacity:1;scale:1}}
@keyframes tile-tap{0%{scale:1}36%{scale:1.04}100%{scale:1}}
@keyframes pen-a{0%{--a:0;animation-timing-function:${CALMA}}9%{--a:-7;animation-timing-function:${TRAZO}}87%{--a:310;animation-timing-function:${CALMA}}100%{--a:305}}
@keyframes dot-in{0%{scale:0}100%{scale:1}}
@keyframes dot-pop{0%{scale:1}28%{scale:1.24}60%{scale:.95}100%{scale:1}}
@keyframes halo-out{0%{opacity:.65;scale:1}100%{opacity:0;scale:2.7}}`;

const svg = ({ vb, w, h, title, dur, css, anim, defs = '', body }) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${w}" height="${h}" role="img" aria-label="Consultorio Online" data-dur="${dur}">
<title>Consultorio Online · ${title}</title>
<style><![CDATA[
${css}
@media (prefers-reduced-motion:no-preference){
${anim}
}
]]></style>
${defs ? `<defs>${defs}</defs>\n` : ''}${body}
</svg>
`;
const TILE = '<rect class="lg-tile" width="60" height="60" rx="17.5" fill="url(#sky)"/>';

const out = {};

// ── A1 · Entrada: trazo y cierre (2,1 s, una vez) ─────────────────────────
out['a1-entrada.svg'] = svg({
  vb: '-6 -6 72 72', w: 1080, h: 1080, dur: 2.6, title: 'A1 · entrada: el punto dibuja la C y la cierra (2,1 s, una vez)', defs: SKY,
  css: LG + '\n' + KF,
  anim: `.lg-tile{animation:tile-in .7s cubic-bezier(.3,1.2,.4,1) both,tile-tap .5s ${CALMA} 1.58s}
.lg{animation:pen-a 1.3s .36s both}
.lg-dot{animation:dot-in .3s ${RESORTE} .16s both,dot-pop .55s ${CALMA} 1.56s}
.lg-halo{animation:halo-out .95s ${SALIDA} 1.6s}`,
  body: `<g class="lg">${TILE}${GLYPH}</g>`,
});

// ── A2 · Latido (2,9 s, loop): dos pulsos y un aro que se va ───────────────
out['a2-latido.svg'] = svg({
  vb: '-6 -6 72 72', w: 1080, h: 1080, dur: 2.9, title: 'A2 · latido: dos pulsos y un aro que se va (2,9 s, en loop)', defs: SKY,
  css: LG + `\n@keyframes latido{0%,34%,100%{scale:1}7%{scale:1.2}14%{scale:.98}21%{scale:1.11}}
@keyframes latido-halo{0%,6%{opacity:0;scale:1}9%{opacity:.6;scale:1.1}48%,100%{opacity:0;scale:2.7}}`,
  anim: `.lg-dot{animation:latido 2.9s ${CALMA} infinite}
.lg-halo{animation:latido-halo 2.9s ${SALIDA} infinite}`,
  body: `<g class="lg">${TILE}${GLYPH}</g>`,
});

// ── A4 · Carga: el punto guía y la C lo sigue (1,5 s, loop) ────────────────
const A4 = `@keyframes orbita{0%{rotate:0deg}100%{rotate:360deg}}
@keyframes orbita-cola{0%,100%{stroke-dasharray:52.36 200}46%{stroke-dasharray:35 200}}
@keyframes orbita-punto{0%,100%{rotate:0deg}46%{rotate:22deg}}`;
const A4_ANIM = `.lg-c{animation:orbita-cola 1.5s cubic-bezier(.45,0,.55,1) infinite}
.lg-spin{animation:orbita 1.5s cubic-bezier(.5,.12,.42,.9) infinite}
.lg-pen{animation:orbita-punto 1.5s cubic-bezier(.45,0,.55,1) infinite}`;
out['a4-carga.svg'] = svg({ vb: '-6 -6 72 72', w: 1080, h: 1080, dur: 1.5, title: 'A4 · carga, con baldosa (1,5 s, en loop)', defs: SKY, css: LG + '\n' + A4, anim: A4_ANIM, body: `<g class="lg">${TILE}${GLYPH}</g>` });
for (const [tone, c, dot, where] of [['claro', '#1f4fbe', '#8ecc30', 'fondos claros'], ['oscuro', '#ffffff', '#c8f564', 'fondos Sky y Navy']]) {
  out[`a4-carga-suelto-${tone}.svg`] = svg({
    vb: '10.4 11 38 38', w: 1080, h: 1080, dur: 1.5, title: `A4 · carga, sin baldosa, para ${where} (1,5 s, en loop)`,
    css: LG + `\n.lg-c{stroke:${c}}.lg-dot{fill:${dot}}\n` + A4, anim: A4_ANIM, body: `<g class="lg">${GLYPH}</g>`,
  });
}

// ── A5 / A6 · apertura y cierre de video ───────────────────────────────────
// El sello mide 356 px de lado (18 % del lado corto × 1,83, como en LAB-1) en los dos formatos. El aro lima nace o muere
// en el punto del logo; lo que queda adentro del aro es transparente: ahí se ve el video.
const KS = 356.4 / 60;
function reel(W, H) {
  const cx = W / 2, cy = H / 2, dx = n(cx + 11.4 * KS), R = n(.66 * Math.max(W, H));
  const L = W * .2588 + H * .9659, ux = .2588 * L / 2, uy = .9659 * L / 2; // degradé App a 165°
  const defs = SKY
    + `<linearGradient id="app" gradientUnits="userSpaceOnUse" x1="${n(cx - ux)}" y1="${n(cy - uy)}" x2="${n(cx + ux)}" y2="${n(cy + uy)}"><stop offset="0" stop-color="#c7dbef"/><stop offset=".35" stop-color="#e5eef8"/><stop offset="1" stop-color="#f2f6fc"/></linearGradient>`
    + `<mask id="fuera" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/><circle class="r1" cx="${dx}" cy="${cy}" r="${R}" fill="#000"/></mask>`
    + `<mask id="aro" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/><circle class="r2" cx="${dx}" cy="${cy}" r="${R}" fill="#000"/></mask>`;
  const css = `.r1,.r2{transform-origin:${dx}px ${cy}px}\n.field{transform-origin:30px 30px}`;
  // La máscara va en un grupo quieto: puesta en el círculo, se escalaba con él (una máscara vive en el espacio del
  // elemento que la usa, transformaciones incluidas) y el aro salía rectangular.
  const ring = `<g mask="url(#aro)"><circle class="r1" cx="${dx}" cy="${cy}" r="${R}" fill="#c8f564"/></g>`;
  const start = `translate(${n(cx - 30 * KS)}px,${n(cy - 30 * KS)}px) scale(${n(KS)})`;
  return { cx, cy, defs, css, ring, start };
}
const FIELD = '<rect class="field" width="60" height="60" rx="17.5" fill="url(#sky)"/>';
const FIELD_KF = `@keyframes field-in{0%{scale:13;animation-timing-function:cubic-bezier(.7,0,.2,1)}74%{scale:.93;animation-timing-function:${CALMA}}100%{scale:1}}`;

for (const [fmt, W, H] of [['16x9', 1920, 1080], ['9x16', 1080, 1920]]) {
  const r = reel(W, H);
  // A5 · Apertura (3,7 s): la pantalla es la baldosa, se encoge al sello y el punto se abre como un iris.
  out[`a5-apertura-${fmt}.svg`] = svg({
    vb: `0 0 ${W} ${H}`, w: W, h: H, dur: 3.8, title: `A5 · apertura de video ${fmt.replace('x', ':')} (3,7 s, una vez; el video va debajo)`, defs: r.defs,
    css: LG + '\n' + KF + '\n' + r.css + `\n.lock{transform:${r.start}}\n.r1,.r2{scale:1}\n` + FIELD_KF + `
@keyframes iris{0%{scale:0}100%{scale:1}}
@keyframes toma-aire{0%{scale:1}100%{scale:.8}}`,
    anim: `.field{animation:field-in .85s linear 1.5s both}
.lg{animation:pen-a 1.2s .34s both}
.lg-dot{animation:dot-in .3s ${RESORTE} .12s both,dot-pop .55s ${CALMA} 1.46s,toma-aire .32s ${CALMA} 2.36s forwards}
.lg-halo{animation:halo-out .9s ${SALIDA} 1.5s}
.r1{animation:iris .85s cubic-bezier(.72,0,.22,1) 2.66s both}
.r2{animation:iris .85s cubic-bezier(.72,0,.22,1) 2.84s both}`,
    body: `${r.ring}\n<g mask="url(#fuera)"><rect width="${W}" height="${H}" fill="url(#app)"/><g class="lock">${FIELD}<g class="lg">${GLYPH}</g></g></g>`,
  });
}

// ── Nombre trazado (de logo/svg/lockup-color.svg) ─────────────────────────
const lockup = fs.readFileSync(path.join(here, '../logo/svg/lockup-color.svg'), 'utf8');
const LOCK_W = Number(lockup.match(/viewBox="0 0 (\d+) 60"/)[1]);
const [D1, D2] = [...lockup.matchAll(/<path fill="#[0-9a-f]{6}" d="([^"]+)"/g)].map((m) => m[1]);
/** Parte un trazado en letras: junta los contornos que se pisan en x (la o y su hueco, la i y su punto). */
function letters(d) {
  const subs = d.split(/(?=M)/).filter(Boolean).map((s) => {
    const nums = s.match(/-?\d+(?:\.\d+)?/g).map(Number), xs = nums.filter((_, i) => i % 2 === 0), ys = nums.filter((_, i) => i % 2 === 1);
    return { d: s, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }).sort((a, b) => a.x0 - b.x0);
  const g = [];
  for (const s of subs) { const l = g[g.length - 1]; if (l && s.x0 < l.x1 - .4) { l.d += s.d; l.x1 = Math.max(l.x1, s.x1); l.y0 = Math.min(l.y0, s.y0); l.y1 = Math.max(l.y1, s.y1); } else g.push({ ...s }); }
  return g;
}
const G1 = letters(D1), G2 = letters(D2);
if (G1.length !== 11 || G2.length !== 6) throw new Error(`El nombre no se partió en letras como se esperaba (${G1.length} y ${G2.length}; tenían que ser 11 y 6)`);
const X0 = G1[0].x0, X1 = G2[5].x1, BASE = 42, EM = 36; // base de la línea y cuerpo del nombre en el lockup de 60
const TONES = { claro: ['#0f1e33', '#1f4fbe', '#8ecc30', 'fondos claros'], oscuro: ['#ffffff', '#b5cfec', '#c8f564', 'fondos Sky y Navy'] };

for (const [fmt, W, H, KF_] of [['16x9', 1920, 1080, 3.24], ['9x16', 1080, 1920, n(864 / LOCK_W)]]) {
  const r = reel(W, H);
  const end = `translate(${n(r.cx - LOCK_W / 2 * KF_)}px,${n(r.cy - 30 * KF_)}px) scale(${KF_})`;
  // A6 · Cierre (4,6 s): un aro lima se cierra sobre el video hasta ser el punto, la C lo abraza y salen nombre y dirección.
  out[`a6-cierre-${fmt}.svg`] = svg({
    vb: `0 0 ${W} ${H}`, w: W, h: H, dur: 5, title: `A6 · cierre de video ${fmt.replace('x', ':')} (4,6 s, una vez; el video va debajo)`,
    defs: r.defs + `<clipPath id="sale"><rect class="wm-c" x="66" y="-20" width="${LOCK_W - 56}" height="100"/></clipPath>`,
    css: LG + '\n' + KF + '\n' + r.css + `\n.lock{transform:${end}}\n.r1,.r2{scale:0}\n.wm-c{transform-origin:66px 0}
.url{font-family:"JetBrains Mono",ui-monospace,"SF Mono",Menlo,monospace;font-size:${n(14.1 * KF_)}px;letter-spacing:.04em;fill:#3a4d6c;text-anchor:middle}\n` + FIELD_KF + `
@keyframes cierre-r2{0%{scale:1}100%{scale:0}}
@keyframes cierre-r1{0%{scale:1;animation-timing-function:cubic-bezier(.62,0,.2,1)}78%{scale:.02062;animation-timing-function:step-end}99.9%{scale:.02062}100%{scale:0}}
@keyframes aparece{0%{opacity:0}100%{opacity:1}}
@keyframes c-abraza{0%{stroke-dasharray:.01 200;stroke-dashoffset:-26.18px;stroke-opacity:0}6%{stroke-opacity:1}100%{stroke-dasharray:52.36 200;stroke-dashoffset:0px;stroke-opacity:1}}
@keyframes lock-abre{0%{transform:${r.start}}100%{transform:${end}}}
@keyframes wm-abre{0%{scale:0 1}100%{scale:1 1}}
@keyframes wm-sale{0%{translate:-66px 0;opacity:0}55%{opacity:1}100%{translate:0 0;opacity:1}}
@keyframes url-sube{0%{opacity:0;translate:0 ${n(8.5 * KF_)}px}100%{opacity:1;translate:0 0}}`,
    anim: `.r2{animation:cierre-r2 .8s cubic-bezier(.62,0,.3,1) .2s both}
.r1{animation:cierre-r1 1.15s linear .28s both}
.lg-dot{animation:aparece .01s linear 1.15s both,dot-pop .55s ${CALMA} 1.2s,dot-pop .6s ${CALMA} 3.95s}
.lg-c{animation:c-abraza .85s ${TRAZO} 1.3s both}
.field{animation:field-in .85s linear 2.05s both}
.lock{animation:lock-abre .9s cubic-bezier(.6,0,.2,1) 2.72s both}
.wm-c{animation:wm-abre .9s cubic-bezier(.6,0,.2,1) 2.72s both}
.wmk{animation:wm-sale .9s cubic-bezier(.5,0,.2,1) 2.76s both}
.url{animation:url-sube .6s ${SALIDA} 3.5s both}
.lg-halo{animation:halo-out 1s ${SALIDA} 3.98s}`,
    body: `${r.ring}\n<g mask="url(#fuera)"><rect width="${W}" height="${H}" fill="url(#app)"/><g class="lock">${FIELD}<g class="lg">${GLYPH}</g><g clip-path="url(#sale)"><g class="wmk"><path fill="#0f1e33" d="${D1}"/><path fill="#1f4fbe" d="${D2}"/></g></g></g>`
      + (WEB ? `<text class="url" x="${r.cx}" y="${n(r.cy + 30 * KF_ + .046 * 1080 + 14.1 * KF_)}">${WEB}</text>` : '') + '</g>',
  });
}

// ── C1 · Wordmark: el punto escribe (3,4 s, una vez) ───────────────────────
// El punto recorre el renglón y deja el nombre; queda al final, como punto. Es el wordmark principal.
for (const [tone, [w1, w2, lime, where]] of Object.entries(TONES)) {
  const pad = 10, Wt = X1 - X0, r = .1 * EM, cxDot = X1 + .1 * EM + r, vbW = n(Wt + .3 * EM + pad * 2);
  const k = (f) => n(-Wt * (1 - f));
  out[`c1-wordmark-${tone}.svg`] = svg({
    vb: `${n(X0 - pad)} 4 ${vbW} 52`, w: Math.round(vbW * 5), h: 260, dur: 3.6, title: `C1 · wordmark «el punto escribe», para ${where} (3,4 s, una vez)`,
    defs: `<clipPath id="rev"><rect class="rev" x="${n(X0 - 2)}" y="0" width="${n(Wt + 4)}" height="60"/></clipPath>`,
    css: `.rev{transform-origin:${n(X0 - 2)}px 0}\n.dot{transform-origin:${n(cxDot)}px ${n(BASE - r)}px}
@keyframes c1-rev{0%{scale:0 1;animation-timing-function:cubic-bezier(.55,0,.3,1)}52%{scale:.644 1;animation-timing-function:cubic-bezier(.6,0,.25,1)}92%{scale:1.012 1;animation-timing-function:${CALMA}}100%{scale:1 1}}
@keyframes c1-run{0%{translate:${k(0)}px 0;animation-timing-function:cubic-bezier(.55,0,.3,1)}52%{translate:${k(.644)}px 0;animation-timing-function:cubic-bezier(.6,0,.25,1)}92%{translate:${k(1.012)}px 0;animation-timing-function:${CALMA}}100%{translate:0 0}}
@keyframes dot-in{0%{scale:0}100%{scale:1}}
@keyframes c1-pop{0%{scale:1}30%{scale:1.3}60%{scale:.94}100%{scale:1}}`,
    anim: `.rev{animation:c1-rev 2.1s .5s both}\n.run{animation:c1-run 2.1s .5s both}\n.dot{animation:dot-in .34s ${RESORTE} .12s both,c1-pop .8s ${CALMA} 2.62s}`,
    body: `<g clip-path="url(#rev)"><path fill="${w1}" d="${D1}"/><path fill="${w2}" d="${D2}"/></g>\n<g class="run"><circle class="dot" cx="${n(cxDot)}" cy="${n(BASE - r)}" r="${n(r)}" fill="${lime}"/></g>`,
  });
}

// ── C2 · Wordmark: la O encendida (3,5 s, una vez) ─────────────────────────
// En dos líneas, grande: «Consultorio» sube letra por letra, el punto aparece y la O se dibuja a su alrededor; «nline»
// sale de atrás de la O. El barrido de la O usa un trazo de 1,03 vueltas y no de 1: con la vuelta justa quedaba una
// costura de un píxel donde empieza y termina.
for (const [tone, [w1, w2, lime, where]] of Object.entries(TONES)) {
  const pad = 8, LH = .95 * EM, O = G2[0], sx = n(X0 - O.x0), ox = n((O.x0 + O.x1) / 2), oy = n((O.y0 + O.y1) / 2), oR = Math.max(O.x1 - O.x0, O.y1 - O.y0) / 2 + 1;
  const restX0 = n((O.x1 + G2[1].x0) / 2), restW = n(G2[5].x1 - restX0 + 3);
  const right = Math.max(G1[10].x1, G2[5].x1 + sx), top = Math.min(...G1.map((g) => g.y0));
  const vb = [n(X0 - pad), n(top - pad), n(right - X0 + pad * 2), n(BASE + LH + .28 * EM - top + pad * 2)];
  out[`c2-wordmark-${tone}.svg`] = svg({
    vb: vb.join(' '), w: Math.round(vb[2] * 5), h: Math.round(vb[3] * 5), dur: 3.7, title: `C2 · wordmark «la O encendida», para ${where} (3,5 s, una vez)`,
    defs: `<mask id="barre" maskUnits="userSpaceOnUse" x="${n(ox - oR * 1.2)}" y="${n(oy - oR * 1.2)}" width="${n(oR * 2.4)}" height="${n(oR * 2.4)}"><circle class="barre" cx="${ox}" cy="${oy}" r="${n(oR * .55)}" fill="none" stroke="#fff" stroke-width="${n(oR * 1.1)}" pathLength="1" stroke-dasharray="1.03 1.03" transform="rotate(-130 ${ox} ${oy})"/></mask>`
      + `<clipPath id="resto"><rect x="${restX0}" y="${n(top - 4)}" width="${restW}" height="${n(BASE - top + 14)}"/></clipPath>`,
    css: `.barre{stroke-dashoffset:0}\n.odot{transform-origin:${ox}px ${oy}px}
@keyframes letra{0%{opacity:0;translate:0 ${n(.32 * EM)}px}35%{opacity:1}100%{opacity:1;translate:0 0}}
@keyframes o-barre{0%{stroke-dashoffset:1.03}100%{stroke-dashoffset:0}}
@keyframes resto-sale{0%{translate:${n(-restW * 1.04)}px 0}100%{translate:0 0}}
@keyframes dot-in{0%{scale:0}100%{scale:1}}
@keyframes c1-pop{0%{scale:1}30%{scale:1.3}60%{scale:.94}100%{scale:1}}`,
    anim: `.l{animation:letra .78s ${SALIDA} calc(var(--i)*46ms + .1s) both}
.odot{animation:dot-in .36s ${RESORTE} .92s both,c1-pop .8s ${CALMA} 2.72s}
.barre{animation:o-barre .7s ${TRAZO} 1.16s both}
.resto{animation:resto-sale .7s ${SALIDA} 1.66s both}`,
    body: `<g fill="${w1}">${G1.map((g, i) => `<path class="l" style="--i:${i}" d="${g.d}"/>`).join('')}</g>\n<g transform="translate(${sx} ${n(LH)})" fill="${w2}"><path mask="url(#barre)" d="${O.d}"/><circle class="odot" cx="${ox}" cy="${oy}" r="${n(.095 * EM)}" fill="${lime}"/><g clip-path="url(#resto)"><path class="resto" d="${G2.slice(1).map((g) => g.d).join('')}"/></g></g>`,
  });
}

for (const [f, s] of Object.entries(out)) fs.writeFileSync(path.join(here, f), s);

// ── index.html: las trece piezas para mirar (autocontenido: cada SVG va incrustado como imagen) ───────────────────
const uri = (f) => 'data:image/svg+xml;base64,' + Buffer.from(out[f]).toString('base64');
const CARDS = [
  ['A1', 'Entrada', 'El punto dibuja la C y la cierra. Para la primera vez que aparece la marca: inicio de sesión, portada, apertura de una pieza.', '2,1 s · una vez', [['a1-entrada.svg', 'app']]],
  ['A2', 'Latido', 'Dos pulsos y un aro que se va. Sutil: para lugares quietos de la app o una esquina de un video.', '2,9 s · loop', [['a2-latido.svg', 'app']]],
  ['A4', 'Carga', 'El punto guía y la C lo sigue. Es el indicador de carga único. Con baldosa o suelto.', '1,5 s · loop', [['a4-carga.svg', 'app'], ['a4-carga-suelto-claro.svg', 'claro'], ['a4-carga-suelto-oscuro.svg', 'sky']]],
  ['C1', 'Wordmark · el punto escribe', 'El punto recorre el renglón y deja el nombre. El wordmark principal: encabezados, placas horizontales, portadas.', '3,4 s · una vez', [['c1-wordmark-claro.svg', 'claro wide'], ['c1-wordmark-oscuro.svg', 'navy wide']]],
  ['C2', 'Wordmark · la O encendida', 'En dos líneas, grande: la O se dibuja alrededor del punto. Para el cierre de piezas verticales donde el nombre es el mensaje.', '3,5 s · una vez', [['c2-wordmark-claro.svg', 'app'], ['c2-wordmark-oscuro.svg', 'sky']]],
  ['A5', 'Video · apertura', 'La pantalla es la baldosa: se encoge hasta ser el sello y el punto se abre como un iris hacia el video. Lo de adentro del aro es transparente.', '3,7 s · una vez · 16:9 y 9:16', [['a5-apertura-16x9.svg', 'video r169'], ['a5-apertura-9x16.svg', 'video r916']]],
  ['A6', 'Video · cierre', 'Un aro lima se cierra sobre el video hasta ser el punto, la C lo abraza y salen el nombre y la dirección. En piezas con oferta, la leyenda legal va en estos segundos.', '4,6 s · una vez · 16:9 y 9:16', [['a6-cierre-16x9.svg', 'video r169'], ['a6-cierre-9x16.svg', 'video r916']]],
];
const html = `<!doctype html>
<html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Consultorio Online · logo en movimiento</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Onest:wght@400..800&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0}
body{font-family:"Onest",system-ui,sans-serif;background:#f7fafe;color:#0f1e33;-webkit-font-smoothing:antialiased;padding:clamp(20px,5vw,64px)}
header{max-width:1200px;margin:0 auto 40px}
h1{font-size:clamp(34px,5vw,64px);font-weight:800;letter-spacing:-.05em;line-height:.96}
h1 i{display:inline-block;width:.19em;height:.19em;border-radius:50%;background:#1f4fbe;margin-left:.05em}
header p{margin-top:16px;max-width:46em;font-size:17px;line-height:1.5;color:#3a4d6c}
.mono{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6a7b96}
main{max-width:1200px;margin:0 auto;display:grid;gap:18px}
article{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:28px;padding:24px;border-radius:28px;background:#fff;border:1px solid rgba(15,30,51,.08)}
article h2{font-size:26px;font-weight:800;letter-spacing:-.04em;line-height:1.05;margin:8px 0 10px}
article p{font-size:15.5px;line-height:1.5;color:#3a4d6c}
article .spec{margin-top:14px}
button{margin-top:18px;font:inherit;font-size:14px;font-weight:700;color:#1f4fbe;padding:9px 16px;border-radius:999px;border:1.5px solid rgba(31,79,190,.3);background:none;cursor:pointer}
button:hover{background:#1f4fbe;color:#fff}
.stage{display:flex;flex-wrap:wrap;gap:12px;align-items:stretch}
figure{flex:1 1 180px;min-width:0;border-radius:18px;overflow:hidden;display:grid;place-items:center;padding:22px;min-height:220px}
figure img{display:block;width:min(100%,170px);height:auto}
figure.wide img{width:min(100%,420px)}
.app{background:linear-gradient(165deg,#c7dbef 0%,#e5eef8 35%,#f2f6fc 100%)}.claro{background:#f7fafe;border:1px solid rgba(15,30,51,.08)}
.sky{background:linear-gradient(135deg,#1f4fbe,#0f3781)}.navy{background:#0f1e33}
/* Detrás de A5 y A6 va un cartel que hace de video: en el SVG esa zona es transparente. */
.video{padding:0;min-height:0;color:rgba(255,255,255,.62);background:radial-gradient(60% 80% at 22% 20%,rgba(94,146,204,.34),transparent 70%),radial-gradient(50% 70% at 84% 86%,rgba(31,79,190,.4),transparent 70%),#0f1e33;position:relative}
.video::before{content:"acá va tu video";position:absolute;inset:0;display:grid;place-items:center;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11px;letter-spacing:.08em;text-transform:uppercase}
.video img{position:relative;width:100%}
.video{align-self:center}
.r169{flex:3 1 300px}.r916{flex:1 1 130px;max-width:210px}
@media (max-width:760px){article{grid-template-columns:1fr}}
</style></head><body>
<header><p class="mono">Kit de marca · logo-motion</p><h1>El Sello C en movimiento<i></i></h1>
<p>Las siete animaciones oficiales, cada una en un SVG suelto de esta carpeta. Tocá «Repetir» para volver a verlas. Para llevarlas a video o a una secuencia de imágenes: <code>node brand-kit/logo-motion/render.mjs</code> (detalle en README.md).</p></header>
<main>
${CARDS.map(([code, name, text, spec, items]) => `<article><div><span class="mono">${code}</span><h2>${name}</h2><p>${text}</p><p class="mono spec">${spec}</p><button type="button">Repetir</button></div><div class="stage">${items.map(([f, cls]) => `<figure class="${cls}"><img src="${uri(f)}" alt="${code} · ${name} (${f})" title="${f}"></figure>`).join('')}</div></article>`).join('\n')}
</main>
<script>
// «Repetir»: una imagen SVG arranca su animación al cargarse; se la vuelve a cargar cambiándole el final de la dirección.
document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; b.closest('article').querySelectorAll('img').forEach((im) => { const s = im.src.split('#')[0]; im.src = ''; im.src = s + '#' + Date.now(); }); });
</script>
</body></html>
`;
fs.writeFileSync(path.join(here, 'index.html'), html);
console.log(Object.keys(out).length + ' SVG + index.html (' + (html.length / 1024).toFixed(0) + ' kB)');

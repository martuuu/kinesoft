// LAB-4 · Patrones aprobados en LAB-2, portados de `lab-2-patrones/index.html` (objeto LAB2).
// Cambios respecto del original:
//  - El color no va en el SVG: cada forma lleva una clase (`k-low`, `k-mid`, `k-acc`…) y el tono de la sección
//    (.t-sky, .t-navy, .t-app) define las variables. Un mismo SVG sirve para los tres fondos.
//  - El fondo lo pone el contenedor (los cuatro fondos de marca), no un <rect> dentro del SVG.
//  - Bruma: el grano salió del SVG (ver `.grain` en kit.css). Era un feTurbulence en unidades del viewBox: al
//    achicar la pieza se promediaba y quedaba un velo sólido.
const D = Math.PI / 180, GAP = 55, K_SW = 6.5 / 12, K_DOT = 4.4 / 12;
const n = (v) => Math.round(v * 10) / 10, n2 = (v) => Math.round(v * 100) / 100;
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function rng(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// La C del logo: arco de 250° que deja 110° abiertos hacia la derecha.
const cArc = (cx, cy, r) => { const a0 = -GAP * D, a1 = GAP * D; return 'M' + n(cx + r * Math.cos(a0)) + ' ' + n(cy + r * Math.sin(a0)) + 'A' + n(r) + ' ' + n(r) + ' 0 1 0 ' + n(cx + r * Math.cos(a1)) + ' ' + n(cy + r * Math.sin(a1)); };
const pt = (x, y) => 'M' + n(x) + ' ' + n(y) + 'h.01';
const dot = (x, y, r, cls = '') => `<circle class="k-acc ${cls}" cx="${n(x)}" cy="${n(y)}" r="${n(r)}" stroke-width="${n(Math.max(1.5, r * .09))}"/>`;
const ping = (x, y, r, u, delay = 0) => `<circle class="k-accs ping" style="animation-delay:${delay}s" cx="${n(x)}" cy="${n(y)}" r="${n(r)}" stroke-width="${n(3 * u)}" opacity="0"/>`;

const PATS = {
  // 02 · Ondas de la C — la protagonista. `fx`/`fy`: foco (fracción del cuadro); `k`: escala de las ondas.
  ondas({ W, H, u, m }, o) {
    const fx = W * (o.fx ?? .74), fy = H * (o.fy ?? .44), R0 = m * .105 * (o.k ?? 1), step = m * .088 * (o.k ?? 1);
    const far = Math.max(Math.hypot(fx, fy), Math.hypot(W - fx, fy), Math.hypot(fx, H - fy), Math.hypot(W - fx, H - fy)), N = Math.ceil((far - R0) / step);
    let b = '';
    for (let k = N; k >= 1; k--) {
      const t = k / N, r = R0 + k * step, sw = lerp(R0 * K_SW * .5, 2.2 * u, Math.pow(t, .55)), op = n2(lerp(.66, .1, Math.pow(t, .6)));
      b += `<path class="k-low on-r" style="--o:${op};animation-delay:${n2(k * .34)}s" d="${cArc(fx, fy, r)}" stroke-width="${n(sw)}" stroke-linecap="round" opacity="${op}"/>`;
    }
    b += `<path class="k-mid" d="${cArc(fx, fy, R0)}" stroke-width="${n(R0 * K_SW)}" stroke-linecap="round"/>`;
    return b + ping(fx + R0, fy, R0 * K_DOT, u) + dot(fx + R0, fy, R0 * K_DOT, 'breath');
  },
  // 03 · Trama de puntos — el isotipo en semitono. `cx`,`cy`,`R`: fracciones; `dens`: puntos por lado corto.
  trama({ W, H, m, u }, o) {
    const st = m / (o.dens ?? 24), rh = st * .866, cx = W * (o.cx ?? .70), cy = H * (o.cy ?? .47), R = m * (o.R ?? .33), h = R * K_SW / 2, dX = cx + R, dR = R * K_DOT;
    const ex = cx + R * Math.cos(GAP * D), ey = R * Math.sin(GAP * D), Q = 5, S = 14, lv = [], sec = [], lime = [];
    for (let i = 0; i < Q; i++) lv.push([]); for (let i = 0; i < S; i++) sec.push([]);
    for (let j = -1; j * rh < H + st; j++) for (let i = -1; i * st < W + st; i++) {
      const x = i * st + (j & 1 ? st / 2 : 0), y = j * rh, d = Math.hypot(x - cx, y - cy), a = Math.atan2(y - cy, x - cx) / D, inG = Math.abs(a) < GAP;
      if (Math.hypot(x - dX, y - cy) < dR) { lime.push(pt(x, y)); continue; }
      const e = (inG ? Math.min(Math.hypot(x - ex, y - cy + ey), Math.hypot(x - ex, y - cy - ey)) : Math.abs(d - R)) - h, v = 1 - sstep(-st * .3, st * 1.9, e);
      if (v > .93) { const s = inG ? (a < 0 ? 0 : 1) : (((-GAP - a) % 360) + 360) % 360 / (360 - 2 * GAP); sec[Math.min(S - 1, Math.floor(s * S))].push(pt(x, y)); }
      else lv[Math.round(v * (Q - 1))].push(pt(x, y));
    }
    let b = '';
    lv.forEach((d, i) => { if (d.length) b += `<path class="${i ? 'k-low' : 'k-faint'}" d="${d.join('')}" stroke-width="${n(st * (.13 + .74 * i / (Q - 1)))}" stroke-linecap="round"/>`; });
    const w = n(st * .82);
    sec.forEach((d, i) => { if (d.length) b += `<path class="k-mid tr-s" style="--w:${w}px;animation-delay:${n2(i * .2)}s" d="${d.join('')}" stroke-width="${w}" stroke-linecap="round"/>`; });
    b += `<path class="k-accs tr-s" style="--w:${w}px;animation-delay:${n2(S * .2 + .2)}s" d="${lime.join('')}" stroke-width="${w}" stroke-linecap="round"/>` + ping(dX, cy, dR * .9, u, S * .2 + .4);
    return b;
  },
  // 07 · Bruma con grano — las ondas fuera de foco y una luz lima difuminada (sin punto). El grano va aparte (`.grain`).
  bruma({ W, H, u, m, uid }, o) {
    const fx = W * (o.fx ?? .64), fy = H * (o.fy ?? .45), r1 = m * .44, lx = fx + r1 * .74;
    const rg = (id, c, op) => `<radialGradient id="${id}${uid}"><stop offset="0" style="stop-color:${c};stop-opacity:${op}"/><stop offset="1" style="stop-color:${c};stop-opacity:0"/></radialGradient>`;
    // MKT-1 (19-nov, pedido de Martin, §2c del plan): la luz lima va SIN el punto sólido del medio. Queda solo el difuminado, con
    // caída en cuatro pasos (sin borde de disco) y un poco más ancha. Misma receta que `lab-2-patrones/index.html`.
    const lime = `<radialGradient id="bl${uid}">` + [[0, .6], [.3, .4], [.62, .14], [1, 0]].map(([of, op]) => `<stop offset="${of}" style="stop-color:var(--p-acc);stop-opacity:${op}"/>`).join('') + '</radialGradient>';
    const defs = rg('ba', 'var(--g0)', 'var(--g0o)') + rg('bb', 'var(--g2)', 'var(--g2o)') + lime + rg('be', 'var(--p-bgat)', '1')
      + `<radialGradient id="bh${uid}"><stop offset=".48" style="stop-color:var(--g1);stop-opacity:0"/><stop offset=".74" style="stop-color:var(--g1);stop-opacity:var(--g1o)"/><stop offset=".98" style="stop-color:var(--g1);stop-opacity:0"/></radialGradient>`;
    const ci = (x, y, r, id, op, tx, ty, s, t) => `<circle class="br" style="--tx:${n(tx * u)}px;--ty:${n(ty * u)}px;--s:${s};animation-duration:${t}s" cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="url(#${id}${uid})"${op < 1 ? ` opacity="${op}"` : ''}/>`;
    let b = ci(W * .1, H * .08, m * .95, 'ba', 1, 60, 40, 1.06, 23) + ci(W * 1.02, H * 1.0, m * .9, 'bb', 1, -50, -36, 1.08, 27);
    b += ci(fx, fy, m * 1.5, 'bh', .5, -14, 10, 1.04, 31) + ci(fx, fy, m * .98, 'bh', .75, 12, -8, 1.05, 26) + ci(fx, fy, r1, 'bh', 1, -8, 6, 1.07, 19);
    b += ci(lx, fy, m * .2, 'be', 1, -8, 6, 1.07, 19) + ci(lx, fy, m * .19, 'bl', 1, 0, 0, 1.18, 7);
    return `<defs>${defs}</defs>` + b;
  },
  // 08 · Cadena de trazos — las C enganchadas en un trazo continuo, con sus ecos.
  cadena({ W, H, u }, o) {
    const X = Math.max(W, H), r = 118 * u * (o.k ?? 1), sw = r * .44, ym = H * (o.y ?? .40), pitch = r * .42, Nn = Math.min(o.ecos ?? 99, Math.ceil((H * 1.25 - ym) / pitch));
    const th = 35 * D, dx = 2 * r * Math.cos(th), dy = r * Math.sin(th), xa = -X * .4, xb = W + X * .4;
    const C = (k) => [xa + k * dx, ym + (Math.abs(k) % 2 ? dy : -dy)], T = (k) => { const a = C(k), c = C(k + 1); return [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2]; };
    const t0 = T(-1); let d = 'M' + n(t0[0]) + ' ' + n(t0[1]), mo = '';
    for (let k = 0; C(k)[0] < xb + dx; k++) { const t = T(k), cc = C(k); d += 'A' + n(r) + ' ' + n(r) + ' 0 1 ' + (k % 2 ? 0 : 1) + ' ' + n(t[0]) + ' ' + n(t[1]); mo += pt(cc[0], cc[1] + (k % 2 ? -r : r)); }
    const id = 'cd' + (o.uid ?? '');
    let b = `<defs><path id="${id}" pathLength="1000" d="${d}"/></defs><g transform="rotate(${o.rot ?? -12} ${n(W / 2)} ${n(H / 2)})"><g class="k-low" stroke-width="${n(3 * u)}" stroke-linecap="round">`;
    for (let i = Nn; i >= 2; i--) { const op = n2(Math.max(.06, .66 * Math.pow(.82, i))); [-1, 1].forEach((sg) => { if (sg < 0 && ym - i * pitch < -H * .45) return; b += `<use class="cd-e" style="--o:${op};animation-delay:${n2(i * .28)}s" href="#${id}" transform="translate(0 ${n(sg * i * pitch)})" opacity="${op}"/>`; }); }
    b += `</g><g class="k-low" opacity=".62" stroke-linecap="round"><use href="#${id}" stroke-width="${n(sw)}"/><path d="${mo}" stroke-width="${n(r * .5)}"/></g>`;
    const off = -455;
    b += `<use class="k-hi cd-run" style="--o:${off + 70}px" href="#${id}" stroke-width="${n(sw * .14)}" stroke-linecap="round" stroke-dasharray="70 930" stroke-dashoffset="${off + 70}" opacity=".7"/>`
      + `<use class="k-accs cd-run" style="--o:${off}px" href="#${id}" stroke-width="${n(sw * .56)}" stroke-linecap="round" stroke-dasharray=".01 999.99" stroke-dashoffset="${off}"/>`;
    return b + '</g>';
  },
  // 01 · Retícula de sellos (reserva).
  reticula({ W, H, u, rnd }) {
    const s = 135 * u, rh = s * .9, r = 27 * u, sw = r * K_SW, dr = r * K_DOT, L = [[], [], []], Dt = [[], [], []]; let acc = '';
    const rows = Math.ceil(H / rh) + 1, cols = Math.ceil(W / s) + 1;
    for (let j = 0; j < rows; j++) for (let i = -1; i < cols; i++) {
      const x = (i + (j % 2 ? .5 : 0)) * s + s * .3, y = j * rh + rh * .3, cx = x - r * .5, dx = cx + r, t = x / W - y / H, l = t > .1 ? 0 : t > -.4 ? 1 : 2, k = rnd();
      L[l].push(cArc(cx, y, r));
      const dl = 'animation-delay:-' + ((i * 7 + j * 13 + 40) % 17) / 2 + 's';
      if (k < .07) acc += `<circle class="k-acc rt-a" style="${dl}" cx="${n(dx)}" cy="${n(y)}" r="${n(dr)}"/>`;
      else { Dt[l].push(pt(dx, y)); if (k < .16) acc += `<circle class="k-acc rt-b" style="${dl}" cx="${n(dx)}" cy="${n(y)}" r="${n(dr)}" opacity="0"/>`; }
    }
    const op = [1, .62, .34]; let b = '';
    for (let i = 0; i < 3; i++) b += `<g class="k-low" opacity="${op[i]}" stroke-linecap="round"><path d="${L[i].join('')}" stroke-width="${n(sw)}"/><path d="${Dt[i].join('')}" stroke-width="${n(dr * 2)}"/></g>`;
    return b + acc;
  },
  // 06 · Grilla de agenda (reserva; más para una sección).
  agenda({ W, H, u, rnd }) {
    const cw = 180 * u, sh = 56 * u, x0 = 64 * u, ns = Math.ceil(H / sh) + 1, nc = Math.ceil((W - x0) / cw); let h1 = '', h2 = '', b = '';
    for (let s = 0; s <= ns; s++) { const y = n(s * sh); if (s % 2) h1 += 'M' + n(x0) + ' ' + y + 'H' + W; else h2 += 'M' + n(x0 - 34 * u) + ' ' + y + 'h' + n(18 * u) + 'M' + n(x0) + ' ' + y + 'H' + W; }
    for (let i = 0; i <= nc; i++) h2 += 'M' + n(x0 + i * cw) + ' 0V' + H;
    b += `<path class="k-faint" d="${h1}" stroke-width="${n(1.4 * u)}" opacity=".4"/><path class="k-faint" d="${h2}" stroke-width="${n(1.8 * u)}"/>`;
    const B = []; for (let col = 0; col < nc; col++) { let s = Math.floor(rnd() * 2); while (s < ns) { const dur = 1 + Math.floor(rnd() * 3), on = rnd() < .52, strong = rnd() < .26; if (on) B.push({ col, s, dur, strong }); s += dur + (rnd() < .45 ? 1 : 0); } }
    let nx = 0;
    B.forEach((k, i) => {
      const x = x0 + k.col * cw + 7 * u, y = k.s * sh + 4 * u, bw = cw - 14 * u, bh = k.dur * sh - 8 * u;
      let fill = 'k-shape', bar = 'k-lowf', extra = '', cls = '';
      if (k.strong) { fill = 'k-lowf'; extra = ' fill-opacity=".3"'; bar = 'k-midf'; }
      if (k.dur >= 2 && nx < 2 && (i * 5) % 7 === 3 && y > H * .12) { fill = 'k-acc'; extra = ' fill-opacity=".5" stroke="none"'; bar = 'k-acc'; nx++; }
      else if (i % 4 === 1) cls = ` class="ag-b" style="animation-delay:-${i % 7}s"`;
      b += `<g${cls}><rect class="${fill}"${extra} x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(bh)}" rx="${n(12 * u)}"/><rect class="${bar}" stroke="none" x="${n(x + 6 * u)}" y="${n(y + 7 * u)}" width="${n(5 * u)}" height="${n(bh - 14 * u)}" rx="${n(2.5 * u)}"/></g>`;
    });
    const ny = sh * Math.round(H * .34 / sh) + sh * .36;
    return b + `<g class="ag-now" style="--d:${n(sh * 2)}px"><path class="k-accs" d="M${n(x0)} ${n(ny)}H${W}" stroke-width="${n(3 * u)}"/>${dot(x0, ny, 10 * u)}</g>`;
  },
  // 10 · CO a escala (reserva).
  gigante({ W, H, uid }, o) {
    const R = W * (o.R ?? .253), w = R * K_SW, Ox = 2.43 * R, xC = R + w / 2 - (o.off ?? .25) * R, xO = xC + Ox, cy = H * (o.cy ?? .5), N = 5, lw = n(w / N * .4);
    const gr = (id, v) => `<linearGradient id="${id}${uid}" gradientUnits="userSpaceOnUse" x1="0" y1="${H}" x2="${n(W * .8)}" y2="${n(H * .15)}"><stop offset="0" style="stop-color:${v};stop-opacity:.14"/><stop offset=".5" style="stop-color:${v};stop-opacity:.6"/><stop offset="1" style="stop-color:${v}"/></linearGradient>`;
    let a = '', c = '';
    for (let i = 0; i < N; i++) {
      const r = R + (i - 2) * w / N, st = `class="gg-l" style="--w:${lw}px;animation-delay:${n2(i * .55)}s" fill="none" stroke-width="${lw}" stroke-linecap="round"`;
      a += `<path ${st} d="${cArc(xC, cy, r)}" stroke="url(#gg${i === 2 ? 'm' : 'l'}${uid})"/>`;
      c += i === 2 ? `<circle class="k-accs gg-l" style="--w:${lw}px;animation-delay:${n2(i * .55)}s" stroke-width="${lw}" cx="${n(xO)}" cy="${n(cy)}" r="${n(r)}"/>` : `<circle ${st} cx="${n(xO)}" cy="${n(cy)}" r="${n(r)}" stroke="url(#ggl${uid})"/>`;
    }
    return `<defs>${gr('ggl', 'var(--p-low)')}${gr('ggm', 'var(--p-mid)')}</defs>` + a + c;
  },
};

let seq = 0;
/** pat('ondas', 1600, 1000, { fx:.8 }) → <svg class="pat …">. `cls` suma clases (only-d / only-m). */
export function pat(id, W, H, o = {}) {
  const m = Math.min(W, H), ctx = { W, H, m, u: m / 1080, uid: 'p' + (++seq), rnd: rng(o.seed || 11) };
  const body = PATS[id](ctx, { ...o, uid: ctx.uid });
  return `<svg class="pat pat-${id}${o.cls ? ' ' + o.cls : ''}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="${o.par || 'xMidYMid slice'}" aria-hidden="true" focusable="false">${body}</svg>`;
}
export const PAT_INFO = {
  ondas: ['02', 'Ondas de la C'], trama: ['03', 'Trama de puntos'], bruma: ['07', 'Bruma con grano'], cadena: ['08', 'Cadena de trazos'],
  agenda: ['06', 'Grilla de agenda'], gigante: ['10', 'CO a escala'], reticula: ['01', 'Retícula de sellos'],
};

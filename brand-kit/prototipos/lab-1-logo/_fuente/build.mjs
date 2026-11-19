// Arma brand-kit/prototipos/lab-1-logo/index.html (autocontenido) y assets/*.svg.
// Uso (desde la raíz del repo): LAB1_FONTS=<dir con Onest-500/700.ttf> node <scratchpad>/lab1/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKS, C, isoSvg, writeAssets } from './geom.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve('brand-kit/prototipos/lab-1-logo');
fs.mkdirSync(OUT, { recursive: true });
const { files, wm } = writeAssets(path.join(OUT, 'assets'));
if (!wm) console.warn('AVISO: sin Onest local, no se emitieron los lockups trazados.');

const css = fs.readFileSync(path.join(here, 'style.css'), 'utf8');
const js = fs.readFileSync(path.join(here, 'page.js'), 'utf8');

// ---------- piezas ----------
const TILE = '<rect class="tile" width="60" height="60" rx="17.5" fill="url(#co-sky)"/>';
const open = (cls, vb = '0 0 60 60') => `<svg class="mark ${cls}" viewBox="${vb}" aria-hidden="true" focusable="false">`;

const live = {
  a: ({ tile = true, cls = '', vb } = {}) =>
    open(`mk-a ${cls}`.trim(), vb) + (tile ? TILE : '') +
    '<g transform="translate(29.4 30)"><g class="spin"><path class="c" d="M6.88 -9.83A12 12 0 1 0 6.88 9.83"/>' +
    '<g class="pen"><g class="tip"><circle class="glow" cx="12" cy="0" r="4.4"/><circle class="halo" cx="12" cy="0" r="4.4"/><circle class="dot" cx="12" cy="0" r="4.4"/></g></g></g></g></svg>',
  b1: () =>
    open('mk-b1') + TILE +
    '<g transform="translate(25 30)"><path class="c" d="M6.06 -10.93A12.5 12.5 0 1 0 6.06 10.93"/>' +
    '<g class="pen"><g class="tip"><g class="pop"><circle class="halo" cx="16" cy="0" r="7"/><circle class="o" cx="16" cy="0" r="7"/></g></g></g></g></svg>',
  b2: () =>
    open('mk-b2') + TILE +
    '<path class="c c1" d="M25.53 21.94A9.5 9.5 0 1 0 25.53 38.06"/><path class="c c2" d="M31.27 34.75A9.5 9.5 0 1 0 47.73 25.25A9.5 9.5 0 1 0 31.27 34.75"/>' +
    '<path class="glint g1" d="M25.53 21.94A9.5 9.5 0 1 0 25.53 38.06"/><path class="glint g2" d="M31.27 34.75A9.5 9.5 0 1 0 47.73 25.25A9.5 9.5 0 1 0 31.27 34.75"/>' +
    '<g class="pen"><g class="tip"><circle class="halo" cx="0" cy="0" r="3.2"/><circle class="dot" cx="0" cy="0" r="3.2"/></g></g></svg>',
  b3: () =>
    open('mk-b3') + TILE +
    '<g transform="translate(30 30)"><path class="c" d="M7.17 -10.24A12.5 12.5 0 1 0 7.17 10.24"/>' +
    '<g class="pen"><g class="tip"><circle class="halo" cx="12.5" cy="0" r="4.4"/><path class="arc" d="M10.24 -7.17A12.5 12.5 0 0 1 10.24 7.17"/></g></g></g></svg>',
};

const use = (id, style = '') => `<svg class="mark" viewBox="0 0 60 60" aria-hidden="true" focusable="false"${style ? ` style="${style}"` : ''}><use href="#${id}"/></svg>`;
const sized = (id, px) => `<svg viewBox="0 0 60 60" width="${px}" height="${px}" aria-hidden="true" focusable="false"><use href="#${id}"/></svg>`;
const wmk = '<span class="wmk"><b>Consultorio</b> <span>Online</span></span>';
const lockup = (id) => `<span class="lockup" role="img" aria-label="Consultorio Online">${use(id)}<span aria-hidden="true">${wmk}</span></span>`;

const REP = '<button class="rep" type="button" data-rep><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 8a5.4 5.4 0 1 0 1.7-3.9"/><path d="M2.4 2.3v2.4h2.4"/></svg>Repetir</button>';

function ficha({ fx, code, kind, name, text, specs, stage, stageCls = '', extra = '' }) {
  return `<article class="ficha ${fx}" data-anim>
        <div class="stage ${stageCls}">${stage}</div>
        <div class="meta">
          <p class="tag mono"><b>${code}</b>${kind}</p>
          <h3>${name}</h3>
          ${text ? `<p>${text}</p>` : ''}
          <div class="meta-foot"><span class="specs mono">${specs}</span><span class="meta-ctl">${extra}${REP}</span></div>
        </div>
      </article>`;
}

function reel(withName) {
  return `<div class="reel"><div class="reel-in">
            <div class="vid mono" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M10 8.2v7.6l6-3.8z" fill="currentColor"/></svg><span>acá va tu video</span></div>
            <div class="ring" aria-hidden="true"></div>
            <div class="scene">
              <div class="lock" role="img" aria-label="Consultorio Online">
                <div class="tilebox"><div class="field"></div>${live.a({ tile: false })}</div>
                ${withName ? `<div class="lock-wm" aria-hidden="true">${wmk}</div>` : ''}
              </div>
              ${withName ? '<div class="reel-url mono">consultorio-online.com</div>' : ''}
            </div>
          </div></div>`;
}
const fmt = (n) => `<span class="fmt mono" role="radiogroup" aria-label="Formato del video"><label><input type="radio" name="fmt-${n}" checked>16:9</label><label><input type="radio" name="fmt-${n}" class="fmt-v">9:16</label></span>`;

// ---------- defs globales ----------
const order = ['a', 'b1', 'b2', 'b3'];
const defs = `<svg class="defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>
    <linearGradient id="co-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f4fbe"/><stop offset="1" stop-color="#5e92cc"/></linearGradient>
    ${order.map((id) => `<mask id="k-${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="60" height="60"><rect width="60" height="60" fill="#fff"/>${MARKS[id].glyph('#000', '#000')}</mask>`).join('\n    ')}
    ${order.map((id) => `<symbol id="m-${id}" viewBox="0 0 60 60"><rect width="60" height="60" rx="17.5" fill="url(#co-sky)"/>${MARKS[id].glyph('#fff', C.lime)}</symbol>`).join('\n    ')}
    ${order.map((id) => `<symbol id="n-${id}" viewBox="0 0 60 60"><rect width="60" height="60" rx="17.5" fill="currentColor" mask="url(#k-${id})"/></symbol>`).join('\n    ')}
  </defs></svg>`;

// ---------- secciones ----------
const secA = `
  <section class="sec wrap" id="a">
    <header class="sec-h"><span class="sec-k" aria-hidden="true">A</span><div>
      <h2>Sello C actual, animado</h2>
      <p>El logo no cambia: se mueve. Seis piezas sobre el mismo dibujo de hoy, con una idea en común: el punto lima es lo que está vivo, y la C es lo que queda.</p>
    </div></header>
    <div class="grid-a">
      ${ficha({ fx: 'fx-a1', code: 'A1', kind: 'Entrada', name: 'Trazo y cierre', text: 'El punto lima es la pluma: toma carrera, dibuja la C de un solo gesto y se queda en la abertura, cerrándola.', specs: '2,1 s · una vez', stage: live.a() })}
      ${ficha({ fx: 'fx-a2', code: 'A2', kind: 'Reposo', name: 'Latido', text: 'Dos pulsos cortos y un aro que se va, como una señal de «en línea». Para cuando el logo está quieto y a la vista.', specs: '2,9 s · loop', stage: live.a() })}
      ${ficha({ fx: 'fx-a3', code: 'A3', kind: 'Reposo', name: 'Respira', text: 'Más calmo todavía: la C se abre apenas y el punto se enciende, a ritmo de respiración. No distrae en una pantalla de trabajo.', specs: '5,6 s · loop', stage: live.a() })}
      ${ficha({ fx: 'fx-a4', code: 'A4', kind: 'Carga', name: 'Órbita', text: 'El punto guía y la C lo sigue, se estira y se recupera. Spinner propio: con baldosa o suelto al lado de un texto.', specs: '1,5 s · loop', stage: `<div class="a4-row">${live.a()}<span class="a4-inline">${live.a({ tile: false, cls: 'nude', vb: '13 13 34 34' })}Cargando…</span></div>` })}
    </div>
    <div class="grid-2">
      ${ficha({ fx: 'fx-a5', code: 'A5', kind: 'Video · apertura', name: 'Apertura', text: 'La pantalla entera es la baldosa: el punto dibuja la C, el azul se encoge hasta volverse el sello y el punto se abre como un iris hacia el video.', specs: '3,6 s · una vez', stageCls: 'reel-stage', stage: reel(false), extra: fmt('a5') })}
      ${ficha({ fx: 'fx-a6', code: 'A6', kind: 'Video · cierre', name: 'Cierre', text: 'El camino inverso: un aro lima se cierra sobre el video hasta ser el punto, la C lo abraza, el azul se junta en el sello y salen el nombre y la dirección.', specs: '4,6 s · una vez', stageCls: 'reel-stage', stage: reel(true), extra: fmt('a6') })}
    </div>
  </section>`;

const props = [
  {
    id: 'b1', name: 'Punto abierto',
    text: 'El punto lima se abre y pasa a ser la O. Es el cambio mínimo: el Sello C sigue ahí entero, solo que ahora se lee «Co».',
    in: { name: 'El punto se abre', text: 'Se dibuja como el Sello C; el punto llega, toma aire y se abre en anillo.', specs: '2,8 s · una vez' },
    loop: { name: 'Guiño', text: 'Cada tanto la O se cierra en el punto de siempre y vuelve a abrirse.', specs: '4,8 s · loop' },
  },
  {
    id: 'b2', name: 'Encastre',
    text: 'C y O del mismo tamaño: la O encastra en la boca de la C y lleva el punto prendido adentro. Es el más tipográfico de los tres: se lee CO sin ayuda.',
    in: { name: 'Un solo gesto', text: 'La pluma hace la C, salta a la O sin frenar, la cierra y deja caer el punto en el centro.', specs: '2,6 s · una vez' },
    loop: { name: 'Circula', text: 'Un hilo lima recorre la C y después la O, y el punto late al recibirlo.', specs: '5,2 s · loop' },
  },
  {
    id: 'b3', name: 'C cerrada',
    text: 'La C blanca y el cierre lima forman juntos un anillo: es C y es O a la vez. Es la idea del Sello C —la C que se cierra con lo «online»— llevada hasta el final.',
    in: { name: 'Del sello al anillo', text: 'Se dibuja el Sello C tal cual es hoy; después el punto se estira y cierra el anillo.', specs: '3,0 s · una vez' },
    loop: { name: 'Abre y cierra', text: 'Vuelve por un momento al Sello C, late una vez y se cierra de nuevo.', specs: '6 s · loop' },
  },
];

const secB = `
  <section class="sec wrap" id="b">
    <header class="sec-h"><span class="sec-k" aria-hidden="true">B</span><div>
      <h2>Evolución a monograma «CO»</h2>
      <p>Tres caminos distintos para que el isotipo diga las dos letras. Los tres conservan la baldosa, el degradé, el trazo blanco de punta redonda y el lima como único acento: quien ya usa la app tiene que reconocerlo.</p>
    </div></header>
    <div class="lado" aria-label="Los cuatro isotipos lado a lado">
      ${order.map((id) => `<figure>${use('m-' + id)}<figcaption class="mono"><b>${MARKS[id].label.split(' · ')[0]}</b> · ${MARKS[id].name}${id === 'a' ? ' (hoy)' : ''}</figcaption></figure>`).join('\n      ')}
    </div>
    ${props.map((p) => `
    <article class="prop" id="${p.id}">
      <header class="prop-h"><p class="tag mono"><b>${p.id.toUpperCase()}</b>Monograma</p><h3>${p.name}</h3><p>${p.text}</p></header>
      <div class="prop-grid">
        ${ficha({ fx: `fx-${p.id}in`, code: p.id.toUpperCase(), kind: 'Entrada', name: p.in.name, text: p.in.text, specs: p.in.specs, stage: live[p.id]() })}
        ${ficha({ fx: `fx-${p.id}loop`, code: p.id.toUpperCase(), kind: 'Loop', name: p.loop.name, text: p.loop.text, specs: p.loop.specs, stage: live[p.id]() })}
        <div class="cells">
          <div class="cell"><span class="cap mono">Isotipo</span>${use('m-' + p.id)}</div>
          <div class="cell"><span class="cap mono">Isotipo + wordmark</span>${lockup('m-' + p.id)}</div>
          <div class="cell mono-c"><span class="cap mono">Monocromo</span><div class="duo">${use('n-' + p.id, '--m:52px')}${lockup('n-' + p.id)}</div></div>
          <div class="cell neg-c"><span class="cap mono">Negativo</span><div class="duo">${use('n-' + p.id, '--m:52px')}${lockup('n-' + p.id)}</div></div>
        </div>
      </div>
    </article>`).join('\n')}
  </section>`;

const letters = [...'Consultorio'].map((ch, i) => `<span style="--i:${i}">${ch}</span>`).join('');
const secC = `
  <section class="sec wrap" id="c">
    <header class="sec-h"><span class="sec-k" aria-hidden="true">C</span><div>
      <h2>Wordmark en movimiento</h2>
      <p>El nombre completo, sin isotipo, para el cierre de un reel o un encabezado. En los dos el punto lima hace el trabajo: sirven con cualquiera de los isotipos de arriba.</p>
    </div></header>
    <div class="grid-2" style="margin-top:0">
      ${ficha({ fx: 'fx-c1', code: 'C1', kind: 'Una línea', name: 'El punto escribe', text: 'El punto recorre el renglón y va dejando el nombre; respira entre las dos palabras y queda al final, como punto y como señal de «en línea». Para encabezados y placas horizontales.', specs: '3,4 s · una vez', stageCls: 'wm-stage', stage: '<div class="wm1" role="img" aria-label="Consultorio Online"><span class="wm1-txt" aria-hidden="true"><b>Consultorio</b> <span>Online</span></span><i class="wm1-dot" aria-hidden="true"></i></div>' })}
      ${ficha({ fx: 'fx-c2', code: 'C2', kind: 'Dos líneas', name: 'La O encendida', text: 'A gran tamaño, para cerrar un reel: «Consultorio» toma peso letra por letra, la O de «Online» se dibuja alrededor del punto y el resto sale de atrás. El punto queda prendido adentro de la O.', specs: '3,5 s · una vez', stageCls: 'wm-stage', stage: `<div class="wm2" role="img" aria-label="Consultorio Online"><div class="wm2-l1" aria-hidden="true">${letters}</div><div class="wm2-l2" aria-hidden="true"><span class="wm2-ow"><span class="wm2-o">O</span><i></i></span><span class="wm2-rest"><span>nline</span></span></div><div class="wm2-url mono" aria-hidden="true">consultorio-online.com</div></div>` })}
    </div>
  </section>`;

const sizes = [16, 24, 48, 96, 240];
const strip = (cls, cap, id, extra = '') =>
  `<div class="sz-strip ${cls}"><span class="cap mono">${cap}</span>${sizes.map((s) => `<figure>${sized('m-' + id, s)}<figcaption class="mono">${s}</figcaption></figure>`).join('')}${extra}</div>`;
const secT = `
  <section class="sec wrap" id="t">
    <header class="sec-h"><span class="sec-k" aria-hidden="true">T</span><div>
      <h2>Prueba de tamaños</h2>
      <p>Cada isotipo a 16, 24, 48, 96 y 240 px, siempre sobre los mismos cuatro fondos (acá el selector de arriba no cambia las franjas). El de 16 es el favicon: tiene que leerse.</p>
    </div></header>
    <div class="sz-grid">
      ${order.map((id) => `<div class="sz-block">
        <h3>${MARKS[id].name}<span class="mono">${MARKS[id].label.split(' · ')[0]}${id === 'a' ? ' · logo de hoy' : ''}</span></h3>
        ${strip('sz-claro', 'Claro', id)}
        ${strip('sz-app', 'Degradé de la app', id)}
        ${strip('sz-sky', 'Degradé sky', id, `<figure class="extra" style="color:#fff"><svg viewBox="0 0 60 60" width="48" height="48" aria-hidden="true"><use href="#n-${id}"/></svg><figcaption class="mono" style="color:rgba(255,255,255,.82)">negativo</figcaption></figure>`)}
        ${strip('sz-navy', 'Navy', id)}
      </div>`).join('\n      ')}
    </div>
    <div class="lupa">
      <div class="lupa-h"><h3>Lupa de favicon</h3><p>Los mismos cuatro, rasterizados a 16 y 32 píxeles reales y ampliados sin suavizar: así los ve una pestaña en pantalla común y en retina. Abajo, cada uno en una pestaña clara y una oscura.</p></div>
      <div class="lupa-grid">
        ${order.map((id) => `<div class="lupa-item">
          <h4 class="mono">${MARKS[id].label}</h4>
          <div class="lupa-px"><figure><canvas data-mark="${id}" data-px="16" width="16" height="16" role="img" aria-label="${MARKS[id].name} a 16 píxeles, ampliado"></canvas><figcaption class="mono">16 px</figcaption></figure><figure><canvas data-mark="${id}" data-px="32" width="32" height="32" role="img" aria-label="${MARKS[id].name} a 32 píxeles, ampliado"></canvas><figcaption class="mono">32 px</figcaption></figure></div>
          <div class="tabs" aria-hidden="true"><div class="tab tab-l">${sized('m-' + id, 16)}<span>Consultorio Online</span></div><div class="tab tab-d">${sized('m-' + id, 16)}<span>Consultorio Online</span></div></div>
        </div>`).join('\n        ')}
      </div>
    </div>
  </section>`;

const P = { no: '<span class="pill">No</span>', si: (t) => `<span class="pill si">${t}</span>` };
const rows = [
  ['A1', 'Trazo y cierre', 'CSS + SVG. Un número registrado con <code>@property</code> (el ángulo que lleva recorrido la pluma) mueve a la vez el punto y el <code>stroke-dashoffset</code> de la C, así nunca se desfasan.', P.no, P.no, 'En un navegador sin <code>@property</code> se ve el logo terminado, sin animar.'],
  ['A2', 'Latido', 'CSS puro: <code>scale</code> y <code>opacity</code> sobre el punto y un aro.', P.no, P.no, 'La más liviana: puede quedar siempre prendida.'],
  ['A3', 'Respira', 'CSS + SVG: <code>stroke-dasharray</code> para abrir la C y un resplandor con <code>filter: blur</code>.', P.no, P.no, 'El desenfoque es lo único costoso; en tamaños chicos se puede sacar sin que se note.'],
  ['A4', 'Órbita', 'CSS + SVG: giro con easing propio, <code>stroke-dasharray</code> para la cola y un adelanto del punto.', P.no, P.no, 'Reemplaza al spinner genérico. No muestra avance real: es de espera indeterminada.'],
  ['A5', 'Apertura', 'CSS: lo de A1 más dos radios con <code>@property</code> que abren el iris (<code>mask-image</code> con degradé radial) y unidades de contenedor para que escale con el cuadro.', P.no, P.no, 'Para un video de verdad se graba esta pieza o se rearma en un editor de motion con estos tiempos.'],
  ['A6', 'Cierre', 'CSS: los mismos radios al revés, <code>stroke-dasharray</code> desde el centro para la C y una grilla que pasa de <code>0fr</code> a <code>1fr</code> para abrir el nombre.', P.no, P.no, 'Igual que A5. La dirección web va como texto: se cambia sin tocar la animación.'],
  ['B1', 'El punto se abre · Guiño', 'CSS + SVG: la pluma de A1 y keyframes sobre el radio (<code>r</code>) y el <code>stroke-width</code> del círculo, que pasa de disco a anillo.', P.no, P.no, 'Animar <code>r</code> por CSS anda en los navegadores actuales; si no, queda el anillo quieto.'],
  ['B2', 'Un solo gesto · Circula', 'CSS + SVG: <code>offset-path</code> hace que el punto siga el recorrido de las dos letras, y un número con <code>@property</code> lo sincroniza con los dos trazos. El hilo del loop es un segundo trazo fino con <code>stroke-dashoffset</code>.', P.no, P.no, 'Sin <code>offset-path</code> el punto aparece directo en su lugar.'],
  ['B3', 'Del sello al anillo · Abre y cierra', 'CSS + SVG: tres números con <code>@property</code> (pluma, recorte de la C y largo del cierre lima). El punto y el arco son el mismo trazo: con largo casi cero y punta redonda, es un punto.', P.no, P.no, 'Es la que más depende de <code>@property</code>. El loop es literalmente la transición Sello C → CO.'],
  ['C1', 'El punto escribe', 'CSS: un porcentaje con <code>@property</code> mueve el <code>clip-path</code> del texto y la posición del punto.', P.no, P.no, 'El texto es texto real: se puede traducir o cambiar sin rehacer nada.'],
  ['C2', 'La O encendida', 'CSS: fuente variable (el peso sube por letra, con demoras escalonadas), <code>mask-image</code> con degradé cónico para dibujar la O y un recorte para el resto.', P.no, P.no, 'Las letras de «Consultorio» están separadas a mano en el HTML; en la app eso lo haría el componente.'],
  ['—', 'Repetir y arranque al entrar en pantalla', 'Unas veinte líneas: un <code>IntersectionObserver</code> y quitar y volver a poner una clase.', P.si('Sí, mínimo'), P.no, 'Es de la galería, no de las animaciones.'],
  ['—', 'Selector de fondo y formato de video', 'CSS: botones de opción y <code>:has()</code>.', P.no, P.no, '—'],
  ['—', 'Lupa de favicon', 'Un <code>canvas</code> por isotipo, dibujado desde el SVG.', P.si('Sí'), P.no, 'Solo herramienta de esta página.'],
];
const secK = `
  <section class="sec wrap" id="k">
    <header class="sec-h"><span class="sec-k" aria-hidden="true">K</span><div>
      <h2>Cómo se construye cada animación</h2>
      <p>Ninguna necesita una librería. El JavaScript de esta página es de la galería (repetir, arrancar al entrar en pantalla, la lupa): las animaciones son CSS y SVG.</p>
    </div></header>
    <table class="tabla">
      <caption class="vh">Técnica de cada animación</caption>
      <thead><tr><th scope="col">Animación</th><th scope="col">Con qué está hecha</th><th scope="col">¿JS?</th><th scope="col">¿Librería?</th><th scope="col">A tener en cuenta</th></tr></thead>
      <tbody>
        ${rows.map((r) => `<tr><td><small>${r[0]}</small>${r[1]}</td><td data-l="Técnica">${r[2]}</td><td data-l="¿JS?"><span>${r[3]}</span></td><td data-l="¿Librería?"><span>${r[4]}</span></td><td data-l="Ojo">${r[5]}</td></tr>`).join('\n        ')}
      </tbody>
    </table>
    <div class="legend">
      <p>Con «reducir movimiento» activado en el sistema, todas las piezas se muestran en su estado final y el botón «Repetir» se oculta.</p>
      <p>Los SVG estáticos de cada isotipo y lockup (color, monocromo y negativo) están en la carpeta <span class="mono">assets/</span>, con el nombre ya trazado: no dependen de tener la tipografía instalada.</p>
    </div>
  </section>`;

const favicon = 'data:image/svg+xml,' + encodeURIComponent(isoSvg('a', 'color', 64).replace(/\n\s*/g, ''));
const marksJson = JSON.stringify(Object.fromEntries(order.map((id) => [id, isoSvg(id, 'color', 64).replace(/\n\s*/g, '')]))).replace(/</g, '\\u003c');

const html = `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Marca en movimiento</title>
<meta name="description" content="LAB-1: prototipos de animación del logo de Consultorio Online y de su evolución a monograma CO.">
<meta name="robots" content="noindex">
<link rel="icon" href="${favicon}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Onest:wght@200..800&display=swap">
<style>
${css}
</style>
</head>
<body>
  ${defs}

  <header class="bar">
    <div class="wrap bar-in">
      <a class="bar-id mono" href="#top" aria-label="LAB-1, volver arriba">${use('m-a')}<span>LAB-1</span></a>
      <nav class="bar-nav mono" aria-label="Secciones">
        <a href="#a">A · Sello C</a><a href="#b">B · Monograma CO</a><a href="#c">C · Wordmark</a><a href="#t">Tamaños</a><a href="#k">Construcción</a>
      </nav>
      <fieldset class="bgsel">
        <legend class="vh">Fondo de la galería</legend>
        <label><input type="radio" name="bg" id="bg-claro" checked><i class="sw-claro"></i>Claro</label>
        <label><input type="radio" name="bg" id="bg-app"><i class="sw-app"></i>App</label>
        <label><input type="radio" name="bg" id="bg-sky"><i class="sw-sky"></i>Sky</label>
        <label><input type="radio" name="bg" id="bg-navy"><i class="sw-navy"></i>Navy</label>
      </fieldset>
    </div>
  </header>

  <main id="top">
  <section class="hero wrap">
    <div>
      <p class="eyebrow mono">Plan GA · LAB-1 · Prototipos para elegir</p>
      <h1>Marca en <span>movimiento</span></h1>
      <p class="lead">El Sello C tal como está hoy, puesto a moverse; tres caminos para llevarlo a un monograma CO, y el nombre completo animado. Nada de esto es código de producción: es para mirar, comparar y elegir.</p>
      <ul class="how mono">
        <li><b>01</b><span>El selector de arriba cambia el fondo de toda la galería: claro, degradé de la app, sky profundo o navy.</span></li>
        <li><b>02</b><span>Cada pieza arranca cuando entra en pantalla y se repite con su botón.</span></li>
        <li><b>03</b><span>Al final: prueba de tamaños (el favicon incluido) y cómo se construye cada una.</span></li>
      </ul>
    </div>
    <div class="hero-fig fx-a1" data-anim>
      ${live.a()}
      ${REP}
    </div>
  </section>
${secA}
${secB}
${secC}
${secT}
${secK}
  </main>

  <footer class="foot wrap">
    ${lockup('m-a')}
    <span class="mono">LAB-1 · Marca en movimiento · prototipo, no es código de producción</span>
  </footer>

<script>window.__LAB1_MARKS__ = ${marksJson};</script>
<script>
${js}
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log('index.html', (html.length / 1024).toFixed(1) + ' KB');
console.log('assets:', files.length, 'archivos');
if (wm) console.log('metricas', JSON.stringify(wm.metrics));

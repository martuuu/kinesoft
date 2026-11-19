// MKT-1 · Prototipo de redes: la grilla de 9 (dos variantes) y los 6 posteos, en un solo HTML autocontenido.
// Uso: node brand-kit/prototipos/mkt-1-redes/_fuente/build.mjs
//
// Se arma sobre el sistema aprobado en LAB-4, sin copiarlo: importa su `kit.css`, sus patrones y sus escenas desde
// `../../lab-4-sistema/_fuente/`. Si allá cambia un patrón o una escena, se vuelve a correr y las piezas quedan al día.
//
// Cómo está hecha cada pieza: un lienzo de 1080 × 1350 px (el tamaño real del archivo de Instagram) que se achica con
// `transform: scale()` para entrar en su marco. Para exportarla (MKT-2) alcanza con darle 1080 px de ancho al marco y
// capturarla. El marco `.crop` muestra lo que deja ver el perfil: el centro 3:4 (1012 × 1350).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pat } from '../../lab-4-sistema/_fuente/patterns.mjs';
import * as S from '../../lab-4-sistema/_fuente/scenes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const kit = fs.readFileSync(path.join(here, '../../lab-4-sistema/_fuente/kit.css'), 'utf8');

// ── Datos a completar (se ven en las piezas con borde punteado) ───────────
const WEB = 'consultorio-online.com';            // dominio de los prototipos de LAB-4: confirmar el final
const USER = '@consultorioonline';               // usuario de Instagram: sin verificar disponibilidad
const LEY = `Para más información o limitaciones aplicables consulte en www.${WEB}/condiciones`;
const todo = (t) => `<span class="todo">${t}</span>`;
const fin = '<i class="fin"></i>';
const n = (v) => Math.round(v * 10) / 10;

// ── Logo según el fondo ───────────────────────────────────────────────────
const logo = (tone) => `<span class="logo">${S.LOGO(tone === 't-sky' ? 'neg' : '')}<span><b>Consultorio</b> <em>Online</em></span></span>`;

// ══ 1 · La grilla de 9 ════════════════════════════════════════════════════
// El mosaico que se ve en el perfil mide 3036 × 4050 (3 × 1012 por 3 × 1350). Cada archivo es de 1080 × 1350: muestra su
// ventana de 1012 más 34 px a cada lado, que solo se ven en el feed. Ahí el dibujo SIGUE (el archivo de al lado empieza
// 34 px antes): en el perfil las piezas calzan sin salto y en el feed ningún trazo termina antes del borde.
// Geometría del Sello C, sin deformar (`kine-logo.tsx`): apertura de 110°, trazo = 6,5/12 del radio, punto = 4,4/12.
// Radio 900: es el que deja el punto lima entero dentro de G6, con 64 px de aire hasta la costura con G5.
const M = { W: 3036, H: 4050, cx: 1518, cy: 2025, R: 900 };
const D = Math.PI / 180, SW = M.R * 6.5 / 12, DOT = M.R * 4.4 / 12;
const cArc = (r) => `M${n(M.cx + r * Math.cos(-55 * D))} ${n(M.cy + r * Math.sin(-55 * D))}A${r} ${r} 0 1 0 ${n(M.cx + r * Math.cos(55 * D))} ${n(M.cy + r * Math.sin(55 * D))}`;
const sello = `<path d="${cArc(M.R)}" fill="none" stroke="#fff" stroke-width="${SW}" stroke-linecap="round"/><circle cx="${M.cx + M.R}" cy="${M.cy}" r="${DOT}" fill="#c8f564"/>`;
function mosaic(v) {
  if (v === 'a') {
    // A · Baldosa: el perfil entero es el logo. El fondo es el degradé de la baldosa (sky 700 → sky 500), de esquina a esquina.
    return `<linearGradient id="mga" gradientUnits="userSpaceOnUse" x1="-34" y1="0" x2="3070" y2="4050"><stop offset="0" stop-color="#1f4fbe"/><stop offset="1" stop-color="#5e92cc"/></linearGradient>`
      + `<g id="mos-a"><rect x="-40" y="-10" width="3120" height="4070" fill="url(#mga)"/>${sello}</g>`;
  }
  // B · Ondas sobre Navy: el mismo Sello C con las ondas de la C alrededor (el patrón aprobado), para que las piezas de
  // las esquinas no queden vacías cuando se ven sueltas.
  let waves = '';
  for (let k = 1; k <= 9; k++) { const t = k / 9, r = Math.round(M.R + SW / 2 + 60 + k * 168); waves += `<path d="${cArc(r)}" fill="none" stroke="#3d74b5" stroke-width="${n(44 - 36 * Math.pow(t, .6))}" stroke-linecap="round" opacity="${n(.62 - .5 * Math.pow(t, .7))}"/>`; }
  return `<linearGradient id="mgb" gradientUnits="userSpaceOnUse" x1="-34" y1="0" x2="1400" y2="4050"><stop offset="0" stop-color="#14263f"/><stop offset=".5" stop-color="#0f1e33"/><stop offset="1" stop-color="#0f1e33"/></linearGradient>`
    + `<radialGradient id="mgl" gradientUnits="userSpaceOnUse" cx="${M.cx}" cy="${M.cy}" r="1900"><stop offset="0" stop-color="#1f4fbe" stop-opacity=".5"/><stop offset=".55" stop-color="#1f4fbe" stop-opacity=".16"/><stop offset="1" stop-color="#1f4fbe" stop-opacity="0"/></radialGradient>`
    + `<g id="mos-b"><rect x="-40" y="-10" width="3120" height="4070" fill="url(#mgb)"/><rect x="-40" y="-10" width="3120" height="4070" fill="url(#mgl)"/>${waves}`
    + `<circle cx="${M.cx + M.R}" cy="${M.cy}" r="${DOT + 70}" fill="none" stroke="#c8f564" stroke-width="5" opacity=".34"/><circle cx="${M.cx + M.R}" cy="${M.cy}" r="${DOT + 150}" fill="none" stroke="#c8f564" stroke-width="3" opacity=".16"/>${sello}</g>`;
}
const tile = (v, i) => `<svg class="mos" viewBox="${(i % 3) * 1012 - 34} ${Math.floor(i / 3) * 1350} 1080 1350" aria-hidden="true" focusable="false"><use href="#mos-${v}"/></svg>`;

// Qué dice cada pieza. Cada una tiene sentido sola (en el feed se ve una por vez) y juntas arman el logo.
const G = [
  { id: 'G1', obj: 'Agenda', pos: 'top', k: 'Agenda', t: 'Tu día, de un vistazo', s: 'Agenda por profesional, en vivo: quién llegó y quién está en atención.' },
  { id: 'G2', obj: 'Turnero', pos: 'top', k: 'Turnero online', t: 'Turnos online, con tu link', s: 'Tus pacientes eligen día y horario. Vos ponés las reglas.' },
  { id: 'G3', obj: 'Para quién', pos: 'top', sm: 1, k: 'Para quién', t: 'Para quien atiende solo y para el consultorio con Secretaría', s: 'Kinesiología, osteopatía, psicología, nutrición, medicina de consultorio.' },
  { id: 'G4', obj: 'Historia clínica', pos: 'band', k: 'Historia clínica', t: 'La historia clínica, ordenada', s: 'Cada registro con su fecha y su autor.' },
  { id: 'G5', obj: 'Marca', pos: 'mid', t: 'Toda la gestión de tu consultorio, en un solo lugar' },
  { id: 'G6', obj: 'Portal del paciente', pos: 'dot', k: 'Portal del paciente', t: 'Online', s: 'Tus pacientes cancelan, reprograman y pagan desde el celular.' },
  { id: 'G7', obj: 'Cobros', pos: 'bot', k: 'Cobros', t: 'Cobrá la seña antes del turno', s: 'Links de pago con Mercado Pago, cargos por ausencia y caja del día.', band: `<span class="todo-l">${USER}</span>` },
  { id: 'G8', obj: 'Datos', pos: 'bot', k: 'Seguridad', t: 'Tus datos, cuidados', s: 'Verificación en dos pasos, exportación y supresión a pedido.', band: `<span class="todo-l">${WEB}</span>` },
  { id: 'G9', obj: 'Llamado a la acción', pos: 'bot', k: 'Empezá hoy', t: 'Probalo 14 días gratis', s: 'Sin tarjeta. Link en la bio.', band: LEY, ley: 1 },
];
function gpiece(v, i) {
  const g = G[i];
  const k = g.k ? `<div class="g-k">${g.k}</div>` : '';
  let inner;
  if (g.pos === 'mid') inner = `<div class="g g-mid"><div class="g-wm"><b>Consultorio</b> <em>Online</em></div><div class="g-t">${g.t}${fin}</div><div class="g-s">Gestión para consultorios de salud.</div></div>`;
  else if (g.pos === 'dot') inner = `<div class="g g-kdot">${k}</div><div class="g g-in">${g.t}<i class="fin" style="--fin:#1f4fbe"></i></div><div class="g g-low"><div class="g-s">${g.s}</div></div>`;
  else inner = `<div class="g g-${g.pos}${g.sm ? ' sm' : ''}">${k}<div class="g-t">${g.t}${fin}</div><div class="g-s">${g.s}</div></div>`;
  return `<div class="pz gp gp-${v} t-${v === 'a' ? 'sky' : 'navy'}" data-id="${g.id}">${tile(v, i)}${inner}${g.band ? `<div class="gband${g.ley ? ' is-ley' : ''}">${g.band}</div>` : ''}</div>`;
}
const ORDER = { G9: 1, G8: 2, G7: 3, G6: 4, G5: 5, G4: 6, G3: 7, G2: 8, G1: 9 };
const profile = (v, name) => `<div class="ig">
  <div class="ig-bar"><span>${USER.slice(1)}</span><i></i></div>
  <div class="ig-hd"><div class="ig-av"><svg viewBox="0 0 60 60" aria-hidden="true"><rect width="60" height="60" fill="url(#co-sky)"/><path d="M36.28 20.17A12 12 0 1 0 36.28 39.83" fill="none" stroke="#fff" stroke-width="6.5" stroke-linecap="round"/><circle cx="41.4" cy="30" r="4.4" fill="#c8f564"/></svg></div>
    <dl><div><dt>9</dt><dd>publicaciones</dd></div><div><dt>—</dt><dd>seguidores</dd></div><div><dt>—</dt><dd>seguidos</dd></div></dl></div>
  <div class="ig-bio"><b>Consultorio Online | Turnos y agenda</b><span>Software</span><p>Toda la gestión de tu consultorio, en un solo lugar: agenda, turnos online, historia clínica y cobros. Probalo 14 días, sin tarjeta.</p><a>${WEB}</a></div>
  <div class="ig-hl">${['Empezá', 'Turnero', 'Portal', 'Cobros', 'Planes'].map((h, j) => `<div><i class="${j % 2 ? 'n' : 's'}"></i><span>${h}</span></div>`).join('')}</div>
  <div class="ig-grid" aria-label="Grilla ${name} como se ve en el perfil">${G.map((_, i) => `<div class="fr crop">${gpiece(v, i)}</div>`).join('')}</div>
</div>`;
const loose = (v) => `<div class="loose">${G.map((g, i) => `<figure><div class="fr">${gpiece(v, i)}</div><figcaption><b>${g.id}</b><span>${g.obj}</span><em>se sube ${ORDER[g.id]}.ª</em></figcaption></figure>`).join('')}</div>`;

// ══ 2 · Los 6 posteos ═════════════════════════════════════════════════════
const top = (tone, i, N) => `<div class="pz-top">${logo(tone)}<span class="pz-n">${i}/${N}</span></div>`;
const ley = () => `<div class="pz-ley">${LEY}</div>`;
const wrap = (tone, cls, body, o = {}) => `<div class="pz ${tone} ${cls}${o.ley ? ' has-ley' : ''}${o.grain ? ' grain' : ''}">${o.pat || ''}<div class="pz-in">${body}</div>${o.ley ? ley() : ''}</div>`;

/** Portada: logo arriba a la izquierda, titular abajo a la izquierda y el foco del patrón arriba a la derecha (la diagonal de LAB-2). */
const cover = ({ tone = 't-sky', p, po = {}, chip, k, t, s, tc = '', i = 1, N, ...o }) => wrap(tone, 'pz-cover',
  `${top(tone, i, N)}<div class="pz-end velo">${chip ? `<div class="pz-chip">${chip}</div>` : ''}<div class="pz-k">${k}</div><div class="pz-t ${tc}">${t}${fin}</div>${s ? `<div class="pz-s">${s}</div>` : ''}</div><div class="pz-sw">Deslizá →</div>`,
  { ...o, grain: p === 'bruma', pat: pat(p, 1080, 1350, po) });

/** Paso con escena de producto: App claro + Bruma (el fondo callado), titular arriba, escena abajo y «Datos ficticios». */
const step = ({ k, t, s, scene, z = 2.3, i, N, ...o }) => wrap('t-app', 'pz-step',
  `${top('t-app', i, N)}<div class="pz-hd"><div class="pz-k">${k}</div><div class="pz-t m">${t}${fin}</div><div class="pz-s">${s}</div></div><div class="pz-sc"><div class="pz-z" style="zoom:${z}">${scene}</div></div><div class="fict">Datos ficticios</div>`,
  { ...o, grain: true, pat: pat('bruma', 1080, 1350, { fx: .66, fy: .7 }) });

/** Plan: en grande el equivalente mensual pagando el año; debajo, más chico y SIN tachar, el precio regular (§2c del plan). */
const plan = ({ tone, name, users, price, reg, who, items, gift, sitio, i, N }) => wrap(tone, 'pz-plan',
  `${top(tone, i, N)}<div class="pz-hd"><div class="pz-k">${users}</div><div class="pl-name">${name}</div></div>`
  + (price ? `<div class="pl-price"><span>$</span>${price}</div><div class="pl-unit">por mes, pagando el año</div><div class="pl-reg">Precio regular: $&nbsp;${reg} por mes</div>` : '<div class="pl-price wide">A medida</div><div class="pl-unit">lo armamos con vos</div>')
  + `<p class="pl-who">${who}</p><ul class="pl-list">${items.map((x) => `<li>${x}</li>`).join('')}</ul>`
  + `<div class="pz-end">${gift ? '<div class="pz-chip">+ Sitio web bonificado</div><div class="pl-note">Oferta lanzamiento, pagando el año.</div>' : ''}${sitio ? '<div class="pl-note">Sitio web: $&nbsp;149.000 por única vez.</div>' : ''}</div>`, { ley: !!price });

/** Texto: una idea, una lista corta y, si cierra el carrusel, el llamado a la acción. */
const text = ({ tone = 't-navy', p, po = {}, k, t, tc = 'm', s, items, extra = '', cta, i, N, ...o }) => wrap(tone, 'pz-text',
  `${top(tone, i, N)}<div class="pz-hd velo"><div class="pz-k">${k}</div><div class="pz-t ${tc}">${t}${fin}</div>${s ? `<div class="pz-s">${s}</div>` : ''}</div>${items ? `<ol class="pz-ol">${items.map((x, j) => `<li><b>${j + 1}</b><span>${x}</span></li>`).join('')}</ol>` : ''}${extra}${cta ? `<div class="pz-end"><div class="pz-cta">${cta}<i>↗</i></div></div>` : ''}`,
  { ...o, grain: p === 'bruma', pat: p ? pat(p, 1080, 1350, po) : '' });

const linkPill = `<div class="pz-share"><div class="pz-lk"><svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 8a2.6 2.6 0 0 0 3.7 0l2-2A2.6 2.6 0 0 0 8 2.3l-.7.7M8 6a2.6 2.6 0 0 0-3.7 0l-2 2A2.6 2.6 0 0 0 6 11.7l.7-.7"/></svg><span>${WEB}/c/almagro</span></div><ul><li>WhatsApp</li><li>Bio de Instagram</li><li>Tu sitio web</li></ul></div>`;
const baseMock = `<div class="bm"><i>CA</i><b>Consultorio Almagro</b><span>Kinesiología y osteopatía · Almagro, CABA</span><div class="bm-b"><span>Sacar turno</span><span class="gh">Ingresar</span></div></div>`;
const appIcon = `<div class="ai"><div><i>CA</i><span>Almagro</span></div><p>Agregar a la pantalla de inicio</p></div>`;

const POSTS = [
  { id: 'P1', name: 'Planes', goal: 'Que se entienda en 30 segundos qué plan corresponde y cuánto sale. Aplica la regla nueva de precios: en grande el equivalente mensual pagando el año; el regular, más chico y sin tachar.',
    need: 'Precios cargados en Plataforma, BIL (prueba y pago anual), página de condiciones y OK del abogado.', slides: (N) => [
      cover({ p: 'ondas', po: { fx: .8, fy: .27, k: .92 }, k: 'Planes y precios', t: 'Elegí tu plan', s: 'Tres planes con precio cerrado y uno a medida. Todos con 14 días de prueba, sin tarjeta.', N, ley: 1 }),
      plan({ tone: 't-claro', name: 'Individual', users: '1 usuario', price: '26.910', reg: '29.900', who: 'Para atender solo.', items: ['Agenda y turnero online', 'Historia clínica con fichas en PDF', 'Cobros, obras sociales y reportes', 'Portal del paciente'], sitio: 1, i: 2, N }),
      plan({ tone: 't-sky', name: 'Consultorio', users: 'Hasta 5 usuarios', price: '71.910', reg: '79.900', who: 'Para un equipo.', items: ['Todo lo del plan Individual', 'Agenda compartida con tu equipo', 'Salas: los turnos por consultorio físico'], gift: 1, i: 3, N }),
      plan({ tone: 't-navy', name: 'Clínica', users: 'Hasta 10 usuarios', price: '125.910', reg: '139.900', who: 'Para equipos más grandes.', items: ['Todo lo del plan Consultorio', 'Sala de espera con llamado de pacientes', 'Pantalla de TV para la sala'], gift: 1, i: 4, N }),
      text({ tone: 't-app', p: 'bruma', po: { fx: .66, fy: .68 }, k: 'Más de 10 usuarios', t: 'Libre', tc: '', s: 'A medida, para instituciones o necesidades especiales. Usuarios y cupos según lo que haga falta: lo armamos con vos.', cta: 'Escribinos · link en la bio', i: 5, N }),
      text({ tone: 't-navy', p: 'ondas', po: { fx: .92, fy: .8, k: .7 }, k: 'Cómo se paga', t: 'Pagando el año, 10&nbsp;% menos', i: 6, N, ley: 1, cta: 'Probalo 14 días gratis · link en la bio',
        extra: `<dl class="pz-dl"><div><dt>Individual</dt><dd>$&nbsp;322.920 <small>por año</small></dd></div><div><dt>Consultorio</dt><dd>$&nbsp;862.920 <small>por año</small></dd></div><div><dt>Clínica</dt><dd>$&nbsp;1.510.920 <small>por año</small></dd></div></dl><p class="pz-fine">Mes a mes se paga el precio regular. Precios finales en pesos, vigentes desde ${todo('[fecha]')}.</p>` }),
    ] },
  { id: 'P2', name: 'Oferta lanzamiento', goal: 'Empujar el pago anual en Consultorio y Clínica. Una sola etiqueta lima por pieza; la fecha de fin es un dato a completar.',
    need: 'Lo mismo que P1, más las fechas de inicio y de fin de la oferta.', slides: (N) => [
      cover({ p: 'ondas', po: { fx: .8, fy: .27, k: .92 }, chip: 'Oferta lanzamiento', k: 'Planes Consultorio y Clínica', t: 'Pagás el año y tu sitio web va bonificado', tc: 'm', s: `Hasta el ${todo('[fecha de fin]')}.`, N, ley: 1 }),
      step({ k: 'Qué es el Sitio', t: 'La página de tu consultorio', s: 'Turnos, servicios, profesionales y contacto. Vale $&nbsp;149.000 por única vez.', scene: S.site(), z: 1.36, i: 2, N, ley: 1 }),
      text({ tone: 't-navy', p: 'cadena', po: { y: .9, k: .8, ecos: 3, rot: -8 }, k: 'Cómo funciona', t: 'Tres pasos', i: 3, N, ley: 1,
        items: ['Elegís el plan Consultorio o Clínica.', 'Pagás el año entero, con 10&nbsp;% menos.', 'El sitio web queda bonificado mientras la suscripción esté paga.'],
        extra: `<p class="pz-fine">Vigencia: del ${todo('[fecha de inicio]')} al ${todo('[fecha de fin]')}.</p>` }),
    ] },
  { id: 'P3', name: 'Sitio web del consultorio', goal: 'Explicar los tres niveles (Base, Sitio y Sitio PRO) sin prometer posicionamiento en buscadores.',
    need: 'SIT (los tres niveles) y, por el precio, condiciones y OK del abogado.', slides: (N) => [
      cover({ tone: 't-navy', p: 'trama', po: { cx: .78, cy: .43, R: .23 }, k: 'Sitio web del consultorio', t: 'Tu consultorio, con página propia', tc: 'm', s: 'Tres niveles, según lo que necesites.', N }),
      text({ tone: 't-claro', k: 'Nivel 1 · Incluido en todos los planes', t: 'Base', tc: '', s: 'Tu logo, tu nombre y los accesos para sacar turno e ingresar.', extra: `<div class="pz-sc"><div class="pz-z">${baseMock}</div></div><div class="fict">Datos ficticios</div>`, i: 2, N }),
      step({ k: 'Nivel 2 · $&nbsp;149.000 por única vez', t: 'Sitio', s: 'Turnos, servicios, profesionales y contacto. Tres estilos para elegir, con tus fotos y tus colores.', scene: S.site(), z: 1.36, i: 3, N, ley: 1 }),
      text({ tone: 't-sky', p: 'bruma', po: { fx: .7, fy: .72 }, k: 'Nivel 3 · A presupuesto', t: 'Sitio PRO', tc: '', s: 'Dominio propio y diseño a medida, con tu identidad también en el portal del paciente.', cta: 'Escribinos · link en la bio', i: 4, N }),
      text({ tone: 't-navy', p: 'ondas', po: { fx: .82, fy: .8, k: .8 }, k: 'Lo manejás vos', t: 'Se configura desde la app', s: 'En Configuración › Sitio web: tus textos, tus fotos y tus colores.', cta: 'Conocelo · link en la bio', i: 5, N }),
    ] },
  { id: 'P4', name: 'Turnero online', goal: 'Mostrar la mecánica de punta a punta, con la pantalla real (datos ficticios).',
    need: 'Nada legal. No prometer recordatorios por WhatsApp (está apagado).', slides: (N) => [
      cover({ p: 'cadena', po: { y: .4, k: 1.05, ecos: 5 }, k: 'Turnero online', t: 'Tus pacientes sacan turno desde tu link', tc: 'm', s: 'Así funciona, paso a paso.', N }),
      text({ tone: 't-claro', k: 'Paso 1', t: 'Compartís tu link', s: 'Por WhatsApp, en tu bio de Instagram o en tu sitio web.', extra: `<div class="pz-sc"><div class="pz-z">${linkPill}</div></div>`, i: 2, N }),
      step({ k: 'Paso 2', t: 'Tu paciente elige', s: 'Profesional, servicio, día y horario, desde el celular.', scene: S.turneroPick(), z: 2.25, i: 3, N }),
      step({ k: 'Paso 3 · Si la pedís', t: 'Paga la seña', s: 'Con Mercado Pago, directo a la cuenta del consultorio.', scene: S.cobrosOnline(), z: 2.2, i: 4, N }),
      step({ k: 'Paso 4', t: 'Te llega el aviso', s: 'Por mail y en el celular. El turno ya está en tu agenda.', scene: S.lockPush(), z: 2.15, i: 5, N }),
      text({ tone: 't-navy', p: 'ondas', po: { fx: .84, fy: .82, k: .8 }, k: 'Tus reglas', t: 'Vos decidís cómo se reserva', items: ['Qué servicios se pueden reservar.', 'Con cuánta anticipación.', 'Si se paga una seña y de cuánto.'], cta: 'Conocé el turnero · link en la bio', i: 6, N }),
    ] },
  { id: 'P5', name: 'Portal del paciente', goal: 'Que el profesional vea el valor para sus pacientes: menos mensajes para el consultorio, más autonomía para ellos.',
    need: 'Confirmar qué puede pagar el paciente desde el portal antes de la pieza 4.', slides: (N) => [
      cover({ p: 'bruma', po: { fx: .66, fy: .3 }, k: 'Portal del paciente', t: 'Tus pacientes resuelven desde el celular', tc: 'm', s: 'Ven sus turnos, cancelan, reprograman y pagan.', N }),
      step({ k: 'Sus turnos', t: 'Ven lo que viene', s: 'El próximo turno y los anteriores, en un solo lugar.', scene: S.portal(), z: 2.5, i: 2, N }),
      step({ k: 'Sin llamar', t: 'Cancelan o reprograman', s: 'Dentro del plazo que definas vos.', scene: S.mailTurno(), z: 2.1, i: 3, N }),
      step({ k: 'Pagos', t: 'Pagan online', s: 'La seña o el turno completo, con Mercado Pago.', scene: S.cobrosOnline(), z: 2.2, i: 4, N }),
      text({ tone: 't-navy', p: 'ondas', po: { fx: .9, fy: .9, k: .7 }, k: 'En el celular', t: 'Lo instalan como una app', s: 'Desde el navegador, sin pasar por la tienda.', extra: `<div class="pz-sc"><div class="pz-z">${appIcon}</div></div>`, cta: 'Conocé el portal · link en la bio', i: 5, N }),
    ] },
  { id: 'P6', name: 'Cobros', goal: 'Mostrar el circuito de la plata, de la seña a la caja y los reportes.',
    need: 'Nada legal. Montos ficticios en las escenas; nunca métricas.', slides: (N) => [
      cover({ tone: 't-navy', p: 'ondas', po: { fx: .8, fy: .27, k: .92 }, k: 'Cobros', t: 'Cobrá antes, durante y después del turno', tc: 'm', s: 'El circuito completo, de la seña a la caja.', N }),
      step({ k: 'Antes del turno', t: 'La seña', s: 'O el turno completo, con un link de pago de Mercado Pago.', scene: S.lockPush(), z: 2.15, i: 2, N }),
      step({ k: 'Si no viene', t: 'El cargo por ausencia', s: 'Por ausencia o por cancelación tarde, según tu regla.', scene: S.cobrosOnline(), z: 2.2, i: 3, N }),
      step({ k: 'En el consultorio', t: 'El cobro del turno', s: 'En efectivo, transferencia, tarjeta o Mercado Pago. Queda en la caja del día.', scene: S.cobro(), z: 2.5, i: 4, N }),
      step({ k: 'Al cierre', t: 'La caja y el reparto', s: 'Qué entró, por qué medio y cuánto le corresponde a cada profesional.', scene: S.caja(true), z: 1.75, i: 5, N }),
      step({ k: 'A fin de mes', t: 'Los reportes', s: 'Ingresos, turnos y pacientes, exportables a Excel.', scene: S.reportes(), z: 2.45, i: 6, N }),
    ] },
];

// ══ Página ════════════════════════════════════════════════════════════════
const CSS = `
/* ── La página (lo de afuera de las piezas) ── */
body{background:var(--bg-claro);color:var(--navy-900);font-size:17px}
.pg{max-width:1500px;margin-inline:auto;padding:clamp(28px,5vw,72px) var(--gut)}
.pg-hd{display:grid;gap:20px;max-width:900px;margin-bottom:clamp(40px,6vw,84px)}
.pg h2{margin-top:10px}
.sec2{border-top:3px solid var(--navy-900);padding:34px 0 clamp(56px,7vw,100px);display:grid;gap:30px}
.sec2>header{display:grid;gap:14px;max-width:820px}
.note{font-size:15.5px;line-height:1.5;color:var(--navy-500);max-width:62em}
.note b{color:var(--navy-900)}
.pg code{font-family:var(--mono);font-size:.88em;color:var(--navy-700)}
.tog{display:inline-flex;align-items:center;gap:10px;font-size:14px;font-weight:700;color:var(--sky-700);padding:9px 16px;border-radius:999px;border:1.5px solid rgba(31,79,190,.3);justify-self:start}
.tog[aria-pressed=true]{background:var(--sky-700);color:#fff;border-color:var(--sky-700)}
.vs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:clamp(20px,4vw,56px);align-items:start}
.v-hd{display:grid;gap:8px;margin-bottom:18px}
.v-hd b{font-size:24px;font-weight:800;letter-spacing:-.035em}
.v-hd span{font-size:15px;line-height:1.45;color:var(--navy-500)}
/* Perfil: una maqueta neutra de cómo se ve la cuenta (no es una captura de Instagram). */
.ig{max-width:430px;margin-inline:auto;background:#fff;border-radius:34px;border:1px solid var(--line);box-shadow:0 30px 70px rgba(15,30,51,.14);overflow:hidden;color:var(--navy-900)}
.ig-bar{display:flex;justify-content:space-between;align-items:center;padding:18px 18px 6px;font-weight:700;font-size:17px;letter-spacing:-.02em}
.ig-bar i{width:20px;height:14px;border-block:2px solid currentColor;position:relative}.ig-bar i::after{content:"";position:absolute;inset:4px 0 auto;border-top:2px solid currentColor}
.ig-hd{display:flex;align-items:center;gap:22px;padding:12px 18px}
.ig-av{width:84px;height:84px;border-radius:50%;overflow:hidden;flex:none;box-shadow:0 0 0 3px #fff,0 0 0 5px var(--lime-300)}
.ig-av svg{width:100%;height:100%}
.ig-hd dl{display:flex;flex:1;justify-content:space-around;text-align:center}
.ig-hd dt{font-weight:700;font-size:17px}.ig-hd dd{font-size:12.5px;color:var(--navy-500);margin:0}
.ig-bio{padding:2px 18px 12px;font-size:13.5px;line-height:1.4;display:grid;gap:1px}
.ig-bio span{color:var(--navy-300)}.ig-bio a{color:var(--sky-700);font-weight:600}
.ig-hl{display:flex;gap:14px;padding:6px 18px 16px;overflow:hidden}
.ig-hl div{display:grid;gap:5px;justify-items:center;font-size:11.5px}
.ig-hl i{width:58px;height:58px;border-radius:50%;display:block;box-shadow:0 0 0 2px #fff,0 0 0 3px var(--navy-100);position:relative}
.ig-hl i.s{background:var(--bg-sky)}.ig-hl i.n{background:var(--navy-900)}
.ig-hl i::after{content:"";position:absolute;inset:0;margin:auto;width:12px;height:12px;border-radius:50%;background:var(--lime-300)}
.ig-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:2px;background:#fff;border-top:1px solid var(--line)}
.loose{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px 16px}
.loose figcaption,.pc figcaption{display:flex;gap:8px;align-items:baseline;padding:9px 2px 0;font-size:13.5px;color:var(--navy-500)}
.loose figcaption b{color:var(--navy-900);font-size:15px}.loose figcaption em{margin-left:auto;font-style:normal;font-family:var(--mono);font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--navy-300)}
.post{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:28px;padding:28px 0;border-top:1px solid rgba(15,30,51,.14)}
.post h3{font-size:34px;font-weight:800;letter-spacing:-.045em;line-height:1;margin:8px 0 14px}
.post-i p{font-size:15px;line-height:1.5;color:var(--navy-500)}.post-i p+p{margin-top:10px}.post-i p b{color:var(--navy-900)}
.pc{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:18px 14px}
@media (max-width:1000px){.vs,.post{grid-template-columns:1fr}.loose{gap:14px 8px}}

/* ── El marco y el lienzo de 1080 × 1350 ── */
.fr{position:relative;aspect-ratio:4/5;overflow:hidden;background:#dfe7f2;border-radius:calc(26px*var(--z,.3))}
.fr.crop{aspect-ratio:1012/1350;border-radius:0}
.pz{position:absolute;top:0;left:0;width:1080px;height:1350px;transform-origin:0 0;transform:scale(var(--z,.3));overflow:hidden;isolation:isolate;font-size:32px;line-height:1.4;letter-spacing:-.01em;font-weight:450;text-align:left}
.fr.crop .pz{left:calc(-34px*var(--z,.3))}
.pz .pat *{animation:none!important}
/* Zona segura (x 94 a 986, y 60 a 1290) y lo que recorta el perfil (34 px por lado): se prenden con el botón. */
.pz::after{content:"";position:absolute;inset:60px 94px;border:3px dashed #ff3d8b;box-shadow:0 0 0 2000px rgba(255,61,139,.0);pointer-events:none;display:none;z-index:9}
.pz::before{content:"";position:absolute;inset:0 34px;border-inline:3px solid rgba(255,61,139,.55);pointer-events:none;display:none;z-index:9}
.show-safe .fr:not(.crop) .pz::after,.show-safe .fr:not(.crop) .pz::before{display:block}

/* ── Piezas: lo común ── */
.pz-in{position:absolute;inset:0;padding:92px 94px 96px;display:flex;flex-direction:column}
.pz.has-ley .pz-in{padding-bottom:164px}
.pz-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:64px}
.pz .logo{font-size:34px;gap:16px;color:var(--ink);--logo-2:var(--ink3)}.pz .logo .lg{--m:58px}
.pz.t-claro .logo,.pz.t-app .logo{--logo-2:var(--sky-700)}
.pz-n{font-family:var(--mono);font-size:22px;letter-spacing:.06em;color:var(--ink3)}
.pz-k{font-family:var(--mono);font-size:24px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);display:flex;align-items:center;gap:14px;margin-bottom:24px}
.pz-k::before{content:"";width:12px;height:12px;border-radius:50%;background:var(--fin);flex:none}
.pz-t{font-size:112px;font-weight:800;letter-spacing:-.055em;line-height:.94;text-wrap:balance;color:var(--ink)}
.pz-t.m{font-size:90px;line-height:.96}
.pz-s{font-size:40px;line-height:1.26;letter-spacing:-.02em;color:var(--ink2);margin-top:28px;max-width:20em;text-wrap:pretty}
.pz-chip{display:inline-block;background:var(--lime-300);color:var(--navy-900);font-size:34px;font-weight:800;letter-spacing:-.02em;line-height:1.1;padding:13px 30px 14px;border-radius:99px;margin-bottom:34px}
.pz-end{margin-top:auto}
.pz .velo{--velo:var(--p-bgat)}
.pz-sw{position:absolute;right:94px;top:1244px;font-family:var(--mono);font-size:22px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3)}
.pz.has-ley .pz-sw{top:1150px}
.pz-ley{position:absolute;left:0;right:0;bottom:0;min-height:112px;background:#0a1626;color:#fff;font-size:25px;font-weight:700;text-transform:uppercase;line-height:1.25;letter-spacing:.01em;padding:16px 94px;display:flex;align-items:center;justify-content:center;text-align:center;z-index:2}
.fict{font-family:var(--mono);font-size:20px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink3)}
.pz .todo{font-size:.78em;padding:.1em .45em;border-width:3px;border-radius:12px;vertical-align:.06em;white-space:nowrap}
.todo-l{text-decoration:underline dashed;text-decoration-thickness:3px;text-underline-offset:8px;text-decoration-color:var(--lime-300)}
.pz-sc{flex:1;min-height:0;display:grid;place-items:center;padding:26px 0 30px}
.pz-step .pz-top,.pz-text .pz-top,.pz-plan .pz-top{margin-bottom:54px}
/* Plan */
.pl-name{font-size:84px;font-weight:800;letter-spacing:-.05em;line-height:1;color:var(--ink)}
.pl-price{font-family:var(--mono);font-weight:500;letter-spacing:-.07em;font-size:188px;line-height:1;margin-top:50px;color:var(--ink);white-space:nowrap}
.pl-price span{font-size:.5em;vertical-align:.52em;margin-right:.14em;color:var(--ink3)}
.pl-price.wide{font-family:var(--font);font-weight:800;letter-spacing:-.055em;font-size:150px}
.pl-unit{font-size:38px;font-weight:700;letter-spacing:-.02em;margin-top:12px;color:var(--ink)}
.pl-reg{font-size:30px;color:var(--ink3);margin-top:6px}
.pl-who{font-size:42px;font-weight:700;letter-spacing:-.02em;color:var(--ink);margin-top:46px;padding-top:36px;border-top:3px solid var(--rule)}
.pl-list{margin-top:18px;display:grid;gap:12px}
.pl-list li{display:flex;gap:18px;align-items:baseline;font-size:36px;line-height:1.3;color:var(--ink2)}
.pl-list li::before{content:"";width:12px;height:12px;border-radius:50%;background:var(--fin);flex:none;translate:0 -3px}
.pl-note{font-size:30px;color:var(--ink3)}
.pz-plan .pz-chip{margin-bottom:12px}
/* Texto, lista numerada y cierre */
.pz-ol{margin-top:56px;display:grid;gap:26px;counter-reset:x}
.pz-ol li{display:flex;gap:28px;align-items:flex-start;font-size:40px;line-height:1.24;letter-spacing:-.02em;color:var(--ink)}
.pz-ol b{flex:none;width:64px;height:64px;border-radius:50%;border:3px solid var(--rule);display:grid;place-items:center;font-family:var(--mono);font-size:28px;font-weight:500;color:var(--ink)}
.pz-ol span{padding-top:6px;text-wrap:pretty}
.pz-dl{margin-top:50px;display:grid}
.pz-dl div{display:flex;justify-content:space-between;align-items:baseline;gap:20px;padding:20px 0;border-top:3px solid var(--rule)}
.pz-dl dt{font-size:38px;font-weight:700;letter-spacing:-.02em}
.pz-dl dd{font-family:var(--mono);font-size:44px;letter-spacing:-.05em;margin:0}.pz-dl small{font-family:var(--font);font-size:24px;letter-spacing:0;color:var(--ink3)}
.pz-fine{font-size:28px;line-height:1.35;color:var(--ink3);margin-top:30px;max-width:26em}
.pz-cta{display:inline-flex;align-items:center;gap:20px;background:var(--lime-300);color:var(--navy-900);font-size:34px;font-weight:800;letter-spacing:-.02em;padding:12px 14px 12px 36px;border-radius:99px}
.pz-cta i{width:66px;height:66px;border-radius:50%;background:var(--navy-900);color:var(--lime-300);display:grid;place-items:center;font-style:normal;font-size:32px}
/* Tres maquetas chicas que no son escenas de LAB-4 (datos ficticios) */
.pz-lk{display:flex;align-items:center;gap:22px;background:#fff;border-radius:99px;padding:30px 46px;box-shadow:0 2px 4px rgba(8,16,40,.08),0 30px 70px rgba(6,14,40,.16);font-family:var(--mono);font-size:38px;letter-spacing:-.03em;color:var(--sky-700)}
.pz-lk svg{width:44px;height:44px;flex:none}
.bm{width:640px;border-radius:36px;padding:64px 50px;background:var(--bg-sky);color:#fff;display:grid;justify-items:center;gap:12px;text-align:center;box-shadow:0 30px 70px rgba(6,14,40,.24)}
.bm i,.ai i{font-style:normal;font-weight:800;display:grid;place-items:center;background:#fff;color:var(--sky-700)}
.bm i{width:104px;height:104px;border-radius:30px;font-size:40px;margin-bottom:14px}
.bm b{font-size:52px;font-weight:800;letter-spacing:-.045em;line-height:1}.bm span{font-size:27px;color:#d9e6f6}
.bm-b{display:flex;gap:14px;margin-top:30px}
.bm-b span{font-size:29px;font-weight:700;padding:16px 36px;border-radius:99px;background:var(--lime-300);color:var(--navy-900)}.bm-b span.gh{background:none;color:#fff;box-shadow:inset 0 0 0 3px rgba(255,255,255,.7)}
.pz-share{display:grid;justify-items:center;gap:44px}
.pz-share ul{display:flex;gap:16px}
.pz-share li{font-size:30px;font-weight:700;letter-spacing:-.015em;padding:14px 30px;border-radius:99px;background:rgba(15,30,51,.06);color:var(--navy-700)}
.ai{display:grid;justify-items:center;gap:22px;color:#fff}
.ai div{display:grid;justify-items:center;gap:14px}
.ai i{width:190px;height:190px;border-radius:46px;font-size:72px;box-shadow:0 30px 70px rgba(0,0,0,.4)}
.ai span{font-size:28px;font-weight:600}.ai p{font-family:var(--mono);font-size:22px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink3)}

/* ── La grilla de 9 ── */
.mos{position:absolute;inset:0;width:100%;height:100%}
.gp{color:#fff}
.g{position:absolute}
.g-k{font-family:var(--mono);font-size:23px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;display:flex;align-items:center;gap:14px;margin-bottom:22px;color:#d9e6f6}
.g-k::before{content:"";width:12px;height:12px;border-radius:50%;background:var(--lime-300);flex:none}
.g-t{font-size:96px;font-weight:800;letter-spacing:-.055em;line-height:.94;text-wrap:balance}
.g-s{font-size:37px;line-height:1.28;letter-spacing:-.018em;font-weight:500;margin-top:26px;text-wrap:pretty;color:#eaf1fb}
.g-top{left:94px;top:100px;width:780px}
.g-top.sm .g-t{font-size:74px;line-height:.98}.g-top.sm{width:860px}
.g-bot{left:94px;bottom:176px;width:780px}
/* G4: el texto va en navy sobre el trazo blanco de la C. */
.g-band{left:470px;top:675px;translate:0 -50%;width:420px;color:var(--navy-900)}
.g-band .g-k{color:var(--navy-500);font-size:21px}.g-band .g-k::before{background:var(--sky-700)}
.g-band .g-t{font-size:66px;line-height:.98}.g-band .g-s{font-size:31px;color:var(--navy-700)}
.g-band .fin{--fin:var(--sky-700)}
/* G5: el hueco de la C. */
.g-mid{left:200px;right:130px;top:675px;translate:0 -50%}
.g-wm{font-size:50px;letter-spacing:-.025em;line-height:1;margin-bottom:40px}.g-wm b{font-weight:700}.g-wm em{font-style:normal;font-weight:500;color:var(--sky-300)}
.g-mid .g-t{font-size:84px}.g-mid .g-s{font-family:var(--mono);font-size:23px;letter-spacing:.08em;text-transform:uppercase;color:#d9e6f6;font-weight:500;margin-top:40px}
/* G6: la palabra va adentro del punto lima. */
.g-kdot{left:330px;top:100px}
.g-in{left:428px;top:675px;translate:-50% -52%;font-size:128px;font-weight:800;letter-spacing:-.06em;line-height:1;color:var(--navy-900);white-space:nowrap}
.g-low{left:330px;right:94px;top:1040px}.g-low .g-s{margin:0}
.gband{position:absolute;left:0;right:0;bottom:0;height:112px;background:#0a1626;color:#fff;display:flex;align-items:center;padding:0 94px;font-family:var(--mono);font-size:27px;letter-spacing:.02em}
.gband.is-ley{font-family:var(--font);font-size:25px;font-weight:700;text-transform:uppercase;line-height:1.25;letter-spacing:.01em;justify-content:center;text-align:center}
.gp-b .gband{background:var(--sky-700)}
/* B · sobre Navy las ondas pasan por debajo del texto: un velo navy lo sostiene. */
.gp-b .g-top,.gp-b .g-bot,.gp-b .g-low{isolation:isolate}
.gp-b .g-top::before,.gp-b .g-bot::before,.gp-b .g-low::before{content:"";position:absolute;inset:-70px -90px;background:radial-gradient(closest-side,#0f1e33 42%,transparent);opacity:.86;z-index:-1}
`;

const JS = `
// Cada marco le dice a su lienzo cuánto achicarse: ancho del marco / 1080 (o / 1012 en el recorte del perfil).
const fit = (f) => f.style.setProperty('--z', f.clientWidth / (f.classList.contains('crop') ? 1012 : 1080));
const ro = new ResizeObserver((es) => es.forEach((e) => fit(e.target)));
document.querySelectorAll('.fr').forEach((f) => { fit(f); ro.observe(f); });
document.getElementById('safe').addEventListener('click', (e) => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', on); document.body.classList.toggle('show-safe', on); });
`;

const post = (p) => { const N = p.slides(0).length, sl = p.slides(N); return `<article class="post" id="${p.id.toLowerCase()}"><div class="post-i"><span class="mono kick">${p.id} · carrusel de ${N}</span><h3>${p.name}</h3><p>${p.goal}</p><p><b>Antes de publicarlo:</b> ${p.need}</p></div><div class="pc">${sl.map((s, i) => `<figure><div class="fr">${s}</div><figcaption>${p.id} · ${i + 1} de ${N}</figcaption></figure>`).join('')}</div></article>`; };

export function build() {
  return `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MKT-1 · Redes: la grilla de 9 y los 6 posteos · Consultorio Online</title>
<meta name="robots" content="noindex">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Onest:wght@400..800&display=swap" rel="stylesheet">
<style>${kit}</style>
<style>${CSS}</style>
</head>
<body class="t-claro">
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="co-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f4fbe"/><stop offset="1" stop-color="#5e92cc"/></linearGradient>${mosaic('a')}${mosaic('b')}</defs></svg>
<div class="pg">
<header class="pg-hd">
  <span class="mono kick">MKT-1 · Prototipo para aprobar</span>
  <h1 class="d2">Redes: la grilla de 9 y los 6 posteos${fin}</h1>
  <p class="lead">Las piezas de Instagram con la identidad final: el Sello C, los fondos Sky y Navy, los patrones aprobados, las escenas de producto y la regla nueva de precios. Es HTML: nada está exportado todavía.</p>
  <p class="note"><b>Qué hay que decidir:</b> la variante de grilla (A o B), y si el contenido y el orden de cada carrusel están bien. Lo que tiene <span class="todo">borde punteado</span> es un dato a completar (fechas, dominio, usuario), no diseño. Los textos de cada publicación, el calendario y las reglas están en <code>brand-kit/guidelines/SOCIAL.md</code>.</p>
  <button class="tog" id="safe" type="button" aria-pressed="false">Mostrar zona segura y recorte del perfil</button>
</header>

<section class="sec2" id="grilla">
  <header><span class="mono kick">1 · La grilla de lanzamiento</span><h2 class="d3">Nueve piezas que forman el Sello C${fin}</h2>
  <p class="note">Arriba, cómo se ve en el perfil: Instagram muestra el centro 3:4 de cada publicación. Abajo, las mismas nueve piezas sueltas a 4:5, como salen en el feed: cada una se entiende sola. Se suben de a tres, de abajo hacia arriba (G9 primero), así al final de cada día queda una fila entera. La C no se deformó: conserva la apertura de 110° del logo; por eso sus remates caen cerca de las costuras entre G2, G3, G5 y G6.</p></header>
  <div class="vs">
    <div><div class="v-hd"><span class="mono kick">Variante A</span><b>Baldosa</b><span>El perfil entero es el logo: el degradé de la baldosa, la C blanca y el punto lima. La más fiel y la más simple de sostener; las piezas de las esquinas quedan casi lisas.</span></div>${profile('a', 'A')}</div>
    <div><div class="v-hd"><span class="mono kick">Variante B</span><b>Ondas sobre Navy</b><span>El mismo Sello C sobre Navy, con las ondas de la C alrededor. Más contraste y más textura en cada pieza suelta; el azul de la marca queda en la banda de abajo y en el resplandor.</span></div>${profile('b', 'B')}</div>
  </div>
  <div><div class="v-hd"><span class="mono kick">Variante A · Baldosa · las nueve piezas sueltas a 4:5</span></div>${loose('a')}</div>
  <div><div class="v-hd"><span class="mono kick">Variante B · Ondas sobre Navy · las nueve piezas sueltas a 4:5</span></div>${loose('b')}</div>
</section>

<section class="sec2" id="posteos">
  <header><span class="mono kick">2 · Los seis posteos</span><h2 class="d3">Carruseles a 4:5${fin}</h2>
  <p class="note">Todos siguen la misma diagonal: logo arriba a la izquierda, titular abajo a la izquierda y el foco del patrón arriba a la derecha. Las portadas van sobre Sky o Navy con un patrón; los pasos con pantalla, sobre App claro con Bruma (ya sin el punto lima) y el rótulo «Datos ficticios». Toda pieza con precio, prueba gratis u oferta lleva la banda con la leyenda.</p></header>
  ${POSTS.map(post).join('\n')}
</section>
</div>
<script>${JS}</script>
</body>
</html>
`;
}

const html = build();
fs.writeFileSync(path.join(here, '../index.html'), html);
console.log('index.html', (html.length / 1024).toFixed(0) + ' kB');

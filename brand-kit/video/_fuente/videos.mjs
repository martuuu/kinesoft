// MKT-2 · Los diez videos: 3 reels (guiones de `guidelines/SOCIAL.md` §4), 4 promos y 3 versiones 4:5 para el feed.
// MKT-3 (20-nov) · Prueba de 30 días y 15 % pagando el año (decisiones de Martin del 21-nov); promos de 16 s; aire al principio y al final.
//
// Ritmo: 120 pulsos por minuto → un pulso cada 0,5 s (15 cuadros). TODOS los cortes y los cambios dentro de un plano
// caen en un pulso (o en un medio pulso), para que cualquier música a 120 BPM (o a 60) calce sin editar. Por eso los
// tiempos del guion están corridos unas décimas (3,7 → 4,0; 6,5 → 7,0…). Cada video exporta sus cortes a `cortes/`.
//
// Lo que es dato y no diseño está en DATOS: el dominio y las fechas de la oferta. Con las fechas vacías la pieza las
// muestra con borde punteado y `render.mjs` avisa: una pieza con un dato punteado no se publica (SOCIAL.md §1).
import { cap, brand, lockA1, todo, cta, ondasB, bruma, pat, S, scn, sqAt, cel, motion, KEYFRAMES, FPS } from './kit-video.mjs';

export const DATOS = {
  web: 'consultorio-online.com', // PENDIENTE: es el dominio de los prototipos de LAB-4; confirmar el final
  ofertaDesde: '',               // p. ej. '1 de diciembre'
  ofertaHasta: '',               // p. ej. '28 de febrero'
};
const LEY = `<span>Para más información o limitaciones aplicables consulte en <span class="nb">www.${DATOS.web}/condiciones</span></span>`;
const DESDE = DATOS.ofertaDesde || todo('[fecha de inicio]'), HASTA = DATOS.ofertaHasta || todo('[fecha de fin]');

const F = { 916: { W: 1080, H: 1920, cls: 'f916', txt: '9:16' }, 45: { W: 1080, H: 1350, cls: 'f45', txt: '4:5' } };
const r2 = (v) => Math.round(v * 100) / 100;
const av = (i, c) => `<span class="av" style="--c:${c}">${i}</span>`;
const JP = av('JP', '#1f4fbe'), MS = av('MS', '#3d7010'), PR = av('PR', '#5e92cc'), DR = av('DR', '#6a7b96');
const LINK = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 8a2.6 2.6 0 0 0 3.7 0l2-2A2.6 2.6 0 0 0 8 2.3l-.7.7M8 6a2.6 2.6 0 0 0-3.7 0l-2 2A2.6 2.6 0 0 0 6 11.7l.7-.7"/></svg>';
const CANDADO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="10" height="7" rx="2"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/></svg>';

/** Un plano. `at`/`end` en segundos del video; `fn(r, dur)` devuelve el HTML (`r(t)` pasa de segundo del video a segundo del plano). */
function shot(at, end, o, fn) {
  const dur = r2(end - at), r = (t) => r2(t - at);
  return { at, que: o.que, acc: o.acc || [], html: `<section class="v-shot ${o.tone}${o.ley ? ' has-ley' : ''}" data-at="${at}" data-end="${end}">${o.bg || ''}${fn(r, dur)}</section>` };
}
const gb = 't-navy v-gb', app = 't-app grain';

// ── Apertura y cierre de los reels ───────────────────────────────────────────
/** A5 con el gancho escrito desde el primer cuadro (blanco sobre el azul; navy cuando la pantalla se encoge al sello). */
function abre(lines, o = {}) {
  const a5 = motion('a5-apertura-9x16.svg', 'a5');
  const t = cap(lines, 0, { ds: lines.map((_, i) => (i < lines.length - 1 || lines.length === 1 ? -1 : .5)), ...o });
  return { css: a5.css, html: `<div class="v-ov" data-at="0" data-end="4">${a5.svg}<div class="v-hook n"${o.hy ? ` style="--hy:${o.hy}px"` : ''}>${t}</div><div class="v-hook w"${o.hy ? ` style="--hy:${o.hy}px"` : ''}>${t}</div></div>` };
}
/** A6 sobre el último plano: el aro lima se cierra, la C abraza el punto y salen el nombre y la dirección. */
function cierra(at, end, lines, boton, ley) {
  const a6 = motion('a6-cierre-9x16.svg', 'a6', DATOS.web);
  return { css: a6.css, html: `<div class="v-ov" data-at="${at}" data-end="${end}">${a6.svg}<div class="v-close">${cap(lines, 3)}<div class="v-end">${cta(boton, 4)}${boton.includes('bio') ? '' : '<div class="v-bio v-fade" style="--d:4.4">Link en la bio</div>'}</div></div></div>${ley ? `<div class="v-ley slide" data-at="${at}" data-end="${end}">${LEY}</div>` : ''}` };
}

// ══ R1 · «Tus turnos entran solos, desde tu link» ════════════════════════════
function r1() {
  const { W, H } = F[916], A6 = 19, END = 24.5;
  const a = abre(['Son las 23:47.', 'Y entró un turno']), z = cierra(A6, END, ['Turnos online', 'con tu link'], 'Probalo 30 días gratis', true);
  const shots = [
    shot(2.5, 7, { tone: app, bg: bruma(W, H), que: 'El aviso en el celular bloqueado, 23:47', acc: [[4, 'entra el aviso «Nuevo turno online»'], [4.5, 'entra el texto']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}${cap(['Tus pacientes', 'sacan turno', 'desde tu link'], r(4.5))}<div class="v-grow">${scn(cel(
        `<div class="lock-t">23:47</div><div class="lock-d">miércoles 18 de noviembre</div><div class="nt sq" style="${q(r(4), .4)}">${S.LOGO()}<div><div class="nt-h"><span>Consultorio Online</span><span>ahora</span></div><b>Nuevo turno online</b><p>Lucía Giménez · jueves 10:30 · Primera consulta con Lic. Julia Paredes</p></div></div>`, 'dark'), dur, { zm: 2.6, rise: false })}</div></div>`;
    }),
    shot(7, 10, { tone: 't-claro', que: 'El link del consultorio', acc: [[7.5, 'el link'], [8, 'WhatsApp'], [8.5, 'bio de Instagram'], [9, 'sitio web']] }, (r) =>
      `<div class="v-safe">${brand('t-claro', true)}${cap(['Lo compartís', 'una vez'], r(7))}<div class="v-grow mid" style="flex-direction:column;align-items:flex-start;justify-content:center"><div class="v-link v-up" style="--d:${r(7.5)}">${LINK}<span>${DATOS.web}/c/almagro</span></div><ul class="v-list pill">${[['Por WhatsApp', 8], ['En tu bio de Instagram', 8.5], ['En tu sitio web', 9]].map(([l, t]) => `<li class="v-up" style="--d:${r(t)}">${l}</li>`).join('')}</ul></div></div>`),
    shot(10, 12.5, { tone: app, bg: bruma(W, H), que: 'El turnero en el celular', acc: [[11, 'elige 10:30'], [11.5, 'resumen del turno'], [12, 'toca «Confirmar turno»']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-app', true)}${cap(['Eligen profesional,', 'día y horario'], r(10))}<div class="v-grow mid"><div class="v-auto v-tapcta" style="--tap:${r(12)}">${scn(S.phoneTurnero(), dur, { zm: 2.4, p: [[0, 0], [.85, .1], [1.12, .22], [1.5, .3], [1.75, .385], [dur, .39]] })}</div></div></div>`),
    shot(12.5, 15.5, { tone: app, bg: bruma(W, H), que: 'Cobros online: la seña', acc: [[14, 'la seña pasa a «Pagado»']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}${cap(['Si la pedís,', 'pagan la seña'], r(12.5))}<div class="v-grow mid">${scn(`<div class="card sc pad"><span class="h6">Cobros online</span>
<div class="rowl v-hot sq" style="padding-top:0;${q(r(14), .3)}"><div><b>Seña · Lucía Giménez</b><em>Primera consulta · jue 10:30</em></div><span class="amt">$ 6.000</span><span class="swap"><span class="tag hold sq s0" style="${q(r(14), .2)}">Pendiente de pago</span><span class="tag paid sq s1" style="${q(r(14), .2)}">✓ Pagado MP</span></span></div>
<div class="rowl"><div><b>Turno · Bruno Ledesma</b><em>Osteopatía · jue 12:00</em></div><span class="amt">$ 22.000</span><span class="tag paid">✓ Pagado MP</span></div>
<div class="lk" style="font-family:var(--font);font-weight:600;color:var(--navy-700)">La plata entra a la cuenta de Mercado Pago del consultorio.</div></div>`, dur, { zm: 2.7, w: 330 })}</div></div>`;
    }),
    shot(15.5, A6 + 1.6, { tone: app, bg: bruma(W, H), que: 'La agenda: cae el turno nuevo', acc: [[17, 'el turno aparece en el horario libre']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-app', true)}${cap(['Y el turno aparece', 'en tu agenda'], r(15.5))}<div class="v-grow mid">${scn(S.stripAgenda(), dur, { zm: 2.7, w: 330, p: [[0, 0], [1.4, .62], [1.9, .9], [dur, 1]] })}</div></div>`),
  ];
  return { id: 'r1-turnos-online', name: 'R1 · Tus turnos entran solos, desde tu link', tipo: 'reel', fmt: 916, dur: END, ley: [A6, END], shots, ov: [a, z],
    marcas: [[0, 'marca', 'A5 · apertura, con el gancho escrito'], [1.5, 'acento', 'A5 · la pantalla se encoge al sello'], [3, 'marca', 'A5 · se abre el iris lima'], [A6, 'marca', 'A6 · el aro lima se cierra (entra la leyenda)'], [A6 + 1.5, 'acento', 'A6 · la C abraza el punto'], [A6 + 3, 'acento', 'A6 · nombre y titular'], [A6 + 4, 'acento', 'A6 · botón «Probalo 30 días gratis»']] };
}

// ══ R2 · «Tu consultorio, en el celular» ═════════════════════════════════════
function r2v() {
  const { W, H } = F[916], A6 = 21, END = 26;
  const a = abre(['Tu consultorio,', 'en el celular']), z = cierra(A6, END, ['Tu consultorio,', 'en el celular'], 'Link en la bio', false);
  const li = (svc, t, n, e, tag) => `<li style="--svc:${svc}"><time>${t}</time><div><b>${n}</b><em>${e}</em></div>${tag}</li>`;
  const shots = [
    shot(2.5, 7.5, { tone: app, bg: bruma(W, H), que: 'La agenda del día, en el celular', acc: [[4.5, 'entra el texto'], [6, 'un turno pasa a «En sala»']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}${cap(['La agenda del día'], r(4.5))}<div class="v-grow">${scn(cel(`<div class="strip card sc"><div class="top">${JP}<b>Mi agenda</b><span class="when">Jue 19 nov</span></div><ul>
${li('#1f4fbe', '09:30', 'Nicolás Herrera', 'Kinesiología · 5/10', '<span class="tag done">✓ Hecho</span>')}
<li class="v-ring sq" style="--svc:#8ecc30;${q(r(6), .3)}"><time>10:30</time><div><b>Lucía Giménez</b><em>Primera consulta</em></div><span class="swap"><span class="tag confirmed sq s0" style="${q(r(6), .2)}">Confirmado</span><span class="tag insala sq s1" style="${q(r(6), .2)}">En sala</span></span></li>
${li('#5e92cc', '11:15', 'Olga Ibáñez', 'Terapia manual', '<span class="tag confirmed">Confirmado</span>')}
${li('#1f4fbe', '12:00', 'Ramiro Quiroga', 'Kinesiología · 2/8', '<span class="tag pending">Pendiente</span>')}
${li('#3d7010', '12:45', 'Sofía Acosta', 'Osteopatía', '<span class="tag pending">Pendiente</span>')}</ul></div>`, '', 286), dur, { zm: 2.7, rise: false })}</div></div>`;
    }),
    shot(7.5, 11, { tone: app, bg: bruma(W, H), que: 'La historia clínica', acc: [[9, 'entra la ficha nueva'], [9.5, 'se escribe la ficha']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}${cap(['La historia clínica'], r(7.5))}<div class="v-grow">${scn(cel(`<div class="card sc pad"><span class="h6">Historia clínica · Lucía Giménez</span>
<div class="rowl v-new sq" style="padding-top:0;${q(r(9), .35)}">${JP}<div><b>Primera consulta</b><em>Lic. Julia Paredes · 19 nov</em></div><span class="tag pending">Solo vos</span></div>
<div class="rowl">${MS}<div><b>Sesión de osteopatía</b><em>Lic. Martín Sosa · 12 nov</em></div></div>
<div class="doc v-type"><div class="doc-p"><div class="doc-m"><span class="cm" style="width:16px;height:16px;border-radius:5px;font-size:7px">CA</span>Consultorio Almagro</div>${[92, 78, 86, 40].map((w, i) => `<u class="sq" style="width:${w}%;${q(r(9.5 + i * .25), .25)}"></u>`).join('')}</div><div class="fmts"><i>PDF</i><i>WORD</i></div></div></div>`, '', 286), dur, { zm: 2.7 })}</div></div>`;
    }),
    shot(11, 14.5, { tone: app, bg: bruma(W, H), que: 'Los cobros', acc: [[12, 'elige «Transferencia»'], [13, 'queda «Pagado»']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-app', true)}${cap(['Los cobros'], r(11))}<div class="v-grow">${scn(cel(S.cobro(), '', 286), dur, { zm: 2.7, p: [[0, 0], [.9, .08], [1.15, .18], [1.9, .24], [2.2, .34], [dur, 1]] })}</div></div>`),
    shot(14.5, 18.5, { tone: 't-sky grain', bg: bruma(W, H), que: 'Del otro lado: el portal del paciente (cambia el fondo a Sky)', acc: [[15.5, 'el próximo turno'], [16, 'los accesos']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-sky', true)}${cap(['Y del otro lado,', 'tus pacientes'], r(14.5))}<div class="v-grow"><div class="v-stag" style="--d:${r(15)}">${scn(cel(S.portal(), '', 286), dur, { zm: 2.7 })}</div></div></div>`),
    shot(18.5, A6 + 1.6, { tone: app, bg: bruma(W, H), que: 'La agenda en la compu y en el celular', acc: [[19, 'se completa la agenda'], [19.5, 'entra el celular']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-app', true)}${cap(['En el celular,', 'la tablet o la compu'], r(18.5), { c: 'm' })}<div class="v-grow"><div class="v-two"><div class="a">${scn(S.agendaBoard(), dur, { zm: 1.62, w: 540 })}</div><div class="b" style="--by:300px">${scn(cel(`<div class="strip card sc"><div class="top">${JP}<b>Mi agenda</b><span class="when">Jue 19</span></div><ul>
${li('#1f4fbe', '09:30', 'Nicolás Herrera', 'Kinesiología', '<span class="tag done">✓ Hecho</span>')}${li('#8ecc30', '10:30', 'Lucía Giménez', 'Primera consulta', '<span class="tag insala">En sala</span>')}${li('#5e92cc', '11:15', 'Olga Ibáñez', 'Terapia manual', '<span class="tag confirmed">Confirmado</span>')}</ul></div>`, '', 270), dur, { zm: 1.5, d: 1 })}</div></div></div></div>`),
  ];
  return { id: 'r2-consultorio-en-el-celular', name: 'R2 · Tu consultorio, en el celular', tipo: 'reel', fmt: 916, dur: END, ley: null, shots, ov: [a, z],
    marcas: [[0, 'marca', 'A5 · apertura, con el gancho escrito'], [1.5, 'acento', 'A5 · la pantalla se encoge al sello'], [3, 'marca', 'A5 · se abre el iris lima'], [A6, 'marca', 'A6 · el aro lima se cierra'], [A6 + 1.5, 'acento', 'A6 · la C abraza el punto'], [A6 + 3, 'acento', 'A6 · nombre y titular'], [A6 + 4, 'acento', 'A6 · botón «Link en la bio»']] };
}

// ══ R3 · «Tus datos, cuidados» ═══════════════════════════════════════════════
// Cada frase se contrastó con `.docs/SECURITY.md` (2FA por usuario §20, aislamiento por consultorio, HC por registro,
// exportación y Archivados). Antes de publicar, volver a contrastarlas: es el reel que más promete.
function r3() {
  const { W, H } = F[916], END = 26.5;
  const a = abre(['¿Dónde están hoy', 'las historias clínicas', 'de tus pacientes?'], { c: 'm', fin: false, ds: [-1, -1, .5], hy: 1210 });
  const c2 = motion('c2-wordmark-oscuro.svg', 'c2');
  const persona = (a_, n, tag, cls, st = '') => `<div class="rowl"${st}>${a_}<div><b>${n}</b></div><span class="tag ${cls}">${tag}</span></div>`;
  const shots = [
    shot(2.5, 7.5, { tone: 't-navy', bg: pat('trama', W, H, { cx: .74, cy: .8, R: .3 }), que: 'Ingreso con código de verificación', acc: [[4.5, 'entra el texto'], [5, 'se escribe el código (6 números, uno cada medio pulso: 0,25 s)'], [6.5, '«Verificado»']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-navy', true)}<div class="velo">${cap(['Verificación', 'en dos pasos'], r(4.5))}</div><div class="v-grow mid">${scn(`<div class="card sc pad"><div class="v-sec">${S.LOGO()}Consultorio Online</div>
<div><span class="h6">Verificación en dos pasos</span><b style="display:block;font-size:15.5px;letter-spacing:-.025em;margin-top:3px">Escribí el código de 6 números</b></div>
<p style="font-size:11px;color:var(--navy-500)">Abrí tu app de autenticación.</p>
<div class="v-otp">${[4, 1, 9, 0, 3, 7].map((n, i) => `<i><b class="sq" style="${q(r(5 + i * .25), .12)}">${n}</b></i>`).join('')}</div>
<div class="cb-go"><span>Verificar</span><span class="ok sq" style="${q(r(6.5), .3)}">✓ Verificado</span></div></div>`, dur, { zm: 2.7, w: 290 })}</div></div>`;
    }),
    shot(7.5, 11.5, { tone: gb, bg: ondasB(W, H, { fx: .86, fy: .84, k: .8 }), que: 'Dos consultorios separados; en uno, tres personas con su rol', acc: [[8, 'la línea que separa'], [8.5, 'el otro consultorio'], [9.5, 'cambia el texto · rol «Titular»'], [10, 'rol «Profesional»'], [10.5, 'rol «Secretaría»']] }, (r, dur) => {
      const q = sqAt(dur), tg = (t) => ` sq s1" style="${q(r(t), .2)}`;
      return `<div class="v-safe">${brand('t-navy', true)}<div class="v-cap2 velo">${cap(['Cada consultorio', 've solo lo suyo'], r(7.5), { x: r(9.4) })}${cap(['Cada persona, lo que', 'su rol necesita'], r(9.5), { c: 'm' })}</div><div class="v-grow mid">${scn(`<div class="v-wall sc">
<div class="card pad v-rise" style="--d:${r(7.5)}"><div class="v-sec"><span class="cm">CA</span>Consultorio Almagro</div>
<div class="rowl" style="padding-top:0">${JP}<div><b>Lic. Julia Paredes</b></div><span class="tag attending${tg(9.5)}">Titular</span></div>
<div class="rowl">${MS}<div><b>Lic. Martín Sosa</b></div><span class="tag confirmed${tg(10)}">Profesional</span></div>
<div class="rowl">${PR}<div><b>Paula Rivas</b></div><span class="tag insala${tg(10.5)}">Secretaría</span></div></div>
<div class="v-sep v-fade" style="--d:${r(8)}">${CANDADO}Cada consultorio, por separado</div>
<div class="card pad dim v-rise" style="--d:${r(8.5)}"><div class="v-sec"><span class="cm" style="background:#6a7b96">CN</span>Consultorio Núñez</div>${persona(DR, 'Dr. Diego Roldán', 'Titular', 'pending', ' style="padding-top:0"')}</div></div>`, dur, { zm: 2.7, rise: false })}</div></div>`;
    }),
    shot(11.5, 15, { tone: app, bg: bruma(W, H), que: 'La historia clínica: «Solo vos» y «Compartida con vos»', acc: [[12.5, 'ficha «Solo vos»'], [13.5, 'ficha «Compartida con vos»']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}${cap(['La historia clínica', 'la ve quien atiende'], r(11.5), { c: 'm' })}<div class="v-grow mid">${scn(`<div class="card sc pad"><span class="h6">Historia clínica · Lucía Giménez</span>
<div class="rowl v-hot sq" style="padding-top:0;${q(r(12.5), .3)}">${JP}<div><b>Primera consulta</b><em>Lic. Julia Paredes · 19 nov</em></div><span class="tag pending">Solo vos</span></div>
<div class="rowl v-hot sq" style="${q(r(13.5), .3)}">${MS}<div><b>Sesión de osteopatía</b><em>Lic. Martín Sosa · 12 nov</em></div><span class="tag confirmed">Compartida con vos</span></div>
<div class="doc"><div class="doc-p"><div class="doc-m"><span class="cm" style="width:16px;height:16px;border-radius:5px;font-size:7px">CA</span>Consultorio Almagro</div><u style="width:92%"></u><u style="width:78%"></u><u style="width:86%"></u><u style="width:40%"></u></div><div class="fmts"><i>PDF</i><i>WORD</i></div></div></div>`, dur, { zm: 2.7, w: 330 })}</div></div>`;
    }),
    shot(15, 18.5, { tone: app, bg: bruma(W, H), que: 'Exportación: el botón y el archivo que baja', acc: [[16, 'toca «Exportar CSV»'], [16.5, 'baja el archivo']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}${cap(['Exportás tus datos', 'cuando quieras'], r(15))}<div class="v-grow mid">${scn(`<div class="card sc pad"><span class="h6">Tus datos</span>
<div class="rowl" style="padding-top:0"><div><b>Pacientes</b><em>El listado completo</em></div><span class="v-btn pri v-tap" style="--d:${r(16)}">Exportar CSV</span></div>
<div class="rowl"><div><b>Agenda</b><em>Los turnos del período</em></div><span class="v-btn">Exportar</span></div>
<div class="v-file v-new sq" style="${q(r(16.5), .35)}"><i>CSV</i>pacientes.csv<em>✓ Descargado</em></div></div>`, dur, { zm: 2.7, w: 330 })}</div></div>`;
    }),
    shot(18.5, 21.5, { tone: app, bg: bruma(W, H), que: 'Configuración › Archivados: algo se restaura', acc: [[20, 'cambia el texto'], [20.5, 'toca «Restaurar»: queda restaurado']] }, (r, dur) => {
      const q = sqAt(dur);
      return `<div class="v-safe">${brand('t-app', true)}<div class="v-cap2">${cap(['Lo que eliminás', 'se archiva'], r(18.5), { x: r(19.9) })}${cap(['Y se puede', 'restaurar'], r(20))}</div><div class="v-grow mid">${scn(`<div class="card sc pad"><div class="v-path">Configuración › <b>Archivados</b></div>
<div class="rowl v-hot sq" style="padding-top:0;${q(r(20.5), .3)}"><div><b>Terapia manual</b><em>Servicio · archivado el 12 nov</em></div><span class="swap"><span class="v-btn sq s0" style="${q(r(20.5), .2)}">Restaurar</span><span class="tag done sq s1" style="${q(r(20.5), .2)}">✓ Restaurado</span></span></div>
<div class="rowl"><div><b>Consultorio 3</b><em>Sala · archivada el 3 nov</em></div><span class="v-btn">Restaurar</span></div>
<div class="rowl"><div><b>Sesión grupal</b><em>Servicio · archivado el 28 oct</em></div><span class="v-btn">Restaurar</span></div></div>`, dur, { zm: 2.7, w: 330 })}</div></div>`;
    }),
    shot(21.5, END, { tone: gb, bg: ondasB(W, H, { fx: .88, fy: .84, k: .9, dot: false }), que: 'Cierre: C2 «la O encendida» sobre Navy', acc: [[22, 'C2 · suben las letras'], [23, 'C2 · se enciende el punto y se dibuja la O'], [25, 'C2 · late el punto · «Más en la bio»']] }, (r) =>
      `<div class="v-safe" style="justify-content:center">${cap(['Tus datos,', 'cuidados'], r(21.5), { c: 'xl' })}<div data-t0="22" style="margin-top:120px">${c2.svg.replace('class="v-mo c2"', 'class="v-mo c2 v-c2"')}</div><div class="v-url v-up" style="--d:${r(24.5)}">${DATOS.web}</div><div class="v-bio v-up" style="--d:${r(25)};margin-top:64px;color:#fff;font-size:30px">Más en la bio</div></div>`),
  ];
  return { id: 'r3-datos-cuidados', name: 'R3 · Tus datos, cuidados', tipo: 'reel', fmt: 916, dur: END, ley: null, shots, ov: [a, { css: c2.css, html: '' }],
    marcas: [[0, 'marca', 'A5 · apertura, con la pregunta escrita'], [1.5, 'acento', 'A5 · la pantalla se encoge al sello'], [3, 'marca', 'A5 · se abre el iris lima']] };
}

// ══ Promos (13 s de composición + aire = 16 s) · estética de la grilla B: Ondas sobre Navy ═══
// MKT-3 (20-nov): de 8-10 s pasaron a 16 s (el plan pide piezas de 15 a 30 s; 16 = 8 compases de 120 BPM). No se sumaron planos con pantallas
// nuevas: se le dio más tiempo de lectura a cada plano (la leyenda y la letra chica de la oferta no se leían en 8 s) y
// el cierre queda quieto 3 s o más para que la música cierre sobre el logo.
/** Oferta lanzamiento (13 s). Lleva leyenda TODO el video (Res. 446/2025: 5 s o más) y las dos fechas a la vista. */
function oferta(fmt) {
  const { W, H } = F[fmt], END = 13, v = fmt === 916;
  const shots = [
    shot(0, 3.5, { tone: gb, ley: 1, bg: ondasB(W, H, { fx: .8, fy: v ? .27 : .25 }), que: 'Portada: «Oferta lanzamiento»', acc: [[.5, 'segundo renglón'], [1, 'tercer renglón'], [1.5, 'punto lima del titular'], [2, 'hasta cuándo']] }, (r) =>
      `<div class="v-safe">${brand('t-navy')}<div class="v-end velo"><div class="v-chip v-pop" style="--d:-1">Oferta lanzamiento</div><div class="v-k">Planes Consultorio y Clínica</div>${cap(['Pagás el año', 'y tu sitio web', 'va bonificado'], 0, { ds: [-1, .5, 1] })}<div class="v-sub v-up" style="--d:2">Hasta el ${HASTA}.</div></div></div>`),
    shot(3.5, 7.5, { tone: gb, ley: 1, bg: ondasB(W, H, { fx: .12, fy: .64, k: .8 }), que: 'Qué es el Sitio: la página del consultorio', acc: [[4, 'la página'], [4.5, 'profesionales'], [5, 'servicios'], [5.5, 'el precio']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-navy', true)}<div class="velo"><div class="v-k">Qué es el Sitio</div>${cap(['La página', 'de tu consultorio'], r(3.5), { c: 'm' })}<div class="v-sub v-up" style="--d:${r(5.5)}">Vale <b>$&nbsp;149.000</b> por única vez.</div></div><div class="v-grow"><div class="v-site" style="--d:${r(4)}">${scn(S.site(), dur, { zm: v ? 2.3 : 2.1, w: 340 })}</div></div></div>`),
    shot(7.5, END, { tone: gb, ley: 1, bg: ondasB(W, H, { fx: .84, fy: v ? .3 : .26, k: .8 }), que: 'Cómo funciona, en tres pasos', acc: [[8, 'paso 1 · punto lima del titular'], [8.5, 'paso 2'], [9, 'paso 3'], [9.5, 'vigencia'], [10.5, 'botón']] }, (r) =>
      `<div class="v-safe">${lockA1(7.2, 't-navy', 72)}<div class="v-end velo"><div class="v-k">Oferta lanzamiento</div>${cap(['Tres pasos'], r(7.5))}<ul class="v-list" style="margin-top:44px">${[['Elegís Consultorio o Clínica.', 8], ['Pagás el año, con 15&nbsp;% menos.', 8.5], ['Tu sitio web queda bonificado.', 9]].map(([l, t]) => `<li class="v-up" style="--d:${r(t)}">${l}</li>`).join('')}</ul><div class="v-fine v-up" style="--d:${r(9.5)}">Mientras la suscripción esté paga.<br>Del ${DESDE} al ${HASTA}.</div><div style="margin-top:44px">${cta('Condiciones · link en la bio', r(10.5))}</div></div></div>`),
  ];
  return { id: 'promo-oferta-lanzamiento' + (v ? '' : '-4x5'), name: 'Promo · Oferta lanzamiento', tipo: v ? 'promo' : 'feed', fmt, dur: END, ley: [0, END], shots, ov: [{ css: '', html: `<div class="v-ley">${LEY}</div>` }], marcas: [] };
}

/** Prueba gratis de 30 días (13 s; decisión de Martin del 21-nov: 30 días, no 14). Nombra la prueba gratis: leyenda
 * todo el video. No dice «en todos los planes»: desde el 21-nov la prueba por defecto es la del plan Individual
 * (`PLAN_DEFAULTS` de la app) y Plataforma la configura por plan. */
function prueba(fmt) {
  const { W, H } = F[fmt], END = 13, v = fmt === 916;
  const shots = [
    shot(0, 4, { tone: gb, ley: 1, bg: ondasB(W, H, { fx: .82, fy: v ? .24 : .2, k: .8 }), que: 'El contador llega a 30', acc: [[1.5, 'llega a 30 · «días»'], [2, '«gratis» y el punto lima'], [2.5, '«Sin tarjeta»']] }, (r) =>
      `<div class="v-safe">${brand('t-navy')}<div class="v-end velo"><div class="v-k">Prueba gratis</div><div class="v-numrow"><div class="v-num" style="--d:0;--ns:${v ? 560 : 500}px"></div>${cap(['días', 'gratis'], 0, { ds: [1.5, 2], c: 'xl' })}</div><div class="v-sub v-up" style="--d:2.5">Sin tarjeta.</div></div></div>`),
    shot(4, 8, { tone: gb, ley: 1, bg: ondasB(W, H, { fx: .9, fy: .9, k: .7 }), que: 'Qué se prueba', acc: [[4.5, 'segundo renglón'], [5, 'tercer renglón'], [5.5, 'punto lima del titular']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-navy', true)}<div class="velo">${cap(['Agenda, turnos online,', 'historia clínica', 'y cobros'], r(4), { c: 'm', ds: [r(4), r(4.5), r(5)] })}</div><div class="v-grow mid">${scn(S.agendaBoard(), dur, { zm: 1.62, w: 540 })}</div></div>`),
    shot(8, END, { tone: gb, ley: 1, bg: ondasB(W, H, { fx: .82, fy: v ? .3 : .26, k: .8 }), que: 'Cierre con el logo (A1) y el botón', acc: [[8.5, 'punto lima del titular'], [9.5, '«Sin tarjeta»'], [10, 'botón «Empezá hoy»']] }, (r) =>
      `<div class="v-safe">${lockA1(7.7, 't-navy', 72)}<div class="v-end velo">${cap(['Probalo 30 días', 'gratis'], r(8), { c: 'xl' })}<div class="v-sub v-up" style="--d:${r(9.5)}">Sin tarjeta.</div><div style="margin-top:50px">${cta('Empezá hoy · link en la bio', r(10))}</div></div></div>`),
  ];
  return { id: 'promo-prueba-30-dias' + (v ? '' : '-4x5'), name: 'Promo · Prueba gratis de 30 días', tipo: v ? 'promo' : 'feed', fmt, dur: END, ley: [0, END], shots, ov: [{ css: '', html: `<div class="v-ley">${LEY}</div>` }], marcas: [] };
}

/** Sitio web del consultorio (13 s). Sin precio ni oferta: no lleva leyenda. No promete aparecer en buscadores. */
function sitio() {
  const { W, H } = F[916], END = 13;
  const shots = [
    shot(0, 3, { tone: gb, bg: ondasB(W, H, { fx: .8, fy: .27 }), que: 'Portada', acc: [[.5, 'segundo renglón'], [1, 'punto lima'], [1.5, 'bajada']] }, () =>
      `<div class="v-safe">${brand('t-navy')}<div class="v-end velo"><div class="v-k">Sitio web del consultorio</div>${cap(['Tu consultorio,', 'con página propia'], 0, { ds: [-1, .5] })}<div class="v-sub v-up" style="--d:1.5">Turnos, servicios, profesionales y contacto.</div></div></div>`),
    shot(3, 8, { tone: gb, bg: ondasB(W, H, { fx: .1, fy: .7, k: .8 }), que: 'La página y los tres niveles', acc: [[4, 'nivel «Base»'], [4.5, 'nivel «Sitio»'], [5, 'nivel «Sitio PRO»'], [5.5, 'profesionales'], [6, 'servicios']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-navy', true)}<div class="velo">${cap(['Tres niveles, según', 'lo que necesites'], r(3), { c: 'm' })}<div class="v-nivel">${[['Base', 4], ['Sitio', 4.5], ['Sitio PRO', 5]].map(([l, t]) => `<span class="v-pop" style="--d:${r(t)}">${l}</span>`).join('')}</div></div><div class="v-grow"><div class="v-site" style="--d:${r(4.5)}">${scn(S.site(), dur, { zm: 2.4, w: 340 })}</div></div></div>`),
    shot(8, END, { tone: gb, bg: ondasB(W, H, { fx: .84, fy: .3, k: .8 }), que: 'Cierre con el logo (A1)', acc: [[8.5, 'punto lima del titular'], [9.5, 'bajada'], [10, 'botón']] }, (r) =>
      `<div class="v-safe">${lockA1(7.7, 't-navy', 72)}<div class="v-end velo"><div class="v-k">Configuración › Sitio web</div>${cap(['Se configura', 'desde la app'], r(8))}<div class="v-sub v-up" style="--d:${r(9.5)}">Tus textos, tus fotos y tus colores.</div><div style="margin-top:50px">${cta('Conocelo · link en la bio', r(10))}</div></div></div>`),
  ];
  return { id: 'promo-sitio-web', name: 'Promo · Sitio web del consultorio', tipo: 'promo', fmt: 916, dur: END, ley: null, shots, ov: [], marcas: [] };
}

/** «Toda la gestión de tu consultorio, en un solo lugar» (13 s). Pieza de marca: sin precio, sin leyenda. */
function marca(fmt) {
  const { W, H } = F[fmt], END = 13, v = fmt === 916;
  const shots = [
    shot(0, 4.5, { tone: gb, bg: ondasB(W, H, { fx: .8, fy: v ? .27 : .24 }), que: 'El titular de la marca, un renglón por pulso', acc: [[.5, 'segundo renglón'], [1, 'tercer renglón'], [1.5, 'punto lima · «Agenda»'], [2, '«Turnos online»'], [2.5, '«Historia clínica»'], [3, '«Cobros»']] }, () =>
      `<div class="v-safe">${brand('t-navy')}<div class="v-end velo">${cap(['Toda la gestión', 'de tu consultorio,', 'en un solo lugar'], 0, { ds: [-1, .5, 1], c: v ? 'xl' : '' })}<div class="v-nivel" style="flex-wrap:wrap;margin-top:44px">${[['Agenda', 1.5], ['Turnos online', 2], ['Historia clínica', 2.5], ['Cobros', 3]].map(([l, t]) => `<span class="v-pop" style="--d:${t}">${l}</span>`).join('')}</div></div></div>`),
    shot(4.5, 8.5, { tone: app, bg: bruma(W, H), que: 'El producto: la agenda del día y el turnero en el celular', acc: [[5.5, 'el paciente elige 10:30'], [6, '«Confirmar turno»'], [6.5, '«¡Turno confirmado!»']] }, (r, dur) =>
      `<div class="v-safe">${brand('t-app', true)}<div class="v-grow" style="margin-top:0"><div class="v-two"><div class="a">${scn(S.agendaBoard(), dur, { zm: 1.62, w: 540 })}</div><div class="b" style="--by:${v ? 420 : 300}px">${scn(S.phoneTurnero(), dur, { zm: v ? 1.7 : 1.5, d: .15, p: [[0, 0], [.9, .1], [1.1, .22], [1.4, .3], [1.6, .4], [2, .62], [dur, .62]] })}</div></div></div></div>`),
    shot(8.5, END, { tone: gb, bg: ondasB(W, H, { fx: .5, fy: v ? .22 : .16, k: .8, dot: false }), que: 'Cierre con el logo (A1)', acc: [[9.5, 'bajada'], [10, 'botón «Link en la bio»']] }, (r) =>
      `<div class="v-safe" style="justify-content:center;align-items:flex-start">${lockA1(8.2, 't-navy', 112)}<div class="v-bio v-up" style="--d:${r(9.5)};margin-top:44px">Gestión para consultorios de salud</div><div style="margin-top:70px">${cta('Link en la bio', r(10))}</div></div>`),
  ];
  return { id: 'promo-toda-la-gestion' + (v ? '' : '-4x5'), name: 'Promo · Toda la gestión, en un solo lugar', tipo: v ? 'promo' : 'feed', fmt, dur: END, ley: null, shots, ov: [], marcas: [] };
}

/** Aire [al principio, al final] en segundos. El total de cada video cae en un compás entero de 120 BPM (2 s): así la
 * pista termina en una barra y el fundido no corta una frase. El aire del principio es un pulso (0,5 s) para no correr la
 * grilla; el del final deja el último cuadro quieto 2,5 s o más (el botón del cierre termina de entrar medio segundo
 * después de su acento). Sin entrada en el mapa: 0,5 s y 2,5 s (13 s de composición → 16 s, 8 compases). */
const AIRE = { 'r1-turnos-online': [.5, 1], 'r2-consultorio-en-el-celular': [.5, 1.5], 'r3-datos-cuidados': [.5, 1] };

/** Arma los diez. Cada builder se corre con `KEYFRAMES` vacío para que cada HTML lleve solo sus curvas. */
export function videos() {
  return [r1, r2v, r3, () => oferta(916), () => prueba(916), sitio, () => marca(916), () => oferta(45), () => prueba(45), () => marca(45)].map((fn) => {
    KEYFRAMES.length = 0;
    const v = fn(), f = F[v.fmt], [pre, post] = AIRE[v.id] || [.5, 2.5], sh = (t) => r2(t + pre), dur = r2(pre + v.dur + post);
    // MKT-3 · Aire para la música (ver ENGINE en kit-video.mjs): los tiempos de los cortes pasan al reloj del video
    // entero; el HTML de cada plano sigue en el tiempo de la composición (`cdur`).
    const shots = v.shots.map((s) => ({ ...s, at: sh(s.at), acc: s.acc.map(([t, q]) => [sh(t), q]) }));
    const marcas = [[0, 'aire', `Aire: el primer cuadro quieto ${String(pre).replace('.', ',')} s (entra la música)`], ...v.marcas.map(([t, k, q]) => [sh(t), k, q]), [sh(v.dur), 'aire', `Aire: todo quieto ${String(post).replace('.', ',')} s hasta el final (fundido de la música)`]];
    const ley = v.ley && [v.ley[0] === 0 ? 0 : sh(v.ley[0]), dur];
    return { ...v, shots, marcas, ley, pre, post, cdur: v.dur, dur, W: f.W, H: f.H, cls: f.cls, fmtTxt: f.txt, fps: FPS, frames: Math.round(dur * FPS), kf: KEYFRAMES.join('\n') };
  });
}

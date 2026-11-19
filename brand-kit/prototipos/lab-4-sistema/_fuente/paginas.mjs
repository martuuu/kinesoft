// LAB-4 · landing-paginas.html — las páginas secundarias, en el mismo lenguaje que la home.
// Siete vistas en un archivo; el hash (#/precios) elige cuál se ve. Sin JS se ven todas, una debajo de la otra.
import { pat } from './patterns.mjs';
import * as S from './scenes.mjs';
import { ARR, CHECK, fin, lines, cta, head, defs, header, footer, priceRows, priceCtl, priceLegal, faq, ISLAND } from './parts.mjs';

const H = 'landing-home.html';
const NAV = [['Funcionalidades', '#/funcionalidades'], ['Precios', '#/precios'], ['Seguridad', '#/seguridad'], ['Consultorios', '#/consultorios'], ['Ayuda', '#']];
const ROUTES = [['/funcionalidades', 'Funcionalidades'], ['/funcionalidades/agenda', 'Módulo: Agenda'], ['/precios', 'Precios'], ['/seguridad', 'Seguridad'], ['/para/kinesiologia', 'Para kinesiología'], ['/para/general', 'Para clínica general'], ['/consultorios', 'Consultorios']];

export const css = `
/* ── Prototipo: barra de rutas (no es parte del diseño) ─────────────────── */
html.js-r .view{display:none}
html.js-r .view.on{display:block}
.rt{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:70;max-width:calc(100vw - 16px);display:flex;align-items:center;gap:4px;padding:5px;border-radius:999px;background:rgba(15,30,51,.94);border:1.5px dashed rgba(200,245,100,.7);box-shadow:0 14px 40px rgba(8,16,32,.4);overflow-x:auto;scrollbar-width:none;font-family:var(--mono);font-size:11.5px}
.rt::-webkit-scrollbar{display:none}
.rt a{flex:none;padding:8px 12px;border-radius:999px;color:#c6cfdd;white-space:nowrap}
.rt a.on{background:var(--lime-300);color:var(--navy-900);font-weight:700}
.view{position:relative}

/* ── Encabezado de página ──────────────────────────────────────────────── */
.sh{position:relative;padding:150px var(--gut) clamp(64px,8vw,110px);overflow:hidden}
.sh-in{position:relative;display:grid;gap:24px;justify-items:start}
.sh .d1{font-size:clamp(40px,6.2vw,96px);margin-left:-.04em;max-width:15em}
.sh .lead{max-width:33em}
.t-sky.sh .lead,.t-navy.sh .lead{color:#fff}
.crumb{display:flex;gap:8px;align-items:center;font-family:var(--mono);font-size:12.5px;color:var(--ink3)}
.crumb a{text-decoration:underline;text-underline-offset:3px}
.sh .pat{opacity:.9}
.sh .pat-cadena{opacity:.55}
.sh.half{display:grid;grid-template-columns:minmax(0,6fr) minmax(0,6fr);gap:40px;align-items:end;padding-bottom:0;overflow:visible}
.sh.half .sh-in{padding-bottom:clamp(64px,8vw,110px)}
.sh-sc{position:relative;margin:0 calc(-1*var(--gut) - 30px) -120px 0;z-index:3}
.sh-sc .ag{zoom:1.12}

/* ── Índice por grupos ─────────────────────────────────────────────────── */
.grp{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,8fr);gap:40px;padding:56px 0;border-top:3px solid var(--ink)}
.grp:first-child{border-top:0;padding-top:0}
.grp-h{position:sticky;top:110px;align-self:start;display:grid;gap:12px;justify-items:start}
.grp-h .mono{color:var(--ink3)}
.grp-h p{font-size:16px;color:var(--ink2);max-width:20em}
.ix-row h3 .bdg{margin-left:8px;transform:translateY(-3px)}
.row.hov:hover .bdg{background:rgba(255,255,255,.2);color:#fff}

/* ── Bloques texto + escena (página de módulo y páginas por tipo) ──────── */
.blk{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:56px;align-items:center;padding:clamp(48px,6vw,84px) 0;border-top:1px solid var(--rule)}
.blk:first-child{border-top:0}
.blk.alt .blk-t{order:2}
.blk-t{display:grid;gap:18px;align-content:center;justify-items:start}
.blk-t .n{font-family:var(--mono);font-size:13px;color:var(--sky-700);font-weight:700}
.blk-sc{display:grid;place-items:center;border-radius:28px;background:var(--bg-app);padding:36px 24px;min-height:380px}
.blk-sc>.sc{width:100%;max-width:420px;zoom:1.08}
.blk-sc .card{box-shadow:0 1px 2px rgba(15,30,51,.05),0 18px 44px rgba(15,30,51,.14)}
.legend{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px 16px;align-items:center;width:100%;max-width:440px}
.legend .tag{font-size:12.5px;padding:5px 12px;justify-self:start}
.legend span:nth-child(even){font-size:15px;color:var(--navy-500)}
.legend .bar{display:inline-block;width:6px;height:28px;border-radius:3px;background:var(--c)}
.checks{display:grid;gap:10px}
.checks li{display:grid;grid-template-columns:22px minmax(0,1fr);gap:10px;font-size:17px;line-height:1.42;color:var(--ink2)}
.checks svg{width:16px;height:16px;margin-top:5px;color:var(--fin)}
.tri{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 36px}
.tri li{border-top:3px solid var(--ink);padding:18px 0 0;display:grid;gap:8px;align-content:start}
.tri .mono{color:var(--ink3)}
.tri h3{font-size:clamp(22px,2.2vw,30px);font-weight:800;letter-spacing:-.04em;line-height:1.08}
.tri p{font-size:16px;line-height:1.45;color:var(--ink2)}

/* ── Precios: oferta, niveles del Sitio y comparación ──────────────────── */
.of{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:48px;align-items:center}
.of-n{display:flex;align-items:baseline;gap:22px;font-family:var(--mono);letter-spacing:-.07em;line-height:1;margin-top:26px}
.of-n s{font-size:28px;opacity:.72;text-decoration-thickness:3px}
.of-n b{font-size:clamp(64px,7vw,100px);font-weight:700}
.of-c{display:grid;gap:0;border-top:3px solid var(--navy-900)}
.of-c li{display:grid;grid-template-columns:24px minmax(0,1fr);gap:10px;padding:14px 0;border-bottom:1px solid var(--rule);font-size:16.5px;line-height:1.42}
.of-c svg{width:16px;height:16px;margin-top:5px}
.cmp-w{margin-top:48px}
.cmp{width:100%;border-collapse:collapse;font-size:16px;table-layout:fixed}
.cmp th,.cmp td{padding:15px 12px;border-bottom:1px solid var(--rule);text-align:center;vertical-align:middle;line-height:1.3}
.cmp th:first-child,.cmp td:first-child{text-align:left;width:40%;padding-left:0;font-weight:500}
.cmp thead th{font-size:clamp(18px,2vw,26px);font-weight:800;letter-spacing:-.04em;border-bottom:3px solid var(--ink);padding-bottom:16px;vertical-align:bottom}
.cmp thead th small{display:block;font-family:var(--mono);font-size:12px;font-weight:500;letter-spacing:-.01em;color:var(--ink2);margin-top:4px}
.cmp .g td{font-family:var(--mono);font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);padding:38px 0 10px;border-bottom:1px solid var(--ink);text-align:left}
.cmp svg{width:18px;height:18px;margin-inline:auto;color:var(--sky-700)}
.cmp .no{color:var(--navy-100);font-family:var(--mono)}
.cmp td small{font-size:13.5px;color:var(--ink2);display:block}
.cmp-tabs{display:none}

/* ── Seguridad ─────────────────────────────────────────────────────────── */
.sg{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,8fr);gap:40px;padding:52px 0;border-top:1px solid var(--rule)}
.sg:first-child{border-top:0;padding-top:0}
.sg-h{position:sticky;top:110px;align-self:start;display:grid;gap:10px}
.sg-h .mono{color:var(--lime-300)}
.sg dl{display:grid;gap:0}
.sg dl>div{padding:18px 0;border-bottom:1px solid var(--rule);display:grid;gap:6px}
.sg dl>div:first-child{padding-top:0}
.sg dt{font-size:clamp(20px,2vw,26px);font-weight:700;letter-spacing:-.03em;line-height:1.15}
.sg dd{margin:0;font-size:16.5px;line-height:1.5;color:var(--ink2);max-width:40em}
.prov{width:100%;border-collapse:collapse;font-size:15.5px}
.prov th{font-family:var(--mono);font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);font-weight:500;text-align:left;padding:0 12px 10px 0;border-bottom:1px solid var(--rule)}
.prov td{padding:13px 12px 13px 0;border-bottom:1px solid var(--rule);color:var(--ink2);vertical-align:top}
.prov td:first-child{font-weight:700;color:#fff;white-space:nowrap}

/* ── Consultorios ──────────────────────────────────────────────────────── */
.cs-bar{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:14px 20px;align-items:center;margin-top:8px;width:100%;max-width:900px}
.cs-in{position:relative;display:block}
.cs-in input{width:100%;height:62px;border-radius:999px;border:2px solid var(--navy-900);background:#fff;padding:0 24px 0 56px;font:inherit;font-size:18px;font-weight:500;color:var(--navy-900)}
.cs-in input::placeholder{color:var(--navy-300)}
.cs-in svg{position:absolute;left:22px;top:21px;width:20px;height:20px;color:var(--navy-900)}
.cs-f{display:flex;gap:6px;flex-wrap:wrap}
.cs-f button{height:40px;padding:0 16px;border-radius:999px;border:1.5px solid var(--rule);font-size:14.5px;font-weight:600;color:var(--ink2)}
.cs-f button[aria-pressed="true"]{background:var(--navy-900);border-color:var(--navy-900);color:#fff}
.cs-meta{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:14px;color:var(--ink3)}
.cs{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:20px;align-items:center;padding:22px 0}
.cs[hidden]{display:none}
.cs-av{width:64px;height:64px;border-radius:19px;background:var(--c,#1f4fbe);color:#fff;display:grid;place-items:center;font-size:21px;font-weight:800;letter-spacing:-.03em}
.cs h3{font-size:clamp(22px,2.4vw,32px);font-weight:800;letter-spacing:-.04em;line-height:1.08}
.cs p{font-size:16px;color:var(--ink2);margin-top:4px}
.cs-url{font-family:var(--mono);font-size:12.5px;color:var(--ink3);margin-top:4px;display:block}
.cs-a{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.cs-empty{padding:36px 0;font-size:18px;color:var(--ink2);max-width:34em}
.join{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:40px;align-items:center}

/* ── Cierre común ──────────────────────────────────────────────────────── */
.end{position:relative;padding:clamp(80px,9vw,130px) var(--gut);overflow:hidden}
.end-in{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr);gap:28px 40px;align-items:center}
.end .lg{--m:clamp(64px,7vw,96px);filter:drop-shadow(0 18px 40px rgba(6,14,40,.4))}
.end .d2{font-size:clamp(38px,6.4vw,100px)}
.end-b{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:20px 40px;align-items:center}
.end-b .lead{color:#fff;max-width:22em}

@media (max-width:899px){
  .rt{bottom:8px;font-size:11px}
  .sh{padding:112px 16px 56px}
  .sh .pat-reticula{opacity:.5}
  .sh.half{display:block;padding-bottom:0}
  .sh.half .sh-in{padding-bottom:40px}
  .sh-sc{margin:0 -80px -90px 10px}
  .sh-sc .ag{zoom:.92}
  .grp{grid-template-columns:minmax(0,1fr);gap:20px;padding:40px 0}
  .grp-h{position:static}
  .ix-row h3 .bdg{display:flex;width:max-content;margin:8px 0 0;transform:none}
  .blk{grid-template-columns:minmax(0,1fr);gap:26px;padding:44px 0}
  .blk.alt .blk-t{order:0}
  .blk-sc{padding:22px 12px;min-height:0;border-radius:22px}
  .blk-sc>.sc{zoom:.94}
  .tri{grid-template-columns:1fr;gap:26px}
  .of{grid-template-columns:minmax(0,1fr);gap:34px}
  .of-n b{font-size:84px}
  /* Comparación: en el celular se ve un plan por vez. */
  .cmp-tabs{display:flex;gap:6px;position:sticky;top:72px;z-index:5;padding:8px 0;background:var(--bgc);margin-bottom:6px;overflow-x:auto}
  .cmp-tabs label{flex:1;text-align:center;height:42px;display:grid;place-items:center;padding:0 12px;border-radius:999px;border:1.5px solid var(--rule);font-size:14.5px;font-weight:700;white-space:nowrap;cursor:pointer}
  .cmp :is(th,td):nth-child(n+2){display:none}
  .cmp{table-layout:auto}
  .cmp th:first-child,.cmp td:first-child{width:60%}
  .cmp :is(th,td):not(:first-child){width:40%}
  #cp1:checked~.cmp-tabs label[for=cp1],#cp2:checked~.cmp-tabs label[for=cp2],#cp3:checked~.cmp-tabs label[for=cp3],#cp4:checked~.cmp-tabs label[for=cp4]{background:var(--navy-900);border-color:var(--navy-900);color:#fff}
  #cp1:checked~.cmp :is(th,td):nth-child(2),#cp2:checked~.cmp :is(th,td):nth-child(3),#cp3:checked~.cmp :is(th,td):nth-child(4),#cp4:checked~.cmp :is(th,td):nth-child(5){display:table-cell}
  .cmp .g td{display:table-cell!important}
  .sg{grid-template-columns:minmax(0,1fr);gap:18px;padding:40px 0}
  .sg-h{position:static}
  .prov thead{display:none}.prov tr{display:grid;padding:12px 0;border-bottom:1px solid var(--rule)}.prov td{border:0;padding:1px 0}
  .cs-bar{grid-template-columns:minmax(0,1fr)}
  .cs-in input{height:56px;font-size:16.5px}.cs-in svg{top:18px}
  .cs{grid-template-columns:52px minmax(0,1fr);gap:8px 14px;padding:20px 0}
  .cs-av{width:52px;height:52px;border-radius:16px;font-size:17px}
  .cs-a{grid-column:1/-1;justify-content:flex-start;margin-top:8px}
  .cs-a>*{flex:1}
  .join{grid-template-columns:minmax(0,1fr);gap:24px}
  .end-in{grid-template-columns:minmax(0,1fr);gap:22px}
  .end-b .btn{width:100%;justify-content:space-between}.end-b .btn-g{width:100%}
}
`;

const ix = (n, name, text, href = '#', badge = '') => `<li class="row hov"><a class="ix-row" href="${href}"><span class="n">${n}</span><h3>${name}${badge}</h3><p>${text}</p><span class="go">${ARR}</span></a></li>`;
const group = (k, title, sub, rows, extra = '') => `
    <div class="grp">
      <div class="grp-h"><p class="mono">${k}</p><h2 class="d3">${title}</h2>${sub ? `<p>${sub}</p>` : ''}${extra}</div>
      <ul class="rows thin">${rows.map((r, i) => ix(String(i + 1).padStart(2, '0'), ...r)).join('')}</ul>
    </div>`;
const bC = '<span class="bdg">Desde Consultorio</span>', bCl = '<span class="bdg">Plan Clínica</span>';
const blk = (n, h, p, scene, alt, extra = '') => `
    <div class="blk${alt ? ' alt' : ''}">
      <div class="blk-t" data-rv><span class="n">${n}</span><h2 class="d3">${h}</h2><p class="lead">${p}</p>${extra}</div>
      <div class="blk-sc" data-rv="fade">${scene}</div>
    </div>`;
const checks = (arr) => `<ul class="checks">${arr.map((t) => `<li>${CHECK}<span>${t}</span></li>`).join('')}</ul>`;
const Y = CHECK, N = '<span class="no">—</span>';
const cmpRows = (rows) => rows.map((r) => r.length === 1 ? `<tr class="g"><td colspan="5">${r[0]}</td></tr>` : `<tr><td>${r[0]}</td>${r.slice(1).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');

const funcionalidades = () => `
<section class="view" data-route="/funcionalidades" data-hd="">
  <div class="sh t-sky">
    <div class="pat-clip">${pat('ondas', 1600, 620, { fx: .88, fy: .62, k: 1.1, cls: 'only-d' })}${pat('ondas', 800, 900, { fx: 1.02, fy: .7, k: 1.1, cls: 'only-m' })}</div>
    <div class="sh-in w">
      <p class="mono kick">Funcionalidades</p>
      <h1 class="d1 rise">${lines(['Todo lo que hace', `Consultorio Online${fin}`])}</h1>
      <p class="lead" data-rv>Las funciones trabajan sobre los mismos datos: un turno es el mismo en la agenda, en el cobro, en la caja y en el reporte.</p>
    </div>
  </div>
  <div class="sec t-claro"><div class="w">
    ${group('01 · 4 funciones', 'Turnos y agenda', 'Desde que el paciente reserva hasta que pasa al consultorio.', [
      ['Agenda', 'Día, semana, mes y lista, con varios profesionales lado a lado.', '#/funcionalidades/agenda'],
      ['Turnero online', 'Tu link para que los pacientes reserven solos, con o sin seña.'],
      ['Salas', 'Organizá los turnos por consultorio físico, para que nadie se pise.', '#', bC],
      ['Sala de espera y pantalla de TV', 'Recepción marca la llegada, el profesional llama y el televisor muestra a quién le toca.', '#', bCl],
    ])}
    ${group('02 · 4 funciones', 'Pacientes e historia clínica', 'Los datos del paciente y lo que escribe quien lo atiende.', [
      ['Pacientes', 'Datos de contacto, obra social, antecedentes y archivos de cada paciente.'],
      ['Historia clínica y fichas', 'Una ficha por consulta, de quien la escribe. Se comparte a elección y se exporta en PDF o Word.'],
      ['Portal del paciente', 'Tus pacientes ven sus turnos, los cambian, pagan y acceden a lo que les compartís.'],
      ['Importar pacientes', 'Traé tus pacientes desde Excel o CSV, con revisión previa y la opción de deshacer.'],
    ])}
    ${group('03 · 5 funciones', 'Cobros y números', 'La plata del consultorio, del turno al cierre del mes.', [
      ['Cobros y obras sociales', 'El copago y la cobertura de cada turno, con su medio de pago.'],
      ['Cobros online', 'Señas y pagos con Mercado Pago desde el turnero, a la cuenta de tu consultorio.'],
      ['Cargos por ausencia', 'Definís la regla y el sistema te propone el cargo cuando alguien falta o cancela tarde.'],
      ['Caja y reparto', 'La caja del día y cuánto le corresponde a cada profesional.'],
      ['Reportes', 'Ingresos, turnos y pacientes, exportables a Excel.'],
    ])}
    ${group('04 · 4 funciones', 'Kinesiología y osteopatía', 'Lo que suma este tipo de consultorio.', [
      ['Planes de tratamiento', 'Sesión por sesión, con los turnos atados al plan.'],
      ['Ejercicios', 'Tu biblioteca con fotos, para compartir con el paciente por link.'],
      ['Terapia manual', 'Tu catálogo de maniobras, para sumarlas a cada sesión.'],
      ['Plantillas y catálogo', 'Plantillas de plan, favoritos y el catálogo de ejercicios incluido.', '#', bC],
    ], '<span class="bdg k">Solo en este tipo de consultorio</span><a class="tlink" href="#/para/kinesiologia" style="font-size:15.5px">Ver la página de kinesiología</a>')}
    ${group('05 · 2 funciones', 'Tu consultorio en internet', 'Para que te encuentren y reserven.', [
      ['Sitio web', 'Tu página en consultorio-online.com/tu-consultorio, en tres niveles: Base, Sitio y Sitio PRO.', '#/precios'],
      ['Avisos', 'Mails al paciente con los datos de su turno y notificaciones al celular para vos.'],
    ])}
    ${group('06 · 3 funciones', 'Equipo y seguridad', 'Quién entra, qué ve y qué pasa con lo que se elimina.', [
      ['Roles y permisos', 'Titular, profesional, secretaría y administración: cada rol con lo suyo.', '#/seguridad'],
      ['Verificación en dos pasos', 'Un código desde el celular, además de la contraseña.', '#/seguridad'],
      ['Archivados', 'Lo que se elimina se archiva y se puede restaurar.', '#/seguridad'],
    ])}
  </div></div>
</section>`;

const agenda = () => `
<section class="view" data-route="/funcionalidades/agenda" data-hd="claro">
  <div class="sh half t-app">
    <div class="sh-in">
      <p class="crumb"><a href="#/funcionalidades">Funcionalidades</a><span>/</span><span>Agenda</span></p>
      <h1 class="d1 rise" style="font-size:clamp(38px,5.2vw,80px)">${lines(['La agenda de todo', 'el consultorio, en', `una sola pantalla${fin}`])}</h1>
      <p class="lead" data-rv>Todos los profesionales lado a lado, con el estado de cada turno a la vista. Pensada para una secretaría que maneja varias agendas a la vez.</p>
      <div class="ctas" data-rv>${cta('Probá 14 días gratis', '#cierre', 'ink')}<a class="btn-g" href="#/precios">Ver precios</a></div>
    </div>
    <div class="sh-sc" data-rv>${S.agendaBoard()}</div>
  </div>
  <div class="sec t-claro" style="padding-top:clamp(150px,15vw,210px)"><div class="w">
    ${blk('01', `Cuatro vistas, una sola agenda${fin}`, 'Día, Semana, Mes y Lista. Cambiás de vista sin perder dónde estabas: el día para atender, la semana para dar turnos, el mes para planificar.', S.semana())}
    ${blk('02', `El color te dice qué pasa${fin}`, 'La barra de la izquierda es el servicio. El fondo es el estado del turno. Así ves de un vistazo qué falta confirmar y quién no vino.',
      `<div class="legend"><span class="tag pending">Pendiente</span><span>El turno está dado y falta confirmarlo.</span><span class="tag confirmed">Confirmado</span><span>El paciente confirmó que viene.</span><span class="tag insala">En sala</span><span>Llegó y está esperando.</span><span class="tag attending">En atención</span><span>Está con el profesional.</span><span class="tag done">✓ Hecho</span><span>El turno se atendió.</span><span class="tag noshow">Ausente</span><span>No vino.</span><span class="tag hold">Pendiente de pago</span><span>Reservó online y falta la seña.</span></div>`, true)}
    ${blk('03', `El día, en vivo${fin}`, 'Marcás «Llegó» y la agenda se actualiza para todo el equipo: quién está en sala, quién en atención y a quién le toca.', S.miAgenda())}
    ${blk('04', `Cada profesional, con sus reglas${fin}`, 'La agenda respeta cómo trabaja cada uno.', S.turneroPick(), true, checks(['Horarios y servicios por profesional.', 'Un tope de turnos por franja, para no sobrecargar la agenda.', 'Lo que abrís en la agenda es lo que se ofrece en el turnero.']))}
  </div></div>
  <div class="sec t-navy"><div class="w">
    <div class="sec-hd"><p class="mono kick">Planes</p><h2 class="d3">¿Qué plan lo incluye?</h2></div>
    <ul class="tri" style="margin-top:44px">
      <li><p class="mono">Todos los planes</p><h3>Agenda completa</h3><p>Las cuatro vistas, la agenda en vivo y los estados «Llegó» y «En atención».</p></li>
      <li><p class="mono">Desde Consultorio</p><h3>Salas</h3><p>Los turnos organizados por consultorio físico, con su vista «Por sala».</p></li>
      <li><p class="mono">Plan Clínica</p><h3>Sala de espera y TV</h3><p>La vista Recepción, el llamado desde el consultorio y la pantalla de TV.</p></li>
    </ul>
  </div></div>
  <div class="sec t-claro"><div class="w">
    <div class="grp" style="padding-top:0;border-top:0">
      <div class="grp-h"><p class="mono">Trabaja junto con</p><h2 class="d3">La agenda no está sola</h2></div>
      <ul class="rows thin">${ix('01', 'Turnero online', 'Lo que el paciente reserva entra directo en la agenda.')}${ix('02', 'Cobros y obras sociales', 'Cobrás desde el mismo turno, con su cobertura.')}${ix('03', 'Caja y reparto', 'Cada cobro del día suma a la caja y al reparto.')}</ul>
    </div>
    <div class="grp">
      <div class="grp-h"><p class="mono">Preguntas</p><h2 class="d3">Sobre la agenda</h2></div>
      ${faq([['¿Puedo ver a varios profesionales a la vez?', 'Sí. En la vista Día aparecen lado a lado, cada uno con su columna.'], ['¿Funciona en el celular?', 'Sí. Entrás desde el navegador y la agenda se adapta a la pantalla.'], ['¿Los pacientes pueden cambiar su turno?', 'Sí. Lo cambian o lo cancelan desde el mail del turno o desde el portal, y la agenda se actualiza.']], -1)}
    </div>
  </div></div>
</section>`;

const precios = () => `
<section class="view pr" data-route="/precios" data-hd="claro">
  <div class="sh t-claro" style="padding-bottom:clamp(56px,6vw,84px)"><div class="w">
    <div class="pr-hd">
      <div style="display:grid;gap:22px"><p class="mono kick">Planes y precios</p><h1 class="d1 rise">${lines([`Precios${fin}`])}</h1></div>
      ${priceCtl()}
    </div>
    ${priceRows()}
    ${priceLegal()}
  </div></div>
  <div class="sec t-lima" id="oferta" style="padding-block:clamp(64px,7vw,100px)"><div class="w of">
    <div>
      <p class="mono" style="display:inline-flex;height:32px;align-items:center;padding:0 14px;border-radius:999px;background:var(--navy-900);color:var(--lime-300);font-weight:700">Oferta lanzamiento</p>
      <h2 class="d2" style="margin:20px 0 0 -.04em;font-size:clamp(36px,5vw,76px)">Pagando el año, tu sitio web va bonificado${fin}</h2>
      <div class="of-n" role="img" aria-label="De 149.000 pesos a cero"><s>$ 149.000</s><b>$ 0</b></div>
    </div>
    <ul class="of-c">
      <li>${CHECK}<span><b>Para quién:</b> planes Consultorio y Clínica, pagando el año al empezar.</span></li>
      <li>${CHECK}<span><b>Qué incluye:</b> el nivel Sitio, que vale $&nbsp;149.000 por única vez.</span></li>
      <li>${CHECK}<span><b>Hasta cuándo lo tenés:</b> mientras tu suscripción esté paga.</span></li>
      <li>${CHECK}<span><b>Si cancelás:</b> tu página vuelve al nivel Base. Conservás tu link, tu turnero y todos tus datos.</span></li>
      <li>${CHECK}<span><b>Vigencia:</b> <span class="todo">del [fecha de inicio] al [fecha de fin]</span></span></li>
    </ul>
  </div></div>
  <div class="sec t-claro"><div class="w">
    <div class="sec-hd"><p class="mono kick">Sitio web</p><h2 class="d3">Tu página, en tres niveles</h2></div>
    <ul class="tri" style="margin-top:44px">
      <li><p class="mono">Incluido en todos los planes</p><h3>Base</h3><p>Tu logo, tu nombre, una frase y los accesos para sacar turno y para ingresar.</p></li>
      <li><p class="mono">$ 149.000 por única vez</p><h3>Sitio</h3><p>Una página completa: turnos, servicios, profesionales, horarios, sedes, obras sociales y contacto. Elegís entre tres estilos y la editás desde Configuración.</p></li>
      <li><p class="mono">A presupuesto</p><h3>Sitio PRO</h3><p>Dominio propio, un tema hecho para tu consultorio y desarrollo a medida. <a class="tlink" href="#">Pedí tu presupuesto</a></p></li>
    </ul>
  </div></div>
  <div class="sec t-app" style="--bgc:#dfe9f6"><div class="w">
    <div class="sec-hd"><p class="mono kick">Comparación</p><h2 class="d3">Qué incluye cada plan</h2><p class="lead">Todos los planes traen el núcleo completo. Cambian la cantidad de usuarios y lo que suma el trabajo en equipo.</p></div>
    <div class="cmp-w">
      <input class="sr" type="radio" name="cp" id="cp1"><input class="sr" type="radio" name="cp" id="cp2" checked><input class="sr" type="radio" name="cp" id="cp3"><input class="sr" type="radio" name="cp" id="cp4">
      <div class="cmp-tabs"><label for="cp1">Individual</label><label for="cp2">Consultorio</label><label for="cp3">Clínica</label><label for="cp4">Libre</label></div>
      <table class="cmp">
        <thead><tr><th><span class="sr">Función</span></th><th>Individual<small>1 usuario</small></th><th>Consultorio<small>hasta 5</small></th><th>Clínica<small>hasta 10</small></th><th>Libre<small>a medida</small></th></tr></thead>
        <tbody>${cmpRows([
          ['Para empezar'],
          ['Prueba gratis de 14 días, sin tarjeta', Y, Y, Y, '<small>Lo vemos con vos</small>'],
          ['Pago anual con 10&nbsp;% de descuento', Y, Y, Y, N],
          ['Agenda y turnos'],
          ['Agenda por profesional: día, semana, mes y lista', Y, Y, Y, Y],
          ['Turnero online con tu link', Y, Y, Y, Y],
          ['Agenda compartida con tu equipo', N, Y, Y, Y],
          ['Salas: turnos por consultorio físico', N, Y, Y, Y],
          ['Sala de espera con llamado y pantalla de TV', N, N, Y, Y],
          ['Pacientes e historia clínica'],
          ['Pacientes, antecedentes y archivos', Y, Y, Y, Y],
          ['Fichas de cada consulta, en PDF o Word', Y, Y, Y, Y],
          ['Portal del paciente', Y, Y, Y, Y],
          ['Importar pacientes desde Excel o CSV', Y, Y, Y, Y],
          ['Cobros y números'],
          ['Cobros de copago y obra social', Y, Y, Y, Y],
          ['Señas y pagos online con Mercado Pago', Y, Y, Y, Y],
          ['Cargos por ausencia', Y, Y, Y, Y],
          ['Caja del día y reparto entre profesionales', Y, Y, Y, Y],
          ['Reportes exportables a Excel', Y, Y, Y, Y],
          ['Solo en consultorios de Kinesiología y osteopatía'],
          ['Planes de tratamiento con seguimiento de sesiones', Y, Y, Y, Y],
          ['Biblioteca con tus propios ejercicios y terapia manual', Y, Y, Y, Y],
          ['Plantillas de plan, favoritos y catálogo de ejercicios incluido', N, Y, Y, Y],
          ['Sitio web'],
          ['Nivel Base', Y, Y, Y, Y],
          ['Nivel Sitio', '<small>$&nbsp;149.000 por única vez</small>', '<small class="m-anio"><b>Bonificado</b> pagando el año</small><small class="m-mes">$&nbsp;149.000 por única vez</small>', '<small class="m-anio"><b>Bonificado</b> pagando el año</small><small class="m-mes">$&nbsp;149.000 por única vez</small>', '<small>Lo vemos con vos</small>'],
          ['Sitio PRO', '<small>A presupuesto</small>', '<small>A presupuesto</small>', '<small>A presupuesto</small>', '<small>A presupuesto</small>'],
          ['Ayuda'],
          ['Centro de ayuda y soporte de lunes a viernes, de 8 a 17', Y, Y, Y, Y],
        ])}</tbody>
      </table>
    </div>
  </div></div>
  <div class="sec t-claro"><div class="w">
    <div class="grp" style="padding-top:0;border-top:0">
      <div class="grp-h"><p class="mono">Preguntas</p><h2 class="d3">Sobre precios y pagos</h2><p>¿Otra duda? <a class="tlink" href="#">Escribinos</a>.</p></div>
      ${faq([
        ['¿Necesito tarjeta para probar?', 'No. Los 14 días de prueba son en todos los planes y no te pedimos medio de pago.'],
        ['¿Qué pasa cuando termina la prueba?', 'Elegís el plan y cómo pagar para seguir usando el sistema. Tus datos no se borran. <span class="todo">confirmar el detalle con BIL</span>'],
        ['¿Cómo funciona el pago anual?', 'Pagás los doce meses en un solo pago, con 10&nbsp;% de descuento sobre el precio mensual. El precio grande de cada plan es ese total dividido por doce.'],
        ['¿Qué pasa con el Sitio bonificado si dejo de pagar?', 'El Sitio bonificado se mantiene mientras tu suscripción esté paga. Si la cancelás, tu página vuelve al nivel Base: conservás tu link, tu turnero y tus datos.'],
        ['¿Puedo cambiar de plan?', 'Sí. Si subís de plan, el cambio es inmediato y pagás la diferencia proporcional. Si bajás, el cambio rige desde el período siguiente y elegís quiénes dejan de tener acceso. Nadie se borra.'],
        ['¿Los precios incluyen impuestos?', 'Sí, son precios finales. <span class="todo">confirmar con el contador (D-GA-1)</span>'],
        ['¿Cómo pago?', 'Con Mercado Pago o por transferencia.'],
        ['¿Y si somos más de diez?', 'Para eso está el plan Libre: armamos los usuarios y los cupos a medida. Escribinos y lo vemos.'],
      ])}
    </div>
  </div></div>
</section>`;

const seguridad = () => `
<section class="view" data-route="/seguridad" data-hd="">
  <div class="sh t-navy">
    <div class="pat-clip">${pat('trama', 1600, 700, { cx: .8, cy: .52, R: .36, dens: 20, cls: 'only-d' })}${pat('trama', 800, 900, { cx: .92, cy: .78, R: .34, dens: 18, cls: 'only-m' })}</div>
    <div class="sh-in w">
      <p class="mono kick">Seguridad y datos</p>
      <h1 class="d1 rise">${lines(['Cómo cuidamos', 'los datos de', `tu consultorio${fin}`])}</h1>
      <p class="lead" data-rv>La información de salud es un dato sensible. Acá está lo que hacemos para cuidarla, sin siglas ni sellos: solo lo que el sistema hace hoy.</p>
    </div>
  </div>
  <div class="sec t-navy" style="padding-top:clamp(40px,5vw,72px)"><div class="w">
    <div class="sg"><div class="sg-h"><p class="mono">01</p><h2 class="d3">Quién entra y qué ve</h2></div><dl>
      <div><dt>Verificación en dos pasos</dt><dd>Las cuentas del consultorio pueden pedir, además de la contraseña, un código desde el celular.</dd></div>
      <div><dt>Permisos por rol</dt><dd>Titular, profesional, secretaría y administración. Cada rol ve y hace lo que le corresponde.</dd></div>
      <div><dt>La historia clínica la ve quien atiende</dt><dd>Secretaría y administración manejan la agenda y los datos de contacto, sin entrar a la historia clínica.</dd></div>
      <div><dt>Cada ficha es de quien la escribe</dt><dd>Un profesional ve sus fichas. Para que otro profesional del consultorio las vea, hay que compartirlas.</dd></div>
    </dl></div>
    <div class="sg"><div class="sg-h"><p class="mono">02</p><h2 class="d3">Tus datos, separados y completos</h2></div><dl>
      <div><dt>Cada consultorio, aislado</dt><dd>La separación entre consultorios está en la base de datos: un consultorio no puede ver los datos de otro.</dd></div>
      <div><dt>Nada se borra por error</dt><dd>Lo que se elimina desde la aplicación se archiva y se puede restaurar desde Configuración.</dd></div>
      <div><dt>Te llevás tus datos</dt><dd>Exportás los datos de tu consultorio cuando quieras. Si te das de baja, tenés 90 días para descargar el export completo.</dd></div>
      <div><dt>Registro de auditoría</dt><dd>Las acciones sensibles quedan registradas.</dd></div>
    </dl></div>
    <div class="sg"><div class="sg-h"><p class="mono">03</p><h2 class="d3">Los derechos de tus pacientes</h2></div><dl>
      <div><dt>Acceso, rectificación y supresión</dt><dd>Un paciente puede pedir ver, corregir o suprimir sus datos (Ley 25.326). El consultorio es el responsable de esos datos y nosotros lo ayudamos a responder.</dd></div>
      <div><dt>Conservación de la historia clínica</dt><dd>Conservarla durante el plazo legal es una obligación de cada consultorio. Por eso el export completo está siempre disponible.</dd></div>
    </dl></div>
    <div class="sg"><div class="sg-h"><p class="mono">04</p><h2 class="d3">Infraestructura</h2></div><dl>
      <div><dt>Conexión cifrada</dt><dd>HTTPS en todo el sitio.</dd></div>
      <div><dt>Datos guardados cifrados</dt><dd>El cifrado de los datos guardados lo provee nuestro proveedor de base de datos.</dd></div>
      <div><dt>Copias de seguridad</dt><dd>Se hacen de forma periódica.</dd></div>
      <div><dt>Credenciales de Mercado Pago</dt><dd>Se guardan selladas, nunca en texto.</dd></div>
      <div><dt>Dónde están los datos</dt><dd>
        <table class="prov"><thead><tr><th>Proveedor</th><th>Para qué</th><th>Región</th></tr></thead><tbody>
          <tr><td>Supabase</td><td>Base de datos, archivos e ingreso a la cuenta</td><td>São Paulo</td></tr>
          <tr><td>Vercel</td><td>Servidores donde corre la aplicación</td><td>São Paulo</td></tr>
          <tr><td>Resend</td><td>Envío de emails</td><td>EE. UU.</td></tr>
          <tr><td>Mercado Pago</td><td>Cobros</td><td>Argentina</td></tr>
        </tbody></table></dd></div>
    </dl></div>
    <div class="sg"><div class="sg-h"><p class="mono">05</p><h2 class="d3">Cuando te damos soporte</h2></div><dl>
      <div><dt>El acceso queda registrado</dt><dd>Si para resolver un problema necesitamos entrar a la cuenta de tu consultorio, el acceso queda registrado y le avisamos por email al Titular.</dd></div>
      <div><dt>Nunca la historia clínica</dt><dd>Durante ese acceso vemos datos administrativos y solo cambiamos configuración.</dd></div>
    </dl></div>
    <p class="body" style="margin-top:20px">El detalle legal está en la <a class="tlink" href="#">Política de privacidad</a> y en los <a class="tlink" href="#">Términos y condiciones</a>.</p>
  </div></div>
</section>`;

const para = (route, hd, tone, patSvg, kick, h1, lead, blocks, tri, note) => `
<section class="view" data-route="${route}" data-hd="${hd}">
  <div class="sh ${tone}">
    <div class="pat-clip">${patSvg}</div>
    <div class="sh-in w">
      <p class="mono kick">${kick}</p>
      <h1 class="d1 rise" style="font-size:clamp(38px,5.6vw,86px)">${lines(h1)}</h1>
      <p class="lead" data-rv>${lead}</p>
      <div class="ctas" data-rv>${cta('Probá 14 días gratis', '#cierre', tone === 't-app' ? 'ink' : '')}<a class="btn-g" href="#/precios">Ver precios</a></div>
    </div>
  </div>
  <div class="sec t-claro"><div class="w">${blocks}</div></div>
  <div class="sec t-navy"><div class="w">
    <div class="sec-hd"><p class="mono kick">Planes</p><h2 class="d3">Qué suma cada plan</h2></div>
    <ul class="tri" style="margin-top:44px">${tri.map(([k, h, p]) => `<li><p class="mono">${k}</p><h3>${h}</h3><p>${p}</p></li>`).join('')}</ul>
    ${note ? `<p class="body" style="margin-top:36px;max-width:44em">${note}</p>` : ''}
  </div></div>
</section>`;

const kine = () => para('/para/kinesiologia', '', 't-sky', pat('cadena', 1600, 640, { y: .86, k: 1.3, ecos: 8, rot: -6 }),
  'Para kinesiología y osteopatía', ['Planes de tratamiento,', 'ejercicios y terapia manual,', `junto a tu agenda${fin}`],
  'El tipo de consultorio Kinesiología y osteopatía suma, sobre la agenda, los cobros y la historia clínica, las herramientas del tratamiento por sesiones.',
  blk('01', `El plan, sesión por sesión${fin}`, 'Armás el plan de tratamiento y cada turno queda atado a su sesión. Ves cuántas van, cuántas faltan y qué se hizo en cada una.', S.plan())
  + blk('02', `Ejercicios con fotos, por link${fin}`, 'Tu biblioteca de ejercicios, con tus fotos y tus indicaciones. Se los compartís al paciente por un link, sin que tenga que crear una cuenta.', S.ejercicios(), true)
  + blk('03', `Terapia manual${fin}`, 'Tu catálogo de maniobras, para sumarlas a cada sesión junto con los ejercicios.', S.sesion())
  + blk('04', `Y todo lo demás${fin}`, 'El resto del consultorio funciona igual que en cualquier especialidad.', S.caja(false), true, checks(['Agenda por profesional y turnero online.', 'Historia clínica con una ficha por consulta.', 'Cobros de copago y obra social, caja y reparto.', 'Reportes, portal del paciente e importación.'])),
  [['Individual', 'Planes y ejercicios propios', 'Planes de tratamiento, sesiones, tu biblioteca de ejercicios y terapia manual.'], ['Desde Consultorio', 'Plantillas y catálogo', 'Plantillas de plan, ejercicios favoritos y el catálogo de ejercicios incluido. Más las salas.'], ['Plan Clínica', 'Sala de espera y TV', 'La vista Recepción, el llamado desde el consultorio y la pantalla de TV.']],
  'Consultorio Online es una herramienta de gestión: ordena los turnos, los registros y los cobros. Las decisiones clínicas son siempre del profesional.');

const general = () => para('/para/general', 'claro', 't-app', pat('ondas', 1600, 640, { fx: .86, fy: .56, k: 1.1, cls: 'only-d' }) + pat('ondas', 800, 900, { fx: 1.02, fy: .72, k: 1.1, cls: 'only-m' }),
  'Para clínica general', ['Agenda, historia clínica', 'y cobros para cualquier', `especialidad${fin}`],
  'Psicología, nutrición, fonoaudiología, medicina clínica y otras especialidades que atienden con turno. El tipo de consultorio Clínica general trae todo el núcleo, sin funciones que no vas a usar.',
  blk('01', `Los turnos se dan solos${fin}`, 'Tu turnero tiene link propio: el paciente elige profesional, servicio y horario. Vos recibís el aviso y él, un mail con los datos del turno.', S.turneroPick())
  + blk('02', `Una ficha por consulta${fin}`, 'Cada ficha es de quien la escribe y queda en la historia clínica del paciente. La compartís con un colega cuando hace falta y la exportás en PDF o Word.', S.ficha(), true)
  + blk('03', `Cobros con su cobertura${fin}`, 'Copago, obra social y medio de pago en cada turno. Al cerrar el día, la caja ya está hecha.', S.caja(false))
  + blk('04', `Tus pacientes, desde el celular${fin}`, 'En el portal ven sus turnos, los cambian o los cancelan, pagan la seña si la pedís y acceden a los documentos que les compartís.', S.portal(), true),
  [['Individual', 'El núcleo completo', 'Agenda, turnero, pacientes, historia clínica, cobros, caja, reportes y portal del paciente.'], ['Desde Consultorio', 'Trabajo en equipo', 'Hasta 5 usuarios, agenda compartida y salas para organizar los consultorios físicos.'], ['Plan Clínica', 'Sala de espera y TV', 'Hasta 10 usuarios, con la vista Recepción, el llamado y la pantalla de TV.']],
  'Los planes de tratamiento por sesiones, los ejercicios y la terapia manual son del tipo de consultorio <a class="tlink" href="#/para/kinesiologia">Kinesiología y osteopatía</a>: en Clínica general no aparecen.');

const CONS = [
  ['CA', '#1f4fbe', 'Consultorio Almagro', 'Kinesiología y osteopatía', 'Almagro, CABA', 'almagro', 1, 'k'],
  ['MV', '#3d7010', 'Centro Kinésico Movare', 'Kinesiología y osteopatía', 'Rosario, Santa Fe', 'movare', 0, 'k'],
  ['EN', '#0f3781', 'Espacio Nutrir', 'Nutrición', 'Córdoba Capital, Córdoba', 'espacio-nutrir', 1, 'g'],
  ['CP', '#3d74b5', 'Consultorios del Parque', 'Clínica médica y pediatría', 'La Plata, Buenos Aires', 'consultorios-del-parque', 1, 'g'],
  ['PB', '#1b2d4a', 'Psicología Belgrano', 'Psicología', 'Belgrano, CABA', 'psicologia-belgrano', 0, 'g'],
  ['KS', '#1f4fbe', 'Kinesiología Deportiva Sur', 'Kinesiología y osteopatía', 'Bahía Blanca, Buenos Aires', 'kine-deportiva-sur', 1, 'k'],
  ['FM', '#5e92cc', 'Fonoaudiología Mendoza Centro', 'Fonoaudiología', 'Ciudad de Mendoza, Mendoza', 'fono-mendoza-centro', 0, 'g'],
  ['OL', '#3d7010', 'Osteopatía Lomas', 'Kinesiología y osteopatía', 'Lomas de Zamora, Buenos Aires', 'osteopatia-lomas', 0, 'k'],
];
const consultorios = () => `
<section class="view" data-route="/consultorios" data-hd="claro">
  <div class="sh t-app" style="padding-bottom:clamp(48px,5vw,72px)">
    <div class="pat-clip" style="opacity:.6;-webkit-mask-image:linear-gradient(90deg,transparent 30%,#000);mask-image:linear-gradient(90deg,transparent 30%,#000)">${pat('reticula', 1600, 620, { seed: 5 })}</div>
    <div class="sh-in w">
      <p class="mono kick">Consultorios</p>
      <h1 class="d1 rise" style="font-size:clamp(38px,5.6vw,86px)">${lines(['Encontrá tu consultorio', `y sacá turno${fin}`])}</h1>
      <p class="lead" data-rv>Consultorios que trabajan con Consultorio Online. Buscá el tuyo para reservar o para entrar a su sitio.</p>
      <div class="cs-bar" data-rv>
        <label class="cs-in"><span class="sr">Buscar consultorio</span><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="6"/><path d="m14 14 4 4"/></svg><input type="search" id="cs-q" placeholder="Nombre, especialidad o ciudad" autocomplete="off"></label>
        <div class="cs-f" role="group" aria-label="Tipo de consultorio"><button type="button" data-f="" aria-pressed="true">Todos</button><button type="button" data-f="k" aria-pressed="false">Kinesiología y osteopatía</button><button type="button" data-f="g" aria-pressed="false">Clínica general</button></div>
      </div>
    </div>
  </div>
  <div class="sec t-claro" style="padding-top:clamp(40px,5vw,64px)"><div class="w">
    <div class="cs-meta"><p class="mono" id="cs-n">${CONS.length} consultorios</p><p class="mono">Datos ficticios · prototipo</p></div>
    <ul class="rows" id="cs-list">
      ${CONS.map(([i, c, n, e, l, slug, sitio, t]) => `<li class="row cs" data-t="${t}" data-q="${(n + ' ' + e + ' ' + l).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}">
        <span class="cs-av" style="--c:${c}" aria-hidden="true">${i}</span>
        <div><h3>${n}</h3><p>${e} · ${l}</p><span class="cs-url">consultorio-online.com/${slug}</span></div>
        <div class="cs-a"><a class="btn sm sky plain" href="#">Sacar turno</a>${sitio ? '<a class="btn-g sm" href="#">Ver sitio</a>' : ''}</div>
      </li>`).join('')}
    </ul>
    <p class="cs-empty" id="cs-empty" hidden>No encontramos ese consultorio. Puede que todavía no esté en la lista: solo aparecen los que lo autorizaron. Pedile el link de su turnero directamente.</p>
  </div></div>
  <div class="sec t-navy"><div class="w join">
    <div style="display:grid;gap:20px;justify-items:start"><p class="mono kick">¿Sos profesional?</p><h2 class="d3">Tu consultorio también puede estar acá${fin}</h2><p class="lead" style="color:#fff">Aparecer es una decisión tuya: se activa desde Configuración y se puede desactivar cuando quieras. Solo mostramos el nombre, la especialidad, la ciudad y los accesos a tu sitio y a tu turnero.</p>${cta('Probá 14 días gratis', '#cierre')}</div>
    <div class="pnote" style="color:#c8f564"><b>Nota de prototipo · propuesta de ruta.</b><br>Hoy <code>/consultorios/[slug]</code> es la ficha del directorio (ADR-023), apagado por <code>DIRECTORY_MODE=off</code>. Propuesta: <code>/consultorios</code> como índice estático con revalidación, que lista solo consultorios con el opt-in que ya existe (<code>Tenant.directoryListed</code>, no ocultos por Plataforma) y con turnero o sitio abiertos. Datos públicos: nombre, logo, tipo o especialidades, ciudad y provincia de la sede, y los links a <code>/&lt;slug&gt;</code> (si <code>siteEnabled</code>) y a <code>/c/&lt;slug&gt;/booking</code>. Sin emails, teléfonos, precios ni nombres de profesionales. El detalle está en NOTAS.md.</div>
  </div></div>
</section>`;

export const body = () => `
<body id="top">
${defs}
${header(NAV, { home: H })}
<nav class="rt" aria-label="Prototipo: páginas">${ROUTES.map(([r, l]) => `<a href="#${r}">${l}</a>`).join('')}</nav>
<main>
${funcionalidades()}
${agenda()}
${precios()}
${seguridad()}
${kine()}
${general()}
${consultorios()}
<section class="end t-sky grain" id="cierre">
  <div class="pat-clip">${pat('bruma', 1600, 700, { fx: .76, fy: .5, cls: 'only-d' })}${pat('bruma', 800, 1000, { fx: .7, fy: .16, cls: 'only-m' })}</div>
  <div class="end-in w">
    <div class="fx-a1">${S.LOGO()}</div>
    <h2 class="d2 rise">${lines([`Probalo 14 días gratis${fin}`])}</h2>
    <div class="end-b" data-rv>
      <p class="lead">En todos los planes y sin tarjeta.</p>
      ${cta('Crear mi cuenta', '#')}
      <a class="btn-g" href="#/precios">Ver precios</a>
    </div>
  </div>
</section>
</main>
${footer({ func: '#/funcionalidades', precios: '#/precios', seg: '#/seguridad', cons: '#/consultorios', kine: '#/para/kinesiologia', gen: '#/para/general', sitio: '#/precios' })}
`;

/** Solo del prototipo: el ruteo por hash y el buscador de consultorios (en producción, páginas reales y una isla mínima). */
export const proto = `
(() => {
  const d = document, root = d.documentElement, $ = (s, c = d) => c.querySelector(s), $$ = (s, c = d) => [...c.querySelectorAll(s)];
  const views = $$(".view"), tabs = $$(".rt a"), hd = $(".hd"), nav = $$(".hd-nav a");
  root.classList.add("js-r");
  function go(first) {
    const h = location.hash.slice(1); if (h && h[0] !== "/") return;
    const r = views.some((v) => v.dataset.route === h) ? h : "/funcionalidades";
    views.forEach((v) => { const on = v.dataset.route === r; v.classList.toggle("on", on); if (on) { hd.classList.toggle("on-claro", v.dataset.hd === "claro"); $$("[data-rv],.rise,[data-play]", v).forEach((e) => e.classList.add("in")); } });
    tabs.forEach((a) => { const on = a.getAttribute("href") === "#" + r; a.classList.toggle("on", on); if (on && a.scrollIntoView) a.scrollIntoView({ block: "nearest", inline: "center" }); });
    nav.forEach((a) => { const t = a.getAttribute("href"); if (t.length > 1 && r.startsWith(t.slice(1))) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    if (!first) scrollTo(0, 0);
  }
  addEventListener("hashchange", () => go(false)); go(true);
  // Buscador de consultorios.
  const q = $("#cs-q"), items = $$("#cs-list .cs"), n = $("#cs-n"), empty = $("#cs-empty"), fs = $$(".cs-f button"); let f = "";
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "");
  function filter() { const t = norm(q.value.trim()); let k = 0; items.forEach((li) => { const ok = (!f || li.dataset.t === f) && (!t || li.dataset.q.includes(t)); li.hidden = !ok; if (ok) k++; }); n.textContent = k === 1 ? "1 consultorio" : k + " consultorios"; empty.hidden = k > 0; }
  q.addEventListener("input", filter);
  fs.forEach((b) => b.addEventListener("click", () => { f = b.dataset.f; fs.forEach((x) => x.setAttribute("aria-pressed", x === b)); filter(); }));
})();`;

export const build = (kit) => head('Landing páginas v2', kit, css) + body() + `<script>${ISLAND}</script>\n<script>/* Solo prototipo */${proto}</script>\n</body>\n</html>\n`;

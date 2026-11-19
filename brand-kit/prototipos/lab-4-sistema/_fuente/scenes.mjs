// LAB-4 · Escenas de producto. Reglas (ver sistema.html §6): datos ficticios, rótulos reales.
// Elenco único (irá a `lib/demo-data.ts`): Consultorio Almagro · Lic. Julia Paredes, Lic. Martín Sosa,
// Dra. Carla Benítez. Las escenas son función de `--p` (0 → 1); cada pieza arranca en `--at` y dura `--w`.
export const LOGO = (cls = '', tile = true) =>
  `<svg class="lg ${cls}" viewBox="0 0 60 60" aria-hidden="true" focusable="false">${tile ? '<rect class="lg-tile" width="60" height="60" rx="17.5" fill="url(#co-sky)"/>' : ''}<g transform="translate(29.4 30)"><g class="lg-spin"><path class="lg-c" d="M6.88 -9.83A12 12 0 1 0 6.88 9.83"/><g class="lg-pen"><g class="lg-tip"><circle class="lg-halo" cx="12" cy="0" r="4.4"/><circle class="lg-dot" cx="12" cy="0" r="4.4"/></g></g></g></g></svg>`;
/** A4 · el indicador de carga (sin baldosa: la C toma el color del texto). */
export const LD = (cls = '') =>
  `<svg class="lg ld ${cls}" viewBox="13 13 34 34" aria-hidden="true" focusable="false"><g transform="translate(29.4 30)"><g class="lg-spin"><path class="lg-c" d="M6.88 -9.83A12 12 0 1 0 6.88 9.83"/><g class="lg-pen"><circle class="lg-dot" cx="12" cy="0" r="4.4"/></g></g></g></svg>`;
const LINK = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 8a2.6 2.6 0 0 0 3.7 0l2-2A2.6 2.6 0 0 0 8 2.3l-.7.7M8 6a2.6 2.6 0 0 0-3.7 0l-2 2A2.6 2.6 0 0 0 6 11.7l.7-.7"/></svg>';
const av = (i, c) => `<span class="av" style="--c:${c}">${i}</span>`;
const JP = av('JP', '#1f4fbe'), MS = av('MS', '#3d7010'), CB = av('CB', '#0f3781');

export const agendaBoard = () => `<div class="ag card sc" aria-hidden="true" style="--rows:5">
<div class="top"><b>Agenda</b><span class="seg"><i class="on">Día</i><i>Semana</i><i>Mes</i><i>Lista</i></span><span class="when">Jue 19 nov</span></div>
<div class="ag-grid" style="--cols:3">
<div class="ag-corner"></div>
<div class="ag-head">${JP}<span>Lic. Julia Paredes</span></div>
<div class="ag-head">${MS}<span>Lic. Martín Sosa</span></div>
<div class="ag-head c3">${CB}<span>Dra. Carla Benítez</span></div>
<div class="ag-hours"><span>08:00</span><span>09:00</span><span>10:00</span><span>11:00</span><span>12:00</span></div>
<div class="ag-col">
<div class="ap done" style="--s:0;--d:2;--svc:#1f4fbe;--i:0"><b>Lucía Giménez</b><em>Sesión de kinesiología</em><span class="tag done">✓ Hecho</span></div>
<div class="ap done" style="--s:2;--d:2;--svc:#1f4fbe;--i:3"><b>Nicolás Herrera</b><em>Sesión de kinesiología</em><span class="tag done">✓ Hecho</span></div>
<div class="ap" style="--s:4;--d:1;--svc:#8ecc30;--i:6"><b>Olga Ibáñez</b></div>
<div class="ap" style="--s:5;--d:2;--svc:#1f4fbe;--i:8"><b>Ramiro Quiroga</b><em>Sesión de kinesiología</em><span class="tag confirmed">Confirmado</span></div>
<div class="ap" style="--s:8;--d:2;--svc:#5e92cc;--i:11"><b>Valentina Ruiz</b><em>Terapia manual</em><span class="tag pending">Pendiente</span></div>
</div>
<div class="ag-col">
<div class="ap done" style="--s:1;--d:2;--svc:#3d7010;--i:1"><b>Sofía Acosta</b><em>Osteopatía</em><span class="tag done">✓ Hecho</span></div>
<div class="ap" style="--s:3;--d:2;--svc:#3d7010;--i:4"><b>Héctor Molina</b><em>Osteopatía</em><span class="tag insala">En sala 4'</span></div>
<div class="ap" style="--s:6;--d:2;--svc:#8ecc30;--i:9"><b>Camila Duarte</b><em>Primera consulta</em><span class="tag confirmed">Confirmado</span></div>
<div class="ap" style="--s:8;--d:1;--svc:#3d7010;--i:12"><b>Bruno Ledesma</b></div>
</div>
<div class="ag-col c3">
<div class="ap done" style="--s:0;--d:1;--svc:#5e92cc;--i:2"><b>Marta Villalba</b></div>
<div class="ap noshow" style="--s:1;--d:2;--svc:#1f4fbe;--i:5"><b>Iván Peralta</b><em>Consulta</em><span class="tag noshow">Ausente</span></div>
<div class="ap" style="--s:4;--d:2;--svc:#5e92cc;--i:7"><b>Rocío Maidana</b><em>Terapia manual</em><span class="tag confirmed">Confirmado</span></div>
<div class="ap" style="--s:7;--d:2;--svc:#8ecc30;--i:10"><b>Emilia Funes</b><em>Primera consulta</em><span class="tag hold">Pendiente de pago</span></div>
</div>
<div class="ag-now" style="--now:3.33" data-t="09:40"></div>
</div>
</div>`;

export const push = (title, text) => `<div class="nt">${LOGO()}<div><div class="nt-h"><span>Consultorio Online</span><span>ahora</span></div><b>${title}</b><p>${text}</p></div></div>`;

export const phoneTurnero = () => `<div class="ph sc" aria-hidden="true"><div class="ph-screen">
<div class="ph-bar"><span class="cm">CA</span>Consultorio Almagro</div>
<ol class="ph-steps"><li class="ok"></li><li class="ok"></li><li class="on"></li><li></li></ol>
<h5>Elegí día y horario</h5>
<p class="ph-sub">Lic. Julia Paredes · Primera consulta</p>
<div class="ph-days"><i class="on">Jue 19</i><i>Vie 20</i><i>Lun 23</i></div>
<div class="ph-slots"><i>09:00</i><i>09:30</i><i class="pick sq" style="--at:.1;--w:.12" data-t="10:30">10:30</i><i>11:15</i><i>15:00</i><i>16:30</i></div>
<div class="ph-sum"><small>Tu turno</small><div><span>Profesional</span><b>Lic. Julia Paredes</b></div><div><span>Fecha y hora</span><b class="sq" style="--at:.2;--w:.1">Jue 19 nov, 10:30</b></div></div>
<div class="ph-cta sq" style="--at:.28;--w:.1">Confirmar turno</div>
<div class="ph-ok sq" style="--at:.42;--w:.2"><span class="chk">✓</span><b>¡Turno confirmado!</b><p>Te mandamos un email con los datos del turno.</p>
<dl><div><dt>Profesional</dt><dd>Lic. Julia Paredes</dd></div><div><dt>Fecha y hora</dt><dd>Jue 19 nov, 10:30</dd></div><div><dt>Seña pagada</dt><dd>$ 6.000</dd></div></dl></div>
</div></div>`;

export const stripAgenda = () => `<div class="strip card sc" aria-hidden="true">
<div class="top">${JP}<b>Lic. Julia Paredes</b><span class="when">Jue 19</span></div>
<ul>
<li style="--svc:#1f4fbe"><time>10:00</time><div><b>Nicolás Herrera</b><em>Sesión de kinesiología</em></div><span class="tag confirmed">Confirmado</span></li>
<li class="slot2"><ul><li class="free sq" style="--at:.62;--w:.12"><time>10:30</time><div><b style="font-weight:500">Libre</b></div><span></span></li>
<li class="new sq" style="--at:.68;--w:.22;--svc:#8ecc30"><time>10:30</time><div><b>Lucía Giménez</b><em>Primera consulta · Seña</em></div><span class="tag confirmed">Confirmado</span></li></ul></li>
<li style="--svc:#5e92cc"><time>11:15</time><div><b>Olga Ibáñez</b><em>Terapia manual</em></div><span class="tag pending">Pendiente</span></li>
</ul></div>`;

export const lockPush = () => `<div class="lock sc" aria-hidden="true">
<div class="lock-t" data-clock="491,491">08:11</div><div class="lock-d">jueves 19 de noviembre</div>
<div class="nt sq" style="--at:.12;--w:.22">${LOGO()}<div><div class="nt-h"><span>Consultorio Online</span><span>ahora</span></div><b>Nuevo turno online</b><p>Lucía Giménez · hoy 10:30 · Primera consulta con Lic. Julia Paredes</p></div></div>
<div class="nt sq" style="--at:.5;--w:.22">${LOGO()}<div><div class="nt-h"><span>Consultorio Online</span><span>ahora</span></div><b>Seña acreditada</b><p>$ 6.000 por Mercado Pago, en tu cuenta.</p></div></div>
</div>`;

export const mailTurno = () => `<div class="ml card sc sq" aria-hidden="true" style="--at:.3;--w:.26">
<div class="ml-h"><span class="cm">CA</span><div><b>Consultorio Almagro</b><span>para Lucía Giménez</span></div><time>08:11</time></div>
<h5>Tu turno del jueves 19 de noviembre, 10:30</h5>
<div class="ml-box"><b>Primera consulta · 45 min</b><span>Lic. Julia Paredes · Consultorio Almagro</span></div>
<p>Si no podés venir, cambialo o cancelalo desde acá. No hace falta llamar.</p>
<div class="ml-a"><span class="pill-b">Cambiar día y horario</span><span class="txt-b">Cancelar turno</span></div>
</div>`;

export const recepcion = () => `<div class="rc card sc" aria-hidden="true">
<div class="top"><b>Recepción</b><span class="chips"><i class="on">Todos 6</i><i>Por llegar 3</i><i>En sala 1</i></span><span class="when">Hoy</span></div>
<div class="rc-row"><time>10:00</time>${MS}<div><b>Héctor Molina</b><em>Osteopatía · Lic. Martín Sosa</em></div><span class="tag attending">En atención</span><span class="rc-btn ghost">Llamar</span></div>
<div class="rc-row hot sq" style="--at:.16;--w:.14"><time>10:30</time>${JP}<div><b>Lucía Giménez</b><em>Primera consulta · Lic. Julia Paredes</em></div>
<span class="swap"><span class="tag confirmed sq s0" style="--at:.16;--w:.08">Por llegar</span><span class="tag insala sq sq2 s1" style="--at:.2;--w:.08;--b:.52">En sala 3'</span><span class="tag called sq s1" style="--at:.56;--w:.08">Llamado</span></span>
<span class="swap"><span class="rc-btn pri sq s0" style="--at:.16;--w:.08">Llegó</span><span class="rc-btn pri sq sq2 s1" style="--at:.2;--w:.08;--b:.52">Llamar</span><span class="rc-btn sq s1" style="--at:.56;--w:.08">En atención</span></span></div>
<div class="rc-row"><time>10:30</time>${CB}<div><b>Rocío Maidana</b><em>Terapia manual · Dra. Carla Benítez</em></div><span class="tag confirmed">Por llegar</span><span class="rc-btn">Llegó</span></div>
<div class="rc-row"><time>11:00</time>${MS}<div><b>Camila Duarte</b><em>Primera consulta · Lic. Martín Sosa</em></div><span class="tag confirmed">Por llegar</span><span class="rc-btn">Llegó</span></div>
<div class="rc-row"><time>09:30</time>${JP}<div><b>Nicolás Herrera</b><em>Sesión de kinesiología · Lic. Julia Paredes</em></div><span class="tag done">✓ Atendido</span><span class="rc-btn ghost">Llamar</span></div>
</div>`;

export const tv = () => `<div class="tv sc" aria-hidden="true">
<div class="tv-top"><span>Consultorio Almagro · Sala de espera</span><span class="live">En vivo</span></div>
<div class="tv-call"><small>Llamado</small><b>Lucía G.</b><span>Consultorio 2 · Lic. Julia Paredes</span>
<div class="tv-idle sq" style="--at:.6;--w:.12"><b>Te damos la bienvenida.</b><span>Sala de espera</span></div></div>
<ul><li><span>Rocío M.</span><span>10:30</span></li><li><span>Camila D.</span><span>11:00</span></li></ul>
</div>`;

export const cobro = () => `<div class="cb card sc" aria-hidden="true">
<div class="cb-h"><b>Cobrar</b><span>Lucía Giménez · Primera consulta</span></div>
<div class="cb-amt"><small>Resto en el consultorio</small><strong>$ 12.000</strong></div>
<div class="cb-m"><i>Efectivo</i><i class="pick sq" style="--at:.08;--w:.1" data-t="Transferencia">Transferencia</i><i>Tarjeta</i><i>Mercado Pago</i></div>
<div class="cb-go"><span>Cobrar $ 12.000</span><span class="ok sq" style="--at:.24;--w:.1">✓ Pagado · Transferencia</span></div>
</div>`;

export const caja = (full = true) => `<div class="cj card sc" aria-hidden="true">
<div class="top"><b>Caja</b><span class="seg"><i class="on">Día</i><i>Mes</i></span><span class="when">Jue 19 nov</span></div>
<div class="cj-kpi"><small>Cobrado hoy</small><strong>$ 412.000</strong><span>23 cobros</span></div>
${full ? `<div class="cj-m sq" style="--at:.4;--w:.4">
<h6>Por medio de pago</h6>
<div><span>Transferencia</span><u style="--v:1"></u><span>$ 148.000</span></div>
<div><span>Efectivo</span><u style="--v:.85"></u><span>$ 126.000</span></div>
<div><span>Mercado Pago</span><u style="--v:.65"></u><span>$ 96.000</span></div>
<div><span>Tarjeta</span><u style="--v:.28"></u><span>$ 42.000</span></div>
</div>` : ''}
<table class="cj-t">
<caption>Cobrado por profesional</caption>
<tr><th>Profesional</th><th>Total</th><th>Destina</th><th>Recibe</th><th>Neto</th></tr>
<tr><td>Julia Paredes</td><td>$ 168.000</td><td>$ 50.400</td><td class="z">$ 0</td><td>$ 117.600</td></tr>
<tr><td>Martín Sosa</td><td>$ 140.000</td><td>$ 42.000</td><td class="z">$ 0</td><td>$ 98.000</td></tr>
<tr><td>Carla Benítez</td><td>$ 104.000</td><td class="z">$ 0</td><td>$ 92.400</td><td>$ 196.400</td></tr>
<tr class="tot"><td>Total</td><td>$ 412.000</td><td>$ 92.400</td><td>$ 92.400</td><td>$ 412.000</td></tr>
</table>
</div>`;

export const site = () => `<div class="site sc" aria-hidden="true">
<div class="site-bar"><i></i><i></i><i></i><span>consultorio-online.com/almagro</span></div>
<div class="site-hero"><span class="cm">CA</span><b>Consultorio Almagro</b><span>Kinesiología y osteopatía · Almagro, CABA</span><i>Sacar turno</i></div>
<div class="site-b">
<small>Profesionales</small>
<div class="site-pros"><div>${JP}Julia Paredes<em>Kinesiología</em></div><div>${MS}Martín Sosa<em>Osteopatía</em></div><div>${CB}Carla Benítez<em>Kinesiología</em></div></div>
<small>Servicios</small>
<div class="site-svc"><i>Sesión de kinesiología</i><i>Osteopatía</i><i>Primera consulta</i><i>Terapia manual</i></div>
</div></div>`;

export const semana = () => `<div class="wk card sc" aria-hidden="true">
<div class="top"><b>Agenda</b><span class="seg"><i>Día</i><i class="on">Semana</i><i>Mes</i><i>Lista</i></span></div>
<div class="wk-g">
<div><b>LUN</b><s></s><s style="--svc:#8ecc30;--bg:rgba(54,179,126,.14)"></s><s></s><s style="--svc:#5e92cc;--bg:rgba(15,30,51,.06)"></s></div>
<div><b>MAR</b><s style="--svc:#3d7010"></s><s style="height:48px;--svc:#5e92cc"></s><s style="--svc:#1f4fbe;--bg:rgba(255,176,32,.18)"></s></div>
<div><b>MIÉ</b><s style="--bg:rgba(54,179,126,.14)"></s><s style="--svc:#3d7010;--bg:rgba(15,30,51,.06)"></s><s style="--svc:#8ecc30"></s><s></s><s style="--svc:#5e92cc"></s></div>
<div><b>JUE</b><s style="height:48px;--svc:#5e92cc"></s><s></s><s style="--svc:#3d7010"></s></div>
<div><b>VIE</b><s style="--svc:#3d7010"></s><s></s><s style="--svc:#8ecc30;--bg:rgba(15,30,51,.06)"></s><s></s></div>
</div>
<div class="wk-f"><span class="tag confirmed">Confirmado 9</span><span class="tag pending">Pendiente 4</span><span class="tag done">✓ Hecho 11</span><span class="tag noshow">Ausente 1</span></div>
</div>`;

export const turneroPick = () => `<div class="card sc pad" aria-hidden="true">
<div class="lk">${LINK}consultorio-online.com/c/almagro</div>
<span class="h6">¿Con quién querés atenderte?</span>
<div class="rowl" style="padding-top:0">${JP}<div><b>Lic. Julia Paredes</b><em>Kinesiología</em></div><span class="tag confirmed">Elegida</span></div>
<div class="rowl">${MS}<div><b>Lic. Martín Sosa</b><em>Osteopatía</em></div></div>
<div class="rowl">${av('1°', '#6a7b96')}<div><b>Primer turno disponible</b><em>Con cualquier profesional</em></div></div>
<div class="ph-slots" style="grid-template-columns:repeat(4,1fr)"><i>09:00</i><i>09:30</i><i style="background:#1f4fbe;color:#fff;border-color:#1f4fbe">10:30</i><i>11:15</i></div>
</div>`;

export const ficha = () => `<div class="card sc pad" aria-hidden="true">
<span class="h6">Historia clínica · Lucía Giménez</span>
<div class="rowl" style="padding-top:0">${JP}<div><b>Primera consulta</b><em>Lic. Julia Paredes · 19 nov</em></div><span class="tag pending">Solo vos</span></div>
<div class="rowl">${MS}<div><b>Sesión de osteopatía</b><em>Lic. Martín Sosa · 12 nov</em></div><span class="tag confirmed">Compartida con vos</span></div>
<div class="doc"><div class="doc-p"><div class="doc-m"><span class="cm" style="width:16px;height:16px;border-radius:5px;font-size:7px">CA</span>Consultorio Almagro</div><u style="width:92%"></u><u style="width:78%"></u><u style="width:86%"></u><u style="width:40%"></u></div><div class="fmts"><i>PDF</i><i>WORD</i></div></div>
</div>`;

export const plan = () => `<div class="card sc pad" aria-hidden="true">
<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><div><span class="h6">Plan de tratamiento</span><b style="display:block;font-size:14px;letter-spacing:-.02em;margin-top:2px">Rehabilitación de rodilla</b></div><span class="tag confirmed">Kine · 4/10</span></div>
<div class="dots"><i class="d"></i><i class="d"></i><i class="d"></i><i class="d"></i><i class="n"></i><i></i><i></i><i></i><i></i><i></i></div>
<div class="exs">
<div class="ex"><svg viewBox="0 0 40 44"><circle cx="20" cy="6" r="4"/><path d="M20 10v14M20 14l-9 6M20 14l9 6M20 24l-7 16M20 24l7 16"/></svg>Sentadilla asistida</div>
<div class="ex"><svg viewBox="0 0 40 44"><circle cx="8" cy="20" r="4"/><path d="M12 22h16M28 22l8 10M28 22l6-12M16 22l-2 12"/></svg>Puente de glúteos</div>
<div class="ex"><svg viewBox="0 0 40 44"><circle cx="18" cy="6" r="4"/><path d="M18 10v16M18 14l10 4M18 26l-6 14M18 26l12 2 2 12"/></svg>Elevación de pierna</div>
</div>
<div class="lk">${LINK}Compartido por link con Lucía</div>
</div>`;

export const cobrosOnline = () => `<div class="card sc pad" aria-hidden="true">
<span class="h6">Cobros online</span>
<div class="rowl" style="padding-top:0"><div><b>Seña · Lucía Giménez</b><em>Primera consulta · jue 19, 10:30</em></div><span class="amt">$ 6.000</span><span class="tag paid">✓ Pagado MP</span></div>
<div class="rowl"><div><b>Turno completo · Bruno Ledesma</b><em>Osteopatía · jue 19, 12:00</em></div><span class="amt">$ 22.000</span><span class="tag paid">✓ Pagado MP</span></div>
<div class="rowl"><div><b>Cargo por ausencia · Iván Peralta</b><em>No vino al turno del jue 19, 08:30</em></div><span class="amt">$ 9.000</span><span class="tag due">Por cobrar</span></div>
<div class="lk" style="font-family:var(--font);font-weight:600;color:var(--navy-700)">La plata entra a la cuenta de Mercado Pago del consultorio.</div>
</div>`;

export const reportes = () => `<div class="card sc pad" aria-hidden="true">
<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><div><span class="h6">Ingresos · últimos 6 meses</span><b style="display:block;font-family:var(--mono);font-weight:500;font-size:22px;letter-spacing:-.05em;margin-top:2px">$ 6.180.000</b></div><span class="xls">Descargar Excel</span></div>
<div class="bars"><i style="--h:48;--k:0"></i><i style="--h:56;--k:1"></i><i style="--h:52;--k:2"></i><i style="--h:71;--k:3"></i><i style="--h:82;--k:4"></i><i style="--h:96;--k:5"></i></div>
<div class="bars-x"><span>JUN</span><span>JUL</span><span>AGO</span><span>SEP</span><span>OCT</span><span>NOV</span></div>
</div>`;

export const portal = () => `<div class="pt sc" aria-hidden="true">
<div class="ph-bar"><span class="cm">CA</span>Consultorio Almagro</div>
<div class="pt-hi">Hola, Lucía</div>
<div class="pt-next"><small>Tu próximo turno</small><b>Jueves 19 de noviembre, 10:30</b><span>Primera consulta · Lic. Julia Paredes</span><div><i>Cambiar día y horario</i><i>Ver turno</i></div></div>
<div class="pt-q"><i>Sacar turno</i><i>Mis turnos</i><i>Documentos</i><i>Pagos</i></div>
</div>`;

export const miAgenda = () => `<div class="strip card sc" aria-hidden="true">
<div class="top">${JP}<b>Mi agenda</b><span class="when">Jue 19 nov</span></div>
<ul>
<li style="--svc:#1f4fbe"><time>09:30</time><div><b>Nicolás Herrera</b><em>Sesión de kinesiología · 5 de 10</em></div><span class="tag done">✓ Hecho</span></li>
<li style="--svc:#8ecc30"><time>10:30</time><div><b>Lucía Giménez</b><em>Primera consulta</em></div><span class="tag insala">En sala 3'</span></li>
<li style="--svc:#5e92cc"><time>11:15</time><div><b>Olga Ibáñez</b><em>Terapia manual</em></div><span class="tag confirmed">Confirmado</span></li>
<li style="--svc:#1f4fbe"><time>12:00</time><div><b>Ramiro Quiroga</b><em>Sesión de kinesiología · 2 de 8</em></div><span class="tag pending">Pendiente</span></li>
</ul></div>`;

/** Importar pacientes: la planilla, el mapeo de columnas y el resumen antes de confirmar. */
export const planilla = () => `<div class="xl card sc" aria-hidden="true">
<div class="xl-h">pacientes-2026.xlsx<i>214 filas</i></div>
<table>
<tr><th>APELLIDO Y NOMBRE</th><th>DOC</th><th>TEL</th><th>OS</th></tr>
<tr><td>GIMENEZ LUCIA</td><td>31.204.118</td><td>11 5555-0142</td><td>OSDE 210</td></tr>
<tr><td>Herrera, Nicolás</td><td>28904771</td><td>1155550187</td><td>Swiss Medical</td></tr>
<tr><td>ibañez olga</td><td class="bad"></td><td>011 5555 0119</td><td>PAMI</td></tr>
<tr><td>Quiroga Ramiro</td><td>35.118.902</td><td class="bad">s/d</td><td>particular</td></tr>
<tr><td>RUIZ VALENTINA</td><td>40.771.356</td><td>11 5555-0163</td><td>Galeno</td></tr>
</table></div>`;
const ARR = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 7h9M8 3.5 11.5 7 8 10.5"/></svg>';
export const importar = () => `<div class="card sc pad" aria-hidden="true">
<span class="h6">Importar pacientes · Revisá antes de confirmar</span>
<div class="imp-map">
<div style="--at:.2"><span>APELLIDO Y NOMBRE</span>${ARR}<b>Apellido · Nombre</b></div>
<div style="--at:.27"><span>DOC</span>${ARR}<b>DNI</b></div>
<div style="--at:.34"><span>TEL</span>${ARR}<b>Teléfono</b></div>
<div style="--at:.41"><span>OS</span>${ARR}<b>Obra social</b></div>
</div>
<div class="rowl" style="--at:.52">${av('LG', '#1f4fbe')}<div><b>Giménez, Lucía</b><em>DNI 31.204.118 · OSDE 210</em></div><span class="tag done">Nuevo</span></div>
<div class="rowl" style="--at:.6">${av('OI', '#5e92cc')}<div><b>Ibáñez, Olga</b><em>PAMI</em></div><span class="tag hold">Falta DNI</span></div>
<div class="rowl" style="--at:.68">${av('NH', '#3d7010')}<div><b>Herrera, Nicolás</b><em>DNI 28.904.771 · Swiss Medical</em></div><span class="tag pending">Ya importado</span></div>
<div class="imp-sum" style="--at:.8"><span class="tag done">198 nuevos</span><span class="tag hold">11 para revisar</span><span class="tag pending">5 ya importados</span></div>
</div>`;

/** Kinesiología: los ejercicios como los ve el paciente (link corto público) y una sesión del plan. */
export const ejercicios = () => `<div class="card sc pad" aria-hidden="true">
<div class="lk">${LINK}consultorio-online.com/e/7KQ2M</div>
<div><span class="h6">Consultorio Almagro · Lic. Julia Paredes</span><b style="display:block;font-size:14px;letter-spacing:-.02em;margin-top:2px">Tus ejercicios, Lucía</b></div>
<div class="exs">
<div class="ex"><svg viewBox="0 0 40 44"><circle cx="20" cy="6" r="4"/><path d="M20 10v14M20 14l-9 6M20 14l9 6M20 24l-7 16M20 24l7 16"/></svg>Sentadilla asistida</div>
<div class="ex"><svg viewBox="0 0 40 44"><circle cx="8" cy="20" r="4"/><path d="M12 22h16M28 22l8 10M28 22l6-12M16 22l-2 12"/></svg>Puente de glúteos</div>
<div class="ex"><svg viewBox="0 0 40 44"><circle cx="18" cy="6" r="4"/><path d="M18 10v16M18 14l10 4M18 26l-6 14M18 26l12 2 2 12"/></svg>Elevación de pierna</div>
</div>
<div class="rowl" style="padding-top:0"><div><b>Sentadilla asistida</b><em>3 series de 12 · todos los días</em></div><span class="tag pending">3 fotos</span></div>
</div>`;
export const sesion = () => `<div class="card sc pad" aria-hidden="true">
<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><div><span class="h6">Sesión 5 de 10 · Jue 19 nov</span><b style="display:block;font-size:14px;letter-spacing:-.02em;margin-top:2px">Rehabilitación de rodilla</b></div><span class="tag done">✓ Hecho</span></div>
<div class="rowl" style="padding-top:0"><div><b>Movilización de rótula</b><em>Terapia manual</em></div><span class="tag confirmed">Maniobra</span></div>
<div class="rowl"><div><b>Masaje transverso profundo</b><em>Terapia manual</em></div><span class="tag confirmed">Maniobra</span></div>
<div class="rowl"><div><b>Sentadilla asistida</b><em>3 series de 12</em></div><span class="tag pending">Ejercicio</span></div>
<div class="rowl"><div><b>Puente de glúteos</b><em>3 series de 10</em></div><span class="tag pending">Ejercicio</span></div>
</div>`;

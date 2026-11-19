// LAB-4 · Piezas compartidas por las tres páginas: <head>, defs, encabezado, pie, precios y preguntas.
import { LOGO } from './scenes.mjs';

export const ARR = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 8h11M9 3.5 13.5 8 9 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
export const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const fin = '<i class="fin"></i>';
/** Titular por renglones (suben por máscara). El último renglón de cada frase lleva el punto lima. */
export const lines = (arr) => arr.map((l, i) => `<span class="ln" style="--i:${i}"><span>${l}</span></span>`).join(' ');
export const cta = (label, href = '#', cls = '') => `<a class="btn ${cls}" href="${href}">${label} <i>${ARR}</i></a>`;

export const head = (title, css, extra = '') => `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Onest:wght@300..900&display=swap" rel="stylesheet">
<script>document.documentElement.dataset.motion = "";</script>
<style>
${css}
${extra}
</style>
</head>`;

export const defs = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<linearGradient id="co-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f4fbe"/><stop offset="1" stop-color="#5e92cc"/></linearGradient>
</defs></svg>`;

/** nav: [[label, href, current?]]. `tone`: 'claro' cuando la página abre sobre fondo claro. */
export const header = (nav, { tone = '', home = '#top' } = {}) => `
<header class="hd${tone ? ' on-' + tone : ''}">
  <div class="hd-in">
    <a class="logo" href="${home}" aria-label="Consultorio Online, inicio">${LOGO('neg')}<span><b>Consultorio</b> <em>Online</em></span></a>
    <nav class="hd-nav" aria-label="Principal">${nav.map(([l, h, c]) => `<a href="${h}"${c ? ' aria-current="page"' : ''}>${l}</a>`).join('')}<span class="sep" aria-hidden="true"></span><a href="#">Ingresar</a></nav>
    <a class="btn sm plain" href="#cierre"><span class="full">Probá 14 días gratis</span><span class="short">Probar gratis</span></a>
    <button class="hd-menu" type="button" aria-expanded="false" aria-controls="menu" aria-label="Menú"><i></i><i></i></button>
  </div>
</header>
<nav class="menu" id="menu" aria-label="Menú">
  ${nav.map(([l, h]) => `<a href="${h}">${l}</a>`).join('')}<a href="#">Ingresar</a>
  ${cta('Probá 14 días gratis', '#cierre')}
</nav>`;

export const footer = (L = {}) => `
<footer class="ft">
  <div class="w">
  <div class="ft-top">
    <div class="ft-brand">
      <a class="logo" href="#top" aria-label="Consultorio Online">${LOGO()}<span><b>Consultorio</b> <em>Online</em></span></a>
      <p>Software de gestión para consultorios de salud. Agenda, turnos online, historia clínica, cobros y caja.</p>
      <p class="small">Soporte de lunes a viernes, de 8 a 17.</p>
    </div>
    <div><h4>Producto</h4><ul><li><a href="${L.func || '#'}">Funcionalidades</a></li><li><a href="${L.precios || '#'}">Precios</a></li><li><a href="${L.seg || '#'}">Seguridad</a></li><li><a href="${L.cons || '#'}">Consultorios</a></li></ul></div>
    <div><h4>Para tu consultorio</h4><ul><li><a href="${L.kine || '#'}">Kinesiología y osteopatía</a></li><li><a href="${L.gen || '#'}">Clínica general</a></li><li><a href="${L.sitio || '#'}">Sitio web</a></li></ul></div>
    <div><h4>Ayuda</h4><ul><li><a href="#">Centro de ayuda</a></li><li><a href="#">Contacto</a></li><li><a href="#">Ingresar</a></li></ul></div>
    <div><h4>Legales</h4><ul><li><a href="#">Términos y condiciones</a></li><li><a href="#">Política de privacidad</a></li><li><a href="#">Botón de arrepentimiento</a></li><li><a href="#">Botón de baja de servicio</a></li></ul></div>
  </div>
  <div class="ft-legal"><span>© 2026 Consultorio Online · <span class="todo">razón social, domicilio y CUIT</span></span><span>www.consultorio-online.com</span></div>
  </div>
  <p class="ley">Para más información o limitaciones aplicables consulte en www.consultorio-online.com/condiciones</p>
</footer>`;

/* ── Precios: una sola fuente para la home y /precios ─────────────────────── */
const fmt = (n) => '$&nbsp;' + new Intl.NumberFormat('es-AR').format(n);
export const PLANS = [
  { id: 'individual', name: 'Individual', users: '1 usuario', pp: 1, who: 'Para atender solo: agenda, turnos online, historia clínica, cobros y reportes.', mes: 29900, eq: 26910, anio: 322920, sitio: 'aparte' },
  { id: 'consultorio', name: 'Consultorio', users: 'Hasta 5 usuarios', pp: 5, who: 'Para un equipo. Suma la agenda compartida y las salas del consultorio.', mes: 79900, eq: 71910, anio: 862920, sitio: 'bonificado' },
  { id: 'clinica', name: 'Clínica', users: 'Hasta 10 usuarios', pp: 10, who: 'Suma la sala de espera con llamado y la pantalla de TV.', mes: 139900, eq: 125910, anio: 1510920, sitio: 'bonificado' },
];
const dots = (k) => '<i></i>'.repeat(k);
export const priceRows = () => `
  <ul class="rows pr-rows">
    ${PLANS.map((p) => `<li class="row hov pr-row" data-rv style="--i:${PLANS.indexOf(p)}">
      <div class="pr-hn"><h3>${p.name}</h3><span class="pp" aria-hidden="true">${dots(p.pp)}</span></div>
      <p class="pr-who"><b>${p.users}</b>${p.who}</p>
      <div class="pr-price">
        <span class="pr-n m-anio">${fmt(p.eq)}</span><span class="pr-n m-mes">${fmt(p.mes)}</span>
        <span class="pr-per">por mes</span>
        <span class="pr-sub m-anio">Pagando el año: ${fmt(p.anio)} en un pago</span>
        <span class="pr-sub m-anio">Precio regular: ${fmt(p.mes)} por mes</span>
        <span class="pr-sub m-mes">Se paga mes a mes</span>
        <span class="pr-sub m-mes">Pagando el año: ${fmt(p.eq)} por mes</span>
        ${p.sitio === 'bonificado'
          ? '<span class="pr-gift m-anio">+ Sitio web bonificado</span><span class="pr-gift off m-mes">Sitio web: $&nbsp;149.000 por única vez</span>'
          : '<span class="pr-gift off">Sitio web: $&nbsp;149.000 por única vez</span>'}
      </div>
    </li>`).join('')}
    <li class="row hov pr-row" data-rv style="--i:3">
      <div class="pr-hn"><h3>Libre</h3><span class="pp more" aria-hidden="true">${dots(10)}</span></div>
      <p class="pr-who"><b>A medida</b>¿Son más de diez o necesitan otra cosa? Armamos el plan con ustedes.</p>
      <div class="pr-price"><span class="pr-n txt">A medida</span><a class="tlink" href="#" style="margin-top:6px">Escribinos</a></div>
    </li>
  </ul>`;
export const priceCtl = () => `
    <div class="pr-ctl" data-rv="fade">
      <label class="sw"><input type="checkbox" role="switch" data-bill><span class="sw-t" aria-hidden="true"></span>Pagar mensual</label>
      <p><span class="m-anio">Pagando el año tenés 10&nbsp;% de descuento.</span><span class="m-mes">Precios de lista, mes a mes.</span><br>14 días gratis en todos los planes, sin tarjeta.</p>
    </div>`;
export const priceLegal = () => `
  <div class="pr-legal">
    <p>Precios finales en pesos argentinos. <span class="todo">confirmar con el contador si corresponde mostrar también el precio sin impuestos nacionales (Res. 4/2025)</span></p>
    <p class="m-anio">Oferta lanzamiento: el Sitio va bonificado pagando el año al empezar, en Consultorio y Clínica, y se mantiene mientras la suscripción esté paga. Vigencia: <span class="todo">del [fecha de inicio] al [fecha de fin]</span>.</p>
  </div>`;

export const faq = (items, open = 0) => `<div class="rows faq">${items.map(([q, a], i) => `
  <details class="row"${i === open ? ' open' : ''}><summary>${q}<i>${PLUS}</i></summary><p>${a}</p></details>`).join('')}</div>`;

/** Isla común (lo que iría a producción): encabezado, menú y aparición al entrar. Sin matchMedia. */
export const ISLAND = `
(() => {
  const d = document, $ = (s, c = d) => c.querySelector(s), $$ = (s, c = d) => [...c.querySelectorAll(s)];
  const hd = $(".hd"), mb = $(".hd-menu"), menu = $("#menu");
  if (hd) { const onTop = () => hd.classList.toggle("stuck", scrollY > 40); addEventListener("scroll", onTop, { passive: true }); onTop(); }
  if (mb) {
    const set = (o) => { menu.classList.toggle("open", o); mb.setAttribute("aria-expanded", o); };
    mb.addEventListener("click", () => set(!menu.classList.contains("open")));
    menu.addEventListener("click", (e) => e.target.closest("a") && set(false));
  }
  // La primera pantalla entra al cargar, sin esperar al observador (su estado oculto está desplazado).
  requestAnimationFrame(() => $$("[data-now] [data-rv],[data-now] .rise").forEach((e) => e.classList.add("in")));
  const els = $$("[data-rv],[data-play],.rise,.fx-a1:not([data-manual])");
  if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in", "play")); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in", "play"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -12% 0px", threshold: 0.12 });
  els.forEach((e) => io.observe(e));
})();`;

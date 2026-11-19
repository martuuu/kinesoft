/* BIL-0 · helpers comunes. Las cuentas imitan lib/saas-billing-logic.ts: centavos enteros, proporcional
   half-up `floor((2·c·d + p) / (2·p))`, días civiles con el fin del período EXCLUSIVO (el 4 siguiente). */
"use strict";
const HOY = "2026-11-19"; // fecha fija del prototipo: todas las pantallas cuentan desde acá
const PLANES = {
  INDIVIDUAL: { label: "Individual", mes: 2990000, users: 1 },
  CONSULTORIO: { label: "Consultorio", mes: 7990000, users: 5 },
  CLINICA: { label: "Clínica", mes: 13990000, users: 10 },
  LIBRE: { label: "Libre", mes: null, users: null },
};
const ORDEN = ["INDIVIDUAL", "CONSULTORIO", "CLINICA", "LIBRE"];
const SITIO = 14900000;
/* Regla de precios (contrato, ver NOTAS.md «Cómo se muestran los precios»): el año es lista·12 con 10 % menos y el
   «equivale a … por mes» es el año / 12; los dos en centavos enteros con redondeo half-up. Lo que se COBRA es siempre
   el año entero: el equivalente solo se muestra. */
const anual = (mesC) => halfUp(mesC * 12, 9, 10);
const eqMes = (mesC) => halfUp(anual(mesC), 1, 12);
const ahorroAnual = (mesC) => mesC * 12 - anual(mesC);

const _ARS = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 });
const _ARSC = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Igual que formatARS: sin decimales si el monto es entero. */
function fmt(c) { if (c == null) return ""; return (c % 100 !== 0 ? _ARSC : _ARS).format(c / 100); }

function parseKey(k) { const [y, m, d] = k.split("-").map(Number); return { y, m, d }; }
function key(y, m, d) { const t = new Date(Date.UTC(y, m - 1, d)); return t.toISOString().slice(0, 10); }
function addDays(k, n) { const { y, m, d } = parseKey(k); return key(y, m, d + n); }
function addMonths(k, n) { const { y, m, d } = parseKey(k); return key(y, m + n, d); }
function diffDays(a, b) { const A = parseKey(a), B = parseKey(b); return Math.round((Date.UTC(B.y, B.m - 1, B.d) - Date.UTC(A.y, A.m - 1, A.d)) / 864e5); }
function dm(k) { const { m, d } = parseKey(k); return `${d}/${m}`; }
function dmy(k) { const { y, m, d } = parseKey(k); return `${d}/${m}/${y}`; }
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
function largo(k) { const { y, m, d } = parseKey(k); return `${d} de ${MESES[m - 1]}${y !== 2026 ? " de " + y : ""}`; }
function halfUp(c, d, p) { return Math.floor((2 * c * d + p) / (2 * p)); }
/** Próximo día 4 estrictamente después de `k` (o el mismo si cae 4 y `incl`). */
function next4(k, incl) { const { y, m, d } = parseKey(k); if (d < 4 || (incl && d === 4)) return key(y, m, 4); return key(y, m + 1, 4); }
/** Período mensual que contiene `k`: [inicio, fin) anclado al 4. */
function periodOf(k) { const end = next4(k, false); return { start: addMonths(end, -1), end }; }
/** Proporcional desde `from` (incluido) hasta `end` (excluido) sobre el período [start, end). */
function prorate(diffC, from, start, end) { const p = diffDays(start, end); const d = Math.min(p, diffDays(from, end)); return { cents: d > 0 && diffC > 0 ? halfUp(diffC, d, p) : 0, days: d, periodDays: p }; }

const ICON = {
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.8v.3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 018 0v2.5"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/>',
  bank: '<path d="M3 10l9-5 9 5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 016.5 5H18v4"/><rect x="4" y="7.5" width="16.5" height="11.5" rx="2.5"/><path d="M16 13.2h1.5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0013.5 4h-7A2.5 2.5 0 004 6.5v7A2.5 2.5 0 006.5 16H8"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  users: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0113 0"/><path d="M16 5.2a3.5 3.5 0 010 6.6M18 14.2a6.5 6.5 0 013.5 5.8"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.8 2.6 15.2 0 18M12 3c-2.6 2.8-2.6 15.2 0 18"/>',
  down: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  bell: '<path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 004 0"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 5v6h-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 014.8.9c0 1.7-2.4 2.1-2.4 3.6M12 17v.3"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8 20h8M12 16.5V20"/>',
};
function ic(name, cls) { return `<svg class="ic ${cls || ""}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name] || ""}</svg>`; }
function hydrateIcons(root) { (root || document).querySelectorAll("[data-ic]").forEach((el) => { el.outerHTML = ic(el.dataset.ic, el.className); }); }

/** Grupo segmentado: botones con data-v; devuelve el valor al cambiar. */
function initSeg(el, onChange) {
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    el.querySelectorAll("button[data-v]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    onChange(b.dataset.v);
  });
}
function setSeg(el, v) { el.querySelectorAll("button[data-v]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.v === v))); }

let _toastT;
function toast(msg) {
  let t = document.getElementById("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("on");
  clearTimeout(_toastT); _toastT = setTimeout(() => t.classList.remove("on"), 2200);
}
async function copyText(text, label) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand("copy"); } catch (e2) { ok = false; } ta.remove();
  }
  toast(ok ? `Copiado: ${label}` : "No pudimos copiar. Seleccioná el texto y copialo a mano.");
}
/* Ciclo del Sitio bonificado: se tiene mientras la suscripción esté paga. `hasta` = último día con el Sitio (fecha
   civil); `motivo` = "baja" | "impaga". Se usa igual en Plan y uso, Facturación y Avisos. */
function sitioCicloHTML(hasta, motivo) {
  const desde = addDays(hasta, 1);
  const why = motivo === "impaga" ? "si la renovación sigue sin pagar" : "porque cancelaste la suscripción";
  return `<div class="sciclo">
    <div><span class="sc-k">${ic("cal")}Hasta cuándo</span><p>Tu Sitio sigue publicado <b>hasta el ${dmy(hasta)}</b>. Desde el ${dmy(desde)}, ${why}, tu página vuelve al Base: logo y acceso al turnero.</p></div>
    <div><span class="sc-k">${ic("check")}Qué se conserva</span><p>Todo queda guardado, no se borra nada: textos, fotos, servicios, profesionales, el estilo elegido y la configuración. La dirección de tu página sigue siendo la misma.</p></div>
    <div><span class="sc-k">${ic("refresh")}Cómo recuperarlo</span><p>Si volvés a pagar el año en Consultorio o Clínica, vuelve tal como estaba. Si no, lo podés comprar aparte por ${fmt(SITIO)} y lo tenés también pagando mensual.</p></div>
  </div>`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
/** Lee ?x=… de la URL (para abrir una pantalla en un estado desde otra). */
function qp(name) { try { return new URLSearchParams(location.search).get(name); } catch (e) { return null; } }

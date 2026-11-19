/* Índice de ejemplo (AYU-0). En AYU-1 sale de lib/ayuda/ como JSON estático, pedido al enfocar el buscador. */
const ROLES = {
  tit: { n: "Titular", long: "Titular y co-titular", i: "T", d: "Configurás el consultorio, el equipo y la suscripción." },
  pro: { n: "Profesional", long: "Profesional", i: "P", d: "Atendés: tu agenda, tus pacientes y su historia clínica." },
  sec: { n: "Secretaría", long: "Secretaría", i: "S", d: "Das turnos, recibís pacientes y cobrás en la caja." },
  fac: { n: "Facturación", long: "Facturación", i: "F", d: "Mirás la agenda, cobrás y llevás la caja y las obras sociales." },
  pac: { n: "Paciente", long: "Paciente", i: "Pa", d: "Tus turnos, tus pagos y tu cuenta del portal." },
};
const STAFF = ["tit", "pro", "sec", "fac"];
const AREAS = [
  { k: "inicio", n: "Primeros pasos y equipo", ic: "users", b: "Entrar, invitar al equipo, horarios y servicios." },
  { k: "agenda", n: "Agenda y recepción", ic: "cal", b: "Turnos, sesiones, bloqueos y sala de espera." },
  { k: "pacientes", n: "Pacientes e historia clínica", ic: "heart", b: "Altas, importar, historia clínica y archivados." },
  { k: "planes", n: "Planes y ejercicios", ic: "plans", b: "Planes de tratamiento y ejercicios compartidos." },
  { k: "cobros", n: "Cobros y caja", ic: "wallet", b: "Caja, copagos, señas y cargos por ausencia." },
  { k: "turnero", n: "Turnero y sitio", ic: "globe", b: "Turnos online, el link y el sitio del consultorio." },
  { k: "portal", n: "Portal del paciente", ic: "device", b: "Invitar pacientes y qué ven ellos." },
  { k: "cuenta", n: "Cuenta y seguridad", ic: "shield", b: "Tu perfil, avisos, dos pasos y exportar." },
];
const A = (id, a, t, r, s, k, x = {}) => ({ id, a, t, r, s, k, ...x });
const ARTS = [
  A("primer-dia", "inicio", "Tu primer día en Consultorio Online", STAFF, "Qué ves al entrar, dónde está cada cosa y cómo pedir ayuda.", "empezar inicio arrancar recorrido", { min: 4 }),
  A("invitar", "inicio", "Invitar a alguien del equipo", ["tit"], "Mandá la invitación desde Usuarios y elegí su rol.", "usuario invitar sumar secretaria profesional equipo alta empleado", { min: 3 }),
  A("roles", "inicio", "Qué puede hacer cada rol", ["tit"], "Titular, Co-titular, Profesional, Secretaría y Facturación, lado a lado.", "permisos rol roles acceso quien ve", { min: 5 }),
  A("horarios", "inicio", "Cargar los días y horarios de un profesional", ["tit", "pro"], "Horarios por sede, vacaciones y días especiales.", "horario atencion dias vacaciones excepcion agenda semana", { min: 4 }),
  A("servicios", "inicio", "Crear un servicio y ponerle precio", ["tit", "pro"], "Duración, precio y qué profesionales lo atienden.", "servicio practica precio duracion arancel", { min: 3 }),
  A("obras", "inicio", "Sumar una obra social y su copago", ["tit", "sec"], "Del catálogo o a mano, y el copago de cada paciente.", "obra social prepaga cobertura copago osde pami", { min: 3 }),
  A("dar-turno", "agenda", "Dar un turno desde la agenda", ["tit", "pro", "sec"], "Profesional, servicio, paciente y horario, en un solo paso.", "turno nuevo dar sacar agendar cita reservar crear", { min: 3, pop: 1, href: "articulo.html" }),
  A("sesiones", "agenda", "Cargar varias sesiones de una vez", ["tit", "pro", "sec"], "Elegí días de la semana y cantidad: la app arma los turnos.", "sesiones varias serie repetir semanal frecuencia", { min: 3 }),
  A("bloquear", "agenda", "Bloquear un horario o tomarte el día", ["tit", "pro", "sec"], "Cerrá una franja o un día entero para que nadie dé turnos ahí.", "bloquear bloqueo cerrar dia libre feriado vacaciones", { min: 2 }),
  A("mover", "agenda", "Cambiar un turno de día u horario", ["tit", "pro", "sec"], "Abrí el turno y elegí el nuevo horario libre.", "mover cambiar reprogramar turno pasar otro dia", { min: 2, pop: 3 }),
  A("sobreturno", "agenda", "Cargar un sobreturno", ["tit", "pro", "sec"], "Cuando el horario ya está ocupado y lo querés igual.", "sobreturno ocupado superpuesto doble", { min: 2 }),
  A("llego", "agenda", "Marcar que el paciente llegó y llamarlo", ["sec", "pro", "tit"], "La sala de espera en tiempo real, para todo el equipo.", "llego sala espera recepcion llamar presente", { min: 3, plan: "Clínica" }),
  A("vistas", "agenda", "Ver la agenda por día, por profesional o por sala", STAFF, "Día, Semana, Mes, Lista y Recepción, y cómo filtrar.", "vista semana mes lista filtro profesional sala", { min: 3 }),
  A("ausente", "agenda", "Marcar un turno como ausente", ["tit", "pro", "sec"], "Qué pasa con el turno y si corresponde un cargo.", "ausente falto no vino falta", { min: 2 }),
  A("alta-paciente", "pacientes", "Dar de alta un paciente", ["tit", "pro", "sec"], "Nombre, DNI, contacto y obra social.", "paciente nuevo alta cargar registrar ficha", { min: 2, pop: 4 }),
  A("importar", "pacientes", "Importar pacientes desde una planilla", ["tit"], "Subí tu Excel o CSV, revisá y confirmá. Se puede deshacer.", "importar excel csv planilla migrar pacientes", { min: 6 }),
  A("hc", "pacientes", "Escribir en la historia clínica", ["pro", "tit"], "Registros, fichas y adjuntos. Quién puede leerlos.", "historia clinica hc evolucion registro ficha nota", { min: 5 }),
  A("compartir-ficha", "pacientes", "Compartir una ficha con el paciente", ["pro"], "Le llega a su portal, en Documentos.", "compartir ficha documento portal enviar", { min: 2 }),
  A("nota", "pacientes", "Nota del consultorio: qué es y quién la ve", ["tit", "pro", "sec"], "Una nota interna del equipo, que no es historia clínica.", "nota interna consultorio aviso equipo", { min: 2 }),
  A("archivar", "pacientes", "Archivar y restaurar", ["tit", "sec", "pro"], "Nada se borra: lo archivado vuelve desde Archivados.", "archivar borrar eliminar restaurar recuperar archivados", { min: 3 }),
  A("plan", "planes", "Armar un plan de tratamiento", ["pro", "tit"], "Sesiones, precio, responsable y seguimiento.", "plan tratamiento sesiones paquete kinesiologia", { min: 5, kine: 1 }),
  A("ejercicios", "planes", "Compartir ejercicios con un paciente", ["pro"], "Elegí de la biblioteca y mandale el link.", "ejercicios rutina compartir biblioteca link", { min: 3, kine: 1 }),
  A("sena-plan", "planes", "Seña y cargo por ausencia de un plan", ["tit", "pro"], "La regla del plan: qué se cobra al empezar y si falta.", "sena plan multa ausencia regla", { min: 4, kine: 1 }),
  A("cobrar-caja", "cobros", "Cobrar un turno en la caja", ["sec", "fac", "tit", "pro"], "Efectivo, transferencia o tarjeta: queda en la caja del día.", "cobrar pagar efectivo transferencia caja pago copago", { min: 2, pop: 2 }),
  A("cobrar-sena", "cobros", "Cobrar una seña con Mercado Pago", ["tit", "pro", "sec"], "Mandá un link de pago y el turno se confirma solo.", "sena senia adelanto link pago mercado pago mp cobrar online", { min: 3, pop: 6, req: "Mercado Pago" }),
  A("cargo-ausencia", "cobros", "Configurar el cargo por ausencia", ["tit"], "Cuánto se cobra si el paciente no viene o cancela tarde.", "cargo ausencia multa falta cancelar tarde", { min: 4 }),
  A("caja-dia", "cobros", "Ver la caja del día y el reparto", ["tit", "fac"], "Lo cobrado por profesional y el porcentaje de cada uno.", "caja dia cierre reparto porcentaje cobrado", { min: 3 }),
  A("copago", "cobros", "Cómo se calcula el copago", ["sec", "fac", "tit"], "Obra social, copago propio, particular o precio del servicio.", "copago obra social particular precio monto", { min: 3 }),
  A("turnero", "turnero", "Prender el turnero online y compartir el link", ["tit"], "Tus pacientes sacan turno solos, las 24 horas.", "turnero online link reservar pacientes web turnos online", { min: 3, pop: 5 }),
  A("sitio", "turnero", "Publicar el sitio web del consultorio", ["tit"], "Tu página con servicios, profesionales y el botón de turnos.", "sitio web pagina publica slug", { min: 4 }),
  A("aparece", "turnero", "Que un profesional aparezca en el turnero", ["tit", "pro"], "Prendé «Aparece en el turnero online» en su agenda.", "aparece turnero profesional visible", { min: 2 }),
  A("invitar-portal", "portal", "Invitar a un paciente al portal", ["tit", "pro", "sec"], "Qué ve el paciente y cómo entra sin contraseña.", "portal paciente invitar acceso app", { min: 3 }),
  A("pac-codigo", "portal", "No me llega el código para entrar", ["pac"], "Spam, Promociones y cómo pedir uno nuevo.", "codigo no llega email mail entrar ingresar spam", { min: 1, pop: 7, href: "paciente.html#p-codigo" }),
  A("pac-cancelar", "portal", "Cancelar o cambiar un turno", ["pac"], "Desde Turnos, dentro del plazo que fija tu consultorio.", "cancelar cambiar turno reprogramar paciente", { min: 2, href: "paciente.html#p-cancelar" }),
  A("pac-pagar", "portal", "Pagar un turno, una seña o un cargo", ["pac"], "Desde Pagos, con el link de Mercado Pago de tu consultorio.", "pagar pago sena cargo mercado pago paciente", { min: 2, href: "paciente.html#p-pagar" }),
  A("pac-instalar", "portal", "Instalar la app en el celular", ["pac"], "Agregá el portal a la pantalla de inicio.", "instalar app celular pantalla inicio iphone android", { min: 2, href: "paciente.html#p-instalar" }),
  A("pac-eliminar", "portal", "Eliminar mi cuenta", ["pac"], "Qué se borra, qué conserva tu consultorio y por qué.", "eliminar borrar cuenta baja datos supresion", { min: 2, href: "paciente.html#p-eliminar" }),
  A("dos-pasos", "cuenta", "Activar la verificación en dos pasos", STAFF, "Con una app de códigos o con un código por email.", "seguridad dos pasos 2fa codigo autenticacion", { min: 3 }),
  A("mi-perfil", "cuenta", "Cambiar tu foto y tu matrícula", STAFF, "En Mi perfil, dentro de Configuración.", "foto perfil matricula firma", { min: 2 }),
  A("avisos", "cuenta", "Recibir avisos en el celular", ["tit", "pro"], "Turno nuevo, cancelado o paciente que llegó.", "avisos notificaciones push celular", { min: 3 }),
  A("exportar", "cuenta", "Exportar los datos del consultorio", ["tit"], "Pedí el archivo y te llega por email.", "exportar datos backup respaldo descargar", { min: 2 }),
  A("soporte", "cuenta", "Escribirle a soporte", STAFF, "Desde Configuración: queda como un mensaje con respuesta.", "soporte ayuda contacto problema error ticket", { min: 1 }),
];
const ICON_OF = { "dar-turno": "cal", mover: "swap", llego: "clock", "cobrar-caja": "wallet", "alta-paciente": "user", bloquear: "lock", sobreturno: "plus", "cobrar-sena": "card", hc: "heart", plan: "plans", ejercicios: "dumbbell", "compartir-ficha": "ext", horarios: "clock", avisos: "device", "caja-dia": "report", copago: "tag", vistas: "grid", "mi-perfil": "user", soporte: "chat", invitar: "users", roles: "shield", turnero: "globe", "cargo-ausencia": "alert", importar: "download", servicios: "tag", exportar: "download", "dos-pasos": "key" };
const AREA = Object.fromEntries(AREAS.map((a) => [a.k, a]));

const ic = (n, c = "") => `<svg class="ic ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const roleChip = (k, off) => `<span class="role r-${k}${off ? " off" : ""}"><i>${ROLES[k].i}</i>${ROLES[k].n}</span>`;
const dots = (rs) => `<span class="dots" aria-label="Para: ${rs.map((r) => ROLES[r].n).join(", ")}">${rs.map((r) => `<i class="r-${r}" style="--c:var(--role-${r})">${ROLES[r].i}</i>`).join("")}</span>`;
const flags = (a) =>
  (a.plan ? `<span class="flag plan">${ic("lock", "sm")}Plan ${a.plan}</span>` : "") +
  (a.req ? `<span class="flag req">Requiere ${a.req}</span>` : "") +
  (a.kine ? `<span class="flag kine">Kinesiología</span>` : "");
const hrefOf = (a) => a.href || `#a-${a.id}`;

function toast(msg) {
  let t = document.querySelector(".toast");
  if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("on");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("on"), 2600);
}
/* En el prototipo solo hay un artículo armado: el resto avisa en vez de navegar. */
document.addEventListener("click", (e) => {
  const a = e.target.closest('a[href^="#a-"]');
  if (!a) return;
  e.preventDefault();
  toast("En el prototipo está armado solo «Dar un turno desde la agenda».");
});

/* Buscador sin dependencias: normaliza tildes, expande sinónimos de la calle y puntúa título > palabras clave > resumen. */
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ñ/g, "n");
const SYN = { cita: "turno", citas: "turno", reserva: "turno", reservar: "turno", sacar: "dar", agendar: "turno", clave: "contrasena", password: "contrasena", plata: "cobrar", pago: "cobrar", pagos: "cobrar", adelanto: "sena", senia: "sena", multa: "cargo", falto: "ausente", borrar: "archivar", app: "instalar", hc: "historia", os: "obra", prepaga: "obra", excel: "importar", secre: "secretaria", mp: "mercado", wsp: "whatsapp", wpp: "whatsapp", notificaciones: "avisos" };
/* Palabras de relleno: «quiero cobrar la plata» busca «cobrar plata». */
const STOP = new Set("quiero queria como hago hacer puedo necesito la el los las un una unos de del mi mis me al en para por que se con lo le su sus es hay donde esta tengo no ya".split(" "));
function search(q, pool = ARTS) {
  const all = norm(q).split(/[^a-z0-9]+/).filter((t) => t.length > 1);
  const kept = all.filter((t) => !STOP.has(t));
  const toks = kept.length ? kept : all;
  if (!toks.length) return [];
  const need = toks.length >= 3 ? toks.length - 1 : toks.length;
  const out = [];
  for (const a of pool) {
    const W = (x) => norm(x).split(/[^a-z0-9]+/);
    const T = W(a.t), K = W(a.k), S = W(a.s + " " + AREA[a.a].n);
    const has = (ws, x) => ws.some((w) => w.startsWith(x));
    let score = 0, ok = true, hits = 0;
    for (const t of toks) {
      const alts = [t, SYN[t]].filter(Boolean);
      let best = 0;
      for (const x of alts) {
        if (has(T, x)) best = Math.max(best, 6);
        else if (has(K, x)) best = Math.max(best, 3);
        else if (has(S, x)) best = Math.max(best, 1);
      }
      if (best) hits++;
      score += best;
    }
    ok = hits >= need;
    if (ok) out.push({ a, score: score + (a.pop ? 1.5 - a.pop * 0.1 : 0) });
  }
  return out.sort((x, y) => y.score - x.score).map((x) => x.a);
}
function hl(text, q) {
  const toks = norm(q).split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP.has(t)).flatMap((t) => [t, SYN[t]].filter(Boolean));
  const n = norm(text); const marks = new Array(text.length).fill(false);
  for (const t of toks) { let i = n.indexOf(t); while (i >= 0) { if (i === 0 || /[^a-z0-9]/.test(n[i - 1])) for (let j = i; j < i + t.length; j++) marks[j] = true; i = n.indexOf(t, i + 1); } }
  let out = "", open = false;
  for (let i = 0; i < text.length; i++) {
    if (marks[i] && !open) { out += "<mark>"; open = true; }
    if (!marks[i] && open) { out += "</mark>"; open = false; }
    out += text[i];
  }
  return out + (open ? "</mark>" : "");
}
function mountSearch(root, opts = {}) {
  const input = root.querySelector("input"), list = root.querySelector(".results");
  const pool = opts.pool || ARTS;
  let sel = -1, items = [];
  const render = () => {
    const q = input.value.trim();
    if (!q) { list.hidden = true; input.setAttribute("aria-expanded", "false"); return; }
    items = search(q, pool).slice(0, opts.max || 7);
    sel = items.length ? 0 : -1;
    list.hidden = false; input.setAttribute("aria-expanded", "true");
    if (!items.length) {
      list.innerHTML = `<div class="noresult"><b>No encontramos «${q.replace(/</g, "&lt;")}»</b>Probá con otra palabra (por ejemplo «turno», «caja» o «código»), o <a href="#contacto">escribinos</a> y lo sumamos al manual.</div>`;
      return;
    }
    list.innerHTML = `<div class="meta"><span>${items.length} ${items.length === 1 ? "artículo" : "artículos"}</span><span class="hide-sm">↑ ↓ para elegir · Enter para abrir</span></div>` +
      items.map((a, i) => `<a class="res" role="option" id="opt-${a.id}" aria-selected="${i === sel}" href="${hrefOf(a)}"><span class="ico">${ic(AREA[a.a].ic)}</span><span class="t">${hl(a.t, q)}</span><span class="go">${ic("arrow")}</span><span class="s"><span>${AREA[a.a].n}</span>${dots(a.r)}${flags(a)}</span></a>`).join("");
    input.setAttribute("aria-activedescendant", items[0] ? "opt-" + items[0].id : "");
  };
  const move = (d) => {
    if (!items.length) return;
    sel = (sel + d + items.length) % items.length;
    list.querySelectorAll(".res").forEach((el, i) => el.setAttribute("aria-selected", i === sel));
    const el = list.querySelectorAll(".res")[sel];
    el && el.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", el ? el.id : "");
  };
  input.addEventListener("input", render);
  input.addEventListener("focus", render);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { const el = list.querySelectorAll(".res")[sel]; if (el) { e.preventDefault(); el.click(); } }
    else if (e.key === "Escape") { input.value = ""; render(); }
  });
  document.addEventListener("click", (e) => { if (!root.contains(e.target)) list.hidden = true; });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") { e.preventDefault(); input.focus(); }
  });
  return { set(q) { input.value = q; input.focus(); render(); } };
}

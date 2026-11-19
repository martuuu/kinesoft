/**
 * [GA · LOAD-K] Script en línea de la barra de navegación (relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md`
 * §4.3, con la enmienda de Martin del 19-nov: **solo la barra que se va llenando**, sin la pastilla que orbitaba a
 * partir de 1 s).
 *
 * Por qué un script en línea y no un client component: la señal la da el CSS sobre `html[data-nav]`, así cuesta 0 kB en
 * los chunks de JS (`/agenda` está en 179,9 de 180, relevamiento §5) y prende ANTES de hidratar. Precedente: el
 * `bootScript` de `app/(app)/layout.tsx` (MB2-TIER); la CSP ya permite `'unsafe-inline'`. Módulo puro: el string se
 * arma acá y `tests/unit/ga-load-k-nav-script.test.ts` lo EJECUTA contra un DOM falso.
 *
 * Qué hace el script:
 * - **Inicio por link:** `click` en `window`, en burbuja. En `window` y no en `document` porque Next 14 hidrata con
 *   `hydrateRoot(document, …)`: el handler de React vive en `document` y un listener nuestro ahí, registrado antes al
 *   parsear, correría primero. Un dirty-guard de captura que hace `stopPropagation`
 *   (`components/seguimiento/use-unsaved-guard.ts`) corta el evento antes de llegar acá: no prende nada. Ignora lo
 *   mismo que ese guard (modificadores, botón ≠ 0, `target` ajeno, `download`, otro origen, la misma URL o solo
 *   `#hash`) más `/api/` (las descargas por `<a href="/api/…">` no cambian de documento: la barra quedaría 20 s) y el
 *   escape `data-nav-ignore`, que llevan los links a las rutas de FUERA de `/api/` que responden `attachment` (los
 *   `.ics` del turno y el PDF del portal); `tests/unit/ga-load-zf3-attachment-links.test.ts` exige que no falte.
 * - **`defaultPrevented` en el clic (LOAD-MNT, hallazgo M4):** un clic con `preventDefault` NO navega el documento…
 *   salvo que lo haya llamado el `<Link>` de Next, que lo llama SIEMPRE (es justamente la navegación SPA). Las dos
 *   cosas se ven igual desde acá, así que el script distingue quién lo llamó: en la fase de CAPTURA (antes que React)
 *   pone en el evento nativo un getter de `which`, y el `<Link>` de Next 14 lo lee en `isModifiedEvent` (dentro de
 *   `linkClicked`, justo antes de su `preventDefault`), que solo corre si NADIE lo había prevenido antes
 *   (`if (e.defaultPrevented) return` en su `onClick`, `next/dist/client/link.js`). Entonces: sin `defaultPrevented` =
 *   navegación del navegador (prende); con `defaultPrevented` y `which` leído = el `<Link>` navegando (prende); con
 *   `defaultPrevented` y sin leer = un `onClick` propio que frenó el link (el `<a>` de «Mi agenda» que cambia de
 *   pestaña, un botón adentro de una fila-link): no prende. Si ese `onClick` navega por su cuenta, lo avisa
 *   `useNavigate` (`__kNav.start`). `[GA-LOAD-MNT6]` lee `link.js` y falla si Next cambia ese orden (con Next 16 esto
 *   se reemplaza por `onNavigate`/`useLinkStatus`, ver «Next 16» en el relevamiento §4.3).
 * - **Un solo indicador a la vista (LOAD-MNT):** si quien inició la navegación muestra su A4, `html[data-nav]` vale
 *   `"own"` en vez de `"loading"`: la barra (que el CSS prende solo con `"loading"`) no aparece y la región viva habla
 *   igual. La A4 la dibuja el CSS SOLO en `.k-btn` y `.k-busy` con `aria-busy="true"` (`NAV_BUSY_SELECTOR`): un
 *   `<button>` o un `<a>` crudo con `aria-busy` no muestra nada (hay ~51 así), y contarlo dejaba la navegación sin
 *   barra ni A4 (revisor de la corrida 4a, M1).
 *   - Con un `<a>` o un `submitter`: si ESE control es `.k-btn`/`.k-busy`, es `own` (si no estaba ocupado lo marca el
 *     script y el CSS le dibuja la A4). Vale también para el `SubmitButton` de un form nativo (el login): su
 *     `watchNativeSubmit` corre DESPUÉS de este listener y lo pintaba recién en el render siguiente, y entre los dos se
 *     veían barra y A4 a la vez (revisor 4a, B1).
 *   - Sin control (`__kNav.start` de `useNavigate`, Enter en un form): se mira si algún control de la página muestra
 *     su A4, al iniciar y otra vez a los 50 ms (`NAV_OWN_CHECK_MS`, antes de los 100 ms en que entra la barra): el
 *     `pending` de `useNavigate` o el «Guardando…» de `useSaveAction` se pintan después de la llamada a `start`.
 *   - **De `own` se vuelve a `loading`** si ya no queda ningún control con su A4 a la vista (el drawer que se cierra
 *     en el `.then(ok)` desmonta el botón mientras la navegación sigue): se re-mira cada `NAV_OWN_RECHECK_MS` mientras
 *     dure `own`, con un `setTimeout` encadenado (un `querySelectorAll` del selector; se corta al apagar). Al revés no:
 *     una barra ya visible no se apaga porque un botón se ocupe después.
 *   `[data-nav]` sin valor (la grilla de la agenda) sigue sirviendo para los dos estados.
 * - **Esqueleto:** con `loading.tsx` la URL cambia en el mismo commit que monta el esqueleto y el script se apaga ahí.
 *   La barra la sigue mostrando el CSS mientras haya un esqueleto (`html:has([data-skeleton]) .k-navprog`,
 *   de TRX-A en `app/globals.css`, con cualquier esqueleto y no solo bajo `.k-route`): el script no lo maneja a propósito, así el fin de la espera es el DOM real.
 * - **Inicio por form nativo:** `submit` en `window` con `!defaultPrevented` (un `<form action={fn}>` de React o un
 *   `onSubmit` con `preventDefault` no navegan el documento). Marca `aria-busy` en el `submitter`.
 * - **Inicio programático:** `window.__kNav.start(href)` (lo llama `useNavigate`, LOAD-NAV). `stop()` apaga.
 * - **Fin:** envuelve `history.pushState/replaceState` y apaga cuando `location.href` cambió respecto del inicio. El
 *   router de Next escribe la URL en el commit: con `loading.tsx` la barra se apaga cuando aparece el esqueleto (que pasa
 *   a ser la señal). Un `replaceState` a la misma URL (el que hace Next en cada commit o una revalidación) no apaga.
 *   `popstate` (atrás/adelante) y `pageshow` (volver con bfcache) también apagan.
 * - **Cancelación:** el evento `k:nav-cancel` en `window` (lo despacha `useConfirm` al cancelar, LOAD-NAV: al abrirse el script todavía no arrancó, porque el handler de React corre antes que el listener de `window`) y un tope de
 *   20 s. La barra entra recién a los 100 ms por CSS (`animation-delay`): un guard que cancela en el mismo tick no
 *   llega a mostrar nada.
 * - **Lector de pantalla:** una región `role="status"` que crea el script (vacía, al primer inicio) y dice «Cargando…»
 *   recién si la espera pasa de 1 s (anunciarlo en cada clic sería ruido). La crea el script y no React a propósito: si
 *   el texto lo pusiera el script en un nodo que React hidrata, un clic antes de hidratar rompería la hidratación.
 *
 * ES5 a propósito (`var`, sin arrow): corre crudo en el navegador, sin pasar por SWC.
 */

/** Atributo de `<html>` que prende la barra (`html[data-nav="loading"] .k-navprog` en `app/globals.css`). */
export const NAV_ATTR = "data-nav";
export const NAV_LOADING = "loading";
/**
 * Valor de `data-nav` cuando el control que inició la navegación ya muestra su A4 (LOAD-MNT, «un solo indicador a la
 * vista»). Ninguna regla de la barra lo nombra: con este valor la barra no aparece sin tocar el CSS.
 */
export const NAV_OWN = "own";
/** Evento de cancelación. Se despacha en `window`: `window.dispatchEvent(new Event("k:nav-cancel"))`. */
export const NAV_CANCEL_EVENT = "k:nav-cancel";
/** Escape por elemento (`<a>` o `<form>`): no prende la barra. */
export const NAV_IGNORE_ATTR = "data-nav-ignore";
/** Id de la región viva que crea el script al primer inicio. */
export const NAV_STATUS_ID = "k-nav-status";
export const NAV_STATUS_TEXT = "Cargando…";
export const NAV_STATUS_DELAY_MS = 1_000;
export const NAV_CAP_MS = 20_000;
/**
 * Controles que PINTAN su A4 (`.k-btn` es un `<button>` o un `<a>`; `.k-busy` es la clase opt-in de los botones con
 * CSS module, LOAD-K): las clases de `NAV_A4_SELECTOR` con `aria-busy="true"`, las mismas reglas `::before` de
 * `app/globals.css`. NO más ancho (`button[aria-busy]` pelado, `a[aria-busy]`): esos no dibujan nada (M1 de la 4a).
 */
export const NAV_A4_SELECTOR = ".k-btn,.k-busy";
export const NAV_BUSY_SELECTOR = '.k-btn[aria-busy="true"],.k-busy[aria-busy="true"]';
/** Segunda mirada a los controles ocupados en un inicio sin control (antes de los 100 ms en que entra la barra). */
export const NAV_OWN_CHECK_MS = 50;
/** Cada cuánto se re-mira, mientras dure `own`, que quede algún control con su A4 a la vista (si no, vuelve la barra). */
export const NAV_OWN_RECHECK_MS = 300;

const j = (v: unknown) => JSON.stringify(v);

export function buildNavProgressScript(): string {
  return [
    "(function(w){if(w.__kNav)return;",
    "var d=w.document,H=d.documentElement,L=w.location,hi=w.history,from=null,el=null,t=0,s=0,o=0,nx=false;",
    `var A=${j(NAV_ATTR)},ID=${j(NAV_STATUS_ID)},IGN=${j(NAV_IGNORE_ATTR)},OWN=${j(NAV_OWN)},BUSY=${j(NAV_BUSY_SELECTOR)},A4=${j(NAV_A4_SELECTOR)};`,
    "function base(u){return String(u).split('#')[0]}",
    // Región viva: se crea vacía (siempre antes que su texto) y al final del body, fuera del árbol de React.
    "function say(x){var r=d.getElementById(ID);if(!r&&d.body){r=d.createElement('span');r.id=ID;r.className='k-navprog-status';",
    "r.setAttribute('role','status');r.setAttribute('aria-live','polite');d.body.appendChild(r)}if(r)r.textContent=x}",
    "function stop(){clearTimeout(t);clearTimeout(s);clearTimeout(o);t=s=o=0;if(from===null)return;from=null;H.removeAttribute(A);",
    "if(el){el.removeAttribute('aria-busy');el=null}say('')}",
    // `busy` = el control ya está ocupado (lo puso React: el script no se lo saca). `paints` = es un control que dibuja la
    // A4 (`.k-btn`/`.k-busy`). `any` = algún control de la página con su A4 A LA VISTA (con caja: uno dentro de algo
    // oculto no cuenta); incluye el que marcó el script, que también la muestra.
    "function busy(n){return!!(n&&n.getAttribute&&n.getAttribute('aria-busy')==='true')}",
    "function paints(n){return!!(n&&n.matches&&n.matches(A4))}",
    "function any(){var l=d.querySelectorAll?d.querySelectorAll(BUSY):[],i;for(i=0;i<l.length;i++)",
    "if(!l[i].getClientRects||l[i].getClientRects().length)return true;return false}",
    // Mientras dure `own`: si ya no queda ninguna A4 a la vista, vuelve la barra (y no se re-mira más).
    "function watch(){o=setTimeout(function(){o=0;if(from===null||H.getAttribute(A)!==OWN)return;",
    `if(any())watch();else H.setAttribute(A,'loading')},${NAV_OWN_RECHECK_MS})}`,
    // href null = form nativo (destino desconocido); con href, la misma URL (o solo el #hash) no es navegación.
    "function start(href,node){if(href!==null){var u;try{u=new URL(href,L.href)}catch(x){return false}",
    "if(base(u.href)===base(L.href))return false}stop();from=L.href;var own=node?paints(node):any();",
    "H.setAttribute(A,own?OWN:'loading');say('');if(node&&!busy(node)&&node.setAttribute){node.setAttribute('aria-busy','true');el=node}",
    "if(own)watch();else if(!node)o=setTimeout(function(){o=0;if(from!==null&&any()){H.setAttribute(A,OWN);watch()}},",
    `${NAV_OWN_CHECK_MS});`,
    `t=setTimeout(stop,${NAV_CAP_MS});s=setTimeout(function(){if(from!==null)say(${j(NAV_STATUS_TEXT)})},${NAV_STATUS_DELAY_MS});return true}`,
    "function chk(){if(from!==null&&L.href!==from)stop()}",
    "['pushState','replaceState'].forEach(function(k){var f=hi[k];if(typeof f!=='function')return;",
    "hi[k]=function(){var r=f.apply(this,arguments);chk();return r}});",
    // Captura (antes que React): ¿el `<Link>` de Next llega a `linkClicked`? Lo delata la lectura de `which`.
    "w.addEventListener('click',function(e){nx=false;try{var v=e.which;",
    "Object.defineProperty(e,'which',{configurable:true,get:function(){nx=true;return v}})}catch(x){}},true);",
    "w.addEventListener('click',function(e){if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;",
    "if(e.defaultPrevented&&!nx)return;",
    "var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;var tg=a.getAttribute('target');",
    "if(tg&&tg!=='_self'||a.hasAttribute('download')||a.hasAttribute(IGN))return;var u;",
    "try{u=new URL(a.getAttribute('href'),L.href)}catch(x){return}",
    "if(u.origin!==L.origin||u.pathname.indexOf('/api/')===0)return;start(u.href,a)});",
    "w.addEventListener('submit',function(e){if(e.defaultPrevented)return;var f=e.target;if(!f||!f.getAttribute)return;",
    "var tg=f.getAttribute('target');if(tg&&tg!=='_self'||(f.getAttribute('method')||'').toLowerCase()==='dialog'",
    "||f.hasAttribute(IGN))return;start(null,e.submitter||null)});",
    "w.addEventListener('popstate',stop);w.addEventListener('pageshow',stop);",
    `w.addEventListener(${j(NAV_CANCEL_EVENT)},stop);`,
    "w.__kNav={start:function(h){return h==null?false:start(String(h),null)},stop:stop}})(window);",
  ].join("");
}

/** El string que va al `<script>` de `NavProgress`. Constante: se arma una vez por proceso. */
export const NAV_PROGRESS_SCRIPT = buildNavProgressScript();

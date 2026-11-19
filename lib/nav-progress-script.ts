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
 *   (`components/seguimiento/use-unsaved-guard.ts`) corta el evento antes de llegar acá: no prende nada. NO mira
 *   `defaultPrevented` en el clic: el `<Link>` de Next siempre lo llama (es justamente la navegación SPA). Ignora lo
 *   mismo que ese guard (modificadores, botón ≠ 0, `target` ajeno, `download`, otro origen, la misma URL o solo
 *   `#hash`) más `/api/` (las descargas por `<a href="/api/…">` no cambian de documento: la barra quedaría 20 s) y el
 *   escape `data-nav-ignore`, que llevan los links a las rutas de FUERA de `/api/` que responden `attachment` (los
 *   `.ics` del turno y el PDF del portal); `tests/unit/ga-load-zf3-attachment-links.test.ts` exige que no falte.
 * - **Inicio por form nativo:** `submit` en `window` con `!defaultPrevented` (un `<form action={fn}>` de React o un
 *   `onSubmit` con `preventDefault` no navegan el documento). Marca `aria-busy` en el `submitter`.
 * - **Inicio programático:** `window.__kNav.start(href)` (lo llama `useNavigate`, LOAD-NAV). `stop()` apaga.
 * - **Fin:** envuelve `history.pushState/replaceState` y apaga cuando `location.href` cambió respecto del inicio. El
 *   router de Next escribe la URL en el commit: con `loading.tsx` la barra se apaga cuando aparece el esqueleto (que pasa
 *   a ser la señal). Un `replaceState` a la misma URL (el que hace Next en cada commit o una revalidación) no apaga.
 *   `popstate` (atrás/adelante) y `pageshow` (volver con bfcache) también apagan.
 * - **Cancelación:** el evento `k:nav-cancel` en `window` (lo despacha `useConfirm` al abrirse, LOAD-NAV) y un tope de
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
/** Evento de cancelación. Se despacha en `window`: `window.dispatchEvent(new Event("k:nav-cancel"))`. */
export const NAV_CANCEL_EVENT = "k:nav-cancel";
/** Escape por elemento (`<a>` o `<form>`): no prende la barra. */
export const NAV_IGNORE_ATTR = "data-nav-ignore";
/** Id de la región viva que crea el script al primer inicio. */
export const NAV_STATUS_ID = "k-nav-status";
export const NAV_STATUS_TEXT = "Cargando…";
export const NAV_STATUS_DELAY_MS = 1_000;
export const NAV_CAP_MS = 20_000;

const j = (v: unknown) => JSON.stringify(v);

export function buildNavProgressScript(): string {
  return [
    "(function(w){if(w.__kNav)return;",
    "var d=w.document,H=d.documentElement,L=w.location,hi=w.history,from=null,el=null,t=0,s=0;",
    `var A=${j(NAV_ATTR)},ID=${j(NAV_STATUS_ID)},IGN=${j(NAV_IGNORE_ATTR)};`,
    "function base(u){return String(u).split('#')[0]}",
    // Región viva: se crea vacía (siempre antes que su texto) y al final del body, fuera del árbol de React.
    "function say(x){var r=d.getElementById(ID);if(!r&&d.body){r=d.createElement('span');r.id=ID;r.className='k-navprog-status';",
    "r.setAttribute('role','status');r.setAttribute('aria-live','polite');d.body.appendChild(r)}if(r)r.textContent=x}",
    "function stop(){clearTimeout(t);clearTimeout(s);t=s=0;if(from===null)return;from=null;H.removeAttribute(A);",
    "if(el){el.removeAttribute('aria-busy');el=null}say('')}",
    // href null = form nativo (destino desconocido); con href, la misma URL (o solo el #hash) no es navegación.
    "function start(href,node){if(href!==null){var u;try{u=new URL(href,L.href)}catch(x){return false}",
    "if(base(u.href)===base(L.href))return false}stop();from=L.href;H.setAttribute(A,'loading');say('');",
    "if(node&&node.getAttribute&&node.getAttribute('aria-busy')!=='true'){node.setAttribute('aria-busy','true');el=node}",
    `t=setTimeout(stop,${NAV_CAP_MS});s=setTimeout(function(){if(from!==null)say(${j(NAV_STATUS_TEXT)})},${NAV_STATUS_DELAY_MS});return true}`,
    "function chk(){if(from!==null&&L.href!==from)stop()}",
    "['pushState','replaceState'].forEach(function(k){var o=hi[k];if(typeof o!=='function')return;",
    "hi[k]=function(){var r=o.apply(this,arguments);chk();return r}});",
    "w.addEventListener('click',function(e){if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;",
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

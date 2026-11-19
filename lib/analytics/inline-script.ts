/**
 * [GA · GA4-K] Script en línea de GA4 con consentimiento (plan «GA» §5.8). Módulo puro: arma el string que monta
 * `components/analytics/ga-mount.tsx` y que `tests/unit/ga-ga4-k.test.ts` EJECUTA contra un DOM falso.
 *
 * Por qué un script en línea y no un client component (mismo porqué que `lib/nav-progress-script.ts`): 0 kB en los
 * chunks de React, corre antes de hidratar y la delegación por atributos `data-ga-*` mide los CTA de páginas de
 * servidor sin sumar JS por componente. La CSP la amplía GA4-0 (variante por ruta en `next.config.mjs`).
 *
 * El riesgo que cierra (§5.8): la app tiene un solo documento y la navegación es blanda, así que un gtag cargado en la
 * landing sigue vivo cuando el usuario entra a `/pacientes/<id>`. Barreras de este script:
 * 1. **Lista blanca dentro del script** (`ga4Routes()` embebida), evaluada en cada `pushState`/`replaceState`/
 *    `popstate`: fuera de ella `window['ga-disable-<ID>'] = true` (gtag lo mira en cada envío), no sale ningún evento y
 *    el banner se esconde. Al volver a una ruta permitida se rehabilita solo si hay consentimiento.
 * 2. **`send_page_view: false`** y `page_view` manual con el camino saneado: origen + pathname, sin hash ni consulta,
 *    salvo `utm_source|medium|campaign|term|content|id` con valores que son un token seguro (`GA_UTM_VALUE_RE`: un
 *    `utm_content` con un email o con un nombre con espacios se descarta). El `page_location` saneado se fija con `config`/`set` y viaja en cada evento:
 *    así ni los eventos automáticos de gtag ven la URL cruda. El `page_referrer` es el `page_location` anterior (ya
 *    saneado) o, en la primera vista, SOLO el origen del `document.referrer` (si se llega con navegación dura desde
 *    `/pacientes/<id>`, el referrer trae ese camino).
 * 3. **Parámetros por lista cerrada** (`GA_EVENT_SPEC` de `lib/analytics/events.ts`, serializada acá): evento o
 *    parámetro fuera de la tabla no se envía; valor que no cumple su regla (enum, token, entero) se descarta.
 *
 * Consentimiento (modo básico de Consent Mode, §5.8): la decisión vive en la cookie propia `ks_consent`
 * (`granted` | `denied`, primera parte, necesaria, sin datos personales, 180 días). Sin decisión o con `denied` NO se
 * crea `dataLayer`, NO se inyecta `gtag/js` y no se escribe ninguna cookie (tampoco `ks_consent`: se escribe recién al
 * tocar «Aceptar» o «Rechazar»). Con `granted`, en una ruta permitida: `consent default` (analytics concedido, ads
 * negados), `config` con `send_page_view: false`, sin Google Signals ni personalización de anuncios, y el `<script>` de
 * `googletagmanager.com` se inyecta recién con la página cargada (`load`), así no compite con la carga de la landing
 * («carga diferida»). Rechazar después de aceptar: `consent update` negado, `ga-disable` y se borran las cookies `_ga*`
 * del host y sus dominios padre.
 *
 * Banner: lo renderiza `GaMount` con `hidden`; el script lo muestra si no hay decisión y la ruta está en la lista blanca
 * (o si alguien tocó un `data-ga-consent="open"`). Lo busca por id en cada cambio de ruta (React lo desmonta al salir
 * del layout que lo monta) y otra vez en el tick siguiente (en una navegación blanda la URL cambia antes de que el
 * layout nuevo esté en el DOM).
 *
 * Delegación (listeners en `window`, como la barra de navegación):
 * - `click` en `[data-ga-event]` (o un hijo) → ese evento con los `data-ga-<param>` de su tabla; `[data-ga-consent]`
 *   → `accept` | `reject` | `open`;
 * - `submit` de un `form[data-ga-submit]` (`sign_up_submit`, `generate_lead`) → se manda al enviar, antes de la
 *   respuesta del servidor: idéntico exista o no la cuenta;
 * - `toggle` de `<details data-ga-faq="<id>">` al abrirse → `faq_open` (en captura: `toggle` no burbujea);
 * - `scroll` (pasivo, con freno de `GA_SCROLL_THROTTLE_MS`) → `scroll_depth` 25/50/75/90 una vez por vista, solo en
 *   los `page_type` de `GA_SCROLL_PAGE_TYPES` (home y precios);
 * - `window.__kGa.track(evento, params)` para islas cliente (`lib/analytics/track.ts`); no acepta `page_view` ni
 *   `scroll_depth`, que son del script.
 *
 * Convivencia con la barra de navegación (`lib/nav-progress-script.ts`): las dos envuelven `history.pushState` /
 * `replaceState` guardando la función que encuentran y llamándola primero, así se encadenan en cualquier orden. El
 * router de Next 14 parchea `history` en un efecto DESPUÉS de hidratar y guarda lo que encuentra (estos envoltorios):
 * la cadena sigue entera. Un error de este script nunca corta la navegación (`try` alrededor de `route`).
 *
 * Idempotente (`window.__kGa`): dos montajes (la home y el layout de marketing) no duplican listeners ni envoltorios.
 * ES5 a propósito (`var`, sin arrow): corre crudo en el navegador, sin pasar por SWC. Sin `</` en el texto (cerraría
 * el `<script>`): los datos embebidos escapan `<` como `\u003c`.
 */
import { ga4Routes } from "@/lib/marketing/routes";
import {
  GA_CONSENT_ATTR,
  GA_EVENT_ATTR,
  GA_EVENT_SPEC,
  GA_FAQ_ATTR,
  GA_SCRIPT_ONLY_EVENTS,
  GA_SCROLL_MARKS,
  GA_SCROLL_PAGE_TYPES,
  GA_SUBMIT_ATTR,
  GA_TOKEN_RE,
  type GaRule,
} from "@/lib/analytics/events";

/** Cookie propia de la decisión (necesaria, primera parte, sin datos personales). */
export const GA_CONSENT_COOKIE = "ks_consent";
export const GA_CONSENT_GRANTED = "granted";
export const GA_CONSENT_DENIED = "denied";
/** 180 días: se vuelve a preguntar dos veces por año como mucho. */
export const GA_CONSENT_MAX_AGE_S = 180 * 24 * 60 * 60;
/** Id del banner que renderiza `GaMount` (con `hidden`). */
export const GA_BANNER_ID = "ks-consent";
export const GA_GTAG_URL = "https://www.googletagmanager.com/gtag/js";
export const GA_SCROLL_THROTTLE_MS = 250;

/** Id de medición de GA4 (`G-XXXXXXX`). Se valida porque va adentro de un `<script>` y de una URL. */
export const GA_ID_RE = /^G-[A-Z0-9]{4,20}$/;
export function isGaMeasurementId(v: unknown): v is string {
  return typeof v === "string" && GA_ID_RE.test(v);
}

/**
 * Valor de un `utm_*` que se conserva en el `page_location` ([GA-4B-ZF-6b], revisor de la 4b): token corto de
 * caracteres seguros. Antes era `[\w.~ -]{1,100}`, que dejaba pasar un nombre y apellido con espacios
 * (`utm_content=Ana Pérez`); el `@` era lo único que frenaba un email. Un valor que no matchea se descarta entero.
 */
export const GA_UTM_VALUE_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** Propiedad de `window` que apaga gtag para ese id (gtag la mira en cada envío). */
export const gaDisableKey = (id: string) => `ga-disable-${id}`;

/** Lista blanca embebida: `[path, subtree ? 1 : 0, pageType]`, derivada de `ga4Routes()` (única fuente). */
export function gaWhitelist(): [string, 0 | 1, string][] {
  return ga4Routes().map((r) => [r.path, r.subtree ? 1 : 0, r.pageType]);
}

/** Regla compacta para el script: enum → `{e}`, token → `{t}`, entero en rango → `{i}`, número de lista → `{n}`. */
function compactRule(r: GaRule): Record<string, unknown> {
  switch (r.kind) {
    case "enum":
      return { e: r.values };
    case "token":
      return { t: 1 };
    case "int":
      return { i: [r.min, r.max] };
    case "num":
      return { n: r.values };
  }
}

function compactSpec(): Record<string, Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const [ev, params] of Object.entries(GA_EVENT_SPEC)) {
    out[ev] = {};
    for (const [k, r] of Object.entries(params as Record<string, GaRule>)) out[ev][k] = compactRule(r);
  }
  return out;
}

/** JSON seguro dentro de un `<script>`: `<` escapado (nunca aparece `</script>` ni `<!--`). */
const j = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

/**
 * Arma el script para un id de medición. Tira con un id inválido (el montaje valida antes y no renderiza nada).
 */
export function buildGaScript(id: string): string {
  if (!isGaMeasurementId(id)) throw new Error("[analytics] id de GA4 inválido");
  const data = [
    `ID=${j(id)}`,
    `GT=${j(`${GA_GTAG_URL}?id=${encodeURIComponent(id)}`)}`,
    `R=${j(gaWhitelist())}`,
    `S=${j(compactSpec())}`,
    `SO=${j(GA_SCRIPT_ONLY_EVENTS)}`,
    `SC=${j(GA_SCROLL_PAGE_TYPES)}`,
    `MK=${j(GA_SCROLL_MARKS)}`,
    `CK=${j(GA_CONSENT_COOKIE)}`,
    `MA=${GA_CONSENT_MAX_AGE_S}`,
    `BN=${j(GA_BANNER_ID)}`,
    `TH=${GA_SCROLL_THROTTLE_MS}`,
    `EA=${j(GA_EVENT_ATTR)}`,
    `SA=${j(GA_SUBMIT_ATTR)}`,
    `FA=${j(GA_FAQ_ATTR)}`,
    `CA=${j(GA_CONSENT_ATTR)}`,
    `TK=new RegExp(${j(GA_TOKEN_RE.source)})`,
  ].join(",");
  const GR = j(GA_CONSENT_GRANTED);
  const DN = j(GA_CONSENT_DENIED);
  return [
    "(function(w){if(w.__kGa)return;",
    `var d=w.document,L=w.location,hi=w.history,${data},DIS='ga-disable-'+ID,HO=Object.prototype.hasOwnProperty,`,
    `UT=/^utm_(source|medium|campaign|term|content|id)$/,UV=new RegExp(${j(GA_UTM_VALUE_RE.source)}),`,
    "ok=false,pt=null,cur=null,ref=null,dref='',ld=false,inj=false,rdy=d.readyState==='complete',op=false,lp=null,hit={},tm=0,c=rd();",
    // ── cookies ──
    "function sec(){return String(L.href).indexOf('https:')===0}",
    String.raw`function rd(){var a=String(d.cookie||'').split(';'),i,p;for(i=0;i<a.length;i++){p=a[i].replace(/^\s+/,'');`,
    `if(p.indexOf(CK+'=')===0){p=p.slice(CK.length+1);return p===${GR}||p===${DN}?p:null}}return null}`,
    "function wr(v){d.cookie=CK+'='+v+'; Max-Age='+MA+'; Path=/; SameSite=Lax'+(sec()?'; Secure':'')}",
    // Borra `_ga`, `_ga_<id>` (y los `_gid`/`_gat` viejos) del host y de cada dominio padre (gtag usa `auto`).
    "function wipe(){var a=String(d.cookie||'').split(';'),h=[],ds=[''],i,k,n;try{h=new URL(L.href).hostname.split('.')}catch(x){}",
    "for(k=0;k<h.length-1;k++)ds.push('.'+h.slice(k).join('.'));",
    String.raw`for(i=0;i<a.length;i++){n=a[i].replace(/^\s+/,'').split('=')[0];if(!/^_g(a|id|at)(_|$)/.test(n))continue;`,
    "for(k=0;k<ds.length;k++)d.cookie=n+'=; Max-Age=0; Path=/'+(ds[k]?'; Domain='+ds[k]:'')}}",
    // ── estado ──
    `function off(){return!ok||c!==${GR}}`,
    "function G(){w.dataLayer.push(arguments)}",
    "function show(){var b=d.getElementById?d.getElementById(BN):null;if(!b)return;",
    "if(ok&&c===null||op)b.removeAttribute('hidden');else b.setAttribute('hidden','')}",
    // Ruta actual contra la lista blanca: exacta gana; si no, el subárbol más largo.
    String.raw`function info(){var u,p,i,r,b=null;try{u=new URL(L.href)}catch(x){return null}p=u.pathname;if(p.length>1)p=p.replace(/\/+$/,'');`,
    "for(i=0;i<R.length;i++){r=R[i];if(p===r[0]){b=r;break}if(r[1]&&p.indexOf(r[0]+'/')===0&&(!b||r[0].length>b[0].length))b=r}",
    "return{u:u,p:p,t:b?b[2]:null}}",
    // `page_location` saneado: origen + camino, sin hash; de la consulta solo `utm_*` con valores seguros.
    "function loc(x){var q=[],s={};try{x.u.searchParams.forEach(function(v,k){if(UT.test(k)&&!s[k]&&UV.test(v)){s[k]=1;",
    "q.push(k+'='+encodeURIComponent(v))}})}catch(e){}return x.u.origin+x.p+(q.length?'?'+q.join('&'):'')}",
    "function rf(){var r=String(d.referrer||''),u;if(!r)return'';try{u=new URL(r)}catch(x){return''}",
    "return u.origin&&u.origin!=='null'?u.origin+'/':''}",
    // ── parámetros: lista cerrada ──
    String.raw`function val(r,v){if(v===undefined||v===null)return undefined;if(r.e){v=String(v);return r.e.indexOf(v)>=0?v:undefined}`,
    "if(r.t){v=String(v);return TK.test(v)?v:undefined}",
    String.raw`var n=typeof v==='number'?v:/^\d{1,6}$/.test(String(v))?parseInt(String(v),10):NaN;if(n!==n||Math.floor(n)!==n)return undefined;`,
    "if(r.n)return r.n.indexOf(n)>=0?n:undefined;if(r.i)return n<r.i[0]?undefined:n>r.i[1]?r.i[1]:n;return undefined}",
    "function clean(n,raw){if(!HO.call(S,n))return null;var sp=S[n],o={},k,v;raw=raw&&typeof raw==='object'?raw:{};",
    "for(k in sp)if(HO.call(sp,k)){v=val(sp[k],raw[k]);if(v!==undefined)o[k]=v}return o}",
    "function attrs(el,n){var o={},k,v;if(!HO.call(S,n))return o;for(k in S[n])if(HO.call(S[n],k)){",
    "v=el.getAttribute('data-ga-'+k.replace(/_/g,'-'));if(v!==null)o[k]=v}return o}",
    "function send(n,raw){if(off()||!ld)return false;var p=clean(n,raw);if(!p)return false;p.page_location=cur;",
    "G('event',n,p);return true}",
    // ── carga (solo con consentimiento y en una ruta permitida) ──
    "function boot(){if(ld)return;ld=true;w.dataLayer=w.dataLayer||[];",
    "G('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'granted'});",
    "G('js',new Date());G('config',ID,{send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false,",
    "page_location:cur,cookie_flags:sec()?'SameSite=Lax;Secure':'SameSite=Lax'})}",
    "function inject(){if(inj||off()||!ld||!rdy)return;inj=true;var s=d.createElement('script');s.async=true;s.src=GT;",
    "(d.head||d.body).appendChild(s)}",
    // ── cada cambio de historial ──
    // `op` (banner abierto a mano con `data-ga-consent="open"`) vale para la página donde se tocó: al cambiar de CAMINO
    // se limpia ([GA-4B-ZF-6c]). Antes seguía prendido y el banner reaparecía en la página siguiente aunque la ruta
    // estuviera fuera de la lista blanca. Solo el camino: el `replaceState` de cada commit de Next no lo cierra.
    "function route(){var x=info();if(!x)return;if(x.p!==lp){lp=x.p;op=false}ok=!!x.t;pt=x.t;w[DIS]=off();show();setTimeout(show,0);",
    "if(!ok){cur=null;return}var l=loc(x);if(l===cur)return;ref=cur;cur=l;hit={};",
    `if(c!==${GR})return;boot();inject();`,
    "var r=ref||dref,p=clean('page_view',{page_type:pt}),st={page_location:cur};p.page_location=cur;",
    "if(r){p.page_referrer=r;st.page_referrer=r}G('set',st);G('event','page_view',p);",
    "var sl=x.p.split('/').pop();if(pt==='modulo')send('feature_view',{feature:sl,location:'pagina'});",
    "else if(pt==='segmento')send('segment_view',{segment:sl,location:'pagina'})}",
    `function grant(){c=${GR};wr(c);op=false;if(ld)G('consent','update',{analytics_storage:'granted'});cur=null;route()}`,
    `function deny(){c=${DN};wr(c);op=false;if(ld)G('consent','update',{analytics_storage:'denied'});w[DIS]=true;wipe();show()}`,
    // ── scroll ──
    "function sc(){return!off()&&ld&&SC.indexOf(pt)>=0}",
    "function depth(){if(!sc())return;var H=d.documentElement,B=d.body,h=Math.max(H&&H.scrollHeight||0,B&&B.scrollHeight||0),",
    "y=(w.scrollY||w.pageYOffset||0)+(w.innerHeight||0),i,m;if(!h)return;for(i=0;i<MK.length;i++){m=MK[i];",
    "if(y*100>=m*h&&!hit[m]){hit[m]=1;send('scroll_depth',{percent:m,page_type:pt})}}}",
    // ── historial: se encadena con lo que haya (la barra de navegación, el router) ──
    "['pushState','replaceState'].forEach(function(k){var f=hi&&hi[k];if(typeof f!=='function')return;",
    "hi[k]=function(){var r=f.apply(this,arguments);try{route()}catch(x){}return r}});",
    "w.addEventListener('popstate',function(){route()});w.addEventListener('pageshow',function(){route()});",
    "w.addEventListener('load',function(){rdy=true;inject()});",
    // ── delegación ──
    "w.addEventListener('click',function(e){var t=e&&e.target,b,v,el,n;if(!t||!t.closest)return;",
    "b=t.closest('['+CA+']');if(b){v=b.getAttribute(CA);if(v==='accept')grant();else if(v==='reject')deny();",
    "else if(v==='open'){op=true;show()}return}",
    "el=t.closest('['+EA+']');if(!el)return;n=el.getAttribute(EA);if(n&&SO.indexOf(n)<0)send(n,attrs(el,n))});",
    "w.addEventListener('submit',function(e){var f=e&&e.target,n;if(!f||!f.getAttribute)return;n=f.getAttribute(SA);",
    "if(n&&SO.indexOf(n)<0)send(n,attrs(f,n))});",
    "w.addEventListener('toggle',function(e){var t=e&&e.target,q;if(!t||!t.getAttribute||!t.open)return;q=t.getAttribute(FA);",
    "if(q===null)return;send('faq_open',{question:q,location:t.getAttribute('data-ga-location')})},true);",
    "w.addEventListener('scroll',function(){if(tm||!sc())return;tm=setTimeout(function(){tm=0;depth()},TH)},{passive:true});",
    "w.__kGa={track:function(n,p){n=String(n);return SO.indexOf(n)<0?send(n,p):false},consent:function(){return c},",
    "open:function(){op=true;show()}};",
    "dref=rf();route()})(window);",
  ].join("");
}

// MKT-2 · Kit de video: el CSS de las composiciones, el reloj (`seek`) y las piezas que comparten los diez videos.
//
// Por qué HTML y no Remotion: las escenas de producto, los patrones y las animaciones del logo YA existen en HTML/CSS/SVG
// (LAB-4 y `logo-motion/`). Acá se reusan tal cual (se importan, no se copian) y se les pone un reloj: todas las
// animaciones CSS quedan en pausa y `seek(ms)` las lleva a mano al instante pedido. Así un cuadro depende solo de `ms`:
// dos renders dan lo mismo y `render.mjs` puede capturar cuadro por cuadro sin grabar en tiempo real.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pat } from '../../prototipos/lab-4-sistema/_fuente/patterns.mjs';
import * as S from '../../prototipos/lab-4-sistema/_fuente/scenes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LM = path.join(here, '../../logo-motion');

// El kit de LAB-4 esconde el movimiento detrás de `prefers-reduced-motion`. Un video no es interfaz: se tiene que poder
// ver (y renderizar) igual en una máquina con «reducir movimiento» activado, así que acá esas compuertas se abren.
export const KIT = fs.readFileSync(path.join(here, '../../prototipos/lab-4-sistema/_fuente/kit.css'), 'utf8')
  .replaceAll('@media (prefers-reduced-motion:no-preference)', '@media all')
  .replaceAll('@media (prefers-reduced-motion:reduce)', '@media not all');

export const FPS = 30;
export const fin = '<i class="fin"></i>';
const r2 = (v) => Math.round(v * 100) / 100;
const r4 = (v) => Math.round(v * 10000) / 10000;

// ── Animaciones oficiales del logo, incrustadas ──────────────────────────────
// Cada SVG de `logo-motion/` trae su propio <style> con clases cortas (.lock, .field, .r1…) que chocan entre A5 y A6 y
// con el kit de escenas (`.lock` es la pantalla bloqueada). Al incrustarlo se le pone un prefijo a todo: selectores,
// @keyframes e ids. Los tiempos y las curvas no se tocan.
export function motion(file, pfx, web) {
  let s = fs.readFileSync(path.join(LM, file), 'utf8');
  let css = s.match(/<style><!\[CDATA\[([\s\S]*?)\]\]><\/style>/)[1];
  let body = s.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<title>[\s\S]*?<\/title>/, '').trim();
  for (const [, id] of [...body.matchAll(/ id="([^"]+)"/g)]) body = body.replaceAll(` id="${id}"`, ` id="${pfx}-${id}"`).replaceAll(`url(#${id})`, `url(#${pfx}-${id})`);
  body = body.replaceAll('class="lock"', 'class="vlock"').replace(/<svg [^>]*viewBox="([^"]+)"[^>]*>/, (m, vb) => `<svg class="v-mo ${pfx}" viewBox="${vb}" aria-hidden="true" focusable="false">`);
  if (web) body = body.replace(/(<text class="url"[^>]*>)[^<]*(<\/text>)/, `$1${web}$2`);
  css = css.replace('@media (prefers-reduced-motion:no-preference){', '').replace(/\}\s*$/, '').replaceAll('.lock', '.vlock').replace(/@property[^{]+\{[^}]*\}/g, '');
  const KF = /@keyframes [\w-]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g;
  const kfs = css.match(KF) || [], names = kfs.map((k) => k.match(/@keyframes ([\w-]+)/)[1]);
  const ren = (t) => names.reduce((a, n) => a.replace(new RegExp(`(^|[\\s,:])${n}(?=[\\s,;}]|$)`, 'g'), `$1${pfx}-${n}`), t);
  const rules = css.replace(KF, '').replace(/([^{}]+)\{([^{}]*)\}/g, (m, sel, decl) => `${sel.trim().split(',').map((x) => `.${pfx} ${x.trim()}`).join(',')}{${decl.replace(/animation:[^;]*/g, ren)}}`);
  return { svg: body, css: kfs.map((k) => k.replace(/@keyframes ([\w-]+)/, `@keyframes ${pfx}-$1`)).join('\n') + '\n' + rules.trim() };
}

// ── CSS de las composiciones ─────────────────────────────────────────────────
// Todas las clases propias empiezan con `v-` para no pisar las del kit (que tiene .top, .row, .pp, .lock…).
// Zonas seguras (investigacion-redes.md §1.2): 9:16 → texto entre x 60 y 960, y 250 y 1470. 4:5 → x 94 a 986, y 60 a 1290.
export const CSS = `
@property --fs{syntax:"<number>";inherits:true;initial-value:1}
@property --ir{syntax:"<number>";inherits:true;initial-value:0}
@property --n{syntax:"<integer>";inherits:true;initial-value:30}
html,body{height:100%;margin:0;overflow:hidden;background:#04070d}
#fit{position:fixed;left:0;top:0;transform-origin:0 0}
.v-st{position:relative;overflow:hidden;isolation:isolate;background:#0f1e33;color:#fff;font-family:var(--font);font-size:32px;line-height:1.4;font-weight:450;letter-spacing:-.01em;text-align:left}
.f916{width:1080px;height:1920px;--sx:60px;--sr:120px;--sy:250px;--sb:450px;--lh:520px}
.f45{width:1080px;height:1350px;--sx:94px;--sr:94px;--sy:84px;--sb:78px;--lh:112px}
.off{display:none!important}
.v-shot,.v-ov{position:absolute;inset:0;overflow:hidden}
.v-ov{z-index:5}
.v-mo{position:absolute;inset:0;width:100%;height:100%}
.v-safe{position:absolute;left:var(--sx);right:var(--sr);top:var(--sy);bottom:var(--sb);display:flex;flex-direction:column;z-index:1}
.has-ley .v-safe{bottom:calc(var(--lh) + 30px)}
/* Guías de zona segura (botón del prototipo, o ?safe=1). No salen en el render. */
.v-guide{position:absolute;left:var(--sx);right:var(--sr);top:var(--sy);bottom:var(--sb);border:3px dashed #ff3d8b;z-index:20;pointer-events:none;display:none}
.f916 .v-guide::before{content:"";position:absolute;left:-60px;right:-120px;top:0;bottom:-110px;border-bottom:3px solid rgba(255,61,139,.6)}
.show-safe .v-guide{display:block}

/* Fondo de la grilla B · «Ondas sobre Navy»: navy con un resplandor sky detrás del foco y dos aros finos alrededor del punto. */
.v-gb{background:linear-gradient(172deg,#14263f 0%,#0f1e33 46%)}
.v-glow{position:absolute;inset:0;background:radial-gradient(circle var(--gr,900px) at var(--gx) var(--gy),rgba(31,79,190,.52),rgba(31,79,190,.16) 55%,transparent)}
.v-rings{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.v-st .velo::before{inset:-70px -90px;opacity:.86;background:radial-gradient(closest-side,var(--velo,var(--p-bgat)) 42%,transparent)}

/* Marca arriba a la izquierda (dentro de la zona segura). */
.v-brand{display:flex;align-items:center;justify-content:space-between;min-height:58px;margin-bottom:54px;flex:none}
.v-st .logo{font-size:33px;gap:16px;color:var(--ink);--logo-2:var(--sky-300)}
.v-st .logo .lg{--m:var(--ms,56px)}
.t-app .logo,.t-claro .logo{--logo-2:var(--sky-700)}
.v-wm{display:inline-block;animation:v-wm .7s var(--e-salida) .95s both}
@keyframes v-wm{from{opacity:0;clip-path:inset(0 100% 0 0);transform:translateX(-18px)}to{opacity:1;clip-path:inset(0 -4% 0 0);transform:none}}

/* Texto en pantalla: hace de subtítulo. Renglones cortados a mano (un render no puede depender de dónde corta el navegador). */
.v-cap{font-size:92px;font-weight:800;letter-spacing:-.055em;line-height:.97;color:var(--ink);flex:none}
/* Tamaños con prefijo: el kit ya usa .xl (la planilla) y .m. */
.v-cap.v-m{font-size:80px}.v-cap.v-s{font-size:66px;line-height:1}.v-cap.v-xl{font-size:112px;line-height:.94}
.v-ln{display:block;overflow:hidden;white-space:nowrap;padding:.08em .1em .17em .06em;margin:-.08em -.1em -.17em -.06em}
.v-ln>span{display:inline-block;animation:v-ln .7s var(--e-salida) calc(var(--d,0)*1s) both}
@keyframes v-ln{from{transform:translateY(120%)}to{transform:none}}
.v-ln .fin{animation:v-fin .5s var(--e-resorte) calc(var(--d,0)*1s + .42s) both}
@keyframes v-fin{from{transform:scale(0)}to{transform:none}}
/* Dos textos en el mismo plano: el primero sale por arriba en --x y el segundo entra. */
.v-cap2{display:grid;flex:none}.v-cap2>.v-cap{grid-area:1/1}
.v-x .v-ln>span{animation:v-ln .7s var(--e-salida) calc(var(--d,0)*1s) both,v-lnx .3s var(--e-calma) calc(var(--x)*1s) forwards}
@keyframes v-lnx{to{transform:translateY(-120%)}}
.v-k{font-family:var(--mono);font-size:26px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);display:flex;align-items:center;gap:14px;margin-bottom:26px;flex:none}
.v-k::before{content:"";width:13px;height:13px;border-radius:50%;background:var(--fin);flex:none}
.v-sub{font-size:42px;line-height:1.24;letter-spacing:-.02em;color:var(--ink2);margin-top:28px;flex:none}
.v-sub b{color:var(--ink);font-weight:700}
.v-fine{font-size:30px;line-height:1.3;color:var(--ink3);margin-top:20px}
.v-chip{align-self:flex-start;background:var(--lime-300);color:var(--navy-900);font-size:38px;font-weight:800;letter-spacing:-.02em;line-height:1.1;padding:15px 34px 16px;border-radius:99px;margin-bottom:36px;flex:none}
.v-cta{align-self:flex-start;display:inline-flex;align-items:center;gap:22px;background:var(--lime-300);color:var(--navy-900);font-size:40px;font-weight:800;letter-spacing:-.025em;padding:13px 15px 13px 40px;border-radius:99px;white-space:nowrap}
.v-cta i{width:72px;height:72px;border-radius:50%;background:var(--navy-900);color:var(--lime-300);display:grid;place-items:center;font-style:normal;font-size:34px}
.v-bio{font-family:var(--mono);font-size:26px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);margin-top:26px}
.v-end{margin-top:auto;flex:none;display:flex;flex-direction:column;align-items:flex-start}
.v-st .todo{font-size:.8em;padding:.08em .4em;border-width:3px;border-radius:12px;vertical-align:.04em;white-space:nowrap}

/* Entradas genéricas: --d es el segundo del plano en que arrancan. */
.v-up{animation:v-up .65s var(--e-salida) calc(var(--d,0)*1s) both}
@keyframes v-up{from{opacity:0;transform:translateY(46px)}to{opacity:1;transform:none}}
.v-pop{animation:v-pop .5s var(--e-resorte) calc(var(--d,0)*1s) both}
@keyframes v-pop{from{opacity:0;transform:scale(.6)}35%{opacity:1}to{opacity:1;transform:none}}
.v-fade{animation:v-fade .4s linear calc(var(--d,0)*1s) both}
@keyframes v-fade{from{opacity:0}to{opacity:1}}
.v-tap{animation:v-tap .42s var(--e-calma) calc(var(--d,0)*1s)}
@keyframes v-tap{0%{scale:1}38%{scale:.93}100%{scale:1}}

/* Escenas de producto: las de LAB-4 a escala de video (zoom), más el marco de celular. */
.v-grow{flex:1;min-height:0;display:flex;justify-content:center;align-items:flex-start;margin-top:52px}
/* Tarjetas (no celulares): centradas en el alto que queda, para que el plano no quede cargado arriba y vacío abajo. */
.v-grow.mid{align-items:center;padding-bottom:40px}
.v-z{zoom:var(--zm,2.7);flex:none}
.v-rise{animation:v-rise .7s var(--e-salida) calc(var(--d,0)*1s) both}
@keyframes v-rise{from{opacity:0;transform:translateY(26px)}to{opacity:1;transform:none}}
.v-cel{width:250px;border-radius:40px;background:#0b1626;padding:8px;box-shadow:0 30px 70px rgba(6,14,40,.36),inset 0 0 0 1px rgba(255,255,255,.16)}
.v-cel-s{border-radius:32px;background:linear-gradient(165deg,#d9e6f5,#f2f6fc 46%);overflow:hidden;height:560px;position:relative;padding:34px 9px 12px;display:flex;flex-direction:column;gap:9px}
.v-cel-s::before{content:"";position:absolute;left:50%;top:10px;width:64px;height:15px;border-radius:9px;background:#0b1626;translate:-50% 0;z-index:3}
.v-cel-s.dark{background:linear-gradient(160deg,#0f3781,#0f1e33 70%);color:#fff;padding:52px 12px 16px;gap:14px}
.v-cel-s .card{box-shadow:0 1px 2px rgba(15,30,51,.05),0 10px 26px rgba(15,30,51,.1)}
.v-cel-s .pt{padding:2px 2px 0;background:none}
.v-cel-s .cb{width:auto}
.v-hot{position:relative;border-radius:9px}
.v-hot::after{content:"";position:absolute;inset:-3px -5px;border-radius:9px;box-shadow:0 0 0 calc(var(--t)*2.5px) rgba(142,204,48,.9);background:rgba(200,245,100,calc(var(--t)*.16));pointer-events:none}
.v-nodot .k-acc,.v-nodot .ping{display:none}
.v-ring{box-shadow:0 0 0 calc(var(--t)*3px) rgba(142,204,48,.85)}
.v-type u.sq{transform-origin:0 50%;transform:scaleX(var(--t))}
.v-auto .ph-screen{height:auto}
.v-tapcta .ph-cta{animation:v-tap .42s var(--e-calma) calc(var(--tap)*1s)}
.v-stag .pt>*{animation:v-up .6s var(--e-salida) calc(var(--d,0)*1s + var(--j,0)*.5s) both}
.v-stag .pt>:nth-child(3){--j:1}.v-stag .pt>:nth-child(4){--j:2}
.v-new{opacity:var(--t);transform:translateY(calc((1 - var(--t))*-10px))}
/* «Datos ficticios»: en las piezas quietas va abajo a la izquierda; en video va en el renglón de la marca, arriba a la
   derecha, porque abajo lo pisa el celular que entra desde el pie (y más abajo, la interfaz de Instagram). */
.v-fict{font-family:var(--mono);font-size:20px;letter-spacing:.06em;text-transform:uppercase;line-height:1;padding:12px 18px;border-radius:99px;background:rgba(255,255,255,.7);color:#3a4d6c;white-space:nowrap}
.t-navy .v-fict,.t-sky .v-fict{background:rgba(10,22,38,.5);color:#c6cfdd}

/* Leyenda (Res. SIyC 446/2025). En 4:5, la banda de 112 px de las piezas de MKT-1. En 9:16 la banda llega hasta el pie
   pero el texto va arriba, dentro de la zona que no tapa la interfaz de Instagram (por debajo de y 1580 no se lee nada). */
.v-ley{position:absolute;left:0;right:0;bottom:0;height:var(--lh);background:#0a1626;color:#fff;z-index:8;font-weight:700;text-transform:uppercase;letter-spacing:.01em;box-shadow:0 -1.5px 0 rgba(255,255,255,.16);text-align:center}
.f916 .v-ley{padding:30px 120px 0 60px;font-size:30px;line-height:1.25;text-wrap:balance}
.f45 .v-ley{display:grid;place-items:center;padding:12px 94px;font-size:25px;line-height:1.25;text-wrap:balance}
.v-ley.slide{animation:v-ley .2s var(--e-salida) both}
@keyframes v-ley{from{transform:translateY(100%)}to{transform:none}}

/* A5 · el gancho escrito sobre la apertura. Dos capas con el mismo texto: la blanca se recorta con la baldosa (mismos
   tiempos que field-in) y la navy queda sobre el fondo claro hasta que el iris la borra (mismos tiempos que iris). */
.v-hook{position:absolute;inset:0;z-index:6}
.v-hook .v-cap{position:absolute;left:60px;right:120px;top:var(--hy,1196px)}
.v-hook.w{--ink:#fff;--fin:var(--lime-300);clip-path:inset(calc(960px - 178.2px*var(--fs)) calc(540px - 178.2px*var(--fs)) round calc(104px*var(--fs)));animation:v-fs .85s linear 1.5s both}
.v-hook.n{--ink:#0f1e33;--fin:var(--sky-700);-webkit-mask-image:radial-gradient(circle at 607.72px 960px,transparent calc(1267.2px*var(--ir) - 1px),#000 calc(1267.2px*var(--ir)));mask-image:radial-gradient(circle at 607.72px 960px,transparent calc(1267.2px*var(--ir) - 1px),#000 calc(1267.2px*var(--ir)));animation:v-fade .01s linear 1.5s both,v-ir .85s cubic-bezier(.72,0,.22,1) 2.66s both}
@keyframes v-fs{0%{--fs:13;animation-timing-function:cubic-bezier(.7,0,.2,1)}74%{--fs:.93;animation-timing-function:cubic-bezier(.4,0,.2,1)}100%{--fs:1}}
@keyframes v-ir{from{--ir:0}to{--ir:1}}
/* A6 · lo que se escribe sobre el cierre (fondo App claro, ya con la baldosa en su lugar). */
.v-close{position:absolute;inset:0;z-index:6;--ink:#0f1e33;--ink2:#3a4d6c;--ink3:#6a7b96;--fin:var(--sky-700);color:#0f1e33}
.v-close .v-cap{position:absolute;left:60px;right:120px;top:580px}
.v-close .v-end{position:absolute;left:60px;top:1196px}
/* C2 sobre Navy (cierre de R3). */
.v-c2{width:820px;height:auto;position:static;display:block;overflow:visible}
.v-url{font-family:var(--mono);font-size:36px;letter-spacing:.04em;color:var(--ink2);margin-top:40px}

/* Piezas propias de los videos (no son escenas de LAB-4): datos ficticios, mismas reglas. */
.v-link{display:flex;align-items:center;gap:24px;background:#fff;border-radius:99px;padding:44px 44px;box-shadow:0 2px 4px rgba(8,16,40,.08),0 30px 70px rgba(6,14,40,.16);font-family:var(--mono);font-size:39px;letter-spacing:-.035em;color:var(--sky-700);white-space:nowrap;align-self:flex-start}
.v-link svg{width:46px;height:46px;flex:none}
.v-list{display:grid;gap:18px;margin-top:54px}
.v-list li{display:flex;align-items:center;gap:22px;font-size:52px;font-weight:700;letter-spacing:-.03em;color:var(--ink)}
.v-list li::before{content:"";width:16px;height:16px;border-radius:50%;background:var(--fin);flex:none}
.v-list.pill{gap:24px;margin-top:64px}
.v-list.pill li{font-size:54px;justify-self:start;padding:24px 46px 26px 36px;border-radius:99px;background:var(--chip);box-shadow:inset 0 0 0 2px var(--rule)}
.v-otp{display:grid;grid-template-columns:repeat(6,1fr);gap:5px}
.v-otp i{height:40px;border-radius:9px;border:1px solid rgba(31,79,190,.28);background:#fff;display:grid;place-items:center;font-style:normal;font-family:var(--mono);font-size:18px;font-weight:500}
.v-otp i b{font-weight:500;opacity:var(--t);transform:translateY(calc((1 - var(--t))*6px))}
.v-sec{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700}
.v-sec .lg{--m:22px}
.v-wall{display:grid;gap:12px;width:330px}
.v-wall .card{box-shadow:0 2px 4px rgba(0,0,0,.2),0 20px 50px rgba(0,0,0,.34)}
.v-wall .dim{opacity:.56}
.v-sep{display:flex;align-items:center;gap:10px;font-family:var(--mono);font-size:9.5px;letter-spacing:.08em;text-transform:uppercase;color:#c6cfdd;white-space:nowrap}
.v-sep::before,.v-sep::after{content:"";flex:1;border-top:1.5px dashed rgba(255,255,255,.4)}
.v-sep svg{width:15px;height:15px;color:var(--lime-300)}
.v-btn{font-size:10.5px;font-weight:700;height:27px;padding:0 11px;border-radius:8px;display:inline-grid;place-items:center;border:1px solid rgba(15,30,51,.16);background:#fff;white-space:nowrap}
.v-btn.pri{background:var(--sky-700);border-color:var(--sky-700);color:#fff}
.v-file{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:10px;background:var(--sky-50);font-size:11px;font-weight:600}
.v-file i{font-style:normal;font-family:var(--mono);font-size:9px;font-weight:700;padding:4px 6px;border-radius:5px;background:#1b704b;color:#fff}
.v-file em{margin-left:auto;font-style:normal;font-size:10px;font-weight:700;color:#1b704b}
.v-path{font-family:var(--mono);font-size:10px;color:var(--navy-500);display:flex;align-items:center;gap:6px}
.v-num{font-family:var(--font);font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:-.06em;line-height:.8;font-size:var(--ns,560px);color:var(--ink);animation:v-n 1.5s steps(29,end) calc(var(--d,0)*1s) both,v-nin .3s cubic-bezier(.2,.7,.2,1) calc(var(--d,0)*1s) both;margin-left:-.04em;flex:none}
.v-num::before{counter-reset:n var(--n);content:counter(n)}
@keyframes v-n{from{--n:1}to{--n:30}}
/* MKT-3: el contador pasó de JetBrains Mono a Onest 800 (cifras tabulares): el 0 de la mono trae un punto adentro que a
   560 px se leía «3O·», y Google Fonts no sirve la variante sin punto ("zero" no la cambia: probado el 20-nov).
   El contador entra con un fundido: no arranca mostrando un «1» quieto durante el aire del principio. */
@keyframes v-nin{from{opacity:0;translate:0 40px}}
.v-numrow{display:flex;align-items:flex-end;gap:26px;flex:none}
.v-numrow .v-cap{padding-bottom:.1em}
.v-two{position:relative;width:100%;align-self:stretch}
.v-two>.a{position:absolute;left:0;top:0}
.v-two>.b{position:absolute;right:0;top:var(--by,330px)}
/* Los turnos de la agenda entran de a uno. Ojo: en el kit, --d de un turno es su DURACIÓN; por eso la demora va en --ad. */
.v-st .ap{animation:v-fade .3s linear calc(var(--ad,0)*1s + var(--i)*45ms) both}
.v-site .site{box-shadow:0 2px 4px rgba(0,0,0,.2),0 30px 70px rgba(0,0,0,.4)}
.v-site .site-hero>*,.v-site .site-b>*{animation:v-up .6s var(--e-salida) calc(var(--d,0)*1s + var(--j,0)*.25s) both}
.v-site .site-b>:nth-child(1),.v-site .site-b>:nth-child(2){--j:2}.v-site .site-b>:nth-child(3),.v-site .site-b>:nth-child(4){--j:4}
.v-nivel{display:flex;gap:14px;margin-top:34px;flex:none}
.v-nivel span{font-size:36px;font-weight:800;letter-spacing:-.03em;padding:13px 30px 14px;border-radius:99px;box-shadow:inset 0 0 0 2.5px var(--rule);color:var(--ink);white-space:nowrap}
`;

// ── Piezas ───────────────────────────────────────────────────────────────────
/** Texto en pantalla. `lines`: renglones ya cortados; el último cierra con el punto del acento (salvo `fin:false`). */
export const cap = (lines, d = 0, o = {}) => `<div class="v-cap ${o.c ? 'v-' + o.c : ''}${o.x != null ? ' v-x' : ''}"${o.x != null ? ` style="--x:${o.x}"` : ''}>${lines.map((l, i) => `<span class="v-ln" style="--d:${r2(o.ds ? o.ds[i] : d + i * (o.step ?? .12))}"><span>${l}${i === lines.length - 1 && o.fin !== false ? fin : ''}</span></span>`).join('')}</div>`;
export const logo = (tone) => `<span class="logo">${S.LOGO(tone === 't-sky' ? 'neg' : '')}<span><b>Consultorio</b> <em>Online</em></span></span>`;
/** Renglón de marca. `f`: suma el rótulo «Datos ficticios» (todo plano que muestra una pantalla). */
export const brand = (tone, f = false) => `<div class="v-brand">${logo(tone)}${f ? '<span class="v-fict">Datos ficticios</span>' : ''}</div>`;
/** Lockup que entra con A1 (2,1 s). `t0`: segundo ABSOLUTO del video en que arranca. */
export const lockA1 = (t0, tone, ms = 84) => `<span class="logo fx-a1 play" data-t0="${t0}" style="--ms:${ms}px;font-size:${r2(ms * .6)}px;gap:${r2(ms * .3)}px">${S.LOGO(tone === 't-sky' ? 'neg' : '')}<span class="v-wm"><b>Consultorio</b> <em>Online</em></span></span>`;
export const todo = (t) => `<span class="todo">${t}</span>`;
export const cta = (label, d) => `<div class="v-cta v-pop" style="--d:${d}">${label}<i>↗</i></div>`;
/** Fondo «Ondas sobre Navy» (grilla B): las ondas de la C, el resplandor sky y dos aros lima alrededor del punto. */
export function ondasB(W, H, { fx = .8, fy = .27, k = .92, dot = true } = {}) {
  const m = Math.min(W, H), R0 = m * .105 * k, dx = W * fx + R0, dy = H * fy, dr = R0 * 4.4 / 12;
  const glow = `<div class="v-glow" style="--gx:${r2(fx * 100)}%;--gy:${r2(fy * 100)}%"></div>`;
  // Sin punto: para el plano donde el lima ya lo pone otra cosa (el punto de C2). Un solo foco lima por cuadro.
  if (!dot) return glow + pat('ondas', W, H, { fx, fy, k, cls: 'v-nodot' });
  return `${glow}${pat('ondas', W, H, { fx, fy, k })}`
    + `<svg class="v-rings" viewBox="0 0 ${W} ${H}" aria-hidden="true"><circle cx="${r2(dx)}" cy="${r2(dy)}" r="${r2(dr + 20)}" fill="none" stroke="#c8f564" stroke-width="2.5" opacity=".34"/><circle cx="${r2(dx)}" cy="${r2(dy)}" r="${r2(dr + 46)}" fill="none" stroke="#c8f564" stroke-width="1.8" opacity=".16"/></svg>`;
}
export const bruma = (W, H, o = {}) => pat('bruma', W, H, { fx: .66, fy: .7, ...o });
export { pat, S };

// ── `--p` de las escenas ─────────────────────────────────────────────────────
// Las escenas de LAB-4 son función de `--p` (0 → 1), con sus piezas en instantes fijos (`--at`). Para que cada cambio
// caiga en un pulso de la música, cada plano define su propia curva: una lista de [segundo del plano, valor de --p].
let seq = 0;
export const KEYFRAMES = [];
export function pcurve(dur, stops) {
  const name = 'vp' + (++seq);
  KEYFRAMES.push(`@keyframes ${name}{${stops.map(([t, p]) => `${r2(t / dur * 100)}%{--p:${p}}`).join('')}}`);
  return `${name} ${dur}s linear both`;
}
/** Escena a escala. `p`: curva de --p (por defecto lineal en todo el plano); `d`: segundo del plano en que entra (por
 *  defecto un poco ANTES del corte: el primer cuadro del plano ya la muestra, a medio subir). */
export const scn = (html, dur, { zm = 2.7, w, d = -.14, p, cls = '', rise = true } = {}) =>
  `<div class="v-z ${cls}" style="--zm:${zm};${w ? `width:${w}px;` : ''}--d:${d};--ad:${Math.max(0, d)};animation:${rise ? `v-rise .7s var(--e-salida) ${d}s both,` : ''}${pcurve(dur, p || [[0, 0], [dur, 1]])}">${html}</div>`;
/** Para piezas `.sq` propias: `--at`/`--w` a partir de segundos del plano (con --p lineal). */
export const sqAt = (dur) => (t, w = .3) => `--at:${r4(t / dur)};--w:${r4(w / dur)}`;
export const cel = (inner, cls = '', w = 250) => `<div class="v-cel" style="width:${w}px"><div class="v-cel-s ${cls}">${inner}</div></div>`;

// ── El reloj ─────────────────────────────────────────────────────────────────
// `data-at` / `data-end`: ventana en que un plano existe (fuera de ella, display:none). `data-t0`: solo corre el origen
// del reloj de lo que tiene adentro (un logo que arranca en el segundo 6 de un plano que empezó en el 5,5).
// Por qué un registro propio de animaciones: `document.getAnimations()` deja de devolver las que ya terminaron y no
// tienen relleno (el «pop» del punto). Sin guardarlas, al volver atrás (loop o barra del prototipo) no se repetían.
export const ENGINE = `
(() => {
  const V = window.VIDEO, st = document.getElementById('stage'), box = document.getElementById('fit');
  const wins = [...st.querySelectorAll('[data-at]')].map((el) => ({ el, a: +el.dataset.at * 1000, b: (el.dataset.end ? +el.dataset.end : 1e6) * 1000 }));
  const origin = new WeakMap(), reg = new Set();
  const t0 = (el) => { if (!el) return 0; let v = origin.get(el); if (v === undefined) { const c = el.closest('[data-at],[data-t0]'); v = c ? +(c.dataset.t0 ?? c.dataset.at) * 1000 : 0; origin.set(el, v); } return v; };
  let now = 0, playing = false, base = 0, raf = 0;
  // MKT-3 · Aire para la música: los primeros \`V.pre\` segundos muestran el primer cuadro quieto y, después del final de
  // la composición (\`V.cdur\`), el último cuadro queda quieto hasta \`V.dur\`. Los planos y las animaciones corren en el
  // tiempo de la composición (\`t\`); \`now\` es el tiempo del video entero.
  const PRE = (V.pre || 0) * 1000, CEND = (V.cdur || V.dur) * 1000 - 1;
  function seek(ms) {
    now = Math.max(0, Math.min(V.dur * 1000 - 1, +ms || 0));
    const t = Math.max(0, Math.min(CEND, now - PRE));
    for (const w of wins) w.el.classList.toggle('off', !(t >= w.a && t < w.b));
    for (const a of document.getAnimations()) reg.add(a);
    for (const a of reg) {
      if (a.playState === 'idle') { reg.delete(a); continue; }   // su plano se apagó: el navegador la canceló
      if (a.playState !== 'paused') a.pause();
      a.currentTime = t - t0(a.effect && a.effect.target);
    }
    return now;
  }
  const tick = (ts) => { if (!playing) return; seek((ts - base) % (V.dur * 1000)); raf = requestAnimationFrame(tick); };
  const play = () => { if (playing) return; playing = true; base = performance.now() - now; raf = requestAnimationFrame(tick); };
  const pause = () => { playing = false; cancelAnimationFrame(raf); };
  const fit = () => { const z = Math.min(innerWidth / V.w, innerHeight / V.h); box.style.transform = z === 1 ? 'none' : 'translate(' + (innerWidth - V.w * z) / 2 + 'px,' + (innerHeight - V.h * z) / 2 + 'px) scale(' + z + ')'; };
  addEventListener('resize', fit); fit();
  Object.assign(window, { seek, play, pause, getTime: () => now });
  const q = new URLSearchParams(location.search);
  if (q.has('safe')) st.classList.add('show-safe');
  addEventListener('message', (e) => { const m = e.data || {}; if (m.cmd === 'seek') { pause(); seek(m.t); } else if (m.cmd === 'play') play(); else if (m.cmd === 'pause') pause(); else if (m.cmd === 'safe') st.classList.toggle('show-safe', !!m.on); });
  // Teclado, cuando se abre suelto: espacio pausa; flechas, un pulso (0,5 s); con mayúscula, un cuadro.
  addEventListener('keydown', (e) => { if (e.key === ' ') { playing ? pause() : play(); e.preventDefault(); } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { pause(); seek(now + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1000 / V.fps : 500)); } });
  seek(q.has('t') ? +q.get('t') : 0);
  const ready = () => { seek(now); window.READY = true; if (parent !== window) parent.postMessage({ mkt2: 'ready', id: V.id }, '*'); if (!q.has('t') && !q.has('render') && !q.has('embed')) play(); };
  // Las tipografías se piden TODAS al cargar: un plano apagado (display:none) no las pide, y al encenderse saldría un
  // cuadro con el texto en blanco (las fuentes van con display=block).
  const need = ['400 20px "JetBrains Mono"', '500 20px "JetBrains Mono"', '700 20px "JetBrains Mono"', '450 20px Onest', '800 20px Onest'];
  Promise.all(need.map((f) => document.fonts.load(f, 'Aáñ¿›·$0').catch(() => {}))).then(() => document.fonts.ready).then(ready, ready);
})();`;

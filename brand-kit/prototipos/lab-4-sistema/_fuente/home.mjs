// LAB-4 · landing-home.html — la home v2 sobre la dirección B.
import { pat } from './patterns.mjs';
import * as S from './scenes.mjs';
import { ARR, CHECK, fin, lines, cta, head, defs, header, footer, priceRows, priceCtl, priceLegal, faq, ISLAND } from './parts.mjs';

const P = 'landing-paginas.html';
const NAV = [['Funcionalidades', P + '#/funcionalidades'], ['Precios', P + '#/precios'], ['Seguridad', P + '#/seguridad'], ['Consultorios', P + '#/consultorios'], ['Ayuda', '#']];

export const css = `
/* ── Hero ──────────────────────────────────────────────────────────────── */
.hero{position:relative;padding:118px var(--gut) 0;z-index:2}
.hero-in{position:relative}
.hero .d1{margin:20px 0 0 -.04em}
.alt{display:none}
.hero[data-alt="1"] .alt-1,.hero[data-alt="2"] .alt-2,.hero[data-alt="3"] .alt-3{display:block}
.alt-ctl{position:absolute;right:0;top:-6px;display:flex;align-items:center;gap:6px;padding:5px 6px 5px 12px;border:1.5px dashed rgba(200,245,100,.7);border-radius:999px;color:var(--lime-300);font-family:var(--mono);font-size:11px;z-index:6}
.alt-ctl button{width:30px;height:30px;border-radius:50%;font-weight:700;color:#fff;background:rgba(255,255,255,.12)}
.alt-ctl button[aria-pressed="true"]{background:var(--lime-300);color:var(--navy-900)}
.hero-row{display:grid;grid-template-columns:minmax(0,4.6fr) minmax(0,7.4fr);gap:40px;margin-top:66px;align-items:start}
.hero-copy{display:grid;gap:24px;align-content:start;justify-items:start;margin-top:-22px}
.hero-copy .lead{color:#fff;max-width:21em}
.note{color:var(--ink3)}
.board-wrap{position:relative;margin:0 calc(-1*var(--gut) - 40px) -210px 0;z-index:3}
.board{zoom:1.18}
.board .ag{box-shadow:0 2px 4px rgba(8,16,40,.2),0 50px 110px rgba(6,14,40,.5)}
.frag{position:absolute;z-index:4}
.f-push{right:190px;top:-46px;width:270px;zoom:1.1}
.f-push .nt{opacity:1;transform:none;background:var(--navy-900);border-color:rgba(255,255,255,.12);box-shadow:0 24px 50px rgba(6,14,40,.45);color:#fff}
.f-cash{left:-92px;bottom:74px;background:var(--lime-300);color:var(--navy-900);border-radius:18px;padding:14px 18px 15px;display:grid;gap:2px;box-shadow:0 24px 50px rgba(6,14,40,.4)}
.f-cash small{font-size:10.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase}
.f-cash strong{font-family:var(--mono);font-size:30px;font-weight:500;letter-spacing:-.06em;line-height:1}
.f-cash span{font-size:11.5px;font-weight:600}
@media (prefers-reduced-motion:no-preference){
  html[data-motion] .board-wrap[data-rv]{transition:opacity .9s var(--e-salida) .35s,transform 1.4s var(--e-salida) .35s}
  html[data-motion] .board-wrap[data-rv]:not(.in){opacity:0;transform:translate(9%,70px)}
  html[data-motion] .board-wrap.in .ap{animation:ap-in .5s var(--e-resorte) calc(.75s + var(--i)*45ms) both}
  html[data-motion] .board-wrap.in .ag-now{animation:now-in .9s var(--e-io) 1.5s both;transform-origin:0 50%}
  html[data-motion] .board-wrap.in .frag{animation:frag-in .7s var(--e-resorte) 1.6s both}
  html[data-motion] .board-wrap.in .f-cash{animation-delay:1.85s}
}
@keyframes ap-in{from{opacity:0;scale:.86}to{opacity:1;scale:1}}
@keyframes now-in{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes frag-in{from{opacity:0;scale:.7}to{opacity:1;scale:1}}

/* ── Franja de hechos: lo que se puede afirmar sin cifras ───────────────── */
.facts{padding:270px var(--gut) 0}
.facts ul{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:28px;border-top:1px solid var(--rule);padding-top:26px}
.facts li{display:grid;gap:4px;align-content:start}
.facts b{font-size:17px;font-weight:700;letter-spacing:-.02em;display:flex;align-items:center;gap:9px}
.facts b::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--lime-300);flex:none}
.facts span{font-size:15px;color:var(--ink2);padding-left:16px}

/* ── «Un día en tu consultorio» ───────────────────────────────────────── */
.day{position:relative;background:var(--navy-900)}
.day-track{display:flow-root}
.pn{position:relative;overflow:hidden;padding:120px var(--gut) 84px;display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:40px;align-items:center;min-height:100vh;min-height:100svh}
.pn-intro{display:block;padding-top:150px;min-height:0;padding-bottom:110px}
.pn-intro .d1{font-size:clamp(46px,10.4vw,160px);line-height:.88;margin:22px 0 0 -.04em}
.pn-intro .d1 em{font-style:normal;color:transparent;-webkit-text-stroke:2px #fff}
.pn-foot{display:flex;justify-content:space-between;align-items:end;gap:32px;margin-top:44px;flex-wrap:wrap}
.pn-foot .lead{color:#fff;max-width:20em}
.pn-times{display:flex;gap:10px;font-family:var(--mono);font-size:15px}
.pn-times li{padding:9px 14px;border-radius:999px;border:1.5px solid rgba(255,255,255,.3)}
.pn-times li:last-child{background:var(--lime-300);border-color:var(--lime-300);color:var(--navy-900);font-weight:700}
.pn-hr{position:absolute;right:-.04em;top:.34em;font-family:var(--mono);font-weight:700;font-size:27vw;line-height:.8;letter-spacing:-.09em;color:transparent;-webkit-text-stroke:2px var(--ink);opacity:.11;pointer-events:none;white-space:nowrap}
.pn-txt{position:relative;align-self:end;display:grid;gap:20px;padding-bottom:12px}
.pn-k{font-family:var(--mono);font-size:14px;letter-spacing:.06em;text-transform:uppercase;display:flex;align-items:center;gap:12px}
.pn-k b{display:inline-grid;place-items:center;height:30px;padding:0 12px;border-radius:999px;background:var(--ink);color:var(--bgc);font-weight:700;min-width:4.6em}
.pn h3{font-size:clamp(40px,5.7vw,86px);font-weight:800;letter-spacing:-.058em;line-height:.92;margin-left:-.04em;text-wrap:balance}
.pn-txt>p:last-child{font-size:19.5px;line-height:1.42;letter-spacing:-.015em;max-width:22em;font-weight:450;color:var(--ink2)}
.pn.t-sky .pn-txt>p:last-child,.pn.t-navy .pn-txt>p:last-child{color:#fff}
.pn-sc{position:relative;display:flex;align-items:center;justify-content:center}
.pn-1 .ph{zoom:1.26}
.pn-1 .strip{zoom:1.14;flex:none;width:292px;margin:150px 0 0 -44px;position:relative;z-index:2}
.pn-2 .lock{zoom:1.28}
.pn-2 .ml{zoom:1.2;flex:none;width:310px;margin:120px 0 0 -52px;position:relative;z-index:2}
.pn-3 .rc{zoom:1.14;flex:none;width:500px}
.pn-3 .tv{zoom:1.36;margin:210px 0 0 -120px;position:relative;z-index:2;outline:1px solid rgba(255,255,255,.18)}
.pn-3 .plan-n{position:absolute;right:0;top:0}
.pn-4 .cj{zoom:1.14;flex:none;width:420px}
.pn-4 .cb{zoom:1.14;order:-1;margin:210px -26px 0 0;position:relative;z-index:2}
.day-prog,.pn-hold{display:none}
/* Escritorio con movimiento: tira horizontal. La sección es alta, el marco queda fijo (sticky) y la isla mueve la tira.
   Sin librería: reemplaza a GSAP + ScrollTrigger de LAB-3. */
html.hz .day-pin{position:sticky;top:0;height:100vh;overflow:hidden}
html.hz .day-track{display:flex;width:max-content;height:100vh;will-change:transform}
html.hz .pn{width:100vw;height:100vh;min-height:0;flex:none}
html.hz .pn-intro{display:grid;grid-template-columns:1fr;align-content:center;padding-top:110px;padding-bottom:70px}
html.hz .pn-txt{transform:translateX(calc((1 - var(--e,1))*220px))}
html.hz .pn-sc{transform:translateX(calc((1 - var(--e,1))*460px))}
html.hz .pn-hr{transform:translateX(calc((1 - var(--e,1))*34% - 4%))}
html.hz .day-prog{display:flex;gap:6px;position:absolute;left:var(--gut);right:var(--gut);bottom:30px;z-index:5;mix-blend-mode:difference}
html.hz .day-prog i{flex:1;height:3px;border-radius:2px;background:rgba(255,255,255,.28);position:relative;overflow:hidden}
html.hz .day-prog i::after{content:"";position:absolute;inset:0;background:#fff;transform-origin:0 50%;transform:scaleX(var(--f,0))}

/* ── Para cada rol: acordeón horizontal (radios, sin JS) ──────────────── */
.rl{display:flex;gap:10px;height:560px;margin-top:56px}
.rl-p{position:relative;flex:0 0 96px;border-radius:28px;overflow:hidden;background:var(--sky-100);color:var(--navy-900);transition:flex-grow .8s var(--e-io),flex-basis .8s var(--e-io),background .5s}
.rl-tab{position:absolute;inset:0;z-index:2;cursor:pointer;display:flex;flex-direction:column;justify-content:space-between;align-items:center;padding:26px 0 28px}
.rl-tab .mono{font-size:13px;color:var(--navy-300)}
.rl-tab b{writing-mode:vertical-rl;transform:rotate(180deg);font-size:26px;font-weight:800;letter-spacing:-.04em;white-space:nowrap}
.rl-p:hover{background:var(--sky-200)}
input:checked+.rl-p{flex:1 1 0;background:var(--bg-sky);color:#fff}
input:checked+.rl-p .rl-tab{inset:0 auto auto 0;flex-direction:row;gap:14px;align-items:center;padding:30px 36px 0;cursor:default}
input:checked+.rl-p .rl-tab .mono{color:var(--sky-300)}
input:checked+.rl-p .rl-tab b{writing-mode:horizontal-tb;transform:none;font-size:15px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;font-family:var(--mono)}
input:focus-visible+.rl-p{outline:3px solid var(--sky-700);outline-offset:3px}
.rl-body{position:absolute;inset:0;padding:84px 36px 36px;display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:36px;align-items:center;opacity:0;visibility:hidden;min-width:640px}
input:checked+.rl-p .rl-body{opacity:1;visibility:visible;transition:opacity .5s var(--e-calma) .35s}
.rl-txt{display:grid;gap:20px;align-content:center}
.rl-txt h3{font-size:clamp(30px,3.5vw,52px);font-weight:800;letter-spacing:-.05em;line-height:.98;text-wrap:balance}
.rl-txt ul{display:grid;gap:10px}
.rl-txt li{display:grid;grid-template-columns:22px minmax(0,1fr);gap:10px;font-size:16.5px;line-height:1.4;color:#e6effa}
.rl-txt li svg{width:16px;height:16px;margin-top:4px;color:var(--lime-300)}
.rl-sc{position:relative;display:grid;place-items:center;min-width:0}
.rl-sc>*{grid-area:1/1}
.r1 .strip{width:300px;zoom:1.12;justify-self:start}
.r1 .pad{width:270px;zoom:1.04;justify-self:end;margin-top:150px;z-index:2}
.r2 .ag{width:520px;zoom:.96}
.r3 .cj{width:400px;zoom:1.04;justify-self:start}
.r3 .rp{width:250px;justify-self:end;margin-top:250px;z-index:2}
.r4 .ph{zoom:.98;justify-self:start}
.r4 .ph-screen{padding:0;background:#f2f6fc;height:420px}
.r4 .pt{border-radius:0;height:100%;align-content:start;padding:18px 12px}
.r4 .ml{width:270px;justify-self:end;margin-top:150px;z-index:2;opacity:1;transform:none}

/* ── Módulos: índice + lámina fija (radios, sin JS) ────────────────────── */
.mods{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);column-gap:56px;margin-top:56px;border-top:1px solid var(--rule)}
.md-row{grid-column:1;display:grid;grid-template-columns:54px minmax(0,1fr);gap:0 8px;padding:22px 0 24px;border-bottom:1px solid var(--rule);cursor:pointer;position:relative;transition:padding .6s var(--e-salida)}
.md-row .n{font-family:var(--mono);font-size:12px;letter-spacing:.08em;color:var(--ink3);padding-top:12px}
.md-row h3{font-size:clamp(25px,2.9vw,42px);line-height:1.05;letter-spacing:-.045em;font-weight:700;color:var(--ink3);transition:color .4s}
.md-row p{grid-column:2;font-size:16.5px;line-height:1.45;color:var(--ink2);max-width:31em;margin-top:8px}
.md-row .bdgs{grid-column:2;display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.md-row::before{content:"";position:absolute;left:0;top:37px;width:10px;height:10px;border-radius:50%;background:var(--lime-300);transform:scale(0);transition:transform .5s var(--e-resorte)}
.md-row:hover h3{color:#fff}
input:checked+.md-row{padding-left:22px}
input:checked+.md-row h3{color:#fff}
input:checked+.md-row .n{color:var(--lime-300)}
input:checked+.md-row::before{transform:scale(1)}
input:focus-visible+.md-row{outline:3px solid var(--lime-300);outline-offset:4px;border-radius:8px}
.mf{grid-column:2;grid-row:1/span 8;position:sticky;top:104px;align-self:start;margin-top:26px;height:500px;border-radius:26px;background:var(--bg-app);display:grid;align-content:center;justify-items:center;gap:14px;padding:24px;opacity:0;visibility:hidden;clip-path:inset(0 0 100% 0 round 26px);transition:clip-path .7s var(--e-io),opacity .3s linear .4s,visibility 0s linear .7s}
input:checked+.md-row+.mf{opacity:1;visibility:visible;clip-path:inset(0 0 0 0 round 26px);transition:clip-path .7s var(--e-io),opacity .2s linear,visibility 0s;z-index:1}
.mf>.sc{width:100%;max-width:400px;zoom:1.1}
.mf .card{box-shadow:0 1px 2px rgba(15,30,51,.05),0 18px 44px rgba(15,30,51,.14)}
.mf-cap{color:var(--navy-500);font-size:11px;text-align:center;max-width:32em}
.mf .pt{max-width:300px;box-shadow:0 18px 44px rgba(15,30,51,.14)}

/* ── Importar ──────────────────────────────────────────────────────────── */
.imp{display:grid;grid-template-columns:minmax(0,5.4fr) minmax(0,6.6fr);gap:56px;align-items:center}
.imp-txt{display:grid;gap:24px;align-content:start}
.imp-steps{display:grid;gap:0;margin-top:6px;border-top:1px solid var(--rule)}
.imp-steps li{display:grid;grid-template-columns:44px minmax(0,1fr);gap:8px;padding:15px 0;border-bottom:1px solid var(--rule);font-size:17px;line-height:1.4}
.imp-steps .n{font-family:var(--mono);font-size:13px;color:var(--sky-700);font-weight:700;padding-top:3px}
.imp-steps b{font-weight:700}
.imp-sc{position:relative;display:grid;min-height:470px;align-items:center}
.imp-sc>*{grid-area:1/1}
.imp-sc .xl{width:430px;justify-self:start;align-self:start;zoom:1.06;transform:translateX(calc((1 - var(--p))*40px))}
.imp-sc .pad{width:350px;justify-self:end;align-self:end;zoom:1.12;z-index:2;transform:translateY(calc((1 - clamp(0,var(--p)/.3,1))*50px));opacity:clamp(0,var(--p)/.2,1)}
.imp-sc .imp-map div,.imp-sc .rowl,.imp-sc .imp-sum{opacity:clamp(0,calc((var(--p) - var(--at,0))/.14),1)}

/* ── Sitio web + oferta lanzamiento: EL bloque lima de la página ───────── */
.offer{padding:clamp(72px,8vw,110px) var(--gut) clamp(64px,7vw,96px)}
.offer-g{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:48px;align-items:center}
.pill-k{display:inline-flex;height:32px;align-items:center;padding:0 14px;border-radius:999px;background:var(--navy-900);color:var(--lime-300);font-weight:700}
.offer .d2{margin:22px 0 0 -.04em;font-size:clamp(38px,5.5vw,84px)}
.offer-b{display:grid;grid-template-columns:auto minmax(0,1fr);gap:30px;align-items:center;margin-top:34px}
.offer-n{display:grid;font-family:var(--mono);letter-spacing:-.07em;line-height:1}
.offer-n s{font-size:26px;text-decoration:none;position:relative;justify-self:start;opacity:.72}
.offer-n s::after{content:"";position:absolute;left:-4px;right:-4px;top:52%;height:3px;background:var(--navy-900);transform-origin:0 50%;transform:rotate(-6deg) scaleX(1);transition:transform .7s var(--e-io) .3s}
.offer-n b{font-size:clamp(64px,7.2vw,104px);font-weight:700}
html[data-motion] .offer-n:not(.in) s::after{transform:rotate(-6deg) scaleX(0)}
.offer-b p{font-size:18.5px;line-height:1.42;letter-spacing:-.012em;max-width:24em;font-weight:500}
.offer-site{position:relative;margin-top:-190px}
.offer-site .site{zoom:1.12}
.lvls{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 36px;margin-top:64px;border-top:3px solid var(--navy-900)}
.lvls li{padding:20px 0 0;display:grid;gap:8px;align-content:start}
.lvls h3{font-size:26px;font-weight:800;letter-spacing:-.04em;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.lvls h3 span{font-family:var(--mono);font-size:13px;font-weight:500;letter-spacing:-.01em}
.lvls p{font-size:16px;line-height:1.45;color:var(--ink2)}

/* ── Seguridad ─────────────────────────────────────────────────────────── */
.sgd-g{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:56px;align-items:start}
.sgd-hd{display:grid;gap:24px;position:sticky;top:120px}
.sgd-rows .row{display:grid;grid-template-columns:44px minmax(0,1fr);gap:4px 10px;padding:22px 0 24px}
.sgd-rows .n{font-family:var(--mono);font-size:12px;color:var(--lime-300);padding-top:9px}
.sgd-rows h3{font-size:clamp(22px,2.3vw,32px);font-weight:700;letter-spacing:-.035em;line-height:1.1}
.sgd-rows p{grid-column:2;font-size:16.5px;line-height:1.45;color:var(--ink2);max-width:34em}
.sgd .pat-clip{bottom:auto;height:min(100%,980px)}
.sgd .pat{opacity:.34;-webkit-mask-image:linear-gradient(90deg,#000 0%,rgba(0,0,0,.55) 30%,transparent 56%);mask-image:linear-gradient(90deg,#000 0%,rgba(0,0,0,.55) 30%,transparent 56%)}

/* ── Cómo empezás ──────────────────────────────────────────────────────── */
.steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 40px;margin-top:64px}
.steps li{display:grid;gap:12px;align-content:start;border-top:3px solid #fff;padding-top:18px;position:relative}
.steps .n{font-family:var(--mono);font-weight:700;font-size:clamp(90px,11vw,168px);line-height:.82;letter-spacing:-.09em;color:transparent;-webkit-text-stroke:2px #fff;margin-left:-.05em}
.steps li:last-child .n{-webkit-text-stroke:0;color:var(--lime-300)}
.steps h3{font-size:clamp(24px,2.5vw,34px);font-weight:800;letter-spacing:-.04em;line-height:1.05;margin-top:10px}
.steps p{font-size:17px;line-height:1.45;color:var(--ink2);max-width:22em}
.how .pat-clip{top:auto;height:min(100%,460px);-webkit-mask-image:linear-gradient(transparent,#000 70%);mask-image:linear-gradient(transparent,#000 70%)}
.how .pat{opacity:.5}
.how{padding-bottom:clamp(140px,16vw,230px)}

/* ── Preguntas ─────────────────────────────────────────────────────────── */
.qa{display:grid;grid-template-columns:minmax(0,4.4fr) minmax(0,7.6fr);gap:56px;align-items:start}
.qa-hd{display:grid;gap:22px;position:sticky;top:120px}

/* ── Cierre ────────────────────────────────────────────────────────────── */
.end{position:relative;padding:clamp(96px,11vw,160px) var(--gut) clamp(88px,10vw,140px);overflow:hidden}
.end-in{position:relative;display:grid;gap:34px;justify-items:start}
.end .lg{--m:clamp(72px,8vw,112px);filter:drop-shadow(0 18px 40px rgba(6,14,40,.4))}
.end .d1{font-size:clamp(46px,9.4vw,150px);line-height:.9;margin-left:-.04em}
.end-b{display:flex;flex-wrap:wrap;gap:24px 48px;align-items:center}
.end-b .lead{color:#fff;max-width:21em}

@media (max-width:1180px){
  .pn-3 .rc{width:440px}.pn-4 .cj{width:380px}
  .pn-1 .ph,.pn-2 .lock{zoom:1.12}
  .r2 .ag{width:440px}.r3 .cj{width:350px}
}
@media (max-width:899px){
  .hero{padding-top:92px}
  .alt-ctl{position:static;display:inline-flex;margin-bottom:16px}
  .hero-row{display:block;margin-top:24px}
  .hero-copy{gap:20px;margin-top:0}
  .board-wrap{margin:60px -90px -120px 26px}
  .board{zoom:1}
  .f-push{right:auto;left:-34px;top:-44px;zoom:.92}
  .f-cash{left:-36px;bottom:auto;top:250px;padding:11px 14px}
  .f-cash strong{font-size:24px}
  .facts{padding-top:160px}
  .facts ul{grid-template-columns:1fr 1fr;gap:20px 16px;padding-top:22px}
  .facts b{font-size:15.5px;align-items:baseline}.facts span{font-size:14px}
  .pn{display:flex;flex-direction:column;align-items:stretch;gap:22px;padding:84px 16px 0;min-height:0}
  .pn-intro{padding:96px 16px 60px}
  .pn-intro .d1{font-size:15vw}
  .pn-foot{margin-top:26px;gap:20px}
  .pn-times{font-size:12.5px;gap:6px}.pn-times li{padding:7px 10px}
  .pn-hr{font-size:46vw;top:auto;bottom:-.02em;right:-.05em;opacity:.09}
  .pn-txt{align-self:auto;gap:14px;padding:0}
  .pn-k{font-size:12px}.pn-k b{height:26px}
  .pn h3{font-size:clamp(38px,11.6vw,64px)}
  .pn-txt>p:last-child{font-size:16.5px;line-height:1.4}
  .pn-sc{flex:1;align-items:flex-start;min-height:330px;padding-bottom:30px}
  .pn-1 .ph{zoom:.8}
  .pn-1 .strip{display:none}
  .pn-2 .pn-sc{justify-content:flex-start}
  .pn-2 .lock{zoom:.86;min-height:270px}
  .pn-2 .ml{zoom:.82;width:250px;margin:128px 0 0 -92px}
  .pn-3 .pn-sc{display:block}
  .pn-3 .rc{zoom:.9;width:auto}
  .pn-3 .rc-row .rc-btn{display:none}.pn-3 .rc-row{grid-template-columns:36px 22px minmax(0,1fr) auto}
  .pn-3 .rc .chips i:nth-child(n+3){display:none}
  .pn-3 .tv{zoom:.96;margin:-64px -6px 0 auto}
  .pn-4 .pn-sc{display:block}
  .pn-4 .cj{zoom:.9;width:auto}
  .pn-4 .cb{display:none}
  /* Mazo: cada panel se fija arriba y queda quieto mientras corre su escena; el siguiente lo tapa. */
  html.deck .pn:not(.pn-intro){position:sticky;top:min(0px,calc(100svh - 690px));height:100svh;min-height:690px;box-shadow:0 -24px 60px rgba(6,12,28,.28)}
  html.deck .pn-hold{display:block;height:62vh}
  .rl{display:grid;height:auto;gap:8px;margin-top:36px}
  .rl-p{flex:none;border-radius:22px}
  .rl-tab{position:relative;inset:auto;flex-direction:row;justify-content:flex-start;gap:14px;padding:20px 20px}
  .rl-tab b{writing-mode:horizontal-tb;transform:none;font-size:22px}
  input:checked+.rl-p .rl-tab{padding:22px 20px 0}
  .rl-body{position:static;display:none;min-width:0;padding:16px 20px 24px;grid-template-columns:minmax(0,1fr);gap:22px}
  input:checked+.rl-p .rl-body{display:grid}
  .rl-txt h3{font-size:30px}
  .rl-sc{min-height:0;justify-items:start}
  .r1 .strip{width:100%;max-width:310px;zoom:1}.r1 .pad{display:none}
  .r2 .ag{width:440px;zoom:.74}.r2 .ag .c3{display:none}.r2 .ag-grid{--cols:2!important}.r2 .ag{width:400px}
  .r3 .cj{width:100%;zoom:.86}.r3 .rp{display:none}
  .r4 .ph{zoom:.82}.r4 .ml{display:none}
  .mods{display:block;margin-top:34px}
  .md-row{grid-template-columns:36px minmax(0,1fr);padding:18px 0 20px}
  .md-row::before{top:29px}
  input:checked+.md-row{padding-left:0}
  input:checked+.md-row::before{display:none}
  .md-row p{font-size:15.5px}
  .md-row h3{color:#fff;padding-right:34px}
  .md-row::after{content:"";position:absolute;right:4px;top:26px;width:14px;height:14px;background:linear-gradient(#fff,#fff) 50%/100% 2px no-repeat,linear-gradient(#fff,#fff) 50%/2px 100% no-repeat;transition:transform .4s var(--e-salida)}
  input:checked+.md-row::after{transform:rotate(45deg)}
  .mf>.sc{zoom:1}
  .mf{position:static;display:none;height:auto;margin:0 0 22px;padding:20px 14px;border-radius:20px;clip-path:none;opacity:1;visibility:visible;transition:none}
  input:checked+.md-row+.mf{display:grid;clip-path:none}
  input:checked+.md-row{border-bottom-color:transparent}
  .imp{grid-template-columns:minmax(0,1fr);gap:36px}
  .imp-sc{min-height:0}
  .imp-sc .xl{width:330px;zoom:.9;opacity:.9}
  .imp-sc .pad{width:290px;zoom:1;margin-top:150px}
  .offer-g{display:flex;flex-direction:column;align-items:stretch;gap:40px}
  .offer .d2{font-size:clamp(36px,10.6vw,64px)}
  .offer-b{grid-template-columns:1fr;gap:16px;margin-top:26px}
  .offer-n b{font-size:84px}
  .offer-b p{font-size:17px}
  .offer-site{margin:-120px 6px 0;order:-1}
  .offer-site .site{zoom:.94}
  .lvls{grid-template-columns:1fr;margin-top:44px;border-top:0}
  .lvls li{border-top:3px solid var(--navy-900);padding:16px 0 22px}
  .sgd-g,.qa{grid-template-columns:minmax(0,1fr);gap:34px}
  .sgd-hd,.qa-hd{position:static}
  .sgd .pat-clip{height:520px}
  .sgd .pat{opacity:.42;-webkit-mask-image:linear-gradient(200deg,#000 10%,transparent 60%);mask-image:linear-gradient(200deg,#000 10%,transparent 60%)}
  .how .pat-clip{height:300px}
  .steps{grid-template-columns:1fr;gap:34px;margin-top:40px}
  .steps .n{font-size:104px}
  .end .d1{font-size:17vw}
  .end-b .btn{width:100%;justify-content:space-between}
  .end-b .btn-g{width:100%}
}
`;

const check = (t) => `<li>${CHECK}<span>${t}</span></li>`;
const role = (i, name, cls, h, items, scene, checked) => `
    <input class="sr" type="radio" name="rol" id="rol-${i}"${checked ? ' checked' : ''}>
    <article class="rl-p ${cls}">
      <label class="rl-tab" for="rol-${i}"><span class="mono">0${i}</span><b>${name}</b></label>
      <div class="rl-body">
        <div class="rl-txt"><h3>${h}</h3><ul>${items.map(check).join('')}</ul></div>
        <div class="rl-sc">${scene}</div>
      </div>
    </article>`;
const mod = (i, name, text, badges, scene, cap, checked) => `
    <input class="sr" type="radio" name="mod" id="mod-${i}"${checked ? ' checked' : ''}>
    <label class="md-row" for="mod-${i}"><span class="n">0${i}</span><h3>${name}</h3><p>${text}</p>${badges ? `<span class="bdgs">${badges}</span>` : ''}</label>
    <div class="mf">${scene}<p class="mf-cap mono">${cap}</p></div>`;

export const body = () => `
<body id="top">
${defs}
${header(NAV)}
<main>
<!-- ═══════════ HERO ═══════════ -->
<section class="hero t-sky" data-alt="1" data-now>
  <div class="pat-clip">${pat('ondas', 1600, 700, { fx: .85, fy: .37, k: 1.25, cls: 'only-d' })}${pat('ondas', 800, 1500, { fx: 1.04, fy: .47, k: 1.35, cls: 'only-m' })}</div>
  <div class="hero-in w">
    <div class="alt-ctl" role="group" aria-label="Prototipo: alternativas de titular">Titular
      <button type="button" data-alt="1" aria-pressed="true">1</button><button type="button" data-alt="2" aria-pressed="false">2</button><button type="button" data-alt="3" aria-pressed="false">3</button>
    </div>
    <p class="mono kick" data-rv="fade">Software de gestión para consultorios de salud</p>
    <h1 class="d1 rise">
      <span class="alt alt-1">${lines(['Toda la gestión', 'de tu consultorio,', `en un solo lugar${fin}`])}</span>
      <span class="alt alt-2">${lines([`Menos administración${fin}`, `Más tiempo para atender${fin}`])}</span>
      <span class="alt alt-3">${lines(['Del primer turno', `al cierre de caja${fin}`])}</span>
    </h1>
    <div class="hero-row">
      <div class="hero-copy" data-rv style="--i:4">
        <p class="lead alt alt-1">Agenda, turnos online, historia clínica, cobros y caja. Para atender solo o con un equipo y secretaría.</p>
        <p class="lead alt alt-2">Tus pacientes reservan online, los avisos salen solos y cada cobro queda registrado. Agenda, historia clínica y caja en un mismo sistema.</p>
        <p class="lead alt alt-3">Un solo sistema para todo el recorrido: la reserva online, la agenda, la historia clínica, el cobro y la caja del día.</p>
        <div class="ctas">
          ${cta('Probá 14 días gratis', '#cierre')}
          <a class="btn-g" href="#precios">Ver precios</a>
        </div>
        <p class="mono note">Sin tarjeta · En todos los planes</p>
      </div>
      <div class="board-wrap" data-rv>
        <div class="board">${S.agendaBoard()}</div>
        <div class="frag f-push sc" aria-hidden="true">${S.push('Nuevo turno online', 'Lucía Giménez · hoy 10:30 · Primera consulta')}</div>
        <div class="frag f-cash" aria-hidden="true"><small>Cobrado hoy</small><strong>$ 412.000</strong><span>23 cobros · caja al día</span></div>
      </div>
    </div>
  </div>
</section>

<section class="facts t-navy" aria-label="En pocas palabras">
  <ul class="w" data-rv>
    <li><b>Obras sociales y copagos</b><span>Cada turno con su cobertura y su cobro.</span></li>
    <li><b>Cobros con Mercado Pago</b><span>Señas y pagos online, a tu cuenta.</span></li>
    <li><b>En la compu y en el celular</b><span>Entrás desde el navegador, sin instalar programas.</span></li>
    <li><b>Soporte de lunes a viernes</b><span>De 8 a 17, por la web.</span></li>
  </ul>
</section>

<!-- ═══════════ UN DÍA EN TU CONSULTORIO ═══════════ -->
<section class="day" id="dia">
 <div class="day-pin">
  <div class="day-track">
    <div class="pn pn-intro t-navy">
      <p class="mono kick" data-rv="fade">Un día en tu consultorio</p>
      <h2 class="d1 rise">${lines(['Un día en tu', `<em>consultorio</em>${fin}`])}</h2>
      <div class="pn-foot" data-rv>
        <p class="lead">Seguí un turno desde que alguien lo reserva hasta que queda cobrado y en la caja.</p>
        <ol class="pn-times" aria-hidden="true"><li>08:10</li><li>08:11</li><li>10:24</li><li>19:40</li></ol>
      </div>
    </div>

    <article class="pn pn-1 t-claro" data-scrub>
      <span class="pn-hr" aria-hidden="true" data-clock="487,490">08:10</span>
      <div class="pn-txt">
        <p class="pn-k"><b data-clock="487,490">08:10</b> Reserva online</p>
        <h3>El paciente reserva online${fin}</h3>
        <p>Tu turnero tiene link propio. El paciente elige profesional, servicio y horario, y el turno entra en tu agenda. Si querés, con seña por Mercado Pago.</p>
      </div>
      <div class="pn-sc">${S.phoneTurnero()}${S.stripAgenda()}</div>
    </article>
    <div class="pn-hold" aria-hidden="true"></div>

    <article class="pn pn-2 t-sky" data-scrub>
      <span class="pn-hr" aria-hidden="true" data-clock="490,491">08:11</span>
      <div class="pn-txt">
        <p class="pn-k"><b data-clock="490,491">08:11</b> Aviso</p>
        <h3>El aviso llega en el momento${fin}</h3>
        <p>A vos te llega una notificación al celular cuando alguien reserva. Al paciente, un mail con los datos de su turno: si no puede venir, lo cambia o lo cancela desde ahí, sin llamar.</p>
      </div>
      <div class="pn-sc">${S.lockPush()}${S.mailTurno()}</div>
    </article>
    <div class="pn-hold" aria-hidden="true"></div>

    <article class="pn pn-3 t-app" data-scrub>
      <span class="pn-hr" aria-hidden="true" data-clock="624,631">10:24</span>
      <div class="pn-txt">
        <p class="pn-k"><b data-clock="624,631">10:24</b> Llegada y sala</p>
        <h3>Llega, espera y pasa${fin}</h3>
        <p>Marcás la llegada con un clic y la agenda muestra quién está en atención. En el plan Clínica se suma la sala de espera: la vista Recepción, el llamado desde el consultorio y la pantalla de TV.</p>
      </div>
      <div class="pn-sc">${S.recepcion()}${S.tv()}</div>
    </article>
    <div class="pn-hold" aria-hidden="true"></div>

    <article class="pn pn-4 t-navy" data-scrub>
      <span class="pn-hr" aria-hidden="true" data-clock="1172,1180">19:40</span>
      <div class="pn-txt">
        <p class="pn-k"><b data-clock="1172,1180">19:40</b> Cobro y caja</p>
        <h3>Cobrás y cerrás la caja${fin}</h3>
        <p>Efectivo, transferencia, tarjeta o Mercado Pago: cada cobro queda en su turno. Al cerrar el día ves cuánto entró y cuánto le corresponde a cada profesional.</p>
      </div>
      <div class="pn-sc">${S.cobro()}${S.caja()}</div>
    </article>
    <div class="pn-hold" aria-hidden="true"></div>
  </div>
  <div class="day-prog" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
 </div>
</section>

<!-- ═══════════ PARA CADA ROL ═══════════ -->
<section class="sec t-claro" id="roles">
  <div class="w">
    <div class="sec-hd">
      <p class="mono kick" data-rv="fade">Para cada rol</p>
      <h2 class="d2 rise">${lines(['Cada persona ve', `lo que necesita${fin}`])}</h2>
      <p class="lead" data-rv>Los permisos ya vienen armados por rol. La historia clínica queda para quien atiende.</p>
    </div>
    <div class="rl" data-rv>
      ${role(1, 'Profesional', 'r1', 'Tu agenda, tus pacientes y tu historia clínica.', ['Tu agenda del día y de la semana, también en el celular.', 'Una ficha por consulta, con adjuntos, en PDF o Word.', 'Cobrás en el mismo turno.', 'En Kinesiología y osteopatía: planes de tratamiento y ejercicios.'], S.miAgenda() + S.ficha(), true)}
      ${role(2, 'Secretaría', 'r2', 'Varias agendas a la vez, en una sola pantalla.', ['Los profesionales lado a lado, por día, semana o mes.', 'Da turnos, los cambia y marca quién llegó.', 'Cobra y lleva la caja del día.', 'Ve los datos de contacto, no la historia clínica.'], S.agendaBoard())}
      ${role(3, 'Titular', 'r3', 'El consultorio completo, en orden y en números.', ['Caja y reparto entre profesionales.', 'Reportes de ingresos, turnos y pacientes.', 'Equipo, permisos, servicios y horarios.', 'El turnero, el sitio web y el plan.'], S.caja(false) + `<div class="rp">${S.reportes()}</div>`)}
      ${role(4, 'Paciente', 'r4', 'Reserva, cambia y paga sin llamar.', ['Saca turno desde el link de tu consultorio.', 'Lo cambia o lo cancela desde el mail o el portal.', 'Paga la seña online, si la pedís.', 'Ve los documentos y ejercicios que le compartís.'], `<div class="ph sc"><div class="ph-screen">${S.portal()}</div></div>` + S.mailTurno())}
    </div>
  </div>
</section>

<!-- ═══════════ MÓDULOS ═══════════ -->
<section class="sec t-navy" id="modulos">
  <div class="w">
    <div class="sec-hd">
      <p class="mono kick" data-rv="fade">Módulos</p>
      <h2 class="d2 rise">${lines(['Ocho módulos,', `un solo sistema${fin}`])}</h2>
      <p class="lead" data-rv>No son productos sueltos que hay que conectar: el turno que entra por el turnero es el mismo que cobrás, el que suma a la caja y el que aparece en el reporte.</p>
    </div>
    <div class="mods">
      ${mod(1, 'Agenda', 'Día, semana, mes y lista, con varios profesionales lado a lado. Marcás quién llegó y quién está en atención.', '<span class="bdg">Salas: desde Consultorio</span><span class="bdg">Sala de espera y TV: Clínica</span>', S.semana(), 'La agenda en vista Semana y el resumen por estado.', true)}
      ${mod(2, 'Turnero online', 'Un link propio para que tus pacientes reserven solos: eligen profesional, servicio y horario.', '', S.turneroPick(), 'El turnero público: el paciente elige con quién y cuándo.')}
      ${mod(3, 'Historia clínica y fichas', 'Cada ficha es de quien la escribe y se comparte a elección. Se exporta en PDF o Word con el membrete del consultorio.', '', S.ficha(), 'Cada ficha lleva su autor y con quién está compartida.')}
      ${mod(4, 'Planes y ejercicios', 'Planes de tratamiento sesión por sesión y ejercicios con fotos que le compartís al paciente por link.', '<span class="bdg k">Solo Kinesiología y osteopatía</span>', S.plan(), 'Un plan sesión por sesión y sus ejercicios.')}
      ${mod(5, 'Cobros online y cargos', 'Señas y pagos con Mercado Pago, a la cuenta de tu consultorio. Y cargos por ausencia cuando alguien falta sin avisar.', '', S.cobrosOnline(), 'Seña, pago completo y un cargo por ausencia pendiente.')}
      ${mod(6, 'Caja y reparto', 'La caja del día por medio de pago y el reparto entre profesionales, calculado por el sistema.', '', S.caja(false), 'La caja del día y cuánto destina cada profesional.')}
      ${mod(7, 'Reportes', 'Ingresos, turnos y pacientes, con descarga a Excel.', '', S.reportes(), 'Ingresos por mes, con descarga a Excel.')}
      ${mod(8, 'Portal del paciente', 'Tu paciente cancela, reprograma, paga y ve sus documentos. Lo puede instalar en el celular.', '', S.portal(), 'El inicio del portal, como lo ve el paciente.')}
    </div>
    <p style="margin-top:36px" data-rv><a class="tlink" href="${P}#/funcionalidades">Ver todas las funcionalidades</a></p>
  </div>
</section>

<!-- ═══════════ IMPORTAR ═══════════ -->
<section class="sec t-claro" id="importar">
  <div class="w imp">
    <div class="imp-txt">
      <p class="mono kick" data-rv="fade">¿Venís de otro sistema o de una planilla?</p>
      <h2 class="d3 rise" style="font-size:clamp(34px,4.7vw,72px)">${lines(['Importá tus pacientes', `y seguí trabajando${fin}`])}</h2>
      <p class="lead" data-rv>Subís tu planilla de Excel o CSV, indicás qué columna es cada dato y revisás todo antes de confirmar. El sistema te marca lo que falta y lo que ya estaba cargado.</p>
      <ol class="imp-steps" data-rv>
        <li><span class="n">01</span><span><b>Subís el archivo.</b> Una planilla o el export de tu sistema anterior.</span></li>
        <li><span class="n">02</span><span><b>Revisás.</b> Corregís lo que haga falta y decidís qué no importar.</span></li>
        <li><span class="n">03</span><span><b>Confirmás.</b> Si algo no quedó bien, la importación se puede deshacer.</span></li>
      </ol>
    </div>
    <div class="imp-sc" data-play>
      ${S.planilla()}
      ${S.importar()}
    </div>
  </div>
</section>

<!-- ═══════════ SITIO WEB + OFERTA LANZAMIENTO ═══════════ -->
<section class="offer t-lima" id="oferta">
  <div class="w">
    <div class="offer-g">
      <div>
        <p class="mono pill-k">Oferta lanzamiento</p>
        <h2 class="d2 rise">${lines(['Pagás el año', 'y tu sitio web', `va bonificado${fin}`])}</h2>
        <div class="offer-b">
          <div class="offer-n" data-rv="fade" role="img" aria-label="De 149.000 pesos a cero"><s>$ 149.000</s><b>$ 0</b></div>
          <p>En los planes Consultorio y Clínica, pagando el año al empezar. El Sitio es la página de tu consultorio, con turnos, servicios, profesionales y contacto: vale $&nbsp;149.000 por única vez y con la oferta queda bonificado mientras tu suscripción esté paga.</p>
        </div>
        <div class="ctas" style="margin-top:32px">
          <a class="btn ink" href="#precios" data-go-anio>Ver los precios <i>${ARR}</i></a>
          <a class="btn-g" href="#">Ver ejemplos de sitio</a>
        </div>
      </div>
      <div class="offer-site" data-rv>${S.site()}</div>
    </div>
    <ul class="lvls" data-rv>
      <li><h3>Base <span>Incluido en todos los planes</span></h3><p>Tu logo, tu nombre y los accesos para sacar turno y para ingresar.</p></li>
      <li><h3>Sitio <span>$ 149.000 por única vez</span></h3><p>Una página completa: turnos, servicios, profesionales, horarios, sedes y contacto. Elegís entre tres estilos.</p></li>
      <li><h3>Sitio PRO <span>A presupuesto</span></h3><p>Dominio propio, un tema hecho para tu consultorio y desarrollo a medida.</p></li>
    </ul>
    <p class="small" style="margin-top:26px;color:var(--ink2)">Oferta válida <span class="todo">del [fecha de inicio] al [fecha de fin]</span>. Condiciones en www.consultorio-online.com/condiciones.</p>
  </div>
</section>

<!-- ═══════════ SEGURIDAD ═══════════ -->
<section class="sec t-navy sgd" id="seguridad">
  <div class="pat-clip">${pat('trama', 1600, 1100, { cx: .03, cy: 1.03, R: .64, dens: 22, cls: 'only-d' })}${pat('trama', 800, 1060, { cx: .98, cy: .1, R: .5, dens: 20, cls: 'only-m' })}</div>
  <div class="w sgd-g rel">
    <div class="sgd-hd">
      <p class="mono kick" data-rv="fade">Seguridad y datos</p>
      <h2 class="d2 rise" style="font-size:clamp(36px,5vw,76px)">${lines(['Los datos de', 'tus pacientes,', `cuidados${fin}`])}</h2>
      <p class="lead" data-rv>La información de salud es sensible. Te contamos qué hacemos para cuidarla, con palabras simples.</p>
      <p data-rv><a class="tlink" href="${P}#/seguridad">Ver seguridad en detalle</a></p>
    </div>
    <ol class="rows thin sgd-rows">
      ${[['Cada consultorio, aislado', 'Los datos de un consultorio no se mezclan con los de otro: la separación está en la base de datos.'],
        ['La historia clínica la ve quien atiende', 'Secretaría y administración manejan la agenda y los datos de contacto, sin entrar a la historia clínica.'],
        ['Verificación en dos pasos', 'Para las cuentas del consultorio: además de la contraseña, un código desde el celular.'],
        ['Nada se borra por error', 'Lo que eliminás se archiva y se puede restaurar desde Configuración.'],
        ['Tus datos son tuyos', 'Exportás los datos de tu consultorio cuando quieras.'],
        ['Conexión cifrada y copias de seguridad', 'HTTPS en todo el sitio, datos guardados cifrados por nuestro proveedor de base de datos y copias de seguridad periódicas.'],
      ].map(([h, p], i) => `<li class="row" data-rv style="--i:${i}"><span class="n">0${i + 1}</span><h3>${h}</h3><p>${p}</p></li>`).join('')}
    </ol>
  </div>
</section>

<!-- ═══════════ PRECIOS ═══════════ -->
<section class="sec t-claro pr" id="precios">
  <div class="w">
    <div class="pr-hd">
      <h2 class="d1 rise">${lines([`Precios${fin}`])}</h2>
      ${priceCtl()}
    </div>
    ${priceRows()}
    ${priceLegal()}
    <p style="margin-top:28px" data-rv><a class="tlink" href="${P}#/precios">Comparar los planes en detalle</a></p>
  </div>
</section>

<!-- ═══════════ CÓMO EMPEZÁS ═══════════ -->
<section class="sec t-sky how" id="empezar">
  <div class="pat-clip">${pat('cadena', 1600, 460, { y: .78, k: 1.5, ecos: 7, rot: -5 })}</div>
  <div class="w rel">
    <div class="sec-hd">
      <p class="mono kick" data-rv="fade">Cómo empezás</p>
      <h2 class="d2 rise">${lines([`Empezás en tres pasos${fin}`])}</h2>
    </div>
    <ol class="steps">
      <li data-rv style="--i:0"><span class="n" aria-hidden="true">1</span><h3>Creás tu cuenta.</h3><p>Elegís el tipo de consultorio y el plan. Son 14 días gratis, sin tarjeta.</p></li>
      <li data-rv style="--i:1"><span class="n" aria-hidden="true">2</span><h3>Cargás tu consultorio.</h3><p>Servicios, horarios y profesionales. Si ya tenés pacientes en una planilla, los importás.</p></li>
      <li data-rv style="--i:2"><span class="n" aria-hidden="true">3</span><h3>Compartís tu turnero.</h3><p>Le pasás el link a tus pacientes y empiezan a reservar. Si querés, sumás tu sitio web.</p></li>
    </ol>
  </div>
</section>

<!-- ═══════════ PREGUNTAS ═══════════ -->
<section class="sec t-app" id="preguntas">
  <div class="w qa">
    <div class="qa-hd">
      <p class="mono kick" data-rv="fade">Preguntas</p>
      <h2 class="d3 rise" style="font-size:clamp(34px,4.6vw,70px)">${lines(['Lo que más', `nos preguntan${fin}`])}</h2>
      <p class="body" data-rv>¿Tenés otra duda? <a class="tlink" href="#">Escribinos</a> o entrá al <a class="tlink" href="#">centro de ayuda</a>.</p>
    </div>
    ${faq([
      ['¿Necesito tarjeta para probar?', 'No. Todos los planes tienen 14 días gratis y no te pedimos medio de pago.'],
      ['¿Sirve si mi consultorio no es de kinesiología?', 'Sí. Con el tipo Clínica general tenés agenda, turnos online, pacientes, historia clínica, cobros y reportes. El tipo Kinesiología y osteopatía suma planes de tratamiento, ejercicios y terapia manual.'],
      ['¿Cómo reservan turno mis pacientes?', 'Desde el link de tu consultorio: eligen profesional, servicio y horario. Si lo activás, pagan la seña con Mercado Pago.'],
      ['¿Quién ve la historia clínica?', 'Quien atiende. Secretaría y administración manejan la agenda y los datos de contacto, sin entrar a la historia clínica.'],
      ['¿Puedo traer mis pacientes de otro sistema?', 'Sí. Importás una planilla de Excel o CSV, revisás los datos antes de confirmar y, si hace falta, deshacés la importación.'],
      ['¿Puedo cambiar de plan?', 'Sí. Si pasás a un plan con menos usuarios, elegís quiénes dejan de tener acceso. Nadie se borra.'],
      ['¿Puedo llevarme mis datos?', 'Sí. Desde Configuración exportás los datos de tu consultorio.'],
    ])}
  </div>
</section>

<!-- ═══════════ CIERRE ═══════════ -->
<section class="end t-sky grain" id="cierre">
  <div class="pat-clip">${pat('bruma', 1600, 900, { fx: .72, fy: .5, cls: 'only-d' })}${pat('bruma', 800, 1300, { fx: .62, fy: .2, cls: 'only-m' })}</div>
  <div class="end-in w">
    <div class="fx-a1">${S.LOGO()}</div>
    <h2 class="d1 rise">${lines(['Probalo', `14 días gratis${fin}`])}</h2>
    <div class="end-b" data-rv>
      <p class="lead">En todos los planes y sin tarjeta. Si venís de otro sistema o de una planilla, importás tus pacientes y seguís trabajando.</p>
      ${cta('Crear mi cuenta', '#top')}
      <a class="btn-g" href="#precios">Ver precios</a>
    </div>
  </div>
</section>
</main>
${footer({ func: P + '#/funcionalidades', precios: P + '#/precios', seg: P + '#/seguridad', cons: P + '#/consultorios', kine: P + '#/para/kinesiologia', gen: P + '#/para/general', sitio: '#oferta' })}
`;

/** Isla de la home (iría a producción, diferida): la tira de «Un día», el reloj y dos atajos. */
export const js = `
(() => {
  const d = document, root = d.documentElement, $ = (s, c = d) => c.querySelector(s), $$ = (s, c = d) => [...c.querySelectorAll(s)];
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), ease = (t) => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const motion = getComputedStyle(root).getPropertyValue("--motion").trim() !== "0";
  // Módulos: en escritorio alcanza con pasar el mouse.
  $$(".md-row").forEach((l) => l.addEventListener("mouseenter", () => { const i = d.getElementById(l.htmlFor); if (i && innerWidth > 899) i.checked = true; }));
  // La oferta lleva a los precios en modo anual.
  $$("[data-go-anio]").forEach((a) => a.addEventListener("click", () => { const c = $("[data-bill]"); if (c) c.checked = false; }));

  const day = $(".day"); if (!day || !motion) return;
  const track = $(".day-track", day), pns = $$(".pn", track), sc = pns.filter((p) => p.hasAttribute("data-scrub")), segs = $$(".day-prog i", day), n = pns.length;
  const hh = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(Math.round(m) % 60).padStart(2, "0");
  const clocks = sc.map((p) => $$("[data-clock]", p).map((el) => [el, ...el.dataset.clock.split(",").map(Number)]));
  const setP = (i, p) => { sc[i].style.setProperty("--p", p.toFixed(3)); clocks[i].forEach(([el, a, b]) => { const t = hh(a + Math.floor((b - a) * clamp(p * 1.25))); if (el.textContent !== t) el.textContent = t; }); };
  let mode = "", raf = 0;
  // Cada panel: 1 de viaje + 1,1 de escena. La sección mide eso en pantallas.
  const MOVE = 1, PLAY = 1.15, HEAD = .3, U = HEAD + (n - 1) * (MOVE + PLAY) + .2;
  function layout() {
    const m = innerWidth >= 900 && innerHeight >= 620 ? "hz" : innerHeight >= 600 ? "deck" : "";
    if (m !== mode) { root.classList.remove("hz", "deck"); if (m) root.classList.add(m); mode = m; track.style.transform = ""; sc.forEach((p, i) => { p.style.removeProperty("--e"); setP(i, m ? 0 : 1); }); }
    day.style.height = mode === "hz" ? (U * .62 + 1) * innerHeight + "px" : "";
    upd();
  }
  function upd() {
    raf = 0;
    if (mode === "hz") {
      const r = day.getBoundingClientRect(), q = clamp(-r.top / (r.height - innerHeight)), t = q * U - HEAD; let x = 0;
      sc.forEach((pn, i) => { const s = i * (MOVE + PLAY), mv = ease(clamp((t - s) / MOVE)); x += mv; pn.style.setProperty("--e", mv.toFixed(3)); const p = clamp((t - s - MOVE * .55) / (PLAY + MOVE * .3)); setP(i, p); if (segs[i]) segs[i].style.setProperty("--f", p.toFixed(3)); });
      track.style.transform = "translate3d(" + (-x * innerWidth).toFixed(1) + "px,0,0)";
    } else if (mode === "deck") {
      const vh = innerHeight;
      sc.forEach((pn, i) => { const hold = pn.nextElementSibling, top = hold.getBoundingClientRect().top - pn.offsetHeight; setP(i, clamp((vh * .3 - top) / (vh * .3 + hold.offsetHeight * .8))); });
    }
  }
  const req = () => { if (!raf) raf = requestAnimationFrame(upd); };
  addEventListener("scroll", req, { passive: true }); addEventListener("resize", layout); layout();
})();`;

/** Solo del prototipo: el conmutador de titulares. */
export const proto = `
(() => {
  const hero = document.querySelector(".hero"), bs = [...document.querySelectorAll(".alt-ctl button")], h1 = hero.querySelector(".d1");
  bs.forEach((b) => b.addEventListener("click", () => {
    hero.dataset.alt = b.dataset.alt; bs.forEach((x) => x.setAttribute("aria-pressed", x === b));
    h1.classList.remove("in"); void h1.offsetWidth; h1.classList.add("in");
  }));
})();`;

export const build = (kit) => head('Landing home v2', kit, css) + body() + `<script>${ISLAND}</script>\n<script>${js}</script>\n<script>/* Solo prototipo */${proto}</script>\n</body>\n</html>\n`;

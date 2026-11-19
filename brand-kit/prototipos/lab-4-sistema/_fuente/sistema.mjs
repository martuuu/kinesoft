// LAB-4 · sistema.html — el sistema visual, navegable. Lo usan quien arma una pieza de redes y quien construye la landing.
import { pat } from './patterns.mjs';
import * as S from './scenes.mjs';
import { ARR, CHECK, fin, cta, head, defs } from './parts.mjs';

const SEC = [['idea', 'La idea'], ['color', 'Color'], ['tipo', 'Tipografía'], ['logo', 'Logo en movimiento'], ['patrones', 'Patrones'], ['escenas', 'Escenas de producto'], ['movimiento', 'Movimiento'], ['carga', 'Carga'], ['copy', 'Copy'], ['redes', 'Piezas de redes'], ['tokens', 'Para desarrollo']];

export const css = `
body{background:var(--bg-claro);color:var(--navy-900)}
.t-claro{--fin:var(--sky-700)}
code{font-family:var(--mono);font-size:.86em;background:rgba(15,30,51,.06);padding:1px 6px;border-radius:6px;letter-spacing:-.01em}
.t-navy code,.t-sky code{background:rgba(255,255,255,.12)}
/* ── Estructura ────────────────────────────────────────────────────────── */
.cover{position:relative;padding:clamp(72px,9vw,120px) var(--gut) clamp(56px,7vw,88px);overflow:hidden}
.cover-in{position:relative;display:grid;gap:26px;justify-items:start}
.cover .lg{--m:clamp(64px,7vw,92px);filter:drop-shadow(0 18px 40px rgba(6,14,40,.4))}
.cover .d1{margin-left:-.04em}
.cover .lead{color:#fff;max-width:32em}
.who{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;width:100%;max-width:920px;margin-top:10px}
.who a{display:grid;gap:8px;padding:20px 22px;border-radius:22px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);transition:background var(--t-ui)}
.who a:hover{background:rgba(255,255,255,.2)}
.who b{font-size:20px;letter-spacing:-.03em}
.who span{font-size:15px;color:var(--ink2);line-height:1.45}
.lay{display:grid;grid-template-columns:230px minmax(0,1fr);gap:0 clamp(28px,4vw,64px);padding:0 var(--gut);max-width:1500px;margin-inline:auto}
.toc{position:sticky;top:0;align-self:start;height:100vh;padding:34px 0;display:flex;flex-direction:column;gap:2px;overflow:auto}
.toc .logo{margin-bottom:22px;--logo-2:var(--sky-700)}
.toc a:not(.logo){display:flex;gap:12px;align-items:baseline;padding:7px 0;font-size:15px;font-weight:600;color:var(--navy-500);transition:color .2s}
.toc a:not(.logo):hover{color:var(--sky-700)}
.toc a span{font-family:var(--mono);font-size:11px;color:var(--navy-300);width:20px}
.ss{padding:clamp(56px,7vw,96px) 0;border-top:3px solid var(--navy-900)}
.ss:first-child{border-top:0}
.ss-h{display:grid;gap:16px;max-width:54em;margin-bottom:40px}
.ss-h .mono{color:var(--sky-700);font-weight:700}
.ss h3{font-size:clamp(21px,2.1vw,27px);font-weight:800;letter-spacing:-.035em;line-height:1.12;margin:44px 0 16px}
.ss h3:first-child{margin-top:0}
.ss p.t{font-size:17px;line-height:1.52;color:var(--navy-500);max-width:46em;text-wrap:pretty}
.ss p.t+p.t{margin-top:10px}
.ss p.t b,.rules b{color:var(--navy-900)}
.g2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.g3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.g4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
.box{border-radius:22px;border:1px solid rgba(15,30,51,.1);background:#fff;overflow:hidden}
.box-b{padding:16px 18px 18px;display:grid;gap:6px}
.box-b b{font-size:17px;letter-spacing:-.02em}
.box-b p{font-size:14.5px;line-height:1.45;color:var(--navy-500)}
.cap{font-family:var(--mono);font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--navy-300)}
.rules{display:grid;gap:0;border-top:1px solid var(--rule);max-width:60em;counter-reset:r}
.rules li{display:grid;grid-template-columns:38px minmax(0,1fr);gap:6px;padding:13px 0;border-bottom:1px solid var(--rule);font-size:16.5px;line-height:1.48;color:var(--navy-500);counter-increment:r}
.rules li::before{content:counter(r,decimal-leading-zero);font-family:var(--mono);font-size:12px;color:var(--sky-700);font-weight:700;padding-top:4px}
.tb{width:100%;border-collapse:collapse;font-size:15.5px}
.tb th{font-family:var(--mono);font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--navy-300);font-weight:500;text-align:left;padding:0 14px 10px 0;border-bottom:1px solid var(--navy-900);white-space:nowrap}
.tb td{padding:12px 14px 12px 0;border-bottom:1px solid var(--rule);vertical-align:top;line-height:1.45;color:var(--navy-500)}
.tb td:first-child{color:var(--navy-900);font-weight:700}
.tbw{overflow-x:auto}
.si{color:#1b704b;font-weight:700}.no{color:#b3261e;font-weight:700}
.idea{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 32px;margin-top:8px}
.idea li{border-top:3px solid var(--navy-900);padding-top:16px;display:grid;gap:8px;align-content:start}
.idea b{font-size:22px;font-weight:800;letter-spacing:-.04em;line-height:1.1}
.idea p{font-size:16px;line-height:1.48;color:var(--navy-500)}
/* ── Color ─────────────────────────────────────────────────────────────── */
.ramp{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);border-radius:16px;overflow:hidden;margin-bottom:10px}
.ramp i{font-style:normal;height:84px;padding:10px;display:flex;flex-direction:column;justify-content:flex-end;font-family:var(--mono);font-size:10.5px;line-height:1.3;background:var(--c);color:var(--k,#0f1e33)}
.ramp i b{font-weight:700}
.bgs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.bgc{border-radius:22px;overflow:hidden;border:1px solid rgba(15,30,51,.1);display:grid;grid-template-rows:auto 1fr;background:#fff}
.bgc-s{position:relative;height:190px;padding:16px;display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start}
.bgc-s.t-claro,.bgc-s.t-app{--logo-2:var(--sky-700)}
.bgc-s .logo{font-size:15px}.bgc-s .logo .lg{--m:26px}
.bgc-s strong{font-size:27px;font-weight:800;letter-spacing:-.05em;line-height:.95}
.bgc dl{padding:14px 16px 16px;display:grid;gap:8px;font-size:14px;line-height:1.4}
.bgc dt{font-family:var(--mono);font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--navy-300)}
.bgc dd{margin:0;color:var(--navy-500)}
/* ── Tipografía ────────────────────────────────────────────────────────── */
.ty{display:grid;grid-template-columns:150px minmax(0,1fr);gap:8px 24px;align-items:baseline;padding:20px 0;border-bottom:1px solid var(--rule)}
.ty .cap{line-height:1.6;text-transform:none;letter-spacing:0;font-size:11.5px}
.ty .cap b{display:block;color:var(--navy-900);font-size:12.5px}
/* ── Logo: fichas con escenario ───────────────────────────────────────── */
.stage{position:relative;min-height:210px;display:grid;place-items:center;padding:22px;background:var(--bg-app);container-type:inline-size;--w1:#0f1e33;--w2:#1f4fbe;--lime-ui:#8ecc30}
.stage.dk{background:var(--navy-900);color:#fff;--w1:#fff;--w2:#b5cfec;--lime-ui:#c8f564}
.stage .lg{--m:96px;filter:drop-shadow(0 10px 24px rgba(31,79,190,.28))}
.fic .box-b{gap:8px}
.fic .k{display:flex;justify-content:space-between;align-items:center;gap:8px}
.fic .k b{font-family:var(--mono);font-size:12px;padding:3px 9px;border-radius:999px;background:var(--navy-900);color:#fff;letter-spacing:.02em}
.rep{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;color:var(--sky-700);padding:5px 10px;border-radius:999px;border:1.5px solid rgba(31,79,190,.3)}
.rep:hover{background:var(--sky-700);color:#fff;border-color:var(--sky-700)}
.a4-row{display:flex;align-items:center;gap:22px;flex-wrap:wrap;justify-content:center}
.a4-in{display:inline-flex;align-items:center;gap:9px;font-size:14px;font-weight:600;color:var(--navy-500);padding:9px 14px 9px 11px;border:1px solid rgba(15,30,51,.14);border-radius:999px;background:#fff;--ld-dot:var(--lime-500)}
.a4-in .ld{color:var(--sky-700);--m:20px;filter:none}
/* A5 / A6 · apertura y cierre de video (de LAB-1, sin cambios de tiempos). */
.reel{container-type:size;position:relative;width:100%;aspect-ratio:16/9;border-radius:12px;overflow:hidden;--u:18cqmin;--S:1.8333;isolation:isolate}
.reel-in,.vid,.ring,.scn{position:absolute;inset:0}
.vid,.ring{inset:1px;border-radius:11px}
.vid{display:grid;place-items:center;align-content:center;gap:2.4cqmin;color:rgba(255,255,255,.62);font-family:var(--mono);font-size:max(10px,3.2cqmin);letter-spacing:.08em;text-transform:uppercase;background:radial-gradient(60% 80% at 22% 20%,rgba(94,146,204,.34),transparent 70%),radial-gradient(50% 70% at 84% 86%,rgba(31,79,190,.4),transparent 70%),repeating-linear-gradient(115deg,rgba(255,255,255,.03) 0 2px,transparent 2px 15px),#0f1e33}
.vid svg{width:9cqmin;height:9cqmin;opacity:.75}
.ring{background:radial-gradient(circle at calc(50% + 6.27cqmin) 50%,transparent calc(var(--r2)*1cqmax - 1px),#c8f564 calc(var(--r2)*1cqmax),#c8f564 calc(var(--r1)*1cqmax),transparent calc(var(--r1)*1cqmax + 1px))}
.scn{display:grid;place-items:center;background:var(--bg-app);-webkit-mask-image:radial-gradient(circle at calc(50% + 6.27cqmin) 50%,transparent calc(var(--r1)*1cqmax - 1px),#000 calc(var(--r1)*1cqmax));mask-image:radial-gradient(circle at calc(50% + 6.27cqmin) 50%,transparent calc(var(--r1)*1cqmax - 1px),#000 calc(var(--r1)*1cqmax))}
.rl-lock{display:grid;grid-template-columns:var(--u) 1fr;column-gap:calc(var(--u)*.34);align-items:center}
.tilebox{position:relative;width:var(--u);height:var(--u)}
.field{position:absolute;inset:0;border-radius:calc(var(--u)*14/48);background:linear-gradient(135deg,#1f4fbe,#5e92cc);box-shadow:0 .5cqmin 1.6cqmin rgba(31,79,190,.3)}
.tilebox .lg{position:absolute;inset:0;width:100%;height:100%;filter:none}
.lock-wm{min-width:0;overflow:hidden;white-space:nowrap}
.wmk{display:block;font-size:calc(var(--u)*.6);padding:.2em .06em .2em 0;font-weight:700;letter-spacing:-.025em;line-height:1;color:#0f1e33}
.wmk span{font-weight:500;color:#1f4fbe}
.reel-url{position:absolute;left:0;right:0;top:calc(50% + var(--u)*.5 + 4.6cqmin);text-align:center;font-family:var(--mono);font-size:max(9px,calc(var(--u)*.235));letter-spacing:.04em;color:#3a4d6c}
@keyframes field-in{0%{scale:13;animation-timing-function:cubic-bezier(.7,0,.2,1)}74%{scale:.93;animation-timing-function:var(--e-calma)}100%{scale:1}}
@keyframes iris-r1{0%{--r1:0}100%{--r1:66}}
@keyframes iris-r2{0%{--r2:0}100%{--r2:66}}
@keyframes toma-aire{0%{scale:1}100%{scale:.8}}
@keyframes aparece{0%{opacity:0}100%{opacity:1}}
.fx-a5 .rl-lock{grid-template-columns:var(--u) 0fr;column-gap:0;scale:var(--S)}
.fx-a5 .lock-wm,.fx-a5 .reel-url{display:none}
.fx-a5.play .field{animation:field-in .85s linear 1.5s both}
.fx-a5.play .lg{animation:pen-a 1.2s .34s both}
.fx-a5.play .lg-dot{animation:dot-in .3s var(--e-resorte) .12s both,dot-pop .55s var(--e-calma) 1.46s,toma-aire .32s var(--e-calma) 2.36s forwards}
.fx-a5.play .lg-halo{animation:halo-out .9s var(--e-salida) 1.5s}
.fx-a5.play .reel-in{animation:iris-r1 .85s cubic-bezier(.72,0,.22,1) 2.66s both,iris-r2 .85s cubic-bezier(.72,0,.22,1) 2.84s both}
@keyframes cierre-r2{0%{--r2:66}100%{--r2:0}}
@keyframes cierre-r1{0%{--r1:66;animation-timing-function:cubic-bezier(.62,0,.2,1)}78%{--r1:1.361;animation-timing-function:step-end}99.9%{--r1:1.361}100%{--r1:0}}
@keyframes c-abraza{0%{stroke-dasharray:.01 200;stroke-dashoffset:-26.18px;stroke-opacity:0}6%{stroke-opacity:1}100%{stroke-dasharray:52.36 200;stroke-dashoffset:0px;stroke-opacity:1}}
@keyframes lock-abre{0%{grid-template-columns:var(--u) 0fr;column-gap:0px;scale:var(--S)}100%{grid-template-columns:var(--u) 1fr;column-gap:calc(var(--u)*.34);scale:1}}
@keyframes wm-sale{0%{translate:-22% 0;opacity:0}55%{opacity:1}100%{translate:0 0;opacity:1}}
@keyframes url-sube{0%{opacity:0;translate:0 60%}100%{opacity:1;translate:0 0}}
.fx-a6.play .reel-in{animation:cierre-r2 .8s cubic-bezier(.62,0,.3,1) .2s both,cierre-r1 1.15s linear .28s both}
.fx-a6.play .lg-dot{animation:aparece .01s linear 1.15s both,dot-pop .55s var(--e-calma) 1.2s,dot-pop .6s var(--e-calma) 3.95s}
.fx-a6.play .lg-c{animation:c-abraza .85s var(--e-trazo) 1.3s both}
.fx-a6.play .field{animation:field-in .85s linear 2.05s both}
.fx-a6.play .rl-lock{animation:lock-abre .9s cubic-bezier(.6,0,.2,1) 2.72s both}
.fx-a6.play .wmk{animation:wm-sale .9s cubic-bezier(.5,0,.2,1) 2.76s both}
.fx-a6.play .reel-url{animation:url-sube .6s var(--e-salida) 3.5s both}
.fx-a6.play .lg-halo{animation:halo-out 1s var(--e-salida) 3.98s}
/* C1 · el punto escribe / C2 · la O encendida. */
.wm1{position:relative;display:inline-block;font-size:clamp(22px,9.4cqw,64px);line-height:1.15;letter-spacing:-.03em;white-space:nowrap;padding-right:.36em}
.wm1-txt{display:inline-block;clip-path:inset(-25% calc((100 - var(--wp))*1%) -25% -3%)}
.wm1-txt b{font-weight:700;color:var(--w1)}.wm1-txt span{font-weight:500;color:var(--w2)}
.wm1-dot{position:absolute;left:calc((100% - .36em)*var(--wp)/100 + .1em);bottom:.245em;width:.2em;height:.2em;border-radius:50%;background:var(--lime-ui)}
@keyframes c1-escribe{0%{--wp:0;animation-timing-function:cubic-bezier(.55,0,.3,1)}52%{--wp:64.4;animation-timing-function:cubic-bezier(.6,0,.25,1)}92%{--wp:101.2;animation-timing-function:var(--e-calma)}100%{--wp:100}}
@keyframes c1-pop{0%{scale:1}30%{scale:1.3}60%{scale:.94}100%{scale:1}}
.fx-c1.play .wm1{animation:c1-escribe 2.1s .5s both}
.fx-c1.play .wm1-dot{animation:dot-in .34s var(--e-resorte) .12s both,c1-pop .8s var(--e-calma) 2.62s}
.wm2{display:block;width:5.2em;max-width:100%;font-size:clamp(34px,15.4cqw,84px);line-height:.95;letter-spacing:-.04em;text-align:left}
.wm2-l1{font-weight:700;color:var(--w1);white-space:nowrap}.wm2-l1 span{display:inline-block}
.wm2-l2{font-weight:500;color:var(--w2);display:flex;white-space:nowrap}
.wm2-ow{position:relative;display:inline-block}
.wm2-o{display:inline-block;-webkit-mask-image:conic-gradient(from -40deg at .3825em .454em,#000 var(--ang),transparent 0);mask-image:conic-gradient(from -40deg at .3825em .454em,#000 var(--ang),transparent 0)}
.wm2-ow i{position:absolute;left:.3825em;top:.454em;width:.19em;height:.19em;margin:-.095em 0 0 -.095em;border-radius:50%;background:var(--lime-ui)}
.wm2-rest{display:inline-block;clip-path:inset(-25% -4% -25% 0)}.wm2-rest span{display:inline-block}
@keyframes letra{0%{opacity:0;translate:0 .32em;font-weight:200}35%{opacity:1}100%{opacity:1;translate:0 0;font-weight:700}}
@keyframes o-barre{0%{--ang:0deg}100%{--ang:360deg}}
@keyframes resto-sale{0%{translate:-104% 0}100%{translate:0 0}}
.fx-c2.play .wm2-l1 span{animation:letra .78s var(--e-salida) calc(var(--i)*46ms + .1s) both}
.fx-c2.play .wm2-ow i{animation:dot-in .36s var(--e-resorte) .92s both,c1-pop .8s var(--e-calma) 2.72s}
.fx-c2.play .wm2-o{animation:o-barre .7s var(--e-trazo) 1.16s both}
.fx-c2.play .wm2-rest span{animation:resto-sale .7s var(--e-salida) 1.66s both}
/* ── Patrones: marcos con texto encima ────────────────────────────────── */
.pal{display:inline-flex;gap:4px;padding:4px;border-radius:999px;background:rgba(15,30,51,.07);margin-bottom:16px}
.pal button{height:36px;padding:0 16px;border-radius:999px;font-size:14px;font-weight:700;color:var(--navy-500)}
.pal button[aria-pressed="true"]{background:var(--navy-900);color:#fff}
.pf{position:relative;aspect-ratio:16/9;border-radius:22px;overflow:hidden;container-type:inline-size;isolation:isolate}
.pf-in{position:absolute;inset:0;padding:5cqw;display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start}
.pf .logo{font-size:3.3cqw;gap:1.9cqw;color:var(--ink);--logo-2:var(--ink3)}.pf .logo .lg{--m:5.6cqw}
.pf strong{font-size:7cqw;font-weight:800;letter-spacing:-.055em;line-height:.94;max-width:9.5em;color:var(--ink);display:block}
.pf small{display:block;font-family:var(--mono);font-size:max(9px,1.9cqw);letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);margin-bottom:1.6cqw}
.pf .velo{--velo:var(--p-bgat)}
.pf-cap{display:flex;justify-content:space-between;gap:10px;align-items:baseline;flex-wrap:wrap;padding:12px 4px 0}
.pf-cap b{font-size:18px;letter-spacing:-.025em}
.pf-cap span{font-size:14px;color:var(--navy-500)}
.pf.sq{aspect-ratio:1}
.pf.po{aspect-ratio:4/5}
.pf.po strong{font-size:10.6cqw}.pf.po small{font-size:max(9px,2.9cqw)}.pf.po .logo{font-size:5cqw}.pf.po .logo .lg{--m:8.6cqw}
.pf .ley2{position:absolute;left:0;right:0;bottom:0;background:#0a1626;color:#fff;font-size:max(6px,2.25cqw);font-weight:700;text-transform:uppercase;text-align:center;padding:2.2cqw 3cqw;line-height:1.25;letter-spacing:.01em}
.pf .safe{position:absolute;inset:0 3.15cqw;border-inline:1px dashed rgba(255,255,255,.5);pointer-events:none}
.pf .chipl{display:inline-block;background:var(--lime-300);color:var(--navy-900);font-size:3.6cqw;font-weight:800;padding:1.4cqw 3cqw;border-radius:99px;margin-bottom:3cqw;letter-spacing:-.02em}
.old-grain{position:absolute;inset:0;width:100%;height:100%}
.pz{width:100%;margin-top:auto}.pz .cj{zoom:.6}
/* ── Escenas ───────────────────────────────────────────────────────────── */
.esc{position:relative;border-radius:26px;background:var(--bg-app);padding:44px 28px;display:grid;place-items:center}
.esc .ag{width:100%;max-width:640px}
.esc .card{box-shadow:0 1px 2px rgba(15,30,51,.05),0 18px 44px rgba(15,30,51,.14)}
.note-l{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 28px;margin-top:18px}
.note-l li{display:grid;grid-template-columns:26px minmax(0,1fr);gap:8px;font-size:15.5px;line-height:1.45;color:var(--navy-500)}
.note-l i{font-style:normal;width:22px;height:22px;border-radius:50%;background:var(--navy-900);color:#fff;font-family:var(--mono);font-size:11px;display:grid;place-items:center;margin-top:1px}
.tags{display:flex;flex-wrap:wrap;gap:6px}
.tags .tag{font-size:12px;padding:4px 11px}
/* ── Movimiento ────────────────────────────────────────────────────────── */
.dur{display:grid;gap:10px}
.dur li{display:grid;grid-template-columns:150px 70px minmax(0,1fr);gap:14px;align-items:center;font-size:15px}
.dur code{justify-self:start}
.dur u{display:block;height:10px;border-radius:5px;background:rgba(31,79,190,.12);position:relative;overflow:hidden;text-decoration:none}
.dur u::after{content:"";position:absolute;inset:0;background:var(--sky-700);border-radius:5px;transform-origin:0 50%}
.mv.play .dur u::after{animation:dur-f var(--d) linear both}
@keyframes dur-f{from{transform:scaleX(0)}to{transform:scaleX(1)}}
.eas{display:grid;gap:12px}
.eas li{display:grid;grid-template-columns:150px minmax(0,1fr);gap:14px;align-items:center;font-size:14.5px;color:var(--navy-500)}
.eas u{display:block;height:28px;border-radius:14px;background:rgba(31,79,190,.08);position:relative;text-decoration:none}
.eas u::after{content:"";position:absolute;left:4px;top:4px;width:20px;height:20px;border-radius:50%;background:var(--sky-700)}
.eas li.pt u::after{background:var(--lime-500)}
.mv.play .eas u::after{animation:eas-m 1.3s var(--e) .1s both}
@keyframes eas-m{from{left:4px}to{left:calc(100% - 24px)}}
/* ── Carga: botones de la app con A4 ───────────────────────────────────── */
.ab{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:44px;padding:0 18px;border-radius:12px;font-size:15px;font-weight:600;background:var(--sky-700);color:#fff;border:1px solid transparent;white-space:nowrap;transition:background var(--t-micro),transform var(--t-micro);--ld-dot:var(--lime-300)}
.ab:hover{background:var(--sky-800)}.ab:active{transform:scale(.98)}
.ab.sec{background:#fff;color:var(--navy-900);border-color:rgba(15,30,51,.18);--ld-dot:var(--lime-500)}.ab.sec:hover{background:var(--sky-50)}
.ab.sec .ld{color:var(--sky-700)}
.ab.sm{height:34px;padding:0 12px;font-size:13.5px;border-radius:10px;gap:6px}
.ab.ic{width:44px;padding:0}
.ab svg:not(.ld){width:18px;height:18px}
.ab .ld{--m:18px}.ab.sm .ld{--m:15px}
.ab[aria-busy="true"]{pointer-events:none;cursor:progress}
.ab[disabled]{opacity:.42;cursor:not-allowed;pointer-events:none}
.btn[aria-busy="true"]{pointer-events:none}.btn[aria-busy="true"]>i{background:transparent;color:inherit}.btn .ld{--m:22px}
.btn[disabled]{opacity:.42;pointer-events:none}
.btn>i svg.ld{width:22px;height:22px}
.mx{width:100%;border-collapse:separate;border-spacing:0}
.mx th{font-family:var(--mono);font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--navy-300);font-weight:500;text-align:left;padding:0 16px 12px 0}
.mx td{padding:12px 16px 12px 0;border-top:1px solid var(--rule);vertical-align:middle}
.mx td:first-child{font-size:15px;font-weight:700;white-space:nowrap}
.win{border-radius:16px;overflow:hidden;border:1px solid rgba(15,30,51,.12);background:#fff}
.win-t{display:flex;align-items:center;gap:12px;padding:10px 14px;border-bottom:1px solid var(--line);font-size:13px;font-weight:600;color:var(--navy-500)}
.win-t .lg{--m:26px}
.win-t span.on{color:var(--navy-900);font-weight:700}
.nvb{position:relative;height:3px;background:rgba(31,79,190,.1)}
.nvb i{position:absolute;left:0;top:0;bottom:0;background:var(--sky-700);border-radius:0 2px 2px 0;animation:nvb 2.6s cubic-bezier(.15,.7,.2,1) infinite}
.nvb i::after{content:"";position:absolute;right:-4px;top:-2.5px;width:8px;height:8px;border-radius:50%;background:var(--lime-500);box-shadow:0 0 0 3px rgba(142,204,48,.25)}
@keyframes nvb{0%{width:0;opacity:1}70%{width:86%;opacity:1}88%{width:100%;opacity:1}100%{width:100%;opacity:0}}
.win-b{padding:18px 16px;display:grid;gap:10px;min-height:120px}
.sk{height:12px;border-radius:6px;background:rgba(15,30,51,.07)}
.pgl{display:grid;place-items:center;gap:12px;min-height:150px;font-size:14px;font-weight:600;color:var(--navy-500)}
.pgl .lg{--m:52px;filter:drop-shadow(0 8px 20px rgba(31,79,190,.3))}
/* ── Copy ──────────────────────────────────────────────────────────────── */
.ba{display:grid;gap:0;border-top:1px solid var(--navy-900)}
.ba li{display:grid;grid-template-columns:minmax(0,1fr) 30px minmax(0,1fr) minmax(0,1.1fr);gap:14px;align-items:baseline;padding:14px 0;border-bottom:1px solid var(--rule);font-size:16px;line-height:1.4}
.ba s{color:var(--navy-300);text-decoration-color:#b3261e;text-decoration-thickness:2px}
.ba svg{width:16px;height:16px;color:var(--sky-700);transform:translateY(2px)}
.ba b{font-weight:700}
.ba em{font-style:normal;font-size:14px;color:var(--navy-500)}
.voc{display:flex;flex-wrap:wrap;gap:8px}
.voc li{font-size:14.5px;padding:7px 13px;border-radius:999px;background:#fff;border:1px solid rgba(15,30,51,.12)}
.voc li s{color:var(--navy-300)}
.voc.bad li{border-color:rgba(179,38,30,.3);color:#8c1d18;background:rgba(179,38,30,.04)}
pre{font-family:var(--mono);font-size:12.5px;line-height:1.6;background:var(--navy-900);color:#d9e6f6;border-radius:18px;padding:20px 22px;overflow-x:auto;letter-spacing:-.01em}
pre i{font-style:normal;color:#8fa0bb}
.chk{display:grid;gap:8px}
.chk li{display:grid;grid-template-columns:24px minmax(0,1fr);gap:10px;font-size:16px;line-height:1.45;color:var(--navy-500)}
.chk li::before{content:"";width:18px;height:18px;border-radius:5px;border:2px solid var(--navy-900);margin-top:3px}
.foot{padding:40px var(--gut) 60px;border-top:3px solid var(--navy-900);font-family:var(--mono);font-size:12px;color:var(--navy-300);max-width:1500px;margin-inline:auto;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
@media (max-width:1100px){.bgs{grid-template-columns:repeat(2,minmax(0,1fr))}.g4{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:899px){
  .lay{display:block;padding:0 16px}
  .toc{position:sticky;top:0;z-index:20;height:auto;flex-direction:row;gap:6px;padding:10px 16px;margin:0 -16px;background:rgba(247,250,254,.94);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-bottom:1px solid var(--rule);overflow-x:auto;scrollbar-width:none}
  .toc::-webkit-scrollbar{display:none}
  .toc .logo{display:none}
  .toc a:not(.logo){flex:none;padding:7px 12px;border-radius:999px;background:#fff;border:1px solid rgba(15,30,51,.12);font-size:13.5px;gap:6px;white-space:nowrap}
  .toc a span{width:auto}
  .who,.g2,.g3,.idea{grid-template-columns:minmax(0,1fr)}
  .idea{gap:22px}
  .bgs{grid-template-columns:minmax(0,1fr)}
  .bgc-s{height:150px}
  .ramp i{height:64px;padding:6px;font-size:8.5px}
  .ramp i span{display:none}
  .ty{grid-template-columns:minmax(0,1fr);gap:6px;padding:16px 0}
  .note-l{grid-template-columns:minmax(0,1fr)}
  .esc{padding:20px 10px}
  .esc .ag{zoom:.62;max-width:none;width:540px}
  .dur li{grid-template-columns:118px 52px minmax(0,1fr);gap:8px;font-size:13.5px}
  .eas li{grid-template-columns:110px minmax(0,1fr);gap:10px;font-size:13px}
  .ba li{grid-template-columns:minmax(0,1fr);gap:4px}
  .ba svg{display:none}
  .mx td:first-child{white-space:normal}
  .mx th,.mx td{padding-right:10px}
  .ab{height:42px;padding:0 13px;font-size:14px}.ab.ic{width:42px}
  .tb{font-size:14.5px;min-width:560px}
}
`;

const sec = (i, id, title, intro, bodyHtml) => `
<section class="ss t-claro" id="${id}">
  <header class="ss-h"><p class="mono">${String(i).padStart(2, '0')}</p><h2 class="d2" style="font-size:clamp(36px,5vw,72px)">${title}${fin}</h2><p class="lead">${intro}</p></header>
  ${bodyHtml}
</section>`;
const ramp = (rows) => `<div class="ramp">${rows.map(([n, h, k]) => `<i style="--c:${h}${k ? ';--k:#fff' : ''}"><b>${n}</b><span>${h}</span></i>`).join('')}</div>`;
const REP = `<button class="rep" type="button" data-rep><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 8a5.4 5.4 0 1 0 1.7-3.9"/><path d="M2.4 2.3v2.4h2.4"/></svg>Repetir</button>`;
const fic = (code, fx, name, stage, text, where, spec, dk) => `
  <article class="box fic ${fx}" data-anim>
    <div class="stage${dk ? ' dk' : ''}">${stage}</div>
    <div class="box-b"><div class="k"><b>${code}</b>${REP}</div><b>${name}</b><p>${text}</p><p><b style="font-size:14.5px;color:var(--navy-900)">Dónde va:</b> ${where}</p><p class="cap">${spec}</p></div>
  </article>`;
const reel = (wm) => `<div class="reel"><div class="reel-in"><div class="vid" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M10 8.2v7.6l6-3.8z" fill="currentColor"/></svg><span>acá va tu video</span></div><div class="ring" aria-hidden="true"></div><div class="scn"><div class="rl-lock" role="img" aria-label="Consultorio Online"><div class="tilebox"><div class="field"></div>${S.LOGO('', false)}</div>${wm ? '<div class="lock-wm" aria-hidden="true"><span class="wmk"><b>Consultorio</b> <span>Online</span></span></div>' : ''}</div>${wm ? '<div class="reel-url">consultorio-online.com</div>' : ''}</div></div></div>`;
const LOGOTXT = (neg) => `<span class="logo">${S.LOGO(neg ? 'neg' : '')}<span><b>Consultorio</b> <em>Online</em></span></span>`;
const pf = (id, W, Hh, o, tone, kick, title, cls = '', extra = '') => `<div class="pf ${tone} ${cls}${id === 'bruma' ? ' grain' : ''}" data-pf>${pat(id, W, Hh, o)}<div class="pf-in">${LOGOTXT(tone === 't-sky')}<div class="velo">${extra}<small>${kick}</small><strong>${title}</strong></div></div></div>`;
const bgc = (tone, name, val, logoNeg, rows) => `<article class="bgc"><div class="bgc-s ${tone}">${LOGOTXT(logoNeg)}<strong>${name}${fin}</strong></div><dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}<div><dt>Valor</dt><dd><code>${val}</code></dd></div></dl></article>`;
const ICON = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5 8 14.5 16 5.5"/></svg>';
const mxRow = (name, mk) => `<tr><td>${name}</td><td>${mk('n')}</td><td>${mk('b')}</td><td>${mk('d')}</td></tr>`;
const ab = (cls, label, busy) => (st) => st === 'b' ? `<button class="ab ${cls}" type="button" aria-busy="true">${S.LD()}${busy ? `<span>${busy}</span>` : '<span class="sr">Cargando</span>'}</button>` : `<button class="ab ${cls}" type="button"${st === 'd' ? ' disabled' : ''}${busy ? ` data-busy="${busy}"` : ' data-busy=""'}>${label}</button>`;

export const body = () => `
<body id="top">
${defs}
<header class="cover t-sky">
  <div class="pat-clip">${pat('ondas', 1600, 700, { fx: .84, fy: .4, k: 1.25, cls: 'only-d' })}${pat('ondas', 800, 1100, { fx: 1.02, fy: .3, k: 1.3, cls: 'only-m' })}</div>
  <div class="cover-in w">
    <div class="fx-a1" data-anim>${S.LOGO()}</div>
    <p class="mono kick">Consultorio Online · LAB-4 · noviembre de 2026</p>
    <h1 class="d1">Sistema visual${fin}</h1>
    <p class="lead">Las reglas que salen de lo que se eligió en los prototipos: el Sello C y sus animaciones, los cuatro fondos, los patrones, las escenas de producto, el movimiento, el indicador de carga y el tono de los textos.</p>
    <div class="who">
      <a href="#color"><b>Si armás una pieza para redes</b><span>Color, logo en movimiento, patrones, copy y la lista de control de «Piezas de redes».</span></a>
      <a href="#tipo"><b>Si construís la landing o la app</b><span>Tipografía, escenas, movimiento, carga y los tokens de «Para desarrollo».</span></a>
    </div>
  </div>
</header>
<div class="lay">
<nav class="toc" aria-label="Secciones">
  <a class="logo" href="#top">${S.LOGO()}<span><b>Sistema</b> <em>visual</em></span></a>
  ${SEC.map(([id, l], i) => `<a href="#${id}"><span>${String(i + 1).padStart(2, '0')}</span>${l}</a>`).join('')}
</nav>
<main>
${sec(1, 'idea', 'La idea', 'La C es el consultorio. El punto es lo que sigue en línea cuando el consultorio cierra: el turnero, los avisos, el portal. Todo el sistema sale de esa forma y de ese punto.', `
  <ul class="idea">
    <li><b>El producto es el protagonista.</b><p>Lo más grande de cada pieza es una pantalla real del producto, con sus rótulos de verdad. No usamos ilustraciones genéricas ni fotos de banco.</p></li>
    <li><b>Un acento, no dos.</b><p>El azul hace el trabajo. El lima es el punto: un solo foco por pieza y un solo bloque lima fuerte por página.</p></li>
    <li><b>Claro antes que ingenioso.</b><p>Titulares que dicen qué es y para qué sirve. El ritmo lo dan las frases cortas, no los juegos de palabras.</p></li>
  </ul>`)}

${sec(2, 'color', 'Color', 'Tres familias y cuatro fondos. Sky y Navy son los fondos principales; Claro y App acompañan. El lima no es un fondo de todos los días.', `
  <h3>Paleta</h3>
  ${ramp([['sky 50', '#f3f8fe'], ['sky 100', '#e6effa'], ['sky 200', '#d2e2f4'], ['sky 300', '#b5cfec'], ['sky 400', '#8fb5dd'], ['sky 500', '#5e92cc', 1], ['sky 600', '#3d74b5', 1], ['sky 700', '#1f4fbe', 1], ['sky 800', '#0f3781', 1]])}
  ${ramp([['navy 100', '#c6cfdd'], ['navy 300', '#6a7b96', 1], ['navy 500', '#3a4d6c', 1], ['navy 700', '#1b2d4a', 1], ['navy 900', '#0f1e33', 1]])}
  ${ramp([['lime 100', '#ebfac1'], ['lime 300', '#c8f564'], ['lime 400', '#b4e94a'], ['lime 500', '#8ecc30'], ['lime 700', '#3d7010', 1]])}
  <p class="t">Son los tokens de <code>app/globals.css</code> (<code>--sky-*</code>, <code>--lime-*</code>, <code>--navy-*</code>). Dentro de las escenas van además los colores de estado del producto.</p>
  <h3>Los cuatro fondos de marca</h3>
  <div class="bgs">
    ${bgc('t-sky', 'Sky', '135° · #1f4fbe → #0f3781', true, [['Para qué', 'Hero, cierres, portadas y piezas de redes. Es el fondo de la marca.'], ['Texto', 'Blanco. Secundario <code>#d9e6f6</code>.'], ['Logo', 'En negativo (baldosa blanca): la baldosa azul se pierde.'], ['Punto final', 'Lima 300.']])}
    ${bgc('t-navy', 'Navy', '#0f1e33', false, [['Para qué', 'Secciones serias (seguridad), listas largas, pie y video.'], ['Texto', 'Blanco. Secundario <code>#c6cfdd</code>.'], ['Logo', 'El de siempre, con baldosa azul.'], ['Punto final', 'Lima 300.']])}
    ${bgc('t-claro', 'Claro', '#f7fafe', false, [['Para qué', 'Lectura: precios, índices, preguntas, textos largos.'], ['Texto', 'Navy 900. Secundario navy 500.'], ['Logo', 'El de siempre.'], ['Punto final', 'Sky 700. El lima 300 no se ve sobre claro.']])}
    ${bgc('t-app', 'App', '165° · #c7dbef → #e5eef8 → #f2f6fc', false, [['Para qué', 'El fondo de la aplicación. Detrás de las escenas y en secciones de apoyo.'], ['Texto', 'Navy 900. Secundario navy 500.'], ['Logo', 'El de siempre.'], ['Punto final', 'Sky 700.']])}
  </div>
  <h3>El lima, con medida</h3>
  <ul class="rules">
    <li><span><b>Es acento, no fondo.</b> Botón principal de la landing, el punto final, una etiqueta, el foco de un patrón.</span></li>
    <li><span><b>Un solo bloque lima fuerte por página</b> y es el momento promocional (la oferta). En la grilla de redes, una pieza lima cada varias azules.</span></li>
    <li><span><b>Sobre lima, el acento es sky 700</b> (la inversión del logo) y el texto es navy 900.</span></li>
    <li><span><b>El punto lima necesita el azul.</b> Suelto sobre Claro o App va lima 500, o directamente sky 700 si es el punto final de un titular.</span></li>
  </ul>
  <h3>Contraste (medido en LAB-2)</h3>
  <div class="tbw"><table class="tb"><thead><tr><th>Fondo</th><th>Titular</th><th>Rótulo chico</th><th>Titular sobre el tono más fuerte del patrón</th></tr></thead><tbody>
    <tr><td>Sky</td><td>7,2 : 1</td><td>4,5 : 1</td><td>3,3 : 1 a tono pleno. No va texto chico sobre el patrón sin velo.</td></tr>
    <tr><td>Navy</td><td>16,7 : 1</td><td>7,1 : 1</td><td>4,8 : 1</td></tr>
    <tr><td>Claro / App</td><td>11,8 : 1</td><td>5,1 a 6,1 : 1</td><td>7,8 : 1</td></tr>
  </tbody></table></div>`)}

${sec(3, 'tipo', 'Tipografía', 'Onest para todo; JetBrains Mono para números, horas, precios y rótulos chicos. Los titulares van grandes, apretados y terminan con el punto del logo.', `
  <div>
    <div class="ty"><p class="cap"><b>Display 1 · .d1</b>Onest 800 · −0,055em · 0,93<br>40 → 104 px (6,7 vw)</p><p class="d1" style="font-size:clamp(40px,6.2vw,92px)">Del primer turno${fin}</p></div>
    <div class="ty"><p class="cap"><b>Display 2 · .d2</b>Onest 800 · −0,055em · 0,93<br>38 → 92 px (6 vw)</p><p class="d2" style="font-size:clamp(36px,5vw,74px)">Ocho módulos${fin}</p></div>
    <div class="ty"><p class="cap"><b>Display 3 · .d3</b>Onest 800 · −0,05em · 0,98<br>30 → 60 px (4 vw)</p><p class="d3">Cada persona ve lo que necesita${fin}</p></div>
    <div class="ty"><p class="cap"><b>Título · .h4</b>Onest 700 · −0,035em · 1,1<br>22 → 32 px</p><p class="h4">La historia clínica la ve quien atiende</p></div>
    <div class="ty"><p class="cap"><b>Bajada · .lead</b>Onest 450 · −0,015em · 1,42<br>18 → 22 px</p><p class="lead">Agenda, turnos online, historia clínica, cobros y caja. Para atender solo o con un equipo y secretaría.</p></div>
    <div class="ty"><p class="cap"><b>Texto · .body</b>Onest 400 · 1,5<br>17 px (16,5 en celular)</p><p class="body">Tu turnero tiene link propio. El paciente elige profesional, servicio y horario, y el turno entra en tu agenda.</p></div>
    <div class="ty"><p class="cap"><b>Rótulo · .mono</b>JetBrains Mono 400 · +0,08em<br>12 px · mayúsculas</p><p class="mono kick" style="color:var(--navy-500)">Un día en tu consultorio</p></div>
    <div class="ty"><p class="cap"><b>Número · .num</b>JetBrains Mono 500 · −0,07em</p><p class="num" style="font-size:clamp(40px,5.6vw,82px);line-height:1">$ 71.910</p></div>
  </div>
  <ul class="rules" style="margin-top:28px">
    <li><span><b>Un titular, una idea.</b> Dos o tres renglones como máximo; se cortan a mano (cada renglón es un bloque) para que no quede una palabra sola.</span></li>
    <li><span><b>El punto final es el del logo</b>: un círculo de 0,19 em. Lima sobre Sky y Navy; sky 700 sobre Claro, App y Lima. Uno por frase.</span></li>
    <li><span><b>Mayúsculas solo en los rótulos mono.</b> Nunca en titulares ni en botones.</span></li>
    <li><span><b>La plata siempre con el formato del producto</b>: «$ 29.900», con espacio y punto de miles, en mono.</span></li>
    <li><span><b>En producción las fuentes van self-hosteadas.</b> Los prototipos usan Google Fonts.</span></li>
  </ul>`)}

${sec(4, 'logo', 'Logo en movimiento', 'El Sello C no cambia: se mueve. El punto lima es lo que está vivo y la C es lo que queda. Estas siete piezas son las oficiales.', `
  <div class="g4">
    ${fic('A1', 'fx-a1', 'Entrada · trazo y cierre', S.LOGO(), 'El punto es la pluma: dibuja la C de un gesto y se queda cerrándola.', 'primera vez que aparece el logo en una pieza: cierre de la landing, splash de la PWA, comienzo de un reel.', '2,1 s · una vez')}
    ${fic('A2', 'fx-a2', 'Reposo · latido', S.LOGO(), 'Dos pulsos cortos y un aro que se va, como una señal de «en línea».', 'lugares sutiles de la app: el logo del menú cuando hay algo en vivo, la sala de espera, el estado de conexión. Nunca más de uno en pantalla.', '2,9 s · loop')}
    ${fic('A4', 'fx-a4', 'Carga · órbita', `<div class="a4-row">${S.LOGO('ld tile')}<span class="a4-in">${S.LD()}Cargando…</span></div>`, 'El punto guía y la C lo sigue, se estira y se recupera.', 'es EL indicador de carga de toda la app. Ver la sección «Carga».', '1,5 s · loop')}
    ${fic('C1', 'fx-c1', 'Wordmark · el punto escribe', '<div class="wm1" role="img" aria-label="Consultorio Online"><span class="wm1-txt" aria-hidden="true"><b>Consultorio</b> <span>Online</span></span><i class="wm1-dot" aria-hidden="true"></i></div>', 'El punto recorre el renglón y deja el nombre. Es el wordmark preferido.', 'encabezados, placas horizontales, firma de mails y portadas.', '3,4 s · una vez')}
  </div>
  <div class="g3" style="margin-top:16px">
    ${fic('A5', 'fx-a5', 'Video · apertura', reel(false), 'La pantalla es la baldosa: se encoge hasta ser el sello y el punto se abre como un iris hacia el video.', 'los primeros segundos de un reel o de un video de ayuda.', '3,6 s · una vez · 16:9 y 9:16')}
    ${fic('A6', 'fx-a6', 'Video · cierre', reel(true), 'Un aro lima se cierra sobre el video hasta ser el punto, la C lo abraza y salen el nombre y la dirección.', 'el final de todo video. En piezas con oferta, la leyenda legal va en estos segundos.', '4,6 s · una vez')}
    ${fic('C2', 'fx-c2', 'Wordmark · la O encendida', '<div class="wm2" role="img" aria-label="Consultorio Online"><div class="wm2-l1" aria-hidden="true">' + [...'Consultorio'].map((c, i) => `<span style="--i:${i}">${c}</span>`).join('') + '</div><div class="wm2-l2" aria-hidden="true"><span class="wm2-ow"><span class="wm2-o">O</span><i></i></span><span class="wm2-rest"><span>nline</span></span></div></div>', 'A gran tamaño, en dos líneas: la O se dibuja alrededor del punto.', 'cierre de reels y piezas verticales donde el nombre es el mensaje.', '3,5 s · una vez', true)}
  </div>
  <h3>Reglas</h3>
  <ul class="rules">
    <li><span><b>Una animación de logo por pantalla.</b> Si el logo entra con A1, no late; si está cargando (A4), no hace otra cosa.</span></li>
    <li><span><b>A1 corre una sola vez</b> por visita y por pieza. No se repite al volver a pasar con el scroll.</span></li>
    <li><span><b>Con «reducir movimiento»</b> el logo aparece quieto y completo. La única excepción es A4, que cambia el giro por un pulso del punto para que no parezca colgado.</span></li>
    <li><span><b>Todo es CSS y SVG</b>, sin librerías ni JavaScript: el JS solo dispara la clase <code>.play</code> al entrar en pantalla.</span></li>
    <li><span><b>Falta probar en Safari y Firefox</b> (usan <code>@property</code>, <code>offset</code> y unidades de contenedor). Pendiente de LAB-1.</span></li>
  </ul>`)}

${sec(5, 'patrones', 'Patrones', 'Cuatro patrones aprobados, todos hechos con la C y el punto. Van sobre Sky y Navy; App claro queda de apoyo. El lima pleno no se usa como fondo de un patrón.', `
  <div class="pal" role="group" aria-label="Fondo de los patrones"><button type="button" data-tone="t-sky" aria-pressed="true">Sky</button><button type="button" data-tone="t-navy" aria-pressed="false">Navy</button><button type="button" data-tone="t-app" aria-pressed="false">App claro</button></div>
  <div class="g2">
    <figure>${pf('ondas', 1280, 720, { fx: .76, fy: .42 }, 't-sky', 'Hero · carga · post', 'Tu agenda, abierta también cuando cerrás')}<figcaption class="pf-cap"><b>Ondas de la C</b><span>La protagonista. Hero de la landing, cierres, pantalla de carga.</span></figcaption></figure>
    <figure>${pf('trama', 1280, 720, { cx: .72, cy: .46, R: .33, dens: 22 }, 't-sky', 'Portada · seguridad', 'Los datos de tus pacientes, cuidados')}<figcaption class="pf-cap"><b>Trama de puntos</b><span>La más «afiche». Portadas, seguridad, imagen para compartir.</span></figcaption></figure>
    <figure>${pf('bruma', 1280, 720, { fx: .66, fy: .46 }, 't-sky', 'Fondo con mucho texto', 'Probalo 14 días gratis')}<figcaption class="pf-cap"><b>Bruma con grano</b><span>El fondo callado, para cuando manda el texto o una escena.</span></figcaption></figure>
    <figure>${pf('cadena', 1280, 720, { y: .44, ecos: 9 }, 't-sky', 'Separador · banda', 'Empezás en tres pasos')}<figcaption class="pf-cap"><b>Cadena de trazos</b><span>Bandas y separadores. Mejor en una franja que a cuadro completo.</span></figcaption></figure>
  </div>
  <h3>La Bruma, corregida</h3>
  <p class="t">El grano se veía sólido porque era un filtro de ruido en las unidades del dibujo: al achicar la pieza, el navegador lo promediaba y quedaba un velo parejo. Ahora el grano vive en <b>píxeles de pantalla</b> (un mosaico de 200 px que no escala con la pieza), con motas claras y oscuras bien separadas y mezcla <code>overlay</code>. Para exportar a PNG o video se aplica con el mismo criterio: al tamaño final, nunca antes de escalar.</p>
  <div class="g2" style="margin-top:18px">
    <figure><div class="pf t-sky">${pat('bruma', 1280, 720, { fx: .66, fy: .46 })}<svg class="old-grain" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><filter id="gf-old" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 1 0 0 0 -0.4"/></filter><rect width="1280" height="720" filter="url(#gf-old)" opacity=".42"/></svg></div><figcaption class="pf-cap"><b>Antes</b><span>Grano dentro del SVG: se lava y queda como un velo.</span></figcaption></figure>
    <figure><div class="pf t-sky grain">${pat('bruma', 1280, 720, { fx: .66, fy: .46 })}</div><figcaption class="pf-cap"><b>Ahora</b><span>Grano fino, en píxeles de pantalla.</span></figcaption></figure>
  </div>
  <h3>Cómo se combinan con texto</h3>
  <ul class="rules">
    <li><span><b>Diagonal.</b> Logo arriba a la izquierda, titular abajo a la izquierda, foco del patrón arriba a la derecha.</span></li>
    <li><span><b>La C blanca es del logo.</b> En el patrón la C va siempre en un tono del fondo. Lo único a pleno contraste, además del logo, es el punto lima.</span></li>
    <li><span><b>Un solo foco lima por pieza.</b> Si el patrón tiene un punto grande, el logo va chico y en la esquina opuesta. Si el logo es protagonista, va Bruma.</span></li>
    <li><span><b>Velo bajo el texto.</b> Un degradé del color del fondo detrás del titular. Sobre Sky es obligatorio para texto chico.</span></li>
    <li><span><b>Área de respeto.</b> Alrededor del logo, un alto de baldosa libre de formas fuertes.</span></li>
    <li><span><b>Un patrón en movimiento por pantalla</b>, y siempre lento (5 a 30 s por ciclo). Quieto es el dibujo completo: el PNG y el primer cuadro del video coinciden.</span></li>
    <li><span><b>Detrás de una escena de producto</b> va Bruma o un fondo liso. Nunca Trama ni Cadena: compiten con la pantalla.</span></li>
  </ul>
  <h3>De reserva</h3>
  <p class="t">Para una sección puntual o para redes. No son el fondo de todos los días.</p>
  <div class="g3" style="margin-top:18px">
    <figure><div class="pf t-app">${pat('agenda', 1280, 720, { seed: 7 })}</div><figcaption class="pf-cap"><b>Grilla de agenda</b><span>Secciones que hablan de turnos.</span></figcaption></figure>
    <figure><div class="pf t-sky">${pat('gigante', 1280, 720, {})}</div><figcaption class="pf-cap"><b>CO a escala</b><span>Portadas y cierres de reel.</span></figcaption></figure>
    <figure><div class="pf t-navy">${pat('reticula', 1280, 720, { seed: 3 })}</div><figcaption class="pf-cap"><b>Retícula de sellos</b><span>Textura pareja: mails, listas, «Consultorios».</span></figcaption></figure>
  </div>`)}

${sec(6, 'escenas', 'Escenas de producto', 'El recurso contra lo genérico: pantallas del producto reconstruidas en HTML, con datos ficticios y rótulos reales. Son lo más grande de cada pieza.', `
  <div class="esc">${S.agendaBoard()}</div>
  <ul class="note-l">
    <li><i>1</i><span><b>Rótulos reales.</b> Los estados, botones y títulos son los del producto: «Hecho», «Confirmado», «En sala», «Llegó». Salen de las constantes del código, no se escriben a mano.</span></li>
    <li><i>2</i><span><b>Datos ficticios, creíbles y argentinos.</b> Un solo elenco para todo: Consultorio Almagro, Lic. Julia Paredes, Lic. Martín Sosa, Dra. Carla Benítez.</span></li>
    <li><i>3</i><span><b>El color significa lo mismo que en la app.</b> La barra es el servicio, el fondo es el estado. El profesional se marca con su avatar.</span></li>
    <li><i>4</i><span><b>Derechas y enteras.</b> Sin inclinar ni deformar. Pueden salirse de la caja y encimarse; no rotar.</span></li>
    <li><i>5</i><span><b>Las cuentas cierran.</b> La caja suma lo mismo por medio de pago, por profesional y en el reparto ($ 412.000).</span></li>
    <li><i>6</i><span><b>Nunca un paciente real.</b> Ni nombres, ni fotos, ni capturas de un consultorio de verdad. En redes, la captura lleva la leyenda «Datos ficticios».</span></li>
  </ul>
  <h3>Qué se puede mostrar a cada público</h3>
  <ul class="rules">
    <li><span><b>Planes de tratamiento, ejercicios y terapia manual</b> son solo del tipo de consultorio Kinesiología y osteopatía. No van en piezas para otras especialidades.</span></li>
    <li><span><b>Sala de espera con llamado y pantalla de TV</b>: plan Clínica. <b>Salas</b>: desde Consultorio. Si la escena los muestra, el texto dice el plan.</span></li>
    <li><span><b>Montos</b>: permitidos dentro de una escena (D-GA-8). Nunca como métrica («+30 % de turnos») ni como resultado prometido.</span></li>
  </ul>
  <h3>Estados que aparecen en las escenas</h3>
  <div class="tags"><span class="tag pending">Pendiente</span><span class="tag confirmed">Confirmado</span><span class="tag done">✓ Hecho</span><span class="tag noshow">Ausente</span><span class="tag hold">Pendiente de pago</span><span class="tag confirmed">Por llegar</span><span class="tag insala">En sala 3'</span><span class="tag called">Llamado</span><span class="tag attending">En atención</span><span class="tag done">✓ Atendido</span><span class="tag paid">✓ Pagado MP</span><span class="tag due">Por cobrar</span></div>
  <h3>Cómo se animan</h3>
  <p class="t">Cada escena es función de una sola variable, <code>--p</code>, que va de 0 a 1. Cada pieza dice cuándo arranca (<code>--at</code>) y cuánto dura (<code>--w</code>). Al entrar en pantalla, <code>--p</code> corre una vez en 2,6 s; en «Un día en tu consultorio» la mueve el scroll. Sin JavaScript o con movimiento reducido, <code>--p</code> vale 1 y la escena se ve terminada.</p>`)}

${sec(7, 'movimiento', 'Movimiento', 'Poco, lento y con sentido: algo entra, algo cambia de estado o algo está vivo. Cinco duraciones y cinco curvas alcanzan para todo.', `
  <div class="mv" data-anim>
    <div class="g2">
      <div><h3>Duraciones ${REP}</h3>
        <ul class="dur">
          <li style="--d:.16s"><code>--t-micro</code><span>160 ms</span><u></u></li>
          <li style="--d:.32s"><code>--t-ui</code><span>320 ms</span><u></u></li>
          <li style="--d:.7s"><code>--t-entrada</code><span>700 ms</span><u></u></li>
          <li style="--d:2.1s"><code>--t-marca</code><span>2,1 s</span><u></u></li>
          <li style="--d:2.6s"><code>--t-escena</code><span>2,6 s</span><u></u></li>
        </ul>
        <p class="t" style="margin-top:14px;font-size:15px">Micro: hover y presión. UI: interruptores, acordeones. Entrada: lo que aparece con el scroll. Marca: el logo (A1). Escena: una secuencia de producto.</p>
      </div>
      <div><h3>Curvas</h3>
        <ul class="eas">
          <li style="--e:cubic-bezier(.16,1,.3,1)"><span><code>--e-salida</code><br>entradas</span><u></u></li>
          <li style="--e:cubic-bezier(.76,0,.24,1)"><span><code>--e-io</code><br>cambios grandes</span><u></u></li>
          <li style="--e:cubic-bezier(.4,0,.2,1)"><span><code>--e-calma</code><br>interfaz y loops</span><u></u></li>
          <li style="--e:cubic-bezier(.62,.03,.18,1)"><span><code>--e-trazo</code><br>la pluma del logo</span><u></u></li>
          <li class="pt" style="--e:cubic-bezier(.3,1.45,.45,1)"><span><code>--e-resorte</code><br>solo el punto lima</span><u></u></li>
        </ul>
      </div>
    </div>
  </div>
  <h3>Qué entra con el scroll y qué no</h3>
  <div class="tbw"><table class="tb"><thead><tr><th>Elemento</th><th>¿Se anima?</th><th>Cómo</th></tr></thead><tbody>
    <tr><td>Titulares de sección</td><td class="si">Sí, una vez</td><td>Suben por máscara, renglón por renglón (1,1 s, 90 ms entre renglones). El punto final cae con resorte.</td></tr>
    <tr><td>Escenas de producto</td><td class="si">Sí, una vez</td><td>Corren su secuencia al entrar. En «Un día» las mueve el scroll.</td></tr>
    <tr><td>Renglones de precios y de listas</td><td class="si">Sí, una vez</td><td>Suben 34 px con 70 ms de escalón.</td></tr>
    <tr><td>Logo del cierre</td><td class="si">Sí, una vez</td><td>A1.</td></tr>
    <tr><td>Patrones de fondo</td><td class="si">Loop lento</td><td>Uno solo por pantalla.</td></tr>
    <tr><td>Texto corrido, bajadas</td><td class="no">No</td><td>Aparece con su bloque, sin efecto propio. Nunca letra por letra.</td></tr>
    <tr><td>Encabezado, navegación, formularios, legales</td><td class="no">No</td><td>Solo cambios de estado (píldora al bajar, menú).</td></tr>
    <tr><td>Respuestas de «Preguntas»</td><td class="no">No</td><td>Se abren al instante: es contenido, no espectáculo.</td></tr>
    <tr><td>Precios al cambiar «Pagar mensual»</td><td class="no">No</td><td>Cambian sin contar: un precio que rueda parece que todavía no está definido.</td></tr>
    <tr><td>Pantallas de trabajo de la app</td><td class="no">No</td><td>En la app solo A2 (sutil) y A4 (carga).</td></tr>
  </tbody></table></div>
  <h3>Reglas</h3>
  <ul class="rules">
    <li><span><b>El estado final es el estado base.</b> Lo oculto existe solo bajo <code>html[data-motion]</code> y <code>prefers-reduced-motion: no-preference</code>. Sin JavaScript se ve todo.</span></li>
    <li><span><b>Nada vuelve a animarse</b> al pasar de nuevo. Una vez por carga de página.</span></li>
    <li><span><b>Se anima <code>transform</code> y <code>opacity</code></b> (y propiedades registradas con <code>@property</code>). No se anima el ancho ni el alto de bloques con texto.</span></li>
    <li><span><b>Sin parallax sobre texto</b> y sin secuestrar el scroll: la única sección fijada es «Un día en tu consultorio», y en el celular o con pantalla baja pasa a un mazo vertical.</span></li>
    <li><span><b>Sin librerías en lo público.</b> CSS, SVG y una isla mínima (ver NOTAS.md).</span></li>
  </ul>`)}

${sec(8, 'carga', 'Carga', 'A4 es el indicador de carga de toda la app. Hoy casi ningún botón avisa que está trabajando y parece que el sitio se colgó: la regla es que toda acción que tarde responde en el acto, en el mismo lugar donde se hizo clic.', `
  <h3>En botones</h3>
  <div class="tbw"><table class="mx"><thead><tr><th>Botón</th><th>Normal (probalo)</th><th>Cargando</th><th>Deshabilitado</th></tr></thead><tbody>
    ${mxRow('Primario', ab('', 'Guardar cambios', 'Guardando…'))}
    ${mxRow('Secundario', ab('sec', 'Exportar datos', 'Exportando…'))}
    ${mxRow('Chico', ab('sm', 'Cobrar', 'Cobrando…'))}
    ${mxRow('Chico secundario', ab('sm sec', 'Llegó', 'Marcando…'))}
    ${mxRow('De ícono', ab('ic sec', ICON, ''))}
    <tr><td>Principal de la landing</td><td><button class="btn" type="button" data-busy="Creando tu cuenta…">Crear mi cuenta <i>${ARR}</i></button></td><td><button class="btn" type="button" aria-busy="true">Creando tu cuenta… <i>${S.LD()}</i></button></td><td><button class="btn" type="button" disabled>Crear mi cuenta <i>${ARR}</i></button></td></tr>
  </tbody></table></div>
  <ul class="rules" style="margin-top:22px">
    <li><span><b>Al instante.</b> El botón pasa a «cargando» en el mismo clic, sin esperar a la red. Es lo que ya hace <code>useSaveAction</code> con las escrituras; el hueco son los botones que navegan o redirigen.</span></li>
    <li><span><b>El rótulo cambia a gerundio</b> («Guardando…», «Ingresando…», «Cobrando…») y el spinner va a la izquierda, o en el lugar del ícono.</span></li>
    <li><span><b>No cambia de tamaño.</b> El botón conserva su ancho: se fija al entrar en carga para que no salte el layout.</span></li>
    <li><span><b>Cargando no es deshabilitado.</b> Mantiene el color pleno (no baja la opacidad), no recibe clics y lleva <code>aria-busy="true"</code>. Deshabilitado baja al 42 % y no lleva spinner.</span></li>
    <li><span><b>Colores.</b> La C toma el color del texto del botón. El punto es lima 300 sobre fondos oscuros o azules, lima 500 sobre blanco y sky 700 sobre el botón lima.</span></li>
    <li><span><b>Tamaños.</b> 15 px en botones chicos, 18 px en los normales, 22 px en el principal de la landing, 52 px o más con baldosa para una pantalla entera.</span></li>
    <li><span><b>Con «reducir movimiento»</b> no gira: late el punto (1,2 s). Nunca queda quieto.</span></li>
  </ul>
  <h3>Al navegar entre páginas</h3>
  <div class="g2">
    <div class="win"><div class="win-t">${S.LOGO('ld tile')}<span>Agenda</span><span class="on">Pacientes</span><span>Caja</span></div><div class="nvb"><i></i></div><div class="win-b"><div class="sk" style="width:38%"></div><div class="sk"></div><div class="sk" style="width:82%"></div><div class="sk" style="width:64%"></div></div></div>
    <div class="win"><div class="win-t">${S.LOGO()}<span class="on">Agenda</span><span>Pacientes</span><span>Caja</span></div><div class="pgl">${S.LOGO('ld tile')}<span>Cargando la agenda…</span></div></div>
  </div>
  <ul class="rules" style="margin-top:22px">
    <li><span><b>Barra de navegación.</b> Una línea de 3 px bajo el encabezado, sky 700 con el punto lima en la punta. Avanza rápido hasta el 86 % y termina cuando llega la página. Aparece si la navegación tarda más de 120 ms, para que no parpadee.</span></li>
    <li><span><b>El sello del menú orbita</b> (A4) mientras dura la navegación. Es el mismo logo de siempre: no se suma otro spinner.</span></li>
    <li><span><b>El ítem que se tocó responde primero</b>: la fila, la pestaña o el link quedan marcados en el acto y después llega la página.</span></li>
    <li><span><b>Pantalla o panel entero</b>: el sello con baldosa (52 px o más) y una frase que dice qué se está cargando. En listas y tablas, esqueleto en lugar de spinner.</span></li>
    <li><span><b>Un solo indicador a la vista.</b> Si el botón ya gira, no aparece además la barra.</span></li>
  </ul>`)}

${sec(9, 'copy', 'Copy', 'Español rioplatense, de vos. Claro y profesional, sin jerga y sin canchereo. Decimos qué hace el producto, con frases cortas.', `
  <h3>Antes y después</h3>
  <ul class="ba">
    <li><s>Agenda llena. Cabeza libre.</s>${ARR}<b>Toda la gestión de tu consultorio, en un solo lugar.</b><em>Dice qué es. El ritmo lo dan los renglones.</em></li>
    <li><s>Te enterás al toque.</s>${ARR}<b>El aviso llega en el momento.</b><em>Mismo dato, sin modismo.</em></li>
    <li><s>Reservan solos.</s>${ARR}<b>El paciente reserva online.</b><em>Sujeto claro: quién hace qué.</em></li>
    <li><s>Tuyos. Completos. A salvo.</s>${ARR}<b>Los datos de tus pacientes, cuidados.</b><em>En seguridad, bajar la voz.</em></li>
    <li><s>Una tarde. Tres pasos.</s>${ARR}<b>Empezás en tres pasos.</b><em>Sin prometer tiempos que no medimos.</em></li>
    <li><s>Traé tus pacientes.</s>${ARR}<b>Importá tus pacientes y seguí trabajando.</b><em>El verbo del producto: «Importar».</em></li>
  </ul>
  <h3>Reglas</h3>
  <ul class="rules">
    <li><span><b>Voseo siempre</b>: «probá», «elegís», «tenés». Nunca «usted» ni «tú».</span></li>
    <li><span><b>Primero qué es, después para qué sirve.</b> Un titular tiene que entenderse sin la bajada.</span></li>
    <li><span><b>Sin canchereo</b>: nada de «al toque», «olvidate», «chau planillas», signos de exclamación ni emojis.</span></li>
    <li><span><b>Hablamos de gestión, nunca de salud.</b> Nada de resultados clínicos ni de la salud de quien lee («¿Te duele la espalda?»).</span></li>
    <li><span><b>Sin cifras inventadas.</b> Nada de «+500 consultorios», porcentajes de mejora ni «líder». Lo que se afirma se puede probar en el producto.</span></li>
    <li><span><b>Sin testimonios</b> salvo reales, con consentimiento escrito.</span></li>
    <li><span><b>Cada función con su alcance.</b> Si es de un plan o de un tipo de consultorio, se dice en el mismo lugar.</span></li>
    <li><span><b>Los mismos nombres que la app.</b> Si el botón dice «Llegó», la landing dice «Llegó».</span></li>
  </ul>
  <h3>Vocabulario</h3>
  <ul class="voc"><li>seña</li><li>link de pago <s>cupón</s></li><li>reintegro <s>reembolso</s></li><li>Mercado Pago <s>MP</s></li><li>Secretaría</li><li>turnero</li><li>ficha (clínica)</li><li>historia clínica</li><li>Kinesiología y osteopatía</li><li>Clínica general</li><li>Titular · Profesional · Secretaría</li><li>pantalla de TV</li><li>archivar · restaurar</li><li>Sitio · Sitio PRO</li></ul>
  <h3>No se promete (lo frena un test en producción)</h3>
  <ul class="voc bad"><li>WhatsApp</li><li>Google Calendar</li><li>factura electrónica</li><li>siglas de normas de seguridad</li><li>«servidores en Argentina»</li><li>app en las tiendas</li><li>IA</li><li>dictado</li><li>porcentajes de mejora</li><li>«+N consultorios»</li><li>testimonios</li><li>escalas de dolor o evaluaciones</li></ul>
  <h3>Precios, en todos lados</h3>
  <ul class="rules">
    <li><span><b>En grande, el precio mensual equivalente pagando el año</b> (10 % de descuento): Individual $ 26.910 · Consultorio $ 71.910 · Clínica $ 125.910. Debajo, el total anual y el precio regular ($ 29.900 · $ 79.900 · $ 139.900).</span></li>
    <li><span><b>El interruptor «Pagar mensual»</b> muestra los precios de lista y saca el Sitio bonificado.</span></li>
    <li><span><b>Oferta lanzamiento</b>: pagando el año en Consultorio o Clínica, el Sitio ($ 149.000 por única vez) va bonificado mientras la suscripción esté paga. Siempre con fecha de inicio y de fin.</span></li>
    <li><span><b>14 días gratis en todos los planes, sin tarjeta.</b> Libre: a medida.</span></li>
    <li><span><b>Toda pieza con precio u oferta</b> lleva la leyenda «PARA MÁS INFORMACIÓN O LIMITACIONES APLICABLES CONSULTE EN www.…» al pie, de lado a lado, en negrita y con al menos el 5 % del alto. Lo valida el abogado.</span></li>
  </ul>`)}

${sec(10, 'redes', 'Piezas de redes', 'El mismo sistema, en 4:5. Fondo de marca, un patrón, el logo arriba a la izquierda, el titular abajo y, si hay precio u oferta, la leyenda.', `
  <div class="g3">
    <figure>${pf('trama', 1080, 1350, { cx: .82, cy: .42, R: .27, dens: 20 }, 't-navy', 'Datos cuidados', 'La historia clínica la ve quien atiende', 'po')}<figcaption class="pf-cap"><b>Funcionalidad</b><span>Navy + Trama. Sin precio: no lleva leyenda.</span></figcaption></figure>
    <figure><div class="pf po t-sky">${pat('ondas', 1080, 1350, { fx: .78, fy: .3 })}<div class="safe" aria-hidden="true"></div><div class="pf-in" style="padding-bottom:17cqw">${LOGOTXT(true)}<div class="velo"><span class="chipl">Oferta lanzamiento</span><small>Planes Consultorio y Clínica</small><strong>Pagás el año y tu sitio web va bonificado</strong></div></div><p class="ley2">Para más información o limitaciones aplicables consulte en www.consultorio-online.com/condiciones</p></div><figcaption class="pf-cap"><b>Oferta</b><span>Sky + Ondas, una etiqueta lima y la leyenda. Las líneas punteadas son la zona segura 3:4 del perfil.</span></figcaption></figure>
    <figure><div class="pf po t-app" style="display:grid;place-items:center">${pat('bruma', 1080, 1350, { fx: .6, fy: .3 })}<div class="pf-in" style="justify-content:flex-start;gap:5cqw">${LOGOTXT(false)}<div><small>La caja del día</small><strong style="font-size:9cqw">Cobrás y cerrás la caja</strong></div><div class="pz">${S.caja(false)}</div><small style="margin:0">Datos ficticios</small></div></div><figcaption class="pf-cap"><b>El consultorio por dentro</b><span>App + Bruma y una escena. Lleva «Datos ficticios».</span></figcaption></figure>
  </div>
  <h3>Antes de publicar</h3>
  <ul class="chk">
    <li>El fondo es uno de los cuatro de marca y hay un solo foco lima.</li>
    <li>El logo va sobre su fondo correcto (en negativo sobre Sky) y con su área de respeto.</li>
    <li>El titular se entiende solo, está en voseo y no promete resultados de salud ni cifras.</li>
    <li>Lo importante cae dentro de la zona segura 3:4 (el perfil recorta unos 34 px por lado en el 4:5).</li>
    <li>Si muestra una pantalla: datos ficticios, rótulos reales y la leyenda «Datos ficticios».</li>
    <li>Si la función es de un plan o de Kinesiología, lo dice.</li>
    <li>Si hay precio u oferta: precio final, vigencia y la leyenda legal al pie.</li>
    <li>Ninguna cara, voz ni nombre de una persona real sin autorización escrita.</li>
  </ul>`)}

${sec(11, 'tokens', 'Para desarrollo', 'Lo mínimo para construir la landing con este sistema. El detalle de peso de JavaScript y las decisiones abiertas están en NOTAS.md.', `
<pre><i>/* Fondos de marca */</i>
--bg-claro: #f7fafe;
--bg-app:   linear-gradient(165deg, #c7dbef 0%, #e5eef8 35%, #f2f6fc 100%);
--bg-sky:   linear-gradient(135deg, #1f4fbe 0%, #0f3781 100%);
--bg-navy:  #0f1e33;

<i>/* Movimiento */</i>
--t-micro: .16s;  --t-ui: .32s;  --t-entrada: .7s;  --t-marca: 2.1s;  --t-escena: 2.6s;
--e-salida:  cubic-bezier(.16, 1, .3, 1);
--e-io:      cubic-bezier(.76, 0, .24, 1);
--e-calma:   cubic-bezier(.4, 0, .2, 1);
--e-trazo:   cubic-bezier(.62, .03, .18, 1);
--e-resorte: cubic-bezier(.3, 1.45, .45, 1);

<i>/* Tono de sección: fondo + tintas + paleta del patrón en un solo lugar */</i>
.t-sky  { --ink: #fff; --ink2: #d9e6f6; --fin: var(--lime-300); … }
.t-navy { --ink: #fff; --ink2: #c6cfdd; --fin: var(--lime-300); … }
.t-claro, .t-app { --ink: var(--navy-900); --ink2: var(--navy-500); --fin: var(--sky-700); … }</pre>
  <ul class="rules" style="margin-top:22px">
    <li><span><b>Tonos por sección.</b> Cada sección declara su tono (<code>.t-sky</code>, <code>.t-navy</code>, <code>.t-claro</code>, <code>.t-app</code>, <code>.t-lima</code>) y los componentes leen <code>--ink</code>, <code>--ink2</code>, <code>--rule</code> y <code>--fin</code>. Un patrón toma sus colores del mismo tono: un solo SVG sirve para los tres fondos.</span></li>
    <li><span><b>Aparición.</b> Una isla con IntersectionObserver marca <code>.in</code>; el CSS hace el resto. Sin <code>matchMedia</code>.</span></li>
    <li><span><b>Escenas.</b> Componentes de servidor en <code>components/scenes/</code>, función de <code>--p</code>. En el prototipo se agrandan con <code>zoom</code>: en producción cada una se construye a su tamaño.</span></li>
    <li><span><b>A4.</b> Un componente <code>Spinner</code> único (SVG de 34 unidades, sin baldosa) y su variante con baldosa. Va en <code>Button</code> y en el indicador de navegación.</span></li>
    <li><span><b>Hex literales.</b> En el prototipo están a mano; en producción todo sale de los tokens.</span></li>
  </ul>`)}
</main>
</div>
<footer class="foot"><span>Consultorio Online · Sistema visual · LAB-4</span><span>Prototipo para aprobación · datos ficticios</span></footer>
`;

export const js = `
(() => {
  const d = document, $$ = (s, c = d) => [...c.querySelectorAll(s)];
  // Cada pieza arranca al entrar en pantalla; «Repetir» la vuelve a correr.
  const play = (el) => { el.classList.remove("play"); void el.offsetWidth; el.classList.add("play"); };
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("play", "in"); io.unobserve(e.target); } }), { threshold: 0.35 });
  $$("[data-anim]").forEach((el) => io.observe(el));
  d.addEventListener("click", (e) => {
    const r = e.target.closest("[data-rep]"); if (r) { play(r.closest("[data-anim]")); return; }
    const t = e.target.closest("[data-tone]");
    if (t) { $$("[data-tone]").forEach((b) => b.setAttribute("aria-pressed", b === t)); $$("[data-pf]").forEach((f) => { f.classList.remove("t-sky", "t-navy", "t-app"); f.classList.add(t.dataset.tone); const l = f.querySelector(".logo .lg"); if (l) l.classList.toggle("neg", t.dataset.tone === "t-sky"); }); return; }
    // Botones: pasan a «cargando» en el acto, conservan el ancho y vuelven a los 2,4 s.
    const b = e.target.closest("button[data-busy]"); if (!b || b.getAttribute("aria-busy") === "true") return;
    const html = b.innerHTML, w = b.offsetWidth, busy = b.dataset.busy, isBtn = b.classList.contains("btn");
    const ld = d.querySelector("#ld-tpl").innerHTML;
    b.style.minWidth = w + "px"; b.setAttribute("aria-busy", "true");
    b.innerHTML = isBtn ? busy + " <i>" + ld + "</i>" : ld + (busy ? "<span>" + busy + "</span>" : "");
    setTimeout(() => { b.innerHTML = html; b.removeAttribute("aria-busy"); b.style.minWidth = ""; }, 2400);
  });
})();`;

export const build = (kit) => head('Sistema visual LAB-4', kit, css) + body() + `<template id="ld-tpl">${S.LD()}</template>\n<script>${js}</script>\n</body>\n</html>\n`;

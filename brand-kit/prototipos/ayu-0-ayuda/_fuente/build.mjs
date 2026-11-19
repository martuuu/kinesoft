import fs from "node:fs";
const D = new URL("./src/", import.meta.url).pathname;
const OUT = "/Users/martinnavarro/Documents/kinesoft/brand-kit/prototipos/ayu-0-ayuda/";
const r = (f) => fs.readFileSync(D + f, "utf8");
const parts = {
  "/*BASE*/": r("base.css"),
  "<!--ICONS-->": r("icons.html"),
  "/*COMMON*/": r("common.js"),
  "/*MOCK*/": r("mock.css"),
  "<!--FONTS-->": '<link rel="preconnect" href="https://fonts.googleapis.com">\n<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Onest:wght@400;500;600;700;800&display=swap" rel="stylesheet">',
  "<!--LOGO-->": '<span class="tile"><svg viewBox="0.6 0 48 48" fill="none" aria-hidden="true"><path d="M30.88 14.17 A12 12 0 1 0 30.88 33.83" stroke="#fff" stroke-width="6.5" stroke-linecap="round"/><circle cx="36" cy="24" r="4.4" fill="#c8f564"/></svg></span><span class="wm">Consultorio <span>Online</span></span>',
};
for (const f of fs.readdirSync(D).filter((f) => f.endsWith(".html") && f !== "icons.html")) {
  let s = r(f);
  for (const [k, v] of Object.entries(parts)) s = s.split(k).join(v);
  fs.writeFileSync(OUT + f, s);
  console.log("built", f, s.length);
}

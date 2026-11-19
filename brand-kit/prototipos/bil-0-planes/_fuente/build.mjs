// Arma los HTML autocontenidos de BIL-0: inyecta base.css y base.js en cada página de _fuente/*.page.html y los
// escribe un nivel arriba. Uso: node brand-kit/prototipos/bil-0-planes/_fuente/build.mjs (sin dependencias).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "base.css"), "utf8");
const js = readFileSync(join(here, "base.js"), "utf8");
const head = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet">`;

for (const f of readdirSync(here).filter((n) => n.endsWith(".page.html"))) {
  const src = readFileSync(join(here, f), "utf8");
  const out = src.replace("<!--@HEAD-->", head).replace("/*@BASE_CSS*/", css).replace("/*@BASE_JS*/", js);
  const name = f.replace(".page.html", ".html");
  writeFileSync(join(here, "..", name), out);
  console.log("ok", name, out.length);
}

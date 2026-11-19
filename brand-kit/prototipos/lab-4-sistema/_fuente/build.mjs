// Arma los tres HTML autocontenidos de brand-kit/prototipos/lab-4-sistema/.
// Uso: node brand-kit/prototipos/lab-4-sistema/_fuente/build.mjs [home|paginas|sistema]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '..');
const kit = fs.readFileSync(path.join(here, 'kit.css'), 'utf8');
const only = process.argv[2];
const pages = { home: ['home.mjs', 'landing-home.html'], paginas: ['paginas.mjs', 'landing-paginas.html'], sistema: ['sistema.mjs', 'sistema.html'] };
for (const [k, [src, out]] of Object.entries(pages)) {
  if (only && only !== k) continue;
  if (!fs.existsSync(path.join(here, src))) continue;
  const mod = await import('./' + src);
  const html = mod.build(kit);
  fs.writeFileSync(path.join(OUT, out), html);
  console.log(out, (html.length / 1024).toFixed(1) + ' kB');
}

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(process.cwd() + '/');
const fontkit = require('fontkit');
const dir = '.next/static/media';
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.woff2'))) {
  try {
    const font = fontkit.openSync(path.join(dir, f));
    const has = font.hasGlyphForCodePoint(67) && font.hasGlyphForCodePoint(110);
    console.log(f, font.familyName, font.subfamilyName, 'latin:', has, 'axes:', JSON.stringify(font.variationAxes), 'upm', font.unitsPerEm);
  } catch (e) { console.log(f, 'ERR', e.message); }
}

/**
 * [GA-TEL-RI*] GA WA2 · TEL-UI · Ratchet de inputs de teléfono sueltos (wa2-design §A «Ratchets»). Solo baja; al cierre
 * de la tanda, 0: todo teléfono se carga con `PhoneInput` (`components/ui/phone-input.tsx`, C-TEL-3).
 *
 * Qué cuenta, en `app/**` y `components/**` `.tsx`: cada apertura `<input`, `<FormField` o `<Field` con
 * `type="tel"`, `inputMode="tel"`, `autoComplete="tel…"` o un `name` que matchee `/phone|whatsapp|tel[eé]fono|celular/i`
 * (literal o expresión). También cuenta cada `type: "tel"` en un objeto de props (helpers como el `text("phone", {
 * type: "tel", … })` del paso de datos del turnero, que arman el `<input>` en otro lado). No cuentan los `type="hidden"` (el que lleva el E.164 que arma `PhoneInput`, o un id) ni el
 * propio `components/ui/phone-input.tsx`. Escape: `// phone-input-ok: <motivo>` (o `{/* phone-input-ok: … *\/}`) en
 * las 2 líneas de arriba de la apertura o dentro del tag (un buscador, un campo que no es un teléfono).
 *
 * Por qué: un `<input type="tel">` suelto guarda lo que se tipeó (`011 15…`) y el número queda de tres formas.
 *
 * Baseline (`ga-tel-input-ratchet.baseline.json`): subió (o apareció un archivo nuevo) → falla; bajó → pasa e imprime el
 * conteo. Lo regraba el INTEGRADOR de cada ola (en paralelo dos sesiones se pisarían el JSON) con
 * `GA_TEL_RATCHET_WRITE=1 TZ=UTC npx vitest run tests/unit/ga-tel-input-ratchet.test.ts`, que reescribe el JSON con lo
 * medido y deja `measuredAt` como estaba (actualizarlo a mano con la fecha y el commit; revisar el diff: un número que
 * sube es un input nuevo, no un baseline a regrabar).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { jsxAttr, readJsxOpenTag } from "@/tests/helpers/save-scan";
import baseline from "./ga-tel-input-ratchet.baseline.json";

const ROOT = process.cwd();
const BASELINE_PATH = join(ROOT, "tests/unit/ga-tel-input-ratchet.baseline.json");
const SELF = "components/ui/phone-input.tsx";
const OPEN = /<(input|FormField|Field)(?=[\s>/])/g;
const NAME_RE = /phone|whatsapp|tel[eé]fono|celular/i;
const ESCAPE = /phone-input-ok:\s*\S/;
/** Props armadas en un objeto (`{ type: "tel", inputMode: "tel" }`): una por objeto, por el `type`. */
const PROPS_TEL = /\btype:\s*["']tel["']/g;

function walk(dir: string, out: string[]) {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of entries) {
    const f = join(dir, n);
    if (statSync(f).isDirectory()) walk(f, out);
    else if (n.endsWith(".tsx")) out.push(f);
  }
}

/** ¿Este tag abierto es un input de teléfono suelto? */
export function isLooseTelTag(tag: string): boolean {
  const type = jsxAttr(tag, "type");
  if (type !== undefined && /^["']?hidden["']?$/.test(type.trim())) return false;
  if (type !== undefined && /\btel\b/.test(type)) return true;
  const inputMode = jsxAttr(tag, "inputMode");
  if (inputMode !== undefined && /\btel\b/.test(inputMode)) return true;
  const ac = jsxAttr(tag, "autoComplete");
  if (ac !== undefined && /\btel/.test(ac)) return true;
  const name = jsxAttr(tag, "name");
  return name !== undefined && NAME_RE.test(name);
}

function escapedAt(text: string, at: number): boolean {
  const lineStart = text.lastIndexOf("\n", at - 1);
  const above = text.slice(0, Math.max(0, lineStart)).split("\n").slice(-2).join("\n");
  const sameLine = text.slice(lineStart + 1, at);
  return ESCAPE.test(above) || ESCAPE.test(sameLine);
}

export function countLooseTelInputs(text: string): number {
  let n = 0;
  for (const m of text.matchAll(OPEN)) {
    const at = m.index ?? 0;
    const tag = readJsxOpenTag(text, at);
    if (!tag || !isLooseTelTag(tag)) continue;
    if (ESCAPE.test(tag) || escapedAt(text, at)) continue;
    n++;
  }
  for (const m of text.matchAll(PROPS_TEL)) {
    if (!escapedAt(text, m.index ?? 0)) n++;
  }
  return n;
}

function measure(): Record<string, number> {
  const files: string[] = [];
  for (const d of ["app", "components"]) walk(join(ROOT, d), files);
  const out: Record<string, number> = {};
  for (const f of files.sort()) {
    const rel = relative(ROOT, f).split(sep).join("/");
    if (rel === SELF) continue;
    const n = countLooseTelInputs(readFileSync(f, "utf8"));
    if (n) out[rel] = n;
  }
  return out;
}

type Baseline = { measuredAt: string; count: number; files: Record<string, number> };
const base = baseline as Baseline;

describe("[GA-TEL-RI] ratchet de inputs de teléfono sueltos (solo baja)", () => {
  const now = measure();
  const total = Object.values(now).reduce((a, b) => a + b, 0);

  it("[GA-TEL-RI1] ningún archivo sube ni aparece uno nuevo; el total no sube", () => {
    if (process.env.GA_TEL_RATCHET_WRITE === "1") {
      writeFileSync(BASELINE_PATH, `${JSON.stringify({ measuredAt: base.measuredAt, count: total, files: now }, null, 2)}\n`);
      return;
    }
    for (const [rel, n] of Object.entries(now)) {
      expect(n, `${rel}: ${n} > ${base.files[rel] ?? 0} (usá PhoneInput o marcá // phone-input-ok: <motivo>)`).toBeLessThanOrEqual(base.files[rel] ?? 0);
    }
    expect(total).toBeLessThanOrEqual(base.count);
    if (total < base.count) console.info(`[GA-TEL-RI] bajó: ${base.count} → ${total}. Regrabar con GA_TEL_RATCHET_WRITE=1.`);
  });

  it("[GA-TEL-RI2] el contador detecta lo que dice (sin falso verde)", () => {
    const sample = [
      `<input type="tel" value={x} />`,
      `<input inputMode="tel" />`,
      `<FormField label="Celular" name="contactWhatsapp" />`,
      `<Field name={"telefono"} autoComplete="tel-national" />`,
      `<input name="phone" type="hidden" value={e164} />`,
      `<input name="email" type="email" />`,
      `{text("phone", { type: "tel", inputMode: "tel" })}`,
      `<input name="dni" />`,
      `<input name="nombre" />`,
      `// phone-input-ok: buscador por número\n<input type="tel" />`,
      `<input type="tel" /* phone-input-ok: prueba */ />`,
    ].join("\n");
    expect(countLooseTelInputs(sample)).toBe(5);
  });
});

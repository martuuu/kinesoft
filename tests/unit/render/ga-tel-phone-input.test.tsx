/**
 * [GA-TEL-UI-R*] GA WA2 · TEL-UI (C-TEL-3) · Render de `PhoneInput` (`components/ui/phone-input.tsx`), símbolo real con
 * `renderToStaticMarkup` (vitest corre en `node`, sin DOM; el repo no tiene jsdom y no se suman librerías). Lo
 * interactivo (escribir, salir, interruptor) lo decide `phone-input-logic.ts` y lo cubre
 * `tests/unit/ga-tel-input-logic.test.ts`; acá se afirma lo que se pinta con cada valor y el cableado que un render
 * estático no ejecuta (el efecto del hidden), leyendo el fuente.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PhoneInput } from "@/components/ui/phone-input";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
/** El `<input …>` visible (el de `type="tel"`). */
const visible = (h: string) => h.match(/<input[^>]*type="tel"[^>]*>/)?.[0] ?? "";
const hidden = (h: string) => h.match(/<input[^>]*type="hidden"[^>]*>/)?.[0] ?? "";
const attr = (tag: string, a: string) => tag.match(new RegExp(`\\s${a}="([^"]*)"`))?.[1];

describe("[GA-TEL-UI-R] PhoneInput · render", () => {
  it("[GA-TEL-UI-R1] no controlado: hidden con el E.164 y `name`; el visible sin `name`, en formato nacional", () => {
    const h = html(<PhoneInput name="phone" defaultValue="011 15 2345-6789" label="Teléfono" />);
    expect(attr(hidden(h), "name")).toBe("phone");
    expect(attr(hidden(h), "value")).toBe("+5491123456789");
    const v = visible(h);
    expect(attr(v, "name")).toBeUndefined();
    expect(attr(v, "value")).toBe("11 2345-6789");
    expect(attr(v, "inputMode") ?? attr(v, "inputmode")).toBe("tel");
    expect(attr(v, "autoComplete") ?? attr(v, "autocomplete")).toBe("tel-national");
    expect(attr(v, "maxLength") ?? attr(v, "maxlength")).toBe("24");
  });

  it("[GA-TEL-UI-R2] controlado: refleja `value` y, sin `name`, no hay hidden", () => {
    const h = html(<PhoneInput value="+541143215678" onChange={() => {}} label="Teléfono" />);
    expect(hidden(h)).toBe("");
    expect(attr(visible(h), "value")).toBe("11 4321-5678");
    // Fijo guardado: la ayuda dice que no sirve para WhatsApp. GA WA2 · ZF2 (ZB-2): sin interruptor Celular / Fijo (el
    // tipo lo dice el número guardado; aparece solo si la persona tipea un ambiguo, `[GA-WA2-ZF2-2]`).
    expect(h).not.toContain("data-phone-kind");
    expect(h).toContain("Es un fijo: no sirve para WhatsApp");
  });

  it("[GA-TEL-UI-R3] ayuda con `aria-describedby` y chip «WhatsApp ✓» en texto", () => {
    const h = html(<PhoneInput name="phone" defaultValue="+5491123456789" label="Celular" mode="mobile" />);
    const describedBy = attr(visible(h), "aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(h).toContain(`id="${describedBy}"`);
    expect(h).toContain("Se guarda como +54 9 11 2345-6789");
    expect(h).toMatch(/data-phone-chip[^>]*>WhatsApp ✓</);
    // En `mobile` no hay interruptor aunque el número releído sea ambiguo.
    expect(h).not.toContain("data-phone-kind");
  });

  it("[GA-TEL-UI-R4] adorno «+54» visible con un nacional; no aparece con `+` o `00`", () => {
    expect(html(<PhoneInput name="p" defaultValue="" />)).toMatch(/data-phone-prefix[^>]*>\+54</);
    expect(html(<PhoneInput name="p" defaultValue="+5491123456789" />)).toContain("data-phone-prefix");
    const foreign = html(<PhoneInput name="p" defaultValue="+59899123456" />);
    expect(foreign).not.toContain("data-phone-prefix");
    expect(foreign).toContain("Número del exterior: se guarda como +59899123456");
    expect(html(<PhoneInput value="0059899123456" onChange={() => {}} />)).not.toContain("data-phone-prefix");
  });

  it("[GA-TEL-UI-R5] fijo en `mobile` → error (`role=\"alert\"`, `aria-invalid`) y el E.164 del fijo en el hidden", () => {
    const h = html(<PhoneInput name="wa" defaultValue="+541143215678" mode="mobile" label="WhatsApp" />);
    const v = visible(h);
    expect(attr(v, "aria-invalid")).toBe("true");
    const err = attr(v, "aria-describedby");
    expect(h).toMatch(new RegExp(`id="${err}" role="alert"[^>]*>Tiene que ser un celular con WhatsApp: el número que cargaste es un fijo.<`));
    // No el texto nacional: releído en el server sería un celular ambiguo y pasaría.
    expect(attr(hidden(h), "value")).toBe("+541143215678");
  });

  it("[GA-TEL-UI-R6] valor viejo que no parsea: aviso (no error) y viaja tal cual", () => {
    const h = html(<PhoneInput name="phone" defaultValue="int. 204" />);
    expect(attr(visible(h), "aria-invalid")).toBeUndefined();
    expect(h).not.toContain('role="alert"');
    expect(h).toContain("no reconocemos");
    expect(attr(hidden(h), "value")).toBe("int. 204");
  });

  it("[GA-TEL-UI-R7] error de afuera (server) cuando el campo no tiene uno propio; `hint` cuando no hay ayuda", () => {
    const withErr = html(<PhoneInput name="p" defaultValue="" error="Cargá el teléfono." />);
    expect(withErr).toMatch(/role="alert"[^>]*>Cargá el teléfono.</);
    const withHint = html(<PhoneInput name="p" defaultValue="" hint="Lo usamos para avisarte del turno." />);
    expect(withHint).toContain("Lo usamos para avisarte del turno.");
    expect(attr(visible(withHint), "aria-describedby")).toBeTruthy();
  });

  it("[GA-TEL-UI-R8] compact: sin rótulo visible, nombre accesible por `ariaLabel`; `autoComplete=\"off\"` para terceros", () => {
    const h = html(<PhoneInput name="p" variant="compact" ariaLabel="Teléfono de emergencia" autoComplete="off" />);
    expect(h).not.toContain("<label");
    const v = visible(h);
    expect(attr(v, "aria-label")).toBe("Teléfono de emergencia");
    expect(attr(v, "autoComplete") ?? attr(v, "autocomplete")).toBe("off");
  });

  it("[GA-TEL-UI-R9] el hidden dispara `input` que burbujea DESPUÉS del cambio (para `useFormDirty`), no al montar", () => {
    const src = readFileSync(join(process.cwd(), "components/ui/phone-input.tsx"), "utf8");
    expect(src).toMatch(/useEffect\(\(\) => \{\s*if \(firstSubmit\.current\) \{[\s\S]*?notifyHiddenInput\(hiddenRef\.current\);\s*\}, \[view\.submitValue\]\);/);
    expect(src).toMatch(/<input ref=\{hiddenRef\} type="hidden" name=\{name\}/);
  });
});

/**
 * [GA-TEL-UI*] GA WA2 · TEL-UI (C-TEL-3, D-TEL-1, D-TEL-3) · Lógica pura de `PhoneInput`
 * (`components/ui/phone-input-logic.ts`): texto ↔ E.164, ayuda, error, interruptor «Celular / Fijo», hidden y el aviso
 * del valor viejo. Símbolos reales; el parseo es el de `lib/phone.ts` sin mocks.
 */
import { describe, expect, it } from "vitest";
import {
  PHONE_INPUT_COPY,
  derivePhoneInput,
  initialPhoneInput,
  kindAfterEdit,
  looksInternational,
  notifyHiddenInput,
  phoneChangeMeta,
  settlePhoneText,
  type PhoneInputOptions,
} from "@/components/ui/phone-input-logic";
import { PHONE_COPY } from "@/lib/phone-schema";

const any = (o: Partial<PhoneInputOptions> = {}): PhoneInputOptions => ({ mode: "any", kindChoice: "mobile", settled: true, ...o });
const mobile = (o: Partial<PhoneInputOptions> = {}): PhoneInputOptions => any({ mode: "mobile", ...o });

describe("[GA-TEL-UI] PhoneInput · lógica", () => {
  it("[GA-TEL-UI1] celular: E.164 en el hidden, «Se guarda como +54 9 11 2345-6789» y chip «WhatsApp ✓»", () => {
    for (const t of ["011 15 2345-6789", "+54 9 11 2345 6789", "11 2345 6789"]) {
      const v = derivePhoneInput(t, any());
      expect(v.e164, t).toBe("+5491123456789");
      expect(v.submitValue).toBe("+5491123456789");
      expect(v.invalid).toBe(false);
      expect(v.error).toBeNull();
      expect(v.help).toEqual({ tone: "ok", text: "Se guarda como +54 9 11 2345-6789", chip: "WhatsApp ✓" });
      expect(v.whatsApp).toBe(true);
    }
  });

  it("[GA-TEL-UI2] fijo en `any`: se acepta con «Es un fijo: no sirve para WhatsApp», sin chip", () => {
    const v = derivePhoneInput("011 4321-5678", any());
    expect(v.e164).toBe("+541143215678");
    expect(v.kind).toBe("landline");
    expect(v.invalid).toBe(false);
    expect(v.help?.tone).toBe("warn");
    expect(v.help?.text.startsWith(PHONE_INPUT_COPY.landlineInAny)).toBe(true);
    expect(v.help?.text).toContain("+54 11 4321-5678");
    expect(v.help?.chip).toBeNull();
  });

  it("[GA-TEL-UI3] fijo en `mobile`: error en el acto (aun escribiendo), sin E.164; el hidden lleva el E.164 del fijo (el server lo rechaza igual)", () => {
    const v = derivePhoneInput("011 4321-5678", mobile({ settled: false }));
    expect(v.e164).toBeNull();
    expect(v.invalid).toBe(true);
    expect(v.error).toBe(PHONE_COPY.landlineForWa);
    expect(v.submitValue).toBe("+541143215678");
  });

  it("[GA-TEL-UI4] interruptor «Celular / Fijo» SOLO con ambiguo y `mode === \"any\"` (D-TEL-1)", () => {
    expect(derivePhoneInput("11 2345 6789", any()).showKindToggle).toBe(true);
    expect(derivePhoneInput("11 2345 6789", mobile()).showKindToggle).toBe(false);
    expect(derivePhoneInput("011 15 2345 6789", any()).showKindToggle).toBe(false);
    expect(derivePhoneInput("011 4321 5678", any()).showKindToggle).toBe(false);
    expect(derivePhoneInput("+598 99 123 456", any()).showKindToggle).toBe(false);
    // Elegir «Fijo» cambia el E.164 que viaja.
    const fijo = derivePhoneInput("11 4321 5678", any({ kindChoice: "landline" }));
    expect(fijo.e164).toBe("+541143215678");
    expect(fijo.kind).toBe("landline");
    expect(fijo.showKindToggle).toBe(true);
  });

  it("[GA-TEL-UI5] extranjero (D-TEL-3): aceptado con «Número del exterior: …»; con `arOnly`, error", () => {
    const v = derivePhoneInput("+598 99 123 456", any());
    expect(v.e164).toBe("+59899123456");
    expect(v.help?.text).toBe("Número del exterior: se guarda como +59899123456");
    expect(v.showPrefix).toBe(false);
    const ar = derivePhoneInput("+598 99 123 456", mobile({ arOnly: true }));
    expect(ar.e164).toBeNull();
    expect(ar.error).toBe(PHONE_COPY.foreignNotAllowed);
    expect(ar.submitValue).toBe("+59899123456");
  });

  it("[GA-TEL-UI6] incompleto: sin error mientras escribe; al salir, «Falta el código de área…» o «Revisá el teléfono.»", () => {
    const typing = derivePhoneInput("4321-5678", any({ settled: false }));
    expect(typing.error).toBeNull();
    expect(typing.invalid).toBe(true);
    expect(typing.submitValue).toBe("4321-5678");
    expect(derivePhoneInput("4321-5678", any()).error).toBe(PHONE_COPY.missingArea);
    expect(derivePhoneInput("12", any()).error).toBe(PHONE_COPY.invalid);
  });

  it("[GA-TEL-UI7] vacío: ni error ni bloqueo; el hidden va vacío", () => {
    for (const t of ["", "   "]) {
      const v = derivePhoneInput(t, mobile());
      expect(v).toMatchObject({ empty: true, invalid: false, error: null, submitValue: "", e164: null, help: null });
    }
  });

  it("[GA-TEL-UI8] valor viejo que no parsea: aviso (no error ni bloqueo) hasta editarlo; viaja tal cual", () => {
    const init = initialPhoneInput("int. 204");
    expect(init).toEqual({ text: "int. 204", kindChoice: "mobile", legacy: true, kindKnown: false });
    const v = derivePhoneInput(init.text, any({ legacyUntouched: true }));
    expect(v.invalid).toBe(false);
    expect(v.error).toBeNull();
    expect(v.help).toEqual({ tone: "warn", text: PHONE_INPUT_COPY.legacy, chip: null });
    expect(v.submitValue).toBe("int. 204");
    // Editado, pasa a ser un número inválido más.
    expect(derivePhoneInput("int. 2045", any()).error).toBe(PHONE_COPY.invalid);
  });

  it("[GA-TEL-UI9] adorno «+54»: visible salvo que el texto arranque con `+` o `00`", () => {
    expect(looksInternational("11 2345")).toBe(false);
    expect(looksInternational("  +598")).toBe(true);
    expect(looksInternational("0054 9 11")).toBe(true);
    expect(looksInternational("011 15")).toBe(false);
    expect(derivePhoneInput("", any()).showPrefix).toBe(true);
    expect(derivePhoneInput("00598 99 123 456", any()).showPrefix).toBe(false);
  });

  it("[GA-TEL-UI10] estado inicial: nacional formateado y el tipo del guardado (un fijo arranca en «Fijo»)", () => {
    expect(initialPhoneInput("+5491123456789")).toEqual({ text: "11 2345-6789", kindChoice: "mobile", legacy: false, kindKnown: true });
    const fijo = initialPhoneInput("+541143215678");
    expect(fijo).toEqual({ text: "11 4321-5678", kindChoice: "landline", legacy: false, kindKnown: true });
    // Releído con ese tipo, sigue siendo el mismo fijo (no se convierte en celular al abrir el formulario).
    expect(derivePhoneInput(fijo.text, any({ kindChoice: fijo.kindChoice })).e164).toBe("+541143215678");
    expect(initialPhoneInput("+59899123456").text).toBe("+59899123456");
    expect(initialPhoneInput(null)).toEqual({ text: "", kindChoice: "mobile", legacy: false, kindKnown: false });
    // Un crudo viejo que SÍ parsea entra normalizado, sin aviso.
    expect(initialPhoneInput("011 15 2345-6789")).toEqual({ text: "11 2345-6789", kindChoice: "mobile", legacy: false, kindKnown: true });
  });

  it("[GA-TEL-UI11] al salir: formato nacional y el tipo fijado por lo cargado (`+54 11 …` sigue fijo)", () => {
    const s = settlePhoneText("+54 11 4321 5678", "mobile");
    expect(s).toEqual({ text: "11 4321-5678", kindChoice: "landline", kindKnown: true });
    expect(derivePhoneInput(s.text, any({ kindChoice: s.kindChoice })).e164).toBe("+541143215678");
    expect(settlePhoneText("0351 15 123-4567", "mobile")).toEqual({ text: "351 123-4567", kindChoice: "mobile", kindKnown: true });
    expect(settlePhoneText("+598 99 123 456", "landline")).toEqual({ text: "+59899123456", kindChoice: "landline", kindKnown: true });
    expect(settlePhoneText("4321", "mobile")).toEqual({ text: "4321", kindChoice: "mobile", kindKnown: false });
  });

  it("[GA-TEL-UI12] al escribir: un número no ambiguo alinea el interruptor; uno ambiguo respeta la elección", () => {
    expect(kindAfterEdit("011 4321 5678", "mobile")).toBe("landline");
    expect(kindAfterEdit("+54 9 11 4321 5678", "landline")).toBe("mobile");
    expect(kindAfterEdit("11 4321 5678", "landline")).toBe("landline");
    expect(kindAfterEdit("11 43", "landline")).toBe("landline");
  });

  it("[GA-TEL-UI13] meta de `onChange` y aviso del hidden (`input` que burbujea, para `useFormDirty`)", () => {
    const v = derivePhoneInput("011 4321 5678", mobile());
    expect(phoneChangeMeta("011 4321 5678", v)).toEqual({ valid: false, empty: false, kind: "landline", whatsApp: false, raw: "011 4321 5678" });
    const seen: Event[] = [];
    const target = new EventTarget();
    target.addEventListener("input", (e) => seen.push(e));
    notifyHiddenInput(target);
    notifyHiddenInput(null);
    expect(seen).toHaveLength(1);
    expect(seen[0].type).toBe("input");
    expect(seen[0].bubbles).toBe(true);
  });
});

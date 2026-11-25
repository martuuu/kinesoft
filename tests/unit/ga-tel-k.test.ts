/**
 * GA WA2 · TEL-K · `lib/phone.ts` (C-TEL-1) y `lib/phone-schema.ts` (C-TEL-2): parseo a E.164 con tipo, formato,
 * clave de comparación, WhatsApp y los campos zod. Los shims viejos (`phone-e164`, `phone-format`) los custodian
 * `phone-e164.test.ts` (intacto) y los casos [GA-TEL-K19..20].
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  parsePhone,
  formatPhone,
  formatPhoneNational,
  phoneKey,
  isWhatsAppCapable,
  toWhatsAppE164,
  waMeHref,
  fromWaId,
  type ParsedPhone,
} from "@/lib/phone";
import { phoneField, phonePatchField, PHONE_COPY } from "@/lib/phone-schema";
import { normalizeArMobile } from "@/lib/phone-e164";
import { formatArPhone } from "@/lib/phone-format";

const mob = (nsn: string, ambiguous = false): ParsedPhone => ({
  ok: true, e164: `+549${nsn}`, kind: "mobile", nsn, ambiguous, whatsApp: true,
});
const fix = (nsn: string, ambiguous = false): ParsedPhone => ({
  ok: true, e164: `+54${nsn}`, kind: "landline", nsn, ambiguous, whatsApp: false,
});
const ext = (digits: string): ParsedPhone => ({
  ok: true, e164: `+${digits}`, kind: "foreign", nsn: null, ambiguous: false, whatsApp: true,
});
const bad = (reason: "empty" | "missing_area_code" | "invalid"): ParsedPhone => ({ ok: false, reason });

describe("[GA-TEL-K] parsePhone · tabla de ejemplos", () => {
  const table: Array<[string, string | null | undefined, ParsedPhone]> = [
    ["K1 celular con 0 y 15", "011 15 2345-6789", mob("1123456789")],
    ["K1 celular con 0 y 15 (Córdoba)", "0351 155 123456", mob("3515123456")],
    ["K1 celular sin 0, con 15", "11 15 2345 6789", mob("1123456789")],
    ["K2 +54 9", "+54 9 11 2345-6789", mob("1123456789")],
    ["K2 +54 9 pegado", "+5491123456789", mob("1123456789")],
    ["K2 54 9 sin +", "5491123456789", mob("1123456789")],
    ["K3 +54 sin 9 con 15", "+54 11 15 2345 6789", mob("1123456789")],
    ["K3 00 54 9", "0054 9 11 2345 6789", mob("1123456789")],
    ["K4 fijo nacional", "011 4321-5678", fix("1143215678")],
    ["K4 fijo de 3", "(0351) 423-4567", fix("3514234567")],
    ["K4 fijo +54 sin 9", "+54 11 4321 5678", fix("1143215678")],
    ["K5 ambiguo de 10 → celular", "11 2345 6789", mob("1123456789", true)],
    ["K5 ambiguo de 10 (351)", "351 512 3456", mob("3515123456", true)],
    ["K6 extranjero +", "+598 99 123 456", ext("59899123456")],
    ["K6 extranjero 00", "00 1 415 555 0100", ext("14155550100")],
    ["K7 falta área (8)", "4321-5678", bad("missing_area_code")],
    ["K7 falta área (15 + 8)", "15 2345 6789", bad("missing_area_code")],
    ["K8 vacío", "", bad("empty")],
    ["K8 null", null, bad("empty")],
    ["K8 sin dígitos", "sin teléfono", bad("empty")],
    ["K9 área inexistente", "45 2345 6789", bad("invalid")],
    ["K9 0800", "0800 333 1234", bad("invalid")],
    ["K9 +54 9 corto", "+54 9 11 2345", bad("invalid")],
    ["K9 extranjero corto", "+1 23", bad("invalid")],
    ["K10 dos números pegados", "11 2345 6789 / 11 9876 5432", bad("invalid")],
  ];
  for (const [label, raw, want] of table) {
    it(`[GA-TEL-${label.split(" ")[0]}] ${label.slice(label.indexOf(" ") + 1)}: ${JSON.stringify(raw)}`, () => {
      expect(parsePhone(raw)).toEqual(want);
    });
  }

  it("[GA-TEL-K5] assume: landline resuelve el ambiguo como fijo (y solo el ambiguo)", () => {
    expect(parsePhone("11 2345 6789", { assume: "landline" })).toEqual(fix("1123456789", true));
    expect(parsePhone("011 15 2345 6789", { assume: "landline" })).toEqual(mob("1123456789"));
    expect(parsePhone("+5491123456789", { assume: "landline" })).toEqual(mob("1123456789"));
  });
});

describe("[GA-TEL-K11] parse(format(x)) estable", () => {
  const inputs = [
    "011 15 2345-6789", "0351 155 123456", "03541 15 412345", "02966 15 123456", "011 4321-5678", "(0351) 423-4567",
    "+598 99 123 456", "+5491123456789",
  ];
  for (const raw of inputs) {
    it(JSON.stringify(raw), () => {
      const p = parsePhone(raw);
      expect(p.ok).toBe(true);
      if (!p.ok) return;
      const shown = formatPhone(raw);
      expect(parsePhone(shown)).toEqual({ ...p, ambiguous: false });
      expect(formatPhone(shown)).toBe(shown);
      // El nacional, releído, da el mismo número (ambiguo si no lleva 0/15, que es como lo muestra el input).
      if (p.kind !== "foreign") {
        const back = parsePhone(formatPhoneNational(p.e164), { assume: p.kind === "landline" ? "landline" : "mobile" });
        expect(back.ok && back.e164).toBe(p.e164);
      }
    });
  }
});

describe("[GA-TEL-K12] formatPhone / formatPhoneNational", () => {
  it("celular, fijo, extranjero y crudo", () => {
    expect(formatPhone("011 15 2345-6789")).toBe("+54 9 11 2345-6789");
    expect(formatPhone("+5493515123456")).toBe("+54 9 351 512-3456");
    expect(formatPhone("+5492966123456")).toBe("+54 9 2966 12-3456");
    expect(formatPhone("011 4321-5678")).toBe("+54 11 4321-5678");
    expect(formatPhone("+598 99 123 456")).toBe("+59899123456");
    expect(formatPhone("  4321-5678 ")).toBe("4321-5678");
    expect(formatPhone(null)).toBe("");
    expect(formatPhoneNational("+5491123456789")).toBe("11 2345-6789");
    expect(formatPhoneNational("+543514234567")).toBe("351 423-4567");
    expect(formatPhoneNational("+59899123456")).toBe("+59899123456");
    expect(formatPhoneNational("cualquier cosa")).toBe("cualquier cosa");
  });
});

describe("[GA-TEL-K13] phoneKey ignora el 9", () => {
  it("las tres formas del mismo celular dan la misma clave", () => {
    const k = phoneKey("011 15 2345-6789");
    expect(k).toBe("ar:1123456789");
    expect(phoneKey("+5491123456789")).toBe(k);
    expect(phoneKey("1123456789")).toBe(k);
    expect(phoneKey("+54 11 2345 6789")).toBe(k);
  });
  it("extranjero, sin área, distintos y vacío", () => {
    expect(phoneKey("+598 99 123 456")).toBe("+59899123456");
    expect(phoneKey("4321-5678")).toBe("d:43215678");
    expect(phoneKey("15 4321-5678")).toBe(phoneKey("4321-5678"));
    expect(phoneKey("011 15 2345-6789")).not.toBe(phoneKey("011 15 2345-6780"));
    expect(phoneKey("123")).toBeNull();
    expect(phoneKey("")).toBeNull();
    expect(phoneKey(undefined)).toBeNull();
  });
});

describe("[GA-TEL-K14] fromWaId", () => {
  it("54 sin 9 → +549; con 9, extranjero y basura", () => {
    expect(fromWaId("541123456789")).toBe("+5491123456789");
    expect(fromWaId("5491123456789")).toBe("+5491123456789");
    expect(fromWaId("+541123456789")).toBe("+5491123456789");
    expect(fromWaId("59899123456")).toBe("+59899123456");
    expect(fromWaId("0123")).toBeNull();
    expect(fromWaId(5491123456789)).toBeNull();
    expect(fromWaId(null)).toBeNull();
  });
});

describe("[GA-TEL-K15] isWhatsAppCapable / toWhatsAppE164 / waMeHref", () => {
  it("celular y extranjero sí; fijo e inválido no", () => {
    expect(isWhatsAppCapable("011 15 2345-6789")).toBe(true);
    expect(isWhatsAppCapable("+598 99 123 456")).toBe(true);
    expect(isWhatsAppCapable("011 4321-5678")).toBe(false);
    expect(isWhatsAppCapable("4321-5678")).toBe(false);
    expect(toWhatsAppE164("11 2345 6789")).toBe("+5491123456789");
    expect(toWhatsAppE164("+54 11 4321 5678")).toBeNull();
  });
  it("waMeHref con y sin destinatario, con y sin texto", () => {
    expect(waMeHref("011 15 2345-6789")).toBe("https://wa.me/5491123456789");
    expect(waMeHref("011 15 2345-6789", "Hola, ¿todo bien?")).toBe(
      `https://wa.me/5491123456789?text=${encodeURIComponent("Hola, ¿todo bien?")}`,
    );
    expect(waMeHref("011 4321-5678", "Hola")).toBe("https://wa.me/?text=Hola");
    expect(waMeHref(null)).toBe("https://wa.me/");
  });
});

const parse = <T>(s: z.ZodType<T>, v: unknown) => s.safeParse(v);
const msg = (r: { success: boolean; error?: z.ZodError }) => (r.success ? null : r.error!.issues[0]!.message);

describe("[GA-TEL-K16] phoneField", () => {
  it("siempre devuelve E.164 (celular, fijo, extranjero)", () => {
    const f = phoneField();
    expect(parse(f, "011 15 2345-6789")).toEqual({ success: true, data: "+5491123456789" });
    expect(parse(f, "011 4321-5678")).toEqual({ success: true, data: "+541143215678" });
    expect(parse(f, "+598 99 123 456")).toEqual({ success: true, data: "+59899123456" });
  });
  it("vacío: requerido por defecto, null con optional", () => {
    for (const v of ["", "   ", null, undefined]) {
      expect(msg(parse(phoneField(), v))).toBe(PHONE_COPY.required);
      expect(parse(phoneField({ optional: true }), v)).toEqual({ success: true, data: null });
    }
  });
  it("mensajes literales de PHONE_COPY", () => {
    expect(msg(parse(phoneField(), "4321-5678"))).toBe("Falta el código de área (por ejemplo, 11 o 351).");
    expect(msg(parse(phoneField(), "45 2345 6789"))).toBe("Revisá el teléfono.");
    expect(msg(parse(phoneField(), 1234))).toBe("Revisá el teléfono.");
    expect(msg(parse(phoneField({ mobileOnly: true }), "011 4321-5678"))).toBe(
      "Tiene que ser un celular con WhatsApp: el número que cargaste es un fijo.",
    );
    expect(msg(parse(phoneField({ arOnly: true }), "+598 99 123 456"))).toBe(PHONE_COPY.foreignNotAllowed);
  });
});

describe("[GA-TEL-K17] phoneField mobileOnly / arOnly", () => {
  it("mobileOnly acepta celular, ambiguo y extranjero; arOnly + mobileOnly solo celular AR", () => {
    const m = phoneField({ mobileOnly: true });
    expect(parse(m, "11 2345 6789")).toEqual({ success: true, data: "+5491123456789" });
    expect(parse(m, "+598 99 123 456")).toEqual({ success: true, data: "+59899123456" });
    const ar = phoneField({ mobileOnly: true, arOnly: true });
    expect(parse(ar, "0351 15 512-3456")).toEqual({ success: true, data: "+5493515123456" });
    expect(parse(ar, "+598 99 123 456").success).toBe(false);
    expect(parse(ar, "+54 351 423 4567").success).toBe(false);
  });
  it("dentro de un z.object, la clave que falta con optional da null", () => {
    const s = z.object({ name: z.string(), phone: phoneField({ optional: true }) });
    expect(s.parse({ name: "A" })).toEqual({ name: "A", phone: null });
  });
});

describe("[GA-TEL-K18] phonePatchField", () => {
  it("undefined = no tocar; '' / null = borrar; valor = E.164", () => {
    const p = phonePatchField({ optional: true });
    expect(parse(p, undefined)).toEqual({ success: true, data: undefined });
    expect(parse(p, "")).toEqual({ success: true, data: null });
    expect(parse(p, null)).toEqual({ success: true, data: null });
    expect(parse(p, "011 15 2345-6789")).toEqual({ success: true, data: "+5491123456789" });
    expect(msg(parse(p, "4321-5678"))).toBe(PHONE_COPY.missingArea);
  });
  it("sin optional, borrar es requerido pero no tocar pasa; la clave ausente no viaja", () => {
    const p = phonePatchField({ mobileOnly: true });
    expect(parse(p, undefined)).toEqual({ success: true, data: undefined });
    expect(msg(parse(p, ""))).toBe(PHONE_COPY.required);
    expect(msg(parse(p, "011 4321-5678"))).toBe(PHONE_COPY.landlineForWa);
    const s = z.object({ id: z.string(), phone: phonePatchField() });
    expect(s.parse({ id: "x" })).toEqual({ id: "x", phone: undefined });
  });
});

describe("[GA-TEL-K19] shim phone-e164 sigue rechazando extranjeros y fijos", () => {
  it("not_ar para todo internacional ajeno, aun con largo imposible", () => {
    expect(normalizeArMobile("+598 99 123 456")).toEqual({ ok: false, reason: "not_ar" });
    expect(normalizeArMobile("+1 23")).toEqual({ ok: false, reason: "not_ar" });
    expect(normalizeArMobile("011 4321-5678")).toEqual({ ok: false, reason: "landline" });
    expect(normalizeArMobile("11 2345 6789")).toEqual({ ok: true, e164: "+5491123456789" });
  });
});

describe("[GA-TEL-K20] shim phone-format: solo el E.164 del celular, lo demás tal cual", () => {
  it("mismo comportamiento que CZ", () => {
    expect(formatArPhone("+5491122223333")).toBe("+54 9 11 2222-3333");
    expect(formatArPhone("+5492966123456")).toBe("+54 9 2966 12-3456");
    // Área inexistente: CZ la agrupaba igual (formatPhone la devolvería cruda).
    expect(formatArPhone("+5494512345678")).toBe("+54 9 4512 34-5678");
    expect(formatArPhone("011 15 2222-3333")).toBe("011 15 2222-3333");
    expect(formatArPhone("+541143215678")).toBe("+541143215678");
    expect(formatArPhone(null)).toBe("");
  });
});

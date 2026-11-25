/**
 * [GA-TEL-UP2-L*] GA WA2 · TEL-U-PAT2 (W3b; C-TEL-1/2, «Adopción» filas 3-4, D-TEL-2, D-TEL-4) · lógica pura de
 * «Editar paciente»:
 *  - D-TEL-4: el teléfono y «Otros teléfonos» que no se tocaron NO viajan en `updatePatient`. Antes viajaban siempre y
 *    el server (`phonePatchField` / `phoneField`) rechazaba el pedido ENTERO si la ficha tenía un crudo viejo que no
 *    parsea («4321-5678», sin área; D-TEL-2 = sin backfill): no se podía corregir ni el nombre.
 *  - «Otros teléfonos» valida con `parsePhone` + `PHONE_COPY` (la copy del server) y repetido = `phoneKey`.
 * Contra el schema REAL del server (`PatientUpdate`), no contra una copia.
 */
import { describe, it, expect } from "vitest";
import { patientExtrasPayload, patientUpdatePayload, samePhoneAsInitial } from "@/components/patients/patient-form-payload";
import { CONTACT_LIST_COPY, addContact, contactKey } from "@/components/patients/profile/contact-list-logic";
import { PatientUpdate } from "@/lib/validation";
import { PHONE_COPY } from "@/lib/phone-schema";

const form = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });
const OLD_RAW = "4321-5678";

describe("[GA-TEL-UP2-L1] D-TEL-4: el teléfono que no se tocó no viaja", () => {
  it("igual al crudo, igual al E.164 que sale de parsearlo, o vacío contra null = no tocado", () => {
    expect(samePhoneAsInitial(OLD_RAW, OLD_RAW)).toBe(true);
    expect(samePhoneAsInitial(" 4321-5678 ", OLD_RAW)).toBe(true);
    expect(samePhoneAsInitial("+5491123456789", "011 15 2345-6789")).toBe(true);
    expect(samePhoneAsInitial("", null)).toBe(true);
    expect(samePhoneAsInitial("", undefined)).toBe(true);
  });

  it("otro número, borrarlo o pasar de celular a fijo (interruptor) SÍ es un cambio", () => {
    expect(samePhoneAsInitial("+5491199998888", "011 15 2345-6789")).toBe(false);
    expect(samePhoneAsInitial("", "+5491123456789")).toBe(false);
    expect(samePhoneAsInitial("+541123456789", "1123456789")).toBe(false);
    expect(samePhoneAsInitial("+5491123456789", null)).toBe(false);
  });

  it("con `initial`, un crudo viejo intacto queda afuera del payload y el schema real lo acepta (cambiar el nombre guarda)", () => {
    const fd = form({ firstName: "Ana María", lastName: "Paz", phone: OLD_RAW, email: "" });
    const p = patientUpdatePayload("admin", "p1", null, fd, { phone: OLD_RAW });
    expect("phone" in p).toBe(false);
    const parsed = PatientUpdate.safeParse(p);
    expect(parsed.success, JSON.stringify(parsed)).toBe(true);
    if (parsed.success) expect(parsed.data.phone).toBeUndefined();
    // Sin la regla (como antes), el mismo formulario se rechazaba entero por el teléfono que nadie tocó.
    const before = PatientUpdate.safeParse(patientUpdatePayload("admin", "p1", null, fd));
    expect(before.success).toBe(false);
  });

  it("un teléfono editado sí viaja y el server lo guarda en E.164; vaciarlo viaja como borrar", () => {
    const edited = patientUpdatePayload("full", "p1", null, form({ firstName: "A", lastName: "B", phone: "+5491123456789" }), {
      phone: OLD_RAW,
    });
    expect(edited).toMatchObject({ phone: "+5491123456789" });
    const cleared = patientUpdatePayload("full", "p1", null, form({ firstName: "A", lastName: "B", phone: "" }), {
      phone: "+5491123456789",
    });
    expect(cleared).toMatchObject({ phone: "" });
    const parsed = PatientUpdate.safeParse(cleared);
    expect(parsed.success && parsed.data.phone).toBeNull();
  });

  it("sin `initial` (llamadores viejos) el teléfono viaja siempre, como antes", () => {
    expect(patientUpdatePayload("admin", "p1", null, form({ firstName: "A", lastName: "B", phone: OLD_RAW }))).toMatchObject({
      phone: OLD_RAW,
    });
  });
});

describe("[GA-TEL-UP2-L2] D-TEL-4: «Otros teléfonos» viaja solo si la lista cambió", () => {
  const initial = { otherPhones: [OLD_RAW, "+5491122223333"] };

  it("misma lista: sin `otherPhones` (un crudo viejo de la lista no bloquea); los emails viajan como siempre", () => {
    const p = patientExtrasPayload({ otherPhones: [OLD_RAW, "+5491122223333"], otherEmails: ["a@x.com"] }, initial);
    expect(p).toEqual({ otherEmails: ["a@x.com"] });
    const parsed = PatientUpdate.safeParse({ id: "p1", firstName: "A", lastName: "B", ...p });
    expect(parsed.success, JSON.stringify(parsed)).toBe(true);
  });

  it("quitar, agregar o reordenar es un cambio: la lista viaja entera", () => {
    expect(patientExtrasPayload({ otherPhones: ["+5491122223333"], otherEmails: [] }, initial)).toEqual({
      otherPhones: ["+5491122223333"],
      otherEmails: [],
    });
    expect(patientExtrasPayload({ otherPhones: ["+5491122223333", OLD_RAW], otherEmails: [] }, initial).otherPhones).toEqual([
      "+5491122223333",
      OLD_RAW,
    ]);
    expect(patientExtrasPayload({ otherPhones: [], otherEmails: [] }, initial).otherPhones).toEqual([]);
  });

  it("sin `initial` viaja como antes; sin `extras`, nada", () => {
    expect(patientExtrasPayload({ otherPhones: [OLD_RAW], otherEmails: [] })).toEqual({ otherPhones: [OLD_RAW], otherEmails: [] });
    expect(patientExtrasPayload(undefined, initial)).toEqual({});
  });
});

describe("[GA-TEL-UP2-L3] «Otros teléfonos»: `parsePhone` + `PHONE_COPY` y repetido por `phoneKey`", () => {
  it("la copy es la del server", () => {
    expect(CONTACT_LIST_COPY.phone.invalid).toBe(PHONE_COPY.invalid);
    expect(CONTACT_LIST_COPY.phone.missingArea).toBe(PHONE_COPY.missingArea);
  });

  it("sin código de área o inválido avisa con la copy de `PHONE_COPY` (antes alcanzaban 6 números)", () => {
    expect(addContact("phone", [], OLD_RAW)).toEqual({ kind: "error", message: PHONE_COPY.missingArea });
    expect(addContact("phone", [], "abc")).toEqual({ kind: "error", message: PHONE_COPY.invalid });
  });

  it("suma en E.164: celular, fijo y del exterior", () => {
    expect(addContact("phone", [], "011 15 2345-6789")).toEqual({ kind: "added", list: ["+5491123456789"] });
    expect(addContact("phone", [], "011 4321-5678")).toEqual({ kind: "added", list: ["+541143215678"] });
    expect(addContact("phone", [], "+598 99 123 456")).toEqual({ kind: "added", list: ["+59899123456"] });
    // El borrador que manda el `PhoneInput` ya en E.164 (por ejemplo, un fijo elegido con el interruptor) queda igual.
    expect(addContact("phone", [], "+541123456789")).toEqual({ kind: "added", list: ["+541123456789"] });
  });

  it("repetido = misma `phoneKey` (la del server): un crudo viejo de la lista también cuenta", () => {
    expect(contactKey("phone", "011 15 2345-6789")).toBe(contactKey("phone", "+5491123456789"));
    expect(contactKey("phone", OLD_RAW)).toBe("d:43215678");
    expect(addContact("phone", ["1123456789"], "+54 9 11 2345-6789")).toEqual({
      kind: "error",
      message: CONTACT_LIST_COPY.phone.duplicate,
    });
    expect(addContact("phone", [], "11 2345-6789", "011 15 2345-6789")).toEqual({
      kind: "error",
      message: CONTACT_LIST_COPY.phone.sameAsMain,
    });
    // Otro número del exterior con los mismos últimos 8 dígitos YA NO es «repetido» (antes sí, por los últimos 8).
    expect(addContact("phone", ["+5491123456789"], "+598 1123 456789").kind).toBe("added");
  });
});

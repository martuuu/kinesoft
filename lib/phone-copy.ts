/**
 * GA WA2 · Mensajes de error de los teléfonos (C-TEL-2), sin zod. Viven aparte de `lib/phone-schema.ts` para que el
 * cliente (`PhoneInput` en el turnero y el portal, la lista de otros teléfonos) los importe sin arrastrar zod a su
 * chunk (hallazgo de TEL-U-PUB en W3b). `lib/phone-schema.ts` los reexporta: la UI y el server dicen lo mismo.
 */
export const PHONE_COPY = {
  invalid: "Revisá el teléfono.",
  missingArea: "Falta el código de área (por ejemplo, 11 o 351).",
  landlineForWa: "Tiene que ser un celular con WhatsApp: el número que cargaste es un fijo.",
  foreignNotAllowed: "Tiene que ser un número de Argentina.",
  required: "Cargá el teléfono.",
} as const;

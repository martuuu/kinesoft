/**
 * GA WA2 · TEL-K (C-TEL-2) · El campo zod de todo teléfono (cliente y server). Siempre devuelve E.164 (o null si se
 * permite vacío): D-TEL-2 = lectura tolerante, E.164 al escribir. Antes cada schema tenía su `z.string()` (algunos
 * normalizaban con `normalizeArMobile`, la mayoría guardaba el crudo) y el mismo número quedaba de tres formas.
 *
 * Opciones:
 *   - `mobileOnly`: tiene que servir para WhatsApp (un fijo AR se rechaza; un extranjero pasa, D-TEL-3).
 *   - `arOnly`: solo números de Argentina (el CHECK `^\+549…` de `Practitioner.contactWhatsapp`, por ejemplo).
 *   - `optional`: vacío (`""`, espacios, `null`, `undefined`) → `null`. Sin él, vacío = «Cargá el teléfono.».
 *
 * Un 10 dígitos ambiguo (`11 2345 6789`) se toma como celular (D-TEL-1): la UI (`PhoneInput`) manda en el hidden el
 * E.164 que eligió la persona con el interruptor Celular / Fijo, que ya no es ambiguo.
 */
import { z } from "zod";
import { parsePhone } from "@/lib/phone";

export const PHONE_COPY = {
  invalid: "Revisá el teléfono.",
  missingArea: "Falta el código de área (por ejemplo, 11 o 351).",
  landlineForWa: "Tiene que ser un celular con WhatsApp: el número que cargaste es un fijo.",
  foreignNotAllowed: "Tiene que ser un número de Argentina.",
  required: "Cargá el teléfono.",
} as const;

type PhoneFieldOptions = { mobileOnly?: boolean; arOnly?: boolean; optional?: boolean };

const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** Valida y normaliza un valor NO undefined (ya resuelto el «no tocar» del parche). */
function check(v: unknown, o: PhoneFieldOptions, ctx: z.RefinementCtx): string | null {
  if (isBlank(v)) {
    if (o.optional) return null;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_COPY.required });
    return z.NEVER;
  }
  if (typeof v !== "string") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_COPY.invalid });
    return z.NEVER;
  }
  const r = parsePhone(v);
  if (!r.ok) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: r.reason === "missing_area_code" ? PHONE_COPY.missingArea : PHONE_COPY.invalid,
    });
    return z.NEVER;
  }
  if (o.arOnly && r.kind === "foreign") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_COPY.foreignNotAllowed });
    return z.NEVER;
  }
  if (o.mobileOnly && r.kind === "landline") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: PHONE_COPY.landlineForWa });
    return z.NEVER;
  }
  return r.e164;
}

/** Teléfono de alta o de reemplazo completo: E.164, o null si `optional` y vino vacío. */
/**
 * Tipo de ENTRADA de los dos campos: `string | null | undefined`. Sin el tercer parámetro, zod toma la entrada igual a la
 * salida (`string | null`) y la clave pasa a ser obligatoria en `z.input<…>`: los callers que omiten un teléfono opcional
 * (sedes sin teléfono, contacto sin WhatsApp) dejaban de compilar (cierre de W2b). Lo obligatorio lo sigue cuidando
 * `check` en runtime («Cargá el teléfono.»).
 */
type PhoneInputType = string | null | undefined;

export function phoneField(o: PhoneFieldOptions = {}): z.ZodType<string | null, z.ZodTypeDef, PhoneInputType> {
  // La entrada es `unknown` (FormData, JSON del cliente); el tipo público es el del contrato C-TEL-2.
  return z.unknown().transform((v, ctx) => check(v, o, ctx)) as unknown as z.ZodType<
    string | null,
    z.ZodTypeDef,
    PhoneInputType
  >;
}

/**
 * Teléfono de una edición (D-TEL-4): `undefined` = no tocar (el cliente no lo manda si no se editó, así un valor viejo
 * que no parsea no bloquea guardar otra cosa); `""` / `null` = borrar (o «Cargá el teléfono.» sin `optional`); lo demás,
 * como `phoneField`.
 */
export function phonePatchField(
  o: PhoneFieldOptions = {}
): z.ZodType<string | null | undefined, z.ZodTypeDef, PhoneInputType> {
  return z
    .unknown()
    .transform((v, ctx) => (v === undefined ? undefined : check(v, o, ctx))) as unknown as z.ZodType<
    string | null | undefined,
    z.ZodTypeDef,
    PhoneInputType
  >;
}

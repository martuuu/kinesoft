/**
 * CZ (ZG-2 punto 3 de BC3) · Un celular argentino en E.164 (`+5491122223333`) como lo lee una persona: «+54 9 11
 * 2222-3333». Antes el portal («Escribile al consultorio» de la cancelación tardía, `whatsappLabel`) y el pie de los mails
 * del consultorio mostraban el E.164 pegado, que no se lee ni se dicta.
 *
 * Puro y client-safe (sin dependencias: la regla de la tanda B es «nada de librerías nuevas», como `lib/phone-e164.ts`).
 * Solo da forma; no valida ni normaliza: quien llama ya tiene el E.164 de `toArMobileE164` o el que guardó el consultorio
 * (CHECK de M21: `+549` + 10 dígitos). Cualquier otra cosa vuelve TAL CUAL (recortada): un número raro se muestra como
 * se cargó antes que inventarle un formato.
 *
 * El área: el NSN tiene 10 dígitos = área + abonado. `11` (AMBA) es la única de 2 dígitos; de las que arrancan con 2 o 3,
 * las de 3 dígitos son las de la lista de abajo (plan de numeración de ENACOM) y el resto son de 4. Una que falte en la
 * lista solo se agrupa distinto (los dígitos son los mismos y el número se puede marcar igual).
 *
 *   `+5491122223333` → `+54 9 11 2222-3333`
 *   `+5493515123456` → `+54 9 351 512-3456`
 *   `+5492966123456` → `+54 9 2966 12-3456` (Río Gallegos, área de 4)
 */
const AREAS_3 = new Set([
  "220", "221", "223", "230", "236", "237", "249", "260", "261", "263", "264", "266", "280", "291", "294", "297", "298",
  "299", "336", "341", "342", "343", "345", "348", "351", "353", "358", "362", "364", "370", "376", "379", "380", "381",
  "383", "385", "387", "388",
]);

const AR_MOBILE_E164 = /^\+549(\d{10})$/;

/** Largo del área de un NSN argentino de 10 dígitos (2, 3 o 4). */
function areaLength(nsn: string): 2 | 3 | 4 {
  if (nsn.startsWith("11")) return 2;
  return AREAS_3.has(nsn.slice(0, 3)) ? 3 : 4;
}

/** «+54 9 <área> <abonado con guion>»; lo que no sea un celular AR en E.164 vuelve tal cual (recortado). */
export function formatArPhone(e164: string | null | undefined): string {
  const raw = (e164 ?? "").trim();
  const m = AR_MOBILE_E164.exec(raw);
  if (!m) return raw;
  const nsn = m[1]!;
  const len = areaLength(nsn);
  const area = nsn.slice(0, len);
  const local = nsn.slice(len);
  // Abonado de 8 (AMBA): 4-4; de 7: 3-4; de 6: 2-4. Los últimos 4 siempre van solos, como se dicta en AR.
  const cut = local.length - 4;
  return `+54 9 ${area} ${local.slice(0, cut)}-${local.slice(cut)}`;
}

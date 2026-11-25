/**
 * @deprecated GA WA2 · TEL-K: usá `formatPhone` de `lib/phone.ts`. Shim con el MISMO comportamiento que tenía CZ (ZG-2
 * punto 3 de BC3): solo da forma a un celular AR ya en E.164 (`+549` + 10 dígitos) y cualquier otra cosa vuelve TAL CUAL
 * (recortada). `formatPhone` en cambio parsea (un `011 15…` crudo también sale formateado, y los fijos también); por eso
 * el shim filtra antes con la misma regex de siempre.
 *
 *   `+5491122223333` → `+54 9 11 2222-3333`
 *   `+5493515123456` → `+54 9 351 512-3456`
 *   `+5492966123456` → `+54 9 2966 12-3456` (Río Gallegos, área de 4)
 */
import { groupArNsn } from "@/lib/phone";

const AR_MOBILE_E164 = /^\+549(\d{10})$/;

/** @deprecated usá `formatPhone` de `lib/phone.ts`. «+54 9 <área> <abonado con guion>»; lo demás, tal cual. */
export function formatArPhone(e164: string | null | undefined): string {
  const raw = (e164 ?? "").trim();
  const m = AR_MOBILE_E164.exec(raw);
  if (!m) return raw;
  // `groupArNsn` y no `formatPhone`: CZ formateaba cualquier `+549` + 10 dígitos aunque el área no existiera (y
  // `parsePhone` lo rechazaría y lo devolvería crudo).
  return `+54 9 ${groupArNsn(m[1]!)}`;
}

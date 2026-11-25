/**
 * @deprecated GA WA2 · TEL-K: usá `parsePhone` / `toWhatsAppE164` de `lib/phone.ts`. Shim con el MISMO comportamiento que
 * tenía WA-0 (§21.6), para que los llamadores viejos no cambien hasta que W2/W3 los adopten: solo celulares AR; un fijo,
 * un extranjero o un número sin área → `{ ok: false, reason }` (el drawer cae al `wa.me/?text=` sin destinatario).
 * `tests/unit/phone-e164.test.ts` lo custodia sin cambios.
 *
 * Diferencia con `parsePhone` que el shim tapa a mano: `parsePhone` acepta extranjeros solo con 8-15 dígitos (largo
 * E.164) y rechaza el resto como `invalid`; WA-0 devolvía `not_ar` para TODO internacional que no fuera `54`.
 */
import { parsePhone } from "@/lib/phone";

export type ArPhoneRejectReason =
  /** Vacío o sin dígitos. */
  | "empty"
  /** Fijo (con `0` de larga distancia y sin `15`, o `+54` sin el `9`). */
  | "landline"
  /** 8 dígitos o `15` + 8: celular o fijo local sin código de área (no se adivina el área). */
  | "missing_area_code"
  /** Internacional de otro país. */
  | "not_ar"
  /** Cualquier otra cosa: largo imposible, área inexistente, dos números en el mismo campo. */
  | "invalid";

export type ArMobileResult = { ok: true; e164: string } | { ok: false; reason: ArPhoneRejectReason };

/** ¿Internacional (`+…`, `00…`) de otro país? Misma detección que `parsePhone`. */
function isForeignIntl(raw: string): boolean {
  const s = raw.trim();
  let d = s.replace(/\D/g, "");
  if (!d) return false;
  const plus = s.startsWith("+");
  const viaZeros = !plus && d.startsWith("00");
  if (viaZeros) d = d.slice(2);
  return (plus || viaZeros) && !d.startsWith("54");
}

/** @deprecated usá `parsePhone` de `lib/phone.ts`. Teléfono cargado a mano → celular AR E.164, o el motivo. */
export function normalizeArMobile(raw: string | null | undefined): ArMobileResult {
  if (isForeignIntl(raw ?? "")) return { ok: false, reason: "not_ar" };
  const r = parsePhone(raw);
  if (!r.ok) return { ok: false, reason: r.reason };
  if (r.kind === "mobile") return { ok: true, e164: r.e164 };
  return { ok: false, reason: r.kind === "landline" ? "landline" : "not_ar" };
}

/** @deprecated usá `toWhatsAppE164` de `lib/phone.ts` (ojo: aquel acepta extranjeros). El E.164 o null. */
export function toArMobileE164(raw: string | null | undefined): string | null {
  const r = normalizeArMobile(raw);
  return r.ok ? r.e164 : null;
}

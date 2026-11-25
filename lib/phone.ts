/**
 * GA WA2 · TEL-K (C-TEL-1) · El módulo único de teléfonos: parsea lo que carga la gente, lo guarda en E.164 y lo
 * muestra como se dicta en Argentina. Absorbe `lib/phone-e164.ts` (WA-0, solo celulares AR) y `lib/phone-format.ts`
 * (CZ, solo formato del E.164 del celular), que quedan como shims `@deprecated` con el mismo comportamiento.
 *
 * Por qué uno solo: antes cada superficie guardaba el teléfono a su manera (`Patient.phone` crudo o E.164,
 * `Tenant.whatsapp` normalizado solo desde Configuración, `Location.phone` libre) y los links `wa.me` armaban el número
 * con los dígitos crudos (un `011 15…` abre «el número no está en WhatsApp»). Desde WA2 todo input pasa por acá y todo
 * schema por `lib/phone-schema.ts` (D-TEL-2: lectura tolerante, E.164 al escribir, sin backfill).
 *
 * Puro, client-safe y sin dependencias a propósito: `libphonenumber-js` son ≈ 140 KB de metadata para resolver AR, y la
 * regla del repo es «nada de librerías nuevas». El plan de numeración argentino alcanza:
 *
 *   - Número nacional significativo (NSN) = área + abonado = **10 dígitos**. El área es `11` (AMBA, la única de 2) o
 *     arranca con 2 o 3 (3-4 dígitos). Ninguna área arranca con 0, 1 (salvo 11) ni 4-9: eso separa el `15` del área
 *     sin una tabla de áreas.
 *   - Celular nacional: `0` + área + `15` + abonado. Internacional: `+54 9` + NSN (sin `0` ni `15`): es el de WhatsApp.
 *   - Fijo: `0` + área + abonado, o `+54` + NSN sin el `9`. Se acepta (D-TEL-1: el campo genérico admite fijos) pero
 *     `whatsApp: false`: WhatsApp no tiene cuentas en fijos argentinos (salvo Business sobre un fijo, rarísimo).
 *   - Extranjero (D-TEL-3): solo con `+` o `00` adelante, 8-15 dígitos (largo de E.164). Sin metadata no se sabe si es
 *     celular; se trata como apto para WhatsApp (el peor caso es el aviso de Meta, igual que hoy).
 *
 * D-TEL-1: 10 dígitos sin `0` ni `15` (`11 2345 6789`) es como se carga un celular en un formulario, pero un fijo cargado
 * así no se distingue: se toma como celular con `ambiguous: true` (la UI ofrece el interruptor Celular / Fijo), salvo que
 * quien llama diga `assume: "landline"`.
 */

export type PhoneKind = "mobile" | "landline" | "foreign";
export type PhoneRejectReason = "empty" | "missing_area_code" | "invalid";
export type ParsedPhone =
  | { ok: true; e164: string; kind: PhoneKind; nsn: string | null; ambiguous: boolean; whatsApp: boolean }
  | { ok: false; reason: PhoneRejectReason };

/** ¿Estos 10 dígitos son un NSN argentino posible? (área 11, o que arranca con 2 o 3). */
function isNsn(d: string): boolean {
  if (!/^\d{10}$/.test(d)) return false;
  if (d[0] === "1") return d[1] === "1";
  return d[0] === "2" || d[0] === "3";
}

/**
 * Saca el `15` que va entre el área y el abonado en un número de 12 dígitos (sin el `0`). Devuelve el NSN o null.
 * Área de 2 = solo `11`; de 3 o 4 = arranca con 2 o 3. Con esas reglas el corte es único: `15` en la posición 3 y en
 * la 4 a la vez exigiría que el mismo dígito fuera 1 y 5.
 */
function strip15(d: string): string | null {
  if (d.length !== 12) return null;
  for (const areaLen of [2, 3, 4]) {
    if (d.slice(areaLen, areaLen + 2) !== "15") continue;
    const area = d.slice(0, areaLen);
    const okArea = areaLen === 2 ? area === "11" : area[0] === "2" || area[0] === "3";
    if (!okArea) continue;
    const nsn = area + d.slice(areaLen + 2);
    if (isNsn(nsn)) return nsn;
  }
  return null;
}

/**
 * Áreas de 3 dígitos que arrancan con 2 o 3 (plan de numeración de ENACOM); el resto de las que arrancan con 2 o 3 son
 * de 4. Una que falte solo se agrupa distinto al mostrarla (los dígitos son los mismos y se marca igual).
 */
const AREAS_3 = new Set([
  "220", "221", "223", "230", "236", "237", "249", "260", "261", "263", "264", "266", "280", "291", "294", "297", "298",
  "299", "336", "341", "342", "343", "345", "348", "351", "353", "358", "362", "364", "370", "376", "379", "380", "381",
  "383", "385", "387", "388",
]);

/** Largo del área de un NSN argentino de 10 dígitos (2, 3 o 4). */
function areaLength(nsn: string): 2 | 3 | 4 {
  if (nsn.startsWith("11")) return 2;
  return AREAS_3.has(nsn.slice(0, 3)) ? 3 : 4;
}

/**
 * «<área> <abonado con guion>» de un NSN de 10 dígitos: abonado de 8 (AMBA) 4-4, de 7 3-4, de 6 2-4, como se dicta en AR.
 * No valida el NSN (lo usa también el shim `lib/phone-format.ts`, que daba forma a cualquier `+549` + 10 dígitos).
 */
export function groupArNsn(nsn: string): string {
  const len = areaLength(nsn);
  const area = nsn.slice(0, len);
  const local = nsn.slice(len);
  const cut = local.length - 4;
  return `${area} ${local.slice(0, cut)}-${local.slice(cut)}`;
}

function arMobile(nsn: string, ambiguous = false): ParsedPhone {
  return { ok: true, e164: `+549${nsn}`, kind: "mobile", nsn, ambiguous, whatsApp: true };
}
function arLandline(nsn: string, ambiguous = false): ParsedPhone {
  return { ok: true, e164: `+54${nsn}`, kind: "landline", nsn, ambiguous, whatsApp: false };
}
const reject = (reason: PhoneRejectReason): ParsedPhone => ({ ok: false, reason });

/**
 * Teléfono cargado a mano → E.164 con su tipo. Acepta espacios, guiones, puntos, paréntesis y `+`/`00`.
 *
 *   `011 15 2345-6789`   → celular `+5491123456789`
 *   `+54 9 11 2345 6789` → celular `+5491123456789`
 *   `011 4321-5678`      → fijo `+541143215678`
 *   `11 2345 6789`       → celular `+5491123456789`, `ambiguous: true` (fijo con `assume: "landline"`)
 *   `+598 99 123 456`    → extranjero `+59899123456`
 *   `4321-5678`          → `missing_area_code`
 */
export function parsePhone(raw: string | null | undefined, o?: { assume?: "mobile" | "landline" }): ParsedPhone {
  const s = (raw ?? "").trim();
  let d = s.replace(/\D/g, "");
  if (!d) return reject("empty");

  // Internacional: `+…`, `00…` o el `54` pelado con largo de internacional (12-13). Un nacional nunca arranca con
  // `54`: no hay área que empiece con 5.
  const plus = s.startsWith("+");
  const viaZeros = !plus && d.startsWith("00");
  if (viaZeros) d = d.slice(2);
  const intl = plus || viaZeros || (d.startsWith("54") && d.length >= 12);
  if (intl) {
    if (!d.startsWith("54")) {
      if (/^[1-9]\d{7,14}$/.test(d)) {
        return { ok: true, e164: `+${d}`, kind: "foreign", nsn: null, ambiguous: false, whatsApp: true };
      }
      return reject("invalid");
    }
    let rest = d.slice(2);
    if (rest.startsWith("9")) {
      rest = rest.slice(1);
      // `+54 9 011 15…`: hay quien mezcla los dos formatos; el `0` y el `15` sobran.
      if (rest.startsWith("0")) rest = rest.slice(1);
      if (isNsn(rest)) return arMobile(rest);
      const nsn = strip15(rest);
      return nsn ? arMobile(nsn) : reject("invalid");
    }
    if (rest.startsWith("0")) rest = rest.slice(1);
    // `+54 11 15 2345-6789`: el `15` dice que es celular aunque falte el `9`.
    const nsn = strip15(rest);
    if (nsn) return arMobile(nsn);
    return isNsn(rest) ? arLandline(rest) : reject("invalid");
  }

  // Nacional.
  const trunk = d.startsWith("0");
  if (trunk) d = d.slice(1);
  // `9 11 2345 6789` (el 9 del internacional sin el 54).
  if (!trunk && d.length === 11 && d.startsWith("9") && isNsn(d.slice(1))) return arMobile(d.slice(1));
  if (d.length === 12) {
    const nsn = strip15(d);
    return nsn ? arMobile(nsn) : reject("invalid");
  }
  if (d.length === 10) {
    // `15 2345 6789`: celular sin área. El área `15` no existe, así que no es un NSN.
    if (d.startsWith("15")) return reject("missing_area_code");
    if (!isNsn(d)) return reject("invalid");
    if (trunk) return arLandline(d);
    return o?.assume === "landline" ? arLandline(d, true) : arMobile(d, true);
  }
  if (!trunk && (d.length === 8 || d.length === 7 || d.length === 6)) return reject("missing_area_code");
  return reject("invalid");
}

/**
 * Como lo lee una persona: «+54 9 11 2345-6789» (celular), «+54 11 4321-5678» (fijo), «+59899123456» (extranjero, sin
 * agrupar: no hay metadata). Lo que no parsea vuelve TAL CUAL (recortado): un número raro se muestra como se cargó
 * antes que inventarle un formato (D-TEL-2, lectura tolerante).
 */
export function formatPhone(raw: string | null | undefined): string {
  const r = parsePhone(raw);
  if (!r.ok) return (raw ?? "").trim();
  if (r.kind === "foreign" || !r.nsn) return r.e164;
  return r.kind === "mobile" ? `+54 9 ${groupArNsn(r.nsn)}` : `+54 ${groupArNsn(r.nsn)}`;
}

/** Formato nacional, el del input al salir del campo: «11 2345-6789». Extranjero → `formatPhone`; inválido → tal cual. */
export function formatPhoneNational(e164: string | null | undefined): string {
  const r = parsePhone(e164);
  if (!r.ok) return (e164 ?? "").trim();
  if (r.kind === "foreign" || !r.nsn) return r.e164;
  return groupArNsn(r.nsn);
}

/**
 * Clave para comparar dos teléfonos («¿es el mismo?»), no para guardar. Ignora el `9` y el tipo: `011 15 2345-6789`,
 * `+5491123456789`, `1123456789` y `+541123456789` dan `ar:1123456789` (el mismo abonado cargado como celular o como
 * fijo es la misma persona). Extranjero → `+<dígitos>`. Lo que no parsea pero tiene ≥ 8 dígitos → `d:<últimos 8>` (un
 * `4321-5678` sin área sigue pudiendo coincidir con otro igual de incompleto). Menos → null (no compara).
 */
export function phoneKey(raw: string | null | undefined): string | null {
  const r = parsePhone(raw);
  if (r.ok) return r.nsn ? `ar:${r.nsn}` : r.e164;
  const d = (raw ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `d:${d.slice(-8)}` : null;
}

/** ¿Se le puede escribir por WhatsApp? Celular AR o extranjero; un fijo AR no. */
export function isWhatsAppCapable(raw: string | null | undefined): boolean {
  const r = parsePhone(raw);
  return r.ok && r.kind !== "landline";
}

/** El E.164 para WhatsApp (celular AR `+549…` o extranjero), o null si es fijo o no parsea. */
export function toWhatsAppE164(raw: string | null | undefined): string | null {
  const r = parsePhone(raw);
  return r.ok && r.kind !== "landline" ? r.e164 : null;
}

/**
 * Link `wa.me`: `https://wa.me/<E.164 sin +>` con destinatario solo si es apto para WhatsApp; si no, `https://wa.me/`
 * (WhatsApp pide elegir el contacto). Antes se armaba con los dígitos crudos (`booking-unavailable.tsx`,
 * `directory-copy.ts`) y un `011 15…` abría «el número no está en WhatsApp».
 */
export function waMeHref(raw: string | null | undefined, text?: string): string {
  const e164 = toWhatsAppE164(raw);
  const base = `https://wa.me/${e164 ? e164.slice(1) : ""}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

/**
 * `from` / `wa_id` de Meta (dígitos, sin `+`) → E.164. `inboundE164`
 * (`lib/whatsapp/reply-internal.ts`) ahora delega acá. Meta puede mandar un celular de AR sin el 9 móvil (`54 11 …`, 12 dígitos) aunque
 * se haya dado de alta con el 9; el consentimiento y el `toHash` del recordatorio lo llevan siempre (`+54 9 …`). Sin
 * re-ponerlo, la respuesta no matchea con su recordatorio ni con su BAJA. Cualquier otro país, tal cual.
 */
export function fromWaId(waId: unknown): string | null {
  if (typeof waId !== "string") return null;
  const d = waId.trim().replace(/^\+/, "");
  if (!/^[1-9][0-9]{7,14}$/.test(d)) return null;
  if (/^54[1-8][0-9]{9}$/.test(d)) return `+549${d.slice(2)}`;
  return `+${d}`;
}

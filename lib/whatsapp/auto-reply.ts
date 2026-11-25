/**
 * GA WA2 · WA2-K1 (D-WA2-13, diseño `wip-20/ga-wa2-design.md` §B «Webhook y respuestas») · Respuesta automática de
 * WhatsApp editable por cuenta. Puro y client-safe: lo usan el webhook (`reply-internal.ts`, al responder un texto
 * libre), la action que guarda el texto (`WhatsAppAccount.autoReplyMessage`) y la vista previa de Configuración.
 *
 * Por qué editable: con coexistencia (D-WA2-6) el número es el del profesional o el del consultorio y alguien SÍ lee los
 * mensajes en la app WhatsApp Business; el texto fijo de T6 («este número no lee los mensajes») pasó a ser falso. Y el
 * texto de T6 publicaba `Tenant.phone ?? Tenant.whatsapp`, que puede ser el MISMO número de la API: el paciente
 * escribía a ese número y recibía otra respuesta automática (bucle, hallazgo 3 del §B). `contactForAutoReply` lo saca.
 *
 * Variables: `{consultorio}` `{telefono}` `{email}` `{turnero}`. No hay `{profesional}` a propósito: el nombre del
 * profesional (con su especialidad) dice algo de la salud del paciente y la respuesta sale por Meta (WA-D16).
 *
 * Texto NULL = el de siempre: el de T6 tal cual para una cuenta solo-API y uno sin «no lee los mensajes» para
 * coexistencia. Una variable vacía (el consultorio no cargó email, no tiene turnero) se colapsa con su conector, así no
 * queda «Escribinos a  · .».
 */
import { phoneKey } from "@/lib/phone";

/** Las variables que entiende el texto, en el orden en que las muestra la UI. */
export const AUTO_REPLY_VARS = ["consultorio", "telefono", "email", "turnero"] as const;
export type AutoReplyVar = (typeof AUTO_REPLY_VARS)[number];

/** = CHECK `WhatsAppAccount_autoReply_check` de M42c (`char_length BETWEEN 1 AND 600`, que cuenta code points). */
export const AUTO_REPLY_MAX = 600;

export type AutoReplyError = "too_long" | "control" | "unknown_var";

/**
 * `value: null` = vacío: se vuelve al texto de siempre (la columna queda NULL; el CHECK no admite `''` ni blancos).
 * `unknown` lista las variables que no existen (ej. `{profesional}`), para decirle cuáles.
 */
export type AutoReplyValidation =
  | { ok: true; value: string | null }
  | { ok: false; error: AutoReplyError; unknown?: string[] };

const VAR_RE = /\{([^{}\s]{1,40})\}/g;
// Controles C0 y DEL salvo el `\n`; el `\r` se normaliza antes (un textarea manda `\r\n`).
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0009\u000B-\u001F\u007F]/;

const codePoints = (s: string) => [...s].length;

export function validateAutoReply(text: string | null | undefined): AutoReplyValidation {
  const t = (text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!t) return { ok: true, value: null };
  if (CONTROL_RE.test(t)) return { ok: false, error: "control" };
  if (codePoints(t) > AUTO_REPLY_MAX) return { ok: false, error: "too_long" };
  const unknown = [...new Set([...t.matchAll(VAR_RE)].map((m) => m[1]))].filter(
    (v) => !(AUTO_REPLY_VARS as readonly string[]).includes(v)
  );
  if (unknown.length > 0) return { ok: false, error: "unknown_var", unknown };
  return { ok: true, value: t };
}

export type AutoReplyContext = {
  /** `Tenant.name`. */
  clinicName: string;
  /** Lo que devuelve `contactForAutoReply` (ya sin el número propio de la cuenta), o null. */
  phone: string | null;
  /** `Tenant.publicEmail`. */
  email: string | null;
  /** URL pública del turnero, o null si el consultorio no lo tiene. */
  turneroUrl: string | null;
  /** La cuenta está en coexistencia: alguien lee los mensajes en la app (cambia solo el texto por defecto). */
  coexistence: boolean;
};

/** Línea de contacto del texto de siempre (= `contactLine` de `reply-internal.ts` de T6, literal). */
function contactLine(c: AutoReplyContext): string {
  const parts = [c.phone?.trim(), c.email?.trim()].filter((x): x is string => !!x);
  return parts.length > 0
    ? `Para consultas, comunicate con ${c.clinicName}: ${parts.join(" · ")}.`
    : `Para consultas, comunicate con ${c.clinicName} por los medios de siempre.`;
}

/**
 * Textos por defecto (NULL). El solo-API es el `WA_REPLY_COPY.autoReply` que tenía `reply-internal.ts` en T6, carácter por carácter: los
 * consultorios que ya lo tienen no ven un cambio. El de coexistencia no dice que nadie lee: lo lee la persona en la app.
 */
export function defaultAutoReply(c: AutoReplyContext): string {
  return c.coexistence
    ? `Hola, gracias por escribir a ${c.clinicName}. Te respondemos apenas podamos. ${contactLine(c)}`
    : `Hola. Este número de ${c.clinicName} solo manda avisos de turnos y no lee los mensajes. ${contactLine(c)}`;
}

// Conectores que se van con una variable vacía. Primero el de DESPUÉS («{telefono} · {email}» sin teléfono → «{email}»);
// si no hay, el de ANTES («Escribinos: {telefono} · {email}.» sin email → «Escribinos: {telefono}.»). El `:` solo cuenta
// como conector de antes («Escribinos: {telefono}.» sin teléfono → «Escribinos.»).
const AFTER_CONNECTOR = /^[ \t]*(?:·|\||-|–|—|\/|,)[ \t]*/;
const BEFORE_CONNECTOR = /[ \t]*(?:·|\||-|–|—|\/|,|:)[ \t]*$/;

function varValue(v: AutoReplyVar, c: AutoReplyContext): string {
  const raw =
    v === "consultorio" ? c.clinicName : v === "telefono" ? c.phone : v === "email" ? c.email : c.turneroUrl;
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

/**
 * El texto que sale. `text` NULL (o vacío) = el de siempre. Una variable desconocida que se haya colado (texto viejo
 * guardado antes de una validación más estricta) queda tal cual: no se inventa un valor.
 */
export function renderAutoReply(text: string | null | undefined, c: AutoReplyContext): string {
  const t = (text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!t) return defaultAutoReply(c);
  let out = "";
  let rest = t;
  for (;;) {
    VAR_RE.lastIndex = 0;
    const m = VAR_RE.exec(rest);
    if (!m) {
      out += rest;
      break;
    }
    const before = rest.slice(0, m.index);
    let after = rest.slice(m.index + m[0].length);
    const name = m[1];
    if (!(AUTO_REPLY_VARS as readonly string[]).includes(name)) {
      out += before + m[0];
      rest = after;
      continue;
    }
    const value = varValue(name as AutoReplyVar, c);
    if (value) {
      out += before + value;
    } else {
      const a = AFTER_CONNECTOR.exec(after);
      if (a) {
        out += before;
        after = after.slice(a[0].length);
      } else {
        // Sobre todo lo escrito, no solo el tramo: con «{telefono} · {email}» y los dos vacíos, el «· » ya se fue con
        // el teléfono y el «: » de antes queda en `out`.
        out = (out + before).replace(BEFORE_CONNECTOR, "");
      }
    }
    rest = after;
  }
  return out
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,;:!?])/g, "$1").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Últimos 8 dígitos: red de seguridad para un número cargado sin área que `phoneKey` no reconoce como AR. */
function tail8(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  return d.length >= 8 ? d.slice(-8) : null;
}

function samePhone(a: string, b: string | null | undefined): boolean {
  if (!b) return false;
  const ka = phoneKey(a);
  const kb = phoneKey(b);
  if (ka && kb && ka === kb) return true;
  const ta = tail8(a);
  return ta !== null && ta === tail8(b);
}

/**
 * `{telefono}`: `Tenant.phone ?? Tenant.whatsapp`, salteando el que sea el MISMO número de la cuenta que responde
 * (por `phoneKey`, que ignora el 9 y el formato; y por los últimos 8 dígitos si alguno está cargado sin área). Si el
 * paciente escribió a ese número, publicárselo de vuelta lo manda a escribirle al mismo lugar (el bucle de T6). Ante la
 * duda, se excluye: es mejor no dar un teléfono que dar el equivocado.
 */
export function contactForAutoReply(
  tenant: { phone: string | null; whatsapp: string | null },
  account: { displayPhone: string | null }
): string | null {
  for (const cand of [tenant.phone, tenant.whatsapp]) {
    const v = cand?.trim();
    if (!v) continue;
    if (samePhone(v, account.displayPhone)) continue;
    return v;
  }
  return null;
}

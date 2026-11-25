/**
 * [GA-WA2-K1-1..10] GA WA2 · WA2-K1 (W1a) · núcleo client-safe de WhatsApp v2: espejos de los enums de M42c, las dos
 * plantillas de cancelación (D-WA2-7), los mapas `Record` completos, la versión `wa-2026-11-v2` del consentimiento
 * (D-WA2-12) y la declaración del consentimiento por defecto (D-WA2-10), y la respuesta automática editable
 * (`lib/whatsapp/auto-reply.ts`, D-WA2-13). Correr con TZ=UTC y TZ=AR (las fechas de las plantillas son AR).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WhatsAppMessageKind, WhatsAppTemplateKey } from "@prisma/client";
import {
  WA_CONSENT_DEFAULT_VERSION,
  WA_CONSENT_VALID_VERSIONS,
  WA_CONSENT_VERSION,
  WA_MESSAGE_KINDS,
  WA_SKIP_REASONS,
  WA_TEMPLATE_KEYS,
  isWaConsentVersionValid,
} from "@/lib/whatsapp/types";
import { TEMPLATE_FOOTER, TEMPLATE_SPECS, buildTemplateParams, renderTemplatePreview } from "@/lib/whatsapp/templates";
import {
  WA_AUTO_REPLY_COPY,
  WA_CONSENT_DEFAULT_DECLARATION,
  WA_CONSENT_TEXT,
  WA_CONSENT_TEXT_V1,
  WA_MESSAGE_KIND_LABEL,
  WA_SKIP_REASON_LABEL,
} from "@/lib/whatsapp/copy";
import {
  AUTO_REPLY_MAX,
  AUTO_REPLY_VARS,
  contactForAutoReply,
  renderAutoReply,
  validateAutoReply,
  type AutoReplyContext,
} from "@/lib/whatsapp/auto-reply";

// Viernes 23-oct-2026 09:30 AR = 12:30 UTC.
const AT = new Date("2026-10-23T12:30:00.000Z");
/** CHECK de M15 sobre `Patient.waConsentVersion` y de M42c sobre `Tenant.waConsentDefaultVersion`. */
const VERSION_CHECK = /^[a-z0-9.-]{1,32}$/;

describe("[GA-WA2-K1] enums, plantillas y mapas", () => {
  it("[GA-WA2-K1-1] los espejos suman BOOKING_CANCELLED y BOOKINGS_CANCELLED al final, en el orden del enum de Prisma", () => {
    expect([...WA_TEMPLATE_KEYS]).toEqual(Object.values(WhatsAppTemplateKey));
    expect([...WA_MESSAGE_KINDS]).toEqual(Object.values(WhatsAppMessageKind));
    expect(WA_TEMPLATE_KEYS.slice(-2)).toEqual(["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"]);
    expect(WA_MESSAGE_KINDS.slice(-2)).toEqual(["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"]);
    expect(WA_TEMPLATE_KEYS).toHaveLength(7);
  });

  it("[GA-WA2-K1-2] plantillas de cancelación: nombre del contrato, es_AR, UTILITY, pie de BAJA, sin botones ni header", () => {
    const one = TEMPLATE_SPECS.BOOKING_CANCELLED;
    const lot = TEMPLATE_SPECS.BOOKINGS_CANCELLED;
    expect(one.name).toBe("cs_turno_cancelado_v1");
    expect(lot.name).toBe("cs_turnos_cancelados_v1");
    for (const s of [one, lot]) {
      expect(s.language).toBe("es_AR");
      expect(s.category).toBe("UTILITY");
      expect(s.footer).toBe(TEMPLATE_FOOTER);
      expect(s.footer).toContain("BAJA");
      expect(s.buttons).toEqual([]);
      expect(s.header).toBeNull();
      expect(s.name).toMatch(/^[a-z0-9_]{1,100}$/);
      expect(s.body).not.toMatch(/^\{\{|\}\}$/);
      expect([...s.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]))).toEqual(s.params.map((_, i) => i + 1));
      expect(s.example).toHaveLength(s.params.length);
    }
    expect(one.params).toEqual(["firstName", "clinicName", "date", "time"]);
    expect(lot.params).toEqual(["firstName", "clinicName", "count", "date", "time"]);
    expect(buildTemplateParams("BOOKINGS_CANCELLED", { firstName: "Martina", clinicName: "Kine Sur", scheduledFor: AT, count: 4 }).bodyParams).toEqual(
      ["Martina", "Kine Sur", "4", "viernes 23/10", "09:30"]
    );
    expect(() => buildTemplateParams("BOOKINGS_CANCELLED", { firstName: "A", clinicName: "B", scheduledFor: AT })).toThrow();
    expect(() => buildTemplateParams("BOOKING_CANCELLED", { firstName: "A", clinicName: "B" })).toThrow();
  });

  it("[GA-WA2-K1-3] cancelación sin PHI aunque el caller pase el turno entero (servicio, notas, profesional, motivo)", () => {
    const booking = {
      firstName: "Martina",
      clinicName: "Kine Sur",
      scheduledFor: AT,
      count: 3,
      serviceName: "Rehabilitación de LCA",
      notes: "Hernia L4-L5",
      practitionerName: "Lic. Pérez",
      cancelReason: "Internación por cirugía",
      phone: "+5491123456789",
    };
    const forbidden = ["Rehabilitación", "LCA", "Hernia", "Pérez", "Internación", "cirugía", "549112"];
    for (const key of ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] as const) {
      const input = booking as Parameters<typeof buildTemplateParams>[1];
      const out = JSON.stringify(buildTemplateParams(key, input)) + renderTemplatePreview(key, input);
      for (const f of forbidden) expect(out).not.toContain(f);
      expect(renderTemplatePreview(key, input).endsWith(TEMPLATE_FOOTER)).toBe(true);
    }
  });

  it("[GA-WA2-K1-4] mapas Record completos: plantillas, etiquetas de tipo de mensaje y motivos (con `reactivated`)", () => {
    expect(Object.keys(TEMPLATE_SPECS).sort()).toEqual([...WA_TEMPLATE_KEYS].sort());
    for (const k of WA_TEMPLATE_KEYS) expect(TEMPLATE_SPECS[k].key).toBe(k);
    expect(Object.keys(WA_MESSAGE_KIND_LABEL).sort()).toEqual([...WA_MESSAGE_KINDS].sort());
    for (const k of WA_MESSAGE_KINDS) expect(WA_MESSAGE_KIND_LABEL[k]).toBeTruthy();
    expect(WA_MESSAGE_KIND_LABEL.BOOKING_CANCELLED).toBe("Turno cancelado");
    expect(WA_SKIP_REASONS).toContain("reactivated");
    expect(Object.keys(WA_SKIP_REASON_LABEL).sort()).toEqual([...WA_SKIP_REASONS].sort());
    for (const r of WA_SKIP_REASONS) expect(r).toMatch(/^[a-z_]{1,40}$/); // CHECK de WhatsAppMessage.skipReason
  });
});

describe("[GA-WA2-K1] consentimiento v2 y por defecto", () => {
  it("[GA-WA2-K1-5] v2 vigente, cumple el CHECK de M15; la v1 sigue valiendo; texto con «se cancelan» y el profesional", () => {
    expect(WA_CONSENT_VERSION).toBe("wa-2026-11-v2");
    for (const v of WA_CONSENT_VALID_VERSIONS) expect(v).toMatch(VERSION_CHECK);
    expect(isWaConsentVersionValid("wa-2026-10-v1")).toBe(true);
    expect(isWaConsentVersionValid("wa-2026-11-v2")).toBe(true);
    expect(isWaConsentVersionValid("wa-2026-09-v0")).toBe(false);
    expect(isWaConsentVersionValid(null)).toBe(false);
    expect(WA_CONSENT_TEXT).toContain("se cancelan");
    expect(WA_CONSENT_TEXT).toContain("o del profesional que te atiende");
    expect(WA_CONSENT_TEXT).toContain("BAJA");
    expect(WA_CONSENT_TEXT).not.toBe(WA_CONSENT_TEXT_V1);
    expect(WA_CONSENT_TEXT_V1).not.toContain("se cancelan");
  });

  it("[GA-WA2-K1-6] declaración del consentimiento por defecto: versión `wa-default-2026-11-v1` (CHECK de M42c) y texto literal", () => {
    expect(WA_CONSENT_DEFAULT_VERSION).toBe("wa-default-2026-11-v1");
    expect(WA_CONSENT_DEFAULT_VERSION).toMatch(VERSION_CHECK);
    expect(WA_CONSENT_DEFAULT_DECLARATION).toBe(
      "Confirmo que el consultorio le informa a cada paciente, al cargarlo, que va a recibir avisos de sus turnos por WhatsApp y que puede darse de baja respondiendo BAJA."
    );
  });
});

const CTX: AutoReplyContext = {
  clinicName: "Kine Sur",
  phone: "011 4321-5678",
  email: "hola@kinesur.com",
  turneroUrl: "https://consultorio.online/kine-sur/turnos",
  coexistence: false,
};
/** Lo que guarda el CHECK `WhatsAppAccount_autoReply_check` de M42c. */
const fitsCheck = (v: string) => [...v].length >= 1 && [...v].length <= 600 && v.trim() !== "";

describe("[GA-WA2-K1] respuesta automática", () => {
  it("[GA-WA2-K1-7] validateAutoReply: vacío → null (texto de siempre), tope de 600 code points, sin controles salvo \\n", () => {
    expect(validateAutoReply(null)).toEqual({ ok: true, value: null });
    expect(validateAutoReply("   \n  ")).toEqual({ ok: true, value: null });
    expect(validateAutoReply("  Hola {consultorio}\r\nLlamá al {telefono}  ")).toEqual({
      ok: true,
      value: "Hola {consultorio}\nLlamá al {telefono}",
    });
    expect(AUTO_REPLY_MAX).toBe(600);
    const at600 = "😀".repeat(600); // 1200 unidades UTF-16 pero 600 code points: lo que cuenta `char_length`
    const ok = validateAutoReply(at600);
    expect(ok.ok && ok.value !== null && fitsCheck(ok.value)).toBe(true);
    expect(validateAutoReply("a".repeat(601))).toEqual({ ok: false, error: "too_long" });
    expect(validateAutoReply("Hola\tchau")).toEqual({ ok: false, error: "control" });
    expect(validateAutoReply("Hola\u0000")).toEqual({ ok: false, error: "control" });
    expect(validateAutoReply("Hola\u007F")).toEqual({ ok: false, error: "control" });
  });

  it("[GA-WA2-K1-8] validateAutoReply: variable desconocida es error con la lista ({profesional} no existe, D-WA2-13)", () => {
    expect([...AUTO_REPLY_VARS]).toEqual(["consultorio", "telefono", "email", "turnero"]);
    expect(validateAutoReply("Hola, soy {profesional} de {consultorio} {foo} {profesional}")).toEqual({
      ok: false,
      error: "unknown_var",
      unknown: ["profesional", "foo"],
    });
    expect(WA_AUTO_REPLY_COPY.errors.unknown_var(["profesional"])).toContain("{profesional}");
    expect(validateAutoReply("Escribinos a {email} o sacá turno en {turnero}").ok).toBe(true);
  });

  it("[GA-WA2-K1-9] renderAutoReply: NULL = texto de siempre (T6 literal; coexistencia sin «no lee»), variables y vacíos colapsados", () => {
    expect(renderAutoReply(null, CTX)).toBe(
      "Hola. Este número de Kine Sur solo manda avisos de turnos y no lee los mensajes. Para consultas, comunicate con Kine Sur: 011 4321-5678 · hola@kinesur.com."
    );
    expect(renderAutoReply(null, { ...CTX, phone: null, email: null })).toBe(
      "Hola. Este número de Kine Sur solo manda avisos de turnos y no lee los mensajes. Para consultas, comunicate con Kine Sur por los medios de siempre."
    );
    const coex = renderAutoReply("", { ...CTX, coexistence: true });
    expect(coex).not.toContain("no lee");
    expect(coex).toContain("Kine Sur");

    const T = "Hola, gracias por escribir a {consultorio}. Escribinos: {telefono} · {email}.\nTurnos: {turnero}";
    expect(renderAutoReply(T, CTX)).toBe(
      "Hola, gracias por escribir a Kine Sur. Escribinos: 011 4321-5678 · hola@kinesur.com.\nTurnos: https://consultorio.online/kine-sur/turnos"
    );
    expect(renderAutoReply(T, { ...CTX, phone: null })).toBe(
      "Hola, gracias por escribir a Kine Sur. Escribinos: hola@kinesur.com.\nTurnos: https://consultorio.online/kine-sur/turnos"
    );
    expect(renderAutoReply(T, { ...CTX, email: null })).toBe(
      "Hola, gracias por escribir a Kine Sur. Escribinos: 011 4321-5678.\nTurnos: https://consultorio.online/kine-sur/turnos"
    );
    expect(renderAutoReply(T, { ...CTX, phone: null, email: null, turneroUrl: null })).toBe(
      "Hola, gracias por escribir a Kine Sur. Escribinos.\nTurnos"
    );
    // Un valor con saltos o espacios de más no rompe el texto; una variable desconocida guardada de antes queda tal cual.
    expect(renderAutoReply("{consultorio} {x}", { ...CTX, clinicName: " Kine \n Sur " })).toBe("Kine Sur {x}");
  });

  it("[GA-WA2-K1-10] contactForAutoReply excluye el número de la propia cuenta (cualquier formato) y cae al otro", () => {
    const acc = { displayPhone: "+54 9 11 2345-6789" };
    // El teléfono del consultorio ES el número de la API (con 15, sin 9, con 0): se saltea y va el WhatsApp.
    for (const same of ["011 15 2345-6789", "+541123456789", "11 2345 6789", "+5491123456789"]) {
      expect(contactForAutoReply({ phone: same, whatsapp: "011 4321-5678" }, acc)).toBe("011 4321-5678");
      expect(contactForAutoReply({ phone: same, whatsapp: null }, acc)).toBeNull();
      expect(contactForAutoReply({ phone: null, whatsapp: same }, acc)).toBeNull();
    }
    // Cargado sin área: los últimos 8 dígitos alcanzan para no publicarlo (ante la duda, se excluye).
    expect(contactForAutoReply({ phone: "2345-6789", whatsapp: null }, acc)).toBeNull();
    // Otro número: va el `phone` primero, como T6.
    expect(contactForAutoReply({ phone: " 011 4321-5678 ", whatsapp: "+5491199998888" }, acc)).toBe("011 4321-5678");
    expect(contactForAutoReply({ phone: "", whatsapp: "+5491199998888" }, acc)).toBe("+5491199998888");
    expect(contactForAutoReply({ phone: "011 4321-5678", whatsapp: null }, { displayPhone: null })).toBe("011 4321-5678");
    // El módulo es client-safe: nada de server-only, Prisma ni `reply-internal` (lo importa la vista previa de la UI).
    const src = readFileSync(join(process.cwd(), "lib/whatsapp/auto-reply.ts"), "utf8");
    const imports = [...src.matchAll(/^import\s[^;]*?["']([^"']+)["']/gm)].map((m) => m[1]);
    expect(imports).toEqual(["@/lib/phone"]);
  });
});

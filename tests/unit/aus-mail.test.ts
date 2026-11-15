/**
 * [AUS-MAIL] BC3 · AUS-MAIL (W1): concepto del cargo, mensaje armado de WhatsApp / `wa.me` (C-AUS4) y mail del cargo al
 * paciente (C-AUS8). Puro: correr con TZ=UTC y con TZ=America/Argentina/Buenos_Aires (las fechas salen en hora AR).
 *
 * Sin PHI: a las firmas se les pasan campos trampa (servicio, profesional, diagnóstico, nombre) por un cast, como haría
 * un caller que pasa la fila entera, y no tienen que aparecer en ningún texto.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOOKING_FEE_CONCEPT_FALLBACK,
  LATE_CANCEL_MESSAGE_FALLBACK,
  bookingFeeConcept,
  bookingFeeWhenAR,
  lateCancelContact,
  lateCancelWhatsAppHref,
  lateCancelWhatsAppMessage,
} from "@/lib/booking-fee-message-logic";
import { bookingFeePatientEmail, type BookingFeePatientMail } from "@/lib/email/templates-fees";
import { PAYMENT_LINK_CONCEPT_MAX, PAYMENT_LINK_CONCEPT_MIN } from "@/lib/payment-links-types";
import { formatARS } from "@/lib/format";
import { findClaims } from "./public-claims.test";

// lun 9/11/2026 10:30 AR = 13:30 UTC.
const MON = new Date("2026-11-09T13:30:00.000Z");
// mar 10/11/2026 23:30 AR = mié 11/11 02:30 UTC (borde de día en un host UTC).
const LATE_NIGHT = new Date("2026-11-11T02:30:00.000Z");

const TRAPS = {
  serviceName: "Rehabilitación de rodilla",
  practitionerName: "Dra. Gómez",
  diagnosis: "Lumbalgia crónica",
  patientName: "Lucía Pérez",
  notes: "dolor lumbar",
};
const TRAP_RE = /Rehabilitaci|G[oó]mez|Lumbalgia|Luc[ií]a|P[eé]rez|dolor/i;

const APP = "https://app.consultorio.test";
const BASE: BookingFeePatientMail = {
  clinic: { name: "Kinesio Palermo", palette: "mint", whatsappE164: "+5491145678901", phone: "011 4567-8901", address: "Gorriti 4870" },
  kind: "NO_SHOW",
  scheduledFor: MON,
  amountCents: 500_000,
  depositAppliedCents: 0,
  payUrl: `${APP}/pagar/tok_123`,
  payExpiresAt: new Date("2026-11-16T13:30:00.000Z"),
  portalUrl: `${APP}/portal/c/kinesio-palermo/pagos`,
};
const mail = (over: Partial<BookingFeePatientMail> = {}) =>
  bookingFeePatientEmail({ ...BASE, ...TRAPS, ...over } as BookingFeePatientMail);
const all = (m: { subject: string; html: string; text: string }) => `${m.subject}\n${m.html}\n${m.text}`;

describe("[AUS-MAIL] concepto y WhatsApp (C-AUS4, C-AUS8)", () => {
  it("[AUS-MAIL1] concepto literal en hora AR: «Cargo por ausencia del turno del lun 9/11 10:30»", () => {
    expect(bookingFeeConcept(MON)).toBe("Cargo por ausencia del turno del lun 9/11 10:30");
    expect(bookingFeeConcept(MON.toISOString())).toBe("Cargo por ausencia del turno del lun 9/11 10:30");
    expect(bookingFeeWhenAR(MON)).toEqual({ day: "lun 9/11", time: "10:30" });
  });

  it("[AUS-MAIL2] borde de día: 23:30 AR es el día AR aunque en UTC ya sea el siguiente; medianoche = 00:00", () => {
    expect(bookingFeeConcept(LATE_NIGHT)).toBe("Cargo por ausencia del turno del mar 10/11 23:30");
    expect(bookingFeeWhenAR(new Date("2026-11-12T03:00:00.000Z"))).toEqual({ day: "jue 12/11", time: "00:00" });
  });

  it("[AUS-MAIL3] el concepto entra en el CHECK de OnlineCharge (3..120) y sin fecha cae a un genérico", () => {
    for (const d of [MON, LATE_NIGHT, new Date("2026-12-30T21:05:00.000Z")]) {
      const c = bookingFeeConcept(d).trim();
      expect(c.length).toBeGreaterThanOrEqual(PAYMENT_LINK_CONCEPT_MIN);
      expect(c.length).toBeLessThanOrEqual(PAYMENT_LINK_CONCEPT_MAX);
    }
    expect(bookingFeeConcept(new Date("nope"))).toBe(BOOKING_FEE_CONCEPT_FALLBACK);
    expect(BOOKING_FEE_CONCEPT_FALLBACK.length).toBeGreaterThanOrEqual(PAYMENT_LINK_CONCEPT_MIN);
  });

  it("[AUS-MAIL4] mensaje de WhatsApp literal (C-AUS4) y genérico sin fecha", () => {
    expect(lateCancelWhatsAppMessage(MON)).toBe("Hola, necesito cancelar mi turno del lun 9/11 a las 10:30");
    expect(lateCancelWhatsAppMessage("invalid")).toBe(LATE_CANCEL_MESSAGE_FALLBACK);
  });

  it("[AUS-MAIL5] wa.me solo con un celular AR válido, al número del consultorio y con el mensaje codificado", () => {
    const href = lateCancelWhatsAppHref("011 15 4567-8901", MON);
    expect(href).toBe(
      `https://wa.me/5491145678901?text=${encodeURIComponent("Hola, necesito cancelar mi turno del lun 9/11 a las 10:30")}`,
    );
    expect(lateCancelWhatsAppHref("+5491145678901", MON)).toBe(href);
    expect(lateCancelWhatsAppHref("011 4321-5678", MON)).toBeNull(); // fijo
    expect(lateCancelWhatsAppHref(null, MON)).toBeNull();
    expect(lateCancelWhatsAppHref("", MON)).toBeNull();
  });

  it("[AUS-MAIL6] modo `whatsapp`: mensaje, número clickeable y teléfono (datos, sin botón de cancelar)", () => {
    const c = lateCancelContact({ whatsapp: "+5491145678901", phone: "011 4567-8901" }, MON);
    expect(c.message).toBe("Hola, necesito cancelar mi turno del lun 9/11 a las 10:30");
    expect(c.whatsappHref).toMatch(/^https:\/\/wa\.me\/5491145678901\?text=/);
    // [CZ-$7] ZG-2 (3): el label va legible (`formatArPhone`); el `wa.me` de arriba sigue con los dígitos pegados.
    expect(c.whatsappLabel).toBe("+54 9 11 4567-8901");
    expect(c.phoneHref).toBe("tel:01145678901");
    expect(c.phoneLabel).toBe("011 4567-8901");
    expect(lateCancelContact({ whatsapp: null, phone: "+54 11 4567-8901" }, MON)).toMatchObject({
      whatsappHref: null,
      whatsappLabel: null,
      phoneHref: "tel:+541145678901",
    });
    expect(lateCancelContact(null, MON)).toMatchObject({ whatsappHref: null, phoneHref: null, phoneLabel: null });
    expect(lateCancelContact({ whatsapp: "", phone: "123" }, MON).phoneHref).toBeNull();
  });

  it("[AUS-MAIL7] sin servicio, profesional, diagnóstico ni nombre (aunque el caller pase la fila entera)", () => {
    const row = { scheduledFor: MON, ...TRAPS } as unknown as Date;
    // Las firmas solo reciben la fecha: con un objeto de más, no hay de dónde sacar PHI.
    const texts = [
      bookingFeeConcept(MON),
      lateCancelWhatsAppMessage(MON),
      decodeURIComponent(lateCancelWhatsAppHref("+5491145678901", MON) ?? ""),
      JSON.stringify(lateCancelContact({ whatsapp: "+5491145678901", phone: "011", ...TRAPS } as never, MON)),
      bookingFeeConcept(row),
    ];
    for (const t of texts) expect(t).not.toMatch(TRAP_RE);
  });
});

describe("[AUS-MAIL] mail del cargo al paciente (C-AUS8)", () => {
  it("[AUS-MAIL8] con link: «Pagar $X», vencimiento, anti-phishing, marca del consultorio y horario AR", () => {
    const m = mail();
    expect(m.subject).toBe("Kinesio Palermo: cargo por ausencia del turno del lun 9/11");
    expect(m.text).toContain(`Kinesio Palermo registró un cargo de ${formatARS(500_000)} por la ausencia al turno del lun 9/11 a las 10:30.`);
    expect(m.text).toContain(`Pagar ${formatARS(500_000)}:`);
    expect(m.text).toContain(`${APP}/pagar/tok_123`);
    expect(m.text).toMatch(/El link vence el .+ \(hora de Argentina\)\./);
    expect(m.text).toContain("nunca te vamos a pedir los datos de tu tarjeta");
    expect(m.text).toContain("Si no esperabas este mail, no pagues");
    expect(m.html).toContain(`href="${APP}/pagar/tok_123"`);
    expect(m.html).toContain("Ver mi cuenta");
  });

  it("[AUS-MAIL9] sin PHI en asunto, html ni texto (campos trampa por cast)", () => {
    for (const m of [mail(), mail({ kind: "LATE_CANCEL" }), mail({ depositAppliedCents: 500_000 }), mail({ payUrl: null })]) {
      expect(all(m)).not.toMatch(TRAP_RE);
    }
  });

  it("[AUS-MAIL10] lo pagado de antemano: descuenta y muestra la diferencia; cubierto = sin botón de pago", () => {
    const part = mail({ depositAppliedCents: 200_000 });
    expect(part.subject).toContain("cargo por ausencia");
    expect(part.text).toContain(`Se descontaron los ${formatARS(200_000)} que ya habías pagado: quedan ${formatARS(300_000)}.`);
    expect(part.text).toContain(`Pagar ${formatARS(300_000)}:`);
    expect(part.text).toContain(`Tenés un cargo de ${formatARS(300_000)}`);

    const covered = mail({ depositAppliedCents: 500_000 });
    expect(covered.text).toContain("Tu cargo ya está cubierto");
    expect(covered.text).toContain("no tenés que pagar nada más");
    expect(all(covered)).not.toContain("/pagar/tok_123");
    expect(covered.text).not.toMatch(/Pagar \$/);
    expect(covered.text).not.toContain("El link vence");
    // Más aplicado que el monto (no debería pasar: la base lo impide) = cubierto, nunca un monto negativo.
    expect(mail({ depositAppliedCents: 900_000 }).text).not.toMatch(/-\s?\$|\$\s?-/);
  });

  it("[AUS-MAIL11] sin link de MP: «Podés pagarlo en el consultorio» y, con portal, «Ver mi cuenta» como principal", () => {
    const m = mail({ payUrl: null, payExpiresAt: null });
    expect(m.text).toContain("Podés pagarlo en el consultorio.");
    expect(m.text).not.toContain("Mercado Pago");
    expect(m.text).toContain("Ver mi cuenta:");
    expect(m.text).not.toContain("Si no esperabas este mail, no pagues");
    const bare = mail({ payUrl: null, payExpiresAt: null, portalUrl: null });
    expect(bare.text).not.toContain("Ver mi cuenta");
  });

  it("[AUS-MAIL12] cancelación tardía: dice «cancelación fuera de plazo»; un link que no es http(s) se descarta", () => {
    const late = mail({ kind: "LATE_CANCEL" });
    expect(late.text).toContain("por la cancelación fuera de plazo del turno del lun 9/11 a las 10:30.");
    const evil = mail({ payUrl: "javascript:alert(1)", portalUrl: null });
    expect(all(evil)).not.toContain("javascript:");
    expect(evil.text).not.toMatch(/Pagar \$/);
  });

  it("[AUS-MAIL13] montos con formatARS y escape del nombre del consultorio en el html", () => {
    const m = mail({ clinic: { ...BASE.clinic, name: "Kine <b>&</b> Co" } });
    expect(m.html).not.toContain("<b>&</b>");
    expect(m.html).toContain("Kine &lt;b&gt;&amp;&lt;/b&gt; Co");
    expect(m.html).toContain(escapeAmp(formatARS(500_000)));
  });

  it("[AUS-MAIL14] public-claims: los archivos nuevos no prometen nada de la lista negra", () => {
    const files = ["lib/booking-fee-message-logic.ts", "lib/email/templates-fees.ts"];
    const copyOnly = (src: string) => src.replace(/\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g, "id");
    const hits = files.flatMap((f) => findClaims(f, copyOnly(readFileSync(join(process.cwd(), f), "utf8"))));
    expect(hits, hits.join("\n")).toEqual([]);
  });

  // ── CZ-T (INT-W1-H4): mutaciones de control sobre `lib/email/templates-fees.ts` que sobrevivían a [AUS-MAIL8..14]. ──
  // Cada caso nombra la mutación que mata (evidencia en `wip-20/cz-hallazgos.md` «## CZ-T»).

  it("[CZ-T1] cubierto: sin la línea anti-phishing «no pagues» aunque llegue un `payUrl` (mata `pay` sin `owed > 0`)", () => {
    // Si `pay` no exige diferencia, el mail de un cargo cubierto dice «no pagues» sin haber nada que pagar.
    const covered = mail({ depositAppliedCents: 500_000 });
    expect(covered.text).not.toContain("Si no esperabas este mail, no pagues");
    expect(covered.text).not.toContain("Mercado Pago");
  });

  it("[CZ-T2] link de pago que no es http(s): cae a «Podés pagarlo en el consultorio», sin hablar de Mercado Pago (mata el `safeHref` de `pay`)", () => {
    // `composeClinic` ya descarta el botón, pero sin el filtro propio el cuerpo prometía «lo procesa Mercado Pago» y el
    // pie decía «no pagues» en un mail sin link: el paciente no sabe cómo pagar.
    const evil = mail({ payUrl: "javascript:alert(1)", portalUrl: null });
    expect(evil.text).toContain("Podés pagarlo en el consultorio.");
    expect(evil.text).not.toContain("Mercado Pago");
    expect(evil.text).not.toContain("Si no esperabas este mail, no pagues");
    expect(evil.text).not.toContain("El link vence");
  });

  it("[CZ-T3] portal que no es http(s): sin «Ver mi cuenta» ni `javascript:` (defensa duplicada con `composeClinic`)", () => {
    // Mutante equivalente: sacar el `safeHref` del portal no cambia la salida porque `composeClinic` filtra igual. El caso
    // queda para que, si alguien saca el filtro de `composeClinic`, el de acá siga cubriendo.
    const evil = mail({ payUrl: null, payExpiresAt: null, portalUrl: "javascript:alert(1)" });
    expect(all(evil)).not.toContain("javascript:");
    expect(evil.text).not.toContain("Ver mi cuenta");
  });

  it("[CZ-T4] «Ver mi cuenta» es el botón principal sin link de pago y el secundario con link (mata el `variant` fijo)", () => {
    const bg = (html: string, label: string) => {
      const i = html.indexOf(label);
      const start = html.lastIndexOf('class="ks-btn"', i);
      return /bgcolor="([^"]+)"/.exec(html.slice(start, i))?.[1];
    };
    const withPay = mail();
    const noPay = mail({ payUrl: null, payExpiresAt: null });
    const primaryBg = bg(withPay.html, `Pagar ${formatARS(500_000)}`);
    expect(primaryBg).toBeTruthy();
    expect(bg(noPay.html, "Ver mi cuenta")).toBe(primaryBg);
    expect(bg(withPay.html, "Ver mi cuenta")).not.toBe(primaryBg);
  });

  it("[CZ-T5] preheader del cubierto sin monto; pie con el motivo y la línea de dudas en las tres variantes", () => {
    const covered = mail({ depositAppliedCents: 500_000 });
    expect(covered.html).toContain("Cargo por ausencia del turno del lun 9/11, ya cubierto.");
    expect(covered.html).not.toContain(`Cargo de ${escapeAmp(formatARS(500_000))}`);
    expect(mail().html).toContain(`Cargo de ${escapeAmp(formatARS(500_000))} por ausencia del turno del lun 9/11.`);
    for (const m of [mail(), covered, mail({ payUrl: null, payExpiresAt: null, portalUrl: null })]) {
      expect(m.text).toContain("Recibiste este mail porque tenías un turno en Kinesio Palermo.");
      expect(m.text).toContain("Si tenés dudas sobre el cargo, escribile al consultorio.");
    }
  });
});

function escapeAmp(s: string): string {
  return s.replace(/&/g, "&amp;");
}

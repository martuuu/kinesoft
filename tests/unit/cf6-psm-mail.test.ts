/**
 * [CF6-PSM-MAIL] CF6b · PSM-MAIL (W3): el mail del cargo de un turno de plan (D-CF6-B14, C-PSM13).
 *
 * B14: no hay mail nuevo para la seña del plan; el cargo de un turno de plan usa el mail del cargo de siempre
 * (`bookingFeePatientEmail`, C-AUS8) con una línea más, «Se suma a lo que debés de tu plan.», y el link de pago si lo hay.
 * C-PSM13: ni título del plan, ni servicio, ni profesional, ni diagnóstico. La firma no los recibe; acá se pasan campos
 * trampa por un cast, como haría un caller que pasa la fila entera.
 *
 * Puro: correr con TZ=UTC (y TZ=America/Argentina/Buenos_Aires; las fechas salen en hora AR).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOOKING_FEE_PLAN_MAIL_LINE,
  bookingFeePatientEmail,
  type BookingFeePatientMail,
} from "@/lib/email/templates-fees";
import { formatARS } from "@/lib/format";

// lun 9/11/2026 10:30 AR = 13:30 UTC.
const MON = new Date("2026-11-09T13:30:00.000Z");
const APP = "https://app.consultorio.test";

const TRAPS = {
  planTitle: "Plan rodilla post cirugía",
  programTitle: "Plan rodilla post cirugía",
  serviceName: "Rehabilitación de rodilla",
  practitionerName: "Dra. Gómez",
  diagnosis: "Lumbalgia crónica",
  patientName: "Lucía Pérez",
  notes: "dolor lumbar",
};
const TRAP_RE = /rodilla|cirug|Rehabilitaci|G[oó]mez|Lumbalgia|Luc[ií]a|P[eé]rez|dolor/i;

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

describe("[CF6-PSM-MAIL] mail del cargo de un turno de plan (D-CF6-B14, C-PSM13)", () => {
  it("[CF6-PSM-MAIL1] la línea «Se suma a lo que debés de tu plan.» sale solo en un cargo de plan, con link y sin link", () => {
    expect(BOOKING_FEE_PLAN_MAIL_LINE).toBe("Se suma a lo que debés de tu plan.");

    // Con link: la línea, el botón «Pagar $X» y el resto del mail del cargo de siempre.
    const withLink = mail({ plan: true });
    expect(withLink.text).toContain(BOOKING_FEE_PLAN_MAIL_LINE);
    expect(withLink.html).toContain("Se suma a lo que debés de tu plan.");
    expect(withLink.text).toContain(`Kinesio Palermo registró un cargo de ${formatARS(500_000)} por la ausencia al turno del lun 9/11 a las 10:30.`);
    expect(withLink.text).toContain(`Pagar ${formatARS(500_000)}:`);
    expect(withLink.html).toContain(`href="${APP}/pagar/tok_123"`);
    expect(withLink.text).toContain("nunca te vamos a pedir los datos de tu tarjeta");
    // La línea va justo después del encabezado del cargo y antes de cómo pagar.
    const iLead = withLink.text.indexOf("registró un cargo");
    const iPlan = withLink.text.indexOf(BOOKING_FEE_PLAN_MAIL_LINE);
    const iPay = withLink.text.indexOf("El pago lo procesa Mercado Pago");
    expect(iLead).toBeGreaterThanOrEqual(0);
    expect(iPlan).toBeGreaterThan(iLead);
    expect(iPay).toBeGreaterThan(iPlan);

    // Sin link: la línea y «Podés pagarlo en el consultorio».
    const noLink = mail({ plan: true, payUrl: null, payExpiresAt: null });
    expect(noLink.text).toContain(BOOKING_FEE_PLAN_MAIL_LINE);
    expect(noLink.text).toContain("Podés pagarlo en el consultorio.");
    expect(noLink.text).not.toContain("Mercado Pago");

    // Cancelación tardía de un turno de plan: misma línea.
    expect(mail({ plan: true, kind: "LATE_CANCEL" }).text).toContain(BOOKING_FEE_PLAN_MAIL_LINE);

    // Un turno suelto (plan ausente o false) no la lleva.
    for (const m of [mail(), mail({ plan: false }), mail({ plan: false, payUrl: null, payExpiresAt: null })]) {
      expect(all(m)).not.toContain("tu plan");
    }

    // Sin nada que deber (no debería pasar en un cargo de plan: `depositAppliedCents` es 0 por C-PSM9), no se dice que
    // «se suma»: el mail queda en «Tu cargo ya está cubierto».
    const covered = mail({ plan: true, depositAppliedCents: 500_000 });
    expect(covered.text).toContain("Tu cargo ya está cubierto");
    expect(all(covered)).not.toContain("tu plan");
  });

  it("[CF6-PSM-MAIL2] sin PHI: ni título del plan, ni servicio, ni profesional, ni diagnóstico, ni nombre (campos trampa por cast)", () => {
    const variants = [
      mail({ plan: true }),
      mail({ plan: true, kind: "LATE_CANCEL" }),
      mail({ plan: true, payUrl: null, payExpiresAt: null }),
      mail({ plan: true, payUrl: null, payExpiresAt: null, portalUrl: null }),
    ];
    for (const m of variants) {
      expect(all(m)).not.toMatch(TRAP_RE);
      // «plan» aparece solo en la línea de B14 (y nunca con un título al lado).
      const plans = m.text.match(/plan/gi) ?? [];
      expect(plans.length).toBe(1);
    }
  });

  it("[CF6-PSM-MAIL3] un turno suelto sale igual que antes: `plan` ausente = `plan: false`, byte a byte", () => {
    const cases: Array<Partial<BookingFeePatientMail>> = [
      {},
      { kind: "LATE_CANCEL" },
      { depositAppliedCents: 200_000 },
      { depositAppliedCents: 500_000 },
      { payUrl: null, payExpiresAt: null },
      { payUrl: null, payExpiresAt: null, portalUrl: null },
    ];
    for (const c of cases) {
      const before = mail(c);
      const loose = mail({ ...c, plan: false });
      expect(loose).toEqual(before);
      // Y con `plan: true` cambia solo por la línea (asunto y preheader iguales).
      if ((c.depositAppliedCents ?? 0) < 500_000) {
        const plan = mail({ ...c, plan: true });
        expect(plan.subject).toBe(before.subject);
        expect(plan.text.replace(`${BOOKING_FEE_PLAN_MAIL_LINE}\n\n`, "")).toBe(before.text);
      }
    }
  });

  // INT-W3 aplicó el handoff «PSM-MAIL → INT-W3» en `lib/booking-fees-internal.ts` y lo dio vuelta.
  it("[CF6-PSM-MAIL4] `sendFeeMail` lee `planRuleId` del cargo y pasa `plan` al mail (handoff PSM-FEE / PSM-MAIL → INT-W3)", () => {
    const src = readFileSync(join(process.cwd(), "lib/booking-fees-internal.ts"), "utf8");
    const start = src.indexOf("async function sendFeeMail(");
    expect(start).toBeGreaterThan(0);
    const end = src.indexOf("\n}\n", start);
    const body = src.slice(start, end);
    expect(body).toMatch(/planRuleId:\s*true/);
    expect(body).toMatch(/plan:\s*fee\.planRuleId\s*!=\s*null/);
  });
});

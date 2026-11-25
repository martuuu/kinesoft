/**
 * [WA-S8] decisión pura del consentimiento de WhatsApp del turnero (`decideTurneroWaConsent`). La escritura en la tx
 * del alta y los dos roles: tests/integration/wa-s8-turnero.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { SubmitSchema } from "@/lib/public-booking-types";
import { decideTurneroWaConsent, turneroConsentFitsFicha } from "@/lib/public-booking-wa-consent";

describe("[WA-S8] decideTurneroWaConsent", () => {
  it("[WA-S8] sin la casilla → null (no se escribe nada ni hay flag)", () => {
    expect(decideTurneroWaConsent({ requested: undefined, accountActive: true, phone: "11 2345 6789" })).toBeNull();
    expect(decideTurneroWaConsent({ requested: false, accountActive: true, phone: "11 2345 6789" })).toBeNull();
  });

  it("[WA-S8] sin cuenta activa → unavailable aunque el número sea válido", () => {
    expect(decideTurneroWaConsent({ requested: true, accountActive: false, phone: "11 2345 6789" })).toEqual({
      outcome: "unavailable",
    });
  });

  it("[WA-S8] celular válido en cualquier formato → saved con el E.164", () => {
    for (const phone of ["011 15 2345-6789", "+54 9 11 2345 6789", "11 2345 6789"]) {
      expect(decideTurneroWaConsent({ requested: true, accountActive: true, phone })).toEqual({
        outcome: "saved",
        e164: "+5491123456789",
      });
    }
  });

  it("[WA-S8] fijo o sin área → invalid_phone", () => {
    for (const phone of ["011 4321-5678", "4321-5678"]) {
      expect(decideTurneroWaConsent({ requested: true, accountActive: true, phone })).toEqual({ outcome: "invalid_phone" });
    }
  });

  // GA WA2 (D-TEL-3): el turnero ya acepta extranjeros para reservar y la cola los manda (`lib/whatsapp/logic.ts`); el
  // consentimiento deja de rechazarlos.
  it("[GA-WA2-CONS-X] extranjero con «+» → saved con su E.164", () => {
    expect(decideTurneroWaConsent({ requested: true, accountActive: true, phone: "+598 99 123 456" })).toEqual({
      outcome: "saved",
      e164: "+59899123456",
    });
  });

  it("[WA-S8] el schema acepta `waConsent` booleano opcional y rechaza otra cosa", () => {
    const base = {
      tenantSlug: "x",
      idempotencyKey: "6f1c2c3e-9b7a-4d2e-8f00-0a1b2c3d4e5f",
      practitionerId: "p",
      serviceId: "s",
      scheduledFor: "2027-01-01T12:00:00.000Z",
      patient: {
        firstName: "Ana",
        lastName: "Pérez",
        email: "ana@test.local",
        phone: "1123456789",
        documentId: "30123456",
        dateOfBirth: "1990-05-10",
      },
    };
    expect(SubmitSchema.safeParse(base).success).toBe(true);
    expect(SubmitSchema.safeParse({ ...base, waConsent: true }).success).toBe(true);
    expect(SubmitSchema.safeParse({ ...base, waConsent: "sí" }).success).toBe(false);
  });

  it("[ZF2] ficha nueva: siempre; ficha existente: solo si su celular normalizado es el E.164 tipeado", () => {
    expect(turneroConsentFitsFicha({ createdHere: true, fichaPhone: null, e164: "+5491123456789" })).toBe(true);
    expect(turneroConsentFitsFicha({ createdHere: false, fichaPhone: "011 15 2345-6789", e164: "+5491123456789" })).toBe(true);
    expect(turneroConsentFitsFicha({ createdHere: false, fichaPhone: "1123456780", e164: "+5491123456789" })).toBe(false);
    expect(turneroConsentFitsFicha({ createdHere: false, fichaPhone: null, e164: "+5491123456789" })).toBe(false);
    expect(turneroConsentFitsFicha({ createdHere: false, fichaPhone: "011 4321-5678", e164: "+5491143215678" })).toBe(false);
  });

  it("[ZF2] public-booking-types (lo carga el wizard) no value-importa el normalizador de celulares", () => {
    const src = readFileSync("lib/public-booking-types.ts", "utf8");
    expect(src).not.toMatch(/from "@\/lib\/phone-e164"/);
    expect(src).not.toMatch(/export function decideTurneroWaConsent/);
  });
});

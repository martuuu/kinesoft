import { describe, it, expect } from "vitest";
import {
  PASSPORT_RE,
  isValidPassport,
  normalizePassport,
  samePassport,
} from "@/lib/passport";
import { M42E_PASSPORT_RE } from "@/scripts/lib/prod-precheck-core";

// Hotfix 29-nov (M42e): la regla de la app y la del CHECK de la base son la MISMA expresión. Si alguien toca una, este test
// frena antes de que el formulario acepte algo que la base rechaza (o al revés).
describe("[HF-PASS-U] lib/passport", () => {
  it("[HF-PASS-U1] PASSPORT_RE = M42E_PASSPORT_RE (CHECK de M42e)", () => {
    expect(PASSPORT_RE.source).toBe(M42E_PASSPORT_RE);
    expect(PASSPORT_RE.flags).toBe("");
  });

  it("[HF-PASS-U2] normaliza: recorta, mayúsculas, vacío → null", () => {
    expect(normalizePassport("  ab 123456 ")).toBe("AB 123456");
    expect(normalizePassport("")).toBeNull();
    expect(normalizePassport("   ")).toBeNull();
    expect(normalizePassport(null)).toBeNull();
    expect(normalizePassport(undefined)).toBeNull();
    // No quita separadores del medio (a diferencia del DNI).
    expect(normalizePassport("aa-12.34")).toBe("AA-12.34");
  });

  it("[HF-PASS-U3] valida 3..30, letra o dígito en las puntas", () => {
    expect(isValidPassport("AB1")).toBe(true);
    expect(isValidPassport("A".repeat(30))).toBe(true);
    expect(isValidPassport("A".repeat(31))).toBe(false);
    expect(isValidPassport("AB")).toBe(false);
    expect(isValidPassport("-AB1")).toBe(false);
    expect(isValidPassport("AB1.")).toBe(false);
    expect(isValidPassport("AB/12")).toBe(false);
    expect(isValidPassport("ÑAB12")).toBe(false);
  });

  it("[HF-PASS-U4] samePassport compara formas normalizadas", () => {
    expect(samePassport(" ab123 ", "AB123")).toBe(true);
    expect(samePassport("", null)).toBe(true);
    expect(samePassport("AB124", "AB123")).toBe(false);
    expect(samePassport("", "AB123")).toBe(false);
  });
});

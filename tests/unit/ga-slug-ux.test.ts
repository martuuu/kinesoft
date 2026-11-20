/**
 * [GA-SLUG-UX1..4] Dirección pública del alta (decisión de Martin del 20-nov, plan «GA», «Dirección pública»): el slug
 * sale del nombre TAL CUAL, sin sufijo automático; si está tomado o reservado, el alta lo avisa y sugiere 2 o 3
 * direcciones libres (una con `-consultorio`, que antes se pegaba sola). Símbolos reales de `lib/onboarding-logic.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  autoSlugBase,
  isValidSlug,
  normalizeSlug,
  pickFreeSlug,
  pickSlugSuggestions,
  RESERVED_SLUGS,
  slugify,
  slugProblem,
  slugSuggestionCandidates,
  typingSlug,
} from "@/lib/onboarding-logic";

describe("[GA-SLUG-UX1] el slug es el nombre tal cual, normalizado y sin sufijo", () => {
  it("minúsculas, sin acentos, guiones; un reservado NO recibe `-consultorio`", () => {
    expect(slugify("Centro Kinésico Movare")).toBe("centro-kinesico-movare");
    expect(slugify("Osteopatía")).toBe("osteopatia");
    expect(slugify("Turnos")).toBe("turnos");
    expect(slugify("  Ñandú & Cía.  ")).toBe("nandu-cia");
  });
  it("hasta 40 sin guion colgando (ya no se recorta a 36 para dejar lugar al sufijo); los cortos caen a «consultorio»", () => {
    const long = slugify("Centro de Kinesiología y Osteopatía Integral del Sur de Buenos Aires");
    expect(long).toBe("centro-de-kinesiologia-y-osteopatia-inte");
    expect(long.length).toBeLessThanOrEqual(40);
    expect(slugify("Tu")).toBe("consultorio");
    expect(slugify("🙂")).toBe("consultorio");
  });
  it("normalizeSlug no tiene red (lo corto queda corto, para avisar); typingSlug deja el guion del final mientras se tipea", () => {
    expect(normalizeSlug("ab")).toBe("ab");
    expect(normalizeSlug("Mi Consultorio-")).toBe("mi-consultorio");
    expect(typingSlug("Centro ")).toBe("centro-");
    expect(typingSlug("Centro--Kiné")).toBe("centro-kine");
    expect(normalizeSlug(typingSlug("centro-"))).toBe("centro");
  });
});

describe("[GA-SLUG-UX2] reservados e inválidos", () => {
  it("slugProblem dice por qué no se puede usar", () => {
    expect(slugProblem("osteopatia")).toBe("reserved");
    expect(slugProblem("agenda")).toBe("reserved");
    expect(slugProblem("ab")).toBe("invalid");
    expect(slugProblem("-movare")).toBe("invalid");
    expect(slugProblem("movare")).toBeNull();
  });
  it("el camino automático (Plataforma, script) sigue esquivando la reserva con `-consultorio`", () => {
    expect(autoSlugBase("Osteopatía")).toBe("osteopatia-consultorio");
    expect(autoSlugBase("Movare")).toBe("movare");
    expect(pickFreeSlug("osteopatia", [])).toBe("osteopatia-consultorio");
    expect(pickFreeSlug("osteopatia", ["osteopatia-consultorio"])).toBe("osteopatia-consultorio-2");
    for (const r of RESERVED_SLUGS) {
      const s = pickFreeSlug(slugify(r), []);
      expect(isValidSlug(s), `${r} → ${s}`).toBe(true);
    }
  });
});

describe("[GA-SLUG-UX3] sugerencias: libres, distintas, variadas", () => {
  it("candidatas válidas, no reservadas, distintas entre sí y de la pedida, con ciudad, `-consultorio`, tipo y número", () => {
    const c = slugSuggestionCandidates("movare", { city: "La Plata", vertical: "KINESIOLOGY" });
    expect(c.slice(0, 4)).toEqual(["movare-la-plata", "movare-consultorio", "movare-kine", "movare-2"]);
    expect(new Set(c).size).toBe(c.length);
    expect(c).not.toContain("movare");
    for (const s of c) expect(isValidSlug(s), s).toBe(true);
    // Clínica general: «salud» en vez de «kine».
    expect(slugSuggestionCandidates("movare", { vertical: "GENERAL" })).toContain("movare-salud");
  });
  it("una pedida que ya termina en `-consultorio` no sugiere `-consultorio-consultorio`; una reservada sugiere sobre ella", () => {
    const c = slugSuggestionCandidates("movare-consultorio", { vertical: "KINESIOLOGY" });
    expect(c).not.toContain("movare-consultorio-consultorio");
    expect(c[0]).toBe("movare-consultorio-kine");
    expect(slugSuggestionCandidates("osteopatia")[0]).toBe("osteopatia-consultorio");
    // Lo inválido por corto parte de «consultorio-…».
    expect(slugSuggestionCandidates("ab")[0]).toBe("consultorio-ab-2");
    expect(slugSuggestionCandidates("ab", { vertical: "KINESIOLOGY" })[0]).toBe("consultorio-ab-kine");
    for (const s of slugSuggestionCandidates("ab")) expect(isValidSlug(s), s).toBe(true);
  });
  it("largo: la base se recorta para que cada sugerencia quepa en 40", () => {
    const base = "centro-de-kinesiologia-y-osteopatia-inte";
    for (const s of slugSuggestionCandidates(base, { vertical: "KINESIOLOGY" })) {
      expect(s.length, s).toBeLessThanOrEqual(40);
      expect(isValidSlug(s), s).toBe(true);
    }
  });
  it("pickSlugSuggestions: hasta 3 libres, dos con palabra y una con número, sin las tomadas", () => {
    const c = slugSuggestionCandidates("movare", { vertical: "KINESIOLOGY" });
    expect(pickSlugSuggestions(c, [])).toEqual(["movare-consultorio", "movare-kine", "movare-2"]);
    expect(pickSlugSuggestions(c, ["movare-consultorio", "movare-2"])).toEqual(["movare-kine", "movare-3", "movare-4"]);
    const out = pickSlugSuggestions(c, ["movare-consultorio", "movare-kine", "movare-2", "movare-3"]);
    expect(out).toEqual(["movare-4", "movare-5", "movare-6"]);
    expect(new Set(out).size).toBe(out.length);
    expect(pickSlugSuggestions(c, [], 2)).toEqual(["movare-consultorio", "movare-2"]);
  });
});

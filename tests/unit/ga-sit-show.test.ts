/**
 * GA · SIT-SHOW (corrida 6, W1b; §4.10, C-SIT17, D-SIT-29/30/31): armado puro de `/consultorios`.
 *
 * Testea el símbolo real (`lib/clinic-showcase-logic.ts`): quién entra, qué viaja en el DTO cerrado y cuánto pesa la
 * entrada del cache con 500 consultorios (tope silencioso de 2 MB del data cache; ratchet del diseño: < 100 kB).
 */
import { describe, expect, it } from "vitest";
import {
  SHOWCASE_INDEX_MIN,
  assembleShowcase,
  expandShowcase,
  filterShowcase,
  showcaseEligible,
  showcaseEntrySchema,
  showcaseIndexable,
  showcaseLabels,
  ShowcaseListingInput,
  type ShowcaseCandidate,
} from "@/lib/clinic-showcase-logic";

const NOW = new Date("2026-11-20T15:00:00.000Z");

function cand(over: Partial<ShowcaseCandidate> = {}): ShowcaseCandidate {
  return {
    slug: "alameda-kine",
    name: "Alameda Kinesiología",
    vertical: "KINESIOLOGY",
    listed: true,
    hidden: false,
    blocked: false,
    reservedOrInvalidSlug: false,
    sitePublished: true,
    turneroOpen: true,
    label: null,
    logoStorageKey: "t1/logo.png",
    logoUpdatedAt: new Date("2026-11-01T12:00:00.000Z"),
    city: "Rosario",
    province: "Santa Fe",
    ...over,
  };
}

describe("[GA-SIT-SHOW] armado puro de /consultorios", () => {
  it("[GA-SIT-SHOW3] entra listado y con un acceso; oculto, bloqueado, slug reservado o sin sitio ni turnero, no", () => {
    expect(showcaseEligible(cand())).toBe(true);
    expect(showcaseEligible(cand({ sitePublished: false }))).toBe(true);
    expect(showcaseEligible(cand({ turneroOpen: false }))).toBe(true);
    expect(showcaseEligible(cand({ listed: false }))).toBe(false);
    expect(showcaseEligible(cand({ hidden: true }))).toBe(false);
    expect(showcaseEligible(cand({ blocked: true }))).toBe(false);
    expect(showcaseEligible(cand({ reservedOrInvalidSlug: true }))).toBe(false);
    expect(showcaseEligible(cand({ sitePublished: false, turneroOpen: false }))).toBe(false);
  });

  it("[GA-SIT-SHOW4] el DTO es cerrado: sin teléfono, mail ni profesionales, y los links solo de lo abierto", () => {
    const leaky = {
      ...cand({ sitePublished: false }),
      phone: "+5493415551234",
      publicEmail: "hola@alameda.test",
      practitioners: [{ name: "Ana Pérez" }],
    } as ShowcaseCandidate;
    const sc = expandShowcase(assembleShowcase([leaky], NOW));
    expect(sc.entries).toHaveLength(1);
    const e = sc.entries[0];
    expect(Object.keys(e).sort()).toEqual(
      ["bookingUrl", "city", "initials", "label", "logoUrl", "name", "province", "siteUrl", "slug"].sort()
    );
    expect(showcaseEntrySchema.safeParse(e).success).toBe(true);
    expect(showcaseEntrySchema.safeParse({ ...e, phone: "x" }).success).toBe(false);
    const raw = JSON.stringify(sc);
    for (const s of ["5551234", "hola@", "Ana Pérez"]) expect(raw).not.toContain(s);
    expect(e).toMatchObject({
      slug: "alameda-kine",
      label: "Kinesiología y osteopatía",
      siteUrl: null,
      bookingUrl: "/c/alameda-kine/booking",
      logoUrl: `/alameda-kine/logo?v=${new Date("2026-11-01T12:00:00.000Z").getTime()}`,
      initials: "AK",
    });
    // «Qué atienden» propio pisa el tipo de consultorio.
    expect(expandShowcase(assembleShowcase([cand({ label: "Nutrición" })], NOW)).entries[0].label).toBe("Nutrición");
  });

  it("[GA-SIT-SHOW8] 500 filas pesan menos de 100 kB en el cache", () => {
    const many = Array.from({ length: 500 }, (_, i) =>
      cand({
        slug: `consultorio-de-kinesiologia-${i}`,
        name: `Consultorio de Kinesiología y Osteopatía Número ${i}`,
        label: i % 2 ? "Kinesiología deportiva y rehabilitación" : null,
        city: "San Miguel de Tucumán",
        province: "Tucumán",
      })
    );
    const compact = assembleShowcase(many, NOW);
    expect(Buffer.byteLength(JSON.stringify(compact), "utf8")).toBeLessThan(100 * 1024);
    expect(expandShowcase(compact).entries).toHaveLength(500);
  });

  it("[GA-SIT-SHOW9] orden por nombre sin acentos, filtro del buscador, tipos y umbral de indexación (≥ 3)", () => {
    const sc = expandShowcase(
      assembleShowcase(
        [
          cand({ slug: "zeta", name: "Zeta Kine", city: "Córdoba" }),
          cand({ slug: "alfa", name: "Álamo Salud", vertical: "GENERAL", city: "Rosario" }),
          cand({ slug: "beta", name: "Beta", label: "Nutrición", city: "Mendoza" }),
        ],
        NOW
      )
    );
    expect(sc.entries.map((e) => e.slug)).toEqual(["alfa", "beta", "zeta"]);
    expect(filterShowcase(sc.entries, "cordoba", null).map((e) => e.slug)).toEqual(["zeta"]);
    expect(filterShowcase(sc.entries, "ALAMO", null).map((e) => e.slug)).toEqual(["alfa"]);
    expect(filterShowcase(sc.entries, "", "Nutrición").map((e) => e.slug)).toEqual(["beta"]);
    expect(showcaseLabels(sc.entries)).toEqual(["Clínica general", "Kinesiología y osteopatía", "Nutrición"]);
    expect(SHOWCASE_INDEX_MIN).toBe(3);
    expect(showcaseIndexable(sc)).toBe(true);
    expect(showcaseIndexable({ ...sc, entries: sc.entries.slice(0, 2) })).toBe(false);
  });

  it("[GA-SIT-SHOW10] el permiso: «Qué atienden» de 2 a 60 en una línea; vacío = el tipo; sin campos de más", () => {
    expect(ShowcaseListingInput.parse({ listed: true, label: "  " })).toEqual({ listed: true, label: null });
    expect(ShowcaseListingInput.parse({ listed: true, label: " Nutrición " })).toEqual({ listed: true, label: "Nutrición" });
    expect(ShowcaseListingInput.safeParse({ listed: true, label: "x" }).success).toBe(false);
    expect(ShowcaseListingInput.safeParse({ listed: true, label: "a".repeat(61) }).success).toBe(false);
    expect(ShowcaseListingInput.safeParse({ listed: true, label: "dos\nlíneas" }).success).toBe(false);
    expect(ShowcaseListingInput.safeParse({ listed: true, tenantId: "otro" }).success).toBe(false);
  });
});

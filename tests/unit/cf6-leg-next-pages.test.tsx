/**
 * CF6c · LEG-TXT (§36 Anexo C, L1 y C-LEG2 con P0C-12/13/18): el texto vigente no cambia y el v2 (BORRADOR para el
 * abogado, `components/legal/next/*`) dice lo que tiene que decir. Render real con `react-dom/server`, nada mockeado.
 *
 * - [CF6-LEG-TXT1] `/terminos` y `/privacidad` salen BYTE A BYTE iguales que antes de CF6c (sha256 del HTML medido sobre
 *   `72a5095`, antes de tocar nada) y las páginas leen de `components/legal/current.ts`, que hoy re-exporta el v1.
 *   Push B (C-LEG7): `current.ts` pasa al v2 → este test se reescribe en ese push (el v1 queda sin ruta, D-CF6-C17).
 * - [CF6-LEG-TXT2] privacidad v2: toda cookie del código declarada, los dos textos AAIP literales, los proveedores del
 *   v1 más los de avisos push y YouTube, y los anclas que linkea la app.
 * - [CF6-LEG-TXT3] privacidad v2: retención reescrita (sin «los borramos» ni «12 meses», D-CF6-C16), roles y datos de
 *   la cuenta del paciente, y la sección de supresión con lo que se borra, lo que se conserva y lo que queda.
 * - [CF6-LEG-TXT4] Términos v2: la cláusula de instrucción permanente (literal de C-LEG2), baja y conservación sin
 *   «después se borran» ni «export completo», seña y multa del plan, ejercicios «Solo yo»; el marco con versión y
 *   cartel; y las marcas `// a-confirmar-abogado` solo con preguntas que existen (A1..A13).
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import TerminosPage from "@/app/(legal)/terminos/page";
import PrivacidadPage from "@/app/(legal)/privacidad/page";
import * as current from "@/components/legal/current";
import { PrivacidadContent } from "@/components/legal/privacidad-content";
import { TerminosContent } from "@/components/legal/terminos-content";
import { PrivacidadNextContent } from "@/components/legal/next/privacidad-content";
import { TerminosNextContent } from "@/components/legal/next/terminos-content";
import { NEXT_SUBPROCESSORS, legalDateLong, nextLegalBanner } from "@/components/legal/next/legal-next";
import { LEGAL_ENTITY, LEGAL_NEXT, LEGAL_VERSION, LEGAL_VERSION_LABEL } from "@/lib/legal";
import {
  AAIP_ACCESS,
  AAIP_AUTHORITY,
  COOKIES_PENDING_LEGAL,
  ROOT,
  SUBPROCESSORS_V1,
  cookieNamesInCode,
  text,
  walk,
} from "./helpers/legal-expectations";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** La entidad de hoy, fija: el push A carga `LEGAL_ENTITY` y la línea del operador no tiene que romper TXT1. */
const NULL_ENTITY = { ...LEGAL_ENTITY, name: null, cuit: null, address: null, aaipRegistration: null };

/** sha256 del HTML de las dos páginas en `72a5095` (antes de CF6c LEG-TXT), con la entidad en nulos. */
const V1_HTML_SHA = {
  terminos: "3e787e1a32b77df00d5ef225114919b7398194aa4aafa1291cd2509685dad7ce",
  privacidad: "e711f90826168b3f92f330c48028d7ef75def9c900edc9c7d6482236d68d60a4",
};

const privacyV2 = renderToStaticMarkup(<PrivacidadNextContent />);
const termsV2 = renderToStaticMarkup(<TerminosNextContent />);
const NEXT_DIR = join(ROOT, "components", "legal", "next");
const nextFiles = () => walk(NEXT_DIR);

const sectionIds = (html: string) => [...html.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1]);

describe("[CF6-LEG-TXT1] el texto vigente no se toca", () => {
  it("las páginas renderizan exactamente el v1 (mismo sha256 que antes de CF6c)", () => {
    expect(sha(renderToStaticMarkup(<TerminosContent entity={NULL_ENTITY} />))).toBe(V1_HTML_SHA.terminos);
    expect(sha(renderToStaticMarkup(<PrivacidadContent entity={NULL_ENTITY} />))).toBe(V1_HTML_SHA.privacidad);
    // La página = el v1 con la entidad de `lib/legal.ts` (cableado de `current.ts`).
    expect(renderToStaticMarkup(<TerminosPage />)).toBe(renderToStaticMarkup(<TerminosContent />));
    expect(renderToStaticMarkup(<PrivacidadPage />)).toBe(renderToStaticMarkup(<PrivacidadContent />));
  });

  it("current.ts re-exporta el v1 y las páginas importan de current.ts, nunca de un archivo de versión", () => {
    expect(current.TerminosContent).toBe(TerminosContent);
    expect(current.PrivacidadContent).toBe(PrivacidadContent);
    for (const p of ["app/(legal)/terminos/page.tsx", "app/(legal)/privacidad/page.tsx"]) {
      const src = readFileSync(join(ROOT, p), "utf8");
      expect(src, p).toMatch(/from "@\/components\/legal\/current"/);
      expect(src, p).not.toMatch(/components\/legal\/(next\/|privacidad-content|terminos-content)/);
    }
  });

  it("el v1 sigue sin cartel y con la versión vigente", () => {
    const t = text(renderToStaticMarkup(<PrivacidadPage />));
    expect(t).toContain(LEGAL_VERSION_LABEL);
    expect(renderToStaticMarkup(<PrivacidadPage />)).not.toContain("data-legal-banner");
  });
});

describe("[CF6-LEG-TXT2] privacidad v2: cookies, AAIP, proveedores y anclas", () => {
  it("toda cookie kine_*/ks_* del código aparece en el v2, y la de sesión de Supabase", () => {
    // Sin la excepción del v1: las pendientes se sacan acá a mano solo porque cada una tiene su `it.fails` abajo,
    // que es el que exige que el v2 la declare ([GA-4B-ZF-1]).
    const all = cookieNamesInCode();
    expect(all).toEqual(expect.arrayContaining(Object.keys(COOKIES_PENDING_LEGAL)));
    const found = all.filter((c) => !(c in COOKIES_PENDING_LEGAL));
    expect(found.length).toBeGreaterThanOrEqual(11); // anti-false-green: el barrido encuentra algo
    const missing = found.filter((c) => !privacyV2.includes(`>${c}<`));
    expect(missing, `cookies sin declarar en el v2: ${missing.join(", ")}`).toEqual([]);
    expect(privacyV2).toContain("sb-…-auth-token");
    expect(text(privacyV2).toLowerCase()).toContain("sin analítica ni publicidad");
  });

  // Se da vuelta cuando el abogado entregue el v2 con GA4 (GA4-LEG): ahí se pasa a `it` y se saca la cookie de
  // `COOKIES_PENDING_LEGAL`. Mientras sea `it.fails`, un v2 que ya la declare pone esto en rojo a propósito.
  for (const c of Object.keys(COOKIES_PENDING_LEGAL)) {
    it.fails(`[GA-4B-ZF-1] el v2 declara la cookie pendiente ${c}`, () => {
      expect(privacyV2, c).toContain(`>${c}<`);
    });
  }

  it("los dos textos de la Disp. AAIP 10/2008, literales", () => {
    expect(text(privacyV2)).toContain(AAIP_ACCESS);
    expect(text(privacyV2)).toContain(AAIP_AUTHORITY);
  });

  it("proveedores: los del v1 iguales (nombre y región) más avisos push y YouTube; transferencias 60-E/2016", () => {
    const t = text(privacyV2);
    for (const [name, region] of SUBPROCESSORS_V1) expect(t, name).toContain(`${name} (${region})`);
    const push = NEXT_SUBPROCESSORS.find((p) => /push/i.test(p.name));
    expect(push?.name).toMatch(/Google/);
    for (const v of ["Apple", "Mozilla", "Microsoft"]) expect(push?.name, v).toContain(v);
    expect(t).toContain(`${push?.name} (${push?.region})`);
    expect(t).toContain("YouTube (EE. UU.)");
    expect(t).toContain("youtube-nocookie.com");
    expect(t).toContain("Google y Facebook");
    expect(t).toContain("60-E/2016");
    expect(NEXT_SUBPROCESSORS.length).toBe(SUBPROCESSORS_V1.length + 2);
  });

  it("conserva todas las secciones del v1 y sus anclas (#derechos, #eliminar-cuenta, #cookies los linkea la app)", () => {
    const v1 = sectionIds(renderToStaticMarkup(<PrivacidadContent entity={NULL_ENTITY} />));
    expect(v1.length).toBeGreaterThanOrEqual(13);
    expect(sectionIds(privacyV2)).toEqual(v1);
    for (const a of ["derechos", "eliminar-cuenta", "cookies"]) expect(privacyV2, a).toContain(`id="${a}"`);
    expect(privacyV2).toContain('href="/contacto?motivo=privacidad"');
  });
});

describe("[CF6-LEG-TXT3] privacidad v2: retención, roles, datos y supresión", () => {
  const t = text(privacyV2);

  it("retención reescrita a lo que hace el producto: sin «los borramos» ni «12 meses» ni «90 días» (D-CF6-C16)", () => {
    // La promesa del v1 («Pasado ese plazo los borramos»); «no la borramos» (lo que se conserva) sí puede estar.
    expect(t).not.toMatch(/(?<!no )los borramos/i);
    // Sin palabras pegadas por un comentario JSX en medio de una frase (pasó con «lacomputadora»).
    expect(t).toContain("en el celular o la computadora");
    expect(t).not.toMatch(/12 meses/);
    expect(t).not.toMatch(/90 días/);
    expect(t).toContain("No borramos datos por el paso del tiempo");
    expect(t).toContain("26.529");
    expect(t).toContain("48 horas");
    expect(t).toContain("2 días");
  });

  it("roles: somos responsables de la cuenta del paciente; la ficha es del consultorio (art. 25)", () => {
    expect(t).toContain("Tu cuenta del portal de pacientes");
    expect(t).toContain("el responsable somos nosotros");
    expect(t).toContain("art. 25");
    for (const d of ["DNI", "datos de facturación", "domicilios", "dispositivos", "señas", "cargos por ausencia"])
      expect(t, d).toContain(d);
  });

  it("«Eliminar tu cuenta» con la supresión real: pasos, link de 72 h, qué se borra, qué se conserva y qué queda", () => {
    // La sección sola: del último título (el primero es el índice; «Tus derechos» lo cita) hasta la de cookies.
    const from = t.lastIndexOf("Cómo eliminar tu cuenta del portal y suprimir tus datos");
    const sec = t.slice(from, t.lastIndexOf("Cookies"));
    expect(from).toBeGreaterThan(0);
    expect(sec.length).toBeGreaterThan(500);
    for (const s of [
      "«Eliminar mi cuenta»",
      "«Además quiero que supriman mis datos»",
      "«Dar de baja mi cuenta»",
      // CF6c ZB-5: con la supresión marcada el botón cambia de nombre.
      "«Dar de baja y suprimir»",
      "«Entiendo…»",
      "72 horas",
      "sin decirle tu nombre",
      "Lo que se conserva.",
      "Ley 26.529",
      "Lo que queda.",
      "IP y navegador",
      "(hash)",
      "copias de seguridad",
      "mails que ya te mandamos",
      "empieza vacía",
      // INT-W1 (W1-REV-1): el email del registro de mails queda como hash Y abreviado (`toMasked`), y las copias de
      // seguridad y los mails enviados van aparte, porque conservan los datos tal como estaban.
      "con la primera letra y el dominio",
      "conservan tus datos tal como estaban",
    ])
      expect(sec, s).toContain(s);
    // W1-REV-1: la promesa «ninguno tiene tu email» era falsa (toMasked) y no puede abarcar las copias ni los mails.
    expect(sec).not.toMatch(/Ninguno tiene tu nombre, DNI, email/);
    expect(sec).toContain("Ninguno de estos tiene tu nombre, DNI, teléfono ni domicilio");
    // Derechos: el link al email de la CUENTA (nunca a otra dirección) y los plazos de la ley.
    expect(t).toContain("al email de tu cuenta");
    expect(t).toContain("5 días hábiles");
    // Soporte no ve los ejercicios «Solo yo» (P0C-18).
    expect(t).toContain("«Solo yo»");
    // Cambios: aviso de 15 días y nueva aceptación (C-LEG3/C-LEG4).
    expect(t).toContain("al menos 15 días de anticipación");
    expect(t).toContain("te vamos a pedir que la aceptes");
  });
});

describe("[CF6-LEG-TXT4] Términos v2 y el marco del v2", () => {
  const t = text(termsV2);

  it("acuerdo de tratamiento con la cláusula de instrucción permanente (literal de C-LEG2)", () => {
    expect(t).toContain(
      "el consultorio nos instruye a suprimir, a pedido del titular verificado, las fichas sin historia clínica ni registros de cobro, y le avisamos",
    );
    expect(t).toContain("art. 25");
    // Los subencargados del acuerdo son los mismos que los de la política v2.
    for (const p of NEXT_SUBPROCESSORS) expect(t, p.name).toContain(`${p.name} (${p.region})`);
  });

  it("baja y conservación: sin «después se borran» ni «export completo» (D-CF6-C16, P0C-18)", () => {
    expect(t.toLowerCase()).not.toContain("se borran, salvo");
    expect(t.toLowerCase()).not.toContain("después borrarlos");
    expect(t.toLowerCase()).not.toContain("export completo");
    expect(t).not.toMatch(/90 días/);
    expect(t).toContain("No los borramos por el paso del tiempo");
    expect(termsV2).toContain('href="/privacidad#eliminar-cuenta"');
  });

  it("seña y multa del plan, cargo por ausencia y ejercicios «Solo yo» (CF6a/CF6b)", () => {
    expect(t).toContain("seña del plan");
    expect(t).toContain("cargo por ausencia");
    expect(t).toContain("también en los turnos de un plan");
    expect(t).toContain("«Solo yo»");
    expect(t).toContain("Co-titular");
  });

  it("lo que no cambia del v1: día 4, tope de 12 meses, jurisdicción, una h1 y las mismas secciones", () => {
    expect(t).toContain("día 4");
    expect(t).toContain("últimos 12 meses");
    expect(t).toContain(LEGAL_ENTITY.jurisdiction);
    const v1 = sectionIds(renderToStaticMarkup(<TerminosContent entity={NULL_ENTITY} />));
    expect(sectionIds(termsV2)).toEqual(v1);
    for (const html of [termsV2, privacyV2]) {
      expect((html.match(/<h1[\s>]/g) ?? []).length).toBe(1);
      expect(text(html)).not.toContain("Operado por");
      expect(text(html)).not.toMatch(/\bnull\b/);
    }
  });

  it("marco: sin props muestra la versión vigente; con LEGAL_NEXT, su versión y el cartel (draft / announced)", () => {
    expect(termsV2).toContain(`dateTime="${LEGAL_VERSION}"`);
    expect(termsV2).not.toContain("data-legal-banner");
    expect(LEGAL_NEXT).not.toBeNull();
    const next = LEGAL_NEXT!;
    const preview = renderToStaticMarkup(
      <PrivacidadNextContent version={next.version} versionLabel={next.label} banner={nextLegalBanner(next)} />,
    );
    expect(preview).toContain(`dateTime="${next.version}"`);
    expect(text(preview)).toContain(next.label);
    expect(preview).toMatch(/<p[^>]*role="note"[^>]*data-legal-banner=""[^>]*>/);
    expect(nextLegalBanner({ ...next, status: "draft" })).toBe("Borrador · no vigente");
    expect(nextLegalBanner({ version: "2026-12-31", label: "x", status: "announced" })).toBe(
      "Entra en vigencia el 31 de diciembre de 2026. Hasta entonces rige la versión actual.",
    );
    expect(legalDateLong("2027-01-05")).toBe("5 de enero de 2027");
    expect(legalDateLong("2027-13-05")).toBe("2027-13-05");
  });

  it("borrador para el abogado: marcas `// a-confirmar-abogado A<n>` solo con A1..A13, en los dos textos", () => {
    const files = nextFiles();
    expect(files.map((f) => f.slice(NEXT_DIR.length + 1)).sort()).toEqual([
      "legal-next.ts",
      "privacidad-content.tsx",
      "terminos-content.tsx",
    ]);
    const marks = (src: string) => [...src.matchAll(/a-confirmar-abogado\s+(A\d+)/g)].map((m) => m[1]);
    const priv = marks(readFileSync(join(NEXT_DIR, "privacidad-content.tsx"), "utf8"));
    const terms = marks(readFileSync(join(NEXT_DIR, "terminos-content.tsx"), "utf8"));
    expect(priv.length).toBeGreaterThanOrEqual(10);
    expect(terms.length).toBeGreaterThanOrEqual(6);
    const valid = new Set(Array.from({ length: 13 }, (_, i) => `A${i + 1}`));
    for (const m of [...priv, ...terms]) expect(valid.has(m), m).toBe(true);
    // Toda marca va como comentario `//` (en JSX, dentro de `{/* … */}`): nunca como texto visible.
    expect(text(privacyV2)).not.toContain("a-confirmar-abogado");
    expect(text(termsV2)).not.toContain("a-confirmar-abogado");
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/^\s*["']use client["']/m);
  });
});

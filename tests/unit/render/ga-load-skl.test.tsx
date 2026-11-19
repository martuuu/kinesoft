import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, resolve } from "path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { maskComments } from "@/tests/helpers/load-scan";

import EjercicioLoading from "@/app/(app)/biblioteca/[slug]/loading";
import PlanesDisciplinaLoading from "@/app/(app)/planes/[discipline]/loading";
import SesionLoading from "@/app/(app)/seguimiento/[sessionId]/loading";
import ConsultorioLoading from "@/app/(platform)/plataforma/consultorios/[id]/loading";
import VincularLoading from "@/app/(portal)/portal/vincular/loading";
import PagarLoading from "@/app/(booking)/pagar/[token]/loading";

/**
 * [GA LOAD-SKL] Los `loading.tsx` nuevos de la ola W1 de LOAD (relevamiento LOAD-0 §4.5) y su contrato:
 *
 * - `[GA-LOAD-SKL1]` (literal de la fila LOAD-SKL): «ninguna de esas páginas llama `notFound`/`redirect` en el stream, o
 *   tiene su test de status». Un `loading.tsx` es un Suspense entre el layout y la página: lo que la página tire después
 *   de que salió el esqueleto llega en el stream y rompe (React #310 en `/diagnostico` y en la biblioteca, AUDIT:3491 y
 *   EJP-E2E-H1; en el portal un `notFound` responde 200, AUDIT:3601 fila 153). Acá ninguna tiene test de status, así que
 *   se afirma la primera mitad sobre TODAS las `page.tsx` que cada esqueleto cubre (incluidas las pestañas anidadas).
 * - `[GA-LOAD-SKL2]`: las páginas que quedaron con `// load-ok:` siguen llamando a `notFound`/`redirect` (si alguna deja
 *   de hacerlo, el escape miente: se saca y se le da su esqueleto).
 * - `[GA-LOAD-SKL3]`: cada esqueleto renderiza sin datos ni contexto, se anuncia y tiene la forma (bloques `.k-skel`),
 *   sin `"use client"` ni framer (mismo criterio que `[PF-0c]`).
 */
const ROOT = resolve(process.cwd());
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const CUTS = /\b(notFound|redirect|permanentRedirect)\s*\(/;

const NEW_LOADINGS: Array<[string, ComponentType, string]> = [
  ["app/(app)/biblioteca/[slug]/loading.tsx", EjercicioLoading, "Cargando el ejercicio"],
  ["app/(app)/planes/[discipline]/loading.tsx", PlanesDisciplinaLoading, "Cargando los planes"],
  ["app/(app)/seguimiento/[sessionId]/loading.tsx", SesionLoading, "Cargando la sesión"],
  ["app/(platform)/plataforma/consultorios/[id]/loading.tsx", ConsultorioLoading, "Cargando el consultorio"],
  ["app/(portal)/portal/vincular/loading.tsx", VincularLoading, "Cargando la invitación"],
  ["app/(booking)/pagar/[token]/loading.tsx", PagarLoading, "Cargando el link de pago"],
];

/** Las `page.tsx` cuyo `loading.tsx` más cercano es el de `dir` (se corta en un `loading.tsx` más profundo). */
function pagesCoveredBy(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (d !== dir && existsSync(join(ROOT, d, "loading.tsx"))) return;
    for (const name of readdirSync(join(ROOT, d))) {
      const rel = `${d}/${name}`;
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel);
      else if (name === "page.tsx") out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

describe("[GA-LOAD-SKL1] ninguna página bajo un esqueleto nuevo corta el stream", () => {
  it("cubre las 6 pestañas del detalle de un consultorio (el loading vive dentro de `[id]/layout.tsx`)", () => {
    expect(pagesCoveredBy("app/(platform)/plataforma/consultorios/[id]")).toHaveLength(6);
  });

  it.each(NEW_LOADINGS.map(([file]) => [dirname(file)] as const))("%s", (dir) => {
    const pages = pagesCoveredBy(dir);
    expect(pages.length).toBeGreaterThan(0);
    const cutting = pages.filter((p) => CUTS.test(maskComments(src(p))));
    expect(cutting, `estas páginas tiran notFound/redirect dentro del Suspense de ${dir}/loading.tsx`).toEqual([]);
  });
});

/** Las del baseline de `pageWithoutLoading` que no pueden llevar esqueleto propio (motivo en sus primeras 15 líneas). */
const LOAD_OK_PAGES = [
  "app/onboarding/page.tsx",
  "app/(platform)/plataforma/mensajes/[id]/page.tsx",
  "app/(platform)/plataforma/usuarios/[id]/page.tsx",
  "app/(portal)/portal/bienvenida/page.tsx",
  "app/(portal)/portal/incorporacion/page.tsx",
  "app/(portal)/portal/me/page.tsx",
  "app/(portal)/portal/(hub)/perfil/domicilios/[id]/page.tsx",
  "app/(portal)/portal/c/[slug]/documentos/[id]/page.tsx",
  "app/(portal)/portal/c/[slug]/pagos/[id]/page.tsx",
  "app/(portal)/portal/c/[slug]/turnos/[id]/page.tsx",
  "app/(portal)/portal/c/[slug]/turnos/[id]/reprogramar/page.tsx",
  "app/(portal)/portal/c/[slug]/turnos/[id]/cancelar/page.tsx",
];

describe("[GA-LOAD-SKL2] los `load-ok` de páginas siguen siendo ciertos", () => {
  it.each(LOAD_OK_PAGES.map((p) => [p] as const))("%s", (p) => {
    const code = src(p);
    expect(code.split("\n").slice(0, 15).some((l) => l.includes("load-ok:"))).toBe(true);
    expect(maskComments(code)).toMatch(CUTS);
  });
});

describe("[GA-LOAD-SKL3] esqueletos nuevos", () => {
  it.each(NEW_LOADINGS)("%s renderiza con aria-busy, rótulo visible y bloques .k-skel", (_file, Comp, label) => {
    const html = renderToStaticMarkup(createElement(Comp));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain(`${label}…`);
    expect(html.match(/class="k-skel"/g)?.length ?? 0).toBeGreaterThanOrEqual(8);
  });

  it.each(NEW_LOADINGS)("%s no es client component ni importa framer", (file) => {
    const code = src(file);
    expect(code).not.toMatch(/^\s*["']use client["']/m);
    expect(code).not.toMatch(/framer-motion/);
  });
});

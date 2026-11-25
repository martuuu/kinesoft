/**
 * [GA-MKT] Las piezas de redes no muestran montos ni porcentajes (plan «GA» §13, tanda WA2, decisión 4 de Martin del 24-nov).
 *
 * Por qué: los precios son datos de Plataforma (M42d los carga; Plataforma › Precios los cambia). Una pieza de Instagram
 * con un monto queda vieja el día que cambia el precio, y además obliga a la leyenda legal y a la vigencia. Hasta el 24-nov
 * el brand-kit tenía montos y % en P1/P2/P3 y en la promo de la oferta, y encima desactualizados (10 %, 14 días). Desde
 * MKT-4 (25-nov) las piezas dicen el beneficio y mandan a la web: «Pagando el año tenés descuento y tu sitio web
 * bonificado. Mirá los precios en la web.»
 *
 * Qué se mira: las dos fuentes del copy publicable (`build.mjs` de la grilla y los posteos, `videos.mjs` de los videos) y
 * los HTML que generan. Excepción D-MKT-1: montos ficticios dentro de escenas rotuladas «Datos ficticios» (la fila de
 * cobros de R1), con la lista exacta abajo: sumar uno es cambiar este test con su motivo.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "@/tests/helpers/import-graph";

const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

const SOURCES = ["brand-kit/prototipos/mkt-1-redes/_fuente/build.mjs", "brand-kit/video/_fuente/videos.mjs"];
/** Montos de escenas «Datos ficticios» permitidos (D-MKT-1), por archivo. */
const FICTITIOUS: Record<string, string[]> = {
  "brand-kit/video/_fuente/videos.mjs": ["$ 6.000", "$ 22.000"],
};

/** Monto: «$» + espacio opcional (también &nbsp;) + dígito. No toma `$1`/`$2` de un `replace` porque exige el espacio o un dígito de miles. */
const MONEY = /\$(?:\s|&nbsp;| )?\d{1,3}(?:\.\d{3})+|\$(?:\s|&nbsp;| )\d+/g;
/** Porcentaje de copy («15 %», «10&nbsp;%»). El CSS escribe `92%` pegado: no lo toma. */
const PERCENT = /\d+(?:\s|&nbsp;| )%/g;

describe("[GA-MKT] brand-kit sin montos ni % en las piezas de redes", () => {
  it("[GA-MKT-1] las fuentes del copy no tienen montos (salvo los ficticios listados) ni %", () => {
    for (const f of SOURCES) {
      const src = read(f);
      const money = (src.match(MONEY) ?? []).map((m) => m.replace(/&nbsp;| /g, " "));
      expect({ f, money }).toEqual({ f, money: FICTITIOUS[f] ?? [] });
      expect({ f, percent: src.match(PERCENT) ?? [] }).toEqual({ f, percent: [] });
    }
  });

  it("[GA-MKT-2] los HTML generados no tienen %, ni la prueba vieja de 14 días ni el 10 %", () => {
    const html = [
      "brand-kit/prototipos/mkt-1-redes/index.html",
      ...readdirSync(join(ROOT, "brand-kit/video")).filter((f) => f.endsWith(".html")).map((f) => `brand-kit/video/${f}`),
    ].filter((f) => existsSync(join(ROOT, f)));
    expect(html.length).toBeGreaterThan(5);
    for (const f of html) {
      const txt = read(f);
      expect({ f, percent: txt.match(PERCENT) ?? [] }).toEqual({ f, percent: [] });
      expect({ f, viejo: /14 días/.test(txt) }).toEqual({ f, viejo: false });
    }
  });

  it("[GA-MKT-3] la prueba es de 30 días y la oferta vence el 31-03-2027 en las fuentes", () => {
    const all = SOURCES.map(read).join("\n");
    expect(all).toContain("30 días");
    expect(all).toContain("31 de marzo de 2027");
  });
});

import { describe, expect, it } from "vitest";
import baseline from "../e2e/mb2-tap-baseline.json";

/**
 * [MB2-BASE] Ratchet de `tapTargetsUnder44` (§33 §6). El E2E `tests/e2e/mb2-tap-audit.spec.ts` mide los interactivos
 * < 44 px por ruta × ancho y falla si alguno SUBE contra `tests/e2e/mb2-tap-baseline.json`; el baseline lo regraba
 * `MB2_TAP_UPDATE=1`. Este unit cierra la puerta que queda abierta: que alguien regrabe el JSON con números más altos.
 * El total solo puede bajar respecto de `TOTAL_CAP` (el de HEAD 2ac0635, post-CF5, medido el 10-nov por MB2-BASE). Cuando
 * una ola de MB2 lo baja, su integrador regraba el JSON y baja este tope al total nuevo, en el mismo cambio.
 */
// MB2-W2 (integrador, 10-nov): 767 → 401 (360: 84 → 24, 390: 84 → 24, 768: 599 → 353), regrabado sobre el árbol
// integrado de W2 (agenda, Recepción, Pacientes, perfil, «Nuevo turno» y el chrome de tablet a 44).
// MB2-W3 (integrador MB2-E2E, 10-nov): 401 → 230 (360: 24 → 12, 390: 24 → 12, 768: 353 → 206). Bajaron Inicio (las dos
// cuentas a 0 en los tres anchos), Configuración › Mi agenda y General (0), Caja a 768 (0) y perfil › Evoluciones a 768
// (0); ninguna ruta subió. Regrabado sobre el árbol integrado de W3.
// MB2-ZG (cierre, 11-nov): se suma el ancho «1024t» (1024×695 con el modo tablet forzado, ZA-M4) y bajan /sala a 768
// (36 → 0, las dos cuentas). Total de los 3 anchos viejos 230 → 158 (360: 12, 390: 12, 768: 134) + 1024t: 171 = 329.
// Caja a 360 dio 1 (la flecha «Día anterior» a 42 por una fecha larga): arreglado con `flex: none` y queda en 0.
const TOTAL_CAP = 329;
const WIDTHS = ["360", "390", "768", "1024t"];

type Baseline = {
  measuredAt: string;
  criterion: string;
  widths: number[];
  counts: Record<string, Record<string, number>>;
  totals: Record<string, number>;
  total: number;
};
const b = baseline as Baseline;

describe("[MB2-BASE] mb2-tap-baseline.json", () => {
  it("tiene la forma que escribe el spec (rutas rol/pantalla × los 4 anchos, conteos enteros ≥ 0)", () => {
    expect(typeof b.measuredAt).toBe("string");
    expect(b.criterion).toMatch(/measureTapTargets/);
    expect(b.widths.map(String)).toEqual(WIDTHS);
    const ids = Object.keys(b.counts);
    expect(ids.length).toBeGreaterThanOrEqual(18);
    for (const id of ids) {
      expect(id, id).toMatch(/^(titular|secretaria|profesional)\/[a-z0-9-]+$/);
      expect(Object.keys(b.counts[id]).sort(), id).toEqual([...WIDTHS].sort()); // «1024t» ordena antes que «360»
      for (const w of WIDTHS) {
        const n = b.counts[id][w];
        expect(Number.isInteger(n) && n >= 0, `${id}@${w} = ${n}`).toBe(true);
      }
    }
  });

  it("cubre las pantallas de §33 §6 (Inicio, las 5 vistas de agenda, sala, pacientes, perfil, configuración y caja)", () => {
    for (const id of [
      "titular/dashboard",
      "titular/agenda-dia",
      "titular/agenda-semana",
      "titular/agenda-mes",
      "titular/agenda-pro",
      "titular/agenda-recepcion",
      "titular/sala",
      "titular/pacientes",
      "titular/perfil-resumen",
      "titular/perfil-evoluciones",
      "titular/config-miagenda",
      "titular/config-general",
      "titular/caja",
      "secretaria/agenda-recepcion",
    ]) {
      expect(b.counts[id], id).toBeDefined();
    }
  });

  it("los totales cuadran con los conteos", () => {
    for (const w of WIDTHS) {
      const sum = Object.values(b.counts).reduce((acc, byW) => acc + byW[w], 0);
      expect(b.totals[w], `total a ${w}`).toBe(sum);
    }
    expect(b.total).toBe(WIDTHS.reduce((acc, w) => acc + b.totals[w], 0));
  });

  it(`el total no supera el tope (${TOTAL_CAP}): solo puede bajar`, () => {
    expect(b.total).toBeLessThanOrEqual(TOTAL_CAP);
    if (b.total < TOTAL_CAP) console.info(`[MB2-BASE] targets < 44 bajaron: ${TOTAL_CAP} → ${b.total}. Bajá TOTAL_CAP.`);
  });
});
